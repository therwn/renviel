// Settings → Models → CLI updates: each installed CLI's version, where it came
// from and how it is kept current (cli_updates.rs), plus the automatic switch.
// Progress and the outcome reach App's `cli-install` listener like an install
// does; this list reads the state again whenever an update ends.
import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, Copy, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { api, CliUpdate } from "../api";
import { providerName } from "../providers";
import { useInstallsRunning } from "@/lib/installs";
import { cliChannel, cliStays, cliUpdateAction, cliUpdateLine, cliUpdateRefusal } from "@/lib/cli-updates";
import { Button } from "@/components/ui/button";
import { t } from "../i18n";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";
import { ProviderLogo } from "./Sidebar";

export function CliUpdates({ lang, auto, onAuto }: { lang?: string; auto: boolean; onAuto: (v: boolean) => void }) {
  const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
  const [rows, setRows] = useState<CliUpdate[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const running = useInstallsRunning();
  const seq = useRef(0);

  const load = useCallback((force: boolean) => {
    const my = ++seq.current;
    setChecking(true);
    api
      .cliUpdates(force)
      .then((r) => my === seq.current && setRows(r))
      .catch(() => my === seq.current && setRows((cur) => cur ?? []))
      .finally(() => my === seq.current && setChecking(false));
  }, []);

  useEffect(() => load(false), [load]);
  // an update (or an install) that ended, well or not: read the list again
  // (the hook hands back one shared set: its contents are the dependency)
  const runningKey = [...running].sort().join(",");
  const was = useRef<string[]>([]);
  useEffect(() => {
    const now = runningKey ? runningKey.split(",") : [];
    const ended = was.current.some((p) => !now.includes(p));
    was.current = now;
    if (ended) load(false);
  }, [runningKey, load]);
  useEffect(() => {
    const on = () => load(false);
    window.addEventListener("renviel:cli-installed", on);
    return () => window.removeEventListener("renviel:cli-installed", on);
  }, [load]);

  const update = (r: CliUpdate, newLine = r.new_line) => {
    api.updateCli(r.provider, newLine).catch((e) => {
      const name = providerName(r.provider);
      const why = cliUpdateRefusal(String(e));
      toast.error(why ? T(why, { name }) : T("cliup.toast.failed", { name }), {
        description: why ? undefined : String(e).slice(-300) || undefined,
      });
    });
  };
  const copy = (r: CliUpdate) => {
    if (!r.command) return;
    navigator.clipboard
      .writeText(r.command)
      .then(() => {
        setCopied(r.provider);
        setTimeout(() => setCopied((c) => (c === r.provider ? null : c)), 1500);
      })
      .catch(() => {});
  };

  return (
    <>
      <GroupTitle>{T("cliup.title")}</GroupTitle>
      <Card>
        <Row label={T("cliup.auto")} desc={T("cliup.autoDesc")}>
          <Switch label={T("cliup.auto")} checked={auto} onChange={onAuto} />
        </Row>
        {rows === null ? (
          <div className="flex items-center gap-1.5 px-3.5 py-3 text-label text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> {T("cliup.checking")}
          </div>
        ) : rows.length === 0 ? (
          <div className="px-3.5 py-3 text-label text-muted-foreground">{T("cliup.empty")}</div>
        ) : (
          rows.map((r) => {
            // the live set (App's `cli-install` listener), not the list's
            // snapshot: a failed update must not leave the row on "Updating…"
            const busy = running.has(r.provider);
            const line = cliUpdateLine(r);
            const channel = cliChannel(r);
            const action = cliUpdateAction(r);
            const showCommand = !action && r.available && !!r.command;
            return (
              <div key={r.provider} data-cli-update={r.provider} className="flex items-center gap-3 px-3.5 py-2.5">
                <ProviderLogo provider={r.provider} className="size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-body font-medium">{providerName(r.provider)}</div>
                  <div className="truncate text-label text-muted-foreground">
                    {busy ? T("cliup.updating") : T(line.key, line.vars)}
                    {!busy && channel && ` · ${T(channel)}`}
                  </div>
                  {!busy && r.new_line && (
                    <div className="text-label text-muted-foreground">{T("cliup.newLineDesc", { name: providerName(r.provider) })}</div>
                  )}
                  {!busy && r.below_tested && (
                    <div className="flex items-center gap-1 text-label text-warn">
                      <CircleAlert className="size-3.5 shrink-0" />
                      {T("cliup.oldTested", { tested: r.below_tested })}
                    </div>
                  )}
                  {!busy && showCommand && (
                    <button
                      type="button"
                      onClick={() => copy(r)}
                      title={T("cliup.copy")}
                      className="mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-background/60 px-1.5 py-0.5 font-mono text-caption text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Copy className="size-3 shrink-0" />
                      <span className="truncate">{copied === r.provider ? T("cliup.copied") : r.command}</span>
                    </button>
                  )}
                </div>
                {busy ? (
                  <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-label={T("cliup.updating")} />
                ) : (
                  action && (
                    <div className="flex shrink-0 flex-col items-stretch gap-1.5">
                      <Button size="sm" variant={(r.latest || r.new_line) && action !== "cliup.tryUpdate" ? "default" : "outline"} onClick={() => update(r)}>
                        {T(action)}
                      </Button>
                      {cliStays(r, auto) && (
                        <Button size="sm" variant="outline" onClick={() => update(r, false)}>
                          {T("cliup.tryUpdate")}
                        </Button>
                      )}
                    </div>
                  )
                )}
              </div>
            );
          })
        )}
        <div className="flex justify-end px-3.5 py-2.5">
          <Button size="sm" variant="ghost" disabled={checking} onClick={() => load(true)}>
            {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}
            {T("cliup.check")}
          </Button>
        </div>
      </Card>
    </>
  );
}
