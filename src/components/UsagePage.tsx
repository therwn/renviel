import { accountDetail, accountName } from "@/lib/account-name";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, RefreshCw, Workflow as WorkflowIcon } from "lucide-react";
import { api, Profile, Provider, Quota, Session, SessionSummary, UsageStats } from "../api";
import type { Automation, AutomationRun } from "@/lib/automations";
import type { Workflow } from "@/lib/workflows";
import { dayState, fmtCap, mergeUsage, taskUsageFromRuns, usageBy, USAGE_WINDOWS, type Ledger, type UsageKind, type UsageLine } from "@/lib/budgets";
import { liveTotal, readLedger, readPrefs, setDailyCap, useBudgetsVersion } from "@/lib/budget-store";
import { CapField } from "./BudgetUi";
import { providerName } from "../providers";
import { t, I18nKey, resolveLang } from "../i18n";
import { sessionTitle } from "@/lib/session-title";
import { cn } from "@/lib/utils";
import { fmtCost, PRICES_CHECKED } from "@/lib/pricing";
import { accountAttribution, accountKey, accountSlices, dayStart, fmtTok, topSessions, usageInWindow } from "@/lib/usage-stats";
import { ProviderLogo } from "./Sidebar";
import { ProviderMultiSelect } from "./ProviderMultiSelect";
import { Segmented } from "./Segmented";
import { HeatMetric, UsageHeatmap } from "./UsageHeatmap";
import { barColor, quotaSourceNote, resetIn, windowExpired, windowLabel, windowLeft } from "./usage-ui";

// Settings → Usage, three things top to bottom (the sidebar's usage icon and
// the account rows open this page):
//   1. the year at a glance  — one square a day (UsageHeatmap)
//   2. providers             — each signed-in account's limit windows,
//                              closest to running out first, and what it ran
//                              in the same 12 months
//   3. biggest sessions      — the five that used the most tokens
// Activity is what ran in Renviel sessions on this Mac (lib/usage-stats.ts);
// limits come from each provider itself.

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** how far back the page reaches (the heatmap's 53 weeks) */
const YEAR_DAYS = 53 * 7;

const sessionModel = (s: Session, T: Tr) =>
  (s.last_model?.trim() ? s.last_model : null) ?? s.model ?? T("settings.common.cliDefault");
const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

// ── shared bits ─────────────────────────────────────────────────────────────

function SectionTitle({ children, hint, aside }: { children: React.ReactNode; hint?: string; aside?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex min-h-6 items-center justify-between gap-3">
      <h3 className="whitespace-nowrap text-label font-medium text-muted-foreground">
        {children}
        {hint && (
          <span className="ml-2 hidden font-normal @md/usage:inline">· {hint}</span>
        )}
      </h3>
      {aside}
    </div>
  );
}

type Sort = "limit" | "usage" | "name";

// ── 1. limits ───────────────────────────────────────────────────────────────

/** live reads of the limits, kept between visits so the page opens filled */
const LIMIT_CACHE = new Map<string, UsageStats>();

const windowsOf = (stats: UsageStats | null | undefined, p: Profile): Quota[] =>
  [...(stats?.quota ?? p.quota ?? [])].sort((a, b) => a.window_minutes - b.window_minutes);
/** the window with the least room left — what decides whether you can work */
const tightest = (ws: Quota[]): Quota | null =>
  ws.reduce<Quota | null>((m, w) => (!m || windowLeft(w) < windowLeft(m) ? w : m), null);

function LimitBar({ w, T }: { w: Quota; T: Tr }) {
  const expired = windowExpired(w);
  const left = windowLeft(w);
  const reset = resetIn(w.resets_at, T);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-label">
        <span className="text-muted-foreground">{windowLabel(w, T)}</span>
        <span className="tabular-nums">
          <span
            className="font-medium"
            style={!expired && left <= 50 ? { color: barColor(left) } : undefined}
            title={expired ? T("usage.resetSince") : undefined}
          >
            {expired ? T("usage.reset") : T("tray.left", { n: Math.round(left) })}
          </span>
          {reset && <span className="text-muted-foreground"> · {reset}</span>}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <div
          className={cn("h-full rounded-full transition-[width] duration-500", expired && "opacity-40")}
          style={{ width: `${left}%`, background: barColor(left) }}
        />
      </div>
    </div>
  );
}

