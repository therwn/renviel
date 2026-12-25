import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// how long the pointer rests before a tip shows, and the window after a tip
// in which the next one shows at once (moving along a toolbar)
const DELAY_MS = 450;
const WARM_MS = 600;
const GAP = 6;
const EDGE = 8;

const plain = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// some text inside is cut off ("…"), so the tip is worth showing in full
function clipped(el: HTMLElement): boolean {
  for (const e of [el, ...el.querySelectorAll<HTMLElement>("*")].slice(0, 40)) {
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0) return true;
  }
  return false;
}

/** A tip that only repeats the label the element already shows in full adds
 *  nothing ("New session" on the New session button). */
export function repeatsLabel(text: string, shown: string, isClipped: boolean): boolean {
  return !isClipped && plain(text) !== "" && plain(text) === plain(shown);
}

/** Every `title` attribute's tooltip in the app's look. The browser's own
 *  (a system box after a second) read as a primitive piece of UI beside the
 *  app's tooltips (owner, 2026-10-22), and some 270 controls carry a `title`,
 *  so one host draws them all. While the pointer rests on such an element its
 *  title moves to `data-title` (left empty, so the browser shows nothing and
 *  React removing it can be told from us emptying it) and a tip
 *  like ui/tooltip.tsx appears under it (above it near the bottom edge);
 *  leaving, a press, a key, a scroll or the window losing focus puts the
 *  title back, before any click handler runs, so React keeps seeing its own
 *  value. Keyboard and screen-reader use never touch the attribute. */
export function TitleTips() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  useEffect(() => {
    let el: HTMLElement | null = null;
    let timer = 0;
    let lastHidden = 0;
    // the reason went or changed under the pointer ("Wait for the turn"): the
    // tip goes with it
    const changed = new MutationObserver(() => {
      if (el && el.getAttribute("title") !== "") restore();
    });
    const restore = () => {
      window.clearTimeout(timer);
      changed.disconnect();
      if (el) {
        const saved = el.getAttribute("data-title");
        // a title React set or removed meanwhile wins over the saved one
        if (saved !== null && el.getAttribute("title") === "") el.setAttribute("title", saved);
        el.removeAttribute("data-title");
        el = null;
      }
      setTip((t) => {
        if (t) lastHidden = Date.now();
        return null;
      });
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const target = (e.target as Element | null)?.closest?.("[title], [data-title]") as HTMLElement | null;
      if (target === el) return;
      restore();
      if (!target) return;
      const text = target.getAttribute("title") || target.getAttribute("data-title") || "";
      if (!text.trim()) return;
      el = target;
      target.setAttribute("data-title", text);
      target.setAttribute("title", "");
      changed.observe(target, { attributes: true, attributeFilter: ["title"] });
      // the browser's tip stays off either way; ours only when it says more
      if (repeatsLabel(text, target.innerText, clipped(target))) return;
      const show = () => {
        if (el === target && target.isConnected) setTip({ text, rect: target.getBoundingClientRect() });
      };
      if (Date.now() - lastHidden < WARM_MS) show();
      else timer = window.setTimeout(show, DELAY_MS);
    };
    const out = (e: PointerEvent) => {
      if (!el) return;
      const to = e.relatedTarget as Node | null;
      if (to && el.contains(to)) return;
      restore();
    };
    const opts = { capture: true, passive: true };
    document.addEventListener("pointerover", over, opts);
    document.addEventListener("pointerout", out, opts);
    window.addEventListener("pointerdown", restore, opts);
    window.addEventListener("keydown", restore, true);
    window.addEventListener("wheel", restore, opts);
    window.addEventListener("scroll", restore, opts);
    window.addEventListener("blur", restore);
    return () => {
      document.removeEventListener("pointerover", over, opts);
      document.removeEventListener("pointerout", out, opts);
      window.removeEventListener("pointerdown", restore, opts);
      window.removeEventListener("keydown", restore, true);
      window.removeEventListener("wheel", restore, opts);
      window.removeEventListener("scroll", restore, opts);
      window.removeEventListener("blur", restore);
      restore();
    };
  }, []);
  return tip ? createPortal(<Tip text={tip.text} rect={tip.rect} />, document.body) : null;
}

function Tip({ text, rect }: { text: string; rect: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(EDGE, rect.left + rect.width / 2 - box.width / 2), vw - box.width - EDGE);
    const below = rect.bottom + GAP;
    const top = below + box.height + EDGE <= vh ? below : Math.max(EDGE, rect.top - GAP - box.height);
    setPos({ left, top });
  }, [text, rect]);
  return (
    <div
      ref={ref}
      role="tooltip"
      data-slot="title-tip"
      className="pointer-events-none fixed z-[110] max-w-xs whitespace-pre-line break-words rounded-md bg-foreground px-2 py-1 text-label leading-snug text-background shadow-md title-tip"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      {text}
    </div>
  );
}
