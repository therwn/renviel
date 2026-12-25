import { useEffect, useRef } from "react";
import { Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { languages } from "@codemirror/language-data";
import { tags as t } from "@lezer/highlight";

// CodeMirror 6 for the editor view. One EditorView; every open file keeps
// its own EditorState (undo history, selection, scroll) in `cache`, so
// switching tabs feels like switching editors. Colors come from the app's
// syntax tokens (--hl-*, styles.css), so light and dark follow the theme.

export type CursorInfo = {
  line: number;
  col: number;
  /** selected characters (0 = a caret) */
  selected: number;
  /** first / last line of the selection */
  fromLine: number;
  toLine: number;
  lines: number;
  /** the file's language, once known */
  language: string | null;
  indent: string;
};

const cache = new Map<string, { state: EditorState; scroll: number; language: string | null }>();
const key = (sid: string, path: string) => `${sid}\n${path}`;

/** Forget a closed file's editor state. */
export function forgetEditorState(sid: string, path: string) {
  cache.delete(key(sid, path));
}

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: "var(--hl-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--hl-string)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: "var(--hl-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: "var(--hl-title)" },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: "var(--hl-type)" },
  { tag: [t.propertyName, t.attributeName, t.labelName], color: "var(--hl-attr)" },
  { tag: [t.standard(t.variableName), t.tagName, t.self, t.special(t.variableName)], color: "var(--hl-builtin)" },
  { tag: [t.definition(t.variableName), t.local(t.variableName)], color: "var(--hl-variable)" },
  { tag: [t.meta, t.annotation, t.processingInstruction, t.documentMeta], color: "var(--hl-meta)" },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3], color: "var(--hl-title)", fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.link, color: "var(--hl-number)", textDecoration: "underline" },
  { tag: t.url, color: "var(--hl-string)" },
  // the app's status tokens (readable on both themes; fixed greens were 2.3:1 on the light editor)
  { tag: t.inserted, color: "var(--ok)" },
  { tag: t.deleted, color: "var(--destructive)" },
  { tag: t.invalid, color: "var(--destructive)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", color: "var(--foreground)", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.65" },
  ".cm-content": { caretColor: "var(--foreground)", padding: "6px 0 40vh" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)", borderLeftWidth: "2px" },
  ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted-foreground)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "44px", opacity: ".65" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--foreground)" },
  ".cm-activeLineGutter.cm-gutterElement": { opacity: "1" },
  ".cm-activeLine": { backgroundColor: "var(--muted)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "color-mix(in oklab, var(--ring) 26%, transparent) !important" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklab, var(--ring) 14%, transparent)" },
  ".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
    backgroundColor: "color-mix(in oklab, var(--ring) 18%, transparent)",
    outline: "1px solid color-mix(in oklab, var(--ring) 45%, transparent)",
  },
  ".cm-searchMatch": { backgroundColor: "rgb(245 158 11 / .28)", outline: "1px solid rgb(245 158 11 / .5)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "rgb(245 158 11 / .55)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--secondary)", border: "none", color: "var(--muted-foreground)", padding: "0 6px" },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--muted-foreground)", opacity: ".6", padding: "0 4px" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--foreground)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "6px 10px", fontSize: "12px" },
  ".cm-panel.cm-search input, .cm-textfield": {
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    padding: "2px 6px",
    fontSize: "12px",
  },
  ".cm-panel.cm-search button, .cm-button": {
    backgroundImage: "none",
    backgroundColor: "var(--secondary)",
    color: "var(--foreground)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    padding: "1px 8px",
    fontSize: "11.5px",
  },
  ".cm-panel.cm-search label": { fontSize: "11.5px", color: "var(--muted-foreground)" },
  ".cm-panel.cm-search [name=close]": { color: "var(--muted-foreground)", fontSize: "16px" },
  ".cm-tooltip": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)", border: "1px solid var(--border)", borderRadius: "6px" },
});

/** "\t" when the file indents with tabs, else its most common step (2 / 4). */
function detectIndent(text: string): string {
  let tabs = 0;
  const steps = new Map<number, number>();
  let prev = 0;
  for (const line of text.split("\n", 2000)) {
    if (!line.trim()) continue;
    if (line.startsWith("\t")) {
      tabs++;
      continue;
    }
    const n = line.length - line.trimStart().length;
    const d = Math.abs(n - prev);
    if (d === 2 || d === 4 || d === 8) steps.set(d, (steps.get(d) ?? 0) + 1);
    prev = n;
  }
  let best = 2;
  let count = -1;
  for (const [d, c] of steps) if (c > count) [best, count] = [d, c];
  return tabs > count ? "\t" : " ".repeat(best);
}

