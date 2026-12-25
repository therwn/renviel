import { beforeAll, describe, expect, it } from "vitest";
import type { LinearDetail } from "./api";
import { setCurrentLanguage } from "./i18n";
import { linearErrorCode, linearErrorText, linearKeyBad, linearPrompt } from "./lib/linear";

beforeAll(() => setCurrentLanguage("en"));

const issue = (over: Partial<LinearDetail> = {}): LinearDetail => ({
  id: "u1",
  identifier: "ENG-142",
  title: "Login loops",
  url: "https://linear.app/acme/issue/ENG-142",
  state: "In Progress",
  state_type: "started",
  team: "ENG",
  assignee: null,
  priority: "High",
  labels: ["bug"],
  updated_at: "2026-10-09T10:00:00Z",
  description: "It loops.",
  comments: [],
  ...over,
});

describe("the prompt a Linear issue becomes", () => {
  it("names the issue, its state and the text, and the newest comments", () => {
    const p = linearPrompt(
      issue({
        comments: ["a", "b", "c", "d"].map((x, i) => ({ author: x.toUpperCase(), body: `comment ${x}`, created_at: `2026-10-0${i + 1}` })),
      })
    );
    expect(p).toContain("Work on Linear issue ENG-142: Login loops");
    expect(p).toContain("https://linear.app/acme/issue/ENG-142");
    expect(p).toContain("Status: In Progress · Priority: High");
    expect(p).toContain("Labels: bug");
    expect(p).toContain("It loops.");
    // the newest three of four
    expect(p).not.toContain("comment a");
    expect(p).toContain("- D: comment d");
  });
  it("cuts a long text with a note and drops invisible characters", () => {
    const p = linearPrompt(issue({ description: `${"x".repeat(7000)}`, title: "Hi​dden\u{E0041}" }));
    expect(p).toContain("[The text was cut at 6000 characters");
    expect(p).toContain("Hidden");
    expect(p).not.toMatch(/[​\u{E0000}-\u{E007F}]/u);
  });
  it("drops them from labels and comment authors too", () => {
    const tag = "\u{E0041}\u{E0042}";
    const p = linearPrompt(
      issue({ labels: [`bug${tag}`], comments: [{ author: `Eve​${tag}`, body: "hi", created_at: "x" }], state: `Todo${tag}` })
    );
    expect(p).toContain("Labels: bug");
    expect(p).toContain("- Eve: hi");
    expect(p).not.toMatch(/[​︀-️\u{E0000}-\u{E007F}]/u);
  });
});

describe("failed calls", () => {
  it("are read by their code", () => {
    expect(linearErrorCode("linear:rejected")).toBe("rejected");
    expect(linearErrorCode("Error: linear:http:502")).toBe("http:502");
    expect(linearErrorCode("something else")).toBeNull();
    expect(linearErrorText("linear:rejected")).toMatch(/didn't accept the key/);
    expect(linearErrorText("linear:rate-limited")).toMatch(/too many requests/);
    expect(linearErrorText("linear:unreachable:timed out")).toBe("Couldn't reach Linear: timed out");
    // Linear's own words pass through
    expect(linearErrorText("linear:Bad filter")).toBe("Bad filter");
    expect(linearErrorText("Error: boom")).toBe("boom");
  });
  it("say when the saved key is no good", () => {
    expect(linearKeyBad("linear:rejected")).toBe(true);
    expect(linearKeyBad("linear:no-key")).toBe(true);
    expect(linearKeyBad("linear:rate-limited")).toBe(false);
    expect(linearKeyBad("nope")).toBe(false);
  });
});
