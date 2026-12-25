import { afterEach, describe, expect, it, vi } from "vitest";
import { fileAtTop, guessHeight, hasLines, LARGE_DIFF, nextRead, sameFiles, stepFile, stepKey } from "./lib/all-diffs";
import { foldUnchanged, parseDiff, splitRows } from "./lib/diff";
import { diffHash, MAX_SEEN, MAX_SESSIONS, parseSeen, SEEN_STORE, withSeen } from "./lib/diff-seen";
import { groupChecks, prSummary } from "./lib/pr";
import { fileStamps } from "./lib/session-history";
import type { CheckRun, PrDetail, Session } from "./api";
import pageSrc from "./components/AllDiffs.tsx?raw";
import panelsSrc from "./components/SessionPanels.tsx?raw";
import prSrc from "./components/PrPanel.tsx?raw";
import scmSrc from "./components/SourceControl.tsx?raw";
import appSrc from "./App.tsx?raw";

const quiet = (from: number, n: number) => Array.from({ length: n }, (_, i) => ` line ${from + i}`).join("\n");
/** a whole-file diff: a change at line 11 and one at line 32 of 60 */
const whole = `diff --git a/a.ts b/a.ts\nindex 1a2b3c4..5d6e7f8 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1,60 +1,61 @@\n${quiet(1, 10)}\n-old\n+new\n+more\n${quiet(12, 20)}\n-x\n+y\n${quiet(33, 28)}\n`;

describe("the unchanged stretches of a whole-file diff", () => {
  const lines = parseDiff(whole);
  const gaps = (l: ReturnType<typeof parseDiff>) => l.flatMap((x) => (x.gap ? [x.gap.count] : []));

  it("fold to one line each, three lines around every change stay, and no @@ header", () => {
    const f = foldUnchanged(lines);
    expect(gaps(f)).toEqual([7, 14, 25]);
    expect(f[0].kind).toBe("gap");
    expect(f.some((l) => l.kind === "hunk")).toBe(false);
    expect(f.filter((l) => l.kind === "ctx").map((l) => l.new)).toEqual([8, 9, 10, 13, 14, 15, 30, 31, 32, 34, 35, 36]);
  });

  it("nothing is lost: the lines shown and the ones folded are the file", () => {
    const f = foldUnchanged(lines);
    expect(f.filter((l) => !l.gap).length + gaps(f).reduce((a, b) => a + b, 0)).toBe(lines.length - 1);
  });

  it("open one at a time, and a comment inside an opened one doesn't close its rest", () => {
    const f = foldUnchanged(lines);
    const second = f.filter((l) => l.gap)[1].gap!;
    expect(gaps(foldUnchanged(lines, [second]))).toEqual([7, 25]);
    expect(gaps(foldUnchanged(lines, [second], (l) => l.new === 22))).toEqual([7, 25]);
  });

  it("a line with a comment stays in view with its neighbours", () => {
    const f = foldUnchanged(lines, [], (l) => l.new === 50);
    expect(f.filter((l) => l.kind === "ctx").map((l) => l.new)).toEqual(expect.arrayContaining([47, 48, 49, 50, 51, 52, 53]));
    expect(gaps(f)).toEqual([7, 14, 10, 8]);
  });

  it("git's usual three lines of context come back as they were, headers included", () => {
    const short = parseDiff(`diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -8,7 +8,8 @@\n${quiet(8, 3)}\n-old\n+new\n+more\n${quiet(12, 3)}\n@@ -29,7 +30,7 @@\n${quiet(29, 3)}\n-x\n+y\n${quiet(33, 3)}\n`);
    expect(foldUnchanged(short)).toEqual(short);
  });

  it("a missing last newline is said only beside its line", () => {
    const end = parseDiff(`${whole}\\ No newline at end of file\n`);
    expect(foldUnchanged(end).some((l) => l.kind === "note")).toBe(false);
    const third = foldUnchanged(end).filter((l) => l.gap)[2].gap!;
    expect(foldUnchanged(end, [third]).at(-1)!.kind).toBe("note");
  });

  it("side by side a fold spans both columns", () => {
    expect(splitRows(foldUnchanged(lines)).filter((r) => r.full?.gap).length).toBe(3);
  });
});

