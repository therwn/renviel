// lib/app-notices.ts: failed saves, unread files and a missing git, each said
// once; and the codes the backend answers with, in the person's words.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: h.toast }));

import { setCurrentLanguage, t, tt } from "./i18n";
import { resetAppNoticesForTests, showAppNotices } from "./lib/app-notices";
import { codeText, GIT_MISSING } from "./lib/backend-codes";
import { profileErrorText } from "./lib/browser-profile";
import gitopsRs from "../src-tauri/src/gitops.rs?raw";
import storeRs from "../src-tauri/src/store.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import foot from "./components/SourceControl.tsx?raw";
import scope from "./components/ReviewScope.tsx?raw";
import app from "./App.tsx?raw";
import tour from "./components/Onboarding.tsx?raw";
import settings from "./components/SettingsModal.tsx?raw";
import trustCard from "./components/FolderTrustCard.tsx?raw";
import automationDialog from "./components/AutomationDialog.tsx?raw";

const none = { save: null, unread: [], git_missing: false };

beforeEach(() => {
  resetAppNoticesForTests();
  vi.clearAllMocks();
});
afterEach(() => setCurrentLanguage("en"));

describe("saves that fail", () => {
  it("are said once, with why, until one works again", () => {
    showAppNotices(none);
    expect(h.toast.dismiss).not.toHaveBeenCalled();
    showAppNotices({ ...none, save: "full" });
    expect(h.toast.error).toHaveBeenCalledWith(
      tt("app.notSaved"),
      expect.objectContaining({ id: "app-not-saved", description: tt("app.notSaved.full"), duration: Infinity, action: expect.objectContaining({ label: tt("dialog.close") }) })
    );
    // closed by the person: asked again for another reason, it stays away
    showAppNotices({ ...none, save: "full", git_missing: true });
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    // another reason replaces it (the same id)
    showAppNotices({ ...none, save: "denied" });
    expect(h.toast.error).toHaveBeenLastCalledWith(tt("app.notSaved"), expect.objectContaining({ id: "app-not-saved", description: tt("app.notSaved.denied") }));
    showAppNotices(none);
    expect(h.toast.dismiss).toHaveBeenCalledWith("app-not-saved");
    showAppNotices({ ...none, save: "other" });
    expect(h.toast.error).toHaveBeenCalledTimes(3);
  });
});

describe("files that couldn't be read", () => {
  it("are named once, sessions counted apart", () => {
    const unread = ["/u/.renviel/settings.json", "/u/.renviel/sessions/a.json", "C:\\u\\.renviel\\sessions\\b.json"];
    showAppNotices({ ...none, unread });
    showAppNotices({ ...none, unread });
    expect(h.toast.warning.mock.calls.map((c) => c[0])).toEqual([tt("app.unread", { files: "settings.json" }), tt("app.unreadSessions", { n: 2 })]);
  });
});

describe("the sessions folder", () => {
  it("is called the sessions, not a file with defaults", () => {
    showAppNotices({ ...none, unread: ["/u/.renviel/sessions"] });
    expect(h.toast.warning.mock.calls.map((c) => c[0])).toEqual([tt("app.unreadAll")]);
  });
});

describe("the main window", () => {
  it("shows the notices, and the tour's switch for the counts", () => {
    expect(app).toContain("useAppNotices(!!settings)");
    expect(app).toContain("usageStats={settings.usage_stats !== false}");
    expect(app).toContain("usage_stats: counts,");
  });
});

describe("no git", () => {
  it("is said once per run, with how to install it", () => {
    showAppNotices({ ...none, git_missing: true });
    showAppNotices({ ...none, git_missing: true });
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(h.toast).toHaveBeenCalledWith(tt("app.noGit"), expect.objectContaining({ description: codeText(GIT_MISSING) }));
  });

  it("is told apart from a folder that is no repository", () => {
    expect(gitopsRs).toContain(`pub const GIT_MISSING: &str = "${GIT_MISSING}";`);
    for (const lang of ["en", "tr"] as const) {
      expect(t(lang, "ws.git.missing")).toContain("xcode-select --install");
      expect(t(lang, "ws.git.missingWin")).toContain("Git for Windows");
    }
    expect(foot).toContain("failed === GIT_MISSING ? codeText(failed)");
    expect(scope).toContain("if (err === GIT_MISSING) note = { text: codeText(err) };");
  });
});

it("a save of settings that couldn't be read says why", () => {
  expect(storeRs).toContain('pub const SETTINGS_UNREAD: &str = "store:unread";');
  expect(codeText("Error: store:unread")).toBe(tt("app.settingsUnread"));
  expect(profileErrorText("Error: store:unread")).toBe(tt("app.settingsUnread"));
  expect(trustCard).not.toContain("String(e");
  expect(automationDialog).toContain("setErr(codeText(e));");
});

it("the window is asked by the event the backend sends", () => {
  expect(mainRs).toContain('w.emit("app-notices", ())');
  expect(mainRs).toContain("store::app_notices,");
});

it("the tour's first step has the usage counts' own words and switch, only where they are counted", () => {
  expect(tour).toContain("setCounted(b.built > 0)");
  expect(tour).toContain('<Switch label={t("settings.data.usageStats")} checked={stats} onChange={onStats} />');
  expect(tour).toContain('{t("settings.data.usageStatsDesc")}');
  expect(tour).toContain("usageStats: stats,");
});

it("a copy built from source says how to update instead of offering a check", () => {
  expect(settings).toContain("setFromSource(b.built === 0);");
  expect(settings).toContain('fromSource ? "settings.updates.source" : "settings.updates.desc"');
  expect(settings).toContain(") : fromSource ? null : (");
});
