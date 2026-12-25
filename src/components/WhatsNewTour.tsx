// What a new version brought, one thing at a time (owner, 2026-12-01): a
// moving picture, edge to
// edge, with a row of parts under it — one per item, apart from each other,
// filling with time like the update card's — then the item's title, its line,
// three short points and, for some, the setting it is about. The parts move
// on by themselves; while the pointer is on the card they stop (also when the
// card opened under a pointer that hasn't moved), and any click, key or part
// takes over. "All notes" opens the release notes (WhatsNewDialog). It fades
// and zooms in and out (styles.css tour-dlg / tour-dim: closing keeps what it
// shows until the way out ends), and a new part's picture and words fade in.
// The items live in lib/whats-new-tour.ts. After an update it opens by itself
// in the middle of the window (App, owner 2026-12-02); a version without items
// shows its notes' points, each over the picture of its topic
// (WhatsNewScenes.tsx; owner 2026-12-07), or the update card's picture of the
// version where no topic fits.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  Eye,
  FileText,
  Gauge,
  Image as ImageIcon,
  Languages,
  Layers,
  ListOrdered,
  Monitor,
  PanelTop,
  PauseCircle,
  Power,
  SlidersHorizontal,
  Sparkles,
  Palette,
  X,
  type LucideIcon,
} from "lucide-react";
import { cursorPosition, getCurrentWindow, primaryMonitor } from "@tauri-apps/api/window";
import { IS_MAC } from "@/lib/platform";
import { appZoom } from "@/lib/use-window-chrome";
import { api } from "@/api";
import { currentLang, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { reducedMotion } from "@/lib/appearance";
import { useInFront, whenInFront } from "@/lib/window-front";
import { MAX_PARTS, notesParts, scenesFor, tourFor, type NotesPart, type TourIcon, type TourItem, type TourScene } from "@/lib/whats-new-tour";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PILL } from "./AgentCard";
import { Switch } from "./SettingsParts";
import { RenvielMark } from "./RenvielMark";
import { DotHills } from "./DotHills";
import { openWhatsNew } from "./WhatsNewDialog";
import { LibraryScenePicture } from "./WhatsNewScenes";

const EVENT = "renviel:whats-new-tour";
/** how long each part shows before the next */
const DUR = 5200;

const ICONS: Record<TourIcon, LucideIcon> = {
  download: Download,
  pause: PauseCircle,
  clock: Clock,
  monitor: Monitor,
  power: Power,
  alert: AlertCircle,
  eye: Eye,
  gauge: Gauge,
  check: Check,
  list: ListOrdered,
  notes: FileText,
  languages: Languages,
  palette: Palette,
  image: ImageIcon,
  sliders: SlidersHorizontal,
  sparkles: Sparkles,
  layers: Layers,
  tabs: PanelTop,
};

/** opens What's new for `version` in the middle of the window (App mounts
 *  WhatsNewTour): its items, or its notes' points over a picture of the
 *  version (owner, 2026-12-02) */
export function openTour(version: string, auto = false, notes?: string): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { version, auto, notes } }));
}

/** how long an opening waits for the release's notes before it shows "Renviel
 *  is now X" (they come from GitHub; a slow network once held it ~20 s) */
const NOTES_WAIT_MS = 1500;
/** an opening by itself waits while the person types, so the dialog doesn't
 *  take the keys mid-sentence */
const TYPING_REST_MS = 2000;

const editing = (el: Element | null) => !!el && el.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
/** when a key was last pressed, anywhere in the window */
let lastKey = -Infinity;
/** where the pointer last was in the window, or null once it left it */
let pointer: { x: number; y: number } | null = null;
if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("keydown", () => (lastKey = performance.now()), true);
  window.addEventListener("pointermove", (e) => (pointer = { x: e.clientX, y: e.clientY }), true);
  // the pointer left the window (a pointerleave on the document isn't sent by every engine)
  window.addEventListener("mouseout", (e) => !e.relatedTarget && (pointer = null), true);
  window.addEventListener("blur", () => (pointer = null));
}
/** `fn` now, or once the keys have rested while the person types in a text
 *  field. A field that merely has focus (the composer takes it at launch)
 *  doesn't hold it: that held every opening 2 s (owner, 2026-12-07). */
