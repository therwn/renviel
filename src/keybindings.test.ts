import sidebarSrc from "./components/Sidebar.tsx?raw";
import { describe, expect, it } from "vitest";
import {
  BINDINGS,
  RESERVED,
  bindingFor,
  bindingLabel,
  bindingProblem,
  cleanBindings,
  comboFromEvent,
  comboLabel,
  effectiveBindings,
  isCombo,
  comboFromAccel,
  hotkeyClash,
} from "./lib/keybindings";
import { parseSettingsImport } from "./lib/settings-import";
import appSrc from "./App.tsx?raw";
import modalSrc from "./components/SettingsModal.tsx?raw";
import appShortcutsSrc from "./components/AppShortcuts.tsx?raw";
import { attentionNav as navLocale } from "./locales/attention-nav";
import onboardingSrc from "./components/Onboarding.tsx?raw";
import { app as appLocale } from "./locales/app";
import viewSwitchSrc from "./components/ViewSwitch.tsx?raw";
import splitButtonSrc from "./components/SplitButton.tsx?raw";
import editorSrc from "./components/EditorView.tsx?raw";
import sessionWindowSrc from "./components/SessionWindow.tsx?raw";
import { dropEmptyKey } from "./lib/binding-hints";
import { defaultKeymap, historyKeymap } from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import { foldKeymap } from "@codemirror/language";
import { closeBracketsKeymap } from "@codemirror/autocomplete";

const ev = (o: Partial<KeyboardEvent> & { key: string; code: string }) => ({
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...o,
});

describe("a key press as a combination", () => {
  it("reads the character without Alt or Shift, the key's place with them", () => {
    expect(comboFromEvent(ev({ metaKey: true, key: "k", code: "KeyK" }), true)).toBe("Mod+K");
    // Dvorak: the key in K's place types "t"
    expect(comboFromEvent(ev({ metaKey: true, key: "t", code: "KeyK" }), true)).toBe("Mod+T");
    // ⌥⌘A on macOS types "å"
    expect(comboFromEvent(ev({ metaKey: true, altKey: true, key: "å", code: "KeyA" }), true)).toBe("Mod+Alt+A");
    expect(comboFromEvent(ev({ ctrlKey: true, shiftKey: true, key: "<", code: "Comma" }), false)).toBe("Mod+Shift+,");
    // a layout without Latin letters: by place
    expect(comboFromEvent(ev({ ctrlKey: true, key: "л", code: "KeyK" }), false)).toBe("Mod+K");
  });

  it("needs ⌘ on macOS and Ctrl elsewhere, never AltGr", () => {
    expect(comboFromEvent(ev({ key: "k", code: "KeyK" }), true)).toBeNull();
    expect(comboFromEvent(ev({ ctrlKey: true, key: "k", code: "KeyK" }), true)).toBeNull();
    // not even loosely: on a Mac Ctrl+K is a text field's kill-line
    expect(comboFromEvent(ev({ ctrlKey: true, key: "k", code: "KeyK" }), true, false)).toBeNull();
    expect(comboFromEvent(ev({ metaKey: true, ctrlKey: true, key: "k", code: "KeyK" }), true, false)).toBeNull();
    // Windows: Ctrl, or loosely ⊞, not both
    expect(comboFromEvent(ev({ ctrlKey: true, key: "k", code: "KeyK" }), false)).toBe("Mod+K");
    expect(comboFromEvent(ev({ metaKey: true, key: "k", code: "KeyK" }), false, false)).toBe("Mod+K");
    expect(comboFromEvent(ev({ metaKey: true, key: "k", code: "KeyK" }), false)).toBeNull();
    const altGr = { ...ev({ ctrlKey: true, altKey: true, key: "ą", code: "KeyA" }), getModifierState: (k: string) => k === "AltGraph" };
    expect(comboFromEvent(altGr, false)).toBeNull();
    expect(comboFromEvent(ev({ metaKey: true, key: "F5", code: "F5" }), true)).toBeNull();
  });
});

