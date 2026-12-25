import { describe, expect, it } from "vitest";
import type { IssueDetail, IssueRow } from "./api";
import dialogSrc from "./components/IssuesDialog.tsx?raw";
import { t } from "./i18n";
import {
  agoParts,
  agoText,
  forgeName,
  ISSUE_BODY_MAX,
  ISSUE_COMMENT_MAX,
  ISSUE_COMMENTS_MAX,
  issueBranchName,
  issuePrompt,
  issuesForge,
  issueSessionTitle,
  queueable,
} from "./lib/issues";

// GitHub issues → sessions as pure rules: the prompt an issue becomes, the
// title and branch of a session started from one, how old it reads.

const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("tr", k, v);

const issue = (over: Partial<IssueDetail> = {}): IssueDetail => ({
  number: 231,
  title: "PKCE verifier is accepted without being compared",
  state: "OPEN",
  body: "Calling the callback with any code mints a session.",
  labels: ["bug", "security"],
  url: "https://github.com/demo/demo/issues/231",
  author: "alice",
  comments: [],
  ...over,
});

describe("the prompt an issue becomes", () => {
  it("names the issue, its address and labels, then its text", () => {
    expect(issuePrompt(issue(), en)).toBe(
      [
        "Work on GitHub issue #231: PKCE verifier is accepted without being compared",
        "https://github.com/demo/demo/issues/231",
        "Labels: bug, security",
        "",
        "Calling the callback with any code mints a session.",
      ].join("\n")
    );
  });

  it("is in the UI language", () => {
    expect(issuePrompt(issue({ labels: ["hata"] }), tr)).toBe(
      [
        "231 numaralı GitHub issue üzerinde çalış: PKCE verifier is accepted without being compared",
        "https://github.com/demo/demo/issues/231",
        "Etiketler: hata",
        "",
        "Calling the callback with any code mints a session.",
      ].join("\n")
    );
  });

  it("leaves out what the issue doesn't have", () => {
    expect(issuePrompt(issue({ labels: [], body: "  \n" }), en)).toBe(
      "Work on GitHub issue #231: PKCE verifier is accepted without being compared\nhttps://github.com/demo/demo/issues/231"
    );
  });

  it("cuts a long text at the cap and says where the rest is", () => {
    const long = "x".repeat(ISSUE_BODY_MAX + 500);
    const p = issuePrompt(issue({ body: long }), en);
    expect(p).toContain(`${"x".repeat(ISSUE_BODY_MAX)}…`);
    expect(p).not.toContain("x".repeat(ISSUE_BODY_MAX + 1));
    expect(p).toContain(`[The text was cut at ${ISSUE_BODY_MAX} characters — the link above has the rest.]`);
    // a text exactly at the cap is whole
    const exact = issuePrompt(issue({ body: "y".repeat(ISSUE_BODY_MAX) }), en);
    expect(exact).not.toContain("was cut");
    expect(ISSUE_BODY_MAX).toBe(6000);
  });

  it("adds the newest comments, each cut, skipping empty ones", () => {
    const comments = [1, 2, 3, 4, 5].map((i) => ({ author: `u${i}`, body: `comment ${i}`, created_at: "x" }));
    comments.push({ author: "bot", body: "   ", created_at: "x" });
    const p = issuePrompt(issue({ comments: [...comments, { author: "last", body: "line one\nline two", created_at: "x" }] }), en);
    expect(ISSUE_COMMENTS_MAX).toBe(3);
    // the newest three with text: u5, then the empty one is skipped, so u4 … last
    expect(p.endsWith("Latest comments:\n- u4: comment 4\n- u5: comment 5\n- last: line one\n  line two")).toBe(true);
    expect(p).not.toContain("u3");
    const longComment = issuePrompt(issue({ comments: [{ author: "a", body: "z".repeat(ISSUE_COMMENT_MAX + 50), created_at: "x" }] }), en);
    expect(longComment).toContain(`- a: ${"z".repeat(ISSUE_COMMENT_MAX)}…`);
  });
});

