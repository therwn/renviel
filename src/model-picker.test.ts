import { describe, expect, it } from "vitest";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import appSrc from "./App.tsx?raw";
import css from "./styles.css?raw";
import { dict } from "./i18n";

// The model picker in two layers (owner, 2026-11-27): the effort in
// front, the accounts and their models behind it, rounder; a model of another account is asked, never
// switched by a stray click or Enter; "Add account…" at its foot.

const front = pickerSrc.slice(pickerSrc.indexOf('data-testid="picker-front"'), pickerSrc.indexOf('data-testid="picker-models"'));
const back = pickerSrc.slice(pickerSrc.indexOf('data-testid="picker-models"'), pickerSrc.indexOf("function LimitRing"));

describe("the model picker's front", () => {
  it("names the model with its level under it, and leads to the models", () => {
    expect(front).toContain("onClick={toModels}");
    // owner, 2026-12-24: the model over its level
    expect(front.indexOf('data-testid="picker-model"')).toBeGreaterThan(-1);
    expect(front.indexOf('data-testid="picker-model"')).toBeLessThan(front.indexOf('data-testid="effort-level"'));
    // owner, 2026-12-25: centred over the slider
    expect(front).toContain("grid grid-cols-[2rem_minmax(0,1fr)_2rem]");
    expect(front).toContain("flex-col items-center justify-self-center");
    expect(front).toContain('data-testid="effort-level"');
    expect(front).toContain("<ChevronRight");
    // the reset and Fast mode are round buttons at its two ends
    expect(front).toContain('data-testid="fast-mode"');
    expect(front).toContain('aria-label={t("chat.effort.resetAria")}');
  });

  it("has the slider alone: no row of names, no context or account rows", () => {
    const sec = pickerSrc.slice(pickerSrc.indexOf("function EffortSection("), pickerSrc.indexOf("/** Where a level sits"));
    expect(sec).not.toContain("effortName(o, t)");
    expect(sec).toContain("<EffortSlider");
    expect(front).not.toMatch(/Bağlam|chat\.picker\.account/);
    // a pill, the thumb taller than it
    expect(pickerSrc).toContain('"group/slider relative mt-1.5 h-6 cursor-pointer select-none rounded-full');
    expect(pickerSrc).toContain('"effort-thumb absolute top-1/2 h-[34px] w-8');
  });

  it("opens on the front from the chip, on the models with ⌘⇧M, and Esc steps back first", () => {
    expect(pickerSrc).toMatch(/seenSignal\.current = openSignal;\s*setLayer\("models"\);/);
    expect(pickerSrc).toMatch(/if \(o\) \{\s*setLayer\("level"\);/);
    expect(pickerSrc).toMatch(/onEscapeKeyDown=\{\(e\) => \{\s*if \(pending\) \{[\s\S]*?else if \(shownLayer === "models" && hasFront\) \{\s*e\.preventDefault\(\);\s*toFront\(\);/);
  });
});

// Owner, 2026-12-22: the panel slid with every level (the chip it hung from
// grows to the left with the level's name), out from under the pointer on the
// slider, so the level flickered; the tabs and the search box moved with the
// length of the list.
describe("the model picker holds still while it is used", () => {
  it("hangs from the chip as it was when the panel opened, at its right edge", () => {
    expect(pickerSrc).toContain("<PopoverAnchor virtualRef={anchor} />");
    expect(pickerSrc).toContain("new DOMRect(c.right - openWidth.current, c.top, openWidth.current, c.height)");
    // every way in goes through openPanel, which measures the chip
    expect(pickerSrc.match(/setOpen\(true\)/g)).toHaveLength(1);
    expect(pickerSrc.match(/openPanel\(\);/g)).toHaveLength(2);
  });

  it("keeps the slider's place: the warning stands beside the level's name, on the line that is always there", () => {
    expect(front.indexOf('data-testid="effort-level"')).toBeLessThan(front.indexOf('data-testid="effort-top-warning"'));
    expect(front.indexOf('data-testid="effort-top-warning"')).toBeLessThan(front.indexOf("<EffortSection"));
    expect(front).toContain('t("chat.effort.topWarn")');
    // the rail is measured once, when the drag begins
    expect(pickerSrc).toContain("const move = (ev: PointerEvent) => go(stepFromX(ev.clientX, rail));");
  });

  it("has one height for every account's list and every search", () => {
    expect(pickerSrc).toContain('shownLayer === "models" && spec.model && "h-[26rem]"');
    expect(pickerSrc).toContain("const PANEL_HEIGHT = 416;");
    expect(pickerSrc).toContain('cn("flex min-h-0 flex-1 flex-col", hasFront && "picker-layer-in-right")');
  });
});

describe("the model picker's back", () => {
  it("shows the accounts as rounded tabs with their limit and the session's own marked", () => {
    expect(back).toContain('role="tablist"');
    expect(back).toContain("<LimitRing left={left} />");
    expect(back).toMatch(/\{mine && <span aria-hidden className="size-1\.5 rounded-full bg-ring" \/>\}/);
    expect(back).toContain("rounded-full");
  });

  it("asks before a model of another account switches the session", () => {
    expect(pickerSrc).toMatch(/if \(plan\.switchTo && !confirmed\) \{\s*setPending\(slug\);\s*return;/);
    expect(back).toContain('data-testid="picker-confirm"');
    expect(back).toContain("onClick={() => void pick(pending, true)}");
    for (const lang of ["en", "tr"] as const) for (const k of ["chat.picker.confirm", "chat.picker.confirmBody", "chat.picker.confirmMode", "chat.picker.confirmGo", "chat.picker.confirmCancel", "chat.picker.addAccount"] as const) expect(dict[lang][k], `${lang} ${k}`).toBeTruthy();
  });

  // 2026-12-23: one email signed in to two providers read "Switch to
  // a@b.c?", and a session left Codex's Supervised for Claude's Accept edits
  // without a word
  it("names the provider and the mode a switch leads to", () => {
    expect(back).toContain('t("chat.picker.confirm", { to: switchTo })');
    expect(back).toContain('t("chat.picker.confirmMode", { mode: switchMode })');
    expect(pickerSrc).toContain("[...new Set([providerName(browsed.provider), accountName(browsed)])]");
    expect(pickerSrc).toContain("permModes[browsed.provider] || providerSpec(browsed.provider).defaultPerm");
  });

  it("ends with Add account…, which opens the app's Add account dialog", () => {
    expect(back).toContain('data-testid="picker-add-account"');
    expect(back).not.toMatch(/Model kimliği ekle|addModelId/);
    expect(chatSrc).toContain("onAddAccount={props.onAddAccount}");
    expect(startSrc).toContain("onAddAccount={onAddAccount}");
    expect(appSrc.match(/onAddAccount=\{\(\) => setSignIn\(\{\}\)\}/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("is rounder: the panel, the search, the rows", () => {
    expect(pickerSrc).toContain("rounded-3xl p-0");
    expect(back).toContain("rounded-full bg-secondary px-3");
    expect(back).toContain("rounded-xl px-2.5 py-1.5");
    expect(css).toContain(':root[data-motion="reduce"] :is(.picker-layer-in-right, .picker-layer-in-left) { animation: none; }');
  });
});
