import { Lexer, Parser } from "marked";
import { describe, expect, it, vi } from "vitest";
import {
  BLOCK_DEPTH,
  CODE_BLOCKS,
  DEFAULT_SCALE,
  EMPHASIS_DEPTH,
  HTML_MAX,
  INLINE_DEPTH,
  inlineDepth,
  lastDelCloser,
  LIST_ITEMS,
  RAW_HTML_COSTLY,
  RAW_HTML_DEPTH,
  RAW_HTML_ITEMS,
  RAW_HTML_RULES,
  RAW_HTML_TABLE,
  RAW_HTML_WRAPPED,
  RawNesting,
  RULES,
  type ElUp,
  LINK_SPACE_RUN,
  MD_LIMITS,
  containerDepthOf,
  containerPrefix,
  linkWork,
  markdownRisk,
  markedLexer,
  maskText,
  nestingOf,
  plainHtml,
  PURIFY_CFG,
  PURIFY_KEPT,
  RENDER_BASE_MS,
  RENDER_MS_PER_KB,
  renderBudget,
  renderMarkdown,
  renderRaw,
  TABLE_CELLS,
  urlStartsHere,
  withBudget,
} from "./lib/markdown";
import { plainPreview } from "./lib/plain-preview";
import purifySrc from "dompurify/dist/purify.js?raw";
import stylesSrc from "./styles.css?raw";

// renderMarkdown itself needs a DOM (DOMPurify); these cover the guard that
// decides whether marked runs at all, and the escaped fallback.
/** line k: `step` × k indents, then `markers`: each line nests in the one above */
const tabStair = (lines: number, step: number, markers: string, indent = "\t") =>
  Array.from({ length: lines }, (_, k) => indent.repeat(step * k) + markers + "x").join("\n");

/** the cost model's verdict alone: no time budget for the guard's block pass
 *  (a busy machine must not turn a verdict into "blocks"; see "backstops") */
const risk = (text: string) => withBudget(() => markdownRisk(text), Infinity);

/** agent replies with a variable `name` in a code block, then raw HTML */
const ORDINARY_DIR_TAIL =
  "Run it once <!-- todo: a flag for the folder --> and check:\n\n<details>\n<summary>Generated files</summary>\n\n<table>\n<tr><td><code>build/app.js</code></td><td>12 KB</td></tr>\n</table>\n\n</details>\n";
const ORDINARY_DIR_REPLIES: ((name: string) => string)[] = [
  (name) => `Here is the build script:\n\n\`\`\`python\n${name} = "build"\nos.makedirs(${name}, exist_ok=True)\n\`\`\`\n\n${ORDINARY_DIR_TAIL}`,
  (name) => `Here is the build script:\n\n\`\`\`python\n${name} = Path("build")\n${name}.mkdir(exist_ok=True)\n\`\`\`\n\n${ORDINARY_DIR_TAIL}`,
  (name) => `Try this:\n\n\`\`\`bash\n${name}="$(mktemp -d)"\ncd "$${name}" && make\n\`\`\`\n\nPress <kbd>Ctrl</kbd>+<kbd>C</kbd> to stop.\n\n<details>\n<summary>Output</summary>\n\nok\n\n</details>\n`,
  (name) => `The helper:\n\n\`\`\`sh\nbuild() {\n  local ${name}=$1\n  mkdir -p "$${name}"\n}\n\`\`\`\n\n<details>\n<summary>Why</summary>\n\nIt <b>keeps</b> the folder.\n\n</details>\n`,
  (name) => `In the script:\n\n\`\`\`js\nconst ${name} = path.join(root, "out");\nfs.mkdirSync(${name}, { recursive: true });\n\`\`\`\n\n- It runs <b>once</b>.\n- Then <kbd>npm start</kbd>.\n\n<details>\n<summary>More</summary>\n\nok\n\n</details>\n`,
  (name) => `1. Make the folder:\n\n   \`\`\`py\n   ${name} = "build"\n   \`\`\`\n\n2. Then <b>build</b> <!-- with --release -->.\n\n<details>\n<summary>Files</summary>\n\nok\n\n</details>\n`,
  (name) => `Indented:\n\n    ${name}=$(pwd)/out\n    make -C "$${name}"\n\n<details>\n<summary>Notes</summary>\n\nIt <i>works</i>.\n\n</details>\n`,
];