describe("the shortcuts in effect", () => {
  it("are the defaults until the person records another, and a blank one is off", () => {
    expect(effectiveBindings(undefined).palette).toBe("Mod+K");
    const eff = effectiveBindings({ palette: "Mod+Shift+P", editor: "", split: "nonsense", settings: "Mod+C" });
    expect(eff).toMatchObject({ palette: "Mod+Shift+P", editor: "", split: "Mod+D", settings: "Mod+," });
  });

  it("answer the key presses App listens for, as before", () => {
    const mac = true;
    expect(bindingFor(undefined, ev({ metaKey: true, key: "k", code: "KeyK" }), mac)).toBe("palette");
    // on a Mac Ctrl+K / E / J are a text field's keys: no shortcut answers them
    for (const k of ["k", "e", "j", "d"]) expect(bindingFor(undefined, ev({ ctrlKey: true, key: k, code: `Key${k.toUpperCase()}` }), mac), k).toBeNull();
    expect(bindingFor(undefined, ev({ ctrlKey: true, key: "k", code: "KeyK" }), false)).toBe("palette");
    expect(bindingFor(undefined, ev({ ctrlKey: true, key: "d", code: "KeyD" }), mac)).toBeNull();
    expect(bindingFor(undefined, ev({ metaKey: true, key: "d", code: "KeyD" }), mac)).toBe("split");
    expect(bindingFor(undefined, ev({ metaKey: true, key: "\\", code: "Backslash" }), mac)).toBe("split");
    expect(bindingFor(undefined, ev({ metaKey: true, altKey: true, key: "∫", code: "KeyB" }), mac)).toBe("rightDock");
    expect(bindingFor(undefined, ev({ metaKey: true, altKey: true, key: "å", code: "KeyA" }), mac)).toBe("nextAttention");
    expect(bindingFor(undefined, ev({ ctrlKey: true, altKey: true, key: "a", code: "KeyA" }), false)).toBe("nextAttention");
    expect(bindingFor(undefined, ev({ metaKey: true, shiftKey: true, key: "K", code: "KeyK" }), mac)).toBeNull();
    // remapped: the old key is free, the new one works; off = nothing
    const saved = { palette: "Mod+Shift+P", bottomDock: "" };
    expect(bindingFor(saved, ev({ metaKey: true, key: "k", code: "KeyK" }), mac)).toBeNull();
    expect(bindingFor(saved, ev({ metaKey: true, shiftKey: true, key: "P", code: "KeyP" }), mac)).toBe("palette");
    expect(bindingFor(saved, ev({ metaKey: true, key: "j", code: "KeyJ" }), mac)).toBeNull();
    // a moved split no longer answers ⌘\
    expect(bindingFor({ split: "Mod+Alt+S" }, ev({ metaKey: true, key: "\\", code: "Backslash" }), mac)).toBeNull();
  });
});

