import { clockText, uiLocale } from "@/lib/locale-number";
import { EARLIER_IDLE, MSG_PAGE, earlierDue } from "@/lib/chat-earlier";
import { readerMovedUp, recentre, SETTLE_MS } from "@/lib/chat-follow";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  useId,
} from "react";
import { PermMenu } from "./PermMenu";
import { PANEL_META } from "./Dock";
import { useLiveEvents } from "@/lib/live-store";
import { dialogOpen, pageOver } from "@/lib/layers";
import { showInvisible } from "@/lib/untrusted";
import {
  AppWindow,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  BookOpen,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleX,
  Clock,
  Code2,
  Columns2,
  Copy,
  Download,
  Ellipsis,
  FileDiff,
  FileText,
  Folder,
  FolderPlus,
  FolderTree,
  GitBranch,
  Globe,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  ListPlus,
  PanelRight,
  Paperclip,
  PencilLine,
  Pin,
  PinOff,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Sparkles,
  SquarePen,
  SquareTerminal,
  TriangleAlert,
  Undo2,
  Workflow,
  X,
} from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { convertFileSrc } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { api, ChatMsg, ClaudeCommand, ModelInfo, pickDir, pickFiles, pickSavePath, PlanItem, Profile, Provider, Session, SessionMessage, Settings, Shortcut, TaskProposal, Source, StreamEvent, TranscriptView } from "../api";
import { READ_ONLY_PROVIDERS, agentToolsReach, interactiveOnly, isReadOnlyPerm, providerCaps, providerName, providerSpec } from "../providers";
import { accountDetail, stampedAccountName, uniqueAccountName } from "@/lib/account-name";
import { AccountsContext } from "@/lib/accounts-context";
import { SideChat } from "./SideChat";
import { flashRange, QuoteList, quoteRange, selectedQuote, SelectionBar } from "./Quotes";
import { askSide, btwQuestion, openSide, sideBusy, sideThread } from "@/lib/side-chat";
import { commandLabel } from "@/lib/command-label";
import { runningT, stepLabel, toolPhrase, type ToolRowContext } from "@/lib/tool-label";
import { parseClaudeUsage } from "@/lib/claude-usage";
import { UsageMeters } from "./UsageReply";
import { ImageGenCard, PictureSession } from "./ImageGenCard";
import { VisualCard, VisualPending } from "./VisualCard";
import { VisualCodeContext } from "@/lib/visual-code";
import { SHOW_VISUAL_EVENT, asksForVisual, isVisualRow, visualRef, visualTitle, type ShowVisual } from "@/lib/visuals";
import { runModel, shownModel, useConfiguredModel, useModelsVersion, watchModels } from "@/lib/models";
import { AccountModelPicker } from "./AccountModelPicker";
import { attachmentLabel, claudeCommandDesc, ComposerAttachment, fileRow, isThumbable, keepImages, keepPasted, mentionFragment, slashFragment, SuggestList } from "./ComposerParts";
import { DraftsMenu, TranscriptViewSwitch } from "./ComposerMenu";
import { McpMenu, type McpMenuActions } from "./McpMenu";
import { removeStashed, restoreInto, stashDraft, takeStashed, STASH_MAX } from "@/lib/stash";
import { followUpAction, type FollowUp } from "@/lib/steer";
import { viewOpenness, transcriptView, type ViewOpenness } from "@/lib/transcript-view";
import { toggleFavorite } from "@/lib/models";
import { isStaleContext } from "@/lib/context-window";
import type { PendingSwitch } from "@/lib/handoff";
import { baseName, inTerminal, IS_MAC, isLetterKey, isMod, modKey } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { sessionTitle } from "@/lib/session-title";
import { enterKey } from "@/lib/ime";
import { tightestWindow } from "@/lib/quota-warn";
import { FaqLink } from "./FaqLink";
import { currentLang, tt, useT, type I18nKey } from "../i18n";
import { fileLinkPath, renderMarkdown } from "@/lib/markdown";
import { plainPreview } from "@/lib/plain-preview";
import MessageBoundary from "./MessageBoundary";
import { highlightIn } from "@/lib/highlight";
import { StreamBody } from "./StreamBody";
import { keepAngleText } from "@/lib/angle-text";
import { codeClick, codeControl, codeKey } from "@/lib/code-controls";
import { useAutoGrow } from "@/lib/auto-grow";
import { TableChartContext, ToolBadge, ToolOutput } from "./ToolResult";
import { QuestionCard } from "./QuestionCard";
import { TurnSources } from "./TurnSources";
import { ReasoningDisclosure, thoughtLabel } from "./ReasoningDisclosure";
import { DeployCards } from "./DeployCard";
import { liveDeploys, turnDeploys } from "@/lib/deploy";
import { answerSources, linkCitations } from "@/lib/citations";
import { MessageRail } from "./MessageRail";
import { activeRequest, RAIL_MIN, requestIndexes } from "@/lib/message-rail";
import { ImageStrip, TurnImages } from "./AgentImages";
import { PictureViewerHost } from "./PictureViewer";
import { liveImages } from "@/lib/agent-images";
import { SuggestionCard, YourFace, YourVoiceLine } from "./Suggestion";
import { RecapCard } from "./RecapCard";
import { BrowserVerifyCard } from "./BrowserVerifyCard";
import { NotesSuggestCard } from "./NotesSuggestCard";
import {
  NOTES_PROMPT_KEY,
  NOTES_WHY,
  markNotesAnswered,
  memoryAutoKeeps,
  notesAnswered,
  notesBlock,
  notesDue,
  notesOfferAt,
  notesTurn,
  notesWorthAsking,
} from "@/lib/suggest-notes";
import { useProposedFrom } from "@/lib/memory";
import { verifyOffer, VERIFY_PROMPT_KEY } from "@/lib/browser-verify";
import { recap, saidByLastCard } from "@/lib/recap";
import { codexPlanWithoutCli } from "../lib/codex-plan";
import { SnowCap } from "./SnowCap";
import { COMPOSER_FRAME, COMPOSER_LINE, COMPOSER_ROW, COMPOSER_TEXT, LINE_CHIP, LINE_LEFT, ROUND_BUTTON, SendButton } from "./ComposerFrame";
import { CARD_FOOT, CARD_HEAD, CARD_INSET, CARD_SURFACE, CARD_W, CardHeader, PILL, STATUS_LINE, StatusBadge } from "./AgentCard";
import { compactAt, mayOffer, recordOf, remember, setNever } from "@/lib/agent-memory";

/** the compact offer's line (a fraction): what it learned, else 85% */
const compactLine = () => compactAt(recordOf("context")) / 100;
/** a quiet spell, "don't suggest", or suggestions off hold the offer back, except at 95% and over */
const compactWanted = (used: number | null | undefined, window: number | null | undefined) =>
  mayOffer("context") || (!!used && !!window && used / window >= 0.95);
import { AUTO_COMPACT_AT, compactOfferReason, compactsNatively } from "@/lib/compact";
import { lastActivity } from "@/lib/session-row";
import { AgentActivity, TurnSubagents } from "./AgentActivity";
import { SubagentThreadDrawer } from "./SubagentThread";
import { DROPDOWN_KIT, menuKeys, type MenuKit, type SessionMenuActions } from "./SessionMenu";
import { SubagentSession } from "@/lib/subagent-thread";
import { BackgroundTasks } from "./BackgroundTasks";
import { noticeText } from "@/lib/notice";
import { turnErrorPage, turnErrorText } from "@/lib/turn-error";
import { liveToolRow, toolViewOf, type ToolView } from "@/lib/tool-result";
import { backgroundWaiting, cardPosition, liveAnswer, livePhase, liveUsage, turnEndAnnouncement, type CardBatch } from "@/lib/live";
import { mentionToken } from "@/lib/mention";
import type { QueuePause } from "@/lib/queue";
import { foldCase, foldIncludes, isSearchable } from "@/lib/search";
import { exportFileName, sessionMarkdown } from "@/lib/export";
import { addToDraft, joinDraft, loadDraft, onDraftAppend, onDraftMove, saveDraft } from "@/lib/drafts";
import RewindDialog from "./RewindDialog";
import { latestPoint, planFileName, planMarkdown, rewindApi, rewindErrorKey } from "@/lib/rewind";
import { isSteeredAt, lastRequestIndex } from "@/lib/requests";
import { composerRestore, refusedToStash } from "@/lib/send-restore";
import { dropMessage, messagePrompt, useSessionMessages } from "@/lib/session-messages";
import { dropTaskProposal, useTaskProposals } from "@/lib/task-proposals";
import { describeSchedule } from "@/lib/automations";
import { armTime, endsInUsageLimit, fmtResumeTime, lastUserRequest, resetCandidate, runSessionIds } from "@/lib/resume";
import { latestTurnIndex } from "@/lib/check";
import { useDictation } from "@/hooks/useDictation";
import { MicButton } from "./MicButton";
import { failedSteps, thoughtPreview, workedMs } from "@/lib/steps-line";
import { addQuote, hasNote, QUOTES_MAX, withQuotes, type Quote } from "@/lib/quotes";
import type { PermOverride } from "@/lib/permission";
import { folderTrustCard } from "@/lib/folder-trust";
import { FolderTrustNoticeCard } from "./FolderTrustCard";
import { WindowCaptureDialog } from "./WindowCaptureDialog";
import { captureTextAfter } from "@/lib/window-capture";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ProviderLogo } from "./Sidebar";
import DotMatrixLoader from "./DotMatrixLoader";
import {
  ApprovalCard,
  fmtDuration,
  parsePlan,
  PlanCard,
  ProfilePicker,
  QueueList,
  QueuedMsg,
  ReviewBar,
  SecondOpinionCard,
  SecondOpinionLive,
  SwitchDivider,
  TurnFooter,
  undoTurnFlow,
} from "./ChatExtras";
import { codeText } from "@/lib/backend-codes";
import { turnCanUndo } from "@/lib/folders";
import { reviewRunFor, useReviewRuns, type ReviewRun } from "@/lib/review";
import { useDiffReviewApi } from "@/lib/diff-review-api";
import type { PanelId } from "@/lib/layout";
import type { WorkflowRun } from "@/lib/workflows";
import { DockToggles, ViewSwitch, type MainView } from "./ViewSwitch";
import { SessionBranch } from "./SessionBranch";
import { GoalBar, GoalChip, GoalMenuItem, useGoalCtl } from "./GoalLoopUi";
import { ContextRing } from "./ContextRing";
import { ImageAskCard, MakerMenu } from "./ImageAskCard";
import { firstMaker, isPictureCall, madeWith, rememberMaker, stillWaiting, type ImageMaker } from "@/lib/image-gen";
import { TopBar } from "./TopBar";
import { createPortal } from "react-dom";
import { useSwitchFade } from "@/lib/use-switch-fade";
import { StripSlots } from "@/lib/strip-slots";
import { ICON_BTN, ICON_BTN_SM } from "@/lib/chrome";
import { useTitleFirst } from "@/lib/title-first";
import { fmtTokens, windowLeft } from "./usage-ui";
import { useLast } from "@/lib/use-last";



interface Props {
  session: Session;
  profiles: Profile[];
  /** the first profile listing has returned — before it, a session's
   *  missing profile only means "not loaded yet" */
  profilesLoaded?: boolean;
  /** a session window's own stream; the main window's comes from lib/live-store */
  live?: StreamEvent[];
  running: boolean;
  pendingSwitch: PendingSwitch | null;
  /** may resolve to whether the message went out: a plain message the
   *  backend refuses comes back into the composer (lib/send-restore.ts) */
  onSend: (text: string, attachments?: string[], truncateIdx?: number, permOverride?: PermOverride) => void | Promise<boolean>;
  /** open Settings on its Models page (the permission card's "always run everything") */
  onOpenSettings?: () => void;
  /** the latest turn's diffs on the "All diffs" page (the main window only) */
  onReviewTurn?: (sessionId: string) => void;
  /** open Settings → Usage (the context ring's panel); absent in a session window */
  onOpenUsage?: () => void;
  /** open Customize on the MCP servers or the skills (the same panel); absent in a session window */
  onOpenCustomize?: (tab: "mcp" | "skills") => void;
  /** Settings `mcp_servers`: the + menu's MCP servers */
  mcpServers?: Settings["mcp_servers"];
  /** what a row there does; absent in a session window (it writes no settings) */
  mcpActions?: McpMenuActions;
  /** the model picker's "Add account…" (App's Add account dialog) */
  onAddAccount?: () => void;
  onStop: () => void;
  /** resolves to whether the session is on that account now (the picker then sets a model) */
  onSwitch: (profileId: string) => void | Promise<boolean | void>;
  /** quota-exhausted accept path — switch profile + resend last user msg */
  onSwitchAndRetry: (profileId: string) => void;
  onCancelSwitch: () => void;
  /** `efforts` = the levels the newly effective model accepts (a session
   *  effort outside them is dropped) — undefined when not known yet */
  onModelChange: (model: string | null, efforts?: string[], sessionId?: string) => void;
  onEffortChange: (effort: string | null) => void;
  /** Settings → Models default model for this session's provider */
  settingsModel?: string | null;
  /** Settings → Models defaults of every provider (the picker's other accounts) */
  settingsModels?: Record<string, string>;
  /** each provider's mode, named in the picker before a switch */
  permModes?: Record<string, string>;
  /** Settings → Advanced "Renviel tools for agents" (show_visual among them); default on */
  agentTools?: boolean;
  /** Codex's Persistent can be picked (Settings → Advanced) */
  persistent?: boolean;
  /** agents may ask for pictures (Settings → Advanced → Images): "Make a
   *  picture" in the + menu */
  pictures?: boolean;
  /** Settings → Advanced "Verify after changes": the card that offers a turn
   *  checking the latest change in the in-app browser (lib/browser-verify.ts) */
  verifyAfterChanges?: boolean;
  /** Settings → Memory "Give agents the memory": "Suggest notes from this
   *  session" waits for it (lib/suggest-notes.ts); default on */
  memoryOn?: boolean;
  /** Settings → Memory "Keep agents' proposals without asking": "Suggest
   *  notes" waits while it would keep this turn's notes unseen */
  memoryAutoKeep?: boolean;
  /** Settings → Models default effort for this session's provider */
  settingsEffort?: string | null;
  /** Settings → Advanced "Compact automatically" (the context ring says it) */
  autoCompact?: boolean;
  /** Settings `follow_up`: what Enter does while a turn runs (⌘Enter the other) */
  followUp?: FollowUp;
  /** add a typed message to the running turn now — passed only while the
   *  turn takes mid-way input (lib/steer.ts canSteer); it queues the message
   *  itself when the turn refuses it */
  onSteerText?: (text: string) => void;
  /** ⌘⌥Enter: after the message went, the New session dialog with this
   *  session's folder and account (main window only) */
  onSendAndNew?: () => void;
  /** starred models (Settings `model_favorites`) and their star (main window) */
  modelFavorites?: Settings["model_favorites"];
  onFavorites?: (next: NonNullable<Settings["model_favorites"]>) => void;
  /** Settings `transcript_view` and its switch in the header (main window) */
  transcriptView?: TranscriptView;
  onTranscriptView?: (v: TranscriptView) => void;
  onWorkdirChange: (workdir: string) => void;
  /** the branch chip: move a session that hasn't started onto its own git
   *  branch (true) or back to its folder (false) */
  onWorktree?: (on: boolean) => Promise<void>;
  permMode: string;
  onPermChange: (mode: string) => void;
  /** the session's blocks (OverviewPanel), drawn as a column at the chat's
   *  right while the chat is wide enough (absent = none, a session window) */
  blocks?: React.ReactNode;
  /** a panel is open at the window's right: the blocks column makes room for
   *  the chat until it closes, unless its switch asks for both */
  rightPanel?: boolean;
  /** the header's side-by-side button (SplitButton.tsx; main window only) */
  splitControl?: React.ReactNode;
  /** "While you were away" (lib/recap.ts): the person came back to this session
   *  after a turn ended unseen; `since` = when it was last on screen (ms),
   *  `pending` = approval / question cards waiting, `questions` of them
   *  questions. Main window only. */
  recap?: { since: number; pending: number; questions: number; onDismiss: () => void } | null;
  /** agent ⇄ editor (the switch sits in the header) */
  view: MainView;
  onView: (v: MainView) => void;
  /** which docks show, and their header toggles */
  dock: { right: boolean; bottom: boolean };
  onToggleDock: (d: "right" | "bottom") => void;
  /** a tool panel on / off (the ⋯ menu) */
  onTogglePanel: (p: PanelId) => void;
  onOpenLink: (url: string) => void;
  /** text for the composer from elsewhere (the editor's "Ask the agent") */
  insertRequest?: { sessionId: string; text: string; nonce: number } | null;
  /** a file (absolute path) → the editor view */
  onOpenFile?: (path: string) => void;
  /** arm (ms since the epoch) or cancel (null) "continue automatically
   *  after the usage limit's reset" for this session (lib/resume.ts) */
  onResumeAt?: (at: number | null) => void;
  /** "Trust this folder" on the folder-trust card (src/lib/folder-trust.ts); the
   *  main window only — a session window shows the card without the button */
  onTrustFolder?: () => Promise<void>;
  /** the workflow running on this session (Tasks panel) */
  workflowRun?: WorkflowRun | null;
  onShowTasks?: () => void;
  onStopWorkflow?: () => void;
  /** `/name` prompt shortcuts from settings */
  shortcuts?: Shortcut[];
  /** inline title rename (header double-click) */
  onRename?: (title: string) => void;
  /** the session's own menu beside its title: what the
   *  window does with it (pin, copy its link, its own window, archive,
   *  delete); the chat adds rename, fork and export above them */
  /** the session's menu (components/SessionMenu.tsx), drawn with `kit`; the
   *  chat adds what only it can do: rename in place, fork the last turn,
   *  export, and "Suggest notes" as this chat sees it */
  sessionMenu?: (kit: MenuKit, own: Pick<SessionMenuActions, "rename" | "fork" | "exportFile" | "suggestNotes">) => ReactNode;
  /** open in-session search (⌘F bar) prefilled — from the ⌘K palette */
  findRequest?: { sessionId: string; query: string; nonce: number } | null;
  /** History panel: scroll to (and flash) this message */
  jumpRequest?: { sessionId: string; index: number; nonce: number } | null;
  /** branch a new session from message idx (inclusive) */
  onFork?: (idx: number) => void;
  onPinMessage?: (idx: number, pinned: boolean) => void;
  /** per-session provider capabilities (web search, extra folders) */
  onSessionOptions?: (webSearch: boolean, extraDirs: string[]) => void;
  /** title of the session this one was forked from (null = deleted) */
  forkSourceTitle?: string | null;
  /** `/compare`: the same task on two providers, each in its own worktree */
  onCompare?: () => void;
  /** this session is one side of a comparison: open the side-by-side view */
  onOpenCompare?: () => void;
  onOpenSession?: (id: string) => void;
  /** a command returned an updated session (undo) */
  onSessionUpdated?: (s: Session) => void;
  /** a new session made from this one (a plan's "Implement in a new
   *  session"): list it and show it; its draft is saved already */
  onSeedSession?: (s: Session) => void;
  /** send queue — messages typed while a turn runs */
  queued?: QueuedMsg[];
  onQueue?: (text: string, attachments: string[]) => void;
  /** a task an agent proposed: open it in the scheduled-task editor (main window) */
  onReviewTask?: (p: TaskProposal) => void;
  onRemoveQueued?: (id: string) => void;
  onSendNow?: (id: string) => void;
  /** add a queued message to the running turn instead of waiting — passed only
   *  while the turn takes mid-way input (lib/steer.ts canSteer) */
  onSteerQueued?: (id: string) => void;
  /** a queued card's editor: open it / save its text / close it (the queue
   *  waits while one is open) and move a card one place up (-1) or down (+1) */
  onEditQueuedStart?: (id: string) => void;
  onEditQueued?: (id: string, text: string) => void;
  onEditQueuedCancel?: (id: string) => void;
  onMoveQueued?: (id: string, dir: -1 | 1) => void;
  /** the queue is held — after a usage limit or a failed send (a send or
   *  "Send now" resumes it) */
  queuePaused?: QueuePause | null;
  /** a second opinion streaming for this session: who answers (its card
   *  reads the streamed text itself, lib/live-store.ts `secondLive`) */
  second?: { provider: Provider; label: string } | null;
  onSecondOpinion?: (profileId: string) => void;
  onStopSecond?: () => void;
  /** the session's own window. In the main window the + menu offers "Open in a
   *  new window"; in a session window (`kind: "satellite"`, SessionWindow.tsx) the
   *  header and the + menu drop what belongs to the main window (the view switch,
   *  the dock toggles, the panels, the editor) and the menu offers "Show in the
   *  main window" instead */
  windowing?:
    | { kind: "main"; open: () => void }
    // `split`: one of the main window's side-by-side panes (SplitPane.tsx), a
    // session window's host inside the main window: "Show in the main window"
    // puts it on the left, the header has a close button (`many`: other panes
    // stay) and "Open in its own window" (`popOut`) moves it to a session window
    | { kind: "satellite"; showMain: () => void; split?: SplitPaneProps };
}

interface SplitPaneProps {
  close: () => void;
  many?: boolean;
  popOut?: () => void;
}