describe("markdown guard", () => {
  // each of these froze or crashed marked 15 (measured in Node)
  const hostile: [string, string][] = [
    ["depth", ">".repeat(2500) + " x"],
    ["links", "[a](".repeat(1000)],
    ["links", "[a](\n".repeat(200)],
    ["emphasis", "_a".repeat(30000)],
    ["emphasis", "*a".repeat(8000)],
    ["backticks", "`a".repeat(16000)],
    ["size", "a".repeat(MD_LIMITS.chars + 1)],
    // just under the per-paragraph limits, but across the whole message
    ["emphasis", ("_a".repeat(1450) + "\n\n").repeat(30)],
    // each run closed by one `)`: fine on marked 15, 9 s on marked 18
    ["links", "[a](".repeat(20000) + ")"],
    // an autolink gives back its trailing punctuation one pass at a time:
    // 8.9 s in Node, 34 s in JavaScriptCore
    ["runs", "www.a" + "!".repeat(99990)],
    ["runs", "www.a" + ")".repeat(99990)],
    ["runs", "https://a" + "?".repeat(99990)],
    // the text rule's email lookahead, once per `!` (5.7 s) or per letter
    // when an `@` ends the word (79 s in JavaScriptCore)
    ["runs", "!".repeat(99990)],
    ["runs", "a".repeat(99990) + "@"],
    ["runs", "a!".repeat(49995)],
    // the text rule also stops before every `www.`, link or not (2.4 s in
    // Node, 3.4 s in JavaScriptCore)
    ["runs", "www..".repeat(20000)],
    ["runs", "www./".repeat(20000)],
    // each `](` scans to the next space and backs up to a `)` (1.5 s in
    // JavaScriptCore)
    ["runs", "[a](b)".repeat(3900) + "x".repeat(70000)],
    // a line of tabs doesn't end a paragraph in marked: 3,960 unclosed `[a](`
    // in one took 1.3 s in Node, 19 s in JavaScriptCore
    ["links", ("[a](".repeat(40) + "\n\t\n").repeat(99)],
    // openers that never close read on to the end of the paragraph: 24 s
    // (strikethrough), 0.5 s (emphasis), 0.7 s (comments) in JavaScriptCore;
    // a strikethrough only while some run after it looks like it could close
    // it (an escaped `~` here: see "the strikethrough rule's closer check")
    ["scan", "~a ".repeat(2900) + "b ".repeat(43650) + "\\\\\\~"],
    ["scan", "*a ".repeat(2900)],
    ["scan", "a<!--".repeat(19800)],
    // the link rule after a `](` tries every split of a whitespace run (also
    // across lines, also no-break and ideographic spaces): 2,000 of them took
    // 2.5–5.6 s, 99,000 spaces 13 s in Node, 1,500 U+3000 in a Chinese line
    // 1.1 s in JavaScriptCore; a line of tabs doesn't end the paragraph
    ["links", "![a](" + " ".repeat(2000)],
    ["links", "[a](" + " ".repeat(2000)],
    ["links", "[a](" + " ".repeat(99000)],
    ["links", "[a](" + "\u3000".repeat(2000)],
    ["links", "[a](" + "\u00a0".repeat(2000)],
    ["links", "[a](" + "\u2003".repeat(2000)],
    ["links", "[a](" + "\ufeff".repeat(2000)],
    ["links", "见[链接](" + "\u3000".repeat(1500)],
    ["links", "x [a](\n" + ("\t".repeat(9) + "\n").repeat(990)],
    // the href takes no-break and ideographic spaces and gives them back one
    // at a time, the `\s*` after it reading the rest of the run from each:
    // 5.2–9.1 s in Node and in JavaScriptCore, 1.8–3.8 s for `![`
    ["runs", "[a](b" + "\u00a0".repeat(99000)],
    ["runs", "[a](b" + "\u3000".repeat(99000)],
    ["runs", "![a](b" + "\u00a0".repeat(40000)],
    ["runs", '[a](b"c' + "\u00a0".repeat(40000)],
    ["runs", "见[链接](b" + "\u3000".repeat(30000)],
    // each `(` in the href opens a title that reads to the paragraph's end
    // (9.5 s, 4.4 s in Node); ~20 ns a character in JavaScriptCore, and an
    // image is tried twice (0.73 s for 6 KB)
    ["runs", "[a](" + "(".repeat(99000)],
    ["runs", "[a](" + "(".repeat(30000) + " " + "b ".repeat(30000)],
    ["runs", "![a](" + "(".repeat(6200)],
    ["runs", "[a](" + "(".repeat(6300)],
    ["runs", "[a](" + '("'.repeat(3100)],
    // an autolink cut at an unbalanced `(` leaves every later start in its
    // word to read on to the same whitespace (3 s, 1.8 s in JavaScriptCore)
    ["runs", "www.a(".repeat(16500)],
    ["runs", "https://a(".repeat(9900)],
    // a list in a list in a list…: each level lexes the rest of the line again
    // (1 s at 3,000 deep in JavaScriptCore, 90 s at 40,000); with a fence in
    // the message the guard's own block pass took as long
    ["depth", "- ".repeat(3000) + "x"],
    ["depth", "- ".repeat(3000) + "x\n\n```\ncode\n```\n"],
    ["depth", ("- ".repeat(500) + "x\n\n").repeat(60)],
    ["depth", ("> - ".repeat(21) + "x\n").repeat(100)],
    ["depth", "1. ".repeat(41) + "x"],
    // lazy lines under a deep line are lexed once per level: 9 deep and
    // 49,000 of them (99 KB) 0.2 s, 40 deep 0.48–0.64 s in JavaScriptCore
    ["depth", "- ".repeat(9) + "x\n" + "y\n".repeat(49_000)],
    ["depth", ">".repeat(40) + " x\n" + "y\n".repeat(49_000)],
    // 40 markers a line, 1,200 lines: each level reads the markers again
    // (0.23 s in JavaScriptCore, and the guard's block pass as long)
    ["depth", ("- ".repeat(40) + "x\n").repeat(1200)],
    // nesting built across lines by indentation, tabs making it cheap: a
    // RangeError in Node, 1.2 s in JavaScriptCore; with a fence the guard's
    // own block pass took 1 s before marked's
    ["depth", tabStair(216, 4, "- ".repeat(8))],
    ["depth", tabStair(200, 4, "- ".repeat(8)) + "\n\n```\nc\n```\n"],
    ["depth", tabStair(300, 1, "- ".repeat(4))],
    ["depth", tabStair(170, 6, "1. ")],
    ["depth", tabStair(110, 16, "- ".repeat(8), " ")],
  ];

  it("sends text marked can't handle to plain rendering", () => {
    for (const [why, text] of hostile) expect(risk(text), why).toBe(why);
  });

  it("lets ordinary answers through, code fences included", () => {
    const answer = [
      "# Plan",
      "> a quote",
      "> > nested",
      "- **bold** and _italic_ and `code`, a [link](https://example.com)",
      "",
      "```rust",
      // fenced code is not inline-parsed: any amount of these is fine
      "let __x__ = `".repeat(5000),
      "```",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
    ].join("\n");
    expect(risk(answer)).toBeNull();
    // many closed links are the normal case
    expect(risk("[x](https://a.b) ".repeat(500))).toBeNull();
    // limits count per paragraph: a blank line starts over
    expect(risk(("_a".repeat(1000) + "\n\n").repeat(3))).toBeNull();
    // an unclosed fence hides the rest from the inline scan, like marked
    expect(risk("```\n" + "[a](".repeat(1000))).toBeNull();
    // `~` in home paths and estimates: one strikethrough opener per `~`, each
    // reading on to the paragraph's end, but at ~8 ns a character under
    // ~24,000 characters in JavaScriptCore (these render in 40–60 ms)
    expect(risk("Took ~5ms on ~/proj, see `a`.\n".repeat(400))).toBeNull();
    expect(risk("~/p ".repeat(2000))).toBeNull();
    expect(risk("~/proj/src/fileA.rs: updated\n".repeat(600))).toBeNull();
  });

  it("lets ordinary nesting, rules and links with parentheses through", () => {
    const ok = [
      // a git conflict is 7 `>`, a quote in a quote in a list a few levels
      "```\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> main\n```\n",
      "> > > > > > > deep\n> > - item\n>   - sub\n",
      "- a\n  - b\n    - c\n      - d\n        - e\n          - f\n            - g\n              - h\n                - i\n",
      "1. one\n2. two\n   - a\n     - b\n",
      // a pytest `--pdb` banner and log separators in a code block
      "Run:\n\n```\n" + ">".repeat(34) + " traceback " + ">".repeat(34) + "\nE  assert 1 == 2\n```\n",
      "```\n" + (">>>>>>>>>> START\nstep one\nstep two\n<<<<<<<<<< END\n").repeat(200) + "```\n",
      // deeply indented code, no blank line in it: JSON, tab-indented Python
      "```json\n" + Array.from({ length: 2000 }, (_, k) => "  ".repeat(k % 30) + '"key": "value",').join("\n") + "\n```\n",
      "```py\n" + Array.from({ length: 4000 }, (_, k) => "\t".repeat(k % 12) + "x = call(y)").join("\n") + "\n```\n",
      // a long spaced rule is a rule, not lists
      "- - - - - - - - - - - - - - - -\n* * * * * * * * * * * *\n",
      // links with parentheses and titles, a link split before its href
      "[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and [x](https://a.b \"title\") and\n".repeat(300) + "[y](\n  https://a.b)\n",
      // several links in one word of a URL list, an archived link
      "see https://web.archive.org/web/2026/https://www.example.com/a_(b) and www.example.com/x(y)z.\n".repeat(300),
    ];
    for (const text of ok) expect(risk(text), text.slice(0, 40)).toBeNull();
  });

  it("lets long words, links and ordinary nesting through", () => {
    const ok = [
      // a signed URL, a long link ending in `).`, a JWT and base64 in code spans
      "See https://bucket.s3.amazonaws.com/a/b.zip?X-Amz-Signature=" + "f0".repeat(1000) + "&X-Amz-Date=20261202 now.",
      "([docs](https://example.com/" + "a/".repeat(1500) + "))." + " More text.".repeat(100),
      "Token: `" + "eyJhbGciOi.".repeat(200) + "`",
      "Blob: `" + "QUJD+/9=".repeat(5000) + "`",
      // base64url: about one `_` in 64
      "Key: " + ("Zm9vYmFyYmF6cXV4".repeat(4) + "_-").repeat(300),
      // a Chinese paragraph is one long "word" with no ASCII space
      "见 www.example.com 。" + "中文内容，".repeat(15000) + "！",
      // emphasis a few levels deep around escapes, tags, code and links
      ("***bold italic*** and **bold _nested `code` \\* <kbd>x</kbd> [l](u)_ done** ").repeat(150),
      // many flat spans around heavy text never nest
      ("*a* \\! <b>x</b> `c` [l](u) ").repeat(1000),
      // `*args` and `snake_case` don't open anything that closes
      "call f(*args, **kwargs) on my_var_name and *x* ".repeat(300),
      "Wow! Really!! Yes!!! ".repeat(4000),
      "write to someone@example.com or ops@example.org. ".repeat(2000),
    ];
    for (const text of ok) expect(risk(text), text.slice(0, 40)).toBeNull();
  });

  // a long list counted as one paragraph used to look nested or crowded;
  // nesting is counted per paragraph and over a limit marked's own units
  // (each item) decide, with or without a fence in the message
  it("lets long lists of paths and code through", () => {
    let paths = "**Changed files**:\n\n";
    for (let n = 0; paths.length < 95_000; n++) paths += `- C:\\Users\\dev\\proj\\src-tauri\\src\\mod_${n}\\lib.rs: updated\n`;
    paths += "\nDone, the _build_ passes.\n";
    let sentence = "Changed: ";
    for (let n = 0; sentence.length < 95_000; n++) sentence += `C:\\Users\\dev\\proj\\mod_${n}\\lib.rs, `;
    const ok = [
      paths,
      paths + "\n```x\n```\n",
      // snake_case never opens: one 95 KB paragraph
      sentence + "and _done_ *ok*.",
      "- `~/proj/a_b.rs` changed\n".repeat(3000),
      "- ~/proj/a_b.rs changed\n".repeat(3000),
    ];
    for (const text of ok) expect(risk(text), text.slice(0, 40)).toBeNull();
  });

  // lines that LOOK like a fence to a hand-written scan but that marked 15
  // reads as something else: whatever follows is still inline-parsed
  it("does not take for a fence what marked does not take for one", () => {
    const run = "[a](".repeat(1000);
    const cases: [string, string][] = [
      // a backtick fence's info string can't hold a backtick
      ["a backtick in the info string", "```a`b\n" + run],
      // raw HTML: the fence-looking line is html, which ends at the blank line
      ["a fence line inside an html block", "<div>\n```\n\n" + run],
      // an html comment holds it until the comment ends
      ["a fence line inside a comment", "<!--\n```\n-->\n\n" + run],
      // a closing line with words after it doesn't close; this one is a code block
      // that ends, then the run is paragraph text
      ["a fence closed, then text", "```\ncode\n```\n\n" + run],
      // a definition's title can hold a fence-looking line
      ["a fence line inside a definition title", '[x]: https://a.b "title\n```\n"\n\n' + run],
      // a fence indented four spaces is code, not a fence
      ["a four-space indented fence", "    ```\n" + run],
    ];
    for (const [why, text] of cases) expect(risk(text), why).toBe("links");
  });

  it("still skips what really is code", () => {
    const run = "[a](".repeat(1000);
    // an unclosed fence runs to the end of the message in marked
    expect(risk("```\n" + run)).toBeNull();
    expect(risk("~~~\n" + run)).toBeNull();
    // a longer fence is not closed by a shorter one
    expect(risk("````\n```\n" + run + "\n```\n")).toBeNull();
    // a closing line with words after it is content, not a close
    expect(risk("```\n``` x\n" + run)).toBeNull();
    // raw html and an indented block are not inline-parsed either
    expect(risk("```\nx\n```\n\n<div>\n" + run + "\n\nplain")).toBeNull();
    expect(risk("```js\nlet a = 1\n```\n\n    " + run)).toBeNull();
    // fenced inside a list item and a quote
    expect(risk("- item\n\n  ```\n  " + run + "\n  ```\n")).toBeNull();
    expect(risk("> ```\n> " + run + "\n> ```\n")).toBeNull();
  });

  it("counts a table's cells and a list's text", () => {
    expect(risk("```\nx\n```\n\n| a | b |\n|---|---|\n| " + "[a](".repeat(1000) + " | y |\n")).toBe("links");
    expect(risk("```\nx\n```\n\n- " + "_a".repeat(4000) + "\n")).toBe("emphasis");
    expect(risk("```\nx\n```\n\n> " + "`a".repeat(3000) + "\n")).toBe("backticks");
  });

  it("what passes the guard parses quickly", () => {
    const near = [
      ">".repeat(MD_LIMITS.containerDepth) + " x",
      "- ".repeat(MD_LIMITS.containerDepth) + "x\n" + "y\n".repeat(1_000),
      // 8 and 4 deep, then lazy lines: each level lexes them again
      "- ".repeat(8) + "x\n" + "y\n".repeat(30_000),
      "- ".repeat(4) + "x\n" + "y\n".repeat(49_000) + "\n```\nx\n```\n",
      (("* ".repeat(8) + "x\n").repeat(1_800) + "\npara\n\n").repeat(3),
      (">".repeat(MD_LIMITS.containerDepth) + " x\n").repeat(2_300),
      // indentation nesting as deep as BLOCK_DEPTH lets it (300 deep: see "backstops")
      tabStair(BLOCK_DEPTH, 2, "- ", " "),
      "[a](".repeat(MD_LIMITS.openLinks),
      "_a".repeat(MD_LIMITS.emphasis / 2),
      "`a".repeat(MD_LIMITS.backticks / 2),
      // just under the word budget, each shape alone
      "www.a" + "!".repeat(Math.floor(Math.sqrt(MD_LIMITS.runWork / 2)) - 10),
      "a".repeat(Math.floor(Math.sqrt(MD_LIMITS.runWork)) - 10) + "@",
      // nested 6 deep around 100 KB of escapes, tags: marked masked them
      // copying the text per mask, at every level (1.3 s); a two-byte string
      // made that 1.1 s at the top level alone
      "*a ".repeat(6) + "\\!".repeat(49900) + " a*".repeat(6),
      "**a ".repeat(3) + "<a>".repeat(33000) + " a**".repeat(3),
      "见" + "\\!".repeat(49500),
      "见" + "<a>".repeat(33000),
      "见" + "\\#x".repeat(33000),
      // a no-break space run in an href, at the size the budget lets through
      "[a](b" + "\u00a0".repeat(3000),
      "![a](b" + "\u00a0".repeat(2000) + "\n\n```\nx\n```\n",
      "[a](" + "(".repeat(1000),
      // link definitions: marked listed them all at every inline pass
      Array.from({ length: 3000 }, (_, i) => `[${i.toString(36)}]:x\n`).join("") + "a\n\n".repeat(25_000),
      // just under the whitespace cap after `](`, as often as `](` may be
      ("[a](" + "\u00a0".repeat(LINK_SPACE_RUN) + "x ").repeat(39).concat(")\n").repeat(60),
      // and 10 deep around 7,000 escapes (rendered 6 deep)
      "*a ".repeat(10) + "x " + "\\!".repeat(7000) + " x" + " a*".repeat(10),
      // just under the scan budget: strikethrough openers before 95 KB of words
      "~a ".repeat(20) + "b ".repeat(47900),
      // blocks: JavaScriptCore read the rest of the message at each one
      // (38 s, 7 s) until the rules were made sticky (see "marked's block pass")
      "a\n\n".repeat(32000),
      Array.from({ length: 12_000 }, (_, i) => `[${i}]:x\n`).join("").slice(0, 99_000),
      "<b>\n\n".repeat(19000),
      ("- a\n".repeat(LIST_ITEMS) + "\npara\n\n").repeat(12),
      // a list item's lines, each of which the setext rule read to the end
      "- a\n" + "  b\n".repeat(24000),
    ];
    for (const text of near) {
      expect(risk(text)).toBeNull();
      const t0 = performance.now();
      // marked's own speed: no time budget here (see "backstops")
      try {
        renderRaw(text, Infinity);
      } catch (e) {
        // or a size cap (see "backstops") ends it, as quickly: 8-deep lists
        // on every line and escaped raw HTML both make more than HTML_MAX;
        // `<b>` blocks past the depth cap are paragraphs in the `<b>`s
        // (RAW_HTML_WRAPPED)
        expect(String(e)).toMatch(/html past|inline elements/);
      }
      expect(performance.now() - t0).toBeLessThan(1500);
    }
  });

  /** how deep `<em>` / `<strong>` nest in marked's html */
  const emDepth = (html: string) => {
    let d = 0;
    let max = 0;
    for (const m of html.matchAll(/<(\/?)(?:em|strong)>/g)) max = Math.max(max, (d += m[1] ? -1 : 1));
    return max;
  };

  it("nests emphasis no deeper than EMPHASIS_DEPTH", () => {
    // runs that can both open and close (between letters, next to a
    // zero-width space or punctuation) close what the openers opened:
    // marked nested these 27–53 deep at 40, 3–12 s at full size
    const shapes: [string, string][] = [
      ["*a ", " a*"], ["_a ", " a_"], ["***a ", " a***"], ["*_ ", "*"], ["**", "**\u200b"], ["**", "**éa"],
      ["****", ")**"], ["é)__", ")__"], ["_!é ", "_-"], ["__", "**___."], ["***", "a*"], ["**", ".*"],
    ];
    for (const [open, close] of shapes) {
      expect(emDepth(renderRaw(open.repeat(40) + "x y" + close.repeat(40)).html), open).toBe(EMPHASIS_DEPTH);
      const n = Math.floor(2900 / (open + close).replace(/[^*_]/g, "").length);
      const text = open.repeat(n) + "x " + "\\!".repeat(7000) + " x" + close.repeat(n);
      if (risk(text)) continue;
      const t0 = performance.now();
      expect(emDepth(renderRaw(text, Infinity).html)).toBe(EMPHASIS_DEPTH);
      expect(performance.now() - t0, open).toBeLessThan(1500);
    }
    // what real answers nest renders as before
    expect(renderRaw("***a*** and *x **y _z_ y** x*").html).toBe(
      "<p><em><strong>a</strong></em> and <em>x <strong>y <em>z</em> y</strong> x</em></p>\n",
    );
    const six = "*1 **2 *3 **4 *5 **6** 5* 4** 3* 2** 1*";
    expect(emDepth(renderRaw(six).html)).toBe(6);
    // one level more: the innermost pair stays text
    const seven = "*0 " + six + " 0*";
    expect(emDepth(renderRaw(seven).html)).toBe(EMPHASIS_DEPTH);
    expect(renderRaw(seven).html).toContain("**6**");
  });

  it("the fallback is escaped text", () => {
    expect(plainHtml('<img src=x onerror="a()"> & \'q\'')).toBe(
      '<div class="md-plain">&lt;img src=x onerror=&quot;a()&quot;&gt; &amp; &#39;q&#39;</div>',
    );
  });
});

