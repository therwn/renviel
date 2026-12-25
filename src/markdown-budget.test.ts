import { describe, expect, it, vi } from "vitest";
import purifySrc from "../node_modules/dompurify/dist/purify.es.mjs?raw";
import {
  CALIBRATION_MS,
  calibrate,
  calibrationText,
  DEFAULT_SCALE,
  DROPS_CONTENT,
  HOIST_FROM,
  hoistContent,
  type HoistNode,
  KEPT_TAGS,
  MAX_SCALE,
  MD_LIMITS,
  markdownRisk,
  PURIFY_CFG,
  renderBudget,
  renderMarkdown,
  renderMarkdownLive,
  scaleFor,
  withBudget,
} from "./lib/markdown";

// (its own file: calibrate changes the module's scale for what runs after)
describe("the render budget on a slower machine", () => {
  it("scales by how much slower the reference text renders, 1 to MAX_SCALE", () => {
    // the dev Mac's budget left a Windows laptop 3-5 times slower no margin:
    // the densest long answers reached the deadline and stayed plain
    expect(CALIBRATION_MS).toBeGreaterThan(0);
    expect(scaleFor(CALIBRATION_MS / 2)).toBe(1);
    expect(scaleFor(3 * CALIBRATION_MS)).toBeCloseTo(3);
    expect(scaleFor(100 * CALIBRATION_MS)).toBe(MAX_SCALE);
    expect(renderBudget(95_000)).toBe(renderBudget(95_000, DEFAULT_SCALE));
    // only the best run counts, ever: a cold JIT or a busy moment doesn't
    // raise it, a warmer round lowers it
    expect(calibrate([5 * CALIBRATION_MS, 3 * CALIBRATION_MS, 4 * CALIBRATION_MS])).toBeCloseTo(3);
    expect(calibrate([10 * CALIBRATION_MS])).toBeCloseTo(3);
    expect(renderBudget(95_000)).toBeCloseTo(3 * renderBudget(95_000, 1));
    expect(calibrate([1.5 * CALIBRATION_MS])).toBeCloseTo(1.5);
    expect(calibrate([CALIBRATION_MS / 3])).toBe(1);
    // the reference is an ordinary answer the guard lets through
    expect(calibrationText().length).toBeGreaterThan(10_000);
    expect(withBudget(() => markdownRisk(calibrationText()), Infinity)).toBeNull();
    expect(MAX_SCALE * renderBudget(MD_LIMITS.chars, 1)).toBeLessThan(1000);
  });
});

describe("a streaming answer that reaches its deadline", () => {
  it("gets null, not plain text, and nothing is cached or marked for a retry", () => {
    const text = "live text\n".repeat(200);
    const clock = vi.spyOn(performance, "now");
    try {
      // the guard's scans reach the deadline at their 64th line
      clock.mockReturnValueOnce(0).mockReturnValue(1e12);
      expect(renderMarkdownLive(text)).toBeNull();
      // nothing was cached: the next draw renders again (it reads the clock)
      clock.mockReset();
      clock.mockReturnValueOnce(0).mockReturnValue(1e12);
      expect(renderMarkdownLive(text)).toBeNull();
      expect(clock.mock.calls.length).toBeGreaterThan(1);
      // the finished answer's render still falls back to plain
      clock.mockReset();
      clock.mockReturnValueOnce(0).mockReturnValue(1e12);
      expect(renderMarkdown(text)).toMatch(/^<div class="md-plain">/);
    } finally {
      clock.mockRestore();
    }
    // and in time, live gets html (here plain: no DOM for DOMPurify in Node)
    expect(renderMarkdownLive("in time")).toEqual(expect.any(String));
  });
});

/** a stand-in element for hoistContent */
class El implements HoistNode {
  nodeType = 1;
  namespaceURI: string | null = "http://www.w3.org/1999/xhtml";
  parentNode: El | null = null;
  kids: El[] = [];
  ownerDocument = { createDocumentFragment: () => new El("#fragment") };
  constructor(
    public name: string,
    public element = true,
  ) {}
  get firstChild(): El | null {
    return this.kids[0] ?? null;
  }
  get firstElementChild(): El | null {
    return this.kids.find((k) => k.element) ?? null;
  }
  get nextSibling(): El | null {
    const p = this.parentNode;
    return p ? (p.kids[p.kids.indexOf(this) + 1] ?? null) : null;
  }
  get childNodes() {
    return this.kids;
  }
  appendChild(n: El) {
    n.parentNode?.kids.splice(n.parentNode.kids.indexOf(n), 1);
    this.kids.push(n);
    n.parentNode = this;
  }
  insertBefore(n: El, ref: El | null) {
    const moved = n.name === "#fragment" ? [...n.kids] : [n];
    for (const m of moved) m.parentNode?.kids.splice(m.parentNode.kids.indexOf(m), 1);
    this.kids.splice(ref ? this.kids.indexOf(ref) : this.kids.length, 0, ...moved);
    for (const m of moved) m.parentNode = this;
  }
}

