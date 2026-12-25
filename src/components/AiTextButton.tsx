import { useState } from "react";
import { Check, ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Profile } from "../api";
import { useT } from "../i18n";
import { providerAccountName } from "@/lib/account-name";
import { cn } from "@/lib/utils";
import { ProviderLogo } from "./Sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";

/** how an account reads in a tooltip or menu: "Codex · Work" */
// with the list, so two accounts on one sign-in read apart
const accountName = (p: Profile, all: readonly Profile[]) => providerAccountName(p, all);

/** "Write with AI" for the commit message and the pull request text
 *  (SourceControl): the sparkle runs the account that would write it, the
 *  chevron picks another one. Needs a click every time — nothing writes by
 *  itself — and a click while it works stops it. */
export function AiTextButton({
  accounts,
  account,
  busy,
  disabled,
  kind,
  hint,
  label,
  onRun,
  onPick,
  onCancel,
}: {
  /** every account that can run read-only */
  accounts: Profile[];
  /** the one that writes (null = the person has to pick) */
  account: Profile | null;
  busy: boolean;
  disabled?: boolean;
  /** what it writes: the tooltip says so */
  kind: "commit" | "pr";
  /** why it can't run right now (a turn is running) */
  hint?: string;
  /** text beside the sparkle (the pull request button has one) */
  label?: string;
  onRun: () => void;
  onPick: (id: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  // opened by the sparkle too when nobody is picked yet
  const [open, setOpen] = useState(false);
  const tip = busy
    ? t("ws.ai.stop")
    : account
      ? (hint ?? t(kind === "pr" ? "ws.ai.writePr" : "ws.ai.write", { account: accountName(account, accounts) }))
      : t("ws.ai.pickFirst");
  return (
    <div className="flex shrink-0 items-center rounded-md border border-border">
      <button
        type="button"
        disabled={!!disabled && !busy}
        title={tip}
        aria-label={tip}
        onClick={busy ? onCancel : account ? onRun : () => setOpen(true)}
        className={cn("flex h-[26px] items-center gap-1 rounded-l-md px-1.5 text-label hover:bg-accent disabled:opacity-50", !label && "w-7 justify-center")}
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
        {label}
      </button>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={busy || accounts.length === 0}
            aria-label={t("ws.ai.account")}
            title={t("ws.ai.account")}
            className="flex h-[26px] w-5 items-center justify-center rounded-r-md border-l border-border text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <ChevronDown className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max max-w-64">
          {accounts.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => onPick(p.id)}>
              <ProviderLogo provider={p.provider} />
              <span className="min-w-0 flex-1 truncate">{accountName(p, accounts)}</span>
              {account?.id === p.id && <Check className="size-3.5" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
