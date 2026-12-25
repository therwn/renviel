import { describe, expect, it } from "vitest";
import { parseSettingsImport, SettingsImportError } from "./lib/settings-import";
import { dict } from "./i18n";

// Claude's task list reaches the plan card (src-tauri/src/task_list.rs): the
// setting that switches the CLI's own task tools on, and the card's "waiting"
// marker for a task that is blocked by an open one.

describe("claude_task_list setting", () => {
  it("is imported as a boolean and refused as anything else", () => {
    expect(parseSettingsImport({ settings: { theme: "dark", claude_task_list: false } })).toEqual({ theme: "dark", claude_task_list: false });
    expect(parseSettingsImport({ theme: "dark", claude_task_list: true })).toEqual({ theme: "dark", claude_task_list: true });
    try {
      parseSettingsImport({ settings: { theme: "dark", claude_task_list: "on" } });
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(SettingsImportError);
      expect((e as SettingsImportError).field).toBe("claude_task_list");
    }
  });

  it("has its strings in both languages", () => {
    for (const lang of ["en", "tr"] as const) {
      const d = dict[lang] as Record<string, string>;
      for (const k of ["claudeTasks.setting", "claudeTasks.settingDesc", "chat.plan.blocked", "chat.plan.status.blocked"]) {
        expect(d[k], `${lang} ${k}`).toBeTruthy();
      }
    }
  });
});