// renderMarkdown's path without DOMPurify (which needs a DOM): the guard, then
// marked, under one budget; a RangeError from marked is the plain fallback
const render = (text: string): "md" | "plain" =>
  withBudget(() => {
    if (markdownRisk(text)) return "plain";
    try {
      renderRaw(text);
      return "md";
    } catch (e) {
      if (e instanceof RangeError) return "plain";
      throw e;
    }
  }, renderBudget(text.length));
const fit = (motif: string) => motif.repeat(Math.floor(99_000 / motif.length));
/** text as marked's html renderer escapes it */
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
const tagsIn = (s: string) => s.split("<").length - 1;

describe("backstops", () => {
  it("throws past BLOCK_DEPTH quotes and lists, however they nest", () => {
    const deep = /nested past/;
    // a lazy line after a nested quote re-lexes the rest one level deeper
    // (recursed 14,000 deep: 4.8 s and a stack overflow in Node, 60 s in
    // JavaScriptCore); 60 is small and was fast, but deeper than the cap
    expect(() => renderRaw(">> a\nb\n".repeat(60), Infinity)).toThrow(deep);
    expect(() => renderRaw("> - a\nb\n".repeat(60), Infinity)).toThrow(deep);
    expect(() => renderRaw(">".repeat(BLOCK_DEPTH + 1) + " x", Infinity)).toThrow(deep);
    expect(() => renderRaw(tabStair(BLOCK_DEPTH + 1, 2, "- ", " "), Infinity)).toThrow(deep);
    expect(() => renderRaw(tabStair(300, 2, "- ", " "), Infinity)).toThrow(deep);
    // BLOCK_DEPTH itself renders, and the count starts over after a throw
    expect(renderRaw(">".repeat(BLOCK_DEPTH) + " x").html.split("<blockquote>").length - 1).toBe(BLOCK_DEPTH);
    expect(renderRaw(tabStair(BLOCK_DEPTH, 2, "- ", " ")).html.split("<ul>").length - 1).toBe(BLOCK_DEPTH);
    expect(renderRaw(">> a\nb\n".repeat(20)).html).toContain("<blockquote>");
  });

  it("throws once a render runs past its time budget", () => {
    // no depth: each quote's rule read the rest of the message for a token of
    // 4 characters (10 s in Node, 72 s in JavaScriptCore)
    const t0 = performance.now();
    expect(() => renderRaw("> >\nx\n".repeat(16_000))).toThrow(/time budget/);
    expect(performance.now() - t0).toBeLessThan(renderBudget(96_000) + 750);
    // an outer budget holds for the calls inside it; the deadline is cleared after
    expect(() => withBudget(() => renderRaw("a *b* c", Infinity), -1)).toThrow(/time budget/);
    expect(renderRaw("a *b* c").html).toBe("<p>a <em>b</em> c</p>\n");
    // the guard's scans and its own block pass are under it too: past it,
    // the text is plain
    expect(["time", "blocks"]).toContain(withBudget(() => markdownRisk("a\n\n```\nx\n```\n"), -1));
  });

  it("gives a longer text a longer deadline, up to MD_LIMITS.chars", () => {
    // an ordinary answer's cost grows with its length (95 KB of a dense table
    // or a 4-deep list: 60-85 ms in WKWebView and Edge on the dev Mac, most
    // of it DOMPurify); a fixed 70 ms turned those plain
    expect(renderBudget(0, 1)).toBe(RENDER_BASE_MS);
    expect(renderBudget(95_000, 1)).toBeCloseTo(RENDER_BASE_MS + 95 * RENDER_MS_PER_KB);
    expect(renderBudget(95_000, 1)).toBeGreaterThan(2.5 * 85);
    expect(renderBudget(10 * MD_LIMITS.chars, 1)).toBe(renderBudget(MD_LIMITS.chars, 1));
    expect(renderBudget(MD_LIMITS.chars, 1)).toBeLessThanOrEqual(250);
    // a slower machine's budget is scaled (src/markdown-budget.test.ts);
    // until it is measured, and in Node, by DEFAULT_SCALE
    expect(renderBudget(95_000, 3)).toBeCloseTo(3 * renderBudget(95_000, 1));
    expect(renderBudget(95_000)).toBe(renderBudget(95_000, DEFAULT_SCALE));
  });

  it("tries a text that reached its deadline once more, then keeps it plain", () => {
    // the guard's scans reach the deadline at their 64th line here (no DOM:
    // a plain result never reaches DOMPurify); a cached text reads no clock
    const text = "retry me\n".repeat(200);
    const clock = vi.spyOn(performance, "now");
    const draw = () => {
      clock.mockReset();
      clock.mockReturnValueOnce(0).mockReturnValue(1e12);
      const html = renderMarkdown(text);
      return { plain: html.startsWith('<div class="md-plain">'), rendered: clock.mock.calls.length > 0 };
    };
    try {
      expect(draw()).toEqual({ plain: true, rendered: true });
      expect(draw()).toEqual({ plain: true, rendered: true });
      expect(draw()).toEqual({ plain: true, rendered: false });
      // plain by the guard's verdict (no deadline reached): not tried again
      const long = "a".repeat(MD_LIMITS.chars + 1);
      clock.mockReset();
      clock.mockReturnValue(0);
      renderMarkdown(long);
      const before = clock.mock.calls.length;
      renderMarkdown(long);
      expect(clock.mock.calls.length).toBe(before);
    } finally {
      clock.mockRestore();
    }
  });

  // N header columns, then M one-character lines: marked pads every row to N
  // cells inside one table tokenizer call
  const wideTable = (n: number, m: number) => "|a".repeat(n) + "|\n" + "|-".repeat(n) + "|\n" + "a\n".repeat(m);

  it("caps a message's table cells, padding included", () => {
    const over = /table cells/;
    // 60 KB: 8.5 s in JavaScriptCore, an out-of-memory crash in Node
    let t0 = performance.now();
    expect(() => renderRaw(wideTable(5000, 20_000), Infinity)).toThrow(over);
    expect(performance.now() - t0).toBeLessThan(1000);
    // 7.2 KB lexed in 0.3 s, then 9 MB of html (about 3 s in a webview)
    expect(() => renderRaw(wideTable(300, 3000), Infinity)).toThrow(over);
    expect(render(wideTable(200, 2000))).toBe("plain");
    // with a fence the guard's own block pass meets the table first
    t0 = performance.now();
    expect(risk(wideTable(5000, 20_000) + "\n```\nx\n```\n")).toBe("blocks");
    expect(performance.now() - t0).toBeLessThan(1000);
    // the count is the message's: many tables under the cap add up
    const tables = (wideTable(100, 199) + "\n").repeat(Math.ceil((TABLE_CELLS + 1) / 20_000));
    expect(() => renderRaw(tables, Infinity)).toThrow(over);
    // exactly TABLE_CELLS renders, and a new message starts from zero
    const n = 50;
    const atCap = wideTable(n, TABLE_CELLS / n - 1);
    expect(renderRaw(atCap).html.split("<td>").length - 1).toBe(TABLE_CELLS - n);
    expect(render(atCap)).toBe("md");
  });

  it("caps marked's html: one link definition is copied into every use", () => {
    const over = /html past/;
    // 96 KB of input, 380 MB of html (marked's parser, then DOMPurify)
    const long = "[x]: https://e.com/" + "a".repeat(20_000) + "\n\n" + "[x] ".repeat(19_000);
    expect(risk(long)).toBeNull();
    const t0 = performance.now();
    expect(() => renderRaw(long, Infinity)).toThrow(over);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(render(long)).toBe("plain");
    // 2 KB × 24,000: 48.7 MB
    expect(render("[x]: https://e.com/" + "a".repeat(2000) + "\n\n" + "[x] ".repeat(24_000))).toBe("plain");
    // images are links here too
    expect(render("[x]: https://e.com/" + "a".repeat(2000) + "\n\n" + "![x] ".repeat(19_000))).toBe("plain");
    // a short definition used often renders, up to HTML_MAX
    expect(render("[x]: https://e.com/a\n\n" + "[x] ".repeat(8_000))).toBe("md");
    expect(render("[x]: https://e.com/a\n\n" + "[x] ".repeat(10_000))).toBe("plain");
    expect(renderRaw("a ".repeat(10)).html.length).toBeLessThan(HTML_MAX);
  });

  it("passes the agent's raw HTML on up to RAW_HTML_COSTLY costly tags, then as text", () => {
    // in WKWebView 8,000 `<!-- a -->` took 0.7 s to parse and sanitize,
    // 33,000 unknown `<x>` 2.8 s, 7,000 unclosed `<details open>` 1.5 s
    const under = renderRaw("<x>y</x> ".repeat(RAW_HTML_COSTLY)).html;
    expect(under.split("<x>").length - 1).toBe(RAW_HTML_COSTLY);
    expect(under).not.toContain("&lt;");
    const over = renderRaw("<x>y</x> ".repeat(RAW_HTML_COSTLY) + "<i>y</i> <y>z</y>\n\n<div>\n<x><x>\n</div>\n").html;
    // the elements the sanitizer keeps still pass; the costly one past the
    // cap, and everything after it, is text
    expect(over).toContain("<i>y</i> &lt;y&gt;z&lt;/y&gt;");
    // a block of it is a paragraph of text
    expect(over).toContain("<p>&lt;div&gt;\n&lt;x&gt;&lt;x&gt;\n&lt;/div&gt;\n</p>");
    expect(over.split("<x>").length - 1).toBe(RAW_HTML_COSTLY);
    // comments count, and so do `<!…>`, `<?…>` and an attribute the
    // sanitizer drops (its parse can cost: `<details name>`)
    for (const tag of ["<!-- a -->", "<!x>", "<?x?>", '<details name="a">b</details>', '<span onclick="x">a</span>']) {
      expect(renderRaw(`${tag}\n\n`.repeat(RAW_HTML_COSTLY + 1)).html, tag).toContain(esc(tag));
      expect(renderRaw(`${tag}\n\n`.repeat(RAW_HTML_COSTLY)).html, tag).not.toContain("&lt;");
    }
    // a new message starts from zero
    expect(renderRaw("<!-- a -->").html).toBe("<!-- a -->");
  });

  it("lets the elements the sanitizer keeps through, however many (Dependabot, <kbd> tables)", () => {
    // a cap of 500 `<` of any kind turned these into literal tags
    const li = (k: number) => `<li><a href="https://github.com/o/r/pull/${k}">#${k}</a> Fix <code>x</code> by <a href="https://github.com/u"><code>@u</code></a></li>`;
    const dependabot = `Bumps lib.\n<details>\n<summary>Release notes</summary>\n<blockquote>\n${Array.from({ length: 6 }, (_, r) => `<h2>v${r}</h2>\n<ul>\n${Array.from({ length: 20 }, (_, k) => li(r * 20 + k)).join("\n")}\n</ul>`).join("\n")}\n</blockquote>\n</details>\n`;
    expect(tagsIn(dependabot)).toBeGreaterThan(1000);
    expect(renderRaw(dependabot).html).not.toContain("&lt;");
    const kbd = "| Keys | Action |\n|---|---|\n" + Array.from({ length: 150 }, (_, k) => `| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>${k % 10}</kbd> | Action ${k} |`).join("\n");
    expect(renderRaw(kbd).html).not.toContain("&lt;");
    expect(renderRaw(kbd).html.split("<kbd>").length - 1).toBe(450);
    const guide = Array.from({ length: 120 }, (_, k) => `## ${k}\n\nPress <kbd>Ctrl</kbd>+<kbd>${k}</kbd>.<br>Then:\n\n<details>\n<summary>Why?</summary>\n\nBecause.\n\n</details>\n`).join("\n");
    expect(renderRaw(guide).html).not.toContain("&lt;");
    // a README: a centred header, a contributors grid (width is free)
    const cell = (k: number) => `<td align="center" valign="top" width="14.28%"><a href="https://u/${k}"><br /><sub><b>P ${k}</b></sub></a></td>`;
    const readme = `<p align="center">\n  <a href="https://e.com"><b>Project</b></a>\n</p>\n\n<table>\n<tbody>\n${Array.from({ length: 80 }, (_, r) => `<tr>\n${Array.from({ length: 7 }, (_, c) => cell(r * 7 + c)).join("\n")}\n</tr>`).join("\n")}\n</tbody>\n</table>\n\n## Install\n`;
    expect(renderRaw(readme).html).not.toContain("&lt;");
  });

  it("caps raw list items, rules and table parts on their own", () => {
    // WebKit lays out a list's items and a page's rules in squared time
    const items = renderRaw("<ol>\n" + "<li>a\n".repeat(RAW_HTML_ITEMS + 10)).html;
    expect(items.split("<li>").length - 1).toBe(RAW_HTML_ITEMS);
    expect(items).toContain("&lt;li&gt;a");
    expect(renderRaw("<hr>".repeat(RAW_HTML_RULES + 1)).html.split("<hr>").length - 1).toBe(RAW_HTML_RULES);
    const table = renderRaw("<table>" + "<tr><td>a</td></tr>".repeat(RAW_HTML_TABLE)).html;
    expect(table.split("<td>").length - 1).toBeLessThan(RAW_HTML_TABLE / 2);
    expect(table).toContain("&lt;tr&gt;");
  });

  it("cuts where a tag works its direction out from its text", () => {
    // one `<div dir="auto">` or `<bdi>` around 12,000 paragraphs: 2.6 s to
    // parse in WKWebView, before DOMPurify
    for (const tag of ['<div dir="auto">', "<div dir=AUTO>", "<div dir='&#97;uto'>", '<div dir="ltr" title="x" dir="auto">', "<bdi>", '<span title=" dir=ltr" dir=auto>']) {
      const html = renderRaw(`<b>a</b>\n\n${tag}\n\n${"a\n\n".repeat(20)}`).html;
      expect(html, tag).toContain("<b>a</b>");
      expect(html, tag).toContain(esc(tag));
    }
    for (const tag of ['<div dir="rtl">', "<p dir=LTR>", '<bdo dir="rtl">']) expect(renderRaw(`${tag}a\n\n`).html, tag).not.toContain("&lt;");
    // where the tokenizer's state is lost, marked's markup and the agent's
    // text may make one (the `"` of marked's href closes the agent's value,
    // and the link's own address has a space): in a message that has
    // `dir=` or `bdi` in it, the raw HTML stops there
    const lost = (attr: string) => renderRaw(`<div title="\n\n[a](<https://x/ ${attr} >)\n\n${"a\n\n".repeat(20)}`).html;
    expect(lost("dir=auto")).toContain("&lt;div title=&quot;");
    expect(lost("DIR = auto")).toContain("&lt;div title=&quot;");
    expect(lost("lang=en")).toContain('<div title="');
    // a word with `dir` in it is no attribute, nor is a name that ends in
    // `dir` (an attribute's name starts after a space, `/` or a quote), nor
    // `bdi` in a word (a tag's name starts right after `<`)
    for (const word of ["directory", "subdirectory", "subdir", "subdivide", "out_dir = build", "build_dir=x", "--outdir=dist", "OUTDIR = x"]) {
      expect(lost(word), word).toContain('<div title="');
    }
    expect(lost("x dir=auto")).toContain("&lt;div title=&quot;");
    expect(lost("a/dir=auto")).toContain("&lt;div title=&quot;");
    // a link's address comes right after marked's `href="`, whose `"` may
    // close the agent's open value: an address that starts with `dir=` (a
    // local path, so a FILE_LINK today, but the cut doesn't rest on that)
    const href = (link: string) => renderRaw(`<div title="\n\n${link}\n\n${"a\n\n".repeat(20)}`).html;
    for (const link of ["[a](dir=auto)", "[a](<dir=auto>)", "[a](\n dir=auto)", "[a][r]\n\n[r]:dir=auto", "![a](DIR=auto)"]) {
      expect(href(link), link).toContain("&lt;div title=&quot;");
    }
    // a call's keyword argument is none
    expect(href("Use `tempfile.mkdtemp(dir=tmp)` here.")).toContain('<div title="');
    expect(renderRaw(`<div title="\n\n[a](<https://x/ y>)\n\nuse <bdi\n\n${"a\n\n".repeat(20)}`).html).toContain("&lt;div title=&quot;");
    expect(renderRaw(`<div title="\n\n[a](<https://x/ y>)\n\nuse a <bdix> tag\n\n${"a\n\n".repeat(20)}`).html).toContain('<div title="');
    // a code block's text never reaches the html (a placeholder stands for
    // it), so a `dir =` there turns nothing on, in a quote or a list too
    for (const block of ["```py\ndir = 1\n```", "    dir=$1", "~~~\n<bdi>\n~~~", "> ```sh\n> dir=x\n> ```", "- step\n\n  ```js\n  const dir = a;\n  ```", "> - a\n>\n>   ```\n>   local dir=$1\n>   ```"]) {
      expect(href(block), block).toContain('<div title="');
    }
    // a code span's text is written into the html, and the rest of a
    // message with a code block still counts
    expect(href("Use `a dir=auto` here.")).toContain("&lt;div title=&quot;");
    expect(href("```\nx\n```\n\n[a](dir=auto)")).toContain("&lt;div title=&quot;");
    expect(href("> ```\n> x\n> ```\n>\n> [a](dir=auto)")).toContain("&lt;div title=&quot;");
    expect(href("- ```\n  x\n  ```\n- [a](dir=auto)")).toContain("&lt;div title=&quot;");
    // a link reference definition is no block token, but `[a][r]` writes
    // its address (and title): with a code block in the message, at the
    // top level or in a list item, it still counts
    for (const msg of [
      "```\nx\n```\n\n[r]: <https://x/ dir=auto y>\n\n[a][r]",
      "    x\n\n[r]: <https://x/ dir=auto y>\n\n[a][r]",
      "- ```\n  x\n  ```\n\n  [r]: <https://x/ dir=auto y>\n\n[a][r]",
      '```\nx\n```\n\n[r]: https://x/ "t dir=auto"\n\n[a][r]',
      "> ```\n> x\n> ```\n>\n> [r]: dir=auto\n\n[a][r]",
    ]) {
      expect(href(msg), msg).toContain("&lt;div title=&quot;");
    }
    // a definition with no `dir=` leaves a code block's `dir =` out
    expect(href("```py\ndir = 1\n```\n\n[r]: https://x/docs\n\n[a][r]")).toContain('<div title="');
    // marked drops a backslash before punctuation: `dir\=` writes `dir=`
    // (in a link's address, a definition's, an image's alt, plain text)
    for (const msg of [
      "[a](<https://x/ dir\\=auto y>)",
      "[a](https://x/dir\\=auto)",
      "[r]: <https://x/ dir\\=auto y>\n\n[a][r]",
      "```\nx\n```\n\n[r]: <https://x/ dir\\=auto y>\n\n[a][r]",
      "![x dir\\=auto](y)",
      "[a](dir\\=auto)",
    ]) {
      expect(href(msg), msg).toContain("&lt;div title=&quot;");
    }
    // a Windows path or an escaped backslash in prose turns nothing on
    expect(href("Open C:\\dir=x or run `a\\=b`.")).toContain('<div title="');
  });

  it("keeps a definition's or an escaped `dir=auto` in an open element bounded", () => {
    // the reviewer's measure: 10.1 s in WKWebView at 24,000 blocks when the
    // definition slipped past (128 ms when it was cut); here the cut is
    // what shows, and node's own parse stays well under the budget
    const tails = [
      "```\nx\n```\n\n[r]: <https://x/ dir=auto y>\n\n<div title=\"\n\n[a][r]\n\n",
      "- ```\n  x\n  ```\n\n  [r]: <https://x/ dir=auto y>\n\n<div title=\"\n\n[a][r]\n\n",
      "<div title=\"\n\n[a](<https://x/ dir\\=auto y>)\n\n",
    ];
    for (const head of tails) {
      const text = head + "a\n\n".repeat(24_000);
      const t0 = performance.now();
      const { html } = renderRaw(text, Infinity);
      expect(html, head).toContain("&lt;div title=&quot;");
      expect(performance.now() - t0).toBeLessThan(3000);
    }
  });

  it("renders ordinary replies with paths, build scripts and commented-out HTML as markdown", () => {
    // `out_dir =` in a build script turned on the strict cut: while the
    // reply streamed, every frame that ended inside a tag showed it as text
    // (51 of 299 prefixes; 0 before the strict cut, 0 with `target =`)
    // A variable named plain `dir` in a code block did too (45 of 282
    // prefixes in Python, 15 of 141 in a shell script, 15 of 121 in JS),
    // though a code block's text never reaches the html
    for (const reply of ORDINARY_DIR_REPLIES) {
      for (const name of ["out_dir", "dir"]) {
        const a = reply(name);
        const b = reply(name === "dir" ? "xyz" : "targetx");
        for (let k = 1; k <= a.length; k++) expect(renderRaw(a.slice(0, k)).html, `${name} ${k}`).toBe(renderRaw(b.slice(0, k)).html);
      }
    }
    // a finished reply: a fenced `dir =`, then a raw `<svg>` (the
    // tokenizer's state is lost after it) showed the svg and every later
    // tag as text (14 escaped tags)
    const fenced =
      'Set the folder:\n\n```python\ndir = Path("build")\ndir.mkdir(exist_ok=True)\n```\n\n<div align="center"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg></div>\n\nPress <kbd>Ctrl</kbd>+<kbd>B</kbd> to build, then <b>restart</b>.\n\n<details>\n<summary>Logs</summary>\n\nNothing unusual.\n\n</details>\n';
    expect(renderRaw(fenced).html).not.toContain("&lt;");
    expect(renderRaw(fenced).html).toContain("<kbd>Ctrl</kbd>");
    // a finished reply: "subdirectory" then a raw `<svg>` (the tokenizer's
    // state is lost after it) showed the svg and every later tag as text
    const sub =
      'Move the files into a subdirectory so the build picks them up.\n\n<div align="center"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg></div>\n\nPress <kbd>Ctrl</kbd>+<kbd>B</kbd> to build, then <b>restart</b>.\n\n<details>\n<summary>Logs</summary>\n\nNothing unusual.\n\n</details>\n';
    expect(renderRaw(sub).html).not.toContain("&lt;");
    expect(renderRaw(sub).html).toContain("<kbd>Ctrl</kbd>");
    // a README whose badge row is commented out: the tags in a closed
    // comment are text to the browser, so they open nothing (17 of them cut
    // the message at the comment, and every later tag showed as text)
    const badge = (k: number) => `  <a href="https://example.com/b${k}"><img src="https://img.shields.io/badge/b-${k}-green" alt="badge"></a>`;
    const readme = `<!--\n<p align="center">\n${Array.from({ length: 17 }, (_, k) => badge(k)).join("\n")}\n</p>\n-->\n\n# Project\n\nInstall with <kbd>npm i project</kbd>.\n\n<details>\n<summary>Build from source</summary>\n\nRun \`npm run build\`.\n\n</details>\n`;
    expect(renderRaw(readme).html).not.toContain("&lt;");
    expect(renderRaw(readme).html).toContain("<kbd>npm i project</kbd>");
    // and while it streams, the comment never shows as text before its `-->`
    const end = readme.indexOf("-->") + 3;
    for (let k = 4; k <= end; k++) expect(renderRaw(readme.slice(0, k)).html, String(k)).not.toContain("&lt;");
    // a pull-request template: small commented examples add up across
    // comments, and real nesting (6 deep) comes on top
    const section = (k: number) =>
      `## Part ${k}\n<!-- Describe it. Use <b>bold</b> for <i>key</i> points, <code>code</code> for names. -->\n\nDone.\n`;
    const template = `${Array.from({ length: 8 }, (_, k) => section(k)).join("\n")}\n<details><blockquote><ul><li><a href="https://e.com"><code>abc</code></a></li></ul></blockquote></details>\n\nPress <kbd>Enter</kbd>.\n`;
    expect(renderRaw(template).html).not.toContain("&lt;");
    expect(renderRaw(template).html).toContain("<kbd>Enter</kbd>");
    // a comment still counts toward RAW_HTML_COSTLY, however many tags it holds
    expect(renderRaw(`<!-- ${"<a>".repeat(17)} -->\n\n`.repeat(RAW_HTML_COSTLY)).html).not.toContain("&lt;");
    expect(renderRaw(`<!-- ${"<a>".repeat(17)} -->\n\n`.repeat(RAW_HTML_COSTLY + 1)).html).toContain("&lt;!--");
  });

  it("makes a message plain past RAW_HTML_WRAPPED blocks in the agent's inline elements", () => {
    // `<span>` left open before 32,000 paragraphs took 1.06 s to insert in
    // WKWebView (each a block inside an inline element)
    expect(() => renderRaw(`<span>\n\n${"a\n\n".repeat(RAW_HTML_WRAPPED + 1)}`, Infinity)).toThrow(/inline elements/);
    expect(renderRaw(`<span>\n\n${"a\n\n".repeat(RAW_HTML_WRAPPED - 1)}`).html).toContain("<span>");
    // in a block element the blocks cost what they cost anywhere
    expect(renderRaw(`<div>\n\n${"a\n\n".repeat(RAW_HTML_WRAPPED + 1)}`).html).toContain("<div>");
    // closed in its paragraph, an inline element wraps nothing
    expect(renderRaw("a <span>b</span> c\n\n".repeat(RAW_HTML_WRAPPED + 1)).html).not.toContain("&lt;");
    // code blocks and rules count as blocks
    const fill = (n: number) => "a\n\n".repeat(RAW_HTML_WRAPPED - n);
    expect(renderRaw(`<span>\n\n${"```\nx\n```\n".repeat(1500)}${fill(1500)}`).html).toContain("<span>");
    expect(() => renderRaw(`<span>\n\n${"```\nx\n```\n".repeat(1501)}${fill(1500)}`, Infinity)).toThrow(/inline elements/);
    expect(renderRaw(`<span>\n\n${"***\n\n".repeat(400)}${fill(400)}`).html).toContain("<span>");
    expect(() => renderRaw(`<span>\n\n${"***\n\n".repeat(401)}${fill(400)}`, Infinity)).toThrow(/inline elements/);
    // a long ordinary document: a tag in a comment is text
    const long = "- item\n".repeat(1500) + "\n" + "a\n\n".repeat(RAW_HTML_WRAPPED + 1);
    expect(renderRaw(`<!-- <a href="x"><img src="y"></a> -->\n\n${long}`).html).toContain("<li>item</li>");
    // an inline element left open in an html block wraps what follows
    expect(() => renderRaw(`<b>\n\n${long}`, Infinity)).toThrow(/inline elements/);
    // once raw HTML is cut, each later raw block is a paragraph of text, and
    // it counts too: in the `<span>`, or in the cut run of `<i>` (260-334 ms
    // to insert in WKWebView at 15,000, 56 without the `<span>`)
    expect(() => renderRaw(`<span>\n\n<bdi>\n\n${"<i>\n\n".repeat(15_000)}`, Infinity)).toThrow(/inline elements/);
    expect(() => renderRaw(`<span>\n\n${"<i>\n\n".repeat(15_000)}`, Infinity)).toThrow(/inline elements/);
    // below the cap the cut message still renders as markdown
    const cut = renderRaw(`<span>\n\n<bdi>\n\n${"<i>\n\n".repeat(RAW_HTML_WRAPPED - 10)}`, Infinity).html;
    expect(cut).toContain("<span>");
    expect(cut).toContain("<p>&lt;bdi&gt;");
  });

  it("counts the blocks after a formatting element a block's end closed", () => {
    // marked writes a `\n` after every block's end, and the parser opens the
    // `<b>` again at that character, around every later block: `Use <b>bold`
    // then 32,000 paragraphs took 1.0 s to insert in WKWebView (0.12 s
    // without the `<b>`); the model let them pass as opened inside each
    const paras = "a\n\n".repeat(RAW_HTML_WRAPPED + 1);
    for (const head of ["Use <b>bold here.", 'See <a href="https://e.com">the docs.', "- see <i>this", "## Title <b>x", "> quoted <em>x"]) {
      expect(() => renderRaw(`${head}\n\n${paras}`, Infinity), head).toThrow(/inline elements/);
    }
    expect(() => renderRaw(`Use <b>bold here.\n\n${"- item\n".repeat(1500)}\n${paras}`, Infinity)).toThrow(/inline elements/);
    // an ordinary long answer with one stray `<b>` stays markdown below the cap
    const ordinary = `Use <b>bold here.\n\n${"- item\n".repeat(1500)}\n${"a\n\n".repeat(2000)}`;
    expect(renderRaw(ordinary).html).toContain("<li>item</li>");
    // in one raw html block the same: `<p><b>x</p>` then `<p>a` lines (384 ms
    // to insert at 19,000, 61 without the `<b>`) are cut at the cap
    const text = `<p><b>x</p>\n${"<p>a\n".repeat(RAW_HTML_WRAPPED + 50)}`;
    const r = new RawNesting();
    expect(r.take(text)).toBeLessThan(text.length);
    expect(r.counts.wrapped).toBe(RAW_HTML_WRAPPED);
    // only where no character and no inline start tag comes between a
    // block's end and the next block's start does the parser open it again
    // inside that block instead
    const wrapped = (html: string) => {
      const m = new RawNesting();
      expect(m.take(html), html).toBe(html.length);
      return m.counts.wrapped;
    };
    expect(wrapped("<p><b>x</p><div>")).toBe(0);
    expect(wrapped("<p><b>x</p>\n<div>")).toBe(1);
    expect(wrapped("<p><b>x</p><span></span><div>")).toBe(1);
    expect(wrapped("<p><b>x</p></br><div>")).toBe(1);
    // a cell's end drops them (up to its marker)
    expect(wrapped("<table><tr><td><b>x</td>\n</tr></table><div>")).toBe(0);
    const m = new RawNesting();
    m.enter("p");
    m.take("Use <b>");
    m.exit();
    m.enter("p");
    expect(m.counts.wrapped).toBe(1);
  });

  it("counts a block only where its parent is an inline element DOMPurify keeps", () => {
    // the first version counted every block after any element left open: an
    // unknown or JSX tag, `<button>`, `<sub>` or `<a name>` before 1,200 list
    // items made the message plain (a list in a `<span>` inserts as fast as
    // one without it: its items' parent is the list)
    const items = "- item with `code`\n".repeat(1200);
    for (const head of ["<Provider store={store}>", "Click the <button> element to submit.", "<sub>", '<a name="top">', "<label>", "<x-y>"]) {
      expect(renderRaw(`${head}\n\n${items}`).html, head).toContain("<li>item with <code>code</code></li>");
    }
    // what DOMPurify removes keeping its content (an unknown tag, a
    // `<form>`) moves its content up: the blocks in it wrap nothing
    for (const head of ["<Provider store={store}>", "<form>", "<button>"]) {
      expect(renderRaw(`${head}\n\n${"a\n\n".repeat(RAW_HTML_WRAPPED + 1)}`).html, head).toContain("<p>a</p>");
    }
    // a quote's paragraphs: only the quote is in the `<span>`
    expect(renderRaw(`<span>\n\n${"> a\n>\n".repeat(RAW_HTML_WRAPPED + 1)}`).html).toContain("<span>");
    const r = new RawNesting();
    r.take("<sub>");
    for (const tag of ["ul", "li", "li", "li"]) r.enter(tag);
    expect(r.counts.wrapped).toBe(1);
  });

  it("knows every element DOMPurify keeps", () => {
    // its default HTML list, less what PURIFY_CFG forbids: anything else is
    // removed with its content moved up, so it wraps no block
    const list = /const html\$1 = freeze\(\[([^\]]*)\]\)/.exec(purifySrc)?.[1] ?? "";
    const tags = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(tags.length).toBeGreaterThan(100);
    const forbidden = new Set<string>(PURIFY_CFG.FORBID_TAGS);
    expect([...PURIFY_KEPT].sort()).toEqual(tags.filter((t) => !forbidden.has(t)).sort());
    // `<label>` stays: before 13,000 paragraphs it took 210 ms to insert
    expect(() => renderRaw(`<label>\n\n${"a\n\n".repeat(RAW_HTML_WRAPPED + 1)}`, Infinity)).toThrow(/inline elements/);
  });

  it("counts the agent's raw blocks inside its inline elements", () => {
    // `<span>` then `<p>a` lines in one html block (99 KB) passed uncounted:
    // 428-433 ms to insert in WKWebView, 69-72 ms without the `<span>`
    for (const wrapper of ["<span>", "<b>", '<a href="https://e.com">']) {
      const text = `${wrapper}\n${"<p>a\n".repeat(RAW_HTML_WRAPPED + 50)}`;
      const r = new RawNesting();
      const passed = r.take(text);
      expect(passed, wrapper).toBeLessThan(text.length);
      expect(r.counts.wrapped, wrapper).toBe(RAW_HTML_WRAPPED);
      const html = renderRaw(text).html;
      expect(html.split("<p>a").length - 1, wrapper).toBe(RAW_HTML_WRAPPED);
      expect(html, wrapper).toContain("&lt;p&gt;a");
    }
    // in a block element they pass
    expect(new RawNesting().take(`<div>\n${"<p>a\n".repeat(RAW_HTML_WRAPPED + 50)}`)).toBe(6 + 5 * (RAW_HTML_WRAPPED + 50));
    // a raw list's items, a raw table's cells: only the list and the table
    const r = new RawNesting();
    expect(r.take(`<span><ul>${"<li>a".repeat(1500)}</ul><table>${"<tr><td>a".repeat(1500)}</table>`)).toBeGreaterThan(0);
    expect(r.counts.wrapped).toBe(2);
  });

  it("keeps the agent's raw elements no more than RAW_HTML_DEPTH deep", () => {
    // the browser's parser checks its stack of open elements at each new one:
    // 500 unclosed `<div>` over 13,500 paragraphs took 107 ms to parse in
    // Edge, 33,000 unclosed `<x>` 2.8 s in DOMPurify (WKWebView)
    const after = (...tokens: string[]) => {
      const r = new RawNesting();
      for (const t of tokens) expect(r.take(t), t).toBe(t.length);
      return r.names;
    };
    expect(after("<b><i>x</b>")).toEqual(["i"]);
    expect(after("<div>", "<br><img src=x><hr><input>")).toEqual(["div"]);
    // a closing tag closes its own name only, and nothing when none is open
    expect(after("<div><b>", "</x></div><B>")).toEqual(["b", "b"]);
    // a tag-like `<b` in an attribute counts (more, never less), one in a
    // comment is text and opens nothing, and a closing one closes nothing
    expect(after('<a title="<b>"><!-- <i> -->')).toEqual(["b", "a"]);
    expect(after("<!-- <i> --><!x <i><? <i>", "<!-- <i>")).toEqual([]);
    expect(after("<span>", '<x title="</span>">', "<!-- </span> -->", "<?</span>?>")).toEqual(["span", "x"]);
    // a quote opens a value only after `=`; `>` in one doesn't end the tag
    expect(after("<span>", "<x y='a>b' z=\"</span>\">")).toEqual(["span", "x"]);
    // a raw-text element's content is text up to its own end
    expect(after("<span>", "<textarea></span>", "</textarea>")).toEqual(["span"]);
    // a token that ends inside a tag or a comment: nothing closes after it
    expect(after("<span>", "<x title='", "</span>")).toEqual(["span", "x"]);
    expect(after("<span>", "<!-- a", "</span><i>")).toEqual(["span", "i"]);
    // the part before the tag that would open one too many passes
    expect(new RawNesting().take("<span>".repeat(RAW_HTML_DEPTH))).toBe(6 * RAW_HTML_DEPTH);
    expect(new RawNesting().take("<span>".repeat(RAW_HTML_DEPTH + 1))).toBe(6 * RAW_HTML_DEPTH);
    expect(new RawNesting().take("<b></x>".repeat(RAW_HTML_DEPTH + 1))).toBe(7 * RAW_HTML_DEPTH);
    // and the model stays as it was before that tag
    const r = new RawNesting();
    expect(r.take("<div>")).toBe(5);
    expect(r.take("<i>".repeat(RAW_HTML_DEPTH))).toBe(3 * (RAW_HTML_DEPTH - 1));
    expect(r.names).toEqual(["div", ...Array(RAW_HTML_DEPTH - 1).fill("i")]);
    // a tag-like text in an attribute: the cut is at its tag's start
    const t = '<x title="' + "<b>".repeat(RAW_HTML_DEPTH) + '">';
    expect(new RawNesting().take(`a <i>b</i> ${t}`)).toBe(11);
    // in a message: the tag that would open one too many renders as text
    const html = renderRaw("<div>\n\n".repeat(100)).html;
    expect(html.split("<div>").length - 1).toBe(RAW_HTML_DEPTH);
    expect(html).toContain("<p>&lt;div&gt;");
    expect(renderRaw("<details><summary>a</summary>\n\nb\n\n</details>\n".repeat(50)).html).not.toContain("&lt;");
    // one html block over the cap: the part before the cut is still HTML
    const block = renderRaw("<div>".repeat(RAW_HTML_DEPTH + 4) + "\n").html;
    expect(block).toBe("<div>".repeat(RAW_HTML_DEPTH) + "<p>" + "&lt;div&gt;".repeat(4) + "\n</p>\n");
  });

  it("reads the table parts and the end tags the browser ignores in body", () => {
    // `<td>`, `<tr>`… outside a table open nothing, and `</td>` there stops
    // at the first special element: a model that pushed the `<td>` and let
    // `</td>` pop everything above it read this as 0 deep (the browser
    // nests 436 quotes after 29 lines, 420-455 ms to insert)
    for (const tag of ["blockquote", "ol", "fieldset", "div"]) {
      const line = "<td>" + `<${tag}>`.repeat(15) + "</td>\n";
      const r = new RawNesting();
      expect(r.take(line.repeat(29)), tag).toBeLessThan(line.length * 2);
      expect(r.depth, tag).toBeLessThanOrEqual(RAW_HTML_DEPTH);
      const html = renderRaw(line.repeat(29) + "\n" + "a\n\n".repeat(50)).html;
      expect(html.split(`<${tag}>`).length - 1, tag).toBeLessThanOrEqual(RAW_HTML_DEPTH);
    }
    const names = (...tokens: string[]) => {
      const r = new RawNesting();
      for (const t of tokens) r.take(t);
      return r.names;
    };
    // ignored in body: the table parts, `<html>`, `<head>`, `<body>`
    expect(names("<td><tr><th><tbody><caption><colgroup><html><head><body>x")).toEqual([]);
    // `</body>`, `</html>` change the parser's mode only; `</td>`, `</tr>`
    // outside a table and `</option>`, `</noscript>` stop at a special one
    for (const end of ["</body>", "</html>", "</head>", "</td>", "</tr>", "</tbody>", "</caption>"]) {
      expect(names("<div><p>a", end), end).toEqual(["div", "p"]);
    }
    expect(names("<option><div>", "</option>")).toEqual(["option", "div"]);
    expect(names("<option><span>", "</option>")).toEqual([]);
    // with scripting off (DOMPurify's document) `<noscript>` holds markup
    expect(names("<noscript><div>", "</noscript>")).toEqual(["noscript", "div"]);
    // `</form>` takes the form out alone
    expect(names("<form><div><div>", "</form>")).toEqual(["div", "div"]);
    // in a table they open, and what the parser adds is counted
    expect(names("<table><td>a")).toEqual(["table", "tbody", "tr", "td"]);
    expect(names("<table><tr><td>a<td>b")).toEqual(["table", "tbody", "tr", "td"]);
    expect(names("<table><tr><td>a<tr><td>b")).toEqual(["table", "tbody", "tr", "td"]);
    expect(names("<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b", "</td></tr></tbody></table>")).toEqual([]);
    expect(names("<table><tr><td><div><div>", "</td>")).toEqual(["table", "tbody", "tr"]);
    // a real table in a message still renders as HTML
    const table = `<table>\n<tr><th>a</th><th>b</th></tr>\n${"<tr><td>1</td><td>2</td></tr>\n".repeat(200)}</table>\n\nafter <kbd>x</kbd>\n`;
    expect(renderRaw(table).html).not.toContain("&lt;");
  });

  it("ends an open table at a table in its own context, as the parser does", () => {
    // in a table, its sections, rows, caption or column group a `<table>`
    // ends the open table first: a model that kept the outer one read later
    // `<td>` as cells there and let `</td>` pop the quotes they nested (481
    // deep after DOMPurify, 220-228 ms to insert in WKWebView)
    const names = (...tokens: string[]) => {
      const r = new RawNesting();
      for (const t of tokens) r.take(t);
      return r.names;
    };
    expect(names("<table><table></table>")).toEqual([]);
    for (const open of ["<table><tr>", "<table><tbody>", "<table><caption>", "<table><colgroup>", "<table><div>"]) {
      expect(names(open, "<table></table>"), open).toEqual([]);
    }
    // in a cell (or a template) a table nests
    expect(names("<table><tr><td><table></table>")).toEqual(["table", "tbody", "tr", "td"]);
    for (const tag of ["blockquote", "ol", "div"]) {
      const text = "<table><table></table>\n" + ("<td>" + `<${tag}>`.repeat(12) + "</td>\n").repeat(40);
      const r = new RawNesting();
      expect(r.take(text), tag).toBeLessThan(text.length);
      expect(r.depth, tag).toBeLessThanOrEqual(RAW_HTML_DEPTH);
      const html = renderRaw(`${text}\n${"para\n\n".repeat(200)}`).html;
      expect(html.split(`<${tag}>`).length - 1, tag).toBeLessThanOrEqual(RAW_HTML_DEPTH);
    }
    // marked's cells in a table the agent left open in one of them: the
    // parser adds a section and a row around each
    const r = new RawNesting();
    r.enter("table");
    r.enter("td");
    r.take("<table>");
    r.exit();
    r.enter("td");
    expect(r.names).toEqual(["table", "td", "table", "tbody", "tr", "td"]);
    // and a markdown table ends an agent's table left open in a row (in a
    // cell it nests)
    const m = new RawNesting();
    m.take("<table><tr>");
    m.enter("table");
    expect(m.names).toEqual(["table"]);
  });

  it("closes the agent's elements where the browser does", () => {
    // marked's `</p>` (and `</li>`, a cell's end…) closes what the agent's
    // markup opened inside: a generic or a JSX tag in every paragraph was
    // counted as open to the end of the message, and past 16 of them every
    // tag after rendered as text (the closing ones still raw)
    const tail = "\n<details><summary>More</summary>\n\nhidden\n\n</details>\n\nPress <kbd>Ctrl</kbd>.\n";
    for (const each of ["Step %: returns Option<T> here.", "Use the <Button /> % times.", "A <Foo bar={1} /> and <span>%"]) {
      const text = Array.from({ length: 40 }, (_, k) => each.replace("%", String(k))).join("\n\n") + "\n" + tail;
      const html = renderRaw(text).html;
      expect(html, each).not.toContain("&lt;");
      expect(html, each).toContain("<kbd>Ctrl</kbd>");
    }
    // in list items, headings, quotes and table cells the same
    const items = Array.from({ length: 40 }, (_, k) => `- returns Vec<u8> ${k}`).join("\n");
    const heads = Array.from({ length: 40 }, (_, k) => `## Map<K> ${k}`).join("\n\n");
    const quotes = Array.from({ length: 40 }, (_, k) => `> a <x-y> ${k}`).join("\n\n");
    const cells = "| a | b |\n|---|---|\n" + Array.from({ length: 40 }, (_, k) => `| <q> ${k} | <s>x |`).join("\n");
    for (const text of [items, heads, quotes, cells]) expect(renderRaw(text + "\n" + tail).html, text.slice(0, 20)).not.toContain("&lt;");
    // what stays open stays counted: an inline `<div>` closes marked's `<p>`
    // and is left open after it; a `</span>` in a paragraph can't close a
    // `<span>` opened outside it
    expect(renderRaw("a <div> b\n\n".repeat(40)).html.split("<div>").length - 1).toBe(RAW_HTML_DEPTH);
    const spans = renderRaw("<span>\n\n" + "x </span>\n\n<span>\n\n".repeat(40)).html;
    expect(spans.split("<span>").length - 1).toBe(RAW_HTML_DEPTH);
    // formatting elements are opened again in the next block: they count
    expect(renderRaw("<b>x\n\n".repeat(40)).html.split("<b>").length - 1).toBe(RAW_HTML_DEPTH);
    // past the cap, the closing tags are text too, not only the opening ones
    const over = renderRaw("<div>\n\n".repeat(RAW_HTML_DEPTH) + "Press <kbd>Ctrl</kbd>.\n").html;
    expect(over).toContain("&lt;kbd&gt;Ctrl&lt;/kbd&gt;");
  });

  it("indents no further past six quotes and lists (styles.css)", () => {
    // each level took 20-33 px off the text's width: 40 nested lists left
    // none, a character per line (99 KB: 6.7 s to lay out in Edge); quotes
    // and lists render up to BLOCK_DEPTH deep. The width is measured in the
    // real engine by src/markdown-webview.test.mjs (RV_WEBKIT=1).
    const level = ":is(blockquote, ul, ol)";
    const rule = new RegExp(`^\\.msg-body(?: ${level.replace(/[()|.,]/g, "\\$&")}){7} \\{([^}]*)\\}`, "m").exec(stylesSrc);
    expect(rule, "the seventh level's rule").not.toBeNull();
    for (const decl of ["padding-left: 0", "padding-right: 0", "border-left: 0"]) expect(rule?.[1]).toContain(decl);
    expect(BLOCK_DEPTH).toBeGreaterThan(7);
  });

  it("caps a list's items, the rules and the code blocks of a message", () => {
    // WebKit lays a list out in time that grows with the square of its items
    // (24,000: 3.4–6.3 s), and the rules of a page the same (19,000: 5.6 s)
    expect(renderRaw("- a\n".repeat(LIST_ITEMS)).html.split("<li>").length - 1).toBe(LIST_ITEMS);
    expect(() => renderRaw("- a\n".repeat(LIST_ITEMS + 1), Infinity)).toThrow(/items/);
    expect(render(("- a\n".repeat(LIST_ITEMS) + "\npara\n\n").repeat(3))).toBe("md");
    expect(renderRaw("---\n\n".repeat(RULES)).html.split("<hr>").length - 1).toBe(RULES);
    expect(() => renderRaw("a\n\n---\n".repeat(RULES + 1), Infinity)).toThrow(/rules/);
    // each block is built with its controls after sanitizing
    expect(renderRaw("```\nx\n```\n".repeat(CODE_BLOCKS)).blocks.length).toBe(CODE_BLOCKS);
    expect(() => renderRaw("```\n```\n".repeat(CODE_BLOCKS + 1), Infinity)).toThrow(/code blocks/);
    // a task list's box: DOMPurify drops every <input>, so none is made
    expect(renderRaw("- [ ] a\n- [x] b\n\n- [ ] c\n\n  d\n").html).not.toContain("<input");
  });

  it("measures how deep inline elements nest", () => {
    // text inside 500 nested `<b>` took 1.2–2.2 s to lay out in WKWebView,
    // inside 32 of them 15 ms; nested blocks are cheap (500 quotes: 25 ms)
    const el = (nodeName: string, ...kids: ElUp[]): ElUp => {
      const e: ElUp = { nodeName, firstElementChild: kids[0] ?? null, nextElementSibling: null };
      kids.forEach((k, i) => (k.nextElementSibling = kids[i + 1] ?? null));
      return e;
    };
    const chain = (tags: string[], leaf: ElUp = el("span")): ElUp => tags.reduceRight((inner, t) => el(t, inner), leaf);
    const root = (...kids: ElUp[]) => ({ firstElementChild: el("div", ...kids).firstElementChild });
    expect(inlineDepth(root(chain(["p", "em", "strong", "a"], el("code"))))).toBe(4);
    // blocks don't count, the inline elements around them still do
    expect(inlineDepth(root(chain(Array(200).fill("blockquote"))))).toBe(1);
    expect(inlineDepth(root(chain(Array.from({ length: 40 }, (_, i) => (i % 2 ? "div" : "b")))))).toBe(21);
    expect(inlineDepth(root(el("p", el("b")), chain(Array(INLINE_DEPTH).fill("q"))))).toBe(INLINE_DEPTH + 1);
    expect(inlineDepth({ firstElementChild: null })).toBe(0);
  });

  it("checks the deadline in marked's parser and in the guard's scans", () => {
    // marked's parser (tokens → html) ran unchecked: the deadline is hit while
    // it runs, never in the lexer before it
    const own = Parser.prototype.parse;
    let parsing = false;
    Parser.prototype.parse = function (this: Parser, ...args: Parameters<Parser["parse"]>) {
      parsing = true;
      try {
        return own.apply(this, args);
      } finally {
        parsing = false;
      }
    };
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (parsing ? now() + 1e9 : now()));
    try {
      expect(() => renderRaw("a\n\n".repeat(100))).toThrow(/time budget/);
      expect(renderRaw("a", Infinity).html).toBe("<p>a</p>\n");
    } finally {
      Parser.prototype.parse = own;
      clock.mockRestore();
    }
    // the guard's linear scans: every 64th line (no fence: no block pass)
    const late = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValue(1e12);
    try {
      expect(withBudget(() => markdownRisk("a\n".repeat(200)), 10)).toBe("time");
    } finally {
      late.mockRestore();
    }
  });

  it("ends the reviewers' quote payloads quickly, as plain text or markdown", () => {
    const payloads = [
      ">> a\nb\n".repeat(14_000),
      "> - a\nb\n".repeat(12_000),
      "> >\nx\n".repeat(16_000),
      ...[">> a\nb\n", "> - a\nb\n", "> >\nx\n", ">>> a\nb\n", "> > > a\nb\n", "> 1. a\nb\n", ">>>>>>>> a\nb\n", "> - > a\nb\n"].map(fit),
      ...["> > >\nx\n", ">>\nx\n", "> > a\n> b\nc\n", ">\t> a\nb\n", " > > a\nb\n", ">\n> >\nx\n", "> >   - a\nb\n"].map(fit),
      ...["> ```\nx\n", "> * a\n  b\nc\n", "> -\nx\n", "> a\nb\n"].map(fit),
      // with a fence the guard's own block pass meets them first
      ...[">> a\nb\n", "> - a\nb\n", "> >\nx\n", ">>> a\nb\n"].map((m) => fit(m).slice(0, 98_000) + "\n\n```\nx\n```\n"),
    ];
    for (const text of payloads) {
      const t0 = performance.now();
      render(text);
      // ~260 ms measured in Node and JavaScriptCore; slack for a busy machine
      expect(performance.now() - t0, JSON.stringify(text.slice(0, 12))).toBeLessThan(renderBudget(text.length) + 750);
    }
    expect(render(fit(">> a\nb\n"))).toBe("plain");
    expect(render(fit("> >\nx\n"))).toBe("plain");
    // ~30 texts, many of them a whole budget each
  }, 30_000);

  // ordinary long answers: headings, prose, nested lists, quotes, tables, code
  const section = (k: number) =>
    [
      `## ${k}. Changes in \`src/module_${k}.rs\``,
      "",
      `This explains **why** the _parser_ changed, with a [link](https://example.com/docs/${k}) and \`code\`. See ~/proj/src; it took ~5ms.`,
      "",
      "- Top level item with **bold** text",
      "  - Second level, see `fn parse()`",
      "    - Third level with a [ref](https://github.com/org/repo/pull/12)",
      "      - Fourth level: *emphasis* and `code`",
      "    - Back to third",
      "1. Ordered one",
      "   1. nested ordered",
      "",
      "> Note: a quote with **bold** and a nested",
      "> > quote inside it",
      "",
      "| Column | Type | Notes |",
      "|---|:---:|---:|",
      ...Array.from({ length: 8 }, (_, r) => `| field_${r} | \`u${8 * (r + 1)}\` | a *note* on row ${r} |`),
      "",
      "```rust",
      ...Array.from({ length: 25 }, (_, l) => `    let v_${l} = compute(&input[${l}..], Options { depth: ${l}, ..Default::default() })?;`),
      "```",
      "",
    ].join("\n");
  const grow = (kb: number, part: (k: number) => string, head = "") => {
    let s = head;
    for (let k = 0; s.length < kb * 1000; k++) s += part(k);
    return s;
  };

  it("renders ordinary long answers as markdown, fast", () => {
    const docs: [string, string, string[]][] = [
      ["doc 30 KB", grow(30, section, "# Report\n\n"), ["<h2>", "<table>", "<blockquote>"]],
      ["doc 60 KB", grow(60, section, "# Report\n\n"), ["<h2>", "<table>", "<ol>"]],
      ["doc 95 KB", grow(95, section, "# Report\n\n"), ["<h2>", "<table>"]],
      ["4-deep list", grow(60, (k) => `- item ${k} \`c\`\n  - sub ${k}\n    - subsub [l](https://a.b/${k})\n      - leaf *${k}*\n`), ["<ul>\n<li>leaf"]],
      ["table", grow(60, (k) => `| ${k} | ${k % 4 ? "v" : "**v**"} | \`x_${k}\` |\n`, "| a | b | c |\n|---|---|---|\n"), ["<td>"]],
      ["code", grow(60, (k) => `${"  ".repeat(k % 6)}const x${k} = await call(a, { c: [${k}] }); // ${k}\n`, "Here:\n\n```ts\n") + "```\n", []],
      ["prose", grow(60, (k) => `Paragraph ${k}: the **result** of \`step_${k}\` is _fine_, see [docs](https://example.com/${k}).\n\n`), ["<strong>"]],
    ];
    for (const [name, text, tags] of docs) {
      expect(markdownRisk(text), name).toBeNull();
      const t0 = performance.now();
      // 5–30 ms measured in Node and JavaScriptCore on the dev Mac; a shared CI
      // runner (Windows, parallel workers) gets room, so the check stays about
      // "far from the budget", not about this machine's speed
      const { html, blocks } = withBudget(() => renderRaw(text), 8 * renderBudget(text.length));
      expect(performance.now() - t0, name).toBeLessThan(8 * renderBudget(text.length));
      for (const tag of tags) expect(html, name).toContain(tag);
      if (name.startsWith("doc") || name === "code") expect(blocks.length, name).toBeGreaterThan(0);
    }
  });
});