describe("a file ticked as seen", () => {
  it("is its diff, not its name: a change that moved on is unseen, git's object names don't count", () => {
    const h = diffHash("\0a.ts", whole);
    expect(diffHash("\0a.ts", whole.replace("index 1a2b3c4..5d6e7f8 100644", "index 0000000..ffffff1 100644"))).toBe(h);
    expect(diffHash("\0a.ts", whole.replace("+new", "+newer"))).not.toBe(h);
    expect(diffHash("\0b.ts", whole)).not.toBe(h);
    expect(diffHash("/x\0a.ts", whole)).not.toBe(h);
    // the list's version of the file doesn't matter where the lines tell
    expect(diffHash("\0a.ts", whole, "v2")).toBe(h);
  });

  it("a diff that can't tell the change goes by git's object names and the file's version", () => {
    const png = (to: string) => `diff --git a/l.png b/l.png\nindex 1a2b3c4..${to} 100644\nBinary files a/l.png and b/l.png differ\n`;
    expect(diffHash("l", png("aaaaaaa"))).not.toBe(diffHash("l", png("bbbbbbb")));
    // a binary file git doesn't track has no diff at all
    expect(diffHash("l", "", "10@1")).not.toBe(diffHash("l", "", "10@2"));
    const cut = `${whole}… (diff truncated)\n`;
    expect(diffHash("a", cut, "v1")).not.toBe(diffHash("a", cut, "v2"));
  });

  it("is kept per session, newest first, up to the caps", () => {
    let raw = withSeen(null, "s1", ["a", "a", "b"]);
    raw = withSeen(raw, "s2", ["c"]);
    expect(parseSeen(raw)).toEqual([{ s: "s2", h: ["c"] }, { s: "s1", h: ["a", "b"] }]);
    expect(parseSeen(withSeen(raw, "s2", [])).map((e) => e.s)).toEqual(["s1"]);
    for (let i = 0; i < MAX_SESSIONS + 5; i++) raw = withSeen(raw, `n${i}`, ["a"]);
    expect(parseSeen(raw).length).toBe(MAX_SESSIONS);
    const many = Array.from({ length: MAX_SEEN + 3 }, (_, i) => `h${i}`);
    expect(parseSeen(withSeen(null, "s", many))[0].h[0]).toBe("h3");
    for (const bad of [null, "", "{", "3", '[{"s":1}]', '[{"s":"a","h":[1]}]']) expect(parseSeen(bad), String(bad)).toEqual([]);
  });

  describe("in the store", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("ticks and unticks, and a refused storage keeps the ticks for the run", async () => {
      const kept = new Map<string, string>();
      vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
      vi.resetModules();
      const m = await import("./lib/diff-seen");
      m.markSeen("s1", "a", true);
      m.markSeen("s1", "b", true);
      m.markSeen("s1", "a", false);
      expect([...m.seenOf("s1")]).toEqual(["b"]);
      expect(parseSeen(kept.get(SEEN_STORE)!)).toEqual([{ s: "s1", h: ["b"] }]);
      vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } });
      m.markSeen("s1", "c", true);
      expect([...m.seenOf("s1")]).toEqual(["b", "c"]);
    });
  });
});

