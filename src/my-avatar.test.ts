import { describe, expect, it } from "vitest";
import {
  ACK_MS,
  DEFAULT_LOOK,
  MY_PALETTE,
  hueBand,
  satBand,
  swatchOf,
  NUDGE_MS,
  acknowledges,
  cleanLook,
  faceFor,
  faceOf,
  summarize,
  track,
} from "./lib/my-avatar";
import type { Attention } from "./lib/attention";
import { dict } from "./i18n";
import colourSrc from "./components/AvatarColour.tsx?raw";
import avatarSrc from "./components/MyAvatar.tsx?raw";
import agentAvatarSrc from "./components/AgentAvatar.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import settingsSrc from "./components/AgentSettings.tsx?raw";
import modalSrc from "./components/SettingsModal.tsx?raw";
import css from "./styles.css?raw";

const A = (state: Attention["state"], reason: Attention["reason"] = null): Attention => ({ state, reason });

// 2026-11-30 (owner): the person's own avatar, the agents' kind of face
describe("the person's avatar: state from every session", () => {
  const sessions = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

  it("shows the loudest session, in the attention ladder's order", () => {
    const byId = new Map([
      ["a", A("running", "running")],
      ["b", A("done-unread", "unread")],
      ["c", A("needs-you", "approval")],
    ]);
    const s = summarize(sessions, byId, () => "Edit app.ts");
    expect(s.state).toBe("wait");
    expect(s.items.map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(s.counts).toMatchObject({ "needs-you": 1, running: 1, "done-unread": 1, idle: 1 });
  });

  it("thinks before a turn's first tool, then works; done for an unread reply; idle with nothing", () => {
    expect(faceFor("running", null)).toBe("think");
    expect(faceFor("running", "Read a.ts")).toBe("work");
    expect(faceFor("done-unread", null)).toBe("done");
    expect(faceFor("error", null)).toBe("error");
    expect(summarize(sessions, new Map(), () => null).state).toBe("idle");
  });

  it("keeps the newest first within a state, and leaves an archived unread reply out", () => {
    const byId = new Map([
      ["a", A("running")],
      ["b", A("running")],
      ["d", A("done-unread")],
    ]);
    const s = summarize([...sessions.slice(0, 3), { id: "d", archived_at: 1 }], byId, () => null);
    expect(s.items.map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("acknowledges a turn that starts from rest, not a step inside one", () => {
    expect(acknowledges("idle", "work")).toBe(true);
    expect(acknowledges("done", "think")).toBe(true);
    expect(acknowledges("think", "work")).toBe(false);
    expect(acknowledges("wait", "work")).toBe(false);
    expect(ACK_MS).toBeLessThan(1500);
  });
});

describe("the person's avatar: what it learns", () => {
  it("counts turns that start from rest, and answers that end a wait in a running turn", () => {
    const since = new Map<string, number>();
    const t0 = new Map([["a", A("idle")], ["b", A("idle")]]);
    const t1 = new Map([["a", A("running")], ["b", A("needs-you", "approval")]]);
    expect(track(t0, t1, since, 1000)).toEqual({ started: 1, answered: [] });
    expect(since.get("b")).toBe(1000);
    const t2 = new Map([["a", A("running")], ["b", A("running")]]);
    // the approval answered: not a new turn, an answer after 30 s
    expect(track(t1, t2, since, 31_000)).toEqual({ started: 0, answered: [30_000] });
    expect(since.has("b")).toBe(false);
    // a wait that ends any other way (stopped, the session gone) teaches nothing
    const t3 = new Map([["b", A("needs-you")]]);
    track(t2, t3, since, 40_000);
    expect(track(t3, new Map([["b", A("idle")]]), since, 50_000)).toEqual({ started: 0, answered: [] });
  });

  it("nudges a wait past five minutes, and learns nothing about the person (owner, 2026-12-02)", async () => {
    expect(NUDGE_MS).toBe(5 * 60e3);
    const mod = await import("./lib/my-avatar");
    for (const gone of ["learnTurn", "learnAnswer", "usualAnswer", "nudgeAfter", "myFacts", "rememberMine"]) expect(gone in mod, gone).toBe(false);
    expect("learn" in DEFAULT_LOOK).toBe(false);
    // what it learned before goes on start
    expect(avatarSrc).toContain("useEffect(() => dropOldMemory(), []);");
  });

  it("cleans a stored look and draws the agents' kind of face", () => {
    expect(cleanLook(null)).toEqual(DEFAULT_LOOK);
    expect(cleanLook({ shape: "star", hue: "x", name: "  Kiki  ", still: true })).toMatchObject({ shape: DEFAULT_LOOK.shape, hue: 160, sat: 80, name: "Kiki", still: true });
    expect(faceOf({ shape: "hex", hue: 212, sat: 60 })).toEqual({ shape: "hex", hue: 212, sat: 60 });
  });

  // owner, 2026-12-02: a palette and a colour of your own; every look stored
  // before (a hue of twelve at saturation 80, or -1 for grey) keeps its colour
  it("keeps an old look's colour and takes any hue and saturation", () => {
    expect(cleanLook({ hue: -1 })).toMatchObject({ hue: 0, sat: 0 });
    expect(cleanLook({ hue: 242 })).toMatchObject({ hue: 242, sat: 80 });
    for (const h of [8, 28, 46, 72, 128, 160, 190, 215, 242, 268, 290, 330]) expect(swatchOf(cleanLook({ hue: h }))?.hue).toBe(h);
    expect(swatchOf(cleanLook({ hue: -1 }))?.key).toBe("grey");
    expect(cleanLook({ hue: 13, sat: 55 })).toMatchObject({ hue: 13, sat: 55 });
    expect(cleanLook({ hue: 400, sat: 150 })).toMatchObject({ hue: 40, sat: 100 });
    expect(cleanLook({ hue: -30, sat: -5 })).toMatchObject({ hue: 330, sat: 0 });
    expect(cleanLook({ hue: 10, sat: Infinity })).toMatchObject({ hue: 10, sat: 80 });
    // nineteen swatches, each named in both languages; a custom colour is none of them
    expect(MY_PALETTE).toHaveLength(19);
    expect(new Set(MY_PALETTE.map((w) => w.key)).size).toBe(19);
    for (const w of MY_PALETTE) for (const lang of ["en", "tr"] as const) expect((dict[lang] as Record<string, string>)[`myav.color.${w.key}`], `${lang} ${w.key}`).toBeTruthy();
    expect(swatchOf({ hue: 13, sat: 55 })).toBeUndefined();
    expect(swatchOf({ hue: 99, sat: 0 })?.key).toBe("grey");
    // the spoken names of a slider's value
    expect([hueBand(0), hueBand(14), hueBand(15), hueBand(212), hueBand(359)]).toEqual(["red", "red", "orange", "blue", "red"]);
    expect([satBand(0), satBand(39), satBand(40), satBand(70)]).toEqual(["grey", "quiet", "soft", "bright"]);
  });
});

describe("the person's avatar: wiring", () => {
  it("is drawn by AgentAvatar with a face of its own", () => {
    expect(agentAvatarSrc).toContain("face: Face;");
    expect(agentAvatarSrc).toContain("const face: Face = own;");
    expect(avatarSrc).toContain("<AgentAvatar face={faceOf(look)} size={26} state={state} still={look.still} dot={!count} />");
  });

  it("sits at the rail's foot, lists what each session does, goes to the loudest on a click", () => {
    expect(sidebarSrc).toMatch(/<MyAvatarRail[\s\S]{0,200}sessions=\{byActivity\}/);
    // what its balloon says comes first, then the loudest
    expect(avatarSrc).toContain("const id = notice?.sessionId ?? top?.id;");
    expect(avatarSrc).toContain('const step = a.state === "running" ? stepOf(id) : null;');
    expect(avatarSrc).toContain("track(before, byId, since.current, Date.now());");
  });

  it("hops to acknowledge, nudges a long wait, and holds still for reduced motion", () => {
    expect(css).toContain(".my-av[data-ack] > .agent-av { animation: my-av-ack");
    expect(css).toContain(".my-av[data-nudge] > .agent-av { animation: my-av-nudge");
    expect(css).toContain(':root[data-motion="reduce"] .my-av > .agent-av { animation: none !important; }');
  });

  it("is customised on a Settings tab of its own, Avatars, with the suggestions it speaks", () => {
    expect(modalSrc).toContain('{ id: "avatars", label: "settings.cat.avatars", icon: Smile }');
    expect(modalSrc).toMatch(/cat === "avatars" && \(\s*<>\s*<MyAvatarSection T=\{T\} \/>\s*<SuggestionsSection T=\{T\} \/>/);
    expect(sidebarSrc).toContain('onCustomize={() => p.onOpenSettings("avatars")}');
    for (const id of ["my-avatar-stage", "my-avatar-name", "my-avatar-shapes", "suggestion-kinds"]) expect(settingsSrc).toContain(id);
    for (const id of ["my-avatar-hues", "my-avatar-custom"]) expect(colourSrc).toContain(id);
    // owner, 2026-12-01: no intro or row of states; the face large on its stage, the switch on its corner
    expect(settingsSrc).not.toContain("my-avatar-states");
    // owner, 2026-12-02: larger still, and tighter: sixteen shapes in two rows,
    // the palette, Motion along the same card's foot
    expect(settingsSrc).toMatch(/<AgentAvatar face=\{face\} size=\{144\}/);
    expect(settingsSrc).toContain('className="mt-1.5 grid grid-cols-8 gap-1" role="radiogroup"');
    expect(settingsSrc).toContain("<AvatarColours value={{ hue: shown.hue, sat: shown.sat }}");
    expect(settingsSrc).not.toMatch(/<div className="mt-3">\s*<Card>\s*<Row label=\{T\("myav.motion"\)/);
    // 2026-12-02: one Tab stop and arrows for the shapes; side by side
    // only where the bright swatches fit one row
    expect(settingsSrc).toContain("tabIndex={look.shape === sh ? 0 : -1}");
    expect(settingsSrc).toContain('e.key === "ArrowDown" ? (i + 8) % n');
    expect(settingsSrc).toContain('<div className="grid @min-[640px]:grid-cols-[248px_1fr]">');
  });
});

import flyoutSrc from "./components/RailFlyout.tsx?raw";
const components = import.meta.glob("./components/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
// 2026-11-30 (owner): menus and flyouts are as wide as what they hold
describe("menus hug their content", () => {
  it("a rail flyout takes its width as a limit, not a size", () => {
    expect(flyoutSrc).toContain('w-max min-w-[200px]');
    expect(flyoutSrc).toContain("style={{ maxWidth: width }}");
  });

  it("no dropdown menu has a fixed width", () => {
    const fixed: string[] = [];
    for (const [f, src] of Object.entries(components)) {
      for (const m of src.matchAll(/<DropdownMenu(?:Sub)?Content\b[^>]*?className="([^"]*)"/g)) {
        if (/(^|\s)w-\d+\b/.test(m[1])) fixed.push(`${f}: ${m[1]}`);
      }
    }
    expect(fixed).toEqual([]);
  });
});

import islandSrc from "./components/NotchIsland.tsx?raw";
import traySrc from "./components/TrayUsage.tsx?raw";
import { FACE_KEY, loadFace, publishFace } from "./lib/my-avatar";
// 2026-11-30 (owner): Cancel puts the look back; the face in the island and the tray
describe("the person's avatar, round two", () => {
  it("previews a look at once but keeps it only on Save", () => {
    expect(modalSrc).toContain("const lookAtOpen = useRef(JSON.stringify(loadLook()));");
    // (a token budget an import or a reset staged counts too: lib/budgets.ts)
    expect(modalSrc).toContain("const dirty = settingsDirty || lookDirty || budgetsNext != null;");
    expect(modalSrc).toMatch(/return;\s*revertLook\(\);\s*then\(\);/);
    expect(modalSrc).toContain("useEffect(() => () => revertLook(), []);");
    expect(modalSrc).toContain("lookAtOpen.current = JSON.stringify(loadLook());");
  });

  it("shares its face with the other windows, writing only a change", () => {
    const store = new Map<string, string>();
    const g = globalThis as unknown as { localStorage?: Storage; window?: unknown };
    const keep = [g.localStorage, g.window];
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as Storage;
    let events = 0;
    g.window = { dispatchEvent: () => events++ };
    try {
      expect(loadFace()).toEqual({ state: "idle", line: "" });
      publishFace({ state: "wait", line: "1 waiting for you" });
      publishFace({ state: "wait", line: "1 waiting for you" });
      expect(events).toBe(1);
      expect(JSON.parse(store.get(FACE_KEY)!)).toEqual({ state: "wait", line: "1 waiting for you" });
      store.set(FACE_KEY, JSON.stringify({ state: "dance", line: 3 }));
      expect(loadFace()).toEqual({ state: "idle", line: "" });
    } finally {
      [g.localStorage, g.window] = keep as [Storage, unknown];
    }
  });

  it("shows in the notch island's pill and the tray window, from the main window's state", () => {
    expect(avatarSrc).toContain("useEffect(() => publishFace({ state: summary.state, line }), [summary.state, line]);");
    expect((islandSrc.match(/<MyAvatarMark size=\{18\}/g) || []).length).toBe(2);
    expect(traySrc).toContain("<MyAvatarMark size={22} withLine");
  });

  it("gives Customize's flyout room for its descriptions", () => {
    expect(sidebarSrc).toMatch(/testId="flyout-customize"\s*width=\{360\}/);
  });
});

// 2026-12-02: the person can mix a colour — drawn by the app, keyed,
// and written once a drag or the keys stop, not on every move
describe("the custom colour", () => {
  it("is two sliders with a slider's roles and keys, in the colours the face wears", () => {
    expect(colourSrc).toContain('role="slider"');
    expect(colourSrc).toContain("aria-valuetext={valueText}");
    for (const k of ['"ArrowRight"', '"PageUp"', '"Home"', '"End"', "e.shiftKey ? 10 : 1"]) expect(colourSrc).toContain(k);
    expect(colourSrc).toContain("rest.current = setTimeout(keep, 250);");
    expect(colourSrc).toContain("onRelease();");
    // the face on both themes, whatever the app's
    expect(colourSrc).toMatch(/<AgentAvatar face=\{\{ shape, hue: draft\.hue, sat: draft\.sat \}\} size=\{24\} theme=\{th\}/);
    expect(css).toContain(":root:not(.dark) .colour-ink { background: var(--c-light); }");
    // the chosen mark survives a click's focus; keyboard focus sits outside it;
    // a drag goes with the slider
    expect(colourSrc).toContain('const CHOSEN = "shadow-[0_0_0_2px_var(--card),0_0_0_4px_var(--foreground)]";');
    expect(css).toContain("html[data-kbd] .colour-focus:focus-visible { outline: 2px solid var(--ring); outline-offset: 4px; }");
    expect(colourSrc).toContain("useEffect(() => () => drop.current?.(), []);");
    expect(colourSrc).toContain("if (!openRef.current) return;");
    // no native colour input, no hex field
    expect(colourSrc).not.toContain('type="color"');
  });
});

