import { describe, expect, it } from "vitest";
import type { FolderTurn, TurnMeta, UndoPreview } from "./api";
import { dict, t as translate } from "./i18n";
import rust from "../src-tauri/src/multi_folder.rs?raw";
import {
  absPath,
  crumbsFor,
  extraRoots,
  folderLabels,
  hasExtraFiles,
  MAX_TRACKED_FOLDERS,
  reasonKey,
  turnAllFiles,
  turnCanUndo,
  turnFileCount,
  turnParts,
  undoMessage,
  undoNotes,
  untrackedFolders,
} from "./lib/folders";
import { sessionFiles, sessionTurns, undoableTurn } from "./lib/session-history";
import { PROVIDER_CAPS } from "./providers";

// A session's extra folders (multi_folder.rs): how the footer, the Changes
// and History panels and the Undo confirmation read the turns' per-folder
// records — pure rules, no DOM.

const file = (path: string, status = "M", added = 1, removed = 0) => ({ path, status, added, removed });
const folder = (workdir: string, files: ReturnType<typeof file>[], over: Partial<FolderTurn> = {}): FolderTurn => ({
  workdir,
  pre: "p",
  post: "q",
  files,
  ...over,
});
const meta = (over: Partial<TurnMeta> = {}): TurnMeta => ({ duration_ms: 1, steps: 1, pre: "a", post: "b", ...over });
const msg = (role: string, kind: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ role, kind, text, ts: 1, ...extra }) as never;
const session = (messages: never[], over: Record<string, unknown> = {}) =>
  ({ id: "s", title: "t", workdir: "/w/app", profile_id: "p", messages, ...over }) as never;
const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("en", key, vars);
const tr = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate("tr", key, vars);

describe("a turn's parts", () => {
  const two = meta({
    files: [file("src/main.ts")],
    extra: [
      folder("/w/api", [file("routes/user.ts"), file("db.ts", "A", 5)], { files_total: 40 }),
      folder("/w/lib", [file("index.ts")]),
    ],
  });

  it("lists the session's own folder first, then each extra folder, with every count", () => {
    expect(turnParts(two).map((p) => [p.folder, p.files.length, p.total, p.reverted])).toEqual([
      [null, 1, 1, false],
      ["/w/api", 2, 40, false],
      ["/w/lib", 1, 1, false],
    ]);
    expect(turnAllFiles(two).map((f) => f.path)).toEqual(["src/main.ts", "routes/user.ts", "db.ts", "index.ts"]);
    // big turns keep only the first rows: the count covers every folder's total
    expect(turnFileCount(two)).toBe(1 + 40 + 1);
    expect(hasExtraFiles(two)).toBe(true);
  });

  it("a turn of one folder reads exactly as before", () => {
    const one = meta({ files: [file("a.ts"), file("b.ts")], files_total: 0 });
    expect(turnParts(one)).toEqual([{ folder: null, files: one.files, total: 2, reverted: false }]);
    expect(turnFileCount(one)).toBe(2);
    expect(hasExtraFiles(one)).toBe(false);
    expect(turnFileCount(meta({ files: [file("a.ts")], files_total: 450 }))).toBe(450);
    expect(turnParts(meta())).toEqual([]);
  });

  it("a turn that changed only an extra folder still has files, and a skipped folder has none", () => {
    const only = meta({
      pre: null,
      post: null,
      extra: [folder("/w/api", [file("a.ts")]), { workdir: "/w/big", skipped: "too-large" }],
    });
    expect(turnParts(only).map((p) => p.folder)).toEqual(["/w/api"]);
    expect(turnFileCount(only)).toBe(1);
    expect(untrackedFolders(only).map((e) => [e.workdir, e.skipped])).toEqual([["/w/big", "too-large"]]);
    expect(untrackedFolders(two)).toEqual([]);
  });

  it("each folder's undo state is its own; the whole turn's wins", () => {
    const part = meta({ ...two, extra: [folder("/w/api", [file("a.ts")], { reverted: true }), folder("/w/lib", [file("b.ts")])] });
    expect(turnParts(part).map((p) => p.reverted)).toEqual([false, true, false]);
    expect(turnParts(meta({ ...part, reverted: true })).map((p) => p.reverted)).toEqual([true, true, true]);
  });

  it("can be undone while anything is left to put back", () => {
    expect(turnCanUndo(two)).toBe(true);
    expect(turnCanUndo(meta({ files: [file("a.ts")] }))).toBe(true);
    expect(turnCanUndo(meta({ files: [file("a.ts")], reverted: true }))).toBe(false);
    expect(turnCanUndo(meta())).toBe(false);
    // no checkpoint for the session's folder, the extra folder has one
    expect(turnCanUndo(meta({ pre: null, post: null, extra: [folder("/w/api", [file("a.ts")])] }))).toBe(true);
    // an undone folder, a folder that wasn't tracked and one without files are nothing to undo
    expect(turnCanUndo(meta({ extra: [folder("/w/api", [file("a.ts")], { reverted: true })] }))).toBe(false);
    expect(turnCanUndo(meta({ extra: [{ workdir: "/w/big", skipped: "too-large" }] }))).toBe(false);
    expect(turnCanUndo(meta({ extra: [folder("/w/api", [])] }))).toBe(false);
    // …but one folder done and another left is still undoable (a second Undo finishes the rest)
    expect(turnCanUndo(meta({ files: [file("m.ts")], extra: [folder("/w/api", [file("a.ts")], { reverted: true })] }))).toBe(true);
  });
});