function whenNotTyping(fn: () => void): () => void {
  const since = performance.now() - lastKey;
  if (!editing(document.activeElement) || since >= TYPING_REST_MS) {
    fn();
    return () => {};
  }
  let timer = setTimeout(done, TYPING_REST_MS - since);
  const key = () => {
    clearTimeout(timer);
    timer = setTimeout(done, TYPING_REST_MS);
  };
  function done() {
    window.removeEventListener("keydown", key, true);
    fn();
  }
  window.addEventListener("keydown", key, true);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("keydown", key, true);
  };
}

/** The window is in front: focused and on screen (lib/window-front.ts, which
 *  every moving picture shares now). Right after an update's relaunch it may
 *  still be behind another app's window (owner, 2026-12-08: What's new
 *  opened there and played its parts through unseen), so the opening by
 *  itself waits for it (`whenInFront`) and the parts stop while it isn't
 *  (`useInFront`). */

/** where the cursor is over this window's page, in CSS pixels, from the
 *  window itself (null outside Tauri or when it can't say). On macOS the
 *  cursor comes in the MAIN display's scale and the window's place in its
 *  own display's, so each goes to points by its own; Windows gives both in
 *  the same physical pixels. The app's zoom makes a CSS pixel bigger. */
async function cursorOnWindow(): Promise<{ x: number; y: number } | null> {
  try {
    const win = getCurrentWindow();
    const [c, at, scale, main] = await Promise.all([cursorPosition(), win.innerPosition(), win.scaleFactor(), IS_MAC ? primaryMonitor() : null]);
    const cScale = IS_MAC ? (main?.scaleFactor ?? scale) : scale;
    const zoom = appZoom() || 1;
    return { x: (c.x / cScale - at.x / scale) / zoom, y: (c.y / cScale - at.y / scale) / zoom };
  } catch {
    return null;
  }
}

/** what one part shows: an item (its words as keys) or a point of the notes */
type Part = { id: string; scene: TourScene | "version"; title: string; line: string; points: TourItem["points"]; setting?: TourItem["setting"] };

/** The parts of what is shown: a version's own items in the person's
 *  language, or its notes' points, each over the picture of its topic
 *  (`scenesFor`; the version's picture where none fits) — at most MAX_PARTS,
 *  the last one naming what All notes holds beyond them, over the version's
 *  picture (it stands for several topics); with no notes
 *  (offline, none in the feed) one part saying it was updated, over the
 *  version. */
export function partsOf(shown: { version: string; own: TourItem[] | null; notes: NotesPart[] }, t: ReturnType<typeof useT>): Part[] {
  if (shown.own) return shown.own.map((it) => ({ ...it, title: t(it.title), line: t(it.line) }));
  const notes = shown.notes;
  if (!notes.length) return [{ id: "n0", scene: "version", title: t("tour.updated", { version: shown.version }), line: t("tour.updatedLine"), points: [] }];
  const real = notes.length <= MAX_PARTS ? notes : notes.slice(0, MAX_PARTS - 1);
  const rest = notes.slice(real.length);
  const shownNotes = rest.length ? [...real, { title: t("tour.more", { n: rest.length }), line: rest.map((p) => p.title).join(" · ") }] : real;
  // the real points pick their pictures; "And N more" stands for several
  // topics at once, so it gets the version's
  const scenes: Part["scene"][] = scenesFor(real);
  return shownNotes.map((p, k) => ({ id: `n${k}`, scene: scenes[k] ?? "version", title: p.title, line: p.line, points: [] }));
}

// ---------------------------------------------------------------- the pictures

