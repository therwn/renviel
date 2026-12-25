// The chat header's side-by-side button (main window only). Without a session
// beside it opens a small picker: the most recent sessions, a search box,
// arrows and Enter (cmdk); the pick opens beside the one on screen. With panes
// open, the same button closes them all. App owns the picker's open state, so
// ⌘K's "Open a session beside…" opens this same picker, also with panes open
// (it adds one, up to three).
import { useMemo, useRef, useState } from "react";
import { Columns2, MessageSquare } from "lucide-react";
import type { Profile, Session, SessionSummary } from "../api";
import { currentLang, useT } from "../i18n";
import { sessionTitle } from "@/lib/session-title";
import { cn } from "@/lib/utils";
import { ICON_BTN } from "@/lib/chrome";
import { besideCandidates } from "@/lib/split";
import { dropEmptyKey, useBindingLabel } from "@/lib/binding-hints";
import { foldCase, foldIncludes } from "@/lib/search";
import { baseName } from "@/lib/platform";
import { lastActivity, shortAgo } from "@/lib/session-row";
import { uniqueAccountName } from "@/lib/account-name";
import { Anchor as PopoverAnchor } from "@radix-ui/react-popover";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export function SplitButton({
  panes,
  suspended,
  full = false,
  open,
  onOpenChange,
  sessions,
  profiles,
  activeId,
  quietRun,
  onPick,
  onClose,
}: {
  /** the sessions beside the one on screen */
  panes: readonly string[];
  /** some are open, but the main area is too narrow to draw them all */
  suspended: boolean;
  /** as many as may be open (nothing more to pick) */
  full?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessions: SessionSummary[];
  profiles: Profile[];
  activeId: string;
  quietRun?: (id: string) => boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const btnRef = useRef<HTMLButtonElement | null>(null);
  // a session was picked: focus goes to its composer once the pane is there
  const picked = useRef<string | null>(null);
  const split = panes.length > 0;
  const ql = foldCase(q.trim());
  const list = useMemo(
    () =>
      open
        ? besideCandidates(
            sessions,
            ql,
            (s) => foldIncludes(`${sessionTitle(s.title, t)} ${baseName(s.workdir)}`, ql),
            activeId,
            panes,
            (s) => !!quietRun?.(s.id),
          )
        : [],
    [open, sessions, ql, activeId, panes, quietRun],
  );
  // the split's shortcut as Settings → Shortcuts has it (none when it is off)
  const key = useBindingLabel("split");
  const label = dropEmptyKey(
    split
      ? suspended
        ? t(panes.length > 1 ? "split.suspendedSome" : "split.suspended", { key })
        : t("split.closeKey", { key })
      : t("split.button", { key })
  );
  const now = Date.now();
  const lang = currentLang();

  const setOpen = (o: boolean) => {
    if (!o) setQ("");
    onOpenChange(o);
  };

  return (
    <Popover open={open && !full} onOpenChange={setOpen}>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverAnchor asChild>
              <button
                ref={btnRef}
                type="button"
                data-testid="split-button"
                aria-label={label}
                aria-pressed={split}
                aria-haspopup={split ? undefined : "dialog"}
                aria-expanded={split ? undefined : open}
                onClick={() => (split && !open ? onClose() : setOpen(!open))}
                className={cn(ICON_BTN, "relative", (split || open) && "bg-accent text-foreground")}
              >
                <Columns2 />
                {/* kept, not drawn: the window is too narrow for every chat */}
                {suspended && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-foreground/60" />}
              </button>
            </PopoverAnchor>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <PopoverContent
        align="start"
        className="w-max max-w-80 p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
        // the popover hangs on an anchor, not a trigger: Radix has nothing to
        // give focus back to, and it fell to <body>. Esc / outside = the
        // button; a pick = the new pane's message box
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (picked.current) {
            const id = picked.current;
            picked.current = null;
            const sel = `[data-split-pane="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id}"] textarea`;
            const toPane = (tries: number) => {
              const box = document.querySelector<HTMLTextAreaElement>(sel);
              if (box) box.focus();
              else if (tries > 0) requestAnimationFrame(() => toPane(tries - 1));
              else btnRef.current?.focus();
            };
            requestAnimationFrame(() => toPane(30));
          } else btnRef.current?.focus();
        }}
        // the button toggles it itself: a press on it isn't "outside"
        onInteractOutside={(e) => {
          if (btnRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <Command shouldFilter={false} label={t("split.pickerTitle")}>
          <CommandInput autoFocus value={q} onValueChange={setQ} placeholder={t("split.pickerSearch")} />
          <CommandList>
            <CommandEmpty>{t(ql ? "split.pickerNone" : "split.pickerEmpty")}</CommandEmpty>
            {list.length > 0 && (
              <CommandGroup heading={t(ql ? "palette.sessions" : "split.pickerTitle")}>
                {list.map((s) => {
                  const owner = profiles.find((x) => x.id === s.profile_id);
                  return (
                    <CommandItem
                      key={s.id}
                      value={`beside-${s.id}`}
                      data-testid="split-pick"
                      onSelect={() => {
                        picked.current = s.id;
                        setOpen(false);
                        onPick(s.id);
                      }}
                    >
                      <MessageSquare />
                      <span className="min-w-0 flex-1 truncate">
                        {sessionTitle(s.title, t)}
                        <span className="ml-1.5 text-caption text-muted-foreground">{baseName(s.workdir)}</span>
                      </span>
                      <span className="shrink-0 text-caption text-muted-foreground">
                        {owner ? `${uniqueAccountName(owner, profiles)} · ` : ""}
                        <span className="tabular-nums">{shortAgo(lastActivity(s), now, lang)}</span>
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