describe("the Changes and History panels", () => {
  it("lists the session's own files, then each extra folder's, summed per folder", () => {
    const s = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", {
        turn: meta({
          files: [file("src/x.ts", "M", 2, 1)],
          workdir: "/w/app",
          extra: [folder("/w/api", [file("x.ts", "A", 10), file("old.ts", "M", 1, 1)]), folder("/w/lib", [file("x.ts", "M", 3, 0)])],
        }),
      }),
      msg("user", "text", "b"),
      msg("agent", "text", "2", {
        turn: meta({ files: [file("src/x.ts", "M", 4, 4)], workdir: "/w/app", extra: [folder("/w/api", [file("x.ts", "M", 5, 2)])] }),
      }),
    ]);
    expect(sessionFiles(s)).toEqual([
      { path: "src/x.ts", status: "M", added: 6, removed: 5, turns: 2 },
      { path: "old.ts", status: "M", added: 1, removed: 1, turns: 1, folder: "/w/api" },
      { path: "x.ts", status: "A", added: 15, removed: 2, turns: 2, folder: "/w/api" },
      { path: "x.ts", status: "M", added: 3, removed: 0, turns: 1, folder: "/w/lib" },
    ]);
  });

  it("an undone folder, an undone turn and a skipped folder drop out; the same path in two folders stays two files", () => {
    const s = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", {
        turn: meta({ files: [file("a.ts")], extra: [folder("/w/api", [file("a.ts")]), folder("/w/lib", [file("a.ts")], { reverted: true })] }),
      }),
      msg("user", "text", "b"),
      msg("agent", "text", "2", {
        turn: meta({ files: [file("gone.ts")], reverted: true, extra: [folder("/w/api", [file("gone.ts")], { reverted: true })] }),
      }),
      msg("user", "text", "c"),
      msg("agent", "text", "3", { turn: meta({ pre: null, post: null, extra: [{ workdir: "/w/big", skipped: "too-large" }] }) }),
    ]);
    expect(sessionFiles(s).map((f) => [f.folder ?? null, f.path])).toEqual([
      [null, "a.ts"],
      ["/w/api", "a.ts"],
    ]);
  });

  it("another session folder hides the old turns' own files but not their extra folders'", () => {
    const s = session(
      [msg("agent", "text", "1", { turn: meta({ workdir: "/elsewhere", files: [file("far.ts")], extra: [folder("/w/api", [file("a.ts")])] }) })],
      { workdir: "/w/app" },
    );
    expect(sessionFiles(s).map((f) => [f.folder ?? null, f.path])).toEqual([["/w/api", "a.ts"]]);
  });

  it("a file added then deleted in an extra folder is gone, like the session's own", () => {
    const s = session([
      msg("agent", "text", "1", { turn: meta({ extra: [folder("/w/api", [file("tmp.ts", "A", 3)])] }) }),
      msg("agent", "text", "2", { turn: meta({ extra: [folder("/w/api", [file("tmp.ts", "D", 0, 3)])] }) }),
    ]);
    expect(sessionFiles(s)).toEqual([]);
  });

  it("History offers Undo on the newest turn, even when only an extra folder changed", () => {
    const s = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", { turn: meta({ pre: null, post: null, extra: [folder("/w/api", [file("a.ts")])] }) }),
    ]);
    expect(undoableTurn(sessionTurns(s))?.meta).toBe(1);
    const done = session([
      msg("user", "text", "a"),
      msg("agent", "text", "1", { turn: meta({ pre: null, post: null, reverted: true, extra: [folder("/w/api", [file("a.ts")], { reverted: true })] }) }),
    ]);
    expect(undoableTurn(sessionTurns(done))).toBeNull();
  });
});

