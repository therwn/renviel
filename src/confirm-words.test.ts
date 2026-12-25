import { afterEach, describe, expect, it } from "vitest";
import { setCurrentLanguage } from "./i18n";
import { CONFIRM_YES, confirmNo, confirmYes } from "./lib/confirm-words";

const files = import.meta.glob("./**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** each `confirmDialog(…)` call of `src`, with its arguments */
function calls(src: string): string[] {
  const out: string[] = [];
  for (let at = src.indexOf("confirmDialog("); at !== -1; at = src.indexOf("confirmDialog(", at + 1)) {
    let depth = 0;
    let end = src.indexOf("(", at);
    do {
      if (src[end] === "(") depth++;
      if (src[end] === ")") depth--;
      end++;
    } while (depth > 0 && end < src.length);
    out.push(src.slice(at, end));
  }
  return out;
}

describe("a yes / no question", () => {
  afterEach(() => setCurrentLanguage("en"));

  it("names what its yes button does, everywhere it is asked", () => {
    let asked = 0;
    for (const [file, src] of Object.entries(files)) {
      if (file.includes(".test.") || file === "./api.ts") continue;
      for (const call of calls(src)) {
        if (call === "confirmDialog()") continue;
        asked++;
        expect(call, file).toMatch(/\byes: /);
      }
    }
    expect(asked).toBeGreaterThan(25);
  });

  it("says it in both languages, and discarding edits can't be read as cancelling them", () => {
    for (const lang of ["en", "tr"]) {
      setCurrentLanguage(lang);
      for (const y of CONFIRM_YES) expect(confirmYes(y), y).not.toBe(confirmYes(undefined));
      expect(confirmNo("discardEdits")).not.toBe(confirmNo("delete"));
    }
    expect(confirmYes("discardEdits")).toBe("Değişiklikleri at");
    expect(confirmNo("discardEdits")).toBe("Düzenlemeye dön");
    expect(confirmNo("delete")).toBe("Vazgeç");
  });
});
