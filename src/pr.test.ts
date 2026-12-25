import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ghErrorCode } from "./api";
import type { CheckRun, FailedCheck, PrDetail, PrPanelData, ReviewFeedback } from "./api";
import { t } from "./i18n";
import {
  checkDuration,
  failingChecksPrompt,
  fmtCheckDuration,
  ghErrorText,
  groupChecks,
  keepKnown,
  mergeBadge,
  mergeBlock,
  mergeWarnings,
  panelHint,
  pathInSession,
  POLL_MS,
  prStateBadge,
  prSummary,
  reviewBadge,
  reviewFeedbackPrompt,
  shouldPoll,
  unstable,
} from "./lib/pr";
import { addToDraft, joinDraft, loadDraft, onDraftAppend, saveDraft } from "./lib/drafts";
// the panel's source, as text (Vite's ?raw)
import panelSource from "./components/PrPanel.tsx?raw";

// The pull-request section of Source Control as pure rules: checks, polling,
// merge warnings, and the two prompts that fill the composer.

const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("tr", k, v);

const check = (name: string, bucket: string, over: Partial<CheckRun> = {}): CheckRun => ({
  name,
  workflow: "",
  state: bucket.toUpperCase(),
  bucket,
  link: `https://github.com/o/r/actions/runs/1/job/${name.length}`,
  description: "",
  started_at: null,
  completed_at: null,
  ...over,
});

const pr = (over: Partial<PrDetail> = {}): PrDetail => ({
  number: 12,
  title: "Verify the PKCE challenge",
  url: "https://github.com/o/r/pull/12",
  state: "OPEN",
  draft: false,
  review_decision: null,
  mergeable: "MERGEABLE",
  merge_state: "CLEAN",
  base: "main",
  head: "renviel/x",
  head_oid: "2761962e6aefc7436f2cf947958bead70e60cb87",
  cross_repo: false,
  auto_merge: false,
  ...over,
});

describe("checks", () => {
  it("group as failing, pending, passing and the rest, each by workflow then name", () => {
    const g = groupChecks([
      check("b", "pass", { workflow: "Lint" }),
      check("a", "pass", { workflow: "Lint" }),
      check("z", "fail"),
      check("p", "pending"),
      check("skip", "skipping"),
      check("gone", "cancel"),
      check("c", "pass", { workflow: "Build" }),
    ]);
    expect(g.fail.map((c) => c.name)).toEqual(["z"]);
    expect(g.pending.map((c) => c.name)).toEqual(["p"]);
    expect(g.pass.map((c) => c.name)).toEqual(["c", "a", "b"]);
    // skipped and cancelled share a group
    expect(g.other.map((c) => c.name).sort()).toEqual(["gone", "skip"]);
  });

  it("know how long they ran — a pending one up to now, an unstarted one not at all", () => {
    const t0 = "2026-09-15T01:28:54Z";
    expect(checkDuration(check("a", "pass", { started_at: t0, completed_at: "2026-09-15T01:35:54Z" }))).toBe(7 * 60_000);
    const now = Date.parse(t0) + 90_000;
    expect(checkDuration(check("a", "pending", { started_at: t0 }), now)).toBe(90_000);
    expect(checkDuration(check("a", "pending"), now)).toBeNull();
    // a finished check without an end time (a status context) has no duration
    expect(checkDuration(check("a", "pass", { started_at: t0 }), now)).toBeNull();
    expect(checkDuration(check("a", "pass", { started_at: "nonsense" }))).toBeNull();
    expect(fmtCheckDuration(45_000)).toBe("45s");
    expect(fmtCheckDuration(72_000)).toBe("1m 12s");
    expect(fmtCheckDuration(3_780_000)).toBe("1h 03m");
    expect(fmtCheckDuration(-5)).toBe("0s");
  });
});

