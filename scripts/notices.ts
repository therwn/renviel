// Third-party notices for the shipped app (Settings → About → Open-source
// licenses). A vite plugin, so every `npm run build` — and therefore every
// `tauri build` — regenerates dist/THIRD_PARTY_NOTICES.txt from what really
// ships:
//   - npm: the packages whose modules ended up in the bundle (rollup's module
//     graph, not package.json — build tools like vite don't ship; tailwind
//     is added by hand, its preflight CSS is in the stylesheet)
//   - Rust: the crates linked into the binary on macOS AND Windows (cargo
//     metadata per target, normal dependency edges only — build scripts and
//     dev-only crates aren't distributed)
// Each package lists its license expression + source URL and points at the
// license text(s) it ships; identical texts are printed once. An MIT-only or
// BSD-only package that ships none has its text in scripts/licenses/
// (upstream-licenses.ts); without one the build stops.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { needsOwnText, UPSTREAM_LICENSES } from "./upstream-licenses.ts";

type Pkg = { name: string; version: string; license: string; source: string; dir: string; authors: string[] };

const TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"];
// shipped without being a JS module: tailwind's preflight/theme CSS is
// copied into the built stylesheet
const EXTRA_NPM = ["tailwindcss"];
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense|copyright)([-._].*)?$/i;

function licenseFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => LICENSE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile())
      .sort();
  } catch {
    return [];
  }
}

function npmPackages(root: string, moduleIds: string[]): Pkg[] {
  const dirs = new Set<string>();
  for (const id of moduleIds) {
    const file = id.replace(/^\0/, "").split("?")[0].replace(/\\/g, "/");
    const i = file.lastIndexOf("/node_modules/");
    if (i < 0) continue;
    const rest = file.slice(i + "/node_modules/".length).split("/");
    const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
    dirs.add(path.join(file.slice(0, i), "node_modules", name));
  }
  for (const name of EXTRA_NPM) dirs.add(path.join(root, "node_modules", name));
  const out: Pkg[] = [];
  for (const dir of dirs) {
    const pj = path.join(dir, "package.json");
    if (!fs.existsSync(pj)) continue;
    const p = JSON.parse(fs.readFileSync(pj, "utf8"));
    const repo = typeof p.repository === "string" ? p.repository : p.repository?.url;
    const author = typeof p.author === "string" ? p.author : p.author?.name;
    out.push({
      name: p.name,
      version: p.version,
      license: typeof p.license === "string" ? p.license : p.license?.type ?? "see files",
      source: (repo ?? `https://www.npmjs.com/package/${p.name}`).replace(/^git\+/, "").replace(/\.git$/, ""),
      dir,
      authors: author ? [author] : [],
    });
  }
  return out;
}

function rustCrates(manifest: string): Pkg[] {
  const seen = new Map<string, Pkg>();
  for (const target of TARGETS) {
    const meta = JSON.parse(
      execFileSync(
        "cargo",
        ["metadata", "--format-version", "1", "--filter-platform", target, "--manifest-path", manifest],
        { maxBuffer: 256 * 1024 * 1024, encoding: "utf8" },
      ),
    );
    const pkgs = new Map<string, any>(meta.packages.map((p: any) => [p.id, p]));
    const nodes = new Map<string, any>(meta.resolve.nodes.map((n: any) => [n.id, n]));
    const rootId = meta.resolve.root;
    const stack = [rootId];
    const reach = new Set<string>();
    while (stack.length) {
      const id = stack.pop()!;
      if (reach.has(id)) continue;
      reach.add(id);
      for (const d of nodes.get(id)?.deps ?? []) {
        if (d.dep_kinds.some((k: any) => k.kind === null)) stack.push(d.pkg);
      }
    }
    reach.delete(rootId);
    for (const id of reach) {
      const p = pkgs.get(id);
      const key = `${p.name}@${p.version}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        name: p.name,
        version: p.version,
        license: p.license ?? (p.license_file ? "see files" : "unknown"),
        source: p.repository ?? `https://crates.io/crates/${p.name}`,
        dir: path.dirname(p.manifest_path),
        authors: p.authors ?? [],
      });
    }
  }
  return [...seen.values()];
}

