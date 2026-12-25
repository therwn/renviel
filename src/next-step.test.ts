import { describe, expect, it } from "vitest";
import type { GitInfo } from "./api";
import { canPr, gitSteps, prBehind, toPush } from "./lib/next-step";

// The one button at the foot of the Changes panel: which step a repository
// waits for, and what sits behind its arrow.

const at = (over: Partial<GitInfo> = {}): GitInfo =>
  ({ repo: true, branch: "feat/x", upstream: "origin/feat/x", ahead: 0, behind: 0, unpushed: null, over_base: 2, files: [], files_total: 0, base: "main", web: "https://github.com/a/b", host: "github", gh: true, ...over }) as GitInfo;
const open = { state: "OPEN", head_oid: "aaaaaaaaaaaaaaaa" };
const merged = { state: "MERGED", head_oid: "aaaaaaaaaaaaaaaa" };

describe("the next step", () => {
  it("goes commit, push, pull request, one at a time", () => {
    expect(gitSteps(at({ files_total: 2, ahead: 1 }), null)).toEqual({ main: "commit", others: ["push"] });
    expect(gitSteps(at({ ahead: 1 }), null)).toEqual({ main: "push", others: ["pr"] });
    expect(gitSteps(at(), null)).toEqual({ main: "pr", others: [] });
    expect(gitSteps(at(), open)).toEqual({ main: null, others: [] });
  });

  it("never offers a pull request over uncommitted work, or before it is known whether one is open", () => {
    expect(gitSteps(at({ files_total: 1 }), null).others).not.toContain("pr");
    expect(gitSteps(at(), undefined)).toEqual({ main: null, others: [] });
    expect(gitSteps(at({ ahead: 1 }), undefined)).toEqual({ main: "push", others: [] });
  });

  it("leaves another pull request possible after a merge, without pressing it on anyone", () => {
    expect(gitSteps(at(), merged)).toEqual({ main: null, others: ["pr"] });
    expect(gitSteps(at({ files_total: 1 }), merged)).toEqual({ main: "commit", others: [] });
    expect(gitSteps(at({ ahead: 1 }), merged)).toEqual({ main: "push", others: ["pr"] });
  });

  it("knows a pull request read before the push from one read after it", () => {
    expect(prBehind(at({ head: "bbbbbbb" }), open)).toBe(true);
    expect(prBehind(at({ head: "aaaaaaa" }), open)).toBe(false);
    // not pushed yet, somebody else's newer commits, a contributor's request, no commit known
    expect(prBehind(at({ head: "bbbbbbb", ahead: 1 }), open)).toBe(false);
    expect(prBehind(at({ head: "bbbbbbb", behind: 1 }), open)).toBe(false);
    expect(prBehind(at({ head: "bbbbbbb", review: true }), open)).toBe(false);
    expect(prBehind(at({ head: undefined }), open)).toBe(false);
  });

  it("doesn't bring back a branch the remote deleted after its merge", () => {
    const gone = { ahead: 0, unpushed: 3 };
    expect(gitSteps(at(gone), merged)).toEqual({ main: null, others: ["pr"] });
    expect(gitSteps(at(gone), undefined).main).toBeNull();
    // no pull request at all: an upstream that was never pushed
    expect(gitSteps(at(gone), null).main).toBe("push");
  });

  it("counts a branch without an upstream by the commits no remote has", () => {
    expect(toPush(at({ upstream: null, ahead: 0, unpushed: 3 }))).toBe(3);
    expect(toPush(at({ upstream: null, unpushed: null }))).toBe(0);
    // with one, git's own count
    expect(toPush(at({ ahead: 1 }))).toBe(1);
    // a detached HEAD has no branch to push
    expect(toPush(at({ branch: null, unpushed: 2 }))).toBe(0);
  });

  it("opens no pull request from the base branch, without a remote page, or with nothing in it", () => {
    expect(canPr(at())).toBe(true);
    expect(canPr(at({ branch: "main" }))).toBe(false);
    expect(canPr(at({ over_base: 0 }))).toBe(false);
    // the base couldn't be read: git decides, not a guess
    expect(canPr(at({ over_base: null }))).toBe(true);
    expect(canPr(at({ web: null, gh: false }))).toBe(false);
    // gh installed is no remote; one whose address can't be read is
    expect(canPr(at({ web: null, upstream: null, unpushed: null }))).toBe(false);
    expect(canPr(at({ web: null }))).toBe(true);
  });

  it("doesn't take a contributor's commits for the person's own", () => {
    const fork = { upstream: null, unpushed: 2, review: true, head: "aaaaaaaa" };
    // checked out as it is: nothing to push, the request's own next step shows
    expect(toPush(at(fork), open)).toBe(0);
    expect(gitSteps(at(fork), open)).toEqual({ main: null, others: [] });
    // whose they are isn't known before the request is
    expect(gitSteps(at(fork), undefined)).toEqual({ main: null, others: [] });
    // work on top goes to origin, not to the request: possible, not next
    expect(gitSteps(at({ ...fork, head: "bbbbbbbb" }), open)).toEqual({ main: null, others: ["push"] });
    // the person's own branch, ahead of its request
    expect(gitSteps(at({ unpushed: 1, head: "bbbbbbbb" }), open).main).toBe("push");
  });
});
