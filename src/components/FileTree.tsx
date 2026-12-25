import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ChevronRight,
  RefreshCw,
  File as FileIcon,
  FileCode,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
} from "lucide-react";
import { api, DirEntry, OpenTarget, Session } from "../api";
import { cn } from "@/lib/utils";
import { MIN_SPIN_MS } from "@/lib/chrome";
import { useT } from "../i18n";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

// A folder tree over the file system (list_dir), shared by the Files panel
// and the editor's explorer. Which folders are open lives outside React per
// root, so moving a panel to another dock or switching views keeps it.

type TreeState = { open: Set<string>; v: number };
const trees = new Map<string, TreeState>();
const treeSubs = new Set<() => void>();

function treeState(root: string): TreeState {
  let t = trees.get(root);
  if (!t) trees.set(root, (t = { open: new Set(), v: 0 }));
  return t;
}
function bump(root: string) {
  treeState(root).v++;
  treeSubs.forEach((f) => f());
}
function useTreeVersion(root: string): number {
  return useSyncExternalStore(
    (cb) => {
      treeSubs.add(cb);
      return () => {
        treeSubs.delete(cb);
      };
    },
    () => treeState(root).v,
  );
}

export function setFolderOpen(root: string, path: string, open: boolean) {
  const t = treeState(root);
  if (open === t.open.has(path)) return;
  if (open) t.open.add(path);
  else t.open.delete(path);
  bump(root);
}

/** Opens every folder between `root` and `file` (the editor reveals the
 *  file it shows). */
export function revealInTree(root: string, file: string) {
  if (!file.startsWith(root)) return;
  const rest = file.slice(root.length).replace(/^[\\/]+/, "").split(/[\\/]/);
  const t = treeState(root);
  let dir = root;
  let changed = false;
  for (const part of rest.slice(0, -1)) {
    dir = `${dir}/${part}`;
    if (!t.open.has(dir)) {
      t.open.add(dir);
      changed = true;
    }
  }
  if (changed) bump(root);
}

export function collapseTree(root: string) {
  treeState(root).open.clear();
  bump(root);
}

/** A changed file's letter: A(dded) / M(odified) / D(eleted). */
export type Change = "A" | "M" | "D";

/** The agent's file changes in this session (not undone), by absolute path —
 *  the letters both trees (Files panel, editor explorer) show. */
export function sessionChanges(session: Session): Map<string, Change> {
  const out = new Map<string, Change>();
  for (const m of session.messages) {
    const tm = m.turn;
    if (!tm || tm.reverted || !tm.files?.length) continue;
    if (tm.workdir && tm.workdir !== session.workdir) continue;
    for (const f of tm.files) {
      if (f.status === "A" || f.status === "M" || f.status === "D") out.set(`${session.workdir}/${f.path}`, f.status);
    }
  }
  return out;
}

/**
 * Refresh for a FileTree: pass `gen` / `onListed` to the tree, `refresh` and
 * `busy` to its RefreshButton. The icon spins until the root listing is back
 * — at least one turn (MIN_SPIN_MS), and it stops on a whole turn, so a fast
 * listing still shows and the icon never snaps back mid-turn.
 */
export function useTreeRefresh() {
  const [gen, setGen] = useState(0);
  const [busy, setBusy] = useState(false);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    started.current = Date.now();
    setBusy(true);
    setGen((g) => g + 1);
  }, []);
  const onListed = useCallback(() => {
    if (!started.current) return;
    const spent = Date.now() - started.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => {
        started.current = 0;
        setBusy(false);
      },
      Math.max(1, Math.ceil(spent / MIN_SPIN_MS)) * MIN_SPIN_MS - spent
    );
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  /** re-list without the spin (after the explorer created / renamed) */
  const reload = useCallback(() => setGen((g) => g + 1), []);
  return { gen, busy, refresh, reload, onListed };
}

/** The trees' refresh button; `className` = the row's button metrics
 *  (lib/chrome). Spinning = a refresh is running; reduced motion stills the
 *  spin, the brighter icon still says so. */
export function RefreshButton({ busy, onClick, className }: { busy: boolean; onClick: () => void; className: string }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={t("panel.refresh")}
      title={t("panel.refresh")}
      aria-busy={busy}
      onClick={onClick}
      className={cn(className, busy && "text-foreground")}
    >
      <RefreshCw className={cn(busy && "animate-[spin_600ms_linear_infinite]")} />
    </button>
  );
}

