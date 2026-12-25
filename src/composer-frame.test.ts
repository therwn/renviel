// Owner, 2026-12-22: the message box is one frame, the text across it with +
// under its start, the mic beside Send; the choices are on the line under it.
// Send and Stop are one button in two states.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";
import { SendButton, type SendState } from "./components/ComposerFrame";

const button = (state: SendState, over = {}) => renderToStaticMarkup(createElement(SendButton, { state, "aria-label": "x", ...over }));
const cls = (html: string) => /class="([^"]+)"/.exec(html)![1];
const at = (s: string, needle: string, from = 0) => {
  const i = s.indexOf(needle, from);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};

describe("Send and Stop", () => {
  it("are the same circle in the text's own ink, only the sign differs", () => {
    const states = (["send", "stop", "stopping"] as const).map((s) => button(s));
    expect(new Set(states.map(cls)).size).toBe(1);
    expect(new Set(states).size).toBe(3);
    expect(cls(states[0])).toContain("bg-foreground text-background");
    for (const s of states) expect(s).not.toMatch(/destructive/);
  });

  it("is one button in the chat, and the start view's too", () => {
    expect(chatSrc.match(/<SendButton\b/g)?.length).toBe(1);
    expect(startSrc.match(/<SendButton\b/g)?.length).toBe(1);
    // a double click on Send doesn't stop the turn it started
    expect(chatSrc).toContain("if (e.detail > 1 && !stopping) return;");
    // nor does one on Stop send what is in the box when the turn has just ended
    expect(chatSrc).toContain("if (e.detail > 1 || Date.now() - stopClick.current < 600) return;");
    expect(chatSrc).toContain("if (e.repeat) e.preventDefault();");
  });

  it("looks empty with nothing typed on the start view, where it still opens a session", () => {
    expect(cls(button("send", { quiet: true }))).toContain("bg-secondary");
    expect(cls(button("send", { quiet: true }))).not.toContain("bg-foreground");
    expect(startSrc).toContain("disabled={!ready || starting}");
  });
});

describe("the message box", () => {
  it("has the text first, + under it, then the mic and Send at the right", () => {
    const box = at(chatSrc, "<InputGroup className={COMPOSER_FRAME}>");
    const text = at(chatSrc, "<InputGroupTextarea", box);
    const plus = at(chatSrc, 't("chat.menu.more")', text);
    const mic = at(chatSrc, "<MicButton", plus);
    const send = at(chatSrc, "<SendButton", mic);
    const line = at(chatSrc, "className={COMPOSER_LINE}", send);
    // the mic is a button of its own, whatever is typed or runs
    expect(chatSrc.slice(mic, mic + 80)).toContain('className="ml-auto"');
    // the mode, the folder, the branch, the model and the ring are under it
    let from = line;
    for (const part of ["<PermMenu", "props.onWorkdirChange", "<SessionBranch", "<AccountModelPicker", "<ContextRing"]) from = at(chatSrc, part, from);
  });

  it("starts at one line of text and grows", () => {
    expect(chatSrc).toMatch(/rows=\{1\}\s+className=\{cn\(COMPOSER_TEXT, "max-h-\[40vh\] min-h-0 overflow-y-auto"\)\}/);
  });

  it("is the same on the start view", () => {
    const box = at(startSrc, "COMPOSER_FRAME)}");
    const plus = at(startSrc, 'data-testid="start-plus"', at(startSrc, 'data-testid="start-text"', box));
    const mic = at(startSrc, '<MicButton dictation={dictation} className="ml-auto" />', plus);
    const line = at(startSrc, "className={COMPOSER_LINE}", at(startSrc, "<SendButton", mic));
    for (const part of ['testId="start-perm"', "start-folder", "start-branch", "start-tools", "<AccountModelPicker"]) at(startSrc, part, line);
  });
});
