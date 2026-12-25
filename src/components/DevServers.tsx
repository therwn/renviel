// The session's Dev servers block (OverviewPanel): its folder's launch.json
// configurations or package.json scripts, started and stopped by the person,
// opened in the in-app browser. Backend: dev_servers.rs.
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Play, ScrollText, Square } from "lucide-react";
import { toast } from "sonner";
import { api, onDevServers, type AgentServer, type DevServer } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { devEnvLine, devErrorText, devLive, devPort, devShown, devStatusText } from "@/lib/launch-servers";

/** The folder's servers, read again whenever one changes state. */
export function useDevServers(sessionId: string, workdir: string): { servers: DevServer[]; reload: () => void } {
  const [servers, setServers] = useState<DevServer[]>([]);
  const reload = useCallback(() => {
    api.devServers(sessionId).then(setServers, () => setServers([]));
  }, [sessionId]);
  useEffect(() => {
    reload();
    const un = onDevServers(reload);
    return () => {
      void un.then((f) => f());
    };
  }, [reload, workdir]);
  return { servers, reload };
}

/** How often the block looks for servers the agent started. */
export const AGENT_SERVER_POLL_MS = 5000;

/** Servers the session's agent started (agent_servers.rs), read every 5 s
 *  while the block is mounted and the window is visible. */
export function useAgentServers(sessionId: string): AgentServer[] {
  const [servers, setServers] = useState<AgentServer[]>([]);
  useEffect(() => {
    let live = true;
    const read = () => {
      if (document.hidden) return;
      api.devServersAgent(sessionId).then(
        (s) => live && setServers((cur) => (JSON.stringify(cur) === JSON.stringify(s) ? cur : s)),
        () => live && setServers([])
      );
    };
    setServers([]);
    read();
    const id = window.setInterval(read, AGENT_SERVER_POLL_MS);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [sessionId]);
  return servers;
}

const ICON_BTN = "grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";

export function DevServerRows({
  sessionId,
  servers,
  agent = [],
  reload,
  onOpenLink,
}: {
  sessionId: string;
  servers: DevServer[];
  /** servers the session's agent started (`useAgentServers`) */
  agent?: AgentServer[];
  reload: () => void;
  onOpenLink: (url: string) => void;
}) {
  const t = useT();
  const [log, setLog] = useState<{ name: string; lines: string[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const act = (s: DevServer) => {
    setBusy(s.name);
    // a start names what this row shows: the backend refuses it when the
    // file says something else by now, and the reload shows the new one
    const run = devLive(s) ? api.devServerStop(sessionId, s.name) : api.devServerStart(sessionId, s.name, s.fingerprint).then(() => undefined);
    run.catch((e) => toast.error(devErrorText(e))).finally(() => {
      setBusy(null);
      reload();
    });
  };
  const showLog = (s: DevServer) => {
    if (log?.name === s.name) return setLog(null);
    api.devServerLog(sessionId, s.name).then((lines) => setLog({ name: s.name, lines }), () => setLog({ name: s.name, lines: [] }));
  };
  // a log open for a running server follows it
  useEffect(() => {
    if (!log) return;
    const s = servers.find((x) => x.name === log.name);
    if (!s || !devLive(s)) return;
    const id = window.setInterval(() => {
      api.devServerLog(sessionId, log.name).then((lines) => setLog((cur) => (cur?.name === log.name ? { name: log.name, lines } : cur)), () => {});
    }, 1500);
    return () => window.clearInterval(id);
  }, [log?.name, servers, sessionId]);
  return (
    <>
      {servers.map((s) => {
        const live = devLive(s);
        const status = devStatusText(s);
        const port = devPort(s.url);
        const command = devShown(s.command);
        return (
          <div key={s.name} className="flex flex-col" data-testid="dev-server">
            <div className="group/dev flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-body" title={command}>
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  s.status === "ready" ? "bg-ok" : s.status === "starting" || s.status === "stopping" ? "animate-pulse bg-muted-foreground" : s.status === "failed" ? "bg-destructive" : "bg-foreground/20"
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{s.name}</span>
                {/* the whole command, wrapped: its tail can be what matters */}
                <span className={cn("block font-mono text-caption text-muted-foreground", status ? "truncate" : "break-all")}>
                  {status ? `${status}${port ? ` · ${port}` : ""}` : command}
                </span>
              </span>
              {s.url && s.status === "ready" && (
                <button type="button" className={ICON_BTN} title={t("ov.dev.open")} aria-label={t("ov.dev.open")} onClick={() => onOpenLink(s.url!)}>
                  <ExternalLink className="size-3.5" aria-hidden />
                </button>
              )}
              {s.status !== "stopped" && (
                <button type="button" className={ICON_BTN} title={t("ov.dev.log")} aria-label={t("ov.dev.log")} aria-pressed={log?.name === s.name} onClick={() => showLog(s)}>
                  <ScrollText className="size-3.5" aria-hidden />
                </button>
              )}
              <button
                type="button"
                className={ICON_BTN}
                disabled={busy === s.name || s.status === "stopping"}
                title={live ? t("ov.dev.stop") : t("ov.dev.start")}
                aria-label={`${live ? t("ov.dev.stop") : t("ov.dev.start")} ${s.name}`}
                onClick={() => act(s)}
              >
                {live ? <Square className="size-3" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
              </button>
            </div>
            {(s.script || s.cwd) && (
              // what the command really runs, and where: shown, and part of what
              // a start must match (a script changed since is refused)
              <ul className="mx-1.5 mb-0.5 flex flex-col gap-0.5 pl-4 font-mono text-caption leading-snug text-muted-foreground" data-testid="dev-server-runs">
                {s.script && <li className="break-all">{t("ov.dev.script", { script: devShown(s.script) })}</li>}
                {s.cwd && <li className="break-all">{t("ov.dev.cwd", { path: devShown(s.cwd) })}</li>}
              </ul>
            )}
            {s.env.length > 0 && (
              // the environment runs with the command, so it is shown with it,
              // whole and wrapped (NODE_OPTIONS can change what "npm run dev" does)
              <ul className="mx-1.5 mb-1 flex flex-col gap-0.5 pl-4 font-mono text-caption leading-snug text-muted-foreground" aria-label={t("ov.dev.env")} data-testid="dev-server-env">
                {s.env.map((pair) => (
                  <li key={pair[0]} className="break-all">
                    {devEnvLine(pair)}
                  </li>
                ))}
              </ul>
            )}
            {log?.name === s.name && (
              <pre className="mx-1.5 mb-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/60 p-2 font-mono text-caption leading-snug text-muted-foreground">
                {log.lines.slice(-80).join("\n") || "…"}
              </pre>
            )}
          </div>
        );
      })}
      {agent.map((s) => (
        <div key={`agent-${s.port}`} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-body" data-testid="agent-server" title={s.command}>
          <span className="size-2 shrink-0 rounded-full bg-ok" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{t("agentTools.dev.started", { address: `localhost:${s.port}` })}</span>
            {s.command && <span className="block truncate font-mono text-caption text-muted-foreground">{s.command}</span>}
          </span>
          <button type="button" className={ICON_BTN} title={t("ov.dev.open")} aria-label={`${t("ov.dev.open")} localhost:${s.port}`} onClick={() => onOpenLink(s.url)}>
            <ExternalLink className="size-3.5" aria-hidden />
          </button>
        </div>
      ))}
      {servers.length > 0 && servers.every((s) => s.source === "package") && (
        <div className="px-1.5 pt-1 text-caption text-muted-foreground">{t("ov.dev.fromPackage")}</div>
      )}
    </>
  );
}
