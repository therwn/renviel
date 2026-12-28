import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  Check,
  ExternalLink,
  FolderOpen,
  Loader2,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Terminal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, confirmDialog, type InstalledSkill, type McpServer, type Profile } from "../api";
import { LangContext, resolveLang, useT, type I18nKey } from "../i18n";
import { uiLocale } from "@/lib/locale-number";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TopBar } from "./TopBar";
import { ProviderLogo } from "./Sidebar";
import { McpDiscover, McpYours } from "./McpDirectory";
import { MCP_CATALOG } from "../mcp-catalog";
import { accountCaption, accountLine, uniqueAccountName } from "@/lib/account-name";
import { Segmented } from "./Segmented";
import { IconTile, Tile } from "./SkillTile";
import { CustomHero } from "./CustomHero";
import { PluginsDiscover, PluginsYours, usePlugins } from "./PluginDirectory";
import { PLUGINS, PLUGIN_CLIS, PLUGIN_CLI_NAME, PLUGIN_MARKETS, filterPlugins, type PluginCli } from "@/lib/plugins";
import {
  SKILLS,
  SKILLS_CHECKED,
  SKILL_SOURCES,
  filterSkills,
  fmtStars,
  holders,
  installedRow,
  skillAccounts,
  skillDesc,
  splitEmptyAccounts,
  skillErrorKey,
  skillSourceUrl,
  type CatalogSkill,
} from "@/lib/skills";

// Customize (owner 2026-10-18, in Renviel's look):
// everything that gives an agent more to work with in one place — skills
// (lib/skills.ts, installed per account by skills.rs), MCP servers
// (McpDirectory.tsx) and plugins (PluginDirectory.tsx, installed by each
// account's own CLI through plugins.rs). Each tab has "Yours" (what is set up)
// and "Discover" (the curated directory). Nothing here sends anything to an
// agent.

export type CustomTab = "skills" | "mcp" | "plugins";
export type CustomView = "yours" | "discover";

type Installed = Record<string, InstalledSkill[] | undefined>;



