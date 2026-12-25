import { useEffect, useRef, useState } from "react";
import { toastError } from "@/lib/error-text";
import { X } from "lucide-react";
import { api } from "../api";
import { t, type I18nKey } from "../i18n";
import { trustedFolderParts } from "../lib/folder-trust";
import { FaqLink } from "./FaqLink";

// Settings → Advanced → Trusted folders. The list is the backend's
// (`Settings.trusted_folders`, written only by "Trust this folder" on the chat's
// card): a removal applies at once through `untrust_folder`, like the Data
// actions, and is not part of what Save writes. It is read from the backend
// when the page opens: the copy Settings opened with is App's, which a "Trust
// this folder" or a removal since launch didn't change.

export function TrustedFolders({ initial, lang }: { initial: string[]; lang?: string }) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(lang, k, v);
  const [list, setList] = useState<string[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  // a removal's answer is newer than the read below
  const removed = useRef(false);
  useEffect(() => {
    let live = true;
    api
      .getSettings()
      .then((s) => live && !removed.current && setList(s.trusted_folders ?? []))
      .catch(() => {
        /* the copy it opened with stays */
      });
    return () => {
      live = false;
    };
  }, []);

  const remove = async (folder: string) => {
    removed.current = true;
    setBusy(folder);
    try {
      setList(await api.untrustFolder(folder));
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="px-3.5 py-3" data-testid="trusted-folders">
      <div className="text-body font-medium">{T("settings.trusted.label")}</div>
      <div className="mt-0.5 text-label leading-snug text-muted-foreground">
        {T("settings.trusted.desc")} <FaqLink id="trust" label={T("faq.details")} />
      </div>
      {list.length === 0 ? (
        <div className="mt-2 text-label text-muted-foreground">{T("settings.trusted.empty")}</div>
      ) : (
        <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-background/40">
          {list.map((f) => {
            const { name, where } = trustedFolderParts(f);
            return (
              <li key={f} className="flex items-center gap-2 px-2.5 py-1.5">
                <div className="min-w-0 flex-1" title={f}>
                  <div className="truncate text-body font-medium">{name}</div>
                  {where && <div className="truncate text-caption text-muted-foreground">{where}</div>}
                </div>
                <button
                  type="button"
                  disabled={busy === f}
                  onClick={() => void remove(f)}
                  aria-label={T("settings.trusted.removeAria", { name })}
                  title={T("settings.trusted.remove")}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
