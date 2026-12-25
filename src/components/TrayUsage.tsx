// Menu-bar usage popover — rendered instead of <App/> in the "tray" window
// (main.rs `toggle_tray_popover`). On macOS the window is transparent over
// the system popover material (rounded, vibrant), so this view paints no
// opaque background of its own there.
//
// Provider filter = a pop-up button in the header. "All providers": token
// totals for 5 hours / today / week / month + provider share where CLI
// history exists, then each account's tightest limit, closest first. One
// provider: its accounts in full (all limit windows, plan, credits, the
// four token periods + a 30-day chart). Data, language and theme are
// re-read whenever the popover opens (`tray-opened`).
import { percent } from "@/lib/locale-number";
import { accountDetail, accountLine, accountName, uniqueAccountName } from "@/lib/account-name";
import { stepLabel } from "@/lib/tool-label";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Check, ChevronRight, ChevronsUpDown, ExternalLink, Globe, Layers, Power, RefreshCw } from "lucide-react";
import { websiteUrl } from "../lib/links";
import { api, Profile, Provider, Quota, RunningTurn, UsageDay, UsagePeriods, UsageStats } from "../api";
import { providerName } from "../providers";
import { LangContext, setCurrentLanguage, useT } from "../i18n";
import { cn } from "@/lib/utils";
import { Theme, ThemeProvider } from "@/lib/theme";
import { ProviderLogo } from "./ProviderLogo";
import {
  barColor,
  fmtTokens,
  provColor,
  quotaSourceNote,
  resetIn,
  windowExpired,
  windowLabel,
  windowLeft,
} from "./usage-ui";
import appIcon from "../assets/app-icon.png";
import { MyAvatarMark } from "./MyAvatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const IS_MAC = /Mac/i.test(navigator.userAgent);

type Acct = {
  profile: Profile;
  stats: UsageStats | null;
  /** 5h / day / week / month + 30-day series — null while loading */
  periods: UsagePeriods | null;
};

const PERIODS = ["h5", "day", "week", "month"] as const;
type Period = (typeof PERIODS)[number];
const PERIOD_LABEL: Record<Period, "tray.p.h5" | "tray.p.day" | "tray.p.week" | "tray.p.month"> = {
  h5: "tray.p.h5",
  day: "tray.p.day",
  week: "tray.p.week",
  month: "tray.p.month",
};
const hasHistory = (a: Acct) => !!a.periods && a.periods.month > 0;

const windowsOf = (a: Acct): Quota[] =>
  [...(a.stats?.quota ?? a.profile.quota ?? [])].sort((x, y) => x.window_minutes - y.window_minutes);
// a window that reset since the snapshot counts as full, so an account
// that is actually free again never ranks as the tightest
const leftOf = (w: Quota) => windowLeft(w);
/** the window with the least room left — what decides whether you can work */
const tightest = (a: Acct): Quota | null =>
  windowsOf(a).reduce<Quota | null>((m, w) => (!m || leftOf(w) < leftOf(m) ? w : m), null);

function Bar({ left, muted, className }: { left: number; muted?: boolean; className?: string }) {
  return (
    <div className={cn("h-[5px] overflow-hidden rounded-full bg-foreground/10", className)}>
      <div
        className={cn("h-full rounded-full", muted && "opacity-40")}
        style={{ width: `${left}%`, backgroundColor: barColor(left) }}
      />
    </div>
  );
}

/** "42% left" — or "Reset" once the window's reset time has passed
 *  (the stored % no longer applies) */
function LeftLabel({ w }: { w: Quota }) {
  const t = useT();
  return (
    <span className="font-medium" title={windowExpired(w) ? t("usage.resetSince") : undefined}>
      {windowExpired(w) ? t("usage.reset") : t("tray.left", { n: Math.round(leftOf(w)) })}
    </span>
  );
}

function WindowRow({ w }: { w: Quota }) {
  const t = useT();
  const reset = resetIn(w.resets_at, t);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-label">
        <span className="text-foreground/70">{windowLabel(w, t)}</span>
        <span className="tabular-nums">
          <LeftLabel w={w} />
          {reset && <span className="text-foreground/50"> · {reset}</span>}
        </span>
      </div>
      <Bar left={leftOf(w)} muted={windowExpired(w)} className="mt-1" />
    </div>
  );
}

/** grouped inset section, macOS style */
function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section>
      {title && (
        <div className="px-1 pb-1 text-caption font-semibold text-foreground/50">{title}</div>
      )}
      <div className="overflow-hidden rounded-lg bg-foreground/[0.06] ring-1 ring-foreground/[0.06]">{children}</div>
    </section>
  );
}

