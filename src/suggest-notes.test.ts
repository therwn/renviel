import { describe, expect, it, vi } from "vitest";
import type { ChatMsg } from "./api";
import { dict, t } from "./i18n";
import {
  NOTES_ANSWERED_KEY,
  NOTES_FRESH_MS,
  NOTES_IDLE_MS,
  NOTES_MIN_REQUESTS,
  NOTES_PROMPT_KEY,
  NOTES_WHY,
  goalSeesSend,
  isMemoryProposeRow,
  isNotesPrompt,
  markNotesAnswered,
  memoryAutoKeeps,
  notesAnswered,
  notesBlock,
  notesDue,
  notesOfferAt,
  notesTurn,
  notesWorthAsking,
  requestCount,
} from "./lib/suggest-notes";
import { READ_ONLY_PROVIDERS, isReadOnlyPerm, readOnlyPermOf } from "./providers";
import { proposedFrom } from "./lib/memory";
import { OPTIONAL_TOPICS } from "./lib/agents";
import { forget, mayOffer, setNever, setSuggestionsOn } from "./lib/agent-memory";
import chatSrc from "./components/Chat.tsx?raw";
import menuSrc from "./components/SessionMenu.tsx?raw";
import paletteSrc from "./components/CommandPalette.tsx?raw";
import appSrc from "./App.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import cardSrc from "./components/NotesSuggestCard.tsx?raw";
import memorySrc from "./lib/memory.ts?raw";
import toolsRs from "../src-tauri/src/renviel_tools.rs?raw";
import modelRs from "../src-tauri/src/model.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });

const T0 = 1_800_000_000;
const user = (text: string, ts: number, kind = "text"): ChatMsg => ({ role: "user", kind, text, ts });
const reply = (ts: number): ChatMsg => ({ role: "agent", kind: "text", text: "Done.", ts, turn: { duration_ms: 1000 } as ChatMsg["turn"] });
/** `n` requests, each answered */
const session = (n: number): ChatMsg[] => Array.from({ length: n }, (_, i) => [user(`ask ${i}`, T0 + i * 10), reply(T0 + i * 10 + 5)]).flat();

const ok = { running: false, goalRunning: false, agentTools: true, memoryOn: true, reach: true, autoKeep: false, hasMessages: true };
/** a moment just after the session's last row */
const NOW = (T0 + 1000) * 1000;
const free = { block: null, unattended: false, may: true, answered: false, typing: false, proposed: false };

