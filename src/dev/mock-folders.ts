// Dev only (plain browser, no Tauri): the demo session with extra folders.
//
// `?folders` gives the demo session two extra folders the agent edited and one
// that couldn't be tracked, so the grouped turn footer, the Changes panel, the
// History row and the Undo confirmation can be looked at. Options (comma
// separated): `dialog` shows native confirmations as an overlay that stays up
// until it is answered (a screenshot can see it); `fail` makes the first Undo
// stop half way (the second folder can't be written) so the "second Undo
// finishes the rest" path shows. Mirrors main.rs turn_diff / session_diff /
// undo_preview / undo_turn for turns with `extra` (multi_folder.rs).

const API = "/tmp/api-server";
const LIB = "/tmp/shared-lib";
const MONO = "/tmp/huge-monorepo";

const options = () => (new URLSearchParams(location.search).get("folders") ?? "").split(",").filter(Boolean);
export const foldersMode = () => new URLSearchParams(location.search).has("folders");

type Turn = {
  pre?: string;
  post?: string;
  files?: { path: string; status: string; added: number; removed: number }[];
  files_total?: number;
  reverted?: boolean;
  workdir?: string;
  extra?: Folder[];
};
type Folder = { workdir: string; pre?: string; post?: string; files?: Turn["files"]; files_total?: number; reverted?: boolean; skipped?: string };

const undoable = (e: Folder) => !e.reverted && !e.skipped && !!e.pre && !!e.post && !!e.files?.length;

/** Adds a second request to the demo session whose turn changed files in the
 *  session's own folder and in two extra folders (a third one was too large). */
export function seedFolders(session: Record<string, any>) {
  const ts = Math.floor(Date.now() / 1000);
  session.extra_dirs = [API, LIB, MONO];
  session.messages.push(
    { role: "user", kind: "text", text: "Also make the API issue the PKCE challenge and share the token helper.", ts: ts - 120 },
    { role: "tool", kind: "Edit", text: "src/auth/middleware.ts", ts: ts - 110 },
    { role: "tool", kind: "Edit", text: `${API}/routes/session.ts`, ts: ts - 100 },
    {
      role: "agent",
      kind: "text",
      text: "Done. The middleware calls the new challenge route in the API, and the token helper lives in the shared library.",
      ts: ts - 90,
      provider: "codex",
      profile_label: "Work",
      turn: {
        duration_ms: 48_000,
        steps: 6,
        tokens_in: 21_400,
        tokens_out: 1_900,
        model: "gpt-5.5",
        effort: "low",
        workdir: session.workdir,
        pre: "a0",
        post: "a1",
        files: [{ path: "src/auth/middleware.ts", status: "M", added: 8, removed: 2 }],
        extra: [
          {
            workdir: API,
            pre: "b0",
            post: "b1",
            files: [
              { path: "routes/session.ts", status: "M", added: 14, removed: 3 },
              { path: "routes/pkce.ts", status: "A", added: 30, removed: 0 },
            ],
          },
          { workdir: LIB, pre: "c0", post: "c1", files: [{ path: "src/token.ts", status: "M", added: 5, removed: 1 }] },
          { workdir: MONO, skipped: "too-large" },
        ],
      },
    },
  );
}

let failedOnce = false;

/** An overlay standing in for the native confirmation: stays until answered. */
function overlay(title: string, message: string): Promise<string> {
  return new Promise((resolve) => {
    const el = document.createElement("div");
    el.id = "mock-dialog";
    el.style.cssText = "position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45)";
    const box = document.createElement("div");
    box.style.cssText = "width:min(560px,92vw);background:#262626;color:#eee;border-radius:12px;padding:18px 20px;font:13px/1.5 system-ui;box-shadow:0 10px 40px rgba(0,0,0,.5)";
    const h = document.createElement("div");
    h.style.fontWeight = "600";
    h.textContent = title;
    const pre = document.createElement("pre");
    pre.style.cssText = "white-space:pre-wrap;font:inherit;margin:10px 0 14px";
    pre.textContent = message;
    const row = document.createElement("div");
    row.style.textAlign = "right";
    for (const [label, answer] of [["No", "No"], ["Yes", "Yes"]] as const) {
      const b = document.createElement("button");
      b.textContent = label;
      b.dataset.answer = answer;
      b.style.cssText = "margin-left:8px;padding:4px 14px;border-radius:6px;border:1px solid #555;background:#333;color:#eee";
      b.onclick = () => {
        el.remove();
        resolve(answer);
      };
      row.append(b);
    }
    box.append(h, pre, row);
    el.append(box);
    document.body.append(el);
  });
}

/** The commands this mock answers for turns with extra folders; undefined =
 *  not ours (the caller's own switch handles it). Wrapped so a handled `null`
 *  can be told from "not handled". */
export function mockFolders(
  cmd: string,
  a: Record<string, any>,
  byId: (id: string) => Record<string, any>,
): { value: unknown } | undefined {
  if (!foldersMode()) return undefined;
  switch (cmd) {
    case "plugin:dialog|message":
      return options().includes("dialog") ? { value: overlay(String(a.title ?? ""), String(a.message ?? "")) } : undefined;
    // a file of an extra folder: its own checkpoints (`folder` names it)
    case "turn_diff":
    case "session_diff": {
      ((window as unknown as { __mockDiffs?: unknown[] }).__mockDiffs ??= []).push({ cmd, path: a.path, folder: a.folder ?? null });
      if (!a.folder) return undefined;
      const p = String(a.path);
      return {
        value: `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1,3 +1,4 @@\n // ${a.folder}\n-export const old = 1;\n+export const next = 2;\n+export const added = 3;\n`,
      };
    }
    case "read_file": {
      const p = String(a.path);
      if (!p.startsWith(`${API}/`) && !p.startsWith(`${LIB}/`)) return undefined;
      const text = `// ${p}\nexport const next = 2;\n`;
      return { value: { text, crlf: false, version: `v${text.length}` } };
    }
    case "undo_preview": {
      const t: Turn | undefined = byId(a.sessionId).messages[a.index]?.turn;
      if (!t) throw "this message has no turn summary";
      if (t.reverted) throw "already undone";
      const extra = (t.extra ?? []).filter(undoable);
      const own = t.pre && t.files?.length ? t.files : [];
      if (!own.length && !extra.length) throw "no checkpoint for this turn";
      // the API's session route was edited again after the turn
      const since: Record<string, string[]> = { [API]: ["routes/session.ts"] };
      return {
        value: {
          files: own,
          total: own.length,
          changed_since: [],
          ...(extra.length
            ? {
                workdir: own.length ? t.workdir : undefined,
                extra: extra.map((e) => ({ workdir: e.workdir, files: e.files, total: e.files_total || e.files!.length, changed_since: since[e.workdir] ?? [] })),
              }
            : {}),
        },
      };
    }
    case "undo_turn": {
      const x = byId(a.sessionId);
      const t: Turn | undefined = x.messages[a.index]?.turn;
      if (!t) throw "this message has no turn summary";
      if (t.reverted) throw "already undone";
      const todo = (t.extra ?? []).filter(undoable);
      for (const e of todo) {
        // `fail`: the second folder can't be written the first time — the folders before it stay done
        if (options().includes("fail") && !failedOnce && e.workdir === LIB) {
          failedOnce = true;
          throw `${LIB}: Permission denied (os error 13). Already restored: ${todo.filter((d) => d.reverted).map((d) => d.workdir).join(", ")}. Undo again to finish the rest.`;
        }
        e.reverted = true;
      }
      t.reverted = true;
      return { value: structuredClone(x) };
    }
    default:
      return undefined;
  }
}
