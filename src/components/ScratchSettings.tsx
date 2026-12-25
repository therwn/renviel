import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { FolderOpen, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { api, confirmDialog } from "../api";
import { t, type I18nKey } from "../i18n";
import { IS_MAC } from "@/lib/platform";
import { archivedTitles, automationNames, totalSize, type ScratchLeftover } from "@/lib/scratch";
import { sizeText, type DiskSize } from "@/lib/worktree-options";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

// Settings → Data → Sessions without a project: the scratch folders
// (`~/.renviel/scratch/<day>-<hex>`, scratch.rs) that still hold files after
// their session was deleted or archived. A launch only removes the empty
// ones; these are listed when the person asks (Find), sized one at a time,
// and go to the Trash (the Recycle Bin on Windows) after a confirm. The
// backend checks each one again: one of the root's own real folders, used by
// no live session and no switched-on automation (a switched-off one is
// named in the row and the confirm).

export function ScratchSettings({ lang }: { lang?: string }) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(lang, k, v);
  // not a Mac = Windows (lib/platform)
  const toBin = T(IS_MAC ? "settings.data.scratch.toBin.mac" : "settings.data.scratch.toBin.win");
  const fromBin = T(IS_MAC ? "settings.data.scratch.fromBin.mac" : "settings.data.scratch.fromBin.win");
  // null = not looked yet; "loading" while the list is read
  const [rows, setRows] = useState<ScratchLeftover[] | "loading" | null>(null);
  const [sizes, setSizes] = useState<Record<string, DiskSize | null>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // a newer read wins; sizes of an older one stop
  const gen = useRef(0);
  useEffect(
    () => () => {
      gen.current++;
    },
    [],
  );

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setRows("loading");
    let list: ScratchLeftover[];
    try {
      list = await api.listScratchLeftovers();
    } catch (e) {
      if (mine === gen.current) {
        setRows([]);
        toastError(e);
      }
      return;
    }
    if (mine !== gen.current) return;
    setRows(list);
    setSizes({});
    for (const r of list) {
      const size = await api.scratchDiskSize(r.path).catch(() => null);
      if (mine !== gen.current) return;
      setSizes((s) => ({ ...s, [r.path]: size }));
    }
  }, []);

  const trash = async (picked: ScratchLeftover[]) => {
    const size = sizeText(totalSize(picked.map((r) => r.path), sizes));
    const archived = archivedTitles(picked);
    const autos = automationNames(picked);
    const body =
      picked.length === 1
        ? T("settings.data.scratch.confirmOne", { name: picked[0].name, size, toBin, fromBin })
        : T("settings.data.scratch.confirmAll", { n: picked.length, size, toBin, fromBin });
    const message = [
      body,
      archived.length ? T("settings.data.scratch.confirmArchived", { titles: archived.join(", ") }) : "",
      autos.length ? T("settings.data.scratch.confirmAutomations", { names: autos.join(", ") }) : "",
    ]
      .filter(Boolean)
      .join(" ");
    const title = T(picked.length === 1 ? "settings.data.scratch.confirmOneTitle" : "settings.data.scratch.confirmAllTitle", { toBin });
    if (!(await confirmDialog(message, title, { yes: "move" }))) return;
    setBusy(picked.length === 1 ? picked[0].path : "*");
    try {
      const out = await api.trashScratchFolders(picked.map((r) => r.path));
      const gone = new Set(out.removed);
      if (out.removed.length) toast.success(T("settings.data.scratch.done", { n: out.removed.length, toBin }));
      if (out.failed) toast.error(T("settings.data.scratch.failed", { n: out.failed, error: out.error ?? "?" }));
      setRows((list) => (Array.isArray(list) ? list.filter((r) => !gone.has(r.path)) : list));
    } catch (e) {
      toastError(e);
      void load();
    } finally {
      setBusy(null);
    }
  };

  const list = Array.isArray(rows) ? rows : null;
  const iconBtn =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  return (
    <div className="px-3.5 py-3" data-testid="scratch-settings">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium">{T("settings.data.scratch.label")}</div>
          <div className="mt-0.5 text-label leading-snug text-muted-foreground">{T("settings.data.scratch.desc", { toBin })}</div>
        </div>
        {rows === null ? (
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => void load()}>
            {T("settings.data.scratch.find")}
          </Button>
        ) : (
          <button
            type="button"
            onClick={() => void load()}
            disabled={rows === "loading" || busy !== null}
            aria-label={T("wto.list.refresh")}
            title={T("wto.list.refresh")}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <RefreshCw className={cn("size-3.5", rows === "loading" && "animate-spin")} aria-hidden />
          </button>
        )}
      </div>
      {rows === "loading" ? (
        <div className="mt-2 flex items-center gap-1.5 text-label text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {T("settings.data.scratch.loading")}
        </div>
      ) : list && list.length === 0 ? (
        <div className="mt-2 text-label text-muted-foreground">{T("settings.data.scratch.empty")}</div>
      ) : list ? (
        <>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-background/40">
            {list.map((r) => {
              const size = sizes[r.path];
              const who =
                [
                  r.archived.length ? T("settings.data.scratch.archived", { titles: r.archived.join(", ") }) : "",
                  r.automations?.length ? T("settings.data.scratch.automations", { names: r.automations.join(", ") }) : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || T("settings.data.scratch.deleted");
              return (
                <li key={r.path} className="flex items-center gap-2 px-2.5 py-1.5">
                  <div className="min-w-0 flex-1" title={r.path}>
                    <div className="truncate font-mono text-label">{r.name}</div>
                    <div className="truncate text-caption text-muted-foreground">{who}</div>
                  </div>
                  <span className="w-16 shrink-0 text-right text-caption tabular-nums text-muted-foreground">
                    {size === undefined ? T("wto.list.sizing") : size ? sizeText(size) : "–"}
                  </span>
                  <button
                    type="button"
                    onClick={() => void api.revealPath(r.path).catch((e) => toastError(e))}
                    aria-label={T("wto.list.reveal")}
                    title={T("wto.list.reveal")}
                    className={cn(iconBtn, "hover:bg-accent hover:text-foreground")}
                  >
                    <FolderOpen className="size-3.5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void trash([r])}
                    aria-label={T("settings.data.scratch.trashAria", { name: r.name, toBin })}
                    title={T("settings.data.scratch.trash", { toBin })}
                    className={cn(iconBtn, "hover:bg-destructive/10 hover:text-destructive")}
                  >
                    {busy === r.path ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Trash2 className="size-3.5" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
          {list.length > 1 && (
            <Button variant="outline" size="sm" className="mt-2.5 gap-1.5" disabled={busy !== null} onClick={() => void trash(list)}>
              {busy === "*" ? <Loader2 className="animate-spin" aria-hidden /> : <Trash2 aria-hidden />}
              {T("settings.data.scratch.trashAll", { n: list.length, toBin })}
            </Button>
          )}
        </>
      ) : null}
    </div>
  );
}
