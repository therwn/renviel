// The agent cursor (lib/agent-cursor.ts, lib/agent-cursor-draw.ts): its maths,
// that the installer survives `String()` (no free names but the browser's
// standard globals, plain JS between the markers), that it never takes a
// pointer event, that reduced motion skips the glide, the theme colours, and
// hide / idle / remove. No DOM library here: a small fake DOM stands in, run
// behind a `with` scope that records every free name the installer reads.
import { describe, expect, it } from "vitest";
import drawSource from "./lib/agent-cursor-draw.ts?raw";
import {
  AGENT_CURSOR_COLORS,
  AGENT_CURSOR_SCRIPT,
  agentCursorScript,
  curveControl,
  curvePoint,
  easeOut,
  glideMs,
  glidePath,
  installAgentCursor,
  type AgentCursorApi,
} from "./lib/agent-cursor";

// ---- a fake DOM, only what the installer uses ----

class FakeSheet {
  text = "";
  replaceSync(t: string) {
    this.text = t;
  }
}

class FakeStyle {
  props: Record<string, string> = {};
  prio: Record<string, string> = {};
  transform = "";
  opacity = "";
  setProperty(k: string, v: string, p = "") {
    this.props[k] = v;
    this.prio[k] = p;
  }
}

class FakeEl {
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  style = new FakeStyle();
  text = "";
  shadow: FakeEl | null = null;
  shadowMode = "";
  adoptedStyleSheets: FakeSheet[] = [];
  clientWidth = 0;
  clientHeight = 0;
  offsetWidth = 100;
  root = false;
  [k: symbol]: unknown;
  constructor(
    public tag: string,
    public ns = "",
  ) {}
  setAttribute(k: string, v: string) {
    this.attrs[k] = String(v);
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  appendChild(c: FakeEl) {
    c.parentNode?.removeChild(c);
    this.children.push(c);
    c.parentNode = this;
    return c;
  }
  removeChild(c: FakeEl) {
    this.children = this.children.filter((x) => x !== c);
    c.parentNode = null;
    return c;
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  get isConnected(): boolean {
    let n: FakeEl | null = this;
    while (n) {
      if (n.root) return true;
      n = n.parentNode;
    }
    return false;
  }
  set textContent(t: string) {
    this.text = t;
  }
  get textContent() {
    return this.text;
  }
  get classList() {
    const get = () => (this.attrs.class ?? "").split(/\s+/).filter(Boolean);
    return {
      contains: (c: string) => get().includes(c),
      toggle: (c: string, on?: boolean) => {
        const has = get().includes(c);
        const want = on === undefined ? !has : on;
        const rest = get().filter((x) => x !== c);
        this.attrs.class = (want ? [...rest, c] : rest).join(" ");
        return want;
      },
    };
  }
  attachShadow(o: { mode: string }) {
    this.shadowMode = o.mode;
    this.shadow = new FakeEl("#shadow");
    this.shadow.parentNode = null;
    return this.shadow;
  }
  matches() {
    return false;
  }
  /** every element under this one, shadow trees included */
  all(): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      out.push(n);
      if (n.shadow) walk(n.shadow);
      n.children.forEach(walk);
    };
    walk(this);
    return out;
  }
}

const STANDARD = new Set([
  "document",
  "window",
  "Symbol",
  "Reflect",
  "Math",
  "Object",
  "String",
  "isFinite",
  "Date",
  "performance",
  "requestAnimationFrame",
  "setTimeout",
  "clearTimeout",
  "matchMedia",
  "CSSStyleSheet",
  "undefined",
]);

