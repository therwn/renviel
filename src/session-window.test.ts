import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ChatMsg, Profile, Session, Settings, StreamEvent } from "./api";
import { loadDraft, setDraftScope } from "./lib/drafts";
import {
  applyEvent,
  applySnapshot,
  IDLE_TURN,
  isBusyRefusal,
  isForeignTurnStart,
  lastUserIndex,
  plainSessionId,
  sameIds,
  limitQuestion,
  sameProviderAfterLimit,
  SESSION_WINDOW_DRAFT_SCOPE,
  SESSION_WINDOW_PREFIX,
  sessionIdFromLabel,
  sessionWindowLabel,
  startsTurn,
  TURN_STARTED,
  windowTitle,
  type TurnView,
} from "./lib/session-window";
import { chromeVars } from "./lib/use-window-chrome";
import { SessionWindowHost, type HostApi, type HostDeps } from "./lib/session-window-host";
import capabilityRaw from "../src-tauri/capabilities/session-window.json?raw";
import rustRaw from "../src-tauri/src/session_window.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import mainTsx from "./main.tsx?raw";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";

// ---------------------------------------------------------------- fixtures

const UUID = "3f2b8c1e-9d4a-4f6b-8a7c-1e2d3c4b5a69";
const msg = (role: string, kind: string, text: string, extra: Record<string, unknown> = {}) => ({ role, kind, text, ts: 1, ...extra }) as unknown as ChatMsg;
const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  title: "Refactor auth",
  workdir: "/w",
  profile_id: "p1",
  messages: [],
  handoffs: [],
  created_at: 0,
  updated_at: 0,
  ...over,
});
const profiles = [
  { id: "p1", provider: "codex", label: "Work", account_hint: "a@b" },
  { id: "p2", provider: "claude", label: "Personal", account_hint: "c@d" },
  { id: "p3", provider: "codex", label: "Side", account_hint: "e@f" },
] as unknown as Profile[];
const ev = (e: Record<string, unknown>) => e as unknown as StreamEvent;
const card = (id: string) => ev({ type: "approval", id, kind: "command", title: "npm test" }) as Extract<StreamEvent, { type: "approval" }>;
const started = ev({ type: "info", message: "turn started" });
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ------------------------------------------------------------ the labels

