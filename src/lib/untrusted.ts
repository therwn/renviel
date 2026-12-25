/** Characters a person can't see but a model reads: zero-width and bidi
 *  controls, the Unicode "tag" block (U+E0000–E007F) that can spell a whole
 *  instruction in text that looks empty, and the variation selectors
 *  (U+FE00–FE0F, U+E0100–E01EF), which can carry bits the same way. Third-party
 *  text (issues, review comments) loses them before it reaches a draft. ZWJ
 *  (U+200D) stays: emoji sequences are made of it. */
const INVISIBLE =
  /[​‌‎‏‪-‮⁠-⁤⁦-⁯﻿︀-️\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** What a person must SEE for text that is shown to be approved, as opposed
 *  to text that is cleaned before a draft: every format character (`Cf`: bidi
 *  overrides and isolates, zero-width, joiners, soft hyphen, BOM, tags),
 *  variation selectors, line / paragraph separators, spaces that are not an
 *  ordinary space (a no-break space is not a separator to a shell), and
 *  control characters other than newline and tab. */
const UNSEEN =
  // eslint-disable-next-line no-control-regex
  /[\p{Cf}\p{Zl}\p{Zp}︀-️\u{E0100}-\u{E01EF}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|(?! )\p{Zs}|\r(?!\n)/gu;

/** `text` for DISPLAY with every character a person can't see replaced by a
 *  visible `<U+XXXX>` marker. The string that is acted on is never this one:
 *  an approval is answered for the original, the card only shows it honestly. */
export function showInvisible(text: string): string {
  return text.replace(UNSEEN, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);
}

/** Code and file names of other people, for READING: what hides or reorders
 *  text is drawn as its code point, so a diff can't show one thing and hold
 *  another. An emoji's own joiners and selectors stay (`showInvisible` would
 *  break every ❤️ of a README), and so do the wider spaces, which hide nothing. */
export function showHidden(text: string): string {
  return text.replace(UNSEEN, (c: string, at: number) => {
    if (/\p{Zs}/u.test(c)) return c;
    if ((c === "\u200D" || c === "\uFE0F") && /[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\d#*]$/u.test(text.slice(Math.max(0, at - 2), at))) return c;
    return showInvisible(c);
  });
}
