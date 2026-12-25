import { describe, expect, it } from "vitest";
import appSrc from "./App.tsx?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import menusRs from "../src-tauri/src/native_menus.rs?raw";
import infoPlist from "../src-tauri/Info.plist?raw";

describe("the OS's menus follow the UI's language", () => {
  it("the main window tells the backend the language it shows, resolved", () => {
    expect(appSrc).toContain("const menuLang = resolveLang(language);");
    expect(appSrc).toContain("api.setMenuLanguage(menuLang)");
    expect(mainRs).toMatch(/\n\s+set_menu_language,\n/);
  });

  it("the tray menu and the macOS menu bar are built from native_menus.rs, never in fixed English", () => {
    expect(mainRs).not.toContain('"Show Renviel"');
    expect(mainRs).not.toContain('"Quit Renviel"');
    expect(mainRs).toContain("TrayIconBuilder::with_id(native_menus::TRAY_ID)");
    expect(mainRs).toContain("native_menus::apply(app.handle(), menu_lang)");
    // the standard edit items text fields need on macOS stay
    for (const item of ["undo", "redo", "cut", "copy", "paste", "select_all"]) expect(menusRs).toContain(`P::${item}(app, Some(w.${item}))`);
  });

  it("AppKit's own menu items (Start Dictation, Minimize All…) speak the UI's language too", () => {
    // the bundle says it has Turkish, or AppKit stays English on a Turkish Mac
    expect(infoPlist).toMatch(/<key>CFBundleLocalizations<\/key>\s*<array>\s*<string>en<\/string>\s*<string>tr<\/string>/);
    // a chosen language is pinned before AppKit starts, and again on a change
    const boot = mainRs.slice(mainRs.indexOf("let store = store::Store::load();"), mainRs.indexOf("let builder = tauri::Builder::default();"));
    expect(boot).toContain("native_menus::pin_appkit_language(&store.settings.language);");
    const cmd = mainRs.slice(mainRs.indexOf("fn set_menu_language("), mainRs.indexOf("fn get_settings("));
    expect(cmd).toContain("native_menus::pin_appkit_language(&setting);");
    expect(menusRs).toContain("None => defaults.removeObjectForKey(&key),");
  });
});
