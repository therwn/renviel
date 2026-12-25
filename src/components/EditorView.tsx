import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  ChevronsDownUp,
  Code2,
  File as FileIcon,
  FilePlus,
  FolderPlus,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  PanelLeft,
  Search,
  WrapText,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { api, confirmDialog, OpenTarget, Session } from "../api";
import { useT } from "../i18n";
import { sessionTitle } from "@/lib/session-title";
import { cn } from "@/lib/utils";
import { baseName, inTerminal, isLetterKey, isMod, modKey } from "@/lib/platform";
import { useBindingLabel } from "@/lib/binding-hints";
import { openIn, useOpenTargets } from "@/lib/open-in";
import { isDirty, isMoved } from "@/lib/editor";
import { mentionToken } from "@/lib/mention";
import { useSwitchFade } from "@/lib/use-switch-fade";
import { crumbsFor, extraRoots } from "@/lib/folders";
import {
  adoptFile,
  closeFile,
  openFile,
  reloadAll,
  renamePath,
  revertFile,
  saveFile,
  setActive,
  updateText,
  useEditorState,
} from "@/lib/editor-store";
import { collapseTree, FileTree, RefreshButton, revealInTree, sessionChanges, useTreeRefresh } from "./FileTree";
import { TopBar } from "./TopBar";
import { createPortal } from "react-dom";
import { StripSlots } from "@/lib/strip-slots";
import { ICON_BTN, ICON_BTN_SM } from "@/lib/chrome";
import { useTitleFirst } from "@/lib/title-first";
import { useExplorerOpen } from "@/lib/editor-explorer";
import CodeEditor, { CursorInfo, forgetEditorState } from "./CodeEditor";
import { DockToggles, MainView, ViewSwitch } from "./ViewSwitch";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FileViewer } from "./FileViewer";
import { textKind, viewerKind } from "@/lib/file-viewers";
import { Input } from "@/components/ui/input";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { useLast } from "@/lib/use-last";

// The editor view: a code editor's screen over the session's folder —
// explorer, tabs, breadcrumbs, CodeMirror, status bar, ⌘P quick open.
// Buffers live in lib/editor-store (per session), so going back to the
// agent (⌘E) and returning keeps every open file and unsaved edit.

const rel = (root: string, p: string) => (p.startsWith(root) ? p.slice(root.length).replace(/^[\\/]+/, "") : p);

type NameAsk = { mode: "file" | "folder" | "rename"; dir: string; path?: string };

