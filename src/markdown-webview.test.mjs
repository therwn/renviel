import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// (plain JavaScript: the app's tsconfig has no Node types)
// renderMarkdown in the real engine: DOMPurify and the code blocks need a DOM,
// and their cost is the engine's (scripts/markdown-webview). Opt-in, macOS
// only, timed on the machine it runs on: RV_WEBKIT=1 npx vitest run
// src/markdown-webview.test.mjs. The page calibrates the machine first, as the
// app does, so the budgets are this machine's. On the dev Mac (M3 Pro, scale
// 1) every text below ended by its deadline (renderBudget: 30 ms + 2 ms a
// KB) + ~10 ms, the costliest ordinary ones (95 KB of a dense table or a
// 4-deep list) took 60-85 ms, and inserting any result took at most ~130 ms
// (32,000 paragraphs); before the 2026-12-02 caps the costly ones took up to
// 1.4 s (33,000 `<x>`), and `~` paths rendered plain.
const run = process.platform === "darwin" && process.env.RV_WEBKIT === "1";

// HTML-heavy markdown whose tags must all render as HTML (a cap of 500 `<`
// of any kind turned them into literal tags)
const HTML_HEAVY = /Dependabot|<kbd>|guide|README|details and br|unclosed/;

describe.skipIf(!run)("markdown in WKWebView", () => {
  /** @type {{ reference: number[], scale: number, dropped: string[], differs: string[], rows: { kind: string, name: string, ms: number, budget: number, plain: boolean, escaped: boolean, insert: number }[], layout: { name: string, width: number, ms: number, plain: boolean }[] }} */
  let result;
  const load = () => (result ??= JSON.parse(execFileSync(process.execPath, ["scripts/markdown-webview/run.mjs"], { encoding: "utf8", maxBuffer: 1 << 24 })));

  it("renders ordinary long answers as markdown and ends every text near its deadline", () => {
    const { rows, reference, scale } = load();
    console.log(`reference ${reference.join(" ")} ms, scale ${scale}`);
    console.log(
      rows
        .map((r) => `${r.kind.padEnd(9)} ${String(r.ms).padStart(6)} / ${String(Math.round(r.budget)).padStart(5)} ms ${r.plain ? "plain" : "md   "} ${r.escaped ? "esc" : "   "} insert ${String(r.insert).padStart(6)} ms ${r.name}`)
        .join("\n"),
    );
    for (const r of rows) {
      // a margin for the unchecked steps (one tokenizer call, the html parse)
      expect(r.ms, r.name).toBeLessThan(r.budget + 40);
      // and what the chat does with the result (unchecked, after it): the
      // most is marked's own 32,000 paragraphs (~130 ms); a nesting or a
      // wrapping the model missed costs more (220-430 ms in the final
      // review's payloads, 1.0 s for a stray `<b>` before 32,000 paragraphs
      // in the third)
      expect(r.insert, r.name).toBeLessThan(170 * scale);
      if (r.kind === "ordinary") {
        expect(r.plain, r.name).toBe(false);
        if (HTML_HEAVY.test(r.name)) expect(r.escaped, r.name).toBe(false);
        // and far from it: a slower machine renders them too
        expect(r.ms, r.name).toBeLessThan(r.budget / 2);
      }
    }
  }, 300_000);

  it("keeps the text's width inside many quotes and lists", () => {
    const { layout } = load();
    console.log(layout.map((r) => `${String(r.width).padStart(4)} px ${String(r.ms).padStart(6)} ms ${r.plain ? "plain" : "md   "} ${r.name}`).join("\n"));
    for (const r of layout) {
      expect(r.plain, r.name).toBe(false);
      // 720 px, less six levels of indentation (33 px a quote, 20 a list)
      expect(r.width, r.name).toBeGreaterThan(500);
    }
  }, 300_000);

  it("counts only what DOMPurify removes, and moves what it keeps as DOMPurify does", () => {
    const { dropped, differs } = load();
    // every element KEPT_TAGS passes uncounted is one DOMPurify keeps
    expect(dropped).toEqual([]);
    // the app's hook (hoistContent) gives what DOMPurify alone gives
    expect(differs).toEqual([]);
  }, 300_000);
});
