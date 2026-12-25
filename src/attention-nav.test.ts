import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatMsg, Session, TurnMeta } from "./api";
import {
  IDLE,
  classify,
  lastRequestAt,
  nextAttention,
  nextWorthy,
  parseSeenAt,
  parseUnseen,
  type Attention,
  type AttentionInput,
} from "./lib/attention";
import { RecapCard } from "./components/RecapCard";
import { recap, saidByLastCard, recapLine } from "./lib/recap";
import { setCurrentLanguage, tt } from "./i18n";
import { attentionLabel } from "./components/AttentionBadge";
import { t } from "./i18n";

const base: AttentionInput = {
  running: false,
  waiting: null,
  workflow: null,
  queued: 0,
  hold: null,
  unseen: null,
  resumeArmed: false,
};

describe("Mark as unread", () => {
  it("is a quiet unread state of its own, beaten by anything that is going on", () => {
    expect(classify({ ...base, unseen: "marked" })).toEqual({ state: "done-unread", reason: "marked" });
    expect(classify({ ...base, unseen: "marked", running: true }).state).toBe("running");
    expect(classify({ ...base, unseen: "marked", waiting: "approval" }).state).toBe("needs-you");
  });

  it("is kept between runs, and its badge says what it is", () => {
    expect(parseUnseen('{"a":"marked","b":"x"}')).toEqual({ a: "marked" });
    expect(attentionLabel((k) => t("en", k), { state: "done-unread", reason: "marked" })).toBe("Marked as unread");
  });
});

describe("the next session (⌥⌘A)", () => {
  const at = (id: string, updated_at: number) => ({ id, updated_at });
  const map = (o: Record<string, Attention>) => new Map(Object.entries(o));
  const needs: Attention = { state: "needs-you", reason: "approval" };
  const failed: Attention = { state: "error", reason: "error" };
  const marked: Attention = { state: "done-unread", reason: "marked" };
  const unread: Attention = { state: "done-unread", reason: "unread" };

  it("goes to sessions that need you, then failed ones, then ones marked unread; never a quiet finished one", () => {
    const sessions = [at("m", 1), at("u", 2), at("e", 3), at("n", 4), at("i", 5)];
    const byId = map({ m: marked, u: unread, e: failed, n: needs, i: IDLE });
    expect(nextAttention(sessions, byId, null)).toBe("n");
    expect(nextAttention(sessions, byId, "n")).toBe("e");
    expect(nextAttention(sessions, byId, "e")).toBe("m");
    expect(nextAttention(sessions, byId, "m")).toBe("n");
    expect(nextWorthy(unread)).toBe(false);
    expect(nextWorthy(marked)).toBe(true);
  });

  it("finds nothing when nothing wants a look", () => {
    expect(nextAttention([at("u", 1)], map({ u: unread }), null)).toBeNull();
  });
});

describe("when a session was last seen", () => {
  it("keeps only real times", () => {
    expect(parseSeenAt(null)).toEqual({});
    expect(parseSeenAt("nope")).toEqual({});
    expect(parseSeenAt("[1]")).toEqual({});
    expect(parseSeenAt('{"a":1700000000000,"b":"x","c":-1,"d":null}')).toEqual({ a: 1700000000000 });
  });
});