export default function EditorView({
  session,
  view,
  onView,
  dock,
  onToggleDock,
  onAsk,
}: {
  session: Session;
  view: MainView;
  onView: (v: MainView) => void;
  dock: { right: boolean; bottom: boolean };
  onToggleDock: (d: "right" | "bottom") => void;
  /** "Ask the agent": text for the composer, then the agent view */
  onAsk: (text: string) => void;
}) {
  const t = useT();
  const sid = session.id;
  const root = session.workdir;
  const ed = useEditorState(sid);
  const activeFile = ed.files.find((f) => f.path === ed.active) ?? null;
  const tree = useTreeRefresh();
  // shared with App: while the editor shows it, the Files dock tab steps aside
  const [explorer, setExplorer] = useExplorerOpen();
  const [wrap, setWrap] = useState(() => {
    try {
      return localStorage.getItem("renviel-editor-wrap") === "1";
    } catch {
      return false;
    }
  });
  const [cursor, setCursor] = useState<CursorInfo | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [ask, setAsk] = useState<NameAsk | null>(null);
  const changes = useMemo(() => sessionChanges(session), [session]);

  useEffect(() => {
    try {
      localStorage.setItem("renviel-editor-wrap", wrap ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }, [wrap]);

  // coming (back) to the editor: the agent may have rewritten open files
  useEffect(() => {
    reloadAll(sid);
  }, [sid]);

  // the explorer shows the file on screen
  useEffect(() => {
    if (ed.active) revealInTree(root, ed.active);
  }, [ed.active, root]);

  const open = useCallback((p: string) => openFile(sid, p), [sid]);

  const save = useCallback(
    async (path: string) => {
      try {
        const r = await saveFile(sid, path);
        if (r === "changed") {
          if (
            await confirmDialog(
              t("panel.editor.overwrite.message", { name: baseName(path) }),
              t("panel.editor.overwrite.title"),
              { yes: "overwrite" }
            )
          )
            await saveFile(sid, path, true);
        }
      } catch (e) {
        if (isMoved(e)) toast.error(t("panel.editor.moved", { name: baseName(path) }));
        else toast.error(t("panel.editor.saveFailed", { name: baseName(path), error: String(e) }));
      }
    },
    [sid, t]
  );

  const close = useCallback(
    async (path: string) => {
      const f = ed.files.find((x) => x.path === path);
      if (
        f &&
        isDirty(f.buffer) &&
        !(await confirmDialog(t("panel.discard.message", { name: baseName(path) }), t("panel.discard.title"), { yes: "discardEdits" }))
      )
        return;
      closeFile(sid, path);
      forgetEditorState(sid, path);
    },
    [ed.files, sid, t]
  );

  // ⌘P quick open (⌘S / ⌘F / ⌘D… belong to the editor itself)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isMod(e) && !e.altKey && !e.shiftKey && isLetterKey(e, "p") && !inTerminal(e)) {
        e.preventDefault();
        setQuickOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const askAgent = () => {
    if (!activeFile) return;
    const token = mentionToken(rel(root, activeFile.path).replace(/\\/g, "/"));
    const lines =
      cursor && cursor.selected > 0
        ? cursor.fromLine === cursor.toLine
          ? ` ${t("ws.editor.askLine", { n: cursor.fromLine })}`
          : ` ${t("ws.editor.askLines", { from: cursor.fromLine, to: cursor.toLine })}`
        : "";
    onAsk(`${token}${lines} `);
  };

  const openTargets = useOpenTargets();
  const treeActions = useMemo(
    () => ({
      onNewFile: (dir: string) => setAsk({ mode: "file" as const, dir }),
      onNewFolder: (dir: string) => setAsk({ mode: "folder" as const, dir }),
      onRename: (path: string) => setAsk({ mode: "rename" as const, dir: path.replace(/[\\/][^\\/]*$/, ""), path }),
      onReveal: (path: string) => void api.revealPath(path).catch((e) => toastError(e)),
      onCopyPath: (path: string) => void navigator.clipboard.writeText(path).then(() => toast.success(t("ws.tree.copied"))),
      // the installed editors / terminals (open_in.rs)
      openTargets,
      onOpenIn: (path: string, target: OpenTarget) => void openIn(path, target),
    }),
    [t, openTargets]
  );

  // a file of one of the session's extra folders is named from that folder
  const extras = useMemo(() => extraRoots(session), [session]);
  const crumbs = activeFile ? crumbsFor(root, extras, activeFile.path) : [];
  const buf = activeFile?.buffer ?? null;
  // PDFs, pictures, media, tables, diagrams, notebooks open in a viewer
  // (FileViewer); the text ones can switch to their source
  const activeKind = activeFile ? viewerKind(activeFile.path) : null;
  const [sourceOf, setSourceOf] = useState<Record<string, boolean>>({});
  const showSource = !!activeFile && !!sourceOf[activeFile.path];
  const dirty = isDirty(buf);
  // the main window's top bar takes this header (lib/strip-slots.ts)
  const strip = useContext(StripSlots);
  const inStrip = !!strip?.tools;
  // the title borrows the right column's spare room, like the chat's header
  const titleColRef = useRef<HTMLDivElement>(null);
  useTitleFirst(titleColRef, [root, session.title]);
  // another session's files fade in, as the chat does (lib/use-switch-fade.ts)
  const rootRef = useRef<HTMLDivElement>(null);
  useSwitchFade(rootRef, session.id);

  return (
    <div ref={rootRef} className="@container/chat flex h-full min-h-0 flex-col bg-background">
      {inStrip && strip?.tools ? (
        createPortal(
          <div className="flex min-w-0 items-center gap-0.5" data-strip-tools="editor">
            <ViewSwitch view={view} onChange={onView} iconOnly />
          <button
            type="button"
            onClick={() => setQuickOpen(true)}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
            title={t("ws.editor.quickOpen")}
          >
            <Search className="size-3.5" />
            <span className="@max-lg/chat:hidden">{t("ws.editor.quickOpen")}</span>
            <kbd className="font-sans text-caption @max-lg/chat:hidden">{modKey("P")}</kbd>
          </button>
          <button
            type="button"
            aria-pressed={explorer}
            aria-label={t("ws.editor.toggleExplorer")}
            title={t("ws.editor.toggleExplorer")}
            onClick={() => setExplorer((x) => !x)}
            className={cn(ICON_BTN, explorer && "bg-accent text-foreground")}
          >
            <PanelLeft />
          </button>
          <DockToggles right={dock.right} bottom={dock.bottom} onToggle={onToggleDock} />
          </div>,
          strip.tools
        )
      ) : (
      <TopBar className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 pl-4 pr-3">
          <div ref={titleColRef} className="flex min-w-0 items-center gap-2" data-tauri-drag-region>
            <FolderOpen className="size-4 shrink-0 text-ring opacity-80" />
            <span className="truncate text-body font-semibold" title={root}>
              {baseName(root)}
            </span>
            <span className="truncate text-label text-muted-foreground @max-md/chat:hidden">{sessionTitle(session.title, t)}</span>
          </div>
          <ViewSwitch view={view} onChange={onView} />
          <div className="flex min-w-0 items-center justify-end gap-0.5">
            <button
              type="button"
              onClick={() => setQuickOpen(true)}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-label text-muted-foreground hover:bg-accent hover:text-foreground"
              title={t("ws.editor.quickOpen")}
            >
              <Search className="size-3.5" />
              <span className="@max-lg/chat:hidden">{t("ws.editor.quickOpen")}</span>
              <kbd className="font-sans text-caption @max-lg/chat:hidden">{modKey("P")}</kbd>
            </button>
            <button
              type="button"
              aria-pressed={explorer}
              aria-label={t("ws.editor.toggleExplorer")}
              title={t("ws.editor.toggleExplorer")}
              onClick={() => setExplorer((x) => !x)}
              className={cn(ICON_BTN, explorer && "bg-accent text-foreground")}
            >
              <PanelLeft />
            </button>
            <DockToggles right={dock.right} bottom={dock.bottom} onToggle={onToggleDock} />
          </div>
        </TopBar>
      )}

      <ResizablePanelGroup direction="horizontal" autoSaveId="renviel-editor" className="min-h-0 flex-1">
        {explorer && (
          <>
            <ResizablePanel id="explorer" defaultSize={24} minSize={12} maxSize={50} className="min-w-0">
              <div className="flex h-full min-h-0 flex-col bg-panel">
                {/* the tab strip's height: the two rows' borders form one line */}
                <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-3 pr-1.5">
                  <span className="min-w-0 flex-1 truncate text-caption font-medium text-muted-foreground">
                    {t("ws.editor.explorer")}
                  </span>
                  {(
                    [
                      [t("ws.tree.newFile"), FilePlus, () => setAsk({ mode: "file", dir: root })],
                      [t("ws.tree.newFolder"), FolderPlus, () => setAsk({ mode: "folder", dir: root })],
                    ] as const
                  ).map(([label, Icon, run]) => (
                    <button key={label} type="button" aria-label={label} title={label} onClick={run} className={ICON_BTN_SM}>
                      <Icon />
                    </button>
                  ))}
                  <RefreshButton busy={tree.busy} onClick={tree.refresh} className={ICON_BTN_SM} />
                  <button
                    type="button"
                    aria-label={t("ws.tree.collapse")}
                    title={t("ws.tree.collapse")}
                    onClick={() => collapseTree(root)}
                    className={ICON_BTN_SM}
                  >
                    <ChevronsDownUp />
                  </button>
                </div>
                <ScrollArea fit className="min-h-0 flex-1 px-1 pt-1">
                  <FileTree
                    key={root}
                    root={root}
                    gen={tree.gen}
                    onListed={tree.onListed}
                    selected={ed.active}
                    changes={changes}
                    actions={treeActions}
                    onFile={open}
                  />
                </ScrollArea>
              </div>
            </ResizablePanel>
            <ResizableHandle className="w-px bg-border hover:bg-ring/40 data-[separator=active]:bg-ring/60" />
          </>
        )}
        <ResizablePanel id="code" minSize={30} className="min-w-0">
          <div className="flex h-full min-h-0 flex-col">
            {ed.files.length > 0 && (
              <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-border bg-panel [scrollbar-width:none]" role="tablist">
                {ed.files.map((f) => {
                  const on = f.path === ed.active;
                  const d = isDirty(f.buffer);
                  const name = baseName(f.path);
                  // two tabs with one name tell their folders apart
                  const twin = ed.files.some((x) => x !== f && baseName(x.path) === name);
                  return (
                    <div
                      key={f.path}
                      role="tab"
                      aria-selected={on}
                      title={f.path}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          void close(f.path);
                        }
                      }}
                      onClick={() => setActive(sid, f.path)}
                      // keyboard: the shown tab is the one Tab reaches; ← / → move
                      // between tabs (focus follows), Enter / Space show one
                      tabIndex={on ? 0 : -1}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setActive(sid, f.path);
                        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                          e.preventDefault();
                          const i = ed.files.indexOf(f);
                          const n = ed.files.length;
                          setActive(sid, ed.files[(i + (e.key === "ArrowRight" ? 1 : n - 1)) % n].path);
                          const strip = e.currentTarget.parentElement;
                          requestAnimationFrame(() =>
                            (strip?.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement | null)?.focus()
                          );
                        }
                      }}
                      className={cn(
                        "group relative flex max-w-56 shrink-0 cursor-pointer items-center gap-1.5 border-r border-border pl-3 pr-1.5 text-label text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        on && "bg-background text-foreground after:absolute after:inset-x-0 after:top-0 after:h-px after:bg-ring"
                      )}
                    >
                      <FileIcon className="size-3.5 shrink-0 opacity-70" />
                      <span className={cn("truncate", changes.has(f.path) && "text-warn")}>{name}</span>
                      {twin && (
                        <span className="truncate text-caption opacity-60">{baseName(f.path.replace(/[\\/][^\\/]*$/, ""))}</span>
                      )}
                      <button
                        type="button"
                        aria-label={t("ws.editor.closeTab")}
                        title={t("ws.editor.closeTab")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void close(f.path);
                        }}
                        className="relative flex size-5 shrink-0 items-center justify-center rounded hover:bg-accent"
                      >
                        {d && <span className="absolute size-2 rounded-full bg-foreground/70 group-hover:hidden" />}
                        <X className={cn("size-3", d && "invisible group-hover:visible")} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {activeFile && (
              <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border px-3 text-label text-muted-foreground">
                <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
                  {crumbs.map((c, i) => (
                    <span key={i} className="flex min-w-0 items-center gap-0.5">
                      {i > 0 && <ChevronRight className="size-3 shrink-0 opacity-60" />}
                      <span className={cn("truncate", i === crumbs.length - 1 && "text-foreground")}>{c}</span>
                    </span>
                  ))}
                </div>
                {buf?.movedTo && (
                  <span
                    className="flex min-w-0 max-w-[60%] items-center gap-1 text-warn"
                    title={buf.movedTo}
                    data-testid="editor-moved"
                  >
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span className="truncate">{t("ws.editor.movedTo", { path: buf.movedTo })}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded px-1 underline-offset-2 hover:underline"
                      onClick={async () => {
                        if (
                          dirty &&
                          !(await confirmDialog(
                            t("panel.discard.message", { name: baseName(activeFile.path) }),
                            t("panel.discard.title"),
                            { yes: "discardEdits" }
                          ))
                        )
                          return;
                        await adoptFile(sid, activeFile.path).catch((e) => toastError(e));
                      }}
                    >
                      {t("ws.editor.openMoved")}
                    </button>
                  </span>
                )}
                {buf?.changedOnDisk && dirty && !buf.movedTo && (
                  <span className="flex shrink-0 items-center gap-1 text-warn">
                    <AlertTriangle className="size-3.5" />
                    {t("ws.editor.changedOnDisk")}
                    <button
                      type="button"
                      className="rounded px-1 underline-offset-2 hover:underline"
                      onClick={async () => {
                        if (
                          await confirmDialog(
                            t("panel.discard.message", { name: baseName(activeFile.path) }),
                            t("panel.discard.title"),
                            { yes: "discardEdits" }
                          )
                        )
                          await revertFile(sid, activeFile.path).catch((e) => toastError(e));
                      }}
                    >
                      {t("panel.editor.reload")}
                    </button>
                  </span>
                )}
                <button
                  type="button"
                  onClick={askAgent}
                  title={t("ws.editor.askHint")}
                  className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
                >
                  <MessageSquarePlus className="size-3.5" />
                  {t("ws.editor.ask")}
                </button>
              </div>
            )}

            <div className="relative min-h-0 flex-1">
              {activeKind && textKind(activeKind) && buf && (
                <button
                  type="button"
                  onClick={() => setSourceOf((cur) => ({ ...cur, [activeFile!.path]: !cur[activeFile!.path] }))}
                  className="absolute right-3 top-2 z-10 rounded-full border border-border bg-panel px-2.5 py-0.5 text-caption text-muted-foreground shadow-sm hover:text-foreground"
                  data-testid="viewer-toggle"
                >
                  {showSource ? t("view.preview") : t("view.source")}
                </button>
              )}
              {!activeFile ? (
                <EmptyEditor onQuickOpen={() => setQuickOpen(true)} />
              ) : activeKind && !showSource ? (
                <FileViewer key={activeFile.path} path={activeFile.path} kind={activeKind} />
              ) : activeFile.error ? (
                <div className="p-4 text-label text-destructive">
                  {activeFile.error.key ? t(activeFile.error.key) : activeFile.error.raw}
                </div>
              ) : !buf ? (
                <div className="p-4 text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" />
                </div>
              ) : (
                <CodeEditor
                  // another session: its own editor (the per-file state cache is keyed by session)
                  key={sid}
                  sid={sid}
                  path={activeFile.path}
                  text={buf.text}
                  wrap={wrap}
                  onChange={(text) => updateText(sid, activeFile.path, text)}
                  onSave={() => void save(activeFile.path)}
                  onCursor={setCursor}
                />
              )}
            </div>

            {activeFile && buf && (
              <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-panel px-3 text-caption text-muted-foreground tabular-nums">
                <span>{dirty ? t("ws.editor.unsaved") : t("ws.editor.saved")}</span>
                <span className="flex-1" />
                {cursor && (
                  <>
                    <span>{t("ws.editor.lnCol", { ln: cursor.line, col: cursor.col })}</span>
                    {cursor.selected > 0 && <span>{t("ws.editor.selected", { n: cursor.selected })}</span>}
                    <span>{cursor.indent === "\t" ? t("ws.editor.tabs") : t("ws.editor.spaces", { n: cursor.indent.length })}</span>
                  </>
                )}
                <span>UTF-8</span>
                <span>{buf.crlf ? "CRLF" : "LF"}</span>
                <span>{cursor?.language ?? t("ws.editor.plain")}</span>
                <button
                  type="button"
                  aria-pressed={wrap}
                  onClick={() => setWrap((w) => !w)}
                  title={t("ws.editor.wrap")}
                  className={cn("flex items-center gap-1 rounded px-1 hover:text-foreground", wrap && "text-foreground")}
                >
                  <WrapText className="size-3.5" />
                </button>
              </div>
            )}
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>

      <QuickOpen
        open={quickOpen}
        onOpenChange={setQuickOpen}
        root={root}
        onPick={(relPath) => {
          setQuickOpen(false);
          open(`${root}/${relPath}`);
        }}
      />
      <NameDialog
        ask={ask}
        onClose={() => setAsk(null)}
        onDone={async (name) => {
          if (!ask) return;
          const target = `${ask.dir}/${name}`;
          try {
            if (ask.mode === "rename" && ask.path) {
              await api.renameEntry(ask.path, target);
              renamePath(sid, ask.path, target);
            } else {
              await api.createEntry(target, ask.mode === "folder");
            }
            setAsk(null);
            tree.reload();
            if (ask.mode === "file") open(target);
          } catch (e) {
            if (String(e) === "editor:exists") toast.error(t("ws.tree.exists", { name }));
            else toastError(e);
          }
        }}
      />
    </div>
  );
}

function EmptyEditor({ onQuickOpen }: { onQuickOpen: () => void }) {
  const t = useT();
  // moved or turned off in Settings → Shortcuts: named as they are now
  const editorKey = useBindingLabel("editor");
  const bottomKey = useBindingLabel("bottomDock");
  const rows: [string, string][] = [
    [t("ws.editor.quickOpen"), modKey("P")],
    [t("ws.editor.emptySwitch"), editorKey],
    [t("ws.editor.emptyTerminal"), bottomKey],
    [t("ws.editor.emptySave"), modKey("S")],
  ];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 p-6 text-center">
      <Code2 className="size-10 text-muted-foreground opacity-40" />
      <div className="grid grid-cols-[auto_auto] gap-x-6 gap-y-2 text-label text-muted-foreground">
        {rows.filter(([, key]) => key).map(([label, key]) => (
          <div key={label} className="contents">
            <span className="text-right">{label}</span>
            <kbd className="text-left font-sans text-foreground/70">{key}</kbd>
          </div>
        ))}
      </div>
      <Button variant="outline" size="sm" className="h-7 text-label" onClick={onQuickOpen}>
        <Search className="size-3.5" /> {t("ws.editor.quickOpen")}
      </Button>
    </div>
  );
}

