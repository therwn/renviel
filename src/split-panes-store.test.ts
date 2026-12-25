// What the side-by-side doors do, run through the store App reads
// (lib/split-panes.ts) with a fake App behind it: open, the narrow and full
// cases, close one, put one on the left, a pane to its own window (and its
// draft), ⌘D. docs/agents/workspace.md "Side by side".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplitPanes, type PaneHost } from "./lib/split-panes";
import { besideFull, besideOpen, besideRestore, splitGeometry, SPLIT_MAX_BESIDE } from "./lib/split";
import { carryDraftToWindow, dropCarriedDraft, loadDraft, onDraftMove, removeDraft, saveDraft, setDraftScope, undoCarriedDraft, type DraftMove } from "./lib/drafts";
import { SESSION_WINDOW_DRAFT_SCOPE } from "./lib/session-window";
import appSrc from "./App.tsx?raw";

function fakeApp(opts: { width?: number; active?: string | null; windows?: string[]; failOpen?: boolean } = {}) {
  const log: string[] = [];
  const st = { width: opts.width ?? 1600, active: opts.active === undefined ? "a" : opts.active, windows: new Set(opts.windows ?? []), failOpen: !!opts.failOpen };
  const host: PaneHost = {
    activeId: () => st.active,
    width: () => st.width,
    pick: (id) => void log.push(`pick ${id}`),
    show: (n) => void log.push(`show ${n}`),
    say: (key, n) => void log.push(key === "split.full" ? `say ${key} ${n}` : `say ${key}`),
    openWindow: async (id) => {
      log.push(`window ${id}`);
      if (st.failOpen) throw new Error("3 session windows are open already");
      st.windows.add(id);
    },
    hasWindow: (id) => st.windows.has(id),
    carryDraft: (id) => {
      log.push(`draft ${id}`);
      return `carried ${id}`;
    },
    dropDraft: (id, carried) => void log.push(`drop ${id} (${carried})`),
    undoDraft: (id, carried) => void log.push(`undo ${id} (${carried})`),
    failed: (e) => void log.push(`failed ${String(e)}`),
  };
  const store = new SplitPanes(() => host);
  let renders = 0;
  store.subscribe(() => renders++);
  const exists = () => true;
  return { store, log, st, renders: () => renders, exists };
}

