import { describe, expect, it } from "vitest";
import pageSrc from "./components/ScheduledPage.tsx?raw";
import css from "./styles.css?raw";
import { automations as texts } from "./locales/automations";
import { RUN_BUDGET_MS, type AutomationRun } from "./lib/automations";
import {
  TEMPLATES,
  byFolder,
  fmtDuration,
  fromTemplate,
  lastRuns,
  runProgress,
  tplKey,
  usualDuration,
  waitFraction,
} from "./lib/scheduled-cards";

// The Scheduled tasks page as cards (owner,
// 2026-11-27): faces, the last runs as bars, a ring before the next run, a
// running task's progress as a bar, ready-made tasks.

const run = (o: Partial<AutomationRun>): AutomationRun => ({
  id: Math.random().toString(36).slice(2),
  source: "automation",
  source_id: "a1",
  name: "x",
  trigger: "schedule",
  status: "finished",
  mode: "readonly",
  created_at: 0,
  due_at: 0,
  read: true,
  ...o,
});

describe("the cards' numbers (lib/scheduled-cards.ts)", () => {
  it("gives a task a neutral mark, no character (owner, 2026-12-02)", () => {
    expect(pageSrc).not.toContain("agentIndexFor");
    expect(pageSrc).toContain("<TaskMark size={32} state={a.enabled ? state : \"idle\"} />");
    // the empty page is the person's own face
    expect(pageSrc).toContain('<YourFace size={64} className="sched-float mb-2" />');
  });

  it("shows the last seven runs oldest first, the newest on the right", () => {
    const runs = [
      run({ created_at: 1, status: "finished" }),
      run({ created_at: 3, status: "failed" }),
      run({ created_at: 2, status: "missed" }),
      run({ created_at: 4, status: "running" }),
      run({ created_at: 5, status: "finished", source_id: "other" }),
    ];
    expect(lastRuns("a1", runs)).toEqual(["none", "none", "none", "none", "ok", "warn", "bad"]);
    const many = Array.from({ length: 9 }, (_, i) => run({ created_at: i, status: i === 8 ? "failed" : "finished" }));
    expect(lastRuns("a1", many)).toHaveLength(7);
    expect(lastRuns("a1", many).at(-1)).toBe("bad");
  });

  it("counts the wait from the last firing (or switching on) to the next slot", () => {
    expect(waitFraction({ last_run_at: 0, armed_at: 100 }, 300, 200)).toBe(0.5);
    expect(waitFraction({ last_run_at: 150, armed_at: 100 }, 350, 250)).toBe(0.5);
    expect(waitFraction({}, 300, 200)).toBe(0);
    expect(waitFraction({ armed_at: 100 }, null, 200)).toBe(0);
  });

  it("measures a running task against its usual run, else its time limit, held under 95%", () => {
    const done = [
      run({ started_at: 1000, ended_at: 1000 + 60_000 }),
      run({ started_at: 1000, ended_at: 1000 + 240_000 }),
      run({ started_at: 1000, ended_at: 1000 + 300_000 }),
      run({ status: "failed", started_at: 1000, ended_at: 1001 }),
    ];
    expect(usualDuration("a1", done)).toBe(240_000);
    expect(usualDuration("nope", done)).toBeNull();
    const p = runProgress({ started_at: 1000, created_at: 0 }, 240_000, 1000 + 120_000);
    expect(p).toMatchObject({ elapsed: 120_000, of: 240_000, usual: true, pct: 50 });
    expect(runProgress({ created_at: 0 }, 1000, 10_000).pct).toBe(95);
    expect(runProgress({ created_at: 0 }, null, 60_000)).toMatchObject({ of: RUN_BUDGET_MS, usual: false });
  });

  it("says durations in both languages", () => {
    expect(fmtDuration(113_000, "tr")).toBe("1 dk 53 sn");
    expect(fmtDuration(113_000, "en")).toBe("1 min 53 s");
    expect(fmtDuration(9_000, "en")).toBe("9 s");
    expect(fmtDuration(30 * 60_000, "tr")).toBe("30 dk 00 sn");
  });

  it("groups tasks by folder under the project's name", () => {
    const g = byFolder([
      { workdir: "~/code/web" } as never,
      { workdir: "~/code/api/" } as never,
      { workdir: "~/code/web" } as never,
      { workdir: "C:\\src\\tool" } as never,
    ]);
    expect(g.map((x) => [x.name, x.tasks.length])).toEqual([["api", 1], ["tool", 1], ["web", 2]]);
  });
});

