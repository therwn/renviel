import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type ModelInfo, type Profile } from "./api";
import { sidePlace } from "./components/AccountModelPicker";
import { accountTitle, GROUP_MAX, isFixedVersion, moreModels, pickPlan, pickerGroups, pickerOrder, quickModels, RECENT_FROM } from "./lib/account-model-picker";
import { modelInUse, runModel, shownEffort, shownModel, watchModelLists } from "./lib/models";

const m = (slug: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({
  slug,
  display_name: slug,
  description: "",
  efforts: [],
  default_effort: null,
  ...extra,
});
const p = (id: string, provider: Profile["provider"], hint: string | null = `${id}@x.dev`): Profile =>
  ({ id, provider, label: provider, home_dir: `/tmp/${id}`, account_hint: hint, created_at: 0 }) as Profile;

describe("the model's name on the composer's button", () => {
  const info = (display_name: string, description: string) => ({ display_name, description });
  it("carries the version Claude Code gives its aliases", () => {
    expect(modelInUse(info("Opus", "Opus 5.6 · For complex work and everyday tasks"), "opus")).toBe("Opus 5.6");
    expect(modelInUse(info("Opus 5.6", "claude-opus-5-6"), "claude-opus-5-6")).toBe("Opus 5.6");
    // words after the name are no version
    expect(modelInUse(info("Sonnet", "Sonnet for simpler tasks"), "sonnet")).toBe("Sonnet");
    expect(modelInUse(info("GPT-6.3-Astra", "Our most capable and intuitive model."), "gpt-6.3-astra")).toBe("GPT-6.3-Astra");
  });
  it("reads an id the list doesn't hold as people say it", () => {
    expect(modelInUse(undefined, "claude-opus-5-6")).toBe("Opus 5.6");
    expect(modelInUse(undefined, "my/model")).toBe("my/model");
  });
  it("reads a row that only repeats its id the same way, and an older CLI's long names", () => {
    expect(modelInUse(info("claude-opus-4-8", ""), "claude-opus-4-8")).toBe("Opus 4.8");
    expect(modelInUse(info("claude-opus-5.5", ""), "claude-opus-5.5")).toBe("Opus 5.5");
    expect(modelInUse(info("grok-4.7", ""), "grok-4.7")).toBe("Grok 4.7");
    expect(modelInUse(info("Opus (1M context)", "Opus 5 with 1M context · Most capable"), "opus[1m]")).toBe("Opus 5 (1M context)");
    expect(modelInUse(info("Sonnet 5 (1M context)", "Sonnet 5 with 1M context"), "x")).toBe("Sonnet 5 (1M context)");
  });
});

describe("the model the pickers show (no Auto)", () => {
  const claude = [m("fable"), m("opus", { cli_default: true }), m("sonnet")];
  it("is the session's or Settings' pick, else the CLI's marked default, else what last ran", () => {
    expect(shownModel("sonnet", claude)).toBe("sonnet");
    expect(shownModel(null, claude)).toBe("opus");
    // the mark wins over the last turn's model (it is what the next one sends)
    expect(shownModel(null, claude, "sonnet")).toBe("opus");
    // a model the session's own folder settings name runs before the mark
    // (main::session_configured_model), and the turn sends no flag for it
    expect(shownModel(null, claude, "sonnet", { model: "fable" })).toBe("fable");
    expect(runModel(null, claude, { model: "fable" })).toBe("fable");
    // a setup that picks a model Renviel can't name: none is named
    expect(shownModel(null, claude, undefined, { model: null })).toBeNull();
    // … until a turn said which model it was
    expect(shownModel(null, claude, "claude-opus-5-6", { model: null })).toBe("claude-opus-5-6");
    // no list read yet: the last turn's model
    expect(shownModel(null, null, "claude-opus-5-6")).toBe("claude-opus-5-6");
    // a pick of the person's still wins
    expect(shownModel("sonnet", claude, undefined, { model: "fable" })).toBe("sonnet");
    // nothing configured (null) or not read yet (undefined): the mark
    expect(shownModel(null, claude, undefined, null)).toBe("opus");
    // a list that marks nothing (OpenCode, Copilot): never its first row, which
    // nothing would send; the model the CLI reported it ran, else nothing
    // ("Chosen by the CLI")
    expect(shownModel(null, [m("a"), m("b")])).toBeNull();
    expect(shownModel(null, [m("a"), m("b")], "b")).toBe("b");
    expect(shownModel(null, [m("a"), m("b")], "")).toBeNull();
    // a pick the list doesn't hold stays (sent as it is)
    expect(shownModel("typed-id", claude)).toBe("typed-id");
    // loading, or a CLI that listed nothing (the typed-id box)
    expect(shownModel(null, null)).toBeNull();
    expect(shownModel(null, [])).toBeNull();
    // a list that couldn't be read: still what the last turn ran
    expect(shownModel(null, [], "gpt-6.3-astra")).toBe("gpt-6.3-astra");
  });

  it("runs what the turn sends: an unmarked first row is shown but not sent", () => {
    // engine::model_for_profile sends only a row the CLI marked
    expect(runModel(null, claude)).toBe("opus");
    expect(runModel(null, [m("a"), m("b")])).toBeNull();
    expect(runModel("b", [m("a"), m("b")])).toBe("b");
  });

  it("names the effort: the session's, Settings', else the model's own default", () => {
    const lv = ["low", "medium", "high", "xhigh"];
    expect(shownEffort(lv, "high", "medium", "low")).toBe("high");
    expect(shownEffort(lv, null, "medium", "low")).toBe("medium");
    expect(shownEffort(lv, null, null, "low")).toBe("low");
    // a level the model doesn't take is skipped, like engine::pick_effort
    expect(shownEffort(lv, "max", "max", "low")).toBe("low");
    // no default of the model's own: the middle
    expect(shownEffort(lv, null, null, null)).toBe("medium");
    expect(shownEffort([], "high", null, null)).toBeNull();
  });
});

describe("the account and model picker", () => {
  const profiles = [
    p("c2", "claude"),
    p("x1", "codex"),
    p("gone", "opencode", null),
    p("c1", "claude"),
    p("cur", "grok", null),
  ];
  it("lists signed-in accounts (and the session's own) grouped by provider in app order", () => {
    const groups = pickerGroups(profiles, "cur");
    expect(groups.map((g) => g.provider)).toEqual(["codex", "claude", "grok"]);
    expect(groups[1].accounts.map((a) => a.id)).toEqual(["c2", "c1"]);
    // a signed-out account other than the session's is left out
    expect(pickerOrder(groups).map((a) => a.id)).toEqual(["x1", "c2", "c1", "cur"]);
  });

  it("sets the model on the own account, and switches first on another", () => {
    const list = [m("gpt-a", { cli_default: true }), m("gpt-b")];
    expect(pickPlan({ id: "x1" }, "x1", "gpt-b", null, list)).toEqual({ switchTo: null, model: "gpt-b" });
    // another account: switch, then the picked model
    expect(pickPlan({ id: "x1" }, "c1", "gpt-b", null, list)).toEqual({ switchTo: "x1", model: "gpt-b" });
    // the one that account runs anyway: its default, set as "none of its own"
    expect(pickPlan({ id: "x1" }, "c1", "gpt-a", null, list)).toEqual({ switchTo: "x1", model: null });
    expect(pickPlan({ id: "x1" }, "c1", "gpt-b", "gpt-b", list)).toEqual({ switchTo: "x1", model: null });
    // an unmarked first row isn't what the CLI runs by itself: it is set
    expect(pickPlan({ id: "x1" }, "c1", "a", null, [m("a"), m("b")])).toEqual({ switchTo: "x1", model: "a" });
  });

  it("never leaves the old model behind after a switch to the target's default", () => {
    // the case: the session runs GPT-6 Astra on Codex Work and the
    // person picks GPT-6.1 Sol, Codex Side's marked default. A same-provider
    // switch keeps the session's model (main.rs switch_provider), so the plan
    // must still set one: null = follow Side's default, which is Sol
    const side = [m("gpt-6.1-sol", { cli_default: true }), m("gpt-6-astra")];
    const plan = pickPlan({ id: "side" }, "work", "gpt-6.1-sol", null, side);
    expect(plan).toEqual({ switchTo: "side", model: null });
    // what the session then runs: no model of its own, the marked default
    expect(runModel(plan.model, side)).toBe("gpt-6.1-sol");
    // picking another row of Side sets it, whatever the session had
    expect(pickPlan({ id: "side" }, "work", "gpt-6-astra", null, side)).toEqual({ switchTo: "side", model: "gpt-6-astra" });
  });
});

const slugs = (r: { slug: string }[]) => r.map((x) => x.slug);

describe("the short menu's models", () => {
  const list = ["a", "b", "c", "d", "e", "f", "g"].map((x) => m(x));
  const short = list.slice(0, RECENT_FROM - 1);
  it("are at most four, in the CLI's order, with the one in use among them", () => {
    expect(slugs(quickModels(list, [], "a", []))).toEqual(["a", "b", "c", "d"]);
    expect(slugs(quickModels(list, [], "g", []))).toEqual(["a", "b", "c", "g"]);
    // a row stays where it was after a pick
    expect(slugs(quickModels(list, [], "c", []))).toEqual(["a", "b", "c", "d"]);
    // nothing in use, a model the list doesn't hold, a list of one
    expect(slugs(quickModels(list, [], null, []))).toEqual(["a", "b", "c", "d"]);
    expect(slugs(quickModels(list, [], "typed-id", []))).toEqual(["a", "b", "c", "d"]);
    expect(slugs(quickModels(list.slice(0, 1), [], "a", ["a"]))).toEqual(["a"]);
    expect(quickModels([], [], null, [])).toEqual([]);
  });

  it("puts the starred ones first and never drops the one in use for them", () => {
    expect(slugs(quickModels(list, [list[5], list[1]], "a", []))).toEqual(["f", "b", "a", "c"]);
    const five = [list[1], list[2], list[3], list[4], list[5]];
    expect(slugs(quickModels(list, five, "a", []))).toEqual(["b", "c", "d", "a"]);
    expect(slugs(quickModels(list, five, "c", []))).toEqual(["b", "c", "d", "e"]);
  });

  it("fills a long list with the last used, a short one with its first rows", () => {
    expect(slugs(quickModels(list, [], "a", ["g", "gone", "e"]))).toEqual(["a", "b", "e", "g"]);
    expect(slugs(quickModels(short, [], "a", ["e"]))).toEqual(["a", "b", "c", "d"]);
  });

  it("tells Claude's moving name from the version it stands on today", () => {
    const claude = [m("opus", { display_name: "Opus", description: "Opus 5.6 · For complex work" }), m("claude-opus-5-6", { display_name: "Opus 5.6" }), m("claude-opus-5-5", { display_name: "Opus 5.5" })];
    expect(claude.map((x) => isFixedVersion(x, claude))).toEqual([false, true, false]);
    expect(isFixedVersion(m("gpt-6"), [m("gpt-6"), m("gpt-6-mini")])).toBe(false);
  });
});

describe("More models", () => {
  const me = p("me", "codex");
  const side = p("side", "claude");
  const long = ["a", "b", "c", "d", "e", "f", "g", "h"].map((x) => m(x));
  const none = new Set<string>();
  const base = { currentId: "me", quick: ["a", "b"], query: "", expanded: none };

  it("starts with the session's own account, without what the menu already shows", () => {
    const r = moreModels([{ account: side, list: [m("a"), m("x")], starred: [] }, { account: me, list: long.slice(0, 4), starred: [] }], base);
    expect(r.groups.map((g) => g.account.id)).toEqual(["me", "side"]);
    expect(slugs(r.groups[0].rows)).toEqual(["c", "d"]);
    // another account's row of the same id is another choice
    expect(slugs(r.groups[1].rows)).toEqual(["a", "x"]);
    expect(r.typed).toEqual([]);
  });

  it("cuts a long list until the rest is asked for, never one account alone", () => {
    const two = [{ account: me, list: long, starred: [] }, { account: side, list: long, starred: [long[7]] }];
    const r = moreModels(two, base);
    expect(r.groups[0].rows.map((x) => x.kind)).toEqual([...Array(GROUP_MAX).fill("model"), "rest"]);
    expect(r.groups[0].rows.at(-1)!.count).toBe(2);
    // the starred one is in sight
    expect(r.groups[1].rows[0].slug).toBe("h");
    expect(moreModels(two, { ...base, expanded: new Set(["me"]) }).groups[0].rows).toHaveLength(6);
    // one row too many is shown: "Show 1 more" would take its place
    expect(moreModels([{ account: me, list: long.slice(0, 7), starred: [] }, two[1]], base).groups[0].rows.map((x) => x.kind)).toEqual(Array(5).fill("model"));
    expect(moreModels([two[0]], base).groups[0].rows).toHaveLength(6);
  });

  it("searches every account, the menu's own models too, by the name a person sees", () => {
    const opus = m("opus", { display_name: "Opus", description: "Opus 5.6 · For complex work" });
    const accounts = [{ account: me, list: long, starred: [] }, { account: side, list: [opus, m("sonnet")], starred: [] }];
    const found = moreModels(accounts, { ...base, query: " opus 5.6 " });
    expect(found.groups.map((g) => [g.account.id, slugs(g.rows)])).toEqual([["side", ["opus"]]]);
    // the typed id is offered on the session's account only when something was found…
    expect(found.typed.map((r) => r.account.id)).toEqual([]);
    expect(moreModels(accounts, { ...base, query: "opus" }).typed.map((r) => [r.account.id, r.slug])).toEqual([["me", "opus"]]);
    // …and on each when nothing was
    expect(moreModels(accounts, { ...base, query: "my-own/model" }).typed.map((r) => r.account.id)).toEqual(["me", "side"]);
    expect(slugs(moreModels(accounts, { ...base, query: "a" }).groups[0].rows)).toEqual(["a"]);
  });

  it("finds an account's models by the name in its heading, alone or with the model's", () => {
    const grok = { ...p("g", "grok"), label: "Side job" };
    const chat = { ...p("o", "opencode"), label: "ChatGPT" };
    const accounts = [
      { account: me, list: [m("gpt-6"), m("gpt-6-luna")], starred: [] },
      { account: grok, list: [m("grok-4.7"), m("grok-4.6")], starred: [] },
      { account: chat, list: [m("openai/gpt-6-luna"), m("glm-5")], starred: [] },
    ];
    expect(accounts.map((a) => accountTitle(a.account))[1]).toBe("Grok Build · Side job");
    const hits = (query: string) => moreModels(accounts, { ...base, query }).groups.map((g) => [g.account.id, slugs(g.rows)]);
    expect(hits("grok build")).toEqual([["g", ["grok-4.7", "grok-4.6"]]]);
    expect(hits("side job 4.7")).toEqual([["g", ["grok-4.7"]]]);
    expect(hits("opencode luna")).toEqual([["o", ["openai/gpt-6-luna"]]]);
    // the start of a word only: "gpt" isn't everything a "ChatGPT" account has
    expect(hits("gpt")).toEqual([["me", ["gpt-6", "gpt-6-luna"]], ["o", ["openai/gpt-6-luna"]]]);
    expect(hits("nothing here")).toEqual([]);
  });

  it("offers a typed id on an account that lists nothing, whatever others list", () => {
    const r = moreModels([{ account: me, list: [m("gpt-6"), m("gpt-6-mini")], starred: [] }, { account: side, list: [], starred: [] }], { ...base, query: "gpt-6" });
    expect(r.typed.map((x) => [x.account.id, x.slug])).toEqual([["side", "gpt-6"]]);
    // a plain word that was found is a search, not an id for every such account
    const word = moreModels([{ account: me, list: [m("gpt-6")], starred: [] }, { account: side, list: [], starred: [] }], { ...base, query: "gpt" });
    expect(word.typed.map((x) => x.account.id)).toEqual(["me"]);
  });

  it("says so when a search finds more than it shows", () => {
    const many = Array.from({ length: 80 }, (_, i) => m(`v/${i}`));
    const one = [{ account: me, list: many, starred: [] }];
    const r = moreModels(one, { ...base, query: "v/" }).groups[0].rows;
    expect(r).toHaveLength(51);
    expect([r[50].kind, r[50].count]).toEqual(["rest", 30]);
    expect(moreModels(one, { ...base, query: "v/", expanded: new Set(["me"]) }).groups[0].rows).toHaveLength(80);
  });

  it("keeps an account that is still being read in a search", () => {
    const r = moreModels([{ account: me, list: long, starred: [] }, { account: side, list: null, starred: [] }], { ...base, query: "gemini" });
    expect(r.groups.map((g) => g.account.id)).toEqual(["side"]);
    expect(r.typed.map((x) => x.account.id)).toEqual(["me"]);
  });

  it("keeps an account whose list isn't there yet, and one that lists nothing", () => {
    const r = moreModels([{ account: me, list: null, starred: [] }, { account: side, list: [], starred: [] }], base);
    expect(r.groups.map((g) => [g.list, g.rows.length])).toEqual([[null, 0], [[], 0]]);
  });

  it("opens beside the menu: left, else right, else in its place", () => {
    expect(sidePlace(866, 1280, 16)).toBe("left");
    // the menu is pushed in from the window's edge, so there is room on its right only
    expect(sidePlace(100, 1280, 16)).toBe("right");
    expect(sidePlace(375, 520, 16)).toBe("over");
    // bigger text needs more room
    expect(sidePlace(540, 600, 16)).toBe("left");
    expect(sidePlace(540, 600, 18.4)).toBe("over");
  });
});

describe("the other accounts' lists", () => {
  afterEach(() => vi.restoreAllMocks());
  it("shows the kept ones at once and asks the CLIs one at a time, until it closes", async () => {
    const accounts = [p("w1", "codex"), p("w2", "claude"), p("w3", "grok")];
    vi.spyOn(api, "lastModels").mockImplementation(async (id: string) => (id === "w1" ? [m("kept")] : []));
    let now = 0;
    let most = 0;
    const waiting: (() => void)[] = [];
    const asked: string[] = [];
    vi.spyOn(api, "listModels").mockImplementation(async (_p: unknown, id: unknown) => {
      asked.push(id as string);
      most = Math.max(most, ++now);
      await new Promise<void>((go) => waiting.push(go));
      now--;
      return [m(`live-${id as string}`)];
    });
    const got: [string, string][] = [];
    const stop = watchModelLists(accounts, (id, list) => got.push([id, list[0]?.slug]));
    const tick = () => new Promise((r) => setTimeout(r, 0));
    await tick();
    expect(got).toEqual([["w1", "kept"]]);
    // the ones with nothing to show go first
    expect(asked).toEqual(["w2"]);
    waiting.shift()!();
    await tick();
    expect(asked).toEqual(["w2", "w3"]);
    stop();
    waiting.shift()!();
    await tick();
    expect(asked).toEqual(["w2", "w3"]);
    expect(most).toBe(1);
    expect(got).toEqual([["w1", "kept"], ["w2", "live-w2"]]);
  });
});
