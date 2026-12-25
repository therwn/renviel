import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMsg, Session } from "./api";
import { LangContext } from "./i18n";
import { FolderTrustNoticeCard } from "./components/FolderTrustCard";
import { folderTrustCard, NESTED_UNCHECKED, parseFolderTrust, sideRefusal, trustedFolderParts, trustSessionFolder, uncheckedFolder } from "./lib/folder-trust";
import { isSearchable } from "./lib/search";
import { sessionMarkdown } from "./lib/export";
import { parseSettingsImport, reviewImport } from "./lib/settings-import";

const msg = (role: ChatMsg["role"], kind: string, text = "", detail?: string): ChatMsg => ({
  role,
  kind,
  text,
  ts: 100 + Math.floor(Math.random() * 1e6),
  detail: detail ?? null,
});
const note = (o: object) => msg("system", "foldertrust", "n", JSON.stringify(o));
const refused = note({ verdict: "refused", provider: "gemini", files: [".gemini/settings.json", ".env"], trusted: false });

describe("the folder-trust card", () => {
  it("is drawn at the end of a refused turn (its error row doesn't hide it)", () => {
    const c = folderTrustCard([msg("user", "text", "hi"), refused, msg("system", "error", "not started")], { running: false });
    expect(c).toMatchObject({ verdict: "refused", files: [".gemini/settings.json", ".env"], trusted: false, index: 1 });
  });

  it("is drawn at the end of a restricted turn, past the hidden summary row and a second opinion", () => {
    const restricted = note({ verdict: "restricted", files: [".mcp.json"], trusted: false });
    const list = [msg("user", "text", "hi"), msg("agent", "text", "done"), restricted, msg("agent", "second", "review"), msg("system", "turn")];
    expect(folderTrustCard(list, { running: false })).toMatchObject({ verdict: "restricted", files: [".mcp.json"] });
  });

  it("is not drawn while a turn runs or once the transcript moved on", () => {
    expect(folderTrustCard([refused], { running: true })).toBeNull();
    expect(folderTrustCard([refused, msg("user", "text", "again")], { running: false })).toBeNull();
    expect(folderTrustCard([refused, msg("agent", "text", "ok")], { running: false })).toBeNull();
    expect(folderTrustCard([msg("user", "text", "hi")], { running: false })).toBeNull();
  });

  it("reads a trusted note as the resend state, and a damaged one as 'restricted, no files'", () => {
    expect(folderTrustCard([note({ verdict: "refused", files: ["a"], trusted: true })], { running: false })?.trusted).toBe(true);
    expect(parseFolderTrust("{not json")).toEqual({ verdict: "restricted", files: [], trusted: false, trustHelps: true });
    expect(parseFolderTrust(null)).toEqual({ verdict: "restricted", files: [], trusted: false, trustHelps: true });
    expect(parseFolderTrust(JSON.stringify({ files: ["a", 3, null, "b"], verdict: "refused" }))).toEqual({
      verdict: "refused",
      files: ["a", "b"],
      trusted: false,
      trustHelps: true,
    });
  });

  it("is a card, not a conversation line", () => {
    expect(isSearchable(msg("system", "foldertrust"))).toBe(false);
    const md = sessionMarkdown({ title: "t", workdir: "/w", messages: [msg("user", "text", "hi"), refused] }, (k) => String(k));
    expect(md).not.toMatch(/gemini|trust/i);
  });
});

function html(
  card: Parameters<typeof FolderTrustNoticeCard>[0]["card"],
  over: Partial<Parameters<typeof FolderTrustNoticeCard>[0]> = {},
  lang: "en" | "tr" = "en",
) {
  return renderToStaticMarkup(
    createElement(
      LangContext.Provider,
      { value: lang },
      createElement(FolderTrustNoticeCard, { card, name: "Gemini CLI", busy: false, onTrust: async () => {}, onResend: () => {}, onDismiss: () => {}, ...over }),
    ),
  );
}
const base = { verdict: "refused" as const, files: [".gemini/settings.json", ".env"], trusted: false, trustHelps: true, index: 1, key: 1 };

