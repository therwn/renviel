import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMsg, CheckResult, Session } from "./api";
import { t as translate, type I18nKey } from "./i18n";
import {
  checkErrorKey,
  checkFailureMessage,
  checkKey,
  checkLabel,
  checkState,
  dismissOffer,
  findCheck,
  fmtCheckTime,
  latestCheck,
  latestTurnIndex,
  normPath,
  offerDismissed,
  tailForAgent,
  withCheck,
} from "./lib/check";
import { sessionTurns } from "./lib/session-history";
import { parseSettingsImport, SettingsImportError } from "./lib/settings-import";
import { dict } from "./i18n";

// The verification gate's pure side: which check belongs to a session, how a
// result reads, what goes back to the agent, and the settings that hold it.

const en = (k: I18nKey, v?: Record<string, string | number>) => translate("en", k, v);
const tr = (k: I18nKey, v?: Record<string, string | number>) => translate("tr", k, v);

const result = (over: Partial<CheckResult> = {}): CheckResult => ({ command: "npm test", ok: false, code: 1, ms: 12_400, tail: "FAIL a.test.ts\n1 failed", ...over });
const msg = (role: ChatMsg["role"], kind: string, extra: Partial<ChatMsg> = {}): ChatMsg => ({ role, kind, text: "x", ts: 1, ...extra });
const session = (over: Partial<Session> = {}): Session => ({ id: "s", title: "t", workdir: "/work/app", profile_id: "p", messages: [], handoffs: [], created_at: 0, updated_at: 0, ...over });

describe("which check a session has", () => {
  it("files it under the session's folder, or for a branch session the folder it started in", () => {
    expect(checkKey(session())).toBe("/work/app");
    const wt = { repo: "/work/app", branch: "renviel/0102", base: "main", origin: "/work/app/web" };
    expect(checkKey(session({ workdir: "/home/me/.renviel/worktrees/app-1/x", worktree: wt }))).toBe("/work/app/web");
    expect(checkKey(session({ workdir: "/wt", worktree: { ...wt, origin: null } }))).toBe("/work/app");
  });

  it("serves a branch session from a check set on the main checkout", () => {
    const checks = { "/work/app": { command: "npm test", auto: true } };
    const branch = session({ workdir: "/wt/x", worktree: { repo: "/work/app", branch: "b", base: "main", origin: "/work/app" } });
    expect(findCheck(checks, checkKey(branch))?.command).toBe("npm test");
    expect(findCheck(checks, checkKey(session({ workdir: "/work/other" })))).toBeNull();
  });

  it("reads the same folder spelled another way as the same project (the Rust rule, check.rs norm_path)", () => {
    expect(normPath("/work/app/")).toBe("/work/app");
    expect(normPath("/work/app//")).toBe("/work/app");
    expect(normPath("/")).toBe("/");
    expect(normPath("C:\\Work\\App\\")).toBe(normPath("c:/work/app"));
    expect(normPath("/Work/App")).not.toBe(normPath("/work/app"));
    expect(findCheck({ "C:\\Work\\App": { command: "cargo test" } }, "c:/work/app/")?.command).toBe("cargo test");
    expect(findCheck({ "C:\\Work\\App": { command: "cargo test" } }, "c:/work/other")).toBeNull();
    // an empty command is no check
    expect(findCheck({ "/a": { command: "  " } }, "/a")).toBeNull();
    expect(findCheck(undefined, "/a")).toBeNull();
  });

  it("sets, replaces and removes a project's entry, keeping one per folder", () => {
    const a = withCheck({}, "/work/app", { command: " npm test ", auto: true });
    expect(a).toEqual({ "/work/app": { command: "npm test", auto: true } });
    // another spelling of the folder replaces the old entry
    expect(withCheck(a, "/work/app/", { command: "make test" })).toEqual({ "/work/app/": { command: "make test", auto: false } });
    expect(withCheck(a, "/work/other", { command: "x" })).toEqual({ ...a, "/work/other": { command: "x", auto: false } });
    expect(withCheck(a, "/work/app", null)).toEqual({});
    expect(withCheck(a, "/work/app", { command: "   " })).toEqual({});
    expect(withCheck(undefined, "/a", null)).toEqual({});
  });
});

