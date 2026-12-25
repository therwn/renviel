import { memo, useEffect, useMemo, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { ImageOff } from "lucide-react";
import type { ChatMsg, ToolImage } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { fitSize, isAgentImage, turnImages, type ShownImage } from "@/lib/agent-images";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

/** The asset-protocol URL of one of Renviel's copies (null: not one, or no
 *  Tauri runtime). */
function srcOf(path: string): string | null {
  if (!isAgentImage(path)) return null;
  try {
    return convertFileSrc(path);
  } catch {
    return null;
  }
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Thumbnails of the pictures a tool call gave back (a screenshot, an image
 *  it read or made), each in a fixed box so the row doesn't jump while it
 *  loads; a click opens it large. One made for the person is larger, in its
 *  own shape. */
export function ImageStrip({ images, className }: { images: ShownImage[]; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState<ToolImage | null>(null);
  const shown = images.filter((i) => isAgentImage(i.path));
  if (!shown.length) return null;
  return (
    <>
      <div className={cn("flex flex-wrap items-start gap-1.5", className)} aria-label={t("chat.images.aria", { n: shown.length })}>
        {shown.map((img) => (
          <Thumb key={img.path} img={img} onOpen={() => setOpen(img)} />
        ))}
      </div>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {/* sized by the picture itself (Large): a flex box, not the dialog's
            grid, whose h-fit WebKit kept at the height before the image
            loaded (a thin strip across the window) */}
        <DialogContent className="flex w-fit max-w-[min(94vw,1400px)] flex-col items-center p-3 sm:max-w-[min(94vw,1400px)]">
          <DialogTitle className="sr-only">{open?.alt || (open ? fileName(open.path) : "")}</DialogTitle>
          <DialogDescription className="sr-only">{t("chat.images.dialog")}</DialogDescription>
          {open && <Large img={open} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Thumb({ img, onOpen }: { img: ShownImage; onOpen: () => void }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const src = srcOf(img.path);
  const label = img.alt || t("chat.images.open");
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      disabled={!src || broken}
      title={img.alt || fileName(img.path)}
      aria-label={label}
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border border-border bg-secondary/40 hover:border-foreground/30 disabled:cursor-default",
        img.made ? "min-h-24 min-w-32 max-w-full rounded-xl" : "h-24 w-32 rounded-lg"
      )}
    >
      {src && !broken ? (
        <img src={src} alt={img.alt ?? ""} loading="lazy" onError={() => setBroken(true)} className={img.made ? "block h-auto max-h-64 w-auto max-w-64" : "size-full object-contain"} />
      ) : (
        <ImageOff className="size-4 text-muted-foreground" aria-hidden />
      )}
    </button>
  );
}

/** the room the opened picture has: the window less the dialog's own clear
 *  space, its padding and a caption line */
function roomFor(caption: boolean): { w: number; h: number } {
  const clear = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dialog-clear")) || 16;
  return {
    w: Math.min(window.innerWidth * 0.94, 1400) - 26,
    h: window.innerHeight - 2 * clear - 26 - (caption ? 28 : 0),
  };
}

function Large({ img }: { img: ToolImage }) {
  const src = srcOf(img.path);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [, setTick] = useState(0);
  // the window can change size while it is open (full screen, a drag)
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  if (!src) return null;
  const size = natural ? fitSize(natural.w, natural.h, roomFor(!!img.alt)) : null;
  return (
    <figure className="m-0 flex flex-col items-center gap-2">
      <img
        src={src}
        alt={img.alt ?? ""}
        onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        style={size ? { width: size.w, height: size.h } : { width: 1, height: 1, opacity: 0 }}
        className="block rounded-md object-contain"
      />
      {img.alt && <figcaption className="max-w-prose text-center text-label text-muted-foreground">{img.alt}</figcaption>}
    </figure>
  );
}

/** The pictures a finished turn's tool calls gave back, under its answer
 *  (the steps themselves are folded into one line). */
export const TurnImages = memo(function TurnImages({ msgs, idx }: { msgs: ChatMsg[]; idx: number }) {
  const images = useMemo(() => turnImages(msgs, idx), [msgs, idx]);
  if (!images.length) return null;
  return <ImageStrip images={images} className="ml-10 max-w-[calc(92%_-_2.5rem)] self-start" />;
});
