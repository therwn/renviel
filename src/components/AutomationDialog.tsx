import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, FolderOpen, GitBranch } from "lucide-react";
import { api, pickDir, type FolderCheck, type Profile } from "../api";
import { LangContext, resolveLang, useT } from "../i18n";
import { READ_ONLY_PROVIDERS } from "../providers";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "./Sidebar";
import type { AutomationsController } from "@/lib/use-automations";
import { clock } from "@/lib/automation-clock";
import {
  automationAccounts,
  automationProblem,
  blankAutomation,
  fmtWhen,
  nextRunAt,
  scheduleProblem,
  weekdayName,
  WEEK_DAYS,
  type Automation,
  type AutomationMode,
  type Schedule,
} from "@/lib/automations";
import { newId } from "@/lib/workflows";
import { codeText } from "@/lib/backend-codes";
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
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FaqLink } from "./FaqLink";
import { accountCaption, accountName } from "@/lib/account-name";
import { CapField } from "./BudgetUi";
import { NoteLine } from "./NoteLine";

// Create / edit one automation: a name, what it should do, the account and
// folder it works in, read-only or on its own branch, and when it runs. Only
// accounts a person doesn't have to drive are offered (OpenCode
// coding plans are for personal interactive use: their turns must
// come from a person).

type Kind = Schedule["kind"];
const KINDS: Kind[] = ["weekdays", "daily", "weekly", "every", "cron"];

function defaultSchedule(kind: Kind, prev: Schedule): Schedule {
  const time = prev.kind === "every" || prev.kind === "cron" ? "09:00" : prev.time;
  switch (kind) {
    case "every":
      return { kind, minutes: 60 };
    case "cron": {
      // the previous schedule's time, as the cron that means it
      const [h, m] = time.split(":").map(Number);
      return { kind, expr: `${m || 0} ${h || 9} * * ${prev.kind === "weekdays" ? "1-5" : "*"}` };
    }
    case "weekly":
      return { kind, days: [1], time };
    default:
      return { kind, time };
  }
}

