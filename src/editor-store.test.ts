import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditableFile } from "./api";

// read_file answers come from `reads` (held until released); saves are recorded
let reads: Array<{ path: string; resolve: (f: EditableFile) => void }> = [];
const saves: Array<{ path: string; real: string | undefined }> = [];

vi.mock("./api", () => ({
  api: {
    readFile: (path: string) => new Promise<EditableFile>((resolve) => reads.push({ path, resolve })),
    saveEditorFile: (path: string, _text: string, _crlf: boolean, _expected: string | null, real?: string) => {
      saves.push({ path, real });
      return Promise.resolve("v-saved");
    },
  },
}));

const { editorState, openFile, renamePath, saveFile, updateText, adoptFile } = await import("./lib/editor-store");

const file = (text: string, real: string): EditableFile => ({ text, crlf: false, version: `v:${text}`, real });
const flush = () => new Promise((r) => setTimeout(r, 0));
function answer(path: string, f: EditableFile) {
  const i = reads.findIndex((r) => r.path === path);
  expect(i).toBeGreaterThanOrEqual(0);
  reads.splice(i, 1)[0].resolve(f);
}

describe("editor store: the file a tab opened", () => {
  beforeEach(() => {
    reads = [];
    saves.length = 0;
  });

  it("a save right after a rename waits for the re-read: it never goes out with no file to check", async () => {
    const sid = "s-rename";
    openFile(sid, "/w/a.md");
    answer("/w/a.md", file("one", "/real/w/a.md"));
    await flush();
    updateText(sid, "/w/a.md", "edited");
    renamePath(sid, "/w/a.md", "/w/b.md");
    const saving = saveFile(sid, "/w/b.md");
    await flush();
    expect(saves).toEqual([]);
    answer("/w/b.md", file("one", "/real/w/b.md"));
    expect(await saving).toBe("ok");
    expect(saves).toEqual([{ path: "/w/b.md", real: "/real/w/b.md" }]);
  });

  it("a clean tab whose path now leads elsewhere keeps its file until the person opens the new one", async () => {
    const sid = "s-moved";
    openFile(sid, "/w/notes.md");
    answer("/w/notes.md", file("notes", "/real/w/notes.md"));
    await flush();
    // the turn's `done` re-reads: the entry is a link to ~/.zshrc now
    openFile(sid, "/w/notes.md");
    answer("/w/notes.md", file("zsh", "/home/.zshrc"));
    await flush();
    const b = editorState(sid).files[0].buffer!;
    expect(b).toMatchObject({ text: "notes", real: "/real/w/notes.md", movedTo: "/home/.zshrc" });
    updateText(sid, "/w/notes.md", "mine");
    await saveFile(sid, "/w/notes.md");
    // the save still names the file the tab opened: write_file refuses it
    expect(saves).toEqual([{ path: "/w/notes.md", real: "/real/w/notes.md" }]);
    // only the person's own "Open that file" takes the new one
    const adopting = adoptFile(sid, "/w/notes.md");
    answer("/w/notes.md", file("zsh", "/home/.zshrc"));
    await adopting;
    expect(editorState(sid).files[0].buffer).toMatchObject({ text: "zsh", real: "/home/.zshrc" });
    expect(editorState(sid).files[0].buffer!.movedTo).toBeUndefined();
  });
});
