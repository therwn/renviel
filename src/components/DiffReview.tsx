import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check, CircleCheck, Info, Loader2, ScanSearch, Square, Wrench } from "lucide-react";
import type { Session } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { nativeReviewer, placeFindings, reviewerName, worstSeverity, type Severity } from "@/lib/diff-review";
import { useDiffReviewApi } from "@/lib/diff-review-api";
import { removeReviewComment, selectFinding, useReview, type ReviewComment, type ReviewRun } from "@/lib/review";
import type { FileChange } from "@/lib/session-history";
import { baseName } from "@/lib/platform";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { ProviderLogo } from "./Sidebar";
import { PILL } from "./AgentCard";
import { accountDetail } from "@/lib/account-name";

// The diff review's own pieces (lib/diff-review.ts holds the rules): the
// Changes panel's Review button with its reviewer picker, the row while a
// review runs, a finding as it shows on a diff or in a list, the lists of
// findings no diff line can hold, and the note under the reviewer's answer.

/** severity colours, readable on both themes (AGENTS.md, "Readable on both themes") */
const SEV_TONE: Record<Severity, string> = {
  high: "bg-destructive/10 text-destructive",
  medium: "bg-warn/15 text-warn",
  low: "bg-info/10 text-info",
};

/** a finding's severity ("HIGH"), or what `children` says in its colour */
export function SeverityChip({ severity, className, children }: { severity: Severity; className?: string; children?: ReactNode }) {
  const t = useT();
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-px text-caption font-semibold uppercase leading-[1.5] tracking-wide",
        SEV_TONE[severity],
        className
      )}
    >
      {children ?? t(`dr.sev.${severity}`)}
    </span>
  );
}

/** A reviewer's finding: severity, who found it, what and why, then "Fix this"
 *  (picks it for the message: the review bar lists it) and Dismiss. Its text
 *  is the reviewer's, cleaned when it was read (lib/diff-review.ts) and shown
 *  as plain text. */
