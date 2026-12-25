import { describe, expect, it } from "vitest";
import islandRs from "../src-tauri/src/island.rs?raw";
import modelRs from "../src-tauri/src/model.rs?raw";
import mainTsx from "./main.tsx?raw";
import appTsx from "./App.tsx?raw";
import islandTsx from "./components/NotchIsland.tsx?raw";
import badgeTsx from "./components/AttentionBadge.tsx?raw";
import stylesCss from "./styles.css?raw";
import { islandAccountName, islandCounts, islandFeed, islandIdle, islandStates, fmtElapsed, ISLAND_MAX_ITEMS, ISLAND_MAX_RECENT } from "./lib/island";
import type { Attention } from "./lib/attention";
import { dict } from "./i18n";

const at = (state: Attention["state"], reason: Attention["reason"] = null): Attention => ({ state, reason });

const profiles = [
  { id: "p1", provider: "claude" as const, label: "Work" },
  { id: "p2", provider: "codex" as const, label: "Personal" },
];

describe("the notch island's feed", () => {
  it("lists running, waiting and failed sessions, the loudest first", () => {
    const sessions = [
      { id: "run-old", title: "A", profile_id: "p1", updated_at: 1, messages: [] },
      { id: "run-new", title: "B", profile_id: "p2", updated_at: 5, messages: [] },
      { id: "idle", title: "C", profile_id: "p1", updated_at: 9, messages: [] },
      { id: "unread", title: "D", profile_id: "p1", updated_at: 9, messages: [] },
      { id: "wait", title: "E", profile_id: "p2", updated_at: 2, messages: [] },
      { id: "fail", title: "F", profile_id: "p1", updated_at: 3, messages: [] },
      { id: "orphan", title: "G", profile_id: "gone", updated_at: 9, messages: [] },
    ];
    const byId = new Map<string, Attention>([
      ["run-old", at("running", "running")],
      ["run-new", at("running", "running")],
      ["idle", at("idle")],
      ["unread", at("done-unread", "unread")],
      ["wait", at("needs-you", "approval")],
      ["fail", at("error", "error")],
      ["orphan", at("running", "running")],
    ]);
    const { items } = islandFeed(sessions, profiles, byId);
    expect(items.map((i) => i.session_id)).toEqual(["wait", "fail", "run-new", "run-old"]);
    expect(items[0]).toEqual({
      session_id: "wait",
      title: "E",
      label: "Personal",
      provider: "codex",
      state: "needs-you",
      reason: "approval",
    });
  });

  it("is bounded like island.rs", () => {
    const sessions = Array.from({ length: 50 }, (_, n) => ({ id: `s${n}`, title: "t", profile_id: "p1", updated_at: n, messages: [] }));
    const byId = new Map(sessions.map((s) => [s.id, at("running", "running")] as const));
    expect(islandFeed(sessions, profiles, byId).items).toHaveLength(ISLAND_MAX_ITEMS);
    expect(islandRs).toContain(`const MAX_ITEMS: usize = ${ISLAND_MAX_ITEMS};`);
  });

  it("picks the idle scenario by where the person is", () => {
    const now = Date.UTC(2026, 9, 18, 12);
    const signedOut = [{ id: "p1", provider: "claude" as const, label: "Work", account_hint: null, quota: null }];
    const signedIn = [
      {
        id: "p1",
        provider: "codex" as const,
        label: "Work",
        account_hint: "me@example.com",
        quota: [
          { window_minutes: 300, used_percent: 40, resets_at: String((now + 3_600_000) / 1000) },
          { window_minutes: 10080, used_percent: 70, resets_at: String((now + 86_400_000) / 1000) },
        ],
      },
      { id: "p2", provider: "claude" as const, label: "Personal", account_hint: "me@example.com", quota: null },
    ];
    const msg = (ts: number) => ({ role: "user", kind: "", text: "x", ts }) as never;
    const sessions = [
      { id: "old", title: "Old", profile_id: "p1", updated_at: 50, messages: [msg(10)] },
      { id: "new", title: "New", profile_id: "p2", updated_at: 20, messages: [msg(40)] },
      { id: "mid", title: "Mid", profile_id: "p1", updated_at: 30, messages: [] },
      { id: "gone", title: "Gone", profile_id: "nobody", updated_at: 99, messages: [] },
      { id: "x4", title: "X4", profile_id: "p1", updated_at: 1, messages: [] },
    ];
    // a first launch: no account signed in, even with a half-made one
    expect(islandIdle([], signedOut, now).kind).toBe("setup");
    expect(islandIdle([], [], now)).toEqual({ kind: "setup", accounts: [], recent: [] });
    // accounts, nothing started yet
    const start = islandIdle([], signedIn, now);
    expect(start.kind).toBe("start");
    expect(start.accounts.map((a) => a.label)).toEqual(["Work", "Personal"]);
    // in use: the tightest live window per account, the newest activity first
    const idle = islandIdle(sessions, signedIn, now);
    expect(idle.kind).toBe("idle");
    expect(idle.accounts[0]).toMatchObject({ used: 70, window_minutes: 10080 });
    expect(idle.accounts[1]).toMatchObject({ used: null, resets_at: null });
    expect(idle.recent.map((r) => r.session_id)).toEqual(["new", "mid", "old"]);
    expect(idle.recent).toHaveLength(ISLAND_MAX_RECENT);
    // a running session doesn't change the scenario, it rides along for when the list empties
    expect(islandFeed(sessions, signedIn, new Map(), now).idle?.kind).toBe("idle");
  });

  it("names accounts the way the sidebar does", () => {
    expect(islandAccountName({ provider: "codex", label: "OpenAI", account_hint: "me@x.com" })).toBe("me@x.com");
    expect(islandAccountName({ provider: "codex", label: "OpenAI 2", account_hint: "you@x.com" })).toBe("you@x.com");
    expect(islandAccountName({ provider: "codex", label: "Work", account_hint: "me@x.com" })).toBe("Work");
    expect(islandAccountName({ provider: "codex", label: "OpenAI", account_hint: null })).toBe("OpenAI");
    expect(islandAccountName({ provider: "claude", label: "OpenAI 2", account_hint: "me@x.com" })).toBe("OpenAI 2");
  });

  it("counts the states and names the loudest", () => {
    const c = islandCounts([{ state: "running" }, { state: "error" }, { state: "running" }]);
    expect(c).toMatchObject({ running: 2, error: 1, "needs-you": 0, top: "error" });
    expect(islandStates(c)).toEqual(["error", "running"]);
    expect(islandCounts([]).top).toBeNull();
  });

  it("formats elapsed time", () => {
    expect(fmtElapsed(65)).toBe("1:05");
    expect(fmtElapsed(3725)).toBe("1:02:05");
    expect(fmtElapsed(-3)).toBe("0:00");
  });

  it("speaks both languages and is on by default", () => {
    const en = Object.keys(dict.en).filter((k) => k.startsWith("island."));
    const tr = Object.keys(dict.tr).filter((k) => k.startsWith("island."));
    expect(en.length).toBeGreaterThan(0);
    expect(tr.sort()).toEqual(en.sort());
    const model = modelRs;
    expect(model).toMatch(/#\[serde\(default = "default_true"\)\]\s*pub notch_island: bool,/);
    expect(model).toContain("notch_island: true,");
  });

  it("the island window renders NotchIsland, never App, on macOS and Windows", () => {
    const main = mainTsx;
    expect(main).toMatch(/isIsland \? <NotchIsland \/> : isTray/);
    const [shared, rest] = islandRs.split('#[cfg(target_os = "macos")]\nmod os {');
    const [rs, win] = rest.split('#[cfg(target_os = "windows")]\nmod os {');
    expect(shared).toBeTruthy();
    // never key, never shown with makeKeyAndOrderFront (tauri's show)
    expect(rs).toContain(".focusable(false)");
    expect(rs).not.toMatch(/\bw\.show\(\)/);
    // Windows: never activated (WS_EX_NOACTIVATE from focusable(false), tauri's one
    // show is SW_SHOWNOACTIVATE because the window is created unfocused, every
    // later show is SetWindowPos with SWP_NOACTIVATE), out of Alt+Tab, never
    // layered click-through (a closed island is a window the pill's size)
    expect(win).toContain(".focusable(false)");
    expect(win).toContain(".focused(false)");
    expect(win.match(/\bw\.show\(\)/g)?.length).toBe(1);
    expect(win).toContain("SWP_NOACTIVATE");
    expect(win).toContain("WS_EX_TOOLWINDOW");
    expect(win).not.toContain("set_ignore_cursor_events");
    expect(win).toContain("full_screen_program()");
    // what the real window needed on macOS 26.6: no app activation on a panel click,
    // shown on full-screen Spaces, and never a class switch (it aborted on destroy)
    expect(rs).toContain("_setPreventsActivation:");
    expect(rs).toContain("_isNonactivatingPanel");
    expect(rs).not.toContain("object_setClass");
  });

  it("announces a first launch with a light under the notch, taking no room beside it", () => {
    expect(islandTsx).toContain("<EdgeLight />");
    // the glow at the bottom centre keeps time with styles.css's spin
    expect(islandTsx).toContain("<PassGlow top={expanded ? panelH : closedH} />");
    // one light across closed and open: it isn't remounted when the panel opens
    expect(islandTsx).not.toMatch(/setup && !expanded && \(/);
    expect(stylesCss).toMatch(/edge-spin 4s linear 0\.35s infinite/);
    expect(islandTsx).toContain("const HOLO_SPIN_MS = 4000;");
    expect(islandTsx).toContain("const HOLO_DELAY_MS = 350;");
    expect(islandTsx).not.toContain("IslandDots");
    expect(islandTsx).toContain("g.setup_pill_w");
    expect(islandRs).toContain("setup_pill_w: notch_w + 2.0 * SETUP_LINE,");
    expect(islandRs).toContain("PillMode::Setup => g.setup_pill_w");
    expect(islandRs).not.toContain("SETUP_WING");
  });

  it("draws the sidebar's own marks and acts on the press", () => {
    expect(islandTsx).toContain("AttentionGlyph");
    expect(islandTsx).not.toMatch(/bg-(yellow|orange|red)-\d/);
    // rows act on pointerdown: WebKit made no click of the first press after Renviel
    // stopped being the active app
    expect(islandTsx).not.toMatch(/onClick=\{\(\) => void api\.showMainWindow/);
    // the status token (status-colours.test.ts): the rail's dot is the same
    expect(badgeTsx).toContain("rounded-full bg-warn");
    expect(badgeTsx).not.toContain("yellow");
  });

  it("opens the row's session over any page the main window shows", () => {
    // the island's and the tray's rows reach App through `open-session`: it must
    // close Customize and a comparison too (openSessionRef), or the session only
    // became the active one behind them and the click seemed to do nothing
    expect(appTsx).toContain("onOpenSessionRequest((id) => openSessionRef.current(id))");
    // (showSession closes the pages: Settings, Customize, a comparison,
    // scheduled tasks — when the session arrives, 2026-11-27)
    expect(appTsx).toMatch(/openSessionRef\.current = \(id\) => \{\s*void selectSession\(id\)/);
    expect(appTsx).toContain("if (s) closePages();");
  });
});

describe("the edge light (composited, not repainted)", () => {
  it("turns a painted layer with transform; no registered angle drives the gradient", () => {
    expect(stylesCss).not.toContain("@property --holo-angle");
    expect(stylesCss).not.toMatch(/conic-gradient\(from var\(/);
    expect(stylesCss).toMatch(/@keyframes edge-spin \{ to \{ transform: translate\(-50%, -50%\) rotate\(360deg\); \} \}/);
    expect(stylesCss).toContain("width: calc(hypot(100cqw, 100cqh) + 4px);");
    expect(stylesCss).toContain(':root[data-motion="reduce"] .edge-light { display: none; }');
    // the idle notch: the slower, near-black twin
    expect(islandTsx).toContain('<EdgeLight tone="notch" style={{ clipPath: "inset(2px 0 0 0)" }} />');
  });
});

// owner, 2026-11-27: the open island shows no limits or accounts any more; a
// Usage button opens them in the app (Settings → Usage)
describe("the idle island's Usage button", () => {
  it("replaces the limits section", () => {
    expect(islandTsx).not.toContain("LimitRow");
    expect(islandTsx).not.toContain('t("island.idle.limits")');
    expect(islandTsx).toContain('{...press(() => void api.showMainWindow(undefined, "usage"))}');
    expect(dict.en["island.idle.usage"]).toBe("Usage");
    expect(dict.tr["island.idle.usage"]).toBe("Kullanım");
  });

  it("reaches Settings → Usage through show_main_window's page, a known name only", async () => {
    const mainRs = (await import("../src-tauri/src/main.rs?raw")).default as string;
    expect(mainRs).toContain('if let Some(page) = page.filter(|p| SHOWABLE_PAGES.contains(&p.as_str())) {');
    expect(mainRs).toContain('const SHOWABLE_PAGES: &[&str] = &["usage"];');
    expect(appTsx).toContain('if (page === "usage") openUsageRef.current();');
    expect(appTsx).toContain("openUsageRef.current = openUsage;");
  });
});