describe("the panel reads the pull request again by itself only when that is useful", () => {
  const on = { visible: true, windowVisible: true, pending: 2, loading: false };
  it("while it is on screen and a check is still running", () => {
    expect(shouldPoll(on)).toBe(true);
    expect(shouldPoll({ ...on, visible: false })).toBe(false); // another tab of the dock
    expect(shouldPoll({ ...on, windowVisible: false })).toBe(false); // the window is hidden
    expect(shouldPoll({ ...on, pending: 0 })).toBe(false); // everything finished
    expect(shouldPoll({ ...on, loading: true })).toBe(false); // a read is already running
    expect(POLL_MS).toBe(45_000);
  });

  it("and while checks aren't listed yet, or the last read didn't get everything", () => {
    const idle = { ...on, pending: 0 };
    expect(shouldPoll({ ...idle, settling: true })).toBe(true);
    expect(shouldPoll({ ...idle, unread: true })).toBe(true);
    expect(shouldPoll({ ...idle, unread: true, visible: false })).toBe(false);
  });

  it("a failed read keeps what was known, and says it failed", () => {
    const known: PrPanelData = { status: "ok", message: null, pr: pr(), checks: [check("a", "pending")] };
    const failed: PrPanelData = { status: "error", message: "timed out", pr: null, checks: [] };
    // it turned an open pull request into "Create pull request"
    expect(keepKnown(known, failed)).toEqual({ ...known, message: "timed out" });
    expect(keepKnown(null, failed)).toBe(failed);
    // the branch has none: that is an answer
    const none: PrPanelData = { status: "no-pr", message: null, pr: null, checks: [] };
    expect(keepKnown(known, none)).toBe(none);
    // only the checks couldn't be read: the ones of the same commit stay
    const blind: PrPanelData = { status: "ok", message: "HTTP 502", pr: pr(), checks: [] };
    expect(keepKnown(known, blind).checks).toEqual(known.checks);
    expect(keepKnown(known, { ...blind, pr: pr({ head_oid: "another" }) }).checks).toEqual([]);
    // no checks at all is no failure
    expect(keepKnown(known, { ...blind, message: null }).checks).toEqual([]);
  });
});

describe("what the pull request says about itself", () => {
  it("shows its state, the review decision and what GitHub says about merging", () => {
    expect(prStateBadge(pr()).key).toBe("ws.pr.state.open");
    expect(prStateBadge(pr({ draft: true })).key).toBe("ws.pr.state.draft");
    expect(prStateBadge(pr({ state: "MERGED" })).key).toBe("ws.pr.state.merged");
    expect(prStateBadge(pr({ state: "CLOSED" })).key).toBe("ws.pr.state.closed");
    expect(reviewBadge(pr({ review_decision: "APPROVED" }))?.tone).toBe("ok");
    expect(reviewBadge(pr({ review_decision: "CHANGES_REQUESTED" }))?.tone).toBe("bad");
    expect(reviewBadge(pr({ review_decision: "REVIEW_REQUIRED" }))?.key).toBe("ws.pr.review.required");
    expect(reviewBadge(pr())).toBeNull();
    expect(mergeBadge(pr())?.key).toBe("ws.pr.mergeable.clean");
    expect(mergeBadge(pr({ mergeable: "CONFLICTING", merge_state: "DIRTY" }))?.tone).toBe("bad");
    expect(mergeBadge(pr({ merge_state: "BEHIND" }))?.key).toBe("ws.pr.mergeable.behind");
    expect(mergeBadge(pr({ merge_state: "BLOCKED" }))?.key).toBe("ws.pr.mergeable.blocked");
    expect(mergeBadge(pr({ merge_state: "UNSTABLE" }))?.key).toBe("ws.pr.mergeable.unstable");
    // GitHub hasn't worked it out yet / not open: nothing to claim
    expect(mergeBadge(pr({ mergeable: "UNKNOWN", merge_state: "UNKNOWN" }))).toBeNull();
    expect(mergeBadge(pr({ state: "MERGED" }))).toBeNull();
  });

  it("doesn't call a cancelled or unread check fine", () => {
    const shaky = pr({ merge_state: "UNSTABLE" });
    expect(prSummary(shaky, [check("a", "pass"), check("b", "cancel")])).toEqual({ key: "ws.pr.sum.unstable", tone: "warn" });
    expect(prSummary(shaky, []).key).toBe("ws.pr.sum.unstable");
    // it finished between GitHub's word and the checks' list
    expect(unstable(shaky, [check("a", "pass")])).toBe(false);
    expect(prSummary(shaky, [check("a", "pass")]).key).toBe("ws.pr.sum.pass");
    expect(prSummary(shaky, [check("a", "fail")]).key).toBe("ws.pr.sum.failOne");
  });

  it("can't be merged while a turn runs, when it isn't open, or as a draft", () => {
    expect(mergeBlock(pr(), false, en)).toBeNull();
    expect(mergeBlock(pr(), true, en)).toBe("Wait for the running turn to finish before merging.");
    expect(mergeBlock(pr({ draft: true }), false, en)).toBe("A draft can't be merged.");
    expect(mergeBlock(pr({ state: "MERGED" }), false, en)).toBe("This pull request is merged.");
    expect(mergeBlock(pr({ state: "CLOSED" }), false, tr)).toBe("Bu pull request kapandı.");
    // a running turn is named first: nothing else matters until it ends
    expect(mergeBlock(pr({ draft: true }), true, en)).toBe("Wait for the running turn to finish before merging.");
  });

  it("warns about failing and running checks, requested changes and conflicts, but doesn't forbid", () => {
    const checks = [check("a", "fail"), check("b", "fail"), check("c", "pending"), check("d", "pass")];
    const w = mergeWarnings(pr({ review_decision: "CHANGES_REQUESTED", mergeable: "CONFLICTING", merge_state: "DIRTY" }), checks);
    expect(w.map((x) => x.key)).toEqual([
      "ws.pr.merge.warn.failing",
      "ws.pr.merge.warn.pending",
      "ws.pr.merge.warn.changes",
      "ws.pr.merge.warn.conflicts",
    ]);
    expect(w[0].vars).toEqual({ n: 2 });
    expect(w[3].vars).toEqual({ base: "main" });
    expect(mergeWarnings(pr(), [check("a", "pass")])).toEqual([]);
    expect(mergeWarnings(pr({ merge_state: "UNSTABLE" }), [check("a", "cancel")]).map((x) => x.key)).toEqual(["ws.pr.merge.warn.unstable"]);
  });
});

