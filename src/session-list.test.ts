import { describe, expect, it } from "vitest";
import type { Session } from "./api";
import { patchSession, summarize } from "./lib/session-list";
import { lastActivity, sessionProviders } from "./lib/session-row";
import appSrc from "./App.tsx?raw";

const s = (id: string, updated_at: number, title = id) => ({ id, title, updated_at, messages: [] }) as unknown as Session;

// a turn's end puts the one session in the list
describe("the session list", () => {
  it("takes one session in its place, newest first", () => {
    const list = [s("a", 30), s("b", 20), s("c", 10)];
    const out = patchSession(list, s("c", 40, "c2"));
    expect(out.map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(out[0].title).toBe("c2");
    expect(out[1]).toBe(list[0]);
    expect(patchSession(list, s("d", 15)).map((x) => x.id)).toEqual(["a", "b", "d", "c"]);
    expect(list.map((x) => x.id)).toEqual(["a", "b", "c"]);
  });

  it("is patched at a turn's end, not read again whole", () => {
    const done = appSrc.slice(appSrc.indexOf('if (event.type === "done") {'), appSrc.indexOf('if (event.type === "info") {'));
    expect(done).toContain(".sessionSummary(session_id)");
    expect(done).toContain("setSessions((list) => patchSession(list, sum))");
    expect(done).not.toContain("refreshSessions()");
  });
});

// the first reads go side by side
describe("the window's first reads", () => {
  it("don't wait for detect_tools or for each other", () => {
    const boot = appSrc.slice(appSrc.indexOf("api.detectTools().then(setTools).catch(() => {});\n      // read beside the rest"));
    // build_info goes out beside them too (What's new, 2026-12-07), awaited by nobody here
    expect(boot.slice(0, 400)).toContain("const built = api.buildInfo();");
    expect(boot.slice(0, 400)).toContain("await Promise.all([refreshProfiles(), refreshSessions(), api.getSettings()])");
    expect(appSrc).not.toContain("setTools(await api.detectTools());");
  });
});

// the list carries summaries, not transcripts
describe("a list entry", () => {
  const row = (role: string, kind: string, ts: number, provider: string | null = null, provider_id: string | null = null) =>
    ({ role, kind, text: "x", ts, provider, provider_id }) as never;
  const full = {
    ...s("a", 5),
    messages: [
      row("user", "text", 10),
      row("tool", "Bash", 11, "codex"),
      row("agent", "text", 12, "codex"),
      row("system", "switch", 13),
      row("agent", "text", 30, null, "gemini"),
      row("agent", "text", 22, null, "cursor"),
      row("agent", "thinking", 20, "claude"),
      row("user", "text", 25),
    ],
  } as Session;

  it("sums up its rows the way main::summary does", () => {
    const sum = summarize(full);
    expect("messages" in sum).toBe(false);
    expect(sum).toMatchObject({ last_ts: 30, providers: ["codex", "gemini", "cursor", "claude"], message_count: 8, user_rows: 2, agent_text_rows: 3, tool_rows: 1 });
    // the list helpers read the summary like the rows
    expect(lastActivity(sum)).toBe(lastActivity(full));
    expect(sessionProviders(sum, null)).toEqual(sessionProviders(full, null));
    expect(sessionProviders(summarize(s("e", 1)), "codex")).toEqual(["codex"]);
    expect(lastActivity(summarize(s("e", 7)))).toBe(7000);
  });

  it("is what the app keeps, and the pages that need rows read them", async () => {
    const api = (await import("./api.ts?raw")).default;
    expect(api).toContain('listSessions: () => invoke<SessionSummary[]>("list_sessions")');
    expect(appSrc).toContain("useState<SessionSummary[]>([])");
    const usage = (await import("./components/UsagePage.tsx?raw")).default;
    expect(usage).toContain("api\n      .listSessionsFull()");
    expect(appSrc).toContain("const compareSides = useFullSessions(compareEntries);");
  });
});
