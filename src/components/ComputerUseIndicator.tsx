// The "agent is using the computer" pill (window `cu-indicator`, computer_use.rs):
// shown at the top of the display holding the app an agent works, click-through
// and never key. It hears one event, `cu-indicator` {app, lang, held}, and calls
// no command. `held`: the global Esc is the system's now (while an action runs
// and a moment after), so the pill says "Esc to stop" only then, and its dots
// pulse. The look is the agent cursor's pill (lib/agent-cursor.ts): the theme's
// opaque surface, text and hairline, monochrome dots, no red.
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { LangContext, resolveLang, setCurrentLanguage, tt, type Lang } from "../i18n";
import { AGENT_CURSOR_COLORS } from "../lib/agent-cursor";
import { useWindowTheme } from "../lib/window-theme";

export interface PillState {
  app: string;
  lang: string;
  held?: boolean;
}

export function ComputerUseIndicator() {
  const [state, setState] = useState<PillState | null>(null);
  useEffect(() => {
    document.documentElement.classList.add("tray-window");
    const un = listen<PillState>("cu-indicator", (e) => setState(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, []);
  const lang: Lang = resolveLang(state?.lang ?? "system");
  setCurrentLanguage(lang);
  document.documentElement.lang = lang;
  if (!state) return null;
  return (
    <LangContext.Provider value={lang}>
      <div className="flex h-screen w-screen items-center justify-center bg-transparent" data-testid="cu-indicator">
        <ComputerUsePill app={state.app} held={!!state.held} />
      </div>
    </LangContext.Provider>
  );
}

/** The pill itself (the dev preview passes `theme` to show both). */
export function ComputerUsePill({ app, held, theme }: { app: string; held: boolean; theme?: "light" | "dark" }) {
  const own = useWindowTheme();
  const c = AGENT_CURSOR_COLORS[theme ?? own];
  return (
    <div
      className="flex h-8 items-center gap-2 rounded-full border px-3.5 text-label shadow-sm"
      style={{ background: c.surface, color: c.text, borderColor: c.line }}
      data-held={held ? "true" : "false"}
    >
      {/* the agent's mark: three dots, as on the cursor's pill; they pulse while Esc is held */}
      <span className="flex flex-none gap-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <i
            key={i}
            className={`block size-[4px] rounded-full ${held ? "cu-pill-dot" : ""}`}
            style={{ background: c.text, animationDelay: `${i * 0.2}s` }}
          />
        ))}
      </span>
      <span className="max-w-64 truncate font-medium">{tt("cu.indicator", { app })}</span>
      {held && (
        <>
          <span aria-hidden>·</span>
          <span>{tt("cu.indicatorStop")}</span>
        </>
      )}
    </div>
  );
}
