// Pictures for agents (image_gen.rs): what an import never carries, how an
// account is named, and the rules the backend states.
import { describe, expect, it } from "vitest";
import { IMPORT_NEVER } from "./lib/settings-import";
import { accountName, imageAccounts } from "./lib/image-gen";
import rust from "../src-tauri/src/image_gen.rs?raw";
import tools from "../src-tauri/src/renviel_tools.rs?raw";

describe("image generation", () => {
  it("is never switched on or pointed at an account by an imported file", () => {
    expect(IMPORT_NEVER).toContain("image_gen");
  });

  it("names an account the way the rest of the app does", () => {
    expect(accountName({ provider: "codex", label: "OpenAI", account_hint: "me@work.dev" })).toBe("me@work.dev");
    expect(accountName({ provider: "codex", label: "Work", account_hint: "me@work.dev" })).toBe("Work · me@work.dev");
    expect(accountName({ provider: "codex", label: "OpenAI 2", account_hint: "logged in" })).toBe("OpenAI 2");
  });

  it("offers only ChatGPT-signed Codex accounts", () => {
    const got = imageAccounts([
      { id: "a", provider: "codex", account_hint: "me@x.dev", auth_kind: "oauth" },
      { id: "b", provider: "codex", account_hint: "logged in", auth_kind: "apikey" },
      { id: "c", provider: "codex", account_hint: null, auth_kind: null },
      { id: "d", provider: "claude", account_hint: "me@x.dev", auth_kind: "oauth" },
    ] as const);
    expect(got.map((p) => p.id)).toEqual(["a"]);
  });

  it("asks per session, offers nothing on a read-only turn, and stops with the turn", () => {
    expect(rust).toContain("ask(session, &way, &profile.label)?;");
    expect(rust).toContain('if read_only || settings().is_none_or(|s| s.image_gen.source != "codex")');
    expect(tools).toContain("crate::image_gen::end_turn(session);");
    // an API-key Codex login would bill each picture: always refused, and there
    // is no API-key way of Renviel's own (owner, 2026-10-26)
    expect(rust).toContain('crate::auth_kind(&profile).as_deref() == Some("apikey") {');
    expect(rust).not.toContain("api.openai.com");
    expect(rust).not.toContain("keyring");
  });

  it("gives the tools time for a question and a picture", () => {
    expect(tools).toContain('cmd.env("MCP_TOOL_TIMEOUT", TOOL_TIMEOUT_MS.to_string())');
    expect(tools).toContain("tool_timeout_sec");
  });
});
