#!/usr/bin/env python3
"""fake-anthropic.py <port> <logfile>

A fake Anthropic Messages API, good enough for `claude -p` to complete turns
offline.  Everything it receives is appended to <logfile> as ONE JSON LINE per
request (path, query, model, stream, tool names, messages flattened to text,
plus what the server answered).  The raw request bodies are also saved, one
file each, under <logfile>.bodies/NNNN.json.

Directives (read from the text of the LATEST real user message):

  RUN:[<shell command>]                      -> Bash tool_use
  WRITE:[<path>|<content>]                   -> Write tool_use   (\n in content = newline)
  EDIT:[<path>|<old>|<new>]                  -> Edit tool_use
  READ:[<path>]                              -> Read tool_use
  TOOL:[<tool name>|<json input>]            -> any tool (e.g. mcp__srv__tool)
  SAY:[<text>]                               -> plain text answer
  PARALLEL:[]                                -> emit ALL directives in one assistant message
  DELAY:[<ms>]                               -> every main answer of the turn waits <ms> before its first byte
  PACE:[<ms>]                                -> every main answer streams one 24-character chunk per <ms>
                                                (a window to steer a turn that is thinking / answering)

Env FAKE_JSON_CHUNK=<n>: a tool_use input streams as n-character input_json_delta
pieces (one per PACE ms when PACE is given) instead of two halves.

Several directives in one prompt run one per request, in order (the next request
carries the tool_result of the previous one).  Relative paths are resolved
against the cwd found in the system prompt.  No directive -> plain text.
A request that already carries a tool_result of the last directive answers
"All done: <tool_result text>".

Side calls (no main-loop tools: titles, prefix detection, ...) get a fast
generic answer (JSON that satisfies a requested schema, else "ok").

URL prefixes (set ANTHROPIC_BASE_URL=http://127.0.0.1:PORT/<prefix>):
  /err/   -> every request answers HTTP 401 authentication_error
  /err401/ /err429/ /err529/ /err500/ -> that status with an Anthropic error body
  /slow/  -> normal answers, but the first byte of /v1/messages is delayed 25 s

Env FAKE_OVERLOADED=<model>[,<model>...]: a /v1/messages request for one of
those models answers HTTP 529 overloaded_error (a fallback model probe: the
CLI's `--fallback-model` should send the next request with another model).
"""
import itertools
import json
import os
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18080
LOGFILE = sys.argv[2] if len(sys.argv) > 2 else "fake-anthropic.log.jsonl"
BODIES = LOGFILE + ".bodies"
os.makedirs(BODIES, exist_ok=True)

LOCK = threading.Lock()
TIMING = threading.local()  # delay_ms / pace_ms of the answer being built (one handler thread per request)
SEQ = itertools.count(1)
TOOLU = itertools.count(1)

MAIN_TOOLS = {"Bash", "Read", "Edit", "Write", "Glob", "Grep"}
DIRECTIVE_RE = re.compile(r"\b(RUN|WRITE|EDIT|READ|TOOL|SAY|PARALLEL|DELAY|PACE):\[")

OVERLOADED = {m.strip() for m in os.environ.get("FAKE_OVERLOADED", "").split(",") if m.strip()}

ERROR_PREFIXES = {
    "err": (401, "authentication_error", "invalid x-api-key"),
    "err401": (401, "authentication_error", "invalid x-api-key"),
    "err429": (429, "rate_limit_error", "This request would exceed your account's rate limit."),
    "err529": (529, "overloaded_error", "Overloaded"),
    "err500": (500, "api_error", "Internal server error"),
}


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()) + ".%03d" % (int(time.time() * 1000) % 1000)


def parse_directives(text):
    """[(kind, body)] — brackets inside a body may nest."""
    out = []
    i = 0
    while True:
        m = DIRECTIVE_RE.search(text, i)
        if not m:
            break
        j = m.end()
        depth = 1
        k = j
        while k < len(text) and depth:
            c = text[k]
            if c == "[":
                depth += 1
            elif c == "]":
                depth -= 1
            k += 1
        body = text[j : k - 1] if depth == 0 else text[j:]
        out.append((m.group(1), body))
        i = k
    return out


def blocks_of(content):
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return content or []


