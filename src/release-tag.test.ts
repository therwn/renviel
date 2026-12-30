// Where the releases are, and release.sh's checks that a release's tag can name
// the commit its files were built from.
// @ts-expect-error the app has no Node types
import { execFileSync, spawnSync } from "node:child_process";
// @ts-expect-error the app has no Node types
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error the app has no Node types
import { tmpdir } from "node:os";
// @ts-expect-error the app has no Node types
import { join } from "node:path";
// @ts-expect-error the app has no Node types
import process from "node:process";
import { afterAll, describe, expect, it } from "vitest";
import mainRs from "../src-tauri/src/main.rs?raw";
import whatsNewRs from "../src-tauri/src/whats_new.rs?raw";
import releaseSh from "../src-tauri/scripts/release.sh?raw";
import tauriConf from "../src-tauri/tauri.conf.json";
import { LINKS } from "./lib/links";

describe("where the releases are", () => {
  it("is this repository for release.sh, the app's two channels, What's new and the links", () => {
    const repo = LINKS.source.replace("https://github.com/", "");
    expect(releaseSh).toMatch(new RegExp(`^REPO=${repo}$`, "m"));
    const at = `${LINKS.source}/releases`;
    expect(tauriConf.plugins.updater.endpoints).toEqual([`${at}/latest/download/latest.json`]);
    expect(/fn update_endpoint[\s\S]*?\n\}/.exec(mainRs)![0].match(/https:[^"]+/g)).toEqual([`${at}/download/beta/latest.json`, `${at}/latest/download/latest.json`]);
    expect(LINKS.releases).toBe(at);
    expect(whatsNewRs).toContain(`const FEED: &str = "${at}/latest/download/latest.json"`);
    expect(whatsNewRs).toContain(`const API: &str = "https://api.github.com/repos/${repo}/releases?`);
  });
});

// a bash script, run on the Mac that builds the releases only
describe.skipIf(process.platform === "win32")("release.sh: the tag names the commit", () => {
  const dir = mkdtempSync(join(tmpdir(), "rv-release-tag-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: join(dir, "tree"), encoding: "utf8" }).trim();
  mkdirSync(join(dir, "tree"));
  mkdirSync(join(dir, "bin"));
  git("init", "-q");
  writeFileSync(join(dir, "tree", "a"), "1");
  git("add", "a");
  git("commit", "-qm", "one");
  const head = git("rev-parse", "HEAD");
  // `gh api <path> --jq …`: what GitHub says of main, and of the tag (its answer for a missing one is printed too)
  writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash
case "$2" in
  */compare/*) [ -n "$ON_MAIN" ] && echo "$ON_MAIN" || { echo '{"message":"Not Found"}'; exit 1; } ;;
  */git/ref/tags/*) [ -n "$TAGGED" ] && echo "$TAGGED" || { echo '{"message":"Not Found"}'; exit 1; } ;;
esac
`);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  const part = (re: RegExp) => re.exec(releaseSh)![0];
  const check = (call: string, env: Record<string, string> = {}, before = "") => {
    const script = `set -euo pipefail\n${part(/^fail\(\).*$/m)}\nREPO=o/r TAG=v1.2.3\n${part(/^commit=[\s\S]*?^tag_is_free\(\) \{[\s\S]*?^\}$/m)}\n${before}\n${call}\necho passed`;
    const r = spawnSync("bash", ["-c", script], {
      cwd: join(dir, "tree"),
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}`, MODE: "", ON_MAIN: "", TAGGED: "", ...env },
    });
    return r.status === 0 ? r.stdout.trim() : r.stderr.trim();
  };

  it("takes a clean tree only, before the build and after it", () => {
    expect(check("same_as_commit")).toBe("passed");
    expect(check("same_as_commit", {}, "echo 2 > a")).toMatch(/aren't committed: +M a/);
    git("checkout", "-q", "a");
    expect(check("same_as_commit", {}, "echo 2 > new.ts")).toMatch(/aren't committed: \?\? new\.ts/);
    rmSync(join(dir, "tree", "new.ts"));
    expect(check("same_as_commit", {}, "git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m two")).toMatch(/HEAD moved/);
    git("reset", "-q", "--hard", head);
    expect(releaseSh).toMatch(/\n {2}same_as_commit\n {2}tag_is_free\n/);
    expect(releaseSh).toMatch(/\nsame_as_commit\nfor s in "\$\{submissions\[@\]\}"/);
    // a new draft and a reused one
    expect(releaseSh.match(/-f target_commitish="\$commit"/g)).toHaveLength(2);
  });

  it("takes a commit on GitHub's main, under a tag that is free or already its own", () => {
    expect(check("tag_is_free", { ON_MAIN: "identical" })).toBe("passed");
    expect(check("tag_is_free", { ON_MAIN: "ahead" })).toBe("passed");
    for (const s of ["", "behind", "diverged"]) expect(check("tag_is_free", { ON_MAIN: s }), s).toMatch(/isn't on o\/r's main/);
    expect(check("tag_is_free", { ON_MAIN: "ahead", TAGGED: "b".repeat(40), MODE: "--publish" })).toMatch(/published from another commit/);
    expect(check("tag_is_free", { ON_MAIN: "ahead", TAGGED: head })).toMatch(/rebuild it with --publish/);
    expect(check("tag_is_free", { ON_MAIN: "ahead", TAGGED: head, MODE: "--publish" })).toBe("passed");
  });
});
