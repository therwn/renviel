import { afterEach, describe, expect, it } from "vitest";
import { cleanDictation, cleanWords, setDictationWords } from "./lib/dictation-words";
import { parseSettingsImport, reviewImport, SettingsImportError } from "./lib/settings-import";

afterEach(() => setDictationWords(null, false));

describe("dictation words and fillers", () => {
  const opts = (fillers: boolean, words: { heard: string; written: string }[] = []) => ({ fillers, words });

  it("takes out filler sounds in English and Turkish, never a word", () => {
    expect(cleanDictation(" um, so I think uh we should erm ship it", opts(true))).toBe(" so I think we should ship it");
    expect(cleanDictation(" eee bunu ııı yarın şey yaparız", opts(true))).toBe(" bunu yarın şey yaparız");
    expect(cleanDictation(" hmm. Okay", opts(true))).toBe(" Okay");
    // words that only look like one stay
    expect(cleanDictation(" umbrella under the drum, emre and summer", opts(true))).toBe(" umbrella under the drum, emre and summer");
    // units, abbreviations and Turkish "ee" are text, not sounds
    for (const kept of [" use 10 mm spacing", " DD/MM/YYYY", " the EE team", " call the HM office", " Ee, ne oldu?", " hm, maybe", " the UM campus"]) {
      expect(cleanDictation(kept, opts(true))).toBe(kept);
    }
    // a capital at a sentence's start is still the sound
    expect(cleanDictation(" Um, so mmm we wait. Hmm", opts(true))).toBe(" so we wait.");
    // a piece that was only a filler leaves nothing; off leaves it as heard
    expect(cleanDictation(" uh", opts(true))).toBe("");
    expect(cleanDictation(" um, hi", opts(false))).toBe(" um, hi");
  });

  it("writes one's own words as whole words, any case", () => {
    const w = opts(false, [
      { heard: "renvil", written: "Renviel" },
      { heard: "type script", written: "TypeScript" },
    ]);
    expect(cleanDictation(" open Renvil in type script", w)).toBe(" open Renviel in TypeScript");
    expect(cleanDictation(" renvilx", w)).toBe(" renvilx");
    // a $ or a dot in either side is just text
    expect(cleanDictation(" cost $5", opts(false, [{ heard: "$5", written: "five dollars" }]))).toBe(" cost five dollars");
  });

  it("uses what App gave it by default", () => {
    setDictationWords([{ heard: "gee pee tee", written: "GPT" }], true);
    expect(cleanDictation(" um, ask gee pee tee")).toBe(" ask GPT");
  });

  it("stores clean entries", () => {
    expect(cleanWords([{ heard: "  a  b ", written: " c " }, { heard: "A B", written: "x" }, { heard: "", written: "y" }, { heard: "same", written: "same" }])).toEqual([
      { heard: "a b", written: "c" },
    ]);
  });

  it("travels in a settings file, checked", () => {
    const f = parseSettingsImport({ theme: "dark", dictation_words: [{ heard: "a", written: "b" }], dictation_fillers: true });
    expect(reviewImport(f, true)).toMatchObject({ dictation_words: [{ heard: "a", written: "b" }], dictation_fillers: true });
    expect(() => parseSettingsImport({ theme: "dark", dictation_words: [{ heard: 1 }] })).toThrow(SettingsImportError);
  });
});
