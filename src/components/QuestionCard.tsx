import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toastError } from "@/lib/error-text";
import { ChevronLeft, ChevronRight, MessageCircleQuestionMark, Send } from "lucide-react";
import type { StreamEvent } from "../api";
import { cn } from "@/lib/utils";
import { enterKey } from "@/lib/ime";
import { useT } from "../i18n";
import { answerOf, answersOf, parseQuestions, questionKey, takesWords, type Choice } from "@/lib/questions";
import { CARD_FOOT, CARD_HEAD, CARD_SURFACE, CARD_W, CardCount, CardHeader, PILL, StatusBadge, useCardEsc, type CardEsc } from "./AgentCard";
import { Checkbox, Radio } from "@/components/ui/checkbox";

type ApprovalEvent = Extract<StreamEvent, { type: "approval" }>;

/** The agent asks the person (Claude's AskUserQuestion on an "Ask" turn,
 *  Codex's request_user_input): each question with its options — one pick, or
 *  several — and room for their own words where the question allows them (a
 *  question without options takes words only; a secret one is typed into a
 *  password field and never shown back). Several questions go one at a time
 *  (Back / Next, a dot per question); Send goes back to the agent once every
 *  question has an answer, Skip tells it they chose not to answer. Focus
 *  moves to the card only when nothing else holds it. */
