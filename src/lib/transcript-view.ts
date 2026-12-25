// The transcript's view modes (Normal / Thinking / Verbose / Answers, the
// last hiding the tools' steps): how much of a turn's work is drawn open. Settings
// `transcript_view`, switched from the chat header. Cards (approvals,
// questions, the usage limit…), errors, plans and answers show in every mode.
import type { TranscriptView } from "../api";

export const TRANSCRIPT_VIEWS: readonly TranscriptView[] = ["normal", "thinking", "verbose", "answers"];

/** a stored value, or the default for anything else */
export function transcriptView(v: unknown): TranscriptView {
  return TRANSCRIPT_VIEWS.includes(v as TranscriptView) ? (v as TranscriptView) : "normal";
}

export interface ViewOpenness {
  /** a turn's thinking starts open */
  thinking: boolean;
  /** a turn's steps line starts open */
  steps: boolean;
  /** the steps aren't drawn at all (the agent's visuals still are) */
  hideSteps: boolean;
}

/** How a mode opens the rows it draws. A row the person opened or closed
 *  keeps that, whatever the mode. */
export function viewOpenness(v: unknown): ViewOpenness {
  switch (transcriptView(v)) {
    case "thinking":
      return { thinking: true, steps: false, hideSteps: false };
    case "verbose":
      return { thinking: true, steps: true, hideSteps: false };
    case "answers":
      return { thinking: false, steps: false, hideSteps: true };
    default:
      return { thinking: false, steps: false, hideSteps: false };
  }
}
