import { describe, expect, it } from "vitest";
import {
  LATEST_URLS,
  LEFT_OUT,
  LOOKED_AT,
  PRICE_LEFT_OUT,
  catalogModels,
  claudeKey,
  compareClaudeCliPrices,
  costSourceFindings,
  comparePrices,
  compareVersions,
  daysSince,
  diffEfforts,
  diffList,
  hasLiteral,
  latestFrom,
  parseClaudeList,
  parseCopilotConfigModels,
  parseFlagValues,
  parseGrokList,
  parseNpmPackages,
  parsePricing,
  parseProviderSpecs,
  parseRustEfforts,
  parseStaticModels,
  priceAgeFinding,
  rateOn,
  releaseFinding,
  versionOf,
  diffGrokEfforts,
  extractGrokBundleEfforts,
  parseGrokModelEfforts,
} from "../scripts/model-watch.mjs";
import { PRICES_CHECKED, priceFor } from "./lib/pricing";
import { PROVIDERS } from "./providers";
// the real sources, as text (Vite's ?raw): the parsers must keep reading them
import modelRs from "../src-tauri/src/model.rs?raw";
import engineRs from "../src-tauri/src/engine.rs?raw";
import catalogRs from "../src-tauri/src/catalog.rs?raw";
import installerRs from "../src-tauri/src/installer.rs?raw";
import pricingTs from "./lib/pricing.ts?raw";
import providersTs from "./providers.ts?raw";
import packageJson from "../package.json?raw";
import toolsPackageJson from "../tools/package.json?raw";
import gitignore from "../.gitignore?raw";

// scripts/model-watch.mjs (`npm run model-watch`): the pure parts. No network
// and no CLI is started here; the script's own run is done by hand.

const drift = (fs: { level: string; text: string }[]) => fs.filter((f) => f.level === "drift").map((f) => f.text);

