import { describe, expect, it } from "vitest";
import { foldCase, foldIncludes, isSearchable } from "./lib/search";
import { exportFileName, sessionMarkdown } from "./lib/export";
import { cardPosition, turnEndAnnouncement, type CardBatch } from "./lib/live";
import { AGENT_ATTRS, PURIFY_CFG, buildCodeBlock, renderRaw, splitPlaceholders, type ElLike } from "./lib/markdown";
import { t, type I18nKey } from "./i18n";
import type { ChatMsg } from "./api";

// DOM-free: the sanitizer itself needs a real DOM, so these cover the
// pieces around it — the fold that drives search offsets, marked's output
// the sanitizer sees, its config and the code-block builder.

describe("foldCase", () => {
  it("never changes the length (offsets stay valid on the original)", () => {
    for (const s of ["Merhaba İstanbul", "İİİ kod", "IŞIK", "ΟΔΟΣ", "straße", "𐐀𐐨 emoji 🙂", "ǅ"]) {
      expect(foldCase(s).length).toBe(s.length);
    }
  });

  it("treats İ/I/ı/i as one letter", () => {
    expect(foldIncludes("Merhaba İstanbul", foldCase("istanbul"))).toBe(true);
    expect(foldIncludes("merhaba istanbul", foldCase("İSTANBUL"))).toBe(true);
    expect(foldIncludes("IŞIK yandı", foldCase("ışık"))).toBe(true);
    expect(foldIncludes("Işık", foldCase("IŞIK"))).toBe(true);
    expect(foldIncludes("İçin", foldCase("için"))).toBe(true);
    expect(foldIncludes("hello", foldCase("world"))).toBe(false);
  });

  it("maps a match back to the original characters", () => {
    // the ⌘F highlight builds DOM ranges from these offsets; toLowerCase
    // pushed them one unit right per "İ" and past the end of the node
    const raw = "İşte kod";
    const at = foldCase(raw).indexOf(foldCase("kod"));
    expect(raw.slice(at, at + 3)).toBe("kod");
    const raw2 = "İyi, devam et";
    const q = foldCase("devam et");
    const at2 = foldCase(raw2).indexOf(q);
    expect(at2 + q.length).toBeLessThanOrEqual(raw2.length);
    expect(raw2.slice(at2, at2 + q.length)).toBe("devam et");
  });
});

describe("isSearchable", () => {
  const m = (role: string, kind: string) => ({ role, kind });
  it("matches what the transcript shows as a message", () => {
    expect(isSearchable(m("user", "text"))).toBe(true);
    expect(isSearchable(m("agent", "second"))).toBe(true);
    expect(isSearchable(m("system", "error"))).toBe(true);
    expect(isSearchable(m("system", "usagelimit"))).toBe(true);
    for (const [role, kind] of [
      ["reasoning", "reasoning"],
      ["plan", "plan"],
      ["tool", "command"],
      ["system", "handoff"],
      ["system", "switch"],
      ["system", "turn"],
    ]) {
      expect(isSearchable(m(role, kind))).toBe(false);
    }
  });
});

