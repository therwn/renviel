import { cn } from "@/lib/utils";
import { NAV_COUNT } from "@/lib/chrome";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT, type I18nKey } from "../i18n";
import type { Attention, AttentionCounts, AttentionReason, AttentionState, LookState } from "../lib/attention";

// What the sidebar says about a session (lib/attention.ts decides, this
// draws), owner 2026-10-18: every state is a blinking dot — grey while a turn
// runs, orange while the session waits for the person, red when it failed —
// and a finished one draws nothing. They differ in rhythm too (`.attn-blink-slow`
// / `.attn-blink` / `.attn-blink-fast`), so they read without telling the
// colours apart; the tooltip and the accessible name always say which.
// Motion: styles.css.

const REASON_KEY: Record<AttentionReason, I18nKey> = {
  approval: "attn.needs.approval",
  question: "attn.needs.question",
  workflow: "attn.needs.workflow",
  "queue-limit": "attn.needs.queueLimit",
  "queue-failed": "attn.needs.queueFailed",
  limit: "attn.needs.limit",
  error: "attn.error",
  running: "attn.running",
  unread: "attn.unread",
  marked: "attn.marked",
};

/** the sentence the badge's tooltip and accessible name say */
export function attentionLabel(t: (k: I18nKey) => string, a: Attention): string {
  return a.reason ? t(REASON_KEY[a.reason]) : "";
}

/** the mark of a state, `px` across — the notch island (NotchIsland.tsx) draws
 *  the same one */
export function AttentionGlyph({ state, px = 10 }: { state: AttentionState; px?: number }) {
  const dot = Math.max(6, Math.round(px * 0.7));
  switch (state) {
    case "needs-you":
      return <span className="attn-blink rounded-full bg-warn-dot" style={{ width: dot, height: dot }} aria-hidden />;
    case "error":
      return <span className="attn-blink-fast rounded-full bg-destructive" style={{ width: dot, height: dot }} aria-hidden />;
    case "running":
      return <span className="attn-blink-slow rounded-full bg-muted-foreground" style={{ width: dot, height: dot }} aria-hidden />;
    default:
      return null;
  }
}

/** A subagent's mark (the sidebar's rows under a session, the chat's card):
 *  the same language as a session's — running = a grey dot, failed = a red
 *  dot, done = nothing. */
export function SubagentMark({ status, px = 10 }: { status: "running" | "done" | "failed"; px?: number }) {
  if (status === "done") return null;
  return <AttentionGlyph state={status === "running" ? "running" : "error"} px={px} />;
}

/** A session row's one badge (nothing for an idle session). It sits in the
 *  row's flow, after the title, only while there is something to say. */
export function AttentionBadge({ attention, className }: { attention: Attention; className?: string }) {
  const t = useT();
  // a finished turn nobody looked at yet draws nothing (see above); a session
  // the person marked unread themselves keeps a still dot in the foreground
  if (attention.reason === "marked") {
    const label = attentionLabel(t, attention);
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        data-attention="marked"
        className={cn("flex size-4 shrink-0 items-center justify-center", className)}
      >
        <span className="size-[7px] rounded-full bg-foreground" aria-hidden />
      </span>
    );
  }
  if (attention.state === "idle" || attention.state === "done-unread") return null;
  const label = attentionLabel(t, attention);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          data-attention={attention.state}
          data-reason={attention.reason ?? undefined}
          className={cn("flex size-4 shrink-0 items-center justify-center", className)}
        >
          <AttentionGlyph state={attention.state} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/** What a collapsed group says about the sessions inside it: how many want a
 *  look, in the sidebar's one neutral count (`NAV_COUNT`; what kind is in its
 *  tooltip, the rows inside keep their marks). */
export function AttentionPill({ counts }: { counts: AttentionCounts }) {
  const t = useT();
  if (!counts.top) return null;
  const label = counts.look === 1 ? t("attn.group.one") : t("attn.group.many", { n: counts.look });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-attention-pill={counts.top}
      data-count={counts.look}
      className={NAV_COUNT}
    >
      {counts.look}
    </span>
  );
}

/** The sidebar toggle's corner mark while the sidebar is closed, so what the
 *  rows would have said isn't lost: the number of sessions that want a look, in
 *  the theme's foreground (one colour for every count). It sits on the button without taking part in its
 *  layout or its clicks. */
export function AttentionDot({ counts }: { counts: AttentionCounts }) {
  const t = useT();
  if (!counts.top) return null;
  const label = counts.look === 1 ? t("attn.chip.one") : t("attn.chip.many", { n: counts.look });
  return (
    <span
      role="img"
      aria-label={label}
      data-attention-dot={counts.top}
      className={cn(
        // solid, so it reads on the button: the theme's own foreground
        "pointer-events-none absolute -right-0.5 -top-0.5 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-foreground px-[3px] text-caption font-bold leading-none tabular-nums text-background"
      )}
    >
      {counts.look}
    </span>
  );
}
