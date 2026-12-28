import { percent } from "./lib/locale-number";
import Onboarding from "./components/Onboarding";
import { lastActivity } from "./lib/session-row";
import { showInvisible } from "./lib/untrusted";
import { liveStore, secondLive } from "./lib/live-store";
import { useFullSessions } from "./hooks/useFullSessions";
import { patchSession } from "./lib/session-list";
import { forkSkipped } from "./lib/fork-pr";
import { listedDirs, withListed } from "./lib/projects";
import { askText, askTitle, prFile, prFileName, textBase64 } from "./lib/pr-inbox";
import { savedDockSize } from "./lib/dock-size";
import { queueDeviceAsk, rememberDevices } from "./lib/devices";
import { typedMcpValue } from "./lib/mcp-secrets";
import { closeComputerAsks, queueComputerAsk } from "./lib/computer-use";
import { WhatsNewDialog } from "./components/WhatsNewDialog";
import { INSTALL, agentToolsReach, providerName, readOnlyPermOf } from "./providers";
import { NOTES_PROMPT_KEY, NOTES_WHY, goalSeesSend, memoryAutoKeeps, notesBlock, notesTurn } from "./lib/suggest-notes";
import SignInDialog, { type SignInRequest } from "./components/SignInDialog";
import { progressWords } from "./components/CliGate";
import { installView, trackInstall, type InstallTrack } from "./lib/install-progress";
import EndpointDialog from "./components/EndpointDialog";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { canGo, emptyNav, forget, go, navStep, visit, type NavHistory, type Place } from "./lib/nav-history";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { errorText, toastError } from "./lib/error-text";
import { useAppNotices } from "./lib/app-notices";
import { listen } from "@tauri-apps/api/event";
import { noteZoom, rememberLights } from "@/lib/use-window-chrome";
import { showWhenReady, waitBeforeShow } from "./lib/first-show";
import { readBootLook, rememberBootLook } from "./lib/boot-look";
import {
  api,
  type SessionMessage,
  onAccountChanged,
  onAccountError,
  onAgentBrowser,
  onComputerUse,
  ComputerUseRequest,
  onAgentDevice,
  DeviceAgentRequest,
  confirmDialog,
  onConfirmsChange,
  openConfirms,
  onAgentEvent,
  onTurnsResync,
  onOpenSessionRequest,
  onOpenPageRequest,
  onCliInstall,
  CliMissingError,
  onLoginStatus,
  onProfileMerged,
  quietInstalls,
  installsRunning,
  setInstallRunning,
  AccountInfo,
  Captured,
  McpServer,
  QuickAction,
  IssueRow,
  Profile,
  Provider,
  Session,
  SessionInfo,
  SessionSummary,
  TerminalSession,
  Settings,
  StreamEvent,
  ToolPaths,
} from "./api";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import { providerSpec } from "./providers";
import Sidebar, { LIST_W } from "./components/Sidebar";
import { SessionTabs } from "./components/SessionTabs";
import { CONTEXT_KIT, SessionMenuItems, type MenuKit, type SessionMenuActions } from "./components/SessionMenu";
import { isScratch } from "./lib/scratch";
import { DotBackdrop } from "./components/DotBackdrop";
import { SNOW_CHAT, SnowBackdrop } from "./components/SnowBackdrop";
import { SnowContext, useSeason } from "./hooks/useSnow";
import { closeTab, keepLiving, loadTabs, moveTab, openTab, saveTabs, stepTab } from "./lib/tabs";
import { StripSlots } from "./lib/strip-slots";
import { cn } from "@/lib/utils";
import { sessionTitle } from "@/lib/session-title";
import Chat from "./components/Chat";
import type { SettingsCat } from "./components/SettingsModal";
import Welcome from "./components/Welcome";
import CommandPalette from "./components/CommandPalette";
import { ThemeProvider, Theme } from "./lib/theme";
import { applyAppearance, normalizeAppearance, setSystemAccent, type Appearance } from "./lib/appearance";
import { Toaster } from "@/components/ui/sonner";
import { approvalToastId, toasterLift, toasterPlace, useModalOpen } from "@/lib/toasts";
import { hiddenByView, setExplorerOpen, togglesExplorer } from "@/lib/editor-explorer";
import { SidebarProvider, SidebarInset, SidebarToggleButton, useSidebar } from "@/components/ui/sidebar";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { DockChooser, DockSlotView, FloatWindow, useDockDrag, type DockHost } from "./components/Dock";
import { sessionFiles } from "./lib/session-history";
import { FilesPanel, TerminalPanel } from "./components/Panels";
import { ChangesPanel, HistoryPanel } from "./components/SessionPanels";
import { OverviewPanel } from "./components/OverviewPanel";
import TasksPanel from "./components/TasksPanel";
import BrowserView from "./components/BrowserView";
import { WorkflowDialog, WorkflowRunDialog } from "./components/WorkflowDialogs";
import type { MainView } from "./components/ViewSwitch";
import {
  closePanel,
  isVisible,
  loadLayout,
  movePanel,
  orderTabs,
  panelsIn,
  saveLayout,
  showPanel,
  toggleDock,
  togglePanel,
  type DockSlot,
  type Layout,
  type PanelId,
} from "./lib/layout";
import { runInNewTerminal, stopSessionTerminals } from "./lib/terminals";
import { actionForKey, worktreeSetup } from "./lib/quick-actions";
import { worktreeStamp } from "./lib/worktree";
import { PERSON, sessionOf, sizeText, worktreeErrorText, type WorktreeOptions } from "./lib/worktree-options";
import { showIncluded } from "./components/WorktreeOptions";
import { trustSessionFolder } from "./lib/folder-trust";
import { withGitConsent } from "./lib/git-consent";
import { permModeFor, type PermOverride } from "./lib/permission";
import { dropSession as dropEditorSession, openFile as openEditorFile, reloadAll as reloadEditorFiles } from "./lib/editor-store";
import { useWorkflowRunner } from "./lib/workflow-runner";
import { clearLive, pausedToday, readPrefs as readBudgetPrefs, recordUsage, setLive, workflowCap } from "./lib/budget-store";
import { useVerifyHost } from "./lib/use-verify-host";
import type { GoalApi } from "./lib/verify-api";
import { VerifyProvider } from "./components/CheckUi";
import { setScopeChoice } from "./lib/review-scope";
import { addToDraft, appendDraft, carryDraftToWindow, dropCarriedDraft, saveDraft, undoCarriedDraft } from "./lib/drafts";
import { sendFirst } from "./lib/new-session";
import { restoreRefused } from "./lib/send-restore";
import { newId, workflowProblem, type Workflow } from "./lib/workflows";
import { proposalDraft } from "./lib/task-proposals";
import { DevicePanel } from "./components/DevicePanel";
import { PrInboxDialog } from "./components/PrInbox";
import type { CustomTab, CustomView } from "./components/CustomizePage";
import { CompareDialog, ComparePage } from "./components/Compare";
import { ImportSessionsDialog } from "./components/ImportSessionsDialog";
import { IssuesDialog, type IssueStart } from "./components/IssuesDialog";
import { LinearDialog } from "./components/LinearDialog";
import { issueBranchName, issueSessionTitle } from "./lib/issues";
import { openIn, useOpenTargets } from "./lib/open-in";
import { dueResumes, lastUserRequest, runSessionIds } from "./lib/resume";
import { lastRequestIndex } from "./lib/requests";
import { useAutomations } from "./lib/use-automations";
import { isAutomationSession } from "./lib/automation-runner";
import { AutomationsSection } from "./components/AutomationsSection";
import { AutomationsPage } from "./components/ScheduledPage";
import { AutomationDialog } from "./components/AutomationDialog";
import { useIssueQueue } from "./lib/use-issue-queue";
import { queueWorkdir } from "./lib/issue-queue";
import { IssueQueueDialog } from "./components/IssueQueueDialog";
import { IssueQueueSection } from "./components/IssueQueueSection";
import { compareBranchName, compareGroup } from "./lib/compare";
import { clearReview } from "./lib/review";
import { dropSide } from "./lib/side-chat";
import { useDiffReview } from "./lib/use-diff-review";
import { DiffReviewContext } from "./lib/diff-review-api";
import { pruneDrafts, removeDraft } from "./lib/drafts";
import { forgetProfile, pruneProfiles } from "./lib/browser-profile";
import { SplitPane } from "./components/SplitPane";
import type { McpMenuActions } from "./components/McpMenu";
import { mcpEntryOf, setReach } from "@/lib/mcp-access";
import { SplitButton } from "./components/SplitButton";
import { useSplitDrag } from "./hooks/useSplitDrag";
import { besideCandidates, besideFull, sameGeometry, SPLIT_MAX_BESIDE, splitGeometry, splitPaneId, splitShownCount, type SplitGeometry } from "./lib/split";
import { SplitPanes, type PaneHost } from "./lib/split-panes";
import { bindingFor, bindingLabel, type BindingId } from "./lib/keybindings";
import { ComputerUseAsk } from "./components/ComputerUseAsk";
import { DeviceAsk } from "./components/DeviceAsk";
import { captureErrorText, captureText, toastCaptureError } from "./lib/window-capture";
import { defaultModelFor, forgetModels, PERSISTENT, persistentAllowed } from "./lib/models";
import { forgetMade, leftBehind, terminalMayEnd } from "./lib/sign-in";
import { toastFolderTrust } from "./components/FolderTrustCard";
import { LoginLayer } from "./components/LoginScreen";
import { ARCHIVE_EVERY_MS, archiveCandidates, closedPr } from "./lib/archive";
import { draftInto, eventText, watchedIds, watchTick, WATCH_EVERY_MS } from "./lib/pr-watch";
import { setDictationWords } from "./lib/dictation-words";
import { dropEmptyKey, setShownBindings, useBindingLabel } from "./lib/binding-hints";
import { ACCOUNTS_ENABLED } from "./lib/features";
import { UPDATE_EVERY_MS, UPDATE_ON_RETURN_MS, justUpdated, updateBusy, updateFound, useUpdate } from "./lib/update";
import { dropOldLine } from "./lib/whats-new-tour";
import { CLI_NOTICES_SEEN, OFFLINE, cliNotices, cliUpdateRefusal, updateToast, updatingProvider } from "./lib/cli-updates";
import { LaunchUpdate } from "./components/LaunchUpdate";
import { RelaunchCover } from "./components/RenvielMark";
import { WhatsNewTour, openTour } from "./components/WhatsNewTour";
import { UpdateCard } from "./components/UpdateCard";
import { LangContext, resolveLang, setCurrentLanguage, tt, useT } from "./i18n";
import { codexPlanWithoutCli } from "./lib/codex-plan";
import { playChime } from "./lib/chime";
import { BrowserTarget, nextTarget, uiZoom } from "./lib/browser";
import { VisualCodeContext, type VisualCodeRef } from "./lib/visual-code";
import { VisualCodePanel } from "./components/VisualCode";
import { pickFileName, pickPrompt, type PickedElement } from "./lib/pick";
import { CARD_BAR_H, ICON_BTN, TOPBAR_PLAIN, topbarHeight } from "./lib/chrome";
import { InCard } from "./components/TopBar";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { QueuedMsg } from "./components/ChatExtras";
import { beginEdit, bringToFront, cancelEdit, editQueued, inQueue, moveQueued, putBack, queueReady, removeQueued, withHold, type QueuePause } from "./lib/queue";
import { canSteer } from "./lib/steer";
import { useSubagents } from "./hooks/useSubagents";
import { useAttention } from "./hooks/useAttention";
import { useBrief, useBriefNotice } from "./hooks/useBrief";
import { briefCounts, markSeen, type BriefItem, type BriefTarget } from "./lib/brief";
import { mayOffer, onMemory } from "./lib/agent-memory";
import { faceOnScreen, noticeOf } from "./lib/lio-notice";
import { useLioNotice } from "./hooks/useLioNotice";
import { loadLook, nameOf } from "./lib/my-avatar";
import { useIslandFeed } from "./hooks/useIslandFeed";
import { IDLE, nextAttention, questionsWaiting, wantsLook, type AttentionCounts } from "./lib/attention";
import { newSessionRequest, type DeepLink } from "./lib/deep-link";
import StartView, { type StartPrefill } from "./components/StartView";
import { withFolderAccount } from "./lib/folder-account";
import { nextRunFor } from "./lib/automations";
import { highLayerOpen, useHighLayerOpen } from "./lib/layers";
import { AttentionDot } from "./components/AttentionBadge";
import { mergeLive, withApprovals } from "./lib/live";
import { owedHandoff, transcriptStamp, type PendingSwitch } from "./lib/handoff";
import { IS_MAC, baseName, inTerminal, isMod, modKey } from "./lib/platform";
import { useQuotaWarnings } from "./lib/quota-notify";
import { useSessionWindows } from "./lib/use-session-windows";
import { isBusyRefusal, isForeignTurnStart, limitQuestion, sameProviderAfterLimit } from "./lib/session-window";
import { accountName, uniqueAccountName } from "./lib/account-name";

// the editor pulls in CodeMirror — loaded the first time it opens
const EditorView = lazy(() => import("./components/EditorView"));
const AllDiffsPage = lazy(() => import("./components/AllDiffs"));
// opened now and then: out of the first load
const SettingsModal = lazy(() => import("./components/SettingsModal"));
const CustomizePage = lazy(() => import("./components/CustomizePage"));

// stable "nothing streaming" value — a fresh [] per render would re-render
// the memoized chat rows for nothing

const queuedMsg = (text: string, attachments: string[]): QueuedMsg => ({
  id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  text,
  attachments,
});

// The strip above the cards: the window's ground,
// where the macOS traffic lights sit (the cards can't hold them), with the
// session list's toggle and the back / forward arrows beside them (owner,
// 2026-11-27, on Windows too, under its native title bar) and the window
// dragged from it. Its height is the lights' (--topbar-h) on macOS and
// STRIP_PLAIN on Windows; the cards' rows have their own (CARD_BAR_H).
const STRIP_PLAIN = 36;
/** the rail's width (Sidebar.tsx `w-14`): the tabs begin at the rail plus the list */
const RAIL_W = 56;
const STRIP_BTN = "flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
function WindowStrip({
  attention,
  lights,
  canBack,
  canForward,
  onStep,
  listToggle = true,
  leftWidth,
  tabs,
  toolsSlot,
  toolsHidden,
}: {
  attention?: AttentionCounts;
  lights: boolean;
  /** the list's toggle: off while Settings shows (it hides the list) */
  listToggle?: boolean;
  canBack: boolean;
  canForward: boolean;
  onStep: (step: -1 | 1) => void;
  /** the rail and the list's width while the list shows: the tabs begin over the list's edge */
  leftWidth?: number;
  /** the open sessions (SessionTabs) */
  tabs?: ReactNode;
  /** where the chat's or the editor's tools go (lib/strip-slots.ts) */
  toolsSlot?: (el: HTMLElement | null) => void;
  /** a page (Settings, Customize…) covers the view: its tools step aside */
  toolsHidden?: boolean;
}) {
  const t = useT();
  const { state: sidebarState } = useSidebar();
  const backKey = IS_MAC ? "⌘[" : "Alt+←";
  const fwdKey = IS_MAC ? "⌘]" : "Alt+→";
  return (
    <div data-tauri-drag-region data-window-strip className="flex shrink-0 items-center pr-2" style={{ height: lights ? "var(--topbar-h)" : STRIP_PLAIN }}>
      <div
        data-tauri-drag-region
        className="flex h-full shrink-0 items-center gap-0.5"
        style={{ paddingLeft: lights ? "calc(var(--tl-right) + 16px)" : 8, width: sidebarState === "expanded" && leftWidth ? leftWidth : undefined }}
      >
        {listToggle && (
          <div className="relative">
            <SidebarToggleButton tooltip={t("app.chrome.toggleSidebar", { key: modKey("B") })} />
            {sidebarState === "collapsed" && attention && <AttentionDot counts={attention} />}
          </div>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" data-testid="nav-back" className={STRIP_BTN} disabled={!canBack} aria-label={t("app.chrome.back", { key: backKey })} onClick={() => onStep(-1)}>
              <ArrowLeft className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("app.chrome.back", { key: backKey })}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" data-testid="nav-forward" className={STRIP_BTN} disabled={!canForward} aria-label={t("app.chrome.forward", { key: fwdKey })} onClick={() => onStep(1)}>
              <ArrowRight className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("app.chrome.forward", { key: fwdKey })}</TooltipContent>
        </Tooltip>
        <div className="h-full flex-1" data-tauri-drag-region />
      </div>
      {tabs ?? <div className="h-full flex-1" data-tauri-drag-region />}
      <div ref={toolsSlot} className={cn("flex shrink-0 items-center", toolsHidden && "hidden")} data-strip-tools-slot />
    </div>
  );
}

const CODEX_PLAN_WARNED = "renviel-codex-plan-warned";

