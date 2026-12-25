import { describe, expect, it } from "vitest";
import { EARLY_KEY_MS, swallowEarlyKey } from "./lib/early-keys";
import cuSrc from "./components/ComputerUseAsk.tsx?raw";
import imgSrc from "./components/ImageGenAsk.tsx?raw";
import devSrc from "./components/DeviceAsk.tsx?raw";
import confirmSrc from "./components/ConfirmHost.tsx?raw";
import appSrc from "./App.tsx?raw";

// a question an agent raises while the person types in
// the message box must not be answered by their next Enter or Space.
describe("questions an agent raises", () => {
  it("ignore Enter and Space for a moment after they open", () => {
    for (const k of ["Enter", " ", "Spacebar"]) {
      expect(swallowEarlyKey(k, 0)).toBe(true);
      expect(swallowEarlyKey(k, EARLY_KEY_MS - 1)).toBe(true);
      expect(swallowEarlyKey(k, EARLY_KEY_MS)).toBe(false);
    }
    expect(swallowEarlyKey("Escape", 0)).toBe(false);
    expect(swallowEarlyKey("Tab", 0)).toBe(false);
  });

  it("start with the refusing button focused, never the allowing one", () => {
    for (const [src, no, yes] of [
      [cuSrc, 'onAnswer("no")} autoFocus', 'onAnswer("once")} autoFocus'],
      [imgSrc, 'onAnswer("no")} autoFocus', 'onAnswer("once")} autoFocus'],
      [devSrc, 'onAnswer("no")} autoFocus', 'onAnswer("once")} autoFocus'],
    ] as const) {
      expect(src).toContain(no);
      expect(src).not.toContain(yes);
      expect(src).toContain("useEarlyKeyGuard(request)");
      expect(src).toContain("{...guard}");
    }
    // the shared yes / no question: Cancel first when an agent asked
    expect(confirmSrc).toContain("(cur.fromAgent ? no : ok).current?.focus();");
    expect(confirmSrc).toContain("{...(cur.fromAgent ? guard : {})}");
    // the agent browser's "may it open this host?" is such a question
    expect(appSrc).toMatch(/confirmDialog\(tt\("agentBrowser\.ask"[^;]*\{ yes: "allow", fromAgent: true \}\)/);
  });
});
