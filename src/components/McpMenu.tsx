import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Blocks, Plug, Plus, Search } from "lucide-react";
import { api, type McpServer } from "../api";
import { useT } from "../i18n";
import { MCP_CATALOG, mcpToServer, type McpEntry } from "../mcp-catalog";
import { McpLogo } from "../mcp-logos";
import { useMissingMcpSecrets } from "@/hooks/useMissingMcpSecrets";
import { mcpEntryOf, mcpKeyMissing, mcpNeeds, mcpOffers, reaches } from "@/lib/mcp-access";
import { composing } from "@/lib/ime";
import { cn } from "@/lib/utils";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";

// The + menu's "MCP servers" (owner, 2026-12-28, approved draft): the person's own
// servers with a switch each, then the well-known ones ready to add, a search over
// the whole directory and the way to Customize. In the chat and on the start view;
// a session window writes no settings, so it only shows them.

/** what the main window does with a row; absent where settings aren't written */
export interface McpMenuActions {
  /** on or off for one account, from its next message */
  toggle: (name: string, profileId: string, on: boolean) => void;
  add: (server: McpServer) => void;
  /** Customize → MCP servers; `entry` = that server's card in the directory */
  manage: (entry?: string) => void;
  /** Settings → MCP, where a missing key is typed */
  addKey: (name: string) => void;
}

/** the programs these servers start that this computer doesn't have; asked when
 *  the + menu opens, so the side menu has its answer when it is drawn */
function useMissingPrograms(commands: string[]): ReadonlySet<string> {
  const key = [...new Set(commands.map((c) => c.trim()).filter(Boolean))].sort().join("\n");
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!key) return;
    let live = true;
    api
      .mcpMissingPrograms(key.split("\n"))
      .then((m) => live && setMissing(new Set(m)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  return missing;
}

/** a row's switch: the whole row is the control, this shows its state */
const RowSwitch = ({ on }: { on: boolean }) => (
  <span aria-hidden className={cn("relative h-4 w-7 shrink-0 rounded-full transition-colors", on ? "bg-foreground" : "bg-foreground/15")}>
    <span
      className={cn(
        "absolute left-0.5 top-0.5 size-3 rounded-full transition-[transform,background-color]",
        on ? "translate-x-3 bg-background" : "bg-muted-foreground"
      )}
    />
  </span>
);

const ASIDE = "shrink-0 text-caption";

export function McpMenu({
  servers,
  profileId,
  actions,
  onReadOnly,
}: {
  /** every server in settings; the ones off for this account show as off */
  servers: readonly McpServer[] | undefined;
  /** the session's account */
  profileId: string;
  actions?: McpMenuActions;
  /** a press on a row where nothing can be changed (a session window) */
  onReadOnly?: () => void;
}) {
  const t = useT();
  const all = [...(servers ?? [])];
  const lost = useMissingMcpSecrets(all);
  const missing = useMissingPrograms([...all, ...(actions ? MCP_CATALOG : [])].map((s) => s.command));
  const broken = all.filter((s) => reaches(s, profileId) && mcpKeyMissing(s, lost)).length;
  const on = all.filter((s) => reaches(s, profileId)).length - broken;
  // nothing to show and nothing to add
  if (!actions && all.length === 0) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="plus-mcp" className="whitespace-nowrap [&>svg:last-child]:ml-0">
        <Plug /> {t("composer.mcp")}
        {/* room for the count at any number: a switch must not widen the menu */}
        <span className={cn("ml-auto min-w-16 pl-3 text-right text-caption tabular-nums", broken ? "text-warn" : "text-muted-foreground")}>
          {broken ? t(broken === 1 ? "composer.mcp.keyMissing.one" : "composer.mcp.keyMissing.many", { n: broken }) : on ? t("composer.mcp.on", { n: on }) : ""}
        </span>
      </DropdownMenuSubTrigger>
      <McpMenuContent servers={all} profileId={profileId} lost={lost} missing={missing} actions={actions} onReadOnly={onReadOnly} />
    </DropdownMenuSub>
  );
}

