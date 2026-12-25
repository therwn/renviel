// "What's new" after an update (owner, 2026-12-01): the new version shows
// what it brought, one thing at a time, in a card with a moving picture for
// each (WhatsNewTour).
// The new version draws it, so each item's picture is code in this build
// (`scene`), and its words are i18n keys: a language added to the app later
// gets its own strings in the locale files, and until it has them the English
// ones show (i18n.ts falls back key by key). A release without an entry here
// shows its notes' points the same way (`notesParts`), each over the picture
// of its topic (`scenesFor`, 2026-12-07: the top of the modal shows a moving
// picture of what the point is about).
import type { I18nKey } from "@/i18n";

/** The pictures WhatsNewTour knows how to draw (WhatsNewTour.tsx `Scene`,
 *  the library in WhatsNewScenes.tsx): 0.0.38's own four, then one per topic
 *  Renviel's releases are about, then "topics" (some of those in turn, for
 *  0.0.46's item about them; no note's words pick it). A release's own items
 *  name any of them. */
export const SCENES = [
  "card",
  "launch",
  "progress",
  "tour",
  "browser",
  "terminal",
  "git",
  "review",
  "chat",
  "hub",
  "split",
  "tabs",
  "files",
  "notify",
  "security",
  "speed",
  "keys",
  "settings",
  "backgrounds",
  "account",
  "schedule",
  "rewind",
  "topics",
] as const;
export type TourScene = (typeof SCENES)[number];
export type TourIcon =
  | "download"
  | "pause"
  | "clock"
  | "monitor"
  | "power"
  | "alert"
  | "eye"
  | "gauge"
  | "check"
  | "list"
  | "notes"
  | "languages"
  | "palette"
  | "image"
  | "sliders"
  | "sparkles"
  | "layers"
  | "tabs";

export interface TourItem {
  id: string;
  scene: TourScene;
  title: I18nKey;
  line: I18nKey;
  points: { icon: TourIcon; text: I18nKey }[];
  /** a setting the item is about, switched right in the card */
  setting?: { key: "auto_update_check"; label: I18nKey };
}

const TOURS: Record<string, TourItem[]> = {
  "0.0.38": [
    {
      id: "card",
      scene: "card",
      title: "tour.038.card.title",
      line: "tour.038.card.line",
      points: [
        { icon: "download", text: "tour.038.card.p1" },
        { icon: "pause", text: "tour.038.card.p2" },
        { icon: "clock", text: "tour.038.card.p3" },
      ],
    },
    {
      id: "launch",
      scene: "launch",
      title: "tour.038.launch.title",
      line: "tour.038.launch.line",
      points: [
        { icon: "monitor", text: "tour.038.launch.p1" },
        { icon: "power", text: "tour.038.launch.p2" },
        { icon: "alert", text: "tour.038.launch.p3" },
      ],
      setting: { key: "auto_update_check", label: "tour.038.launch.setting" },
    },
    {
      id: "progress",
      scene: "progress",
      title: "tour.038.progress.title",
      line: "tour.038.progress.line",
      points: [
        { icon: "eye", text: "tour.038.progress.p1" },
        { icon: "gauge", text: "tour.038.progress.p2" },
        { icon: "check", text: "tour.038.progress.p3" },
      ],
    },
    {
      id: "tour",
      scene: "tour",
      title: "tour.038.tour.title",
      line: "tour.038.tour.line",
      points: [
        { icon: "list", text: "tour.038.tour.p1" },
        { icon: "notes", text: "tour.038.tour.p2" },
        { icon: "languages", text: "tour.038.tour.p3" },
      ],
    },
  ],
  // owner, 2026-12-07: more backgrounds (all in dots), a picture for every
  // topic in What's new, idle tabs without the gap before their title
  "0.0.46": [
    {
      id: "backgrounds",
      scene: "backgrounds",
      title: "tour.046.backgrounds.title",
      line: "tour.046.backgrounds.line",
      points: [
        { icon: "layers", text: "tour.046.backgrounds.p1" },
        { icon: "image", text: "tour.046.backgrounds.p2" },
        { icon: "sliders", text: "tour.046.backgrounds.p3" },
      ],
    },
    {
      id: "pictures",
      scene: "topics",
      title: "tour.046.pictures.title",
      line: "tour.046.pictures.line",
      points: [
        { icon: "sparkles", text: "tour.046.pictures.p1" },
        { icon: "eye", text: "tour.046.pictures.p2" },
        { icon: "pause", text: "tour.046.pictures.p3" },
      ],
    },
    {
      id: "tabs",
      scene: "tabs",
      title: "tour.046.tabs.title",
      line: "tour.046.tabs.line",
      points: [
        { icon: "tabs", text: "tour.046.tabs.p1" },
        { icon: "alert", text: "tour.046.tabs.p2" },
        { icon: "eye", text: "tour.046.tabs.p3" },
      ],
    },
  ],
};

