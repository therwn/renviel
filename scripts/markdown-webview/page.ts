// The page run.mjs loads: renderMarkdown (guard, marked, DOMPurify, code
// blocks) timed on each text of cases.ts, in the engine that loads it, and
// its result inserted into a message (the chat's own .msg-body rules: run.mjs
// copies them from src/styles.css); then the nested texts of cases.ts laid
// out; the machine timed on the reference text as the app times it
// (calibrate); and KEPT_TAGS checked against DOMPurify.
import DOMPurify from "dompurify";
import { calibrate, KEPT_TAGS, PURIFY_CFG, PURIFY_KEPT, purifyHtml, renderBudget, renderMarkdown, timeReference } from "../../src/lib/markdown";
import { hostile, nested, ordinary } from "./cases";

/** `html` in a 720px message: how long the insertion and layout take, ms */
const insert = (html: string, keep?: (box: HTMLElement) => void) => {
  const box = document.createElement("div");
  box.className = "msg-body";
  box.style.width = "720px";
  document.body.append(box);
  const t0 = performance.now();
  box.innerHTML = html;
  void box.offsetHeight;
  const ms = performance.now() - t0;
  keep?.(box);
  box.remove();
  return Math.round(ms * 10) / 10;
};
const plain = (html: string) => html.startsWith('<div class="md-plain">');

// the app has rendered plenty before a big message comes: warm the JIT
for (let i = 0; i < 3; i++) for (const [, text] of ordinary) renderMarkdown(`${text} ${i}`);
// the machine, as the app measures it (a warm-up run, then the best of the rest)
const reference = Array.from({ length: 6 }, () => Math.round(timeReference() * 100) / 100);
const scale = calibrate(reference);
const rows: { kind: string; name: string; ms: number; budget: number; plain: boolean; escaped: boolean; insert: number }[] = [];
for (const [kind, list] of [["ordinary", ordinary], ["hostile", hostile]] as const) {
  for (const [name, text] of list) {
    const t0 = performance.now();
    const html = renderMarkdown(text);
    const ms = performance.now() - t0;
    rows.push({
      kind,
      name,
      ms: Math.round(ms * 10) / 10,
      budget: renderBudget(text.length),
      plain: plain(html),
      // a tag the agent wrote that renders as text
      escaped: html.includes("&lt;"),
      insert: insert(html),
    });
  }
}
// how wide the innermost text is laid out in a 720px message, and how long
// the insertion and layout take
const layout: { name: string; width: number; ms: number; plain: boolean }[] = [];
for (const [name, text] of nested) {
  const html = renderMarkdown(text);
  let width = 0;
  const ms = insert(html, (box) => {
    const leaves = box.querySelectorAll("p, li");
    width = leaves.length ? leaves[leaves.length - 1].getBoundingClientRect().width : box.getBoundingClientRect().width;
  });
  layout.push({ name, width: Math.round(width), ms, plain: plain(html) });
}
// every element KEPT_TAGS lets pass uncounted is one DOMPurify keeps
const purify = DOMPurify(window);
const TABLE =
  "<table><caption>x</caption><colgroup><col></colgroup><thead><tr><th>x</th></tr></thead><tbody><tr><td>x</td></tr></tbody><tfoot><tr><td>x</td></tr></tfoot></table>";
const inTable = new Set(["table", "caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td"]);
// (and every one PURIFY_KEPT says wraps a block: `<html>`, `<head>`,
// `<body>` the parser itself drops in body)
const dropped = [...new Set([...KEPT_TAGS, ...PURIFY_KEPT])].filter((tag) => {
  if (tag === "html" || tag === "head" || tag === "body") return false;
  const frag = purify.sanitize(inTable.has(tag) ? TABLE : `<${tag}>x</${tag}>`, { ...PURIFY_CFG, RETURN_DOM_FRAGMENT: true });
  return !frag.querySelector(tag);
});
// the app's sanitizer (its hook moves a removed element's many children out
// itself) gives what DOMPurify alone gives
const many = (tag: string, kid: string) => `<${tag}>${kid.repeat(40)}</${tag}>`;
const samples = [
  many("x", "<p>a</p>"),
  many("form", "<div>b<i>c</i></div>"),
  many("label", "t<span>u</span>"),
  many("foo-bar", "<x><p>a</p></x>"),
  `<div>${many("x", "<p>a</p>")}tail</div>`,
  many("noscript", "<p>a</p>"),
  many("template", "<p>a</p>"),
  many("svg", "<p>a</p>"),
  many("select", "<option>a</option>"),
  many("x", "a<!-- c -->"),
  many("button", '<a href="javascript:alert(1)">x</a><img src=x onerror=alert(1)>'),
  `<table>${many("x", "<tr><td>a</td></tr>")}</table>`,
];
const alone = DOMPurify(window);
const differs = samples.filter((html) => purifyHtml(html) !== alone.sanitize(html, { ...PURIFY_CFG }));
const out = JSON.stringify({ engine: navigator.userAgent, reference, scale, rows, layout, dropped, differs });
(window as unknown as { __out: string }).__out = out;
