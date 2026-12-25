// First-run tour — shown once after the first sign-in to people with no
// sessions yet (Settings → About can replay it). Four steps: what Renviel
// is, connect an account (the tiles of Add account; each opens that window at
// its service, which sets the CLI up too), the projects found in the person's
// own Claude Code and Codex chats (lib/projects.ts; none found: a default
// folder, as before), and the handful
// of gestures that make the app click (⌘K, /, @, switch any time, undo,
// second opinion, the menu-bar usage popover). Finishing or skipping sets settings.onboarded.
// Its first step also says what the anonymous usage counts are, with their switch.
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  AtSign,
  Bug,
  Command,
  FolderOpen,
  Gauge,
  Layers,
  Loader2,
  RotateCcw,
  Scale,
  Slash,
  Users,
} from "lucide-react";
import { api, pickDir, Profile, Provider, TerminalProject } from "../api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sameDir } from "@/lib/folder-account";
import { dayAgo, lastChat, preselected, PRESELECT_MAX } from "@/lib/projects";
import { baseName } from "@/lib/platform";
import { TILES } from "@/lib/sign-in";
import { Checkbox } from "@/components/ui/checkbox";
import { Z_TOUR } from "@/lib/layers";
import { currentLang, useT } from "../i18n";
import type { I18nKey } from "../i18n";
import { Switch } from "./SettingsParts";
import { ServiceTile, tileState } from "./ServiceTile";
import DotMatrixLoader from "./DotMatrixLoader";
import { EdgeLight } from "./EdgeLight";

const STEPS = ["welcome", "accounts", "folder", "tips"] as const;
type Step = (typeof STEPS)[number];

interface Props {
  profiles: Profile[];
  defaultWorkdir?: string | null;
  onProfilesRefresh: (p: Profile[]) => void;
  sessions: { profile_id: string }[];
  /** opens the sign-in window at this service */
  onSignIn: (provider: Provider) => void;
  /** the folders already in the session list: offered as such, not to add */
  inList: readonly string[];
  /** finish/skip — the chosen default folder (if changed), the projects to
   *  put in the session list (`at`: last worked in, ms), and, when asked,
   *  the account and the folder to open a first session with. One callback so
   *  settings are written once. */
  onDone: (r: { workdir: string | null; projects: ProjectPick[]; startWith: string | null; startIn: string | null; usageStats?: boolean }) => void;
  /** Settings → Data's "Share anonymous usage counts" as it is now; `onDone`
   *  brings the choice made here (usage_ping.rs sends nothing before that) */
  usageStats?: boolean;
  /** the palette's key as the person set it (Settings → Shortcuts); "" =
   *  turned off, so the tip names no key */
  paletteKey?: string;
}

export interface ProjectPick {
  dir: string;
  at: number;
}

