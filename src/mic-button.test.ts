// Owner, 2026-12-22: the start view's message box has the chat's microphone
// beside Send. One hook and one button for both (hooks/useDictation.ts,
// components/MicButton.tsx).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ api: { dictationSupported: () => Promise.resolve(true) } }));

import { MicButton } from "./components/MicButton";
import type { Dictation } from "./hooks/useDictation";
import { LangContext } from "./i18n";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import hookSrc from "./hooks/useDictation.ts?raw";

const mic = (over: Partial<Dictation>, lang: "en" | "tr" = "en") => {
  const dictation: Dictation = { listening: false, can: true, label: "chat.dictation.start", toggle: () => {}, abort: () => {}, typed: () => {}, ...over };
  return renderToStaticMarkup(createElement(LangContext.Provider, { value: lang }, createElement(MicButton, { dictation })));
};

describe("the microphone", () => {
  it("is one button for both message boxes", () => {
    for (const src of [chatSrc, startSrc]) {
      expect(src.match(/<MicButton dictation=\{dictation\} className="ml-auto" \/>/g)).toHaveLength(1);
      expect(src.match(/useDictation\(/g)).toHaveLength(1);
      expect(src).not.toMatch(/SpeechRecognition/);
    }
  });

  it("has a red dot only while it listens, and says what a click does", () => {
    expect(mic({})).toContain('aria-pressed="false"');
    expect(mic({})).not.toContain("bg-destructive");
    const on = mic({ listening: true });
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain("bg-destructive");
    const name = (html: string) => /aria-label="([^"]+)"/.exec(html)![1];
    expect(name(on)).not.toBe(name(mic({})));
    expect(name(mic({}, "tr"))).not.toBe(name(mic({})));
    expect(mic({ can: false })).toContain("disabled");
  });

  it("stops hearing before the start view's text goes or is replaced", () => {
    // a door's text, a picked row, a starting idea: all through one function…
    const body = startSrc.slice(startSrc.indexOf("const putText = useCallback("));
    expect(body.indexOf("abortDictation();")).toBeLessThan(body.indexOf("setText(next);"));
    expect(startSrc.match(/\bputText\(/g)).toHaveLength(3);
    // …the keyboard and the emptied box are the only others
    const direct = [...startSrc.matchAll(/\bsetText\(([^;]*)\);/g)].map((m) => m[1]);
    expect(direct).toEqual(["next", '""', "e.target.value"]);
    const start = startSrc.slice(startSrc.indexOf("const start = async"));
    expect(start.indexOf("abortDictation();")).toBeGreaterThan(start.indexOf("const send = text.trim()"));
    expect(start.indexOf("abortDictation();")).toBeLessThan(start.indexOf("await onStart("));
  });

  it("stays off in every box once there is no service behind it", () => {
    expect(hookSrc).toContain("useState(noService)");
    expect(hookSrc).toMatch(/if \(f\.unavailable\) \{\s+noService = true;/);
  });
});
