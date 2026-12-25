// Which profile the in-app browser opens a session's pages with
// (browser_profiles.rs): "default", "temp" (this session's, until Renviel
// quits) or a named profile's id. Kept per session and viewer.
import type { BrowserProfile } from "../api";
import { tt } from "../i18n";
import { codeText } from "./backend-codes";

const KEY = "renviel-browser-profile:";

/** the session's profile; one that no longer exists reads as "default" */
export function readProfile(sessionId: string | null | undefined, profiles: readonly BrowserProfile[]): string {
  if (!sessionId) return "default";
  let v: string | null = null;
  try {
    v = localStorage.getItem(KEY + sessionId);
  } catch {
    // storage can be unavailable: the default profile
  }
  if (v === "temp" && sessionId) return "temp";
  if (v && profiles.some((p) => p.id === v)) return v;
  return "default";
}

export function saveProfile(sessionId: string | null | undefined, profile: string) {
  if (!sessionId) return;
  try {
    if (profile === "default") localStorage.removeItem(KEY + sessionId);
    else localStorage.setItem(KEY + sessionId, profile);
  } catch {
    // only a convenience
  }
}

/** a deleted session's choice goes with it */
export function forgetProfile(sessionId: string) {
  try {
    localStorage.removeItem(KEY + sessionId);
  } catch {
    // only a convenience
  }
}

/** drops the choices of sessions that no longer exist (deleted all at once,
 *  or before forgetProfile did it) */
export function pruneProfiles(existing: Iterable<string>) {
  const keep = new Set(existing);
  try {
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(KEY) && !keep.has(k.slice(KEY.length))) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    // only a convenience
  }
}

/** the name the toolbar shows */
export function profileName(profile: string, profiles: readonly BrowserProfile[]): string {
  if (profile === "temp") return tt("browser.profile.temp");
  return profiles.find((p) => p.id === profile)?.name ?? tt("browser.profile.default");
}

/** a refusal in the person's words (`browser-profile:<code>`) */
export function profileErrorText(e: unknown): string {
  const s = String(e).replace(/^Error:\s*/, "");
  const code = /^browser-profile:([a-z0-9-]+)/.exec(s)?.[1];
  switch (code) {
    case "macos14":
      return tt("browser.profile.err.macos14");
    case "shared":
      return tt("browser.profile.err.shared");
    case "name":
      return tt("browser.profile.err.name");
    case "too-many":
      return tt("browser.profile.err.tooMany");
    case "unknown":
      return tt("browser.profile.err.unknown");
    default:
      return codeText(s);
  }
}
