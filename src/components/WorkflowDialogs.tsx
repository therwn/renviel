import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { Profile } from "../api";
import { useT } from "../i18n";
import { interactiveOnly, READ_ONLY_PROVIDERS } from "../providers";
import { newId, StepMode, Workflow, WorkflowStep, workflowProblem, workflowTemplates } from "@/lib/workflows";
import { ProviderLogo } from "./Sidebar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FaqLink } from "./FaqLink";
import { accountCaption, accountName } from "@/lib/account-name";
import { isMod } from "@/lib/platform";
import { setWorkflowCap, workflowCap } from "@/lib/budget-store";
import { CapField } from "./BudgetUi";
import { NoteLine } from "./NoteLine";

const AUTO = "__auto__";

/** Create / edit one workflow: its name and steps (mode, account, prompt). */
export function WorkflowDialog({
  workflow,
  isNew,
  profiles,
  current,
  onSave,
  onDelete,
  onClose,
}: {
  /** null = closed */
  workflow: Workflow | null;
  isNew: boolean;
  profiles: Profile[];
  /** the open session's account (what "current account" means now) */
  current: Profile | null;
  onSave: (wf: Workflow) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [wf, setWf] = useState<Workflow | null>(workflow);
  useEffect(() => setWf(workflow), [workflow]);
  // the token budget per run lives with the budgets (lib/budget-store.ts), by the workflow's id
  const [cap, setCap] = useState<number | null>(null);
  const [capBad, setCapBad] = useState(false);
  useEffect(() => {
    setCap(workflow ? workflowCap(workflow.id) : null);
    setCapBad(false);
  }, [workflow]);
  const templates = useMemo(() => workflowTemplates(t), [t]);
  const signed = profiles.filter((p) => p.account_hint);
  const problem = wf ? workflowProblem(wf, current, profiles) : null;

  const setStep = (i: number, patch: Partial<WorkflowStep>) =>
    setWf((w) => (w ? { ...w, steps: w.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) } : w));
  const move = (i: number, d: -1 | 1) =>
    setWf((w) => {
      if (!w) return w;
      const steps = [...w.steps];
      const j = i + d;
      if (j < 0 || j >= steps.length) return w;
      [steps[i], steps[j]] = [steps[j], steps[i]];
      return { ...w, steps };
    });

  return (
    <Dialog open={!!workflow} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isNew ? t("ws.wf.new") : t("ws.wf.edit")}</DialogTitle>
          <DialogDescription>{t("ws.wf.desc")}</DialogDescription>
        </DialogHeader>
        {wf && (
          <div className="flex flex-col gap-3">
            {isNew && (
              <div className="flex flex-wrap items-center gap-1.5 text-label text-muted-foreground">
                <span>{t("ws.wf.startFrom")}</span>
                {templates.map((tpl) => (
                  <button
                    key={tpl.name}
                    type="button"
                    onClick={() => setWf({ ...tpl, id: wf.id })}
                    className="rounded-md border border-border px-2 py-0.5 hover:bg-accent hover:text-foreground"
                  >
                    {tpl.name}
                  </button>
                ))}
              </div>
            )}
            <Input
              value={wf.name}
              onChange={(e) => setWf({ ...wf, name: e.target.value })}
              placeholder={t("ws.wf.namePlaceholder")}
              className="text-body"
            />
            <ol className="flex flex-col gap-2">
              {wf.steps.map((s, i) => {
                const choices = signed.filter(
                  (p) => !interactiveOnly(p) && (s.mode === "run" || READ_ONLY_PROVIDERS.includes(p.provider))
                );
                return (
                  <li key={s.id} className="rounded-lg border border-border bg-card/50 p-2.5">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className="flex size-5 items-center justify-center rounded-full bg-secondary text-caption font-medium">
                        {i + 1}
                      </span>
                      <Select value={s.mode} onValueChange={(v) => setStep(i, { mode: v as StepMode, profile_id: null })}>
                        <SelectTrigger size="sm" className="h-7 w-auto min-w-28 text-label">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="run">{t("ws.wf.mode.run")}</SelectItem>
                          <SelectItem value="review">{t("ws.wf.mode.review")}</SelectItem>
                        </SelectContent>
                      </Select>
                      <Select value={s.profile_id ?? AUTO} onValueChange={(v) => setStep(i, { profile_id: v === AUTO ? null : v })}>
                        <SelectTrigger size="sm" className="h-7 w-auto min-w-44 text-label">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={AUTO}>{s.mode === "run" ? t("ws.wf.account.current") : t("ws.wf.account.other")}</SelectItem>
                          {choices.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              <ProviderLogo provider={p.provider} />
                              {accountName(p)}
                              <span className="text-muted-foreground">· {accountCaption(p, choices)}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="flex-1" />
                      <Button variant="ghost" size="icon-sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("ws.wf.up")}>
                        <ArrowUp />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={i === wf.steps.length - 1}
                        onClick={() => move(i, 1)}
                        aria-label={t("ws.wf.down")}
                      >
                        <ArrowDown />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => setWf({ ...wf, steps: wf.steps.filter((_, j) => j !== i) })}
                        aria-label={t("ws.wf.removeStep")}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                    <Textarea
                      value={s.prompt}
                      onChange={(e) => setStep(i, { prompt: e.target.value })}
                      rows={3}
                      placeholder={s.mode === "review" ? t("ws.wf.reviewPlaceholder") : t("ws.wf.runPlaceholder")}
                      className="min-h-16 text-body"
                    />
                  </li>
                );
              })}
            </ol>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-label"
                onClick={() =>
                  setWf({ ...wf, steps: [...wf.steps, { id: newId(), mode: "run", profile_id: null, prompt: wf.steps.length ? "" : "{{task}}" }] })
                }
              >
                <Plus /> {t("ws.wf.addStep")}
              </Button>
              <span className="text-caption text-muted-foreground">{t("ws.wf.placeholders")}</span>
            </div>
            <CapField
              label={t("bud.f.wf")}
              hint={t("bud.f.wf.hint")}
              value={cap}
              onChange={setCap}
              onBad={setCapBad}
              testId="workflow-token-cap"
              className="text-label"
            />
            <p className="text-caption text-muted-foreground">
              {t("ws.wf.terms")} <FaqLink id="unattended" />
            </p>
            {problem && problem !== "ws.wf.err.empty" && <NoteLine>{t(problem)}</NoteLine>}
          </div>
        )}
        <DialogFooter className="gap-2 sm:justify-between">
          {!isNew && wf ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => {
                setWorkflowCap(wf.id, null);
                onDelete(wf.id);
                onClose();
              }}
            >
              <Trash2 /> {t("ws.wf.delete")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={onClose}>
              {t("ws.common.cancel")}
            </Button>
            <Button
              size="sm"
              disabled={!wf || !wf.name.trim() || !wf.steps.length || wf.steps.some((s) => !s.prompt.trim()) || capBad}
              onClick={() => {
                if (!wf) return;
                setWorkflowCap(wf.id, cap);
                onSave({ ...wf, name: wf.name.trim() });
                onClose();
              }}
            >
              {t("ws.common.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "What should it work on?" — the {{task}} a workflow run starts with. */
export function WorkflowRunDialog({
  workflow,
  onRun,
  onClose,
}: {
  workflow: Workflow | null;
  onRun: (task: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [task, setTask] = useState("");
  useEffect(() => {
    if (workflow) setTask("");
  }, [workflow]);
  const go = () => {
    if (!task.trim()) return;
    onRun(task.trim());
    onClose();
  };
  return (
    <Dialog open={!!workflow} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{workflow?.name}</DialogTitle>
          <DialogDescription>{t("ws.wf.taskDesc")}</DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          value={task}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isMod(e) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
            }
          }}
          rows={5}
          placeholder={t("ws.wf.taskPlaceholder")}
          className="text-body"
        />
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={!task.trim()} onClick={go}>
            {t("ws.wf.run")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
