import { useLayoutEffect, type DependencyList, type RefObject } from "react";

/**
 * A view's header is three columns: the title at the left, the Agent ⇄
 * Editor switch in the middle, the icons at the right. The two outer columns
 * are equal, so the switch sits at the header's centre. In a narrow window
 * that cut the title ("Sohb…") while the right column, holding a few icons,
 * stood half empty. The title now borrows that
 * room: the switch stays centred while the title fits its half, and moves
 * right only as far as the title needs (never over the icons).
 */
export interface HeaderRoom {
  /** the header's inner width (padding left out) */
  avail: number;
  /** the middle column's width (the switch) */
  middle: number;
  /** what the right column's content takes */
  right: number;
  /** the gap between columns */
  gap: number;
  /** what the title column's content would take uncut */
  need: number;
}

/** The title column's width in px, or null for two equal outer columns. */
export function titleColumn(r: HeaderRoom): number | null {
  const half = (r.avail - r.middle - 2 * r.gap) / 2;
  if (r.need <= half) return null;
  const room = r.avail - r.middle - r.right - 2 * r.gap;
  if (room <= half) return null;
  // rounded up: a column a fraction of a pixel short of the text still
  // ends it in "…" (1100×600 with the dock: 208.4 floored to 208 cut it)
  return Math.ceil(Math.min(r.need, room));
}

/** The grid template for a title column (null = equal halves). */
export function headerColumns(title: number | null): string {
  return title === null ? "" : `${title}px auto minmax(0, 1fr)`;
}

// display: none (a container query hid it) = no boxes
const shown = (el: Element) => el.getClientRects().length > 0;

/** A child's width with nothing cut, rounded up. scrollWidth is a whole
 *  number and can round a 142.5px text down to 142, so the laid-out text
 *  itself is measured too (a range over it keeps the part the ellipsis hides). */
function uncutWidth(k: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(k);
  const cs = getComputedStyle(k);
  const frame =
    (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) +
    (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  return Math.ceil(Math.max(k.scrollWidth, k.getBoundingClientRect().width, range.getBoundingClientRect().width + frame));
}

/** Width of a flex row's content: its shown children end to end. `uncut`
 *  reads a truncated child at its full text width. */
function contentWidth(row: HTMLElement, uncut: boolean): number {
  const kids = Array.from(row.children).filter(shown) as HTMLElement[];
  if (!kids.length) return 0;
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
  let w = gap * (kids.length - 1);
  for (const k of kids) w += uncut ? uncutWidth(k) : k.getBoundingClientRect().width;
  return w;
}

/**
 * Keeps a header's title column as wide as `titleColumn` says. `titleRef` is
 * the header's first column (a flex row holding the title); the header is
 * its parent, a three-column grid. `deps`: what changes the title's text.
 */
export function useTitleFirst(titleRef: RefObject<HTMLElement | null>, deps: DependencyList): void {
  useLayoutEffect(() => {
    const left = titleRef.current;
    const header = left?.parentElement;
    if (!left || !header || header.children.length < 3) return;
    const [, mid, right] = Array.from(header.children) as HTMLElement[];
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      const cs = getComputedStyle(header);
      const avail = header.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const cols = headerColumns(
        titleColumn({
          avail,
          middle: mid.getBoundingClientRect().width,
          right: contentWidth(right, false),
          gap: parseFloat(cs.columnGap) || 0,
          need: contentWidth(left, true),
        })
      );
      if (header.style.gridTemplateColumns !== cols) header.style.gridTemplateColumns = cols;
    };
    fit();
    // the header's size, and the right column's icons coming and going
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    ro.observe(header);
    for (const k of Array.from(right.children)) ro.observe(k);
    for (const k of Array.from(left.children)) ro.observe(k);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      header.style.gridTemplateColumns = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
