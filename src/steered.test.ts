import { describe, expect, it } from "vitest";
import type { ChatMsg, Session, TurnMeta } from "./api";
import { latestPoint, rewindPoints } from "./lib/rewind";
import { isRequestAt, isSteeredAt, STEERED_KIND, turnStart } from "./lib/requests";
import { latestTurnMeta, sessionTurns } from "./lib/session-history";
import { railPreview } from "./lib/message-rail";
import { turnSources } from "./lib/sources";
import chatSrc from "./components/Chat.tsx?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import modelRs from "../src-tauri/src/model.rs?raw";

// A message the person sent while a turn ran and that the turn took in (a
// steer) sits inside that turn: it is no rewind point, no History entry, and
// "the turn's rows" reach past it to the turn's own request.

const meta: TurnMeta = { duration_ms: 30_000, steps: 2 };
const next: TurnMeta = { duration_ms: 10_000, steps: 0 };
const row = (role: ChatMsg["role"], kind = "text", text = "x", over: Partial<ChatMsg> = {}): ChatMsg =>
  ({ role, kind, text, ts: 1, ...over }) as ChatMsg;
const search = (url: string, ts: number) =>
  row("tool", "web_search", "q", { ts, tool: { sources: [{ url, title: "t" }] } as ChatMsg["tool"] });

/** request, a search, a steer 10 s in, another search, the reply with the
 *  30-second turn's summary, then the next request */
const steered = (kind: string): ChatMsg[] => [
  row("user", "text", "edit a.txt", { ts: 100 }),
  search("https://a.example/", 105),
  row("user", kind, "also edit b.txt", { ts: 110 }),
  search("https://b.example/", 115),
  row("agent", "text", "Both edited.", { ts: 130, turn: meta }),
  row("user", "text", "now the docs", { ts: 200 }),
  row("agent", "text", "Done.", { ts: 210, turn: next }),
];

describe("steered rows", () => {
  for (const kind of [STEERED_KIND, "text"]) {
    const msgs = steered(kind);
    it(`are no rewind point (${kind})`, () => {
      expect(isSteeredAt(msgs, 2)).toBe(true);
      expect(isRequestAt(msgs, 2)).toBe(false);
      expect(rewindPoints(msgs).map((p) => p.index)).toEqual([0, 5]);
      expect(latestPoint(msgs.slice(0, 5))).toBe(0);
    });
    it(`stay inside their turn in History and the status groups (${kind})`, () => {
      const s = { messages: msgs } as Session;
      const turns = sessionTurns(s);
      expect(turns.map((t) => t.user)).toEqual([0, 5]);
      expect(turns[0]).toMatchObject({ meta: 4, outcome: "ok", request: "edit a.txt" });
      expect(latestTurnMeta(msgs.slice(0, 5))).toBe(meta);
    });
    it(`don't cut the turn's rows short (${kind})`, () => {
      expect(turnStart(msgs, 4)).toBe(1);
      expect(turnSources(msgs, 4).map((s) => s.url)).toEqual(["https://a.example/", "https://b.example/"]);
      expect(railPreview(msgs, 0).excerpt).toBe("Both edited.");
    });
  }

  it("a plain row before the turn's first step can't be told from a request", () => {
    const msgs = [row("user", "text", "x", { ts: 100 }), row("user", "text", "y", { ts: 101 }), row("tool", "command", "c", { ts: 105 }), row("agent", "text", "x", { ts: 130, turn: meta })];
    expect(isRequestAt(msgs, 1)).toBe(true);
  });

  it("a request after a transcript that ends on a step starts its own turn", () => {
    // an imported terminal session stopped mid-turn, then the first turn run here
    const msgs = [row("user", "text", "x", { ts: 1 }), row("tool", "command", "c", { ts: 2 }), row("user", "text", "go on", { ts: 1000 }), row("agent", "text", "ok", { ts: 1030, turn: meta })];
    expect(isRequestAt(msgs, 2)).toBe(true);
    expect(rewindPoints(msgs).map((p) => p.index)).toEqual([0, 2]);
  });

  it("are stored with their own kind and the request menu leaves them out", () => {
    expect(mainRs).toMatch(/StreamEvent::Steered \{ text \} => \{[\s\S]{0,400}ChatMsg::new\("user", model::STEERED_KIND/);
    expect(modelRs).toContain(`pub const STEERED_KIND: &str = "${STEERED_KIND}";`);
    expect(chatSrc).toContain("!steeredRows.has(it.idx) ? rewindMsg : undefined");
  });
});
