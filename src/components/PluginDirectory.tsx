import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  Braces,
  Check,
  ExternalLink,
  FolderOpen,
  GraduationCap,
  Loader2,
  Palette,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  SquareSlash,
  Terminal,
  Trash2,
  Webhook,
  Workflow,
  AppWindow,
  Paintbrush,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, type InstalledPlugin, type Profile } from "../api";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProviderLogo } from "./Sidebar";
import { IconTile } from "./SkillTile";
import { accountCaption, accountLine, accountName, uniqueAccountName } from "@/lib/account-name";
import {
  PLUGINS_CHECKED,
  PLUGIN_CLI_NAME,
  PLUGIN_MARKETS,
  catalogEntry,
  pluginAccounts,
  pluginCli,
  pluginDesc,
  pluginError,
  pluginHolders,
  matchesEntry,
  requiredBy,
  runsPrograms,
  type CatalogPlugin,
  type PluginCategory,
  type PluginPart,
} from "@/lib/plugins";
import { FaqLink } from "./FaqLink";

// Customize → Plugins (owner 2026-10-22): Claude Code and Codex plugins — a
// bundle of commands, subagents, skills, hooks and MCP servers — from the
// vendors' own marketplaces. The account's CLI installs, lists and removes
// them (plugins.rs); this file only draws the directory and asks for it.

export const PLUGIN_CAT_ICON: Record<PluginCategory, LucideIcon> = {
  workflow: Workflow,
  review: ScanSearch,
  code: Braces,
  connect: Plug,
  design: Palette,
  security: ShieldCheck,
  learn: GraduationCap,
};

export function PluginTile({ category, size = 36 }: { category: PluginCategory | null; size?: number }) {
  return <IconTile icon={category ? PLUGIN_CAT_ICON[category] : Puzzle} size={size} />;
}

const PART_ICON: Record<PluginPart, LucideIcon> = {
  commands: SquareSlash,
  agents: Bot,
  skills: Sparkles,
  hooks: Webhook,
  mcp: Plug,
  lsp: Braces,
  styles: Paintbrush,
  apps: AppWindow,
};

type Installed = Record<string, InstalledPlugin[] | undefined>;

/** The plugin lists of every Claude Code and Codex account, read when the tab
 *  is shown, and the installs / removals that change them. */
export function usePlugins(profiles: Profile[], active: boolean) {
  const t = useT();
  const accounts = useMemo(() => pluginAccounts(profiles), [profiles]);
  const [installed, setInstalled] = useState<Installed>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const keep = useCallback((id: string, list: InstalledPlugin[]) => {
    setInstalled((m) => ({ ...m, [id]: list }));
    setErrors((e) => {
      const next = { ...e };
      delete next[id];
      return next;
    });
  }, []);
  const reload = useCallback(
    (ids: string[]) =>
      Promise.all(
        ids.map((id) =>
          api
            .pluginsList(id)
            .then((list) => keep(id, list))
            .catch((err) => {
              setInstalled((m) => ({ ...m, [id]: [] }));
              setErrors((e) => ({ ...e, [id]: String(err) }));
            })
        )
      ),
    [keep]
  );
  const ids = accounts.map((p) => p.id).join(",");
  useEffect(() => {
    if (active) void reload(ids ? ids.split(",") : []);
  }, [active, ids, reload]);

  const explain = useCallback(
    (err: unknown) => {
      const { key, detail } = pluginError(err);
      return detail ? `${t(key as I18nKey)} ${detail}` : t(key as I18nKey);
    },
    [t]
  );

  const install = useCallback(
    async (p: CatalogPlugin, pids: string[]) => {
      setBusy(p.id);
      let ok = 0;
      for (const pid of pids) {
        const prof = profiles.find((x) => x.id === pid);
        const who = prof ? uniqueAccountName(prof, profiles) : pid;
        const tid = toast.loading(t("custom.plugins.installing", { title: p.title, account: who }));
        try {
          keep(pid, await api.pluginInstall(pid, p.id));
          ok++;
          toast.success(t("custom.plugins.added", { title: p.title, account: who }), { id: tid });
        } catch (e) {
          toast.error(`${who}: ${explain(e)}`, { id: tid, duration: 10_000 });
        }
      }
      setBusy(null);
      return ok;
    },
    [explain, keep, profiles, t]
  );

  const remove = useCallback(
    async (pid: string, x: InstalledPlugin) => {
      const title = catalogEntry(x)?.title ?? x.name;
      if (!(await confirmDialog(t("custom.plugins.removeConfirm", { title }), t("custom.plugins.remove"), { yes: "remove" }))) return;
      setBusy(`${pid}:${x.id}`);
      try {
        try {
          keep(pid, await api.pluginRemove(pid, x.id));
        } catch (e) {
          // another installed plugin needs it: the CLI would remove it with only a
          // warning, so the person decides (plugins.rs dependents)
          const names = requiredBy(e);
          if (!names) throw e;
          if (!(await confirmDialog(t("custom.plugins.requiredBy", { names, title }), t("custom.plugins.requiredByTitle"), { yes: "remove" }))) {
            setBusy(null);
            return;
          }
          keep(pid, await api.pluginRemove(pid, x.id, true));
        }
        toast.success(t("custom.plugins.removed", { title }));
      } catch (e) {
        toast.error(explain(e));
        await reload([pid]);
      }
      setBusy(null);
    },
    [explain, keep, reload, t]
  );

  const count = accounts.reduce((n, p) => n + (installed[p.id]?.length ?? 0), 0);
  const known = accounts.length > 0 && accounts.every((p) => installed[p.id] !== undefined);
  return { accounts, installed, errors, busy, install, remove, reload, count: known ? count : undefined };
}

