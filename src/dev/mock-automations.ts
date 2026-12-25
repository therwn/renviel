// Dev only (the plain-browser mock, see mock-ipc.ts): the backend half of
// automations — the saved list, the inbox file, the unattended-send mark and
// the refusals automations.rs makes — so the whole feature can be clicked
// through without Tauri. `?automations` seeds an account that must be driven by
// a person (a coding plan), an automation that points at it, and a few old results;
// `window.__automationClock.offset += ms` makes time pass (the scheduler, the
// inbox and this file all read lib/automation-clock).
import { clock } from "../lib/automation-clock";
import { PREFS_KEY, LEDGER_KEY } from "../lib/budget-store";
import { dayFrom, normalizeCap } from "../lib/budgets";

export const NOT_MINE = Symbol("not an automations command");

type Row = Record<string, any>;

interface Ctx {
  profiles: Row[];
  byId: (id: string) => Row;
  settings: Row;
}

/** an OpenCode coding plan in the hint (providers.ts opencodePlanId) */
const interactive = (p: Row) => /(^|-)(coding|code|token|step)-plan(-|$)/.test(String(p.account_hint ?? ""));
const NO_READ_ONLY = ["copilot", "grok"];
const INTERACTIVE_MSG =
  "this account is for personal interactive use only: a person has to start each turn, so it can't run on a schedule";

const clockTime = (s: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s).trim());
  return m && +m[1] <= 23 && +m[2] <= 59 ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
};

/** automations.rs `Schedule::normalized` */
function normalizeSchedule(s: Row): Row {
  if (s.kind === "every") {
    if (!(s.minutes >= 30 && s.minutes <= 10_080)) throw "an interval is between 30 minutes and a week";
    return s;
  }
  const time = clockTime(s.time);
  if (!time) throw "enter a time like 09:00";
  if (s.kind !== "weekly") return { kind: s.kind, time };
  const days = [...new Set<number>((s.days ?? []).filter((d: number) => d >= 0 && d <= 6))].sort();
  if (!days.length) throw "pick at least one day";
  return { kind: "weekly", days, time };
}

