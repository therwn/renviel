/** One question an agent asks the person (model.rs AgentQuestion): it rides
 *  in an approval card of kind "question", as JSON in `body`. Claude's
 *  questions have no id (the answer goes back under the text); Codex's do. */
export interface AgentQuestion {
  /** the CLI's own id (Codex); the answer goes back under it */
  id?: string;
  question: string;
  header: string;
  multi_select: boolean;
  options: { label: string; description: string }[];
  /** room for the person's own words besides the options (a question
   *  without options is always answered in words) */
  allow_other: boolean;
  /** the answer is a secret: a password field, never shown back */
  secret: boolean;
}

/** The key one question's answer goes back under: its id, else its text. */
export function questionKey(q: AgentQuestion): string {
  return q.id ?? q.question;
}

/** Whether the question takes the person's own words. */
export function takesWords(q: AgentQuestion): boolean {
  return q.allow_other || q.options.length === 0;
}

/** The questions of a "question" card (an unreadable body = none). */
export function parseQuestions(body: string | null | undefined): AgentQuestion[] {
  if (!body) return [];
  try {
    const v = JSON.parse(body);
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    return v
      .filter((q) => q && typeof q.question === "string" && q.question.trim())
      .map((q) => ({
        ...(typeof q.id === "string" && q.id ? { id: q.id } : {}),
        question: q.question,
        header: typeof q.header === "string" ? q.header : "",
        multi_select: q.multi_select === true,
        options: Array.isArray(q.options)
          ? q.options
              .filter((o: unknown) => o && typeof (o as { label?: unknown }).label === "string")
              .map((o: { label: string; description?: unknown }) => ({
                label: o.label,
                description: typeof o.description === "string" ? o.description : "",
              }))
          : [],
        // older bodies (Claude's) carry neither: words allowed, nothing secret
        allow_other: q.allow_other !== false,
        secret: q.secret === true,
      }))
      .filter((q) => {
        // two questions under one key would share an answer: the first counts
        const k = questionKey(q);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
  } catch {
    return [];
  }
}

/** What the person picked or typed for one question. */
export interface Choice {
  picked: string[];
  /** "Other": their own words (used when non-empty) */
  other: string;
}

/** One question's answer: their own words when given (alone, or after the
 *  picked options of a multiple choice), else the picked labels joined with
 *  ", " (what Claude Code's own picker sends). Words are ignored where the
 *  question takes none. Empty = not answered. */
export function answerOf(q: AgentQuestion, c: Choice | undefined): string {
  if (!c) return "";
  const other = takesWords(q) ? c.other.trim() : "";
  const picked = q.options.map((o) => o.label).filter((l) => c.picked.includes(l));
  if (q.multi_select) return [...picked, ...(other ? [other] : [])].join(", ");
  return other || picked[0] || "";
}

/** question key → answer, for every question; null while one is unanswered. */
export function answersOf(qs: AgentQuestion[], choices: Record<string, Choice>): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const q of qs) {
    const k = questionKey(q);
    const a = answerOf(q, choices[k]);
    if (!a) return null;
    out[k] = a;
  }
  return out;
}
