#!/usr/bin/env python3
"""probe-claude-steer.py [claude binary]

Re-checks, OFFLINE, what Renviel's live steering for Claude (claude_steer.rs)
relies on in `claude -p --input-format stream-json --output-format stream-json`:
a user line written while a turn runs is queued by the CLI and folded into the
SAME turn, how stdin has to be closed, what a late or special message does,
how a queued one is withdrawn, how a cancel ends. Run it after a Claude Code
update (the behaviour was probed on 2.1.278):

    python3 src-tauri/scripts/probe-claude-steer.py [path/to/claude]

The binary defaults to $RENVIEL_CLAUDE_BIN, else <repo>/tools/node_modules/.bin/
claude. Nothing leaves the machine: it starts scripts/fake-anthropic.py (a fake
Messages API, logging every request body) on a free local port, runs the CLI in
a throwaway HOME / CLAUDE_CONFIG_DIR with the credentials of a fake key, with
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 and — on macOS — under sandbox-exec
denying every outbound connection but localhost. No account, no real model. macOS / Linux only (it signals process groups).
Exit status 0 = every check held; each failure names what changed.
"""
import json
import os
import queue
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid as uuidlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
FAKE = os.path.join(HERE, "fake-anthropic.py")
FOLD_NOTE = "The user sent a new message while you were working"

failures = []