function Scene({ scene, version }: { scene: Part["scene"]; version: string }) {
  switch (scene) {
    case "version":
      // the update card's own picture, the version in the middle
      return (
        <div className="absolute inset-0" style={{ "--upd-pic": "color-mix(in srgb, var(--foreground) 5%, var(--card))", background: "var(--upd-pic)" } as CSSProperties}>
          <DotHills />
          <div className="upd-clear absolute left-1/2 top-1/2 h-16 w-48 -translate-x-1/2 -translate-y-1/2" aria-hidden />
          <div className="upd-num absolute inset-0 flex items-center justify-center pt-1 font-semibold tabular-nums">{version}</div>
        </div>
      );
    case "card":
      return (
        <div className="tour-scn absolute inset-0 grid place-items-center">
          <div className="w-[176px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
            <div className="tour-dots relative grid h-14 place-items-center">
              <span className="text-title font-semibold tracking-tight tabular-nums">0.0.38</span>
            </div>
            <div className="space-y-1 px-2 pt-2">
              <i className="block h-1.5 w-2/3 rounded-full bg-foreground/50" />
              <i className="block h-1.5 w-full rounded-full bg-foreground/15" />
            </div>
            <div className="p-2">
              <div className="relative h-4 overflow-hidden rounded-[2px] bg-foreground/15">
                <span className="tour-fill absolute inset-0 origin-left bg-foreground" />
                <svg viewBox="0 0 14 14" className="tour-tick absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 text-background">
                  <path d="M3 7.4l2.8 2.8L11 4.6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <div className="mt-1 h-3 rounded-[2px] border border-border" />
            </div>
          </div>
        </div>
      );
    case "launch":
      return (
        <div className="tour-scn absolute inset-0">
          <div className="tour-dots-lg absolute inset-0" />
          <div className="tour-wave absolute inset-0" />
          <div className="tour-mark absolute inset-0 grid place-items-center text-foreground">
            <RenvielMark size={44} />
          </div>
        </div>
      );
    case "progress":
      return (
        <div className="tour-scn absolute inset-0">
          {/* a Mac's notch island */}
          <div className="tour-island absolute left-1/2 top-0 flex h-7 -translate-x-1/2 items-center gap-2 overflow-hidden rounded-b-xl bg-black px-3 text-white">
            <RenvielMark size={12} />
            <span className="relative h-1 w-16 overflow-hidden rounded-full bg-white/20">
              <span className="tour-fill absolute inset-0 origin-left bg-white" />
            </span>
          </div>
          {/* a Windows taskbar button */}
          <div className="absolute inset-x-0 bottom-0 flex h-9 items-center justify-center gap-2 border-t border-border bg-card/70">
            <span className="size-5 rounded-sm bg-foreground/10" />
            <span className="relative grid size-7 place-items-center overflow-hidden rounded-sm bg-foreground/10">
              <RenvielMark size={14} />
              <span className="tour-fill absolute inset-x-0 bottom-0 h-[3px] origin-left bg-foreground" />
            </span>
            <span className="size-5 rounded-sm bg-foreground/10" />
          </div>
        </div>
      );
    case "tour":
      return (
        <div className="tour-scn absolute inset-0 grid place-items-center">
          <div className="w-[176px] overflow-hidden rounded-md border border-border bg-card shadow-sm">
            <div className="tour-dots h-14" />
            <div className="flex gap-1 px-2 pt-2">
              {[0, 1, 2, 3].map((k) => (
                <span key={k} className="relative h-[3px] flex-1 overflow-hidden rounded-full bg-foreground/15">
                  <span className={cn("tour-seg absolute inset-0 origin-left rounded-full bg-foreground", `tour-seg-${k}`)} />
                </span>
              ))}
            </div>
            <div className="space-y-1 p-2">
              <i className="block h-1.5 w-1/2 rounded-full bg-foreground/50" />
              <i className="block h-1.5 w-full rounded-full bg-foreground/15" />
              <i className="block h-1.5 w-4/5 rounded-full bg-foreground/15" />
            </div>
          </div>
        </div>
      );
    default:
      // a topic's picture from the library (WhatsNewScenes.tsx)
      return <LibraryScenePicture scene={scene} />;
  }
}