describe("reading our own sources", () => {
  it("reads Provider::static_models and Provider::efforts out of model.rs", () => {
    const fixture = `
    pub fn efforts(&self) -> &'static [&'static str] {
        match self {
            // \`x --effort\`: a|b ("quoted" in a comment)
            Provider::Claude => &["low", "max"],
            Provider::Copilot => {
                &["none", "high"]
            }
            Provider::Amp => &crate::amp::MODES,
            _ => &[],
        }
    }

    pub fn static_models(&self) -> &'static [&'static str] {
        match self {
            Provider::Qwen => &[
                "qwen-a", // "not-this"
                "qwen-b",
            ],
            Provider::Kiro => &["auto"],
            _ => &[],
        }
    }
`;
    expect(parseStaticModels(fixture)).toEqual({ qwen: ["qwen-a", "qwen-b"], kiro: ["auto"] });
    expect(parseRustEfforts(fixture)).toEqual({ claude: ["low", "max"], copilot: ["none", "high"] });
    expect(parseStaticModels("fn other() {}")).toEqual({});
  });

  it("still reads the real model.rs, providers.ts and installer.rs", () => {
    const lists = parseStaticModels(modelRs);
    for (const id of ["claude", "copilot", "grok"]) expect(lists[id]?.length, id).toBeGreaterThan(1);
    expect(lists.copilot[0]).toBe("auto");
    expect(Object.keys(parseRustEfforts(modelRs)).sort()).toEqual(["antigravity", "claude", "copilot", "grok"]);
    const specs = parseProviderSpecs(providersTs);
    expect(Object.keys(specs).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
    for (const p of PROVIDERS) expect(specs[p.id], p.id).toEqual({ bin: p.bin, effortFallback: p.effortFallback ?? null });
    const pk = parseNpmPackages(installerRs, JSON.stringify({ dependencies: { "@anthropic-ai/claude-code": "^2" } }));
    expect(pk).toMatchObject({ codex: "@openai/codex", pi: "@earendil-works/pi-coding-agent", copilot: "@github/copilot", claude: "@anthropic-ai/claude-code" });
    // a name comes from the repository, never from here: no tools/package.json, no Claude package
    expect(parseNpmPackages(installerRs).claude).toBeUndefined();
    expect(parseNpmPackages(installerRs, "not json").codex).toBe("@openai/codex");
  });

  it("reads pricing.ts into the very rates priceFor gives", () => {
    const p = parsePricing(pricingTs);
    expect(p.checked).toBe(PRICES_CHECKED);
    const day = Date.parse("2026-10-10T12:00:00Z");
    for (const [id, rate] of Object.entries({ ...p.openai, ...p.xai })) expect(priceFor(id, day), id).toEqual(rate);
    for (const [id, entries] of Object.entries(p.gemini)) {
      expect(priceFor(id, day), id).toEqual(rateOn(entries, "2026-10-10"));
      expect(priceFor(id, Date.parse("2027-06-01T12:00:00Z")), id).toEqual(rateOn(entries, "2027-06-01"));
    }
    for (const [key, rate] of Object.entries(p.claude)) {
      const [family, version] = key.split(" ");
      const id = `claude-${family}-${version.replace(".", "-")}`;
      expect(claudeKey(id), id).toBe(key);
      expect(priceFor(id, day), id).toEqual(rate);
    }
    expect(Object.keys(p.openai).length).toBeGreaterThan(10);
    expect(Object.keys(p.claude).length).toBeGreaterThan(10);
    // a table that can't be read is empty, not a crash (the script reports it)
    expect(parsePricing("nothing here")).toEqual({ checked: null, openai: {}, claude: {}, xai: {}, gemini: {} });
  });

  it("is wired as an npm script and its report is git-ignored", () => {
    expect(JSON.parse(packageJson).scripts["model-watch"]).toBe("node scripts/model-watch.mjs");
    expect(gitignore.split("\n")).toContain("scripts/out/");
  });
});

describe("reading what the CLIs print", () => {
  it("takes claude's answer to list_models, with the prices of its descriptions", () => {
    const answer = JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "r1",
        response: {
          models: [
            { value: "default", resolvedModel: "claude-opus-5-5", displayName: "Default", description: "Use the default model · $4/$20 per Mtok", supportedEffortLevels: ["low", "max"] },
            { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001", displayName: "Haiku", description: "Haiku 4.5 · Fastest · $1/$5 per Mtok" },
            { value: "", displayName: "junk" },
          ],
        },
      },
    });
    const rows = parseClaudeList(`{"type":"system","subtype":"init"}\nnot json\n${answer}\n`, "r1");
    expect(rows).toEqual([
      { value: "default", resolved: "claude-opus-5-5", name: "Default", efforts: ["low", "max"], price: { in: 4, out: 20 } },
      { value: "haiku", resolved: "claude-haiku-4-5-20251001", name: "Haiku", efforts: [], price: { in: 1, out: 5 } },
    ]);
    // another request's answer, a refusal, nothing at all
    expect(parseClaudeList(answer, "r2")).toBeNull();
    expect(parseClaudeList(`{"type":"control_response","response":{"subtype":"error","request_id":"r1","error":"Unsupported"}}`, "r1")).toBeNull();
    expect(parseClaudeList("", "r1")).toBeNull();
  });

  it("takes grok's bulleted ids and copilot's `model` setting", () => {
    const grok = "You are not authenticated.\n\nDefault model: grok-4.6\n\n- not this\nAvailable models:\n  \x1b[32m*\x1b[0m grok-4.6 (default)\n  - grok-4.5\n  - grok-4.5\n";
    expect(parseGrokList(grok)).toEqual(["grok-4.6", "grok-4.5"]);
    expect(parseGrokList("error: unrecognized subcommand 'models'")).toEqual([]);
    const help = [
      "  `logLevel`: log level for CLI.",
      "",
      "  `model`: AI model to use for Copilot CLI; can be changed with /model command.",
      '    - "claude-sonnet-5"',
      '    - "gpt-5.5"',
      "",
      "  `contextTier`: context window tier.",
      '    - "not-a-model"',
    ].join("\n");
    expect(parseCopilotConfigModels(help)).toEqual(["claude-sonnet-5", "gpt-5.5"]);
    expect(parseCopilotConfigModels("no such setting")).toEqual([]);
    expect(parseFlagValues("      --reasoning-effort <level>\n          Set the level [possible values: none, low, max]\n", "--reasoning-effort")).toEqual(["none", "low", "max"]);
    expect(parseFlagValues("  --effort <level>   Effort level for the session\n                     (low, medium, max)\n", "--effort")).toEqual(["low", "medium", "max"]);
    expect(parseFlagValues("  --model <m>", "--effort")).toEqual([]);
  });

  it("finds an id only as a whole id", () => {
    expect(hasLiteral(`can be omitted for \`grok-build\` which`, "grok-build")).toBe(true);
    expect(hasLiteral("repo xai/grok-build-public and grok-build.", "grok-build")).toBe(true); // the sentence's full stop
    expect(hasLiteral("grok-build-0.1 grok-build-plan xgrok-build", "grok-build")).toBe(false);
    expect(hasLiteral("gpt-5.25", "gpt-5.2")).toBe(false);
    expect(hasLiteral("gpt-5.2.1", "gpt-5.2")).toBe(false);
    expect(hasLiteral("", "gpt-5.2")).toBe(false);
  });

  it("reads the newest version of a CLI npm doesn't carry", () => {
    expect(latestFrom("grok", "2.0.25\n")).toBe("2.0.25");
    expect(latestFrom("grok", "<html>2.0.25</html>")).toBeNull();
    const registry = JSON.stringify({ agents: [{ id: "other", version: "9.9.9" }, { id: "antigravity-acp", version: "1.6.2" }] });
    expect(latestFrom("antigravity", registry)).toBe("1.6.2");
    expect(latestFrom("antigravity", "{}")).toBeNull();
    expect(latestFrom("antigravity", "not json")).toBeNull();
  });

  it("lists a release past the one looked at, as a note", () => {
    const looked = { version: "1.5.2", on: "2026-12-28", hold: "stay" };
    expect(releaseFinding("x", "1.6.2", looked)).toMatchObject({ level: "note", text: "x 1.6.2 is out, 1.5.2 was looked at on 2026-12-28 (stay)" });
    expect(releaseFinding("x", "1.5.2", looked)).toBeNull();
    expect(releaseFinding("x", "1.4.9", looked)).toBeNull();
    expect(releaseFinding("x", null, looked)).toBeNull();
    expect(releaseFinding("new", "1.0.0")?.text).toContain("LOOKED_AT");
  });

  it("knows a looked-at version and a public source for every provider", () => {
    const npm = parseNpmPackages(installerRs, toolsPackageJson);
    for (const p of PROVIDERS) {
      expect(versionOf(LOOKED_AT[p.id]?.version), p.id).not.toBeNull();
      expect(npm[p.id] ?? LATEST_URLS[p.id], p.id).toBeTruthy();
    }
    expect(installerRs).toContain(`ANTIGRAVITY_VERSION: &str = "${LOOKED_AT.antigravity.version}"`);
  });

  it("reads versions", () => {
    expect(versionOf("GitHub Copilot CLI 1.0.86.\nRun 'copilot update'")).toEqual([1, 0, 86]);
    expect(versionOf("2026.09.26-dd393fe")).toEqual([2026, 9, 26]);
    expect(versionOf("no version")).toBeNull();
    expect(versionOf(null)).toBeNull();
    expect(compareVersions([0, 60, 0], [0, 63, 0])).toBe(-1);
    expect(compareVersions([2, 1, 289], [2, 1, 289])).toBe(0);
    expect(compareVersions([1, 10, 0], [1, 9, 9])).toBe(1);
  });
});