describe("ready-made tasks", () => {
  it("have their words in both languages and fill the editor, not save", () => {
    for (const tpl of TEMPLATES)
      for (const part of ["name", "desc", "prompt"] as const) {
        expect(texts.en[tplKey(tpl, part) as keyof typeof texts.en], `${tpl.id}.${part}`).toBeTruthy();
        expect(texts.tr[tplKey(tpl, part) as keyof typeof texts.tr], `${tpl.id}.${part}`).toBeTruthy();
      }
    const a = fromTemplate(TEMPLATES[0], "id1", "p1", "~/code", (k) => `<${k}>`);
    expect(a).toMatchObject({ id: "id1", profile_id: "p1", workdir: "~/code", name: "<auto.tpl.morning.name>", enabled: true });
    // the editor opens filled in ("fresh"): the person saves it themselves
    expect(pageSrc).toMatch(/ctl\.openEditor\(fromTemplate\([^;]*\), true\)/);
    // only the one that fixes tests works on a branch; the rest only read
    expect(TEMPLATES.filter((x) => x.mode === "branch").map((x) => x.id)).toEqual(["fixtests"]);
  });
});

describe("the page (ScheduledPage.tsx)", () => {
  it("has three tabs and a New menu with the ready-made way in", () => {
    for (const k of ["auto.page.tabs.tasks", "auto.page.tabs.results", "auto.page.tabs.templates"]) expect(pageSrc).toContain(`t("${k}")`);
    expect(pageSrc).toContain('role="tablist"');
    expect(pageSrc).toContain('onSelect={() => setTab("templates")}');
  });

  it("puts a running task's buttons top right and its progress across the card", () => {
    const card = pageSrc.slice(pageSrc.indexOf("function RunningCard"), pageSrc.indexOf("function TemplateCard"));
    expect(card).toContain("<EdgeLight />");
    expect(card).toContain('className="flex gap-1.5 self-start"');
    expect(card).toContain('className="col-span-full grid gap-1.5" data-testid="sched-progress"');
    expect(card).toContain('role="progressbar"');
    // no sweeping shimmer: a bar that fills
    expect(card).not.toMatch(/shimmer|indeterminate/);
  });

  it("keeps a task card to one switch: run now, edit and delete are in its context menu", () => {
    const card = pageSrc.slice(pageSrc.indexOf("function TaskCard"), pageSrc.indexOf("function RunningCard"));
    expect(card).toContain("<Switch ");
    expect(card).not.toMatch(/<button[^>]*onClick=\{\(\) => ctl\.runNow/);
    expect(card).toContain("<ContextMenuItem disabled={running || !!problem} onSelect={() => ctl.runNow(a.id)}>");
    // a paused task can still be run by hand, as in the Tasks panel (the runner allows it)
    // the ring sits after the time, at the right edge
    expect(card).toMatch(/fmtWhen\(next, lang, now\)\}\s*\{next != null && next > now && <WaitRing/);
  });

  it("invites the first task in the middle, with no rules lines", () => {
    const empty = pageSrc.slice(pageSrc.indexOf('data-testid="automations-none"') - 200, pageSrc.indexOf('t("auto.page.empty.or")'));
    expect(empty).toContain("items-center");
    expect(empty).toContain('t("auto.page.empty.add")');
    expect(empty).not.toContain('t("auto.note")');
  });

  it("stills its motion with reduced motion", () => {
    expect(css).toContain(':root[data-motion="reduce"] :is(.sched-rise, .sched-bar, .sched-float, .sched-step) { animation: none; }');
    expect(css).toContain(':root[data-motion="reduce"] :is(.sched-card, .sched-fill) { transition: none; }');
  });
});

describe("the page with no task yet", () => {
  it("has no Results tab and no New button in the top bar: the middle of the page invites the first task", () => {
    expect(pageSrc).toContain("const noTasks = automations.length === 0 && going.length === 0;");
    expect(pageSrc).toContain("const hideResults = noTasks && done.length === 0;");
    expect(pageSrc).toMatch(/\.\.\.\(hideResults \? \[\] : \(\[\["results"/);
    expect(pageSrc).toContain('const tab = hideResults && picked === "results" ? "tasks" : picked;');
    const top = pageSrc.slice(pageSrc.indexOf("<TopBar"), pageSrc.indexOf("</TopBar>"));
    expect(top).toMatch(/\{!noTasks && \(\s*<DropdownMenu>\s*<DropdownMenuTrigger[\s\S]*data-testid="automations-new-menu"/);
  });
});
