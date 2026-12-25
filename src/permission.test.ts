import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import { isSearchable } from "./lib/search";
import { PERM_OVERRIDE, READ_ONLY_TURN, permissionCard } from "./lib/permission";
import { sessionMarkdown } from "./lib/export";
import { chat } from "./locales/chat";

const msg = (role: ChatMsg["role"], kind: string, text = "", detail?: string): ChatMsg => ({
  role,
  kind,
  text,
  ts: 100 + Math.floor(Math.random() * 1e6),
  detail: detail ?? null,
});
const ended = [msg("user", "text", "weather?"), msg("agent", "text", "Web tools were rejected."), msg("system", "permission", "", "web")];
const base = { running: false, provider: "cursor" as const, mode: "default" };

describe("the permission card", () => {
  it("shows at the end of a Cursor turn that was declined something, with Allow", () => {
    const c = permissionCard(ended, base);
    expect(c).toMatchObject({ kind: "web", detail: "", index: 2, canAllow: true });
    const sh = permissionCard([...ended.slice(0, 2), msg("system", "permission", "ls -la", "shell")], base);
    expect(sh).toMatchObject({ kind: "shell", detail: "ls -la" });
    // an unknown kind reads as "other"
    expect(permissionCard([msg("system", "permission", "x", "weird")], base)?.kind).toBe("other");
  });

  it("is not offered while a turn runs, for other providers, or once the transcript moved on", () => {
    expect(permissionCard(ended, { ...base, running: true })).toBeNull();
    for (const provider of ["codex", "claude", "pi", "opencode"] as const) {
      expect(permissionCard(ended, { ...base, provider })).toBeNull();
    }
    expect(permissionCard([...ended, msg("user", "text", "next")], base)).toBeNull();
    expect(permissionCard([...ended, msg("system", "error", "boom")], base)).toBeNull();
    expect(permissionCard([msg("user", "text", "hi"), msg("agent", "text", "ok")], base)).toBeNull();
    // a second opinion or the hidden summary row after it doesn't hide it
    expect(permissionCard([...ended, msg("agent", "second", "review"), msg("system", "turn")], base)).not.toBeNull();
  });

  it("offers Allow only where a retry with everything allowed makes sense", () => {
    expect(permissionCard(ended, { ...base, mode: "default" })?.canAllow).toBe(true);
    expect(permissionCard(ended, { ...base, mode: "sandbox" })?.canAllow).toBe(true);
    // read-only modes: the explanation only, never Allow
    for (const mode of ["ask", "plan"]) expect(permissionCard(ended, { ...base, mode })?.canAllow).toBe(false);
    // everything is allowed already: nothing a retry could change
    expect(permissionCard(ended, { ...base, mode: "force" })?.canAllow).toBe(false);
  });

  it("is a card, not a conversation line", () => {
    expect(isSearchable(msg("system", "permission"))).toBe(false);
    const md = sessionMarkdown({ title: "t", workdir: "/w", messages: ended }, (k) => String(k));
    expect(md).not.toMatch(/permission/i);
  });
});

const SRC = import.meta.glob(["./lib/*.ts", "./App.tsx", "./components/Chat.tsx", "./components/SessionWindow.tsx", "../src-tauri/src/main.rs"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("the one-turn permission override", () => {
  it("is Cursor's force, or a read-only turn", () => {
    expect(PERM_OVERRIDE).toBe("force");
    expect(READ_ONLY_TURN).toBe("read-only");
  });

  it("is passed only by the permission card's road, never by an unattended sender", () => {
    // workflows, automations, the issue queue, the goal loop and verify all live in
    // lib/ and call sendTo(sid, text): none of them names the override
    for (const [f, text] of Object.entries(SRC)) {
      // (suggest-notes.ts names the read-only one, which only lowers)
      if (!f.startsWith("./lib/") || f === "./lib/permission.ts" || f === "./lib/session-window-host.ts") continue;
      expect(text, f).not.toMatch(/permOverride|perm_override|PERM_OVERRIDE/);
    }
    // a session window's host sends only when its person does (no timer, no queue):
    // its `send` takes the card's override and hands it to send_message, and nothing else names it
    const host = SRC["./lib/session-window-host.ts"];
    expect(host).not.toMatch(/PERM_OVERRIDE/);
    expect(host).toMatch(/send = async \(text: string, attachments: string\[\] = \[\], truncateIdx\?: number, permOverride\?: "force" \| "read-only"\)/);
    expect([...host.matchAll(/api\.sendMessage\([^)]*permOverride\)/g)]).toHaveLength(2);
    expect(SRC["./components/SessionWindow.tsx"]).toMatch(/onSend=\{\(text, attachments, truncateIdx, permOverride\) => host\.send\(text, attachments, truncateIdx, permOverride\)\}/);
    // App: `send` (the composer / card road) forwards it to sendTo; every other
    // sendTo call (queue dispatcher, resume, workflows, automations...) has no such argument
    const app = SRC["./App.tsx"];
    expect(app).not.toMatch(/PERM_OVERRIDE/);
    const withIt = [...app.matchAll(/sendTo\([^)]*permOverride[^)]*\)/g)];
    expect(withIt).toHaveLength(1);
    // only the chat's card passes the constant
    expect(SRC["./components/Chat.tsx"].match(/PERM_OVERRIDE\)/g)).toHaveLength(1);
  });
});

describe("the backend's side of the override", () => {
  it("has the check and its test", () => {
    const rs = SRC["../src-tauri/src/main.rs"];
    expect(rs).toContain("fn resolve_perm_override");
    expect(rs).toContain("the_permission_override_is_cursor_force_for_a_person_only");
  });
});

describe("what the card's Allow says it does", () => {
  // cursor-agent has no per-command allow (`--force` is all it takes), so the
  // retry is the whole request again with Force for that turn: whatever else
  // the model runs in it runs too, not only the action on the card
  it("names the turn, never one action", () => {
    for (const lang of ["en", "tr"] as const) {
      const l: Record<string, string> = chat[lang];
      expect(l["chat.perm.allow"], lang).not.toMatch(/once|bir kez/i);
      expect(l["chat.perm.allowTip"], lang).toMatch(/Force/);
    }
    expect(chat.en["chat.perm.allow"]).toBe("Allow for this turn");
    expect(chat.en["chat.perm.allowTip"]).toMatch(/every action/);
    expect(SRC["./components/Chat.tsx"]).toMatch(/onClick=\{onAllow\} title=\{t\("chat\.perm\.allowTip"\)\}/);
  });
});
