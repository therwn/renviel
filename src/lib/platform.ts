// OS-aware display helpers. Renviel ships on macOS and Windows only, so
// "not a Mac" means Windows here: Ctrl shortcuts and `\` paths.

const nav = typeof navigator !== "undefined" ? navigator : undefined;

export const IS_MAC = /Mac/i.test(nav?.platform || nav?.userAgent || "");

/** The app's shortcut modifier is held: ⌘ (without Ctrl) on macOS, Ctrl (or
 *  ⊞) on Windows. Never Ctrl on macOS: there Ctrl+E / K / F / P / D are a text
 *  field's own keys (end of line, kill line, forward, up, forward delete) and
 *  WKWebView hands them to the page as well (probed 2026-11-26: Ctrl+E in a
 *  textarea moved the caret AND fired keydown with ctrlKey). */
export function isMod(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac: boolean = IS_MAC): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey || e.metaKey;
}

/** The key of a letter shortcut: the letter it types, and on a layout without
 *  Latin letters (Russian, Greek…, where Ctrl+D types "в" on Windows) the key
 *  in that letter's place, as lib/keybindings.ts reads its own. */
export function isLetterKey(e: Pick<KeyboardEvent, "key" | "code">, letter: string): boolean {
  if (e.key.toLowerCase() === letter) return true;
  return e.key.length === 1 && /\p{L}/u.test(e.key) && !/\p{Script=Latin}/u.test(e.key) && e.code === `Key${letter.toUpperCase()}`;
}

/** Visible label for a Cmd/Ctrl shortcut: "⌘K" on macOS, "Ctrl+K" on Windows —
 *  the label matches what `isMod` accepts. */
export function modKey(key: string, mac: boolean = IS_MAC): string {
  return mac ? `⌘${key}` : `Ctrl+${key}`;
}

/** ⌥⌘B / Ctrl+Alt+B */
export function altModKey(key: string, mac: boolean = IS_MAC): string {
  return mac ? `⌥⌘${key}` : `Ctrl+Alt+${key}`;
}

/** ⌥↑ / Alt+↑: the Option key on macOS, Alt on Windows (both set
 *  `altKey`). */
export function altKey(key: string, mac: boolean = IS_MAC): string {
  return mac ? `⌥${key}` : `Alt+${key}`;
}

/** Last path segment for display — splits on both `/` and `\` so Windows
 *  workdirs (`C:\Users\x\proj`) show `proj`, not the whole path. */
export function baseName(p: string): string {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}

/** A Windows path in one spelling: git writes `C:/x/a.ts`, the rest of the app
 *  `C:\x\a.ts`, and the same file is the same tab. A macOS path stays as it is
 *  (a backslash is part of a name there). */
export function nativePath(p: string): string {
  return /^([A-Za-z]:[\\/]|\\\\)/.test(p) ? p.replace(/\//g, "\\") : p;
}

/** A key event typed into the side-panel terminal (`[data-terminal]`).
 *  There Ctrl+K / E / J / F / P are the shell's (kill line, end of line…),
 *  so the app's global Ctrl shortcuts leave them alone; ⌘ ones still work
 *  on macOS. */
export function inTerminal(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.metaKey && !!(e.target as Element | null)?.closest?.("[data-terminal]");
}
