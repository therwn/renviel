#!/usr/bin/env node
// A drift report: are the hand-kept model lists and price tables still true?
//
//   npm run model-watch            (= node scripts/model-watch.mjs)
//   node scripts/model-watch.mjs --no-fail     always exit 0
//   node scripts/model-watch.mjs --offline     skip everything on the network
//
// Read-only. It never edits a source file, never uses an account, a key or a
// token, and never runs a turn: it reads this repository's sources, asks the
// CLIs found on this machine for their version / help / model list with a
// CLEAN environment and throwaway homes, and reads public pages (each CLI's
// latest version, and models.dev). The report goes to stdout and to
// scripts/out/model-watch.md (git-ignored). Exit code 1 when drift was found.
//
// The pure parts (parsing model.rs / pricing.ts, diffing lists, comparing
// rates) are exported and tested by src/model-watch.test.ts.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");

export const TIMEOUT_MS = 20_000;
export const PRICE_MAX_AGE_DAYS = 30;
export const MODELS_DEV = "https://models.dev/api.json";

/**
 * The newest version of each CLI whose changes were read through and tried
 * with Renviel, and when. Raise a line once that was done for a newer one; a
 * release past it is listed as "to look at". `hold` = why we stay on it.
 */
export const LOOKED_AT = {
  codex: { version: "0.180.0", on: "2026-12-28" },
  claude: { version: "2.1.358", on: "2026-12-28" },
  opencode: { version: "1.19.6", on: "2026-12-28" },
  copilot: { version: "1.0.129", on: "2026-12-28" },
  grok: { version: "2.0.31", on: "2026-12-30" },
  pi: { version: "1.12.0", on: "2026-12-28" },
  antigravity: { version: "1.5.2", on: "2026-12-28", hold: "the version Renviel installs (installer.rs); a move needs a signed-in try first" },
};

/** Public "latest" answers of the CLIs npm doesn't carry. */
export const LATEST_URLS = {
  grok: "https://x.ai/cli/unified/latest",
  antigravity: "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
};

/** Ids a CLI names that our lists leave out on purpose (reported as notes). */
export const LEFT_OUT = {
  copilot: {
    "kimi-k3": "retired by GitHub on 2026-12-18; the CLI's help still names it",
    "mai-code-1.1-flash": "retired by GitHub on 2026-12-18; the CLI's help still names it",
  },
};

/** Models a CLI prices that pricing.ts leaves out on purpose (notes, not drift). */
export const PRICE_LEFT_OUT = {
  "claude-haiku-5-5":
    "priced by prompt length (5x past 100,000 tokens, which an agent's requests cross all the time), so one rate would be a guess; Claude Code reports the turn's own cost anyway",
};

// ───────────────────────── parsing our own sources ─────────────────────────

/** The body of `pub fn <name>(&self) …{ match self { … } }` in model.rs. */
function rustFnBody(modelRs, name) {
  const at = modelRs.indexOf(`pub fn ${name}(&self)`);
  if (at < 0) return "";
  const end = modelRs.indexOf("\n    }\n", at);
  return modelRs.slice(at, end < 0 ? undefined : end);
}

/** `Provider::X => &[ "a", "b" ]` arms (also `=> { &[…] }`), comments dropped. */
function rustListArms(body) {
  const code = body.replace(/\/\/[^\n]*/g, "");
  const out = {};
  for (const m of code.matchAll(/Provider::(\w+)\s*=>\s*(?:\{\s*)?&\[([^\]]*)\]/g)) {
    out[m[1].toLowerCase()] = [...m[2].matchAll(/"([^"]*)"/g)].map((x) => x[1]);
  }
  return out;
}

/** `Provider::static_models` of model.rs: provider id → the hand-kept ids. */
export function parseStaticModels(modelRs) {
  return rustListArms(rustFnBody(modelRs, "static_models"));
}

/** `Provider::efforts` of model.rs: provider id → the effort flag's levels. */
export function parseRustEfforts(modelRs) {
  return rustListArms(rustFnBody(modelRs, "efforts"));
}

/** providers.ts: provider id → { bin, effortFallback? }. */
export function parseProviderSpecs(providersTs) {
  const out = {};
  const blocks = providersTs.split(/\n {2}\{\n/).slice(1);
  for (const b of blocks) {
    const id = /^\s*id: "([\w-]+)",/m.exec(b)?.[1];
    const bin = /^\s*bin: "([\w.-]+)",/m.exec(b)?.[1];
    if (!id || !bin) continue;
    const fb = /^\s*effortFallback: \[([^\]]*)\],/m.exec(b)?.[1];
    out[id] = { bin, effortFallback: fb === undefined ? null : [...fb.matchAll(/"([^"]*)"/g)].map((x) => x[1]) };
  }
  return out;
}

/** npm package per provider: installer.rs `npm_package`, then the dev CLIs
 *  of tools/package.json matched by the provider's vendor scope / name. */
export function parseNpmPackages(installerRs, toolsPackageJson = "") {
  const out = {};
  const at = installerRs.indexOf("fn npm_package(");
  const body = at < 0 ? "" : installerRs.slice(at, installerRs.indexOf("\n}\n", at));
  for (const m of body.replace(/\/\/[^\n]*/g, "").matchAll(/Provider::(\w+)\s*=>\s*Some\("([^"]+)"\)/g)) {
    out[m[1].toLowerCase()] = m[2];
  }
  let deps = {};
  try {
    deps = JSON.parse(toolsPackageJson).dependencies ?? {};
  } catch {
    // no tools/package.json: installer.rs is all there is
  }
  // the one dev CLI the installer gets elsewhere (the vendor's script)
  if (!out.claude && deps["@anthropic-ai/claude-code"]) out.claude = "@anthropic-ai/claude-code";
  return out;
}

/** pricing.ts as data: `{ checked, openai, claude, xai, gemini }`. Rates are
 *  `{ in, cached, out }`; a Gemini id holds `[{ from?, rate }]`. */
export function parsePricing(pricingTs) {
  const checked = /export const PRICES_CHECKED = "(\d{4}-\d{2}-\d{2})"/.exec(pricingTs)?.[1] ?? null;
  const table = (name) => {
    const m = new RegExp(`const ${name}: Record<[^=]*= \\{([\\s\\S]*?)\\n\\};`).exec(pricingTs);
    return m ? m[1].replace(/\/\/[^\n]*/g, "") : "";
  };
  const rate = (a) => {
    const [i, c, o] = a.split(",").map((x) => Number(x.trim()));
    return { in: i, cached: c, out: o };
  };
  const flat = (name) => {
    const out = {};
    for (const m of table(name).matchAll(/(?:"([^"]+)"|([\w.-]+)):\s*r\(([^)]*)\)/g)) out[m[1] ?? m[2]] = rate(m[3]);
    return out;
  };
  const gemini = {};
  for (const m of table("GEMINI").matchAll(/"([^"]+)":\s*\[([^\]]*)\]/g)) {
    gemini[m[1]] = [...m[2].matchAll(/\{([^}]*)\}/g)].map((e) => {
      const from = /from:\s*"([^"]+)"/.exec(e[1])?.[1];
      const r = /rate:\s*r\(([^)]*)\)/.exec(e[1]);
      return { ...(from ? { from } : {}), rate: rate(r ? r[1] : "NaN,NaN,NaN") };
    });
  }
  return { checked, openai: flat("OPENAI"), claude: flat("CLAUDE"), xai: flat("XAI"), gemini };
}

