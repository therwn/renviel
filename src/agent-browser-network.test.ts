import { describe, expect, it } from "vitest";
import { CONSOLE_SCRIPT, NETWORK_READ_SCRIPT } from "./lib/console-script";

// The two scripts as agent_browser.rs sends them (between their markers),
// run against a stand-in page: a window with fetch, XHR and resource timing.
const body = (s: string, open: string, close: string) =>
  s.slice(s.indexOf(open) + open.length, s.indexOf(close));
const KEEP = body(
  CONSOLE_SCRIPT,
  "/*<renviel-console>*/",
  "/*</renviel-console>*/",
);
const READ = body(
  NETWORK_READ_SCRIPT,
  "/*<renviel-network-read>*/",
  "/*</renviel-network-read>*/",
);

interface Entry {
  seq: number;
  method: string;
  url: string;
  type: string;
  status: number | string | null;
}

function page(href = "http://localhost:5173/app") {
  const location = { href, protocol: "http:", hostname: "localhost" };
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const answers: ((r: unknown) => void)[] = [];
  const failures: ((e: unknown) => void)[] = [];
  const observers: ((list: { getEntries: () => unknown[] }) => void)[] = [];
  class FakeXHR {
    status = 0;
    statusText = "";
    private on: Record<string, (() => void)[]> = {};
    open(_method?: string, _url?: string) {}
    send() {}
    addEventListener(type: string, f: () => void) {
      (this.on[type] ??= []).push(f);
    }
    fire(type: string, status = 0) {
      this.status = status;
      for (const f of this.on[type] ?? []) f();
    }
  }
  class FakeObserver {
    constructor(private cb: (list: { getEntries: () => unknown[] }) => void) {}
    observe() {
      observers.push(this.cb);
    }
  }
  const win: Record<string, unknown> = {
    addEventListener: (type: string, f: (e: unknown) => void) =>
      (listeners[type] ??= []).push(f),
    fetch: () =>
      new Promise((resolve, reject) => {
        answers.push(resolve);
        failures.push(reject);
      }),
  };
  const run = (src: string) =>
    new Function(
      "window",
      "location",
      "XMLHttpRequest",
      "PerformanceObserver",
      "console",
      `return (${src})`,
    )(win, location, FakeXHR, FakeObserver, {
      log() {},
      warn() {},
      error() {},
      info() {},
      debug() {},
    });
  run(KEEP)("K");
  const read = (since = 0, sincePage = "", failed = false) =>
    JSON.parse(run(READ)("K", since, sincePage, failed)) as {
      entries: Entry[];
      seq: number;
      page: string;
      reloaded: boolean;
      url: string;
    };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    win,
    read,
    answers,
    failures,
    observers,
    listeners,
    settle,
    FakeXHR,
  };
}

