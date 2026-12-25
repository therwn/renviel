import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { FolderOpen, GitBranch, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api, confirmDialog } from "../api";
import { t, type I18nKey } from "../i18n";
import { baseName } from "@/lib/platform";
import {
  removable,
  sizeText,
  unusedClean,
  worktreeErrorText,
  type DiskSize,
  type WorktreeRow,
} from "@/lib/worktree-options";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Row, Switch } from "./SettingsParts";

// Settings → Data → Branch folders: what `~/.renviel/worktrees` holds (one
// folder per session that worked on its own branch), read from the backend
// when the page opens. A removal applies at once, like the other Data actions,
// and only ever takes a clean folder no session uses (worktrees.rs checks it
// again); sizes are counted one folder at a time after the list is shown.

const STATE_KEY: Record<WorktreeRow["state"], I18nKey> = {
  clean: "wto.state.clean",
  changes: "wto.state.changes",
  unknown: "wto.state.unknown",
};

/** the waits the setting offers (days unused; 0 = never by age) */
export const CLEANUP_DAYS = [0, 7, 14, 30, 60, 90] as const;
export type WorktreeCleanup = { after_days: number; on_merge: boolean };

/** Settings → Data → Branch folders: remove unused clean folders by themselves
 *  (worktrees.rs `start_cleanup`, at launch and every 6 hours). Staged with
 *  the rest of the page; off by default. */