describe("Suggest notes from this session", () => {
  it("says why it can't run, the first reason that holds", () => {
    expect(notesBlock(ok)).toBeNull();
    expect(notesBlock({ ...ok, running: true, agentTools: false })).toBe("running");
    expect(notesBlock({ ...ok, goalRunning: true, agentTools: false })).toBe("goal");
    expect(notesBlock({ ...ok, agentTools: false, memoryOn: false })).toBe("tools");
    expect(notesBlock({ ...ok, memoryOn: false, reach: false })).toBe("memory");
    expect(notesBlock({ ...ok, reach: false, autoKeep: true })).toBe("reach");
    expect(notesBlock({ ...ok, autoKeep: true, hasMessages: false })).toBe("autokeep");
    expect(notesBlock({ ...ok, hasMessages: false })).toBe("empty");
    // every reason is worded in both languages
    for (const k of Object.values(NOTES_WHY)) for (const lang of ["en", "tr"] as const) expect((dict[lang] as Record<string, string>)[k], `${lang} ${k}`).toBeTruthy();
  });

  it("finds a memory_propose call on every CLI's row", () => {
    expect(isMemoryProposeRow("mcp__renviel__memory_propose", "{}")).toBe(true);
    expect(isMemoryProposeRow("renviel_memory_propose", "")).toBe(true);
    expect(isMemoryProposeRow("mcp_tool_call", "memory_propose")).toBe(true);
    expect(isMemoryProposeRow("mcp_tool_call", "renviel/memory_propose {…}")).toBe(true);
    expect(isMemoryProposeRow("mcp_tool_call", "show_visual")).toBe(false);
    expect(isMemoryProposeRow("Bash", "grep memory_propose src")).toBe(false);
    // the tool keeps its name (renviel_tools.rs)
    expect(toolsRs).toContain('"name": "memory_propose"');
  });

  it("is offered in a long session whose last turn finished, NOTES_IDLE_MS after its last row", () => {
    expect(NOTES_MIN_REQUESTS).toBe(12);
    expect(notesDue(session(11), NOW)).toBeNull();
    const s = session(12);
    expect(requestCount(s)).toBe(12);
    expect(notesDue(s, NOW)).toBe((T0 + 11 * 10 + 5) * 1000 + NOTES_IDLE_MS);
    // a steer joined a running turn: no request of its own
    const steered = [...session(11), user("also this", T0 + 200, "steered"), reply(T0 + 205)];
    expect(requestCount(steered)).toBe(11);
    expect(notesDue(steered, NOW)).toBeNull();
  });

  it("is offered only when the session just went quiet, not when an old one is opened again", () => {
    const s = session(12);
    const last = (T0 + 11 * 10 + 5) * 1000;
    expect(notesDue(s, last + NOTES_FRESH_MS)).toBe(last + NOTES_IDLE_MS);
    expect(notesDue(s, last + NOTES_FRESH_MS + 1)).toBeNull();
    // weeks later (or carried over from a terminal long after)
    expect(notesDue(s, last + 21 * 86_400_000)).toBeNull();
    expect(notesDue([], NOW)).toBeNull();
    // the chat asks with the time it reads the transcript
    expect(chatSrc).toContain("notesDue(msgs, Date.now())");
  });

  it("is not offered after a failed turn, once a note came from the session, or once it was sent there", () => {
    const failed = [...session(12), user("one more", T0 + 300), { role: "system", kind: "error", text: "boom", ts: T0 + 301 } as ChatMsg];
    expect(notesDue(failed, NOW)).toBeNull();
    const proposed = [...session(12)];
    proposed.splice(3, 0, { role: "tool", kind: "mcp__renviel__memory_propose", text: '{"scope":"project"}', ts: T0 + 12 } as ChatMsg);
    expect(notesDue(proposed, NOW)).toBeNull();
    for (const lang of ["en", "tr"] as const) {
      const sent = [...session(12), user(t(lang, NOTES_PROMPT_KEY), T0 + 400), reply(T0 + 410)];
      expect(notesDue(sent, NOW), lang).toBeNull();
    }
  });

  it("waits for everything else: the action can run, not a run session, may offer, unanswered, nothing typed, nothing waiting", () => {
    expect(notesOfferAt({ ...free, due: 5 })).toBe(5);
    // not known yet (the answers are asked only once the rest allows it): no
    // card that would show and then go
    expect(notesOfferAt({ ...free, due: 5, unattended: null })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, proposed: null })).toBeNull();
    expect(notesWorthAsking({ ...free, due: 5 })).toBe(true);
    expect(notesWorthAsking({ ...free, due: 5, typing: true })).toBe(false);
    expect(notesWorthAsking({ ...free, due: null })).toBe(false);
    // the chat passes the tri-state answers through, and the proposals read null until loaded
    expect(chatSrc).toContain("notesOfferAt({ ...notesBase, unattended: notesRunKnown ? notesRunOf.run : null, proposed: proposedHere })");
    expect(memorySrc).toContain("return ask && list ? proposedFrom(list, sessionId) : null;");
    expect(notesOfferAt({ ...free, due: null })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, block: "running" })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, unattended: true })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, may: false })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, answered: true })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, typing: true })).toBeNull();
    expect(notesOfferAt({ ...free, due: 5, proposed: true })).toBeNull();
    expect(proposedFrom([{ id: "1", key: "global", folder: "", text: "x", from_session: "a", at: 0 }], "a")).toBe(true);
    expect(proposedFrom([{ id: "1", key: "global", folder: "", text: "x", from_session: "a", at: 0 }], "b")).toBe(false);
  });

  it("comes once per session, and follows the suggestions' switches", () => {
    store.clear();
    expect(notesAnswered("s1")).toBe(false);
    markNotesAnswered("s1");
    markNotesAnswered("s1");
    expect(notesAnswered("s1")).toBe(true);
    expect(JSON.parse(store.get(NOTES_ANSWERED_KEY)!)).toEqual(["s1"]);
    for (let i = 0; i < 250; i++) markNotesAnswered(`x${i}`);
    expect(JSON.parse(store.get(NOTES_ANSWERED_KEY)!)).toHaveLength(200);
    // an optional kind: the one switch, its own switch
    expect(OPTIONAL_TOPICS).toContain("notes");
    expect(mayOffer("notes")).toBe(true);
    setSuggestionsOn(false);
    expect(mayOffer("notes")).toBe(false);
    setSuggestionsOn(true);
    setNever("notes", true);
    expect(mayOffer("notes")).toBe(false);
    setNever("notes", false);
    expect(mayOffer("notes")).toBe(true);
    // Forget (the kind, or everything) clears the sessions where it was answered
    markNotesAnswered("s2");
    forget("context");
    expect(notesAnswered("s2")).toBe(true);
    forget("notes");
    expect(notesAnswered("s2")).toBe(false);
    markNotesAnswered("s3");
    forget();
    expect(notesAnswered("s3")).toBe(false);
  });

  it("is housekeeping for the goal loop: an armed loop doesn't start with it", () => {
    for (const lang of ["en", "tr"] as const) {
      expect(isNotesPrompt(t(lang, NOTES_PROMPT_KEY)), lang).toBe(true);
      expect(isNotesPrompt(`  ${t(lang, NOTES_PROMPT_KEY)}\n`), lang).toBe(true);
      expect(goalSeesSend(t(lang, NOTES_PROMPT_KEY)), lang).toBe(false);
    }
    expect(goalSeesSend("/compact")).toBe(false);
    expect(goalSeesSend("fix the login bug")).toBe(true);
    expect(isNotesPrompt("Look back over this conversation")).toBe(false);
    // App's send asks it before telling the loop a person sent
    expect(appSrc).toMatch(/const request = goalSeesSend\(text\);\s+if \(request\) goalRef\.current\?\.personSends\(id\);/);
    // and the action waits while a loop drives the session, in the chat and in App
    expect(chatSrc).toContain('goalRunning: goalCtl?.run?.status === "running"');
    expect(appSrc).toContain("goalRunning: verify.goal.busy(s.id)");
  });

  it("waits while proposals are kept without asking, unless the account's mode is read-only", () => {
    expect(memoryAutoKeeps(false, "claude", "default")).toBe(false);
    expect(memoryAutoKeeps(true, "claude", "default")).toBe(true);
    expect(memoryAutoKeeps(true, "claude", "plan")).toBe(false);
    expect(memoryAutoKeeps(true, "codex", "plan")).toBe(false);
    expect(memoryAutoKeeps(true, "codex", "read-only")).toBe(false);
    expect(memoryAutoKeeps(true, "cursor", "ask")).toBe(false);
    expect(memoryAutoKeeps(true, "pi", "read")).toBe(false);
    expect(memoryAutoKeeps(true, "grok", "plan")).toBe(true);
    expect(isReadOnlyPerm("opencode", "plan")).toBe(true);
    expect(isReadOnlyPerm("antigravity", "default")).toBe(false);
    // the backend's rule it mirrors: auto-accept only on a turn that may act
    expect(toolsRs).toContain("let auto = store.settings.memory_auto_accept && !read_only;");
    expect(modelRs).toContain('matches!((self, perm), (Provider::Codex, "plan") | (Provider::Cursor, "ask"))');
    // the turn's own mode is what counts (notesTurn below)
    expect(chatSrc).toContain("autoKeep: memoryAutoKeeps(!!props.memoryAutoKeep, provider, notesMode.perm)");
    expect(appSrc).toContain("autoKeep: memoryAutoKeeps(!!settings?.memory_auto_accept, prof.provider, turn.perm)");
  });

  it("runs in the provider's read-only mode for that turn wherever the tools still reach it", () => {
    // Codex, Claude, OpenCode: lowered from a mode that acts, so auto-accept can't keep the notes
    expect(notesTurn("codex", false, "workspace-write")).toEqual({ lower: "read-only", perm: "read-only" });
    expect(notesTurn("claude", false, "bypassPermissions")).toEqual({ lower: "read-only", perm: "plan" });
    expect(notesTurn("opencode", true, "build")).toEqual({ lower: "read-only", perm: "plan" });
    expect(memoryAutoKeeps(true, "claude", notesTurn("claude", false, "acceptEdits").perm)).toBe(false);
    // already read-only: its own mode, nothing sent
    expect(notesTurn("codex", false, "plan")).toEqual({ lower: undefined, perm: "plan" });
    expect(notesTurn("claude", false, "plan")).toEqual({ lower: undefined, perm: "plan" });
    // Cursor and Pi lose Renviel's tools in their read-only modes; Copilot, Grok,
    // Antigravity have none: the account's own mode, and auto-accept still blocks it
    expect(notesTurn("cursor", true, "default")).toEqual({ lower: undefined, perm: "default" });
    expect(notesTurn("pi", true, "all")).toEqual({ lower: undefined, perm: "all" });
    for (const p of ["copilot", "grok", "antigravity"] as const) expect(notesTurn(p, true, "default").lower).toBeUndefined();
    expect(memoryAutoKeeps(true, "cursor", notesTurn("cursor", true, "default").perm)).toBe(true);
    // readOnlyPermOf mirrors model.rs read_only_perm, and agrees with READ_ONLY_PROVIDERS
    for (const p of ["codex", "claude", "opencode", "cursor", "pi", "copilot", "grok", "antigravity"] as const) {
      const ro = readOnlyPermOf(p);
      expect(ro !== null, p).toBe(READ_ONLY_PROVIDERS.includes(p));
      if (ro) expect(isReadOnlyPerm(p, ro), p).toBe(true);
    }
    expect(modelRs).toContain('Provider::Codex => Some("read-only")');
    // both roads send it: the chat (menu, /notes, the avatar's card) and App (sidebar menu, ⌘K)
    expect(chatSrc).toContain("sendRef.current(t(NOTES_PROMPT_KEY), undefined, undefined, notesMode.lower)");
    expect(appSrc).toContain("void send(tt(NOTES_PROMPT_KEY), [], undefined, lower, sid)");
    expect(appSrc).toContain("suggestNotes(s.id, prof.provider, turn.lower)");
    // the backend lowers it (and never raises with it), and the proposal tools
    // say readOnlyHint on a read-only turn, or Claude's plan mode refuses them
    expect(mainRs).toContain('if req == "read-only" {');
    expect(toolsRs).toContain('"annotations": {"readOnlyHint": read_only}');
  });

  it("asks for durable notes through memory_propose, no secrets, nothing changed, in both languages", () => {
    const en = t("en", NOTES_PROMPT_KEY);
    const tr = t("tr", NOTES_PROMPT_KEY);
    expect(en).toContain("memory_propose");
    expect(en).toMatch(/secrets/);
    expect(en).toMatch(/Don't change any files/);
    expect(en).toMatch(/one line/);
    expect(tr).toContain("memory_propose");
    expect(tr).toMatch(/Gizli bilgi/);
    expect(tr).toMatch(/hiçbir dosyayı değiştirme/);
    expect(en).not.toBe(tr);
  });

  it("is reached from the session's menu, ⌘K and /notes, and the avatar's card only sends on a click", () => {
    expect(menuSrc).toContain('t("notes.action")');
    // a dimmed item shows its reason in place (no pointer, skipped by the arrow keys)
    expect(menuSrc).toContain('<span className="max-w-64 text-label whitespace-normal">{t(on.suggestNotes.why)}</span>');
    expect(paletteSrc).toContain('key: "suggest-notes"');
    expect(paletteSrc).toContain("disabled={!!a.why}");
    expect(chatSrc).toContain('{ name: "notes", desc: notesWhy ? t(NOTES_WHY[notesWhy]) : t("notes.cmd"), run: () => notesRun() }');
    expect(chatSrc).toContain("suggestNotes: { run: notesRun, why: notesWhy ? NOTES_WHY[notesWhy] : null }");
    expect(appSrc).toContain("suggestNotes: own?.suggestNotes ?? notesActionFor(s)");
    expect(appSrc).toContain("suggestNotes={active ? notesActionFor(active) : undefined}");
    expect(sidebarSrc).toContain("suggestNotes: p.notesAction?.(s)");
    // the card: the person's avatar speaks it; Not now backs off, Don't suggest turns it off
    expect(cardSrc).toContain('topic="notes"');
    expect(cardSrc).toContain('data-outcome="accepted" onClick={onSuggest}');
    expect(cardSrc).toContain('data-outcome="dismissed" onClick={onLater}');
    expect(chatSrc).toContain('if (how === "never") setNever("notes", true);');
    // sent only from the person's click: the card's button or the action
    expect(chatSrc.match(/sendRef\.current\(t\(NOTES_PROMPT_KEY\)[,)]/g)).toHaveLength(1);
  });
});
