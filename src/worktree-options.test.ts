import { afterEach, describe, expect, it } from "vitest";
import startSource from "./components/StartView.tsx?raw";
import { dict, setCurrentLanguage } from "./i18n";
import {
  baseGroups,
  branchSlug,
  choiceBlocked,
  includedToast,
  nameState,
  ownStem,
  personOptions,
  removable,
  sessionOf,
  shortRef,
  sizeText,
  unusedClean,
  worktreeErrorText,
  type Branched,
  type BranchChoices,
  type WorktreeRow,
} from "./lib/worktree-options";
import appSource from "./App.tsx?raw";
import apiSource from "./api.ts?raw";
import sidebarSource from "./components/Sidebar.tsx?raw";
import mockSource from "./dev/mock-worktrees.ts?raw";
import mainRs from "../src-tauri/src/main.rs?raw";

const choices = (over: Partial<BranchChoices> = {}): BranchChoices => ({
  repo: true,
  has_commit: true,
  head: "main",
  head_commit: "1a2b3c4",
  refs: [
    { name: "refs/heads/feature/auth", label: "feature/auth", remote: false, when: 300 },
    { name: "refs/heads/main", label: "main", remote: false, when: 200 },
    { name: "refs/remotes/origin/main", label: "origin/main", remote: true, when: 100 },
  ],
  more: false,
  taken: ["0929-1512", "fix-auth"],
  include_file: false,
  ...over,
});

const row = (over: Partial<WorktreeRow> = {}): WorktreeRow => ({
  path: "/home/me/.renviel/worktrees/demo-1a2b3c4d/fix",
  repo: "/work/demo",
  branch: "renviel/fix",
  state: "clean",
  sessions: [],
  ...over,
});

describe("the branch name a person types", () => {
  it("is slugged the way gitops.rs slugs every branch name", () => {
    // the same cases as gitops::tests::slugs_are_branch_safe
    expect(branchSlug("Fix the auth middleware!")).toBe("fix-the-auth-middleware");
    expect(branchSlug("Çöp kutusu düğmesi")).toBe("cop-kutusu-dugmesi");
    expect(branchSlug("   ")).toBe("");
    expect(branchSlug("x".repeat(80)).length).toBeLessThanOrEqual(40);
    expect(branchSlug("feature/auth")).toBe("feature-auth");
  });

  it("stays under renviel/ and is refused with no letter or digit (worktrees.rs own_stem)", () => {
    expect(ownStem("renviel/my-fix")).toBe("my-fix");
    expect(ownStem("Renviel/Çöp")).toBe("cop");
    expect(ownStem("!!!")).toBe("");
    expect(nameState("", [])).toEqual({ kind: "default" });
    expect(nameState("  Fix Auth ", [])).toEqual({ kind: "ok", branch: "renviel/fix-auth" });
    expect(nameState("Fix Auth", ["fix-auth"])).toEqual({ kind: "taken", branch: "renviel/fix-auth" });
    expect(nameState("?!", [])).toEqual({ kind: "bad" });
  });

  it("goes to the backend as typed, with the base, and asks for the copy", () => {
    expect(personOptions(null, "  ")).toEqual({ base: null, branch: null, include: true });
    expect(personOptions("refs/heads/feature/auth", " Fix ")).toEqual({ base: "refs/heads/feature/auth", branch: "Fix", include: true });
  });
});

describe("the base picker", () => {
  it("lists local branches but the checked-out one, then origin's", () => {
    const g = baseGroups(choices());
    expect(g.local.map((r) => r.label)).toEqual(["feature/auth"]);
    expect(g.remote.map((r) => r.label)).toEqual(["origin/main"]);
    // a detached HEAD: every local branch is a choice
    expect(baseGroups(choices({ head: null })).local).toHaveLength(2);
    expect(baseGroups(null)).toEqual({ local: [], remote: [] });
    // the trigger names the pick like worktrees.rs short_ref
    expect(shortRef("refs/heads/feature/auth")).toBe("feature/auth");
    expect(shortRef("refs/remotes/origin/main")).toBe("origin/main");
  });

  it("blocks Start only for what can't work", () => {
    expect(choiceBlocked(null, "")).toBe(false);
    expect(choiceBlocked(choices(), "")).toBe(false);
    expect(choiceBlocked(choices({ repo: false }), "")).toBe(true);
    expect(choiceBlocked(choices({ has_commit: false }), "")).toBe(true);
    expect(choiceBlocked(choices(), "fix-auth")).toBe(true);
    expect(choiceBlocked(choices(), "???")).toBe(true);
    expect(choiceBlocked(choices(), "new-work")).toBe(false);
  });
});