describe("models.dev", () => {
  const api = {
    google: {
      models: {
        "gemini-x": { tool_call: true, modalities: { output: ["text"] }, release_date: "2026-01-01", cost: { input: 1, output: 2, cache_read: 0.1 } },
        "gemini-old": { tool_call: true, status: "deprecated", cost: { input: 1, output: 2 } },
        "gemini-embedding": { tool_call: false, family: "gemini-embedding", cost: { input: 0.1, output: 0 } },
        "imagen": { tool_call: true, modalities: { output: ["image"] } },
        broken: null,
      },
    },
  };
  it("turns its shape into what the comparisons need", () => {
    const ms = catalogModels(api, "google");
    expect(ms.map((m) => m.id)).toEqual(["gemini-x", "gemini-old", "gemini-embedding", "imagen"]);
    expect(ms[0]).toEqual({ id: "gemini-x", chat: true, deprecated: false, released: "2026-01-01", cost: { in: 1, out: 2, cached: 0.1 } });
    expect(ms[1]).toMatchObject({ deprecated: true, cost: { in: 1, out: 2, cached: null } });
    expect(ms[2].chat).toBe(false);
    expect(ms[3]).toMatchObject({ chat: false, cost: null });
    // another shape, a missing provider: nothing, never a throw
    for (const bad of [null, undefined, "text", {}, { google: {} }, { google: { models: 3 } }]) expect(catalogModels(bad, "google")).toEqual([]);
    expect(catalogModels(api, "nobody")).toEqual([]);
  });
});

