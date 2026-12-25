import { describe, expect, it } from "vitest";
import conf from "../../src-tauri/tauri.conf.json";
import { wantsSystemMenu } from "./page-menu";

const at = (inside: boolean) => ({ closest: () => (inside ? {} : null) }) as unknown as Element;

describe("the web view's own menu and keys", () => {
  it("opens only on a field, a picture or selected text", () => {
    expect(wantsSystemMenu(at(false), "")).toBe(false);
    expect(wantsSystemMenu(null, " \n")).toBe(false);
    expect(wantsSystemMenu(at(true), "")).toBe(true);
    expect(wantsSystemMenu(at(false), "a word")).toBe(true);
  });

  it("F5, Ctrl+R and Ctrl+P do nothing on Windows", () => {
    expect(conf.app.windows[0].browserAcceleratorKeys).toBe(false);
  });
});