export function FindingBox({
  sessionId,
  c,
  code,
  where,
}: {
  sessionId: string;
  c: ReviewComment;
  /** the text of the diff line it sits on: kept when it is picked, so the
   *  agent finds the line after it moved */
  code?: string;
  /** where it points, for a finding away from its line ("README.md:3") */
  where?: string;
}) {
  const t = useT();
  const f = c.finding;
  if (!f) return null;
  const picked = !!f.selected;
  return (
    <div
      data-finding={f.severity}
      className="mb-1 rounded-md border border-border bg-panel px-2.5 py-1.5 font-sans text-label leading-snug"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        <SeverityChip severity={f.severity} />
        <ProviderLogo provider={f.provider} className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{f.reviewer}</span>
        {where && (
          <span className="ml-auto min-w-0 shrink truncate font-mono text-caption" title={where}>
            {where}
          </span>
        )}
      </div>
      {f.title && <div className="mt-1 font-medium text-foreground [overflow-wrap:anywhere]">{f.title}</div>}
      {c.text && <div className="mt-0.5 whitespace-pre-wrap text-foreground/80 [overflow-wrap:anywhere]">{c.text}</div>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        <button
          type="button"
          aria-pressed={picked}
          onClick={() => selectFinding(sessionId, c.id, !picked, picked ? undefined : code)}
          title={picked ? t("dr.picked.tip") : t("dr.fix.tip")}
          className={cn(picked ? PILL.soft : PILL.primary, "h-6 gap-1 px-2.5 text-label")}
        >
          {picked ? <Check className="size-3" aria-hidden /> : <Wrench className="size-3" aria-hidden />}
          {picked ? t("dr.picked") : t("dr.fix")}
        </button>
        <button type="button" onClick={() => removeReviewComment(sessionId, c.id)} className={cn(PILL.quiet, "h-6 px-2 text-label")}>
          {t("dr.dismiss")}
        </button>
      </div>
    </div>
  );
}

/** "src/a.ts:12" for a finding shown away from its diff */
export function findingWhere(c: Pick<ReviewComment, "path" | "line">): string {
  return c.path ? `${c.path}${c.line ? `:${c.line}` : ""}` : "";
}

/** Why a review can't start now, in words; null = it can; undefined = nothing
 *  to say (no reviews here, or one is running and has its own line). */
export function useReviewBlock(session: Session, running: boolean): string | null | undefined {
  const t = useT();
  const api = useDiffReviewApi();
  if (!api || api.running(session.id)) return undefined;
  return running ? t("dr.button.turn") : api.secondBusy(session.id) ? t("dr.button.busy") : null;
}

/** "Minor findings too", as it was left the last time */
const MINOR_KEY = "renviel-review-minor";
const readMinor = () => {
  try {
    return localStorage.getItem(MINOR_KEY) === "on";
  } catch {
    return false;
  }
};
const saveMinor = (on: boolean) => {
  try {
    if (on) localStorage.setItem(MINOR_KEY, "on");
    else localStorage.removeItem(MINOR_KEY);
  } catch {
    /* remembered for this window only */
  }
};

/** "Review with another account" of the Changes panel's menu: a picker of the
 *  accounts that may review (another vendor first, the first one chosen), then
 *  the review starts as a read-only second opinion. It hangs from `children`. */
export function ReviewPicker({ session, open, onOpenChange, returnFocus, children }: { session: Session; open: boolean; onOpenChange: (o: boolean) => void; /** gets the keyboard back: the menu item that opened this is gone by then */ returnFocus: RefObject<HTMLElement | null>; children: ReactNode }) {
  const t = useT();
  const api = useDiffReviewApi();
  const [pick, setPick] = useState<string | null>(null);
  const [minor, setMinor] = useState(readMinor);
  const outside = useRef(false);
  if (!api) return children;
  const list = open ? api.candidates(session) : [];
  const chosen = list.find((p) => p.id === pick) ?? list[0] ?? null;
  const claude = chosen?.provider === "claude" && nativeReviewer(chosen);
  const go = (id: string) => {
    onOpenChange(false);
    api.start(session, id, minor && list.find((p) => p.id === id)?.provider === "claude");
  };
  const keys = (e: KeyboardEvent) => {
    if (!list.length) return;
    const at = Math.max(0, list.findIndex((p) => p.id === chosen?.id));
    if (e.key === "Enter" && chosen) {
      e.preventDefault();
      go(chosen.id);
      return;
    }
    const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : step ? (at + step + list.length) % list.length : -1;
    if (to < 0) return;
    e.preventDefault();
    setPick(list[to].id);
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="radio"]')[to]?.focus();
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setPick(null);
      }}
    >
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        className="w-80 p-0"
        onInteractOutside={() => (outside.current = true)}
        onCloseAutoFocus={(e) => {
          const left = outside.current;
          outside.current = false;
          // (a press elsewhere, or a focus that already moved, stays where it went)
          if (left || document.activeElement !== document.body) return;
          e.preventDefault();
          returnFocus.current?.focus({ preventScroll: true });
        }}
      >
        <div className="border-b border-border/70 px-3 py-2.5">
          <div className="text-body font-semibold">{t("dr.pick.title")}</div>
          <div className="mt-0.5 text-caption leading-snug text-muted-foreground">{t("dr.pick.lead")}</div>
        </div>
        {list.length === 0 ? (
          <p className="px-3 py-3 text-label leading-snug text-muted-foreground">{t(api.candidates({ ...session, messages: [] }).length ? "dr.pick.afterLimit" : "chat.second.none")}</p>
        ) : (
          <div role="radiogroup" aria-label={t("dr.pick.label")} onKeyDown={keys} className="max-h-64 overflow-y-auto p-1">
            {list.map((p) => {
              const on = p.id === chosen?.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setPick(p.id)}
                  onDoubleClick={() => go(p.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "bg-accent" : "hover:bg-accent/50"
                  )}
                >
                  <ProviderLogo provider={p.provider} className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1" title={nativeReviewer(p) ? t(p.provider === "claude" ? "arv.claudeReview.tip" : "arv.codexReview.tip") : undefined}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-label">{reviewerName(p)}</span>
                      {nativeReviewer(p) && (
                        <span data-codex-review className="shrink-0 rounded px-1 text-caption leading-4 text-muted-foreground ring-1 ring-inset ring-border">
                          {t(p.provider === "claude" ? "arv.claudeReview" : "arv.codexReview")}
                        </span>
                      )}
                    </span>
                    {accountDetail(p, list) && <span className="block truncate text-caption text-muted-foreground">{accountDetail(p, list)}</span>}
                  </span>
                  {on && <Check className="size-3.5 shrink-0" aria-hidden />}
                </button>
              );
            })}
          </div>
        )}
        {claude && (
          <label className="flex items-start gap-2 border-t border-border/70 px-3 py-2 text-label">
            <Checkbox
              className="mt-0.5"
              checked={minor}
              onChange={(e) => {
                setMinor(e.target.checked);
                saveMinor(e.target.checked);
              }}
            />
            <span>
              {t("dr.pick.minor")}
              <span className="block text-caption leading-snug text-muted-foreground">{t("dr.pick.minor.tip")}</span>
            </span>
          </label>
        )}
        <div className="flex items-center justify-end gap-1 border-t border-border/70 px-3 py-2">
          <button type="button" onClick={() => onOpenChange(false)} className={cn(PILL.quiet, "h-7")}>
            {t("ws.common.cancel")}
          </button>
          <button type="button" disabled={!chosen} onClick={() => chosen && go(chosen.id)} className={cn(PILL.primary, "h-7")}>
            <ScanSearch className="size-3.5" aria-hidden />
            {t("dr.pick.start")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Under the Changes panel's header while this window's review runs: who
 *  reviews, and Stop. */
export function ReviewRunning({ session }: { session: Session }) {
  const t = useT();
  const api = useDiffReviewApi();
  const who = api?.running(session.id);
  if (!api || !who) return null;
  return (
    <div className="mx-1.5 mb-1 flex items-center gap-2 rounded-md border border-border bg-background/40 px-2.5 py-1.5 text-label" role="status">
      <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      <ProviderLogo provider={who.provider} className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t("chat.second.running", { label: who.reviewer })}</span>
      <button
        type="button"
        onClick={() => api.stop(session.id)}
        className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Square className="size-2.5 fill-current" aria-hidden /> {t("chat.second.stop")}
      </button>
    </div>
  );
}

