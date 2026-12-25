// "Install first" gate for sign-ins: a provider whose CLI is missing (or
// whose Node.js is too old to start it) can't be signed in, so the UI says
// so up front and offers the one-click install (install_cli) right there
// (SignInDialog). Installs started here are "quiet": App skips its progress toasts and the
// gate shows progress itself.
import { percent } from "@/lib/locale-number";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { api, CliStatus, installsRunning, onCliInstall, Provider, quietInstalls } from "../api";
import { providerName } from "../providers";
import { tt, useT } from "../i18n";
import { OFFLINE } from "@/lib/cli-updates";
import { fmtBytes, fmtClock, installView, trackInstall, type InstallTrack } from "@/lib/install-progress";

interface InstallState {
  running: boolean;
  /** stage, bytes, the latest output line (lib/install-progress.ts) */
  track?: InstallTrack;
  /** install_cli error: "manual" | "node-missing" | installer output */
  error?: string;
}

export function useCliStatus(provider: Provider | null) {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [install, setInstall] = useState<InstallState | null>(null);
  const afterOk = useRef<(() => void) | null>(null);
  /** this gate started the install that's still running (it's "quiet") */
  const mine = useRef(false);

  const refresh = useCallback(async () => {
    if (!provider) return null;
    try {
      const st = await api.cliStatus(provider);
      setStatus(st);
      return st;
    } catch {
      return null;
    }
  }, [provider]);

  useEffect(() => {
    setStatus(null);
    // an install started elsewhere (or before a reopen) is still running
    setInstall(provider && installsRunning.has(provider) ? { running: true, track: { startedAt: Date.now() } } : null);
    void refresh();
  }, [refresh]);

  // closed (Cancel, Esc, Add account closed / another provider picked) while
  // its install runs on: hand the install back to App's toasts — otherwise it
  // finished (or failed) with nothing ever shown
  useEffect(() => {
    if (!provider) return;
    return () => {
      if (!mine.current) return;
      mine.current = false;
      quietInstalls.delete(provider);
      toast.loading(tt("app.install.running", { name: providerName(provider) }), { id: `install-${provider}` });
    };
  }, [provider]);

  useEffect(() => {
    if (!provider) return;
    const un = onCliInstall((ev) => {
      if (ev.provider !== provider) return;
      if (!ev.done) {
        setInstall((cur) => ({ running: true, track: trackInstall(cur?.running ? cur.track : undefined, ev, Date.now()) }));
        return;
      }
      quietInstalls.delete(provider);
      mine.current = false;
      void refresh().then((st) => {
        if (ev.ok && st?.ready) {
          setInstall(null);
          afterOk.current?.();
        } else {
          setInstall({ running: false, error: ev.ok ? "" : ev.error ?? "" });
        }
        afterOk.current = null;
      });
    });
    // installed from elsewhere (Settings)
    const onInstalled = (e: Event) => {
      if ((e as CustomEvent<Provider>).detail === provider) void refresh();
    };
    window.addEventListener("renviel:cli-installed", onInstalled);
    return () => {
      void un.then((f) => f());
      window.removeEventListener("renviel:cli-installed", onInstalled);
    };
  }, [provider, refresh]);

  /** install; `then` runs once the CLI is ready (e.g. continue the sign-in) */
  const start = useCallback(
    (then?: () => void) => {
      if (!provider) return;
      afterOk.current = then ?? null;
      setInstall({ running: true, track: { startedAt: Date.now() } });
      // already running (from elsewhere): its events reach this gate too
      if (installsRunning.has(provider)) return;
      quietInstalls.add(provider);
      mine.current = true;
      api.installCli(provider).catch((e) => {
        quietInstalls.delete(provider);
        mine.current = false;
        setInstall({ running: false, error: String(e) });
      });
    },
    [provider]
  );

  return { status, install, start, refresh };
}

export type CliGateState = ReturnType<typeof useCliStatus>;

