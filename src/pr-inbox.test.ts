import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import dialogSrc from "./components/PrInbox.tsx?raw";
import inboxSrc from "./components/PrInboxView.tsx?raw";
import appSrc from "./App.tsx?raw";
import inboxRs from "../src-tauri/src/pr_inbox.rs?raw";
import threadsSrc from "./components/PrInboxThreads.tsx?raw";
import agentToolsRs from "../src-tauri/src/renviel_tools.rs?raw";
import { prInbox } from "./locales/pr-inbox";
import { replyPending, threadConfirm, threadErrorText, threadPlace } from "./lib/pr-threads";
import { workspace } from "./locales/workspace";
import { forkSkipped } from "./lib/fork-pr";
import { LangContext, setCurrentLanguage, tt } from "./i18n";
import { Comment } from "./components/PrInboxThreads";
import { worktreeErrorText } from "./lib/worktree-options";
import { worktreeOptions } from "./locales/worktree-options";
import { splitDiff } from "./lib/diff-files";
import { stepKey } from "./lib/all-diffs";
import { askText, askTitle, filterPrs, otherLink, parsePrLink, prFile, prFileName, prFiles, textBase64 } from "./lib/pr-inbox";
import type { CheckRun, PrInboxDetail, PrInboxRow, PrThread } from "./api";

