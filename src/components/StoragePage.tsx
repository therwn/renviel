import { percent } from "@/lib/locale-number";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FolderOpen, RefreshCw } from "lucide-react";
import { toastError } from "@/lib/error-text";
import { api, type DiskArea, type DiskUsage, type Profile, type Provider } from "../api";
import { providerName } from "../providers";
import { t, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { fmtBytes } from "@/lib/install-progress";
import { accountName } from "@/lib/account-name";
import { STORAGE_COLORS, storageSlices, type Slice } from "@/lib/storage";
import { ProviderLogo } from "./Sidebar";
import { Card, GroupTitle } from "./SettingsParts";

// Settings → Storage (owner, 2026-11-27): where sessions take space on this
// computer, per provider (main::disk_usage, disk_usage.rs). Top to bottom:
//   1. one bar: Renviel's own data, each provider's accounts, the CLIs it installed
//   2. per provider: each account's CLI folder, split into conversations,
//      logs & cache, plugins & skills, the rest
//   3. Renviel's own folder and the installed CLIs, split the same way
//   4. the largest sessions (their file, notes, visuals and CLI transcripts)
// Read-only: it shows and opens folders, it deletes nothing.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

const PART_KEY: Record<string, I18nKey> = {
  conversations: "storage.part.conversations",
  cache: "storage.part.cache",
  extensions: "storage.part.extensions",
  other: "storage.part.other",
  sessions: "storage.part.sessions",
  attachments: "storage.part.attachments",
  checkpoints: "storage.part.checkpoints",
  handoffs: "storage.part.handoffs",
  visuals: "storage.part.visuals",
};
const partLabel = (key: string, T: Tr) => (PART_KEY[key] ? T(PART_KEY[key]) : providerName(key as Provider) || key);

/** a share as "42%" / "%42", never 0 for something that is there */
const pct = (n: number, of: number) => percent(of > 0 ? Math.max(1, Math.round((n / of) * 100)) : 0);

/** a bar of `slices`, each as wide as its share */
function StackBar({ slices, total, tall }: { slices: Slice[]; total: number; tall?: boolean }) {
  return (
    <div className={cn("flex w-full overflow-hidden rounded-full bg-muted", tall ? "h-3" : "h-1.5")} role="img" aria-hidden>
      {slices.map((s) => (
        <span
          key={s.key}
          className="h-full shrink-0 border-r border-background last:border-r-0"
          style={{ width: `${total > 0 ? (s.bytes / total) * 100 : 0}%`, background: s.color, opacity: s.opacity ?? 1 }}
        />
      ))}
    </div>
  );
}

function Legend({ slices, total, T }: { slices: Slice[]; total: number; T: Tr }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-label text-muted-foreground">
      {slices.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <i className="size-2 shrink-0 rounded-full" style={{ background: s.color, opacity: s.opacity ?? 1 }} />
          <span className="text-foreground">{s.label ?? partLabel(s.key, T)}</span>
          <span className="tabular-nums">{fmtBytes(s.bytes)}</span>
          <span className="tabular-nums">· {pct(s.bytes, total)}</span>
        </span>
      ))}
    </div>
  );
}

function reveal(path: string) {
  api.revealPath(path).catch((e) => toastError(e));
}

/** one folder: its name, where it is, its size, its parts */
function AreaRow({ area, title, color, T }: { area: DiskArea; title: string; color: string; T: Tr }) {
  // an account's parts in shades of its provider; the installed CLIs each in its own
  const parts: Slice[] = area.parts.map((p, i) =>
    area.kind === "cli"
      ? { key: p.key, bytes: p.bytes, color: STORAGE_COLORS[p.key as keyof typeof STORAGE_COLORS] ?? STORAGE_COLORS.cli }
      : { key: p.key, bytes: p.bytes, color, opacity: [1, 0.6, 0.38, 0.22][Math.min(i, 3)] }
  );
  return (
    <div className="grid gap-2 px-3.5 py-3" data-storage-area={area.kind}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-body font-medium">
            <span className="truncate">{title}</span>
            {area.shared && (
              <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-caption font-normal text-muted-foreground" title={T("storage.sharedTip")}>
                {T("storage.shared")}
              </span>
            )}
          </div>
          <div className="truncate text-label text-muted-foreground" title={area.path}>
            {area.path}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-body font-medium tabular-nums">{fmtBytes(area.bytes)}</span>
          <button
            type="button"
            onClick={() => reveal(area.path)}
            className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={T("storage.reveal")}
            title={T("storage.reveal")}
          >
            <FolderOpen className="size-4" />
          </button>
        </div>
      </div>
      {area.bytes > 0 && (
        <>
          <StackBar slices={parts} total={area.bytes} />
          <Legend slices={parts} total={area.bytes} T={T} />
        </>
      )}
    </div>
  );
}

