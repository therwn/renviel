/**
 * Local-first i18n (English + Turkish). `settings.language` holds "system" | "en" | "tr";
 * "system" resolves from navigator.language. Strings are migrated
 * incrementally — surfaces that haven't been converted fall back to English
 * literals, so a partial migration never renders keys or blanks.
 */
export type Lang = "en" | "tr";

/** English only for now (2026-12-25): no language is offered, and a stored or
 *  the computer's own Turkish shows in English. The Turkish texts stay and are
 *  tested (hence on in the tests); english-only.test.ts names everything to
 *  turn on with this. */
export const LANG_CHOICE = { on: import.meta.env.MODE === "test" };

export function resolveLang(language?: string | null): Lang {
  if (!LANG_CHOICE.on) return "en";
  if (language === "en" || language === "tr") return language;
  // "system" (or unset) follows the OS/browser locale
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return nav?.toLowerCase().startsWith("tr") ? "tr" : "en";
}

import { settings } from "./locales/settings";
import { chat } from "./locales/chat";
import { shell } from "./locales/shell";
import { app } from "./locales/app";
import { code } from "./locales/code";
import { workspace } from "./locales/workspace";
import { accountsDepth } from "./locales/accounts-depth";
import { attentionQueue } from "./locales/attention-queue";
import { automations } from "./locales/automations";
import { overview } from "./locales/overview";
import { devices } from "./locales/devices";
import { prInbox } from "./locales/pr-inbox";
import { viewers } from "./locales/viewers";
import { capture } from "./locales/capture";
import { subagents } from "./locales/subagents";
import { split } from "./locales/split";
import { sessionMenu } from "./locales/session-menu";
import { computer } from "./locales/computer";
import { imagegen } from "./locales/imagegen";
import { chatBlocks } from "./locales/chat-blocks";
import { claudeSteer } from "./locales/claude-steer";
import { pi } from "./locales/pi";
import { signIn } from "./locales/sign-in";
import { antigravity } from "./locales/antigravity";
import { issueQueue } from "./locales/issue-queue";
import { multiFolder } from "./locales/multi-folder";
import { multiRepo } from "./locales/multi-repo";
import { pick } from "./locales/pick";
import { browserDevtools } from "./locales/browser-devtools";
import { sessionWindow } from "./locales/session-window";
import { verify } from "./locales/verify";
import { customize } from "./locales/customize";
import { island } from "./locales/island";
import { diffReview } from "./locales/diff-review";
import { worktreeOptions } from "./locales/worktree-options";
import { cliUpdates } from "./locales/cli-updates";
import { rewind } from "./locales/rewind";
import { agentTools } from "./locales/agent-tools";
import { gitStage } from "./locales/git-stage";
import { allDiffs } from "./locales/all-diffs";
import { attentionNav } from "./locales/attention-nav";
import { answers } from "./locales/answers";
import { composer } from "./locales/composer";
import { automationReview } from "./locales/automation-review";
import { ring } from "./locales/ring";
import { start } from "./locales/start";
import { brief } from "./locales/brief";
import { budgets } from "./locales/budgets";
import { createContext, useCallback, useContext } from "react";

// one flat dictionary per language, assembled from per-area locale files so
// surfaces can be translated independently without editing one giant file
export const dict = {
  en: {
    ...settings.en, ...chat.en, ...shell.en, ...app.en, ...code.en, ...workspace.en,
    ...accountsDepth.en,
    ...attentionQueue.en,
    ...automations.en,
    ...overview.en,
    ...devices.en,
    ...prInbox.en,
    ...viewers.en,
    ...capture.en,
    ...subagents.en,
    ...split.en,
    ...sessionMenu.en,
    ...computer.en,
    ...imagegen.en,
    ...chatBlocks.en,
    ...claudeSteer.en,
    ...pi.en,
    ...signIn.en,
    ...antigravity.en,
    ...issueQueue.en,
    ...multiFolder.en,
    ...multiRepo.en,
    ...pick.en,
    ...browserDevtools.en,
    ...sessionWindow.en,
    ...verify.en,
    ...customize.en,
    ...island.en,
    ...diffReview.en,
    ...worktreeOptions.en,
    ...cliUpdates.en,
    ...rewind.en,
    ...agentTools.en,
    ...gitStage.en,
    ...allDiffs.en,
    ...answers.en,
    ...attentionNav.en,
    ...composer.en,
    ...automationReview.en,
    ...ring.en,
    ...start.en,
    ...brief.en,
    ...budgets.en,
  },
  tr: {
    ...settings.tr, ...chat.tr, ...shell.tr, ...app.tr, ...code.tr, ...workspace.tr,
    ...accountsDepth.tr,
    ...attentionQueue.tr,
    ...automations.tr,
    ...overview.tr,
    ...devices.tr,
    ...prInbox.tr,
    ...viewers.tr,
    ...capture.tr,
    ...subagents.tr,
    ...split.tr,
    ...sessionMenu.tr,
    ...computer.tr,
    ...imagegen.tr,
    ...chatBlocks.tr,
    ...claudeSteer.tr,
    ...pi.tr,
    ...signIn.tr,
    ...antigravity.tr,
    ...issueQueue.tr,
    ...multiFolder.tr,
    ...multiRepo.tr,
    ...pick.tr,
    ...browserDevtools.tr,
    ...sessionWindow.tr,
    ...verify.tr,
    ...customize.tr,
    ...island.tr,
    ...diffReview.tr,
    ...worktreeOptions.tr,
    ...cliUpdates.tr,
    ...rewind.tr,
    ...agentTools.tr,
    ...gitStage.tr,
    ...allDiffs.tr,
    ...answers.tr,
    ...attentionNav.tr,
    ...composer.tr,
    ...automationReview.tr,
    ...ring.tr,
    ...start.tr,
    ...brief.tr,
    ...budgets.tr,
  },
} as const;

export type I18nKey = keyof typeof dict.en;

/** translate `key` for `language`, interpolating {vars} */
export function t(
  language: string | undefined | null,
  key: I18nKey,
  vars?: Record<string, string | number>,
): string {
  const s: string =
    (dict[resolveLang(language)] as Record<string, string>)[key] ??
    dict.en[key] ??
    key;
  if (!vars) return s;
  // one pass over the template: a filled-in value (a command line, a goal the
  // CLI wrote) is never scanned again, so a "{reason}" inside it stays as is
  return s.replace(/\{(\w+)\}/g, (m, k: string) =>
    Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m,
  );
}

/** the app-wide language setting ("system" | "en" | "tr"), provided by App */
export const LangContext = createContext<string | null | undefined>("system");

/** component-side translator bound to the current language:
 *  `const t = useT(); t("chat.send")` */
export function useT() {
  const lang = useContext(LangContext);
  return useCallback(
    (key: I18nKey, vars?: Record<string, string | number>) => t(lang, key, vars),
    [lang]
  );
}

/** current language for the active locale — also for non-React code
 *  (toasts, helpers). Kept in sync by App via `setCurrentLanguage`. */
let current: string | null | undefined = "system";
export function setCurrentLanguage(language: string | null | undefined) {
  current = language;
  if (typeof document !== "undefined") document.documentElement.lang = resolveLang(language);
}
/** resolved current language ("en" | "tr") */
export function currentLang(): Lang {
  return resolveLang(current);
}
/** translate with the current app language (non-React call sites) */
export function tt(key: I18nKey, vars?: Record<string, string | number>): string {
  return t(current, key, vars);
}
