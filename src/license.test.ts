import { describe, expect, it } from "vitest";
import licenseText from "../LICENSE?raw";
import noticeText from "../NOTICE?raw";
import trademarks from "../TRADEMARKS.md?raw";
import pkg from "../package.json?raw";
import lock from "../package-lock.json?raw";
import cargo from "../src-tauri/Cargo.toml?raw";

const sha256 = async (s: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

describe("Renviel's own licence", () => {
  it("is the unchanged Apache-2.0 text, named the same everywhere", async () => {
    // the text as apache.org serves it (LICENSE-2.0.txt)
    expect(await sha256(licenseText)).toBe("cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30");
    expect(JSON.parse(pkg).license).toBe("Apache-2.0");
    expect(JSON.parse(lock).packages[""].license).toBe("Apache-2.0");
    expect(cargo).toMatch(/^license = "Apache-2\.0"$/m);
  });

  it("keeps the name and logo out of it and names nobody but Renviel", () => {
    expect(noticeText).toContain("TRADEMARKS.md");
    expect(trademarks).toMatch(/does not give permission to use the Renviel name, logo/);
    // the holder is "Renviel" only, never a person (AGENTS.md, Who is named)
    expect(noticeText.match(/^Copyright .*$/gm)).toEqual(["Copyright 2026 Renviel"]);
  });
});

import aboutSrc from "./components/SettingsModal.tsx?raw";
// Owner's screenshot, 2026-12-02: the Legal block was cramped — the first line
// had no room under it and the licences row drew a second line on top of the
// Card's own divider.
describe("Settings → About → Legal", () => {
  it("is two rows with the Row's padding and one line between them", () => {
    expect(aboutSrc).toMatch(/data-testid="about-legal" className="space-y-1\.5 px-3\.5 py-3 /);
    const oss = aboutSrc.slice(aboutSrc.indexOf("function OpenSourceLicenses"));
    expect(oss).toContain('<div className="px-3.5 py-3">');
    expect(oss.slice(0, 1200)).not.toContain("border-t");
  });
});