describe("comparing lists", () => {
  const first = { name: "the CLI", ids: ["a", "b", "new"] };
  const catalog = { name: "models.dev", ids: ["a", "c", "extra"] };

  it("flags an id nobody knows and an id the CLI names that we lack", () => {
    const f = diffList({ ours: ["a", "b", "c", "gone"], first, catalog });
    expect(drift(f)).toEqual([
      "`gone` is in our list, but unknown to the CLI, models.dev",
      "`new` is offered by the CLI and missing from our list",
    ]);
    expect(f.find((x) => x.text.startsWith("only models.dev has"))?.text).toBe("only models.dev has: `extra`");
  });

  it("says so when everything is known, and keeps what only a verbatim mention vouches for apart", () => {
    expect(diffList({ ours: ["a", "b"], first: { ...first, ids: ["a", "b"] }, catalog: null })).toEqual([
      { level: "note", text: "all 2 ids of ours are known to the CLI" },
    ]);
    const f = diffList({ ours: ["a", "alias"], first: { ...first, ids: ["a"] }, catalog, literal: (id) => id === "alias" });
    expect(drift(f)).toEqual([]);
    expect(f[0].text).toContain("verbatim mention in the CLI's package only");
    expect(f[0].text).toContain("`alias`");
    // without the mention it is drift, and the package is named among what was asked
    expect(drift(diffList({ ours: ["alias"], first: { ...first, ids: [] }, catalog: null, literal: () => false }))).toEqual([
      "`alias` is in our list, but unknown to the CLI, the CLI's package",
    ]);
  });

  it("degrades instead of guessing: no reference, a weak one, a word that is no model, ids left out on purpose", () => {
    // nothing could be read: a note per id, never drift
    const none = diffList({ ours: ["a"], first: null, catalog: null });
    expect(none).toEqual([{ level: "note", text: "`a`: not checked (no reference could be read)" }]);
    // a low-confidence extraction can't demand an id
    const weak = diffList({ ours: ["a"], first: { name: "the bundle", ids: ["a", "maybe"], confidence: "low" }, catalog: null });
    expect(drift(weak)).toEqual([]);
    expect(weak.some((x) => x.text.includes("`maybe`") && x.text.includes("low confidence"))).toBe(true);
    expect(drift(diffList({ ours: ["auto", "a"], first, catalog, skip: ["auto"] }))).toEqual([
      "`b` is offered by the CLI and missing from our list",
      "`new` is offered by the CLI and missing from our list",
    ]);
    const left = diffList({ ours: ["a", "b"], first, catalog: null, leftOut: { new: "internal" } });
    expect(drift(left)).toEqual([]);
    expect(left.some((x) => x.text.endsWith("left out on purpose: internal"))).toBe(true);
  });

  it("leaves out of the real lists only ids it gives a reason for", () => {
    const lists = parseStaticModels(modelRs);
    for (const [provider, ids] of Object.entries(LEFT_OUT)) {
      for (const [id, reason] of Object.entries(ids)) {
        expect(lists[provider], `${provider} ${id}`).not.toContain(id);
        expect(reason.length).toBeGreaterThan(10);
      }
    }
  });

  it("compares effort sets", () => {
    expect(diffEfforts("claude", ["low", "max"], ["low", "max"], "the CLI")[0]).toMatchObject({ level: "note" });
    expect(drift(diffEfforts("claude", ["low", "max"], ["low", "ultra"], "the CLI"))).toEqual([
      "claude effort levels differ from the CLI: the CLI also takes ultra; we offer max, which it doesn't name",
    ]);
    expect(diffEfforts("claude", ["low"], [], "no help text")[0]).toEqual({ level: "note", text: "claude effort levels: not checked (no help text)" });
  });
});

