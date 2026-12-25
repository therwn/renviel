import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { FileStack, Loader2 } from "lucide-react";
import { api } from "../api";
import { currentLang, useT } from "../i18n";
import { shortAgo } from "@/lib/session-row";
import { worktreeStamp } from "@/lib/worktree";
import {
  baseGroups,
  choiceBlocked,
  includedToast,
  nameState,
  shortRef,
  type BranchChoices,
  type BranchRef,
  type IncludeReport,
} from "@/lib/worktree-options";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";

/** What the New session dialog keeps while "Work on its own branch" is
 *  ticked (worktrees.rs WorktreeOptions, through lib/worktree-options.ts). */
export interface WorktreeChoice {
  /** a full ref from the folder's list; null = the current HEAD */
  base: string | null;
  /** the typed branch name; empty = the default stem */
  branch: string;
  /** Start can't go: no repository, no commit, or a name that can't be a branch */
  blocked: boolean;
}

export const NO_CHOICE: WorktreeChoice = { base: null, branch: "", blocked: false };

/** the picker's value for "the current HEAD" (every listed ref starts with refs/) */
const HEAD = "@head";

/** The base to cut the branch folder from and the person's own branch name,
 *  under the New session dialog's "Work on its own branch". The folder's
 *  branches are read once its path rests in the box. */
export function WorktreeOptionsFields({
  workdir,
  value,
  onChange,
}: {
  workdir: string;
  value: WorktreeChoice;
  onChange: (v: WorktreeChoice) => void;
}) {
  const t = useT();
  const ids = useId();
  const [choices, setChoices] = useState<BranchChoices | null>(null);
  const [loading, setLoading] = useState(false);
  // what an empty name becomes: the minute of the click (App's createSession)
  const stamp = worktreeStamp();

  useEffect(() => {
    const dir = workdir.trim();
    setChoices(null);
    if (!dir) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .gitBranchChoices(dir)
        .then((c) => alive && setChoices(c))
        .catch(() => alive && setChoices(null))
        .finally(() => alive && setLoading(false));
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [workdir]);

  const name = nameState(value.branch, choices?.taken ?? []);
  const blocked = choiceBlocked(choices, value.branch);
  // a base the folder now in the box doesn't have goes back to HEAD
  const baseGone = !!value.base && !!choices && !choices.refs.some((r) => r.name === value.base);
  useEffect(() => {
    if (blocked !== value.blocked || baseGone) onChange({ ...value, blocked, base: baseGone ? null : value.base });
  }, [blocked, baseGone, value, onChange]);

  const groups = baseGroups(choices);
  const headLabel = choices?.head
    ? t("wto.base.current", { branch: choices.head })
    : choices?.head_commit
      ? t("wto.base.currentCommit", { commit: choices.head_commit })
      : t("wto.base.head");
  const cantBranch = !choices ? null : !choices.repo ? "wto.base.notRepo" : !choices.has_commit ? "wto.base.noCommit" : null;
  const now = Date.now();
  const lang = currentLang();
  const item = (r: BranchRef) => (
    <SelectItem key={r.name} value={r.name}>
      <span className="truncate font-mono text-label">{r.label}</span>
      {r.when > 0 && <span className="text-caption text-muted-foreground">{shortAgo(r.when * 1000, now, lang)}</span>}
    </SelectItem>
  );
  const nameHint =
    name.kind === "default"
      ? t("wto.name.default", { branch: `renviel/${stamp}` })
      : name.kind === "ok"
        ? t("wto.name.becomes", { branch: name.branch })
        : name.kind === "taken"
          ? t("wto.name.taken", { branch: name.branch })
          : t("wto.name.bad");
  const nameWrong = name.kind === "bad" || name.kind === "taken";

  return (
    <div className="space-y-2.5 rounded-lg border border-border px-3 py-2.5 text-label" data-testid="worktree-options">
      <div className="space-y-1">
        <div id={`${ids}-base`} className="font-medium text-foreground">
          {t("wto.base.label")}
        </div>
        <Select
          value={value.base ?? HEAD}
          onValueChange={(v) => onChange({ ...value, base: v === HEAD ? null : v })}
          disabled={!choices?.has_commit}
        >
          <SelectTrigger size="sm" className="w-full text-label" aria-labelledby={`${ids}-base`}>
            {/* the name alone (the list also says how old each one is) */}
            <SelectValue>
              {value.base ? <span className="truncate font-mono">{shortRef(value.base)}</span> : headLabel}
            </SelectValue>
          </SelectTrigger>
          <SelectContent className="max-h-72">
            <SelectItem value={HEAD}>{headLabel}</SelectItem>
            {groups.local.length > 0 && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>{t("wto.base.local")}</SelectLabel>
                  {groups.local.map(item)}
                </SelectGroup>
              </>
            )}
            {groups.remote.length > 0 && (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>{t("wto.base.remote")}</SelectLabel>
                  {groups.remote.map(item)}
                </SelectGroup>
              </>
            )}
          </SelectContent>
        </Select>
        {loading ? (
          <Hint>
            <Loader2 className="size-3 animate-spin" aria-hidden />
            {t("wto.base.loading")}
          </Hint>
        ) : cantBranch ? (
          <Hint warn>{t(cantBranch)}</Hint>
        ) : choices?.more ? (
          <Hint>{t("wto.base.more", { n: choices.refs.length })}</Hint>
        ) : null}
      </div>
      <div className="space-y-1">
        <label htmlFor={`${ids}-name`} className="block font-medium text-foreground">
          {t("wto.name.label")}
        </label>
        {/* calm focus like every field (a firmer neutral border and a faint
            halo, not the accent ring); the prefix and the name read as one */}
        <InputGroup className="h-8 kbd:has-[[data-slot=input-group-control]:focus-visible]:border-foreground/30 kbd:has-[[data-slot=input-group-control]:focus-visible]:ring-foreground/[0.07]">
          <InputGroupAddon align="inline-start" className="pr-0">
            <InputGroupText className="text-label">renviel/</InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id={`${ids}-name`}
            value={value.branch}
            placeholder={stamp}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            aria-invalid={nameWrong || undefined}
            aria-describedby={`${ids}-name-hint`}
            onChange={(e) => onChange({ ...value, branch: e.target.value })}
            className="pl-0! text-label md:text-label"
          />
        </InputGroup>
        <Hint id={`${ids}-name-hint`} warn={nameWrong}>
          {nameHint}
        </Hint>
      </div>
      {choices?.include_file && (
        <Hint>
          <FileStack className="size-3 shrink-0" aria-hidden />
          {t("wto.include.file")}
        </Hint>
      )}
    </div>
  );
}

function Hint({ children, warn, id }: { children: React.ReactNode; warn?: boolean; id?: string }) {
  return (
    <p id={id} className={cn("flex items-center gap-1.5 text-label leading-snug", warn ? "text-warn" : "text-muted-foreground")}>
      {children}
    </p>
  );
}

/** Says once what `.worktreeinclude` copied into a new branch folder (null =
 *  the repository has no such file: nothing to say). */
export function showIncluded(report: IncludeReport | null | undefined) {
  const note = includedToast(report);
  if (!note) return;
  const show = note.tone === "success" ? toast.success : toast.info;
  show(note.title, { description: note.detail });
}
