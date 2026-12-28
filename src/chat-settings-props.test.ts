// The settings every chat reads, in one helper for the two hosts that only
// read them (lib/chat-settings-props.ts): the session beside
// (components/SplitPane.tsx) and a session window (components/SessionWindow.tsx).
// App's main chat is held against the same list, so a new setting can't reach
// one chat and not the others. Also: what those hosts say where the main window
// has more (the queue), and a typed `/btw` where there is no side question.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import paneSrc from "./components/SplitPane.tsx?raw";
import windowSrc from "./components/SessionWindow.tsx?raw";
import type { Profile, Settings } from "./api";
import { chatSettingsProps } from "./lib/chat-settings-props";
import { split } from "./locales/split";
import { chat } from "./locales/chat";

const settings = {
  shortcuts: [],
  models: {},
  efforts: { codex: "high" },
  agent_tools: true,
  verify_after_changes: true,
  memory_enabled: true,
  memory_auto_accept: true,
  permissions: { codex: "plan" },
  model_favorites: [{ provider: "codex", model: "gpt-5" }],
  transcript_view: "answers",
} as unknown as Settings;
const codex = { id: "p1", provider: "codex" } as Profile;

/** the props App's main <Chat> sets whose value reads `settings` */
function appSettingsReads(): string[] {
  const start = appSrc.indexOf("<Chat\n              sessionMenu=");
  const end = appSrc.indexOf("\n            />", start);
  expect(start).toBeGreaterThan(0);
  const block = appSrc.slice(start, end);
  const props = [...block.matchAll(/^ {14}([A-Za-z]+)=/gm)].map((m) => ({ name: m[1], at: m.index! }));
  expect(props.length).toBeGreaterThan(30);
  return props
    .filter((p, i) => /\bsettings\b/.test(block.slice(p.at + p.name.length + 15, props[i + 1]?.at ?? block.length)))
    .map((p) => p.name);
}

describe("what a chat reads from Settings (lib/chat-settings-props.ts)", () => {
  it("carries the transcript view, auto-keep and the favourites", () => {
    const p = chatSettingsProps(settings, codex);
    expect(p.transcriptView).toBe("answers");
    expect(p.memoryAutoKeep).toBe(true);
    expect(p.modelFavorites).toEqual([{ provider: "codex", model: "gpt-5" }]);
    expect(p.permMode).toBe("plan");
    expect(p.settingsEffort).toBe("high");
    expect(p.verifyAfterChanges).toBe(true);
    // a session that only reads shows that, not the account's mode
    const claude = { id: "p2", provider: "claude" } as Profile;
    expect(chatSettingsProps(settings, claude).permMode).not.toBe("plan");
    expect(chatSettingsProps(settings, claude, { read_only: true }).permMode).toBe("plan");
    // (Codex's "plan" only reads as well: it stays, not its "read-only")
    expect(chatSettingsProps(settings, codex, { read_only: true }).permMode).toBe("plan");
    // an account without such a mode runs in its own
    const agy = { id: "p3", provider: "antigravity" } as Profile;
    expect(chatSettingsProps(settings, agy, { read_only: true }).permMode).toBe(chatSettingsProps(settings, agy).permMode);
    // before the settings are read: the defaults, never a throw
    const none = chatSettingsProps(null, undefined);
    expect(none.memoryAutoKeep).toBe(false);
    expect(none.memoryOn).toBe(true);
    expect(none.agentTools).toBe(true);
    expect(none.transcriptView).toBeUndefined();
    expect(none.shortcuts).toEqual([]);
  });

  it("is what both the pane beside and a session window pass, and nothing set by hand", () => {
    const keys = Object.keys(chatSettingsProps(settings, codex));
    for (const src of [paneSrc, windowSrc]) {
      expect(src).toContain("{...chatSettingsProps(settings, profile, session)}");
      for (const k of keys) expect(src).not.toMatch(new RegExp(`\\s${k}=\\{`));
    }
  });

  it("holds every setting App's chat reads, but the main window's own", () => {
    const keys = new Set(Object.keys(chatSettingsProps(settings, codex)));
    // the session's blocks and the queue's follow-up belong to the main window;
    // handlers (`on…`) write, and only the main window writes Settings
    const mainOnly = new Set(["blocks", "followUp"]);
    const reads = appSettingsReads().filter((n) => !/^on[A-Z]/.test(n));
    expect(reads).toContain("transcriptView");
    for (const n of reads) expect(keys.has(n) || mainOnly.has(n), `${n} is missing from chatSettingsProps`).toBe(true);
  });
});

describe("where the pane beside and a session window have less", () => {
  it("the pane beside says to show the session on the left to queue, with that button", () => {
    expect(chatSrc).toContain('toast.info(t(w.split ? "split.queueOnLeft" : "sw.queueInMain"), {');
    expect(chatSrc).toContain('action: { label: t(w.split ? "split.openHere" : "sw.menu.showMain"), onClick: w.showMain },');
    expect(chatSrc).toContain('splitRef.current ? "split.placeholderRunning" : "sw.placeholderRunning"');
    for (const lang of [split.en, split.tr]) {
      expect(lang["split.queueOnLeft"]).toBeTruthy();
      expect(lang["split.placeholderRunning"]).toBeTruthy();
    }
    expect(split.en["split.queueOnLeft"]).not.toMatch(/main window/);
  });

  it("a typed /btw without a read-only mode is never sent: the text stays, the reason shows", () => {
    const submit = chatSrc.slice(chatSrc.indexOf("const submit = ("), chatSrc.indexOf("if (running) {", chatSrc.indexOf("const submit = (")));
    expect(submit).toContain("if (side !== null) {");
    expect(submit).toContain("if (!sideOkRef.current) return void sideUnavailable();");
    // the reason comes before the draft is cleared
    expect(submit.indexOf("sideUnavailable()")).toBeLessThan(submit.indexOf('setDraft("")'));
    // ⌘; gives the same reason
    expect(chatSrc).toMatch(/e\.key === ";"[^\n]*\n\s*e\.preventDefault\(\);\n\s*if \(!sideOkRef\.current\) return void sideUnavailable\(\);/);
    expect(chat.en["side.unavailable"]).toContain("{name}");
    expect(chat.tr["side.unavailable"]).toContain("{name}");
  });
});
