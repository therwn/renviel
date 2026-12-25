import type { ComponentProps } from "react";
import { ArrowUp, Loader2, Square } from "lucide-react";
import { cn } from "@/lib/utils";

/** The message box, in the chat and on the start view (owner, 2026-12-22): one
 *  frame with the text across it and + under the text's start, the mic and
 *  Send at its right end; what the message goes with (mode, folder, model,
 *  context) on a quiet line under the frame.
 *  Concentric: 24 px less the 1 px stroke and the 8 px gap = a round 28 px
 *  button's own corner (docs/agents/ui-chrome.md). */
export const COMPOSER_FRAME = "rounded-3xl border border-border bg-card shadow-sm";
/** the buttons' row inside it: +'s cross starts where the text does (16 px) */
export const COMPOSER_ROW = "flex w-full items-center gap-1 px-2 pb-2 pt-0";
export const COMPOSER_TEXT = "px-4 pb-1.5 pt-3 text-body";
/** the line under it: its first icon under the text, the ring under Send */
export const COMPOSER_LINE = "mt-1 flex flex-wrap items-start gap-x-0.5 gap-y-0.5 pl-2.5 pr-[11px]";
/** its left side stays one row, a long folder or branch name is cut; with
 *  `more` chips (web search, extra folders) it may take a second one */
export const LINE_LEFT = "flex min-w-0 flex-[1_1_11rem] items-center gap-0.5";
/** a choice on that line */
export const LINE_CHIP =
  "flex h-7 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 data-[state=open]:bg-accent data-[state=open]:text-foreground";
/** a quiet round button in the frame (+, the mic, add to the queue) */
export const ROUND_BUTTON =
  "grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 data-[state=open]:bg-accent data-[state=open]:text-foreground";

export type SendState = "send" | "stop" | "stopping";

/** Send and Stop are ONE button in two states: the same circle in the text's
 *  own ink, only the sign in it changes. Grey while there is nothing to send
 *  (`quiet`: the start view's still works then, it opens an empty session). */
export function SendButton({ state, quiet, className, ...props }: { state: SendState; quiet?: boolean } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-send-state={state}
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-full bg-foreground text-background transition-[transform,background-color,color] hover:bg-foreground/85 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:bg-secondary disabled:text-muted-foreground disabled:active:scale-100",
        quiet && "bg-secondary text-muted-foreground hover:bg-accent hover:text-foreground",
        className
      )}
      {...props}
    >
      {/* keyed: each sign arrives with the swap animation */}
      {state === "send" ? (
        <ArrowUp key="send" className="send-swap size-4" aria-hidden />
      ) : state === "stop" ? (
        <Square key="stop" className="send-swap size-2.5 fill-current" strokeWidth={4} aria-hidden />
      ) : (
        <Loader2 key="stopping" className="send-swap size-4 animate-spin" aria-hidden />
      )}
    </button>
  );
}
