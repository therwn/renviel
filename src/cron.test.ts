import { describe, expect, it } from "vitest";
import { cronMinGap, parseCron } from "./lib/cron";
import { cronNext, describeSchedule, scheduleProblem, lastDue } from "./lib/automations";
import { proposalDraft } from "./lib/task-proposals";
import { setCurrentLanguage, tt } from "./i18n";
import type { Profile, Session, TaskProposal } from "./api";
import cronRs from "../src-tauri/src/cron.rs?raw";

const NY = "America/New_York";
const at = (iso: string) => new Date(iso).getTime();
const iso = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());

describe("cron", () => {
  it("reads five fields and refuses the rest", () => {
    expect(parseCron("0 9 * * 1-5")?.minutes).toEqual([0]);
    expect(parseCron("*/20 8-10 * * *")?.minutes).toEqual([0, 20, 40]);
    expect(parseCron("5/15 * * * *")?.minutes).toEqual([5, 20, 35, 50]);
    expect([...(parseCron("0 0 * * 7")?.dow ?? [])]).toEqual([0]);
    for (const bad of ["", "* * * *", "60 * * * *", "* * 0 * *", "* * * * 8", "a b c d e", "*/0 * * * *"]) expect(parseCron(bad)).toBeNull();
  });

  it("keeps the 30-minute floor, across midnight too", () => {
    expect(cronMinGap(parseCron("*/30 * * * *")!)).toBe(30);
    expect(cronMinGap(parseCron("50 23,0 * * *")!)).toBe(60);
    expect(scheduleProblem({ kind: "cron", expr: "*/15 * * * *" })).toBe("interval");
    expect(scheduleProblem({ kind: "cron", expr: "nope" })).toBe("cron");
    expect(scheduleProblem({ kind: "cron", expr: "0 9 * * 1-5" })).toBeNull();
    // the Rust twin checks the same floor
    expect(cronRs).toContain("pub fn min_gap");
  });

  it("runs on local wall-clock times, through clock changes", () => {
    // weekdays at 09:00 from a Friday evening: Monday 09:00 EST
    expect(iso(cronNext("0 9 * * 1-5", at("2026-11-06T23:00:00Z"), NY))).toBe("2026-11-09T14:00:00.000Z");
    // 02:30 doesn't happen on 2026-03-08 in New York: it runs at 03:30 (EDT)
    expect(iso(cronNext("30 2 * * *", at("2026-03-08T05:00:00Z"), NY))).toBe("2026-03-08T07:30:00.000Z");
    // 01:30 happens twice on 2026-11-01: once, at the first one (EDT)
    const first = cronNext("30 1 * * *", at("2026-11-01T04:00:00Z"), NY)!;
    expect(iso(first)).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(cronNext("30 1 * * *", first, NY))).toBe("2026-11-02T06:30:00.000Z");
    // either day field when both are restricted: the 1st or any Monday
    expect(iso(cronNext("0 12 1 * 1", at("2026-10-27T00:00:00Z"), "UTC"))).toBe("2026-11-01T12:00:00.000Z");
    // a slot missed while closed is found again (every 30 minutes over 8 days)
    expect(lastDue({ kind: "cron", expr: "*/30 * * * *" }, at("2026-10-20T00:00:00Z"), at("2026-10-26T10:10:00Z"), "UTC")).toBe(at("2026-10-26T10:00:00Z"));
  });

  it("is described plainly", () => {
    setCurrentLanguage("en");
    expect(describeSchedule({ kind: "cron", expr: "0 9 * * 1-5" }, tt, "en")).toBe("Cron 0 9 * * 1-5");
  });

  it("a proposal opens as a task the person still has to save", () => {
    const p: TaskProposal = { id: "x", session_id: "s1", name: "Builds", prompt: "Check builds", cron: "0 9 * * 1-5", mode: "readonly", at: 0 };
    const profiles = [{ id: "p1", provider: "codex", label: "Codex", account_hint: "me@x", created_at: 0 }] as unknown as Profile[];
    const d = proposalDraft(p, { id: "s1", profile_id: "p1", workdir: "/w" } as unknown as Session, profiles, "new");
    expect(d).toMatchObject({ id: "new", name: "Builds", profile_id: "p1", workdir: "/w", schedule: { kind: "cron", expr: "0 9 * * 1-5" }, mode: "readonly" });
  });
});