describe("container depth and link runs", () => {
  it("counts quotes and list markers at a line's start, not rules", () => {
    expect(containerDepthOf("> > - 1. + * x", 40)).toBe(6);
    expect(containerDepthOf(">>>>>>> main", 40)).toBe(7);
    expect(containerDepthOf("-\t-\t1)\tx", 40)).toBe(3);
    // a marker needs a space or tab after it; ten digits are not one
    expect(containerDepthOf("-x - y", 40)).toBe(0);
    expect(containerDepthOf("1234567890. x", 40)).toBe(0);
    expect(containerDepthOf("2026. x", 40)).toBe(1);
    // `- - -` and `* * *` are rules, also inside a list or a quote
    expect(containerDepthOf("- - - - - - - - - - - -", 40)).toBe(0);
    expect(containerDepthOf("> - * * * *", 40)).toBe(2);
    expect(containerDepthOf("- - - x", 40)).toBe(3);
    // stops counting once past the limit
    expect(containerDepthOf("- ".repeat(50000) + "x", 8)).toBe(9);
  });

  it("bounds a line's depth by its indentation, a tab as 4 columns", () => {
    const at = (line: string, above = 0) => {
      const { markers, cols } = containerPrefix(line, 40);
      return nestingOf(markers, cols, above);
    };
    expect(at("- x")).toBe(1);
    expect(at("* * * * * * * * x")).toBe(8);
    expect(at("    - sub")).toBe(3);
    // the stair's line k: 4k tabs (16k columns) under 8 markers a line
    expect(at("\t".repeat(4 * 10) + "- ".repeat(8) + "x")).toBe(8 + 80);
    expect(containerPrefix("\t\t- \tx", 40)).toMatchObject({ markers: 1, lists: 1, cols: 13, end: 5, tabs: 3 });
    // a lazy line (no blank line before it) sits as deep as the line above
    expect(at("y", 12)).toBe(12);
  });

  it("charges what the href gives back and an image's second try", () => {
    const nbsp = (n: number) => linkWork("[a](b" + "\u00a0".repeat(n));
    // the `\s*` after the href reads the rest of the run from each place
    expect(nbsp(4000)).toBeGreaterThan(4000 * 4000);
    expect(nbsp(4000) / nbsp(1000)).toBeGreaterThan(12);
    // a title reads on ~20 times runWork's unit, an image is tried twice
    const titles = linkWork("[a](" + "(".repeat(100));
    expect(titles).toBeGreaterThan(20 * 100 * 50);
    expect(linkWork("![a](" + "(".repeat(100))).toBe(2 * titles);
  });

  it("caps the whitespace after a `](`, wherever it comes from", () => {
    for (const ws of [" ", "\t", "\n", "\u00a0", "\u3000", "\u2003", "\ufeff", "\u2028"]) {
      expect(linkWork("[a](" + ws.repeat(LINK_SPACE_RUN) + "x)"), JSON.stringify(ws)).toBeGreaterThan(0);
      expect(linkWork("[a](" + ws.repeat(LINK_SPACE_RUN + 1) + "x)"), JSON.stringify(ws)).toBe(-1);
    }
    // a title only reads to its closer; one with none reads to the end
    expect(linkWork("[a](b(c)d) " + "x".repeat(10000))).toBeLessThan(100);
    expect(linkWork("[a](b(c " + "x".repeat(10000))).toBeGreaterThan(10000);
    expect(linkWork("no links here")).toBe(0);
  });
});

