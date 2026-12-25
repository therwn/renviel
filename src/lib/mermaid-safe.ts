// A Mermaid file from a cloned repository (or an agent) is third-party text.
// Checked 2026-11-26 in Chromium: with only `securityLevel:
// "strict"` and DOMPurify's SVG profile, a `.mmd` made the app fetch remote
// URLs as soon as it was opened (a `%%{init: {'themeCSS': …url(http://…)}}%%`
// directive, an `<img>` in an HTML label that Mermaid measures while it
// renders) and kept a `click` link. So: directives can't change the settings
// that load anything, labels are SVG text (no HTML to measure), and the drawn
// SVG keeps no link, image or remote `url()`. Since 2026-12-02 Mermaid also
// draws in a frame of its own whose CSP loads nothing (lib/mermaid-frame.ts):
// other features still fetched while it drew in the app's document.

import DOMPurify from "dompurify";

/** settings a `%%{init}%%` directive may not change (Mermaid's own defaults
 *  first) */
export const MERMAID_SECURE = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "themeCSS",
  "themeVariables",
  "fontFamily",
  "altFontFamily",
  "htmlLabels",
  "flowchart",
  "darkMode",
  "look",
];

/** what `mermaid.initialize` gets */
export function mermaidConfig(dark: boolean) {
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    theme: (dark ? "dark" : "default") as "dark" | "default",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    // a diagram that fails leaves nothing behind in the frame; the viewer
    // shows the error itself
    suppressErrorRendering: true,
    secure: MERMAID_SECURE,
  };
}

/** The drawing frame's own CSP, on top of the app's: Mermaid's script (from
 *  the app), inline styles (it writes them), `data:` pictures and fonts —
 *  nothing remote. */
export const MERMAID_FRAME_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

/** DOMPurify's settings for the drawn SVG: no link, no image, no HTML island */
export const MERMAID_PURIFY = {
  USE_PROFILES: { svg: true, svgFilters: true },
  FORBID_TAGS: ["a", "image", "foreignObject", "script"],
};

/** CSS that loads a file: `url(…)` other than a reference inside the SVG
 *  (`url(#id)`), `image-set(…)` (its strings are addresses), `@import`,
 *  `@font-face`. Run until nothing changes: a removal must not join the
 *  pieces of a new one (`u@import a;rl(…)`). */
function dropLoads(css: string): string {
  for (;;) {
    const next = css
      .replace(/url\(\s*(?!['"]?#)[^)]*\)/gi, "none")
      .replace(/(?:-webkit-)?image-set\(/gi, "none(")
      .replace(/@import[^;]*;?/gi, "")
      .replace(/@font-face\s*\{[^}]*\}/gi, "");
    if (next === css) return css;
    css = next;
  }
}

/** CSS escapes read the way CSS reads them (`\75 rl(` is `url(`), until none
 *  is left */
function unescapeCss(css: string): string {
  for (;;) {
    const next = css.replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|([^\r\n\f0-9a-f]))/gi, (_, hex: string | undefined, ch: string | undefined) => {
      if (ch !== undefined) return ch;
      const cp = parseInt(hex!, 16);
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : "�";
    });
    if (next === css) return css;
    css = next;
  }
}

/** One CSS text (a `<style>`'s text, one attribute's value) with nothing in
 *  it that loads a file. Escapes that spell a loading construct are undone
 *  first, so the scrub sees what the engine would. */
export function scrubCss(css: string): string {
  if (!css.includes("\\")) return dropLoads(css);
  const plain = unescapeCss(css).replace(/\\/g, "");
  return dropLoads(plain) === plain ? css : dropLoads(plain);
}

/** The DOMPurify hooks of cleanMermaidSvg (DOM-free, for the tests): the scrub
 *  runs on one attribute value or one `<style>`'s text at a time, so it can
 *  never reach across a tag or a quote. */
export function scrubAttribute(data: { attrValue: string }): void {
  data.attrValue = scrubCss(data.attrValue);
}
export function scrubStyleElement(node: { nodeName: string; textContent: string | null }): void {
  if (node.nodeName.toLowerCase() === "style") node.textContent = scrubCss(node.textContent ?? "");
}

let purifier: ReturnType<typeof DOMPurify> | null = null;

/** The drawn SVG as the viewer shows it: DOMPurify's own serialization with
 *  MERMAID_PURIFY, the CSS scrubbed inside the sanitizer. Before 2026-12-02 a
 *  regex ran over the serialized string afterwards, and a `url(` in one
 *  element's text could cut through tags and quotes to a `)` in a later
 *  attribute (a gantt task id), turning attribute text into markup. */
export function cleanMermaidSvg(svg: string): string {
  if (!purifier) {
    // own instance: these hooks touch no other DOMPurify user
    purifier = DOMPurify(window);
    purifier.addHook("uponSanitizeElement", (node) => scrubStyleElement(node as unknown as { nodeName: string; textContent: string | null }));
    purifier.addHook("uponSanitizeAttribute", (_node, data) => scrubAttribute(data));
  }
  return purifier.sanitize(svg, MERMAID_PURIFY) as unknown as string;
}
