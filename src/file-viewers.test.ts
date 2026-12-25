import { describe, expect, it } from "vitest";
import { mimeOf, notebookCells, parseDelimited, textKind, viewerKind } from "./lib/file-viewers";
import conf from "../src-tauri/tauri.conf.json";
import viewerSrc from "./components/FileViewer.tsx?raw";
import frameSrc from "./lib/mermaid-frame.ts?raw";
import safeSrc from "./lib/mermaid-safe.ts?raw";
import entrySrc from "./lib/mermaid-entry.ts?raw";
import pluginSrc from "../scripts/mermaid-frame.ts?raw";
import viteSrc from "../vite.config.ts?raw";
import { MERMAID_FRAME_CSP, MERMAID_PURIFY, MERMAID_SECURE, mermaidConfig, scrubAttribute, scrubCss, scrubStyleElement } from "./lib/mermaid-safe";
import navGuardSrc from "../src-tauri/src/nav_guard.rs?raw";

describe("file viewers", () => {
  it("pick a viewer by the file's extension", () => {
    expect(["a.pdf", "b.PNG", "c.svg", "d.mp3", "e.mov", "f.csv", "g.tsv", "h.mmd", "i.ipynb", "j.ts"].map(viewerKind)).toEqual([
      "pdf", "image", "image", "audio", "video", "table", "table", "mermaid", "notebook", null,
    ]);
    expect(mimeOf("x.pdf")).toBe("application/pdf");
    expect(textKind("table") && textKind("notebook") && !textKind("pdf")).toBe(true);
  });

  it("read CSV with quotes, doubled quotes and line breaks inside", () => {
    const { rows } = parseDelimited('name,note\n"Ada, L.","said ""hi""\nthen left"\r\nBob,ok\n', ",");
    expect(rows).toEqual([["name", "note"], ["Ada, L.", 'said "hi"\nthen left'], ["Bob", "ok"]]);
    expect(parseDelimited("a\tb\n1\t2", "\t").rows).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseDelimited("1\n2\n3\n", ",", 2)).toEqual({ rows: [["1"], ["2"]], more: 1 });
  });

  it("show a notebook's text and pictures, never its HTML or scripts", () => {
    const nb = JSON.stringify({
      metadata: { language_info: { name: "python" } },
      cells: [
        { cell_type: "markdown", source: ["# Title\n", "text"] },
        { cell_type: "code", source: "print(1)", outputs: [
          { output_type: "stream", text: ["1\n"] },
          { output_type: "display_data", data: { "text/html": "<script>alert(1)</script>", "text/plain": "<IPython.HTML>" } },
          { output_type: "execute_result", data: { "image/png": "iVBORw0KGgo=\n", "text/plain": "<Figure>" } },
          { output_type: "display_data", data: { "application/javascript": "alert(1)" } },
        ] },
      ],
    });
    const r = notebookCells(nb)!;
    expect(r.language).toBe("python");
    expect(r.cells[0]).toMatchObject({ kind: "markdown", source: "# Title\ntext" });
    expect(r.cells[1].outputs).toEqual([
      { kind: "text", text: "1\n" },
      { kind: "text", text: "<IPython.HTML>" },
      { kind: "image", mime: "image/png", data: "iVBORw0KGgo=" },
    ]);
    expect(JSON.stringify(r)).not.toContain("<script>");
    expect(notebookCells("not json")).toBeNull();
  });

  it("load through blob: URLs the CSP allows, and draw Mermaid strictly", () => {
    for (const csp of [conf.app.security.csp, conf.app.security.devCsp]) {
      expect(csp).toContain("img-src 'self' data: blob:");
      expect(csp).toContain("media-src 'self' blob:");
      expect(csp).toContain("frame-src blob:");
      expect(csp).toContain("script-src 'self'");
    }
    // strict mode, set in lib/mermaid-safe.ts (checked below), drawn in the
    // frame of lib/mermaid-frame.ts, sanitized when it comes back
    expect(viewerSrc).toContain("drawMermaid(text, dark)");
    expect(frameSrc).toContain("mermaidConfig(dark)");
    expect(viewerSrc).toContain("cleanMermaidSvg(svg)");
    expect(safeSrc).toContain("purifier.sanitize(svg, MERMAID_PURIFY)");
  });
});

