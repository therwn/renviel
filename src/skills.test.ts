import manifestRaw from "../src-tauri/skills-manifest.json?raw";
import rust from "../src-tauri/src/skills.rs?raw";
import { describe, expect, it } from "vitest";
import { SKILLS, SKILL_PROVIDERS, SKILL_SOURCES, filterSkills, fmtStars, holders, installedRow, skillAccounts, skillErrorKey, skillSourceUrl } from "./lib/skills";
import { dict } from "./i18n";
import type { Profile } from "./api";

const manifest = JSON.parse(manifestRaw);

describe("skill directory", () => {
  it("lists only openly licensed skills, each pinned and described in both languages", () => {
    expect(SKILLS.length).toBeGreaterThanOrEqual(40);
    const open = new Set(["Apache-2.0", "MIT", "CC-BY-SA-4.0"]);
    for (const s of SKILLS) {
      expect(open.has(s.license), `${s.id} ${s.license}`).toBe(true);
      expect(s.commit).toMatch(/^[0-9a-f]{40}$/);
      expect(s.en.length).toBeGreaterThan(10);
      expect(s.tr.length).toBeGreaterThan(10);
      expect(SKILL_SOURCES[s.source]).toBeTruthy();
      // the app installs what the manifest lists, from the same commit
      expect(manifest[s.id]?.commit, s.id).toBe(s.commit);
      expect(manifest[s.id]?.name).toBe(s.name);
      expect(manifest[s.id].files.some((f: [string]) => f[0] === "SKILL.md")).toBe(true);
    }
    // left out on purpose: Anthropic's "all rights reserved" document skills, Figma's terms
    for (const gone of ["docx", "pptx", "xlsx"]) expect(SKILLS.some((s) => s.repo === "anthropics/skills" && s.name === gone)).toBe(false);
    expect(SKILLS.some((s) => s.name.startsWith("figma"))).toBe(false);
    expect(new Set(SKILLS.map((s) => s.name)).size).toBe(SKILLS.length);
  });

  it("knows the same providers as the backend", () => {
    for (const p of SKILL_PROVIDERS) expect(rust).toContain(`Provider::${p === "opencode" ? "OpenCode" : p[0].toUpperCase() + p.slice(1)}`);
    const acc = (id: string, provider: string, hint: string | null) => ({ id, provider, account_hint: hint }) as unknown as Profile;
    expect(skillAccounts([acc("a", "claude", "x"), acc("b", "kiro", "y"), acc("c", "codex", null)]).map((p) => p.id)).toEqual(["a"]);
  });

  it("searches both languages and narrows by category", () => {
    expect(filterSkills(SKILLS, "hatalarını ayıklar", "all").some((s) => s.name === "claude-api")).toBe(true);
    expect(filterSkills(SKILLS, "playwright", "all").some((s) => s.name === "playwright")).toBe(true);
    expect(filterSkills(SKILLS, "GÜVENLİ", "all").some((s) => s.category === "security")).toBe(true);
    expect(filterSkills(SKILLS, "", "deploy").every((s) => s.category === "deploy")).toBe(true);
  });

  it("a skill that left the catalog is still ours to remove", () => {
    const here = SKILLS[0];
    expect(installedRow({ name: here.name, catalog_id: here.id })).toEqual({ entry: here, ours: true, title: here.title });
    expect(installedRow({ name: "c-review", catalog_id: "tob-c-review" })).toEqual({ entry: undefined, ours: true, title: "c-review" });
    expect(installedRow({ name: "release-notes", catalog_id: null }).ours).toBe(false);
  });

  it("formats, links and tells holders apart", () => {
    expect(fmtStars(181798)).toBe("182k");
    expect(fmtStars(2863)).toBe("2.9k");
    expect(fmtStars(912)).toBe("912");
    const s = SKILLS[0];
    expect(skillSourceUrl(s)).toBe(`https://github.com/${s.repo}/tree/${s.commit}/${s.path}`);
    const h = holders(s, {
      a: [{ name: s.name, catalog_id: s.id }],
      b: [{ name: s.name, catalog_id: null }],
      c: [],
      d: undefined,
    });
    expect(h).toEqual({ ours: ["a"], theirs: ["b"] });
  });

  it("explains every error code, in both languages", () => {
    for (const code of ["skill:exists:x", "Error: skill:mismatch:a/b", "skill:download:timeout", "skill:not-ours:x", "skill:unsupported:gemini", "boom"]) {
      const key = skillErrorKey(code);
      expect((dict.en as Record<string, string>)[key], key).toBeTruthy();
      expect((dict.tr as Record<string, string>)[key], key).toBeTruthy();
    }
  });
});
