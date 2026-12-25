// Texts for run.mjs: ordinary long answers, which must render as markdown, and
// shapes that cost the webview's parser, DOMPurify or the code blocks far more
// than their size (seconds each in WKWebView before the 2026-12-02 caps).

const wideTable = (n: number, m: number) => "|a".repeat(n) + "|\n" + "|-".repeat(n) + "|\n" + "a\n".repeat(m);
const fit = (motif: string) => motif.repeat(Math.floor(99_000 / motif.length));
const grow = (kb: number, part: (k: number) => string, head = "") => {
  let s = head;
  for (let k = 0; s.length < kb * 1000; k++) s += part(k);
  return s;
};
// the same answer as src/markdown-guard.test.ts "renders ordinary long answers"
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

// a Dependabot pull request's body: release notes per version, then commits
const dependabot = (releases: number) => {
  const li = (k: number) =>
    `<li><a href="https://github.com/org/lib/pull/${k}">#${k}</a> Fix the parser on <code>edge_${k}</code> by <a href="https://github.com/user${k}"><code>@user${k}</code></a></li>`;
  const notes = Array.from(
    { length: releases },
    (_, r) => `<h2>v2.${releases - r}.0</h2>\n<h3>What's Changed</h3>\n<ul>\n${Array.from({ length: 20 }, (_, k) => li(r * 20 + k)).join("\n")}\n</ul>\n<p><strong>Full Changelog</strong>: <a href="https://github.com/org/lib/compare/v2.${r}.0...v2.${r + 1}.0">compare</a></p>`,
  ).join("\n");
  const commits = Array.from(
    { length: 4 * releases },
    (_, k) => `<li><a href="https://github.com/org/lib/commit/${(k * 7919).toString(16).padStart(7, "0")}"><code>${(k * 7919).toString(16).padStart(7, "0")}</code></a> Merge pull request <a href="https://redirect.github.com/org/lib/issues/${k}">#${k}</a></li>`,
  ).join("\n");
  return `Bumps [lib](https://github.com/org/lib) from 1.0.0 to 2.${releases}.0.\n<details>\n<summary>Release notes</summary>\n<p><em>Sourced from <a href="https://github.com/org/lib/releases">lib's releases</a>.</em></p>\n<blockquote>\n${notes}\n</blockquote>\n</details>\n<details>\n<summary>Commits</summary>\n<ul>\n${commits}\n</ul>\n</details>\n<br />\n\n[![compatibility](https://example.com/badge.svg)](https://example.com)\n\nDependabot will resolve any conflicts with this PR as long as you don't alter it yourself.\n`;
};
// a shortcuts table, `<kbd>` in every row
const kbdTable = (rows: number) =>
  "| Keys | Action |\n|---|---|\n" +
  Array.from({ length: rows }, (_, k) => `| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>${String.fromCharCode(65 + (k % 26))}</kbd> | Action number ${k} |`).join("\n") +
  "\n";
// a guide whose every section uses <kbd>, <details> and <br>
const guide = (k: number) =>
  `## ${k}. Open the panel\n\nPress <kbd>Ctrl</kbd>+<kbd>${k % 10}</kbd>, then pick a file.<br>The panel opens on the right.\n\n<details>\n<summary>Why?</summary>\n\nSo the editor keeps its width. See [the docs](https://example.com/${k}).\n\n</details>\n\n`;
