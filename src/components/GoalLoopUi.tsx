import { useEffect, useState, type ElementType } from "react";
import { CircleAlert, CircleCheck, Loader2, Repeat, X } from "lucide-react";
import { toast } from "sonner";
import type { Profile, Session } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { checkKey, findCheck } from "@/lib/check";
import {
  GOAL_BLOCK_KEY,
  GOAL_MAX_BUDGET,
  GOAL_MAX_TURNS,
  GOAL_MIN_BUDGET,
  goalBarText,
  goalBlock,
  goalChipText,
  normalizePlan,
  type GoalBlock,
  type GoalRun,
} from "@/lib/goal-loop";
import { GOAL_LOOP_ENABLED } from "@/lib/features";
import { useVerify, type GoalApi } from "@/lib/verify-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { STATUS_LINE } from "./AgentCard";

// The goal loop's UI: a chip in the composer's row that turns the loop on, the
// bar above the composer while it runs (and the card that says how it ended),
// and the same switch for `/goal`. The loop itself is lib/goal-loop-driver.ts.

export interface GoalCtl {
  run: GoalRun | undefined;
  /** why a loop can't be started on this session now (null = it can) */
  block: GoalBlock | null;
  /** the project's check command (null = none is set) */
  command: string | null;
  /** turns the loop on or off (the chip, `/goal`); says why when it can't */
  toggle: () => Promise<void>;
  goal: GoalApi;
  sessionId: string;
}

/** The loop's state for a session, and the switch. null outside the gate's provider. */
export function useGoalCtl(p: { session: Session; running: boolean; profile: Profile | undefined }): GoalCtl | null {
  const v = useVerify();
  const t = useT();
  if (!v || !GOAL_LOOP_ENABLED) return null;
  const { session, running, profile } = p;
  const command = findCheck(v.checks, checkKey(session))?.command.trim() || null;
  const run = v.goal.runs[session.id];
  const block = goalBlock({ profile, hasCheck: !!command, running });
  const toggle = async () => {
    // on → off (a running loop is stopped)
    if (run && run.status !== "ended") {
      v.goal.dismiss(session.id);
      return;
    }
    // no check yet: the way to set one up opens instead
    if (block === "check") {
      v.edit(session);
      return;
    }
    if (block) {
      toast.info(t(GOAL_BLOCK_KEY[block]));
      return;
    }
    const why = await v.goal.arm(session);
    if (why) toast.error(why);
    else toast(t("goal.armed"));
  };
  return { run, block, command, toggle, goal: v.goal, sessionId: session.id };
}

/** the composer's goal chip: off (click to turn on), or on with its settings */
export function GoalChip({ ctl }: { ctl: GoalCtl | null }) {
  const t = useT();
  if (!ctl) return null;
  const { run, block } = ctl;
  // while it runs, the bar above the composer says it all
  if (run?.status === "running") return null;
  if (run?.status === "armed") return <ArmedChip run={run} ctl={ctl} />;
  // off: no chip; it is turned on from the composer's
  // + menu (GoalMenuItem) and shows only while it is set
  void block;
  return null;
}

/** "Goal loop" in the composer's + menu: arms it; the chip then shows.
 *  Not while it is armed or running (the chip and the bar have it then). */
export function GoalMenuItem({ ctl, Item }: { ctl: GoalCtl | null; Item: ElementType }) {
  const t = useT();
  if (!ctl || ctl.run?.status === "running" || ctl.run?.status === "armed") return null;
  const { block } = ctl;
  const blocked = block && block !== "check";
  return (
    <Item
      data-goal-chip="off"
      aria-disabled={!!blocked}
      onClick={() => void ctl.toggle()}
      title={t("goal.tip", { cmd: ctl.command ?? "" })}
      className={cn("items-start", blocked && "opacity-50")}
    >
      <Repeat className="mt-0.5" aria-hidden />
      <span className="flex-1">
        <span className="block">{t("goal.chip")}</span>
        {/* only what keeps it from starting; what it does is on hover */}
        {block && <span className="block text-caption text-muted-foreground">{t(GOAL_BLOCK_KEY[block])}</span>}
      </span>
    </Item>
  );
}

function ArmedChip({ run, ctl }: { run: GoalRun; ctl: GoalCtl }) {
  const t = useT();
  const { max, budget } = run.state;
  const [maxText, setMaxText] = useState(String(max));
  const [budgetText, setBudgetText] = useState(String(Math.round(budget / 1000)));
  useEffect(() => {
    setMaxText(String(max));
    setBudgetText(String(Math.round(budget / 1000)));
  }, [max, budget]);
  const commit = () => ctl.goal.setPlan(ctl.sessionId, normalizePlan({ max: maxText, budget: Number(budgetText) * 1000 }));
  return (
    <span data-goal-chip="armed" className="flex items-center rounded-md bg-ring/10 text-caption text-ring">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            title={t("goal.tip", { cmd: ctl.command ?? "" })}
            aria-label={t("goal.settings")}
            className="flex items-center gap-1 rounded-l-md px-1.5 py-0.5 hover:bg-ring/15"
          >
            <Repeat className="size-3" aria-hidden /> {goalChipText(run, t)}
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-72 space-y-3 p-3">
          <div className="text-label font-medium">{t("goal.settings")}</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-caption text-muted-foreground">
              {t("goal.settings.max")}
              <Input
                type="number"
                min={1}
                max={GOAL_MAX_TURNS}
                value={maxText}
                className="mt-1 h-8 text-label"
                onChange={(e) => setMaxText(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && commit()}
              />
            </label>
            <label className="text-caption text-muted-foreground">
              {t("goal.settings.budget")} (k)
              <Input
                type="number"
                min={GOAL_MIN_BUDGET / 1000}
                max={GOAL_MAX_BUDGET / 1000}
                step={100}
                value={budgetText}
                className="mt-1 h-8 text-label"
                onChange={(e) => setBudgetText(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && commit()}
              />
            </label>
          </div>
          <p className="text-caption leading-snug text-muted-foreground">{t("goal.settings.hint")}</p>
          <Button variant="outline" size="sm" className="w-full" onClick={() => ctl.goal.dismiss(ctl.sessionId)}>
            {t("goal.settings.off")}
          </Button>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={t("goal.settings.off")}
        title={t("goal.settings.off")}
        onClick={() => ctl.goal.dismiss(ctl.sessionId)}
        className="rounded-r-md px-1 py-0.5 hover:bg-ring/15"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}

/** the bar above the composer: "Goal loop · attempt 2 of 5 · check failed · ≈ 640k tokens · [Stop]",
 *  or, once it ended, how */
export function GoalBar({ ctl }: { ctl: GoalCtl | null }) {
  const t = useT();
  const run = ctl?.run;
  if (!ctl || !run || run.status === "armed") return null;
  const { tone, text } = goalBarText(run, t);
  const Icon = run.status === "running" ? Loader2 : tone === "good" ? CircleCheck : CircleAlert;
  return (
    <div
      data-goal-bar={run.status}
      data-goal-tone={tone}
      role="status"
      className={STATUS_LINE}
    >
      <Icon
        className={cn("size-3.5 shrink-0", tone === "running" && "animate-spin text-foreground", tone === "good" && "text-ok", tone === "warn" && "text-warn")}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate" title={text}>
        {text}
      </span>
      <button
        type="button"
        onClick={() => (run.status === "running" ? ctl.goal.stop(ctl.sessionId) : ctl.goal.dismiss(ctl.sessionId))}
        className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {run.status === "running" ? t("goal.bar.stop") : t("goal.bar.dismiss")}
      </button>
    </div>
  );
}
