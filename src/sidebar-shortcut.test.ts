import { describe, expect, it } from "vitest";
import { isSidebarShortcut } from "./components/ui/sidebar";

function key(init: Partial<KeyboardEvent> & { inTerm?: boolean }): KeyboardEvent {
  const target = {
    closest: (sel: string) => (init.inTerm && sel === "[data-terminal]" ? {} : null),
  };
  return {
    key: "b",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target,
    ...init,
  } as unknown as KeyboardEvent;
}

describe("sidebar shortcut", () => {
  it("is ⌘B on macOS and Ctrl+B on Windows", () => {
    expect(isSidebarShortcut(key({ metaKey: true }), true)).toBe(true);
    expect(isSidebarShortcut(key({ ctrlKey: true }), false)).toBe(true);
    // Ctrl+B on a Mac is a text field's back-one-character
    expect(isSidebarShortcut(key({ ctrlKey: true }), true)).toBe(false);
  });

  it("leaves Ctrl+Alt+B to the right dock", () => {
    expect(isSidebarShortcut(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isSidebarShortcut(key({ metaKey: true, altKey: true }), true)).toBe(false);
  });

  it("ignores Shift, a bare b and Ctrl+B in the terminal", () => {
    expect(isSidebarShortcut(key({ ctrlKey: true, shiftKey: true, key: "B" }), false)).toBe(false);
    expect(isSidebarShortcut(key({}), false)).toBe(false);
    expect(isSidebarShortcut(key({ ctrlKey: true, inTerm: true }), false)).toBe(false);
    // ⌘B still works from the terminal on macOS, like the app's other ⌘ keys.
    expect(isSidebarShortcut(key({ metaKey: true, inTerm: true }), true)).toBe(true);
  });
});
