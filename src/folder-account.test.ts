import { describe, expect, it } from "vitest";
import type { Profile, ProjectMeta } from "./api";
import { parseSettingsImport, SettingsImportError } from "./lib/settings-import";
import { dirKey, folderAccount, projectKey, sameDir, withFolderAccount, withProjectMeta } from "./lib/folder-account";

const acct = (id: string, quota: null, over: Partial<Profile> = {}): Profile => ({
  id,
  provider: "claude",
  label: id,
  account_hint: `${id}@example.dev`,
  quota,
  created_at: 0,
  ...over,
});

describe("a folder's default account", () => {
  const work = acct("work", null, { provider: "codex" });
  const home = acct("home", null);
  const signedOut = acct("gone", null, { account_hint: null });
  const profiles = [work, home, signedOut];

  it("compares folders the way the sidebar groups them", () => {
    expect(dirKey("/Users/me/app/")).toBe("/Users/me/app");
    expect(dirKey("/Users/me//app")).toBe("/Users/me/app");
    expect(dirKey("  /a/b  ")).toBe("/a/b");
    expect(dirKey("/")).toBe("/");
    // Windows paths: either slash, any case, a drive root keeps its slash
    expect(dirKey("C:\\Work\\App\\")).toBe("c:/work/app");
    expect(dirKey("C:\\")).toBe("c:/");
    expect(dirKey("\\\\server\\Share\\x")).toBe("//server/share/x");
    expect(sameDir("D:\\Code\\api", "d:/code/api/")).toBe(true);
    // Unix paths are case sensitive
    expect(sameDir("/Users/me/App", "/users/me/app")).toBe(false);
    expect(sameDir("/a/b", "/a/c")).toBe(false);
  });

  it("finds the entry for a folder, exact first", () => {
    const projects: Record<string, ProjectMeta> = { "/w/app": { profile_id: "work" }, "/w/app2": {} };
    expect(projectKey(projects, "/w/app")).toBe("/w/app");
    expect(projectKey(projects, "/w/app/")).toBe("/w/app");
    expect(projectKey(projects, "/w/nope")).toBeNull();
    expect(projectKey(projects, "")).toBeNull();
    expect(projectKey(projects, null)).toBeNull();
    expect(projectKey(undefined, "/w/app")).toBeNull();
  });

  it("gives the account set for the folder", () => {
    const projects = { "/w/app": { profile_id: "home" } };
    expect(folderAccount(projects, "/w/app", profiles)).toBe(home);
    // typed with a trailing slash
    expect(folderAccount(projects, "/w/app/", profiles)).toBe(home);
  });

  it("falls back silently: none set, removed, or not signed in", () => {
    expect(folderAccount({}, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { name: "App" } }, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: null } }, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: "removed" } }, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: "gone" } }, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: "work" } }, "/other", profiles)).toBeNull();
    expect(folderAccount(undefined, "/w/app", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: "work" } }, "", profiles)).toBeNull();
    expect(folderAccount({ "/w/app": { profile_id: "work" } }, "/w/app", [])).toBeNull();
  });

  it("sets and clears it without losing the space's look", () => {
    const a = withFolderAccount({ "/w/app": { name: "App", emoji: "🛠", color: "#4ade80" } }, "/w/app", "work");
    expect(a["/w/app"]).toEqual({ name: "App", emoji: "🛠", color: "#4ade80", profile_id: "work" });
    // replaced, not duplicated
    expect(withFolderAccount(a, "/w/app", "home")["/w/app"]?.profile_id).toBe("home");
    // cleared: the look stays
    expect(withFolderAccount(a, "/w/app", null)["/w/app"]).toEqual({ name: "App", emoji: "🛠", color: "#4ade80" });
    // an entry that only held the account goes with it
    const only = withFolderAccount({}, "/w/new", "work");
    expect(only).toEqual({ "/w/new": { profile_id: "work" } });
    expect(withFolderAccount(only, "/w/new", null)).toEqual({});
  });

  it("does not change the settings it was given", () => {
    const before = { "/w/app": { name: "App" } };
    const copy = structuredClone(before);
    withFolderAccount(before, "/w/app", "work");
    withProjectMeta(before, "/w/app", { name: "Other" });
    expect(before).toEqual(copy);
  });

  it("keeps the default account when the Properties dialog saves", () => {
    const projects = { "/w/app": { name: "App", profile_id: "work" } };
    expect(withProjectMeta(projects, "/w/app", { name: "Renamed", emoji: null, color: null })["/w/app"]).toEqual({
      name: "Renamed",
      emoji: null,
      color: null,
      profile_id: "work",
    });
    // its Reset clears the look, not the account
    expect(withProjectMeta(projects, "/w/app", {})["/w/app"]).toEqual({ profile_id: "work" });
    // without one, an empty save drops the entry like before
    expect(withProjectMeta({ "/w/app": { name: "App" } }, "/w/app", {})).toEqual({});
    expect(withProjectMeta({}, "/w/new", { color: "#f87171" })).toEqual({ "/w/new": { color: "#f87171" } });
  });
});

describe("settings import carries the default account", () => {
  const field = (raw: unknown): string | null => {
    try {
      parseSettingsImport(raw);
      return null;
    } catch (e) {
      return e instanceof SettingsImportError ? e.field : "not-settings";
    }
  };

  it("keeps it when set and writes nothing when not", () => {
    const out = parseSettingsImport({
      theme: "dark",
      projects: { "/a": { name: "A", profile_id: "p1" }, "/b": { name: "B" }, "/c": { profile_id: null } },
    });
    expect(out.projects).toEqual({
      "/a": { name: "A", emoji: null, color: null, profile_id: "p1" },
      "/b": { name: "B", emoji: null, color: null },
      "/c": { name: null, emoji: null, color: null },
    });
  });

  it("names a default account of the wrong shape", () => {
    expect(field({ theme: "dark", projects: { "/a": { profile_id: 7 } } })).toBe("projects./a.profile_id");
  });
});
