// What a turn made that can be looked at, right under the answer: the new or
// changed pictures as thumbnails (a click opens the editor's viewer) and the
// HTML pages with "Open in browser" (main::open_session_html: only the
// session's own files; agent HTML never runs inside the app). An agent asked
// for a chart writes files — before this the person saw only their names.
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { Globe } from "lucide-react";
import { api, type TurnMeta } from "../api";
import { useT } from "../i18n";
import { mimeOf } from "@/lib/file-viewers";
import { turnOutputs } from "@/lib/turn-outputs";

function Thumb({ path, onOpen }: { path: string; onOpen?: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let dead = false;
    let made: string | null = null;
    invoke<ArrayBuffer>("read_file_bytes", { path }).then(
      (b) => {
        if (dead) return;
        made = URL.createObjectURL(new Blob([b], { type: mimeOf(path) }));
        setUrl(made);
      },
      () => !dead && setFailed(true)
    );
    return () => {
      dead = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path]);
  if (failed) return null;
  const name = path.split(/[\\/]/).pop() ?? path;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={name}
      className="group flex w-44 flex-col overflow-hidden rounded-lg border border-border bg-background text-left hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex h-28 items-center justify-center bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:12px_12px] p-1.5">
        {/* an <img> runs nothing an SVG holds */}
        {url && <img src={url} alt={name} className="max-h-full max-w-full object-contain" draggable={false} />}
      </span>
      <span className="truncate border-t border-border px-2 py-1 text-caption text-muted-foreground group-hover:text-foreground">{name}</span>
    </button>
  );
}

export function TurnOutputs({ sessionId, meta, onOpenFile }: { sessionId: string; meta: TurnMeta; onOpenFile?: (path: string) => void }) {
  const t = useT();
  const { pictures, pages } = turnOutputs(meta);
  if (!pictures.length && !pages.length) return null;
  return (
    <div className="mb-1.5 flex flex-wrap items-start gap-2">
      {pictures.map((p) => (
        <Thumb key={p} path={p} onOpen={onOpenFile ? () => onOpenFile(p) : undefined} />
      ))}
      {pages.map((p) => {
        const name = p.split(/[\\/]/).pop() ?? p;
        return (
          <button
            key={p}
            type="button"
            title={p}
            onClick={() =>
              void api
                .openSessionHtml(sessionId, p)
                .catch((e) => (String(e).includes("file:missing") ? toast.error(t("chat.file.missing")) : toastError(e)))
            }
            className="flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-label hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="max-w-40 truncate">{name}</span>
            <span className="text-muted-foreground">· {t("chat.file.openPage")}</span>
          </button>
        );
      })}
    </div>
  );
}