function Overview({ accts }: { accts: Acct[] }) {
  const t = useT();
  const [period, setPeriod] = useState<Period>("day");
  // CLI token history (codex + claude); other providers have none
  const withHistory = accts.filter(hasHistory);
  const total = (p: Period) => withHistory.reduce((s, a) => s + (a.periods?.[p] ?? 0), 0);
  const byProvider = new Map<Provider, number>();
  for (const a of withHistory) {
    byProvider.set(a.profile.provider, (byProvider.get(a.profile.provider) ?? 0) + (a.periods?.[period] ?? 0));
  }
  const sel = total(period);
  const shares = [...byProvider.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const loading = accts.some((a) => a.periods === null) && !withHistory.length;

  const all = accts.map((a) => a.profile);
  const ranked = [...accts].sort((a, b) => {
    const ta = tightest(a);
    const tb = tightest(b);
    return (ta ? leftOf(ta) : 101) - (tb ? leftOf(tb) : 101);
  });

  return (
    <div className="space-y-3">
      <Section title={t("tray.tokens")}>
        {/* 5h · day · week · month — pick one to split it by provider */}
        <div role="radiogroup" aria-label={t("tray.tokens")} className="grid grid-cols-4 gap-1 p-1">
          {PERIODS.map((p) => (
            <button
              key={p}
              role="radio"
              aria-checked={period === p}
              onClick={() => setPeriod(p)}
              className={cn(
                "rounded-sm py-2 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                period === p ? "bg-foreground/10" : "hover:bg-foreground/[0.05]"
              )}
            >
              <div className="text-body font-semibold tabular-nums">{loading ? "…" : fmtTokens(total(p))}</div>
              <div className={cn("text-caption", period === p ? "text-foreground/80" : "text-foreground/50")}>
                {t(PERIOD_LABEL[p])}
              </div>
            </button>
          ))}
        </div>
        {!loading && (
          <div className="border-t border-foreground/10 px-3 py-2.5">
            {sel > 0 ? (
              <>
                <div className="flex h-[6px] overflow-hidden rounded-full bg-foreground/10">
                  {shares.map(([p, v]) => (
                    <div key={p} style={{ width: `${(v / sel) * 100}%`, background: provColor(p) }} />
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-caption">
                  {shares.map(([p, v]) => (
                    <span key={p} className="flex items-center gap-1.5">
                      <span className="size-2 rounded-full" style={{ background: provColor(p) }} aria-hidden />
                      {providerName(p)}
                      <span className="tabular-nums text-foreground/55">
                        {fmtTokens(v)} · {percent(Math.round((v / sel) * 100))}
                      </span>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <p className="text-caption text-foreground/50">{t("tray.noTokens", { period: t(PERIOD_LABEL[period]).toLowerCase() })}</p>
            )}
          </div>
        )}
      </Section>

      <Section title={t("tray.limits")}>
        <div className="divide-y divide-foreground/10">
          {ranked.map((a) => {
            const w = tightest(a);
            const reset = w ? resetIn(w.resets_at, t) : null;
            // a stored snapshot (failed codex live read / last turn) says so,
            // as in the provider tab — it must not read as current
            const sourceNote = w && a.stats ? quotaSourceNote(a.stats, a.profile.provider, t) : null;
            return (
              <div key={a.profile.id} className="px-3 py-2">
                <div className="flex items-center gap-2 text-label">
                  <ProviderLogo provider={a.profile.provider} className="size-3.5 shrink-0" />
                  <span className="truncate font-medium" title={accountLine(a.profile, all)}>{uniqueAccountName(a.profile, all)}</span>
                  <span className="ml-auto shrink-0 tabular-nums">
                    {w ? (
                      <>
                        <LeftLabel w={w} />
                        <span className="text-foreground/50">
                          {" "}
                          · {windowLabel(w, t)}
                          {reset ? ` · ${reset}` : ""}
                        </span>
                      </>
                    ) : (
                      <span className="text-foreground/45">{a.stats ? t("tray.noLimitsShort") : "…"}</span>
                    )}
                  </span>
                </div>
                {w && <Bar left={leftOf(w)} muted={windowExpired(w)} className="mt-1.5" />}
                {sourceNote && (
                  <p className="mt-1 truncate text-caption text-foreground/50" title={sourceNote}>
                    {sourceNote}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}

function Spark({ daily, provider }: { daily: UsageDay[]; provider: Provider }) {
  const max = Math.max(1, ...daily.map((d) => d.tokens));
  return (
    <div className="flex h-8 items-end gap-[2px]" aria-hidden>
      {daily.map((d) => (
        <div
          key={d.date}
          title={`${d.date}: ${fmtTokens(d.tokens)}`}
          className="flex-1 rounded-[1.5px]"
          style={{
            height: `${Math.max(d.tokens ? 8 : 3, (d.tokens / max) * 100)}%`,
            background: d.tokens ? provColor(provider, 0.85) : "color-mix(in oklab, currentColor 12%, transparent)",
          }}
        />
      ))}
    </div>
  );
}

function ProviderTab({ accts }: { accts: Acct[] }) {
  const t = useT();
  return (
    <div className="space-y-3">
      {accts.map((a, _i, list) => {
        const windows = windowsOf(a);
        const plan = a.stats?.plan_type ?? a.profile.plan_type;
        const history = hasHistory(a);
        const sourceNote = a.stats ? quotaSourceNote(a.stats, a.profile.provider, t) : null;
        return (
          <Section key={a.profile.id}>
            <div className="flex items-center gap-2 px-3 pt-2.5">
              <span className="truncate text-body font-semibold">{accountName(a.profile)}</span>
              {plan && (
                <span lang="en" className="shrink-0 rounded-sm bg-foreground/10 px-1 text-caption font-semibold uppercase text-foreground/60">
                  {plan}
                </span>
              )}
              <span className="ml-auto truncate text-caption text-foreground/50">{accountDetail(a.profile, list.map((x) => x.profile))}</span>
            </div>
            <div className="space-y-2.5 px-3 py-2.5">
              {windows.length ? (
                <>
                  {windows.map((w) => (
                    <WindowRow key={w.window_minutes} w={w} />
                  ))}
                  {sourceNote && <p className="text-caption text-foreground/50">{sourceNote}</p>}
                </>
              ) : (
                <p className="text-label text-foreground/50">{a.stats ? t("tray.noLimits") : "…"}</p>
              )}
            </div>
            {history && a.periods && (
              <div className="space-y-2 border-t border-foreground/10 px-3 py-2.5">
                <div className="grid grid-cols-4 text-center">
                  {PERIODS.map((p) => (
                    <div key={p}>
                      <div className="text-body font-semibold tabular-nums">{fmtTokens(a.periods![p])}</div>
                      <div className="text-caption text-foreground/50">{t(PERIOD_LABEL[p])}</div>
                    </div>
                  ))}
                </div>
                <Spark daily={a.periods.daily} provider={a.profile.provider} />
              </div>
            )}
            {a.stats?.credits_balance && (
              <div className="border-t border-foreground/10 px-3 py-2 text-label text-foreground/60">
                {t("usage.creditsValue", { n: a.stats.credits_balance })}
              </div>
            )}
          </Section>
        );
      })}
    </div>
  );
}

function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** turns in flight — title, account, the step it's on and a live timer;
 *  clicking one opens that session in the main window */
function RunningNow({ turns }: { turns: RunningTurn[] }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(h);
  }, []);
  return (
    <Section title={t("tray.running", { n: turns.length })}>
      <div className="divide-y divide-foreground/10">
        {turns.map((r) => (
          <button
            key={r.session_id}
            type="button"
            onClick={() => void api.showMainWindow(r.session_id)}
            className="group flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-foreground/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="relative flex size-2 shrink-0" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60" />
              <span className="relative inline-flex size-2 rounded-full bg-ok" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate text-label font-medium">{r.title}</span>
                <span className="ml-auto shrink-0 font-mono text-caption tabular-nums text-foreground/55">
                  {fmtElapsed(now - r.started)}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-caption text-foreground/55">
                <ProviderLogo provider={r.provider} className="size-3 shrink-0" />
                <span className="shrink-0">{r.label}</span>
                {r.workdir && <span className="shrink-0">· {r.workdir}</span>}
              </div>
              <div className="mt-0.5 truncate text-caption text-foreground/70">
                {r.step ? stepLabel(r.step, t) : t("tray.thinking")}
              </div>
            </div>
            <ChevronRight className="size-3.5 shrink-0 text-foreground opacity-30 group-hover:opacity-60" aria-hidden />
          </button>
        ))}
      </div>
    </Section>
  );
}

function Popover() {
  const t = useT();
  const [accts, setAccts] = useState<Acct[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"all" | Provider>("all");
  const [running, setRunning] = useState<RunningTurn[]>([]);
  const loadRunning = useCallback(() => {
    api.runningTurns().then(setRunning).catch(() => {});
  }, []);

  const loadOnce = useCallback(async () => {
    try {
      const profiles = (await api.listProfiles()).filter((p) => p.account_hint);
      setAccts((prev) =>
        profiles.map((p) => ({
          ...(prev?.find((a) => a.profile.id === p.id) ?? { stats: null, periods: null }),
          profile: p,
        }))
      );
      const patch = (id: string, change: Partial<Acct>) =>
        setAccts((prev) => prev?.map((a) => (a.profile.id === id ? { ...a, ...change } : a)) ?? prev);
      const empty: UsagePeriods = { h5: 0, day: 0, week: 0, month: 0, daily: [] };
      // per account: limits first (fast), token history after (file scans).
      // Each lands on its own — one slow account doesn't hold back the rest
      await Promise.all(
        profiles.map(async (p) => {
          patch(p.id, { stats: await api.profileUsage(p.id).catch(() => null) });
          patch(p.id, { periods: await api.profileUsagePeriods(p.id).catch(() => empty) });
        })
      );
    } catch {
      setAccts([]);
    }
  }, []);

  // one load at a time: every open fires one, and each spawns a codex
  // app-server per account and rescans the session files (15 s and more).
  // A reopen / Refresh meanwhile isn't dropped — the in-flight load read
  // the profiles and quotas before it (a turn may have finished, an account
  // been added since), so it queues ONE fresh pass that runs right after.
  const loadingRef = useRef(false);
  const pendingRef = useRef(false);
  const load = useCallback(async () => {
    if (loadingRef.current) {
      pendingRef.current = true;
      return;
    }
    loadingRef.current = true;
    setBusy(true);
    try {
      do {
        pendingRef.current = false;
        await loadOnce();
      } while (pendingRef.current);
    } finally {
      loadingRef.current = false;
      setBusy(false);
    }
  }, [loadOnce]);

  // the running list moves fast — poll it on its own, cheaply, while the
  // popover is on screen
  useEffect(() => {
    loadRunning();
    const h = setInterval(() => {
      if (document.visibilityState === "visible") loadRunning();
    }, 2000);
    return () => clearInterval(h);
  }, [loadRunning]);

  useEffect(() => {
    void load();
    const un = listen("tray-opened", () => {
      void load();
      loadRunning();
    });
    return () => {
      void un.then((f) => f());
    };
  }, [load, loadRunning]);

  const providers = useMemo(() => {
    const seen: Provider[] = [];
    for (const a of accts ?? []) if (!seen.includes(a.profile.provider)) seen.push(a.profile.provider);
    return seen;
  }, [accts]);
  useEffect(() => {
    if (tab !== "all" && !providers.includes(tab)) setTab("all");
  }, [providers, tab]);

  return (
    <div
      className={cn(
        "flex h-screen select-none flex-col text-foreground",
        // macOS: no system shadow on the transparent window — a rounded
        // hairline like NSPopover's edge instead of AppKit's square one
        IS_MAC ? "rounded-xl bg-background/35 ring-1 ring-inset ring-foreground/15" : "bg-background"
      )}
    >
      <header className="flex items-center gap-2 px-3.5 pb-2.5 pt-3">
        <img src={appIcon} alt="" className="size-5 rounded-[22%]" />
        <span className="text-body font-semibold">Renviel</span>
        <span className="flex-1" />
        {/* provider filter — a macOS-style pop-up button, not a tab strip */}
        {providers.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t("tray.filter")}
                className="flex h-6 max-w-40 items-center gap-1.5 rounded-sm bg-foreground/[0.08] pl-2 pr-1.5 text-label font-medium shadow-sm ring-1 ring-foreground/10 hover:bg-foreground/[0.12] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-foreground/[0.14]"
              >
                {tab === "all" ? (
                  <Layers className="size-3.5 shrink-0 text-foreground opacity-60" />
                ) : (
                  <ProviderLogo provider={tab} className="size-3.5 shrink-0" />
                )}
                <span className="truncate">{tab === "all" ? t("tray.allProviders") : providerName(tab)}</span>
                <ChevronsUpDown className="size-3 shrink-0 text-foreground opacity-50" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={4} className="w-max max-w-52">
              <DropdownMenuItem onSelect={() => setTab("all")} className="gap-2 text-body">
                <Layers className="size-3.5 text-foreground opacity-60" />
                <span className="flex-1">{t("tray.allProviders")}</span>
                <span className="text-caption tabular-nums text-muted-foreground">{accts?.length ?? 0}</span>
                <Check className={cn("size-3.5", tab === "all" ? "opacity-100" : "opacity-0")} />
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {providers.map((id) => (
                <DropdownMenuItem key={id} onSelect={() => setTab(id)} className="gap-2 text-body">
                  <ProviderLogo provider={id} className="size-3.5" />
                  <span className="flex-1">{providerName(id)}</span>
                  <span className="text-caption tabular-nums text-muted-foreground">
                    {accts?.filter((a) => a.profile.provider === id).length ?? 0}
                  </span>
                  <Check className={cn("size-3.5", tab === id ? "opacity-100" : "opacity-0")} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button
          type="button"
          onClick={() => void load()}
          aria-label={t("tray.refresh")}
          title={t("tray.refresh")}
          className="group rounded-md p-1 text-foreground hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RefreshCw className={cn("size-3.5 opacity-60 group-hover:opacity-100", busy && "animate-spin")} />
        </button>
      </header>
      {/* the person's avatar and what the sessions are doing (lib/my-avatar.ts) */}
      <MyAvatarMark size={22} withLine className="px-3.5 pb-2.5" />

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-3">
        {accts === null ? (
          <div className="space-y-2 pt-1">
            {[0, 1].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-lg bg-foreground/[0.06]" />
            ))}
          </div>
        ) : accts.length === 0 ? (
          <p className="px-2 py-10 text-center text-label text-foreground/55">{t("tray.empty")}</p>
        ) : (
          <div className="space-y-3">
            {(() => {
              const shown = running.filter((r) => tab === "all" || r.provider === tab);
              return shown.length > 0 ? <RunningNow turns={shown} /> : null;
            })()}
            {tab === "all" ? (
              <Overview accts={accts} />
            ) : (
              <ProviderTab accts={accts.filter((a) => a.profile.provider === tab)} />
            )}
          </div>
        )}
      </div>

      <footer className="flex items-center gap-1 border-t border-foreground/10 px-2 py-1.5">
        <button
          type="button"
          onClick={() => void api.showMainWindow()}
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-label hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ExternalLink className="size-3.5 opacity-60" /> {t("tray.open")}
        </button>
        <button
          type="button"
          onClick={() => void api.openUrl(websiteUrl()).catch(() => {})}
          title="renviel.com"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-label hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Globe className="size-3.5 opacity-60" /> {t("tray.website")}
        </button>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => void api.quitApp()}
          className="group flex items-center gap-1.5 rounded-md px-2 py-1 text-label text-foreground/60 hover:bg-foreground/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Power className="size-3.5 text-foreground opacity-60 group-hover:opacity-100" /> {t("tray.quit")}
        </button>
      </footer>
    </div>
  );
}

/** the theme the main window uses: its localStorage override (shared —
 *  same origin), else settings (App: `themeOverride ?? settings.theme`) */
function storedTheme(): Theme | null {
  try {
    const v = localStorage.getItem("renviel-theme");
    return v === "dark" || v === "light" || v === "system" ? v : null;
  } catch {
    return null;
  }
}

/** Language and theme come from settings (the popover has no App around
 *  it). The window is built once and only hidden between openings, so both
 *  are re-read every time it opens — a change made in the main window
 *  meanwhile would otherwise stick to the first load until a restart. */
export default function TrayUsage() {
  const [lang, setLang] = useState<string | null>("system");
  const [theme, setTheme] = useState<Theme>(() => storedTheme() ?? "dark");
  useEffect(() => {
    // let the macOS popover material show through
    if (IS_MAC) document.documentElement.classList.add("tray-window");
    const sync = () => {
      api
        .getSettings()
        .then((s) => {
          setLang(s.language ?? "system");
          // <html lang> too
          setCurrentLanguage(s.language ?? "system");
          setTheme(storedTheme() ?? s.theme ?? "dark");
        })
        .catch(() => {});
    };
    sync();
    const un = listen("tray-opened", sync);
    // the main window writes the override on every theme change
    const onStorage = (e: StorageEvent) => {
      if (e.key === "renviel-theme") setTheme((cur) => storedTheme() ?? cur);
    };
    window.addEventListener("storage", onStorage);
    return () => {
      void un.then((f) => f());
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  // the window's glass follows the theme shown, not the system's (a light
  // popover over dark vibrancy read as a grey veil): report every change of
  // <html class="dark">, which ThemeProvider sets (also live under "system")
  useEffect(() => {
    const el = document.documentElement;
    const tell = () => void api.trayAppearance(el.classList.contains("dark")).catch(() => {});
    tell();
    const mo = new MutationObserver(tell);
    mo.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  // ThemeProvider also follows the OS appearance live under "system"
  return (
    <ThemeProvider theme={theme} onChange={setTheme}>
      <LangContext.Provider value={lang}>
        <Popover />
      </LangContext.Provider>
    </ThemeProvider>
  );
}