function QuickOpen({
  open,
  onOpenChange,
  root,
  onPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  root: string;
  onPick: (relPath: string) => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [items, setItems] = useState<string[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    if (!open) return;
    const n = ++seq.current;
    const h = setTimeout(() => {
      api
        .listWorkspaceFiles(root, q)
        .then((l) => n === seq.current && setItems(l))
        .catch(() => n === seq.current && setItems([]));
    }, 60);
    return () => clearTimeout(h);
  }, [open, q, root]);
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title={t("ws.editor.quickOpen")} description={root} shouldFilter={false}>
      <CommandInput
        value={q}
        onValueChange={setQ}
        placeholder={t("ws.editor.quickOpenPlaceholder")}
        onKeyDown={(e) => {
          // results arrive after typing — cmdk may have nothing selected yet
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          const sel = document.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
          if (!sel && items[0]) {
            e.preventDefault();
            onPick(items[0]);
          }
        }}
      />
      <CommandList>
        <CommandEmpty>{t("ws.editor.noFiles")}</CommandEmpty>
        <CommandGroup>
          {items.map((p) => {
            const name = p.split("/").pop() ?? p;
            const dir = p.slice(0, Math.max(0, p.length - name.length - 1));
            return (
              <CommandItem key={p} value={p} onSelect={() => onPick(p)}>
                <FileIcon className="opacity-60" />
                <span className="truncate">{name}</span>
                {dir && <span className="truncate text-caption text-muted-foreground">{dir}</span>}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}

function NameDialog({
  ask,
  onClose,
  onDone,
}: {
  ask: NameAsk | null;
  onClose: () => void;
  onDone: (name: string) => void | Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState("");
  useEffect(() => {
    // a new question only: the closing one keeps its name while it fades out
    if (ask) setName(ask.mode === "rename" && ask.path ? baseName(ask.path) : "");
  }, [ask]);
  // drawn from the last question while it fades out (lib/use-last.ts)
  const shown = useLast(ask);
  const title =
    shown?.mode === "folder" ? t("ws.tree.newFolder") : shown?.mode === "rename" ? t("ws.tree.rename") : t("ws.tree.newFile");
  const bad = !name.trim() || /[\\/]/.test(name) || name === "." || name === "..";
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="truncate font-mono text-caption">{shown?.dir}</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !bad && !e.nativeEvent.isComposing) void onDone(name.trim());
          }}
          placeholder={t("ws.tree.namePlaceholder")}
          className="text-body"
        />
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={bad} onClick={() => void onDone(name.trim())}>
            {shown?.mode === "rename" ? t("ws.tree.rename") : t("ws.common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
