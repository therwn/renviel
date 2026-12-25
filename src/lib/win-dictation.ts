// The composer's dictation on Windows through the system's own speech
// recognition (backend win_dictation.rs): WebView2's webkitSpeechRecognition
// has no service behind it. This class speaks the Web Speech API's shape —
// continuous, interim results, `onresult` / `onerror` / `onend`, start / stop /
// abort — so Chat drives it like the macOS recogniser.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

interface WinEvent {
  run: number;
  kind: "hypothesis" | "result" | "end" | "error";
  text: string;
  error: string;
}

type Result = { isFinal: boolean; 0: { transcript: string }; length: 1 };

/** the backend's words → the Web Speech error names lib/dictation.ts knows */
export function webSpeechError(code: string): string {
  if (code === "network") return "speech-network";
  return code || "failed";
}

/** `dictation:<code>:<detail>` from win_dictation_start → [code, detail] */
export function startError(e: unknown): [string, string] {
  const m = /dictation:([a-z-]+):?(.*)$/s.exec(String(e));
  return m ? [m[1], m[2]] : ["failed", String(e)];
}

export const hasWinDictation = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && /Windows/i.test(navigator.userAgent);

export class WinSpeechRecognition {
  continuous = true;
  interimResults = true;
  lang = "";
  onresult: ((ev: { resultIndex: number; results: Result[] }) => void) | null = null;
  onerror: ((ev: { error: string; message: string }) => void) | null = null;
  onend: (() => void) | null = null;
  private run = 0;
  private finals: string[] = [];
  private un: UnlistenFn | null = null;
  private ended = false;

  start() {
    void this.begin();
  }

  private async begin() {
    this.un = await listen<WinEvent>("win-dictation", (e) => this.handle(e.payload));
    try {
      this.run = await invoke<number>("win_dictation_start", { lang: this.lang || null });
      // stopped while it was starting: end the recogniser that just began
      if (this.ended) void invoke("win_dictation_stop", { run: this.run }).catch(() => {});
    } catch (e) {
      const [code, message] = startError(e);
      this.onerror?.({ error: webSpeechError(code), message });
      this.finish();
    }
  }

  private handle(e: WinEvent) {
    if (!this.run || e.run !== this.run || this.ended) return;
    const r = (text: string, isFinal: boolean): Result => ({ isFinal, 0: { transcript: text }, length: 1 });
    if (e.kind === "hypothesis") {
      // a phrase after the first is written after a space (Windows gives none)
      const results = [...this.finals.map((f) => r(f, true)), r((this.finals.length ? " " : "") + e.text, false)];
      this.onresult?.({ resultIndex: this.finals.length, results });
    } else if (e.kind === "result") {
      // a final piece gets the space Windows leaves out between phrases
      this.finals.push((this.finals.length ? " " : "") + e.text);
      this.onresult?.({ resultIndex: this.finals.length - 1, results: this.finals.map((f) => r(f, true)) });
    } else {
      if (e.error) this.onerror?.({ error: webSpeechError(e.error), message: "" });
      this.finish();
    }
  }

  private finish() {
    if (this.ended) return;
    this.ended = true;
    this.un?.();
    this.onend?.();
  }

  /** the final result of what was heard still arrives, then `end` */
  stop() {
    if (this.run) void invoke("win_dictation_stop", { run: this.run }).catch(() => {});
    else this.finish();
  }

  /** nothing more is delivered */
  abort() {
    this.onresult = this.onerror = this.onend = null;
    this.stop();
    this.finish();
  }
}
