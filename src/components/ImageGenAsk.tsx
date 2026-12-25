// The question before an agent's first picture of a session (image_gen.rs):
// which account it goes through (a Codex account's plan limits),
// then This time / This session / Don't allow. Esc / closing = no.
import { ImageIcon } from "lucide-react";
import { useT } from "../i18n";
import { showInvisible } from "@/lib/untrusted";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PILL } from "./AgentCard";
import type { ImageGenRequest } from "../api";
import { useEarlyKeyGuard } from "@/lib/early-keys";
import { useLast } from "@/lib/use-last";

export function ImageGenAsk({
  request,
  sessionTitle,
  onAnswer,
}: {
  request: ImageGenRequest | null;
  sessionTitle: string;
  onAnswer: (answer: "once" | "session" | "no") => void;
}) {
  const t = useT();
  // drawn from the last request while it fades out (lib/use-last.ts)
  const shown = useLast(request);
  const vars = { session: sessionTitle, account: showInvisible(shown?.account ?? "") };
  // an agent raised this: "Don't allow" starts focused and a key pressed
  // right as it opens answers nothing (lib/early-keys.ts)
  const guard = useEarlyKeyGuard(request);
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && onAnswer("no")}>
      <DialogContent className="sm:max-w-md" data-testid="image-gen-ask" {...guard}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-title">
            <ImageIcon className="size-4" aria-hidden /> {t("img.ask.title")}
          </DialogTitle>
          <DialogDescription className="text-body">{t("img.ask.codex", vars)}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={PILL.quiet} onClick={() => onAnswer("no")} autoFocus>
            {t("img.ask.no")}
          </button>
          <button type="button" className={PILL.soft} onClick={() => onAnswer("session")}>
            {t("img.ask.session")}
          </button>
          <button type="button" className={PILL.primary} onClick={() => onAnswer("once")}>
            {t("img.ask.once")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
