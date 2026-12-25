import type { ChatMsg, Source } from "../api";
import { turnStart } from "./requests";

/** At most this many sources under an answer. */
export const MAX_SOURCES = 12;

const httpUrl = (u: string) => /^https?:\/\//i.test(u.trim());

/** The pages a turn's answer rests on: what the answer cites (Claude's
 *  citations, on its TurnMeta), what its web searches returned
 *  (Claude's WebSearch results, kept on the tool row) and the pages it
 *  opened (Codex live search, `web_open` rows) — from the turn's rows before
 *  `idx` back to the request, in the order they came, each URL once,
 *  http(s) only. */
export function turnSources(msgs: ChatMsg[], idx: number): Source[] {
  const start = turnStart(msgs, idx);
  const out: Source[] = [];
  const seen = new Set<string>();
  const add = (url: string, title: string) => {
    const u = url.trim();
    if (!httpUrl(u) || seen.has(u) || out.length >= MAX_SOURCES) return;
    seen.add(u);
    out.push({ url: u, title });
  };
  // what the answer itself cites comes first
  for (const s of msgs[idx]?.turn?.sources ?? []) add(s.url, s.title ?? "");
  for (let i = start; i <= idx && i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== "tool") continue;
    for (const s of m.tool?.sources ?? []) add(s.url, s.title ?? "");
    if (m.kind === "web_open") add(m.text, "");
  }
  return out;
}

/** "docs.example.com" for a source chip (the URL itself when it won't parse). */
export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