describe("marked's masks", () => {
  const inline = Lexer.rules.inline.gfm as unknown as Record<string, RegExp>;
  const rules = { punct: inline.anyPunctuation, skip: inline.blockSkip, reflink: inline.reflinkSearch };

  /** marked 15's own masking loops (Lexer.inlineTokens), as written there */
  const markedMask = (src: string, links: Record<string, unknown>) => {
    let maskedSrc = src;
    let match: RegExpExecArray | null;
    const labels = Object.keys(links);
    if (labels.length > 0) {
      while ((match = rules.reflink.exec(maskedSrc)) != null) {
        if (labels.includes(match[0].slice(match[0].lastIndexOf("[") + 1, -1))) {
          maskedSrc = maskedSrc.slice(0, match.index) + "[" + "a".repeat(match[0].length - 2) + "]" + maskedSrc.slice(rules.reflink.lastIndex);
        }
      }
    }
    while ((match = rules.punct.exec(maskedSrc)) != null) {
      maskedSrc = maskedSrc.slice(0, match.index) + "++" + maskedSrc.slice(rules.punct.lastIndex);
    }
    while ((match = rules.skip.exec(maskedSrc)) != null) {
      maskedSrc = maskedSrc.slice(0, match.index) + "[" + "a".repeat(match[0].length - 2) + "]" + maskedSrc.slice(rules.skip.lastIndex);
    }
    return maskedSrc;
  };

  it("masks exactly like marked's loops", () => {
    const parts = [
      "a", " ", "\n", "\\", "\\!", "\\*", "\\\\", "\\😀", "\\©", "😀", "见", "`", "``", "<a>", "<", ">", "[", "]", "(", ")",
      "[x]", "[y]", "[x][y]", "[a](b)", "[a](b(c))", "*", "_", "~", "\\(", "\\)", "\\[", "\\`", "\\<",
    ];
    let seed = 3;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    for (let i = 0; i < 5000; i++) {
      let text = "";
      for (let n = 1 + rnd(30); n > 0; n--) text += parts[rnd(parts.length)];
      const links = rnd(2) ? { x: {}, z: {} } : {};
      expect(maskText(text, links, rules), JSON.stringify(text)).toBe(markedMask(text, links));
    }
  });

  it("lexes inline text exactly like marked", () => {
    const parts = ["a ", "\\!", "\\😀", "😀", "见", "`c`", "<b>", "[x]", "[l](u)", "*", "**", "_", "~~", " ", "\n", "[x]: y\n\n"];
    let seed = 5;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    for (let i = 0; i < 3000; i++) {
      let text = "";
      for (let n = 1 + rnd(30); n > 0; n--) text += parts[rnd(parts.length)];
      expect(JSON.stringify(lexer().lex(text)), JSON.stringify(text)).toBe(JSON.stringify(new Lexer({ gfm: true }).lex(text)));
    }
  });

  it("masks a text once, not once per escape, tag, code span or link", () => {
    // marked rebuilt the whole string at each: 100 KB of `\!` after one
    // character outside Latin-1 took 1.1 s in Node
    // (the link tokenizers strip escapes from an href with the same rule:
    // those calls are on the href only)
    const { inline: ours } = lexer().tokenizer.rules;
    const watched = [ours.anyPunctuation, ours.blockSkip, ours.reflinkSearch];
    const execs = watched.map((r) => r.exec);
    let runs = 0;
    watched.forEach((r, i) => {
      r.exec = function (this: RegExp, s: string) {
        if (s.length > 1000) runs++;
        return execs[i].call(this, s);
      };
    });
    try {
      const { html } = renderRaw("[x]: https://a.b\n\n见 *a " + "\\! <a> `c` [l](u) [x] ".repeat(2000) + "a*");
      expect(runs).toBeLessThan(20);
      expect(html).toContain("<em>");
    } finally {
      watched.forEach((r, i) => (r.exec = execs[i]));
    }
  });
});

