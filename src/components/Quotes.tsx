import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { X } from "lucide-react";
import { useT } from "../i18n";
import { findSpan, makeQuote, quoteText, type Quote } from "@/lib/quotes";
import { IS_MAC } from "@/lib/platform";
import { useFloatingOpen } from "@/lib/toasts";
import { cn } from "@/lib/utils";

// Quoting a part of an answer (owner, 2026-12-22): text selected in an answer
// shows two actions over it, "Quote" (⌘L) and "Ask on the side" (⌘;). Quotes
// wait above the message box, each a button to its place in the answer; from
// the second one on each takes a note of its own. lib/quotes.ts has the rules.

/** the answers' bodies carry `data-answer`; every message's text is a `.msg-body` */
const TEXTS = ".msg-body";

/** The part of ONE answer the page's selection covers, null for anything else
 *  (nothing selected, a request, two messages). A press that starts beside the
 *  text, or a triple click that ends in the next row, still counts. */
export function answerRange(root: HTMLElement | null): { range: Range; body: HTMLElement } | null {
  const sel = window.getSelection();
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null;
  const whole = sel.getRangeAt(0);
  if (!whole.intersectsNode(root)) return null;
  let hit: { range: Range; body: HTMLElement } | null = null;
  for (const body of root.querySelectorAll<HTMLElement>(TEXTS)) {
    if (!whole.intersectsNode(body)) continue;
    const range = document.createRange();
    range.selectNodeContents(body);
    if (whole.compareBoundaryPoints(Range.START_TO_START, range) > 0) range.setStart(whole.startContainer, whole.startOffset);
    if (whole.compareBoundaryPoints(Range.END_TO_END, range) < 0) range.setEnd(whole.endContainer, whole.endOffset);
    if (!range.toString().trim()) continue;
    if (hit) return null;
    hit = { range, body };
  }
  return hit?.body.hasAttribute("data-answer") ? hit : null;
}

/** What is selected, as a quote of its message; null when it isn't one. */
export function selectedQuote(root: HTMLElement | null, tsOf: (idx: number) => number): Quote | null {
  const hit = answerRange(root);
  const row = hit?.body.closest<HTMLElement>("[data-msg-idx]");
  if (!hit || !row) return null;
  const at = hit.range.commonAncestorContainer;
  const el = at instanceof Element ? at : at.parentElement;
  const inside = el?.closest("pre") ? "pre" : el?.closest("code") ? "code" : null;
  const text = quoteText(hit.range.cloneContents(), inside);
  const idx = Number(row.dataset.msgIdx);
  return text ? makeQuote(text, hit.range.toString(), idx, tsOf(idx)) : null;
}

/** A quote's place in its answer's body, as it is drawn now. */
export function quoteRange(body: Element, q: Quote): Range | null {
  const nodes: Text[] = [];
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text);
  const span = findSpan(nodes.map((n) => n.data), q.find, q.len);
  if (!span) return null;
  const r = document.createRange();
  r.setStart(nodes[span.a], span.from);
  r.setEnd(nodes[span.b], span.to);
  return r;
}

type Registry = { set: (k: string, v: unknown) => void; delete: (k: string) => void };
let flashTimer = 0;
/** marks a range for a moment (CSS Custom Highlight API, where there is one) */
export function flashRange(r: Range) {
  const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  const reg = (CSS as unknown as { highlights?: Registry }).highlights;
  if (!H || !reg) return;
  reg.set("chat-quote", new H(r));
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => reg.delete("chat-quote"), 1800);
}

const Key = ({ k }: { k: string }) => <kbd className="font-sans text-caption text-muted-foreground">{IS_MAC ? `⌘${k}` : `Ctrl+${k}`}</kbd>;

const GAP = 6;
const EDGE = 8;

/** The two actions over a selection in an answer. It follows the selection as
 *  the transcript scrolls and goes with it; Esc puts it away. */
