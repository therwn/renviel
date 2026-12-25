// Where the chat's and the editor's header goes in the main window since
// 2026-11-30 (owner: the row over the chat moves up into the window's top
// bar): App's strip holds a tools slot (Agent / Editor, the transcript and
// layout buttons) and the front tab's menu slot (the session menu, the rename
// field). A view inside a slot-less frame (a session window, the pane beside)
// keeps its own TopBar.
import { createContext } from "react";

export interface StripSlotEls {
  tools: HTMLElement | null;
  tabMenu: HTMLElement | null;
}

export const StripSlots = createContext<StripSlotEls | null>(null);
