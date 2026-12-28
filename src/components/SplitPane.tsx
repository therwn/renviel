// A session beside the first in the main window (one of App's `panes`, up to
// three). It is a session window's host (lib/session-window-host.ts) inside
// the main window, not a second App: it acts only when its person does (send,
// stop, switch, model…), and the queue, workflows, notifications and panels
// stay with App and the session on the left. Closing it never stops its turn;
// "Open in its own window" hands it to a session window (session_window.rs).
import { useCallback, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { api, type Settings } from "../api";
import { tt, useT } from "../i18n";
import { owedHandoff } from "../lib/handoff";
import { useSessionWindow } from "../lib/use-session-window";
import { chatSettingsProps } from "@/lib/chat-settings-props";
import { paneCounter } from "@/lib/split";
import Chat from "./Chat";
import type { McpMenuActions } from "./McpMenu";
import { NoChromeClear, TopBar } from "./TopBar";

const noop = () => {};
// the backend sends `session-saved` while any pane is open: on with the first
// pane, off after the last (closing one of three keeps it on for the others)
const panesMounted = paneCounter();

export function SplitPane({
  sessionId,
  settings,
  many = false,
  onClose,
  onOpenHere,
  onPopOut,
  onOpenLink,
  onOpenSession,
  onOpenUsage,
  onOpenCustomize,
  mcpActions,
}: {
  sessionId: string;
  settings: Settings | null;
  /** other panes are open too: the close button closes only this one */
  many?: boolean;
  onClose: (id: string) => void;
  /** put this session on the left (the pane closes) */
  onOpenHere: (id: string) => void;
  /** to a session window of its own (the pane closes) */
  onPopOut?: (id: string) => void;
  onOpenLink: (url: string) => void;
  onOpenSession: (id: string) => void;
  /** Settings → Usage (the context ring's panel) */
  onOpenUsage?: () => void;
  /** Customize's MCP servers or skills (the same panel) */
  onOpenCustomize?: (tab: "mcp" | "skills") => void;
  /** the + menu's MCP servers: App writes the settings, as for its own chat */
  mcpActions?: McpMenuActions;
}) {
  const t = useT();
  const { host, state } = useSessionWindow(sessionId);
  const { session, profiles, profilesLoaded, turn, phase, forkSourceTitle } = state;
  const profile = profiles.find((p) => p.id === session?.profile_id);
  const pending = useMemo(() => (session ? owedHandoff(session) : null), [session]);
  const close = useCallback(() => onClose(sessionId), [onClose, sessionId]);
  const windowing = useMemo(
    () => ({
      kind: "satellite" as const,
      showMain: () => onOpenHere(sessionId),
      split: { close, many, popOut: onPopOut ? () => onPopOut(sessionId) : undefined },
    }),
    [onOpenHere, onPopOut, close, many, sessionId]
  );
  // the backend tells this pane when another part of the app saved the session
  useEffect(() => {
    if (panesMounted.open()) void api.setSplitPane(true).catch(() => {});
    return () => {
      if (panesMounted.close()) void api.setSplitPane(false).catch(() => {});
    };
  }, []);
  const gone = phase === "gone";
  useEffect(() => {
    if (gone) close();
  }, [gone, close]);
  const openSession = useCallback((id: string) => onOpenSession(id), [onOpenSession]);

  return (
    <NoChromeClear.Provider value={true}>
      <section data-split-pane={sessionId} className="h-full min-w-0 border-l border-border" aria-label={t("split.paneLabel")}>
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
            // what it reads from Settings, as a session window does (lib/chat-settings-props.ts)
            {...chatSettingsProps(settings, profile, session)}
            // permission modes are Settings; the pane writes none
            onPermChange={() => toast.info(tt("sw.permInMain"))}
            onSend={(text, attachments, truncateIdx, permOverride) => host.send(text, attachments, truncateIdx, permOverride)}
            onStop={() => void host.stop()}
            onSwitch={(id) => host.switchTo(id)}
            onSwitchAndRetry={(id) => void host.switchAndResend(id)}
            onCancelSwitch={noop}
            onModelChange={(model, efforts) => void host.setModel(model, efforts)}
            onEffortChange={(effort) => void host.setEffort(effort)}
            onWorkdirChange={(dir) => void host.setWorkdir(dir)}
            onRename={(title) => void host.rename(title)}
            onPinMessage={(idx, pinned) => void host.pinMessage(idx, pinned)}
            onSessionOptions={(web, dirs) => void host.setOptions(web, dirs)}
            onSessionUpdated={host.show}
            onOpenLink={onOpenLink}
            onOpenSession={openSession}
            onOpenUsage={onOpenUsage}
            onOpenCustomize={onOpenCustomize}
            mcpActions={mcpActions}
            view="agent"
            onView={noop}
            dock={{ right: false, bottom: false }}
            onToggleDock={noop}
            onTogglePanel={noop}
          />
        ) : (
          <div className="flex h-full flex-col bg-background">
            <TopBar />
            <div className="flex flex-1 items-center justify-center text-body text-muted-foreground">{t("sw.loading")}</div>
          </div>
        )}
      </section>
    </NoChromeClear.Provider>
  );
}