function AccountLimits({
  profile,
  stats,
  loading,
  wide,
  used,
  among,
  T,
}: {
  profile: Profile;
  /** the other accounts shown, to tell twins apart (lib/account-name.ts) */
  among: readonly Profile[];
  stats: UsageStats | null | undefined;
  loading: boolean;
  /** the last of an odd number of cards takes the whole row */
  wide: boolean;
  /** what it ran in the last 12 months, already worded; `priced`: it holds a cost */
  used: { text: string; priced: boolean } | null;
  T: Tr;
}) {
  const windows = windowsOf(stats, profile);
  const plan = stats?.plan_type ?? profile.plan_type;
  const note = stats && windows.length ? quotaSourceNote(stats, profile.provider, T) : null;
  return (
    <div className={cn("rounded-xl border border-border bg-secondary/30 p-3", wide && "@lg/usage:col-span-2")}>
      <div className="flex items-center gap-2">
        <ProviderLogo provider={profile.provider} className="size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-medium leading-tight">{accountName(profile)}</div>
          {accountDetail(profile, among) && (
            <div className="mt-0.5 truncate text-caption leading-tight text-muted-foreground">{accountDetail(profile, among)}</div>
          )}
        </div>
        {plan && (
          <span lang="en" className="shrink-0 rounded-sm bg-foreground/10 px-1.5 py-px text-caption font-semibold uppercase tracking-wide text-muted-foreground">
            {plan}
          </span>
        )}
      </div>
      {used && (
        <p
          className="mt-2 truncate text-caption tabular-nums text-muted-foreground"
          // a summed cost mixes the CLIs' own numbers with estimates: say how it is made
          title={used.priced ? `${used.text}\n\n${T("ws.cost.tipMixed", { date: PRICES_CHECKED })}` : used.text}
        >
          {used.text}
        </p>
      )}
      <div className="mt-3 space-y-2.5">
        {windows.length > 0 ? (
          windows.map((w) => <LimitBar key={w.window_minutes} w={w} T={T} />)
        ) : loading ? (
          <div className="space-y-2" aria-hidden>
            <div className="h-3 w-2/3 animate-pulse rounded bg-foreground/10" />
            <div className="h-1.5 animate-pulse rounded-full bg-foreground/10" />
          </div>
        ) : (
          // a failed read isn't "nothing yet", and not every provider reports
          // limits at all — never promise that they will show up
          <p className="text-caption leading-snug text-muted-foreground">
            {stats === null ? T("settings.usage.limitsFailed") : T("settings.usage.noLimitData")}
          </p>
        )}
      </div>
      {note && <p className="mt-2 text-caption leading-snug text-muted-foreground">{note}</p>}
      {stats?.credits_balance && Number(stats.credits_balance) !== 0 ? (
        <p className="mt-2 border-t border-border/60 pt-2 text-caption text-muted-foreground">
          {T("usage.creditsValue", { n: stats.credits_balance })}
        </p>
      ) : null}
    </div>
  );
}

