// lib/error-text.ts: common system and network errors in the app's language,
// anything else as it came. Wordings of Rust, Node and ureq on both systems.
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: h.error } }));

import { setCurrentLanguage, tt } from "./i18n";
import { errorDescription, errorDetail, errorText, toastError } from "./lib/error-text";

afterEach(() => {
  setCurrentLanguage("en");
  h.error.mockClear();
});

const MAC = true;
const WINDOWS = false;

describe("errorText", () => {
  const cases: [string, boolean, "offline" | "timeout" | "denied" | "full" | "missing"][] = [
    ["No such file or directory (os error 2)", MAC, "missing"],
    ["/Users/x/a: Operation not permitted (os error 1)", MAC, "denied"],
    ["Permission denied (os error 13)", MAC, "denied"],
    ["write failed: No space left on device (os error 28)", MAC, "full"],
    ["io: Connection refused (os error 61)", MAC, "offline"],
    ["Operation timed out (os error 60)", MAC, "timeout"],
    ["The system cannot find the file specified. (os error 2)", WINDOWS, "missing"],
    ["The system cannot find the path specified. (os error 3)", WINDOWS, "missing"],
    ["program not found", WINDOWS, "missing"],
    // a Turkish Windows words it itself: only the number is the same
    ["Erişim engellendi. (os error 5)", WINDOWS, "denied"],
    ["There is not enough space on the disk. (os error 112)", WINDOWS, "full"],
    ["No such host is known. (os error 11001)", WINDOWS, "offline"],
    ["io: No connection could be made because the target machine actively refused it. (os error 10061)", WINDOWS, "offline"],
    // no number
    ["io: failed to lookup address information: nodename nor servname provided, or not known", MAC, "offline"],
    ["host not found", WINDOWS, "offline"],
    ["connection failed", MAC, "offline"],
    ["timeout: global", MAC, "timeout"],
    ["curl: (6) Could not resolve host: example.com", MAC, "offline"],
    ["connect ETIMEDOUT 192.0.2.1:443", WINDOWS, "timeout"],
    ["EACCES: permission denied, open '/x'", MAC, "denied"],
    ["ENOSPC: no space left on device, write", MAC, "full"],
  ];

  it("words the common ones in both languages and keeps the original as the detail", () => {
    for (const lang of ["en", "tr"] as const) {
      setCurrentLanguage(lang);
      for (const [s, mac, key] of cases) {
        expect(errorText(s, mac), s).toBe(tt(`err.${key}`));
        expect(errorDetail(s, mac), s).toBe(s);
      }
    }
    expect(errorText(new Error("Permission denied (os error 13)"), MAC)).toBe(tt("err.denied"));
    expect(errorDetail(new Error("Permission denied (os error 13)"), MAC)).toBe("Permission denied (os error 13)");
  });

  it("leaves what it doesn't know as it came", () => {
    const own: [string, boolean][] = [
      // the same number is another error on the other system
      ["Input/output error (os error 5)", MAC],
      ["The data is invalid. (os error 13)", WINDOWS],
      ["The printer is out of paper. (os error 28)", WINDOWS],
      // git's, ssh's and Renviel's own words, which are about something else
      ["git@github.com: Permission denied (publickey).", MAC],
      ["git timed out", MAC],
      ["a turn is already running", MAC],
    ];
    for (const [s, mac] of own) {
      expect(errorText(s, mac), s).toBe(s);
      expect(errorDetail(s, mac), s).toBeUndefined();
    }
  });

  it("words the backend's own codes, with nothing under them", () => {
    expect(errorText("Error: memory:gone")).toBe(tt("ov.memory.gone"));
    expect(errorDetail("memory:gone")).toBeUndefined();
  });
});

describe("toastError", () => {
  it("shows the original under the sentence, after the caller's own line", () => {
    toastError("EACCES: permission denied, open '/x'", { id: "a", description: "Kept." });
    expect(h.error).toHaveBeenLastCalledWith(tt("err.denied"), { id: "a", description: "Kept. EACCES: permission denied, open '/x'" });
    toastError("something else");
    expect(h.error).toHaveBeenLastCalledWith("something else", { description: undefined });
    expect(errorDescription("something else", "Kept.")).toBe("Kept.");
  });

  it("is how a caught error reaches a toast on its own", () => {
    const files = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).filter((f) => /toast\.error\(String\((e|err)\)/.test(files[f]))).toEqual([]);
  });
});
