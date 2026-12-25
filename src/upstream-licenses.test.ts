// Packages in the binary whose licence asks for its copyright line but who ship
// no licence file: their upstream text is kept in scripts/licenses/.
import { describe, expect, it } from "vitest";
import lock from "../src-tauri/Cargo.lock?raw";
import notices from "../scripts/notices.ts?raw";
import { needsOwnText, UPSTREAM_LICENSES } from "../scripts/upstream-licenses";

const texts = import.meta.glob("../scripts/licenses/*.txt", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("licence texts kept for packages that ship none", () => {
  it("knows which licences need their own text", () => {
    for (const l of ["MIT", "BSD-3-Clause", "BSD-2-Clause", "ISC", "MIT OR BSD-3-Clause", "MIT AND BSD-3-Clause"]) expect(needsOwnText(l), l).toBe(true);
    for (const l of ["MIT OR Apache-2.0", "MIT/Apache-2.0", "Zlib OR Apache-2.0 OR MIT", "MPL-2.0", "Apache-2.0"]) expect(needsOwnText(l), l).toBe(false);
  });

  it("each entry has a text with a copyright line, and each text an entry", () => {
    for (const [name, file] of Object.entries(UPSTREAM_LICENSES)) {
      const text = texts[`../scripts/licenses/${file}`];
      expect(text, name).toMatch(/^Copyright .+/m);
      expect(text, name).toMatch(/Permission is hereby granted|Redistribution and use/);
      expect(lock, `${name} is no longer used`).toContain(`name = "${name}"`);
    }
    expect(Object.keys(texts).map((f) => f.split("/").pop()).sort()).toEqual([...new Set(Object.values(UPSTREAM_LICENSES))].sort());
  });

  it("the build stops for a package without one", () => {
    expect(notices).toMatch(/needsOwnText\(p\.license\)\) \{\s*throw new Error/);
  });
});