function Limits({
  accounts,
  locale,
  usedOf,
  tokensOf,
  T,
}: {
  accounts: Profile[];
  locale: string;
  usedOf: (p: Profile) => { text: string; priced: boolean } | null;
  /** tokens the account ran in the page's span (the "usage" order) */
  tokensOf: (p: Profile) => number;
  T: Tr;
}) {
  const [picked, setPicked] = useState<Provider[]>([]);
  const [sort, setSort] = useState<Sort>("limit");
  const [stats, setStats] = useState<Record<string, UsageStats | null | undefined>>(() =>
    Object.fromEntries(accounts.map((p) => [p.id, LIMIT_CACHE.get(p.id)])),
  );
  const [busy, setBusy] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const seq = useRef(0);
  const latest = useRef(accounts);
  latest.current = accounts;
  // reload when the set of accounts changes — not on every profile refresh,
  // each read of a Codex account starts its app-server
  const ids = accounts.map((p) => p.id).join(",");

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setBusy(true);
    await Promise.all(
      latest.current.map(async (p) => {
        const s = await api.profileUsage(p.id).catch(() => null);
        if (mine !== seq.current) return;
        if (s) LIMIT_CACHE.set(p.id, s);
        // a failed read keeps what was known
        setStats((prev) => ({ ...prev, [p.id]: s ?? prev[p.id] ?? null }));
      }),
    );
    if (mine === seq.current) {
      setBusy(false);
      setUpdated(Date.now());
    }
  }, []);
  useEffect(() => {
    void load();
    return () => {
      seq.current++;
    };
  }, [ids, load]);

  // the providers that have an account, in the order they first appear
  const providers = useMemo(() => [...new Set(accounts.map((p) => p.provider))], [accounts]);
  useEffect(() => {
    // an account removed meanwhile can't stay ticked
    if (picked.some((p) => !providers.includes(p))) setPicked(picked.filter((p) => providers.includes(p)));
  }, [picked, providers]);

  // the filter only narrows what is shown: every account is still read, so
  // switching it back and forth doesn't start a Codex app-server each time
  const ranked = useMemo(() => {
    const left = (p: Profile) => {
      const w = tightest(windowsOf(stats[p.id], p));
      return w ? windowLeft(w) : 101;
    };
    const byName = (a: Profile, b: Profile) =>
      providerName(a.provider).localeCompare(providerName(b.provider), locale) || a.label.localeCompare(b.label, locale);
    const order =
      sort === "limit"
        ? // closest to running out first; accounts without a window last
          (a: Profile, b: Profile) => left(a) - left(b) || byName(a, b)
        : sort === "usage"
          ? (a: Profile, b: Profile) => tokensOf(b) - tokensOf(a) || byName(a, b)
          : byName;
    return accounts.filter((p) => picked.length === 0 || picked.includes(p.provider)).sort(order);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accounts, stats, picked, sort, locale]);

  return (
    <section>
      <SectionTitle
        aside={
          <div className="flex items-center gap-1.5 text-caption text-muted-foreground">
            <span className="hidden whitespace-nowrap tabular-nums @md/usage:inline">
              {busy
                ? T("settings.usage.updating")
                : updated
                  ? T("settings.usage.updated", {
                      time: new Date(updated).toLocaleTimeString(locale, {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    })
                  : ""}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              disabled={busy}
              aria-label={T("settings.usage.refresh")}
              title={T("settings.usage.refresh")}
              className="grid size-6 place-items-center rounded-md hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <RefreshCw className={cn("size-3.5", busy && "animate-spin")} />
            </button>
          </div>
        }
      >
        {T("settings.usage.providers")}
      </SectionTitle>
      {accounts.length > 1 && (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 @md/usage:flex-nowrap">
          {providers.length > 1 ? (
            <ProviderMultiSelect
              value={picked}
              providers={providers}
              accountCount={(p) => accounts.filter((a) => a.provider === p).length}
              onChange={setPicked}
              T={T}
            />
          ) : (
            <span />
          )}
          <Segmented
            label={T("settings.usage.sortAria")}
            value={sort}
            onChange={setSort}
            options={[
              { v: "limit" as Sort, l: T("settings.usage.sortLimit") },
              { v: "usage" as Sort, l: T("settings.usage.sortUsage") },
              { v: "name" as Sort, l: T("settings.usage.sortName") },
            ]}
          />
        </div>
      )}
      {accounts.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-label text-muted-foreground">
          {T("usage.noProfiles")}
        </p>
      ) : (
        <div className="grid gap-2.5 @lg/usage:grid-cols-2">
          {ranked.map((p, i) => (
            <AccountLimits
              key={p.id}
              profile={p}
              stats={stats[p.id]}
              loading={stats[p.id] === undefined}
              wide={ranked.length % 2 === 1 && i === ranked.length - 1}
              used={usedOf(p)}
              among={accounts}
              T={T}
            />
          ))}
        </div>
      )}
    </section>
  );
}

// ── unattended work ─────────────────────────────────────────────────────────

/** The daily token budget for everything Renviel runs unattended, and what
 *  each scheduled task and workflow used over the last 7 or 30 days. A task's
 *  runs are read from what is on disk (Results' rows and their sessions' turn
 *  records, `taskRows`), merged with the runners' per-day tally (which keeps
 *  what Clear took); a workflow's come from the tally (lib/budgets.ts). */