/** the items a version brings, or null (then only the notes) */
export function tourFor(version: string): TourItem[] | null {
  return TOURS[version] ?? null;
}

/** every version with a tour (tests) */
export function tourVersions(): string[] {
  return Object.keys(TOURS);
}

// ------------------------------------------------- a version without items
// (2026-12-02: the modal with pictures opens in the middle of
// the window — no line at the bottom of the session list any more). A
// release with no items of its own still opens the modal: its notes' points,
// one part each, over a picture of the version.

/** a part the modal shows: an item's words resolved, or a point of the notes */
export interface NotesPart {
  title: string;
  line: string;
}

/** the most parts under the picture; the rest are in All notes */
export const MAX_PARTS = 5;

/** The points of a release's notes: `- **Title.** What it does.` lines
 *  (release.sh's format, one language block). A point without a bold title,
 *  or whose bold part runs on into the sentence (`**Bold**, and more.`),
 *  splits at its first sentence. Headings and prose are left out. */
export function notesParts(notes: string): NotesPart[] {
  const out: NotesPart[] = [];
  for (const raw of notes.split("\n")) {
    const m = /^\s*[-*]\s+(.+)$/.exec(raw);
    if (!m) continue;
    const text = m[1].trim();
    const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text);
    let title: string;
    let line: string;
    const head = bold?.[1].trim() ?? "";
    const rest = bold?.[2].trim() ?? "";
    // "**Title.** Line." is a title and its line; "**Bold** goes on, …" is
    // one sentence that only starts bold: split it like a plain point, so a
    // line never starts with ", uzaklaşınca…" (owner, 2026-12-07)
    const runsOn = !!bold && !!rest && !/[.:!?]$/.test(head) && /^[,;)\p{Ll}]/u.test(rest);
    if (bold && !runsOn) {
      title = head;
      line = rest;
      // "**Title:** reply to them…" reads as a line of its own
      if (/:$/.test(head)) line = line.charAt(0).toLocaleUpperCase() + line.slice(1);
    } else {
      const plain = bold ? `${head}${/^[,;)]/.test(rest) ? "" : " "}${rest}` : text;
      const cut = plain.search(/[.!?](\s|$)/);
      title = cut > 0 ? plain.slice(0, cut + 1) : plain;
      line = cut > 0 ? plain.slice(cut + 1).trim() : "";
    }
    // "Title." reads as a heading without its full stop
    title = title.replace(/[.:]$/, "").replace(/\*\*/g, "").replace(/`([^`]*)`/g, "$1");
    line = line.replace(/\*\*/g, "").replace(/`([^`]*)`/g, "$1");
    if (title) out.push({ title, line });
  }
  return out;
}

// --------------------------------------------- a picture for each point
// (owner, 2026-12-07: every part over the same picture of the version looked
// alike). Each point of the notes gets the scene of its topic, read from its
// title and line in either of the app's languages (the notes come in the
// reader's). Words are matched without case or Turkish letters' marks
// ("güncelleme" = "guncelleme", "İ"/"ı" = "i"), each at a word's start, so
// Turkish endings still match ("tarayıcıda"). A word in the title counts
// twice what one in the line does; between equals the earlier topic wins
// (speed before the update it is about, the CLI before its updates).

