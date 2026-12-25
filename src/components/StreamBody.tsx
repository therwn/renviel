import { useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { dropMarkdownCache, renderMarkdownLive } from "@/lib/markdown";
import { highlightIn } from "@/lib/highlight";
import { keepAngleText } from "@/lib/angle-text";
import { endsInOpenFence, firstChanged, LiveRetry, STREAM_MS, useThrottled } from "@/lib/stream-body";

const partHtml = (n: Node): string => (n.nodeType === 1 ? (n as Element).outerHTML : (n.textContent ?? ""));

/** What the person did to a code block (wrap on, "Show all") survives its
 *  being redrawn while the answer grows. */
function carryBlockState(from: Node | undefined, to: Node) {
  if (!(from instanceof HTMLElement) || !(to instanceof HTMLElement)) return;
  if (!from.classList.contains("code-block") || !to.classList.contains("code-block")) return;
  for (const [attr, ctl, pressed] of [
    ["data-wrap", ".code-wrap", "aria-pressed"],
    ["data-expanded", ".code-expand", "aria-expanded"],
  ] as const) {
    if (!from.hasAttribute(attr)) continue;
    to.setAttribute(attr, "");
    to.querySelector(ctl)?.setAttribute(pressed, "true");
  }
}

/** The body of a running turn's answer. Markdown is rendered at most every
 *  `STREAM_MS` and written into the DOM part by part: paragraphs and code
 *  blocks that did not change keep their nodes, so text selection, a block the
 *  person expanded and finished highlighting stay put while the tail grows
 *  (a `dangerouslySetInnerHTML` on the whole text replaced all of it on every
 *  token). The html is `renderMarkdownLive`'s sanitized output. A frame whose
 *  render reached its deadline keeps the markdown shown and puts the text
 *  after it in a plain block (LiveRetry says when to try again): turning the
 *  whole answer plain replaced every node, and on a slow machine a long
 *  answer stayed plain from then on. */
export function StreamBody({ text, className }: { text: string; className?: string }) {
  const shown = useThrottled(text, STREAM_MS, true);
  const ref = useRef<HTMLDivElement>(null);
  const parts = useRef<string[]>([]);
  const prevText = useRef<string | null>(null);
  /** the text the markdown on screen was made of */
  const mdShown = useRef("");
  /** the plain block after it, while renders miss their deadline */
  const tail = useRef<HTMLDivElement | null>(null);
  const retry = useRef(new LiveRetry());

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const src = keepAngleText(shown);
    const tried = retry.current.tryNow();
    const html = tried ? renderMarkdownLive(src) : null;
    if (html === null) {
      if (tried) retry.current.missed();
      // the text was replaced, not added to: nothing of it can stay
      if (!shown.startsWith(mdShown.current)) {
        root.replaceChildren();
        parts.current = [];
        mdShown.current = "";
        tail.current = null;
      }
      if (!tail.current) {
        tail.current = document.createElement("div");
        tail.current.className = "md-plain";
        root.append(tail.current);
      }
      tail.current.textContent = shown.slice(mdShown.current.length);
      return;
    }
    retry.current.rendered();
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    if (prevText.current !== null && prevText.current !== src) dropMarkdownCache(prevText.current);
    prevText.current = src;
    mdShown.current = shown;
    const next = Array.from(tpl.content.childNodes);
    const nextParts = next.map(partHtml);
    const from = firstChanged(parts.current, nextParts);
    // (the plain tail, if any, is the last child: it goes with the rest)
    const old = Array.from(root.childNodes);
    for (let i = from; i < next.length; i++) carryBlockState(old[i], next[i]);
    for (let i = old.length - 1; i >= from; i--) old[i].remove();
    tail.current?.remove();
    tail.current = null;
    root.append(...next.slice(from));
    parts.current = nextParts;
    if (endsInOpenFence(shown)) {
      // the block still being written stays plain until its fence closes
      const codes = root.querySelectorAll<HTMLElement>("pre:not(.code-gutter) code");
      codes[codes.length - 1]?.setAttribute("data-hl", "");
    }
    void highlightIn(root);
  }, [shown]);

  // (inside the chat's role=log: a growing answer isn't read out token by
  // token — the end of the turn is announced once, lib/live.ts)
  return <div ref={ref} className={cn("msg-body msg-streaming text-body leading-relaxed", className)} aria-busy="true" aria-live="off" />;
}
