// Dev only (the plain-browser mock, see mock-ipc.ts): the branch-folder
// commands of src-tauri/src/worktrees.rs, so the New session dialog's base and
// branch name and Settings → Data's branch folders can be clicked through. A
// few branches to start from (a folder under /tmp/plain is no repository, one
// under /tmp/empty has no commit), the demo repository has a .worktreeinclude,
// and the list holds a clean, a changed, a capped and an unused folder plus
// every branch folder a session made here.
import { emit as emitLocal } from "@tauri-apps/api/event";
import { NOT_MINE } from "./mock-automations";
import { ownStem, shortRef, type BranchChoices, type IncludeReport, type WorktreeRow } from "../lib/worktree-options";

type Row = Record<string, any>;

interface Ctx {
  root: string;
  sessions: Row[];
  sleep: (ms: number) => Promise<unknown>;
}

const HOME = "/Users/me/.renviel/worktrees";
const GB = 1024 * 1024 * 1024;

export function createWorktreesMock(ctx: Ctx) {
  const now = Math.floor(Date.now() / 1000);
  const ref = (name: string, hoursAgo: number) => ({
    name,
    label: shortRef(name),
    remote: name.startsWith("refs/remotes/"),
    when: now - Math.round(hoursAgo * 3600),
  });
  const refs = [
    ref("refs/heads/feature/auth-flow", 2),
    ref("refs/heads/main", 5),
    ref("refs/remotes/origin/main", 5),
    ref("refs/remotes/origin/feature/auth-flow", 6),
    ref("refs/heads/fix/login-redirect", 50),
    ref("refs/remotes/origin/docs/readme", 120),
    ref("refs/heads/release/1.2", 300),
  ];
  // folders the list starts with: path → [repo, branch, state, bytes, capped]
  const folders: { path: string; repo: string | null; branch: string | null; state: WorktreeRow["state"]; bytes: number; capped: boolean }[] = [
    { path: `${HOME}/demo-1a2b3c4d/0929-1512`, repo: ctx.root, branch: "renviel/0929-1512", state: "clean", bytes: 412 * 1024 * 1024, capped: false },
    { path: `${HOME}/demo-1a2b3c4d/fix-auth`, repo: ctx.root, branch: "renviel/fix-auth", state: "changes", bytes: 1.3 * GB, capped: false },
    { path: `${HOME}/web-9f8e7d6c/issue-14-dark-mode`, repo: "/work/web", branch: "renviel/issue-14-dark-mode", state: "clean", bytes: 10 * GB, capped: true },
    { path: `${HOME}/web-9f8e7d6c/1001-0930`, repo: "/work/web", branch: null, state: "clean", bytes: 96 * 1024 * 1024, capped: false },
    { path: `${HOME}/gone-0f0f0f0f/old`, repo: null, branch: null, state: "unknown", bytes: 3 * 1024 * 1024, capped: false },
  ];
  const sessionsIn = (path: string) =>
    ctx.sessions.filter((s) => String(s.workdir).startsWith(path)).map((s) => ({ id: String(s.id), title: String(s.title) }));
  // the branch folders sessions made in this mock (create_worktree_session / set_session_worktree)
  const made = () =>
    ctx.sessions
      .filter((s) => s.worktree && String(s.workdir).startsWith("/tmp/worktrees/"))
      .map((s) => ({ path: String(s.workdir), repo: String(s.worktree.repo), branch: String(s.worktree.branch), state: "clean" as const, bytes: 48 * 1024 * 1024, capped: false }));
  const all = () => [...folders, ...made().filter((m) => !folders.some((f) => f.path === m.path))];
  const rows = (): WorktreeRow[] =>
    all().map((f) => ({ path: f.path, repo: f.repo, branch: f.branch, state: f.state, sessions: sessionsIn(f.path) }));
  const taken = () =>
    [...ctx.sessions.map((s) => s.worktree?.branch), ...folders.map((f) => f.branch)]
      .filter((b): b is string => typeof b === "string" && b.startsWith("renviel/"))
      .map((b) => b.slice("renviel/".length).toLowerCase());

  // `?cleanup`: the automatic cleanup (worktrees.rs start_cleanup) removes the
  // unused clean folders a few seconds after launch and says so
  if (new URLSearchParams(location.search).has("cleanup")) {
    setTimeout(() => {
      const gone = folders.filter((f) => f.state === "clean" && sessionsIn(f.path).length === 0);
      for (const f of gone) folders.splice(folders.indexOf(f), 1);
      void emitLocal("worktrees-cleaned", { removed: gone.map((f) => f.path), bytes: gone.reduce((n, f) => n + f.bytes, 0), failed: 0 });
    }, 3000);
  }

  return (cmd: string, a: Row): unknown => {
    switch (cmd) {
      case "git_branch_choices": {
        const dir = String(a.workdir ?? "").trim();
        const none: BranchChoices = { repo: false, has_commit: false, head: null, head_commit: null, refs: [], more: false, taken: [], include_file: false };
        if (dir.startsWith("/tmp/plain")) return ctx.sleep(150).then(() => none);
        if (dir.startsWith("/tmp/empty")) return ctx.sleep(150).then(() => ({ ...none, repo: true }));
        const c: BranchChoices = { repo: true, has_commit: true, head: "main", head_commit: "4e1f2a9", refs, more: false, taken: taken(), include_file: dir.startsWith(ctx.root) };
        return ctx.sleep(250).then(() => c);
      }
      case "list_worktrees":
        return ctx.sleep(300).then(rows);
      case "worktree_disk_size": {
        const f = all().find((x) => x.path === a.path);
        if (!f) throw "not a branch folder";
        return ctx.sleep(f.capped ? 900 : 250).then(() => ({ bytes: f.bytes, capped: f.capped }));
      }
      case "remove_worktree": {
        const at = folders.findIndex((x) => x.path === a.path);
        const r = rows().find((x) => x.path === a.path);
        if (!r) throw "not a branch folder";
        if (r.sessions.length) throw "worktree:in-use";
        if (r.state === "changes") throw "worktree:dirty";
        if (r.state === "unknown") throw "worktree:unknown";
        if (at >= 0) folders.splice(at, 1);
        return ctx.sleep(300).then(() => null);
      }
      case "remove_unused_worktrees": {
        const gone = rows().filter((r) => r.state === "clean" && r.sessions.length === 0).map((r) => r.path);
        for (const p of gone) {
          const at = folders.findIndex((x) => x.path === p);
          if (at >= 0) folders.splice(at, 1);
        }
        return ctx.sleep(400).then(() => ({ removed: gone, failed: 0 }));
      }
      default:
        return NOT_MINE;
    }
  };
}

/** create_worktree_session's options in the mock: the branch name (taken =
 *  refused, like gitops.rs), the base's short name, and what the demo
 *  repository's .worktreeinclude copies. */
export function mockBranchFolder(a: Row, stemOf: (name: string) => string, sessions: Row[]) {
  const own = typeof a.options?.branch === "string" && a.options.branch.trim() ? a.options.branch : null;
  const stem = own ? ownStem(own) : stemOf(String(a.name));
  if (own && !stem) throw "worktree:bad-name";
  if (own && sessions.some((s) => s.worktree?.branch === `renviel/${stem}`)) throw `worktree:exists:renviel/${stem}`;
  const base = typeof a.options?.base === "string" && a.options.base ? shortRef(a.options.base) : "main";
  return { stem, base, included: a.options?.include ? mockIncluded() : undefined };
}

export function mockIncluded(): IncludeReport {
  return { copied: [".env", ".env.local"], skipped: [], more: 0 };
}
