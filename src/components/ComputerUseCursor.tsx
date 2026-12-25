// The agent cursor over the desktop (window `cu-cursor`, computer_cursor.rs):
// a transparent, click-through window over the display holding the app an
// agent works, never key, never activated, left out of screen captures. It
// draws the shared dot-arrow (components/AgentCursor.tsx) at each step the
// backend sends: `cu-cursor` {seq, ev, verb, target, lang}. A step can come
// more than once while the page loads; a number already seen is dropped. It
// hears that one event and calls no command (capabilities/cu-cursor.json).
import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { resolveLang, setCurrentLanguage, tt } from "../i18n";
import { AgentCursor } from "./AgentCursor";
import { cursorEvent, type CursorPayload } from "../lib/computer-use";
import { useWindowTheme } from "../lib/window-theme";

export function ComputerUseCursor() {
  const [payload, setPayload] = useState<CursorPayload | null>(null);
  // no ThemeProvider in this window: the stored choice, kept up to date
  const theme = useWindowTheme();
  useEffect(() => {
    document.documentElement.classList.add("tray-window");
    let seen = 0;
    const un = listen<CursorPayload>("cu-cursor", (e) => {
      const p = e.payload;
      if (!p || typeof p.seq !== "number" || p.seq <= seen) return;
      seen = p.seq;
      const lang = resolveLang(p.lang ?? "system");
      setCurrentLanguage(lang);
      document.documentElement.lang = lang;
      setPayload(p);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);
  return <CursorLayer payload={payload} theme={theme} className="fixed inset-0" />;
}

/** The drawing for one payload at a time, in a box (`className` places it;
 *  the dev preview puts it over a fake app window). */
export function CursorLayer({ payload, theme, className }: { payload: CursorPayload | null; theme: "light" | "dark"; className: string }) {
  // each payload is one step: a new event object per payload, never per render
  const ev = useMemo(() => (payload ? cursorEvent(payload, tt) : null), [payload]);
  return (
    <div className={`bg-transparent ${className}`} data-testid="cu-cursor">
      <AgentCursor event={ev} theme={theme} />
    </div>
  );
}

export default ComputerUseCursor;
