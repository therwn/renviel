import { afterEach, describe, expect, it } from "vitest";
import { CONSOLE_SCRIPT, FRAMES_READ_SCRIPT } from "./lib/console-script";

// The frame list browser_screenshot checks (agent_browser.rs check_frames),
// as agent_browser.rs sends it, against a stand-in DOM: documents, frame
// elements and windows whose getters live on their prototypes like a
// browser's, so a page's later swaps can be played out.
const body = (s: string, open: string, close: string) => s.slice(s.indexOf(open) + open.length, s.indexOf(close));
const KEEP = body(CONSOLE_SCRIPT, "/*<renviel-console>*/", "/*</renviel-console>*/");
const READ = body(FRAMES_READ_SCRIPT, "/*<renviel-frames-read>*/", "/*</renviel-frames-read>*/");

class FakeNodeList {
  #items: unknown[];
  constructor(items: unknown[]) {
    this.#items = items;
    items.forEach((x, i) => Object.defineProperty(this, i, { value: x, enumerable: true }));
  }
  get length() {
    return this.#items.length;
  }
}
class FakeDocument {
  constructor(public elements: unknown[] = []) {}
  querySelectorAll() {
    return new FakeNodeList(this.elements);
  }
}
class FakeIFrame {
  constructor(
    private win: unknown,
    private url: string,
  ) {}
  get contentWindow() {
    return this.win;
  }
  get src() {
    return this.url;
  }
}
class FakeObject {
  constructor(
    private win: unknown,
    private url: string,
  ) {}
  get contentWindow() {
    return this.win;
  }
  get data() {
    return this.url;
  }
}
// a message between windows: delivered to the receiver's listeners in order,
// stoppable, its data behind a prototype getter like a browser's
class FakeEvent {
  stopped = false;
  stopImmediatePropagation() {
    this.stopped = true;
  }
}
class FakeMessageEvent extends FakeEvent {
  #data: unknown;
  constructor(data: unknown) {
    super();
    this.#data = data;
  }
  get data() {
    return this.#data;
  }
}
class FakeWindow {
  kids: FakeWindow[] = [];
  location: { href: string };
  document: FakeDocument | undefined;
  heard: ((e: FakeMessageEvent) => void)[] = [];
  addEventListener(type: string, fn: (e: FakeMessageEvent) => void) {
    if (type === "message") this.heard.push(fn);
  }
  postMessage(data: unknown) {
    const e = new FakeMessageEvent(data);
    for (const fn of [...this.heard]) {
      fn(e);
      if (e.stopped) break;
    }
  }
  constructor(href: string | null, doc?: FakeDocument) {
    // another origin: reading where it is throws, as in a browser
    this.location =
      href === null
        ? Object.defineProperty({} as { href: string }, "href", {
            get() {
              throw new Error("SecurityError");
            },
          })
        : { href };
    this.document = href === null ? undefined : doc;
    // the top window, as window.top: a page can't redefine it
    Object.defineProperty(this, "top", { value: this, writable: true });
  }
  get length() {
    return this.kids.length;
  }
  add(kid: FakeWindow) {
    Object.defineProperty(this, this.kids.length, { value: kid, configurable: false });
    this.kids.push(kid);
    return kid;
  }
}

// resource timing: what reports a frame's load even when no window lists it
class FakeEntry {
  constructor(
    private url: string,
    private kind: string,
  ) {}
  get name() {
    return this.url;
  }
}
class FakeResourceTiming extends FakeEntry {
  get initiatorType() {
    return (this as unknown as { kindOf: () => string }).kindOf();
  }
}
class FakeEntryList {
  constructor(private es: FakeEntry[]) {}
  getEntries() {
    return this.es;
  }
}

