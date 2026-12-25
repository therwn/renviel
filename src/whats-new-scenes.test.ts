// What's new draws each point of a release's notes over the picture of its
// topic (2026-12-07: the top of the modal shows a moving picture of
// what the point is about). The matcher is pure; these
// are the real notes of 0.0.44 and 0.0.45 in both languages.
import { describe, expect, it, vi } from "vitest";
import { SCENES, notesParts, scenesFor, topicScores, topicText, tourFor } from "./lib/whats-new-tour";
import { partsOf } from "./components/WhatsNewTour";
import { LIBRARY_SCENES } from "./components/WhatsNewScenes";
import { t } from "./i18n";
import tourSrc from "./components/WhatsNewTour.tsx?raw";
import scenesSrc from "./components/WhatsNewScenes.tsx?raw";
import css from "./styles.css?raw";

vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });

const EN_044 = [
  "- **Renviel's tools on every CLI.** OpenCode, Copilot, Cursor, Grok, Pi and Antigravity can read your other sessions and use the in-app browser too.",
  "- **The agent's browser** takes screenshots, reads network requests and runs read-only scripts you allow. With Verify after changes on, a card offers to check a change in the browser.",
  "- **Three sessions side by side.** A pane moves to its own window with what you typed.",
  "- **Thinking off** for models that can answer without thinking.",
  "- **/btw** answers from a copy of the session where the CLI can branch it, and says when it used a summary instead.",
  "- **Rewind on Codex** cuts Codex's own thread.",
  "- **Review threads:** reply to them and resolve them from the pull-request inbox.",
  "- **GitLab issues** start a session on their own branch.",
  "- **Window snapshots** can also attach the window's text. Computer use on Windows sees a window's controls, and typing into a password field is refused.",
  "- **Settings → Data** moves scratch folders left behind to the Trash. The in-app browser can open its developer tools.",
  "- **CLI updates** wait for the network after sleep instead of failing.",
].join("\n");
const TR_044 = [
  "- **Renviel'in araçları her CLI'da.** OpenCode, Copilot, Cursor, Grok, Pi ve Antigravity de diğer oturumlarınızı okuyabilir ve uygulama içi tarayıcıyı kullanabilir.",
  "- **Ajanın tarayıcısı** ekran görüntüsü alır, ağ isteklerini okur ve izin verdiğiniz salt okunur betikleri çalıştırır. Değişiklikten sonra doğrula açıksa bir kart değişikliği tarayıcıda denetlemeyi önerir.",
  "- **Yan yana üç oturum.** Bir bölme, yazdıklarınızla birlikte kendi penceresine taşınır.",
  "- **Düşünme kapalı:** düşünmeden yanıt verebilen modellerde.",
  "- **/btw** CLI'ın dallandırabildiği yerde oturumun bir kopyasından yanıt verir; özet kullandıysa bunu söyler.",
  "- **Codex'te geri sarma** Codex'in kendi konuşmasını keser.",
  "- **İnceleme yorumları:** pull request kutusundan yanıtlayın ve çözüldü olarak işaretleyin.",
  "- **GitLab issue'ları** kendi dalında bir oturum başlatır.",
  "- **Pencere görüntüleri** pencerenin metnini de ekleyebilir. Windows'ta bilgisayar kullanımı pencerenin denetimlerini görür; parola alanına yazma reddedilir.",
  "- **Ayarlar → Veri** geride kalan geçici klasörleri Çöp Kutusu'na taşır. Uygulama içi tarayıcı geliştirici araçlarını açabilir.",
  "- **CLI güncellemeleri** uykudan sonra başarısız olmak yerine ağı bekler.",
].join("\n");
const EN_045 = [
  "- **What's new comes up as soon as Renviel opens** after an update.",
  "- **The steps are easier to tell apart**, and a count shows where you are.",
  "- **Pointing at What's new holds it**, and it goes on when you move away. Any key but Escape stops it too.",
].join("\n");
const TR_045 = [
  "- **Yenilikler, güncellemeden sonra Renviel açılır açılmaz gelir.**",
  "- **Adımlar birbirinden kolayca ayrılır**, bir sayaç nerede olduğunuzu gösterir.",
  "- **Fare Yenilikler'in üzerindeyken durur**, uzaklaşınca devam eder. Escape dışında bir tuş da durdurur.",
].join("\n");

const scenes = (notes: string) => scenesFor(notesParts(notes));
const tt = ((k: string, v?: Record<string, unknown>) => t("en", k as never, v as never)) as never;

