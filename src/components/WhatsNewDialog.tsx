// What's new, inside the app (owner, 2026-10-27: the profile menu's item
// opened the releases page in the browser). The notes are the releases' own
// (whats_new.rs reads them from the public releases repo); the running
// version wears a "This version" tag. Opened from anywhere with
// `openWhatsNew()` — the dialog lives once in App.
import { useEffect, useState } from "react";
import { ExternalLink, Megaphone } from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { api, type ReleaseNotes } from "@/api";
import { currentLang, useT } from "@/i18n";
import { LINKS } from "@/lib/links";
import { renderMarkdown } from "@/lib/markdown";
import { codeHandlers } from "@/lib/code-controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PILL } from "./AgentCard";

const EVENT = "renviel:whats-new";

/** opens the dialog (App mounts it). `dimAtOnce`: another dialog's dimmer
 *  is up and goes in the same frame (What's new's All notes), so this one's
 *  is there at once instead of fading in from clear (styles.css dim-at-once) */
export function openWhatsNew(opts?: { dimAtOnce?: boolean }): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { dimAtOnce: !!opts?.dimAtOnce } }));
}

function day(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(currentLang() === "tr" ? "tr-TR" : "en-US", { day: "numeric", month: "long", year: "numeric" });
}

export function WhatsNewDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [dimAtOnce, setDimAtOnce] = useState(false);
  const [list, setList] = useState<ReleaseNotes[] | null>(null);
  const [error, setError] = useState(false);
  const [mine, setMine] = useState("");
  useEffect(() => {
    const on = (e: Event) => {
      setDimAtOnce(!!(e as CustomEvent<{ dimAtOnce?: boolean }>).detail?.dimAtOnce);
      setOpen(true);
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  useEffect(() => {
    if (!open) return;
    setError(false);
    void getVersion().then(setMine, () => {});
    api.whatsNew(currentLang()).then(setList, () => setError(true));
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent overlayClassName={dimAtOnce ? "dim-at-once" : undefined} className="flex max-h-[min(80vh,720px)] w-[min(92vw,560px)] flex-col content-stretch gap-0 p-0 sm:max-w-none">
        <div className="flex items-center gap-2.5 border-b border-border px-5 py-4 pr-12">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-secondary">
            <Megaphone className="size-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <DialogTitle className="text-title font-semibold">{t("whatsNew.title")}</DialogTitle>
            <DialogDescription className="text-label text-muted-foreground">{t("whatsNew.lead")}</DialogDescription>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {error ? (
            <p className="text-body text-muted-foreground">{t("whatsNew.error")}</p>
          ) : list === null ? (
            <div className="space-y-3" aria-busy>
              {[0, 1].map((i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl bg-secondary/60" />
              ))}
            </div>
          ) : (
            <ol className="space-y-6">
              {list.map((r) => (
                <li key={r.version}>
                  <div className="mb-2 flex items-baseline gap-2">
                    <span className="text-body font-semibold tabular-nums">{r.version}</span>
                    {r.version === mine && (
                      <span className="rounded-full bg-secondary px-2 py-0.5 text-caption font-medium">{t("whatsNew.yours")}</span>
                    )}
                    <span className="ml-auto text-label text-muted-foreground">{day(r.date)}</span>
                  </div>
                  {/* the releases' own text, sanitized like any agent text */}
                  <div className="msg-body text-body leading-relaxed" {...codeHandlers()} dangerouslySetInnerHTML={{ __html: renderMarkdown(r.notes) }} />
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="flex justify-end border-t border-border px-5 py-3">
          <button type="button" className={PILL.quiet} onClick={() => void api.openUrl(LINKS.releases).catch(() => {})}>
            {t("whatsNew.all")} <ExternalLink className="size-3.5" aria-hidden />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