/** "every N minutes / hours": the number and its unit, both editable */
function EveryEditor({ minutes, onChange }: { minutes: number; onChange: (m: number) => void }) {
  const t = useT();
  const [unit, setUnit] = useState<"minutes" | "hours">(minutes % 60 === 0 ? "hours" : "minutes");
  const [raw, setRaw] = useState(String(unit === "hours" ? minutes / 60 : minutes));
  const push = (text: string, u: "minutes" | "hours") => onChange(Math.round(Number(text) * (u === "hours" ? 60 : 1)) || 0);
  return (
    <div className="flex items-center gap-2 text-label">
      <span className="text-muted-foreground">{t("auto.f.every")}</span>
      <Input
        type="number"
        min={1}
        value={raw}
        onChange={(e) => {
          setRaw(e.target.value);
          push(e.target.value, unit);
        }}
        className="h-8 w-20 text-body"
        aria-label={t("auto.f.every")}
      />
      <Select
        value={unit}
        onValueChange={(u) => {
          setUnit(u as "minutes" | "hours");
          push(raw, u as "minutes" | "hours");
        }}
      >
        <SelectTrigger size="sm" className="h-8 w-auto min-w-28 text-label" aria-label={t("auto.f.unit")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="minutes">{t("auto.f.minutes")}</SelectItem>
          <SelectItem value="hours">{t("auto.f.hours")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

export function AutomationDialog({
  ctl,
  profiles,
  defaultWorkdir,
}: {
  ctl: AutomationsController;
  profiles: Profile[];
  defaultWorkdir?: string | null;
}) {
  const t = useT();
  const lang = resolveLang(useContext(LangContext));
  const open = !!ctl.editor;
  // the editor is cleared as the dialog starts to close: its fade-out keeps
  // the last one, so the title and button don't flip to "New" on the way out
  const lastEditor = useRef(ctl.editor);
  if (ctl.editor) lastEditor.current = ctl.editor;
  const shown = ctl.editor ?? lastEditor.current;
  const editing = shown?.edit ?? null;
  const accounts = useMemo(() => automationAccounts(profiles), [profiles]);
  const [a, setA] = useState<Automation | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [check, setCheck] = useState<FolderCheck | null>(null);
  // a token budget field holds text that isn't a number of tokens
  const [capBad, setCapBad] = useState({ run: false, day: false });

  // a fresh form each time it opens
  useEffect(() => {
    if (!ctl.editor) return;
    setErr(null);
    setBusy(false);
    setCheck(null);
    setCapBad({ run: false, day: false });
    setA(editing ? { ...editing } : blankAutomation(newId(), accounts[0]?.id ?? "", defaultWorkdir ?? ""));
    // only when it opens: later changes to the accounts must not reset what is typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctl.editor]);

  // does the folder exist, and can it branch (a repository with a commit)?
  const folder = a?.workdir.trim() ?? "";
  useEffect(() => {
    if (!open || !folder) {
      setCheck(null);
      return;
    }
    let stale = false;
    const id = setTimeout(() => {
      api
        .automationCheckFolder(folder)
        .then((c) => !stale && setCheck(c))
        .catch(() => !stale && setCheck(null));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [open, folder]);

  const set = (patch: Partial<Automation>) => setA((cur) => (cur ? { ...cur, ...patch } : cur));
  const profile = profiles.find((p) => p.id === a?.profile_id) ?? null;
  const readOnlyOk = !profile || READ_ONLY_PROVIDERS.includes(profile.provider);

  // an account that is listed (signed in, not for interactive use) — and the one the automation
  // already has, so the form shows it even when it can no longer be chosen
  const choices = profile && !accounts.some((p) => p.id === profile.id) ? [profile, ...accounts] : accounts;

  const problem = a ? automationProblem(a, profiles, ctl.asks) : null;
  const folderProblem =
    !check || !a
      ? null
      : !check.exists
        ? "auto.f.folderMissing"
        : a.mode === "branch" && (!check.repo || !check.has_commit)
          ? "auto.f.notRepo"
          : null;
  // empty fields just keep Save off; the rest is said next to what it is about
  const about = (...keys: string[]) => (problem && keys.includes(problem) ? problem : null);
  const accountProblem = about("auto.err.account", "auto.err.interactive");
  const modeProblem = about("auto.err.noReadOnly", "auto.err.asks");
  const scheduleProblemKey = about("auto.err.interval", "auto.err.time", "auto.err.days");
  const say = (key: string | null, id: string) =>
    key && (
      <NoteLine data-testid={id}>{t(key as Parameters<typeof t>[0])}</NoteLine>
    );
  const next = a && !scheduleProblem(a.schedule) ? nextRunAt(a.schedule, clock.now()) : null;

  const submit = async () => {
    if (!a || problem || folderProblem || capBad.run || capBad.day) return;
    setBusy(true);
    setErr(null);
    try {
      await ctl.save({ ...a, name: a.name.trim(), prompt: a.prompt.trim(), workdir: a.workdir.trim() });
      ctl.closeEditor();
    } catch (e) {
      setErr(codeText(e));
    } finally {
      setBusy(false);
    }
  };

  const modeCard = (m: AutomationMode, icon: typeof BookOpen, label: string, desc: string) => {
    const Icon = icon;
    const disabled = m === "readonly" && !readOnlyOk;
    const checked = a?.mode === m;
    return (
      <button
        key={m}
        type="button"
        role="radio"
        aria-checked={checked}
        disabled={disabled}
        data-mode={m}
        onClick={() => set({ mode: m })}
        className={cn(
          "flex flex-1 flex-col rounded-lg border p-2.5 text-left text-label transition-colors outline-none kbd:focus-visible:ring-2 kbd:focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "border-ring bg-accent/40" : "border-border hover:bg-accent/40"
        )}
      >
        <span className="flex items-center gap-1.5 font-medium">
          <Icon className="size-3.5 opacity-80" aria-hidden />
          {label}
        </span>
        <span className="mt-0.5 block text-caption leading-snug text-muted-foreground">{desc}</span>
      </button>
    );
  };

  const s = a?.schedule;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && ctl.closeEditor()}>
      <DialogContent className="grid max-h-[88vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl" data-testid="automation-dialog">
        <DialogHeader>
          <DialogTitle>{editing && !shown?.fresh ? t("auto.dlg.editTitle") : t("auto.dlg.newTitle")}</DialogTitle>
          <DialogDescription>{t("auto.dlg.desc")}</DialogDescription>
        </DialogHeader>
        {a && s ? (
          // x hidden: the folder field's button reaches 2px past the column,
          // which drew a sideways scrollbar
          <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto overflow-x-hidden px-1 text-label">
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t("auto.f.name")}</span>
              <Input
                value={a.name}
                onChange={(e) => set({ name: e.target.value })}
                placeholder={t("auto.f.name.ph")}
                className="text-body"
                aria-label={t("auto.f.name")}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t("auto.f.prompt")}</span>
              <Textarea
                value={a.prompt}
                onChange={(e) => set({ prompt: e.target.value })}
                rows={3}
                placeholder={t("auto.f.prompt.ph")}
                className="min-h-16 text-body"
                aria-label={t("auto.f.prompt")}
              />
            </label>

            <div className="flex flex-col gap-1">
              <span className="font-medium">{t("auto.f.account")}</span>
              {choices.length === 0 ? (
                <NoteLine>{t("auto.f.noAccounts")}</NoteLine>
              ) : (
                <Select
                  value={a.profile_id}
                  onValueChange={(id) => {
                    const p = profiles.find((x) => x.id === id);
                    // no read-only mode on this provider: the other one
                    set({ profile_id: id, ...(p && !READ_ONLY_PROVIDERS.includes(p.provider) ? { mode: "branch" as const } : {}) });
                  }}
                >
                  <SelectTrigger className="h-8 w-full text-body" aria-label={t("auto.f.account")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        <ProviderLogo provider={p.provider} />
                        {accountName(p)}
                        <span className="text-muted-foreground">· {accountCaption(p, choices)}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {say(accountProblem, "automation-problem")}
            </div>

            <div className="flex flex-col gap-1">
              <span className="font-medium">{t("auto.f.folder")}</span>
              <InputGroup className="h-8">
                <InputGroupInput
                  value={a.workdir}
                  onChange={(e) => set({ workdir: e.target.value })}
                  placeholder={t("auto.f.folder.ph")}
                  aria-label={t("auto.f.folder")}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-xs"
                    variant="ghost"
                    title={t("auto.f.pick")}
                    aria-label={t("auto.f.pick")}
                    onClick={async () => {
                      const d = await pickDir();
                      if (d) set({ workdir: d });
                    }}
                  >
                    <FolderOpen />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              {folderProblem && <NoteLine>{t(folderProblem)}</NoteLine>}
            </div>

            <div className="flex flex-col gap-1">
              <span className="font-medium">{t("auto.f.mode")}</span>
              <div role="radiogroup" aria-label={t("auto.f.mode")} className="flex gap-2">
                {modeCard("readonly", BookOpen, t("auto.mode.readonly"), t("auto.f.mode.readonly.desc"))}
                {modeCard("branch", GitBranch, t("auto.mode.branch"), t("auto.f.mode.branch.desc"))}
              </div>
              {say(modeProblem, "automation-problem")}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="font-medium">{t("auto.f.schedule")}</span>
              <Select value={s.kind} onValueChange={(k) => set({ schedule: defaultSchedule(k as Kind, s) })}>
                <SelectTrigger className="h-8 w-full text-body" aria-label={t("auto.f.schedule")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(`auto.f.kind.${k}` as const)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {s.kind === "every" ? (
                <EveryEditor key={a.id} minutes={s.minutes} onChange={(minutes) => set({ schedule: { kind: "every", minutes } })} />
              ) : s.kind === "cron" ? (
                <div className="flex flex-col gap-1">
                  <Input
                    value={s.expr}
                    onChange={(e) => set({ schedule: { kind: "cron", expr: e.target.value } })}
                    spellCheck={false}
                    className="h-8 text-body"
                    aria-label={t("auto.f.cron")}
                    data-testid="automation-cron"
                  />
                  <span className="text-caption text-muted-foreground">{t("auto.f.cronHint")}</span>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">{t("auto.f.at")}</span>
                  <Input
                    type="time"
                    value={s.time}
                    onChange={(e) => set({ schedule: { ...s, time: e.target.value } as Schedule })}
                    className="h-8 w-32 text-body"
                    aria-label={t("auto.f.at")}
                  />
                </div>
              )}
              {s.kind === "weekly" && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("auto.f.days")}>
                  {WEEK_DAYS.map((d) => {
                    const on = s.days.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          set({ schedule: { ...s, days: on ? s.days.filter((x) => x !== d) : [...s.days, d].sort((x, y) => x - y) } })
                        }
                        className={cn(
                          "h-7 min-w-10 rounded-md border px-2 text-label transition-colors",
                          on ? "border-ring bg-accent/40 text-foreground" : "border-border text-muted-foreground hover:bg-accent/50"
                        )}
                      >
                        {weekdayName(d, lang)}
                      </button>
                    );
                  })}
                </div>
              )}
              {say(scheduleProblemKey, "automation-problem")}
              {next != null && (
                <p className="text-label text-muted-foreground" data-testid="automation-next">
                  {t("auto.f.next", { when: fmtWhen(next, lang, clock.now()) })}
                </p>
              )}
            </div>

            {/* token budgets: none unless set (lib/budgets.ts) */}
            <div className="flex flex-wrap gap-x-4 gap-y-3" data-testid="automation-budgets">
              <CapField
                className="min-w-0 flex-1 basis-56"
                label={t("bud.f.run")}
                hint={t("bud.f.run.hint")}
                value={a.token_cap}
                onChange={(v) => set({ token_cap: v })}
                onBad={(bad) => setCapBad((c) => ({ ...c, run: bad }))}
                testId="automation-token-cap"
              />
              <CapField
                className="min-w-0 flex-1 basis-56"
                label={t("bud.f.day")}
                hint={t("bud.f.day.hint")}
                value={a.day_token_cap}
                onChange={(v) => set({ day_token_cap: v })}
                onBad={(bad) => setCapBad((c) => ({ ...c, day: bad }))}
                testId="automation-day-cap"
              />
            </div>

            <p className="text-caption leading-snug text-muted-foreground">
              {t("auto.f.terms")} <FaqLink id="unattended" />
            </p>
            {err && (
              <NoteLine tone="bad" data-testid="automation-error">
                {err}
              </NoteLine>
            )}
          </div>
        ) : (
          // (keeps the header and the footer in their rows for the frame before the form is set)
          <div />
        )}
        <DialogFooter>
          <Button variant="secondary" size="sm" onClick={ctl.closeEditor}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={!a || !!problem || !!folderProblem || capBad.run || capBad.day || busy} onClick={() => void submit()}>
            {editing && !shown?.fresh ? t("ws.common.save") : t("ws.common.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
