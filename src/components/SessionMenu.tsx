import type { ElementType, KeyboardEvent, ReactNode } from "react";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import {
  AppWindow,
  Archive,
  ArchiveRestore,
  Brain,
  Columns2,
  Download,
  FolderOpen,
  GitFork,
  Link2,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  SquareArrowOutUpRight,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import type { OpenTarget } from "../api";
import { useT, type I18nKey } from "../i18n";
import { sessionLink } from "@/lib/deep-link";
import { openIn } from "@/lib/open-in";
import { IS_MAC } from "@/lib/platform";
import { OpenTargetIcon } from "./OpenInMenu";
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";

// A session's menu (owner, 2026-12-08): one list for the
// sidebar row (its right-click and its ⋯), a tab and the chat's title (its
// chevron and its right-click). "Open in" gathers the places it can go; the
// common actions answer a single key while the menu is open (the letter
// shown beside them, ⌫ for Delete), as `menuKeys` reads them.

/** the parts a menu is drawn with: a right-click menu's or a dropdown's */
export interface MenuKit {
  Item: ElementType;
  Sep: ElementType;
  Sub: ElementType;
  SubTrigger: ElementType;
  SubContent: ElementType;
}

export const CONTEXT_KIT: MenuKit = {
  Item: ContextMenuItem,
  Sep: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};

export const DROPDOWN_KIT: MenuKit = {
  Item: DropdownMenuItem,
  Sep: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};

/** Delete's key, whatever the keyboard calls it */
export const DELETE_KEY = "⌫";

/** The key a menu item answers to, as `data-menu-key` holds it: one letter in
 *  lower case, or ⌫ for Backspace / Delete. Null for any other key, or one
 *  held with a modifier (⌘P stays the app's). */
export function menuKeyOf(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">): string | null {
  // any modifier held: not this menu's key (⌘P, Ctrl+A… stay the app's)
  if (e.altKey || e.metaKey) return null;
  if (e.ctrlKey) return null;
  if (e.key === "Backspace" || e.key === "Delete") return DELETE_KEY;
  return [...e.key].length === 1 && /\p{L}/u.test(e.key) ? e.key.toLocaleLowerCase() : null;
}

/** A menu's `onKeyDown`: a key that an item shows runs that item (and closes
 *  the menu, as a click does); anything else goes on to the menu's own keys
 *  (arrows, type-to-find). */
export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  // a key typed in a submenu ("Open in" finds its items by letter) is the
  // submenu's: it bubbles here too, and must not run this menu's items
  if ((e.target as Element).closest("[data-radix-menu-content]") !== e.currentTarget) return;
  const k = menuKeyOf(e);
  if (!k) return;
  const item = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-menu-key]")].find(
    (el) => el.dataset.menuKey === k && el.getAttribute("aria-disabled") !== "true"
  );
  if (!item) return;
  e.preventDefault();
  e.stopPropagation();
  item.click();
}

/** what the session is: the fields the menu reads */
export interface MenuSession {
  id: string;
  title: string;
  workdir: string;
  pinned?: boolean;
  archived_at?: number | null;
}

/** what the menu can do; an action left out isn't offered */
export interface SessionMenuActions {
  rename?: () => void;
  pin?: (pinned: boolean) => void;
  markUnread?: () => void;
  fork?: () => void;
  exportFile?: () => void;
  archive?: (archived: boolean) => void;
  remove?: () => void;
  openWindow?: () => void;
  openBeside?: () => void;
  /** "Suggest notes from this session" (lib/suggest-notes.ts): `why` = the
   *  reason it can't run now, shown on hover over the dimmed item */
  suggestNotes?: { run: () => void; why: I18nKey | null };
}

