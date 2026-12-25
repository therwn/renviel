import { describe, expect, it } from "vitest";
import type { RepoBlock, ReviewFeedback } from "./api";
import { t } from "./i18n";
import { multiRepo } from "./locales/multi-repo";
import {
  blockKey,
  extraBlocks,
  inRepository,
  repoFile,
  repoNames,
} from "./lib/multi-repo";
import { reviewFeedbackPrompt } from "./lib/pr";
// the sources, as text (Vite's ?raw): every git call of a block names its folder
import sourceControl from "./components/SourceControl.tsx?raw";
import prPanel from "./components/PrPanel.tsx?raw";
import stageGroups from "./components/StageGroups.tsx?raw";
import apiSource from "./api.ts?raw";

// Source Control with one block per repository (multi_repo.rs): which blocks
// there are, their names, and the prompts about an extra repository — pure rules, no DOM.

const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("tr", k, v);
const block = (folder: string | null, root: string | null = folder, worktree = false): RepoBlock => ({ folder, root, worktree });

describe("the blocks", () => {
  it("are the extra repositories after the session's own, in the backend's order", () => {
    const list = [block(null, "/w/app"), block("/w/api"), block("/w/lib/pkg", "/w/lib")];
    expect(extraBlocks(list).map((b) => b.folder)).toEqual(["/w/api", "/w/lib/pkg"]);
    // nothing listed yet, or only the session's own: no extra block
    expect(extraBlocks(null)).toEqual([]);
    expect(extraBlocks([block(null, "/w/app")])).toEqual([]);
    expect(extraBlocks([block(null, null), block("", "/w/x")])).toEqual([]);
  });

  it("go by their repository", () => {
    expect(blockKey(block("/w/lib/pkg", "/w/lib"))).toBe("/w/lib");
    expect(blockKey(block("/w/api", null))).toBe("/w/api");
    expect(blockKey(block(null, null))).toBe("");
  });

  it("are named by their repository's folder, with a parent where two read the same", () => {
    const names = repoNames("/w/app", [block("/w/api"), block("/x/app"), block("/w/lib/pkg", "/w/lib")]);
    expect(names.get("")).toBe("w/app");
    expect(names.get("/x/app")).toBe("x/app");
    expect(names.get("/w/api")).toBe("api");
    expect(names.get("/w/lib")).toBe("lib");
    // Windows paths
    expect(repoNames("C:\\work\\app", [block("C:\\work\\api")]).get("C:\\work\\api")).toBe("api");
  });
});

describe("prompts about an extra repository", () => {
  it("say which repository they are about", () => {
    expect(inRepository("Fix it.", "/w/api", en)).toBe(`${en("mr.prompt.repo", { path: "/w/api" })}\n\nFix it.`);
    expect(inRepository("Düzeltin.", "/w/api", tr).startsWith(tr("mr.prompt.repo", { path: "/w/api" }))).toBe(true);
    expect(en("mr.prompt.repo", { path: "/w/api" })).toContain("/w/api");
    // the session's own repository: as before
    expect(inRepository("Fix it.", undefined, en)).toBe("Fix it.");
    expect(inRepository("Fix it.", null, en)).toBe("Fix it.");
  });

  it("name an extra repository's files by their absolute path", () => {
    expect(repoFile("/w/api", "routes/a.ts")).toBe("/w/api/routes/a.ts");
    expect(repoFile("/w/api/", "/routes/a.ts")).toBe("/w/api/routes/a.ts");
    expect(repoFile("C:/work/api", "routes/a.ts")).toBe("C:/work/api/routes/a.ts");
    const fb: ReviewFeedback = {
      threads: [{ path: "routes/a.ts", line: 3, start_line: null, author: "ada", body: "Check the code.", replies: [], url: "" }],
      reviews: [],
    } as unknown as ReviewFeedback;
    const out = reviewFeedbackPrompt({ number: 7 }, fb, { root: "/w/api", workdir: "/w/api", outside: true }, en);
    // absolute: never looked up in the session's own folder (main.rs mentioned_files skips it)
    expect(out).toContain("@/w/api/routes/a.ts (");
    // the session's own repository: relative, as before
    const own = reviewFeedbackPrompt({ number: 7 }, fb, { root: "/w/app", workdir: "/w/app" }, en);
    expect(own).toContain("@routes/a.ts (");
    expect(own).not.toContain("/w/app/routes");
  });
});