describe("link definitions", () => {
  it("are listed once per message, not at every inline pass", () => {
    // marked's inlineTokens ran Object.keys over them for each paragraph,
    // cell, link text and emphasis span (3,000 definitions and 25,000
    // paragraphs: 3.2 s in Node, 3.9 s in JavaScriptCore)
    const defs = Array.from({ length: 500 }, (_, i) => `[d${i}]: https://a.b/${i}\n`).join("");
    const text = defs + "\n" + "see [d7] and *[d9]* and [x](y)\n\n".repeat(400);
    const keys = Object.keys;
    let listed = 0;
    Object.keys = ((o: object) => {
      const out = keys(o);
      if (out.length >= 500) listed++;
      return out;
    }) as typeof Object.keys;
    let html: string;
    try {
      html = renderRaw(text).html;
    } finally {
      Object.keys = keys;
    }
    expect(listed).toBeLessThan(3);
    // reference links still resolve, in emphasis too
    expect(html).toContain('<a href="https://a.b/7">d7</a>');
    expect(html).toContain('<em><a href="https://a.b/9">d9</a></em>');
    expect(risk(text)).toBeNull();
  });
});

describe("the url rule's head check", () => {
  // marked's own GFM rule, the RegExp every Marked instance shares
  const rule = Lexer.rules.inline.gfm.url;

  it("says yes exactly where marked's rule matches", () => {
    const cases = [
      "www.a", "www.", "www. x", "www.-", "wwww.a", "WWW.EXAMPLE.COM", "https://", "https://a", "Https://A",
      "http://-", "ftp://x", "ftp:/x", "a@b.co", "a@b", "a@b.", "a@b.c-", "a@b.co_", "a@b.co-", "a@b.c.d",
      "a.b+c@d-e.f_g.h", "@b.co", "x", "", " www.a", "a b@c.d", "a@b_c.d", "a@-.d", "a@b..c",
    ];
    // and random strings over the characters that matter
    const abc = "aw.:/@-_+hftpsWB1 !";
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    for (let i = 0; i < 20000; i++) {
      let s = "";
      for (let n = 1 + rnd(14); n > 0; n--) s += abc[rnd(abc.length)];
      cases.push(rnd(3) ? s : (rnd(2) ? "www." : "a@b.") + s);
    }
    for (const s of cases) expect(urlStartsHere(s), JSON.stringify(s)).toBe(rule.exec(s) !== null);
  });

  it("keeps marked's rule off the text that can't start a link", () => {
    // JavaScriptCore scans the whole rest of the paragraph on every miss
    // of that rule: 100 KB of `a! ` took about 8 s in the macOS webview's engine
    // (the copy of it this module's lexer runs: see "block and inline rules")
    const rule = (markedLexer() as unknown as { tokenizer: { rules: { inline: { url: RegExp } } } }).tokenizer.rules.inline.url;
    const exec = rule.exec;
    let runs = 0;
    rule.exec = function (this: RegExp, s: string) {
      runs++;
      return exec.call(this, s);
    };
    try {
      renderRaw("a! ".repeat(2000) + "and a@b, then www. done");
      expect(runs).toBe(0);
      const { html } = renderRaw("see www.example.com, https://a.b/c) or a.b@c.de.");
      expect(runs).toBe(3);
      expect(html).toContain('<a href="http://www.example.com">www.example.com</a>');
      expect(html).toContain('<a href="https://a.b/c">https://a.b/c</a>');
      expect(html).toContain('<a href="mailto:a.b@c.de">a.b@c.de</a>');
    } finally {
      rule.exec = exec;
    }
  });
});