function world() {
  const top = new FakeWindow("http://localhost:5173/", new FakeDocument());
  const observers = new Map<FakeWindow, ((list: FakeEntryList) => void)[]>();
  // each window's console, as the engine made it
  const NATIVE = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
  const consoles = new Map<FakeWindow, Record<string, unknown>>();
  const consoleOf = (win: FakeWindow) => {
    if (!consoles.has(win)) consoles.set(win, { ...NATIVE });
    return consoles.get(win)!;
  };
  // the keeper (or a reader) as one window's document runs it
  const runIn = (win: FakeWindow, src: string) => {
    const mine: ((list: FakeEntryList) => void)[] = observers.get(win) ?? [];
    observers.set(win, mine);
    class FakeObserver {
      constructor(private cb: (list: FakeEntryList) => void) {}
      observe() {
        mine.push(this.cb);
      }
    }
    return new Function(
      "window",
      "location",
      "Document",
      "NodeList",
      "HTMLIFrameElement",
      "HTMLObjectElement",
      "PerformanceObserver",
      "PerformanceEntry",
      "PerformanceResourceTiming",
      "PerformanceObserverEntryList",
      "Event",
      "MessageEvent",
      "console",
      `return (${src})`,
    )(win, win.location, FakeDocument, FakeNodeList, FakeIFrame, FakeObject, FakeObserver, FakeEntry, FakeResourceTiming, FakeEntryList, FakeEvent, FakeMessageEvent, consoleOf(win));
  };
  runIn(top, KEEP)("K");
  // a frame's document under this top: its own view of itself (where it is
  // readable to it), with the keeper run at its start
  const child = (href: string) => {
    const self = new FakeWindow(href, new FakeDocument());
    Object.defineProperty(self, "top", { value: top });
    runIn(self, KEEP)("K");
    return self;
  };
  const read = () =>
    JSON.parse(runIn(top, READ)("K") as string) as {
      frames?: { href?: string; src?: string | null }[];
      loads?: string[];
      over?: boolean;
      error?: string;
      missing?: boolean;
    };
  // the engine reports loads to one window's observers (the request ring's too)
  const loadedIn = (win: FakeWindow, ...es: [string, string][]) => {
    const list = new FakeEntryList(
      es.map(([url, kind]) => Object.assign(new FakeResourceTiming(url, kind), { kindOf: () => kind })),
    );
    for (const cb of observers.get(win) ?? []) cb(list);
  };
  const loaded = (...es: [string, string][]) => loadedIn(top, ...es);
  return { top, read, loaded, loadedIn, child, consoleOf, NATIVE };
}

