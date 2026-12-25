import { afterEach, describe, expect, it, vi } from "vitest";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import chromeSrc from "./lib/chrome.ts?raw";
import {
  GROUPS_KEY,
  groupDefaultOpen,
  groupOpen,
  loadGroups,
  parseGroups,
  saveGroups,
  toggleGroupState,
} from "./lib/sidebar-groups";

// Owner's decision (2026-11-13): a provider's account group
// starts closed so the sessions are on the first screen; the person's choice
// per group is kept. Folders keep starting open.
describe("sidebar groups", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("provider groups start closed, folders open", () => {
    expect(groupDefaultOpen("codex")).toBe(false);
    expect(groupDefaultOpen("dir:/Users/me/app")).toBe(true);
    expect(groupOpen({}, "codex", groupDefaultOpen("codex"))).toBe(false);
    expect(groupOpen({}, "dir:/a", groupDefaultOpen("dir:/a"))).toBe(true);
  });

  it("a toggle flips what is shown, whatever the default", () => {
    let s = toggleGroupState({}, "codex", false);
    expect(s).toEqual({ codex: false });
    expect(groupOpen(s, "codex", false)).toBe(true);
    s = toggleGroupState(s, "codex", false);
    expect(groupOpen(s, "codex", false)).toBe(false);
    s = toggleGroupState(s, "dir:/a", true);
    expect(groupOpen(s, "dir:/a", true)).toBe(false);
    expect(groupOpen(s, "codex", false)).toBe(false);
  });

  it("keeps a folder closed by an older build closed", () => {
    // older builds stored only `true` (closed) for groups the person folded
    const s = parseGroups(JSON.stringify({ "dir:/a": true, claude: true }));
    expect(groupOpen(s, "dir:/a", true)).toBe(false);
    expect(groupOpen(s, "claude", false)).toBe(false);
  });

  it("reads only booleans from storage", () => {
    expect(parseGroups(null)).toEqual({});
    expect(parseGroups("not json")).toEqual({});
    expect(parseGroups("[true]")).toEqual({});
    expect(parseGroups(JSON.stringify({ a: true, b: "x", c: 1, d: false }))).toEqual({ a: true, d: false });
  });

  it("survives storage that throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(loadGroups()).toEqual({});
    expect(() => saveGroups({ codex: false })).not.toThrow();
  });

  it("round-trips through storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    saveGroups({ codex: false });
    expect(store.has(GROUPS_KEY)).toBe(true);
    expect(loadGroups()).toEqual({ codex: false });
  });
});

// a session row keeps its room for the title, and the sidebar's
// small numbers are at least 11px
describe("sidebar rows", () => {
  it("the sidebar uses the groups helper, not its own fold rule", () => {
    // the folder groups (the provider groups went to the rail)
    expect(sidebarSrc).toMatch(/const isOpen = isGroupOpen\(key\);/);
    expect(sidebarSrc).not.toMatch(/!collapsed\[/);
  });

  // owner, 2026-11-30: a row shows its state, not its providers; the detail
  // view names every provider of the chat before the last message
  it("a session row shows its state on the left, the providers only in the detail view", () => {
    const row = sidebarSrc.slice(sidebarSrc.indexOf("const SessionRow = memo("));
    const body = row.slice(0, row.indexOf("</ContextMenu>"));
    // (a fork's own mark takes the place of a state that says nothing)
    expect(body).toContain("<RowState attention={attention} idle={s.forked_from ? <ForkMark /> : undefined} />");
    expect(body).not.toContain("<ProviderStack");
    expect(body).toMatch(/\{providers\.map\(\(x\) => \(\s*<ProviderLogo key=\{x\} provider=\{x\} className="size-3" \/>/);
    expect(body).toContain("{detail && last}");
  });

  it("rows under a branch or the runs put their time in the tooltip", () => {
    expect(sidebarSrc.match(/rowFor\(x, true\)/g)?.length).toBe(1);
    expect(sidebarSrc).toContain("title={nested ? `${sessionTitle(s.title, t)} · ${ago}` : undefined}");
  });

  it("no text under 11px in the sidebar's counts", () => {
    expect(sidebarSrc).not.toMatch(/text-\[(9|10|10\.5)px\]/);
    const count = chromeSrc.slice(chromeSrc.indexOf("export const NAV_COUNT"));
    expect(count.slice(0, count.indexOf(";"))).toMatch(/text-caption/);
  });
});