export default function Onboarding(props: Props) {
  const t = useT();
  const [step, setStep] = useState<Step>("welcome");
  const [workdir, setWorkdir] = useState(props.defaultWorkdir ?? "");
  const [stats, setStats] = useState(props.usageStats);
  // a copy built from source is never counted (main.rs official_build)
  const [counted, setCounted] = useState(false);
  useEffect(() => {
    api
      .buildInfo()
      .then((b) => setCounted(b.built > 0))
      .catch(() => {});
  }, []);
  const idx = STEPS.indexOf(step);
  const loggedIn = props.profiles.filter((p) => p.account_hint);
  const go = (d: number) => setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, idx + d))]);

  // the projects step: what was found (null = still looking), the folders the
  // person chose besides, and what is ticked. Read as the tour leaves its
  // first step, so the list is usually there by the time it is reached
  const [found, setFound] = useState<TerminalProject[] | null>(null);
  const [chosen, setChosen] = useState<ProjectPick[]>([]);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef(false);
  const isIn = (dir: string) => props.inList.some((d) => sameDir(d, dir));
  useEffect(() => {
    if (step === "welcome" || asked.current) return;
    asked.current = true;
    api
      .terminalProjects()
      .catch(() => [])
      .then((r) => {
        setFound(r);
        setTicked(new Set(preselected(r).filter((d) => !isIn(d))));
      });
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  const offers: ProjectPick[] = [...chosen, ...(found ?? []).map((p) => ({ dir: p.dir, at: lastChat(p) }))];
  const picks = offers.filter((o) => ticked.has(o.dir));
  const offering = step === "folder" && offers.length > 0;
  // what "Add" took; "Not now", or skipping the tour before it, adds nothing
  const [added, setAdded] = useState<ProjectPick[]>([]);
  const next = (projects: ProjectPick[]) => {
    setAdded(projects);
    go(1);
  };
  const firstDir = workdir.trim() || [...added].sort((a, b) => b.at - a.at)[0]?.dir || "";

  const finish = (start: boolean) => {
    const dir = workdir.trim();
    const changed = !!dir && dir !== (props.defaultWorkdir ?? "");
    props.onDone({
      workdir: changed ? dir : null,
      // the folder chosen because nothing was found is a project like the others
      projects: changed && !isIn(dir) ? [...added, { dir, at: Date.now() }] : added,
      startWith: start && firstDir && loggedIn[0] ? loggedIn[0].id : null,
      startIn: firstDir || null,
      usageStats: stats,
    });
  };

  // the page under the tour can't be reached while it shows: the message box
  // kept the keyboard, and Tab walked through what can't be seen. Dialogs the
  // tour opens (the sign-in window) are the body's own, notices stay clickable
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    const had = document.activeElement as HTMLElement | null;
    const under = [...(el?.parentElement?.children ?? [])].filter((x) => x !== el && !x.matches("[inert]") && !x.querySelector("[data-sonner-toaster]") && !x.matches('section[aria-live="polite"]'));
    for (const x of under) x.toggleAttribute("inert", true);
    return () => {
      for (const x of under) x.removeAttribute("inert");
      if (had?.isConnected) had.focus({ preventScroll: true });
    };
  }, []);
  // the way on has the keyboard at every step, unless something in the tour has it
  useEffect(() => {
    const on = root.current?.querySelector<HTMLElement>("[data-tour-next]");
    // (no going on before an account: the first service then)
    const to = on?.matches(":disabled") ? root.current?.querySelector<HTMLElement>("[data-tile]") : on;
    if (document.activeElement === on || !root.current?.contains(document.activeElement)) to?.focus({ preventScroll: true });
  }, [step]);

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={t("onboard.aria")}
      // fades in with its card rising, like every other dialog: it came in one frame over Welcome
      className={cn("upd-cover fixed inset-0 flex items-center justify-center bg-background/45 p-6 backdrop-blur-md", Z_TOUR)}
      data-tauri-drag-region
    >
      <div className="upd-rise relative flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <EdgeLight />
        {/* progress */}
        <div className="flex items-center gap-3 border-b border-border/70 px-5 py-3">
          <div className="flex flex-1 items-center gap-1.5" aria-hidden>
            {STEPS.map((s, i) => (
              <span
                key={s}
                className={cn(
                  "h-1 flex-1 rounded-full transition-colors duration-300",
                  i <= idx ? "bg-foreground" : "bg-secondary"
                )}
              />
            ))}
          </div>
          <span className="text-caption tabular-nums text-muted-foreground">
            {t("onboard.stepOf", { n: idx + 1, total: STEPS.length })}
          </span>
          <button
            type="button"
            onClick={() => finish(false)}
            className="rounded-md px-2 py-0.5 text-label text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("onboard.skip")}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
          {step === "welcome" && <WelcomeStep stats={counted ? stats : undefined} onStats={setStats} />}
          {step === "accounts" && <AccountsStep {...props} />}
          {step === "folder" &&
            (offering ? (
              <ProjectsStep
                offers={offers}
                found={found ?? []}
                ticked={ticked}
                isIn={isIn}
                onTick={(dirs, on) =>
                  setTicked((cur) => {
                    const s = new Set(cur);
                    for (const d of dirs) {
                      if (on) s.add(d);
                      else s.delete(d);
                    }
                    return s;
                  })
                }
                onChoose={(dir) => {
                  const known = offers.find((o) => sameDir(o.dir, dir))?.dir;
                  if (!known) setChosen((cur) => [{ dir, at: Date.now() }, ...cur]);
                  if (!isIn(dir)) setTicked((cur) => new Set([...cur, known ?? dir]));
                }}
              />
            ) : found === null ? (
              <p role="status" className="flex items-center gap-2 py-10 text-body text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> {t("onboard.p.reading")}
              </p>
            ) : (
              <FolderStep workdir={workdir} setWorkdir={setWorkdir} />
            ))}
          {step === "tips" && <TipsStep paletteKey={props.paletteKey} />}
        </div>

        <div className="flex items-center gap-2 border-t border-border/70 px-5 py-3">
          {idx > 0 && (
            <Button variant="ghost" size="sm" onClick={() => go(-1)}>
              {t("onboard.back")}
            </Button>
          )}
          <span className="flex-1" />
          {step === "accounts" && loggedIn.length === 0 && (
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => go(1)}>
              {t("onboard.later")}
            </Button>
          )}
          {offering && picks.length > 0 && (
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => next([])}>
              {t("onboard.p.later")}
            </Button>
          )}
          {step === "tips" ? (
            firstDir && loggedIn.length > 0 ? (
              <Button size="sm" data-tour-next onClick={() => finish(true)}>
                {t("onboard.startFirst")}
              </Button>
            ) : (
              <Button size="sm" data-tour-next onClick={() => finish(false)}>
                {t("onboard.finish")}
              </Button>
            )
          ) : (
            <Button
              size="sm"
              data-tour-next
              disabled={step === "accounts" && loggedIn.length === 0}
              onClick={() => (step === "folder" ? next(picks) : go(1))}
            >
              {step === "welcome"
                ? t("onboard.start")
                : offering && picks.length > 0
                  ? picks.length === 1
                    ? t("onboard.p.add.one")
                    : t("onboard.p.add", { n: picks.length })
                  : t("onboard.next")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Heading({ title, lead }: { title: string; lead: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-display font-semibold tracking-tight">{title}</h2>
      <p className="mt-1 text-body leading-relaxed text-muted-foreground">{lead}</p>
    </div>
  );
}

function WelcomeStep({ stats, onStats }: { stats?: boolean; onStats: (on: boolean) => void }) {
  const t = useT();
  const points: [typeof Layers, I18nKey, I18nKey][] = [
    [Layers, "onboard.w.one.t", "onboard.w.one.b"],
    [Users, "onboard.w.accounts.t", "onboard.w.accounts.b"],
    [ArrowLeftRight, "onboard.w.switch.t", "onboard.w.switch.b"],
  ];
  return (
    <div>
      <div className="mb-5 flex items-center gap-3">
        <DotMatrixLoader size={44} label="" once />
        <div>
          <h2 className="text-display font-semibold tracking-tight">{t("onboard.w.title")}</h2>
          <p className="text-body text-muted-foreground">{t("onboard.w.lead")}</p>
        </div>
      </div>
      <div className="space-y-2.5">
        {points.map(([Icon, tk, bk]) => (
          <div key={tk} className="flex gap-3 rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
            <Icon className="mt-0.5 size-4 shrink-0 text-ring" aria-hidden />
            <div>
              <div className="text-body font-medium">{t(tk)}</div>
              <div className="text-label leading-snug text-muted-foreground">{t(bk)}</div>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-4 flex items-center gap-1.5 text-label text-muted-foreground">
        <Bug className="size-3.5 shrink-0 text-ring" aria-hidden />
        {t("onboard.w.beta")}
      </p>
      {/* the same words and switch as Settings → Data, said before anything is sent */}
      {stats !== undefined && (
        <div className="mt-4 flex items-center justify-between gap-4 border-t border-border/70 pt-3">
          <div className="min-w-0">
            <div className="text-label font-medium">{t("settings.data.usageStats")}</div>
            <div className="mt-0.5 text-label leading-snug text-muted-foreground">{t("settings.data.usageStatsDesc")}</div>
          </div>
          <Switch label={t("settings.data.usageStats")} checked={stats} onChange={onStats} />
        </div>
      )}
    </div>
  );
}

function AccountsStep({ profiles, sessions, onProfilesRefresh, onSignIn }: Props) {
  const t = useT();
  // a sign-in may end in its terminal after its window was closed
  const waiting = profiles.some((p) => !p.account_hint);
  useEffect(() => {
    if (!waiting) return;
    const h = setInterval(() => {
      if (document.hidden) return;
      api.listProfiles().then(onProfilesRefresh).catch(() => {});
    }, 2500);
    return () => clearInterval(h);
  }, [waiting, onProfilesRefresh]);

  return (
    <div>
      <Heading title={t("onboard.a.title")} lead={t("onboard.a.lead")} />
      <div className="-mx-2 grid grid-cols-4">
        {TILES.map((x) => (
          <ServiceTile
            key={x.provider}
            tile={x}
            state={tileState(x.provider, profiles, sessions)}
            className="h-[120px] transition-colors hover:bg-accent"
            onClick={(e) => {
              // (WebKit gives a clicked button no focus: the window gives it back here)
              e.currentTarget.focus({ preventScroll: true });
              onSignIn(x.provider);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function ProjectsStep({
  offers,
  found,
  ticked,
  isIn,
  onTick,
  onChoose,
}: {
  offers: readonly ProjectPick[];
  found: readonly TerminalProject[];
  ticked: ReadonlySet<string>;
  isIn: (dir: string) => boolean;
  onTick: (dirs: readonly string[], on: boolean) => void;
  onChoose: (dir: string) => void;
}) {
  const t = useT();
  const now = Date.now();
  // what can still be ticked; more than fit on one look get a switch for all
  const free = offers.filter((o) => !isIn(o.dir)).map((o) => o.dir);
  const all = free.every((d) => ticked.has(d));
  return (
    <div>
      <Heading title={t("onboard.p.title")} lead={t("onboard.p.lead")} />
      {free.length > PRESELECT_MAX && (
        <div className="-mt-2 mb-2 flex items-center justify-between gap-3 text-label text-muted-foreground">
          <span className="tabular-nums" role="status">
            {t("onboard.p.picked", { n: free.filter((d) => ticked.has(d)).length, all: free.length })}
          </span>
          <button
            type="button"
            onClick={() => onTick(free, !all)}
            className="rounded-md px-1.5 py-0.5 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t(all ? "onboard.p.none" : "onboard.p.all")}
          </button>
        </div>
      )}
      <ul className="max-h-[300px] divide-y divide-border/60 overflow-y-auto rounded-xl border border-border">
        {offers.map(({ dir, at }) => {
          const chats = found.find((p) => p.dir === dir)?.chats ?? [];
          const has = isIn(dir);
          return (
            <li key={dir}>
              <label className={cn("flex items-center gap-3 px-3.5 py-2.5", has ? "" : "cursor-pointer hover:bg-accent/60")}>
                <Checkbox checked={has || ticked.has(dir)} disabled={has} onChange={(e) => onTick([dir], e.target.checked)} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{baseName(dir)}</span>
                  <span className="block truncate font-mono text-caption text-muted-foreground" title={dir}>
                    {dir}
                  </span>
                </span>
                <span className="shrink-0 text-right text-label text-muted-foreground">
                  {has
                    ? t("onboard.p.have")
                    : chats.length
                      ? `${chats.length === 1 ? t("onboard.p.chats.one") : t("onboard.p.chats", { n: chats.length })} · ${dayAgo(at, now, currentLang())}`
                      : t("onboard.p.chosen")}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-start gap-3 text-label leading-snug text-muted-foreground">
        <span className="flex-1">{t("onboard.p.note")}</span>
        <button
          type="button"
          onClick={async () => {
            const d = await pickDir();
            if (d) onChoose(d);
          }}
          className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FolderOpen className="size-3.5" aria-hidden /> {t("onboard.p.other")}
        </button>
      </div>
    </div>
  );
}

function FolderStep({ workdir, setWorkdir }: { workdir: string; setWorkdir: (d: string) => void }) {
  const t = useT();
  return (
    <div>
      <Heading title={t("onboard.f.title")} lead={t("onboard.f.lead")} />
      <button
        type="button"
        onClick={async () => {
          const d = await pickDir();
          if (d) setWorkdir(d);
        }}
        className={cn(
          "flex w-full items-center gap-3 rounded-xl border px-4 py-4 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          workdir ? "border-ring/50 bg-ring/5" : "border-dashed border-border"
        )}
      >
        <FolderOpen className="size-5 shrink-0 text-ring" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium">{workdir ? t("onboard.f.chosen") : t("onboard.f.pick")}</div>
          <div className="truncate font-mono text-label text-muted-foreground">{workdir || t("onboard.f.hint")}</div>
        </div>
      </button>
      <p className="mt-3 text-label leading-snug text-muted-foreground">{t("onboard.f.note")}</p>
    </div>
  );
}

function TipsStep({ paletteKey }: { paletteKey?: string }) {
  const t = useT();
  const isWin = /Windows/i.test(navigator.userAgent);
  const tips: [typeof Command, string, I18nKey, I18nKey][] = [
    [Command, paletteKey ?? (isWin ? "Ctrl+K" : "⌘K"), "onboard.t.palette.t", "onboard.t.palette.b"],
    [Slash, "/", "onboard.t.slash.t", "onboard.t.slash.b"],
    [AtSign, "@", "onboard.t.mention.t", "onboard.t.mention.b"],
    [ArrowLeftRight, "/switch", "onboard.t.switch.t", "onboard.t.switch.b"],
    [RotateCcw, "/undo", "onboard.t.undo.t", "onboard.t.undo.b"],
    [Scale, "/second", "onboard.t.second.t", "onboard.t.second.b"],
  ];
  return (
    <div>
      <Heading title={t("onboard.t.title")} lead={t("onboard.t.lead")} />
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {tips.map(([Icon, key, tk, bk]) => (
          <div key={tk} className="rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
            <div className="flex items-center gap-2">
              <Icon className="size-3.5 text-ring" aria-hidden />
              <span className="text-body font-medium">{t(tk)}</span>
              {key && (
                <kbd className="ml-auto rounded border border-border bg-background/60 px-1.5 font-mono text-caption text-muted-foreground">
                  {key}
                </kbd>
              )}
            </div>
            <div className="mt-1 text-label leading-snug text-muted-foreground">{t(bk)}</div>
          </div>
        ))}
        {/* the menu-bar / tray usage popover — easy to miss, worth a full row */}
        <div className="flex items-center gap-3 rounded-xl border border-ring/30 bg-ring/5 px-3.5 py-3 sm:col-span-2">
          <Gauge className="size-4 shrink-0 text-ring" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium">{t(isWin ? "onboard.t.usage.tWin" : "onboard.t.usage.t")}</div>
            <div className="mt-0.5 text-label leading-snug text-muted-foreground">
              {t(isWin ? "onboard.t.usage.bWin" : "onboard.t.usage.b")}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
