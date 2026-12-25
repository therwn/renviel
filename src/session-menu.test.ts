import { describe, expect, it } from "vitest";
import { sessionMenu } from "./locales/session-menu";
import { DELETE_KEY, menuKeyOf } from "./components/SessionMenu";
import menuSrc from "./components/SessionMenu.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import appSrc from "./App.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import tabsSrc from "./components/SessionTabs.tsx?raw";
import ctxSrc from "./components/ui/context-menu.tsx?raw";
import css from "./styles.css?raw";

const plain = { metaKey: false, ctrlKey: false, altKey: false };

describe("session menu keys", () => {
  it("are single letters, different from each other in each language", () => {
    for (const lang of ["en", "tr"] as const) {
      const keys = Object.entries(sessionMenu[lang])
        .filter(([k]) => k.startsWith("sm.key."))
        .map(([, v]) => v.toLocaleLowerCase());
      expect(keys.length).toBe(5);
      for (const k of keys) expect([...k]).toHaveLength(1);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).not.toContain(DELETE_KEY);
    }
  });

  it("reads a letter, and Backspace or Delete as ⌫, never with a modifier", () => {
    expect(menuKeyOf({ ...plain, key: "P" })).toBe("p");
    expect(menuKeyOf({ ...plain, key: "ç" })).toBe("ç");
    expect(menuKeyOf({ ...plain, key: "Backspace" })).toBe(DELETE_KEY);
    expect(menuKeyOf({ ...plain, key: "Delete" })).toBe(DELETE_KEY);
    expect(menuKeyOf({ ...plain, metaKey: true, key: "p" })).toBeNull();
    expect(menuKeyOf({ ...plain, ctrlKey: true, key: "p" })).toBeNull();
    expect(menuKeyOf({ ...plain, key: "ArrowDown" })).toBeNull();
    expect(menuKeyOf({ ...plain, key: "Enter" })).toBeNull();
    expect(menuKeyOf({ ...plain, key: "1" })).toBeNull();
  });
});

describe("one session menu everywhere", () => {
  it("the row, its ⋯, the tabs and the chat's title all draw SessionMenuItems", () => {
    expect(sidebarSrc).toContain("<SessionMenuItems");
    expect(appSrc).toContain("<SessionMenuItems");
    expect(chatSrc).toContain("props.sessionMenu(");
    expect(tabsSrc).toContain("menu(");
    // the old builders are gone
    expect(sidebarSrc).not.toContain("const sessionMenuItems");
  });

  it("every menu that shows keys reads them", () => {
    // each content that draws a session's menu has menuKeys on it
    const menus = (src: string) => {
      const out: string[] = [];
      const re = /<(ContextMenuContent|DropdownMenuContent)\b/g;
      for (let m = re.exec(src); m; m = re.exec(src)) {
        const end = src.indexOf(`</${m[1]}>`, m.index);
        const body = src.slice(m.index, end);
        if (/sessionMenuFor\(|menu\((CONTEXT|DROPDOWN)_KIT\)|props\.sessionMenu\(|\{menu\(id\)\}/.test(body)) out.push(body);
      }
      return out;
    };
    const counts = { sidebar: menus(sidebarSrc), chat: menus(chatSrc), tabs: menus(tabsSrc) };
    expect(counts.sidebar).toHaveLength(3); // the row's right-click, its ⋯, an archived row
    expect(counts.chat).toHaveLength(2); // the title in the tab strip, and in the top bar
    expect(counts.tabs).toHaveLength(1);
    for (const tag of Object.values(counts).flat()) expect(tag).toContain("onKeyDown={menuKeys}");
  });

  it("a row shows ⋯ under the pointer, not Pin and Archive (they are in its menu)", () => {
    expect(sidebarSrc).toContain('aria-label={t("sm.more")}');
    expect(sidebarSrc).not.toMatch(/aria-label=\{t\("sidebar\.archive"\)\}/);
  });

  it("the title doesn't select its text on a right-click", () => {
    expect(chatSrc).toMatch(/onContextMenu=\{openTitleMenu\}/);
    expect(menuSrc).toContain("export function menuKeys");
  });

  // owner, 2026-12-08: a row's right-click still selected its title. WebKit
  // selects the word before `contextmenu`, so only user-select stops it.
  it("nothing a right-click menu opens on selects its words, fields still do", () => {
    expect(ctxSrc).toContain('className={cn("select-none", className)}');
    const base = css.slice(css.indexOf("@layer base"));
    expect(base).toMatch(/\[data-slot="context-menu-trigger"\] \{\s*-webkit-user-select: none;\s*user-select: none;/);
    for (const role of ["button", "tab", "menuitem", "option"]) expect(base).toContain(`[role="${role}"]`);
    expect(base).toMatch(/input, textarea, \[contenteditable\]:not\(\[contenteditable="false"\]\) \{\s*-webkit-user-select: text;\s*user-select: text;/);
  });

  it("keeps the submenu keys, Fork by the run, the ⋯ menu's peek and right-click, the rename field", () => {
    // a letter typed in "Open in" is the submenu's
    expect(menuSrc).toContain('closest("[data-radix-menu-content]") !== e.currentTarget');
    // Fork goes by the run, not the attention (needs-you while a turn waits on an approval)
    expect(sidebarSrc).toContain("!p.runningIds?.has(s.id)");
    expect(appSrc).toContain("const busy = runningIds.has(s.id);");
    expect(sidebarSrc).not.toMatch(/fork:[^\n]*state !== "running"/);
    // the ⋯ menu puts the peek away and keeps a right-click on it to itself
    expect(sidebarSrc).toContain("onOpenChange={(o) => o && onPeek(null)}");
    expect(sidebarSrc).toMatch(/onContextMenu=\{\(e\) => \{\s*e\.preventDefault\(\);\s*e\.stopPropagation\(\);/);
    // the rename field keeps the system's menu; the chat's tab listener skips fields
    expect(chatSrc).toContain('closest("input, textarea")');
    expect(chatSrc).toContain("onContextMenu={(e) => e.stopPropagation()}");
    // the front tab has its own menu too, for when no chat answers first
    expect(tabsSrc).toContain("disabled={!menu}");
  });
});

