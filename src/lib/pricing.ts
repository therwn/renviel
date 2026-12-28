// What a turn cost. The rule (owner, 2026-10-10): the number comes from the
// provider, not from us, and where a price isn't clear none is shown.
//
// 1. `cost_usd` on the turn: what the CLI ITSELF reported (Claude Code's
//    `total_cost_usd`, OpenCode's step costs; main.rs `turn_cost`).
//    Used as it is.
// 2. Otherwise the FALLBACK below, for older turns and for CLIs that report
//    no money: the turn's tokens at the providers' published API list
//    prices. Only models read on the vendors' own pages get a rate; anything
//    else (Copilot's own plans, Pi's subscriptions, retired
//    or renamed ids) shows nothing rather than a guess.
// Either way it is the bill on an API-key account and the API-equivalent
// value on a subscription (which isn't charged per turn). Pure, tested.
//
// The fallback's rates: USD per 1M tokens, checked 2026-12-28 against:
//   Anthropic  platform.claude.com/docs/en/about-claude/pricing
//   OpenAI     developers.openai.com/api/docs/pricing (Standard tier; GPT-5,
//              its mini / nano / pro and o3 have left it, their own pages
//              under /api/docs/models still price them)
//   Google     aistudio.google.com/docs/pricing (paid tier; the old
//              ai.google.dev/gemini-api/docs/pricing redirects there)
//   xAI        docs.grok.com/developers/pricing
// Left out on purpose: cache WRITES (Claude and OpenAI's GPT-5.6 and
// 6.x charge 1.25–2× input for them, Gemini 4 1.25× from 2027-01-12; the
// CLIs report them inside input), long-context surcharges (per request —
// a turn is many), batch / fast / priority tiers and data-residency
// multipliers. So it reads "≈".
// `npm run model-watch` compares these tables with models.dev and with the
// prices Claude Code prints; a difference there is a reason to open the
// vendor's page above, which is the only thing a rate here is changed for.
export const PRICES_CHECKED = "2026-12-28";

export interface Rate {
  /** fresh input */
  in: number;
  /** input read from the provider's prompt cache */
  cached: number;
  out: number;
}

const r = (input: number, cached: number, out: number): Rate => ({ in: input, cached, out });

// OpenAI: exact ids (a dated snapshot "-2026-01-15" counts as its model).
// The -pro models list no cached price: cached input is billed as input.
const OPENAI: Record<string, Rate> = {
  "gpt-6.3-astra": r(8, 0.4, 40),
  "gpt-6.2-astra": r(8, 0.4, 40),
  "gpt-6.2-sol": r(2, 0.1, 10),
  "gpt-6-astra": r(10, 1, 50),
  "gpt-6.1-sol": r(2, 0.1, 10),
  "gpt-6.1-terra": r(1, 0.05, 5),
  "gpt-6-sol": r(2, 0.2, 10),
  "gpt-6-luna": r(0.1, 0.01, 0.5),
  "gpt-5.6-sol": r(5, 0.5, 30),
  "gpt-5.6-terra": r(2, 0.2, 12),
  "gpt-5.6-luna": r(0.2, 0.02, 1.2),
  "gpt-5.5": r(5, 0.5, 30),
  "gpt-5.5-pro": r(30, 30, 180),
  "gpt-5.4": r(2.5, 0.25, 15),
  "gpt-5.4-mini": r(0.75, 0.075, 4.5),
  "gpt-5.4-nano": r(0.2, 0.02, 1.25),
  "gpt-5.4-pro": r(30, 30, 180),
  "gpt-5.3-codex": r(1.75, 0.175, 14),
  "gpt-5.2": r(1.75, 0.175, 14),
  "gpt-5.2-pro": r(21, 21, 168),
  "gpt-5.1": r(1.25, 0.125, 10),
  "gpt-5": r(1.25, 0.125, 10),
  "gpt-5-mini": r(0.25, 0.025, 2),
  "gpt-5-nano": r(0.05, 0.005, 0.4),
  "gpt-5-pro": r(15, 15, 120),
  o3: r(2, 0.5, 8),
  "gpt-4.1": r(2, 0.5, 8),
};

