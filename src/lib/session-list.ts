// The session list App keeps (every session, newest first). A turn's end used
// to read the whole list again (`list_sessions`: every transcript, copied,
// serialised, sent and parsed: measured 2026-11-26 on a 159 MB data folder,
// 145 ms in Rust and 169 ms of JSON.parse alone, per turn); now the one
// session that changed is read and put in its place.
import type { Session, SessionSummary } from "../api";
import { msgProvider } from "./msg-provider";

/** `list` with `s` in it: replacing the entry of the same id, else added,
 *  then newest first by `updated_at` (ties keep their order). A new array:
 *  React sees the change; untouched entries stay the same objects. */
export function patchSession<S extends { id: string; updated_at: number }>(list: readonly S[], s: S): S[] {
  const next = list.filter((x) => x.id !== s.id);
  next.push(s);
  return next
    .map((x, i) => ({ x, i }))
    .sort((a, b) => b.x.updated_at - a.x.updated_at || a.i - b.i)
    .map(({ x }) => x);
}

/** main::summary's twin (the dev mock and tests): `s` without its rows, with
 *  what the list reads from them summed up. Keep the two in step. */
export function summarize(s: Session): SessionSummary {
  const { messages, ...rest } = structuredClone(s);
  const providers: string[] = [];
  let last = 0;
  for (const m of messages) {
    if (m.ts > last) last = m.ts;
    const p = msgProvider(m);
    if (p && (m.role === "agent" || m.role === "system") && !providers.includes(p)) providers.push(p);
  }
  return {
    ...rest,
    last_ts: last,
    providers,
    message_count: messages.length,
    user_rows: messages.filter((m) => m.role === "user").length,
    agent_text_rows: messages.filter((m) => m.role === "agent" && m.kind === "text").length,
    tool_rows: messages.filter((m) => m.role === "tool").length,
    last_reply: lastReply(messages),
  };
}

/** main::reply_head's twin: the first line worth reading of `text`, plain
 *  (code fences, a heading's / list item's / quote's marker and emphasis
 *  marks dropped, spaces folded), at most 160 chars. Keep the two in step. */
export function replyHead(text: string): string {
  let fence = false;
  for (const line of text.split("\n")) {
    let t = line.trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      fence = !fence;
      continue;
    }
    if (fence || !t) continue;
    t = t.replace(/^#+/, "").trimStart();
    for (const m of ["- ", "* ", "+ ", "> "]) if (t.startsWith(m)) t = t.slice(2).trimStart();
    t = t.replace(/^\d+\. /, "").trimStart();
    const plain = t.replaceAll("**", "").replaceAll("__", "").replaceAll("`", "").split(/\s+/).filter(Boolean).join(" ");
    if (plain) return [...plain].slice(0, 160).join("");
  }
  return "";
}

/** the start of the last reply, else of the last request */
export function lastReply(messages: readonly { role: string; kind: string; text: string }[]): string {
  for (const role of ["agent", "user"]) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== role || m.kind !== "text") continue;
      const h = replyHead(m.text);
      if (h) return h;
    }
  }
  return "";
}
