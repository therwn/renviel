#!/usr/bin/env node
// Builds src/skills-catalog.json — the skill directory of the Customize page —
// from the curated list in scripts/skills-curated.mjs. Every entry is pinned to
// a commit, and every file it holds is listed with its SHA-256 in
// src-tauri/skills-manifest.json, which the app checks at install time
// (skills.rs): a moved branch or an edited repository can never change what an
// install writes, and nothing outside the listed files is ever fetched.
//
//   GITHUB_TOKEN=$(gh auth token) node scripts/skills-catalog.mjs [--describe]
//
// --describe prints each skill's own frontmatter (name, description) instead of
// writing the file: what the short descriptions in skills-curated.mjs are
// written from. Read-only against GitHub; writes only the JSON.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { SOURCES, PICKS } from "./skills-curated.mjs";

const TOKEN = process.env.GITHUB_TOKEN;
const MAX_FILES = 200;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
// archives and native code have no place in a skill the app hands an agent
const REFUSED = /\.(zip|tar|tgz|gz|7z|rar|exe|dll|so|dylib|jar|class|bin|msi|dmg|app)$/i;
const SCRIPT = /\.(py|sh|bash|zsh|js|mjs|cjs|ts|ps1|rb|pl|go|rs)$/i;

async function gh(path) {
  const r = await fetch(`https://api.github.com/${path}`, {
    headers: { Accept: "application/vnd.github+json", ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) },
  });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