describe("DOMPurify's hoisting, done in one pass", () => {
  const allowed: Record<string, boolean> = { p: true, div: true, form: true };
  const tree = (tag: string, kids: number, element = true) => {
    const root = new El("body");
    const node = new El(tag);
    root.appendChild(node);
    for (let i = 0; i < kids; i++) node.appendChild(new El(`k${i}`, element || i === 0));
    root.appendChild(new El("after"));
    return { root, node };
  };

  it("moves a removed element's many children right after it, in order", () => {
    // DOMPurify moved them one by one, reading a live NodeList by index:
    // squared in WebKit (an unknown element or a `<form>` around 13,000
    // paragraphs: 1.5 s)
    for (const tag of ["x", "form", "foo-bar"]) {
      const { root, node } = tree(tag, HOIST_FROM);
      expect(hoistContent(node, tag, allowed), tag).toBe(true);
      expect(node.kids).toEqual([]);
      expect(root.kids.map((k) => k.name)).toEqual([tag, ...Array.from({ length: HOIST_FROM }, (_, i) => `k${i}`), "after"]);
    }
  });

  it("leaves to DOMPurify what it keeps, drops whole, or keeps few children of", () => {
    const left = (tag: string, kids = HOIST_FROM, element = true, ns?: string | null) => {
      const { node } = tree(tag, kids, element);
      if (ns !== undefined) node.namespaceURI = ns;
      return !hoistContent(node, tag, allowed) && node.kids.length === kids;
    };
    expect(left("div")).toBe(true); // kept
    expect(left("x", HOIST_FROM - 1)).toBe(true); // cheap there
    for (const tag of ["template", "noscript", "svg", "style", "title", "textarea", "xmp", "iframe"]) expect(left(tag), tag).toBe(true);
    // no element in it: DOMPurify may drop it whole (markup-like text)
    const { node } = tree("x", HOIST_FROM, false);
    node.kids.forEach((k) => (k.element = false));
    expect(hoistContent(node, "x", allowed)).toBe(false);
    // not HTML (DOMPurify checks the namespace)
    expect(left("x", HOIST_FROM, true, "http://www.w3.org/2000/svg")).toBe(true);
  });

  // DOMPurify's own lists, from the version installed
  const list = (name: string) => {
    const at = purifySrc.indexOf(name);
    expect(at, name).toBeGreaterThan(0);
    const body = purifySrc.slice(purifySrc.indexOf("[", at), purifySrc.indexOf("]", at));
    return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };

  it("never hoists what DOMPurify drops with its content (checked against its source)", () => {
    for (const name of ["DEFAULT_FORBID_CONTENTS = addToSet({}, [", "LITERAL_TEXT_ELEMENTS = freeze(addToSet({}, [", "ESCAPABLE_TEXT_ELEMENTS = freeze(addToSet({}, [", "VOID_ELEMENTS = freeze(addToSet({}, ["]) {
      const missing = list(name).filter((t) => !DROPS_CONTENT.has(t));
      expect(missing, name).toEqual([]);
    }
    // and the hook still runs before the checks that remove an element
    // whole, and before the hoisting it takes over
    const sanitize = purifySrc.slice(purifySrc.indexOf("const _sanitizeElements = function"));
    const hook = sanitize.indexOf("hooks.uponSanitizeElement");
    expect(hook).toBeGreaterThan(0);
    expect(sanitize.indexOf("_isUnsafeNode(currentNode")).toBeGreaterThan(hook);
    expect(sanitize.indexOf("_sanitizeDisallowedNode(currentNode")).toBeGreaterThan(hook);
    expect(purifySrc).toContain("KEEP_CONTENT && !FORBID_CONTENTS[tagName]");
  });

  it("lets through uncounted only elements DOMPurify keeps", () => {
    const html = list("const html$1 = freeze([");
    const forbidden = new Set(PURIFY_CFG.FORBID_TAGS);
    expect([...KEPT_TAGS].filter((t) => !html.includes(t) || forbidden.has(t))).toEqual([]);
  });
});
