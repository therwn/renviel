import { describe, expect, it } from "vitest";
import tasksSrc from "./components/TasksPanel.tsx?raw";
import overviewSrc from "./components/OverviewPanel.tsx?raw";
import compareSrc from "./components/Compare.tsx?raw";
import pollSrc from "./lib/running-turns.ts?raw";

// one poll of the running turns per window, and no idle ticking
describe("the running turns", () => {
  it("are read by one shared poll, not one per panel", () => {
    for (const src of [tasksSrc, overviewSrc, compareSrc]) {
      expect(src).toContain("useRunningTurns(");
      expect(src).not.toContain(".runningTurns()");
    }
    // the shortest interval asked for, only while someone listens, not while hidden
    expect(pollSrc).toContain("Math.min(...[...subs].map((s) => s.every))");
    expect(pollSrc).toContain("if (!subs.size) return;");
    expect(pollSrc).toContain("document.hidden");
  });

  it("don't redraw the Tasks panel every second while nothing runs", () => {
    expect(tasksSrc).toContain("const ticking = visible && turns.length > 0;");
  });
});

import layersSrc from "./lib/layers.ts?raw";
describe("the dialog layer watch", () => {
  it("looks once a frame, not at every DOM change", () => {
    expect(layersSrc).toContain("const mo = new MutationObserver(schedule);");
    expect(layersSrc).toContain("raf = requestAnimationFrame(");
  });
});

import scSrc from "./components/SourceControl.tsx?raw";
describe("the Changes panel", () => {
  it("reads git and the pull request only while it is on screen", () => {
    expect(scSrc).toContain("if (visible) void load();\n  }, [load, session.updated_at, visible]);");
  });
});

import modalSrc from "./components/SettingsModal.tsx?raw";
import islandFeedSrc from "./hooks/useIslandFeed.ts?raw";
describe("per-render work", () => {
  it("is done once per change", () => {
    expect(modalSrc).toContain("const baseJson = useMemo(() => JSON.stringify(base), [base]);");
    expect(modalSrc).toContain("const settingsDirty = useMemo(() => JSON.stringify(s) !== baseJson, [s, baseJson]);");
    expect(islandFeedSrc).toContain("const key = useMemo(() => JSON.stringify(feed), [feed]);");
    expect(scSrc).toContain("const hit = suggested.get(session);");
  });
});
