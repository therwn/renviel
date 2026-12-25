import { describe, expect, it } from "vitest";
import agentBrowser from "../src-tauri/src/agent_browser.rs?raw";

// ACTION_JS as agent_browser.rs sends it to the pane
const start = agentBrowser.indexOf('const ACTION_JS: &str = r##"') + 'const ACTION_JS: &str = r##"'.length;
const ACTION_JS = agentBrowser.slice(start, agentBrowser.indexOf('"##;', start));

// runs it as a page would, with `location` at `href` and one button as ref 0
function run(href: string, hosts: string[]) {
  const u = new URL(href);
  let clicked = 0;
  const button = { isConnected: true, scrollIntoView() {}, focus() {}, click: () => void clicked++ };
  const win: Record<string, unknown> = { K: [button] };
  const fn = new Function("location", "window", "URL", `return (${ACTION_JS})`)(
    { protocol: u.protocol, hostname: u.hostname, pathname: u.pathname, href: u.href },
    win,
    URL
  ) as (key: string, a: unknown, hosts: string[]) => string;
  const answer = JSON.parse(fn("K", { kind: "click", ref: 0 }, hosts));
  return { answer, clicked };
}

describe("an agent's browser action", () => {
  // WKWebView may report the agent's next address
  // while the old page still runs; the action checks the page's own location
  it("does nothing in a document of a host Renviel didn't check", () => {
    expect(run("https://bank.example/account", ["localhost"])).toEqual({
      answer: { error: "moved", url: "https://bank.example/account" },
      clicked: 0,
    });
    expect(run("blob:https://bank.example/0b6f", ["localhost"]).clicked).toBe(0);
  });
  it("acts on a page of a checked host, and on pages of no host", () => {
    expect(run("http://localhost:5173/form", ["localhost"])).toEqual({ answer: { ok: true }, clicked: 1 });
    expect(run("https://Docs.Example/a", ["docs.example"]).clicked).toBe(1);
    expect(run("about:blank", []).clicked).toBe(1);
  });
});
