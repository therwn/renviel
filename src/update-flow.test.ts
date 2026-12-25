// Updates (owner, 2026-12-01): a waiting update is a card whose button
// installs it in place; turns that run are asked about first; "Remind me
// later" hides it for a day unless the release is required; one an earlier
// run already saw installs by itself at the next launch; the new version
// offers its What's new.
import { beforeEach, describe, expect, it, vi } from "vitest";

const install = vi.fn<() => Promise<void>>();
/** main.rs update_relaunch, in place of the process plugin's relaunch */
const relaunch = vi.fn(async () => {});
const running = vi.fn<() => Promise<unknown[]>>(async () => []);
const whatsNew = vi.fn<(lang: string) => Promise<{ version: string; date: string; notes: string }[]>>(async () => []);
/** Windows' `update-restarting` listener while an install runs */
let restarting: (() => void) | null = null;
vi.mock("./api", () => ({
  api: { updateInstall: () => install(), updateRelaunch: () => relaunch(), runningTurns: () => running(), whatsNew: (lang: string) => whatsNew(lang) },
  onUpdateProgress: async () => () => {},
  onUpdateRestarting: async (cb: () => void) => {
    restarting = cb;
    return () => {
      if (restarting === cb) restarting = null;
    };
  },
}));

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
const session = new Map<string, string>();
vi.stubGlobal("sessionStorage", {
  getItem: (k: string) => session.get(k) ?? null,
  setItem: (k: string, v: string) => void session.set(k, v),
  removeItem: (k: string) => void session.delete(k),
});

const found = { version: "0.0.38", current_version: "0.0.37", notes: "- a", built: 1 };
const SLOW = { timeout: 4000 };

