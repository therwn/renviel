// A turn's pictures and pages under its answer, and links to the agent's own
// files made clickable (lib/turn-outputs.ts, lib/markdown.ts).
import { describe, expect, it } from "vitest";
import { turnOutputs } from "./lib/turn-outputs";
import { FILE_LINK, SAFE_LINK, fileLinkPath, localLinkPath, renderRaw } from "./lib/markdown";
import type { TurnMeta } from "./api";

describe("turn outputs", () => {
  const meta = (files: TurnMeta["files"], extra: Partial<TurnMeta> = {}) => ({ duration_ms: 1, workdir: "/p/x/", files, ...extra }) as TurnMeta;

  it("lists the new or changed pictures and pages by absolute path", () => {
    const got = turnOutputs(
      meta([
        { path: "haftalik-hava.svg", status: "A", added: 1, removed: 0 },
        { path: "index.html", status: "A", added: 1, removed: 0 },
        { path: "old.png", status: "D", added: 0, removed: 1 },
        { path: "src/a.ts", status: "M", added: 1, removed: 1 },
      ])
    );
    expect(got).toEqual({ pictures: ["/p/x/haftalik-hava.svg"], pages: ["/p/x/index.html"] });
  });

  it("shows nothing for an undone turn", () => {
    expect(turnOutputs(meta([{ path: "a.svg", status: "A", added: 1, removed: 0 }], { reverted: true }))).toEqual({ pictures: [], pages: [] });
  });
});

describe("links to the agent's files", () => {
  it("tells a local path from a web or mail link", () => {
    expect(localLinkPath("index.html")).toBe("index.html");
    expect(localLinkPath("./charts/a b.svg")).toBe("./charts/a b.svg");
    expect(localLinkPath("/Users/me/x/index.html")).toBe("/Users/me/x/index.html");
    expect(localLinkPath("file:///Users/me/x/index.html")).toBe("/Users/me/x/index.html");
    expect(localLinkPath("C:\\work\\index.html")).toBe("C:\\work\\index.html");
    for (const h of ["https://weather.example.com", "mailto:a@b.c", "javascript:alert(1)", "#top", "//evil.com/x"]) expect(localLinkPath(h)).toBeNull();
  });

  it("survives the sanitizer as an address the chat opens, and nothing else", () => {
    // renderRaw: marked's output before DOMPurify (no DOM in these tests); the
    // sanitizer keeps an href only when SAFE_LINK accepts it
    const html = renderRaw("[Grafik](index.html) · [Kaynak](https://weather.example.com) · [x](javascript:alert(1)) · ![g](chart.svg)").html;
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    expect(hrefs).toContain(`${FILE_LINK}?p=index.html`);
    expect(hrefs).toContain("https://weather.example.com");
    expect(hrefs).toContain(`${FILE_LINK}?p=chart.svg`);
    expect(hrefs.filter((h) => SAFE_LINK.test(h))).not.toContain("javascript:alert(1)");
    expect(SAFE_LINK.test(`${FILE_LINK}?p=index.html`)).toBe(true);
    expect(fileLinkPath(`${FILE_LINK}?p=${encodeURIComponent("/a/b c.html")}`)).toBe("/a/b c.html");
    expect(fileLinkPath("https://weather.example.com")).toBeNull();
  });
});
