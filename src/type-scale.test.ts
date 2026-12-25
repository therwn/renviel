import { describe, expect, it } from "vitest";

// The type scale (owner's call): five named sizes
// in styles.css (--text-caption 11, --text-label 12, --text-body 13,
// --text-title 15, --text-display 20), nothing under 11px. A component names
// one of them; an arbitrary text-[Npx] or Tailwind's own text-xs / -sm / -base
// / -lg / -xl is refused. Moved screen by screen (the rail and list, Settings,
// the chat, the rest); a file may sit here only while it is being moved.
const NOT_YET: readonly string[] = [];

const sources = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./dev/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const offScale = (s: string) => /text-\[[0-9.]+px\]/.test(s) || /(?<![-\w])text-(xs|sm|base|lg|xl|2xl)(?![-\w])/.test(s);

describe("the type scale", () => {
  it("has its five sizes and nothing under 11px", async () => {
    const css = (await import("./styles.css?raw")).default;
    for (const [name, px] of [["caption", 11], ["label", 12], ["body", 13], ["title", 15], ["display", 20]] as const) expect(css).toContain(`--text-${name}: ${px}px;`);
    for (const [path, src] of Object.entries(sources)) if (!NOT_YET.includes(path.replace(/^\.\//, ""))) expect(src, path).not.toMatch(/text-\[(9|9\.5|10|10\.5)px\]/);
  });

  it("is the only size a moved file uses, and the not-yet list only shrinks", () => {
    const off = Object.entries(sources)
      .filter(([, src]) => offScale(src))
      .map(([p]) => p.replace(/^\.\//, ""));
    for (const p of off) expect(NOT_YET, `${p} uses a size off the scale`).toContain(p);
    for (const p of NOT_YET) expect(off, `${p} is on the scale now: take it off the list`).toContain(p);
  });
});

describe("cn and the scale", () => {
  it("keeps a size beside a colour", async () => {
    const { cn } = await import("./lib/utils");
    expect(cn("text-label", "text-warn")).toBe("text-label text-warn");
    expect(cn("text-caption text-muted-foreground", "text-body")).toBe("text-muted-foreground text-body");
  });
});
