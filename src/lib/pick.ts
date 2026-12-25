// An element picked in the in-app browser (the toolbar's Pick button: the
// script in pick-script.ts, read back by browser.rs `browser_pick`) → a short
// block for the open session's message.
//
// Everything in it is the PAGE's text: the picker runs in the page's own
// world, so the page can read its token and send whatever it likes. So the
// block is cleaned and capped here as well, and it only ever fills the
// composer (lib/drafts addToDraft): the person reads it, adds a note and
// sends it, nothing goes to an agent by itself.
import { tt, type I18nKey } from "../i18n";
import { stripInvisible } from "./untrusted";

type Tr = (key: I18nKey, vars?: Record<string, string | number>) => string;

export interface PickStyle {
  name: string;
  value: string;
}

/** browser.rs `PickedElement` */
export interface PickedElement {
  /** the pane's address without userinfo, query or fragment; "" when not http(s) */
  url: string;
  selector: string;
  tag: string;
  text: string;
  html: string;
  styles: PickStyle[];
  width: number;
  height: number;
}

/** Caps in characters, the same as browser.rs's `PICK_MAX_*` (a test keeps
 *  them in step). */
export const PICK_MAX = {
  url: 2000,
  selector: 500,
  tag: 40,
  text: 300,
  html: 3000,
  style: 120,
} as const;

/** At most `max` characters (code points, as Rust counts them), a cut marked
 *  with an ellipsis. */
function cap(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** The page's text on one line: no invisible characters, whitespace
 *  collapsed, capped. */
function line(s: unknown, max: number): string {
  return cap(stripInvisible(String(s ?? "")).replace(/\s+/g, " ").trim(), max);
}

/** The page's address again without userinfo, query or fragment (browser.rs
 *  already dropped them: this holds even if it didn't). */
function pageUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return line(u.origin + u.pathname, PICK_MAX.url);
  } catch {
    return "";
  }
}

/** A fence longer than any run of backticks in `text` (CommonMark), so the
 *  page's markup can't close the block early. */
function fenced(text: string, lang: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

const px = (n: number) => (Number.isFinite(n) ? Math.round(Math.min(Math.max(n, 0), 1_000_000)) : 0);

/** The block for the composer: where the element is, its selector, size,
 *  text and styles, then its markup in a fenced block. It ends with a line
 *  break, so what the person types next starts below the fence. */
export function pickPrompt(el: PickedElement, tr: Tr = tt): string {
  const url = pageUrl(el.url);
  const selector = line(el.selector, PICK_MAX.selector);
  const text = line(el.text, PICK_MAX.text);
  const styles = (el.styles ?? [])
    .map((s) => ({ name: line(s.name, 40), value: line(s.value, PICK_MAX.style) }))
    .filter((s) => /^[a-z-]+$/.test(s.name) && s.value)
    .map((s) => `${s.name}: ${s.value}`)
    .join("; ");
  const html = line(el.html, PICK_MAX.html);
  const items = [
    selector && `- ${tr("pick.prompt.selector")}: ${selector}`,
    `- ${tr("pick.prompt.size")}: ${px(el.width)} × ${px(el.height)} px`,
    text && `- ${tr("pick.prompt.text")}: "${text}"`,
    styles && `- ${tr("pick.prompt.styles")}: ${styles}`,
  ].filter(Boolean);
  const head = url ? tr("pick.prompt.head", { url }) : tr("pick.prompt.headNoUrl");
  const parts = [`${head}\n${items.join("\n")}`];
  if (html) parts.push(fenced(html, "html"));
  return `${parts.join("\n\n")}\n`;
}

/** What a failed arming says (browser.rs answers `pick:unavailable` for a
 *  page that takes no script right now). */
export function pickErrorText(e: unknown, tr: Tr = tt): string {
  const s = String(e);
  return s === "pick:unavailable" ? tr("pick.unavailable") : tr("pick.failed", { error: s });
}

/** The file a picked element is kept in as an attachment (owner, 2026-10-27:
 *  the whole description in the message box took the chat over): what it is
 *  and its words, short — `button-dinle-3-42.md`, `div-example-com.md`. */
export function pickFileName(el: Pick<PickedElement, "tag" | "text" | "url">): string {
  const slug = (s: string) =>
    s
      .toLocaleLowerCase("en")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ı/g, "i")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28)
      .replace(/-+$/, "");
  const tag = slug(el.tag || "element") || "element";
  let host = "";
  try {
    host = el.url ? new URL(el.url).hostname.replace(/^www\./, "") : "";
  } catch {
    host = "";
  }
  const words = slug(el.text) || slug(host);
  return `${words ? `${tag}-${words}` : tag}.md`;
}
