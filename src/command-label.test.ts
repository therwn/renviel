// The chat names a command an agent ran in plain words (lib/command-label.ts);
// the exact line stays in the opened row.
import { describe, expect, it } from "vitest";
import { commandLabel, unwrapShell } from "./lib/command-label";
import { setCurrentLanguage, tt } from "./i18n";

describe("command labels", () => {
  setCurrentLanguage("en");
  const say = (c: string) => commandLabel(c, tt);

  it("takes off the shell wrapper Codex puts on every command", () => {
    expect(unwrapShell(`/bin/zsh -lc "npm test"`)).toBe("npm test");
    expect(unwrapShell(`bash -c 'ls -la'`)).toBe("ls -la");
    expect(unwrapShell(`C:\\Windows\\System32\\bash.exe -c "ls"`)).toBe("ls");
    expect(unwrapShell("python3 -c 'print(1)'")).toBe("python3 -c 'print(1)'");
  });

  it("says what a command did, without paths or flags", () => {
    expect(say(`/bin/zsh -lc "cd /Users/me/Desktop/Renviel && sed -n '1,120p' src-tauri/src/installer.rs"`)).toBe("Read installer.rs");
    expect(say(`/bin/zsh -lc "rg -n 'install_cli' src"`)).toBe("Searched for “install_cli”");
    expect(say(`/bin/zsh -lc "ls -la"`)).toBe("Listed the files");
    expect(say(`ls src/components`)).toBe("Listed the files in components");
    expect(say(`/bin/zsh -lc "git status --short"`)).toBe("Checked the git status");
    expect(say(`git diff HEAD -- src`)).toBe("Looked at the changes");
    expect(say(`npx vitest run src/foo.test.ts`)).toBe("Ran the tests");
    expect(say(`npm run build`)).toBe("Built the project");
    expect(say(`cargo clippy --all-targets`)).toBe("Checked the code");
    expect(say(`npm install`)).toBe("Installed packages");
    expect(say(`mkdir -p /Users/me/x/new-folder`)).toBe("Created new-folder");
    expect(say(`python3 /Users/me/scripts/fix.py --dry`)).toBe("Ran fix.py");
    expect(say(`cat package.json | jq .version`)).toBe("Read package.json");
    expect(say(`FOO=1 curl -s https://example.com/a/b`)).toBe("Ran curl");
  });

  it("speaks Turkish too", () => {
    setCurrentLanguage("tr");
    expect(commandLabel(`/bin/zsh -lc "cat README.md"`, tt)).toBe("README.md okundu");
    setCurrentLanguage("en");
  });
});