// a README: a centred header of badges, a contributors grid, then markdown
const readme = () => {
  const cell = (k: number) =>
    `<td align="center"><a href="https://github.com/u${k}"><img src="https://avatars.example.com/u/${k}?v=4" width="100px;" alt=""/><br /><sub><b>Person ${k}</b></sub></a><br /><a href="#code-u${k}" title="Code">💻</a></td>`;
  const grid = Array.from({ length: 20 }, (_, r) => `  <tr>\n${Array.from({ length: 7 }, (_, c) => "    " + cell(r * 7 + c)).join("\n")}\n  </tr>`).join("\n");
  return `<p align="center">\n  <img src="https://example.com/logo.png" width="120" alt="logo">\n</p>\n<h1 align="center">Project</h1>\n<p align="center">\n${Array.from({ length: 8 }, (_, k) => `  <a href="https://example.com/b${k}"><img src="https://img.shields.io/badge/b-${k}-green" alt="badge"></a>`).join("\n")}\n</p>\n\n## Install\n\n\`\`\`sh\nnpm i project\n\`\`\`\n\n## Contributors\n\n<table>\n  <tbody>\n${grid}\n  </tbody>\n</table>\n\n${grow(20, section)}`;
};

export const ordinary: [string, string][] = [
  ["doc 30 KB", grow(30, section, "# Report\n\n")],
  ["doc 60 KB", grow(60, section, "# Report\n\n")],
  ["doc 95 KB", grow(95, section, "# Report\n\n")],
  ["4-deep list 60 KB", grow(60, (k) => `- item ${k} \`c\`\n  - sub ${k}\n    - subsub [l](https://a.b/${k})\n      - leaf *${k}*\n`)],
  ["table 60 KB", grow(60, (k) => `| ${k} | ${k % 4 ? "v" : "**v**"} | \`x_${k}\` |\n`, "| a | b | c |\n|---|---|---|\n")],
  // the costliest ordinary shapes per character (most of it DOMPurify)
  ["4-deep list 95 KB", grow(95, (k) => `- item ${k} \`c\`\n  - sub ${k}\n    - subsub [l](https://a.b/${k})\n      - leaf *${k}*\n`)],
  ["table 95 KB", grow(95, (k) => `| ${k} | ${k % 4 ? "v" : "**v**"} | \`x_${k}\` |\n`, "| a | b | c |\n|---|---|---|\n")],
  ["5-column table 95 KB", grow(95, (k) => `| ${k} | ok | yes | \`f${k}\` | n |\n`, "| a | b | c | d | e |\n|---|---|---|---|---|\n")],
  ["generics and JSX 95 KB", grow(95, (k) => `Step ${k}: returns Option<T> and <Foo /> here, <kbd>Ctrl</kbd>.\n\n`)],
  ["code 60 KB", grow(60, (k) => `${"  ".repeat(k % 6)}const x${k} = await call(a, { c: [${k}] }); // ${k}\n`, "Here:\n\n```ts\n") + "```\n"],
  ["prose 60 KB", grow(60, (k) => `Paragraph ${k}: the **result** of \`step_${k}\` is _fine_, see [docs](https://example.com/${k}).\n\n`)],
  ["paths with ~ 32 KB", "See ~/p and ~/proj/a.rs, took ~5ms. ".repeat(900)],
  ["details and br", ("<details><summary>Step</summary>\n\nText with a<br>break.\n\n</details>\n\n").repeat(60)],
  // HTML-heavy markdown (pull-request bodies, READMEs, guides): a cap of 500
  // `<` of any kind turned each of these into literal tags
  ["Dependabot body 21 KB", dependabot(5)],
  ["Dependabot body 80 KB", dependabot(19)],
  ["150-row <kbd> table", kbdTable(150)],
  ["<kbd> table 95 KB", kbdTable(1300)],
  ["guide with <kbd>, <details>, <br> 60 KB", grow(60, guide)],
  ["README with an HTML header and grid", readme()],
  // an element left open before a long list: its items' parent is the list,
  // so they count as one block (the first count made each of these plain)
  ...["<Provider store={store}>", "Click the <button> element to submit.", "<sub>", '<a name="top">'].map((head): [string, string] => [
    `unclosed ${head} before 1,200 items`,
    `${head}\n\n${"- item with `code` and a [link](https://example.com)\n".repeat(1200)}`,
  ]),
  // a stray `<b>` in a paragraph: the `\n` after each block's end opens it
  // again around every later block, so they count (RAW_HTML_WRAPPED)
  ["unclosed <b> in a paragraph, then 1,500 items and 2,000 paragraphs", `Use <b>bold here.\n\n${"- item\n".repeat(1500)}\n${"a\n\n".repeat(2000)}`],
  ["unclosed <b> in a paragraph, then 3,999 paragraphs", `Use <b>bold here.\n\n${"a\n\n".repeat(3999)}`],
  // "subdirectory" turned on the strict cut, and the tokenizer's state is
  // lost after a raw `<svg>`: the svg and every later tag showed as text
  [
    "subdirectory reply with an <svg>, <kbd> and <details>",
    `Move the files into a subdirectory so the build picks them up.\n\n<div align="center"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg></div>\n\nPress <kbd>Ctrl</kbd>+<kbd>B</kbd> to build, then <b>restart</b>.\n\n<details>\n<summary>Logs</summary>\n\nNothing unusual.\n\n</details>\n\n${grow(20, section)}`,
  ],
  // a variable named `dir` in a fenced block turned on the strict cut too,
  // though a code block's text never reaches the html
  [
    "fenced `dir =` reply with an <svg>, <kbd> and <details>",
    `Set the folder:\n\n\`\`\`python\ndir = Path("build")\ndir.mkdir(exist_ok=True)\n\`\`\`\n\n<div align="center"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg></div>\n\nPress <kbd>Ctrl</kbd>+<kbd>B</kbd> to build, then <b>restart</b>.\n\n<details>\n<summary>Logs</summary>\n\nNothing unusual.\n\n</details>\n\n${grow(20, section)}`,
  ],
  // the tags in a closed comment opened 17 elements in the model, which cut
  // the message at the comment
  [
    "README with a commented-out badge row",
    `<!--\n<p align="center">\n${Array.from({ length: 17 }, (_, k) => `  <a href="https://example.com/b${k}"><img src="https://img.shields.io/badge/b-${k}-green" alt="badge"></a>`).join("\n")}\n</p>\n-->\n\n# Project\n\nInstall with <kbd>npm i project</kbd>.\n\n<details>\n<summary>Build from source</summary>\n\nRun it.\n\n</details>\n\n${grow(20, section)}`,
  ],
];

