import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenTarget } from "./api";
import { t } from "./i18n";
import { forgetOpenTargets, loadOpenTargets, OPEN_TARGETS_TTL } from "./lib/open-in";

// "Open in…": which editors are offered is read once and shared, a failed
// read isn't remembered, and an editor installed meanwhile shows up later.

const cursor: OpenTarget = { id: "cursor", name: "Cursor" };
const term: OpenTarget = { id: "terminal", name: "Terminal" };

describe("the installed editors and terminals", () => {
  beforeEach(() => forgetOpenTargets());

  it("are read once and shared by every menu that asks", async () => {
    const read = vi.fn().mockResolvedValue([cursor, term]);
    const [a, b] = await Promise.all([loadOpenTargets(1000, read), loadOpenTargets(1500, read)]);
    expect(a).toEqual([cursor, term]);
    expect(b).toBe(a);
    expect(await loadOpenTargets(1000 + OPEN_TARGETS_TTL - 1, read)).toBe(a);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("are read again after a while, so a newly installed editor appears", async () => {
    const read = vi.fn().mockResolvedValueOnce([term]).mockResolvedValueOnce([cursor, term]);
    expect(await loadOpenTargets(0, read)).toEqual([term]);
    expect(await loadOpenTargets(OPEN_TARGETS_TTL, read)).toEqual([cursor, term]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("offer nothing when the read fails, and that isn't remembered", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce([cursor]);
    expect(await loadOpenTargets(0, read)).toEqual([]);
    // the next ask tries again right away
    expect(await loadOpenTargets(1, read)).toEqual([cursor]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("have their menu words in both languages", () => {
    expect(t("en", "ws.open.in", { name: "Cursor" })).toBe("Open in Cursor");
    expect(t("tr", "ws.open.in", { name: "Cursor" })).toBe("Cursor ile aç");
    expect(t("en", "ws.open.folderIn", { name: "Terminal" })).toBe("Open folder in Terminal");
    expect(t("tr", "ws.open.folderIn", { name: "Terminal" })).toBe("Klasörü Terminal ile aç");
  });
});
