// A suggestion card (2026-12-02: a single voice, plus Duo). An optional
// suggestion — compact, a recap,
// a project check, a task an agent proposed, a message from another session —
// is spoken by the person's own avatar: its face, its name and what the card
// is about. What guards something — a permission, a usage limit, a folder's
// trust — is a plain card with an icon and no face. Both sit on the same
// surface as every other card: the face is the only colour (owner,
// 2026-12-22). Every card remembers what
// the person did with it under its kind (lib/agent-memory.ts): shown once,
// then the outcome of the button pressed (`data-outcome`).
import { useEffect, type ReactNode } from "react";
import { Gauge, ShieldCheck, type LucideIcon } from "lucide-react";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import type { SuggestTopic } from "@/lib/agents";
import { remember } from "@/lib/agent-memory";
import { DEFAULT_NAME, faceOf } from "@/lib/my-avatar";
import { AgentAvatar, type AgentState } from "./AgentAvatar";
import { CARD_SURFACE, CARD_TILE, CARD_W } from "./AgentCard";
import { useMyLook } from "./MyAvatar";

/** the kinds that guard something: no face, an icon */
const PLAIN: Partial<Record<SuggestTopic, LucideIcon>> = { usage: Gauge, security: ShieldCheck };

/** the person's face, as the voice (follows their look) */
export function YourFace({ size = 18, state = "idle", className }: { size?: number; state?: AgentState; className?: string }) {
  const look = useMyLook();
  return <AgentAvatar face={faceOf(look)} size={size} state={state} still={look.still} className={className} />;
}

/** "Lio suggests" — the line an inline suggestion opens with */
export function YourVoiceLine({ avatar = true, size = 18, className }: { avatar?: boolean; size?: number; className?: string }) {
  const t = useT();
  const look = useMyLook();
  const name = look.name.trim() || DEFAULT_NAME;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 text-label text-muted-foreground", className)}>
      {avatar && <YourFace size={size} />}
      <span className="truncate">
        <b className="font-semibold text-foreground">{name}</b>{" "}
        {t("agents.suggestsVerb")}
      </span>
    </span>
  );
}

export function SuggestionCard({
  topic,
  title,
  state = "idle",
  badge,
  footer,
  className,
  children,
}: {
  topic: SuggestTopic;
  /** a plain card's headline: what happened, instead of the topic's name */
  title?: string;
  /** what the face is doing: "wait" for a card that waits on the person's choice */
  state?: AgentState;
  badge?: ReactNode;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  const look = useMyLook();
  const Icon = PLAIN[topic];
  const label = t(`sugg.topic.${topic}` as I18nKey);
  useEffect(() => remember(topic, "shown"), [topic]);
  const name = look.name.trim() || DEFAULT_NAME;
  return (
    <div
      role="group"
      data-suggestion={topic}
      onClickCapture={(e) => {
        const b = (e.target as Element).closest<HTMLElement>("[data-outcome]");
        const o = b?.dataset.outcome;
        if (o === "accepted" || o === "dismissed") remember(topic, o);
      }}
      aria-label={Icon ? (title ?? label) : `${name} ${t("agents.suggestsVerb")}`}
      className={cn(CARD_W, CARD_SURFACE, className)}
    >
      <div className="flex items-start gap-3 px-4 pb-3 pt-4">
        {Icon ? (
          <span className={cn(CARD_TILE, "mt-0.5")} aria-hidden>
            <Icon />
          </span>
        ) : (
          <YourFace size={22} state={state} />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-x-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
              <span className="text-body font-semibold leading-snug">{Icon ? (title ?? label) : name}</span>
              {!Icon && <span className="text-caption text-muted-foreground">{label}</span>}
            </div>
            {badge && <span className="mt-px flex shrink-0">{badge}</span>}
          </div>
          <div className="mt-1.5">{children}</div>
        </div>
      </div>
      {/* the same edge as every card's footer (AgentCard CARD_FOOT) */}
      {footer && <div className="border-t border-border bg-foreground/[0.02] p-4">{footer}</div>}
    </div>
  );
}