export function useGateText(provider: Provider, gate: CliGateState) {
  const t = useT();
  const name = providerName(provider);
  const st = gate.status;
  const nodeOld = !!st?.path && !!st.node_need;
  const title = nodeOld ? t("cliGate.nodeTitle", { name }) : t("cliGate.title", { name });
  const body = nodeOld
    ? st?.node_have && st.node_have !== "none"
      ? t("cliGate.nodeBody", { need: st.node_need ?? "", have: st.node_have })
      : t("cliGate.nodeBodyNone", { need: st?.node_need ?? "" })
    : st?.auto
      ? t("cliGate.body")
      : t("cliGate.bodyManual");
  const err = gate.install?.error;
  const error =
    err === undefined
      ? null
      : err === "manual"
        ? t("cliGate.bodyManual")
        : err === "node-missing"
          ? t("cliGate.nodeFailed")
          : err.startsWith(OFFLINE)
            ? t("err.offline")
            : err
              ? t("cliGate.failed", { detail: err.slice(-240) })
              : t("cliGate.stillMissing", { name });
  const tr = gate.install?.track;
  const stage = !gate.install?.running
    ? null
    : tr?.stage === "waiting" && tr.after
      ? t("cliGate.stage.waiting", { after: providerName(tr.after) })
      : tr?.stage === "script"
        ? t("cliGate.stage.script", { name })
        : tr?.stage === "node"
          ? t("cliGate.stage.node")
          : tr?.stage === "package"
            ? t("cliGate.stage.package", { name })
            : t("cliGate.stage.start");
  return { title, body, error, stage, track: tr };
}

/** re-renders every `ms` while mounted (the elapsed clock and the estimate) */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

/** "38 MB / 140 MB · about 40 s left": what the bar stands for, in words */
export function progressWords(tr: InstallTrack | undefined, now: number, t: typeof tt): string | null {
  if (!tr) return null;
  const v = installView(tr, now);
  if (v.done === undefined) return null;
  if (!v.total) return t("cliGate.sizeSoFar", { done: fmtBytes(v.done) });
  const size = t("cliGate.size", { done: fmtBytes(Math.min(v.done, v.total)), total: fmtBytes(v.total) });
  if (v.done >= v.total) return `${size} · ${t("cliGate.finishing")}`;
  if (v.eta === undefined) return size;
  const left = v.eta < 60 ? t("cliGate.etaSec", { n: v.eta }) : t("cliGate.etaMin", { n: Math.ceil(v.eta / 60) });
  return `${size} · ${left}`;
}

/** stage + % + bar (determinate when the download's size is known) + bytes,
 *  time left and time so far + the latest output line, clipped — installer
 *  output is full of long paths */
export function InstallProgress({ stage, track }: { stage: string; track?: InstallTrack }) {
  const t = useT();
  const now = useNow(1000);
  const v = track ? installView(track, now) : undefined;
  const pct = v?.pct;
  const words = progressWords(track, now, t);
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-foreground">
        <LoaderCircle className="size-3 shrink-0 animate-spin" />
        <span className="min-w-0 truncate font-medium">{stage}</span>
        {pct !== undefined && <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">{percent(pct)}</span>}
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
        {pct !== undefined ? (
          <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
        ) : (
          <div className="install-indeterminate h-full w-1/3 rounded-full bg-primary" />
        )}
      </div>
      <div className="flex min-w-0 items-baseline gap-2 text-caption text-muted-foreground">
        <span className="min-w-0 truncate tabular-nums">{words ?? (track?.line ? <span className="font-mono">{track.line}</span> : null)}</span>
        {v && <span className="ml-auto shrink-0 tabular-nums">{fmtClock(v.elapsed)}</span>}
      </div>
      {words && track?.line && <div className="min-w-0 truncate font-mono text-caption text-muted-foreground">{track.line}</div>}
    </div>
  );
}
