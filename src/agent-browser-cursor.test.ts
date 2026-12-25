// The agent's browser and the person watching it: the
// cursor drawn in the page before an action (PREP_JS), the counter of the
// person's own clicks and keys that tells their take-over (TOUCH_JS), the
// toolbar's chip, the claim token of App's agent-open path, and the chat rows.
import { describe, expect, it, vi } from "vitest";
import agentBrowser from "../src-tauri/src/agent_browser.rs?raw";
import browserRs from "../src-tauri/src/browser.rs?raw";
import browserView from "./components/BrowserView.tsx?raw";
import appTsx from "./App.tsx?raw";
import { nextTarget } from "./lib/browser";
import { renvielPhrase } from "./lib/tool-label";
import { t as tr, type I18nKey } from "./i18n";

const rustConst = (name: string) => {
  const head = `const ${name}: &str = r##"`;
  const start = agentBrowser.indexOf(head) + head.length;
  return agentBrowser.slice(start, agentBrowser.indexOf('"##;', start));
};
const PREP_JS = rustConst("PREP_JS");
const TOUCH_JS = rustConst("TOUCH_JS");

const LOOK = { theme: "light", reduce: false, click: "Clicking", type: "Typing", press: "Pressing" };

type Rect = { left: number; top: number; width: number; height: number };
function element(tag: string, o: Partial<Record<string, unknown>> & { rect?: Rect; attrs?: Record<string, string> } = {}) {
  const attrs = o.attrs ?? {};
  const rect = o.rect ?? { left: 100, top: 200, width: 80, height: 20 };
  let scrolled = 0;
  return {
    tagName: tag,
    isConnected: true,
    type: "",
    value: "",
    innerText: "",
    isContentEditable: false,
    labels: null as null | { innerText: string }[],
    ...o,
    getAttribute: (k: string) => attrs[k] ?? null,
    getBoundingClientRect: () => rect,
    scrollIntoView: () => void scrolled++,
    get scrolled() {
      return scrolled;
    },
  };
}

// runs PREP_JS as the page would, with a stand-in cursor API that records
// what it was sent and glides when it was already on screen
function prep(a: Record<string, unknown>, el: unknown, opts: { href?: string; hosts?: string[]; shown?: boolean; reduce?: boolean } = {}) {
  const u = new URL(opts.href ?? "http://localhost:5173/form");
  const sent: Record<string, unknown>[] = [];
  let installs = 0;
  const api = {
    state: () => ({ x: 0, y: 0, gliding: sent.length > 0 && !!opts.shown, reduce: !!opts.reduce }),
    send: (ev: Record<string, unknown>) => void sent.push(ev),
    math: { glideMs: (d: number) => Math.min(450, Math.max(160, 120 + d * 0.5)) },
  };
  const install = () => {
    installs++;
    return api;
  };
  const doc = { body: {}, documentElement: {}, activeElement: el ?? {} };
  const fn = new Function("location", "window", "document", "URL", `return (${PREP_JS})`)(
    { protocol: u.protocol, hostname: u.hostname, pathname: u.pathname, href: u.href },
    { K: [el] },
    doc,
    URL
  ) as (key: string, a: unknown, hosts: string[], look: unknown, install: () => unknown) => string;
  const answer = JSON.parse(fn("K", a, opts.hosts ?? ["localhost"], { ...LOOK, reduce: !!opts.reduce }, install));
  return { answer, sent, installs };
}

