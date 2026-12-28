import { describe, expect, it } from "vitest";
import { dict } from "./i18n";
import { MCP_CATALOG, MCP_CATEGORIES, mcpOutdated, mcpRetired, mcpToServer, mcpUpdated } from "./mcp-catalog";

const entry = (id: string) => MCP_CATALOG.find((e) => e.id === id)!;

describe("mcp catalog", () => {
  it("has unique ids", () => {
    const ids = MCP_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("flags installs made from an older entry", () => {
    // Stripe before the OAuth remote: package + dead --tools flag + key
    const oldStripe = {
      name: "stripe",
      command: "npx",
      args: ["-y", "@stripe/mcp", "--tools=all"],
      env: { STRIPE_SECRET_KEY: "sk_x" },
    };
    expect(mcpOutdated(entry("stripe"), oldStripe)).toBe(true);
    expect(mcpOutdated(entry("stripe"), mcpToServer(entry("stripe")))).toBe(false);
  });

  it("ignores user-filled args and keeps entered keys on update", () => {
    const fs = mcpToServer(entry("filesystem"), { dir: "/Users/me/code" });
    expect(mcpOutdated(entry("filesystem"), fs)).toBe(false);

    const oldBrave = {
      name: "brave-search",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-brave-search"],
      env: { BRAVE_API_KEY: "BSA123" },
    };
    const next = mcpUpdated(entry("brave-search"), oldBrave);
    expect(next.args).toContain("@brave/brave-search-mcp-server");
    expect(next.env.BRAVE_API_KEY).toBe("BSA123");
  });

  it("never offers to replace a customised or hand-made server", () => {
    // a directory install with a flag the user added
    const pw = mcpToServer(entry("playwright"));
    expect(mcpOutdated(entry("playwright"), { ...pw, args: [...pw.args, "--headless"] })).toBe(false);
    // the user's own `github` server that only shares the catalog id
    const own = {
      name: "github",
      command: "docker",
      args: ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server"],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_x" },
    };
    expect(mcpOutdated(entry("github"), own)).toBe(false);
    expect(mcpUpdated(entry("github"), own)).toBe(own);
    // an optional key left out on purpose isn't "outdated"
    expect(mcpOutdated(entry("context7"), { ...mcpToServer(entry("context7")), env: {} })).toBe(false);
    // a filesystem install run through another launcher keeps its dir
    const fs = mcpToServer(entry("filesystem"), { dir: "/Users/me/code" });
    expect(mcpOutdated(entry("filesystem"), { ...fs, command: "bunx" })).toBe(false);
  });

  it("keeps the user's own env keys and extra args on update", () => {
    const oldDevtools = {
      name: "chrome-devtools",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest", "--headless"],
      env: { DEBUG: "1" },
    };
    expect(mcpOutdated(entry("chrome-devtools"), oldDevtools)).toBe(true);
    expect(mcpUpdated(entry("chrome-devtools"), oldDevtools)).toEqual({
      name: "chrome-devtools",
      command: "npx",
      args: ["-y", "chrome-devtools-mcp@latest", "--no-usage-statistics", "--isolated", "--headless"],
      env: { DEBUG: "1" },
    });
    // an old Slack install: entered keys stay, blank old ones go, the new key is asked
    const oldSlack = {
      name: "slack",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-slack"],
      env: { SLACK_BOT_TOKEN: "xoxb-1", SLACK_TEAM_ID: "", MY_PROXY: "http://p" },
    };
    expect(mcpUpdated(entry("slack"), oldSlack).env).toEqual({
      SLACK_BOT_TOKEN: "xoxb-1",
      MY_PROXY: "http://p",
      SLACK_MCP_XOXP_TOKEN: "",
    });
    // today's figma command line from before the telemetry opt-out
    const oldFigma = {
      name: "figma",
      command: "npx",
      args: ["-y", "figma-developer-mcp", "--stdio"],
      env: { FIGMA_API_KEY: "figd_1" },
    };
    expect(mcpOutdated(entry("figma"), oldFigma)).toBe(true);
    expect(mcpUpdated(entry("figma"), oldFigma).env).toEqual({
      FIGMA_API_KEY: "figd_1",
      FRAMELINK_TELEMETRY: "off",
    });
  });

  it("the browser servers start with a profile that keeps nothing, and older installs can move to it", () => {
    const pw = entry("playwright");
    const dt = entry("chrome-devtools");
    expect(pw.group).toBe("browser");
    expect(dt.group).toBe("browser");
    expect(pw.args).toEqual(["-y", "@playwright/mcp@latest", "--isolated"]);
    expect(dt.args).toContain("--isolated");
    expect(dt.args).toContain("--no-usage-statistics");
    // today's lines are current; the lines the directory wrote before are offered the update
    expect(mcpOutdated(pw, mcpToServer(pw))).toBe(false);
    expect(mcpOutdated(dt, mcpToServer(dt))).toBe(false);
    const oldPw = { name: "playwright", command: "npx", args: ["-y", "@playwright/mcp@latest"], env: {} };
    expect(mcpOutdated(pw, oldPw)).toBe(true);
    expect(mcpUpdated(pw, oldPw).args).toEqual(["-y", "@playwright/mcp@latest", "--isolated"]);
    const oldDt = { name: "chrome-devtools", command: "npx", args: ["-y", "chrome-devtools-mcp@latest", "--no-usage-statistics"], env: {} };
    expect(mcpOutdated(dt, oldDt)).toBe(true);
    expect(mcpUpdated(dt, oldDt).args).toEqual(dt.args);
    // a flag the new line already holds is not doubled; one the person added stays once
    const own = { ...oldPw, args: [...pw.args, "--headless"] };
    expect(mcpOutdated(pw, own)).toBe(false);
    const withFlags = { ...oldPw, args: [...oldPw.args, "--isolated", "--browser", "msedge"] };
    expect(mcpUpdated(pw, withFlags).args).toEqual(["-y", "@playwright/mcp@latest", "--isolated", "--browser", "msedge"]);
    // adding stays the person's click: no key is asked and nothing is pre-filled
    expect(pw.setup ?? []).toEqual([]);
    expect(dt.setup ?? []).toEqual([]);
  });

  it("every featured entry and the group's text exist in both languages", () => {
    const featured = MCP_CATALOG.filter((x) => x.group);
    expect(featured.map((e) => e.id).sort()).toEqual(["chrome-devtools", "playwright"]);
    for (const e of featured) {
      for (const lang of [dict.en, dict.tr] as Record<string, string>[]) {
        expect(lang[e.descKey as string], `${e.id} desc`).toBeTruthy();
        expect(lang[e.noteKey as string], `${e.id} note`).toBeTruthy();
      }
    }
    for (const k of ["title", "lead"]) {
      expect((dict.en as Record<string, string>)[`mcp.browser.${k}`], k).toBeTruthy();
      expect((dict.tr as Record<string, string>)[`mcp.browser.${k}`], k).toBeTruthy();
    }
    // the owner had the "Before you use it" box removed (2026-10-22): one line under the title
    expect((dict.en as Record<string, string>)["mcp.browser.safetyTitle"]).toBeUndefined();
    expect((dict.en as Record<string, string>)["mcp.browser.lead"].split(". ").length).toBe(1);
  });

  it("every category chip has servers and a name in both languages", () => {
    // the Discover tab's chips (2026-10-22): an empty chip would filter to nothing
    for (const c of MCP_CATEGORIES) {
      expect(MCP_CATALOG.some((e) => e.category === c), c).toBe(true);
      for (const lang of [dict.en, dict.tr] as Record<string, string>[]) expect(lang[`custom.mcpCat.${c}`], c).toBeTruthy();
    }
    for (const e of MCP_CATALOG) expect(MCP_CATEGORIES, e.id).toContain(e.category);
  });

  it("every entry's text and fields exist in both languages", () => {
    for (const e of MCP_CATALOG) {
      for (const lang of [dict.en, dict.tr] as Record<string, string>[]) {
        expect(e.descKey && lang[e.descKey], `${e.id} desc`).toBeTruthy();
        if (e.noteKey) expect(lang[e.noteKey], `${e.id} note`).toBeTruthy();
        for (const f of e.setup ?? []) if (f.labelKey) expect(lang[f.labelKey], `${e.id} ${f.key}`).toBeTruthy();
      }
    }
  });

  it("keeps secrets off the command line and remotes on https", () => {
    for (const e of MCP_CATALOG) {
      // a key the person types goes to env, never into args (`ps` is world-readable)
      for (const f of e.setup ?? []) if (f.secret) expect(f.kind, `${e.id} ${f.key}`).toBe("env");
      const remote = e.args.indexOf("mcp-remote");
      if (remote >= 0) expect(e.args[remote + 1], e.id).toMatch(/^https:\/\//);
      // a header value only ever names an env variable
      for (const a of e.args) if (/^[A-Za-z-]+:/.test(a) && !a.startsWith("https:")) expect(a, e.id).toMatch(/\$\{[A-Z_]+\}/);
    }
  });

  it("moves Blender to its renamed package with telemetry off", () => {
    const old = { name: "blender", command: "uvx", args: ["blender-mcp"], env: {} };
    expect(mcpOutdated(entry("blender"), old)).toBe(true);
    expect(mcpUpdated(entry("blender"), old)).toEqual({
      name: "blender",
      command: "uvx",
      args: ["mcp-for-blender"],
      env: { DISABLE_TELEMETRY: "true" },
    });
    expect(mcpOutdated(entry("blender"), mcpToServer(entry("blender")))).toBe(false);
  });

  it("moves Atlassian to v2 and keeps the account limits", () => {
    const v1 = { name: "atlassian", command: "npx", args: ["-y", "mcp-remote", "https://mcp.atlassian.com/v1/mcp"], env: {}, off: ["p2"] };
    expect(mcpOutdated(entry("atlassian"), v1)).toBe(true);
    const next = mcpUpdated(entry("atlassian"), v1);
    expect(next).toEqual({ ...v1, args: ["-y", "mcp-remote", "https://mcp.atlassian.com/v2/mcp"] });
    expect(mcpOutdated(entry("atlassian"), next)).toBe(false);
    // the person's own address (one site, an API token) is theirs
    const own = { ...v1, args: ["-y", "mcp-remote", "https://mcp.atlassian.com/v1/mcp/authv2"] };
    expect(mcpOutdated(entry("atlassian"), own)).toBe(false);
  });

  it("Exa needs no key now; an install that has one stays as it is", () => {
    const old = { name: "exa", command: "npx", args: ["-y", "exa-mcp-server"], env: { EXA_API_KEY: "k" } };
    expect(mcpOutdated(entry("exa"), old)).toBe(false);
    const empty = { ...old, env: { EXA_API_KEY: "" }, off: ["p2"] };
    expect(mcpUpdated(entry("exa"), empty)).toEqual({ name: "exa", command: "npx", args: ["-y", "mcp-remote", "https://mcp.exa.ai/mcp"], env: {}, off: ["p2"] });
  });

  it("fills the Azure DevOps organization into its command line", () => {
    expect(mcpToServer(entry("azure-devops"), { organization: "contoso" }).args).toEqual(["-y", "@azure-devops/mcp", "contoso"]);
  });

  it("flags only real installs of retired entries", () => {
    expect(
      mcpRetired({
        name: "postgres",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres", "postgresql://u@h/db"],
        env: {},
      })
    ).toBe(true);
    // the user's own `postgres` server
    expect(
      mcpRetired({ name: "postgres", command: "uvx", args: ["postgres-mcp", "--access-mode=restricted"], env: {} })
    ).toBe(false);
    expect(mcpRetired(mcpToServer(entry("github")))).toBe(false);
  });

  it("keeps fixed env values when installing", () => {
    expect(mcpToServer(entry("figma"), { FIGMA_API_KEY: "figd_1" }).env).toEqual({
      FIGMA_API_KEY: "figd_1",
      FRAMELINK_TELEMETRY: "off",
    });
  });
});
