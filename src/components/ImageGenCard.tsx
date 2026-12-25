// While an agent's picture is being made (the `renviel` tool image_generate,
// image_gen.rs): a canvas of the picture's shape with a soft glow drifting
// inside it, a shimmering label, the prompt and the resolution. The finished
// pictures show on the tool row like any tool image.
import { useT } from "../i18n";

/** the tool's input: its prompt and shape (`square` | `landscape` | `portrait`) */
export function imageGenInput(detail: string): { prompt: string; size: string } {
  try {
    const v = JSON.parse(detail) as { prompt?: unknown; size?: unknown };
    return {
      prompt: typeof v.prompt === "string" ? v.prompt : "",
      size: v.size === "landscape" || v.size === "portrait" ? v.size : "square",
    };
  } catch {
    return { prompt: detail, size: "square" };
  }
}

const SHAPE: Record<string, { ratio: string; res: string }> = {
  square: { ratio: "1 / 1", res: "1024 × 1024" },
  landscape: { ratio: "3 / 2", res: "1536 × 1024" },
  portrait: { ratio: "2 / 3", res: "1024 × 1536" },
};

export function ImageGenCard({ detail }: { detail: string }) {
  const t = useT();
  const { prompt, size } = imageGenInput(detail);
  const shape = SHAPE[size] ?? SHAPE.square;
  return (
    <div className="my-1 w-64 max-w-full" role="status" aria-label={t("chat.imageGen.making")}>
      <div className="relative overflow-hidden rounded-xl border border-border bg-muted" style={{ aspectRatio: shape.ratio }}>
        <span aria-hidden className="imggen-glow absolute left-1/4 top-1/4 size-2/3 bg-[radial-gradient(circle,rgb(139_92_246/0.55),transparent_70%)]" />
        <span aria-hidden className="imggen-glow imggen-glow-b absolute bottom-0 right-0 size-1/2 bg-[radial-gradient(circle,rgb(56_189_248/0.45),transparent_70%)]" />
        <span className="absolute right-2 top-2 rounded-md bg-background/70 px-1.5 py-0.5 text-caption tabular-nums text-muted-foreground backdrop-blur">
          {shape.res}
        </span>
        <span className="absolute inset-0 grid place-items-center">
          <span className="working-shimmer text-body font-medium">{t("chat.imageGen.making")}</span>
        </span>
      </div>
      {prompt && <p className="mt-1.5 line-clamp-2 text-label leading-snug text-muted-foreground">{prompt}</p>}
    </div>
  );
}