export function SelectionBar({
  root,
  scroller,
  onQuote,
  onSide,
}: {
  /** the transcript */
  root: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  onQuote: () => void;
  /** absent where the account answers no side question */
  onSide?: () => void;
}) {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  // a menu opened with the text still selected: the bar waits, Esc is the menu's
  const covered = useFloatingOpen();
  const shown = on && !covered;
  const place = useCallback(() => {
    const hit = answerRange(root.current);
    const vp = scroller.current?.getBoundingClientRect();
    const el = bar.current;
    if (!hit || !vp || !el) return setAt(null);
    const r = hit.range.getBoundingClientRect();
    // scrolled out of sight: no bar until it is back
    if (r.bottom < vp.top || r.top > vp.bottom) return setAt(null);
    const h = el.offsetHeight;
    const above = r.top - vp.top - h - GAP;
    const below = r.bottom - vp.top + GAP;
    const top = above >= 0 ? above : below + h <= vp.height ? below : EDGE;
    const left = Math.max(EDGE, Math.min(r.left - vp.left + r.width / 2 - el.offsetWidth / 2, vp.width - el.offsetWidth - EDGE));
    setAt({ left, top });
  }, [root, scroller]);
  // shown once the pointer is up (a drag still moves the selection), or as the
  // keyboard moves it
  useEffect(() => {
    let down = false;
    const look = () => setOn(!!answerRange(root.current));
    const onDown = (e: PointerEvent) => {
      if (bar.current?.contains(e.target as Node)) return;
      down = true;
      setOn(false);
    };
    // (a click that clears the selection does so after the pointer is up)
    const onUp = () => {
      down = false;
      setTimeout(look, 0);
    };
    const onChange = () => {
      if (!down) look();
    };
    const onKey = (e: KeyboardEvent) => {
      // (nor while the bar is out of sight with its text)
      if (e.key !== "Escape" || !bar.current || bar.current.style.visibility === "hidden") return;
      // Esc here never reaches the running turn
      e.preventDefault();
      e.stopPropagation();
      window.getSelection()?.removeAllRanges();
      setOn(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("selectionchange", onChange);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [root]);
  useLayoutEffect(() => {
    if (!shown) return setAt(null);
    place();
    const vp = scroller.current;
    let raf = 0;
    const again = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(place);
    };
    document.addEventListener("selectionchange", again);
    vp?.addEventListener("scroll", again, { passive: true });
    window.addEventListener("resize", again);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("selectionchange", again);
      vp?.removeEventListener("scroll", again);
      window.removeEventListener("resize", again);
    };
  }, [shown, place, scroller]);
  if (!shown) return null;
  const btn = "flex h-7 items-center gap-1.5 rounded-full px-3 text-label font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={t("quote.bar")}
      data-float=""
      data-testid="selection-bar"
      // the press must not take the selection away
      onMouseDown={(e) => e.preventDefault()}
      style={{ left: at?.left ?? 0, top: at?.top ?? 0, visibility: at ? "visible" : "hidden" }}
      className="absolute z-20 flex items-center gap-0.5 whitespace-nowrap rounded-full border border-border bg-popover p-[3px] text-foreground shadow-lg"
    >
      <button type="button" className={btn} onClick={onQuote} aria-keyshortcuts={IS_MAC ? "Meta+L" : "Control+L"}>
        {t("quote.add")} <Key k="L" />
      </button>
      {onSide && (
        <button type="button" className={btn} onClick={onSide} aria-keyshortcuts={IS_MAC ? "Meta+;" : "Control+;"}>
          {t("quote.side")} <Key k=";" />
        </button>
      )}
    </div>
  );
}

/** A quote's text in two lines, without its markdown marks. */
export function QuotedText({ text, className }: { text: string; className?: string }) {
  const plain = text.replace(/^\s*`{3,}\s*$/gm, "").replace(/`/g, "").trim();
  return <span className={cn("line-clamp-2 min-w-0 whitespace-pre-line text-left [overflow-wrap:anywhere]", className)}>{plain}</span>;
}

/** The quotes waiting above the message box. */
export function QuoteList({
  quotes,
  canShow,
  onShow,
  onNote,
  onRemove,
  onEnter,
}: {
  quotes: Quote[];
  /** its answer is still in the conversation */
  canShow: (q: Quote) => boolean;
  onShow: (q: Quote) => void;
  onNote: (id: string, note: string) => void;
  onRemove: (id: string) => void;
  /** Enter in a note: on to the message box */
  onEnter: () => void;
}) {
  const t = useT();
  const list = useRef<HTMLUListElement>(null);
  // the one that just came is in sight, also past the list's height
  const had = useRef(quotes.length);
  useLayoutEffect(() => {
    if (quotes.length > had.current) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
    had.current = quotes.length;
  }, [quotes.length]);
  return (
    // (the 2 px are the focus rings' room)
    <ul ref={list} aria-label={t("quote.list")} data-testid="quotes" className="-m-0.5 flex max-h-44 flex-1 flex-col gap-2 overflow-y-auto p-0.5 text-label">
      {quotes.map((q) => {
        const there = canShow(q);
        return (
          <li key={q.id} className="flex items-start gap-1 border-l-2 border-muted-foreground/50 pl-2.5">
            <div className="min-w-0 flex-1">
              <button
                type="button"
                disabled={!there}
                title={t(there ? "quote.show" : "quote.gone")}
                onClick={() => onShow(q)}
                className="block w-full rounded text-muted-foreground enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <QuotedText text={q.text} />
              </button>
              {(quotes.length > 1 || q.note) && (
                <input
                  value={q.note}
                  onChange={(e) => onNote(q.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    onEnter();
                  }}
                  placeholder={t("quote.note")}
                  aria-label={t("quote.note")}
                  className="h-6 w-full rounded bg-transparent text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                />
              )}
            </div>
            <button
              type="button"
              title={t("quote.remove")}
              aria-label={t("quote.remove")}
              onClick={() => onRemove(q.id)}
              className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
