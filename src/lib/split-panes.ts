// The side-by-side panes' state (App's `panes`, components/SplitPane.tsx):
// which sessions sit beside the one on screen, from the left, and which were
// last there (⌘D brings them back). A small store App reads with
// useSyncExternalStore, so what the doors do (open, close one, put one on the
// left, hand one to its own window, ⌘D) runs the same in App and in the tests
// (split-panes.test.ts). App supplies the rest through `PaneHost`.
import { besideOpen, besideRestore, besideToggle, SPLIT_MAX_BESIDE } from "./split";

export interface PaneHost {
  /** the session on the left (null: none on screen) */
  activeId(): string | null;
  /** the main area's width (0 = not measured yet) */
  width(): number;
  /** with no session on screen, "open beside" simply opens it */
  pick(id: string): void;
  /** `count` panes are about to show: pages shut, the agent view, the
   *  panels' minimum for them, the picker shut */
  show(count: number): void;
  /** a toast instead (split.full takes `n`) */
  say(key: "split.full" | "split.narrow", n?: number): void;
  /** session_window.rs: opens (or shows) the session's own window */
  openWindow(id: string): Promise<void>;
  /** the session's own window is open already */
  hasWindow(id: string): boolean;
  /** the pane's composer draft goes with it (lib/drafts.ts
   *  carryDraftToWindow): what was carried, null for nothing */
  carryDraft(id: string): string | null;
  /** the window opened: the main window lets go of the carried draft
   *  (lib/drafts.ts dropCarriedDraft) */
  dropDraft(id: string, carried: string): void;
  /** the window didn't open: its own older draft comes back
   *  (lib/drafts.ts undoCarriedDraft) */
  undoDraft(id: string, carried: string): void;
  /** the window didn't open: the pane stays */
  failed(e: unknown): void;
}

export class SplitPanes {
  private panes: string[] = [];
  private last: string[] = [];
  private readonly listeners = new Set<() => void>();
  constructor(private readonly host: () => PaneHost) {}

  /** useSyncExternalStore's snapshot: the same array until it changes */
  get = (): string[] => this.panes;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  /** the sessions ⌘D would bring back */
  lastBeside = (): readonly string[] => this.last;

  private set(next: string[]) {
    if (next.length === this.panes.length && next.every((x, i) => x === this.panes[i])) return;
    this.panes = next;
    // ⌘D brings back the last panes that were open (closing them all keeps it)
    if (next.length) this.last = next;
    for (const fn of [...this.listeners]) fn();
  }
  private without(id: string) {
    this.set(this.panes.filter((x) => x !== id));
  }

  /** the sidebar's "Open beside" and Alt-click, the header's picker, ⌘K, a
   *  drop (`place`): lib/split.ts besideOpen decides */
  open = (id: string, place?: Parameters<typeof besideOpen>[4]) => {
    const h = this.host();
    const activeId = h.activeId();
    if (!activeId) return void h.pick(id);
    if (activeId === id) return;
    const r = besideOpen(this.panes, id, activeId, h.width(), place);
    if ("say" in r) return void h.say(r.say, SPLIT_MAX_BESIDE);
    h.show(r.panes.length);
    this.set(r.panes);
  };

  /** ⌘D: close them all, else the last ones back (else the most recent other
   *  session, `recent`). Never one with a window of its own: it was moved
   *  there (a pane's pop-out, or the sidebar row's "Open in a window" after
   *  its pane closed, which leaves it in `last`). */
  toggle = (exists: (id: string) => boolean, recent: string[]) => {
    const h = this.host();
    const r = besideToggle({
      split: this.panes,
      activeId: h.activeId(),
      lastBeside: this.last,
      exists: (id) => !h.hasWindow(id) && exists(id),
      recent: recent.filter((id) => !h.hasWindow(id)),
    });
    if (r.kind === "close") return this.closeAll();
    if (r.kind !== "open" || !r.ids.length) return;
    const b = besideRestore(r.ids, h.width());
    if ("say" in b) return void h.say(b.say);
    h.show(b.panes.length);
    this.set(b.panes);
  };

  closeAll = () => this.set([]);
  /** one pane's close button: the others stay */
  close = (id: string) => this.without(id);

  /** a pane's "Show on the left": its pane closes, its session goes left */
  here = (id: string) => {
    this.without(id);
    this.host().pick(id);
  };

  /** "Open in a window" from any door (the chat on the left, the sidebar
   *  row's menu, a pane): the session window takes the main window's draft
   *  (moved, not copied: the main window drops it once the window is open).
   *  A window open already keeps its own message (its composer holds it), so
   *  nothing is carried and the main window's draft stays here. A window that
   *  fails to open leaves both drafts as they were. True once it's open. */
  openWindow = async (id: string): Promise<boolean> => {
    const h = this.host();
    const carried = h.hasWindow(id) ? null : h.carryDraft(id);
    try {
      await h.openWindow(id);
    } catch (e) {
      if (carried) h.undoDraft(id, carried);
      h.failed(e);
      return false;
    }
    // before a pane unmounts: its chat must not save the draft back
    if (carried) h.dropDraft(id, carried);
    return true;
  };

  /** a pane's "Open in its own window": `openWindow`, then the pane closes;
   *  ⌘D won't bring it back beside while it has a window. A window that
   *  fails to open leaves the pane. */
  popOut = async (id: string): Promise<void> => {
    if (!(await this.openWindow(id))) return;
    this.without(id);
    this.last = this.last.filter((x) => x !== id);
  };

  /** a deleted session leaves the panes and ⌘D's memory */
  forget = (id: string) => {
    this.without(id);
    this.last = this.last.filter((x) => x !== id);
  };

  /** the session now on the left can't also be beside it */
  leftIs = (activeId: string | null) => {
    if (activeId && this.panes.includes(activeId)) this.without(activeId);
  };

  /** every session cleared */
  reset = () => {
    this.set([]);
    this.last = [];
  };
}
