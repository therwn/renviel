// The session's blocks (2026-10-25, owner: a column inside the chat): what
// the session runs on, how full its context
// is, the MCP servers its account gets, what it changed and made, and what is
// running. Chat draws them as a column at its right while it is wide enough;
// a click on a block's title folds it, the icon beside it (on hover) opens the
// side panel (or page) that holds the rest, and a block is dragged by its
// title to another place (⌥↑/↓ or Alt+↑/↓ from the keyboard; the order is kept per
// viewer, lib/overview-order.ts). Nothing here changes anything by itself.
import { mcpLacksKey, reaches } from "@/lib/mcp-access";
import { clockText, dec, unit } from "@/lib/locale-number";
import { useRunningTurns } from "@/lib/running-turns";
import { showInvisible } from "@/lib/untrusted";
import { stepLabel } from "@/lib/tool-label";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useLiveSort } from "@/hooks/useLiveSort";
import { placeSubset } from "@/lib/live-sort";
import { Brain, Check, X, ChevronDown, Cpu, GripVertical, PanelRight, FilePlus2, FileDiff, Folder, GitBranch, LayoutDashboard, ListChecks, Plug, Zap } from "lucide-react";
import { SHOW_VISUAL_EVENT, sessionVisuals, type ShowVisual } from "@/lib/visuals";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { api, type Profile, type RunningTurn, type Session, type Settings } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { altKey, baseName } from "@/lib/platform";
import { accountCaption, uniqueAccountName } from "@/lib/account-name";
import { defaultModelFor, effortLabel, effortModel, effortOptionsFor, modelInUse, PERSISTENT, persistentAllowed, runsPersistent, shownEffort, shownModel, useAccountModels, useConfiguredModel } from "@/lib/models";
import { sessionFiles } from "@/lib/session-history";
import { providerSpec } from "../providers";
import { permModeFor } from "@/lib/permission";
import { McpLogo } from "../mcp-logos";
import { ProviderLogo } from "./Sidebar";
import type { PanelId } from "@/lib/layout";
import { readOrder, saveOrder, stepBlock } from "@/lib/overview-order";
import { DevServerRows, useAgentServers, useDevServers } from "./DevServers";
import { GLOBAL_BUDGET, MEMORY_FULL, PROJECT_BUDGET, budgetFor, notesInTurn, proposalsFor, useMemory } from "@/lib/memory";
import { codeText } from "@/lib/backend-codes";

const CLOSED_KEY = "renviel-overview-closed";
/** the blocks, in their first order */
const BLOCK_IDS = ["env", "dev", "memory", "context", "mcp", "changes", "outputs", "visuals", "work"] as const;
/** how many visuals the Visuals block lists, newest first */
const MAX_VISUALS = 8;
/** how many new files the Outputs block lists before "N more" */
const MAX_OUTPUTS = 8;

/** someone who never folded a block sees only these open; a saved choice
 *  stays as it was */
const OPEN_FIRST = ["changes", "context"];