describe("the side-by-side doors (lib/split-panes.ts)", () => {
  it("opens three beside the one on screen, then says they are full", () => {
    const { store, log, renders } = fakeApp();
    store.open("b");
    store.open("c");
    store.open("d");
    expect(store.get()).toEqual(["b", "c", "d"]);
    expect(log).toEqual(["show 1", "show 2", "show 3"]);
    store.open("e");
    expect(store.get()).toEqual(["b", "c", "d"]);
    expect(log.at(-1)).toBe(`say split.full ${SPLIT_MAX_BESIDE}`);
    // already beside, or the one on the left: nothing new
    store.open("c");
    store.open("a");
    expect(store.get()).toEqual(["b", "c", "d"]);
    expect(renders()).toBe(3);
  });

  it("with no session on screen it simply opens one", () => {
    const { store, log } = fakeApp({ active: null });
    store.open("b");
    expect(store.get()).toEqual([]);
    expect(log).toEqual(["pick b"]);
  });

  it("room for only one pane: another takes its place, as the two-chat view did", () => {
    // 1000px: two chats fit, three don't (the reviewer's case)
    const { store, log, st } = fakeApp({ width: 1000 });
    store.open("b");
    store.open("c");
    expect(store.get()).toEqual(["c"]);
    expect(log).toEqual(["show 1", "show 1"]);
    expect(log.some((l) => l.startsWith("say"))).toBe(false);
    // panes opened while wider: the rightmost one drawn is replaced, the hidden ones wait
    st.width = 1600;
    store.open("d");
    store.open("e");
    expect(store.get()).toEqual(["c", "d", "e"]);
    st.width = 1100;
    store.open("f");
    expect(store.get()).toEqual(["c", "f", "e"]);
    // a hidden one picked again comes forward into the rightmost drawn place
    store.open("e");
    expect(store.get()).toEqual(["c", "e", "f"]);
    // no room for even one: say why, keep what is open
    st.width = 700;
    store.open("g");
    expect(store.get()).toEqual(["c", "e", "f"]);
    expect(log.at(-1)).toBe("say split.narrow");
  });

  it("closes one pane and keeps the others, or puts one on the left", () => {
    const { store, log } = fakeApp();
    for (const id of ["b", "c", "d"]) store.open(id);
    store.close("c");
    expect(store.get()).toEqual(["b", "d"]);
    store.here("b");
    expect(store.get()).toEqual(["d"]);
    expect(log.at(-1)).toBe("pick b");
    // the session put on the left leaves the panes (App's effect)
    store.open("b");
    store.leftIs("b");
    expect(store.get()).toEqual(["d"]);
  });

  it("hands a pane to its own window with its draft, and only then closes it", async () => {
    const { store, log } = fakeApp();
    for (const id of ["b", "c", "d"]) store.open(id);
    const done = store.popOut("c");
    // the draft goes before the window opens; the pane waits for the window
    expect(log.slice(-2)).toEqual(["draft c", "window c"]);
    expect(store.get()).toEqual(["b", "c", "d"]);
    await done;
    // the window has it: the main window lets go of it, before the pane unmounts
    expect(log.at(-1)).toBe("drop c (carried c)");
    expect(store.get()).toEqual(["b", "d"]);
    // its window is open: a second pop-out of the same session carries nothing
    store.open("c");
    await store.popOut("c");
    expect(log.filter((l) => l === "draft c")).toHaveLength(1);
    expect(log.filter((l) => l.startsWith("drop c"))).toHaveLength(1);
  });

  it("keeps the pane when the window doesn't open", async () => {
    const { store, log } = fakeApp({ failOpen: true });
    store.open("b");
    await store.popOut("b");
    expect(store.get()).toEqual(["b"]);
    expect(log.at(-1)).toBe("failed Error: 3 session windows are open already");
    // and its draft stays in the main window; the window's older one comes back
    expect(log.some((l) => l.startsWith("drop"))).toBe(false);
    expect(log.slice(-4)).toEqual(["draft b", "window b", "undo b (carried b)", "failed Error: 3 session windows are open already"]);
  });

  it("carries the draft the same way from the chat on the left and the sidebar row", async () => {
    // App's openSessionWindow is the store's openWindow: no pane involved
    const { store, log, st } = fakeApp();
    store.open("b");
    expect(await store.openWindow("a")).toBe(true);
    expect(log.slice(-3)).toEqual(["draft a", "window a", "drop a (carried a)"]);
    expect(store.get()).toEqual(["b"]);
    // open already: shown again, nothing carried (its composer holds its own)
    expect(await store.openWindow("a")).toBe(true);
    expect(log.slice(-1)).toEqual(["window a"]);
    // a pane's session opened in a window from its sidebar row: the pane stays
    expect(await store.openWindow("b")).toBe(true);
    expect(store.get()).toEqual(["b"]);
    // a window that doesn't open: the carry is undone, nothing dropped
    st.failOpen = true;
    expect(await store.openWindow("c")).toBe(false);
    expect(log.slice(-4)).toEqual(["draft c", "window c", "undo c (carried c)", "failed Error: 3 session windows are open already"]);
  });

  it("⌘D closes them all and brings the same ones back", () => {
    const { store, exists } = fakeApp();
    for (const id of ["b", "c", "d"]) store.open(id);
    store.close("c");
    store.toggle(exists, ["x"]);
    expect(store.get()).toEqual([]);
    store.toggle(exists, ["x"]);
    expect(store.get()).toEqual(["b", "d"]);
  });

  it("⌘D doesn't bring back beside a session moved to its own window", async () => {
    // the last pane popped out, then ⌘D: the most recent other, not the moved one
    const { store, exists } = fakeApp();
    store.open("b");
    await store.popOut("b");
    expect(store.get()).toEqual([]);
    expect(store.lastBeside()).toEqual([]);
    store.toggle(exists, ["x"]);
    expect(store.get()).toEqual(["x"]);
    // one of two popped out: ⌘D twice brings back the other only
    store.closeAll();
    store.open("c");
    store.open("d");
    await store.popOut("d");
    store.toggle(exists, []);
    expect(store.get()).toEqual([]);
    store.toggle(exists, []);
    expect(store.get()).toEqual(["c"]);
  });

  it("⌘D skips a session that got its own window some other way", async () => {
    // closed beside, then its sidebar row's "Open in a window": still in
    // `last`, but ⌘D leaves it where it is, and never picks it as the recent one
    const { store, exists } = fakeApp();
    store.open("b");
    store.open("c");
    store.closeAll();
    expect(store.lastBeside()).toEqual(["b", "c"]);
    await store.openWindow("b");
    store.toggle(exists, ["b", "x"]);
    expect(store.get()).toEqual(["c"]);
    store.closeAll();
    await store.openWindow("c");
    store.toggle(exists, ["b", "c", "x"]);
    expect(store.get()).toEqual(["x"]);
    // App passes every session; the store does the window check
    expect(appSrc).toContain("paneStore.toggle(");
    expect(appSrc).not.toContain("own.has(id)");
    expect(appSrc).toContain("const openSessionWindow = useCallback((id: string) => void paneStore.openWindow(id), [paneStore]);");
    expect(appSrc).toContain("undoDraft: undoCarriedDraft,");
  });

  it("offers another session beside while fewer than the most are drawn", () => {
    // three open, all drawn: full, as besideOpen says
    for (const w of [0, 1440, 2000, 1439, 1100, 1079, 800, 700]) {
      const panes = ["b", "c", "d"];
      const g = splitGeometry(w, panes.length);
      const shown = g.fits ? g.shown : 0;
      const r = besideOpen(panes, "e", "a", w);
      expect(besideFull(panes, shown), `${w}px`).toBe("say" in r && r.say === "split.full");
    }
    expect(besideFull(["b", "c"], 2)).toBe(false);
    expect(besideFull(["b", "c", "d"], 3)).toBe(true);
    expect(besideFull(["b", "c", "d"], 2)).toBe(false);
    // ⌘K's item and the header's picker follow it, not the count open
    expect(appSrc).toContain("full={besideFull(panes, shownPanes.length)}");
    expect(appSrc).toContain("onOpenBeside={active && !besideFull(panes, shownPanes.length) ? openBesidePicker : undefined}");
    expect(appSrc).not.toContain("panes.length < SPLIT_MAX_BESIDE");
  });

  it("⌘D brings back as many as fit, and says why when none does", () => {
    const { store, st, exists, log } = fakeApp();
    for (const id of ["b", "c", "d"]) store.open(id);
    store.toggle(exists, []);
    st.width = 1100;
    store.toggle(exists, []);
    expect(store.get()).toEqual(["b", "c"]);
    store.toggle(exists, []);
    st.width = 700;
    store.toggle(exists, []);
    expect(store.get()).toEqual([]);
    expect(log.at(-1)).toBe("say split.narrow");
  });

  it("forgets a deleted session, and everything on Delete all", () => {
    const { store, exists } = fakeApp();
    for (const id of ["b", "c"]) store.open(id);
    store.forget("c");
    expect(store.get()).toEqual(["b"]);
    store.forget("b");
    store.toggle(exists, []);
    expect(store.get()).toEqual([]);
    store.open("d");
    store.reset();
    expect(store.lastBeside()).toEqual([]);
    expect(store.get()).toEqual([]);
  });

  it("decides the same way as the pure rules", () => {
    expect(besideOpen(["b"], "c", "a", 1000)).toEqual({ panes: ["c"] });
    expect(besideOpen(["b"], "c", "a", 1080)).toEqual({ panes: ["b", "c"] });
    expect(besideOpen([], "b", "a", 719)).toEqual({ say: "split.narrow" });
    expect(besideOpen(["b", "c", "d"], "e", "a", 1440)).toEqual({ say: "split.full" });
    // full but only two drawn: the rightmost drawn takes it
    expect(besideOpen(["b", "c", "d"], "e", "a", 1439)).toEqual({ panes: ["b", "e", "d"] });
    // a drop on a pane still replaces that one
    expect(besideOpen(["b", "c"], "e", "a", 1100, { kind: "replace", index: 0 })).toEqual({ panes: ["e", "c"] });
    // not measured yet: as many as may be open
    expect(besideOpen(["b", "c"], "d", "a", 0)).toEqual({ panes: ["b", "c", "d"] });
    expect(besideRestore(["b", "c", "d"], 1100)).toEqual({ panes: ["b", "c"] });
    expect(besideRestore(["b"], 700)).toEqual({ say: "split.narrow" });
  });
});

