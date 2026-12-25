import { describe, expect, it } from "vitest";
import { altKey, altModKey, modKey, nativePath } from "./platform";

describe("shortcut labels", () => {
  it("name the Option key on macOS and Alt on Windows", () => {
    expect(altKey("↑/↓", true)).toBe("⌥↑/↓");
    expect(altKey("↑/↓", false)).toBe("Alt+↑/↓");
    expect(modKey("K", true)).toBe("⌘K");
    expect(modKey("K", false)).toBe("Ctrl+K");
    expect(altModKey("B", true)).toBe("⌥⌘B");
    expect(altModKey("B", false)).toBe("Ctrl+Alt+B");
  });
});

describe("nativePath", () => {
  it("gives a Windows path one spelling and leaves a macOS one alone", () => {
    expect(nativePath("C:/x/a.ts")).toBe(String.raw`C:\x\a.ts`);
    expect(nativePath(String.raw`C:\x/src/a.ts`)).toBe(String.raw`C:\x\src\a.ts`);
    expect(nativePath(String.raw`\\srv\share/a.ts`)).toBe(String.raw`\\srv\share\a.ts`);
    expect(nativePath("/Users/x/a.ts")).toBe("/Users/x/a.ts");
    expect(nativePath("src/a.ts")).toBe("src/a.ts");
  });
});
