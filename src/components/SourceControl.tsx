import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type MouseEvent, type MutableRefObject, type SetStateAction } from "react";
import { ChevronDown, GitBranch, GitCommitHorizontal, GitPullRequest, Info, Loader2, RefreshCw, Upload, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, GitInfo, PrPanelData, Profile, RepoBlock, Session } from "../api";
import { withGitConsent } from "@/lib/git-consent";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { ICON_BTN_SM } from "@/lib/chrome";
import { baseName } from "@/lib/platform";
import { sessionTurns } from "@/lib/session-history";
import { commitMessage, draftAccount, draftAccounts } from "@/lib/git-text";
import { blockKey, extraBlocks, repoNames } from "@/lib/multi-repo";
import { canPr, gitSteps, toPush, type GitStep } from "@/lib/next-step";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AiTextButton } from "./AiTextButton";
import { usePullRequest } from "./PrPanel";
import { toastFolderTrust } from "./FolderTrustCard";
import { StageGroups } from "./StageGroups";
import { bumpGitWrites, gitRefusal, gitWrites, useGitWrites } from "@/lib/git-stage";
import { codeText, GIT_MISSING } from "@/lib/backend-codes";
import { composing, enterKey } from "@/lib/ime";
import { keepKnown, SETTLE_MS } from "@/lib/pr";
import { notePanel } from "@/lib/pr-seen";

// The foot of the Changes panel, over the user's OWN git (gitops.rs): one line
// per repository with ONE button, what comes next (owner, 2026-12-24;
// lib/next-step.ts): commit, push, open the pull request, then what the pull
// request waits for (PrPanel.tsx over github.rs). What else is possible now is
// behind the button's arrow. Separate from the shadow checkpoints behind undo,
// which never touch this repo. When some of the session's extra folders are
// repositories of their own, each gets a line of its own after the session's
// (multi_repo.rs), and everything on a line acts on its repository.

type Busy = "commit" | "push" | "pr" | null;
/** the AI text being written (git_text.rs) */
type Writing = "commit" | "pr" | null;

// per session object (they are replaced, never changed in place): it walked
// the whole transcript at every render of the panel
const suggested = new WeakMap<Session, string>();

/** a commit message to start from: the latest request's first line */
export function suggestedMessage(session: Session): string {
  const hit = suggested.get(session);
  if (hit !== undefined) return hit;
  const last = sessionTurns(session).at(-1);
  const line = (last?.request ?? session.title).split("\n").find((l) => l.trim())?.trim() ?? "";
  const out = line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
  suggested.set(session, out);
  return out;
}

/** A press that confirms: not the second half of a double click. A box's button
 *  comes to lie right under the one that opened it, and the next step's under
 *  the one just done: a double click committed without the message being seen. */
const once = (run: () => void) => ({
  // Windows' webview gives the pressed button the focus: the field that just
  // opened would lose it, and the first space typed would press Commit
  onMouseDown: (e: MouseEvent) => {
    if (e.detail > 1) e.preventDefault();
  },
  onClick: (e: MouseEvent) => {
    if (e.detail < 2) run();
  },
});

/** a repository gh can talk to: on GitHub, gh installed, on a branch */
// a forge whose CLI is here: GitHub with gh, GitLab with glab (gitlab.rs)
const ghReady = (i: GitInfo) => i.repo && !!i.branch && ((i.gh && i.host === "github") || (!!i.glab && i.host === "gitlab"));

/** The foot of the Changes panel: for the session's own repository, then for
 *  each repository among its extra folders, one line with what comes next.
 *  An extra repository with nothing to do has no line. With only the session's own
 *  repository there is no extra call either. */