/** A world for the installer: a fake DOM, a clock, frames and timers it controls, and the names it read. */
function world(opts: { dark?: boolean; reduce?: boolean } = {}) {
  let clock = 1000;
  let frames: ((t: number) => void)[] = [];
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const html = new FakeEl("html");
  html.root = true;
  const doc = {
    documentElement: html,
    createElement: (t: string) => new FakeEl(t),
    createElementNS: (ns: string, t: string) => new FakeEl(t, ns),
  };
  const win: Record<string | symbol, unknown> = { innerWidth: 1200, innerHeight: 800 };
  const fakes: Record<string, unknown> = {
    document: doc,
    window: win,
    performance: { now: () => clock },
    requestAnimationFrame: (f: (t: number) => void) => {
      frames.push(f);
      return frames.length;
    },
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.push({ at: clock + ms, fn, id });
      return id;
    },
    clearTimeout: (id: number) => {
      timers = timers.filter((t) => t.id !== id);
    },
    matchMedia: (q: string) => ({ matches: q.includes("dark") ? !!opts.dark : q.includes("reduced-motion") ? !!opts.reduce : false }),
    CSSStyleSheet: FakeSheet,
  };
  const seen = new Set<string>();
  const scope = new Proxy(
    {},
    {
      has: (_t, k) => {
        if (typeof k === "string") seen.add(k);
        return true;
      },
      get: (_t, k) => {
        if (k === Symbol.unscopables) return undefined;
        if (typeof k === "string" && k in fakes) return fakes[k];
        return (globalThis as Record<string | symbol, unknown>)[k];
      },
    },
  );
  /** evaluates an expression (the installer's text) inside the world */
  const run = (expr: string): unknown => new Function("scope", `with (scope) { return (${expr}); }`)(scope);
  /** advances the clock by `ms`, running frames every 16 ms and due timers */
  const tick = (ms: number) => {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 16);
      const f = frames;
      frames = [];
      f.forEach((fn) => fn(clock));
      const due = timers.filter((t) => t.at <= clock);
      timers = timers.filter((t) => t.at > clock);
      due.forEach((t) => t.fn());
    }
  };
  return { html, win, run, tick, seen, pending: () => frames.length };
}

const KEY = Symbol.for("renviel.agentCursor");
const marked = (() => {
  const a = drawSource.indexOf("/*<renviel-agent-cursor>*/");
  const b = drawSource.indexOf("/*</renviel-agent-cursor>*/");
  return drawSource.slice(a + "/*<renviel-agent-cursor>*/".length, b).trim();
})();

const hostOf = (w: ReturnType<typeof world>, parent: FakeEl = w.html) => parent.children.find((c) => c.tag === "renviel-agent-cursor");
const cssOf = (host: FakeEl) => host.shadow!.adoptedStyleSheets[0].text;

/** every event type once, so every path that names a global runs */
function drive(api: AgentCursorApi, w: ReturnType<typeof world>) {
  api.send({ type: "move", x: 10, y: 10, label: "Move · Title", theme: "light" });
  api.send({ type: "click", x: 300, y: 200, label: "Clicking · Save" });
  w.tick(800);
  api.send({ type: "type", rect: { x: 40, y: 40, w: 200, h: 30 }, label: "Typing · Email" });
  w.tick(600);
  api.send({ type: "rest" });
  api.send({ type: "swipe", x: 100, y: 400, to: { x: 100, y: 100 }, label: "Swipe · Feed" });
  w.tick(1200);
  api.send({ type: "click", x: 50, y: 50, reduce: true });
  api.send({ type: "swipe", x: 60, y: 60, to: { x: 200, y: 60 } });
  w.tick(800);
  api.send({ type: "hide", fade: true });
  w.tick(400);
  api.send({ type: "move", x: 5, y: 5, theme: "dark", reduce: false });
  api.send({ type: "hide" });
  w.tick(11000);
}