/** "5 findings" in the Changes panel's header, in the worst one's colour */
export function FindingsCount({ sessionId }: { sessionId: string }) {
  const t = useT();
  const findings = useReview(sessionId).flatMap((c) => (c.finding ? [c.finding] : []));
  const worst = worstSeverity(findings);
  if (!worst) return null;
  return (
    <span className={cn("flex shrink-0 items-center gap-1 rounded px-1 py-px text-caption font-medium", SEV_TONE[worst])}>
      <ScanSearch className="size-3" aria-hidden />
      {findings.length === 1 ? t("dr.summaryOne") : t("dr.summary", { n: findings.length })}
    </span>
  );
}

/** The findings no diff line in the panel can hold: files that no longer
 *  differ ("Not on the current diff") and those naming no usable file or
 *  line. Each keeps "Fix this" and Dismiss. */
export function FindingsAway({ session, files }: { session: Session; files: FileChange[] }) {
  const t = useT();
  const findings = useReview(session.id).filter((c) => c.finding);
  if (!findings.length) return null;
  const { offDiff, noLine } = placeFindings(findings, files);
  const group = (title: string, items: ReviewComment[], tip?: string) =>
    items.length > 0 && (
      <div className="mt-2 px-1.5" data-findings-away>
        <div className="mb-1 flex items-center gap-1.5 text-caption font-medium text-muted-foreground" title={tip}>
          <ScanSearch className="size-3" aria-hidden />
          {title}
          <span className="tabular-nums">{items.length}</span>
        </div>
        {items.map((c) => (
          <FindingBox key={c.id} sessionId={session.id} c={c} where={findingWhere(c)} />
        ))}
      </div>
    );
  return (
    <>
      {group(t("dr.offDiff"), offDiff, t("dr.offDiff.tip"))}
      {group(t("dr.noLine"), noLine)}
    </>
  );
}

/** Under a reviewer's answer: what became of its findings, and the way to
 *  them (the main window only). */
export function ReviewNote({ run, onShow }: { run: ReviewRun; onShow?: () => void }) {
  const t = useT();
  const found = run.status === "findings" && run.count > 0;
  const Icon = run.status === "plain" ? Info : found ? ScanSearch : CircleCheck;
  const text =
    run.status === "plain"
      ? t("dr.card.plain")
      : run.count === 0
        ? t("dr.card.none")
        : run.count === 1
          ? t("dr.summaryOne")
          : t("dr.summary", { n: run.count });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/60 pt-2 text-label text-muted-foreground" data-review-note={run.status}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span>
        {text}
        {run.dropped > 0 && ` · ${t("dr.card.dropped", { n: run.dropped })}`}
      </span>
      {found && onShow && (
        <button type="button" onClick={onShow} className="rounded-md px-1.5 py-0.5 text-caption font-medium text-foreground hover:bg-accent">
          {t("dr.card.show")}
        </button>
      )}
    </div>
  );
}

/** what the review bar shows for an entry: "a.ts:12" (or "no file") */
export function barWhere(c: ReviewComment, noFile: string): string {
  return c.path ? `${baseName(c.path)}${c.line ? `:${c.line}` : ""}${c.side === "old" ? "−" : ""}` : noFile;
}
