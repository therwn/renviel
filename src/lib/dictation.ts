import type { I18nKey } from "../i18n";

export type DictationOs = "mac" | "windows";

export const dictationOs = (): DictationOs =>
  typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent) ? "windows" : "mac";

/** The system settings page that fixes it (`open_system_settings`: a fixed
 *  list in main.rs; the webview names a page, never a URL). */
export type SettingsPane = "dictation" | "privacy-mic" | "privacy-speech";

export interface DictationFailure {
  /** what to tell the user (null = nothing: the user stopped it) */
  key: I18nKey | null;
  /** a notice, not an error (silence) */
  info?: boolean;
  /** no recognition service behind the API — turn the mic off */
  unavailable?: boolean;
  /** the settings page the toast offers to open */
  settings?: SettingsPane;
}

/** macOS refuses every recognition while Siri and Dictation are both off
 *  (System Settings → Keyboard → Dictation): its speech service answers
 *  "Siri and Dictation are disabled" (kLSRErrorDomain 201, in the system's
 *  language) after both permissions were granted — seen in the system log on
 *  macOS 26.6, 2026-10-22 — and WebKit hands the page that text. */
const DICTATION_OFF = /siri|dictation|dikte/i;

/**
 * A SpeechRecognition `error` event → what to say. Every one of these used
 * to end in a silent reset of the mic button: WebView2 exposes the API
 * without a working service on current runtimes (`network`), and macOS
 * reports a denied Microphone / Speech Recognition permission as
 * `not-allowed` on every later click.
 */
export function dictationFailure(error: string | undefined, os: DictationOs, message?: string): DictationFailure {
  const dictationOff = os === "mac" && !!message && DICTATION_OFF.test(message);
  switch (error) {
    case "aborted":
      // the person's own stop / abort detaches the handlers first (Chat), so
      // an abort that reaches here came from the system: say it with its reason
      if (dictationOff) return { key: "chat.dictation.err.offMac", settings: "dictation" };
      return message?.trim() ? { key: "chat.dictation.err.failed" } : { key: null };
    case "no-speech":
      return { key: "chat.dictation.err.noSpeech", info: true };
    case "audio-capture":
      return { key: "chat.dictation.err.noMic" };
    case "not-allowed":
      return { key: os === "mac" ? "chat.dictation.err.deniedMac" : "chat.dictation.err.deniedWin", settings: "privacy-mic" };
    case "service-not-allowed":
      // macOS: Dictation off, else the Speech Recognition permission; WebView2: no service at all
      if (dictationOff) return { key: "chat.dictation.err.offMac", settings: "dictation" };
      return os === "mac"
        ? { key: "chat.dictation.err.deniedMac", settings: "privacy-speech" }
        : { key: "chat.dictation.err.unavailableWin", unavailable: true };
    // the native Windows path (lib/win-dictation.ts): online speech recognition is off
    case "speech-privacy":
      return { key: "chat.dictation.err.privacyWin", settings: "privacy-speech" };
    // the native Windows path: the service was there and the network failed — retry later
    case "speech-network":
      return { key: "chat.dictation.err.network" };
    case "language-not-supported":
      return { key: "chat.dictation.err.languageWin" };
    case "network":
      // what WebView2 without a recognition service reports — retrying
      // can't help, so the mic goes off until the next launch
      return os === "windows"
        ? { key: "chat.dictation.err.unavailableWin", unavailable: true }
        : { key: "chat.dictation.err.network" };
    default:
      return { key: "chat.dictation.err.failed" };
  }
}
