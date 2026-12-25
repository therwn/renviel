// A visual in a window of its own (session_window.rs open_visual_window,
// label `visual-<session>:<id>`): the card alone, so it
// stays beside the chat while the chat moves on. Its updates (update_visual)
// and its state reach it like the card in the chat. It follows the main
// window's settings (language, theme, zoom, look) and writes none. Text for
// the message box (rv.send, Ask to fix) goes to the main window, where the
// session's draft is; links open in the system browser, like a session
// window's.
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, onSettingsChanged, type Settings } from "../api";
import { LangContext, setCurrentLanguage, useT } from "../i18n";
import { uiZoom } from "../lib/browser";
import { useWindowChrome } from "../lib/use-window-chrome";
import { appearanceOf, showAppearance } from "../lib/appearance";
import { ThemeProvider, type Theme } from "../lib/theme";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { toastError } from "@/lib/error-text";
import { TopBar } from "./TopBar";
import { VisualCard } from "./VisualCard";

const noop = () => {};

function storedTheme(): Theme {
  try {
    const v = localStorage.getItem("renviel-theme");
    if (v === "dark" || v === "light" || v === "system") return v;
  } catch {
    /* storage unavailable */
  }
  return "dark";
}

function Body({ session, id, title }: { session: string; id: string; title: string }) {
  const t = useT();
  const openLink = useCallback((url: string) => void api.openUrl(url).catch(() => {}), []);
  const toDraft = useCallback(
    (s: string, text: string) => void api.visualToDraft(s, text).catch((e) => toastError(e)),
    []
  );
  return (
    <div className="flex h-full flex-col bg-background">
      <TopBar className="flex items-center justify-center px-24">
        <span className="truncate text-body font-medium text-muted-foreground" data-tauri-drag-region>
          {title || t("visual.untitled")}
        </span>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <VisualCard session={session} id={id} title={title} onOpenLink={openLink} inWindow toDraft={toDraft} />
      </div>
    </div>
  );
}

export default function VisualWindow({ session, id }: { session: string; id: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [title, setTitle] = useState("");
  useEffect(() => {
    const load = () => void api.getSettings().then(setSettings, () => {});
    load();
    void api.visualInfo(session, id).then((v) => setTitle(v.title), () => {});
    const un = onSettingsChanged(load);
    return () => void un.then((f) => f());
  }, [session, id]);
  const language = settings?.language ?? "system";
  setCurrentLanguage(language);
  const theme: Theme = settings?.theme ?? storedTheme();
  useWindowChrome(uiZoom(settings?.ui_scale), settings?.density ?? "comfortable", title || undefined);
  // made when the settings change, not per render (it can carry a picture)
  const rawLook = settings?.appearance;
  const loaded = settings != null;
  const appearance = useMemo(() => (loaded ? JSON.stringify(appearanceOf({ appearance: rawLook })) : null), [loaded, rawLook]);
  useEffect(() => {
    if (appearance) showAppearance(JSON.parse(appearance));
  }, [appearance]);
  return (
    <LangContext.Provider value={language}>
      <ThemeProvider theme={theme} onChange={noop}>
        {/* TopBar reads the sidebar's state; there is none here */}
        <SidebarProvider open={false} onOpenChange={noop} className="flex h-full w-full overflow-hidden">
          <div className="h-full w-full">
            <Body session={session} id={id} title={title} />
          </div>
        </SidebarProvider>
        <Toaster />
      </ThemeProvider>
    </LangContext.Provider>
  );
}