/** pricing.ts's own reading of a Claude id: "claude-opus-4-5-20251101" → "opus 4.5". */
export function claudeKey(id) {
  const m = String(id).toLowerCase();
  const a = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?![\d])/.exec(m);
  if (a) return `${a[1]} ${a[2]}${a[3] ? `.${a[3]}` : ""}`;
  const b = /claude-(\d+)(?:[.-](\d))?-(opus|sonnet|haiku|fable|mythos)(?![a-z])/.exec(m);
  if (b) return `${b[3]} ${b[1]}${b[2] ? `.${b[2]}` : ""}`;
  return null;
}

// ───────────────────────── parsing what the CLIs print ─────────────────────────

/** The `models` of claude's answer to a `list_models` control request, from
 *  its stream-json stdout. Rows: `{ value, resolved, name, efforts, price }`
 *  (`price` = the "$4/$20 per Mtok" of its description). null = no answer. */
export function parseClaudeList(stdout, requestId) {
  for (const line of String(stdout).split("\n")) {
    let v;
    try {
      v = JSON.parse(line);
    } catch {
      continue;
    }
    const r = v?.response;
    if (v?.type !== "control_response" || r?.request_id !== requestId) continue;
    const models = r?.response?.models;
    if (!Array.isArray(models)) return null;
    return models
      .filter((m) => m && typeof m.value === "string" && m.value.trim())
      .map((m) => {
        const p = /\$([\d.]+)\s*\/\s*\$([\d.]+)\s*per\s*Mtok/i.exec(m.description ?? "");
        return {
          value: m.value.trim(),
          resolved: typeof m.resolvedModel === "string" ? m.resolvedModel : null,
          name: m.displayName ?? m.value,
          efforts: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e) => typeof e === "string") : [],
          price: p ? { in: Number(p[1]), out: Number(p[2]) } : null,
        };
      });
  }
  return null;
}

const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

