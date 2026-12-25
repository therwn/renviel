import { useEffect, useMemo, useState } from "react";
import type { MainView } from "./ViewSwitch";
import type { PanelId } from "@/lib/layout";
import type { Workflow } from "@/lib/workflows";
import { PANEL_META } from "./Dock";
import {
  AppWindow,
  ArrowLeftRight,
  Brain,
  BellDot,
  CalendarClock,
  CircleDot,
  GitPullRequest,
  SquareKanban,
  Code2,
  Files,
  Columns2,
  History,
  Cpu,
  MessageSquare,
  MessagesSquare,
  Play,
  Workflow as WorkflowIcon,
  Monitor,
  Moon,
  Settings as SettingsIcon,
  Check,
  SquareTerminal,
  Sun,
  TextSearch,
  X,
} from "lucide-react";
import { api, ModelInfo, OpenTarget, Profile, Provider, QuickAction, SearchHit, Session, SessionSummary } from "../api";
import { actionLabel } from "@/lib/quick-actions";
import { providerSpec } from "../providers";
import { effortOptionsFor, shownModel, useConfiguredModel, watchModels } from "@/lib/models";
import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { ProviderLogo } from "./Sidebar";
import { currentLang, useT, type I18nKey } from "../i18n";
import { sessionTitle } from "@/lib/session-title";
import { foldCase, foldIncludes } from "@/lib/search";
import { findInChatPlacement, paletteSessions } from "@/lib/palette";
import { lastActivity, shortAgo } from "@/lib/session-row";
import { baseName } from "@/lib/platform";
import { bindingLabel } from "@/lib/keybindings";
import { accountLine, uniqueAccountName } from "@/lib/account-name";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sessions: SessionSummary[];
  profiles: Profile[];
  active: Session | null;
  onSelectSession: (id: string) => void;
  onSwitch: (profileId: string) => void;
  /** same path as the composer picker: `efforts` = what the new model accepts */
  onModelChange: (model: string | null, efforts?: string[]) => void;
  /** Settings → Models default for the active session's provider */
  defaultModel?: string | null;
  onTheme: (t: "dark" | "light" | "system") => void;
  onOpenSettings: () => void;
  /** open the session and its in-chat search bar prefilled with `query` */
  onFind: (sessionId: string, query: string) => void;
  /** agent ⇄ editor, tool panels and workflows (only with a session open) */
  view?: MainView;
  onView?: (v: MainView) => void;
  /** every changed file's diff on one page (AllDiffs.tsx) */
  onAllDiffs?: () => void;
  onTogglePanel?: (p: PanelId) => void;
  /** panels that can't show now: the browser without a page isn't offered */
  hiddenPanels?: PanelId[];
  workflows?: Workflow[];
  onRunWorkflow?: (wf: Workflow) => void;
  /** the same task on two providers, each in its own worktree */
  onCompare?: () => void;
  /** bring a conversation started in a terminal into Renviel */
  onImportTerminal?: () => void;
  /** GitHub issues → the message or a session of its own */
  onIssues?: () => void;
  /** the pull-request inbox (PrInbox.tsx) */
  onPullRequests?: () => void;
  /** Linear issues → the message */
  onLinear?: () => void;
  /** the installed editors / terminals: "Open folder in …" (open_in.rs) */
  openTargets?: OpenTarget[];
  onOpenIn?: (target: OpenTarget) => void;
  /** quick actions (Settings → Shortcuts), run in a new terminal */
  quickActions?: QuickAction[];
  onRunAction?: (a: QuickAction) => void;
  /** automations: the editor, and the inbox with its unread count */
  onNewAutomation?: () => void;
  onAutomationsInbox?: () => void;
  automationsUnread?: number;
  /** ⌥⌘A / Ctrl+Alt+A: the next session that needs the person */
  onNextAttention?: () => void;
  /** the app's shortcuts the person moved (lib/keybindings.ts): the hints follow them */
  keybindings?: Record<string, string>;
  /** a scheduled task's or the issue queue's run session that wants no look:
   *  kept out of "Recent sessions" (still found when typed) */
  quietRun?: (sessionId: string) => boolean;
  /** the session on screen, in a window of its own */
  onOpenWindow?: () => void;
  /** the chat header's "open beside" picker (SplitButton.tsx), and closing
   *  the side-by-side view while there is one */
  onOpenBeside?: () => void;
  onCloseSplit?: () => void;
  /** "Suggest notes from this session" for the session on screen
   *  (lib/suggest-notes.ts); `why` = why it can't run now, shown instead */
  suggestNotes?: { run: () => void; why: I18nKey | null };
}