def flatten_text(content):
    """text of a message content (list or str) for the log: tool_use/tool_result shown inline."""
    parts = []
    for b in blocks_of(content):
        t = b.get("type")
        if t == "text":
            parts.append(b.get("text", ""))
        elif t == "tool_use":
            parts.append("[tool_use %s %s %s]" % (b.get("name"), b.get("id"), json.dumps(b.get("input"), ensure_ascii=False)))
        elif t == "tool_result":
            c = b.get("content")
            if isinstance(c, list):
                c = " ".join(x.get("text", "") for x in c if isinstance(x, dict))
            parts.append("[tool_result %s is_error=%s %s]" % (b.get("tool_use_id"), b.get("is_error", False), c))
        elif t == "thinking":
            parts.append("[thinking]")
        else:
            parts.append("[%s]" % t)
    return "\n".join(parts)


def deferred_names(body):
    """the tool names Claude Code lists as deferred (loaded with ToolSearch)"""
    names = []
    text = json.dumps(body, ensure_ascii=False)
    for m in re.finditer(r"before calling them:((?:\\n[A-Za-z0-9_]+)+)", text):
        names += [n for n in m.group(1).split("\\n") if n]
    return sorted(set(names))


def system_text(system):
    if isinstance(system, str):
        return system
    if isinstance(system, list):
        return "\n".join(b.get("text", "") for b in system if isinstance(b, dict))
    return ""


def is_system_reminder_only(b):
    return b.get("type") == "text" and b.get("text", "").lstrip().startswith("<system-reminder>")


def real_user_index(messages):
    """index of the last user message that has real prompt text (not only tool_result / reminders)"""
    for i in range(len(messages) - 1, -1, -1):
        m = messages[i]
        if m.get("role") != "user":
            continue
        bl = blocks_of(m.get("content"))
        if any(b.get("type") == "tool_result" for b in bl):
            continue
        texts = [b for b in bl if b.get("type") == "text" and not is_system_reminder_only(b)]
        if texts:
            return i
    return -1


def detect_cwd(sysmsg, messages):
    pools = [sysmsg] + [flatten_text(m.get("content")) for m in messages[:2]]
    for pool in pools:
        for pat in (r"Primary working directory: (.+)", r"Working directory: (.+)", r"cwd: (.+)"):
            m = re.search(pat, pool)
            if m:
                return m.group(1).strip()
    return os.environ.get("FAKE_CWD", os.getcwd())


def fill_schema(s, depth=0):
    """a value that satisfies a (simple) JSON schema"""
    if not isinstance(s, dict) or depth > 6:
        return "test"
    if "enum" in s and s["enum"]:
        return s["enum"][0]
    t = s.get("type")
    if isinstance(t, list):
        t = [x for x in t if x != "null"][0] if [x for x in t if x != "null"] else "null"
    if t == "object" or "properties" in s:
        props = s.get("properties", {})
        return {k: fill_schema(v, depth + 1) for k, v in props.items()}
    if t == "array":
        return [fill_schema(s.get("items", {}), depth + 1)]
    if t == "boolean":
        return False
    if t in ("integer", "number"):
        return 1
    if t == "null":
        return None
    return "Probe test"


def tool_input_for(kind, body, cwd):
    def ab(p):
        p = p.strip()
        return p if os.path.isabs(p) else os.path.join(cwd, p)

    if kind == "RUN":
        return "Bash", {"command": body, "description": "Run probe command"}
    if kind == "WRITE":
        path, _, content = body.partition("|")
        return "Write", {"file_path": ab(path), "content": content.replace("\\n", "\n")}
    if kind == "EDIT":
        parts = body.split("|", 2)
        parts += [""] * (3 - len(parts))
        return "Edit", {"file_path": ab(parts[0]), "old_string": parts[1], "new_string": parts[2]}
    if kind == "READ":
        return "Read", {"file_path": ab(body)}
    if kind == "TOOL":
        name, _, js = body.partition("|")
        try:
            inp = json.loads(js) if js.strip() else {}
        except Exception:
            inp = {"_unparsed": js}
        return name.strip(), inp
    raise ValueError(kind)


def tool_result_texts(messages, since):
    out = []
    for m in messages[since + 1 :]:
        if m.get("role") != "user":
            continue
        for b in blocks_of(m.get("content")):
            if b.get("type") == "tool_result":
                c = b.get("content")
                if isinstance(c, list):
                    c = " ".join(x.get("text", "") for x in c if isinstance(x, dict))
                out.append(("[error] " if b.get("is_error") else "") + str(c))
    return out