const CODE_EXT = /\.(tsx?|jsx?|mjs|cjs|rs|py|go|java|kt|swift|c|h|cpp|cc|hpp|cs|rb|php|sh|zsh|ps1|lua|dart|vue|svelte|sql|css|scss|html?)$/i;
function fileIcon(name: string) {
  if (/\.json5?$|\.jsonc$/i.test(name)) return FileJson;
  if (/\.(png|jpe?g|gif|webp|svg|ico|bmp)$/i.test(name)) return FileImage;
  if (/\.(md|mdx|txt|rst|log)$/i.test(name)) return FileText;
  if (CODE_EXT.test(name)) return FileCode;
  return FileIcon;
}

const CHANGE_CLS: Record<Change, string> = {
  A: "text-ok",
  M: "text-warn",
  D: "text-destructive line-through",
};

export interface TreeActions {
  onNewFile?: (dir: string) => void;
  onNewFolder?: (dir: string) => void;
  onRename?: (path: string) => void;
  onReveal?: (path: string) => void;
  onCopyPath?: (path: string) => void;
  /** "Open in …" for the installed editors / terminals (open_in.rs) */
  openTargets?: OpenTarget[];
  onOpenIn?: (path: string, target: OpenTarget) => void;
}

interface Common {
  root: string;
  depth: number;
  /** Refresh count — open folders re-list, closed ones forget their listing */
  gen: number;
  hidden: boolean;
  selected?: string | null;
  changes?: Map<string, Change>;
  actions?: TreeActions;
  onFile: (p: string) => void;
}