export function WorktreeCleanupRows({
  lang,
  value,
  onChange,
}: {
  lang?: string;
  value: WorktreeCleanup | undefined;
  onChange: (v: WorktreeCleanup) => void;
}) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(lang, k, v);
  const cur = value ?? { after_days: 0, on_merge: false };
  // a wait the list doesn't offer (an older file) still shows as itself
  const days = CLEANUP_DAYS.includes(cur.after_days as (typeof CLEANUP_DAYS)[number]) ? CLEANUP_DAYS : [...CLEANUP_DAYS, cur.after_days].sort((a, b) => a - b);
  return (
    <>
      <Row label={T("arv.clean.label")} desc={T("arv.clean.desc")}>
        <Select value={String(cur.after_days)} onValueChange={(v) => onChange({ ...cur, after_days: Number(v) })}>
          <SelectTrigger aria-label={T("arv.clean.after")} data-testid="worktree-cleanup-days">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {days.map((d) => (
              <SelectItem key={d} value={String(d)}>
                {d === 0 ? T("arv.clean.off") : T("arv.clean.days", { n: d })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      <Row label={T("arv.clean.merged")}>
        <Switch label={T("arv.clean.merged")} checked={cur.on_merge} onChange={(on_merge) => onChange({ ...cur, on_merge })} />
      </Row>
    </>
  );
}

export function WorktreesSettings({ lang }: { lang?: string }) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(lang, k, v);
  const [rows, setRows] = useState<WorktreeRow[] | null>(null);
  const [sizes, setSizes] = useState<Record<string, DiskSize | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // a newer read wins; sizes of an older one stop
  const gen = useRef(0);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setRows(null);
    let list: WorktreeRow[];
    try {
      list = await api.listWorktrees();
    } catch (e) {
      if (mine === gen.current) {
        setRows([]);
        toast.error(t(lang, "wto.err.list", { error: String(e) }));
      }
      return;
    }
    if (mine !== gen.current) return;
    setRows(list);
    setSizes({});
    // one at a time: a folder full of dependencies takes a while to count
    for (const r of list) {
      const size = await api.worktreeDiskSize(r.path).catch(() => null);
      if (mine !== gen.current) return;
      setSizes((s) => ({ ...s, [r.path]: size }));
    }
  }, [lang]);

  useEffect(() => {
    void load();
    return () => {
      gen.current++;
    };
  }, [load]);

  const removeOne = async (r: WorktreeRow) => {
    const branch = r.branch ?? baseName(r.path);
    const ok = await confirmDialog(
      T("wto.confirm.one", { branch, repo: r.repo ? baseName(r.repo) : "?" }),
      T("wto.confirm.oneTitle"),
      { yes: "remove" },
    );
    if (!ok) return;
    setBusy(r.path);
    try {
      await api.removeWorktree(r.path);
      toast.success(T("wto.removed"), { description: branch });
      setRows((list) => list?.filter((x) => x.path !== r.path) ?? list);
    } catch (e) {
      toast.error(worktreeErrorText(e));
      void load();
    } finally {
      setBusy(null);
    }
  };

  const removeUnused = async (n: number) => {
    if (!(await confirmDialog(T("wto.confirm.all", { n }), T("wto.confirm.allTitle"), { yes: "remove" }))) return;
    setBusy("*");
    try {
      const out = await api.removeUnusedWorktrees();
      toast.success(T("wto.removedMany", { n: out.removed.length }), {
        description: out.failed ? T("wto.removedFailed", { n: out.failed }) : undefined,
      });
    } catch (e) {
      toast.error(worktreeErrorText(e));
    } finally {
      setBusy(null);
      void load();
    }
  };

  const unused = rows ? unusedClean(rows) : [];
  return (
    <div className="px-3.5 py-3" data-testid="worktrees-settings">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium">{T("wto.list.label")}</div>
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">{T("wto.list.desc")}</div>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={rows === null || busy !== null}
          aria-label={T("wto.list.refresh")}
          title={T("wto.list.refresh")}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <RefreshCw className={cn("size-3.5", rows === null && "animate-spin")} aria-hidden />
        </button>
      </div>
      {rows === null ? (
        <div className="mt-2 flex items-center gap-1.5 text-label text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {T("wto.list.loading")}
        </div>
      ) : rows.length === 0 ? (
        <div className="mt-2 text-label text-muted-foreground">{T("wto.list.empty")}</div>
      ) : (
        <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-background/40">
          {rows.map((r) => {
            const size = sizes[r.path];
            const who =
              r.sessions.length === 0
                ? T("wto.list.unused")
                : r.sessions.length === 1
                  ? T("wto.list.usedBy", { title: r.sessions[0].title })
                  : T("wto.list.usedByMany", { n: r.sessions.length });
            // a detached HEAD (or a folder git can't read) is named by its folder
            const branch = r.branch ?? baseName(r.path);
            const where = [
              r.repo ? baseName(r.repo) : baseName(r.path.replace(/[\\/][^\\/]*$/, "")),
              !r.branch && r.state !== "unknown" ? T("wto.list.detached") : "",
              who,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li key={r.path} className="flex items-center gap-2 px-2.5 py-1.5">
                <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1" title={r.path}>
                  <div className="truncate font-mono text-label">{branch}</div>
                  <div className="truncate text-caption text-muted-foreground">{where}</div>
                </div>
                <StatusBadge tone={r.state === "clean" ? "green" : r.state === "changes" ? "amber" : "neutral"}>
                  {T(STATE_KEY[r.state])}
                </StatusBadge>
                <span className="w-16 shrink-0 text-right text-caption tabular-nums text-muted-foreground">
                  {size === undefined ? T("wto.list.sizing") : size ? sizeText(size) : "–"}
                </span>
                <button
                  type="button"
                  onClick={() => void api.revealPath(r.path).catch((e) => toastError(e))}
                  aria-label={T("wto.list.reveal")}
                  title={T("wto.list.reveal")}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <FolderOpen className="size-3.5" aria-hidden />
                </button>
                {removable(r) ? (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void removeOne(r)}
                    aria-label={T("wto.list.removeAria", { name: branch })}
                    title={T("wto.list.remove")}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {busy === r.path ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Trash2 className="size-3.5" aria-hidden />}
                  </button>
                ) : (
                  // keeps the columns in line; nothing to press
                  <span className="size-6 shrink-0" aria-hidden />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {unused.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2.5 gap-1.5"
          disabled={busy !== null}
          onClick={() => void removeUnused(unused.length)}
        >
          {busy === "*" ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
          {T("wto.list.removeUnused", { n: unused.length })}
        </Button>
      )}
    </div>
  );
}
