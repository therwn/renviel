#!/usr/bin/env python3
# A fake OpenAI Responses API for testing supervised Codex turns without an
# account (codex_rpc.rs `real_app_server`): the first request gets a shell
# tool call, the next one (carrying the tool's output) a short answer.
#   python3 src-tauri/scripts/fake-responses.py 18777 "touch approved.txt" [log]
# Tool names follow what codex offers in the request (exec_command on
# codex-cli 0.157.1; shell_command / shell on others). "VIEW: <path>" in the
# prompt calls view_image instead (the app-server reports an imageView item).
# A review request (`review/start`: the request carries Codex's review rubric,
# "overall_correctness") is answered with FAKE_REVIEW (the JSON Codex expects
# of its reviewer), else with one finding on no file.
import json, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os, re, time
PORT = int(sys.argv[1])
CMD = sys.argv[2] if len(sys.argv) > 2 else "touch approved.txt"
# CMD "-" = no tool call: a text answer streamed as FAKE_DELTAS pieces,
# FAKE_DELTA_MS apart (latency probes: what shows when, exec vs app-server)
TEXT_ONLY = CMD == "-"
DELTAS = int(os.environ.get("FAKE_DELTAS", "0"))
DELTA_MS = int(os.environ.get("FAKE_DELTA_MS", "50"))
log = open(sys.argv[3] if len(sys.argv) > 3 else "/dev/stderr", "a")
def sse(h, ev):
    h.wfile.write(f"event: {ev['type']}\ndata: {json.dumps(ev)}\n\n".encode()); h.wfile.flush()