describe("what's new: a picture for each point", () => {
  it("0.0.44's points get their topics' pictures, the same in English and in Turkish", () => {
    const want = ["hub", "browser", "split", "chat", "terminal", "rewind", "review", "git", "security", "settings", "card"];
    expect(scenes(EN_044)).toEqual(want);
    expect(scenes(TR_044)).toEqual(want);
  });

  it("0.0.45's points get their topics' pictures, the same in English and in Turkish", () => {
    // What's new by name; "steps" alone aren't the tour's (an agent's, a
    // donut's), so the second is the version's; "any key but Escape" the keys
    expect(scenes(EN_045)).toEqual(["tour", "version", "keys"]);
    expect(scenes(TR_045)).toEqual(["tour", "version", "keys"]);
  });

  it("older real points get their topic, or the version's picture, not a word's other sense", () => {
    const p = (title: string, line = "") => ({ title, line });
    const one = (title: string, line = "") => scenesFor([p(title, line)])[0];
    // 0.0.29: a task's current step is a scheduled task, not What's new
    expect(one("Scheduled tasks is now a page of cards: a running task shows its current step and a bar of the time so far against how long it usually takes; each task card shows its last runs, when it runs next and a switch")).toBe("schedule");
    // 0.0.34 and the dev mock's 0.0.7: steps that aren't the tour's
    expect(one("A donut's slice steps out when you point at it and its value rolls into the middle")).toBe("version");
    expect(one("Steps in plain words", "No more raw tool names and paths.")).toBe("version");
    // 0.0.22: a visual "updated in place" is the chat, not an update to download
    expect(one("Visuals in the chat can be updated in place, keep their own state, send text to the message box, and be saved or copied as a picture")).toBe("chat");
    expect(one("Charts update in place")).toBe("version");
    // 0.0.21 / 0.0.31 / 0.0.37: "cut off", "lighter", "at once" aren't settings or speed
    expect(one("An opened picture fits the window instead of being cut off")).not.toBe("settings");
    expect(one("Icons are drawn with a lighter stroke, in every window and on the website")).toBe("version");
    expect(one("Changes to your avatar in Settings show at once but are kept only when you save; Cancel puts it back as it was")).toBe("settings");
    // API keys are a secret, not the keyboard
    expect(one("API keys stay in the Keychain")).toBe("security");
    expect(one("API anahtarlarınız saklanır")).toBe("security");
    // updates that come and install still are
    expect(one("CLI updates wait for the network")).toBe("terminal");
    expect(one("Updates in one card")).toBe("card");
    // 0.0.27: a picker's field taking the focus "when it opens" isn't Renviel launching
    expect(one("The emoji picker's search field takes the focus when it opens")).not.toBe("launch");
    expect(one("Opens maximized")).toBe("launch");
  });

  it("the same point in English and in Turkish gets the same picture", () => {
    const same: [string, string, string][] = [
      // Turkish softens a stem's last consonant before an ending (p→b, k→g/ğ)
      ["Your account, renamed", "Hesabınız yeniden adlandırıldı", "account"],
      ["Your subscription shows", "Aboneliğiniz görünür", "account"],
      ["A colour of your own", "Kendi renginiz", "backgrounds"],
      ["The notch shows it", "Çentiğin altında görünür", "progress"],
      ["Its option is kept", "Seçeneği saklanır", "settings"],
      // 0.0.42, 0.0.41, 0.0.39: these were apart before
      ["Guards without a face", "Yüzsüz koruma kartları", "security"],
      ["Labels you can read|The names under the icons sit on light pills, so they read in light and dark mode.", "Okunan etiketler|Simgelerin altındaki adlar açık renkli zeminlerin üzerinde; açık ve koyu temada okunur.", "backgrounds"],
      ["Opens maximized|Renviel's window fills the screen when it opens.", "Ekranı doldurarak açılır|Renviel'in penceresi açılırken ekranı doldurur.", "launch"],
    ];
    const part = (s: string) => ({ title: s.split("|")[0], line: s.split("|")[1] ?? "" });
    for (const [en, tr, want] of same) {
      expect(scenesFor([part(en)]), en).toEqual([want]);
      expect(scenesFor([part(tr)]), tr).toEqual([want]);
    }
  });

  it("weighs a whole release's points quickly", () => {
    const many = notesParts([EN_044, EN_045, TR_044, TR_045, EN_044, TR_044].join("\n"));
    expect(many.length).toBeGreaterThan(40);
    const t0 = performance.now();
    const out = scenesFor(many);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(out).toHaveLength(many.length);
    // never the same picture twice in a row but the version's
    for (let k = 1; k < out.length; k++) if (out[k] !== "version") expect(out[k]).not.toBe(out[k - 1]);
    // the parts the modal shows are weighed in full: the same answer as before
    expect(scenesFor(notesParts(EN_044).slice(0, 5))).toEqual(["hub", "browser", "split", "chat", "terminal"]);
  });

  it("the parts shown pick their pictures too, the last one naming the rest", () => {
    const parts = partsOf({ version: "0.0.44", own: null, notes: notesParts(EN_044) }, tt);
    // "And 7 more" stands for several topics: the version's picture
    expect(parts.map((p) => p.scene)).toEqual(["hub", "browser", "split", "chat", "version"]);
    expect(parts[4].title).toBe("And 7 more");
    // a release of exactly MAX_PARTS points shows each over its own topic
    expect(partsOf({ version: "0.0.44", own: null, notes: notesParts(EN_044).slice(0, 5) }, tt).map((p) => p.scene)).toEqual(["hub", "browser", "split", "chat", "terminal"]);
    // with no notes it says it updated, over the version
    expect(partsOf({ version: "0.0.44", own: null, notes: [] }, tt).map((p) => p.scene)).toEqual(["version"]);
  });

  it("never the same picture twice in a row while another fits; the version's where none does", () => {
    const p = (title: string, line = "") => ({ title, line });
    // the second fits git too: it takes git rather than review again
    expect(scenesFor([p("Review threads"), p("Review comments on pull requests")])).toEqual(["review", "git"]);
    // the second fits only review: the version's picture instead of the same twice
    expect(scenesFor([p("Review threads"), p("Diff review")])).toEqual(["review", "version"]);
    // nothing fits
    expect(scenesFor([p("A plain point", "With a second sentence.")])).toEqual(["version"]);
    // a picture shown before gives way to a fresh one that fits as well
    expect(scenesFor([p("The terminal"), p("Faster settings"), p("Terminal settings")])).toEqual(["terminal", "speed", "settings"]);
  });

  it("is pure and deterministic", () => {
    const parts = notesParts(EN_044);
    expect(scenesFor(parts)).toEqual(scenesFor(parts));
    expect(scenesFor([])).toEqual([]);
  });

  it("matches words without case or Turkish marks, at a word's start", () => {
    expect(topicText("İnceleme Yorumları")).toBe("inceleme yorumlari");
    expect(topicText("Güncelleme, çöp, şimdi")).toBe("guncelleme, cop, simdi");
    expect(topicText("What’s new")).toBe("what's new");
    // Microsoft's OS isn't a window
    expect(topicText("Computer use on Windows")).toBe("computer use on msw");
    expect(topicScores({ title: "Tarayıcıda yeni sekme", line: "" }).map((s) => s.scene)).toEqual(["browser", "tabs"]);
    // inside a word doesn't count: "status" has no "tus", "session" no "ses"
    expect(topicScores({ title: "The status of a session", line: "" })).toEqual([]);
    // "gitti" is Turkish for "went", not git
    expect(topicScores({ title: "Hata gitti", line: "" })).toEqual([]);
    // a word in the title counts twice what one in the line does
    expect(topicScores({ title: "Terminal", line: "The browser" })).toEqual([
      { scene: "terminal", score: 2 },
      { scene: "browser", score: 1 },
    ]);
  });
});

