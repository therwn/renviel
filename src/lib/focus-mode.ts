// Focus rings only while the person walks the app with Tab (2026-11-30:
// rings showed during ordinary use, where they aren't needed). `:focus-visible`
// alone showed them after any typing: a menu, a dialog or a field focused by
// the app right after a keystroke counted as keyboard focus, and a clicked
// text field always matches it. Tab (or Shift-Tab) puts `data-kbd` on <html>,
// which lets the rings show (styles.css); a pointer press takes it off again.

export const KBD_ATTR = "data-kbd";

/** whether this key starts keyboard navigation */
export const walksFocus = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">) =>
  e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey;

/** Listens on this window for good; returns the remover (tests). */
export function installFocusMode(doc: Document = document): () => void {
  const root = doc.documentElement;
  const onKey = (e: KeyboardEvent) => {
    if (walksFocus(e)) root.setAttribute(KBD_ATTR, "");
  };
  const onPointer = () => root.removeAttribute(KBD_ATTR);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("pointerdown", onPointer, true);
  return () => {
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("pointerdown", onPointer, true);
  };
}
