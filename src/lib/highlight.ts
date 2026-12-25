// Lazy syntax highlighting for rendered markdown code blocks.
// highlight.js is loaded on first use (dynamic import → its own chunk) so the
// initial bundle stays small. hljs escapes the text it re-emits, so running it
// on already-sanitized `pre > code` nodes can't introduce markup.

import type { HLJSApi } from "highlight.js";

/** blocks larger than this stay plain — highlighting is synchronous */
const MAX_CHARS = 50_000;

let loader: Promise<HLJSApi | null> | null = null;

function loadHljs(): Promise<HLJSApi | null> {
  loader ??= import("highlight.js/lib/common")
    .then((m) => {
      const hljs = m.default;
      hljs.configure({ ignoreUnescapedHTML: true, throwUnescapedHTML: false });
      return hljs;
    })
    .catch(() => {
      loader = null; // allow a retry on the next call
      return null;
    });
  return loader;
}

/** Highlight every not-yet-processed `pre code` under `root`. Never throws.
 *  Resolves once those blocks are rewritten (highlightElement replaces
 *  their text nodes) — the ⌘F search builds its DOM ranges after it. */
export async function highlightIn(root: HTMLElement): Promise<void> {
  try {
    const blocks = Array.from(root.querySelectorAll<HTMLElement>("pre:not(.code-gutter) code:not([data-hl])"));
    if (!blocks.length) return;
    const hljs = await loadHljs();
    for (const el of blocks) {
      if (el.hasAttribute("data-hl") || !el.isConnected) continue;
      el.setAttribute("data-hl", "");
      if (!hljs) continue;
      if ((el.textContent ?? "").length > MAX_CHARS) continue;
      const lang = /(?:^|\s)language-(\S+)/.exec(el.className)?.[1];
      // unknown / missing language → leave plain (no auto-detect guessing)
      if (!lang || !hljs.getLanguage(lang)) continue;
      try {
        hljs.highlightElement(el);
      } catch {
        /* leave the block plain */
      }
    }
  } catch {
    /* highlighting is best-effort */
  }
}
