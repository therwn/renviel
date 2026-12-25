import { toastError } from "./error-text";
import { api } from "../api";
import { tt } from "../i18n";

// The controls of a fenced code block (lib/markdown.ts buildCodeBlock):
// span[role=button] that a container drives through one delegated handler.

const CONTROLS = ".code-copy, .code-expand, .code-wrap, .code-open, .code-show";

/** what the container does with "Show here": draw the block in a visual's
 *  sandboxed, network-less frame (the chat, Compare; such a container carries
 *  `data-code-show`). Anywhere else the control isn't shown (styles.css) and a
 *  click on it does nothing: never the system browser, which is "Open in
 *  browser"'s job. */
export interface CodeOptions {
  onShow?: (code: string) => void;
}

/** copy the <pre> next to a code block's "Copy" control */
function copyCode(ctl: HTMLElement) {
  const code = ctl.closest(".code-block")?.querySelector("pre.code-main, pre:not(.code-gutter)")?.textContent ?? "";
  navigator.clipboard
    .writeText(code)
    .then(() => {
      ctl.textContent = tt("chat.copied");
      ctl.setAttribute("data-copied", "");
      setTimeout(() => {
        ctl.textContent = tt("chat.copy");
        ctl.removeAttribute("data-copied");
      }, 1500);
    })
    .catch(() => {});
}

/** Run one control: copy, open in browser, expand / collapse, wrap. */
export function codeControl(el: HTMLElement, opts: CodeOptions = {}) {
  const block = el.closest(".code-block") as HTMLElement | null;
  if (!block) return;
  if (el.classList.contains("code-show")) {
    const code = block.querySelector("pre.code-main")?.textContent ?? "";
    opts.onShow?.(code);
  } else if (el.classList.contains("code-copy")) {
    copyCode(el);
  } else if (el.classList.contains("code-open")) {
    const code = block.querySelector("pre.code-main")?.textContent ?? "";
    void api.previewHtml(code).catch((e) => toastError(e));
  } else if (el.classList.contains("code-expand")) {
    const open = !block.hasAttribute("data-expanded");
    block.toggleAttribute("data-expanded", open);
    el.setAttribute("aria-expanded", String(open));
    el.textContent = open ? tt("code.showLess") : tt("code.showAll", { n: block.dataset.lines ?? "" });
  } else if (el.classList.contains("code-wrap")) {
    const on = !block.hasAttribute("data-wrap");
    block.toggleAttribute("data-wrap", on);
    el.setAttribute("aria-pressed", String(on));
  }
}

/** A click on a control inside `target`: runs it and returns true (the
 *  caller's default — an agent `<a>` around the block — is prevented). */
export function codeClick(e: { target: EventTarget | null; preventDefault(): void }, opts: CodeOptions = {}): boolean {
  const ctl = (e.target as HTMLElement | null)?.closest?.(CONTROLS) as HTMLElement | null;
  if (!ctl) return false;
  e.preventDefault();
  codeControl(ctl, opts);
  return true;
}

/** Enter / Space on a focused control (they are span[role=button]). */
export function codeKey(e: { key: string; target: EventTarget | null; preventDefault(): void }, opts: CodeOptions = {}): boolean {
  const el = e.target as HTMLElement | null;
  if ((e.key !== "Enter" && e.key !== " ") || !el?.matches?.(CONTROLS)) return false;
  e.preventDefault();
  codeControl(el, opts);
  return true;
}

/** The handlers for a container whose rendered markdown has no click handling
 *  of its own (side questions, subagent threads, the PR inbox, release notes):
 *  the controls work there too, and a click on one never follows a link. */
export function codeHandlers(opts: CodeOptions = {}) {
  return {
    onClick: (e: { target: EventTarget | null; preventDefault(): void }) => void codeClick(e, opts),
    onKeyDown: (e: { key: string; target: EventTarget | null; preventDefault(): void }) => void codeKey(e, opts),
  };
}
