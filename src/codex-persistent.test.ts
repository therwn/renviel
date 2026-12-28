import { describe, expect, it } from "vitest";
import type { ModelInfo, Settings } from "./api";
import { effortOptionsFor, persistentAllowed, PERSISTENT, runsPersistent } from "./lib/models";
import { IMPORT_NEVER } from "./lib/settings-import";
import { t as translate } from "./i18n";
import catalogRs from "../src-tauri/src/catalog.rs?raw";
import pickerTsx from "./components/AccountModelPicker.tsx?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import appTsx from "./App.tsx?raw";
import settingsTsx from "./components/SettingsModal.tsx?raw";

// Codex's Persistent: a day of work in one message, so it is offered only once
// the person turned it on, and never as one of the levels.

const astra: ModelInfo = { slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra", description: "", efforts: ["low", "ultra"], persistent: true };
const s = (x: Partial<Settings>) => x as Settings;

describe("Codex's Persistent", () => {
  it("is off until Settings turns it on, and needs a turn that can be stopped", () => {
    expect(persistentAllowed(null)).toBe(false);
    expect(persistentAllowed(s({}))).toBe(false);
    expect(persistentAllowed(s({ codex_persistent: true }))).toBe(true);
    expect(persistentAllowed(s({ codex_persistent: true, codex_live: false }))).toBe(false);
    expect(persistentAllowed(s({ codex_persistent: true, codex_live: false, permissions: { codex: "supervised" } as Settings["permissions"] }))).toBe(true);
  });

  it("is never one of a model's levels, and only runs where the model lists it", () => {
    expect(effortOptionsFor("codex", [astra], astra.slug)).not.toContain(PERSISTENT);
    expect(runsPersistent(PERSISTENT, true, astra)).toBe(true);
    expect(runsPersistent(PERSISTENT, false, astra)).toBe(false);
    expect(runsPersistent(PERSISTENT, true, { ...astra, persistent: false })).toBe(false);
    expect(runsPersistent("ultra", true, astra)).toBe(false);
    expect(catalogRs).toContain(`CODEX_PERSISTENT: &str = "${PERSISTENT}"`);
  });

  it("says what it costs where it is turned on and where it is picked", () => {
    expect(translate("en", "codexPersistent.settingDesc")).toMatch(/up to a day.*plan's limit/);
    expect(translate("en", "chat.effort.persistentDesc")).toMatch(/up to a day.*plan's limit.*Stop/);
    expect(pickerTsx).toContain('t("chat.effort.persistentDesc")');
    expect(settingsTsx).toContain('checked={s.codex_persistent === true}');
  });

  it("never goes on without the person: not after a limit's reset, not on another account", () => {
    const resume = appTsx.slice(appTsx.indexOf("api.setSessionResumeAt(f.id, null)"));
    expect(resume.indexOf("f.effort === PERSISTENT")).toBeGreaterThan(0);
    expect(resume.indexOf("f.effort === PERSISTENT")).toBeLessThan(resume.indexOf("sendTo(f.id"));
    const moved = mainRs.slice(mainRs.indexOf("fn switch_provider("));
    expect(moved.slice(0, 6000)).toContain("sess.effort.take().filter(|e| e != catalog::CODEX_PERSISTENT)");
  });

  it("is never turned on by an imported file", () => {
    expect(IMPORT_NEVER).toContain("codex_persistent");
  });
});
