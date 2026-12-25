// Owner, 2026-12-22: a finished turn's thinking and steps are one line that
// says how long it worked, and that a step failed when one did.
import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import type { ChatMsg, TurnMeta } from "./api";
import { failedSteps, stepFailed, thoughtPreview, workedMs } from "./lib/steps-line";

const row = (role: string, kind: string, text = "", over: Partial<ChatMsg> = {}) => ({ role, kind, text, ...over }) as ChatMsg;
const turn = (over: Partial<TurnMeta> = {}) => ({ duration_ms: 68_000, steps: 2, ...over }) as TurnMeta;
const call = (text: string, exit_code: number | null, ok: boolean | null = false, kind = "command") =>
  row("tool", kind, text, { tool: { id: "x", ok, exit_code } });

describe("how long a run of steps worked", () => {
  const plain = [
    row("user", "text", "a", { ts: 100 }),
    row("reasoning", "text", "b", { ts: 101 }),
    row("tool", "command", "ls", { ts: 110 }),
    row("agent", "text", "c", { ts: 160, turn: turn() }),
  ];

  it("is the turn's own time when its steps are one run", () => {
    expect(workedMs(plain, 1, 2)).toBe(68_000);
  });

  it("is the rows' time when an answer or a message splits the turn", () => {
    const split = [...plain.slice(0, 3), row("agent", "text", "half", { ts: 130 }), row("tool", "command", "ls", { ts: 140 }), row("agent", "text", "c", { ts: 160, turn: turn() })];
    expect(workedMs(split, 1, 2)).toBe(29_000);
    expect(workedMs(split, 4, 4)).toBe(20_000);
    const steered = [...plain.slice(0, 3), row("user", "steered", "also", { ts: 120 }), row("tool", "command", "ls", { ts: 125 }), row("agent", "text", "c", { ts: 160, turn: turn() })];
    expect(workedMs(steered, 4, 4)).toBe(35_000);
  });

  it("doesn't borrow another turn's time", () => {
    // the first turn left no summary: the second request began its own
    const later = plain.map((m) => ({ ...m, ts: m.ts! + 1000 }));
    const next = [...plain.slice(0, 3), row("user", "text", "again", { ts: 1100 }), ...later.slice(1).map((m) => (m.turn ? { ...m, turn: turn({ duration_ms: 58_000 }) } : m))];
    expect(workedMs(next, 1, 2)).toBe(999_000);
    expect(workedMs(next, 4, 5)).toBe(58_000);
  });

  it("isn't said for a stopped turn (its footer does) or without a clock", () => {
    expect(workedMs([...plain.slice(0, 3), row("system", "turn", "", { ts: 120, turn: turn({ stopped: true }) })], 1, 2)).toBeNull();
    expect(workedMs([row("tool", "command", "ls"), row("agent", "text", "c")], 0, 0)).toBeNull();
  });
});

describe("a step that failed", () => {
  it("is a call that ended badly, not one without a result", () => {
    expect(stepFailed(call("npm test", 1))).toBe(true);
    expect(stepFailed(call("npm test", null, null))).toBe(false);
    expect(stepFailed(call("npm test", 0, true))).toBe(false);
    expect(stepFailed(call("src/a.ts", null, false, "Edit"))).toBe(true);
  });

  it("isn't a search that found nothing or a difference that was found", () => {
    for (const c of ["rg TODO src", "cd app && grep -r x .", "cat a | grep b", "bash -lc 'rg -n foo'", "/bin/zsh -lc \"git diff --exit-code\"", "git -C /w grep foo", "test -f a", "[ -d b ]", "diff a b"])
      expect(stepFailed(call(c, 1)), c).toBe(false);
    // a separator that is part of what is searched for, a variable in front,
    // the shells Windows runs a command with
    for (const c of ['rg "TODO|FIXME" src', "/bin/zsh -lc \"rg -n 'login|logout' src\"", "LC_ALL=C grep x y", 'pwsh -Command "rg foo"', '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "rg foo; rg bar"', "cmd /c findstr foo a.txt", "cmd.exe /d /s /c \"rg foo\""])
      expect(stepFailed(call(c, 1)), c).toBe(false);
    // a chain that ended without a word stopped where the answer was no
    expect(stepFailed(call("test -f a && cat a", 1))).toBe(false);
    const wrote = (output: string, exit_code: number | null = 1) => row("tool", "Bash", "rg x && npm test", { tool: { id: "x", ok: false, exit_code, output } });
    expect(stepFailed(wrote("2 tests failed"))).toBe(true);
    // a CLI that writes the code over the output instead of giving it
    expect(stepFailed(wrote("Exit code 1", null))).toBe(false);
    expect(stepFailed(wrote("Exit code 1\n2 tests failed", null))).toBe(true);
    expect(stepFailed(wrote("Exit code 2", null))).toBe(true);
    expect(stepFailed(row("tool", "Bash", "rg x", { tool: { id: "x", ok: false, exit_code: null, output: "" } }))).toBe(true);
    // the program itself failed, or what came last isn't a search
    for (const [c, code] of [["rg TODO src", 2], ["grepper x", 1], ["git push", 1], ["testcafe run", 1]] as const)
      expect(stepFailed(call(c, code)), c).toBe(true);
  });

  it("is counted over the run's calls", () => {
    expect(failedSteps([call("npm test", 1), row("reasoning", "text", "x"), call("rg x", 1), call("npm test", 0, true)])).toBe(1);
  });
});

describe("the line", () => {
  const src = chatSrc.slice(chatSrc.indexOf("function StageGroup("), chatSrc.indexOf("function ThinkingStage("));

  it("has the time or the count, a failure and the arrow, nothing else", () => {
    const button = src.slice(src.indexOf("<button"), src.indexOf("</button>"));
    expect(button).toContain('t("steps.worked", { t: fmtDuration(worked, t) })');
    expect(button.indexOf("<StatusBadge")).toBeLessThan(button.indexOf("<ChevronRight"));
    expect(button).not.toMatch(/toolIcon|toolLabel|fmtToolDuration/);
  });

  it("starts where the answer's text does, close under its request", () => {
    expect(src).toContain('className="ml-10 ');
    // the row lets a click through to the line it shares its band with
    expect(chatSrc).toContain('it.m.role === "user" ? "pointer-events-none items-end" : "items-stretch"');
    expect(chatSrc).toContain("[&>*]:pointer-events-auto");
    expect(chatSrc).toContain('it.close && "z-[1] -mb-6"');
    // the pane's width at which the two would meet: sooner beside a failure or a name
    expect(chatSrc).toContain('it.close === "line" && "@max-md/chat:mb-0"');
    expect(chatSrc).toContain('it.close === "wide" && "@max-lg/chat:mb-0"');
  });

  it("shows thinking by its first words", () => {
    expect(thoughtPreview("\n**Check the middleware**\nThen the tests.")).toBe("Check the middleware");
    expect(thoughtPreview("")).toBe("");
  });
});