describe("updates", () => {
  beforeEach(async () => {
    vi.resetModules();
    store.clear();
    session.clear();
    install.mockReset();
    whatsNew.mockReset();
    whatsNew.mockImplementation(async () => []);
    running.mockReset();
    running.mockImplementation(async () => []);
    relaunch.mockClear();
    restarting = null;
  });

  it("installs at launch only what an earlier run saw, and not a version that failed that way", async () => {
    const { autoInstallDue } = await import("./lib/update");
    expect(autoInstallDue(found, null, null)).toBe(false);
    expect(autoInstallDue(found, "0.0.38", null)).toBe(true);
    expect(autoInstallDue(found, "0.0.37", null)).toBe(true);
    expect(autoInstallDue(found, "0.0.38", "0.0.38")).toBe(false);
  });

  it("a first sighting shows the card and is remembered for the next launch", async () => {
    const u = await import("./lib/update");
    expect(u.updateFound(found, true)).toBe(false);
    // React runs the launch effect twice in development
    expect(u.updateFound(found, true)).toBe(false);
    expect(u.updateState()).toMatchObject({ phase: "idle", snoozed: false, info: { version: "0.0.38" } });
    expect(store.get("renviel-update-seen")).toBe("0.0.38");
    expect(install).not.toHaveBeenCalled();
  });

  it("Update installs in the card, then leaves word for the new version and relaunches", async () => {
    install.mockResolvedValueOnce();
    const u = await import("./lib/update");
    u.updateFound(found, false);
    await u.pressUpdate();
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1), SLOW);
    expect(u.updateState().phase).toBe("restarting");
    expect(JSON.parse(store.get("renviel-updated") ?? "null")).toEqual({ from: "0.0.37", to: "0.0.38" });
    expect(store.has("renviel-update-seen")).toBe(false);
  });

  it("asks first while turns run: Update anyway stops them", async () => {
    install.mockResolvedValue();
    running.mockImplementation(async () => [{ session_id: "s1" }, { session_id: "s2" }]);
    const u = await import("./lib/update");
    u.updateFound(found, false);
    await u.pressUpdate();
    expect(u.updateState()).toMatchObject({ phase: "ask", running: 2 });
    expect(install).not.toHaveBeenCalled();
    u.updateAnyway();
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalled(), SLOW);
  });

  it("Install when they finish waits, holds new turns, and installs once nothing runs", async () => {
    vi.useFakeTimers();
    try {
      install.mockResolvedValue();
      let n = 1;
      running.mockImplementation(async () => Array.from({ length: n }, (_, i) => ({ session_id: `s${i}` })));
      const u = await import("./lib/update");
      u.updateFound(found, false);
      await u.pressUpdate();
      u.installAfterTurns();
      expect(u.updateState().phase).toBe("waiting");
      expect(u.updateBusy()).toBe(true);
      await vi.advanceTimersByTimeAsync(3100);
      expect(install).not.toHaveBeenCalled();
      n = 0;
      await vi.advanceTimersByTimeAsync(3100);
      expect(install).toHaveBeenCalled();
      // the fill's time (MIN_FILL_MS), the full button, the mark (RELAUNCH_MS)
      await vi.advanceTimersByTimeAsync(4000);
      expect(relaunch).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Remind me later hides the card for a day, not a required release, and the launch still installs", async () => {
    const u = await import("./lib/update");
    u.updateFound(found, false);
    u.remindLater();
    expect(u.updateState().snoozed).toBe(true);
    expect(u.snoozedFor(found)).toBe(true);
    expect(u.snoozedFor(found, Date.now() + u.SNOOZE_MS + 1)).toBe(false);
    // a newer version shows again
    expect(u.snoozedFor({ ...found, version: "0.0.39" })).toBe(false);
    // a later check in this run keeps it hidden
    u.updateFound(found, false);
    expect(u.updateState().snoozed).toBe(true);
    // the next launch installs it all the same
    vi.resetModules();
    session.clear();
    install.mockResolvedValueOnce();
    const next = await import("./lib/update");
    expect(next.updateFound(found, true)).toBe(true);
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
  });

  it("a required release can't be put off", async () => {
    const u = await import("./lib/update");
    const req = { ...found, required: true };
    u.updateFound(req, false);
    u.remindLater();
    expect(u.updateState().snoozed).toBe(false);
    expect(store.has("renviel-update-snoozed")).toBe(false);
  });

  it("Check now shows a snoozed update again", async () => {
    const u = await import("./lib/update");
    u.updateFound(found, false);
    u.remindLater();
    u.showUpdate(found);
    expect(u.updateState().snoozed).toBe(false);
    expect(u.snoozedFor(found)).toBe(false);
  });

  it("installs by itself at the next launch, and a failure there waits for a click", async () => {
    store.set("renviel-update-seen", "0.0.38");
    install.mockRejectedValueOnce("network down");
    const u = await import("./lib/update");
    expect(u.updateFound(found, true)).toBe(true);
    await vi.waitFor(() => expect(u.updateState().phase).toBe("failed"));
    expect(u.updateState().auto).toBe(true);
    expect(store.get("renviel-update-auto-failed")).toBe("0.0.38");
    // Continue on the launch screen hands it to the card
    u.dismissFailure();
    expect(u.updateState()).toMatchObject({ phase: "idle", auto: false });
    // the next launch shows the card instead of failing again
    vi.resetModules();
    session.clear();
    const again = await import("./lib/update");
    expect(again.updateFound(found, true)).toBe(false);
  });

  it("an update due at launch waits for a click while a turn already runs", async () => {
    store.set("renviel-update-seen", "0.0.38");
    running.mockImplementation(async () => [{ session_id: "s1" }]);
    const u = await import("./lib/update");
    expect(u.updateFound(found, true)).toBe(true);
    await vi.waitFor(() => expect(running).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(install).not.toHaveBeenCalled();
    expect(u.updateState()).toMatchObject({ phase: "idle", info: { version: "0.0.38" } });
  });

  it("a reloaded window is not a new launch", async () => {
    const first = await import("./lib/update");
    expect(first.updateFound(found, true)).toBe(false);
    vi.resetModules();
    const reloaded = await import("./lib/update");
    expect(reloaded.updateFound(found, true)).toBe(false);
    expect(install).not.toHaveBeenCalled();
  });

  it("a turn that starts during the download keeps the restart for a click", async () => {
    store.set("renviel-update-seen", "0.0.38");
    install.mockResolvedValueOnce();
    const u = await import("./lib/update");
    running.mockImplementationOnce(async () => []).mockImplementation(async () => [{ session_id: "s1" }]);
    expect(u.updateFound(found, true)).toBe(true);
    await vi.waitFor(() => expect(u.updateState().phase).toBe("installed"), SLOW);
    // the card takes it from the launch screen, so its restart gets RelaunchCover
    expect(u.updateState().auto).toBe(false);
    expect(relaunch).not.toHaveBeenCalled();
    expect(u.updateBusy()).toBe(false);
    expect(u.updateFound(found, false)).toBe(false);
    expect(u.updateState().phase).toBe("installed");
    await u.restartToFinish();
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("checks during the session never install by themselves", async () => {
    store.set("renviel-update-seen", "0.0.38");
    const u = await import("./lib/update");
    expect(u.updateFound(found, false)).toBe(false);
    expect(install).not.toHaveBeenCalled();
  });

  it("no update clears what was remembered", async () => {
    store.set("renviel-update-seen", "0.0.38");
    store.set("renviel-update-auto-failed", "0.0.38");
    store.set("renviel-update-snoozed", JSON.stringify({ version: "0.0.38", until: Date.now() + 1000 }));
    const u = await import("./lib/update");
    u.updateFound(null, true);
    expect(store.size).toBe(0);
  });

  it("the new version reads, once, that the last run installed it", async () => {
    store.set("renviel-updated", JSON.stringify({ from: "0.0.37", to: "0.0.38" }));
    const u = await import("./lib/update");
    expect(u.justUpdated("0.0.38", true)).toEqual({ from: "0.0.37", to: "0.0.38" });
    expect(u.justUpdated("0.0.38")).toEqual({ from: "0.0.37", to: "0.0.38" });
    expect(u.justUpdated("0.0.38")).toBeNull();
    // a word left for another version (the relaunch failed, a downgrade) is dropped
    store.set("renviel-updated", JSON.stringify({ from: "0.0.37", to: "0.0.38" }));
    expect(u.justUpdated("0.0.37")).toBeNull();
    expect(store.has("renviel-updated")).toBe(false);
  });

  // owner, 2026-12-07: What's new comes up at once after the restart, so the
  // notes are read while the update downloads, in the person's language
  it("keeps the new version's notes with the record while it downloads", async () => {
    whatsNew.mockImplementation(async () => [
      { version: "0.0.39", date: "", notes: "- **Other.** Not this one." },
      { version: "0.0.38", date: "", notes: "- **Kartlar.** Tek kart." },
    ]);
    install.mockImplementation(() => new Promise(() => {}));
    const u = await import("./lib/update");
    u.updateFound(found, false);
    void u.startInstall();
    await vi.waitFor(() => expect(JSON.parse(store.get("renviel-updated") ?? "{}").notes).toBe("- **Kartlar.** Tek kart."));
    expect(u.justUpdated("0.0.38")).toEqual({ from: "0.0.37", to: "0.0.38", notes: "- **Kartlar.** Tek kart." });
  });

  it("the restart keeps the notes kept while it downloaded (macOS: the install returns first)", async () => {
    whatsNew.mockImplementation(async () => [{ version: "0.0.38", date: "", notes: "- **Cards.** One card." }]);
    install.mockResolvedValue();
    running.mockResolvedValue([]);
    const u = await import("./lib/update");
    u.updateFound(found, false);
    await u.startInstall();
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalled(), { timeout: 6000 });
    expect(u.justUpdated("0.0.38")).toEqual({ from: "0.0.37", to: "0.0.38", notes: "- **Cards.** One card." });
  }, 8000);

  it("a failed notes read never stops the install", async () => {
    whatsNew.mockImplementation(() => {
      throw new Error("offline");
    });
    install.mockImplementation(() => new Promise(() => {}));
    const u = await import("./lib/update");
    u.updateFound(found, false);
    void u.startInstall();
    await vi.waitFor(() => expect(install).toHaveBeenCalled());
    expect(JSON.parse(store.get("renviel-updated") ?? "{}")).toEqual({ from: "0.0.37", to: "0.0.38" });
  });

  // 2026-12-08: Windows' installer ended the app mid-fill with
  // nothing on screen; update_install now says so RELAUNCH_MS before
  it("Windows: update-restarting brings the cover, and a failed installer after it lets the window back", async () => {
    let fail!: (e: unknown) => void;
    install.mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)));
    store.set("renviel-update-snoozed", JSON.stringify({ version: "0.0.38", until: 1 }));
    const u = await import("./lib/update");
    u.updateFound(found, false);
    await u.pressUpdate();
    await vi.waitFor(() => expect(restarting).not.toBeNull());
    restarting!();
    // what restart() does before the window goes, without a relaunch of its own
    expect(u.updateState().phase).toBe("restarting");
    expect(u.updateBusy()).toBe(true);
    expect(JSON.parse(store.get("renviel-updated") ?? "null")).toEqual({ from: "0.0.37", to: "0.0.38" });
    expect(store.has("renviel-update-seen")).toBe(false);
    expect(store.has("renviel-update-snoozed")).toBe(false);
    expect(relaunch).not.toHaveBeenCalled();
    // the installer failed after all: the card says so and tries again
    fail("the installer couldn't start");
    await vi.waitFor(() => expect(u.updateState().phase).toBe("failed"));
    expect(store.has("renviel-updated")).toBe(false);
    expect(store.get("renviel-update-seen")).toBe("0.0.38");
    expect(restarting).toBeNull();
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("update-restarting means nothing once the install is over", async () => {
    install.mockRejectedValueOnce("network down");
    const u = await import("./lib/update");
    u.updateFound(found, false);
    await u.startInstall();
    expect(u.updateState().phase).toBe("failed");
    expect(restarting).toBeNull();
  });

  it("the button's fill: the download is most of it, then the install, then full", async () => {
    const { updateProgress } = await import("./lib/update");
    expect(updateProgress("idle", 0, null)).toBe(0);
    expect(updateProgress("downloading", 0, null)).toBeGreaterThan(0);
    expect(updateProgress("downloading", 50, 100)).toBeCloseTo(0.45);
    expect(updateProgress("downloading", 100, 100)).toBeCloseTo(0.9);
    expect(updateProgress("installing", 0, null)).toBeGreaterThan(0.9);
    expect(updateProgress("restarting", 0, null)).toBe(1);
  });
});