export default function App() {
  const [tools, setTools] = useState<ToolPaths>({});
  const [profiles, setProfiles] = useState<Profile[]>([]);
  // [] before the first listing isn't "no accounts" — Chat tells a session
  // whose account was removed from one whose profiles haven't loaded yet
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  // loginProfile (a stable callback) needs the current list
  const profilesRef = useRef<Profile[]>([]);
  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);
  // a Codex sign-in on a ChatGPT plan the CLI isn't offered on is said once
  // per account (a warning, never a refusal: lib/codex-plan.ts)
  useEffect(() => {
    let warned: string[] = [];
    try {
      // checked: a stored null or object made `.includes` throw
      const v: unknown = JSON.parse(localStorage.getItem(CODEX_PLAN_WARNED) ?? "[]");
      if (Array.isArray(v)) warned = v.filter((x): x is string => typeof x === "string");
    } catch {
      /* none yet */
    }
    const fresh = profiles.filter((p) => p.account_hint && codexPlanWithoutCli(p) && !warned.includes(p.id));
    if (!fresh.length) return;
    for (const p of fresh) {
      toast.warning(tt("chat.codexPlan.toast", { account: accountName(p), plan: codexPlanWithoutCli(p) ?? "" }), {
        duration: 15000,
      });
    }
    const keep = new Set(profiles.map((p) => p.id));
    try {
      localStorage.setItem(CODEX_PLAN_WARNED, JSON.stringify([...warned.filter((id) => keep.has(id)), ...fresh.map((p) => p.id)]));
    } catch {
      /* said again next launch */
    }
  }, [profiles]);
  const profilesLoadedRef = useRef(false);
  profilesLoadedRef.current = profilesLoaded;
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  // the tour waits for the real list — [] before the first load isn't "no sessions"
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [active, setActive] = useState<Session | null>(null);
  // the sessions beside the one on screen (SplitPane.tsx), from the left; up
  // to SPLIT_MAX_BESIDE, and the ones ⌘D brings back (lib/split-panes.ts;
  // App fills `paneHostRef` below)
  const paneHostRef = useRef<PaneHost | null>(null);
  const [paneStore] = useState(() => new SplitPanes(() => paneHostRef.current!));
  const panes = useSyncExternalStore(paneStore.subscribe, paneStore.get);
  // the sessions that have a window of their own (useSessionWindows, below)
  const windowedRef = useRef<ReadonlySet<string>>(new Set());
  // the panes' sessions while they show (set where their fit is known): on
  // screen for the attention layer and the approval toast
  const besideShownRef = useRef<readonly string[]>([]);
  /** the avatar takes a request over from the toast; false = it can't show it now */
  const lioRef = useRef<(sid: string, e: Extract<StreamEvent, { type: "approval" }>) => boolean>(() => false);
  // what ⌘D does (set once quietRun exists, below)
  const toggleSplitRef = useRef<() => void>(() => {});
  // ⌘⌥A / Ctrl+Alt+A and ⌘K: the next session that needs the person (set once
  // the attention layer exists, below)
  const nextAttentionRef = useRef<() => void>(() => {});
  // the chat header's session picker (SplitButton.tsx), also opened by ⌘K
  const [besidePicker, setBesidePicker] = useState(false);
  // the main area (the chat, or the two side by side): under two narrowest
  // chats (lib/split.ts splitFits) the pane isn't drawn. Only what changes
  // the render is state (fits, the panels' whole-percent minimum), so a drag
  // of a dock handle or the window edge doesn't re-render the app per frame.
  const mainRef = useRef<HTMLDivElement | null>(null);
  const [splitGeom, setSplitGeom] = useState<SplitGeometry>(() => splitGeometry(0));
  // live stream per session: a background turn keeps buffering, so coming
  // back to it (or re-selecting it — sidebar row, tray "running now") shows
  // its steps so far. The view renders only the buffer tagged with the
  // session on screen, so one session's events never land in another.
  const liveRef = useRef<Record<string, StreamEvent[]>>({});
  /** per session: how many events were merged (a turn end's late read
   *  checks nothing newer came in before it drops the live rows) */
  const liveSeq = useRef<Record<string, number>>({});
  // sessions with a turn in flight — per session, so switching sessions
  // mid-turn neither blocks the other composer nor allows a second send
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(new Set());
  const runningIdsRef = useRef(runningIds);
  runningIdsRef.current = runningIds;
  // synchronous mirror for the send paths — two sends in one tick must not
  // both pass the check before a render
  const runningRef = useRef(new Set<string>());
  const runningCountRef = useRef(0);
  runningCountRef.current = runningIds.size;
  // queued messages on their way into the running turn (the backend waits for
  // the CLI's verdict, up to 15 s) and sessions a "Send now" already stopped:
  // a second click must neither steer the message twice nor turn the stop
  // into a hard kill (a second stop kills at once)
  const steeringRef = useRef(new Set<string>());
  const sendNowStopRef = useRef(new Set<string>());
  const markRunning = useCallback((id: string, on: boolean) => {
    if (on) runningRef.current.add(id);
    else {
      runningRef.current.delete(id);
      sendNowStopRef.current.delete(id);
    }
    setRunningIds((prev) => {
      if (prev.has(id) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  // requested switches, per session — opening another session must not drop
  // one. A switch that already ran but whose send failed needs no entry: the
  // transcript still ends in its divider, which carries the note (owedHandoff).
  const pendingSwitchesRef = useRef<Record<string, PendingSwitch>>({});
  const [pendingSwitches, setPendingSwitches] = useState<Record<string, PendingSwitch>>({});
  const setPendingFor = useCallback((sid: string, ps: PendingSwitch | null) => {
    const cur = pendingSwitchesRef.current;
    if (!ps && !(sid in cur)) return;
    const next = { ...cur };
    if (ps) next[sid] = ps;
    else delete next[sid];
    pendingSwitchesRef.current = next;
    setPendingSwitches(next);
  }, []);
  // messages typed while a turn runs, per session — sent as turns end
  const [queues, setQueues] = useState<Record<string, QueuedMsg[]>>({});
  // sessions whose queue is held, and why: after a usage limit every queued
  // message would hit the same wall, after a failed send it would only fail
  // the same way. A manual send, a switch & retry or the queue's "Send now"
  // resumes it; QueueList says which of the two it is.
  const [pausedQueues, setPausedQueues] = useState<ReadonlyMap<string, QueuePause>>(new Map());
  const setQueuePaused = useCallback((sid: string, why: QueuePause | null) => {
    setPausedQueues((prev) => withHold(prev, sid, why));
  }, []);
  // second opinions streaming per session (key `<sid>::second` on the wire):
  // who answers, set at the start and dropped at the end; the streamed
  // events live outside React state (lib/live-store.ts `secondLive`), so a
  // piece of the answer draws its card, not the app
  const [seconds, setSeconds] = useState<Record<string, { provider: Provider; label: string }>>({});
  // sessions with a second opinion in flight — synchronous, so a second
  // /second can't replace (and on the backend's refusal delete) the running
  // one's card, stream and Stop button
  const secondBusy = useRef(new Set<string>());
  const [showSettings, setShowSettings] = useState(false);
  // the Settings page exists from its first opening until Save / Cancel /
  // Close; hidden in between (another page or a session over it), it keeps
  // its staged edits, and its live preview of the look is dropped
  const [settingsMounted, setSettingsMounted] = useState(false);
  // a page that fills the main card, with no session list beside it (owner,
  // 2026-11-27: Settings, then Customize and the scheduled tasks too)
  const fullPageRef = useRef(false);
  const chatHiddenRef = useRef(false);
  // ⌘B over Settings (which hides the list): leave it for the list, like the
  // rail's Sessions; anywhere else the usual toggle
  const sidebarShortcut = useCallback((): "open" | null => {
    if (!fullPageRef.current) return null;
    closePagesRef.current();
    return "open";
  }, []);
  const closePagesRef = useRef<() => void>(() => {});
  /** A workspace key or ⌘K entry (the editor, a dock, a panel) while a page
   *  covers the chat (Settings, Customize, the scheduled tasks): the page goes
   *  first, so what it does shows; it changed things out of sight before.
   *  True = a page was closed (a panel already open then only comes back into
   *  view instead of closing). */
  const leavePage = useCallback((): boolean => {
    if (!fullPageRef.current) return false;
    closePagesRef.current();
    return true;
  }, []);
  useEffect(() => {
    if (showSettings) setSettingsMounted(true);
    else setPreview(null);
  }, [showSettings]);
  // the Settings page to open on (the terminal's ▶ menu → Shortcuts)
  const [settingsCat, setSettingsCat] = useState<SettingsCat | undefined>();
  const [settingsMcp, setSettingsMcp] = useState<string | undefined>();
  useEffect(() => {
    if (showSettings) return;
    setSettingsCat(undefined);
    setSettingsMcp(undefined);
  }, [showSettings]);
  // first-run tour — replayable from Settings → About
  const [tourOpen, setTourOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  // Settings → Personalization → Dictation, read by the composer's dictation
  useMemo(() => setDictationWords(settings?.dictation_words, settings?.dictation_fillers), [settings?.dictation_words, settings?.dictation_fillers]);
  // the hints that name a shortcut follow Settings → Shortcuts (lib/binding-hints.ts)
  useEffect(() => setShownBindings(settings?.keybindings), [settings?.keybindings]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // ⌘K → "search in this conversation" / message hit → Chat's ⌘F bar
  const [findRequest, setFindRequest] = useState<{ sessionId: string; query: string; nonce: number } | null>(null);
  // History panel → scroll the chat to a message
  const [jumpRequest, setJumpRequest] = useState<{ sessionId: string; index: number; nonce: number } | null>(null);
  // the main view: the agent chat or the editor (buffers: lib/editor-store)
  const viewRef = useRef<MainView>("agent");
  const [view, setViewState] = useState<MainView>(() => {
    try {
      return localStorage.getItem("renviel-view") === "editor" ? "editor" : "agent";
    } catch {
      return "agent";
    }
  });
  viewRef.current = view;
  // the "All diffs" page of this session over either view (components/AllDiffs.tsx);
  // the side panels stay beside it
  const [diffsOf, setDiffsOf] = useState<string | null>(null);
  const [diffsJump, setDiffsJump] = useState<{ id: string; nonce: number } | null>(null);
  const diffsRef = useRef(false);
  const showDiffs = useCallback((sid: string | null) => {
    setDiffsJump(null);
    setDiffsOf(sid);
  }, []);
  const setView = useCallback((v: MainView) => {
    viewRef.current = v;
    setViewState(v);
    setDiffsOf(null);
    try {
      localStorage.setItem("renviel-view", v);
    } catch {
      /* not remembered */
    }
  }, []);
  // the tool panels around the main view (lib/layout): docked right (one or
  // two halves), under the main view, or floating
  const [layout, setLayoutState] = useState<Layout>(loadLayout);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const setLayout = useCallback((fn: (l: Layout) => Layout) => {
    setLayoutState((cur) => {
      const next = fn(cur);
      if (next !== cur) saveLayout(next);
      return next;
    });
  }, []);
  const [browserUrl, setBrowserUrl] = useState<BrowserTarget | null>(null);
  const [browserFull, setBrowserFull] = useState(false);
  // toasts leave a modal dialog's footer buttons alone (lib/toasts.ts)
  const modalOpen = useModalOpen();
  // the dock panels that can't show right now (`hidePanels`, below)
  const hideRef = useRef<PanelId[]>([]);
  const openLink = useCallback(
    (url: string) => {
      // a new target even for the same link: the pane may have navigated
      // away from it, and clicking it again must bring it back
      setBrowserUrl((cur) => nextTarget(cur, url));
      setLayout((l) => showPanel(l, "browser"));
    },
    [setLayout]
  );
  // the browser toolbar's X drops the page itself (a hidden tab kept
  // loading — and playing — it)
  const closeBrowser = useCallback(() => {
    setBrowserUrl(null);
    setBrowserFull(false);
    setLayout((l) => closePanel(l, "browser"));
  }, [setLayout]);
  // the visual whose code the Code panel shows (VisualCard's code button)
  const [visualCode, setVisualCode] = useState<VisualCodeRef | null>(null);
  const showVisualCode = useCallback(
    (v: VisualCodeRef | null) => {
      setVisualCode(v && { ...v, shownIn: activeRef.current?.id });
      setLayout((l) => (v ? showPanel(l, "code") : closePanel(l, "code")));
    },
    [setLayout]
  );
  // the right column opened with nothing remembered and no changes to show: the panels it
  // can hold, centred (Dock.tsx DockChooser; owner, 2026-11-27)
  const [rightChooser, setRightChooser] = useState(false);
  const rightChooserRef = useRef(false);
  rightChooserRef.current = rightChooser;
  const toggleDockSlot = useCallback(
    (d: "right" | "bottom") => {
      if (d === "bottom") {
        setLayout((l) => toggleDock(l, ["bottom"], ["terminal", "files", "tasks"], hideRef.current));
        return;
      }
      if (rightChooserRef.current) return setRightChooser(false);
      const l = layoutRef.current;
      const hide = hideRef.current;
      const shown = [...panelsIn(l, "right", hide), ...panelsIn(l, "right2", hide)];
      // open: what it shows closes. Closed: a session with changes opens on them, one
      // without on the choice of panels — never on what it showed last (it came back as
      // Files every time: owner, 2026-11-27)
      if (shown.length) return setLayout((x) => toggleDock(x, ["right", "right2"], [], hideRef.current));
      const changes = !!activeRef.current && sessionFiles(activeRef.current).length > 0;
      if (!changes || l.open.includes("changes")) return setRightChooser(true);
      setLayout((x) => showPanel(x.slot.changes === "right" || x.slot.changes === "right2" ? x : { ...x, slot: { ...x.slot, changes: "right" } }, "changes"));
    },
    [setLayout]
  );
  const editorShownRef = useRef(false);
  const togglePanelShown = useCallback(
    (p: PanelId) => {
      // in the editor, Files is its explorer (the dock's Files tab is hidden there)
      if (togglesExplorer(p, editorShownRef.current)) return setExplorerOpen((o) => !o);
      setLayout((l) => togglePanel(l, p, hideRef.current));
    },
    [setLayout]
  );
  /** a quick action: its command in a new terminal of the session's
   *  folder; the terminal panel shows when that session is on screen */
  const runAction = useCallback(
    (a: QuickAction, s: Session | null = activeRef.current) => {
      if (!s) return;
      runInNewTerminal(s.id, s.workdir, a.command);
      if (activeRef.current?.id === s.id) setLayout((l) => showPanel(l, "terminal"));
    },
    [setLayout]
  );
  // the area right of the sidebar — drop zones are measured on it
  const dockBoxRef = useRef<HTMLDivElement>(null);
  // floating windows' stacking order (last focused on top)
  const [floatOrder, setFloatOrder] = useState<PanelId[]>([]);
  // text for the composer from elsewhere (the editor's "Ask the agent")
  const [insertRequest, setInsertRequest] = useState<{ sessionId: string; text: string; nonce: number } | null>(null);
  // workflow editor / run prompts
  const [wfEdit, setWfEdit] = useState<{ wf: Workflow; isNew: boolean } | null>(null);
  const [wfRunAsk, setWfRunAsk] = useState<Workflow | null>(null);
  // the session on screen, for event handlers and async callbacks. Written
  // synchronously where the view changes (showSession / showIfActive) and on
  // commit — not during render: a render that skips a still-pending
  // navigation would point it back at the previous session
  const activeRef = useRef<Session | null>(null);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);
  const settingsRef = useRef<Settings | null>(null);
  // follows the state only when it changes: `saveSettings` moves the ref ahead
  // while a save is in flight, and an unrelated render must not move it back
  const settingsSeen = useRef<Settings | null>(null);
  if (settingsSeen.current !== settings) {
    settingsSeen.current = settings;
    settingsRef.current = settings;
  }
  const sessionsRef = useRef<SessionSummary[]>([]);
  sessionsRef.current = sessions;

  // an agent left a message for another session (session_messages.rs): the
  // card waits there; say so when that session isn't the one on screen
  useEffect(() => {
    const un = listen<SessionMessage>("session-message", (e) => {
      const m = e.payload;
      if (activeRef.current?.id === m.to) return;
      const to = sessionTitle(sessionsRef.current.find((s) => s.id === m.to)?.title);
      toast.info(tt("msg.toast", { from: m.from_title, to }), {
        action: { label: tt("msg.open"), onClick: () => void api.showMainWindow(m.to) },
      });
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // text a visual's own window put in the message box (visual_to_draft):
  // the session's draft lives here; the chat takes it live when it is open
  useEffect(() => {
    const un = listen<{ session?: unknown; text?: unknown }>("visual-draft", (e) => {
      const { session, text } = e.payload ?? {};
      if (typeof session === "string" && typeof text === "string" && text) addToDraft(session, text);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // computer use (computer_use.rs): the person allows an app for an agent, one
  // question at a time, one per app and session (a retry waits on the one on
  // screen); a turn's end or Esc takes its questions away (`gone`); Esc's
  // stop is said in a toast
  const [cuAsks, setCuAsks] = useState<ComputerUseRequest[]>([]);
  // answered or gone requests: a re-send that crossed the answer, or an ask
  // that arrived after its `gone`, stays off screen
  const cuAnswered = useRef(new Set<number>());
  useEffect(() => {
    const answered = cuAnswered.current;
    const un = onComputerUse((r) => {
      if (r.kind === "stopped") toast.info(tt("cu.stopped"));
      else {
        closeComputerAsks(answered, r);
        setCuAsks((q) => queueComputerAsk(q, r, answered));
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);
  // devices (devices.rs): an agent's first tap / text / install / app / link
  // on a device in a session waits for the person, one dialog per question
  // (a call asking what is already on screen waits on it: devices.rs `join`);
  // a turn's end takes its questions away. An agent's input (`act`) is the
  // Device panel's (its cursor and badge); here only the device's name is
  // kept, for the rows of calls that named it by id (lib/tool-label.ts)
  const [devAsks, setDevAsks] = useState<DeviceAgentRequest[]>([]);
  useEffect(() => {
    const un = onAgentDevice((r) => {
      if (r.kind === "act") rememberDevices([{ id: r.id, name: r.device }]);
      setDevAsks((q) => queueDeviceAsk(q, r));
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);
  const answerDev = (answer: "once" | "session" | "no") => {
    const head = devAsks[0];
    if (!head) return;
    setDevAsks((q) => q.slice(1));
    void api.deviceAgentAnswer(head.req, answer).catch(() => {});
  };
  const answerCu = (answer: "once" | "session" | "always" | "no") => {
    const head = cuAsks[0];
    if (!head) return;
    cuAnswered.current.add(head.req);
    setCuAsks((q) => q.slice(1));
    void api.computerUseAnswer(head.req, answer).catch(() => {});
  };

  // an agent's requests about the in-app browser (agent_browser.rs): a page
  // opens only for the session on screen, and a site that isn't local is the
  // person's call (once per session). A script question lasts its turn: the
  // turn's end takes it off screen ("gone")
  const scriptAsks = useRef(new Map<number, AbortController>());
  useEffect(() => {
    const asks = scriptAsks.current;
    const un = onAgentBrowser((r) => {
      if (r.kind === "gone") {
        for (const req of r.reqs) {
          asks.get(req)?.abort();
          asks.delete(req);
        }
      } else if (r.kind === "open" && r.url) {
        const shown = activeRef.current?.id === r.session_id && !document.hidden;
        if (!shown) return void api.browserAgentAnswer(r.req, "not-shown").catch(() => {});
        // the pane is created with the request's one-time token: that pane,
        // and no other one at the same address, becomes the agent's
        // (agent_browser.rs `claim`)
        const url = r.url;
        setBrowserUrl((cur) => nextTarget(cur, url, r.claim));
        setLayout((l) => showPanel(l, "browser"));
      } else if (r.kind === "ask" && r.host) {
        const title = sessionTitle(sessionsRef.current.find((s) => s.id === r.session_id)?.title);
        void confirmDialog(tt("agentBrowser.ask", { host: r.host, title }), undefined, { yes: "allow", fromAgent: true }).then((ok) =>
          api.browserAgentAnswer(r.req, ok ? "yes" : "no").catch(() => {})
        );
      } else if (r.kind === "eval" && r.code != null) {
        // a script can do anything in the page: each one is the person's
        // call, with the code shown as it is (hidden characters made visible;
        // appended, not a {var}, so no "$&" in it is read as a pattern)
        const title = sessionTitle(sessionsRef.current.find((s) => s.id === r.session_id)?.title);
        const message = `${tt("agentBrowser.eval", { host: r.host ?? "", title })}\n\n${showInvisible(r.code)}`;
        const gone = new AbortController();
        asks.set(r.req, gone);
        void confirmDialog(message, undefined, { yes: "run", fromAgent: true, signal: gone.signal }).then((ok) => {
          asks.delete(r.req);
          if (!gone.signal.aborted) void api.browserAgentAnswer(r.req, ok ? "yes" : "no").catch(() => {});
        });
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, [setLayout]);

  const [themeOverride, setThemeOverride] = useState<Theme | null>(() => {
    const t = localStorage.getItem("renviel-theme");
    return t === "light" || t === "dark" || t === "system" ? t : null;
  });
  // Settings modal live preview (theme / zoom / density) — cleared on close
  const [preview, setPreview] = useState<Partial<Pick<Settings, "theme" | "ui_scale" | "density" | "language" | "appearance">> | null>(null);
  const theme: Theme = preview?.theme ?? themeOverride ?? settings?.theme ?? "dark";
  // until settings are read: the last saved zoom / density / language (lib/boot-look.ts)
  const [bootLook] = useState(readBootLook);
  const uiScale = preview?.ui_scale ?? settings?.ui_scale ?? bootLook.ui_scale ?? 1;
  const density = preview?.density ?? settings?.density ?? bootLook.density ?? "comfortable";
  // one CSS px = `zoom` logical px — the in-app browser's native pane needs it
  const zoom = uiZoom(uiScale);
  useEffect(() => {
    // native webview zoom (like browser zoom) — scales the px-based type
    // scale too, and unlike CSS `zoom` keeps Radix popover positioning right
    noteZoom(zoom);
    try {
      // the hidden window comes up at this zoom, not before (lib/first-show.ts)
      waitBeforeShow(getCurrentWebview().setZoom(zoom));
    } catch {
      // no Tauri webview (plain-browser dev) — zoom is a no-op
    }
  }, [zoom]);
  useEffect(() => {
    document.documentElement.dataset.density = density;
  }, [density]);
  // Settings → Appearance (lib/appearance.ts): palette, accent, code theme and
  // font, chat width / text size, motion. Applied once settings are read
  // (index.html painted the cached choice until then). Settings' staged look
  // shows here at once; only the SAVED one goes to the cache the other windows
  // and the next launch paint from, so a preview never leaves this window.
  // Keyed on the stored object, not made per render: it can carry a picture of
  // up to 96 KiB (bg_image), and App renders often while a turn streams.
  const shownRaw = preview?.appearance ?? settings?.appearance;
  const appearanceKey = useMemo(() => JSON.stringify(normalizeAppearance(shownRaw)), [shownRaw]);
  const appearance = useMemo(() => JSON.parse(appearanceKey) as Appearance, [appearanceKey]);
  // the New Year look lies over the background, whatever it is (lib/season.ts)
  const snow = useSeason(appearance);
  const savedRaw = settings?.appearance;
  const savedLookKey = useMemo(() => JSON.stringify(normalizeAppearance(savedRaw)), [savedRaw]);
  const savedLook = useMemo(() => JSON.parse(savedLookKey) as Appearance, [savedLookKey]);
  const [accentRead, setAccentRead] = useState(0);
  const settingsLoaded = settings != null;
  useEffect(() => {
    if (settingsLoaded) applyAppearance(appearance, savedLook);
  }, [appearance, savedLook, settingsLoaded, accentRead]);
  // the "System" accent: read when chosen and whenever the window comes back
  // (the person may have changed it in System Settings meanwhile)
  useEffect(() => {
    if (appearance.accent !== "system") return;
    const read = () =>
      api
        .systemAccent()
        .then((v) => setSystemAccent(v) && setAccentRead((n) => n + 1))
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [appearance.accent]);
  // Add account, or one account signing in again (SignInDialog)
  const [signIn, setSignIn] = useState<SignInRequest | null>(null);
  const loginProfile = useCallback((id: string) => setSignIn({ id }), []);
  // UI language — Settings' staged choice previews live, like the theme
  const language = preview?.language ?? settings?.language ?? bootLook.language ?? "system";
  setCurrentLanguage(language); // non-React call sites (toasts) via tt()
  // the tray icon's menu and the macOS menu bar say it too ("system" resolved here)
  const menuLang = resolveLang(language);
  useEffect(() => {
    void api.setMenuLanguage(menuLang).catch(() => {});
  }, [menuLang]);
  // the macOS traffic lights over the window (the strip holds them); none on Windows
  const [overlayLights, setOverlayLights] = useState(() => /Mac/i.test(navigator.userAgent));
  // the session list's width (the person drags its edge). 272px since
  // 2026-11-30 (owner: 208 cut the titles); a width left at the old default
  // moves with it, one the person chose stays
  const [sidebarW, setSidebarW] = useState<string>(() => {
    const w = localStorage.getItem("renviel-list-w");
    return !w || w === "208px" ? `${LIST_W}px` : w;
  });
  // every usage door (the top bar's icon, an account row) opens Settings → Usage
  /** a session's latest turn on the "All diffs" page (the card under its answer) */
  const reviewTurn = (sid: string) => {
    setScopeChoice(sid, { scope: "turn", rev: null });
    showDiffs(sid);
  };
  const openUsage = () => {
    setSettingsCat("usage");
    setShowSettings(true);
  };
  // the scheduled tasks page (AutomationsPage: the inbox and the task list), a
  // page of the main area like Customize and Compare since 2026-11-13 (it was a
  // dialog); opening one of them, or any session, closes it
  const [scheduledOpen, setScheduledOpen] = useState(false);
  // Customize (skills + MCP servers): null = closed
  const [customize, setCustomize] = useState<{ tab: CustomTab; view: CustomView; entry?: string } | null>(null);
  const showMcpDir = customize !== null;
  const setShowMcpDir = (on: boolean) => {
    if (on) {
      setScheduledOpen(false);
      setShowSettings(false);
    }
    setCustomize(on ? { tab: "mcp", view: "discover" } : null);
  };
  // the comparison on screen (a `Session.compare` group) and the start dialog
  const [compareView, setCompareView] = useState<string | null>(null);
  const [compareAsk, setCompareAsk] = useState(false);
  /** closes every page of the main area (Customize, a comparison, the
   *  scheduled tasks page), so the chat is what shows. One helper for the
   *  doors that put the chat or another page on screen: a door that closed
   *  only some of them left the scheduled tasks page over ⌘K's "find in this
   *  conversation" */
  const closePages = useCallback(() => {
    setShowSettings(false);
    setCustomize(null);
    setCompareView(null);
    setScheduledOpen(false);
    setDiffsOf(null);
  }, []);
  /** Customize on what the person has, from the context ring's panel */
  const openCustomizeOn = (tab: "mcp" | "skills") => {
    closePages();
    setCustomize({ tab, view: "yours" });
  };
  closePagesRef.current = closePages;
  const fullPage = showSettings || !!customize || scheduledOpen;
  fullPageRef.current = fullPage;
  // the open session's chat, or the start view, is under a page (the Compare
  // page too, which shows no approval card)
  const chatHidden = fullPage || !!compareView;
  chatHiddenRef.current = chatHidden;
  // the main area shows the editor (the same test as its render below)
  const diffsShown = !showSettings && !customize && !compareView && !scheduledOpen && !!active && diffsOf === active.id;
  diffsRef.current = diffsShown;
  // Settings lies over the page, as over the chat and the editor: its place, a
  // half-typed comment stay
  const diffsMounted = !customize && !compareView && !scheduledOpen && !!active && diffsOf === active.id;
  const openDiffsFile = useCallback(
    (path: string) => {
      const a = activeRef.current;
      if (!a) return;
      openEditorFile(a.id, path);
      setView("editor");
    },
    [setView]
  );
  const editorShown = !showSettings && !customize && !compareView && !scheduledOpen && !!active && !diffsShown && view === "editor";
  // the browser tab exists only while it has a page; the Files tab steps
  // aside while the editor shows its own explorer (lib/editor-explorer.ts)
  // (and the Code tab only while the session on screen has its visual open there)
  const codeHere = !!visualCode && visualCode.shownIn === active?.id;
  const hidePanels = useMemo<PanelId[]>(
    () => [...(browserUrl ? [] : (["browser"] as PanelId[])), ...(codeHere ? [] : (["code"] as PanelId[])), ...hiddenByView(editorShown)],
    [browserUrl, codeHere, editorShown]
  );
  const codeOnScreen = isVisible(layout, "code", hidePanels);
  const visualCodeHost = useMemo(() => ({ open: codeOnScreen ? visualCode : null, show: showVisualCode }), [codeOnScreen, visualCode, showVisualCode]);
  hideRef.current = hidePanels;
  editorShownRef.current = editorShown;
  /** "Continue a terminal session" (ImportSessionsDialog) */
  const [importAsk, setImportAsk] = useState(false);
  /** a project's terminal chat, clicked in the session list (TerminalRows):
   *  a session of the first signed-in account of its own provider, whose CLI
   *  goes on with it, else of the first account, from a handoff note */
  const openTerminalChat = async (row: TerminalSession, target: Profile | null) => {
    if (!target) {
      toast.error(tt("ws.import.noAccount"));
      setSignIn({});
      return false;
    }
    try {
      const s = await api.importTerminalSession(row.provider, row.id, target.id);
      await refreshSessions();
      showSession(s);
      return true;
    } catch (e) {
      toast.error(tt("ws.import.failed", { error: String(e) }));
      return false;
    }
  };
  // "Start from an issue" (GitHub or GitLab; the palette and Source Control open it)
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [prInboxOpen, setPrInboxOpen] = useState(false);
  const [linearOpen, setLinearOpen] = useState(false);
  // editors / terminals a folder can be opened in (⌘K "Open folder in …")
  const openTargets = useOpenTargets();
  // undefined = still loading from disk, null = signed out, object = signed in
  const [account, setAccount] = useState<AccountInfo | null | undefined>();
  const [authError, setAuthError] = useState<string | null>(null);
  // The Renviel account is optional and unlocks nothing in the app: the
  // sign-in screen opens only when asked for (the sidebar's profile menu,
  // Settings → Renviel account). `loginOpen` = it is on screen.
  const [loginOpen, setLoginOpen] = useState(false);
  const openLogin = () => {
    setAuthError(null); // an earlier try's
    setLoginOpen(true);
  };

  // provider CLI one-click install
  const installCli = useCallback((provider: Provider) => {
    // already running (a sign-in gate's, whose progress it shows itself)
    if (installsRunning.has(provider)) return;
    toast.loading(tt("app.install.running", { name: providerName(provider) }), { id: `install-${provider}` });
    api.installCli(provider).catch((e) => toastError(e, { id: `install-${provider}` }));
  }, []);
  // a Claude Code / Codex account's custom-endpoint form (`isNew`: the account
  // was made for it, so closing the form without saving removes it)
  const [endpointFor, setEndpointFor] = useState<{ id: string; isNew: boolean } | null>(null);
  // each running install's stage and bytes, for its toast (CliGate keeps its own)
  const installTracks = useRef<Partial<Record<Provider, InstallTrack>>>({});
  useEffect(() => {
    const un = onCliInstall((ev) => {
      const id = `install-${ev.provider}`;
      const name = providerName(ev.provider);
      // an update of an installed CLI (Settings → Models → CLI updates): its
      // own words, no progress toast for an automatic one (lib/cli-updates.ts)
      if (ev.update) {
        setInstallRunning(ev.provider, !ev.done);
        const shown = updateToast(ev);
        const words = shown.key ? tt(shown.key, { name, version: shown.version ?? "" }) : "";
        if (shown.kind === "loading") toast.loading(words, { id });
        else if (shown.kind === "success") toast.success(words, { id, description: undefined });
        else if (shown.kind === "info") toast.info(words, { id, description: undefined });
        else if (shown.kind === "error")
          // the tool's own output only for a real failure, not under a known refusal
          toast.error(words, {
            id,
            description: shown.key === "cliup.toast.failed" ? (ev.error ?? "").slice(-300) || undefined : undefined,
          });
        if (ev.done && ev.ok) {
          api.detectTools().then(setTools).catch(() => {});
          window.dispatchEvent(new CustomEvent("renviel:cli-installed", { detail: ev.provider }));
          // the accounts read as signed out now
          if (ev.sign_in) void refreshProfiles().catch(() => {});
        }
        return;
      }
      // started from a sign-in gate, which shows the progress itself
      const quiet = quietInstalls.has(ev.provider);
      // the one always-mounted listener keeps the running set for every
      // Install button
      setInstallRunning(ev.provider, !ev.done);
      if (!ev.done) {
        const track = trackInstall(installTracks.current[ev.provider], ev, Date.now());
        installTracks.current[ev.provider] = track;
        if (quiet) return;
        const pct = installView(track, Date.now()).pct;
        const line = track.line ? (track.line.length > 90 ? `…${track.line.slice(-88)}` : track.line) : undefined;
        toast.loading(
          `${track.stage === "node" ? tt("app.install.node") : tt("app.install.running", { name })}${pct !== undefined ? ` ${percent(pct)}` : ""}`,
          // installer output is long paths — keep the toast inside the window
          { id, description: progressWords(track, Date.now(), tt) ?? line }
        );
        return;
      }
      delete installTracks.current[ev.provider];
      quietInstalls.delete(ev.provider);
      if (ev.ok) {
        if (!quiet) toast.success(tt("app.install.done", { name }), { id, description: undefined });
        api.detectTools().then(setTools).catch(() => {});
        window.dispatchEvent(new CustomEvent("renviel:cli-installed", { detail: ev.provider }));
      } else if (quiet) {
        // the gate shows the error
      } else if (ev.error === "manual") {
        toast.info(tt("app.install.manual", { name }), { id, description: undefined });
        void api.openUrl(INSTALL[ev.provider].url).catch(() => {});
      } else if (ev.error === "node-missing") {
        toast.error(tt("app.install.nodeMissing", { name }), {
          id,
          description: undefined,
          duration: 30_000,
          action: { label: tt("app.install.getNode"), onClick: () => void api.openUrl("https://nodejs.org/en/download") },
        });
      } else {
        toast.error(tt("app.install.failed", { name }), {
          id,
          description: ev.error?.startsWith(OFFLINE) ? tt("err.offline") : (ev.error ?? "").slice(-300) || undefined,
        });
      }
    });
    // components ask for an install without prop drilling
    const onReq = (e: Event) => installCli((e as CustomEvent<Provider>).detail);
    window.addEventListener("renviel:install-cli", onReq);
    return () => {
      void un.then((f) => f());
      window.removeEventListener("renviel:install-cli", onReq);
    };
  }, [installCli]);
  // CLI updates the automatic ones won't do (the person's own npm / Homebrew
  // copies, or the switch off) and copies older than Renviel was checked
  // with: one notice per version, 90 s after launch, then every 6 hours
  // (lib/cli-updates.ts cliNotices; the newest versions are cached 12 h)
  useEffect(() => {
    if (!profilesLoaded) return;
    let alive = true;
    const run = async () => {
      const rows = await api.cliUpdates(false).catch(() => null);
      if (!alive || !rows) return;
      let seen: Record<string, string> = {};
      try {
        const v: unknown = JSON.parse(localStorage.getItem(CLI_NOTICES_SEEN) ?? "{}");
        if (v && typeof v === "object" && !Array.isArray(v))
          seen = Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
      } catch {
        seen = {};
      }
      const out = cliNotices(rows, settingsRef.current?.cli_auto_update !== false, seen);
      try {
        localStorage.setItem(CLI_NOTICES_SEEN, JSON.stringify(out.seen));
      } catch {
        /* a notice may come again: nothing lost */
      }
      for (const r of out.notify) {
        const name = providerName(r.provider);
        const newer = r.available && !!r.latest;
        const title = r.new_line
          ? tt("cliup.notice.newLine", { name })
          : newer
            ? tt("cliup.notice.newer", { name, latest: r.latest ?? "" })
            : tt("cliup.notice.old", { name, installed: r.installed ?? "" });
        const description = r.new_line
          ? tt("cliup.notice.newLineDesc")
          : newer
            ? tt("cliup.notice.newerDesc", { installed: r.installed ?? "" })
            : tt("cliup.notice.oldDesc", { tested: r.below_tested ?? "" });
        const action =
          r.new_line || (r.runnable && r.available)
            ? {
                label: tt(r.new_line ? "cliup.notice.newLineGo" : "cliup.update"),
                onClick: () =>
                  void api.updateCli(r.provider, !!r.new_line).catch((e) => {
                    const why = cliUpdateRefusal(String(e));
                    toast.error(tt(why ?? "cliup.toast.failed", { name }));
                  }),
              }
            : r.command
              ? {
                  label: tt("cliup.notice.copyCommand"),
                  onClick: () =>
                    void navigator.clipboard
                      .writeText(r.command ?? "")
                      .then(() => toast.success(tt("cliup.notice.copied"), { description: r.command ?? undefined }))
                      .catch(() => {}),
                }
              : undefined;
        // 8 s, not 20: it sat over the page's own rows; Settings →
        // Models keeps the same update, and a hovered toast waits
        toast.info(title, { id: `cli-notice-${r.provider}`, description, duration: 8_000, action });
      }
    };
    const first = setTimeout(() => void run(), 90_000);
    const every = setInterval(() => void run(), 6 * 3600_000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [profilesLoaded]);
  const refreshProfiles = useCallback(async () => {
    try {
      const now = await api.listProfiles();
      // (signed in, or to one more service: its models aren't the ones it had)
      for (const p of profilesRef.current) {
        const hint = now.find((x) => x.id === p.id)?.account_hint;
        if (hint && hint !== p.account_hint) forgetModels(p.id);
      }
      setProfiles(now);
    } finally {
      // a failed read still ends the wait: the main card shows Welcome, not nothing
      setProfilesLoaded(true);
    }
  }, []);

  // a sign-in that ended in a terminal says nothing to the app: looked at again
  // when the person comes back from it
  useEffect(() => {
    const back = () => (terminalMayEnd() || profilesRef.current.some((p) => !p.account_hint)) && void refreshProfiles().catch(() => {});
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [refreshProfiles]);

  // the app was quit in the middle of a sign-in: the account made for it is empty
  const cleared = useRef(false);
  useEffect(() => {
    if (cleared.current || !profilesLoaded || !sessionsLoaded) return;
    cleared.current = true;
    const id = leftBehind(profilesRef.current, sessions);
    forgetMade();
    if (id) void api.deleteProfile(id).catch(() => {}).then(() => refreshProfiles()).catch(() => {});
  }, [profilesLoaded, sessionsLoaded, sessions, refreshProfiles]);

  const prunedDrafts = useRef(false);
  const refreshSessions = useCallback(async () => {
    const list = await api.listSessions();
    setSessions(list);
    setSessionsLoaded(true);
    // once per launch: drafts of sessions that are gone. Not while a file
    // couldn't be read: a session missing from the list is then still on disk
    if (!prunedDrafts.current) {
      prunedDrafts.current = true;
      void api
        .appNotices()
        .then((n) => {
          if (n.unread.length) return;
          pruneDrafts(list.map((x) => x.id));
          pruneProfiles(list.map((x) => x.id));
        })
        .catch(() => {});
    }
  }, []);

  // bumped by every navigation — a slow getSession for an older pick must
  // not land after a newer one
  const selectSeq = useRef(0);
  /** puts `s` on screen together with its own live buffer */
  const showSession = useCallback((s: Session | null) => {
    selectSeq.current++;
    // synchronously: an event arriving before the next render must already
    // see the new session as the active one
    activeRef.current = s;
    setActive(s);
    liveStore.set(s ? { sid: s.id, events: liveRef.current[s.id] ?? [] } : null);
    // a session put on screen (a sidebar row, ⌘K, the tray, a new session, an
    // inbox row, an imported one) replaces whatever page shows: Customize, a
    // comparison, the scheduled tasks page (a new session
    // started from Customize ran unseen behind it); one deleted under it doesn't
    if (s) closePages();
  }, [closePages]);
  /** refreshes the view with `s` only while it is still the session on
   *  screen — a reply that resolves after the user opened another session
   *  must not flip the view back */
  const showIfActive = useCallback((s: Session | null | undefined) => {
    if (s && activeRef.current?.id === s.id) {
      activeRef.current = s;
      setActive(s);
    }
  }, []);
  /** re-renders `sid`'s live buffer if that session is on screen */
  const pushLive = useCallback((sid: string) => {
    // outside React state: a streamed piece draws the chat, not the app (lib/live-store.ts)
    if (activeRef.current?.id === sid) liveStore.set({ sid, events: liveRef.current[sid] ?? [] });
  }, []);
  const resetLive = useCallback(
    (sid: string) => {
      delete liveRef.current[sid];
      pushLive(sid);
    },
    [pushLive]
  );

  const reloadActive = useCallback(
    async (id: string) => {
      const s = await api.getSession(id);
      showIfActive(s);
      await refreshSessions();
    },
    [refreshSessions, showIfActive]
  );

  useEffect(() => {
    (async () => {
      // side by side, not one after another: the window waited for
      // detect_tools (a `which` per missing CLI) before it read anything
      // at launch; the CLI paths land when they land
      api.detectTools().then(setTools).catch(() => {});
      // read beside the rest: What's new must not wait for the account check
      const built = api.buildInfo();
      const [, , st] = await Promise.all([refreshProfiles(), refreshSessions(), api.getSettings()]);
      setSettings(st);
      // the app's language now, not at the next render: What's new may read
      // its notes before that render
      setCurrentLanguage(st.language ?? "system");
      // the previous run installed this version: its What's new opens in the
      // middle of the window as soon as the window has its settings (owner,
      // 2026-12-02: the modal with pictures; 2026-12-07: at once, not after
      // a wait), with the notes the previous run kept when it had them
      dropOldLine();
      built
        .then((b) => {
          const u = justUpdated(b.version);
          if (u) requestAnimationFrame(() => openTour(b.version, true, u.notes));
        })
        .catch(() => {});
      if (ACCOUNTS_ENABLED) {
        setAccount(await api.getAccount());
      } else {
        // accounts are suspended: sign out a leftover session (drops it on
        // the server too) instead of keeping a token nobody uses
        setAccount(null);
        api
          .getAccount()
          .then((a) => a && api.accountLogout())
          .catch(() => {});
      }
      // startup update check (Settings → About toggles it): a waiting update
      // shows as the sidebar's card, and one an earlier run already saw
      // installs now, before any work starts (lib/update.ts)
      if (st.auto_update_check !== false) {
        api
          .updateCheck(st.update_channel ?? "stable")
          .then((u) => updateFound(u, true))
          .catch(() => {});
      }
      // revalidate the stored token against /me — expired/revoked sessions
      // emit account-changed(null) which drops back to the login screen
      if (ACCOUNTS_ENABLED) api.accountRefresh().catch(() => {});
    })();
  }, []);

  // account lifecycle — deep-link login completes in Rust and emits
  // account-changed; errors surface on the login screen
  useEffect(() => {
    const un1 = onAccountChanged((a) => {
      setAccount(a);
      if (a) {
        setAuthError(null);
        setLoginOpen(false);
      }
    });
    const un2 = onAccountError((msg) => setAuthError(msg));
    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, []);

  // measure the real traffic-light frames and publish them as CSS vars —
  // AppKit may re-lay them out (custom inset, fullscreen, unstable quirks),
  // so re-query on resize instead of hardcoding offsets. The frames are
  // window points and one CSS px is `zoom` points (Settings → Zoom): unscaled,
  // the chrome buttons drifted off the lights at any zoom but 100%.
  // --topbar-h (lib/chrome topbarHeight) puts every top row's centre line on
  // the lights' — the chat header used to sit 1.5px above them and a dock
  // slot's tabs 7.5px.
  useEffect(() => {
    const sync = () =>
      api
        .trafficLights()
        .then((rs) => {
          const root = document.documentElement.style;
          setOverlayLights(rs.length >= 3);
          if (rs.length < 3) {
            rememberLights(rs);
            // non-macOS: native titlebar, no overlay buttons — reserve no
            // left inset; the chrome centres in a plain top bar
            root.setProperty("--tl-right", "0px");
            root.setProperty("--tl-cy", `${(TOPBAR_PLAIN - 1) / 2}px`);
            root.setProperty("--topbar-h", `${TOPBAR_PLAIN}px`);
            root.setProperty("--dialog-clear", "16px");
            return;
          }
          const right = Math.max(...rs.map((r) => r[0] + r[2])) / zoom;
          const cy = (rs[0][1] + rs[0][3] / 2) / zoom;
          root.setProperty("--tl-right", `${right}px`);
          root.setProperty("--tl-cy", `${cy}px`);
          root.setProperty("--topbar-h", `${topbarHeight(cy)}px`);
          // the next launch's first frame (index.html) starts from these
          rememberLights(rs);
        })
        .catch(() => {});
    // the hidden window comes up with the top bar measured (lib/first-show.ts)
    waitBeforeShow(sync());
    const onResize = () => void sync();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [zoom]);

  // the main window starts hidden: show it with its first full frame (the
  // three reads in, the zoom and the lights above settled), never half drawn
  // (lib/first-show.ts; Rust shows it after 3 s whatever happens). Declared
  // after the zoom and lights effects: they add their waits first.
  useEffect(() => {
    if (settingsLoaded && profilesLoaded && sessionsLoaded) showWhenReady();
  }, [settingsLoaded, profilesLoaded, sessionsLoaded]);
  // and the next launch's first frame starts from the saved zoom, density and language
  useEffect(() => {
    if (settings) rememberBootLook(settings);
  }, [settings?.ui_scale, settings?.density, settings?.language]);

  // OS notifications — only while the window isn't focused; toggled in
  // Settings → Notifications
  const notify = useCallback(async (title: string, body: string) => {
    try {
      if (document.hasFocus()) return;
      // a session window the person is in counts as the app being in front
      if (await api.sessionWindowFocused().catch(() => false)) return;
      let granted = await isPermissionGranted();
      if (!granted) granted = (await requestPermission()) === "granted";
      // sound is played in-app (playChime) — OS sound names aren't portable
      if (granted) sendNotification({ title, body });
    } catch {}
  }, []);
  // an account passing 80% of a quota window: one notification per window and
  // reset (lib/quota-notify.ts), after a turn or any re-read of the snapshots
  useQuotaWarnings(profiles, profilesLoaded, settings, notify);

  // Settings → Data's branch folder cleanup (worktrees.rs start_cleanup): what it removed
  useEffect(() => {
    const un = listen<{ removed: string[]; bytes: number }>("worktrees-cleaned", (e) => {
      const n = e.payload.removed.length;
      if (!n) return;
      const size = sizeText({ bytes: e.payload.bytes, capped: false });
      toast.success(n === 1 ? tt("arv.clean.doneOne", { size }) : tt("arv.clean.done", { n, size }));
    });
    return () => void un.then((f) => f());
  }, []);

  // Settings → Shortcuts' window-snapshot key (window_capture.rs): the picture
  // joins the open session's message; the person is usually in the other app,
  // so a notification says where it went
  useEffect(() => {
    const un = listen<{ ok?: Captured; error?: string }>("window-captured", (e) => {
      const { ok, error } = e.payload;
      if (error) {
        toastCaptureError(error);
        void notify(tt("capture.title"), captureErrorText(error));
        return;
      }
      if (!ok) return;
      const s = activeRef.current;
      if (!s) {
        toast.info(tt("capture.noSession"));
        void notify(tt("capture.title"), tt("capture.noSession"));
        return;
      }
      addToDraft(s.id, "", [ok.path]);
      const msg = tt("capture.addedTo", { app: ok.app, title: sessionTitle(s.title) });
      toast.success(msg);
      void notify(tt("capture.title"), msg);
      // the window's text follows the picture into the same session's
      // message, while the picture is still there (or a toast says why not)
      void captureText(ok).then((p) => p && addToDraft(s.id, "", [p], ok.path));
    });
    return () => {
      void un.then((f) => f());
    };
  }, [notify]);

  // opens a session from an event handler declared before selectSession
  const openSessionRef = useRef<(id: string) => void>(() => {});

  // the goal loop (lib/goal-loop-driver.ts, built by useVerifyHost below): the
  // callbacks declared before it reach it through this ref
  const goalRef = useRef<GoalApi | null>(null);
  // bumped when a loop starts, changes or ends: the queue dispatcher looks again
  const [goalTick, setGoalTick] = useState(0);
  // `done` waiters (workflow steps): key = session id or `<sid>::second`
  const doneWaiters = useRef(new Map<string, Set<(ok: boolean) => void>>());
  const waitDone = useCallback((key: string) => {
    let resolve!: (ok: boolean) => void;
    const promise = new Promise<boolean>((r) => (resolve = r));
    let set = doneWaiters.current.get(key);
    if (!set) doneWaiters.current.set(key, (set = new Set()));
    set.add(resolve);
    return { promise, cancel: () => void set!.delete(resolve) };
  }, []);
  const fireDone = useCallback((key: string, ok: boolean) => {
    const set = doneWaiters.current.get(key);
    if (!set) return;
    doneWaiters.current.delete(key);
    set.forEach((f) => f(ok));
  }, []);

  // resolves once the agent-event listener below is registered (the resync
  // asks only after that)
  const agentListening = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    const un = onAgentEvent(({ session_id, event }) => {
      // second opinions stream beside the session, never into its live view
      if (session_id.endsWith("::second")) {
        const base = session_id.slice(0, -"::second".length);
        if (event.type === "done") {
          fireDone(session_id, event.ok);
          secondBusy.current.delete(base);
          setSeconds(({ [base]: _gone, ...rest }) => rest);
          secondLive.clear(base);
          if (activeRef.current?.id === base) reloadActive(base);
          return;
        }
        // (only one this app started: secondBusy holds it from start to `done`)
        if (
          (event.type === "text" || event.type === "tool" || event.type === "text_delta") &&
          secondBusy.current.has(base)
        ) {
          secondLive.add(base, event);
        }
        return;
      }
      // notifications fire for any session, including background ones
      const st = settingsRef.current;
      // (an automation's run says how it ended itself: lib/automation-runner.ts; a goal loop says it when it ends)
      if (
        event.type === "done" &&
        event.ok &&
        st?.notify_done &&
        !isAutomationSession(session_id) &&
        !goalRef.current?.busy(session_id)
      ) {
        const found = sessionsRef.current.find((x) => x.id === session_id);
        const title = found ? sessionTitle(found.title) : tt("app.notify.session");
        void notify(tt("app.notify.turnFinished"), title);
      }
      if (event.type === "usage_limit" && st?.notify_limit && !isAutomationSession(session_id)) {
        void notify(tt("app.notify.usageLimit"), event.message);
      }
      // audible cue — independent of window focus and OS notification perms
      if (st?.notify_sound) {
        if (event.type === "done" && event.ok && !goalRef.current?.busy(session_id)) playChime("done");
        if (event.type === "usage_limit") playChime("limit");
      }
      if (event.type === "usage_limit") setQueuePaused(session_id, "limit");
      // a supervised turn waits for the person: say so even when turn
      // notifications are off, and point at a session not on screen
      if (event.type === "approval") {
        const found = sessionsRef.current.find((x) => x.id === session_id);
        const title = found ? sessionTitle(found.title) : tt("app.notify.session");
        const q = event.kind === "question";
        // Settings → Notifications: approvals and questions each have a switch
        if (q ? st?.notify_question !== false : st?.notify_approval !== false) {
          void notify(tt(q ? "ws.question.aria" : "ws.approval.aria"), tt(q ? "ws.question.notify" : "ws.approval.notify", { title }));
          if (st?.notify_sound) playChime("limit");
        }
        // (behind Settings, Compare or another page the open session isn't on screen either)
        const away = chatHiddenRef.current || (activeRef.current?.id !== session_id && !besideShownRef.current.includes(session_id));
        // the avatar says it from its face in the rail; where the face can't
        // show, a toast does (lib/lio-notice.ts). The event goes on below
        // either way: the card itself is one of the session's live rows
        if (away && !lioRef.current(session_id, event)) {
          // one toast per session: a second card (or a resync of the same one)
          // replaces it instead of stacking a copy
          toast(tt(q ? "ws.question.toast" : "ws.approval.toast", { title }), {
            id: approvalToastId(session_id),
            action: { label: tt("ws.approval.open"), onClick: () => openSessionRef.current(session_id) },
          });
        }
      }
      if (event.type === "done") {
        markRunning(session_id, false);
        const onScreen = activeRef.current?.id === session_id;
        // the persisted transcript takes over from the live rows — on screen
        // in ONE step, once it is read (like the session window's host):
        // dropping the rows first left a frame where the reply was nowhere,
        // the page shrank and grew back and scroll-follow lost the bottom
        // the one session that changed is put in the list in its place, as
        // its summary: reading the whole list again cost every transcript once
        // more per turn (lib/session-list.ts)
        const at = liveSeq.current[session_id] ?? 0;
        if (onScreen) {
          void api
            .getSession(session_id)
            .catch(() => null)
            .then((s) => {
              // events that came in meanwhile belong to the next turn (a queued send)
              if ((liveSeq.current[session_id] ?? 0) === at) resetLive(session_id);
              showIfActive(s);
            });
        } else resetLive(session_id);
        void api
          .sessionSummary(session_id)
          .catch(() => null)
          .then((sum) => sum && setSessions((list) => patchSession(list, sum)));
        // files open in the editor follow what the turn wrote
        reloadEditorFiles(session_id);
        fireDone(session_id, event.ok);
        // (the Compare view reads its sides from the list: patched above)
        if (onScreen) refreshProfiles(); // quota snapshots may have updated mid-turn
        // a turn in the background leaves its account's quota snapshot too
        // (the meters and the 80% warning read it)
        if (activeRef.current?.id !== session_id) void refreshProfiles();
        return;
      }
      if (event.type === "info") {
        // a turn another window sent (a session window): count it as running here too, or
        // the queue would send into it; a goal loop that was driving it ends (a person took over)
        if (isForeignTurnStart(event, runningRef.current.has(session_id))) {
          markRunning(session_id, true);
          if (goalRef.current?.busy(session_id)) goalRef.current.personSends(session_id);
          // its request was written just before the marker: show it now (a write seen while a turn runs waits for the `done`)
          if (activeRef.current?.id === session_id) void reloadActive(session_id);
        }
        return;
      }
      // buffered per session, also while another session is on screen
      liveRef.current[session_id] = mergeLive(liveRef.current[session_id] ?? [], event);
      liveSeq.current[session_id] = (liveSeq.current[session_id] ?? 0) + 1;
      pushLive(session_id);
    });
    agentListening.current = un;
    return () => {
      un.then((f) => f());
    };
  }, [reloadActive, refreshSessions, notify, markRunning, setQueuePaused, resetLive, pushLive, fireDone, showIfActive]);

  // A window that (re)starts mid-turn (a reload, a webview that crashed) knows
  // nothing of it: nothing shows as running, a supervised turn's approval
  // cards are gone and the turn waits for an answer nobody can give. The
  // backend says which turns are in flight and which cards wait, in one event
  // ordered before those turns' `done` (main.rs resync_turns). Asked only once
  // the agent-event listener is in place, or a `done` in between would be lost
  // and the session would run forever here. Safe to hear twice (StrictMode).
  useEffect(() => {
    const un = onTurnsResync(({ turns }) => {
      for (const { session_id: sid, approvals } of turns) {
        markRunning(sid, true);
        if (!approvals.length) continue;
        liveRef.current[sid] = withApprovals(liveRef.current[sid] ?? [], approvals);
        pushLive(sid);
        if (chatHiddenRef.current || (activeRef.current?.id !== sid && !besideShownRef.current.includes(sid))) {
          if (lioRef.current(sid, approvals[approvals.length - 1])) continue;
          // the session list may not have loaded yet: ask for the title itself
          void api
            .getSession(sid)
            .then((s) =>
              toast(tt("ws.approval.toast", { title: s ? sessionTitle(s.title) : tt("app.notify.session") }), {
                id: approvalToastId(sid),
                action: { label: tt("ws.approval.open"), onClick: () => openSessionRef.current(sid) },
              })
            )
            .catch(() => {});
        }
      }
    });
    let alive = true;
    void Promise.all([un, agentListening.current])
      .then(() => {
        if (alive) return api.resyncTurns();
      })
      .catch(() => {});
    return () => {
      alive = false;
      un.then((f) => f());
    };
  }, [markRunning, pushLive]);

  // a sign-in ended: the window over it says how (SignInDialog), the lists follow
  useEffect(() => {
    const unStatus = onLoginStatus(({ id, ok }) => {
      if (ok) forgetModels(id);
      void refreshProfiles();
    });
    const unMerged = onProfileMerged(() => {
      toast.info(tt("app.login.alreadyConnected"));
    });
    return () => {
      unStatus.then((f) => f());
      unMerged.then((f) => f());
    };
  }, [refreshProfiles]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isMod(e) || inTerminal(e)) return;
      // a key something closer to it already handled (the composer's stash,
      // the model picker's ⌘D star, the code editor's own keys, a recorder in
      // Settings) is theirs: one press never does two things
      if (e.defaultPrevented) return;
      // (a sign-in, the tour or a question covers what they would open)
      if (highLayerOpen()) return;
      // the app's own shortcuts (lib/keybindings.ts: the defaults, or what the
      // person recorded in Settings → Shortcuts; never AltGr)
      const run: Record<BindingId, (() => void) | null> = {
        // ⌘D / Ctrl+D : two sessions side by side, or back to one (in the
        // editor ⌘D is CodeMirror's: it is left there)
        split: viewRef.current !== "editor" && !diffsRef.current ? () => toggleSplitRef.current() : null,
        palette: () => setPaletteOpen((o) => !o),
        // ⌘, / Ctrl+, : Settings (the profile menu names it)
        settings: () => setShowSettings(true),
        // agent ⇄ editor
        // (over a page: the page goes, and the editor or a dock that was
        // open under it comes back into view rather than closing unseen)
        editor: activeRef.current ? () => setView(leavePage() || diffsRef.current || viewRef.current !== "editor" ? "editor" : "agent") : null,
        bottomDock: activeRef.current
          ? () => {
              if (leavePage() && panelsIn(layoutRef.current, "bottom", hideRef.current).length) return;
              toggleDockSlot("bottom");
            }
          : null,
        rightDock: activeRef.current
          ? () => {
              const l = layoutRef.current;
              const shown = rightChooserRef.current || panelsIn(l, "right", hideRef.current).length > 0 || panelsIn(l, "right2", hideRef.current).length > 0;
              if (leavePage() && shown) return;
              toggleDockSlot("right");
            }
          : null,
        // ⌥⌘A / Ctrl+Alt+A: the next session that needs you
        nextAttention: () => nextAttentionRef.current(),
      };
      const id = bindingFor(settingsRef.current?.keybindings, e);
      const act = id ? run[id] : null;
      if (act) {
        e.preventDefault();
        act();
      } else if (e.altKey && !e.shiftKey && activeRef.current && !e.getModifierState?.("AltGraph") && !navStep(e, IS_MAC)) {
        // ⌥⌘1…9 / Ctrl+Alt+1…9 (AltGr — Ctrl+Alt on Windows — types
        // characters like "{" on many layouts, so it never counts; a ⌥⌘digit
        // that types "[" or "]", Turkish Q ⌥8 / ⌥9, is back / forward)
        const a = actionForKey(settingsRef.current?.quick_actions ?? [], e);
        if (a) {
          e.preventDefault();
          runAction(a);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setView, toggleDockSlot, runAction, leavePage]);

  // an update published while Renviel stays open shows up too (owner,
  // 2026-12-01: a release an hour after launch waited 6 hours for the card):
  // a quiet check every 30 minutes, and one when the window comes back after
  // 15 minutes or more. Never installs by itself mid-session: the card waits
  // for a click, or for the next launch.
  const upd = useUpdate();
  const autoCheck = settings?.auto_update_check !== false;
  const channel = settings?.update_channel ?? "stable";
  useEffect(() => {
    if (!settings || !autoCheck) return;
    let last = Date.now();
    const check = () => {
      last = Date.now();
      api
        .updateCheck(channel)
        .then((u) => updateFound(u, false))
        .catch(() => {});
    };
    const id = window.setInterval(check, UPDATE_EVERY_MS);
    const back = () => {
      if (document.visibilityState === "visible" && Date.now() - last >= UPDATE_ON_RETURN_MS) check();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [!!settings, autoCheck, channel]);

  // live buffer and pending switch are per session, so re-selecting the open
  // session (sidebar row, tray "running now", palette) or coming back to a
  // running one keeps its stream and its owed handoff
  const selectSession = useCallback(
    async (id: string) => {
      const seq = ++selectSeq.current;
      const s = await api.getSession(id);
      if (seq !== selectSeq.current) return; // a newer pick won meanwhile
      showSession(s);
    },
    [showSession]
  );
  // the open sessions as tabs in the top bar (owner, 2026-11-30; lib/tabs.ts):
  // a session put on screen gets a tab next to the one in front
  const [tabs, setTabs] = useState<string[]>(loadTabs);
  const frontRef = useRef<string | null>(null);
  useEffect(() => {
    const id = active?.id ?? null;
    if (id) setTabs((cur) => openTab(cur, id, frontRef.current));
    if (id) frontRef.current = id;
  }, [active?.id]);
  useEffect(() => saveTabs(tabs), [tabs]);
  // a deleted session's tab goes (once the list has loaded)
  useEffect(() => {
    if (sessions.length) setTabs((cur) => keepLiving(cur, new Set(sessions.map((x) => x.id))));
  }, [sessions]);
  const closeTabAt = useCallback(
    (id: string) => {
      const r = closeTab(tabs, id, activeRef.current?.id ?? null);
      setTabs(r.tabs);
      if (activeRef.current?.id !== id) return;
      frontRef.current = r.front;
      if (r.front) void selectSession(r.front);
      else showSession(null);
    },
    [tabs, selectSession, showSession]
  );
  // ⌃Tab / ⌃⇧Tab: the next (previous) tab
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⌃Tab on both systems, like a browser's tabs (not ⌘: ⌘Tab is the app switcher)
      if (e.key !== "Tab" || !e.ctrlKey) return;
      if (e.metaKey || e.altKey || e.defaultPrevented) return;
      const next = stepTab(tabsRef.current, activeRef.current?.id ?? null, e.shiftKey ? -1 : 1);
      if (!next) return;
      e.preventDefault();
      void selectSession(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectSession]);
  // the strip's slots the chat and the editor put their header in
  const [stripTools, setStripTools] = useState<HTMLElement | null>(null);
  const [tabMenu, setTabMenu] = useState<HTMLElement | null>(null);
  const stripSlots = useMemo(() => ({ tools: stripTools, tabMenu }), [stripTools, tabMenu]);
  // the page over the chat (Settings, Customize…) closes when the session
  // arrives (showSession), not before: closing first left an empty start view
  // in the back / forward history between the two (2026-11-27)
  openSessionRef.current = (id) => {
    void selectSession(id).catch(() => {});
  };
  // the menu-bar popover's "running now" rows and the notch island's rows open
  // that session here. Through openSessionRef, like a notification's Open: with
  // only selectSession the session became the active one behind Customize or a
  // comparison, which stayed on screen, so a click on the island seemed to do
  // nothing (2026-10-25)
  useEffect(() => {
    const un = onOpenSessionRequest((id) => openSessionRef.current(id));
    return () => {
      void un.then((f) => f());
    };
  }, []);
  // the island's Usage button (show_main_window's `page`): Settings → Usage
  const openUsageRef = useRef<() => void>(() => {});
  openUsageRef.current = openUsage;
  useEffect(() => {
    const un = onOpenPageRequest((page) => {
      if (page === "usage") openUsageRef.current();
      // the macOS menu bar's Settings… (native_menus.rs)
      if (page === "settings") setShowSettings(true);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // saves that fail, files that couldn't be read, no git (lib/app-notices.ts)
  useAppNotices(!!settings);
  // a file Renviel couldn't read (a power cut mid-save) was set aside and
  // replaced by defaults: say so once, with where it went. At launch, and
  // when a session's transcript is set aside while running ("moved-aside")
  useEffect(() => {
    const tell = () =>
      void api
        .movedAside()
        .then((paths) => {
          for (const p of paths) {
            const session = /[\\/]sessions[\\/][^\\/]+$/.test(p);
            toast.warning(tt(session ? "app.movedAsideSession" : "app.movedAside", { name: baseName(p.replace(/\.corrupt-\d+$/, "")) }), { description: p, duration: 30_000 });
          }
        })
        .catch(() => {});
    tell();
    const un = listen("moved-aside", tell);
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // a new worktree session: its setup actions run (set further down, where
  // the settings and the terminal dock are known)
  const worktreeReadyRef = useRef<(s: Session) => void>(() => {});
  // ⌘⌥Enter in the composer: the New session dialog with that session's
  // folder (a branch session's own checkout) and account
  // the start view (StartView.tsx, owner 2026-11-27): New session shows it
  // instead of a dialog; a door with something to fill in (a renviel://new
  // link, ⌘⌥Enter in a chat, a folder's New session) hands it a prefill
  const [startPrefill, setStartPrefill] = useState<StartPrefill | null>(null);
  const startNonce = useRef(0);
  const openStartRef = useRef<(prefill?: Omit<StartPrefill, "nonce">) => void>(() => {});
  /** New session: the start view, with what a door fills in */
  openStartRef.current = (prefill) => {
    closePages();
    showSession(null);
    if (prefill) setStartPrefill({ ...prefill, nonce: ++startNonce.current });
  };

  // a new worktree runs its setup actions (install, copy .env…) — in one
  // shell, one after the other
  worktreeReadyRef.current = (s: Session) => {
    const cmd = worktreeSetup(settingsRef.current?.quick_actions ?? []);
    if (cmd) runAction({ name: "setup", command: cmd }, s);
  };
  const createSession = useCallback(
    async (
      profileId: string,
      workdir: string,
      // `name` = the branch stem (else renviel/<MMDD-HHMM>), `title` and `draft`
      // = a session that starts from an issue; `choice` = the dialog's base and
      // branch name (lib/worktree-options.ts)
      // `send` = a first message the person typed in the start view (with its
      // `attachments`), sent once the session exists; `background` = without opening it (a
      // toast offers Open), like a send to a session in the background
      // `setup: false` = the branch folder's setup actions don't run by themselves
      // (a fork's pull request: the caller offers them)
      // `model` / `effort` / `fast` = what the start view's picker chose (null /
      // undefined = the account's default), set before the first message goes
      // `readOnly` = the session only reads, where its account has such a mode,
      // until the person picks another in it (a question about somebody else's
      // pull request: its text stays in the transcript, so every turn counts)
      opts?: { readOnly?: boolean; worktree?: boolean; name?: string; title?: string; draft?: string; choice?: WorktreeOptions; send?: string; attachments?: string[]; background?: boolean; setup?: boolean; model?: string | null; effort?: string | null; fast?: boolean }
    ): Promise<Session | null> => {
      try {
        // a worktree gets its own branch: renviel/<MMDD-HHMM>. A repository
        // with hooks or command config of its own is allowed once, in a
        // dialog (withGitConsent); no = nothing was made
        let s: Session;
        if (opts?.worktree) {
          const branch = opts.name ?? worktreeStamp();
          const made = await withGitConsent(
            (fp) => api.createWorktreeSession(profileId, workdir, branch, null, { ...PERSON, ...opts.choice }, fp),
            confirmDialog,
          );
          if (!made) return null;
          s = sessionOf(made);
          showIncluded(made.included);
        } else {
          s = await api.createSession(profileId, workdir);
        }
        if (opts?.readOnly) {
          const provider = profilesRef.current.find((p) => p.id === profileId)?.provider;
          // never a session that may write where reading only was promised
          if (provider && readOnlyPermOf(provider)) {
            s = await api.setSessionReadOnly(s.id, true).catch(async (e) => {
              await api.deleteSession(s.id).catch(() => {});
              throw e;
            });
          }
        }
        if (opts?.title) s = await api.renameSession(s.id, opts.title).catch(() => s);
        // the start view's model, effort and Fast (a refusal keeps the default)
        if (opts?.model) s = await api.setSessionModel(s.id, opts.model).catch(() => s);
        if (opts?.effort) s = await api.setSessionEffort(s.id, opts.effort).catch(() => s);
        if (opts?.fast) s = await api.setSessionFast(s.id, true).catch(() => s);
        // the chat loads it when the session opens; nothing is sent
        if (opts?.draft) saveDraft(s.id, opts.draft, []);
        await refreshSessions();
        const first = opts?.send?.trim();
        // a refused first message becomes the new session's draft (the dialog
        // has closed): live in its composer when on screen, else saved
        const sendIt = (sid: string, text: string) =>
          sendFirst(sid, text, (id, t, files) => sendToRef.current?.(id, t, files), (id, t, files) => void addToDraft(id, t, files), opts?.attachments);
        if (first && opts?.background) {
          // started in the background: the session stays off screen, the
          // queue and the attention layer follow it like any other
          const made = s;
          if (made.worktree && opts?.setup !== false) worktreeReadyRef.current(made);
          const title = first.length > 48 ? `${first.slice(0, 47)}…` : first;
          const open = { label: tt("composer.bgOpen"), onClick: () => openSessionRef.current(made.id) };
          // "started" only once it went out; a refusal has its own toast
          void sendIt(made.id, first).then((r) =>
            r === "sent"
              ? toast.success(tt("composer.bgStarted", { title }), { action: open })
              : toast.message(tt("composer.bgDraft", { title }), { action: open })
          );
          return made;
        }
        showSession(s);
        if (s.worktree && opts?.setup !== false) worktreeReadyRef.current(s);
        if (first) void sendIt(s.id, first);
        return s;
      } catch (e) {
        toast.error(tt("app.err.createSession", { error: worktreeErrorText(e) }));
        return null;
      }
    },
    [refreshSessions, showSession]
  );

  /** sends `text` in session `sid` — the composer, retries and the queue
   *  dispatcher (also for background sessions) all go through here, so a
   *  requested switch or an owed handoff always rides along. Resolves to
   *  whether the message went out. */
  const sendTo = useCallback(
    async (sid: string, text: string, attachments: string[] = [], truncateIdx?: number, permOverride?: PermOverride): Promise<boolean> => {
      if (runningRef.current.has(sid)) return false;
      // any send resumes a held queue
      setQueuePaused(sid, null);
      markRunning(sid, true);
      resetLive(sid);
      let sent = false;
      try {
        let sess: Session | null = null;
        // edit/retry flows: drop the message and everything after it, then
        // resend — the CLI session is reset server-side by truncate_session,
        // which also records a switch it cut again (owed, fresh note)
        if (truncateIdx != null) {
          sess = await api.truncateSession(sid, truncateIdx);
          showIfActive(sess);
        }
        sess ??= await api.getSession(sid);
        const pending = pendingSwitchesRef.current[sid];
        let handoff: string | undefined;
        if (pending) {
          let { docPath, prompt } = pending;
          // the note was written when the target was picked; an edit/retry
          // (just now), an undo or a second opinion changed the transcript
          // since — write it again from what the new agent takes over, or
          // it would repeat the resent request, carry dropped turns (and
          // their errors) or list reverted files
          if (!sess || pending.stamp !== transcriptStamp(sess)) {
            const fresh = await api.previewHandoff(sid, pending.profileId);
            docPath = fresh.doc_path;
            prompt = fresh.prompt;
          }
          sess = await api.switchProvider(sid, pending.profileId, docPath);
          showIfActive(sess);
          // switched — if the send below fails, the divider it left at the
          // end of the transcript keeps the note owed (owedHandoff)
          setPendingFor(sid, null);
          // this note replaces any one an earlier failed switch still owed
          handoff = prompt;
        } else if (sess) {
          handoff = owedHandoff(sess)?.prompt;
        }
        if (handoff) {
          // silent handoff — the CLI gets the handoff note + the user's
          // message; the chat log only shows what the user typed
          await api.sendMessage(sid, `${handoff}\n\n${text}`, text, attachments, permOverride);
        } else {
          await api.sendMessage(sid, text, undefined, attachments, permOverride);
        }
        sent = true;
        // the user message is persisted by send_message — pull it in now so
        // it renders immediately instead of waiting for the turn to finish
        await reloadActive(sid);
      } catch (e) {
        // (a turn that did start still ends with its `done`). "Already
        // running" means one is: the mark stays and its `done` clears it, as
        // the session window's host does
        const busy = isBusyRefusal(e);
        if (!sent && !busy) markRunning(sid, false);
        // edit / retry / "Allow for this turn" / auto-continue: truncate_session cut the
        // request (and everything after it) before send_message could refuse
        // (a CLI or key missing, billing off…) — it goes back into the message
        // box, so the refusal loses nothing (lib/send-restore.ts)
        const restored = restoreRefused(sid, { sent, truncateIdx, text, attachments });
        // the account's CLI is being updated (Settings → Models → CLI updates)
        const updating = updatingProvider(String(e));
        const more = restored ? { description: tt("chat.send.restored") } : undefined;
        // a queued message bounced off a running turn just waits for it: no toast
        if (!busy || restored) {
          if (updating) toast.error(tt("cliup.err.busy", { name: providerName(updating as Provider) }), more);
          else toastError(e, more);
        }
      }
      return sent;
    },
    [markRunning, resetLive, setQueuePaused, setPendingFor, showIfActive, reloadActive]
  );
  // (createSession is declared before it: a new session's first message goes through the latest)
  const sendToRef = useRef(sendTo);
  sendToRef.current = sendTo;
  const send = useCallback(
    // `sid` = the session the chat was drawing when it sent: a "Compact and
    // send" that finishes after another session came up still sends to its
    // own
    async (text: string, attachments: string[] = [], truncateIdx?: number, permOverride?: PermOverride, sid?: string) => {
      const id = sid ?? activeRef.current?.id;
      if (!id) return false;
      // a goal loop that is on starts with this request (or, running, ends: a
      // person took over). Not with /compact: that is housekeeping, and the
      // request it makes room for follows from the queue; nor with "Suggest
      // notes" (lib/suggest-notes.ts), which must not start the loop
      const request = goalSeesSend(text);
      if (request) goalRef.current?.personSends(id);
      const ok = await sendTo(id, text, attachments, truncateIdx, permOverride);
      if (!ok && request) goalRef.current?.sendFailed(id);
      // the composer puts a refused plain message back (Chat sendNow)
      return ok;
    },
    [sendTo]
  );

  // picking a target switches now (only while the session is idle, so a
  // finished turn is in the note): header, account menu and model list
  // follow at once, and the note waits in the divider for the next message
  // (owedHandoff — the backend keeps it current on edit/retry and undo).
  // Picking again before sending replaces that switch; picking the account
  // it came from undoes it. Throws when it couldn't (workflows report it).
  const switchSession = useCallback(
    async (sid: string, profileId: string) => {
      const prev = await api.previewHandoff(sid, profileId);
      // a message sent while the note was being written makes it stale
      if (runningRef.current.has(sid)) throw new Error(tt("app.switch.busy"));
      showIfActive(await api.switchProvider(sid, profileId, prev.doc_path));
      setPendingFor(sid, null);
      // the sidebar row shows the session's account
      refreshSessions().catch(() => {});
    },
    [refreshSessions, setPendingFor, showIfActive]
  );
  const requestSwitch = useCallback(
    async (profileId: string): Promise<boolean> => {
      const a = activeRef.current;
      if (!a) return false;
      // the note is built from the store, which gets a turn's reply, files
      // and commands only once it has finished — a mid-turn switch would
      // hand over without them (the account menu is disabled then too)
      if (runningRef.current.has(a.id)) {
        toast.info(tt("app.switch.busy"));
        return false;
      }
      if (a.profile_id === profileId) return true;
      // right after a usage limit, another account of the SAME provider is
      // getting around that limit — most providers' terms forbid it and it
      // can get the accounts suspended. The user decides, knowingly.
      const limited = sameProviderAfterLimit(a, profilesRef.current, profileId);
      const ask = limited && limitQuestion(limited, tt);
      if (ask && !(await confirmDialog(ask.text, ask.title, { yes: "switch" }))) return false;
      try {
        await switchSession(a.id, profileId);
        return true;
      } catch (e) {
        if (runningRef.current.has(a.id)) toast.info(tt("app.switch.busy"));
        else toast.error(tt("app.err.handoff", { error: String(e) }));
        return false;
      }
    },
    [switchSession]
  );

  // quota-exhaustion path: user accepted the switch prompt — hand off to the
  // chosen profile and silently resend the last user message
  const switchAndResend = useCallback(
    async (profileId: string) => {
      const a = activeRef.current;
      if (!a || runningRef.current.has(a.id)) return;
      const sid = a.id;
      // the turn's request, not a line steered into it
      const lastUserIdx = lastRequestIndex(a.messages);
      if (lastUserIdx < 0) {
        // nothing to resend — fall back to the normal pending-switch flow
        requestSwitch(profileId);
        return;
      }
      const lastUser = a.messages[lastUserIdx];
      const label = profilesRef.current.find((p) => p.id === profileId)?.label ?? profileId;
      let switched = false;
      let sent = false;
      // busy from the first click on — a double click must not switch twice
      markRunning(sid, true);
      try {
        // the note is written while the dead turn (and its limit error) is
        // still in the transcript
        // resend: the last request goes out again below, so the note
        // leaves it out
        const prev = await api.previewHandoff(sid, profileId, true);
        // one step on the backend: drop the dead turn, then switch — the
        // divider lands right before the resent message instead of being
        // truncated away with the dead turn
        showIfActive(await api.switchProvider(sid, profileId, prev.doc_path, lastUserIdx));
        switched = true;
        setPendingFor(sid, null);
        resetLive(sid);
        await api.sendMessage(
          sid,
          `${prev.prompt}\n\n${lastUser.text}`,
          lastUser.text,
          lastUser.attachments
        );
        sent = true;
        // past the limit — messages queued before it follow this turn
        setQueuePaused(sid, null);
        await reloadActive(sid);
      } catch (e) {
        if (sent) {
          toastError(e);
          return;
        }
        markRunning(sid, false);
        if (switched) {
          // the dead turn is gone and the request with it, and the note the
          // divider keeps owed (owedHandoff) leaves the request out — it was
          // about to be resent. Back to the head of the queue, held (the
          // resend failed), so "Send now" resends it with that note once
          // the problem is fixed.
          setQueuePaused(sid, "failed");
          setQueues((q) => ({
            ...q,
            [sid]: [queuedMsg(lastUser.text, lastUser.attachments ?? []), ...(q[sid] ?? [])],
          }));
        }
        reloadActive(sid).catch(() => {});
        toast.error(tt("app.err.resend", { error: String(e) }), {
          description: switched ? tt("app.err.resendHint", { label }) : undefined,
        });
      }
    },
    [markRunning, requestSwitch, reloadActive, resetLive, setPendingFor, setQueuePaused, showIfActive]
  );

  // ---- send queue: when a session goes idle, send its next queued message
  const enqueue = useCallback((sid: string, text: string, attachments: string[]) => {
    setQueues((q) => ({ ...q, [sid]: [...(q[sid] ?? []), queuedMsg(text, attachments)] }));
  }, []);
  const dequeue = useCallback((sid: string, id: string) => {
    setQueues((q) => ({ ...q, [sid]: (q[sid] ?? []).filter((m) => m.id !== id) }));
  }, []);
  // a queue card's edit / move (lib/queue.ts), applied to one session's list
  const changeQueue = useCallback((sid: string, op: (items: QueuedMsg[]) => QueuedMsg[]) => {
    setQueues((q) => inQueue(q, sid, op));
  }, []);


  // ---- second opinion: read-only answer from another account. `question`
  // = what to review (a workflow's review step), else the latest request.
  // Throws when it couldn't start.
  const startSecond = useCallback(async (sid: string, profileId: string, question?: string, native?: boolean, minor?: boolean) => {
    const target = profilesRef.current.find((p) => p.id === profileId);
    if (!target) throw new Error("profile not found");
    // one review at a time per session (the backend refuses a second one)
    if (secondBusy.current.has(sid)) throw new Error(tt("chat.second.busy"));
    secondBusy.current.add(sid);
    try {
      secondLive.clear(sid);
      setSeconds((cur) => ({ ...cur, [sid]: { provider: target.provider, label: uniqueAccountName(target, profilesRef.current) } }));
      await api.secondOpinion(sid, profileId, question, native, minor);
    } catch (e) {
      secondBusy.current.delete(sid);
      setSeconds(({ [sid]: _gone, ...rest }) => rest);
      secondLive.clear(sid);
      throw e;
    }
  }, []);
  const secondOpinion = useCallback(
    async (profileId: string) => {
      const a = activeRef.current;
      if (!a) return;
      if (secondBusy.current.has(a.id)) {
        toast.info(tt("chat.second.busy"));
        return;
      }
      try {
        await startSecond(a.id, profileId);
      } catch (e) {
        // an untrusted folder: said with a "Trust this folder" toast instead
        if (!toastFolderTrust(a.id, e, showIfActive)) toast.error(tt("chat.second.failed", { error: String(e) }));
      }
    },
    [showIfActive, startSecond]
  );

  // ---- review the changes: a second opinion with a review question, its
  // findings read back onto the diff (lib/use-diff-review.ts)
  const diffReview = useDiffReview({
    profiles,
    seconds,
    startSecond,
    waitDone,
    getSession: api.getSession,
    sessionDiff: api.sessionDiff,
    stopSecond: (sid) => void api.stopTurn(`${sid}::second`).catch(() => {}),
    show: (sid) => {
      if (activeRef.current?.id !== sid) openSessionRef.current(sid);
      setLayout((l) => showPanel(l, "changes"));
    },
    onStartError: (sid, e) => {
      if (!toastFolderTrust(sid, e, showIfActive)) toast.error(tt("dr.failed", { error: e instanceof Error ? e.message : String(e) }));
    },
  });

  // ---- workflows: steps run through the same paths as a person's
  const workflows = useWorkflowRunner({
    getSession: async (sid) => {
      const s = await api.getSession(sid);
      if (!s) throw new Error("session not found");
      return s;
    },
    profiles: () => profilesRef.current,
    switchTo: switchSession,
    sendTo: (sid, text) => sendTo(sid, text),
    // a review refused for an untrusted folder pauses the run with the plain
    // sentence, and the toast offers to trust it (Retry in Tasks goes on)
    review: (sid, profileId, question) =>
      startSecond(sid, profileId, question).catch((e) => Promise.reject(toastFolderTrust(sid, e, showIfActive) ?? e)),
    waitDone,
    stopTurn: (key) => void api.stopTurn(key).catch(() => {}),
    t: tt,
    // token budgets (lib/budgets.ts): the workflow's own per run, the daily one for unattended work
    budget: {
      cap: workflowCap,
      paused: () => pausedToday(),
      daily: () => readBudgetPrefs().dailyCap != null,
      record: (e) => recordUsage(e),
      runningTokens: (sid) =>
        api.runningTurns().then((l) => {
          const r = l.find((x) => x.session_id === sid);
          return r ? r.tokens_in + r.tokens_out : null;
        }),
      setLive,
      clearLive,
    },
    onBudgetStop: (run) => {
      toast.warning(tt("bud.wf.stoppedToast", { name: run.workflow.name }), {
        action: { label: tt("ws.panel.tasks"), onClick: () => setLayout((l) => showPanel(l, "tasks")) },
      });
      if (settingsRef.current?.notify_done) void notify(tt("bud.wf.stoppedToast", { name: run.workflow.name }), run.task.slice(0, 120));
    },
    onFinished: (run) => {
      toast.success(tt("ws.wf.finished", { name: run.workflow.name }));
      if (settingsRef.current?.notify_done) void notify(tt("ws.wf.finished", { name: run.workflow.name }), run.task.slice(0, 120));
    },
    onPaused: (run, error) => {
      toast.error(tt("ws.wf.paused", { name: run.workflow.name }), {
        description: error.slice(0, 240) || undefined,
        action: { label: tt("ws.panel.tasks"), onClick: () => setLayout((l) => showPanel(l, "tasks")) },
      });
      if (settingsRef.current?.notify_limit) void notify(tt("ws.wf.paused", { name: run.workflow.name }), error.slice(0, 120));
    },
  });
  // (the auto-continue scheduler reads the latest runner)
  const workflowsRef = useRef(workflows);
  workflowsRef.current = workflows;
  /** whether `wf` may run on the open session: the same account rules the
   *  Tasks panel's Run button and the editor show (workflowProblem), so the
   *  palette and the task dialog can't start what those refuse. Says why. */
  const workflowAllowed = useCallback((wf: Workflow): boolean => {
    const a = activeRef.current;
    if (!a) return false;
    const profiles = profilesRef.current;
    const problem = workflowProblem(wf, profiles.find((p) => p.id === a.profile_id) ?? null, profiles);
    if (problem) toast.error(tt(problem));
    return !problem;
  }, []);
  const runWorkflow = useCallback(
    (wf: Workflow, task: string) => {
      const a = activeRef.current;
      if (!a) return;
      if (!workflowAllowed(wf)) return;
      if (!workflows.start(a.id, wf, task)) {
        toast.info(tt("ws.wf.busy"));
        return;
      }
      setLayout((l) => showPanel(l, "tasks"));
    },
    [workflowAllowed, workflows, setLayout]
  );
  /** Run on a workflow: asks for the task first when its steps use {{task}} */
  const requestWorkflow = useCallback(
    (wf: Workflow) => {
      if (activeRef.current && !workflowAllowed(wf)) return;
      if (wf.steps.some((st) => st.prompt.includes("{{task}}"))) setWfRunAsk(wf);
      else runWorkflow(wf, "");
    },
    [runWorkflow, workflowAllowed]
  );
  const saveWorkflow = useCallback(
    (wf: Workflow) => {
      const cur = settingsRef.current;
      if (!cur) return;
      const list = cur.workflows ?? [];
      const next = list.some((x) => x.id === wf.id) ? list.map((x) => (x.id === wf.id ? wf : x)) : [...list, wf];
      saveSettings({ ...cur, workflows: next }).catch((e) => toastError(e));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const deleteWorkflow = useCallback(
    (id: string) => {
      const cur = settingsRef.current;
      if (!cur) return;
      saveSettings({ ...cur, workflows: (cur.workflows ?? []).filter((x) => x.id !== id) }).catch((e) => toastError(e));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  // ---- send queue dispatch: when a session goes idle, send its next queued message
  const dispatching = useRef(new Set<string>());
  useEffect(() => {
    for (const [sid, items] of Object.entries(queues)) {
      // (a card open for editing holds the queue: its old text must not go out under the editor)
      if (!queueReady(items) || runningRef.current.has(sid) || dispatching.current.has(sid) || pausedQueues.has(sid))
        continue;
      // a running workflow sends its own steps — the queue waits for it (so does a goal loop)
      if (workflows.busy(sid) || goalRef.current?.busy(sid)) continue;
      const next = items[0];
      dispatching.current.add(sid);
      // taken out BY ID: the list may have been reordered since this render's
      // snapshot, and the head at the time the update lands isn't necessarily it
      changeQueue(sid, (list) => removeQueued(list, next.id));
      // the same path as a typed message, on screen or not — a requested
      // switch or an owed handoff must ride along with a queued message too
      // the person's queued request: an armed goal loop starts with it, its
      // `done` registered before the send
      goalRef.current?.personSends(sid);
      void sendTo(sid, next.text, next.attachments)
        .then((sent) => {
          if (sent) return;
          goalRef.current?.sendFailed(sid);
          // bounced off a turn that is running after all: back to the
          // head, sent once that turn's `done` lands
          if (runningRef.current.has(sid)) return changeQueue(sid, (list) => putBack(list, next));
          // a failed send (e.g. the CLI is missing) must not eat the message:
          // back to the head, held until "Send now" — sending it again on its
          // own would only fail the same way
          setQueuePaused(sid, "failed");
          // (a deleted session's queue is gone — nothing to put it back into)
          changeQueue(sid, (list) => putBack(list, next));
        })
        .finally(() => dispatching.current.delete(sid));
    }
  }, [queues, runningIds, pausedQueues, sendTo, setQueuePaused, changeQueue, workflows, goalTick]);

  // ---- "Continue automatically at HH:MM" (the usage-limit card, Session.resume_at)
  // Arming is kept with the session; this scheduler sends the last request
  // again once its time has come. One tick every ~20 s and whenever the window
  // comes back; only a DUE session is read fresh (its list entry can be old).
  const setResumeAt = useCallback(
    async (at: number | null) => {
      const a = activeRef.current;
      if (!a) return;
      try {
        showIfActive(await api.setSessionResumeAt(a.id, at));
        await refreshSessions();
      } catch (e) {
        toast.error(tt("chat.resume.failed", { error: String(e) }));
      }
    },
    [refreshSessions, showIfActive]
  );
  const resumeBusy = useRef(new Set<string>());
  const resumeTick = useCallback(async () => {
    // before the accounts are known an armed session would look orphaned;
    // during an app update's install nothing new starts (Windows' installer
    // quits the app inside it)
    if (!profilesLoadedRef.current || updateBusy()) return;
    const now = Date.now();
    const due = sessionsRef.current.filter((s) => s.resume_at != null && s.resume_at <= now && !resumeBusy.current.has(s.id));
    // taken before the first await: `focus` and `visibilitychange` fire
    // together, and a second tick must not find them free
    for (const s0 of due) resumeBusy.current.add(s0.id);
    // sessions an automation or the issue queue made: never sent again on a timer
    const runSids = due.length ? runSessionIds(await api.automationRuns().catch(() => [])) : new Set<string>();
    for (const s0 of due) {
      try {
        const s = await api.getSession(s0.id);
        if (!s) continue;
        const { fire, drop } = dueResumes([s], Date.now(), {
          running: (id) => runningRef.current.has(id),
          busy: (id) => workflowsRef.current.busy(id),
          profiles: profilesRef.current,
          unattended: (id) => isAutomationSession(id) || runSids.has(id),
        });
        if (drop.length) {
          // moved on, too late, or an account a person must drive: forgotten
          await api.setSessionResumeAt(s.id, null).catch(() => {});
          await refreshSessions();
        }
        for (const f of fire) {
          const req = lastUserRequest(f.messages);
          if (!req) continue;
          // forgotten BEFORE it is sent: a send that fails must not come back every 20 s
          await api.setSessionResumeAt(f.id, null);
          toast(tt("chat.resume.fired", { title: f.title }));
          if (settingsRef.current?.notify_done) void notify(tt("chat.resume.fired", { title: f.title }), f.title);
          // Codex's persistent mode needs the person near the Stop button
          if (f.effort === PERSISTENT) await api.setSessionEffort(f.id, null);
          // the same road as "retry" on that message: the dead turn is cut off and the request goes again
          await sendTo(f.id, req.text, req.attachments, req.index);
          await refreshSessions();
        }
      } catch (e) {
        console.warn("auto-continue:", e);
      } finally {
        resumeBusy.current.delete(s0.id);
      }
    }
  }, [notify, refreshSessions, sendTo]);
  const resumeTickRef = useRef(resumeTick);
  resumeTickRef.current = resumeTick;
  useEffect(() => {
    const run = () => void resumeTickRef.current();
    const id = setInterval(run, 20_000);
    const wake = () => {
      if (document.visibilityState === "visible") run();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);
  // a launch: what was armed before it may be due (or too late) already
  useEffect(() => {
    if (sessionsLoaded && profilesLoaded) void resumeTickRef.current();
  }, [sessionsLoaded, profilesLoaded]);

  // ---- archive: put a session away, or bring it back (lib/archive.ts)
  const archiveSession = useCallback(async (id: string, archived: boolean, note?: string) => {
    try {
      const s = await api.setSessionArchived(id, archived);
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, archived_at: s.archived_at } : x)));
      setActive((a) => (a && a.id === s.id ? { ...a, archived_at: s.archived_at } : a));
      if (archived)
        toast(note ?? tt("sidebar.archivedToast", { title: sessionTitle(s.title) }), {
          action: { label: tt("sidebar.unarchive"), onClick: () => void archiveSession(id, false) },
        });
    } catch (e) {
      toastError(e);
    }
  }, []);
  // a branch session whose pull request was merged or closed goes to the
  // archive (Settings → Data, off by default): looked at every 10 minutes and
  // when the window comes back, one session at a time
  const archiveCheck = useRef({ at: 0, busy: false });
  const autoArchiveTick = useCallback(async () => {
    const c = archiveCheck.current;
    if (!settingsRef.current?.auto_archive || c.busy || Date.now() - c.at < ARCHIVE_EVERY_MS) return;
    c.busy = true;
    c.at = Date.now();
    try {
      for (const s of archiveCandidates(sessionsRef.current, runningIdsRef.current)) {
        const over = closedPr(await api.gitPrPanel(s.id).catch(() => null));
        if (!over || runningIdsRef.current.has(s.id)) continue;
        const state = tt(over === "merged" ? "sidebar.prMerged" : "sidebar.prClosed");
        await archiveSession(s.id, true, tt("sidebar.archivedAuto", { title: sessionTitle(s.title), state }));
      }
    } finally {
      c.busy = false;
    }
  }, [archiveSession]);
  const autoArchiveRef = useRef(autoArchiveTick);
  autoArchiveRef.current = autoArchiveTick;
  useEffect(() => {
    if (!sessionsLoaded) return;
    const run = () => void autoArchiveRef.current();
    run();
    const id = setInterval(run, ARCHIVE_EVERY_MS);
    window.addEventListener("focus", run);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", run);
    };
  }, [sessionsLoaded]);

  // ---- watched pull requests (lib/pr-watch.ts): every 5 minutes while the
  // window is visible, a failing check / requested changes / a new comment puts
  // its text in that session's message box and says so. Nothing is sent.
  const prWatchBusy = useRef(false);
  const prWatchTickRef = useRef(async () => {});
  prWatchTickRef.current = async () => {
    if (prWatchBusy.current || document.visibilityState === "hidden" || !watchedIds().length) return;
    prWatchBusy.current = true;
    try {
      await watchTick({
        sessions: () => sessionsRef.current,
        running: (sid) => runningIdsRef.current.has(sid),
        panel: (sid) => api.gitPrPanel(sid),
        feedback: (sid) => api.gitPrReviewFeedback(sid),
        failing: (sid) => api.gitPrFailingLogs(sid),
        root: (sid) => api.gitStatus(sid).then((g) => g.root ?? null),
        draft: draftInto,
        tell: (s, pr, events) => {
          const text = eventText(pr, events);
          toast.info(text, {
            description: tt("arv.event.draft", { title: sessionTitle(s.title) }),
            action: { label: tt("arv.event.open"), onClick: () => openSessionRef.current(s.id) },
          });
          void notify(text, tt("arv.event.draft", { title: sessionTitle(s.title) }));
        },
      });
    } finally {
      prWatchBusy.current = false;
    }
  };
  useEffect(() => {
    if (!sessionsLoaded) return;
    const run = () => void prWatchTickRef.current();
    // the browser mock's `?pr=failing` story runs a pass on demand
    if (import.meta.env.DEV) (window as unknown as { __prWatchTick?: () => Promise<void> }).__prWatchTick = () => prWatchTickRef.current();
    const first = setTimeout(run, 20_000);
    const id = setInterval(run, WATCH_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [sessionsLoaded]);

  // ---- automations: prompts that run on a schedule, one turn each in a session
  // of its own, results in an inbox (lib/automation-runner.ts; the Tasks panel,
  // the sidebar and ⌘K show it). Runs only while the app does.
  // App's delete, for the runner (defined further down)
  const removeSessionRef = useRef<(id: string, discard: boolean) => Promise<void>>(async () => {});
  const automations = useAutomations({
    settings,
    onSaved: (list) => setSettings((s) => (s ? { ...s, automations: list } : s)),
    ready: sessionsLoaded && profilesLoaded && !!settings,
    profiles: () => profilesRef.current,
    permission: (p) => permModeFor(settingsRef.current, p.provider),
    sendTo: (sid, text) => sendTo(sid, text),
    busy: (sid) => runningRef.current.has(sid) || dispatching.current.has(sid) || workflowsRef.current.busy(sid),
    waitDone,
    stopTurn: (sid) => void api.stopTurn(sid).catch(() => {}),
    refreshSessions: () => void refreshSessions().catch(() => {}),
    notify,
    getSettings: () => settingsRef.current,
    openSession: (id) => openSessionRef.current(id),
    paused: updateBusy,
    removeSession: (id, discard) => removeSessionRef.current(id, discard),
  });
  // the sessions scheduled runs made (the inbox): the sidebar folds the quiet ones together
  const runSessions = useMemo(
    () => new Set(automations.state.runs.map((r) => r.session_id).filter((x): x is string => !!x)),
    [automations.state.runs]
  );
  // the rail's hover panel over Scheduled tasks: the latest results, the tasks
  // and when each runs next (RailFlyout in Sidebar.tsx)
  const scheduledPreview = useMemo(() => {
    const { runs, automations: tasks } = automations.state;
    const now = Date.now();
    return {
      runs: [...runs]
        .sort((a, b) => (b.ended_at ?? b.started_at ?? b.created_at) - (a.ended_at ?? a.started_at ?? a.created_at))
        .slice(0, 5)
        .map((r) => ({ id: r.id, name: r.name, status: r.status, at: r.ended_at ?? r.started_at ?? r.created_at, read: !!r.read, sessionId: r.session_id ?? null })),
      tasks: tasks.map((a) => ({ id: a.id, name: a.name, enabled: a.enabled, next: nextRunFor(a, runs, now) })),
    };
  }, [automations.state]);
  // the issue queue: issues ticked in the Issues dialog become unattended runs of the
  // automation runner, one after another (lib/issue-queue-driver.ts)
  const issueQueue = useIssueQueue({ automations, getSettings: () => settingsRef.current, notify });

  // running clears on the turn's `done` event — the backend holds the
  // session until the stopped turn is persisted, so an early reset here
  // would only let the next send bounce off "already running"
  const stop = useCallback(async () => {
    if (!active) return;
    goalRef.current?.personStops(active.id);
    await api.stopTurn(active.id).catch((e) => toastError(e));
  }, [active]);
  const running = !!active && runningIds.has(active.id);

  /** deletes a session and what the app keeps for it; `discard` also
   *  force-removes its worktree and branch (a comparison's other side) */
  const removeSession = useCallback(
    async (id: string, discard = false) => {
      // (the automation runner reaches this through removeSessionRef)
      // the backend stops a running turn and still sends its `done`;
      // messages queued behind it have nowhere to go now. Dropped BEFORE
      // the call: that `done` can arrive before the reply, and the queue
      // dispatcher would send the next message to the deleted session
      setQueues(({ [id]: _gone, ...rest }) => rest);
      setQueuePaused(id, null);
      workflows.stop(id);
      goalRef.current?.sessionDeleted(id);
      await api.deleteSession(id, discard);
      workflows.dismiss(id);
      stopSessionTerminals(id);
      dropEditorSession(id);
      clearReview(id);
      dropSide(id);
      removeDraft(id);
      forgetProfile(id);
      if (activeRef.current?.id === id) showSession(null);
      // the split pane closes only when its host reads null, and nothing
      // makes it read again after a delete
      paneStore.forget(id);
      setPendingFor(id, null);
    },
    [setPendingFor, setQueuePaused, showSession, workflows, paneStore]
  );
  removeSessionRef.current = removeSession;
  /** the sidebar's Delete: asks first (the transcript, its handoff copies
   *  and, when no other session uses the folder, its undo snapshots go for
   *  good). Not in removeSession: the automation runner and Compare's "Keep
   *  this one" use that and ask in their own way, or not at all. */
  const deleteSession = useCallback(
    async (id: string) => {
      const gone = sessionsRef.current.find((x) => x.id === id);
      if (!(await confirmDialog(tt("sidebar.deleteConfirm", { title: sessionTitle(gone?.title) }), tt("sidebar.deleteTitle"), { yes: "delete" }))) return;
      try {
        await removeSession(id);
        // its commits stay on the branch; a clean worktree folder goes (a
        // branch that never got a message — or any change — leaves with it)
        if (gone?.worktree && gone.message_count > 0) {
          toast.info(tt("ws.git.deletedWorktree", { branch: gone.worktree.branch }));
        }
        await refreshSessions();
      } catch (e) {
        toast.error(tt("app.err.deleteSession", { error: String(e) }));
      }
    },
    [refreshSessions, removeSession]
  );

  const openCompare = useCallback(() => {
    setCompareAsk(true);
  }, []);

  // ---- GitHub / GitLab issues → the open session's message, or a session of its own
  // on a fresh branch (nothing is sent either way: the person reads it first)
  const fillFromIssue = useCallback(
    (prompt: string, issue: IssueRow) => {
      const a = activeRef.current;
      if (!a) return;
      addToDraft(a.id, prompt);
      setIssuesOpen(false);
      toast.success(tt("ws.issue.added", { n: issue.number }));
      // the editor has no composer: back to the chat, caret in the message
      if (viewRef.current === "editor" || diffsRef.current) {
        setView("agent");
        setInsertRequest({ sessionId: a.id, text: "", nonce: Date.now() });
      }
    },
    [setView]
  );

  // ---- an element picked in the in-app browser → the open session's
  // message. It is the page's own text (lib/pick.ts): it only fills the
  // composer, the person adds a note and sends it.
  const pickToDraft = useCallback(
    (el: PickedElement) => {
      const a = activeRef.current;
      if (!a) return;
      // kept as a small attachment (its name on a chip), not a page of text in
      // the message box; if it can't be saved the text goes in as before
      const text = pickPrompt(el);
      const bytes = new TextEncoder().encode(text);
      let bin = "";
      for (const b of bytes) bin += String.fromCharCode(b);
      void api
        .saveAttachment(pickFileName(el), btoa(bin))
        .then((path) => addToDraft(a.id, "", [path]))
        .catch(() => addToDraft(a.id, text));
      toast.success(tt("pick.added"));
      // the note is typed in the composer: a full-screen page would hide it
      setBrowserFull(false);
      if (viewRef.current === "editor" || diffsRef.current) {
        setView("agent");
        setInsertRequest({ sessionId: a.id, text: "", nonce: Date.now() });
      }
    },
    [setView]
  );
  const startFromIssue = useCallback(
    async (issue: IssueStart) => {
      const a = activeRef.current;
      if (!a) return;
      // cut from the repository's own checkout — not from another session's
      // branch, which is where a worktree session's folder sits
      const from = a.worktree ? (a.worktree.origin ?? a.worktree.repo) : a.workdir;
      setIssuesOpen(false);
      await createSession(a.profile_id, from, {
        worktree: true,
        name: issueBranchName(issue.number, issue.title),
        title: issueSessionTitle(issue.number, issue.title),
        draft: issue.prompt,
      });
    },
    [createSession]
  );

  // Compare: the same task on two to four providers, each session on its own
  // branch in its own worktree (lib/compare.ts), side by side in ComparePage
  const startCompare = useCallback(
    async (sides: Profile[], task: string) => {
      const from = activeRef.current;
      if (!from) return;
      setCompareAsk(false);
      const stamp = worktreeStamp();
      const group = `cmp-${Date.now().toString(36)}`;
      const made: Session[] = [];
      let declined = false;
      try {
        for (const p of sides) {
          // the first side's yes is remembered, so the others don't ask again
          const side = await withGitConsent(
            (fp) => api.createWorktreeSession(p.id, from.workdir, compareBranchName(stamp, p.provider), group, PERSON, fp),
            confirmDialog,
          );
          if (!side) {
            declined = true;
            break;
          }
          // every side copies the same files: said once
          if (!made.length) showIncluded(side.included);
          made.push(sessionOf(side));
        }
      } catch (e) {
        // half a comparison is none: the side that did start goes again
        for (const s of made) await api.deleteSession(s.id, true).catch(() => {});
        toast.error(tt("ws.compare.failed", { error: String(e) }));
        return;
      }
      if (declined) {
        for (const s of made) await api.deleteSession(s.id, true).catch(() => {});
        return;
      }
      await refreshSessions();
      closePages();
      setCompareView(group);
      for (const s of made) {
        worktreeReadyRef.current(s);
        void sendTo(s.id, task);
      }
    },
    [refreshSessions, sendTo, closePages]
  );
  const keepCompare = useCallback(
    async (keep: SessionInfo) => {
      if (!keep.compare) return;
      const others = compareGroup(sessionsRef.current, keep.compare).filter((x) => x.id !== keep.id);
      const name = (s: SessionInfo) => {
        const pr = profiles.find((x) => x.id === s.profile_id);
        return `${pr ? providerName(pr.provider) : s.title} (${s.worktree?.branch ?? s.workdir})`;
      };
      const ok = await confirmDialog(
        tt("ws.compare.keepConfirm", { kept: name(keep), others: others.map(name).join(", ") }),
        tt("ws.compare.keepTitle"),
        { yes: "deleteOthers" }
      );
      if (!ok) return;
      try {
        for (const o of others) await removeSession(o.id, true);
        const kept = await api.setSessionCompare(keep.id, null);
        await refreshSessions();
        setCompareView(null);
        showSession(kept);
        toast.success(tt("ws.compare.kept", { branch: kept.worktree?.branch ?? "" }));
      } catch (e) {
        await refreshSessions();
        toastError(e);
      }
    },
    [profiles, refreshSessions, removeSession, showSession]
  );
  /** a sidebar pick shows that session, whatever page was on screen */
  // every door that puts a session on screen: the pages over the chat go
  // (Customize, a comparison, scheduled tasks)
  const pickSession = useCallback((id: string) => selectSession(id), [selectSession]);
  // back / forward (lib/nav-history.ts, owner 2026-11-27): every place the
  // person looked at, the arrows in the window's strip and ⌘[ ⌘] / Alt+← →.
  // A comparison isn't a place (it can't be rebuilt), so nothing is recorded
  // while one shows.
  const [nav, setNav] = useState<NavHistory>(emptyNav);
  const navRef = useRef(nav);
  navRef.current = nav;
  const restoringRef = useRef(false);
  const place = useMemo<Place>(
    () => ({
      sid: active?.id ?? null,
      page: showSettings
        ? { kind: "settings" }
        : customize
          ? { kind: "customize", tab: customize.tab, view: customize.view }
          : scheduledOpen
            ? { kind: "scheduled" }
            : active && diffsOf === active.id
              ? { kind: "diffs" }
              : null,
    }),
    [active?.id, customize, diffsOf, scheduledOpen, showSettings]
  );
  useEffect(() => {
    if (restoringRef.current || compareView) return;
    setNav((h) => visit(h, place));
  }, [place, compareView]);
  const goNav = useCallback(
    async (step: -1 | 1) => {
      const r = go(navRef.current, step);
      if (!r || restoringRef.current) return;
      restoringRef.current = true;
      try {
        const p = r.place;
        if (p.sid !== (activeRef.current?.id ?? null)) {
          if (p.sid) {
            try {
              await selectSession(p.sid);
            } catch {
              // deleted since: it leaves the history, and the arrow stays put
              const gone = p.sid;
              setNav((h) => forget(h, gone));
              return;
            }
          } else showSession(null);
        }
        closePages();
        if (p.page?.kind === "customize") setCustomize({ tab: p.page.tab as CustomTab, view: p.page.view as CustomView });
        else if (p.page?.kind === "scheduled") setScheduledOpen(true);
        else if (p.page?.kind === "settings") setShowSettings(true);
        else if (p.page?.kind === "diffs") showDiffs(p.sid);
        setNav(r.next);
      } finally {
        restoringRef.current = false;
      }
    },
    [selectSession, showSession, closePages]
  );
  const goNavRef = useRef(goNav);
  goNavRef.current = goNav;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || inTerminal(e)) return;
      // the code editor keeps ⌘[ ⌘] (indent) and Alt+← → for itself
      if ((e.target as Element | null)?.closest?.(".cm-editor")) return;
      const step = navStep(e, IS_MAC);
      if (!step) return;
      e.preventDefault();
      void goNavRef.current(step);
    };
    // the mouse's side buttons (3 = back, 4 = forward)
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      void goNavRef.current(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
    };
  }, []);
  // the session on the left can't also be one beside it
  useEffect(() => paneStore.leftIs(active?.id ?? null), [panes, active?.id, paneStore]);
  /** what the panes' store (lib/split-panes.ts) needs from App */
  paneHostRef.current = {
    activeId: () => activeRef.current?.id ?? null,
    width: () => mainRef.current?.getBoundingClientRect().width ?? 0,
    pick: (id) => void pickSession(id),
    show: (count) => {
      closePages();
      // the panels' minimum for this width, in the same render as the panes
      const geom = splitGeometry(mainRef.current?.getBoundingClientRect().width ?? 0, count);
      setSplitGeom((g) => (sameGeometry(g, geom) ? g : geom));
      setView("agent");
      setBesidePicker(false);
    },
    say: (key, n) => void toast.info(tt(key, { n: n ?? SPLIT_MAX_BESIDE })),
    openWindow: (id) => api.openSessionWindow(id),
    hasWindow: (id) => windowedRef.current.has(id),
    carryDraft: carryDraftToWindow,
    dropDraft: dropCarriedDraft,
    undoDraft: undoCarriedDraft,
    failed: (e) => void toast.error(tt("sw.openFailed", { error: String(e) })),
  };
  /** the sidebar's "Open beside" and Alt-click, the header's picker, ⌘K, a
   *  drop: a session next to the one on screen (with none on screen it simply
   *  opens; lib/split.ts besideOpen says where) */
  const openBeside = paneStore.open;
  const closeSplit = paneStore.closeAll;
  /** one pane's close button: the others stay */
  const closePane = paneStore.close;
  /** a pane's "Show on the left": its session goes on the left, its pane closes */
  const paneHere = paneStore.here;
  /** a pane's "Open in its own window": a session window (session_window.rs)
   *  takes it with its draft, and the pane closes once it opened. Closing
   *  never stops a turn. */
  const popOutPane = useCallback((id: string) => void paneStore.popOut(id), [paneStore]);
  /** the header's picker, from ⌘K too: the chat it hangs on must be on screen */
  const openBesidePicker = useCallback(() => {
    if (!activeRef.current) return;
    closePages();
    setView("agent");
    setBesidePicker(true);
  }, [closePages]);
  // a session row dragged from the sidebar onto the main area's right half, or a pane
  const splitDrag = useSplitDrag(mainRef, openBeside, () => {
    // another pane only while it would be drawn too
    const n = paneStore.get().length + 1;
    return n <= SPLIT_MAX_BESIDE && splitShownCount(n, mainRef.current?.getBoundingClientRect().width ?? 0) >= n;
  });
  // the main area's width, as splitGeometry: state only when `fits`, the
  // panes drawn or the whole-percent minimum changes (a callback ref: the main
  // area mounts only once the workspace shows)
  const mainRo = useRef<ResizeObserver | null>(null);
  const measureMain = useCallback(() => {
    const el = mainRef.current;
    if (!el) return;
    const n = paneStore.get().length;
    const next = splitGeometry(el.getBoundingClientRect().width, Math.max(1, n));
    setSplitGeom((g) => {
      // with no pane only `fits` matters (the picker, the button's state);
      // the rest is taken again when one opens (openBeside)
      const m = n ? next : { ...g, fits: next.fits };
      return sameGeometry(g, m) ? g : m;
    });
  }, []);
  // a pane opened or closed: how many are drawn, and their minimum, follow
  useLayoutEffect(measureMain, [panes.length, measureMain]);
  const setMainEl = useCallback(
    (el: HTMLDivElement | null) => {
      mainRo.current?.disconnect();
      mainRo.current = null;
      mainRef.current = el;
      if (!el) return;
      const ro = new ResizeObserver(measureMain);
      ro.observe(el);
      mainRo.current = ro;
    },
    [measureMain]
  );
  // the panes drawn: from the left, as many as fit (the rest wait, kept)
  const shownPanes = splitGeom.fits ? panes.slice(0, splitGeom.shown) : [];
  const splitShown = shownPanes.length > 0;
  besideShownRef.current = shownPanes;
  /** the chat on screen, with the side-by-side panes at its right when there
   *  are some. The chat keeps ONE place in the tree (the group's first panel)
   *  whether panes are beside it or not: switching between the shapes used to
   *  remount it, losing its scroll, find bar, edit stash, dictation and
   *  half-answered question cards, also when the window merely got too narrow
   *  for the panes and wide again. Each pane's panel keeps its place by index
   *  (`splitPaneId`, so the two-chat width stays saved); its chat is keyed by
   *  the session. */
  const withSplit = (chat: React.ReactElement) => (
    <ResizablePanelGroup direction="horizontal" autoSaveId="renviel-split">
      <ResizablePanel id="split-left" minSize={splitGeom.min} className="min-w-0">
        {chat}
      </ResizablePanel>
      {splitShown &&
        shownPanes.map((id, i) => (
          <Fragment key={splitPaneId(i)}>
            <ResizableHandle />
            <ResizablePanel id={splitPaneId(i)} minSize={splitGeom.min} className="min-w-0">
              <SplitPane
                key={id}
                sessionId={id}
                settings={settings}
                many={panes.length > 1}
                onClose={closePane}
                onOpenHere={paneHere}
                onPopOut={popOutPane}
                onOpenLink={openLink}
                onOpenSession={(sid) => void pickSession(sid)}
                onOpenUsage={openUsage}
                onOpenCustomize={openCustomizeOn}
                mcpActions={mcpActions}
              />
            </ResizablePanel>
          </Fragment>
        ))}
    </ResizablePanelGroup>
  );
  /** the scheduled tasks page (the sidebar's row, ⌘K, a started issue queue)
   *  takes the main area from any other page; the session open behind it stays
   *  the active one; the editor for one task stays a dialog */
  const openScheduled = useCallback(() => {
    closePages();
    setScheduledOpen(true);
  }, [closePages]);
  // the daily brief's scheduled lines open the page at its results
  const [scheduledResults, setScheduledResults] = useState(0);
  // only that once: another door opens the page as it always did
  useEffect(() => {
    if (!scheduledOpen) setScheduledResults(0);
  }, [scheduledOpen]);

  /** connects a new provider account */
  const addProfile = useCallback(
    async (provider: Provider, label: string, isolate: boolean) => {
      try {
        const pr = await api.createProfile(provider, label, isolate);
        await refreshProfiles();
        return pr;
      } catch (e) {
        toastError(e);
        return null;
      }
    },
    [refreshProfiles]
  );

  // removes a provider profile (its isolated login home is wiped). Returns
  // false when cancelled or refused (e.g. a turn is running on it).
  const removeProfile = useCallback(
    async (id: string, opts: { confirm?: boolean } = {}) => {
      const p = profiles.find((x) => x.id === id);
      const used = sessions.filter((s) => s.profile_id === id).length;
      if (opts.confirm) {
        const ok = await confirmDialog(
          tt("app.removeProfile.message", {
            label: p ? accountName(p) : tt("app.removeProfile.thisAccount"),
          }) +
            (used
              ? " " +
                tt(used === 1 ? "app.removeProfile.usedOne" : "app.removeProfile.usedMany", {
                  n: used,
                })
              : ""),
          tt("app.removeProfile.title"),
          { yes: "remove" }
        );
        if (!ok) return false;
      }
      try {
        await api.deleteProfile(id);
      } catch (e) {
        toastError(e);
        return false;
      }
      // the open chat can't send through a deleted profile — close it
      if (activeRef.current?.profile_id === id) showSession(null);
      // a requested switch to the removed account can't happen any more
      for (const [sid, ps] of Object.entries(pendingSwitchesRef.current)) {
        if (ps.profileId === id) setPendingFor(sid, null);
      }
      await refreshProfiles();
      return true;
    },
    [profiles, sessions, refreshProfiles, setPendingFor, showSession]
  );

  // model/effort pickers — surface failures instead of rejecting silently.
  // `efforts` = the levels the newly effective model accepts: a session
  // effort outside them would still reach the CLI (applied_effort), so it is
  // dropped in the same step — the composer and ⌘K both come through here.
  // `sid` = the session the model was picked in: a pick that switches the
  // account first ends later, and another session may be open by then
  const setModel = useCallback(async (model: string | null, efforts?: string[], sid = activeRef.current?.id) => {
    if (!sid) return;
    try {
      let s = await api.setSessionModel(sid, model);
      if (efforts && s.effort && !efforts.includes(s.effort)) {
        s = await api.setSessionEffort(sid, null);
      }
      // the user may have opened another session meanwhile
      showIfActive(s);
    } catch (e) {
      toastError(e);
    }
  }, [showIfActive]);
  const setEffort = useCallback(async (effort: string | null) => {
    const a = activeRef.current;
    if (!a) return;
    try {
      showIfActive(await api.setSessionEffort(a.id, effort));
    } catch (e) {
      toastError(e);
    }
  }, [showIfActive]);

  const saveSettings = useCallback(async (s: Settings) => {
    // at once, so a change built before this save comes back (two quick MCP
    // installs) starts from it instead of the copy rendered before it
    const prev = settingsRef.current;
    settingsRef.current = s;
    try {
      await api.updateSettings(s);
    } catch (e) {
      if (settingsRef.current === s) settingsRef.current = prev;
      throw e;
    }
    setSettings(s);
    // an MCP value typed here is in the keychain now: hold its reference from
    // here on, as after a restart, so Settings says it is saved instead of
    // offering the typed text back (a newer save reads back its own)
    if (typedMcpValue(s.mcp_servers ?? []))
      api
        .getSettings()
        .then((kept) => {
          if (settingsRef.current !== s) return;
          const next = { ...s, mcp_servers: kept.mcp_servers };
          settingsRef.current = next;
          setSettings(next);
        })
        .catch(() => {});
    // settings is the only theme UI — keep the localStorage override in sync
    setThemeOverride(s.theme);
    localStorage.setItem("renviel-theme", s.theme);
    // re-detect binaries after a path change — a failure here is not a
    // failed save, so it must not bubble into "Couldn't save settings"
    api.detectTools().then(setTools).catch(() => {});
  }, []);

  // the verification gate (a project's check, lib/check.ts): its UI reads this through a context
  const verify = useVerifyHost({
    settings,
    settingsRef,
    saveSettings,
    markRunning,
    runningRef,
    resetLive,
    showIfActive,
    refreshSessions,
    sendTo,
    waitDone,
    profilesRef,
    otherBusy: (sid) => workflowsRef.current.busy(sid),
    titleOf: (sid) => {
      const found = sessionsRef.current.find((x) => x.id === sid);
      return found ? sessionTitle(found.title) : undefined;
    },
    notify,
    onGoalChange: () => setGoalTick((n) => n + 1),
  });
  goalRef.current = verify.goal;

  // MCP directory install/remove — single source for sidebar + page
  const mcpInstalled = settings?.mcp_servers ?? [];
  const installMcp = useCallback(
    (s: McpServer) => {
      // the latest settings (settingsRef runs ahead of a save in flight), not this render's
      const cur = settingsRef.current;
      if (!cur) return;
      saveSettings({
        ...cur,
        mcp_servers: [...(cur.mcp_servers ?? []).filter((x) => x.name !== s.name), s],
      }).catch((e) => toastError(e));
      // a key the directory calls optional isn't missing (Context7's)
      const entry = mcpEntryOf(s);
      const optional = (k: string) => !!entry?.setup?.some((f) => f.key === k && !f.required);
      const missing = Object.entries(s.env)
        .filter(([k, v]) => !v.trim() && !optional(k))
        .map(([k]) => k);
      toast.success(tt("app.mcp.installed", { name: entry?.name ?? s.name }), {
        description: missing.length
          ? tt("app.mcp.emptyEnv", { keys: missing.join(", ") })
          : undefined,
      });
    },
    [saveSettings]
  );
  const removeMcp = useCallback(
    (name: string) => {
      const cur = settingsRef.current;
      if (!cur) return;
      saveSettings({
        ...cur,
        mcp_servers: (cur.mcp_servers ?? []).filter((x) => x.name !== name),
      }).catch((e) => toastError(e));
    },
    [saveSettings]
  );

  /** the + menu's MCP servers, for every composer of this window */
  const mcpActions: McpMenuActions = {
    toggle: (name, profileId, on) => {
      const cur = settingsRef.current;
      if (!cur) return;
      const mcp_servers = (cur.mcp_servers ?? []).map((s) => (s.name === name ? setReach(s, profileId, on) : s));
      saveSettings({ ...cur, mcp_servers }).catch((e) => toastError(e));
    },
    add: installMcp,
    manage: (entry) => {
      closePages();
      setCustomize({ tab: "mcp", view: entry || !settingsRef.current?.mcp_servers?.length ? "discover" : "yours", entry });
    },
    addKey: (name) => {
      setSettingsMcp(name);
      setSettingsCat("mcp");
      setShowSettings(true);
    },
  };

  const setTheme = useCallback((t: Theme) => {
    setThemeOverride(t);
    localStorage.setItem("renviel-theme", t);
    // side effect outside the state updater (updaters may run twice)
    const cur = settingsRef.current;
    if (!cur) return;
    const next = { ...cur, theme: t };
    setSettings(next);
    api.updateSettings(next).catch((e) => toastError(e));
  }, []);


  // ---- docks: which slots show (none without a session / on the MCP page)
  const dockOn = !!active && !showSettings && !showMcpDir && !compareView && !scheduledOpen;
  const rightTop = dockOn && panelsIn(layout, "right", hidePanels).length > 0;
  const rightBottom = dockOn && panelsIn(layout, "right2", hidePanels).length > 0;
  // a panel opening on the right replaces the choice
  const chooserShown = dockOn && rightChooser && !rightTop && !rightBottom;
  const rightShown = rightTop || rightBottom || chooserShown;
  const bottomShown = dockOn && panelsIn(layout, "bottom", hidePanels).length > 0;
  // the docks open and close at once, at the size kept for them (lib/dock-size.ts)
  const [rightSize] = useState(() => savedDockSize("right", 28));
  const [bottomSize] = useState(() => savedDockSize("bottom", 32));
  const floats = dockOn ? panelsIn(layout, "float", hidePanels) : [];
  // a new session with the transcript up to message `idx` (chat menu, History)
  const forkAt = async (sid: string, idx: number) => {
    try {
      const f = await api.forkSession(sid, idx);
      await refreshSessions();
      showSession(f);
      toast.success(tt("chat.toast.forked"));
    } catch (e) {
      toastError(e);
    }
  };
  const renderPanel = (p: PanelId, visible: boolean): ReactNode => {
    if (!active) return null;
    switch (p) {
      case "files":
        return (
          <FilesPanel
            session={active}
            onOpenFile={(path) => {
              openEditorFile(active.id, path);
              setView("editor");
            }}
          />
        );
      case "terminal":
        return (
          <TerminalPanel
            session={active}
            visible={visible}
            profiles={profiles}
            tools={tools}
            actions={settings?.quick_actions ?? []}
            customClis={settings?.custom_clis ?? []}
            onEditClis={() => {
              setSettingsCat("shortcuts");
              setShowSettings(true);
            }}
            onRunAction={(a) => runAction(a, active)}
            onEditActions={() => {
              setSettingsCat("shortcuts");
              setShowSettings(true);
            }}
          />
        );
      case "changes":
        return (
          <ChangesPanel
            session={active}
            running={runningIds.has(active.id)}
            visible={visible}
            allDiffs={{
              open: diffsShown,
              toggle: () => showDiffs(diffsShown ? null : active.id),
              jump: (id) => setDiffsJump({ id, nonce: Date.now() }),
            }}
            onIssues={() => setIssuesOpen(true)}
            onLinear={() => setLinearOpen(true)}
            onOpenFile={(path) => {
              openEditorFile(active.id, path);
              setView("editor");
            }}
          />
        );
      case "history":
        return (
          <HistoryPanel
            session={active}
            profiles={profiles}
            running={runningIds.has(active.id)}
            onJump={(index) => {
              setView("agent");
              setJumpRequest({ sessionId: active.id, index, nonce: Date.now() });
            }}
            onFork={(idx) => void forkAt(active.id, idx)}
            onSession={showIfActive}
            onOpenFile={(path) => {
              openEditorFile(active.id, path);
              setView("editor");
            }}
          />
        );
      case "tasks":
        return (
          <TasksPanel
            session={active}
            profiles={profiles}
            visible={visible}
            queued={queues[active.id] ?? []}
            workflows={settings?.workflows ?? []}
            runs={workflows.runs}
            automations={
              <>
                <IssueQueueSection ctl={issueQueue} />
                <AutomationsSection ctl={automations} />
              </>
            }
            onOpenSession={(id) => void selectSession(id)}
            onStopTurn={(sid) => void api.stopTurn(sid).catch((e) => toastError(e))}
            onRunWorkflow={requestWorkflow}
            onEditWorkflow={(wf) => setWfEdit({ wf, isNew: false })}
            onNewWorkflow={() => setWfEdit({ wf: { id: newId(), name: "", steps: [] }, isNew: true })}
            onStopWorkflow={(sid) => workflows.stop(sid)}
            onRetryStep={(sid) => workflows.retry(sid)}
            onSkipStep={(sid) => workflows.skip(sid)}
          />
        );
      case "device":
        return (
          <DevicePanel
            visible={visible}
            onStopTurn={(sid) =>
              api.stopTurn(sid).catch((e) => {
                toastError(e);
                throw e;
              })
            }
          />
        );
      case "code":
        return visualCode && codeHere ? <VisualCodePanel visual={visualCode} /> : null;
      case "browser":
        return browserUrl ? (
          <BrowserView
            url={browserUrl.url}
            nonce={browserUrl.n}
            claim={browserUrl.claim ?? null}
            active={visible}
            full={browserFull}
            zoom={zoom}
            onToggleFull={() => setBrowserFull((f) => !f)}
            onClose={closeBrowser}
            onPick={pickToDraft}
            sessionId={active?.id ?? null}
            profiles={settings?.browser_profiles ?? []}
            onProfilesChanged={(list) => setSettings((s) => (s ? { ...s, browser_profiles: list } : s))}
            devtools={!!settings?.browser_devtools}
          />
        ) : null;
    }
  };
  const dockHost: DockHost = {
    layout,
    hide: hidePanels,
    render: renderPanel,
    onActivate: (slot: DockSlot, p: PanelId) => setLayout((l) => ({ ...l, active: { ...l.active, [slot]: p } })),
    onClose: (p) => (p === "browser" ? closeBrowser() : p === "code" ? showVisualCode(null) : setLayout((l) => closePanel(l, p))),
    onMove: (p, to, at) =>
      setLayout((l) => movePanel(l, p, to, { width: window.innerWidth, height: window.innerHeight }, at)),
    onFloatRect: (p, r) => setLayout((l) => ({ ...l, float: { ...l.float, [p]: r } })),
    onOrder: (strip) => setLayout((l) => orderTabs(l, strip)),
    onRestore: (was) => setLayout(() => was),
  };
  const dockDrag = useDockDrag(dockBoxRef, dockHost);
  // the Welcome card's fallback account: the most recently active session's
  const recentProfileId = useMemo(
    () => sessions.reduce<SessionSummary | null>((best, s) => (!best || lastActivity(s) > lastActivity(best) ? s : best), null)?.profile_id ?? null,
    [sessions]
  );
  // the Compare view's sides, whole (the list has no transcripts)
  const compareEntries = useMemo(() => (compareView ? compareGroup(sessions, compareView) : []), [sessions, compareView]);
  const compareSides = useFullSessions(compareEntries);
  // which session needs the person (sidebar badges, dock badge)
  const attention = useAttention({
    sessions,
    sessionsLoaded,
    activeRef,
    activeId: active?.id ?? null,
    runningIds,
    queues,
    holds: pausedQueues,
    workflowRuns: workflows.runs,
    // the scheduled tasks page hides the session behind it: how its turn ends
    // stays unseen until the page closes
    covered: scheduledOpen,
    besideRef: besideShownRef,
  });
  // the daily brief (lib/brief.ts): what needs the person across sessions,
  // scheduled runs, pull requests read before and usage, built from what is
  // here; the start view's card, the avatar's flyout and, if the person turned
  // it on, one notification when they come back
  const briefSessions = useMemo(() => [...sessions].sort((a, b) => (b.last_ts || 0) - (a.last_ts || 0)), [sessions]);
  const brief = useBrief({ sessions: briefSessions, attention: attention.byId, runSessions, runs: automations.state.runs, profiles });
  // the avatar's balloon: a session that isn't on screen asks for something.
  // On the start view its greeting says it instead (StartView's brief line).
  const [, suggestTick] = useState(0);
  useEffect(() => onMemory(() => suggestTick((n) => n + 1)), []);
  const briefShown = brief.fresh && brief.items.length > 0 && mayOffer("brief");
  const lio = useLioNotice(attention.approvals, chatHidden ? [] : active ? [active.id, ...shownPanes] : shownPanes, briefShown && !active && !chatHidden);
  lioRef.current = (sid, event) => {
    // (the replayed tour lies over the avatar and is no modal)
    if (modalOpen || browserFull || highLayerOpen() || !faceOnScreen()) return false;
    lio.ask(noticeOf(sid, event));
    return true;
  };
  const openBrief = (target: BriefTarget) => {
    if (target.to === "session") return openSessionRef.current(target.id);
    if (target.to === "tasks") {
      setScheduledResults(Date.now());
      return openScheduled();
    }
    if (target.to === "usage") return openUsage();
    const sid = target.sessionId;
    if (activeRef.current?.id !== sid) openSessionRef.current(sid);
    // already open, behind Settings or another page: the page makes way
    else closePages();
    // the pull request's block is in the Changes panel; the inbox is a dialog over the session
    if (target.to === "pr") setLayout((l) => showPanel(l, "changes"));
    else setPrInboxOpen(true);
  };
  useBriefNotice(brief.items, sessionsLoaded && profilesLoaded, (items) => {
    void (async () => {
      try {
        let granted = await isPermissionGranted();
        if (!granted) granted = (await requestPermission()) === "granted";
        if (granted) sendNotification({ title: tt("brief.notice.title", { name: nameOf(loadLook()) }), body: briefCounts(items, tt) });
      } catch {
        /* no notification */
      }
    })();
    // a session window in front: the person is still in the app
  }, () => api.sessionWindowFocused());
  // a run session (scheduled task, issue queue) that wants no look: ⌘K's "Recent sessions"
  // leaves it out, as the sidebar folds it away
  const quietRun = useCallback(
    (id: string) =>
      (runSessions.has(id) || isAutomationSession(id)) && !wantsLook((attention.byId.get(id) ?? IDLE).state),
    [runSessions, attention.byId]
  );
  // renviel:// links (deep_link.rs): the backend keeps the newest one until this
  // window takes it, so one that launched the app waits for the lists to load.
  // A link only fills the New session dialog or opens a session; nothing is sent.
  // A link waits while the sign-in layer, a confirm question or the first-run
  // tour is up: those sit above the New session dialog, which would still take
  // the focus and the pointer from them (any page can open a link). It is
  // taken once the layer closes (the backend keeps the newest one meanwhile).
  const confirmsUp = useSyncExternalStore(onConfirmsChange, openConfirms) > 0;
  const tourShown = !!settings && (tourOpen || (!settings.onboarded && sessionsLoaded && sessions.length === 0));
  // and every other dialog above the stock layer: the sign-in forms (SignInDialog,
  // endpoint) at Z_SIGN_IN
  const highLayer = useHighLayerOpen();
  const linkHeld = (ACCOUNTS_ENABLED && loginOpen && !account) || confirmsUp || tourShown || highLayer;
  const linkHeldRef = useRef(linkHeld);
  linkHeldRef.current = linkHeld;
  // a link taken just before a layer opened: kept here until it closes
  const heldLinkRef = useRef<DeepLink | null>(null);
  const actOnLink = (link: DeepLink) => {
    if (link.kind === "session") return void pickSession(link.id);
    if (link.kind === "missing") return void toast.error(tt("dl.noSession"));
    if (link.kind === "bad") return void toast.error(tt("dl.bad"));
    if (!profilesRef.current.some((p) => p.account_hint)) return void toast.error(tt("dl.noAccount"));
    const r = newSessionRequest(link, profilesRef.current, Date.now());
    openStartRef.current({ workdir: r.folder, profileId: r.profileId, prompt: r.prompt, notes: r.notes, fromLink: true });
  };
  const takeDeepLinkRef = useRef<() => void>(() => {});
  takeDeepLinkRef.current = () => {
    if (!sessionsLoaded || !profilesLoaded || linkHeld) return;
    void api
      .deepLinkTake()
      .then((taken: DeepLink | null) => {
        // the newest wins: one that arrived meanwhile replaces a held one
        const link = taken ?? heldLinkRef.current;
        heldLinkRef.current = null;
        if (!link) return;
        if (linkHeldRef.current) return void (heldLinkRef.current = link);
        actOnLink(link);
      })
      .catch(() => {});
  };
  useEffect(() => {
    takeDeepLinkRef.current();
  }, [sessionsLoaded, profilesLoaded, linkHeld]);
  useEffect(() => {
    const un = listen("deep-link", () => takeDeepLinkRef.current());
    return () => void un.then((f) => f());
  }, []);
  nextAttentionRef.current = () => {
    const id = nextAttention(
      sessionsRef.current.filter((s) => !s.archived_at),
      attention.byId,
      scheduledOpen ? null : (activeRef.current?.id ?? null)
    );
    if (id) void pickSession(id);
    else toast.info(tt("attn.next.none"));
  };
  // ⌘D / Ctrl+D (lib/split.ts besideToggle): close the side-by-side view, or
  // open the sessions that were last beside this one, else the most recent other
  toggleSplitRef.current = () => {
    const activeId = activeRef.current?.id ?? null;
    // (never back beside one that has its own window now: the store asks
    // `hasWindow`, lib/split-panes.ts toggle)
    paneStore.toggle(
      (id) => sessionsRef.current.some((s) => s.id === id && !s.archived_at),
      besideCandidates(sessionsRef.current, "", () => true, activeId, null, (s) => quietRun(s.id)).map((s) => s.id),
    );
  };
  // the notch island (macOS, Settings → Notifications) follows the same states
  useIslandFeed(sessions, profiles, attention.byId, sessionsLoaded && profilesLoaded, language);
  // sessions that have a window of their own (the sidebar marks them). A change made in one
  // of those windows reaches this window's copy; a running turn's own `done` reads it anyway.
  // the subagents each running turn split into (the sidebar draws them under the session)
  const subagents = useSubagents();
  const windowed = useSessionWindows(
    (sid) => {
      if (runningRef.current.has(sid)) return;
      if (activeRef.current?.id === sid) void reloadActive(sid);
      // its row only: the summary, not the whole list again
      else
        void api
          .sessionSummary(sid)
          .catch(() => null)
          // gone (deleted from that window): the whole list again
          .then((sum) => (sum ? setSessions((list) => patchSession(list, sum)) : void refreshSessions()));
    },
    paneStore.get
  );
  windowedRef.current = windowed;
  const pinSession = useCallback(async (id: string, pinned: boolean) => {
    try {
      const s = await api.setSessionPinned(id, pinned);
      setSessions((prev) => prev.map((x) => (x.id === s.id ? { ...x, pinned: s.pinned } : x)));
      // the updater checks the id — the view may show another session by now
      setActive((a) => (a && a.id === s.id ? { ...a, pinned: s.pinned } : a));
    } catch (e) {
      toastError(e);
    }
  }, []);
  // "Suggest notes from this session" (lib/suggest-notes.ts) in a session's
  // menu and ⌘K: whether it can run, and the one turn it sends (the person's
  // click). The chat's own menu passes its own, which knows whether a Grok
  // project names its own tools server; here that is asked at the click
  const suggestNotes = async (sid: string, provider: Provider, lower: ReturnType<typeof notesTurn>["lower"]) => {
    if (provider === "grok" && (await api.grokProjectHoldsTools(sid).catch(() => false))) return void toast.info(tt(NOTES_WHY.reach));
    // the turn is seen where it runs
    if (activeRef.current?.id !== sid) await selectSession(sid);
    // in the provider's read-only mode where that keeps the tools (notesTurn)
    void send(tt(NOTES_PROMPT_KEY), [], undefined, lower, sid);
  };
  const notesActionFor = (s: Pick<SessionInfo, "id" | "profile_id" | "read_only"> & { message_count?: number; messages?: unknown[] }): SessionMenuActions["suggestNotes"] => {
    const prof = profiles.find((x) => x.id === s.profile_id);
    if (!prof) return undefined;
    const turn = notesTurn(prof.provider, !!prof.home_dir, permModeFor(settings, prof.provider, s));
    const why = notesBlock({
      running: runningIds.has(s.id),
      goalRunning: verify.goal.busy(s.id),
      agentTools: settings?.agent_tools !== false,
      memoryOn: settings?.memory_enabled !== false,
      reach: agentToolsReach(prof.provider, !!prof.home_dir, turn.perm),
      autoKeep: memoryAutoKeeps(!!settings?.memory_auto_accept, prof.provider, turn.perm),
      hasMessages: (s.messages?.length ?? s.message_count ?? 0) > 0,
    });
    return { why: why ? NOTES_WHY[why] : null, run: () => void suggestNotes(s.id, prof.provider, turn.lower) };
  };
  /** a session's menu (components/SessionMenu.tsx) for the chat's title (its
   *  chevron and right-click: `own` holds what only the chat can do) and for a
   *  tab's right-click */
  const sessionMenuFor = (
    s: SessionInfo & { message_count?: number },
    kit: MenuKit,
    own?: Pick<SessionMenuActions, "rename" | "fork" | "exportFile" | "suggestNotes">
  ) => {
    const state = attention.byId.get(s.id)?.state;
    // the run itself (a turn waiting on an approval still runs): no Fork then
    const busy = runningIds.has(s.id);
    const count = s.message_count ?? 0;
    return (
      <SessionMenuItems
        s={s}
        kit={kit}
        windowed={windowed.has(s.id)}
        targets={openTargets}
        folder={!isScratch(s.workdir)}
        on={{
          openWindow: () => openSessionWindow(s.id),
          openBeside: s.id !== active?.id ? () => openBeside(s.id) : undefined,
          pin: (v) => void pinSession(s.id, v),
          markUnread: s.id !== active?.id && state !== "done-unread" ? () => attention.markUnseen(s.id) : undefined,
          rename: own?.rename,
          fork: own ? own.fork : count > 0 && !busy ? () => void forkAt(s.id, count - 1) : undefined,
          exportFile: own?.exportFile,
          suggestNotes: own?.suggestNotes ?? notesActionFor(s),
          archive: (v) => void archiveSession(s.id, v),
          remove: () => deleteSession(s.id),
        }}
      />
    );
  };
  const sessionMenu = (s: Session) => (kit: MenuKit, own: Pick<SessionMenuActions, "rename" | "fork" | "exportFile" | "suggestNotes">) =>
    sessionMenuFor(s, kit, own);
  // the chat's draft moves along, as a pane's does (lib/split-panes.ts
  // openWindow: carried, dropped once the window is open, undone if it isn't)
  const openSessionWindow = useCallback((id: string) => void paneStore.openWindow(id), [paneStore]);
  // a requested switch, else the handoff a switch already owes this session
  const activePending = useMemo(
    () => (active ? (pendingSwitches[active.id] ?? owedHandoff(active)) : null),
    [active, pendingSwitches]
  );

  return (
    <LangContext.Provider value={language}>
    <VerifyProvider value={verify}>
    <DiffReviewContext.Provider value={diffReview}>
    <ThemeProvider theme={theme} onChange={setTheme}>
    <SnowContext.Provider value={snow}>
      <SidebarProvider className="flex h-full w-full overflow-hidden" onShortcut={sidebarShortcut}>
        {(() => {
          // the window: its own ground,
          // the lights' strip on macOS, the rail, then the list and the main
          // area on one rounded card, the side panels each a card of their own
          const frame = (rail: ReactNode, list: ReactNode | null) => (
            <>
          <div className="relative isolate flex h-full w-full min-w-0 flex-col" style={{ background: "var(--ground)" }} data-window-ground>
          {/* the dot picture on the window's ground: the same scene the main area draws, around the cards */}
          {snow ? <SnowBackdrop ground /> : appearance.bg_ground && <DotBackdrop look={appearance} />}
          <WindowStrip
            attention={attention.counts}
            lights={overlayLights}
            listToggle={!fullPage}
            canBack={canGo(nav, -1)}
            canForward={canGo(nav, 1)}
            onStep={(st) => void goNav(st)}
            leftWidth={list && !fullPage ? RAIL_W + (parseInt(sidebarW, 10) || LIST_W) : undefined}
            toolsSlot={setStripTools}
            toolsHidden={fullPage || !!compareView}
            tabs={
              <SessionTabs
                tabs={tabs}
                sessions={sessions}
                front={fullPage ? null : (active?.id ?? null)}
                attention={attention.byId}
                onSelect={(id) => void selectSession(id)}
                onClose={closeTabAt}
                onMove={(from, to) => setTabs((cur) => moveTab(cur, from, to))}
                onNew={() => openStartRef.current()}
                menuSlot={setTabMenu}
                menu={(id) => {
                  const x = sessions.find((y) => y.id === id);
                  return x ? sessionMenuFor(x, CONTEXT_KIT) : null;
                }}
              />
            }
          />
          <div className="flex min-h-0 min-w-0 flex-1 pb-2 pr-2" style={{ paddingLeft: rail ? 0 : 8 }}>
          {rail}
          <StripSlots.Provider value={stripSlots}>
          <InCard.Provider value={true}>
          {/* inside the cards a top row is a card's own (CARD_BAR_H), not the lights' */}
          <div ref={dockBoxRef} className="flex h-full min-h-0 min-w-0 flex-1" style={{ "--topbar-h": `${CARD_BAR_H}px` } as CSSProperties}>
          <ResizablePanelGroup direction="horizontal" autoSaveId="renviel-dock-h2">
            <ResizablePanel id="center" minSize={30} className="min-w-0">
            <div data-card="main" className="flex h-full min-w-0 overflow-hidden rounded-xl border border-border bg-background">
            {/* Settings, Customize and the scheduled tasks fill the whole card: no
                session list beside them (owner, 2026-11-27); the list stays
                mounted, hidden */}
            {list && <div data-list-host className={fullPage ? "hidden" : "contents"}>{list}</div>}
            <div className="h-full min-w-0 flex-1">
            <ResizablePanelGroup direction="vertical" autoSaveId="renviel-dock-v2">
            <ResizablePanel id="main" minSize={20} className="min-h-0">
          <div ref={setMainEl} className="relative isolate h-full min-w-0">
          {/* the dot picture in the main area: the start view in full, the chat soft */}
          {!fullPage && !compareView && snow && <SnowBackdrop soft={active ? SNOW_CHAT : 1} start={!active} />}
          {!fullPage && !compareView && !snow && (active ? appearance.bg_chat : appearance.bg_start) && (
            // on the start view the middle steps back, so the greeting and the box read
            <DotBackdrop look={appearance} soft={active ? 0.3 : 1} className={active ? undefined : "start-backdrop"} />
          )}
          {/* Settings, a page of the main area over the chat (owner,
              2026-11-27: it was a dialog). Kept while hidden, so staged edits
              wait for Save or Cancel when a session or another page comes up. */}
          {settingsMounted && settings && (
        <div data-settings-host data-page-over={showSettings || undefined} className={showSettings ? "absolute inset-0 z-20 bg-background" : "hidden"}>
        <Suspense fallback={null}>
        <SettingsModal
          visible={showSettings}
          initialCat={settingsCat}
          mcpServer={settingsMcp}
          activeSessionId={active?.id ?? null}
          settings={settings}
          profiles={profiles}
          sessions={sessions}
          account={account ?? null}
          onLogout={() => {
            // the sign-in screen takes over; Settings would be waiting under it
            // (and its unsaved look goes with it, like every other way out)
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            api.accountLogout().catch((e) => toastError(e));
          }}
          onSignIn={() => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            openLogin();
          }}
          runningTurns={runningIds.size}
          onSignOutProfile={async (id) => {
            // native confirm lists how many sessions use this account
            if (await removeProfile(id, { confirm: true })) toast.success(tt("app.removeProfile.done"));
          }}
          onSave={async (s) => {
            try {
              await saveSettings(s);
              setPreview(null);
              setShowSettings(false);
            setSettingsMounted(false);
              toast.success(tt("app.settings.saved"));
            } catch (e) {
              toast.error(tt("app.err.saveSettings", { error: errorText(e) }));
            }
          }}
          onClearSessions={async () => {
            // before the call, like deleteSession: a stopped turn's `done`
            // must not find queued messages to dispatch
            setQueues({});
            setPausedQueues(new Map());
            const ids = sessionsRef.current.map((x) => x.id);
            for (const id of ids) {
              workflows.stop(id);
              goalRef.current?.sessionDeleted(id);
            }
            try {
              await api.clearAllSessions();
            } catch (e) {
              toast.error(tt("app.err.deleteSession", { error: String(e) }));
              await refreshSessions();
              return;
            }
            for (const id of ids) {
              workflows.dismiss(id);
              stopSessionTerminals(id);
              dropEditorSession(id);
              clearReview(id);
              removeDraft(id);
              forgetProfile(id);
            }
            showSession(null);
            paneStore.reset();
            for (const sid of Object.keys(pendingSwitchesRef.current)) setPendingFor(sid, null);
            await refreshSessions();
            toast.success(tt("app.sessions.cleared"));
          }}
          onClose={() => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
          }}
          onPreview={setPreview}
          onAddAccount={() => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            setSignIn({});
          }}
          onRenameProfile={async (id, label) => {
            try {
              await api.renameProfile(id, label);
              await refreshProfiles();
            } catch (e) {
              toastError(e);
            }
          }}
          onLoginProfile={async (id) => loginProfile(id)}
          onEditEndpoint={(id) => setEndpointFor({ id, isNew: false })}
          onShowTour={() => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            setTourOpen(true);
          }}
          onOpenMcpDirectory={() => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            setShowMcpDir(true);
          }}
          onOpenSession={(id) => {
            setPreview(null);
            setShowSettings(false);
            setSettingsMounted(false);
            selectSession(id);
          }}
        />
        </Suspense>
        </div>
          )}
          {/* a session row dragged from the sidebar: where it would open beside (a pane it replaces) */}
          {splitDrag.hint && (
            <div
              aria-hidden
              data-testid="split-drop"
              className="pointer-events-none absolute inset-y-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-foreground/35 bg-background/80 backdrop-blur-[2px]"
              style={{ left: splitDrag.hint.left + 8, width: Math.max(0, splitDrag.hint.width - 16) }}
            >
              <span className="rounded-full bg-popover px-3 py-1 text-body font-medium text-popover-foreground shadow-sm">
                {tt(splitDrag.hint.replace ? "split.dropHere" : "split.drop")}
              </span>
            </div>
          )}
          {customize ? (
            <Suspense fallback={<div className="h-full bg-background" />}>
            <CustomizePage
              tab={customize.tab}
              view={customize.view}
              entry={customize.entry}
              onNav={(tab, view) => setCustomize({ tab, view })}
              profiles={profiles}
              mcpInstalled={mcpInstalled}
              onInstallMcp={installMcp}
              onRemoveMcp={removeMcp}
              onOpenMcpSettings={() => {
                setSettingsCat("mcp");
                setShowSettings(true);
              }}
              onAddAccount={() => setSignIn({})}
              onClose={() => setCustomize(null)}
            />
            </Suspense>
          ) : compareView ? (
            <ComparePage
              sides={compareSides}
              profiles={profiles}
              runningIds={runningIds}
              onClose={() => setCompareView(null)}
              onKeep={(s) => void keepCompare(s)}
              onOpen={(s) => {
                setCompareView(null);
                void selectSession(s.id);
              }}
              onOpenFile={(s, path) => {
                setCompareView(null);
                showSession(s);
                openEditorFile(s.id, path);
                setView("editor");
              }}
            />
          ) : scheduledOpen ? (
            <AutomationsPage
              ctl={automations}
              extra={<IssueQueueSection ctl={issueQueue} />}
              defaultWorkdir={settings?.default_workdir}
              onClose={() => setScheduledOpen(false)}
              showResults={scheduledResults}
            />
          ) : active && diffsMounted ? (
            <Suspense key="diffs" fallback={<div className="h-full bg-background" />}>
              <AllDiffsPage
                key={active.id}
                session={active}
                jump={diffsJump}
                covered={showSettings}
                dock={{ right: rightShown, bottom: bottomShown }}
                onToggleDock={toggleDockSlot}
                onView={setView}
                onOpenFile={openDiffsFile}
                onAsk={(text) => {
                  // (under what is typed already, a blank line between them)
                  addToDraft(active.id, text);
                  setInsertRequest({ sessionId: active.id, text, nonce: Date.now() });
                  setView("agent");
                }}
                onClose={() => showDiffs(null)}
              />
            </Suspense>
          ) : active && view === "editor" ? (
            <Suspense fallback={<div className="h-full bg-background" />}>
              <EditorView
                session={active}
                view={view}
                onView={setView}
                dock={{ right: rightShown, bottom: bottomShown }}
                onToggleDock={toggleDockSlot}
                onAsk={(text) => {
                  appendDraft(active.id, text);
                  setInsertRequest({ sessionId: active.id, text, nonce: Date.now() });
                  setView("agent");
                }}
              />
            </Suspense>
          ) : active ? (
            withSplit(
            <VisualCodeContext.Provider value={visualCodeHost}>
            <Chat
              sessionMenu={sessionMenu(active)}
              rightPanel={rightShown}
              blocks={
                <OverviewPanel
                  session={active}
                  profiles={profiles}
                  settings={settings}
                  running={runningIds.has(active.id)}
                  visible
                  queued={(queues[active.id] ?? []).length}
                  onOpenPanel={(panel) => setLayout((l) => showPanel(l, panel))}
                  onOpenSettings={(cat) => {
                    setSettingsCat(cat);
                    setShowSettings(true);
                  }}
                  onOpenLink={openLink}
                  onOpenFile={(path) => {
                    openEditorFile(active.id, path);
                    setView("editor");
                  }}
                />
              }
              recap={
                attention.recap?.sid === active.id
                  ? {
                      since: attention.recap.since,
                      pending: attention.approvals.get(active.id)?.size ?? 0,
                      questions: questionsWaiting(attention.approvals.get(active.id)),
                      onDismiss: attention.dismissRecap,
                    }
                  : null
              }
              splitControl={
                <SplitButton
                  panes={panes}
                  suspended={panes.length > shownPanes.length}
                  full={besideFull(panes, shownPanes.length)}
                  open={besidePicker}
                  onOpenChange={setBesidePicker}
                  sessions={sessions}
                  profiles={profiles}
                  activeId={active.id}
                  quietRun={quietRun}
                  onPick={openBeside}
                  onClose={closeSplit}
                />
              }
              findRequest={findRequest}
              jumpRequest={jumpRequest}
              insertRequest={insertRequest}
              view={view}
              onView={setView}
              dock={{ right: rightShown, bottom: bottomShown }}
              onToggleDock={toggleDockSlot}
              onTogglePanel={togglePanelShown}
              onOpenFile={(path) => {
                openEditorFile(active.id, path);
                setView("editor");
              }}
              workflowRun={workflows.runs[active.id] ?? null}
              onResumeAt={setResumeAt}
              onTrustFolder={() => trustSessionFolder(active.id, api.trustFolder, showIfActive)}
              onShowTasks={() => setLayout((l) => showPanel(l, "tasks"))}
              onStopWorkflow={() => workflows.stop(active.id)}
              onFork={(idx) => void forkAt(active.id, idx)}
              onPinMessage={async (idx, pinned) => {
                try {
                  showIfActive(await api.setMessagePinned(active.id, idx, pinned));
                } catch (e) {
                  toastError(e);
                }
              }}
              onSessionOptions={async (web, dirs) => {
                try {
                  showIfActive(await api.setSessionOptions(active.id, web, dirs));
                } catch (e) {
                  toastError(e);
                }
              }}
              forkSourceTitle={
                active.forked_from
                  ? (() => {
                      const src = sessions.find((x) => x.id === active.forked_from);
                      return src ? sessionTitle(src.title) : null;
                    })()
                  : undefined
              }
              onOpenSession={selectSession}
              onCompare={openCompare}
              onOpenCompare={active.compare ? () => setCompareView(active.compare!) : undefined}
              onRename={async (title) => {
                try {
                  showIfActive(await api.renameSession(active.id, title));
                  await refreshSessions();
                } catch (e) {
                  toastError(e);
                }
              }}
              session={active}
              // undo replies after a preview + confirm + restore — the user
              // may have opened another session meanwhile
              onSessionUpdated={showIfActive}
              onSeedSession={(s) => {
                void refreshSessions();
                showSession(s);
              }}
              queued={queues[active.id] ?? []}
              onQueue={(text, atts) => {
                // armed: it starts when this message goes out (the dispatcher), not now
                goalRef.current?.personQueues(active.id);
                enqueue(active.id, text, atts);
              }}
              onRemoveQueued={(id) => dequeue(active.id, id)}
              onEditQueuedStart={(id) => changeQueue(active.id, (items) => beginEdit(items, id))}
              onEditQueued={(id, text) => changeQueue(active.id, (items) => editQueued(items, id, text).items)}
              onEditQueuedCancel={(id) => changeQueue(active.id, (items) => cancelEdit(items, id))}
              onMoveQueued={(id, dir) => changeQueue(active.id, (items) => moveQueued(items, id, dir))}
              queuePaused={pausedQueues.get(active.id) ?? null}
              // a turn that takes mid-way input (lib/steer.ts): a queued message can join it now
              onSteerQueued={
                canSteer({
                  running,
                  provider: profiles.find((x) => x.id === active.profile_id)?.provider,
                  settings,
                })
                  ? (id) => {
                      const sid = active.id;
                      const it = (queues[sid] ?? []).find((m) => m.id === id);
                      if (!it || steeringRef.current.has(id)) return;
                      steeringRef.current.add(id);
                      api
                        .steerTurn(sid, it.text)
                        .then(() => dequeue(sid, id))
                        .catch((e) => toast.error(tt("chat.queue.steerFailed", { error: String(e) })))
                        .finally(() => steeringRef.current.delete(id));
                    }
                  : undefined
              }
              onSendNow={(id) => {
                const sid = active.id;
                // move it to the front; the dispatcher sends it as soon as
                // the session is idle
                changeQueue(sid, (items) => bringToFront(items, id));
                // an explicit "send now" overrides the hold
                setQueuePaused(sid, null);
                // a running turn is stopped first (once: a second stop would
                // kill it hard); the dispatcher follows once it has been persisted
                if (runningRef.current.has(sid) && !sendNowStopRef.current.has(sid)) {
                  sendNowStopRef.current.add(sid);
                  void stop();
                }
              }}
              second={seconds[active.id] ?? null}
              onSecondOpinion={secondOpinion}
              onStopSecond={() => api.stopTurn(`${active.id}::second`).catch(() => {})}
              profiles={profiles}
              profilesLoaded={profilesLoaded}
              running={running}
              pendingSwitch={activePending}
              shortcuts={settings?.shortcuts ?? []}
              onReviewTask={(p) => automations.openEditor(proposalDraft(p, sessionsRef.current.find((x) => x.id === p.session_id) ?? null, profiles, newId()), true)}
              onSend={(text, atts, idx, perm) => send(text, atts, idx, perm, active.id)}
              onOpenSettings={() => {
                setSettingsCat("models");
                setShowSettings(true);
              }}
              onAddAccount={() => setSignIn({})}
              onOpenUsage={openUsage}
              onOpenCustomize={openCustomizeOn}
              mcpServers={settings?.mcp_servers}
              mcpActions={mcpActions}
              onReviewTurn={reviewTurn}
              onStop={stop}
              onSwitch={requestSwitch}
              onSwitchAndRetry={switchAndResend}
              onCancelSwitch={() => setPendingFor(active.id, null)}
              onModelChange={setModel}
              onEffortChange={setEffort}
              settingsModel={defaultModelFor(
                profiles.find((x) => x.id === active.profile_id),
                settings?.models
              )}
              settingsModels={settings?.models}
              permModes={settings?.permissions}
              autoCompact={settings?.auto_compact}
              persistent={persistentAllowed(settings)}
              followUp={settings?.follow_up}
              onSteerText={
                canSteer({ running, provider: profiles.find((x) => x.id === active.profile_id)?.provider, settings })
                  ? (text) => {
                      const sid = active.id;
                      // joins a turn that runs anyway: an armed loop waits for a request of its own
                      goalRef.current?.personQueues(sid);
                      // refused (the turn just ended, a review turn…): queued, nothing is lost
                      api.steerTurn(sid, text).catch((e) => {
                        enqueue(sid, text, []);
                        toast.info(tt("composer.steerQueued", { error: String(e) }));
                      });
                    }
                  : undefined
              }
              onSendAndNew={() =>
                openStartRef.current({
                  workdir: active.worktree ? (active.worktree.origin ?? active.worktree.repo) : active.workdir,
                  profileId: active.profile_id,
                })
              }
              modelFavorites={settings?.model_favorites}
              onFavorites={(next) => {
                const cur = settingsRef.current;
                if (cur) saveSettings({ ...cur, model_favorites: next }).catch((e) => toastError(e));
              }}
              transcriptView={settings?.transcript_view}
              onTranscriptView={(v) => {
                const cur = settingsRef.current;
                if (cur) saveSettings({ ...cur, transcript_view: v }).catch((e) => toastError(e));
              }}
              agentTools={settings?.agent_tools !== false}
              pictures={settings != null && settings.agent_tools !== false && settings.image_gen?.source !== "off"}
              verifyAfterChanges={!!settings?.verify_after_changes}
              memoryOn={settings?.memory_enabled !== false}
              memoryAutoKeep={!!settings?.memory_auto_accept}
              settingsEffort={
                settings?.efforts?.[profiles.find((x) => x.id === active.profile_id)?.provider ?? "codex"] ?? null
              }
              permMode={permModeFor(
                settings,
                profiles.find((x) => x.id === active.profile_id)?.provider ??
                  "codex",
                active
              )}
              onPermChange={async (mode) => {
                if (!settings) return;
                const prov =
                  profiles.find((x) => x.id === active.profile_id)?.provider ??
                  "codex";
                // a session that only reads (a question about somebody else's
                // pull request) goes by the account's mode once one is picked
                // in it; picking what it shows already changes nothing
                if (active.read_only) {
                  if (mode === permModeFor(settings, prov, active)) return;
                  try {
                    showIfActive(await api.setSessionReadOnly(active.id, false));
                  } catch (e) {
                    return void toastError(e);
                  }
                  if (mode === permModeFor(settings, prov)) return;
                }
                const next: Settings = {
                  ...settings,
                  permissions: { ...settings.permissions, [prov]: mode },
                };
                try {
                  await api.updateSettings(next);
                  setSettings(next);
                } catch (e) {
                  toastError(e);
                }
              }}
              onWorkdirChange={async (workdir) => {
                if (!active) return;
                try {
                  showIfActive(await api.setSessionWorkdir(active.id, workdir));
                } catch (e) {
                  toastError(e);
                }
              }}
              onWorktree={async (on) => {
                try {
                  const stamp = worktreeStamp();
                  const s = await withGitConsent(
                    (fp) => api.setSessionWorktree(active.id, on, stamp, fp),
                    confirmDialog,
                  );
                  if (!s) return; // the person declined what the repository would run
                  const moved = sessionOf(s);
                  showIfActive(moved);
                  if (on) showIncluded(s.included);
                  await refreshSessions();
                  // a branch made now gets the setup steps a new worktree gets
                  if (on) worktreeReadyRef.current(moved);
                } catch (e) {
                  toast.error(tt("ws.branch.failed", { error: String(e) }));
                }
              }}
              onOpenLink={openLink}
              windowing={{ kind: "main", open: () => openSessionWindow(active.id) }}
            />
            </VisualCodeContext.Provider>
            )
          ) : !(profilesLoaded && sessionsLoaded && settingsLoaded) ? null : profiles.some((p) => p.account_hint) ? (
            // a signed-in account: the start view (owner, 2026-11-27); without
            // one, Welcome's sign-in card below. Nothing until the first reads
            // are in: "no accounts yet" isn't "no account" (Welcome flashed
            // before every launch's start view), and StartView picks its
            // folder from the sessions and settings once, as it mounts
            <StartView
              onAddAccount={() => setSignIn({})}
              profiles={profiles}
              sessions={sessions}
              settings={settings}
              recentProfileId={recentProfileId}
              prefill={startPrefill}
              onStart={(profileId, workdir, opts) => createSession(profileId, workdir, opts)}
              onPermChange={(prov, mode) => {
                const cur = settingsRef.current;
                if (cur) void saveSettings({ ...cur, permissions: { ...cur.permissions, [prov]: mode } }).catch((e) => toastError(e));
              }}
              onRememberFolder={(dir, profileId) => {
                const cur = settingsRef.current;
                if (cur) void saveSettings({ ...cur, projects: withFolderAccount(cur.projects, dir, profileId) }).catch((e) => toastError(e));
              }}
              onImportTerminal={() => setImportAsk(true)}
              mcpActions={mcpActions}
              brief={brief}
              onBriefOpen={openBrief}
              onBriefGotIt={() => markSeen(brief.items)}
              onFavorites={(next) => {
                const cur = settingsRef.current;
                if (cur) saveSettings({ ...cur, model_favorites: next }).catch((e) => toastError(e));
              }}
            />
          ) : (
            <Welcome
              profiles={profiles}
              sessions={sessions}
              defaultWorkdir={settings?.default_workdir}
              projects={settings?.projects}
              recentProfileId={recentProfileId}
              onCreate={createSession}
              onAddAccount={() => setSignIn({})}
              onSignIn={loginProfile}
              onProfilesRefresh={setProfiles}
            />
          )}
          </div>
            </ResizablePanel>
            {bottomShown && (
              <>
                <ResizableHandle className="hover:bg-ring/40 data-[separator=active]:bg-ring/60" />
                <ResizablePanel id="bottom" defaultSize={bottomSize} minSize={10} maxSize={80} className="min-h-0">
                  <DockSlotView slot="bottom" edge={!rightShown} host={dockHost} onDragStart={dockDrag.begin} />
                </ResizablePanel>
              </>
            )}
            </ResizablePanelGroup>
            </div>
            </div>
            </ResizablePanel>
            {rightShown && (
              <>
                {/* the gap between the cards is the handle */}
                <ResizableHandle className="w-2 bg-transparent after:w-2 hover:bg-transparent data-[separator=active]:bg-transparent" />
                <ResizablePanel id="right" defaultSize={rightSize} minSize={16} maxSize={60} className="min-w-0">
                  <div data-card="side" className="h-full overflow-hidden rounded-xl border border-border bg-background">
                  {rightTop && rightBottom ? (
                    <ResizablePanelGroup direction="vertical" autoSaveId="renviel-dock-r">
                      <ResizablePanel id="right-top" minSize={12} className="min-h-0">
                        <DockSlotView slot="right" top host={dockHost} onDragStart={dockDrag.begin} />
                      </ResizablePanel>
                      <ResizableHandle className="hover:bg-ring/40 data-[separator=active]:bg-ring/60" />
                      <ResizablePanel id="right-bottom" minSize={12} className="min-h-0">
                        <DockSlotView slot="right2" edge host={dockHost} onDragStart={dockDrag.begin} />
                      </ResizablePanel>
                    </ResizablePanelGroup>
                  ) : chooserShown ? (
                    <DockChooser
                      hide={hidePanels}
                      onPick={(p) => {
                        setRightChooser(false);
                        setLayout((l) => showPanel(l.slot[p] === "right" ? l : { ...l, slot: { ...l.slot, [p]: "right" } }, p));
                      }}
                    />
                  ) : (
                    <DockSlotView slot={rightTop ? "right" : "right2"} top host={dockHost} onDragStart={dockDrag.begin} />
                  )}
                  </div>
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>
          </div>
          </InCard.Provider>
          </StripSlots.Provider>
          </div>
          </div>
            </>
          );
          // no authenticated account → nothing usable in the rail and list
          return profiles.some((p) => p.account_hint) ? (
        <Sidebar
          brief={brief.items}
          onBriefOpen={openBrief}
          lio={lio}
          lioMore={briefShown ? brief.items : undefined}
          updateReady={
            upd.info && !upd.snoozed && !upd.auto && (upd.phase === "idle" || upd.phase === "failed" || upd.phase === "installed") ? upd.info.version : null
          }
          updateCard={<UpdateCard />}
          profiles={profiles}
          sessions={sessions}
          activeId={active?.id ?? null}
          beside={panes}
          attention={attention.byId}
          runSessions={runSessions}
          account={account}
          onSignOut={() => api.accountLogout().catch((e) => toastError(e))}
          onSignIn={openLogin}
          onSelect={pickSession}
          windowed={windowed}
          subagents={subagents}
          onOpenWindow={openSessionWindow}
          onOpenBeside={openBeside}
          onRowDragStart={active ? splitDrag.begin : undefined}
          onCreate={createSession}
          onImportTerminal={() => setImportAsk(true)}
          onOpenTerminalChat={openTerminalChat}
          onDelete={deleteSession}
          onArchiveSession={(id, archived) => void archiveSession(id, archived)}
          onMarkUnread={attention.markUnseen}
          onFork={(id, idx) => void forkAt(id, idx)}
          notesAction={notesActionFor}
          runningIds={runningIds}
          onNewSession={(prefill) => openStartRef.current(prefill)}
          onPinSession={pinSession}
          onRenameSession={async (id, title) => {
            try {
              const s = await api.renameSession(id, title);
              setSessions((prev) =>
                prev.map((x) => (x.id === s.id ? { ...x, title: s.title } : x)),
              );
              setActive((a) => (a && a.id === s.id ? { ...a, title: s.title } : a));
            } catch (e) {
              toastError(e);
            }
          }}
          onLogin={loginProfile}
          onAddAccount={() => setSignIn({})}
          onEndpoint={(id, isNew) => setEndpointFor({ id, isNew })}
          onRenameProfile={async (id, label) => {
            try {
              await api.renameProfile(id, label);
              await refreshProfiles();
            } catch (e) {
              toastError(e);
            }
          }}
          onShowUsage={openUsage}
          onDeleteProfile={async (id) => {
            await removeProfile(id, { confirm: true });
          }}
          onOpenSettings={(cat) => {
            setSettingsCat(cat);
            setShowSettings(true);
          }}
          settings={settings}
          onSaveSettings={saveSettings}
          scheduled={{
            open: scheduledOpen && !showSettings,
            unread: automations.unread,
            empty: automations.state.automations.length === 0 && automations.state.runs.length === 0,
            onOpen: openScheduled,
            preview: scheduledPreview,
          }}
          onSearch={() => setPaletteOpen(true)}
          listWidth={parseInt(sidebarW, 10) || LIST_W}
          onOpenCustomize={(tab, view) => {
            // over Settings too: the page that comes up replaces it
            setShowSettings(false);
            setScheduledOpen(false);
            setCustomize({ tab, view });
          }}
          customizeOpen={!!customize && !showSettings}
          page={showSettings ? "settings" : customize ? "customize" : scheduledOpen ? "scheduled" : compareView ? "compare" : null}
          onHome={closePages}
          onResize={(w) => {
            setSidebarW(w);
            localStorage.setItem("renviel-list-w", w);
          }}
        >
          {({ rail, list }) => frame(rail, list)}
        </Sidebar>
          ) : (
            <>
              {frame(null, null)}
              {/* no sidebar without a connected account: a waiting update still
                  has to be seen (the sign-in may be what it fixes) */}
              <UpdateCard className="fixed bottom-4 left-4 z-30 w-64" />
            </>
          );
        })()}
        {floats.map((p) => (
          <FloatWindow
            key={p}
            p={p}
            host={dockHost}
            z={floatOrder.indexOf(p) + 1}
            onFocus={() => setFloatOrder((o) => (o[o.length - 1] === p ? o : [...o.filter((x) => x !== p), p]))}
            onDragStart={dockDrag.begin}
          />
        ))}
      </SidebarProvider>

      <WorkflowDialog
        workflow={wfEdit?.wf ?? null}
        isNew={!!wfEdit?.isNew}
        profiles={profiles}
        current={profiles.find((p) => p.id === active?.profile_id) ?? null}
        onSave={saveWorkflow}
        onDelete={deleteWorkflow}
        onClose={() => setWfEdit(null)}
      />
      <WorkflowRunDialog
        workflow={wfRunAsk}
        onRun={(task) => wfRunAsk && runWorkflow(wfRunAsk, task)}
        onClose={() => setWfRunAsk(null)}
      />
      <AutomationDialog ctl={automations} profiles={profiles} defaultWorkdir={settings?.default_workdir} />
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        sessions={sessions}
        profiles={profiles}
        active={active}
        onSelectSession={pickSession}
        onSwitch={requestSwitch}
        onModelChange={setModel}
        defaultModel={defaultModelFor(
          profiles.find((x) => x.id === active?.profile_id),
          settings?.models
        )}
        onTheme={setTheme}
        onOpenSettings={() => setShowSettings(true)}
        onFind={(sessionId, query) => {
          // the find bar lives in the chat: every page over it goes, also when
          // the hit is in the session already behind the page
          closePages();
          // the editor holds no chat to find in
          setView("agent");
          if (activeRef.current?.id !== sessionId) selectSession(sessionId);
          setFindRequest({ sessionId, query, nonce: Date.now() });
        }}
        // a page over the chat shows neither view: its entry leads to the editor
        view={fullPage || diffsShown ? "agent" : view}
        onAllDiffs={() => {
          const a = activeRef.current;
          if (!a) return;
          closePages();
          showDiffs(a.id);
        }}
        onView={(v) => {
          leavePage();
          setView(v);
        }}
        onTogglePanel={(panel) => {
          if (leavePage() && isVisible(layoutRef.current, panel, hideRef.current)) return;
          togglePanelShown(panel);
        }}
        hiddenPanels={hidePanels}
        workflows={settings?.workflows ?? []}
        onRunWorkflow={requestWorkflow}
        onCompare={openCompare}
        onImportTerminal={() => setImportAsk(true)}
        onIssues={() => setIssuesOpen(true)}
        onPullRequests={() => setPrInboxOpen(true)}
        onLinear={() => setLinearOpen(true)}
        openTargets={openTargets}
        onOpenIn={(tg) => active && void openIn(active.workdir, tg)}
        quickActions={settings?.quick_actions ?? []}
        onRunAction={(a) => runAction(a)}
        onNewAutomation={() => automations.openEditor()}
        onAutomationsInbox={openScheduled}
        automationsUnread={automations.unread}
        onNextAttention={() => nextAttentionRef.current()}
        keybindings={settings?.keybindings}
        quietRun={quietRun}
        onOpenWindow={active ? () => openSessionWindow(active.id) : undefined}
        onOpenBeside={active && !besideFull(panes, shownPanes.length) ? openBesidePicker : undefined}
        onCloseSplit={panes.length ? closeSplit : undefined}
        suggestNotes={active ? notesActionFor(active) : undefined}
      />
      <ImportSessionsDialog
        open={importAsk}
        onOpenChange={setImportAsk}
        profiles={profiles}
        language={settings?.language}
        onImported={(s) => void refreshSessions().then(() => showSession(s))}
        onOpenSession={(id) => selectSession(id)}
      />
      <DeviceAsk
        request={devAsks[0] ?? null}
        sessionTitle={sessionTitle(sessions.find((x) => x.id === devAsks[0]?.session_id)?.title)}
        onAnswer={answerDev}
      />
      <ComputerUseAsk
        request={cuAsks[0] ?? null}
        sessionTitle={sessionTitle(sessions.find((x) => x.id === cuAsks[0]?.session_id)?.title)}
        onAnswer={answerCu}
      />
      <PrInboxDialog
        open={prInboxOpen && !!active}
        onOpenChange={setPrInboxOpen}
        sessionId={active?.id ?? null}
        account={profiles.find((p) => p.id === active?.profile_id) ?? null}
        onAsk={async (question, pr, repo, still) => {
          const a = activeRef.current;
          if (!a) return false;
          try {
            const threads = await api.prInboxThreads(a.id, repo, pr.number).then((r) => r.threads, () => null);
            const file = await api.saveAttachment(prFileName({ repo, number: pr.number }), textBase64(prFile(pr, repo, threads)));
            // in the repository's own checkout, else in a folder of its own:
            // the open project may be another repository
            const dir = pr.here ? (a.worktree ? (a.worktree.origin ?? a.worktree.repo) : a.workdir) : await api.scratchFolder();
            // the person went on to another pull request meanwhile, or closed
            // the window: it starts behind what they are looking at
            const here = still();
            // closed first: the new session on screen would read the list again
            if (here) setPrInboxOpen(false);
            const s = await createSession(a.profile_id, dir, { title: askTitle(pr), send: askText(question, { repo, number: pr.number }), attachments: [file], readOnly: true, background: !here });
            if (!s && here) setPrInboxOpen(true);
            return !!s;
          } catch (e) {
            toast.error(tt("pri.ask.failed", { error: String(e) }));
            return false;
          }
        }}
        onWork={(head, pr) => {
          const a = activeRef.current;
          if (!a) return;
          // from the repository's own checkout, like a session from an issue
          const from = a.worktree ? (a.worktree.origin ?? a.worktree.repo) : a.workdir;
          setPrInboxOpen(false);
          // a fork's pull request is someone else's code: none of the
          // person's `.worktreeinclude` files go into its folder and no setup
          // action runs there by itself; one notice names what was skipped
          // and offers it
          const cross = pr.cross;
          void createSession(a.profile_id, from, {
            worktree: true,
            name: `pr-${pr.number}`,
            title: `PR #${pr.number} ${pr.title}`.slice(0, 80),
            // pinned to the commit GitHub named: a ref moved since the check,
            // or a replace ref, can't change what the folder starts from
            choice: { base: head.base, pin: head.oid, include: !cross },
            setup: !cross,
          }).then(async (s) => {
            if (!s || !cross) return;
            const cmd = worktreeSetup(settingsRef.current?.quick_actions ?? []);
            const files = await api.worktreeIncludeLines(s.id).catch(() => [] as string[]);
            const n = forkSkipped(cmd, files);
            if (!n) return;
            toast.info(tt("pri.forkSkipped.title"), {
              description: n,
              duration: 30_000,
              action: {
                label: tt("pri.forkSkipped.run"),
                onClick: () => {
                  if (files.length) void api.worktreeIncludeNow(s.id).then(showIncluded).catch((e) => toastError(e));
                  if (cmd) worktreeReadyRef.current(s);
                },
              },
            });
          });
        }}
      />
      <IssuesDialog
        open={issuesOpen && !!active}
        onOpenChange={setIssuesOpen}
        sessionId={active?.id ?? null}
        onFill={fillFromIssue}
        onBranch={startFromIssue}
        onQueue={(rows) => active && issueQueue.openDialog(rows, queueWorkdir(active))}
      />
      <LinearDialog
        open={linearOpen && !!active}
        onOpenChange={setLinearOpen}
        onFill={(prompt, issue) => {
          const a = activeRef.current;
          if (!a) return;
          addToDraft(a.id, prompt);
          setLinearOpen(false);
          toast.success(tt("ws.linear.added", { id: issue.identifier }));
          // the editor has no composer: back to the chat, caret in the message
          if (viewRef.current === "editor" || diffsRef.current) {
            setView("agent");
            setInsertRequest({ sessionId: a.id, text: "", nonce: Date.now() });
          }
        }}
      />
      <IssueQueueDialog
        ctl={issueQueue}
        onStarted={() => {
          setIssuesOpen(false);
          // where the queue's progress shows
          openScheduled();
        }}
      />
      <CompareDialog
        open={compareAsk && !!active}
        onOpenChange={setCompareAsk}
        profiles={profiles}
        current={profiles.find((x) => x.id === active?.profile_id) ?? null}
        initialTask=""
        onStart={(sides, task) => void startCompare(sides, task)}
      />
      {/* the in-app browser's native pane covers the right side, toasts
        included — they move left while it's shown; a modal dialog's footer
        buttons stay clear: toasts go to the top meanwhile; over Settings
        they stop above its Cancel and Save */}
      <Toaster
        position={toasterPlace({
          modal: modalOpen,
          browserRight: !!browserUrl && isVisible(layout, "browser", hidePanels) && layout.slot.browser !== "bottom",
        })}
        lift={toasterLift(showSettings)}
      />
      <SignInDialog
        request={signIn}
        profiles={profiles}
        sessions={sessions}
        billing={!!settings?.allow_api_billing}
        onAllowBilling={async () => {
          if (settingsRef.current) await saveSettings({ ...settingsRef.current, allow_api_billing: true });
        }}
        onAddProfile={addProfile}
        onRefresh={refreshProfiles}
        onEndpoint={(id, isNew) => setEndpointFor({ id, isNew })}
        onClose={() => setSignIn(null)}
      />
      <WhatsNewDialog />
      <WhatsNewTour />
      <LaunchUpdate />
      <RelaunchCover />
      <EndpointDialog
        profile={(endpointFor && profiles.find((x) => x.id === endpointFor.id)) || null}
        isNew={endpointFor?.isNew ?? false}
        onClose={() => {
          const f = endpointFor;
          setEndpointFor(null);
          // a form that was never saved leaves no empty account behind
          if (f?.isNew) void api.deleteProfile(f.id).catch(() => {}).then(() => refreshProfiles());
        }}
        onDone={() => {
          setEndpointFor(null);
          void refreshProfiles();
        }}
      />
      {/* first run: no session yet and the tour not seen */}
      {settings && (tourOpen || (!settings.onboarded && sessionsLoaded && sessions.length === 0)) && (
        <Onboarding
          paletteKey={bindingLabel(settings.keybindings, "palette")}
          profiles={profiles}
          defaultWorkdir={settings.default_workdir}
          onProfilesRefresh={setProfiles}
          sessions={sessions}
          onSignIn={(provider) => setSignIn({ provider })}
          inList={listedDirs(settings.projects)}
          onDone={({ workdir, projects, startWith, startIn }) => {
            setTourOpen(false);
            const cur = settingsRef.current;
            if (cur && (!cur.onboarded || workdir || projects.length)) {
              saveSettings({
                ...cur,
                onboarded: true,
                ...(workdir ? { default_workdir: workdir } : {}),
                ...(projects.length ? { projects: withListed(cur.projects, projects) } : {}),
              })
                .then(() => projects.length && toast.success(projects.length === 1 ? tt("onboard.p.added.one") : tt("onboard.p.added", { n: projects.length })))
                .catch((e) => toastError(e));
            }
            const dir = startIn ?? cur?.default_workdir;
            if (startWith && dir) void createSession(startWith, dir);
          }}
        />
      )}
      {/* the sign-in screen, only when asked for: an account is optional and
          the app works the same without one */}
      {ACCOUNTS_ENABLED && loginOpen && !account && (
        <LoginLayer error={authError} onAttempt={() => setAuthError(null)} onClose={() => setLoginOpen(false)} />
      )}
    </SnowContext.Provider>
    </ThemeProvider>
    </DiffReviewContext.Provider>
    </VerifyProvider>
    </LangContext.Provider>
  );
}