/** The bulleted ids after "Available models:" of `grok models`. */
export function parseGrokList(out) {
  const ids = [];
  let listing = false;
  for (const raw of stripAnsi(out).split("\n")) {
    const l = raw.trim();
    if (/^available models/i.test(l)) {
      listing = true;
      continue;
    }
    const m = /^[*\-•]\s+(\S+)/.exec(l);
    if (listing && m && /^[\w./:-]+$/.test(m[1]) && !ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

/** The ids under "`model`:" of `copilot help config`. */
/** catalog.rs `GROK_MODEL_EFFORTS`: model id → its levels. */
export function parseGrokModelEfforts(catalogRs) {
  const block = /GROK_MODEL_EFFORTS[^=]*=\s*&\[([\s\S]*?)\n\];/.exec(catalogRs)?.[1] ?? "";
  const out = {};
  for (const m of block.matchAll(/\("([^"]+)",\s*&\[([^\]]*)\]/g)) out[m[1]] = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  return out;
}

/** The installed grok's own model catalog (undocumented, may change): id → its
 *  `reasoning_efforts` values (empty when it says it takes none). */
export function extractGrokBundleEfforts(text) {
  const out = {};
  for (const m of text.matchAll(/\{\n  "default": "[^"]+",/g)) {
    let depth = 0;
    let end = -1;
    for (let i = m.index; i < text.length && i < m.index + 200_000; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    if (end < 0) continue;
    try {
      for (const model of JSON.parse(text.slice(m.index, end)).models ?? []) {
        if (typeof model.id !== "string") continue;
        out[model.id] = model.supports_reasoning_effort === false ? [] : (model.reasoning_efforts ?? []).map((r) => r.value).filter(Boolean);
      }
    } catch {
      // not the catalog
    }
  }
  return out;
}

/** Our per-model Grok levels against the CLI's own catalog. */
export function diffGrokEfforts(ours, cli) {
  const out = [];
  const sorted = (l) => [...l].sort().join(",");
  for (const [id, levels] of Object.entries(cli)) {
    if (!ours[id]) out.push({ level: "drift", text: `grok's catalog has \`${id}\` (levels ${levels.join(", ") || "none"}), our GROK_MODEL_EFFORTS doesn't: the picker offers it low, medium and high` });
    else if (sorted(ours[id]) !== sorted(levels)) out.push({ level: "drift", text: `\`${id}\`: ours ${ours[id].join(", ")}, grok's catalog ${levels.join(", ") || "none"}` });
  }
  for (const id of Object.keys(ours)) if (!cli[id]) out.push({ level: "note", text: `\`${id}\` is in GROK_MODEL_EFFORTS, not in this grok's catalog` });
  return out;
}

export function parseCopilotConfigModels(help) {
  const ids = [];
  let inside = false;
  for (const raw of stripAnsi(help).split("\n")) {
    if (/^\s*`model`:/.test(raw)) {
      inside = true;
      continue;
    }
    if (!inside) continue;
    const m = /^\s*-\s+"([^"]+)"\s*$/.exec(raw);
    if (m) ids.push(m[1]);
    else if (raw.trim()) break; // the next setting
  }
  return ids;
}

/** "[possible values: a, b]" (or "(a, b)") after a flag in a `--help` text. */
export function parseFlagValues(help, flag) {
  const text = stripAnsi(help);
  const at = text.indexOf(flag);
  if (at < 0) return [];
  const m = /(?:\[possible values:\s*([^\]]+)\]|\(([a-z]+(?:,\s*[a-z]+)+)\))/.exec(text.slice(at, at + 400));
  return m ? (m[1] ?? m[2]).split(",").map((x) => x.trim()).filter(Boolean) : [];
}

/** Is `id` in `haystack` as a whole id (not the start of a longer one)? */
export function hasLiteral(haystack, id) {
  const edge = /[A-Za-z0-9_-]/;
  for (let at = haystack.indexOf(id); at >= 0; at = haystack.indexOf(id, at + 1)) {
    const before = at > 0 ? haystack[at - 1] : "";
    const after = haystack[at + id.length] ?? "";
    const longer = edge.test(after) || (after === "." && /[a-z0-9]/i.test(haystack[at + id.length + 1] ?? ""));
    if (!edge.test(before) && before !== "." && !longer) return true;
  }
  return false;
}

// ───────────────────────── models.dev ─────────────────────────

/** models.dev's models of one provider that a coding CLI could run: text
 *  out, tool calls, not deprecated. `[]` when the provider isn't there. */
export function catalogModels(api, provider) {
  const models = api?.[provider]?.models;
  if (!models || typeof models !== "object") return [];
  return Object.entries(models)
    .filter(([, m]) => m && typeof m === "object")
    .map(([id, m]) => ({
      id,
      chat: m.tool_call === true && (m.modalities?.output ?? ["text"]).includes("text") && !/embedding|image|tts|audio/.test(m.family ?? ""),
      deprecated: m.status === "deprecated",
      released: typeof m.release_date === "string" ? m.release_date : null,
      cost: m.cost && typeof m.cost.input === "number" && typeof m.cost.output === "number"
        ? { in: m.cost.input, out: m.cost.output, cached: typeof m.cost.cache_read === "number" ? m.cost.cache_read : null }
        : null,
    }));
}

// ───────────────────────── comparing ─────────────────────────

/** "1.0.86" / "2026.09.26-abc" → [1, 0, 86]; null without three numbers. */
export function versionOf(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(stripAnsi(text ?? ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** The version in a `LATEST_URLS` answer: x.ai's is the bare number, the ACP
 *  registry's a list of agents. null = not in it. */
export function latestFrom(id, body) {
  if (id !== "antigravity") return /^\s*v?(\d+\.\d+\.\d+)\s*$/.exec(body)?.[1] ?? null;
  try {
    const v = JSON.parse(body).agents?.find((a) => a.id === "antigravity-acp")?.version;
    return versionOf(v) ? v : null;
  } catch {
    return null;
  }
}

/** A published version against the one looked at last: null = nothing newer. */
export function releaseFinding(id, latest, looked = LOOKED_AT[id]) {
  const lv = versionOf(latest);
  if (!lv) return null;
  if (!looked) return { level: "note", release: true, text: `${id} ${latest}: no version of it is marked as looked at (LOOKED_AT)` };
  if (compareVersions(lv, versionOf(looked.version)) <= 0) return null;
  return { level: "note", release: true, text: `${id} ${latest} is out, ${looked.version} was looked at on ${looked.on}${looked.hold ? ` (${looked.hold})` : ""}` };
}

/**
 * One hand-kept list against its references.
 * `first` = what the vendor's own CLI says (`{ name, ids, confidence }`, ids
 * null = not checked), `catalog` = models.dev (`{ name, ids }`, same),
 * `literal(id)` = the id appears verbatim in the CLI's package (optional),
 * `leftOut` = ids of the CLI we leave out on purpose (`{ id: reason }`).
 * Findings: `{ level: "drift" | "note", text }`.
 * - an id of ours no reference knows → drift
 * - an id the CLI itself names that we lack → drift (a low-confidence
 *   extraction: note)
 * - ids of ours only a verbatim mention vouches for → one note
 * - ids only models.dev has → one note
 */
export function diffList({ ours, first, catalog, literal, skip = [], leftOut = {} }) {
  const findings = [];
  const firstIds = first?.ids ?? null;
  const catIds = catalog?.ids ?? null;
  const strong = first?.confidence !== "low";
  const tick = (ids) => ids.map((id) => `\`${id}\``).join(", ");
  const weak = [];
  for (const id of ours) {
    if (skip.includes(id)) continue;
    if (firstIds?.includes(id) || catIds?.includes(id)) continue;
    if (literal?.(id)) {
      weak.push(id);
      continue;
    }
    const asked = [firstIds && first.name, catIds && catalog.name, literal && "the CLI's package"].filter(Boolean);
    if (!asked.length) findings.push({ level: "note", text: `\`${id}\`: not checked (no reference could be read)` });
    else findings.push({ level: "drift", text: `\`${id}\` is in our list, but unknown to ${asked.join(", ")}` });
  }
  const settled = !findings.length && !weak.length;
  if (weak.length) {
    findings.push({ level: "note", text: `in our list on the word of a verbatim mention in the CLI's package only (no list names them): ${tick(weak)}` });
  }
  if (firstIds) {
    for (const id of firstIds) {
      if (ours.includes(id)) continue;
      if (leftOut[id]) findings.push({ level: "note", text: `\`${id}\` is named by ${first.name} and left out on purpose: ${leftOut[id]}` });
      else {
        findings.push({
          level: strong ? "drift" : "note",
          text: `\`${id}\` is offered by ${first.name}${strong ? "" : " (low confidence)"} and missing from our list`,
        });
      }
    }
  }
  if (catIds) {
    const extra = catIds.filter((id) => !ours.includes(id) && !firstIds?.includes(id));
    if (extra.length) {
      findings.push({ level: "note", text: `only ${catalog.name} has: ${tick(extra.slice(0, 20))}${extra.length > 20 ? ` … (+${extra.length - 20})` : ""}` });
    }
  }
  if (settled && ours.length) findings.unshift({ level: "note", text: `all ${ours.length} ids of ours are known to ${[firstIds && first.name, catIds && catalog.name].filter(Boolean).join(" or ") || "the CLI's package"}` });
  return findings;
}

const same = (a, b) => Math.abs(a - b) < 1e-9;
const usd = (r) => `in ${r.in} / cached ${r.cached ?? "-"} / out ${r.out}`;

/** The Gemini rate in force on `day` ("YYYY-MM-DD"). */
export function rateOn(entries, day) {
  return [...entries].reverse().find((p) => !p.from || p.from <= day)?.rate ?? null;
}

/**
 * pricing.ts against models.dev's cost fields. `catalogs` = `{ anthropic,
 * openai, google, xai }` as `catalogModels` gives them (a missing one = that
 * vendor wasn't checked). A model without `cache_read` there isn't compared
 * on the cached rate (pricing.ts bills such a model's cache reads as input).
 */
export function comparePrices(prices, catalogs, today) {
  const findings = [];
  const vendors = [
    ["openai", "openai", (id) => (prices.openai[id] ? [id, prices.openai[id]] : null), () => Object.keys(prices.openai)],
    ["xai", "xai", (id) => (prices.xai[id] ? [id, prices.xai[id]] : null), () => Object.keys(prices.xai)],
    ["google", "gemini", (id) => (prices.gemini[id] ? [id, rateOn(prices.gemini[id], today)] : null), () => Object.keys(prices.gemini)],
    ["anthropic", "claude", (id) => { const k = claudeKey(id); return k && prices.claude[k] ? [k, prices.claude[k]] : null; }, () => Object.keys(prices.claude)],
  ];
  for (const [cat, table, lookup, keys] of vendors) {
    const models = catalogs[cat];
    if (!models) {
      findings.push({ level: "note", vendor: cat, text: `${cat}: not checked (models.dev has no such provider, or it couldn't be read)` });
      continue;
    }
    const matched = new Set();
    const unpriced = [];
    for (const m of models) {
      if (!m.cost) continue;
      const hit = lookup(m.id);
      if (!hit) {
        if (PRICE_LEFT_OUT[m.id]) findings.push({ level: "note", vendor: cat, text: `${cat} \`${m.id}\` (${usd(m.cost)} there) has no price here, left out on purpose: ${PRICE_LEFT_OUT[m.id]}` });
        else if (m.chat && !m.deprecated && m.cost.in > 0) unpriced.push(m);
        continue;
      }
      const [key, ours] = hit;
      matched.add(key);
      const diffs = [];
      if (!same(ours.in, m.cost.in)) diffs.push(`input ${ours.in} here, ${m.cost.in} there`);
      if (!same(ours.out, m.cost.out)) diffs.push(`output ${ours.out} here, ${m.cost.out} there`);
      if (m.cost.cached !== null && !same(ours.cached, m.cost.cached)) diffs.push(`cached ${ours.cached} here, ${m.cost.cached} there`);
      const next = cat === "google" && (prices.gemini[key] ?? []).find((p) => p.from > today && same(p.rate.in, m.cost.in) && same(p.rate.out, m.cost.out));
      if (diffs.length && next) findings.push({ level: "note", vendor: cat, text: `${cat} \`${m.id}\`: models.dev already has the price that starts here on ${next.from}` });
      else if (diffs.length) findings.push({ level: "drift", vendor: cat, text: `${cat} \`${m.id}\`${key === m.id ? "" : ` (${table} "${key}")`}: ${diffs.join("; ")}` });
    }
    if (unpriced.length) {
      unpriced.sort((a, b) => (b.released ?? "").localeCompare(a.released ?? ""));
      const shown = unpriced.map((m) => `\`${m.id}\` (${usd(m.cost)}${m.released ? `, released ${m.released}` : ""})`).join("; ");
      findings.push({ level: "note", vendor: cat, text: `${cat}: priced there, no price here (newest first): ${shown}` });
    }
    const unknown = keys().filter((k) => !matched.has(k));
    if (unknown.length) {
      findings.push({ level: "note", vendor: cat, text: `${cat}: priced here, not on models.dev: ${unknown.map((k) => `\`${k}\``).join(", ")}` });
    }
  }
  return findings;
}

/** Whose turn costs come from the CLI itself (`engine.rs reported_cost`), so
 * pricing.ts's rows for their models are only the fallback for turns that
 * carry no reported cost. `mark` is the field name the parser must still read. */
export const COST_FROM_CLI = [
  { provider: "claude", what: "Claude Code's `result.total_cost_usd` (the session's running total; a turn is what it grew by)", mark: '"total_cost_usd"' },
  { provider: "opencode", what: "OpenCode's `step_finish.part.cost`, summed over the turn's steps (a zero is dropped)", mark: 'get("cost")' },
];

/** One finding per provider of COST_FROM_CLI: the Rust parser still reads the field. */
export function costSourceFindings(engineRs) {
  const m = /fn reported_cost\([\s\S]*?\n}\n/.exec(engineRs);
  if (!m) return [{ level: "drift", text: "engine.rs has no `reported_cost` any more: no turn cost comes from a CLI, and pricing.ts is the only source" }];
  return COST_FROM_CLI.map((c) =>
    m[0].includes(c.mark)
      ? { level: "note", text: `${c.provider}: ${c.what}. pricing.ts is the fallback only` }
      : { level: "drift", text: `${c.provider}: engine.rs \`reported_cost\` no longer reads ${c.mark}, so its costs fall back to pricing.ts` }
  );
}

/** Whole days from `checked` ("YYYY-MM-DD") to `today`. */
export function daysSince(checked, today) {
  return Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${checked}T00:00:00Z`)) / 86_400_000);
}

export function priceAgeFinding(checked, today) {
  if (!checked) return { level: "drift", text: "PRICES_CHECKED could not be read from pricing.ts" };
  const days = daysSince(checked, today);
  return days > PRICE_MAX_AGE_DAYS
    ? { level: "drift", text: `PRICES_CHECKED is ${checked}: ${days} days old (more than ${PRICE_MAX_AGE_DAYS}). Re-check the four price pages named in pricing.ts` }
    : { level: "note", text: `PRICES_CHECKED is ${checked}: ${days} days old` };
}

/** The CLI's own price line ("$4/$20 per Mtok") against pricing.ts. */
export function compareClaudeCliPrices(rows, prices) {
  const findings = [];
  const seen = new Set();
  for (const r of rows ?? []) {
    if (!r.price || !r.resolved || seen.has(r.resolved)) continue;
    seen.add(r.resolved);
    const key = claudeKey(r.resolved);
    const ours = key ? prices.claude[key] : null;
    if (!ours && PRICE_LEFT_OUT[r.resolved]) {
      findings.push({ level: "note", text: `\`${r.resolved}\` has no price in pricing.ts, left out on purpose: ${PRICE_LEFT_OUT[r.resolved]}` });
    } else if (!ours) findings.push({ level: "drift", text: `Claude Code lists \`${r.resolved}\` at $${r.price.in}/$${r.price.out} and pricing.ts has no price for it` });
    else if (!same(ours.in, r.price.in) || !same(ours.out, r.price.out)) {
      findings.push({ level: "drift", text: `\`${r.resolved}\`: Claude Code says $${r.price.in}/$${r.price.out} per Mtok, pricing.ts has ${ours.in}/${ours.out}` });
    } else findings.push({ level: "note", text: `\`${r.resolved}\`: Claude Code's own $${r.price.in}/$${r.price.out} per Mtok matches pricing.ts` });
  }
  return findings;
}

/** Two effort sets: ours (model.rs) against what the CLI says it takes. */
export function diffEfforts(provider, ours, theirs, source) {
  if (!theirs?.length) return [{ level: "note", text: `${provider} effort levels: not checked (${source})` }];
  const missing = theirs.filter((e) => !ours.includes(e));
  const gone = ours.filter((e) => !theirs.includes(e));
  if (!missing.length && !gone.length) return [{ level: "note", text: `${provider} effort levels match ${source}: ${ours.join(", ")}` }];
  const parts = [];
  if (missing.length) parts.push(`the CLI also takes ${missing.join(", ")}`);
  if (gone.length) parts.push(`we offer ${gone.join(", ")}, which it doesn't name`);
  return [{ level: "drift", text: `${provider} effort levels differ from ${source}: ${parts.join("; ")}` }];
}

// ───────────────────────── the machine (not tested: spawns, network) ─────────────────────────

/** The environment of a listing: nothing that names an account or a key. */
function cleanEnv(extra = {}) {
  const drop = /^(CLAUDE_|CLAUDECODE$|ANTHROPIC_|OPENAI_|CODEX_|GEMINI_|GOOGLE_|XAI_|GROK_|GH_|GITHUB_|COPILOT_|CURSOR_|QWEN_|DASHSCOPE_|MOONSHOT_|OPENCODE_|AMP_)/;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k)));
  return { ...env, ...extra };
}

