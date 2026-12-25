import { describe, expect, it } from "vitest";
import avatarSrc from "./components/AgentAvatar.tsx?raw";
import css from "./styles.css?raw";
import { GAZE_FIELD, gazeField, gazeOffset, moodAfter } from "./lib/agent-gaze";

// The helper agents see the cursor (owner, 2026-11-27, with a 100px field).

describe("a face's field of view", () => {
  it("is 100px for a 56px face, smaller for a small one", () => {
    expect(GAZE_FIELD).toBe(100);
    expect(gazeField(56)).toBe(100);
    expect(gazeField(24)).toBeLessThan(gazeField(56));
    expect(gazeField(64)).toBeGreaterThan(100);
  });

  it("turns the eyes toward the cursor, within their travel, and leans a little", () => {
    const right = gazeOffset(80, 0, 56);
    expect(right.x).toBeCloseTo(1.8, 1);
    expect(right.y).toBeCloseTo(0, 5);
    expect(right.lean).toBeGreaterThan(0);
    const up = gazeOffset(0, -80, 56);
    expect(up.y).toBeCloseTo(-1.3, 1);
    // right on the face: barely any travel
    expect(Math.abs(gazeOffset(4, 0, 56).x)).toBeLessThan(0.2);
    expect(Math.abs(gazeOffset(-9999, 0, 56).lean)).toBeLessThanOrEqual(5);
    expect(gazeOffset(10, 0, 56).near).toBeGreaterThan(gazeOffset(90, 0, 56).near);
  });

  it("dozes when left alone: awake at 4 s, drowsy at 8 s, asleep at 14 s", () => {
    expect(moodAfter(1000)).toBe("watch");
    expect(moodAfter(4000)).toBe("awake");
    expect(moodAfter(8000)).toBe("drowsy");
    expect(moodAfter(14_000)).toBe("sleep");
  });
});

describe("AgentAvatar", () => {
  it("follows only as an idle (or glad) face bigger than 16px, on screen, out of reduced motion", () => {
    expect(avatarSrc).toContain('const gazes = watch && !tiny && (state === "idle" || state === "done");');
    expect(avatarSrc).toContain("if (!gazes || still || !ref.current) return;");
    expect(avatarSrc).toContain("if (calm) return aim(0, 0, 0);");
    // a still cursor in the field keeps it awake
    expect(avatarSrc).toMatch(/if \(inside\.current\) \{\s*lastSeen\.current = Date\.now\(\);/);
  });

  it("closes its eyes asleep, half closes them drowsy, smiles when pointed at", () => {
    expect(avatarSrc).toContain('shownMood === "sleep" && !waking ? "closed" : shownMood === "drowsy" ? "sleepy" : shownMood === "glad" ? "happy" : EXPR[state]');
    expect(css).toContain('.agent-av[data-waking] .agent-lean { animation: av-wake');
    expect(css).toContain(".agent-av .agent-boop { animation: av-boop");
    expect(css).toContain(':root[data-motion="reduce"] .agent-av :is(.agent-gaze, .agent-lean) { transition: none; }');
  });
});