/** the palette's list: its content's height, at most the list's own max.
 *  Plain layout (with CommandDialog's flex column, ui/command.tsx), never
 *  cmdk's measured --cmdk-list-height, which is written from a
 *  requestAnimationFrame a window in the background doesn't run */
const PALETTE_LIST = "h-auto max-h-[300px]";
/** the row cmdk has selected in the palette */
const SELECTED_ROW = '[cmdk-list] [cmdk-item][data-selected="true"]';

const THEME_KEY: Record<"dark" | "light" | "system", I18nKey> = {
  dark: "palette.theme.dark",
  light: "palette.theme.light",
  system: "palette.theme.system",
};

/** what else a panel is called: English always, the person's language from the locale */
const PANEL_WORDS_EN: Partial<Record<PanelId, string>> = {
  device: "device phone simulator emulator android ios iphone screen",
  browser: "browser web page site preview",
};
const PANEL_WORDS: Partial<Record<PanelId, I18nKey>> = {
  device: "ws.palette.words.device",
  browser: "ws.palette.words.browser",
};

export default function CommandPalette(p: Props) {
  const tr = useT();
  const provider: Provider =
    p.profiles.find((x) => x.id === p.active?.profile_id)?.provider ?? "codex";
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  // the text the message search last answered for: until it is the one typed,
  // the messages are still being searched
  const [searched, setSearched] = useState("");
  const searching = !!q.trim() && searched !== q.trim();

  // the active session's account catalog (shared cache with the composer —
  // a listing spawns the CLI); a list only shows for the provider + account
  // it was fetched for, a late one for another session is dropped
  const profileId = p.active?.profile_id ?? null;
  const modelsKey = `${provider}\n${profileId}`;
  const [loaded, setLoaded] = useState<{ key: string; list: ModelInfo[] } | null>(null);
  const models = loaded?.key === modelsKey ? loaded.list : null;
  useEffect(() => {
    if (!p.open || !profileId) return;
    return watchModels(provider, profileId, (list) => setLoaded({ key: modelsKey, list }));
    // modelsKey already covers provider + profile id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open, modelsKey]);

  // full-text search over persisted messages — debounced backend call
  useEffect(() => {
    const t = q.trim();
    if (!t) {
      setHits([]);
      setSearched("");
      return;
    }
    // a slow earlier search must not overwrite the results of a newer query
    let stale = false;
    const id = setTimeout(() => {
      api
        .searchMessages(t)
        .catch(() => [])
        .then((h) => {
          if (stale) return;
          setHits(h);
          setSearched(t);
        });
    }, 150);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [q]);

  useEffect(() => {
    if (!p.open) {
      setQ("");
      setHits([]);
    }
  }, [p.open]);

  // the message hits arrive late, between the groups: the row cmdk keeps
  // selected could be pushed below the list's edge and cut off there
  useEffect(() => {
    if (!p.open || !hits.length) return;
    const id = requestAnimationFrame(() => document.querySelector(SELECTED_ROW)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(id);
  }, [hits, p.open]);

  const run = (fn: () => void) => () => {
    p.onOpenChange(false);
    fn();
  };

  // manual filtering — cmdk's shouldFilter is off so backend content hits and
  // static items share one consistent scoring rule
  // Turkish-safe fold (İstanbul ↔ istanbul, IŞIK ↔ ışık), same as ⌘F and
  // the backend message search
  const ql = foldCase(q.trim());
  const match = (s: string) => !ql || foldIncludes(s, ql);
  // signed-in accounts only, like the account menu: a never-finished
  // sign-in would take the next turn to a CLI that isn't logged in
  const others = useMemo(
    () => p.profiles.filter((x) => x.id !== p.active?.profile_id && x.account_hint),
    [p.profiles, p.active?.profile_id]
  );
  // empty: the most recently active few ("Recent sessions"); typed: all of them
  const sessHits = useMemo(
    () =>
      paletteSessions(
        p.sessions,
        ql,
        (s) => match(`session ${tr("palette.sessions")} ${sessionTitle(s.title, tr)} ${s.title} ${s.id} ${baseName(s.workdir)}`),
        p.active?.id ?? null,
        (s) => !!p.quietRun?.(s.id)
      ),
    // match reads ql
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.sessions, ql, tr, p.active?.id, p.quietRun]
  );
  const now = Date.now();
  const lang = currentLang();
  const profHits = others.filter((pr) =>
    match(
      `switch ${tr("palette.switchProfile")} ${pr.label} ${pr.provider} ${pr.account_hint ?? ""}`
    )
  );
  // a CLI without a model flag offers no model rows (none now; the spec says)
  const pickable = providerSpec(provider).model ? (models ?? []) : [];
  const modelHits = pickable.filter((m) =>
    match(`model ${tr("palette.changeModel")} ${m.slug} ${m.display_name}`)
  );
  // no "back to the default" entry: a model is always a concrete one (no
  // "Auto", like the composer's picker)
  // same rule as the composer: the session effort must fit the new model
  const pickModel = (slug: string) =>
    p.onModelChange(slug, models ? effortOptionsFor(provider, models, slug) : undefined);
  // the model in use (the session's, the Settings default, else what the CLI
  // runs: its listing's mark or what its last turn ran; none = no tick)
  const configured = useConfiguredModel(p.active?.id, p.active?.profile_id, p.active?.workdir);
  const inUse = shownModel(p.active?.model ?? p.defaultModel ?? null, models, p.active?.last_model, configured);
  // the order Settings → Appearance shows them in
  const themeHits = (["light", "dark", "system"] as const).filter((t) =>
    match(`theme ${t} ${tr("palette.theme")} ${tr(THEME_KEY[t])}`)
  );
  const showSettings = match(`settings ${tr("palette.settings")}`);
  // the next session that needs you (no session needed either)
  const showNext =
    !!p.onNextAttention && match(`next attention needs you unread waiting jump go ${tr("attn.palette.next")}`);
  // automations (they need no session): make one, open the inbox
  const autoHits = [
    p.onNewAutomation && { key: "automation-new", label: tr("auto.palette.new"), run: p.onNewAutomation },
    p.onAutomationsInbox && {
      key: "automation-inbox",
      label: p.automationsUnread ? tr("auto.palette.inboxNew", { n: p.automationsUnread }) : tr("auto.palette.inbox"),
      run: p.onAutomationsInbox,
    },
  ].filter((x): x is { key: string; label: string; run: () => void } => !!x && match(`automation automations schedule inbox cron ${tr("auto.title")} ${x.label}`));
  // the workspace: view switch, tool panels, saved workflows
  const wsActions = p.active
    ? ([
        p.onView && {
          key: "view",
          icon: p.view === "editor" ? MessagesSquare : Code2,
          label: p.view === "editor" ? tr("ws.palette.toAgent") : tr("ws.palette.toEditor"),
          words: "view editor agent code",
          run: () => p.onView!(p.view === "editor" ? "agent" : "editor"),
        },
        p.onAllDiffs && {
          key: "all-diffs",
          icon: Files,
          label: tr("diffs.palette"),
          words: "all diffs changes review files farklar degisiklikler değişiklikler",
          run: p.onAllDiffs,
        },
        // every side panel (the browser only while it has a page: without one
        // it has nothing to show), found by its name and a few words in both
        // languages ("telefon", "simulator" reach the Device panel)
        ...(["files", "terminal", "tasks", "changes", "history", "browser", "device"] as const)
          // (Files hidden by the editor still toggles its explorer)
          .filter((panel) => panel !== "browser" || !p.hiddenPanels?.includes(panel))
          .map(
            (panel) =>
              p.onTogglePanel && {
                key: `panel-${panel}`,
                icon: PANEL_META[panel].icon,
                label: tr("ws.palette.togglePanel", { name: tr(PANEL_META[panel].label) }),
                words: `panel toggle ${panel} ${PANEL_WORDS[panel] ? `${PANEL_WORDS_EN[panel]} ${tr(PANEL_WORDS[panel])}` : ""}`,
                run: () => p.onTogglePanel!(panel),
              }
          ),
        p.onOpenWindow && {
          key: "open-window",
          icon: AppWindow,
          label: tr("sw.palette.open"),
          words: "window open new separate own screen monitor session",
          run: p.onOpenWindow,
        },
        p.onOpenBeside && {
          key: "split-open",
          icon: Columns2,
          label: tr("split.palette.open"),
          words: "split side by side beside two sessions pane columns",
          // while one is open ⌘D closes it: the key belongs to that entry then
          shortcut: p.onCloseSplit ? undefined : bindingLabel(p.keybindings, "split") || undefined,
          run: p.onOpenBeside,
        },
        p.onCloseSplit && {
          key: "split-close",
          icon: X,
          label: tr("split.palette.close"),
          words: "split side by side close one session pane",
          shortcut: bindingLabel(p.keybindings, "split") || undefined,
          run: p.onCloseSplit,
        },
        p.suggestNotes && {
          key: "suggest-notes",
          icon: Brain,
          label: tr("notes.action"),
          words: `notes memory remember learn propose suggest ${tr("notes.words")}`,
          why: p.suggestNotes.why,
          run: p.suggestNotes.run,
        },
        p.onCompare && {
          key: "compare",
          icon: Columns2,
          label: tr("ws.compare.palette"),
          words: "compare two providers best of worktree",
          run: p.onCompare,
        },
        p.onImportTerminal && {
          key: "import-terminal",
          icon: History,
          label: tr("ws.import.palette"),
          words: "import terminal session continue resume claude codex cli",
          run: p.onImportTerminal,
        },
        p.onIssues && {
          key: "issues",
          icon: CircleDot,
          label: tr("ws.issue.palette"),
          words: "github gitlab issue start from gh glab task branch",
          run: p.onIssues,
        },
        p.onPullRequests && {
          key: "pull-requests",
          icon: GitPullRequest,
          label: tr("pri.palette"),
          words: "pull request pr review inbox github approve",
          run: p.onPullRequests,
        },
        p.onLinear && {
          key: "linear",
          icon: SquareKanban,
          label: tr("ws.linear.palette"),
          words: "linear issue start from task ticket",
          run: p.onLinear,
        },
        ...(p.openTargets ?? []).map(
          (tg) =>
            p.onOpenIn && {
              key: `open-${tg.id}`,
              icon: tg.id === "terminal" ? SquareTerminal : AppWindow,
              label: tr("ws.open.folderIn", { name: tg.name }),
              words: `open folder in editor ide terminal ${tg.id} ${tg.name}`,
              run: () => p.onOpenIn!(tg),
            }
        ),
        ...(p.quickActions ?? []).map(
          (a, i) =>
            p.onRunAction && {
              key: `qa-${i}`,
              icon: Play,
              label: tr("ws.qa.palette", { name: actionLabel(a) }),
              words: `run quick action terminal ${a.command}`,
              run: () => p.onRunAction!(a),
            }
        ),
        ...(p.workflows ?? []).map(
          (wf) =>
            p.onRunWorkflow && {
              key: `wf-${wf.id}`,
              icon: WorkflowIcon,
              label: tr("ws.palette.runWorkflow", { name: wf.name }),
              words: "workflow run",
              run: () => p.onRunWorkflow!(wf),
            }
        ),
      ].filter(Boolean) as { key: string; icon: typeof Code2; label: string; words: string; shortcut?: string; why?: I18nKey | null; run: () => void }[])
    : [];
  const wsHits = wsActions.filter((a) => match(`${a.words} ${a.label}`));
  // everything but the message hits (they arrive late: see findInChatPlacement)
  const otherMatches =
    sessHits.length +
    (p.active ? profHits.length + modelHits.length : 0) +
    themeHits.length +
    wsHits.length +
    (showSettings ? 1 : 0) +
    (showNext ? 1 : 0) +
    autoHits.length;
  const findPlace = findInChatPlacement(ql, otherMatches);
  const findItem = p.active && (
    <CommandGroup>
      <CommandItem
        value="find-in-chat"
        onSelect={run(() => p.onFind(p.active!.id, q.trim()))}
      >
        <TextSearch />
        <span className="flex-1 truncate">
          {q.trim()
            ? tr("palette.findInChatQuery", { q: q.trim() })
            : tr("palette.findInChat")}
        </span>
        <CommandShortcut>{/Mac/i.test(navigator.platform) ? "⌘F" : "Ctrl+F"}</CommandShortcut>
      </CommandItem>
    </CommandGroup>
  );
  const nothing =
    !p.active &&
    !sessHits.length &&
    !profHits.length &&
    !modelHits.length &&
    !themeHits.length &&
    !wsHits.length &&
    !showSettings &&
    !showNext &&
    !autoHits.length &&
    !hits.length;

  return (
    <CommandDialog
      open={p.open}
      onOpenChange={p.onOpenChange}
      shouldFilter={false}
      title={tr("palette.title")}
      description={tr("palette.placeholder")}
    >
      <CommandInput
        placeholder={tr("palette.placeholder")}
        value={q}
        onValueChange={setQ}
      />
      {/* as tall as what it holds, up to its max, so rows that arrive late
          (the message hits) grow it instead of hiding under its edge */}
      <CommandList className={PALETTE_LIST}>
        {nothing && (
          <div className="py-6 text-center text-body text-muted-foreground">
            {tr(searching ? "palette.searching" : "palette.noResults")}
          </div>
        )}

        {findPlace === "first" && findItem}

        {sessHits.length > 0 && (
          <CommandGroup heading={tr(ql ? "palette.sessions" : "palette.recent")}>
            {sessHits.map((s) => {
              const owner = p.profiles.find((x) => x.id === s.profile_id);
              const account = owner ? uniqueAccountName(owner, p.profiles) : undefined;
              return (
                <CommandItem
                  key={s.id}
                  value={`session-${s.id}`}
                  onSelect={run(() => p.onSelectSession(s.id))}
                >
                  <MessageSquare />
                  <span className="min-w-0 flex-1 truncate">
                    {sessionTitle(s.title, tr)}
                    {/* the folder tells two sessions of one name apart */}
                    <span className="ml-1.5 text-caption text-muted-foreground">{baseName(s.workdir)}</span>
                  </span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {account ? `${account} · ` : ""}
                    <span className="tabular-nums">{shortAgo(lastActivity(s), now, lang)}</span>
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}

        {hits.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("palette.messages")}>
              {hits.map((h, i) => (
                <CommandItem
                  key={`msg-${h.session_id}-${i}`}
                  value={`msg-${h.session_id}-${i}`}
                  onSelect={run(() => p.onFind(h.session_id, q.trim()))}
                >
                  <MessageSquare className="opacity-60" />
                  <span className="min-w-0 flex-1 truncate">
                    {h.snippet}
                    <span className="ml-1.5 text-caption text-muted-foreground">
                      {h.title}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {p.active && (profHits.length > 0 || modelHits.length > 0) && (
          <>
            {profHits.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading={tr("palette.switchProfile")}>
                  {profHits.map((pr) => (
                    <CommandItem
                      key={pr.id}
                      value={`switch-${pr.id}`}
                      onSelect={run(() => p.onSwitch(pr.id))}
                    >
                      <ArrowLeftRight />
                      <ProviderLogo provider={pr.provider} />
                      <span className="flex-1 truncate" title={accountLine(pr, p.profiles)}>{uniqueAccountName(pr, p.profiles)}</span>
                      {/* an id, English: Turkish casing would make "pi" Pİ */}
                      <span lang="en" className="text-caption uppercase text-muted-foreground">
                        {pr.provider}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}

            {(modelHits.length > 0) && (
              <>
                <CommandSeparator />
                <CommandGroup heading={tr("palette.changeModel")}>
                  {modelHits.map((m) => (
                    <CommandItem
                      key={m.slug}
                      value={`model-${m.slug}`}
                      onSelect={run(() => pickModel(m.slug))}
                    >
                      <Cpu />
                      {m.display_name}
                      <span className="text-caption text-muted-foreground">
                        {m.slug}
                      </span>
                      {m.slug === inUse && <Check className="ml-auto size-3.5 text-ring" />}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </>
        )}

        {themeHits.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("palette.theme")}>
              {themeHits.map((t) => (
                <CommandItem
                  key={t}
                  value={`theme-${t}`}
                  onSelect={run(() => p.onTheme(t))}
                >
                  {t === "dark" ? (
                    <Moon />
                  ) : t === "light" ? (
                    <Sun />
                  ) : (
                    <Monitor />
                  )}
                  {tr(THEME_KEY[t])}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {wsHits.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("ws.palette.workspace")}>
              {wsHits.map((a) => (
                // one that can't run now says why in its place (a disabled
                // item takes no pointer, so no hover)
                <CommandItem key={a.key} value={a.key} onSelect={run(a.run)} disabled={!!a.why}>
                  <a.icon /> <span className="min-w-0 truncate">{a.label}</span>
                  {a.why && <span className="ml-auto truncate pl-3 text-label text-muted-foreground">{tr(a.why)}</span>}
                  {a.shortcut && <CommandShortcut>{a.shortcut}</CommandShortcut>}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {showNext && (
          <>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem value="next-attention" onSelect={run(p.onNextAttention!)}>
                <BellDot />
                <span className="flex-1 truncate">{tr("attn.palette.next")}</span>
                <CommandShortcut>{bindingLabel(p.keybindings, "nextAttention")}</CommandShortcut>
              </CommandItem>
            </CommandGroup>
          </>
        )}

        {autoHits.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("auto.title")}>
              {autoHits.map((a) => (
                <CommandItem key={a.key} value={a.key} onSelect={run(a.run)}>
                  <CalendarClock /> {a.label}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}

        {showSettings && (
          <>
            <CommandSeparator />
            <CommandGroup heading={tr("palette.app")}>
              <CommandItem value="settings" onSelect={run(p.onOpenSettings)}>
                <SettingsIcon /> {tr("palette.settings")}
              </CommandItem>
            </CommandGroup>
          </>
        )}

        {findPlace === "last" && (
          <>
            <CommandSeparator />
            {findItem}
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
