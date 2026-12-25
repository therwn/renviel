import { useState } from "react";
import { ArrowUp, Check, GitBranch, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { QuickAction } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { altModKey } from "@/lib/platform";
import { actionLabel, quickActionProblem } from "@/lib/quick-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

// Settings → Shortcuts → Quick actions: the list (order = ⌥⌘1…9) and one
// add / edit form, staged like every other Settings field.

const EMPTY: QuickAction = { name: "", command: "", on_worktree: false };

export function QuickActionsEditor({ value, onChange }: { value: QuickAction[]; onChange: (v: QuickAction[]) => void }) {
  const t = useT();
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<QuickAction>(EMPTY);
  const others = value.filter((_, i) => i !== editing);
  const problem = draft.command.trim() || draft.name.trim() ? quickActionProblem(draft, others) : null;
  const reset = () => {
    setEditing(null);
    setDraft(EMPTY);
  };
  const save = () => {
    const entry = { name: draft.name.trim(), command: draft.command.trim(), on_worktree: !!draft.on_worktree };
    onChange(editing == null ? [...value, entry] : value.map((a, i) => (i === editing ? entry : a)));
    reset();
  };

  return (
    <>
      <div className="flex flex-col gap-2">
        {value.length === 0 && (
          <div className="rounded-xl border border-dashed border-border px-3.5 py-6 text-center text-label text-muted-foreground">
            {t("ws.qa.empty")}
          </div>
        )}
        {value.map((a, i) => (
          <div
            key={`${i}:${a.command}`}
            className={cn(
              "flex items-start gap-2.5 rounded-xl border bg-secondary/30 px-3 py-2.5",
              editing === i ? "border-ring" : "border-border"
            )}
          >
            <Play className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-body font-medium">
                <span className="truncate">{actionLabel(a)}</span>
                {i < 9 && <kbd className="shrink-0 font-mono text-caption font-normal text-muted-foreground">{altModKey(String(i + 1))}</kbd>}
                {a.on_worktree && (
                  <span className="flex shrink-0 items-center gap-0.5 rounded border border-border px-1 text-caption font-normal text-muted-foreground">
                    <GitBranch className="size-2.5" /> {t("ws.qa.worktreeBadge")}
                  </span>
                )}
              </div>
              <div className="truncate font-mono text-label text-muted-foreground">{a.command}</div>
            </div>
            {i > 0 && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("ws.qa.up", { name: actionLabel(a) })}
                title={t("ws.qa.up", { name: actionLabel(a) })}
                className="text-muted-foreground"
                onClick={() => {
                  const next = [...value];
                  [next[i - 1], next[i]] = [next[i], next[i - 1]];
                  onChange(next);
                  reset();
                }}
              >
                <ArrowUp />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("ws.qa.edit", { name: actionLabel(a) })}
              title={t("ws.qa.edit", { name: actionLabel(a) })}
              className="text-muted-foreground"
              onClick={() => {
                setEditing(i);
                setDraft({ ...EMPTY, ...a });
              }}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("ws.qa.delete", { name: actionLabel(a) })}
              title={t("ws.qa.delete", { name: actionLabel(a) })}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => {
                onChange(value.filter((_, j) => j !== i));
                reset();
              }}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-2 rounded-xl border border-border p-3">
        <div className="text-label font-medium">
          {editing != null ? t("ws.qa.edit", { name: actionLabel(value[editing]) }) : t("ws.qa.new")}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
          <Input
            value={draft.name}
            placeholder={t("ws.qa.namePlaceholder")}
            aria-label={t("ws.qa.name")}
            className="text-label"
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
          <Input
            value={draft.command}
            placeholder={t("ws.qa.commandPlaceholder")}
            aria-label={t("ws.qa.command")}
            aria-invalid={problem === "ws.qa.err.command"}
            className="text-label"
            onChange={(e) => setDraft((d) => ({ ...d, command: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && draft.command.trim() && !problem) save();
            }}
          />
        </div>
        <label className="flex items-center gap-2 text-label">
          <Checkbox
            checked={!!draft.on_worktree}
            onChange={(e) => setDraft((d) => ({ ...d, on_worktree: e.target.checked }))}
          />
          {t("ws.qa.onWorktree")}
        </label>
        {problem && <div className="text-label text-destructive">{t(problem)}</div>}
        <div className="flex justify-end gap-2">
          {editing != null && (
            <Button variant="ghost" size="sm" onClick={reset}>
              {t("ws.common.cancel")}
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!draft.command.trim() || !!problem} onClick={save}>
            {editing != null ? <Check /> : <Plus />}
            {editing != null ? t("ws.qa.update") : t("ws.qa.add")}
          </Button>
        </div>
      </div>
    </>
  );
}
