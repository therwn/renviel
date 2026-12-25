import { useEffect, useMemo, useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, GitBranch, Loader2 } from "lucide-react";
import { api, type FolderCheck, type IssueRow, type IssueSnapshot, type Profile } from "../api";
import { useT } from "../i18n";
import { providerSpec } from "../providers";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/platform";
import { ghErrorText } from "@/lib/pr";
import { showInvisible } from "@/lib/untrusted";
import type { AutomationMode } from "@/lib/automations";
import type { IssueQueueController } from "@/lib/use-issue-queue";
import {
  accountProblem,
  accountProblemKey,
  associationKey,
  branchStem,
  BUDGET_MINUTES,
  loadPrefs,
  ofTheProject,
  rowGate,
  savePrefs,
  takenBranches,
  unrestricted,
  type Parallel,
  type QueueIssue,
  type QueuePlan,
} from "@/lib/issue-queue";
import { ProviderLogo } from "./Sidebar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FaqLink } from "./FaqLink";
import { Checkbox } from "@/components/ui/checkbox";
import { accountCaption, accountName } from "@/lib/account-name";
import { useLast } from "@/lib/use-last";
import { StatusBadge } from "./AgentCard";
import { NoteLine } from "./NoteLine";

// "Queue N issues…": what the Issues dialog hands over, made into a queue. The
// account (those a person has to drive are listed with the reason, and can't be
// picked), what each issue gets (a plan, or the work on its own branch), the
// time limit of an issue, how many run at a time, and whether trouble stops the
// whole queue. For an agent that changes files an issue by someone outside the
// project needs a tick "I read this issue", and the dialog says plainly why.