describe("comparing prices", () => {
  const r = (i: number, c: number, o: number) => ({ in: i, cached: c, out: o });
  const prices = {
    checked: "2026-09-29",
    openai: { "gpt-a": r(2, 0.2, 10), "gpt-pro": r(30, 30, 180), "gpt-ours-only": r(1, 0.1, 2) },
    claude: { "sonnet 5.5": r(2, 0.2, 10), "haiku 4.5": r(1, 0.1, 5) },
    xai: { "grok-a": r(2, 0.5, 6) },
    gemini: { "gemini-a": [{ rate: r(0.75, 0.075, 3.75) }, { from: "2027-01-01", rate: r(1.5, 0.15, 7.5) }] },
  };
  const model = (id: string, i: number, o: number, c: number | null, extra: object = {}) => ({
    id,
    chat: true,
    deprecated: false,
    released: "2026-09-01",
    cost: { in: i, out: o, cached: c },
    ...extra,
  });

  it("names every differing rate, by the dated price in force", () => {
    const catalogs = {
      openai: [model("gpt-a", 2, 12, 0.2), model("gpt-pro", 30, 180, null), model("gpt-new", 3, 9, 0.3), model("gpt-old", 1, 1, 0.1, { deprecated: true }), model("tts", 1, 1, 0.1, { chat: false })],
      anthropic: [model("claude-sonnet-5-5", 2, 10, 0.1), model("claude-haiku-4-5-20251001", 1, 5, 0.1), model("claude-haiku-4-5", 1, 5, 0.1)],
      xai: [model("grok-a", 2, 6, 0.5)],
      google: [model("gemini-a", 0.75, 3.75, 0.075)],
    };
    const f = comparePrices(prices, catalogs, "2026-10-10");
    expect(drift(f)).toEqual([
      "openai `gpt-a`: output 10 here, 12 there",
      'anthropic `claude-sonnet-5-5` (claude "sonnet 5.5"): cached 0.2 here, 0.1 there',
    ]);
    // a model with no cached price there isn't compared on it (ours bills it as input)
    expect(f.some((x) => x.text.includes("gpt-pro"))).toBe(false);
    const notes = f.filter((x) => x.level === "note").map((x) => x.text);
    expect(notes).toContain("openai: priced there, no price here (newest first): `gpt-new` (in 3 / cached 0.3 / out 9, released 2026-09-01)");
    expect(notes).toContain("openai: priced here, not on models.dev: `gpt-ours-only`");
    // a dated price the catalog shows before its day is no drift
    const early = comparePrices(prices, { google: [model("gemini-a", 1.5, 7.5, 0.15)] }, "2026-12-28");
    expect(drift(early)).toEqual([]);
    expect(early.some((x) => x.text.includes("starts here on 2027-01-01"))).toBe(true);
    // next year the launch price is over: the same catalog now differs
    expect(drift(comparePrices(prices, catalogs, "2027-01-02")).some((t) => t.startsWith("google `gemini-a`: input 1.5 here, 0.75 there"))).toBe(true);
  });

  it("says which vendor wasn't checked instead of reporting it clean", () => {
    const f = comparePrices(prices, { openai: null, xai: [], google: undefined, anthropic: null }, "2026-10-10");
    expect(drift(f)).toEqual([]);
    expect(f.filter((x) => x.text.includes("not checked")).map((x) => x.vendor)).toEqual(["openai", "google", "anthropic"]);
  });

  it("checks the CLI's own price line", () => {
    const rows = [
      { value: "default", resolved: "claude-sonnet-5-5", name: "", efforts: [], price: { in: 2, out: 10 } },
      { value: "sonnet", resolved: "claude-sonnet-5-5", name: "", efforts: [], price: { in: 2, out: 10 } },
      { value: "haiku", resolved: "claude-haiku-4-5-20251001", name: "", efforts: [], price: { in: 2, out: 5 } },
      { value: "fable", resolved: "claude-fable-9", name: "", efforts: [], price: { in: 10, out: 50 } },
      { value: "x", resolved: null, name: "", efforts: [], price: null },
    ];
    const f = compareClaudeCliPrices(rows, prices);
    expect(f.length).toBe(3);
    expect(f[0].level).toBe("note");
    expect(drift(f)).toEqual([
      "`claude-haiku-4-5-20251001`: Claude Code says $2/$5 per Mtok, pricing.ts has 1/5",
      "Claude Code lists `claude-fable-9` at $10/$50 and pricing.ts has no price for it",
    ]);
    expect(compareClaudeCliPrices(null, prices)).toEqual([]);
  });

  it("names a price left out on purpose as a note, not drift", () => {
    const rows = [{ value: "haiku", resolved: "claude-haiku-5-5", name: "", efforts: [], price: { in: 0.1, out: 0.5 } }];
    const f = compareClaudeCliPrices(rows, prices);
    expect(drift(f)).toEqual([]);
    expect(f[0].text).toContain("left out on purpose");
    expect(PRICE_LEFT_OUT["claude-haiku-5-5"].length).toBeGreaterThan(10);
    // models.dev's row for it says the same, not "no price here"
    const g = comparePrices(prices, { anthropic: [model("claude-haiku-5-5", 0.1, 0.5, 0.01)] }, "2026-10-10");
    expect(drift(g)).toEqual([]);
    const notes = g.filter((x) => x.vendor === "anthropic").map((x) => x.text);
    expect(notes.some((t) => t.startsWith("anthropic `claude-haiku-5-5` (in 0.1 / cached 0.01 / out 0.5 there) has no price here, left out on purpose"))).toBe(true);
    expect(notes.some((t) => t.includes("priced there, no price here"))).toBe(false);
  });

  it("says whose costs come from the CLI itself, and notices when the parser stops reading them", () => {
    const f = costSourceFindings(engineRs);
    expect(f.map((x) => x.level)).toEqual(["note", "note"]);
    expect(f.map((x) => x.text.split(":")[0])).toEqual(["claude", "opencode"]);
    expect(costSourceFindings(engineRs.replace('"total_cost_usd"', '"x"')).map((x) => x.level)).toEqual(["drift", "note"]);
    expect(costSourceFindings("fn other() {}\n")).toMatchObject([{ level: "drift" }]);
  });

  it("warns when the prices were last checked more than 30 days ago", () => {
    expect(daysSince("2026-09-29", "2026-10-10")).toBe(11);
    expect(priceAgeFinding("2026-09-29", "2026-10-29").level).toBe("note");
    expect(priceAgeFinding("2026-09-29", "2026-10-30")).toMatchObject({ level: "drift" });
    expect(priceAgeFinding("2026-09-29", "2026-10-30").text).toContain("31 days old");
    expect(priceAgeFinding(null, "2026-10-30").level).toBe("drift");
  });
});

