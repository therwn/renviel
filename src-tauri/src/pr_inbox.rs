//! The pull-request inbox (components/PrInbox.tsx): pull requests waiting for
//! the person's review, the ones they opened, and the open ones of the
//! session's repository — read with `gh`; one opened (from a list, or by its
//! link) shows its text, whether it merges, its checks by name, its diff and
//! its review threads. What writes to GitHub (a review, a reply
//! to a review thread, resolving or reopening one) is the person's click,
//! after the app's confirm dialog; no agent tool reaches these. "Work on this
//! pull request" fetches its head to
//! `refs/remotes/origin/pr/<n>` in the session's repository; the webview then
//! makes a branch folder from it through the usual door (git consent and all).
//!
//! argv only; numbers are numbers, a repository is `owner/name` checked by
//! `plain_repo`, a review's text goes as one argument.

use crate::github::{gh_ok, Check, GhError};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;

const READ: Duration = Duration::from_secs(30);
const WRITE: Duration = Duration::from_secs(120);
/// characters of a diff the inbox shows
const MAX_DIFF: usize = 400_000;
const MAX_BODY: usize = 20_000;

/// Third-party text without the characters that hide or reorder it
/// (zero-width, bidi controls, BOM, tag characters, variation selectors) or
/// control characters but line breaks.
pub fn visible(s: &str) -> String {
    s.chars()
        .filter(|c| {
            let u = *c as u32;
            !(matches!(u, 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFE00..=0xFE0F | 0xFEFF | 0xE0000..=0xE007F | 0xE0100..=0xE01EF) || (c.is_control() && *c != '\n' && *c != '\t'))
        })
        .collect()
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PrRow {
    pub number: u64,
    pub title: String,
    /// owner/name
    pub repo: String,
    pub author: String,
    pub updated_at: String,
    pub url: String,
    pub draft: bool,
}

/// `owner/name`, plain
pub fn plain_repo(r: &str) -> bool {
    let mut parts = r.split('/');
    let ok = |p: Option<&str>| p.is_some_and(|p| !p.is_empty() && !p.starts_with('-') && p.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)));
    ok(parts.next()) && ok(parts.next()) && parts.next().is_none()
}

/// `https://github.com/owner/name/pull/42` → owner/name
pub fn repo_of_url(url: &str) -> Option<String> {
    let rest = url.split("://").nth(1)?;
    let mut p = rest.split('/');
    let (_host, owner, name) = (p.next()?, p.next()?, p.next()?);
    let r = format!("{owner}/{name}");
    plain_repo(&r).then_some(r)
}

#[derive(Deserialize)]
struct SearchRow {
    number: u64,
    title: String,
    #[serde(default)]
    repository: Option<RepoField>,
    #[serde(default)]
    author: Option<Login>,
    #[serde(default, rename = "updatedAt")]
    updated_at: String,
    url: String,
    #[serde(default, rename = "isDraft")]
    is_draft: bool,
}

#[derive(Deserialize)]
struct RepoField {
    #[serde(default, rename = "nameWithOwner")]
    name_with_owner: String,
}

#[derive(Deserialize, Default)]
struct Login {
    #[serde(default)]
    login: String,
}

pub fn parse_rows(json: &str) -> Option<Vec<PrRow>> {
    let rows: Vec<SearchRow> = serde_json::from_str(json).ok()?;
    Some(
        rows.into_iter()
            .map(|r| PrRow {
                repo: r.repository.map(|x| x.name_with_owner).filter(|x| !x.is_empty()).or_else(|| repo_of_url(&r.url)).unwrap_or_default(),
                number: r.number,
                title: visible(&r.title),
                author: r.author.unwrap_or_default().login,
                updated_at: r.updated_at,
                url: r.url,
                draft: r.is_draft,
            })
            .collect(),
    )
}