async function rawBytes(repo, commit, path) {
  const r = await fetch(`https://raw.githubusercontent.com/${repo}/${commit}/${path}`);
  if (!r.ok) throw new Error(`${repo}/${path}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
const raw = async (repo, commit, path) => (await rawBytes(repo, commit, path)).toString("utf8");
// git's own blob hash, to check a download is the file the tree names
const LICENSE_NAME = /^(LICEN[CS]E|COPYING)(\.[a-z]+)?$/i;
const gitBlob = (b) => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  let key = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      key = kv[1];
      out[key] = kv[2].replace(/^["']|["']$/g, "");
    } else if (key && /^\s+/.test(line)) out[key] += " " + line.trim();
  }
  return out;
}

const describe = process.argv.includes("--describe");
const trees = new Map();
const repos = new Map();
const out = [];
const manifest = {};
const before = JSON.parse(readFileSync(new URL("../src-tauri/skills-manifest.json", import.meta.url), "utf8"));
for (const [id, src, path, cat, desc] of PICKS) {
  if (!SOURCES[src]) throw new Error(`${id}: unknown source ${src}`);
  const s = { ...SOURCES[src], ...(desc?.commit ? { commit: desc.commit } : {}) };
  if (!trees.has(s.commit)) trees.set(s.commit, (await gh(`repos/${s.repo}/git/trees/${s.commit}?recursive=1`)).tree);
  if (!repos.has(src)) repos.set(src, await gh(`repos/${s.repo}`));
  const tree = trees.get(s.commit);
  const dir = tree.find((e) => e.path === path && e.type === "tree");
  if (!dir) throw new Error(`${id}: ${path} is not a folder at ${s.commit}`);
  const files = tree.filter((e) => e.type === "blob" && e.path.startsWith(path + "/"));
  const bad = files.find((e) => REFUSED.test(e.path) || e.size > MAX_FILE || e.mode === "120000");
  const bytes = files.reduce((n, e) => n + e.size, 0);
  const problem = tree.some((e) => e.type === "commit" && e.path.startsWith(path + "/"))
    ? "holds a submodule"
    : !files.some((e) => e.path === `${path}/SKILL.md`)
      ? "no SKILL.md"
      : files.length > MAX_FILES
        ? `${files.length} files`
        : bad
          ? `refused file ${bad.path}`
          : bytes > MAX_TOTAL
            ? `${bytes} bytes`
            : null;
  if (problem) {
    if (!describe) throw new Error(`${id}: ${problem}`);
    console.log(`${id}\tREFUSED\t${problem}`);
    continue;
  }
  const fm = frontmatter(await raw(s.repo, s.commit, `${path}/SKILL.md`));
  if (describe) {
    console.log(`${id}\t${fm.name}\t${(fm.description ?? "").slice(0, 300)}`);
    continue;
  }
  if (!desc?.en || !desc?.tr) throw new Error(`${id}: needs en + tr descriptions`);
  const name = fm.name || path.split("/").pop();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) throw new Error(`${id}: odd skill name ${name}`);
  const listed = [];
  const got = [];
  for (let i = 0; i < files.length; i += 12) got.push(...(await Promise.all(files.slice(i, i + 12).map((f) => rawBytes(s.repo, s.commit, f.path)))));
  for (const [i, f] of files.entries()) {
    const b = got[i];
    if (gitBlob(b) !== f.sha) throw new Error(`${id}: ${f.path} does not match its git hash`);
    const rel = f.path.slice(path.length + 1);
    if (rel.split("/").some((c) => !c || c === "." || c === ".." || c.includes("\\"))) throw new Error(`${id}: odd path ${rel}`);
    listed.push([rel, createHash("sha256").update(b).digest("hex"), b.length, f.mode === "100755" ? 1 : 0]);
  }
  // the license travels with every copy (skills.rs writes ATTRIBUTION.md): the
  // folder's own license file, else the source's root one, checked like the rest
  const license = desc.license ?? s.license;
  let licenseFile;
  if (!listed.some(([rel]) => LICENSE_NAME.test(rel.split("/").pop()))) {
    const f = tree.find((e) => e.type === "blob" && !e.path.includes("/") && LICENSE_NAME.test(e.path));
    if (f) {
      const b = await rawBytes(s.repo, s.commit, f.path);
      if (gitBlob(b) !== f.sha) throw new Error(`${id}: ${f.path} does not match its git hash`);
      licenseFile = [f.path, createHash("sha256").update(b).digest("hex"), b.length];
    }
  }
  // the same files as in the list so far: it keeps its commit, or every account
  // that has it would be offered an Update that changes nothing
  const old = before[id];
  const same = old?.repo === s.repo && old.path === path && JSON.stringify([old.files, old.license_file?.slice(1)]) === JSON.stringify([listed, licenseFile?.slice(1)]);
  const commit = same ? old.commit : s.commit;
  manifest[id] = {
    repo: s.repo,
    commit,
    path,
    name: fm.name || path.split("/").pop(),
    files: listed,
    license,
    ...(licenseFile ? { license_file: licenseFile } : {}),
  };
  out.push({
    id,
    source: src,
    repo: s.repo,
    commit,
    path,
    name,
    title: desc.title ?? name,
    category: cat,
    license: desc.license ?? s.license,
    files: files.length,
    bytes,
    scripts: files.some((e) => SCRIPT.test(e.path) || e.mode === "100755"),
    featured: !!desc.featured,
    en: desc.en,
    tr: desc.tr,
  });
}
if (!describe) {
  const ids = new Set();
  const names = new Set();
  for (const e of out) {
    if (ids.has(e.id)) throw new Error(`duplicate id ${e.id}`);
    if (names.has(e.name)) throw new Error(`two skills install as ${e.name}`);
    ids.add(e.id);
    names.add(e.name);
  }
  const sources = Object.fromEntries(
    [...repos].map(([k, r]) => [k, { repo: SOURCES[k].repo, label: SOURCES[k].label, stars: r.stargazers_count, license: SOURCES[k].license }])
  );
  const doc = { checked: new Date().toISOString().slice(0, 10), sources, skills: out };
  writeFileSync(new URL("../src/skills-catalog.json", import.meta.url), JSON.stringify(doc, null, 1) + "\n");
  writeFileSync(new URL("../src-tauri/skills-manifest.json", import.meta.url), JSON.stringify(manifest) + "\n");
  console.log(`wrote ${out.length} skills from ${repos.size} sources`);
}