def decide(body):
    """-> (kind, blocks, stop_reason, note)  kind in main|side"""
    TIMING.delay_ms = TIMING.pace_ms = 0
    messages = body.get("messages") or []
    tools = body.get("tools") or []
    tool_names = [t.get("name") for t in tools if isinstance(t, dict)]
    sysmsg = system_text(body.get("system"))
    main = bool(MAIN_TOOLS & set(tool_names))

    # forced tool (structured output via tool_choice) or JSON-schema output on any model
    tc = body.get("tool_choice")
    if isinstance(tc, dict) and tc.get("type") == "tool" and tc.get("name"):
        schema = next((t.get("input_schema") for t in tools if t.get("name") == tc["name"]), {})
        return "side", [{"type": "tool_use", "id": "toolu_fake%04d" % next(TOOLU), "name": tc["name"], "input": fill_schema(schema)}], "tool_use", "forced tool"

    if "You are a security monitor" in sysmsg:
        # auto-mode classifier (stage 1: stop sequence </severity>; stage 2 asks for a verdict too)
        whole = json.dumps(messages)
        sev = 90 if "BLOCKME" in whole else 5
        txt = "<severity>%d" % sev + ("</severity><category>Probe Block</category>" if sev > 50 else "")
        if "stage 2" in whole.lower() or "stage2" in whole.lower() or "xml_s2" in whole:
            txt = "<severity>%d</severity>" % sev + ("<category>Probe Block</category>" if sev > 50 else "") + "<reason>probe classifier</reason>"
        return "side", [{"type": "text", "text": txt}], "end_turn", "classifier sev=%d" % sev

    # WebSearch's own request (a server web_search tool, no main-loop tools):
    # answered with the Messages API's server-tool blocks — two results
    if any(str(t.get("type", "")).startswith("web_search") for t in body.get("tools", [])):
        q = re.sub(r"^.*query:\s*", "", "\n".join(b.get("text", "") for b in blocks_of(messages[-1].get("content")) if b.get("type") == "text")).strip()
        results = [
            {"type": "web_search_result", "url": "https://example.com/docs/%d" % i, "title": "Result %d for %s" % (i, q), "encrypted_content": "e%d" % i, "page_age": None}
            for i in (1, 2)
        ]
        return "side", [
            {"type": "server_tool_use", "id": "srvtoolu_fake1", "name": "web_search", "input": {"query": q}},
            {"type": "web_search_tool_result", "tool_use_id": "srvtoolu_fake1", "content": results},
            {"type": "text", "text": "Two pages match."},
        ], "end_turn", "web search"

    if not main:
        fmt = ((body.get("output_config") or {}).get("format")) or body.get("response_format") or {}
        schema = fmt.get("schema") if isinstance(fmt, dict) else None
        if schema:
            txt = json.dumps(fill_schema(schema))
        else:
            low = sysmsg.lower()
            if "title" in low and "json" in low:
                txt = json.dumps({"title": "Probe session"})
            elif "prefix" in low:
                txt = "none"
            else:
                txt = "ok"
        return "side", [{"type": "text", "text": txt}], "end_turn", "side call"

    ri = real_user_index(messages)
    if ri < 0:
        return "main", [{"type": "text", "text": "Hello from the fake model."}], "end_turn", "no real user text"
    user_text = "\n".join(b.get("text", "") for b in blocks_of(messages[ri].get("content")) if b.get("type") == "text" and not is_system_reminder_only(b))
    dirs = parse_directives(user_text)
    cwd = detect_cwd(sysmsg, messages)
    parallel = any(k == "PARALLEL" for k, _ in dirs)
    num = lambda kind: next((int(b) for k, b in dirs if k == kind and b.strip().isdigit()), 0)
    TIMING.delay_ms, TIMING.pace_ms = num("DELAY"), num("PACE")
    dirs = [d for d in dirs if d[0] not in ("PARALLEL", "DELAY", "PACE")]

    # how many directive tool calls already happened after the user message
    done = 0
    for m in messages[ri + 1 :]:
        if m.get("role") == "assistant":
            done += sum(1 for b in blocks_of(m.get("content")) if b.get("type") == "tool_use")

    says = [b for k, b in dirs if k == "SAY"]
    tool_dirs = [d for d in dirs if d[0] != "SAY"]

    if done < len(tool_dirs):
        todo = tool_dirs[done:] if parallel else tool_dirs[done : done + 1]
        blocks = [{"type": "text", "text": "Running %d tool call(s)." % len(todo)}]
        for kind, b in todo:
            name, inp = tool_input_for(kind, b, cwd)
            blocks.append({"type": "tool_use", "id": "toolu_fake%04d" % next(TOOLU), "name": name, "input": inp})
        return "main", blocks, "tool_use", "directive %d..%d of %d (cwd=%s)" % (done, done + len(todo) - 1, len(tool_dirs), cwd)

    if done > 0:
        res = tool_result_texts(messages, ri)
        text = "All done: " + " || ".join(r.replace("\n", " ")[:300] for r in res[-3:])
        return "main", [{"type": "text", "text": text}], "end_turn", "after %d tool call(s)" % done
    if says:
        # FAKE_CITE=<url> makes the answer cite that page (a text block with a
        # web_search_result_location citation, streamed as a citations_delta)
        cite = os.environ.get("FAKE_CITE")
        if cite:
            c = {"type": "web_search_result_location", "url": cite, "title": "Cited page", "cited_text": says[0][:40], "encrypted_index": "e1"}
            return "main", [{"type": "text", "text": says[0], "citations": [c]}], "end_turn", "SAY+cite"
        return "main", [{"type": "text", "text": says[0]}], "end_turn", "SAY"
    return "main", [{"type": "text", "text": "Fake model reply to: " + user_text.strip()[:120].replace("\n", " ")}], "end_turn", "plain text"


