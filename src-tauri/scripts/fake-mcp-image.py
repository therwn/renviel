#!/usr/bin/env python3
"""fake-mcp-image.py

A tiny stdio MCP server whose tools return an MCP `image` content block, the
way a browser server's screenshot tool does (Playwright MCP's
`browser_take_screenshot`, Chrome DevTools MCP's `take_screenshot`).  It is a
test fixture: it needs no browser, no network and no account, so the path
"a tool returns a picture -> the chat shows a thumbnail" can be run offline
against the real Claude Code / Codex binaries (see `agent_images.rs`).

Tools
  take_screenshot   {}            -> [text, image/png]   (a 24x16 red PNG)
  image_only        {}            -> [image/png]
  two_images        {}            -> [image/png, image/png]  (red, then blue)
  not_an_image      {}            -> [text]

Transport: newline-delimited JSON-RPC 2.0 on stdin / stdout (the MCP stdio
transport).  Set FAKE_MCP_LOG=<file> to append every received message there.
"""
import base64
import json
import os
import struct
import sys
import zlib

LOG = os.environ.get("FAKE_MCP_LOG")


def png(w, h, rgb):
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    row = b"\x00" + bytes(rgb) * w
    raw = row * h
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def b64(w, h, rgb):
    return base64.b64encode(png(w, h, rgb)).decode()


RED = b64(24, 16, (220, 40, 40))
BLUE = b64(24, 16, (40, 60, 220))


def image(data):
    return {"type": "image", "data": data, "mimeType": "image/png"}


def text(s):
    return {"type": "text", "text": s}


TOOLS = {
    "take_screenshot": ("Take a screenshot of the page", lambda: [text("Took a screenshot of the viewport."), image(RED)]),
    "image_only": ("Return only a picture", lambda: [image(RED)]),
    "two_images": ("Return two pictures", lambda: [image(RED), image(BLUE)]),
    "not_an_image": ("Return only text", lambda: [text("no picture here")]),
}


def send(msg):
    sys.stdout.write(json.dumps(msg, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        if LOG:
            with open(LOG, "a") as f:
                f.write(line + "\n")
        try:
            m = json.loads(line)
        except ValueError:
            continue
        method, mid = m.get("method"), m.get("id")
        if mid is None:  # a notification
            continue
        if method == "initialize":
            ver = (m.get("params") or {}).get("protocolVersion") or "2025-06-18"
            send({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": ver,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "fake-mcp-image", "version": "0.0.1"},
            }})
        elif method == "tools/list":
            tools = [
                {
                    "name": n,
                    "description": d,
                    "inputSchema": {"type": "object", "properties": {}},
                    # a read-only hint, like Playwright MCP's screenshot tool
                    "annotations": {"readOnlyHint": True},
                }
                for n, (d, _) in TOOLS.items()
            ]
            send({"jsonrpc": "2.0", "id": mid, "result": {"tools": tools}})
        elif method == "tools/call":
            name = (m.get("params") or {}).get("name")
            if name in TOOLS:
                send({"jsonrpc": "2.0", "id": mid, "result": {"content": TOOLS[name][1](), "isError": False}})
            else:
                send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool " + str(name)}})
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": mid, "result": {}})
        else:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found"}})


if __name__ == "__main__":
    main()
