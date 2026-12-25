import { useEffect, useId, useState } from "react";
import { Gauge, TriangleAlert } from "lucide-react";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { dayState, fmtCap, parseCap } from "@/lib/budgets";
import { liftForToday, liveTotal, readLedger, readPrefs, useBudgetsVersion } from "@/lib/budget-store";

// The token budgets' controls (lib/budgets.ts): a field that takes "200k" /
// "1.5M" and says in one line what it does, and the line the Tasks panel and
// the Scheduled tasks page show while a daily budget is set (how much of it
// today's unattended work has used; reached: new runs wait, "Lift for today").

/** A token budget field. Empty = no budget. While typing (`commit: "typing"`,
 *  in a dialog with its own Save) a valid value goes out at once and `onBad`
 *  says whether the text is one; on a page that applies at once
 *  (`commit: "blur"`) it goes out on Enter or leaving the field. */
export function CapField({
  label,
  hint,
  value,
  onChange,
  onBad,
  commit = "typing",
  testId,
  className,
}: {
  label: string;
  hint: string;
  value: number | null | undefined;
  onChange: (v: number | null) => void;
  onBad?: (bad: boolean) => void;
  commit?: "typing" | "blur";
  testId?: string;
  className?: string;
}) {
  const t = useT();
  const id = useId();
  const [text, setText] = useState(value ? fmtCap(value) : "");
  const [bad, setBad] = useState(false);
  // a value that changes from outside (another window, a reset) shows
  useEffect(() => {
    setText((cur) => {
      const p = parseCap(cur);
      return p.ok && (p.value ?? null) === (value ?? null) ? cur : value ? fmtCap(value) : "";
    });
    setBad(false);
  }, [value]);
  const check = (s: string, send: boolean) => {
    const p = parseCap(s);
    setBad(!p.ok);
    onBad?.(!p.ok);
    if (p.ok && send && (p.value ?? null) !== (value ?? null)) onChange(p.value);
  };
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Input
        id={id}
        value={text}
        inputMode="decimal"
        spellCheck={false}
        placeholder={t("bud.none")}
        aria-invalid={bad || undefined}
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          setText(e.target.value);
          check(e.target.value, commit === "typing");
        }}
        onBlur={() => commit === "blur" && check(text, true)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && commit === "blur") check(text, true);
        }}
        className="h-8 w-40 text-body"
        data-testid={testId}
      />
      <span id={`${id}-hint`} className={cn("text-caption leading-snug", bad ? "text-foreground" : "text-muted-foreground")}>
        {bad ? t("bud.bad") : hint}
      </span>
    </div>
  );
}

/** Today's daily budget for unattended work, while one is set: used so far,
 *  and once reached, that new runs wait (plus "Lift for today"). Nothing when
 *  no daily budget is set. */
export function BudgetLine({ now, className }: { now: number; className?: string }) {
  const t = useT();
  useBudgetsVersion();
  const st = dayState(readPrefs(), readLedger(), liveTotal(), now);
  if (st.cap == null) return null;
  const vars = { used: fmtCap(st.used), cap: fmtCap(st.cap) };
  if (st.paused) {
    return (
      <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-label", className)} data-testid="budget-line" data-state="paused">
        <TriangleAlert className="size-3.5 shrink-0 text-warn" aria-hidden />
        <span className="min-w-0 flex-1">{t("bud.paused", vars)}</span>
        <button
          type="button"
          onClick={() => liftForToday(now)}
          className="auto-btn flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-caption font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="budget-lift"
        >
          {t("bud.lift")}
        </button>
      </div>
    );
  }
  return (
    <div className={cn("flex items-center gap-2 text-caption text-muted-foreground", className)} data-testid="budget-line" data-state={st.lifted && st.reached ? "lifted" : "on"}>
      <Gauge className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{st.lifted && st.reached ? t("bud.lifted") : t("bud.status", vars)}</span>
    </div>
  );
}
