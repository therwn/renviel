// A session row dragged from the sidebar onto the main area's right half opens
// that session beside the one on screen; with panes open, dropped on a pane it
// replaces that pane's session, and on the right half of the chat on the left
// it opens right beside it while another pane may open (lib/split.ts
// besideDrop). Pointer
// events followed at window level from the press, never HTML5 drag and drop
// (WebView2 breaks it while Tauri's file drop is on, AGENTS.md "Workspace
// layout"). Under 6px it stays a click; past it the row's title follows the
// pointer and the half it would land on is drawn (`hint`, relative to the main
// area). The release over that half opens it, anywhere else nothing happens;
// Esc cancels. The release is never a click on the row under it. The in-app
// browser's native pane hides meanwhile (the dock's drag flag, BrowserView
// `covered`), or it would sit over the hint.
import { useCallback, useRef, useState, type RefObject } from "react";
import { besideDrop, DRAG_SLOP, type PanePlace } from "@/lib/split";

export interface DropHint {
  left: number;
  width: number;
  /** over a pane: the row takes its place */
  replace: boolean;
}

export function useSplitDrag(
  mainRef: RefObject<HTMLElement | null>,
  onDrop: (id: string, place: PanePlace) => void,
  canAdd: () => boolean = () => true,
) {
  const [hint, setHint] = useState<DropHint | null>(null);
  const dropRef = useRef(onDrop);
  dropRef.current = onDrop;
  const canAddRef = useRef(canAdd);
  canAddRef.current = canAdd;

  const begin = useCallback(
    (id: string, title: string, e: React.PointerEvent) => {
      if (e.button !== 0 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      // the rename field takes its own presses
      if ((e.target as HTMLElement).closest?.("input, textarea")) return;
      const sx = e.clientX;
      const sy = e.clientY;
      let started = false;
      let ghost: HTMLDivElement | null = null;
      let over: PanePlace | null = null;
      let frame = 0;
      let last = { x: sx, y: sy };
      let shown: DropHint | null = null;

      const place = () => {
        frame = 0;
        if (ghost) {
          ghost.style.left = `${last.x + 12}px`;
          ghost.style.top = `${last.y + 10}px`;
        }
        const main = mainRef.current?.getBoundingClientRect();
        const panes = [...(mainRef.current?.querySelectorAll("[data-split-pane]") ?? [])].map((el) => el.getBoundingClientRect());
        const drop = main ? besideDrop(main, last.x, last.y, panes, canAddRef.current()) : null;
        over = drop?.place ?? null;
        const zone = drop?.zone;
        const next =
          zone && main
            ? { left: Math.round(zone.left - main.left), width: Math.round(zone.right - zone.left), replace: drop.place.kind === "replace" }
            : null;
        if (next?.left !== shown?.left || next?.width !== shown?.width || next?.replace !== shown?.replace) {
          shown = next;
          setHint(next);
        }
        if (ghost) ghost.dataset.over = over ? "1" : "";
      };
      const move = (ev: PointerEvent) => {
        if (!started) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_SLOP) return;
          started = true;
          document.body.dataset.dockDrag = "1";
          document.body.dataset.sessionDrag = "1";
          ghost = document.createElement("div");
          ghost.setAttribute("aria-hidden", "true");
          ghost.className =
            "split-drag-ghost pointer-events-none fixed z-[200] max-w-64 truncate rounded-lg border bg-popover px-2.5 py-1 text-body text-popover-foreground shadow-md";
          ghost.textContent = title;
          document.body.appendChild(ghost);
        }
        ev.preventDefault();
        last = { x: ev.clientX, y: ev.clientY };
        if (!frame) frame = requestAnimationFrame(place);
      };
      const end = (drop: boolean) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("keydown", esc, true);
        cancelAnimationFrame(frame);
        if (!started) return;
        delete document.body.dataset.dockDrag;
        delete document.body.dataset.sessionDrag;
        ghost?.remove();
        setHint(null);
        // the release isn't a click on the row (or anything) under it
        const swallow = (c: MouseEvent) => {
          c.preventDefault();
          c.stopPropagation();
        };
        document.addEventListener("click", swallow, true);
        setTimeout(() => document.removeEventListener("click", swallow, true), 80);
        if (drop && over) dropRef.current(id, over);
      };
      const up = (ev: PointerEvent) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (started) place();
        end(true);
      };
      const cancel = () => end(false);
      const esc = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !started) return;
        ev.preventDefault();
        ev.stopPropagation();
        end(false);
      };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("keydown", esc, true);
    },
    [mainRef],
  );
  return { begin, hint };
}
