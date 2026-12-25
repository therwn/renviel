// Settings → Storage (owner, 2026-11-27): disk usage per provider. The scan is
// disk_usage.rs (its own Rust tests); here the page's bar, its place in
// Settings, and that it never deletes anything. AGENTS.md → Storage.
import { describe, expect, it } from "vitest";
import { storageSlices, STORAGE_COLORS } from "./lib/storage";
import type { DiskUsage } from "./api";
import pageSrc from "./components/StoragePage.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import mainSrc from "../src-tauri/src/main.rs?raw";
import scanSrc from "../src-tauri/src/disk_usage.rs?raw";

const u: DiskUsage = {
  total: 0,
  sessions: [],
  areas: [
    { kind: "app", ids: ["app"], provider: null, path: "/a", shared: false, bytes: 100, parts: [] },
    { kind: "account", ids: ["p1"], provider: "codex", path: "/b", shared: false, bytes: 300, parts: [] },
    { kind: "account", ids: ["p2"], provider: "codex", path: "/c", shared: false, bytes: 200, parts: [] },
    { kind: "account", ids: ["p3"], provider: "claude", path: "/d", shared: true, bytes: 0, parts: [] },
    { kind: "cli", ids: ["cli"], provider: null, path: "/e", shared: false, bytes: 50, parts: [] },
  ],
};

describe("Settings → Storage", () => {
  it("sums a provider's accounts into one slice, largest first, empty ones left out", () => {
    const s = storageSlices(u, (k) => k);
    expect(s.map((x) => [x.key, x.bytes])).toEqual([["codex", 500], ["app", 100], ["cli", 50]]);
    expect(s[0].color).toBe(STORAGE_COLORS.codex);
    expect(s[1].label).toBe("storage.app");
  });

  it("is a page of its own in the Usage group, found by its words in both languages", () => {
    expect(settingsSrc).toContain('{ id: "storage", label: "settings.cat.storage", icon: HardDrive }');
    expect(settingsSrc).toMatch(/storage:\s*\n\s*"storage disk usage/);
    expect(settingsSrc).toContain("depolama disk kullanımı");
    expect(mainSrc).toMatch(/\n            disk_usage,\n/);
  });

  it("only reads: no delete, move or write anywhere in it", () => {
    expect(pageSrc).not.toMatch(/api\.(delete|remove|clear|trash)/i);
    const body = scanSrc.slice(0, scanSrc.indexOf("#[cfg(test)]"));
    expect(body).not.toMatch(/remove_file|remove_dir|fs::rename|fs::write/);
  });
});