describe("recording a shortcut", () => {
  it("refuses one another shortcut uses, a reserved one and nonsense", () => {
    expect(bindingProblem(undefined, "palette", "Mod+E")).toEqual({ kind: "conflict", with: "editor" });
    expect(bindingProblem({ editor: "Mod+Shift+E" }, "palette", "Mod+E")).toBeNull();
    expect(bindingProblem(undefined, "palette", "Mod+C")).toEqual({ kind: "reserved" });
    expect(bindingProblem(undefined, "palette", "Mod+Alt+3")).toEqual({ kind: "reserved" });
    expect(bindingProblem(undefined, "palette", "K")).toEqual({ kind: "bad" });
    expect(bindingProblem(undefined, "palette", "")).toBeNull();
    // its own combination is no conflict
    expect(bindingProblem(undefined, "palette", "Mod+K")).toBeNull();
  });

  it("refuses the keys the app already uses outside the registry", () => {
    // the sidebar, the picker, the stash, find with its Shift / Alt variants,
    // the composer's sends and the code editor's own keys
    for (const k of [
      "Mod+B",
      "Mod+Shift+M",
      "Mod+Shift+S",
      "Mod+Alt+Shift+S",
      "Mod+Shift+F",
      "Mod+Alt+F",
      "Mod+Enter",
      "Mod+Alt+Enter",
      "Mod+/",
      "Mod+[",
      "Mod+]",
      "Mod+G",
      "Mod+Shift+G",
      "Mod+I",
      "Mod+Shift+K",
      "Mod+Shift+L",
      "Mod+Alt+[",
      "Mod+Alt+]",
    ])
      expect(RESERVED.has(k), k).toBe(true);
    for (const k of ["Mod+B", "Mod+Shift+M", "Mod+Shift+S", "Mod+Shift+F", "Mod+/", "Mod+Shift+K"]) {
      expect(bindingProblem(undefined, "nextAttention", k), k).toEqual({ kind: "reserved" });
      // a saved one from before is not in effect, and an import drops it
      expect(effectiveBindings({ palette: k }).palette).toBe("Mod+K");
      expect(cleanBindings({ palette: k })).toEqual({});
    }
  });

  it("counts ⌘\\ as the split's while the split keeps its default", () => {
    expect(bindingProblem(undefined, "nextAttention", "Mod+\\")).toEqual({ kind: "conflict", with: "split" });
    expect(bindingProblem(undefined, "palette", "Mod+\\")).toEqual({ kind: "conflict", with: "split" });
    // the split may take it as its own, and once the split moved it is free
    expect(bindingProblem(undefined, "split", "Mod+\\")).toBeNull();
    expect(bindingProblem({ split: "Mod+Alt+S" }, "nextAttention", "Mod+\\")).toBeNull();
    expect(bindingProblem({ split: "" }, "nextAttention", "Mod+\\")).toBeNull();
    // a file that puts another on it while the split keeps its default: back to the default
    expect(cleanBindings({ nextAttention: "Mod+\\" })).toEqual({});
    expect(cleanBindings({ nextAttention: "Mod+\\", split: "Mod+Alt+S" })).toEqual({ nextAttention: "Mod+\\", split: "Mod+Alt+S" });
    // one stored on it anyway (an older settings file) wins over the alias
    const mac = true;
    expect(bindingFor({ nextAttention: "Mod+\\" }, ev({ metaKey: true, key: "\\", code: "Backslash" }), mac)).toBe("nextAttention");
    expect(bindingFor(undefined, ev({ metaKey: true, key: "\\", code: "Backslash" }), mac)).toBe("split");
  });

  it("keeps a file's map clean: known ids, good combinations, no two on one", () => {
    expect(cleanBindings(null)).toEqual({});
    expect(cleanBindings([1])).toEqual({});
    expect(cleanBindings({ palette: "Mod+K", nope: "Mod+L", editor: 5, split: "Mod+C", settings: "" })).toEqual({ settings: "" });
    // palette takes the editor's default: the editor goes off rather than share it
    expect(cleanBindings({ palette: "Mod+E" })).toEqual({ palette: "Mod+E", editor: "" });
    // two custom ones on one: the later goes back to its default
    expect(cleanBindings({ palette: "Mod+O", settings: "Mod+O" })).toEqual({ palette: "Mod+O" });
  });

  it("an imported file brings only clean shortcuts and the notification switches", () => {
    const got = parseSettingsImport({ theme: "dark", keybindings: { palette: "Mod+C", editor: "Mod+O", nope: "Mod+P" }, notify_question: false });
    expect(got.keybindings).toEqual({ editor: "Mod+O" });
    expect(got.notify_question).toBe(false);
    expect(() => parseSettingsImport({ theme: "dark", keybindings: "Mod+K" })).toThrow();
  });

  it("says each the way the platform does", () => {
    expect(comboLabel("Mod+Alt+A", true)).toBe("⌥⌘A");
    expect(comboLabel("Mod+Alt+A", false)).toBe("Ctrl+Alt+A");
    expect(comboLabel("Mod+Shift+P", true)).toBe("⇧⌘P");
    expect(comboLabel("", true)).toBe("");
    expect(bindingLabel({ editor: "" }, "editor", true)).toBe("");
    expect(bindingLabel(undefined, "split", false)).toBe("Ctrl+D");
  });

  it("has no default that is reserved or shared", () => {
    const defs = BINDINGS.map((b) => b.def);
    expect(new Set(defs).size).toBe(defs.length);
    for (const d of defs) {
      expect(isCombo(d)).toBe(true);
      expect(RESERVED.has(d)).toBe(false);
    }
  });
});