/** Runs a program (argv only), never longer than TIMEOUT_MS. */
function run(bin, args, { env, cwd, input } = {}) {
  return new Promise((done) => {
    let out = "";
    let err = "";
    let child;
    try {
      child = spawn(bin, args, { env: env ?? cleanEnv(), cwd, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      return done({ ok: false, out, err, reason: String(e.message ?? e) });
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({ ok: false, out, err, reason: `no answer in ${TIMEOUT_MS / 1000} s` });
    }, TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      out += d;
      if (input?.until && out.includes(input.until)) child.stdin.end();
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ ok: false, out, err, reason: String(e.message ?? e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ ok: code === 0, out, err, reason: code === 0 ? "" : `exit ${code}` });
    });
    child.stdin.on("error", () => {});
    if (input?.text) child.stdin.write(input.text);
    if (!input?.until) child.stdin.end();
  });
}

async function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json, text/plain" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const fetchJson = async (url) => JSON.parse(await fetchText(url));

/** `{ version, source }` of a CLI's newest release, or `{ note }`. */
async function latestOf(id, pkg, offline) {
  if (!pkg && !LATEST_URLS[id]) return { note: "not checked: no public version source known" };
  if (offline) return { note: "not checked: --offline" };
  const r = await attempt(async () =>
    pkg
      ? (await fetchJson(`https://registry.npmjs.org/${pkg.replace("/", "%2F")}/latest`)).version
      : latestFrom(id, await fetchText(LATEST_URLS[id])),
  );
  if (!r.value) return { note: `not checked: ${r.error ?? "no version in the answer"}` };
  return { version: r.value, source: pkg ? `npm ${pkg}` : new URL(LATEST_URLS[id]).host };
}