describe("window labels", () => {
  it("name one session and back, and mirror the backend's rule", () => {
    expect(sessionWindowLabel(UUID)).toBe(`session-${UUID}`);
    expect(sessionIdFromLabel(`session-${UUID}`)).toBe(UUID);
    expect(sessionIdFromLabel("session-s1")).toBe("s1");
    for (const bad of ["", " ", "a b", "../x", "a/b", "a\\b", "a:b", "é", "a\n", "x.json", "a".repeat(101)]) {
      expect(sessionWindowLabel(bad), JSON.stringify(bad)).toBeNull();
      expect(plainSessionId(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(plainSessionId("a".repeat(100))).toBe(true);
    for (const notOurs of ["main", "tray", "browser-1727000000000", "session-", "session-a b", "session", "sessions-x", "Session-x"]) {
      expect(sessionIdFromLabel(notOurs), notOurs).toBeNull();
    }
  });

  it("are the same strings session_window.rs uses", () => {
    expect(rustRaw).toContain(`pub const PREFIX: &str = "${SESSION_WINDOW_PREFIX}";`);
    expect(rustRaw).toContain("const MAX_ID_LEN: usize = 100;");
    // the title rule (the same vectors as the Rust test): 80 characters, control characters dropped
    expect(rustRaw).toContain(".take(80)");
    expect(windowTitle("Refactor auth")).toBe("Refactor auth · Renviel");
    expect(windowTitle("  padded \n title ")).toBe("padded  title · Renviel");
    expect(windowTitle("")).toBe("Renviel");
    expect(windowTitle(" \t\n")).toBe("Renviel");
    expect(windowTitle("x".repeat(200))).toBe(`${"x".repeat(80)} · Renviel`);
  });

  it("are routed by main.tsx to the session window, never to App", () => {
    expect(mainTsx).toContain("sessionIdFromLabel(getCurrentWindow().label)");
    // (a visual's own window draws its card the same way, never App)
    expect(mainTsx).toMatch(/isTray \? <TrayUsage \/> : sessionId \? <SessionWindow sessionId=\{sessionId\} \/> : visual \? <VisualWindow session=\{visual.session\} id=\{visual.id\} \/> : <App \/>/);
    // its drafts are its own, set before anything renders
    expect(mainTsx.indexOf("setDraftScope(SESSION_WINDOW_DRAFT_SCOPE)")).toBeGreaterThan(0);
    expect(mainTsx.indexOf("setDraftScope(SESSION_WINDOW_DRAFT_SCOPE)")).toBeLessThan(mainTsx.indexOf("createRoot"));
  });
});

// ------------------------------------------------- the turn in the window

describe("a session window's view of its turn", () => {
  const view = (running: boolean, live: StreamEvent[] = []): TurnView => ({ running, live });

  it("opens on the start marker, grows with the stream and ends on done", () => {
    let v = applyEvent(IDLE_TURN, started);
    expect(v).toEqual({ running: true, live: [] });
    v = applyEvent(v, ev({ type: "tool", name: "Read", detail: "a.ts" }));
    v = applyEvent(v, ev({ type: "text_delta", text: "Do" }));
    v = applyEvent(v, ev({ type: "text_delta", text: "ne" }));
    expect(v.running).toBe(true);
    expect(v.live.map((e) => e.type)).toEqual(["tool", "text"]);
    expect(v.live[1]).toMatchObject({ text: "Done" });
    expect(applyEvent(v, ev({ type: "done", ok: true }))).toBe(IDLE_TURN);
  });

  it("counts a turn it missed the start of (it opened mid-turn, or a check ran): any content is the turn at work", () => {
    expect(applyEvent(IDLE_TURN, ev({ type: "tool", name: "check", detail: "npm test" })).running).toBe(true);
    expect(applyEvent(IDLE_TURN, ev({ type: "text_delta", text: "x" })).running).toBe(true);
  });

  it("is not moved by other info events, and an answered card never changes the running state", () => {
    const idle = applyEvent(IDLE_TURN, ev({ type: "info", message: "Declined an approval request" }));
    expect(idle).toBe(IDLE_TURN);
    // an answered request of an old turn must not read as a turn
    expect(applyEvent(IDLE_TURN, ev({ type: "approval_done", id: "9" }))).toBe(IDLE_TURN);
    const waiting = view(true, [card("1"), card("2")]);
    const after = applyEvent(waiting, ev({ type: "approval_done", id: "1" }));
    expect(after.running).toBe(true);
    expect(after.live.map((e) => (e as { id?: string }).id)).toEqual(["2"]);
  });

  it("knows a start somebody else sent: the marker of a session this window doesn't count as running", () => {
    expect(startsTurn(started)).toBe(true);
    expect(startsTurn(ev({ type: "info", message: "other" }))).toBe(false);
    expect(startsTurn(ev({ type: "done", ok: true }))).toBe(false);
    expect(isForeignTurnStart(started, false)).toBe(true);
    // a window's own send marks the session first: the marker that follows is its own
    expect(isForeignTurnStart(started, true)).toBe(false);
    expect(isForeignTurnStart(ev({ type: "tool", name: "x", detail: "" }), false)).toBe(false);
  });

  it("applies a snapshot only when no event came in since it was asked", () => {
    const snap = { running: true, approvals: [card("1")] };
    // asked at 3 events, 4 have come since: it may be older than a `done` — dropped
    expect(applySnapshot(IDLE_TURN, snap, 3, 4)).toBeNull();
    // a turn the window never heard start, with the card it waits on
    expect(applySnapshot(IDLE_TURN, snap, 4, 4)).toEqual({ running: true, live: [card("1")] });
    // a card it already shows isn't shown twice, and an unchanged view comes back as it was
    const shown = view(true, [card("1")]);
    expect(applySnapshot(shown, snap, 0, 0)).toBe(shown);
    expect(applySnapshot(shown, { running: true, approvals: [card("1"), card("2")] }, 0, 0)?.live).toHaveLength(2);
    // a turn that ended without the window hearing it
    expect(applySnapshot(shown, { running: false, approvals: [] }, 0, 0)).toBe(IDLE_TURN);
    expect(applySnapshot(IDLE_TURN, { running: false, approvals: [] }, 0, 0)).toBe(IDLE_TURN);
  });

  it("reads the backend's refusal of a session whose turn runs", () => {
    expect(isBusyRefusal("a turn is already running in this session")).toBe(true);
    expect(isBusyRefusal(new Error("a turn is already running"))).toBe(true);
    expect(isBusyRefusal("codex binary not found")).toBe(false);
  });

  it("asks before another account of the SAME provider right after a usage limit", () => {
    const limited = { profile_id: "p1", messages: [msg("user", "text", "go"), msg("system", "usagelimit", "limit")] };
    expect(sameProviderAfterLimit(limited, profiles, "p3")).toEqual({ from: "codex", to: "codex" });
    // another provider is the way out, not a way around
    expect(sameProviderAfterLimit(limited, profiles, "p2")).toBeNull();
    // no limit at the end: a second Codex account is a normal choice (work / personal)
    expect(sameProviderAfterLimit({ profile_id: "p1", messages: [msg("agent", "text", "ok")] }, profiles, "p3")).toBeNull();
    // a second opinion answered after the limit doesn't hide it
    const withSecond = { ...limited, messages: [...limited.messages, msg("agent", "second", "review")] };
    expect(sameProviderAfterLimit(withSecond, profiles, "p3")).toEqual({ from: "codex", to: "codex" });
  });

  it("asks between Cursor and Grok Build too, and names both", () => {
    const two = [{ id: "c", provider: "cursor" as const }, { id: "g", provider: "grok" as const }];
    const at = (profile_id: string) => ({ profile_id, messages: [msg("system", "usagelimit", "limit")] });
    const said = (pair: ReturnType<typeof sameProviderAfterLimit>) => limitQuestion(pair!, (key, vars) => `${key} ${JSON.stringify(vars ?? {})}`);
    expect(said(sameProviderAfterLimit(at("c"), two, "g"))).toEqual({ text: 'app.switch.sameCompanyLimit {"name":"Cursor","other":"Grok Build"}', title: "app.switch.sameCompanyTitle {}" });
    expect(said(sameProviderAfterLimit(at("g"), two, "c")).text).toBe('app.switch.sameCompanyLimit {"name":"Grok Build","other":"Cursor"}');
    expect(said({ from: "codex", to: "codex" }).text).toBe('app.switch.sameProviderLimit {"name":"Codex"}');
    // the main window asks by the same rule
    expect(appSrc).toContain("sameProviderAfterLimit(a, profilesRef.current, profileId)");
  });

  it("small helpers", () => {
    expect(lastUserIndex([msg("user", "text", "a"), msg("agent", "text", "b"), msg("user", "text", "c"), msg("agent", "text", "d")])).toBe(2);
    expect(lastUserIndex([msg("agent", "text", "b")])).toBe(-1);
    expect(sameIds(new Set(["a", "b"]), ["b", "a"])).toBe(true);
    expect(sameIds(new Set(["a"]), ["a", "b"])).toBe(false);
    expect(sameIds(new Set(), [])).toBe(true);
  });

  it("puts the top bar's room where the lights are", () => {
    // macOS 26 with the tauri.conf inset: lights at 20 / 44 / 68, 14px wide, centre 23.5px, at zoom 1
    const mac = chromeVars([[20, 16.5, 14, 14], [44, 16.5, 14, 14], [68, 16.5, 14, 14]], 1);
    expect(mac).toEqual({ tlRight: "82px", tlCy: "23.5px", topbarH: "48px" });
    // the points are divided by the zoom: one CSS px is `zoom` points
    expect(chromeVars([[20, 16.5, 14, 14], [44, 16.5, 14, 14], [68, 16.5, 14, 14]], 1.25).tlRight).toBe("65.6px");
    // no lights (Windows' native title bar): no left inset, a plain 45px bar
    expect(chromeVars([], 1)).toEqual({ tlRight: "0px", tlCy: "22px", topbarH: "45px" });
  });
});

// -------------------------------------------------------- the host engine

type Mocked = { [K in keyof HostApi]: Mock<HostApi[K]> };

function setup(over: Partial<HostApi> = {}, initial: Session = session()) {
  let stored = initial;
  const mocks = {
    getSession: vi.fn(async (id: string) => (id === stored.id ? structuredClone(stored) : null)),
    listProfiles: vi.fn(async () => structuredClone(profiles)),
    getSettings: vi.fn(async () => ({ theme: "dark" }) as unknown as Settings),
    turnSnapshot: vi.fn(async () => ({ running: false, approvals: [] as Extract<StreamEvent, { type: "approval" }>[] })),
    sendMessage: vi.fn(async () => {}),
    truncateSession: vi.fn(async (_id: string, keep: number) => {
      stored = { ...stored, messages: stored.messages.slice(0, keep) };
      return structuredClone(stored);
    }),
    previewHandoff: vi.fn(async () => ({ doc_path: "/tmp/h.md", prompt: "[Handoff] note" })),
    switchProvider: vi.fn(async (_id: string, target: string, _doc: string, keep?: number) => {
      stored = {
        ...stored,
        profile_id: target,
        messages: [...(keep == null ? stored.messages : stored.messages.slice(0, keep)), msg("system", "switch", "{}", { detail: "[Handoff] note" })],
        handoffs: [{} as never],
      };
      return structuredClone(stored);
    }),
    stopTurn: vi.fn(async () => {}),
    setSessionModel: vi.fn(async () => structuredClone(stored)),
    setSessionEffort: vi.fn(async () => structuredClone(stored)),
    setSessionWorkdir: vi.fn(async () => structuredClone(stored)),
    renameSession: vi.fn(async (_id: string, title: string) => ({ ...structuredClone(stored), title })),
    setMessagePinned: vi.fn(async () => structuredClone(stored)),
    setSessionOptions: vi.fn(async () => structuredClone(stored)),
  } satisfies HostApi;
  // (an override is another vi.fn or a plain function; the tests only read `.mock` off what they didn't override)
  const api = Object.assign(mocks, over) as unknown as Mocked;
  const deps: HostDeps = {
    api,
    confirm: vi.fn(async () => true),
    info: vi.fn(),
    error: vi.fn(),
    t: ((k: string) => k) as HostDeps["t"],
  };
  const host = new SessionWindowHost("s1", deps);
  return { host, api, deps, set: (s: Session) => (stored = s) };
}

const eventOf = (event: StreamEvent, session_id = "s1") => ({ session_id, event });

describe("the host of one session window", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    setDraftScope("");
  });

  it("reads the session, the accounts and the settings, then what the turn is doing", async () => {
    const { host, api } = setup();
    expect(host.snapshot().phase).toBe("loading");
    await host.start();
    const s = host.snapshot();
    expect(s.phase).toBe("ready");
    expect(s.session?.id).toBe("s1");
    expect(s.profilesLoaded).toBe(true);
    expect(s.settings).toMatchObject({ theme: "dark" });
    expect(api.turnSnapshot).toHaveBeenCalledWith("s1");
  });

  it("never sends twice for one Enter: the running mark is set before anything is awaited", async () => {
    const { host, api } = setup();
    await host.start();
    const first = host.send("fix it");
    const second = host.send("fix it");
    expect(await second).toBe(false);
    expect(await first).toBe(true);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith("s1", "fix it", undefined, [], undefined);
  });

  it("passes Cursor's \"Allow and retry\" on to the backend (this one turn's permission)", async () => {
    const { host, api } = setup();
    await host.start();
    expect(await host.send("again", [], undefined, "force")).toBe(true);
    expect(api.sendMessage).toHaveBeenCalledWith("s1", "again", undefined, [], "force");
  });

  it("does not send into a turn another window started: the start marker is enough to know", async () => {
    const { host, api } = setup();
    await host.start();
    host.handleEvent(eventOf(started));
    expect(host.snapshot().turn.running).toBe(true);
    expect(await host.send("one more")).toBe(false);
    expect(api.sendMessage).not.toHaveBeenCalled();
    // and it is free again when that turn ends
    host.handleEvent(eventOf(ev({ type: "done", ok: true })));
    await tick();
    expect(host.snapshot().turn).toBe(IDLE_TURN);
    expect(await host.send("one more")).toBe(true);
  });

  it("carries the handoff note a switch still owes, silently, with the person's own words as what is shown", async () => {
    const owed = session({
      handoffs: [{} as never],
      messages: [msg("user", "text", "first"), msg("agent", "text", "reply"), msg("system", "switch", "{}", { detail: "[Handoff] the note" })],
    });
    const { host, api } = setup({}, owed);
    await host.start();
    await host.send("carry on", ["/tmp/a.png"]);
    expect(api.sendMessage).toHaveBeenCalledWith("s1", "[Handoff] the note\n\ncarry on", "carry on", ["/tmp/a.png"], undefined);
  });

  it("edits and retries by cutting the transcript first, then sending (the order matters)", async () => {
    const s = session({ messages: [msg("user", "text", "a"), msg("agent", "text", "b"), msg("user", "text", "c")] });
    const { host, api } = setup({}, s);
    await host.start();
    await host.send("c again", [], 2);
    expect(api.truncateSession).toHaveBeenCalledWith("s1", 2);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.truncateSession.mock.invocationCallOrder[0]).toBeLessThan(api.sendMessage.mock.invocationCallOrder[0]);
  });

  it("a failed send clears the mark, but a refusal because a turn already runs keeps it (that turn's done clears it)", async () => {
    const failing = setup({ sendMessage: vi.fn(async () => Promise.reject("codex binary not found")) });
    await failing.host.start();
    expect(await failing.host.send("x")).toBe(false);
    expect(failing.host.snapshot().turn.running).toBe(false);
    expect(failing.deps.error).toHaveBeenCalledWith("codex binary not found");

    const busy = setup({ sendMessage: vi.fn(async () => Promise.reject("a turn is already running in this session")) });
    await busy.host.start();
    expect(await busy.host.send("x")).toBe(false);
    expect(busy.host.snapshot().turn.running).toBe(true);
    // not stuck: the next look at the backend says it doesn't run
    await busy.host.sync();
    expect(busy.host.snapshot().turn.running).toBe(false);
  });

  it("follows only its own session's events (they go to every window); second opinions are the main window's", async () => {
    const { host } = setup();
    await host.start();
    host.handleEvent(eventOf(started, "s2"));
    host.handleEvent(eventOf(ev({ type: "text_delta", text: "x" }), "s1::second"));
    expect(host.snapshot().turn).toBe(IDLE_TURN);
    host.handleEvent(eventOf(ev({ type: "text_delta", text: "mine" })));
    expect(host.snapshot().turn.live).toHaveLength(1);
  });

  it("when the turn ends the live rows give way to the stored transcript, and the accounts' quotas are read again", async () => {
    const { host, api, set } = setup();
    await host.start();
    host.handleEvent(eventOf(started));
    host.handleEvent(eventOf(ev({ type: "text_delta", text: "Done" })));
    set(session({ messages: [msg("user", "text", "go"), msg("agent", "text", "Done")] }));
    const reads = api.getSession.mock.calls.length;
    const accounts = api.listProfiles.mock.calls.length;
    host.handleEvent(eventOf(ev({ type: "done", ok: true })));
    // the turn stays marked running until the transcript is here: rows and reply change in one step
    expect(host.snapshot().turn.running).toBe(true);
    await tick();
    expect(host.snapshot().turn).toBe(IDLE_TURN);
    expect(api.getSession.mock.calls.length).toBeGreaterThan(reads);
    expect(api.listProfiles.mock.calls.length).toBeGreaterThan(accounts);
    expect(host.snapshot().session?.messages).toHaveLength(2);
  });

  it("reads a session another window wrote once per burst, and not while a turn runs (its done reads it)", async () => {
    vi.useFakeTimers();
    const { host, api } = setup();
    await host.start();
    const base = api.getSession.mock.calls.length;
    host.handleSaved("s1");
    host.handleSaved("s1");
    host.handleSaved("other");
    await vi.advanceTimersByTimeAsync(200);
    expect(api.getSession.mock.calls.length).toBe(base + 1);
    // a turn runs: the write just before its done would show the reply twice (live rows + transcript)
    host.handleEvent(eventOf(started));
    await vi.advanceTimersByTimeAsync(0);
    // (the start marker itself reads once: its request was written just before it)
    const running = api.getSession.mock.calls.length;
    host.handleSaved("s1");
    await vi.advanceTimersByTimeAsync(500);
    expect(api.getSession.mock.calls.length).toBe(running);
  });

  it("a turn another window sent shows its request at once, and a read that raced a newer one never wins", async () => {
    const old = session({ messages: [msg("user", "text", "old")] });
    const fresh = session({ messages: [msg("user", "text", "old"), msg("user", "text", "new")] });
    let release: (s: Session) => void = () => {};
    let n = 0;
    const { host } = setup(
      {
        getSession: vi.fn(async () => {
          n++;
          if (n === 2) return new Promise<Session>((r) => (release = r));
          return n === 1 ? old : fresh;
        }),
      },
      old,
    );
    await host.start();
    const slow = host.reload(); // the second call: held
    await tick();
    await host.reload(); // the third: answers at once with the newer transcript
    expect(host.snapshot().session?.messages).toHaveLength(2);
    release(old); // the held, older answer arrives last
    await slow;
    expect(host.snapshot().session?.messages).toHaveLength(2);
  });

  it("an event that comes in while the done is being read keeps the next turn's view", async () => {
    const { host } = setup();
    await host.start();
    host.handleEvent(eventOf(started));
    host.handleEvent(eventOf(ev({ type: "done", ok: true })));
    host.handleEvent(eventOf(started)); // a queued message the other window sent right away
    await tick();
    expect(host.snapshot().turn.running).toBe(true);
  });

  it("drops a snapshot that raced an event and asks again", async () => {
    let calls = 0;
    const slow = setup({
      turnSnapshot: vi.fn(async () => {
        calls++;
        if (calls === 2) {
          // the answer to the question asked below: a turn running, on its way when that turn's `done` comes in
          await tick();
          return { running: true, approvals: [] };
        }
        return { running: false, approvals: [] };
      }),
    });
    await slow.host.start();
    expect(calls).toBe(1);
    // a start and a done pass the answer on its way
    const pending = slow.host.sync();
    slow.host.handleEvent(eventOf(started));
    slow.host.handleEvent(eventOf(ev({ type: "done", ok: true })));
    await pending;
    // the stale "running" was dropped, the window asked again, and it isn't left running for good
    expect(calls).toBe(3);
    expect(slow.host.snapshot().turn.running).toBe(false);
  });

  it("learns of a turn it was opened in the middle of, and the approval cards it waits on", async () => {
    const { host } = setup({ turnSnapshot: vi.fn(async () => ({ running: true, approvals: [card("7")] })) });
    await host.start();
    const t = host.snapshot().turn;
    expect(t.running).toBe(true);
    expect(t.live).toHaveLength(1);
    // the card's own event and the snapshot can both reach the window, in either order: one card
    host.handleEvent(eventOf(card("7")));
    await host.sync();
    expect(host.snapshot().turn.live.filter((e) => e.type === "approval")).toHaveLength(1);
    // answered (by whichever window): it goes
    host.handleEvent(eventOf(ev({ type: "approval_done", id: "7" })));
    expect(host.snapshot().turn.live).toHaveLength(0);
  });

  it("switching account: refused mid-turn, asks before the same provider after a limit, one note, no send", async () => {
    const limited = session({ messages: [msg("user", "text", "go"), msg("system", "usagelimit", "limit")] });
    const a = setup({}, limited);
    await a.host.start();
    // another provider: no question, the note is written and the switch happens, nothing is sent
    await a.host.switchTo("p2");
    expect(a.deps.confirm).not.toHaveBeenCalled();
    expect(a.api.previewHandoff).toHaveBeenCalledWith("s1", "p2");
    expect(a.api.switchProvider).toHaveBeenCalledWith("s1", "p2", "/tmp/h.md");
    expect(a.api.sendMessage).not.toHaveBeenCalled();

    // the same provider after a limit: asked first; a "no" changes nothing
    const b = setup({}, limited);
    b.deps.confirm = vi.fn(async () => false);
    await b.host.start();
    await b.host.switchTo("p3");
    expect(b.deps.confirm).toHaveBeenCalledTimes(1);
    expect(b.api.switchProvider).not.toHaveBeenCalled();

    // a turn runs: nothing is written
    const c = setup();
    await c.host.start();
    c.host.handleEvent(eventOf(started));
    await c.host.switchTo("p2");
    expect(c.api.previewHandoff).not.toHaveBeenCalled();
    expect(c.deps.info).toHaveBeenCalledWith("app.switch.busy");
  });

  it("a turn that starts while the note is being written stops the switch (the note would be stale)", async () => {
    const h = setup();
    h.api.previewHandoff.mockImplementation(async () => {
      h.host.handleEvent(eventOf(started));
      return { doc_path: "/tmp/h.md", prompt: "[Handoff] note" };
    });
    await h.host.start();
    await h.host.switchTo("p2");
    expect(h.api.switchProvider).not.toHaveBeenCalled();
  });

  it("switch and continue: the note is written with the request left out, the dead turn is cut, then ONE send with the note and the request", async () => {
    const limited = session({
      messages: [msg("user", "text", "first"), msg("agent", "text", "ok"), msg("user", "text", "the big one", { attachments: ["/tmp/x.png"] }), msg("system", "usagelimit", "limit")],
    });
    const { host, api } = setup({}, limited);
    await host.start();
    await host.switchAndResend("p2");
    expect(api.previewHandoff).toHaveBeenCalledWith("s1", "p2", true);
    expect(api.switchProvider).toHaveBeenCalledWith("s1", "p2", "/tmp/h.md", 2);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith("s1", "[Handoff] note\n\nthe big one", "the big one", ["/tmp/x.png"]);
    // busy from the first click: a double click doesn't start it twice
    await host.switchAndResend("p2");
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("switch and continue that fails after the switch puts the request back into the message box (this window's own draft)", async () => {
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    const limited = session({ messages: [msg("user", "text", "the big one"), msg("system", "usagelimit", "limit")] });
    const { host, deps } = setup({ sendMessage: vi.fn(async () => Promise.reject("claude binary not found")) }, limited);
    await host.start();
    await host.switchAndResend("p2");
    expect(host.snapshot().turn.running).toBe(false);
    expect(loadDraft("s1").text).toBe("the big one");
    // under a key of its own: the main window's draft for the session isn't touched
    expect([...store.keys()]).toEqual(["renviel-draft-w:s1"]);
    expect(deps.error).toHaveBeenCalledWith("app.err.resend", "sw.resendRestored");
  });

  it("model, effort, folder, title, pins and options are the session's own commands; the window shows what they return", async () => {
    const { host, api } = setup();
    await host.start();
    await host.rename("New title");
    expect(host.snapshot().session?.title).toBe("New title");
    await host.setModel("gpt-5.5", ["low", "high"]);
    expect(api.setSessionModel).toHaveBeenCalledWith("s1", "gpt-5.5");
    // a session effort the new model doesn't accept is dropped in the same step
    api.setSessionModel.mockResolvedValueOnce(session({ effort: "max" }));
    await host.setModel("gpt-5.5-mini", ["low", "high"]);
    expect(api.setSessionEffort).toHaveBeenCalledWith("s1", null);
    await host.setEffort("high");
    await host.setWorkdir("/other");
    await host.pinMessage(0, true);
    await host.setOptions(true, ["/lib"]);
    expect(api.setSessionWorkdir).toHaveBeenCalledWith("s1", "/other");
    expect(api.setMessagePinned).toHaveBeenCalledWith("s1", 0, true);
    expect(api.setSessionOptions).toHaveBeenCalledWith("s1", true, ["/lib"]);
  });

  it("a deleted session leaves a window that says so", async () => {
    const { host, api } = setup();
    await host.start();
    api.getSession.mockResolvedValue(null);
    await host.reload();
    expect(host.snapshot().phase).toBe("gone");
    expect(host.snapshot().session).toBeNull();
  });

  it("settings changes are read again; focus reads everything", async () => {
    const { host, api } = setup();
    await host.start();
    const s = api.getSettings.mock.calls.length;
    host.handleSettingsChanged();
    await tick();
    expect(api.getSettings.mock.calls.length).toBe(s + 1);
    const g = api.getSession.mock.calls.length;
    host.handleFocus();
    await tick();
    expect(api.getSession.mock.calls.length).toBeGreaterThan(g);
    expect(api.turnSnapshot.mock.calls.length).toBeGreaterThan(1);
  });

  it("is quiet once detached: no state changes, no reads after the window is gone", async () => {
    vi.useFakeTimers();
    const { host, api } = setup();
    await host.start();
    host.detach();
    const n = api.getSession.mock.calls.length;
    host.handleSaved("s1");
    await vi.advanceTimersByTimeAsync(500);
    expect(api.getSession.mock.calls.length).toBe(n);
    const seen = host.snapshot();
    await host.reload();
    expect(host.snapshot()).toBe(seen);
  });

  it("a fork names the session it came from, or says it is gone", async () => {
    const fork = session({ forked_from: "src" });
    const { host, api } = setup({}, fork);
    api.getSession.mockImplementation(async (id: string) => (id === "s1" ? fork : id === "src" ? session({ id: "src", title: "Original" }) : null));
    await host.start();
    await tick();
    expect(host.snapshot().forkSourceTitle).toBe("Original");
    api.getSession.mockImplementation(async (id: string) => (id === "s1" ? fork : null));
    await host.reload();
    await tick();
    expect(host.snapshot().forkSourceTitle).toBeNull();
  });
});

// ---------------------------------------------- the invariants, in source

type Sources = Record<string, string>;
const SOURCES = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./dev/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Sources;

const norm = (p: string) => {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return "./" + out.join("/");
};

/** What `file` imports at run time (a type import is erased by the build and starts nothing). */
function runtimeImports(file: string): string[] {
  const src = SOURCES[file];
  const re = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?\sfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
  const out: string[] = [];
  for (let m = re.exec(src); m; m = re.exec(src)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = "./" + spec.slice(2);
  else if (spec.startsWith(".")) base = norm(from.replace(/\/[^/]*$/, "") + "/" + spec);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) if (SOURCES[base + ext] !== undefined) return base + ext;
  return null;
}

/** Every module that is loaded when `entries` are, and the packages they pull in. */
function closure(entries: string[]): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const walk = (f: string) => {
    if (files.has(f)) return;
    files.add(f);
    for (const spec of runtimeImports(f)) {
      const r = resolveImport(f, spec);
      if (r) walk(r);
      else if (!spec.startsWith(".") && !spec.startsWith("@/")) packages.add(spec);
    }
  };
  entries.forEach(walk);
  return { files, packages };
}

