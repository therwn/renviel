// What's new after an update (owner, 2026-12-01): each version's items carry
// their words in every language the app speaks, and a picture the tour draws.
import { describe, expect, it, beforeEach, vi } from "vitest";
import { MAX_PARTS, SCENES as ALL_SCENES, dropOldLine, notesParts, tourFor, tourVersions } from "./lib/whats-new-tour";
import { partsOf } from "./components/WhatsNewTour";
import appSrc from "./App.tsx?raw";
import tourSrc from "./components/WhatsNewTour.tsx?raw";
import frontSrc from "./lib/window-front.ts?raw";
import notesSrc from "./components/WhatsNewDialog.tsx?raw";
import css from "./styles.css?raw";
import { t } from "./i18n";
import { settings } from "./locales/settings";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});
vi.stubGlobal("window", { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} });

const SCENES = new Set<string>(ALL_SCENES);

describe("what's new", () => {
  beforeEach(() => store.clear());

  it("every item has its words in English and Turkish, and a known picture", () => {
    expect(tourVersions().length).toBeGreaterThan(0);
    for (const v of tourVersions()) {
      const items = tourFor(v)!;
      expect(items.length, v).toBeGreaterThan(0);
      // the parts under the picture stay countable at a glance
      expect(items.length, v).toBeLessThanOrEqual(5);
      expect(new Set(items.map((i) => i.id)).size, v).toBe(items.length);
      for (const it of items) {
        expect(SCENES.has(it.scene), `${v} ${it.id}`).toBe(true);
        expect(it.points.length, `${v} ${it.id}`).toBe(3);
        const keys = [it.title, it.line, ...it.points.map((p) => p.text), ...(it.setting ? [it.setting.label] : [])];
        for (const k of keys) {
          expect(settings.en as Record<string, string>, k).toHaveProperty(k);
          expect(settings.tr as Record<string, string>, k).toHaveProperty(k);
          expect(t("tr", k)).not.toBe(t("en", k));
        }
      }
    }
  });

  it("a version without items has no tour", () => {
    expect(tourFor("0.0.1")).toBeNull();
  });

  // 2026-12-02: the modal with pictures opens in the middle of
  // the window — not a line at the bottom of the session list
  it("opens by itself in the middle of the window after an update, with no line", () => {
    expect(appSrc).toContain("if (u) requestAnimationFrame(() => openTour(b.version, true, u.notes));");
    expect(appSrc).toContain("updateCard={<UpdateCard />}");
    expect(appSrc).not.toContain("WhatsNewLine");
    expect(tourSrc).not.toContain("WhatsNewLine");
    expect(tourSrc).toContain("<Dialog open");
    // the old line's stored version goes
    store.set("renviel-whats-new-line", "0.0.38");
    dropOldLine();
    expect(store.has("renviel-whats-new-line")).toBe(false);
  });

  // owner, 2026-12-07: each point over the picture of its topic, the
  // version's where none fits (whats-new-scenes.test.ts has the rest)
  it("a version without items shows its notes' points over their topics' pictures", () => {
    const notes = [
      "## What's new",
      "- **Suggestions in your avatar's voice.** Compacting and recaps come from your avatar.",
      "- **One switch.** Settings → Avatars turns them off.",
      "- A plain point. With a second sentence.",
      "Some prose that is not a point.",
      "",
      "<!-- lang: tr -->",
    ].join("\n");
    expect(notesParts(notes)).toEqual([
      { title: "Suggestions in your avatar's voice", line: "Compacting and recaps come from your avatar." },
      { title: "One switch", line: "Settings → Avatars turns them off." },
      { title: "A plain point", line: "With a second sentence." },
    ]);
    const tt = ((k: string, v?: Record<string, unknown>) => t("en", k as never, v as never)) as never;
    const parts = partsOf({ version: "0.0.42", own: null, notes: notesParts(notes) }, tt);
    expect(parts.map((p) => p.scene)).toEqual(["chat", "settings", "version"]);
    expect(parts.every((p) => p.points.length === 0)).toBe(true);
  });

  // 2026-12-07: a point of 0.0.45 whose bold start ran on after a comma
  // showed a line starting with that comma
  it("a bold start that runs on into its sentence is one title, the next sentence the line", () => {
    expect(notesParts("- **Fare Yenilikler'in üzerindeyken durur**, uzaklaşınca devam eder. Escape dışında bir tuş da durdurur.")).toEqual([
      { title: "Fare Yenilikler'in üzerindeyken durur, uzaklaşınca devam eder", line: "Escape dışında bir tuş da durdurur." },
    ]);
    expect(notesParts("- **The agent's browser** takes screenshots and reads requests. A card offers a check.")).toEqual([
      { title: "The agent's browser takes screenshots and reads requests", line: "A card offers a check." },
    ]);
    // a bold that runs on and is the whole point: a title alone
    expect(notesParts("- **Thinking off** for models that can answer without thinking.")).toEqual([{ title: "Thinking off for models that can answer without thinking", line: "" }]);
    // a title that ends in a colon keeps its line, capitalised
    expect(notesParts("- **Review threads:** reply to them from the inbox.")).toEqual([{ title: "Review threads", line: "Reply to them from the inbox." }]);
    // the usual form is unchanged, a capitalised line after a bold without a stop too
    expect(notesParts("- **Three sessions side by side.** A pane moves to its own window.")).toEqual([{ title: "Three sessions side by side", line: "A pane moves to its own window." }]);
    expect(notesParts("- **Yenilikler hemen açılır** Ağ beklenmez.")).toEqual([{ title: "Yenilikler hemen açılır", line: "Ağ beklenmez." }]);
  });

  it("keeps to five parts, the last naming the rest, and says it updated with no notes", () => {
    const tt = ((k: string, v?: Record<string, unknown>) => t("en", k as never, v as never)) as never;
    const many = Array.from({ length: 8 }, (_, k) => ({ title: `T${k}`, line: `L${k}` }));
    const parts = partsOf({ version: "0.0.42", own: null, notes: many }, tt);
    expect(parts.length).toBe(MAX_PARTS);
    expect(parts[4].title).toBe("And 4 more");
    expect(parts[4].line).toBe("T4 · T5 · T6 · T7");
    const none = partsOf({ version: "0.0.42", own: null, notes: [] }, tt);
    expect(none).toHaveLength(1);
    expect(none[0].title).toBe("Renviel is now 0.0.42");
    // a version's own items keep their pictures and points
    const own = partsOf({ version: "0.0.38", own: tourFor("0.0.38"), notes: [] }, tt);
    expect(own[0].scene).toBe("card");
    expect(own[0].points).toHaveLength(3);
  });

  // 2026-12-02
  it("strips code marks from a title, waits little for the notes, and gives each part its time", () => {
    expect(notesParts("- **`?update=fast` in the mock.** The download done at once.")).toEqual([{ title: "?update=fast in the mock", line: "The download done at once." }]);
    // the notes come from GitHub: not more than 1.5 s, then "Renviel is now X"
    expect(tourSrc).toContain("const NOTES_WAIT_MS = 1500;");
    expect(tourSrc).toContain("setTimeout(() => show(null, []), NOTES_WAIT_MS);");
    // notes that come later than that (or while the window is still behind
    // another) are put in, not dropped (2026-12-23: it stayed empty)
    expect(tourSrc).toContain("if (done) return fill(notes);");
    expect(tourSrc).toContain("setShown({ version: v, own, notes: parts });");
    expect(tourSrc).toContain("!s.own && !s.notes.length ? { ...s, notes: late } : s");
    // by itself, it waits while a text field has the keys
    expect(tourSrc).toContain("const unfront = whenInFront(() => (typing = whenNotTyping(reveal)));");
    // each part gets its whole DUR: the fill's own end moves on (2026-12-07)
    expect(tourSrc).toContain("onAnimationEnd={() => filled(k)}");
    expect(tourSrc).toContain("const items: Part[] | null = useMemo(");
    // the version picture's clearing has its colour
    expect(tourSrc).toContain('"--upd-pic": "color-mix(in srgb, var(--foreground) 5%, var(--card))"');
  });

  // 2026-12-07: the modal opens with the updated app, without a wait; the
  // steps' gaps were too faint to see; the timer pauses under the pointer
  // and resumes when it leaves
  describe("at once, apart, and still under the pointer", () => {
    it("opens as soon as the settings are read, not after a fixed wait or the account check", () => {
      expect(appSrc).not.toContain("WHATS_NEW_AFTER_MS");
      const built = appSrc.indexOf("const built = api.buildInfo();");
      const settingsRead = appSrc.indexOf("setSettings(st);", built);
      const opens = appSrc.indexOf("openTour(b.version, true, u.notes)", settingsRead);
      expect(built).toBeGreaterThan(0);
      expect(settingsRead).toBeGreaterThan(built);
      expect(opens).toBeGreaterThan(settingsRead);
      // the account check comes after: it waits on the network
      expect(appSrc.indexOf("setAccount(await api.getAccount());", built)).toBeGreaterThan(opens);
    });

    it("shows the notes the previous run kept without reading them again", () => {
      expect(tourSrc).toContain("const keptParts = kept ? notesParts(kept) : [];");
      expect(tourSrc).toContain("if (keptParts.length) return show(null, keptParts);");
      expect(tourSrc.indexOf("if (keptParts.length) return show(null, keptParts);")).toBeLessThan(tourSrc.indexOf("api.whatsNew(currentLang())"));
    });

    it("a text field that only has focus doesn't hold it, typing does", () => {
      expect(tourSrc).toContain("if (!editing(document.activeElement) || since >= TYPING_REST_MS) {");
      expect(tourSrc).toContain('window.addEventListener("keydown", () => (lastKey = performance.now()), true);');
    });

    it("draws the parts apart from each other, each easy to hit", () => {
      expect(tourSrc).toContain('className="flex items-center gap-1.5 px-5 pt-3.5" role="tablist"');
      expect(tourSrc).not.toContain("[&+&]:shadow-[inset_1px_0_0_var(--background)]");
      expect(tourSrc).toContain("relative flex h-3 flex-1 items-center rounded-full");
    });

    it("stops while the pointer is on the card, also one that opened under it", () => {
      expect(tourSrc).toContain("onPointerEnter={() => setPaused(true)}");
      expect(tourSrc).toContain("onPointerLeave={() => setPaused(false)}");
      // any move in the window sets it from the real target: a wrong guess ends there
      expect(tourSrc).toContain("if (el) setPaused(el.contains(e.target as Node));");
      expect(tourSrc).toContain('window.addEventListener("pointermove", move, true);');
      expect(tourSrc).toContain('animationPlayState: held ? "paused" : undefined');
      // no timer of its own that could run on while the fill is held
      expect(tourSrc).not.toContain("setTimeout(() => setI(");
      // right after a relaunch: the window says where the cursor is
      expect(tourSrc).toContain("cursorPosition(), win.innerPosition(), win.scaleFactor(), IS_MAC ? primaryMonitor() : null");
      expect(tourSrc).toContain("(c.x / cScale - at.x / scale) / zoom");
    });

    it("keys: arrows move with the focus, any other key but Escape stops the parts", () => {
      expect(tourSrc).toContain('if ((e.target as HTMLElement).getAttribute("role") === "tab") tabs.current[k]?.focus();');
      expect(tourSrc).toContain('if (e.key !== "Escape") setStopped(true);');
      expect(tourSrc).toContain("tabIndex={k === i ? 0 : -1}");
      // a 24 px target round the 12 px row
      expect(tourSrc).toContain("after:absolute after:inset-x-0 after:-inset-y-1.5");
      // one part: no "1/1"
      expect(tourSrc).toContain("{n > 1 && (");
    });

    // 2026-12-08: it closed in one frame, All notes flashed the window,
    // and a new part's picture and words swapped in one frame
    it("closes with its way out, keeping what it shows until the next opening", () => {
      expect(tourSrc).toContain("<Dialog open={open} onOpenChange={(o) => !o && close()}>");
      expect(tourSrc).toContain("const close = () => setOpen(false);");
      expect(tourSrc).not.toContain("setShown(null)");
      // the opening sets both
      expect(tourSrc).toMatch(/const reveal = \(\) => \{\s*if \(!live\) return;\s*setShown\(\{ version: v, own, notes: parts \}\);\s*setOpen\(true\);/);
      // the tour's card and dimmer have their own way in and out (unlayered:
      // they win over ui/dialog.tsx's animate-in / fade / zoom utilities)
      expect(tourSrc).toContain('overlayClassName={cn("tour-dim", toNotes && "tour-dim-cut")}');
      expect(tourSrc).toContain('className="tour-dlg w-[min(92vw,420px)]');
      expect(css).toContain('.tour-dlg[data-state="closed"] { animation: tour-dlg-out 0.16s ease-in both; }');
      expect(css).toContain('.tour-dim[data-state="closed"] { animation: tour-dim-out 0.16s ease-in both; }');
      expect(css).toContain('.tour-dim.tour-dim-cut[data-state="closed"] { animation: none; }');
      expect(css).toContain(':root[data-motion="reduce"] :is(.tour-dlg, .tour-dim) { animation: none; }');
    });

    it("All notes swaps the dimmers in one frame", () => {
      expect(tourSrc).toMatch(/setToNotes\(true\);\s*close\(\);\s*openWhatsNew\(\{ dimAtOnce: true \}\);/);
      // and the notes' dimmer is there at once, not fading in from clear
      expect(notesSrc).toContain('overlayClassName={dimAtOnce ? "dim-at-once" : undefined}');
      expect(css).toContain('.dim-at-once[data-state="open"] { animation: none; }');
      // a later opening fades its dimmer out again
      expect(tourSrc).toMatch(/setOpen\(true\);\s*setToNotes\(false\);/);
    });

    it("nothing moves on or listens while it closes", () => {
      expect(tourSrc).toContain("if (open && k === i && !stopped && !last) setI(k + 1);");
      expect(tourSrc.match(/if \(!version \|\| !open\) return;/g)?.length).toBe(2);
      expect(tourSrc.match(/\}, \[version, open\]\);/g)?.length).toBe(2);
    });

    it("a new part's picture and words fade in, the heights fixed", () => {
      expect(tourSrc).toContain('<div key={item.id} className="tour-in absolute inset-0">');
      expect(tourSrc).toContain("<Scene scene={item.scene} version={version} />");
      expect(tourSrc).toContain('<div key={item.id} className="tour-in-up">');
      expect(css).toContain(".tour-in { animation: tour-in 0.26s ease-out both; }");
      expect(css).toContain(".tour-in-up { animation: tour-in-up 0.2s ease-out both; }");
      expect(css).toContain(':root[data-motion="reduce"] :is(.tour-in, .tour-in-up) { animation: none; }');
      // still the same fixed heights
      expect(tourSrc).toContain('line-clamp-4 h-20');
      expect(tourSrc).toContain('<div className="mt-3 h-11">');
    });

    it("sets the app's language before What's new can read its notes", () => {
      const lang = appSrc.indexOf('setCurrentLanguage(st.language ?? "system");');
      expect(lang).toBeGreaterThan(appSrc.indexOf("setSettings(st);"));
      expect(lang).toBeLessThan(appSrc.indexOf("openTour(b.version, true, u.notes)"));
    });

    // owner, 2026-12-08: after a relaunch the window came up behind another
    // app's, and What's new played its parts through to nobody
    it("waits for the window to be in front, and holds its parts while it isn't", () => {
      // the opening by itself waits for the front, then for the typing to rest
      expect(tourSrc).toMatch(/if \(auto\) \{\s*let typing = \(\) => \{\};\s*const unfront = whenInFront/);
      // the parts stop while the window isn't in front, as under the pointer
      expect(tourSrc).toContain("const held = paused || !inFront;");
      expect(tourSrc).toContain('animationPlayState: held ? "paused" : undefined');
      expect(tourSrc).not.toContain('animationPlayState: paused ? "paused"');
      // what says it (lib/window-front.ts since 2026-12-09, shared with every
      // moving picture): the window's own word once it has one (a blur into a
      // visual's iframe or the in-app browser leaves the window in front),
      // the page's focus until then; a mock's null isn't a word
      expect(tourSrc).toContain('import { useInFront, whenInFront } from "@/lib/window-front";');
      // (a window that can never take the focus, the island, counts as in
      // front whenever it shows; a blur into the page's own iframe keeps it)
      expect(frontSrc).toContain("const v = (neverFocused || (winFocused ?? pageFocused)) && onScreen();");
      expect(frontSrc).toContain("pageFocused = inOwnFrame();");
      expect(frontSrc).toContain('document.addEventListener("visibilitychange"');
      expect(frontSrc).toContain('if (told || typeof f !== "boolean") return;');
      expect(frontSrc).toContain('if (typeof payload !== "boolean") return;');
      expect(tourSrc).not.toContain("setFront(false)");
      // a plain browser has no window to ask
      expect(frontSrc).toMatch(/const w = getCurrentWindow\(\);[\s\S]*?\} catch \{/);
    });
  });
});

