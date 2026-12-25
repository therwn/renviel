// A saved prompt can't take the name of one of Renviel's own slash commands:
// the / menu hides it behind the built-in, so Settings → Shortcuts refuses
// the name. One list for both (lib/slash-commands.ts).
import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import modalSrc from "./components/SettingsModal.tsx?raw";
import { BUILTIN_COMMANDS, isBuiltinCommand } from "./lib/slash-commands";
import { settings } from "./locales/settings";

describe("built-in slash commands", () => {
  it("lists every command the composer's / menu offers", () => {
    const start = chatSrc.indexOf("const builtins: {");
    const block = chatSrc.slice(start, chatSrc.indexOf("];", start));
    const names = [...block.matchAll(/\{ name: "([a-z]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(5);
    expect([...names].sort()).toEqual([...BUILTIN_COMMANDS].sort());
  });

  it("refuses those names for a saved prompt, in any case", () => {
    for (const n of ["undo", "fork", "notes", "switch", "Undo", " rename "]) expect(isBuiltinCommand(n)).toBe(true);
    for (const n of ["review", "undo-all", "forks", ""]) expect(isBuiltinCommand(n)).toBe(false);
    expect(modalSrc).toContain("const scBuiltin = !scNameInvalid && isBuiltinCommand(scName);");
    expect(modalSrc).toContain('T("settings.shortcuts.builtin", { name: scName })');
    expect(settings.en["settings.shortcuts.builtin"]).toContain("{name}");
    expect(settings.tr["settings.shortcuts.builtin"]).toContain("{name}");
  });
});