describe("while you were away", () => {
  const T0 = 1_800_000_000; // seconds, like the transcript's rows
  const meta = (o: Partial<TurnMeta> = {}): TurnMeta => ({ duration_ms: 1000, steps: 1, ...o });
  const msg = (o: Partial<ChatMsg>): ChatMsg => ({ role: "agent", kind: "text", text: "", ts: T0, ...o });
  const session = (messages: ChatMsg[]): Pick<Session, "messages" | "workdir"> => ({ messages, workdir: "/w" });
  const files = (...paths: string[]) => paths.map((path) => ({ path, status: "M", added: 1, removed: 0 }));

  it("counts what happened after the person left, not before", () => {
    const s = session([
      msg({ role: "user", text: "old", ts: T0 - 100 }),
      msg({ ts: T0 - 90, turn: meta({ files: files("a.ts") }) }),
      msg({ role: "user", text: "one", ts: T0 + 10 }),
      msg({ ts: T0 + 20, turn: meta({ files: files("a.ts", "b.ts") }) }),
      msg({ role: "user", text: "two", ts: T0 + 30 }),
      msg({
        ts: T0 + 40,
        turn: meta({ files: files("b.ts", "c.ts"), check: { command: "npm test", ok: false, code: 1, ms: 10, tail: "" } }),
      }),
    ]);
    const r = recap(s, T0 * 1000, 1)!;
    expect(r).toMatchObject({ turns: 2, files: 3, checksFailed: 1, limit: false, errors: 0, pending: 1, firstIdx: 2 });
    setCurrentLanguage("en");
    expect(recapLine(r, (k, v) => tt(k, v))).toBe("2 turns finished · 3 files changed · check failed · 1 approval waiting");
    setCurrentLanguage("tr");
    expect(recapLine(r, (k, v) => tt(k, v))).toBe("2 tur bitti · 3 dosya değişti · kontrol başarısız · 1 onay bekliyor");
    setCurrentLanguage("en");
  });

  it("says a usage limit and errors, leaves undone turns' files and second opinions out", () => {
    const s = session([
      msg({ role: "user", text: "go", ts: T0 + 1 }),
      msg({ ts: T0 + 2, turn: meta({ files: files("x.ts"), reverted: true }) }),
      msg({ role: "system", kind: "error", text: "boom", ts: T0 + 3 }),
      msg({ role: "agent", kind: "second", text: "review", ts: T0 + 4, turn: meta() }),
      msg({ role: "system", kind: "usagelimit", text: "limit", ts: T0 + 5 }),
    ]);
    const r = recap(s, T0 * 1000)!;
    expect(r).toMatchObject({ turns: 1, files: 0, errors: 1, limit: true, pending: 0 });
    expect(recapLine(r, (k, v) => tt(k, v))).toBe("1 turn finished · stopped at a usage limit · 1 error");
  });

  it("starts its line with a capital", () => {
    const r = recap(session([msg({ role: "system", kind: "usagelimit", text: "limit", ts: T0 + 5 })]), T0 * 1000)!;
    expect(renderToStaticMarkup(createElement(RecapCard, { recap: r, onDismiss: () => {} }))).toContain(">Stopped at a usage limit<");
  });

  it("isn't shown over the limit or error card that already says it", () => {
    const limit = msg({ role: "system", kind: "usagelimit", text: "limit", ts: T0 + 5, turn: meta() });
    const said = (rows: ChatMsg[], pending = 0) => saidByLastCard(recap(session(rows), T0 * 1000, pending)!, rows);
    expect(said([limit])).toBe(true);
    expect(said([msg({ role: "system", kind: "error", text: "boom", ts: T0 + 5, turn: meta() })])).toBe(true);
    // anything more than that card says keeps the line
    expect(said([msg({ ts: T0 + 2, turn: meta() }), limit])).toBe(false);
    expect(said([msg({ role: "system", kind: "usagelimit", text: "limit", ts: T0 + 5, turn: meta({ files: files("x.ts") }) })])).toBe(false);
    expect(said([limit], 1)).toBe(false);
    // the card isn't the last thing in the chat
    expect(said([limit, msg({ ts: T0 + 9, turn: meta() })])).toBe(false);
  });

  it("doesn't count a turn that was stopped as a finished one", () => {
    expect(recap(session([msg({ ts: T0 + 5, turn: meta({ stopped: true }) })]), T0 * 1000)).toBeNull();
  });

  it("is nothing when nothing happened", () => {
    expect(recap(session([msg({ ts: T0 - 5, turn: meta() })]), T0 * 1000)).toBeNull();
    expect(recap(session([]), T0 * 1000)).toBeNull();
    // a card still waiting is worth the line on its own
    expect(recap(session([]), T0 * 1000, 2)).toMatchObject({ pending: 2, firstIdx: null });
    // a waiting question isn't called an approval
    const say = (k: string, v?: Record<string, string | number>) => (v ? `${k}:${v.n}` : k);
    expect(recapLine(recap(session([]), T0 * 1000, 1, 1)!, say)).toBe("recap.questions.one");
    expect(recapLine(recap(session([]), T0 * 1000, 3, 1)!, say)).toBe("recap.pending.many:2 · recap.questions.one");
  });
});

describe("since when, for a session never on screen", () => {
  it("is just before its latest request", () => {
    expect(lastRequestAt([])).toBe(0);
    expect(
      lastRequestAt([
        { role: "user", ts: 10 },
        { role: "agent", ts: 11 },
        { role: "user", ts: 20 },
        { role: "agent", ts: 21 },
      ])
    ).toBe(19_999);
  });
});
