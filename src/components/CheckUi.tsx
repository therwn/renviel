import { YourFace } from "./Suggestion";
import { mayOffer, onMemory, remember } from "@/lib/agent-memory";
import { DEFAULT_NAME } from "@/lib/my-avatar";
import { useMyLook } from "./MyAvatar";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, CircleCheck, CircleSlash, CircleX, Copy, Loader2, Pencil, Play, Send, ShieldCheck, Timer, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import type { CheckResult, Session, TurnMeta } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/platform";
import { ICON_BTN } from "@/lib/chrome";
import { addToDraft } from "@/lib/drafts";
import {
  checkFailureMessage,
  checkKey,
  checkLabel,
  checkState,
  dismissOffer,
  fmtCheckTime,
  findCheck,
  latestCheck,
  offerDismissed,
  OFFER_EVENT,
  type CheckState,
} from "@/lib/check";
import { useVerify, VerifyContext, type VerifyApi } from "@/lib/verify-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { NoteLine } from "./NoteLine";
import { StatusBadge, type StatusTone } from "./AgentCard";

// The verification gate's UI: a chip in the turn footer ("Check passed · 12s")
// that opens the output, the Changes panel's row and the dialog where a
// project's check is set up. Everything reads one `VerifyApi` from context
// (lib/verify-api.ts) so Chat / TurnFooter / ChangesPanel only gain a line each.

/** provides the gate's context and hosts its dialog */
export function VerifyProvider({ value, children }: { value: VerifyApi; children: ReactNode }) {
  return (
    <VerifyContext.Provider value={value}>
      {children}
      {value.dialog && <CheckDialog session={value.dialog} api={value} />}
    </VerifyContext.Provider>
  );
}

const STATE_STYLE: Record<CheckState, { icon: typeof CircleCheck; text: string }> = {
  passed: { icon: CircleCheck, text: "text-ok" },
  failed: { icon: CircleX, text: "text-destructive" },
  timeout: { icon: Timer, text: "text-warn" },
  error: { icon: TriangleAlert, text: "text-warn" },
  // not run: the account's mode confirms each action (the manual run is the way)
  skipped: { icon: CircleSlash, text: "text-muted-foreground" },
};

const STATE_TONE: Record<CheckState, StatusTone> = { passed: "green", failed: "red", timeout: "amber", error: "amber", skipped: "neutral" };

/** the state's icon, coloured (a strokes-only icon: dimmed with opacity, never a translucent colour) */
export function CheckIcon({ state, className }: { state: CheckState; className?: string }) {
  const { icon: Icon, text } = STATE_STYLE[state];
  return <Icon className={cn("size-3 shrink-0", text, className)} aria-hidden />;
}

/** The turn footer's part of the gate: the chip (a result, or the one-time
 *  offer to set a check up) for the footer's row and the output under it.
 *  `badge` = the result as the last turn's card says it (TurnResult.tsx). */
