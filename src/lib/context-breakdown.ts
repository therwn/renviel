// What fills a Claude session's context, for the panel the context ring opens
// (components/ContextRing.tsx). The parts are Claude Code's own, asked for when
// the panel opens (src-tauri/src/context_breakdown.rs). Pure: the rows, their
// shares and their words.
//
// Two numbers meet here. The ring's is the size of the last request with its
// answer; the parts add up to that request without the answer. The ring's
// leads, so the ring, its tooltip and the panel's header say the same thing:
// - it has more: the rest is messages. That is where the answer went, and where
//   a running turn grows.
// - it has less (an estimate ran high): every part shrinks alike.
// So the rows and the free space always add up to the window. Without a number
// of the ring's (right after a compaction) the parts' own sum is the size.
import type { ContextBreakdown, ContextPart } from "../api";
import type { I18nKey } from "../i18n";
import { dec } from "./locale-number";

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** the part's square and its piece of the bar: messages apart from the rest,
 *  the rest in greys by what they are */
export type PartTone = "messages" | "mcp" | "system" | "quiet" | "buffer" | "free";

export interface BreakdownRow {
  id: string;
  name: string;
  tokens: number;
  tone: PartTone;
  items: { key: string; name: string; title?: string; tokens: number }[];
  /** items past the list's end: how many, and what they take */
  more: { n: number; tokens: number } | null;
  /** the page of Customize that changes this part */
  manage: "mcp" | "skills" | null;
}

export interface BreakdownView {
  /** what is in the window, largest first */
  used: BreakdownRow[];
  /** held back for the CLI's own compaction (0 = nothing is) */
  buffer: number;
  free: number;
  /** tools that wait outside the window until they are needed */
  deferred: number;
}

const PART_NAME: Partial<Record<string, I18nKey>> = {
  messages: "chat.ring.part.messages",
  system_prompt: "chat.ring.part.systemPrompt",
  system_tools: "chat.ring.part.systemTools",
  mcp_tools: "chat.ring.part.mcpTools",
  mcp_instructions: "chat.ring.part.mcpInstructions",
  memory_files: "chat.ring.part.memoryFiles",
  custom_agents: "chat.ring.part.customAgents",
  skills: "chat.ring.part.skills",
  other: "chat.ring.item.other",
};
const MESSAGE_ITEM: Partial<Record<string, I18nKey>> = {
  tool_results: "chat.ring.item.toolResults",
  tool_calls: "chat.ring.item.toolCalls",
  requests: "chat.ring.item.requests",
  answers: "chat.ring.item.answers",
};
const TONE: Partial<Record<string, PartTone>> = {
  messages: "messages",
  mcp_tools: "mcp",
  mcp_instructions: "mcp",
  system_prompt: "system",
  system_tools: "system",
};

/** the two numbers further apart than this are of two states of the
 *  conversation: the parts say nothing of the ring's */
const SAME_STATE = 2;

/** files that share a name are told apart by as much of their path as it takes */
function itemNames(p: ContextPart): string[] {
  const items = p.items ?? [];
  const path = (title: string) => title.split(/[/\\]/).filter(Boolean);
  return items.map((i, k) => {
    const same = items.filter((o, n) => n !== k && o.name === i.name && o.title && o.title !== i.title).map((o) => path(o.title!));
    if (!i.title || !same.length) return i.name;
    const own = path(i.title);
    let n = 2;
    while (n < own.length && same.some((o) => o.slice(-n).join("/") === own.slice(-n).join("/"))) n++;
    return own.slice(-n).join("/");
  });
}

/** the size the parts say, for a session the ring has no number of */
export function breakdownSize(b: ContextBreakdown | null | undefined): { used: number; window: number } | null {
  const used = b?.parts.reduce((n, p) => n + p.tokens, 0) ?? 0;
  return b && used > 0 && b.window > 0 ? { used, window: b.window } : null;
}

export function breakdownView(b: ContextBreakdown | null | undefined, ctx: { used: number; window: number } | null, t: Tr): BreakdownView | null {
  if (!b?.parts?.length || !ctx || !(ctx.window > 0) || !(ctx.used > 0)) return null;
  const sum = b.parts.reduce((n, p) => n + p.tokens, 0);
  if (!(sum > 0) || sum > ctx.used * SAME_STATE || ctx.used > sum * SAME_STATE) return null;
  const scale = Math.min(1, ctx.used / sum);
  const extra = Math.max(0, ctx.used - sum);
  const parts = extra && !b.parts.some((p) => p.id === "messages") ? [...b.parts, { id: "messages", name: "Messages", tokens: 0 }] : b.parts;
  const used = parts
    .map((p): BreakdownRow => {
      const messages = p.id === "messages";
      const tokens = p.tokens * scale + (messages ? extra : 0);
      const names = itemNames(p);
      const listed = (p.items ?? []).reduce((n, i) => n + i.tokens, 0) + (p.more_tokens ?? 0);
      // the items are estimates of their own: never more than their part
      const fit = listed > 0 ? Math.min(scale, tokens / listed) : 0;
      const items = (p.items ?? []).map((i, k) => {
        const own = messages ? MESSAGE_ITEM[i.name] : undefined;
        return { key: `${k}:${i.name}`, name: own ? t(own) : names[k], title: i.title ?? undefined, tokens: i.tokens * fit };
      });
      // what no kind of message explains (thinking, the last answer …)
      const rest = tokens - listed * fit;
      if (messages && items.length && rest >= tokens / 1000) items.push({ key: "other", name: t("chat.ring.item.other"), title: undefined, tokens: rest });
      const key = PART_NAME[p.id];
      return {
        id: p.id,
        name: key ? t(key) : p.name,
        tokens,
        tone: TONE[p.id] ?? "quiet",
        items,
        more: p.more ? { n: p.more, tokens: (p.more_tokens ?? 0) * fit } : null,
        manage: p.id === "mcp_tools" || p.id === "mcp_instructions" ? "mcp" : p.id === "skills" ? "skills" : null,
      };
    })
    .filter((r) => r.tokens > 0)
    .sort((x, y) => y.tokens - x.tokens);
  const left = Math.max(0, ctx.window - ctx.used);
  // the CLI compacts once its own window, which can be smaller than the
  // model's, is full up to its reserve: everything past that point is held back
  const buffer = b.buffer && b.window <= ctx.window ? Math.min(b.buffer + ctx.window - b.window, left) : 0;
  return { used, buffer, free: left - buffer, deferred: b.deferred ?? 0 };
}

/** 9400 → "9.4K", 400000 → "400K", 1000000 → "1M": no empty decimals */
export function shortTokens(n: number, digits = 1): string {
  const s = (x: number, unit: string) => `${dec(String(+x.toFixed(digits)))}${unit}`;
  if (n >= 999_950) return s(n / 1e6, "M");
  if (n >= 1000) return s(n / 1000, "K");
  return String(Math.round(n));
}

/** a part's share of the window, "46.6" ("<0.1" for a sliver) */
export function partShare(tokens: number, window: number): string {
  const p = window > 0 ? (100 * tokens) / window : 0;
  return p > 0 && p < 0.05 ? `<${dec("0.1")}` : dec(p.toFixed(1));
}
