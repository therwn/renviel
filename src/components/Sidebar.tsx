import { accountDetail, accountName as shownName, isAutoLabel, signInText, uniqueAccountName } from "@/lib/account-name";
import { loginEndText, loginEndsIn } from "@/lib/login-expiry";
import { ElementType, Fragment, forwardRef, memo, useEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { openWhatsNew } from "./WhatsNewDialog";
import { stepLabel } from "@/lib/tool-label";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  ChartPie,
  CalendarClock,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  Pencil,
  Pin,
  TriangleAlert,
  Plus,
  SlidersHorizontal,
  SquareDashed,
  SquareTerminal,
  Trash2,
  GitBranch,
  GitFork,
  Blocks,
  UserRound,
  ChevronUp,
  CircleHelp,
  Bug,
  Globe,
  Info,
  Languages,
  LogIn,
  LogOut,
  Megaphone,
  Settings as SettingsIcon,
  ChevronDown,
  MessagesSquare,
  House,
  Search,
  ListFilter,
  PanelLeft,
  Sparkles,
  Network,
  Puzzle,
  Palette,
  Smile,
  KeyRound,
  Cpu,
  HardDrive,
  Database,
  X,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { createPortal } from "react-dom";
import {
  type AccountInfo,
  api,
  confirmDialog,
  Profile,
  ProjectMeta,
  Provider,
  Session,
  SessionSummary,
  TerminalSession,
  SessionInfo,
  Settings,
  SubagentItem,
  pickDir,
} from "../api";
import { legalUrl, LINKS, reportIssueUrl, websiteUrl } from "../lib/links";
import { CARD_BAR_H, ICON_BTN, NAV_COUNT } from "../lib/chrome";
import { API_KEY_ONLY, PROVIDERS, autoProfileLabel, providerName } from "../providers";
import { McpLogo } from "../mcp-logos";
import { cn } from "@/lib/utils";
import { enterKey } from "@/lib/ime";
import { openSubagent } from "@/lib/subagent-thread";
import { baseName, modKey } from "@/lib/platform";
import { forkTitle, sessionTitle } from "@/lib/session-title";
import { dropEmptyKey, useBindingLabel } from "@/lib/binding-hints";
import { useRunningTurns } from "@/lib/running-turns";
import { admit, heldAgents, heldSessions, holdWhileMoving, twoLines, type HeldList, type RowPlace } from "@/lib/list-hold";
import { DATE_ORDER, GROUPINGS, STATUS_ORDER, dateGroup, foldOld, groupBy, loadGrouping, loadListView, saveGrouping, saveListView, secondLine, statusGroup, type Grouping, type ListView, type SecondLine } from "@/lib/sidebar-list";
import { LANG_CHOICE, currentLang, useT, type I18nKey } from "../i18n";
import { RailFlyout, FlyoutHead, FlyoutRow, RailCount } from "./RailFlyout";
import { MyAvatarRail } from "./MyAvatar";
import type { BriefItem, BriefTarget } from "@/lib/brief";
import type { LioNotices } from "../hooks/useLioNotice";
import { QuotaLine } from "./AccountQuota";
import type { SettingsCat } from "./SettingsModal";

/** a flyout head's small icon button */
const FLYOUT_ICON =
  "grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4";
import { lastActivity, sessionProviders, shortAgo, spaceEntries } from "@/lib/session-row";
import { isScratch } from "@/lib/scratch";
import { CONTEXT_KIT, DROPDOWN_KIT, SessionMenuItems, menuKeys, type MenuKit, type SessionMenuActions } from "./SessionMenu";
import { useOpenTargets } from "@/lib/open-in";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import ProjectDialog from "./ProjectDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useSidebar } from "@/components/ui/sidebar";
import { NO_CHOICE, WorktreeOptionsFields, type WorktreeChoice } from "./WorktreeOptions";
import { personOptions, type WorktreeOptions } from "../lib/worktree-options";
// the marks live in ProviderLogo.tsx; re-exported for the files that import them from here
import { ProviderLogo } from "./ProviderLogo";
export { ProviderLogo };
import FolderAccountDialog from "./FolderAccountDialog";
import { folderAccount, sameDir, withFolderAccount, withProjectMeta } from "../lib/folder-account";
import { startMissing } from "../lib/new-session";
import { byFolder, chatAccount, chatKey, chatRows, chatsOf, listedDirs, quietProjects, stillTaken, withListed } from "../lib/projects";
import { useTerminalChats } from "../lib/use-terminal-chats";
import { TerminalRows } from "./TerminalRows";
import { AttentionBadge, AttentionPill, SubagentMark, attentionLabel } from "./AttentionBadge";
import { IDLE, attentionCounts, type Attention } from "../lib/attention";
import { Checkbox } from "@/components/ui/checkbox";
import { clock as autoClock } from "@/lib/automation-clock";
import { groupDefaultOpen, groupOpen, loadGroups, saveGroups, toggleGroupState, type GroupState } from "../lib/sidebar-groups";

/** how many accounts the rail shows before "+N" (owner, 2026-11-26) */
const RAIL_ACCOUNTS = 3;

/** the sidebar group ("space") a session belongs to: a worktree session sits
 *  under its repository, not its worktree folder */
const spaceOf = (s: SessionInfo) => s.worktree?.repo ?? s.workdir;
/** the list's width until the person drags its edge (owner, 2026-11-30: 208 cut titles at 12–14 letters) */
export const LIST_W = 272;
/** what the sidebar lists under spaces: not pinned, not archived, not in a "no project" folder */
const inSpaces = (s: SessionSummary) => !s.pinned && !s.archived_at && !isScratch(s.workdir);
interface Props {
  profiles: Profile[];
  sessions: SessionSummary[];
  activeId: string | null;
  /** the sessions beside the one on screen (App's panes) */
  beside?: readonly string[];
  /** per session: what wants the person's attention (lib/attention.ts) */
  attention?: ReadonlyMap<string, Attention>;
  /** the footer chip: open the session that wants a look most */
  /** sessions a scheduled task's run made (the inbox): gathered under one
   *  folded node per space while nothing about them needs a look */
  runSessions?: ReadonlySet<string>;
  /** the daily brief (lib/brief.ts): the avatar's flyout shows it under "Today" */
  brief?: readonly BriefItem[];
  /** the avatar's balloon and the lines behind its "more" (lib/lio-notice.ts) */
  lio?: LioNotices;
  lioMore?: readonly BriefItem[];
  onBriefOpen?: (target: BriefTarget) => void;
  /** opens the sign-in screen */
  onSignIn?: () => void;
  /** the waiting update's card (App passes it: a session window must not load the update store) */
  updateCard?: React.ReactNode;
  /** an update waiting for a click (its version), else null: while the card
   *  is off screen the rail's Settings wears a dot */
  updateReady?: string | null;
  settings: Settings | null;
  onSaveSettings: (s: Settings) => void | Promise<void>;
  /** the scheduled tasks' rail button: the page on screen, unread runs, nothing set up yet */
  scheduled?: {
    open: boolean;
    unread: number;
    empty: boolean;
    onOpen: () => void;
    /** the rail's hover panel: the latest results and the tasks (App reads them
     *  from the automations controller) */
    preview?: {
      runs: { id: string; name: string; status: string; at: number; read: boolean; sessionId: string | null }[];
      tasks: { id: string; name: string; enabled: boolean; next: number | null }[];
    };
  };
  /** ⌘K: the command palette (the rail's search) */
  onSearch?: () => void;
  /** where the rail starts (under the lights' strip on macOS) and what sits
   *  on its top (the list toggle where there is no strip: Windows) */
  railTop?: number;
  railHead?: ReactNode;
  /** the list's width (the person drags its edge) */
  listWidth?: number;
  /** lays the rail and the list out (App): the list is null while it is closed (⌘B) */
  children: (parts: { rail: ReactNode; list: ReactNode | null }) => ReactNode;
  /** opens Customize (skills + MCP servers) on a tab */
  onOpenCustomize: (tab: "skills" | "mcp" | "plugins", view: "yours" | "discover") => void;
  /** Customize is on screen: its row shows as selected, like Scheduled tasks' */
  customizeOpen?: boolean;
  /** the page over the chat, if any (owner, 2026-11-27): the rail marks it,
   *  and Sessions leaves it for the list */
  page?: "settings" | "customize" | "scheduled" | "compare" | null;
  /** Home: closes the page on screen, back to the chat or the start view */
  onHome?: () => void;
  onSelect: (id: string) => void;
  /** the sessions that have a window of their own (marked on their row), and the
   *  menu item that opens one (or brings it to the front) */
  windowed?: ReadonlySet<string>;
  onOpenWindow?: (id: string) => void;
  /** a second session beside the one on screen (Alt-click on a row does it too) */
  onOpenBeside?: (id: string) => void;
  /** a press on a session row: dragged onto the main area's right half it
   *  opens beside (App's useSplitDrag; a press that doesn't move is a click) */
  onRowDragStart?: (id: string, title: string, e: React.PointerEvent) => void;
  /** the subagents a session's running turn split into, drawn as rows under it */
  subagents?: Readonly<Record<string, SubagentItem[]>>;
  /** may resolve to the session it made (null: it failed) */
  /** `choice` = the base and branch name the dialog picked for "Work on its own branch" */
  /** `draft` = the new session's message box (a renviel://new link's prompt; never sent);
   *  `send` = the first message the person typed in the dialog, sent on Start */
  onCreate: (
    profileId: string,
    workdir: string,
    opts?: { worktree?: boolean; choice?: WorktreeOptions; draft?: string; send?: string; background?: boolean }
  ) => void | Promise<Session | null | void>;
  /** New session: App shows its start view (StartView.tsx), with a folder a
   *  door fills in */
  onNewSession?: (prefill?: { workdir?: string; worktree?: boolean }) => void;
  /** continue a conversation started in a terminal (Claude Code, Codex) */
  onImportTerminal?: () => void;
  /** a project's terminal chat (TerminalRows): brought in and shown; false = it wasn't */
  onOpenTerminalChat?: (chat: TerminalSession, account: Profile | null) => Promise<boolean>;
  onDelete: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  /** pin/unpin a session into the sidebar's Pinned group */
  onPinSession?: (id: string, pinned: boolean) => void;
  /** archive a session, or bring it back */
  onArchiveSession?: (id: string, archived: boolean) => void;
  /** "Mark as unread" (lib/attention.ts: a still dot until the session is opened) */
  onMarkUnread?: (id: string) => void;
  /** fork the session from its message `idx` (App forkAt) */
  onFork?: (id: string, idx: number) => void;
  /** "Suggest notes from this session" in a row's menu (App notesActionFor) */
  notesAction?: (s: SessionSummary) => SessionMenuActions["suggestNotes"];
  /** the sessions with a turn running (App runningIds): no Fork for them */
  runningIds?: ReadonlySet<string>;
  /** an account signs in again (SignInDialog) */
  onLogin: (id: string) => void;
  onAddAccount: () => void;
  /** the custom-endpoint form for an account (the row's menu) */
  onEndpoint: (id: string, isNew: boolean) => void;
  onDeleteProfile: (id: string) => Promise<void>;
  onRenameProfile: (id: string, label: string) => void;
  onShowUsage: (id: string) => void;
  /** the Renviel account the profile row at the bottom shows (undefined while
   *  it loads, null signed out) */
  account?: AccountInfo | null;
  /** signs the Renviel account out (the profile menu asks first) */
  onSignOut?: () => void;
  /** opens Settings, on a page when one is named (an MCP server row → "mcp",
   *  the profile menu → "account", its Usage → "usage") */
  onOpenSettings: (cat?: SettingsCat) => void;
  onResize: (w: string) => void;
}

/** the New session dialog's other ways in (no project, from a terminal) */
const NEW_TILE =
  "flex h-9 min-w-0 items-center justify-center gap-2 rounded-lg border border-border bg-background px-3 text-body text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

/** a row at the head of the session list (New session, Search) */
const LIST_ACTION =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-body text-sidebar-foreground hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";


const PROVIDER_GROUPS: { id: Provider; name: string }[] = PROVIDERS.map(
  (s) => ({
    id: s.id,
    name: s.group,
  }),
);

/** The providers a session ran on, as small overlapping avatars: `max` of
 *  them (a sidebar row shows one so its title keeps the room), then "+N"; every one of them (with its name) on hover.
 *  `tile` = the avatars' disc and ring, in the tone of the surface they sit on. */
export function ProviderStack({
  providers,
  tile = "bg-sidebar ring-sidebar-border",
  side = "right",
  max = 2,
}: {
  providers: Provider[];
  tile?: string;
  side?: "right" | "top";
  max?: number;
}) {
  if (!providers.length) return null;
  const shown = providers.slice(0, Math.max(1, max));
  const more = providers.length - shown.length;
  const names = providers.map((x) => providerName(x)).join(", ");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-center" role="img" aria-label={names}>
          <span className="flex -space-x-1">
            {shown.map((x) => (
              <span
                key={x}
                className={cn("grid size-4 place-items-center rounded-full ring-1", tile)}
              >
                <ProviderLogo provider={x} className="size-2.5" />
              </span>
            ))}
          </span>
          {more > 0 && (
            <span className="ml-0.5 text-caption font-medium tabular-nums text-muted-foreground">+{more}</span>
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent side={side} className="flex flex-col gap-1">
        {providers.map((x) => (
          <span key={x} className="flex items-center gap-1.5">
            <ProviderLogo provider={x} className="size-3" />
            {providerName(x)}
          </span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

/** The subagents a running turn split into, as rows under its session: a
 *  tree line, what each was asked (its step while it runs, on hover) and its
 *  mark. A click opens the session, whose chat shows the full card. */
function SubagentRows({ items, onSelect }: { items?: SubagentItem[]; onSelect: (a: SubagentItem) => void }) {
  const t = useT();
  if (!items?.length) return null;
  return (
    <li className="ml-3 list-none" role="none">
      <ul className="sb-tree flex flex-col gap-0.5" style={{ "--sb-mid": "12px", "--sb-gap": "2px" } as React.CSSProperties}>
        {items.map((a) => (
          <li key={a.id} className="sb-node">
            <button
              type="button"
              onClick={() => onSelect(a)}
              title={a.status === "running" && a.step ? `${a.description || a.name} · ${stepLabel(a.step, t)}` : a.description || a.name}
              className={cn(
                "flex h-6 w-full items-center gap-1.5 rounded-md px-2 text-left text-label transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                a.status === "done" ? "text-muted-foreground" : "text-sidebar-foreground/90",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{a.description || a.name}</span>
              <span className="flex size-4 shrink-0 items-center justify-center">
                <SubagentMark status={a.status} px={9} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** a session that has a window of its own: a small mark beside its title */
function WindowMark() {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex shrink-0 text-muted-foreground" aria-label={t("sw.row.tip")}>
          <AppWindow className="size-3" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{t("sw.row.tip")}</TooltipContent>
    </Tooltip>
  );
}

/** A rail button: 36px, its name (and shortcut) in its tip; a dot
 *  (orange: a session waits on the person, or a sign-in ends soon) or a
 *  count on its corner. A menu's trigger, too. */
const RailButton = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & { label: string; current?: boolean; dot?: boolean; count?: number; testId?: string; flyout?: boolean }
>(function RailButton({ label, current, dot, count, testId, className, children, flyout, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      // a flyout names it (RailFlyout's head): no native tooltip over it
      title={flyout ? undefined : label}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      data-testid={testId}
      className={cn(
        "relative grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent [&_svg]:size-[17px]",
        current && "bg-sidebar-accent text-foreground",
        className
      )}
      {...rest}
    >
      {children}
      {dot && <span aria-hidden className="absolute right-[5px] top-[5px] size-2 rounded-full bg-warn-dot" />}
      {count ? <RailCount n={count} /> : null}
    </button>
  );
});

/** a menu's items, built only when it opens (two menu trees per row were
 *  built on every draw) */
function MenuOf({ build }: { build: () => ReactNode }) {
  return <>{build()}</>;
}

/** One session in the list: its title on the first line with where it
 *  ran, then its state or its time; the second line says what waits, what
 *  runs or failed, else the branch and the account. `memo`: a row draws again
 *  only when what it shows changed. */
/** A project's mark (owner, 2026-11-30): its emoji, else its first letter on
 *  a tint of its colour (or of a hue its name always gets) */
/** A project's mark: the icon the person picked, else a folder — in the
 *  project's own colour when it has one, else the theme's (the accent,
 *  `--ring`; owner, 2026-12-01: it was a letter in a hue from the name). */
export function ProjectMark({ emoji, color }: { name?: string; emoji?: string | null; color?: string | null }) {
  if (emoji) return <span className="grid size-4 shrink-0 place-items-center text-label leading-none">{emoji}</span>;
  return (
    <span aria-hidden data-project-folder className="grid size-4 shrink-0 place-items-center" style={{ color: color || "var(--ring)" }}>
      <Folder className="size-3.5" fill="currentColor" fillOpacity={0.18} strokeWidth={1.75} />
    </span>
  );
}

/** A row's state at its left (owner, 2026-11-30, the approved draft): a
 *  turning ring while a turn runs, an
 *  orange dot while it waits, a red one when it failed, a dot in the text
 *  colour while a reply is unread; nothing when there is nothing to say. */
/** A fork's mark, in front of its title (a renamed fork keeps it). */
export function ForkMark({ className }: { className?: string }) {
  const t = useT();
  return <GitFork className={cn("size-3 shrink-0 text-muted-foreground", className)} role="img" aria-label={t("sidebar.fork")} data-fork-mark />;
}

export function RowState({ attention, idle }: { attention: Attention; /** what the empty place holds while there is no state to show */ idle?: React.ReactNode }) {
  const t = useT();
  const label = attentionLabel(t, attention);
  const st = attention.state;
  const body =
    st === "running" ? (
      <svg viewBox="0 0 16 16" className="size-3.5 animate-spin text-foreground motion-reduce:animate-none" aria-hidden>
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="10 40" />
      </svg>
    ) : st === "needs-you" ? (
      <span className="size-[7px] rounded-full bg-warn-dot" aria-hidden />
    ) : st === "error" ? (
      <span className="size-[7px] rounded-full bg-destructive" aria-hidden />
    ) : st === "done-unread" ? (
      <span className="size-[7px] rounded-full bg-foreground" aria-hidden />
    ) : null;
  return (
    <span className="grid size-3.5 shrink-0 place-items-center" role={body ? "img" : undefined} aria-label={body ? label : undefined} data-row-state={st}>
      {body ?? idle}
    </span>
  );
}

const SessionRow = memo(function SessionRow({
  s,
  nested,
  active,
  detail,
  attention,
  line,
  second,
  reply,
  providers,
  ago,
  windowed,
  editing,
  editTitle,
  onEditTitle,
  onEditDone,
  onSelect,
  onDragStart,
  onPeek,
  menu,
  subagents,
}: {
  s: SessionSummary;
  nested: boolean;
  active: boolean;
  /** the list's "detail" view: the chat's providers, branch and last message */
  detail: boolean;
  attention: Attention;
  line: SecondLine;
  /** the row has its second line (it comes and goes with the state, but not
   *  under the pointer: lib/list-hold.ts) */
  second: boolean;
  /** the last message, for the detail view */
  reply: string;
  providers: Provider[];
  ago: string;
  windowed: boolean;
  editing: boolean;
  editTitle: string;
  onEditTitle: (v: string) => void;
  onEditDone: (save: boolean) => void;
  onSelect: (alt: boolean) => void;
  onDragStart?: (e: React.PointerEvent) => void;
  /** the pointer rests on the row (the peek card), or left it (null) */
  onPeek: (el: HTMLElement | null) => void;
  menu: (kit: MenuKit) => ReactNode;
  subagents: ReactNode;
}) {
  const t = useT();
  const unread = attention.state === "done-unread";
  const tone = line.tone === "warn" ? "text-warn" : line.tone === "bad" ? "text-destructive" : "text-muted-foreground";
  // the detail view's line: the chat's providers, its branch, the last message
  const last = (
    <span className="col-start-2 col-end-4 mt-0.5 line-clamp-2 text-label text-muted-foreground" data-row-last>
      {providers.length > 0 && (
        <span className="mr-1.5 inline-flex translate-y-[2px] gap-[3px]" title={providers.map(providerName).join(", ")}>
          {providers.map((x) => (
            <ProviderLogo key={x} provider={x} className="size-3" />
          ))}
        </span>
      )}
      {s.worktree?.branch && (
        <span className="mr-1 rounded-sm bg-secondary px-1 py-px font-mono text-caption" title={t("sidebar.worktree", { branch: s.worktree.branch })}>
          {s.worktree.branch.replace(/^renviel\//, "")}
        </span>
      )}
      {reply}
    </span>
  );
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="group/session relative mx-2" data-session-row-wrap={s.id} onPointerEnter={(e) => onPeek(e.currentTarget)} onPointerLeave={() => onPeek(null)}>
            <button
              type="button"
              data-session-row={s.id}
              data-active={active || undefined}
              aria-current={active ? "page" : undefined}
              // a nested row (a scheduled run) keeps its time here: no room on the row
              title={nested ? `${sessionTitle(s.title, t)} · ${ago}` : undefined}
              onClick={(e) => onSelect(e.altKey)}
              onPointerDown={onDragStart}
              className={cn(
                "grid min-h-[30px] w-full min-w-0 grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-[9px] rounded-md px-2 text-left outline-none transition-colors hover:bg-sidebar-accent/70 focus-visible:ring-2 focus-visible:ring-ring",
                detail ? "pb-2 pt-[7px]" : "py-[5px]",
                active && "bg-sidebar-accent hover:bg-sidebar-accent"
              )}
            >
              {/* a fork's mark sits where the state goes, beside the title while a state shows */}
              <RowState attention={attention} idle={s.forked_from ? <ForkMark /> : undefined} />
              {editing ? (
                <Input
                  autoFocus
                  className="h-6 min-w-0 px-1 text-body"
                  value={editTitle}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => onEditTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (enterKey(e)) onEditDone(true);
                    if (e.key === "Escape") onEditDone(false);
                  }}
                  onBlur={() => onEditDone(true)}
                />
              ) : (
                <span className={cn("flex min-w-0 items-center gap-1.5 text-body", (unread || active) && "font-medium", unread && "font-semibold")}>
                  {s.forked_from && attention.state !== "idle" && <ForkMark />}
                  <span className="min-w-0 truncate">{forkTitle(s, t)}</span>
                </span>
              )}
              {/* the time; the menu's ⋯ takes its place under the pointer, the row keeps its height */}
              <span className="flex h-5 shrink-0 items-center gap-1.5 group-hover/session:invisible group-has-[:focus-visible]/session:invisible group-has-[[data-state=open]]/session:invisible">
                {windowed && <WindowMark />}
                <span className={cn("text-caption tabular-nums text-muted-foreground", nested && "sr-only")}>{ago}</span>
              </span>
              {second && <span className={cn("col-start-2 col-end-4 mt-px truncate text-label", tone)}>{line.text || "\u00a0"}</span>}
              {detail && last}
            </button>
            {/* under the pointer (or while it is open): the same menu as a right-click */}
            <div className="absolute right-1.5 top-[5px] hidden h-5 items-center group-hover/session:flex group-has-[:focus-visible]/session:flex group-has-[[data-state=open]]/session:flex">
              {/* opening it puts the peek card away: the menu sits where the card would */}
              <DropdownMenu modal={false} onOpenChange={(o) => o && onPeek(null)}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={t("sm.more")}
                    title={t("sm.more")}
                    data-row-more
                    className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground"
                  >
                    <Ellipsis className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="min-w-52"
                  onKeyDown={menuKeys}
                  // it sits inside the row's right-click area: a right-click on it
                  // would open that menu a second time
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                >
                  <MenuOf build={() => menu(DROPDOWN_KIT)} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52" onKeyDown={menuKeys}>
          <MenuOf build={() => menu(CONTEXT_KIT)} />
        </ContextMenuContent>
      </ContextMenu>
      {subagents}
    </>
  );
});

export default function AppSidebar(p: Props) {
  const t = useT();
  // the installed editors and terminals, for a session's "Open in"
  const openTargets = useOpenTargets();
  const att = (id: string): Attention => p.attention?.get(id) ?? IDLE;
  // newest first: the avatar's ties keep this order
  const byActivity = useMemo(() => [...p.sessions].sort((a, b) => lastActivity(b) - lastActivity(a)), [p.sessions]);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<string | null>(null);
  // the one-line folds that are open: a group's scheduled runs, its old sessions
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = (key: string) =>
    setOpenFolds((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // a space's "Default account…" (lib/folder-account.ts)
  const [accountDir, setAccountDir] = useState<string | null>(null);
  const settingsRef = useRef(p.settings);
  settingsRef.current = p.settings;
  /** New session: App's start view (StartView.tsx, owner 2026-11-27: it was
   *  a dialog here); a folder's doors hand it the folder */
  const openNewSession = (prefill?: { workdir?: string; worktree?: boolean }) => p.onNewSession?.(prefill);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  // Rename picked in a menu: that menu keeps the focus it would give back to its
  // trigger, so the dialog's field has it
  const renameFromMenu = useRef(false);
  const keepFocusForRename = (e: Event) => {
    if (!renameFromMenu.current) return;
    renameFromMenu.current = false;
    e.preventDefault();
  };
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  // the rows' "5m ago" moves on by itself: one tick a
  // minute (the automation clock: the dev mock can move it)
  const [clock, setClock] = useState(() => autoClock.now());
  useEffect(() => {
    const tick = () => setClock(autoClock.now());
    const id = window.setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", tick);
    };
  }, []);
  const [editSessionTitle, setEditSessionTitle] = useState("");
  // the list: open or not (⌘B, the rail's Sessions), and how it is grouped
  const { open: listOpen, toggleSidebar } = useSidebar();
  // an update is waiting but its card (at the list's foot) is off screen: the
  // list is closed or a full page covers it — the rail's Settings gets a dot
  // (owner, 2026-12-01: an update came and nothing showed)
  // (App passes the version: lib/update.ts stays out of session windows)
  const updateHidden = !!p.updateReady && (!listOpen || (!!p.page && p.page !== "compare"));
  const [grouping, setGrouping] = useState<Grouping>(loadGrouping);
  // the list keeps still under the pointer (lib/list-hold.ts): what a row's
  // place and height come from is read from the moment the pointer came
  const onScreen = (id: string) => id === p.activeId || !!p.beside?.includes(id);
  const livePlace = (s: SessionSummary): RowPlace => ({
    at: lastActivity(s),
    updated: s.updated_at,
    state: att(s.id).state,
    open: onScreen(s.id),
    run: !!p.runSessions?.has(s.id),
    reply: s.last_reply ?? "",
    agents: p.subagents?.[s.id] ?? [],
  });
  const [held, setHeld] = useState<HeldList | null>(null);
  const takeHold = useRef(() => {});
  takeHold.current = () => setHeld({ now: clock, places: new Map(p.sessions.map((s) => [s.id, livePlace(s)])) });
  const [hold] = useState(() =>
    holdWhileMoving({
      start: () => takeHold.current(),
      end: () => setHeld(null),
      // a trigger says so on itself; the menu is portalled out of the list
      menuOpen: () => !!document.querySelector('[data-hold] [data-state="open"]'),
    })
  );
  useEffect(() => hold.stop, [hold]);
  const isHeld = held !== null;
  useEffect(() => {
    if (!isHeld) return;
    // the list can go from under the pointer without a "left" (⌘B, a panel that closes)
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest("[data-hold]"))) hold.leave();
    };
    window.addEventListener("pointermove", away, true);
    return () => window.removeEventListener("pointermove", away, true);
  }, [isHeld, hold]);
  useEffect(() => {
    for (const s of held ? p.sessions : []) if (onScreen(s.id) && !held?.places.has(s.id)) setHeld((h) => h && admit(h, s.id, livePlace(s)));
  });
  const still = {
    "data-hold": "",
    onPointerMove: (e: React.PointerEvent) => e.pointerType === "mouse" && hold.move(),
    onPointerLeave: hold.leave,
    onWheel: hold.scroll,
  };
  const place = (s: SessionSummary): RowPlace => held?.places.get(s.id) ?? livePlace(s);
  const placeAt = (s: SessionSummary) => place(s).at;
  const now = held?.now ?? clock;
  const listed = heldSessions(held, p.sessions, onScreen).filter((s) => !s.archived_at);
  const paletteKey = useBindingLabel("palette");
  const settingsKey = useBindingLabel("settings");
  // folded groups, per viewer: provider groups start closed, folders open
  // (lib/sidebar-groups.ts)
  const [groups, setGroups] = useState<GroupState>(loadGroups);
  const isGroupOpen = (key: string) => groupOpen(groups, key, groupDefaultOpen(key));
  const toggleGroup = (key: string) => {
    const next = toggleGroupState(groups, key, groupDefaultOpen(key));
    setGroups(next);
    saveGroups(next);
  };

  // the projects the person put in the list, and the chats started there in
  // the terminal; like the rows, they stay put while the pointer is over the list
  const listedProjects = listedDirs(p.settings?.projects);
  const chats = useTerminalChats(listedProjects.length > 0, String(p.sessions.length));
  const chatsShown = useRef(chats);
  if (!held) chatsShown.current = chats;
  // brought in a moment ago: a session now, until a read says so
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setTaken((cur) => stillTaken(cur, chats)), [chats]);
  /** a project put in the list, or taken off it (null) */
  const listProject = async (dir: string, at: number | null) => {
    const cur = settingsRef.current;
    if (!cur) return;
    const was = cur.projects?.[dir]?.listed ?? null;
    try {
      await p.onSaveSettings({ ...cur, projects: withListed(cur.projects, [{ dir, at }]) });
    } catch (e) {
      toastError(e);
      return;
    }
    // one with no session has no other way back
    if (at === null && !p.sessions.some((s) => !s.archived_at && sameDir(spaceOf(s), dir)))
      toast(t("sidebar.project.removed", { name: cur.projects?.[dir]?.name || baseName(dir) }), {
        action: { label: t("sidebar.project.undo"), onClick: () => void listProject(dir, was ?? Date.now()) },
      });
  };

  // "Show terminal chats" of a project with sessions: only where there are some
  const showChats = async (dir: string, at: number) => {
    try {
      if (!chatsOf(await api.terminalProjects(), dir).length) {
        toast.info(t("sidebar.term.none", { name: settingsRef.current?.projects?.[dir]?.name || baseName(dir) }));
        return;
      }
    } catch (e) {
      toastError(e);
      return;
    }
    await listProject(dir, at);
  };

  // per-workdir "space" customization — persisted in settings.projects
  const saveProject = async (dir: string, meta: ProjectMeta) => {
    const cur = settingsRef.current;
    if (!cur) return;
    // the folder's default account has its own dialog and stays
    const projects = withProjectMeta(cur.projects, dir, meta);
    try {
      await p.onSaveSettings({ ...cur, projects });
      setEditingProject(null);
    } catch (e) {
      // the dialog stays open with what was typed
      toastError(e);
    }
  };
  // a space's default account: set (an id) or cleared (null). Read from the
  // latest settings, since a new session's save lands after it was created.
  const saveFolderAccount = async (dir: string, profileId: string | null) => {
    const cur = settingsRef.current;
    if (!cur) return;
    try {
      await p.onSaveSettings({ ...cur, projects: withFolderAccount(cur.projects, dir, profileId) });
    } catch (e) {
      toastError(e);
    }
  };

  // same actions for the row's hover menu and the right-click menu
  const profileMenuItems = (
    pr: Profile,
    Item: ElementType,
    Sep: ElementType,
  ) => (
    <>
      <Item
        onClick={() => {
          // after the menu has closed (a dialog opened under a closing menu
          // lost the focus to the page body)
          renameFromMenu.current = true;
          setEditLabel(pr.label);
          setTimeout(() => setEditingId(pr.id), 0);
        }}
      >
        <Pencil /> {t("sidebar.rename")}
      </Item>
      <Item onClick={() => p.onShowUsage(pr.id)}>
        <ChartPie /> {t("sidebar.usageDetails")}
      </Item>
      {pr.endpoint ? (
        // no login to repeat: this account signs with its endpoint's token
        <Item onClick={() => p.onEndpoint(pr.id, false)}>
          <SquareTerminal /> {t("endpoint.edit")}
        </Item>
      ) : (
        <Item onClick={() => p.onLogin(pr.id)}>
          <LogIn /> {t("sidebar.loginAgain")}
        </Item>
      )}
      <Sep />
      <Item
        className="text-destructive focus:text-destructive"
        onClick={() => p.onDeleteProfile(pr.id)}
      >
        <Trash2 /> {t("sidebar.deleteProfile")}
      </Item>
    </>
  );

  // a session's menu (SessionMenu.tsx): the row's right-click and its ⋯
  const sessionMenuFor = (s: SessionSummary, kit: MenuKit) => (
    <SessionMenuItems
      s={s}
      kit={kit}
      windowed={!!p.windowed?.has(s.id)}
      targets={openTargets}
      folder={!isScratch(s.workdir)}
      on={{
        openWindow: p.onOpenWindow ? () => p.onOpenWindow?.(s.id) : undefined,
        openBeside: p.onOpenBeside && s.id !== p.activeId ? () => p.onOpenBeside?.(s.id) : undefined,
        pin: p.onPinSession ? (v) => p.onPinSession?.(s.id, v) : undefined,
        markUnread: p.onMarkUnread && s.id !== p.activeId && att(s.id).state !== "done-unread" ? () => p.onMarkUnread?.(s.id) : undefined,
        rename: () => {
          setEditingSessionId(s.id);
          setEditSessionTitle(s.title);
        },
        // the run itself, not the attention: a turn waiting on an approval still runs
        fork: p.onFork && s.message_count > 0 && !p.runningIds?.has(s.id) ? () => p.onFork?.(s.id, s.message_count - 1) : undefined,
        suggestNotes: p.notesAction?.(s),
        archive: p.onArchiveSession ? (v) => p.onArchiveSession?.(s.id, v) : undefined,
        remove: () => p.onDelete(s.id),
      }}
    />
  );

  // the name and the line under it (lib/account-name.ts): a given name with
  // its sign-in under it, an auto-named account by its sign-in (its label
  // under it only when another account of the provider has the same sign-in)
  const profileLines = (pr: Profile): [string, string | null] => {
    if (!pr.account_hint) {
      const status = pr.home_dir ? t("sidebar.notLoggedIn") : t("sidebar.default");
      return isAutoLabel(pr) ? [status, null] : [pr.label, status];
    }
    if (!isAutoLabel(pr)) return [pr.label, signInText(pr, t)];
    const name = shownName(pr);
    // the "logged in" placeholder names nobody: the label stays, the status under it
    if (name === pr.label) return [name, signInText(pr, t)];
    return [name, accountDetail(pr, p.profiles)];
  };

  // ---- the rail and the list ---------------------------------------------

  // the accounts the rail shows: signed in, in the providers' order
  const signedIn = PROVIDER_GROUPS.flatMap((g) => p.profiles.filter((pr) => pr.provider === g.id && pr.account_hint));
  const railAccounts = signedIn.slice(0, RAIL_ACCOUNTS);
  const moreAccounts = signedIn.length - railAccounts.length;
  const waiting = p.sessions.some((s) => !s.archived_at && att(s.id).state === "needs-you");
  const accountMenu = (pr: Profile) => (
    <DropdownMenuContent side="right" align="start" className="w-max max-w-60" onCloseAutoFocus={keepFocusForRename}>
      <DropdownMenuLabel className="truncate text-label font-normal">
        <span className="block truncate text-foreground">{profileLines(pr)[0]}</span>
        {loginEndsIn(pr) !== null ? (
          <span className="block truncate text-caption text-warn">{loginEndText(loginEndsIn(pr)!, t)}</span>
        ) : (
          profileLines(pr)[1] && <span className="block truncate text-caption text-muted-foreground">{profileLines(pr)[1]}</span>
        )}
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      {profileMenuItems(pr, DropdownMenuItem, DropdownMenuSeparator)}
    </DropdownMenuContent>
  );
  const rail = (
    <nav aria-label={t("sidebar.rail")} data-testid="sidebar-rail" className="flex min-h-0 w-14 shrink-0 flex-col items-center pb-2" style={{ paddingTop: p.railTop ?? 4 }}>
      {p.railHead}
      {/* the top and the accounts give way first on a short window */}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
        {/* Home (2026-11-27: Settings had no clear way back): closes
            whatever page is on screen, back to the chat or the start view; on
            hover the sessions (the rail's Sessions icon went: the strip's
            toggle and ⌘B show the list). The rail's icons are the same
            whether the list is open or not. */}
        <RailFlyout
          testId="flyout-home"
          // the sessions are on screen already while the list shows
          disabled={listOpen && (!p.page || p.page === "compare")}
          trigger={
            <RailButton label={t("sidebar.home")} current={!p.page} dot={waiting} onClick={() => p.onHome?.()} testId="rail-home" flyout>
              <House />
            </RailButton>
          }
        >
          {(close) => homeFlyout(close)}
        </RailFlyout>
        {p.scheduled && (
          <RailFlyout
            testId="flyout-scheduled"
            disabled={p.scheduled.open}
            trigger={
              <RailButton
                label={p.scheduled.empty ? t("auto.sidebar.hint") : p.scheduled.unread > 0 ? t("auto.sidebar.inboxNew", { n: p.scheduled.unread }) : t("auto.sidebar.inbox")}
                current={p.scheduled.open}
                count={p.scheduled.unread}
                onClick={p.scheduled.onOpen}
                testId="automations-sidebar"
                flyout
              >
                <CalendarClock />
              </RailButton>
            }
          >
            {(close) => scheduledFlyout(close)}
          </RailFlyout>
        )}
        <RailFlyout
          testId="flyout-customize"
          width={360}
          disabled={!!p.customizeOpen}
          trigger={
            <RailButton label={t("custom.sidebar.browse")} current={!!p.customizeOpen} onClick={() => p.onOpenCustomize("skills", "yours")} testId="rail-customize" flyout>
              <Blocks />
            </RailButton>
          }
        >
          {(close) => customizeFlyout(close)}
        </RailFlyout>
        <div className="my-1.5 h-px w-6 shrink-0 bg-sidebar-border" />
        {railAccounts.map((pr) => (
          <DropdownMenu key={pr.id} modal={false}>
            <DropdownMenuTrigger asChild>
              <RailButton label={`${providerName(pr.provider)} · ${profileLines(pr)[0]}`} dot={loginEndsIn(pr) !== null} testId="rail-account">
                <ProviderLogo provider={pr.provider} className="size-[17px]!" />
              </RailButton>
            </DropdownMenuTrigger>
            {accountMenu(pr)}
          </DropdownMenu>
        ))}
        {moreAccounts > 0 ? (
          // every account, and adding one
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <RailButton label={t("sidebar.moreAccounts", { n: moreAccounts })} testId="rail-more-accounts">
                <span className="text-label font-semibold">+{moreAccounts}</span>
              </RailButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-max max-w-64" onCloseAutoFocus={keepFocusForRename}>
              {signedIn.map((pr) => (
                <DropdownMenuSub key={pr.id}>
                  <DropdownMenuSubTrigger className="gap-2">
                    <ProviderLogo provider={pr.provider} />
                    <span className="min-w-0 flex-1 truncate">{profileLines(pr)[0]}</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-max max-w-56">{profileMenuItems(pr, DropdownMenuItem, DropdownMenuSeparator)}</DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => p.onAddAccount()}>
                <Plus /> {t("sidebar.addAccount")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <RailButton label={t("sidebar.addAccount")} onClick={() => p.onAddAccount()}>
            <Plus />
          </RailButton>
        )}
      </div>
      {/* always on screen, whatever the height */}
      <div className="flex shrink-0 flex-col items-center gap-1.5 pt-2">
        {/* the person's own avatar (lib/my-avatar.ts): every session's state in its motion */}
        <MyAvatarRail
          sessions={byActivity}
          attention={p.attention}
          stepOf={(id) => stepOf(id)}
          titleOf={(id) => sessionTitle(p.sessions.find((s) => s.id === id)?.title, t)}
          markOf={(a) => <RowState attention={a} />}
          onSelect={p.onSelect}
          onCustomize={() => p.onOpenSettings("avatars")}
          brief={p.brief}
          onBriefOpen={p.onBriefOpen}
          lio={p.lio}
          lioMore={p.lioMore}
        />
        <RailFlyout
          testId="flyout-usage"
          trigger={
            <RailButton label={t("app.chrome.usage")} onClick={() => p.onOpenSettings("usage")} testId="rail-usage" flyout>
              <ChartPie />
            </RailButton>
          }
        >
          {(close) => usageFlyout(close)}
        </RailFlyout>
        <RailFlyout
          testId="flyout-settings"
          width={240}
          disabled={p.page === "settings"}
          trigger={
            <RailButton
              label={
                updateHidden
                  ? `${dropEmptyKey(t("app.chrome.settingsKey", { key: settingsKey }))} · ${t("update.rail", { version: p.updateReady ?? "" })}`
                  : dropEmptyKey(t("app.chrome.settingsKey", { key: settingsKey }))
              }
              current={p.page === "settings"}
              // an update waits and its card is off screen: Settings → About has it
              onClick={() => p.onOpenSettings(updateHidden ? "about" : undefined)}
              dot={updateHidden}
              testId="rail-settings"
              flyout
            >
              <SettingsIcon />
            </RailButton>
          }
        >
          {(close) => settingsFlyout(close)}
        </RailFlyout>
        {p.account !== undefined && (
          <ProfileMenu
            compact
            account={p.account}
            language={p.settings?.language ?? "system"}
            onSignIn={() => p.onSignIn?.()}
            onSignOut={() => p.onSignOut?.()}
            onOpenSettings={p.onOpenSettings}
            onLanguage={(language) => {
              if (p.settings) void p.onSaveSettings({ ...p.settings, language });
            }}
          />
        )}
      </div>
    </nav>
  );

  // ---- the list --------------------------------------------------------
  const [view, setView] = useState<ListView>(loadListView);
  const listRef = useRef<HTMLElement>(null);
  const detail = view === "detail";
  // the peek card: the row the pointer rests on, after a moment
  const [peek, setPeek] = useState<{ id: string; top: number } | null>(null);
  const peekTimer = useRef(0);
  const peekAt = (id: string, el: HTMLElement | null) => {
    window.clearTimeout(peekTimer.current);
    if (!el) return setPeek(null);
    peekTimer.current = window.setTimeout(() => {
      if (!el.isConnected) return;
      setPeek({ id, top: el.getBoundingClientRect().top });
    }, 450);
  };
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);
  const runningTurns = useRunningTurns(p.sessions.some((s) => att(s.id).state === "running"));
  const stepOf = (id: string) => {
    const r = runningTurns.find((x) => x.session_id === id);
    return r?.step ? stepLabel(r.step, t) : null;
  };
  const rowFor = (s: SessionSummary, nested = false) => (
    <SessionRow
      key={s.id}
      s={s}
      nested={nested}
      active={s.id === p.activeId}
      detail={detail}
      attention={att(s.id)}
      line={secondLine(att(s.id), (a) => attentionLabel(t, a), stepOf(s.id), s.worktree?.branch ?? null, s.last_reply ?? "")}
      second={twoLines(place(s).state)}
      reply={place(s).reply}
      providers={sessionProviders(s, p.profiles.find((x) => x.id === s.profile_id)?.provider ?? null)}
      ago={shortAgo(lastActivity(s), clock, currentLang())}
      windowed={!!p.windowed?.has(s.id)}
      editing={editingSessionId === s.id}
      editTitle={editSessionTitle}
      onEditTitle={setEditSessionTitle}
      onEditDone={(save) => {
        if (save && editSessionTitle.trim()) p.onRenameSession(s.id, editSessionTitle);
        setEditingSessionId(null);
      }}
      onSelect={(alt) => (alt && p.onOpenBeside ? p.onOpenBeside(s.id) : p.onSelect(s.id))}
      onDragStart={p.onRowDragStart && s.id !== p.activeId && editingSessionId !== s.id ? (e) => p.onRowDragStart?.(s.id, s.title, e) : undefined}
      onPeek={(el) => peekAt(s.id, el)}
      menu={(kit) => sessionMenuFor(s, kit)}
      subagents={
        <SubagentRows
          items={held ? heldAgents(place(s).agents, p.subagents?.[s.id] ?? []) : p.subagents?.[s.id]}
          onSelect={(a) => {
            p.onSelect(s.id);
            openSubagent({ sessionId: s.id, id: a.id, name: a.name, description: a.description });
          }}
        />
      }
    />
  );
  const pinned = listed.filter((s) => s.pinned).sort((a, b) => place(b).updated - place(a).updated);
  const inList = listed.filter((s) => !s.pinned);
  const groupHead = (label: ReactNode, count: number, extra?: ReactNode) => (
    <div className="flex h-8 items-center gap-1.5 px-4 pt-2 text-label font-medium text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {extra}
      <span className="shrink-0 tabular-nums">{count}</span>
    </div>
  );
  // a section of the list by project (owner, 2026-12-01): Projects, then
  // Sessions — a title a step above the groups' own heads
  const sectionHead = (label: string, testid: string, first: boolean) => (
    <h3 data-testid={testid} className={cn("flex h-7 items-end px-4 pb-1 text-caption font-semibold text-muted-foreground", first ? "pt-1" : "pt-4")}>
      {label}
    </h3>
  );
  // a line that holds rows back until it is clicked: a group's scheduled runs,
  // its old sessions (`icon` sits in the rows' state column; `group` tells
  // one "8 older sessions" from the next to a screen reader)
  const foldLine = (key: string, group: string, label: string, icon: ReactNode, count?: number) => (
    <button
      key={key}
      type="button"
      aria-expanded={openFolds.has(key)}
      aria-label={`${label}${count === undefined ? "" : ` (${count})`}, ${group}`}
      onClick={() => toggleFold(key)}
      data-fold={key}
      className="mx-2 flex h-[30px] w-[calc(100%-16px)] items-center gap-[9px] rounded-md px-2 text-left text-label text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="grid size-3.5 shrink-0 place-items-center" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 truncate" title={label}>
        {label}
      </span>
      {count !== undefined && <span className="ml-auto shrink-0 text-caption tabular-nums">{count}</span>}
      <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", count === undefined && "ml-auto", openFolds.has(key) && "rotate-90")} aria-hidden />
    </button>
  );
  // a group's rows, the sessions nobody touched for a week behind one line at
  // the end (foldOld); one list of keyed rows, so a row that leaves the fold
  // is moved and keeps the focus
  const withOldFolded = (key: string, group: string, list: SessionSummary[], rows: (list: SessionSummary[], old: boolean) => ReactNode[]): ReactNode[] => {
    const { shown, old } = foldOld(list, placeAt, now, (s) => place(s).open || place(s).state !== "idle");
    if (!old.length) return rows(shown, false);
    const open = openFolds.has(key);
    // an old session just opened is above the line once the list settles; until
    // then, closing the fold leaves its row under the line, which stays put
    return [
      ...rows(shown, false),
      foldLine(key, group, open ? t("sidebar.old.hide") : t("sidebar.old", { n: old.length }), null),
      ...rows(open ? old : old.filter((s) => onScreen(s.id)), true),
    ];
  };
  // a project's rows, newest first and flat (the branch is on a row's second
  // line); a scheduled task's quiet runs stay folded in one line of their own
  const spaceRows = (dir: string, list: SessionSummary[]): ReactNode[] => {
    const isRun = (x: SessionSummary) => place(x).run && !place(x).open && place(x).state === "idle";
    const runs = list.filter(isRun);
    const runsKey = `runs:${dir}`;
    const project = p.settings?.projects?.[dir]?.name || baseName(dir);
    const rows = (part: SessionSummary[]) =>
      spaceEntries(part, isRun, placeAt).flatMap((e) =>
        e.kind === "session"
          ? [rowFor(e.session)]
          : e.kind === "branch"
            ? e.sessions.map((x) => rowFor(x))
            : [
                <Fragment key={runsKey}>
                  {foldLine(runsKey, project, t("sidebar.runs"), <CalendarClock className="size-3.5" />, e.sessions.length)}
                  {openFolds.has(runsKey) && <div className="pl-3">{e.sessions.map((x) => rowFor(x, true))}</div>}
                </Fragment>,
              ]
      );
    // the runs' line stays among the rows that show, never behind the fold
    return withOldFolded(`old:${dir}`, project, list.filter((x) => !isRun(x)), (part, old) => rows(old ? part : [...part, ...runs]));
  };
  // under a listed project's sessions: its chats from the terminal
  const terminalChats = (dir: string, alone: boolean) => {
    const rows = chatRows(chatsShown.current, chats, taken, dir);
    const account = (c: TerminalSession) => chatAccount(c, dir, p.settings?.projects, p.profiles);
    const key = `term:${dir}`;
    if (!rows.length) return alone ? <p className="px-4 pb-1 pl-[39px] text-caption text-muted-foreground">{t("sidebar.project.empty")}</p> : null;
    return (
      <TerminalRows
        chats={rows}
        now={now}
        open={openFolds.has(key)}
        fold={(label) => foldLine(key, p.settings?.projects?.[dir]?.name || baseName(dir), label, null)}
        accountOf={(c) => {
          const a = account(c);
          return a && { name: uniqueAccountName(a, p.profiles), own: a.provider === c.provider };
        }}
        onOpen={async (c) => {
          if (await p.onOpenTerminalChat?.(c, account(c))) setTaken((cur) => new Set([...cur, chatKey(c)]));
        }}
      />
    );
  };
  // by project: Projects (the spaces: folder groups, foldable, with their
  // menu), then Sessions (the ones without a project folder)
  const spaceGroups = () => {
    const groups = byFolder(inList.filter((x) => !isScratch(x.workdir)), spaceOf, listedProjects, p.settings?.projects);
    const name = (dir: string) => (p.settings?.projects?.[dir]?.name || baseName(dir)).toLowerCase();
    const dirs = groups.sort((a, b) => name(a[0]).localeCompare(name(b[0])));
    // many projects and no session in them: the last ones worked in show
    const quiet = quietProjects(dirs, p.settings?.projects);
    const quietKey = "quiet-projects";
    const project = ([dir, list]: [string, SessionSummary[]]) => {
      const meta = p.settings?.projects?.[dir] ?? {};
      const key = `dir:${dir}`;
      const isOpen = isGroupOpen(key);
      const attn = attentionCounts(list.map((x) => att(x.id).state));
      return (
        <ContextMenu key={dir}>
          <div className="group/ghead relative mx-2 mt-2">
            <ContextMenuTrigger asChild>
              <button
                type="button"
                onClick={() => toggleGroup(key)}
                aria-expanded={isOpen}
                data-project-head={dir}
                className="flex h-[30px] w-full items-center gap-2 rounded-md pl-2 pr-1.5 text-label font-semibold text-foreground hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronDown className={cn("size-3 shrink-0 text-muted-foreground transition-transform", !isOpen && "-rotate-90")} aria-hidden />
                <ProjectMark name={meta.name || baseName(dir)} emoji={meta.emoji} color={meta.color} />
                <span className="min-w-0 truncate text-left">{meta.name || baseName(dir)}</span>
                {list.length > 0 && <span className="shrink-0 font-normal tabular-nums text-muted-foreground">{list.length}</span>}
                {!isOpen && <AttentionPill counts={attn} />}
              </button>
            </ContextMenuTrigger>
            {/* under the pointer: a new session in this project, and its menu */}
            <div className="absolute inset-y-0 right-1 hidden items-center gap-0.5 group-hover/ghead:flex group-has-[:focus-visible]/ghead:flex has-[[data-state=open]]:flex">
              <button
                type="button"
                aria-label={t("sidebar.newSessionInSpace")}
                title={t("sidebar.newSessionInSpace")}
                className="grid size-[22px] place-items-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                onClick={(e) => {
                  e.stopPropagation();
                  const pr = spaceProfile(dir);
                  if (pr) p.onCreate(pr.id, dir);
                  else openNewSession({ workdir: dir });
                }}
              >
                <Plus className="size-3.5" />
              </button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    aria-label={t("sidebar.moreActions")}
                    className="grid size-[22px] place-items-center rounded-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Ellipsis className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <SpaceMenu dir={dir} Item={DropdownMenuItem} Sep={DropdownMenuSeparator} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <ContextMenuContent>
            <SpaceMenu dir={dir} Item={ContextMenuItem} Sep={ContextMenuSeparator} />
          </ContextMenuContent>
          {isOpen && spaceRows(dir, list)}
          {isOpen && meta.listed != null && terminalChats(dir, list.length === 0)}
        </ContextMenu>
      );
    };
    const scratch = inList.filter((x) => isScratch(x.workdir)).sort((a, b) => placeAt(b) - placeAt(a));
    return (
      <>
        {sectionHead(t("sidebar.section.projects"), "sidebar-projects", pinned.length === 0)}
        {dirs.length === 0 && <p className="px-4 pb-1 text-caption text-muted-foreground">{t("sidebar.section.projectsEmpty")}</p>}
        {dirs.filter(([dir]) => !quiet.has(dir)).map(project)}
        {quiet.size > 0 && (
          <div className="mt-2">{foldLine(quietKey, t("sidebar.section.projects"), openFolds.has(quietKey) ? t("sidebar.quiet.hide") : t("sidebar.quiet", { n: quiet.size }), null)}</div>
        )}
        {openFolds.has(quietKey) && dirs.filter(([dir]) => quiet.has(dir)).map(project)}
        <div data-testid="sidebar-no-project">
          {sectionHead(t("sidebar.section.sessions"), "sidebar-sessions", false)}
          {scratch.length === 0 && <p className="px-4 pb-1 text-caption text-muted-foreground">{t("sidebar.section.sessionsEmpty")}</p>}
          {withOldFolded("old:", t("sidebar.section.sessions"), scratch, (list) => list.map((x) => rowFor(x)))}
        </div>
      </>
    );
  };
  // the folder's menu: built when it opens
  function SpaceMenu({ dir, Item, Sep }: { dir: string; Item: ElementType; Sep: ElementType }) {
    const pr = spaceProfile(dir);
    const here = p.sessions.filter((s) => !s.archived_at && sameDir(spaceOf(s), dir));
    const def = folderAccount(p.settings?.projects, dir, p.profiles);
    return (
      <>
        <Item
          onClick={() => {
            if (pr) {
              p.onCreate(pr.id, dir);
            } else {
              openNewSession({ workdir: dir });
            }
          }}
        >
          <Plus /> {t("sidebar.newSessionInSpace")}
          {pr && <span className="ml-auto max-w-36 truncate pl-3 text-caption text-muted-foreground">{uniqueAccountName(pr, p.profiles)}</span>}
        </Item>
        <Item
          onClick={() => {
            if (pr) {
              p.onCreate(pr.id, dir, { worktree: true });
            } else {
              openNewSession({ workdir: dir, worktree: true });
            }
          }}
        >
          <GitBranch /> {t("ws.git.newInWorktree")}
        </Item>
        <Sep />
        <Item onClick={() => setAccountDir(dir)}>
          <UserRound /> {t("acct.default.menu")}
          {def && <span className="ml-auto max-w-36 truncate pl-3 text-caption text-muted-foreground">{def.label}</span>}
        </Item>
        <Item onClick={() => setEditingProject(dir)}>
          <SlidersHorizontal /> {t("sidebar.properties")}
        </Item>
        {p.settings?.projects?.[dir]?.listed == null ? (
          <Item onClick={() => void showChats(dir, Math.max(0, ...here.map(lastActivity)) || Date.now())}>
            <SquareTerminal /> {t("sidebar.term.on")}
          </Item>
        ) : (
          <Item onClick={() => void listProject(dir, null)}>{here.length ? <><SquareTerminal /> {t("sidebar.term.off")}</> : <><X /> {t("sidebar.project.remove")}</>}</Item>
        )}
      </>
    );
  }
  // a new session in a space starts on the folder's default account, else
  // the account last used there; with none signed in the dialog asks
  const spaceProfile = (dir: string) => {
    const fixed = folderAccount(p.settings?.projects, dir, p.profiles);
    if (fixed) return fixed;
    const recentHere = p.sessions.filter((s) => sameDir(spaceOf(s), dir)).sort((a, b) => b.updated_at - a.updated_at);
    for (const s of recentHere) {
      const pr = p.profiles.find((x) => x.id === s.profile_id && x.account_hint);
      if (pr) return pr;
    }
    return null;
  };
    const groupingLabel: Record<Grouping, string> = {
    project: t("sidebar.group.project"),
    status: t("sidebar.group.status"),
    date: t("sidebar.group.date"),
  };
  // the peek card (owner, 2026-11-30): a moment on a row shows where it is, what
  // it waits on and its last message, beside the list, without opening it
  const peekCard = (pk: { id: string; top: number }) => {
    const s = p.sessions.find((x) => x.id === pk.id);
    const box = listRef.current?.getBoundingClientRect();
    if (!s || !box) return null;
    const a = att(s.id);
    const dir = spaceOf(s);
    const project = isScratch(s.workdir) ? t("sidebar.noProject") : p.settings?.projects?.[dir]?.name || baseName(dir);
    const provs = sessionProviders(s, p.profiles.find((x) => x.id === s.profile_id)?.provider ?? null);
    const loudLine = a.state === "needs-you" || a.state === "error" ? attentionLabel(t, a) : a.state === "running" ? stepOf(s.id) || attentionLabel(t, a) : null;
    return createPortal(
      <div
        role="tooltip"
        data-testid="session-peek"
        className="pointer-events-none fixed z-50 w-[300px] rounded-xl border border-border bg-popover px-3.5 py-3 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-left-1"
        style={{ left: box.right + 8, top: Math.max(8, Math.min(window.innerHeight - 220, pk.top - 8)) }}
      >
        <div className="flex items-center gap-1.5 text-body font-semibold">
          {s.forked_from && <ForkMark />}
          <span className="min-w-0 truncate">{forkTitle(s, t)}</span>
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-label text-muted-foreground">
          {!isScratch(s.workdir) && <ProjectMark name={project} emoji={p.settings?.projects?.[dir]?.emoji} color={p.settings?.projects?.[dir]?.color} />}
          <span className="truncate">{project}</span>
          {s.worktree?.branch && <span className="rounded-sm bg-secondary px-1 font-mono text-caption">{s.worktree.branch.replace(/^renviel\//, "")}</span>}
          {provs.length > 0 && <span className="truncate">· {provs.map(providerName).join(", ")}</span>}
        </div>
        {loudLine && <div className={cn("mt-2 text-label", a.state === "needs-you" ? "text-warn" : a.state === "error" ? "text-destructive" : "text-muted-foreground")}>{loudLine}</div>}
        {s.last_reply && <p className="mt-2 line-clamp-3 text-label">{s.last_reply}</p>}
      </div>,
      document.body
    );
  };
  const list = (
    <aside aria-label={t("sidebar.sessions")} data-testid="sidebar-list" className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-border" style={{ width: p.listWidth ?? LIST_W }} ref={listRef}>
      {/* the list's head (owner, 2026-11-30, the approved draft): the app's
          name, then New
          session, Search and the view menu (the view, the grouping) as icons */}
      <div className="flex shrink-0 items-center gap-0.5 pl-4 pr-2" style={{ height: CARD_BAR_H }} data-testid="sidebar-brand">
        <span className="min-w-0 flex-1 truncate text-body font-semibold">Renviel</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" data-testid="list-new-session" onClick={() => openNewSession()} className={ICON_BTN} aria-label={t("sidebar.newSession")}>
              <Plus />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("sidebar.newSession")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" data-testid="list-search" onClick={() => p.onSearch?.()} className={ICON_BTN} aria-label={t("sidebar.search")}>
              <Search />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t("sidebar.search")}
            {paletteKey ? `  ${paletteKey}` : ""}
          </TooltipContent>
        </Tooltip>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="sidebar-grouping"
              aria-label={`${t("sidebar.view")}: ${t(detail ? "sidebar.view.detail" : "sidebar.view.plain")} · ${t("sidebar.groupBy")}: ${groupingLabel[grouping]}`}
              title={`${t("sidebar.view")}: ${t(detail ? "sidebar.view.detail" : "sidebar.view.plain")} · ${t("sidebar.groupBy")}: ${groupingLabel[grouping]}`}
              className={cn(ICON_BTN, "data-[state=open]:bg-accent data-[state=open]:text-foreground")}
            >
              <ListFilter aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-max max-w-52">
            <DropdownMenuLabel>{t("sidebar.view")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={view}
              onValueChange={(v) => {
                setView(v as ListView);
                saveListView(v as ListView);
              }}
            >
              <DropdownMenuRadioItem value="plain" data-testid="view-plain">
                {t("sidebar.view.plain")}
                <span className="ml-auto pl-3 text-caption text-muted-foreground">{t("sidebar.view.plainHint")}</span>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="detail" data-testid="view-detail">
                {t("sidebar.view.detail")}
                <span className="ml-auto pl-3 text-caption text-muted-foreground">{t("sidebar.view.detailHint")}</span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("sidebar.groupBy")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={grouping}
              onValueChange={(v) => {
                setGrouping(v as Grouping);
                saveGrouping(v as Grouping);
              }}
            >
              {GROUPINGS.map((g) => (
                <DropdownMenuRadioItem key={g} value={g}>
                  {groupingLabel[g]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto pb-2 pt-1"
        {...still}
        onScroll={() => setPeek(null)}
        onKeyDown={(e) => {
          // ↑ ↓ walk the rows and the lines that fold some (Enter opens one):
          // opening on every step would open a tab for each
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          // a row's menu (right-click or ⋯) is portalled out of the list but
          // its keys bubble here through React: they are the menu's own
          if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
          const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-session-row], [data-terminal-chat], [data-fold]")];
          const at = rows.indexOf(document.activeElement as HTMLElement);
          const next = rows[e.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1)];
          if (!next) return;
          e.preventDefault();
          next.focus();
          next.scrollIntoView({ block: "nearest" });
        }}
      >
        {!p.sessions.some((s) => !s.archived_at) && !(grouping === "project" && listedProjects.length > 0) && (
          <Empty className="border-none p-3">
            <EmptyHeader>
              <EmptyTitle className="text-label">{t("sidebar.noSessions")}</EmptyTitle>
              <EmptyDescription className="text-caption">{t("sidebar.startOne")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {pinned.length > 0 && (
          <div data-testid="sidebar-pinned">
            {groupHead(
              <span className="flex items-center gap-1">
                <Pin className="size-3" aria-hidden /> {t("sidebar.pinned")}
              </span>,
              pinned.length
            )}
            {pinned.map((s) => rowFor(s))}
          </div>
        )}
        {grouping === "project"
          ? spaceGroups()
          : grouping === "status"
            ? groupBy(inList, (s) => statusGroup(place(s).state), STATUS_ORDER, placeAt).map((g) => (
                <div key={g.key}>
                  {groupHead(t(`sidebar.status.${g.key}`), g.sessions.length)}
                  {withOldFolded(`old:${g.key}`, t(`sidebar.status.${g.key}`), g.sessions, (list) => list.map((s) => rowFor(s)))}
                </div>
              ))
            : // by date, the old ones are a group of their own at the end already
              groupBy(inList, (s) => dateGroup(placeAt(s), now), DATE_ORDER, placeAt).map((g) => (
                <div key={g.key}>
                  {groupHead(t(`sidebar.date.${g.key}`), g.sessions.length)}
                  {g.sessions.map((s) => rowFor(s))}
                </div>
              ))}

        {/* put-away sessions: folded by default, newest archived first */}
        {p.sessions.some((s) => s.archived_at) && (
          <div className="px-1.5 pt-1">
            <button
              type="button"
              aria-expanded={archiveOpen}
              onClick={() => setArchiveOpen((o) => !o)}
              className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-label text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Archive className="size-3.5" aria-hidden />
              {t("sidebar.archived")}
              <span className={cn("ml-auto", NAV_COUNT)}>{p.sessions.filter((s) => s.archived_at).length}</span>
              <ChevronRight className={cn("size-3 transition-transform", archiveOpen && "rotate-90")} aria-hidden />
            </button>
            {archiveOpen &&
              p.sessions
                .filter((s) => s.archived_at)
                .sort((a, b) => (b.archived_at ?? 0) - (a.archived_at ?? 0))
                .map((s) => (
                  <ContextMenu key={s.id}>
                    <ContextMenuTrigger asChild>
                      <div className="group/archived relative">
                        <button
                          type="button"
                          onClick={() => p.onSelect(s.id)}
                          className={cn("flex h-8 w-full items-center gap-2 rounded-md px-2 pr-7 text-left text-body hover:bg-sidebar-accent", p.activeId === s.id && "bg-sidebar-accent")}
                        >
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">{sessionTitle(s.title, t)}</span>
                          <AttentionBadge attention={att(s.id)} />
                        </button>
                        <button
                          type="button"
                          title={t("sidebar.unarchive")}
                          aria-label={t("sidebar.unarchive")}
                          onClick={() => p.onArchiveSession?.(s.id, false)}
                          className="absolute inset-y-0 right-1 my-auto hidden h-fit rounded p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground group-hover/archived:block group-has-[:focus-visible]/archived:block"
                        >
                          <ArchiveRestore className="size-3.5" />
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="min-w-52" onKeyDown={menuKeys}>
                      <MenuOf build={() => sessionMenuFor(s, CONTEXT_KIT)} />
                    </ContextMenuContent>
                  </ContextMenu>
                ))}
          </div>
        )}
      </div>
      {/* the update card and the What's new line: 4 px from the main card's
          edge, so their 10 px corners sit concentric in its 14 px one */}
      {p.updateCard && <div className="shrink-0 px-1 pb-1 has-[>div:empty]:hidden">{p.updateCard}</div>}
      {/* right-edge drag handle: the list's width (180–420px) */}
      <div
        role="separator"
        aria-orientation="vertical"
        title={t("sidebar.resize")}
        aria-label={t("sidebar.resize")}
        className="absolute -right-0.5 top-0 z-30 h-full w-1.5 cursor-col-resize hover:bg-foreground/15 active:bg-foreground/25"
        onPointerDown={(e) => {
          e.preventDefault();
          const startX = e.clientX;
          const startW = e.currentTarget.parentElement?.getBoundingClientRect().width ?? LIST_W;
          const onMove = (ev: PointerEvent) => p.onResize(`${Math.min(420, Math.max(220, Math.round(startW + ev.clientX - startX)))}px`);
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        }}
      />
      {peek && peekCard(peek)}
    </aside>
  );

  // ---- the rail's hover panels (RailFlyout): what each icon holds
  const whenText = (ms: number) =>
    new Date(ms).toLocaleString(currentLang() === "tr" ? "tr-TR" : "en-US", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const homeFlyout = (close: () => void) => {
    const recent = listed.slice().sort((a, b) => placeAt(b) - placeAt(a)).slice(0, 12);
    return (
      <>
        <FlyoutHead
          title={t("sidebar.sessions")}
          action={
            <span className="flex items-center gap-0.5">
              <button type="button" className={FLYOUT_ICON} title={t("sidebar.newSession")} aria-label={t("sidebar.newSession")} onClick={() => { close(); openNewSession(); }}>
                <Plus />
              </button>
              <button type="button" className={FLYOUT_ICON} title={t("sidebar.search")} aria-label={t("sidebar.search")} onClick={() => { close(); p.onSearch?.(); }}>
                <Search />
              </button>
            </span>
          }
        />
        <div className="p-1.5" {...still}>
          {recent.length === 0 && <div className="px-2.5 py-2 text-label text-muted-foreground">{t("sidebar.noSessions")}</div>}
          {recent.map((s) => {
            const a = att(s.id);
            const line = secondLine(a, (x) => attentionLabel(t, x), stepOf(s.id), s.worktree?.branch ?? null, s.last_reply ?? "");
            const prov = sessionProviders(s, p.profiles.find((x) => x.id === s.profile_id)?.provider ?? null)[0];
            return (
              <FlyoutRow
                key={s.id}
                testId="flyout-session"
                icon={prov ? <ProviderLogo provider={prov as Provider} className="size-4" /> : <MessagesSquare />}
                title={<span className={cn(s.id === p.activeId && "font-medium")}>{sessionTitle(s.title, t)}</span>}
                sub={<span className={cn(line.tone === "warn" && "text-warn", line.tone === "bad" && "text-destructive")}>{line.text || line.branch || ""}</span>}
                aside={shortAgo(lastActivity(s), clock, currentLang())}
                onClick={() => {
                  close();
                  p.onSelect(s.id);
                }}
              />
            );
          })}
        </div>
        <div className="border-t border-border p-1.5">
          <FlyoutRow
            icon={<PanelLeft />}
            title={t("sidebar.showList")}
            aside={modKey("B")}
            onClick={() => {
              close();
              p.onHome?.();
              if (!listOpen) toggleSidebar();
            }}
          />
        </div>
      </>
    );
  };
  const scheduledFlyout = (close: () => void) => {
    const pv = p.scheduled?.preview;
    const open = () => {
      close();
      p.scheduled?.onOpen();
    };
    return (
      <>
        <FlyoutHead title={t("auto.title")} />
        <div className="p-1.5">
          <div className="px-2.5 pb-1 pt-1.5 text-caption font-medium text-muted-foreground">{t("auto.sidebar.inbox")}</div>
          {!pv?.runs.length && <div className="px-2.5 py-1.5 text-label text-muted-foreground">{t("auto.inbox.empty")}</div>}
          {pv?.runs.slice(0, 5).map((r) => (
            <FlyoutRow
              key={r.id}
              testId="flyout-run"
              icon={<span className={cn("size-2 rounded-full", r.status === "running" ? "bg-foreground/70" : r.status === "failed" ? "bg-destructive" : r.read ? "bg-muted-foreground/40" : "bg-warn")} />}
              title={<span className={cn(!r.read && "font-medium")}>{r.name}</span>}
              sub={t(`auto.status.${r.status}` as I18nKey)}
              aside={shortAgo(r.at, clock, currentLang())}
              onClick={() => {
                close();
                if (r.sessionId) p.onSelect(r.sessionId);
                else p.scheduled?.onOpen();
              }}
            />
          ))}
          <div className="px-2.5 pb-1 pt-2.5 text-caption font-medium text-muted-foreground">{t("auto.sidebar.tasks")}</div>
          {!pv?.tasks.length && <div className="px-2.5 py-1.5 text-label text-muted-foreground">{t("auto.sidebar.hint")}</div>}
          {pv?.tasks.slice(0, 6).map((x) => (
            <FlyoutRow
              key={x.id}
              icon={<CalendarClock />}
              title={<span className={cn(!x.enabled && "text-muted-foreground")}>{x.name}</span>}
              sub={x.enabled ? (x.next ? t("auto.sidebar.next", { when: whenText(x.next) }) : t("auto.sidebar.noNext")) : t("auto.sidebar.paused")}
              onClick={open}
            />
          ))}
        </div>
        <div className="border-t border-border p-1.5">
          <FlyoutRow icon={<CalendarClock />} title={t("auto.sidebar.openPage")} onClick={open} />
        </div>
      </>
    );
  };
  const customizeFlyout = (close: () => void) => (
    <>
      <FlyoutHead title={t("custom.sidebar.browse")} />
      <div className="p-1.5">
        {(
          [
            ["skills", <Sparkles key="s" />, "custom.tab.skills", "custom.flyout.skills"],
            ["mcp", <Network key="m" />, "custom.tab.mcp", "custom.flyout.mcp"],
            ["plugins", <Puzzle key="p" />, "custom.tab.plugins", "custom.flyout.plugins"],
          ] as const
        ).map(([tab, icon, title, sub]) => (
          <FlyoutRow
            key={tab}
            testId={`flyout-custom-${tab}`}
            icon={icon}
            title={t(title)}
            sub={t(sub)}
            onClick={() => {
              close();
              p.onOpenCustomize(tab, "yours");
            }}
          />
        ))}
      </div>
    </>
  );
  const usageFlyout = (close: () => void) => (
    <>
      <FlyoutHead title={t("app.chrome.usage")} />
      <div className="space-y-1 p-1.5">
        {signedIn.length === 0 && <div className="px-2.5 py-1.5 text-label text-muted-foreground">{t("sidebar.noAccounts")}</div>}
        {signedIn.map((pr) => (
          <div key={pr.id} className="rounded-md px-1 py-0.5">
            <FlyoutRow
              icon={<ProviderLogo provider={pr.provider} className="size-4" />}
              title={profileLines(pr)[0]}
              sub={providerName(pr.provider)}
              onClick={() => {
                close();
                p.onShowUsage(pr.id);
              }}
            />
            <QuotaLine profile={pr} className="pb-1 pl-9 pr-2.5" />
          </div>
        ))}
      </div>
      <div className="border-t border-border p-1.5">
        <FlyoutRow
          icon={<ChartPie />}
          title={t("sidebar.usageDetails")}
          onClick={() => {
            close();
            p.onOpenSettings("usage");
          }}
        />
      </div>
    </>
  );
  const settingsFlyout = (close: () => void) => (
    <>
      <FlyoutHead title={t("settings.title")} />
      <div className="p-1.5">
        {(
          [
            ["appearance", <Palette key="a" />],
            ["avatars", <Smile key="v" />],
            ["accounts", <KeyRound key="k" />],
            ["models", <Cpu key="c" />],
            ["mcp", <Network key="n" />],
            ["storage", <HardDrive key="h" />],
            ["data", <Database key="d" />],
            ["about", <Info key="i" />],
          ] as const
        ).map(([cat, icon]) => (
          <FlyoutRow
            key={cat}
            testId={`flyout-settings-${cat}`}
            icon={icon}
            title={t(`settings.cat.${cat}` as I18nKey)}
            onClick={() => {
              close();
              p.onOpenSettings(cat);
            }}
          />
        ))}
      </div>
    </>
  );

  return (
    <>
      {p.children({ rail, list: listOpen ? list : null })}
      {/* an account's name (its menu's Rename, on the rail since 2026-11-26):
          the list's inline field went with the account rows, so the item did
          nothing until this dialog (2026-11-27) */}
      <Dialog open={!!editingId} onOpenChange={(o) => !o && setEditingId(null)}>
        <DialogContent
          className="sm:max-w-sm"
          data-testid="rename-account"
          // the menu it came from gives focus back to its trigger as it closes:
          // the field takes it after that, its name selected
          // (ui/input passes no ref on: the field is found in the dialog)
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const field = (e.currentTarget as HTMLElement | null)?.querySelector("input");
            field?.focus();
            field?.select();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("sidebar.renameAccount")}</DialogTitle>
            <DialogDescription className="sr-only">{t("sidebar.renameAccount")}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const v = editLabel.trim();
              if (editingId && v) p.onRenameProfile(editingId, v);
              setEditingId(null);
            }}
          >
            <Input value={editLabel} maxLength={60} onChange={(e) => setEditLabel(e.target.value)} aria-label={t("sidebar.renameAccount")} />
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setEditingId(null)}>
                {t("ws.common.cancel")}
              </Button>
              <Button type="submit" disabled={!editLabel.trim()}>
                {t("ws.common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ProjectDialog
        workdir={editingProject}
        meta={(editingProject && p.settings?.projects?.[editingProject]) || {}}
        onSave={saveProject}
        onClose={() => setEditingProject(null)}
      />
      <FolderAccountDialog
        dir={accountDir}
        name={(accountDir && p.settings?.projects?.[accountDir]?.name) || undefined}
        profiles={p.profiles}
        current={accountDir ? (p.settings?.projects?.[accountDir]?.profile_id ?? null) : null}
        onSave={(id) => {
          if (accountDir) void saveFolderAccount(accountDir, id);
          setAccountDir(null);
        }}
        onClose={() => setAccountDir(null)}
      />
    </>
  );
}

/** what the profile row calls a signed-in account: its name, else the part of
 *  its email before the @ */
function accountName(a: AccountInfo): string {
  return a.name?.trim() || a.email?.split("@")[0] || "Renviel";
}

/** The sidebar's last row: who is signed in (or that nobody is) and a menu of what
 *  concerns the person (owner, 2026-10-25): the account's
 *  email on top, Settings (⌘,), Usage, the language, help, a bug report,
 *  what's new, the site's pages, and signing in or out. */
function ProfileMenu({
  account,
  language,
  onSignIn,
  onSignOut,
  onOpenSettings,
  onLanguage,
  compact = false,
}: {
  /** the rail's button: the face alone, its menu opening to the right */
  compact?: boolean;
  /** null = not signed in (the account is optional) */
  account: AccountInfo | null;
  language: "system" | "en" | "tr";
  onSignIn: () => void;
  onSignOut: () => void;
  onOpenSettings: (cat?: "mcp" | "account" | "usage") => void;
  onLanguage: (l: "system" | "en" | "tr") => void;
}) {
  const t = useT();
  const settingsKey = useBindingLabel("settings");
  const [broken, setBroken] = useState(false);
  const signedOut = account === null;
  const name = signedOut ? t("profile.signedOut") : accountName(account);
  const plan = account?.plan && account.plan !== "free" ? account.plan : undefined;
  const open = (url: string) => void api.openUrl(url).catch((e) => toastError(e));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("profile.menu")}
          title={compact ? `${name}${plan ? ` · ${plan}` : ""}` : undefined}
          data-testid="sidebar-profile"
          className={cn(
            "flex items-center gap-2 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-sidebar-accent",
            compact ? "size-9 justify-center rounded-lg" : "min-w-0 flex-1 rounded-lg px-1.5 py-1"
          )}
        >
          {account?.avatar_url && !broken ? (
            <img
              src={account.avatar_url}
              alt=""
              referrerPolicy="no-referrer"
              onError={() => setBroken(true)}
              className="size-6 shrink-0 rounded-full object-cover"
            />
          ) : (
            <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground/10 text-caption font-semibold text-foreground/80">
              {signedOut ? <UserRound className="size-3.5" /> : name.slice(0, 1).toLocaleUpperCase()}
            </span>
          )}
          {!compact && (
            <>
              <span className="min-w-0 truncate text-body font-medium">{name}</span>
              {plan && (
                <span lang="en" className="shrink-0 text-label capitalize text-muted-foreground">
                  · {plan}
                </span>
              )}
              <ChevronUp className="ml-auto size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} sideOffset={6} className="w-max max-w-60">
        <DropdownMenuLabel className="truncate text-label font-normal text-muted-foreground">
          {signedOut ? t("profile.signedOutLine") : (account.email ?? name)}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onOpenSettings()}>
          <SettingsIcon /> {t("app.chrome.settings")}
          {settingsKey && <DropdownMenuShortcut>{settingsKey}</DropdownMenuShortcut>}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onOpenSettings("usage")}>
          <ChartPie /> {t("app.chrome.usage")}
        </DropdownMenuItem>
        {LANG_CHOICE.on && (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages /> {t("profile.language")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={language} onValueChange={(v) => onLanguage(v as "system" | "en" | "tr")}>
                <DropdownMenuRadioItem value="system">{t("settings.lang.system")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="en">{t("settings.lang.en")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="tr">{t("settings.lang.tr")}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        )}
        <DropdownMenuItem onSelect={() => open(helpUrl())}>
          <CircleHelp /> {t("profile.help")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            void getVersion()
              .catch(() => "")
              .then((v) => open(reportIssueUrl(v)))
          }
        >
          <Bug /> {t("app.beta.report")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openWhatsNew()}>
          <Megaphone /> {t("profile.changelog")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Info /> {t("profile.learnMore")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onSelect={() => open(websiteUrl())}>
              <Globe /> {t("settings.about.website")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open(legalUrl("privacy"))}>{t("settings.about.privacy")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => open(legalUrl("terms"))}>{t("settings.about.terms")}</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        {signedOut ? (
          <DropdownMenuItem onSelect={onSignIn}>
            <LogIn /> {t("profile.signIn")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            onSelect={() =>
              void confirmDialog(t("settings.account.signOutConfirm"), t("settings.account.signOut"), { yes: "signOut" }).then((ok) => ok && onSignOut())
            }
          >
            <LogOut /> {t("settings.account.signOut")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** the site's FAQ, in the app's language */
function helpUrl(): string {
  return `${LINKS.website}/${currentLang() === "tr" ? "?lang=tr" : ""}#faq`;
}
