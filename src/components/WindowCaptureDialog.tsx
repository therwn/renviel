// The composer's "+" → "Window snapshot…": the windows other apps show
// (backend window_capture.rs), front to back; the one picked becomes a PNG
// attachment of the message being written. Nothing is sent by itself.
import { useCallback, useEffect, useState } from "react";
import { AppWindow, Loader2, RotateCw } from "lucide-react";
import { api, type CaptureWindow, type Captured } from "../api";
import { useT } from "../i18n";
import { captureErrorCode, captureErrorText, toastCaptureError } from "@/lib/window-capture";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ICON_BTN_SM } from "@/lib/chrome";
import { NoteLine } from "./NoteLine";

export function WindowCaptureDialog({
  open,
  onOpenChange,
  onCaptured,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** the picture; its text, when wanted, is the caller's to fetch
   *  (lib/window-capture captureText), so the dialog closes on the picture */
  onCaptured: (c: Captured) => void;
}) {
  const t = useT();
  const [list, setList] = useState<CaptureWindow[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    setList(null);
    setErr(null);
    api.captureWindows().then(setList, (e) => {
      setList([]);
      setErr(e);
    });
  }, []);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const take = async (w: CaptureWindow) => {
    setBusy(w.id);
    try {
      const c = await api.captureWindow(w.id);
      onCaptured(c);
      onOpenChange(false);
    } catch (e) {
      toastCaptureError(e);
      if (captureErrorCode(e) === "gone") load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="window-capture">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-title">
            <AppWindow className="size-4" aria-hidden /> {t("capture.title")}
          </DialogTitle>
          <DialogDescription className="text-label">{t("capture.lead")}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-end">
          <button type="button" className={ICON_BTN_SM} onClick={load} aria-label={t("capture.refresh")} title={t("capture.refresh")}>
            <RotateCw className="size-3.5" />
          </button>
        </div>
        <div className="-mx-2 max-h-80 min-h-24 overflow-y-auto">
          {list == null ? (
            <Loader2 className="m-4 size-4 animate-spin text-muted-foreground" />
          ) : err ? (
            <div className="flex flex-col items-start gap-2 px-2 py-2 text-label">
              <NoteLine>{captureErrorText(err)}</NoteLine>
              {captureErrorCode(err) === "permission" && (
                <button
                  type="button"
                  onClick={() => void api.openSystemSettings("privacy-screen").catch(() => {})}
                  className="h-7 rounded-full bg-secondary px-3 text-label text-foreground hover:bg-accent"
                >
                  {t("capture.openSettings")}
                </button>
              )}
            </div>
          ) : list.length === 0 ? (
            <p className="px-2 py-3 text-label text-muted-foreground">{t("capture.empty")}</p>
          ) : (
            list.map((w) => (
              <button
                key={w.id}
                type="button"
                disabled={busy != null}
                onClick={() => void take(w)}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-accent disabled:opacity-60"
                data-testid="capture-row"
              >
                {busy === w.id ? (
                  <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <AppWindow className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-body font-medium">{w.app}</span>
                  <span className="truncate text-label text-muted-foreground">{w.title || t("capture.noTitle")}</span>
                </span>
                <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
                  {w.width}×{w.height}
                </span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