describe("the strikethrough rule's closer check", () => {
  // marked's own GFM rule
  const rule = Lexer.rules.inline.gfm.del;
  const parts = ["~", "~~", "~~~", "a", " ", "\n", "\\", "\\~", "\\\\", "/", "见", "*", "`"];

  it("says no only where marked's rule can't match", () => {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    let matched = 0;
    let skipped = 0;
    for (let i = 0; i < 4000; i++) {
      let text = "";
      for (let n = 1 + rnd(24); n > 0; n--) text += parts[rnd(parts.length)];
      const last = [lastDelCloser(text, 1), lastDelCloser(text, 2)];
      for (let at = 0; at < text.length; at++) {
        if (text[at] !== "~") continue;
        const size = text[at + 1] === "~" ? 2 : 1;
        const hit = rule.exec(text.slice(at)) !== null;
        if (hit) matched++;
        if (last[size - 1] > at + size) continue;
        skipped++;
        expect(hit, JSON.stringify([text, at])).toBe(false);
      }
    }
    // both happened, many times
    expect(matched).toBeGreaterThan(1000);
    expect(skipped).toBeGreaterThan(1000);
  });

  it("lexes text with tildes exactly like marked", () => {
    let seed = 13;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    for (let i = 0; i < 3000; i++) {
      let text = "";
      for (let n = 1 + rnd(30); n > 0; n--) text += parts[rnd(parts.length)];
      expect(JSON.stringify(markedLexer().lex(text)), JSON.stringify(text)).toBe(JSON.stringify(new Lexer({ gfm: true }).lex(text)));
    }
  });

  it("keeps marked's rule off openers nothing after them can close", () => {
    // each `~` before a non-space read on to the end of its paragraph:
    // `~/p ` × 2,000 (8 KB) took 60 ms in WKWebView
    const ours = (markedLexer() as unknown as { tokenizer: { rules: { inline: { del: RegExp } } } }).tokenizer.rules.inline.del;
    const exec = ours.exec;
    let read = 0;
    ours.exec = function (this: RegExp, s: string) {
      read += s.length;
      return exec.call(this, s);
    };
    try {
      // 32 KB, 2,700 openers: 43 million characters read before
      const paths = "See ~/p and ~/proj/a.rs, took ~5ms. ".repeat(900);
      renderRaw(paths, Infinity);
      expect(read).toBe(0);
      // and the guard doesn't count them (it did: "scan")
      expect(risk(paths)).toBeNull();
      expect(risk("~/p ".repeat(2900) + "x\n".repeat(30_000))).toBeNull();
      // a real strikethrough still is one
      expect(renderRaw("a ~~b~~ and ~c~ d").html).toBe("<p>a <del>b</del> and <del>c</del> d</p>\n");
      expect(read).toBeGreaterThan(0);
    } finally {
      ours.exec = exec;
    }
  });
});

