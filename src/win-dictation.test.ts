// Windows dictation through the system recogniser (lib/win-dictation.ts):
// the backend's events become the Web Speech results the composer reads.
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: unknown }[] = [];
let handler: ((e: { payload: unknown }) => void) | null = null;
let startAnswer: () => Promise<unknown> = async () => 7;
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return cmd === "win_dictation_start" ? startAnswer() : Promise.resolve();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, h: (e: { payload: unknown }) => void) => {
    handler = h;
    return () => {
      handler = null;
    };
  },
}));

import { WinSpeechRecognition, startError, webSpeechError } from "./lib/win-dictation";
import { dictationFailure } from "./lib/dictation";

const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls.length = 0;
  startAnswer = async () => 7;
});

describe("Windows dictation", () => {
  it("turns hypotheses and results into what the composer reads", async () => {
    const rec = new WinSpeechRecognition();
    rec.lang = "tr-TR";
    let text = "";
    let finals = "";
    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finals += r[0].transcript;
        else interim += r[0].transcript;
      }
      text = finals + interim;
    };
    let ended = false;
    rec.onend = () => (ended = true);
    rec.start();
    await tick();
    expect(calls[0]).toEqual({ cmd: "win_dictation_start", args: { lang: "tr-TR" } });
    handler!({ payload: { run: 7, kind: "hypothesis", text: "merhaba", error: "" } });
    expect(text).toBe("merhaba");
    handler!({ payload: { run: 7, kind: "result", text: "Merhaba dünya", error: "" } });
    handler!({ payload: { run: 6, kind: "result", text: "another run", error: "" } });
    handler!({ payload: { run: 7, kind: "hypothesis", text: "nasılsın", error: "" } });
    expect(text).toBe("Merhaba dünya nasılsın");
    rec.stop();
    expect(calls.at(-1)).toEqual({ cmd: "win_dictation_stop", args: { run: 7 } });
    handler!({ payload: { run: 7, kind: "end", text: "", error: "" } });
    expect(ended).toBe(true);
  });

  it("reports the reasons it couldn't start in the Web Speech API's words", async () => {
    startAnswer = async () => {
      throw "dictation:speech-privacy:the policy wasn't accepted";
    };
    const rec = new WinSpeechRecognition();
    const errors: string[] = [];
    rec.onerror = (e) => errors.push(e.error);
    rec.start();
    await tick();
    await tick();
    expect(errors).toEqual(["speech-privacy"]);
    expect(dictationFailure("speech-privacy", "windows").settings).toBe("privacy-speech");
    expect(dictationFailure(webSpeechError("network"), "windows").unavailable).toBeUndefined();
    expect(startError("Error: dictation:not-allowed:denied")).toEqual(["not-allowed", "denied"]);
  });

  it("ends a recogniser that was stopped while it started", async () => {
    let release!: (v: unknown) => void;
    startAnswer = () => new Promise((r) => (release = r));
    const rec = new WinSpeechRecognition();
    rec.start();
    await tick();
    rec.abort();
    release(9);
    await tick();
    expect(calls.some((c) => c.cmd === "win_dictation_stop" && (c.args as { run: number }).run === 9)).toBe(true);
  });
});
