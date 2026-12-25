// The agent cursor over one of Renviel's own surfaces (the Device panel's phone
// screen, the desktop overlay window): the same drawing the in-app browser
// injects into its page (lib/agent-cursor-draw.ts), mounted inside this
// component's box. Put it in a positioned container; `event` coordinates are
// relative to that container. Each new `event` object is one step; the
// cursor follows Renviel's theme and reduced motion unless `theme` / `reduce`
// say otherwise (the dev preview shows both themes side by side).
import { useEffect, useRef } from "react";
import { installAgentCursor, type AgentCursorApi, type AgentCursorEvent } from "../lib/agent-cursor";
import { onMotionChange, reducedMotion } from "../lib/appearance";
import { useTheme } from "../lib/theme";

export function AgentCursor({
  event,
  theme,
  reduce,
  className = "",
}: {
  event: AgentCursorEvent | null;
  theme?: "light" | "dark";
  reduce?: boolean;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const api = useRef<AgentCursorApi | null>(null);
  const { resolved } = useTheme();
  // read when it's used, so a motion change between renders counts
  const props = useRef({ theme, reduce, resolved });
  props.current = { theme, reduce, resolved };
  const look = () => ({
    theme: props.current.theme ?? props.current.resolved,
    reduce: props.current.reduce ?? reducedMotion(),
  });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const a = installAgentCursor(el);
    api.current = a;
    a.set(look());
    const off = onMotionChange(() => a.set(look()));
    return () => {
      off();
      a.remove();
      api.current = null;
    };
  }, []);

  useEffect(() => {
    api.current?.set(look());
  }, [theme, resolved, reduce]);

  useEffect(() => {
    if (event) api.current?.send({ ...event, ...look() });
  }, [event]);

  return <div ref={box} aria-hidden="true" className={`pointer-events-none absolute inset-0 isolate z-10 ${className}`} />;
}