/** the words of each topic's scene; a source is a regex matched at a word's start */
const TOPICS: { scene: TourScene; words: string[] }[] = [
  // only What's new by name: "steps" are an agent's or a donut's as often as the tour's
  { scene: "tour", words: ["what'?s new", "release notes", "yenilikler", "neler yeni", "surum notlari"] },
  { scene: "speed", words: ["fast", "speed", "as soon as", "instant", "quick", "slow", "performance", "hizli", "hiz(i|in)?\\b", "aninda", "acilir acilmaz", "yavas", "performans"] },
  { scene: "terminal", words: ["terminal", "cli\\b", "clis\\b", "command line", "shell", "console", "komut", "kabu(k|g)", "konsol"] },
  // updates as things that come and install, not anything that "updates" or "is updated"
  { scene: "card", words: ["updates?\\b(?! in place)", "download", "install", "new version", "upgrade", "guncelleme", "indir", "kurul", "kurar\\b", "yeni surum"] },
  { scene: "launch", words: ["launch", "relaunch", "renviel opens", "maximi[sz]ed", "fills the screen", "renviel starts", "restart", "acilis", "acilirken", "acilir acilmaz", "yeniden acil", "yeniden baslat"] },
  { scene: "progress", words: ["progress", "taskbar", "notch", "dock\\b", "ilerleme", "gorev cubug", "centi(k|g)"] },
  { scene: "browser", words: ["browser", "web page", "url", "network request", "screenshot", "dev server", "localhost", "tarayici", "web sayfa", "ag istek", "ekran goruntu"] },
  { scene: "git", words: ["git(\\b|hub|lab)", "branch", "commit", "pull request", "pr\\b", "merge", "issue", "worktree", "ci\\b", "dal(i|in|ind|ini|da|lar)", "birlestir"] },
  { scene: "review", words: ["review", "comment", "thread", "diff", "resolve", "finding", "inceleme", "yorum", "fark(\\b|i\\b|lar)", "cozul", "bulgu"] },
  { scene: "chat", words: ["chat", "message", "thinking", "answer", "agent", "model", "/btw", "summary", "compact", "prompt", "composer", "sohbet", "mesaj", "dusun", "yanit", "ajan", "ozet"] },
  { scene: "hub", words: ["tools? on every", "every cli", "other sessions", "between sessions", "mcp", "skill", "plugin", "integration", "araclari her", "her cli", "diger oturum", "oturumlar aras", "beceri", "eklenti"] },
  { scene: "split", words: ["side by side", "pane", "split", "(?<!every )windows?\\b", "layout", "yan yana", "bolme", "pencere", "yerlesim"] },
  { scene: "tabs", words: ["tabs?\\b", "sekme"] },
  // a switch by name; a bare "off" is as often "cut off" or "doze off"
  { scene: "settings", words: ["settings?\\b", "switch", "toggle", "turns? (it |them )?off", "option", "preference", "ayar", "(?<!api )anahtar", "secene(k|g)", "tercih"] },
  { scene: "files", words: ["file", "editor", "folder", "viewer", "attachment", "image", "pdf", "markdown", "dosya", "duzenleyici", "klasor", "goruntuleyici"] },
  { scene: "notify", words: ["notification", "notif", "attention", "badge", "sound", "alert", "bildirim", "dikkat", "ses(i|li|ler)?\\b", "uyari"] },
  { scene: "security", words: ["secur", "permission", "password", "approv", "allow", "deny", "trust", "refuse", "secret", "token", "api keys?\\b", "sandbox", "privacy", "guard", "guvenli", "izin", "izn(i|e)", "parola", "sifre", "onay", "reddedil", "gizli", "api anahtar", "koruma"] },
  { scene: "keys", words: ["shortcut", "(?<!api )keys?\\b", "keyboard", "escape", "hotkey", "command palette", "⌘", "ctrl", "kisayol", "tus", "klavye"] },
  { scene: "backgrounds", words: ["background", "backdrop", "appearance", "theme", "dark mode", "colou?r", "font", "grain", "gradient", "wallpaper", "arka ?plan", "gorunum", "tema", "ren(k|g)", "yazi tipi", "noktal"] },
  { scene: "account", words: ["account", "sign.?in", "log.?in", "profile", "subscription", "hesa(p|b)", "giris yap", "oturum ac", "profil", "aboneli(k|g)"] },
  { scene: "schedule", words: ["schedul", "cron", "every day", "daily", "weekly", "automation", "recurring", "tasks?\\b", "zamanla", "planla", "her gun", "otomasyon", "gorev(ler)?\\b"] },
  { scene: "rewind", words: ["rewind", "undo", "checkpoint", "restore", "fork", "revert", "go back", "geri sar", "geri al", "kontrol nokta", "geri yukle", "catalla"] },
];
const MATCHERS = TOPICS.map((t) => ({ scene: t.scene, res: t.words.map((w) => new RegExp(`(?:^|[^a-z0-9])(?:${w})`)) }));