function readClosed(): Set<string> {
  try {
    const saved = localStorage.getItem(CLOSED_KEY);
    if (saved === null) return new Set(BLOCK_IDS.filter((id) => !OPEN_FIRST.includes(id)));
    const v = JSON.parse(saved);
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** What makes a block movable: the press on its header that starts a drag,
 *  whether it is the one moving, and Alt+↑/↓. */
type DragBind = {
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onStep: (dir: -1 | 1) => void;
  dragging: boolean;
};

/** One block: a header whose title folds it (remembered per viewer) and
 *  drags it, an icon that opens the rest in its panel, and its rows. */
function Block({
  id,
  title,
  aside,
  closed,
  onToggle,
  onOpen,
  openLabel,
  drag,
  children,
}: {
  id: string;
  title: string;
  aside?: ReactNode;
  closed: boolean;
  onToggle: (id: string) => void;
  /** opens the side panel (or page) with the rest of it */
  onOpen?: () => void;
  openLabel?: string;
  drag: DragBind;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <section
      // a card of its own on the Overview's background (owner, 2026-11-27: the unframed
      // blocks didn't stand apart from it)
      className={cn(
        "relative mb-2 rounded-lg bg-block py-1.5",
        drag.dragging && "z-10 cursor-grabbing rounded-lg bg-background shadow-lg ring-1 ring-ring/30"
      )}
      data-overview-block={id}
      data-sort-id={id}
    >
      <div
        className="group/blk relative flex min-h-6 touch-none items-center gap-1 pl-3 pr-2"
        onPointerDown={drag.onPointerDown}
      >
        <GripVertical
          className="pointer-events-none absolute left-0.5 size-3 text-muted-foreground opacity-0 transition-opacity group-hover/blk:opacity-60"
          aria-hidden
        />
        <button
          type="button"
          onClick={() => onToggle(id)}
          onKeyDown={(e) => {
            if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            drag.onStep(e.key === "ArrowUp" ? -1 : 1);
          }}
          aria-expanded={!closed}
          title={t("ov.move", { key: altKey("↑/↓") })}
          className="flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-md text-left text-label font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="truncate">{title}</span>
          <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", closed && "-rotate-90")} aria-hidden />
        </button>
        {onOpen && (
          <button
            type="button"
            data-no-drag
            onClick={onOpen}
            title={openLabel}
            aria-label={openLabel}
            className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/blk:opacity-100"
          >
            <PanelRight className="size-3.5" aria-hidden />
          </button>
        )}
        {aside && <span className="flex shrink-0 items-center pl-1">{aside}</span>}
      </div>
      {!closed && <div className="flex flex-col gap-0.5 px-1.5 pb-1">{children}</div>}
    </section>
  );
}

/** A row in a block: an icon, a text, an optional value at the right. A row
 *  with `onClick` is a button. */
function Row({ icon, children, value, onClick, title }: { icon: ReactNode; children: ReactNode; value?: ReactNode; onClick?: () => void; title?: string }) {
  const cls = "flex w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1 text-left text-body";
  const body = (
    <>
      <span className="grid size-4 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {value != null && <span className="shrink-0 text-label tabular-nums text-muted-foreground">{value}</span>}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} title={title} className={cn(cls, "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}>
      {body}
    </button>
  ) : (
    <div className={cls} title={title}>
      {body}
    </div>
  );
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${dec((n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0))}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function elapsed(fromSec: number, nowSec: number): string {
  const s = Math.max(0, Math.round(nowSec - fromSec));
  return s >= 3600 ? `${Math.floor(s / 3600)}${unit("h")} ${Math.floor((s % 3600) / 60)}${unit("m")}` : clockText(s);
}

export function OverviewPanel({
  session,
  profiles,
  settings,
  running,
  visible,
  queued,
  onOpenPanel,
  onOpenSettings,
  onOpenFile,
  onOpenLink,
}: {
  session: Session;
  profiles: Profile[];
  settings: Settings | null;
  running: boolean;
  visible: boolean;
  /** messages waiting in this session's queue */
  queued: number;
  onOpenPanel: (p: PanelId) => void;
  onOpenSettings: (cat: "mcp" | "memory") => void;
  /** a path inside the session's folder, or an absolute one */
  onOpenFile: (path: string) => void;
  /** an address in the in-app browser */
  onOpenLink: (url: string) => void;
}) {
  const t = useT();
  const [closed, setClosed] = useState(readClosed);
  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(CLOSED_KEY, JSON.stringify([...next]));
      } catch {
        // storage can be unavailable: folding is only a convenience
      }
      return next;
    });

  const files = useMemo(() => sessionFiles(session), [session]);
  const outputs = files.filter((f) => f.status === "A");
  // the visuals its agents showed: a click brings the card into view
  const visuals = useMemo(() => sessionVisuals(session.messages), [session.messages]);
  const showVisual = (v: { id: string; title: string; owner: string }) =>
    globalThis.dispatchEvent(new CustomEvent<ShowVisual>(SHOW_VISUAL_EVENT, { detail: { session: session.id, id: v.id, title: v.title, owner: v.owner } }));
  // the blocks' order: dragged live by a title (useLiveSort), kept per viewer;
  // New files shows only when there are some
  const [order, setOrder] = useState(() => readOrder(BLOCK_IDS));
  const listRef = useRef<HTMLDivElement>(null);
  const dev = useDevServers(session.id, session.workdir);
  const agentServers = useAgentServers(session.id);
  const devShown = dev.servers.length > 0 || agentServers.length > 0;
  const memory = useMemory(session.id);
  const projectKey = memory.view?.project?.[0] ?? null;
  const waiting = proposalsFor(memory.proposals, projectKey);
  // only the notes turns carry (the start of each file) count
  const notes = notesInTurn(memory.view?.global ?? "", GLOBAL_BUDGET) + notesInTurn(memory.view?.project?.[2] ?? "", PROJECT_BUDGET);
  const keepNote = (id: string, key: string) =>
    void api.memoryResolve(id, true).catch((e) => {
      if (String(e) !== MEMORY_FULL) return void toast.error(codeText(e));
      toast.error(t("ov.memory.full", { n: budgetFor(key) }), {
        action: { label: t("ov.memory.edit"), onClick: () => onOpenSettings("memory") },
      });
    });
  const servers = (settings?.mcp_servers ?? []).filter((s) => reaches(s, session.profile_id) && !mcpLacksKey(s));
  // Environment and Context show in every session; every other block only while it has
  // something (owner, 2026-11-27: an MCP block with no servers says nothing)
  const has: Record<string, boolean> = {
    outputs: outputs.length > 0,
    visuals: visuals.length > 0,
    dev: devShown,
    memory: waiting.length > 0 || notes > 0,
    mcp: servers.length > 0,
    changes: files.length > 0,
    work: running || queued > 0,
  };
  const shown = order.filter((id) => has[id] ?? true);
  const shownRef = useRef<string[]>(shown);
  shownRef.current = shown;
  const sort = useLiveSort({
    rootRef: listRef,
    ids: shown,
    onChange: (next) => setOrder((o) => placeSubset(o, next)),
    onCommit: (next) =>
      setOrder((o) => {
        const full = placeSubset(o, next);
        saveOrder(full);
        return full;
      }),
  });
  const bind = (id: string): DragBind => ({
    onPointerDown: (e) => {
      if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
      sort.onPointerDown(id, e);
    },
    onStep: (dir) =>
      setOrder((o) => {
        const next = stepBlock(o, shownRef.current, id, dir);
        saveOrder(next);
        return next;
      }),
    dragging: sort.dragging === id,
  });

  const profile = profiles.find((p) => p.id === session.profile_id);
  const provider = profile?.provider ?? null;
  const spec = provider ? providerSpec(provider) : null;

  // the branch: a branch folder's own, else what git says (read while shown)
  const [branch, setBranch] = useState<string | null>(session.worktree?.branch ?? null);
  useEffect(() => {
    if (!visible) return;
    if (session.worktree) {
      setBranch(session.worktree.branch);
      return;
    }
    let alive = true;
    api
      .gitStatus(session.id)
      .then((g) => alive && setBranch(g.repo ? g.branch : null))
      .catch(() => alive && setBranch(null));
    return () => {
      alive = false;
    };
  }, [visible, session.id, session.worktree, session.updated_at]);

  // the turn in flight: its step and time, read every 2 s while shown
  // (the window's one shared poll: lib/running-turns.ts)
  const turns = useRunningTurns(visible && running);
  const turn: RunningTurn | null = turns.find((r) => r.session_id === session.id) ?? null;
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!visible || !running) return;
    setNow(Date.now() / 1000);
    const h = setInterval(() => setNow(Date.now() / 1000), 2000);
    return () => clearInterval(h);
  }, [visible, running]);

  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const pathOf = (f: (typeof files)[number]) => (f.folder ? `${f.folder.replace(/[\\/]$/, "")}/${f.path}` : f.path);


  // the model the composer's picker shows (no "Auto": the CLI's own default by name)
  const listed = useAccountModels(provider, profile?.id);
  const configured = useConfiguredModel(session.id, session.profile_id, session.workdir);
  const modelId = shownModel(session.model ?? defaultModelFor(profile, settings?.models), listed, session.last_model, configured);
  const modelInfo = modelId ? listed?.find((m) => m.slug === modelId) : undefined;
  const model = modelId ? modelInUse(modelInfo, modelId) : null;
  const effort = provider
    ? listed
      ? runsPersistent(session.effort, persistentAllowed(settings), modelInfo) ? PERSISTENT : shownEffort(effortOptionsFor(provider, listed, effortModel(session.model ?? defaultModelFor(profile, settings?.models), modelId, configured)), session.effort, settings?.efforts?.[provider], modelInfo?.default_effort)
      : (session.effort ?? settings?.efforts?.[provider] ?? null)
    : null;
  const permId = provider ? permModeFor(settings, provider, session) : undefined;
  const perm = spec?.perm.find((o) => o.id === permId);
  const permLabel = perm ? ((perm as { labelKey?: Parameters<typeof t>[0] }).labelKey ? t((perm as { labelKey: Parameters<typeof t>[0] }).labelKey) : perm.label) : null;

  // a CLI may give the window and not how full it is (Grok Build after a turn
  // of several requests): that isn't 0 %
  const used = session.context_used || null;
  const window = session.context_window ?? 0;
  const pct = window > 0 && used !== null ? Math.min(100, Math.round((used / window) * 100)) : null;

  const nodes: Record<(typeof BLOCK_IDS)[number], ReactNode> = {
    env: (
      <Block id="env" drag={bind("env")} title={t("ov.env")} closed={closed.has("env")} onToggle={toggle} onOpen={() => onOpenPanel("files")} openLabel={t("panel.tab.files")}>
        {profile && provider && (
          <Row icon={<ProviderLogo provider={provider} />} title={accountCaption(profile, profiles)}>
            {uniqueAccountName(profile, profiles)}
          </Row>
        )}
        {spec?.model !== false && (
          <Row icon={<Cpu />} value={effort ? effortLabel(effort, t) : undefined}>
            {model ?? (listed ? t("chat.model.cliChoice") : "…")}
          </Row>
        )}
        {spec?.model === false && effort && <Row icon={<Zap />}>{effortLabel(effort, t)}</Row>}
        {perm && permLabel && (
          <Row icon={<perm.icon className={perm.full ? "text-warn" : undefined} />}>
            <span className={perm.full ? "text-warn" : undefined}>{permLabel}</span>
          </Row>
        )}
        <Row
          icon={<Folder />}
          title={session.workdir}
          onClick={() => void api.revealPath(session.workdir).catch((e) => toastError(e))}
        >
          {baseName(session.worktree?.origin ?? session.workdir)}
        </Row>
        {branch && <Row icon={<GitBranch />}>{branch.replace(/^renviel\//, "")}</Row>}
      </Block>
    ),
    dev:
      devShown ? (
        <Block
          id="dev"
          drag={bind("dev")}
          title={t("ov.dev")}
          closed={closed.has("dev")}
          onToggle={toggle}
          aside={<span className="text-label tabular-nums text-muted-foreground">{dev.servers.filter((x) => x.status === "ready").length + agentServers.length || ""}</span>}
        >
          <DevServerRows sessionId={session.id} servers={dev.servers} agent={agentServers} reload={dev.reload} onOpenLink={onOpenLink} />
        </Block>
      ) : null,
    memory:
      waiting.length > 0 || notes > 0 ? (
        <Block
          id="memory"
          drag={bind("memory")}
          title={t("ov.memory")}
          closed={closed.has("memory")}
          onToggle={toggle}
          onOpen={() => onOpenSettings("memory")}
          openLabel={t("ov.memory.edit")}
          aside={waiting.length > 0 ? <span className="text-label tabular-nums text-warn">{waiting.length}</span> : undefined}
        >
          {waiting.map((p) => (
            <div key={p.id} className="flex flex-col gap-1 rounded-md px-1.5 py-1" data-testid="memory-proposal">
              <span className="text-caption text-muted-foreground">{p.key === "global" ? t("ov.memory.proposedGlobal") : t("ov.memory.proposedProject")}</span>
              <span className="whitespace-pre-wrap break-words text-body">{showInvisible(p.text)}</span>
              <span className="flex gap-1">
                <button
                  type="button"
                  onClick={() => keepNote(p.id, p.key)}
                  className="inline-flex h-6 items-center gap-1 rounded-full bg-secondary px-2.5 text-label font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Check className="size-3" aria-hidden />
                  {t("ov.memory.accept")}
                </button>
                <button
                  type="button"
                  onClick={() => void api.memoryResolve(p.id, false).catch((e) => toast.error(codeText(e)))}
                  className="inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-label text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3" aria-hidden />
                  {t("ov.memory.reject")}
                </button>
              </span>
            </div>
          ))}
          {notes > 0 && (
            <Row icon={<Brain />} onClick={() => onOpenSettings("memory")}>
              <span className="text-muted-foreground">{t("ov.memory.notes", { n: notes })}</span>
            </Row>
          )}
        </Block>
      ) : null,
    context: (
      <Block
        id="context"
        drag={bind("context")}
        title={t("ov.context")}
        closed={closed.has("context")}
        onToggle={toggle}
        aside={
          pct != null ? (
            <span className="flex items-center gap-2 text-label tabular-nums text-muted-foreground">
              {pct}%
              <span className="h-1.5 w-10 overflow-hidden rounded-full bg-foreground/10">
                <span className={cn("block h-full rounded-full", pct >= 85 ? "bg-warn" : "bg-foreground/60")} style={{ width: `${pct}%` }} />
              </span>
            </span>
          ) : undefined
        }
      >
        <div className="px-1.5 py-1 text-label text-muted-foreground">
          {pct != null && used !== null
            ? t("ov.contextUsed", { used: fmtTokens(used), window: fmtTokens(window) })
            : window > 0
              ? t("ov.contextWindow", { window: fmtTokens(window) })
              : t("ov.contextNone")}
        </div>
      </Block>
    ),
    mcp: (
      <Block
        id="mcp"
        drag={bind("mcp")}
        title={t("ov.mcp")}
        closed={closed.has("mcp")}
        onToggle={toggle}
        onOpen={() => onOpenSettings("mcp")}
        openLabel={t("ov.mcp")}
        aside={<span className="text-label tabular-nums text-muted-foreground">{servers.length}</span>}
      >
        {servers.length === 0 ? (
          <Row icon={<Plug />} onClick={() => onOpenSettings("mcp")}>
            <span className="text-muted-foreground">{t("ov.mcpNone")}</span>
          </Row>
        ) : (
          servers.map((s) => (
            <Row key={s.name} icon={<McpLogo id={s.name} mono className="size-3.5 rounded-sm" />} onClick={() => onOpenSettings("mcp")}>
              {s.name}
            </Row>
          ))
        )}
      </Block>
    ),
    changes: (
      <Block
        id="changes"
        drag={bind("changes")}
        title={t("ov.changes")}
        closed={closed.has("changes")}
        onToggle={toggle}
        onOpen={() => onOpenPanel("changes")}
        openLabel={t("ws.panel.changes")}
        aside={
          files.length > 0 ? (
            <span className="text-label tabular-nums">
              <span className="text-ok">+{added}</span> <span className="text-destructive">−{removed}</span>
            </span>
          ) : undefined
        }
      >
        {files.length === 0 ? (
          <div className="px-1.5 py-1 text-label text-muted-foreground">{t("ov.changesNone")}</div>
        ) : (
          <div className="flex items-center gap-2 px-1.5 py-1">
            <span className="flex-1 text-label text-muted-foreground">{files.length === 1 ? t("ov.changesFile") : t("ov.changesFiles", { n: files.length })}</span>
            <button
              type="button"
              onClick={() => onOpenPanel("changes")}
              className="inline-flex h-7 items-center gap-1.5 rounded-full bg-secondary px-3 text-label font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <FileDiff className="size-3.5" aria-hidden />
              {t("ov.commit")}
            </button>
          </div>
        )}
      </Block>
    ),
    outputs: outputs.length > 0 ? (
        <Block id="outputs" drag={bind("outputs")} title={t("ov.outputs")} closed={closed.has("outputs")} onToggle={toggle} onOpen={() => onOpenPanel("files")} openLabel={t("panel.tab.files")}>
          {outputs.slice(0, MAX_OUTPUTS).map((f) => (
            <Row key={pathOf(f)} icon={<FilePlus2 />} title={pathOf(f)} onClick={() => onOpenFile(pathOf(f))}>
              {baseName(f.path)}
            </Row>
          ))}
          {outputs.length > MAX_OUTPUTS && (
            <Row icon={<FileDiff />} onClick={() => onOpenPanel("changes")}>
              <span className="text-muted-foreground">{t("ov.outputsMore", { n: outputs.length - MAX_OUTPUTS })}</span>
            </Row>
          )}
        </Block>
      ) : null,
    visuals: visuals.length > 0 ? (
        <Block id="visuals" drag={bind("visuals")} title={t("ov.visuals")} closed={closed.has("visuals")} onToggle={toggle}>
          {visuals.slice(0, MAX_VISUALS).map((v) => (
            <Row key={v.id} icon={<LayoutDashboard />} title={v.title || t("visual.untitled")} onClick={() => showVisual(v)}>
              {showInvisible(v.title) || t("visual.untitled")}
            </Row>
          ))}
          {visuals.length > MAX_VISUALS && <div className="px-1.5 py-1 text-label text-muted-foreground">{t("ov.visualsMore", { n: visuals.length - MAX_VISUALS })}</div>}
        </Block>
      ) : null,
    work: (
      <Block id="work" drag={bind("work")} title={t("ov.work")} closed={closed.has("work")} onToggle={toggle} onOpen={() => onOpenPanel("tasks")} openLabel={t("ws.panel.tasks")}>
        {running ? (
          <Row
            icon={<span className="size-2 animate-pulse rounded-full bg-muted-foreground" aria-hidden />}
            value={turn ? elapsed(turn.started, now) : undefined}
            onClick={() => onOpenPanel("tasks")}
          >
            {turn?.step ? stepLabel(turn.step, t) : t("tray.thinking")}
          </Row>
        ) : (
          <div className="px-1.5 py-1 text-label text-muted-foreground">{t("ov.workNone")}</div>
        )}
        {queued > 0 && (
          <Row icon={<ListChecks />} onClick={() => onOpenPanel("tasks")}>
            {t("ov.queued", { n: queued })}
          </Row>
        )}
      </Block>
    ),
  };

  return (
    <div ref={listRef} className="relative flex h-full w-full flex-col overflow-y-auto py-2 pl-1 pr-3" data-testid="overview-panel">
      {shown.map((id) => (
        <div key={id} className="contents">
          {nodes[id as keyof typeof nodes]}
        </div>
      ))}
    </div>
  );
}
