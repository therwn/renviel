import { useT } from "../i18n";
import { SuggestionCard } from "./Suggestion";
import { PILL } from "./AgentCard";

/** "Verify after changes" (lib/browser-verify.ts): under the latest turn that
 *  changed files, the offer of a short turn that checks the change in the
 *  in-app browser. The person turned the setting on, so the card isn't one the
 *  suggestion memory backs off from: its buttons carry no `data-outcome`. Only
 *  "Check in the browser" sends anything. */
export function BrowserVerifyCard({ onCheck, onLater }: { onCheck: () => void; onLater: () => void }) {
  const t = useT();
  return (
    <SuggestionCard
      topic="checks"
      footer={
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={onCheck} className={PILL.primary} data-testid="verify-browser-go">
            {t("verifyBrowser.go")}
          </button>
          <button type="button" onClick={onLater} className={PILL.quiet}>
            {t("verifyBrowser.later")}
          </button>
        </div>
      }
    >
      <p className="text-body leading-relaxed text-foreground">{t("verifyBrowser.lead")}</p>
    </SuggestionCard>
  );
}
