import { describe, expect, it } from "vitest";
import modalSrc from "./components/SettingsModal.tsx?raw";
import { blankMcpServer, deviceLabel, mcpErrors } from "./components/SettingsParts";

const srv = (name: string, command = "npx") => ({ name, command, args: [], env: {} });

describe("mcpErrors", () => {
  it("accepts a valid server", () => {
    expect(mcpErrors(srv("github"), [srv("github")])).toEqual([]);
  });
  it("requires name and command", () => {
    const e = mcpErrors(srv("", ""), [srv("", "")]);
    expect(e).toContain("Name is required.");
    expect(e).toContain("Command is required.");
  });
  it("a row nothing was typed in shows no error and is left out of a save", () => {
    expect(blankMcpServer(srv("", ""))).toBe(true);
    expect(blankMcpServer({ ...srv(" ", ""), args: [""], env: { "": "" } })).toBe(true);
    expect(blankMcpServer(srv("gh", ""))).toBe(false);
    expect(blankMcpServer({ ...srv("", ""), env: { KEY: "" } })).toBe(false);
    expect(modalSrc).toContain("blankMcpServer(x) ? [] : mcpErrors(x, mcpServers, s.language)");
    expect(modalSrc).toContain("onSave({ ...s, mcp_servers: mcpServers.filter((x) => !blankMcpServer(x)) });");
  });
  it("rejects bad characters and duplicates", () => {
    expect(mcpErrors(srv("my server"), [srv("my server")]).join()).toMatch(/letters/);
    const all = [srv("gh"), srv("gh")];
    expect(mcpErrors(all[0], all).join()).toMatch(/already named/);
    // " gh" is saved trimmed — still the same server name
    expect(mcpErrors(srv(" gh"), [srv(" gh"), srv("gh ")]).join()).toMatch(/already named/);
  });
  it("rejects names the agents fold into one", () => {
    const all = [srv("my.api"), srv("my_api"), srv("other")];
    expect(mcpErrors(all[0], all).join()).toMatch(/same name/);
    expect(mcpErrors(all[1], all).join()).toMatch(/same name/);
    expect(mcpErrors(all[2], all)).toEqual([]);
  });
});

describe("deviceLabel", () => {
  it("summarizes common user agents", () => {
    expect(
      deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
    ).toBe("macOS · Safari");
    expect(
      deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36")
    ).toBe("Windows · Chrome");
    expect(deviceLabel("ureq/3.0.0")).toBe("Renviel app");
    expect(deviceLabel(null)).toBe("Unknown device");
  });
});
