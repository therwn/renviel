import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import appTsx from "./App.tsx?raw";
import loginBackdrop from "./components/LoginBackdrop.tsx?raw";
import {
  CACHE_KEY,
  DEFAULT_APPEARANCE,
  applyAppearance,
  buildCache,
  refreshAppearance,
  showAppearance,
  type Appearance,
} from "./lib/appearance";

// Settings → Appearance previews a change at once in the main window (the
// chat behind the dialog, the sidebar, code, the terminal) and keeps it only
// on Save: the cache index.html paints from, which the other windows follow
// through `storage` events, holds the SAVED look until then.

let dark = true;
const props = new Map<string, string>();
const root = {
  classList: { contains: (c: string) => c === "dark" && dark },
  style: {
    setProperty: (k: string, v: string) => void props.set(k, v),
    removeProperty: (k: string) => void props.delete(k),
  },
  dataset: {} as Record<string, string | undefined>,
};
const store = new Map<string, string>();
let writes = 0;

beforeEach(() => {
  dark = true;
  props.clear();
  store.clear();
  writes = 0;
  for (const k of Object.keys(root.dataset)) delete root.dataset[k];
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      writes++;
      store.set(k, v);
    },
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const saved: Appearance = { ...DEFAULT_APPEARANCE };
const staged: Appearance = { ...DEFAULT_APPEARANCE, palette: "nord", accent: "rose", code_theme: "github", chat_width: "wide", chat_text: 1.2, code_ligatures: false, motion: "reduce" };
const stored = () => JSON.parse(store.get(CACHE_KEY) ?? "null");
const savedCache = () => JSON.parse(JSON.stringify(buildCache(saved, null)));

describe("a Settings preview", () => {
  it("shows the staged look at once and stores only the saved one", () => {
    applyAppearance(saved);
    expect(stored()).toEqual(savedCache());
    const before = writes;
    applyAppearance(staged, saved);
    // every staged choice is on <html> now
    const nord = buildCache(staged, null).dark;
    expect(props.get("--background")).toBe(nord["--background"]);
    expect(props.get("--ring")).toBe(nord["--ring"]);
    expect(props.get("--hl-keyword")).toBe(nord["--hl-keyword"]);
    expect(props.get("--chat-max")).toBe("72rem");
    expect(root.dataset.ligatures).toBe("off");
    expect(root.dataset.motion).toBe("reduce");
    expect(root.dataset.chatScale).toBe("");
    // the store didn't move: no other window and no next launch sees it
    expect(writes).toBe(before);
    expect(stored()).toEqual(savedCache());
  });

  it("lasts through a light / dark change (the theme can be previewed too)", () => {
    applyAppearance(saved);
    applyAppearance(staged, saved);
    dark = false;
    refreshAppearance(root as unknown as HTMLElement);
    expect(props.get("--background")).toBe(buildCache(staged, null).light["--background"]);
  });

  it("puts the saved look back when the preview is dropped", () => {
    applyAppearance(saved);
    applyAppearance(staged, saved);
    applyAppearance(saved, saved);
    // the default palette sets no variables: styles.css shows through again
    expect(props.has("--background")).toBe(false);
    expect(props.has("--hl-keyword")).toBe(false);
    expect(root.dataset.ligatures).toBeUndefined();
    expect(root.dataset.chatScale).toBeUndefined();
    expect(stored()).toEqual(savedCache());
  });

  it("stores the new look on Save", () => {
    applyAppearance(saved);
    applyAppearance(staged, staged);
    expect(stored()).toEqual(JSON.parse(JSON.stringify(buildCache(staged, null))));
  });

  it("a session window keeps its own look through a theme change", () => {
    store.set(CACHE_KEY, JSON.stringify(buildCache(saved, null)));
    showAppearance(staged);
    refreshAppearance(root as unknown as HTMLElement);
    expect(props.get("--background")).toBe(buildCache(staged, null).dark["--background"]);
    expect(writes).toBe(0);
  });
});

describe("the main window's wiring", () => {
  it("stores the saved look, never the preview", () => {
    // the saved look is made from settings.appearance alone (memoised on it), never the preview
    expect(appTsx).toContain("const savedRaw = settings?.appearance;");
    expect(appTsx).toMatch(/savedLookKey = useMemo\(\(\) => JSON\.stringify\(normalizeAppearance\(savedRaw\)\), \[savedRaw\]\)/);
    expect(appTsx).toContain("applyAppearance(appearance, savedLook)");
  });

  it("the sign-in / welcome backdrop follows a palette (inline variables), not only the theme class", () => {
    expect(loginBackdrop).toMatch(/attributeFilter: \["class", "style"\]/);
  });
});
