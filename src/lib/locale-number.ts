import { currentLang, tt } from "../i18n";

// A number, a share and a duration as the UI's language writes them: Turkish
// has a decimal comma ("2,0M"), the percent sign in front ("%72"), and its own
// units ("1dk 05sn"; an hour is "sa", never "s", which read as seconds).

/** "2.0" → "2,0" in Turkish: a number already rounded, with its decimals */
export const dec = (n: string | number): string => (currentLang() === "tr" ? String(n).replace(".", ",") : String(n));

/** 72 → "72%" / "%72" */
export const percent = (n: number): string => tt("chat.quota.percent", { n });

const TR = { h: "sa", m: "dk", s: "sn" } as const;
/** the short unit after a number: "h" / "m" / "s", or "sa" / "dk" / "sn" */
export const unit = (u: keyof typeof TR): string => (currentLang() === "tr" ? TR[u] : u);

/** whole seconds as "12s", "3m 05s" (a running thing's clock) */
export function clockText(s: number): string {
  return s < 60 ? `${s}${unit("s")}` : `${Math.floor(s / 60)}${unit("m")} ${String(s % 60).padStart(2, "0")}${unit("s")}`;
}

/** The locale for dates and numbers in a sentence: the system's own when it
 *  speaks the app's language (its region and clock count), else the app's
 *  language, so an English window has no Turkish month in it. */
export function uiLocale(system: string = navigator.language): string | undefined {
  const lang = currentLang();
  return system.toLowerCase().split("-")[0] === lang ? undefined : lang;
}