describe("the agent's view of a page's requests", () => {
  it("keeps fetch and XHR with method and status, and what the page loaded otherwise", async () => {
    const p = page();
    const fetch = p.win.fetch as (
      u: string,
      init?: { method: string },
    ) => Promise<unknown>;
    void fetch("/api/user?token=s3cret");
    void fetch("http://localhost:5173/api/login", { method: "post" });
    expect(p.read().entries.map((e) => [e.method, e.url, e.status])).toEqual([
      ["GET", "http://localhost:5173/api/user?token=s3cret", null],
      ["POST", "http://localhost:5173/api/login", null],
    ]);
    p.answers[0]({ status: 200 });
    p.answers[1]({ status: 401, statusText: "Unauthorized" });
    await p.settle();
    // the page's XHR: the class whose prototype the script wrapped
    const xhr = new p.FakeXHR();
    xhr.open("put", "/api/save");
    xhr.send();
    xhr.fire("load", 500);
    // the page itself and a script come from timing; fetch / XHR there are skipped
    // (one observer per entry type: the test hands both kinds to the first)
    expect(p.observers.length).toBe(2);
    p.observers[0]({
      getEntries: () => [
        {
          entryType: "navigation",
          name: "http://localhost:5173/app",
          responseStatus: 200,
          duration: 40,
        },
        {
          entryType: "resource",
          initiatorType: "script",
          name: "http://localhost:5173/main.js",
          responseStatus: 404,
          duration: 5,
        },
        {
          entryType: "resource",
          initiatorType: "fetch",
          name: "http://localhost:5173/api/user",
          responseStatus: 200,
          duration: 5,
        },
      ],
    });
    const all = p.read();
    expect(all.entries.map((e) => [e.type, e.method, e.status])).toEqual([
      ["fetch", "GET", 200],
      ["fetch", "POST", 401],
      ["xhr", "PUT", 500],
      ["document", "GET", 200],
      ["script", "GET", 404],
    ]);
    expect(all.url).toBe("http://localhost:5173/app");
    // nothing of a body or a header is kept
    expect(Object.keys(all.entries[0]).sort()).toEqual([
      "method",
      "ms",
      "seq",
      "status",
      "t",
      "type",
      "url",
    ]);
    // failed only: 401, 500, 404
    expect(p.read(0, "", true).entries.map((e) => e.status)).toEqual([
      401, 500, 404,
    ]);
    // since: only what came after
    expect(p.read(3, all.page).entries.map((e) => e.seq)).toEqual([4, 5]);
    expect(p.read(3, "otherload").reloaded).toBe(true);
  });

  it("keeps a resource whose status the engine doesn't give as finished, and one row per failed element", () => {
    const p = page();
    // WebKit's timing has no responseStatus (2026-12-07 probe): 0 = finished, unknown
    p.observers[1]({ getEntries: () => [{ entryType: "resource", initiatorType: "link", name: "/app.css", duration: 2 }] });
    // the error event first (WebKit), then the timing entry: one row
    for (const f of p.listeners.error ?? []) f({ target: { nodeType: 1, localName: "img", src: "http://localhost:5173/a.png" } });
    p.observers[1]({ getEntries: () => [{ entryType: "resource", initiatorType: "img", name: "http://localhost:5173/a.png", duration: 4 }] });
    // the timing entry first, then the error event: one row too
    p.observers[1]({ getEntries: () => [{ entryType: "resource", initiatorType: "img", name: "http://localhost:5173/b.png", duration: 4 }] });
    for (const f of p.listeners.error ?? []) f({ target: { nodeType: 1, localName: "img", src: "http://localhost:5173/b.png" } });
    expect(p.read().entries.map((e) => [e.url, e.status])).toEqual([
      ["http://localhost:5173/app.css", 0],
      ["http://localhost:5173/a.png", "failed"],
      ["http://localhost:5173/b.png", "failed"],
    ]);
    expect(p.read(0, "", true).entries.length).toBe(2);
  });

  it("marks requests that got no answer and elements that failed to load", async () => {
    const p = page();
    void (p.win.fetch as (u: string) => Promise<unknown>)("/down").catch(
      () => {},
    );
    void (p.win.fetch as (u: string) => Promise<unknown>)("/stopped").catch(
      () => {},
    );
    p.failures[0](new TypeError("Load failed"));
    p.failures[1](Object.assign(new Error("aborted"), { name: "AbortError" }));
    await p.settle();
    for (const f of p.listeners.error ?? [])
      f({
        target: {
          nodeType: 1,
          localName: "img",
          src: "http://localhost:5173/logo.png",
        },
      });
    expect(p.read(0, "", true).entries.map((e) => [e.type, e.status])).toEqual([
      ["fetch", "failed"],
      ["fetch", "aborted"],
      ["img", "failed"],
    ]);
  });

  it("says when the page has no record of its own", () => {
    const location = { href: "http://localhost:1/" };
    const out = new Function("window", "location", `return (${READ})`)(
      {},
      location,
    )("K", 0, "", false);
    expect(JSON.parse(out)).toEqual({
      missing: true,
      url: "http://localhost:1/",
    });
  });
});
