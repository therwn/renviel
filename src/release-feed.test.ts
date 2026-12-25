import { describe, expect, it } from "vitest";
import {
  betaVerdict,
  buildFeed,
  compareVersions,
  feedNotes,
  pageNotes,
} from "../src-tauri/scripts/release-feed.mjs";

describe("compareVersions (semver precedence, as the updater compares)", () => {
  it("orders the core numerically", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("0.2.0", "1.0.0")).toBe(-1);
    expect(compareVersions("v0.1.3", "0.1.3")).toBe(0);
  });
  it("puts a prerelease before its release and after the previous one", () => {
    expect(compareVersions("0.2.0-beta.1", "0.2.0")).toBe(-1);
    expect(compareVersions("0.2.0-beta.1", "0.1.4")).toBe(1);
  });
  it("compares prerelease identifiers per the spec", () => {
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBe(-1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1);
    expect(compareVersions("1.0.0-beta", "1.0.0-alpha")).toBe(1);
    expect(compareVersions("1.0.0-rc.1+build.5", "1.0.0-rc.1")).toBe(0);
  });
  it("rejects what isn't a version", () => {
    expect(() => compareVersions("latest", "0.1.0")).toThrow();
    expect(() => compareVersions("0.1", "0.1.0")).toThrow();
  });
});

describe("betaVerdict", () => {
  const feed = (version: string) => JSON.stringify({ version, platforms: {} });
  it("keeps a newer beta when a stable hotfix is published", () => {
    expect(betaVerdict({ version: "0.1.4" }, feed("0.2.0-beta.1"))).toBe("keep 0.2.0-beta.1");
  });
  it("replaces an older feed, the same version (rerun) and a missing one", () => {
    expect(betaVerdict({ version: "0.2.0" }, feed("0.2.0-beta.1"))).toBe("replace");
    expect(betaVerdict({ version: "0.2.0-beta.2" }, feed("0.2.0-beta.1"))).toBe("replace");
    expect(betaVerdict({ version: "0.1.4" }, feed("0.1.4"))).toBe("replace");
    expect(betaVerdict({ version: "0.1.4" }, null)).toBe("replace");
  });
  it("replaces a feed it can't read", () => {
    expect(betaVerdict({ version: "0.1.4" }, "<html>")).toBe("replace");
    expect(betaVerdict({ version: "0.1.4" }, feed("nope"))).toBe("replace");
  });
});

describe("feed notes", () => {
  const page = "https://github.com/o/r/releases/tag/v1.0.0";
  it("uses the release notes, trimmed", () => {
    expect(feedNotes("\r\n- Faster startup\r\n- Fixes\n\n", page)).toBe("- Faster startup\n- Fixes");
  });
  it("keeps the English part: other languages follow `<!-- lang: xx -->` lines", () => {
    expect(feedNotes("- Cards\n\n<!-- lang: tr -->\n- Kartlar", page)).toBe("- Cards");
    expect(feedNotes("- Cards\n<!-- LANG: tr -->\n- Kartlar", page)).toBe("- Cards");
    expect(feedNotes("- mentions `<!-- lang: tr -->` inline", page)).toBe("- mentions `<!-- lang: tr -->` inline");
  });
  it("is never empty (the update dialog hides empty notes)", () => {
    expect(feedNotes("", page)).toContain(page);
    expect(feedNotes("  \n", page)).toContain(page);
    expect(feedNotes(undefined, page)).toContain(page);
  });
});

describe("release page notes", () => {
  it("fold every other language under its own name, in blocks nobody is shown", () => {
    expect(pageNotes("- Cards\r\n\r\n<!-- lang: tr -->\r\n- Kartlar\r\n")).toBe(
      "- Cards\n\n<!-- lang: x-fold -->\n<details>\n<summary>Türkçe</summary>\n\n<!-- lang: tr -->\n- Kartlar\n\n<!-- lang: x-fold -->\n</details>",
    );
    expect(pageNotes("- a\n<!-- lang: tr -->\n- b\n<!-- LANG: DE -->\n- c").match(/<summary>.*<\/summary>/g)).toEqual([
      "<summary>Türkçe</summary>",
      "<summary>Deutsch</summary>",
    ]);
  });
  it("leaves notes in English alone as they are", () => {
    expect(pageNotes("\n- Cards\n")).toBe("- Cards");
  });
});

describe("buildFeed", () => {
  it("lists every platform with its signature and the notes", () => {
    const f = buildFeed({
      tag: "v1.2.3",
      version: "1.2.3",
      repo: "o/r",
      notes: "- New thing",
      sig: (name) => `sig:${name}`,
      pubDate: new Date("2026-09-25T00:00:00Z"),
    });
    expect(f.version).toBe("1.2.3");
    expect(f.notes).toBe("- New thing");
    expect(f.pub_date).toBe("2026-09-25T00:00:00.000Z");
    expect(Object.keys(f.platforms).sort()).toEqual([
      "darwin-aarch64",
      "darwin-aarch64-app",
      "darwin-x86_64",
      "darwin-x86_64-app",
      "windows-x86_64",
      "windows-x86_64-nsis",
    ]);
    expect(f.platforms["windows-x86_64-nsis"]).toEqual({
      signature: "sig:Renviel_1.2.3_x64-setup.exe",
      url: "https://github.com/o/r/releases/download/v1.2.3/Renviel_1.2.3_x64-setup.exe",
    });
    expect(f.platforms["darwin-aarch64"].url).toBe(
      "https://github.com/o/r/releases/download/v1.2.3/Renviel_aarch64.app.tar.gz"
    );
    // not required unless release.sh --required says so
    expect("required" in f).toBe(false);
  });

  it("marks a required release (release.sh --required)", () => {
    const f = buildFeed({ tag: "v1.2.3", version: "1.2.3", repo: "o/r", notes: "- a", sig: () => "s", required: true });
    expect(f.required).toBe(true);
  });
});
