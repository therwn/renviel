import { useEffect, useState } from "react";

// Stacking above the stock z-50 of Radix dialogs / popovers / selects.
// The first-run tour is an in-tree overlay above the whole app; the sign-in
// dialogs it opens (SignInDialog, the endpoint form) are portaled
// to <body> and painted UNDER it at z-50 — invisible, yet modal: the first
// click dismissed them unseen and a key could never be typed.

/** the picture viewer, over the whole window: above the stock layer, so the
 *  app's shortcuts rest (what they open would be unseen behind it) */
export const Z_PICTURE = "z-[60]";
/** the first-run tour (Onboarding) */
export const Z_TOUR = "z-[90]";
/** sign-in dialogs: above the tour, which can open them (content + overlay) */
export const Z_SIGN_IN = "z-[95]";
/** the app's yes / no question (ConfirmHost): above every other layer, since
 *  a dialog, the tour or a sign-in form may be the one asking */
export const Z_CONFIRM = "z-[100]";

/** A layer on its way out: Radix keeps a closed dialog, menu or popover
 *  mounted with data-state="closed" while it fades (styles.css animate-out),
 *  so "is something open?" must skip it — a shortcut or an Esc in that
 *  ~150 ms counted it as open and did nothing. A popper wrapper has no state
 *  of its own: its content's counts. */
export function isClosing(el: Element): boolean {
  if (el.getAttribute("data-state") === "closed") return true;
  return el.hasAttribute("data-radix-popper-content-wrapper") && !!el.querySelector(':scope > [data-state="closed"]');
}

/** A closing menu, popover or dialog's onCloseAutoFocus: Radix gives the
 *  focus back to the trigger once the exit animation ends, ~150 ms after an
 *  item ran; an item that moved the focus itself by then (the composer after
 *  "restore draft", a dialog it opened) lost it to the trigger. Kept where it
 *  went unless that is the closing layer itself or nowhere. */
export function keepMovedFocus(e: Event) {
  const a = document.activeElement;
  if (a && a !== document.body && !a.closest('[data-state="closed"]')) e.preventDefault();
}

/** `onCloseAutoFocus` for the ui/ primitives: the caller's first, then `keepMovedFocus` */
export function closeFocus(own?: (e: Event) => void) {
  return (e: Event) => {
    own?.(e);
    if (!e.defaultPrevented) keepMovedFocus(e);
  };
}

/** an open (not closing) dialog anywhere in the window */
export function dialogOpen(doc: Document = document): boolean {
  for (const el of doc.querySelectorAll("[role=dialog]")) if (!isClosing(el)) return true;
  return false;
}

/** A page of the main area drawn over a chat that stays mounted under it
 *  (Settings: App marks its host `data-page-over` while it shows). The chat's
 *  window keys (⌘F, ⇧⌘M, ⌘;) stay quiet then: they acted on a chat no one
 *  could see. */
export function pageOver(doc: Document = document): boolean {
  return !!doc.querySelector("[data-page-over]");
}

/** A dialog painted above the stock z-50 layer is open (a sign-in form, the
 *  install pop-up, a key form, the tour, a confirm question). Read from the
 *  DOM so every such dialog counts, whoever opened it. */
export function highLayerOpen(doc: Document = document): boolean {
  for (const el of doc.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')) {
    if (isClosing(el)) continue;
    const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
    if (Number.isFinite(z) && z > 50) return true;
  }
  return false;
}

/** `highLayerOpen`, kept current while dialogs come and go */
export function useHighLayerOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const look = () => setOpen(highLayerOpen());
    look();
    // once a frame at most: every streamed piece of a reply is a DOM change,
    // and each one queried every dialog's computed style
    let raf = 0;
    const schedule = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          look();
        });
    };
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "role"] });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);
  return open;
}
