import commandUiSrc from "./components/ui/command.tsx?raw";
import { describe, expect, it } from "vitest";
import type { Session } from "./api";
import { findInChatPlacement, paletteSessions, RECENT_SESSIONS } from "./lib/palette";
import paletteSrc from "./components/CommandPalette.tsx?raw";
import appSrc from "./App.tsx?raw";
import { t } from "./i18n";

const s = (id: string, updated: number, archived?: number): Session =>
  ({ id, title: id, workdir: "/w", profile_id: "p", messages: [], handoffs: [], created_at: 0, updated_at: updated, archived_at: archived ?? null }) as Session;

describe("the command palette's sessions", () => {
  const list = Array.from({ length: 20 }, (_, i) => s(`s${i}`, i + 1));

  it("shows the most recently active ones when empty, without the open and archived ones", () => {
    const withArchived = [...list, s("old-but-archived", 999, 5)];
    const out = paletteSessions(withArchived, "", () => true, "s19");
    expect(out).toHaveLength(RECENT_SESSIONS);
    expect(out.map((x) => x.id)).toEqual(["s18", "s17", "s16", "s15", "s14", "s13", "s12", "s11"]);
  });

  it("searches every other session once something is typed, newest first", () => {
    const withArchived = [...list, s("s99", 0, 5)];
    const out = paletteSessions(withArchived, "s9", (x) => x.id.includes("s9"), null);
    expect(out.map((x) => x.id)).toEqual(["s9", "s99"]);
  });

  it("never lists the open session, even when its title matches what is typed", () => {
    // "webhook" is a word of the open session's title: listing it took Enter
    // from "Search in this conversation" and did nothing
    const open = { ...s("pw", 50), title: "Payment webhooks" };
    const all = [...list, open];
    const hits = paletteSessions(all, "webhook", (x) => x.title.toLowerCase().includes("webhook"), "pw");
    expect(hits).toEqual([]);
    expect(findInChatPlacement("webhook", hits.length)).toBe("first");
  });

  it("keeps quiet scheduled runs out of Recent sessions, but finds them when typed", () => {
    // an hourly task's runs are the newest sessions
    const runs = Array.from({ length: 10 }, (_, i) => s(`run${i}`, 100 + i));
    const all = [...list, ...runs];
    const quiet = (x: Session) => x.id.startsWith("run");
    const recent = paletteSessions(all, "", () => true, null, quiet);
    expect(recent.map((x) => x.id)).toEqual(["s19", "s18", "s17", "s16", "s15", "s14", "s13", "s12"]);
    const typed = paletteSessions(all, "run3", (x) => x.id === "run3", null, quiet);
    expect(typed.map((x) => x.id)).toEqual(["run3"]);
  });
});

describe("Search in this conversation", () => {
  it("stays first with an empty query or when nothing else matches", () => {
    expect(findInChatPlacement("", 12)).toBe("first");
    expect(findInChatPlacement("zzz", 0)).toBe("first");
  });
  it("goes last when a session or a command matches, so Enter opens that", () => {
    expect(findInChatPlacement("7 · onay", 1)).toBe("last");
  });
  it("is drawn by the palette in both places, with cmdk's filtering off", () => {
    // cmdk would reorder by its own score otherwise, and Enter takes the first item
    expect(paletteSrc).toContain("shouldFilter={false}");
    expect(paletteSrc.match(/findPlace === "first"/g)).toHaveLength(1);
    expect(paletteSrc.match(/findPlace === "last"/g)).toHaveLength(1);
  });
  it("keeps the session rows' labels readable (11px or more)", () => {
    expect(paletteSrc).not.toMatch(/text-\[10(\.\d+)?px\]/);
  });
});

describe("theme names", () => {
  it("call the third choice System in Settings and ⌘K, in both languages", () => {
    for (const lang of ["en", "tr"]) {
      expect(t(lang, "settings.theme.system")).toBe(t(lang, "palette.theme.system"));
      expect(t(lang, "settings.theme.light")).toBe(t(lang, "palette.theme.light"));
      expect(t(lang, "settings.theme.dark")).toBe(t(lang, "palette.theme.dark"));
    }
    expect(t("tr", "palette.theme.system")).toBe("Sistem");
  });
  it("list them in the same order, Light, Dark, System", () => {
    expect(paletteSrc).toContain('(["light", "dark", "system"] as const)');
  });
});

// the owner's main agent couldn't find the Device panel from ⌘K (2026-12-08)
describe("the side panels in the palette", () => {
  it("offers every panel, the Device panel and the browser included, by other words in both languages", () => {
    expect(paletteSrc).toContain('(["files", "terminal", "tasks", "changes", "history", "browser", "device"] as const)');
    // the browser only while it has a page
    expect(paletteSrc).toContain('panel !== "browser" || !p.hiddenPanels?.includes(panel)');
    expect(appSrc).toContain("hiddenPanels={hidePanels}");
    expect(paletteSrc).toContain("tr(PANEL_WORDS[panel])");
    expect(t("en", "ws.palette.words.device")).toMatch(/phone/);
    expect(t("en", "ws.palette.words.device")).toMatch(/simulator/);
    expect(t("tr", "ws.palette.words.device")).toMatch(/telefon/);
    expect(t("tr", "ws.palette.words.device")).toMatch(/simülatör/);
    expect(t("tr", "ws.palette.words.browser")).toMatch(/tarayıcı/);
  });
});

describe("the palette's list when the message hits arrive", () => {
  it("says it is searching until the message search answered for what is typed, then No results", () => {
    expect(paletteSrc).toContain("const searching = !!q.trim() && searched !== q.trim();");
    expect(paletteSrc).toContain('{tr(searching ? "palette.searching" : "palette.noResults")}');
    // a failed search answers too, or "Searching…" would stay
    expect(paletteSrc).toMatch(/\.catch\(\(\) => \[\]\)\s+\.then\(\(h\) => \{\s+if \(stale\) return;\s+setHits\(h\);\s+setSearched\(t\);/);
    for (const lang of ["en", "tr"] as const) expect(t(lang, "palette.searching")).not.toBe(t(lang, "palette.noResults"));
  });
  it("is as tall as what it holds, up to its max, and keeps the selected row in view", () => {
    // layout alone: cmdk's --cmdk-list-height is set in a requestAnimationFrame,
    // which a background window doesn't run, so the list kept an old height
    expect(paletteSrc).toContain('const PALETTE_LIST = "h-auto max-h-[300px]";');
    expect(paletteSrc).not.toMatch(/className=.*--cmdk-list-height/);
    // and the dialog around it is a flex column with an auto-height command:
    // as a grid with a 100%-tall child, WebKit never grew the row after open
    expect(commandUiSrc).toContain('className={cn("flex flex-col overflow-hidden p-0", className)}');
    expect(commandUiSrc).toContain('<Command shouldFilter={shouldFilter} vimBindings={false} className="h-auto ');
    expect(paletteSrc).toContain("<CommandList className={PALETTE_LIST}>");
    const effect = paletteSrc.slice(paletteSrc.indexOf("if (!p.open || !hits.length) return;"), paletteSrc.indexOf("}, [hits, p.open]);"));
    expect(effect).toContain('document.querySelector(SELECTED_ROW)?.scrollIntoView({ block: "nearest" })');
    expect(paletteSrc).toContain(`const SELECTED_ROW = '[cmdk-list] [cmdk-item][data-selected="true"]';`);
  });
});
