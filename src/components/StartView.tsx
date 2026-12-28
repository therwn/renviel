import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { PermMenu } from "./PermMenu";
import {
  ArrowUp,
  Bug,
  Check,
  FlaskConical,
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Link2,
  ListChecks,
  Package,
  Paperclip,
  Plus,
  SquareDashed,
  SquareTerminal,
  TriangleAlert,
  UserRound,
  BookOpen,
  Plug,
} from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { api, pickDir, pickFiles, type ClaudeCommand, type ModelInfo, type Profile, type Provider, type Session, type SessionSummary, type Settings } from "../api";
import { providerSpec } from "../providers";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { COMPOSER_FRAME, COMPOSER_LINE, COMPOSER_ROW, LINE_CHIP, LINE_LEFT, ROUND_BUTTON, SendButton } from "./ComposerFrame";
import { MicButton } from "./MicButton";
import { useDictation } from "@/hooks/useDictation";
import { enterKey } from "@/lib/ime";
import { isMod, modKey, baseName } from "@/lib/platform";
import { defaultModelFor, persistentAllowed, toggleFavorite, useModelsVersion, watchModels } from "@/lib/models";
import { dirKey, folderAccount, sameDir, welcomeAccount } from "@/lib/folder-account";
import { recentFolders } from "@/lib/new-session";
import { mentionToken } from "@/lib/mention";
import { isBuiltinCommand } from "@/lib/slash-commands";
import { personOptions, type WorktreeOptions } from "@/lib/worktree-options";
import { McpLogo } from "../mcp-logos";
import { AccountModelPicker } from "./AccountModelPicker";
import { NO_CHOICE, WorktreeOptionsFields, type WorktreeChoice } from "./WorktreeOptions";
import { BriefPill, HelloFace } from "./BriefPill";
import { useMyLook } from "./MyAvatar";
import { SnowCap } from "./SnowCap";
import { claudeCommandDesc, ComposerAttachment, fileRow, keepImages, keepPasted, mentionFragment, slashFragment, SuggestList, type SuggestItem } from "./ComposerParts";
import { mayOffer, onMemory } from "@/lib/agent-memory";
import type { BriefTarget } from "@/lib/brief";
import type { Brief } from "../hooks/useBrief";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// The start view (owner, 2026-11-27, approved design): a new
// session begins in the message box, not in a dialog. A greeting, the box
// (the + menu, Start), the line under it (the provider's permission mode, the
// folder, "On its own branch", the account's MCP servers, the composer's own
// account and model picker) and a few starting points. The last folder and
// that folder's account come ready, so most of the time typing and Enter is
// all. Enter starts, ⌘Enter / Ctrl+Enter starts in the background (a first
// message is needed for that), Shift+Enter is a new line.

/** what a door into the start view fills in (a renviel://new link, ⌘⌥Enter in
 *  a chat, a folder's "New session" / "New session on its own branch") */
export interface StartPrefill {
  workdir?: string | null;
  profileId?: string | null;
  worktree?: boolean;
  /** a link's prompt: it goes into the box, the person sends it */
  prompt?: string | null;
  /** what a link asked for that was changed or left out */
  notes?: I18nKey[];
  /** a link's prefill says so above the box */
  fromLink?: boolean;
  nonce: number;
}

export interface StartOpts {
  worktree?: boolean;
  choice?: WorktreeOptions;
  send?: string;
  /** files that go with `send` */
  attachments?: string[];
  background?: boolean;
  /** the model, effort and Fast picked here: set on the session once it exists */
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
}

type PermOpt = ReturnType<typeof providerSpec>["perm"][number];

const IDEAS: { icon: typeof Bug; label: I18nKey; text: I18nKey }[] = [
  { icon: Bug, label: "start.idea.fix", text: "start.idea.fixText" },
  { icon: ListChecks, label: "start.idea.review", text: "start.idea.reviewText" },
  { icon: FlaskConical, label: "start.idea.tests", text: "start.idea.testsText" },
  { icon: GitPullRequest, label: "start.idea.pr", text: "start.idea.prText" },
  { icon: BookOpen, label: "start.idea.explain", text: "start.idea.explainText" },
  { icon: Package, label: "start.idea.deps", text: "start.idea.depsText" },
];