/// "review" (waiting for my review) | "mine" (I opened) | "repo" (open ones
/// of the session's repository)
pub fn list(dir: &Path, which: &str) -> Result<Vec<PrRow>, GhError> {
    let fields = "number,title,author,updatedAt,url,isDraft";
    let o = match which {
        "review" => gh_ok(dir, None, &["search", "prs", "--review-requested=@me", "--state=open", "--limit", "30", "--json", &format!("{fields},repository")], READ, "gh search prs")?,
        "mine" => gh_ok(dir, None, &["search", "prs", "--author=@me", "--state=open", "--limit", "30", "--json", &format!("{fields},repository")], READ, "gh search prs")?,
        _ => gh_ok(dir, None, &["pr", "list", "--state", "open", "--limit", "30", "--json", fields], READ, "gh pr list")?,
    };
    parse_rows(&o.stdout).ok_or_else(|| GhError::Failed("gh printed no list".into()))
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct PrDetail {
    /// from another repository (a fork): its branch folder gets none of the
    /// person's `.worktreeinclude` files and runs no setup action by itself
    pub cross: bool,
    pub number: u64,
    pub title: String,
    pub body: String,
    pub author: String,
    pub state: String,
    pub draft: bool,
    pub review_decision: String,
    pub head: String,
    /// the commit its branch pointed at when it was read
    pub head_oid: String,
    pub base: String,
    pub url: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    /// MERGEABLE | CONFLICTING | UNKNOWN (GitHub is still working it out)
    pub mergeable: String,
    /// CLEAN | BLOCKED | BEHIND | DIRTY | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN
    pub merge_state: String,
    /// the checks by name, as the Changes panel reads them
    pub checks: Vec<Check>,
    /// the checks couldn't be read: gh's words
    pub checks_error: Option<String>,
    pub diff: String,
    pub diff_cut: bool,
    /// the diff couldn't be read: gh's words (GitHub refuses a very large one)
    pub diff_error: Option<String>,
    /// the folder it was read from is a checkout of this repository
    pub here: bool,
}

#[derive(Deserialize)]
struct ViewJson {
    number: u64,
    title: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    author: Option<Login>,
    #[serde(default)]
    state: String,
    #[serde(default, rename = "isDraft")]
    is_draft: bool,
    #[serde(default, rename = "reviewDecision")]
    review_decision: Option<String>,
    #[serde(default, rename = "headRefName")]
    head: String,
    #[serde(default, rename = "headRefOid")]
    head_oid: String,
    #[serde(default, rename = "baseRefName")]
    base: String,
    url: String,
    #[serde(default)]
    additions: u64,
    #[serde(default)]
    deletions: u64,
    #[serde(default, rename = "changedFiles")]
    changed_files: u64,
    #[serde(default)]
    mergeable: Option<String>,
    #[serde(default, rename = "mergeStateStatus")]
    merge_state: Option<String>,
    #[serde(default, rename = "isCrossRepository")]
    cross: bool,
}

pub fn parse_view(json: &str) -> Option<PrDetail> {
    let v: ViewJson = serde_json::from_str(json).ok()?;
    Some(PrDetail {
        number: v.number,
        title: visible(&v.title),
        body: visible(&v.body).chars().take(MAX_BODY).collect(),
        author: v.author.unwrap_or_default().login,
        state: v.state,
        draft: v.is_draft,
        review_decision: v.review_decision.unwrap_or_default(),
        head: v.head,
        head_oid: v.head_oid,
        base: v.base,
        url: v.url,
        additions: v.additions,
        deletions: v.deletions,
        changed_files: v.changed_files,
        mergeable: v.mergeable.unwrap_or_default(),
        merge_state: v.merge_state.unwrap_or_default(),
        cross: v.cross,
        ..Default::default()
    })
}

pub fn detail(dir: &Path, repo: &str, number: u64) -> Result<PrDetail, GhError> {
    if !plain_repo(repo) {
        return Err(GhError::Failed("not a repository".into()));
    }
    let n = number.to_string();
    let fields = "number,title,body,author,state,isDraft,reviewDecision,headRefName,headRefOid,baseRefName,url,additions,deletions,changedFiles,mergeable,mergeStateStatus,isCrossRepository";
    // three reads that don't wait for each other: the page opens as soon as
    // the slowest one is in
    let (view, checks, diff) = std::thread::scope(|s| {
        let checks = s.spawn(|| crate::github::pr_checks(dir, Some(repo), Some(number)));
        let diff = s.spawn(|| gh_ok(dir, Some(repo), &["pr", "diff", &n, "--color=never"], READ, "gh pr diff"));
        let view = gh_ok(dir, Some(repo), &["pr", "view", &n, "--json", fields], READ, "gh pr view");
        (view, checks.join(), diff.join())
    });
    let mut d = parse_view(&view?.stdout).ok_or_else(|| GhError::Failed("gh printed no pull request".into()))?;
    match checks {
        Ok(Ok(list)) => d.checks = list.into_iter().map(shown_check).collect(),
        Ok(Err(e)) => d.checks_error = Some(e.message()),
        Err(_) => d.checks_error = Some("the checks couldn't be read".into()),
    }
    match diff {
        Ok(Ok(diff)) => (d.diff, d.diff_cut) = cut_diff(diff.stdout),
        Ok(Err(e)) => d.diff_error = Some(e.message()),
        Err(_) => d.diff_error = Some("the diff couldn't be read".into()),
    }
    // GitHub works out whether it merges only once somebody asks: that read
    // was the first ask, so an open one without an answer is asked again
    if d.state == "OPEN" && d.mergeable == "UNKNOWN" {
        if let Some(v) = gh_ok(dir, Some(repo), &["pr", "view", &n, "--json", MERGE_FIELDS], READ, "gh pr view").ok().and_then(|o| parse_view(&o.stdout)) {
            (d.mergeable, d.merge_state) = (v.mergeable, v.merge_state);
        }
    }
    d.here = pr_remote(&remotes(dir), "", repo).is_some();
    Ok(d)
}

/// what `parse_view` can't do without, and the merge state
const MERGE_FIELDS: &str = "number,title,url,mergeable,mergeStateStatus";

/// A check's words come from whoever wrote the workflow: without the
/// characters that hide or reorder text.
fn shown_check(c: Check) -> Check {
    Check { name: visible(&c.name), workflow: visible(&c.workflow), description: visible(&c.description), ..c }
}

/// At most `MAX_DIFF` characters of a diff, ending at a whole line.
fn cut_diff(diff: String) -> (String, bool) {
    let Some((at, _)) = diff.char_indices().nth(MAX_DIFF) else { return (diff, false) };
    let end = diff[..at].rfind('\n').map_or(at, |i| i + 1);
    (diff[..end].to_string(), true)
}

/// "approve" | "request-changes" | "comment" → the gh flag; the text is one
/// argument (needed for the last two).
pub fn review_args(kind: &str, body: &str) -> Option<Vec<String>> {
    let flag = match kind {
        "approve" => "--approve",
        "request-changes" => "--request-changes",
        "comment" => "--comment",
        _ => return None,
    };
    let body = body.trim();
    if kind != "approve" && body.is_empty() {
        return None;
    }
    let mut v = vec![flag.to_string()];
    if !body.is_empty() {
        v.push("--body".into());
        v.push(body.chars().take(MAX_BODY).collect());
    }
    Some(v)
}

/// Sends a review of what the person read: `gh pr review` goes to whatever
/// the pull request's newest commit is by then, so one that isn't `head` (the
/// commit the page was read at) sends nothing: `pr:head-moved`.
pub fn review(dir: &Path, repo: &str, number: u64, kind: &str, body: &str, head: &str) -> Result<(), String> {
    if !plain_repo(repo) {
        return Err("not a repository".into());
    }
    let mut gh = |args: &[String], limit: Duration| {
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        gh_ok(dir, Some(repo), &argv, limit, "gh pr review").map(|o| o.stdout)
    };
    review_with(&mut gh, number, kind, body, head)
}

fn review_with(gh: &mut impl FnMut(&[String], Duration) -> Result<String, GhError>, number: u64, kind: &str, body: &str, head: &str) -> Result<(), String> {
    let args = review_args(kind, body).ok_or("a review that requests changes or comments needs a text")?;
    let n = number.to_string();
    let words = |w: &[&str]| w.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let now = gh(&words(&["pr", "view", &n, "--json", "headRefOid"]), READ).map_err(GhError::into_command_error)?;
    let now: serde_json::Value = serde_json::from_str(&now).map_err(|_| "gh printed no pull request")?;
    if head.is_empty() || s_at(&now, "headRefOid") != head {
        return Err("pr:head-moved".into());
    }
    let mut argv = words(&["pr", "review", &n]);
    argv.extend(args);
    gh(&argv, WRITE).map(|_| ()).map_err(GhError::into_command_error)
}

/* ------------------------------------------------------ review threads */

/// characters of one comment of a review thread
const THREAD_TEXT: usize = 6_000;
/// comments of one thread that are kept (the query reads as many)
const COMMENTS_MAX: usize = 50;

const THREADS_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){totalCount nodes{id isResolved isOutdated path line originalLine startLine originalStartLine viewerCanReply viewerCanResolve viewerCanUnresolve comments(first:50){totalCount nodes{author{login} body url createdAt state}}}}}}}";
/// where a thread lives: checked before anything is written to it
const THREAD_HOME_QUERY: &str = "query($thread:ID!){node(id:$thread){... on PullRequestReviewThread{pullRequest{number repository{nameWithOwner}}}}}";
const REPLY_MUTATION: &str = "mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{url state}}}";
const RESOLVE_MUTATION: &str = "mutation($thread:ID!){resolveReviewThread(input:{threadId:$thread}){thread{isResolved}}}";
const UNRESOLVE_MUTATION: &str = "mutation($thread:ID!){unresolveReviewThread(input:{threadId:$thread}){thread{isResolved}}}";

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ThreadComment {
    pub author: String,
    pub body: String,
    pub url: String,
    pub created_at: String,
    /// still in its author's review that isn't submitted: only that person
    /// sees it (GitHub lists the viewer's own drafts in the thread)
    pub pending: bool,
}

/// A review thread of a pull request in the inbox, resolved ones too.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct InboxThread {
    /// GitHub's node id, what a reply or a resolve names
    pub id: String,
    pub path: String,
    pub line: Option<u64>,
    pub start_line: Option<u64>,
    pub resolved: bool,
    pub outdated: bool,
    pub comments: Vec<ThreadComment>,
    /// every comment of the thread (more than `comments` holds when long)
    pub total: u64,
    pub can_reply: bool,
    pub can_resolve: bool,
    pub can_unresolve: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct PrThreads {
    pub threads: Vec<InboxThread>,
    /// the pull request has more threads than were read
    pub more: bool,
}