export function SourceControl({
  session,
  running,
  visible = true,
  onOwn,
  written = null,
  staging = false,
}: {
  session: Session;
  running: boolean;
  visible?: boolean;
  /** what the panel's own stage buttons answered last, and one is at work */
  written?: GitInfo | null;
  staging?: boolean;
  /** the session's own repository as it was last read (the panel's menus) */
  onOwn?: (i: GitInfo | null) => void;
}) {
  const t = useT();
  const sid = session.id;
  const extraKey = (session.extra_dirs ?? []).join("\n");
  // the list belongs to the session and folders it was read for: one read for
  // another session (or before a folder was removed) draws no line the
  // backend would refuse
  const placeKey = `${sid}\n${session.workdir}`;
  const listKey = `${placeKey}\n${extraKey}`;
  const [repos, setRepos] = useState<{ key: string; place: string; list: RepoBlock[] } | null>(null);
  // AI text: accounts that can run read-only and the person's pick, for every repository
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [aiId, setAiId] = useState<string | null>(null);
  // the repository whose text is being written ("" = the session's own): the
  // backend writes one text per session at a time
  const [drafting, setDrafting] = useState<string | null>(null);
  const lastDraft = useRef<Promise<unknown>>(Promise.resolve());
  const seq = useRef(0);

  useEffect(() => {
    setRepos(null);
    setDrafting(null);
    let live = true;
    void api.listProfiles().then((p) => live && setProfiles(p)).catch(() => {});
    return () => {
      live = false;
    };
  }, [sid]);

  // which repositories the folders are in: again after every turn (one may
  // have been made) and when the extra folders change
  useEffect(() => {
    const n = ++seq.current;
    if (!extraKey) {
      setRepos(null);
      return;
    }
    api.gitRepos(sid).then(
      (list) => {
        if (n === seq.current) setRepos({ key: listKey, place: placeKey, list });
      },
      () => {
        if (n === seq.current) setRepos(null);
      },
    );
  }, [sid, listKey, placeKey, extraKey, session.updated_at]);

  // while a changed folder list is read, the lines of the folders still in it
  // stay: a half-written message in one of them would be lost
  const kept = new Set(session.extra_dirs ?? []);
  const list = repos?.key === listKey ? repos.list : repos?.place === placeKey && extraKey ? repos.list.filter((b) => !b.folder || kept.has(b.folder)) : null;
  const extras = extraBlocks(list);
  const ownRoot = list?.find((b) => !b.folder)?.root ?? null;
  const ownPath = ownRoot ?? session.workdir;
  const names = repoNames(ownPath, extras);
  // what went through, for a screen reader: the line itself shows the step
  // after it, and a toast would lie over that very button. Here, since a line
  // with nothing left to do goes away
  const [done, setDone] = useState("");
  const shared = { onDone: setDone, session, running, visible, profiles, aiId, onPick: setAiId, drafting, onDrafting: setDrafting, lastDraft };

  return (
    <>
      <span className="sr-only" role="status">
        {done}
      </span>
      {/* by session: what a commit or push of the one left behind answers must not land in this one */}
      <RepoFoot
        key={`${sid}\nown`}
        {...shared}
        onInfo={onOwn}
        written={written}
        staging={staging}
        name={extras.length ? { label: names.get("") ?? baseName(ownPath), tip: t(ownRoot ? "mr.tip.own" : "mr.tip.ownFolder", { path: ownPath }) } : undefined}
      />
      {extras.map((b) => (
        <RepoFoot
          key={`${sid}\n${b.folder}`}
          {...shared}
          folder={b.folder}
          worktree={b.worktree}
          name={{ label: names.get(blockKey(b)) ?? baseName(b.folder), tip: t("mr.tip.extra", { path: b.root ?? b.folder }) }}
        />
      ))}
    </>
  );
}

const PRIMARY =
  "flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-primary px-2.5 text-label font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:opacity-50";
/** the same step on an extra repository's line: one filled button in the panel */
const SECOND =
  "flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-label font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
const QUIET =
  "flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-label text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
/** a box's buttons, in view while the rest of it scrolls */
const BOX_ACTIONS = "sticky bottom-0 -mx-3 -mb-2.5 mt-0.5 flex items-center gap-1 bg-background px-3 pb-2.5 pt-1.5";
const FIELD =
  "w-full rounded-md border border-border bg-transparent px-2 text-label outline-none placeholder:text-muted-foreground/80 kbd:focus:border-ring";

/** One repository's line. `folder` = the extra folder it acts on (every git
 *  call names it; undefined = the session's own folder); `name` = said once
 *  several repositories show. A step that needs words (a commit's message, a
 *  pull request's title) opens its box in the line's place. */