describe("what's new: the library of pictures", () => {
  it("draws every scene: 0.0.38's four in the tour, the rest in the library", () => {
    const own = ["card", "launch", "progress", "tour"];
    for (const s of own) expect(tourSrc).toContain(`case "${s}":`);
    expect([...own, ...LIBRARY_SCENES].sort()).toEqual([...SCENES].sort());
    expect(LIBRARY_SCENES.length).toBeGreaterThanOrEqual(12);
    // any scene the tour doesn't draw itself comes from the library
    expect(tourSrc).toContain("return <LibraryScenePicture scene={scene} />;");
  });

  it("loops with the part, stands still with reduced motion, in the text colour", () => {
    // one loop per part (WhatsNewTour's DUR)
    expect(tourSrc).toContain("const DUR = 5200;");
    expect(css).toContain(".tour-lib { --t: 5.2s; }");
    expect(css).toContain(':root[data-motion="reduce"] .tour-lib * { animation: none !important; }');
    // monochrome: no colour of their own beyond the theme's tokens
    expect(scenesSrc).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(|hsl\(|(text|bg|border)-(red|green|blue|amber|yellow|orange|emerald|sky|violet)-/i);
    const lib = css.slice(css.indexOf(".tour-lib { --t: 5.2s; }"), css.indexOf("/* the notch island with nothing to follow"));
    expect(lib.length).toBeGreaterThan(1000);
    expect(lib).not.toMatch(/(?<![\w-])(red|green|blue|orange|purple)\b/);
  });

  it("draws its glyphs on the type scale: a mockup's marks and numbers as bars and dots", () => {
    const lib = css.slice(css.indexOf(".tour-lib { --t: 5.2s; }"), css.indexOf("/* the notch island with nothing to follow"));
    // no font size of the library's own (the scale's floor is 11px, ui-chrome.md "Type scale")
    expect(lib).not.toMatch(/font-size/);
    expect(css).not.toMatch(/\.tl-mono/);
    expect(scenesSrc).not.toMatch(/tl-mono|fontSize|text-\[/);
    // the command typed is text, at the caption size
    expect(scenesSrc).toContain("font-mono text-caption");
  });

  it("topics goes through four of the pictures in What's new's own card, a quarter each", () => {
    expect(LIBRARY_SCENES).toContain("topics");
    expect(scenesSrc).toContain('const TOPIC_TURNS: LibraryScene[] = ["browser", "terminal", "git", "settings"];');
    // a quarter of the part each (5.2 s / 4), built up inside its quarter
    // the scaled box itself is centred in the 100px slot (a grid would start it at the top)
    expect(css).toContain(".tl-mini { --t: 1.3s; position: absolute; left: 50%; top: 50%; width: max-content; transform: translate(-50%, -50%) scale(0.5); }");
    expect(scenesSrc).not.toMatch(/tl-topic absolute inset-0 grid place-items-center/);
    // at half size text would fall under 11px: the minis draw none
    const mini = (name: string) => {
      const at = scenesSrc.indexOf(`function ${name}(`);
      return scenesSrc.slice(at, scenesSrc.indexOf("\nfunction ", at + 1));
    };
    expect(scenesSrc).toContain("const MINI: Partial<Record<LibraryScene, () => ReactNode>> = { terminal: () => <Terminal mini /> };");
    expect(scenesSrc).toContain("const Draw = MINI[s] ?? DRAW[s];");
    for (const name of ["Browser", "Git", "Settings"]) expect(mini(name), name).not.toMatch(/>[^<>{}\s][^<>{}]*</);
    // the terminal's text only outside its mini branch
    const term = mini("Terminal");
    const minis = [...term.matchAll(/\{mini \? \(([\s\S]*?)\) : /g)].map((m) => m[1]);
    expect(minis).toHaveLength(2);
    for (const m of minis) expect(m).not.toMatch(/>[^<>{}\s][^<>{}]*<|npm test|128/);
    expect(term).toContain("{mini ? <Prompt /> : ");
    // still (reduced motion): the first quarter of the bar full, as its picture is
    expect(css).toContain(".tour-lib .tour-seg-0 { transform: scaleX(1); }");
    for (const k of [0, 1, 2, 3]) expect(css).toContain(`@keyframes tl-topic-${k} {`);
    // still (reduced motion): the first one, finished
    expect(css).toContain(".tl-topic { opacity: 0;");
    expect(css).toContain(".tl-topic-0 { opacity: 1;");
    // no note's words pick it: only a release's own item names it
    const p = (title: string) => ({ title, line: "" });
    expect(scenesFor([p("A picture for every topic"), p("Topics in turn")])).not.toContain("topics");
  });

  it("backgrounds draws every kind in dots, as the feature does, and 0.0.46 says it in Settings' words", () => {
    const at = css.indexOf("/* backgrounds: a gradient");
    const bg = css.slice(at, css.indexOf(".tl-bg {", at));
    for (const k of ["bgx-dotfade", "bgx-lines", "bgx-grid", "bgx-grain", "bgx-halftone"]) {
      const rule = bg.slice(bg.indexOf(`.${k}`), bg.indexOf("}", bg.indexOf(`.${k}`) + k.length + 3) + 1);
      expect(rule, k).toContain("radial-gradient(circle");
      expect(rule, k).not.toMatch(/(?<!-)linear-gradient\((?!160deg)/);
    }
    expect(t("en", "tour.046.backgrounds.title")).toBe("More backgrounds");
    expect(t("tr", "tour.046.backgrounds.title")).toBe("Daha fazla arka plan");
    expect(t("tr", "tour.046.backgrounds.p1")).toBe("Geçiş, çizgiler, ızgara ya da kumlanma");
    expect(t("en", "tour.046.backgrounds.p1")).toBe("A gradient, lines, a grid or grain");
  });

  it("a release's own items can name any scene; 0.0.46 shows backgrounds, the topics' pictures and tabs", () => {
    const items = tourFor("0.0.46")!;
    expect(items.map((i) => i.scene)).toEqual(["backgrounds", "topics", "tabs"]);
    for (const it of items) expect(SCENES).toContain(it.scene);
  });
});
