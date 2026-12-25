// Claude Code's `/usage` answer, read so the chat can draw it (owner,
// 2026-10-27: it came as a paragraph of text). The words are the CLI's own
// (2.1.289, a subscription login): "Current session: 43% used · resets Oct 27
// at 5:30am (Africa/Nairobi)", one window after another, often on one line;
// then "Last 24h · 11 requests · 1 session Top MCP servers: …". Anything the
// reader doesn't recognise stays text: a reply with no window is no card.

export interface UsageWindow {
  /** "Current session", "Current week (all models)" */
  name: string;
  /** 0–100 */
  used: number;
  /** as the CLI wrote it ("Oct 27 at 5:30am (Africa/Nairobi)"), or "" */
  resets: string;
}

export interface UsageReply {
  /** the line before the windows ("You are currently using your subscription…") */
  lead: string;
  windows: UsageWindow[];
  /** "Last 24h · 11 requests · 1 session" and the like */
  periods: string[];
  /** what's left, as text */
  rest: string;
}

const WINDOW = /([A-Z][A-Za-z ]*?(?:\([^)]*\))?):\s*(\d{1,3}(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?(?=\s+[A-Z][A-Za-z ]*?(?:\([^)]*\))?:\s*\d{1,3}(?:\.\d+)?%\s*used|\n|$)/g;
const PERIOD = /(Last \d+[hdw]\s*·[^\n]*)/g;

export function parseClaudeUsage(text: string): UsageReply | null {
  if (!/%\s*used/.test(text)) return null;
  const windows: UsageWindow[] = [];
  let first = -1;
  let lastEnd = 0;
  for (const m of text.matchAll(WINDOW)) {
    const used = Math.min(100, Math.max(0, Number(m[2])));
    if (!Number.isFinite(used)) continue;
    if (first < 0) first = m.index ?? 0;
    lastEnd = (m.index ?? 0) + m[0].length;
    windows.push({ name: m[1].trim(), used, resets: (m[3] ?? "").trim() });
  }
  if (!windows.length) return null;
  const lead = text.slice(0, first).trim();
  let after = text.slice(lastEnd);
  const periods: string[] = [];
  for (const m of after.matchAll(PERIOD)) periods.push(m[1].trim());
  for (const p of periods) after = after.replace(p, "");
  return { lead, windows, periods, rest: after.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() };
}

/** the bar's tone: calm, then a warning past 80%, then the limit */
export function usageTone(used: number): "ok" | "warn" | "full" {
  return used >= 100 ? "full" : used >= 80 ? "warn" : "ok";
}