describe("agent cursor maths", () => {
  it("glides 160-450 ms by distance", () => {
    expect(glideMs(0)).toBe(160);
    expect(glideMs(100)).toBe(170);
    expect(glideMs(300)).toBe(270);
    expect(glideMs(5000)).toBe(450);
  });

  it("eases out from 0 to 1, fast first", () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(-1)).toBe(0);
    expect(easeOut(2)).toBe(1);
    expect(easeOut(0.5)).toBeGreaterThan(0.5);
    for (let t = 0; t < 1; t += 0.05) expect(easeOut(t + 0.05)).toBeGreaterThanOrEqual(easeOut(t));
  });

  it("bends the path 12% of the distance sideways, upwards", () => {
    const a = { x: 0, y: 100 };
    const b = { x: 200, y: 100 };
    const c = curveControl(a, b);
    expect(c.x).toBeCloseTo(100);
    expect(c.y).toBeCloseTo(100 - 24);
    // the same bow going the other way
    expect(curveControl(b, a).y).toBeCloseTo(100 - 24);
    // perpendicular to the travel, |offset| = 0.12 · distance
    const d = { x: 30, y: 40 };
    const e = { x: 330, y: 440 };
    const k = curveControl(d, e);
    const mid = { x: 180, y: 240 };
    const off = { x: k.x - mid.x, y: k.y - mid.y };
    expect(off.x * (e.x - d.x) + off.y * (e.y - d.y)).toBeCloseTo(0);
    expect(Math.hypot(off.x, off.y)).toBeCloseTo(0.12 * 500);
  });

  it("starts and ends the curve on the two points", () => {
    const a = { x: 3, y: 4 };
    const b = { x: 90, y: -20 };
    const c = curveControl(a, b);
    expect(curvePoint(a, c, b, 0)).toEqual(a);
    expect(curvePoint(a, c, b, 1)).toEqual(b);
    const p = glidePath(a, b, 10);
    expect(p).toHaveLength(11);
    expect(p[0]).toEqual(a);
    expect(p[10].x).toBeCloseTo(b.x);
    expect(p[10].y).toBeCloseTo(b.y);
  });

  it("agrees with the installer's own copies", () => {
    const w = world();
    const api = w.run(marked) as (m?: unknown) => AgentCursorApi;
    const m = api().math;
    for (const d of [0, 10, 77, 400, 900]) expect(m.glideMs(d)).toBe(glideMs(d));
    for (const t of [0, 0.1, 0.33, 0.5, 0.9, 1]) expect(m.easeOut(t)).toBe(easeOut(t));
    const pairs = [
      [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      [{ x: 50, y: 300 }, { x: 10, y: 20 }],
      [{ x: 5, y: 5 }, { x: 5, y: 200 }],
    ];
    for (const [a, b] of pairs) {
      expect(m.control(a, b)).toEqual(curveControl(a, b));
      expect(m.curve(a, m.control(a, b), b, 0.4)).toEqual(curvePoint(a, curveControl(a, b), b, 0.4));
    }
  });
});

