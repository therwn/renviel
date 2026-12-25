import permSrc from "./components/PermMenu.tsx?raw";
import { describe, expect, it } from "vitest";
import { PANELS } from "./lib/layout";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import menuSrc from "./components/SessionMenu.tsx?raw";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import paletteSrc from "./components/CommandPalette.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import overviewSrc from "./components/OverviewPanel.tsx?raw";
import goalSrc from "./components/GoalLoopUi.tsx?raw";
import sessionWindowSrc from "./components/SessionWindow.tsx?raw";
import { dict } from "./i18n";
import stylesCss from "./styles.css?raw";

describe("the session's blocks", () => {
  it("keep their top-bar switch visible: it sits outside the chat's container, so it reads the chat's width", () => {
    // the strip's tools are portaled into the top bar, where `@3xl/chat` never
    // matches: a class gated on it kept the switch hidden for good (QA 2026-12-10)
    const strip = chatSrc.slice(chatSrc.indexOf("strip?.tools && createPortal("), chatSrc.indexOf('data-testid="strip-blocks-switch"'));
    expect(strip).not.toContain("@3xl/chat");
    expect(chatSrc).toContain('className={cn(ICON_BTN, !chatWide && "hidden", blocksShown && "bg-accent text-foreground")}');
    expect(chatSrc).toMatch(/setChatWide\(el\.clientWidth >= 48 \* rem\)/);
  });
  it("are a column inside the chat, not a dock panel, gone when the chat is narrow", () => {
    // owner, 2026-10-25: the blocks sit at the chat's right
    expect(PANELS).not.toContain("overview");
    expect(appSrc).toMatch(/<Chat\s+(sessionMenu=\{sessionMenu\(active\)\}\s+)?rightPanel=\{rightShown\}\s+blocks=\{\s*<OverviewPanel/);
    expect(chatSrc).toContain('className="hidden w-72 shrink-0 @3xl/chat:flex" data-testid="chat-blocks"');
    // a session window has no dock to open: no blocks there
    expect(sessionWindowSrc).not.toContain("blocks=");
    expect((dict.tr as Record<string, string>)["panel.tab.overview"]).toBe("Genel bakış");
  });

  // owner, 2026-12-22: with a panel open at the right the chat kept a third of
  // the window
  it("make room while a right panel is open, come back when it closes, and the switch still shows them", () => {
    expect(chatSrc).toContain("const blocksShown = props.rightPanel ? blocksBeside : blocksOn;");
    expect(chatSrc).toMatch(/useEffect\(\(\) => \{\s*if \(!props\.rightPanel\) setBlocksBeside\(false\);\s*\}, \[props\.rightPanel\]\);/);
    // showing them beside the panel is not the person's lasting choice
    expect(chatSrc).toContain("(props.rightPanel ? setBlocksBeside(!blocksBeside) : setBlocksOn(!blocksOn))");
    expect(chatSrc).not.toMatch(/\{props\.blocks && blocksOn/);
  });

  it("open the side panel that holds the rest when a block's title is clicked", () => {
    for (const p of ['onOpen={() => onOpenPanel("files")}', 'onOpen={() => onOpenPanel("changes")}', 'onOpen={() => onOpenPanel("tasks")}', 'onOpen={() => onOpenSettings("mcp")}'])
      expect(overviewSrc).toContain(p);
  });
});

describe("the composer's controls", () => {
  it("keep the account, the model and its effort in one chip, and no Usage button", () => {
    // owner, 2026-11-14: account and model are picked in one panel; the
    // separate account menu and model chip are gone
    expect(chatSrc.match(/<AccountModelPicker\b/g)?.length).toBe(1);
    expect(chatSrc).not.toMatch(/<ModelPicker\b/);
    expect(chatSrc).not.toContain("accountsOpen");
    expect(chatSrc).not.toContain('aria-label={`${t("chat.accounts.heading")}: ');
    // no "Auto" row anywhere a model is picked
    expect(pickerSrc).not.toMatch(/chat\.model\.auto|chat\.effort\.auto|settingsRow/);
    expect(paletteSrc).not.toContain("palette.defaultModel");
    expect(settingsSrc).not.toMatch(/<SelectItem value="__default__">\s*\{T\("settings\.common\.cliDefault"\)\}\s*<\/SelectItem>\s*\{\/\* a saved id/);
    expect(Object.keys(dict.en)).not.toContain("chat.model.autoRow");
    expect(chatSrc).not.toContain("QuotaChip");
    // the Usage button went too (owner, 2026-10-27): no button of its own in the
    // composer; since 2026-11-15 the door is inside the context ring's panel only
    expect(chatSrc.match(/onOpenUsage=\{/g)?.length).toBe(1);
    expect(chatSrc).toMatch(/<ContextRing[\s\S]{0,600}onOpenUsage=\{props\.onOpenUsage\}/);
    // one mode is no choice
    expect(permSrc).toContain("if (options.length < 2) return null;");
    expect(chatSrc).not.toContain("permDesc(");
  });
});

// Owner's call: the blocks don't compete with the reply
describe("the session's blocks, quiet", () => {
  it("are cards of their own tone (owner, 2026-11-27), with a 24px heading", () => {
    expect(overviewSrc).toContain('"relative mb-2 rounded-lg bg-block py-1.5"');
    expect(overviewSrc).not.toContain('"relative border-b border-border py-1 last:border-b-0"');
    expect(overviewSrc).toContain("group/blk relative flex min-h-6");
    expect(stylesCss).toMatch(/--block: rgb\(248 248 248\);/);
  });

  it("show Environment and Context always, the rest only while they hold something", () => {
    const has = overviewSrc.slice(overviewSrc.indexOf("const has: Record<string, boolean> = {"), overviewSrc.indexOf("const shown = order.filter"));
    for (const k of ["outputs", "visuals", "dev", "memory", "mcp", "changes", "work"]) expect(has, k).toContain(`${k}:`);
    expect(has).not.toMatch(/\benv:|\bcontext:/);
    expect(overviewSrc).toContain("const shown = order.filter((id) => has[id] ?? true);");
  });

  it("open only Changes and Context for someone who never folded one; a saved choice stays", () => {
    expect(overviewSrc).toContain('const OPEN_FIRST = ["changes", "context"];');
    expect(overviewSrc).toContain("if (saved === null) return new Set(BLOCK_IDS.filter((id) => !OPEN_FIRST.includes(id)));");
  });
});

// the chat header's icons in two groups
describe("the chat header's icons", () => {
  it("show what the transcript shows, a line, then the window's layout; Export is in the session's menu", () => {
    // the row a session window and the pane beside keep (the main window's
    // top bar takes the same tools without the line: owner, 2026-11-30)
    const head = chatSrc.slice(chatSrc.indexOf("<TopBar "), chatSrc.indexOf("</TopBar>"));
    const strip = chatSrc.slice(chatSrc.indexOf('data-strip-tools="chat"'), chatSrc.indexOf("strip.tools\n"));
    expect(strip.indexOf("<TranscriptViewSwitch")).toBeLessThan(strip.indexOf("<DockToggles"));
    expect(strip).not.toContain('data-testid="header-sep"');
    expect(head.indexOf("<TranscriptViewSwitch")).toBeLessThan(head.indexOf('data-testid="header-sep"'));
    expect(head.indexOf('data-testid="header-sep"')).toBeLessThan(head.indexOf("<DockToggles"));
    expect(head).toContain("{!props.sessionMenu && (");
    // Export is in the session's menu (SessionMenu.tsx); the chat hands it over
    expect(menuSrc).toContain('<Download /> {t("chat.header.export")}');
    expect(chatSrc).toContain("exportFile: () => void exportSession(),");
  });
});

// the composer keeps only what is used
describe("the composer, lighter", () => {
  it("says only Message… once the session has started, and the keys in an empty one", () => {
    expect(chatSrc).toContain('session.messages.length === 0\n                  ? t("chat.placeholder")\n                  : t("chat.placeholderShort")');
    // the goal loop: turned on from the + menu, a chip only while it is set
    expect(chatSrc).toContain('<GoalMenuItem ctl={goalCtl} Item={DropdownMenuItem} />');
    expect(goalSrc).toContain("void block;\n  return null;");
  });
});

// the scheduled tasks page at a page's density
describe("the scheduled tasks page", () => {
  it("has a page title and a step up from the panel's sizes", async () => {
    // since 2026-11-27 the page is cards (ScheduledPage.tsx) with sizes of
    // their own; the issue queue's section above them keeps the page density
    const auto = (await import("./components/AutomationsSection.tsx?raw")).default;
    const page = (await import("./components/ScheduledPage.tsx?raw")).default;
    const css = (await import("./styles.css?raw")).default;
    expect(page).toContain('data-testid="automations-page"');
    expect(page).toMatch(/data-density="page">\{extra\}/);
    expect(page).toContain('<h2 className="text-display font-semibold">{t("auto.page.empty.title")}</h2>');
    expect(auto).toMatch(/const BTN = "auto-btn flex h-6/);
    expect(css).toContain('[data-density="page"] .text-caption {\n  font-size: var(--text-label);');
    expect(css).toContain('[data-density="page"] .auto-btn {\n  min-height: 28px;');
  });
});

// Customize → Discover starts with the catalogue
describe("Customize's Discover", () => {
  it("goes straight to the search and the cards (owner, 2026-12-01: no one-line hero, no picks)", async () => {
    const page = (await import("./components/CustomizePage.tsx?raw")).default;
    const hero = (await import("./components/CustomHero.tsx?raw")).default;
    expect(page).not.toContain("compact=");
    expect(hero).not.toContain('data-hero="compact"');
    expect(page).not.toContain('data-featured="row"');
  });
});