// Claude by family + version ("claude-sonnet-4-5-20250929" → sonnet 4.5).
// Cache reads are 0.1× input, except Fable / Mythos 5.1 and 5.2 (0.025×) and
// Opus / Sonnet 5.5 and 5.6 (0.05×). No Haiku 5.5: it is priced by prompt length
// with the step at 100,000 tokens (5× above it), which an agent's requests
// cross all the time, so one rate would be a guess.
const CLAUDE: Record<string, Rate> = {
  "fable 5.2": r(8, 0.2, 40),
  "mythos 5.2": r(8, 0.2, 40),
  "fable 5.1": r(10, 0.25, 50),
  "mythos 5.1": r(10, 0.25, 50),
  "fable 5": r(10, 1, 50),
  "mythos 5": r(10, 1, 50),
  "opus 5.6": r(4, 0.2, 20),
  "opus 5.5": r(4, 0.2, 20),
  "opus 5": r(5, 0.5, 25),
  "opus 4.8": r(5, 0.5, 25),
  "opus 4.7": r(5, 0.5, 25),
  "opus 4.6": r(5, 0.5, 25),
  "opus 4.5": r(5, 0.5, 25),
  "opus 4.1": r(15, 1.5, 75),
  "opus 4": r(15, 1.5, 75),
  "sonnet 5.6": r(2, 0.1, 10),
  "sonnet 5.5": r(2, 0.1, 10),
  "sonnet 5": r(2, 0.2, 10),
  "sonnet 4.6": r(3, 0.3, 15),
  "sonnet 4.5": r(3, 0.3, 15),
  "sonnet 4": r(3, 0.3, 15),
  "haiku 4.5": r(1, 0.1, 5),
};

// Gemini (the ≤200k-prompt rows); the 3.6 and 3.8 Flash launch prices end
// with 2026 (and 2.5 Pro with them, see its row) — a turn is priced by its
// own date. No 3.7 Flash and no 3.5 Flash: the price page has no section for
// them any more (2026-10-10), and a rate that can't be read there isn't
// shown, old turns included. 2.5 Pro and 2.5 Flash are the exception: the
// deprecations page still prices them (at their replacements' rates), so
// they stay, and 2.5 Pro keeps its own rate for turns before 2026-12-01
const GEMINI: Record<string, { rate: Rate; from?: string }[]> = {
  // Gemini 4 has one row per model (no >200k split); Carbon and Argon doubled
  // on 2026-12-01. Argon has left the price page: since 2026-12-15 Google
  // answers it with Carbon, at Carbon's rates (its deprecations page)
  "gemini-4-neon": [{ rate: r(3, 0.15, 15) }],
  "gemini-4-carbon": [{ rate: r(2, 0.1, 10) }, { from: "2026-12-01", rate: r(4, 0.2, 20) }],
  "gemini-4-argon": [{ rate: r(2, 0.1, 10) }, { from: "2026-12-01", rate: r(4, 0.2, 20) }],
  "gemini-4-hydrogen": [{ rate: r(1.5, 0.075, 7.5) }],
  "gemini-helium": [{ rate: r(1.5, 0.075, 7.5) }],
  "gemini-3.8-flash": [{ rate: r(0.75, 0.075, 3.75) }, { from: "2027-01-01", rate: r(1.5, 0.15, 7.5) }],
  "gemini-3.6-flash": [{ rate: r(0.75, 0.075, 3.75) }, { from: "2027-01-01", rate: r(1.5, 0.15, 7.5) }],
  "gemini-3.1-pro-preview": [{ rate: r(2, 0.2, 12) }],
  "gemini-3.1-pro-preview-customtools": [{ rate: r(2, 0.2, 12) }],
  "gemini-3.5-flash-lite": [{ rate: r(0.3, 0.03, 2.5) }],
  "gemini-3.1-flash-lite": [{ rate: r(0.25, 0.025, 1.5) }],
  "gemini-3-flash-preview": [{ rate: r(0.5, 0.05, 3) }],
  // Since 2026-12-01 Google answers these two with their replacements, at the
  // replacements' rates (aistudio.google.com/docs/deprecations, read
  // 2026-12-10): 2.5 Pro with 3.8 Flash, 2.5 Flash with 3.5 Flash-Lite, which
  // costs what 2.5 Flash did
  "gemini-2.5-pro": [
    { rate: r(1.25, 0.125, 10) },
    { from: "2026-12-01", rate: r(0.75, 0.075, 3.75) },
    { from: "2027-01-01", rate: r(1.5, 0.15, 7.5) },
  ],
  "gemini-2.5-flash": [{ rate: r(0.3, 0.03, 2.5) }],
  "gemini-2.5-flash-lite": [{ rate: r(0.1, 0.01, 0.4) }],
};

