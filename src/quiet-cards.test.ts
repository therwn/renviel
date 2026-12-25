// Cards, dialogs and toasts are quiet (owner, 2026-12-22): one neutral
// surface, the colour in a small dot beside the status, in the two faces and
// in an error's icon; a dialog's buttons have the cards' pill shape.
import { describe, expect, it } from "vitest";
import css from "./styles.css?raw";
import dialogSrc from "./components/ui/dialog.tsx?raw";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { CardHeader, StatusBadge, type StatusTone } from "./components/AgentCard";
import { NoteLine } from "./components/NoteLine";

const sources = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const src = (name: string) => sources[`./components/${name}.tsx`];
const TINT = /\b(?:bg|border|text)-(?:warn|ok|destructive|info)\b/;

describe("a card's status", () => {
  it("is a dot in the tone and a word in the quiet colour, a spinner while busy", () => {
    const dot: Record<StatusTone, string> = { amber: "bg-warn-dot", red: "bg-destructive", green: "bg-ok", neutral: "bg-muted-foreground/60" };
    for (const [tone, cls] of Object.entries(dot) as [StatusTone, string][]) {
      const html = renderToStaticMarkup(createElement(StatusBadge, { tone, children: "Status" }));
      expect(html, tone).toContain(`size-1.5 shrink-0 rounded-full ${cls}`);
      expect(html, tone).toMatch(/^<span class="[^"]*text-muted-foreground"/);
      expect(html, tone).not.toMatch(/\bborder\b|text-(warn|ok|destructive|info)/);
    }
    const busy = renderToStaticMarkup(createElement(StatusBadge, { busy: true, children: "Sending…" }));
    expect(busy).toContain("animate-spin");
    expect(busy).not.toContain("bg-warn-dot");
  });

  it("is the only colour: the icon tile and the surfaces have none", () => {
    expect(renderToStaticMarkup(createElement(CardHeader, { icon: "i", title: "Title" }))).not.toMatch(TINT);
    for (const f of ["Suggestion", "DeployCard", "FolderTrustCard", "QuestionCard", "brief-ui"]) {
      expect(src(f), f).not.toMatch(TINT);
      expect(src(f), f).not.toMatch(/gradient|color-mix/);
    }
    expect(src("ChatExtras")).not.toContain("duoCard");
    // a run, a workflow, a check, a branch folder: the same dot on the pages
    for (const f of ["AutomationsSection", "ScheduledPage", "TasksPanel", "IssueQueueSection", "WorktreesSettings", "Compare"]) {
      expect(src(f), f).toContain("<StatusBadge");
      expect(src(f), f).not.toMatch(/bg-(?:ok|warn|destructive)\/1\d text-/);
    }
  });

  it("has an orange of its own on the light theme, away from the red", () => {
    expect(css.match(/--warn-dot:/g)).toHaveLength(2);
    expect(css).toContain("--color-warn-dot: var(--warn-dot);");
  });
});

describe("warnings and errors in words", () => {
  it("carry the tone on the icon, not on the sentence", () => {
    const html = renderToStaticMarkup(createElement(NoteLine, { tone: "bad", children: "It failed" }));
    expect(html).toMatch(/<svg[^>]*text-destructive/);
    expect(html).toMatch(/<span class="[^"]*">It failed<\/span>/);
    expect(html).not.toMatch(/<(div|span) class="[^"]*text-(destructive|warn)/);
    // no dialog says a whole line in orange or red
    for (const [f, s] of Object.entries(sources)) {
      if (!/<DialogContent/.test(s) || /\/(Chat|Sidebar|PrPanel|EditorView|BrowserView|Compare)\.tsx$/.test(f)) continue;
      expect(s, f).not.toMatch(/<(?:p|div|span)[^>]*className="[^"]*\btext-(?:warn|destructive)\b/);
    }
  });

  it("a toast keeps a colour for an error alone", () => {
    expect(css).toContain('.rv-toast[data-type="error"] .rv-toast-icon { color: var(--destructive); }');
    expect(css).not.toMatch(/\.rv-toast\[data-type="(warning|success)"\]/);
  });
});

describe("a dialog", () => {
  it("has the cards' corners and pill buttons, whatever size a button names", () => {
    expect(dialogSrc).toMatch(/rounded-2xl border p-6[^"]*\[&_\[data-slot=button\]\]:rounded-full/);
    for (const c of ["h-8", "px-3.5", "text-label"]) expect(dialogSrc).toContain(`[&_[data-slot=button]]:${c}`);
  });

  it("puts its buttons in DialogFooter, Cancel as the soft pill", () => {
    for (const [f, s] of Object.entries(sources)) {
      if (!/<DialogContent/.test(s)) continue;
      expect(s, f).not.toMatch(/<div className="flex (?:items-center )?justify-(?:end|between)[^"]*border-t border-border px-5 py-3">\s*<Button/);
      for (const m of s.matchAll(/<Button([^>]*(?:=>[^>]*)*)>\s*\{t\("(?:ws\.common|project|check\.dialog|cliGate|browser\.profile)\.cancel"\)\}/g))
        expect(m[1], f).toContain('variant="secondary"');
    }
  });
});