describe("grok's per-model effort levels", () => {
  // the shape of grok 1.0.41's own catalog (undocumented, trimmed)
  const bundle =
    'xx\0{\n  "default": "grok-4.6",\n  "models": [\n    {\n      "id": "grok-4.6",\n      "supports_reasoning_effort": true,\n      "reasoning_efforts": [\n        {"value": "xhigh"}, {"value": "high", "default": true}, {"value": "medium"}, {"value": "low"}\n      ]\n    },\n    {\n      "id": "grok-4.5",\n      "reasoning_efforts": [{"value": "high"}, {"value": "medium"}, {"value": "low"}]\n    }\n  ]\n}\0yy';

  it("reads the binary's catalog and our table, and they agree", () => {
    const cli = extractGrokBundleEfforts(bundle);
    expect(cli).toEqual({ "grok-4.6": ["xhigh", "high", "medium", "low"], "grok-4.5": ["high", "medium", "low"] });
    const ours = parseGrokModelEfforts(catalogRs);
    expect(ours["grok-4.6"]).toEqual(["low", "medium", "high", "xhigh"]);
    // 4.7 is from the vendor's page: newer than this catalog, a note, no drift
    expect(diffGrokEfforts(ours, cli).map((f) => f.level)).toEqual(["note"]);
  });

  it("drifts when a model gains a level or is new", () => {
    const got = diffGrokEfforts({ "grok-4.6": ["low", "high"] }, { "grok-4.6": ["low", "high", "max"], "grok-5": ["low"] });
    expect(got.map((f) => f.level)).toEqual(["drift", "drift"]);
  });
});