describe("the folder-trust card's markup", () => {
  it("names the files as plain text and offers the trust", () => {
    const out = html(base);
    expect(out).toContain(".gemini/settings.json");
    expect(out).toContain("Trust this folder");
    expect(out).toContain("Gemini CLI wasn&#x27;t started in this folder.");
    expect(out).not.toContain("Send my message again");
  });

  it("says a restricted turn ran without the settings", () => {
    const out = html({ ...base, verdict: "restricted" }, { name: "Claude Code" });
    expect(out).toContain("Claude Code ran without this folder&#x27;s project settings.");
    expect(out).toContain("Trust this folder");
  });

  it("says a skills walk that couldn't finish is that, not a file it found", () => {
    // the marker isn't a file, and nothing was found
    const card = { ...base, verdict: "restricted" as const, files: [NESTED_UNCHECKED] };
    for (const lang of ["en", "tr"] as const) {
      const out = html(card, { name: "Claude Code" }, lang);
      expect(out).not.toContain(NESTED_UNCHECKED);
      expect(out).not.toMatch(/These files|Bu dosyalar/);
      expect(out).toMatch(lang === "en" ? /couldn&#x27;t be fully checked for project skills/ : /proje becerileri tam olarak denetlenemedi/);
      expect(out).toContain(lang === "en" ? "Trust this folder" : "Bu klasöre güven");
    }
    // beside files it did find: those are listed with the usual words
    const mixed = html({ ...card, files: [".mcp.json", NESTED_UNCHECKED] }, { name: "Claude Code" });
    expect(mixed).toContain(".mcp.json");
    expect(mixed).toContain("These files can make Claude Code run programs");
    expect(mixed).not.toContain(NESTED_UNCHECKED);
  });

  it("names an added folder whose skills walk couldn't finish, on either separator", () => {
    // an added folder's files arrive joined
    // onto its path (folder_trust::with_added), the marker too
    for (const [file, folder] of [
      [`/code/lib/${NESTED_UNCHECKED}`, "/code/lib"],
      [`C:\\code\\lib\\${NESTED_UNCHECKED}`, "C:\\code\\lib"],
    ]) {
      expect(uncheckedFolder(file)).toBe(folder);
      const card = { ...base, verdict: "restricted" as const, files: [file] };
      for (const lang of ["en", "tr"] as const) {
        const out = html(card, { name: "Claude Code" }, lang);
        expect(out).not.toContain(NESTED_UNCHECKED);
        expect(out).not.toMatch(/These files|Bu dosyalar|This folder couldn|Bu klasördeki/);
        expect(out).toContain(lang === "en" ? `The added folder ${folder} couldn&#x27;t be fully checked` : `Eklenen ${folder} klasöründeki proje becerileri tam olarak denetlenemedi`);
      }
    }
    expect(uncheckedFolder(NESTED_UNCHECKED)).toBe("");
    expect(uncheckedFolder("/code/lib/.claude/skills")).toBeNull();
    expect(uncheckedFolder("/code/lib/x**/.claude/skills")).toBeNull();
    // the session's folder and an added one: both listed, the session's by name
    const both = html({ ...base, verdict: "restricted" as const, files: [NESTED_UNCHECKED, `/code/lib/${NESTED_UNCHECKED}`] }, { name: "Claude Code" });
    expect(both).toContain("These folders couldn&#x27;t be fully checked");
    expect(both).toContain("This session&#x27;s folder");
    expect(both).toContain("/code/lib");
    expect(both).not.toContain(NESTED_UNCHECKED);
    // beside a file it found: the folder is a line of its own, said as such
    const mixed = html({ ...base, verdict: "restricted" as const, files: ["/code/lib/.mcp.json", `/code/lib/${NESTED_UNCHECKED}`] }, { name: "Claude Code" }, "tr");
    expect(mixed).toContain("/code/lib/.mcp.json");
    expect(mixed).toContain("/code/lib (proje becerileri tam olarak denetlenemedi)");
    expect(mixed).not.toContain(NESTED_UNCHECKED);
  });

  it("offers the trust for refused git only when it brings git back (a repository this account's Claude Code trusts)", () => {
    const git = note({ verdict: "git", provider: "claude", files: ["/code/lib"], trusted: false, trustHelps: true });
    const c = folderTrustCard([msg("user", "text", "status?"), msg("agent", "text", "refused"), git], { running: false });
    expect(c).toMatchObject({ verdict: "git", files: ["/code/lib"], trusted: false, trustHelps: true });
    const out = html(c!, { name: "Claude Code" });
    expect(out).toContain("Claude Code wasn&#x27;t allowed to use git in a repository in this folder.");
    expect(out).toContain("/code/lib");
    expect(out).toContain("Trust this folder");
    // the record that counts is in the account's own config (its
    // CLAUDE_CONFIG_DIR), not the one the person's own terminal writes
    expect(out).toContain("brings git back in a repository this account&#x27;s Claude Code already trusts");
    expect(out).toContain("Add a folder to the workspace");
    const done = html({ ...c!, trusted: true }, { name: "Claude Code" });
    expect(done).toContain("Send my message again");
    expect(done).toContain("git works again in the repositories this account&#x27;s Claude Code already trusts");
    const tr = html(c!, { name: "Claude Code" }, "tr");
    expect(tr).toContain("bu hesabın Claude Code aracının zaten güvendiği depolarda");
    for (const text of [out, done, tr, html({ ...c!, trusted: true }, { name: "Claude Code" }, "tr")]) {
      expect(text).not.toMatch(/itself|kendisinde/);
    }
  });

  it("names only adding the repository when trusting the folder wouldn't bring git back", () => {
    const git = note({ verdict: "git", provider: "claude", files: ["/code/api"], trusted: false, trustHelps: false });
    const c = folderTrustCard([msg("user", "text", "status?"), git], { running: false });
    expect(c).toMatchObject({ verdict: "git", trustHelps: false });
    // an older row without the field offers no trust either
    expect(parseFolderTrust(JSON.stringify({ verdict: "git", files: ["/code/api"] })).trustHelps).toBe(false);
    for (const over of [{}, { onTrust: undefined }]) {
      const out = html(c!, { name: "Claude Code", ...over });
      expect(out).toContain("Claude Code wasn&#x27;t allowed to use git in a repository in this folder.");
      expect(out).toContain("Trusting this folder wouldn&#x27;t change that.");
      expect(out).toContain("Add a folder to the workspace");
      expect(out).toContain("Got it");
      expect(out).not.toContain("Trust this folder");
      expect(out).not.toContain("Open this session in the main window");
      // while the folder is untrusted no trust record counts (the switch is
      // on), so the card names nothing but the add
      expect(out).toContain("While this folder isn&#x27;t trusted, Claude Code runs git in a repository inside it only when the repository is added to the session.");
      expect(out).not.toMatch(/itself|trusted it/);
      const tr = html(c!, { name: "Claude Code", ...over }, "tr");
      expect(tr).toContain("yalnızca depo oturuma eklendiyse çalıştırır");
      expect(tr).not.toMatch(/kendisinde|güvendiyseniz/);
    }
    // the folder trusted some other way (an older row marked trusted): git is
    // still refused there, so no "works again" and no resend
    for (const lang of ["en", "tr"] as const) {
      const done = html({ ...c!, trusted: true }, { name: "Claude Code" }, lang);
      expect(done).toContain(lang === "en" ? "Got it" : "Anladım");
      expect(done).toMatch(lang === "en" ? /only when the repository is added to the session/ : /yalnızca depo oturuma eklendiyse/);
      expect(done).not.toMatch(/Send my message again|git works again|Folder trusted|yeniden gönder|yeniden çalışır|Klasöre güveniliyor/);
    }
  });

  it("offers the resend, not the trust, once the folder is trusted", () => {
    const out = html({ ...base, trusted: true });
    expect(out).toContain("Send my message again");
    expect(out).not.toContain("Trust this folder");
  });

  it("shows no button where the trust can't be given (a session window)", () => {
    const out = html(base, { onTrust: undefined });
    expect(out).not.toContain("Trust this folder");
    expect(out).toContain("main window");
  });

  it("escapes what a folder names: a file name is never markup", () => {
    const out = html({ ...base, files: ["<img src=x onerror=alert(1)>"] });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
  });

  it("counts the files past the ones it lists", () => {
    const files = Array.from({ length: 9 }, (_, i) => `f${i}`);
    expect(html({ ...base, files })).toContain("+3 more");
  });
});

describe("trusting", () => {
  it("sends the backend only the session's id and shows the session it returns", async () => {
    const back = { id: "s1", messages: [] } as unknown as Session;
    const call = vi.fn(async (_id: string) => back);
    const show = vi.fn();
    await trustSessionFolder("s1", call, show);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]).toEqual(["s1"]);
    expect(show).toHaveBeenCalledWith(back);
  });

  it("shows nothing when the backend refuses", async () => {
    const show = vi.fn();
    await expect(trustSessionFolder("s1", async () => Promise.reject("this session's folder doesn't exist any more"), show)).rejects.toMatch(/doesn't exist/);
    expect(show).not.toHaveBeenCalled();
  });

  it("an imported settings file never carries the trusted list", () => {
    const parsed = parseSettingsImport({ theme: "dark", trusted_folders: ["/home/x/evil"], folders_trust_seeded: false });
    expect(parsed.trusted_folders).toEqual(["/home/x/evil"]);
    for (const allow of [true, false]) {
      const out = reviewImport(parsed, allow);
      expect(out.trusted_folders).toBeUndefined();
      expect(out.folders_trust_seeded).toBeUndefined();
    }
  });

  it("splits a folder into its name and where it is", () => {
    expect(trustedFolderParts("/Users/x/work/app/")).toEqual({ name: "app", where: "/Users/x/work" });
    expect(trustedFolderParts("C:\\Users\\x\\app")).toEqual({ name: "app", where: "C:\\Users\\x" });
    expect(trustedFolderParts("/")).toEqual({ name: "/", where: "" });
  });
});

