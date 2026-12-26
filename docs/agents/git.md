# Git, branches, pull requests, issues and review

Moved verbatim from `AGENTS.md` (Key concepts) on 2026-11-26; the index is in `AGENTS.md`.

- **Source control per repository** (`multi_repo.rs`, `lib/multi-repo.ts`,
  `SourceControl.tsx` + `PrPanel.tsx`, `locales/multi-repo.ts`; 2026-10-22).
  The foot of the Changes panel has one
  line per git repository: the session's own folder first (also when it is
  no repository), then each extra folder inside a work tree, one block per
  repository top level (`git_repos` → `RepoBlock {folder, root, worktree}`; a
  folder in a repository already shown or in none adds nothing; at most
  `MAX_FOLDERS` extra). Each line = name, branch, its pull request, ↑↓ and
  the next step (below), all on that repository; Issues / Linear stay on the
  session's own. With only the session's own repository the line has no name
  (no `git_repos` call without extra folders). `git_status`, `git_commit`,
  `git_push`,
  `git_pr`, `git_pr_panel`, `git_pr_failing_logs`, `git_pr_review_feedback`,
  `git_pr_merge` and `draft_git_text` take an optional `folder` (absent = the
  session's own, as before) that `multi_repo::session_target` / `resolve`
  accepts only when it is the session's folder or one of its `extra_dirs`,
  compared as canonical paths with multi_folder's `canonical_dir` (relative
  extra dirs from the session's folder); a relative path, a gone folder, a
  sub-folder or any other folder is refused before git runs (a Rust test pins
  every command to the check). Consent stays per repository, a running turn
  still refuses commit and merge in every block, a draft reads the extra
  repository's diff while its side run still starts in the session's folder,
  and a merge in a linked-worktree extra folder is told so
  (`Target::in_worktree`). Prompts about an extra repository (failing checks,
  review comments) name it in their first line and give files by absolute
  path (a relative `@path` would resolve in the session's own folder). An extra
  repository with nothing to do has no line (the fold and its
  localStorage entry are gone since 2026-12-24); its step is an outlined
  button, the session's own the filled one; one AI text at a time across
  repositories. Mock: demo session `s1` has `/tmp/api-server` as an extra
  repository (`window.__mockGit` logs commands with their folder). Not built:
  a file tree with every root, a worktree in every repository at once.
  Verified: 4 Rust tests on real temp repos (the blocks, the refusals incl. a
  symlink, a commit landing only in the extra repository, the command pin),
  12 vitest, the browser mock (`?demo`: both blocks in both themes, commit and
  AI text naming the folder, the keyboard, a
  session switch naming no other session's folder). Not verified: a real push,
  PR or merge in an extra repository, gh on two repositories at once, Windows
  at runtime (`C:\` / UNC extra folders), the Tauri window.
- **Changes panel: files first, and "All diffs"** (owner, 2026-12-22, approved
  draft; `SessionPanels.tsx ChangesPanel`, `components/AllDiffs.tsx`,
  `components/DiffList.tsx` (the files, their diffs, Seen and J / K, shared
  with the pull-request inbox),
  `ReviewScope.tsx useScopeView`, `lib/all-diffs.ts`, `lib/diff-seen.ts`,
  `lib/diff.ts foldUnchanged`, `locales/all-diffs.ts`,
  `src/all-diffs.test.ts`). The panel, top to bottom: the dock's header, the
  files, the
  foot. See **The Changes panel's next step** below. In a repository's line the
  pull request is a few words (`lib/pr.ts prSummary`: failing checks,
  conflicts, changes asked
  for, what still runs, a review or its branch it waits for, passed, its
  state); opened it has the title, Watch, refresh and open in the browser as
  icons, what the line doesn't say yet in plain words, the checks, and the
  steps that aren't the line's button. It is read and
  polled while folded.
  **All diffs** = a page over the chat or the editor (App `diffsOf`, one
  session's; `setView`, `closePages` and a session switch leave it; a `Place`
  of back / forward; ⌘K; Esc, the strip's Agent / Editor and the panel's
  button leave it; the side panels stay). The scope is shared with the panel
  (`useScopeChoice`), the files too (`useScopeView`; the list is read once for
  both, `once`), and while the page is open a click on a panel row goes to the
  file there and opens it. Settings lies over the page (`diffsMounted`, `inert`
  while covered), so its place and a half-typed comment stay; a folded card
  keeps its drawn diff hidden for the same reason. Diffs are read four at a
  time, the current file and its neighbours first (`nextRead`), and again only
  when `ScopeFile.key` moved: the checkpoint after the last turn that changed
  the file (`fileStamps`), or git_scope.rs's `stamp` (the object names of
  `--raw`, plus size and time of a side that is only on disk), so a window
  focus reads the list and nothing else. They come with `whole` (`-U1000000`; `session_diff`, `turn_diff`,
  `git_scope_diff`), so the unchanged stretches fold in the webview (three
  lines stay around a change or a commented line, under four aren't worth a
  fold) and open without another read; a file whose whole diff passes
  `MAX_DIFF_BYTES` comes with the usual three lines and its @@ headers. A card
  draws its diff once it is near the view; over 1500 changed lines only when
  asked. "Seen" keeps the hash of the file's diff (localStorage
  `renviel-diff-seen`, newest 50 sessions, 500 each), never its name: a change
  that moved on is unseen by itself, the same change is seen in every scope (a
  binary, cut or missing diff can't tell, so the `stamp` counts there). J / K
  (`stepKey`: not in a field, a menu, a dialog or the terminal) put a file at
  the top and focus its card. One file is always the `anchor` (gone to, folded,
  or at the top after a scroll by hand): a ResizeObserver on the list puts it
  back where it was when a diff above it arrives, is drawn or folds; WKWebView
  has no scroll anchoring, so it is off everywhere (`overflow-anchor`). Cards
  and rows are memoized over stable file objects (`sameFiles`): J, a tick or a
  render of App draws no diff row again. One line's "+" per diff is a Tab stop,
  the arrows go from line to line; side by side wraps there. Comments, findings
  (session scope) and the review bar work there; "Add to message" brings the
  chat back. A file with a merge conflict is one row (`U`) with its diff
  against our side (`--ours`, the markers as added lines). Mock: `?files=40`
  makes a long list, `?conflict` two conflicts under Unstaged. Not verified: the Tauri window, Windows at
  runtime.
- **The Changes panel's next step** (2026-12-24, draft C: the panel was
  crowded and had a needless dark ground; `SessionPanels.tsx
  ChangesPanel`, `PanelHead.tsx`, `SourceControl.tsx RepoFoot`,
  `lib/next-step.ts`, `src/next-step.test.ts`). **Header** (the dock's own,
  see workspace.md): the scope as a menu, "N files +a −b" (a narrow panel
  drops the words, then the counts: `@container/head`), All diffs, and ⋯ with
  what is rare: Stage all / Unstage all, Review with another account, the
  check's command, an issue, Linear, open in a window. A menu entry that opens
  a popover or a dialog does it in the menu's `onCloseAutoFocus`, else the
  closing menu takes the focus back and shuts it. **Rows**: icon (its colour =
  new / deleted), name, dim folder, counts; the row's buttons take the counts'
  place while it is pointed at. **Foot**: the project's check once it has a
  command, then a line per repository with ONE button. `gitSteps` picks it:
  Commit while something is uncommitted, Push while commits are missing on the
  remote, Create pull request once the branch has something over its base; what
  else is possible is behind the button's arrow. With all of that done the
  button is what the open pull request waits for (`usePullRequest`'s `next`:
  "Add failing checks", "Add comments", Merge…; the first two only fill the
  message box, once, and the button is quiet after that, for checks until
  another one fails; with no comment left to add it waits for the reviewer).
  Nothing is offered before it is known whether a pull request exists, and
  after a merge another one is only offered ("New pull request"), not filled.
  A read that fails says so and keeps what was known for the same branch
  (`lib/pr.ts keepKnown`); with nothing known the answer stays unknown, so no
  "Create", and it is read again on focus, by its button or by the poll. For
  `SETTLE_MS` after a push or a new pull request an empty checks list is
  "waiting for checks", read every `SETTLE_POLL_MS`, and Merge… isn't the
  button (nor while the checks couldn't be read); a cancelled check is
  "checks not all passing" (`unstable`). The merge dialog belongs to one pull
  request at one commit (`mergeFor`). What writes sends the branch the line
  shows (`branch`; "" = detached): when another one is checked out by then the
  backend does nothing and answers `git:branch-moved:<now>`. A contributor's
  pull request checked out here (`GitInfo.review`) has no Push as its button:
  its commits are the request's, and work on top would go to origin. `GitInfo.unpushed` (no upstream,
  or one that isn't on the remote: `rev-list --count HEAD --not --remotes`;
  such a branch is pushed again only when no merged request explains it) and
  `over_base` (commits over `origin/<base>`, else over
  `git_scope::branch_base`: a branch cut from an unpushed local main still has
  something to ask for) exist for this. Commit and Create pull request open
  their box in the line's place (Esc or Cancel closes it; Commit opens during a
  turn too, only its buttons wait). A box whose step went away closes for good
  (left hidden it came back later and took the keyboard); a pull request's box
  stays while files change under it and says to commit first. A closed box
  gives the focus to the line's button after Cancel, to the line itself after a
  step (a held Enter would press the next one). A box's button lies right
  under the one that opened it, so the second half of a double click
  (`once`, `event.detail`) and a repeated Enter confirm nothing. Typing, a
  commit, another branch or a line that goes stops the AI text being written
  (`cancelWriting`): it arrived over typed words, or in the next box. Each line is keyed by session
  (an answer for the session left behind is dropped), and a branch switched in
  a terminal drops the old branch's pull request until its own is read
  (`take`). Why there is no pull request (gh missing, signed out, an error) is a
  sentence when that is what's next, else an info button on the line. The
  words of its state are left out under 26rem beside another step; the mark
  differs for failing, conflict and changes asked. A commit or push says
  nothing in a toast:
  the line already shows the step after it, and the toast lay over that very
  button (a screen reader hears it, one `role="status"` in SourceControl); toasts stay above the
  foot (`ui/sonner.tsx`, `[data-changes-git]`). The status is read again on
  window focus and after every write (`statusOnly`, once more when a write
  fell into a running read). The foot is at most 65% of the panel and scrolls;
  in a panel under 20rem high (the bottom dock) 85%, without the check's row
  while a box is open. The summary in the header takes no pointer events, so a
  press on it moves the window or the floating panel. It shows only what fits
  whole (the rest wraps out of sight): first the file count goes, then +n −n;
  the scope's name and "5 findings" stay. A header under 12rem
  (`@container/bar`) leaves out the tab's icon and All diffs, which is then in
  the ⋯ menu.
  Mock: `?ahead`, `?clean`, `?pr=`; commit and push move the demo's state.
  Tried 2026-12-24 in the real window on macOS (a test copy, local remotes, a
  stand-in `gh`): two repositories, commit, push, pull request, merge, failing
  checks, requested changes, `gh` signed out and failing, a branch switched
  outside, a conflict, a running turn, the header's menus and drag, the
  floating panel. A double click on Commit used to commit before the message
  was seen: `once()` lets a second click of the same press do nothing.
  The same day on Windows (Server 2025 runner, `core.autocrlf=true`, names with
  spaces, `&` and Turkish letters): the same steps. What only Windows showed:
  a pressed button takes the focus there, so the ignored second click left the
  message box without it and the first space typed pressed Commit (`once()`
  now stops that mousedown too); a file another program holds open and files
  behind a junction (under **Staging and review scopes**). A slow disk showed
  one for both systems: after a commit the line offered the old step until the
  next status read, so a commit and a push now show their own answer at once
  (`onWrite(now)`). Reviewed before the release: a stage from the panel's
  rows is the foot's news at once too (`written`; a status read that began
  before a write is read again), Commit waits while one runs, and the backend
  refuses a commit of everything when something is staged by then
  (`git:staged-now:`): it took every file. After a push, a pull request still
  read at the commit before (`prBehind`) waits for its checks, no "Merge…".
- **Staging and review scopes** (2026-11-14; `git_stage.rs`, `git_scope.rs`,
  `components/StageGroups.tsx`, `ReviewScope.tsx`, `lib/review-scope.ts`,
  `lib/git-stage.ts`, `lib/diff.ts hunkOf / hunkNumbers`,
  `locales/git-stage.ts`). **Staging**: `GitInfo.staged` / `unstaged`
  (parse_status reads X and Y apart; untracked = `?` in Changes, a conflict
  waits in Changes, a staged rename keeps `from`). The commit box's file count
  opens Staged and Changes groups (`StageGroups`), and the
  panel's Unstaged and Staged views have the same buttons on their rows
  (`StageFileRow`, `useFileActs`; Stage all / Unstage all in the ⋯ menu): per
  file Stage (`git add`),
  Unstage (`restore --staged`, `rm --cached` on an unborn HEAD, a rename's old
  path too), Discard (`restore --worktree` from the INDEX, so staged work
  stays; an untracked file or folder through `git clean -f -d`, never an
  ignored file; status names a new folder once, `new/`, so a file in it is
  checked with `ls-files --others`: `listed_changes`, `listedAs`). Discard
  refuses what git would lose or can't do, in words (`gitRefusal`): something
  else stands where a deleted file was (`git:in-the-way:`; `restore` removes
  it without a word), a file in conflict (`git:conflict:`, no button either),
  a repository inside the folder (`git:own-repo:`), a new file behind a linked
  folder (`git:linked:`: Git for Windows walks into a junction, and `clean`
  would delete the file where it really is), and on Windows what another
  program holds open (`git:in-use:`, read from git's own words). Commit refuses a file that
  still holds conflict markers (`add -A` took them). Each group has Stage all /
  Unstage all (paths in batches, `git_stage::batches`: a Windows command line
  ends at 32,767); an open file diff has Stage
  hunk / Revert hunk (Changes) or Unstage hunk (Staged) on each hunk header
  (DiffView's `hunkActions`, only StageGroups.tsx makes them). The webview never
  sends a patch: `git_apply_hunk(path, action, hunk, fingerprint)`; Rust
  re-reads the file's diff (`git_read`, `--no-ext-diff --no-textconv
  --no-renames`, fixed `a/` `b/` prefixes, -U3), refuses a different sha256
  with `git:stale`, cuts that hunk (`hunk_patch`, one file only) and runs `git
  apply [--cached] [-R] --recount --whitespace=nowarn -` on stdin
  (`gitops::git_input`). An untracked file is read only through
  `git_stage::read_untracked` (a regular file of at most 1 MB inside the work
  tree, never a link, pipe or device; on macOS opened O_NOFOLLOW|O_NONBLOCK;
  the read stops at the cap): `ls-files --others` lists links, and a link to
  /dev/zero read whole took the app down. A file marked with `add -N` is `A`
  on the Changes side, or `R` with the old path in `from` when a tracked file
  was moved there (status `.R`: a work-tree rename is only ever paired with a
  marked path; `parse_status` gives a `2` line's old path to the side that
  renamed): Discard runs `rm --cached` + `clean -f -x` on that path (git
  keeps no copy; `restore` would write the empty placeholder over it), for
  `R` after `restore --worktree` of the old path, and its confirm says so
  (`gs.discard.bodyMarked` / `bodyMoved`), Revert hunk is refused
  (`git:new-file`) and not offered (`lib/git-stage.ts hunkActionsFor`). Every
  path must be plain (`plain_path`, `--literal-pathspecs`) AND listed by status
  in the action's group, so Discard can't reach an unchanged file. Everything
  runs at the repository's top (git apply started in a sub-folder silently
  skips files outside it). Every write asks `GitAction::Commit` consent (add /
  apply run filters, a `post-index-change` hook runs on index writes) and is
  refused while the session's turn runs; Discard and Revert hunk ask in the
  confirm dialog first. With something staged, the commit box says "N staged
  files" and Commit
  runs `git_commit_staged` (no `add -A`). **Review scopes**: a menu in the
  Changes panel's header (`ScopeMenu`), a
  Segmented switch on the All diffs page (`ScopeBar`): Session (the old
  list, with Review and findings), Last turn (the latest turn with a summary,
  per-turn diffs), Unstaged (diff + `ls-files --others`; only the untracked
  files it shows are read, past 500 they are counted), Staged (`--cached`),
  Commit (Select of the last 50, `show --format= --diff-merges=first-parent
  <rev>`, rev = 40/64 hex or HEAD / HEAD~n only), Branch (`<base>...HEAD`,
  base = the branch folder's base, its pr_target, the default branch,
  `origin/<default>`, first that resolves). Read only, `git_read`, folder
  through `multi_repo::session_target`, paths relative to the repo top
  (`ScopeFiles.root`). The git scopes read again after every Source Control
  write (`lib/git-stage.ts bumpGitWrites` / `useGitWrites`, bumped by
  StageGroups and SourceControl's act), when the Changes panel shows again and
  on window focus, keeping the list on screen while they read; an open row
  reads its diff again only when the file's `stamp` moved. The choice is
  kept per session and viewer in localStorage `renviel-review-scope` (newest
  100). Git scopes act on the session's own repository only. Verified: Rust
  tests on temp repos (two hunks staged / unstaged / reverted, stale refused,
  untracked, CRLF, path escape and unlisted file refused, a repository clean
  filter asks consent and is never run by a read, a sub-folder session, every
  scope's files, bad revs), vitest (hunkOf, scope storage, folder on every
  call), the browser mock (`?demo` → Changes: staging, revert confirm, Commit
  staged, every scope, commit picker; `window.__mockGit`). Not verified: the
  Tauri window, Windows at runtime (CRLF with autocrlf=true, git clean on
  Windows paths), LFS / smudge-filtered repos, submodule entries, a scope list
  for an extra repository's block, merge commits beyond first parent, an `add
  -N` file whose work-tree copy was deleted (status D: Discard still runs
  restore, which writes an empty file where none was).
- **Pull-request inbox** (2026-10-26; `pr_inbox.rs`, `components/PrInbox.tsx`,
  `locales/pr-inbox.ts`; ⌘K "Pull requests…"): three lists read with `gh` in
  the session's folder — To review (`gh search prs --review-requested=@me
  --state=open`), Mine (`--author=@me`), This repository (`gh pr list
  --state open`), 30 each; the box over them filters what is listed, and a
  link to a pull request on github.com (or `owner/name#12`,
  `lib/pr-inbox.ts parsePrLink`) opens that one, pasted or with Enter.
  **One opened** (`PrInboxView.tsx`; reworked 2026-12-22, owner's pick from a
  draft) = three gh reads at the same time (`detail`): `gh pr view -R
  owner/name` (text, author, head → base, `headRefOid`, +/−, files, review
  decision, `mergeable` + `mergeStateStatus`, asked once more while GitHub
  answers UNKNOWN: the first ask starts the calculation), the checks by name
  (`github::pr_checks`; their failure is `checks_error`, never the page's)
  and `gh pr diff --color=never` (≤ 400,000 characters, cut at a whole
  line). Third-party text loses its hiding characters (`visible` /
  `shown_check` in Rust, `stripInvisible` in the webview). Two tabs:
  Overview (merge state, the checks with the panel's own `CheckList`,
  `PrChecks.tsx`; the text; the review threads) and Changes: the diff split
  into files (`lib/diff-files.ts splitDiff`: quoted names, renames, binaries)
  in the same `DiffList` as All diffs, with Seen (kept under `pr:owner/name#N`)
  and J / K, which work anywhere in this dialog and not while typing
  (`stepKey(e, true)`). What was read is kept with its pull request
  and session (`read.of`) and never drawn under another one; a failed read shows gh's words and Try again. What was
  typed is kept per pull request while the dialog is mounted (`PrDraft`), a
  question and a review apart. **Ask** (App `onAsk`): the question goes to
  the open session's account in a NEW session named after the pull request,
  with one attachment (`prFile`: that the text is other people's and not
  instructions, the text, checks, threads, the diff in a fence longer than
  any in it), and the session only reads where the CLI has such a mode:
  `Session.read_only` (`set_session_read_only`, set before anything is sent;
  refused = the session is deleted, nothing goes out). It counts for EVERY
  turn (Regenerate, an edit, the queue, the resend after a limit: the pull
  request's text stays in the transcript), `resolve_perm_override` applies
  it, a goal loop refuses it like a read-only mode, a fork keeps it, and
  picking another mode in the session lifts it (`permModeFor` in
  `lib/permission.ts` is what every chat shows). The line under the box says
  which it is: a CLI without such a mode can act (`pri.ask.acts`). It runs in
  the folder's own checkout when a remote of it is that repository
  (`PrDetail.here`), else in a scratch folder, and the file says the code
  isn't there. Whoever goes on to another pull request while the question is
  being sent stays there: the session starts in the background with a toast.
  **A review goes only to the commit that was read**: `pr_inbox_review` takes
  the page's `head_oid` and asks for the live `headRefOid` first; another one
  sends nothing (`pr:head-moved`), says so and reads the pull request again.
  The button by the checks reads it again too; what is shown stays until the
  answer. **What hides is drawn** (`untrusted.ts showHidden`): bidi and
  zero-width characters in file names, branch names and diff lines show as
  `<U+202E>`, on the page and in the agent's file (an emoji's own joiners
  stay). A diff that can't be read says why (`diff_error`: GitHub refuses a
  very large one) with Try again. No merge button: that stays in the panel.
  **Review threads** (2026-12-07; `components/PrInboxThreads.tsx`,
  `lib/pr-threads.ts`, under the text): `pr_inbox_threads` =
  one `gh api graphql` (`reviewThreads(first:100)`, each with `id`,
  resolved / outdated, path + lines, `viewerCanReply|Resolve|Unresolve`,
  `comments(first:50)` with each one's `state`); an outdated thread has no
  `line` / `startLine`, so both ends come from `originalLine` /
  `originalStartLine` (`path:5–7`, not `path:7`); a comment whose `state` is
  PENDING is the viewer's own draft (GitHub lists it in the thread) and
  carries a "Not submitted" chip (`pri.thread.draft`, hint
  `pri.thread.draftHint`); open threads first, resolved ones folded ("Show"),
  bodies through `github::clean_body` + `visible` and rendered like the
  pull request's text; past 100 threads or 50 comments a line points to
  GitHub. **Writes**: a review (`gh pr review --approve | --request-changes |
  --comment --body <one argument>`), a reply to a review thread
  (`addPullRequestReviewThreadReply`, `pr_inbox_reply`) and resolving /
  opening one again (`resolveReviewThread` / `unresolveReviewThread`,
  `pr_inbox_resolve`), each after the app's confirm dialog naming the
  repository and number (`pri.confirm`, `pri.thread.confirm*`); never a
  merge or a push from here, and none of them is an agent tool
  (`renviel_tools.rs` has no GitHub write; a vitest checks it). That is
  all it is: an agent CLI with a shell and the person's signed-in gh can
  still run `gh pr review` / `gh api graphql` itself, so the site says
  "Renviel gives agents no way", never "agents can't". A reply asks for
  `comment{url state}`: `state` PENDING means GitHub put it into the
  person's own unsubmitted review on that pull request (nobody else sees
  it), so it answers `pr:reply-pending` (`pri.thread.pending`, a warning
  toast; the box is emptied so it isn't sent twice), never "Reply sent.". A thread
  write first asks GitHub where the thread lives (`node(id)` → its pull
  request) and writes only when that is the repository and number the dialog
  named, else `pr:thread-elsewhere` (`pri.thread.elsewhere`); a thread id
  must look like one (`thread_id_ok`). Text and ids go as raw fields (`gh
  api -f`: never read as `@file`, a number or a `{owner}` placeholder); only
  the number is `-F`. Other failures read like the rest (`gh:<code>`
  through `ghErrorText`, else gh's own words, e.g. GraphQL's "Resource not
  accessible"). **Work on this
  pull request**: (asked first like a commit or a push, `GitAction::Fetch`:
  the repository's own hooks and command config run with a fetch;
  2026-11-26) `git fetch --no-tags origin +pull/N/head:refs/remotes/origin/pr/N`
  only when the session's folder is that repository (`gh repo view`), from
  the remote whose URL is that repository on GitHub's host (one with only
  the path, an ssh alias, after it), and only if the fetched ref is the
  pull request's `headRefOid` (`gh pr view --json headRefOid`; else the ref
  is deleted and `pr:head-mismatch` toasts `pri.headMismatch`: a remote's
  URL is the repository's own data; 2026-12-02). `pr_inbox_fetch`
  answers `{base, oid}` (`PrHead`), then the usual `createSession(…,
  {worktree, name: pr-N, title: PR #N …, choice: {base, pin: oid,
  include}})` — git consent and `.worktreeinclude` as for any branch folder
  (its PR target would be `pr/N`). `pin` (`WorktreeOptions::pin`,
  `gitops::worktree_add_at`) makes the folder start from that commit itself,
  not from whatever the ref names by then (refused as `worktree:base-moved`,
  `wto.err.baseMoved`, when the ref moved), and the head check and the
  checkout run with `--no-replace-objects`, so a planted
  `refs/replace/<headRefOid>` can't swap other files in. Still open: replace
  refs stay on for every later git call in that folder (the Changes panel, an
  agent's own `git checkout .`), so someone who can write `.git` can still
  change what those show or restore; the folder only starts clean. A fork's pull request
  (`isCrossRepository`, `PrDetail.cross`) gets neither the `.worktreeinclude`
  files nor the setup actions by itself: one notice names the setup command
  and the include lines and offers "Run anyway" (`worktree_include_lines` /
  `worktree_include_now`, `lib/fork-pr.ts`; 2026-11-26); its folder
  trust is its own too. `owner/name` passes `plain_repo`.
  Verified: Rust tests (search rows, view + merge state, the cut diff, review
  args, repo rule), the ignored `pr_inbox::tests::real_gh_pr_inbox` against
  real gh on cli/cli (detail with its checks and diff, the review search),
  vitest, the browser mock (⌘K: the lists, the filter, a pasted link, both
  tabs, a question, a review asking first; #812 comes from a fork, conflicts
  and has a failing check and a file with hidden characters, #77's diff can't
  be read, #805 gets a commit after it was read, a number over 9000 isn't
  there; #812's threads:
  a reply and a resolve, each asking first). Threads: Rust tests on GraphQL
  answers shaped by GitHub's schema (read + order, the reply's argv, the
  where-is-it check refusing another pull request before any write,
  resolve / unresolve, a reply held PENDING, gh error codes) through a fake
  gh that answers in order (`fake` in the tests). Those answers are
  WRITTEN BY HAND, not recorded from GitHub, and checked mechanically
  (`pr_inbox_gql.rs`, test only): `gql::SCHEMA` is an excerpt of GitHub's
  public GraphQL reference (docs.github.com/en/graphql/reference: pulls,
  meta; transcribed 2026-12-07: `node(id: ID!): Node`,
  `PullRequestReviewThread implements Node` with `pullRequest:
  PullRequest!`, `PullRequestReviewComment.state` PENDING | SUBMITTED,
  `AddPullRequestReviewThreadReplyInput` with an optional
  `pullRequestReviewId` Renviel leaves out), every query and mutation is
  validated against it (fields, arguments, input fields, variable types,
  fragments), and every fixture against its query under GraphQL's answer
  rules (each selected field present, nulls only where the schema allows,
  enums and scalars of the right kind, an inline fragment all or nothing:
  `answers_have_the_shape_githubs_schema_gives`, with
  `the_schema_check_refuses_what_github_would` showing it catches a wrong
  input field, a missing field, a string number, an unknown enum). So the
  `node(id)` check's `/data/node/pullRequest/{number,repository}` path is
  what the schema dictates, and a node that isn't a thread (`{}` or
  null) is refused as elsewhere. Still open: no real answer was compared
  (no GitHub account or network here), so a transcription slip in the
  excerpt itself would pass. To close it, with gh signed in: `cargo test
  real_gh_review_threads -- --ignored --nocapture` runs the threads query
  and the `node(id)` check on a real cli/cli thread (read only), checks
  both raw answers against the same schema excerpt, asserts the check
  refuses another number, and prints them to paste over `THREADS` /
  `HOME`. Not verified: a real review, reply or resolve sent (the write
  answers can only be recorded on a pull request one may write to),
  which way GitHub actually goes for a reply while a pending review
  exists (handled either way), the fetch + branch folder on a real pull
  request, enterprise hosts (the thread calls use gh's default host, like
  `-R owner/name`), Windows.
- **The user's own git** (`gitops.rs` — separate from the shadow
  checkpoints, which never touch it): argv only, `GIT_TERMINAL_PROMPT=0` /
  `GH_PROMPT_DISABLED=1` (a hidden prompt would hang), `GIT_OPTIONAL_LOCKS=0`
  (status mustn't take index.lock while an agent writes), time-capped
  (`LOCAL` 30s, `SLOW` 120s for commit hooks / push / gh; the process
  group dies on timeout), and only after `checkpoint::available` (macOS CLT
  stub dialog). It runs `checkpoint::git_program` (2026-12-09: the developer
  tools' git, not the `/usr/bin/git` xcrun stub, ~8 ms less per call; so a
  commit hook no longer gets the stub's SDKROOT / CPATH / LIBRARY_PATH, see
  turns.md), and `run_env` looks at the child from 1 ms, doubling to its old
  15 ms beat. **Worktree sessions**: "Work on its own branch" in the
  New session dialog, a space's menu and the chat's branch chip (NOT the
  Welcome card — it was removed on request) → `git worktree add -b
  renviel/<MMDD-HHMM> ~/.renviel/worktrees/<repo>-<sha8>/<name> HEAD`
  (`lib/worktree.ts worktreeStamp` = the person's LOCAL clock; never inside
  the user's folder; uncommitted changes stay in the original checkout; a
  repo without commits is refused). The dialog / space menu →
  `create_worktree_session`; the start folder keeps the repository
  sub-folder the session began in (`enter_worktree`). **Branch chip**
  (`SessionBranch.tsx`, composer's bottom row next to the folder badge): a
  session that hasn't begun (no message, no CLI thread, not a compare side,
  nothing running — `canMoveToBranch` = `main::move_session_worktree`'s
  `fresh`) offers "Own branch" when `git_repo_brief` says its folder is in a
  repo with a commit; `set_session_worktree(on)` then moves the SAME
  session in place (worktree made, `workdir` switched, the new-worktree
  setup quick actions run) and the ✕ gives it back while nothing has been
  sent — refused unless the branch is untouched (`worktree_untouched`:
  clean `status --porcelain` incl. untracked AND no commit beyond `base`);
  the empty branch and folder go with it and the session returns to
  `Worktree.origin` (the folder it started in). Giving a branch back
  (`move_session_worktree(on=false)`) only moves the session out when another
  session still works in that folder (`others_in_folder`; a plan's new session
  shares its planner's branch folder via `merge_back::seeded_from`): the
  folder, its branch and its shadow repo stay; the untouched check and removal
  run only when nobody else uses it (tested in
  `a_session_that_has_not_started_moves_onto_its_own_branch_and_back` with a
  real plan session). A resumed CLI thread
  belongs to the folder it began in (Claude keys transcripts by cwd), so a
  started session never moves — and `set_session_workdir` refuses a
  worktree session (invariant: `worktree.is_some()` ⇒ workdir is inside
  the worktree; the folder badge is then read-only and named by `origin`).
  `Session.worktree {repo, branch, base, origin}` + `workdir` = the
  worktree, so turns, checkpoints, files, terminal and editor need nothing
  special; the sidebar groups it under `repo` (`spaceOf`); session
  rows show the title only (owner 2026-10-18: account, model and branch are in
  the chat's header); forks keep it. Deleting the session removes the worktree only
  when clean (`drop_worktree_later`, after the stopped CLI is gone; commits
  stay on the branch) unless another session still uses the folder; an
  UNTOUCHED branch (nothing changed, no commit) is deleted with it, and
  `delete_session(discard)` forces both (a thrown-away comparison run).
  **Source control**
  (`SourceControl.tsx`, the foot of the Changes panel, reloads when
  `session.updated_at` moves): branch, ↑ahead ↓behind, uncommitted files
  (`status --porcelain=v2 --branch -z`, first 500), Commit = `add -A` +
  `commit -m` (refused mid-turn; message defaults to the latest request's
  first line; with something staged only that, no `add -A`: see
  **Staging and review scopes**), Push = `push --set-upstream origin
  refs/heads/<branch>:refs/heads/<branch>` (a full refspec; a branch or base
  name starting with `-` is refused before git runs, `plain_ref_name`: an agent
  could write `ref: refs/heads/--mirror` into `.git/HEAD`, 2026-11-26).
  `--set-upstream origin` rewrites `branch.<b>.remote` / `.merge`; when they
  named the branch's review (a same-named branch on another remote, or a
  `refs/merge-requests/<iid>/head` / `refs/pull/<n>/head`: `review_tracking`),
  the old pair is kept as `branch.<b>.renviel-tracked-remote` / `-merge`
  after a successful push, so GitLab still finds a contributor's MR after
  the maintainer pushes (2026-12-02; ahead / behind follow origin as
  before). **Consent
  before commit / push** (`gitops::check_consent`, `lib/git-consent.ts`):
  the repository's own hooks (effective hooks folder, not `.sample`,
  executable on macOS), its local / worktree config keys that run a program
  or redirect git (`command_key`: core.sshCommand / askPass / hooksPath /
  gitProxy, credential helpers, gpg programs, filters, merge drivers,
  include / includeIf, url insteadOf, remote upload/receive-pack, proxies,
  protocol.*, core.alternateRefsCommand (runs on a fetch),
  gc.recentObjectsHook (runs in the automatic gc a commit starts),
  http.curloptResolve / sslVerify / sslCAInfo / sslCAPath (where an https
  connection really goes, and whom it trusts), git-lfs's lfs.url / pushurl,
  remote.*.lfsurl, lfs.extension.*.clean|smudge and
  lfs.customtransfer.*.path; each checked on git 2.50 / git-lfs 3.8,
  2026-12-02) and, for a push, `remote get-url --push origin` are
  fingerprinted (hook contents included); until the person allowed that
  exact set, Commit / Push / Pull request refuse with
  `git:confirm:<GitConsent json>` and the panel asks in the app's confirm
  dialog (ConfirmHost; control characters shown as ⏎, lines cut) → a yes retries with the
  fingerprint, remembered per repository + action in
  `~/.renviel/git-trust.json`. A plain repository is never asked about; the
  first push to a destination is. An agent that writes `.git` changes the
  fingerprint, so it can't plant something the next click runs unseen. The
  read paths don't ask, so they run none of it: `git_read` (`info`'s status,
  `worktree_untouched`) switches off every repository-scope
  `filter.<name>.clean|process` (`repo_filter_overrides`: `config
  --show-scope --includes --list`, local / worktree keys only, set empty +
  `required=false` through `GIT_CONFIG_KEY_n` env pairs, since a subsection
  may hold `=`; checked on git 2.50: an empty value is "no filter", and a
  required one then fails status unless `required=false`) — git runs clean
  filters on status for stat-dirty files. A key equal to the person's own
  global / system value stays (git-lfs copied into the repo); a repo-only
  LFS filter can make a stat-dirty LFS file show as modified there. A
  repository-scope `lfs.extension.*` key turns off every filter on reads,
  the person's own git-lfs too (git-lfs ran the planted extension's clean
  command on a status read; `a_planted_lfs_extension_turns_off_the_global_lfs_filter_on_reads`).
  `status_reads_skip_a_repos_own_filter` tests it. Reads also run no hook:
  `core.hooksPath` = the empty `~/.renviel/no-hooks` (`git diff` refreshes a
  stat-dirty index and writes it, which ran `post-index-change`;
  `GIT_OPTIONAL_LOCKS=0` stops only status's refresh;
  `reads_run_no_repository_hook`). Every read also sets `diff.ignoreSubmodules=dirty` (`git diff` looked into
  each populated submodule with the submodule's own config, so a clean filter
  an agent wrote into `.git/modules/<name>/config` ran on the panel's read;
  confirmed on git 2.50), and every call `submodule.recurse=false`,
  `push.recurseSubmodules=no` (2026-11-26;
  `a_submodules_own_filter_never_runs_on_a_read`). A submodule's own
  `ignore = none` (`.gitmodules`, `submodule.<name>.ignore`) outranks that
  config default, so the diff reads (git_scope / git_stage `DIFF_ARGS`,
  git_text's `diff_args`) also pass `--ignore-submodules=dirty` on the
  command line (2026-12-02;
  `a_submodules_ignore_setting_cant_reopen_its_filter`). Pull request =
  push, then `gh pr create --base <base>` when gh is installed (an open PR
  is reused; its state is the pull-request panel below), else the host's compare /
  merge-request page (`compare_url`: GitHub, GitLab, Bitbucket) in the
  browser. PR base = the worktree's `base`, else `origin/HEAD`, else
  main/master. A removed worktree also drops its shadow repo
  (`checkpoint::forget`).
- **Branch options and branch folders** (2026-10-22; `worktrees.rs`,
  `gitops::worktree_add_at`, `lib/worktree-options.ts`,
  `components/WorktreeOptions.tsx` + `WorktreesSettings.tsx`,
  `locales/worktree-options.ts`, `dev/mock-worktrees.ts`). **Base and name**:
  with "Work on its own branch" ticked the New session dialog reads the typed
  folder's branches (`git_branch_choices`: `for-each-ref
  --sort=-committerdate refs/heads refs/remotes/origin`, ≤ 200, origin's HEAD
  left out) and offers "Start from" (HEAD by default) and a branch name
  (`renviel/<slug>`, a typed `renviel/` dropped, `own_stem`). The webview sends
  FULL refs (a tag can't shadow a branch's short name); `checked_base` refuses
  anything not `plain_base` (a leading `-`, `~^:@{`, tags, other remotes) and
  resolves `<base>^{commit}`; the person's name is taken as it is or refused
  (`worktree:exists:<branch>`; the dialog says it first from `taken`) where a
  stem keeps `-2`. A base of origin's gets `--no-track`, `Worktree.base =
  origin/x`, and its pull request targets `x` (`gitops::pr_target`). Only a
  person's doors pass `options` (`createSession`: dialog, space menu, issues;
  Compare: `PERSON`); unattended callers (runner, issue queue) pass none and get
  HEAD + a stem as before; the branch chip stays one click (a picker in the
  composer row was clutter). **`.worktreeinclude`**: once a person-made branch
  folder exists (those doors and the chip; never an unattended run), the lines
  of the checkout top's `.worktreeinclude` (relative paths, `*` / `?` within a
  segment, `#` comments; absolute, `..`, `.git`, `**`, `!`, folders refused and
  reported) are copied from the checkout: only files `git --literal-pathspecs
  ls-files --cached` doesn't track, regular, ≤ 5 MB, ≤ 100, never through a
  link on either side (inode re-checked on unix), never over a file the new
  folder has, nested repositories skipped; no file = nothing copied (a copied
  file git doesn't ignore is a change: the chip's ✕ and a delete then keep the
  folder). The report rides once on the answer (`Branched` = the session
  flattened + `included`; `sessionOf` drops it) → one toast. **Settings → Data
  → Branch folders**:
  every folder under `~/.renviel/worktrees` (`list_worktrees`: a linked
  worktree's own top only; clean / changes / unknown, a detached HEAD whose
  commits are on no branch counts as changes; the sessions whose folder, repo
  or origin is inside), sizes one at a time (`worktree_disk_size`, listed
  folders only, stops at 10 GB / 500k entries / 5 s → "> N"), Remove for a
  clean unused one and "Remove unused clean ones" (`confirmDialog`), through
  `gitops::worktree_remove` (hooks and filters off); its `renviel/` branch goes
  too when no other branch, remote or tag holds its commits. Verified: 8 Rust
  tests on real temp repos (bases, names, no-track, PR target, include rules
  incl. a tracked link out of the folder, the list and removal), 13 vitest, the
  dialog and the list in the browser mock (Chromium, both themes). Not verified:
  Windows at runtime, the Tauri window, large real worktrees. Not built:
  per-worktree ports, "on archive" scripts, starting from a PR's head.
- **Branch folder cleanup** (2026-11-14; `worktrees.rs WorktreeCleanup /
  cleanup_due / last_change / cleanup_pass / start_cleanup`,
  `Settings.worktree_cleanup`, `WorktreesSettings.tsx WorktreeCleanupRows`).
  Settings → Data → Branch folders has "Remove unused clean folders by
  themselves" (Never / 7 / 14 / 30 / 60 / 90 days; `after_days` ≤ 365) and
  "Also as soon as its commits are on another branch or the remote"
  (`on_merge`). Both are off by default and in IMPORT_NEVER. A setup thread
  runs a pass 90 s after launch, then every 6 h of wall clock (it wakes every
  5 min). A folder is removed only when ALL of these hold: it is `clean`; no
  session uses it (re-checked under the store lock right before each
  removal); it is at least `CLEANUP_MIN_AGE` (1 h) old, so a folder being made
  now isn't in a session yet; and either it was unused for N days or
  (`on_merge`) `own_commits(HEAD, except its branch) == 0`; and its ignored
  files hold nothing to lose (`ignored_to_lose`: `status --ignored=matching`
  read with the repository's filters off, every entry but those inside or
  being one of `REGENERABLE_DIRS` (node_modules, target, dist, build, .next,
  .venv, __pycache__, coverage…), OS litter (.DS_Store, Thumbs.db) and a file
  byte-for-byte the checkout's at the same path (an unchanged
  `.worktreeinclude` copy, ≤ 5 MB); `status` calls a folder with only ignored
  files clean and `git worktree remove` deletes them, so a `.env.local` or a
  local database keeps the folder for good). Age = the newest mtime of the
  folder, of everything in it at any depth (links not followed, `.git` and
  the regenerable folders not walked; past 300k entries or 5 s the age is
  unknown and the folder stays) and of its worktree git dir's HEAD / index /
  logs/HEAD; the setting says "unused" means no file in it changed. Removal
  is `remove_folder` (hooks and filters off; the branch goes only with no own
  commits). `changes` / `unknown` folders are never removed. The manual
  Remove buttons ask first and their confirm says ignored files go with the
  folder. The main window gets `worktrees-cleaned
  {removed, bytes, failed}` and shows a toast with the count and size. An
  untouched branch folder counts as merged (its commits are all on main).
  Verified: Rust tests on real temp repos (the day boundary, clean / dirty /
  used / worked / merged folders, a session starting meanwhile, ignored work
  vs build output vs an unchanged copy, an edit deep in the folder), vitest
  (import dropped), the browser mock (`?cleanup`). Not verified: the timer in
  a long-running app, Windows at runtime.
- **AI commit message and PR text** (`git_text.rs`, `main::draft_git_text`,
  `components/AiTextButton.tsx`, `lib/git-text.ts`; 2026-10-10). A sparkle in the commit box and one in
  the pull request box (its button waits for a clean tree) ask an account to write the text; **the answer only fills
  the boxes** — the commit box (now a textarea: Enter commits, Shift+Enter adds a
  line, it grows with its text) or the pull request box's fields (title
  + description, which `git_pr` finally receives as its body). Nothing is committed,
  pushed or opened by it, and only a click starts it. **Which account**: the
  session's own when its provider has a read-only mode (`READ_ONLY_PROVIDERS`), else
  the person picks one from the chevron menu (`draftAccount`: pick → session's →
  none; the sparkle opens the menu while nobody is picked); never chosen silently.
  **How it runs**: a read-only side turn like `second_opinion` (`read_only_perm`,
  `api_billing_guard`, a throwaway
  Session view without resume id / model / effort / custom instructions) but the
  command AWAITS the reply and returns `{title, body}` — nothing is stored in the
  transcript. Its running-map key is `<sid>::draft` (`git_text::KEY_SUFFIX`):
  `stop_turn` and `delete_session` reach it, a running turn of the session refuses
  it, and `emit_event` drops every event under that suffix (the webview's live
  buffers, notifications and attention layer never see it). User MCP servers are
  still in the request, as for a second opinion (not pre-approved on a read-only
  turn). **What the model reads** (`git_text::build_prompt`): commit = `git diff
  HEAD` (staged and unstaged; index and tree apart in a repo with no commit) + stat
  + new files by name and, when small, content; PR = `git log` and `git diff
  <origin/base>...HEAD`; the diff is capped (20,000 characters, cut at a line), runs
  with `--no-ext-diff --no-textconv` (a repo's own diff drivers are commands), leaves
  out secret-looking paths (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*`,
  `*secret*`…; the same rule gates untracked file contents) and lockfiles, and
  carries the last 8 commit subjects (style / language) and the latest request as a
  hint. The reply is read tolerantly (`parse_reply`: fences, a "Here is the commit
  message:" lead-in, `Title:`, a `Co-Authored-By` trailer dropped). It goes to the
  account's own provider, like any turn. Dev
  mock: `?clean` shows the PR button, `?draft=fail` makes the account write nothing.
  Verified: 5 Rust tests on real temp repos (secrets and lockfiles absent from the
  prompt, a repo with no commit, PR range) and 3 vitest; the buttons, the grown
  textarea and the PR box in the browser mock; the side run's silent key
  (`git_text::is_silent_key`, used by `emit_event`) and `delete_session`'s key list
  (`session_run_keys`) are unit-tested. **Not verified**: a real account's
  reply (no CLI was run), the stop button on a real run, Safari/WKWebView's
  `field-sizing` (falls back to one fixed row), Windows at runtime.
- **Pull request / CI panel** (`github.rs` over `gitops::run`,
  `components/PrPanel.tsx usePullRequest`, read by a repository's line in
  `SourceControl.tsx`, `lib/pr.ts` pure + tested):
  only for a GitHub remote (`GitInfo.host`) with `gh` installed; every call is
  argv-only with the caps of gitops (30 s reads, 120 s merge / log download)
  and after `checkpoint::available` (gh runs git itself — the macOS CLT
  dialog). `git_pr_panel` never fails: it answers a `status` (`ok` · `no-pr` ·
  `missing` · `unauthenticated` · `not-github` · `error`, from gh's own words
  and its exit code 4 — `classify_failure`, "no GitHub remote" is tested
  before "needs a login" because its text names `gh auth login` too) and the
  panel turns a missing / signed-out gh into one line, never a toast loop;
  the other commands fail with `gh:<code>` (`ghErrorCode`) or gh's text.
  PR = `gh pr view --json …`, checks = `gh pr checks --json …` grouped by
  gh's `bucket` (the JSON decides, not the exit code: 1 = a failure, 8 =
  pending, still printed). **Send failing checks**: per failing check the
  link names `/actions/runs/<run>/job/<job>` → `gh run view <run> --log-failed
  --job <job>` (a check from another service, like CodeQL's `/runs/<id>`, has
  no Actions log: noted, not fetched); `clean_log` drops the BOM, the
  `job<TAB>step<TAB>timestamp` columns, ANSI and `##[group]`, and ENDS AT THE
  LAST `##[error]` line — the tail of the file is the runner's own clean-up
  (measured on a real failed run: 177 kB, the last 6 kB were git credential
  clean-up) — then keeps the last 6000 characters from a line start; all
  checks together ≤ 20000, downloads ≤ 100 s. **Send review comments**:
  GraphQL `reviewThreads` through `gh api graphql` (owner / name / number from
  the PR's URL, `--hostname` for a non-github.com host): threads unresolved
  and not outdated as `@path (line N): comment` (+ replies; `pathInSession`
  strips the session's sub-folder), plus per reviewer the newest
  CHANGES_REQUESTED and COMMENTED review text unless a later APPROVED /
  DISMISSED of theirs settled it; HTML comments (bots) removed. Both prompts
  go through `lib/drafts.ts addToDraft`: straight into the open composer when
  that session's Chat is on screen (an event the Chat answers; while an old
  message is being edited the text goes into the stash that comes back with the
  draft), else into the saved draft — **nothing goes to an agent by itself**.
  **Merge…**: method + "delete the branch" + warnings (failing / running
  checks, requested changes, conflicts — warned, not forbidden: GitHub's rules
  decide) → `gh pr merge <n> --squash|--merge|--rebase [--delete-branch]`,
  never `--admin` / `--auto` (`merge_args`, tested), refused while the session
  runs a turn, a draft or a closed PR. gh does LOCAL work after the merge
  (switch to the base branch, delete the local branch), which fails in a
  worktree and exits non-zero although the PR IS merged — so the outcome is
  judged by reading the PR again (`merge_verdict`), and a worktree session
  doesn't ask gh to delete the branch at all: the remote branch goes with
  `git push origin --delete` afterwards (not for a fork's PR), the local one
  stays with its commits. The checks are read again every 45 s only while the
  panel's tab is shown, the window is visible and a check is pending
  (`shouldPoll`). Verified 2026-10-01 against real `gh` 2.89 output on the
  public cli/cli (`cargo test github -- --ignored --nocapture`:
  `pr view`, `pr checks` incl. a failing job and its Actions log, the GraphQL
  threads, `issue list|view`; the fixtures in the tests are trimmed copies) and
  in the browser mock (`?pr=` stories: pending · clean · none · signedout ·
  error · merged · nogh · refuse). **Not verified**: an actual merge (nothing
  here may write to a remote), `--delete-branch` inside a real worktree (read
  from gh's source), the pending exit code 8 on a live run, a merge queue /
  auto-merge reply, an enterprise host, Windows at runtime.
- **Watching a pull request** (2026-11-14; `lib/pr-watch.ts` pure + store +
  `watchTick`, `PrPanel.tsx` "Watch" / "İzle", App's 5-minute poller,
  `locales/automation-review.ts`, `src/pr-watch.test.ts`). The PR panel of the
  session's OWN repository has a Watch switch. It appears only for an open PR
  and never for an extra folder's PR. While Renviel is open and the window
  isn't hidden, App reads each watched session's PR every 5 minutes
  (`WATCH_EVERY_MS`, first pass 20 s after sessions load), one session at a
  time. A session whose turn runs is skipped. Each pass calls `git_pr_panel`
  and `git_pr_review_feedback`; GitLab goes through the same commands. The
  pass compares with the last read (`watchEvents`): a check failing now that
  wasn't before (keys are `workflow<TAB>name`, so a re-run that fails again
  counts), reviewDecision becoming CHANGES_REQUESTED, and review threads /
  reviews not seen before. A thread is remembered as `<first comment
  url>#<comment count>` (`threadKey`; `ReviewThread.comments` comes from
  GitHub's GraphQL `totalCount` and from GitLab's non-system notes), so a
  reply in an old thread is a new comment. Comments that couldn't be read are
  no news (`carryComments`). The first read of a PR, or a new PR number, only
  sets the baseline. A pass drafts only what is new, because `addToDraft`
  appends: the checks that just started failing (`newFailures`, after
  `git_pr_failing_logs`; a `same-run` check borrows its run's log) through
  `failingChecksPrompt`, the threads and reviews not in the last read
  (`newFeedback`) through `reviewFeedbackPrompt`, and, when changes are
  requested with no new text, the CHANGES_REQUESTED reviews. They go into that
  session's draft, a toast with Open appears, and `notify()` fires when the
  window is unfocused. NOTHING is sent. The watch state is per viewer in
  localStorage `renviel-pr-watch` ({sid: {snap}}). It survives restarts, so
  changes made while Renviel was closed are noticed at the next read. Deleted
  sessions are pruned. A `Session.pr_watch` / `set_session_pr_watch` was
  deliberately not built: it would touch every Session literal. Mock:
  `?pr=failing` (the Windows build fails after 3 reads) plus
  `window.__prWatchTick()` (DEV only). Verified: vitest, the browser mock. Not
  verified: real gh / glab, the Tauri window, OS notification delivery, a
  merged / closed PR's re-watch at runtime. Not built: the owner-gated second
  step (an unattended run on the person's own PR under the issue-queue rules).
- **GitLab** (2026-10-26; `gitlab.rs`, `GitInfo.glab`, `PrPanelData.forge`,
  `lib/pr.ts` `GL_ERR_KEY` / `panelHint(…, forge)`, `ws.gl.*` strings). A
  repository whose `origin` is a GitLab host (`gitops::web_url` "gitlab")
  gets what GitHub has, through the GitLab CLI (`glab`, which holds the
  sign-in; nothing runs without it): the Source Control panel's merge
  request with its head pipeline's jobs (as `Check`s: success → pass, failed
  → fail unless `allow_failure`, manual / skipped → skipping, the rest
  pending; a retried job's newest only), "Send failing checks" (each failed
  job's trace, ANSI, `\r` overwrites and `section_start:` / `section_end:`
  markers out, the github caps), "Send review comments" (unresolved,
  resolvable discussions with their diff position; system notes out), Merge
  (`glab mr merge <iid> -R <the target's web address> --yes --sha <head>
  --auto-merge=false [--squash | --rebase] [--remove-source-branch]`, behind github.rs's own `merge_gate`:
  open, not draft, the head the dialog showed, push consent before a branch
  is deleted; the outcome judged by reading the MR again), "Pull request"
  (the branch's open MR, else GitLab's own create call: `glab api
  --hostname <origin's host> projects/<origin>/merge_requests --method POST
  -f source_branch= -f target_branch= -f title= -f description= -F
  target_project_id=<the target's id>`, its answer the new MR; the compare
  page if that fails) and the issue list / detail (origin's project). Not
  `glab mr create` (2026-12-02): it picks projects from the repository's
  remotes and its own settings, and from a fork it adds a `glab-base` git
  remote for the target to the person's repository, at the address GitLab
  gives (so on any host), and when that fails exits 0 having created
  nothing (read in glab 1.55's `createRun`: `repoRemote(…, "glab-base")`
  whenever base and head differ, before `--yes`; current main does it only
  for templates and metadata). `-f` sends a value as it is (no `@file`,
  no `:branch` placeholders, glab's `api` source); `-F` carries only the
  number. **Which project** (`MrTarget`, 2026-12-02): the source is origin's
  project (where the branch was pushed), the target is the project GitLab's
  own `Project#default_merge_request_target` (app/models/project.rb) picks:
  a fork's `forked_from_project` (`upstream_of` on `GET projects/<origin>`)
  unless the fork is set to target itself (`mr_default_target_self`), and
  then only when `targets_upstream` holds on `GET projects/<upstream id>`
  (one more read, forks only), GitLab's `mr_can_target_upstream?`: the
  upstream takes merge requests and its visibility is no wider than the
  fork's (private < internal < public), so a private fork of a public
  project keeps its merge requests and its commits stay private. The
  merge-request check is what GitLab answers for the person
  (`merge_requests_enabled` true and `merge_requests_access_level` not
  `disabled`), where GitLab's page checks the project's switch only: an
  upstream that takes merge requests from members only stays the target on
  GitLab's page for a non-member and is the fork here. A field missing from
  either answer = the fork; an upstream that answers 404 = the fork. Else
  origin's project. So a fork checkout (origin = the fork) usually opens its
  merge request upstream, a plain one in origin. Never from the repository's
  remotes or glab's settings (an `upstream` remote, `remote.*.glab-resolved`,
  `.git/glab-cli`: glab reads those on its own, and the repository can name
  them; 2026-12-02), and always on origin's host: every call is `glab
  api --hostname <origin's host>` but the merge, whose `-R` is the upstream
  as `https://<origin's host>/<its path_with_namespace>`, not the web address
  GitLab gives it; a path that isn't plain segments of letters, digits and
  `-_.` is refused. **Which merge request is the branch's** (`locate`,
  2026-12-02): the first row (`source_branch=<branch>`,
  open ones first, then all, newest first) whose `source_project_id` is one
  of the branch's **source projects** (`MrTarget.sources`): origin's, plus
  each project the branch is pushed to (`branch.<b>.pushRemote`,
  `remote.pushDefault`) or tracks a branch of the SAME name from
  (`branch.<b>.remote` with `branch.<b>.merge` = `refs/heads/<b>`, then the
  pair Renviel's push kept, `renviel-tracked-remote` / `-merge`, so the
  contributor's fork is still known after Push; a remote's name or, as
  `glab mr checkout` writes when no remote points at the source project, an
  address). A branch started from another remote's other branch (`git
  checkout -b patch-1 upstream/main`, which contributor guides suggest) does
  not make that remote's own `patch-1` MRs the branch's. A project the
  branch only tracks (not pushed to) counts only when it lies below origin
  in the fork network, by GitLab's own answer for that project (its
  `forked_from_project` id, from the same `GET projects/<path>` read): a
  fork of origin (a maintainer on a contributor's MR) or of origin's parent
  (a colleague's fork of the same upstream). The upstream a fork pulls
  from (`git checkout -b develop upstream/develop`, `git branch -u
  upstream/main main`: the branch pulls from the upstream and pushes to the
  fork, so the upstream's own release MR from its `develop` is not the
  branch's), its parent, and a project with no fork link to origin (an
  import or copy of the upstream, a mirror, a fork whose relationship was
  removed) are left out, whatever the fork's MRs target, and Pull request
  opens origin's own (2026-12-02, its follow-up for forks
  whose MRs stay in the fork, and a second follow-up for origins with no
  fork link and forks of forks). A project the branch is pushed to
  (`pushRemote` / `pushDefault`) counts as it is. Open: a tracked project
  two or more forks below origin (a contributor's fork of another
  contributor's fork) or one whose answer has no `forked_from_project` (a
  parent the person can't read) is left out too; `pushRemote` counts it.
  Taken only when its address is on
  origin's host and its path is plain, its id from `GET projects/<path>`
  through glab on that host (404 = left out). So a maintainer whose origin
  is the upstream sees and merges a contributor's MR (source = the
  contributor's fork) from a branch tracking that fork, as before
  2026-12-02, and another fork's same-named branch is still not taken. A branch
  `glab mr checkout` made from `refs/merge-requests/<iid>/head` (it does so
  when the source project can't be read) and tracking the target (git's
  pair or the kept one) is that MR. The lists read, per state (open in all of them first, then all): the
  target's, then each source project's own when it isn't the target, so a
  fork checkout finds the MR it opened inside the fork earlier (made by
  hand or by Renviel before 2026-12-02, which created a fork's MR in the
  fork) and Pull request returns it instead of creating a second one
  upstream; a new MR from a fork still goes upstream when GitLab's rule
  allows. Each list is read 100 a page until a match or a short page (the
  API has no filter for the source project), at most 10 pages per state
  (`MR_PAGES`); 1000 rows from other projects without one is an error
  (nothing is created on it), never "no MR". The discussions and the merge
  (`-R` = that project's `https://<origin's host>/<path>`) are the project
  whose list held the MR; Merge re-locates the branch's MR and refuses when
  its number isn't the one the dialog showed. The jobs are read in the head
  pipeline's own project (`head_pipeline.project_id`: a fork's usually run
  in the fork). A new MR is still created from origin (Renviel's push sends
  the branch there). Reads are `glab api --hostname <host> projects/<url
  -encoded path>/…`, so the JSON is GitLab's REST API as it is; answers are
  github.rs's types (`PrDetail`, `Check`, `FailedCheck`, `ReviewFeedback`,
  `IssueRow`, `IssueDetail`), errors `glab:<code>` (GitLab's words in the
  UI). The commands pick the forge per folder (`main::on_gitlab`). `run`
  now also sets `NO_PROMPT=1`, `GLAB_CHECK_UPDATE=false`,
  `GLAB_SEND_TELEMETRY=false`. Verified: 7 Rust tests on JSON trimmed from
  gitlab.com's public API (gitlab-org/cli: a merge request, its pipeline's
  jobs, issues; 2026-10-26), the trace cleaner and discussions on documented
  shapes, 2 vitest. The project choice (2026-12-02): GitLab's source
  (`default_merge_request_target`, `mr_can_target_upstream?`, the project
  API entities: `forked_from_project` is a `BasicProjectDetails`, which has
  `visibility` but no merge-request fields), GitLab's API docs (create's
  `:id` and `target_project_id`; no source-project filter on a project's MR
  list), glab's `api` source for `-f` / `-F` / `--method`, and Rust tests:
  the argv of a plain and a fork create and of a merge, `upstream_of` and
  `targets_upstream` (a private fork of a public upstream, an upstream with
  merge requests off or for members only, missing fields), `pick_mr`,
  `pipeline_of`, and `create` + `panel` end to end against a fake glab (a
  script that logs its argv and answers `api` from files) in a repository
  with a planted `upstream` remote on another host and `glab-resolved`: a
  fork (created in the fork, targeting the upstream; the remotes unchanged),
  the two cases kept in the fork, a busy upstream whose first page is
  another fork's (found on page 2; 10 full pages = an error and no create),
  a plain checkout, a maintainer (origin = upstream) on a branch tracking a
  contributor's fork as a named remote and as an address, with another
  fork's same-named MR listed first and a push remote on another host
  (panel, review comments, and the merge argv `-R` the upstream), a branch
  checked out from `refs/merge-requests/5/head`, each again after Renviel's
  own push (`gitops::push` to a local bare repository as origin's push
  address: the panel still shows !5 and Pull request returns it, no POST),
  a fork checkout whose branch tracks `up/main` (the upstream's own `feat`
  MR is not taken, before or after the push, and Pull request opens a new
  one upstream), a fork checkout whose branch tracks `up/feat` as a named
  remote and as an address (the same: none before or after the push, Pull
  request POSTs the fork's, then the panel shows it), a private fork and a
  `mr_default_target_self` fork tracking `up/feat` (the same, the POST in
  the fork, the upstream's list never read) and one with
  `branch.feat.pushRemote = up` (the upstream's !8 is the branch's, no
  POST), an origin with no fork link tracking `up/feat` (none before or
  after the push, the POST in origin, the other project's list never
  read), a fork of a fork tracking the grandparent's `feat` (none, the POST
  into its parent), a colleague's fork of the same upstream (its MR into
  the upstream is the branch's, no POST), the fork and plain checkouts
  again after Renviel's push (the same MR, no second POST), and a fork
  checkout whose
  open MR is in the fork's own list (no POST, panel shows it, merge `-R`
  the fork, a different number refused). **Not verified**: glab itself (not installed here; its
  `api --hostname` / `--method` / `-f` / `-F` and the `mr merge` flags are
  from its documentation and source, and an older glab without
  `--auto-merge` refuses the merge; `real_glab_creates_a_fork_merge_request_upstream`,
  `#[ignore]`, macOS, runs the real glab with Renviel's create argv against
  a fake GitLab on 127.0.0.1 and checks the JSON body (title `@/etc/passwd`,
  description `-x a=b :id :branch` must arrive as they are) and that
  `.git/config` is unchanged, once glab is on PATH; `glab mr checkout`'s
  config writes are from its source, not a run), job traces and discussions (the API
  wants a sign-in even on a public project), a self-hosted GitLab whose
  host name lacks "gitlab", any write against a real GitLab, Windows. GitLab
  issues → a session on its own branch: see **GitHub issues → session**
  (2026-12-07). Not built: the issue queue for GitLab (GitHub only), the
  words "merge request" in the panel's buttons.
- **GitHub issues → session** (`github.rs list_issues / issue_detail`,
  `components/IssuesDialog.tsx`, `lib/issues.ts` pure + tested): the dialog
  lives in App (`issuesOpen`) so two doors open it — "GitHub issue…" /
  "GitLab issue…" in the Changes panel's ⋯ menu (gh-ready repositories, or glab-ready on a GitLab origin) and ⌘K
  "Start from a GitHub or GitLab issue…" (the dialog's own title is "Start
  from an issue" since 2026-12-07). **GitLab** (2026-12-07): the same two
  commands (`gh_issue_list` / `gh_issue_view`) answer from `gitlab.rs`
  when `main::on_gitlab`: `glab api --hostname <origin's host>
  projects/<origin>/issues?state=opened&order_by=updated_at&per_page=30
  [&search=][&scope=assigned_to_me]`, the issue by its `iid` and its newest
  20 notes (`sort=desc`). `parse_issue_detail` reads them the way
  `github::parse_issue` reads `gh issue view`: system notes out, the newest
  `ISSUE_COMMENTS` (8) people's notes, newest last, each and the
  description through `clean_body` with github.rs's caps (`COMMENT_BODY`
  1200, `ISSUE_BODY` 20 000; a note the cleaning empties is dropped), so
  the draft is built from the same text either way. Every row and detail
  carries `forge` (`"github"` / `"gitlab"`); `issuePrompt` writes `Work on
  {forge} issue #N` from it (a detail without it, as the issue queue's own,
  stays GitHub's), the row's link reads "Open the issue on GitLab", and a
  GitLab list has no queue ticks (`issuesForge` / `queueable`: the queue
  reads through `gh`). The dialog's forge is the folder's origin as GitInfo
  names it (`api.gitStatus(...).host`, the same test as the backend's
  `on_gitlab`) and else the rows, so an empty or failed list knows it too (the
  empty line reads "No open issues on GitLab.", `ws.issue.none` `{forge}`).
  "Start on its own branch" is the same code as for
  GitHub (`startFromIssue` → `createSession` with `worktree`, git consent
  through `withGitConsent`, `renviel/issue-<iid>-<title…>`, the draft saved
  before the session opens).
  Reads: `gh issue list --json … --limit 30 [--search=<text>]
  [--assignee=@me]` (the query is ONE `--search=<text>` argument, so a leading
  `-` can't become a flag; typing waits 300 ms) and `gh issue view <n> --json
  …,comments` (newest 8 comments, bots' HTML comments stripped). Two actions
  per issue, neither sends anything. **Fill the message**: `issuePrompt` =
  `Work on GitHub issue #N: title`, its URL, labels, the text (≤ 6000
  characters, then a "cut — the link has the rest" line) and the newest 3
  comments (≤ 600 each) → `addToDraft` of the open session. **Start on its own
  branch** → `createSession(profile, folder, { worktree,
  name: "issue-N <title>", title: "#N <title>", draft })`: the backend's
  `slug` makes `renviel/issue-N-<title…>` (≤ 40 characters, ASCII), the title
  is renamed, the prompt is saved as the new session's draft BEFORE it opens
  (Chat loads it). The folder is the repository's own checkout — a session that
  already sits in a worktree starts from `worktree.origin ?? repo`, not from its
  feature branch. Verified against real `gh` on cli/cli (list, search, view —
  the same ignored test as the PR panel) and in the browser mock (`?gh=`
  none · signedout; fill, a dev account starting a session). GitLab
  verified: Rust `a_gitlab_issue_reads_with_githubs_caps_and_stripping`
  (HTML comments, `<? ?>`, CDATA, system notes, an emptied note, both caps)
  and `a_gitlab_issue_is_read_on_origins_host_and_gets_its_branch_folder` (a
  fake glab in a repository with a planted `upstream` remote on another host:
  list and issue read on origin's host only, then `gitops::worktree_add`
  called directly with the dialog's `issue-<n> <title>` name makes
  `renviel/issue-7-…`, and a repository with a post-checkout hook is refused
  with `git:confirm:` before anything runs; `create_worktree_session`,
  `withGitConsent` and `startFromIssue` are the GitHub path's, not run here),
  vitest `issues.test.ts` "a GitLab issue" (the ticks: `queueable` and the
  dialog's wiring as source text, no render), and the browser
  mock `?gh=gitlab` (GitLab words, no ticks, a session started).
  Not verified: an enterprise host, a repository with issues switched off (gh's
  own error is shown as it is), Windows at runtime; for GitLab, glab itself
  (not installed here: the reads are the REST paths through the same `api`
  runner as the merge-request panel), a real GitLab project's issue and
  notes (the notes API wants a sign-in), internal notes (shown like any
  other note, as GitLab shows them to a member), and how GitLab's own
  renderer hides markup beyond what `clean_body` drops for GitHub.
- **Linear issues → message** (`linear.rs`, `components/LinearDialog.tsx`,
  `lib/linear.ts`; 2026-10-10).
  The GitHub flow's sibling, scoped small on purpose: list, search, detail, and
  **Fill the message** (`addToDraft`; nothing is sent). Doors:
  "Linear…" in the Changes panel's ⋯ menu (any repository: Linear isn't tied to one) and ⌘K "Start from a
  Linear issue…". **The key**: the person's own personal API key, typed once in the
  dialog, kept ONLY in the OS keychain / Credential Manager (`keyring`, service
  `com.renviel.app`, entry `linear-api-key`) — never in settings.json (so Settings
  export / import and Reset don't touch it), never in a file, a log or an error
  (`scrub` cuts it out of any text), never sent to the webview: the commands answer
  only `linear_status` (a bool) and `linear_connect` (who it belongs to). A pasted key
  must be one plain header value (`valid_key`: printable ASCII, no whitespace, ≤ 200).
  `linear_connect` checks it with a `viewer` query and stores it only when Linear
  accepts it; "Disconnect" / "Use another key" are in the dialog; a key Linear stops
  accepting turns the list into the connect form again. **Network**: the Rust side
  calls `https://api.linear.app/graphql` (the one host the key goes to) through
  `engine::http()` (20 s cap, reply ≤ 2 MB); the webview never calls Linear, so the
  CSP's `connect-src` is unchanged. A personal key is the whole `Authorization`
  header (no `Bearer`). Queries are fixed strings; the search text, "assigned to me"
  and ids travel as GraphQL VARIABLES (a test sends `x") { id } mutation {` and
  checks the query text is untouched); **only reads**, no mutation exists in the
  module. List = `issues(filter, first: 30, orderBy: updatedAt)` with open states
  (`state.type nin completed|canceled|duplicate`), a title `containsIgnoreCase`,
  `assignee.isMe`; an "ENG-123" finds that issue whatever its state
  (`team.key` + `number`). Detail = `issue(id)` by Linear's own id with the first 50
  comments sorted oldest first (the prompt keeps the newest 3, like GitHub's).
  Errors are codes the dialog translates (`linear:rejected` — 401/403 or
  `AUTHENTICATION_ERROR`, `linear:rate-limited` — 429 or `RATELIMITED`, which Linear
  sends with a 4xx, `linear:key-format`, `linear:unreachable:…`, `linear:http:N`) or
  Linear's own message. The issue text is third-party text: `stripInvisible` like a
  GitHub issue, and it lands in the draft for the person to read. Field and filter
  names were checked against Linear's published schema (`linear/linear`,
  `packages/sdk/src/schema.graphql`, 2026-10-10). The site's privacy text says the app "connects to other
  services" and, since 2026-10-21, names "services you connect it to yourself (such
  as an issue tracker or a tool server), with your own key or sign-in, directly from
  your computer" (general on purpose, no vendor names; nothing goes to Renviel).
  Verified: 5 Rust
  tests against a local fake server (never api.linear.app: headers, variables,
  rejected / rate-limited / unreachable, key scrubbed, comment order), 4 vitest, the
  dialog in the browser mock (`?linear=none` starts unconnected, `?linear=bad`
  rejects the key). The keychain round trip (set, read, overwrite, delete, read again,
  on a throwaway `linear-api-key-test-<pid>` account, never the real entry) passed on
  this Mac against the real keychain with no access prompt (ignored test
  `linear::tests::the_keychain_round_trips_a_key`). **Not verified**: a real Linear
  account or key (the schema was read, no live call was made), the keychain on
  Windows (Credential Manager) and a prompt for an app signed differently from the
  test binary, Linear's real rate-limit reply, Windows at runtime. Not built: Jira, GitLab, a "start on its own branch" door for
  Linear issues, a Linear section in Settings (the dialog holds connect / disconnect),
  issue-queue support.
- **Compare** (`components/Compare.tsx`, `lib/compare.ts` pure + tested):
  `/compare` or ⌘K → `CompareDialog` (task + two to four accounts, "Add a
  provider" up to `MAX_SIDES` 4 since 2026-10-26; `compareSidesProblem`) → one
  `create_worktree_session(…, compare = group)` per side from the open
  session's folder (`renviel/<MMDD-HHMM>-<provider>`; if one fails, the sides
  already made are discarded) → `sendTo` each → `ComparePage` in the main area (docks
  off; a sidebar pick closes it, like the MCP page): per side account,
  branch, status (`sideStatus`), live step/elapsed (`running_turns`),
  latest reply (sanitized markdown), duration/tokens, changed files
  (`session_diff`). "Keep this one" (only when no side runs) confirms,
  deletes the others with `discard` (worktree, uncommitted work and branch
  go) and clears the kept one's `compare` (`set_session_compare`) — it
  stays a normal worktree session for commit / push / PR. A side's chat
  shows "One side of a comparison — show both". Rules
  (`compareCandidates` / `compareProblem`): the sides are DIFFERENT
  providers (two accounts of
  one provider on one task read as getting around limits) and never an OpenCode coding plan or an endpoint plan
  (personal interactive use only). Both start from HEAD — uncommitted changes aren't included
  (the dialog says so). `done` of a compare side refreshes the session
  list (the page reads its sides from it).
- **Diffs + review comments**: `DiffView` (ChatExtras) renders
  `lib/diff.ts parseDiff` rows with old/new line numbers — file headers
  are skipped only between `diff --git` and the first hunk (a removed
  `-- x` line reads `--- x`) — unified or side by side (`splitRows`: a
  removed run pairs with the added run after it; one choice for every
  diff, localStorage `renviel-diff-mode`, toggle top-right on hover; `page`
  = "All diffs", which has the toggle in its head).
  With a `sessionId` (TurnFooter, Changes, History, Compare) each line's
  gutter "+" opens a comment box (Enter saves, Esc cancels and stops
  there); comments live per session and viewer in `lib/review.ts`
  (localStorage `renviel-review:<id>`, `useReview` over
  useSyncExternalStore; removed lines by their OLD number, the rest by the
  new one; the line's text rides along so the agent finds it after lines
  move). Chat's `ReviewBar` (above the composer) lists them — Clear (with
  Undo) / "Add to message" = `reviewPrompt` (localized, `@path` mentions,
  file then line order) appended to the draft; the person sends it —
  nothing goes to an agent by itself. Session delete / Delete all drop
  the session's comments.
- **Diff review: findings on the diff** (2026-10-22; `lib/diff-review.ts`
  pure + tested in `src/diff-review.test.ts`, `lib/use-diff-review.ts` App's
  driver, `lib/diff-review-api.ts` its context, `components/DiffReview.tsx`,
  `locales/diff-review.ts`). The Changes panel's **Review** (header row; only
  with changes; off while a turn or another second opinion runs) opens a
  picker (`reviewerCandidates`): signed-in accounts with a read-only mode,
  never interactive-only, never the session's own; another provider
  first and preselected, the session provider's other accounts
  after them and none of those right after a usage limit (Provider terms).
  The run IS a second opinion: `second_opinion` with `question` =
  `reviewQuestion` (the changed files and their changed lines, read from each
  file's `session_diff`; "a one-line summary, then a ```json list
  `[{file, line, severity, title, body}]`"; English, the answer's words in the
  UI language), awaited with App's `waitDone("<sid>::second")` registered
  before the start; the reply = the newest `agent/second` since then. A
  stopped or failed review gives no findings. `parseReviewReply`: a fenced
  block (json first) or a bare list starting a line, a `{findings: […]}`
  wrapper, trailing commas; unknown fields ignored; it must hold finding-like
  entries (quoted JSON is no review); ≤ 50 findings (repeats, non-findings
  and the rest counted as skipped); text through `stripInvisible`, control
  characters out, capped; a line is a positive integer (`"L12"`, `"12-14"`,
  `a.ts:12`); a path becomes relative to the session's folder, an extra
  folder's file keeps its absolute path (`changeKey`, the Changes panel's
  key), and `..`, `~` or an absolute path elsewhere leaves the finding
  without a file. Stored in `lib/review.ts` beside the person's comments
  (`ReviewComment.finding {run, profile, provider, reviewer, severity, title,
  selected}`; a new review by the same account replaces its earlier findings
  nobody picked) plus a `ReviewRun` (`renviel-review-runs:<sid>`, the reply's
  ts) for the answer's card: "reviewed the changes", the answer without its
  list, "N findings · Show in Changes" / no problems / "No line findings were
  found" (a plain answer: nothing stored). Only the Changes panel's diffs
  (`FileChangeRow findings`, the whole-session span the reviewer read) draw a
  finding under its line (severity, reviewer, title, body, **Fix this** /
  Dismiss), those outside the hunks under the diff; the panel lists the rest
  ("Not on the current diff" = a file no longer changed, "No file or line
  given"). Fix this picks it (the line's text kept); the review bar = the
  person's comments + picked findings (`forMessage`), Clear deletes comments
  and unpicks findings (Undo), Add to message = `reviewPrompt` (a finding
  adds "Finding (severity): title" and its body, and the request says
  findings are another agent's, to be checked) into the draft: nothing is
  sent by itself. Comment and finding boxes now keep to a diff's visible
  width (`sticky left-0 w-[100cqw]`, `@container` only on reviewable diffs,
  not on an approval card's). Mock: a review question gets five findings (on
  a line, outside the hunks, another file, an unchanged file, no file);
  `?review=plain` answers in prose. Verified: 25 vitest (parser, paths,
  candidates, store, the driver against a fake app), the browser mock in both
  themes (picker and its keys, running row, findings on the diff, the bar,
  the draft, a plain answer, a running turn). Not verified: a
  real account's review (whether real models keep the format and the line
  numbers), WKWebView / WebView2 (sticky + `cqw` in a table cell), Windows
  paths at runtime, a window reload mid-review (the answer then stays a plain
  second-opinion card, nothing placed). Not built: Claude `/code-review` as a
  native reviewer (Codex's own reviewer: next bullet), severity filters, a
  re-review that resolves old findings, a door in the turn footer (it is
  full).
- **Claude's own reviewer in the diff review** (2026-11-26;
  `engine::review_prompt`, `StreamEvent::ReviewFindings`,
  `main::second_opinion` (`claude_review`), `lib/diff-review.ts
  parseClaudeReview / CLAUDE_REVIEW`, `src/claude-review.test.ts`). Claude
  accounts get a "Claude review" tag in Changes → Review. The side run sends
  the bare `/code-review medium <the session's changed files>` (it must be the
  message's first words; paths with whitespace or a leading dash are left
  out; none = the CLI's own default, the branch against the default branch
  plus the working tree) in the read-only `plan` mode. Probed on claude
  2.1.332 against fake-anthropic: the command reports with a `ReportFindings`
  tool call (`{level, findings: [{file, line, summary, short_summary,
  failure_scenario, severity: important | pre_existing | nit, category}]}`),
  accepted in plan mode ("1 finding reported."); the final text carries
  nothing. The parser turns the call's input into `ReviewFindings` (never a
  chat event); the stored `agent/second` holds that JSON with `detail:
  "claude-review"` (important → high, pre_existing → medium, nit → low), and
  the chat card says how many it found instead of showing JSON. No call → the
  reviewer's words, read like any reviewer's.
- **Codex's own reviewer in the diff review** (2026-11-14;
  `codex_rpc::TurnSpec.review`, `codex_rpc::review_target` /
  `review_instructions`, `main::second_opinion(native_review)`,
  `lib/diff-review.ts parseCodexReview / nativeReviewer / CODEX_REVIEW`,
  `src/codex-review.test.ts`). Changes → Review lists Codex accounts with a
  "Codex review" tag. For them, `startSecond(..., native = true)` →
  `second_opinion` runs the app-server (read-only policy, a new thread, the
  account's model) and sends `review/start {threadId, target, delivery:
  "inline"}` instead of `turn/start`. The target: a branch folder is reviewed
  against its `Worktree.base` (`baseBranch`); any other session gets `{type:
  "custom", instructions}`, the diff review's question (the session's files
  and changed lines) without its JSON answer-format block (the block runs from
  the line starting "Answer with a one-line summary" to the line starting "Use
  a file path from the list"; codex-review.test.ts keeps them in step). It is
  never `uncommittedChanges`: that misses committed work and picks up the
  person's own edits, and the checkpoints live in a shadow repository, so no
  commit names the span. A folder outside git falls back to the review
  question. Checked against `generate-ts` of codex 0.169.0: ReviewTarget =
  uncommittedChanges | baseBranch {branch} | commit {sha, title} | custom
  {instructions}, and the answer is {turn, reviewThreadId}. v2 does NOT carry
  structured findings: `exitedReviewMode.review` is the text Codex renders
  (codex-rs review_format.rs), and Codex repeats it as an agentMessage. The
  driver takes that one answer, or the exitedReviewMode text at
  turn/completed if no agent message repeated it. The reviewer's raw JSON
  agentMessage arrives only as item/started and isn't shown. The stored
  `agent/second` gets `detail: "codex-review"`, and the frontend reads it with
  `parseCodexReview`: the overall explanation, the heading "Review comment:" /
  "Full review comments:", then `- [Pn] title — <abs path>:<start>-<end>` with
  the body indented two spaces. P0/P1 are high, P2 medium, P3 low. Paths go
  through `findingPath`, so they are relative to the session folder and an
  extra folder keeps its absolute key. A rendered review with no heading is a
  plain answer (`json: false`): Codex renders a clean review, an off-format
  reviewer reply and its own "Reviewer failed to output a response." the same
  way, so no clean review is claimed. The card shows only the explanation
  (`replySummary(text, true)`). A codex that refuses `review/start` in the
  handshake (`rpc_failed`) gets the review question on `exec`, which is read
  like any reviewer's answer. `fake-responses.py` answers a request carrying
  Codex's review rubric (`overall_correctness`) with `FAKE_REVIEW` (else one
  default finding). Verified: unit tests (request shape, the answer once, the
  fallback, the target rule on a real git dir), the ignored
  `codex_rpc::tests::real_app_server_review` on codex-cli 0.155.1 and 0.169.0
  (both targets; the header has the command), vitest, the browser mock (the
  picker, findings on the diff). Not verified: a real account's review, a
  `commit` target (not used), Windows.
- **Issue queue** (`lib/issue-queue.ts` pure rules, `lib/issue-queue-driver.ts` the
  driver, `issue_queue.rs` backend, `IssueQueueDialog` / `IssueQueueSection`, Issues
  dialog ticks + "Queue N issues…"; GitHub only: a GitLab repository's list
  shows no ticks, since 2026-12-07, and `issue_queue_read` /
  `issue_queue_branches` refuse a folder whose origin is GitLab
  (`issue_queue::GITLAB_REFUSED`, `on_gitlab`) since gh would answer for a
  GitHub remote beside it and read other issues with the same numbers):
  turns ticked GitHub issues into unattended runs,
  one after another (one or two at a time, inside the two unattended turns every
  source shares), through the automation runner (its session, time limit of 10–30
  min and inbox row; `RunSpec.note_name`, `recordOnly`, `annotate` were added for
  it). Two modes: a plan (read-only, any issue) or the work on its own branch
  (nothing is pushed, merged or opened as a PR). An
  agent that changes files reads only what the owner, a member or a collaborator
  wrote, or an issue a person ticked "I read this issue" for (held to the text that
  was read: the dialog reads the issues WITH their text, shows the title and text it
  hashed under "Show the text" (`queue-text-N`, invisible characters spelled out) and
  offers the tick only after that (`rowGate` `canTick`); the fingerprint is the whole
  SHA-256 of `<title length>:<title>\n<clean_body>`, so a changed text is left out);
  outsiders' comments never reach a changing run, and a queue runs only on a
  Claude, Codex or Pi account, started with every MCP server off
  (`McpApproval::Off`; `automations::shares_mcp_trust` refuses the other CLIs,
  which load servers from their own settings and plugins too). The text goes in English between marker lines
  with a random part, stripped of invisible characters, with a reminder after it that
  it is data; the agent's note calls a run "Issue #N", never the issue's title. Each
  issue is re-read right before its turn. A branch that exists already
  (`branch_checks`, same stem `worktree_add` uses) leaves the issue out instead of
  starting `…-2`. The queue stops on Stop, a usage limit or failure (when the box
  says so), the account becoming interactive-only (OpenCode coding plans
  and endpoint plans are refused up front, as are Claude "Ask" and Codex "Supervised", which would
  wait for an answer nobody gives), or a missing folder. An account in an unrestricted
  mode (YOLO, Bypass, Full access, Force) gets a warning, not a block. The project's
  check after each run shows on the inbox row. Verified: vitest (rules 61, driver
  against the real runner with a fake app 39), `issue_queue::tests` incl. a real git
  repo for the branch check, the browser mock (`?queue`), and `cargo test issue_queue
  -- --ignored` against real `gh` on cli/cli (author association, fingerprints, urls).
  Not verified: a real account's queued run, a real merge-less end-to-end on a real
  repo, Windows at runtime, whether a model resists a prompt injection (the framing is
  soft, the permission mode and the author filter are the hard limits).
