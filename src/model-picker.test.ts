import { describe, expect, it } from "vitest";
import pickerSrc from "./components/AccountModelPicker.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import appSrc from "./App.tsx?raw";
import css from "./styles.css?raw";
import { dict } from "./i18n";

// The model picker as one short menu (owner, 2026-12-25, approved draft): up to
// four models of the session's account, then Effort and More models, each a
// menu at its side. Which models show is tested in account-model-picker.test.ts.

const part = (from: string, to: string) => {
  const a = pickerSrc.indexOf(from);
  const b = pickerSrc.indexOf(to, a);
  expect(a, from).toBeGreaterThan(-1);
  expect(b, to).toBeGreaterThan(a);
  return pickerSrc.slice(a, b);
};
const main = part("const mainCard = (", "return (\n    <Popover ");
const effort = part("const effortCard = (", "const optionId");
const more = part("const moreRow = ", "// the question before a switch");
const confirm = part("const switchPerm = ", "const mainCard = (");

describe("the short menu", () => {
  it("has the models with a tick and a key, then Effort with its level and More models", () => {
    expect(main).toContain("quick.map(");
    expect(main).toContain('role="menuitemradio"');
    expect(main).toContain("aria-keyshortcuts={`${i + 1}");
    const at = [main.indexOf("quick.map("), main.indexOf('subRow("effort"'), main.indexOf('subRow("more"')];
    expect(at).toEqual([...at].sort((a, b) => a - b));
    // the level in its own colour
    expect(pickerSrc).toContain('data-testid="effort-level"');
    // Claude's "Opus 5.6" that moves on and the one that stays
    expect(main).toContain('t("chat.model.fixed")');
    // a model without levels says so
    expect(main).toContain('t("chat.effort.fixed")');
  });

  it("has no slider any more", () => {
    expect(pickerSrc).not.toMatch(/EffortSlider|effort-thumb|role="slider"/);
    expect(css).not.toMatch(/effort-thumb|effort-fill|picker-layer/);
  });

  it("opens on the menu from the chip, on More models with ⌘⇧M, and Esc steps back first", () => {
    expect(pickerSrc).toContain("onOpenChange={(o) => (o ? openMenu(null) : close())}");
    expect(pickerSrc).toMatch(/seenSignal\.current = openSignal;\s*openMenu\("more"\);/);
    expect(pickerSrc).toMatch(/if \(pending\) cancelSwitch\(\);\s*else if \(sub === "more" && query\) setQuery\(""\);\s*else closeSub\(\);/);
  });

  it("holds still while it is used: it hangs from the chip's right edge", () => {
    // a longer name moves the chip's left edge only
    expect(pickerSrc).toContain("<PopoverAnchor virtualRef={anchor} />");
    expect(pickerSrc).toContain('align="end"');
    // every way in measures the chip and reads the stars once
    expect(pickerSrc.match(/setOpen\(true\)/g)).toHaveLength(1);
    expect(pickerSrc).toContain("setStarsAtOpen(favorites);");
    // the search box stays where it is while the list gets shorter
    expect(more).toContain("minHeight: q ? heldHeight : undefined");
  });

  it("gives the keyboard back to the button after a switch, a frame later", () => {
    expect(pickerSrc).toMatch(/requestAnimationFrame\(\(\) => \{\s*refocusChipFor = null;/);
  });
});

describe("the short menu's keyboard", () => {
  it("keeps Tab inside, the highlight on its model, and never sends a half-read search", () => {
    expect(pickerSrc).toMatch(/if \(e\.key === "Tab"\) \{[\s\S]*?if \(kind !== "more" && \(sub !== "more" \|\| e\.shiftKey\)\) e\.preventDefault\(\);/);
    expect(pickerSrc).toContain("rows.findIndex((r) => r.key === active.key)");
    // a new search starts on its first row: the reset runs after the effect
    // that keeps the place, or Enter picks the fourth match or the typed words
    expect(pickerSrc.indexOf("}, [atKey]);")).toBeGreaterThan(-1);
    expect(pickerSrc.indexOf("useEffect(() => setActive(TOP_ROW), [q, sub]);")).toBeGreaterThan(pickerSrc.indexOf("}, [atKey]);"));
    expect(pickerSrc).toContain('!active.key && waiting && rows[row0]?.kind === "typed" ? -1 : row0');
  });

  it("never lets a hover take the search away while it is in use", () => {
    expect(pickerSrc).toContain("q || document.activeElement === searchRef.current) return;");
    // anywhere in the side menu, a heading and a note included, not only a row
    expect(more).toContain("ref={moreRef} onMouseDown={onMorePress}");
    // the list's scrollbar drags, then gives the keyboard back; no Tab stop
    expect(pickerSrc).toContain('if (el.matches("[role=listbox]")) soon(() => searchRef.current?.focus({ preventScroll: true }));');
    expect(pickerSrc).toContain('else if (!el.matches("input")) e.preventDefault();');
    expect(more).toContain('role="listbox" tabIndex={-1}');
  });
});

describe("the Effort menu", () => {
  it("names every level, warns on the top one and leads back to the default", () => {
    expect(effort).toContain("effortOptions.map(");
    expect(effort).toContain("effortLabel(o, t)");
    expect(effort).toContain('t("chat.effort.topWarn")');
    // the warning gives way, never the level's name ("Extra high" read "Extra…")
    expect(effort).toContain('cn("mr-auto shrink-0"');
    expect(effort).toContain('data-testid="effort-reset"');
    expect(effort).toContain('data-testid="fast-mode"');
  });

  it("keeps its rows as plain as the models': the warning always there, no colour of their own on hover", () => {
    const warn = effort.slice(effort.indexOf("{top && ("), effort.indexOf('data-testid="effort-top-warning"'));
    expect(warn).not.toMatch(/hidden|hover|focus/);
    const level = effort.slice(effort.indexOf("data-level={o}"), effort.indexOf("<EffortBars"));
    expect(level).toContain("className={ROW}");
    expect(css).not.toMatch(/effort-row-on|effort-pixels/);
    expect(pickerSrc).not.toContain("EffortPixels");
  });
});

describe("More models", () => {
  it("lists the models under their accounts with what is left there", () => {
    expect(more).toContain("<LimitRing left={left} />");
    expect(more).toContain("accountTitle(g.account)");
  });

  it("says what running there means before a model is picked", () => {
    for (const k of ["chat.accounts.apiKey", "chat.accounts.sameProviderLimit", "chat.picker.busy"]) expect(more).toContain(`t("${k}"`);
    expect(more).toContain("<GrokPlanNote />");
    // an account billed by use is named even when the menu has all its models,
    // and a typed id (no heading over it) is warned about in the question
    expect(more).toContain('own && g.account.auth_kind !== "apikey" && !g.rows.length');
    for (const k of ["chat.accounts.apiKey", "chat.accounts.sameProviderLimit"]) expect(confirm).toContain(`t("${k}"`);
  });

  it("ends with Add account…, which opens the app's Add account dialog", () => {
    expect(more).toContain('data-testid="picker-add-account"');
    expect(chatSrc).toContain("onAddAccount={props.onAddAccount}");
    expect(startSrc).toContain("onAddAccount={onAddAccount}");
    expect(appSrc.match(/onAddAccount=\{\(\) => setSignIn\(\{\}\)\}/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("asks before a model of another account switches the session", () => {
    expect(pickerSrc).toMatch(/if \(plan\.switchTo && !confirmed && !fresh\) \{\s*setPending\(row as MoreRow\);\s*return;/);
    expect(confirm).toContain('data-testid="picker-confirm"');
    expect(confirm).toContain("void pick(pending, true)");
    // a turn that started meanwhile
    expect(confirm).toContain("disabled={running}");
    // the model goes to the session it was picked in, whatever is open by then
    expect(chatSrc).toContain("onModel={(m, efforts) => props.onModelChange(m, efforts, session.id)}");
    for (const lang of ["en", "tr"] as const) for (const k of ["chat.picker.confirm", "chat.picker.confirmBody", "chat.picker.confirmMode", "chat.picker.confirmGo", "chat.picker.confirmCancel", "chat.picker.addAccount"] as const) expect(dict[lang][k], `${lang} ${k}`).toBeTruthy();
  });

  // 2026-12-23: one email signed in to two providers read "Switch to
  // a@b.c?", and a session left Codex's Supervised for Claude's Accept edits
  // without a word
  it("names the provider and the mode a switch leads to", () => {
    expect(confirm).toContain('t("chat.picker.confirm", { to: switchTo })');
    expect(confirm).toContain('t("chat.picker.confirmMode", { mode: switchMode })');
    expect(confirm).toContain("permModes[pending.account.provider] || providerSpec(pending.account.provider).defaultPerm");
  });
});