def check(ok, what):
    print(("  ok    " if ok else "  FAIL  ") + what)
    if not ok:
        failures.append(what)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Fake:
    """the fake Anthropic server and its request log"""

    def __init__(self, root):
        self.log = os.path.join(root, "fake.jsonl")
        self.port = free_port()
        self.proc = subprocess.Popen([sys.executable, FAKE, str(self.port), self.log], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", self.port), 0.2).close()
                return
            except OSError:
                time.sleep(0.05)
        raise SystemExit("the fake server did not start")

    def requests(self):
        """main-loop model requests so far, each as the list of (role, text) it carried"""
        out = []
        try:
            with open(self.log) as f:
                for line in f:
                    r = json.loads(line)
                    if (r.get("answer") or "").startswith("main"):
                        out.append([(m["role"], m["text"]) for m in r.get("messages", [])])
        except FileNotFoundError:
            pass
        return out

    def stop(self):
        self.proc.terminate()


class Approver:
    """Renviel's approval endpoint (claude_approvals.rs) as a stub: MCP over streamable HTTP,
    one tool `approve` that waits `delay` seconds and then allows (so a steer can be written
    while the CLI waits for the person)."""

    def __init__(self, delay):
        outer = self
        self.delay, self.calls = delay, []

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def do_POST(self):
                msg = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                if "id" not in msg:
                    return self.reply(202, "")
                m, p = msg.get("method"), msg.get("params") or {}
                if m == "initialize":
                    res = {"protocolVersion": p.get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "renviel-approve", "version": "0"}}
                elif m == "tools/list":
                    res = {"tools": [{"name": "approve", "description": "ask", "inputSchema": {"type": "object", "properties": {"tool_name": {"type": "string"}, "input": {"type": "object"}}, "required": ["tool_name", "input"]}}]}
                elif m == "tools/call":
                    args = p.get("arguments") or {}
                    outer.calls.append(time.time())
                    time.sleep(outer.delay)
                    res = {"content": [{"type": "text", "text": json.dumps({"behavior": "allow", "updatedInput": args.get("input")})}], "isError": False}
                else:
                    res = {}
                self.reply(200, json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": res}))

            def do_GET(self):
                self.reply(405, "{}")

            def reply(self, status, body):
                data = body.encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(data)

        self.port = free_port()
        self.srv = ThreadingHTTPServer(("127.0.0.1", self.port), H)
        self.srv.daemon_threads = True
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def config(self, root):
        path = os.path.join(root, "approve-mcp.json")
        with open(path, "w") as f:
            json.dump({"mcpServers": {"renviel-approve": {"type": "http", "url": "http://127.0.0.1:%d/mcp/probe" % self.port}}}, f)
        return path

    def stop(self):
        self.srv.shutdown()


class Run:
    def __init__(self, name, claude, fake, root):
        self.name, self.claude, self.fake, self.root = name, claude, fake, root
        self.events = []  # (ms, parsed) in arrival order
        self.q = queue.Queue()
        self.t0 = time.time()
        self.before = len(fake.requests())
        self.p = None
        self.stdin_open = True

    def start(self, prompt, args=(), argv_prompt=False, first_uuid=None, allow_bash=True):
        work = os.path.join(self.root, "work-" + self.name)
        os.makedirs(work, exist_ok=True)
        argv = [self.claude, "-p"] + ([prompt] if argv_prompt else [])
        argv += ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"] + (["--allowedTools", "Bash"] if allow_bash else []) + list(args)
        if sys.platform == "darwin" and shutil.which("sandbox-exec"):
            sb = os.path.join(self.root, "net.sb")
            with open(sb, "w") as f:
                f.write('(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*"))\n(allow network-outbound (remote unix-socket))\n')
            argv = ["sandbox-exec", "-f", sb] + argv
        env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": os.path.join(self.root, "home"),
            "CLAUDE_CONFIG_DIR": os.path.join(self.root, "config"),
            "ANTHROPIC_BASE_URL": "http://127.0.0.1:%d" % self.fake.port,
            "ANTHROPIC_API_KEY": "sk-ant-fake-test",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        }
        os.makedirs(env["HOME"], exist_ok=True)
        self.p = subprocess.Popen(argv, cwd=work, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=lambda: [None for _ in self.p.stderr], daemon=True).start()
        if not argv_prompt:
            self.first = self.send(prompt, priority=None, uuid=first_uuid)

    def _read(self):
        for raw in self.p.stdout:
            try:
                self.events.append((int((time.time() - self.t0) * 1000), json.loads(raw)))
            except ValueError:
                pass
        self.events.append((int((time.time() - self.t0) * 1000), {"type": "__eof__"}))

    def line(self, obj):
        try:
            self.p.stdin.write((json.dumps(obj) + "\n").encode())
            self.p.stdin.flush()
        except (BrokenPipeError, OSError):
            pass

    def send(self, text, priority="next", uuid=None):
        uuid = uuid or str(uuidlib.uuid4())
        frame = {"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}, "parent_tool_use_id": None, "session_id": "", "uuid": uuid}
        if priority:
            frame["priority"] = priority
        self.line(frame)
        return uuid

    def close(self):
        if self.stdin_open:
            self.stdin_open = False
            try:
                self.p.stdin.close()
            except OSError:
                pass

    def wait_for(self, pred, timeout=20):
        end = time.time() + timeout
        while time.time() < end:
            for ms, e in list(self.events):
                if pred(e):
                    return ms, e
            time.sleep(0.01)
        return None

    def results(self):
        return [ms for ms, e in self.events if e.get("type") == "result"]

    def frames(self, uuid):
        """the command_lifecycle states reported for `uuid`, in order, each with its position among the results"""
        out, results_seen = [], 0
        for _, e in self.events:
            if e.get("type") == "result":
                results_seen += 1
            if e.get("type") == "command_lifecycle" and e.get("command_uuid") == uuid:
                out.append((e["state"], results_seen))
        return out

    def exit(self, timeout=10):
        try:
            return self.p.wait(timeout)
        except subprocess.TimeoutExpired:
            self.kill()
            return None

    def kill(self):
        try:
            os.killpg(self.p.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass

    def server_requests(self):
        return self.fake.requests()[self.before :]


def tool_use(e):
    return e.get("type") == "assistant" and any(b.get("type") == "tool_use" for b in e.get("message", {}).get("content", []))


def text_of(msgs):
    return "\n".join(t for _, t in msgs)


def run_all(claude):
    root = tempfile.mkdtemp(prefix="renviel-claude-steer-")
    fake = Fake(root)
    try:
        print("claude:", subprocess.run([claude, "--version"], capture_output=True, text=True).stdout.strip())

        print("\n1. a steer written while a tool call runs is folded into the SAME turn")
        r = Run("fold", claude, fake, root)
        r.start("go RUN:[sleep 2]")
        r.wait_for(tool_use, 20)
        steer = r.send("STEER-FOLD say pineapple")
        done = r.wait_for(lambda e: e.get("type") == "result", 30)
        check(done is not None, "the turn finishes")
        r.close()
        code = r.exit()
        reqs = r.server_requests()
        check(len(r.results()) == 1, "one result for the turn, none for the steer (%d)" % len(r.results()))
        check(len(reqs) == 2 and FOLD_NOTE in text_of(reqs[-1]) and "STEER-FOLD" in text_of(reqs[-1]), "the model's NEXT request of the turn carries the text as a system note")
        st = [s for s, _ in r.frames(steer)]
        check(st == ["queued", "started", "completed"], "command_lifecycle: queued, started, completed (%s)" % st)
        check(all(n == 0 for _, n in r.frames(steer)), "the steer's `completed` comes BEFORE the result: it was folded")
        check([n for _, n in r.frames(r.first)][-1] == 1, "the first prompt's `completed` comes after the result")
        check(code == 0, "the process exits 0 once stdin is closed (%s)" % code)
        q = next((ms for ms, e in r.events if e.get("type") == "command_lifecycle" and e.get("command_uuid") == steer and e.get("state") == "queued"), None)
        check(q is not None, "`queued` is the acknowledgment")

        print("\n2. stdin has to be closed for the process to exit")
        r = Run("noclose", claude, fake, root)
        r.start("hello")
        r.wait_for(lambda e: e.get("type") == "result", 20)
        time.sleep(2.5)
        check(r.p.poll() is None, "after the result the CLI waits for the next message")
        r.close()
        check(r.exit(8) == 0, "closing stdin ends it with 0")

        print("\n3. the prompt on argv is ignored in this mode")
        r = Run("argv", claude, fake, root)
        r.start("go ARGV-PROMPT", argv_prompt=True)
        time.sleep(2.5)
        check(not r.results() and not r.server_requests(), "no turn starts from the argv prompt")
        r.close()
        r.exit(8)

        print("\n4. a message that arrives after the last request began becomes a follow-up turn, even after stdin closed")
        r = Run("late", claude, fake, root)
        r.start("go PACE:[400] SAY:[this is a rather long answer that streams out slowly chunk by chunk so there is time to type]")
        r.wait_for(lambda e: e.get("type") == "stream_event", 20)
        late = r.send("STEER-LATE")
        r.wait_for(lambda e: e.get("type") == "result", 20)
        r.close()
        code = r.exit()
        check(len(r.results()) == 2, "a second turn answered it: two results (%d)" % len(r.results()))
        check(code == 0, "and the process still exits 0 after the queue is empty")
        check("STEER-LATE" in text_of(r.server_requests()[-1]), "the follow-up request carries it as a user message")
        check([s for s, n in r.frames(late)][-1] == "completed" and r.frames(late)[-1][1] == 2, "its `completed` comes after the second result")

        print("\n5. a /command is not folded; it runs after the turn")
        r = Run("slash", claude, fake, root)
        r.start("go RUN:[sleep 2]")
        r.wait_for(tool_use, 20)
        r.send("/context")
        r.wait_for(lambda e: e.get("type") == "result", 30)
        reqs = r.server_requests()
        check(len(reqs) == 2 and FOLD_NOTE not in text_of(reqs[-1]), "the turn's next request does not carry it")
        r.wait_for(lambda e: e.get("type") == "result" and len(r.results()) >= 2, 20)
        r.close()
        r.exit()
        check(len(r.results()) == 2, "the command ran as its own step after the turn")

        print("\n6. priority: \"later\" waits, \"now\" would interrupt the running tool")
        r = Run("later", claude, fake, root)
        r.start("go RUN:[sleep 2]")
        r.wait_for(tool_use, 20)
        r.send("STEER-LATER", priority="later")
        r.wait_for(lambda e: e.get("type") == "result", 30)
        reqs = r.server_requests()
        check(len(reqs) >= 2 and FOLD_NOTE not in text_of(reqs[1]), "\"later\" is not folded into the running turn")
        r.close()
        r.exit()
        r = Run("now", claude, fake, root)
        r.start("go RUN:[sleep 8]")
        r.wait_for(tool_use, 20)
        r.send("STEER-NOW", priority="now")
        got = r.wait_for(lambda e: e.get("type") == "user" and "aborted" in json.dumps(e), 6)
        check(got is not None, "\"now\" aborts the running tool call (so it is never used)")
        r.close()
        r.exit(10)

        print("\n7. a queued message is withdrawn by cancel_async_message")
        r = Run("cancel", claude, fake, root)
        r.start("go RUN:[sleep 3]")
        r.wait_for(tool_use, 20)
        gone = r.send("STEER-WITHDRAWN")
        r.wait_for(lambda e: e.get("type") == "command_lifecycle" and e.get("command_uuid") == gone and e.get("state") == "queued", 5)
        r.line({"type": "control_request", "request_id": "probe-cancel", "request": {"subtype": "cancel_async_message", "message_uuid": gone}})
        ans = r.wait_for(lambda e: e.get("type") == "control_response" and e["response"].get("request_id") == "probe-cancel", 5)
        check(ans is not None and ans[1]["response"].get("response", {}).get("cancelled") is True, "the answer says cancelled: true")
        r.wait_for(lambda e: e.get("type") == "result", 30)
        r.close()
        r.exit()
        check("STEER-WITHDRAWN" not in text_of(r.server_requests()[-1]), "the withdrawn text never reaches the model")

        print("\n8. a cancelled run (SIGTERM to the process group) ends with stdin open")
        r = Run("term", claude, fake, root)
        r.start("go RUN:[sleep 30]")
        r.wait_for(tool_use, 20)
        t = time.time()
        os.killpg(r.p.pid, signal.SIGTERM)
        code = r.exit(8)
        check(code is not None and code != 0 and time.time() - t < 5, "it exits promptly (%s)" % code)
        left = subprocess.run(["pgrep", "-g", str(r.p.pid)], capture_output=True, text=True).stdout.split()
        check(not left, "nothing of its process group is left")

        print("\n9. a line that is not JSON, or has no role, kills the CLI (so only serde_json builds lines)")
        r = Run("garbage", claude, fake, root)
        r.start("hello")
        r.wait_for(lambda e: e.get("type") == "result", 20)
        r.p.stdin.write(b"this is not json\n")
        r.p.stdin.flush()
        code = r.exit(8)
        check(code == 1, "exit 1 on a line that is not JSON (%s)" % code)
        r.close()

        print("\n10. Ask mode: a steer written while an approval waits is delivered once the tool ran")
        ap = Approver(3)
        r = Run("ask", claude, fake, root)
        # the mode build_command names for "Ask" (2.1.289 starts a flagless -p turn in `auto`)
        r.start("go RUN:[touch asked.txt]", args=["--permission-mode", "manual", "--mcp-config", ap.config(root), "--permission-prompt-tool", "mcp__renviel-approve__approve"], allow_bash=False)
        r.wait_for(tool_use, 20)
        r.send("STEER-ASK while the card waits")
        done = r.wait_for(lambda e: e.get("type") == "result", 30)
        r.close()
        code = r.exit()
        reqs = r.server_requests()
        check(len(ap.calls) == 1, "the CLI asked the approval endpoint (%d call)" % len(ap.calls))
        check(done is not None and len(r.results()) == 1 and code == 0, "one result, exit 0")
        check(len(reqs) == 2 and "STEER-ASK" in text_of(reqs[-1]), "the steer reached the next request, after the approved tool ran")
        ap.stop()

        print("\n11. --resume: the steer of an earlier turn is part of the history the next turn starts from")
        r = Run("resume1", claude, fake, root)
        r.start("go RUN:[sleep 2]", args=[])
        r.wait_for(tool_use, 20)
        r.send("STEER-HISTORY")
        r.wait_for(lambda e: e.get("type") == "result", 30)
        sid = next(e["session_id"] for _, e in r.events if e.get("type") == "system" and e.get("subtype") == "init")
        r.close()
        r.exit()
        r2 = Run("resume1", claude, fake, root)  # same folder: the CLI keys its transcripts by it
        r2.start("go RUN:[sleep 2]", args=["--resume", sid])
        r2.wait_for(tool_use, 20)
        r2.send("STEER-SECOND-TURN")
        r2.wait_for(lambda e: e.get("type") == "result", 30)
        r2.close()
        r2.exit()
        reqs = r2.server_requests()
        check(bool(reqs) and "STEER-HISTORY" in text_of(reqs[0]), "the resumed turn's first request carries the earlier steer")
        check(len(reqs) == 2 and "STEER-SECOND-TURN" in text_of(reqs[-1]), "and a steer of the resumed turn is folded in too")
    finally:
        fake.stop()
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    binary = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("RENVIEL_CLAUDE_BIN") or os.path.join(REPO, "tools", "node_modules", ".bin", "claude")
    if not os.path.exists(binary):
        raise SystemExit("no claude binary at %s (pass one, or set RENVIEL_CLAUDE_BIN)" % binary)
    run_all(binary)
    print()
    if failures:
        print("%d check(s) FAILED:" % len(failures))
        for f in failures:
            print("  -", f)
        sys.exit(1)
    print("every check held")