const baseExtensions: Extension = [
  lineNumbers(),
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  history(),
  foldGutter(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  indentOnInput(),
  syntaxHighlighting(highlight),
  bracketMatching(),
  closeBrackets(),
  rectangularSelection(),
  crosshairCursor(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  search({ top: true }),
  EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
  theme,
];

export default function CodeEditor({
  sid,
  path,
  text,
  wrap,
  onChange,
  onSave,
  onCursor,
}: {
  sid: string;
  path: string;
  /** the buffer's text — a change that didn't come from typing here (the
   *  file re-read from disk) replaces the document */
  text: string;
  wrap: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onCursor: (c: CursorInfo) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const pathRef = useRef(path);
  // the last text this editor reported — a `text` prop that differs from it
  // and from the document came from the disk
  const emitted = useRef(text);
  const pending = useRef<number | null>(null);
  const langComp = useRef(new Compartment()).current;
  const wrapComp = useRef(new Compartment()).current;
  const indentComp = useRef(new Compartment()).current;
  const cbs = useRef({ onChange, onSave, onCursor });
  cbs.current = { onChange, onSave, onCursor };
  // the language shown in the status bar, and the one actually applied to
  // the document (the load is async — a state parked before it finished
  // must load it again when it comes back)
  const langName = useRef<string | null>(null);
  const langApplied = useRef<string | null>(null);

  const flush = () => {
    const v = viewRef.current;
    if (pending.current != null) {
      clearTimeout(pending.current);
      pending.current = null;
    }
    if (!v) return;
    const doc = v.state.doc.toString();
    if (doc !== emitted.current) {
      emitted.current = doc;
      cbs.current.onChange(doc);
    }
  };

  const report = (v: EditorView) => {
    const sel = v.state.selection.main;
    const line = v.state.doc.lineAt(sel.head);
    cbs.current.onCursor({
      line: line.number,
      col: sel.head - line.from + 1,
      selected: v.state.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0),
      fromLine: v.state.doc.lineAt(sel.from).number,
      toLine: v.state.doc.lineAt(sel.to).number,
      lines: v.state.doc.lines,
      language: langName.current,
      indent: v.state.facet(indentUnit),
    });
  };

  const makeState = (doc: string) =>
    EditorState.create({
      doc,
      extensions: [
        baseExtensions,
        langComp.of([]),
        wrapComp.of(wrap ? EditorView.lineWrapping : []),
        indentComp.of([indentUnit.of(detectIndent(doc)), EditorState.tabSize.of(4)]),
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              flush();
              cbs.current.onSave();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            if (pending.current != null) clearTimeout(pending.current);
            // the buffer follows the document a beat later (a keystroke
            // doesn't copy a 1 MB file); save / tab switch flush first
            pending.current = window.setTimeout(flush, 150);
          }
          if (u.docChanged || u.selectionSet) report(u.view);
        }),
      ],
    });

  // the file's language, loaded on demand (@codemirror/language-data)
  const loadLanguage = (v: EditorView, p: string) => {
    const name = p.split(/[\\/]/).pop() ?? p;
    const desc = LanguageDescription.matchFilename(languages, name);
    langName.current = desc?.name ?? null;
    langApplied.current = null;
    report(v);
    if (!desc) return;
    desc
      .load()
      .then((support) => {
        if (viewRef.current !== v || pathRef.current !== p) return;
        v.dispatch({ effects: langComp.reconfigure(support) });
        langApplied.current = desc.name;
      })
      .catch(() => {});
  };

  // one view for the component's life
  useEffect(() => {
    const v = new EditorView({ parent: hostRef.current!, state: makeState(text) });
    viewRef.current = v;
    const cached = cache.get(key(sid, path));
    if (cached) {
      v.setState(cached.state);
      langName.current = langApplied.current = cached.language;
    }
    emitted.current = v.state.doc.toString();
    if (cached?.language == null) loadLanguage(v, path);
    else report(v);
    v.focus();
    return () => {
      flush();
      cache.set(key(sid, pathRef.current), { state: v.state, scroll: v.scrollDOM.scrollTop, language: langApplied.current });
      v.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // another tab: park this file's state, bring the next one's back
  useEffect(() => {
    const v = viewRef.current;
    if (!v || pathRef.current === path) return;
    flush();
    cache.set(key(sid, pathRef.current), { state: v.state, scroll: v.scrollDOM.scrollTop, language: langApplied.current });
    pathRef.current = path;
    const cached = cache.get(key(sid, path));
    v.setState(cached?.state ?? makeState(text));
    langName.current = langApplied.current = cached?.language ?? null;
    emitted.current = v.state.doc.toString();
    if (cached) {
      requestAnimationFrame(() => {
        v.scrollDOM.scrollTop = cached.scroll;
      });
      if (cached.language == null) loadLanguage(v, path);
      else report(v);
    } else loadLanguage(v, path);
    v.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, sid]);

  // the disk changed under a clean buffer (an agent turn rewrote the file)
  useEffect(() => {
    const v = viewRef.current;
    if (!v || text === emitted.current) return;
    const doc = v.state.doc.toString();
    if (doc === text) {
      emitted.current = text;
      return;
    }
    emitted.current = text;
    const head = Math.min(v.state.selection.main.head, text.length);
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: text },
      selection: { anchor: head },
      annotations: Transaction.addToHistory.of(false),
    });
  }, [text]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: wrapComp.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, wrapComp]);

  return <div ref={hostRef} className="h-full min-h-0 overflow-hidden" data-code-editor />;
}
