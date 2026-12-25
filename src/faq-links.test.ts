// The app states a rule in one line and links to the site's FAQ or docs for the
// rest (FaqLink). That each address exists is checked by the site's own tests.
import { describe, expect, it } from "vitest";
import { docsUrl, faqUrl, legalUrl, websiteUrl } from "./lib/links";

describe("FAQ links", () => {
  it("open the answer in the app's language", () => {
    expect(faqUrl("accounts", "en")).toBe("https://renviel.com/#faq-accounts");
    expect(faqUrl("trust", "tr")).toBe("https://renviel.com/?lang=tr#faq-trust");
  });

  it("open the docs page in the app's language", () => {
    expect(docsUrl("agent-tools", "en")).toBe("https://docs.renviel.com/agent-tools");
    expect(docsUrl("agent-tools", "tr")).toBe("https://docs.renviel.com/agent-tools?lang=tr");
    expect(docsUrl("", "en")).toBe("https://docs.renviel.com/");
    expect(docsUrl("", "tr")).toBe("https://docs.renviel.com/?lang=tr");
  });

  it("open the website in the app's language", () => {
    expect(websiteUrl("en")).toBe("https://renviel.com");
    expect(websiteUrl("tr")).toBe("https://renviel.com/?lang=tr");
  });

  it("open the Terms and the Privacy Policy in the app's language", () => {
    expect(legalUrl("terms", "en")).toBe("https://renviel.com/terms");
    expect(legalUrl("terms", "tr")).toBe("https://renviel.com/terms?lang=tr");
    expect(legalUrl("privacy", "tr")).toBe("https://renviel.com/privacy?lang=tr");
    // every place that opens one goes through it
    const files = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.ts", "!./lib/links.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).filter((f) => /LINKS\.(terms|privacy)\b|openUrl\(LINKS\.website\)|open\(LINKS\.website\)|, LINKS\.website\]/.test(files[f]))).toEqual([]);
  });
});
