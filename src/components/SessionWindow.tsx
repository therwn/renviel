import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { readBootLook } from "../lib/boot-look";
import { setDictationWords } from "@/lib/dictation-words";
import { setShownBindings } from "@/lib/binding-hints";
import { api } from "../api";
import { LangContext, setCurrentLanguage, tt, useT } from "../i18n";
import { sessionTitle } from "@/lib/session-title";
import { owedHandoff } from "../lib/handoff";
import { uiZoom } from "../lib/browser";
import { useSessionWindow } from "../lib/use-session-window";
import { useWindowChrome } from "../lib/use-window-chrome";
import { appearanceOf, showAppearance } from "../lib/appearance";
import { ThemeProvider, type Theme } from "../lib/theme";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { toasterPlace, useModalOpen } from "@/lib/toasts";
import { toast } from "sonner";
import { chatSettingsProps } from "@/lib/chat-settings-props";
import Chat from "./Chat";
import { TopBar } from "./TopBar";

// A session in a window of its own (main.rs open_session_window; main.tsx renders this
// instead of <App/> for a window labelled `session-<id>`).
//
// It is NOT a second App. App is the one host of everything that sends or notifies
// by itself: the send queue, "continue automatically", workflows, the goal loop,
// automations, OS notifications and sounds, the quota warnings, the dock badge,
// the update check, the usage ping, sign-in, settings writes, the global
// hotkey. Every agent event is broadcast to ALL windows, so a second App would
// double each of them. This window shows ONE session through the same Chat and acts
// only when its person does (send, stop, switch account, undo, model…), through the
// same backend commands. What it leaves to the main window: the queue, panels, the
// editor, Compare, second opinions, check chips, "own branch", settings.
// src/session-window.test.ts holds the rest of that list against the source.

const noop = () => {};

/** The theme before settings are read: what the main window stored (it paints the page the same way). */
function storedTheme(): Theme {
  try {
    const v = localStorage.getItem("renviel-theme");
    if (v === "dark" || v === "light" || v === "system") return v;
  } catch {
    /* storage unavailable */
  }
  return "dark";
}

// The lights' room: the main window's header clears them AND App's floating chrome (the sidebar
// toggle, search, usage, settings); here only the lights sit at the left.
const LEFT_CLEAR = { "--chrome-clear": "calc(var(--tl-right) + 16px)" } as CSSProperties;

function Quiet({ gone }: { gone: boolean }) {
  const t = useT();
  return (
    <div className="flex h-full flex-col bg-background">
      <TopBar className="flex items-center" />
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        {gone ? (
          <div>
            <div className="text-body font-medium">{t("sw.gone.title")}</div>
            <div className="mt-1 text-body text-muted-foreground">{t("sw.gone.hint")}</div>
          </div>
        ) : (
          <div className="text-body text-muted-foreground">{t("sw.loading")}</div>
        )}
      </div>
    </div>
  );
}

export default function SessionWindow({ sessionId }: { sessionId: string }) {
  const { host, state } = useSessionWindow(sessionId);
  const { session, profiles, profilesLoaded, settings, turn, phase, forkSourceTitle } = state;
  const modalOpen = useModalOpen();
  // follows the main window's settings (read on open and when it saves); never writes them
  // until they are read: the last saved zoom / density / language (lib/boot-look.ts)
  const [bootLook] = useState(readBootLook);
  const language = settings?.language ?? bootLook.language ?? "system";
  setCurrentLanguage(language);
  // dictation words, like the language
  setDictationWords(settings?.dictation_words, settings?.dictation_fillers);
  // the hints that name a shortcut follow the main window's Settings → Shortcuts
  useEffect(() => setShownBindings(settings?.keybindings), [settings?.keybindings]);
  const theme: Theme = settings?.theme ?? storedTheme();
  useWindowChrome(uiZoom(settings?.ui_scale ?? bootLook.ui_scale), settings?.density ?? bootLook.density ?? "comfortable", session ? sessionTitle(session.title) : undefined);
  // palette, accent, chat width… as the main window last saved them (index.html painted the cache)
  // made when the settings change, not per render (it can carry a picture)
  const rawLook = settings?.appearance;
  const loaded = settings != null;
  const appearance = useMemo(() => (loaded ? JSON.stringify(appearanceOf({ appearance: rawLook })) : null), [loaded, rawLook]);
  useEffect(() => {
    if (appearance) showAppearance(JSON.parse(appearance));
  }, [appearance]);

  const profile = profiles.find((p) => p.id === session?.profile_id);
  const showMain = useCallback(() => void api.showMainWindow(sessionId).catch(() => {}), [sessionId]);
  const windowing = useMemo(() => ({ kind: "satellite" as const, showMain }), [showMain]);
  const pending = useMemo(() => (session ? owedHandoff(session) : null), [session]);
  const openLink = useCallback((url: string) => void api.openUrl(url).catch(() => {}), []);
  const openSession = useCallback((id: string) => void api.showMainWindow(id).catch(() => {}), []);

  return (
    <LangContext.Provider value={language}>
      <ThemeProvider theme={theme} onChange={noop}>
        <SidebarProvider open={false} onOpenChange={noop} className="flex h-full w-full overflow-hidden" style={LEFT_CLEAR}>
          <SidebarInset className="min-w-0">
            {phase === "ready" && session ? (
              <Chat
                windowing={windowing}
                session={session}
                profiles={profiles}
                profilesLoaded={profilesLoaded}
                live={turn.live}
                running={turn.running}
                pendingSwitch={pending}
                forkSourceTitle={forkSourceTitle}
                // what it reads from Settings, as the pane beside does (lib/chat-settings-props.ts)
                {...chatSettingsProps(settings, profile, session)}
                // permission modes are Settings: this window writes none
                onPermChange={() => toast.info(tt("sw.permInMain"))}
                onSend={(text, attachments, truncateIdx, permOverride) => host.send(text, attachments, truncateIdx, permOverride)}
                onStop={() => void host.stop()}
                onSwitch={(id) => host.switchTo(id)}
                onSwitchAndRetry={(id) => void host.switchAndResend(id)}
                // an owed handoff is the transcript's own (owedHandoff): nothing is pending in memory here
                onCancelSwitch={noop}
                onModelChange={(model, efforts) => void host.setModel(model, efforts)}
                onEffortChange={(effort) => void host.setEffort(effort)}
                onWorkdirChange={(dir) => void host.setWorkdir(dir)}
                onRename={(title) => void host.rename(title)}
                onPinMessage={(idx, pinned) => void host.pinMessage(idx, pinned)}
                onSessionOptions={(web, dirs) => void host.setOptions(web, dirs)}
                onSessionUpdated={host.show}
                onOpenLink={openLink}
                onOpenSession={openSession}
                // the main window's: the view switch, the docks, the panels
                view="agent"
                onView={noop}
                dock={{ right: false, bottom: false }}
                onToggleDock={noop}
                onTogglePanel={noop}
              />
            ) : (
              <Quiet gone={phase === "gone"} />
            )}
          </SidebarInset>
        </SidebarProvider>
        <Toaster position={toasterPlace({ modal: modalOpen, browserRight: false })} />
      </ThemeProvider>
    </LangContext.Provider>
  );
}
