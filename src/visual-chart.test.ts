import { describe, expect, it } from "vitest";
import chartJs from "../src-tauri/src/visual_chart.js?raw";
import visualsRs from "../src-tauri/src/visuals.rs?raw";

// the chart helper every visual gets
type Rv = {
  fmt: (v: unknown, kind?: string | ((v: number) => string), o?: object) => string;
  scale: (d0: number, d1: number, r0: number, r1: number) => ((x: number) => number) & { ticks: (n?: number) => number[] };
  color: (i: number) => string;
};
const load = (lang: string): Rv => {
  const window: Record<string, unknown> = { addEventListener: () => {} };
  const document = { documentElement: { lang } };
  new Function("window", "document", "navigator", chartJs)(window, document, { language: lang });
  return window.rv as Rv;
};

describe("the chart helper", () => {
  it("formats numbers in the chat's language", () => {
    const tr = load("tr");
    expect(tr.fmt(0.256, "pct")).toMatch(/%25,6|25,6/);
    expect(tr.fmt(1500, "dur")).toMatch(/1,5/);
    expect(tr.fmt(2048, "bytes")).toMatch(/2/);
    expect(load("en").fmt(1234.5)).toBe("1,234.5");
    expect(tr.fmt(7, (v: number) => `<${v}>`)).toBe("<7>");
  });

  it("makes nice scales and cycles ten series colours", () => {
    const rv = load("en");
    const s = rv.scale(0, 97, 100, 0);
    expect(s(0)).toBe(100);
    expect(s.ticks(5)).toEqual([0, 20, 40, 60, 80]);
    expect(rv.color(0)).toBe("var(--rv-s1)");
    expect(rv.color(10)).toBe("var(--rv-s1)");
    expect(rv.color(9)).toBe("var(--rv-s10)");
  });

  it("is loaded with every visual and described to the agent", () => {
    expect(visualsRs).toContain('const CHART: &str = include_str!("visual_chart.js");');
    expect(visualsRs).toContain("<script>{CHART}</script>");
    expect(visualsRs).toContain("rv.bar(el, {data");
    expect(visualsRs).toContain("--rv-s10:");
  });
});

import { themeVars } from "./lib/visuals";
// the kit's new parts and the theme message's motion flag
describe("the visual kit", () => {
  it("has tabs, meter, note, steps, timeline, details and kbd, and stops motion on request", () => {
    for (const part of [".rv-tabs", ".rv-meter", ".rv-note", ".rv-steps", ".rv-timeline", "details>summary", "kbd{", "prefers-reduced-motion:reduce", ":root.rv-still"]) {
      expect(visualsRs).toContain(part);
    }
    expect(visualsRs).toContain('r.classList.toggle("rv-still",!!d.reducedMotion)');
    const fakeDoc = { documentElement: { lang: "tr", classList: { contains: () => true } } } as unknown as Document;
    const g = globalThis as unknown as { getComputedStyle?: unknown; matchMedia?: unknown };
    const keep = [g.getComputedStyle, g.matchMedia];
    g.getComputedStyle = () => ({ getPropertyValue: () => "" });
    g.matchMedia = () => ({ matches: true });
    try {
      expect(themeVars(fakeDoc)).toMatchObject({ lang: "tr", reducedMotion: true, dark: true });
    } finally {
      [g.getComputedStyle, g.matchMedia] = keep;
    }
  });
});

