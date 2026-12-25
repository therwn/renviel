import { describe, expect, it } from "vitest";
import buttonSrc from "./components/ui/button.tsx?raw";
import inputSrc from "./components/ui/input.tsx?raw";
import groupSrc from "./components/ui/input-group.tsx?raw";
import selectSrc from "./components/ui/select.tsx?raw";
import partsSrc from "./components/SettingsParts.tsx?raw";
import usageSrc from "./components/UsagePage.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import welcomeSrc from "./components/Welcome.tsx?raw";
import faqSrc from "./components/FaqLink.tsx?raw";
import reasonSrc from "./components/ReasoningDisclosure.tsx?raw";
import chromeSrc from "./lib/chrome.ts?raw";

// Owner's call: three control heights, 24 / 28 / 32, and nothing to click
// smaller than 24×24
const components = import.meta.glob(["./components/**/*.tsx", "!./components/ui/command.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("control heights", () => {
  it("are 24, 28 or 32 in the primitives", () => {
    const sizes = buttonSrc.slice(buttonSrc.indexOf("size: {"), buttonSrc.indexOf("},", buttonSrc.indexOf("size: {")));
    for (const h of sizes.match(/\b(?:h|size)-(\d+)\b/g) ?? []) expect(["h-6", "h-7", "h-8", "size-7", "size-8"], h).toContain(h);
    expect(inputSrc).toContain("border-input h-8 w-full");
    expect(groupSrc).toContain('"h-8 min-w-0 has-[>textarea]:h-auto"');
    expect(selectSrc).toContain("data-[size=default]:h-8");
    expect(selectSrc).toContain("data-[size=sm]:h-7");
  });

  it("aren't set off the scale on a control", () => {
    for (const [path, src] of Object.entries(components)) expect(src, path).not.toMatch(/<(Button|Input|SelectTrigger|InputGroup)\b[^>]*className="[^"]*\bh-(5|9|10|11|12)\b/);
  });

  it("give every small control a 24px target", () => {
    // the switch is 24px tall
    expect(partsSrc).toContain('"relative h-6 w-10 shrink-0 rounded-full transition-colors"');
    // the shared hit area, and where targets were too small
    expect(chromeSrc).toContain("export const HIT_24 =");
    expect(faqSrc).toContain("HIT_24,");
    expect(usageSrc).toContain('className="grid size-6 place-items-center rounded-md');
    expect(partsSrc).toContain('className="absolute right-1 top-1/2 grid size-6 -translate-y-1/2');
    expect(settingsSrc).toContain('"inline-flex h-6 items-center gap-1.5 rounded-full border');
    expect(welcomeSrc).toContain("mx-auto block min-h-6");
    expect(reasonSrc).toContain("flex min-h-6 min-w-0");
  });
});