describe("how a result reads", () => {
  it("tells passed, failed, timed out and never started apart", () => {
    expect(checkState(result({ ok: true, code: 0 }))).toBe("passed");
    expect(checkState(result())).toBe("failed");
    expect(checkState(result({ ok: false, code: null, timed_out: true }))).toBe("timeout");
    expect(checkState(result({ ok: false, code: null, error: "no such folder" }))).toBe("error");
    // a timeout wins over an error text, a failure with no code is still a failure
    expect(checkState(result({ code: null }))).toBe("failed");
  });

  it("says a check the mode held back was not run, in both languages, and never as a failure", () => {
    const held = result({ ok: false, code: null, ms: 0, tail: "", skipped: "asks" });
    expect(checkState(held)).toBe("skipped");
    expect(checkLabel(held, en)).toBe("Check not run · asks before each action");
    expect(checkLabel(held, tr)).toBe("Kontrol çalıştırılmadı · her işlemden önce sorulur");
    // the words that explain it and the refusal a loop gets say the same thing
    expect(en("check.skippedWhy")).toContain("the check doesn't start by itself");
    expect(en(checkErrorKey("check:asks") as I18nKey)).toContain("confirms each action");
    expect(tr(checkErrorKey("check:asks") as I18nKey)).toContain("onay istiyor");
  });

  it("writes the chip the way the owner asked", () => {
    expect(checkLabel(result({ ok: true, code: 0, ms: 12_000 }), en)).toBe("Check passed · 12s");
    expect(checkLabel(result({ ok: true, code: 0, ms: 65_000 }), en)).toBe("Check passed · 1m 5s");
    expect(checkLabel(result({ code: 1 }), en)).toBe("Check failed (exit 1)");
    expect(checkLabel(result({ code: 101 }), en)).toBe("Check failed (exit 101)");
    expect(checkLabel(result({ code: null }), en)).toBe("Check failed");
    expect(checkLabel(result({ code: null, timed_out: true }), en)).toBe("Check timed out");
    expect(checkLabel(result({ code: null, error: "x" }), en)).toBe("Check couldn't start");
    expect(checkLabel(result({ ok: true, code: 0, ms: 12_000 }), tr)).toBe("Kontrol geçti · 12 sn");
    expect(checkLabel(result({ code: 2 }), tr)).toBe("Kontrol başarısız (çıkış kodu 2)");
    // a fast check still reads as at least a second
    expect(fmtCheckTime(40, en)).toBe("1s");
  });

  it("finds the latest turn and its check, past a second opinion", () => {
    const turn = (check?: CheckResult) => msg("agent", "text", { turn: { duration_ms: 1, steps: 0, check } });
    const second = msg("agent", "second", { turn: { duration_ms: 1, steps: 0 } });
    expect(latestTurnIndex([])).toBe(-1);
    expect(latestTurnIndex([msg("user", "text"), msg("agent", "text")])).toBe(-1);
    const list = [msg("user", "text"), turn(result()), second, msg("user", "text")];
    expect(latestTurnIndex(list)).toBe(1);
    expect(latestCheck(list)?.command).toBe("npm test");
    expect(latestCheck([msg("user", "text"), turn()])).toBeNull();
    expect(latestCheck([])).toBeNull();
  });
});

describe("what goes back to the agent", () => {
  it("names the command, how it ended, the end of the output and what comes next", () => {
    const m = checkFailureMessage(result(), en);
    expect(m).toBe("The check `npm test` failed (exit 1). Output tail:\n\n```\nFAIL a.test.ts\n1 failed\n```\n\nFix it; I'll run the check again.");
    // the loop's marker goes first, on a line of its own
    const loop = checkFailureMessage(result(), en, "Goal loop · attempt 2/5");
    expect(loop.startsWith("_Goal loop · attempt 2/5_\n\nThe check `npm test` failed (exit 1).")).toBe(true);
    expect(checkFailureMessage(result({ code: null, timed_out: true, ms: 600_000 }), en)).toContain("timed out after 10m 0s");
    expect(checkFailureMessage(result({ code: null }), en)).toContain("The check `npm test` failed. Output tail:");
    // no output: no empty fence
    expect(checkFailureMessage(result({ tail: "" }), en)).toBe("The check `npm test` failed (exit 1). Output tail:\n\nFix it; I'll run the check again.");
    expect(checkFailureMessage(result(), tr)).toContain("`npm test` kontrolü başarısız oldu (çıkış kodu 1)");
  });

  it("fences the output with more backticks than it holds", () => {
    const m = checkFailureMessage(result({ tail: "see ```js\nx\n``` above" }), en);
    expect(m).toContain("````\nsee ```js\nx\n``` above\n````");
  });

  it("sends only the end of a long output, from a line start", () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `line ${i + 1}`);
    const cut = tailForAgent(lines.join("\n"), 1000);
    expect(cut.length).toBeLessThanOrEqual(1000);
    expect(cut.endsWith("line 3000")).toBe(true);
    const kept = cut.split("\n");
    const first = Number(kept[0].replace("line ", ""));
    expect(kept.every((l, i) => l === `line ${first + i}`)).toBe(true);
    // short output stays as it is; one huge line keeps its end
    expect(tailForAgent("a\nb")).toBe("a\nb");
    expect(tailForAgent("x".repeat(5000), 100)).toBe("x".repeat(100));
  });

  it("turns the commands' rejections into words", () => {
    expect(checkErrorKey("check:none")).toBe("check.err.none");
    expect(checkErrorKey(new Error("check:busy"))).toBe("check.err.busy");
    expect(checkErrorKey("check:no-turn")).toBe("check.err.noTurn");
    expect(checkErrorKey("check:interactive")).toBe("check.err.interactive");
    expect(checkErrorKey("check:read-only")).toBe("check.err.readOnly");
    expect(checkErrorKey("something else")).toBeNull();
  });
});

