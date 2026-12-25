import { describe, expect, it, vi } from "vitest";


const calls = {
  start: [] as unknown[][],
  stop: [] as string[],
  focus: [] as string[],
};

vi.mock("./api", () => ({
  api: {
    termStart: (...a: unknown[]) => {
      calls.start.push(a);
      return Promise.resolve();
    },
    termStop: (id: string) => {
      calls.stop.push(id);
      return Promise.resolve();
    },
    termInput: () => Promise.resolve(),
    termResize: () => Promise.resolve(),
  },
  onTermOutput: () => Promise.resolve(() => {}),
  onTermExit: () => Promise.resolve(() => {}),
  termErrorText: (e: unknown) => String(e),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    id = "";
    loadAddon() {}
    open() {}
    onData() {}
    write() {}
    focus() {
      calls.focus.push("focus");
    }
    dispose() {}
    reset() {}
    clear() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

const fakeEl = () => ({
  className: "",
  isConnected: false,
  clientWidth: 0,
  clientHeight: 0,
  parentElement: null as unknown,
  remove() {},
});
(globalThis as any).document = {
  createElement: () => fakeEl(),
  documentElement: {},
};
(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => "" });
(globalThis as any).MutationObserver = class {
  observe() {}
};

// A session's folder changing under an open terminal (the folder badge, "own
// branch"): the tab keeps its place with a new shell in the new folder, and
// deleting the session still stops it. The tab used to drop out of the
// session's list while its new shell ran on, unseen and never stopped.
describe("terminals: a folder change of the session", () => {
  it("keeps the tab, restarts its shell there, and the session's delete stops it", async () => {
    const t = await import("./lib/terminals");
    const id = t.newTerminal("s1", "/a");
    expect(id).toBe("s1#1");
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.start.at(-1)?.[1]).toBe("/a");

    // the panel's TermPane effect runs again with the session's new folder
    const container = { appendChild() {}, removeChild() {} } as unknown as HTMLElement;
    t.attachTerminal(id, "/b", container);
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.stop).toContain(id);
    expect(calls.start.at(-1)?.[1]).toBe("/b");

    // the session is deleted: its shell stops, nothing is left running
    const before = calls.stop.length;
    t.stopSessionTerminals("s1");
    expect(calls.stop.slice(before)).toEqual([id]);
    calls.focus.length = 0;
    t.focusTerminal(id);
    expect(calls.focus).toEqual([]);
  });
});
