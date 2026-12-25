import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Paperclip, Pencil, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { ICON_BTN_SM } from "@/lib/chrome";
import { ownWords } from "@/lib/quotes";
import { canSteerItem, holdLabelKey, type QueuePause, type QueuedMsg } from "@/lib/queue";
import { useT } from "../i18n";

// The send queue above the composer: messages typed while the agent works, one
// card each. A card can be edited in place (the pencil; Enter saves, Shift+Enter
// adds a line, Esc cancels), moved up or down, removed, sent now (stops the
// running turn first) or, for a turn that takes mid-way input, steered into it.
// The rules are lib/queue.ts (pure); App owns the state and the dispatcher, which
// leaves the queue alone while a card is open for editing.

/** a text button on a card, shown on hover or focus */
const TEXT_BTN =
  "h-6 shrink-0 rounded px-1.5 text-caption text-ring hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** where the text buttons float: over the end of the text, on hover or focus
 *  only (room kept for them all the time cut the message short) */
const FLOATING =
  "absolute right-full top-0 mr-1 rounded-md bg-popover opacity-0 shadow-sm ring-1 ring-border transition-opacity group-hover:opacity-100 has-[:focus-visible]:opacity-100";

/** an icon button on a card: dim at rest, full on hover or focus */
const ICON = cn(ICON_BTN_SM, "opacity-60 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring");

