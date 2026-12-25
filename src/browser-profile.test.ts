import { describe, expect, it } from "vitest";
import { setCurrentLanguage } from "./i18n";
import { profileErrorText, profileName, readProfile, saveProfile } from "./lib/browser-profile";
import { parseSettingsImport, IMPORT_NEVER } from "./lib/settings-import";
import browserRs from "../src-tauri/src/browser.rs?raw";
import browserView from "./components/BrowserView.tsx?raw";

const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

describe("browser profiles", () => {
  const work = { id: "0123456789abcdef0123456789abcdef", name: "Work" };

  it("are chosen per session, and a removed one reads as the default", () => {
    setCurrentLanguage("en");
    expect(readProfile("s1", [])).toBe("default");
    saveProfile("s1", work.id);
    expect(readProfile("s1", [work])).toBe(work.id);
    expect(readProfile("s1", [])).toBe("default");
    saveProfile("s2", "temp");
    expect(readProfile("s2", [])).toBe("temp");
    expect(readProfile(null, [work])).toBe("default");
    expect(profileName("temp", [])).toBe("This session only");
    expect(profileName(work.id, [work])).toBe("Work");
  });

  it("say refusals plainly", () => {
    setCurrentLanguage("en");
    expect(profileErrorText("browser-profile:macos14")).toContain("macOS 14");
    expect(profileErrorText("Error: other")).toBe("other");
  });

  it("never arrive with an imported settings file", () => {
    expect(IMPORT_NEVER).toContain("browser_profiles");
    expect(parseSettingsImport({ theme: "dark", browser_profiles: [work] }).browser_profiles).toEqual([work]);
  });

  it("pick the pane's data store in Rust, from the settings' list", () => {
    expect(browserRs).toContain("crate::browser_profiles::resolve(profile.as_deref(), session_id.as_deref(), &st.settings)?");
    expect(browserRs).toContain("config.setWebsiteDataStore(&data)");
    expect(browserRs).toMatch(/let builder = builder[\s\S]{0,200}\.data_directory\(crate::browser_profiles::data_dir\(store\)\)/);
  });
  // the panel stays open across a session switch; the
  // profile was read once at mount, so the next session's pages (and its
  // agent's claimed pane) opened on the last session's cookies
  it("follow the session on screen while the panel stays open", () => {
    const effect = /useEffect\(\(\) => \{\s*const next = readProfile\(sessionId, profiles\);[\s\S]*?\}, \[sessionId\]\);/.exec(browserView)?.[0];
    expect(effect, "an effect re-reads the profile when sessionId changes").toBeTruthy();
    expect(effect).toContain("setProfile(next)");
    // the last session's page (and its agent's pane) isn't reopened
    // under the new profile by itself; the person is offered it
    expect(effect).toContain("parkRef.current = true;");
    expect(effect).not.toContain("restartRef.current");
    const pane = browserView.slice(browserView.indexOf("const park = parkRef.current;"));
    expect(pane.indexOf("return;")).toBeLessThan(pane.indexOf("api\n        .browserOpen("));
    expect(browserView).toMatch(/\{parked && !failed && \([\s\S]*?onClick=\{restart\}/);
    // the pane effect reopens on a new profile, and opens with the current one
    expect(browserView).toMatch(/\}, \[url, nonce, reloadKey, profile\]\);/);
    expect(browserView).toMatch(/profileRef\.current,\s+sessionRef\.current,/);
  });
});