export function useTurnCheck(p: {
  session?: Session;
  idx: number;
  meta: TurnMeta;
  /** the session's latest turn: only it can be re-run, sent on or offered a check */
  latest?: boolean;
  running: boolean;
}): { chip: ReactNode; panel: ReactNode; badge: ReactNode } {
  const v = useVerify();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [offerGone, setOffer] = useState(false);
  // the offer reads the suggestions switch, quiet spells and closed offers
  // from storage; the footer is memoised (it draws on its own props only), so
  // a change there draws it again (2026-12-09)
  const [, lookAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const off = onMemory(lookAgain);
    window.addEventListener(OFFER_EVENT, lookAgain);
    return () => {
      off();
      window.removeEventListener(OFFER_EVENT, lookAgain);
    };
  }, []);
  // checks are Rio's
  const look = useMyLook();
  const r = p.meta.check ?? null;
  if (!v || !p.session) return { chip: null, panel: null, badge: null };
  const session = p.session;
  const key = checkKey(session);

  if (r) {
    const st = checkState(r);
    const chip = (
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? t("check.hide") : t("check.show")}
        className={cn(
          "flex items-center gap-1 rounded-md border border-border px-1.5 py-0.5 hover:bg-accent hover:text-foreground",
          p.meta.reverted && "opacity-70"
        )}
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <CheckIcon state={st} />
        <span className={STATE_STYLE[st].text}>{checkLabel(r, t)}</span>
      </button>
    );
    const badge = (
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? t("check.hide") : t("check.show")}
        className="flex h-7 items-center rounded-full px-2 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* short: the panel it opens has the exit code */}
        <StatusBadge tone={STATE_TONE[st]}>{st === "failed" ? t("check.failedNoCode") : checkLabel(r, t)}</StatusBadge>
      </button>
    );
    const panel = open ? <CheckOutput result={r} sessionId={session.id} latest={!!p.latest} running={p.running} onRun={() => v.run(session.id)} /> : null;
    return { chip, panel, badge };
  }

  // no result: offer a check once, on the latest turn that changed files, in a project without one
  // the offer waits out a quiet spell, "don't suggest" or suggestions off (lib/agent-memory.ts)
  const offer = !!p.latest && (p.meta.files?.length ?? 0) > 0 && !findCheck(v.checks, key) && !offerGone && !offerDismissed(key) && mayOffer("checks");
  if (!offer) return { chip: null, panel: null, badge: null };
  const chip = (
    <span className="flex items-center rounded-md border border-dashed border-border">
      <button
        type="button"
        onClick={() => {
          remember("checks", "accepted");
          v.edit(session);
        }}
        title={`${look.name.trim() || DEFAULT_NAME} ${t("agents.suggestsVerb")}: ${t("check.setupTip")}`}
        className="flex items-center gap-1 rounded-l-md px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
      >
        {/* the person's own avatar presents the offer (Suggestion.tsx) */}
        <YourFace size={14} />
        <ShieldCheck className="size-3" aria-hidden /> {t("check.setup")}
      </button>
      <button
        type="button"
        onClick={() => {
          remember("checks", "dismissed");
          dismissOffer(key);
          setOffer(true);
        }}
        title={t("check.setupLater")}
        aria-label={t("check.setupLater")}
        className="rounded-r-md px-1 py-0.5 hover:bg-accent hover:text-foreground"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
  return { chip, panel: null, badge: null };
}

/** The output of a check, the way a tool's output shows, with what can be done
 *  with it: send the failure to the agent (it goes into the message, nothing is
 *  sent), run it again, copy it. */
