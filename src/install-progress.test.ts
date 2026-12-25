// One-click installs: the events become a stage, a percentage, bytes, a time
// left and a clock (lib/install-progress.ts); the backend reports the bytes.
import { describe, expect, it } from "vitest";
import { fmtBytes, fmtClock, installView, trackInstall } from "./lib/install-progress";
import installer from "../src-tauri/src/installer.rs?raw";

describe("install progress", () => {
  it("measures the download against its size and estimates what is left", () => {
    let tr = trackInstall(undefined, { provider: "codex", stage: "waiting", after: "claude" }, 0);
    expect(tr.stage).toBe("waiting");
    expect(tr.after).toBe("claude");
    tr = trackInstall(tr, { provider: "codex", stage: "package" }, 2000);
    expect(tr.startedAt).toBe(0); // the clock runs from the start, not the stage
    tr = trackInstall(tr, { provider: "codex", progress: { done: 0, total: 100_000_000 } }, 3000);
    tr = trackInstall(tr, { provider: "codex", progress: { done: 40_000_000, total: 100_000_000 } }, 7000);
    const v = installView(tr, 7000);
    expect(v.pct).toBe(40);
    expect(v.eta).toBe(6); // 10 MB/s, 60 MB to go
    expect(v.elapsed).toBe(7000);
    // a new stage starts its bytes afresh
    expect(trackInstall(tr, { provider: "codex", stage: "node" }, 8000).done).toBeUndefined();
  });

  it("never claims 100% before it is done, and says nothing when the size isn't known", () => {
    const over = trackInstall({ startedAt: 0 }, { provider: "codex", progress: { done: 160, total: 140 } }, 1000);
    expect(installView(over, 5000).pct).toBe(99);
    expect(installView(over, 5000).eta).toBeUndefined();
    const unknown = trackInstall({ startedAt: 0 }, { provider: "codex", progress: { done: 9_000_000, total: 0 } }, 1000);
    expect(installView(unknown, 5000)).toEqual({ done: 9_000_000, elapsed: 5000 });
    // too soon for a rate
    const early = trackInstall({ startedAt: 0 }, { provider: "codex", progress: { done: 10, total: 100 } }, 1000);
    expect(installView(trackInstall(early, { provider: "codex", progress: { done: 20, total: 100 } }, 2000), 2000).eta).toBeUndefined();
  });

  it("formats sizes and the clock", () => {
    expect(fmtBytes(512_000)).toBe("512 KB");
    expect(fmtBytes(9_400_000)).toBe("9.4 MB");
    expect(fmtBytes(140_709_294)).toBe("141 MB");
    expect(fmtBytes(1_200_000_000)).toBe("1.2 GB");
    expect(fmtClock(7_400)).toBe("0:07");
    expect(fmtClock(102_000)).toBe("1:42");
  });

  it("is reported by the installer for the Node.js and npm downloads", () => {
    expect(installer).toContain('"progress": { "done": done, "total": total }');
    expect(installer).toContain('OsString::from("--cache")');
    expect(installer).toContain('"stage": "waiting"');
    expect(installer).toContain('"stage": "script"');
  });
});