describe("the installer is self-contained", () => {
  it("is plain JavaScript between its markers (no TypeScript, no import)", () => {
    expect(marked.startsWith("function (mount)")).toBe(true);
    expect(() => new Function(`return (${marked});`)).not.toThrow();
    expect(marked).not.toMatch(/\bimport\b|\bexport\b|\brequire\(/);
  });

  for (const [name, text] of [
    ["the marked source", () => marked],
    ["String(installAgentCursor)", () => String(installAgentCursor)],
  ] as const)
    it(`reads no free name but standard globals: ${name}`, () => {
      const w = world();
      const install = w.run(text()) as (m?: unknown) => AgentCursorApi;
      drive(install(), w);
      const mount = new FakeEl("div");
      w.html.appendChild(mount);
      drive(install(mount), w);
      const extra = [...w.seen].filter((n) => !STANDARD.has(n));
      expect(extra).toEqual([]);
      // the scope did see the globals (so a stray name would show up above)
      expect(w.seen.has("document")).toBe(true);
      expect(w.seen.has("requestAnimationFrame")).toBe(true);
      // and an outside name does
      const probe = world();
      (probe.run("function () { return typeof someHelper; }") as () => string)();
      expect(probe.seen.has("someHelper")).toBe(true);
    });

  it("runs as the page script and as one event's script", () => {
    const w = world();
    const api = w.run(AGENT_CURSOR_SCRIPT) as AgentCursorApi;
    expect(typeof api.send).toBe("function");
    expect(w.win[KEY]).toBe(api);
    w.run(agentCursorScript({ type: "move", x: 40, y: 50, label: 'a "quoted" </script> label' }));
    expect(api.state()).toMatchObject({ visible: true, x: 40, y: 50, label: 'a "quoted" </script> label' });
  });
});

describe("agent cursor drawing", () => {
  const setup = (opts: { dark?: boolean; reduce?: boolean } = {}, mount = false) => {
    const w = world(opts);
    const install = w.run(marked) as (m?: unknown) => AgentCursorApi;
    let m: FakeEl | undefined;
    if (mount) {
      m = new FakeEl("div");
      m.clientWidth = 400;
      m.clientHeight = 300;
      w.html.appendChild(m);
    }
    const api = install(m);
    return { w, api, install, m };
  };

  it("never takes a pointer event, and sits over everything", () => {
    const { w, api } = setup();
    api.send({ type: "move", x: 10, y: 10, label: "Clicking · Save" });
    const host = hostOf(w)!;
    expect(host.style.props["pointer-events"]).toBe("none");
    expect(host.style.prio["pointer-events"]).toBe("important");
    expect(host.style.props.position).toBe("fixed");
    expect(host.style.props["z-index"]).toBe("2147483647");
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(host.shadowMode).toBe("closed");
    const css = cssOf(host);
    expect(css).toContain("*{pointer-events:none!important");
    expect(css).toMatch(/:host\{[^}]*pointer-events:none!important/);
    // nothing set through an inline style attribute (a page's CSP would block it)
    expect(host.all().some((n) => "style" in n.attrs)).toBe(false);
  });

  it("fills a mount instead of the page, coordinates relative to it", () => {
    const { w, api, m } = setup({}, true);
    api.send({ type: "move", x: 20, y: 30 });
    const host = hostOf(w, m)!;
    expect(host).toBeTruthy();
    expect(hostOf(w)).toBeUndefined();
    expect(host.style.props.position).toBe("absolute");
    expect(host.style.props["pointer-events"]).toBe("none");
    expect(m![KEY]).toBe(api);
    expect(w.win[KEY]).toBeUndefined();
  });

  it("installs once per page or mount", () => {
    const { w, api, install } = setup();
    expect(install()).toBe(api);
    expect(Object.keys(w.win)).not.toContain(KEY.toString());
    expect(Object.getOwnPropertyDescriptor(w.win, KEY)?.enumerable).toBe(false);
    api.remove();
    expect(w.win[KEY]).toBeUndefined();
    expect(install()).not.toBe(api);
  });

  it("glides on a curve, or (reduced motion) appears at the target", () => {
    const moving = setup({ reduce: false });
    moving.api.send({ type: "move", x: 0, y: 100 });
    moving.api.send({ type: "move", x: 300, y: 100 });
    expect(moving.api.state()).toMatchObject({ gliding: true, x: 0, y: 100 });
    moving.w.tick(100);
    const mid = moving.api.state();
    expect(mid.x).toBeGreaterThan(0);
    expect(mid.x).toBeLessThan(300);
    expect(mid.y).toBeLessThan(100); // bowed upwards
    moving.w.tick(400);
    expect(moving.api.state()).toMatchObject({ gliding: false, x: 300, y: 100 });

    const still = setup({ reduce: true });
    still.api.send({ type: "move", x: 0, y: 100 });
    still.api.send({ type: "move", x: 300, y: 100 });
    expect(still.api.state()).toMatchObject({ gliding: false, x: 300, y: 100, reduce: true });
    expect(still.w.pending()).toBe(0);
    // a click under reduced motion: no press, a still ring that only fades
    still.api.send({ type: "click", x: 40, y: 40 });
    expect(still.api.state()).toMatchObject({ x: 40, y: 40, scale: 1 });
    // the event's own flag wins over the OS setting
    const told = setup({ reduce: false });
    told.api.send({ type: "move", x: 0, y: 0 });
    told.api.send({ type: "move", x: 200, y: 200, reduce: true });
    expect(told.api.state()).toMatchObject({ gliding: false, x: 200, y: 200 });
  });

  it("presses on a click, then rings", () => {
    const { w, api } = setup();
    api.send({ type: "click", x: 50, y: 60 });
    expect(api.state().scale).toBe(0.85);
    w.tick(120);
    expect(api.state().scale).toBe(1);
    const host = hostOf(w)!;
    const ringDots = () => host.all().filter((n) => n.tag === "circle" && n.parentNode?.tag === "g" && n.parentNode.parentNode?.attrs.class === "fx");
    expect(ringDots()).toHaveLength(8);
    w.tick(500);
    expect(ringDots()).toHaveLength(0);
  });

  it("outlines the field while typing, until the next step", () => {
    const { w, api } = setup();
    api.send({ type: "type", rect: { x: 40, y: 50, w: 200, h: 30 }, label: "Typing · Email" });
    // the cursor goes to the field's left middle
    expect(api.state()).toMatchObject({ x: 50, y: 65 });
    const host = hostOf(w)!;
    const boxes = () => host.all().filter((n) => n.tag === "rect");
    expect(boxes().map((b) => b.attrs.class)).toEqual(["box halo", "box ink"]);
    expect(cssOf(host)).toMatch(/\.box\.ink\{[^}]*stroke-dasharray:0 5\.5/);
    api.send({ type: "rest" });
    w.tick(300);
    expect(boxes()).toHaveLength(0);
  });

  it("leaves a trail of dots on a swipe", () => {
    const { w, api } = setup();
    api.send({ type: "swipe", x: 100, y: 400, to: { x: 100, y: 100 } });
    w.tick(200);
    const host = hostOf(w)!;
    const trail = () => host.all().filter((n) => n.tag === "circle" && n.parentNode?.attrs.class === "fx");
    expect(trail().length).toBeGreaterThan(3);
    w.tick(2000);
    expect(api.state()).toMatchObject({ x: 100, y: 100 });
    expect(trail()).toHaveLength(0);
  });

  it("rests dimmed with the pill up, and keeps the last caption", () => {
    const { w, api } = setup();
    api.send({ type: "click", x: 10, y: 10, label: "Clicking · Save" });
    api.send({ type: "rest" });
    expect(api.state()).toMatchObject({ rest: true, opacity: 0.5, label: "Clicking · Save" });
    const host = hostOf(w)!;
    const layer = host.shadow!.children.find((n) => n.attrs.class?.startsWith("layer"))!;
    expect(layer.attrs.class).toContain("rest");
    api.send({ type: "move", x: 20, y: 20 });
    expect(api.state()).toMatchObject({ rest: false, opacity: 1, label: "" });
  });

  it("keeps the caption inside a narrow surface instead of cutting it at an edge", () => {
    // the Device panel is ~200 px wide: a caption flipped to the arrow's left ran past it
    const { api, m } = setup({ reduce: true }, true);
    const pillOf = () => m!.all().find((n) => (n.attrs.class ?? "").split(" ").includes("pill"))! as unknown as { style: Record<string, string> };
    api.send({ type: "move", x: 20, y: 30, label: "Typing · hello@example.com" });
    expect(pillOf().style.left).toBe("14px");
    // near the right edge it goes to the arrow's left (pill 100 px wide here)
    api.send({ type: "move", x: 350, y: 30, label: "Typing · hello@example.com" });
    expect(pillOf().style.left).toBe("-110px");
    // neither side fits: as far in as it goes, never past the edge
    m!.clientWidth = 120;
    api.send({ type: "move", x: 60, y: 30, label: "Typing · hello@example.com" });
    const left = parseFloat(pillOf().style.left);
    expect(60 + left).toBeGreaterThanOrEqual(4);
    expect(60 + left + 100).toBeLessThanOrEqual(120 - 4);
    expect(pillOf().style.maxWidth).toBe("112px");
  });

  it("keeps a caption short and as text", () => {
    const { w, api } = setup();
    api.send({ type: "move", x: 1, y: 1, label: `<b>${"x".repeat(100)}</b>` });
    const label = api.state().label;
    expect(label).toHaveLength(60);
    expect(label.endsWith("…")).toBe(true);
    const lbl = hostOf(w)!.all().find((n) => n.attrs.class === "lbl")!;
    expect(lbl.textContent).toBe(label);
    expect(lbl.children).toHaveLength(0);
  });

  it("draws in opaque theme colours, the outline in the opposite tone", () => {
    for (const side of ["dark", "light"] as const) {
      const c = AGENT_CURSOR_COLORS[side];
      for (const v of Object.values(c)) expect(v).toMatch(/^rgb\(\d+ \d+ \d+\)$/);
      const lum = (s: string) => s.match(/\d+/g)!.map(Number).reduce((a, b) => a + b, 0);
      // light dots with a dark edge on the dark theme, and the reverse
      if (side === "dark") expect(lum(c.dot)).toBeGreaterThan(lum(c.edge));
      else expect(lum(c.dot)).toBeLessThan(lum(c.edge));
    }
    const { w, api } = setup({ dark: true });
    api.send({ type: "move", x: 1, y: 1 });
    const host = hostOf(w)!;
    const css = cssOf(host);
    const D = AGENT_CURSOR_COLORS.dark;
    const L = AGENT_CURSOR_COLORS.light;
    expect(css).toContain(`--dot:${D.dot};--edge:${D.edge};--surface:${D.surface};--text:${D.text};--line:${D.line}`);
    expect(css).toContain(`.layer.light{--dot:${L.dot};--edge:${L.edge};--surface:${L.surface};--text:${L.text};--line:${L.line}}`);
    const layer = () => host.shadow!.children.find((n) => n.attrs.class?.startsWith("layer"))!;
    // the OS preference by default, then whatever the caller says
    expect(api.state().theme).toBe("dark");
    expect(layer().attrs.class).toContain("dark");
    api.send({ type: "move", x: 2, y: 2, theme: "light" });
    expect(layer().attrs.class).toContain("light");
    api.set({ theme: "dark" });
    expect(layer().attrs.class).toContain("dark");
  });

  it("goes at once on hide (for a screenshot), fades on hide {fade}", () => {
    const { w, api } = setup();
    api.send({ type: "move", x: 10, y: 10 });
    expect(hostOf(w)).toBeTruthy();
    api.send({ type: "hide" });
    expect(hostOf(w)).toBeUndefined();
    expect(api.state().visible).toBe(false);
    // back after the screenshot: it glides on from where it was
    api.send({ type: "move", x: 200, y: 10 });
    expect(hostOf(w)).toBeTruthy();
    expect(api.state().gliding).toBe(true);
    w.tick(600);
    api.send({ type: "hide", fade: true });
    expect(hostOf(w)).toBeTruthy();
    w.tick(300);
    expect(hostOf(w)).toBeUndefined();
    // after a turn's end it appears at its next target
    api.send({ type: "move", x: 50, y: 50 });
    expect(api.state()).toMatchObject({ gliding: false, x: 50, y: 50 });
  });

  it("hides itself after 10 s without an event", () => {
    const { w, api } = setup();
    api.send({ type: "click", x: 10, y: 10 });
    w.tick(9000);
    expect(hostOf(w)).toBeTruthy();
    api.send({ type: "rest" });
    w.tick(9000);
    expect(hostOf(w)).toBeTruthy();
    w.tick(1500);
    expect(hostOf(w)).toBeUndefined();
  });

  it("ignores what isn't an event", () => {
    const { w, api } = setup();
    api.send(null as never);
    api.send({ type: "jump" } as never);
    api.send({ type: "move", x: Number.NaN, y: 3 });
    expect(hostOf(w)).toBeUndefined();
    expect(api.state().visible).toBe(false);
  });
});