export default function StoragePage({
  profiles,
  lang,
  onOpenSession,
}: {
  profiles: Profile[];
  lang?: string;
  onOpenSession: (id: string) => void;
}) {
  const T: Tr = (k, v) => t(lang, k, v);
  const [usage, setUsage] = useState<DiskUsage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scan = useCallback(() => {
    setBusy(true);
    setError(null);
    api
      .diskUsage()
      .then(setUsage)
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }, []);
  useEffect(scan, [scan]);

  const slices = useMemo(() => (usage ? storageSlices(usage, (k) => T(k)) : []), [usage, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const byProvider = useMemo(() => {
    const m = new Map<Provider, DiskArea[]>();
    for (const a of usage?.areas ?? []) if (a.kind === "account" && a.provider) m.set(a.provider, [...(m.get(a.provider) ?? []), a]);
    return [...m.entries()].sort((x, y) => sum(y[1]) - sum(x[1]));
  }, [usage]);
  const colorOf = (key: string) => STORAGE_COLORS[key as keyof typeof STORAGE_COLORS] ?? STORAGE_COLORS.app;
  const names = (a: DiskArea) =>
    a.ids
      .map((id) => profiles.find((p) => p.id === id))
      .filter((p): p is Profile => !!p)
      .map((p) => accountName(p))
      .join(", ") || T("storage.unknownAccount");
  const app = usage?.areas.find((a) => a.kind === "app");
  const cli = usage?.areas.find((a) => a.kind === "cli");

  return (
    <div data-testid="storage-page">
      <GroupTitle>{T("storage.title")}</GroupTitle>
      <p className="-mt-1.5 mb-3 text-label leading-snug text-muted-foreground">{T("storage.lead")}</p>
      <Card>
        <div className="grid gap-3 px-3.5 py-3.5">
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="text-caption text-muted-foreground">{T("storage.total")}</div>
              <div className="text-display font-semibold leading-tight tracking-tight tabular-nums" data-testid="storage-total">
                {usage ? fmtBytes(usage.total) : "—"}
              </div>
            </div>
            <button
              type="button"
              onClick={scan}
              disabled={busy}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2.5 text-label text-foreground hover:bg-accent disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
              {busy ? T("storage.scanning") : T("storage.rescan")}
            </button>
          </div>
          {error && <div className="text-label text-destructive">{T("storage.failed", { error })}</div>}
          {!usage && !error && <div className="h-3 animate-pulse rounded-full bg-muted" />}
          {usage && (
            <>
              <StackBar slices={slices} total={usage.total} tall />
              <Legend slices={slices} total={usage.total} T={T} />
            </>
          )}
        </div>
      </Card>

      {byProvider.length > 0 && (
        <>
          <GroupTitle>{T("storage.providers")}</GroupTitle>
          <div className="grid gap-3">
            {byProvider.map(([prov, areas]) => (
              <Card key={prov}>
                <div className="flex items-center gap-2 px-3.5 py-2.5">
                  <ProviderLogo provider={prov} className="size-4 shrink-0" />
                  <span className="text-body font-semibold">{providerName(prov)}</span>
                  <span className="ml-auto text-body font-medium tabular-nums">{fmtBytes(sum(areas))}</span>
                </div>
                {areas.map((a) => (
                  <AreaRow key={a.path} area={a} title={names(a)} color={colorOf(prov)} T={T} />
                ))}
              </Card>
            ))}
          </div>
        </>
      )}

      {(app || cli) && (
        <>
          <GroupTitle>Renviel</GroupTitle>
          <Card>
            {app && <AreaRow area={app} title={T("storage.app")} color={colorOf("app")} T={T} />}
            {cli && <AreaRow area={cli} title={T("storage.cli")} color={colorOf("cli")} T={T} />}
          </Card>
        </>
      )}

      {usage && usage.sessions.length > 0 && (
        <>
          <GroupTitle>{T("storage.sessions")}</GroupTitle>
          <p className="-mt-1.5 mb-3 text-label leading-snug text-muted-foreground">{T("storage.sessionsLead")}</p>
          <Card>
            {usage.sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onOpenSession(s.id)}
                className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-2.5 text-left hover:bg-accent/50"
              >
                {s.provider ? <ProviderLogo provider={s.provider} className="size-4" /> : <span className="size-4" />}
                <span className="min-w-0">
                  <span className="block truncate text-body">{s.title || T("storage.untitled")}</span>
                  <StackBar slices={[{ key: "s", bytes: s.bytes, color: colorOf(s.provider ?? "app") }]} total={usage.sessions[0].bytes} />
                </span>
                <span className="text-body tabular-nums">{fmtBytes(s.bytes)}</span>
              </button>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}

const sum = (areas: DiskArea[]) => areas.reduce((n, a) => n + a.bytes, 0);