describe("the card", () => {
  it("turns over only the version's changed tail, whole numbers at a time", async () => {
    const { versionRoll } = await import("./components/UpdateCard");
    expect(versionRoll("0.0.37", "0.0.38")).toEqual({ head: "0.0.", from: "37", to: "38" });
    expect(versionRoll("0.0.9", "0.0.10")).toEqual({ head: "0.0.", from: "9", to: "10" });
    expect(versionRoll("0.0.38", "0.1.0")).toEqual({ head: "0.", from: "0.38", to: "1.0" });
    expect(versionRoll("0.0.38", "0.0.38")).toEqual({ head: "0.0.38", from: "", to: "" });
  });

  it("says what each phase means, and a required release says so", async () => {
    const { cardWords } = await import("./components/UpdateCard");
    const { t } = await import("./i18n");
    const info = { ...found };
    expect(cardWords({ phase: "idle", running: 0, info }).line).toBe("update.card.lead");
    expect(cardWords({ phase: "idle", running: 0, info: { ...info, required: true } }).line).toBe("update.card.requiredLead");
    expect(cardWords({ phase: "idle", running: 0, info: { ...info, version: "0.0.37" } }).title).toBe("update.card.build");
    const ask = cardWords({ phase: "ask", running: 2, info });
    expect(t("tr", ask.title, ask.vars)).toBe("2 tur çalışıyor");
    expect(t("en", cardWords({ phase: "ask", running: 1, info }).title)).toBe("1 turn is running");
    expect(cardWords({ phase: "failed", running: 0, info }).title).toBe("update.card.failed");
  });

  it("an update refused because another account owns the app says whose it is", async () => {
    const { cardWords } = await import("./components/UpdateCard");
    const { UPDATE_NEEDS_OWNER } = await import("./lib/update");
    const { t } = await import("./i18n");
    const info = { ...found };
    expect(cardWords({ phase: "failed", running: 0, info, error: "network" }).line).toBe("update.card.failedLead");
    const owner = cardWords({ phase: "failed", running: 0, info, error: UPDATE_NEEDS_OWNER });
    expect(owner.line).toBe("update.card.needsOwner");
    expect(t("en", owner.line)).toContain("Another account");
    expect(t("tr", owner.line)).toContain("başka bir hesaba");
    // a pkg / MDM install is root's: no login account installed it, so the
    // line names the administrator too, like the site does
    expect(t("en", owner.line)).toContain("administrator");
    expect(t("tr", owner.line)).toContain("yönetici");
    // the backend's word, the same string
    expect(mainRs).toContain(`const UPDATE_NEEDS_OWNER: &str = "${UPDATE_NEEDS_OWNER}";`);
    expect(launchSrc).toContain("t(error === UPDATE_NEEDS_OWNER");
  });

  it("an update this account can't install says so as soon as it is found, and never installs by itself", async () => {
    const { cardWords } = await import("./components/UpdateCard");
    const u = await import("./lib/update");
    const blocked = { ...found, needs_owner: true };
    // the card's own line, before anything was tried
    expect(cardWords({ phase: "idle", running: 0, info: blocked }).line).toBe("update.card.needsOwner");
    expect(cardWords({ phase: "idle", running: 0, info: { ...blocked, required: true } }).line).toBe("update.card.needsOwner");
    // no launch install (the full-window screen that could only fail)
    expect(u.autoInstallDue(blocked, "0.0.38", null)).toBe(false);
    expect(u.autoInstallDue(found, "0.0.38", null)).toBe(true);
    // an earlier run saw it: any other update would install now
    store.set("renviel-update-seen", "0.0.38");
    expect(u.updateFound(blocked, true)).toBe(false);
    // and Update does nothing
    await u.pressUpdate();
    expect(install).not.toHaveBeenCalled();
    expect(u.updateState().phase).toBe("idle");
    expect(cardSrc).toContain("disabled={running || u.phase === \"waiting\" || blocked}");
  });

  it("a copy opened from the disk image says to move it, and never installs", async () => {
    const { cardWords } = await import("./components/UpdateCard");
    const u = await import("./lib/update");
    const { t } = await import("./i18n");
    const blocked = { ...found, needs_move: true };
    expect(cardWords({ phase: "idle", running: 0, info: blocked }).line).toBe("update.card.needsMove");
    expect(cardWords({ phase: "failed", running: 0, info: found, error: u.UPDATE_NEEDS_MOVE }).line).toBe("update.card.needsMove");
    expect(t("en", "update.card.needsMove")).toContain("Applications");
    expect(t("tr", "update.card.needsMove")).toContain("Uygulamalar");
    expect(u.autoInstallDue(blocked, "0.0.38", null)).toBe(false);
    store.set("renviel-update-seen", "0.0.38");
    expect(u.updateFound(blocked, true)).toBe(false);
    await u.pressUpdate();
    expect(install).not.toHaveBeenCalled();
    expect(u.updateState().phase).toBe("idle");
    expect(mainRs).toContain(`const UPDATE_NEEDS_MOVE: &str = "${u.UPDATE_NEEDS_MOVE}";`);
  });

  it("the main webview can't reach the updater plugin's own commands", async () => {
    // they would install with neither the signed-time check nor the owner
    // check of update_check / update_install
    const cap = JSON.parse(defaultCap) as { permissions: (string | { identifier: string })[] };
    const ids = cap.permissions.map((p) => (typeof p === "string" ? p : p.identifier));
    expect(ids.filter((p) => p.startsWith("updater:"))).toEqual([]);
    // nothing in the app calls the plugin from JavaScript
    const sources = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true });
    expect(Object.keys(sources).length).toBeGreaterThan(50);
    for (const [f, src] of Object.entries(sources)) expect(src as string, f).not.toContain("plugin-updater");
  });

  // 2026-12-02: the button's fill went from empty to full in one step
  it("the fill climbs at a bounded pace and the install waits for it", async () => {
    const u = await import("./lib/update");
    // 0 → 0.9 takes ~1.6 s, never more than the real value, down at once
    expect(u.easeFill(0, 0.9, 1000)).toBeCloseTo(u.FILL_PER_S);
    expect(u.easeFill(0.85, 0.9, 1000)).toBe(0.9);
    expect(u.easeFill(0.9, 0.1, 16)).toBe(0.1);
    expect(0.9 / u.FILL_PER_S).toBeLessThan(u.MIN_FILL_MS / 1000);
    // a download of unknown size still moves with its bytes
    expect(u.updateProgress("downloading", 14e6, null)).toBeGreaterThan(0.4);
    expect(u.updateProgress("downloading", 400e6, null)).toBeLessThanOrEqual(0.9);
    vi.useFakeTimers();
    try {
      install.mockResolvedValue();
      running.mockResolvedValue([]);
      u.updateFound(found, false);
      void u.startInstall();
      await vi.advanceTimersByTimeAsync(100);
      // the download is done at once, but the button is still filling
      expect(install).toHaveBeenCalled();
      expect(u.updateState().phase).toBe("downloading");
      expect(u.updateProgress(u.updateState().phase, u.updateState().got, u.updateState().total)).toBeCloseTo(0.9);
      await vi.advanceTimersByTimeAsync(u.MIN_FILL_MS);
      expect(u.updateState().phase).not.toBe("downloading");
    } finally {
      vi.useRealTimers();
    }
  });
});