describe("the keys other parts of the app hold", () => {
  // CodeEditor.tsx's keymaps, as CodeMirror itself lists them
  const cmCombos = (mac: boolean): string[] => {
    const out = new Set<string>();
    const all = [...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap];
    for (const b of all) {
      const name = (mac ? b.mac : b.win) ?? b.key;
      if (!name) continue;
      for (const shifted of b.shift ? [false, true] : [false]) {
        const parts = name.split(/-(?!$)/);
        const key = parts.pop()!;
        const mods = new Set(parts.map((p) => ((p === "Cmd" && mac) || (p === "Ctrl" && !mac) ? "Mod" : p)));
        if (shifted) mods.add("Shift");
        if (!mods.has("Mod") || mods.has("Meta") || mods.has("Ctrl") || mods.has("Cmd")) continue;
        const combo = `Mod+${mods.has("Alt") ? "Alt+" : ""}${mods.has("Shift") ? "Shift+" : ""}${key.length === 1 ? key.toUpperCase() : key}`;
        if (isCombo(combo)) out.add(combo);
      }
    }
    return [...out];
  };

  it("leaves none of the code editor's keys to a shortcut (⌘D stays the split's, App skips it there)", () => {
    for (const mac of [true, false]) {
      const combos = cmCombos(mac);
      expect(combos.length).toBeGreaterThan(10);
      for (const c of combos) if (c !== "Mod+D") expect(RESERVED.has(c), `${c} (${mac ? "macOS" : "Windows"})`).toBe(true);
    }
  });

  it("hints name a shortcut as it works now, and none when it is off", () => {
    expect(dropEmptyKey("Search (⌘K)")).toBe("Search (⌘K)");
    expect(dropEmptyKey("Search ()")).toBe("Search");
    expect(dropEmptyKey("Ara ()")).toBe("Ara");
    // every place that named a movable shortcut by hand reads it from Settings → Shortcuts
    // the search on the rail (the chrome by the lights had it before)
    expect(sidebarSrc).toContain('useBindingLabel("palette")');
    expect(appSrc).toContain("setShownBindings(settings?.keybindings)");
    expect(appSrc).not.toContain('modKey("K")');
    expect(viewSwitchSrc).not.toMatch(/modKey\(|altModKey\(/);
    for (const id of ["editor", "bottomDock", "rightDock"]) expect(viewSwitchSrc).toContain(`useBindingLabel("${id}")`);
    expect(splitButtonSrc).toContain('useBindingLabel("split")');
    expect(editorSrc).not.toMatch(/modKey\("(E|J)"\)/);
    expect(sessionWindowSrc).toContain("setShownBindings(settings?.keybindings)");
  });

  it("App leaves a key something closer already handled", () => {
    const onKey = appSrc.slice(appSrc.indexOf("const onKey = (e: KeyboardEvent)"), appSrc.indexOf("bindingFor(settingsRef.current?.keybindings, e)"));
    expect(onKey).toMatch(/if \(e\.defaultPrevented\) return;/);
  });
});

describe("the global hotkeys (Settings → Shortcuts → Keyboard)", () => {
  it("read an accelerator as one of the app's combinations", () => {
    expect(comboFromAccel("CmdOrControl+K", true)).toBe("Mod+K");
    expect(comboFromAccel("CmdOrControl+Alt+Shift+Comma", false)).toBe("Mod+Alt+Shift+,");
    expect(comboFromAccel("CmdOrControl+Shift+Space", true)).toBeNull();
    // ⌃⌘K on macOS, ⊞ on Windows: none of the app's own
    expect(comboFromAccel("CmdOrControl+Control+K", true)).toBeNull();
    expect(comboFromAccel("CmdOrControl+Super+K", false)).toBeNull();
    expect(comboFromAccel("Alt+Shift+K", false)).toBeNull();
  });

  it("refuse the keys the app already uses, which the system would take first", () => {
    expect(hotkeyClash({}, "CmdOrControl+K", true)).toEqual({ kind: "conflict", with: "palette" });
    expect(hotkeyClash({}, "CmdOrControl+Comma", false)).toEqual({ kind: "conflict", with: "settings" });
    expect(hotkeyClash({}, "CmdOrControl+F", true)).toEqual({ kind: "reserved" });
    expect(hotkeyClash({}, "CmdOrControl+Backslash", true)).toEqual({ kind: "conflict", with: "split" });
    // a shortcut moved elsewhere frees its default, and its new keys are taken
    expect(hotkeyClash({ palette: "Mod+Shift+P" }, "CmdOrControl+K", true)).toBeNull();
    expect(hotkeyClash({ palette: "Mod+Shift+P" }, "CmdOrControl+Shift+P", true)).toEqual({ kind: "conflict", with: "palette" });
    expect(hotkeyClash({}, "CmdOrControl+Shift+Space", true)).toBeNull();
    expect(hotkeyClash({}, "CmdOrControl+Alt+Shift+8", true)).toBeNull();
  });

  it("the tour's command menu tip shows the key in effect, none when it is off", () => {
    expect(onboardingSrc).toContain('paletteKey ?? (isWin ? "Ctrl+K" : "⌘K")');
    expect(onboardingSrc).toMatch(/\{key && \(\s*<kbd/);
    expect(appSrc).toContain('paletteKey={bindingLabel(settings.keybindings, "palette")}');
    expect(bindingLabel({ palette: "" }, "palette")).toBe("");
    // the menu opens Settings, not each setting
    expect(appLocale.en["onboard.t.palette.b"]).not.toMatch(/any .*setting/);
    expect(appLocale.en["onboard.t.palette.b"]).toContain("open Settings");
  });

  it("hold their keys against the app's shortcuts too, by the same rule both ways", () => {
    const hk = { toggle: "CmdOrControl+Shift+O", capture: "CmdOrControl+Alt+Shift+8" };
    expect(bindingProblem(undefined, "palette", "Mod+Shift+O", hk, true)).toEqual({ kind: "hotkey", with: "toggle" });
    expect(bindingProblem(undefined, "editor", "Mod+Alt+Shift+8", hk, false)).toEqual({ kind: "hotkey", with: "capture" });
    // the reverse of what hotkeyClash refuses: the hotkey on those keys first
    expect(hotkeyClash({ palette: "Mod+Shift+O" }, hk.toggle, true)).toEqual({ kind: "conflict", with: "palette" });
    // off, the default ⇧⌘Space (no key of ours) or ⌃⌘K (not ⌘K) hold nothing
    expect(bindingProblem(undefined, "palette", "Mod+Shift+O", { toggle: "", capture: null }, true)).toBeNull();
    expect(bindingProblem(undefined, "palette", "Mod+Shift+O", { toggle: "CmdOrControl+Shift+Space" }, true)).toBeNull();
    expect(bindingProblem(undefined, "palette", "Mod+K", { toggle: "CmdOrControl+Control+K" }, true)).toBeNull();
    // turning a shortcut off is always fine
    expect(bindingProblem(undefined, "palette", "", hk, true)).toBeNull();
    // ⌘\ is the split's on its default: bringing that default back over a hotkey on ⌘\ is refused
    const onAlias = { toggle: "CmdOrControl+Backslash" };
    expect(bindingProblem({ split: "Mod+Alt+S" }, "split", "Mod+D", onAlias, true)).toEqual({ kind: "hotkey", with: "toggle" });
    expect(bindingProblem({ split: "Mod+Alt+S" }, "palette", "Mod+D", onAlias, true)).toBeNull();
    // the same keys, either way round
    for (const [accel, id, combo] of [
      ["CmdOrControl+Shift+O", "palette", "Mod+Shift+O"],
      ["CmdOrControl+Backslash", "split", "Mod+D"],
      ["CmdOrControl+Alt+Comma", "settings", "Mod+Alt+,"],
    ] as const) {
      expect(hotkeyClash({ [id]: combo }, accel, true), accel).toEqual({ kind: "conflict", with: id });
      expect(bindingProblem(undefined, id, combo, { capture: accel }, true), accel).toEqual({ kind: "hotkey", with: "capture" });
    }
  });

  it("App shortcuts names the global hotkey that holds the keys", () => {
    expect(appShortcutsSrc).toContain("bindingProblem(value, id, combo, hotkeys)");
    expect(appShortcutsSrc).toContain('t("keys.hotkey", { keys, name: t(HOTKEY_LABEL[p.with]) })');
    // the recorder and the default button both go through it
    expect(appShortcutsSrc.match(/refusal\(b\.id, /g)).toHaveLength(2);
    expect(modalSrc).toContain("hotkeys={{ toggle: s.global_hotkey ?? DEFAULT_HOTKEY, capture: s.capture_hotkey }}");
    expect(navLocale.en["keys.hotkey"]).toContain("{name}");
    expect(navLocale.tr["keys.hotkey"]).toContain("{name}");
  });

  it("Settings checks both recorders against the shortcuts on the page", () => {
    expect(modalSrc).toContain("const p = hotkeyClash(s.keybindings, accel);");
    expect(modalSrc).toContain('onRecord={(accel) => recordHotkey("toggle", accel)}');
    expect(modalSrc).toContain('onRecord={(accel) => recordHotkey("capture", accel)}');
  });

  it("a clicked recorder takes the focus itself (WebKit gives a clicked button none)", () => {
    for (const [src, start] of [
      [appShortcutsSrc, "aria-label={`${t(b.label)}: ${recording === b.id"],
      [modalSrc, "aria-label={recordAria}"],
    ]) {
      const i = src.indexOf(start);
      expect(i).toBeGreaterThan(-1);
      const click = src.slice(i, src.indexOf("onBlur=", i));
      expect(click).toContain("e.currentTarget.focus();");
    }
  });
});
