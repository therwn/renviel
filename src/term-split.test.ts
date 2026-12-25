import { describe, expect, it } from "vitest";
import { select, toggleSplit, withNew, without, type TermList } from "./lib/term-split";

const one: TermList = { ids: ["a"], active: "a", pair: null };

describe("terminal split", () => {
  it("splits with a new shell beside the active one, and closes the split again", () => {
    const s = toggleSplit(one, "b");
    expect(s).toEqual({ ids: ["a", "b"], active: "b", pair: ["a", "b"] });
    // closing it keeps both shells, the focused one stays on screen
    expect(toggleSplit(s, "x")).toEqual({ ids: ["a", "b"], active: "b", pair: null });
  });

  it("a split with no shell yet just opens one", () => {
    expect(toggleSplit({ ids: [], active: null, pair: null }, "a")).toEqual({ ids: ["a"], active: "a", pair: null });
  });

  it("a pane click moves the focus; a tab off screen replaces the active pane", () => {
    const s: TermList = { ids: ["a", "b", "c"], active: "b", pair: ["a", "b"] };
    expect(select(s, "a")).toMatchObject({ active: "a", pair: ["a", "b"] });
    expect(select(s, "c")).toMatchObject({ active: "c", pair: ["a", "c"] });
    expect(select(s, "nope")).toBe(s);
  });

  it("a new shell while split goes into the active pane", () => {
    const s: TermList = { ids: ["a", "b"], active: "a", pair: ["a", "b"] };
    expect(withNew(s, "c")).toEqual({ ids: ["a", "b", "c"], active: "c", pair: ["c", "b"] });
  });

  it("closing half of a split closes the split, the other half keeps the focus", () => {
    const s: TermList = { ids: ["a", "b", "c"], active: "a", pair: ["a", "b"] };
    expect(without(s, "a")).toEqual({ ids: ["b", "c"], active: "b", pair: null });
    expect(without(s, "c")).toEqual({ ids: ["a", "b"], active: "a", pair: ["a", "b"] });
    expect(without(one, "a")).toEqual({ ids: [], active: null, pair: null });
  });
});
