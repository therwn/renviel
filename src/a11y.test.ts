import { describe, expect, it } from "vitest";
import { welcomeAccount, welcomeSignedOut } from "./lib/folder-account";
import { reasonKey } from "./lib/automations";
import { tt } from "./i18n";
import welcomeSrc from "./components/Welcome.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import customizeSrc from "./components/CustomizePage.tsx?raw";
import memorySrc from "./components/MemorySettings.tsx?raw";
import multiSrc from "./components/ProviderMultiSelect.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import appSrc from "./App.tsx?raw";

describe("UI and accessibility fixes", () => {
  const p = (id: string, hint: string | null) => ({ id, account_hint: hint });

  it("preselects the folder's account, else the last used, else the only one", () => {
    const list = [p("a", "a@x"), p("b", "b@x"), p("c", null)];
    expect(welcomeAccount("b", "a", list)).toBe("b");
    expect(welcomeAccount(null, "a", list)).toBe("a");
    // signed-out accounts never
    expect(welcomeAccount("c", "c", list)).toBe("");
    expect(welcomeAccount(null, null, [p("a", "a@x"), p("c", null)])).toBe("a");
    expect(welcomeAccount(null, null, list)).toBe("");
    // all signed out: those with chats are asked to sign in again, the last used first
    const out = [p("a", null), p("b", null), p("c", null), { ...p("d", null), endpoint: {} }];
    const chats = ["a", "b", "d"].map((profile_id) => ({ profile_id }));
    expect(welcomeSignedOut(out, chats, "b").map((x) => x.id)).toEqual(["b", "a"]);
    expect(welcomeSignedOut(out, [], "b")).toEqual([]);
    // an explicit pick still wins in the component
    expect(welcomeSrc).toContain("const chosenId = profilePicked\n    ? profileId");
  });

  it("names fields by more than their placeholder", () => {
    expect(welcomeSrc).toContain("<FieldLabel htmlFor={workdirId}>");
    expect(welcomeSrc).toContain("<SelectTrigger id={accountId}");
    expect(chatSrc).toContain('aria-label={t("chat.inputLabel")}');
    expect(customizeSrc).toMatch(/aria-label=\{t\(tab === "skills"/);
    expect(memorySrc).toContain("aria-label={label}");
    expect(multiSrc).toContain('aria-label={T("settings.usage.providers")}');
  });

  // the provider groups went to the rail: an account
  // reads as its provider and its name, and "+N" says how many more
  it("reads a rail account as its provider and name, apart", () => {
    expect(sidebarSrc).toContain("label={`${providerName(pr.provider)} · ${profileLines(pr)[0]}`}");
    expect(sidebarSrc).toContain('label={t("sidebar.moreAccounts", { n: moreAccounts })}');
    expect(tt("sidebar.moreAccounts", { n: 6 })).toMatch(/6/);
  });

  it("keeps the signed-in badge readable in light mode", () => {
    // a green dot and a muted word (AgentCard.tsx StatusBadge, 2026-12-22)
    expect(settingsSrc).toContain('<StatusBadge tone="green">{T("settings.models.loggedIn")}</StatusBadge>');
    expect(settingsSrc).not.toContain("font-medium text-ring");
  });

  it("translates the backend's missing-folder sentence", () => {
    expect(reasonKey("workdir does not exist")).toBe("auto.reason.workdir");
    expect(reasonKey("workdir:missing")).toBe("auto.reason.workdir");
    expect(reasonKey("something else")).toBeNull();
  });

  it("lets the CLI update notice go after 8 s", () => {
    expect(appSrc).toContain("duration: 8_000, action });");
  });
});
