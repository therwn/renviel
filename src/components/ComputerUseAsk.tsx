// The person's answer when an agent wants to use another app (computer_use.rs):
// this turn, this session, always, or not. One question at a time; Esc / closing
// = "Don't allow" (computer use doesn't hold the global Esc while a question is
// on screen, so Esc reaches this dialog). The app's name is shown with any hiding characters made
// visible (it comes from the app itself).
import { MonitorCog } from "lucide-react";
import { useT } from "../i18n";
import { showInvisible } from "@/lib/untrusted";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PILL } from "./AgentCard";
import type { ComputerUseRequest } from "../api";
import { useEarlyKeyGuard } from "@/lib/early-keys";
import { useLast } from "@/lib/use-last";

export function ComputerUseAsk({
  request,
  sessionTitle,
  onAnswer,
}: {
  request: ComputerUseRequest | null;
  sessionTitle: string;
  onAnswer: (answer: "once" | "session" | "always" | "no") => void;
}) {
  const t = useT();
  // drawn from the last request while it fades out (lib/use-last.ts)
  const shown = useLast(request);
  const app = showInvisible(shown?.app ?? "");
  // an agent raised this: "Don't allow" starts focused and a key pressed
  // right as it opens answers nothing (lib/early-keys.ts)
  const guard = useEarlyKeyGuard(request);
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && onAnswer("no")}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="computer-use-ask"
        {...guard}
        // Esc here answers "Don't allow" and goes no further (never "stop the
        // turn"): the backend lets go of its global Esc while a question is open
        onEscapeKeyDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onAnswer("no");
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-title">
            <MonitorCog className="size-4" aria-hidden /> {t("cu.ask.title", { app })}
          </DialogTitle>
          <DialogDescription className="text-body">{t("cu.ask.lead", { app, session: sessionTitle })}</DialogDescription>
        </DialogHeader>
        <p className="font-mono text-caption text-muted-foreground">{showInvisible(request?.bundle ?? "")}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={PILL.quiet} onClick={() => onAnswer("no")} autoFocus>
            {t("cu.ask.no")}
          </button>
          <button type="button" className={PILL.soft} onClick={() => onAnswer("always")}>
            {t("cu.ask.always")}
          </button>
          <button type="button" className={PILL.soft} onClick={() => onAnswer("session")}>
            {t("cu.ask.session")}
          </button>
          <button type="button" className={PILL.primary} onClick={() => onAnswer("once")}>
            {t("cu.ask.once")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
