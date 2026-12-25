import { describe, expect, it } from "vitest";
import mainRs from "../../src-tauri/src/main.rs?raw";
import { t, type I18nKey } from "../i18n";
import { IMPORTED_SESSION_TITLE, NEW_SESSION_TITLE, sessionTitle } from "./session-title";

const en = (k: I18nKey, v?: Record<string, string | number>) => t("en", k, v);
const tr = (k: I18nKey, v?: Record<string, string | number>) => t("tr", k, v);

describe("a session's shown title", () => {
  it("says the backend's placeholder titles in the UI's language", () => {
    expect(sessionTitle("New session", tr)).toBe("Yeni oturum");
    expect(sessionTitle("Imported session", tr)).toBe("İçe aktarılan oturum");
    expect(sessionTitle("", tr)).toBe("Adsız oturum");
    expect(sessionTitle(undefined, en)).toBe("Untitled session");
    expect(sessionTitle("New session", en)).toBe("New session");
  });

  it("keeps a session's own title as it is", () => {
    expect(sessionTitle("Fix the login bug", tr)).toBe("Fix the login bug");
    expect(sessionTitle("Yeni oturum", en)).toBe("Yeni oturum");
  });

  it("matches the titles the backend stores", () => {
    expect(mainRs).toContain(`title: "${NEW_SESSION_TITLE}".into()`);
    expect(mainRs).toContain(`if sess.title == "${NEW_SESSION_TITLE}"`);
    expect(mainRs).toContain(`"${IMPORTED_SESSION_TITLE}".into()`);
  });
});
