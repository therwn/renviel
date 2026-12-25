import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { api, type TurnMeta } from "../api";
import { useT } from "../i18n";
import { addToDraft } from "@/lib/drafts";
import { useGitWrites } from "@/lib/git-stage";
import { turnNext, type TurnNext } from "@/lib/turn-result";
import { cn } from "@/lib/utils";
import { CARD_SURFACE, PILL, StatusBadge } from "./AgentCard";

const SMALL = "h-7 px-3";

/** What the last turn left, always in sight under its answer (owner,
 *  2026-12-22): how many files changed, what the project's check said, and the
 *  way on (review, commit). The line opens to the files, a pull request and
 *  undo. Commit and pull request only write a sentence into the message box:
 *  the person sends it. Older answers keep it on their hover row. */
export function TurnResult({
  sessionId,
  meta,
  count,
  added,
  removed,
  open,
  onToggle,
  badge,
  onReview,
  onUndo,
  busy,
  editing,
  children,
}: {
  sessionId: string;
  meta: TurnMeta;
  /** all of the turn's files, also the ones past the listed rows */
  count: number;
  added: number;
  removed: number;
  open: boolean;
  onToggle: () => void;
  /** the check's result (CheckUi.tsx) */
  badge: ReactNode;
  /** this turn's diffs on the "All diffs" page (the main window only) */
  onReview?: () => void;
  onUndo?: () => void;
  busy: boolean;
  /** an older message is being edited in the message box: nothing is written there */
  editing?: boolean;
  /** the files' rows */
  children: ReactNode;
}) {
  const t = useT();
  const list = useId();
  const writes = useGitWrites(sessionId);
  // null = not read yet: Commit's room is kept, so nothing moves when it comes
  const [next, setNext] = useState<TurnNext | null>(null);
  useEffect(() => {
    let alive = true;
    const put = (g: Parameters<typeof turnNext>[0]) => alive && setNext(turnNext(g, meta));
    if (meta.reverted) put(null);
    else api.gitStatus(sessionId).then(put, () => put(null));
    return () => {
      alive = false;
    };
  }, [sessionId, meta, writes]);
  // (a second click doesn't write it twice)
  const write = (text: string) => void addToDraft(sessionId, text, [], undefined, true);
  return (
    <section aria-label={t("turn.result")} data-testid="turn-result" className={cn(CARD_SURFACE, "mt-2 text-label")}>
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5 pr-1.5 pl-2">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={open ? list : undefined}
          className="flex h-7 items-center gap-1.5 rounded-full px-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className={cn("font-medium", meta.reverted && "text-muted-foreground line-through")}>
            {count === 1 ? t("chat.turn.file") : t("chat.turn.files", { n: count })}
          </span>
          <span className="tabular-nums text-ok">+{added}</span>
          <span className="tabular-nums text-destructive">−{removed}</span>
          <ChevronRight className={cn("size-3.5 text-muted-foreground transition-transform duration-200", open && "rotate-90")} aria-hidden />
        </button>
        {meta.reverted ? <StatusBadge tone="neutral">{t("chat.turn.undone")}</StatusBadge> : badge}
        {!meta.reverted && (
          <span className="ml-auto flex items-center gap-1">
            {onReview && (
              <button type="button" onClick={onReview} className={cn(PILL.soft, SMALL)} title={t("turn.reviewTip")}>
                {t("turn.review")}
              </button>
            )}
            {(!next || next.commit) && (
              <button
                type="button"
                disabled={editing}
                onClick={() => write(t("turn.commitText"))}
                title={editing ? t("turn.editing") : t("turn.writes", { text: t("turn.commitText") })}
                className={cn(PILL.soft, SMALL, !next && "invisible")}
              >
                {t("turn.commit")}
              </button>
            )}
          </span>
        )}
      </div>
      {open && (
        <div id={list} className="border-t border-border p-1.5">
          {children}
          {(next?.pr || onUndo) && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {next?.pr && (
                <button
                  type="button"
                  disabled={editing}
                  onClick={() => write(t(`turn.${next.pr!}Text`))}
                  title={editing ? t("turn.editing") : t("turn.writes", { text: t(`turn.${next.pr}Text`) })}
                  className={cn(PILL.quiet, SMALL)}
                >
                  {t(`turn.${next.pr}`)}
                </button>
              )}
              {onUndo && (
                <button type="button" onClick={onUndo} disabled={busy} title={t("chat.turn.undo")} className={cn(PILL.quiet, SMALL)}>
                  {t("turn.undo")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