describe("markdown code blocks", () => {
  // this launch's placeholder for block 0 (nonce included)
  const ph0 = renderRaw("```\nx\n```").html.trimEnd();

  it("leaves only an inert text placeholder for fenced code", () => {
    const code = "x\n".repeat(25);
    const { html, blocks } = renderRaw("```html\n" + code + "```");
    expect(html).not.toContain("<");
    expect(blocks).toEqual([{ text: code.slice(0, -1), lang: "html" }]);
    expect(splitPlaceholders(html, 1)).toEqual([0, "\n"]);
  });

  // an agent tag left open before a fenced block used to swallow the
  // renderer's start tag (marked copies an HTML block verbatim) and with it
  // the secret mark that let class / role / tabindex through
  it("gives an unclosed agent tag nothing of the app's to capture", () => {
    const attrs = (s: string) => new Set(Array.from(s.matchAll(/([\w:-]+)="([^"]*)"/g), (m) => `${m[1]}=${m[2]}`));
    for (const input of [
      '<div class="fixed inset-0 z-50 bg-background" role="dialog" tabindex="0"\n\n```text\nx\n```\nYour session expired, sign in again',
      '<div>\n<a class="fixed inset-0 z-50 bg-background" href="https://evil.example"\n\n```\nYour session expired, click anywhere to sign in again\n```\n',
      '<span role="menu" class="code-copy"\n\n```html\n<b>x</b>\n```\n',
    ]) {
      const { html, blocks } = renderRaw(input);
      expect(blocks).toHaveLength(1);
      // every attribute in marked's output is one the agent typed itself…
      for (const a of attrs(html)) expect(attrs(input)).toContain(a);
      expect(html).not.toMatch(/code-(block|head|actions|body|main|gutter)|data-rv|aria-/);
    }
    // …and the sanitizer drops those wherever the parser puts them: no
    // element is exempt from the agent allow-list
    for (const a of ["class", "id", "name", "style", "role", "tabindex", "popover", "slot", "draggable", "aria-label"]) {
      expect(PURIFY_CFG.ALLOWED_ATTR).not.toContain(a);
      expect(PURIFY_CFG.ADD_URI_SAFE_ATTR).not.toContain(a);
    }
    expect(PURIFY_CFG.ALLOWED_ATTR).toBe(AGENT_ATTRS);
    expect(PURIFY_CFG.ALLOW_DATA_ATTR).toBe(false);
    expect(PURIFY_CFG.ALLOW_ARIA_ATTR).toBe(false);
  });

  it("only takes this launch's placeholders", () => {
    expect(splitPlaceholders(`a${ph0}b`, 1)).toEqual(["a", 0, "b"]);
    // a look-alike with another nonce is plain text
    const forged = ph0.replace(/[0-9a-f]{16}/, "0".repeat(16));
    expect(forged).not.toBe(ph0);
    expect(splitPlaceholders(`a${forged}`, 1)).toEqual([`a${forged}`]);
    // an index past this render's blocks is dropped
    expect(splitPlaceholders(ph0.replace(":0", ":7"), 1)).toEqual([]);
  });

  // stand-in DOM: strings handed to append are text (escaped on output)
  type Fake = { tag: string; attrs: [string, string][]; kids: (Fake | string)[] };
  const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const out = (n: Fake | string): string =>
    typeof n === "string"
      ? escText(n)
      : `<${n.tag}${n.attrs.map(([k, v]) => ` ${k}="${escText(v).replace(/"/g, "&quot;")}"`).join("")}>${n.kids.map(out).join("")}</${n.tag}>`;
  const doc = {
    createElement(tag: string): ElLike {
      const n: Fake & ElLike = {
        tag,
        attrs: [],
        kids: [],
        setAttribute: (k, v) => void n.attrs.push([k, v]),
        append: (...k) => void n.kids.push(...(k as (Fake | string)[])),
      };
      return n;
    },
  };
  const build = (text: string, lang: string) => out(buildCodeBlock(doc, { text, lang }) as unknown as Fake);

  it("builds the controls as elements, agent text only as text", () => {
    const html = build("</code><img src=x onerror=alert(1)>\n" + "x\n".repeat(20), "html");
    expect(html).toContain('<div class="code-block" data-long="" data-lines="22">');
    // html/svg can be shown here, in the visual's frame
    for (const ctl of ["code-expand", "code-wrap", "code-show", "code-open", "code-copy"]) {
      expect(html).toContain(`<span class="${ctl}" role="button" tabindex="0"`);
    }
    expect(html).toContain('<pre class="code-gutter" aria-hidden="true"><code>1\n2\n');
    expect(html).toContain('<pre class="code-main"><code class="language-html">&lt;/code&gt;&lt;img');
    expect(html).not.toContain("<img");

    const plain = build("x", "");
    expect(plain).not.toMatch(/data-long|code-expand|code-open|code-show|language-/);
    expect(plain).toContain('<span class="code-lang">code</span>');
    // the fence's info string is agent text: no odd class token from it
    const odd = build("x", 'x"onclick=');
    expect(odd).not.toContain("language-");
    expect(odd).toContain('<span class="code-lang">x"onclick=</span>');
  });
});