describe("gh failures in words", () => {
  it("translate the codes the commands fail with and pass anything else through", () => {
    expect(ghErrorCode("gh:unauthenticated")).toBe("unauthenticated");
    expect(ghErrorCode("gh:no-pr")).toBe("no-pr");
    expect(ghErrorCode("gh:whatever")).toBeNull();
    expect(ghErrorCode("GraphQL: Resource not accessible")).toBeNull();
    expect(ghErrorText("gh:missing", en)).toBe("The GitHub CLI (gh) isn't installed.");
    expect(ghErrorText("gh:missing", tr)).toBe("GitHub komut satırı aracı (gh) kurulu değil.");
    expect(ghErrorText(new Error("boom"), en)).toBe("boom");
    expect(ghErrorText("Pull request is not mergeable", en)).toBe("Pull request is not mergeable");
    // gitlab.rs answers glab:<code>, in GitLab's words
    expect(ghErrorText("glab:unauthenticated", en)).toBe("The GitLab CLI isn't signed in. Run glab auth login in the terminal.");
    expect(ghErrorText("glab:no-pr", tr)).toBe("Bu dal için henüz merge request yok.");
  });

  it("have a one-line hint in the panel — except where the Pull request button already says it all", () => {
    expect(panelHint("missing", null)?.key).toBe("ws.pr.hint.missing");
    expect(panelHint("unauthenticated", null)?.key).toBe("ws.pr.hint.unauthenticated");
    expect(panelHint("error", "HTTP 502")).toEqual({ key: "ws.pr.hint.error", vars: { error: "HTTP 502" } });
    expect(panelHint("no-pr", null)).toBeNull();
    expect(panelHint("not-github", null)).toBeNull();
    expect(panelHint("ok", null)).toBeNull();
    expect(panelHint("unauthenticated", null, "gitlab")?.key).toBe("ws.gl.hint.unauthenticated");
  });
});