// a notebook's language goes into a className, so a
// file from a cloned repository could put `fixed inset-0 z-50 …` there and
// cover the whole window. Only a plain language name is taken.
describe("a notebook's language", () => {
  const nb = (name: unknown) => JSON.stringify({ metadata: { language_info: { name } }, cells: [] });
  it("is a plain name, else python", () => {
    expect(notebookCells(nb("python"))?.language).toBe("python");
    expect(notebookCells(nb("c++"))?.language).toBe("c++");
    expect(notebookCells(nb("c#"))?.language).toBe("c#");
    expect(notebookCells(nb("x fixed inset-0 z-50 bg-background p-8"))?.language).toBe("python");
    expect(notebookCells(nb("a".repeat(33)))?.language).toBe("python");
    expect(notebookCells(nb(42))?.language).toBe("python");
    expect(notebookCells(nb({ toString: "x" }))?.language).toBe("python");
    const ks = JSON.stringify({ metadata: { kernelspec: { language: "r\" onmouseover" } }, cells: [] });
    expect(notebookCells(ks)?.language).toBe("python");
  });
});

// opening a .mmd made the app fetch remote URLs
// (checked in Chromium); what Mermaid gets and what is drawn
describe("a Mermaid file", () => {
  it("can't change what loads anything through a directive, and labels are SVG text", () => {
    for (const k of ["themeCSS", "themeVariables", "htmlLabels", "flowchart", "securityLevel", "fontFamily"]) expect(MERMAID_SECURE).toContain(k);
    const c = mermaidConfig(true);
    expect(c.securityLevel).toBe("strict");
    expect(c.htmlLabels).toBe(false);
    expect(c.flowchart.htmlLabels).toBe(false);
    expect(MERMAID_PURIFY.FORBID_TAGS).toEqual(expect.arrayContaining(["a", "image", "foreignObject"]));
    expect(frameSrc).toContain("initialize(win.JSON.parse(JSON.stringify(mermaidConfig(dark))))");
    expect(safeSrc).toContain('purifier.addHook("uponSanitizeAttribute"');
    expect(safeSrc).toContain('purifier.addHook("uponSanitizeElement"');
  });
  it("keeps no remote url() in what is drawn", () => {
    const style = `#m .node rect{fill:url(http://x.example/a.png)} .l{background:url( 'https://x.example/b' )} @import url(https://x.example/c.css); @font-face{font-family:f;src:url(https://x.example/f.woff)}`;
    const node = { nodeName: "style", textContent: style as string | null };
    scrubStyleElement(node);
    expect(node.textContent).not.toMatch(/x\.example/);
    const attr = (v: string) => {
      const d = { attrValue: v };
      scrubAttribute(d);
      return d.attrValue;
    };
    expect(attr('fill:url("http://x.example/d")')).not.toMatch(/x\.example/);
    expect(attr("url(#arrow)")).toBe("url(#arrow)");
    expect(attr("url('#grad')")).toBe("url('#grad')");
    // another element's text is left alone
    const text = { nodeName: "text", textContent: "url(http://x.example/e)" as string | null };
    scrubStyleElement(text);
    expect(text.textContent).toBe("url(http://x.example/e)");
  });

  // the scrub ran as regexes over the serialized SVG; a
  // `url(` in one element's text reached a `)` in a later attribute (a gantt
  // task id), and the attribute's text became markup (an HTML <div> in the
  // app's document on an engine that writes `<` in attributes as it is).
  // Now it runs on one value at a time, inside the sanitizer.
  it("scrubs one value at a time, never the serialized markup", () => {
    expect(viewerSrc).not.toMatch(/scrub\w*\(/);
    expect(safeSrc).not.toContain("scrubSvgUrls");
    // the value a gantt splice needs is left as it is: it stays a value
    const d = { attrValue: "x)<div class='fixed inset-0'>t</div>" };
    scrubAttribute(d);
    expect(d.attrValue).toBe("x)<div class='fixed inset-0'>t</div>");
  });

  it("sees through what would hide a remote url() from a regex", () => {
    // a CSS escape spells url(; image-set's strings are addresses
    for (const css of [
      "fill:\\75 rl(http://x.example/a)",
      "fill:u\\72 l(http://x.example/a)",
      "fill:\\\\75 rl(http://x.example/a)",
      'background:image-set("http://x.example/b" 1x)',
      'background:-webkit-image-set("http://x.example/b" 1x)',
    ]) {
      expect(scrubCss(css), css).not.toMatch(/url\(|image-set\(/i);
    }
    // a removal must not join the pieces of a new url(
    expect(scrubCss(".a{fill:u@import x;rl(http://x.example/c)}")).not.toMatch(/url\(/);
    expect(scrubCss(".a{fill:u@font-face{x}rl(http://x.example/c)}")).not.toMatch(/url\(/);
    // ordinary CSS with an escape is left as it is
    expect(scrubCss('.a{content:"\\2014"}')).toBe('.a{content:"\\2014"}');
  });
});

// drawn in the app's document, Mermaid fetched remote files
// while it drew (an image shape, KaTeX measuring, a participant's icon, an
// architecture icon text: checked in Chromium and WKWebView), before any
// sanitizing. It draws in a frame whose own CSP loads nothing remote.
describe("the Mermaid drawing frame", () => {
  it("loads its own script and nothing remote", () => {
    const csp = Object.fromEntries(
      MERMAID_FRAME_CSP.split(";")
        .map((d) => d.trim().split(/\s+/))
        .map(([k, ...v]) => [k, v]),
    );
    expect(csp["default-src"]).toEqual(["'none'"]);
    expect(csp["script-src"]).toEqual(["'self'"]);
    expect(csp["img-src"]).toEqual(["data:"]);
    expect(csp["font-src"]).toEqual(["data:"]);
    expect(csp["style-src"]).toEqual(["'unsafe-inline'"]);
    expect(MERMAID_FRAME_CSP).not.toMatch(/https?:|\*/);
  });

  it("gets its own CSP before Mermaid, and stays on about:blank", () => {
    const csp = frameSrc.indexOf("head.append(csp)");
    expect(csp).toBeGreaterThan(0);
    expect(frameSrc).toContain("csp.content = MERMAID_FRAME_CSP");
    expect(csp).toBeLessThan(frameSrc.indexOf("head.append(script)"));
    // a frame that navigates (src, srcdoc → about:srcdoc) is cancelled by
    // the navigation guard on macOS, which lets about:blank alone through
    expect(frameSrc).not.toMatch(/\bf\.(?:src|srcdoc)\s*=/);
    expect(navGuardSrc).toContain('"about" => url.as_str() == "about:blank"');
  });

  it("runs Mermaid only there", () => {
    const importsMermaid = /import\(\s*["']mermaid["']\s*\)|from\s+["']mermaid["']/;
    expect(viewerSrc).not.toMatch(importsMermaid);
    expect(frameSrc).not.toMatch(importsMermaid);
    expect(entrySrc).toMatch(importsMermaid);
    expect(frameSrc).toContain('import entryUrl from "virtual:mermaid-entry-url"');
    expect(frameSrc).toContain("script.src = new URL(entryUrl, location.href).href");
    // a chunk of the app's own graph in a build (third-party notices see it)
    expect(pluginSrc).toContain('this.emitFile({ type: "chunk"');
    expect(viteSrc).toMatch(/plugins: \[[^\]]*mermaidFrame\(import\.meta\.dirname\)/);
  });

  it("can't be talked out of cleaning up after an error", () => {
    expect(mermaidConfig(false).suppressErrorRendering).toBe(true);
    expect(MERMAID_SECURE).toContain("suppressErrorRendering");
  });
});