import kitCss from "../src-tauri/src/visuals.rs?raw";
// 2026-11-30 (owner): the visuals redrawn — motion, twelve more kinds, bugs fixed
describe("the chart helper, redrawn", () => {
  it("has the new kinds and the count-up, and tells the agent about each", () => {
    const rv = load("tr") as unknown as Record<string, unknown>;
    for (const k of ["bar", "hbar", "line", "area", "scatter", "pie", "donut", "heatmap", "calendar", "histogram", "waterfall", "funnel", "radar", "treemap", "gantt", "gauge", "rings", "sparkline", "count"]) {
      expect(typeof rv[k], k).toBe("function");
      if (k !== "donut") expect(visualsRs, k).toContain(`rv.${k}`);
    }
  });

  it("animates in once and on new data, never on a resize, and stops for reduced motion", () => {
    expect(chartJs).toContain('var cls=still()?"":first?"rv-in":mode==="upd"?"rv-upd":"";');
    expect(chartJs).toMatch(/requestAnimationFrame\(function\(\)\{draw\(\)\}\)/);
    // only "from" keyframes: a stopped animation leaves the chart drawn
    expect(kitCss).toContain("@keyframes rv-grow{from{transform:scaleY(0)}}");
    expect(kitCss).toContain("@keyframes rv-fill{from{stroke-dasharray:0 1}}");
    expect(kitCss).not.toMatch(/\.rv-in \.rv-line[^{]*\{[^}]*stroke-dashoffset/);
    expect(kitCss).toContain(":root.rv-still *,:root.rv-still *::before,:root.rv-still *::after{animation:none!important;transition:none!important}");
  });

  it("fixes the old faults: one tooltip, a sparkline on its own range, bounded dot sizes, a frame that can shrink", () => {
    // the browser's own <title> tooltip showed beside ours
    expect(chartJs).not.toContain('mk("title"');
    expect(chartJs).toContain("lo=Math.min.apply(null,vs.length?vs:[0])");
    expect(chartJs).toContain("var rad=o.size?4+12*sv[i]/smax:5");
    // flips to the left of the point near the edge, then clamps
    expect(chartJs).toContain("if(left+ow>W-4)left=x-14-ow;left=Math.max(4,Math.min(left,W-ow-4))");
    // the document's scrollHeight never goes below the frame: the body's height is sent
    expect(visualsRs).toContain("var h=Math.ceil(b?b.getBoundingClientRect().height:document.documentElement.scrollHeight);");
  });
});

// 2026-11-30, round two (owner): spacing faults fixed, more kinds, cleaner charts
describe("the visuals, round two", () => {
  it("has the newer kinds, each named to the agent", () => {
    const rv = load("en") as unknown as Record<string, unknown>;
    for (const k of ["combo", "boxplot", "dumbbell", "bullet", "table", "tree", "flow"]) {
      expect(typeof rv[k], k).toBe("function");
      expect(visualsRs, k).toContain(`rv.${k}(el`);
    }
    for (const opt of ["percent", "labels", "stacked, head"]) expect(visualsRs).toContain(opt);
  });

  it("measures the room it lays out: tick labels, name columns, label clashes, edge labels", () => {
    expect(chartJs).toContain("l:Math.max(30,Math.ceil(Math.max.apply(null,tl.map(function(x){return tw(x)}).concat([0])))+14)");
    expect(chartJs).toContain("every=Math.max(1,Math.ceil(labels.length*(lw+14)/Math.max(1,w-P.l-P.r)))");
    expect(chartJs).toContain("var nameCol=function(names,w,frac)");
    expect(chartJs).toContain('return text.length>max?text.slice(0,Math.max(1,max-1))+"…":text');
    expect(chartJs).toMatch(/placed\.some\(function\(b\)\{return box\[0\]<b\[2\]/);
    // loops in a flow go round the outside, never through the boxes
    expect(chartJs).toContain("var up=a[1]+bh/2<=Hn/2,yy=up?4:Hn-4");
    // a count keeps its decimals (0.0024 as a percent is 0.24 %)
    expect(chartJs).toContain('var dec=Math.min(3,(String(+(o.format==="pct"?end*100:end).toFixed(6)).split(".")[1]||"").length)');
  });

  it("keeps the kit's insides even: no top margin on a card's first child, labelled controls spaced, tables aligned", () => {
    expect(visualsRs).toContain("body>:first-child,.rv-card>:first-child,.rv-stack>:first-child,details>:first-child+*{margin-top:0}");
    expect(visualsRs).toContain(".rv-card>h3,.rv-card>h2{margin:0 0 10px}");
    expect(visualsRs).toContain("label:has(>input[type=range]),label:has(>select)");
    expect(visualsRs).toContain("th:first-child,td:first-child{padding-left:0}");
    // the hover shadow went: the frame's edge clipped it
    expect(visualsRs).not.toContain(".rv-card:hover{border-color:color-mix(in srgb,var(--rv-fg) 16%,transparent);box-shadow");
  });
});

// Round three (2026-11-30): parts morph on new data,
// a headline rolls over bar and line charts, numbers roll like a drum.
describe("the visuals, round three", () => {
  it("rolls a number digit by digit, keeps it readable, and rolls on when the attribute changes", () => {
    expect(typeof (load("en") as unknown as Record<string, unknown>).roll).toBe("function");
    // a column of 0-9 per digit, turned to its place; the whole value for a screen reader
    expect(chartJs).toContain('for(var dd=0;dd<10;dd++)el("span",null,strip,String(dd))');
    expect(chartJs).toContain('el("span","rv-sr",e,s)');
    expect(chartJs).toContain('attributeFilter:["data-rv-roll"]');
    expect(visualsRs).toContain(".rv-dgs{display:flex;flex-direction:column;transition:transform .9s");
    expect(visualsRs).toContain('data-rv-roll="1234"');
  });

  it("puts a headline and reference lines over bar and line charts, walked from the keyboard", () => {
    expect(chartJs).toContain("var headline=function(h,svg,o,vs,fmt)");
    expect(chartJs).toContain("var hl=headline(h,svg,o,vs,fmt)");
    expect(chartJs).toContain("var hl=headline(h,svg,o,vs,o.format)");
    expect(chartJs).toContain('(/^tr/i.test(lang())?"Ort.":"Avg")');
    // a narrow chart keeps its plot: the reference labels go inside
    expect(chartJs).toContain("refs.inside=r>w*.22");
    expect(chartJs).toContain('if(k==="ArrowRight"||k==="ArrowDown")');
    expect(chartJs).toContain('else if(k==="Escape"){cur=-1;clear();return}');
    expect((chartJs.match(/scrub\(h,d\.length,show,clear\)/g) || []).length).toBe(3);
  });

  it("morphs keyed parts from where they were, lines of another length too, arcs by their angles", () => {
    expect(chartJs).toContain("var morph=function(old,svg,prev)");
    expect(chartJs).toContain("var prev=mode===\"upd\"&&!still()?h.querySelector(\":scope>svg\"):null,old=prev?snap(prev):null");
    expect(chartJs).toContain("var yAt=function(op,x)");
    expect(chartJs).toContain('"data-arc":[cx,cy,R,r0,a1,b1]');
    expect(chartJs).toContain("update:function(data,more)");
    // a bar is no wider than 32 px: a wide chat gets room between bars
    expect(chartJs).toContain("gw=Math.min(bw*.64,stacked||ks.length<2?32:ks.length*22)");
    // the crosshair glides; an svg has no offsetTop (the donut's middle fell under it)
    expect(chartJs).toContain('guide.style.transform="translate("');
    expect(chartJs).not.toContain("svg.offsetTop");
    expect(visualsRs).toContain(".rv-m{animation:none!important}");
    expect(visualsRs).toContain(".rv-slice.rv-act{transform:translate(var(--dx,0),var(--dy,0))}");
    // the donut's label style doesn't reach the digits rolling in its middle
    expect(visualsRs).toContain(".rv-dc>span{");
    expect(visualsRs).not.toContain(".rv-dc span{");
    expect(visualsRs).toContain("@keyframes rv-roll-in{from{");
    for (const s of ["head: {label", "`avg: true`", "`ref: {value, label}`", "rv.roll(el, 1234, {format})", "update(data, {head})"]) expect(visualsRs, s).toContain(s);
  });
});
