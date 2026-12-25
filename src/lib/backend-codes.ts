// Refusals the backend sends as `<area>:<code>` and that reach a toast as they
// are, in the person's words.
// Anything else comes back unchanged. Devices have their own (lib/devices.ts).
import { tt } from "../i18n";
import { IS_MAC } from "./platform";

type AccountCode = "wait" | "hour" | "day" | "busy" | "closed" | "update" | "email" | "code" | "mail" | "failed" | "ended" | "keychain" | "offline" | "link" | "start";

export const GIT_MISSING = "git:missing";

export function codeText(e: unknown): string {
  const s = String(e).replace(/^Error:\s*/, "");
  switch (s) {
    case "fast:unsupported":
      return tt("composer.fastUnsupported");
    case "memory:gone":
      return tt("ov.memory.gone");
    case "memory:key":
      return tt("ov.memory.key");
    // no git on this computer (gitops.rs GIT_MISSING)
    case GIT_MISSING:
      return tt(IS_MAC ? "ws.git.missing" : "ws.git.missingWin");
    // settings.json couldn't be read at launch (store.rs SETTINGS_UNREAD)
    case "store:unread":
      return tt("app.settingsUnread");
    // the Renviel account's sign-in service (account_api.rs)
    case "account:wait":
    case "account:hour":
    case "account:day":
    case "account:busy":
    case "account:closed":
    case "account:update":
    case "account:email":
    case "account:code":
    case "account:mail":
    case "account:failed":
    case "account:ended":
    case "account:keychain":
    case "account:offline":
    case "account:link":
    case "account:start":
      return tt(`account.err.${s.slice("account:".length) as AccountCode}`);
    default:
      return s;
  }
}

/** The Renviel account's sign-in is no longer valid on the server; the backend
 *  has already signed it out here. */
export function signInEnded(e: unknown): boolean {
  return String(e).replace(/^Error:\s*/, "") === "account:ended";
}
