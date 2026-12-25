import { useEffect, useState } from "react";

/**
 * Where the app's toasts go and which ones are one of a kind
 * (components/ui/sonner.tsx draws them).
 */

/** The toast saying a session waits on an approval or a question: one per
 *  session. A second card of the same turn, or a window's resync of a card
 *  it already announced, replaces it instead of stacking a copy. */
export function approvalToastId(sessionId: string): string {
  return `approval:${sessionId}`;
}

export type ToasterPlace = "bottom-right" | "bottom-left" | "top-center";

/**
 * The toaster's corner. Bottom right by default; bottom left while the
 * in-app browser's native pane covers the right side (it is drawn over all
 * app UI); at the top centre while a modal dialog is open, so a toast never
 * lands on the dialog's footer buttons (Save, Cancel, Commit…) — the top is
 * the dialog's title, and its close button sits in a corner. The browser
 * pane is hidden while a modal is open (BrowserView `covered`), so the two
 * rules never meet.
 */
export function toasterPlace(o: { modal: boolean; browserRight: boolean }): ToasterPlace {
  if (o.modal) return "top-center";
  return o.browserRight ? "bottom-left" : "bottom-right";
}

/** px a bottom toast keeps from the window's bottom while Settings is up (a
 *  page, not a dialog): over its footer, so Cancel and Save stay clear. */
const SETTINGS_FOOTER = 84;

/** The toaster's distance from the bottom; undefined: sonner's own. */
export function toasterLift(settings: boolean): number | undefined {
  return settings ? SETTINGS_FOOTER : undefined;
}

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">;
/** a toast's own height and its distance from the edge, with room to spare */
const TOAST_ZONE = 110;

/** px from the bottom that keep a toast off the message boxes on screen: Send,
 *  the mic and the line under the box are in the toaster's corner. Undefined
 *  when no box reaches that corner (a dock is under the chat, the start view's
 *  box is in the middle), or when a tall one leaves no room over it. */
export function composerLift(boxes: readonly Box[], toaster: { left: number; right: number }, height: number): number | undefined {
  const tops = boxes
    .filter((b) => b.width > 0 && b.left < toaster.right && b.right > toaster.left && b.bottom > height - TOAST_ZONE)
    .map((b) => b.top);
  const lift = height - Math.min(...tops) + 8;
  return tops.length && lift + TOAST_ZONE < height ? Math.round(lift) : undefined;
}

/** What `isModalDialog` reads of an element (an Element in the app). */
export interface DialogLike {
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  closest(selector: string): unknown;
}

/**
 * An open dialog that takes the whole window: a Radix Dialog / AlertDialog
 * (New session, the confirm dialog…). Not a popover (role=dialog
 * too, but anchored to its trigger), not a card in the transcript that asks
 * for an answer (role=alertdialog for screen readers, `data-inline-card`),
 * not one that is closing.
 */
export function isModalDialog(el: DialogLike): boolean {
  const role = el.getAttribute("role");
  if (role !== "dialog" && role !== "alertdialog") return false;
  if (el.hasAttribute("data-inline-card")) return false;
  if (el.getAttribute("data-state") === "closed") return false;
  return !el.closest("[data-radix-popper-content-wrapper]");
}

const DIALOGS = '[role="dialog"], [role="alertdialog"]';

/** A modal dialog open in the page. Radix portals its dialogs to the end of
 *  <body>, outside the app's root, so only those subtrees are looked at. */
export function modalOpenIn(body: ParentNode & { children: HTMLCollection }): boolean {
  for (const child of Array.from(body.children)) {
    if (child.id === "root") continue;
    if (isModalDialog(child)) return true;
    for (const el of Array.from(child.querySelectorAll(DIALOGS))) if (isModalDialog(el)) return true;
  }
  return false;
}

const FLOATING = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';
/** A menu, a list or a dialog open over the app: Esc is its own then. (The
 *  toaster and tooltips are outside the root too, and are none of these.) */
export function floatingOpenIn(body: ParentNode & { children: HTMLCollection }): boolean {
  for (const child of Array.from(body.children)) {
    if (child.id === "root") continue;
    const all = child.matches(FLOATING) ? [child, ...child.querySelectorAll(FLOATING)] : [...child.querySelectorAll(FLOATING)];
    if (all.some((el) => el.getAttribute("data-state") !== "closed")) return true;
  }
  return false;
}

/** Whether a modal dialog is open, followed as Radix adds and removes its
 *  portals (a change of <body>'s children, not every DOM change). */
export const useModalOpen = (): boolean => useBody(modalOpenIn);

/** the same for `floatingOpenIn` */
export const useFloatingOpen = (): boolean => useBody(floatingOpenIn);

function useBody(read: (body: HTMLElement) => boolean): boolean {
  const [open, setOpen] = useState(() => (typeof document === "undefined" ? false : read(document.body)));
  useEffect(() => {
    const check = () => setOpen(read(document.body));
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true });
    return () => mo.disconnect();
  }, [read]);
  return open;
}