function McpMenuContent(props: Parameters<typeof McpList>[0]) {
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <DropdownMenuSubContent
      // a small window has less room than it wants beside the + menu
      className="flex w-max min-w-[min(15rem,var(--radix-dropdown-menu-content-available-width))] max-w-[min(18rem,var(--radix-dropdown-menu-content-available-width))] flex-col overflow-hidden p-0"
      collisionPadding={8}
      // letters and Backspace belong to the search wherever the pointer left the
      // highlight (the menu itself would jump between rows by their first letter);
      // ↑ on the first row goes back to it
      onKeyDownCapture={(e) => {
        const el = searchRef.current;
        if (!el || e.target === el || [e.metaKey, e.ctrlKey, e.altKey].some(Boolean)) return;
        const up = e.key === "ArrowUp" && e.target === e.currentTarget.querySelector("[role^=menuitem]");
        if (!up && e.key !== "Backspace" && (e.key.length !== 1 || e.key === " ")) return;
        el.focus();
        e.stopPropagation();
        if (up) e.preventDefault();
      }}
    >
      <McpList {...props} searchRef={searchRef} />
    </DropdownMenuSubContent>
  );
}

/** mounted while the side menu is open: its order and its search start fresh each time */
function McpList({
  servers,
  profileId,
  lost,
  missing,
  actions,
  onReadOnly,
  searchRef,
}: {
  servers: McpServer[];
  profileId: string;
  lost: ReadonlySet<string>;
  /** programs this computer doesn't have */
  missing: ReadonlySet<string>;
  actions?: McpMenuActions;
  onReadOnly?: () => void;
  searchRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  // what was the person's own when the menu opened: a server added now turns into
  // a switch where it stands, no row moves under the pointer
  const [first] = useState(() => servers.map((s) => s.name));
  const own = new Map(servers.map((s) => [s.name, s]));
  const q = query.trim().toLowerCase();
  const top = first
    .flatMap((n) => own.get(n) ?? [])
    .filter((s) => !q || s.name.toLowerCase().includes(q) || (mcpEntryOf(s)?.name.toLowerCase().includes(q) ?? false));
  const offers = actions ? mcpOffers(first.map((name) => ({ name })), query) : [];

  // the width it opened with is kept from the first press or letter on, and the
  // height while it is searched: neither a switch nor the search box moves
  // under the pointer
  const listRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const keepSize = () => {
    const el = listRef.current;
    if (el) setSize((was) => was ?? { width: el.offsetWidth, height: el.offsetHeight });
  };
  useEffect(() => {
    // after the menu's own focus: the caret waits in the search
    const id = requestAnimationFrame(() => searchRef?.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [searchRef]);

  const needs = (command: string): string | null => {
    const c = command.trim();
    if (!missing.has(c)) return null;
    if (c === "npx" || c === "node") return t("composer.mcp.needsNode");
    if (c === "uvx" || c === "uv") return t("composer.mcp.needsUv");
    return t("composer.mcp.notFound");
  };

  const ownRow = (s: McpServer) => {
    const on = reaches(s, profileId);
    const name = mcpEntryOf(s)?.name ?? s.name;
    // on or off: without its key it can't be used, so the key comes first
    const noKey = mcpKeyMissing(s, lost);
    const program = on && !noKey ? needs(s.command) : null;
    return (
      <DropdownMenuItem
        key={s.name}
        role={noKey ? "menuitem" : "menuitemcheckbox"}
        aria-checked={noKey ? undefined : on}
        aria-description={noKey || !actions ? undefined : t("composer.mcp.switchTip")}
        onSelect={(e) => {
          if (!actions) {
            e.preventDefault();
            return onReadOnly?.();
          }
          if (noKey) return actions.addKey(s.name);
          e.preventDefault();
          keepSize();
          actions.toggle(s.name, profileId, !on);
        }}
      >
        <McpLogo id={s.name} onTheme className={cn("size-4 text-foreground", !on && "opacity-45 grayscale")} />
        <span className={cn("min-w-0 flex-1 truncate", !on && "text-muted-foreground")}>{name}</span>
        {program && <span className={cn(ASIDE, "text-warn")}>{program}</span>}
        {noKey && !actions ? (
          <span className={cn(ASIDE, "text-warn")}>{t("composer.mcp.key")}</span>
        ) : noKey ? (
          <span className={cn(ASIDE, "rounded-md border border-border bg-background px-1.5")}>{t("composer.mcp.addKey")}</span>
        ) : (
          <RowSwitch on={on} />
        )}
      </DropdownMenuItem>
    );
  };

  const offerRow = (e: McpEntry) => {
    const added = own.get(e.id);
    if (added) return ownRow(added);
    const need = mcpNeeds(e);
    const program = needs(e.command);
    const form = need === "key" || need === "setup";
    return (
      <DropdownMenuItem
        key={e.id}
        aria-label={[form ? e.name : t("composer.mcp.add", { name: e.name }), program ?? (need && t(`composer.mcp.${need}`))].filter(Boolean).join(", ")}
        onSelect={(ev) => {
          // a key is typed on the server's card in the directory
          if (form) return actions?.manage(e.id);
          ev.preventDefault();
          keepSize();
          actions?.add(mcpToServer(e));
        }}
      >
        <McpLogo id={e.id} onTheme className="size-4 text-foreground" />
        <span className="min-w-0 flex-1 truncate">{e.name}</span>
        {program ? (
          <span className={cn(ASIDE, "text-warn")}>{program}</span>
        ) : (
          need && <span className={cn(ASIDE, "text-muted-foreground")}>{t(`composer.mcp.${need}`)}</span>
        )}
        <span className="grid w-7 shrink-0 place-items-center">{form ? <ArrowUpRight className="size-3.5" /> : <Plus className="size-3.5" />}</span>
      </DropdownMenuItem>
    );
  };

  return (
    <>
      {actions && (
        <label className="flex shrink-0 items-center gap-2.5 border-b border-border px-4 py-2">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => {
              keepSize(); // before the first letter filters anything
              setQuery(e.target.value);
            }}
            placeholder={t("composer.mcp.search")}
            aria-label={t("composer.mcp.search")}
            spellCheck={false}
            autoComplete="off"
            className="h-5 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground"
            onKeyDown={(e) => {
              if (composing(e)) return e.stopPropagation();
              // Esc and Tab are the menu's; ← on an empty search closes the side menu
              if (e.key === "Escape" || e.key === "Tab" || (e.key === "ArrowLeft" && !query)) return;
              e.stopPropagation();
              // into the rows; Enter only goes there too, so nothing changes unseen
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                listRef.current?.querySelector<HTMLElement>("[role^=menuitem]")?.focus();
              }
            }}
          />
        </label>
      )}
      <div ref={listRef} style={size && { width: size.width, height: q ? size.height : undefined }} className="max-h-72 min-h-0 overflow-y-auto overscroll-contain p-1.5">
        {top.map(ownRow)}
        {top.length > 0 && offers.length > 0 && <DropdownMenuSeparator />}
        {offers.map(offerRow)}
        {top.length + offers.length === 0 && <div className="px-2.5 py-1.5 text-body text-muted-foreground">{t("composer.mcp.none")}</div>}
      </div>
      {actions && (
        <div className="shrink-0 border-t border-border p-1.5">
          <DropdownMenuItem onSelect={() => actions.manage()}>
            <Blocks />
            <span className="flex-1">{t("composer.mcp.manage")}</span>
            <span className="grid w-7 shrink-0 place-items-center">
              <ArrowUpRight className="size-3.5" />
            </span>
          </DropdownMenuItem>
        </div>
      )}
    </>
  );
}
