// release.sh keeps the build Mac's folders out of the published programs: it
// renames them for rustc and stops when a built file still holds one.
// @ts-expect-error the app has no Node types
import { execFileSync, spawnSync } from "node:child_process";
// @ts-expect-error the app has no Node types
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
// @ts-expect-error the app has no Node types
import { homedir, tmpdir, userInfo } from "node:os";
// @ts-expect-error the app has no Node types
import { join } from "node:path";
// @ts-expect-error the app has no Node types
import process from "node:process";
import { afterAll, describe, expect, it } from "vitest";
import releaseSh from "../src-tauri/scripts/release.sh?raw";

const part = (re: RegExp) => re.exec(releaseSh)![0];

// a bash script, run on the Mac that builds the releases only
describe.skipIf(process.platform === "win32")("release.sh: no home folder in the programs", () => {
  const dir = mkdtempSync(join(tmpdir(), "rv-release-paths-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const check = (name: string, bytes: string | null) => {
    const file = join(dir, name);
    if (bytes !== null) writeFileSync(file, bytes, "latin1");
    const script = `set -euo pipefail\n${part(/^fail\(\).*$/m)}\n${part(/^no_home_paths\(\) \{[\s\S]*?^\}$/m)}\nno_home_paths "$1"\necho passed`;
    return spawnSync("bash", ["-c", script, "bash", file], { encoding: "utf8", env: { ...process.env, HOME: homedir() } });
  };

  it("passes a program without one, and goes on", () => {
    const r = check("clean", "\0\x01/cargo/index/serde/src/de.rs\0/Users/\0\xff");
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("passed\n");
    expect(r.status).toBe(0);
  });
  it("stops at one and names a few", () => {
    const paths = Array.from({ length: 9 }, (_, i) => `\0\xff${homedir()}/.cargo/registry/src/c${i}/lib.rs\0`).join("");
    const r = check("home", paths);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr.split("\n").filter((l: string) => l.startsWith(`${homedir()}/.cargo/`))).toHaveLength(5);
    expect(r.stderr).toContain("(9 times)");
  });
  it("knows the account's name under another home, and a missing file", () => {
    expect(check("user", `\0/Users/${userInfo().username}/x\0`).status).toBe(1);
    const r = check("missing", null);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("was not built");
  });
  it("renames the folders after any flags set already, the closest folder last", () => {
    const flags = execFileSync("bash", ["-c", `cd /tmp\n${part(/^export RUSTFLAGS=[\s\S]*?"$/m)}\nprintf %s "$RUSTFLAGS"`], {
      encoding: "utf8",
      env: { ...process.env, HOME: "/Users/me", RUSTFLAGS: "-C debuginfo=0" },
    });
    expect(flags.split(" ")).toEqual([
      "-C",
      "debuginfo=0",
      "--remap-path-prefix=/Users/me=/home",
      expect.stringMatching(/^--remap-path-prefix=.*\/tmp=\/renviel$/),
      "--remap-path-prefix=/Users/me/.rustup=/rustup",
      "--remap-path-prefix=/Users/me/.cargo/registry/src=/cargo",
    ]);
  });
  it("checks all three programs before they are signed off", () => {
    expect(releaseSh.match(/^\s*no_home_paths \S+$/gm)).toHaveLength(2);
    expect(releaseSh).toMatch(/npx tauri build --target "\$target".*\n\s*no_home_paths "\$bundle\/macos\/Renviel\.app\/Contents\/MacOS\/Renviel"/);
    expect(releaseSh).toMatch(/\/clang:-ffile-prefix-map=\$HOME=\/home" \\\n\s*npx tauri build --runner cargo-xwin.*\nno_home_paths src-tauri\/target\/x86_64-pc-windows-msvc\/release\/Renviel\.exe/);
  });
});
