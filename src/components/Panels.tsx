import { useEffect, useMemo, useRef } from "react";
import { Columns2, Eraser, Play, Plus, RotateCcw, Settings2, SquareTerminal, Trash2 } from "lucide-react";
import type { CustomCli, Profile, QuickAction, Session, ToolPaths } from "../api";
import { cliLabel, cliLine, enabledClis } from "@/lib/custom-cli";
import { useT } from "../i18n";
import { FileTree, RefreshButton, sessionChanges, useTreeRefresh } from "./FileTree";
import { OpenInMenu } from "./OpenInMenu";
import { useOpenTargets } from "@/lib/open-in";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ICON_BTN_SM } from "@/lib/chrome";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "./Sidebar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { altModKey } from "@/lib/platform";
import { actionLabel } from "@/lib/quick-actions";
import { providerName } from "../providers";
import { accountDetail, accountLine } from "@/lib/account-name";
import {
  accountTermLabel,
  attachTerminal,
  clearTerminal,
  closeTerminal,
  focusTerminal,
  newTerminal,
  openFirstTerminal,
  resizeTerminal,
  restartTerminal,
  selectTerminal,
  splitTerminal,
  terminalAccount,
  terminalCustom,
  terminalAccounts,
  terminalNumber,
  useSessionTerminals,
  useTerminal,
} from "@/lib/terminals";

/** The Files panel: the session folder's tree — the same entries and change
 *  letters as the editor's explorer; a file opens in the editor. */
export function FilesPanel({ session, onOpenFile }: { session: Session; onOpenFile: (path: string) => void }) {
  const tree = useTreeRefresh();
  const changes = useMemo(() => sessionChanges(session), [session]);
  const openTargets = useOpenTargets();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 pl-4 pr-2">
        <span className="min-w-0 truncate font-mono text-caption text-muted-foreground" title={session.workdir}>
          {session.workdir}
        </span>
        <div className="flex shrink-0 items-center">
          {/* the folder in VS Code / Grok Build / Zed / a terminal (only the installed ones) */}
          <OpenInMenu path={session.workdir} targets={openTargets} />
          <RefreshButton busy={tree.busy} onClick={tree.refresh} className={ICON_BTN_SM} />
        </div>
      </div>
      <ScrollArea fit className="min-h-0 flex-1 px-1">
        {/* keyed by folder: another session's tree must not show under this root */}
        <FileTree
          key={session.workdir}
          root={session.workdir}
          gen={tree.gen}
          onListed={tree.onListed}
          changes={changes}
          onFile={onOpenFile}
        />
      </ScrollArea>
    </div>
  );
}

/** The session's shells on real terminals (lib/terminals: the shells and
 *  their xterm views survive moves between docks — this only borrows the
 *  one on screen). + opens another shell, the trash ends the one shown. */
/** One shell on screen. The rec's xterm host is borrowed while mounted
 *  (`attachTerminal`), refitted when the pane changes size; a click or focus
 *  inside makes it the active pane of a split. */
function TermPane({
  id,
  workdir,
  split,
  first,
  active,
  onFocus,
}: {
  id: string;
  workdir: string;
  split: boolean;
  first: boolean;
  active: boolean;
  onFocus: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const detach = attachTerminal(id, workdir, el);
    // dock resizes, window resizes, a tab coming back into view, the split
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => resizeTerminal(id));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      detach();
    };
  }, [id, workdir]);
  return (
    /* data-terminal: the app's global Ctrl shortcuts leave keys typed
      here to the shell (lib/platform inTerminal) */
    <div
      ref={box}
      data-terminal
      data-active={active || undefined}
      onMouseDown={onFocus}
      onFocusCapture={onFocus}
      className={cn(
        "relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background pb-1 pl-4",
        // the second pane is set off by a hairline: under the first, or beside it
        split && !first && "border-t border-border @md/term:border-l @md/term:border-t-0",
        // which half the keys go to: a thin accent bar on its edge
        split && active && "shadow-[inset_2px_0_0_var(--ring)]"
      )}
    />
  );
}

