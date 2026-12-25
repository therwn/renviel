import { describe, expect, it } from "vitest";
import { parseTable, tableChartCode } from "./lib/table-chart";
import toolSrc from "./components/ToolResult.tsx?raw";

// a tool's table output as a chart, drawn by Renviel (no model call)
describe("a table in a tool's output", () => {
  it("is read from CSV, TSV, a JSON array and aligned columns", () => {
    expect(parseTable("suite,ms\npkce,1900\noauth,1100\n")).toEqual({ columns: ["suite", "ms"], rows: [{ suite: "pkce", ms: 1900 }, { suite: "oauth", ms: 1100 }] });
    expect(parseTable("a\tb\nx\t1\ny\t2")?.rows).toHaveLength(2);
    expect(parseTable('[{"day":"mon","n":3},{"day":"tue","n":5}]')?.columns).toEqual(["day", "n"]);
    expect(parseTable("NAME    CPU   MEM\nweb     12.5  300\napi     3     120\n")?.rows[1]).toEqual({ NAME: "api", CPU: 3, MEM: 120 });
    expect(parseTable("| a | n |\n|---|---|\n| x | 1 |\n| y | 2 |")?.rows).toEqual([{ a: "x", n: 1 }, { a: "y", n: 2 }]);
  });

  it("is not seen in plain text or in a table with no numbers", () => {
    expect(parseTable("✓ 42 tests passed\nAll good")).toBeNull();
    expect(parseTable("a,b\nx,y\nz,w")).toBeNull();
    expect(parseTable("a,b\nx,1")).toBeNull();
  });

  it("becomes a chart call with the data escaped", () => {
    const code = tableChartCode({ columns: ["k", "v"], rows: [{ k: "</script>", v: 1 }, { k: "b", v: 2 }] });
    expect(code).toContain('rv.bar("#c"');
    expect(code).not.toContain("</script>\"");
    expect(code).toContain("\\u003c/script>");
    expect(toolSrc).toContain("parseTable(view.output)");
  });
});

describe("the chart of a table", () => {
  it("leaves out a series far smaller than the biggest", () => {
    const code = tableChartCode({ columns: ["name", "ops", "ms"], rows: [{ name: "a", ops: 48000, ms: 0.02 }, { name: "b", ops: 120000, ms: 0.01 }] });
    expect(code).toContain('"y":"ops"');
    expect(code).not.toContain('"y":["ops","ms"]');
  });
});