/** The editor that replaces a card's text. The text is local until saved. */
function Editor({ item, onSave, onCancel }: { item: QueuedMsg; onSave: (text: string) => void; onCancel: () => void }) {
  const t = useT();
  const [text, setText] = useState(item.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  // grows with the text up to a few lines
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [text]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  // nothing to send without a word or an attachment
  const valid = text.trim() !== "" || item.attachments.length > 0;
  const save = () => {
    if (valid) onSave(text);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        ref={ref}
        rows={1}
        value={text}
        aria-label={t("queue.edit.label")}
        data-queue-editor
        className="max-h-44 w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-body leading-snug outline-none kbd:focus-visible:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-foreground/[0.07]"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // IME composition (Turkish / CJK input methods): Enter confirms the
          // candidate, it must not save
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Escape") {
            // this Esc ends the edit, nothing else
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-caption leading-snug text-muted-foreground">{t("queue.edit.hint")}</span>
        <button
          type="button"
          onClick={onCancel}
          className="h-6 rounded px-2 text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("queue.edit.cancel")}
        </button>
        <button
          type="button"
          disabled={!valid}
          onClick={save}
          className="h-6 rounded bg-primary px-2 text-caption font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("queue.edit.save")}
        </button>
      </div>
    </div>
  );
}

export interface QueueListProps {
  items: QueuedMsg[];
  /** held — says why instead of looking stuck */
  paused?: QueuePause | null;
  /** a turn runs — "send now" stops it first */
  running?: boolean;
  onRemove: (id: string) => void;
  onSendNow: (id: string) => void;
  /** a turn that can be steered: this message joins it right away (text only) */
  onSteer?: (id: string) => void;
  /** open a card's editor / save its text / close it. A card that is open
   *  holds the queue (App's dispatcher waits). */
  onEditStart?: (id: string) => void;
  onEditSave?: (id: string, text: string) => void;
  onEditCancel?: (id: string) => void;
  /** move a card one place up (-1) or down (+1) */
  onMove?: (id: string, dir: -1 | 1) => void;
}

/** messages typed while the agent works — sent one by one as turns end */
export function QueueList({
  items,
  paused = null,
  running = false,
  onRemove,
  onSendNow,
  onSteer,
  onEditStart,
  onEditSave,
  onEditCancel,
  onMove,
}: QueueListProps) {
  const t = useT();
  const editing = items.find((q) => q.editing) ?? null;

  // A card whose editor was open and which is no longer in the queue was sent
  // (or removed) meanwhile: its typed text has nowhere to go. Say so.
  const openId = useRef<string | null>(null);
  useEffect(() => {
    const was = openId.current;
    if (was && !items.some((q) => q.id === was)) toast.info(t("queue.gone"));
    openId.current = editing?.id ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // leaving with an editor open (another session, the chat closing) closes it:
  // a card held open for nobody would keep its session's queue from sending
  const cancelRef = useRef(onEditCancel);
  cancelRef.current = onEditCancel;
  useEffect(
    () => () => {
      if (openId.current) cancelRef.current?.(openId.current);
    },
    []
  );

  // after an editor closes, focus goes back to that card's pencil
  const pencils = useRef(new Map<string, HTMLButtonElement>());
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (refocus.current && !editing) pencils.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [editing]);

  if (!items.length) return null;
  return (
    <div className="mb-2 rounded-2xl border border-border bg-card px-2.5 py-2" data-queue>
      <div className="mb-1 px-1.5 text-caption text-muted-foreground">{t(holdLabelKey(paused, !!editing))}</div>
      {/* a long queue scrolls here instead of pushing the chat away */}
      <div role="list" className="flex max-h-56 flex-col gap-0.5 overflow-y-auto py-0.5">
        {items.map((q, i) => {
          const open = !!q.editing;
          return (
            <div
              key={q.id}
              role="listitem"
              data-queue-card={q.id}
              data-editing={open || undefined}
              className={cn(
                "group flex items-start gap-2 rounded-md px-1 py-0.5 text-body",
                open ? "bg-accent/40" : "hover:bg-accent/50 has-[:focus-visible]:bg-accent/50"
              )}
            >
              <span className="mt-[3px] w-4 shrink-0 text-center text-caption text-muted-foreground">{i + 1}</span>
              <div className="min-w-0 flex-1 py-0.5">
                {open ? (
                  <Editor
                    item={q}
                    onSave={(text) => {
                      refocus.current = q.id;
                      onEditSave?.(q.id, text);
                    }}
                    onCancel={() => {
                      refocus.current = q.id;
                      onEditCancel?.(q.id);
                    }}
                  />
                ) : (
                  <>
                    {q.text && (
                      <p className="line-clamp-2 whitespace-pre-line break-words" title={q.text}>
                        {ownWords(q.text)}
                      </p>
                    )}
                    {q.attachments.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-caption text-muted-foreground">
                        <Paperclip className="size-3" aria-hidden />
                        {t("queue.attachments", { n: q.attachments.length })}
                      </span>
                    )}
                  </>
                )}
              </div>
              {!open && (
                <div className="relative flex shrink-0 items-center">
                  {/* the way out of a paused queue stays in sight, beside the text */}
                  <span className={cn("flex items-center", !(paused && i === 0) && FLOATING)} data-queue-actions>
                  {running && onSteer && canSteerItem(q) && (
                    <button
                      type="button"
                      onClick={() => onSteer(q.id)}
                      title={t("chat.queue.steerTip")}
                      className={TEXT_BTN}
                    >
                      {t("chat.queue.steer")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onSendNow(q.id)}
                    className={TEXT_BTN}
                  >
                    {running ? t("chat.queue.sendNow") : t("chat.queue.sendNowIdle")}
                  </button>
                  </span>
                  {onEditStart && (
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) pencils.current.set(q.id, el);
                        else pencils.current.delete(q.id);
                      }}
                      onClick={() => onEditStart(q.id)}
                      aria-label={t("queue.edit")}
                      title={t("queue.edit")}
                      className={ICON}
                    >
                      <Pencil />
                    </button>
                  )}
                  {onMove && (
                    <>
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => onMove(q.id, -1)}
                        aria-label={t("queue.moveUp")}
                        title={t("queue.moveUp")}
                        className={ICON}
                      >
                        <ArrowUp />
                      </button>
                      <button
                        type="button"
                        disabled={i === items.length - 1}
                        onClick={() => onMove(q.id, 1)}
                        aria-label={t("queue.moveDown")}
                        title={t("queue.moveDown")}
                        className={ICON}
                      >
                        <ArrowDown />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemove(q.id)}
                    aria-label={t("chat.queue.remove")}
                    title={t("chat.queue.remove")}
                    className={ICON}
                  >
                    <X />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
