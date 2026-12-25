import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { archivedTitles, automationNames, isScratch, totalSize, type ScratchLeftover } from "./lib/scratch";
import { dict } from "./i18n";
import { ScratchSettings } from "./components/ScratchSettings";
import apiSource from "./api.ts?raw";
import mockSource from "./dev/mock-ipc.ts?raw";
import componentSource from "./components/ScratchSettings.tsx?raw";
import settingsSource from "./components/SettingsModal.tsx?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import scratchRs from "../src-tauri/src/scratch.rs?raw";

describe("sessions without a project", () => {
  it("knows a scratch folder by its place, on both systems", () => {
    expect(isScratch("/Users/a/.renviel/scratch/2026-10-26-abcdef")).toBe(true);
    expect(isScratch("C:\\Users\\a\\.renviel\\scratch\\2026-10-26-abcdef")).toBe(true);
    expect(isScratch("/Users/a/.renviel/scratch/2026-10-26-abcdef/")).toBe(true);
    // a sub-folder of one, the root itself, an ordinary project
    expect(isScratch("/Users/a/.renviel/scratch/2026-10-26-abcdef/src")).toBe(false);
    expect(isScratch("/Users/a/.renviel/scratch")).toBe(false);
    expect(isScratch("/Users/a/projects/scratch/x")).toBe(false);
  });
});

const left = (name: string, archived: string[] = [], automations: string[] = []): ScratchLeftover => ({
  path: `/Users/a/.renviel/scratch/${name}`,
  name,
  archived,
  automations,
});

describe("Settings → Data: folders left behind", () => {
  it("adds up the sizes counted so far, and says when some are missing", () => {
    const [a, b] = [left("2026-11-01-aaaaaa"), left("2026-11-02-bbbbbb")];
    expect(totalSize([a.path, b.path], { [a.path]: { bytes: 1000, capped: false }, [b.path]: { bytes: 24, capped: false } })).toEqual({ bytes: 1024, capped: false });
    // one still being counted, one that couldn't be, one that hit the cap: "at least"
    expect(totalSize([a.path, b.path], { [a.path]: { bytes: 10, capped: false } })).toEqual({ bytes: 10, capped: true });
    expect(totalSize([a.path], { [a.path]: null })).toEqual({ bytes: 0, capped: true });
    expect(totalSize([a.path], { [a.path]: { bytes: 5, capped: true } })).toEqual({ bytes: 5, capped: true });
  });

  it("names each archived session once in the confirm", () => {
    expect(archivedTitles([left("x", ["Plan B", "CSV"]), left("y"), left("z", ["CSV"])])).toEqual(["CSV", "Plan B"]);
    expect(archivedTitles([left("y")])).toEqual([]);
  });

  it("names the switched-off automations that run there, and the backend counts automations as users", () => {
    expect(automationNames([left("x", [], ["Nightly", "Digest"]), left("y", ["Plan"]), left("z", [], ["Nightly"])])).toEqual(["Digest", "Nightly"]);
    expect(automationNames([left("y")])).toEqual([]);
    // the confirm and the row name them
    expect(componentSource).toContain('"settings.data.scratch.confirmAutomations"');
    expect(componentSource).toContain('"settings.data.scratch.automations"');
    // the list and the move both see the saved automations
    expect(scratchRs).toMatch(/users\.extend\(automation_users\(&store\.settings\.automations\)\)/);
    expect(mainRs).toContain("scratch::kept_at_launch(&st.sessions, &st.settings.automations)");
  });

  it("the api, the backend and the browser mock name the same commands", () => {
    for (const cmd of ["list_scratch_leftovers", "scratch_disk_size", "trash_scratch_folders"]) {
      expect(apiSource).toContain(`"${cmd}"`);
      expect(mainRs).toContain(`scratch::${cmd},`);
      expect(scratchRs).toContain(`fn ${cmd}(`);
      expect(mockSource).toContain(`"${cmd}"`);
    }
  });

  it("lists nothing until asked, and asks before anything goes", () => {
    const html = renderToStaticMarkup(createElement(ScratchSettings, { lang: "en" }));
    expect(html).toContain(">Find<");
    expect(html).toContain("Folders left behind");
    expect(html).not.toContain("<ul");
    // the only removal waits for the confirm
    const confirm = componentSource.indexOf('if (!(await confirmDialog(message, title, { yes: "move" }))) return;');
    expect(confirm).toBeGreaterThan(0);
    expect(componentSource.indexOf("api.trashScratchFolders(")).toBeGreaterThan(confirm);
    expect(componentSource.match(/api\.trashScratchFolders\(/g)).toHaveLength(1);
    expect(settingsSource).toContain("<ScratchSettings lang={s.language} />");
  });

  it("the backend refuses what isn't the root's own and never deletes for good", () => {
    // each path is checked again (root's own real folder, no live session) before the remover runs
    expect(scratchRs).toMatch(/listed\(root, path\)\.and_then/);
    expect(scratchRs).toContain('if let Some(u) = users.iter().find(|u| u.live && u.paths.iter().any(|x| inside(x, &p)))');
    expect(scratchRs).toContain('"a session uses this folder"');
    // the Trash on both systems; no remove_dir_all outside the tests
    const code = scratchRs.slice(0, scratchRs.indexOf("#[cfg(test)]"));
    expect(code).toContain("trashItemAtURL_resultingItemURL_error");
    expect(code).toContain("FOF_ALLOWUNDO");
    expect(code).not.toContain("remove_dir_all");
  });

  it("has every string in both languages, without em dashes", () => {
    const en = Object.keys(dict.en).filter((k) => k.startsWith("settings.data.scratch."));
    expect(en.length).toBeGreaterThan(15);
    for (const k of en) {
      const tr = (dict.tr as Record<string, string>)[k];
      expect(tr, k).toBeTruthy();
      expect((dict.en as Record<string, string>)[k], k).not.toContain("—");
      expect(tr, k).not.toContain("—");
    }
  });
});
