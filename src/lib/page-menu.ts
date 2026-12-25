// The web view's own right-click menu on an empty part of the page is a
// browser's: Refresh (Reload on macOS), Save as, Print. A click on Refresh threw
// away the queued messages and whatever was half typed. It opens now only where
// it has something to give: a text field, selected text, a picture. The app's
// own menus (Radix) open from the same event and keep working: they cancel the
// system's themselves.

const FIELD = 'input, textarea, [contenteditable]:not([contenteditable="false"]), img, .xterm';

/** Has the system's menu something to do here? */
export function wantsSystemMenu(target: Element | null, selected: string): boolean {
  return selected.trim() !== "" || !!target?.closest?.(FIELD);
}

/** Listens on this window for good; returns the remover (tests). */
export function installPageMenu(win: Window = window): () => void {
  const on = (e: MouseEvent) => {
    if (!wantsSystemMenu(e.target as Element | null, win.getSelection()?.toString() ?? "")) e.preventDefault();
  };
  win.addEventListener("contextmenu", on);
  return () => win.removeEventListener("contextmenu", on);
}
