import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// A dock panel's own words and buttons in the dock's header (Dock.tsx
// HEAD_PANELS), so the panel has one row on top instead of two. Several tabs in
// the slot need the header for themselves: the panel then draws the same row
// under them.

export interface HeadSlotEls {
  lead: HTMLElement;
  tools: HTMLElement;
}

export const PanelHeadContext = createContext<{
  /** where the header takes them; null = not drawn yet, or taken by tabs */
  slots: HeadSlotEls | null;
  /** the panel draws its own row */
  own: boolean;
  /** opens the panel in a window of its own (absent there) */
  popOut?: () => void;
}>({ slots: null, own: true });

/** The header's two places: what is shown (`@container/head`: a narrow panel
 *  leaves words out there), and the buttons. */
export function HeadSlots({ onSlots, drag }: { onSlots: (s: HeadSlotEls | null) => void; /** the empty part moves the app window (a header at its top edge) */ drag?: boolean }) {
  const [lead, setLead] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  useEffect(() => {
    onSlots(lead && tools ? { lead, tools } : null);
    return () => onSlots(null);
  }, [lead, tools, onSlots]);
  return (
    <>
      <div ref={setLead} data-tauri-drag-region={drag || undefined} className="@container/head flex h-full min-w-0 flex-1 items-center gap-2" />
      <div ref={setTools} className="flex shrink-0 items-center gap-0.5" />
    </>
  );
}

export function PanelHead({ lead, tools }: { lead: ReactNode; tools: ReactNode }) {
  const { slots, own } = useContext(PanelHeadContext);
  if (own)
    return (
      <div className="@container/bar flex h-9 shrink-0 items-center gap-0.5 pl-2 pr-2" data-panel-head>
        <div className="@container/head flex min-w-0 flex-1 items-center gap-2">{lead}</div>
        <div className="flex shrink-0 items-center gap-0.5">{tools}</div>
      </div>
    );
  if (!slots) return null;
  return (
    <>
      {createPortal(lead, slots.lead)}
      {createPortal(tools, slots.tools)}
    </>
  );
}
