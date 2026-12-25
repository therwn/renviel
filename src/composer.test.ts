// Group 5 (the composer and model choice): stash, follow-up, favourites,
// fallback model, Fast mode, transcript view modes.
import { describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "./api";

vi.mock("./api", () => ({ api: {} }));

const { followUpAction } = await import("./lib/steer");
const { transcriptView, viewOpenness, TRANSCRIPT_VIEWS } = await import("./lib/transcript-view");
const { favoriteModels, isFavorite, toggleFavorite, FAVORITES_MAX } = await import("./lib/models");
const { loadStash, plainAttachment, removeStashed, restoreInto, stashDraft, stashPreview, takeStashed, STASH_KEY, STASH_MAX } =
  await import("./lib/stash");
const { noticeText } = await import("./lib/notice");
const { parseSettingsImport } = await import("./lib/settings-import");
const { t, dict } = await import("./i18n");
const modelRs = (await import("../src-tauri/src/model.rs?raw")).default;
const engineRs = (await import("../src-tauri/src/engine.rs?raw")).default;

const T = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    raw: m,
  };
}

describe("the composer stash", () => {
  it("keeps drafts newest first, at most STASH_MAX", () => {
    const st = memoryStore();
    expect(stashDraft({ text: "   ", attachments: [] }, st)).toBeNull();
    for (let i = 0; i < STASH_MAX; i++) expect(stashDraft({ text: `d${i}`, attachments: [] }, st, i)?.dropped).toBe(false);
    const full = stashDraft({ text: "newest", attachments: [] }, st, 99);
    expect(full?.dropped).toBe(true);
    const list = loadStash(st);
    expect(list).toHaveLength(STASH_MAX);
    expect(list[0].text).toBe("newest");
    expect(list.some((x) => x.text === "d0")).toBe(false);
  });

  it("restores into the composer and leaves the stash", () => {
    const st = memoryStore();
    const a = stashDraft({ text: "fix the bug", attachments: ["/Users/x/.renviel/attachments/abc-shot.png"], from: "Session" }, st)!;
    const b = stashDraft({ text: "other", attachments: [] }, st)!;
    const got = takeStashed(a.item.id, st)!;
    expect(got.from).toBe("Session");
    expect(loadStash(st).map((x) => x.id)).toEqual([b.item.id]);
    expect(takeStashed(a.item.id, st)).toBeNull();
    expect(restoreInto({ text: "already typed  ", attachments: ["/a.png"] }, got)).toEqual({
      text: "already typed\n\nfix the bug",
      attachments: ["/a.png", "/Users/x/.renviel/attachments/abc-shot.png"],
    });
    expect(restoreInto({ text: "", attachments: [] }, got).text).toBe("fix the bug");
    removeStashed(b.item.id, st);
    expect(loadStash(st)).toEqual([]);
  });

  it("reads back only plain absolute attachment paths", () => {
    expect(plainAttachment("/Users/x/.renviel/attachments/a.png")).toBe(true);
    expect(plainAttachment("C:\\Users\\x\\.renviel\\attachments\\a.png")).toBe(true);
    expect(plainAttachment("relative/a.png")).toBe(false);
    expect(plainAttachment("/Users/x/../../etc/passwd")).toBe(false);
    expect(plainAttachment("/tmp/a\nb")).toBe(false);
    const st = memoryStore();
    st.setItem(
      STASH_KEY,
      JSON.stringify([
        { id: "1", text: "t", attachments: ["/ok.png", "../bad", 5], at: 1 },
        { id: 2, text: "no id" },
        "junk",
        { id: "3", text: "", attachments: [] },
      ])
    );
    expect(loadStash(st)).toEqual([{ id: "1", text: "t", attachments: ["/ok.png"], at: 1, from: undefined }]);
    st.setItem(STASH_KEY, "{not json");
    expect(loadStash(st)).toEqual([]);
  });

  it("previews one line", () => {
    expect(stashPreview({ text: "a\n\nb   c", attachments: [] })).toBe("a b c");
    expect(stashPreview({ text: "x".repeat(80), attachments: [] }, 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("Enter while a turn runs (follow-up)", () => {
  const go = (pref: string, invert: boolean, steerable = true, hasAttachments = false) =>
    followUpAction({ pref, invert, steerable, hasAttachments });
  it("Enter follows the setting, ⌘Enter does the other", () => {
    expect(go("queue", false)).toBe("queue");
    expect(go("queue", true)).toBe("steer");
    expect(go("steer", false)).toBe("steer");
    expect(go("steer", true)).toBe("queue");
    // unknown or unset = queue
    expect(go("", false)).toBe("queue");
  });
  it("queues what a turn can't take", () => {
    expect(go("steer", false, false)).toBe("queue");
    expect(go("queue", true, false)).toBe("queue");
    expect(go("steer", false, true, true)).toBe("queue");
  });
});

describe("favourite models", () => {
  const m = (slug: string): ModelInfo => ({ slug, display_name: slug, description: "", efforts: [] });
  it("stars and unstars per provider, bounded", () => {
    let f = toggleFavorite(undefined, "claude", "opus");
    f = toggleFavorite(f, "codex", "gpt-5");
    expect(isFavorite(f, "claude", "opus")).toBe(true);
    expect(isFavorite(f, "codex", "opus")).toBe(false);
    f = toggleFavorite(f, "claude", "opus");
    expect(f).toEqual([{ provider: "codex", model: "gpt-5" }]);
    expect(toggleFavorite(f, "claude", "--yolo")).toEqual(f);
    expect(toggleFavorite(f, "claude", "a b")).toEqual(f);
    let many = f;
    for (let i = 0; i < FAVORITES_MAX + 5; i++) many = toggleFavorite(many, "claude", `m${i}`);
    expect(many).toHaveLength(FAVORITES_MAX);
  });
  it("lists the starred models the CLI lists, in star order", () => {
    const favs = [
      { provider: "claude", model: "sonnet" },
      { provider: "codex", model: "opus" },
      { provider: "claude", model: "gone" },
      { provider: "claude", model: "opus" },
    ];
    expect(favoriteModels(favs, "claude", [m("opus"), m("sonnet"), m("haiku")]).map((x) => x.slug)).toEqual(["sonnet", "opus"]);
    expect(favoriteModels(favs, "claude", null)).toEqual([]);
  });
  it("the backend bounds and checks them too", () => {
    expect(modelRs).toContain("pub const FAVORITES_MAX: usize = 30;");
    expect(modelRs).toMatch(/invalid favourite model/);
  });
});

describe("Claude's fallback model", () => {
  it("words the CLI's model_fallback notice", () => {
    const d = JSON.stringify({ code: "model_fallback", from: "claude-opus-4-7", to: "claude-sonnet-5-5" });
    expect(noticeText("Switched to Sonnet", d, T)).toBe("claude-sonnet-5-5 answered because claude-opus-4-7 was busy");
    expect(noticeText("Switched", JSON.stringify({ code: "model_fallback" }), T)).toBe("Switched");
  });
  it("only Claude turns of vendor accounts pass --fallback-model", () => {
    expect(engineRs).toMatch(/fn claude_fallback\([^)]*\)[^{]*\{\s*if profile\.provider != Provider::Claude \|\| profile\.endpoint\.is_some\(\)/);
  });
});

describe("the transcript view", () => {
  it("knows four modes, anything else is normal", () => {
    expect(TRANSCRIPT_VIEWS).toEqual(["normal", "thinking", "verbose", "answers"]);
    expect(transcriptView("loud")).toBe("normal");
    expect(viewOpenness("normal")).toEqual({ thinking: false, steps: false, hideSteps: false });
    expect(viewOpenness("thinking")).toEqual({ thinking: true, steps: false, hideSteps: false });
    expect(viewOpenness("verbose")).toEqual({ thinking: true, steps: true, hideSteps: false });
    expect(viewOpenness("answers")).toEqual({ thinking: false, steps: false, hideSteps: true });
  });
});

describe("wiring", () => {
  it("only the main window writes the composer's settings or opens New session", async () => {
    const sw = (await import("./components/SessionWindow.tsx?raw")).default;
    const sp = (await import("./components/SplitPane.tsx?raw")).default;
    for (const src of [sw, sp]) {
      for (const prop of ["onFavorites", "onTranscriptView", "onSendAndNew", "onSteerText"]) expect(src).not.toContain(prop);
    }
    const app = (await import("./App.tsx?raw")).default;
    // a typed message joins a running turn only where canSteer says so
    expect(app).toMatch(/onSteerText=\{\s*canSteer\(/);
  });
  it("⌘⌥Enter keeps 'then a new session' through the compact offer", async () => {
    const chat = (await import("./components/Chat.tsx?raw")).default;
    const submit = chat.slice(chat.indexOf("const submit = (opts?:"), chat.indexOf("// ---- the stash"));
    expect(submit).toMatch(/setCompactOffer\(\{[\s\S]*andNew: !!opts\?\.andNew,/);
    const offer = chat.slice(chat.indexOf("const acceptCompactOffer = async"), chat.indexOf("useEffect(() => setPicker(null)"));
    // the CLI's own /compact (queued message), Renviel's compaction, and "Send as it is"
    expect(offer.match(/if \(o\.andNew\) props\.onSendAndNew\?\.\(\);/g)).toHaveLength(3);
  });
  it("a refused steer is queued, never dropped", async () => {
    const app = (await import("./App.tsx?raw")).default;
    expect(app).toMatch(/api\.steerTurn\(sid, text\)\.catch\(\(e\) => \{\s*enqueue\(sid, text, \[\]\)/);
  });
});

describe("the New session dialog's first message", () => {
  it("a refused send keeps the text as the new session's draft", async () => {
    const { sendFirst } = await import("./lib/new-session");
    const kept: [string, string][] = [];
    const keep = (sid: string, text: string) => void kept.push([sid, text]);
    // send_message refused (billing off, a key or the CLI missing): sendTo says false
    expect(await sendFirst("s1", "fix the build", async () => false, keep)).toBe("draft");
    expect(kept).toEqual([["s1", "fix the build"]]);
    // a send that throws, or no sender at all, keeps it too
    expect(await sendFirst("s2", "a", async () => Promise.reject(new Error("x")), keep)).toBe("draft");
    expect(await sendFirst("s3", "b", () => undefined, keep)).toBe("draft");
    expect(kept.map((k) => k[0])).toEqual(["s1", "s2", "s3"]);
    // sent: nothing kept, and the sender ran once
    const sends: string[] = [];
    expect(await sendFirst("s4", "c", async (sid) => (sends.push(sid), true), keep)).toBe("sent");
    expect(sends).toEqual(["s4"]);
    expect(kept).toHaveLength(3);
  });
  it("'started' is said only once the message went out, and a dialog that made nothing stays open", async () => {
    const app = (await import("./App.tsx?raw")).default;
    const create = app.slice(app.indexOf("const createSession = useCallback("), app.indexOf("const sendTo = useCallback("));
    // the first message goes only through sendFirst (a refusal becomes a draft)
    expect(create).not.toMatch(/void sendToRef\.current\?\.\(/);
    expect(create).toMatch(/r === "sent"\s*\?\s*toast\.success\(tt\("composer\.bgStarted"/);
    expect(create).toContain('tt("composer.bgDraft"');
    // the start view (2026-11-27; it was the New session dialog): a start that
    // made nothing keeps what was typed
    const sv = (await import("./components/StartView.tsx?raw")).default;
    const start = sv.slice(sv.indexOf("const start = async"), sv.indexOf("const folderLabel"));
    expect(start).toMatch(/const made = await onStart\(/);
    expect(start.indexOf("if (made === null) return;")).toBeGreaterThan(0);
    expect(start.indexOf("if (made === null) return;")).toBeLessThan(start.indexOf('setText("")'));
    expect(T("composer.bgDraft", { title: "x" })).toContain("draft");
  });
});

describe("settings import", () => {
  it("takes the composer's choices, typed", () => {
    const got = parseSettingsImport({
      theme: "dark",
      follow_up: "steer",
      transcript_view: "verbose",
      model_favorites: [{ provider: "claude", model: "opus" }],
      fallback_models: { claude: "claude-sonnet-5-5" },
    });
    expect(got.follow_up).toBe("steer");
    expect(got.transcript_view).toBe("verbose");
    expect(got.model_favorites).toEqual([{ provider: "claude", model: "opus" }]);
    expect(got.fallback_models).toEqual({ claude: "claude-sonnet-5-5" });
    expect(() => parseSettingsImport({ theme: "dark", follow_up: "now" })).toThrow();
    expect(() => parseSettingsImport({ theme: "dark", fallback_models: { claude: "--yolo" } })).toThrow();
    expect(() => parseSettingsImport({ theme: "dark", model_favorites: [{ provider: "claude", model: "-x" }] })).toThrow();
  });
  it("every string is in both languages", () => {
    const en = Object.keys(dict.en).filter((k) => k.startsWith("composer."));
    const tr = Object.keys(dict.tr).filter((k) => k.startsWith("composer."));
    expect(en.length).toBeGreaterThan(20);
    expect(tr.sort()).toEqual(en.sort());
    for (const k of en) expect((dict.en as Record<string, string>)[k]).not.toMatch(/—/);
  });
});