/** The "+" of a skill: which accounts it goes to, and what it holds. */
function AddSkill({
  skill,
  accounts,
  installed,
  busy,
  onInstall,
  onRemove,
  onAddAccount,
  big,
}: {
  skill: CatalogSkill;
  accounts: Profile[];
  installed: Installed;
  busy: boolean;
  onInstall: (s: CatalogSkill, ids: string[]) => Promise<void>;
  onRemove: (s: CatalogSkill, id: string) => Promise<void>;
  onAddAccount: () => void;
  big?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { ours, theirs } = holders(skill, installed);
  const free = accounts.filter((p) => !ours.includes(p.id) && !theirs.includes(p.id));
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    if (open) setPicked(free.length === 1 ? [free[0].id] : []);
    // only when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const inAny = ours.length > 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {big ? (
          <Button size="sm" variant={inAny ? "secondary" : "default"} className="h-7 gap-1.5 rounded-lg text-label" disabled={busy}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : inAny ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
            {inAny ? t("custom.skills.in", { n: ours.length }) : t("custom.skills.add")}
          </Button>
        ) : (
          <button
            aria-label={`${t("custom.skills.add")}: ${skill.title}`}
            title={inAny ? t("custom.skills.inTip", { names: accounts.filter((p) => ours.includes(p.id)).map((p) => uniqueAccountName(p, accounts)).join(", ") }) : t("custom.skills.add")}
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
      <PopoverContent align="start" className="w-72 p-0">
        <div className="border-b border-border/70 px-3 py-2.5">
          <div className="text-body font-semibold">{skill.title}</div>
          <div className="mt-0.5 text-caption text-muted-foreground">{t("custom.skills.addTo")}</div>
        </div>
        {accounts.length === 0 ? (
          <div className="space-y-2 px-3 py-3 text-label leading-snug text-muted-foreground">
            <p>{t("custom.skills.noAccounts")}</p>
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
            {accounts.map((p) => {
              const isOurs = ours.includes(p.id);
              const isTheirs = theirs.includes(p.id);
              const on = picked.includes(p.id);
              return (
                <div key={p.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
                  <button
                    role="checkbox"
                    aria-checked={isOurs || on}
                    disabled={isOurs || isTheirs}
                    onClick={() => setPicked((x) => (on ? x.filter((i) => i !== p.id) : [...x, p.id]))}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
                  >
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded border",
                        isOurs || on ? "border-primary bg-primary text-primary-foreground" : "border-border",
                        isTheirs && "opacity-40"
                      )}
                    >
                      {(isOurs || on) && <Check className="size-3" />}
                    </span>
                    <ProviderLogo provider={p.provider} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label">{uniqueAccountName(p, accounts)}</span>
                      <span className="block truncate text-caption text-muted-foreground">
                        {isTheirs ? t("custom.skills.ownSame") : accountCaption(p, accounts)}
                      </span>
                    </span>
                  </button>
                  {isOurs && (
                    <button
                      className="shrink-0 rounded px-1.5 py-0.5 text-caption text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => void onRemove(skill, p.id)}
                    >
                      {t("custom.skills.remove")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {accounts.length > 0 && (
          <div className="space-y-2 border-t border-border/70 px-3 py-2.5">
            {skill.scripts && (
              <p className="flex gap-1.5 text-caption leading-snug text-warn">
                <Terminal className="mt-0.5 size-3 shrink-0" />
                {t("custom.skills.scriptsWarn")}
              </p>
            )}
            <p className="text-caption leading-snug text-muted-foreground">
              {t("custom.skills.pinned", { commit: skill.commit.slice(0, 7) })}{" "}
              <button className="underline-offset-2 hover:underline" onClick={() => api.openUrl(skillSourceUrl(skill))}>
                {t("custom.skills.source")}
              </button>
            </p>
            <Button
              size="sm"
              className="h-7 w-full text-label"
              disabled={picked.length === 0 || busy}
              onClick={() => {
                setOpen(false);
                void onInstall(skill, picked);
              }}
            >
              {picked.length ? t("custom.skills.addSelected", { n: picked.length }) : t("custom.skills.add")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function SkillCard(props: {
  skill: CatalogSkill;
  lang: "en" | "tr";
  accounts: Profile[];
  installed: Installed;
  busy: boolean;
  onInstall: (s: CatalogSkill, ids: string[]) => Promise<void>;
  onRemove: (s: CatalogSkill, id: string) => Promise<void>;
  onAddAccount: () => void;
}) {
  const t = useT();
  const { skill: s } = props;
  const src = SKILL_SOURCES[s.source];
  return (
    <div className="group/skill flex flex-col rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-foreground/15">
      <div className="flex items-start gap-3">
        <Tile category={s.category} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold">{s.title}</div>
          <div className="truncate font-mono text-caption text-muted-foreground">{s.name}</div>
        </div>
        <AddSkill {...props} />
      </div>
      <p className="mt-2.5 line-clamp-2 min-h-[2.6em] text-label leading-[1.3] text-muted-foreground">{skillDesc(s, props.lang)}</p>
      <div className="mt-3 flex items-center gap-2 text-caption text-muted-foreground">
        <button
          className="flex min-w-0 items-center gap-1 truncate hover:text-foreground"
          title={t("custom.skills.source")}
          onClick={() => api.openUrl(skillSourceUrl(s))}
        >
          <span className="truncate font-medium">{src?.label}</span>
          <ExternalLink className="size-2.5 shrink-0 opacity-0 transition-opacity group-hover/skill:opacity-100" />
        </button>
        {src && (
          <span className="flex shrink-0 items-center gap-0.5" title={t("custom.skills.stars", { n: src.stars.toLocaleString(uiLocale()), date: SKILLS_CHECKED })}>
            <Star className="size-2.5" /> {fmtStars(src.stars)}
          </span>
        )}
        <span className="shrink-0">{s.license}</span>
        {s.scripts && (
          <span
            className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-warn/10 px-1.5 py-0.5 text-warn"
            title={t("custom.skills.scriptsTip")}
          >
            <Terminal className="size-2.5" /> {t("custom.skills.scripts")}
          </span>
        )}
      </div>
    </div>
  );
}

function SkillsYours({
  accounts,
  installed,
  busyKey,
  onRemove,
  onUpdate,
  query,
  onDiscover,
  lang,
}: {
  lang: "en" | "tr";
  accounts: Profile[];
  installed: Installed;
  busyKey: string | null;
  onRemove: (s: Pick<CatalogSkill, "title" | "name">, id: string) => Promise<void>;
  onUpdate: (s: CatalogSkill, id: string) => Promise<void>;
  query: string;
  onDiscover: () => void;
}) {
  const t = useT();
  const q = query.trim().toLowerCase();
  const total = accounts.reduce((n, p) => n + (installed[p.id]?.length ?? 0), 0);
  if (accounts.length === 0)
    return <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-body text-muted-foreground">{t("custom.skills.noAccounts")}</div>;
  if (total === 0 && accounts.every((p) => installed[p.id] !== undefined))
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-10 text-center text-body text-muted-foreground">
        <Sparkles className="size-5 opacity-60" />
        <span>{t("custom.skills.yoursEmpty")}</span>
        <Button size="sm" variant="outline" className="h-7 text-label" onClick={onDiscover}>
          {t("custom.skills.yoursEmptyHint")}
        </Button>
      </div>
    );
  // accounts read and found empty fold into one line under the others
  const { listed, empty } = splitEmptyAccounts(accounts, installed);
  return (
    <div className="space-y-4">
      {listed.map((p) => {
        const list = installed[p.id];
        const shown = (list ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
        return (
          <section key={p.id}>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <ProviderLogo provider={p.provider} className="size-3.5" />
              <span className="min-w-0 truncate text-label font-medium" title={accountLine(p, accounts)}>{uniqueAccountName(p, accounts)}</span>
              <span className="min-w-0 truncate text-caption text-muted-foreground">{accountCaption(p, accounts)}</span>
              {list && <span className="ml-auto text-caption tabular-nums text-muted-foreground">{list.length}</span>}
            </div>
            <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
              {list === undefined ? (
                <div className="px-3.5 py-3 text-label text-muted-foreground">{t("custom.skills.reading")}</div>
              ) : shown.length === 0 ? (
                <div className="px-3.5 py-3 text-label text-muted-foreground">
                  {t("mcp.noMatch", { q: query })}
                </div>
              ) : (
                shown.map((s) => {
                  const { entry, ours, title } = installedRow(s);
                  const key = `${p.id}:${s.name}`;
                  const busy = busyKey === key;
                  // the catalog moved on, or the copy predates the licence travelling with it
                  const moved = !!entry && !!s.commit && s.commit !== entry.commit;
                  const stale = moved || (!!entry && s.attributed === false);
                  return (
                    <div key={s.name} className="group/row flex items-center gap-3 px-3.5 py-2.5">
                      {entry ? <Tile category={entry.category} size={28} /> : <IconTile icon={Sparkles} size={28} />}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-body font-medium">{title}</span>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-1.5 py-px text-caption",
                              ours ? "bg-primary/10 text-primary" : "bg-secondary text-muted-foreground"
                            )}
                            title={ours ? undefined : t("custom.skills.ownTip")}
                          >
                            {ours ? t("custom.skills.byRenviel") : t("custom.skills.own")}
                          </span>
                        </div>
                        {(entry || s.description) && (
                          <div className="truncate text-caption text-muted-foreground">{entry ? skillDesc(entry, lang) : s.description}</div>
                        )}
                      </div>
                      {stale && entry && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 shrink-0 gap-1.5 text-label"
                          title={t(moved ? "custom.skills.updateTip" : "custom.skills.updateLicenseTip")}
                          disabled={busy}
                          onClick={() => void onUpdate(entry, p.id)}
                        >
                          <RefreshCw className="size-3" /> {t("custom.skills.update")}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                        title={t("custom.skills.openFolder")}
                        aria-label={t("custom.skills.openFolder")}
                        onClick={() => void api.revealPath(s.path)}
                      >
                        <FolderOpen />
                      </Button>
                      {ours && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="shrink-0 text-muted-foreground hover:text-destructive"
                          title={t("custom.skills.remove")}
                          aria-label={t("custom.skills.remove")}
                          disabled={busy}
                          onClick={() => void onRemove({ title, name: s.name }, p.id)}
                        >
                          {busy ? <Loader2 className="animate-spin" /> : <Trash2 />}
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
      {empty.length > 0 && (
        <p data-testid="skills-empty-accounts" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-1 text-label text-muted-foreground">
          <span className="min-w-0">
            {empty.length === 1
              ? t("custom.skills.emptyOne", { name: uniqueAccountName(empty[0], accounts) })
              : t("custom.skills.emptyMany", { n: empty.length, names: empty.map((p) => uniqueAccountName(p, accounts)).join(", ") })}
          </span>
          <button
            type="button"
            onClick={onDiscover}
            className="rounded-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("custom.skills.yoursEmptyHint")}
          </button>
        </p>
      )}
    </div>
  );
}

export default function CustomizePage({
  tab,
  view,
  entry,
  onNav,
  profiles,
  mcpInstalled,
  onInstallMcp,
  onRemoveMcp,
  onOpenMcpSettings,
  onAddAccount,
  onClose,
}: {
  tab: CustomTab;
  view: CustomView;
  /** an MCP server of the directory whose card opens with its form (the + menu) */
  entry?: string;
  onNav: (tab: CustomTab, view: CustomView) => void;
  profiles: Profile[];
  mcpInstalled: McpServer[];
  onInstallMcp: (s: McpServer) => void;
  onRemoveMcp: (name: string) => void;
  onOpenMcpSettings: () => void;
  onAddAccount: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  const [q, setQ] = useState("");
  const [pluginCli, setPluginCli] = useState<PluginCli | "all">("all");
  const plugins = usePlugins(profiles, tab === "plugins");
  const [installed, setInstalled] = useState<Installed>({});
  const [busy, setBusy] = useState<string | null>(null);
  const accounts = useMemo(() => skillAccounts(profiles), [profiles]);

  const reload = useCallback(
    (ids: string[]) =>
      Promise.all(
        ids.map((id) =>
          api
            .skillsList(id)
            .then((list) => setInstalled((m) => ({ ...m, [id]: list })))
            .catch(() => setInstalled((m) => ({ ...m, [id]: [] })))
        )
      ),
    []
  );
  const accountIds = accounts.map((p) => p.id).join(",");
  useEffect(() => {
    void reload(accountIds ? accountIds.split(",") : []);
  }, [accountIds, reload]);

  const install = useCallback(
    async (s: CatalogSkill, ids: string[]) => {
      setBusy(s.id);
      let ok = 0;
      for (const id of ids) {
        try {
          await api.skillInstall(id, s.id);
          ok++;
        } catch (e) {
          const p = profiles.find((x) => x.id === id);
          toast.error(`${p ? uniqueAccountName(p, profiles) : id}: ${t(skillErrorKey(e) as I18nKey)}`);
        }
      }
      await reload(ids);
      setBusy(null);
      if (ok > 0) toast.success(t("custom.skills.added", { title: s.title, n: ok }));
    },
    [profiles, reload, t]
  );
  const remove = useCallback(
    async (s: Pick<CatalogSkill, "title" | "name">, id: string) => {
      if (!(await confirmDialog(`${s.title}`, t("custom.skills.remove"), { yes: "remove" }))) return;
      setBusy(`${id}:${s.name}`);
      try {
        await api.skillRemove(id, s.name);
        toast.success(t("custom.skills.removed", { title: s.title }));
      } catch (e) {
        toast.error(t(skillErrorKey(e) as I18nKey));
      }
      await reload([id]);
      setBusy(null);
    },
    [reload, t]
  );
  const update = useCallback(
    async (s: CatalogSkill, id: string) => {
      setBusy(`${id}:${s.name}`);
      try {
        await api.skillInstall(id, s.id);
      } catch (e) {
        toast.error(t(skillErrorKey(e) as I18nKey));
      }
      await reload([id]);
      setBusy(null);
    },
    [reload, t]
  );

  const shown = filterSkills(SKILLS, q, "all");
  const shownPlugins = filterPlugins(PLUGINS, q, "all", pluginCli);
  const cardProps = { lang, accounts, installed, onInstall: install, onRemove: remove, onAddAccount };

  return (
    <div className="flex h-full flex-col">
      <TopBar className="flex items-center gap-3 pl-6 pr-4">
        <span className="text-body font-semibold" data-tauri-drag-region>
          {t("custom.title")}
        </span>
      </TopBar>
      <div className="@container/custom min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-6 pb-12 pt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-display font-semibold tracking-tight">{t("custom.title")}</h1>
              <p className="mt-0.5 text-body text-muted-foreground">{t("custom.lead")}</p>
            </div>
            <Segmented
              label={t("custom.title")}
              value={tab}
              onChange={(v) => {
                setQ("");
                onNav(v, view);
              }}
              // no counts on the tabs either (owner, 2026-10-25): "Yours" lists them
              options={[
                { v: "skills", l: t("custom.tab.skills"), icon: Sparkles },
                { v: "mcp", l: t("custom.tab.mcp"), icon: Plug },
                { v: "plugins", l: t("custom.tab.plugins"), icon: Puzzle },
              ]}
            />
          </div>

          {/* the hero on Yours only (owner, 2026-12-01: Discover's one-line
              version, its category chips and the picks strip are gone) */}
          {view === "yours" && (
          <div className="mt-5">
            {tab === "skills" ? (
              <CustomHero
                kind="skills"
                stats={[
                  t("custom.hero.skills.stat.skills", { n: SKILLS.length }),
                  t("custom.hero.skills.stat.sources", { n: Object.keys(SKILL_SOURCES).length }),
                  t("custom.hero.skills.stat.open"),
                ]}
                onDiscover={() => onNav("skills", "discover")}
              />
            ) : tab === "plugins" ? (
              <CustomHero
                kind="plugins"
                stats={[
                  t("custom.hero.plugins.stat.plugins", { n: PLUGINS.length }),
                  t("custom.hero.plugins.stat.clis"),
                  t("custom.hero.plugins.stat.markets", { n: new Set(Object.values(PLUGIN_MARKETS).map((m) => m.label)).size }),
                ]}
                onDiscover={() => onNav("plugins", "discover")}
              />
            ) : (
              <CustomHero
                kind="mcp"
                stats={[
                  t("custom.hero.mcp.stat.servers", { n: MCP_CATALOG.length }),
                  t("custom.hero.mcp.stat.oneClick", { n: MCP_CATALOG.filter((e) => !(e.setup ?? []).some((f) => f.required)).length }),
                  t("custom.hero.mcp.stat.auth"),
                ]}
                onDiscover={() => onNav("mcp", "discover")}
              />
            )}
          </div>
          )}

          <div className="sticky top-0 z-10 -mx-6 mt-4 flex flex-wrap items-center gap-2 bg-background/85 px-6 py-2.5 backdrop-blur-md">
            <Segmented
              label={t("custom.view.label")}
              value={view}
              onChange={(v) => onNav(tab, v)}
              options={[
                { v: "yours", l: t("custom.view.yours") },
                // no count on Discover (owner, 2026-10-25): the hero's chips say how many
                { v: "discover", l: t("custom.view.discover") },
              ]}
            />
            {tab === "plugins" && view === "discover" && (
              // the CLI narrows like a switch: a second click shows both again
              <div role="group" aria-label={t("custom.plugins.cliLabel")} className="flex gap-1.5">
                {PLUGIN_CLIS.map((c) => {
                  const on = pluginCli === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setPluginCli(on ? "all" : c)}
                      className={cn(
                        "flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-label transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "border-foreground/25 bg-accent text-foreground" : "border-border text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <ProviderLogo provider={c} className="size-3.5" />
                      {PLUGIN_CLI_NAME[c]}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="relative ml-auto w-full max-w-64 @xl/custom:w-64">
              <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label={t(tab === "skills" ? "custom.search.skills" : tab === "plugins" ? "custom.search.plugins" : "custom.search.mcp")}
                placeholder={t(tab === "skills" ? "custom.search.skills" : tab === "plugins" ? "custom.search.plugins" : "custom.search.mcp")}
                className="h-8 rounded-lg pl-8 text-label"
              />
            </div>
          </div>

          <div className="mt-3">
            {tab === "plugins" ? (
              view === "discover" ? (
                <PluginsDiscover
                  plugins={plugins}
                  shown={shownPlugins}
                  lang={lang}
                  query={q}
                  onAddAccount={onAddAccount}
                />
              ) : (
                <PluginsYours plugins={plugins} lang={lang} query={q} onDiscover={() => onNav("plugins", "discover")} />
              )
            ) : tab === "skills" ? (
              view === "discover" ? (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 gap-3 @xl/custom:grid-cols-2 @4xl/custom:grid-cols-3">
                    {shown.map((s) => (
                      <SkillCard key={s.id} {...cardProps} skill={s} busy={busy === s.id} />
                    ))}
                    {shown.length === 0 && (
                      <div className="col-span-full py-12 text-center text-body text-muted-foreground">{t("mcp.noMatch", { q })}</div>
                    )}
                  </div>
                  <p className="text-center text-caption text-muted-foreground">{t("custom.skills.footnote")}</p>
                </div>
              ) : (
                <SkillsYours
                  lang={lang}
                  accounts={accounts}
                  installed={installed}
                  busyKey={busy}
                  onRemove={remove}
                  onUpdate={update}
                  query={q}
                  onDiscover={() => onNav("skills", "discover")}
                />
              )
            ) : view === "discover" ? (
              <McpDiscover entry={entry} installed={mcpInstalled} onInstall={onInstallMcp} onRemove={onRemoveMcp} query={q} />
            ) : (
              <McpYours
                installed={mcpInstalled}
                onInstall={onInstallMcp}
                onRemove={onRemoveMcp}
                query={q}
                onOpenSettings={onOpenMcpSettings}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
