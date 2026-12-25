import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo, Provider } from "./api";

const listModels = vi.fn();
const lastModels = vi.fn();
vi.mock("./api", () => ({ api: { listModels: (...a: unknown[]) => listModels(...a), lastModels: (...a: unknown[]) => lastModels(...a) } }));

const { clearModelCache, defaultModelFor, effortOptionsFor, forgetModels, loadModels, effortModel, shownModel, typedModelId, unlistedModel, watchModels } = await import("./lib/models");
const { priceFor } = await import("./lib/pricing");
const { PROVIDERS, providerSpec } = await import("./providers");
// the backend's side, as text (Vite's ?raw)
const modelRs = (await import("../src-tauri/src/model.rs?raw")).default;
const { isStaleContext } = await import("./lib/context-window");

const m = (slug: string, efforts: string[]): ModelInfo => ({
  slug,
  display_name: slug,
  description: "",
  efforts,
});

describe("effortOptionsFor", () => {
  const codex = [m("big", ["low", "medium", "high", "xhigh", "max"]), m("mini", ["medium", "high"])];

  it("uses the model's own levels", () => {
    expect(effortOptionsFor("codex", codex, "mini")).toEqual(["medium", "high"]);
  });

  it("offers only levels every model takes when no model is picked", () => {
    // auto: valid whichever model the CLI runs
    expect(effortOptionsFor("codex", codex, null)).toEqual(["medium", "high"]);
  });

  it("offers the CLI's flag set for a set model the list doesn't hold", () => {
    // the backend sends any level for a model it doesn't know, so the picker
    // must show (and let the person change) what goes out: the flag set and
    // whatever a listed model takes, weakest first, each once
    expect(effortOptionsFor("codex", codex, "typed-id")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortOptionsFor("codex", [m("mini", ["medium", "high"])], "gpt-saved")).toEqual(["low", "medium", "high", "xhigh"]);
    // a level outside the usual scale stays, after the others
    expect(effortOptionsFor("grok", [m("grok-x", ["deep", "low"])], "grok-saved")).toEqual([
      "none", "minimal", "low", "medium", "high", "xhigh", "max", "deep",
    ]);
    // a listed model is untouched by all this
    expect(effortOptionsFor("codex", codex, "big")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // no effort flag: still nothing
    expect(effortOptionsFor("cursor", [m("cursor-x", [])], "cursor-saved")).toEqual([]);
  });

  it("keeps the flag sets in step with Provider::efforts (model.rs)", () => {
    // for an unknown model engine::applied_effort lets every level through;
    // these are the ones the picker offers then
    const body = /pub fn efforts\(&self\)[^{]*\{([\s\S]*?)\n    \}\n/.exec(modelRs)?.[1] ?? "";
    const arms = [...body.matchAll(/Provider::(\w+) => (?:\{\s*)?&\[([^\]]*)\]/g)];
    const rust = Object.fromEntries(arms.map((a) => [a[1].toLowerCase(), [...a[2].matchAll(/"([\w-]+)"/g)].map((x) => x[1])]));
    expect(Object.keys(rust).sort()).toEqual(["antigravity", "claude", "copilot", "grok"]);
    // pi's arm names its constant (pi.rs THINKING): the same seven levels
    expect(modelRs).toContain("Provider::Pi => &crate::pi::THINKING,");
    expect(providerSpec("pi").effortFallback).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    for (const [id, levels] of Object.entries(rust)) {
      expect(providerSpec(id as Provider).effortFallback, id).toEqual(levels);
    }
    // every CLI with an effort flag has a set to offer
    for (const p of PROVIDERS) if (p.effort) expect(p.effortFallback?.length, p.id).toBeGreaterThan(1);
  });

  it("falls back to the provider set when the CLI listed nothing", () => {
    expect(effortOptionsFor("codex", [], null)).toEqual(["low", "medium", "high", "xhigh"]);
    // opencode variants differ per model, but an unknown --variant is a
    // no-op there — without a list the effort must still be settable
    expect(effortOptionsFor("opencode", [], null)).toEqual(["minimal", "low", "medium", "high", "max"]);
    expect(effortOptionsFor("opencode", [], "anthropic/claude-x")).toEqual(["minimal", "low", "medium", "high", "max"]);
    // a listed model keeps its own variants
    expect(effortOptionsFor("opencode", [m("google/g", ["low", "high"])], "google/g")).toEqual(["low", "high"]);
  });

  it("knows nothing while loading and nothing for CLIs without an effort flag", () => {
    expect(effortOptionsFor("codex", null, "big")).toEqual([]);
    expect(effortOptionsFor("cursor", [m("gpt-6", ["low"])], "gpt-6")).toEqual([]);
  });

  it("gives a Pi model that thinks pi's levels, and one that doesn't none", () => {
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
    expect(effortOptionsFor("pi", [m("openai-codex/gpt-6", levels)], "openai-codex/gpt-6")).toEqual(levels);
    expect(effortOptionsFor("pi", [m("fake/plain", [])], "fake/plain")).toEqual([]);
  });
});

// what catalog.rs makes of claude 2.1.289's own list: its aliases, then the
// ids they run today; Haiku takes no effort; "default" only marks a row
const claude: ModelInfo[] = [
  { ...m("opus", ["low", "medium", "high", "xhigh", "max"]), display_name: "Opus", cli_default: true },
  { ...m("sonnet", ["low", "medium", "high", "xhigh", "max"]), display_name: "Sonnet" },
  { ...m("haiku", []), display_name: "Haiku" },
  { ...m("claude-opus-5-5", ["low", "medium", "high", "xhigh", "max"]), display_name: "Opus 5.5" },
  { ...m("claude-haiku-4-5-20251001", []), display_name: "Haiku 4.5" },
];

describe("a setup that picks a model nobody can name (Bedrock, a Codex profile)", () => {
  it("is named by its last turn, but offers only the levels that are sent", () => {
    const list = claude.map((x) => ({ ...x, cli_default: false }));
    const shown = shownModel(null, list, "claude-opus-5-5", { model: null });
    expect(shown).toBe("claude-opus-5-5");
    // (Haiku takes none, so no level is sent: engine::effort_for_model)
    expect(effortOptionsFor("claude", list, effortModel(null, shown, { model: null }))).toEqual([]);
    // a pick of the session's own, or a named setup, has its model's levels
    expect(effortModel("opus", "opus", { model: null })).toBe("opus");
    expect(effortModel(null, "fable", { model: "fable" })).toBe("fable");
    expect(effortModel(null, "opus", null)).toBe("opus");
  });
});

describe("a catalog the CLI printed itself", () => {
  it("gives Auto the levels of the model the CLI runs by default", () => {
    // without the mark Haiku (no levels) would leave Auto with none
    expect(effortOptionsFor("claude", claude, null)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(effortOptionsFor("claude", claude.map((x) => ({ ...x, cli_default: false })), null)).toEqual([]);
    expect(effortOptionsFor("claude", claude, "haiku")).toEqual([]);
    expect(effortOptionsFor("claude", claude, "claude-opus-5-5")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // an id the list doesn't hold (saved from an older list) is sent with whatever
    // effort is set, so `claude --effort`'s own levels are offered: with "only
    // what every model takes" Haiku left it with no control at all
    expect(effortOptionsFor("claude", claude, "claude-opus-4-8")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // the CLI listed nothing: the same set
    expect(effortOptionsFor("claude", [], null)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("always lets an id be typed, unless it is a listed one", () => {
    expect(typedModelId(claude, "  claude-opus-4-8 ")).toBe("claude-opus-4-8");
    expect(typedModelId(claude, "opus[1m]")).toBe("opus[1m]");
    expect(typedModelId(claude, "opus")).toBeNull();
    expect(typedModelId(claude, "op")).toBe("op");
    expect(typedModelId(claude, "")).toBeNull();
    expect(typedModelId(claude, "two words")).toBeNull();
    // never an id the CLI could read as an option of its own
    expect(typedModelId(claude, "--dangerously-skip-permissions")).toBeNull();
    expect(typedModelId([], "-y")).toBeNull();
    expect(typedModelId(claude, "gpt-5-high")).toBe("gpt-5-high");
    // the CLI listed nothing: typing is the only way
    expect(typedModelId([], "my-model")).toBe("my-model");
    // still loading: nothing is known yet
    expect(typedModelId(null, "my-model")).toBeNull();
  });

  it("keeps a model the list doesn't hold, and says so", () => {
    expect(unlistedModel(claude, "claude-opus-4-8")).toBe("claude-opus-4-8");
    expect(unlistedModel(claude, "opusplan")).toBe("opusplan");
    expect(unlistedModel(claude, "opus")).toBeNull();
    expect(unlistedModel(claude, "claude-opus-5-5")).toBeNull();
    expect(unlistedModel(claude, null)).toBeNull();
    // nothing can be missing from a list that isn't there
    expect(unlistedModel([], "anything")).toBeNull();
    expect(unlistedModel(null, "anything")).toBeNull();
  });

  it("prices and the context ring cope with aliases and the [1m] mark", () => {
    // an alias has no price of its own (the turn's price uses the id the CLI reports)
    for (const alias of ["opus", "sonnet[1m]", "opusplan", "default"]) expect(priceFor(alias)).toBeNull();
    expect(priceFor("claude-sonnet-4-5[1m]")).toEqual(priceFor("claude-sonnet-4-5"));
    // the picker saves the alias, the CLI reports the id it ran
    expect(isStaleContext("claude-opus-5-5", "opus")).toBe(false);
    expect(isStaleContext("claude-opus-5-5", "opus[1m]")).toBe(false);
    expect(isStaleContext("claude-opus-5", "claude-opus-5[1m]")).toBe(false);
    expect(isStaleContext("claude-sonnet-5-5", "opusplan")).toBe(false);
    expect(isStaleContext("claude-haiku-4-5-20251001", "claude-haiku-4-5")).toBe(false);
    expect(isStaleContext("claude-sonnet-5-5", "opus")).toBe(true);
    expect(isStaleContext("gpt-6-opus", "opus")).toBe(true);
  });
});

describe("loadModels", () => {
  afterEach(() => {
    clearModelCache();
    listModels.mockReset();
  });

  it("caches per provider AND account", async () => {
    listModels.mockImplementation(async (_p: string, id?: string) => [m(`from-${id}`, [])]);
    expect((await loadModels("cursor", "a"))[0].slug).toBe("from-a");
    expect((await loadModels("cursor", "b"))[0].slug).toBe("from-b");
    await loadModels("cursor", "a");
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it("reads an account's list again after it signed in, and only that one's", async () => {
    listModels.mockImplementation(async (_p: string, id?: string) => [m(`from-${id}`, [])]);
    for (const id of ["a", "b", undefined]) await loadModels("opencode", id);
    forgetModels("a");
    for (const id of ["a", "b", undefined]) await loadModels("opencode", id);
    // "a", and the list without an account (it may be a's); b's is kept
    expect(listModels.mock.calls.slice(3).map((c) => c[1])).toEqual(["a", undefined]);
  });

  it("retries an empty or failed listing", async () => {
    listModels.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce([m("ok", [])]);
    expect(await loadModels("codex", "p")).toEqual([]);
    await expect(loadModels("codex", "p")).rejects.toThrow("x");
    expect((await loadModels("codex", "p"))[0].slug).toBe("ok");
    expect(listModels).toHaveBeenCalledTimes(3);
  });
});

describe("watchModels", () => {
  afterEach(() => {
    clearModelCache();
    listModels.mockReset();
    lastModels.mockReset();
    vi.useRealTimers();
  });
  const tick = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  const slugs = (show: ReturnType<typeof vi.fn>) => show.mock.calls.map((c) => (c[0] as ModelInfo[]).map((x) => x.slug).join());

  it("shows the kept list until the CLI answered, and never after it", async () => {
    let answer: (l: ModelInfo[]) => void = () => {};
    listModels.mockImplementation(() => new Promise((r) => (answer = r)));
    lastModels.mockResolvedValue([m("kept", [])]);
    const show = vi.fn();
    watchModels("claude", "a", show);
    await tick();
    expect(slugs(show)).toEqual(["kept"]);
    answer([m("now", [])]);
    await tick();
    expect(slugs(show)).toEqual(["kept", "now"]);
    // a slow kept list comes too late
    let late: (l: ModelInfo[]) => void = () => {};
    listModels.mockResolvedValue([m("b-now", [])]);
    lastModels.mockImplementation(() => new Promise((r) => (late = r)));
    const other = vi.fn();
    watchModels("claude", "b", other);
    await tick();
    late([m("b-kept", [])]);
    await tick();
    expect(slugs(other)).toEqual(["b-now"]);
  });

  it("shows this run's list at once when it is read again, and keeps it if that fails", async () => {
    vi.useFakeTimers();
    lastModels.mockResolvedValue([]);
    listModels.mockResolvedValueOnce([m("one", [])]).mockRejectedValueOnce(new Error("offline"));
    watchModels("codex", "a", vi.fn());
    await tick();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const show = vi.fn();
    watchModels("codex", "a", show);
    expect(slugs(show)).toEqual(["one"]);
    await tick();
    expect(slugs(show)).toEqual(["one", "one"]);
    expect(listModels).toHaveBeenCalledTimes(2);
  });

  it("marks nothing in Cursor's kept list: its current model changes outside Renviel", async () => {
    lastModels.mockResolvedValue([{ ...m("a", []), cli_default: true }]);
    listModels.mockResolvedValue([{ ...m("b", []), cli_default: true }]);
    const show = vi.fn();
    watchModels("cursor", "z", show);
    await tick();
    for (const [list] of show.mock.calls as [ModelInfo[]][]) expect(list.filter((x) => x.cli_default).map((x) => x.slug)).toEqual(list[0].slug === "b" ? ["b"] : []);
    const again = vi.fn();
    watchModels("cursor", "z", again);
    expect((again.mock.calls[0][0] as ModelInfo[])[0].cli_default).toBe(false);
  });

  it("names nothing from before a new sign-in, and nothing after it is stopped", async () => {
    lastModels.mockResolvedValue([m("old", [])]);
    listModels.mockResolvedValue([m("new", [])]);
    forgetModels("a");
    const show = vi.fn();
    watchModels("pi", "a", show);
    await tick();
    expect(lastModels).not.toHaveBeenCalled();
    expect(slugs(show)).toEqual(["new"]);
    const gone = vi.fn();
    watchModels("pi", "c", gone)();
    await tick();
    expect(gone).not.toHaveBeenCalled();
  });
});

describe("the model a turn runs when the session picks none", () => {
  const models = { claude: "opus", codex: "  " };
  it("is an endpoint account's own model, never the provider's Settings default", () => {
    const ep = { preset: "zai", base_url: "https://api.z.ai/api/anthropic", model: "glm-5.3" };
    expect(defaultModelFor({ provider: "claude", endpoint: ep }, models)).toBe("glm-5.3");
    // an endpoint without a model: the CLI's (here the gateway's) own, not "opus"
    expect(defaultModelFor({ provider: "claude", endpoint: { ...ep, model: null } }, models)).toBeNull();
  });
  it("is the Settings default otherwise (blank = the CLI's own)", () => {
    expect(defaultModelFor({ provider: "claude", endpoint: null }, models)).toBe("opus");
    expect(defaultModelFor({ provider: "codex" }, models)).toBeNull();
    expect(defaultModelFor(undefined, models)).toBeNull();
  });
});
