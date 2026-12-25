import { describe, expect, it } from "vitest";
import { GLOBAL_BUDGET, MEMORY_FULL, PROJECT_BUDGET, budgetFor, noteCount, notesInTurn, proposalsFor } from "./lib/memory";
import { IMPORT_NEVER, parseSettingsImport } from "./lib/settings-import";
import memoryRs from "../src-tauri/src/memory.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import type { MemoryProposal } from "./api";

const p = (id: string, key: string): MemoryProposal => ({ id, key, folder: "", text: "x", from_session: "s", at: 0 });

describe("memory", () => {
  it("counts notes and shows a session its project's and the global proposals", () => {
    expect(noteCount("- a\n\n- b\n")).toBe(2);
    expect(proposalsFor([p("1", "global"), p("2", "app-1"), p("3", "other-2")], "app-1").map((x) => x.id)).toEqual(["1", "2"]);
    expect(proposalsFor([p("1", "global"), p("2", "app-1")], null).map((x) => x.id)).toEqual(["1"]);
  });

  it("counts only the notes turns carry, with the backend's budgets", () => {
    expect(memoryRs).toContain(`pub const GLOBAL_BUDGET: usize = ${GLOBAL_BUDGET};`);
    expect(memoryRs).toContain(`pub const PROJECT_BUDGET: usize = ${PROJECT_BUDGET};`);
    expect(memoryRs).toContain(`pub const FULL: &str = "${MEMORY_FULL}";`);
    expect(budgetFor("global")).toBe(GLOBAL_BUDGET);
    expect(budgetFor("app-0123")).toBe(PROJECT_BUDGET);
    expect(notesInTurn("- a\n- b\n", 800)).toBe(2);
    // 100 lines of 9 characters + a line break: the first 800 hold 80 of them
    const long = Array.from({ length: 100 }, (_, i) => `- note ${String(i).padStart(2, "0")}`).join("\n");
    expect(notesInTurn(long, 800)).toBe(80);
    expect(notesInTurn(long, 805)).toBe(80); // a half line is cut off at the last line break
    // one huge line: its start still goes in, so it counts
    expect(notesInTurn("x".repeat(2000), 800)).toBe(1);
  });

  it("never lets an imported file accept proposals by itself", () => {
    expect(IMPORT_NEVER).toContain("memory_auto_accept");
    expect(parseSettingsImport({ theme: "dark", memory_off: ["a-1"] }).memory_off).toEqual(["a-1"]);
  });

  it("goes in front of turns with the custom instructions, and keys are never paths", () => {
    expect(mainRs).toContain("memory::turn_block(&session, &settings)");
    expect(memoryRs).toContain("pub fn valid_key");
    expect(memoryRs).toMatch(/memory_auto_accept/);
  });
});
