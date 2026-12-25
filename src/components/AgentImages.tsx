import { memo, useMemo, useState } from "react";
import { ImageOff } from "lucide-react";
import type { ChatMsg } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { isAgentImage, turnImages, type ShownImage } from "@/lib/agent-images";
import { srcOf, useOpenPictures } from "./PictureViewer";

/** Thumbnails of the pictures a tool call gave back (a screenshot, an image
 *  it read or made), each in a fixed box so the row doesn't jump while it
 *  loads; a click opens it in the
 *  chat's viewer (PictureViewer.tsx). One made for the person is larger, in its
 *  own shape. */
export function ImageStrip({ images, className }: { images: ShownImage[]; className?: string }) {
  const t = useT();
  const open = useOpenPictures();
  const shown = images.filter((i) => isAgentImage(i.path));
  if (!shown.length) return null;
  return (
    <div className={cn("flex flex-wrap items-start gap-1.5", className)} aria-label={t("chat.images.aria", { n: shown.length })}>
      {shown.map((img, i) => (
        <Thumb key={img.path} img={img} onOpen={() => open(shown, i)} />
      ))}
    </div>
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
      title={label}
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

/** The pictures a finished turn's tool calls gave back, under its answer
 *  (the steps themselves are folded into one line). */
export const TurnImages = memo(function TurnImages({ msgs, idx }: { msgs: ChatMsg[]; idx: number }) {
  const images = useMemo(() => turnImages(msgs, idx), [msgs, idx]);
  if (!images.length) return null;
  return <ImageStrip images={images} className="ml-10 my-1.5 max-w-[calc(92%_-_2.5rem)] self-start" />;
});
