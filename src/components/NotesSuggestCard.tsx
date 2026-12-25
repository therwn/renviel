import { useT } from "../i18n";
import { SuggestionCard } from "./Suggestion";
import { PILL } from "./AgentCard";

/** "Suggest notes from this session" (lib/suggest-notes.ts), offered once by
 *  the person's own avatar in a long session that went quiet. Only "Suggest
 *  notes" sends anything (one turn in the session, on its own account and
 *  model). "Not now" counts toward the back-off (`data-outcome`), "Don't
 *  suggest this again" turns this kind off (Settings → Avatars →
 *  Suggestions turns it back on). */
export function NotesSuggestCard({ onSuggest, onLater, onNever }: { onSuggest: () => void; onLater: () => void; onNever: () => void }) {
  const t = useT();
  return (
    <SuggestionCard
      topic="notes"
      footer={
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" data-outcome="accepted" onClick={onSuggest} className={PILL.primary} data-testid="notes-suggest-go">
            {t("notes.go")}
          </button>
          <button type="button" data-outcome="dismissed" onClick={onLater} className={PILL.quiet}>
            {t("notes.later")}
          </button>
          <button type="button" onClick={onNever} className={PILL.quiet} data-testid="notes-suggest-never">
            {t("notes.never")}
          </button>
        </div>
      }
    >
      <p className="text-body leading-relaxed text-foreground">{t("notes.lead")}</p>
    </SuggestionCard>
  );
}
