import type { ChatMsg, Source } from "../api";
import { sourceHost, turnSources } from "./sources";

// "[2]" in an answer's prose, when the turn has a source 2 ("[^2]" footnotes
// and "[2](url)" links are something else)
const MARK = /\[(\d{1,2})\](?!\()/g;

/** An answer's text cut at its "[n]" marks: strings stay text, numbers are
 *  the 1-based source they point at. A mark past the turn's sources stays
 *  text. */
export function splitCites(text: string, count: number): (string | number)[] {
  const out: (string | number)[] = [];
  let at = 0;
  for (const m of text.matchAll(MARK)) {
    const n = Number(m[1]);
    const i = m.index ?? 0;
    if (n < 1 || n > count || text[i - 1] === "^") continue;
    if (i > at) out.push(text.slice(at, i));
    out.push(n);
    at = i + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The sources an agent message can cite: its turn's (the turn meta sits on
 *  the turn's last agent / system row, which may come after this one). */
export function answerSources(msgs: ChatMsg[], idx: number): Source[] {
  let end = idx;
  while (end + 1 < msgs.length && !msgs[end].turn && msgs[end + 1].role !== "user") end++;
  return turnSources(msgs, end);
}

/** The label a citation chip shows: the site, without "www." or "docs." */
export function citeLabel(url: string): string {
  return sourceHost(url).replace(/^(?:docs|developer|developers)\./, "");
}

/** Turns the "[n]" marks of a rendered answer into chips that open the
 *  source (an anchor: the chat's click handler opens it like any link). Code
 *  and existing links are left alone; nodes are built with DOM calls, never
 *  from HTML, so a title can't add markup. */
export function linkCitations(root: HTMLElement, sources: Source[]): void {
  if (!sources.length) return;
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest("code, pre, a, .cite-chip") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const hits: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\[\d{1,2}\]/.test(n.nodeValue ?? "")) hits.push(n as Text);
  }
  for (const node of hits) {
    const parts = splitCites(node.nodeValue ?? "", sources.length);
    if (!parts.some((p) => typeof p === "number")) continue;
    const frag = doc.createDocumentFragment();
    for (const p of parts) {
      if (typeof p === "string") {
        frag.append(p);
        continue;
      }
      const s = sources[p - 1];
      const a = doc.createElement("a");
      a.className = "cite-chip";
      a.href = s.url;
      a.title = s.title ? `${p}. ${s.title}\n${s.url}` : `${p}. ${s.url}`;
      a.setAttribute("aria-label", `${p}: ${s.title || citeLabel(s.url)}`);
      const num = doc.createElement("span");
      num.className = "cite-num";
      num.textContent = String(p);
      a.append(num, citeLabel(s.url));
      frag.append(a);
    }
    node.replaceWith(frag);
  }
}
