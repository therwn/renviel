// The person's answer when an agent wants to act on a simulator or device
// (devices.rs `permit`): start an app and tap, swipe and type in it (that
// app); start a browser or an app that sends what is typed (that app), tap
// while one is open or when Renviel can't tell which app is in front (that
// app, this turn only: no "This session" button), type while one is open or
// when Renviel can't tell (the text shown; either answer = that text); open
// a link (the whole link shown; this turn = that link, this session = its
// site); install a package (the path shown; the answer covers the path, not
// a build). Each question names the device and how it is connected, with its
// serial, so two devices of one name read apart. This turn, this session, or
// not. One question at a time; Esc / closing =
// "Don't allow". The text comes from the agent and the device, so any hiding
// characters are made visible (lib/devices.ts `deviceAskText`).
import { Smartphone } from "lucide-react";
import { useT } from "../i18n";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PILL } from "./AgentCard";
import type { DeviceAgentRequest } from "../api";
import { useEarlyKeyGuard } from "@/lib/early-keys";
import { deviceAskText } from "@/lib/devices";
import { useLast } from "@/lib/use-last";

export function DeviceAsk({
  request,
  sessionTitle,
  onAnswer,
}: {
  request: DeviceAgentRequest | null;
  sessionTitle: string;
  onAnswer: (answer: "once" | "session" | "no") => void;
}) {
  const t = useT();
  // drawn from the last request while it fades out (lib/use-last.ts)
  const shown = useLast(request);
  const text = shown ? deviceAskText(shown, sessionTitle, t) : { title: "", lead: "", detail: "", which: "" };
  // an agent raised this: "Don't allow" starts focused and a key pressed
  // right as it opens answers nothing (lib/early-keys.ts)
  const guard = useEarlyKeyGuard(request);
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && onAnswer("no")}>
      <DialogContent className="sm:max-w-md" data-testid="device-ask" {...guard}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-title">
            <Smartphone className="size-4" aria-hidden /> {text.title}
          </DialogTitle>
          <DialogDescription className="text-body">{text.lead}</DialogDescription>
        </DialogHeader>
        {text.which && (
          <p className="break-all text-caption text-muted-foreground" data-testid="device-ask-which">
            {text.which}
          </p>
        )}
        {text.detail && (
          <p className="max-h-40 overflow-y-auto break-all rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-caption" data-testid="device-ask-detail">
            {text.detail}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" className={PILL.quiet} onClick={() => onAnswer("no")} autoFocus>
            {t("dev.ask.no")}
          </button>
          {shown?.whole_session !== false && (
            <button type="button" className={PILL.soft} onClick={() => onAnswer("session")}>
              {t("dev.ask.session")}
            </button>
          )}
          <button type="button" className={PILL.primary} onClick={() => onAnswer("once")}>
            {t("dev.ask.once")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
