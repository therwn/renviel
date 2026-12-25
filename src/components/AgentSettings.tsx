// Settings → Avatars → Suggestions (owner, 2026-12-02: one voice, no cast of
// characters). One switch
// for every optional suggestion, then each kind with what Renviel learned
// about it (lib/agent-memory.ts) — quiet for a while, turned off, the compact
// line — its own switch ("Don't suggest this again" from the other side) and
// Forget. What guards something (a permission, a limit, a folder's trust)
// always shows and is not listed.
import { useEffect, useState } from "react";
import { OPTIONAL_TOPICS, type SuggestTopic } from "@/lib/agents";
import { facts, forget, onMemory, recordOf, setNever, setSuggestionsOn, suggestionsOn, type Fact } from "@/lib/agent-memory";
import { currentLang, type I18nKey } from "../i18n";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "./AgentAvatar";
import { Card, GroupTitle, Row, Switch } from "./SettingsParts";
import { Input } from "@/components/ui/input";
import { DEFAULT_NAME, MY_SHAPES, faceOf, loadLook, onMyAvatar, saveLook, type MyLook } from "@/lib/my-avatar";
import { faceInk } from "@/lib/agents";
import { AvatarColours, type Colour } from "./AvatarColour";
import { useMyLook } from "./MyAvatar";
import { noticeOn, onBrief, setNoticeOn } from "@/lib/brief";

type T = (k: I18nKey, v?: Record<string, string | number>) => string;

