import { describe, expect, it } from "vitest";
import sidebar from "./components/Sidebar.tsx?raw";
import conf from "../src-tauri/tauri.conf.json";
import { dict } from "./i18n";

// Owner, 2026-12-01: grouped by project the list has two sections, Projects
// and Sessions (the sessions without a folder); a project without an icon
// wears a folder in the theme's colour; the main window opens maximized.
describe("the session list's sections", () => {
  it("are Projects, then Sessions, in both languages", () => {
    const projects = sidebar.indexOf('t("sidebar.section.projects")');
    const sessions = sidebar.indexOf('t("sidebar.section.sessions")');
    expect(projects).toBeGreaterThan(0);
    expect(sessions).toBeGreaterThan(projects);
    expect(dict.en["sidebar.section.projects"]).toBe("Projects");
    expect(dict.tr["sidebar.section.projects"]).toBe("Projeler");
    expect(dict.en["sidebar.section.sessions"]).toBe("Sessions");
    expect(dict.tr["sidebar.section.sessions"]).toBe("Oturumlar");
  });

  it("give a project without an icon a folder in its colour, else the theme's", () => {
    const mark = sidebar.slice(sidebar.indexOf("export function ProjectMark"), sidebar.indexOf("export function RowState"));
    expect(mark).toContain("<Folder");
    expect(mark).toContain('color || "var(--ring)"');
    // no letter from the name any more
    expect(mark).not.toContain("toLocaleUpperCase");
  });
});

describe("the main window", () => {
  it("opens maximized", () => {
    const main = conf.app.windows[0] as { maximized?: boolean };
    expect(main.maximized).toBe(true);
  });
});
