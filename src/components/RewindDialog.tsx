import { useEffect, useMemo, useState } from "react";
import { Folder, History, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { Session } from "../api";
import { useT } from "../i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Radio } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/platform";
import { addToDraft } from "@/lib/drafts";
import { rewindApi, rewindErrorKey, rewindPoints, type RewindMode, type RewindPreview } from "@/lib/rewind";
import { Segmented } from "./Segmented";
import { NoteLine } from "./NoteLine";

const SHOWN = 40;
const STATUS_TONE: Record<string, string> = {
  A: "text-ok",
  D: "text-destructive",
  M: "text-warn",
};

/** "Rewind to here…" (History, a request's menu, `/rewind`): the code, the
 *  conversation or both go back to before a request (rewind.rs). The files
 *  are listed per folder with the edits a rewind would overwrite; a cut
 *  request comes back into the message box. Nothing is sent. */
export default function RewindDialog({
  session,
  index,
  running,
  onClose,
  onSession,
}: {
  session: Session;
  /** the request's message index; null = closed */
  index: number | null;
  running: boolean;
  onClose: () => void;
  onSession: (s: Session) => void;
}) {
  const t = useT();
  const points = useMemo(() => rewindPoints(session.messages), [session.messages]);
  const [at, setAt] = useState<number | null>(index);
  const [mode, setMode] = useState<RewindMode>("both");
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the message count the preview was read for: the rewind must match it
  const [seen, setSeen] = useState(0);

  useEffect(() => {
    if (index != null) {
      setAt(index);
      setMode("both");
    }
  }, [index]);

  const open = index != null && at != null;
  useEffect(() => {
    if (!open || at == null) return;
    let live = true;
    setPreview(null);
    setError(null);
    setSeen(session.messages.length);
    rewindApi.preview(session.id, at).then(
      (p) => live && setPreview(p),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [open, at, session.id, session.messages.length]);

  if (!open) return null;
  const errText = (e: unknown) => {
    const k = rewindErrorKey(e);
    return k ? t(k) : String(e);
  };
  const go = async () => {
    if (at == null) return;
    setBusy(true);
    try {
      const out = await rewindApi.rewind(session.id, at, mode, seen);
      onSession(out.session);
      if (out.request) addToDraft(session.id, out.request.text, out.request.attachments);
      toast.success(out.request ? t("rewind.doneDraft") : t("rewind.done"));
      onClose();
    } catch (e) {
      toast.error(t("rewind.failed", { error: errText(e) }));
    } finally {
      setBusy(false);
    }
  };
  const codeShown = mode !== "conversation";
  const row = "flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-body transition-colors hover:bg-accent/40";

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg" data-rewind-dialog>
        <DialogHeader className="gap-0.5 border-b border-border px-5 py-3.5 text-left">
          <DialogTitle className="flex items-center gap-2 text-title font-semibold">
            <History className="size-4 shrink-0" aria-hidden />
            {t("rewind.title")}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[min(70vh,36rem)] space-y-3.5 overflow-y-auto px-5 py-4">
          <div role="radiogroup" aria-label={t("rewind.pick")} className="max-h-36 space-y-0.5 overflow-y-auto">
            {[...points].reverse().map((p) => (
              <label key={p.index} className={cn(row, at === p.index && "bg-accent/40")}>
                <Radio name="rewind-point" checked={at === p.index} onChange={() => setAt(p.index)} className="mt-0.5 shrink-0" />
                <span className="line-clamp-2 min-w-0 break-words">{p.text}</span>
              </label>
            ))}
          </div>
          <Segmented
            label={t("rewind.mode")}
            value={mode}
            onChange={setMode}
            stretch
            size="sm"
            options={[
              { v: "both", l: t("rewind.mode.both") },
              { v: "code", l: t("rewind.mode.code") },
              { v: "conversation", l: t("rewind.mode.conversation") },
            ]}
          />
          <DialogDescription className="text-label leading-snug">{t(`rewind.desc.${mode}` as const)}</DialogDescription>
          {codeShown && (
            <div className="space-y-3" data-rewind-files>
              {error ? (
                <NoteLine tone="bad">{errText(error)}</NoteLine>
              ) : !preview ? (
                <p className="flex items-center gap-1.5 text-label text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  {t("rewind.loading")}
                </p>
              ) : preview.folders.length === 0 ? (
                <p className="text-label text-muted-foreground">{t("rewind.noFiles")}</p>
              ) : (
                preview.folders.map((f) => (
                  <section key={f.workdir} className="space-y-1">
                    <div className="flex items-center gap-1.5 text-label">
                      <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="font-medium" title={f.workdir}>
                        {baseName(f.workdir)}
                      </span>
                      <span className="text-muted-foreground">
                        · {f.total === 1 ? t("rewind.filesOne") : t("rewind.files", { n: f.total })}
                      </span>
                    </div>
                    <ul className="space-y-0.5 pl-5 font-mono text-label">
                      {f.files.slice(0, SHOWN).map((x) => (
                        <li key={x.path} className="flex min-w-0 gap-2">
                          <span className={cn("w-3 shrink-0", STATUS_TONE[x.status])}>{x.status}</span>
                          <span className="min-w-0 truncate" title={x.path}>
                            {x.path}
                          </span>
                        </li>
                      ))}
                      {f.total > SHOWN && <li className="text-muted-foreground">{t("rewind.more", { n: f.total - Math.min(SHOWN, f.files.length) })}</li>}
                    </ul>
                    {f.changed_since.length > 0 && (
                      <NoteLine className="pl-5" data-rewind-since>
                        {t("rewind.since", { files: f.changed_since.slice(0, 8).join(", ") })}
                      </NoteLine>
                    )}
                    {!!f.between?.length && (
                      <NoteLine className="pl-5" data-rewind-between>
                        {t("rewind.between", { files: f.between.slice(0, 8).join(", ") })}
                      </NoteLine>
                    )}
                    {f.changed_since_unknown && <NoteLine className="pl-5">{t("rewind.sinceUnknown")}</NoteLine>}
                    {!!f.kept?.length && (
                      <p className="pl-5 text-label text-muted-foreground">{t("rewind.kept", { files: f.kept.slice(0, 8).join(", ") })}</p>
                    )}
                  </section>
                ))
              )}
              {preview && preview.elsewhere > 0 && <p className="text-label text-muted-foreground">{t("rewind.elsewhere", { n: preview.elsewhere })}</p>}
              {preview && preview.untracked > 0 && <p className="text-label text-muted-foreground">{t("rewind.untracked", { n: preview.untracked })}</p>}
            </div>
          )}
          {running && <NoteLine>{t("rewind.busy")}</NoteLine>}
        </div>
        <DialogFooter className="border-t border-border px-5 py-3">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t("ws.common.cancel")}
          </Button>
          <Button
            onClick={() => void go()}
            disabled={busy || running || (codeShown && (!preview || !!error)) || seen === 0}
            data-rewind-go
          >
            {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {t("rewind.go")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
