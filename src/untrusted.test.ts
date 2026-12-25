import { describe, expect, it } from "vitest";
import { showHidden, showInvisible, stripInvisible } from "./lib/untrusted";

describe("stripInvisible", () => {
  it("removes zero-width, bidi and tag characters but keeps emoji joiners", () => {
    const hidden = "a​b‮c\u{E0041}\u{E0042}d﻿";
    expect(stripInvisible(hidden)).toBe("abcd");
    expect(stripInvisible("👨‍👩")).toBe("👨‍👩");
  });

  it("removes variation selectors, which can carry hidden text like the tag block", () => {
    expect(stripInvisible("a︀b️c\u{E0100}d\u{E01EF}")).toBe("abcd");
  });
});

describe("showInvisible", () => {
  it("shows bidi, zero-width, format and tag characters as visible code points", () => {
    expect(showInvisible("ls‮txt.sh")).toBe("ls<U+202E>txt.sh");
    expect(showInvisible("a⁦b⁩")).toBe("a<U+2066>b<U+2069>");
    expect(showInvisible("a​b﻿c­d")).toBe("a<U+200B>b<U+FEFF>c<U+00AD>d");
    expect(showInvisible("x\u{E0041}y")).toBe("x<U+E0041>y");
    expect(showInvisible("a︁b\u{E0100}")).toBe("a<U+FE01>b<U+E0100>");
    // a joiner is invisible too: in a command line it joins nothing
    expect(showInvisible("👨‍👩")).toBe("👨<U+200D>👩");
  });

  it("shows look-alike spaces and stray control characters", () => {
    expect(showInvisible("rm -rf")).toBe("rm<U+00A0>-rf");
    expect(showInvisible("a b")).toBe("a<U+2028>b");
    expect(showInvisible("a\u0000b\u001bc\u007fd")).toBe("a<U+0000>b<U+001B>c<U+007F>d");
    expect(showInvisible("a\rb")).toBe("a<U+000D>b");
  });

  it("leaves ordinary text, newlines, tabs, CRLF and non-Latin scripts as they are", () => {
    const plain = "git commit -m 'fix: ünïcode — ok'\n\tnext line\r\nçalış 日本語";
    expect(showInvisible(plain)).toBe(plain);
  });

  it("is the identity on text with nothing hidden, so a card can tell", () => {
    const s = "echo hi";
    expect(showInvisible(s)).toBe(s);
  });
});

describe("showHidden", () => {
  it("draws what hides or reorders code, and leaves emoji and wide spaces whole", () => {
    expect(showHidden("a\u202Eb\u2066c\u200Bd\uFEFF\u{E0041}")).toBe("a<U+202E>b<U+2066>c<U+200B>d<U+FEFF><U+E0041>");
    expect(showHidden("a\u200Db x\uFE0F")).toBe("a<U+200D>b x<U+FE0F>");
    for (const s of ["❤\uFE0F", "👩\u200D💻", "👩🏽\u200D💻", "🏳\uFE0F\u200D🌈", "1\uFE0F\u20E3", "10\u00A0000", "x\r\n\ty"]) expect(showHidden(s), s).toBe(s);
  });
});
