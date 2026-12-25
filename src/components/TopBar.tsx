import * as React from "react";
import { cn } from "@/lib/utils";
import { useSidebar } from "@/components/ui/sidebar";

/**
 * The row along the window's top edge. Every view's header goes through it
 * (chat, editor, MCP directory): one height (`--topbar-h`, centred on the
 * traffic lights, see App.tsx), one bottom border, a window drag region,
 * and with the sidebar collapsed room for the lights and App's
 * FloatingChrome. A dock slot at the top matches it (Dock.tsx). Never give
 * a top row its own height: the rows sit side by side, and a few px off
 * shows as a step in the border line.
 */
/** Set by a header that never reaches the window's left edge (the side-by-side
 *  pane): no room for the lights there. */
export const NoChromeClear = React.createContext(false);

/** Inside the main window's cards (App.tsx): the row is
 *  a card's own top row, under the window's strip. It clears no lights and is
 *  no drag region (the strip is; and a Radix menu in a drag region never
 *  opens on macOS, AGENTS.md). Its height is the card's `--topbar-h`. */
export const InCard = React.createContext(false);

export function TopBar({ className, style, ...props }: React.ComponentProps<"header">) {
  const { state } = useSidebar();
  const inCard = React.useContext(InCard);
  const noClear = React.useContext(NoChromeClear) || inCard;
  return (
    <header
      data-tauri-drag-region={inCard ? undefined : true}
      data-topbar
      className={cn("h-(--topbar-h) shrink-0 border-b border-border", className)}
      style={state === "collapsed" && !noClear ? { paddingLeft: "var(--chrome-clear)", ...style } : style}
      {...props}
    />
  );
}