/** a side-by-side pane's own header buttons: its own window, and close */
export function SplitPaneButtons({ split }: { split: SplitPaneProps }) {
  const t = useT();
  const closeLabel = t(split.many ? "split.closePane" : "split.close");
  return (
    <TooltipProvider>
      {split.popOut && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" className={ICON_BTN} aria-label={t("split.popOut")} onClick={split.popOut} data-testid="split-popout">
              <AppWindow />
            </button>
          </TooltipTrigger>
          <TooltipContent>{t("split.popOut")}</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className={ICON_BTN} aria-label={closeLabel} onClick={split.close} data-testid="split-close">
            <X />
          </button>
        </TooltipTrigger>
        <TooltipContent>{closeLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Which chat a window-wide key (⌘F, ⌘L, ⌘;) or a dropped file belongs to while
 *  the main window shows two side by side: the one holding focus — the left
 *  one when focus is in neither. */
function ownsWindowInput(root: HTMLElement | null, split: boolean): boolean {
  const a = document.activeElement as HTMLElement | null;
  const inPane = !!a?.closest?.("[data-split-pane]");
  return split ? inPane && !!root?.contains(a) : !inPane;
}


const PERM_OPTIONS = (p: Provider) => providerSpec(p).perm;

const md = renderMarkdown;

/** "14:32" today, "Sep 21 · 14:32" otherwise (ts = unix seconds) */
function msgTime(ts: number | undefined): { short: string; full: string } | null {
  if (!ts) return null;
  const d = new Date(ts * 1000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const today = new Date().toDateString() === d.toDateString();
  return {
    short: today ? time : `${d.toLocaleDateString(uiLocale(), { month: "short", day: "numeric" })} · ${time}`,
    full: d.toLocaleString(uiLocale()),
  };
}

/** local calendar day key for separators */
const dayKey = (ts: number) => new Date(ts * 1000).toDateString();

function DaySeparator({ ts }: { ts: number }) {
  const t = useT();
  const d = new Date(ts * 1000);
  const today = new Date();
  const yest = new Date(today.getTime() - 86400_000);
  const label =
    d.toDateString() === today.toDateString()
      ? t("chat.day.today")
      : d.toDateString() === yest.toDateString()
        ? t("chat.day.yesterday")
        : d.toLocaleDateString(uiLocale(), { weekday: "long", month: "long", day: "numeric" });
  return (
    <div className="flex items-center gap-3 py-1 text-caption text-muted-foreground" role="separator">
      <span className="h-px flex-1 bg-border" />
      {label}
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

function AttachmentChip({ path }: { path: string }) {
  const [broken, setBroken] = useState(false);
  const name = attachmentLabel(path);
  let src: string | null = null;
  if (isThumbable(path) && !broken) {
    try {
      src = convertFileSrc(path);
    } catch {
      src = null; // no Tauri runtime (plain-browser dev)
    }
  }
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        title={path}
        onError={() => setBroken(true)}
        className="h-20 max-w-[180px] rounded-lg border border-border object-cover"
      />
    );
  }
  return (
    <span
      title={path}
      className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-border bg-background/60 px-1.5 py-0.5 text-caption text-muted-foreground"
    >
      <Paperclip className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A CLI's error output, split for the card: the first line worth reading
 *  (the headline) and the lines after it. */
function errorParts(text: string): { head: string; rest: string[] } {
  const lines = text.split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  const head = (lines[0] ?? text).trim();
  return { head: head.length > 240 ? `${head.slice(0, 240).trimEnd()}…` : head, rest: lines.slice(1) };
}

/** lines of the output shown before "N more lines" */
const ERROR_LINES = 4;

/** Error card (2026-10-18; the timeline with dots on a thread read as
 *  unclear, owner): built like the approval card — round icon, title, the
 *  output's first line under it, "Error" at the right — then the next lines
 *  as they were printed, in a box with their line numbers (the first few, the
 *  rest behind "N more lines"), and the footer: Retry (on the last error) and
 *  Copy at the left, "The turn didn't finish" at the right. */
function ErrorCard({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const { head, rest } = errorParts(turnErrorText(text, t));
  const page = turnErrorPage(text);
  const shown = all ? rest : rest.slice(0, ERROR_LINES);
  const hidden = rest.length - shown.length;
  return (
    <div role="alert" className={cn(CARD_W, CARD_SURFACE)}>
      <div className={CARD_HEAD}>
        <CardHeader
          icon={<CircleX aria-hidden />}
          title={t("chat.error.title")}
          desc={head}
          badge={<StatusBadge tone="red">{t("chat.error.badge")}</StatusBadge>}
        />
      </div>
      {shown.length > 0 && (
        <div className={cn("mx-4 mb-3 overflow-x-auto", CARD_INSET, "py-2")}>
          <ol className="text-label leading-[1.6]">
            {shown.map((line, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-5 shrink-0 select-none text-right tabular-nums text-muted-foreground/50" aria-hidden>
                  {i + 2}
                </span>
                <span className="min-w-0 whitespace-pre-wrap break-words text-muted-foreground">{line}</span>
              </li>
            ))}
          </ol>
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="mt-1 pl-8 text-label text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {t("chat.error.moreLines", { n: hidden })}
            </button>
          )}
        </div>
      )}
      <div className={CARD_FOOT}>
        {onRetry && (
          <button type="button" onClick={onRetry} className={PILL.primary}>
            <RotateCcw className="size-3.5" aria-hidden />
            {t("chat.error.retry")}
          </button>
        )}
        {page && (
          <button type="button" onClick={() => void api.openUrl(page).catch(() => {})} className={PILL.soft}>
            {t("chat.error.openCopilot")}
          </button>
        )}
        <ErrorCopy text={text} />
        <span className="ml-auto text-caption text-muted-foreground">{t("chat.error.stopped")}</span>
      </div>
    </div>
  );
}

/** the error card's Copy: a soft pill like Retry, quieter */
function ErrorCopy({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
      className={PILL.soft}
    >
      {done ? <Check className="size-3.5 text-ring" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {done ? t("chat.copied") : t("chat.error.copy")}
    </button>
  );
}

/** compact in-transcript marker; the actionable card sits at the bottom. A
 *  quiet line, no box and no colour (owner, 2026-10-25: the tinted fill and
 *  its stroke drew a second card above the real one; 2026-12-22: orange text
 *  over a card that says the same thing) */
function UsageLimitMarker({ text }: { text: string }) {
  const t = useT();
  return (
    <div className="flex items-start gap-2 px-1 py-1 text-label text-muted-foreground">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium">{t("chat.usageLimit.marker")}</span> — {text}
      </span>
    </div>
  );
}

/** the message rows' 22px icon buttons take clicks over 24×24 (WCAG 2.5.8)
 *  without looking any bigger: an empty ::after a
 *  pixel past each edge. The rows' 2px gaps keep neighbours from overlapping. */
const HIT_24 = "relative after:absolute after:-inset-px after:content-['']";

function CopyButton({ text, label }: { text: string; label?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const name = done ? t("chat.copied") : (label ?? t("chat.copyMessage"));
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      onClick={() => {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
      className={cn("rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", HIT_24)}
    >
      {done ? <Check className="size-3.5 text-ring" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** icon-button used in the per-message action rows */
function MsgAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn("rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", HIT_24)}
    >
      {children}
    </button>
  );
}

/** agent message shell — shared by persisted messages and the live stream */
function AgentBubble({
  provider,
  label,
  ts,
  text,
  streaming = false,
  compact = false,
  pinned = false,
  actions,
  cites,
  body: custom,
}: {
  provider?: Provider | null;
  label: string;
  ts?: number;
  text: string;
  /** the turn's sources: "[n]" in the answer becomes a chip that opens n */
  cites?: Source[];
  streaming?: boolean;
  /** continuation of the previous agent message — no avatar/name row */
  compact?: boolean;
  pinned?: boolean;
  /** hover actions under the text (copy / regenerate / fork / pin) */
  actions?: React.ReactNode;
  /** drawn instead of the text (Claude's /usage as meters); Copy keeps the text */
  body?: React.ReactNode;
}) {
  const time = msgTime(ts);
  const html = streaming ? "" : md(keepAngleText(text));
  const body = useRef<HTMLDivElement>(null);
  // after React set the html: the citation marks become chips (React only
  // writes the html again when it changes, and then this runs again)
  useLayoutEffect(() => {
    if (body.current && cites?.length) linkCitations(body.current, cites);
  }, [html, cites]);
  return (
    <div className={cn("group flex w-full max-w-[92%] items-start gap-3 self-start", compact && "-mt-2")}>
      <div
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/60",
          compact && "invisible"
        )}
        aria-hidden={compact}
      >
        {provider ? (
          <ProviderLogo provider={provider} className="size-4" />
        ) : (
          <Bot className="size-4 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!compact && (
          <div className="mb-1 flex items-baseline gap-2">
            <span className="text-body font-medium">{label}</span>
            {pinned && <Pin className="size-3 self-center text-ring" aria-hidden />}
            {!streaming && time && (
              <time className="text-caption text-muted-foreground" title={time.full}>
                {time.short}
              </time>
            )}
          </div>
        )}
        {streaming ? (
          <StreamBody text={text} />
        ) : custom ? (
          custom
        ) : (
          <div ref={body} data-answer="" className="msg-body text-body leading-relaxed" dangerouslySetInnerHTML={{ __html: html }} />
        )}
        {actions && (
          <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-has-[:focus-visible]:opacity-100">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}

/** Fork and pin, on a request's row and an answer's. */
function ForkPin({ m, idx, onFork, onPin }: { m: ChatMsg; idx?: number; onFork?: (idx: number) => void; onPin?: (idx: number, pinned: boolean) => void }) {
  const t = useT();
  if (idx == null) return null;
  return (
    <>
      {onFork && (
        <MsgAction label={t("chat.msg.fork")} onClick={() => onFork(idx)}>
          <GitBranch className="size-3.5" />
        </MsgAction>
      )}
      {onPin && (
        <MsgAction label={m.pinned ? t("chat.msg.unpin") : t("chat.msg.pin")} onClick={() => onPin(idx, !m.pinned)}>
          {m.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </MsgAction>
      )}
    </>
  );
}

type AnswerActionProps = {
  m: ChatMsg;
  idx?: number;
  onRegenerate?: () => void;
  onAskSecond?: () => void;
  onShowVisual?: () => void;
  onFork?: (idx: number) => void;
  onPin?: (idx: number, pinned: boolean) => void;
};

/** What can be done with an answer: copy, regenerate, a second opinion, show
 *  it as a visual, fork, pin. */
function AnswerActions({ m, idx, onRegenerate, onAskSecond, onShowVisual, onFork, onPin }: AnswerActionProps) {
  const t = useT();
  return (
    <>
      <CopyButton text={m.text} />
      {onRegenerate && (
        <MsgAction label={t("chat.msg.regenerate")} onClick={onRegenerate}>
          <RefreshCw className="size-3.5" />
        </MsgAction>
      )}
      {onAskSecond && (
        <MsgAction label={t("chat.msg.second")} onClick={onAskSecond}>
          <Scale className="size-3.5" />
        </MsgAction>
      )}
      {onShowVisual && (
        <MsgAction label={t("chat.msg.showVisual")} onClick={onShowVisual}>
          <LayoutDashboard className="size-3.5" />
        </MsgAction>
      )}
      <ForkPin m={m} idx={idx} onFork={onFork} onPin={onPin} />
    </>
  );
}

/** A finished turn's one row under its answer: the answer's actions, then the
 *  turn's details (TurnFooter). Memoised on plain props like the other rows. */
const AnswerFoot = memo(function AnswerFoot({
  m,
  idx,
  onRegenerate,
  onAskSecond,
  onShowVisual,
  onFork,
  onPin,
  ...foot
}: AnswerActionProps & { idx: number } & Omit<React.ComponentProps<typeof TurnFooter>, "idx" | "meta" | "ts" | "actions">) {
  return (
    <TurnFooter
      {...foot}
      idx={idx}
      meta={m.turn!}
      ts={m.ts}
      actions={
        m.role === "agent" ? (
          <AnswerActions m={m} idx={idx} onRegenerate={onRegenerate} onAskSecond={onAskSecond} onShowVisual={onShowVisual} onFork={onFork} onPin={onPin} />
        ) : undefined
      }
    />
  );
});

const MsgView = memo(function MsgView({
  m,
  idx,
  onEdit,
  onRetry,
  onRetryError,
  compact = false,
  onFork,
  onRewind,
  onPlan,
  onPin,
  onRegenerate,
  onContinueSecond,
  onAskSecond,
  reviewRun,
  onShowReview,
  cites,
  onShowVisual,
  suggestVisual = false,
  label,
}: {
  m: ChatMsg;
  idx?: number;
  /** the turn's sources, for the answer's "[n]" chips */
  cites?: Source[];
  onEdit?: (idx: number) => void;
  onRetry?: (idx: number) => void;
  /** only on the final error of the transcript — retries the last user turn */
  onRetryError?: () => void;
  compact?: boolean;
  onFork?: (idx: number) => void;
  /** on a request: "Rewind to here…" (RewindDialog) */
  onRewind?: (idx: number) => void;
  /** on a plan: implement it in a new session, save it as Markdown (stable) */
  onPlan?: { implement: (idx: number) => Promise<void>; save: (items: PlanItem[]) => Promise<void> };
  onPin?: (idx: number, pinned: boolean) => void;
  /** only on the latest agent reply — re-runs the user turn before it */
  onRegenerate?: () => void;
  /** on a second-opinion card: switch the session to that account */
  onContinueSecond?: (m: ChatMsg) => void;
  /** on the latest agent reply: ask another account for a second opinion */
  onAskSecond?: () => void;
  /** on a second-opinion card that answered a diff review: what came of it */
  reviewRun?: ReviewRun | null;
  /** …and the way to its findings (the Changes panel) */
  onShowReview?: () => void;
  /** on the latest reply of a Claude / Codex turn that drew nothing: ask for
   *  it as a visual (show_visual) */
  onShowVisual?: () => void;
  /** …offered in the open, under the reply, when the request asked for a
   *  chart or the like and only text came back */
  suggestVisual?: boolean;
  /** the name of the account that wrote it, as it is shown everywhere
   *  (`account-name.ts stampedAccountName`); else the stored label */
  label?: string | null;
}) {
  const t = useT();
  const forkPin = <ForkPin m={m} idx={idx} onFork={onFork} onPin={onPin} />;
  // handoffs are silent — recorded in session.handoffs, never rendered
  if (m.role === "system" && m.kind === "handoff") {
    return null;
  }
  // provider/account switch divider (models + the handoff note)
  if (m.role === "system" && m.kind === "switch") {
    return <SwitchDivider m={m} />;
  }
  // bare carrier of a tool-only turn's summary — the footer renders it
  if (m.role === "system" && m.kind === "turn") {
    return null;
  }
  if (m.role === "plan") {
    const items = parsePlan(m.detail);
    return (
      <PlanCard
        items={items}
        actions={idx != null && onPlan ? { implement: () => onPlan.implement(idx), save: () => onPlan.save(items) } : undefined}
      />
    );
  }
  if (m.role === "agent" && m.kind === "second") {
    return (
      <SecondOpinionCard
        m={m}
        label={label}
        onContinue={onContinueSecond ? () => onContinueSecond(m) : undefined}
        review={reviewRun}
        onShowReview={onShowReview}
      />
    );
  }
  // a tool the retired Cursor CLI was refused, in an old transcript: its card went with it
  if (m.role === "system" && m.kind === "permission") {
    return null;
  }
  // the card at the end of the transcript draws the folder-trust note (FolderTrustNoticeCard)
  if (m.role === "system" && m.kind === "foldertrust") {
    return null;
  }
  if (m.role === "system" && m.kind === "usagelimit") {
    return <UsageLimitMarker text={m.text} />;
  }
  if (m.role === "system" && m.kind === "error") {
    return <ErrorCard text={m.text} onRetry={onRetryError} />;
  }
  if (m.role === "system") {
    // a note the runner kept (context compacted, a refused tool): its detail words it in this language
    return (
      <div className="text-center text-label text-muted-foreground">
        {m.kind === "info" ? noticeText(m.text, m.detail, t) : m.text}
      </div>
    );
  }
  if (m.role === "reasoning") {
    return <ThinkingStage text={m.text} />;
  }
  // tool calls render as collapsed stage rows in the scrollback
  if (m.role === "tool") {
    return <ToolStage name={m.kind} detail={m.text} />;
  }
  if (m.role === "user") {
    const time = msgTime(m.ts);
    return (
      <div className="group flex max-w-[80%] flex-col items-end self-end [&>*]:pointer-events-auto">
        <div className="rounded-xl rounded-br-md bg-secondary px-3.5 py-2.5 text-body leading-relaxed shadow-sm">
          <div className="msg-body" dangerouslySetInnerHTML={{ __html: md(keepAngleText(m.text, true)) }} />
          {m.attachments?.length ? (
            <div className="mt-2 flex flex-wrap justify-end gap-1.5">
              {m.attachments.map((a) => (
                <AttachmentChip key={a} path={a} />
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-0.5 pt-1">
          {m.pinned && <Pin className="mr-0.5 size-3 text-ring" aria-label={t("chat.msg.pin")} />}
          <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-has-[:focus-visible]:opacity-100">
          <CopyButton text={m.text} />
          {idx != null && onEdit && (
            <MsgAction label={t("chat.msg.edit")} onClick={() => onEdit(idx)}>
              <PencilLine className="size-3.5" />
            </MsgAction>
          )}
          {idx != null && onRetry && (
            <MsgAction label={t("chat.msg.retry")} onClick={() => onRetry(idx)}>
              <RotateCcw className="size-3.5" />
            </MsgAction>
          )}
          {idx != null && onRewind && (
            <MsgAction label={t("rewind.menu")} onClick={() => onRewind(idx)}>
              <History className="size-3.5" />
            </MsgAction>
          )}
          {forkPin}
          {time && (
            <time className="ml-1 text-caption tabular-nums text-muted-foreground" title={time.full}>
              {time.short}
            </time>
          )}
          </span>
        </div>
      </div>
    );
  }
  // Claude's /usage answer: its windows as meters (lib/claude-usage.ts)
  const usage = m.provider === "claude" ? parseClaudeUsage(m.text) : null;
  const bubble = (
    <AgentBubble
      body={usage ? <UsageMeters usage={usage} /> : undefined}
      provider={m.provider}
      label={label ?? m.profile_label ?? t("chat.agent")}
      ts={m.ts}
      text={m.text}
      compact={compact}
      pinned={m.pinned}
      cites={cites}
      actions={
        // a turn's answer has them on the turn's own row (AnswerFoot): one row, not two
        m.turn ? null : (
          <AnswerActions
            m={m}
            idx={idx}
            onRegenerate={onRegenerate}
            onAskSecond={onAskSecond}
            onShowVisual={suggestVisual ? undefined : onShowVisual}
            onFork={onFork}
            onPin={onPin}
          />
        )
      }
    />
  );
  if (!(onShowVisual && suggestVisual)) return bubble;
  return (
    <>
      {bubble}
      {/* where the agent's text starts (past the avatar) */}
      <div className="ml-10 mt-1.5">
        <button type="button" onClick={onShowVisual} className={PILL.soft}>
          <LayoutDashboard className="size-3.5" />
          {t("chat.msg.showVisual")}
        </button>
      </div>
    </>
  );
});

/* ------- stage rows (thinking / tool calls) ------- */

function toolIcon(name: string) {
  if (name === "command" || name === "Bash" || name === "shell")
    return <SquareTerminal className="size-3.5" />;
  if (
    name === "file_change" ||
    name === "Write" ||
    name === "Edit" ||
    name === "MultiEdit" ||
    name === "NotebookEdit"
  )
    return <FileDiff className="size-3.5" />;
  if (name === "web_search" || name === "web_open" || name === "web_find" || name === "WebSearch" || name === "WebFetch")
    return <Globe className="size-3.5" />;
  if (name === "Read" || name === "Grep" || name === "Glob")
    return <BookOpen className="size-3.5" />;
  if (name === "view_image" || name === "image_generation" || name === "image")
    return <ImageIcon className="size-3.5" />;
  if (name === "waiting") return <Clock className="size-3.5" />;
  return <Plug className="size-3.5" />;
}

/** open_session_html's and session_file's refusals in words */
function fileOpenError(e: string, t: (key: I18nKey, vars?: Record<string, string | number>) => string): string {
  if (e.includes("file:missing")) return t("chat.file.missing");
  if (e.includes("file:outside")) return t("chat.file.outside");
  if (e.includes("file:remote")) return t("chat.file.remote");
  return e.replace(/^Error:\s*/, "");
}

/** a tool call's row title in plain words (lib/tool-label.ts for most tools) */
function toolLabel(
  name: string,
  detail: string,
  t: (key: I18nKey, vars?: Record<string, string | number>) => string,
  /** still running: an action said as it happens ("Making the picture…") */
  running = false,
  /** the call's result (a device row names its device from it) */
  row: ToolRowContext = {},
) {
  const first = detail.split("\n")[0] ?? "";
  if (running) t = runningT(t);
  if (isPictureCall(name, detail)) {
    const by = madeWith(row.output);
    return running ? t("chat.imageGen.making") : by ? t("chat.imageGen.madeWith", { name: showInvisible(by) }) : stillWaiting(row.output) ? t("chat.imageGen.waited") : row.ok === false ? t("chat.imageGen.notMade") : t("chat.imageGen.made");
  }
  switch (name) {
    case "command":
    case "Bash":
      // plain words; the exact command is in the opened row
      return commandLabel(detail, t);
    case "web_open":
      return t("chat.stage.opened", { target: first });
    case "web_find":
      return t("chat.stage.found", { target: first });
    // an image the agent looked at / made (codex app-server items)
    case "view_image":
      return t("chat.stage.viewedImage", { target: first.split(/[\\/]/).pop() ?? first });
    // Codex waits on purpose (its sleep tool)
    case "waiting":
      return t("chat.stage.waited", { target: first });
    case "image_generation":
      return first ? t("chat.stage.madeImageOf", { target: first }) : t("chat.stage.madeImage");
    case "image":
      return t("chat.stage.image");
    case "mcp__renviel__show_visual":
      return running ? t("visual.making") : t("visual.shown");
    case "mcp__renviel__update_visual":
      return running ? t("visual.updating") : t("visual.updated");
    // the project's check, running after the turn (check.rs)
    case "check":
      return t("check.running", { cmd: first });
    // files, searches, subagents, MCP tools…: plain words, never the raw input
    default:
      return toolPhrase(name, detail, t, row);
  }
}

function StageRow({
  icon,
  label,
  children,
  defaultOpen = false,
  live = false,
  badge,
}: {
  icon: React.ReactNode;
  label: string;
  children?: React.ReactNode;
  /** open while true — follows it (a live step closes once the next one
   *  starts) until the person opens or closes it */
  defaultOpen?: boolean;
  live?: boolean;
  /** shown after the label (a tool call's outcome) */
  badge?: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setOpen(defaultOpen);
  }, [defaultOpen]);
  const expandable = children != null;
  return (
    <div className="min-w-0 max-w-full self-start text-label">
      <button
        onClick={() => {
          if (!expandable) return;
          touched.current = true;
          setOpen((o) => !o);
        }}
        aria-expanded={expandable ? open : undefined}
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-left text-muted-foreground",
          expandable && "hover:text-foreground",
          !expandable && "cursor-default"
        )}
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-transform",
            open && "rotate-90",
            !expandable && "invisible"
          )}
        />
        <span className="shrink-0">{icon}</span>
        {/* the running step's title shimmers, then settles to plain text */}
        <span className={cn("truncate", live && "working-shimmer")}>{label}</span>
        {badge}
      </button>
      {open && children && typeof children === "string" && (
        <div className="ml-[22px] mt-1 max-h-72 overflow-y-auto rounded-md border border-border/60 bg-secondary/40 p-2 text-label leading-relaxed text-foreground/80 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <DiffAware text={children} />
        </div>
      )}
      {open && children && typeof children !== "string" && <div className="ml-[22px] mt-1 min-w-0">{children}</div>}
    </div>
  );
}

/** colors +/- lines when the body looks like a unified diff */
function DiffAware({ text }: { text: string }) {
  const lines = text.split("\n");
  const isDiff =
    lines.some((l) => l.startsWith("@@")) ||
    lines.filter((l) => /^[+-](?![+-]{2})/.test(l)).length >= Math.max(2, lines.length * 0.3);
  if (!isDiff) return <>{text}</>;
  return (
    <>
      {lines.map((l, i) => (
        <div
          key={i}
          className={cn(
            "-mx-2 px-2",
            l.startsWith("+") && !l.startsWith("+++") && "bg-ok/10 text-ok",
            l.startsWith("-") && !l.startsWith("---") && "bg-destructive/10 text-destructive",
            l.startsWith("@@") && "text-info"
          )}
        >
          {l || " "}
        </div>
      ))}
    </>
  );
}

/** A run of a turn's steps as ONE line, its text starting where the answer's
 *  does (owner, 2026-12-22): "Worked for 22s", the thinking and the steps in
 *  order behind it. Thinking stands alone while nothing has followed it, when
 *  nothing else was done, and in the "Thinking" view. */
const StageRun = memo(function StageRun({
  items,
  msgs,
  worked = null,
  live = false,
  view,
}: {
  items: { key: string; m: ChatMsg; body?: string | null }[];
  /** the transcript, to time a stored run's thinking (absent while live) */
  msgs?: ChatMsg[];
  /** how long the finished run worked (lib/steps-line.ts), ms */
  worked?: number | null;
  live?: boolean;
  /** the transcript's view mode (lib/transcript-view.ts) */
  view?: ViewOpenness;
}) {
  // "Answers only": the steps aren't drawn, the agent's visuals still are
  if (view?.hideSteps) return <StageVisuals items={items} live={live} />;
  let lead = 0;
  while (lead < items.length && items[lead].m.role === "reasoning") lead++;
  const only = lead === items.length;
  const apart = lead > 0 && (only || (!!view?.thinking && !view.steps));
  const rest = apart ? items.slice(lead) : items;
  return (
    <>
      {apart && (
        <ReasoningDisclosure
          text={items
            .slice(0, lead)
            .map((x) => x.m.text)
            .join("\n\n")}
          live={live && only}
          defaultOpen={!!view?.thinking}
          seconds={msgs ? thoughtSeconds(items[0].m, items[lead]?.m ?? msgs[Number(items[lead - 1].key) + 1]) : null}
        />
      )}
      {rest.length > 0 && <StageGroup items={rest} msgs={msgs} worked={worked} live={live} view={view} />}
    </>
  );
});

/** a run's visuals alone ("Answers only": no steps, the agent's drawings stay) */
function StageVisuals({ items, live }: { items: { key: string; m: ChatMsg }[]; live: boolean }) {
  const visuals = items.filter(({ m }) => m.role !== "reasoning" && isVisualRow(m.kind, m.text));
  const last = items[items.length - 1]?.m;
  return (
    <>
      {visuals.map(({ key, m }) => (
        <div key={`v${key}`} className="w-full min-w-0">
          <VisualOf detail={m.text} view={toolViewOf(m.tool, live)} running={live && m === last} />
        </div>
      ))}
    </>
  );
}

/** How long a stretch of thinking took: from its first row to the row after
 *  it (null when either time is missing or the gap is implausible). */
function thoughtSeconds(first: ChatMsg, next: ChatMsg | undefined): number | null {
  if (!first.ts || !next?.ts || next.ts < first.ts) return null;
  const s = next.ts - first.ts;
  return s >= 1 && s <= 3600 ? s : null;
}

/** a turn's steps and thinking under one line: "3 steps" while they run, then
 *  how long it worked and, in the same breath, a step that failed. A click
 *  shows them (live: the step running now is open inside). */
function StageGroup({
  items,
  msgs,
  worked = null,
  live = false,
  view,
}: {
  items: { key: string; m: ChatMsg; body?: string | null }[];
  msgs?: ChatMsg[];
  worked?: number | null;
  live?: boolean;
  view?: ViewOpenness;
}) {
  const t = useT();
  const list = useId();
  // "Verbose" starts it open; a click of the person's own wins from then on
  const [open, setOpen] = useState(!!view?.steps);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setOpen(!!view?.steps);
  }, [view?.steps]);
  if (!items.length) return null;
  const last = items[items.length - 1].m;
  const steps = items.filter(({ m }) => m.role !== "reasoning").length;
  // while it runs a failed step may still be put right: the line says it after
  const failed = live ? 0 : failedSteps(items.map(({ m }) => m));
  // the agent's visuals: the answer's own, drawn whatever the steps' state, at
  // the chat column's full width (an iframe in the steps' shrink-wrapped column
  // took its default 300 px)
  const visuals = items.filter(({ m }) => m.role !== "reasoning" && isVisualRow(m.kind, m.text));
  return (
    <>
    <div className="ml-10 flex min-w-0 max-w-[calc(100%_-_2.5rem)] flex-col self-start" data-testid="steps">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? list : undefined}
        onClick={() => {
          touched.current = true;
          setOpen((o) => !o);
        }}
        className="-ml-1.5 flex min-h-6 min-w-0 items-center gap-1.5 self-start rounded-md px-1.5 text-left text-label text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span className="shrink-0">
          {!live && worked != null
            ? t("steps.worked", { t: fmtDuration(worked, t) })
            : steps === 1
              ? t("chat.steps.one")
              : t("chat.steps.many", { n: steps })}
        </span>
        {failed > 0 && <StatusBadge tone="red">{failed === 1 ? t("steps.failed.one") : t("steps.failed.many", { n: failed })}</StatusBadge>}
        <ChevronRight className={cn("size-3 shrink-0 transition-transform duration-200", open && "rotate-90")} aria-hidden />
      </button>
      {open && (
        <div id={list} className="ml-0.5 mt-0.5 border-l border-border pl-2">
          {items.map(({ key, m, body }, i) => {
            const now = live && i === items.length - 1;
            return (
              // rows stagger in 20 ms apart when the group opens (styles.css)
              <div key={key} className="stagger-in" style={{ "--i": Math.min(i, 12) } as React.CSSProperties}>
                {m.role === "reasoning" ? (
                  <ThinkingStage
                    text={m.text}
                    live={now}
                    open={!!view?.thinking}
                    seconds={live ? null : thoughtSeconds(m, items[i + 1]?.m ?? msgs?.[Number(key) + 1])}
                  />
                ) : (
                  <ToolStage name={m.kind} detail={m.text} body={body} live={now} view={toolViewOf(m.tool, live)} />
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* a picture being made shows its canvas even while the steps are folded */}
      {!open && live && last.role !== "reasoning" && isPictureCall(last.kind, last.text) && <ImageGenCard detail={last.text} />}
    </div>
    {visuals.map(({ key, m }) => (
      <div key={`v${key}`} className="w-full min-w-0">
        <VisualOf detail={m.text} view={toolViewOf(m.tool, live)} running={live && m === last} />
      </div>
    ))}
    </>
  );
}

function ThinkingStage({ text, live = false, open = false, seconds = null }: { text: string; live?: boolean; open?: boolean; seconds?: number | null }) {
  const t = useT();
  const first = thoughtPreview(text);
  return (
    <StageRow
      icon={<Brain className="size-3.5" />}
      label={live ? t("chat.stage.thinking") : `${thoughtLabel(seconds, t)}${first ? `: ${first}` : ""}`}
      defaultOpen={live || open}
      live={live}
    >
      {text}
    </StageRow>
  );
}

function ToolStage({
  name,
  detail,
  body,
  live = false,
  view = null,
}: {
  name: string;
  detail: string;
  body?: string | null;
  live?: boolean;
  /** the call's outcome and output (CLIs with call ids: Claude, Codex) */
  view?: ToolView | null;
}) {
  const t = useT();
  const running = view ? view.status === "running" : live;
  const badge = view ? <ToolBadge view={view} /> : undefined;
  const label = toolLabel(name, detail, t, running, { output: view?.output, ok: view?.status === "ok" });
  // a picture being made: its canvas instead of a row (the pictures land on
  // the row once it is done)
  // (while the person is still asked, the row says that instead)
  if (running && isPictureCall(name, detail))
    return <ImageGenCard detail={detail} asking={<StageRow icon={toolIcon("image")} label={t("chat.imageGen.asking")} live>{detail}</StageRow>} />;
  // code the agent is writing (file contents, an edit, a patch) reads like
  // an editor pane — open while it's happening, a click away afterwards;
  // what a command prints, likewise
  if (body || view?.output || view?.images.length) {
    return (
      <StageRow icon={toolIcon(name)} label={label} live={running} defaultOpen={live && running} badge={badge}>
        {body ? <EditorBody path={looksLikePath(detail) ? detail : null} text={body} live={running} /> : <ToolCommand text={detail} />}
        {view && <ToolOutput view={view} />}
        {view && view.images.length > 0 && <ImageStrip images={view.images} className="mt-1" />}
      </StageRow>
    );
  }
  return (
    <StageRow icon={toolIcon(name)} label={label} live={running} badge={badge}>
      {detail}
    </StageRow>
  );
}


/** where a visual's links open (the chat's own handler: the in-app browser) */
const OpenLinkContext = createContext<(href: string) => void>(() => {});

/** a show_visual call: the visual once its result names it, a placeholder while
 *  the agent writes it, nothing when it failed (the row says why) */
function VisualOf({ detail, view, running }: { detail: string; view?: ToolView | null; running: boolean }) {
  const ref = visualRef(view?.output);
  const title = ref?.title || visualTitle(detail);
  const onOpenLink = useContext(OpenLinkContext);
  if (ref) return <VisualCard session={ref.session} id={ref.id} title={title} onOpenLink={onOpenLink} />;
  if (running || view?.status === "running") return <VisualPending title={title} />;
  return null;
}

/** a tool's full request above its output (the row's label is cut to one
 *  line): "Input", the exact text and a copy button */
function ToolCommand({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="group/in relative rounded-md border border-border/60 bg-secondary/40 px-2 py-1 text-label leading-relaxed text-foreground/80 whitespace-pre-wrap [overflow-wrap:anywhere]">
      <span className="mb-0.5 block font-sans text-caption text-muted-foreground">{t("chat.tool.input")}</span>
      {text}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          });
        }}
        title={t("chat.tool.copyInput")}
        aria-label={t("chat.tool.copyInput")}
        className="absolute right-1 top-1 grid size-5 place-items-center rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/in:opacity-100"
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </button>
    </div>
  );
}

const looksLikePath = (s: string) => /[\\/]|\.[a-z0-9]{1,6}$/i.test(s.trim()) && !/\s{2,}|\n/.test(s);

/** file extension → highlight.js language */
const LANG_BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp", rb: "ruby", php: "php",
  json: "json", css: "css", scss: "scss", html: "xml", htm: "xml", xml: "xml", svg: "xml",
  md: "markdown", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", yml: "yaml", yaml: "yaml",
  toml: "ini", ini: "ini", sql: "sql", lua: "lua", dart: "dart", vue: "xml",
};

/** a short key that changes with the text (FNV-1a) */
function textKey(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `${text.length}:${(h >>> 0).toString(36)}`;
}

/** An editor-style view of code the agent writes: file header, line
 *  numbers, syntax colors — or +/- colored lines for a diff. */
function EditorBody({ path, text, live = false }: { path: string | null; text: string; live?: boolean }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const lines = text.replace(/\n$/, "").split("\n");
  // a diff that grows while the agent writes it (Codex patch updates): the
  // rows that just arrived fade in, the ones already shown stay still
  const seen = useRef(live ? 0 : lines.length);
  const fresh = live ? seen.current : lines.length;
  useEffect(() => {
    seen.current = lines.length;
  });
  const isDiff =
    lines.some((l) => l.startsWith("@@")) ||
    lines.filter((l) => /^[+-](?![+-]{2})/.test(l)).length >= Math.max(2, lines.length * 0.3);
  const added = isDiff ? lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length : 0;
  const removed = isDiff ? lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length : 0;
  const ext = path?.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
  const lang = LANG_BY_EXT[ext];
  useEffect(() => {
    if (ref.current && !isDiff) void highlightIn(ref.current);
  }, [text, isDiff]);
  const name = path?.split(/[\\/]/).pop();
  return (
    <div className="editor-card overflow-hidden rounded-lg border border-border bg-background text-label">
      <div className="flex min-w-0 items-center gap-2 border-b border-border bg-secondary/60 px-2.5 py-1.5">
        <FileText className="size-3.5 shrink-0 opacity-70" aria-hidden />
        {name ? (
          <span className="min-w-0 truncate text-foreground" title={path ?? undefined}>
            {name}
            <span className="ml-1.5 text-muted-foreground">{path && path !== name ? path.slice(0, -name.length) : ""}</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{lang ?? t("chat.code")}</span>
        )}
        {isDiff && (
          <span className="shrink-0 tabular-nums">
            <span className="text-ok">+{added}</span>{" "}
            <span className="text-destructive">−{removed}</span>
          </span>
        )}
        <button
          type="button"
          className="ml-auto flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            });
          }}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          {copied ? t("chat.copied") : t("chat.copy")}
        </button>
      </div>
      <div ref={ref} className="max-h-80 overflow-auto font-mono leading-[1.55]">
        <div className="flex min-w-max">
          <div className="sticky left-0 select-none border-r border-border bg-background px-2 py-1.5 text-right text-muted-foreground/70 tabular-nums" aria-hidden>
            {lines.map((_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          {isDiff ? (
            <div className="flex-1 py-1.5">
              {lines.map((l, i) => (
                <div
                  key={i}
                  className={cn(
                    "whitespace-pre px-2.5",
                    i >= fresh && "diff-row-in",
                    l.startsWith("+") && !l.startsWith("+++") && "bg-ok/10 text-ok",
                    l.startsWith("-") && !l.startsWith("---") && "bg-destructive/10 text-destructive",
                    l.startsWith("@@") && "text-info"
                  )}
                >
                  {l || " "}
                </div>
              ))}
            </div>
          ) : (
            <pre className="m-0 flex-1 bg-transparent px-2.5 py-1.5">
              {/* keyed on the text: hljs replaced React's text node with its spans and
                  marked the element done, so an update (a streamed edit) lost both
                  the new text's colours and, at times, the text itself */}
              <code key={textKey(text)} className={lang ? `language-${lang}` : undefined}>{lines.join("\n")}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}

type TurnTokens = { input: number; output: number; cached?: number; estimated: boolean };

/** "↑ 44.0K ↓ 1.2K" (CLI-reported so far) or "~1.2K tokens" (guessed
 *  from the streamed text while the CLI reports nothing) */
export function TokenCount({ usage }: { usage: TurnTokens }) {
  const t = useT();
  if (usage.estimated)
    return <span title={t("chat.tokens.estTitle")}>{t("chat.tokens.est", { n: fmtTokens(usage.output) })}</span>;
  const title = usage.cached
    ? t("chat.tokens.liveTitleCached", {
        in: fmtTokens(usage.input),
        cached: fmtTokens(usage.cached),
        out: fmtTokens(usage.output),
      })
    : t("chat.tokens.liveTitle", { in: fmtTokens(usage.input), out: fmtTokens(usage.output) });
  return (
    <span title={title}>
      ↑ {fmtTokens(usage.input)} ↓ {fmtTokens(usage.output)}
    </span>
  );
}

/** "Thinking… · 12s · ↑ 44.0K ↓ 1.2K" — the current step and
 *  what the turn has spent so far, live */
function WorkingLine({
  step,
  sessionId,
  idle,
  usage,
}: {
  step: string;
  sessionId: string;
  idle: boolean;
  /** the stream's latest numbers (null until the first) */
  usage: TurnTokens | null;
}) {
  const t = useT();
  const [start, setStart] = useState(() => Date.now());
  const [backendStep, setBackendStep] = useState<string | null>(null);
  const [backendUsage, setBackendUsage] = useState<TurnTokens | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, []);
  // this line remounts when the user comes back to a running session (and
  // the live stream starts empty) — take the turn's real start, latest
  // step and tokens from the backend instead of counting from 0s
  useEffect(() => {
    let live = true;
    api
      .runningTurns()
      .then((turns) => {
        const r = turns.find((x) => x.session_id === sessionId);
        if (!live || !r) return;
        if (r.started > 0) setStart(Math.min(Date.now(), r.started * 1000));
        setBackendStep(r.step);
        if (r.tokens_in || r.tokens_out)
          setBackendUsage({ input: r.tokens_in, output: r.tokens_out, estimated: r.tokens_estimated });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sessionId]);
  // live events win as soon as the stream says anything
  const label = idle && backendStep ? stepLabel(backendStep, t) : step;
  const tokens = usage ?? backendUsage;
  const s = Math.max(0, Math.floor((now - start) / 1000));
  const elapsed = clockText(s);
  // a plain status line (owner, 2026-10-27: the pill
  // with a 14px provider logo in a spinning ring looked cheap): Renviel's own
  // mark animating in the avatars' column, the step shimmering beside it (a
  // new one rolls in), then the time and the tokens, muted. No "Esc to stop"
  // (Esc still stops).
  return (
    <div className="flex min-w-0 max-w-[92%] items-center gap-3 self-start" role="status" aria-live="polite">
      <span className="grid size-7 shrink-0 place-items-center" aria-hidden>
        <DotMatrixLoader size={18} label="" />
      </span>
      <span className="min-w-0 overflow-hidden">
        <span key={label} className="roll-in working-shimmer block truncate text-body font-medium">
          {label}
        </span>
      </span>
      <span className="shrink-0 text-label tabular-nums text-muted-foreground">
        {elapsed}
        {tokens && (
          <>
            {" · "}
            <TokenCount usage={tokens} />
          </>
        )}
      </span>
    </div>
  );
}

const LiveEvent = memo(function LiveEvent({
  e,
  provider,
  label,
}: {
  e: StreamEvent;
  provider: Provider;
  /** profile label — same name the finished message will carry */
  label?: string;
}) {
  const t = useT();
  switch (e.type) {
    case "text":
      return <AgentBubble provider={provider} label={label ?? t("chat.agent")} text={e.text} streaming />;
    case "reasoning":
      return <ThinkingStage text={e.text} live />;
    case "tool":
      return <ToolStage name={e.name} detail={e.detail} body={e.body} live />;
    case "plan":
      return <PlanCard items={e.items} live />;
    // the turn's subagents, as the Tasks panel lists them
    case "agents":
      return <AgentActivity items={e.items} />;
    // Claude Code's background commands and watches (what keeps the CLI open
    // after the model answered)
    case "tasks":
      return <BackgroundTasks items={e.items} />;
    // an API call failed and is retried; a note about the turn (context compacted…)
    case "retry":
      return (
        <div className="text-center text-caption text-muted-foreground" role="status">
          {t("chat.retry", { attempt: e.attempt, max: e.max })}
        </div>
      );
    case "notice":
      return <div className="text-center text-label text-muted-foreground">{noticeText(e.message, e.detail, t)}</div>;
    case "usage_limit":
      return <UsageLimitMarker text={e.message} />;
    case "error":
      return <ErrorCard text={e.message} />;
    // typed mid-turn and taken in by the running turn (Codex turn/steer)
    case "steered":
      return (
        <div className="flex max-w-[80%] flex-col items-end self-end">
          <div className="rounded-xl rounded-br-md bg-secondary px-3.5 py-2.5 text-body leading-relaxed shadow-sm">
            <div className="msg-body" dangerouslySetInnerHTML={{ __html: md(keepAngleText(e.text, true)) }} />
          </div>
          <span className="mt-1 text-caption text-muted-foreground">{t("chat.queue.steered")}</span>
        </div>
      );
    default:
      return null;
  }
});

function EmptySession({
  provider,
  label,
  workdir,
  shortcuts,
  onPick,
}: {
  provider: Provider;
  label?: string;
  workdir: string;
  shortcuts: Shortcut[];
  onPick: (text: string) => void;
}) {
  const t = useT();
  const starters: I18nKey[] = ["chat.empty.s1", "chat.empty.s2", "chat.empty.s3", "chat.empty.s4"];
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center py-10 text-center">
      <div className="flex size-11 items-center justify-center rounded-2xl border border-border bg-secondary/60">
        <ProviderLogo provider={provider} className="size-5" />
      </div>
      <div className="mt-3 text-title font-semibold">{t("chat.empty.title")}</div>
      <div className="mt-1 max-w-full truncate text-label text-muted-foreground" title={workdir}>
        {label ? `${label} · ` : ""}
        {t("chat.empty.in", { dir: workdir.split(/[\\/]/).filter(Boolean).pop() ?? workdir })}
      </div>
      <div className="mt-5 grid w-full grid-cols-1 gap-2 @md/chat:grid-cols-2">
        {starters.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => onPick(t(k))}
            className="flex items-start gap-2 rounded-xl border border-border bg-secondary/30 px-3 py-2.5 text-left text-body transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Sparkles className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {t(k)}
          </button>
        ))}
      </div>
      {shortcuts.length > 0 && (
        <div className="mt-4 w-full">
          <div className="mb-1.5 text-caption font-medium text-muted-foreground">
            {t("chat.empty.shortcuts")}
          </div>
          <div className="flex flex-wrap justify-center gap-1.5">
            {shortcuts.map((sc) => (
              <button
                key={sc.name}
                type="button"
                title={sc.prompt}
                onClick={() => onPick(sc.prompt)}
                className="rounded-full border border-border px-2.5 py-0.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                /{sc.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A message another session's agent left for this one: the person sends it,
 *  moves it to the message box or ignores it (lib/session-messages.ts). */
function SessionMessageCard({ msg, onSend, onDraft, onIgnore }: { msg: SessionMessage; onSend: () => void; onDraft: () => void; onIgnore: () => void }) {
  const t = useT();
  // a word passed between agents: the person's avatar brings it
  return (
    <SuggestionCard
      topic="handoff"
      footer={
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" data-outcome="accepted" onClick={onSend} className={PILL.primary}>
            {t("msg.send")}
          </button>
          <button type="button" data-outcome="accepted" onClick={onDraft} className={PILL.soft}>
            {t("msg.toDraft")}
          </button>
          <button type="button" data-outcome="dismissed" onClick={onIgnore} className={PILL.quiet}>
            {t("msg.ignore")}
          </button>
        </div>
      }
    >
      <p className="text-body font-medium text-foreground">{t("msg.title", { from: showInvisible(msg.from_title || msg.from) })}</p>
      <p className="mt-0.5 text-label text-muted-foreground">{t("msg.body")}</p>
      <div className={cn("mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-body leading-relaxed", CARD_INSET, "py-2")} data-testid="session-message">
        {showInvisible(msg.text)}
      </div>
    </SuggestionCard>
  );
}

/** A scheduled task the agent proposed: reviewed and set up in the editor,
 *  never by the agent (task_proposals.rs). */
function TaskProposalCard({ p, onReview, onDismiss }: { p: TaskProposal; onReview?: () => void; onDismiss: () => void }) {
  const t = useT();
  return (
    <SuggestionCard
      topic="automations"
      footer={
        <div className="flex flex-wrap items-center gap-1.5">
          {onReview && (
            <button type="button" data-outcome="accepted" onClick={onReview} className={PILL.primary}>
              {t("taskp.review")}
            </button>
          )}
          <button type="button" data-outcome="dismissed" onClick={onDismiss} className={PILL.quiet}>
            {t("taskp.dismiss")}
          </button>
        </div>
      }
    >
      <p className="text-body font-medium text-foreground">{t("taskp.title", { name: showInvisible(p.name) })}</p>
      <p className="mt-0.5 text-label text-muted-foreground">
        {describeSchedule({ kind: "cron", expr: p.cron }, t, currentLang())} · {p.mode === "branch" ? t("auto.mode.branch") : t("auto.mode.readonly")}
      </p>
      <div className={cn("mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-body leading-relaxed", CARD_INSET, "py-2")} data-testid="task-proposal">
        {showInvisible(p.prompt)}
      </div>
      <p className="mt-2 text-label text-muted-foreground">{t("taskp.note")}</p>
    </SuggestionCard>
  );
}

/** the actionable quota card — once, at the end of the transcript */
function UsageLimitCard({
  others,
  provider,
  onSwitch,
  resetAt,
  armedAt,
  onResume,
}: {
  others: Profile[];
  provider: Provider;
  onSwitch: (profileId: string) => void;
  /** when the limit lifts, if known (message text, else the quota snapshot);
   *  null for an account a person must drive (nothing is offered) */
  resetAt: number | null;
  /** the armed "continue automatically" time (Session.resume_at) */
  armedAt: number | null;
  onResume?: (at: number | null) => void;
}) {
  const t = useT();
  // other providers only: moving to another account of the same provider
  // to get past its limit breaks most providers' terms, and Renviel never
  // offers it (AGENTS.md → Provider terms)
  const targets = others.filter((p) => p.provider !== provider);
  const leftOut = targets.length < others.length;
  // the person picks (owner, 2026-10-22: the card recommending one provider
  // read wrong): a list grouped by provider, nothing chosen until they choose
  const [pick, setPick] = useState("");
  const groups = useMemo(() => {
    const by = new Map<Provider, Profile[]>();
    for (const p of targets) by.set(p.provider, [...(by.get(p.provider) ?? []), p]);
    return [...by.entries()];
  }, [targets]);
  // a limit guards something: a plain card, no face (Suggestion.tsx)
  const resume =
    onResume && (armedAt != null || resetAt != null) ? (
      // waiting on THIS account is allowed (unlike moving to another account
      // of the same provider): the app sends the last request again once the
      // limit has reset — armed here, kept with the session
      armedAt != null ? (
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 text-label font-medium">
            <Clock className="size-3.5 text-muted-foreground" aria-hidden />
            {armedAt <= Date.now() ? t("chat.resume.shortly") : t("chat.resume.armed", { time: fmtResumeTime(armedAt, currentLang()) })}
          </span>
          <button
            type="button"
            onClick={() => onResume(null)}
            className="rounded px-1 py-0.5 text-label text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("chat.resume.cancel")}
          </button>
        </span>
      ) : (
        <button
          type="button"
          title={t("chat.resume.hint")}
          data-outcome="accepted"
          onClick={() => onResume(armTime(resetAt!))}
          className={PILL.soft}
        >
          <Clock className="size-3.5" aria-hidden />
          {t("chat.resume.arm", { time: fmtResumeTime(armTime(resetAt!), currentLang()) })}
        </button>
      )
    ) : null;
  return (
    <SuggestionCard
      topic="usage"
      badge={<StatusBadge>{t("chat.quota.badge")}</StatusBadge>}
      footer={
        // the quiet row: waiting on this account, and why the person's other
        // accounts of this provider aren't offered (the rule on the site's FAQ).
        // Nothing else (owner, 2026-10-22: the card was too crowded)
        resume || leftOut ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {resume}
            {leftOut && (
              <FaqLink id="accounts" label={t("chat.quota.whyNot", { name: providerName(provider) })} className="text-label" />
            )}
          </div>
        ) : undefined
      }
    >
      <p className="text-body leading-relaxed text-foreground">{t(targets.length ? "chat.quota.exhausted" : "chat.quota.signIn")}</p>
      {targets.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Select value={pick} onValueChange={setPick}>
            <SelectTrigger
              className="max-w-full rounded-full border-transparent bg-secondary text-label shadow-none hover:bg-accent dark:bg-secondary dark:hover:bg-accent"
              aria-label={t("chat.quota.pickLabel")}
            >
              <SelectValue placeholder={t("chat.quota.pick")} />
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {groups.map(([prov, list]) => (
                <SelectGroup key={prov}>
                  <SelectLabel className="text-caption">{providerName(prov)}</SelectLabel>
                  {list.map((p) => {
                    const w = tightestWindow(p.quota);
                    return (
                      <SelectItem key={p.id} value={p.id} className="text-label">
                        <ProviderLogo provider={p.provider} />
                        <span className="truncate">{uniqueAccountName(p, others)}</span>
                        {w && <span className="text-caption text-muted-foreground">{t("chat.quota.leftShort", { n: Math.round(windowLeft(w)) })}</span>}
                      </SelectItem>
                    );
                  })}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          <button type="button" disabled={!pick} onClick={() => pick && onSwitch(pick)} className={PILL.primary}>
            {t("chat.quota.go")}
          </button>
        </div>
      )}
    </SuggestionCard>
  );
}

export default function Chat(props: Props) {
  const { session, profiles, running, pendingSwitch } = props;
  // the stream of the session on screen, read here: App doesn't hold it
  const live = useLiveEvents(session?.id, props.live);
  const t = useT();
  // perm options may carry i18n keys (providers.ts) — fall back to English
  type PermOpt = ReturnType<typeof PERM_OPTIONS>[number];
  const permLabel = (o: PermOpt) => {
    const k = (o as { labelKey?: I18nKey }).labelKey;
    return k ? t(k) : o.label;
  };
  // the saved draft from the first render: React's dev double mount saves the
  // composer on its fake unmount, which once wrote "" over a draft a new
  // session was given (an issue, a renviel://new link)
  const [draft, setDraft] = useState(() => loadDraft(session.id).text);
  // the blocks column: shown unless the person hid it
  const [blocksOn, setBlocksOnState] = useState(() => {
    try {
      return localStorage.getItem("renviel-blocks") !== "off";
    } catch {
      return true;
    }
  });
  const setBlocksOn = (on: boolean) => {
    setBlocksOnState(on);
    try {
      localStorage.setItem("renviel-blocks", on ? "on" : "off");
    } catch {
      // storage can be unavailable: the choice then lasts this window
    }
  };
  // beside an open right panel the column is off (the chat was left with a
  // third of the window); its switch brings it back for as long as that panel
  // is open, and the person's own choice above returns when it closes
  const [blocksBeside, setBlocksBeside] = useState(false);
  useEffect(() => {
    if (!props.rightPanel) setBlocksBeside(false);
  }, [props.rightPanel]);
  const blocksShown = props.rightPanel ? blocksBeside : blocksOn;
  const toggleBlocks = () => (props.rightPanel ? setBlocksBeside(!blocksBeside) : setBlocksOn(!blocksOn));
  /** the catalog of one provider + account (see the effect below) */
  const [loadedModels, setLoadedModels] = useState<{ key: string; list: ModelInfo[] } | null>(null);
  const [shown, setShown] = useState(MSG_PAGE);
  /** absolute paths riding along with the next send */
  const [attachments, setAttachments] = useState<string[]>(() => loadDraft(session.id).attachments ?? []);
  /** parts of answers that go out with the next message (components/Quotes.tsx) */
  const [quotes, setQuotes] = useState<Quote[]>(() => loadDraft(session.id).quotes ?? []);
  const [captureOpen, setCaptureOpen] = useState(false);
  // the chat's outer element, and whether it is the side-by-side pane (ownsWindowInput)
  const chatRootRef = useRef<HTMLDivElement>(null);
  // another session put on screen here fades in (lib/use-switch-fade.ts)
  useSwitchFade(chatRootRef, session.id);
  const splitRef = useRef(false);
  splitRef.current = props.windowing?.kind === "satellite" && !!props.windowing.split;
  // whether the chat is wide enough for the blocks column (`@3xl/chat`, 48rem).
  // The top bar's copy of the column's switch is portaled out of the chat, where
  // that container query can't see the chat's width, so it reads this instead.
  const [chatWide, setChatWide] = useState(false);
  useEffect(() => {
    const el = chatRootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setChatWide(el.clientWidth >= 48 * rem);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  /** index of the user message being edited (truncate + resend on submit) */
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const dictation = useDictation(draft, setDraft);
  const abortDictation = dictation.abort;

  const currentProfile = profiles.find((p) => p.id === session.profile_id);
  // the account's name on the live rows, as the stored ones and the header say it
  const currentName = currentProfile ? uniqueAccountName(currentProfile, profiles) : undefined;
  const provider = currentProfile?.provider ?? "codex";
  // a side question needs a read-only mode (the ⌘; handler reads it)
  const sideOkRef = useRef(false);
  sideOkRef.current = READ_ONLY_PROVIDERS.includes(provider);
  // …and why not where it isn't: ⌘; and a typed `/btw` say it (the text stays in the box)
  const sideWhyRef = useRef("");
  sideWhyRef.current = t("side.unavailable", { name: providerName(provider) });
  const sideUnavailable = () => toast.info(sideWhyRef.current, { id: "side-unavailable" });
  const others = profiles.filter(
    (p) => p.id !== session.profile_id && p.account_hint,
  );
  // stage rows (tool/reasoning) render inline — page over all messages
  const msgs = useMemo(() => session.messages, [session.messages]);
  // driven by the persisted turn result, not the live stream: `done` clears
  // `live` right after the usage_limit event, and switching is only possible
  // once the dead turn has finished anyway
  // past a second opinion asked after it: the card, the reset time and its
  // Cancel stay while the timer and the backend still fire
  const lastMsg = useMemo(() => endsInUsageLimit(msgs), [msgs]);
  const hasUsageLimit = !running && !!lastMsg;
  // the last row that isn't a second opinion: an error there keeps its Retry
  const lastRealIdx = useMemo(() => {
    for (let i = msgs.length - 1; i >= 0; i--) if (!(msgs[i].role === "agent" && msgs[i].kind === "second")) return i;
    return -1;
  }, [msgs]);
  // a folder with project settings the person hasn't trusted: the card at the end of the turn
  const trustCard = useMemo(() => folderTrustCard(msgs, { running }), [msgs, running]);
  // messages other sessions' agents left for this one
  const messages = useSessionMessages(session.id);
  // scheduled tasks this session's agent proposed
  const proposals = useTaskProposals(session.id);
  const [trustDismissed, setTrustDismissed] = useState<number | null>(null);
  const [trusting, setTrusting] = useState(false);
  const resendAfterTrust = useCallback(() => {
    const last = lastUserRequest(msgsRef.current);
    if (!last || runningRef.current) return;
    // the same road as the message's Retry: the dead turn is cut off and the request goes again
    onSendRef.current(last.text, last.attachments, last.index);
  }, []);
  // a session an automation or the issue queue made is never continued on a timer
  const [runSession, setRunSession] = useState(false);
  useEffect(() => {
    // the previous session's answer must not carry over while this one is looked up
    setRunSession(false);
    if (!hasUsageLimit) return;
    let alive = true;
    api
      .automationRuns()
      .then((rs) => alive && setRunSession(runSessionIds(rs).has(session.id)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [hasUsageLimit, session.id]);
  // when the limit lifts — the message's own words, else the account's quota
  // snapshot — and only for an account that may be continued by a timer
  // (OpenCode coding plans need a person for every turn)
  const resetAt = useMemo(
    () =>
      hasUsageLimit && lastMsg && currentProfile && !interactiveOnly(currentProfile)
        ? resetCandidate(lastMsg.text, currentProfile.quota, lastMsg.ts * 1000, Date.now())
        : null,
    [hasUsageLimit, lastMsg, currentProfile]
  );
  const hiddenCount = Math.max(0, msgs.length - shown);

  // Chat isn't remounted per session: a list is only ever shown for the
  // provider + account it was fetched for (null = loading), and a slow
  // listing from the previous session (codex/opencode spawn their
  // CLI) is dropped instead of landing in this one
  const modelsKey = `${provider}\n${session.profile_id}`;
  const models = loadedModels?.key === modelsKey ? loadedModels.list : null;
  // what the session's account and folder settings name, before the listing's mark
  const configured = useConfiguredModel(session.id, session.profile_id, session.workdir);
  // before profiles load, `provider` is only the "codex" placeholder
  const profileKnown = !!currentProfile;
  // listed, and this session's account isn't there: it was removed
  // (removeProfile keeps the sessions that used it). No catalog will ever
  // load for it, so the picker and the composer say so instead of
  // "Loading models…" forever
  const profileGone = !profileKnown && !!props.profilesLoaded;
  // a ChatGPT plan the Codex CLI isn't offered on: said, never refused
  const codexPlan = codexPlanWithoutCli(currentProfile);
  // a pending / owed switch only counts while its target account exists —
  // an owed handoff names the session's own (maybe removed) account, and
  // must not hide the "account removed" banner
  const liveSwitch =
    pendingSwitch && profiles.some((p) => p.id === pendingSwitch.profileId) ? pendingSwitch : null;
  const modelsAt = useModelsVersion(session.profile_id);
  useEffect(() => {
    if (!profileKnown) return;
    return watchModels(provider, session.profile_id, (list) => setLoadedModels({ key: modelsKey, list }));
    // modelsKey already covers provider + profile id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelsKey, profileKnown, modelsAt]);

  // Edit fills the composer with the old message — the unsent draft it
  // replaces is stashed (per session) and comes back on cancel or send;
  // cancel used to leave an empty composer that then saved over the draft
  const stashRef = useRef<{ id: string; text: string; attachments: string[]; quotes: Quote[] } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const sessionIdRef = useRef(session.id);
  sessionIdRef.current = session.id;
  useEffect(
    () => () => {
      const st = stashRef.current;
      // editing an old message: the stashed draft is the draft; else the
      // latest text (the save below is debounced — ⌘E to the editor right
      // after typing unmounts before it fires)
      if (st) saveDraft(st.id, st.text, st.attachments, st.quotes);
      // (an empty composer never replaces a saved draft here: React's dev
      // double mount unmounts before the loaded draft has rendered)
      else if (draftRef.current || attachmentsRef.current.length || quotesRef.current.length)
        saveDraft(sessionIdRef.current, draftRef.current, attachmentsRef.current, quotesRef.current);
    },
    [],
  );
  /** clears the stash and returns what the composer should hold again */
  const takeStash = () => {
    const st = stashRef.current;
    stashRef.current = null;
    return { text: st?.text ?? "", attachments: st?.attachments ?? [], quotes: st?.quotes ?? [] };
  };

  useEffect(() => {
    // leaving mid-edit: the draft the edit replaced goes back to its session
    const st = stashRef.current;
    stashRef.current = null;
    if (st) saveDraft(st.id, st.text, st.attachments, st.quotes);
    const d = loadDraft(session.id);
    setDraft(d.text);
    setShown(MSG_PAGE);
    setAttachments(d.attachments ?? []);
    setQuotes(d.quotes ?? []);
    setEditingIdx(null);
    abortDictation();
  }, [session.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // persist the draft (debounced) — not while editing an old message
  const pendingSave = useRef<{ id: string; text: string; attachments: string[]; quotes: Quote[] } | null>(null);
  useEffect(() => {
    if (editingIdx != null) return;
    const id = session.id;
    pendingSave.current = { id, text: draft, attachments, quotes };
    const h = setTimeout(() => {
      pendingSave.current = null;
      saveDraft(id, draft, attachments, quotes);
    }, 300);
    return () => clearTimeout(h);
  }, [draft, attachments, quotes, session.id, editingIdx]);
  // moving to another session saves what is still waiting: the last 300ms
  // of typing used to be lost (Chat isn't remounted per session)
  useEffect(
    () => () => {
      const p = pendingSave.current;
      pendingSave.current = null;
      if (p) saveDraft(p.id, p.text, p.attachments, p.quotes);
    },
    [session.id],
  );
  // "Open in a window" / a pane's "Open in its own window" (lib/drafts.ts
  // carryDraftToWindow): the draft is saved now, then let go of once the
  // window has it, so this composer doesn't save it back (its unmount save,
  // a debounced save) and a sent draft never returns here
  useEffect(
    () =>
      onDraftMove((d) => {
        if (d.sessionId !== sessionIdRef.current) return;
        const st = stashRef.current;
        if (d.phase === "flush") {
          const p = pendingSave.current;
          pendingSave.current = null;
          if (st) saveDraft(st.id, st.text, st.attachments, st.quotes);
          else if (p) saveDraft(p.id, p.text, p.attachments, p.quotes);
          return;
        }
        const parts = (q?: Quote[]) => JSON.stringify((q ?? []).map((x) => [x.id, x.note]));
        const same = (text: string, files: string[], qs: Quote[]) =>
          text === d.text && files.length === d.attachments.length && files.every((f, i) => f === d.attachments[i]) && parts(qs) === parts(d.quotes);
        if (st) {
          // editing an old message: the stash is the draft
          if (same(st.text, st.attachments, st.quotes)) {
            st.text = "";
            st.attachments = [];
            st.quotes = [];
          }
          return;
        }
        if (!same(draftRef.current, attachmentsRef.current, quotesRef.current)) return;
        abortDictation(); // the draft changes under it
        draftRef.current = "";
        attachmentsRef.current = [];
        quotesRef.current = [];
        pendingSave.current = null;
        setDraft("");
        setAttachments([]);
        setQuotes([]);
      }),
    [abortDictation],
  );
  // "Ask the agent" from the editor: the mention is already in the saved
  // draft (lib/drafts appendDraft, loaded above) — put the caret after it
  const insertRequest = props.insertRequest;
  useEffect(() => {
    if (!insertRequest || insertRequest.sessionId !== session.id) return;
    // after the draft has rendered into the composer
    const h = setTimeout(() => {
      const ta = composerRef.current?.querySelector("textarea");
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 60);
    return () => clearTimeout(h);
  }, [insertRequest, session.id]);
  // text for the composer from elsewhere (PR checks, review comments, an
  // issue — lib/drafts addToDraft). While an old message is being edited the
  // unsent draft sits in the stash: it goes there and comes back with it.
  useEffect(
    () =>
      onDraftAppend((d) => {
        if (d.handled || d.sessionId !== sessionIdRef.current) return;
        d.handled = true;
        const files = d.attachments ?? [];
        // `beside`: only while that attachment is still in the message
        const next = (a: string[]) => (d.beside && !a.includes(d.beside) ? a : [...new Set([...a, ...files])]);
        const st = stashRef.current;
        if (st) {
          if (d.text) st.text = joinDraft(st.text, d.text, d.once);
          st.attachments = next(st.attachments);
          return;
        }
        if (files.length) setAttachments(next);
        if (!d.text) return;
        abortDictation(); // the draft changes under it
        setDraft((cur) => joinDraft(cur, d.text, d.once));
        requestAnimationFrame(() => composerRef.current?.querySelector("textarea")?.focus());
      }),
    [abortDictation]
  );

  // images from anywhere are copied into ~/.renviel/attachments first — the
  // only folder the asset protocol may read, so they can show as thumbnails
  // `sid` = the session the files were dropped or pasted on: another one put
  // on screen while they were copied gets none of them
  const addAttachments = async (paths: string[], sid = sessionIdRef.current) => {
    const out = await keepImages(paths);
    if (sessionIdRef.current !== sid) return void addToDraft(sid, "", out);
    setAttachments((a) => [...new Set([...a, ...out])]);
  };

  // OS drag-drop — tauri emits the real file paths, no copy needed
  // (registered once: the listener reads the latest addAttachments through a
  // ref, and one that resolves after an unmount — ⌘E, StrictMode — is removed)
  const addAttachmentsRef = useRef(addAttachments);
  addAttachmentsRef.current = addAttachments;
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (alive && e.payload.type === "drop" && ownsWindowInput(chatRootRef.current, splitRef.current)) addAttachmentsRef.current(e.payload.paths);
      })
      .then((u) => {
        if (alive) un = u;
        else u();
      })
      .catch(() => {});
    return () => {
      alive = false;
      un?.();
    };
  }, []);

  // paste — clipboard images/files are persisted under ~/.renviel/attachments
  const onPaste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    const sid = sessionIdRef.current;
    for (const f of files) {
      try {
        void addAttachments([await keepPasted(f)], sid);
      } catch (err) {
        toast.error(t("chat.toast.attachFailed", { error: String(err) }));
      }
    }
  };

  // stable identities so memoized MsgViews skip re-rendering on every
  // keystroke / live event — current values are read through refs
  const msgsRef = useRef(msgs);
  msgsRef.current = msgs;
  const runningRef = useRef(running);
  runningRef.current = running;
  const onSendRef = useRef(props.onSend);
  onSendRef.current = props.onSend;

  const editUser = useCallback((i: number) => {
    const m = msgsRef.current[i];
    if (!m || m.role !== "user") return;
    // a running recognizer's next result would write the old draft plus the
    // dictated words over the message being edited (and Enter would then
    // truncate here and send that) — what it wrote so far is in the stash
    abortDictation();
    stashRef.current ??= {
      id: sessionIdRef.current,
      text: draftRef.current,
      attachments: attachmentsRef.current,
      quotes: quotesRef.current,
    };
    setDraft(m.text);
    setAttachments(m.attachments ?? []);
    // the message's own quotes are in its text; the draft's wait with it
    setQuotes([]);
    setEditingIdx(i);
    composerRef.current?.querySelector("textarea")?.focus();
  }, [abortDictation]);

  const retryUser = useCallback((i: number) => {
    const m = msgsRef.current[i];
    if (!m || m.role !== "user" || runningRef.current) return;
    onSendRef.current(m.text, m.attachments, i);
  }, []);

  const onForkRef = useRef(props.onFork);
  onForkRef.current = props.onFork;
  const onPinRef = useRef(props.onPinMessage);
  onPinRef.current = props.onPinMessage;
  const forkMsg = useCallback((i: number) => onForkRef.current?.(i), []);
  // "Rewind to here…" / `/rewind` (RewindDialog): the request's message index
  const [rewindAt, setRewindAt] = useState<number | null>(null);
  const rewindMsg = useCallback((i: number) => setRewindAt(i), []);
  // the dialog is about the session it was opened on: one swapped in from the
  // tray, the island or a link closes it
  useEffect(() => setRewindAt(null), [session.id]);
  // "Carry back to the original…" on a fork (merge_back.rs): a note of what the
  // fork did goes into the source session's draft, which then opens. Nothing is sent.
  // Only in the main window (its side-by-side pane included): a session window
  // keeps drafts under its own scope (`renviel-draft-w:`), so a note saved there
  // would never reach the main window that opens the source session.
  const canCarryBack = !(props.windowing?.kind === "satellite" && !props.windowing.split);
  const carryBack = async () => {
    try {
      const r = await rewindApi.mergeBackNote(session.id);
      addToDraft(r.parent, r.note);
      props.onOpenSession?.(r.parent);
      toast.success(t("merge.done"));
    } catch (e) {
      const k = rewindErrorKey(e);
      toast.error(k ? t(k) : t("merge.failed", { error: String(e) }));
    }
  };
  // a plan card's actions (stable: MsgView is memoized)
  const sessionTitleRef = useRef(session.title);
  sessionTitleRef.current = session.title;
  const onSeedRef = useRef(props.onSeedSession);
  onSeedRef.current = props.onSeedSession;
  const planActions = useMemo(
    () =>
      props.onSeedSession
        ? {
            implement: async (i: number) => {
              try {
                const s = await rewindApi.seedFromPlan(sessionIdRef.current, i);
                // the draft is there before the chat opens (it loads it then); nothing is sent
                saveDraft(s.id, tt("plan.draft"), []);
                onSeedRef.current?.(s);
                toast.success(tt("plan.opened"));
              } catch (e) {
                toast.error(tt("plan.failed", { error: String(e) }));
              }
            },
            save: async (items: PlanItem[]) => {
              const title = sessionTitleRef.current;
              try {
                const path = await pickSavePath(planFileName(title), [{ name: "Markdown", extensions: ["md"] }]);
                if (!path) return;
                await api.writeFile(path, planMarkdown(items, title));
                toast.success(tt("plan.saved"));
              } catch (e) {
                toastError(e);
              }
            },
          }
        : undefined,
    [!!props.onSeedSession] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const pinMsg = useCallback((i: number, v: boolean) => onPinRef.current?.(i, v), []);

  /** retry the last user turn (error card action) */
  const retryLast = useCallback(() => {
    // the turn's request, not a line steered into it
    const i = lastRequestIndex(msgsRef.current);
    if (i >= 0) retryUser(i);
  }, [retryUser]);

  const cancelEdit = () => {
    // dictation into the edit would otherwise land on the restored draft
    abortDictation();
    const kept = takeStash();
    setEditingIdx(null);
    setDraft(kept.text);
    setAttachments(kept.attachments);
    setQuotes(kept.quotes);
  };

  const toMarkdown = () => sessionMarkdown(session, t);
  const copyConversation = () =>
    navigator.clipboard
      .writeText(toMarkdown())
      .then(() => toast.success(t("chat.toast.copiedConversation")))
      .catch((e) => toastError(e));
  const exportSession = async () => {
    const name = exportFileName(session.title);
    const path = await pickSavePath(`${name}.md`, [
      { name: "Markdown", extensions: ["md"] },
    ]);
    if (!path) return;
    try {
      await api.writeFile(path, toMarkdown(), true);
      toast.success(t("chat.toast.exported"));
    } catch (e) {
      toast.error(t("chat.toast.exportFailed", { error: String(e) }));
    }
  };

  // ---- scrolling: follow new content only while the user is at the
  // bottom ("stuck"); scrolling up to read detaches and shows a jump pill
  const skipScrollRef = useRef(false);
  const stuckRef = useRef(true);
  // the reader let go on purpose (wheel up, a swipe down, ↑ / PgUp / Home):
  // following stays off until they are back at the very end, or scroll down
  // while already near it — a few pixels of scroll must not hand them back
  const releasedRef = useRef(false);
  const lastTopRef = useRef(0);
  // the transcript's height when it was last looked at, and whether the
  // pointer is down in it: a move up is the reader's or the browser's own
  // (lib/chat-follow.ts readerMovedUp)
  const lastHeightRef = useRef(0);
  const heldRef = useRef(false);
  useEffect(() => {
    const up = () => {
      heldRef.current = false;
    };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);
  // the message a search match, a pin or the rail brought into view: it stays
  // at the centre while what is around it still changes height (a visual or an
  // image that loads late), until the reader moves, clicks or types in the
  // transcript
  const inViewRef = useRef<number | null>(null);
  // …and once the scroll to it has come to rest it is put there for good:
  // WebKit drops a smooth scroll when the content's height changes under it,
  // and one asked for again right then doesn't move either
  const settleTimer = useRef(0);
  const settle = useCallback(() => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = 0;
      if (inViewRef.current == null) return;
      contentRef.current
        ?.querySelector(`[data-msg-idx="${inViewRef.current}"]`)
        ?.scrollIntoView({ block: "center", behavior: "auto" });
    }, SETTLE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const getVp = () => scrollRef.current;
  // the message rail: the transcript overflows, and which request is in view
  const [overflow, setOverflow] = useState(false);
  const [railActive, setRailActive] = useState(-1);
  const requests = useMemo(() => requestIndexes(msgs), [msgs]);
  const requestsRef = useRef(requests);
  requestsRef.current = requests;
  const railRaf = useRef(0);
  // the tick the reader clicked stays the active one until they move the
  // transcript themselves (wheel, swipe, a key, the scrollbar): where the
  // scroll comes to rest (a message can't be centred near either end) says
  // nothing about which request they chose
  const railPin = useRef<number | null>(null);
  const measureRail = useCallback(() => {
    if (railRaf.current) return;
    railRaf.current = requestAnimationFrame(() => {
      railRaf.current = 0;
      if (railPin.current != null) return;
      const vp = scrollRef.current;
      const el = contentRef.current;
      const reqs = requestsRef.current;
      if (!vp || !el || reqs.length < RAIL_MIN) return;
      const set = new Set(reqs);
      const tops: { idx: number; top: number }[] = [];
      el.querySelectorAll<HTMLElement>("[data-msg-idx]").forEach((n) => {
        const i = Number(n.dataset.msgIdx);
        if (set.has(i)) tops.push({ idx: i, top: n.getBoundingClientRect().top });
      });
      const atEnd = vp.scrollHeight - vp.scrollTop - vp.clientHeight < 8;
      const line = vp.getBoundingClientRect().top + vp.clientHeight * 0.3;
      setRailActive(atEnd ? reqs[reqs.length - 1] : activeRequest(tops, line));
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(railRaf.current), []);
  const scrollToBottom = useCallback((smooth = false) => {
    const vp = scrollRef.current;
    if (!vp) return;
    codeScrolls();
    stuckRef.current = true;
    releasedRef.current = false;
    railPin.current = null;
    inViewRef.current = null;
    setAtBottom(true);
    setUnseen(0);
    vp.scrollTo({ top: vp.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);
  // the next MSG_PAGE older messages above, the viewport kept where it is
  // (the layout effect on `shown` moves it down by what was added)
  const showEarlier = () => {
    skipScrollRef.current = true;
    anchorRef.current = getVp()?.scrollHeight ?? null;
    setShown((s) => s + MSG_PAGE);
  };
  // when the reader last moved up themself (wheel, finger, key): only such a
  // move loads older messages. A search match, the rail, a pin or "Jump to
  // latest" scroll by code (a load would cut their smooth scroll short), and
  // a scrollbar drag would load page after page as the thumb sets the
  // position again (the button covers it)
  const readerUpAt = useRef(0);
  const readerUp = () => {
    readerUpAt.current = Date.now();
  };
  const codeScrolls = () => {
    readerUpAt.current = 0;
    window.clearTimeout(earlierTimer.current);
  };
  const hiddenRef = useRef(hiddenCount);
  hiddenRef.current = hiddenCount;
  // the page lands once the scroll is still (no scroll event for
  // EARLIER_IDLE ms): moving the position under a momentum scroll could
  // lose the anchoring in WebKit
  const earlierTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(earlierTimer.current), [session.id]);
  const due = (vp: HTMLElement) =>
    earlierDue({
      hidden: hiddenRef.current,
      pending: anchorRef.current != null,
      readerUpAt: readerUpAt.current,
      now: Date.now(),
      scrollTop: vp.scrollTop,
      clientHeight: vp.clientHeight,
    });
  const onScroll = () => {
    const vp = getVp();
    if (!vp) return;
    const dist = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
    // the position moved UP and the reader did it (not the browser, for a
    // transcript that got shorter). A growing transcript makes `dist` large
    // with the position unchanged or moving down (our own follow), and that
    // alone never lets go of the end — the next resize catches up.
    const up = readerMovedUp({
      top: vp.scrollTop,
      lastTop: lastTopRef.current,
      height: vp.scrollHeight,
      lastHeight: lastHeightRef.current,
      held: heldRef.current,
    });
    lastTopRef.current = vp.scrollTop;
    lastHeightRef.current = vp.scrollHeight;
    // still on its way to the message brought into view: not at rest yet
    if (settleTimer.current) settle();
    // the reader scrolls up to within a screen of the top: the older messages
    // come on their own, as the transcript went on (2026-12-09; the button
    // stays for a page too short to scroll and a scrollbar drag). Only a move
    // UP that the reader made (`readerUpAt`): the anchoring after a page
    // lands, the follow, a jump by code never load one; one page at a time
    // (`anchorRef` is set until it lands), once the scroll is still
    if (up && due(vp)) {
      window.clearTimeout(earlierTimer.current);
      earlierTimer.current = window.setTimeout(() => {
        const v = getVp();
        if (v && due(v)) showEarlier();
      }, EARLIER_IDLE);
    }
    if (dist <= 4) releasedRef.current = false;
    const stuck = !releasedRef.current && (dist < 80 || (stuckRef.current && !up));
    stuckRef.current = stuck;
    setAtBottom(dist < 80 || stuck);
    if (dist < 80) setUnseen(0);
    setOverflow(vp.scrollHeight > vp.clientHeight + 8);
    measureRail();
  };
  // the reader moves away from the end on their own: stop following now
  // (the scroll event that follows only measures)
  // a file the agent made, from a link in its answer or its turn's picture
  // strip: a page goes to the system browser, anything else to the editor's
  // viewers; both only inside the session's folders (open_session_html /
  // session_file check; a path on another machine is refused unread)
  const openAgentFile = (path: string) => {
    if (/\.html?$/i.test(path)) {
      api.openSessionHtml(session.id, path).catch((e) => toast.error(fileOpenError(String(e), t)));
    } else if (props.onOpenFile) {
      const open = props.onOpenFile;
      api
        .sessionFile(session.id, path)
        .then((real) => open(real))
        .catch((e) => toast.error(fileOpenError(String(e), t)));
    }
  };
  const releaseFollow = () => {
    releasedRef.current = true;
    stuckRef.current = false;
  };
  // bring a message to the centre and keep it there (inViewRef); once the page
  // that holds it is drawn
  const showMessage = (i: number) => {
    codeScrolls();
    requestAnimationFrame(() => {
      stuckRef.current = false;
      releasedRef.current = true;
      inViewRef.current = i;
      contentRef.current
        ?.querySelector(`[data-msg-idx="${i}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
      settle();
    });
  };
  const unpinRail = () => {
    if (railPin.current != null) {
      railPin.current = null;
      measureRail();
    }
  };
  const touchY = useRef<number | null>(null);
  useEffect(() => {
    railPin.current = null;
    scrollToBottom();
  }, [session.id, scrollToBottom]);
  // which request is in view, once the rows (or what is rendered of them) change
  useEffect(() => {
    measureRail();
  }, [requests, session.id, measureRail]);
  // content growth (streamed text, expanding rows, loaded images) — follow
  // it only while stuck; ResizeObserver catches in-place updates that don't
  // change the item count
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const vp = getVp();
      if (vp) {
        setOverflow(vp.scrollHeight > vp.clientHeight + 8);
        lastHeightRef.current = vp.scrollHeight;
      }
      measureRail();
      if (skipScrollRef.current) return;
      const kept = inViewRef.current == null ? null : el.querySelector(`[data-msg-idx="${inViewRef.current}"]`);
      if (vp && kept) {
        const r = kept.getBoundingClientRect();
        const v = vp.getBoundingClientRect();
        const how = recentre(r.top + r.height / 2 - (v.top + v.height / 2), vp.clientHeight);
        if (how !== "none") kept.scrollIntoView({ block: "center", behavior: how });
        settle();
        return;
      }
      if (stuckRef.current) vp?.scrollTo({ top: vp.scrollHeight });
    });
    ro.observe(el);
    // the viewport itself (a window or a dock resized) changes what fits
    const vpEl = getVp();
    if (vpEl) ro.observe(vpEl);
    return () => ro.disconnect();
  }, []);
  // count items that arrived while detached
  const itemCount = msgs.length + live.length;
  const prevCount = useRef(itemCount);
  useEffect(() => {
    const added = itemCount - prevCount.current;
    prevCount.current = itemCount;
    if (added > 0 && !stuckRef.current) setUnseen((n) => n + added);
  }, [itemCount]);
  // "show earlier" prepends content — keep the viewport anchored
  const anchorRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const vp = getVp();
    if (vp && anchorRef.current != null) {
      vp.scrollTop += vp.scrollHeight - anchorRef.current;
      anchorRef.current = null;
      skipScrollRef.current = false;
    }
  }, [shown]);
  // lazily syntax-highlight code blocks that just rendered
  // (not on every streamed token: the running answer highlights itself)
  useEffect(() => {
    const el = contentRef.current;
    if (el) void highlightIn(el);
  }, [msgs, shown, running, props.second, session.id]);

  // ---- screen-reader announcement when a turn ends — in the session it
  // ended in: the flag remembers whose it was, so moving from a running
  // session to an idle one isn't announced as a finished turn
  const [announce, setAnnounce] = useState("");
  const wasRunning = useRef({ sid: session.id, running });
  useEffect(() => {
    const prev = wasRunning.current;
    const cur = { sid: session.id, running };
    wasRunning.current = cur;
    const key = turnEndAnnouncement(prev, cur, msgsRef.current[msgsRef.current.length - 1]);
    if (key) setAnnounce(t(key));
    // a new turn or another session: clear it, so the next end is a change
    // the live region reads again (the same text twice stays silent)
    else if (running || prev.sid !== cur.sid) setAnnounce("");
  }, [running, session.id, t]);

  // context occupancy: latest live `context` event wins, else the value
  // persisted on the session from the last completed turn
  const ctx = useMemo(() => {
    for (let i = live.length - 1; i >= 0; i--) {
      const e = live[i];
      if (e.type === "context") return { used: e.used, window: e.window, stale: false };
    }
    if (session.context_used && session.context_window) {
      return {
        used: session.context_used,
        window: session.context_window,
        // measured by another model than the next turn will use
        // (the model a turn runs: the one picked, else the default the CLI's
        // own list marks, which the turn sends; unknown = never stale)
        stale: isStaleContext(session.last_model, runModel(session.model ?? props.settingsModel, models, configured)),
      };
    }
    return null;
  }, [live, session.context_used, session.context_window, session.last_model, session.model, props.settingsModel, models, configured]);
  // what the ring's panel asks for again: another turn, model or account
  const turnStamp = `${session.profile_id}|${session.model ?? props.settingsModel ?? ""}|${session.cli_session_id ?? ""}|${session.context_used ?? ""}|${running ? 1 : msgs.length}`;
  // no reading yet: the effective model's own window, if its catalog lists one
  const unmeasuredWindow = useMemo(() => {
    if (ctx) return null;
    const eff = shownModel(session.model ?? props.settingsModel, models, session.last_model, configured);
    return (eff && models?.find((m) => m.slug === eff)?.context_window) || null;
  }, [ctx, models, session.model, props.settingsModel, session.last_model, configured]);

  /** Enter while a turn runs where there is no queue: where it is, and the way there */
  const noQueueHere = () => {
    const w = props.windowing;
    if (w?.kind !== "satellite") return void toast.info(t("sw.queueInMain"));
    toast.info(t(w.split ? "split.queueOnLeft" : "sw.queueInMain"), {
      action: { label: t(w.split ? "split.openHere" : "sw.menu.showMain"), onClick: w.showMain },
    });
  };
  // "Make a picture" (+ menu): the next message asks for one. The agent makes
  // the call, so it knows the picture and can use it; the account picked here
  // is the person's yes, so no card asks again (image_gen.rs `image_gen_allow`)
  const [picture, setPicture] = useState<{ accounts: ImageMaker[]; id: string } | null>(null);
  useEffect(() => setPicture(null), [session.id]);
  const startPicture = async () => {
    const sid = session.id;
    const accounts = await api.imageGenAccounts(sid).catch(() => []);
    if (sessionIdRef.current !== sid) return;
    const id = firstMaker(accounts);
    if (!id)
      return void toast.info(t("img.ask.none"), {
        description: t("img.ask.noneDesc"),
        action: props.onAddAccount && { label: t("img.ask.add"), onClick: props.onAddAccount },
      });
    setPicture({ accounts, id });
    requestAnimationFrame(() => composerRef.current?.querySelector("textarea")?.focus());
  };

  /** the message that asks for the picture goes out now (`next`: it waits in
   *  the queue): only then is the yes given. Whether there was one to give */
  const givePictureYes = (next: boolean): boolean => {
    if (!picture || editingIdx != null) return false;
    rememberMaker(picture.id);
    setPicture(null);
    // refused (the account's limit, signed out since): the agent's call asks
    void api.imageGenAllow(session.id, picture.id, next).catch(toastError);
    return true;
  };

  const submit = (opts?: { invert?: boolean; andNew?: boolean }) => {
    const asksPicture = !!picture && editingIdx == null;
    // nothing described yet
    if (asksPicture && !draft.trim()) return;
    const own = asksPicture
      ? t("chat.imageGen.request", { text: draft.trim() })
      : draft.trim() || (attachments.length ? t("chat.seeAttached") : "");
    // a quote alone asks nothing: words of the person's go with it
    if (!own && !hasNote(quotes)) return;
    const text = withQuotes(quotes, own);
    // ⌘⌥Enter: the New session dialog follows the send (lib/new-session.ts)
    const andNew = () => {
      if (opts?.andNew && editingIdx == null) props.onSendAndNew?.();
    };
    // `/btw <question>`: a side question, never a turn (lib/side-chat.ts)
    const side = editingIdx == null && !attachments.length ? btwQuestion(own) : null;
    if (side !== null) {
      // never a turn: without a read-only mode there is no side question, and
      // the text stays in the box with the reason (⌘; gives the same)
      if (!sideOkRef.current) return void sideUnavailable();
      // one is being answered: the panel shows it, the next stays in the box
      if (side && sideBusy(session.id)) return openSide(session.id);
      setDraft("");
      if (side) setQuotes([]);
      saveDraft(session.id, "", [], side ? [] : quotes);
      if (side) {
        void askSide(session.id, withQuotes(quotes, side));
        andNew();
      } else openSide(session.id);
      return;
    }
    if (running) {
      // a turn is busy → queue it; sent in order once the agent finishes
      // (a session window and the pane beside have no queue: App holds them
      // for the main window's session on the left)
      if (!props.onQueue && editingIdx == null) noQueueHere();
      if (editingIdx != null || !props.onQueue) return;
      abortDictation();
      // Settings → Chat: queue, or add to the running turn (⌘Enter the other);
      // what the turn can't take is queued (lib/steer.ts followUpAction)
      const action = followUpAction({
        pref: props.followUp,
        invert: !!opts?.invert,
        steerable: !!props.onSteerText,
        hasAttachments: attachments.length > 0,
      });
      const steers = action === "steer" && !!props.onSteerText;
      givePictureYes(!steers);
      if (steers) props.onSteerText?.(text);
      else props.onQueue(text, attachments);
      setDraft("");
      setAttachments([]);
      setQuotes([]);
      saveDraft(session.id, "", []);
      andNew();
      return;
    }
    abortDictation();
    // `/compact` typed for a CLI without its own: Renviel's compaction, no turn
    // (quotes wait for the message after it)
    if (own === "/compact" && !nativeCompact && !attachments.length && editingIdx == null) {
      setDraft("");
      saveDraft(session.id, "", [], quotes);
      void compactNow();
      andNew();
      return;
    }
    // past the context agent's line (85% until the person teaches another,
    // lib/agent-memory.ts): ask before the message goes (nothing compacts
    // without a yes); the draft stays until the person picks
    // …or a big Claude subscription session idle for over an hour
    const owner = profiles.find((p) => p.id === session.profile_id);
    const offerReason =
      editingIdx == null
        ? compactOfferReason({
            cliSession: session.cli_session_id,
            used: ctx?.used,
            window: ctx?.window,
            stale: ctx?.stale,
            // off in Settings stays off; a quiet spell holds it back below 95%
            offer: props.autoCompact === false ? false : compactWanted(ctx?.used, ctx?.window),
            at: compactLine(),
            text,
            provider: owner?.provider,
            subscription: owner?.auth_kind === "oauth",
            lastAt: lastActivity(session),
            now: Date.now(),
          })
        : null;
    if (offerReason) {
      remember("context", "shown");
      // ⌘⌥Enter's "then a new session" waits with the message: the offer's
      // buttons open it once the message goes
      setCompactOffer({
        text,
        attachments,
        pct: Math.round(((ctx?.used ?? 0) / (ctx?.window || 1)) * 100),
        used: ctx?.used ?? 0,
        reason: offerReason,
        andNew: !!opts?.andNew,
      });
      return;
    }
    sendNow(text, attachments);
    andNew();
  };

  /** there is a message in the box (a quote nobody wrote about isn't one) */
  const canSend = !!draft.trim() || (!(picture && editingIdx == null) && (attachments.length > 0 || hasNote(quotes)));

  // ---- the stash (lib/stash.ts): a draft set aside, restorable anywhere
  const canStash = editingIdx == null && (!!draft.trim() || attachments.length > 0 || quotes.length > 0);
  const stashNow = () => {
    if (editingIdx != null) return;
    if (!canStash) return void toast.info(t("composer.stashNothing"));
    // (the quotes go in as the text they would be sent as)
    const res = stashDraft({ text: quotes.length ? withQuotes(quotes, draft) : draft, attachments, from: session.title });
    if (!res) return void toast.error(t("composer.stashFailed"));
    abortDictation();
    setDraft("");
    setAttachments([]);
    setQuotes([]);
    saveDraft(session.id, "", []);
    toast.success(res.dropped ? t("composer.stashDropped", { n: STASH_MAX }) : t("composer.stashDone"));
  };
  const restoreStashed = (id: string) => {
    const item = takeStashed(id);
    if (!item) return;
    const next = restoreInto({ text: draft, attachments }, item);
    setDraft(next.text);
    setAttachments(next.attachments);
    saveDraft(session.id, next.text, next.attachments, quotes);
    toast.success(t("composer.stashRestored"));
    requestAnimationFrame(() => composerRef.current?.querySelector("textarea")?.focus());
  };

  /** the message goes as typed (submit, or the compact offer's "send as it is") */
  const sendNow = (text: string, atts: string[]) => {
    skipScrollRef.current = false;
    const sid = session.id;
    const plain = editingIdx == null;
    const pictureYes = givePictureYes(false);
    const res = props.onSend(text, atts, editingIdx ?? undefined);
    // refused before anything was stored (the CLI or a key missing, billing
    // off…): the message comes back, unless something was typed since. An
    // edit's resend puts it back itself (it cut the transcript first: App.sendTo)
    if (plain && res)
      void res.then((ok) => {
        if (ok) return;
        if (pictureYes) void api.imageGenAllow(sid, null, false).catch(() => {});
        const refused = { text, attachments: atts };
        const placeholder = t("chat.seeAttached");
        const st = stashRef.current;
        // the box has something new: the refused message goes to the stash
        const setAside = (now: { text: string; attachments: string[] }) => {
          const msg = refusedToStash(now, refused, placeholder);
          if (msg && stashDraft({ ...msg, from: session.title })) toast.info(t("composer.refusedStashed"));
        };
        if (sessionIdRef.current === sid && st?.id === sid) {
          // an old message is being edited now: the draft waits in the stash
          const back = composerRestore(st, refused, placeholder);
          if (back) Object.assign(st, back);
          else setAside(st);
          return;
        }
        const live = sessionIdRef.current === sid && !st;
        const now = live ? { text: draftRef.current, attachments: attachmentsRef.current, quotes: quotesRef.current } : loadDraft(sid);
        const back = composerRestore(now, refused, placeholder);
        if (!back) return setAside(now);
        saveDraft(sid, back.text, back.attachments, now.quotes);
        if (live) {
          setDraft(back.text);
          setAttachments(back.attachments);
        }
      });
    // an edited message was sent — the draft it replaced comes back
    const kept = takeStash();
    setDraft(kept.text);
    setAttachments(kept.attachments);
    setQuotes(kept.quotes);
    setEditingIdx(null);
    saveDraft(session.id, kept.text, kept.attachments, kept.quotes);
    requestAnimationFrame(() => scrollToBottom());
  };

  const insertText = (s: string) => {
    abortDictation(); // the draft changes under it
    setDraft((d) => (d ? d.replace(/\s*$/, " ") + s : s));
  };

  // `/name` prompt shortcuts — the fragment only counts at the very start of
  // the draft ("/rev" → hits for names starting with "rev")
  const [slashIdx, setSlashIdx] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  // Stop was asked and the turn hasn't ended yet (SIGTERM, then KILL after 5s)
  // kept with the session it was asked for: Chat isn't remounted per session,
  // and another running session's Stop must not show it
  const [stoppingSid, setStoppingSid] = useState<string | null>(null);
  const stopping = stoppingSid === session.id && running;
  // a turn that ended, or another session on screen (its turn may end unseen,
  // and the mark must not come back with that session's next turn)
  useEffect(() => {
    if (!running) setStoppingSid(null);
  }, [running]);
  useEffect(() => setStoppingSid(null), [session.id]);
  /** when Stop was last pressed on the message box's button */
  const stopClick = useRef(0);
  const stopTurn = () => {
    setStoppingSid(session.id);
    props.onStop();
  };
  // the composer grows with its text where `field-sizing` isn't supported
  useAutoGrow(composerRef, draft);
  const slashFrag = slashFragment(draft);
  // `@frag` at the end of the draft → workspace file mention
  const mentionFrag = mentionFragment(draft);
  const [mentionFiles, setMentionFiles] = useState<string[]>([]);
  useEffect(() => {
    if (mentionFrag == null || slashDismissed) {
      setMentionFiles([]);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      api
        .listWorkspaceFiles(session.workdir, mentionFrag)
        .then((f) => live && setMentionFiles(f))
        .catch(() => live && setMentionFiles([]));
    }, 90);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [mentionFrag, slashDismissed, session.workdir]);

  const [picker, setPicker] = useState<null | "switch" | "second">(null);
  // ⌘⇧M opens the account and model picker (a new number each press)
  const [pickerSignal, setPickerSignal] = useState(0);
  // "compact before sending?" — the message waits here until the person picks
  // `agent`: the suggestion agent presenting it (lib/agents.ts)
  // an html/svg code block shown here: kept as a visual of this session
  // and drawn in a visual's sandboxed frame, whichever provider wrote it
  const [blockVisual, setBlockVisual] = useState<{ id: string; chart: boolean; title?: string; owner?: string } | null>(null);
  // the dialog draws the last one while it fades out (lib/use-last.ts)
  const shownVisual = useLast(blockVisual);
  // the session's column asks for one of its visuals: its card,
  // brought into view and marked a moment, else the visual in the dialog
  useEffect(() => {
    const on = (e: Event) => {
      const v = (e as CustomEvent<ShowVisual>).detail;
      if (!v || v.session !== session.id) return;
      const card = document.querySelector<HTMLElement>(`[data-visual-id="${CSS.escape(v.id)}"]`);
      if (!card) return setBlockVisual({ id: v.id, chart: false, title: v.title, owner: v.owner });
      card.scrollIntoView({ block: "center", behavior: "smooth" });
      card.dataset.flash = "";
      setTimeout(() => delete card.dataset.flash, 1600);
    };
    window.addEventListener(SHOW_VISUAL_EVENT, on);
    return () => window.removeEventListener(SHOW_VISUAL_EVENT, on);
  }, [session.id]);
  const showBlock = useCallback(
    (code: string) => {
      void api.visualFromBlock(session.id, code).then((id) => setBlockVisual({ id, chart: false }), (e) => toastError(e));
    },
    [session.id]
  );
  // a tool's table output as a chart: the same dialog, drawn by Renviel
  const showTableChart = useCallback(
    (code: string) => {
      void api.visualFromBlock(session.id, code).then((id) => setBlockVisual({ id, chart: true }), (e) => toastError(e));
    },
    [session.id]
  );
  const [compactOffer, setCompactOffer] = useState<{ text: string; attachments: string[]; pct: number; used: number; reason: "full" | "idle"; andNew: boolean } | null>(
    null
  );
  // the offer's line: full past 85%, or idle for over an hour
  const compactOfferLine = !compactOffer
    ? ""
    : compactOffer.reason === "idle"
      ? t("chat.compact.offerIdle", { n: Math.round(compactOffer.used / 1000) })
      : t("chat.compact.offer", { pct: compactOffer.pct });
  useEffect(() => setCompactOffer(null), [session.id]);
  const acceptCompactOffer = async () => {
    const o = compactOffer;
    setCompactOffer(null);
    if (!o) return;
    remember("context", "accepted", o.reason === "full" ? o.pct : undefined);
    if (nativeCompact) {
      // the CLI's own /compact runs as a turn; the message follows it from the
      // queue (a session window has none: the draft stays for the person to send)
      props.onSend("/compact", []);
      if (props.onQueue) {
        givePictureYes(true);
        props.onQueue(o.text, o.attachments);
        setDraft("");
        setAttachments([]);
        setQuotes([]);
        saveDraft(session.id, "", []);
        if (o.andNew) props.onSendAndNew?.();
      }
      return;
    }
    try {
      props.onSessionUpdated?.(await api.compactSession(session.id));
    } catch (e) {
      if (!String(e).includes("compact:nothing")) toastError(e);
    }
    sendNow(o.text, o.attachments);
    if (o.andNew) props.onSendAndNew?.();
  };
  const declineCompactOffer = () => {
    const o = compactOffer;
    setCompactOffer(null);
    if (!o) return;
    remember("context", "dismissed", o.reason === "full" ? o.pct : undefined);
    sendNow(o.text, o.attachments);
    if (o.andNew) props.onSendAndNew?.();
  };
  useEffect(() => setPicker(null), [session.id]);
  const hasUser = msgs.some((m) => m.role === "user");
  // "keep going until the check passes" (lib/goal-loop.ts): the chip, the bar and /goal
  const goalCtl = useGoalCtl({ session, running, profile: currentProfile });
  // `/compact` (lib/compact.ts): Claude and Codex compact themselves through a
  // `/compact` turn; any other CLI gets Renviel's (a fresh session from a note)
  const nativeCompact = compactsNatively(provider);
  const compactNow = async () => {
    if (running) return void toast.info(t("chat.compact.busy"));
    if (!session.cli_session_id) return void toast.info(t("chat.compact.nothing"));
    if (nativeCompact) return void props.onSend("/compact", []);
    try {
      props.onSessionUpdated?.(await api.compactSession(session.id));
      toast.success(t("chat.compact.done"));
    } catch (e) {
      if (String(e).includes("compact:nothing")) toast.error(t("chat.compact.nothing"));
      else toastError(e);
    }
  };
  // Renviel's tools reach this account's turn in this mode
  // (`agentToolsReach`). A Grok project that names a server like
  // `renviel` in a file Grok reads gets none of them (renviel_tools::attach_for): asked
  // again whenever no turn runs
  const [grokHeld, setGrokHeld] = useState<string | null>(null);
  useEffect(() => {
    if (provider !== "grok" || running) return;
    let live = true;
    api.grokProjectHoldsTools(session.id).then(
      (held) => live && setGrokHeld(held ? session.id : null),
      () => {}
    );
    return () => {
      live = false;
    };
  }, [provider, running, session.id]);
  const toolsReach =
    agentToolsReach(provider, !!currentProfile?.home_dir, props.permMode) && !(provider === "grok" && grokHeld === session.id);
  // "Suggest notes from this session" (lib/suggest-notes.ts): the mode its
  // turn runs in, whether it can run, and if not why (the commands list it
  // with the reason)
  const notesMode = notesTurn(provider, !!currentProfile?.home_dir, props.permMode);
  const notesWhy = notesBlock({
    running,
    goalRunning: goalCtl?.run?.status === "running",
    agentTools: props.agentTools !== false,
    memoryOn: props.memoryOn !== false,
    reach: toolsReach,
    autoKeep: memoryAutoKeeps(!!props.memoryAutoKeep, provider, notesMode.perm),
    hasMessages: msgs.length > 0,
  });
  // (every name is in lib/slash-commands.ts BUILTIN_COMMANDS, which Settings →
  // Shortcuts refuses for a saved prompt; slash-commands.test.ts checks)
  const builtins: { name: string; desc: string; run: () => void }[] = [
    { name: "undo", desc: t("chat.cmd.undo"), run: () => void undoLast() },
    ...(!running ? [{ name: "compact", desc: t("chat.cmd.compact"), run: () => void compactNow() }] : []),
    // "Suggest notes from this session": always listed (so a shortcut of the
    // person's named "notes" stays hidden all along), with the reason in place
    // of its line when it can't run
    { name: "notes", desc: notesWhy ? t(NOTES_WHY[notesWhy]) : t("notes.cmd"), run: () => notesRun() },
    // one review at a time — like the message action, hidden while one runs
    ...(props.onSecondOpinion && hasUser && !props.second
      ? [{ name: "second", desc: t("chat.cmd.second"), run: () => setPicker("second") }]
      : []),
    { name: "switch", desc: t("chat.cmd.switch"), run: () => setPicker("switch") },
    ...(READ_ONLY_PROVIDERS.includes(provider) ? [{ name: "btw", desc: t("chat.cmd.btw"), run: () => openSide(session.id) }] : []),
    ...(props.onCompare ? [{ name: "compare", desc: t("chat.cmd.compare"), run: () => props.onCompare?.() }] : []),
    ...(goalCtl ? [{ name: "goal", desc: t("goal.cmd"), run: () => void goalCtl.toggle() }] : []),
    // like the hover Fork button: not mid-turn (the backend refuses too)
    ...(props.onFork && msgs.length && !running ? [{ name: "fork", desc: t("chat.cmd.fork"), run: () => props.onFork?.(msgs.length - 1) }] : []),
    ...(props.onSessionUpdated && hasUser && !running
      ? [{ name: "rewind", desc: t("rewind.cmd"), run: () => setRewindAt(latestPoint(msgs)) }]
      : []),
    ...(props.onRename
      ? [{ name: "rename", desc: t("chat.cmd.rename"), run: () => { setTitleDraft(sessionTitle(session.title, t)); setRenaming(true); } }]
      : []),
  ];
  // the skills and slash commands this Claude account's CLI offered when it last
  // ran (claude_commands.rs): picking one only types `/name ` into the draft
  const [claudeCmds, setClaudeCmds] = useState<ClaudeCommand[]>([]);
  useEffect(() => {
    if (provider !== "claude" || !currentProfile) {
      setClaudeCmds([]);
      return;
    }
    let live = true;
    api
      .claudeCommands(currentProfile.id)
      .then((l) => live && setClaudeCmds(l))
      .catch(() => live && setClaudeCmds([]));
    return () => {
      live = false;
    };
    // the CLI prints its list at the start of a turn: ask again when one ended
  }, [provider, currentProfile?.id, running]);
  type MenuItem =
    | { kind: "cmd"; key: string; label: string; desc: string; run: () => void }
    | { kind: "shortcut"; key: string; label: string; desc: string; sc: Shortcut }
    | { kind: "claude"; key: string; label: string; desc: string; name: string }
    | { kind: "file"; key: string; label: string; desc: string; path: string };
  const menu: MenuItem[] = slashDismissed
    ? []
    : slashFrag != null
      ? [
          ...builtins
            .filter((b) => b.name.startsWith(slashFrag))
            .map((b): MenuItem => ({ kind: "cmd", key: `c:${b.name}`, label: `/${b.name}`, desc: b.desc, run: b.run })),
          ...(props.shortcuts ?? [])
            .filter((sc) => sc.name.startsWith(slashFrag) && !builtins.some((b) => b.name === sc.name))
            .map((sc): MenuItem => ({ kind: "shortcut", key: `s:${sc.name}`, label: `/${sc.name}`, desc: sc.prompt, sc })),
          // Renviel's own commands and the person's shortcuts win a name both have
          ...claudeCmds
            .filter(
              (c) =>
                c.name.startsWith(slashFrag) &&
                !builtins.some((b) => b.name === c.name) &&
                !(props.shortcuts ?? []).some((sc) => sc.name === c.name)
            )
            .map(
              (c): MenuItem => ({
                kind: "claude",
                key: `k:${c.name}`,
                label: `/${c.name}`,
                desc: claudeCommandDesc(c, t),
                name: c.name,
              })
            ),
        ]
      : mentionFrag != null
        ? mentionFiles.map(fileRow)
        : [];
  const slashHits = menu; // popup open ⇒ keys drive it
  useEffect(() => setSlashIdx(0), [slashFrag, mentionFrag]);
  const focusComposer = () => composerRef.current?.querySelector("textarea")?.focus();
  const pickMenu = (it: MenuItem) => {
    setSlashDismissed(false);
    if (it.kind === "shortcut") {
      abortDictation(); // the prompt replaces the draft
      setDraft(it.sc.prompt + " ");
    } else if (it.kind === "claude") {
      // only typed into the draft: the person adds arguments and sends it
      abortDictation();
      setDraft(`/${it.name} `);
    } else if (it.kind === "file") {
      // `$` in a file name must not act as a replacement pattern
      abortDictation();
      setDraft((d) => d.replace(/@[^\s@]*$/, () => `${mentionToken(it.path)} `));
    } else {
      abortDictation();
      setDraft("");
      it.run();
    }
    focusComposer();
  };
  const undoLast = async () => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const tm = msgs[i].turn;
      if (!tm || msgs[i].kind === "second") continue;
      if (turnCanUndo(tm)) {
        if (running) {
          toast.error(t("chat.turn.undoBusy"));
          return;
        }
        await undoTurnFlow(session.id, i, t, (s) => props.onSessionUpdated?.(s));
        return;
      }
      break; // only the latest turn — older ones are undone from their own footer
    }
    toast(t("chat.cmd.nothingToUndo"));
  };

  // ---- inline title rename
  const [renaming, setRenaming] = useState(false);
  // the session's menu under the title: its chevron, or a right-click on the
  // title (or on the front tab, in the main window): never the title's text
  // selected by a right-click (owner, 2026-12-08)
  const [titleMenuOpen, setTitleMenuOpen] = useState(false);
  const openTitleMenu = (e: { preventDefault: () => void }) => {
    // no menu (a pane beside, a session window) or the rename field: the
    // system's own menu (the title is select-none, so nothing gets selected)
    if (!props.sessionMenu || renaming) return;
    e.preventDefault();
    setTitleMenuOpen(true);
  };
  const [titleDraft, setTitleDraft] = useState("");
  const commitRename = () => {
    const tt2 = titleDraft.trim();
    setRenaming(false);
    // the shown words of a still-unnamed session aren't a new name
    if (tt2 && tt2 !== session.title && tt2 !== sessionTitle(session.title, t)) props.onRename?.(tt2);
  };
  useEffect(() => setRenaming(false), [session.id]);

  // ---- ⌘F search inside this session. The bar belongs to the session it
  // was opened in: Chat isn't remounted per session, and on the render where
  // `session` is already the next one the reset below hasn't run yet — the
  // old query found a match there, scrolled to it (overriding the jump to
  // the bottom) and detached auto-follow
  const [searchFor, setSearchFor] = useState<string | null>(null);
  const searchOpen = searchFor === session.id;
  const [query, setQuery] = useState("");
  const [matchPos, setMatchPos] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const matches = useMemo(() => {
    const q = foldCase(query.trim());
    if (!q) return [] as number[];
    const out: number[] = [];
    msgs.forEach((m, i) => {
      if (isSearchable(m) && foldIncludes(m.text, q)) out.push(i);
    });
    return out;
  }, [msgs, query]);
  const matchIdx = searchOpen && matches.length ? matches[Math.min(matchPos, matches.length - 1)] : -1;
  const closeSearch = () => {
    inViewRef.current = null;
    setSearchFor(null);
    setQuery("");
    setMatchPos(0);
    try {
      (CSS as unknown as { highlights?: Map<string, unknown> }).highlights?.delete("chat-search");
    } catch {
      /* no highlight API */
    }
  };
  // the part of an answer that is selected (Quotes.tsx): above the message box,
  // or the subject of a side question. Both say whether there was one.
  const pickSelected = useCallback(() => {
    const q = selectedQuote(contentRef.current, (i) => msgsRef.current[i]?.ts ?? 0);
    if (q) window.getSelection()?.removeAllRanges();
    return q;
  }, []);
  const quoteSelected = useCallback(() => {
    const q = pickSelected();
    if (!q) return false;
    // full: none of the waiting ones goes for the new one, they carry notes
    if (addQuote(quotesRef.current, q) === null) toast.info(t("quote.full", { n: QUOTES_MAX }), { id: "quote-full" });
    setQuotes((list) => addQuote(list, q) ?? list);
    composerRef.current?.querySelector("textarea")?.focus();
    return true;
  }, [pickSelected, t]);
  const sideSelected = useCallback(() => {
    const q = pickSelected();
    if (q) openSide(sessionIdRef.current, true, q.text);
    return !!q;
  }, [pickSelected]);
  /** a quote's answer, while it is still in the conversation */
  const quoted = (q: Quote) => msgs[q.idx]?.role === "agent" && msgs[q.idx].ts === q.ts;
  const showQuote = (q: Quote) => {
    if (!quoted(q)) return;
    if (q.idx < msgs.length - shown) setShown(msgs.length - q.idx + 5);
    codeScrolls();
    inViewRef.current = null;
    stuckRef.current = false;
    releasedRef.current = true;
    requestAnimationFrame(() => {
      const row = contentRef.current?.querySelector(`[data-msg-idx="${q.idx}"]`);
      const body = row?.querySelector("[data-answer]");
      const r = body && quoteRange(body, q);
      if (!r) return jumpTo(q.idx);
      // folded away in a long code block: opened first
      const fold = r.startContainer.parentElement?.closest(".code-block[data-long]:not([data-expanded])")?.querySelector<HTMLElement>(".code-expand");
      if (fold) codeControl(fold);
      const centre = (behavior: ScrollBehavior) => {
        const vp = getVp();
        if (!vp) return;
        const off = r.getBoundingClientRect().top - vp.getBoundingClientRect().top - vp.clientHeight / 3;
        if (Math.abs(off) > 8) vp.scrollTo({ top: vp.scrollTop + off, behavior });
      };
      centre("smooth");
      flashRange(r);
      // rows drawn on the way there changed the distance
      setTimeout(() => {
        if (r.startContainer.isConnected && !stuckRef.current) centre("auto");
      }, 600);
    });
  };
  const stepMatch = (d: number) => {
    if (!matches.length) return;
    setMatchPos((p) => (p + d + matches.length) % matches.length);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!ownsWindowInput(chatRootRef.current, splitRef.current)) return;
      // Settings drawn over this chat: its keys aren't for a chat out of sight
      if (pageOver()) return;
      if (isMod(e) && isLetterKey(e, "f") && !inTerminal(e) && !dialogOpen()) {
        e.preventDefault();
        setSearchFor(sessionIdRef.current);
        requestAnimationFrame(() => searchInputRef.current?.select());
      }
      // ⌘⇧M / Ctrl+Shift+M: the account and model picker
      if (isMod(e) && e.shiftKey && isLetterKey(e, "m") && !inTerminal(e) && !dialogOpen()) {
        e.preventDefault();
        setPickerSignal((n) => n + 1);
      }
      // ⌘L / Ctrl+L: the part of an answer that is selected goes above the
      // message box as a quote (Quotes.tsx); nothing selected, nothing taken
      if (isMod(e) && !e.shiftKey && !e.altKey && isLetterKey(e, "l") && !inTerminal(e) && !dialogOpen() && quoteSelected()) e.preventDefault();
      // ⌘; / Ctrl+;: the side question panel of this session (lib/side-chat.ts),
      // about the part of an answer that is selected, if one is
      if (isMod(e) && e.key === ";" && !inTerminal(e) && !dialogOpen()) {
        e.preventDefault();
        if (!sideOkRef.current) return void sideUnavailable();
        if (sideSelected()) return;
        const sid = sessionIdRef.current;
        openSide(sid, !sideThread(sid).open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [quoteSelected, sideSelected]);
  // closes the find bar when the session changes, never on mount: a chat that
  // mounts WITH a find request (⌘K's find from the scheduled tasks page, which
  // unmounts the chat) would lose it to React's dev double effect,
  // the handled request then being skipped by the effect below
  const searchSid = useRef(session.id);
  useEffect(() => {
    if (searchSid.current === session.id) return;
    searchSid.current = session.id;
    closeSearch();
  }, [session.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // declared after the reset above so a request that arrives together with
  // the session switch survives it
  const findRequest = props.findRequest;
  const handledFind = useRef(0); // each request opens once, not on every revisit
  useEffect(() => {
    if (!findRequest || findRequest.sessionId !== session.id) return;
    if (handledFind.current === findRequest.nonce) return;
    handledFind.current = findRequest.nonce;
    setQuery(findRequest.query);
    setMatchPos(0);
    setSearchFor(session.id);
    requestAnimationFrame(() => searchInputRef.current?.select());
  }, [findRequest, session.id]);
  // bring the current match into view (loading older pages if needed)
  useEffect(() => {
    if (matchIdx < 0) return;
    if (matchIdx < msgs.length - shown) setShown(msgs.length - matchIdx + 5);
    showMessage(matchIdx);
  }, [matchIdx]); // eslint-disable-line react-hooks/exhaustive-deps
  // highlight every occurrence (CSS Custom Highlight API where available)
  useEffect(() => {
    const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!H || !reg) return;
    reg.delete("chat-search");
    // foldCase keeps offsets 1:1 with the original text (toLowerCase turned
    // "İ" into two units and pushed setEnd past the node → IndexSizeError
    // inside this effect, which unmounted the whole app)
    const q = foldCase(query.trim());
    const root = contentRef.current;
    if (!searchOpen || !q || !root) return;
    let cancelled = false;
    const build = () => {
      if (cancelled) return;
      const ranges: Range[] = [];
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n && ranges.length < 500; n = walker.nextNode()) {
          const raw = n.textContent ?? "";
          const text = foldCase(raw);
          if (text.length !== raw.length) continue; // never hand a Range shifted offsets
          for (let at = text.indexOf(q); at !== -1 && ranges.length < 500; at = text.indexOf(q, at + q.length)) {
            const r = document.createRange();
            r.setStart(n, at);
            r.setEnd(n, at + q.length);
            ranges.push(r);
          }
        }
        reg.set("chat-search", new H(...ranges));
      } catch {
        /* highlighting is best-effort — the match list still works */
      }
    };
    // code blocks that rendered in this commit (a message brought in by
    // stepping to a match, a finished turn) get rewritten by highlight.js
    // once its lazy import resolves, and ranges built on their old text
    // nodes collapse with them. This pass over the same blocks resumes
    // behind the one the highlight effect above started, so building after
    // it settles sees the final nodes.
    void highlightIn(root).then(build);
    return () => {
      cancelled = true;
    };
  }, [query, searchOpen, msgs, shown]);

  // ---- pinned messages (header list → jump)
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [flashIdx, setFlashIdx] = useState(-1);
  const pinnedList = useMemo(
    () => msgs.map((m, i) => [m, i] as const).filter(([m]) => m.pinned),
    [msgs]
  );
  useEffect(() => setPinnedOpen(false), [session.id]);
  const jumpTo = (i: number) => {
    if (i < msgs.length - shown) setShown(msgs.length - i + 5);
    setFlashIdx(i);
    setTimeout(() => setFlashIdx((f) => (f === i ? -1 : f)), 1600);
    showMessage(i);
  };
  const jumpRequest = props.jumpRequest;
  const handledJump = useRef(0);
  useEffect(() => {
    if (!jumpRequest || jumpRequest.sessionId !== session.id || handledJump.current === jumpRequest.nonce) return;
    handledJump.current = jumpRequest.nonce;
    jumpTo(jumpRequest.index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpRequest, session.id]);
  // "while you were away": counted from the transcript on screen, so a turn
  // that ends meanwhile is in it too
  const recapAsk = props.recap;
  const recapNow = useMemo(
    // Echo's recap waits out a quiet spell (lib/agent-memory.ts); one with an
    // approval pending always shows
    () => {
      const r = recapAsk && (recapAsk.pending > 0 || mayOffer("reminders")) ? recap(session, recapAsk.since, recapAsk.pending, recapAsk.questions) : null;
      return r && saidByLastCard(r, session.messages) ? null : r;
    },
    [recapAsk, session]
  );
  // messages that joined a running turn (steers): no rewind point (lib/requests.ts)
  const steeredRows = useMemo(() => {
    const out = new Set<number>();
    msgs.forEach((m, i) => {
      if (m.role === "user" && isSteeredAt(msgs, i)) out.add(i);
    });
    return out;
  }, [msgs]);
  // "regenerate" only on the newest agent reply that follows a user turn
  const lastAgentIdx = useMemo(() => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === "agent" && msgs[i].kind !== "second") return i;
      if (msgs[i].role === "user") return -1;
    }
    return -1;
  }, [msgs]);
  // the latest turn: the one whose check can be re-run, sent on or offered
  const latestTurn = useMemo(() => latestTurnIndex(msgs), [msgs]);
  const regenerate = useCallback(() => retryLast(), [retryLast]);
  // "show it as a visual" under a reply that drew nothing (owner, 2026-10-27:
  // asked for an interactive chart, the agent wrote text, and nobody would know
  // to ask for show_visual): only where the tool is offered — Renviel's tools
  // on and reaching this account's turn in this mode (`agentToolsReach`) — and
  // out in the open when the request asked for one. A Grok project that
  // names a server like `renviel` in a file Grok reads gets none of them
  // (`toolsReach`, above the commands)
  const visualOffer = useMemo((): false | "action" | "suggest" => {
    if (running || lastAgentIdx < 0 || props.agentTools === false) return false;
    if (!toolsReach) return false;
    let ask = "";
    for (let i = lastAgentIdx; i >= 0; i--) {
      const m = msgs[i];
      if (m.role === "user") {
        ask = m.text;
        break;
      }
      if (m.role === "tool" && isVisualRow(m.kind ?? "", m.text)) return false;
    }
    return asksForVisual(ask) ? "suggest" : "action";
  }, [running, lastAgentIdx, props.agentTools, toolsReach, msgs]);
  const sendRef = useRef(props.onSend);
  sendRef.current = props.onSend;
  const showVisual = useCallback(() => sendRef.current(t("chat.msg.visualPrompt")), [t]);
  // "Verify after changes": a card under the latest turn that changed files,
  // one click sends the check; "Not now" hides it for that turn
  const verifyKey = `${session.id}:${latestTurn}`;
  const [verifyGone, setVerifyGone] = useState<string | null>(null);
  const verifyCard = useMemo(
    () =>
      verifyGone !== verifyKey &&
      verifyOffer({ on: !!props.verifyAfterChanges, agentTools: props.agentTools !== false, reach: toolsReach, running, messages: msgs }),
    [verifyGone, verifyKey, props.verifyAfterChanges, props.agentTools, toolsReach, running, msgs]
  );
  // "Suggest notes from this session" (lib/suggest-notes.ts): one turn the
  // person starts (the session's menu, ⌘K, /notes, the avatar's card) in which
  // the agent proposes memory notes through memory_propose
  const notesRun = () => {
    if (notesWhy) return void toast.info(t(NOTES_WHY[notesWhy]));
    // in the provider's read-only mode where that keeps the tools (notesTurn)
    sendRef.current(t(NOTES_PROMPT_KEY), undefined, undefined, notesMode.lower);
    // the turn is followed, as a message sent from the box is (the card's
    // going can move the position up first)
    requestAnimationFrame(() => scrollToBottom());
  };
  // the avatar offers it once, in a long session that just went quiet with no
  // note from it (an old one opened again is past NOTES_FRESH_MS)
  const notesDueAt = useMemo(() => notesDue(msgs, Date.now()), [msgs]);
  const [notesGone, setNotesGone] = useState<string | null>(null);
  // once on screen it stays while the person types (only its first showing
  // waits for an empty message box)
  const [notesShown, setNotesShown] = useState<string | null>(null);
  // the stored answers are read only when the transcript and the session
  // allow it (never per streamed piece: a running turn blocks it)
  const notesMaybe = notesDueAt != null && !notesWhy;
  const notesBase = {
    due: notesDueAt,
    block: notesWhy,
    may: notesMaybe && mayOffer("notes"),
    answered: !notesMaybe || notesGone === session.id || notesAnswered(session.id),
    typing: !!draft.trim() && notesShown !== session.id,
  };
  // asked only once the rest allows it: a proposal of the session's waiting,
  // and whether a scheduled task or the issue queue made the session (null
  // until each answer lands: no offer before that)
  const notesAsk = notesWorthAsking(notesBase);
  const proposedHere = useProposedFrom(session.id, notesAsk);
  const [notesRunOf, setNotesRunOf] = useState<{ id: string; run: boolean } | null>(null);
  const notesRunKnown = notesRunOf?.id === session.id;
  useEffect(() => {
    if (!notesAsk || notesRunKnown) return;
    let alive = true;
    api.automationRuns().then(
      (rs) => alive && setNotesRunOf({ id: session.id, run: runSessionIds(rs).has(session.id) }),
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [notesAsk, notesRunKnown, session.id]);
  const notesAt = notesOfferAt({ ...notesBase, unattended: notesRunKnown ? notesRunOf.run : null, proposed: proposedHere });
  const [notesNow, setNotesNow] = useState(() => Date.now());
  useEffect(() => {
    if (notesAt == null) return;
    const wait = notesAt - Date.now();
    if (wait <= 0) return void setNotesNow(Date.now());
    const id = setTimeout(() => setNotesNow(Date.now()), wait + 50);
    return () => clearTimeout(id);
  }, [notesAt]);
  const notesCard = notesAt != null && notesNow >= notesAt;
  useEffect(() => {
    if (notesCard) setNotesShown(session.id);
  }, [notesCard, session.id]);
  // (a verify card or a recap goes first)
  const notesOnScreen = notesCard && !verifyCard && !recapNow;
  // the card comes and goes at the end, a moment after the session opens or
  // as its turn is sent: a reader who was at the end stays there. Rows
  // measured in that same layout, or the space the card leaves, can move the
  // position up, which the scroll handler would read as the reader leaving
  useLayoutEffect(() => {
    const vp = getVp();
    if (!vp || !stuckRef.current) return;
    vp.scrollTo({ top: vp.scrollHeight });
    lastTopRef.current = vp.scrollTop;
    // getVp reads a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notesOnScreen]);
  const notesAnswer = (how: "suggest" | "later" | "never") => {
    markNotesAnswered(session.id);
    setNotesGone(session.id);
    if (how === "never") setNever("notes", true);
    if (how === "suggest") notesRun();
  };
  const onSwitchRef = useRef(props.onSwitch);
  onSwitchRef.current = props.onSwitch;
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  // "continue with this account" on a second-opinion card
  const continueSecond = useCallback((m: ChatMsg) => {
    const p = profilesRef.current.find((x) => x.provider === m.provider && x.label === m.profile_label);
    if (p) onSwitchRef.current(p.id);
  }, []);
  const askSecond = useCallback(() => setPicker("second"), []);
  // the running second opinion's Stop (stable: its card is memoised)
  const onStopSecondRef = useRef(props.onStopSecond);
  onStopSecondRef.current = props.onStopSecond;
  const stopSecond = useCallback(() => onStopSecondRef.current?.(), []);
  // The handlers and lists the transcript's turn rows get (TurnFooter,
  // TurnSources, DeployCards…) stay the same objects from one render to the
  // next: those rows are memoised, and every live event renders Chat, so
  // inline closures redrew every visible turn's footer per streamed piece
  // (2026-12-09, WKWebView: 8.8 ms per piece with 400 rows shown).
  const handlers = { link: props.onOpenLink, file: props.onOpenFile, session: props.onSessionUpdated, review: props.onReviewTurn };
  const rowHandlers = useRef(handlers);
  rowHandlers.current = handlers;
  const openLink = useCallback((u: string) => rowHandlers.current.link(u), []);
  const openOutside = useCallback((u: string) => void api.openUrl(u).catch(() => {}), []);
  const hasOpenFile = !!props.onOpenFile;
  const openFile = useMemo(() => (hasOpenFile ? (p: string) => rowHandlers.current.file?.(p) : undefined), [hasOpenFile]);
  const hasReview = !!props.onReviewTurn;
  const reviewTurn = useMemo(() => (hasReview ? () => rowHandlers.current.review?.(sessionIdRef.current) : undefined), [hasReview]);
  const turnSession = useCallback((s: Session) => rowHandlers.current.session?.(s), []);
  // a turn's deploy cards, worked out once per transcript (not per render)
  const deploysOf = useMemo(() => {
    const seen = new Map<number, ReturnType<typeof turnDeploys>>();
    return (idx: number) => {
      let d = seen.get(idx);
      if (!d) seen.set(idx, (d = turnDeploys(msgs, idx)));
      return d;
    };
  }, [msgs]);
  // a second opinion that answered a diff review says what came of it (lib/review.ts),
  // with the way to its findings where there is a Changes panel (the main window)
  const reviewRuns = useReviewRuns(session.id);
  const reviewApi = useDiffReviewApi();
  const showReviewIn = reviewApi?.show;
  const showReview = useMemo(() => (showReviewIn ? () => showReviewIn(session.id) : undefined), [showReviewIn, session.id]);
  // the header's title borrows the right column's spare room in a narrow
  // window; the view switch stays centred while the title fits (lib/title-first.ts)
  const titleColRef = useRef<HTMLDivElement>(null);
  useTitleFirst(titleColRef, [session.title, renaming, pinnedList.length, !!props.blocks, props.windowing?.kind, provider, currentName]);

  // ---- per-session capabilities
  const caps = providerCaps(provider);
  const extraDirs = session.extra_dirs ?? [];
  const setOptions = (web: boolean, dirs: string[]) => props.onSessionOptions?.(web, dirs);

  // ---- transcript items: day separators, grouped tool/thinking runs,
  // consecutive agent messages collapsed under one header
  type Item =
    | { kind: "day"; key: string; ts: number }
    | { kind: "stages"; key: string; items: { key: string; m: ChatMsg }[]; worked: number | null }
    | { kind: "msg"; key: string; idx: number; m: ChatMsg; compact: boolean; lastError: boolean; close?: "line" | "wide" };
  const renderItems = useMemo(() => {
    const out: Item[] = [];
    const start = Math.max(0, msgs.length - shown);
    let lastDay = "";
    let prevRole = "";
    let run: { key: string; m: ChatMsg }[] = [];
    let held: number[] = [];
    const flush = () => {
      if (run.length) {
        const worked = workedMs(msgs, Number(run[0].key), Number(run[run.length - 1].key));
        out.push({ kind: "stages", key: `g${run[0].key}`, items: run, worked });
      }
      run = [];
      for (const h of held) {
        out.push({ kind: "msg", key: String(h), idx: h, m: msgs[h], compact: false, lastError: false });
      }
      held = [];
    };
    for (let i = start; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.role === "system" && m.kind === "handoff") continue;
      if (m.ts) {
        const d = dayKey(m.ts);
        if (d !== lastDay) {
          flush();
          // no separator before the very first item of a same-day session
          if (lastDay || d !== dayKey(Date.now() / 1000)) out.push({ kind: "day", key: `d${i}`, ts: m.ts });
          lastDay = d;
        }
      }
      if (m.role === "tool" || m.role === "reasoning") {
        run.push({ key: String(i), m });
        continue;
      }
      // a plan update mid-turn doesn't split the turn's steps: it shows
      // right after them
      if (m.role === "plan" && run.length) {
        let j = i + 1;
        while (msgs[j]?.role === "plan") j++;
        if (msgs[j]?.role === "tool" || msgs[j]?.role === "reasoning") {
          held.push(i);
          continue;
        }
      }
      flush();
      out.push({
        kind: "msg",
        key: String(i),
        idx: i,
        m,
        compact: m.role === "agent" && prevRole === "agent",
        lastError: m.role === "system" && m.kind === "error" && i === lastRealIdx,
      });
      prevRole = m.role === "system" ? "" : m.role;
    }
    flush();
    // a request's own row of actions and what answers it share one band (the
    // actions are at the right, the answer starts at the left): "line" = the
    // steps line's few words, "wide" = a name, or a line that says what failed
    out.forEach((it, i) => {
      if (it.kind !== "msg" || it.m.role !== "user") return;
      const next = out[i + 1];
      if (!next || (next.kind === "msg" && next.m.role === "agent")) it.close = "wide";
      else if (next.kind === "stages") it.close = failedSteps(next.items.map((x) => x.m)) ? "wide" : "line";
    });
    return out;
  }, [msgs, shown, lastRealIdx]);

  // the running turn's steps, as rows like the finished turn keeps
  const liveSteps = useMemo(
    () =>
      live.flatMap((e, i) =>
        e.type === "tool"
          ? [{ key: e.id !== undefined ? `t${e.id}` : `l${i}`, m: liveToolRow(e), body: e.body }]
          : e.type === "reasoning"
            ? [{ key: `l${i}`, m: { role: "reasoning", kind: "text", text: e.text, ts: 0 } as ChatMsg }]
            : []
      ),
    [live]
  );
  const liveDeployList = useMemo(() => liveDeploys(liveSteps.map((x) => x.m)), [liveSteps]);

  const liveText = useMemo(() => liveAnswer(live), [live]);
  // Settings `transcript_view`: how open the steps and thinking start
  const openness = useMemo(() => viewOpenness(props.transcriptView), [props.transcriptView]);
  // the sources each answer with "[n]" marks can point at
  const citesByIdx = useMemo(() => {
    const out = new Map<number, Source[]>();
    msgs.forEach((m, i) => {
      if (m.role !== "agent" || m.kind === "second" || !/\[\d{1,2}\]/.test(m.text)) return;
      const s = answerSources(msgs, i);
      if (s.length) out.set(i, s);
    });
    return out;
  }, [msgs]);
  // Several approval / question cards in a turn: one is shown at a time, with
  // where it stands among all the turn has asked ("2/3", lib/live.ts)
  const pendingCards = live.filter((x) => x.type === "approval").map((x) => (x as { id: string }).id);
  const cardBatch = useRef<CardBatch>({ sid: "", ids: new Set() });
  /** the waiting card's Deny / Skip, for Esc in the message box */
  const cardEsc = useRef<(() => void) | null>(null);
  const cardPos = cardPosition(cardBatch, session.id, !live.length, pendingCards);
  const liveImgs = useMemo(() => liveImages(live), [live]);
  const turnUsage = useMemo(() => liveUsage(live), [live]);

  // the main window's top bar takes this header (lib/strip-slots.ts): the tools
  // go to its right, the session menu to the front tab; the pane beside and a
  // session window keep the row
  const strip = useContext(StripSlots);
  const inStrip = !!strip?.tools && props.windowing?.kind !== "satellite";
  // what only the chat can do in the session's menu
  const ownMenu: Pick<SessionMenuActions, "rename" | "fork" | "exportFile" | "suggestNotes"> = {
    rename: props.onRename
      ? () => {
          setTitleDraft(sessionTitle(session.title, t));
          setRenaming(true);
        }
      : undefined,
    fork: props.onFork && !running && session.messages.length > 0 ? () => forkMsg(session.messages.length - 1) : undefined,
    exportFile: () => void exportSession(),
    suggestNotes: { run: notesRun, why: notesWhy ? NOTES_WHY[notesWhy] : null },
  };
  // the front tab is this chat's title in the main window: its right-click
  // opens the same menu (SessionTabs leaves the front tab's to the chat)
  const openTitleMenuRef = useRef(openTitleMenu);
  openTitleMenuRef.current = openTitleMenu;
  const tabMenuSlot = inStrip ? strip?.tabMenu : null;
  useEffect(() => {
    const tab = tabMenuSlot?.closest<HTMLElement>('[role="tab"]');
    if (!tab) return;
    // before the tab's own right-click menu (React's, at the root): this one
    // runs first and its preventDefault tells that one to stand down
    const on = (e: MouseEvent) => {
      if (!(e.target as Element).closest("input, textarea")) openTitleMenuRef.current(e);
    };
    tab.addEventListener("contextmenu", on);
    return () => tab.removeEventListener("contextmenu", on);
  }, [tabMenuSlot]);
  // one "working" line naming the current step
  // (null = the stream hasn't named a step yet)
  const currentStep = useMemo(() => {
    // a supervised turn is on hold until the person answers
    if (live.some((e) => e.type === "approval" && e.kind === "question")) return t("ws.question.waiting");
    if (live.some((e) => e.type === "approval")) return t("ws.approval.waiting");
    // the model has answered; the CLI stays open for its background work
    const waiting = backgroundWaiting(live);
    if (waiting > 0) return t("chat.tasks.waiting", { n: waiting });
    // the CLI's own phase, and a request that is being retried
    if (livePhase(live) === "compacting") return t("chat.status.compacting");
    for (let i = live.length - 1; i >= 0; i--) {
      const r = live[i];
      if (r.type === "retry") return t("chat.retry", { attempt: r.attempt, max: r.max });
    }
    for (let i = live.length - 1; i >= 0; i--) {
      const e = live[i];
      if (e.type === "tool") return toolLabel(e.name, e.detail, t, true);
      if (e.type === "reasoning") return t("chat.stage.thinking");
      if (e.type === "text") return t("chat.writing");
    }
    return null;
  }, [live, t]);

  return (
    <SubagentSession.Provider value={session.id}>
    <PictureSession.Provider value={session.id}>
    <PictureViewerHost sessionId={session.id} focusMessage={() => composerRef.current?.querySelector("textarea")?.focus()}>
    <OpenLinkContext.Provider value={props.onOpenLink}>
    <TableChartContext.Provider value={showTableChart}>
    <AccountsContext.Provider value={profiles}>
    <SubagentThreadDrawer sessionId={session.id} />
    <div ref={chatRootRef} className="@container/chat flex h-full flex-col">
      {inStrip && strip?.tabMenu && createPortal(
        <>
          {renaming && (
            <input
              autoFocus
              value={titleDraft}
              aria-label={t("chat.rename")}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (enterKey(e)) commitRename();
                if (e.key === "Escape") setRenaming(false);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              // the field's own menu (paste), not the tab's
              onContextMenu={(e) => e.stopPropagation()}
              className="absolute inset-y-[3px] left-7 right-8 z-10 min-w-0 rounded-md border border-border bg-background px-2 text-body font-medium outline-none"
            />
          )}
          {props.sessionMenu && !renaming && (
            <DropdownMenu modal={false} open={titleMenuOpen} onOpenChange={setTitleMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button type="button" className={cn(ICON_BTN_SM, "size-[22px] rounded-sm", "data-[state=open]:bg-accent data-[state=open]:text-foreground")} aria-label={t("chat.sessionMenu")} title={t("chat.sessionMenu")} data-testid="session-menu">
                  <ChevronDown />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-max min-w-52 max-w-80" onKeyDown={menuKeys}>
                {props.sessionMenu(DROPDOWN_KIT, ownMenu)}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </>,
        strip.tabMenu
      )}
      {inStrip && strip?.tools && createPortal(
        <div className="flex min-w-0 items-center gap-0.5" data-strip-tools="chat">
          <ViewSwitch view={props.view} onChange={props.onView} iconOnly />
          {pinnedList.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={pinnedOpen}
              className={cn("h-7 gap-1 px-2 text-label text-muted-foreground", pinnedOpen && "bg-accent text-foreground")}
              onClick={() => setPinnedOpen((o) => !o)}
            >
              <Pin className="size-3.5" />
              {t("chat.pinned.button", { n: pinnedList.length })}
            </Button>
          )}
          {/* two groups: what the transcript shows,
              then the window's layout; Export lives in the session's menu
              (a session window, which has none, keeps it here) */}
          {!props.sessionMenu && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" className={ICON_BTN} aria-label={t("chat.header.export")} onClick={exportSession}>
                  <Download />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t("chat.header.export")}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          )}
          {props.onTranscriptView && (
            <TranscriptViewSwitch value={transcriptView(props.transcriptView)} onChange={props.onTranscriptView} />
          )}
          
          {/* the blocks column's switch, only where the column fits */}
          {props.blocks && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(ICON_BTN, !chatWide && "hidden", blocksShown && "bg-accent text-foreground")}
                    data-testid="strip-blocks-switch"
                    aria-label={t("panel.tab.overview")}
                    aria-pressed={blocksShown}
                    onClick={toggleBlocks}
                  >
                    <LayoutDashboard />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("panel.tab.overview")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          {props.windowing?.kind !== "satellite" && props.splitControl}
          {props.windowing?.kind !== "satellite" && (
            <DockToggles right={props.dock.right} bottom={props.dock.bottom} onToggle={props.onToggleDock} />
          )}
          {props.windowing?.kind === "satellite" && props.windowing.split && <SplitPaneButtons split={props.windowing.split} />}
        </div>,
        strip.tools
      )}
      {!inStrip && (
      <TopBar className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 pl-4 pr-3">
          <div ref={titleColRef} className="flex min-w-0 items-center gap-2" data-tauri-drag-region>
            {renaming ? (
              <input
                autoFocus
                value={titleDraft}
                aria-label={t("chat.rename")}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (enterKey(e)) commitRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                className="h-7 min-w-0 flex-1 rounded-md border border-ring bg-background px-2 text-body font-semibold outline-none"
              />
            ) : (
              <span
                className="truncate select-none text-body font-semibold"
                title={props.onRename ? t("chat.rename") : undefined}
                onContextMenu={openTitleMenu}
                onDoubleClick={() => {
                  if (!props.onRename) return;
                  setTitleDraft(sessionTitle(session.title, t));
                  setRenaming(true);
                }}
              >
                {sessionTitle(session.title, t)}
              </span>
            )}
            {props.sessionMenu && !renaming && (
              <DropdownMenu modal={false} open={titleMenuOpen} onOpenChange={setTitleMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={cn(ICON_BTN_SM, "data-[state=open]:bg-accent data-[state=open]:text-foreground")} aria-label={t("chat.sessionMenu")} title={t("chat.sessionMenu")} data-testid="session-menu">
                    <ChevronDown />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-max min-w-52 max-w-80" onKeyDown={menuKeys}>
                  {props.sessionMenu(DROPDOWN_KIT, ownMenu)}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="secondary" className="h-5 shrink-0 gap-1 px-1.5 text-caption font-normal @max-xl/chat:hidden">
                    <ProviderLogo provider={provider} />
                    <span className="max-w-40 truncate">{currentName ?? provider}</span>
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  {providerName(provider)}
                  {currentProfile && accountDetail(currentProfile, profiles) ? ` · ${accountDetail(currentProfile, profiles)}` : ""}
                  {session.last_model ? ` · ${session.last_model}` : ""}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
          {props.windowing?.kind === "satellite" ? (
            <div data-tauri-drag-region />
          ) : (
            <ViewSwitch view={props.view} onChange={props.onView} />
          )}
          <div className="flex min-w-0 items-center justify-end gap-0.5">
            {pinnedList.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={pinnedOpen}
                className={cn("h-7 gap-1 px-2 text-label text-muted-foreground", pinnedOpen && "bg-accent text-foreground")}
                onClick={() => setPinnedOpen((o) => !o)}
              >
                <Pin className="size-3.5" />
                {t("chat.pinned.button", { n: pinnedList.length })}
              </Button>
            )}
            {/* two groups: what the transcript shows,
                then the window's layout; Export lives in the session's menu
                (a session window, which has none, keeps it here) */}
            {!props.sessionMenu && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className={ICON_BTN} aria-label={t("chat.header.export")} onClick={exportSession}>
                    <Download />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t("chat.header.export")}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
            )}
            {props.onTranscriptView && (
              <TranscriptViewSwitch value={transcriptView(props.transcriptView)} onChange={props.onTranscriptView} />
            )}
            {props.windowing?.kind !== "satellite" && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" data-testid="header-sep" />}
            {/* the blocks column's switch, only where the column fits */}
            {props.blocks && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className={cn(ICON_BTN, "hidden @3xl/chat:flex", blocksShown && "bg-accent text-foreground")}
                      aria-label={t("panel.tab.overview")}
                      aria-pressed={blocksShown}
                      onClick={toggleBlocks}
                    >
                      <LayoutDashboard />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{t("panel.tab.overview")}</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
            {props.windowing?.kind !== "satellite" && props.splitControl}
            {props.windowing?.kind !== "satellite" && (
              <DockToggles right={props.dock.right} bottom={props.dock.bottom} onToggle={props.onToggleDock} />
            )}
            {props.windowing?.kind === "satellite" && props.windowing.split && <SplitPaneButtons split={props.windowing.split} />}
          </div>
        </TopBar>
      )}

      {/* the chat and, at its right, the session's blocks (owner,
          2026-10-25): the transcript and the composer share the
          left part; under 48rem of chat width the column goes */}
      <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">


      {pinnedOpen && pinnedList.length > 0 && (
        <div className="max-h-48 overflow-y-auto border-b border-border bg-background/80 px-3 py-1.5">
          <div className="flex items-center justify-between px-1 pb-1 text-caption font-medium text-muted-foreground">
            {t("chat.pinned.title")}
            <button
              type="button"
              aria-label={t("chat.pinned.close")}
              onClick={() => setPinnedOpen(false)}
              className="rounded p-0.5 hover:bg-accent hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          {pinnedList.map(([m, i]) => (
            <button
              key={i}
              type="button"
              onClick={() => jumpTo(i)}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-label hover:bg-accent"
            >
              {m.role === "user" ? (
                <span className="shrink-0 rounded bg-secondary px-1 text-caption text-muted-foreground">{t("chat.you")}</span>
              ) : m.provider ? (
                <ProviderLogo provider={m.provider} />
              ) : (
                <Bot className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{plainPreview(m.text)}</span>
            </button>
          ))}
        </div>
      )}

      {searchOpen && (
        <div className="flex items-center gap-1.5 border-b border-border bg-background/80 px-4 py-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={searchInputRef}
            autoFocus
            value={query}
            placeholder={t("chat.search.placeholder")}
            aria-label={t("chat.search.placeholder")}
            onChange={(e) => {
              setQuery(e.target.value);
              setMatchPos(0);
            }}
            onKeyDown={(e) => {
              if (enterKey(e)) {
                e.preventDefault();
                stepMatch(e.shiftKey ? -1 : 1);
              }
              if (e.key === "Escape") closeSearch();
            }}
            className="h-7 min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground/70"
          />
          <span className="shrink-0 text-caption tabular-nums text-muted-foreground" aria-live="polite">
            {query.trim()
              ? matches.length
                ? t("chat.search.count", { i: Math.min(matchPos + 1, matches.length), n: matches.length })
                : t("chat.search.none")
              : ""}
          </span>
          <Button variant="ghost" size="icon-sm" aria-label={t("chat.search.prev")} disabled={!matches.length} onClick={() => stepMatch(-1)}>
            <ChevronUp />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("chat.search.next")} disabled={!matches.length} onClick={() => stepMatch(1)}>
            <ChevronDown />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("chat.search.close")} onClick={closeSearch}>
            <X />
          </Button>
        </div>
      )}

      {/* plain overflow div — Radix ScrollArea's table-display viewport lets
          wide content push past the window edge without a scrollbar */}
      <div className="relative min-h-0 min-w-0 flex-1">
      <div
        // overflow-anchor none: an older page keeps its place by the anchoring
        // below alone (Chromium's own scroll anchoring would move it again)
        className="h-full min-w-0 overflow-y-auto [overflow-anchor:none]"
        // "Show here" on a code block draws it here (showBlock, below)
        data-code-show=""
        ref={scrollRef}
        onScroll={onScroll}
        onPointerDown={(e) => {
          heldRef.current = true;
          inViewRef.current = null;
          // a press on the scroller itself is its scrollbar
          if (e.target === e.currentTarget) unpinRail();
        }}
        onWheel={(e) => {
          unpinRail();
          inViewRef.current = null;
          if (e.deltaY < 0) {
            releaseFollow();
            readerUp();
          } else if (e.deltaY > 0) {
            // scrolling down while already near the end hands following back
            const vp = getVp();
            if (vp && vp.scrollHeight - vp.scrollTop - vp.clientHeight < 80) {
              releasedRef.current = false;
              stuckRef.current = true;
            }
          }
        }}
        onTouchStart={(e) => {
          touchY.current = e.touches[0]?.clientY ?? null;
        }}
        onTouchMove={(e) => {
          const y = e.touches[0]?.clientY;
          // a finger moving down drags earlier content into view
          if (touchY.current != null && y != null && Math.abs(y - touchY.current) > 4) unpinRail();
          if (touchY.current != null && y != null && y > touchY.current + 4) {
            releaseFollow();
            readerUp();
          }
          if (y != null) touchY.current = y;
        }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          // agent markup can leave an <a href> open around a code block —
          // Copy must not follow it too (codeClick prevents the default)
          if (codeClick(e, { onShow: showBlock })) return;
          const a = target.closest("a");
          if (!a) return;
          // never let an anchor navigate the app webview itself
          e.preventDefault();
          e.stopPropagation();
          const href = a.getAttribute("href");
          if (!href) return;
          // a link to one of the agent's files (lib/markdown.ts FILE_LINK)
          const file = fileLinkPath(href);
          if (file !== null) {
            openAgentFile(file);
            return;
          }
          // ⌘/Ctrl-click → system browser; mailto → mail app; else in-app
          if (/^mailto:/i.test(href) || (/^https?:/i.test(href) && (e.metaKey || e.ctrlKey)))
            api.openUrl(href).catch(() => {});
          else if (/^https?:/i.test(href)) props.onOpenLink(href);
        }}
        onKeyDown={(e) => {
          inViewRef.current = null;
          if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) unpinRail();
          if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") {
            releaseFollow();
            readerUp();
          }
          // code-block controls are span[role=button] — keyboard-operable
          codeKey(e, { onShow: showBlock });
        }}
      >
        {/* from 4xl on the rail is drawn: 12px more on each side keep the
            messages clear of it, and the column is wider by as much, so a wide
            pane's text stays as wide (the composer below does the same) */}
        <div
          ref={contentRef}
          role="log"
          aria-label={t("chat.transcript")}
          className="chat-log density-gap mx-auto flex w-full min-w-0 max-w-(--chat-max) flex-col gap-4 px-5 py-4 @4xl/chat:max-w-[calc(var(--chat-max)+1.5rem)] @4xl/chat:px-8"
        >
          {session.forked_from && (
            <div className="flex items-center justify-center gap-1.5 text-label text-muted-foreground">
              <GitBranch className="size-3.5" aria-hidden />
              {props.forkSourceTitle != null ? (
                <button
                  type="button"
                  onClick={() => props.onOpenSession?.(session.forked_from!)}
                  className="rounded underline-offset-2 hover:text-foreground hover:underline"
                >
                  {t("chat.forkedFrom", { title: props.forkSourceTitle })}
                </button>
              ) : (
                t("chat.forkedFromGone")
              )}
              {canCarryBack && props.forkSourceTitle != null && props.onOpenSession && msgs.some((m) => m.role === "user") && (
                <>
                  <span aria-hidden>·</span>
                  <button
                    type="button"
                    data-merge-back
                    disabled={running}
                    onClick={() => void carryBack()}
                    className="flex items-center gap-1 rounded underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
                  >
                    <Undo2 className="size-3.5" aria-hidden />
                    {t("merge.button")}
                  </button>
                </>
              )}
            </div>
          )}
          {session.compare && props.onOpenCompare && (
            <div className="flex items-center justify-center gap-1.5 text-label text-muted-foreground">
              <Columns2 className="size-3.5" aria-hidden />
              <button
                type="button"
                onClick={props.onOpenCompare}
                className="rounded underline-offset-2 hover:text-foreground hover:underline"
              >
                {t("ws.compare.notice")}
              </button>
            </div>
          )}
          {msgs.length === 0 && live.length === 0 && !running && (
            <EmptySession
              provider={provider}
              label={currentName}
              // a session on its own branch is named by the folder it started in
              workdir={session.worktree ? (session.worktree.origin ?? session.worktree.repo) : session.workdir}
              shortcuts={props.shortcuts ?? []}
              onPick={(text) => {
                abortDictation(); // the starter replaces the draft
                setDraft(text);
                composerRef.current?.querySelector("textarea")?.focus();
              }}
            />
          )}
          {hiddenCount > 0 && (
            <button
              onClick={showEarlier}
              className="mx-auto rounded-full border border-border bg-secondary/60 px-3 py-1 text-caption text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {hiddenCount === 1
                ? t("chat.showEarlier.one")
                : t("chat.showEarlier.many", {
                    shown: Math.min(hiddenCount, MSG_PAGE),
                    total: hiddenCount,
                  })}
            </button>
          )}
          {renderItems.map((it) =>
            it.kind === "day" ? (
              <DaySeparator key={`${session.id}:${it.key}`} ts={it.ts} />
            ) : it.kind === "stages" ? (
              <StageRun key={`${session.id}:${it.key}`} items={it.items} msgs={msgs} worked={it.worked} view={openness} />
            ) : (
              <div
                // a row opened in one session isn't open in the next one
                key={`${session.id}:${it.key}`}
                data-msg-idx={it.idx}
                className={cn(
                  // group/row: the turn's footer shows while the row is hovered
                  "group/row flex min-w-0 flex-col rounded-xl transition-shadow",
                  // off-screen rows skip layout/paint in long sessions
                  it.idx < msgs.length - 6 && "[content-visibility:auto] [contain-intrinsic-size:auto_96px]",
                  it.m.role === "user" ? "pointer-events-none items-end" : "items-stretch",
                  // not in a narrow pane, where the two could meet
                  it.close && "z-[1] -mb-6",
                  it.close === "line" && "@max-md/chat:mb-0",
                  it.close === "wide" && "@max-lg/chat:mb-0",
                  (matchIdx === it.idx || flashIdx === it.idx) && "ring-2 ring-ring/60 ring-offset-4 ring-offset-background"
                )}
              >
                <MessageBoundary text={it.m.text}>
                <MsgView
                  m={it.m}
                  idx={it.idx}
                  onEdit={editUser}
                  onRetry={retryUser}
                  compact={it.compact}
                  onRetryError={it.lastError && !running ? retryLast : undefined}
                  onFork={props.onFork && !running ? forkMsg : undefined}
                  onRewind={props.onSessionUpdated && !running && !steeredRows.has(it.idx) ? rewindMsg : undefined}
                  onPlan={planActions}
                  onPin={props.onPinMessage ? pinMsg : undefined}
                  onRegenerate={it.idx === lastAgentIdx && !running ? regenerate : undefined}
                  onContinueSecond={continueSecond}
                  onAskSecond={
                    it.idx === lastAgentIdx && props.onSecondOpinion && !props.second ? askSecond : undefined
                  }
                  onShowVisual={it.idx === lastAgentIdx && visualOffer ? showVisual : undefined}
                  suggestVisual={visualOffer === "suggest"}
                  reviewRun={reviewRunFor(reviewRuns, it.m)}
                  onShowReview={it.m.kind === "second" ? showReview : undefined}
                  cites={citesByIdx.get(it.idx)}
                  label={it.m.role === "agent" ? stampedAccountName(it.m, profiles) : undefined}
                />
                </MessageBoundary>
                {it.m.turn && it.m.kind !== "second" && <TurnImages msgs={msgs} idx={it.idx} />}
                {it.m.turn && it.m.kind !== "second" && (
                  <TurnSources msgs={msgs} idx={it.idx} onOpen={openLink} onOpenOutside={openOutside} />
                )}
                {it.m.turn && it.m.kind !== "second" && <TurnSubagents refs={it.m.turn.subagents} />}
                {it.m.turn && it.m.kind !== "second" && (
                  <DeployCards deploys={deploysOf(it.idx)} onOpen={openLink} onOpenOutside={openOutside} />
                )}
                {it.m.turn && it.m.kind !== "second" && (
                  <AnswerFoot
                    m={it.m}
                    onFork={props.onFork && !running ? forkMsg : undefined}
                    onPin={props.onPinMessage ? pinMsg : undefined}
                    onRegenerate={it.idx === lastAgentIdx && !running ? regenerate : undefined}
                    onAskSecond={it.idx === lastAgentIdx && props.onSecondOpinion && !props.second ? askSecond : undefined}
                    onShowVisual={it.idx === lastAgentIdx && visualOffer && visualOffer !== "suggest" ? showVisual : undefined}
                    sessionId={session.id}
                    idx={it.idx}
                    running={running}
                    onSession={turnSession}
                    onOpenFile={openFile}
                    session={session}
                    latest={it.idx === latestTurn}
                    onReviewTurn={it.idx === latestTurn ? reviewTurn : undefined}
                    editing={it.idx === latestTurn && editingIdx != null}
                  />
                )}
              </div>
            )
          )}
          {liveSteps.length > 0 && <StageRun key={`${session.id}:live`} items={liveSteps} live={running} view={openness} />}
          <DeployCards deploys={liveDeployList} onOpen={openLink} onOpenOutside={openOutside} />
          {liveImgs.length > 0 && <ImageStrip key="live-images" images={liveImgs} className="ml-10 my-1.5 max-w-[calc(92%_-_2.5rem)] self-start" />}
          {live.map((e, i) =>
            e.type === "tool" || e.type === "reasoning" ? null : e.type === "text" ? (
              // all pieces of the answer in ONE bubble, at the first piece's place
              liveText && liveText.at === i ? (
                <MessageBoundary key="live-answer" text={liveText.text}>
                  <AgentBubble
                    provider={provider}
                    label={currentName ?? t("chat.agent")}
                    text={liveText.text}
                    streaming
                  />
                </MessageBoundary>
              ) : null
            ) : e.type === "approval" ? (
              e.id !== pendingCards[0] ? null : e.kind === "question" ? (
                <QuestionCard
                  key={`a${e.id}`}
                  e={e}
                  position={cardPos}
                  escRef={cardEsc}
                  onAnswer={(a) => api.answerQuestion(session.id, e.id, a)}
                  onSkip={() => api.answerApproval(session.id, e.id, "decline")}
                />
              ) : e.kind === "image" ? (
                <ImageAskCard
                  key={`a${e.id}`}
                  e={e}
                  escRef={cardEsc}
                  onCreate={(p) => api.imageGenAnswer(session.id, e.id, p)}
                  onDecline={() => api.answerApproval(session.id, e.id, "decline")}
                  onAddAccount={props.onAddAccount}
                />
              ) : (
                <ApprovalCard
                  key={`a${e.id}`}
                  e={e}
                  step={cardPos}
                  escRef={cardEsc}
                  onAnswer={(d) => api.answerApproval(session.id, e.id, d)}
                />
              )
            ) : (
              <LiveEvent key={`l${i}`} e={e} provider={provider} label={currentName} />
            )
          )}
          {props.second && (
            <SecondOpinionLive
              provider={props.second.provider}
              label={props.second.label}
              sessionId={session.id}
              onStop={stopSecond}
              review={!!reviewApi?.running(session.id)}
            />
          )}
          {running && (
            <WorkingLine
              key={session.id}
              sessionId={session.id}
              step={currentStep ?? t("chat.working")}
              idle={currentStep == null}
              usage={turnUsage}
            />
          )}
          {recapNow && (
            <RecapCard
              recap={recapNow}
              onShow={
                recapNow.firstIdx != null
                  ? () => {
                      jumpTo(recapNow.firstIdx!);
                      props.recap?.onDismiss();
                    }
                  : undefined
              }
              onDismiss={() => props.recap?.onDismiss()}
            />
          )}
          {verifyCard && (
            <BrowserVerifyCard
              onCheck={() => {
                setVerifyGone(verifyKey);
                sendRef.current(t(VERIFY_PROMPT_KEY));
              }}
              onLater={() => setVerifyGone(verifyKey)}
            />
          )}
          {notesOnScreen && (
            <NotesSuggestCard onSuggest={() => notesAnswer("suggest")} onLater={() => notesAnswer("later")} onNever={() => notesAnswer("never")} />
          )}
          {proposals.map((p) => (
            <TaskProposalCard
              key={p.id}
              p={p}
              onReview={
                props.onReviewTask
                  ? () => {
                      dropTaskProposal(p.id);
                      props.onReviewTask?.(p);
                    }
                  : undefined
              }
              onDismiss={() => dropTaskProposal(p.id)}
            />
          ))}
          {messages.map((m) => (
            <SessionMessageCard
              key={m.id}
              msg={m}
              onSend={() => {
                dropMessage(m.id);
                const text = messagePrompt(m);
                // a running turn: it waits in the queue like a typed message
                if (running && props.onQueue) props.onQueue(text, []);
                else props.onSend(text);
              }}
              onDraft={() => {
                dropMessage(m.id);
                addToDraft(session.id, messagePrompt(m));
              }}
              onIgnore={() => dropMessage(m.id)}
            />
          ))}
          {/* both cards act on the session's account: with that gone (removed, or
              of a provider Renviel no longer has) the line below offers another */}
          {currentProfile && trustCard && trustDismissed !== trustCard.key && (
            <FolderTrustNoticeCard
              card={trustCard}
              name={providerName(provider)}
              busy={trusting}
              onTrust={
                props.onTrustFolder
                  ? async () => {
                      setTrusting(true);
                      try {
                        await props.onTrustFolder?.();
                      } finally {
                        setTrusting(false);
                      }
                    }
                  : undefined
              }
              onResend={resendAfterTrust}
              onDismiss={() => setTrustDismissed(trustCard.key)}
            />
          )}
          {currentProfile && hasUsageLimit && (
            <UsageLimitCard
              others={others}
              provider={provider}
              onSwitch={props.onSwitchAndRetry}
              resetAt={resetAt}
              armedAt={session.resume_at ?? null}
              onResume={!interactiveOnly(currentProfile) && !runSession ? props.onResumeAt : undefined}
            />
          )}
        </div>
      </div>
      <SelectionBar root={contentRef} scroller={scrollRef} onQuote={quoteSelected} onSide={sideOkRef.current ? sideSelected : undefined} />
      {overflow && requests.length >= RAIL_MIN && (
        <MessageRail
          msgs={msgs}
          requests={requests}
          active={railActive}
          onSelect={(idx, last) => {
            if (last) scrollToBottom(true);
            else jumpTo(idx);
            // after the move: scrollToBottom lets go of an earlier pin
            railPin.current = idx;
            setRailActive(idx);
          }}
        />
      )}
      {!atBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          // hidden while a visual's picture is taken (VisualCard)
          data-float=""
          className="absolute inset-x-0 bottom-3 z-10 mx-auto flex w-fit items-center gap-1.5 rounded-full border border-border bg-popover/95 px-3 py-1.5 text-label font-medium shadow-lg backdrop-blur transition-colors hover:bg-accent"
        >
          <ArrowDown className="size-3.5" />
          {t("chat.jumpLatest")}
          {unseen > 0 && (
            <span className="rounded-full bg-ring px-1.5 text-caption text-background">
              {t("chat.jumpNew", { n: unseen })}
            </span>
          )}
        </button>
      )}
      <div className="sr-only" aria-live="polite">{announce}</div>
      </div>

      <footer className="chat-composer mx-auto w-full max-w-(--chat-max) px-5 pb-2.5 pt-2 @4xl/chat:max-w-[calc(var(--chat-max)+1.5rem)] @4xl/chat:px-8">
        <div ref={composerRef} className="relative">
        {(menu.length > 0 || (mentionFrag != null && !slashDismissed && mentionFrag.length > 0)) && (
          <SuggestList items={menu} at={slashIdx} onAt={setSlashIdx} onPick={pickMenu} />
        )}
        {picker && (
          <ProfilePicker
            profiles={profiles}
            currentId={session.profile_id}
            title={picker === "second" ? t("chat.second.pick") : t("chat.switch.pick")}
            readOnlyOnly={picker === "second"}
            onClose={() => {
              setPicker(null);
              focusComposer();
            }}
            onPick={(p) => {
              const which = picker;
              setPicker(null);
              if (which === "second") props.onSecondOpinion?.(p.id);
              else props.onSwitch(p.id);
              focusComposer();
            }}
          />
        )}
        {/* one list per session (it closes an open editor on its way out) and
            mounted while the queue is empty too: it says when a message being
            edited left the queue */}
        {props.queued && props.onRemoveQueued && props.onSendNow && (
          <QueueList
            key={session.id}
            items={props.queued}
            paused={props.queuePaused ?? null}
            running={running}
            onRemove={props.onRemoveQueued}
            onSendNow={props.onSendNow}
            onSteer={props.onSteerQueued}
            onEditStart={props.onEditQueuedStart}
            onEditSave={props.onEditQueued}
            onEditCancel={props.onEditQueuedCancel}
            onMove={props.onMoveQueued}
          />
        )}
        {compactOffer && (
          // nothing compacts without a yes: the message waits for the pick
          <div
            role="alertdialog"
            data-inline-card
            aria-label={compactOfferLine}
            className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-2xl border border-border bg-card px-3.5 py-2.5 text-label shadow-[0_1px_2px_rgb(0_0_0/0.05)]"
          >
            <YourFace size={28} state="wait" />
            <span className="min-w-0 flex-1">
              <YourVoiceLine avatar={false} />
              <span className="block text-body text-foreground">{compactOfferLine}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <button type="button" className={cn(PILL.quiet, "h-7")} onClick={declineCompactOffer}>
                {t("chat.compact.sendAsIs")}
              </button>
              <button type="button" className={cn(PILL.primary, "h-7")} onClick={() => void acceptCompactOffer()}>
                {t("chat.compact.compactAndSend")}
              </button>
              <button
                type="button"
                aria-label={t("chat.compact.cancel")}
                title={t("chat.compact.cancel")}
                onClick={() => setCompactOffer(null)}
                className="grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </span>
          </div>
        )}
        <SideChat sessionId={session.id} />
        <Dialog open={!!blockVisual} onOpenChange={(o) => !o && setBlockVisual(null)}>
          <DialogContent className="max-w-3xl">
            <DialogTitle>{shownVisual?.title ? t("visual.inChat") : t(shownVisual?.chart ? "chat.tool.chart" : "code.showHere")}</DialogTitle>
            {shownVisual && (
              // (the Code panel would open behind this dialog)
              <VisualCodeContext.Provider value={null}>
                <VisualCard session={shownVisual.owner ?? session.id} id={shownVisual.id} title={shownVisual.title ?? t(shownVisual.chart ? "chat.tool.chartTitle" : "code.blockVisual")} onOpenLink={props.onOpenLink} />
              </VisualCodeContext.Provider>
            )}
          </DialogContent>
        </Dialog>
        {props.onSessionUpdated && (
          <RewindDialog
            session={session}
            index={rewindAt}
            running={running}
            onClose={() => setRewindAt(null)}
            onSession={(s) => props.onSessionUpdated?.(s)}
          />
        )}
        <ReviewBar
          sessionId={session.id}
          onAdd={(text) => {
            abortDictation(); // the draft changes under it
            setDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n` : "") + text);
            focusComposer();
          }}
        />
        {/* say it up front — a send would only fail with the backend's
            error — and offer the switch that lets the session go on */}
        {profileGone && !liveSwitch && (
          <div className={cn(STATUS_LINE, "text-muted-foreground")}>
            <CircleAlert className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">{t("chat.accountGone")}</span>
            <button
              type="button"
              onClick={() => setPicker("switch")}
              className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {t("chat.accountGone.switch")}
            </button>
          </div>
        )}
        {codexPlan && !profileGone && !liveSwitch && (
          <div className={STATUS_LINE} data-codex-plan>
            <CircleAlert className="size-3.5 shrink-0 text-warn" aria-hidden />
            <span className="min-w-0 flex-1">{t("chat.codexPlan", { plan: codexPlan })}</span>
          </div>
        )}
        {props.workflowRun && (props.workflowRun.status === "running" || props.workflowRun.status === "paused") && (
          <div
            className={STATUS_LINE}
          >
            <Workflow className={cn("size-3.5 shrink-0", props.workflowRun.status === "paused" ? "text-warn" : "text-foreground")} aria-hidden />
            <span className="min-w-0 flex-1 truncate">
              {t("chat.wf.bar", {
                name: props.workflowRun.workflow.name,
                i: Math.min(props.workflowRun.step + 1, props.workflowRun.steps.length),
                n: props.workflowRun.steps.length,
              })}
              {props.workflowRun.status === "paused" && ` · ${t("ws.wf.status.paused")}`}
            </span>
            {props.onShowTasks && (
              <button
                type="button"
                onClick={props.onShowTasks}
                className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {t("chat.wf.show")}
              </button>
            )}
            {props.onStopWorkflow && (
              <button
                type="button"
                onClick={props.onStopWorkflow}
                className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {t("chat.wf.stop")}
              </button>
            )}
          </div>
        )}
        <GoalBar ctl={goalCtl} />
        {liveSwitch && (
          <div className={STATUS_LINE}>
            <ArrowLeftRight className="size-3.5 shrink-0 text-ring" aria-hidden />
            {(() => {
              const tp = profiles.find((p) => p.id === liveSwitch.profileId);
              return tp ? <ProviderLogo provider={tp.provider} /> : null;
            })()}
            <span className="min-w-0 flex-1 truncate">
              {t("chat.handoffTo", { label: liveSwitch.label })}
            </span>
            {/* an applied switch is undone by switching straight back
                (the backend restores that account's session) */}
            {(!liveSwitch.applied ||
              (liveSwitch.undoTo && profiles.some((p) => p.id === liveSwitch.undoTo))) && (
              <button
                onClick={() =>
                  liveSwitch.applied && liveSwitch.undoTo
                    ? props.onSwitch(liveSwitch.undoTo)
                    : props.onCancelSwitch()
                }
                className="shrink-0 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {t("chat.cancel")}
              </button>
            )}
          </div>
        )}
        <InputGroup className={COMPOSER_FRAME}>
          <SnowCap most={10} />
          {quotes.length > 0 && (
            <InputGroupAddon align="block-start" className="px-4 pt-3.5">
              <QuoteList
                quotes={quotes}
                canShow={quoted}
                onShow={showQuote}
                onNote={(id, note) => setQuotes((l) => l.map((q) => (q.id === id ? { ...q, note } : q)))}
                onRemove={(id) => {
                  setQuotes((l) => l.filter((q) => q.id !== id));
                  focusComposer();
                }}
                onEnter={focusComposer}
              />
            </InputGroupAddon>
          )}
          {(attachments.length > 0 || editingIdx != null || picture) && (
            <InputGroupAddon
              align="block-start"
              className="flex flex-wrap items-center gap-2 px-3.5 pt-3.5"
            >
              {picture && editingIdx == null && (
                <>
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-secondary pl-3 pr-1.5 text-label" data-testid="picture-tag">
                    <ImageIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    {t("chat.imageGen.tag")}
                    <button
                      type="button"
                      onClick={() => {
                        setPicture(null);
                        focusComposer();
                      }}
                      aria-label={t("img.direct.remove")}
                      title={t("img.direct.remove")}
                      className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                  <MakerMenu side="top" accounts={picture.accounts} value={picture.id} onChange={(id) => setPicture({ ...picture, id })} />
                </>
              )}
              {editingIdx != null && (
                <Badge
                  variant="secondary"
                  className="gap-1 text-caption font-normal text-muted-foreground"
                >
                  {t("chat.editing")}
                  <button
                    onClick={cancelEdit}
                    aria-label={t("chat.cancelEdit")}
                    title={t("chat.cancelEdit")}
                    className="ml-0.5 rounded hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              )}
              {attachments.map((a) => (
                <ComposerAttachment
                  key={a}
                  path={a}
                  onRemove={() => setAttachments((x) => x.filter((p) => p !== a))}
                />
              ))}
            </InputGroupAddon>
          )}
          <InputGroupTextarea
            // a name that stays while typing: a placeholder goes away
            aria-label={t("chat.inputLabel")}
            value={draft}
            onPaste={onPaste}
            placeholder={
              quotes.length
                ? t(quotes.length === 1 ? "quote.placeholder.one" : "quote.placeholder.many")
                : running
                ? props.onQueue && props.onSteerText
                  ? t(props.followUp === "steer" ? "composer.placeholderSteer" : "composer.placeholderQueue", { key: modKey("") })
                  : t(props.onQueue ? "chat.placeholderRunning" : splitRef.current ? "split.placeholderRunning" : "sw.placeholderRunning")
                : // the keys' hint only in an empty session; then just "Message…"
                  session.messages.length === 0
                  ? t("chat.placeholder")
                  : t("chat.placeholderShort")
            }
            onChange={(e) => {
              setDraft(e.target.value);
              dictation.typed(e.target.value);
              setSlashDismissed(false);
            }}
            onKeyDown={(e) => {
              // IME composition (Turkish/CJK input methods): Enter confirms
              // the candidate, it must not send
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape" && slashHits.length === 0) {
                if (running) {
                  e.preventDefault();
                  // a card that waits says "Esc to deny / skip": the caret is
                  // still here after a send, so Esc answers the card; a held
                  // key never runs on into stopping the turn
                  if (cardEsc.current) {
                    if (!e.repeat) cardEsc.current();
                  } else if (!e.repeat) stopTurn();
                  return;
                }
                if (editingIdx != null) {
                  e.preventDefault();
                  cancelEdit();
                  return;
                }
              }
              // ↑ in an empty composer edits the last message you sent
              if (e.key === "ArrowUp" && !draft && slashHits.length === 0 && !running) {
                for (let i = msgs.length - 1; i >= 0; i--) {
                  if (msgs[i].role === "user") {
                    e.preventDefault();
                    editUser(i);
                    return;
                  }
                }
              }
              if (slashHits.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSlashIdx((i) => Math.min(i + 1, slashHits.length - 1));
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlashIdx((i) => Math.max(i - 1, 0));
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                  e.preventDefault();
                  pickMenu(slashHits[Math.min(slashIdx, slashHits.length - 1)]);
                  return;
                }
              }
              // ⌘⇧S / Ctrl+Shift+S: stash the draft (⌘S belongs to the editor)
              if (isMod(e) && e.shiftKey && isLetterKey(e, "s")) {
                e.preventDefault();
                stashNow();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                const mod = isMod(e);
                // ⌘⌥Enter: send, then a new session; ⌘Enter: the other follow-up
                submit({ invert: mod && !e.altKey, andNew: mod && e.altKey });
              }
            }}
            rows={1}
            className={cn(COMPOSER_TEXT, "max-h-[40vh] min-h-0 overflow-y-auto")}
          />
          <InputGroupAddon align="block-end" className={COMPOSER_ROW}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={t("chat.menu.more")} title={t("chat.menu.more")} className={ROUND_BUTTON}>
                  <Plus className="size-4" />
                </button>
              </DropdownMenuTrigger>
              {/* what goes into the message first, the rest in three submenus
                  (owner, 2026-12-24: the menu had grown to 17 rows) */}
              <DropdownMenuContent align="start" side="top" className="w-max max-w-64 min-w-52">
                <DropdownMenuItem
                  onClick={async () => {
                    const files = await pickFiles();
                    if (files.length) addAttachments(files);
                  }}
                >
                  <Paperclip /> {t("chat.menu.attach")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setCaptureOpen(true)}>
                  <AppWindow /> {t("capture.menu")}
                </DropdownMenuItem>
                {props.pictures && toolsReach && !isReadOnlyPerm(provider, props.permMode) && editingIdx == null && (
                  <DropdownMenuItem onClick={() => void startPicture()} data-testid="plus-picture">
                    <ImageIcon /> {t("chat.menu.picture")}
                  </DropdownMenuItem>
                )}
                {caps.addDir && (
                  <DropdownMenuItem
                    onClick={async () => {
                      const d = await pickDir();
                      if (d && !extraDirs.includes(d)) setOptions(!!session.web_search, [...extraDirs, d]);
                    }}
                  >
                    <FolderPlus /> {t("chat.menu.addDir")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {caps.webSearch && (
                  <DropdownMenuItem
                    role="menuitemcheckbox"
                    aria-checked={!!session.web_search}
                    title={t("chat.menu.webSearchDesc")}
                    onSelect={(e) => e.preventDefault()}
                    onClick={() => setOptions(!session.web_search, extraDirs)}
                  >
                    <Globe /> {t("chat.menu.webSearch")}
                    {session.web_search && <Check className="ml-auto size-3.5 text-ring" />}
                  </DropdownMenuItem>
                )}
                <GoalMenuItem ctl={goalCtl} Item={DropdownMenuItem} />
                <McpMenu
                  servers={props.mcpServers}
                  profileId={session.profile_id}
                  actions={props.mcpActions}
                  onReadOnly={() => toast.info(t("sw.mcpInMain"))}
                />
                <DraftsMenu canStash={canStash} onStash={stashNow} onRestore={restoreStashed} onRemove={removeStashed} />
                {props.windowing?.kind !== "satellite" && (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger data-testid="plus-panels">
                      <PanelRight /> {t("chat.menu.panels")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {props.blocks && (
                        <DropdownMenuItem role="menuitemcheckbox" aria-checked={blocksShown} onClick={toggleBlocks}>
                          <LayoutDashboard /> {t("panel.tab.overview")}
                          {blocksShown && <Check className="ml-auto size-3.5 text-ring" />}
                        </DropdownMenuItem>
                      )}
                      {(["files", "terminal", "tasks", "changes", "history"] as const).map((id) => {
                        const Icon = PANEL_META[id].icon;
                        return (
                          <DropdownMenuItem key={id} onClick={() => props.onTogglePanel(id)}>
                            <Icon /> {t(PANEL_META[id].label)}
                          </DropdownMenuItem>
                        );
                      })}
                      <DropdownMenuItem onClick={() => props.onView("editor")}>
                        <Code2 /> {t("chat.menu.editorPanel")}
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                )}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger data-testid="plus-more">
                    <Ellipsis /> {t("chat.menu.other")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-max max-w-72">
                    {props.onSendAndNew && (
                      <DropdownMenuItem
                        disabled={!canSend || editingIdx != null}
                        onClick={() => submit({ andNew: true })}
                        data-testid="send-and-new"
                      >
                        <SquarePen /> {t("composer.sendAndNew")}
                        <DropdownMenuShortcut className="pl-4">{IS_MAC ? "⌥⌘↩" : "Ctrl+Alt+Enter"}</DropdownMenuShortcut>
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onClick={copyConversation}>
                      <Copy /> {t("chat.menu.copyConversation")}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => insertText(session.workdir + " ")}>
                      <FolderTree /> {t("chat.menu.insertWorkdir")}
                    </DropdownMenuItem>
                    {props.windowing && (
                      <DropdownMenuItem onClick={props.windowing.kind === "main" ? props.windowing.open : props.windowing.showMain}>
                        <AppWindow />{" "}
                        {t(props.windowing.kind === "main" ? "sw.menu.open" : props.windowing.split ? "split.openHere" : "sw.menu.showMain")}
                      </DropdownMenuItem>
                    )}
                    {props.windowing?.kind === "satellite" && props.windowing.split?.popOut && (
                      <DropdownMenuItem onClick={props.windowing.split.popOut} data-testid="split-popout-menu">
                        <AppWindow /> {t("split.popOut")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </DropdownMenuContent>
            </DropdownMenu>
            <WindowCaptureDialog
              open={captureOpen}
              onOpenChange={setCaptureOpen}
              onCaptured={(c) => {
                // the picture now; the window's text follows into this
                // session's message while the picture is still there (and
                // only after it went in: the text goes in beside it)
                const sid = sessionIdRef.current;
                void captureTextAfter(addAttachments([c.path], sid), c).then((p) => p && addToDraft(sid, "", [p], c.path));
              }}
            />

            <MicButton dictation={dictation} className="ml-auto" />
            {running && props.onQueue && canSend && editingIdx == null && (
              <button
                type="button"
                className={ROUND_BUTTON}
                onClick={() => submit({ invert: props.followUp === "steer" })}
                aria-label={t("chat.queue.add")}
                title={t("chat.queue.add")}
              >
                <ListPlus className="size-4" />
              </button>
            )}
            <SendButton
              state={running ? (stopping ? "stopping" : "stop") : "send"}
              disabled={!running && !canSend}
              // held down, Enter would send and then stop
              onKeyDown={(e) => {
                if (e.repeat) e.preventDefault();
              }}
              onClick={(e) => {
                if (!running) {
                  // a click meant for Stop, when the turn has just ended, sends
                  // nothing: the box may hold an unfinished message
                  if (e.detail > 1 || Date.now() - stopClick.current < 600) return;
                  return submit();
                }
                // the second click of a double click on Send doesn't stop the
                // turn it started; while stopping (the CLI has up to 5s before
                // it is killed) a second click kills it at once
                if (e.detail > 1 && !stopping) return;
                stopClick.current = Date.now();
                stopTurn();
              }}
              aria-label={running ? (stopping ? t("chat.stopping") : t("chat.stop")) : t("chat.send")}
              title={
                running
                  ? stopping
                    ? t("chat.stoppingHint")
                    : t("chat.stop")
                  : canSend
                    ? t("chat.send")
                    : t(quotes.length ? "quote.sendEmpty" : "chat.sendEmpty")
              }
            />
          </InputGroupAddon>
        </InputGroup>

        <div className={COMPOSER_LINE} data-testid="composer-line">
          <div className={cn(LINE_LEFT, ((caps.webSearch && session.web_search) || (caps.addDir && extraDirs.length > 0)) && "flex-wrap")}>
            {/* the account's CLI's own modes only (providers.ts, checked against
                each CLI's --help); one mode is no choice, so no menu */}
            <PermMenu options={PERM_OPTIONS(provider)} value={props.permMode} onPick={props.onPermChange} label={t("chat.perm.heading")} />
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  {session.worktree ? (
                    // the folder IS the worktree: it can't be moved, and it is
                    // named by the folder the session started in
                    <span className={cn(LINE_CHIP, "max-w-56 cursor-default hover:bg-transparent hover:text-muted-foreground")}>
                      <Folder className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{baseName(session.worktree.origin ?? session.worktree.repo)}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={cn(LINE_CHIP, "max-w-56")}
                      onClick={async () => {
                        const d = await pickDir();
                        if (d) props.onWorkdirChange(d);
                      }}
                    >
                      <Folder className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{baseName(session.workdir)}</span>
                    </button>
                  )}
                </TooltipTrigger>
                <TooltipContent side="top">
                  {session.worktree
                    ? t("ws.branch.folderTip", { path: session.workdir })
                    : t("chat.workdirTip", { path: session.workdir })}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            {props.onWorktree && <SessionBranch session={session} running={running} onToggle={props.onWorktree} />}
            <GoalChip ctl={goalCtl} />
            {caps.webSearch && session.web_search && (
              <button
                type="button"
                onClick={() => setOptions(false, extraDirs)}
                title={t("chat.menu.webSearchDesc")}
                className={LINE_CHIP}
              >
                <Globe className="size-3.5" aria-hidden /> {t("chat.webSearchOn")}
                <X className="size-3 opacity-60" />
              </button>
            )}
            {caps.addDir &&
              extraDirs.map((d) => {
                const name = d.split(/[\\/]/).filter(Boolean).pop() ?? d;
                return (
                  <span
                    key={d}
                    title={`${t("chat.extraDirsTip")}: ${d}`}
                    className={cn(LINE_CHIP, "cursor-default hover:bg-transparent hover:text-muted-foreground")}
                  >
                    <Folder className="size-3.5 shrink-0" aria-hidden /> <span className="truncate">+{name}</span>
                    <button
                      type="button"
                      aria-label={t("chat.extraDir.remove", { dir: name })}
                      onClick={() => setOptions(!!session.web_search, extraDirs.filter((x) => x !== d))}
                      className="rounded hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                );
              })}
          </div>
          {/* the right end stays one group when a narrow line wraps */}
          <span className="ml-auto flex min-w-0 items-center gap-1">
            {/* the account, its model and the effort in one chip and one short
                menu; no "Auto" row (AccountModelPicker.tsx) */}
            <AccountModelPicker
              key={provider}
              onAddAccount={props.onAddAccount}
              profiles={profiles}
              currentId={session.profile_id}
              provider={provider}
              models={models}
              accountGone={profileGone}
              running={running}
              afterLimit={hasUsageLimit}
              value={session.model ?? null}
              lastModel={session.last_model ?? null}
              configured={configured}
              settingsModel={props.settingsModel ?? null}
              settingsModels={props.settingsModels}
              permModes={session.read_only ? undefined : props.permModes}
              effort={session.effort ?? null}
              settingsEffort={props.settingsEffort ?? null}
              onSwitch={props.onSwitch}
              onModel={(m, efforts) => props.onModelChange(m, efforts, session.id)}
              onEffort={props.onEffortChange}
              favorites={props.modelFavorites}
              onToggleFavorite={
                props.onFavorites ? (p, slug) => props.onFavorites!(toggleFavorite(props.modelFavorites, p, slug)) : undefined
              }
              openSignal={pickerSignal}
              persistent={props.persistent}
              fast={
                provider === "codex" && currentProfile && !currentProfile.endpoint
                  ? {
                      on: !!session.fast,
                      onChange: (on) =>
                        void api
                          .setSessionFast(session.id, on)
                          .then((s) => props.onSessionUpdated?.(s))
                          .catch((e) => toast.error(codeText(e))),
                    }
                  : null
              }
            />
            {/* the circle under the send button: the session's context and the
                account's tightest limit (ContextRing.tsx); always there, its
                centre on Send's (the line's 11 px + its own 12 = the frame's
                1 px stroke, 8 px gap and Send's 14) */}
            <ContextRing
              ctx={ctx}
              sessionId={session.id}
              turn={turnStamp}
              unmeasuredWindow={unmeasuredWindow}
              profile={currentProfile}
              provider={provider}
              running={running}
              canCompact={!!session.cli_session_id}
              autoCompact={props.autoCompact}
              onCompact={() => void compactNow()}
              onOpenUsage={props.onOpenUsage}
              onOpenCustomize={props.onOpenCustomize}
            />
          </span>
        </div>
        </div>
      </footer>
      </div>
      {props.blocks && blocksShown && (
        <aside aria-label={t("panel.tab.overview")} className="hidden w-72 shrink-0 @3xl/chat:flex" data-testid="chat-blocks">
          {props.blocks}
        </aside>
      )}
      </div>
    </div>
    </AccountsContext.Provider>
    </TableChartContext.Provider>
    </OpenLinkContext.Provider>
    </PictureViewerHost>
    </PictureSession.Provider>
    </SubagentSession.Provider>
  );
}
