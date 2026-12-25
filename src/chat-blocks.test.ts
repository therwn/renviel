import { describe, expect, it } from "vitest";
import type { ChatMsg } from "./api";
import { deployHost, deployOf, deployUrl, liveDeploys, turnDeploys } from "./lib/deploy";
import { answerSources, citeLabel, splitCites } from "./lib/citations";

const tool = (text: string, output: string | null, ok: boolean | null = true, exit = 0): ChatMsg =>
  ({
    role: "tool",
    kind: "command",
    text,
    ts: 1,
    tool: output === null ? undefined : { id: "t", ok, exit_code: exit, output },
  }) as ChatMsg;

describe("deploy detection", () => {
  it("knows the hosts' own deploy commands and nothing else", () => {
    expect(deployHost("npx wrangler deploy")).toBe("cloudflare");
    expect(deployHost("wrangler pages deploy dist")).toBe("cloudflare");
    expect(deployHost("vercel --prod")).toBe("vercel");
    expect(deployHost("npx vercel")).toBe("vercel");
    expect(deployHost("vercel env pull")).toBeNull();
    expect(deployHost("netlify deploy --prod --dir dist")).toBe("netlify");
    expect(deployHost("flyctl deploy")).toBe("fly");
    expect(deployHost("firebase deploy --only hosting")).toBe("firebase");
    expect(deployHost("railway up")).toBe("railway");
    expect(deployHost("npm run build")).toBeNull();
    expect(deployHost("git push origin main")).toBeNull();
  });

  it("reads a project's deploy script from what it printed", () => {
    expect(deployHost("npm run deploy", "Uploaded renviel\nhttps://renviel.acme.workers.dev")).toBe("cloudflare");
    expect(deployHost("pnpm deploy", "nothing here")).toBeNull();
  });

  it("takes the labelled address, production over preview", () => {
    const out = "Preview: https://app-git-x.vercel.app\nProduction: https://app.vercel.app [3s]";
    expect(deployUrl("vercel", out)).toEqual({ url: "https://app.vercel.app", target: "production" });
    expect(deployUrl("netlify", "Website draft URL: https://abc--site.netlify.app")).toEqual({
      url: "https://abc--site.netlify.app",
      target: "preview",
    });
  });

  it("skips dashboards and colours, prefers the host's own domain", () => {
    const out =
      "\u001b[32mInspect: https://vercel.com/acme/app/123\u001b[0m\nsee https://example.org/docs\nhttps://app-123.vercel.app.";
    expect(deployUrl("vercel", out).url).toBe("https://app-123.vercel.app");
  });

  it("a failed deploy has no address; a row without an outcome says so", () => {
    expect(deployOf(tool("wrangler deploy", "Error: auth", false, 1))).toMatchObject({ status: "failed", url: null, exitCode: 1 });
    expect(deployOf(tool("wrangler deploy", null))?.status).toBe("unknown");
    expect(liveDeploys([tool("wrangler deploy", "", null)])[0].status).toBe("running");
  });

  it("keeps the last deploy per host of the turn", () => {
    const msgs: ChatMsg[] = [
      { role: "user", kind: "text", text: "ship", ts: 1 } as ChatMsg,
      tool("netlify deploy --prod", "Error", false, 2),
      tool("netlify deploy --prod", "Website URL: https://site.netlify.app"),
      { role: "agent", kind: "text", text: "done", ts: 2 } as ChatMsg,
    ];
    const d = turnDeploys(msgs, 3);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ status: "ok", url: "https://site.netlify.app", target: "production" });
  });
});

describe("citations", () => {
  it("cuts the answer at marks the turn has sources for", () => {
    expect(splitCites("See [1] and [2].", 2)).toEqual(["See ", 1, " and ", 2, "."]);
    expect(splitCites("Only [3] here", 2)).toEqual(["Only [3] here"]);
    expect(splitCites("a[^1] [1](x) [0]", 2)).toEqual(["a[^1] [1](x) [0]"]);
    expect(splitCites("[1][2]", 2)).toEqual([1, 2]);
  });

  it("an answer finds its turn's sources even before the turn's last row", () => {
    const msgs = [
      { role: "user", kind: "text", text: "q", ts: 1 },
      { role: "agent", kind: "text", text: "per [1]", ts: 2 },
      { role: "agent", kind: "text", text: "end", ts: 3, turn: { sources: [{ url: "https://a.dev/x", title: "A" }] } },
    ] as unknown as ChatMsg[];
    expect(answerSources(msgs, 1).map((s) => s.url)).toEqual(["https://a.dev/x"]);
  });

  it("labels a chip by its site", () => {
    expect(citeLabel("https://developers.cloudflare.com/workers/")).toBe("cloudflare.com");
    expect(citeLabel("https://www.example.org/a")).toBe("example.org");
  });
});
