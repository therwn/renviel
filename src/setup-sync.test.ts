import { describe, expect, it } from "vitest";
import { itemsLabel, syncedWhen } from "./lib/setup-sync";

describe("setup sync labels", () => {
  it("lists the items, counting only the folders", () => {
    const items = [
      { name: "CLAUDE.md", files: 1 },
      { name: "skills", files: 12 },
      { name: "hooks", files: 1 },
    ];
    expect(itemsLabel(items, (n) => `${n} files`)).toBe("CLAUDE.md, skills (12 files), hooks");
    expect(itemsLabel([], (n) => `${n}`)).toBe("");
  });

  it("shows today's time alone and another day with its date, in the UI language", () => {
    const now = new Date(2026, 9, 1, 15, 0).getTime();
    const today = syncedWhen(new Date(2026, 9, 1, 9, 5).getTime(), "en", now);
    const other = syncedWhen(new Date(2026, 8, 20, 9, 5).getTime(), "en", now);
    expect(today).toMatch(/9:05/);
    expect(today).not.toMatch(/2026/);
    expect(other).toMatch(/Sep/);
    expect(other).toMatch(/2026/);
    expect(syncedWhen(new Date(2026, 8, 20, 9, 5).getTime(), "tr", now)).toMatch(/Eyl/);
  });
});