export function QuestionCard({
  e,
  onAnswer,
  onSkip,
  position,
  escRef,
}: {
  e: ApprovalEvent;
  onAnswer: (answers: Record<string, string>) => Promise<void>;
  onSkip: () => Promise<void>;
  /** several cards waiting: which one this is ("2/3") */
  position?: { at: number; of: number };
  /** what Esc in the message box does while this card waits (useCardEsc) */
  escRef?: CardEsc;
}) {
  const t = useT();
  const questions = useMemo(() => parseQuestions(e.body), [e.body]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const base = useId();
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const a = document.activeElement;
    if (document.hasFocus() && (!a || a === document.body)) box.current?.focus({ preventScroll: true });
  }, []);
  const answers = answersOf(questions, choices);
  const current = Math.min(step, Math.max(0, questions.length - 1));
  const last = current >= questions.length - 1;
  const currentAnswered = questions[current] ? answerOf(questions[current], choices[questionKey(questions[current])]) !== "" : false;
  const set = (q: string, f: (c: Choice) => Choice) =>
    setChoices((all) => ({ ...all, [q]: f(all[q] ?? { picked: [], other: "" }) }));
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
    } catch (err) {
      toastError(err);
      setBusy(false);
    }
  };
  useCardEsc(escRef, () => {
    if (!busy) void run(onSkip);
  });
  return (
    <div
      ref={box}
      role="alertdialog"
      data-inline-card
      aria-label={t("ws.question.aria")}
      aria-describedby={`${base}-q${current}`}
      tabIndex={-1}
      onKeyDown={(ev) => {
        if (ev.key === "Escape" && !busy) {
          ev.preventDefault();
          ev.stopPropagation();
          void run(onSkip);
        }
      }}
      aria-busy={busy}
      data-state={busy ? "submitting" : "pending"}
      className={cn(CARD_W, CARD_SURFACE, "outline-none focus-visible:ring-2 focus-visible:ring-ring/50")}
    >
      <div className={CARD_HEAD}>
      <CardHeader
        icon={<MessageCircleQuestionMark aria-hidden />}
        title={questions.length > 1 ? t("ws.question.many", { n: questions.length }) : t("ws.question.one")}
        badge={
            <>
              {position && <CardCount at={position.at} of={position.of} />}
              <StatusBadge busy={busy}>
                {busy ? t("ws.question.statusBusy") : t("ws.question.status")}
              </StatusBadge>
            </>
        }
      />
      {questions.map((q, qi) => {
        if (qi !== current) return null;
        const k = questionKey(q);
        const c = choices[k] ?? { picked: [], other: "" };
        const name = `${base}-${qi}`;
        const words = takesWords(q);
        return (
          <fieldset key={k} className="mt-3 min-w-0">
            <legend id={`${base}-q${qi}`} className="flex min-w-0 items-baseline gap-2 text-body">
              {q.header && (
                <span className="shrink-0 rounded bg-secondary px-1.5 py-px text-caption font-medium text-muted-foreground">
                  {/* the agent's words in its own case: their language isn't known */}
                  {q.header}
                </span>
              )}
              <span className="min-w-0 break-words font-medium">{q.question}</span>
            </legend>
            {q.multi_select && <div className="mt-0.5 text-caption text-muted-foreground">{t("ws.question.multi")}</div>}
            <div className="mt-1.5 flex flex-col gap-1">
              {q.options.map((o) => {
                const on = c.picked.includes(o.label) && (q.multi_select || !words || !c.other.trim());
                // several answers: boxes; one answer: round marks
                const Pick = q.multi_select ? Checkbox : Radio;
                return (
                  <label
                    key={o.label}
                    className={cn(
                      "flex cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-body transition-colors",
                      on ? "border-ring/60 bg-accent/40" : "border-border bg-background hover:bg-accent"
                    )}
                  >
                    <Pick
                      name={name}
                      checked={on}
                      disabled={busy}
                      onChange={() =>
                        set(k, (cur) =>
                          q.multi_select
                            ? { ...cur, picked: cur.picked.includes(o.label) ? cur.picked.filter((l) => l !== o.label) : [...cur.picked, o.label] }
                            : { picked: [o.label], other: "" }
                        )
                      }
                      className="mt-0.5"
                    />
                    <span className="min-w-0">
                      <span className="block font-medium">{o.label}</span>
                      {o.description && <span className="block text-label text-muted-foreground">{o.description}</span>}
                    </span>
                  </label>
                );
              })}
              {words && (
              <input
                type={q.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={!q.secret}
                value={c.other}
                disabled={busy}
                maxLength={2000}
                aria-label={t("ws.question.otherAria", { q: q.question })}
                placeholder={q.options.length ? t("ws.question.other") : t("ws.question.answer")}
                onChange={(ev) => set(k, (cur) => ({ picked: q.multi_select ? cur.picked : [], other: ev.target.value }))}
                onKeyDown={(ev) => {
                  if (enterKey(ev) && answers && !busy) {
                    ev.preventDefault();
                    void run(() => onAnswer(answers));
                  }
                }}
                className="h-8 rounded-lg border border-border bg-background px-2.5 text-body outline-none placeholder:text-muted-foreground kbd:focus-visible:border-foreground/30"
              />
              )}
            </div>
          </fieldset>
        );
      })}
      </div>
      <div className={CARD_FOOT}>
        {questions.length > 1 && (
          <>
            <button
              type="button"
              aria-label={t("ws.question.prev")}
              disabled={busy || current === 0}
              onClick={() => setStep(current - 1)}
              className="grid size-8 place-items-center rounded-full text-muted-foreground transition-transform hover:bg-accent hover:text-foreground active:scale-[0.97] disabled:opacity-40"
            >
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <span className="flex items-center gap-1 px-1" aria-hidden>
              {questions.map((q, i) => (
                <span
                  key={questionKey(q)}
                  className={cn(
                    "h-1.5 rounded-full transition-all duration-200",
                    i === current ? "w-4 bg-foreground" : "w-1.5 bg-muted-foreground/30"
                  )}
                />
              ))}
            </span>
            <span className="sr-only">{t("ws.question.step", { n: current + 1, m: questions.length })}</span>
          </>
        )}
        {questions.length > 1 && !last ? (
          <button
            type="button"
            disabled={busy || !currentAnswered}
            onClick={() => setStep(current + 1)}
            className={PILL.primary}
          >
            {t("ws.question.next")} <ChevronRight className="size-3.5" aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || !answers}
            onClick={() => answers && void run(() => onAnswer(answers))}
            className={PILL.primary}
          >
            <Send className="size-3.5" /> {t("ws.question.send")}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(onSkip)}
          className={PILL.quiet}
        >
          {t("ws.question.skip")}
        </button>
        <span className="ml-auto text-caption text-muted-foreground">{t("ws.question.escHint")}</span>
      </div>
    </div>
  );
}
