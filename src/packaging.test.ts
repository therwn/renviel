import { describe, expect, it } from "vitest";
import { TEMPLATES, assetNames, render, variables } from "../packaging/generate.mjs";
// the drafts and release.sh as text (Vite's ?raw — no node types in this project)
import cask from "../packaging/homebrew/renviel.rb.tmpl?raw";
import wingetVersion from "../packaging/winget/Renviel.Renviel.yaml.tmpl?raw";
import wingetInstaller from "../packaging/winget/Renviel.Renviel.installer.yaml.tmpl?raw";
import wingetLocale from "../packaging/winget/Renviel.Renviel.locale.en-US.yaml.tmpl?raw";
import releaseSh from "../src-tauri/scripts/release.sh?raw";
import devApp from "../src-tauri/scripts/dev-app.sh?raw";
import tauriConf from "../src-tauri/tauri.conf.json";

// The package manifest drafts (packaging/): rendering, checked inputs, and that
// the file names are the ones release.sh really uploads. Nothing is submitted.
// (generate.mjs's command line — hashing a folder, writing packaging/out — is
// run by hand; spawning node needs types this project doesn't have.)

const DRAFTS: Record<string, string> = {
  "homebrew/renviel.rb.tmpl": cask,
  "winget/Renviel.Renviel.yaml.tmpl": wingetVersion,
  "winget/Renviel.Renviel.installer.yaml.tmpl": wingetInstaller,
  "winget/Renviel.Renviel.locale.en-US.yaml.tmpl": wingetLocale,
};
const draft = (name: string) => DRAFTS[name];

const SUMS = { macArm: "a".repeat(64), macIntel: "B".repeat(64), win: "c".repeat(64) };
const vars = (over = {}) => variables({ version: "1.2.3", ...SUMS, date: "2026-10-10", ...over });

describe("rendering the drafts", () => {
  it("fills every placeholder and keeps the sums' case rules", () => {
    const v = vars();
    for (const [from] of TEMPLATES) {
      const out = render(draft(from), v);
      expect(out, from).not.toMatch(/@[A-Z0-9_]+@/);
    }
    const cask = render(draft("homebrew/renviel.rb.tmpl"), v);
    expect(cask).toContain('version "1.2.3"');
    expect(cask).toContain(`arm:   "${"a".repeat(64)}"`);
    expect(cask).toContain(`intel: "${"b".repeat(64)}"`);
    expect(cask).toContain("auto_updates true");
    const installer = render(draft("winget/Renviel.Renviel.installer.yaml.tmpl"), v);
    expect(installer).toContain(`InstallerSha256: ${"C".repeat(64)}`);
    expect(installer).toContain("releases/download/v1.2.3/Renviel_1.2.3_x64-setup.exe");
    expect(installer).toContain("ReleaseDate: 2026-10-10");
  });
  it("refuses a hole, a bad sum, a bad version or a bad date", () => {
    expect(() => render("a @MISSING@ b", {})).toThrow(/MISSING/);
    expect(() => vars({ win: "nope" })).toThrow(/win/);
    expect(() => vars({ version: "v1" })).toThrow(/version/);
    expect(() => vars({ date: "10/10/2026" })).toThrow(/date/);
  });
  it("uses the file names release.sh uploads", () => {
    const sh = releaseSh;
    const n = assetNames("${ver}");
    expect(sh).toContain(n.macArm.replace("aarch64", "${arch}").replace("x64.dmg", "${arch}.dmg"));
    expect(sh).toContain(n.win);
    // the cask's url template and the winget url agree with them
    expect(draft("homebrew/renviel.rb.tmpl")).toContain("Renviel_#{version}_#{arch}.dmg");
    expect(draft("winget/Renviel.Renviel.installer.yaml.tmpl")).toContain("Renviel_@VERSION@_x64-setup.exe");
    expect(draft("homebrew/renviel.rb.tmpl")).toContain("arch arm: \"aarch64\", intel: \"x64\"");
  });
  it("says nothing about how many CLIs it works with", () => {
    for (const [from] of TEMPLATES) expect(draft(from), from).not.toMatch(/\d+\s*(\+\s*)?(coding )?CLIs/i);
  });
});

// 2026-12-23, before the source opened: what someone who builds it meets
describe("a build from source", () => {
  it("needs no updater key: only release.sh asks for signed update files, in every build it makes", () => {
    expect(tauriConf.bundle.createUpdaterArtifacts).toBe(false);
    expect(releaseSh).toContain(`updater='{"bundle":{"createUpdaterArtifacts":true}}'`);
    const builds = releaseSh.split("\n").filter((l) => /^\s*npx tauri build/.test(l));
    expect(builds).toHaveLength(2);
    for (const b of builds) expect(b).toContain('--config "$updater"');
  });

  it("never stops an installed Renviel: the dev script only knows its own binary", () => {
    expect(devApp).not.toMatch(/pkill|killall/);
    expect(devApp).toContain('DEV_BIN="$APP/Contents/MacOS/Renviel"');
  });
});
