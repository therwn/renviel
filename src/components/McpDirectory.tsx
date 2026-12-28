import { useEffect, useRef, useState } from "react";
import {
  MCP_CATALOG,
  McpEntry,
  mcpOutdated,
  mcpRetired,
  mcpUpdated,
  mcpDesc,
  mcpFieldLabel,
  mcpNote,
  mcpToServer,
} from "../mcp-catalog";
import { useT } from "../i18n";
import { McpLogo } from "../mcp-logos";
import { McpServer, api, confirmDialog, pickDir } from "../api";
import { useMissingMcpSecrets } from "@/hooks/useMissingMcpSecrets";
import { shownArg } from "@/lib/mcp-secrets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BookOpen, Check, Download, FolderOpen, Globe, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface Props {
  /** currently installed servers (settings.mcp_servers) */
  installed: McpServer[];
  onInstall: (s: McpServer) => void;
  onRemove: (name: string) => void;
  /** the Customize page's search box */
  query: string;
}

/** The MCP tab of Customize (CustomizePage.tsx) — cards keep descriptions fully visible and
 *  entries needing config expand into an inline setup form, so installs
 *  are complete end-to-end. */
function EntryCard({
  e,
  isIn,
  expanded,
  arrive = false,
  onExpand,
  onInstall,
  onRemove,
}: {
  e: McpEntry;
  isIn: boolean;
  expanded: boolean;
  /** the page was opened for this one: in view, the caret in its first field */
  arrive?: boolean;
  onExpand: (id: string | null) => void;
  onInstall: (s: McpServer) => void;
  onRemove: (name: string) => void;
}) {
  const t = useT();
  const [vals, setVals] = useState<Record<string, string>>({});
  const note = mcpNote(e, t);
  const setup = e.setup ?? [];
  const ready = setup.every(
    (f) => !f.required || (vals[f.key] ?? "").trim().length > 0
  );

  const clickInstall = () => {
    if (setup.length === 0) {
      onInstall(mcpToServer(e));
      return;
    }
    onExpand(expanded ? null : e.id);
  };

  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!arrive) return;
    cardRef.current?.scrollIntoView({ block: "center" });
    cardRef.current?.querySelector("input")?.focus({ preventScroll: true });
    // once, as the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={cardRef} className="flex flex-col rounded-xl border border-border bg-card p-4 transition-colors hover:border-foreground/15">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white p-1.5 text-zinc-800 shadow-sm ring-1 ring-black/10 dark:bg-zinc-100">
          <McpLogo id={e.id} className="size-full" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-body font-semibold">{e.name}</span>
            {e.docs && (
              <button
                title={t("mcp.openDocs")}
                className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => api.openUrl(e.docs!)}
              >
                <BookOpen className="size-3" />
              </button>
            )}
          </div>
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">
            {mcpDesc(e, t)}
          </div>
          {note && (
            <div className="mt-1 text-caption italic leading-snug text-muted-foreground/80">
              {note}
            </div>
          )}
        </div>
        {isIn ? (
          // reads as a status, so it only turns into Remove on hover/focus
          // — and removal asks first (the entered keys go with the server)
          <Button
            variant="secondary"
            size="sm"
            className="group/inst mt-0.5 h-7 min-w-[5.5rem] shrink-0 gap-1.5 text-label text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive"
            onClick={() => onRemove(e.id)}
          >
            <span className="flex items-center gap-1.5 group-hover/inst:hidden group-focus-visible/inst:hidden">
              <Check className="size-3" /> {t("mcp.installed")}
            </span>
            <span className="hidden items-center gap-1.5 group-hover/inst:flex group-focus-visible/inst:flex">
              <Trash2 className="size-3" /> {t("mcp.remove")}
            </span>
          </Button>
        ) : (
          <Button
            variant={expanded ? "secondary" : "outline"}
            size="sm"
            className="mt-0.5 h-7 shrink-0 gap-1.5 text-label"
            onClick={clickInstall}
          >
            {expanded ? (
              t("mcp.cancel")
            ) : (
              <>
                <Download className="size-3" /> {t("mcp.install")}
              </>
            )}
          </Button>
        )}
      </div>
      {expanded && !isIn && (
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3">
          {setup.map((f) => (
            <div key={f.key} className="flex items-center gap-2">
              <div className="w-36 shrink-0 text-caption font-medium text-muted-foreground">
                {mcpFieldLabel(f, t)}
                {f.required && <span className="text-destructive"> *</span>}
              </div>
              <div className="relative min-w-0 flex-1">
                <Input
                  type={f.secret ? "password" : "text"}
                  value={vals[f.key] ?? ""}
                  placeholder={f.placeholder}
                  className={cn(
                    "h-8 text-label",
                    f.kind === "arg" && f.key === "dir" && "pr-8"
                  )}
                  onChange={(ev) =>
                    setVals((v) => ({ ...v, [f.key]: ev.target.value }))
                  }
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" && ready) {
                      onInstall(mcpToServer(e, vals));
                      onExpand(null);
                    }
                  }}
                />
                {f.kind === "arg" && f.key === "dir" && (
                  <button
                    title={t("mcp.pickFolder")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                    onClick={async () => {
                      const d = await pickDir();
                      if (d) setVals((v) => ({ ...v, [f.key]: d }));
                    }}
                  >
                    <FolderOpen className="size-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
          <div className="flex justify-end pt-0.5">
            <Button
              size="sm"
              className="h-7 text-label"
              disabled={!ready}
              onClick={() => {
                onInstall(mcpToServer(e, vals));
                onExpand(null);
              }}
            >
              {t("mcp.addServer")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** a server takes its env (API keys typed at install) with it — ask first,
 *  like Settings → MCP does */
function useRemove(onRemove: (name: string) => void) {
  const t = useT();
  return async (name: string) => {
    const label = MCP_CATALOG.find((e) => e.id === name)?.name ?? name;
    if (!(await confirmDialog(t("settings.mcp.removeConfirm", { name: label }), t("settings.mcp.removeTitle"), { yes: "remove" }))) return;
    onRemove(name);
  };
}

/** "Yours": the servers in settings, with Update / Remove. */
export function McpYours({ installed, onInstall, onRemove, query, onOpenSettings }: Props & { onOpenSettings: () => void }) {
  const t = useT();
  const remove = useRemove(onRemove);
  // values whose keychain item this computer doesn't hold
  const lost = useMissingMcpSecrets(installed);
  const q = query.trim().toLowerCase();
  const shown = installed.filter((sv) => {
    const entry = MCP_CATALOG.find((e) => e.id === sv.name);
    return !q || sv.name.toLowerCase().includes(q) || (entry?.name ?? "").toLowerCase().includes(q);
  });
  if (installed.length === 0)
    return <div className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-body text-muted-foreground">{t("custom.mcp.yoursEmpty")}</div>;
  return (
    <div>
      <div className="mb-2 flex items-center">
        <div className="text-caption font-medium text-muted-foreground">
          {t("mcp.installedHeader", { n: installed.length })}
        </div>
        <Button variant="ghost" size="sm" className="ml-auto h-7 gap-1.5 text-label text-muted-foreground" onClick={onOpenSettings}>
          <Settings2 className="size-3.5" /> {t("custom.mcp.settings")}
        </Button>
      </div>
      <div className="divide-y divide-border/60 rounded-xl border border-border bg-card">
        {shown.map((sv) => {
          const entry = MCP_CATALOG.find((e) => e.id === sv.name);
          const missingEnv = Object.entries(sv.env)
            .filter(([, v]) => !v.trim())
            .map(([k]) => k);
          const lostEnv = [
            ...Object.entries(sv.env)
              .filter(([, v]) => lost.has(v))
              .map(([k]) => k),
            ...(sv.args.some((a) => lost.has(a)) ? [t("settings.mcp.args")] : []),
          ];
          return (
            <div key={sv.name} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white p-1 text-zinc-800 ring-1 ring-black/10 dark:bg-zinc-100">
                <McpLogo id={sv.name} className="size-full" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-body font-medium">{entry?.name ?? sv.name}</div>
                <div className="truncate font-mono text-caption text-muted-foreground">
                  {sv.command} {sv.args.map(shownArg).join(" ")}
                </div>
              </div>
              {mcpRetired(sv) ? (
                <span className="shrink-0 text-caption text-warn">{t("mcp.retired")}</span>
              ) : missingEnv.length > 0 ? (
                <span className="shrink-0 text-caption text-warn">{t("mcp.emptyEnv", { keys: missingEnv.join(", ") })}</span>
              ) : (
                lostEnv.length > 0 && (
                  <span className="shrink-0 text-caption text-warn">{t("mcp.lostEnv", { keys: lostEnv.join(", ") })}</span>
                )
              )}
              {entry && mcpOutdated(entry, sv) && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 gap-1.5 text-label"
                  title={t("mcp.updateTitle")}
                  onClick={() => onInstall(mcpUpdated(entry, sv))}
                >
                  <RefreshCw className="size-3" /> {t("mcp.update")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-muted-foreground hover:text-destructive"
                title={t("mcp.remove")}
                aria-label={t("mcp.remove")}
                onClick={() => void remove(sv.name)}
              >
                <Trash2 />
              </Button>
            </div>
          );
        })}
        {shown.length === 0 && (
          <div className="py-8 text-center text-body text-muted-foreground">{t("mcp.noMatch", { q: query })}</div>
        )}
      </div>
    </div>
  );
}

/** "Discover": the directory, the browser group first while nothing is searched
 *  or picked; a category chip (CustomizePage) narrows it to that category. */
export function McpDiscover({ installed, onInstall, onRemove, query, entry }: Props & { entry?: string }) {
  const t = useT();
  const [expandedId, setExpandedId] = useState<string | null>(entry ?? null);
  const remove = useRemove(onRemove);
  const names = new Set(installed.map((s) => s.name));
  const q = query.trim().toLowerCase();
  const matches = MCP_CATALOG.filter(
    (e) =>
      (!q || e.name.toLowerCase().includes(q) || e.desc.toLowerCase().includes(q) || mcpDesc(e, t).toLowerCase().includes(q))
  );
  // the featured group sits above the rest while nothing is searched; a
  // search lists every match in one place
  const featured = !q;
  const browser = featured ? matches.filter((e) => e.group === "browser") : [];
  const list = featured ? matches.filter((e) => e.group !== "browser") : matches;
  const card = (e: McpEntry) => (
    <EntryCard
      key={e.id}
      e={e}
      isIn={names.has(e.id)}
      expanded={expandedId === e.id}
      arrive={e.id === entry}
      onExpand={setExpandedId}
      onInstall={onInstall}
      onRemove={(name) => void remove(name)}
    />
  );
  return (
    <div className="space-y-5">
      {browser.length > 0 && (
        <section aria-labelledby="mcp-browser-title" className="custom-banner rounded-2xl border border-border p-5">
          <div className="flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" />
            <h2 id="mcp-browser-title" className="text-body font-semibold">
              {t("mcp.browser.title")}
            </h2>
          </div>
          <p className="mt-1.5 max-w-2xl text-label leading-snug text-muted-foreground">{t("mcp.browser.lead")}</p>
          <div className="mt-3 grid grid-cols-1 gap-3 @2xl/custom:grid-cols-2">{browser.map(card)}</div>
        </section>
      )}
      <div className="grid grid-cols-1 gap-3 @2xl/custom:grid-cols-2">
        {list.map(card)}
        {list.length === 0 && browser.length === 0 && (
          <div className="col-span-full py-12 text-center text-body text-muted-foreground">{t("mcp.noMatch", { q: query })}</div>
        )}
      </div>
    </div>
  );
}