const LINK = "inline-flex items-center gap-1 text-label text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  testId,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  testId: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5" data-testid={testId}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "h-7 rounded-md border px-2.5 text-label transition-colors",
            o.value === value ? "border-ring bg-accent/40 text-foreground" : "border-border text-muted-foreground hover:bg-accent/50"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function QueueForm({ ctl, issues, workdir, onStarted }: {
  ctl: IssueQueueController;
  issues: IssueRow[];
  workdir: string;
  onStarted?: () => void;
}) {
  const t = useT();
  const prefs = useMemo(loadPrefs, []);
  const profiles = ctl.profiles().filter((p) => p.account_hint);
  const [mode, setMode] = useState<AutomationMode>("readonly");
  const [profileId, setProfileId] = useState<string | null>(prefs.profileId);
  const [budgetMin, setBudgetMin] = useState<number>(prefs.budgetMin);
  const [parallel, setParallel] = useState<Parallel>(prefs.parallel);
  const [stopOnTrouble, setStopOnTrouble] = useState(prefs.stopOnTrouble);
  const [ticks, setTicks] = useState<Set<number>>(() => new Set());
  // the rows whose text the dialog showed (a tick is offered only for those), and the open ones
  const [shown, setShown] = useState<Set<number>>(() => new Set());
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const toggleText = (n: number) => {
    setShown((s) => new Set(s).add(n));
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  };
  const [err, setErr] = useState<string | null>(null);

  // who wrote each issue, and what it says: one call for all of them. The text
  // is the one the fingerprint is taken from, and the one a tick is given for
  const [trust, setTrust] = useState<Map<number, IssueSnapshot> | "failed" | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .issueQueueRead(workdir, issues.map((i) => i.number), true)
      .then((list) => alive && setTrust(new Map(list.map((s) => [s.number, s]))))
      .catch((e) => {
        if (!alive) return;
        setTrust("failed");
        setTrustError(ghErrorText(e, t));
      });
    return () => {
      alive = false;
    };
    // (the issues and the folder are the ones the dialog opened with)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the folder: it has to exist, and implementing needs a repository with a commit
  const [folder, setFolder] = useState<FolderCheck | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .automationCheckFolder(workdir)
      .then((f) => alive && setFolder(f))
      // couldn't ask: the queue asks again before every issue and stops by itself if the folder is wrong
      .catch(() => alive && setFolder({ exists: true, repo: true, has_commit: true }));
    return () => {
      alive = false;
    };
  }, [workdir]);

  // branches that exist already: those issues are left out (asked once, when the mode first needs it)
  const [taken, setTaken] = useState<Map<number, string>>(new Map());
  const [takenFor, setTakenFor] = useState(false);
  useEffect(() => {
    if (mode !== "branch" || takenFor) return;
    setTakenFor(true);
    let alive = true;
    const rows = issues.map((i) => ({ number: i.number, title: i.title }));
    api
      .issueQueueBranches(workdir, rows.map(branchStem))
      .then((c) => alive && setTaken(takenBranches(c, rows)))
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const problemOf = (p: Profile) => accountProblem(p, mode, ctl.asks, ctl.mcpServers());
  const usable = profiles.filter((p) => !problemOf(p));
  // the chosen account, or the first one that can take this mode
  const chosen = profiles.find((p) => p.id === profileId && !problemOf(p)) ?? usable[0] ?? null;
  // an agent that changes files, with no questions and no sandbox, does what the text steers it to
  const permId = chosen ? ctl.automations.permission(chosen) : "";
  const permOpt = chosen ? providerSpec(chosen.provider).perm.find((o) => o.id === permId) : undefined;
  const wide = mode === "branch" && !!chosen && unrestricted(chosen, permId);

  const rows = issues.map((i) => {
    const snap = trust instanceof Map ? trust.get(i.number) : undefined;
    const association = snap?.author_association ?? "";
    // an author nobody could ask about (GitHub didn't answer) is an outsider: the
    // tick decides, but only for a text that was read: with no fingerprint the row
    // can't be ticked or queued (the queue refuses it too)
    const { needsTick, unconfirmed, canTick } = rowGate(mode, trust !== null, association, snap?.fingerprint, shown.has(i.number));
    const ticked = ticks.has(i.number) && canTick;
    const branch = mode === "branch" ? taken.get(i.number) : undefined;
    return { row: i, snap, association, needsTick, unconfirmed, canTick, ticked, branch, queueable: !branch && !unconfirmed && (!needsTick || ticked) };
  });
  const queueable = rows.filter((r) => r.queueable);
  const left = rows.length - queueable.length;
  const asIssue = (r: (typeof rows)[number]): QueueIssue => ({
    number: r.row.number,
    title: r.row.title,
    url: r.row.url,
    author: r.row.author,
    association: r.association,
    fingerprint: r.snap?.fingerprint ?? "",
    ticked: r.ticked,
  });

  const folderProblem = !folder ? null : !folder.exists ? "iq.f.folderMissing" : mode === "branch" && (!folder.repo || !folder.has_commit) ? "iq.f.notRepo" : null;
  const checking = mode === "branch" && trust === null;
  const canStart = !!chosen && queueable.length > 0 && !folderProblem && !!folder && !checking && !ctl.active;

  const pickMode = (m: AutomationMode) => setMode(m);

  const start = () => {
    if (!canStart || !chosen) return;
    const plan: QueuePlan = {
      workdir,
      profileId: chosen.id,
      mode,
      budgetMs: budgetMin * 60_000,
      parallel,
      stopOnTrouble,
      issues: queueable.map(asIssue),
    };
    const r = ctl.start(plan);
    if (!r.ok) {
      setErr(t(r.reason === "busy" ? "iq.err.busy" : "iq.err.empty"));
      return;
    }
    savePrefs({ profileId: chosen.id, budgetMin, parallel, stopOnTrouble });
    ctl.closeDialog();
    onStarted?.();
  };

  const n = queueable.length;
  const modeCard = (m: AutomationMode, Icon: typeof BookOpen, label: string, desc: string) => {
    const checked = mode === m;
    return (
      <button
        key={m}
        type="button"
        role="radio"
        aria-checked={checked}
        data-mode={m}
        onClick={() => pickMode(m)}
        className={cn(
          "flex flex-1 flex-col rounded-lg border p-2.5 text-left text-label transition-colors outline-none kbd:focus-visible:ring-2 kbd:focus-visible:ring-ring/50",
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

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(issues.length === 1 ? "iq.dlg.title.one" : "iq.dlg.title.many", { n: issues.length })}</DialogTitle>
        <DialogDescription>{t("iq.dlg.desc")}</DialogDescription>
      </DialogHeader>

      <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 text-label" data-testid="queue-form">
        <div className="flex flex-col gap-1.5">
          <span className="font-medium">{t("iq.f.mode")}</span>
          <div role="radiogroup" aria-label={t("iq.f.mode")} className="flex gap-2">
            {modeCard("readonly", BookOpen, t("iq.mode.readonly"), t("iq.mode.readonly.desc"))}
            {modeCard("branch", GitBranch, t("iq.mode.branch"), t("iq.mode.branch.desc"))}
          </div>
          {mode === "branch" && (
            <p className="text-caption leading-snug text-muted-foreground" data-testid="queue-why">
              {t("iq.why")} <FaqLink id="unattended" />
            </p>
          )}
          {folderProblem && <NoteLine>{t(folderProblem)}</NoteLine>}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-medium">{t("iq.f.issues")}</span>
          <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-0.5" data-testid="queue-issues">
            {rows.map((r) => (
              <li
                key={r.row.number}
                data-issue={r.row.number}
                data-queued={r.queueable}
                className={cn("rounded-md border border-border px-2.5 py-1.5", !r.queueable && "opacity-90")}
              >
                <div className="flex items-center gap-2">
                  <span className="shrink-0 font-mono text-label text-muted-foreground">#{r.row.number}</span>
                  <span className="min-w-0 flex-1 truncate text-body font-medium" title={r.row.title}>
                    {r.row.title}
                  </span>
                  {trust === null ? (
                    <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                  ) : (
                    // the dot only while this issue waits for the person's tick
                    <span
                      className="flex shrink-0 text-caption text-muted-foreground"
                      data-who={ofTheProject(r.association) ? "project" : "outside"}
                      title={`@${r.row.author}`}
                    >
                      {r.needsTick && !r.ticked ? (
                        <StatusBadge>
                          @{r.row.author} · {t(associationKey(r.association))}
                        </StatusBadge>
                      ) : (
                        <>
                          @{r.row.author} · {t(associationKey(r.association))}
                        </>
                      )}
                    </span>
                  )}
                </div>
                {r.unconfirmed && (
                  <NoteLine className="mt-1.5 text-caption" data-testid={`queue-unconfirmed-${r.row.number}`}>
                    {t("iq.tick.unconfirmed")}
                  </NoteLine>
                )}
                {r.needsTick && !r.unconfirmed && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      type="button"
                      className={LINK}
                      aria-expanded={open.has(r.row.number)}
                      aria-controls={`queue-text-${r.row.number}`}
                      onClick={() => toggleText(r.row.number)}
                      data-testid={`queue-show-${r.row.number}`}
                    >
                      {open.has(r.row.number) ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                      {t(open.has(r.row.number) ? "iq.tick.hide" : "iq.tick.show")}
                    </button>
                    <label className={cn("flex items-center gap-1.5 text-label", !r.canTick && "text-muted-foreground")}>
                      <Checkbox
                        checked={r.ticked}
                        disabled={!r.canTick}
                        aria-describedby={!r.ticked ? `queue-why-${r.row.number}` : undefined}
                        onChange={(e) =>
                          setTicks((s) => {
                            const next = new Set(s);
                            if (e.target.checked) next.add(r.row.number);
                            else next.delete(r.row.number);
                            return next;
                          })
                        }
                        data-testid={`queue-tick-${r.row.number}`}
                      />
                      {t("iq.tick")}
                    </label>
                    <button type="button" className={LINK} onClick={() => void api.openUrl(r.row.url).catch(() => {})}>
                      <ExternalLink className="size-3" aria-hidden />
                      {t("iq.tick.open")}
                    </button>
                    {!r.ticked && (
                      <span id={`queue-why-${r.row.number}`} className="text-caption text-muted-foreground">
                        {t(r.canTick ? "iq.tick.needed" : "iq.tick.readFirst")}
                      </span>
                    )}
                  </div>
                )}
                {r.needsTick && !r.unconfirmed && open.has(r.row.number) && (
                  <pre
                    id={`queue-text-${r.row.number}`}
                    className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-2 font-mono text-caption"
                    data-testid={`queue-text-${r.row.number}`}
                  >
                    {showInvisible(r.snap?.title ?? r.row.title)}
                    {"\n\n"}
                    {showInvisible(r.snap?.body ?? "")}
                  </pre>
                )}
                {r.branch && <p className="mt-1 text-caption text-muted-foreground">{t("iq.branchExists", { branch: r.branch })}</p>}
              </li>
            ))}
          </ul>
          {checking && <p className="text-label text-muted-foreground">{t("iq.f.checking")}</p>}
          {trust === "failed" && trustError && <NoteLine tone="bad">{t("iq.f.trustFailed", { error: trustError })}</NoteLine>}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="font-medium">{t("iq.f.account")}</span>
          {profiles.length === 0 ? (
            <NoteLine>{t("iq.f.noAccounts")}</NoteLine>
          ) : (
            <div role="radiogroup" aria-label={t("iq.f.account")} className="flex flex-col gap-1" data-testid="queue-accounts">
              {profiles.map((p) => {
                const problem = problemOf(p);
                const checked = chosen?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    aria-disabled={!!problem}
                    disabled={!!problem}
                    data-profile={p.id}
                    onClick={() => setProfileId(p.id)}
                    className={cn(
                      "flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed",
                      checked ? "border-ring bg-accent/40" : "border-border enabled:hover:bg-accent/40",
                      problem && "opacity-70"
                    )}
                  >
                    <ProviderLogo provider={p.provider} className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body">
                        {accountName(p)} <span className="text-muted-foreground">· {accountCaption(p, profiles)}</span>
                      </span>
                      {problem && <span className="block text-caption leading-snug text-muted-foreground">{t(accountProblemKey(problem))}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {wide && chosen && (
            <NoteLine data-testid="queue-unrestricted">
              {t("iq.acct.unrestricted", { account: chosen.label, mode: permOpt?.labelKey ? t(permOpt.labelKey) : (permOpt?.label ?? permId) })}
            </NoteLine>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">{t("iq.f.budget")}</span>
            <Segmented
              label={t("iq.f.budget")}
              testId="queue-budget"
              value={budgetMin}
              options={BUDGET_MINUTES.map((m) => ({ value: m as number, label: t("iq.f.budget.min", { n: m }) }))}
              onChange={setBudgetMin}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">{t("iq.f.parallel")}</span>
            <Segmented
              label={t("iq.f.parallel")}
              testId="queue-parallel"
              value={parallel}
              options={[
                { value: 1 as Parallel, label: t("iq.parallel.one") },
                { value: 2 as Parallel, label: t("iq.parallel.two") },
              ]}
              onChange={setParallel}
            />
            {parallel === 2 && <p className="text-caption leading-snug text-muted-foreground">{t("iq.parallel.hint")}</p>}
          </div>
        </div>

        <label className="flex items-start gap-2">
          <Checkbox
            checked={stopOnTrouble}
            onChange={(e) => setStopOnTrouble(e.target.checked)}
            className="mt-0.5"
            data-testid="queue-stop-on-trouble"
          />
          <span>
            {t("iq.f.stop")}
            <span className="block text-caption leading-snug text-muted-foreground">{t("iq.f.stop.hint")}</span>
          </span>
        </label>

        <p className="text-caption leading-snug text-muted-foreground">
          <span className="font-medium text-foreground/80">{t("iq.f.folder")}:</span> {t("iq.f.folder.note", { name: baseName(workdir) })}
        </p>
        <p className="text-caption leading-snug text-muted-foreground">
          {t("iq.f.terms")} <FaqLink id="unattended" />
        </p>
        {err && <NoteLine tone="bad">{err}</NoteLine>}
      </div>

      <DialogFooter className="items-center sm:justify-between">
        <span className="text-label text-muted-foreground" data-testid="queue-count">
          {left > 0 ? t("iq.f.summaryLeft", { n, left }) : t("iq.f.summary", { n })}
        </span>
        <span className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={ctl.closeDialog}>
            {t("ws.common.cancel")}
          </Button>
          <Button size="sm" disabled={!canStart} onClick={start} data-testid="queue-start">
            {t(n === 1 ? "iq.start.one" : "iq.start.many", { n })}
          </Button>
        </span>
      </DialogFooter>
    </>
  );
}

export function IssueQueueDialog({
  ctl,
  onStarted,
}: {
  ctl: IssueQueueController;
  /** the queue started: close what led here (the Issues dialog) */
  onStarted?: () => void;
}) {
  // drawn from the last one while it fades out (lib/use-last.ts)
  const d = useLast(ctl.dialog);
  return (
    <Dialog open={!!ctl.dialog} onOpenChange={(o) => !o && ctl.closeDialog()}>
      <DialogContent className="grid max-h-[88vh] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl" data-testid="issue-queue-dialog">
        {d && <QueueForm ctl={ctl} issues={d.issues} workdir={d.workdir} onStarted={onStarted} />}
      </DialogContent>
    </Dialog>
  );
}