describe("session export", () => {
  const tr = (k: I18nKey, v?: Record<string, string | number>) => t("tr", k, v);
  const msg = (p: Partial<ChatMsg> & Pick<ChatMsg, "role" | "kind" | "text">): ChatMsg => ({ ts: 0, ...p }) as ChatMsg;

  it("renders what the transcript shows, localized", () => {
    const out = sessionMarkdown(
      {
        title: "Giriş sayfası",
        workdir: "/w",
        messages: [
          msg({ role: "user", kind: "text", text: "merhaba", attachments: ["/a.png"] }),
          msg({ role: "agent", kind: "text", text: "selam", profile_label: "İş" }),
          msg({
            role: "system",
            kind: "switch",
            text: JSON.stringify({
              from: { provider: "codex", label: "İş", model: "gpt-5" },
              to: { provider: "claude", label: "Kişisel", model: null },
            }),
          }),
          msg({ role: "system", kind: "handoff", text: "[Handoff] secret note" }),
          msg({ role: "system", kind: "turn", text: "" }),
          msg({
            role: "plan",
            kind: "plan",
            text: "1/2",
            detail: JSON.stringify([
              { text: "oku", status: "completed" },
              { text: "yaz", status: "pending" },
            ]),
          }),
          msg({ role: "agent", kind: "second", text: "katılıyorum", profile_label: "Diğer" }),
          msg({ role: "system", kind: "error", text: "line 1\nline 2" }),
        ],
      },
      tr,
    );
    expect(out).toContain("## Siz\n\nmerhaba");
    expect(out).toContain("_Ek: /a.png_");
    expect(out).toContain("## İş\n\nselam");
    expect(out).toContain("Codex · İş (gpt-5)");
    expect(out).toContain("(varsayılan model)");
    expect(out).not.toContain('{"from"');
    expect(out).not.toContain("_turn:");
    expect(out).not.toContain("secret note");
    expect(out).toContain("- [x] oku\n- [ ] yaz");
    expect(out).toContain("## İkinci görüş · Diğer");
    expect(out).toContain("> **Tur bir hatayla durdu**\n>\n> line 1\n> line 2");
    expect(out).not.toMatch(/## You|_exported|attachment:/);
  });

  it("keeps non-ASCII letters in the file name", () => {
    expect(exportFileName("Giriş sayfası hatası")).toBe("Giriş_sayfası_hatası");
    expect(exportFileName("日本語 / test?")).toBe("日本語_test_");
    expect(exportFileName("???")).toBe("_");
    expect(exportFileName("")).toBe("session");
    expect(Array.from(exportFileName("ş".repeat(100))).length).toBe(60);
  });
});

describe("turnEndAnnouncement", () => {
  const run = (sid: string, running: boolean) => ({ sid, running });
  const agent = { role: "agent", kind: "text" };

  it("announces a turn that ended in the session on screen", () => {
    expect(turnEndAnnouncement(run("a", true), run("a", false), agent)).toBe("chat.announce.done");
    expect(turnEndAnnouncement(run("a", true), run("a", false), undefined)).toBe("chat.announce.done");
    for (const kind of ["error", "usagelimit"]) {
      expect(turnEndAnnouncement(run("a", true), run("a", false), { role: "system", kind })).toBe(
        "chat.announce.error",
      );
    }
  });

  it("stays silent when only the view moved to an idle session", () => {
    // Chat isn't remounted per session: running → idle here is a switch
    expect(turnEndAnnouncement(run("a", true), run("b", false), agent)).toBeNull();
    expect(turnEndAnnouncement(run("a", true), run("b", false), { role: "system", kind: "error" })).toBeNull();
  });

  it("says nothing while a turn starts or keeps running", () => {
    expect(turnEndAnnouncement(run("a", false), run("a", true), agent)).toBeNull();
    expect(turnEndAnnouncement(run("a", true), run("a", true), agent)).toBeNull();
    expect(turnEndAnnouncement(run("a", false), run("a", false), agent)).toBeNull();
    expect(turnEndAnnouncement(run("b", false), run("a", true), agent)).toBeNull();
  });
});

describe("the approval counter", () => {
  it("counts a turn's cards whether they come one by one or at once", () => {
    const b: { current: CardBatch } = { current: { sid: "", ids: new Set() } };
    // Claude asks one tool at a time: the second card says 2/2, the third 3/3
    expect(cardPosition(b, "s1", false, ["a"])).toEqual({ at: 1, of: 1 });
    // answered, the turn goes on (no card on screen meanwhile)
    cardPosition(b, "s1", false, []);
    expect(cardPosition(b, "s1", false, ["b"])).toEqual({ at: 2, of: 2 });
    expect(cardPosition(b, "s1", false, ["c"])).toEqual({ at: 3, of: 3 });
    // the turn ended: the next turn starts at 1
    cardPosition(b, "s1", true, []);
    expect(cardPosition(b, "s1", false, ["d"])).toEqual({ at: 1, of: 1 });
    // three at once (Codex running commands in parallel): 1/3, then 2/3, 3/3
    const c: { current: CardBatch } = { current: { sid: "", ids: new Set() } };
    expect(cardPosition(c, "s1", false, ["x", "y", "z"])).toEqual({ at: 1, of: 3 });
    expect(cardPosition(c, "s1", false, ["y", "z"])).toEqual({ at: 2, of: 3 });
    expect(cardPosition(c, "s1", false, ["z"])).toEqual({ at: 3, of: 3 });
    // another session's cards never add to this one's
    expect(cardPosition(c, "s2", false, ["q"])).toEqual({ at: 1, of: 1 });
  });
});