/** What the window itself is made of: the root, its host, the hook that wires the host to the backend, the window's chrome. */
const WINDOW_FILES = [
  "./components/SessionWindow.tsx",
  "./lib/session-window-host.ts",
  "./lib/use-session-window.ts",
  "./lib/use-window-chrome.ts",
  "./lib/session-window.ts",
];

describe("a session window is not a second App (INVARIANT 1, held against the source)", () => {
  // Everything that sends, schedules or notifies by itself lives in App.tsx and the hooks it runs. If one of
  // them gets into the window's import graph, the window would run it too — and every agent event is broadcast
  // to every window, so each send and each notification would happen twice.
  const SINGLETONS = [
    "./App.tsx",
    // the send queue's dispatcher and auto-continue are App's own effects; these are the hooks that carry the rest
    "./lib/workflow-runner.ts",
    "./lib/use-automations.ts",
    "./lib/automation-runner.ts",
    "./lib/use-verify-host.ts",
    "./lib/goal-loop-driver.ts",
    "./hooks/useAttention.ts",
    "./lib/quota-notify.ts",
    "./lib/update.ts",
    "./lib/chime.ts",
    // sign-in, the tour, settings, the tray's and the main window's own pages
    "./components/SignInDialog.tsx",
    "./components/LoginScreen.tsx",
    "./components/Onboarding.tsx",
    "./components/SettingsModal.tsx",
    "./components/TrayUsage.tsx",
    // the main window's side of session windows
    "./lib/use-session-windows.ts",
    "./lib/terminals.ts",
    "./lib/editor-store.ts",
  ];
  const SERVICES = ["@tauri-apps/plugin-notification", "@tauri-apps/plugin-updater"];

  it("holds none of those modules, directly or through the chat it shows", () => {
    for (const f of [...WINDOW_FILES, ...SINGLETONS]) expect(SOURCES[f], `${f} exists`).toBeDefined();
    const { files, packages } = closure(WINDOW_FILES);
    // not vacuous: the chat and the host really are in the graph
    for (const f of ["./components/Chat.tsx", "./lib/session-window-host.ts", "./lib/handoff.ts", "./lib/live.ts"]) expect(files.has(f), f).toBe(true);
    expect(files.size).toBeGreaterThan(50);
    for (const f of SINGLETONS) expect(files.has(f), `${f} must not be loaded by a session window`).toBe(false);
    for (const p of SERVICES) expect(packages.has(p), `${p} must not be loaded by a session window`).toBe(false);
  });

  it("the check sees a violation (a deny-listed module added to the window would be found)", () => {
    // the same closure, started from the window plus one forbidden hook: the module shows up
    const { files } = closure([...WINDOW_FILES, "./lib/use-automations.ts"]);
    expect(files.has("./lib/use-automations.ts")).toBe(true);
    // and a type-only import of one is not a load (verify-api.ts names the goal loop's type)
    expect(runtimeImports("./lib/verify-api.ts")).not.toContain("./goal-loop-driver");
  });

  it("makes only the backend calls of the host, plus showing the main window, opening a link and the lights", () => {
    const iface = /export interface HostApi \{([\s\S]*?)\n\}/.exec(SOURCES["./lib/session-window-host.ts"])![1];
    const allowed = new Set([...iface.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]));
    for (const extra of ["showMainWindow", "openUrl", "trafficLights"]) allowed.add(extra);
    for (const f of WINDOW_FILES) {
      const used = [...SOURCES[f].matchAll(/\bapi\.(\w+)/g)].map((m) => m[1]);
      for (const name of used) expect(allowed.has(name), `${f} calls api.${name}`).toBe(true);
      // no raw IPC either: every call is one of the lines above
      expect(/\binvoke\(/.test(SOURCES[f]), `${f} invokes the backend directly`).toBe(false);
      expect(/\bemit\(/.test(SOURCES[f]), `${f} emits an event`).toBe(false);
    }
    // the host's own list holds nothing that sends by itself, notifies, writes settings or makes windows
    for (const name of allowed) {
      expect(/^(updateSettings|updateCheck|accountLogout|accountRefresh|setAttentionBadge|secondOpinion|runCheckNow|setCheckForced|clearForcedChecks|createSession|createWorktreeSession|forkSession|deleteSession|clearAllSessions|automation\w*|installCli|quitApp|openSessionWindow|resyncTurns|setSessionResumeAt|steerTurn|answerApproval)$/.test(name), name).toBe(false);
    }
  });

  it("holds no timer that sends: the one poll only reads, and nothing else schedules", () => {
    for (const f of WINDOW_FILES) {
      const timers = SOURCES[f].match(/\bset(Interval|Timeout)\(/g) ?? [];
      // the poll (use-session-window.ts), the burst of writes read once (host), nothing else
      if (f === "./lib/use-session-window.ts") expect(timers).toEqual(["setInterval("]);
      else if (f === "./lib/session-window-host.ts") expect(timers).toEqual(["setTimeout("]);
      else expect(timers, f).toEqual([]);
    }
    const hook = SOURCES["./lib/use-session-window.ts"];
    expect(hook).toMatch(/setInterval\(\(\) => \{\s*if \(visible\(\)\) host\.handlePoll\(\);\s*\}, POLL_MS\)/);
    // handlePoll only asks the backend what the turn is doing
    const host = SOURCES["./lib/session-window-host.ts"];
    expect(/handlePoll = \(\) => \{\s*void this\.sync\(\);\s*\};/.test(host)).toBe(true);
  });

  it("never notifies, plays a sound, queues or writes settings", () => {
    for (const f of WINDOW_FILES) {
      const src = SOURCES[f];
      for (const word of ["sendNotification", "playChime", "isPermissionGranted", "onQueue", "enqueue", "saveSettings", "updateSettings", "personSends", "dueResumes", "useWorkflowRunner", "useAutomations", "useGoalLoop", "useAttention"]) {
        expect(src.includes(word), `${f} mentions ${word}`).toBe(false);
      }
    }
  });

  it("the window's only send is the host's, and it marks the session before it asks (INVARIANT 2)", () => {
    const host = SOURCES["./lib/session-window-host.ts"];
    // sendMessage is called from `send` and `switchAndResend` only
    const calls = [...host.matchAll(/api\.sendMessage\(/g)].length;
    expect(calls).toBe(3); // send (with and without the note) + switch and continue
    const send = host.slice(host.indexOf("send = async"), host.indexOf("stop = async"));
    expect(send.indexOf("if (this.running) return false;")).toBeGreaterThan(0);
    expect(send.indexOf("this.setTurn({ running: true, live: [] });")).toBeLessThan(send.indexOf("await "));
    expect(send.indexOf("if (this.running) return false;")).toBeLessThan(send.indexOf("this.setTurn"));
    const resend = host.slice(host.indexOf("switchAndResend = async"), host.indexOf("setModel = async"));
    expect(resend.indexOf("this.setTurn({ running: true, live: [] });")).toBeLessThan(resend.indexOf("await api.previewHandoff"));
  });
});

describe("the main window's side of two windows on one session (INVARIANT 2)", () => {
  it("counts a turn another window sent as running, so its queue can't send into it", () => {
    // the start marker (send_message emits it for every send) of a session App doesn't mark running
    expect(appSrc).toContain("isForeignTurnStart(event, runningRef.current.has(session_id))");
    const at = appSrc.indexOf("isForeignTurnStart(event");
    const hook = appSrc.slice(at, at + 400);
    expect(hook).toContain("markRunning(session_id, true)");
    // a goal loop that was driving the session ends: a person took over (only a RUNNING loop; an armed one waits for the main window's own send)
    expect(hook).toContain("goalRef.current?.busy(session_id)");
    expect(hook).toContain("goalRef.current.personSends(session_id)");
    // every send App makes marks the session first, so its own marker never reads as foreign
    for (const call of ["await api.sendMessage(sid, `${handoff}", "await api.sendMessage(sid, text,", "await api.sendMessage(\n          sid,"]) {
      const i = appSrc.indexOf(call);
      expect(i, call).toBeGreaterThan(0);
      expect(appSrc.lastIndexOf("markRunning(sid, true)", i), call).toBeGreaterThan(appSrc.lastIndexOf("useCallback(", i));
    }
  });

  it("the backend emits the marker on every send, once it has claimed the session and before the CLI says anything", () => {
    const send = mainRs.slice(mainRs.indexOf("async fn send_message("), mainRs.indexOf("fn stop_turn("));
    const marker = `StreamEvent::info("${TURN_STARTED}")`;
    expect(send).toContain(marker);
    expect(send.indexOf("RunEntry::start(&profile.id)")).toBeLessThan(send.indexOf(marker));
    expect(send.indexOf(marker)).toBeLessThan(send.indexOf("tauri::async_runtime::spawn("));
    // a second opinion has its own marker under `<id>::second`: not a turn of the session
    expect(mainRs.match(new RegExp(`StreamEvent::info\\("${TURN_STARTED}"\\)`, "g"))).toHaveLength(2);
  });

  it("holds a notification back while a session window is the one in front", () => {
    const notify = appSrc.slice(appSrc.indexOf("const notify = useCallback"), appSrc.indexOf("useQuotaWarnings(profiles"));
    expect(notify).toContain("document.hasFocus()");
    expect(notify).toContain("api.sessionWindowFocused()");
    expect(notify.indexOf("sessionWindowFocused")).toBeLessThan(notify.indexOf("sendNotification"));
  });

  it("only listens: it marks windows and re-reads a changed session, it opens nothing by itself", () => {
    const hook = SOURCES["./lib/use-session-windows.ts"];
    expect(hook).not.toMatch(/openSessionWindow|sendMessage|updateSettings/);
    expect(appSrc).toMatch(/useSessionWindows\(\s*\(sid\) => \{\s*if \(runningRef\.current\.has\(sid\)\) return;/);
  });
});

describe("the chat in a session window", () => {
  it("drops what belongs to the main window: the view switch, the dock toggles, the panels, the editor", () => {
    // each of these sits behind the `satellite` check
    expect(chatSrc).toContain('const inStrip = !!strip?.tools && props.windowing?.kind !== "satellite";');
    for (const needle of ["<ViewSwitch", "<DockToggles", 'props.onTogglePanel(id)', 'props.onView("editor")']) {
      const at = chatSrc.indexOf(needle);
      expect(at, needle).toBeGreaterThan(0);
      // the main window's top bar (inStrip: never the pane beside) or the row's satellite check
      expect(chatSrc.slice(Math.max(0, at - 1600), at), needle).toMatch(/"satellite"|inStrip && strip\?\.tools/);
    }
    // there is no queue here: the composer says so, and Enter says why nothing happened
    // (the pane beside says its own: show it on the left, chat-settings-props.test.ts)
    expect(chatSrc).toContain('t(props.onQueue ? "chat.placeholderRunning" : splitRef.current ? "split.placeholderRunning" : "sw.placeholderRunning")');
    expect(chatSrc).toContain('toast.info(t(w.split ? "split.queueOnLeft" : "sw.queueInMain"), {');
  });

  it("is handed no queue, no panel, no settings write: the root passes none of those props", () => {
    const root = SOURCES["./components/SessionWindow.tsx"];
    const props = root.slice(root.indexOf("<Chat"), root.indexOf("/>", root.indexOf("<Chat")));
    for (const absent of ["onQueue", "queued", "onRemoveQueued", "onSendNow", "onSteerQueued", "onSecondOpinion", "onFork", "onWorktree", "onCompare", "onResumeAt", "workflowRun", "onOpenFile", "onSaveSettings"]) {
      expect(props.includes(absent), absent).toBe(false);
    }
    // the permission mode is Settings: choosing one says where to change it
    expect(props).toContain('onPermChange={() => toast.info(tt("sw.permInMain"))}');
  });
});

describe("the capability (INVARIANT 4)", () => {
  const cap = JSON.parse(capabilityRaw) as { identifier: string; windows: string[]; permissions: string[] };
  it("is for session windows only, with the least that works", () => {
    expect(cap.identifier).toBe("session-window");
    expect(cap.windows).toEqual(["session-*"]);
    // nothing that creates a window or a webview, emits, notifies, updates, quits, or is a whole default set
    for (const p of cap.permissions) expect(p, p).not.toMatch(/create|emit|notification|updater|process|shortcut|deep-link|:default|close|destroy/);
    expect([...cap.permissions].sort()).toEqual([
      "core:event:allow-listen",
      "core:event:allow-unlisten",
      "core:webview:allow-set-webview-zoom",
      "core:window:allow-internal-toggle-maximize",
      "core:window:allow-set-title",
      "core:window:allow-start-dragging",
      "dialog:allow-ask",
      "dialog:allow-open",
      "dialog:allow-save",
    ]);
  });

  it("covers the Tauri APIs the window's files call, and nothing it doesn't", () => {
    const used = (api: string) => WINDOW_FILES.some((f) => SOURCES[f].includes(api));
    expect(used("setZoom(")).toBe(true); // core:webview:allow-set-webview-zoom
    expect(used("setTitle(")).toBe(true); // core:window:allow-set-title
    // events are only listened to, from the `onX` helpers of api.ts
    for (const f of WINDOW_FILES) expect(/@tauri-apps\/api\/event/.test(SOURCES[f]), f).toBe(false);
    // the window's JS never reaches for window creation
    for (const f of WINDOW_FILES) expect(/WebviewWindow|new Window\(|new Webview\(/.test(SOURCES[f]), f).toBe(false);
  });
});