export const hostile: [string, string][] = [
  // the agent's raw HTML
  ["8,000 comment blocks", "<!-- a -->\n\n".repeat(8000)],
  ["11,000 inline comments", "a<!---->".repeat(11_000)],
  ["33,000 unknown <x>", "<x>".repeat(33_000)],
  ["7,000 <details open>", "<details open>".repeat(7000)],
  ["14,000 unclosed <div>", "<div>\n\n".repeat(14_000)],
  ["33,000 <q>", "<q>".repeat(33_000)],
  ["500 <b> around 95 KB", "<b>".repeat(500) + "lorem ipsum dolor sit amet ".repeat(3600)],
  // tags the parser ignores outside a table, or whose end stops at a special
  // element: an earlier model let `</td>` close the 15 quotes after `<td>`
  // (436 nested quotes in the browser, 420-455 ms to insert)
  ...(["blockquote", "ol", "fieldset"] as const).map((tag): [string, string] => [
    `<td> + 15 <${tag}> + </td>, 13,000 paragraphs`,
    `${("<td>" + `<${tag}>`.repeat(15) + "</td>\n").repeat(29)}\n${"a\n\n".repeat(13_000)}`,
  ]),
  ["<td> + 15 <blockquote>, words", `${("<td>" + "<blockquote>".repeat(15) + "</td>\n").repeat(29)}\n${"lorem ipsum dolor\n\n".repeat(4800)}`],
  ...(["noscript", "option", "form", "tr", "body"] as const).map((tag): [string, string] => [
    `<${tag}> + 15 <div> + </${tag}>`,
    `${(`<${tag}>` + "<div>".repeat(15) + `</${tag}>\n\n`).repeat(29)}${"a\n\n".repeat(13_000)}`,
  ]),
  // a `<table>` in a table ends it: a model that kept the outer one open
  // let `</td>` pop the quotes after each `<td>` (481 deep, 220-228 ms)
  ...(["blockquote", "ol", "div"] as const).map((tag): [string, string] => [
    `<table><table></table> + <td> + 12 <${tag}> + </td>, 13,000 paragraphs`,
    `<table><table></table>\n${("<td>" + `<${tag}>`.repeat(12) + "</td>\n").repeat(40)}\n${"para\n\n".repeat(13_000)}`,
  ]),
  // raw blocks in an inline element left open (428-433 ms for `<p>a` lines,
  // 69-72 without the `<span>`)
  ...(["span", "b", "a"] as const).map((tag): [string, string] => [`<${tag}> then 99 KB of <p>a lines`, `<${tag}>\n${"<p>a\n".repeat(19_800)}`]),
  // as many blocks in a `<span>` as RAW_HTML_WRAPPED lets pass, then the
  // rest of 32,000 paragraphs outside it
  // a formatting element a block's end closed: marked's `\n` after the end
  // opens it again around every later block (1.0 s to insert at 32,000
  // paragraphs, 0.12 s without it), in one html block the same
  ...(
    [
      ["<b> in a paragraph", "Use <b>bold here."],
      ["<a href> in a paragraph", 'See <a href="https://e.com">the docs.'],
      ["<i> in a list item", "- see <i>this"],
      ["<b> in a heading", "## Title <b>x"],
    ] as const
  ).map(([where, head]): [string, string] => [`unclosed ${where}, then 32,000 paragraphs`, `${head}\n\n${"a\n\n".repeat(32_000)}`]),
  ["unclosed <b> in a paragraph, then 1,500 items and 20,000 paragraphs", `Use <b>bold\n\n${"- item\n".repeat(1500)}\n${"a\n\n".repeat(20_000)}`],
  ["<p><b>x</p> then 19,000 <p>a lines", `<p><b>x</p>\n${"<p>a\n".repeat(19_000)}`],
  ["4,000 paragraphs in a <span>, then 28,000", `<span>\n\n${"a\n\n".repeat(3999)}</span>\n\n${"a\n\n".repeat(28_000)}`],
  // once raw HTML is cut each later raw block is a paragraph of text, in the
  // `<span>` or the cut run of `<i>` (260-334 ms to insert at 15,000 before
  // those paragraphs counted, 56 without the `<span>`)
  ["<span>, <bdi>, then 15,000 <i> blocks", `<span>\n\n<bdi>\n\n${"<i>\n\n".repeat(15_000)}`],
  ["<span>, then 15,000 <i> blocks (the depth cap)", `<span>\n\n${"<i>\n\n".repeat(15_000)}`],
  // tags in closed comments open nothing; each comment counts once
  ["1,500 comments of 17 <a>", `<!-- ${"<a>".repeat(17)} -->\n\n`.repeat(1500)],
  ["unclosed comment of 33,000 <a>", "<!--" + "<a>".repeat(33_000)],
  // `dir=auto` from a link reference definition in a message with a code
  // block (10.1 s before definitions counted, 128 ms cut), or escaped as
  // `dir\=` in a link's address, lands on the agent's open `<div title="`
  ["code block, a dir=auto definition, <div title=\", 24,000 paragraphs", `\`\`\`\nx\n\`\`\`\n\n[r]: <https://x/ dir=auto y>\n\n<div title="\n\n[a][r]\n\n${"a\n\n".repeat(24_000)}`],
  ["code block in an item, a dir=auto definition, <div title=\", 24,000 paragraphs", `- \`\`\`\n  x\n  \`\`\`\n\n  [r]: <https://x/ dir=auto y>\n\n<div title="\n\n[a][r]\n\n${"a\n\n".repeat(24_000)}`],
  ["<div title=\", a link to dir\\=auto, 24,000 paragraphs", `<div title="\n\n[a](<https://x/ dir\\=auto y>)\n\n${"a\n\n".repeat(24_000)}`],
  // one element the sanitizer removes (keeping its content) left open before
  // 13,000 paragraphs: DOMPurify moved them out in squared time (1.5 s)
  ...(["x", "form", "label"] as const).map((tag): [string, string] => [`<${tag}> before 13,000 paragraphs`, `<${tag}>\n\n${"a\n\n".repeat(13_000)}`]),
  // the elements the sanitizer keeps pass uncounted: as many as fit
  ["14,000 <b></b>", "<b></b>".repeat(14_000)],
  ["14,000 <b></b> in 48 quotes", "> ".repeat(48) + "<b></b>".repeat(14_000)],
  ["24,000 <br>", "<br>".repeat(24_000)],
  ["2,300 <details>", "<details><summary>a</summary>b</details>".repeat(2300)],
  ["4,000 <ruby>", "<ruby>a<rt>b</rt></ruby>".repeat(4000)],
  ["4,000 <bdo dir=rtl>", '<bdo dir="rtl">ab</bdo> '.repeat(4000)],
  ["7,000 <sup>", "a<sup>2</sup> ".repeat(7000)],
  ["6,000 <dt><dd>", "<dl>" + "<dt>a<dd>b".repeat(6000)],
  ["3,000 <a href>", '<a href="https://e.com/a">x</a> '.repeat(3000)],
  ["20,000 raw <li> in <ol>", "<ol>" + "<li>a".repeat(20_000)],
  ["24,000 raw <hr>", "<hr>".repeat(24_000)],
  ["raw table, 4,000 colspan=1000 cells", "<table><tr>" + '<td colspan="1000">a'.repeat(4000)],
  ["raw table, 8,000 rows", "<table>" + "<tr><td>a".repeat(8000)],
  // marked's own output
  ["12,400 empty fences", "```\n```\n".repeat(12_400)],
  ["50 x 999 table", wideTable(50, 999)],
  ["5,000 small tables", "| a |\n|---|\n| b |\n\n".repeat(5000)],
  ["8-deep list lines", ("* ".repeat(8) + "x\n").repeat(5500)],
  ["24,000 list items", "- a\n".repeat(24_000)],
  ["19,000 rules", "---\n\n".repeat(19_000)],
  ["32,000 paragraphs", "a\n\n".repeat(32_000)],
  ["24,000 reference links", "[x]: https://e.com/a\n\n" + "[x] ".repeat(24_000)],
  // the reviewers' quote payloads (marked's lexer)
  ["quotes >> a / b", ">> a\nb\n".repeat(14_000)],
  ["quotes > > / x", "> >\nx\n".repeat(16_000)],
  ["quotes > - a / b", "> - a\nb\n".repeat(12_000)],
  ["quotes >> a / b, fenced", fit(">> a\nb\n").slice(0, 98_000) + "\n\n```\nx\n```\n"],
  ["lazy lines under 8 lists", "- ".repeat(8) + "x\n" + "y\n".repeat(30_000)],
  ["~ before 95 KB of words", "~a ".repeat(20) + "b ".repeat(47_900)],
];

// texts in many quotes or lists: the chat indents six levels and no more
// (styles.css), so the text inside keeps its width (40 nested lists left it
// none: a character per line, 6.7 s to lay out 99 KB in Edge)
const cjk = "[见".repeat(33_000);
const lists = (n: number, body: string) => Array.from({ length: n }, (_, i) => "  ".repeat(i) + "- x").join("\n") + "\n" + "  ".repeat(n) + body;
export const nested: [string, string][] = [
  ["99 KB of [见", cjk],
  ["99 KB of [见 in 6 quotes", "> ".repeat(6) + cjk],
  ["99 KB of [见 in 40 quotes", "> ".repeat(40) + cjk],
  ["99 KB of [见 in 40 lists", lists(40, cjk)],
  ["99 KB word in 40 quotes", "> ".repeat(40) + "a".repeat(99_000)],
];