describe("moving on the page", () => {
  const ids = ["a", "b", "c"];
  it("J and K go one file on and stop at the ends", () => {
    expect(stepFile(ids, "a", 1)).toBe("b");
    expect(stepFile(ids, "c", 1)).toBe("c");
    expect(stepFile(ids, "a", -1)).toBe("a");
    expect(stepFile(ids, null, 1)).toBe("a");
    expect(stepFile(ids, "gone", -1)).toBe("c");
    expect(stepFile([], null, 1)).toBeNull();
  });

  const key = (k: string, o: Partial<KeyboardEvent> = {}, field = false) =>
    stepKey({ key: k, metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, target: { closest: () => (field ? {} : null) } as unknown as Element, ...o });
  it("not with a modifier, not while typing", () => {
    expect([key("j"), key("J"), key("k")]).toEqual([1, 1, -1]);
    expect([key("x"), key("j", { metaKey: true }), key("k", { ctrlKey: true }), key("j", { defaultPrevented: true }), key("j", {}, true)]).toEqual([null, null, null, null, null]);
  });

  it("the file at the top is the current one while scrolling", () => {
    const tops = [{ id: "a", top: -900 }, { id: "b", top: 30 }, { id: "c", top: 400 }];
    expect(fileAtTop(tops)).toBe("b");
    expect(fileAtTop([{ id: "a", top: 200 }])).toBe("a");
    expect(fileAtTop([])).toBeNull();
  });

  it("a file not drawn yet keeps about its room; a large one is a line that asks", () => {
    expect(guessHeight(0)).toBeGreaterThan(0);
    expect(guessHeight(LARGE_DIFF)).toBeGreaterThan(guessHeight(100));
    expect(guessHeight(10 ** 6)).toBeLessThan(guessHeight(0));
  });

  it("the file on screen is read first, then its neighbours, and only what moved on", () => {
    const files = ["a", "b", "c", "d"].map((id) => ({ id, key: `${id}1` }));
    const have = new Map<string, string>();
    const order: string[] = [];
    for (let f = nextRead(files, have, "c"); f; f = nextRead(files, have, "c")) {
      order.push(f.id);
      have.set(f.id, f.key);
    }
    expect(order).toEqual(["c", "d", "b", "a"]);
    expect(nextRead([files[0], { id: "b", key: "b2" }, files[2]], have, "c")?.key).toBe("b2");
    expect(nextRead(files, new Map(), null)?.id).toBe("a");
    expect(nextRead([], have, null)).toBeNull();
  });

  it("a file that didn't change stays the same object over reads of the list", () => {
    const row = (id: string, key: string) => ({ id, key, load: () => key });
    const was = [row("a", "1"), row("b", "1")];
    expect(sameFiles(was, [row("a", "1"), row("b", "1")])).toBe(was);
    const next = sameFiles(was, [row("a", "1"), row("b", "2")]);
    expect(next[0]).toBe(was[0]);
    expect(next[1].key).toBe("2");
    expect(sameFiles(was, [row("b", "1")])).toEqual([was[1]]);
  });

  it("the session's file is a new version only when a turn changes it", () => {
    const turn = (post: string, files: string[], extra?: object[]) => ({ role: "assistant", text: "", turn: { post, workdir: "/p", files: files.map((path) => ({ path, status: "M", added: 1, removed: 1 })), ...(extra ? { extra } : {}) } });
    const of = (...messages: object[]) => fileStamps({ workdir: "/p", messages } as unknown as Session);
    const first = turn("c1", ["a", "b"]);
    expect([...of(first)]).toEqual([["\0a", "c1"], ["\0b", "c1"]]);
    const more = of(first, turn("c2", ["b"], [{ workdir: "/x", post: "x2", files: [{ path: "a", status: "M", added: 1, removed: 0 }] }]));
    expect([...more]).toEqual([["\0a", "c1"], ["\0b", "c2"], ["/x\0a", "x2"]]);
    // an undone turn's version is none, a later one with the same counts another
    const undone = { ...first, turn: { ...first.turn, reverted: true } };
    expect([...of(undone, turn("c3", ["a"]))]).toEqual([["\0a", "c3"]]);
  });

  it("a binary file has no lines to show", () => {
    expect(hasLines(parseDiff("diff --git a/l.png b/l.png\nBinary files a/l.png and b/l.png differ\n"))).toBe(false);
    expect(hasLines(parseDiff(whole))).toBe(true);
  });
});

