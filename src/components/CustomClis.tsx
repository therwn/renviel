import { useState } from "react";
import { Check, Pencil, Plus, SquareTerminal, Trash2 } from "lucide-react";
import type { CustomCli } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { CUSTOM_CLI_MAX, cliLabel, cliLine, customCliProblem, joinArgs, newCliId, splitArgs } from "@/lib/custom-cli";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";

// Settings → Shortcuts → Custom CLIs: tools Renviel has no integration for,
// opened from the terminal panel's + menu (custom_cli.rs). A program and its
// arguments (one line of text here, kept as a list), an On switch per entry.
// Staged like every other Settings field.

type Draft = { name: string; command: string; argsText: string };
const EMPTY: Draft = { name: "", command: "", argsText: "" };

export function CustomClisEditor({ value, onChange }: { value: CustomCli[]; onChange: (v: CustomCli[]) => void }) {
  const t = useT();
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const others = value.filter((_, i) => i !== editing);
  const touched = !!(draft.command.trim() || draft.name.trim() || draft.argsText.trim());
  const problem = editing == null && value.length >= CUSTOM_CLI_MAX ? "ws.cli.err.many" : touched ? customCliProblem(draft, others) : null;
  const reset = () => {
    setEditing(null);
    setDraft(EMPTY);
  };
  const save = () => {
    const args = splitArgs(draft.argsText) ?? [];
    const base = { name: draft.name.trim(), command: draft.command.trim(), args };
    onChange(
      editing == null
        ? [...value, { ...base, id: newCliId(), enabled: true }]
        : value.map((c, i) => (i === editing ? { ...c, ...base } : c))
    );
    reset();
  };

  return (
    <>
      <div className="flex flex-col gap-2">
        {value.length === 0 && (
          <div className="rounded-xl border border-dashed border-border px-3.5 py-6 text-center text-label text-muted-foreground">{t("ws.cli.empty")}</div>
        )}
        {value.map((c, i) => (
          <div
            key={c.id}
            className={cn("flex items-start gap-2.5 rounded-xl border bg-secondary/30 px-3 py-2.5", editing === i ? "border-ring" : "border-border", !c.enabled && "opacity-70")}
          >
            <SquareTerminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-body font-medium">
                <span className="truncate">{cliLabel(c)}</span>
                {!c.enabled && <span className="shrink-0 rounded border border-border px-1 text-caption font-normal text-muted-foreground">{t("ws.cli.off")}</span>}
              </div>
              <div className="truncate font-mono text-label text-muted-foreground">{cliLine(c)}</div>
            </div>
            <label className="mt-0.5 flex shrink-0 items-center gap-1 text-label text-muted-foreground" title={t("ws.cli.toggle", { name: cliLabel(c) })}>
              <Checkbox
                checked={c.enabled}
                aria-label={t("ws.cli.toggle", { name: cliLabel(c) })}
                onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))}
              />
              {t("ws.cli.enabled")}
            </label>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("ws.cli.edit", { name: cliLabel(c) })}
              title={t("ws.cli.edit", { name: cliLabel(c) })}
              className="text-muted-foreground"
              onClick={() => {
                setEditing(i);
                setDraft({ name: c.name, command: c.command, argsText: joinArgs(c.args) ?? c.args.join(" ") });
              }}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("ws.cli.delete", { name: cliLabel(c) })}
              title={t("ws.cli.delete", { name: cliLabel(c) })}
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
        <div className="text-label font-medium">{editing != null ? t("ws.cli.edit", { name: cliLabel(value[editing]) }) : t("ws.cli.new")}</div>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
          <Input
            value={draft.name}
            placeholder={t("ws.cli.namePlaceholder")}
            aria-label={t("ws.cli.name")}
            className="text-label"
            onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
          />
          <Input
            value={draft.command}
            placeholder={t("ws.cli.commandPlaceholder")}
            aria-label={t("ws.cli.command")}
            aria-invalid={problem === "ws.cli.err.command"}
            className="text-label"
            onChange={(e) => setDraft((d) => ({ ...d, command: e.target.value }))}
          />
        </div>
        <Input
          value={draft.argsText}
          placeholder={t("ws.cli.argsPlaceholder")}
          aria-label={t("ws.cli.args")}
          aria-invalid={problem === "ws.cli.err.args"}
          className="text-label"
          onChange={(e) => setDraft((d) => ({ ...d, argsText: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && draft.command.trim() && !problem) save();
          }}
        />
        {problem && <div className="text-label text-destructive">{t(problem)}</div>}
        <div className="flex justify-end gap-2">
          {editing != null && (
            <Button variant="ghost" size="sm" onClick={reset}>
              {t("ws.common.cancel")}
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!draft.command.trim() || !!problem} onClick={save}>
            {editing != null ? <Check /> : <Plus />}
            {editing != null ? t("ws.cli.update") : t("ws.cli.add")}
          </Button>
        </div>
      </div>
    </>
  );
}
