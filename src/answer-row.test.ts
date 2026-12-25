// Owner, 2026-12-22: an answer has one row under it (its actions, then the
// turn's details), a stopped one says so, and a fork is marked by an icon.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import chatSrc from "./components/Chat.tsx?raw";
import sidebarSrc from "./components/Sidebar.tsx?raw";
import tabsSrc from "./components/SessionTabs.tsx?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import { TurnFooter } from "./components/ChatExtras";
import { ForkMark } from "./components/Sidebar";
import { setCurrentLanguage } from "./i18n";
import { modelName } from "./lib/models";
import { forkTitle } from "./lib/session-title";
import type { TurnMeta } from "./api";

beforeAll(() => setCurrentLanguage("en"));

const foot = (meta: Partial<TurnMeta>) =>
  renderToStaticMarkup(
    createElement(TurnFooter, {
      sessionId: "s",
      idx: 0,
      meta: { duration_ms: 7000, steps: 1, ...meta } as TurnMeta,
      running: false,
      onSession: () => {},
      actions: createElement("button", { type: "button" }, "copy"),
    } as never),
  );

describe("the row under an answer", () => {
  it("says a stopped turn was stopped, always in sight, and how long it ran once", () => {
    const html = foot({ stopped: true });
    expect(html).toContain("Stopped · 7s");
    // outside the part that waits for the pointer
    expect(html.indexOf("Stopped")).toBeLessThan(html.indexOf("opacity-0"));
    expect(html.match(/7s/g)?.length).toBe(1);
    expect(foot({})).not.toContain("Stopped");
  });

  it("holds the answer's actions and the turn's details, without boxes", () => {
    const html = foot({ model: "claude-opus-5-6", effort: "high" });
    expect(html.indexOf("copy")).toBeLessThan(html.indexOf("Opus 5.6 · High"));
    expect(html).not.toContain("border-border");
    // the id as sent stays on hover
    expect(html).toContain("claude-opus-5-6");
    // no second row in the bubble when the turn's row has them
    expect(chatSrc).toContain("m.turn ? null : (");
    expect(chatSrc).toContain("<AnswerFoot");
  });

  it("leaves a level nobody chose out", () => {
    expect(foot({ model: "claude-opus-5-6", effort: "default" })).toContain(">Opus 5.6<");
  });
});

describe("a model's name", () => {
  it("reads as people say it, another vendor's id as it is", () => {
    expect(modelName("claude-opus-5-6")).toBe("Opus 5.6");
    expect(modelName("claude-haiku-5-5-20261001")).toBe("Haiku 5.5");
    expect(modelName("claude-fable-5")).toBe("Fable 5");
    expect(modelName("gpt-6.3-astra")).toBe("GPT-6.3-Astra");
    expect(modelName("openrouter/some-model")).toBe("openrouter/some-model");
  });
});

describe("a stopped turn", () => {
  it("is recorded, with a row of its own when it was stopped before a word", () => {
    expect(mainRs).toContain("stopped: cancelled && !last_error.as_ref().is_some_and(|(_, limit)| *limit),");
    expect(mainRs).toContain("|| meta.stopped");
  });
});

describe("a fork's mark", () => {
  it("is an icon in front of its title, which drops the sign it was named with", () => {
    expect(forkTitle({ title: "Fix the build ⑂", forked_from: "a" })).toBe("Fix the build");
    expect(forkTitle({ title: "Fix the build ⑂ ⑂", forked_from: "a" })).toBe("Fix the build");
    // a title that isn't a fork's stays as it was typed
    expect(forkTitle({ title: "About ⑂", forked_from: null })).toBe("About ⑂");
    expect(renderToStaticMarkup(createElement(ForkMark))).toContain('aria-label="Forked from another session"');
    expect(sidebarSrc).toContain("{forkTitle(s, t)}");
    expect(tabsSrc).toContain("{s.forked_from && <ForkMark />}");
  });
});