// Code linked in that isn't a crate/package of its own: webview2-com-sys
// (MIT) links Microsoft's WebView2LoaderStatic.lib into the Windows exe,
// whose SDK license asks binaries to reproduce its notice — text copied from
// the NuGet package (Microsoft.Web.WebView2 1.0.3650.58, the SDK that crate
// bundles; identical for newer SDKs).
const EMBEDDED: { title: string; file: string }[] = [
  {
    title: "Microsoft WebView2 SDK loader (WebView2LoaderStatic.lib, Windows build)",
    file: fileURLToPath(new URL("./webview2-sdk-license.txt", import.meta.url)),
  },
  // the UI font, a file and not a package (src/assets/fonts, owner 2026-11-27)
  {
    title: "Inter 4.001 (src/assets/fonts/inter.woff2, a subset), SIL Open Font License 1.1",
    file: fileURLToPath(new URL("../src/assets/fonts/Inter-OFL.txt", import.meta.url)),
  },
  // copied into the source, not a package: src/components/ui started from it
  {
    title: "shadcn/ui (src/components/ui, modified), MIT License",
    file: fileURLToPath(new URL("./shadcn-ui-license.txt", import.meta.url)),
  },
];

function render(sections: [string, Pkg[]][]): string {
  const texts = new Map<string, { n: number; body: string }>();
  const ref = (body: string) => {
    const h = createHash("sha256").update(body.trim()).digest("hex");
    if (!texts.has(h)) texts.set(h, { n: texts.size + 1, body: body.trim() });
    return texts.get(h)!.n;
  };
  let out =
    "Renviel — third-party software notices\n\n" +
    "Renviel includes the open-source components listed below. Each is\n" +
    "distributed under its own license; the license texts follow the list.\n" +
    "Source code of every component (including those under MPL-2.0) is\n" +
    "available, unmodified, at the source address given for it.\n";
  for (const [title, pkgs] of sections) {
    out += `\n\n=== ${title} (${pkgs.length}) ===\n`;
    for (const p of pkgs.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
      const files = licenseFiles(p.dir);
      const refs = files.map((f) => ref(fs.readFileSync(path.join(p.dir, f), "utf8")));
      const upstream = UPSTREAM_LICENSES[p.name];
      if (!refs.length && upstream) {
        refs.push(ref(fs.readFileSync(fileURLToPath(new URL(`./licenses/${upstream}`, import.meta.url)), "utf8")));
      } else if (!refs.length && needsOwnText(p.license)) {
        throw new Error(
          `third-party notices: ${p.name} ${p.version} (${p.license}) ships no license file; ` +
            "add its upstream text to scripts/licenses and scripts/upstream-licenses.ts",
        );
      }
      out += `\n${p.name} ${p.version}\n  License: ${p.license}\n  Source: ${p.source}\n`;
      if (p.authors.length) out += `  Authors: ${p.authors.join(", ")}\n`;
      out += refs.length
        ? `  License text: ${[...new Set(refs)].map((n) => `#${n}`).join(", ")}\n`
        : "  License text: the standard text of the license above (the package ships no license file)\n";
    }
  }
  out += "\n\n=== Other embedded components ===\n";
  for (const e of EMBEDDED) out += `\n${e.title}\n\n${fs.readFileSync(e.file, "utf8").trim()}\n`;
  out += "\n\n=== License texts ===\n";
  for (const { n, body } of texts.values()) out += `\n----- #${n} -----\n${body}\n`;
  return out;
}

export function thirdPartyNotices(): Plugin {
  let root = process.cwd();
  return {
    name: "renviel-third-party-notices",
    apply: "build",
    configResolved(c) {
      root = c.root;
    },
    generateBundle() {
      const npm = npmPackages(root, [...this.getModuleIds()]);
      let rust: Pkg[] = [];
      try {
        rust = rustCrates(path.join(root, "src-tauri", "Cargo.toml"));
      } catch (e) {
        // a release must list the crates — fail loudly there, not on a
        // frontend-only machine without cargo
        if (process.env.TAURI_ENV_PLATFORM || process.env.RENVIEL_NOTICES_STRICT) throw e;
        this.warn(`third-party notices: Rust crates skipped (${String(e).split("\n")[0]})`);
      }
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_NOTICES.txt",
        source: render([
          ["JavaScript packages (bundled UI)", npm],
          ["Rust crates (app binary)", rust],
        ]),
      });
    },
  };
}