describe("the pull-request inbox", () => {
  it("sends a review only after the confirm dialog", () => {
    const send = inboxSrc.slice(inboxSrc.indexOf("const send = async"), inboxSrc.indexOf("const ask = async"));
    expect(send.indexOf("confirmDialog")).toBeGreaterThan(-1);
    expect(send.indexOf("confirmDialog")).toBeLessThan(send.indexOf("prInboxReview"));
  });

  it("a review goes to the commit that was read, and a box typed in meanwhile keeps its text", () => {
    const send = inboxSrc.slice(inboxSrc.indexOf("const send = async"), inboxSrc.indexOf("const ask = async"));
    expect(send).toContain("api.prInboxReview(sessionId, repo, number, kind, draft.review, pr.head_oid)");
    expect(send).toMatch(/pr:head-moved[\s\S]*if \(moved\) onReload\(\)/);
    expect(send).toContain("d.review === draft.review ? { ...d, review: \"\" } : d");
    expect(inboxRs).toContain('return Err("pr:head-moved".into());');
    // one pull request's page is never drawn under another one's name
    expect(dialogSrc).toContain("read && read.of === of ? read : null");
  });

  it("works on a pull request through the usual branch-folder door", () => {
    expect(appSrc).toMatch(/onWork=\{\(head, pr\) => \{[\s\S]*createSession\(a\.profile_id, from, \{[\s\S]*choice: \{ base: head\.base, pin: head\.oid, include: !cross \}/);
    // the head lands under origin's remote refs, which plain_base accepts
    expect(inboxRs).toContain('format!("refs/remotes/origin/pr/{number}")');
    // GitHub-side writes: only a review, never a merge or a push
    expect(inboxRs).not.toMatch(/"pr", "merge"|"push"/);
  });
});

// Review threads: replying and resolving are the person's clicks, each after
// the confirm dialog naming the repository and number; no agent tool reaches
// them.
describe("review threads in the inbox", () => {
  it("shows the threads of the opened pull request", () => {
    expect(inboxSrc).toContain("<PrInboxThreads sessionId={sessionId} repo={repo} number={number} reads={reads} />");
    // another pull request is another page: nothing of the last one stays
    expect(dialogSrc).toMatch(/<PrInboxView\s+key=\{key\}/);
  });

  it("writes only after the confirm dialog", () => {
    const reply = threadsSrc.slice(threadsSrc.indexOf("const reply = async"), threadsSrc.indexOf("const resolve = async"));
    expect(reply.indexOf('confirmDialog(threadConfirm("reply", repo, number), undefined, { yes: "send" })')).toBeGreaterThan(-1);
    expect(reply.indexOf("confirmDialog")).toBeLessThan(reply.indexOf("api.prInboxReply"));
    const at = threadsSrc.indexOf("const resolve = async");
    const resolve = threadsSrc.slice(at, threadsSrc.indexOf("return (", at));
    expect(resolve.indexOf("confirmDialog")).toBeGreaterThan(-1);
    expect(resolve.indexOf("confirmDialog")).toBeLessThan(resolve.indexOf("api.prInboxResolve"));
    // third-party text is shown the way the pull request's own is
    expect(threadsSrc).toContain("renderMarkdown(stripInvisible(c.body))");
  });

  it("names the repository and number before a write", () => {
    setCurrentLanguage("en");
    expect(threadConfirm("reply", "o/r", 5)).toContain("o/r#5");
    expect(threadConfirm("resolve", "o/r", 5)).toContain("o/r#5");
    expect(threadConfirm("unresolve", "o/r", 5)).toContain("o/r#5");
    for (const k of ["pri.thread.confirmReply", "pri.thread.confirmResolve", "pri.thread.confirmUnresolve"] as const) {
      expect(prInbox.tr[k]).toContain("{repo}#{n}");
    }
  });

  it("words failures like the rest of the inbox", () => {
    setCurrentLanguage("en");
    expect(threadErrorText("pr:thread-elsewhere")).toBe(tt("pri.thread.elsewhere"));
    // a reply GitHub held in the person's pending review is never "sent"
    expect(threadErrorText("pr:reply-pending")).toBe(tt("pri.thread.pending"));
    expect(replyPending("pr:reply-pending")).toBe(true);
    expect(replyPending("gh:unauthenticated")).toBe(false);
    expect(prInbox.tr["pri.thread.pending"]).toBeTruthy();
    const reply = threadsSrc.slice(threadsSrc.indexOf("const reply = async"), threadsSrc.indexOf("const resolve = async"));
    const caught = reply.slice(reply.indexOf("catch (e)"));
    expect(caught).toContain("replyPending(e)");
    expect(caught).not.toContain('t("pri.thread.sent")');
    expect(inboxRs).toContain("comment{url state}");
    expect(threadErrorText("gh:unauthenticated")).toBe(tt("ws.pr.err.unauthenticated"));
    expect(threadErrorText("Error: GraphQL: Resource not accessible by integration")).toBe("GraphQL: Resource not accessible by integration");
  });

  it("marks the person's own comments that aren't submitted yet", () => {
    const html = (pending: boolean, lang: "en" | "tr" = "en") =>
      renderToStaticMarkup(
        createElement(LangContext.Provider, { value: lang }, createElement(Comment, { c: { author: "me", body: "Will fix.", url: "", created_at: "", pending } })),
      );
    expect(html(true)).toContain(">Not submitted<");
    expect(html(true, "tr")).toContain(">Gönderilmedi<");
    expect(html(false)).not.toContain("Not submitted");
    // the state is read with each comment
    expect(inboxRs).toContain("createdAt state}");
  });

  it("places a thread on its lines", () => {
    expect(threadPlace({ path: "a.ts", line: 16, start_line: 14 })).toBe("a.ts:14–16");
    expect(threadPlace({ path: "a.ts", line: 16, start_line: 16 })).toBe("a.ts:16");
    expect(threadPlace({ path: "a.ts", line: 3, start_line: null })).toBe("a.ts:3");
    expect(threadPlace({ path: "a.ts", line: null, start_line: null })).toBe("a.ts");
  });

  it("is not an agent tool", () => {
    // the writes exist only as the app's own commands, behind the dialog
    expect(inboxRs).toContain("addPullRequestReviewThreadReply");
    expect(agentToolsRs).not.toMatch(/pr_inbox|ReviewThread/);
  });
});

// "Work on this pull request" fetches the PR's head;
// the repository's own programs run with that fetch, so it asks first
describe("working on a pull request", () => {
  // the branch folder starts from the commit GitHub named,
  // not from whatever the ref names by the time the folder is made
  it("pins the branch folder to the head commit that was checked", () => {
    expect(inboxRs).toContain("Ok(PrHead { base: target, oid })");
    expect(inboxRs).toContain('"--no-replace-objects", "rev-parse"');
    expect(appSrc).toContain("pin: head.oid");
    expect(worktreeErrorText("worktree:base-moved")).toBe(tt("wto.err.baseMoved"));
    expect(worktreeOptions.en["wto.err.baseMoved"]).toBeTruthy();
    expect(worktreeOptions.tr["wto.err.baseMoved"]).toBeTruthy();
  });

  it("asks before the fetch runs the repository's programs", () => {
    expect(inboxSrc).toMatch(/withGitConsent\(\(allow\) => api\.prInboxFetch\(sessionId, repo, number, allow\), confirmDialog\)/);
    expect(inboxSrc).toContain("if (head == null) return;");
    expect(workspace.en["ws.git.consent.runsFetch"]).toBeTruthy();
    expect(workspace.tr["ws.git.consent.runsFetch"]).toBeTruthy();
  });
});

// a fork's pull request gets none of the person's
// `.worktreeinclude` files and runs no setup action by itself
describe("a fork's pull request", () => {
  it("skips the include files and the setup, and offers them in one notice", () => {
    const work = appSrc.slice(appSrc.indexOf("onWork={(head, pr) => {"), appSrc.indexOf("<IssuesDialog"));
    expect(work).toContain("choice: { base: head.base, pin: head.oid, include: !cross }");
    expect(work).toContain("setup: !cross");
    expect(work).toContain("api.worktreeIncludeNow(s.id)");
    expect(appSrc).toContain("if (s.worktree && opts?.setup !== false) worktreeReadyRef.current(s);");
    expect(inboxRs).toContain("isCrossRepository");
  });
  it("names what was skipped", () => {
    setCurrentLanguage("en");
    expect(forkSkipped(null, [])).toBe("");
    const t = forkSkipped("npm install", [".env", ".env.local"]);
    expect(t).toContain("npm install");
    expect(t).toContain(".env, .env.local");
    expect(forkSkipped(null, ["a", "b", "c", "d", "e", "f", "g", "h"])).toContain("and 2 more");
  });
});

describe("a pull request opened by its link", () => {
  it("is an address on github.com, any page of it, or owner/name#12", () => {
    const pr = { repo: "acme/api-server", number: 12 };
    for (const ok of [
      "https://github.com/acme/api-server/pull/12",
      " http://www.github.com/acme/api-server/pull/12/files ",
      "github.com/acme/api-server/pull/12?w=1",
      "https://github.com/acme/api-server/pull/12#discussion_r1",
      "acme/api-server#12",
    ])
      expect(parsePrLink(ok), ok).toEqual(pr);
  });

  it("nothing else is one", () => {
    for (const bad of [
      "",
      "rate limiting",
      "#12",
      "acme/api-server",
      "https://github.com/acme/api-server/issues/12",
      "https://github.com/acme/api-server/pull/",
      "https://github.com/acme/api-server/pull/0",
      "https://github.com/acme/api-server/pull/12x",
      "https://github.com.evil.example/acme/api-server/pull/12",
      "https://evil.example/github.com/acme/api-server/pull/12",
      "https://github.com/-x/api-server/pull/12",
      "https://github.com/../x/pull/12",
      "a/b/c#12",
    ])
      expect(parsePrLink(bad), bad).toBeNull();
  });

  it("an address of something else is said so, plain words filter", () => {
    expect(otherLink("https://gitlab.com/a/b/-/merge_requests/3")).toBe(true);
    expect(otherLink("github.com/acme/api-server/issues/3")).toBe(true);
    expect(otherLink("https://github.com/acme/api-server/pull/3")).toBe(false);
    expect(otherLink("webhook")).toBe(false);
    const row = (number: number, title: string, author: string) => ({ number, title, author, repo: "acme/api-server" }) as PrInboxRow;
    const rows = [row(812, "Retry webhook deliveries", "mira"), row(77, "Docs: rate limits", "sol")];
    expect(filterPrs(rows, "  ")).toEqual(rows);
    expect(filterPrs(rows, "RETRY mira").map((r) => r.number)).toEqual([812]);
    // a dotted or dotless i is the same letter, whatever the system's language
    expect(filterPrs(rows, "RATE LİMITS").map((r) => r.number)).toEqual([77]);
    expect(filterPrs(rows, "lımıts").map((r) => r.number)).toEqual([77]);
    expect(filterPrs(rows, "#77").map((r) => r.number)).toEqual([77]);
    expect(filterPrs(rows, "mira docs")).toEqual([]);
  });
});

describe("a pull request's diff, file by file", () => {
  const text = [
    "diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,3 @@\n x\n--- a comment that went\n+++ a comment that came\n+y\n",
    "diff --git a/old name.md b/new name.md\nsimilarity index 90%\nrename from old name.md\nrename to new name.md\n--- a/old name.md\t\n+++ b/new name.md\t\n@@ -1 +1 @@\n-a\n+b\n",
    "diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+n\n",
    "diff --git a/g.txt b/g.txt\ndeleted file mode 100644\n--- a/g.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-g\n",
    "diff --git a/my pic.png b/my pic.png\nindex 1..2 100644\nBinary files a/my pic.png and b/my pic.png differ\n",
    'diff --git "a/\\303\\266\\".txt" "b/\\303\\266\\".txt"\n--- "a/\\303\\266\\".txt"\n+++ "b/\\303\\266\\".txt"\n@@ -1 +1 @@\n-1\n+2\n',
  ].join("");
  it("keeps every file's own text, name and counts", () => {
    const f = splitDiff(text);
    expect(f.map(({ path, was, status, added, removed }) => [path, was, status, added, removed])).toEqual([
      ["src/a.ts", undefined, "M", 2, 1],
      ["new name.md", "old name.md", "R", 1, 1],
      ["n.txt", undefined, "A", 1, 0],
      ["g.txt", undefined, "D", 0, 1],
      ["my pic.png", undefined, "M", 0, 0],
      ['ö".txt', undefined, "M", 1, 1],
    ]);
    expect(f.map((x) => x.text).join("")).toBe(text);
    expect(new Set(f.map((x) => x.id)).size).toBe(6);
    expect(splitDiff("")).toEqual([]);
  });

  it("J and K work inside the dialog they are in, not while typing", () => {
    const at = (hit: RegExp) => ({ key: "j", metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, target: { closest: (sel: string) => (hit.test(sel) ? {} : null) } as unknown as Element });
    expect(stepKey(at(/role="dialog"/))).toBeNull();
    expect(stepKey(at(/role="dialog"/), true)).toBe(1);
    expect(stepKey(at(/textarea/), true)).toBeNull();
  });
});

describe("asking about a pull request", () => {
  const run = (name: string, bucket: string, state: string) => ({ name, workflow: "CI", bucket, state, link: "https://ci.example/1", description: "" }) as CheckRun;
  const pr = (o: Partial<PrInboxDetail> = {}) =>
    ({
      number: 12, title: "Retry\u200b deliveries", body: "Three `times`.", author: "mira", state: "OPEN", draft: false, head: "mira/retry", head_oid: "abc", base: "main", url: "https://github.com/acme/api/pull/12",
      additions: 4, deletions: 1, changed_files: 1, mergeable: "CONFLICTING", merge_state: "DIRTY", checks: [run("test", "pass", "SUCCESS"), run("build", "fail", "FAILURE")], checks_error: null, diff: "diff --git a/a b/a\n+```js\n", diff_cut: false, here: true, ...o,
    }) as PrInboxDetail;
  const thread = { path: "a.ts", line: 3, start_line: null, resolved: false, outdated: false, comments: [{ author: "sol", body: "Why?" }] } as unknown as PrThread;

  it("sends what the page shows, and says whose words they are", () => {
    const f = prFile(pr(), "acme/api", [thread]);
    expect(f).toContain("# Pull request acme/api#12: Retry deliveries\n");
    expect(f).toContain("It has merge conflicts with main.");
    expect(f).toContain("written by other people on GitHub");
    // the failing check first, with its link
    expect(f).toContain("- failure: build (CI) https://ci.example/1\n- success: test (CI)");
    expect(f).toContain("### a.ts:3 (open)\n\nsol: Why?");
    // a fence in the diff doesn't close the file's own
    expect(f).toContain("````diff\ndiff --git a/a b/a\n+```js\n````");
    expect(f).not.toContain("not a checkout");
  });

  it("says what is missing instead of leaving it out", () => {
    const f = prFile(pr({ diff_cut: true, here: false, checks: [], checks_error: "x", body: "" }), "acme/api", null);
    expect(f).toContain("not a checkout of this repository");
    expect(f).toContain("`gh pr diff 12 -R acme/api`");
    expect(f.match(/they couldn't be read/g)).toHaveLength(2);
    expect(prFile(pr({ diff: "", diff_error: "HTTP 406", checks: [] }), "acme/api", [])).toContain("(it couldn't be read here; `gh pr diff 12 -R acme/api` may print it)");
  });

  it("writes out what hides in the diff and in a branch's name, for the agent and on the page", () => {
    const hidden = 'diff --git "a/\\342\\200\\256gpj.exe" "b/\\342\\200\\256gpj.exe"\n--- "a/\\342\\200\\256gpj.exe"\n+++ "b/\\342\\200\\256gpj.exe"\n@@ -1,1 +1,1 @@\n-a\n+b\u202E ❤\uFE0F\n';
    const f = prFile(pr({ diff: hidden, head: "fix\u2066x" }), "acme/api", []);
    expect(f).toContain("+b<U+202E> ❤\uFE0F");
    expect(f).toContain("fix<U+2066>x into");
    expect(f).toContain("Characters that can't be seen are written out");
    expect(prFile(pr({}), "acme/api", [])).not.toContain("are written out");
    const [file] = prFiles(hidden);
    expect(file.path).toBe("<U+202E>gpj.exe");
    expect(file.text).toContain("+b<U+202E> ❤\uFE0F");
    // the page draws them, and the branch names, this way
    expect(inboxSrc).toContain("prFiles(pr.diff)");
    expect(inboxSrc).toContain("{showHidden(pr.head)} → {showHidden(pr.base)}");
  });

  it("the message is the question and the file's name for it", () => {
    setCurrentLanguage("en");
    expect(askText(" Why? \n", { repo: "acme/api", number: 12 })).toMatch(/^Why\?\n\n.*acme\/api#12.*attached file/);
    expect(prFileName({ repo: "acme/api", number: 12 })).toBe("pr-acme-api-12.md");
    expect(askTitle({ number: 12, title: "x".repeat(200) }).length).toBe(80);
    expect(new TextDecoder().decode(Uint8Array.from(atob(textBase64("çok ğüzel 🙂")), (c) => c.charCodeAt(0)))).toBe("çok ğüzel 🙂");
  });

  it("opens a session of its own that only reads, elsewhere when the folder is another repository", () => {
    const ask = appSrc.slice(appSrc.indexOf("onAsk={async (question, pr, repo, still)"), appSrc.indexOf("onWork={(head, pr) => {"));
    expect(ask).toContain("readOnly: true");
    expect(ask).toMatch(/pr\.here \?[^:]*\([^)]*\)[^:]*:[^:]*: await api\.scratchFolder\(\)/);
    // the session itself only reads, not its first turn alone: "Regenerate",
    // an edit and the queue send later ones. Refused = no session at all
    const make = appSrc.slice(appSrc.indexOf("if (opts?.readOnly) {"), appSrc.indexOf("if (opts?.title)"));
    expect(make).toContain("api.setSessionReadOnly(s.id, true)");
    expect(make).toMatch(/deleteSession\(s\.id\)[\s\S]*throw e/);
    // gone on to something else by then: it starts behind that
    expect(ask).toContain("background: !here");
    // a question never turns into a review: each keeps its own text
    expect(inboxSrc).toContain("asks ? { ...d, ask: typed } : { ...d, review: typed }");
    expect(inboxSrc.slice(inboxSrc.indexOf("const ask = async"), inboxSrc.indexOf("const submit"))).not.toContain("api.");
  });
});