describe("folder names", () => {
  it("are the last segment, with the parent only where two would read the same", () => {
    expect([...folderLabels(["/w/app", "/w/api", "/w/lib"])]).toEqual([
      ["/w/app", "app"],
      ["/w/api", "api"],
      ["/w/lib", "lib"],
    ]);
    const same = folderLabels(["/a/web/api", "/b/web/api", "/b/other/api", "/c/lib"]);
    expect(same.get("/c/lib")).toBe("lib");
    expect(same.get("/a/web/api")).toBe("a/web/api");
    expect(same.get("/b/web/api")).toBe("b/web/api");
    expect(same.get("/b/other/api")).toBe("other/api");
    // Windows paths and a repeated folder
    expect(folderLabels(["C:\\code\\api", "C:\\code\\api", "D:\\code\\api"]).get("D:\\code\\api")).toBe("D:/code/api");
  });

  it("a changed file's absolute path comes from its folder", () => {
    expect(absPath(null, "/w/app", "src/a.ts")).toBe("/w/app/src/a.ts");
    expect(absPath("/w/api", "/w/app", "a.ts")).toBe("/w/api/a.ts");
    expect(absPath(null, undefined, "a.ts")).toBeUndefined();
    expect(absPath("/w/api", undefined, "a.ts")).toBe("/w/api/a.ts");
  });
});

describe("the Undo confirmation", () => {
  const prev: UndoPreview = {
    workdir: "/w/app",
    files: [file("src/main.ts")],
    total: 1,
    changed_since: ["src/main.ts"],
    extra: [
      { workdir: "/w/api", files: [file("a.ts")], total: 3, changed_since: ["a.ts", "b.ts"] },
      { workdir: "/w/lib", files: [file("i.ts")], total: 1, changed_since: [] },
    ],
  };

  it("lists every folder with how many files go back, and the later edits by folder", () => {
    const m = undoMessage(en, prev);
    expect(m).toContain("5 file(s) in 3 folder(s) go back to how they were before this turn:");
    expect(m).toContain("- app: 1 file(s)\n- api: 3 file(s)\n- lib: 1 file(s)");
    expect(m).toContain("Edited again since then in app: src/main.ts.");
    expect(m).toContain("Edited again since then in api: a.ts, b.ts.");
    expect(m).not.toContain("in lib:");
    expect(m).toContain("The agent is told on your next message.");
    const turkish = undoMessage(tr, prev);
    expect(turkish).toContain("3 klasördeki 5 dosya");
    expect(turkish).toContain("- api: 3 dosya");
    expect(turkish).toContain("api klasöründe sonradan tekrar düzenlenenler: a.ts, b.ts.");
  });

  it("names only the folders that have something to put back", () => {
    const onlyExtra = undoMessage(en, { files: [], total: 0, changed_since: [], extra: [prev.extra![0]] });
    expect(onlyExtra).toContain("3 file(s) in 1 folder(s)");
    expect(onlyExtra).toContain("- api: 3 file(s)");
    expect(onlyExtra).not.toContain("Session folder");
    // the session's folder named by its own words when the backend didn't say which it is
    expect(undoMessage(en, { ...prev, workdir: undefined })).toContain("- Session folder: 1 file(s)");
  });
});

describe("the Undo confirmation's notes", () => {
  const base = { files: [file("src/a.ts"), file("new.ts", "A"), file("data/big.db", "A")], total: 3, changed_since: [] };

  it("is empty when the turn only edited files", () => {
    expect(undoNotes(en, { files: [file("a.ts")], total: 1, changed_since: [] })).toBe("");
  });

  it("lists what is deleted because the turn created it, and what is left alone", () => {
    const m = undoNotes(en, { ...base, kept: ["data/big.db"] });
    expect(m).toContain("Created by this turn and deleted: new.ts.");
    expect(m).not.toContain("deleted: new.ts, data/big.db");
    expect(m).toContain("Left in place, they were there before this turn: data/big.db.");
    expect(undoNotes(tr, { ...base, kept: ["data/big.db"] })).toContain("Yerinde bırakılanlar");
  });

  it("names an extra folder's files by folder and cuts a long list", () => {
    const many = Array.from({ length: 9 }, (_, i) => file(`n${i}.ts`, "A"));
    const m = undoNotes(en, { files: [], total: 0, changed_since: [], extra: [{ workdir: "/w/api", files: many, total: 9, changed_since: [] }] });
    expect(m).toContain("api/n0.ts, api/n1.ts, api/n2.ts, api/n3.ts, api/n4.ts, api/n5.ts, +3.");
  });

  it("says when the check for later edits couldn't be made, in any folder", () => {
    expect(undoNotes(en, { files: [file("a.ts")], total: 1, changed_since: [], changed_since_unknown: true })).toContain(
      "Couldn't check whether these files were edited since the turn",
    );
    const inExtra = { workdir: "/w/api", files: [file("a.ts")], total: 1, changed_since: [], changed_since_unknown: true };
    expect(undoNotes(en, { files: [], total: 0, changed_since: [], extra: [inExtra] })).toContain("Couldn't check");
  });
});

