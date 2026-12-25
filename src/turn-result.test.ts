// Owner, 2026-12-22: what the last turn left stays in sight under its answer
// (files, the check, review, commit); older answers keep it on hover.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import resultSrc from "./components/TurnResult.tsx?raw";
import type { GitInfo, TurnMeta } from "./api";
import { TurnFooter } from "./components/ChatExtras";
import { VerifyContext } from "./lib/verify-api";
import { setCurrentLanguage } from "./i18n";
import { NOTHING_NEXT, turnNext } from "./lib/turn-result";

beforeAll(() => setCurrentLanguage("en"));

const files = [
  { path: "src/a.ts", status: "M", added: 4, removed: 1 },
  { path: "src/b.ts", status: "A", added: 3, removed: 0 },
];
const git = (over: Partial<GitInfo> = {}) =>
  ({ repo: true, root: "/w", host: "github", files: [{ path: "src/a.ts", status: "M" }], files_total: 1, ...over }) as GitInfo;
const foot = (meta: Partial<TurnMeta>, over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(VerifyContext.Provider, { value: { checks: {} } as never }, createElement(TurnFooter, {
      sessionId: "s",
      session: { id: "s", workdir: "/w", messages: [] },
      idx: 0,
      meta: { duration_ms: 7000, steps: 1, files, ...meta } as TurnMeta,
      running: false,
      latest: true,
      onSession: () => {},
      onReviewTurn: () => {},
      ...over,
    } as never)),
  );

describe("what can follow a turn", () => {
  it("offers a commit only while one of its files is uncommitted", () => {
    expect(turnNext(git(), { files })).toEqual({ commit: true, pr: "pr" });
    expect(turnNext(git({ files: [], files_total: 0 }), { files }).commit).toBe(false);
    // the person's own edit elsewhere isn't this turn's
    expect(turnNext(git({ files: [{ path: "README.md", status: "M" }] as never }), { files }).commit).toBe(false);
    // more files than git listed: it may be among them
    expect(turnNext(git({ files: [], files_total: 900 }), { files }).commit).toBe(true);
  });

  it("finds a file from a subfolder, in a new folder and with Windows' slashes", () => {
    const has = (path: string, f = files) => turnNext(git({ files: [{ path, status: "M" }] as never }), { files: f }).commit;
    expect(has("packages/web/src/a.ts")).toBe(true);
    expect(has("src/")).toBe(true);
    expect(has("other/src-a.ts")).toBe(false);
    expect(has("src/a.ts", [{ path: "src\\a.ts", status: "M", added: 1, removed: 0 }])).toBe(true);
  });

  it("names the request as the host does, and offers none without a host", () => {
    expect(turnNext(git({ host: "gitlab" }), { files }).pr).toBe("mr");
    expect(turnNext(git({ host: null }), { files }).pr).toBeNull();
    expect(turnNext(git({ repo: false }), { files })).toBe(NOTHING_NEXT);
    expect(turnNext(null, { files })).toBe(NOTHING_NEXT);
    expect(turnNext(git(), { files, reverted: true })).toBe(NOTHING_NEXT);
  });
});

describe("the last turn's card", () => {
  it("is in sight under the latest answer only, once", () => {
    const html = foot({});
    expect(html).toContain('data-testid="turn-result"');
    expect(html.indexOf("2 files changed")).toBeLessThan(html.indexOf("opacity-0"));
    expect(html.match(/2 files changed/g)?.length).toBe(1);
    expect(html).toContain("Review");
    for (const other of [foot({}, { latest: false }), foot({}, { running: true }), foot({ files: [] })])
      expect(other).not.toContain("turn-result");
    expect(foot({}, { latest: false })).toContain("2 files changed");
  });

  it("says the check's result with a dot, not a coloured chip", () => {
    const html = foot({ check: { command: "npm test", ok: false, code: 1, ms: 900, tail: "" } });
    expect(html).toContain(">Check failed<");
    expect(html).toContain("bg-destructive");
    expect(html.match(/Check failed/g)?.length).toBe(1);
  });

  it("offers nothing on an undone turn but still lists it", () => {
    const html = foot({ reverted: true });
    expect(html).toContain("Changes undone");
    expect(html).not.toContain("Review");
    expect(html).not.toContain("Commit…");
  });

  it("writes into the message box and never sends", () => {
    // (once: a second click doesn't write it twice; not over a message being edited)
    expect(resultSrc).toContain("addToDraft(sessionId, text, [], undefined, true)");
    expect(resultSrc.match(/disabled=\{editing\}/g)).toHaveLength(2);
    expect(resultSrc).not.toMatch(/onSend|submit\(|api\.(send|git[A-Z]\w*Commit|commit)/);
    // Review = this turn on the "All diffs" page
    expect(appSrc).toContain('setScopeChoice(sid, { scope: "turn", rev: null });');
  });
});
