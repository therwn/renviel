// The composer's context ring: window labels and the "previous model's
// reading" rule. Nothing here knows a window the CLI didn't report.

import { dec } from "./locale-number";

/** 272000 → "272k", 1000000 → "1M", 1048576 → "1.05M" (what a catalog says). */
export function formatWindow(n: number | null | undefined): string | null {
  if (!n || n <= 0 || !Number.isFinite(n)) return null;
  if (n >= 1_000_000) return `${dec(+(n / 1_000_000).toFixed(2))}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** A model row's window: the one the CLI runs it with, alone (owner,
 *  2026-11-27: one real limit, never "500k · up to 872k" — Codex's
 *  `max_context_window` is a ceiling the session doesn't get). */
export function windowAside(m: { context_window?: number | null }): string | null {
  return formatWindow(m.context_window);
}

/** Claude Code's aliases and the families each can run (`opusplan` plans
 *  with Opus and works with Sonnet). */
const CLAUDE_ALIASES: Record<string, string[]> = {
  opus: ["opus"],
  sonnet: ["sonnet"],
  haiku: ["haiku"],
  fable: ["fable"],
  opusplan: ["opus", "sonnet"],
};

/** The same model under the names a CLI and Renviel use for it: equal, a
 *  dated / suffixed form of the other (`claude-sonnet-4-5-20250929` vs
 *  `claude-sonnet-4-5`), the id with its `provider/` prefix dropped, with or
 *  without Claude Code's `[1m]` mark, or a Claude alias next to an id of its
 *  family (the picker saves `opus`, the CLI reports `claude-opus-5-5`; which
 *  version the alias means today isn't known here, so it never counts as
 *  another model). */
export function sameModel(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\[[^\]]*\]$/, "");
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  const tail = (s: string) => s.slice(s.lastIndexOf("/") + 1);
  const [p, q] = [tail(x), tail(y)];
  if (p === q || p.startsWith(q + "-") || q.startsWith(p + "-")) return true;
  const runs = (alias: string, id: string) =>
    (CLAUDE_ALIASES[alias] ?? []).some((f) => id.startsWith(`claude-${f}-`) || id === `claude-${f}`);
  return runs(p, q) || runs(q, p);
}

/**
 * A persisted reading is stale when the model that measured it (`lastModel`)
 * isn't the one the next turn will use (`effective` = the session's pick,
 * else the Settings default). Either unknown → not stale: never a guess.
 */
export function isStaleContext(
  lastModel: string | null | undefined,
  effective: string | null | undefined,
): boolean {
  if (!lastModel || !effective) return false;
  return !sameModel(lastModel, effective);
}
