import { describe, expect, it } from "vitest";
import app from "./App.tsx?raw";
import settings from "./components/SettingsModal.tsx?raw";
import sidebar from "./components/Sidebar.tsx?raw";
import { UPDATE_EVERY_MS, UPDATE_ON_RETURN_MS } from "./lib/update";

// Owner, 2026-12-01: an update published while Renviel was open didn't show
// until Check now, and Check now dropped the card between Settings' rows.
describe("a waiting update shows", () => {
  it("within half an hour, and when the window comes back after a while", () => {
    expect(UPDATE_EVERY_MS).toBe(30 * 60 * 1000);
    expect(UPDATE_ON_RETURN_MS).toBe(15 * 60 * 1000);
    expect(app).toContain("window.setInterval(check, UPDATE_EVERY_MS)");
    expect(app).toContain('window.addEventListener("focus", back)');
    expect(app).toContain('document.addEventListener("visibilitychange", back)');
  });

  it("as a dot on the rail's Settings while its card is off screen, which opens About", () => {
    expect(sidebar).toContain("dot={updateHidden}");
    expect(sidebar).toContain('p.onOpenSettings(updateHidden ? "about" : undefined)');
    expect(sidebar).toContain('const updateHidden = !!p.updateReady && (!listOpen || (!!p.page && p.page !== "compare"));');
    expect(app).toContain("updateReady={");
  });

  it("in Settings → About as the row itself, with the card's button", () => {
    expect(settings).not.toContain("<UpdateCard");
    expect(settings).toContain('<UpdateButton className="h-8 min-w-36 rounded-md" />');
    expect(settings).toContain('T("settings.updates.ready", { version: update.info.version })');
  });
});