export function TerminalPanel({
  session,
  visible,
  actions = [],
  onRunAction,
  onEditActions,
  profiles = [],
  tools = {},
  customClis = [],
  onEditClis,
}: {
  session: Session;
  visible: boolean;
  /** quick actions (Settings → Shortcuts): the ▶ menu */
  actions?: QuickAction[];
  onRunAction?: (a: QuickAction) => void;
  onEditActions?: () => void;
  /** the accounts and installed CLIs: the "+" menu starts an account's own
   *  CLI (its interactive UI) as that account */
  profiles?: Profile[];
  tools?: ToolPaths;
  /** Settings → Custom CLIs that are switched on: the "+" menu starts one as typed by hand */
  customClis?: CustomCli[];
  onEditClis?: () => void;
}) {
  const t = useT();
  const sid = session.id;
  const list = useSessionTerminals(sid);
  const id = list.active;
  const term = useTerminal(id ?? "");
  // split: the two shells on screen (left/top first), else just the active one
  const panes = list.pair ?? (id ? [id] : []);

  // the first time the panel shows: one shell to start with
  useEffect(() => {
    openFirstTerminal(sid, session.workdir);
  }, [sid, session.workdir]);

  // brought into view (its tab picked): take the keyboard — but not on
  // mount, or opening a session would pull focus from the composer
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisible.current && id) focusTerminal(id);
    wasVisible.current = visible;
  }, [visible, id]);

  const open = () => focusTerminal(newTerminal(sid, session.workdir));
  const accountList = terminalAccounts(profiles, tools);
  const openAccount = (p: Profile) =>
    focusTerminal(newTerminal(sid, session.workdir, { profileId: p.id, provider: p.provider, label: p.label, account_hint: p.account_hint }));
  // an account's terminal says whose it is, even when it is the only one
  const shownAccount = id ? (terminalAccount(id) ?? terminalCustom(id)) : null;
  const cliList = enabledClis(customClis);
  const openCustom = (c: CustomCli) =>
    focusTerminal(newTerminal(sid, session.workdir, undefined, { cliId: c.id, name: cliLabel(c) }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 pl-4 pr-2">
        {list.ids.length > 1 || shownAccount ? (
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" role="tablist">
            {list.ids.map((x) => (
              <button
                key={x}
                type="button"
                role="tab"
                aria-selected={x === id}
                data-onscreen={list.pair?.includes(x) || undefined}
                onClick={() => {
                  selectTerminal(sid, x);
                  focusTerminal(x);
                }}
                className={cn(
                  "flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-caption text-muted-foreground transition-colors hover:text-foreground",
                  // the other half of a split is on screen too: a lighter mark
                  list.pair?.includes(x) && x !== id && "bg-accent/50 text-foreground/80",
                  x === id && "bg-accent text-foreground"
                )}
              >
                {terminalCustom(x) ? (
                  <>
                    <SquareTerminal className="size-3 opacity-80" />
                    <span className="max-w-32 truncate">{terminalCustom(x)!.name}</span>
                  </>
                ) : terminalAccount(x) ? (
                  <>
                    <ProviderLogo provider={terminalAccount(x)!.provider} className="size-3 shrink-0" />
                    <span className="max-w-32 truncate">{accountTermLabel(terminalAccount(x)!, accountList)}</span>
                  </>
                ) : (
                  <>
                    <SquareTerminal className="size-3 opacity-80" />
                    {terminalNumber(x)}
                  </>
                )}
              </button>
            ))}
          </div>
        ) : (
          <span className="min-w-0 flex-1 truncate font-mono text-caption text-muted-foreground" title={session.workdir}>
            {id && term.dead ? t("panel.term.stopped") : session.workdir}
          </span>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          {onRunAction && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={ICON_BTN_SM} aria-label={t("ws.qa.menu")} title={t("ws.qa.menu")}>
                  <Play />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-52">
                {actions.length === 0 && (
                  <div className="px-2 py-1.5 text-label text-muted-foreground">{t("ws.qa.none")}</div>
                )}
                {actions.map((a, i) => (
                  <DropdownMenuItem key={`${i}:${a.command}`} onSelect={() => onRunAction(a)} title={a.command}>
                    <Play className="opacity-70" />
                    <span className="min-w-0 flex-1 truncate">{actionLabel(a)}</span>
                    {i < 9 && <DropdownMenuShortcut>{altModKey(String(i + 1))}</DropdownMenuShortcut>}
                  </DropdownMenuItem>
                ))}
                {onEditActions && (
                  <>
                    {actions.length > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuItem onSelect={onEditActions}>
                      <Settings2 className="opacity-70" />
                      {t("ws.qa.editAll")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {accountList.length > 0 || cliList.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className={ICON_BTN_SM} aria-label={t("ws.term.new")} title={t("ws.term.new")}>
                  <Plus />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-56">
                <DropdownMenuItem onSelect={open}>
                  <SquareTerminal className="opacity-70" />
                  {t("ws.term.new")}
                </DropdownMenuItem>
                {accountList.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>
                      {t("ws.term.accounts")}
                    </DropdownMenuLabel>
                  </>
                )}
                {accountList.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    onSelect={() => openAccount(p)}
                    title={t("ws.term.accountTip", { name: providerName(p.provider), account: accountLine(p, accountList) })}
                  >
                    <ProviderLogo provider={p.provider} className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{accountTermLabel(p, accountList)}</span>
                    {accountDetail(p, accountList) && <span className="max-w-28 truncate text-caption text-muted-foreground">{accountDetail(p, accountList)}</span>}
                  </DropdownMenuItem>
                ))}
                {cliList.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>
                      {t("ws.term.custom")}
                    </DropdownMenuLabel>
                    {cliList.map((c) => (
                      <DropdownMenuItem key={c.id} onSelect={() => openCustom(c)} title={t("ws.term.customTip", { command: cliLine(c) })}>
                        <SquareTerminal className="opacity-70" />
                        <span className="min-w-0 flex-1 truncate">{cliLabel(c)}</span>
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
                {onEditClis && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={onEditClis}>
                      <Settings2 className="opacity-70" />
                      {t("ws.cli.editAll")}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <button type="button" className={ICON_BTN_SM} aria-label={t("ws.term.new")} title={t("ws.term.new")} onClick={open}>
              <Plus />
            </button>
          )}
          {id && (
            <button
              type="button"
              className={cn(ICON_BTN_SM, list.pair && "bg-accent text-foreground")}
              aria-pressed={!!list.pair}
              aria-label={list.pair ? t("ws.term.unsplit") : t("ws.term.split")}
              title={list.pair ? t("ws.term.unsplit") : t("ws.term.split")}
              onClick={() => {
                const made = splitTerminal(sid, session.workdir);
                if (made) focusTerminal(made);
              }}
            >
              <Columns2 />
            </button>
          )}
          {id && (
            <>
              <button type="button" className={ICON_BTN_SM} aria-label={t("ws.term.clear")} title={t("ws.term.clear")} onClick={() => clearTerminal(id)}>
                <Eraser />
              </button>
              <button
                type="button"
                className={ICON_BTN_SM}
                aria-label={t("ws.term.restart")}
                title={t("ws.term.restart")}
                onClick={() => {
                  restartTerminal(id, session.workdir);
                  focusTerminal(id);
                }}
              >
                <RotateCcw />
              </button>
              <button type="button" className={ICON_BTN_SM} aria-label={t("ws.term.kill")} title={t("ws.term.kill")} onClick={() => closeTerminal(id)}>
                <Trash2 />
              </button>
            </>
          )}
        </div>
      </div>
      {panes.length ? (
        // side by side where the panel is wide, one above the other where it
        // is narrow (a right dock)
        <div className="@container/term flex min-h-0 flex-1">
          <div className="flex min-h-0 flex-1 flex-col @md/term:flex-row">
            {panes.map((x, i) => (
              <TermPane
                key={x}
                id={x}
                workdir={session.workdir}
                split={panes.length > 1}
                first={i === 0}
                active={x === id}
                onFocus={() => selectTerminal(sid, x)}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-label text-muted-foreground">
          {t("ws.term.none")}
          <Button variant="outline" size="sm" className="h-7 text-label" onClick={open}>
            <Plus className="size-3.5" /> {t("ws.term.new")}
          </Button>
        </div>
      )}
    </div>
  );
}