describe(".worktreeinclude's report", () => {
  afterEach(() => setCurrentLanguage("system"));

  it("rides on the session once and is taken off it", () => {
    const b = { id: "s1", title: "x", included: { copied: [".env"], skipped: [], more: 0 } } as unknown as Branched;
    const s = sessionOf(b);
    expect("included" in s).toBe(false);
    expect(s.id).toBe("s1");
  });

  it("says what was copied and what wasn't, in both languages", () => {
    setCurrentLanguage("en");
    expect(includedToast(null)).toBeNull();
    expect(includedToast({ copied: [".env", ".env.local"], skipped: [], more: 0 })).toEqual({
      tone: "success",
      title: "Copied 2 files from .worktreeinclude",
      detail: ".env, .env.local",
    });
    const some = includedToast({ copied: [".env"], skipped: [{ path: ".env.big", reason: "large" }], more: 0 })!;
    expect(some.title).toBe("Copied 1 of 2 files from .worktreeinclude");
    expect(some.detail).toContain("Not copied: .env.big (over 5 MB)");
    expect(includedToast({ copied: [], skipped: [], more: 0 })).toEqual({ tone: "info", title: "Nothing in .worktreeinclude needed copying" });
    expect(includedToast({ copied: [], skipped: [{ path: "/etc/x", reason: "pattern" }], more: 2 })!.title).toBe("Copied no files from .worktreeinclude");
    setCurrentLanguage("tr");
    const tr = includedToast({ copied: ["a", "b", "c"], skipped: [{ path: "d", reason: "link" }], more: 0 })!;
    expect(tr.title).toBe(".worktreeinclude ile 4 dosyadan 3 tanesi kopyalandı");
    expect(tr.detail).toContain("bir bağlantı");
    expect(tr.title + tr.detail).not.toContain("{");
  });

  it("names the backend's refusals in the UI's words", () => {
    setCurrentLanguage("en");
    expect(worktreeErrorText("worktree:exists:renviel/fix-auth")).toBe("A branch named renviel/fix-auth already exists. Pick another name.");
    expect(worktreeErrorText("worktree:bad-name")).toContain("letter or a digit");
    expect(worktreeErrorText("worktree:bad-base:refs/heads/gone")).toContain("starting point");
    expect(worktreeErrorText("worktree:dirty")).toContain("has changes");
    expect(worktreeErrorText("worktree:in-use")).toContain("session");
    expect(worktreeErrorText("workdir does not exist")).toBe("This folder isn't there any more. Pick another one.");
    expect(worktreeErrorText("fatal: something else")).toBe("fatal: something else");
  });
});

describe("Settings → Data's branch folders", () => {
  it("only offers to remove a clean folder no session uses", () => {
    expect(removable(row())).toBe(true);
    expect(removable(row({ state: "changes" }))).toBe(false);
    expect(removable(row({ state: "unknown" }))).toBe(false);
    expect(removable(row({ sessions: [{ id: "s1", title: "Busy" }] }))).toBe(false);
    const list = [row(), row({ path: "/b", state: "changes" }), row({ path: "/c", sessions: [{ id: "s", title: "t" }] }), row({ path: "/d" })];
    expect(unusedClean(list).map((r) => r.path)).toEqual([row().path, "/d"]);
  });

  it("shows a capped size as at least that much", () => {
    expect(sizeText({ bytes: 340 * 1024 * 1024, capped: false })).toBe("340 MB");
    expect(sizeText({ bytes: 10 * 1024 ** 3, capped: true })).toBe("> 10.0 GB");
  });
});

describe("the doors", () => {
  it("every person's door asks for the copy; the dialog also sends its base and name", () => {
    expect(appSource).toContain("api.createWorktreeSession(profileId, workdir, branch, null, { ...PERSON, ...opts.choice }, fp)");
    expect(appSource).toMatch(/api\.createWorktreeSession\(p\.id, from\.workdir, compareBranchName\(stamp, p\.provider\), group, PERSON, fp\)/);
    // the report never stays on the session in state
    expect(appSource).toContain("s = sessionOf(made);");
    expect(appSource).toContain("made.push(sessionOf(side));");
    // the start view sends its base and name (2026-11-27; the dialog did)
    expect(startSource).toContain("choice: branch ? personOptions(choice.base, choice.branch) : undefined,");
    // (Start is off while a branch option blocks it or a start is under way)
    expect(startSource).toContain("!(worktree && !noProject && choice.blocked)");
    expect(startSource).toContain("disabled={!ready || starting}");
  });

  it("the api, the backend and the browser mock name the same commands", () => {
    for (const cmd of ["git_branch_choices", "list_worktrees", "worktree_disk_size", "remove_worktree", "remove_unused_worktrees"]) {
      expect(apiSource).toContain(`"${cmd}"`);
      expect(mainRs).toContain(`worktrees::${cmd},`);
      expect(mockSource).toContain(`"${cmd}"`);
    }
    expect(apiSource).toMatch(/invoke<Branched>\("create_worktree_session", \{ profileId, workdir, name, compare, options, allow: allow \?\? null \}\)/);
  });

  it("has every string in both languages, without em dashes", () => {
    const en = Object.keys(dict.en).filter((k) => k.startsWith("wto."));
    expect(en.length).toBeGreaterThan(40);
    for (const k of en) {
      const tr = (dict.tr as Record<string, string>)[k];
      expect(tr, k).toBeTruthy();
      expect((dict.en as Record<string, string>)[k], k).not.toContain("—");
      expect(tr, k).not.toContain("—");
    }
  });
});