describe("the agent cursor before a browser action", () => {
  it("draws nothing in a document of a host Renviel didn't check", () => {
    const r = prep({ kind: "click", ref: 0 }, element("BUTTON"), { href: "https://bank.example/", hosts: ["localhost"] });
    expect(r.answer).toEqual({ error: "moved", url: "https://bank.example/" });
    expect(r.installs).toBe(0);
  });
  it("goes to the middle of the element with its name, and waits for the glide and the press", () => {
    const btn = element("BUTTON", { innerText: "Save  changes" });
    const r = prep({ kind: "click", ref: 0 }, btn, { shown: true });
    expect(btn.scrolled).toBe(1);
    expect(r.sent[0]).toMatchObject({ type: "click", x: 140, y: 210, label: "Clicking · Save changes", theme: "light", reduce: false });
    // the glide over √(140² + 210²) ≈ 252 px (246 ms), then the 100 ms press
    expect(r.answer).toEqual({ ok: true, wait: 346 });
  });
  it("doesn't wait where nothing moves (the first appearance, reduced motion)", () => {
    expect(prep({ kind: "click", ref: 0 }, element("BUTTON", { innerText: "Go" })).answer.wait).toBe(100);
    expect(prep({ kind: "click", ref: 0 }, element("BUTTON", { innerText: "Go" }), { reduce: true }).answer.wait).toBe(0);
  });
  it("outlines a field and shows the text typed, cut short, never what the field held", () => {
    const email = element("INPUT", { type: "email", value: "old@secret.example", labels: [{ innerText: "Email" }] });
    const r = prep({ kind: "type", ref: 0, text: "jane.doe@example.com is typed here" }, email);
    expect(r.sent[0]).toMatchObject({ type: "type", rect: { x: 100, y: 200, w: 80, h: 20 } });
    expect(r.sent[0].label).toBe("Typing · Email · “jane.doe@example.…”");
    expect(JSON.stringify(r.sent)).not.toContain("old@secret");
  });
  it("hides the text in a field that looks secret, and refuses a password field before drawing", () => {
    const card = element("INPUT", { type: "text", attrs: { autocomplete: "cc-number", placeholder: "Card number" } });
    expect(prep({ kind: "type", ref: 0, text: "4111111111111111" }, card).sent[0].label).toBe("Typing · Card number");
    const otp = element("INPUT", { type: "text", attrs: { name: "otp" } });
    expect(prep({ kind: "type", ref: 0, text: "123456" }, otp).sent[0].label).toBe("Typing · otp");
    const pw = element("INPUT", { type: "password" });
    const r = prep({ kind: "type", ref: 0, text: "hunter2" }, pw);
    expect(r.answer).toEqual({ error: "password" });
    expect(r.installs).toBe(0);
  });
  it("names the key pressed, at the focused element", () => {
    const r = prep({ kind: "press", key: "Enter" }, element("INPUT", { type: "search", attrs: { placeholder: "Search" } }));
    expect(r.sent[0]).toMatchObject({ type: "type", label: "Pressing · Enter" });
  });
  it("says a gone element is stale before drawing", () => {
    const r = prep({ kind: "click", ref: 0 }, element("BUTTON", { isConnected: false }));
    expect(r.answer).toEqual({ error: "stale" });
    expect(r.installs).toBe(0);
  });
});

describe("the person's own input in the page", () => {
  function page() {
    const listeners: Record<string, ((e: { isTrusted: boolean }) => void)[]> = {};
    const win: Record<string, unknown> = {};
    const ET = {
      prototype: {
        addEventListener(this: unknown, type: string, fn: (e: { isTrusted: boolean }) => void) {
          (listeners[type] ??= []).push(fn);
        },
      },
    };
    new Function("window", "EventTarget", "Object", `(${TOUCH_JS})("K")`)(win, ET, Object);
    const fire = (type: string, isTrusted: boolean) => listeners[type]?.forEach((f) => f({ isTrusted }));
    return { win, fire };
  }
  // the time of the last real click or key, not a count: a document that
  // committed between two reads, or one the back/forward cache restored with
  // its old clicks, isn't taken for the person's input (2026-12-08)
  it("keeps the time of the last real click or key (the agent's are script events)", () => {
    vi.useFakeTimers({ now: 1_000 });
    try {
      const { win, fire } = page();
      expect(win.K).toBe(0);
      vi.setSystemTime(2_000);
      fire("pointerdown", false);
      fire("keydown", false);
      expect(win.K).toBe(0);
      fire("pointerdown", true);
      expect(win.K).toBe(2_000);
      vi.setSystemTime(3_500);
      fire("keydown", true);
      expect(win.K).toBe(3_500);
    } finally {
      vi.useRealTimers();
    }
  });
  it("can't be rewritten by the page, nor its clock", () => {
    const { win, fire } = page();
    const real = Date.now;
    Date.now = () => 7;
    try {
      fire("pointerdown", true);
    } finally {
      Date.now = real;
    }
    expect(win.K).toBeGreaterThan(7);
    expect(() => Object.defineProperty(win, "K", { value: 0 })).toThrow();
    expect(win.K).toBeGreaterThan(7);
  });
});