describe("the failing-checks prompt", () => {
  const failed: FailedCheck[] = [
    {
      name: "govulncheck",
      workflow: "Lint",
      link: "https://github.com/o/r/actions/runs/1/job/2",
      description: "",
      log: "panic: boom\nERROR: Process completed with exit code 1.",
      note: null,
    },
    { name: "CodeQL", workflow: "", link: "https://github.com/o/r/runs/9", description: "", log: null, note: "external" },
    { name: "deploy", workflow: "Release", link: "", description: "Waiting for approval", log: null, note: "rate limit exceeded" },
    { name: "same", workflow: "Release", link: "", description: "", log: null, note: "same-run" },
  ];

  it("lists each check with its link and the end of its log, or why there is none", () => {
    expect(failingChecksPrompt({ number: 12 }, failed, en)).toBe(
      [
        "The checks of pull request #12 are failing. Find the cause in each log and fix it:",
        "",
        "1. govulncheck (Lint) — https://github.com/o/r/actions/runs/1/job/2\n```\npanic: boom\nERROR: Process completed with exit code 1.\n```",
        "",
        "2. CodeQL — https://github.com/o/r/runs/9\n   (no log: it comes from another service)",
        "",
        "3. deploy (Release)\n   (no log: rate limit exceeded)",
        "",
        "4. same (Release)\n   (no log: its log is with the check above)",
      ].join("\n")
    );
  });

  it("is in the UI language", () => {
    expect(failingChecksPrompt({ number: 3 }, [failed[1]], tr)).toBe(
      "3 numaralı pull request'in kontrolleri başarısız. Her logda nedeni bul ve düzelt:\n\n1. CodeQL — https://github.com/o/r/runs/9\n   (log yok: başka bir servisten geliyor)"
    );
  });

  it("fences a log that itself contains a code fence with a longer one", () => {
    const p = failingChecksPrompt({ number: 1 }, [{ ...failed[0], log: "before\n```js\nx\n```\nafter" }], en);
    expect(p).toContain("````\nbefore\n```js\nx\n```\nafter\n````");
  });

  it("without a reason or a description says nothing more than the check's name", () => {
    expect(failingChecksPrompt({ number: 1 }, [{ ...failed[3], note: null }], en)).toBe(
      "The checks of pull request #1 are failing. Find the cause in each log and fix it:\n\n1. same (Release)"
    );
  });
});

