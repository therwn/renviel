// Settings rows of the composer group: what Enter does while a
// turn runs and how open the transcript starts (Settings → Personalization →
// Chat), and Claude's model for when the chosen one is busy (Settings → Models).
import type { ModelInfo, Settings } from "../api";
import { t, type I18nKey } from "../i18n";
import { modKey } from "@/lib/platform";
import { TRANSCRIPT_VIEWS, transcriptView } from "@/lib/transcript-view";
import { Card, GroupTitle, Row } from "./SettingsParts";
import { Segmented } from "./Segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Set = <K extends keyof Settings>(k: K, v: Settings[K]) => void;

/** Settings → Personalization → Chat */
export function ChatPrefsSection({ s, set }: { s: Settings; set: Set }) {
  const T = (k: I18nKey, v?: Record<string, string | number>) => t(s.language, k, v);
  const view = transcriptView(s.transcript_view);
  return (
    <>
      <GroupTitle>{T("composer.chat")}</GroupTitle>
      <Card>
        <Row label={T("composer.followUp")} desc={T("composer.followUpDesc", { key: modKey("") })}>
          <Segmented
            size="sm"
            label={T("composer.followUp")}
            value={s.follow_up === "steer" ? "steer" : "queue"}
            options={[
              { v: "queue", l: T("composer.followUp.queue") },
              { v: "steer", l: T("composer.followUp.steer") },
            ]}
            onChange={(v) => set("follow_up", v)}
          />
        </Row>
        <Row label={T("composer.view")} desc={T(`composer.view.${view}Desc` as I18nKey)}>
          <Select value={view} onValueChange={(v) => set("transcript_view", transcriptView(v))}>
            <SelectTrigger className="min-w-0 max-w-full" aria-label={T("composer.view")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRANSCRIPT_VIEWS.map((v) => (
                <SelectItem key={v} value={v}>
                  {T(`composer.view.${v}` as I18nKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      </Card>
    </>
  );
}

/** Settings → Models → Claude: the model Claude Code moves to when the chosen
 *  one is overloaded (`--fallback-model`, engine::claude_fallback). Picked from
 *  the account's own list; the same account goes on with it. */
export function FallbackModelRow({
  s,
  set,
  models,
}: {
  s: Settings;
  set: Set;
  /** Claude's list (null while it loads) */
  models: ModelInfo[] | null | undefined;
}) {
  const T = (k: I18nKey) => t(s.language, k);
  if (!models) return null;
  const saved = s.fallback_models?.claude ?? "";
  const pick = (v: string) => {
    const next = { ...(s.fallback_models ?? {}) };
    if (v) next.claude = v;
    else delete next.claude;
    set("fallback_models", next);
  };
  const shown = models.find((m) => m.slug === saved)?.display_name ?? (saved || T("composer.fallbackNone"));
  return (
    <Row field label={T("composer.fallback")} desc={T("composer.fallbackDesc")}>
      <Select value={saved || "__none__"} onValueChange={(v) => pick(v === "__none__" ? "" : v)}>
        <SelectTrigger className="min-w-0 max-w-full" aria-label={T("composer.fallback")} title={shown}>
          <SelectValue>
            <span className="truncate">{shown}</span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">{T("composer.fallbackNone")}</SelectItem>
          {/* a saved id the list no longer holds stays visible */}
          {saved && !models.some((m) => m.slug === saved) && <SelectItem value={saved}>{saved}</SelectItem>}
          {models.map((m) => (
            <SelectItem key={m.slug} value={m.slug}>
              {m.display_name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Row>
  );
}
