/** Settings: which page it opens on and what its footer offers (pure, tested
 *  in src/settings-nav.test.ts). */

/** localStorage key of the page the person had open last (per viewer) */
export const SETTINGS_CAT_KEY = "renviel-settings-cat";

/** the page of a first opening: the Renviel account is optional and unlocks
 *  nothing, so it isn't the page Settings greets with */
export const FIRST_CAT = "appearance";

/** pages where nothing is staged: what they do applies at once (account,
 *  provider accounts) or they only show (usage, history). Data and About
 *  stage settings (auto-archive, import, reset; update checks and channel),
 *  so they keep Save / Cancel. */
export const NOTHING_STAGED = ["account", "accounts", "usage", "history", "storage"] as const;

/** the page Settings opens on: the one asked for, else the last one the
 *  person had open (if it still exists), else Appearance */
export function openingCat<C extends string>(asked: C | undefined, stored: string | null, cats: readonly C[]): C {
  if (asked && cats.includes(asked)) return asked;
  if (stored && (cats as readonly string[]).includes(stored)) return stored as C;
  if ((cats as readonly string[]).includes(FIRST_CAT)) return FIRST_CAT as C;
  return cats[0];
}

/** the footer: only "Close" on a page that stages nothing, unless a change
 *  waits on another page (then Save / Cancel, so it isn't lost) */
export function footerMode(cat: string, dirty: boolean): "close" | "save" {
  return !dirty && (NOTHING_STAGED as readonly string[]).includes(cat) ? "close" : "save";
}

export function readSettingsCat(): string | null {
  try {
    return localStorage.getItem(SETTINGS_CAT_KEY);
  } catch {
    return null;
  }
}

export function writeSettingsCat(cat: string) {
  try {
    localStorage.setItem(SETTINGS_CAT_KEY, cat);
  } catch {
    // private window / blocked storage: Settings still opens, on Appearance
  }
}
