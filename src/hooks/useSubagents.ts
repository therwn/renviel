import { useEffect, useState } from "react";
import { onAgentEvent, type SubagentItem } from "../api";
import { subagentsAfter } from "../lib/live";

/** The subagents each session's running turn split into (Claude Code's Task /
 *  Agent tool, Codex's sub-agents), for the sidebar's rows under a session.
 *  Live only, like the chat's card: the list goes when the turn ends. */
export function useSubagents(): Readonly<Record<string, SubagentItem[]>> {
  const [bySession, setBySession] = useState<Record<string, SubagentItem[]>>({});
  useEffect(() => {
    const un = onAgentEvent(({ session_id: sid, event }) => {
      // a second opinion streams beside its session, it isn't a turn of it
      if (sid.endsWith("::second")) return;
      if (event.type === "subagent" || event.type === "subagent_step" || event.type === "subagent_done") {
        setBySession((m) => ({ ...m, [sid]: subagentsAfter(m[sid] ?? [], event) }));
      } else if (event.type === "done") {
        setBySession((m) => {
          if (!(sid in m)) return m;
          const next = { ...m };
          delete next[sid];
          return next;
        });
      }
    });
    return () => void un.then((f) => f());
  }, []);
  return bySession;
}
