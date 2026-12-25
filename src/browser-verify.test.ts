import { beforeAll, describe, expect, it } from "vitest";
import type { ChatMsg, TurnMeta } from "./api";
import { setCurrentLanguage, t, tt } from "./i18n";
import { verifyOffer, VERIFY_PROMPT_KEY } from "./lib/browser-verify";
import { agentToolsReach } from "./providers";
import { IMPORT_NEVER, parseSettingsImport } from "./lib/settings-import";
import { toolPhrase } from "./lib/tool-label";
import modelRs from "../src-tauri/src/model.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import chatTsx from "./components/Chat.tsx?raw";
import cardTsx from "./components/BrowserVerifyCard.tsx?raw";
import settingsTsx from "./components/SettingsModal.tsx?raw";
import appTsx from "./App.tsx?raw";
import confirmTsx from "./components/ConfirmHost.tsx?raw";
import { confirmDialog, registerConfirmHost, type ConfirmRequest } from "./api";

beforeAll(() => setCurrentLanguage("en"));

const msg = (role: ChatMsg["role"], text: string, turn?: Partial<TurnMeta>): ChatMsg => ({
  role,
  kind: "",
  text,
  ts: 1,
  ...(turn ? { turn: { duration_ms: 1000, steps: 1, ...turn } } : {}),
});
const FILE = { path: "src/App.tsx", status: "M", added: 3, removed: 1 };
const changed = (ask = "make the button blue", meta: Partial<TurnMeta> = {}) => [msg("user", ask), msg("agent", "done", { pre: "a", post: "b", files: [FILE], ...meta })];
const base = { on: true, agentTools: true, reach: true, running: false };

