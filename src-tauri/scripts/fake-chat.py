#!/usr/bin/env python3
# A fake OpenAI-compatible Chat Completions API (streaming) for testing
# OpenCode without an account — the real-binary
# test in engine.rs (real_opencode_family_turns):
#   python3 src-tauri/scripts/fake-chat.py 18901 /tmp/fake-chat.log &
# The first request of a turn is answered with a `bash` tool call (the command
# is the RUN:[<cmd>] in the prompt, else `echo hello-from-tool`), the request
# that carries the tool's output with a short answer. A CALL:[<tool>|<json>]
# in the prompt calls that tool instead (when the request offers it: an MCP
# tool's name may carry its server's in front), and the answer then quotes the
# tool's output. Every request body is
# appended to the log as one JSON line. Paths under /err/ answer HTTP 401 with
# an OpenAI-style error body (a provider failure).
import json, re, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
LOG = open(sys.argv[2], "a") if len(sys.argv) > 2 else sys.stderr


def chunk(delta, finish=None, usage=None):
    c = {
        "id": "chatcmpl-fake",
        "object": "chat.completion.chunk",
        "created": int(time.time()),
        "model": "fake-model",
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish}] if delta is not None else [],
    }
    if usage:
        c["usage"] = usage
    return "data: " + json.dumps(c) + "\n\n"


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        msgs = body.get("messages", [])
        tools = [t.get("function", {}).get("name") for t in body.get("tools", [])]
        has_tool_result = any(m.get("role") == "tool" for m in msgs)
        print(
            json.dumps({"path": self.path, "tools": tools, "has_tool_result": has_tool_result, "text": json.dumps(msgs)[:200000]}),
            file=LOG,
            flush=True,
        )
        if self.path.startswith("/err/"):
            b = json.dumps({"error": {"message": "Incorrect API key provided: fake.", "type": "invalid_request_error", "code": "invalid_api_key"}}).encode()
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

        def w(s):
            self.wfile.write(s.encode())
            self.wfile.flush()

        w(chunk({"role": "assistant", "content": ""}))
        last_user = ""
        for m in reversed(msgs):
            if m.get("role") == "user":
                c = m.get("content")
                last_user = c if isinstance(c, str) else " ".join(p.get("text", "") for p in c or [] if isinstance(p, dict))
                break
        # SAY:[<text>] = what the model writes before its tool call
        say = re.search(r"SAY:\[([^\]]*)\]", last_user)
        if say and not has_tool_result:
            w(chunk({"content": say.group(1)}))
        want = re.search(r"CALL:\[([^|\]]*)\|([^\]]*)\]", last_user)
        if want and not has_tool_result:
            # the tool the prompt names, by its whole name or the end of it
            # (an MCP tool's name carries its server's in front)
            name = next((t for t in tools if t and (t == want.group(1) or t.endswith(want.group(1)))), None)
            args = want.group(2) or "{}"
            # Grok 2 on a server of one's own calls a server's tools through
            # `CallMcpTool`, not `use_tool`
            if name is None and want.group(1) == "use_tool" and "CallMcpTool" in tools:
                asked = json.loads(args)
                server, _, tool = asked.get("tool_name", "").partition("__")
                name, args = "CallMcpTool", json.dumps({"server": server, "toolName": tool, "arguments": asked.get("tool_input") or {}})
            if name is None:
                w(chunk({"content": "No tool named " + want.group(1) + " among: " + ",".join(t or "" for t in tools)}))
                w(chunk({}, "stop"))
            else:
                call_id = "call_%d" % int(time.time() * 1000)
                w(chunk({"tool_calls": [{"index": 0, "id": call_id, "type": "function", "function": {"name": name, "arguments": args}}]}))
                w(chunk({}, "tool_calls"))
            w(chunk(None, usage={"prompt_tokens": 120, "completion_tokens": 18, "total_tokens": 138}))
        elif want:
            out = next((m.get("content") for m in reversed(msgs) if m.get("role") == "tool"), "")
            out = out if isinstance(out, str) else json.dumps(out)
            w(chunk({"content": "The tool said: " + out[:2000]}))
            w(chunk({}, "stop"))
            w(chunk(None, usage={"prompt_tokens": 160, "completion_tokens": 9, "total_tokens": 169}))
        elif not has_tool_result and "bash" in tools:
            cmd = "echo hello-from-tool"
            for m in reversed(msgs):
                if m.get("role") == "user":
                    c = m.get("content")
                    txt = c if isinstance(c, str) else " ".join(p.get("text", "") for p in c or [] if isinstance(p, dict))
                    mm = re.search(r"RUN:\[([^\]]*)\]", txt)
                    if mm:
                        cmd = mm.group(1).strip()
                    break
            args = json.dumps({"command": cmd, "description": "run it"})
            call_id = "call_%d" % int(time.time() * 1000)
            w(chunk({"tool_calls": [{"index": 0, "id": call_id, "type": "function", "function": {"name": "bash", "arguments": ""}}]}))
            for i in range(0, len(args), 12):
                w(chunk({"tool_calls": [{"index": 0, "function": {"arguments": args[i : i + 12]}}]}))
                time.sleep(0.01)
            w(chunk({}, "tool_calls"))
            w(chunk(None, usage={"prompt_tokens": 120, "completion_tokens": 18, "total_tokens": 138}))
        else:
            for piece in ["All ", "done: ", "the tool ", "said hello."]:
                w(chunk({"content": piece}))
                time.sleep(0.02)
            w(chunk({}, "stop"))
            w(chunk(None, usage={"prompt_tokens": 160, "completion_tokens": 9, "total_tokens": 169}))
        w("data: [DONE]\n\n")


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