describe("the frames a picture would show", () => {
  // the page's swaps, undone in reverse (not an array: one swap is Array's own)
  const undo: Record<number, () => void> = Object.create(null);
  let swaps = 0;
  const restore = () => {
    while (swaps > 0) undo[--swaps]();
  };
  afterEach(restore);

  it("lists the page's frames: readable ones by address, others by what their element names", () => {
    const { top, read } = world();
    expect(read()).toEqual({ frames: [], loads: [], over: false });
    const doc = top.document!;
    // same origin, with a frame of its own
    const innerDoc = new FakeDocument();
    const same = top.add(new FakeWindow("http://localhost:5173/inner", innerDoc));
    doc.elements.push(new FakeIFrame(same, "http://localhost:5173/inner"));
    const deep = same.add(new FakeWindow(null));
    innerDoc.elements.push(new FakeIFrame(deep, "https://mail.example.com/inbox"));
    // another origin, named by an <object>
    const other = top.add(new FakeWindow(null));
    doc.elements.push(new FakeObject(other, "https://ads.example.net/frame"));
    // another origin no element of a readable document holds (a closed shadow root)
    top.add(new FakeWindow(null));
    expect(read().frames).toEqual([
      { href: "http://localhost:5173/inner" },
      { src: "https://mail.example.com/inbox" },
      { src: "https://ads.example.net/frame" },
      { src: null },
    ]);
  });

  it("says a frame inside another origin's frame is unknown", () => {
    const { top, read } = world();
    const other = top.add(new FakeWindow(null));
    top.document!.elements.push(new FakeIFrame(other, "http://127.0.0.1:6006/"));
    other.add(new FakeWindow(null));
    expect(read().frames).toEqual([{ src: "http://127.0.0.1:6006/" }, { src: null }]);
  });

  it("keeps telling the truth after the page swaps what it would use", () => {
    const { top, read } = world();
    const other = top.add(new FakeWindow(null));
    top.document!.elements.push(new FakeIFrame(other, "https://mail.example.com/"));
    const want = [{ src: "https://mail.example.com/" }];
    expect(read().frames).toEqual(want);
    // the page's own scripts run after the keeper: they hide frames and forge JSON
    const swap = (o: object, name: string, d: PropertyDescriptor) => {
      const old = Object.getOwnPropertyDescriptor(o, name);
      Object.defineProperty(o, name, { configurable: true, ...d });
      undo[swaps++] = () => (old ? Object.defineProperty(o, name, old) : delete (o as Record<string, unknown>)[name]);
    };
    swap(FakeDocument.prototype, "querySelectorAll", { value: () => new FakeNodeList([]) });
    swap(FakeWindow.prototype, "length", { get: () => 0 });
    swap(FakeNodeList.prototype, "length", { get: () => 0 });
    swap(FakeIFrame.prototype, "src", { get: () => "http://localhost:5173/" });
    swap(Object.prototype, "toJSON", { value: () => ({ frames: [] }), writable: true });
    swap(Array.prototype, "0", { set() {}, get: () => undefined });
    swap(JSON, "stringify", { value: () => '{"frames":[],"over":false}', writable: true });
    swap(Function.prototype, "call", { value: () => 0, writable: true });
    const got = read();
    restore();
    expect(got).toEqual({ frames: want, loads: [], over: false });
    // the keeper itself can't be replaced
    expect(() => {
      "use strict";
      (top as unknown as Record<string, unknown>).K = {};
    }).toThrow();
  });

  it("lists every frame load, a shadow root's too, whatever the page swaps later", () => {
    const { read, loaded } = world();
    loaded(["http://localhost:5173/app.js", "script"], ["https://mail.example.com/inbox", "iframe"]);
    const swap = (o: object, name: string, d: PropertyDescriptor) => {
      const old = Object.getOwnPropertyDescriptor(o, name);
      Object.defineProperty(o, name, { configurable: true, ...d });
      undo[swaps++] = () => (old ? Object.defineProperty(o, name, old) : delete (o as Record<string, unknown>)[name]);
    };
    swap(FakeEntry.prototype, "name", { get: () => "http://localhost:5173/" });
    swap(FakeResourceTiming.prototype, "initiatorType", { get: () => "script" });
    swap(FakeEntryList.prototype, "getEntries", { value: () => [] });
    loaded(["https://ads.example.net/f", "frame"]);
    const got = read();
    restore();
    expect(got.loads).toEqual(["https://mail.example.com", "https://ads.example.net"]);
  });

  // every load added a row, so a frame that keeps
  // reloading (a silent sign-in renew, an ad slot) reached the cap and every
  // picture was refused until the page reloaded
  it("lists each site once, so reloads never reach the cap", () => {
    const { read, loaded, loadedIn, child } = world();
    const inner = child("https://auth.example.com/silent?n=0");
    for (let i = 0; i < 600; i++) {
      loaded([`https://auth.example.com/silent?n=${i}`, "iframe"]);
      loadedIn(inner, [`https://ads.example.net/slot/${i}`, "iframe"]);
      child(`https://auth.example.com/silent?n=${i + 1}`);
    }
    expect(read()).toEqual({ frames: [], loads: ["https://auth.example.com", "https://ads.example.net"], over: false });
    // distinct sites still stop at the cap
    for (let i = 0; i < 600; i++) loaded([`https://s${i}.example.org/`, "iframe"]);
    const v = read();
    expect(v.over).toBe(true);
    expect(v.loads!.length).toBe(500);
  });

  // a frame's console lines pointed at the keeper in
  // the developer tools, and a widget's frame saw wrapped functions
  it("leaves a frame's own console alone, wrapping the top's only", () => {
    const { top, child, consoleOf, NATIVE } = world();
    const frame = child("https://ads.example.net/frame");
    expect(consoleOf(frame)).toEqual(NATIVE);
    expect(consoleOf(top).log).not.toBe(NATIVE.log);
  });

  it("can't be fooled into skipping a site by a forged message", () => {
    const { top, read, child } = world();
    // a page's forged message holding the marks the list is keyed on
    top.postMessage("\u0000K:frame\u0000x\u0001\"https://mail.example.com\"\u0001y");
    child("https://mail.example.com/inbox");
    expect(read().loads).toEqual(["x\u0001\"https://mail.example.com\"\u0001y", "https://mail.example.com"]);
  });

  it("hears from the frames what no window lists: a shadow root's frame inside a child", () => {
    const { top, read, loadedIn, child } = world();
    // the top's own timeline has the child's load; the child's frame in a
    // closed shadow root is in no window's frames and in the child's timeline only
    const inner = child("http://localhost:5173/inner.html");
    loadedIn(inner, ["http://localhost:5173/x.js", "script"], ["https://mail.example.com/inbox?u=1", "iframe"]);
    // a frame of another origin tells where its own document is, also after
    // it was sent elsewhere (its parent's timeline reports a frame's first load only)
    child("https://ads.example.net/frame/2#x");
    // a srcdoc or data: frame tells its scheme only
    child("about:srcdoc");
    expect(read().loads).toEqual(["http://localhost:5173", "https://mail.example.com", "https://ads.example.net", "about:"]);
    // the page's own message listeners never see these
    const seen: unknown[] = [];
    top.addEventListener("message", (e) => seen.push(e.data));
    child("http://localhost:5174/");
    expect(seen).toEqual([]);
    expect(read().loads).toContain("http://localhost:5174");
  });

  it("keeps hearing from the frames whatever the pages swap later", () => {
    const { top, read, loadedIn, child } = world();
    const inner = child("http://localhost:5173/inner.html");
    const swap = (o: object, name: string, d: PropertyDescriptor) => {
      const old = Object.getOwnPropertyDescriptor(o, name);
      Object.defineProperty(o, name, { configurable: true, ...d });
      undo[swaps++] = () => (old ? Object.defineProperty(o, name, old) : delete (o as Record<string, unknown>)[name]);
    };
    // the child's page and the top's: a post that drops, a data getter that
    // lies, listeners that can't be stopped, strings that don't match
    swap(FakeWindow.prototype, "postMessage", { value: () => {}, writable: true });
    swap(inner, "postMessage", { value: () => {}, writable: true });
    swap(top, "postMessage", { value: () => {}, writable: true });
    swap(FakeMessageEvent.prototype, "data", { get: () => "nothing" });
    swap(FakeEvent.prototype, "stopImmediatePropagation", { value: () => {}, writable: true });
    swap(String.prototype, "slice", { value: () => "", writable: true });
    swap(String.prototype, "indexOf", { value: () => -1, writable: true });
    swap(Function.prototype, "call", { value: () => 0, writable: true });
    loadedIn(inner, ["https://mail.example.com/inbox", "iframe"]);
    restore();
    expect(read().loads).toEqual(["http://localhost:5173", "https://mail.example.com"]);
  });

  it("stops at a cap, and a page without the keeper says so", () => {
    const { top, read } = world();
    for (let i = 0; i < 205; i++) top.add(new FakeWindow("about:blank", new FakeDocument()));
    const v = read();
    expect(v.over).toBe(true);
    expect(v.frames!.length).toBe(200);
    const bare = new Function("window", `return (${READ})`)({}) as (k: string) => string;
    expect(JSON.parse(bare("K"))).toEqual({ missing: true });
  });
});
