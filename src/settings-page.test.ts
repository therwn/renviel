// Settings as a page (owner, 2026-11-27): it fills the main card, the session
// list goes while it shows, staged edits survive a session put on screen, and
// back / forward reach it. AGENTS.md → Settings as a page.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import modalSrc from "./components/SettingsModal.tsx?raw";
import { pageOver } from "./lib/layers";
import { NOTHING_STAGED } from "./lib/settings-nav";
import { visit, go, emptyNav } from "./lib/nav-history";

describe("Settings as a page", () => {
  it("sits over the chat in the main card, mounted until Save / Cancel / Close", () => {
    expect(appSrc).toContain('<div data-settings-host data-page-over={showSettings || undefined} className={showSettings ? "absolute inset-0 z-20 bg-background" : "hidden"}>');
    expect(appSrc).toMatch(/\{settingsMounted && settings && \(/);
    expect(appSrc).toContain("visible={showSettings}");
    // every way Settings itself closes also unmounts it (its edits go)
    const block = appSrc.slice(appSrc.indexOf("<SettingsModal"), appSrc.indexOf("</Suspense>", appSrc.indexOf("<SettingsModal")));
    const hides = block.match(/setShowSettings\(false\);/g)?.length ?? 0;
    expect(hides).toBeGreaterThan(5);
    expect(block.match(/setShowSettings\(false\);\s*setSettingsMounted\(false\);/g)?.length).toBe(hides);
  });

  it("hides the session list, the side panels and the editor while it shows", () => {
    // (Customize and the scheduled tasks too since the same day: `fullPage`)
    expect(appSrc).toContain("const fullPage = showSettings || !!customize || scheduledOpen;");
    expect(appSrc).toContain('<div data-list-host className={fullPage ? "hidden" : "contents"}>{list}</div>');
    expect(appSrc).toMatch(/const dockOn = !!active && !showSettings &&/);
    expect(appSrc).toMatch(/const editorShown = !showSettings &&/);
  });

  it("gives way to a session or another page, and drops its live preview while hidden", () => {
    const close = appSrc.slice(appSrc.indexOf("const closePages = useCallback"), appSrc.indexOf("const closePages = useCallback") + 200);
    expect(close).toContain("setShowSettings(false);");
    expect(appSrc).toMatch(/if \(showSettings\) setSettingsMounted\(true\);\s*else setPreview\(null\);/);
  });

  it("keeps the chat's own window keys (⌘F, ⇧⌘M, ⌘;) quiet while it covers the chat", () => {
    // the chat stays mounted under it; Settings is no dialog, so this is its own test
    const onKey = chatSrc.slice(chatSrc.indexOf("const onKey = (e: KeyboardEvent) => {"), chatSrc.indexOf('window.addEventListener("keydown", onKey);'));
    expect(onKey).toContain("if (pageOver()) return;");
    expect(onKey.indexOf("if (pageOver()) return;")).toBeLessThan(onKey.indexOf('e.key.toLowerCase() === "f"'));
    const doc = (hit: boolean) => ({ querySelector: (q: string) => (hit && q === "[data-page-over]" ? {} : null) }) as unknown as Document;
    expect(pageOver(doc(true))).toBe(true);
    expect(pageOver(doc(false))).toBe(false);
  });

  it("leaves a page for ⌘E / ⌘J / ⌥⌘B and ⌘K's editor and panel entries, so they act in sight", () => {
    // they changed the view or the docks under Settings, Customize or the
    // scheduled tasks, where neither is drawn
    const leave = appSrc.slice(appSrc.indexOf("const leavePage = useCallback"), appSrc.indexOf("const leavePage = useCallback") + 200);
    expect(leave).toContain("if (!fullPageRef.current) return false;");
    expect(leave).toContain("closePagesRef.current();");
    const keys = appSrc.slice(appSrc.indexOf("const run: Record<BindingId"), appSrc.indexOf("nextAttention: () => nextAttentionRef.current()"));
    expect(keys).toContain('setView(leavePage() || diffsRef.current || viewRef.current !== "editor" ? "editor" : "agent")');
    expect(keys.match(/if \(leavePage\(\) && /g)?.length).toBe(2);
    const palette = appSrc.slice(appSrc.indexOf("<CommandPalette\n"), appSrc.indexOf("onRunWorkflow={requestWorkflow}", appSrc.indexOf("<CommandPalette\n")));
    expect(palette).toContain('view={fullPage || diffsShown ? "agent" : view}');
    expect(palette).toMatch(/onView=\{\(v\) => \{\s*leavePage\(\);/);
    expect(palette).toContain("if (leavePage() && isVisible(layoutRef.current, panel, hideRef.current)) return;");
  });

  it("takes the keyboard while it shows, and gives it back", () => {
    // opened with ⌘, from the message box, typing and Enter went to the box under it
    expect(modalSrc).toMatch(/if \(!visible\) return;\s*const root = rootRef\.current;/);
    expect(modalSrc).toContain("root.focus({ preventScroll: true });");
    expect(modalSrc).toContain("was.focus({ preventScroll: true });");
  });

  it("is a place back and forward reach", () => {
    expect(appSrc).toContain('page: showSettings\n        ? { kind: "settings" }');
    expect(appSrc).toContain('else if (p.page?.kind === "settings") setShowSettings(true);');
    let h = visit(emptyNav(), { sid: "a", page: null });
    h = visit(h, { sid: "a", page: { kind: "settings" } });
    h = visit(h, { sid: "b", page: null });
    expect(go(h, -1)?.place).toEqual({ sid: "a", page: { kind: "settings" } });
  });

  it("lets a page that stages nothing close with one button", () => {
    expect(NOTHING_STAGED).toContain("storage");
  });
});
