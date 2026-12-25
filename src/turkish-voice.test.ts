import { describe, expect, it } from "vitest";
import { dict } from "./i18n";

const tr = dict.tr as Record<string, string>;
const en = dict.en as Record<string, string>;

// a word that ends here, Turkish letters included (\b is ASCII-only in JS)
const word = (w: string) => new RegExp(`(?<![\\p{L}'])${w}(?![\\p{L}])`, "u");
const text = (v: string) => v.replace(/\{[^}]*\}/g, "");

describe("the Turkish UI", () => {
  it("says ajan and tur, never the English words", () => {
    const left = Object.entries(tr)
      .filter(([, v]) => [word("[Aa]gent\\w*"), word("turns?"), word("Changes")].some((r) => r.test(text(v))))
      .map(([k]) => k);
    expect(left).toEqual([]);
  });

  it("speaks to the person as siz", () => {
    for (const k of ["onboard.w.beta", "ws.cli.err.many", "onboard.t.palette.b", "onboard.t.mention.b", "onboard.t.second.b"]) {
      expect(tr[k]).not.toMatch(word("(gördün|Tutabileceğin|atla|yönlendir|incelet)"));
    }
  });

  it("names the panels and switches as they are labelled", () => {
    expect(tr["ws.compare.kept"]).toContain(tr["ws.panel.changes"]);
    expect(tr["custom.skills.ownTip"]).toContain(`"${tr["settings.accounts.sync.title"]}"`);
  });

  it("sends bug reports to the profile menu, not the removed tab", () => {
    expect(en["onboard.w.beta"]).toContain(en["app.beta.report"]);
    expect(en["onboard.w.beta"]).not.toMatch(/right edge|bug tab/);
    expect(tr["onboard.w.beta"]).toContain(tr["app.beta.report"]);
    expect(tr["onboard.w.beta"]).not.toMatch(/Sağ kenar|böcek/);
  });
});
