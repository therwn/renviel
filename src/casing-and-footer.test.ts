import { describe, expect, it } from "vitest";
import { BINDINGS } from "./lib/keybindings";
import customizeSrc from "./components/CustomizePage.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import sidebarUi from "./components/ui/sidebar.tsx?raw";
import appSrc from "./App.tsx?raw";

const components = import.meta.glob("./components/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

// owner, 2026-12-24: small headings in capitals read as an old interface, and
// Turkish capitals broke English words and the brand ("SKİLLS", "RENVİEL")
describe("headings", () => {
  it("are written as they are, never in capitals", () => {
    for (const [f, src] of Object.entries(components))
      for (const l of src.split("\n"))
        if (/["\s]uppercase["\s]/.test(l) && /className|"/.test(l) && !/^\s*(\/\/|\*)/.test(l))
          // what stays: a badge (a plan, a provider's id, a severity) and a site's first letter
          expect(l, f).toMatch(/lang="en"|rounded px-1\.5 py-px|rounded-full/);
  });

  it("stand over a group in a menu only when the menu has another group", () => {
    for (const [f, src] of Object.entries(components)) {
      if (f.includes("/ui/")) continue;
      for (const m of src.matchAll(/<DropdownMenu(?:Sub)?Content[\s\S]*?<\/DropdownMenu(?:Sub)?Content>/g)) {
        const heads = m[0].match(/<DropdownMenuLabel\b/g)?.length ?? 0;
        // one heading alone repeats the button that opened the menu; the
        // account's own name on top of its menu isn't a heading
        if (heads === 1) expect(m[0], f).toMatch(/profileLines\(pr\)|account\.email/);
      }
    }
  });
});

describe("Customize and the sidebar's bottom", () => {
  it("shows no count on Discover", () => {
    expect(customizeSrc).toMatch(/\{ v: "discover", l: t\("custom\.view\.discover"\) \}/);
  });

  // the rail's bottom since 2026-11-26: always on screen, whatever the height
  it("ends the rail with Usage, Settings and the person, always on screen", () => {
    expect(sidebarSrc).not.toContain("AttentionChip");
    const bottom = sidebarSrc.slice(sidebarSrc.indexOf("{/* always on screen, whatever the height */}"));
    expect(bottom.slice(0, 200)).toContain('className="flex shrink-0 flex-col');
    expect(bottom).toContain("<ProfileMenu");
    expect(bottom.indexOf('onClick={() => p.onOpenSettings("usage")}')).toBeLessThan(bottom.indexOf("<ProfileMenu"));
    // the top and the accounts scroll instead
    expect(sidebarSrc).toContain('className="flex min-h-0 w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto');
    // the menu: Settings with its shortcut, Usage, language, help, sign out
    for (const k of ['useBindingLabel("settings")', '"profile.language"', '"profile.help"', '"profile.changelog"', '"settings.account.signOut"', '"profile.signIn"'])
      expect(sidebarSrc).toContain(k);
    // a line on its right edge parts the sidebar from the chat
    expect(sidebarUi).toContain("group-data-[side=left]:border-r");
    expect(sidebarUi).not.toContain("group-data-[side=left]:border-none");
    // ⌘, opens Settings; the chrome by the lights keeps the toggle and search
    expect(appSrc).toMatch(/settings: \(\) => setShowSettings\(true\)/);
    expect(BINDINGS.find((b) => b.id === "settings")?.def).toBe("Mod+,");
    expect(appSrc).not.toMatch(/<FloatingChrome[^>]*onSettings/);
  });
});
