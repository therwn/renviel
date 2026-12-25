// Updater feed helpers for release.sh (plain Node, no deps). Imported by
// src/release-feed.test.ts, so the CLI below only runs when this is the
// entry script.
//
//   node release-feed.mjs latest <out> <tag> <version> <repo> [notes-file]
//     → writes <out>/latest.json (every platform, notes filled in)
//   node release-feed.mjs page-notes <notes-file>
//     → prints the notes for the release page (other languages folded)
//   node release-feed.mjs beta-verdict <new latest.json> [current beta latest.json]
//     → prints "replace", or "keep <version>" when the beta feed is newer
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// src/lib/update.ts shows this much of the notes in the update dialog.
export const NOTES_SHOWN = 1500;

const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** SemVer 2.0 precedence (what tauri's updater compares): -1, 0 or 1. Build
 *  metadata is ignored; a prerelease sorts before its release. Throws on a
 *  string that isn't a version. */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1;
  }
  if (!pa.pre.length || !pb.pre.length) {
    return pa.pre.length === pb.pre.length ? 0 : pa.pre.length ? -1 : 1;
  }
  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1; // numeric identifiers sort first
    return x < y ? -1 : 1; // ASCII order, as the spec says
  }
  return Math.sign(pa.pre.length - pb.pre.length);
}

function parseVersion(v) {
  const m = SEMVER.exec(String(v).trim());
  if (!m) throw new Error(`not a semver version: ${JSON.stringify(v)}`);
  return { core: [m[1], m[2], m[3]].map(Number), pre: m[4] ? m[4].split(".") : [] };
}

/** The feed's notes: the release's own notes, else a pointer to its page —
 *  never empty (update.ts hides the "What's new" block for empty notes). */
export function feedNotes(text, releasePage) {
  const notes = englishNotes((text ?? "").replace(/\r\n/g, "\n"));
  return notes || `See the release page: ${releasePage}`;
}

/** The notes' English part: a release's notes may carry other languages
 *  after it, each opened by a `<!-- lang: xx -->` line (whats_new.rs and the
 *  site pick the reader's); the feed only needs the English. */
export function englishNotes(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (/^<!--\s*lang:\s*[a-z-]{1,8}\s*-->$/i.test(line.trim())) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

/** The notes for the release page: English, then each other language folded
 *  under its own name. The lines of the fold sit in blocks of a language
 *  nobody reads (`x-fold`), so the app (whats_new.rs `in_lang`) and the site
 *  (docs.ts `notesIn`) never show them. */
export function pageNotes(text) {
  const src = text.replace(/\r\n/g, "\n");
  const out = [englishNotes(src)];
  const parts = src.split(/^[ \t]*<!--\s*lang:\s*([a-z-]{1,8})\s*-->[ \t]*$/im);
  for (let i = 1; i < parts.length; i += 2) {
    const code = parts[i].toLowerCase();
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    out.push(
      `<!-- lang: x-fold -->\n<details>\n<summary>${name}</summary>`,
      `<!-- lang: ${code} -->\n${parts[i + 1].trim()}`,
      "<!-- lang: x-fold -->\n</details>",
    );
  }
  return out.join("\n\n");
}

export function releasePage(repo, tag) {
  return `https://github.com/${repo}/releases/tag/${tag}`;
}

/** latest.json for every platform (the updater prefers the NSIS installer).
 *  `sig(name)` returns the minisign signature of an uploaded asset. */
export function buildFeed({ tag, version, repo, notes, sig, pubDate = new Date(), required = false }) {
  const url = (name) => `https://github.com/${repo}/releases/download/${tag}/${name}`;
  const platforms = {};
  for (const [arch, key] of [["aarch64", "darwin-aarch64"], ["x64", "darwin-x86_64"]]) {
    const name = `Renviel_${arch}.app.tar.gz`;
    platforms[key] = platforms[`${key}-app`] = { signature: sig(name), url: url(name) };
  }
  const exe = `Renviel_${version}_x64-setup.exe`;
  platforms["windows-x86_64"] = platforms["windows-x86_64-nsis"] = { signature: sig(exe), url: url(exe) };
  return {
    version,
    notes: feedNotes(notes, releasePage(repo, tag)),
    pub_date: pubDate.toISOString(),
    // release.sh --required: the app's update card offers no "Remind me later"
    ...(required ? { required: true } : {}),
    platforms,
  };
}

/** Whether publishing `next` (a latest.json object) may replace the rolling
 *  beta feed whose current text is `currentText` (null = no feed yet). A
 *  stable hotfix published after a newer beta must not move the beta channel
 *  back; the same version replaces (a rerun of the same tag). A feed that
 *  can't be read is replaced — a broken feed serves nobody. */
export function betaVerdict(next, currentText) {
  let current;
  try {
    current = currentText == null ? null : JSON.parse(currentText).version;
    if (current != null) parseVersion(current);
  } catch {
    current = null;
  }
  if (current == null || compareVersions(next.version, current) >= 0) return "replace";
  return `keep ${current}`;
}

function main([cmd, ...args]) {
  if (cmd === "latest") {
    const [out, tag, version, repo, notesFile] = args;
    const notes = notesFile ? fs.readFileSync(notesFile, "utf8") : "";
    const sig = (name) => fs.readFileSync(`${out}/${name}.sig`, "utf8").trim();
    // the build time release.sh baked into the binaries (see build.rs): an
    // installed copy of the same version updates to a later build
    const built = Number(process.env.RENVIEL_BUILD_TS);
    const pubDate = built > 0 ? new Date(built * 1000) : new Date();
    const feed = buildFeed({ tag, version, repo, notes, sig, pubDate, required: process.env.RENVIEL_REQUIRED === "1" });
    fs.writeFileSync(`${out}/latest.json`, JSON.stringify(feed, null, 2));
    if (!notes.trim()) {
      console.error(`warning: no release notes — the update dialog will only say "${feed.notes}"`);
    } else if (feed.notes.length > NOTES_SHOWN) {
      console.error(`warning: the update dialog shows only the first ${NOTES_SHOWN} of ${feed.notes.length} note characters`);
    }
  } else if (cmd === "page-notes") {
    console.log(pageNotes(fs.readFileSync(args[0], "utf8")));
  } else if (cmd === "beta-verdict") {
    const [nextFile, currentFile] = args;
    const next = JSON.parse(fs.readFileSync(nextFile, "utf8"));
    const current = currentFile && fs.existsSync(currentFile) ? fs.readFileSync(currentFile, "utf8") : null;
    console.log(betaVerdict(next, current));
  } else {
    throw new Error(`unknown command ${JSON.stringify(cmd)}`);
  }
}

// realpath on both sides: the ESM loader resolves symlinks, argv[1] doesn't
const self = fs.realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === self) {
  main(process.argv.slice(2));
}
