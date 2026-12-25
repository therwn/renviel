import { describe, expect, it } from "vitest";
import { hunkNumbers, hunkOf, parseDiff, splitRows } from "./lib/diff";
import stageSrc from "./components/StageGroups.tsx?raw";
import chatExtrasSrc from "./components/ChatExtras.tsx?raw";
import panelsSrc from "./components/SessionPanels.tsx?raw";
import sourceSrc from "./components/SourceControl.tsx?raw";
import apiSrc from "./api.ts?raw";
import scopeSrc from "./components/ReviewScope.tsx?raw";
import { t as tl } from "./i18n";
import { bumpGitWrites, gitRefusal, gitWrites, hunkActionsFor, isIntentToAdd, listedAs, pathParts } from "./lib/git-stage";

const DIFF = [
  "diff --git a/x.ts b/x.ts",
  "index 1..2 100644",
  "--- a/x.ts",
  "+++ b/x.ts",
  "@@ -1,3 +1,3 @@",
  " a",
  "-b",
  "+B",
  "@@ -10,2 +10,3 @@ function f() {",
  " x",
  "+y",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("hunks of a diff (git_stage.rs counts them the same way)", () => {
  const lines = parseDiff(DIFF);

  it("numbers each line by the hunk it is in", () => {
    expect(lines.map((_, i) => hunkOf(lines, i))).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(hunkOf([], 0)).toBe(-1);
  });

  it("finds a header's number in both views", () => {
    const n = hunkNumbers(lines);
    expect([...n.values()]).toEqual([0, 1]);
    const heads = splitRows(lines).flatMap((r) => (r.full?.kind === "hunk" ? [r.full] : []));
    expect(heads.map((h) => n.get(h))).toEqual([0, 1]);
  });

  it("a diff without hunks has none", () => {
    expect(hunkNumbers(parseDiff("diff --git a/x b/x\nBinary files a/x and b/x differ\n")).size).toBe(0);
  });
});

describe("Source Control's hunk buttons", () => {
  it("only Source Control's groups put buttons on a diff's hunks", () => {
    expect(stageSrc).toContain("hunkActions=");
    // a file row only hands on what it was given
    expect(chatExtrasSrc.match(/hunkActions=\{[^}]*\}?/g)?.every((m) => m.startsWith("hunkActions={hunkActions"))).toBe(true);
    for (const s of [panelsSrc, sourceSrc]) {
      expect(s).not.toMatch(/hunkActions=\{/);
    }
  });

  it("the webview never sends a patch: a hunk is named by number and fingerprint", () => {
    const api = apiSrc;
    const at = api.indexOf("gitApplyHunk:");
    const call = api.slice(at, api.indexOf("\n", api.indexOf("invoke<", at)));
    expect(call).toContain("hunk, fingerprint");
    expect(call).not.toMatch(/patch/i);
  });

  it("Discard and Revert hunk ask before they throw work away", () => {
    const s = stageSrc;
    const discard = s.slice(s.indexOf("const discard = async"), s.indexOf("const onHunk"));
    expect(discard).toContain("confirmDialog(");
    const hunk = s.slice(s.indexOf("const onHunk"), s.indexOf("return (", s.indexOf("const onHunk")));
    expect(hunk).toMatch(/action === "revert" && !\(await confirmDialog\(/);
  });
});

describe("a file only marked to be added (add -N)", () => {
  const ita = { path: "n.txt", status: "A" };
  const edited = { path: "a.txt", status: "M" };

  it("has no Revert hunk in Changes; its Discard says the file is deleted", () => {
    expect(isIntentToAdd(ita)).toBe(true);
    expect(isIntentToAdd(edited)).toBe(false);
    expect(hunkActionsFor(ita, false)).toEqual(["stage"]);
    expect(hunkActionsFor(edited, false)).toEqual(["stage", "revert"]);
    expect(hunkActionsFor(ita, true)).toEqual(["unstage"]);
    const discard = stageSrc.slice(stageSrc.indexOf("const discard = async"), stageSrc.indexOf("const onHunk"));
    expect(discard).toContain("gs.discard.bodyMarked");
  });

  it("a moved file marked at its new path (status .R) is a new file too", () => {
    const moved = { path: "b.txt", status: "R", from: "a.txt" };
    expect(isIntentToAdd(moved)).toBe(true);
    expect(hunkActionsFor(moved, false)).toEqual(["stage"]);
    // a staged rename keeps Unstage hunk only, as any staged file
    expect(hunkActionsFor(moved, true)).toEqual(["unstage"]);
    const discard = stageSrc.slice(stageSrc.indexOf("const discard = async"), stageSrc.indexOf("const onHunk"));
    expect(discard).toContain("gs.discard.bodyMoved");
    expect(discard.indexOf("gs.discard.bodyMoved")).toBeLessThan(discard.indexOf("gs.discard.body\""));
  });
});

describe("the git scopes follow Source Control's writes", () => {
  it("a write moves the session's counter, not another session's", () => {
    const a = gitWrites("s-a");
    const b = gitWrites("s-b");
    bumpGitWrites("s-a");
    expect(gitWrites("s-a")).toBe(a + 1);
    expect(gitWrites("s-b")).toBe(b);
  });

  it("every write path bumps it and the scope list reads again on it, on focus and when shown", () => {
    expect(stageSrc).toContain("bumpGitWrites(sessionId)");
    expect(sourceSrc).toContain("bumpGitWrites(sid)");
    expect(scopeSrc).toContain("useGitWrites(session.id)");
    expect(scopeSrc).toContain('addEventListener("focus"');
    const files = scopeSrc.slice(scopeSrc.indexOf("api.gitScopeFiles("));
    const deps = files.slice(files.indexOf("}, ["), files.indexOf("]);"));
    for (const d of ["writes", "focusTick", "visible", "session.updated_at"]) expect(deps).toContain(d);
    expect(panelsSrc).toContain("useScopeView(session, choice, visible)");
  });
});

describe("a file in a new folder", () => {
  it("is a new file of its own, though status names only the folder", () => {
    const list = [
      { path: "new/", status: "?" },
      { path: "a.ts", status: "M" },
    ];
    expect(listedAs(list, "new/sub/b.ts")).toEqual({ path: "new/sub/b.ts", status: "?" });
    expect(listedAs(list, "a.ts")).toBe(list[1]);
    expect(listedAs(list, "newer/c.ts")).toBeUndefined();
  });
});

describe("what git says about a path", () => {
  it("a folder's last slash is part of its name", () => {
    expect(pathParts("src/new/")).toEqual({ name: "new/", dir: "src" });
    expect(pathParts("new/")).toEqual({ name: "new/", dir: "" });
    expect(pathParts("src/a.ts")).toEqual({ name: "a.ts", dir: "src" });
    expect(pathParts("a.ts")).toEqual({ name: "a.ts", dir: "" });
  });

  it("the backend's refusals are said in words", () => {
    const en = ((k: Parameters<typeof tl>[1], v?: Record<string, string | number>) => tl("en", k, v)) as Parameters<typeof gitRefusal>[1];
    expect(gitRefusal("git:conflict:src/a b.ts", en)).toContain("src/a b.ts has a merge conflict");
    expect(gitRefusal(new Error("git:branch-moved:feat/b"), en)).toContain("feat/b");
    expect(gitRefusal("git:branch-moved:", en)).toBe("The branch changed, so nothing was done. Check it and try again.");
    expect(gitRefusal("git:own-repo:lib/", en)).toContain("repository of its own");
    expect(gitRefusal("git:linked:shared/a.txt", en)).toContain("shared/a.txt is in a linked folder");
    expect(gitRefusal("git:in-use:app.log", en)).toContain("another program may have it open");
    expect(gitRefusal("git:in-the-way:x", en)).toContain("where x was");
    expect(gitRefusal("fatal: something", en)).toBeNull();
  });

  it("a file in conflict has no Discard", () => {
    expect(stageSrc.match(/file\.status !== "U"/g)).toHaveLength(2);
  });
});