/** a text the words can be matched in: lower case, Turkish letters' marks off,
 *  curly quotes straight, and Microsoft's OS apart from a window */
export function topicText(text: string): string {
  return text
    .replace(/\bWindows\b/g, "msw")
    .replace(/İ/g, "i")
    .replace(/I/g, "i")
    .toLowerCase()
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'");
}

/** how well each topic's scene fits a point, best first (none: nothing fits) */
export function topicScores(part: NotesPart): { scene: TourScene; score: number }[] {
  const title = topicText(part.title);
  const line = topicText(part.line);
  const out: { scene: TourScene; score: number }[] = [];
  for (const m of MATCHERS) {
    let score = 0;
    for (const re of m.res) score += (re.test(title) ? 2 : 0) + (re.test(line) ? 1 : 0);
    if (score > 0) out.push({ scene: m.scene, score });
  }
  // the best first; a tie keeps TOPICS' order (sort is stable)
  return out.sort((a, b) => b.score - a.score);
}

type Pick = TourScene | "version";
/** the ways kept at each step of `scenesFor`: 4⁵, so every way is weighed
 *  for the MAX_PARTS parts the modal shows */
const BEAM = 1024;

/** The picture of each part: the scene of its topic, never the same one for
 *  two parts in a row, a scene seen before only when nothing else fits as
 *  well; the version's picture where no topic fits. Deterministic: each
 *  point's three best fits and the version's picture are weighed, part by
 *  part, keeping the BEAM best ways so far (every way up to MAX_PARTS parts,
 *  so the modal's choice is the true best; past that the best kept), the
 *  first best of equals. O(n · BEAM), so a whole release's points are quick. */
export function scenesFor(parts: NotesPart[]): Pick[] {
  const options = parts.map((p) => [...topicScores(p).slice(0, 3), { scene: "version" as const, score: 0 }]);
  type Way = { pick: Pick[]; at: number[]; sum: number };
  let ways: Way[] = [{ pick: [], at: [], sum: 0 }];
  for (let k = 0; k < parts.length; k++) {
    const next: Way[] = [];
    for (const w of ways) {
      options[k].forEach((o, i) => {
        // the same picture twice in a row: only the version's
        if (o.scene !== "version" && w.pick[k - 1] === o.scene) return;
        // a picture already shown counts for less than a fresh one
        const seen = o.scene !== "version" && w.pick.includes(o.scene);
        next.push({ pick: [...w.pick, o.scene], at: [...w.at, i], sum: w.sum + o.score - (seen ? 1.5 : 0) });
      });
    }
    // the best first; between equals the one taking each point's better fits first
    next.sort((a, b) => b.sum - a.sum || earlier(a.at, b.at));
    ways = next.slice(0, BEAM);
  }
  return ways[0].pick;
}

/** which of two choices takes a better fit first (their options' places) */
function earlier(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** the line at the bottom of the session list until 2026-12-02: its stored
 *  version goes on start */
export function dropOldLine(): void {
  try {
    localStorage.removeItem("renviel-whats-new-line");
  } catch {
    /* nothing kept */
  }
}