describe("hidden characters in CI and review text", () => {
  const HIDDEN = /[​‎‮⁦﻿︀-️\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
  const tag = "\u{E0049}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}";
  it("a failing check's name, workflow, link, log and note lose them", () => {
    const p = failingChecksPrompt(
      { number: 1 },
      [
        {
          name: `build${tag}`,
          workflow: `CI‮`,
          link: `https://github.com/o/r/actions/runs/1/job/2${tag}`,
          description: "",
          log: `error: boom${tag}​\nmore️`,
          note: null,
        },
        { name: "x", workflow: "", link: "", description: `waiting${tag}`, log: null, note: `odd${tag}` },
      ],
      en
    );
    expect(HIDDEN.test(p)).toBe(false);
    expect(p).toContain("1. build (CI) — https://github.com/o/r/actions/runs/1/job/2");
    expect(p).toContain("error: boom\nmore");
    expect(p).toContain("(no log: odd)");
  });
  it("a review thread's path, authors and bodies lose them", () => {
    const p = reviewFeedbackPrompt(
      { number: 1 },
      {
        number: 1,
        threads: [
          {
            path: `src/a${tag}.ts`,
            line: 1,
            start_line: null,
            author: `eve${tag}`,
            body: `fix${tag}`,
            replies: [{ author: `bob​${tag}`, body: "ok" }],
            url: "u",
          },
        ],
        reviews: [{ author: `carol${tag}`, state: "COMMENTED", body: "fine", url: "r" }],
      },
      { root: null, workdir: "/w" },
      en
    );
    expect(HIDDEN.test(p)).toBe(false);
    expect(p).toContain("@src/a.ts (line 1): fix");
    expect(p).toContain("bob replied: ok");
    expect(p).toContain("- carol (commented): fine");
  });
});

describe("the review-comments prompt", () => {
  const fb: ReviewFeedback = {
    number: 12,
    threads: [
      {
        path: "src/auth/pkce.ts",
        line: 2,
        start_line: null,
        author: "alice",
        body: "Verify the challenge.\nNot just the length.",
        replies: [{ author: "bob", body: "Agreed." }],
        url: "u1",
      },
      { path: "docs/Design Doc.md", line: 9, start_line: 4, author: "alice", body: "Reword.", replies: [], url: "u2" },
      { path: "README.md", line: null, start_line: null, author: "carol", body: "General note.", replies: [], url: "u3" },
    ],
    reviews: [
      { author: "alice", state: "CHANGES_REQUESTED", body: "Please add tests.", url: "r1" },
      { author: "dave", state: "COMMENTED", body: "Looks fine.\nOne nit.", url: "r2" },
    ],
  };
  const where = { root: "/repo", workdir: "/repo" };

  it("puts every open thread as @path (line N): comment and then what the reviewers wrote", () => {
    expect(reviewFeedbackPrompt({ number: 12 }, fb, where, en)).toBe(
      [
        "Review feedback on pull request #12 — address each point:",
        "",
        "1. @src/auth/pkce.ts (line 2): Verify the challenge.\n   Not just the length.\n   bob replied: Agreed.",
        "",
        '2. @"docs/Design Doc.md" (lines 4–9): Reword.',
        "",
        "3. @README.md: General note.",
        "",
        "What the reviewers wrote:",
        "- alice (asked for changes): Please add tests.",
        "- dave (commented): Looks fine.\n  One nit.",
      ].join("\n")
    );
  });

  it("is in the UI language and leaves out a part that is empty", () => {
    const p = reviewFeedbackPrompt({ number: 5 }, { number: 5, threads: [fb.threads[0]], reviews: [] }, where, tr);
    expect(p).toBe(
      "5 numaralı pull request'teki inceleme geri bildirimi — her noktayı ele al:\n\n1. @src/auth/pkce.ts (satır 2): Verify the challenge.\n   Not just the length.\n   bob yanıtladı: Agreed."
    );
    const onlyReviews = reviewFeedbackPrompt({ number: 5 }, { number: 5, threads: [], reviews: [fb.reviews[0]] }, where, en);
    expect(onlyReviews).toBe("Review feedback on pull request #5 — address each point:\n\nWhat the reviewers wrote:\n- alice (asked for changes): Please add tests.");
  });

  it("names a file the way the session's folder sees it", () => {
    // the session works in packages/app of the repository
    expect(pathInSession("packages/app/src/a.ts", "/repo", "/repo/packages/app")).toBe("src/a.ts");
    // a file outside that folder keeps its repository path
    expect(pathInSession("docs/x.md", "/repo", "/repo/packages/app")).toBe("docs/x.md");
    expect(pathInSession("src/a.ts", "/repo", "/repo")).toBe("src/a.ts");
    expect(pathInSession("src/a.ts", null, "/repo/x")).toBe("src/a.ts");
    // Windows spelling
    expect(pathInSession("app/src/a.ts", "C:\\work\\repo", "C:\\work\\repo\\app")).toBe("src/a.ts");
    const p = reviewFeedbackPrompt({ number: 1 }, { number: 1, threads: [{ ...fb.threads[0], path: "packages/app/src/a.ts" }], reviews: [] }, { root: "/repo", workdir: "/repo/packages/app" }, en);
    expect(p).toContain("1. @src/a.ts (line 2):");
  });
});

describe("text for the composer", () => {
  // no DOM in these tests: a window that is an event target and a storage map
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
  afterEach(() => vi.unstubAllGlobals());

  it("goes under what is already typed, a blank line between", () => {
    expect(joinDraft("", "A")).toBe("A");
    expect(joinDraft("   ", "A")).toBe("A");
    expect(joinDraft("typed", "A")).toBe("typed\n\nA");
    expect(joinDraft("typed\n\n", "A")).toBe("typed\n\nA");
  });

  it("is taken by the open composer of that session — and only that one", () => {
    const got: string[] = [];
    const off = onDraftAppend((d) => {
      if (d.sessionId !== "s1" || d.handled) return;
      d.handled = true;
      got.push(d.text);
    });
    expect(addToDraft("s1", "from the PR")).toBe("live");
    expect(got).toEqual(["from the PR"]);
    // nothing was written behind the composer's back
    expect(loadDraft("s1").text).toBe("");
    // another session's composer isn't on screen: the text waits in its saved draft
    expect(addToDraft("s2", "for s2")).toBe("saved");
    expect(loadDraft("s2").text).toBe("for s2");
    off();
  });

  it("is saved under the draft (attachments kept) when no composer is open", () => {
    saveDraft("s3", "typed so far", ["/tmp/a.png"]);
    expect(addToDraft("s3", "line one\nline two")).toBe("saved");
    expect(loadDraft("s3")).toEqual({ text: "typed so far\n\nline one\nline two", attachments: ["/tmp/a.png"] });
  });

  it("works where there is no window at all", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    expect(addToDraft("s4", "x")).toBe("saved");
    expect(loadDraft("s4").text).toBe("x");
  });
});

describe("the merge dialog", () => {
  it("merges the commit it describes and asks the push consent before deleting a branch", () => {
    // a rewritten call that drops the oid (or the consent retry) fails here
    const call = panelSource.slice(panelSource.indexOf("api.gitPrMerge("));
    expect(call.slice(0, 160)).toContain("pr.head_oid, allow");
    expect(panelSource).toContain("withGitConsent(");
  });
});