describe("hidden characters in third-party fields", () => {
  const HIDDEN = /[​‎‮⁦﻿︀-️\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
  const tag = "\u{E0049}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}";
  it("never reach the draft: title, labels, authors and the address", () => {
    const p = issuePrompt(
      issue({
        title: `Fix${tag} the thing‮`,
        labels: [`bug${tag}`, "sec️\u{E0101}urity"],
        url: `https://github.com/demo/demo/issues/1${tag}`,
        comments: [{ author: `mallory​${tag}`, body: "ok", created_at: "x" }],
      }),
      en
    );
    expect(HIDDEN.test(p)).toBe(false);
    expect(p).toContain("Fix the thing");
    expect(p).toContain("bug, security");
    expect(p).toContain("- mallory: ok");
  });
  it("the session's title and branch are clean as well", () => {
    expect(HIDDEN.test(issueSessionTitle(1, `a${tag}‮b`))).toBe(false);
    expect(issueSessionTitle(1, `a${tag}b`)).toBe("#1 ab");
  });
});

describe("a session started from an issue", () => {
  it("is titled #N and the issue's title on one line, at most 80 characters", () => {
    expect(issueSessionTitle(231, "PKCE verifier is accepted")).toBe("#231 PKCE verifier is accepted");
    expect(issueSessionTitle(5, "  spaced\n  out   title ")).toBe("#5 spaced out title");
    const long = issueSessionTitle(1, "w".repeat(200));
    expect(long.length).toBe(80);
    expect(long.endsWith("…")).toBe(true);
  });

  it("starts on a branch named after the issue (the backend makes it branch-safe)", () => {
    expect(issueBranchName(231, "PKCE verifier is accepted")).toBe("issue-231 PKCE verifier is accepted");
  });
});

describe("a GitLab issue", () => {
  const gl = issue({ forge: "gitlab", url: "https://gitlab.com/demo/demo/-/issues/231" });
  const row = (forge?: "github" | "gitlab"): IssueRow => ({
    number: 1,
    title: "t",
    state: "OPEN",
    labels: [],
    author: "a",
    updated_at: "x",
    url: "u",
    ...(forge ? { forge } : {}),
  });

  it("is named as one in the draft, in both languages", () => {
    expect(issuePrompt(gl, en).split("\n").slice(0, 2)).toEqual([
      "Work on GitLab issue #231: PKCE verifier is accepted without being compared",
      "https://gitlab.com/demo/demo/-/issues/231",
    ]);
    expect(issuePrompt(gl, tr).split("\n")[0]).toBe("231 numaralı GitLab issue üzerinde çalış: PKCE verifier is accepted without being compared");
    // an answer without the field (the issue queue's own detail) stays GitHub's
    expect(issuePrompt(issue(), en).startsWith("Work on GitHub issue #231:")).toBe(true);
    expect(forgeName(undefined)).toBe("GitHub");
  });

  it("gets the same draft text otherwise: hidden characters out, the same caps", () => {
    const tag = "\u{E0049}\u{E0067}";
    const p = issuePrompt({ ...gl, title: `Fix${tag} it\u202e`, body: "b".repeat(ISSUE_BODY_MAX + 1) }, en);
    expect(p).toContain("Work on GitLab issue #231: Fix it");
    expect(p).not.toMatch(/[\u{E0000}-\u{E007F}\u202e]/u);
    expect(p).toContain(`[The text was cut at ${ISSUE_BODY_MAX} characters — the link above has the rest.]`);
  });

  it("starts on a branch and a title made the same way as a GitHub issue's", () => {
    expect(issueBranchName(gl.number, gl.title)).toBe("issue-231 PKCE verifier is accepted without being compared");
    expect(issueSessionTitle(gl.number, gl.title)).toBe("#231 PKCE verifier is accepted without being compared");
  });

  it("has no issue queue: it reads through gh", () => {
    expect(issuesForge([row("gitlab"), row("gitlab")])).toBe("gitlab");
    expect(queueable(issuesForge([row("gitlab")]))).toBe(false);
    expect(queueable(issuesForge([row("github")]))).toBe(true);
    // rows from before the field, none yet, or still loading: GitHub's, as before
    expect(issuesForge([row()])).toBe("github");
    expect(issuesForge([])).toBe("github");
    expect(issuesForge(null)).toBe("github");
  });

  it("knows a GitLab folder from its origin, with no rows", () => {
    // empty, failed or still loading: the folder's origin says it
    expect(issuesForge([], "gitlab")).toBe("gitlab");
    expect(issuesForge(null, "gitlab")).toBe("gitlab");
    expect(queueable(issuesForge(null, "gitlab"))).toBe(false);
    expect(issuesForge([], "github")).toBe("github");
    expect(issuesForge([row("gitlab")], null)).toBe("gitlab");
    // the empty line names the forge, in both languages
    expect(t("en", "ws.issue.none", { forge: forgeName("gitlab") })).toBe("No open issues on GitLab.");
    expect(t("tr", "ws.issue.none", { forge: forgeName("gitlab") })).toBe("GitLab'da açık issue yok.");
    expect(t("tr", "ws.issue.none", { forge: forgeName("github") })).toBe("GitHub'da açık issue yok.");
    expect(dialogSrc).toContain("issuesForge(rows, host)");
    expect(dialogSrc).toMatch(/\.gitStatus\(sessionId\)\s*\.then\(\(i\) => alive && setHost\(i\.host\)\)/);
  });

  // source text, not a render (vitest has no DOM here): the wiring from the
  // forge to the ticks; `queueable` itself is checked above
  it("the dialog's ticks hang on queueable(forge), and the link names GitLab", () => {
    const src = dialogSrc;
    expect(src).toContain("const onQueue = queueable(forge) ? queueTo : undefined;");
    expect(src).toContain('r.forge === "gitlab" ? "ws.issue.openWebGitlab" : "ws.issue.openWeb"');
    // the queue's own door is the only use of the caller's handler
    expect(src.match(/queueTo/g)?.length).toBe(2);
  });
});

describe("how old an issue reads", () => {
  const now = Date.parse("2026-10-01T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("picks the unit by size", () => {
    expect(agoParts(ago(20_000), now)).toEqual({ n: 0, unit: "minute" });
    expect(agoParts(ago(5 * 60_000), now)).toEqual({ n: -5, unit: "minute" });
    expect(agoParts(ago(95 * 60_000), now)).toEqual({ n: -2, unit: "hour" });
    expect(agoParts(ago(30 * 3_600_000), now)).toEqual({ n: -1, unit: "day" });
    expect(agoParts(ago(12 * 86_400_000), now)).toEqual({ n: -12, unit: "day" });
    expect(agoParts(ago(70 * 86_400_000), now)).toEqual({ n: -2, unit: "month" });
    expect(agoParts(ago(800 * 86_400_000), now)).toEqual({ n: -2, unit: "year" });
    // the future (clock skew) reads as now, a non-date as nothing
    expect(agoParts(new Date(now + 3_600_000).toISOString(), now)).toEqual({ n: 0, unit: "minute" });
    expect(agoParts("garbage", now)).toBeNull();
  });

  it("is worded by the UI language", () => {
    expect(agoText(ago(12 * 86_400_000), "en", now)).toMatch(/12/);
    expect(agoText(ago(12 * 86_400_000), "tr", now)).toMatch(/12/);
    expect(agoText("garbage", "en", now)).toBe("");
  });
});
