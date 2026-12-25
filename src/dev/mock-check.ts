// Dev only (the plain-browser mock, see mock-ipc.ts): a fake verification gate.
// A project's check "runs" after a fake turn (or by hand) and answers from a
// script, so the whole flow can be clicked through and driven by a browser test
// without a shell: set a check up, see the chip pass and fail, open the output,
// send it to the agent, start a goal loop that fails twice and then passes, press
// Stop mid-loop, watch it stall.
//
// The prompt picks the story (a loop's own follow-ups never change it):
//   "flaky"   the check fails twice, then passes (a goal loop's good ending)
//   "always"  the check always fails (exit 1)
//   "stall"   it always fails and the fake turns change no files
//   "timeout" the check times out
//   anything else: it passes
import type { CheckResult, FileStat, ProjectCheck } from "../api";
import { checkKey, findCheck } from "../lib/check";

type Story = "flaky" | "always" | "stall" | "timeout" | "pass";

interface Host {
  settings: { checks?: Record<string, ProjectCheck> };
  byId: (id: string) => Record<string, any>;
  agentEvent: (sid: string, event: unknown) => unknown;
  sleep: (ms: number) => Promise<unknown>;
  running: Set<string>;
  startedAt: Map<string, number>;
  /** an account a person has to drive every turn of (a coding plan) */
  interactive: (sid: string) => boolean;
  /** the account's mode confirms each action (Claude Ask, Codex Supervised) */
  asks: (sid: string) => boolean;
}

const FAILING = [
  "FAIL src/auth/pkce.test.ts",
  "  verify()",
  "    ✓ accepts a valid code (3 ms)",
  "    ✕ rejects an expired code (4 ms)",
  "",
  "  ● verify() › rejects an expired code",
  "",
  "    expect(received).toBe(expected)",
  "",
  "    Expected: false",
  "    Received: true",
  "",
  "      at Object.<anonymous> (src/auth/pkce.test.ts:14:30)",
  "",
  "Tests:       1 failed, 11 passed, 12 total",
  "Time:        1.482 s",
].join("\n");

const PASSING = ["PASS src/auth/pkce.test.ts", "PASS src/auth/middleware.test.ts", "", "Tests:       12 passed, 12 total", "Time:        1.31 s"].join("\n");

export function createCheckMock(h: Host) {
  const forced = new Set<string>();
  const story = new Map<string, Story>();
  const runs = new Map<string, number>();
  const stops = new Set<string>();
  const checking = new Map<string, { command: string; started: number }>();

  const configFor = (sid: string) => findCheck(h.settings.checks, checkKey(h.byId(sid) as never));
  const nowS = () => Math.floor(Date.now() / 1000);

  /** the fake check's answer for this run */
  function answer(sid: string, command: string): CheckResult {
    const n = (runs.get(sid) ?? 0) + 1;
    runs.set(sid, n);
    const s = story.get(sid) ?? "pass";
    if (s === "timeout") return { command, ok: false, code: null, ms: 600_000, tail: `${FAILING.split("\n").slice(0, 4).join("\n")}\n`, timed_out: true };
    const fails = s === "always" || s === "stall" || (s === "flaky" && n <= 2);
    return fails
      ? { command, ok: false, code: 1, ms: 1800 + n * 400, tail: FAILING }
      : { command, ok: true, code: 0, ms: 1500, tail: PASSING };
  }

  /** runs the fake check as part of a run: a "Running check" step, then the answer (null = stopped) */
  async function runCheck(sid: string, command: string): Promise<CheckResult | null> {
    if (stops.has(sid)) return null;
    checking.set(sid, { command, started: nowS() });
    await h.agentEvent(sid, { type: "tool", name: "check", detail: command, body: null });
    // long enough for the Tasks panel's 2 s poll to see it
    for (let i = 0; i < 30; i++) {
      await h.sleep(100);
      if (stops.has(sid)) {
        checking.delete(sid);
        return null;
      }
    }
    checking.delete(sid);
    return answer(sid, command);
  }

  return {
    /** a person's prompt may pick the story; a loop's follow-up never does */
    script(sid: string, prompt: string) {
      if (/^_?(Goal loop|Hedef döngüsü)/.test(prompt)) return;
      const next: Story | null = /flaky/i.test(prompt) ? "flaky" : /always/i.test(prompt) ? "always" : /stall/i.test(prompt) ? "stall" : /timeout/i.test(prompt) ? "timeout" : null;
      if (next) {
        story.set(sid, next);
        runs.set(sid, 0);
      }
    },
    /** what the fake turn changed: nothing in the "stall" story, a file when a check is in play, else the mock's own default */
    files(sid: string): FileStat[] | undefined {
      if (story.get(sid) === "stall") return [];
      return configFor(sid) || forced.has(sid) || story.has(sid) ? [{ path: "src/auth/pkce.ts", status: "M", added: 5, removed: 1 }] : undefined;
    },
    /** after a fake turn: the check, when it is due (set to run by itself, or a loop forced it) */
    async after(sid: string): Promise<CheckResult | null> {
      const cfg = configFor(sid);
      if (!cfg || !(cfg.auto || forced.has(sid))) return null;
      // held back, like check.rs `decide`: a record that it was not run, nothing ran
      if (h.asks(sid)) return { command: cfg.command.trim(), ok: false, ms: 0, tail: "", skipped: "asks" };
      return runCheck(sid, cfg.command.trim());
    },
    stopped: (sid: string) => stops.has(sid),
    stop: (sid: string) => void stops.add(sid),
    clearStop: (sid: string) => void stops.delete(sid),
    /** the stopped fake turn ends the way the real one does: `done`, not ok */
    async abort(sid: string) {
      stops.delete(sid);
      h.running.delete(sid);
      await h.agentEvent(sid, { type: "done", ok: false });
    },
    checking: (sid: string) => checking.get(sid) ?? null,
    /** the gate's own commands (main.rs / check.rs): undefined = not ours */
    async ipc(cmd: string, a: Record<string, any>): Promise<{ value: unknown } | undefined> {
      switch (cmd) {
        case "clear_forced_checks":
          forced.clear();
          return { value: null };
        case "set_check_forced": {
          if (!a.on) {
            forced.delete(a.sessionId);
            return { value: null };
          }
          if (!configFor(a.sessionId)) throw "check:none";
          if (h.interactive(a.sessionId)) throw "check:interactive";
          if (h.asks(a.sessionId)) throw "check:asks";
          forced.add(a.sessionId);
          return { value: null };
        }
        case "run_check_now": {
          const sid = a.sessionId as string;
          const x = h.byId(sid);
          const cfg = configFor(sid);
          if (!cfg) throw "check:none";
          if (!x.messages.some((m: any) => m.turn && !(m.role === "agent" && m.kind === "second"))) throw "check:no-turn";
          if (h.running.has(sid)) throw "check:busy";
          h.running.add(sid);
          h.startedAt.set(sid, nowS());
          stops.delete(sid);
          const r = await runCheck(sid, cfg.command.trim());
          if (r) {
            const m = [...x.messages].reverse().find((q: any) => q.turn && !(q.role === "agent" && q.kind === "second"));
            if (m) m.turn.check = r;
          }
          h.running.delete(sid);
          stops.delete(sid);
          await h.agentEvent(sid, { type: "done", ok: r != null });
          return { value: structuredClone(x) };
        }
        default:
          return undefined;
      }
    },
  };
}