/// A GraphQL node id as GitHub prints them (`PRRT_kwDO…`, older base64 ones
/// with `=`): nothing else is sent as a thread.
pub fn thread_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 200 && id.chars().all(|c| c.is_ascii_alphanumeric() || "_-=".contains(c))
}

/// `gh api graphql` with the query and its variables: text always as a raw
/// field (`-f`: never read as `@file`, a number or a placeholder), the
/// numbers made here as typed ones (`-F`).
fn graphql_args(query: &str, text: &[(&str, &str)], ints: &[(&str, u64)]) -> Vec<String> {
    let mut v = vec!["api".to_string(), "graphql".into(), "-f".into(), format!("query={query}")];
    for (k, s) in text {
        v.push("-f".into());
        v.push(format!("{k}={s}"));
    }
    for (k, n) in ints {
        v.push("-F".into());
        v.push(format!("{k}={n}"));
    }
    v
}

fn s_at<'a>(v: &'a serde_json::Value, key: &str) -> &'a str {
    v.get(key).and_then(serde_json::Value::as_str).unwrap_or("")
}

/// The threads of `gh api graphql`'s answer to `THREADS_QUERY`: open ones
/// first, then by file and line. Text loses its hiding characters and HTML
/// comments (what the page shows, `github::clean_body`).
pub fn parse_threads(json: &str) -> Option<PrThreads> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let rt = v.pointer("/data/repository/pullRequest/reviewThreads")?;
    let nodes = rt.get("nodes").and_then(serde_json::Value::as_array)?;
    let mut threads: Vec<InboxThread> = Vec::new();
    for t in nodes {
        let id = s_at(t, "id");
        let path = visible(s_at(t, "path"));
        if !thread_id_ok(id) || path.is_empty() {
            continue;
        }
        let flag = |k: &str| t.get(k).and_then(serde_json::Value::as_bool).unwrap_or(false);
        let num = |k: &str| t.get(k).and_then(serde_json::Value::as_u64);
        let comments: Vec<ThreadComment> = t
            .pointer("/comments/nodes")
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .take(COMMENTS_MAX)
            .map(|c| ThreadComment {
                author: c.pointer("/author/login").and_then(serde_json::Value::as_str).filter(|l| !l.is_empty()).unwrap_or("ghost").to_string(),
                body: visible(&crate::github::clean_body(s_at(c, "body"), THREAD_TEXT)),
                url: s_at(c, "url").to_string(),
                created_at: s_at(c, "createdAt").to_string(),
                pending: s_at(c, "state") == "PENDING",
            })
            .collect();
        if comments.is_empty() {
            continue;
        }
        let total = t.pointer("/comments/totalCount").and_then(serde_json::Value::as_u64).unwrap_or(0).max(comments.len() as u64);
        // an outdated thread has no place in the current diff: both ends
        // come from the diff it was written on
        let (line, start_line) = match num("line") {
            Some(l) => (Some(l), num("startLine")),
            None => (num("originalLine"), num("originalStartLine")),
        };
        threads.push(InboxThread {
            id: id.to_string(),
            path,
            line,
            start_line,
            resolved: flag("isResolved"),
            outdated: flag("isOutdated"),
            total,
            comments,
            can_reply: flag("viewerCanReply"),
            can_resolve: flag("viewerCanResolve"),
            can_unresolve: flag("viewerCanUnresolve"),
        });
    }
    threads.sort_by(|a, b| a.resolved.cmp(&b.resolved).then_with(|| a.path.cmp(&b.path)).then(a.line.cmp(&b.line)));
    let total = rt.get("totalCount").and_then(serde_json::Value::as_u64).unwrap_or(nodes.len() as u64);
    Some(PrThreads { more: total > nodes.len() as u64, threads })
}

/// What runs gh: (argv, time cap) → stdout of a call that succeeded. The
/// tests hand in answers written by hand in the schema's shape.
type Gh<'a> = &'a mut dyn FnMut(&[String], Duration) -> Result<String, GhError>;

fn gh_in(dir: &Path) -> impl FnMut(&[String], Duration) -> Result<String, GhError> + '_ {
    move |args, timeout| {
        let argv: Vec<&str> = args.iter().map(String::as_str).collect();
        gh_ok(dir, None, &argv, timeout, "gh api graphql").map(|o| o.stdout)
    }
}

fn threads_with(gh: Gh, repo: &str, number: u64) -> Result<PrThreads, GhError> {
    let (owner, name) = repo.split_once('/').filter(|_| plain_repo(repo)).ok_or_else(|| GhError::Failed("not a repository".into()))?;
    let out = gh(&graphql_args(THREADS_QUERY, &[("owner", owner), ("name", name)], &[("number", number)]), READ)?;
    parse_threads(&out).ok_or_else(|| GhError::Failed("GitHub's answer had no pull request".into()))
}

/// The review threads of `repo`#`number`, resolved ones too.
pub fn threads(dir: &Path, repo: &str, number: u64) -> Result<PrThreads, GhError> {
    threads_with(&mut gh_in(dir), repo, number)
}

/// (owner/name, number) of the pull request a thread is on
pub fn parse_thread_home(json: &str) -> Option<(String, u64)> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let pr = v.pointer("/data/node/pullRequest")?;
    let repo = pr.pointer("/repository/nameWithOwner").and_then(serde_json::Value::as_str)?;
    Some((repo.to_string(), pr.get("number").and_then(serde_json::Value::as_u64)?))
}

/// A write names a thread by its id alone; the confirm dialog named a
/// repository and a number. The thread must be on that pull request, else
/// nothing is written (`pr:thread-elsewhere`).
fn check_thread(gh: Gh, repo: &str, number: u64, thread: &str) -> Result<(), String> {
    if !plain_repo(repo) {
        return Err("not a repository".into());
    }
    if !thread_id_ok(thread) {
        return Err("pr:thread-elsewhere".into());
    }
    let out = gh(&graphql_args(THREAD_HOME_QUERY, &[("thread", thread)], &[]), READ).map_err(GhError::into_command_error)?;
    match parse_thread_home(&out) {
        Some((r, n)) if r.eq_ignore_ascii_case(repo) && n == number => Ok(()),
        _ => Err("pr:thread-elsewhere".into()),
    }
}

/// The reply `addPullRequestReviewThreadReply` made: its address, and
/// whether it is only a draft (`state` PENDING: GitHub put it into the
/// person's own pending review on that pull request, which nobody else sees
/// until that review is submitted).
pub fn parse_reply(json: &str) -> Option<(String, bool)> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let c = v.pointer("/data/addPullRequestReviewThreadReply/comment")?;
    let url = c.get("url").and_then(serde_json::Value::as_str)?.to_string();
    Some((url, s_at(c, "state").eq_ignore_ascii_case("PENDING")))
}

/// The thread's state after `resolveReviewThread` / `unresolveReviewThread`
pub fn parse_resolved(json: &str, resolve: bool) -> Option<bool> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let key = if resolve { "/data/resolveReviewThread/thread/isResolved" } else { "/data/unresolveReviewThread/thread/isResolved" };
    v.pointer(key).and_then(serde_json::Value::as_bool)
}

