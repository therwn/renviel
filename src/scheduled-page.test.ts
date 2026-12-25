import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import sectionSrc from "./components/AutomationsSection.tsx?raw";
import pageSrc from "./components/ScheduledPage.tsx?raw";
import rowSrc from "./components/AutomationsSidebar.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import controllerSrc from "./lib/use-automations.ts?raw";
import { automations as texts } from "./locales/automations";

// Scheduled tasks (the inbox + the task list) is a page of the main area like
// Customize and Compare since 2026-11-13 (owner; it was a dialog over
// whatever was on screen). The editor for one task stays a dialog.

const body = (start: string, len = 400) => appSrc.slice(appSrc.indexOf(start), appSrc.indexOf(start) + len);

describe("the scheduled tasks page (App.tsx)", () => {
  it("is a page of the main area, not a dialog", () => {
    expect(appSrc).toMatch(/\) : scheduledOpen \? \(\s*<AutomationsPage/);
    expect(appSrc).not.toContain("AutomationsDialog");
    expect(sectionSrc).not.toContain("AutomationsDialog");
    expect(sectionSrc).not.toMatch(/from "@\/components\/ui\/dialog"/);
    expect(controllerSrc).not.toContain("inboxOpen");
    // its own top bar, with no Back in it: the window strip's arrows and Home
    // go back (owner, 2026-11-27)
    const page = pageSrc.slice(pageSrc.indexOf("export function AutomationsPage"));
    expect(pageSrc).not.toMatch(/from "@\/components\/ui\/dialog"/);
    expect(page).toContain("<TopBar");
    expect(page).not.toContain('t("auto.page.back")');
  });

  it("turns the docks off and hides the session behind it", () => {
    expect(appSrc).toMatch(/const dockOn = [^;]*!scheduledOpen[ &;]/);
    expect(appSrc).toMatch(/useAttention\(\{[^}]*covered: [^,]*scheduledOpen,/);
  });

  it("gives way to any session put on screen and to the other pages", () => {
    const show = appSrc.slice(appSrc.indexOf("const showSession = useCallback"), appSrc.indexOf("const showIfActive"));
    // every page, the scheduled tasks page among them
    expect(show).toContain("if (s) closePages();");
    // one helper closes every page of the main area
    const close = body("const closePages = useCallback", 600);
    for (const s of ["setCustomize(null);", "setCompareView(null);", "setScheduledOpen(false);"])
      expect(close).toContain(s);
    // Customize (both doors), a comparison, "Open beside" and ⌘K's
    // find (a hit in the session already behind the page: no session is put on
    // screen, so showSession doesn't close it) replace it
    const mcp = body("const setShowMcpDir = ", 200);
    expect(mcp).toContain("setScheduledOpen(false);");
    expect(body("onOpenCustomize={(tab, view) => {", 200)).toContain("setScheduledOpen(false);");
    const compare = appSrc.indexOf("setCompareView(group);");
    expect(appSrc.slice(compare - 200, compare)).toContain("closePages();");
    // every way panes open goes through the store's host.show (lib/split-panes.ts)
    expect(body("paneHostRef.current = {", 900)).toContain("closePages();");
    const find = body("onFind={(sessionId, query) => {", 400);
    expect(find).toContain("closePages();");
    expect(find.indexOf("closePages();")).toBeLessThan(find.indexOf("setFindRequest("));
    // find in the editor shows the chat that holds the find bar
    expect(find).toContain('setView("agent");');
    // a session picked anywhere (sidebar, ⌘K, a notification, the tray
    // or island) takes the place of whatever page is on screen: showSession
    // closes the pages when the session arrives (2026-11-27: closing them
    // before the await left an empty start view in the back / forward history)
    expect(body("const pickSession = useCallback", 300)).toContain("selectSession(id)");
    expect(body("openSessionRef.current = (id) => {", 200)).toContain("selectSession(id)");
    expect(body("const selectSession = useCallback", 300)).toContain("showSession(s);");
    expect(appSrc).toContain("onSelectSession={pickSession}");
    // the chat mounts again with that request: it closes its find bar only when
    // the session changes, never on mount (React's dev double effect lost it)
    const reset = chatSrc.slice(chatSrc.indexOf("const searchSid = useRef(session.id);"), chatSrc.indexOf("const searchSid = useRef(session.id);") + 200);
    expect(reset).toMatch(/if \(searchSid\.current === session\.id\) return;[\s\S]*closeSearch\(\);/);
    expect(chatSrc).not.toContain("useEffect(() => closeSearch(), [session.id]);");
    // and opening it takes the main area from them
    const open = body("const openScheduled = useCallback", 220);
    expect(open).toContain("closePages();");
    expect(open.indexOf("closePages();")).toBeLessThan(open.indexOf("setScheduledOpen(true);"));
  });

  it("keeps every door: the sidebar's row, ⌘K and a started issue queue", () => {
    // the rail's button with the page's state and its unread runs
    // (not marked while Settings shows over it, 2026-11-27)
    expect(appSrc).toMatch(/scheduled=\{\{\s*open: scheduledOpen && !showSettings,\s*unread: automations\.unread,[\s\S]*?onOpen: openScheduled,/);
    expect(sidebarSrc).toContain("onClick={p.scheduled.onOpen}");
    expect(appSrc).toContain("onAutomationsInbox={openScheduled}");
    const queue = body("<IssueQueueDialog", 260);
    expect(queue).toContain("openScheduled();");
    // the Tasks panel keeps its copy of the inbox
    expect(appSrc).toMatch(/automations=\{\s*<>\s*<IssueQueueSection ctl=\{issueQueue\} \/>\s*<AutomationsSection ctl=\{automations\} \/>/);
  });
});

describe("the top nav's page rows", () => {
  it("show as selected while their page is on screen", () => {
    // the row always opens the page (it used to open the editor with no task yet)
    expect(rowSrc).toContain("isActive={open}");
    expect(rowSrc).toContain("onClick={onOpenInbox}");
    expect(rowSrc).not.toContain("ctl.openEditor()");
    expect(sidebarSrc).toContain("current={!!p.customizeOpen}");
    expect(sidebarSrc).toContain("current={p.scheduled.open}");
    expect(appSrc).toContain("customizeOpen={!!customize && !showSettings}");
    for (const src of [rowSrc, sidebarSrc]) expect(src).toContain('aria-current={');
  });

  it("say Back in both languages", () => {
    expect(texts.en["auto.page.back"]).toBe("Back");
    expect(texts.tr["auto.page.back"]).toBe("Geri");
  });
});
