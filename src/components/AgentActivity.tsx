import { memo, useContext } from "react";
import { stepLabel } from "@/lib/tool-label";
import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import { SubagentMark } from "./AttentionBadge";
import type { SubagentItem, SubagentRef } from "../api";
import { openSubagent, SubagentSession } from "@/lib/subagent-thread";
import { useT } from "../i18n";
import { PANEL } from "./AgentCard";

/** The running turn's subagents in the chat itself (Claude Code's Task /
 *  Agent tool, Codex's sub-agents) — the same rows the Tasks panel lists:
 *  what each was asked, what it is doing now, how it ended. A finished turn
 *  draws its stored list the same way (`TurnSubagents`). Inside a chat each
 *  row opens the subagent's own transcript (SubagentThread.tsx). */
export function AgentActivity({ items }: { items: SubagentItem[] }) {
  const t = useT();
  const sessionId = useContext(SubagentSession);
  if (!items.length) return null;
  const done = items.filter((a) => a.status !== "running").length;
  return (
    <div className={PANEL} role="group" aria-label={t("ws.tasks.agents")}>
      <div className="flex items-center gap-2 text-label text-muted-foreground">
        <Bot className="size-3.5 shrink-0" aria-hidden />
        <span className="font-medium text-foreground">{t("ws.tasks.agents")}</span>
        <span>{t("chat.plan.progress", { done, total: items.length })}</span>
      </div>
      <ul className="mt-1.5 space-y-1.5">
        {items.map((a) => (
          <li key={a.id} className={cn("flex items-start gap-2 text-body leading-snug", a.status === "done" && "text-muted-foreground")}>
            {/* the sidebar's marks: a grey dot while it runs, a red dot
                when it failed, nothing once done (the row dims) */}
            <span
              className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center"
              role="img"
              aria-label={t(a.status === "running" ? "chat.tool.running" : a.status === "done" ? "chat.tool.ok" : "chat.tool.failed")}
            >
              <SubagentMark status={a.status} />
            </span>
            {sessionId ? (
              <button
                type="button"
                onClick={() => openSubagent({ sessionId, id: a.id, name: a.name, description: a.description })}
                title={t("sub.open")}
                className="-mx-1 -my-0.5 min-w-0 flex-1 rounded-md px-1 py-0.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="subagent-open"
              >
                <span className="block truncate">{a.description || a.name}</span>
                <span className="block truncate text-caption text-muted-foreground">
                  {a.status === "running" && a.step ? stepLabel(a.step, t) : a.name}
                </span>
              </button>
            ) : (
              <span className="min-w-0 flex-1">
                <span className="block truncate">{a.description || a.name}</span>
                <span className="block truncate text-caption text-muted-foreground">
                  {a.status === "running" && a.step ? stepLabel(a.step, t) : a.name}
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A finished turn's subagents (`TurnMeta.subagents`), as the live card drew them. */
export const TurnSubagents = memo(function TurnSubagents({ refs }: { refs?: SubagentRef[] }) {
  if (!refs?.length) return null;
  return (
    <AgentActivity
      items={refs.map((r) => ({ id: r.id, name: r.name, description: r.description, step: null, status: r.ok === false ? "failed" : "done" }))}
    />
  );
});