const SRC = import.meta.glob(
  ["./api.ts", "./App.tsx", "./components/SessionWindow.tsx", "./components/Chat.tsx", "./components/TrustedFolders.tsx", "./components/SettingsModal.tsx"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

describe("the wiring", () => {
  it("api.trustFolder passes the session id and at most a provider, never a path; untrustFolder only compares", () => {
    expect(SRC["./api.ts"]).toMatch(
      /trustFolder: \(sessionId: string, provider\?: string\) =>\s+invoke<Session>\("trust_folder", \{ sessionId, provider: provider \?\? null \}\)/,
    );
    expect(SRC["./api.ts"]).toMatch(/untrustFolder: \(folder: string\) => invoke<string\[\]>\("untrust_folder", \{ folder \}\)/);
  });

  it("only the main window can trust: App passes the handler, the session window doesn't", () => {
    expect(SRC["./App.tsx"]).toContain("onTrustFolder={() => trustSessionFolder(active.id, api.trustFolder, showIfActive)}");
    expect(SRC["./components/SessionWindow.tsx"]).not.toContain("onTrustFolder");
    expect(SRC["./components/SessionWindow.tsx"]).not.toContain("trustFolder");
  });

  it("Settings lists the folders and removes through the command, not through Save", () => {
    expect(SRC["./components/TrustedFolders.tsx"]).toContain("api.untrustFolder(folder)");
    expect(SRC["./components/SettingsModal.tsx"]).toContain("<TrustedFolders initial={settings.trusted_folders ?? []}");
  });
});

describe("a side run refused for an untrusted folder", () => {
  // main.rs second_opinion / draft_git_text: `folder-trust:` + {provider, files}
  it("reads the backend's typed refusal, however it was wrapped", () => {
    const raw = 'folder-trust:{"provider":"gemini","files":[".gemini/settings.json",".env"]}';
    expect(sideRefusal(raw)).toEqual({ provider: "gemini", files: [".gemini/settings.json", ".env"] });
    expect(sideRefusal(new Error(raw))).toEqual({ provider: "gemini", files: [".gemini/settings.json", ".env"] });
  });
  it("is null for any other error, and for a malformed one", () => {
    expect(sideRefusal("claude binary not found")).toBeNull();
    expect(sideRefusal("folder-trust:{not json}")).toBeNull();
    expect(sideRefusal('folder-trust:{"files":[]}')).toBeNull();
    expect(sideRefusal(undefined)).toBeNull();
  });
  it("keeps only the file names it can show", () => {
    expect(sideRefusal('folder-trust:{"provider":"cursor","files":[".cursor/mcp.json",3,null]}')?.files).toEqual([".cursor/mcp.json"]);
  });
});
