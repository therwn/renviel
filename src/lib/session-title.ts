import { tt, type I18nKey } from "../i18n";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** The titles the backend gives a session it can't name yet (main.rs
 *  `new_session`, `auto_title` for a message with no words, an imported
 *  session without a title). They are stored in English, the backend's
 *  sentinel for "name me from the first message", and shown in the UI's
 *  language here. */
export const NEW_SESSION_TITLE = "New session";
export const IMPORTED_SESSION_TITLE = "Imported session";

/** What a session's title shows: its own title, or for an untitled or
 *  still-unnamed session the words of the UI's language. */
export function sessionTitle(title: string | null | undefined, t: T = tt): string {
  const s = (title ?? "").trim();
  if (!s) return t("sidebar.untitled");
  if (s === NEW_SESSION_TITLE) return t("session.title.new");
  if (s === IMPORTED_SESSION_TITLE) return t("session.title.imported");
  return title as string;
}

/** The title beside a fork's own icon (`ForkMark`): without the ⑂ a fork is
 *  named with, which was the first thing a narrow row cut off. */
export const forkTitle = (s: { title?: string | null; forked_from?: string | null }, t: T = tt): string =>
  s.forked_from ? sessionTitle((s.title ?? "").replace(/(\s*⑂)+\s*$/, ""), t) : sessionTitle(s.title, t);
