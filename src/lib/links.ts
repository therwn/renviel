// Public URLs. The website is a repository of its own; downloads live in the
// releases repository.
import { currentLang, type Lang } from "../i18n";

/** Whether the source repository can be opened by anyone. While it can't, no
 *  screen links it (About → Links). */
export const SOURCE_OPEN = true;

export const LINKS = {
  website: "https://renviel.com",
  privacy: "https://renviel.com/privacy",
  terms: "https://renviel.com/terms",
  source: "https://github.com/therwn/renviel",
  releases: "https://github.com/therwn/renviel-releases/releases",
  contact: "https://renviel.com/contact",
} as const;

/** The website, in the app's language (the site ignores Accept-Language). */
export function websiteUrl(lang: Lang = currentLang()): string {
  return lang === "tr" ? `${LINKS.website}/?lang=tr` : LINKS.website;
}

/** The Terms or the Privacy Policy, in the app's language. */
export function legalUrl(page: "terms" | "privacy", lang: Lang = currentLang()): string {
  return `${LINKS[page]}${lang === "tr" ? "?lang=tr" : ""}`;
}

/** renviel.com/contact opened on "Report a problem", prefilled with the app
 *  version + OS only — never account or session data (it's a URL) — and in
 *  the app's language (the site ignores Accept-Language, so a Turkish UI
 *  would land on the English form). The form stores nothing: the worker
 *  emails the message to our inbox through Cloudflare Email Routing. */
export function reportIssueUrl(version: string, lang: Lang = currentLang()): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const os = /Windows/i.test(ua) ? "Windows" : /Mac/i.test(ua) ? "macOS" : "";
  const q = new URLSearchParams({ type: "bug" });
  if (version) q.set("v", version);
  if (os) q.set("os", os);
  if (lang === "tr") q.set("lang", "tr");
  return `${LINKS.contact}?${q}`;
}

/** The docs pages the app links to (the site's
 *  tests keep them in step). */
export const DOC_PAGE_IDS = ["agent-tools"] as const;
export type DocPageId = (typeof DOC_PAGE_IDS)[number];

/** docs.renviel.com in the app's language: its first page, or the page where a
 *  setting stated in one line is explained in full. */
export function docsUrl(page: DocPageId | "" = "", lang: Lang = currentLang()): string {
  return `https://docs.renviel.com/${page}${lang === "tr" ? "?lang=tr" : ""}`;
}

/** The FAQ answers the app links to (the site's
 *  tests keep them in step). */
export const FAQ_IDS = ["accounts", "personal", "billing", "unattended", "plugins", "trust", "antigravity", "fast"] as const;
export type FaqId = (typeof FAQ_IDS)[number];

/** One answer of the site's FAQ, in the app's language. A rule the app states
 *  in one line is explained there in full: long explanations in place tire the
 *  reader (owner, 2026-10-22), so the app links here instead. */
export function faqUrl(id: FaqId, lang: Lang = currentLang()): string {
  return `${LINKS.website}/${lang === "tr" ? "?lang=tr" : ""}#faq-${id}`;
}