const read = (rel) => readFileSync(join(repo, rel), "utf8");
const why = (e) => String(e?.message ?? e).split("\n")[0];

/** Where the app looks for a CLI, in one list (first hit per folder). */
function searchDirs() {
  const home = homedir();
  return [
    join(repo, "tools", "node_modules", ".bin"),
    join(home, ".renviel", "cli", "bin"),
    join(home, ".local", "bin"),
    join(home, ".grok", "bin"),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
  ];
}

/** Every distinct copy of `bin` on this machine: `[{ path, real }]`. */
function findCopies(bin) {
  const seen = new Set();
  const out = [];
  for (const dir of searchDirs()) {
    const path = join(dir, bin);
    if (!existsSync(path)) continue;
    let real = path;
    try {
      real = realpathSync(path);
      if (!statSync(real).isFile()) continue;
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push({ path, real });
  }
  return out;
}

/** The nearest package.json above a file: `{ dir, name, version }` or null. */
function packageOf(file) {
  for (let dir = dirname(file), i = 0; i < 6; i++, dir = dirname(dir)) {
    const p = join(dir, "package.json");
    if (existsSync(p)) {
      try {
        const j = JSON.parse(readFileSync(p, "utf8"));
        if (j.name) return { dir, name: j.name, version: j.version ?? null };
      } catch {
        // not a package.json we can read
      }
    }
    if (dirname(dir) === dir) break;
  }
  return null;
}

/** The files of a CLI's package worth searching for model ids. */
function packageFiles(copy) {
  const pkg = packageOf(copy.real);
  const files = [copy.real];
  if (pkg) {
    const walk = (dir, depth) => {
      if (depth > 3 || files.length > 400) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (/\.(c|m)?js$/.test(e.name) && !files.includes(p)) files.push(p);
      }
    };
    walk(pkg.dir, 0);
    // a launcher's platform package (copilot-darwin-arm64, …) sits next to it
    const scope = dirname(pkg.dir);
    if (existsSync(scope)) {
      for (const sib of readdirSync(scope)) {
        if (!sib.startsWith(`${pkg.name.split("/").pop()}-`)) continue;
        for (const e of readdirSync(join(scope, sib), { withFileTypes: true })) {
          const p = join(scope, sib, e.name);
          if (e.isFile() && statSync(p).size > 1_000_000) files.push(p);
        }
      }
    }
  }
  return files;
}

