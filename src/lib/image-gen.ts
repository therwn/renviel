// Pictures for agents (image_gen.rs): small pure helpers for the card that asks
// which account makes a picture, and for what the chat says about it.
import type { Profile } from "../api";
import { accountLine, uniqueAccountName } from "./account-name";

/** an account on the card, as the backend sees it now */
export interface ImageMaker {
  id: string;
  provider: Profile["provider"];
  label: string;
  account_hint: string | null;
  /** why it can't be picked */
  why?: "apikey" | "limit" | "missing";
}

export interface ImageAskBody {
  size: string;
  count: number;
  /** how many pictures one "Create" covers in the session */
  cap: number;
  accounts: ImageMaker[];
  /** the account an earlier version was set to */
  last: string | null;
}

/** the card's body; an unreadable one lists nobody (the card then says so) */
export function parseImageAsk(body: string | null | undefined): ImageAskBody {
  let v: Partial<ImageAskBody> = {};
  try {
    v = (JSON.parse(body ?? "") as Partial<ImageAskBody>) ?? {};
  } catch {
    /* an empty card */
  }
  const accounts = Array.isArray(v.accounts) ? v.accounts.filter((a) => a && typeof a.id === "string" && typeof a.label === "string") : [];
  return {
    size: typeof v.size === "string" ? v.size : "square",
    count: typeof v.count === "number" && v.count > 0 ? v.count : 1,
    cap: typeof v.cap === "number" && v.cap > 0 ? v.cap : 1,
    accounts,
    last: typeof v.last === "string" ? v.last : null,
  };
}

/** an account as the person knows it (`account-name.ts accountLine`) */
export function makerName(m: ImageMaker, all: readonly ImageMaker[]): string {
  return accountLine(m, all);
}

/** the same, short enough for the button: the name, more only among namesakes */
export function makerShort(m: ImageMaker, all: readonly ImageMaker[]): string {
  return uniqueAccountName(m, all);
}

const LAST = "renviel-image-account";

/** the account picked last on this computer comes picked */
export function rememberMaker(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    /* no storage: the first account comes picked */
  }
}

/** The account that comes picked: the last one used, else the earlier setting's,
 *  else the first that can make a picture. Never one that can't. */
export function firstMaker(accounts: readonly ImageMaker[], earlier: string | null = null): string | null {
  let last: string | null = null;
  try {
    last = localStorage.getItem(LAST);
  } catch {
    /* as above */
  }
  const ok = accounts.filter((a) => !a.why);
  return (ok.find((a) => a.id === last) ?? ok.find((a) => a.id === earlier) ?? ok[0])?.id ?? null;
}

/** what an account's picture spends, or why it can't make one (a text key) */
export function makerNote(m: ImageMaker): "img.spends.codex" | "img.spends.antigravity" | "img.why.apikey" | "img.why.limit" | "img.why.missing" {
  if (m.why) return `img.why.${m.why}`;
  return m.provider === "antigravity" ? "img.spends.antigravity" : "img.spends.codex";
}

/** a call of the tool: whatever a CLI puts before its name, and the rows of
 *  Codex and Antigravity (`mcp_tool_call`, the tool in the row's text;
 *  lib/visuals.ts `isVisualRow`) */
export function isPictureCall(name: string, text = ""): boolean {
  return /(^|[^a-z])image_generate$/i.test(name) || (name === "mcp_tool_call" && /^(?:renviel[/:._ -]+)?image_generate\b/.test(text));
}

/** a call whose pictures were made for the person (Renviel's tool, or a CLI's
 *  own): shown larger than a screenshot or an image the agent only read */
export const makesPictures = (name: string, text = "") => isPictureCall(name, text) || /^(run )?(image_generation|generate_image)\b/i.test(name);

/** what the call asked to have drawn, short enough for a tooltip ("" when the
 *  row doesn't say; the row's JSON can be cut off) */
export function pictureText(text: string): string {
  const raw = /"prompt"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1];
  if (!raw) return "";
  let said = raw;
  try {
    said = JSON.parse(`"${raw}"`) as string;
  } catch {
    /* cut inside an escape: as it is */
  }
  said = said.replace(/\s+/g, " ").trim();
  return said.length > 160 ? `${[...said].slice(0, 159).join("").trimEnd()}…` : said;
}

/** a call that gave up waiting (the question is still open, or the picture
 *  still being made): the agent calls again (image_gen.rs) */
export const stillWaiting = (output: string | null | undefined) => /The picture is still being made\.|The person hasn't answered yet whether the picture/.test(output ?? "");

/** the account a finished call's answer names (image_gen.rs `content`) */
export function madeWith(output: string | null | undefined): string | null {
  return /^Made \d+ pictures? with "([^"\n]{1,60})"/m.exec(output ?? "")?.[1]?.trim() || null;
}
