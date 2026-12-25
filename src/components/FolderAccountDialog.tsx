import { useEffect, useState } from "react";
import { Folder } from "lucide-react";
import type { Profile } from "../api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { baseName } from "@/lib/platform";
import { useT } from "../i18n";
import { ProviderLogo } from "./Sidebar";
import { Radio } from "@/components/ui/checkbox";
import { accountCaption, accountName } from "@/lib/account-name";

/** A space's "Default account…": the account new sessions in this folder start
 *  on (the New session dialog and the space's "+" preselect it). Only a
 *  preselection: every dialog still lets the person pick another. Saving "No
 *  default" clears it. */
export default function FolderAccountDialog({
  dir,
  name,
  profiles,
  current,
  onSave,
  onClose,
}: {
  /** the folder (the space's key); null = closed */
  dir: string | null;
  /** how the space is shown in the sidebar */
  name?: string;
  profiles: Profile[];
  /** the profile id set now, if any */
  current: string | null;
  onSave: (profileId: string | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [pick, setPick] = useState<string | null>(current);
  useEffect(() => {
    if (dir) setPick(current);
  }, [dir, current]);
  if (!dir) return null;
  const accounts = profiles.filter((p) => p.account_hint);
  // a default that is gone (removed, signed out) isn't one of the choices
  const picked = accounts.some((p) => p.id === pick) ? pick : null;
  const row = "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-body transition-colors hover:bg-accent/40";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-sm">
        <DialogHeader className="gap-0.5 border-b border-border px-5 py-3.5 text-left">
          <DialogTitle className="flex items-center gap-2 text-title font-semibold">
            <Folder className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{t("acct.default.title", { name: name || baseName(dir) })}</span>
          </DialogTitle>
          <p className="truncate font-mono text-caption text-muted-foreground">{dir}</p>
        </DialogHeader>
        <DialogDescription className="px-5 pt-3.5 text-label leading-snug">{t("acct.default.desc")}</DialogDescription>
        <div role="radiogroup" aria-label={t("acct.default.menu")} className="max-h-96 space-y-1.5 overflow-y-auto px-5 py-3.5">
          {accounts.length === 0 && <p className="text-label text-muted-foreground">{t("acct.default.empty")}</p>}
          <label className={cn(row, picked === null ? "border-ring/60 bg-accent/30" : "border-border")}>
            <Radio
              name="folder-account"
              checked={picked === null}
              onChange={() => setPick(null)}
              className="shrink-0"
            />
            <span className="min-w-0">
              <span className="block font-medium">{t("acct.default.none")}</span>
              <span className="block text-label text-muted-foreground">{t("acct.default.noneDesc")}</span>
            </span>
          </label>
          {accounts.map((p) => (
            <label key={p.id} className={cn(row, picked === p.id ? "border-ring/60 bg-accent/30" : "border-border")}>
              <Radio
                name="folder-account"
                checked={picked === p.id}
                onChange={() => setPick(p.id)}
                className="shrink-0"
              />
              <ProviderLogo provider={p.provider} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{accountName(p)}</span>
                <span className="block truncate text-caption text-muted-foreground">{accountCaption(p, accounts)}</span>
              </span>
            </label>
          ))}
        </div>
        <DialogFooter className="border-t border-border px-5 py-3">
          <Button variant="secondary" onClick={onClose}>
            {t("ws.common.cancel")}
          </Button>
          <Button onClick={() => onSave(picked)}>{t("ws.common.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