describe("the editor's breadcrumbs", () => {
  it("a file of the session's folder reads as before", () => {
    expect(crumbsFor("/w/app", [], "/w/app/src/auth/pkce.ts")).toEqual(["src", "auth", "pkce.ts"]);
    expect(crumbsFor("C:\\code\\app", [], "C:\\code\\app/src/a.ts")).toEqual(["src", "a.ts"]);
    expect(crumbsFor("/w/app/", [], "/w/app/a.ts")).toEqual(["a.ts"]);
  });

  it("a file of an extra folder is named from that folder, the nearest one", () => {
    expect(crumbsFor("/w/app", ["/w/api", "/w/api/deep"], "/w/api/routes/user.ts")).toEqual(["api", "routes", "user.ts"]);
    expect(crumbsFor("/w/app", ["/w/api", "/w/api/deep"], "/w/api/deep/x.ts")).toEqual(["deep", "x.ts"]);
    expect(crumbsFor("/w/app", ["C:\\code\\api"], "C:\\code\\api\\routes/user.ts")).toEqual(["api", "routes", "user.ts"]);
    // a folder whose name merely starts the same isn't it
    expect(crumbsFor("/w/app", ["/w/ap"], "/w/app2/x.ts")).toEqual(["w", "app2", "x.ts"]);
  });

  it("any other file keeps its whole path, without an empty first crumb", () => {
    expect(crumbsFor("/w/app", [], "/tmp/notes/a.md")).toEqual(["tmp", "notes", "a.md"]);
  });

  it("knows the folders the session lists and the ones its turns recorded", () => {
    const s = session([msg("agent", "text", "1", { turn: meta({ extra: [folder("/w/old", [file("a.ts")]), { workdir: "/w/big", skipped: "too-large" }] }) })], {
      extra_dirs: ["/w/api", "/w/old"],
    });
    expect(extraRoots(s).sort()).toEqual(["/w/api", "/w/big", "/w/old"]);
    expect(extraRoots(session([]))).toEqual([]);
  });
});

describe("words", () => {
  it("every skip reason, and the unknown one, has text in both languages", () => {
    for (const reason of ["too-broad", "too-large", "failed", "contains-workdir", "too-many", "something-new", null, undefined]) {
      const key = reasonKey(reason);
      expect((dict.en as Record<string, string>)[key], `${reason} en`).toBeTruthy();
      expect((dict.tr as Record<string, string>)[key], `${reason} tr`).toBeTruthy();
    }
    expect(en("mf.reason.too-many", { n: 8 })).toBe("only the first 8 extra folders are tracked");
    expect(en("mf.notTracked", { n: 2 })).toBe("2 folders not tracked");
  });

  it("the Rust side's skip reasons and folder cap are the ones the UI knows", () => {
    const reasons = Object.fromEntries([...rust.matchAll(/pub const (\w+): &str = "([^"]+)";/g)].map((m) => [m[1], m[2]]));
    expect(Object.values(reasons).sort()).toEqual(["contains-workdir", "failed", "too-broad", "too-large", "too-many"]);
    // each has its own words, not the fallback's
    for (const reason of Object.values(reasons)) expect(reasonKey(reason)).toBe(`mf.reason.${reason}`);
    expect(Number(/pub const MAX_FOLDERS: usize = (\d+);/.exec(rust)![1])).toBe(MAX_TRACKED_FOLDERS);
  });

  it("the providers whose turns track extra folders are the ones the composer lets add them to", () => {
    // multi_folder.rs `takes_extra_dirs` (a Rust test ties it to every CLI's command line)
    const body = /pub fn takes_extra_dirs[^{]*\{\s*matches!\(p,([^)]*)\)/.exec(rust)![1];
    const tracked = [...body.matchAll(/Provider::(\w+)/g)].map((m) => m[1].toLowerCase()).sort();
    const composer = Object.entries(PROVIDER_CAPS)
      .filter(([, caps]) => caps.addDir)
      .map(([p]) => p)
      .sort();
    expect(tracked).toEqual(composer);
    expect(tracked.length).toBeGreaterThan(3);
  });
});