def usage_of(blocks, in_tokens=120):
    out = 0
    for b in blocks:
        out += max(1, len(json.dumps(b)) // 4)
    return {"input_tokens": in_tokens, "output_tokens": out, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # close-delimited bodies: simplest for SSE

    def log_message(self, *a):
        pass

    # ---- plumbing ---------------------------------------------------------
    def _read_body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        return raw

    def _send_json(self, status, obj, extra=None):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("request-id", "req_fake%06d" % next(SEQ))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _sse(self, event, data):
        self.wfile.write(("event: %s\ndata: %s\n\n" % (event, json.dumps(data))).encode())
        self.wfile.flush()

    def _stream(self, model, blocks, stop_reason):
        mid = "msg_fake" + uuid.uuid4().hex[:20]
        u = usage_of(blocks)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("request-id", "req_fake%06d" % next(SEQ))
        self.end_headers()
        self._sse("message_start", {"type": "message_start", "message": {"id": mid, "type": "message", "role": "assistant", "model": model, "content": [], "stop_reason": None, "stop_sequence": None, "usage": {**u, "output_tokens": 1}}})
        for i, b in enumerate(blocks):
            if b["type"] == "text":
                self._sse("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "text", "text": ""}})
                for c in b.get("citations") or []:
                    self._sse("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "citations_delta", "citation": c}})
                t = b["text"]
                chunks = [t[j : j + 24] for j in range(0, len(t), 24)] or [""]
                for c in chunks:
                    self._sse("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "text_delta", "text": c}})
                    if getattr(TIMING, "pace_ms", 0):
                        time.sleep(TIMING.pace_ms / 1000)
            elif b["type"] == "tool_use":
                self._sse("content_block_start", {"type": "content_block_start", "index": i, "content_block": {"type": "tool_use", "id": b["id"], "name": b["name"], "input": {}}})
                js = json.dumps(b["input"], ensure_ascii=False)
                # FAKE_JSON_CHUNK=<n>: n-character pieces (paced by PACE), else two halves
                step = int(os.environ.get("FAKE_JSON_CHUNK") or 0)
                if step > 0:
                    pieces = [js[j : j + step] for j in range(0, len(js), step)]
                else:
                    mid_i = max(1, len(js) // 2)
                    pieces = [js[:mid_i], js[mid_i:]]
                for c in pieces:
                    if c:
                        self._sse("content_block_delta", {"type": "content_block_delta", "index": i, "delta": {"type": "input_json_delta", "partial_json": c}})
                        if step > 0 and getattr(TIMING, "pace_ms", 0):
                            time.sleep(TIMING.pace_ms / 1000)
            elif b["type"] != "text":
                # server-tool blocks arrive whole
                self._sse("content_block_start", {"type": "content_block_start", "index": i, "content_block": b})
            self._sse("content_block_stop", {"type": "content_block_stop", "index": i})
        self._sse("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": None}, "usage": {"output_tokens": u["output_tokens"]}})
        self._sse("message_stop", {"type": "message_stop"})

    def _message(self, model, blocks, stop_reason):
        return {"id": "msg_fake" + uuid.uuid4().hex[:20], "type": "message", "role": "assistant", "model": model, "content": blocks, "stop_reason": stop_reason, "stop_sequence": None, "usage": usage_of(blocks)}

    def _log(self, rec):
        with LOCK:
            with open(LOGFILE, "a") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")

    # ---- routing ----------------------------------------------------------
    def _route(self):
        u = urlparse(self.path)
        raw = self._read_body() if self.command in ("POST", "PUT", "PATCH") else b""
        parts = [p for p in u.path.split("/") if p]
        prefix = None
        if parts and (parts[0] in ERROR_PREFIXES or parts[0] == "slow"):
            prefix = parts[0]
            path = "/" + "/".join(parts[1:])
        else:
            path = u.path
        n = next(SEQ)
        rec = {"n": n, "ts": now(), "method": self.command, "path": u.path, "route": path, "query": u.query, "prefix": prefix,
               "headers": {k.lower(): v for k, v in self.headers.items() if k.lower() in (
                   "anthropic-beta", "anthropic-version", "x-api-key", "authorization", "user-agent", "x-app",
                   "x-claude-code-session-id", "x-stainless-helper-method", "content-type", "x-client-request-id")}}
        body = None
        if raw:
            try:
                body = json.loads(raw)
            except Exception:
                rec["body_unparsed"] = raw[:300].decode("utf-8", "replace")
        if body is not None:
            with open(os.path.join(BODIES, "%04d.json" % n), "w") as f:
                json.dump(body, f, ensure_ascii=False, indent=1)
            rec["model"] = body.get("model")
            rec["stream"] = body.get("stream")
            rec["max_tokens"] = body.get("max_tokens")
            rec["tools"] = [t.get("name") for t in (body.get("tools") or []) if isinstance(t, dict)]
            # Claude Code 2.1.32x+ offers most tools as DEFERRED ones: only their
            # names, one per line, after "... before calling them:" in the
            # prompt; the model loads them with ToolSearch. Logged too, so a
            # test can tell what the model was offered at all.
            rec["deferred"] = deferred_names(body)
            rec["system_head"] = system_text(body.get("system"))[:240].replace("\n", " ")
            rec["thinking"] = body.get("thinking")
            rec["output_config"] = body.get("output_config")
            rec["tool_choice"] = body.get("tool_choice")
            rec["metadata"] = body.get("metadata")
            msgs = body.get("messages") or []
            rec["n_messages"] = len(msgs)
            rec["messages"] = [{"role": m.get("role"), "text": flatten_text(m.get("content"))[:20000]} for m in msgs]

        if prefix in ERROR_PREFIXES:
            status, etype, emsg = ERROR_PREFIXES[prefix]
            rec["answer"] = "HTTP %d %s" % (status, etype)
            self._log(rec)
            self._send_json(status, {"type": "error", "error": {"type": etype, "message": emsg}, "request_id": "req_fake%06d" % n})
            return

        if OVERLOADED and body is not None and path.startswith("/v1/messages") and not path.startswith("/v1/messages/count_tokens") and body.get("model") in OVERLOADED:
            rec["answer"] = "HTTP 529 overloaded_error (FAKE_OVERLOADED)"
            self._log(rec)
            self._send_json(529, {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}, "request_id": "req_fake%06d" % n})
            return

        if prefix == "slow" and path.startswith("/v1/messages"):
            time.sleep(25)

        try:
            if self.command == "POST" and path.startswith("/v1/messages/count_tokens"):
                rec["answer"] = "count_tokens"
                self._log(rec)
                self._send_json(200, {"input_tokens": 42})
            elif self.command == "POST" and path.startswith("/v1/messages") and body is not None:
                kind, blocks, stop, note = decide(body)
                model = body.get("model") or "claude-fake"
                rec["answer"] = "%s: %s | %s" % (kind, note, json.dumps(blocks, ensure_ascii=False)[:600])
                self._log(rec)
                if getattr(TIMING, "delay_ms", 0):
                    time.sleep(TIMING.delay_ms / 1000)
                if body.get("stream"):
                    self._stream(model, blocks, stop)
                else:
                    self._send_json(200, self._message(model, blocks, stop))
            elif self.command == "GET" and path.startswith("/v1/models"):
                mid = path.rsplit("/", 1)[-1] if path.count("/") >= 3 else None
                item = lambda i: {"type": "model", "id": i, "display_name": i, "created_at": "2026-01-01T00:00:00Z"}
                rec["answer"] = "models"
                self._log(rec)
                if mid and mid != "models":
                    self._send_json(200, item(mid))
                else:
                    ids = ["claude-sonnet-5-5", "claude-haiku-4-5", "claude-opus-4-7"]
                    self._send_json(200, {"data": [item(i) for i in ids], "has_more": False, "first_id": ids[0], "last_id": ids[-1]})
            else:
                rec["answer"] = "404 unhandled"
                self._log(rec)
                self._send_json(404, {"type": "error", "error": {"type": "not_found_error", "message": "fake server: %s %s not handled" % (self.command, path)}})
        except (BrokenPipeError, ConnectionResetError):
            pass

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = do_HEAD = do_OPTIONS = _route


def main():
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    srv.daemon_threads = True
    print("fake-anthropic listening on 127.0.0.1:%d log=%s" % (PORT, LOGFILE), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
