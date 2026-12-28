#!/usr/bin/env node
// Fills the draft package manifests in packaging/ (Homebrew cask, winget) from
// a release's real files. Writes only into packaging/out/ (or --out); never
// uploads, submits or opens a pull request. See packaging/README.md.
//
//   node packaging/generate.mjs --dir <folder with Renviel_<v>_aarch64.dmg, _x64.dmg, _x64-setup.exe>
//   node packaging/generate.mjs --mac-arm <sha256> --mac-intel <sha256> --win <sha256> [--version 0.0.76]
//
// The version defaults to src-tauri/tauri.conf.json's; --date sets winget's ReleaseDate.

import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** what each draft is rendered to, relative to the output folder */
export const TEMPLATES = [
  ["homebrew/renviel.rb.tmpl", "homebrew/Casks/renviel.rb"],
  ["winget/Renviel.Renviel.yaml.tmpl", "winget/Renviel.Renviel.yaml"],
  ["winget/Renviel.Renviel.installer.yaml.tmpl", "winget/Renviel.Renviel.installer.yaml"],
  ["winget/Renviel.Renviel.locale.en-US.yaml.tmpl", "winget/Renviel.Renviel.locale.en-US.yaml"],
];

const SHA = /^[0-9a-f]{64}$/i;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** the file names a release holds for a version (release.sh's names) */
export const assetNames = (version) => ({
  macArm: `Renviel_${version}_aarch64.dmg`,
  macIntel: `Renviel_${version}_x64.dmg`,
  win: `Renviel_${version}_x64-setup.exe`,
});

/** replaces every @NAME@; a placeholder left over is an error (a draft with a hole must not look finished) */
export function render(text, vars) {
  const out = text.replace(/@([A-Z0-9_]+)@/g, (m, k) => (k in vars ? String(vars[k]) : m));
  const left = out.match(/@[A-Z0-9_]+@/);
  if (left) throw new Error(`no value for ${left[0]}`);
  return out;
}

/** the placeholders' values, checked: a version, three sha256 sums, a date */
export function variables({ version, macArm, macIntel, win, date }) {
  if (!VERSION.test(version ?? "")) throw new Error(`not a version: ${version}`);
  for (const [name, v] of [["mac-arm", macArm], ["mac-intel", macIntel], ["win", win]]) {
    if (!SHA.test(v ?? "")) throw new Error(`${name}: not a sha256 sum`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new Error(`not a date (YYYY-MM-DD): ${date}`);
  return {
    VERSION: version,
    // Homebrew writes sums in lower case, winget in upper case
    SHA256_MAC_ARM: macArm.toLowerCase(),
    SHA256_MAC_INTEL: macIntel.toLowerCase(),
    SHA256_WIN_X64: win.toUpperCase(),
    RELEASE_DATE: date,
  };
}

export function sha256File(path) {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(path).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", fail);
  });
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const [k, inline] = a.slice(2).split("=");
    o[k] = inline ?? argv[++i];
    if (o[k] === undefined) throw new Error(`--${k} needs a value`);
  }
  return o;
}

async function main() {
  const o = args(process.argv.slice(2));
  const version = o.version ?? JSON.parse(readFileSync(join(here, "../src-tauri/tauri.conf.json"), "utf8")).version;
  let { "mac-arm": macArm, "mac-intel": macIntel, win } = o;
  if (o.dir) {
    const names = assetNames(version);
    const sums = {};
    for (const [k, name] of Object.entries(names)) {
      const p = join(resolve(o.dir), name);
      if (!existsSync(p)) throw new Error(`not found: ${p}`);
      sums[k] = await sha256File(p);
    }
    ({ macArm, macIntel, win } = sums);
  }
  const vars = variables({ version, macArm, macIntel, win, date: o.date ?? new Date().toISOString().slice(0, 10) });
  const outDir = resolve(o.out ?? join(here, "out"));
  for (const [from, to] of TEMPLATES) {
    const target = join(outDir, to);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, render(readFileSync(join(here, from), "utf8"), vars));
    console.log(`wrote ${target}`);
  }
  console.log(
    `\nVersion ${version}. These sums are for this version's files only: run this again for the next release.`
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`error: ${e.message}`);
    process.exit(1);
  });
}
