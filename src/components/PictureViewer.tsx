import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { Check, ChevronLeft, ChevronRight, Copy, Download, FolderOpen, ImageOff, Minus, PencilLine, Plus, X } from "lucide-react";
import type { ToolImage } from "../api";
import { api, pickSavePath } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { toastError } from "@/lib/error-text";
import { addToDraft } from "@/lib/drafts";
import { isAgentImage } from "@/lib/agent-images";
import { Z_PICTURE } from "@/lib/layers";
import { percent } from "@/lib/locale-number";
import { FIT, fitZoom, keepInside, maxZoom, saveName, toggled, wheelFactor, ZOOM_STEP, zoomTo, type Size, type View } from "@/lib/picture-view";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** The asset-protocol URL of one of Renviel's copies (null: not one, or no
 *  Tauri runtime). */
export function srcOf(path: string): string | null {
  if (!isAgentImage(path)) return null;
  try {
    return convertFileSrc(path);
  } catch {
    return null;
  }
}

type Open = (images: ToolImage[], at: number) => void;
const OpenPictures = createContext<Open>(() => {});
/** Opens pictures in the chat's viewer. */
export const useOpenPictures = () => useContext(OpenPictures);

/** The chat's one picture viewer. Here and not in the row that was clicked:
 *  a running turn's row goes away when the turn ends, and took the open
 *  picture with it. */
