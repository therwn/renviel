// The composer group's pieces of the chat: the stash in the composer's +
// menu and the transcript's view switch in the chat header.
import { useRef, useState } from "react";
import { Anchor as PopoverAnchor } from "@radix-ui/react-popover";
import { Archive, Check, Eye, NotebookPen, Paperclip, Trash2 } from "lucide-react";
import type { TranscriptView } from "../api";
import { useT, type I18nKey } from "../i18n";
import { uiLocale } from "@/lib/locale-number";
import { loadStash, stashPreview, type StashedDraft } from "@/lib/stash";
import { TRANSCRIPT_VIEWS } from "@/lib/transcript-view";
import { ICON_BTN } from "@/lib/chrome";
import { modKey } from "@/lib/platform";
import { cn } from "@/lib/utils";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** "Drafts" in the composer's + menu: set this one aside (⌘⇧S), and the ones
 *  set aside, each restorable into this composer (lib/stash.ts). The list is
 *  read when the menu opens. */
export function DraftsMenu({
  canStash,
  onStash,
  onRestore,
  onRemove,
}: {
  /** there is something to stash (and no old message is being edited) */
  canStash: boolean;
  onStash: () => void;
  onRestore: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  // read on mount = when the menu opens; a removal re-reads
  const [list, setList] = useState<StashedDraft[]>(() => loadStash());
  return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger data-testid="stash-list" className="[&>svg:last-child]:ml-0">
          <NotebookPen /> {t("composer.drafts")}
          <span className="ml-auto pl-4 text-caption tabular-nums text-muted-foreground">{list.length || ""}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-max max-w-72">
          <DropdownMenuItem disabled={!canStash} onClick={onStash} data-testid="stash-draft">
            <Archive /> {t("composer.stash")}
            <DropdownMenuShortcut className="pl-4">{modKey("⇧S").replace("Ctrl+⇧S", "Ctrl+Shift+S")}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {list.length === 0 && (
            <DropdownMenuItem disabled className="text-label text-muted-foreground">
              {t("composer.stashedEmpty")}
            </DropdownMenuItem>
          )}
          {list.map((x) => {
            const files = x.attachments.length ? t("composer.stashFiles", { n: x.attachments.length }) : "";
            return (
              <DropdownMenuItem
                key={x.id}
                onClick={() => onRestore(x.id)}
                className="items-start gap-2"
                data-testid="stash-item"
                title={x.from ? t("composer.stashFrom", { title: x.from }) : undefined}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body">{stashPreview(x) || files}</span>
                  <span className="flex items-center gap-1 text-caption text-muted-foreground">
                    {files && stashPreview(x) && (
                      <>
                        <Paperclip className="size-3" /> {files} ·
                      </>
                    )}
                    <span className="truncate">{new Date(x.at).toLocaleString(uiLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("composer.stashRemove")}
                  title={t("composer.stashRemove")}
                  onClick={(e) => {
                    // only the remove: the menu stays, the row goes
                    e.preventDefault();
                    e.stopPropagation();
                    onRemove(x.id);
                    setList(loadStash());
                  }}
                  className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
  );
}

/** The chat header's view switch: Normal / Thinking / Verbose / Answers only
 *  (lib/transcript-view.ts). A popover on a plain button (the header is a
 *  window drag region, where a Radix trigger loses its press). */
export function TranscriptViewSwitch({ value, onChange }: { value: TranscriptView; onChange: (v: TranscriptView) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const label = `${t("composer.view")}: ${t(`composer.view.${value}` as I18nKey)}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverAnchor asChild>
              <button
                ref={btnRef}
                type="button"
                data-testid="transcript-view"
                aria-label={label}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className={cn(ICON_BTN, "relative", (open || value !== "normal") && "bg-accent text-foreground")}
              >
                <Eye />
              </button>
            </PopoverAnchor>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent
        align="start"
        className="w-max max-w-64 p-1"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          btnRef.current?.focus();
        }}
        onInteractOutside={(e) => {
          if (btnRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <div role="radiogroup" aria-label={t("composer.view")}>
          {TRANSCRIPT_VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={v === value}
              data-view={v}
              onClick={() => {
                onChange(v);
                setOpen(false);
              }}
              className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-body">{t(`composer.view.${v}` as I18nKey)}</span>
                <span className="block text-caption text-muted-foreground">{t(`composer.view.${v}Desc` as I18nKey)}</span>
              </span>
              {v === value && <Check className="mt-0.5 size-3.5 shrink-0 text-ring" />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