// xAI (the <200k rows)
const XAI: Record<string, Rate> = {
  "grok-4.7": r(2, 0.5, 6),
  "grok-4.6": r(2, 0.5, 6),
  "grok-4.5": r(2, 0.3, 6),
  "grok-4.3": r(1.25, 0.2, 2.5),
  "grok-4.20-0309-reasoning": r(1.25, 0.2, 2.5),
  "grok-4.20-0309-non-reasoning": r(1.25, 0.2, 2.5),
  "grok-4.20-multi-agent-0309": r(1.25, 0.2, 2.5),
};

/** "anthropic/claude-sonnet-4-5[1m]" → "claude-sonnet-4-5" */
function normalize(model: string): string {
  let m = model.trim().toLowerCase();
  m = m.slice(m.lastIndexOf("/") + 1); // opencode / router "provider/model"
  return m.replace(/\[[^\]]*\]$/, ""); // Claude Code's "[1m]" context tag
}

function claudeKey(m: string): string | null {
  // claude-sonnet-4-5, claude-opus-4-1-20250805, us.anthropic.claude-haiku-4-5…
  const a = /claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[-.](\d{1,2}))?(?![\d])/.exec(m);
  if (a) return `${a[1]} ${a[2]}${a[3] ? `.${a[3]}` : ""}`;
  // Cursor CLI's spelling, in transcripts it left: claude-4.5-sonnet(-thinking)
  const b = /claude-(\d+)(?:[.-](\d))?-(opus|sonnet|haiku|fable|mythos)(?![a-z])/.exec(m);
  if (b) return `${b[3]} ${b[1]}${b[2] ? `.${b[2]}` : ""}`;
  return null;
}

/** The list price for `model` on the day `when` (epoch ms), or null when
 *  it isn't one of the listed models. */
export function priceFor(model: string | null | undefined, when: number = Date.now()): Rate | null {
  if (!model?.trim()) return null;
  const m = normalize(model);
  const undated = m.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (OPENAI[undated]) return OPENAI[undated];
  if (XAI[m]) return XAI[m];
  const g = GEMINI[m];
  if (g) {
    const day = new Date(when).toISOString().slice(0, 10);
    return [...g].reverse().find((p) => !p.from || p.from <= day)?.rate ?? null;
  }
  const c = claudeKey(m);
  return c ? (CLAUDE[c] ?? null) : null;
}

export interface CostTokens {
  tokens_in?: number;
  tokens_out?: number;
  tokens_cached?: number;
  model?: string | null;
  /** what the CLI itself reported for the turn (USD) */
  cost_usd?: number | null;
  /** the turn ran through a custom endpoint: its price is the endpoint's, and
   *  neither the CLI's table nor a list price can say it */
  endpoint?: boolean;
}

/** Where a turn's cost comes from: the CLI's own report, the person's own
 *  price for the model (Settings → Usage → Prices), or our fallback (its
 *  tokens at the provider's published list price). */
export type CostSource = "cli" | "list";

export interface TurnCost {
  usd: number;
  source: CostSource;
}

/** A turn's cost in USD and where it comes from: the CLI's own number
 *  first; else its reported tokens (input incl. cache reads, output incl.
 *  reasoning) at the list price; null without either — an estimated token
 *  count (`tokens_est`) is never priced. */
export function turnCostInfo(t: CostTokens | null | undefined, when: number = Date.now()): TurnCost | null {
  if (!t) return null;
  const said = t.cost_usd;
  if (!t.endpoint && typeof said === "number" && Number.isFinite(said) && said > 0) return { usd: said, source: "cli" };
  const input = t.tokens_in ?? 0;
  const out = t.tokens_out ?? 0;
  if (!input && !out) return null;
  // a custom endpoint's model has no list price
  const rate = t.endpoint ? null : priceFor(t.model ?? null, when);
  if (!rate) return null;
  const cached = Math.min(Math.max(t.tokens_cached ?? 0, 0), input);
  return { usd: ((input - cached) * rate.in + cached * rate.cached + out * rate.out) / 1e6, source: "list" };
}

/** `turnCostInfo`'s amount alone */
export function turnCost(t: CostTokens | null | undefined, when: number = Date.now()): number | null {
  return turnCostInfo(t, when)?.usd ?? null;
}

/** "$0.42", "<$0.01", "$1,234" — in the UI language's number format */
export function fmtCost(usd: number, lang: string = "en"): string {
  const locale = lang === "tr" ? "tr-TR" : "en-US";
  if (usd > 0 && usd < 0.01) {
    return `<${new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(0.01)}`;
  }
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: usd >= 100 ? 0 : 2,
    maximumFractionDigits: usd >= 100 ? 0 : 2,
  }).format(usd);
}
