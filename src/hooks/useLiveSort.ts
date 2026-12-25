import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { DRAG_SLOP, flipShifts, liveOrder, sameOrder } from "@/lib/live-sort";
import { reducedMotion } from "@/lib/appearance";

type Axis = "x" | "y";

const at = (el: HTMLElement, axis: Axis) => (axis === "y" ? el.offsetTop : el.offsetLeft);
const len = (el: HTMLElement, axis: Axis) => (axis === "y" ? el.offsetHeight : el.offsetWidth);
const item = (root: HTMLElement | null, id: string) => root?.querySelector<HTMLElement>(`[data-sort-id="${CSS.escape(id)}"]`) ?? null;

/** The items of `root` slide from where they were to where a new order put
 *  them (FLIP, Web Animations): positions are read from the layout
 *  (offsetTop / offsetLeft, which a running animation's transform doesn't
 *  change), after every change of `ids`. Only a new ORDER of the same items
 *  slides; an item added or removed (a dock's panel opened or closed) moves
 *  the rest at once (`flipShifts`). `skip` = the item the pointer moves. */
export function useFlip(rootRef: RefObject<HTMLElement | null>, ids: readonly string[], axis: Axis, skip: string | null | (() => string | null)) {
  const prev = useRef<Map<string, number>>(new Map());
  const prevIds = useRef<readonly string[]>(ids);
  const key = ids.join("\u0000");
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const now = new Map<string, number>();
    for (const id of ids) {
      const el = item(root, id);
      if (el) now.set(id, at(el, axis));
    }
    const held = typeof skip === "function" ? skip() : skip;
    if (!reducedMotion()) {
      for (const [id, d] of flipShifts(prevIds.current, prev.current, ids, now, held)) {
        item(root, id)?.animate(
          [{ transform: axis === "y" ? `translateY(${d}px)` : `translateX(${d}px)` }, { transform: "none" }],
          { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
        );
      }
    }
    prev.current = now;
    prevIds.current = ids;
    // `key` stands for `ids`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, axis, skip, rootRef]);
}

/** A list the person reorders by dragging: the pressed item follows the
 *  pointer along `axis`, the others slide out of its way as it passes their
 *  middle (`onChange` gets each new order, live), and the release keeps the
 *  order (`onCommit`). Esc puts the start order back. Items carry
 *  `data-sort-id`; `root` is their offset parent (positioned) and may scroll.
 *  The release that ends a drag never clicks what it lands on. */
export function useLiveSort({
  rootRef,
  ids,
  axis = "y",
  onChange,
  onCommit,
}: {
  rootRef: RefObject<HTMLElement | null>;
  ids: readonly string[];
  axis?: Axis;
  onChange: (next: string[]) => void;
  onCommit: (next: string[]) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const cb = useRef({ onChange, onCommit });
  cb.current = { onChange, onCommit };
  // where the dragged item's leading edge should be, in the root's content
  const want = useRef(0);
  const stop = useRef<(() => void) | null>(null);

  const place = (id: string) => {
    const el = item(rootRef.current, id);
    if (el) el.style.transform = axis === "y" ? `translateY(${want.current - at(el, axis)}px)` : `translateX(${want.current - at(el, axis)}px)`;
  };
  // a new order moved the dragged item's slot: keep it under the pointer
  useLayoutEffect(() => {
    if (dragging) place(dragging);
  });
  useFlip(rootRef, ids, axis, dragging);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = useCallback(
    (id: string, e: React.PointerEvent) => {
      if (e.button !== 0) return;
      const root = rootRef.current;
      const el = item(root, id);
      if (!root || !el) return;
      stop.current?.();
      const pointer = e.pointerId;
      const coord = (ev: { clientX: number; clientY: number }) => {
        const r = root.getBoundingClientRect();
        return axis === "y" ? ev.clientY - r.top + root.scrollTop - root.clientTop : ev.clientX - r.left + root.scrollLeft - root.clientLeft;
      };
      const p0 = coord(e);
      const start = [...idsRef.current];
      let started = false;
      let grab = 0;
      let size = 0;
      const mids: Record<string, number> = {};

      const settle = () => {
        const node = item(rootRef.current, id);
        if (!node) return;
        const from = node.style.transform;
        node.style.transform = "";
        if (from && !reducedMotion()) node.animate([{ transform: from }, { transform: "none" }], { duration: 160, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      };
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== pointer) return;
        const p = coord(ev);
        if (!started) {
          if (Math.abs(p - p0) < DRAG_SLOP) return;
          started = true;
          for (const x of start) {
            const n = item(root, x);
            if (n) mids[x] = at(n, axis) + len(n, axis) / 2;
          }
          grab = p0 - at(el, axis);
          size = len(el, axis);
          document.body.dataset.sorting = "1";
          setDragging(id);
        }
        ev.preventDefault(); // no text selection while an item moves
        want.current = p - grab;
        const next = liveOrder(start, id, want.current + size / 2, mids);
        if (!sameOrder(next, idsRef.current)) cb.current.onChange(next);
        place(id);
      };
      const finish = (keep: boolean) => {
        detach();
        if (!started) return;
        delete document.body.dataset.sorting;
        settle();
        setDragging(null);
        if (keep) cb.current.onCommit([...idsRef.current]);
        else cb.current.onChange(start);
        // the click this release makes lands on whatever is under the pointer
        const swallow = (c: MouseEvent) => {
          c.preventDefault();
          c.stopPropagation();
        };
        document.addEventListener("click", swallow, true);
        setTimeout(() => document.removeEventListener("click", swallow, true), 80);
      };
      const up = (ev: PointerEvent) => ev.pointerId === pointer && finish(true);
      const cancel = () => finish(false);
      const esc = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !started) return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      };
      const detach = () => {
        document.removeEventListener("pointermove", move, true);
        document.removeEventListener("pointerup", up, true);
        document.removeEventListener("pointercancel", cancel, true);
        document.removeEventListener("keydown", esc, true);
        stop.current = null;
      };
      document.addEventListener("pointermove", move, true);
      document.addEventListener("pointerup", up, true);
      document.addEventListener("pointercancel", cancel, true);
      document.addEventListener("keydown", esc, true);
      stop.current = detach;
    },
    // `place` reads refs only
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rootRef, axis]
  );

  return { dragging, onPointerDown };
}
