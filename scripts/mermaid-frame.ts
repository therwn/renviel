// `virtual:mermaid-entry-url`: the address of src/lib/mermaid-entry.ts as a
// module script, for the drawing frame of lib/mermaid-frame.ts. Mermaid runs
// there, in a document of its own whose CSP loads nothing remote, so it must
// be a script that frame can load by URL, not a module of the app's own
// realm. In a build the entry is emitted as a chunk of
// the app's own graph (third-party notices still see Mermaid and everything it
// brings); the dev server serves the source file as it is.
import path from "node:path";
import type { Plugin } from "vite";

const ID = "virtual:mermaid-entry-url";
const RESOLVED = "\0" + ID;

export function mermaidFrame(root: string): Plugin {
  let build = false;
  const entry = path.resolve(root, "src/lib/mermaid-entry.ts");
  return {
    name: "renviel-mermaid-frame",
    configResolved(c) {
      build = c.command === "build";
    },
    resolveId(id) {
      return id === ID ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      if (!build) return `export default ${JSON.stringify("/src/lib/mermaid-entry.ts")};`;
      const ref = this.emitFile({ type: "chunk", id: entry, name: "mermaid-entry" });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
    // the frame runs this chunk and what it imports: never the app itself
    // (a module shared with the app could land in the app's entry chunk)
    generateBundle(_, bundle) {
      if (!build) return;
      const chunks = new Map<string, { imports: string[]; isEntry: boolean; facadeModuleId: string | null }>();
      for (const c of Object.values(bundle)) if (c.type === "chunk") chunks.set(c.fileName, c);
      const mine = [...chunks.values()].find((c) => c.facadeModuleId === entry);
      if (!mine) return;
      const seen = new Set<string>();
      const stack = [...mine.imports];
      while (stack.length) {
        const f = stack.pop()!;
        if (seen.has(f)) continue;
        seen.add(f);
        const c = chunks.get(f);
        if (c?.isEntry) this.error(`mermaid-entry imports the app's entry chunk ${f}: the drawing frame would run the app`);
        if (c) stack.push(...c.imports);
      }
    },
  };
}