function RepoFoot({
  session,
  running,
  visible,
  folder,
  worktree,
  name,
  profiles,
  aiId,
  onPick,
  drafting,
  onDrafting,
  lastDraft,
  onInfo,
  written = null,
  staging = false,
  onDone,
}: {
  session: Session;
  running: boolean;
  visible: boolean;
  folder?: string;
  /** an extra folder that is a branch folder (linked worktree) */
  worktree?: boolean;
  name?: { label: string; tip: string };
  profiles: Profile[];
  /** the account the person picked for the AI text (shared by the blocks) */
  aiId: string | null;
  onPick: (id: string) => void;
  /** the block whose AI text is being written ("" = the session's own); null = none */
  drafting: string | null;
  onDrafting: Dispatch<SetStateAction<string | null>>;
  /** the last text asked for: the backend takes the next one once it has ended */
  lastDraft: MutableRefObject<Promise<unknown>>;
  onInfo?: (i: GitInfo | null) => void;
  /** a stage made in the panel above (the session's own repository only) */
  written?: GitInfo | null;
  staging?: boolean;
  /** says a commit or push that went through ("" = the next one begins) */
  onDone: (text: string) => void;
}) {
  const t = useT();
  const sid = session.id;
  const me = folder ?? "";
  const [info, setInfo] = useState<GitInfo | null>(null);
  // why the status read failed
  const [failed, setFailed] = useState<string | null>(null);
  // the branch's pull request with its checks (null = not read yet / n.a.)
  const [panel, setPanel] = useState<PrPanelData | null>(null);
  const [prLoading, setPrLoading] = useState(false);
  const [loadedAt, setLoadedAt] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const [box, setBox] = useState<"commit" | "pr" | null>(null);
  const [message, setMessage] = useState("");
  // the box's own list is staging: what Commit takes isn't known until it answers
  const [choosing, setChoosing] = useState(false);
  const [showHint, setShowHint] = useState(false);
  // null = not chosen: a conflict opens them, and they stay open once it is solved
  const [showFiles, setShowFiles] = useState<boolean | null>(null);
  // the pull request's own title and description (empty = the latest request, no body)
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [writing, setWriting] = useState<Writing>(null);
  const writeSeq = useRef(0);
  const writingNow = useRef(false);
  const seq = useRef(0);
  const statusSeq = useRef(0);
  const prSeq = useRef(0);
  // the last read of the pull request failed: asked again at the next chance
  const prUnread = useRef(false);
  const known = useRef<PrPanelData | null>(null);
  const showPanel = useCallback((p: PrPanelData | null) => {
    known.current = p;
    setPanel(p);
  }, []);
  // a push or a new pull request just went out: its checks aren't listed yet
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const settle = useCallback(() => {
    clearTimeout(settleTimer.current);
    setSettling(true);
    settleTimer.current = setTimeout(() => setSettling(false), SETTLE_MS);
  }, []);
  useEffect(() => () => clearTimeout(settleTimer.current), []);

  /** drops the text being written: the person writes it, or what it was for
   *  is done or gone */
  const cancelWriting = useCallback(() => {
    if (!writingNow.current) return;
    writingNow.current = false;
    writeSeq.current++;
    setWriting(null);
    onDrafting((d) => (d === me ? null : d));
    void api.stopTurn(`${sid}::draft`).catch(() => {});
  }, [sid, me, onDrafting]);
  // a line that goes takes the text being written for it along
  useEffect(() => cancelWriting, [cancelWriting]);

  /** reads the pull request again (no status call) — the refresh button, the
   *  checks poll and what follows a merge */
  const reloadPr = useCallback(async () => {
    const n = ++prSeq.current;
    setPrLoading(true);
    try {
      const read = await api.gitPrPanel(sid, folder).catch((e): PrPanelData => ({ status: "error", message: String(e), pr: null, checks: [] }));
      if (n !== prSeq.current) return;
      prUnread.current = read.status === "error";
      const p = keepKnown(known.current, read);
      showPanel(p);
      setLoadedAt(Date.now());
      // the daily brief counts its failing checks from this read (lib/pr-seen.ts)
      if (!folder) notePanel(sid, p);
    } finally {
      if (n === prSeq.current) setPrLoading(false);
    }
  }, [sid, folder, showPanel]);
  /** what was known is over (a pull request made, or merged): nothing is
   *  offered until it is read again */
  const forgetPr = useCallback(() => {
    prSeq.current++;
    showPanel(null);
    setPrLoading(true);
  }, [showPanel]);

  const branch = useRef<string | null | undefined>(undefined);
  /** a new status; another branch has another pull request (unknown until
   *  it is read) and none of the open box's words are about it */
  const take = useCallback(
    (i: GitInfo, readPr: boolean) => {
      const first = branch.current === undefined;
      const moved = !first && branch.current !== i.branch;
      branch.current = i.branch;
      setInfo(i);
      setFailed(null);
      if (moved) {
        showPanel(null);
        setBox(null);
        setPrTitle("");
        setPrBody("");
        cancelWriting();
      }
      if (!moved && !first && !readPr && !prUnread.current) return;
      if (ghReady(i)) void reloadPr();
      else {
        prSeq.current++;
        prUnread.current = false;
        showPanel(null);
        setPrLoading(false);
      }
    },
    [reloadPr, showPanel, cancelWriting],
  );
  // a read that began before a write knows nothing of it
  const wrote = useRef(0);
  const onWrite = useCallback(
    (i: GitInfo) => {
      wrote.current++;
      statusSeq.current++;
      take(i, false);
    },
    [take],
  );
  const reading = useRef(false);
  // something was written while a full read was on its way: it may have read
  // from before that, so the status is read once more when it is done
  const again = useRef(false);
  const againRef = useRef<() => void>(() => {});
  const load = useCallback(async () => {
    const n = ++seq.current;
    reading.current = true;
    try {
      let i: GitInfo;
      let w: number;
      do {
        w = wrote.current;
        i = await api.gitStatus(sid, folder);
        if (n !== seq.current) return;
      } while (w !== wrote.current);
      take(i, true);
    } catch (e) {
      if (n === seq.current) {
        setInfo(null);
        setBox(null);
        setFailed(String(e));
        prUnread.current = true;
        setPrLoading(false);
      }
    } finally {
      if (n === seq.current) {
        reading.current = false;
        if (again.current) againRef.current();
        again.current = false;
      }
    }
  }, [sid, folder, take]);
  // stable identities for usePullRequest's timers
  const refreshPr = useCallback(() => void reloadPr(), [reloadPr]);
  const onMerged = useCallback(() => {
    forgetPr();
    void load();
  }, [forgetPr, load]);

  // again after every turn (updated_at moves) and on another session; only while the panel is on screen, and once it comes back: a hidden panel
  // ran git status and gh pr view at every turn's end
  useEffect(() => {
    if (visible) void load();
  }, [load, session.updated_at, visible]);
  // the panel's stage buttons and an edit elsewhere move what is uncommitted:
  // the status alone is read again (no pull request call)
  const writes = useGitWrites(sid);
  const seenWrites = useRef(writes);
  const statusOnly = useCallback(() => {
    if (reading.current) {
      again.current = true;
      return;
    }
    const n = seq.current;
    const m = ++statusSeq.current;
    const read = api.gitStatus(sid, folder);
    read.then((i) => n === seq.current && m === statusSeq.current && take(i, false)).catch(() => {});
  }, [sid, folder, take]);
  againRef.current = statusOnly;
  useEffect(() => {
    if (seenWrites.current === writes) return;
    seenWrites.current = writes;
    if (visible) statusOnly();
  }, [writes, visible, statusOnly]);
  useEffect(() => {
    if (!visible) return;
    window.addEventListener("focus", statusOnly);
    return () => window.removeEventListener("focus", statusOnly);
  }, [visible, statusOnly]);
  // (before the paint: Commit is never drawn with the older answer)
  const writtenHere = useRef(written);
  useLayoutEffect(() => {
    if (!written || written === writtenHere.current) return;
    writtenHere.current = written;
    onWrite(written);
  }, [written, onWrite]);
  useEffect(() => onInfo?.(info), [info, onInfo]);

  const accounts = draftAccounts(profiles);
  const writer = draftAccount(profiles, session.profile_id, aiId);
  // another block's text is being written (one per session at a time)
  const aiElsewhere = drafting !== null && drafting !== me;

  /** asks the account to write the commit message or the PR text; the answer
   *  only fills the boxes */
  const write = async (kind: "commit" | "pr") => {
    if (!writer || writing || aiElsewhere) return;
    const n = ++writeSeq.current;
    writingNow.current = true;
    setWriting(kind);
    onDrafting(me);
    try {
      // one given up a moment ago has to end first
      await lastDraft.current;
      if (n !== writeSeq.current) return;
      const asked = api.draftGitText(sid, kind, writer.id, folder);
      lastDraft.current = asked.catch(() => {});
      const d = await asked;
      if (n !== writeSeq.current) return;
      if (kind === "commit") setMessage(commitMessage(d));
      else {
        setPrTitle(d.title);
        setPrBody(d.body);
      }
    } catch (e) {
      // "stopped" = the person pressed stop
      // an untrusted folder: said with a "Trust this folder" toast instead
      if (n === writeSeq.current && String(e) !== "stopped" && !toastFolderTrust(sid, e))
        toast.error(t("ws.ai.failed", { error: String(e) }));
    } finally {
      if (n === writeSeq.current) {
        writingNow.current = false;
        setWriting(null);
        onDrafting(null);
      }
    }
  };

  const act = async (what: Busy, label: string, run: () => Promise<void>) => {
    setBusy(what);
    refocus.current = "line";
    onDone("");
    try {
      await run();
    } catch (e) {
      toast.error(gitRefusal(e, t) ?? t("ws.git.failed", { what: label, error: String(e) }));
    } finally {
      setBusy(null);
      // a commit / push moved the index or HEAD: the git scopes read again
      // (this line does it by itself, with its pull request)
      bumpGitWrites(sid);
      seenWrites.current = gitWrites(sid);
      void load();
    }
  };

  // undefined = whether there is one isn't known (being read, or the read
  // failed): "Create" stood there over an open pull request
  const pr = panel?.pr ?? (info && ghReady(info) && (!panel || panel.status === "error") ? undefined : null);
  const steps = info?.repo ? gitSteps(info, pr) : { main: null, others: [] };
  const pull = usePullRequest({
    session,
    folder,
    worktree,
    info,
    panel,
    loading: prLoading,
    loadedAt,
    running,
    visible,
    settling,
    onlyNext: !steps.main,
    onRefresh: refreshPr,
    onMerged,
  });

  // a box whose step went away (committed elsewhere, a pull request opened)
  // closes for good: left open and hidden, it came back at the next change
  // and took the keyboard. A pull request's words stay while files change
  // under them; opening it waits for a commit
  const boxOk = !!info?.repo && (box === "pr" ? canPr(info) && panel?.pr?.state !== "OPEN" : !!box && [steps.main, ...steps.others].includes(box));
  useEffect(() => {
    if (box && info && !boxOk) setBox(null);
  }, [box, info, boxOk]);
  // a closed box, or a button that went away with its step, hands the keyboard
  // to the line in its place: after Cancel to its button, after a step to the
  // line itself (a held Enter would press what comes next)
  const foot = useRef<HTMLDivElement>(null);
  const refocus = useRef<"step" | "line" | null>(null);
  useEffect(() => {
    if (box || busy || !refocus.current) return;
    const to = refocus.current === "step" ? foot.current?.querySelector<HTMLElement>("[data-next-step]") : null;
    refocus.current = null;
    if (document.activeElement === document.body) (to ?? foot.current)?.focus({ preventScroll: true });
  }, [box, busy]);
  const closeBox = () => {
    refocus.current = "step";
    setBox(null);
  };
  // a short panel scrolls its foot: the box's buttons are in view
  const boxRef = useCallback((el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: "nearest" }), []);

  if (!info?.repo) {
    const note = info ? t("ws.git.notRepo") : failed === GIT_MISSING ? codeText(failed) : failed ? t("mr.unreadable") : null;
    return note ? (
      <p className="flex min-h-9 items-center gap-1.5 border-t border-border px-3.5 py-1.5 text-caption text-muted-foreground" title={name?.tip}>
        {name && <span className="font-medium">{name.label}</span>}
        {note}
      </p>
    ) : null;
  }

  const suggestion = suggestedMessage(session);
  const msg = message || suggestion;
  const pushN = toPush(info, pr);
  // the branch the line shows is the one that is meant
  const shown = info.branch ?? "";
  const conflicts = info.unstaged?.filter((f) => f.status === "U").length ?? 0;
  if (conflicts > 0 && box === "commit" && showFiles === null) setShowFiles(true);
  // something is staged: Commit takes only that (git_stage.rs commit_staged)
  const stagedN = info.staged?.length ?? 0;
  const commitLabel = stagedN ? t("gs.commitStaged") : t("ws.git.commit");
  const count = (n: number, one: "ws.changes.summaryOne" | "chg.onlyStagedOne", many: "ws.changes.summary" | "chg.onlyStaged") => (n === 1 ? t(one) : t(many, { n }));
  const commit = () =>
    void act("commit", commitLabel, async () => {
      cancelWriting();
      const run = (allow?: string) => {
        if (stagedN) return api.gitCommitStaged(sid, msg, allow, folder, shown);
        return api.gitCommit(sid, msg, allow, folder, shown);
      };
      const now = await withGitConsent(run, confirmDialog);
      if (!now) return;
      // its own answer: the read that follows takes seconds on a slow disk,
      // and the line would offer the same step again meanwhile
      onWrite(now);
      setMessage("");
      setBox(null);
      onDone(t("ws.git.committed"));
    });
  const push = () =>
    void act("push", t("ws.git.push"), async () => {
      const now = await withGitConsent((allow) => api.gitPush(sid, allow, folder, shown), confirmDialog);
      if (!now) return;
      onWrite(now);
      settle();
      onDone(t("ws.git.pushed", { branch: info.branch ?? "" }));
    });
  const openPr = () =>
    void act("pr", t("ws.git.pr"), async () => {
      cancelWriting();
      const title = prTitle.trim() || suggestion || session.title;
      const r = await withGitConsent((allow) => api.gitPr(sid, title, prBody, allow, folder, shown), confirmDialog);
      if (!r) return;
      setBox(null);
      // the next one's box starts empty
      setPrTitle("");
      setPrBody("");
      if (r.created) {
        forgetPr();
        settle();
      }
      toast.success(r.created ? t("ws.git.prOpened") : t("ws.git.prBrowser"));
      await api.openUrl(r.url);
    });

  const all = [...(steps.main ? [steps.main] : []), ...steps.others];
  const shownBox = boxOk ? box : null;
  // (Escape in a menu opened from the box closes the menu alone)
  const onBoxKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || composing(e) || !e.currentTarget.contains(e.target as Node)) return;
    // (All diffs, open beside the panel, closes on an Escape nobody took)
    e.preventDefault();
    if (!busy) closeBox();
  };
  // no gh / glab: the forge's own page opens instead, filled in
  const noCli = info.host === "github" && !info.gh ? "ws.pr.hint.missing" : info.host === "gitlab" && !info.glab ? "ws.gl.hint.missing" : null;
  // beside a merged or closed one, "create" would leave open which
  const prStep = t(panel?.pr ? "chg.newPr" : "chg.createPr");
  const STEP: Record<GitStep, { label: string; icon: LucideIcon; tip?: string; off: boolean; run: () => void }> = {
    commit: { label: t("ws.git.commit"), icon: GitCommitHorizontal, off: !!busy, run: () => setBox("commit") },
    push: { label: t("ws.git.push"), icon: Upload, off: !!busy, run: push },
    pr: { label: prStep, icon: GitPullRequest, tip: t("ws.git.prTitle", { base: info.base ?? "" }), off: !!busy, run: () => setBox("pr") },
  };
  const ai = (kind: "commit" | "pr") => (
    <AiTextButton
      accounts={accounts}
      account={writer}
      busy={writing === kind}
      disabled={(kind === "commit" && running) || !!busy || (!!writing && writing !== kind) || aiElsewhere}
      kind={kind}
      hint={kind === "commit" && running ? t("ws.git.busyTurn") : aiElsewhere ? t("mr.ai.busy") : undefined}
      onRun={() => void write(kind)}
      onPick={onPick}
      onCancel={cancelWriting}
    />
  );
  /** `tight` = a pull request is on the line too: the branch leaves it on a
   *  narrow panel, and the name on a very narrow one. The branch gives way
   *  first, then the name: neither goes under the button, and
   *  beside a pull request the name is cut before what its checks say. */
  const place = (branch = true, tight = false) => (
    <span
      className={cn("items-center gap-1.5 text-label", !tight ? "flex min-w-0" : name ? "peer/named hidden min-w-12 shrink-[6] @[16rem]/foot:flex" : "peer/bare hidden min-w-0 @[20rem]/foot:flex")}
      title={[name?.tip, info.branch, session.worktree && !folder ? t("ws.git.worktreeOf", { repo: baseName(session.worktree.repo) }) : null].filter(Boolean).join("\n")}
    >
      {name && <span className="min-w-0 max-w-28 truncate font-medium">{name.label}</span>}
      {branch && (
        <span className={cn("min-w-0 shrink-[99] items-center gap-1.5", tight ? "hidden @[20rem]/foot:flex" : name ? "hidden @[15rem]/foot:flex" : "flex")}>
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate text-muted-foreground" data-git-branch>
            {info.branch ?? `${t("ws.git.detached")} ${info.head ?? ""}`}
          </span>
        </span>
      )}
    </span>
  );
  const cancel = (
    <button type="button" className={QUIET} disabled={!!busy} onClick={closeBox}>
      {t("ws.common.cancel")}
    </button>
  );

  if (shownBox === "commit") {
    const filesOpen = showFiles ?? false;
    return (
      <div className="border-t border-border px-3 pb-2.5 pt-2.5" data-git-box="commit" ref={boxRef} onKeyDown={onBoxKey}>
        <div className="@container/foot mb-1.5 flex min-w-0 items-center gap-2 px-0.5">
          <span className="min-w-0 flex-1">{place()}</span>
          {/* what goes in; opened, its Staged and Changes groups choose it (git_stage.rs) */}
          <button
            type="button"
            aria-expanded={filesOpen}
            onClick={() => setShowFiles(!filesOpen)}
            className="flex h-6 shrink-0 items-center gap-1 rounded px-1 text-caption text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {stagedN ? count(stagedN, "chg.onlyStagedOne", "chg.onlyStaged") : count(info.files_total, "ws.changes.summaryOne", "ws.changes.summary")}
            <ChevronDown className={cn("size-3 transition-transform", !filesOpen && "-rotate-90")} aria-hidden />
          </button>
        </div>
        {filesOpen && (
          <div className="mb-2">
            <StageGroups sessionId={sid} folder={folder} info={info} running={running || !!busy} onInfo={onWrite} onBusy={setChoosing} />
          </div>
        )}
        {conflicts > 0 && <p className="mb-1.5 px-0.5 text-caption leading-snug text-warn">{conflicts === 1 ? t("chg.conflictsOne") : t("chg.conflicts", { n: conflicts })}</p>}
        {/* Enter commits (one held since it opened the box doesn't), Shift+Enter adds a line (an AI message has a body) */}
        <textarea
          autoFocus
          value={message}
          rows={2}
          placeholder={msg || t("ws.git.message")}
          onChange={(e) => {
            cancelWriting();
            setMessage(e.target.value);
          }}
          onKeyDown={(e) => {
            if (enterKey(e) && !e.shiftKey) {
              e.preventDefault();
              if (!e.repeat && !running && !busy && !staging && !choosing && msg) commit();
            }
          }}
          aria-label={t("ws.git.message")}
          // grows with the text (not with the placeholder: field-sizing would size the empty box by it)
          className={cn(FIELD, "max-h-40 min-h-[46px] resize-none py-1.5 leading-4", message && "[field-sizing:content]")}
        />
        <div className={BOX_ACTIONS}>
          {ai("commit")}
          <span className="flex-1" />
          {cancel}
          <button
            type="button"
            disabled={running || !!busy || staging || choosing || !msg}
            title={running ? t("ws.git.busyTurn") : stagedN ? t("gs.commitStagedTip") : undefined}
            {...once(commit)}
            data-commit-staged={stagedN > 0 || undefined}
            className={PRIMARY}
          >
            {busy === "commit" && <Loader2 className="size-3 animate-spin" />}
            {t("ws.git.commit")}
          </button>
        </div>
      </div>
    );
  }

  if (shownBox === "pr") {
    const dirty = info.files_total > 0;
    return (
      <div className="border-t border-border px-3 pb-2.5 pt-2.5" data-git-box="pr" ref={boxRef} onKeyDown={onBoxKey}>
        <div className="@container/foot mb-1.5 flex min-w-0 items-center gap-2 px-0.5">
          <span className="min-w-0 flex-1">{place()}</span>
          <span className="shrink-0 text-caption text-muted-foreground">{t("chg.prInto", { base: info.base ?? "" })}</span>
        </div>
        <input
          autoFocus
          value={prTitle}
          onChange={(e) => {
            cancelWriting();
            setPrTitle(e.target.value);
          }}
          onKeyDown={(e) => {
            if (enterKey(e) && !e.repeat && !busy && !dirty) openPr();
          }}
          aria-label={t("ws.ai.prTitle")}
          placeholder={suggestion || t("ws.ai.prTitle")}
          className={cn(FIELD, "h-7")}
        />
        <textarea
          value={prBody}
          onChange={(e) => {
            cancelWriting();
            setPrBody(e.target.value);
          }}
          aria-label={t("ws.ai.prBody")}
          placeholder={t("ws.ai.prBody")}
          rows={3}
          className={cn(FIELD, "mt-1.5 max-h-48 min-h-16 resize-none py-1.5 leading-4 [field-sizing:content]")}
        />
        {dirty && <p className="mt-1.5 text-caption leading-snug text-muted-foreground">{t("chg.prDirty")}</p>}
        {noCli && <p className="mt-1.5 text-caption leading-snug text-muted-foreground">{t(noCli)}</p>}
        <div className={BOX_ACTIONS}>
          {ai("pr")}
          <span className="flex-1" />
          {cancel}
          <button type="button" disabled={!!busy || dirty} title={STEP.pr.tip} {...once(openPr)} className={PRIMARY}>
            {busy === "pr" && <Loader2 className="size-3 animate-spin" />}
            {prStep}
          </button>
        </div>
      </div>
    );
  }

  const main = steps.main ? STEP[steps.main] : null;
  // the pull request is what's next only once everything here is pushed
  const next = main ? null : pull.next;
  const waiting = ghReady(info) && prLoading && !panel && !main;
  // an extra repository with nothing to do stays out of the way; the
  // session's own always says its branch
  if (folder && info.branch && !all.length && !pull.line && !pull.hint && !info.behind && !waiting) return null;
  // why the pull request isn't shown: in words when that is what is next,
  // else behind a mark on the line
  const said = !!pull.hint && steps.main !== "commit";
  const hint = pull.hint ?? (noCli && info.branch !== info.base ? t(noCli) : null);
  // merged or closed, and more is possible: offered, not pressed on anyone
  const STEP_BTN = folder ? SECOND : PRIMARY;
  const offer = !main && !next ? steps.others[0] : undefined;
  const rest = steps.others.filter((s) => s !== offer);
  return (
    <>
      {hint && (said || showHint) && (
        <div className="flex items-start gap-1.5 border-t border-border px-3.5 pb-1 pt-2">
          <p className="min-w-0 flex-1 text-caption leading-snug text-muted-foreground [overflow-wrap:anywhere]">{hint}</p>
          {panel?.status === "error" && (
            <button type="button" className={cn(ICON_BTN_SM, "-my-0.5 -mr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")} aria-label={t("ws.pr.refresh")} title={t("ws.pr.refresh")} aria-busy={prLoading} onClick={refreshPr}>
              <RefreshCw className={cn(prLoading && "animate-[spin_600ms_linear_infinite]")} aria-hidden />
            </button>
          )}
        </div>
      )}
      {pull.detail}
      <div ref={foot} tabIndex={-1} className={cn("@container/foot flex h-11 outline-none items-center gap-2 pl-3.5 pr-2.5", !pull.detail && !(hint && (said || showHint)) && "border-t border-border")} data-git-foot={folder ?? ""}>
        {/* the branch gives way to its pull request once that is what's going on */}
        {(main || !pull.line || name) && place(!!main || !pull.line, !!pull.line)}
        {pull.line?.(!main)}
        {pushN > 0 && (
          <span className="shrink-0 text-caption tabular-nums text-muted-foreground" title={t("ws.git.ahead", { n: pushN })}>
            {steps.main === "push" ? (pushN === 1 ? t("chg.commitsOne") : t("chg.commits", { n: pushN })) : `↑${pushN}`}
          </span>
        )}
        {info.behind > 0 && (
          <span className="shrink-0 text-caption tabular-nums text-muted-foreground" title={t("ws.git.behind", { n: info.behind })}>
            ↓{info.behind}
          </span>
        )}
        {hint && !said && (
          <button
            type="button"
            aria-expanded={showHint}
            aria-label={hint}
            title={showHint ? undefined : hint}
            onClick={() => setShowHint((o) => !o)}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Info className="size-3.5" aria-hidden />
          </button>
        )}
        <span className="flex-1" />
        {waiting && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />}
        {offer && (
          <button type="button" disabled={STEP[offer].off} title={STEP[offer].tip} {...once(STEP[offer].run)} className={cn(QUIET, "border border-border")}>
            {STEP[offer].label}
          </button>
        )}
        {(main || next) && (
          <span className={cn("flex shrink-0 items-center", !folder && "gap-px")}>
            <button
              type="button"
              disabled={main ? main.off : next!.disabled}
              title={main ? main.tip : next!.title}
              {...once(main ? main.run : next!.run)}
              data-next-step={steps.main ?? next!.kind}
              className={cn(next?.quiet ? SECOND : STEP_BTN, rest.length > 0 && "rounded-r-none", rest.length > 0 && folder && "border-r-0")}
            >
              {(main ? busy !== null : next!.busy) && <Loader2 className="size-3 animate-spin" />}
              {main ? main.label : next!.label}
            </button>
            {rest.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" disabled={!!busy} aria-label={t("chg.steps")} title={t("chg.steps")} className={cn(STEP_BTN, "w-6 justify-center rounded-l-none px-0")}>
                    <ChevronDown className="size-3" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top">
                  {rest.map((s) => {
                    const Icon = STEP[s].icon;
                    return (
                      <DropdownMenuItem key={s} disabled={STEP[s].off} title={STEP[s].tip} onSelect={STEP[s].run}>
                        <Icon aria-hidden />
                        {STEP[s].label}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </span>
        )}
      </div>
      {pull.dialog}
    </>
  );
}