describe("the one-time offer to set a check up", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("stays away for a project once it was closed, whichever way the folder is spelled", () => {
    expect(offerDismissed("/work/app")).toBe(false);
    dismissOffer("/work/app");
    expect(offerDismissed("/work/app")).toBe(true);
    expect(offerDismissed("/work/app/")).toBe(true);
    expect(offerDismissed("/work/other")).toBe(false);
    // closing twice keeps one entry; a broken value is ignored
    dismissOffer("/work/app/");
    expect(JSON.parse(store.get("renviel-check-offer")!)).toEqual(["/work/app"]);
    store.set("renviel-check-offer", "{not json");
    expect(offerDismissed("/work/app")).toBe(false);
  });

  it("is harmless without storage", () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(offerDismissed("/a")).toBe(false);
    expect(() => dismissOffer("/a")).not.toThrow();
  });
});

describe("History", () => {
  it("carries the check's state on the turn's row", () => {
    const s = session({
      messages: [
        msg("user", "text"),
        msg("agent", "text", { turn: { duration_ms: 1, steps: 0, check: result({ ok: true, code: 0 }) } }),
        msg("user", "text"),
        msg("agent", "text", { turn: { duration_ms: 1, steps: 0, check: result() } }),
        msg("user", "text"),
        msg("agent", "text", { turn: { duration_ms: 1, steps: 0 } }),
        msg("user", "text"),
        msg("agent", "text", { turn: { duration_ms: 1, steps: 0, check: result({ code: null, timed_out: true }) } }),
      ],
    });
    expect(sessionTurns(s).map((t) => t.check)).toEqual(["passed", "failed", null, "timeout"]);
  });
});

describe("the settings that hold the checks", () => {
  it("are imported with auto OFF, whatever the file says (a file must not start running commands)", () => {
    const out = parseSettingsImport({ theme: "dark", checks: { "/work/app": { command: "npm test", auto: true }, "/work/b": { command: "make test" } } });
    expect(out.checks).toEqual({ "/work/app": { command: "npm test", auto: false }, "/work/b": { command: "make test", auto: false } });
    // an export from before the gate has none
    expect(parseSettingsImport({ theme: "dark" }).checks).toBeUndefined();
  });

  it("name the field with the wrong shape", () => {
    const bad = (raw: unknown) => {
      try {
        parseSettingsImport(raw);
        return null;
      } catch (e) {
        return e instanceof SettingsImportError ? e.field : "not-settings";
      }
    };
    expect(bad({ theme: "dark", checks: [] })).toBe("checks");
    expect(bad({ theme: "dark", checks: { "/a": { auto: true } } })).toBe("checks./a.command");
    expect(bad({ theme: "dark", checks: { "/a": { command: "x", auto: "yes" } } })).toBe("checks./a.auto");
    expect(bad({ theme: "dark", checks: { "/a": "npm test" } })).toBe("checks./a");
  });
});

describe("the words", () => {
  it("exist in both languages for every key the gate uses", () => {
    const mine = Object.keys(dict.en).filter((k) => k.startsWith("check.") || k.startsWith("goal."));
    expect(mine.length).toBeGreaterThan(60);
    for (const k of mine) expect(Object.keys(dict.tr)).toContain(k);
    // no em dashes in the copy
    for (const k of mine) {
      expect((dict.en as Record<string, string>)[k]).not.toContain("—");
      expect((dict.tr as Record<string, string>)[k]).not.toContain("—");
    }
  });
});