import cardSrc from "./components/UpdateCard.tsx?raw";
import launchSrc from "./components/LaunchUpdate.tsx?raw";
import updCss from "./styles.css?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import updSrc from "./lib/update.ts?raw";
import defaultCap from "../src-tauri/capabilities/default.json?raw";
describe("the fill on screen", () => {
  it("is eased in the card's button and the launch screen, with no CSS transition racing it", () => {
    expect(cardSrc).toContain("const p = useEasedFill(updateProgress(u.phase, u.got, u.total), reducedMotion());");
    expect(launchSrc).toContain("const p = useEasedFill(updateProgress(u.phase, u.got, u.total), reducedMotion());");
    expect(updCss).toContain(".upd-fill { clip-path: inset(0 calc(100% - var(--p, 0) * 100%) 0 0); }");
    // Rust sends a step, not every chunk
    expect(mainRs).toMatch(/let step = progress_step\(got, total\);\s*if sent != Some\(step\)/);
  });
});

// 2026-12-02: one eased loop; Windows never comes back from the install
describe("the fill and Windows", () => {
  it("keeps one frame loop for the fill, reading the newest target", () => {
    expect(updSrc).toContain("if (raf.current) return; // the running loop picks the new target up");
    expect(updSrc).toContain("cur.current = easeFill(cur.current, want.current, now - last.current);");
  });

  it("marks the update for What's new before installing, and waits for the fill on Windows in Rust", async () => {
    const at = updSrc.indexOf("write(UPDATED, JSON.stringify({ from: info.current_version, to: info.version }));");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(updSrc.indexOf("await api.updateInstall();"));
    expect(updSrc).toMatch(/\} catch \(e\) \{\s*write\(UPDATED, null\);/);
    expect(mainRs).toMatch(/#\[cfg\(target_os = "windows"\)\]\s*\{\s*if let Some\(left\) = std::time::Duration::from_millis\(UPDATE_MIN_FILL_MS\)\.checked_sub\(started\.elapsed\(\)\)/);
    expect(mainRs).toContain("const UPDATE_MIN_FILL_MS: u64 = 1800;");
    const u = await import("./lib/update");
    expect(u.MIN_FILL_MS).toBe(1800);
  });
});


import markSrc from "./components/RenvielMark.tsx?raw";
import apiSrc from "./api.ts?raw";
import mockSrc from "./dev/mock-ipc.ts?raw";
// 2026-12-08: nothing in the update flow goes in one frame where the
// app stays; the launch install keeps its own mark to the end
describe("the update's ways out", () => {
  it("Remind me later lets the card sink and fade, then snoozes it", () => {
    expect(cardSrc).toContain(': setLeaving(true))}');
    expect(cardSrc).toContain('leaving && "upd-leave"');
    expect(cardSrc).toContain('e.target === e.currentTarget && e.animationName === "upd-leave" && leave()');
    expect(cardSrc).toContain("window.setTimeout(leave, LEAVE_FALLBACK_MS)");
    // snoozed, then shown again at once: the same card must not stay invisible
    expect(cardSrc).toMatch(/const leave = \(\) => \{\s*remindLater\(\);\s*setLeaving\(false\);/);
    expect(updCss).toContain(".upd-leave { animation: upd-leave 0.22s ease-in both; pointer-events: none; }");
    // after the way in, so it wins over it
    expect(updCss.indexOf(".upd-leave {")).toBeGreaterThan(updCss.indexOf(".upd-rise {"));
  });

  it("the launch install's cover fades away over what it last showed when the app stays", () => {
    expect(launchSrc).toContain('onClick={() => dismissFailure()}');
    expect(launchSrc).toContain('leaving ? "upd-cover-out');
    expect(launchSrc).toContain('e.target === e.currentTarget && e.animationName === "upd-cover-out" && setShown(false)');
    expect(launchSrc).toContain("window.setTimeout(() => setShown(false), COVER_OUT_FALLBACK_MS)");
    expect(updCss).toContain(".upd-cover-out { animation: upd-cover-out 0.3s ease-out both; pointer-events: none; }");
    expect(updCss.indexOf(".upd-cover-out {")).toBeGreaterThan(updCss.indexOf(".upd-cover {"));
  });

  it("the relaunch cover stays off the launch install, and fades if the relaunch doesn't happen", () => {
    expect(markSrc).toContain('const on = u.phase === "restarting" && !u.auto;');
    expect(markSrc).toContain('leaving ? "upd-cover-out" : "upd-cover"');
    expect(updSrc).toContain('set({ phase: "installed", auto: false });');
    expect(updSrc).toContain('set({ phase: "installed", error: String(e), auto: false });');
  });

  it("reduced motion keeps the ways out short, so their animationend still comes", () => {
    const rule = updCss.slice(updCss.indexOf(':root[data-motion="reduce"] :is(.upd-rise'));
    expect(rule.slice(0, rule.indexOf("{"))).toContain(".upd-leave, .upd-cover-out");
  });

  it("Windows says the installer is about to end the app, RELAUNCH_MS before it runs", async () => {
    const at = mainRs.indexOf("async fn update_install(");
    const body = mainRs.slice(at, mainRs.indexOf("\n}\n", at));
    const said = body.indexOf('let _ = app.emit("update-restarting", ());');
    expect(said).toBeGreaterThan(body.indexOf("UPDATE_MIN_FILL_MS"));
    expect(body.indexOf("tokio::time::sleep(std::time::Duration::from_millis(UPDATE_RELAUNCH_MS)).await;")).toBeGreaterThan(said);
    expect(body.indexOf("update.install(bytes)")).toBeGreaterThan(said);
    expect(mainRs).toMatch(/#\[cfg\(target_os = "windows"\)\]\s*const UPDATE_RELAUNCH_MS: u64 = 1400;/);
    const u = await import("./lib/update");
    expect(u.RELAUNCH_MS).toBe(1400);
    expect(apiSrc).toContain('return listen("update-restarting", () => cb());');
    // listened beside the progress, let go with it
    expect(updSrc).toMatch(/\} finally \{\s*un\(\);\s*unRestarting\(\);/);
    // the browser mock can play it (?update=windows, ?update=windows-fail)
    expect(mockSrc).toContain('emit("update-restarting");');
  });

  it("the relaunch comes back to the front when Renviel was there", () => {
    // the process plugin's relaunch ran `open -n -g`: the new version came up
    // behind the window in front, and its What's new played to nobody
    // (owner, 2026-12-08); with another app in front it stays behind
    expect(updSrc).not.toContain("plugin-process");
    expect(updSrc).toContain("await api.updateRelaunch();");
    expect(apiSrc).toContain('invoke<void>("update_relaunch")');
    const at = mainRs.indexOf("fn update_relaunch(");
    const body = mainRs.slice(at, mainRs.indexOf("\n}\n", at));
    expect(body).toContain(".args(relaunch_open_flags(front))");
    expect(body).toContain("let front = app.windows().values().any(|w| w.is_focused().unwrap_or(false));");
    expect(mainRs).toMatch(/if front \{\s*&\["-n"\]\s*\} else \{\s*&\["-n", "-g"\]/);
    // the browser mock reloads for it
    expect(mockSrc).toMatch(/case "update_relaunch":\s*\/\/[^\n]*\n\s*setTimeout\(\(\) => location\.reload\(\), 900\);/);
    expect(mockSrc).not.toContain("plugin:process|restart");
    // the turns stop, and the instance gate's socket goes before the new one starts
    expect(body.indexOf("kill_all_children(&app);")).toBeGreaterThan(-1);
    expect(body.indexOf("app.cleanup_before_exit();")).toBeLessThan(body.indexOf('Command::new("/usr/bin/open")'));
    expect(mainRs).toMatch(/update_install,\s*update_relaunch,/);
  });
});
