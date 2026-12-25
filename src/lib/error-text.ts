// A backend error as the person reads it. Rust, Node and the system word the
// common ones in English (Windows in its own language), so they are told apart
// by the number Rust appends, "(os error N)", which means different things on
// each system. The original text stays with the sentence as its detail.
import { toast, type ExternalToast } from "sonner";
import { tt } from "../i18n";
import { codeText } from "./backend-codes";
import { IS_MAC } from "./platform";

type Common = "offline" | "timeout" | "denied" | "full" | "missing";

const MAC: Record<number, Common> = {
  1: "denied", // EPERM: also what a folder macOS protects answers
  2: "missing",
  13: "denied",
  28: "full",
  50: "offline",
  51: "offline",
  54: "offline",
  60: "timeout",
  61: "offline",
  64: "offline",
  65: "offline",
};
const WINDOWS: Record<number, Common> = {
  2: "missing",
  3: "missing",
  5: "denied",
  39: "full",
  112: "full",
  10050: "offline",
  10051: "offline",
  10053: "offline",
  10054: "offline",
  10060: "timeout",
  10061: "offline",
  10064: "offline",
  10065: "offline",
  11001: "offline",
  11002: "offline",
  11004: "offline",
};

// Without a number: Node's codes, ureq's and curl's words. A bare "permission
// denied", "timed out" or "no such file" is left alone: git, ssh and Renviel's
// own checks say those about other things.
const WORDS: [RegExp, Common][] = [
  [/\betimedout\b|\b(connection|operation) timed out\b|(^|: )timeout: /i, "timeout"],
  [
    /\b(enotfound|eai_again|enetunreach|ehostunreach|econnrefused|econnreset)\b|could(n't| not) resolve host|host not found|connection refused|network is unreachable|no route to host|nodename nor servname|temporary failure in name resolution|failed to lookup address|dns error|(^|: )connection failed$/i,
    "offline",
  ],
  [/\b(eacces|eperm)\b/i, "denied"],
  [/\benospc\b|no space left on device/i, "full"],
  [/\benoent\b|(^|: )program not found$/i, "missing"],
];

const raw = (e: unknown) => String(e).replace(/^Error:\s*/, "");

function common(s: string, mac: boolean): Common | null {
  const n = /\(os error (\d+)\)/.exec(s);
  if (n) return (mac ? MAC : WINDOWS)[Number(n[1])] ?? null;
  return WORDS.find(([re]) => re.test(s.trim()))?.[1] ?? null;
}

/** The error in the app's language where it is a known code or a common system
 *  or network error, else its own text. */
export function errorText(e: unknown, mac: boolean = IS_MAC): string {
  const known = codeText(e);
  if (known !== raw(e)) return known;
  const c = common(known, mac);
  return c ? tt(`err.${c}`) : known;
}

/** The original of an error `errorText` replaced with a general sentence: it
 *  names the file, the program or the address. */
export function errorDetail(e: unknown, mac: boolean = IS_MAC): string | undefined {
  const s = raw(e);
  return codeText(e) === s && common(s, mac) ? s : undefined;
}

/** What a toast says under the error: the caller's own line, then the original. */
export function errorDescription(e: unknown, own?: string): string | undefined {
  return [own, errorDetail(e)].filter(Boolean).join(" ") || undefined;
}

/** An error toast for a caught error. */
export function toastError(e: unknown, opts: Omit<ExternalToast, "description"> & { description?: string } = {}) {
  return toast.error(errorText(e), { ...opts, description: errorDescription(e, opts.description) });
}
