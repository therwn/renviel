import { currentLang, useT } from "../i18n";
import { recapLine, type Recap } from "@/lib/recap";
import { SuggestionCard } from "./Suggestion";
import { PILL } from "./AgentCard";

/** "While you were away": one line saying what happened in the session since
 *  the person last had it on screen (lib/recap.ts), with Show (the first row
 *  written since) and Dismiss. The person's own avatar brings it (Suggestion.tsx). Nothing
 *  here sends or changes anything. */
export function RecapCard({ recap, onShow, onDismiss }: { recap: Recap; onShow?: () => void; onDismiss: () => void }) {
  const t = useT();
  // the parts are written for the middle of the line; the first one starts it
  const line = recapLine(recap, t);
  return (
    <SuggestionCard
      topic="reminders"
      footer={
        <div className="flex flex-wrap items-center gap-1.5">
          {onShow && (
            <button type="button" data-outcome="accepted" onClick={onShow} className={PILL.primary}>
              {t("recap.show")}
            </button>
          )}
          <button type="button" data-outcome="dismissed" onClick={onDismiss} className={PILL.quiet}>
            {t("recap.dismiss")}
          </button>
        </div>
      }
    >
      <p className="text-body leading-relaxed text-foreground" data-testid="recap-line">
        {line.charAt(0).toLocaleUpperCase(currentLang()) + line.slice(1)}
      </p>
    </SuggestionCard>
  );
}
