// Settings → Personalization → Dictation: words of one's own (what the
// recogniser hears → what is written) and taking out filler sounds ("um",
// "uh", "ıı", "eee"). Applied to each FINAL piece of dictated text the
// composer receives, on macOS (WebKit's recogniser) and Windows
// (lib/win-dictation.ts) alike; the interim text is shown as heard. Pure,
// apart from the one setting App and session windows give it
// (`setDictationWords`, like lib/pricing.ts setPriceBook). Tested in
// src/dictation-words.test.ts.

export interface DictationWord {
  /** what the recogniser writes */
  heard: string;
  /** what should be written instead */
  written: string;
}

export interface DictationOptions {
  words: DictationWord[];
  fillers: boolean;
}

/** at most this many words of one's own (a regex each) */
export const MAX_WORDS = 100;

let current: DictationOptions = { words: [], fillers: false };

export function setDictationWords(words: DictationWord[] | null | undefined, fillers: boolean | null | undefined) {
  current = { words: cleanWords(words), fillers: !!fillers };
}

/** the setting as it may be stored: both sides one trimmed line, ≤ 100 characters */
export function cleanWords(words: DictationWord[] | null | undefined): DictationWord[] {
  const out: DictationWord[] = [];
  const seen = new Set<string>();
  for (const w of words ?? []) {
    const heard = String(w?.heard ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    const written = String(w?.written ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
    const key = heard.toLocaleLowerCase();
    if (!heard || heard === written || seen.has(key) || out.length >= MAX_WORDS) continue;
    seen.add(key);
    out.push({ heard, written });
  }
  return out;
}

// filler sounds only, never a word with a meaning ("like", "şey", "yani" stay):
// English um / uh / erm / hmm and their drawn-out spellings, Turkish eee / ıı /
// ımm. What doubles as a unit, an abbreviation or a word stays: "mm", "hm",
// Turkish "ee" ("Ee, ne oldu?") need three letters to count (mmm, hmm, eee),
// and a token in capitals (MM, EE, HM, UM) is never a filler.
const FILLERS = /(?<![\p{L}\p{N}])(?:u+m+|u+h+m*|e+r+m+|h+m{2,}|m{3,}|e{3,}h*|ı{2,}|ı+m+|a+h{2,})(?![\p{L}\p{N}])[,.…]*/giu;

/** a match written in capitals is an abbreviation, not a sound */
const dropFiller = (m: string): string => {
  const letters = m.replace(/[,.…]+$/u, "");
  return letters.length > 1 && letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase() ? m : "";
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One final piece of dictated text with the person's words and, when asked,
 *  without filler sounds. Spacing stays as it came (a piece usually starts
 *  with a space); doubled spaces left by a removal close up. */
export function cleanDictation(text: string, opts: DictationOptions = current): string {
  let s = text;
  if (opts.fillers) {
    s = s
      .replace(FILLERS, dropFiller)
      .replace(/ {2,}/g, " ")
      .replace(/ +([,.!?;:])/g, "$1")
      .replace(/^ +(?=\S)/, text.startsWith(" ") ? " " : "")
      .replace(/(?<=\S) +$/, text.endsWith(" ") ? " " : "");
    // a piece that was only a filler leaves nothing
    if (!s.trim()) return "";
  }
  for (const w of opts.words) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(w.heard)}(?![\\p{L}\\p{N}])`, "giu");
    s = s.replace(re, () => w.written);
  }
  return s;
}