// ---------------------------------------------------------------- the card

export function WhatsNewTour() {
  const t = useT();
  // the version shown, with its own items or its notes' points (null: being read)
  const [shown, setShown] = useState<{ version: string; own: TourItem[] | null; notes: NotesPart[] } | null>(null);
  const version = shown?.version ?? null;
  // open apart from what is shown: closing keeps `shown` until the next
  // opening, so the dialog's own fade and zoom out play over the same card
  // (it used to go in one frame)
  const [open, setOpen] = useState(false);
  // All notes: this dimmer goes in the frame the notes dialog's comes in
  // (styles.css tour-dim-cut), so the window never changes tone between them
  const [toNotes, setToNotes] = useState(false);
  // the same array until what is shown changes (the parts below depend on it)
  const items: Part[] | null = useMemo(() => (shown ? partsOf(shown, t) : null), [shown, t]);
  const [i, setI] = useState(0);
  const [stopped, setStopped] = useState(false);
  // the pointer is on the card: the running part stops where it is
  const [paused, setPaused] = useState(false);
  // ...and while the window isn't in front: nobody sees the parts go by
  const inFront = useInFront();
  const held = paused || !inFront;
  const [autoCheck, setAutoCheck] = useState<boolean | null>(null);
  const card = useRef<HTMLDivElement | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    let live = true;
    let stopWaiting = () => {};
    const on = (e: Event) => {
      const { version: v, auto, notes: kept } = (e as CustomEvent<{ version: string; auto: boolean; notes?: string }>).detail;
      let done = false;
      // the notes to open with: those that come after the wait (a slow
      // network, a window still behind another one) are taken here until the
      // tour opens, and by `fill` once it has
      let parts: NotesPart[] = [];
      const fill = (late: NotesPart[]) => {
        if (!live || !late.length) return;
        parts = late;
        setShown((s) => (s && s.version === v && !s.own && !s.notes.length ? { ...s, notes: late } : s));
      };
      const show = (own: TourItem[] | null, notes: NotesPart[]) => {
        if (!live) return;
        if (done) return fill(notes);
        done = true;
        parts = notes;
        const reveal = () => {
          if (!live) return;
          setShown({ version: v, own, notes: parts });
          setOpen(true);
          setToNotes(false);
          setI(0);
          setStopped(reducedMotion());
          setPaused(false);
        };
        // by itself: once the window is in front (a relaunch can leave it
        // behind), and not in the middle of what the person is typing
        if (auto) {
          let typing = () => {};
          const unfront = whenInFront(() => (typing = whenNotTyping(reveal)));
          stopWaiting = () => {
            unfront();
            typing();
          };
        } else {
          reveal();
          stopWaiting = () => {};
        }
      };
      const own = tourFor(v);
      if (own) return show(own, []);
      // the notes the previous run kept while it downloaded: no wait at all
      const keptParts = kept ? notesParts(kept) : [];
      if (keptParts.length) return show(null, keptParts);
      // no items of its own: the points of its notes; slow or offline, one part
      const bare = (x: string) => x.replace(/^v/, "");
      setTimeout(() => show(null, []), NOTES_WAIT_MS);
      api.whatsNew(currentLang()).then(
        (list) => show(null, notesParts(list.find((r) => bare(r.version) === bare(v))?.notes ?? "")),
        () => show(null, [])
      );
    };
    window.addEventListener(EVENT, on);
    return () => {
      live = false;
      stopWaiting();
      window.removeEventListener(EVENT, on);
    };
  }, []);
  useEffect(() => {
    if (!version) return;
    api
      .getSettings()
      .then((s) => setAutoCheck(s.auto_update_check !== false))
      .catch(() => {});
  }, [version]);

  // the parts move on by themselves until the person takes over: the running
  // part's own fill says when (its animationend, below), so a pause on the
  // card, a window that isn't in front (`held`) or a slow frame keeps the
  // fill and the move in step
  const n = items?.length ?? 0;
  // A card that opens under a pointer that doesn't move gets no
  // pointerenter: the pointer's last place (or :hover) says it is on it.
  // Right after a relaunch the webview has seen no pointer at all, so the
  // window is asked where the cursor is (Tauri's own position read).
  useEffect(() => {
    if (!version || !open) return;
    let live = true;
    const id = requestAnimationFrame(() => {
      const el = card.current;
      if (!el) return;
      // measured mid open animation (tour-dlg-in, from 96 %): the card's own size is up to 4 % more
      const b = el.getBoundingClientRect();
      const dx = b.width * 0.03;
      const dy = b.height * 0.03;
      const r = { left: b.left - dx, right: b.right + dx, top: b.top - dy, bottom: b.bottom + dy };
      const inside = (x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      if (el.matches(":hover") || (pointer && inside(pointer.x, pointer.y))) return setPaused(true);
      if (pointer) return;
      void cursorOnWindow().then((at) => live && at && inside(at.x, at.y) && setPaused(true));
    });
    return () => {
      live = false;
      cancelAnimationFrame(id);
    };
  }, [version, open]);
  // Any move anywhere in the window says where the pointer really is: a
  // guess at opening (another app's window over this one, a pointer that
  // left meanwhile) never keeps the parts held once it moves off the card.
  useEffect(() => {
    if (!version || !open) return;
    const move = (e: PointerEvent) => {
      const el = card.current;
      if (el) setPaused(el.contains(e.target as Node));
    };
    window.addEventListener("pointermove", move, true);
    return () => window.removeEventListener("pointermove", move, true);
  }, [version, open]);

  if (!items || !version) return null;
  const item: Part = items[Math.min(i, n - 1)];
  const go = (k: number) => {
    setStopped(true);
    setI(Math.max(0, Math.min(n - 1, k)));
  };
  // `shown` stays while the dialog closes (see `open`)
  const close = () => setOpen(false);
  const last = i >= n - 1;
  /** the running part filled up: the next one (not while it closes) */
  const filled = (k: number) => {
    if (open && k === i && !stopped && !last) setI(k + 1);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent
        showCloseButton={false}
        overlayClassName={cn("tour-dim", toNotes && "tour-dim-cut")}
        className="tour-dlg w-[min(92vw,420px)] gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-none"
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            const k = Math.max(0, Math.min(n - 1, i + (e.key === "ArrowRight" ? 1 : -1)));
            go(k);
            // in the row of parts the chosen part takes the focus, as in a tab list
            if ((e.target as HTMLElement).getAttribute("role") === "tab") tabs.current[k]?.focus();
            return;
          }
          // any other key but Escape is the person reading or reaching for a
          // control: the parts stop (a switch mustn't go away under Space)
          if (e.key !== "Escape") setStopped(true);
        }}
        ref={card}
        onPointerEnter={() => setPaused(true)}
        onPointerLeave={() => setPaused(false)}
        data-whats-new-tour
        data-paused={held || undefined}
      >
        {/* 1. the picture, edge to edge; its right half goes on, its left half back */}
        <div
          className="relative h-[196px] cursor-pointer overflow-hidden bg-[color-mix(in_srgb,var(--foreground)_5%,var(--background))]"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            go(i + (e.clientX - r.left > r.width / 2 ? 1 : -1));
          }}
        >
          {/* a new part's picture fades in (keyed here, outside the scene's own
              loop, so its animations restart with it) */}
          <div key={item.id} className="tour-in absolute inset-0">
            <Scene scene={item.scene} version={version} />
          </div>
          <button
            type="button"
            aria-label={t("tour.close")}
            onClick={(e) => {
              e.stopPropagation();
              close();
            }}
            className="absolute right-0 top-0 z-[2] grid h-6 w-7 place-items-center rounded-bl-md border-b border-l border-border bg-background text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
        {/* 2. the parts, apart from each other under the picture (owner,
            2026-12-07: the 1 px seams were hard to see); each is a tall
            button round a thin bar, so it is easy to hit */}
        <div className="flex items-center gap-1.5 px-5 pt-3.5" role="tablist" aria-label={t("tour.steps")}>
          {items.map((it, k) => (
            <button
              key={it.id}
              type="button"
              role="tab"
              ref={(el) => {
                tabs.current[k] = el;
              }}
              aria-selected={k === i}
              tabIndex={k === i ? 0 : -1}
              aria-label={it.title}
              onClick={() => go(k)}
              // a 12 px row, a 24 px target (ui-chrome.md "Control heights and targets")
              className="group relative flex h-3 flex-1 items-center rounded-full p-0 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/15 transition-colors group-hover:bg-foreground/25">
                <span
                  key={`${k}-${i}-${stopped}`}
                  className={cn(
                    "absolute inset-0 origin-left rounded-full bg-foreground",
                    k < i || (k === i && (stopped || last)) ? "scale-x-100" : k > i ? "scale-x-0" : "tour-part"
                  )}
                  style={{ "--dur": `${DUR}ms`, animationPlayState: held ? "paused" : undefined } as CSSProperties}
                  onAnimationEnd={() => filled(k)}
                />
              </span>
            </button>
          ))}
          {n > 1 && (
            <span className="ml-1.5 shrink-0 text-caption tabular-nums text-muted-foreground" aria-hidden>
              {Math.min(i, n - 1) + 1}/{n}
            </span>
          )}
        </div>
        {/* 3. the words */}
        <div className="px-5 pt-2.5">
          {/* a new part's words come in with it; the heights below stay fixed */}
          <div key={item.id} className="tour-in-up">
            {/* a point of the notes may have a long title: two lines at most, the
                same height for every part so the card never jumps */}
            <DialogTitle className={cn("text-title font-semibold tracking-tight", item.points.length === 0 && "line-clamp-2 h-12 leading-6")}>{item.title}</DialogTitle>
            {item.points.length > 0 ? (
              <>
                <DialogDescription className="mt-1 min-h-[40px] text-body leading-5 text-muted-foreground">{item.line}</DialogDescription>
                <ul className="mt-3 space-y-2">
                  {item.points.map((pt) => {
                    const Icon = ICONS[pt.icon];
                    return (
                      <li key={pt.text} className="flex items-center gap-2.5 text-label">
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span>{t(pt.text)}</span>
                      </li>
                    );
                  })}
                </ul>
                {/* the setting the item is about; the same height without one, so the card never jumps */}
                <div className="mt-3 h-11">
                  {item.setting && autoCheck !== null && (
                    <div className="flex h-11 items-center justify-between gap-3 rounded-md bg-secondary px-3">
                      <span className="text-label font-medium">{t(item.setting.label)}</span>
                      <Switch
                        label={t(item.setting.label)}
                        checked={autoCheck}
                        onChange={(v) => {
                          setAutoCheck(v);
                          void api
                            .getSettings()
                            .then((s) => api.updateSettings({ ...s, auto_update_check: v }))
                            .catch(() => setAutoCheck(!v));
                        }}
                      />
                    </div>
                  )}
                </div>
              </>
            ) : (
              // a point of the notes: its words only, four lines at most, the same
              // height for every part so the card never jumps
              <DialogDescription className="mt-1 line-clamp-4 h-20 text-body leading-5 text-muted-foreground">{item.line}</DialogDescription>
            )}
          </div>
        </div>
        {/* 4. the actions */}
        <div className="flex items-center justify-end gap-2 px-4 py-3.5">
          <button
            type="button"
            className={PILL.quiet}
            onClick={() => {
              // one frame: this dimmer goes as the notes' comes in, full
              setToNotes(true);
              close();
              openWhatsNew({ dimAtOnce: true });
            }}
          >
            {t("tour.allNotes")}
          </button>
          <button type="button" className={PILL.primary} onClick={() => (last ? close() : go(i + 1))} autoFocus>
            {last ? t("tour.done") : t("tour.next")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
