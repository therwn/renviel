import { describe, expect, it } from "vitest";
import { mentionToken } from "./lib/mention";

describe("mentionToken", () => {
  it("leaves plain paths bare", () => {
    expect(mentionToken("src/app.ts")).toBe("@src/app.ts");
    expect(mentionToken("notlar/özet.md")).toBe("@notlar/özet.md");
  });

  it("quotes paths with whitespace so the backend reads them whole", () => {
    expect(mentionToken("docs/Design Doc.md")).toBe('@"docs/Design Doc.md"');
    expect(mentionToken("Screenshot 2026-09-25 at 10.00.png")).toBe('@"Screenshot 2026-09-25 at 10.00.png"');
  });
});