describe("the agent's chip in the browser toolbar", () => {
  // the chip said "this session's agent" for another
  // session's, whose pane stayed open across a switch of the same profile
  it("tells this session's agent from another session's", () => {
    expect(browserView).toContain("const agentHere = ownedHere && owner?.session === sessionId;");
    expect(browserView).toContain('{agentHere ? t("agentBrowser.owned") : t("agentBrowser.other")}');
    // and goes with the pane
    expect(browserView).toMatch(/r\.kind === "released" && label\)[\s\S]{0,120}setOwner\(\(o\) => \(o\?\.label === label \? null : o\)\)/);
  });
  // one height per row (ui-chrome.md), and a narrow
  // toolbar keeps the host readable in every state
  it("keeps one 28px height and leaves the host room when narrow", () => {
    const busyChip = browserView.slice(browserView.indexOf("{busy && ("), browserView.indexOf("the host is the only sign"));
    expect(busyChip).toContain('className="flex h-7 min-w-0 items-center');
    expect(busyChip.match(/size="sm"/g)).toHaveLength(2);
    expect(busyChip).not.toMatch(/size="xs"|size-2\.5|variant="outline"/);
    expect(busyChip.match(/<span className="sr-only @\[30rem\]\/bar:not-sr-only">/g)).toHaveLength(2);
    expect(busyChip.match(/@max-\[30rem\]\/bar:w-7 @max-\[30rem\]\/bar:px-0/g)).toHaveLength(2);
    const idleChip = browserView.slice(browserView.indexOf("{ownedHere && !busy && ("), browserView.indexOf("{busy && ("));
    expect(idleChip).toContain('<span className="sr-only @[30rem]/bar:not-sr-only">');
  });
  it("says the agent is using the page with Stop, and that the person took it over", () => {
    expect(browserView).toContain("const busy = agentHere && use?.label === pane && use.session === sessionId ? use : null;");
    expect(browserView).toContain("onClick={() => void api.stopTurn(busy.session).catch(() => {})}");
    expect(browserView).toContain("onClick={() => void api.browserAgentHandBack(busy.label).catch(() => {})}");
    expect(browserView).toMatch(/busy\.taken \? t\("agentBrowser\.tookOver"\) : t\("agentBrowser\.using"\)/);
    // asked while the agent uses it, not after the person took it
    expect(browserView).toContain("const watched = busy && !busy.taken ? pane : null;");
  });
  it("tells the backend the session on screen and the cursor's look", () => {
    expect(browserView).toMatch(/api\.browserAgentView\(pane, sessionId, look\)[\s\S]{0,80}\[pane, sessionId, resolved, reduce, t\]/);
  });
});

describe("the claim token of an agent's page", () => {
  // a pane created for the same address while an agent
  // waited became the agent's, whoever opened it
  it("goes from the agent's open request to the pane made for it, and nowhere else", () => {
    expect(appTsx).toContain("setBrowserUrl((cur) => nextTarget(cur, url, r.claim));");
    expect(appTsx).toContain("claim={browserUrl.claim ?? null}");
    expect(browserView).toContain("restart ? null : claimRef.current");
    expect(browserRs).toContain("crate::agent_browser::claim(&label, claim.as_deref(), &claimed);");
    // a link the person clicks drops it
    const agent = nextTarget(null, "http://localhost:5173/", "tok");
    expect(agent).toEqual({ url: "http://localhost:5173/", n: 1, claim: "tok" });
    expect(nextTarget(agent, "http://localhost:5173/")).toEqual({ url: "http://localhost:5173/", n: 2 });
  });
});

describe("the browser tools' chat rows", () => {
  for (const lang of ["en", "tr"] as const) {
    const t = (k: I18nKey, v?: Record<string, string | number>) => tr(lang, k, v);
    it(`name the page, the element and the key (${lang})`, () => {
      const open = renvielPhrase("browser_open", '{"url":"http://localhost:5173/settings?tab=1"}', t);
      expect(open).toBe(t("agentTools.stage.browserOpen", { host: "localhost:5173" }));
      expect(open).toContain("localhost:5173");
      expect(renvielPhrase("browser_open", "", t)).toBe(t("agentTools.stage.browserOpenAny"));
      expect(renvielPhrase("browser_snapshot", "{}", t)).toBe(t("agentTools.stage.browserSnapshot"));
      expect(renvielPhrase("browser_click", '{"ref":12}', t)).toContain("12");
      expect(renvielPhrase("browser_click", "", t)).toBe(t("agentTools.stage.browserClickAny"));
      // the element, never the text (a one-time code the page's cursor hides)
      const typed = renvielPhrase("browser_type", '{"ref":3,"text":"483920","submit":true}', t);
      expect(typed).toBe(t("agentTools.stage.browserType", { ref: 3 }));
      expect(typed).not.toContain("483920");
      expect(renvielPhrase("browser_type", '{"text":"x"}', t)).toBe(t("agentTools.stage.browserTypeAny"));
      expect(renvielPhrase("browser_press", '{"key":"Enter"}', t)).toContain("Enter");
      expect(renvielPhrase("browser_press", "", t)).toBe(t("agentTools.stage.browserPressAny"));
    });
  }
});