class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def do_GET(self):
        self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers()
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        tools = [t.get("name") or t.get("type") for t in body.get("tools", [])]
        web = [t for t in body.get("tools", []) if t.get("type") == "web_search"]
        inp = body.get("input", [])
        # what the model answers depends on the latest thing in the thread: a
        # tool's output → the final message, a user message → a tool call (a
        # resumed thread carries the earlier turns' outputs in its history)
        has_output = False
        for i in reversed(inp):
            if not isinstance(i, dict):
                continue
            if i.get("type") in ("function_call_output", "custom_tool_call_output"):
                has_output = True
                break
            if i.get("type") == "message" and i.get("role") == "user":
                break
        # every user message of the thread so far (120 chars each): a resumed
        # or steered thread shows what the model was given
        user_texts = ["".join(c.get("text", "") for c in i.get("content", []) if isinstance(c, dict))[:120]
                      for i in inp if isinstance(i, dict) and i.get("type") == "message" and i.get("role") == "user"]
        print(json.dumps({"path": self.path, "model": body.get("model"), "reasoning": body.get("reasoning"), "service_tier": body.get("service_tier"), "auth": self.headers.get("Authorization"), "tools": tools, "web": web, "has_output": has_output, "user_texts": user_texts, "last": inp[-1] if inp else None})[:3000], file=log, flush=True)
        # "RUN: <cmd>" in the latest user message overrides the server's command
        cmd = CMD
        # "ASK: <json args>" asks the person through codex's request_user_input
        # tool instead (FAKE_DUMP_TOOL=<name> logs that tool's definition once)
        ask = None
        call_any = None
        view = None
        dump = os.environ.get("FAKE_DUMP_TOOL")
        if dump:
            for t in body.get("tools", []):
                if t.get("name") == dump:
                    print("tool " + json.dumps(t), file=log, flush=True)
        for i in reversed(inp):
            if isinstance(i, dict) and i.get("type") == "message" and i.get("role") == "user":
                txt = "".join(c.get("text", "") for c in i.get("content", []) if isinstance(c, dict))
                m = re.search(r"RUN: (.+)", txt)
                if m:
                    cmd = m.group(1).strip()
                m = re.search(r"ASK: (\{.+\})", txt, re.S)
                if m:
                    ask = m.group(1).strip()
                # "CALL: <tool name> <json args>" calls any tool codex offers
                # (an MCP tool: `mcp__<server>/<tool>`; FAKE_DUMP_TOOL shows a definition)
                m = re.search(r"CALL: (\S+) (\{.*\})", txt, re.S)
                if m:
                    call_any = (m.group(1), m.group(2).strip())
                # "VIEW: <path>" = the model looks at an image (codex's
                # view_image tool; the app-server reports an imageView item)
                m = re.search(r"VIEW: (\S+)", txt)
                if m:
                    view = m.group(1).strip()
                break
        review = None
        if "overall_correctness" in json.dumps(body.get("instructions", "")) + json.dumps(inp):
            review = os.environ.get("FAKE_REVIEW") or json.dumps({
                "findings": [{"title": "[P2] Look again", "body": "Something is off.", "confidence_score": 0.5, "priority": 2,
                              "code_location": {"absolute_file_path": "/nowhere", "line_range": {"start": 1, "end": 1}}}],
                "overall_correctness": "patch is incorrect", "overall_explanation": "One problem.", "overall_confidence_score": 0.5})
            print("-> review", review[:300], file=log, flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        rid = "resp_%d" % (2 if has_output else 1)
        sse(self, {"type": "response.created", "response": {"id": rid}})
        if not has_output and not TEXT_ONLY and review is None:
            if call_any is not None:
                call = {"type": "function_call", "name": call_any[0], "arguments": call_any[1], "call_id": "call_1"}
                # "<namespace>/<name>": a tool inside a namespace (codex lists an
                # MCP server's tools as the namespace `mcp__<server>`)
                if "/" in call_any[0]:
                    call["namespace"], call["name"] = call_any[0].split("/", 1)
            elif view is not None and "view_image" in tools:
                call = {"type": "function_call", "name": "view_image", "arguments": json.dumps({"path": view}), "call_id": "call_1"}
            elif ask is not None:
                call = {"type": "function_call", "name": "request_user_input", "arguments": ask, "call_id": "call_1"}
            elif "shell_command" in tools:
                call = {"type": "function_call", "name": "shell_command", "arguments": json.dumps({"command": cmd}), "call_id": "call_1"}
            elif "exec_command" in tools:
                call = {"type": "function_call", "name": "exec_command", "arguments": json.dumps({"cmd": cmd}), "call_id": "call_1"}
            else:
                call = {"type": "function_call", "name": "shell", "arguments": json.dumps({"command": ["bash", "-lc", cmd]}), "call_id": "call_1"}
            print("-> call", json.dumps(call), file=log, flush=True)
            sse(self, {"type": "response.output_item.done", "output_index": 0, "item": call})
        else:
            text = review if review is not None else "Done — the command ran."
            if os.environ.get("FAKE_REASONING"):
                sse(self, {"type": "response.output_item.added", "output_index": 0, "item": {"type": "reasoning", "id": "rs_1", "summary": []}})
                sse(self, {"type": "response.reasoning_summary_part.added", "item_id": "rs_1", "output_index": 0, "summary_index": 0, "part": {"type": "summary_text", "text": ""}})
                for piece in ["Thinking ", "about ", "the ", "question."]:
                    time.sleep(0.03)
                    sse(self, {"type": "response.reasoning_summary_text.delta", "item_id": "rs_1", "output_index": 0, "summary_index": 0, "delta": piece})
                sse(self, {"type": "response.output_item.done", "output_index": 0, "item": {"type": "reasoning", "id": "rs_1", "summary": [{"type": "summary_text", "text": "Thinking about the question."}]}})
            if DELTAS:
                pieces = [f"piece{i} " for i in range(DELTAS)]
                text = "".join(pieces).strip()
                sse(self, {"type": "response.output_item.added", "output_index": 0, "item": {"type": "message", "role": "assistant", "id": "msg_1", "content": []}})
                for piece in pieces:
                    time.sleep(DELTA_MS / 1000)
                    sse(self, {"type": "response.output_text.delta", "item_id": "msg_1", "output_index": 0, "content_index": 0, "delta": piece})
            msg = {"type": "message", "role": "assistant", "id": "msg_1", "content": [{"type": "output_text", "text": text}]}
            sse(self, {"type": "response.output_item.done", "output_index": 0, "item": msg})
        sse(self, {"type": "response.completed", "response": {"id": rid, "usage": {"input_tokens": 120, "input_tokens_details": {"cached_tokens": 100}, "output_tokens": 12, "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": 132}}})
        self.close_connection = True
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
