import { beforeAll, describe, expect, it } from "vitest";
import { IMPORT_NEVER, parseSettingsImport } from "./lib/settings-import";
import { setCurrentLanguage, t, tt } from "./i18n";
import { toolPhrase } from "./lib/tool-label";
import { agentToolsReach } from "./providers";
import toolsRs from "../src-tauri/src/renviel_tools.rs?raw";
import modelRs from "../src-tauri/src/model.rs?raw";
import mainRs from "../src-tauri/src/main.rs?raw";
import apiTs from "./api.ts?raw";
import panelTsx from "./components/OverviewPanel.tsx?raw";
import devTsx from "./components/DevServers.tsx?raw";

beforeAll(() => setCurrentLanguage("en"));

describe("the agents' reading tools", () => {
  it("reads the terminals only when the person turned it on, never from a file", () => {
    expect(IMPORT_NEVER).toContain("agent_terminal_read");
    // typed like the rest, so a broken file still fails loudly
    expect(() => parseSettingsImport({ theme: "dark", agent_terminal_read: "yes" })).toThrow();
    expect(modelRs).toMatch(/#\[serde\(default\)\]\s*pub agent_terminal_read: bool/);
    expect(modelRs).toContain("agent_terminal_read: false,");
    expect(toolsRs).toContain("if terminals_on {");
    expect(toolsRs).toContain("the person hasn't let agents read the terminals");
  });

  it("names its rows in plain words", () => {
    const p = (name: string, input = "") => toolPhrase(name, input, tt);
    expect(p("mcp__renviel__terminal_read", '{"id":"2","lines":40}')).toBe("Read the last 40 lines of Terminal 2");
    expect(p("mcp__renviel__terminal_read", '{"id":"sess#3"}')).toBe("Read the last 80 lines of Terminal 3");
    expect(p("mcp__renviel__terminal_read", '{"id":2}')).toBe("Read the last 80 lines of Terminal 2");
    expect(p("mcp__renviel__terminal_read", "{}")).toBe("Read the last 80 lines of the terminal");
    expect(p("mcp__renviel__terminal_list", "{}")).toBe("Listed the terminals");
    expect(p("mcp__renviel__browser_console", '{"level":"error"}')).toBe("Read the browser console's errors");
    expect(p("mcp__renviel__session_search", '{"query":"billing"}')).toBe("Searched the conversations for “billing”");
    // Codex shows the tool's name only
    expect(p("mcp_tool_call", "terminal_read")).toBe("Read a terminal");
    expect(p("mcp_tool_call", "browser_console")).toBe("Read the browser console");
    // the rest of the server's tools keep the general wording
    expect(p("mcp__renviel__sessions_list", "{}")).toBe(tt("chat.stage.mcp", { server: "renviel", tool: "sessions list" }));
    // a CLI that names them `renviel_<tool>` (Pi), a title with the server (Antigravity)
    expect(p("renviel_terminal_list", "{}")).toBe("Listed the terminals");
    expect(p("renviel-browser_console", '{"level":"error"}')).toBe("Read the browser console's errors");
    expect(p("mcp_tool_call", "renviel: terminal_list")).toBe("Listed the terminals");
  });

  it("knows which turns get them, as renviel_tools::reaches does", () => {
    for (const p of ["claude", "codex", "opencode", "copilot", "antigravity"] as const) {
      expect(agentToolsReach(p, false, "plan")).toBe(true);
    }
    expect(agentToolsReach("grok", false, "default")).toBe(false);
    expect(agentToolsReach("grok", true, "default")).toBe(true);
    expect(agentToolsReach("cursor", true, "agent")).toBe(true);
    expect(agentToolsReach("cursor", true, "ask")).toBe(false);
    expect(agentToolsReach("cursor", true, "plan")).toBe(false);
    expect(agentToolsReach("cursor", false, "agent")).toBe(false);
    expect(agentToolsReach("pi", true, "all")).toBe(true);
    expect(agentToolsReach("pi", true, "read")).toBe(false);
    expect(toolsRs).toContain("Provider::Cursor | Provider::Pi => profile.home_dir.is_some() && !read_only,");
    expect(toolsRs).toContain("Provider::Grok => profile.home_dir.is_some(),");
  });
});

describe("servers the agent started", () => {
  it("are read by the Dev servers block and found by the backend", () => {
    expect(mainRs).toContain("dev_servers_agent,");
    expect(apiTs).toContain('invoke<AgentServer[]>("dev_servers_agent"');
    // the block shows with only an agent's server, and polls while mounted
    expect(panelTsx).toContain("dev.servers.length > 0 || agentServers.length > 0");
    expect(devTsx).toContain("AGENT_SERVER_POLL_MS = 5000");
    expect(tt("agentTools.dev.started", { address: "localhost:5173" })).toBe("Started by the agent: localhost:5173");
  });
});

describe("which agents get Renviel's tools", () => {
  it("reaches every CLI that takes an MCP server for one turn, and Settings says so without naming two", () => {
    // attach_for: per run (Claude, Codex, OpenCode, Copilot, Antigravity) or
    // through the account's own config file (Cursor, Grok, Pi)
    expect(toolsRs).toContain("pub fn attach_for(");
    for (const p of ["OpenCode", "Copilot"]) expect(toolsRs).toContain(`Provider::${p} => {`);
    expect(toolsRs).toContain("if !matches!(provider, Provider::Cursor | Provider::Grok | Provider::Pi) {");
    expect(mainRs).toContain("renviel_tools::attach_for(&mut cmd, &profile, &session_id, read_only)");
    // never for a run nobody watches, nor one fed by other people's text
    expect(mainRs).toContain("let tools_on = !unattended && !third_party && settings.agent_tools;");
    for (const lang of ["en", "tr"]) {
      for (const key of ["settings.advanced.agentToolsDesc", "agentTools.terminalReadDesc", "settings.advanced.agentDevicesDesc"] as const) {
        expect(t(lang, key)).not.toMatch(/Claude|Codex/);
      }
    }
  });
});
