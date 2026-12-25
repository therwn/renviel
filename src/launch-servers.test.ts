import { describe, expect, it } from "vitest";
import overview from "./components/OverviewPanel.tsx?raw";
import tools from "../src-tauri/src/renviel_tools.rs?raw";
import agentBrowser from "../src-tauri/src/agent_browser.rs?raw";
import { setCurrentLanguage } from "./i18n";
import devRows from "./components/DevServers.tsx?raw";
import { devEnvLine, devErrorText, devLive, devPort, devShown, devStatusText } from "./lib/launch-servers";
import type { DevServer } from "./api";

const srv = (p: Partial<DevServer>): DevServer => ({ name: "web", command: "npm run dev", source: "renviel", env: [], fingerprint: "f", status: "stopped", url: null, code: null, error: null, ...p });

describe("dev servers", () => {
  it("say a refusal in the person's words", () => {
    setCurrentLanguage("en");
    expect(devErrorText("dev:missing:pnpm")).toBe("pnpm isn't installed or isn't on PATH.");
    expect(devErrorText("Error: dev:running")).toBe("It's running already.");
    expect(devErrorText("dev:outside:../x.sh")).toContain("../x.sh");
    expect(devErrorText("something else")).toBe("something else");
    expect(devErrorText("dev:changed")).toContain("changed");
    expect(devErrorText("dev:env:DYLD_INSERT_LIBRARIES")).toContain("DYLD_INSERT_LIBRARIES");
  });

  it("show the command and its env on one line each, whole, with unseen characters marked", () => {
    expect(devEnvLine(["NODE_OPTIONS", "--require ./x.js"])).toBe("NODE_OPTIONS=--require ./x.js");
    expect(devShown("a\nb\u202Ec")).toBe("a⏎b<U+202E>c");
    const long = "x".repeat(900);
    expect(devShown(long)).toBe(long);
    // a start names the fingerprint of the row the person saw
    expect(devRows).toContain("api.devServerStart(sessionId, s.name, s.fingerprint)");
    expect(devRows).toContain("devEnvLine(pair)");
  });

  it("read state, liveness and the port", () => {
    setCurrentLanguage("en");
    expect(devLive(srv({ status: "starting" })) && devLive(srv({ status: "ready" }))).toBe(true);
    expect(devLive(srv({ status: "failed" }))).toBe(false);
    expect(devStatusText(srv({ status: "failed", code: 1 }))).toBe("Exited with 1");
    expect(devStatusText(srv({}))).toBeNull();
    expect(devPort("http://localhost:5173/")).toBe("localhost:5173");
    expect(devPort("not a url")).toBeNull();
  });

  it("are a block of the session's column, and the agent only reads them", () => {
    expect(overview).toContain('"env", "dev"');
    expect(overview).toContain("<DevServerRows");
    expect(tools).toContain('"name": "dev_servers"');
    // starting stays the person's: no tool starts or stops one
    expect(tools).not.toMatch(/dev_server_(start|stop)/);
    expect(agentBrowser).not.toMatch(/dev_servers::start/);
  });
});
