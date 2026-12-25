import { describe, expect, it } from "vitest";
import { NOTES_SHOWN as FEED_SHOWN } from "../src-tauri/scripts/release-feed.mjs";
import { NOTES_SHOWN, shownNotes } from "./lib/update-notes";

describe("what the update dialog shows of a release's notes", () => {
  it("is the limit release.sh warns about", () => {
    expect(NOTES_SHOWN).toBe(FEED_SHOWN);
  });
  it("shows short notes whole, trimmed", () => {
    expect(shownNotes("  Fixes.\n\n- a\n- b \n")).toBe("Fixes.\n\n- a\n- b");
  });
  it("cuts a long text at a line break and says so", () => {
    const line = "- a line of the notes that is fairly ordinary";
    const text = Array.from({ length: 60 }, (_, i) => `${line} ${i}`).join("\n");
    const out = shownNotes(text);
    expect(out.length).toBeLessThanOrEqual(NOTES_SHOWN + 1);
    expect(out.endsWith("…")).toBe(true);
    // never ends in the middle of a line
    const lines = text.split("\n");
    expect(lines).toContain(out.slice(0, -1).split("\n").pop());
  });
  it("cuts mid-line only when there is no usable line break", () => {
    const out = shownNotes("x".repeat(NOTES_SHOWN + 400));
    expect(out).toBe("x".repeat(NOTES_SHOWN) + "…");
  });
});
