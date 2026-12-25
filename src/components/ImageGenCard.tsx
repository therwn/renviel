// While an agent's picture is being made (the `renviel` tool image_generate,
// image_gen.rs): an empty canvas of the picture's shape with a quiet sweep, the
// account that makes it and Stop. Before that (the question is still open) the
// row only says what is being asked. The finished pictures show on the tool row
// like any tool image.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, onImageGen, type ImageGenNow } from "../api";
import { useT } from "../i18n";
import { accountName } from "../lib/account-name";
import { ProviderLogo } from "./ProviderLogo";

/** the session the rows belong to */
export const PictureSession = createContext<string | null>(null);

/** the tool's shape, from the call's text (some CLIs put the tool's name
 *  before the arguments) */
export function imageGenSize(detail: string): "square" | "landscape" | "portrait" {
  return (/"size"\s*:\s*"(landscape|portrait)"/.exec(detail)?.[1] as "landscape" | "portrait" | undefined) ?? "square";
}

const SHAPE = { square: "1 / 1", landscape: "3 / 2", portrait: "2 / 3" } as const;

/** who makes the session's picture now; the last maker stays while the
 *  finished one travels back to the agent */
function useMaking(): ImageGenNow | null {
  const sid = useContext(PictureSession);
  const [now, setNow] = useState<ImageGenNow | null>(null);
  useEffect(() => {
    setNow(null);
    if (!sid) return;
    const see = (n: ImageGenNow | null) => {
      if (n?.session_id === sid && n.provider) setNow(n);
    };
    const un = onImageGen(see);
    // a window that opened while one was being made
    void api.imageGenNow(sid).then(see, () => {});
    return () => void un.then((f) => f());
  }, [sid]);
  return now;
}

/** `asking` = what stands here until an account makes it */
export function ImageGenCard({ detail, asking = null }: { detail: string; asking?: ReactNode }) {
  const t = useT();
  const making = useMaking();
  const [stopped, setStopped] = useState(false);
  if (!making) return <>{asking}</>;
  return (
    <div className="my-1 w-64 max-w-full">
      <div
        role="status"
        className="imggen-sweep relative grid max-h-64 w-full place-items-center overflow-hidden rounded-xl border border-border bg-muted text-label text-muted-foreground"
        style={{ aspectRatio: SHAPE[imageGenSize(detail)] }}
      >
        <span className="relative">{t(stopped ? "chat.imageGen.stopping" : "chat.imageGen.making")}</span>
      </div>
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-caption text-muted-foreground">
        {making.provider && <ProviderLogo provider={making.provider} className="size-3.5 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">{making.provider ? accountName({ ...making, provider: making.provider }) : making.label}</span>
        <button
          type="button"
          disabled={stopped}
          onClick={(e) => {
            e.stopPropagation();
            setStopped(true);
            void api.imageGenStop(making.session_id).catch(() => setStopped(false));
          }}
          className="shrink-0 rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          {t("chat.imageGen.stop")}
        </button>
      </div>
    </div>
  );
}
