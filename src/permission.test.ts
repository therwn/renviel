import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import { isSearchable } from "./lib/search";
import { READ_ONLY_TURN } from "./lib/permission";
import { sessionMarkdown } from "./lib/export";

const msg = (role: ChatMsg["role"], kind: string, text = "", detail?: string): ChatMsg => ({
  role,
  kind,
  text,
  ts: 100 + Math.floor(Math.random() * 1e6),
  detail: detail ?? null,
});
const ended = [msg("user", "text", "weather?"), msg("agent", "text", "Web tools were rejected."), msg("system", "permission", "", "web")];

describe("a refused tool's row in an old transcript", () => {
  // the retired Cursor CLI couldn't ask; the runner kept such a row for a card
  it("is not a conversation line, and draws nothing", () => {
    expect(isSearchable(msg("system", "permission"))).toBe(false);
    const md = sessionMarkdown({ title: "t", workdir: "/w", messages: ended }, (k) => String(k));
    expect(md).toContain("Web tools were rejected.");
    expect(md).not.toMatch(/permission/i);
    expect(SRC["./components/Chat.tsx"]).toMatch(/m\.role === "system" && m\.kind === "permission"\) \{\n\s+return null;/);
  });
});

const SRC = import.meta.glob(["./lib/*.ts", "./App.tsx", "./components/Chat.tsx", "./components/SessionWindow.tsx", "../src-tauri/src/main.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("the one-turn permission override", () => {
  it("only lowers: a read-only turn", () => {
    expect(READ_ONLY_TURN).toBe("read-only");
  });

  it("is passed only by the person's own road, never by an unattended sender", () => {
    // workflows, automations, the issue queue, the goal loop and verify all live in
    // lib/ and call sendTo(sid, text): none of them names the override
    for (const [f, text] of Object.entries(SRC)) {
      if (!f.startsWith("./lib/") || f === "./lib/permission.ts" || f === "./lib/session-window-host.ts") continue;
      expect(text, f).not.toMatch(/permOverride|perm_override/);
    }
    // a session window's host sends only when its person does (no timer, no queue):
    // its `send` takes the override and hands it to send_message, and nothing else names it
    const host = SRC["./lib/session-window-host.ts"];
    expect(host).toMatch(/send = async \(text: string, attachments: string\[\] = \[\], truncateIdx\?: number, permOverride\?: PermOverride\)/);
    expect([...host.matchAll(/api\.sendMessage\([^)]*permOverride\)/g)]).toHaveLength(2);
    expect(SRC["./components/SessionWindow.tsx"]).toMatch(/onSend=\{\(text, attachments, truncateIdx, permOverride\) => host\.send\(text, attachments, truncateIdx, permOverride\)\}/);
    // App: `send` (the composer's road) forwards it to sendTo; every other
    // sendTo call (queue dispatcher, resume, workflows, automations...) has no such argument
    const app = SRC["./App.tsx"];
    const withIt = [...app.matchAll(/sendTo\([^)]*permOverride[^)]*\)/g)];
    expect(withIt).toHaveLength(1);
    // no source raises a turn's permission
    for (const [f, text] of Object.entries(SRC)) if (!f.endsWith(".rs")) expect(text, f).not.toMatch(/permOverride\?: "force"|undefined, "force"\)/);
  });
});

describe("the backend's side of the override", () => {
  it("has the check", () => {
    expect(SRC["../src-tauri/src/main.rs"]).toContain("fn resolve_perm_override");
  });
});
