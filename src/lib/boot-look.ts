import type { Settings } from "../api";
import { LANG_CHOICE } from "../i18n";

/** Zoom, density and language as last saved, for a window's first frames:
 *  settings come one IPC after the first render, and until then the UI drew
 *  at 100 %, comfortable and in the OS language, then rescaled and
 *  re-translated in one frame (the main window waits hidden for them; a
 *  session window, or a main window shown by Rust's fallback, does not).
 *  Like `renviel-theme`: only saved values, never Settings' preview.
 *  index.html reads the same key for `<html lang>` and `data-density`. */
export const BOOT_KEY = "renviel-boot";

export type BootLook = {
  ui_scale: number;
  density: "comfortable" | "compact";
  language: "system" | "en" | "tr";
};

export function readBootLook(): Partial<BootLook> {
  try {
    const b = JSON.parse(localStorage.getItem(BOOT_KEY) || "null");
    if (!b || b.v !== 1) return {};
    const out: Partial<BootLook> = {};
    if (typeof b.ui_scale === "number" && Number.isFinite(b.ui_scale)) out.ui_scale = b.ui_scale;
    if (b.density === "comfortable" || b.density === "compact") out.density = b.density;
    if (b.language === "system" || b.language === "en" || b.language === "tr") out.language = b.language;
    return out;
  } catch {
    return {};
  }
}

export function rememberBootLook(s: Pick<Settings, "ui_scale" | "density" | "language">) {
  try {
    localStorage.setItem(
      BOOT_KEY,
      JSON.stringify({ v: 1, ui_scale: s.ui_scale ?? 1, density: s.density ?? "comfortable", language: LANG_CHOICE.on ? (s.language ?? "system") : "en" })
    );
  } catch {
    /* storage full or off: the next launch starts from the defaults */
  }
}