fn reply_with(gh: Gh, repo: &str, number: u64, thread: &str, body: &str) -> Result<String, String> {
    let body: String = body.trim().chars().take(MAX_BODY).collect();
    if body.is_empty() {
        return Err("a reply needs a text".into());
    }
    check_thread(gh, repo, number, thread)?;
    let out = gh(&graphql_args(REPLY_MUTATION, &[("thread", thread), ("body", &body)], &[]), WRITE).map_err(GhError::into_command_error)?;
    match parse_reply(&out) {
        // written, but into the person's pending review: not posted yet, and
        // never told as sent (`pri.thread.pending`)
        Some((_, true)) => Err("pr:reply-pending".into()),
        Some((url, false)) => Ok(url),
        None => Err("GitHub's answer had no reply".into()),
    }
}

/// Replies to a review thread of `repo`#`number`: the person's click, after
/// the confirm dialog naming both. Answers the reply's address.
pub fn reply(dir: &Path, repo: &str, number: u64, thread: &str, body: &str) -> Result<String, String> {
    reply_with(&mut gh_in(dir), repo, number, thread, body)
}

fn resolve_with(gh: Gh, repo: &str, number: u64, thread: &str, resolve: bool) -> Result<(), String> {
    check_thread(gh, repo, number, thread)?;
    let q = if resolve { RESOLVE_MUTATION } else { UNRESOLVE_MUTATION };
    let out = gh(&graphql_args(q, &[("thread", thread)], &[]), WRITE).map_err(GhError::into_command_error)?;
    match parse_resolved(&out, resolve) {
        Some(r) if r == resolve => Ok(()),
        _ => Err("GitHub didn't change the thread".into()),
    }
}

/// Resolves (or opens again) a review thread of `repo`#`number`: the
/// person's click, after the confirm dialog.
pub fn set_resolved(dir: &Path, repo: &str, number: u64, thread: &str, resolve: bool) -> Result<(), String> {
    resolve_with(&mut gh_in(dir), repo, number, thread, resolve)
}

