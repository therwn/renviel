import { describe, expect, it } from "vitest";
import { t } from "./i18n";
import grokStream from "../src-tauri/src/grok_stream.rs?raw";
import { turnErrorPage, turnErrorText } from "./lib/turn-error";

describe("a turn's error", () => {
  it("in a folder that is gone says so in the UI's language, with the folder", () => {
    const said = "The folder isn't there any more: /Users/demo/old";
    for (const lang of ["en", "tr"] as const) {
      const text = turnErrorText(said, (k, v) => t(lang, k, v));
      expect(text).toContain("/Users/demo/old");
      expect(text).not.toBe(said);
    }
  });

  it("of a GitHub account without Copilot says what to do, above the CLI's own words", () => {
    const said = "Your Copilot CLI policy setting may be preventing access. This can happen when:\n  • …";
    for (const lang of ["en", "tr"] as const) {
      const [first, ...rest] = turnErrorText(said, (k, v) => t(lang, k, v)).split("\n");
      expect(first).toContain("GitHub");
      expect(rest.join("\n")).toBe(said);
    }
    expect(turnErrorPage(said)).toBe("https://github.com/settings/copilot");
    expect(turnErrorPage("FAIL")).toBeNull();
  });

  it("at a step Grok can't ask about names the mode that runs it", () => {
    // grok_stream.rs NEEDS_APPROVAL
    const said = /NEEDS_APPROVAL: &str = "([^"]+)"/.exec(grokStream)?.[1] ?? "";
    expect(said).not.toBe("");
    for (const lang of ["en", "tr"] as const) {
      const text = turnErrorText(said, (k, v) => t(lang, k, v));
      expect(text).toContain("YOLO");
      if (lang === "tr") expect(text).not.toBe(said);
    }
  });

  it("at a step a hook asks about in YOLO doesn't name YOLO", () => {
    const said = /HOOK_NEEDS_APPROVAL: &str = "([^"]+)"/.exec(grokStream)?.[1] ?? "";
    expect(said).not.toBe("");
    const tr = turnErrorText(said, (k, v) => t("tr", k, v));
    expect(tr).toContain("hook");
    expect(tr).not.toContain("YOLO");
    expect(turnErrorText(said, (k, v) => t("en", k, v))).toBe(said);
  });

  it("from a CLI stays as it was printed", () => {
    expect(turnErrorText("Error: exit code 1\nFAIL", () => "?")).toBe("Error: exit code 1\nFAIL");
  });
});
