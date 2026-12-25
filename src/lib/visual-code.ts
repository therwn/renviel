// The code behind a visual in the chat (VisualCard's code button): which one
// the right side's Code panel shows. App holds it and gives it to the chat on
// the left through this context. Where there are no panels (a session window, a
// chat beside, Compare, a dialog, the visual's own window) the context is null and the
// card shows the code under the visual itself.
import { createContext } from "react";

export interface VisualCodeRef {
  session: string;
  id: string;
  /** an older version; undefined = the newest */
  version?: number;
  /** the session on screen when it was opened: a fork shows visuals of the
   *  session it was made from (App sets it) */
  shownIn?: string;
}

export interface VisualCodeHost {
  /** what the panel shows now; null = the panel isn't on screen */
  open: VisualCodeRef | null;
  show: (v: VisualCodeRef | null) => void;
}

export const VisualCodeContext = createContext<VisualCodeHost | null>(null);

export const sameVisual = (a: VisualCodeRef | null | undefined, b: VisualCodeRef | null | undefined): boolean =>
  !!a && !!b && a.session === b.session && a.id === b.id;

/** an SVG on its own, else a page's fragment */
export const codeKind = (code: string): "SVG" | "HTML" => (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(code) ? "SVG" : "HTML");