function factLine(f: Fact, T: T): string {
  switch (f.kind) {
    case "quiet":
      return T("sugg.state.quiet", { time: new Intl.DateTimeFormat(currentLang(), { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(f.until) });
    case "never":
      return T("sugg.state.never");
    case "compact":
      return T("sugg.state.compact", { pct: f.at });
  }
}

/** Settings → Notifications → "Daily brief when you come back" (lib/brief.ts):
 *  off by default, kept on this computer and saved at once, like the
 *  suggestion switches below */
export function BriefNoticeRow({ T }: { T: T }) {
  const [on, setOn] = useState(noticeOn);
  useEffect(() => onBrief(() => setOn(noticeOn())), []);
  return (
    <Row label={T("brief.notify")} desc={T("brief.notifyDesc")}>
      <Switch label={T("brief.notify")} checked={on} onChange={setNoticeOn} />
    </Row>
  );
}

export function SuggestionsSection({ T }: { T: T }) {
  const [, tick] = useState(0);
  useEffect(() => onMemory(() => tick((x) => x + 1)), []);
  const look = useMyLook();
  const on = suggestionsOn();
  const name = look.name.trim() || DEFAULT_NAME;
  return (
    <>
      <GroupTitle>{T("sugg.title")}</GroupTitle>
      <Card>
        <Row label={T("sugg.on", { name })} desc={T("sugg.onDesc")}>
          <Switch label={T("sugg.on", { name })} checked={on} onChange={setSuggestionsOn} />
        </Row>
        <div className={cn("transition-opacity", !on && "pointer-events-none opacity-50")} data-testid="suggestion-kinds" aria-disabled={!on}>
          {OPTIONAL_TOPICS.map((topic: SuggestTopic) => {
            const rec = recordOf(topic);
            const fs = facts(rec, Date.now(), topic);
            const known = rec.shown + rec.accepted + rec.dismissed > 0 || rec.never;
            return (
              <div key={topic} className="flex items-start gap-3 border-t border-border px-3.5 py-2.5" data-suggestion-kind={topic}>
                <div className="min-w-0 flex-1">
                  <div className="text-body font-medium">{T(`sugg.topic.${topic}` as I18nKey)}</div>
                  <div className="mt-0.5 text-label text-muted-foreground">{T(`sugg.what.${topic}` as I18nKey)}</div>
                  {fs.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {fs.map((f) => (
                        <span key={f.kind} className="rounded-md bg-secondary px-2 py-0.5 text-caption">
                          {factLine(f, T)}
                        </span>
                      ))}
                      {known && (
                        <button type="button" className="rounded-md px-2 py-0.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => forget(topic)}>
                          {T("sugg.forget")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <Switch label={T(`sugg.topic.${topic}` as I18nKey)} checked={!rec.never} onChange={(v) => setNever(topic, !v)} />
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
          <p className="min-w-0 flex-1 text-caption text-muted-foreground">{T("sugg.how")}</p>
          <button type="button" className="h-7 shrink-0 rounded-md border border-border px-2.5 text-label hover:bg-accent" onClick={() => forget()} data-testid="suggestions-forget">
            {T("sugg.forgetAll")}
          </button>
        </div>
      </Card>
    </>
  );
}

/** Settings → Avatars → "Your avatar" (owner, 2026-11-30; laid out again
 *  2026-12-01: no intro or row of states, the chosen face large). A stage
 *  with the face as it is now, big, its name under it and the switch that
 *  shows it on its corner; beside it the name, the shape and the colour. Then
 *  how it behaves, and what it learned, each forgettable. */
export function MyAvatarSection({ T }: { T: T }) {
  const look = useMyLook();
  // from the store, not this render: two quick changes both stay
  const set = (p: Partial<MyLook>) => saveLook({ ...loadLook(), ...p });
  const [, tick] = useState(0);
  useEffect(() => onMyAvatar(() => tick((x) => x + 1)), []);
  // the custom colour while its sliders move: the stage follows it at once
  const [preview, setPreview] = useState<Colour | null>(null);
  const shown = { ...look, ...(preview ?? {}) };
  const face = faceOf(shown);
  const ink = faceInk(face);
  const name = look.name.trim() || DEFAULT_NAME;
  // owner, 2026-12-02: the face larger, the settings tighter — one card: the
  // stage, what makes the face beside it, Motion along its foot
  return (
    <>
      <GroupTitle>{T("myav.title")}</GroupTitle>
      <div data-testid="my-avatar-settings" className="@container overflow-hidden rounded-xl border border-border bg-secondary/30">
        {/* side by side when the card has room (not the window: the session
            list can take it): 640 px leaves the column the twelve bright
            swatches' 354 px in one row; stacked below that */}
        <div className="grid @min-[640px]:grid-cols-[248px_1fr]">
          {/* the stage: the face as it is, large; hidden, it fades */}
          <div
            className="my-stage relative flex min-h-[264px] flex-col items-center justify-center gap-2 border-b border-border px-5 pb-5 pt-9 @min-[640px]:border-b-0 @min-[640px]:border-r"
            style={{ "--c": ink["--c"], "--c-light": ink["--c-light"] } as React.CSSProperties}
            data-testid="my-avatar-stage"
          >
            <label className="absolute left-3 top-3 flex cursor-pointer items-center gap-2 text-caption font-medium text-muted-foreground" title={T("myav.showDesc")}>
              <Switch label={T("myav.show")} checked={look.on} onChange={(v) => set({ on: v })} />
              {T("myav.show")}
            </label>
            <div className={cn("transition-opacity duration-300", !look.on && "opacity-35")}>
              <AgentAvatar face={face} size={144} watch still={look.still} />
            </div>
            <div className="text-center">
              <div className="text-title font-semibold tracking-tight">{name}</div>
              <div className="mt-0.5 text-caption text-muted-foreground">{look.on ? T("myav.where") : T("myav.hidden")}</div>
            </div>
          </div>
          {/* what makes the face */}
          <div className="flex min-w-0 flex-col gap-3 p-4">
            <div>
              <div className="text-label font-medium text-muted-foreground">{T("myav.name")}</div>
              <Input
                className="mt-1.5 h-8"
                value={look.name}
                placeholder={DEFAULT_NAME}
                maxLength={24}
                aria-label={T("myav.name")}
                data-testid="my-avatar-name"
                onChange={(e) => set({ name: e.target.value })}
              />
            </div>
            <div>
              <div className="text-label font-medium text-muted-foreground">{T("myav.shape")}</div>
              {/* sixteen, two rows of eight */}
              <div className="mt-1.5 grid grid-cols-8 gap-1" role="radiogroup" aria-label={T("myav.shape")} data-testid="my-avatar-shapes">
                {MY_SHAPES.map((sh, i) => (
                  <button
                    key={sh}
                    type="button"
                    role="radio"
                    aria-checked={look.shape === sh}
                    // one Tab stop, arrows choose (like the colours below):
                    // ←/→ the next, ↑/↓ the row above or below, Home/End
                    tabIndex={look.shape === sh ? 0 : -1}
                    onKeyDown={(e) => {
                      const n = MY_SHAPES.length;
                      const to =
                        e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "ArrowDown" ? (i + 8) % n : e.key === "ArrowUp" ? (i - 8 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
                      if (to < 0) return;
                      e.preventDefault();
                      set({ shape: MY_SHAPES[to] });
                      (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
                    }}
                    aria-label={T(`myav.shape.${sh}` as I18nKey)}
                    title={T(`myav.shape.${sh}` as I18nKey)}
                    onClick={() => set({ shape: sh })}
                    data-shape={sh}
                    // chosen / hovered by an edge, not a fill: a face reads at 3:1
                    // on the page's surfaces, not on an accent tile (lib/agents.ts)
                    className={cn(
                      "grid h-9 place-items-center rounded-md transition-shadow hover:shadow-[inset_0_0_0_1px_var(--border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      look.shape === sh && "shadow-[inset_0_0_0_1.5px_var(--foreground)] hover:shadow-[inset_0_0_0_1.5px_var(--foreground)]"
                    )}
                  >
                    <AgentAvatar face={faceOf({ shape: sh, hue: shown.hue, sat: shown.sat })} size={22} watch={false} still />
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="text-label font-medium text-muted-foreground">{T("myav.color")}</div>
              <div className="mt-1.5">
                <AvatarColours value={{ hue: shown.hue, sat: shown.sat }} shape={look.shape} onPreview={setPreview} onChange={(c) => set(c)} />
              </div>
            </div>
          </div>
        </div>
        {/* Motion, along the card's foot (it had a card of its own) */}
        <div className="border-t border-border">
          <Row label={T("myav.motion")} desc={T("myav.motionDesc")}>
            <Switch label={T("myav.motion")} checked={!look.still} onChange={(v) => set({ still: !v })} />
          </Row>
        </div>
      </div>
    </>
  );
}