function RowMenu({
  path,
  dir,
  actions,
  children,
}: {
  path: string;
  dir: boolean;
  actions?: TreeActions;
  children: React.ReactNode;
}) {
  const t = useT();
  if (!actions) return <>{children}</>;
  const parent = dir ? path : path.replace(/[\\/][^\\/]*$/, "");
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        {actions.onNewFile && <ContextMenuItem onClick={() => actions.onNewFile!(parent)}>{t("ws.tree.newFile")}</ContextMenuItem>}
        {actions.onNewFolder && (
          <ContextMenuItem onClick={() => actions.onNewFolder!(parent)}>{t("ws.tree.newFolder")}</ContextMenuItem>
        )}
        {actions.onRename && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => actions.onRename!(path)}>{t("ws.tree.rename")}</ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        {actions.onCopyPath && <ContextMenuItem onClick={() => actions.onCopyPath!(path)}>{t("ws.tree.copyPath")}</ContextMenuItem>}
        {actions.onReveal && <ContextMenuItem onClick={() => actions.onReveal!(path)}>{t("ws.tree.reveal")}</ContextMenuItem>}
        {actions.onOpenIn && !!actions.openTargets?.length && (
          <>
            <ContextMenuSeparator />
            {actions.openTargets.map((tg) => (
              <ContextMenuItem key={tg.id} onClick={() => actions.onOpenIn!(path, tg)}>
                {t("ws.open.in", { name: tg.name })}
              </ContextMenuItem>
            ))}
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function FileRow({ path, name, ...c }: Common & { path: string; name: string }) {
  const Icon = fileIcon(name);
  const change = c.changes?.get(path);
  return (
    <RowMenu path={path} dir={false} actions={c.actions}>
      <button
        type="button"
        data-tree-path={path}
        className={cn(
          "flex w-full items-center gap-1.5 rounded px-1 py-[3px] text-left text-label text-foreground/80 hover:bg-accent hover:text-foreground",
          c.selected === path && "bg-accent text-foreground"
        )}
        style={{ paddingLeft: c.depth * 12 + 16 }}
        onClick={() => c.onFile(path)}
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 flex-1 truncate", change && CHANGE_CLS[change])}>{name}</span>
        {change && <span className={cn("shrink-0 pr-1 font-mono text-caption", CHANGE_CLS[change])}>{change}</span>}
      </button>
    </RowMenu>
  );
}

function DirNode({ path, name, ...c }: Common & { path: string; name: string }) {
  useTreeVersion(c.root);
  const open = treeState(c.root).open.has(path);
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  // only the newest listing lands — replies can arrive out of order
  const seq = useRef(0);
  const list = useCallback(() => {
    const n = ++seq.current;
    api
      .listDir(path, c.hidden)
      .catch(() => [] as DirEntry[])
      .then((l) => {
        if (n === seq.current) setEntries(l);
      });
  }, [path, c.hidden]);
  useEffect(() => {
    if (open && entries === null) list();
  }, [open, entries, list]);
  // Refresh re-lists open folders and forgets the closed ones' listings
  const seenGen = useRef(c.gen);
  useEffect(() => {
    if (seenGen.current === c.gen) return;
    seenGen.current = c.gen;
    if (open) list();
    else {
      seq.current++;
      setEntries(null);
    }
  }, [c.gen, open, list]);
  // a folder holding a changed file says so while closed
  const inside = !!c.changes && [...c.changes.keys()].some((k) => k.startsWith(path + "/"));
  return (
    <div>
      <RowMenu path={path} dir actions={c.actions}>
        <button
          type="button"
          className="flex w-full items-center gap-1 rounded px-1 py-[3px] text-left text-label text-muted-foreground hover:bg-accent hover:text-foreground"
          style={{ paddingLeft: c.depth * 12 + 4 }}
          onClick={() => setFolderOpen(c.root, path, !open)}
        >
          <ChevronRight className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />
          {open ? (
            <FolderOpen className="size-3.5 shrink-0 text-ring opacity-80" />
          ) : (
            <Folder className="size-3.5 shrink-0 text-ring opacity-80" />
          )}
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {inside && !open && <span className="mr-1 size-1.5 shrink-0 rounded-full bg-warn/80" />}
        </button>
      </RowMenu>
      {open && entries && <Tree {...c} entries={entries} base={path} depth={c.depth + 1} />}
      {open && entries === null && (
        <div className="py-1 text-muted-foreground" style={{ paddingLeft: c.depth * 12 + 20 }}>
          <Loader2 className="size-3 animate-spin" />
        </div>
      )}
    </div>
  );
}

function Tree({ entries, base, ...c }: Common & { entries: DirEntry[]; base: string }) {
  const t = useT();
  return (
    <div>
      {entries.map((e) =>
        e.is_dir ? (
          <DirNode key={e.name} {...c} path={`${base}/${e.name}`} name={e.name} />
        ) : (
          <FileRow key={e.name} {...c} path={`${base}/${e.name}`} name={e.name} />
        )
      )}
      {entries.length === 0 && (
        <div className="py-1 text-caption text-muted-foreground" style={{ paddingLeft: c.depth * 12 + 20 }}>
          {t("panel.empty")}
        </div>
      )}
    </div>
  );
}

/** The tree under `root`. `gen` = refresh count (bump it to re-list);
 *  `onListed` = the newest root listing landed (useTreeRefresh). Dotfiles
 *  show (list_dir still skips .git / .DS_Store) — the Files
 *  panel hid them while the explorer showed them, so one folder looked
 *  empty in one and full in the other. */
export function FileTree({
  root,
  gen,
  onFile,
  onListed,
  hidden = true,
  selected,
  changes,
  actions,
}: {
  root: string;
  gen: number;
  onFile: (p: string) => void;
  onListed?: () => void;
  hidden?: boolean;
  selected?: string | null;
  changes?: Map<string, Change>;
  actions?: TreeActions;
}) {
  const [entries, setEntries] = useState<DirEntry[] | null>(null);
  const seq = useRef(0);
  const listed = useRef(onListed);
  listed.current = onListed;
  useEffect(() => {
    const n = ++seq.current;
    api
      .listDir(root, hidden)
      .catch(() => [] as DirEntry[])
      .then((l) => {
        if (n !== seq.current) return;
        setEntries(l);
        listed.current?.();
      });
  }, [root, gen, hidden]);
  if (entries === null)
    return (
      <div className="p-3 text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
      </div>
    );
  return (
    <RowMenu path={root} dir actions={actions}>
      <div className="min-h-full pb-6">
        <Tree
          entries={entries}
          base={root}
          root={root}
          depth={0}
          gen={gen}
          hidden={hidden}
          selected={selected}
          changes={changes}
          actions={actions}
          onFile={onFile}
        />
      </div>
    </RowMenu>
  );
}