describe("plainPreview", () => {
  it("drops table separator rows and markup", () => {
    expect(plainPreview("| a | b |\n|---|:-:|\n| 1 | 2 |")).toBe("a b 1 2");
    expect(plainPreview("**Hi** [docs](https://x) ```\ncode\n```")).toBe("Hi docs");
  });

  it("stays fast on long runs of spaces (the old pattern was cubic)", () => {
    const t0 = performance.now();
    plainPreview(" ".repeat(20000) + "x\n" + "- ".repeat(20000));
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

/** this module's lexer, with the rules it runs */
const lexer = () =>
  markedLexer() as unknown as {
    lex(src: string): unknown;
    tokenizer: { rules: { block: Record<string, RegExp>; inline: Record<string, RegExp> } };
  };

describe("marked's block pass", () => {
  it("tries an anchored rule at the start only", () => {
    // JavaScriptCore read the whole rest of the message on a miss of `^…`:
    // "a\n\n" × 32,000 took 38 s there, 99 KB of `[0]:x` definitions 7 s
    const { block, inline } = lexer().tokenizer.rules;
    let anchored = 0;
    for (const [name, rule] of [...Object.entries(block), ...Object.entries(inline)]) {
      if (!(rule instanceof RegExp) || rule.global || !rule.source.startsWith("^")) continue;
      anchored++;
      expect(rule.sticky, name).toBe(true);
    }
    expect(anchored).toBeGreaterThan(20);
    // marked reuses the object: a match must not leave it further on
    expect(block.hr.exec("---\n")).not.toBeNull();
    expect(block.hr.exec("***\n")).not.toBeNull();
    expect(block.hr.exec("x\n---\n")).toBeNull();
    expect(inline.escape.test("\\*")).toBe(true);
    expect(inline.escape.test("\\*")).toBe(true);
  });

  it("lexes exactly like marked", () => {
    const parts = [
      "a", "b ", " ", "\n", "\n", "\n", "=", "==", "-", "- ", "* ", "1. ", "2) ", "  ", "    ", "# ", "> ", "```",
      "~~~", "<div>", "<pre", "<!--", "-->", "|", "|-|", "---", "===", "\t", "\u2028", "[x]: y", "*", "_", "~", "+ ",
      "-- -", "| a | b |\n", "|---|---|\n", "a | b\n", "-|-\n", ":-:", "\\|", "`|`", "x|y|z\n", "-|-|-\n",
    ];
    let seed = 1;
    const rnd = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const texts = [
      "- Foo\n  bar\n  ---\n  baz", "a\nb\n===\n", "a\n-- -\nb\n---", "| a | b |\n|---|---|\n| 1 | 2 |",
      "-| a |\n-\n-| a |\n-", "a|b\n-|-\nc|d\n\nx", "> a\n> ===", "- a\n  # h\n  ===",
    ];
    for (let i = 0; i < 6000; i++) {
      let text = "";
      for (let n = 1 + rnd(40); n > 0; n--) text += parts[rnd(parts.length)];
      texts.push(text);
    }
    let setext = 0;
    let tables = 0;
    for (const text of texts) {
      const ours = JSON.stringify(lexer().lex(text));
      expect(ours, JSON.stringify(text)).toBe(JSON.stringify(new Lexer({ gfm: true }).lex(text)));
      setext += ours.split('"type":"heading"').length - 1;
      tables += ours.split('"type":"table"').length - 1;
    }
    // the shortcuts below were taken and skipped both
    expect(setext).toBeGreaterThan(300);
    expect(tables).toBeGreaterThan(100);
  });

  it("doesn't read the rest of the text at every line", () => {
    // the setext rule read on to the end of the paragraph at each line of a
    // list item (159 s in JavaScriptCore), and a table turned down by its
    // first two lines still took every line after them as rows (9.6 s)
    const { block } = lexer().tokenizer.rules;
    const watched = [block.lheading, block.table];
    const execs = watched.map((r) => r.exec);
    let read = 0;
    watched.forEach((r, i) => {
      r.exec = function (this: RegExp, src: string) {
        read += src.length;
        return execs[i].call(this, src);
      };
    });
    try {
      for (const text of [
        "- a\n" + "  b\n".repeat(3000),
        "- a\n" + "b\n".repeat(3000),
        "- a\n" + "  b\n".repeat(3000) + "  # h\n  ===\n",
        "a\n-- -\n".repeat(RULES),
        "\n-| a |\n-".repeat(2000),
      ]) {
        read = 0;
        renderRaw(text);
        expect(read, JSON.stringify(text.slice(0, 12))).toBeLessThan(4 * text.length);
      }
    } finally {
      watched.forEach((r, i) => (r.exec = execs[i]));
    }
  });
});

