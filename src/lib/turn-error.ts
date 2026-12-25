import type { I18nKey } from "../i18n";

/** What main.rs `spawn_failure` stores when a turn couldn't start because its
 *  folder is gone: these words, then the path. */
const FOLDER_GONE = "The folder isn't there any more: ";

/** grok_stream.rs `NEEDS_APPROVAL` */
const GROK_APPROVAL = "Grok Build stopped at a step that needs approval.";
/** grok_stream.rs `HOOK_NEEDS_APPROVAL` */
const GROK_HOOK = "Grok Build stopped: a hook or rule you set up asks for approval";

/** engine.rs `opencode_needs_approval`: these words, then the step on its own line */
const OPENCODE_APPROVAL = "OpenCode stopped at a step that needs approval.";

/** A turn's error as the person reads it: the ones Renviel itself wrote in
 *  the UI's language, a CLI's own output as it is. */
export function turnErrorText(text: string, t: (key: I18nKey, vars?: Record<string, string | number>) => string): string {
  if (text.startsWith(FOLDER_GONE)) return t("chat.error.folderGone", { path: text.slice(FOLDER_GONE.length) });
  if (text.startsWith(GROK_APPROVAL)) return t("chat.error.grokApproval");
  if (text.startsWith(GROK_HOOK)) return t("chat.error.grokHook");
  if (text.startsWith(OPENCODE_APPROVAL)) {
    const [said = "", ...step] = text.split("\n");
    return [t(said.includes("Plan mode") ? "chat.error.opencodePlan" : "chat.error.opencodeApproval"), ...step].join("\n");
  }
  // (what the CLI printed stays under it)
  return NO_COPILOT.test(text) ? `${t("chat.error.noCopilot")}\n${text}` : text;
}

/** Copilot's answer to a GitHub account it isn't on for (1.0.x, 2026-12-24) */
const NO_COPILOT = /^Your Copilot CLI policy setting may be preventing access/;

/** the page where the person can do something about it */
export const turnErrorPage = (text: string): string | null => (NO_COPILOT.test(text) ? "https://github.com/settings/copilot" : null);
