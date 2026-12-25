// The rail over the pages (2026-11-27: Settings had no clear way
// back; the Sessions icon said "toggle the sidebar" there and did nothing
// visible). AGENTS.md → The rail over the pages.
import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import uiSidebar from "./components/ui/sidebar.tsx?raw";
import inputSrc from "./components/ui/input.tsx?raw";
import { dict } from "./i18n";

describe("the rail over the pages", () => {
  it("has Home on top: it closes the page on screen, marked while none shows, the sessions on hover", () => {
    expect(sidebarSrc).toContain('<RailButton label={t("sidebar.home")} current={!p.page} dot={waiting} onClick={() => p.onHome?.()} testId="rail-home" flyout>');
    expect(appSrc).toContain("onHome={closePages}");
    expect(appSrc).toContain('page={showSettings ? "settings" : customize ? "customize" : scheduledOpen ? "scheduled" : compareView ? "compare" : null}');
    expect([dict.en["sidebar.home"], dict.tr["sidebar.home"]]).toEqual(["Home", "Ana sayfa"]);
    // its hover panel: the sessions, unless the list shows them already
    expect(sidebarSrc).toContain('testId="flyout-home"');
    expect(sidebarSrc).toContain('disabled={listOpen && (!p.page || p.page === "compare")}');
  });

  it("has no Sessions icon: the strip's toggle and ⌘B show the list (owner, 2026-11-27)", () => {
    expect(sidebarSrc).not.toContain('testId="rail-sessions"');
  });

  it("marks the page on screen, Settings over the others", () => {
    expect(sidebarSrc).toContain('current={p.page === "settings"}');
    expect(appSrc).toContain("customizeOpen={!!customize && !showSettings}");
    expect(appSrc).toContain("open: scheduledOpen && !showSettings,");
  });

  it("lets a page that comes up replace Settings", () => {
    const cust = appSrc.slice(appSrc.indexOf("onOpenCustomize={(tab, view) => {"), appSrc.indexOf("onOpenCustomize={(tab, view) => {") + 220);
    expect(cust).toContain("setShowSettings(false);");
    expect(appSrc).toMatch(/const setShowMcpDir = \(on: boolean\) => \{\s*if \(on\) \{\s*setScheduledOpen\(false\);\s*setShowSettings\(false\);/);
  });

  it("has no list toggle over a full page: the strip hides it, ⌘B leaves the page for the list", () => {
    expect(appSrc).toContain("listToggle={!fullPage}");
    expect(appSrc).toMatch(/if \(!fullPageRef\.current\) return null;\s*closePagesRef\.current\(\);\s*return "open";/);
    expect(uiSidebar).toContain('if (onShortcut?.() === "open") setOpen(true);');
  });

  it("renames an account in a dialog whose field takes the focus", () => {
    expect(sidebarSrc).toContain('data-testid="rename-account"');
    expect(sidebarSrc).toMatch(/if \(editingId && v\) p\.onRenameProfile\(editingId, v\);/);
    // the menu keeps the focus it would give back, the field takes it
    expect(sidebarSrc).toContain("onCloseAutoFocus={keepFocusForRename}");
    expect(sidebarSrc).toMatch(/querySelector\("input"\);\s*field\?\.focus\(\);\s*field\?\.select\(\);/);
    expect([dict.en["sidebar.renameAccount"], dict.tr["sidebar.renameAccount"]]).toEqual(["Rename account", "Hesabı yeniden adlandır"]);
  });

  it("gives the input's ref on (a focused field got null)", () => {
    expect(inputSrc).toContain('React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>');
    expect(inputSrc).toContain("ref={ref}");
  });
});

describe("the rail's icons", () => {
  it("are the same whether the list is open or not (owner, 2026-11-27)", () => {
    const rail = sidebarSrc.slice(sidebarSrc.indexOf("const rail = ("), sidebarSrc.indexOf("{railAccounts.map("));
    expect(rail).not.toContain("!listOpen &&");
    expect(rail).not.toMatch(/<RailButton label=\{t\("sidebar\.newSession"\)/);
    expect(rail).not.toMatch(/<RailButton[^>]*>\s*<Search \/>/);
    // the list toggle: one icon, its state in aria-expanded
    expect(uiSidebar).toContain("const Icon = PanelLeftIcon;");
    expect(uiSidebar).not.toMatch(/PanelLeftOpenIcon|PanelLeftCloseIcon/);
    expect(uiSidebar).toContain('aria-expanded={state !== "collapsed"}');
  });
});

describe("the rail's hover panels", () => {
  it("open over Home, Scheduled tasks, Customize, Usage and Settings, never with the native tooltip", () => {
    for (const id of ["flyout-home", "flyout-scheduled", "flyout-customize", "flyout-usage", "flyout-settings"]) expect(sidebarSrc).toContain(`testId="${id}"`);
    expect(sidebarSrc).toContain("title={flyout ? undefined : label}");
  });
  it("stay shut over the icon of the page on screen: it would list that page twice", () => {
    expect(sidebarSrc).toMatch(/testId="flyout-settings"\s+width=\{240\}\s+disabled=\{p\.page === "settings"\}/);
    expect(sidebarSrc).toMatch(/testId="flyout-customize"\s+width=\{360\}\s+disabled=\{!!p\.customizeOpen\}/);
    expect(sidebarSrc).toMatch(/testId="flyout-scheduled"\s+disabled=\{p\.scheduled\.open\}/);
  });
  it("take no focus and close once the pointer leaves the icon and the panel", async () => {
    const src = (await import("./components/RailFlyout.tsx?raw")).default;
    expect(src).toContain("onOpenAutoFocus={(e) => e.preventDefault()}");
    expect(src).toContain('onPointerLeave={() => at(FLYOUT_CLOSE_MS, false)}');
    expect(src).toContain('e.pointerType === "mouse" && at(FLYOUT_OPEN_MS, true)');
    expect(src).toContain("onClickCapture={close}");
  });
  it("show the scheduled tasks' latest results and next runs, from App", () => {
    expect(appSrc).toContain("preview: scheduledPreview,");
    expect(appSrc).toContain("next: nextRunFor(a, runs, now)");
  });
});

describe("pages without a Back of their own", () => {
  it("Customize, the scheduled tasks and a comparison: the strip's arrows and Home go back", async () => {
    for (const f of ["CustomizePage", "AutomationsSection", "ScheduledPage", "Compare"]) {
      const src = (await import(`./components/${f}.tsx?raw`)).default as string;
      expect(src, f).not.toMatch(/t\("(mcp\.back|auto\.page\.back|ws\.compare\.back)"\)/);
      expect(src, f).not.toMatch(/\bArrowLeft,/);
    }
  });
});
