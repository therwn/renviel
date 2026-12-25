import { describe, expect, it } from "vitest";
import { parseSettingsImport, reviewImport, SettingsImportError } from "./lib/settings-import";

// Settings → Data → Branch folders' automatic cleanup (worktrees.rs
// start_cleanup): the setting removes folders, so a settings file never sets it.

describe("the branch folder cleanup setting", () => {
  it("is checked in a file and never taken from it", () => {
    const file = parseSettingsImport({ theme: "light", worktree_cleanup: { after_days: 7, on_merge: true } });
    expect(file.worktree_cleanup).toEqual({ after_days: 7, on_merge: true });
    const out = reviewImport(file, true);
    expect("worktree_cleanup" in out).toBe(false);
    expect(out.theme).toBe("light");
  });

  it("refuses a value that isn't a whole number of days up to a year", () => {
    for (const bad of [{ after_days: -1, on_merge: false }, { after_days: 1.5, on_merge: false }, { after_days: 400, on_merge: false }, { after_days: 7 }, "7"]) {
      expect(() => parseSettingsImport({ theme: "dark", worktree_cleanup: bad })).toThrow(SettingsImportError);
    }
  });
});