/** Each file once, as text (latin1 keeps a binary's ASCII strings). */
function* texts(files) {
  for (const f of files) {
    try {
      if (statSync(f).size > 600_000_000) continue;
      yield readFileSync(f, "latin1");
    } catch {
      // unreadable: skipped
    }
  }
}

function literalFinder(copy) {
  if (!copy) return undefined;
  const files = packageFiles(copy);
  const cache = new Map();
  return (id) => {
    if (!cache.has(id)) {
      let found = false;
      for (const t of texts(files)) {
        if (hasLiteral(t, id)) {
          found = true;
          break;
        }
      }
      cache.set(id, found);
    }
    return cache.get(id);
  };
}

async function claudeList(bin) {
  return withTempDir("model-watch-claude-", async (dir) => {
    const id = "model-watch-0";
    const env = cleanEnv({ CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
    const r = await run(bin, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config"], {
      env,
      cwd: dir,
      input: { text: `${JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "list_models" } })}\n`, until: id },
    });
    const rows = parseClaudeList(r.out, id);
    if (!rows?.length) throw new Error(r.reason || "the CLI answered without a model list");
    return rows;
  });
}

async function grokList(bin) {
  return withTempDir("model-watch-grok-", async (dir) => {
    const r = await run(bin, ["models"], { env: cleanEnv({ GROK_HOME: dir }), cwd: dir });
    const ids = parseGrokList(r.out);
    if (!ids.length) throw new Error(r.reason || "`grok models` printed no list");
    return ids;
  });
}

async function copilotHelp(bin, args) {
  return withTempDir("model-watch-copilot-", async (dir) => {
    const r = await run(bin, args, { env: cleanEnv({ COPILOT_HOME: dir }), cwd: dir });
    if (!r.out.trim()) throw new Error(r.reason || "no output");
    return r.out;
  });
}

async function attempt(fn) {
  try {
    return { value: await fn() };
  } catch (e) {
    return { error: why(e) };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const known = ["--no-fail", "--offline"];
  const bad = args.find((a) => !known.includes(a));
  if (bad) throw new Error(`unknown argument ${bad} (known: ${known.join(", ")})`);
  const offline = args.includes("--offline");
  const today = new Date().toISOString().slice(0, 10);

  const modelRs = read("src-tauri/src/model.rs");
  const specs = parseProviderSpecs(read("src/providers.ts"));
  const packages = parseNpmPackages(read("src-tauri/src/installer.rs"), existsSync(join(repo, "tools/package.json")) ? read("tools/package.json") : "");
  const statics = parseStaticModels(modelRs);
  const efforts = parseRustEfforts(modelRs);
  const prices = parsePricing(read("src/lib/pricing.ts"));

  const lines = [];
  const findings = [];
  const say = (s = "") => lines.push(s);
  const report = (f) => {
    findings.push(f);
    say(`- ${f.level === "drift" ? "**DRIFT**" : "note"}: ${f.text}`);
  };

  say(`# Model watch, ${today}`);
  say();
  say("Read-only: nothing in the repository was changed, no account was used. A **DRIFT** line wants a look; a note is context.");

  // 1. CLI versions
  say();
  say("## 1. CLI versions on this machine");
  say();
  say("| CLI | found at | installed | latest published | looked at | |");
  say("| --- | --- | --- | --- | --- | --- |");
  const best = {};
  const newest = Object.fromEntries(await Promise.all(Object.keys(specs).map(async (id) => [id, await latestOf(id, packages[id], offline)])));
  for (const [id, spec] of Object.entries(specs)) {
    const copies = findCopies(spec.bin);
    const latest = newest[id].version ?? null;
    const latestCell = latest ? `${latest} (${newest[id].source})` : newest[id].note;
    const looked = LOOKED_AT[id]?.version ?? "never";
    const release = releaseFinding(id, latest);
    if (release) findings.push(release);
    if (!copies.length) {
      say(`| ${id} | not installed | | ${latestCell} | ${looked} | |`);
      continue;
    }
    for (const c of copies) {
      const r = await run(c.path, ["--version"], { cwd: tmpdir() });
      let v = versionOf(r.out) ?? versionOf(r.err);
      let shown = v ? stripAnsi(r.out || r.err).trim().split("\n")[0].slice(0, 60) : null;
      if (!v) {
        const pkg = packageOf(c.real);
        v = versionOf(pkg?.version);
        shown = v ? `${pkg.version} (package.json; \`--version\` gave ${r.reason || "nothing"})` : `not checked: ${r.reason || "no version printed"}`;
      }
      c.version = v;
      const lv = versionOf(latest);
      const state = !v || !lv ? "" : compareVersions(v, lv) < 0 ? "behind" : "current";
      if (state === "behind") findings.push({ level: "note", behind: true, text: `${id} at ${c.path} is behind ${latest}` });
      say(`| ${id} | \`${c.path.replace(homedir(), "~")}\` | ${shown} | ${latestCell} | ${looked} | ${state} |`);
    }
    best[id] = [...copies].sort((a, b) => (a.version && b.version ? compareVersions(b.version, a.version) : a.version ? -1 : 1))[0];
  }
  say();
  const releases = findings.filter((f) => f.release);
  if (releases.length) {
    say("To look at (read the release notes, try it in a throwaway folder, then raise `LOOKED_AT` in this script):");
    say();
    for (const f of releases) say(`- ${f.text}`);
    say();
  } else if (!offline) {
    say("No release is newer than the ones looked at.");
    say();
  }
  say("The newest copy of each CLI is the one asked below. A CLI that is behind its latest release answers for its own version only.");

  // models.dev, once
  const dev = offline ? { error: "--offline" } : await attempt(() => fetchJson(MODELS_DEV));
  const catalog = (provider) => {
    if (!dev.value) return null;
    const ms = catalogModels(dev.value, provider);
    return ms.length ? ms : null;
  };
  const catRef = (provider) => {
    const ms = catalog(provider);
    return ms ? { name: `models.dev (${provider})`, ids: ms.map((m) => m.id) } : null;
  };

  // 2. hand-kept lists
  say();
  say("## 2. Hand-kept model lists (`Provider::static_models`, model.rs)");
  if (!dev.value) {
    say();
    say(`models.dev: not checked: ${dev.error}`);
  }
  const section = (title, intro) => {
    say();
    say(`### ${title}`);
    say();
    if (intro) say(intro);
    if (intro) say();
  };
  const notChecked = (what, reason) => report({ level: "note", text: `${what}: not checked: ${reason}` });

  // Claude: the live list
  let claudeRows = null;
  {
    section("Claude", `Ours (${statics.claude?.length ?? 0}, the fallback when the live read fails): ${(statics.claude ?? []).map((x) => `\`${x}\``).join(", ")}`);
    const copy = best.claude;
    let first = null;
    if (!copy) notChecked("the CLI's own list", "claude is not installed");
    else {
      const r = await attempt(() => claudeList(copy.path));
      if (r.value) {
        claudeRows = r.value;
        const ids = [...new Set(r.value.flatMap((m) => [m.value, m.resolved]).filter((x) => x && x !== "default"))];
        first = { name: "Claude Code's own list (`list_models`, clean environment)", ids };
        say(`Claude Code lists: ${r.value.map((m) => `\`${m.value}\`${m.resolved && m.resolved !== m.value ? ` → \`${m.resolved}\`` : ""}`).join(", ")}`);
        say();
      } else notChecked("the CLI's own list", r.error);
    }
    diffList({ ours: statics.claude ?? [], first, catalog: catRef("anthropic"), literal: literalFinder(copy) }).forEach(report);
    if (claudeRows) diffEfforts("claude", efforts.claude ?? [], [...new Set(claudeRows.flatMap((m) => m.efforts))], "Claude Code's list").forEach(report);
  }

  // Grok: the live list
  {
    section("Grok", `Ours (the fallback when the live read fails): ${(statics.grok ?? []).map((x) => `\`${x}\``).join(", ")}`);
    const copy = best.grok;
    let first = null;
    if (!copy) notChecked("the CLI's own list", "grok is not installed");
    else {
      const r = await attempt(async () => {
        // what a signed-out Grok 2 prints in place of its list
        const ids = (await grokList(copy.path)).filter((id) => id !== "default");
        if (!ids.length) throw new Error("signed out, it names no model");
        return ids;
      });
      if (r.value) {
        first = { name: "`grok models` (empty GROK_HOME)", ids: r.value };
        say(`\`grok models\` lists: ${r.value.map((x) => `\`${x}\``).join(", ")}`);
        say();
      } else notChecked("the CLI's own list", r.error);
    }
    diffList({ ours: statics.grok ?? [], first, catalog: catRef("xai"), literal: literalFinder(copy) }).forEach(report);
    // each model's levels: GROK_MODEL_EFFORTS against the installed CLI's catalog
    if (copy) {
      const r = await attempt(async () => {
        const got = extractGrokBundleEfforts(readFileSync(copy.real).toString("latin1"));
        if (!Object.keys(got).length) throw new Error("no model catalog found in the binary");
        return got;
      });
      if (r.value) {
        say(`grok's own catalog: ${Object.entries(r.value).map(([id, l]) => `\`${id}\` ${l.join("/") || "none"}`).join(", ")}`);
        say();
        diffGrokEfforts(parseGrokModelEfforts(readFileSync(join(here, "..", "src-tauri", "src", "catalog.rs"), "utf8")), r.value).forEach(report);
      } else notChecked("each model's effort levels", r.error);
    }
  }

  // Copilot: `copilot help config` names the ids its `model` setting takes
  {
    section("Copilot", `Ours: ${(statics.copilot ?? []).map((x) => `\`${x}\``).join(", ")}. Reference (a) is the installed CLI's own help (\`copilot help config\`, the \`model\` setting), (b) is models.dev.`);
    const copy = best.copilot;
    let first = null;
    if (!copy) notChecked("(a) the installed CLI's help", "copilot is not installed");
    else {
      const r = await attempt(() => copilotHelp(copy.path, ["help", "config"]));
      const ids = r.value ? parseCopilotConfigModels(r.value) : [];
      if (ids.length) {
        first = { name: "(a) `copilot help config`", ids };
        say(`(a) high confidence, the CLI prints them: ${ids.map((x) => `\`${x}\``).join(", ")}`);
        say();
      } else notChecked("(a) the installed CLI's help", r.error ?? "no `model` list in the help text");
      const h = await attempt(() => copilotHelp(copy.path, ["--help"]));
      diffEfforts("copilot", efforts.copilot ?? [], h.value ? parseFlagValues(h.value, "--reasoning-effort") : [], h.value ? "`copilot --help`" : h.error).forEach(report);
    }
    const cat = catRef("github-copilot");
    // "auto" is the CLI's own word for "let Copilot pick" (`--model` help), not a model id
    diffList({ ours: statics.copilot ?? [], first, catalog: cat && { ...cat, name: `(b) ${cat.name}` }, literal: literalFinder(copy), skip: ["auto"], leftOut: LEFT_OUT.copilot }).forEach(report);
  }

  // effort flag sets, both sides of the repository
  {
    section("Effort flag sets", "`Provider::efforts` (model.rs) against `effortFallback` (providers.ts):");
    for (const [id, levels] of Object.entries(efforts)) {
      const ts = specs[id]?.effortFallback;
      if (!ts) report({ level: "drift", text: `${id}: model.rs has ${levels.join(", ")}, providers.ts has no effortFallback` });
      else if (ts.join() !== levels.join()) report({ level: "drift", text: `${id}: model.rs has ${levels.join(", ")}, providers.ts has ${ts.join(", ")}` });
      else report({ level: "note", text: `${id}: the same on both sides (${levels.join(", ")})` });
    }
  }

  // 3. prices
  say();
  say("## 3. Prices (`src/lib/pricing.ts`)");
  say();
  report(priceAgeFinding(prices.checked, today));
  const counts = `${Object.keys(prices.openai).length} OpenAI, ${Object.keys(prices.claude).length} Claude, ${Object.keys(prices.gemini).length} Gemini, ${Object.keys(prices.xai).length} xAI`;
  if (!Object.keys(prices.openai).length || !Object.keys(prices.claude).length || !Object.keys(prices.gemini).length || !Object.keys(prices.xai).length) {
    report({ level: "drift", text: `pricing.ts could not be read fully (${counts}): this script's parser needs a look` });
  } else say(`Read from pricing.ts: ${counts} rates (USD per 1M tokens).`);
  say();
  say("### Where a turn's cost comes from");
  say();
  say("The CLI's own number first; pricing.ts only for turns without one (older turns, CLIs that report no money). Every other provider is on the fallback, or shows nothing when pricing.ts holds no rate for the model.");
  say();
  costSourceFindings(read("src-tauri/src/engine.rs")).forEach(report);
  say();
  say("### Against Claude Code's own list");
  say();
  if (claudeRows) compareClaudeCliPrices(claudeRows, prices).forEach(report);
  else notChecked("Claude Code's price line", "no live list (see above)");
  say();
  say("### Against models.dev");
  say();
  if (!dev.value) notChecked("models.dev", dev.error);
  else {
    const cats = { anthropic: catalog("anthropic"), openai: catalog("openai"), google: catalog("google"), xai: catalog("xai") };
    comparePrices(prices, cats, today).forEach(report);
    say();
    say("models.dev is a community catalog: a difference is a reason to open the vendor's own price page, never a reason to change pricing.ts by itself.");
  }

  // summary
  const drift = findings.filter((f) => f.level === "drift");
  say();
  say("## Summary");
  say();
  say(drift.length ? `${drift.length} drift finding${drift.length === 1 ? "" : "s"}:` : "No drift found.");
  for (const f of drift) say(`- ${f.text}`);
  if (releases.length) {
    say();
    say(`${releases.length} CLI${releases.length === 1 ? " has a release" : "s have releases"} nobody has looked at yet (section 1). Not drift: nothing is known to be wrong.`);
  }
  const behind = findings.filter((f) => f.behind);
  if (behind.length) {
    say();
    say(`${behind.length} CLI cop${behind.length === 1 ? "y is" : "ies are"} behind the latest release (section 1). That is this machine, not the source, so it doesn't count as drift; but a newer CLI may name models this report didn't see.`);
  }
  say();
  say("Not covered: Codex, OpenCode (their lists are read live, per account, by the app itself), anything that needs a signed-in account, and prices of plans that aren't per token.");

  const text = `${lines.join("\n")}\n`;
  process.stdout.write(text);
  const outDir = join(here, "out");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "model-watch.md"), text);
  process.stderr.write(`\nwritten to ${join("scripts", "out", "model-watch.md")}\n`);
  return drift.length && !args.includes("--no-fail") ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`error: ${why(e)}`);
      process.exit(2);
    },
  );
}
