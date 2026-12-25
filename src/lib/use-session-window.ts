import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, confirmDialog, onAgentEvent, onSessionSaved, onSettingsChanged } from "../api";
import { tt } from "../i18n";
import { SessionWindowHost, type HostDeps, type HostState } from "./session-window-host";

// React side of a session window's host: the listeners (agent events, saves,
// settings), focus and a slow poll. It starts the host once every listener is
// registered, so nothing that happens between the first read and the first
// listener is lost.

/** The safety net: what a missed event left stale is corrected within this long. */
const POLL_MS = 10_000;

const realDeps = (): HostDeps => ({
  api,
  confirm: confirmDialog,
  info: (m) => void toast.info(m),
  error: (m, description) => void toast.error(m, description ? { description } : undefined),
  t: tt,
});

export function useSessionWindow(sid: string): { host: SessionWindowHost; state: HostState } {
  const [host] = useState(() => new SessionWindowHost(sid, realDeps()));
  const state = useSyncExternalStore(host.subscribe, host.snapshot);
  useEffect(() => {
    let alive = true;
    const listeners = [onAgentEvent(host.handleEvent), onSessionSaved(host.handleSaved), onSettingsChanged(host.handleSettingsChanged)];
    const visible = () => document.visibilityState === "visible";
    const wake = () => {
      if (visible()) host.handleFocus();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    const poll = setInterval(() => {
      if (visible()) host.handlePoll();
    }, POLL_MS);
    void Promise.all(listeners).then(() => {
      if (alive) void host.start();
    });
    return () => {
      alive = false;
      clearInterval(poll);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      for (const l of listeners) void l.then((un) => un()).catch(() => {});
      host.detach();
    };
  }, [host]);
  return { host, state };
}
