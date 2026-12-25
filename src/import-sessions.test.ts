import { describe, expect, it } from "vitest";
import type { Profile, TerminalSession } from "./api";
import { filterSessions, fmtSize, importMode, importTarget } from "./lib/import-sessions";

const prof = (id: string, provider: Profile["provider"], hint: string | null): Profile => ({
  id,
  provider,
  label: id,
  account_hint: hint,
  created_at: 0,
});
const row = (id: string, provider: TerminalSession["provider"], title: string, cwd = "/work/api"): TerminalSession => ({
  provider,
  id,
  title,
  cwd,
  updated_at: 0,
  size: 1000,
});

describe("import targets", () => {
  const profiles = [prof("c1", "codex", "me@x"), prof("cl", "claude", "me@y"), prof("g", "pi", null)];

  it("auto picks the account of the session's own provider, else the first signed-in one", () => {
    expect(importTarget(row("a", "claude", "t"), profiles, "auto")?.id).toBe("cl");
    expect(importTarget(row("a", "codex", "t"), profiles, "auto")?.id).toBe("c1");
    expect(importTarget(row("a", "claude", "t"), [prof("c1", "codex", "me@x")], "auto")?.id).toBe("c1");
    expect(importTarget(row("a", "claude", "t"), [prof("g", "pi", null)], "auto")).toBeNull();
  });

  it("a chosen account must be signed in", () => {
    expect(importTarget(row("a", "claude", "t"), profiles, "c1")?.id).toBe("c1");
    expect(importTarget(row("a", "claude", "t"), profiles, "g")).toBeNull();
  });

  it("the same provider resumes natively, another one carries on from a note", () => {
    expect(importMode(row("a", "claude", "t"), profiles[1])).toBe("native");
    expect(importMode(row("a", "claude", "t"), profiles[0])).toBe("note");
    expect(importMode(row("a", "claude", "t"), null)).toBe("note");
    // the option off: always a note
    expect(importMode(row("a", "claude", "t"), profiles[1], false)).toBe("note");
  });
});

describe("terminal session filter and sizes", () => {
  const list = [row("1", "claude", "Rate limiting"), row("2", "codex", "Fix the IŞIK bug", "/work/web"), row("3", "claude", "Docs", "/notes")];

  it("filters by provider and by title or folder, folding case", () => {
    expect(filterSessions(list, "", "all")).toHaveLength(3);
    expect(filterSessions(list, "", "codex").map((s) => s.id)).toEqual(["2"]);
    expect(filterSessions(list, "RATE", "all").map((s) => s.id)).toEqual(["1"]);
    expect(filterSessions(list, "işık", "all").map((s) => s.id)).toEqual(["2"]);
    expect(filterSessions(list, "notes", "all").map((s) => s.id)).toEqual(["3"]);
    expect(filterSessions(list, "zzz", "all")).toEqual([]);
  });

  it("writes sizes in KB, MB and GB", () => {
    expect(fmtSize(300)).toBe("1 KB");
    expect(fmtSize(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(fmtSize(80 * 1024 * 1024)).toBe("80 MB");
    expect(fmtSize(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
  });
});
