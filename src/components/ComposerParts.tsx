// What the two message boxes share: the chat's composer (Chat.tsx) and the
// start view's (StartView.tsx). Attached files (a chip each, images copied to
// where they can be shown) and the list over the box that `/` and `@` open.
import { useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { AtSign, Paperclip, X } from "lucide-react";
import { api, type ClaudeCommand } from "../api";
import { useT, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";

export const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|heic)$/i;
/** pasted images live under ~/.renviel/attachments — the only folder the
 *  asset protocol may read, so only those get a thumbnail */
export const isThumbable = (p: string) => IMG_EXT.test(p) && /[\\/]\.renviel[\\/]attachments[\\/]/.test(p);

/** a chip's name: the file's, without the 12-hex tag save_attachment puts in
 *  front of the copies it keeps (`3f9a1c0b2d4e-element-dinle.md` → `element-dinle.md`) */
export function attachmentLabel(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return /[\\/]\.renviel[\\/]attachments[\\/]/.test(path) ? base.replace(/^[0-9a-f]{12}-/, "") : base;
}

/** Images from anywhere are copied into ~/.renviel/attachments first: the only
 *  folder the asset protocol may read, so they can show as thumbnails. Other
 *  files (and an image that can't be copied) keep their own path. */
export const keepImages = (paths: string[]): Promise<string[]> =>
  Promise.all(paths.map((p) => (IMG_EXT.test(p) ? api.importAttachment(p).catch(() => p) : Promise.resolve(p))));

/** a pasted file, kept under ~/.renviel/attachments; rejects when it can't be */
export async function keepPasted(f: File): Promise<string> {
  const b64 = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(((r.result as string) ?? "").split(",")[1] ?? "");
    r.onerror = rej;
    r.readAsDataURL(f);
  });
  return api.saveAttachment(f.name || `paste-${Date.now()}.png`, b64);
}

/** composer chip: image → thumbnail with a remove badge, else a file pill */
export function ComposerAttachment({ path, onRemove }: { path: string; onRemove: () => void }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const name = attachmentLabel(path);
  let src: string | null = null;
  if (isThumbable(path) && !broken) {
    try {
      src = convertFileSrc(path);
    } catch {
      src = null;
    }
  }
  const remove = (
    <button
      type="button"
      onClick={onRemove}
      aria-label={t("chat.removeAttachment")}
      title={t("chat.removeAttachment")}
      className={cn(
        "flex items-center justify-center rounded-full",
        src
          ? "absolute -right-1.5 -top-1.5 size-5 border border-border bg-popover text-muted-foreground shadow-sm hover:text-foreground"
          : "ml-0.5 size-4 text-muted-foreground hover:text-foreground"
      )}
    >
      <X className="size-3" />
    </button>
  );
  if (src) {
    return (
      <div className="group relative" title={path}>
        <img
          src={src}
          alt={name}
          onError={() => setBroken(true)}
          className="size-14 rounded-lg border border-border object-cover"
        />
        {remove}
      </div>
    );
  }
  return (
    <span
      title={path}
      className="inline-flex h-7 max-w-[220px] items-center gap-1.5 rounded-lg border border-border bg-secondary/60 px-2 text-caption text-muted-foreground"
    >
      <Paperclip className="size-3.5 shrink-0" />
      <span className="truncate">{name}</span>
      {remove}
    </span>
  );
}

/** `/frag` as the whole draft → commands and shortcuts */
export const slashFragment = (draft: string): string | undefined => /^\/(\S*)$/.exec(draft)?.[1];

/** `@frag` at the end of the draft → a workspace file */
export const mentionFragment = (draft: string): string | undefined =>
  slashFragment(draft) == null ? /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1] : undefined;

/** What the `/` menu says beside a Claude skill or command: its own words for
 *  the built-ins that are known to work headless, else what kind it is. */
const CLAUDE_COMMAND_DESC: Record<string, I18nKey> = {
  compact: "chat.cmd.claude.compact",
  context: "chat.cmd.claude.context",
  usage: "chat.cmd.claude.usage",
  cost: "chat.cmd.claude.cost",
  init: "chat.cmd.claude.init",
};

export function claudeCommandDesc(c: ClaudeCommand, t: (k: I18nKey) => string): string {
  const known = !c.skill ? CLAUDE_COMMAND_DESC[c.name] : undefined;
  return known ? t(known) : t(c.skill ? "chat.cmd.claudeSkill" : "chat.cmd.claudeCommand");
}

/** one row of the list over the box */
export interface SuggestItem {
  kind: "cmd" | "shortcut" | "claude" | "file";
  key: string;
  label: string;
  desc: string;
}

const SUGGEST_HEAD: Record<SuggestItem["kind"], I18nKey> = {
  cmd: "chat.cmd.title",
  shortcut: "chat.cmd.shortcuts",
  claude: "chat.cmd.claude",
  file: "chat.mention.title",
};

/** a workspace file as a row: its name, then its folder */
export function fileRow(f: string): SuggestItem & { kind: "file"; path: string } {
  const cut = f.lastIndexOf("/");
  return { kind: "file", key: `f:${f}`, label: f.slice(cut + 1), desc: cut > 0 ? f.slice(0, cut) : "", path: f };
}

/** The list that `/` and `@` open over the box; the box's own keys drive it.
 *  With no rows it says no file matches. */
export function SuggestList<T extends SuggestItem>({
  items,
  at,
  onAt,
  onPick,
  below,
}: {
  items: readonly T[];
  at: number;
  onAt: (i: number) => void;
  onPick: (it: T) => void;
  /** under the box (the start view's: over it there is no room) */
  below?: boolean;
}): ReactNode {
  const t = useT();
  return (
    <div
      data-suggest
      className={cn(
        "absolute left-0 right-0 z-30 max-h-72 overflow-y-auto rounded-xl border border-border bg-popover py-1 shadow-lg",
        below ? "top-full mt-1.5" : "bottom-full mb-1.5"
      )}
    >
      {items.length === 0 && <div className="px-3 py-2 text-label text-muted-foreground">{t("chat.mention.empty")}</div>}
      {items.map((it, i) => (
        <div key={it.key}>
          {(i === 0 || items[i - 1].kind !== it.kind) && (
            <div className="px-3 pb-0.5 pt-1.5 text-caption font-medium text-muted-foreground">{t(SUGGEST_HEAD[it.kind])}</div>
          )}
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault(); // keep textarea focus
              onPick(it);
            }}
            onMouseEnter={() => onAt(i)}
            className={cn("flex w-full items-baseline gap-2.5 px-3 py-1.5 text-left", i === at && "bg-accent")}
          >
            <span className="flex shrink-0 items-center gap-1.5 self-center text-body font-medium">
              {it.kind === "file" && <AtSign className="size-3 text-muted-foreground" aria-hidden />}
              {it.label}
            </span>
            <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{it.desc}</span>
          </button>
        </div>
      ))}
    </div>
  );
}
