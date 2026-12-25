// The New Year look (owner, 2026-12-24): first snow (lib/snow-paint.ts) behind
// the app, on the message box and on the avatar's head. Offered in Settings →
// Appearance in December and January, never on by itself. It lies over the
// person's own background without changing it, and goes on the first of
// February by itself, so what they had is back. Pure; `hooks/useSnow.ts` says
// whether it is on now.
import type { Appearance } from "./appearance";

export type SeasonId = "" | "snow";

/** a day as the settings keep it, in the person's own time: "2027-02-01" */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** the months it can be turned on in */
export const seasonOpen = (now: Date): boolean => now.getMonth() === 11 || now.getMonth() === 0;

/** the day it goes away: the first of February after `now` */
export const seasonEnds = (now: Date): string => `${now.getFullYear() + (now.getMonth() === 11 ? 1 : 0)}-02-01`;

/** what the settings store when it is turned on or off */
export const seasonPatch = (on: boolean, now: Date): Pick<Appearance, "season" | "season_until"> =>
  on ? { season: "snow", season_until: seasonEnds(now) } : { season: "", season_until: "" };

/** whether it shows now: chosen, in its months, and not past its last day (one
 *  left on last winter doesn't come back in December) */
export const seasonOn = (a: Pick<Appearance, "season" | "season_until">, now: Date): boolean =>
  a.season === "snow" && seasonOpen(now) && dayKey(now) < a.season_until && a.season_until <= seasonEnds(now);