describe("the pull request's one line", () => {
  const pr = (o: Partial<PrDetail> = {}) => ({ number: 1, state: "OPEN", draft: false, base: "main", mergeable: "MERGEABLE", merge_state: "CLEAN", review_decision: null, ...o }) as unknown as PrDetail;
  const run = (bucket: string) => ({ bucket, name: bucket, workflow: "ci" }) as unknown as CheckRun;
  it("says what stands in the way first", () => {
    expect(prSummary(pr(), [run("fail"), run("fail"), run("pending")])).toEqual({ key: "ws.pr.sum.fail", vars: { n: 2 }, tone: "bad" });
    expect(prSummary(pr(), [run("fail")]).key).toBe("ws.pr.sum.failOne");
    expect(prSummary(pr({ merge_state: "DIRTY" } as Partial<PrDetail>), [run("pending")])).toMatchObject({ key: "ws.pr.sum.conflicts", tone: "bad", vars: { base: "main" } });
    expect(prSummary(pr({ review_decision: "CHANGES_REQUESTED" } as Partial<PrDetail>), [run("pass")]).key).toBe("ws.pr.sum.changes");
    // checks that passed don't hide what it still waits for
    expect(prSummary(pr({ review_decision: "REVIEW_REQUIRED", merge_state: "BLOCKED" } as Partial<PrDetail>), [run("pass")])).toEqual({ key: "ws.pr.sum.review", tone: "warn" });
    expect(prSummary(pr({ merge_state: "BEHIND" } as Partial<PrDetail>), [run("pass")])).toMatchObject({ key: "ws.pr.sum.behind", vars: { base: "main" } });
    expect(prSummary(pr({ merge_state: "BLOCKED" } as Partial<PrDetail>), [run("pass")]).key).toBe("ws.pr.sum.blocked");
    expect(prSummary(pr(), [run("pass"), run("pending")])).toMatchObject({ key: "ws.pr.sum.pendingOne", busy: true });
    expect(prSummary(pr(), [run("pass")])).toEqual({ key: "ws.pr.sum.pass", tone: "ok" });
    expect(prSummary(pr({ draft: true }), [run("pass")]).key).toBe("ws.pr.state.draft");
    expect(prSummary(pr({ state: "MERGED" } as Partial<PrDetail>), [run("fail")]).key).toBe("ws.pr.state.merged");
    expect(prSummary(pr(), []).key).toBe("ws.pr.state.open");
    expect(groupChecks([]).fail).toEqual([]);
  });
});

describe("the Changes panel and the page in the app", () => {
  it("the files come before the check and Source Control, the pull request before the commit box", () => {
    const at = (s: string) => panelsSrc.indexOf(s);
    expect(at("<ScopeList")).toBeGreaterThan(0);
    expect(at("<ScopeList")).toBeLessThan(at("<CheckRow"));
    expect(at("<CheckRow")).toBeLessThan(at("<SourceControl session"));
    expect(scmSrc.indexOf("<PrSection")).toBeLessThan(scmSrc.indexOf("<textarea"));
  });

  it("a pull request starts folded, and its polling doesn't wait for it to be opened", () => {
    expect(prSrc).toContain("const unfolded = openOf === sid;");
    expect(prSrc.indexOf("shouldPoll({")).toBeLessThan(prSrc.indexOf("aria-expanded={unfolded}"));
  });

  it("the page only reads, and asks for whole files", () => {
    expect(pageSrc).not.toMatch(/api\.|hunkActions/);
    expect(pageSrc).toMatch(/\bf\s*\.load\(true\)/);
  });

  it("opening a view or a session leaves the page, and back brings it again", () => {
    const setView = appSrc.slice(appSrc.indexOf("const setView = useCallback"), appSrc.indexOf("renviel-view\", v"));
    expect(setView).toContain("setDiffsOf(null)");
    const close = appSrc.slice(appSrc.indexOf("const closePages = useCallback"), appSrc.indexOf("closePagesRef.current = closePages"));
    expect(close).toContain("setDiffsOf(null)");
    expect(appSrc).toContain('p.page?.kind === "diffs"');
    // Settings lies over it: the page stays as it was, its keys are quiet
    expect(appSrc).toMatch(/const diffsMounted = [^;]*diffsOf === active\.id;/);
    expect(appSrc.match(/const diffsMounted = [^;]*;/)![0]).not.toContain("showSettings");
    expect(pageSrc).toContain("if (covered) return;");
    expect(pageSrc).toContain("inert={covered}");
    // the composer isn't on screen there: text for it brings the chat back
    expect(appSrc).not.toMatch(/if \(viewRef\.current === "editor"\) \{/);
  });
});
