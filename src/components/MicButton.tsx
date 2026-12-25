import { Mic } from "lucide-react";
import { useT } from "../i18n";
import type { Dictation } from "@/hooks/useDictation";
import { cn } from "@/lib/utils";
import { ROUND_BUTTON } from "./ComposerFrame";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

/** The microphone beside Send, in the chat's message box and the start view's:
 *  a button of its own whatever is typed, a red dot only while it listens. */
export function MicButton({ dictation: d, className }: { dictation: Dictation; className?: string }) {
  const t = useT();
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-testid="mic"
            className={cn(ROUND_BUTTON, d.listening && "bg-accent text-foreground", className)}
            onClick={d.toggle}
            disabled={!d.can}
            aria-label={d.listening ? t("chat.dictation.stop") : t("chat.dictation.start")}
            aria-pressed={d.listening}
          >
            <span className="relative">
              <Mic className="size-4" />
              {d.listening && (
                <span className="absolute -right-0.5 -top-0.5 size-1.5 animate-pulse rounded-full bg-destructive" />
              )}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{t(d.label)}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