describe("Verify after changes", () => {
  it("offers the check under a finished turn that changed files", () => {
    expect(verifyOffer({ ...base, messages: changed() })).toBe(true);
  });

  // the card asked for Claude or Codex while Renviel's
  // tools (the browser's among them) reach every CLI's turn they can
  it("follows where Renviel's tools reach, like Show as a visual", () => {
    for (const p of ["claude", "codex", "opencode", "copilot", "antigravity"] as const) {
      expect(verifyOffer({ ...base, reach: agentToolsReach(p, false, "default"), messages: changed() })).toBe(true);
    }
    expect(verifyOffer({ ...base, reach: agentToolsReach("grok", true, "default"), messages: changed() })).toBe(true);
    expect(verifyOffer({ ...base, reach: agentToolsReach("grok", false, "default"), messages: changed() })).toBe(false);
    expect(verifyOffer({ ...base, reach: agentToolsReach("cursor", true, "plan"), messages: changed() })).toBe(false);
    // Chat hands it the same reach as the visual offer, a Grok project's own
    // `renviel` server included
    expect(chatTsx).toContain("reach: toolsReach,");
    expect(chatTsx).toContain('!(provider === "grok" && grokHeld === session.id)');
    expect(chatTsx).toContain("api.grokProjectHoldsTools(session.id)");
    expect(mainRs).toContain("workdir.is_some_and(|w| engine::grok_project_names_tools(&w))");
    expect(mainRs).toContain("            grok_project_holds_tools,\n");
    expect(tt("agentTools.verifyDesc")).not.toContain("Claude");
    expect(t("tr", "agentTools.verifyDesc")).not.toContain("Claude");
  });

  it("stays away when it can't help or wasn't asked for", () => {
    expect(verifyOffer({ ...base, on: false, messages: changed() })).toBe(false);
    expect(verifyOffer({ ...base, agentTools: false, messages: changed() })).toBe(false);
    // Renviel's tools don't reach this turn
    expect(verifyOffer({ ...base, reach: false, messages: changed() })).toBe(false);
    expect(verifyOffer({ ...base, running: true, messages: changed() })).toBe(false);
    // nothing changed, or no checkpoint to say so
    expect(verifyOffer({ ...base, messages: [msg("user", "explain"), msg("agent", "it does x", { pre: "a", post: "a", files: [] })] })).toBe(false);
    expect(verifyOffer({ ...base, messages: [msg("user", "x"), msg("agent", "y", { files: [FILE] })] })).toBe(false);
    // undone, or the turn failed
    expect(verifyOffer({ ...base, messages: changed("x", { reverted: true }) })).toBe(false);
    expect(verifyOffer({ ...base, messages: [...changed(), { role: "system", kind: "error", text: "boom", ts: 2 }] })).toBe(false);
  });

  it("doesn't offer itself again after its own check, in either language", () => {
    for (const l of ["en", "tr"] as const) {
      expect(verifyOffer({ ...base, messages: changed(t(l, VERIFY_PROMPT_KEY)) })).toBe(false);
    }
  });

  it("is a setting of its own: off by default, typed on import, one click to send", () => {
    expect(modelRs).toMatch(/#\[serde\(default\)\]\s*pub verify_after_changes: bool/);
    expect(modelRs).toContain("verify_after_changes: false,");
    expect(IMPORT_NEVER).not.toContain("verify_after_changes");
    expect(parseSettingsImport({ theme: "dark", verify_after_changes: true }).verify_after_changes).toBe(true);
    expect(() => parseSettingsImport({ theme: "dark", verify_after_changes: "yes" })).toThrow();
    expect(settingsTsx).toContain('set("verify_after_changes", v)');
    expect(appTsx).toContain("verifyAfterChanges={!!settings?.verify_after_changes}");
    // the message goes only from the card's button
    expect(chatTsx).toContain("sendRef.current(t(VERIFY_PROMPT_KEY))");
    expect(chatTsx.match(/VERIFY_PROMPT_KEY/g)?.length).toBe(2);
    // the person asked for it: the suggestion memory doesn't learn from its buttons
    expect(cardTsx).not.toContain("data-outcome=");
    expect(tt("verifyBrowser.prompt")).toContain("browser_screenshot");
    expect(tt("verifyBrowser.prompt")).toContain("browser_network");
  });
});

describe("the browser tools' rows", () => {
  it("say what the agent did", () => {
    const p = (name: string, input = "") => toolPhrase(name, input, tt);
    expect(p("mcp__renviel__browser_network", '{"failed":true}')).toBe("Read the browser page's failed requests");
    expect(p("mcp__renviel__browser_network", "{}")).toBe("Read the browser page's requests");
    expect(p("mcp__renviel__browser_screenshot", "{}")).toBe("Took a picture of the browser page");
    expect(p("mcp__renviel__browser_eval_read", '{"expression":"document.title"}')).toBe("Ran a script in the browser page");
    expect(p("mcp_tool_call", "browser_screenshot")).toBe("Took a picture of the browser page");
  });

  it("ask before a script runs, with its code shown as it is", () => {
    expect(appTsx).toContain('r.kind === "eval" && r.code != null');
    // the code is appended, never a {var} (replaceAll would read "$&" in it)
    expect(appTsx).toContain('tt("agentBrowser.eval", { host: r.host ?? "", title })}\\n\\n${showInvisible(r.code)}');
    expect(tt("agentBrowser.eval", { host: "localhost", title: "T" })).toContain("localhost");
  });

  // a script question lasts its turn; at the turn's end
  // agent_browser.rs says "gone" and the dialog leaves without an answer
  it("take a script question off screen when its turn ends", async () => {
    expect(appTsx).toContain('if (r.kind === "gone") {');
    expect(appTsx).toContain("asks.get(req)?.abort();");
    expect(appTsx).toContain('{ yes: "run", fromAgent: true, signal: gone.signal }');
    expect(appTsx).toContain('if (!gone.signal.aborted) void api.browserAgentAnswer(r.req, ok ? "yes" : "no")');
    expect(confirmTsx).toContain('req.signal?.addEventListener("abort"');
    // the dialog gets the signal, and a moot one isn't asked at all
    const seen: ConfirmRequest[] = [];
    const off = registerConfirmHost((req) => {
      seen.push(req);
      req.signal?.addEventListener("abort", () => req.resolve(false));
    });
    const gone = new AbortController();
    const asked = confirmDialog("may this run?", undefined, { fromAgent: true, signal: gone.signal });
    expect(seen[0]?.signal).toBe(gone.signal);
    gone.abort();
    expect(await asked).toBe(false);
    expect(await confirmDialog("late", undefined, { signal: gone.signal })).toBe(false);
    expect(seen.length).toBe(1);
    off();
  });
});
