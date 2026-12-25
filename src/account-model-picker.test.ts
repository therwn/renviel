import { describe, expect, it } from "vitest";
import type { ModelInfo, Profile } from "./api";
import { modelSections, RECENT_FROM, pickPlan, pickerGroups, pickerOrder, stepAccount } from "./lib/account-model-picker";
import { modelInUse, runModel, shownEffort, shownModel } from "./lib/models";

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

  it("shows every model once: starred, recent, then the rest", () => {
    const list = ["a", "b", "c", "d", "e", "f"].map((x) => ({ slug: x }));
    const slugs = (r: { slug: string }[]) => r.map((m) => m.slug);
    const got = modelSections(list, [list[2]], ["c", "gone", "b", "f"]);
    expect([slugs(got.recent), slugs(got.rest)]).toEqual([["b", "f"], ["a", "d", "e"]]);
    // a short list is seen whole: no Recent over it
    const one = modelSections(list.slice(0, 1), [], ["a"]);
    expect([slugs(one.recent), slugs(one.rest)]).toEqual([[], ["a"]]);
    expect(modelSections(list.slice(0, RECENT_FROM - 1), [], ["a"]).recent).toEqual([]);
  });

  it("walks the accounts with the arrow keys, wrapping", () => {
    const order = pickerOrder(pickerGroups(profiles, "cur"));
    expect(stepAccount(order, "x1", 1)?.id).toBe("c2");
    expect(stepAccount(order, "x1", -1)?.id).toBe("cur");
    expect(stepAccount(order, "cur", 1)?.id).toBe("x1");
    expect(stepAccount(order, "nobody", 1)?.id).toBe("x1");
    expect(stepAccount([], "x1", 1)).toBeNull();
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