export function SessionMenuItems({
  s,
  kit,
  on,
  windowed = false,
  targets = [],
  folder = true,
}: {
  s: MenuSession;
  kit: MenuKit;
  on: SessionMenuActions;
  /** it has a window of its own already */
  windowed?: boolean;
  /** the installed editors and terminals (lib/open-in.ts) */
  targets?: OpenTarget[];
  /** its folder is one to open (not a scratch folder) */
  folder?: boolean;
}): ReactNode {
  const t = useT();
  const { Item, Sep, Sub, SubTrigger, SubContent } = kit;
  const key = (k: string) => (
    <span className="ml-auto pl-4 text-label tracking-widest text-muted-foreground" aria-hidden>
      {k === DELETE_KEY && !IS_MAC ? "Del" : k.toLocaleUpperCase()}
    </span>
  );
  const keyOf = (id: "pin" | "unread" | "rename" | "fork" | "archive") => t(`sm.key.${id}`).toLocaleLowerCase();
  const places = !!(on.openWindow || on.openBeside || folder);
  return (
    <>
      {places && (
        <>
          <Sub>
            <SubTrigger>
              <SquareArrowOutUpRight /> {t("sm.openIn")}
            </SubTrigger>
            <SubContent className="min-w-44">
              {on.openWindow && (
                <Item onSelect={on.openWindow}>
                  <AppWindow /> {windowed ? t("sm.itsWindow") : t("sm.newWindow")}
                </Item>
              )}
              {on.openBeside && (
                <Item onSelect={on.openBeside}>
                  <Columns2 /> {t("sm.beside")}
                </Item>
              )}
              {folder && (on.openWindow || on.openBeside) && <Sep />}
              {folder &&
                targets.map((tg) => (
                  <Item key={tg.id} onSelect={() => void openIn(s.workdir, tg)}>
                    <OpenTargetIcon id={tg.id} /> {tg.name}
                  </Item>
                ))}
              {folder && (
                <Item onSelect={() => void api.revealPath(s.workdir).catch((e) => toastError(e))}>
                  <FolderOpen /> {IS_MAC ? "Finder" : t("sm.explorer")}
                </Item>
              )}
            </SubContent>
          </Sub>
          <Sep />
        </>
      )}
      {on.pin && (
        <Item data-menu-key={keyOf("pin")} onSelect={() => on.pin?.(!s.pinned)}>
          {s.pinned ? <PinOff /> : <Pin />} {s.pinned ? t("sidebar.unpin") : t("sidebar.pin")}
          {key(keyOf("pin"))}
        </Item>
      )}
      {on.markUnread && (
        <Item data-menu-key={keyOf("unread")} onSelect={on.markUnread}>
          <MailOpen /> {t("attn.menu.markUnread")}
          {key(keyOf("unread"))}
        </Item>
      )}
      {on.rename && (
        <Item data-menu-key={keyOf("rename")} onSelect={on.rename}>
          <Pencil /> {t("sidebar.rename")}
          {key(keyOf("rename"))}
        </Item>
      )}
      {on.fork && (
        <Item data-menu-key={keyOf("fork")} onSelect={on.fork}>
          <GitFork /> {t("chat.fork")}
          {key(keyOf("fork"))}
        </Item>
      )}
      {on.suggestNotes &&
        (on.suggestNotes.why ? (
          // the reason in the item itself, as ⌘K shows it: a disabled item
          // takes no pointer (no hover title) and the arrow keys skip it, so
          // it is read where it stands. Muted instead of half-transparent,
          // which would leave the reason too faint to read
          <Item disabled className="items-start text-muted-foreground data-[disabled]:opacity-100" data-testid="menu-suggest-notes-why">
            <Brain className="mt-0.5" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span>{t("notes.action")}</span>
              <span className="max-w-64 text-label whitespace-normal">{t(on.suggestNotes.why)}</span>
            </span>
          </Item>
        ) : (
          <Item onSelect={on.suggestNotes.run} data-testid="menu-suggest-notes">
            <Brain /> {t("notes.action")}
          </Item>
        ))}
      <Item
        onSelect={() =>
          void navigator.clipboard
            .writeText(sessionLink(s.id))
            .then(() => toast(t("dl.copied")))
            .catch((e) => toastError(e))
        }
      >
        <Link2 /> {t("dl.menu.copyLink")}
      </Item>
      {on.exportFile && (
        <Item onSelect={on.exportFile}>
          <Download /> {t("chat.header.export")}
        </Item>
      )}
      {(on.archive || on.remove) && <Sep />}
      {on.archive && (
        <Item data-menu-key={keyOf("archive")} onSelect={() => on.archive?.(!s.archived_at)}>
          {s.archived_at ? <ArchiveRestore /> : <Archive />} {s.archived_at ? t("sidebar.unarchive") : t("sidebar.archive")}
          {key(keyOf("archive"))}
        </Item>
      )}
      {on.remove && (
        <Item data-menu-key={DELETE_KEY} className="text-destructive focus:text-destructive" onSelect={on.remove}>
          <Trash2 /> {t("sidebar.delete")}
          {key(DELETE_KEY)}
        </Item>
      )}
    </>
  );
}