export function createAutomationsMock(ctx: Ctx) {
  const params = new URLSearchParams(location.search);
  const runs: Row[] = [];
  const armed = new Map<string, { perm: string | null; name: string }>();
  ctx.settings.automations ??= [];
  const list = () => ctx.settings.automations as Row[];
  (window as unknown as { __automationClock?: typeof clock }).__automationClock = clock;

  if (params.has("automations")) {
    ctx.profiles.push({
      id: "p5",
      provider: "opencode",
      label: "Studio",
      home_dir: "/tmp/p5",
      account_hint: "zai-coding-plan",
      auth_kind: "oauth",
      plan_type: null,
      quota: null,
      credits_balance: null,
      created_at: 0,
    });
    const ago = (h: number) => Date.now() - h * 3_600_000;
    list().push({
      id: "seed-plan",
      name: "Nightly changelog (Coding Plan)",
      prompt: "Summarise yesterday's commits.",
      profile_id: "p5",
      workdir: "/tmp/demo",
      schedule: { kind: "daily", time: "03:00" },
      mode: "readonly",
      enabled: true,
      armed_at: ago(40),
    });
    // a few more, so the Scheduled tasks page's cards have something to show
    // (folders, accounts, a paused one, a branch one, past runs as bars)
    list().push(
      { id: "seed-deps", name: "Dependency check", prompt: "Check for outdated dependencies.", profile_id: "p1", workdir: "/tmp/api-server", schedule: { kind: "weekly", days: [1], time: "09:15" }, mode: "readonly", enabled: true, armed_at: ago(100), last_run_at: ago(3), token_cap: 200_000 },
      { id: "seed-ci", name: "CI health check", prompt: "Check the latest CI runs.", profile_id: "p3", workdir: "/tmp/api-server", schedule: { kind: "daily", time: "15:00" }, mode: "readonly", enabled: true, armed_at: ago(100), last_run_at: ago(20), token_cap: 150_000, day_token_cap: 600_000 },
      { id: "seed-sec", name: "Security scan", prompt: "Look for secrets and risky code.", profile_id: "p1", workdir: "/tmp/api-server", schedule: { kind: "every", minutes: 720 }, mode: "readonly", enabled: false, armed_at: ago(100) },
      { id: "seed-triage", name: "Issue triage", prompt: "Label new issues.", profile_id: "p2", workdir: "/tmp/website", schedule: { kind: "weekdays", time: "09:30" }, mode: "branch", enabled: true, armed_at: ago(100), last_run_at: ago(27) }
    );
    const past = (id: string, name: string, provider: string, account: string, hours: number[], fail: number[] = []) =>
      hours.map((h, k) => ({
        source: "automation", source_id: id, trigger: "schedule", mode: "readonly", read: true,
        id: `${id}-past-${k}`, name, provider, account,
        status: fail.includes(k) ? "failed" : "finished",
        created_at: ago(h), due_at: ago(h), started_at: ago(h), ended_at: ago(h) + 150_000 + k * 20_000,
        summary: "Nothing new.", files: 0, tokens: 38_000 + k * 7_500,
      }));
    const base = {
      source: "automation",
      source_id: "seed-plan",
      trigger: "schedule",
      mode: "readonly",
      read: false,
    };
    runs.push(
      {
        ...base,
        id: "seed-1",
        name: "Dependency check",
        source_id: "seed-deps",
        status: "finished",
        created_at: ago(3),
        due_at: ago(3),
        started_at: ago(3),
        ended_at: ago(3) + 140_000,
        session_id: "s1",
        provider: "codex",
        account: "Work",
        summary: "Two packages have newer major versions: vite 7 and vitest 5.\nNothing is vulnerable.",
        files: 0,
        tokens: 61_400,
        cost_usd: 0.42,
      },
      {
        ...base,
        id: "seed-2",
        name: "Issue triage",
        source_id: "seed-triage",
        mode: "branch",
        status: "failed",
        created_at: ago(27),
        due_at: ago(27),
        started_at: ago(27),
        ended_at: ago(27) + 40_000,
        provider: "claude",
        account: "Personal",
        reason: "workdir does not exist",
        read: true,
      },
      {
        ...base,
        id: "seed-3",
        name: "Nightly changelog (Coding Plan)",
        status: "skipped",
        created_at: ago(14),
        due_at: ago(14),
        ended_at: ago(14),
        provider: "opencode",
        account: "Studio",
        reason: "interactive",
      },
      ...past("seed-deps", "Dependency check", "codex", "Work", [170, 340, 510, 680, 850], [2]),
      ...past("seed-ci", "CI health check", "codex", "Side", [44, 68, 92, 116, 140, 164], [3]),
      ...past("seed-triage", "Issue triage", "claude", "Personal", [51, 75, 99])
    );
    // token budgets (lib/budgets.ts): the daily cap for unattended work, a
    // workflow's cap and a month of the per-day tally, so Settings → Usage and
    // the cards' budget tags have something to show (only when none is kept yet)
    const wfs = ((ctx.settings.workflows as Row[] | undefined) ??= []);
    if (!wfs.some((w) => w.id === "wf-release"))
      wfs.push({ id: "wf-release", name: "Release notes", steps: [{ id: "st1", mode: "run", profile_id: null, prompt: "Write the release notes." }, { id: "st2", mode: "review", profile_id: null, prompt: "" }] });
    if (!localStorage.getItem(LEDGER_KEY)) {
      const now = Date.now();
      const row = (back: number, kind: string, id: string, name: string, tokens: number, cost: number, runs = 1) => ({ day: dayFrom(now, -back), kind, id, name, tokens, cost, runs });
      const ledger: Row[] = [];
      for (let d = 0; d < 30; d += 3) ledger.push(row(d, "automation", "seed-ci", "CI health check", 90_000 + (d % 4) * 20_000, 0.6 + d / 50, 2));
      for (let d = 1; d < 30; d += 7) ledger.push(row(d, "automation", "seed-deps", "Dependency check", 61_400, 0.42));
      ledger.push(row(12, "automation", "seed-gone", "Old nightly report", 240_000, 1.8, 4));
      ledger.push(row(0, "workflow", "wf-release", "Release notes", 180_000, 1.1), row(9, "workflow", "wf-release", "Release notes", 150_000, 0.9));
      ledger.push(row(0, "queue", "queue", "", 320_000, 2.4, 3), row(0, "goal", "goal", "", 140_000, 0, 1));
      localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger));
      localStorage.setItem(PREFS_KEY, JSON.stringify({ dailyCap: 2_000_000, liftedDay: null, workflows: { "wf-release": 400_000 } }));
    }
  }

  const upsertRun = (r: Row) => {
    const i = runs.findIndex((x) => x.id === r.id);
    if (i >= 0) runs[i] = r;
    else runs.push(r);
    runs.sort((a, b) => b.created_at - a.created_at);
    runs.splice(200, runs.length);
  };

  return (cmd: string, a: Row): unknown => {
    switch (cmd) {
      case "automation_runs":
        return structuredClone(runs);
      case "automation_run_save": {
        const r = a.run as Row;
        // automations.rs: a scheduled run's first record moves the automation's `last_run_at`
        if (r.source === "automation" && r.trigger === "schedule") {
          const x = list().find((y) => y.id === r.source_id);
          if (x && !(x.last_run_at >= r.created_at)) x.last_run_at = r.created_at;
        }
        upsertRun(structuredClone(r));
        return null;
      }
      case "automation_runs_mark_read":
        for (const r of runs) if (!a.ids?.length || a.ids.includes(r.id)) r.read = true;
        return null;
      case "automation_runs_clear":
        runs.splice(0, runs.length, ...runs.filter((r) => r.status === "running"));
        return null;
      case "automation_save": {
        const x = structuredClone(a.automation) as Row;
        for (const k of ["name", "prompt", "workdir", "profile_id"]) x[k] = String(x[k] ?? "").trim();
        if (!x.id || !x.name || !x.prompt || !x.workdir || !x.profile_id) throw "an automation needs a name, a prompt, a folder and an account";
        if (!["readonly", "branch"].includes(x.mode)) throw "unknown mode";
        x.schedule = normalizeSchedule(x.schedule);
        // automations.rs `token_cap`: none (absent), or clamped
        for (const k of ["token_cap", "day_token_cap"]) {
          const cap = normalizeCap(x[k]);
          if (cap == null) delete x[k];
          else x[k] = cap;
        }
        if (x.enabled) {
          const p = ctx.profiles.find((q) => q.id === x.profile_id);
          if (!p) throw "choose an account";
          if (interactive(p)) throw INTERACTIVE_MSG;
          if (x.mode === "readonly" && NO_READ_ONLY.includes(p.provider)) throw 'this provider has no read-only mode: use "on its own branch" instead';
          const perm = (ctx.settings.permissions as Row)[p.provider];
          if (x.mode === "branch" && ((p.provider === "claude" && perm === "default") || (p.provider === "codex" && perm === "supervised"))) {
            throw "this account's permission asks before each action and nobody is there to answer. Change it in the chat's permission menu, or use the read-only mode";
          }
        }
        const now = clock.now();
        const old = list().find((y) => y.id === x.id);
        if (old) {
          const rearm = JSON.stringify(x.schedule) !== JSON.stringify(old.schedule) || (x.enabled && !old.enabled) || old.armed_at == null;
          x.last_run_at = old.last_run_at;
          x.armed_at = rearm ? now : old.armed_at;
          Object.assign(old, x);
        } else {
          x.last_run_at = null;
          x.armed_at = now;
          list().push(x);
        }
        return structuredClone(list());
      }
      case "automation_delete": {
        const i = list().findIndex((y) => y.id === a.id);
        if (i >= 0) list().splice(i, 1);
        return structuredClone(list());
      }
      case "automation_arm_turn": {
        const s = ctx.byId(a.sessionId);
        const p = ctx.profiles.find((q) => q.id === s.profile_id);
        if (!p) throw "this session's account was removed";
        if (interactive(p)) throw INTERACTIVE_MSG;
        if (a.mode === "readonly" && NO_READ_ONLY.includes(p.provider)) throw 'this provider has no read-only mode: use "on its own branch" instead';
        armed.set(a.sessionId, { perm: a.mode === "readonly" ? "plan" : null, name: a.name });
        return null;
      }
      case "automation_check_folder": {
        const wd = String(a.workdir ?? "").trim();
        if (!wd || wd.startsWith("/tmp/missing")) return { exists: false, repo: false, has_commit: false };
        if (wd.startsWith("/tmp/plain")) return { exists: true, repo: false, has_commit: false };
        return { exists: true, repo: true, has_commit: !wd.startsWith("/tmp/empty") };
      }
      case "missing_folders":
        return (a.dirs as string[]).filter((d) => d.startsWith("/tmp/missing"));
      default:
        return NOT_MINE;
    }
  };
}
