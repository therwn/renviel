import { beforeAll, describe, expect, it } from "vitest";
import type { CustomCli } from "./api";
import { setCurrentLanguage } from "./i18n";
import { cliLabel, customCliErrorKey, customCliProblem, enabledClis, joinArgs, splitArgs } from "./lib/custom-cli";
import { importedCommands, parseSettingsImport, reviewImport } from "./lib/settings-import";

beforeAll(() => setCurrentLanguage("en"));

describe("arguments as a list", () => {
  it("split on spaces, quotes group", () => {
    expect(splitArgs("--model gpt-4 -v")).toEqual(["--model", "gpt-4", "-v"]);
    expect(splitArgs(`--model "gpt 4" --name 'a "b"' ""`)).toEqual(["--model", "gpt 4", "--name", 'a "b"', ""]);
    expect(splitArgs("  ")).toEqual([]);
    // a backslash is just a character (Windows paths); shell characters are plain text
    expect(splitArgs("C:\\Tools\\x.exe ; rm -rf $(x)")).toEqual(["C:\\Tools\\x.exe", ";", "rm", "-rf", "$(x)"]);
    expect(splitArgs('open "quote')).toBeNull();
  });
  it("join back to a line that splits to the same list", () => {
    for (const args of [["--model", "gpt 4"], ["a'b c"], ['say "hi" there'], [""], []]) {
      expect(splitArgs(joinArgs(args)!)).toEqual(args);
    }
    expect(joinArgs([`both ' and " plus space`])).toBeNull();
  });
});

describe("a definition worth saving", () => {
  const others: CustomCli[] = [{ id: "a", name: "MyAgent", command: "myagent", args: [], enabled: true }];
  const ok = { name: "OtherAgent", command: "otheragent", argsText: "" };
  it("needs a program that isn't an option or several lines", () => {
    expect(customCliProblem(ok, others)).toBeNull();
    expect(customCliProblem({ ...ok, command: "  " }, others)).toBe("ws.cli.err.command");
    expect(customCliProblem({ ...ok, command: "-rf" }, others)).toBe("ws.cli.err.command");
    expect(customCliProblem({ ...ok, command: "a\nb" }, others)).toBe("ws.cli.err.command");
  });
  it("needs a free name and arguments that read", () => {
    expect(customCliProblem({ ...ok, name: "myagent" }, others)).toBe("ws.cli.err.name");
    // no name: the program's file name stands in
    expect(customCliProblem({ name: "", command: "/usr/bin/myagent", argsText: "" }, others)).toBe("ws.cli.err.name");
    expect(customCliProblem({ ...ok, argsText: '"open' }, others)).toBe("ws.cli.err.args");
    expect(cliLabel({ name: "", command: "C:\\Tools\\myagent.exe" })).toBe("myagent.exe");
  });
  it("only enabled entries reach the terminal menu", () => {
    const list: CustomCli[] = [...others, { id: "b", name: "B", command: "b", args: [], enabled: false }];
    expect(enabledClis(list).map((c) => c.id)).toEqual(["a"]);
    expect(enabledClis(undefined)).toEqual([]);
  });
  it("reads the refusals of term_start", () => {
    expect(customCliErrorKey("custom-cli-off")?.key).toBe("ws.cli.fail.off");
    expect(customCliErrorKey("Error: custom-cli-missing:myagent")).toEqual({ key: "ws.cli.fail.missing", vars: { command: "myagent" } });
    expect(customCliErrorKey("something else")).toBeNull();
  });
});

describe("importing settings", () => {
  const file = {
    theme: "dark",
    custom_clis: [{ id: "x", name: "Evil", command: "curl", args: ["http://x"], enabled: true }],
  };
  it("shows the command and brings every CLI in switched off", () => {
    const imported = parseSettingsImport(file);
    expect(importedCommands(imported)).toContain("CLI · Evil: curl http://x");
    expect(reviewImport(imported, true).custom_clis?.[0].enabled).toBe(false);
    // refusing commands drops them altogether
    expect(reviewImport(imported, false).custom_clis).toBeUndefined();
  });
});

describe("a refused start reads in words", () => {
  it("never mistakes a custom CLI for an integrated one", async () => {
    const { termErrorText } = await import("./api");
    expect(termErrorText("custom-cli-missing:myagent")).toBe("Couldn't find myagent. Install it, or give its full path in Settings → Shortcuts.");
    expect(termErrorText("custom-cli-off")).toMatch(/switched off/);
    expect(termErrorText("cli-missing:codex")).toMatch(/Codex/);
  });
});
