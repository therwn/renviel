// The app draws its own controls: no browser checkbox / radio, no system
// alert for a yes / no question, no browser tooltip for a `title`, no spin
// arrows on a number field (2026-10-22: those looked unfinished).
import { describe, expect, it } from "vitest";
import { confirmDialog, onConfirmsChange, openConfirms, registerConfirmHost } from "./api";
import { repeatsLabel } from "./components/TitleTips";
import tips from "./components/TitleTips.tsx?raw";
import checkboxSrc from "./components/ui/checkbox.tsx?raw";
import mainSrc from "./main.tsx?raw";
import styles from "./styles.css?raw";
import dialogSrc from "./components/ui/dialog.tsx?raw";
import railSrc from "./components/MessageRail.tsx?raw";
import chatSrc from "./components/Chat.tsx?raw";
import sonnerSrc from "./components/ui/sonner.tsx?raw";
import settingsPartsSrc from "./components/SettingsParts.tsx?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import appearanceSettingsSrc from "./components/AppearanceSettings.tsx?raw";
import appSrc from "./App.tsx?raw";
import sessionWindowSrc from "./components/SessionWindow.tsx?raw";

// every component but the one that draws the boxes
const sources = Object.entries(
  import.meta.glob("./components/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>
);

describe("the app's own controls", () => {
  it("draws every checkbox and radio with ui/checkbox, never the browser's", () => {
    for (const [f, src] of sources) {
      expect(src, f).not.toMatch(/type=\{?["'](checkbox|radio)["']/);
      expect(src, f).not.toMatch(/type=\{[^}]*["'](checkbox|radio)["']/);
      expect(src, f).not.toContain("accent-[var(--ring)]");
    }
    expect(checkboxSrc).toContain("appearance-none");
  });

  it("asks yes / no in the app's own dialog while a host is mounted", async () => {
    const asked: { message: string; title: string }[] = [];
    const off = registerConfirmHost((req) => {
      asked.push({ message: req.message, title: req.title });
      req.resolve(req.title === "Remove?");
    });
    expect(await confirmDialog("Remove the thing", "Remove?")).toBe(true);
    expect(await confirmDialog("Keep it", "Keep?")).toBe(false);
    expect(asked).toEqual([
      { message: "Remove the thing", title: "Remove?" },
      { message: "Keep it", title: "Keep?" },
    ]);
    off();
    // a stale unregister leaves a newer host alone
    const off2 = registerConfirmHost((req) => req.resolve(true));
    off();
    expect(await confirmDialog("Still there", "Host?")).toBe(true);
    off2();
    expect(mainSrc).toContain("<ConfirmHost />");
    expect(mainSrc).toContain("<TitleTips />");
  });

  it("counts the questions waiting for an answer (a renviel:// link waits on them)", async () => {
    const waiting: ((yes: boolean) => void)[] = [];
    const seen: number[] = [];
    const unsub = onConfirmsChange(() => seen.push(openConfirms()));
    const off = registerConfirmHost((req) => waiting.push(req.resolve));
    expect(openConfirms()).toBe(0);
    const a = confirmDialog("one");
    const b = confirmDialog("two");
    expect(openConfirms()).toBe(2);
    waiting[0](true);
    expect(await a).toBe(true);
    expect(openConfirms()).toBe(1);
    waiting[1](false);
    expect(await b).toBe(false);
    expect(openConfirms()).toBe(0);
    expect(seen).toEqual([1, 2, 1, 0]);
    unsub();
    off();
  });

  it("shows a title's tip only when it says more than the label on screen", () => {
    expect(repeatsLabel("New session", "New session", false)).toBe(true);
    expect(repeatsLabel(" New  session ", "New session\n", false)).toBe(true);
    // a label cut off with "…" is worth reading in full
    expect(repeatsLabel("A very long session title", "A very long session title", true)).toBe(false);
    expect(repeatsLabel("Open in the editor", "", false)).toBe(false);
    expect(repeatsLabel("Delete", "Remove", false)).toBe(false);
  });

  it("lets a title's tip go when its reason goes", () => {
    // emptied, not removed: React dropping the title is then a change to see
    expect(tips).toContain('target.setAttribute("title", "")');
    expect(tips).not.toContain('removeAttribute("title")');
    expect(tips).toContain('attributeFilter: ["title"]');
    expect(tips).toContain('el.getAttribute("title") === "") el.setAttribute("title", saved)');
  });

  it("centres boxes of text without a -50% translate (WebKit blurs the text)", () => {
    // a dialog's size is fractional more often than not, and a translate by
    // half of it put the text between device pixels (measured in a WKWebView,
    // 2026-10-25: every dialog read blurred); layout offsets are snapped
    expect(dialogSrc).toContain("fixed inset-0 m-auto h-fit");
    // WebKit stretches an `inset-0 h-fit` grid to its max height unless its
    // rows are packed (WKWebView, 2026-10-26: a confirm filled the window)
    expect(dialogSrc).toContain("grid content-start");
    expect(dialogSrc).not.toMatch(/translate-[xy]-\[-50%\]/);
    expect(railSrc).not.toContain("-translate-y-1/2");
    expect(chatSrc).not.toMatch(/bottom-3 left-1\/2[^"]*-translate-x-1\/2/);
  });

  it("says a warning in its colour, never in a tinted box with a stroke", () => {
    // owner, 2026-10-25: the usage-limit line, the composer's status lines and
    // the warnings inside dialogs read as extra cards; the text and its icon
    // carry the tone (badges and chips keep their pill)
    const box = /rounded-(?:lg|xl)[^"]*border-(?:amber-500|destructive|warn|ring)\/[^"]*bg-(?:amber-500|destructive|warn|ring)\//;
    for (const [f, src] of sources) {
      if (f.endsWith("/Dock.tsx") || f.endsWith("/Onboarding.tsx")) continue; // a drop zone, a highlighted choice
      expect(src, f).not.toMatch(box);
    }
  });

  it("shows a row's hover actions on keyboard focus, not after a click", () => {
    // focus stays on a clicked row, so focus-within kept a space's ⋯ (and a
    // session's) up after the pointer left (owner, 2026-10-25); a row shows
    // them on hover, on keyboard focus (has :focus-visible) and while its menu
    // is open
    for (const [f, src] of sources) expect(src, f).not.toMatch(/focus-within:/);
  });

  it("keeps number fields free of spin arrows and quiets the time field's icon", () => {
    expect(styles).toContain('input[type="number"]::-webkit-inner-spin-button');
    expect(styles).toMatch(/input\[type="number"\] \{ appearance: textfield;/);
    expect(styles).toContain('input[type="time"]::-webkit-calendar-picker-indicator');
  });
});

describe("toasts", () => {
  // owner, 2026-10-27: sonner's rich colours (a red fill, stroke and text) read
  // as a system alert; a toast is the app's neutral card with a tinted icon
  it("are the app's card, never sonner's rich colours", () => {
    expect(sonnerSrc).toContain("unstyled: true");
    expect(sonnerSrc).toContain('toast: "rv-toast"');
    for (const src of [sonnerSrc, appSrc, sessionWindowSrc]) expect(src).not.toMatch(/\brichColors\b/);
    expect(styles).toMatch(/\.rv-toast \{[^}]*background: var\(--popover\)/);
    expect(styles).toContain('.rv-toast[data-type="error"] .rv-toast-icon { color: var(--destructive); }');
    // as wide as what it says, its text and button on one centre line
    expect(styles).toMatch(/\.rv-toast \{[^}]*align-items: center;[^}]*width: max-content;[^}]*max-width: var\(--width\)/);
    expect(styles).not.toMatch(/\.rv-toast-content \{[^}]*flex: 1;/);
    // sonner's spinner is absolute at the centre of the nearest positioned
    // box: the icon box must be it, or the spinner sits over the text
    expect(styles).toMatch(/\.rv-toast-icon \{[^}]*position: relative;/);
  });
});

describe("settings rows", () => {
  // owner, 2026-10-27: a fixed 14rem column stretched "Check now" and "Stable"
  // across it; a control is as wide as what it shows, only text fields keep a width
  it("never put two cards back to back (their corners touched)", () => {
    expect(settingsSrc).not.toMatch(/<\/Card>\s*<Card\b/);
  });

  it("let a button or a select fit what it shows", () => {
    expect(settingsPartsSrc).toMatch(/field \? "flex w-56 shrink-0 justify-end" : "flex min-w-0 max-w-\[60%\] shrink-0 justify-end"/);
    for (const src of [settingsSrc, appearanceSettingsSrc]) {
      expect(src).not.toMatch(/<SelectTrigger\s+className="w-full"/);
      expect(src).not.toMatch(/<Button[^>]*\n?[^>]*className="w-full/);
    }
  });
});

describe("status text on the light theme", () => {
  // AGENTS.md "Readable on both themes": red-500 text is ~3.8:1 and amber-600
  // ~3.2:1 on white. Text takes a -700 / dark:-500 pair or the --warn token;
  // a CircleX icon may stay red-500 (an icon, not text to read).
  // AgentCard's badge tones (ICON_TONES.amber) sit on a tinted tile, left as they are.
  const skip = ["AgentCard"];
  it("never uses a bare text-red-500 or text-amber-600 for text", () => {
    for (const [f, src] of sources) {
      const name = f.replace(/^.*\//, "").replace(/\.tsx$/, "");
      if (skip.includes(name)) continue;
      const lines = src.split("\n").filter((l) => !/<(CircleX|TriangleAlert|Circle\w*)\b/.test(l));
      for (const l of lines) {
        expect(l, name).not.toMatch(/(?<!dark:)\btext-red-500\b/);
        expect(l, name).not.toMatch(/\btext-amber-600\b/);
      }
    }
  });
});

// each window loads only its own root; rarely opened pages load when opened
import appForSplit from "./App.tsx?raw";
describe("what a window loads first", () => {
  it("is its own root, chosen after the label is read", () => {
    for (const root of ["App", "TrayUsage", "NotchIsland", "SessionWindow", "ComputerUseIndicator"]) {
      expect(mainSrc).toMatch(new RegExp(`const ${root} = lazy\\(\\(\\) => import\\(`));
    }
    expect(mainSrc).not.toMatch(/^import App from/m);
    expect(mainSrc).toContain("<Suspense fallback={null}>");
  });
  it("leaves Settings and Customize out until they open", () => {
    expect(appForSplit).toContain('const SettingsModal = lazy(() => import("./components/SettingsModal"));');
    expect(appForSplit).toContain('const CustomizePage = lazy(() => import("./components/CustomizePage"));');
    expect(appForSplit).not.toMatch(/^import SettingsModal\b/m);
    expect(appForSplit).not.toMatch(/^import CustomizePage\b/m);
  });
});