/** the greeting by the hour */
export function greetingKey(hour: number): I18nKey {
  return hour < 5 ? "start.hello.night" : hour < 12 ? "start.hello.morning" : hour < 18 ? "start.hello.day" : "start.hello.evening";
}


export default function StartView({
  profiles,
  sessions,
  settings,
  recentProfileId,
  prefill,
  onStart,
  onPermChange,
  onRememberFolder,
  onImportTerminal,
  onOpenMcp,
  onFavorites,
  onAddAccount,
  brief,
  onBriefOpen,
  onBriefGotIt,
}: {
  profiles: Profile[];
  sessions: SessionSummary[];
  settings: Settings | null;
  recentProfileId?: string | null;
  prefill?: StartPrefill | null;
  onStart: (profileId: string, workdir: string, opts: StartOpts) => Promise<Session | null | void> | void;
  onPermChange: (provider: Provider, mode: string) => void;
  onRememberFolder?: (dir: string, profileId: string) => void;
  onImportTerminal?: () => void;
  onOpenMcp?: () => void;
  onFavorites?: (next: NonNullable<Settings["model_favorites"]>) => void;
  /** the picker's "Add account…" (App's Add account dialog) */
  onAddAccount?: () => void;
  /** the daily brief (hooks/useBrief.ts): a line under the greeting while it
   *  says something new and the person lets it suggest */
  brief?: Brief;
  onBriefOpen?: (target: BriefTarget) => void;
  onBriefGotIt?: () => void;
}) {
  const t = useT();
  // the suggestion switches (Settings → Avatars → Suggestions) and the back-off
  const [, memoryTick] = useState(0);
  useEffect(() => onMemory(() => memoryTick((n) => n + 1)), []);
  const showBrief = !!brief && brief.fresh && brief.items.length > 0 && !!onBriefOpen && !!onBriefGotIt && mayOffer("brief");
  // the avatar greets, while the person shows it
  const greets = useMyLook().on;
  const signedIn = useMemo(() => profiles.filter((p) => p.account_hint), [profiles]);
  // folders deleted or moved since (`missing_folders`): never offered
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const recent = useMemo(() => recentFolders(sessions, undefined, gone, settings?.projects), [sessions, gone, settings?.projects]);
  const [workdir, setWorkdir] = useState(() => prefill?.workdir ?? recent[0] ?? settings?.default_workdir ?? "");
  // the folder the view chose by itself; one the person or a door chose stays
  const guess = useRef(prefill?.workdir ? null : workdir);
  const known = useMemo(() => recentFolders(sessions, 50, undefined, settings?.projects).join("\n"), [sessions, settings?.projects]);
  useEffect(() => {
    if (!known) return;
    let on = true;
    api
      .missingFolders(known.split("\n"))
      .then((dirs) => on && setGone((was) => (dirs.length || was.size ? new Set(dirs.map(dirKey)) : was)))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [known]);
  useEffect(() => {
    const was = guess.current;
    if (was === null || !gone.has(dirKey(was))) return;
    const usual = settings?.default_workdir;
    const next = recent[0] ?? (usual && !gone.has(dirKey(usual)) ? usual : "");
    guess.current = next;
    setWorkdir((cur) => (cur === was ? next : cur));
  }, [gone, recent, settings?.default_workdir]);
  // the tour put projects in the list while this view was under it, empty
  useEffect(() => {
    if (guess.current !== "" || !recent[0]) return;
    guess.current = recent[0];
    setWorkdir((cur) => cur || recent[0]);
  }, [recent]);
  const [noProject, setNoProject] = useState(false);
  // an account the person picked here wins over the folder's default
  const [picked, setPicked] = useState<string | null>(prefill?.profileId ?? null);
  const [remember, setRemember] = useState(false);
  const [worktree, setWorktree] = useState(!!prefill?.worktree);
  const [choice, setChoice] = useState<WorktreeChoice>(NO_CHOICE);
  const [text, setText] = useState(prefill?.prompt ?? "");
  const [notes, setNotes] = useState<I18nKey[]>(prefill?.notes ?? []);
  const [fromLink, setFromLink] = useState(!!prefill?.fromLink);
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [fast, setFast] = useState(false);
  const [starting, setStarting] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation(text, setText);
  // text put in the box as a whole: words still being heard would land on it
  const abortDictation = dictation.abort;
  const putText = useCallback(
    (next: string | ((cur: string) => string)) => {
      abortDictation();
      setText(next);
    },
    [abortDictation]
  );
  // files for the first message: from the + menu, pasted, or dropped on the
  // window (no session is on screen while this view is: nobody else takes them)
  const [attachments, setAttachments] = useState<string[]>([]);
  const attach = async (paths: string[]) => {
    const out = await keepImages(paths);
    setAttachments((a) => [...new Set([...a, ...out])]);
    boxRef.current?.focus();
  };
  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    let alive = true;
    let un: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        if (alive && e.payload.type === "drop") void attachRef.current(e.payload.paths);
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
  const onPaste = async (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) {
      try {
        await attach([await keepPasted(f)]);
      } catch (err) {
        toast.error(t("chat.toast.attachFailed", { error: String(err) }));
      }
    }
  };

  // a door with something to fill in (each nonce once)
  const seen = useRef(prefill?.nonce ?? 0);
  useEffect(() => {
    if (!prefill || prefill.nonce === seen.current) return;
    seen.current = prefill.nonce;
    if (prefill.workdir) {
      setWorkdir(prefill.workdir);
      setNoProject(false);
    }
    if (prefill.profileId) setPicked(prefill.profileId);
    setWorktree(!!prefill.worktree);
    setChoice(NO_CHOICE);
    putText(prefill.prompt ?? "");
    setNotes(prefill.notes ?? []);
    setFromLink(!!prefill.fromLink);
    boxRef.current?.focus();
  }, [prefill, putText]);
  useEffect(() => {
    boxRef.current?.focus();
  }, []);

  const folderDefault = noProject ? null : folderAccount(settings?.projects, workdir, profiles);
  const accountId =
    (picked && signedIn.some((p) => p.id === picked) ? picked : null) ??
    welcomeAccount(folderDefault?.id, recentProfileId, signedIn) ??
    "";
  const account = signedIn.find((p) => p.id === accountId) ?? null;
  const provider: Provider = account?.provider ?? "codex";

  // the account's models, for the picker (it shows them as they load)
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const modelsAt = useModelsVersion(account?.id);
  useEffect(() => {
    if (!account) return;
    setModels(null);
    return watchModels(account.provider, account.id, setModels);
  }, [account?.id, account?.provider, modelsAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // `/` and `@` at the box, as in the chat's composer: the person's shortcuts,
  // the account's own Claude commands, the folder's files. Renviel's commands
  // act on a session, so they start in the chat
  const [suggestOff, setSuggestOff] = useState(false);
  const [suggestAt, setSuggestAt] = useState(0);
  const slash = slashFragment(text);
  const mention = noProject || !workdir.trim() ? undefined : mentionFragment(text);
  const [claudeCmds, setClaudeCmds] = useState<ClaudeCommand[]>([]);
  useEffect(() => {
    setClaudeCmds([]);
    if (account?.provider !== "claude") return;
    let live = true;
    api
      .claudeCommands(account.id)
      .then((l) => live && setClaudeCmds(l))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [account?.id, account?.provider]);
  const [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    if (mention == null || suggestOff) {
      setFiles([]);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      api
        .listWorkspaceFiles(workdir.trim(), mention)
        .then((f) => live && setFiles(f))
        .catch(() => live && setFiles([]));
    }, 90);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [mention, suggestOff, workdir]);
  useEffect(() => setSuggestAt(0), [slash, mention]);
  const shortcuts = settings?.shortcuts ?? [];
  const rows: (SuggestItem & { put: string })[] = suggestOff
    ? []
    : slash != null
      ? [
          ...shortcuts
            .filter((sc) => sc.name.startsWith(slash))
            .map((sc) => ({ kind: "shortcut" as const, key: `s:${sc.name}`, label: `/${sc.name}`, desc: sc.prompt, put: `${sc.prompt} ` })),
          ...claudeCmds
            .filter((c) => c.name.startsWith(slash) && !isBuiltinCommand(c.name) && !shortcuts.some((sc) => sc.name === c.name))
            .map((c) => ({ kind: "claude" as const, key: `k:${c.name}`, label: `/${c.name}`, desc: claudeCommandDesc(c, t), put: `/${c.name} ` })),
        ]
      : files.map((f) => ({ ...fileRow(f), put: `${mentionToken(f)} ` }));
  const pickRow = (r: (typeof rows)[number]) => {
    // a file takes the place of the `@…` typed so far (a function: `$` in its name isn't a pattern)
    putText((cur) => (r.kind === "file" ? cur.replace(/@[^\s@]*$/, () => r.put) : r.put));
    boxRef.current?.focus();
  };

  const perms: readonly PermOpt[] = providerSpec(provider).perm;
  const permMode = settings?.permissions?.[provider] || providerSpec(provider).defaultPerm;
  const permOf = (o: PermOpt) => {
    const k = (o as { labelKey?: I18nKey }).labelKey;
    return k ? t(k) : o.label;
  };
  const curPerm = perms.find((o) => o.id === permMode);
  const servers = (settings?.mcp_servers ?? []).filter((s) => !s.profiles?.length || (account && s.profiles.includes(account.id)));

  const ready = !!account && (noProject || !!workdir.trim()) && !(worktree && !noProject && choice.blocked);
  const start = async (background: boolean) => {
    if (!ready || starting || !account) return;
    const send = text.trim() || (attachments.length ? t("chat.seeAttached") : undefined);
    if (background && !send) {
      toast.info(t("start.backgroundNeedsText"));
      return;
    }
    abortDictation(); // the box is on its way to the session
    setStarting(true);
    try {
      const dir = noProject ? await api.scratchFolder() : workdir.trim();
      const branch = worktree && !noProject;
      const made = await onStart(account.id, dir, {
        worktree: branch,
        choice: branch ? personOptions(choice.base, choice.branch) : undefined,
        send,
        attachments: attachments.length ? attachments : undefined,
        background,
        model,
        effort,
        fast: fast || undefined,
      });
      if (made === null) return; // nothing made: what was typed stays
      if (remember && !noProject && made) onRememberFolder?.(made.worktree?.repo ?? made.workdir, account.id);
      setText("");
      setAttachments([]);
      setNotes([]);
      setFromLink(false);
      setWorktree(false);
      setChoice(NO_CHOICE);
      setRemember(false);
    } catch (e) {
      toastError(e);
    } finally {
      setStarting(false);
    }
  };

  const folderLabel = noProject ? t("start.folder.none") : workdir.trim() ? baseName(workdir.trim()) : t("start.folder.empty");

  return (
    <div data-testid="start-view" data-tauri-drag-region className="relative flex h-full justify-center overflow-y-auto px-6 py-10 [container-type:size]">
      {/* in the middle (owner, 2026-12-24) by the height it has with nothing
          typed, not by what it holds: the box must not move under the cursor
          as text, files or the brief's line come, grow or go. The greeting's
          own room is kept for that line: it stands at its foot and grows up */}
      <div
        className={cn(
          "flex h-fit w-full max-w-[680px] flex-col items-center gap-6",
          greets ? "mt-[max(0px,calc(50cqh-206px))]" : "mt-[max(0px,calc(50cqh-173px))]"
        )}
      >
        <div className={cn("flex w-full flex-col items-center justify-end", greets ? "min-h-[138px]" : "min-h-[72px]")} data-testid="start-hello">
          {greets && <HelloFace state={showBrief && brief?.items[0]?.kind === "waiting" ? "wait" : "idle"} />}
          <h1 className="text-center text-display font-semibold tracking-tight text-balance">{t(greetingKey(new Date().getHours()))}</h1>
          {showBrief && brief && onBriefOpen && onBriefGotIt && (
            <div className="mt-2.5 flex max-w-full justify-center" data-testid="start-brief">
              <BriefPill items={brief.items} onOpen={onBriefOpen} onGotIt={onBriefGotIt} />
            </div>
          )}
        </div>

        {(fromLink || notes.length > 0) && (
          <div className="w-full space-y-1 text-label" data-testid="start-link">
            {fromLink && (
              <p className="flex items-start gap-2 text-muted-foreground">
                <Link2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {t("start.link")}
              </p>
            )}
            {notes.map((k) => (
              <p key={k} className="flex items-start gap-2 text-warn">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                {t(k)}
              </p>
            ))}
          </div>
        )}

        {/* a "chat" container, as round the composer: the picker's narrow rules read it */}
        <div className="@container/chat w-full">
          {/* the box */}
          <div className={cn("relative", COMPOSER_FRAME)}>
            <SnowCap />
            {attachments.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3.5" data-testid="start-attachments">
                {attachments.map((a) => (
                  <ComposerAttachment key={a} path={a} onRemove={() => setAttachments((x) => x.filter((p) => p !== a))} />
                ))}
              </div>
            )}
            {(rows.length > 0 || (!!mention && !suggestOff)) && <SuggestList below items={rows} at={suggestAt} onAt={setSuggestAt} onPick={pickRow} />}
            <textarea
              ref={boxRef}
              data-testid="start-text"
              value={text}
              onPaste={onPaste}
              onChange={(e) => {
                setText(e.target.value);
                dictation.typed(e.target.value);
                setSuggestOff(false);
              }}
              onKeyDown={(e) => {
                if (rows.length > 0 && !e.nativeEvent.isComposing) {
                  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                  if (step) {
                    e.preventDefault();
                    setSuggestAt((i) => Math.max(0, Math.min(i + step, rows.length - 1)));
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setSuggestOff(true);
                    return;
                  }
                  if ((enterKey(e) && !e.shiftKey) || e.key === "Tab") {
                    e.preventDefault();
                    pickRow(rows[Math.min(suggestAt, rows.length - 1)]);
                    return;
                  }
                }
                if (!enterKey(e) || e.shiftKey) return;
                e.preventDefault();
                void start(isMod(e));
              }}
              rows={2}
              placeholder={t("start.placeholder")}
              aria-label={t("start.placeholder")}
              className="block max-h-60 min-h-16 w-full resize-none bg-transparent px-4 pb-1 pt-3.5 text-body leading-relaxed outline-none placeholder:text-muted-foreground/70 [field-sizing:content]"
            />
            <div className={COMPOSER_ROW}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={t("start.add")} data-testid="start-plus" className={ROUND_BUTTON}>
                    <Plus className="size-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" className="w-max max-w-72">
                  <DropdownMenuItem
                    onClick={async () => {
                      const picked = await pickFiles();
                      if (picked.length) await attach(picked);
                    }}
                  >
                    <Paperclip />
                    <span className="flex-1">{t("chat.menu.attach")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={!ready || !(text.trim() || attachments.length)} onClick={() => void start(true)}>
                    <ArrowUp />
                    <span className="flex-1">{t("start.background")}</span>
                    <span className="text-caption text-muted-foreground">{modKey("↵")}</span>
                  </DropdownMenuItem>
                  {onImportTerminal && (
                    <DropdownMenuItem onClick={onImportTerminal}>
                      <SquareTerminal />
                      <span className="flex-1">{t("start.importTerminal")}</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <MicButton dictation={dictation} className="ml-auto" />
              <SendButton
                state="send"
                data-testid="start-send"
                onClick={() => void start(false)}
                disabled={!ready || starting}
                quiet={!(text.trim() || attachments.length > 0)}
                aria-label={t("start.start")}
                title={`${t("start.start")} · ${t("start.startHint", { key: modKey("↵") })}`}
              />
            </div>
          </div>

          {/* what the session starts with, on the line under it */}
          <div className={COMPOSER_LINE}>
            <div className={LINE_LEFT}>
              <PermMenu options={perms} value={permMode} onPick={(id) => onPermChange(provider, id)} label={t("start.perm.heading")} testId="start-perm" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" data-testid="start-folder" className={LINE_CHIP} title={noProject ? undefined : workdir}>
                  {noProject ? <SquareDashed className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0 fill-ring/30 text-ring" />}
                  <span className={cn("max-w-56 truncate", !noProject && workdir.trim() && "text-foreground")}>{folderLabel}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-max max-w-80">
                {recent.map((dir) => (
                  <DropdownMenuItem
                    key={dir}
                    onClick={() => {
                      setWorkdir(dir);
                      setNoProject(false);
                    }}
                    title={dir}
                  >
                    <Folder />
                    <span className="min-w-0 max-w-[45%] shrink-0 truncate">{baseName(dir)}</span>
                    <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">{dir}</span>
                    {!noProject && sameDir(dir, workdir) && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                ))}
                {recent.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  onClick={async () => {
                    const d = await pickDir();
                    if (d) {
                      setWorkdir(d);
                      setNoProject(false);
                    }
                  }}
                >
                  <FolderOpen />
                  <span className="flex-1">{t("start.folder.pick")}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setNoProject(true)}>
                  <SquareDashed />
                  <span className="flex-1">{t("start.folder.none")}</span>
                  {noProject && <Check className="size-3.5" />}
                </DropdownMenuItem>
                {/* an account picked for a folder that isn't its default yet */}
                {!noProject && workdir.trim() && account && folderDefault?.id !== account.id && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={(e) => {
                        e.preventDefault();
                        setRemember((r) => !r);
                      }}
                    >
                      <UserRound />
                      <span className="flex-1">{t("start.folder.remember")}</span>
                      {remember && <Check className="size-3.5" />}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            {!noProject && (
              <button
                type="button"
                data-testid="start-branch"
                aria-pressed={worktree}
                title={t("start.branchTip")}
                onClick={() => setWorktree((w) => !w)}
                className={cn(LINE_CHIP, "shrink-0", worktree && "bg-accent text-foreground")}
              >
                <GitBranch className="size-3.5 shrink-0" />
                <span>{t("start.branch")}</span>
              </button>
            )}
            </div>
            <span className="ml-auto flex min-w-0 items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" data-testid="start-tools" aria-label={t("start.tools")} className={LINE_CHIP}>
                  <span className="@max-md/chat:hidden">{t("start.tools")}</span>
                  {servers.length > 0 ? (
                    <span className="flex -space-x-1">
                      {servers.slice(0, 3).map((s) => (
                        <span key={s.name} className="grid size-4 place-items-center rounded bg-background ring-1 ring-border">
                          <McpLogo id={s.name} className="size-3" />
                        </span>
                      ))}
                    </span>
                  ) : (
                    <Plug className="size-3.5" />
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-max max-w-64">
                {servers.length === 0 && <div className="px-2.5 py-1.5 text-label text-muted-foreground">{t("start.tools.none")}</div>}
                {servers.map((s) => (
                  <DropdownMenuItem key={s.name} onSelect={(e) => e.preventDefault()}>
                    <McpLogo id={s.name} className="size-4" />
                    <span className="flex-1 truncate">{s.name}</span>
                  </DropdownMenuItem>
                ))}
                {onOpenMcp && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={onOpenMcp}>
                      <Plug />
                      <span className="flex-1">{t("start.tools.manage")}</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
              {account ? (
                <AccountModelPicker
                  key={account.provider}
                  onAddAccount={onAddAccount}
                  profiles={profiles}
                  currentId={account.id}
                  provider={account.provider}
                  models={models}
                  running={false}
                  afterLimit={false}
                  value={model}
                  settingsModel={defaultModelFor(account, settings?.models)}
                  settingsModels={settings?.models}
                  effort={effort}
                  settingsEffort={settings?.efforts?.[account.provider] ?? null}
                  onSwitch={(id) => {
                    setPicked(id);
                    setModel(null);
                    setEffort(null);
                    setFast(false);
                    return Promise.resolve(true);
                  }}
                  onModel={(m, efforts) => {
                    setModel(m);
                    if (efforts && effort && !efforts.includes(effort)) setEffort(null);
                  }}
                  onEffort={setEffort}
                  favorites={settings?.model_favorites}
                  onToggleFavorite={onFavorites ? (p, slug) => onFavorites(toggleFavorite(settings?.model_favorites, p, slug)) : undefined}
                  persistent={persistentAllowed(settings)}
                  fast={account.provider === "codex" && !account.endpoint ? { on: fast, onChange: setFast } : null}
                />
              ) : (
                <span className="px-2 text-label text-muted-foreground">{t("start.noAccount")}</span>
              )}
            </span>
          </div>

          {/* its base and branch name, while "On its own branch" is on */}
          {worktree && !noProject && workdir.trim() && (
            <div className="mt-3 rounded-xl border border-border bg-card px-3 py-2.5" data-testid="start-branch-options">
              <WorktreeOptionsFields workdir={workdir.trim()} value={choice} onChange={setChoice} />
            </div>
          )}
        </div>

        {/* starting points: a click puts the words in the box */}
        <div className="flex max-w-[640px] flex-wrap justify-center gap-x-1.5 gap-y-1">
          {IDEAS.map((i) => (
            <button
              key={i.label}
              type="button"
              onClick={() => {
                putText(t(i.text));
                requestAnimationFrame(() => {
                  const b = boxRef.current;
                  b?.focus();
                  b?.setSelectionRange(b.value.length, b.value.length);
                });
              }}
              className="flex h-8 items-center gap-2 rounded-md px-2.5 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <i.icon className="size-3.5" />
              {t(i.label)}
            </button>
          ))}
        </div>

      </div>
    </div>
  );
}