export function CheckOutput({
  result: r,
  sessionId,
  latest,
  running,
  onRun,
}: {
  result: CheckResult;
  sessionId: string;
  latest: boolean;
  running: boolean;
  onRun: () => void;
}) {
  const t = useT();
  const st = checkState(r);
  const skipped = st === "skipped";
  const pre = useRef<HTMLPreElement>(null);
  // the end of the output is what matters
  useEffect(() => {
    const el = pre.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [r.tail]);
  const btn = "flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50";
  return (
    <div className="mt-1.5 rounded-lg border border-border bg-muted/20 p-2">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted-foreground">
        <span className="min-w-0 max-w-full truncate text-foreground/80" title={r.command}>
          $ {r.command}
        </span>
        {!skipped && (
          <span className="tabular-nums">
            {st === "timeout"
              ? t("check.stoppedAfter", { time: fmtCheckTime(r.ms, t) })
              : [r.code != null ? t("check.exit", { code: r.code }) : null, fmtCheckTime(r.ms, t)].filter(Boolean).join(" · ")}
          </span>
        )}
        <span className="flex-1" />
        {st !== "passed" && !skipped && latest && (
          <button
            type="button"
            title={t("check.sendTip")}
            className={btn}
            onClick={() => {
              addToDraft(sessionId, checkFailureMessage(r, t));
              toast.success(t("check.sent"));
            }}
          >
            <Send className="size-3" aria-hidden /> {t("check.send")}
          </button>
        )}
        {latest && (
          <button type="button" disabled={running} title={running ? t("check.againBusy") : undefined} className={btn} onClick={onRun}>
            <Play className="size-3" aria-hidden /> {skipped ? t("check.row.run") : t("check.again")}
          </button>
        )}
        {!skipped && (
          <button
            type="button"
            className={btn}
            onClick={() =>
              navigator.clipboard
                .writeText(r.tail)
                .then(() => toast.success(t("check.copied")))
                .catch(() => {})
            }
          >
            <Copy className="size-3" aria-hidden /> {t("check.copy")}
          </button>
        )}
      </div>
      {skipped ? (
        // nothing ran: say why, in the check's own panel, next to the way to run it
        <p className="text-label leading-relaxed text-muted-foreground" data-check-skipped>
          {t("check.skippedWhy")}
        </p>
      ) : (
        <>
          {r.error && <NoteLine className="mb-1.5">{r.error}</NoteLine>}
          <pre
            ref={pre}
            data-check-output
            className="max-h-72 overflow-auto rounded-md border border-border/60 bg-secondary/40 p-2 font-sans text-label leading-relaxed whitespace-pre-wrap text-foreground/80 [overflow-wrap:anywhere]"
          >
            {r.tail || (r.error ? "" : t("check.noOutput"))}
          </pre>
        </>
      )}
    </div>
  );
}

/** A line of the Changes panel's foot once the project has a check: how the
 *  last run went, what runs, Run. Setting one up and changing it are in the
 *  panel's menu. */
export function CheckRow({ session, running }: { session: Session; running: boolean }) {
  const v = useVerify();
  const t = useT();
  if (!v) return null;
  const cfg = findCheck(v.checks, checkKey(session));
  if (!cfg) return null;
  const last = latestCheck(session.messages);
  const hasTurn = session.messages.some((m) => m.turn && !(m.role === "agent" && m.kind === "second"));
  const st = last ? checkState(last) : null;
  return (
    <div className="flex h-9 items-center gap-2 border-t border-border pl-3.5 pr-2 text-label" data-check-row>
      <span className="flex shrink-0" title={last ? t("check.row.last", { what: checkLabel(last, t) }) : t("check.row.title")}>
        {st ? <CheckIcon state={st} className="size-3.5" /> : <ShieldCheck className="size-3.5 text-muted-foreground" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1 truncate" title={cfg.auto ? `${cfg.command} · ${t("check.row.autoTip")}` : cfg.command}>
        {cfg.command}
      </span>
      <button
        type="button"
        className={ICON_BTN}
        disabled={running || !hasTurn}
        aria-label={t("check.row.run")}
        title={running ? t("check.againBusy") : !hasTurn ? t("check.row.noTurn") : t("check.row.run")}
        onClick={() => v.run(session.id)}
      >
        {running ? <Loader2 className="animate-spin" /> : <Play />}
      </button>
    </div>
  );
}

/** Set up, change or remove a project's check. Opened with a session: the
 *  check belongs to its project (see lib/check.ts `checkKey`). */
export function CheckDialog({ session, api }: { session: Session; api: VerifyApi }) {
  const t = useT();
  const key = checkKey(session);
  const cfg = findCheck(api.checks, key);
  const [command, setCommand] = useState(cfg?.command ?? "");
  const [auto, setAuto] = useState(!!cfg?.auto);
  const [busy, setBusy] = useState(false);
  const project = baseName(key);
  const finish = async (check: { command: string; auto: boolean } | null) => {
    setBusy(true);
    await api.save(key, check);
    setBusy(false);
    api.closeDialog();
  };
  const ready = command.trim().length > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && api.closeDialog()}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-md" aria-describedby="check-dialog-desc">
        <div className="border-b border-border px-5 py-3.5 pr-10">
          <DialogTitle className="flex items-center gap-2 text-title font-semibold">
            <ShieldCheck className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{t("check.dialog.title", { project })}</span>
          </DialogTitle>
          <p className="mt-0.5 truncate text-label text-muted-foreground" title={key}>
            {key}
          </p>
        </div>
        <div className="space-y-3.5 px-5 py-4">
          <DialogDescription id="check-dialog-desc" className="text-body leading-relaxed">
            {t("check.dialog.desc")}
          </DialogDescription>
          <div>
            <label htmlFor="check-command" className="mb-1.5 block text-caption font-medium text-muted-foreground">
              {t("check.dialog.command")}
            </label>
            <Input
              id="check-command"
              autoFocus
              value={command}
              placeholder={t("check.dialog.placeholder")}
              spellCheck={false}
              className="text-label"
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && ready && !busy) void finish({ command: command.trim(), auto });
              }}
            />
            <p className="mt-1.5 text-caption leading-snug text-muted-foreground">{t("check.dialog.scope", { repo: project })}</p>
          </div>
          <label className="flex items-start gap-2 text-body">
            <Checkbox checked={auto} onChange={(e) => setAuto(e.target.checked)} className="mt-0.5" />
            <span>
              {t("check.dialog.auto")}
              <span className="mt-0.5 block text-caption leading-snug text-muted-foreground">{t("check.dialog.autoHint")}</span>
            </span>
          </label>
          <p className="text-caption text-muted-foreground">{t("check.dialog.limit")}</p>
        </div>
        <DialogFooter className="border-t border-border px-5 py-3 sm:justify-between">
          <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" disabled={!cfg || busy} onClick={() => void finish(null)}>
            {t("check.dialog.remove")}
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={api.closeDialog}>
              {t("check.dialog.cancel")}
            </Button>
            <Button disabled={!ready || busy} onClick={() => void finish({ command: command.trim(), auto })}>
              {t("check.dialog.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
