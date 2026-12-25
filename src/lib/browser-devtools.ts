// The in-app browser's developer tools (browser.rs `browser_devtools`): a
// Settings switch (off by default) that makes the panes opened after it
// inspectable. The panel's toolbar opens them; on a Mac Safari's Develop
// menu lists those panes too.
import { tt, type I18nKey } from "../i18n";

/** what `browser_devtools` refused with (`browser-devtools:<code>`), or null */
export function devtoolsRefusal(e: unknown): "off" | "reopen" | "safari" | "failed" | null {
  const code = /browser-devtools:([a-z]+)/.exec(String(e))?.[1];
  return code === "off" || code === "reopen" || code === "safari" || code === "failed" ? code : null;
}

/** a refusal in the person's words ("reopen" is handled by the panel: it
 *  opens the page again with the tools) */
export function devtoolsErrorText(e: unknown): string {
  switch (devtoolsRefusal(e)) {
    case "off":
      return tt("browser.devtools.err.off");
    case "safari":
      return tt("browser.devtools.err.safari");
    default:
      return tt("browser.devtools.err.failed");
  }
}

/** the Settings row's description (in the page's staged language, `T`):
 *  Safari's Develop menu is a Mac's */
export function devtoolsSettingDesc(T: (k: I18nKey) => string, mac: boolean): string {
  return mac ? `${T("settings.browser.devtoolsDesc")} ${T("settings.browser.devtoolsMac")}` : T("settings.browser.devtoolsDesc");
}