type Plugins = ReturnType<typeof usePlugins>;

/** The "+" of a plugin: which accounts of its CLI it goes to, and what it brings. */
function AddPlugin({ plugin: p, plugins, onAddAccount, big }: { plugin: CatalogPlugin; plugins: Plugins; onAddAccount: () => void; big?: boolean }) {
  const t = useT();
  const cli = pluginCli(p);
  const market = PLUGIN_MARKETS[p.market];
  const [open, setOpen] = useState(false);
  const accounts = plugins.accounts.filter((a) => a.provider === cli);
  const holding = pluginHolders(p, plugins.installed);
  const free = accounts.filter((a) => !holding.includes(a.id));
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    if (open) setPicked(free.length === 1 ? [free[0].id] : []);
    // only when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const busy = plugins.busy === p.id;
  const inAny = holding.some((id) => accounts.some((a) => a.id === id));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {big ? (
          <Button size="sm" variant={inAny ? "secondary" : "default"} className="h-7 gap-1.5 rounded-lg text-label" disabled={busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : inAny ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
            {t("custom.plugins.add")}
          </Button>
        ) : (
          <button
            aria-label={`${t("custom.plugins.add")}: ${p.title}`}
            title={inAny ? t("custom.plugins.inTip", { names: accounts.filter((a) => holding.includes(a.id)).map((a) => uniqueAccountName(a, accounts)).join(", ") }) : t("custom.plugins.add")}
            disabled={busy}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              inAny
                ? "border-ok/40 bg-ok/10 text-ok"
                : "border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground"
            )}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : inAny ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <div className="border-b border-border/70 px-3 py-2.5">
          <div className="text-body font-semibold">{p.title}</div>
          <div className="mt-0.5 text-caption text-muted-foreground">{t("custom.plugins.addTo", { cli: PLUGIN_CLI_NAME[cli] })}</div>
        </div>
        {accounts.length === 0 ? (
          <div className="space-y-2 px-3 py-3 text-label leading-snug text-muted-foreground">
            <p>{t("custom.plugins.noAccounts", { cli: PLUGIN_CLI_NAME[cli] })}</p>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-label"
              onClick={() => {
                setOpen(false);
                onAddAccount();
              }}
            >
              <Plus className="size-3.5" /> {t("sidebar.addAccount")}
            </Button>
          </div>
        ) : (
          <div className="max-h-64 overflow-y-auto p-1">
            {accounts.map((a) => {
              const has = holding.includes(a.id);
              const on = picked.includes(a.id);
              const row = plugins.installed[a.id]?.find((x) => matchesEntry(x, p));
              return (
                <div key={a.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
                  <button
                    role="checkbox"
                    aria-checked={has || on}
                    disabled={has}
                    onClick={() => setPicked((x) => (on ? x.filter((i) => i !== a.id) : [...x, a.id]))}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
                  >
                    <span className={cn("flex size-4 shrink-0 items-center justify-center rounded border", has || on ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
                      {(has || on) && <Check className="size-3" />}
                    </span>
                    <ProviderLogo provider={a.provider} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label">{accountName(a)}</span>
                      <span className="block truncate text-caption text-muted-foreground">{has ? t("custom.plugins.has") : accountCaption(a, accounts)}</span>
                    </span>
                  </button>
                  {row && row.scope === "user" && (
                    <button
                      className="shrink-0 rounded px-1.5 py-0.5 text-caption text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => {
                        setOpen(false);
                        void plugins.remove(a.id, row);
                      }}
                    >
                      {t("custom.plugins.remove")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {accounts.length > 0 && (
          <div className="space-y-2 border-t border-border/70 px-3 py-2.5">
            {runsPrograms(p) && (
              <p className="flex gap-1.5 text-caption leading-snug text-warn">
                <Terminal className="mt-0.5 size-3 shrink-0" />
                <span>
                  {t("custom.plugins.runsWarn")} <FaqLink id="plugins" className="text-warn hover:text-warn dark:hover:text-warn" />
                </span>
              </p>
            )}
            {p.requires && <p className="text-caption leading-snug text-muted-foreground">{t("custom.plugins.requires", { program: p.requires })}</p>}
            {p.signin && <p className="text-caption leading-snug text-muted-foreground">{t("custom.plugins.signinNote")}</p>}
            <p className="text-caption leading-snug text-muted-foreground">
              {t("custom.plugins.fromMarket", { label: market.label })}{" "}
              <button className="underline-offset-2 hover:underline" onClick={() => api.openUrl(p.url)}>
                {t("custom.skills.source")}
              </button>
            </p>
            <Button
              size="sm"
              className="h-7 w-full text-label"
              disabled={picked.length === 0 || busy}
              onClick={() => {
                setOpen(false);
                void plugins.install(p, picked);
              }}
            >
              {picked.length ? t("custom.plugins.addSelected", { n: picked.length }) : t("custom.plugins.add")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The parts a plugin brings, as small icons (their names on hover). */
function Parts({ parts }: { parts: PluginPart[] }) {
  const t = useT();
  return (
    <span className="flex shrink-0 items-center gap-1">
      {parts.map((x) => {
        const I = PART_ICON[x];
        return (
          <span key={x} title={t(`custom.plugins.part.${x}` as I18nKey)} aria-label={t(`custom.plugins.part.${x}` as I18nKey)}>
            <I className="size-3" />
          </span>
        );
      })}
    </span>
  );
}

function PluginCard({ plugin: p, plugins, lang, onAddAccount }: { plugin: CatalogPlugin; plugins: Plugins; lang: "en" | "tr"; onAddAccount: () => void }) {
  const t = useT();
  const cli = pluginCli(p);
  return (
    <div className="group/plugin flex flex-col rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-foreground/15">
      <div className="flex items-start gap-3">
        <PluginTile category={p.category} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold">{p.title}</div>
          <div className="truncate font-mono text-caption text-muted-foreground">{p.name}</div>
        </div>
        <AddPlugin plugin={p} plugins={plugins} onAddAccount={onAddAccount} />
      </div>
      <p className="mt-2.5 line-clamp-2 min-h-[2.6em] text-label leading-[1.3] text-muted-foreground">{pluginDesc(p, lang)}</p>
      <div className="mt-3 flex items-center gap-2 text-caption text-muted-foreground">
        <span className="flex shrink-0 items-center gap-1" title={PLUGIN_CLI_NAME[cli]}>
          <ProviderLogo provider={cli} className="size-3" />
          <span className="sr-only">{PLUGIN_CLI_NAME[cli]}</span>
        </span>
        <button className="flex min-w-0 items-center gap-1 truncate hover:text-foreground" title={t("custom.skills.source")} onClick={() => api.openUrl(p.url)}>
          <span className="truncate font-medium">{p.author}</span>
          <ExternalLink className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover/plugin:opacity-100" />
        </button>
        <Parts parts={p.parts} />
        {runsPrograms(p) && (
          <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-warn/10 px-1.5 py-0.5 text-warn" title={t("custom.plugins.runsTip")}>
            <Terminal className="size-2.5" /> {t("custom.plugins.runs")}
          </span>
        )}
      </div>
    </div>
  );
}


export function PluginsDiscover({
  plugins,
  shown,
  lang,
  query,
  onAddAccount,
}: {
  plugins: Plugins;
  shown: CatalogPlugin[];
  lang: "en" | "tr";
  query: string;
  onAddAccount: () => void;
}) {
  const t = useT();
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 @xl/custom:grid-cols-2 @4xl/custom:grid-cols-3">
        {shown.map((p) => (
          <PluginCard key={p.id} plugin={p} plugins={plugins} lang={lang} onAddAccount={onAddAccount} />
        ))}
        {shown.length === 0 && <div className="col-span-full py-12 text-center text-body text-muted-foreground">{t("mcp.noMatch", { q: query })}</div>}
      </div>
      <p className="mx-auto max-w-2xl text-center text-caption leading-snug text-muted-foreground">{t("custom.plugins.footnote", { date: PLUGINS_CHECKED })}</p>
    </div>
  );
}

export function PluginsYours({
  plugins,
  lang,
  query,
  onDiscover,
}: {
  plugins: Plugins;
  lang: "en" | "tr";
  query: string;
  onDiscover: () => void;
}) {
  const t = useT();
  const { accounts, installed, errors, busy } = plugins;
  const q = query.trim().toLowerCase();
  const total = accounts.reduce((n, p) => n + (installed[p.id]?.length ?? 0), 0);
  if (accounts.length === 0)
    return <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-body text-muted-foreground">{t("custom.plugins.noAccountsAny")}</div>;
  if (total === 0 && Object.keys(errors).length === 0 && accounts.every((p) => installed[p.id] !== undefined))
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-10 text-center text-body text-muted-foreground">
        <Puzzle className="size-5 opacity-60" />
        <span>{t("custom.plugins.yoursEmpty")}</span>
        <Button size="sm" variant="outline" className="h-7 text-label" onClick={onDiscover}>
          {t("custom.skills.yoursEmptyHint")}
        </Button>
      </div>
    );
  return (
    <div className="space-y-4">
      {accounts.map((a) => {
        const list = installed[a.id];
        const err = errors[a.id];
        const shown = (list ?? []).filter((x) => {
          const e = catalogEntry(x);
          return !q || [x.name, x.marketplace, e?.title ?? "", e ? pluginDesc(e, lang) : ""].some((h) => h.toLowerCase().includes(q));
        });
        return (
          <section key={a.id}>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <ProviderLogo provider={a.provider} className="size-3.5" />
              <span className="min-w-0 truncate text-label font-medium" title={accountLine(a, accounts)}>{accountName(a)}</span>
              <span className="min-w-0 truncate text-caption text-muted-foreground">{accountCaption(a, accounts)}</span>
              {list && !err && <span className="ml-auto text-caption tabular-nums text-muted-foreground">{list.length}</span>}
            </div>
            <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
              {err ? (
                <div className="flex items-center gap-3 px-3.5 py-3 text-label text-muted-foreground">
                  <span className="min-w-0 flex-1">{t(pluginError(err).key as I18nKey)} {pluginError(err).detail}</span>
                  <Button variant="outline" size="sm" className="h-7 shrink-0 gap-1.5 text-label" onClick={() => void plugins.reload([a.id])}>
                    <RefreshCw className="size-3" /> {t("custom.plugins.retry")}
                  </Button>
                </div>
              ) : list === undefined ? (
                <div className="px-3.5 py-3 text-label text-muted-foreground">{t("custom.plugins.reading")}</div>
              ) : shown.length === 0 ? (
                <div className="px-3.5 py-3 text-label text-muted-foreground">{list.length === 0 ? t("custom.plugins.accountEmpty") : t("mcp.noMatch", { q: query })}</div>
              ) : (
                shown.map((x) => {
                  const e = catalogEntry(x);
                  const official = Object.values(PLUGIN_MARKETS).find((m) => m.cli === a.provider && [m.name, ...(m.aliases ?? [])].includes(x.marketplace));
                  const isBusy = busy === `${a.id}:${x.id}`;
                  return (
                    <div key={x.id} className="group/row flex items-center gap-3 px-3.5 py-2.5">
                      <PluginTile category={e?.category ?? null} size={28} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-body font-medium">{e?.title ?? x.name}</span>
                          <span className="shrink-0 rounded-full bg-secondary px-1.5 py-px text-caption text-muted-foreground" title={x.id}>
                            {official?.label ?? x.marketplace}
                          </span>
                          {x.version && <span className="shrink-0 font-mono text-caption text-muted-foreground">{x.version}</span>}
                          {!x.enabled && (
                            <span className="shrink-0 rounded-full bg-warn/10 px-1.5 py-px text-caption text-warn" title={t("custom.plugins.offTip")}>
                              {t("custom.plugins.off")}
                            </span>
                          )}
                          {x.mcp.length > 0 && (
                            <span className="flex shrink-0 items-center gap-0.5 text-caption text-muted-foreground" title={t("custom.plugins.mcpTip", { names: x.mcp.join(", ") })}>
                              <Plug className="size-2.5" /> {x.mcp.length}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-caption text-muted-foreground">{e ? pluginDesc(e, lang) : x.id}</div>
                      </div>
                      {x.path && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 focus-visible:opacity-100"
                          title={t("custom.skills.openFolder")}
                          aria-label={t("custom.skills.openFolder")}
                          onClick={() => void api.revealPath(x.path!)}
                        >
                          <FolderOpen />
                        </Button>
                      )}
                      {x.scope === "user" ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="shrink-0 text-muted-foreground hover:text-destructive"
                          title={t("custom.plugins.remove")}
                          aria-label={`${t("custom.plugins.remove")}: ${e?.title ?? x.name}`}
                          disabled={isBusy}
                          onClick={() => void plugins.remove(a.id, x)}
                        >
                          {isBusy ? <Loader2 className="animate-spin" /> : <Trash2 />}
                        </Button>
                      ) : (
                        <span className="shrink-0 text-caption text-muted-foreground" title={t("custom.plugins.err.managed")}>
                          {t("custom.plugins.managed")}
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