function Unattended({
  automations,
  workflows,
  taskRows,
  locale,
  money,
  T,
}: {
  automations: Automation[];
  workflows: Workflow[];
  taskRows: Ledger;
  locale: string;
  money: (usd: number) => string;
  T: Tr;
}) {
  useBudgetsVersion();
  const [days, setDays] = useState<number>(7);
  const now = Date.now();
  const prefs = readPrefs();
  const tally = readLedger();
  const today = dayState(prefs, tally, liveTotal(), now);
  const ledger = mergeUsage(tally, taskRows);
  const list = (kind: UsageKind, names: Map<string, string>) =>
    usageBy(ledger, kind, days, now).map((l) => ({ ...l, current: names.get(l.id) }));
  const tasks = list("automation", new Map(automations.map((a) => [a.id, a.name])));
  const flows = list("workflow", new Map(workflows.map((w) => [w.id, w.name])));
  const block = (title: string, Icon: typeof CalendarClock, rows: (UsageLine & { current?: string })[], testId: string) => (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-label font-medium text-foreground/80">
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {title}
      </div>
      {rows.length === 0 ? (
        <p className="text-caption text-muted-foreground">{T("bud.usage.none")}</p>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-secondary/30" data-testid={testId}>
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2.5 px-3.5 py-2" data-usage-id={r.id}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-body font-medium">{r.current ?? r.name}</div>
                <div className="truncate text-caption text-muted-foreground">
                  {[T(r.runs === 1 ? "bud.usage.runOne" : "bud.usage.runMany", { n: r.runs }), r.current ? null : T("bud.usage.gone")]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-label font-medium tabular-nums">{fmtTok(r.tokens)}</div>
                {r.cost > 0 && (
                  <div className="text-caption tabular-nums text-muted-foreground" title={T("ws.cost.tipMixed", { date: PRICES_CHECKED })}>
                    ≈ {money(r.cost)}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
  return (
    <section data-testid="usage-unattended">
      <SectionTitle
        hint={T("bud.day.hint")}
        aside={
          <Segmented
            size="sm"
            label={T("bud.usage.window")}
            value={days}
            onChange={setDays}
            options={USAGE_WINDOWS.map((n) => ({ v: n as number, l: T("bud.usage.days", { n: n.toLocaleString(locale) }) }))}
          />
        }
      >
        {T("bud.day.title")}
      </SectionTitle>
      <div className="mb-3 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-xl border border-border bg-secondary/30 p-3 text-label">
        <CapField
          className="min-w-0 flex-1 basis-72"
          label={T("bud.day.cap")}
          hint={T("bud.day.cap.hint")}
          value={prefs.dailyCap}
          onChange={setDailyCap}
          commit="blur"
          testId="usage-daily-cap"
        />
        <span className="pb-0.5 text-caption tabular-nums text-muted-foreground" data-testid="usage-daily-used">
          {today.cap != null
            ? T("bud.day.today", { used: fmtCap(today.used), cap: fmtCap(today.cap) })
            : T("bud.day.todayFree", { used: fmtCap(today.used) })}
        </span>
      </div>
      <div className="grid gap-3 @lg/usage:grid-cols-2">
        {block(T("bud.usage.tasks"), CalendarClock, tasks, "usage-tasks")}
        {block(T("bud.usage.workflows"), WorkflowIcon, flows, "usage-workflows")}
      </div>
      <p className="mt-2 text-caption leading-snug text-muted-foreground">{T("bud.usage.note")}</p>
    </section>
  );
}

// ── the page ────────────────────────────────────────────────────────────────

export default function UsagePage({
  sessions,
  profiles,
  lang,
  onOpenSession,
  automations = [],
  workflows = [],
}: {
  /** the list: says when to read the transcripts again */
  sessions: SessionSummary[];
  profiles: Profile[];
  lang?: string;
  onOpenSession: (id: string) => void;
  /** the saved scheduled tasks and workflows: their names in "Unattended work" */
  automations?: Automation[];
  workflows?: Workflow[];
}) {
  const T: Tr = (k, v) => t(lang, k, v);
  // every turn is summed here, so the transcripts are read while the page is
  // open: the list carries none (main::summary)
  const [full, setFull] = useState<Session[]>([]);
  const changed = `${sessions.length}:${sessions.reduce((m, s) => Math.max(m, s.updated_at), 0)}`;
  useEffect(() => {
    let stale = false;
    api
      .listSessionsFull()
      .then((l) => !stale && setFull(l))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [changed]);
  // Results' rows (on disk): what scheduled tasks' runs used, with their sessions' turns
  const [inbox, setInbox] = useState<AutomationRun[]>([]);
  useEffect(() => {
    let stale = false;
    api
      .automationRuns()
      .then((l) => !stale && setInbox(l))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [changed]);
  const money = (usd: number) => fmtCost(usd, resolveLang(lang));
  // dates follow the UI language, not the OS's
  const locale = resolveLang(lang) === "tr" ? "tr-TR" : "en-US";
  const [heatMetric, setHeatMetric] = useState<HeatMetric>("msgs");
  // one clock per mount — a fresh Date.now() each render defeats useMemo
  const now = useMemo(() => Date.now(), []);

  const accounts = useMemo(() => profiles.filter((p) => p.account_hint), [profiles]);
  const attribute = useMemo(() => accountAttribution(profiles), [profiles]);
  const fallbackModel = useCallback((s: Session) => sessionModel(s, T), [lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const year = useMemo(
    () => usageInWindow(full, dayStart(now, -YEAR_DAYS), Infinity, fallbackModel, attribute),
    [full, now, fallbackModel, attribute],
  );
  const yearCost = year.some((u) => u.cost > 0);
  const heatShown: HeatMetric = heatMetric === "cost" && !yearCost ? "msgs" : heatMetric;
  const byAccount = useMemo(() => new Map(accountSlices(year).map((s) => [s.key, s])), [year]);
  const usedOf = (p: Profile) => {
    const s = byAccount.get(accountKey(p.provider, `p:${p.id}`));
    if (!s || (s.tokens <= 0 && s.msgs <= 0)) return null;
    const parts = [
      T("settings.usage.tokensOf", { n: fmtTok(s.tokens) }),
      T(s.sessions === 1 ? "settings.count.sessionOne" : "settings.count.sessionMany", { n: s.sessions }),
      ...(s.cost > 0 ? [`≈ ${money(s.cost)}`] : []),
    ];
    return { text: T("settings.usage.yearUsed", { usage: parts.join(" · ") }), priced: s.cost > 0 };
  };
  const top = useMemo(() => topSessions(year, 5), [year]);
  const taskRows = useMemo(() => {
    const byId = new Map(full.map((x) => [x.id, x.messages]));
    return taskUsageFromRuns(inbox, (id) => byId.get(id), now);
  }, [inbox, full, now]);

  return (
    <div className="@container/usage space-y-6">
      <section>
        <SectionTitle
          hint={T("settings.usage.heatmapHint")}
          aside={
            <Segmented
              size="sm"
              label={T("settings.usage.heatmapMetricAria")}
              value={heatShown}
              onChange={setHeatMetric}
              options={[
                { v: "msgs" as HeatMetric, l: T("settings.usage.messages") },
                { v: "tokens" as HeatMetric, l: T("settings.usage.tokens") },
                ...(yearCost ? [{ v: "cost" as HeatMetric, l: T("ws.cost.metric") }] : []),
              ]}
            />
          }
        >
          {T("settings.usage.heatmap")}
        </SectionTitle>
        <UsageHeatmap
          sessions={full}
          attribute={attribute}
          now={now}
          locale={locale}
          metric={heatShown}
          money={money}
          T={T}
        />
      </section>

      <Limits
        accounts={accounts}
        locale={locale}
        usedOf={usedOf}
        tokensOf={(p) => byAccount.get(accountKey(p.provider, `p:${p.id}`))?.tokens ?? 0}
        T={T}
      />

      <Unattended automations={automations} workflows={workflows} taskRows={taskRows} locale={locale} money={money} T={T} />

      {top.length > 0 && (
        <section>
          <SectionTitle hint={T("settings.usage.heatmapHint")}>{T("settings.usage.top")}</SectionTitle>
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-secondary/30">
            {top.map((u) => {
              const own = profiles.find((p) => p.id === u.session.profile_id);
              const project = baseName(u.session.worktree?.repo ?? u.session.workdir);
              return (
                <button
                  key={u.session.id}
                  type="button"
                  onClick={() => onOpenSession(u.session.id)}
                  title={T("settings.usage.openSession")}
                  className="group flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {own ? (
                    <ProviderLogo provider={own.provider} className="size-4 shrink-0" />
                  ) : (
                    <span className="size-4 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body font-medium decoration-muted-foreground/60 underline-offset-2 group-hover:underline">
                      {sessionTitle(u.session.title, T)}
                    </div>
                    <div className="mt-0.5 truncate text-caption text-muted-foreground">
                      {[
                        own?.label,
                        project,
                        new Date(u.last).toLocaleDateString(locale, {
                          month: "short",
                          day: "numeric",
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-label font-medium tabular-nums">{fmtTok(u.tokens)}</div>
                    {u.cost > 0 && (
                      <div
                        className="text-caption tabular-nums text-muted-foreground"
                        title={T("ws.cost.tipMixed", { date: PRICES_CHECKED })}
                      >
                        ≈ {money(u.cost)}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

    </div>
  );
}