export function PictureViewerHost({ sessionId, focusMessage, children }: { sessionId: string; focusMessage: () => void; children: ReactNode }) {
  const t = useT();
  const [shown, setShown] = useState<{ sid: string; images: ToolImage[]; at: number } | null>(null);
  const [open, setOpen] = useState(false);
  const from = useRef<Element | null>(null);
  const show = useCallback<Open>(
    (images, at) => {
      from.current = document.activeElement;
      setShown({ sid: sessionId, images, at });
      setOpen(true);
    },
    [sessionId]
  );
  // the chat stays mounted across sessions: without this the picture was back
  // over it, unasked, when its session was opened again
  useEffect(() => setOpen(false), [sessionId]);
  // into the message box: the person writes what to change and sends it
  const ask = (path: string) => {
    setOpen(false);
    // once the dialog let go of the focus, or it would take it back
    setTimeout(() => {
      addToDraft(sessionId, "", [path]);
      focusMessage();
    }, 0);
  };
  // (the draw before that effect ran)
  const here = open && shown?.sid === sessionId;
  const img = shown?.images[shown.at];
  return (
    <OpenPictures.Provider value={show}>
      {children}
      <Dialog open={here} onOpenChange={(o) => !o && setOpen(false)}>
        {/* the whole window: no zoom-in (the edges would show the app) */}
        <DialogContent
          showCloseButton={false}
          overlayClassName={Z_PICTURE}
          onOpenAutoFocus={(e) => {
            // the picture, not the first button with its ring
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus();
          }}
          onCloseAutoFocus={(e) => {
            // back to the thumbnail (a dialog with no trigger drops the
            // focus), unless it went on to the message box
            const a = document.activeElement;
            if (a && a !== document.body && !a.closest('[data-state="closed"]')) return;
            if (!(from.current instanceof HTMLElement) || !from.current.isConnected) return;
            e.preventDefault();
            from.current.focus({ preventScroll: true });
          }}
          className={cn(Z_PICTURE, "flex h-full max-h-none w-full max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 p-0 shadow-none outline-none data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:max-w-none")}
        >
          <DialogTitle className="sr-only">{img?.alt || t("pics.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("chat.images.dialog")}</DialogDescription>
          {shown && <Viewer images={shown.images} at={shown.at} onAt={(at) => setShown({ ...shown, at })} onAsk={ask} />}
        </DialogContent>
      </Dialog>
    </OpenPictures.Provider>
  );
}

const TOOL =
  "grid h-8 min-w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-4";
const ARROW =
  "absolute top-1/2 z-10 -mt-[18px] grid size-9 place-items-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-4";

type Done = "copy" | "save";
/** how far one press of an arrow key moves a zoomed picture */
const PAN = 80;

function Viewer({ images, at, onAt, onAsk }: { images: ToolImage[]; at: number; onAt: (i: number) => void; onAsk: (path: string) => void }) {
  const t = useT();
  const img = images[at];
  const src = srcOf(img.path);
  const many = images.length > 1;
  const stageRef = useRef<HTMLDivElement>(null);
  const thumbsRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Size>({ w: 0, h: 0 });
  // each picture's own size, so one seen before is there at once
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const [views, setViews] = useState<{ path: string; view: View }>({ path: img.path, view: FIT });
  // gone from the disk since (the thumbnail says so too)
  const [lost, setLost] = useState<Record<string, true>>({});
  const [done, setDone] = useState<Done | null>(null);
  const [dragging, setDragging] = useState(false);
  const broken = !src || !!lost[img.path];
  const pic = broken ? null : sizes[img.path] ?? null;

  const room = useMemo(() => ({ w: Math.max(1, stage.w - (many ? 128 : 32)), h: Math.max(1, stage.h - 12) }), [stage, many]);
  const fit = pic ? fitZoom(pic, room) : 1;
  const max = pic ? maxZoom(pic, room) : 4;
  // another picture starts at its fit; a smaller window pulls a moved one in
  const view = views.path === img.path && pic ? keepInside(views.view, pic, stage, fit) : FIT;
  const zoom = view.z ?? fit;
  const zoomedIn = view.z !== null;

  // the listeners below are added once and read what is on screen now
  const now = useRef({ view, fit, max, pic, stage, path: img.path });
  now.current = { view, fit, max, pic, stage, path: img.path };
  const zoomBy = useCallback((to: (zoom: number) => number, clientX?: number, clientY?: number) => {
    setViews((prev) => {
      const n = now.current;
      if (!n.pic) return prev;
      // the state's own view, not the drawn one: two wheel events in a frame
      const v = prev.path === n.path ? keepInside(prev.view, n.pic, n.stage, n.fit) : FIT;
      const r = stageRef.current?.getBoundingClientRect();
      const p = r && clientX !== undefined && clientY !== undefined ? { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 } : undefined;
      return { path: n.path, view: keepInside(zoomTo(v, to(v.z ?? n.fit), n.fit, n.max, p), n.pic, n.stage, n.fit) };
    });
  }, []);
  const toggle = (x?: number, y?: number) => {
    const z = toggled(view, fit);
    zoomBy(() => z, x, y);
  };

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const read = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    // not React's onWheel: that one is passive and the page would move too
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      // lines (some mice on Windows) or pixels
      const dy = e.deltaY * (e.deltaMode === 1 ? 30 : 1);
      zoomBy((z) => z * wheelFactor(dy, e.ctrlKey), e.clientX, e.clientY);
    };
    // a trackpad pinch in WKWebView (WebView2 sends it as ctrl + wheel)
    let from = 1;
    const pinchStart = (e: Event) => {
      e.preventDefault();
      from = now.current.view.z ?? now.current.fit;
    };
    const pinch = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      zoomBy(() => from * g.scale, g.clientX, g.clientY);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", pinchStart);
    el.addEventListener("gesturechange", pinch);
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", pinchStart);
      el.removeEventListener("gesturechange", pinch);
    };
  }, [zoomBy]);

  // the current picture's thumbnail stays in sight
  useEffect(() => {
    const row = thumbsRef.current;
    const el = row?.querySelector<HTMLElement>("[aria-current=true]");
    if (row && el) row.scrollLeft = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2;
  }, [at]);

  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(null), 1400);
    return () => clearTimeout(id);
  }, [done]);

  const go = (i: number) => {
    setDone(null);
    setViews({ path: "", view: FIT });
    onAt((i + images.length) % images.length);
  };

  // window-wide while it is open: the focus may be on a button that was just
  // disabled (− at the fit), where a key reaches nobody
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if ([e.metaKey, e.ctrlKey, e.altKey, e.defaultPrevented].some(Boolean)) return;
    // a question or a sign-in over the picture has its own keys
    const layer = (e.target as Element | null)?.closest?.("[role=dialog],[role=alertdialog]");
    if (layer && !layer.contains(stageRef.current)) return;
    const pan = { ArrowRight: [-1, 0], ArrowLeft: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] }[e.key];
    // zoomed in, the arrows look around the picture; at the fit they change it
    if (pan && zoomedIn && pic) setViews({ path: img.path, view: keepInside({ ...view, x: view.x + pan[0] * PAN, y: view.y + pan[1] * PAN }, pic, stage, fit) });
    else if (e.key === "ArrowRight" && many) go(at + 1);
    else if (e.key === "ArrowLeft" && many) go(at - 1);
    else if (e.key === "+" || e.key === "=") zoomBy((z) => z * ZOOM_STEP);
    else if (e.key === "-") zoomBy((z) => z / ZOOM_STEP);
    else if (e.key === "0") zoomBy(() => 0);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const copy = async () => {
    try {
      if (!src) return;
      await invoke("agent_image_copy", { pngBase64: await pngOf(src) });
      setDone("copy");
    } catch (e) {
      toastError(e);
    }
  };
  const save = async () => {
    try {
      const name = saveName(img.alt, img.path);
      const ext = name.split(".").pop()!;
      const to = await pickSavePath(name, [{ name: ext.toUpperCase(), extensions: ext === "jpg" ? ["jpg", "jpeg"] : [ext] }]);
      if (!to) return;
      await invoke("agent_image_save", { path: img.path, to });
      setDone("save");
    } catch (e) {
      toastError(e);
    }
  };
  // a double click on a thumbnail in the chat: its first click opened this
  // under the pointer, and only the second one landed here
  const clicked = useRef(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const move = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const { x, y } = drag.current;
    setViews((v) => ({ path: img.path, view: { ...v.view, x: e.clientX - x, y: e.clientY - y } }));
  };
  const drop = () => {
    drag.current = null;
    setDragging(false);
  };

  const pct = percent(Math.round(zoom * 100));
  // which picture and how large, for a screen reader: the focus stays on the button
  const said = [many ? t("pics.nth", { n: at + 1, of: images.length }) : "", img.alt ?? "", broken ? t("pics.gone") : pct].filter(Boolean).join(", ");
  return (
    <>
      {/* the strip the macOS lights sit on: the window moves by it */}
      <div data-tauri-drag-region className="flex h-(--topbar-h) shrink-0 items-center justify-end pr-2.5">
        <DialogClose className={TOOL} title={t("dialog.close")} aria-label={t("dialog.close")}>
          <X />
        </DialogClose>
      </div>
      <div
        ref={stageRef}
        data-testid="picture-stage"
        onClick={(e) => {
          if (e.detail === 1) clicked.current = !(e.target as Element).closest("button");
        }}
        onDoubleClick={(e) => clicked.current && !(e.target as Element).closest("button") && toggle(e.clientX, e.clientY)}
        onPointerDown={(e) => {
          if (e.button !== 0 || !zoomedIn || (e.target as Element).closest("button")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
          setDragging(true);
        }}
        onPointerMove={move}
        onPointerUp={drop}
        onPointerCancel={drop}
        className={cn("picture-stage relative min-h-0 flex-1 touch-none select-none overflow-hidden", zoomedIn && (dragging ? "cursor-grabbing" : "cursor-grab"))}
      >
        {broken && (
          <div className="absolute inset-0 grid place-items-center text-muted-foreground">
            <span className="flex flex-col items-center gap-2 text-label">
              <ImageOff className="size-5" aria-hidden />
              {t("pics.gone")}
            </span>
          </div>
        )}
        {src && !broken && (
          <img
            key={img.path}
            src={src}
            alt={img.alt ?? ""}
            draggable={false}
            onLoad={(e) => {
              const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
              setSizes((s) => ({ ...s, [img.path]: { w, h } }));
            }}
            onError={() => setLost((l) => ({ ...l, [img.path]: true }))}
            style={
              pic
                ? {
                    // whole pixels: a half one draws the picture blurred
                    width: Math.round(pic.w * zoom),
                    height: Math.round(pic.h * zoom),
                    left: Math.round((stage.w - pic.w * zoom) / 2 + view.x),
                    top: Math.round((stage.h - pic.h * zoom) / 2 + view.y),
                  }
                : { opacity: 0 }
            }
            className={cn("absolute max-w-none bg-background", !zoomedIn && "rounded-md")}
          />
        )}
        {many && (
          <>
            <button type="button" className={cn(ARROW, "left-3.5")} title={t("pics.prev")} aria-label={t("pics.prev")} onClick={() => go(at - 1)}>
              <ChevronLeft />
            </button>
            <button type="button" className={cn(ARROW, "right-3.5")} title={t("pics.next")} aria-label={t("pics.next")} onClick={() => go(at + 1)}>
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-2.5 px-3.5 pb-3.5 pt-2.5">
        {many && (
          <div ref={thumbsRef} className="relative flex max-w-full gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none]">
            {images.map((p, i) => (
              <button
                key={p.path}
                type="button"
                aria-current={i === at}
                title={p.alt || t("pics.nth", { n: i + 1, of: images.length })}
                aria-label={[t("pics.nth", { n: i + 1, of: images.length }), p.alt].filter(Boolean).join(", ")}
                onClick={() => go(i)}
                className={cn(
                  "h-10 w-14 shrink-0 overflow-hidden rounded-lg border transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  i === at ? "border-foreground" : "border-border opacity-50 hover:opacity-100"
                )}
              >
                <img src={srcOf(p.path) ?? undefined} alt="" draggable={false} className="size-full object-cover" />
              </button>
            ))}
          </div>
        )}
        <div role="toolbar" aria-label={t("pics.tools")} className="flex items-center gap-0.5 rounded-full border border-border bg-card p-1">
          <button type="button" className={TOOL} title={t("pics.out")} aria-label={t("pics.out")} disabled={!zoomedIn} onClick={() => zoomBy((z) => z / ZOOM_STEP)}>
            <Minus />
          </button>
          <button type="button" className={cn(TOOL, "min-w-12 px-1 text-label tabular-nums")} title={t("pics.fit")} aria-label={`${t("pics.fit")}, ${pct}`} disabled={broken} onClick={() => toggle()}>
            {broken ? "–" : pct}
          </button>
          <button type="button" className={TOOL} title={t("pics.in")} aria-label={t("pics.in")} disabled={broken || zoom >= max} onClick={() => zoomBy((z) => z * ZOOM_STEP)}>
            <Plus />
          </button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <button type="button" className={TOOL} title={t("visual.copyImage")} aria-label={t("visual.copyImage")} disabled={broken} onClick={() => void copy()}>
            {done === "copy" ? <Check /> : <Copy />}
          </button>
          <button type="button" className={TOOL} title={t("pics.save")} aria-label={t("pics.save")} disabled={broken} onClick={() => void save()}>
            {done === "save" ? <Check /> : <Download />}
          </button>
          <button type="button" className={TOOL} title={t("pics.folder")} aria-label={t("pics.folder")} disabled={broken} onClick={() => void api.revealPath(img.path).catch((e) => toastError(e))}>
            <FolderOpen />
          </button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <button type="button" className={TOOL} title={t("pics.ask")} aria-label={t("pics.ask")} disabled={broken} onClick={() => onAsk(img.path)}>
            <PencilLine />
          </button>
        </div>
        <span role="status" className="sr-only">
          {done === "copy" ? t("visual.copied") : done === "save" ? t("pics.saved") : said}
        </span>
      </div>
    </>
  );
}

/** The picture as PNG bytes (base64), whatever kind the file is: what every
 *  program pastes. Drawn from a request of its own with CORS (the asset
 *  protocol names the app's origin), or the canvas couldn't be read. */
async function pngOf(src: string): Promise<string> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext("2d");
  if (!g) throw new Error("no canvas");
  g.drawImage(img, 0, 0);
  const url = c.toDataURL("image/png");
  if (!url.startsWith("data:image/png")) throw new Error("no canvas");
  return url.slice(url.indexOf(",") + 1);
}