/// Fetches a pull request's head into `refs/remotes/origin/pr/<n>` of the
/// repository holding `dir` (only when it is that pull request's repository),
/// from the remote whose URL is that repository (`upstream` in a fork
/// checkout, else `origin`), and answers that ref for a branch folder to
/// start from.
///
/// The repository's own hooks and command config (`core.sshCommand`, a
/// credential helper, `url.*.insteadOf`…) run with a fetch, and an agent
/// can write `.git`: asked first, like a commit or a push (`allow`: see
/// `gitops::check_consent`).
///
/// A remote's URL is the repository's own data too (an agent can point one
/// at another host with the same `owner/name` path), so what was fetched
/// must be the commit GitHub names as the pull request's head
/// (`headRefOid`), else the ref is deleted and nothing starts from it.
/// The answer carries that commit (`oid`) next to the
/// ref (`base`): the branch folder starts from the commit itself, so moving
/// the ref after this check changes nothing (`gitops::worktree_add_at`), and
/// both the check and the checkout ignore `refs/replace/*`, which would
/// otherwise swap another commit's files in under the same oid.
pub fn fetch_head(dir: &Path, repo: &str, number: u64, allow: Option<&str>) -> Result<PrHead, String> {
    if !plain_repo(repo) {
        return Err("not a repository".into());
    }
    crate::gitops::check_consent(dir, crate::gitops::GitAction::Fetch, allow)?;
    let here = gh_ok(dir, None, &["repo", "view", "--json", "nameWithOwner,url", "--jq", r#".nameWithOwner + " " + .url"#], READ, "gh repo view")
        .map_err(GhError::into_command_error)?;
    let (name, url) = here.stdout.trim().split_once(' ').unwrap_or((here.stdout.trim(), ""));
    if !name.eq_ignore_ascii_case(repo) {
        return Err(format!("pr:other-repo:{name}"));
    }
    let host = crate::gitops::web_url(url).and_then(|(web, _)| web.strip_prefix("https://").and_then(|r| r.split_once('/')).map(|(h, _)| h.to_string())).unwrap_or_default();
    let remote = pr_remote(&remotes(dir), &host, repo).unwrap_or_else(|| "origin".into());
    let target = format!("refs/remotes/origin/pr/{number}");
    let spec = format!("+pull/{number}/head:{target}");
    let o = crate::gitops::git(dir, &["fetch", "--no-tags", &remote, &spec], WRITE)?;
    if !o.ok {
        return Err(o.error("git fetch"));
    }
    let n = number.to_string();
    let head = gh_ok(dir, Some(repo), &["pr", "view", &n, "--json", "headRefOid", "--jq", ".headRefOid"], READ, "gh pr view");
    let head = match head {
        Ok(h) => h.stdout.trim().to_string(),
        Err(e) => {
            drop_ref(dir, &target);
            return Err(e.into_command_error());
        }
    };
    let oid = check_head(dir, &target, &head)?;
    Ok(PrHead { base: target, oid })
}

/// What "Work on this pull request" starts a branch folder from: the ref
/// (`refs/remotes/origin/pr/<n>`, what the folder names as its base) and the
/// commit GitHub named, which the folder is pinned to
/// (`WorktreeOptions::pin`).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PrHead {
    pub base: String,
    pub oid: String,
}

/// `target` names `want` (GitHub's head commit), with replace refs ignored:
/// the commit, lowercase. Else the ref is deleted and the answer is
/// `pr:head-mismatch`.
fn check_head(dir: &Path, target: &str, want: &str) -> Result<String, String> {
    let peeled = format!("{target}^{{commit}}");
    let got = crate::gitops::git(dir, &["--no-replace-objects", "rev-parse", "--verify", "--quiet", &peeled], READ)
        .ok()
        .filter(|o| o.ok)
        .map(|o| o.stdout.trim().to_string());
    if crate::gitops::full_oid(want) && got.is_some_and(|g| g.eq_ignore_ascii_case(want)) {
        return Ok(want.to_ascii_lowercase());
    }
    drop_ref(dir, target);
    Err("pr:head-mismatch".into())
}

fn drop_ref(dir: &Path, target: &str) {
    let _ = crate::gitops::git(dir, &["update-ref", "-d", target], READ);
}

/// The folder's remotes as (name, URL), in `git remote`'s order. Read
/// failures give fewer (or no) rows: the caller then falls back to `origin`.
fn remotes(dir: &Path) -> Vec<(String, String)> {
    let Ok(o) = crate::gitops::git(dir, &["remote"], READ) else { return Vec::new() };
    if !o.ok {
        return Vec::new();
    }
    o.stdout
        .lines()
        .map(str::trim)
        .filter(|n| !n.is_empty() && !n.starts_with('-'))
        .filter_map(|name| {
            let u = crate::gitops::git(dir, &["remote", "get-url", name], READ).ok().filter(|u| u.ok)?;
            Some((name.to_string(), u.stdout.trim().to_string()))
        })
        .collect()
}

/// The remote that IS `repo` (`owner/name`): in a fork checkout `origin` is the
/// person's fork and the pull request's `pull/N/head` lives on `upstream`
/// (the one `gh repo view` resolved). `origin` wins when it matches too; the
/// remote's own URL (ssh or https) is kept, so its credentials are used.
/// A remote on `host` (GitHub's, from `gh repo view`) comes before one that
/// only has the path (an ssh host alias like `git@gh-work:o/r` has no host to
/// compare; `fetch_head` checks the commit either way).
fn pr_remote(remotes: &[(String, String)], host: &str, repo: &str) -> Option<String> {
    let parts = |url: &str| {
        crate::gitops::web_url(url).and_then(|(web, _)| web.strip_prefix("https://").and_then(|r| r.split_once('/')).map(|(h, p)| (h.to_string(), p.to_string())))
    };
    let on_host = |h: &str| !host.is_empty() && (h.eq_ignore_ascii_case(host) || h.eq_ignore_ascii_case(&format!("ssh.{host}")));
    let is_repo = |url: &str, strict: bool| parts(url).is_some_and(|(h, p)| p.eq_ignore_ascii_case(repo) && (!strict || on_host(&h)));
    [true, false].into_iter().find_map(|strict| {
        let matching = || remotes.iter().filter(move |(_, u)| is_repo(u, strict));
        matching().find(|(n, _)| n == "origin").or_else(|| matching().next()).map(|(n, _)| n.clone())
    })
}

#[cfg(test)]
#[path = "pr_inbox_gql.rs"]
mod gql;

#[cfg(test)]
mod tests {
    use super::*;

    /// A fork's pull request says so
    #[test]
    fn a_forks_pull_request_says_so() {
        let base = r#"{"number":3,"title":"t","url":"u"}"#;
        assert!(!parse_view(base).unwrap().cross);
        assert!(parse_view(r#"{"number":3,"title":"t","url":"u","isCrossRepository":true}"#).unwrap().cross);
    }

    /// A fetch in a repository whose own config names
    /// a program is asked about first, before gh or git runs anything
    #[cfg(unix)]
    #[test]
    fn a_fetch_asks_before_the_repositorys_programs_run() {
        let dir = std::env::temp_dir().join(format!("renviel-g4-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let g = |args: &[&str]| assert!(std::process::Command::new("git").args(args).current_dir(&dir).status().unwrap().success());
        g(&["init", "-q", "-b", "main"]);
        let marker = dir.join("ran");
        g(&["config", "core.sshCommand", &format!("touch {}; ssh", marker.display())]);
        let e = fetch_head(&dir, "cli/cli", 1, None).unwrap_err();
        assert!(e.starts_with(crate::gitops::CONSENT_ERR), "{e}");
        assert!(e.contains("\"action\":\"fetch\""), "{e}");
        assert!(!marker.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_rows_are_read() {
        let json = r#"[{"author":{"login":"octo"},"isDraft":false,"number":42,"repository":{"name":"cli","nameWithOwner":"cli/cli"},"title":"Fix \u200bthe thing","updatedAt":"2026-10-20T10:00:00Z","url":"https://github.com/cli/cli/pull/42"},
                       {"author":{"login":"me"},"isDraft":true,"number":7,"title":"Draft","updatedAt":"","url":"https://github.com/me/app/pull/7"}]"#;
        let r = parse_rows(json).unwrap();
        assert_eq!((r[0].repo.as_str(), r[0].number, r[0].title.as_str()), ("cli/cli", 42, "Fix the thing"));
        assert_eq!((r[1].repo.as_str(), r[1].draft), ("me/app", true));
    }

    #[test]
    fn a_pull_request_and_its_merge_state_are_read() {
        let json = r#"{"number":5,"title":"T","body":"B","author":{"login":"a"},"state":"OPEN","isDraft":false,"reviewDecision":"","headRefName":"f","baseRefName":"main","url":"https://github.com/o/r/pull/5","additions":3,"deletions":1,"changedFiles":2,"mergeable":"CONFLICTING","mergeStateStatus":"DIRTY"}"#;
        let d = parse_view(json).unwrap();
        assert_eq!((d.number, d.head.as_str(), d.base.as_str(), d.changed_files), (5, "f", "main", 2));
        assert_eq!((d.mergeable.as_str(), d.merge_state.as_str()), ("CONFLICTING", "DIRTY"));
        // a check's name is somebody else's text
        let c = Check { name: "bu\u{202e}ild".into(), workflow: "C\u{200b}I".into(), state: "FAILURE".into(), bucket: "fail".into(), link: "l".into(), description: "x\u{feff}".into(), started_at: None, completed_at: None };
        let c = shown_check(c);
        assert_eq!((c.name.as_str(), c.workflow.as_str(), c.description.as_str(), c.bucket.as_str()), ("build", "CI", "x", "fail"));
    }

    /// A long diff ends at a whole line, whatever its characters weigh
    #[test]
    fn a_long_diff_is_cut_at_a_line() {
        assert_eq!(cut_diff("+a\n+b\n".into()), ("+a\n+b\n".to_string(), false));
        let line = "+ğüş\n";
        let (d, cut) = cut_diff(line.repeat(MAX_DIFF / 5 + 10));
        assert!(cut && d.ends_with('\n') && d.chars().count() <= MAX_DIFF);
        assert_eq!(d.len() % line.len(), 0);
        // bytes over the limit, characters under it: whole
        assert!(!cut_diff("ğ".repeat(MAX_DIFF - 1)).1);
    }

    #[test]
    fn reviews_and_repositories_are_checked() {
        assert_eq!(review_args("approve", "").unwrap(), ["--approve"]);
        assert_eq!(review_args("comment", " looks fine ").unwrap(), ["--comment", "--body", "looks fine"]);
        assert!(review_args("comment", "  ").is_none());
        assert!(review_args("merge", "x").is_none());
        assert!(plain_repo("cli/cli") && plain_repo("my-org/app.web"));
        for bad in ["cli", "a/b/c", "-x/y", "a /b", "a/"] {
            assert!(!plain_repo(bad), "{bad}");
        }
        assert_eq!(repo_of_url("https://github.com/o/r/pull/1").as_deref(), Some("o/r"));
    }

    #[test]
    fn the_pull_requests_own_remote_is_fetched() {
        let r = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        // `gh repo fork --clone`: origin = the fork, upstream = the base.
        let fork = r(&[("origin", "git@github.com:me/cli.git"), ("upstream", "https://github.com/cli/cli.git")]);
        let gh = "github.com";
        assert_eq!(pr_remote(&fork, gh, "cli/cli").as_deref(), Some("upstream"));
        assert_eq!(pr_remote(&fork, gh, "Me/CLI").as_deref(), Some("origin"));
        // origin wins when both name the repository.
        let both = r(&[("mirror", "ssh://git@github.com:22/cli/cli"), ("origin", "https://github.com/cli/cli")]);
        assert_eq!(pr_remote(&both, gh, "cli/cli").as_deref(), Some("origin"));
        // nothing matches: the caller keeps origin.
        assert_eq!(pr_remote(&fork, gh, "other/repo"), None);
        assert_eq!(pr_remote(&[], gh, "cli/cli"), None);
        // an ssh host alias still matches by its path
        assert_eq!(pr_remote(&r(&[("origin", "git@gh-work:cli/cli.git")]), gh, "cli/cli").as_deref(), Some("origin"));
    }

    /// Another host with the same owner/name path isn't the
    /// pull request's repository
    #[test]
    fn a_remote_on_another_host_isnt_the_pull_requests() {
        let r = |v: &[(&str, &str)]| v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect::<Vec<_>>();
        let planted = r(&[("aaa", "https://attacker.example/cli/cli"), ("origin", "git@github.com:me/cli.git"), ("upstream", "https://github.com/cli/cli.git")]);
        assert_eq!(pr_remote(&planted, "github.com", "cli/cli").as_deref(), Some("upstream"));
        let moved = r(&[("origin", "https://attacker.example/cli/cli"), ("gh", "git@ssh.github.com:cli/cli.git")]);
        assert_eq!(pr_remote(&moved, "github.com", "cli/cli").as_deref(), Some("gh"));
    }

    /// A fetched head that isn't GitHub's `headRefOid` is
    /// deleted and refused, whichever remote served it
    #[cfg(unix)]
    #[test]
    fn a_fetched_head_github_didnt_name_is_dropped() {
        let dir = std::env::temp_dir().join(format!("renviel-prhead-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let g = |args: &[&str]| {
            let o = std::process::Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).current_dir(&dir).output().unwrap();
            assert!(o.status.success(), "{o:?}");
            String::from_utf8_lossy(&o.stdout).trim().to_string()
        };
        g(&["init", "-q", "-b", "main"]);
        g(&["commit", "-q", "--allow-empty", "-m", "github's head"]);
        let real = g(&["rev-parse", "HEAD"]);
        g(&["commit", "-q", "--allow-empty", "-m", "planted"]);
        let planted = g(&["rev-parse", "HEAD"]);
        let target = "refs/remotes/origin/pr/1";
        g(&["update-ref", target, &planted]);
        assert_eq!(check_head(&dir, target, &real).unwrap_err(), "pr:head-mismatch");
        assert!(std::process::Command::new("git").args(["rev-parse", "--verify", "--quiet", target]).current_dir(&dir).output().unwrap().stdout.is_empty(), "ref deleted");
        g(&["update-ref", target, &real]);
        assert_eq!(check_head(&dir, target, &real).unwrap(), real);
        assert_eq!(check_head(&dir, target, &real.to_uppercase()).unwrap(), real);
        // gh printed nothing usable: refused too
        g(&["update-ref", target, &real]);
        assert!(check_head(&dir, target, "").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // `gh api graphql` answers written by hand, not recorded from GitHub
    // (`real_gh_review_threads` prints real ones to paste here). Each one is
    // checked against its query and an excerpt of GitHub's public schema by
    // `answers_have_the_shape_githubs_schema_gives` (`pr_inbox_gql.rs`).
    const THREADS: &str = r#"{"data":{"repository":{"pullRequest":{"reviewThreads":{"totalCount":5,"nodes":[
 {"id":"PRRT_kwDOAbc123","isResolved":true,"isOutdated":false,"path":"done.go","line":1,"originalLine":1,"startLine":null,"originalStartLine":null,"viewerCanReply":true,"viewerCanResolve":false,"viewerCanUnresolve":true,
  "comments":{"totalCount":1,"nodes":[{"author":{"login":"a"},"body":"fixed","url":"https://github.com/o/r/pull/5#discussion_r3","createdAt":"2026-09-15T01:00:00Z","state":"SUBMITTED"}]}},
 {"id":"PRRT_kwDOAbc124","isResolved":false,"isOutdated":false,"path":"internal/flock/flock.go","line":32,"originalLine":32,"startLine":30,"originalStartLine":30,"viewerCanReply":true,"viewerCanResolve":true,"viewerCanUnresolve":false,
  "comments":{"totalCount":3,"nodes":[{"author":{"login":"copilot-pull-request-reviewer"},"body":"Lock attempts TryLock\u200b before observing ctx.<!-- hidden -->","url":"https://github.com/o/r/pull/5#discussion_r1","createdAt":"2026-09-15T01:33:17Z","state":"SUBMITTED"},
                                      {"author":null,"body":"Good catch, will fix.","url":"https://github.com/o/r/pull/5#discussion_r2","createdAt":"2026-09-15T02:00:00Z","state":"PENDING"}]}},
 {"id":"PRRT_kwDOAbc125","isResolved":false,"isOutdated":true,"path":"old.go","line":null,"originalLine":7,"startLine":null,"originalStartLine":5,"viewerCanReply":false,"viewerCanResolve":false,"viewerCanUnresolve":false,
  "comments":{"totalCount":1,"nodes":[{"author":{"login":"b"},"body":"stale","url":"u","createdAt":"","state":"SUBMITTED"}]}},
 {"id":"bad id; rm","isResolved":false,"isOutdated":false,"path":"x.go","line":1,"originalLine":1,"startLine":null,"originalStartLine":null,"viewerCanReply":true,"viewerCanResolve":true,"viewerCanUnresolve":false,
  "comments":{"totalCount":1,"nodes":[{"author":{"login":"c"},"body":"x","url":"u","createdAt":"","state":"SUBMITTED"}]}}
]}}}}}"#;

    #[test]
    fn review_threads_are_read_open_ones_first() {
        let p = parse_threads(THREADS).unwrap();
        let t: Vec<(&str, bool, bool)> = p.threads.iter().map(|t| (t.path.as_str(), t.resolved, t.outdated)).collect();
        // open first (by file), the resolved one last; an id that isn't one is skipped
        assert_eq!(t, [("internal/flock/flock.go", false, false), ("old.go", false, true), ("done.go", true, false)]);
        let f = &p.threads[0];
        assert_eq!((f.id.as_str(), f.line, f.start_line, f.total), ("PRRT_kwDOAbc124", Some(32), Some(30), 3));
        // hiding characters and HTML comments go; a deleted account is "ghost"
        assert_eq!(f.comments[0].body, "Lock attempts TryLock before observing ctx.");
        assert_eq!((f.comments[1].author.as_str(), f.comments[1].body.as_str()), ("ghost", "Good catch, will fix."));
        // the viewer's own draft (a review not submitted yet) is told apart
        assert!(!f.comments[0].pending && f.comments[1].pending);
        assert!(THREADS_QUERY.contains("createdAt state}"));
        assert!(f.can_reply && f.can_resolve && !f.can_unresolve);
        // an outdated thread keeps its original lines, both ends
        assert_eq!((p.threads[1].start_line, p.threads[1].line), (Some(5), Some(7)));
        assert!(p.threads[2].can_unresolve && !p.threads[2].can_resolve);
        // 5 threads on GitHub, 4 read
        assert!(p.more);
        assert!(parse_threads(r#"{"data":{"repository":{"pullRequest":null}}}"#).is_none());
        assert!(parse_threads("").is_none());
    }

    /// every argv a fake gh was called with
    type Calls = std::rc::Rc<std::cell::RefCell<Vec<Vec<String>>>>;

    /// A fake gh: answers in order, records each argv.
    fn fake(answers: Vec<Result<&'static str, GhError>>) -> (Calls, impl FnMut(&[String], Duration) -> Result<String, GhError>) {
        let log = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
        let l = log.clone();
        let mut a = answers.into_iter();
        (log, move |args: &[String], _| {
            l.borrow_mut().push(args.to_vec());
            a.next().expect("an unexpected gh call").map(str::to_string)
        })
    }

    const HOME: &str = r#"{"data":{"node":{"pullRequest":{"number":5,"repository":{"nameWithOwner":"o/r"}}}}}"#;
    /// threads of another pull request, another repository, and an id that is no thread
    const HOMES_ELSEWHERE: [&str; 3] = [
        r#"{"data":{"node":{"pullRequest":{"number":6,"repository":{"nameWithOwner":"o/r"}}}}}"#,
        r#"{"data":{"node":{"pullRequest":{"number":5,"repository":{"nameWithOwner":"x/r"}}}}}"#,
        r#"{"data":{"node":{}}}"#,
    ];
    const RESOLVED: &str = r#"{"data":{"resolveReviewThread":{"thread":{"isResolved":true}}}}"#;
    const NOT_RESOLVED: &str = r#"{"data":{"resolveReviewThread":{"thread":{"isResolved":false}}}}"#;
    const UNRESOLVED: &str = r#"{"data":{"unresolveReviewThread":{"thread":{"isResolved":false}}}}"#;
    const NO_COMMENT: &str = r#"{"data":{"addPullRequestReviewThreadReply":{"comment":null}}}"#;
    const REPLIED: &str = r#"{"data":{"addPullRequestReviewThreadReply":{"comment":{"url":"https://github.com/o/r/pull/5#discussion_r9","state":"SUBMITTED"}}}}"#;
    /// the reply went into the person's own pending review on that pull request
    const REPLIED_PENDING: &str = r#"{"data":{"addPullRequestReviewThreadReply":{"comment":{"url":"https://github.com/o/r/pull/5#discussion_r9","state":"PENDING"}}}}"#;

    #[test]
    fn a_review_goes_only_to_the_commit_that_was_read() {
        let (log, mut gh) = fake(vec![Ok(r#"{"headRefOid":"abc"}"#), Ok("")]);
        assert_eq!(review_with(&mut gh, 5, "approve", " fine ", "abc"), Ok(()));
        assert_eq!(log.borrow()[1], ["pr", "review", "5", "--approve", "--body", "fine"]);
        // the author pushed since, or the page was read without one: nothing is sent
        for head in ["abd", ""] {
            let (log, mut gh) = fake(vec![Ok(r#"{"headRefOid":"abc"}"#)]);
            assert_eq!(review_with(&mut gh, 5, "approve", "", head), Err("pr:head-moved".into()));
            assert_eq!(log.borrow().len(), 1);
        }
    }

    #[test]
    fn a_reply_is_checked_against_the_pull_request_then_sent_as_raw_text() {
        let (log, mut gh) = fake(vec![Ok(HOME), Ok(REPLIED)]);
        // text that `-F` would read as a file, a number or a placeholder
        let body = " @/etc/passwd\nsee {owner}: a=b ";
        assert_eq!(reply_with(&mut gh, "O/R", 5, "PRRT_kwDOAbc124", body).unwrap(), "https://github.com/o/r/pull/5#discussion_r9");
        let calls = log.borrow();
        assert_eq!(calls.len(), 2);
        assert!(calls[0].contains(&format!("query={THREAD_HOME_QUERY}")) && calls[0].contains(&"thread=PRRT_kwDOAbc124".to_string()));
        let w = &calls[1];
        assert!(w.contains(&format!("query={REPLY_MUTATION}")));
        let i = w.iter().position(|a| a.starts_with("body=")).unwrap();
        assert_eq!((w[i - 1].as_str(), w[i].as_str()), ("-f", "body=@/etc/passwd\nsee {owner}: a=b"));
        assert!(!w.contains(&"-F".to_string()));
    }

    #[test]
    fn a_reply_held_in_a_pending_review_is_not_told_as_sent() {
        let (log, mut gh) = fake(vec![Ok(HOME), Ok(REPLIED_PENDING)]);
        assert_eq!(reply_with(&mut gh, "o/r", 5, "PRRT_kwDOAbc124", "hi").unwrap_err(), "pr:reply-pending");
        assert_eq!(log.borrow().len(), 2, "written once, never again");
        // the state is asked for
        assert!(REPLY_MUTATION.contains("comment{url state}"));
        assert_eq!(parse_reply(REPLIED), Some(("https://github.com/o/r/pull/5#discussion_r9".into(), false)));
        // an answer without the comment is not a reply
        let (_, mut gh) = fake(vec![Ok(HOME), Ok(NO_COMMENT)]);
        assert!(reply_with(&mut gh, "o/r", 5, "PRRT_kwDOAbc124", "hi").is_err());
    }

    #[test]
    fn nothing_is_written_to_a_thread_of_another_pull_request() {
        for home in HOMES_ELSEWHERE {
            let (log, mut gh) = fake(vec![Ok(home)]);
            assert_eq!(reply_with(&mut gh, "o/r", 5, "PRRT_x", "hi").unwrap_err(), "pr:thread-elsewhere");
            let (log2, mut gh2) = fake(vec![Ok(home)]);
            assert_eq!(resolve_with(&mut gh2, "o/r", 5, "PRRT_x", true).unwrap_err(), "pr:thread-elsewhere");
            assert_eq!((log.borrow().len(), log2.borrow().len()), (1, 1), "only the check ran");
        }
        // no gh call at all: an empty reply, a thread id that isn't one, a repository that isn't one
        let (log, mut gh) = fake(vec![]);
        assert!(reply_with(&mut gh, "o/r", 5, "PRRT_x", "  \n").is_err());
        assert_eq!(reply_with(&mut gh, "o/r", 5, "PRRT_x -F x=@y", "hi").unwrap_err(), "pr:thread-elsewhere");
        assert!(resolve_with(&mut gh, "o/r/x", 5, "PRRT_x", true).is_err());
        assert!(log.borrow().is_empty());
    }

    #[test]
    fn threads_are_resolved_and_opened_again() {
        let (log, mut gh) = fake(vec![Ok(HOME), Ok(RESOLVED)]);
        resolve_with(&mut gh, "o/r", 5, "PRRT_kwDOAbc124", true).unwrap();
        assert!(log.borrow()[1].contains(&format!("query={RESOLVE_MUTATION}")));
        let (log, mut gh) = fake(vec![Ok(HOME), Ok(UNRESOLVED)]);
        resolve_with(&mut gh, "o/r", 5, "PRRT_kwDOAbc124", false).unwrap();
        assert!(log.borrow()[1].contains(&format!("query={UNRESOLVE_MUTATION}")));
        // GitHub answered without the change
        let (_, mut gh) = fake(vec![Ok(HOME), Ok(NOT_RESOLVED)]);
        assert!(resolve_with(&mut gh, "o/r", 5, "PRRT_kwDOAbc124", true).is_err());
    }

    /// The queries are valid against GitHub's schema (an excerpt transcribed
    /// from its public reference), and every hand-written answer above is one
    /// GitHub could send to its query: each selected field there, nulls only
    /// where the schema allows them, an inline fragment all or nothing.
    #[test]
    fn answers_have_the_shape_githubs_schema_gives() {
        let s = gql::schema(gql::SCHEMA).unwrap();
        for q in [THREADS_QUERY, THREAD_HOME_QUERY, REPLY_MUTATION, RESOLVE_MUTATION, UNRESOLVE_MUTATION] {
            gql::check_query(&s, q).unwrap_or_else(|e| panic!("{q}\n{e}"));
        }
        let mut answers = vec![(THREADS_QUERY, THREADS), (THREAD_HOME_QUERY, HOME), (REPLY_MUTATION, REPLIED), (REPLY_MUTATION, REPLIED_PENDING), (REPLY_MUTATION, NO_COMMENT)];
        answers.extend(HOMES_ELSEWHERE.map(|h| (THREAD_HOME_QUERY, h)));
        answers.extend([(RESOLVE_MUTATION, RESOLVED), (RESOLVE_MUTATION, NOT_RESOLVED), (UNRESOLVE_MUTATION, UNRESOLVED)]);
        for (q, a) in answers {
            gql::check_answer(&s, q, a).unwrap_or_else(|e| panic!("{a}\n{e}"));
        }
        // a thread that is nobody's (null node) is refused like another pull request's
        let (_, mut gh) = fake(vec![Ok(r#"{"data":{"node":null}}"#)]);
        assert_eq!(reply_with(&mut gh, "o/r", 5, "PRRT_x", "hi").unwrap_err(), "pr:thread-elsewhere");
    }

    /// The checker above catches what it is there for.
    #[test]
    fn the_schema_check_refuses_what_github_would() {
        let s = gql::schema(gql::SCHEMA).unwrap();
        let bad_queries = [
            // the reply input's field is pullRequestReviewThreadId
            "mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{threadId:$thread,body:$body}){comment{url}}}",
            // body is required
            "mutation($thread:ID!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread}){comment{url}}}",
            // a nullable variable where ID! is wanted
            "mutation($thread:ID){resolveReviewThread(input:{threadId:$thread}){thread{isResolved}}}",
            // no such field; a payload without a selection; a fragment on a type that isn't a Node
            "query($thread:ID!){node(id:$thread){... on PullRequestReviewThread{pullRequest{num}}}}",
            "mutation($thread:ID!){resolveReviewThread(input:{threadId:$thread})}",
            "query($thread:ID!){node(id:$thread){... on PullRequestReviewThreadConnection{totalCount}}}",
            // a variable declared and never used
            "query($thread:ID!,$x:Int!){node(id:$thread){id}}",
        ];
        for q in bad_queries {
            assert!(gql::check_query(&s, q).is_err(), "{q}");
        }
        let bad_answers = [
            // number as text, a missing selected field, a field not asked for
            (THREAD_HOME_QUERY, r#"{"data":{"node":{"pullRequest":{"number":"5","repository":{"nameWithOwner":"o/r"}}}}}"#),
            (THREAD_HOME_QUERY, r#"{"data":{"node":{"pullRequest":{"number":5}}}}"#),
            (THREAD_HOME_QUERY, r#"{"data":{"node":{"pullRequest":{"number":5,"repository":{"nameWithOwner":"o/r"}},"id":"x"}}}"#),
            // pullRequest is never null on a thread
            (THREAD_HOME_QUERY, r#"{"data":{"node":{"pullRequest":null}}}"#),
            // a state outside the enum
            (REPLY_MUTATION, r#"{"data":{"addPullRequestReviewThreadReply":{"comment":{"url":"u","state":"DRAFT"}}}}"#),
            (RESOLVE_MUTATION, r#"{"data":{"resolveReviewThread":{"thread":{"isResolved":"true"}}}}"#),
        ];
        for (q, a) in bad_answers {
            assert!(gql::check_answer(&s, q, a).is_err(), "{a}");
        }
    }

    #[test]
    fn gh_failures_keep_their_codes() {
        let (_, mut gh) = fake(vec![Err(GhError::Unauthenticated)]);
        assert_eq!(reply_with(&mut gh, "o/r", 5, "PRRT_x", "hi").unwrap_err(), "gh:unauthenticated");
        let (_, mut gh) = fake(vec![Ok(HOME), Err(GhError::Failed("GraphQL: Resource not accessible by integration (resolveReviewThread)".into()))]);
        assert_eq!(resolve_with(&mut gh, "o/r", 5, "PRRT_x", true).unwrap_err(), "GraphQL: Resource not accessible by integration (resolveReviewThread)");
        let (log, mut gh) = fake(vec![Ok(THREADS)]);
        assert_eq!(threads_with(&mut gh, "o/r", 5).unwrap().threads.len(), 3);
        let a = &log.borrow()[0];
        assert!(a.ends_with(&["-f".into(), "owner=o".into(), "-f".into(), "name=r".into(), "-F".into(), "number=5".into()]), "{a:?}");
        let (_, mut gh) = fake(vec![Err(GhError::Missing)]);
        assert_eq!(threads_with(&mut gh, "o/r", 5).unwrap_err(), GhError::Missing);
    }

    /// Real gh, read only, on the public cli/cli (network; gh signed in):
    /// the threads query and the `node(id)` check a write runs first, on a
    /// real thread. Prints GitHub's raw answers, for the fixtures above:
    ///   cargo test real_gh_review_threads -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_gh_review_threads() {
        let dir = std::env::temp_dir();
        let mut gh = gh_in(&dir);
        let raw = gh(&graphql_args(THREADS_QUERY, &[("owner", "cli"), ("name", "cli")], &[("number", 14450)]), READ).unwrap();
        println!("THREADS answer:\n{raw}");
        let p = parse_threads(&raw).expect("the threads answer parses");
        assert!(!p.threads.is_empty() && p.threads.iter().all(|t| thread_id_ok(&t.id) && !t.comments.is_empty()), "{p:?}");
        let id = &p.threads[0].id;
        let home = gh(&graphql_args(THREAD_HOME_QUERY, &[("thread", id)], &[]), READ).unwrap();
        println!("HOME answer:\n{home}");
        // the schema excerpt agrees with what GitHub really sent
        let s = gql::schema(gql::SCHEMA).unwrap();
        gql::check_answer(&s, THREADS_QUERY, &raw).unwrap();
        gql::check_answer(&s, THREAD_HOME_QUERY, &home).unwrap();
        assert_eq!(parse_thread_home(&home).map(|(r, n)| (r.to_ascii_lowercase(), n)), Some(("cli/cli".into(), 14450)));
        // the check passes for its own pull request and refuses another
        check_thread(&mut gh, "cli/cli", 14450, id).unwrap();
        assert_eq!(check_thread(&mut gh, "cli/cli", 14451, id).unwrap_err(), "pr:thread-elsewhere");
    }

    /// Real gh on the public cli/cli (network; gh signed in):
    ///   cargo test real_gh_pr_inbox -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_gh_pr_inbox() {
        let dir = std::env::temp_dir();
        let d = detail(&dir, "cli/cli", 14450).unwrap();
        assert_eq!(d.number, 14450);
        assert!(!d.title.is_empty() && d.diff.contains("diff --git"), "diff read");
        eprintln!("mergeable={} state={} here={} checks={} {:?}", d.mergeable, d.merge_state, d.here, d.checks.len(), d.checks_error);
        assert!(!d.here && !d.mergeable.is_empty());
        let mine = list(&dir, "review");
        assert!(mine.is_ok(), "{:?}", mine.err().map(|e| e.into_command_error()));
    }
}
