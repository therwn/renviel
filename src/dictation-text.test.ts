// What is typed by hand while the microphone listens stays (it was written
// over by the next words heard), in both message boxes.
import { describe, expect, it } from "vitest";
import { DictatedText } from "./lib/dictation-text";
import chatSrc from "./components/Chat.tsx?raw";
import startSrc from "./components/StartView.tsx?raw";

describe("dictating into a text", () => {
  it("puts the words after what was there, changing ones as they sound", () => {
    const d = new DictatedText("First");
    expect(d.hear("", " run")).toBe("First run");
    expect(d.hear("", " run the")).toBe("First run the");
    expect(d.hear(" run the tests", "")).toBe("First run the tests");
    expect(d.hear("", " then")).toBe("First run the tests then");
    expect(d.hear(" then fix", "")).toBe("First run the tests then fix");
    // one space between the two, a new line is kept
    expect(new DictatedText("First ").hear("run", "")).toBe("First run");
    expect(new DictatedText("First\n").hear(" run", "")).toBe("First\nrun");
    expect(new DictatedText("").hear("run", "")).toBe("run");
  });

  it("keeps what is typed between two sentences", () => {
    const d = new DictatedText("First");
    d.hear(" run the tests", "");
    d.typed("First run the tests (twice)");
    expect(d.hear(" then fix", "")).toBe("First run the tests (twice) then fix");
    // also a word taken out, or everything
    d.typed("First run the tests");
    expect(d.hear("", " and")).toBe("First run the tests and");
    d.typed("");
    expect(d.hear(" and commit", "")).toBe(" and commit");
  });

  it("keeps what is typed while a word is still changing, and doesn't say it twice", () => {
    const d = new DictatedText("First");
    d.hear("", " run the");
    d.typed("First run the, please");
    expect(d.hear("", " run the test")).toBe("First run the test, please");
    expect(d.hear(" run the tests", "")).toBe("First run the tests, please");
    expect(d.hear("", " then")).toBe("First run the tests, please then");
    expect(d.hear(" then fix", "")).toBe("First run the tests, please then fix");
  });

  it("finds the changing words by their place, not by how they read", () => {
    // the same word typed behind them
    const d = new DictatedText("");
    d.hear("", "the");
    d.typed("the, see the docs");
    expect(d.hear("the tests", "")).toBe("the tests, see the docs");
    // typed in front of them, one key at a time
    const e = new DictatedText("Run");
    e.hear("", " the test");
    for (const t of ["PRun the test", "PlRun the test", "Pl Run the test"]) e.typed(t);
    expect(e.hear(" the tests", "")).toBe("Pl Run the tests");
    // a change in the words themselves settles them as the person wrote them
    const f = new DictatedText("");
    f.hear("", "run a test");
    f.typed("run one test");
    expect(f.hear("", " now")).toBe("run one test now");
  });

  it("isn't written over by what the chat puts in the draft itself", () => {
    const pick = chatSrc.slice(chatSrc.indexOf("const pickMenu = "), chatSrc.indexOf("it.run();"));
    expect(pick.match(/abortDictation\(\);/g)).toHaveLength(pick.match(/setDraft\(/g)!.length);
    expect(chatSrc).toMatch(/const insertText = \(s: string\) => \{\s+abortDictation\(\);/);
  });

  it("is told of every key in both boxes", () => {
    expect(chatSrc).toMatch(/setDraft\(e\.target\.value\);\s+dictation\.typed\(e\.target\.value\);/);
    expect(startSrc).toMatch(/setText\(e\.target\.value\);\s+dictation\.typed\(e\.target\.value\);/);
  });
});