describe("every git call of a block names its repository", () => {
  // a call that lost its folder would commit, push or merge in the session's
  // own repository from an extra repository's block
  const calls = (src: string) => [...src.matchAll(/api\.(git\w+|draftGitText)\(([^;]*?)\),?\s*(?:confirmDialog|\.catch|;|\)|$)/gm)];

  it("in Source Control and the pull-request section", () => {
    const found = [...calls(sourceControl), ...calls(prPanel)].filter((m) => m[1] !== "gitRepos");
    const names = found.map((m) => m[1]).sort();
    expect(names).toEqual(
      ["draftGitText", "gitCommit", "gitCommitStaged", "gitPr", "gitPrFailingLogs", "gitPrMerge", "gitPrPanel", "gitPrReviewFeedback", "gitPush", "gitStatus", "gitStatus"].sort(),
    );
    // what writes names the branch on the line too: another one checked out
    // meanwhile (the terminal, the agent) is refused, not pushed
    const branched = ["gitCommit", "gitCommitStaged", "gitPr", "gitPush"];
    for (const m of found) expect(m[2].trim().endsWith(branched.includes(m[1]) ? "folder, shown" : "folder"), `${m[1]}(${m[2]})`).toBe(true);
    expect(sourceControl).toContain('const shown = info.branch ?? "";');
    for (const cmd of ["git_commit", "git_commit_staged", "git_push", "git_pr"]) {
      const at = apiSource.indexOf(`("${cmd}", {`);
      expect(apiSource.slice(at, apiSource.indexOf("})", at)), cmd).toMatch(/\bbranch\b/);
    }
  });

  it("in the Staged / Changes groups and their hunk buttons", () => {
    const found = calls(stageGroups);
    expect(found.map((m) => m[1]).sort()).toEqual(["gitApplyHunk", "gitDiscard", "gitStage", "gitStage", "gitStageDiff", "gitStageDiff", "gitUnstage", "gitUnstage"]);
    // the panel's own rows (StageFileRow) are always the session's repository, and say so
    const own = found.filter((m) => m[2].trim().endsWith("undefined"));
    expect(own.map((m) => m[1])).toEqual(["gitStageDiff"]);
    for (const m of found) if (!own.includes(m)) expect(m[2].trim().endsWith("folder"), `${m[1]}(${m[2]})`).toBe(true);
  });

  it("and the API sends it to every command that takes one", () => {
    for (const cmd of ["git_status", "git_commit", "git_commit_staged", "git_stage", "git_unstage", "git_discard", "git_stage_diff", "git_apply_hunk", "git_push", "git_pr", "git_pr_panel", "git_pr_failing_logs", "git_pr_review_feedback", "git_pr_merge", "draft_git_text"]) {
      const at = apiSource.indexOf(`("${cmd}", {`);
      expect(at, cmd).toBeGreaterThan(0);
      const payload = apiSource.slice(at, apiSource.indexOf("})", at));
      expect(payload, cmd).toContain("folder: folder ?? null");
    }
    expect(apiSource).toContain('invoke<RepoBlock[]>("git_repos", { sessionId })');
  });
});

describe("the words", () => {
  it("have no em dash and say the same things in both languages", () => {
    expect(Object.keys(multiRepo.tr).sort()).toEqual(Object.keys(multiRepo.en).sort());
    for (const v of [...Object.values(multiRepo.en), ...Object.values(multiRepo.tr)]) expect(v).not.toContain("—");
    expect(Object.values(multiRepo.tr).join(" ")).not.toMatch(/\b(sen|senin)\b/i);
  });
});
