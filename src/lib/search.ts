// Case-insensitive matching for every search box (⌘F, ⌘K, Settings →
// History). Plain toLowerCase() is wrong twice for Turkish text:
//  - "İ" (U+0130) lowers to "i̇" — TWO UTF-16 units — so an index found in
//    the lowered string points past the original text (a DOM Range built
//    from it throws IndexSizeError, highlights land on the wrong letters);
//  - "I" lowers to "i" but "ı" stays "ı", so "ışık" never finds "IŞIK" and
//    "istanbul" never finds "İstanbul".
// foldCase maps İ/I/ı/i to "i" (and final ς to σ) and never changes the
// length: index k in the folded string is index k in the original, so the
// result can drive DOM ranges directly. main::fold_char is the Rust twin
// used by the ⌘K message search — keep the two in sync.

const SPECIAL = /[ıς]/g; // dotless ı, final ς (already lowercase)
const special = (c: string) => (c === "ı" ? "i" : "σ");

export function foldCase(s: string): string {
  // İ → I first so toLowerCase can't expand it
  const out = s.replace(/İ/g, "I").toLowerCase().replace(SPECIAL, special);
  if (out.length === s.length) return out;
  // some other character changed length when lowered (Unicode has none
  // besides İ today) — fold code point by code point and keep the original
  // wherever lowering would change the length
  let r = "";
  for (const ch of s) {
    const l = ch === "İ" ? "i" : ch.toLowerCase();
    r += l.length === ch.length ? l.replace(SPECIAL, special) : ch;
  }
  return r;
}

/** `needle` must already be folded (fold the query once, not per row) */
export function foldIncludes(hay: string, foldedNeedle: string): boolean {
  return foldCase(hay).includes(foldedNeedle);
}

/** Rows a message search may land on: what the transcript shows as a
 *  message. Hidden holders (handoff, turn), switch dividers (JSON), tool
 *  rows and collapsed thinking/plan rows don't count — a ⌘K hit there
 *  opened ⌘F on "No matches". main::searchable is the Rust twin. */
export function isSearchable(m: { role: string; kind?: string | null }): boolean {
  if (m.role === "user" || m.role === "agent") return true;
  return m.role === "system" && m.kind !== "handoff" && m.kind !== "switch" && m.kind !== "turn" && m.kind !== "permission" && m.kind !== "foldertrust";
}