describe("a pane's draft goes to its own window (lib/drafts.ts)", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setDraftScope("");
  });

  it("copies the main window's draft into the session window's scope", () => {
    saveDraft("s1", "half typed", ["/tmp/a.png"]);
    const carried = carryDraftToWindow("s1");
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("s1")).toEqual({ text: "half typed", attachments: ["/tmp/a.png"] });
    // until the window has opened the main window keeps its copy (a window
    // that fails to open leaves the draft where it was)
    setDraftScope("");
    expect(loadDraft("s1").text).toBe("half typed");
    expect(carried).toBe(JSON.stringify({ text: "half typed", attachments: ["/tmp/a.png"] }));
  });

  it("moves the draft: once the window is open the main window has none", () => {
    // "fix the tests" typed in pane B, B popped out, sent from the window:
    // B opened again in the main window must not offer it a second time
    saveDraft("m1", "fix the tests", []);
    const carried = carryDraftToWindow("m1");
    expect(carried).not.toBeNull();
    dropCarriedDraft("m1", carried!);
    expect(store.has("renviel-draft:m1")).toBe(false);
    expect(loadDraft("m1").text).toBe("");
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("m1").text).toBe("fix the tests");
    // the window sends it: no copy anywhere
    saveDraft("m1", "", []);
    expect([...store.keys()].filter((k) => k.endsWith(":m1"))).toEqual([]);
  });

  it("keeps text typed in the main window while the window was opening", () => {
    saveDraft("m2", "first", []);
    const carried = carryDraftToWindow("m2")!;
    saveDraft("m2", "first and more", []);
    dropCarriedDraft("m2", carried);
    expect(loadDraft("m2").text).toBe("first and more");
  });

  it("replaces an older window draft, leaves it alone when there is nothing to carry", () => {
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    saveDraft("s2", "older", []);
    setDraftScope("");
    carryDraftToWindow("s2");
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("s2").text).toBe("older");
    setDraftScope("");
    saveDraft("s2", "newer", []);
    carryDraftToWindow("s2");
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("s2").text).toBe("newer");
  });

  it("puts the window's older draft back when the window didn't open", () => {
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    saveDraft("u1", "older", []);
    setDraftScope("");
    saveDraft("u1", "newer", []);
    const carried = carryDraftToWindow("u1")!;
    undoCarriedDraft("u1", carried);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("u1").text).toBe("older");
    setDraftScope("");
    expect(loadDraft("u1").text).toBe("newer");
    // none before: none again
    saveDraft("u2", "typed", []);
    undoCarriedDraft("u2", carryDraftToWindow("u2")!);
    expect(store.has("renviel-draft-w:u2")).toBe(false);
    expect(loadDraft("u2").text).toBe("typed");
    // two tries before either settles: the first window draft comes back
    saveDraft("u3", "one", []);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    saveDraft("u3", "window's own", []);
    setDraftScope("");
    const c1 = carryDraftToWindow("u3")!;
    carryDraftToWindow("u3");
    undoCarriedDraft("u3", c1);
    setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
    expect(loadDraft("u3").text).toBe("window's own");
    setDraftScope("");
    // changed since the carry, or already settled: left alone
    saveDraft("u4", "main", []);
    const c4 = carryDraftToWindow("u4")!;
    store.set("renviel-draft-w:u4", JSON.stringify({ text: "typed in the window meanwhile", attachments: [] }));
    undoCarriedDraft("u4", c4);
    expect(JSON.parse(store.get("renviel-draft-w:u4")!).text).toBe("typed in the window meanwhile");
    saveDraft("u5", "sent", []);
    const c5 = carryDraftToWindow("u5")!;
    dropCarriedDraft("u5", c5);
    undoCarriedDraft("u5", c5);
    expect(JSON.parse(store.get("renviel-draft-w:u5")!).text).toBe("sent");
  });

  it("never carries a deleted session's draft or a broken one", () => {
    store.set("renviel-draft:s3", "not json");
    carryDraftToWindow("s3");
    expect(store.has("renviel-draft-w:s3")).toBe(false);
    saveDraft("s4", "secret", []);
    removeDraft("s4");
    store.set("renviel-draft:s4", JSON.stringify({ text: "secret", attachments: [] }));
    carryDraftToWindow("s4");
    expect(store.has("renviel-draft-w:s4")).toBe(false);
  });

  describe("the composer on screen (components/Chat.tsx onDraftMove)", () => {
    beforeEach(() => void vi.stubGlobal("window", new EventTarget()));

    it("saves its latest typing before the copy, and lets go of the draft after", () => {
      const seen: DraftMove[] = [];
      // a composer holding typing its debounced save hasn't written yet
      const off = onDraftMove((d) => {
        seen.push(d);
        if (d.phase === "flush") saveDraft(d.sessionId, "typed just now", []);
      });
      saveDraft("m3", "typed", []);
      const carried = carryDraftToWindow("m3")!;
      setDraftScope(SESSION_WINDOW_DRAFT_SCOPE);
      expect(loadDraft("m3").text).toBe("typed just now");
      setDraftScope("");
      dropCarriedDraft("m3", carried);
      off();
      expect(seen.map((d) => [d.sessionId, d.phase, d.text])).toEqual([
        ["m3", "flush", ""],
        ["m3", "moved", "typed just now"],
      ]);
      expect(store.has("renviel-draft:m3")).toBe(false);
    });
  });
});
