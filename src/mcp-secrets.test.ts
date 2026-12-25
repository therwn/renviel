import { describe, expect, it } from "vitest";
import type { McpServer, Settings } from "./api";
import {
  envFieldText,
  envFieldValue,
  isMcpSecretRef,
  typedMcpValue,
  keepOwnMcpValues,
  mcpSecretArg,
  mcpSecretRefs,
  settingsForExport,
  shownArg,
} from "./lib/mcp-secrets";
import { mcpRetired } from "./mcp-catalog";
import { parseSettingsImport } from "./lib/settings-import";
// the Settings page's export, as text (Vite's ?raw)
import modal from "./components/SettingsModal.tsx?raw";
import appTsx from "./App.tsx?raw";
import editor from "./components/SettingsParts.tsx?raw";
import directory from "./components/McpDirectory.tsx?raw";
import hook from "./hooks/useMissingMcpSecrets.ts?raw";

const REF = "renviel-keychain:0123456789abcdef0123456789abcdef";

describe("MCP values in the system keychain", () => {
  it("knows a reference only in the shape the backend writes", () => {
    expect(isMcpSecretRef(REF)).toBe(true);
    expect(isMcpSecretRef("renviel-keychain:")).toBe(false);
    expect(isMcpSecretRef("renviel-keychain:0123")).toBe(false);
    expect(isMcpSecretRef(REF.toUpperCase())).toBe(false);
    expect(isMcpSecretRef(` ${REF}`)).toBe(false);
    expect(isMcpSecretRef("ghp_plain")).toBe(false);
  });

  it("shows a stored value as saved, and typing replaces it", () => {
    expect(envFieldText(REF)).toBe("");
    expect(envFieldText("off")).toBe("off");
    expect(envFieldValue("new-key", REF)).toBe("new-key");
    // clearing the field brings the saved value back
    expect(envFieldValue("", REF)).toBe(REF);
    // a row without a saved value is just text
    expect(envFieldValue("", undefined)).toBe("");
    expect(envFieldValue("x", undefined)).toBe("x");
    expect(editor).toContain("value={envFieldText(r.v)}");
    expect(editor).toContain("envFieldValue(e.target.value, x.stored)");
  });

  it("an export holds no value, stored or typed: a stored one as its reference, the names kept", () => {
    const s = {
      theme: "dark",
      mcp_servers: [
        { name: "gh", command: "npx", args: ["-y", "gh-mcp"], env: { GITHUB_TOKEN: REF, TYPED: "sk-typed", EMPTY: "" } },
        { name: "fetch", command: "uvx", args: ["mcp-server-fetch"], env: {}, profiles: ["p1"] },
      ],
    } as unknown as Settings;
    const out = settingsForExport(s);
    const text = JSON.stringify(out);
    expect(text).not.toContain("sk-typed");
    // a reference is only an id: imported here it finds its item again
    expect(out.mcp_servers[0].env).toEqual({ GITHUB_TOKEN: REF, TYPED: "", EMPTY: "" });
    expect(out.mcp_servers[0].args).toEqual(["-y", "gh-mcp"]);
    expect(out.mcp_servers[1].profiles).toEqual(["p1"]);
    // the staged settings themselves are untouched
    expect(s.mcp_servers[0].env.TYPED).toBe("sk-typed");
    // and it reads back as an import, the reference kept
    const back = parseSettingsImport({ renviel_settings: 1, settings: out });
    expect(back.mcp_servers?.[0].env).toEqual({ GITHUB_TOKEN: REF, TYPED: "", EMPTY: "" });
    // the Settings page writes this, not the staged settings
    expect(modal).toContain("settings: settingsForExport(s)");
    expect(modal).not.toMatch(/renviel_settings: 1, settings: s[,}]/);
  });

  it("an import keeps this computer's value where the file leaves one empty", () => {
    const OTHER = "renviel-keychain:ffffffffffffffffffffffffffffffff";
    const current: McpServer[] = [
      { name: "gh", command: "npx", args: [], env: { TOKEN: REF, MODE: "fast" } },
      { name: "db", command: "npx", args: [], env: { URL: OTHER } },
    ];
    const imported: McpServer[] = [
      { name: "gh", command: "npx", args: [], env: { TOKEN: "", MODE: "", EXTRA: "" } },
      { name: "db", command: "npx", args: [], env: { URL: "typed-in-file" } },
      { name: "new", command: "uvx", args: [], env: { TOKEN: "" } },
    ];
    const out = keepOwnMcpValues(imported, current);
    // the stored key stays; a plain current value isn't a stored one
    expect(out[0].env).toEqual({ TOKEN: REF, MODE: "", EXTRA: "" });
    // what the file carries wins
    expect(out[1].env).toEqual({ URL: "typed-in-file" });
    // a server this computer doesn't have gets nothing
    expect(out[2].env).toEqual({ TOKEN: "" });
    // the import goes through it
    expect(modal).toContain("keepOwnMcpValues(reviewed.mcp_servers, s.mcp_servers ?? [])");
  });
  it("asks which references this computer lacks, and shows those as missing", () => {
    const OTHER = "renviel-keychain:ffffffffffffffffffffffffffffffff";
    const servers: McpServer[] = [
      { name: "a", command: "npx", args: [], env: { T: OTHER, U: "plain", V: "" } },
      { name: "b", command: "npx", args: [], env: { T: REF, U: OTHER } },
    ];
    // once each, sorted: the hook asks again only when this list changes
    expect(mcpSecretRefs(servers)).toEqual([REF, OTHER]);
    expect(mcpSecretRefs([])).toEqual([]);
    expect(hook).toContain("api\n      .mcpSecretsMissing(");
    expect(hook).toContain("}, [key]);");
    // the field and the installed list both say so
    expect(editor).toContain("useMissingMcpSecrets([server])");
    expect(editor).toContain('"settings.mcp.valueMissing"');
    expect(directory).toContain("useMissingMcpSecrets(installed)");
    expect(directory).toContain('t("mcp.lostEnv"');
  });
  it("keeps the retired Postgres entry's DSN like an env value", () => {
    const pg = (dsn: string): McpServer => ({
      name: "postgres",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres", dsn],
      env: {},
    });
    expect(mcpSecretArg(pg("postgresql://me:pw@db/app"))).toBe(2);
    // the directory still knows it as retired with a reference in its place
    expect(mcpRetired(pg(REF))).toBe(true);
    // a person's own server keeps its args as written
    expect(mcpSecretArg({ ...pg("x"), command: "uvx" })).toBeNull();
    expect(mcpSecretArg({ ...pg("x"), name: "db" })).toBeNull();
    expect(mcpSecretArg({ ...pg("x"), args: ["-y", "@modelcontextprotocol/server-postgres"] })).toBeNull();
    // the export: a stored DSN as its reference, a plain one (the keychain
    // refused it) left out, other args as they are
    const out = settingsForExport({ mcp_servers: [pg(REF), pg("postgresql://me:pw@db/app")] } as unknown as Settings);
    expect(out.mcp_servers[0].args).toEqual(["-y", "@modelcontextprotocol/server-postgres", REF]);
    expect(out.mcp_servers[1].args).toEqual(["-y", "@modelcontextprotocol/server-postgres", ""]);
    // an import keeps this computer's DSN where the file left it out
    expect(keepOwnMcpValues([pg("")], [pg(REF)])[0].args[2]).toBe(REF);
    expect(mcpSecretRefs([pg(REF)])).toEqual([REF]);
    // lists show dots, the editor shows it as saved
    expect(shownArg(REF)).toBe("•••");
    expect(shownArg("-y")).toBe("-y");
    expect(directory).toContain("sv.args.map(shownArg)");
    expect(editor).toContain("updArgs(args.map((x) => (x.id === r.id ? { ...x, v: envFieldValue(e.target.value, x.stored) } : x)))");
  });

  it("a saved value is held as its reference from then on, not as the typed text", () => {
    const ref = `renviel-keychain:${"a".repeat(32)}`;
    const one = (env: Record<string, string>): McpServer[] => [{ name: "gh", command: "npx", args: [], env }];
    expect(typedMcpValue(one({ KEY: "typed" }))).toBe(true);
    expect(typedMcpValue(one({ KEY: ref, EMPTY: "" }))).toBe(false);
    expect(typedMcpValue([{ name: "postgres", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgres://u:p@h/d"], env: {} }])).toBe(true);
    expect(appTsx).toContain("if (typedMcpValue(s.mcp_servers ?? []))");
    expect(appTsx).toContain("if (settingsRef.current !== s) return;");
  });
});
