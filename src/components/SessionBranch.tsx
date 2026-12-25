import { useEffect, useState } from "react";
import { GitBranch, Loader2, X } from "lucide-react";
import { api, RepoBrief, Session } from "../api";
import { useT } from "../i18n";
import { baseName } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { LINE_CHIP } from "./ComposerFrame";
import { branchLabel, canMoveToBranch } from "@/lib/worktree";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** The composer's branch chip (main.rs move_session_worktree). A session that
 *  hasn't started, in a repository with a commit, offers "Own branch": one
 *  click puts it on its own git worktree. Once on one, the chip names the
 *  branch — with an ✕ that gives it back while nothing has been sent. */
export function SessionBranch({
  session,
  running,
  onToggle,
}: {
  session: Session;
  running: boolean;
  onToggle: (on: boolean) => Promise<void>;
}) {
  const t = useT();
  const wt = session.worktree ?? null;
  const movable = canMoveToBranch(session, running);
  const [brief, setBrief] = useState<RepoBrief | null>(null);
  const [busy, setBusy] = useState(false);

  // can this folder branch? asked only while the answer matters
  const ask = movable && !wt;
  useEffect(() => {
    if (!ask) return;
    let alive = true;
    setBrief(null);
    api
      .gitRepoBrief(session.id)
      .then((b) => alive && setBrief(b))
      .catch(() => alive && setBrief(null));
    return () => {
      alive = false;
    };
  }, [ask, session.id, session.workdir]);

  const toggle = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await onToggle(on);
    } finally {
      setBusy(false);
    }
  };

  if (wt) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={cn(LINE_CHIP, "shrink-[99] cursor-default hover:bg-transparent hover:text-muted-foreground")}>
              <GitBranch className="size-3.5 shrink-0" aria-hidden />
              <span className="max-w-40 truncate">{branchLabel(wt.branch)}</span>
              {movable && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("ws.branch.off")}
                  title={t("ws.branch.off")}
                  onClick={() => void toggle(false)}
                  className="rounded opacity-60 hover:opacity-100 disabled:opacity-40"
                >
                  {busy ? <Loader2 className="size-3 animate-spin" /> : <X className="size-3" />}
                </button>
              )}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-72">
            {t("ws.branch.on", { branch: wt.branch, repo: baseName(wt.repo) })}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  if (!ask || !brief?.repo || !brief.has_commit) return null;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggle(true)}
            className={cn(LINE_CHIP, "shrink-0")}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <GitBranch className="size-3.5" aria-hidden />}
            {t("ws.branch.own")}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-72">
          {t("ws.branch.hint", { branch: brief.branch ?? "HEAD" })}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
