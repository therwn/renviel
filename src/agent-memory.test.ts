import { describe, expect, it } from "vitest";
import { beforeEach, vi } from "vitest";
import { COMPACT_DEFAULT, QUIET_STEPS_MS, compactAt, emptyRecord, facts, isQuiet, learn, loadMemory, mayOffer, setNever, setSuggestionsOn, MEMORY_KEY, type AgentRecord } from "./lib/agent-memory";
import settingsSrc from "./components/AgentSettings.tsx?raw";
import { shouldOfferCompact } from "./lib/compact";
import chatSrc from "./components/Chat.tsx?raw";
import sugSrc from "./components/Suggestion.tsx?raw";
import checkSrc from "./components/CheckUi.tsx?raw";

// Owner, 2026-11-30: Renviel learns from the person's answers — healthy
// (bounded, forgettable, on this computer) and doing something real; since
// 2026-12-02 per KIND of suggestion, only what changes something.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });
const at = (h: number) => new Date(2026, 10, 30, h, 0, 0).getTime();
const run = (evs: ["accepted" | "dismissed", number?][], start = at(10)): AgentRecord =>
  evs.reduce((r, [e, pct], i) => learn(r, e, start + i * 60_000, pct), emptyRecord());

describe("agent memory", () => {
  it("backs off after three 'not now's in a row, longer each time, and one yes resets it", () => {
    let r = run([["dismissed"], ["dismissed"]]);
    expect(isQuiet(r, at(10) + 3 * 60_000)).toBe(false);
    r = learn(r, "dismissed", at(11));
    expect(r.quietUntil).toBe(at(11) + QUIET_STEPS_MS[0]);
    for (let i = 0; i < 3; i++) r = learn(r, "dismissed", at(14) + i);
    expect(r.quietUntil).toBe(at(14) + 2 + QUIET_STEPS_MS[1]);
    r = learn(r, "accepted", at(15));
    expect(isQuiet(r, at(15) + 1)).toBe(false);
    expect(r.spells).toBe(0);
  });

  it("learns the context fill the person compacts at, inside 60–92 %, and asks above where they said no", () => {
    expect(compactAt(emptyRecord())).toBe(COMPACT_DEFAULT);
    expect(compactAt(run([["accepted", 70], ["accepted", 74], ["accepted", 72]]))).toBe(69);
    expect(compactAt(run([["accepted", 40], ["accepted", 42]]))).toBe(60);
    expect(compactAt(run([["dismissed", 86], ["dismissed", 88]]))).toBe(91);
    // the line moves with the offer itself
    expect(shouldOfferCompact({ cliSession: "x", used: 70, window: 100, offer: true, text: "hi", at: 0.69 })).toBe(true);
    expect(shouldOfferCompact({ cliSession: "x", used: 70, window: 100, offer: true, text: "hi" })).toBe(false);
  });

  it("keeps only what it needs: the last 12 fills, no hours, no text", () => {
    const r = run(Array.from({ length: 20 }, (_, i) => ["accepted", 60 + i] as ["accepted", number]));
    expect(r.acceptedAt).toHaveLength(12);
    expect(Object.keys(r).sort()).toEqual(["accepted", "acceptedAt", "declinedAt", "dismissed", "last", "never", "quietUntil", "shown", "spells", "streak"]);
  });

  it("says what it learned in facts: quiet, turned off, the compact line", () => {
    const r = run([["accepted", 70], ["accepted", 74], ["dismissed"], ["accepted"], ["accepted"]], at(21));
    expect(facts(r, at(22), "context").map((f) => f.kind)).toEqual(["compact"]);
    expect(facts({ ...r, never: true }, at(22), "checks").map((f) => f.kind)).toEqual(["never"]);
    expect(facts(emptyRecord(), 0, "context")).toEqual([]);
  });

  beforeEach(() => store.clear());

  it("remembers per kind, moves the old characters' records to their kind, and drops their hours", () => {
    store.set(MEMORY_KEY, JSON.stringify({ Mira: { ...emptyRecord(), accepted: 4, hours: Array(24).fill(1) }, Nova: { ...emptyRecord(), shown: 9 } }));
    const m = loadMemory();
    expect(m.context?.accepted).toBe(4);
    expect("hours" in (m.context ?? {})).toBe(false);
    // a character with no kind any more is dropped
    expect(Object.keys(m)).toEqual(["context"]);
  });

  it("'don't suggest this again' and the one switch hold an optional kind back; guards still show", () => {
    expect(mayOffer("checks")).toBe(true);
    setNever("checks", true);
    expect(mayOffer("checks")).toBe(false);
    setNever("checks", false);
    expect(mayOffer("checks")).toBe(true);
    setSuggestionsOn(false);
    expect(mayOffer("reminders")).toBe(false);
    expect(mayOffer("usage")).toBe(true);
    setSuggestionsOn(true);
    expect(mayOffer("reminders")).toBe(true);
  });

  it("is wired where suggestions show: cards record shown and the pressed answer, offers wait their turn", () => {
    expect(sugSrc).toContain('useEffect(() => remember(topic, "shown"), [topic]);');
    expect(sugSrc).toContain('closest<HTMLElement>("[data-outcome]")');
    // a message from another session, a proposed task, the usage limit
    expect((chatSrc.match(/data-outcome="(accepted|dismissed)"/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(chatSrc).toContain('offer: props.autoCompact === false ? false : compactWanted(ctx?.used, ctx?.window),');
    expect(chatSrc).toContain("used / window >= 0.95");
    expect(chatSrc).toContain('mayOffer("context")');
    expect(chatSrc).toContain('mayOffer("reminders")');
    expect(checkSrc).toContain('mayOffer("checks")');
  });

  it("is shown and forgotten per kind on the settings page, with one switch for all", () => {
    expect(settingsSrc).toContain("forget(topic)");
    expect(settingsSrc).toContain("setNever(topic, !v)");
    expect(settingsSrc).toContain("setSuggestionsOn");
  });
});
