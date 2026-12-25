import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowRightLeft, Check, ChevronLeft, ChevronRight, Plus, RotateCcw, Search, Star, Zap } from "lucide-react";
import { toast } from "sonner";
import { api, type ModelInfo, type Profile, type Provider, type Settings } from "../api";
import { providerName, providerSpec } from "../providers";
import { accountLine, accountName } from "@/lib/account-name";
import { defaultModelFor, effortLabel, effortModel, effortOptionsFor, favoriteModels, isFavorite, isThinkingOff, middleEffortIndex, modelInUse, modelName, shownEffort, shownModel, typedModelId, unlistedModel, watchModels, type Configured } from "@/lib/models";
import { cliUpdateRefusal } from "@/lib/cli-updates";
import { useInstallsRunning } from "@/lib/installs";
import { isMod, modKey } from "@/lib/platform";
import { tightestWindow } from "@/lib/quota-warn";
import { windowLeft } from "./usage-ui";
import { modelSections, pickPlan, pickerGroups, pickerOrder, stepAccount } from "@/lib/account-model-picker";
import { windowAside } from "@/lib/context-window";
import { cn } from "@/lib/utils";
import { useT } from "../i18n";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProviderLogo } from "./Sidebar";

/** the provider's "Recent" slugs (a per-viewer convenience — may be empty) */
function readRecentModels(provider: Provider): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(`recentModels:${provider}`) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function rememberRecent(provider: Provider, slug: string) {
  const next = [slug, ...readRecentModels(provider).filter((s) => s !== slug)].slice(0, 3);
  try {
    localStorage.setItem(`recentModels:${provider}`, JSON.stringify(next));
  } catch {
    // storage can be unavailable — recents are only a convenience
  }
}

/** The room a panel keeps from the window's top: the traffic lights' clearance
 *  dialogs keep (`--dialog-clear` in styles.css, `--tl-cy` + 16px), else 12px. */
function topClearance(): number {
  try {
    const css = getComputedStyle(document.documentElement);
    const own = parseFloat(css.getPropertyValue("--dialog-clear"));
    if (Number.isFinite(own)) return own;
    const cy = parseFloat(css.getPropertyValue("--tl-cy"));
    return Number.isFinite(cy) ? cy + 16 : 12;
  } catch {
    return 12;
  }
}

/** the models layer's height, px (its class says it in rem: h-[26rem]) */
const PANEL_HEIGHT = 416;

/** one model row of the right column (search results, recents, a typed id) */
interface Row {
  key: string;
  slug: string;
  label: string;
  /** the context window, a typed id's hint */
  aside?: string;
  title?: string;
}

/**
 * The composer's one picker for the account and its model (2026-11-14:
 * both are chosen in one place): one chip (the provider's mark, the
 * model, its effort) and one panel, the accounts grouped by provider at the
 * left and the browsed account's models and the effort at the right (stacked
 * on a narrow window). There is no "Auto" row: the model shown is the
 * session's, else the Settings default, else the one the account's list marks
 * as what its CLI runs, else the one its last turn ran, else "Chosen by the
 * CLI" (lib/models.ts `shownModel`). Picking
 * a model of another account switches the session to it (the usual handoff,
 * refused mid-turn) and then sets that model.
 */
/** A pick that switched the session to another provider remounts the picker
 *  (Chat keys it by provider), so Radix can't give focus back to the old chip:
 *  the new one takes it when it mounts within a moment (keyboard users keep
 *  their place). Keyed by the session's own account the switch went to. */
let refocusChipFor: { id: string; at: number } | null = null;

export function AccountModelPicker({
  profiles,
  currentId,
  provider,
  models,
  accountGone,
  running,
  afterLimit,
  value,
  lastModel,
  configured,
  settingsModel,
  settingsModels,
  permModes,
  effort,
  settingsEffort,
  onSwitch,
  onModel,
  onEffort,
  favorites,
  onToggleFavorite,
  openSignal,
  fast,
  onAddAccount,
}: {
  profiles: Profile[];
  /** the session's account */
  currentId: string;
  /** the session's provider */
  provider: Provider;
  /** the session's account's catalog — null while it loads */
  models: ModelInfo[] | null;
  /** the session's account was removed — nothing is loading (or will) */
  accountGone?: boolean;
  /** a turn runs: switching waits for its end (the note needs its result) */
  running: boolean;
  /** the transcript ends at a usage limit: another account of the same
   *  provider is said to be getting around it */
  afterLimit: boolean;
  /** the session's own pick (null = the default below applies) */
  value: string | null;
  /** the model the CLI reported for the session's last turn: named when the
   *  account's list marks no default (`shownModel`) */
  lastModel?: string | null;
  /** what the session's CLI setup names (a project's settings), before the
   *  listing's mark (`useConfiguredModel`) */
  configured?: Configured;
  /** what the session runs when it picks none (`defaultModelFor`) */
  settingsModel: string | null;
  /** Settings → Models defaults, for the other accounts' rows */
  settingsModels?: Settings["models"];
  /** each provider's own mode (Settings `permissions`), named before a switch:
   *  it isn't carried over, so the other account may ask for less */
  permModes?: Settings["permissions"];
  effort: string | null;
  /** Settings → Models default (sent when no session effort) */
  settingsEffort: string | null;
  /** resolves to whether the session is on that account now */
  onSwitch: (profileId: string) => void | Promise<boolean | void>;
  /** `efforts` = the levels the newly effective model accepts */
  onModel: (m: string | null, efforts?: string[]) => void;
  onEffort: (e: string | null) => void;
  /** starred models (Settings `model_favorites`): a Favourites section on top */
  favorites?: Settings["model_favorites"];
  /** star / unstar a model (absent: the stars are shown, not changed) */
  onToggleFavorite?: (provider: Provider, slug: string) => void;
  /** a new number opens the panel (⌘⇧M in the chat) */
  openSignal?: number;
  /** the session's Fast mode, on an account that has one (fast_mode.rs) */
  fast?: { on: boolean; onChange: (on: boolean) => void } | null;
  /** "Add account…" at the foot of the models (App's Add account dialog) */
  onAddAccount?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /** Two layers in one panel (owner, 2026-11-27, approved draft): the
   *  effort in front, the accounts and
   *  their models behind it. A chip click opens the front, ⌘⇧M the back. */
  const [layer, setLayer] = useState<"level" | "models">("level");
  /** a model of another account waiting for the person's yes (the handoff) */
  const [pending, setPending] = useState<string | null>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  /** Where the panel hangs while it is open: the chip as wide as it was when it
   *  opened, held at its right edge (the chip sits at the right of its row, so a
   *  longer model or level name moves its LEFT edge). Anchored to the chip
   *  itself the panel slid 50px with every level, out from under the pointer
   *  that was dragging the slider, and the level flickered back and forth. */
  const openWidth = useRef(0);
  const lastRect = useRef<DOMRect | null>(null);
  const anchor = useRef({
    getBoundingClientRect: () => {
      const c = chipRef.current?.getBoundingClientRect();
      // a chip that is gone (its panel fades out) leaves the panel where it was
      if (c?.width) lastRect.current = new DOMRect(c.right - openWidth.current, c.top, openWidth.current, c.height);
      return lastRect.current ?? new DOMRect();
    },
  });
  /** upward from the chat's composer; downward where the chip sits high (the
   *  start view) and a full list has more room below */
  const [side, setSide] = useState<"top" | "bottom">("top");
  const openPanel = () => {
    const c = chipRef.current?.getBoundingClientRect();
    openWidth.current = c?.width ?? 0;
    if (c) {
      const above = c.top - topClearance();
      setSide(above >= PANEL_HEIGHT || above >= window.innerHeight - c.bottom ? "top" : "bottom");
    }
    setOpen(true);
  };
  // ⌘⇧M: the chat asks the panel to open (never on the first render)
  const seenSignal = useRef(openSignal);
  useEffect(() => {
    if (openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    setLayer("models");
    setQuery("");
    setPending(null);
    openPanel();
  }, [openSignal]);
  const [query, setQuery] = useState("");
  /** the account whose models the right column shows */
  const [browse, setBrowse] = useState(currentId);
  /** the highlighted model row (keyboard), an index into `rows` */
  const [active, setActive] = useState(0);
  const groups = useMemo(() => pickerGroups(profiles, currentId), [profiles, currentId]);
  const order = useMemo(() => pickerOrder(groups), [groups]);
  const current = profiles.find((p) => p.id === currentId);
  const browsed = profiles.find((p) => p.id === browse) ?? current;
  const isCurrent = !browsed || browsed.id === currentId;
  const bProvider = browsed?.provider ?? provider;
  const spec = providerSpec(bProvider);
  const ownSpec = providerSpec(provider);

  // another account's catalog, read when it is browsed (cached per account)
  const [other, setOther] = useState<{ id: string; list: ModelInfo[] } | null>(null);
  useEffect(() => {
    if (!open || isCurrent || !browsed) return;
    return watchModels(browsed.provider, browsed.id, (list) => setOther({ id: browsed.id, list }));
  }, [open, isCurrent, browsed]);
  const list: ModelInfo[] | null = isCurrent ? models : other?.id === browsed?.id ? other.list : null;

  // ONE shown model and ONE shown effort for the session's account, as the
  // turn sends them (engine::model_for_profile / applied_effort)
  const effective = value ?? settingsModel;
  const shown = shownModel(effective, models, lastModel, configured);
  const shownInfo = shown ? models?.find((m) => m.slug === shown) : undefined;
  const effortOptions = effortOptionsFor(provider, models, effortModel(effective, shown, configured));
  const chosen = effort && effortOptions.includes(effort) ? effort : null;
  const effLabel = shownEffort(effortOptions, effort, settingsEffort, shownInfo?.default_effort);
  const effIdx = effLabel ? Math.max(0, effortOptions.indexOf(effLabel)) : 0;
  // the top level (max / xhigh) shimmers violet, like its pixel field
  const effTop = effIdx === effortOptions.length - 1 && effortOptions.length > 2;
  // thinking off wears no effect: it is the absence of the ladder
  const effTier = isThinkingOff(effLabel) ? 0 : effortTier(effIdx, effortOptions.length);

  // the browsed account's own default (what it runs when nothing is picked)
  const bDefault = isCurrent ? effective : defaultModelFor(browsed, settingsModels);
  // the question before a switch: the provider beside the name (one email is
  // often signed in to several) and the mode this session will run in there
  const switchTo = browsed ? [...new Set([providerName(browsed.provider), accountName(browsed)])].join(" · ") : "";
  const switchPerm = browsed && permModes && browsed.provider !== provider ? (permModes[browsed.provider] || providerSpec(browsed.provider).defaultPerm) : null;
  const switchOption = browsed && switchPerm ? providerSpec(browsed.provider).perm.find((o) => o.id === switchPerm) : undefined;
  const switchMode = switchOption ? (switchOption.labelKey ? t(switchOption.labelKey) : switchOption.label) : null;
  const bShown = shownModel(bDefault, list);
  const q = query.trim();
  const typedOnly = list !== null && list.length === 0;
  const typedId = typedModelId(list, query);
  const unlisted = isCurrent ? unlistedModel(models, effective) : null;
  const filtered = (list ?? []).filter((m) => !q || `${m.slug} ${m.display_name}`.toLowerCase().includes(q.toLowerCase()));
  const recent = useMemo(() => (open ? readRecentModels(bProvider) : []), [open, bProvider]);
  // the starred ones first, then the recent ones that aren't starred
  const favRows = q ? [] : favoriteModels(favorites, bProvider, list);
  const { recent: recentRows, rest } = q ? { recent: [], rest: filtered } : modelSections(filtered, favRows, recent);
  const asRow = (m: ModelInfo, prefix: string): Row => ({
    key: `${prefix}${m.slug}`,
    slug: m.slug,
    label: m.display_name,
    aside: windowAside(m) ?? undefined,
    title: m.description || undefined,
  });
  const rows: Row[] = [
    ...(unlisted && !q ? [{ key: `u:${unlisted}`, slug: unlisted, label: unlisted }] : []),
    ...favRows.map((m) => asRow(m, "f:")),
    ...recentRows.map((m) => asRow(m, "r:")),
    ...rest.map((m) => asRow(m, "m:")),
    ...(typedId ? [{ key: `t:${typedId}`, slug: typedId, label: t("chat.model.custom", { id: typedId }) }] : []),
  ];
  const blocked = !isCurrent && running;

  // (the Input component takes no ref: its box is looked up)
  const searchBoxRef = useRef<HTMLLabelElement>(null);
  const searchInput = () => searchBoxRef.current?.querySelector("input") ?? null;
  const accountRefs = useRef(new Map<string, HTMLButtonElement>());
  const listRef = useRef<HTMLDivElement>(null);

  // a fresh opening starts on the session's own account
  useEffect(() => {
    if (!open) return;
    setBrowse(currentId);
    setQuery("");
  }, [open, currentId]);
  // the highlight starts on the shown model, and follows the search
  useEffect(() => {
    const i = rows.findIndex((r) => r.slug === bShown);
    setActive(q ? 0 : Math.max(0, i));
    // rows is rebuilt every render: its length and the browsed account decide
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browse, q, rows.length, bShown]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // the search and a waiting handoff are cleared as it opens, not as it
  // closes: the closing panel fades out showing what it showed (a cleared
  // search filled the fading list with every model)
  const close = () => setOpen(false);

  const pick = async (slug: string, confirmed = false) => {
    if (!browsed && !accountGone) return;
    if (blocked) return;
    const target = browsed ?? { id: currentId };
    const plan = pickPlan(target, currentId, slug, bDefault, list);
    // another account: asked first, never done by a stray click or Enter
    if (plan.switchTo && !confirmed) {
      setPending(slug);
      return;
    }
    close();
    if (plan.switchTo) {
      refocusChipFor = { id: plan.switchTo, at: Date.now() };
      const ok = await onSwitch(plan.switchTo);
      if (ok === false) return;
    }
    // after a switch too: the switch alone can leave the old model behind
    // (pickPlan); either way the model in effect is now `slug`
    onModel(plan.model, list ? effortOptionsFor(bProvider, list, slug) : undefined);
    if (list?.some((m) => m.slug === slug)) rememberRecent(bProvider, slug);
  };
  /** a provider without a model flag: the account itself is the pick */
  const switchOnly = async () => {
    if (!browsed || isCurrent || running) return;
    close();
    refocusChipFor = { id: browsed.id, at: Date.now() };
    await onSwitch(browsed.id);
  };
  useEffect(() => {
    const r = refocusChipFor;
    if (r && r.id === currentId && Date.now() - r.at < 5000) {
      refocusChipFor = null;
      chipRef.current?.focus();
    }
  }, [currentId]);

  const focusAccount = (id: string) => accountRefs.current.get(id)?.focus();
  const intoModels = () => {
    const input = searchInput();
    if (input) input.focus();
    else listRef.current?.querySelector<HTMLElement>("button")?.focus();
  };
  const onAccountKey = (e: KeyboardEvent, p: Profile) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = stepAccount(order, p.id, e.key === "ArrowRight" ? 1 : -1);
      if (next) {
        setBrowse(next.id);
        focusAccount(next.id);
      }
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const next = e.key === "Home" ? order[0] : order[order.length - 1];
      if (next) {
        setBrowse(next.id);
        focusAccount(next.id);
      }
    } else if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setBrowse(p.id);
      // the models column renders for the new account first
      requestAnimationFrame(intoModels);
    }
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || (e.key === "ArrowUp" && (query || active > 0))) {
      e.preventDefault();
      if (!rows.length) return;
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === "Home" && !query) {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End" && !query) {
      e.preventDefault();
      setActive(Math.max(0, rows.length - 1));
    } else if (isMod(e) && e.key.toLowerCase() === "d") {
      // ⌘D / Ctrl+D: star the highlighted model (the browsers' bookmark key)
      e.preventDefault();
      const r = rows[active];
      if (r && onToggleFavorite && starrable(r)) onToggleFavorite(bProvider, r.slug);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = rows[active];
      if (r) void pick(r.slug);
    } else if (e.key === "ArrowUp" && !query && active === 0) {
      e.preventDefault();
      focusAccount(browse);
    }
  };

  // a CLI without a model flag: the chip is the account and its effort
  // a list that marks nothing (or that couldn't be read) and no turn yet: the
  // CLI picks, said as such: a level alone names nothing
  // (never a row it might not run)
  // (a removed account runs nothing: no name beside a logo that isn't its own)
  const fullLabel = ownSpec.model && !accountGone
    ? (shown ? modelInUse(shownInfo, shown) : models ? t("chat.model.cliChoice") : null)
    : null;
  // Pi's rows are "model · service": the button has the model, its hint the service
  const modelLabel = fullLabel && shown && provider === "pi" ? modelName(shown.slice(shown.indexOf("/") + 1)) : fullLabel;
  const accountText = current ? accountLine(current, profiles) : "";
  const showEffortChip = !!effLabel && ownSpec.effort && effortOptions.length > 1;
  /** a model the CLI lists can be starred (not a typed id or an unlisted one) */
  const starrable = (r: Row) => r.key.startsWith("m:") || r.key.startsWith("f:") || r.key.startsWith("r:");
  const optionId = (i: number) => `amp-row-${i}`;

  // the front exists when there is an effort or a Fast mode to set; else the
  // chip opens on the models
  const hasFront = (ownSpec.effort && effortOptions.length > 0) || !!fast;
  const shownLayer = hasFront ? layer : "models";
  const pendingRow = pending ? rows.find((r) => r.slug === pending) : undefined;
  // this picker's own panel: with split panes, another picker's panel may
  // still be fading out in the document (a document-wide lookup focused it,
  // and the new panel closed on that focus)
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panel = () => panelRef.current;
  const toModels = () => {
    setLayer("models");
    requestAnimationFrame(() => (searchInput() ? intoModels() : focusAccount(browse)));
  };
  const toFront = () => {
    setPending(null);
    setQuery("");
    setLayer("level");
    requestAnimationFrame(() => panel()?.querySelector<HTMLElement>('[role="slider"], [data-front-focus]')?.focus());
  };
  /** an account's tightest live window, as % left (null: no snapshot) */
  const leftOf = (p: Profile) => {
    const w = tightestWindow(p.quota);
    return w ? Math.round(windowLeft(w)) : null;
  };
  const ROUND = "grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60";

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setLayer("level");
          setQuery("");
          setPending(null);
          openPanel();
        } else close();
      }}
    >
      <PopoverAnchor virtualRef={anchor} />
      <PopoverTrigger asChild>
        <button
          ref={chipRef}
          aria-label={`${t("chat.picker.aria")}: ${[accountText, fullLabel, showEffortChip ? effortLabel(effLabel, t) : null].filter(Boolean).join(" · ")}`}
          title={[accountText, fullLabel !== modelLabel && fullLabel].filter(Boolean).join("\n") || undefined}
          data-testid="account-model-chip"
          className="ml-auto flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-caption text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          <ProviderLogo provider={provider} />
          {modelLabel && <span className="max-w-40 truncate">{modelLabel}</span>}
          {fast?.on && <Zap aria-label={t("composer.fastOn")} className="size-3.5 text-warn" />}
          {!ownSpec.model && showEffortChip && <Zap className={cn("size-3.5", effTop && "text-[hsl(262_83%_70%)]")} />}
          {/* the dot apart from the level: the same gap on both its sides */}
          {modelLabel && showEffortChip && <span aria-hidden className="-mx-0.5 @max-md/chat:hidden">·</span>}
          {showEffortChip && (
            // the sheen plays twice when the level changes, then rests
            // (styles.css `.effort-chip`): keyed so a new level replays it
            <span
              key={effLabel}
              className={cn("effort-chip @max-md/chat:hidden", effortTextClass(effTier))}
              data-tier={effTier || undefined}
              style={effortLook(effIdx, effortOptions.length)}
            >
              {effortLabel(effLabel, t)}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side={side}
        ref={panelRef}
        // the same while it fades out (12 when closed moved the closing panel)
        collisionPadding={{ top: topClearance(), right: 12, bottom: 12, left: 12 }}
        data-testid="account-model-panel"
        data-layer={shownLayer}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          requestAnimationFrame(() => {
            if (shownLayer === "level") panel()?.querySelector<HTMLElement>('[role="slider"], [data-front-focus]')?.focus();
            else if (accountRefs.current.get(currentId) && !searchInput()) focusAccount(currentId);
            else intoModels();
          });
        }}
        // Esc steps back before it closes: the handoff question, then the models
        onEscapeKeyDown={(e) => {
          if (pending) {
            e.preventDefault();
            setPending(null);
          } else if (shownLayer === "models" && hasFront) {
            e.preventDefault();
            toFront();
          }
        }}
        className={cn(
          "group/panel flex max-h-[min(30rem,var(--radix-popover-content-available-height))] w-[21.5rem] max-w-[min(21.5rem,var(--radix-popover-content-available-width))] flex-col overflow-hidden rounded-3xl p-0",
          // one height for every account's list and every search: the panel grows
          // away from the chip, so a shorter list moved the tabs and the search
          // box while they were being used
          shownLayer === "models" && spec.model && "h-[26rem]"
        )}
      >
        {shownLayer === "level" ? (
          // the front: the level, and the model it belongs to (a click goes back to the models)
          <div key="level" className="picker-layer-in-left flex flex-col px-1 pb-1" data-testid="picker-front">
            {/* centred over the slider (owner, 2026-12-25): the model with its
                level under it, the reset and Fast mode in slots of one size at
                the two ends, so what comes and goes there moves nothing */}
            <div className="grid grid-cols-[2rem_minmax(0,1fr)_2rem] items-center gap-1 px-2 pt-3">
              {chosen ? (
                <button type="button" aria-label={t("chat.effort.resetAria")} title={t("chat.effort.resetTitle")} onClick={() => onEffort(null)} className={ROUND}>
                  <RotateCcw className="size-4" />
                </button>
              ) : (
                <span aria-hidden />
              )}
              <button
                type="button"
                onClick={toModels}
                data-front-focus={!ownSpec.effort || effortOptions.length < 2 ? "" : undefined}
                aria-label={`${t("chat.picker.toModels")}: ${[modelLabel ?? accountText, showEffortChip ? effortLabel(effLabel, t) : null].filter(Boolean).join(" · ")}`}
                title={t("chat.picker.toModels")}
                data-testid="picker-title"
                className="flex min-w-0 max-w-full flex-col items-center justify-self-center rounded-2xl px-3 py-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                {/* the model over its level (owner, 2026-12-24) */}
                <span className="flex max-w-full items-center gap-1.5">
                  <ProviderLogo provider={provider} className="size-4" />
                  <span className="min-w-0 truncate text-body font-semibold leading-5" data-testid="picker-model">
                    {modelLabel ?? accountText}
                  </span>
                  <ChevronRight className="-ml-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                </span>
                {showEffortChip && (
                  // the top level spends more of the plan: said beside its name
                  <span className="flex max-w-full items-center gap-1 text-label leading-4">
                    <span
                      className={cn("shrink-0 font-medium", effortTextClass(effTier))}
                      data-tier={effTier || undefined}
                      style={effortLook(effIdx, effortOptions.length)}
                      data-testid="effort-level"
                    >
                      {effortLabel(effLabel, t)}
                    </span>
                    {effTop && (
                      <span className="min-w-0 truncate text-caption text-warn" data-testid="effort-top-warning">
                        · {t("chat.effort.topWarn")}
                      </span>
                    )}
                  </span>
                )}
              </button>
              {fast && (
                <button
                  type="button"
                  aria-pressed={fast.on}
                  aria-label={t("composer.fast")}
                  title={`${t("composer.fast")}: ${t("composer.fastDesc")}`}
                  onClick={() => fast.onChange(!fast.on)}
                  data-testid="fast-mode"
                  className={cn(ROUND, fast.on && "bg-warn/12 text-warn hover:text-warn")}
                >
                  <Zap className="size-4" />
                </button>
              )}
            </div>
            {ownSpec.effort && (
              <EffortSection
                models={models}
                hasModel={ownSpec.model}
                options={effortOptions}
                value={effLabel}
                defaultValue={shownInfo?.default_effort ?? null}
                onEffort={onEffort}
              />
            )}
          </div>
        ) : (
          // the back: the accounts as a row of tabs, the browsed one's models
          <div key="models" className={cn("flex min-h-0 flex-1 flex-col", hasFront && "picker-layer-in-right")} data-testid="picker-models">
            <div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2.5">
              {hasFront && (
                <button type="button" onClick={toFront} aria-label={t("chat.picker.back")} title={t("chat.picker.back")} className={ROUND}>
                  <ChevronLeft className="size-4" />
                </button>
              )}
              {spec.model && list !== null ? (
                <label ref={searchBoxRef} className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full bg-secondary px-3 text-muted-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/60">
                  <Search className="size-3.5 shrink-0" aria-hidden />
                  <input
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPending(null);
                    }}
                    onKeyDown={onSearchKey}
                    role="combobox"
                    aria-expanded
                    aria-controls="amp-model-list"
                    aria-activedescendant={rows[active] ? optionId(active) : undefined}
                    placeholder={t(typedOnly ? "chat.model.customPlaceholder" : "chat.model.searchOrType")}
                    aria-label={t(typedOnly ? "chat.model.customPlaceholder" : "chat.model.searchOrType")}
                    className="min-w-0 flex-1 bg-transparent text-label text-foreground outline-none placeholder:text-muted-foreground"
                  />
                </label>
              ) : (
                <span id="amp-models" className="flex-1 px-1 text-label text-muted-foreground">
                  {t("chat.picker.account")}
                </span>
              )}
            </div>
            {/* the accounts: a row of tabs, the limit as a ring, a dot on the session's own */}
            <div role="tablist" aria-label={t("chat.accounts.heading")} className="flex shrink-0 gap-1 overflow-x-auto px-2.5 pb-2 [scrollbar-width:none]">
              {order.map((p) => {
                const mine = p.id === currentId;
                const on = p.id === browsed?.id;
                const left = leftOf(p);
                return (
                  <button
                    key={p.id}
                    ref={(el) => {
                      if (el) accountRefs.current.set(p.id, el);
                      else accountRefs.current.delete(p.id);
                    }}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-current={mine || undefined}
                    tabIndex={on ? 0 : -1}
                    onClick={() => {
                      setBrowse(p.id);
                      setPending(null);
                    }}
                    onKeyDown={(e) => onAccountKey(e, p)}
                    title={[accountLine(p, profiles), left != null ? t("chat.picker.left", { name: accountName(p), n: left }) : null, mine ? t("chat.picker.here") : null].filter(Boolean).join(" · ")}
                    data-account={p.id}
                    className={cn(
                      "flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-transparent pl-1.5 pr-2.5 text-label text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60",
                      on && "border-border bg-accent text-foreground"
                    )}
                  >
                    <ProviderLogo provider={p.provider} />
                    <span className="max-w-28 truncate">{accountName(p)}</span>
                    <LimitRing left={left} />
                    {mine && <span aria-hidden className="size-1.5 rounded-full bg-ring" />}
                  </button>
                );
              })}
            </div>
            {/* what a switch to the browsed account means (no usage line here:
                owner, 2026-11-27 — the tabs' rings say what is left) */}
            {browsed && (browsed.auth_kind === "apikey" || !isCurrent) && (
              <div className="shrink-0 space-y-0.5 px-4 pb-1.5 text-caption leading-snug text-muted-foreground">
                {browsed.auth_kind === "apikey" && <div className="font-medium text-warn">{t("chat.accounts.apiKey")}</div>}
                {afterLimit && !isCurrent && browsed.provider === current?.provider && <div className="text-warn">{t("chat.accounts.sameProviderLimit", { name: providerName(provider) })}</div>}
                {!isCurrent && (
                  <div className={cn("flex items-start gap-1.5", blocked && "text-warn")}>
                    <ArrowRightLeft className="mt-px size-3 shrink-0" aria-hidden />
                    {t(blocked ? "chat.picker.busy" : spec.model ? "chat.picker.switchHint" : "chat.picker.switchHintNoModel")}
                  </div>
                )}
              </div>
            )}
            {/* a model of another account: asked, then switched with the handoff */}
            {pending && browsed && (
              <div className="mx-2.5 mb-2 shrink-0 rounded-2xl border border-border bg-secondary/60 p-3" data-testid="picker-confirm" role="alertdialog" aria-label={t("chat.picker.confirm", { to: switchTo })}>
                <div className="text-label font-medium">{t("chat.picker.confirm", { to: switchTo })}</div>
                <div className="mt-0.5 text-caption leading-snug text-muted-foreground">
                  {t("chat.picker.confirmBody", { model: pendingRow?.label ?? pending })}
                  {switchMode && <> {t("chat.picker.confirmMode", { mode: switchMode })}</>}
                </div>
                <div className="mt-2.5 flex justify-end gap-1.5">
                  <button type="button" onClick={() => setPending(null)} className="h-7 rounded-full border border-border px-3 text-label hover:bg-accent">
                    {t("chat.picker.confirmCancel")}
                  </button>
                  <button type="button" autoFocus onClick={() => void pick(pending, true)} disabled={blocked} className="h-7 rounded-full bg-primary px-3 text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                    {t("chat.picker.confirmGo")}
                  </button>
                </div>
              </div>
            )}
            {spec.model ? (
              <div
                ref={listRef}
                id="amp-model-list"
                role="listbox"
                aria-label={t("chat.model.heading")}
                className="min-h-24 flex-1 overflow-y-auto border-t border-border/60 px-1.5 pb-2.5 pt-1.5"
              >
                {list === null ? (
                  <Note text={t(isCurrent && accountGone ? "chat.model.accountGone" : "chat.model.loading")} />
                ) : (
                  <>
                    {rows.map((r, i) => {
                      const selected = isCurrent && r.slug === shown;
                      const head =
                        r.key.startsWith("f:") && (i === 0 || !rows[i - 1].key.startsWith("f:"))
                          ? t("composer.favorites")
                          : r.key.startsWith("r:") && (i === 0 || !rows[i - 1].key.startsWith("r:"))
                            ? t("chat.model.recent")
                            : r.key.startsWith("m:") && i > 0 && !rows[i - 1].key.startsWith("m:")
                              ? ""
                              : null;
                      const starred = isFavorite(favorites, bProvider, r.slug);
                      return (
                        <div key={r.key}>
                          {head !== null &&
                            (head ? (
                              <div className="px-2.5 pb-0.5 pt-1.5 text-caption text-muted-foreground/80">{head}</div>
                            ) : (
                              <div className="mx-2.5 my-1 border-t border-border/60" />
                            ))}
                          <div className={cn("group/fav flex items-center rounded-xl", i === active && "bg-accent", r.slug === pending && "ring-1 ring-inset ring-border")}>
                            <button
                              id={optionId(i)}
                              data-row={i}
                              role="option"
                              aria-selected={selected}
                              aria-disabled={blocked || undefined}
                              tabIndex={-1}
                              onMouseMove={() => active !== i && setActive(i)}
                              onClick={() => void pick(r.slug)}
                              className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-body", blocked && "cursor-not-allowed opacity-50")}
                            >
                              <ProviderLogo provider={bProvider} />
                              <span className="flex-1 truncate" title={r.title}>
                                {r.label}
                              </span>
                              {isCurrent
                                ? r.aside && <span className="shrink-0 text-caption text-muted-foreground/70">{r.aside}</span>
                                : browsed && (
                                    <span className="flex shrink-0 items-center gap-1 text-caption text-muted-foreground/70" title={t("chat.picker.switchHint")}>
                                      <ArrowRightLeft className="size-3" aria-hidden />
                                      <span className="max-w-20 truncate">{accountName(browsed)}</span>
                                    </span>
                                  )}
                              {selected && <Check aria-hidden className="size-3.5 shrink-0 text-ring" />}
                            </button>
                            {/* the star: shown on a starred row, else while the row is
                                hovered or highlighted (⌘D stars the highlighted one) */}
                            {starrable(r) && (onToggleFavorite || starred) && (
                              <button
                                type="button"
                                tabIndex={-1}
                                disabled={!onToggleFavorite}
                                aria-pressed={starred}
                                aria-label={`${t(starred ? "composer.unfavorite" : "composer.favorite")}: ${r.label}`}
                                title={`${t(starred ? "composer.unfavorite" : "composer.favorite")} (${modKey("D")})`}
                                onClick={() => onToggleFavorite?.(bProvider, r.slug)}
                                data-testid="model-star"
                                className={cn(
                                  "mr-1 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:cursor-default",
                                  starred || i === active ? "opacity-100" : "opacity-0 group-hover/fav:opacity-100"
                                )}
                              >
                                <Star className={cn("size-3.5", starred && "fill-current text-foreground")} />
                              </button>
                            )}
                          </div>
                          {/* the model in use isn't in the CLI's list: it is sent as it is */}
                          {r.key.startsWith("u:") && <div className="px-2.5 pb-1 text-caption leading-snug text-muted-foreground">{t("chat.model.unlisted")}</div>}
                        </div>
                      );
                    })}
                    {typedOnly && !typedId && <Note text={t("chat.model.customHint")} />}
                    {!typedOnly && !rows.length && <Note text={t("chat.model.none")} />}
                    {bProvider === "grok" && !q && list.length === 1 && <GrokPlanNote />}
                  </>
                )}
              </div>
            ) : (
              !isCurrent && (
                <div className="border-t border-border/60 px-3 py-3">
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void switchOnly()}
                    className="rounded-full bg-primary px-3 py-1.5 text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                  >
                    {t("chat.picker.switchOnly")}
                  </button>
                </div>
              )
            )}
            {onAddAccount && (
              <div className="shrink-0 border-t border-border/60 p-1.5">
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onAddAccount();
                  }}
                  data-testid="picker-add-account"
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-body text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <Plus className="size-4" /> {t("chat.picker.addAccount")}
                </button>
              </div>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** an account's tightest live limit as a small ring (none: an empty one) */
function LimitRing({ left }: { left: number | null }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 20 20" aria-hidden className="size-3 shrink-0 -rotate-90">
      <circle cx={10} cy={10} r={r} fill="none" strokeWidth={3} className="stroke-foreground/15" />
      {left != null && (
        <circle
          cx={10}
          cy={10}
          r={r}
          fill="none"
          strokeWidth={3}
          strokeLinecap="round"
          className={left === 0 ? "stroke-destructive" : left < 25 ? "stroke-warn" : "stroke-ok"}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.max(left, 2) / 100)}
        />
      )}
    </svg>
  );
}

/** One model under a Grok Build account looks like a broken list: what it
 *  offers comes from the account's plan, and only the new version lists other
 *  makers' models (2.0.5's own notes, "depending on your plan"). An earlier
 *  copy gets the button Settings → Models has. */
function GrokPlanNote() {
  const t = useT();
  const running = useInstallsRunning().has("grok");
  const [older, setOlder] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .cliUpdates()
      .then((r) => live && setOlder(r.some((c) => c.provider === "grok" && !!c.new_line)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [running]);
  const name = providerName("grok");
  const move = () =>
    void api.updateCli("grok", true).catch((e) => {
      const why = cliUpdateRefusal(String(e));
      toast.error(why ? t(why, { name }) : t("cliup.toast.failed", { name }), { description: why ? undefined : String(e).slice(-300) || undefined });
    });
  return (
    <div className="mx-2.5 mt-1.5 text-caption leading-snug text-muted-foreground" data-testid="grok-plan-note">
      {t(older ? "chat.model.grokOlder" : "chat.model.grokPlan")}
      {older && (
        <button type="button" disabled={running} onClick={move} className="mt-2 block h-7 rounded-full border border-border px-3 text-label text-foreground hover:bg-accent disabled:opacity-50">
          {t(running ? "cliup.updating" : "cliup.newLine")}
        </button>
      )}
    </div>
  );
}

function Note({ text }: { text: string }) {
  return <div className="px-2 py-3 text-center text-label text-muted-foreground">{text}</div>;
}

/** The effort on the picker's front (owner, 2026-11-27): the level's name
 *  and its model are the header above (AccountModelPicker); here the slider
 *  alone, a pill whose thumb stands out of it. No row of names under it any
 *  more (owner: the header names the level). */
function EffortSection({
  models,
  hasModel,
  options,
  value,
  defaultValue,
  onEffort,
}: {
  models: ModelInfo[] | null;
  hasModel: boolean;
  options: string[];
  value: string | null;
  defaultValue: string | null;
  onEffort: (e: string | null) => void;
}) {
  const t = useT();
  // a model the CLI lists without levels (Claude's Haiku) or with one: said, not
  // hidden — the control vanishing read as a broken picker
  if (options.length < 2) {
    if (!hasModel || !models?.length) return null;
    return (
      <div className="px-3.5 pb-3 pt-1 text-center text-label leading-snug text-muted-foreground">
        {options.length === 1 ? t("chat.effort.one", { level: effortLabel(options[0], t) }) : t("chat.effort.none")}
      </div>
    );
  }
  return (
    <div className="px-3.5 pb-3.5 pt-2.5">
      <EffortSlider options={options} value={value} defaultValue={defaultValue} onChange={onEffort} />
    </div>
  );
}

/** Where a level sits on its model's ladder, 1 (fastest) … 4 (the top one):
 *  every level wears an effect of its own, stronger as it climbs (owner,
 *  2026-11-27: only the top one had any). 0 = no ladder. */
export function effortTier(idx: number, count: number): 0 | 1 | 2 | 3 | 4 {
  if (count < 2 || idx < 0) return 0;
  if (idx === count - 1 && count > 2) return 4;
  const r = idx / (count - 1);
  return r <= 1 / 3 ? 1 : r <= 2 / 3 ? 2 : 3;
}

/** the level's name: the top one keeps its violet shimmer, the others a
 *  calmer colour of their own (styles.css `.effort-text`) */
const effortTextClass = (tier: number) => (tier === 4 ? "effort-ultra-text" : tier ? "effort-text" : undefined);

/** Below the top level each step gets its own look, evenly up the ladder: a
 *  hue from teal (186) to indigo (236), a glow and a sheen that grow (the
 *  CSS reads `--eh`, `--eg`, `--e-speed`). Low and Medium of five used to
 *  share one tier and looked the same. */
export function effortLook(idx: number, count: number): CSSProperties {
  const below = count > 2 ? count - 2 : count - 1;
  const r = below > 0 ? Math.min(1, Math.max(0, idx / below)) : 0;
  return { "--eh": Math.round(186 + 50 * r), "--eg": (0.2 + 0.35 * r).toFixed(2), "--e-speed": `${(5 - 2.4 * r).toFixed(1)}s` } as CSSProperties;
}

/** a fixed pseudo-random number in [0, 1) for pixel `i` (the field looks the
 *  same on every render, no dice at frame time) */
const pixelRand = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
};
const PIXEL_COLS = 80;
const PIXEL_ROWS = 4;

/** The top level's pixel field: violet squares that twinkle and glow,
 *  denser and brighter toward the right ("smarter"), a few of them flashing
 *  white now and then; it wipes in from the left. */
function EffortPixels() {
  const cells = useMemo(
    () =>
      Array.from({ length: PIXEL_COLS * PIXEL_ROWS }, (_, i) => {
        const col = i % PIXEL_COLS;
        const x = col / (PIXEL_COLS - 1);
        const r = pixelRand(i);
        // most of the right is lit, the left only here and there
        const on = r < 0.25 + 0.75 * x ** 1.1;
        if (!on) return null;
        return {
          // one lit pixel in nine (more to the right) is a spark: a white flash
          spark: pixelRand(i + 4242) < 0.06 + 0.12 * x,
          style: {
            "--o": (0.45 + 0.55 * x * (0.6 + pixelRand(i + 997) * 0.4)).toFixed(2),
            "--d": `${(1.4 + pixelRand(i + 31) * 2.2).toFixed(2)}s`,
            "--dl": `${(-pixelRand(i + 7) * 3).toFixed(2)}s`,
            // a spark flashes once in its own long cycle
            "--sd": `${(2.6 + pixelRand(i + 77) * 3.4).toFixed(2)}s`,
            "--sdl": `${(-pixelRand(i + 13) * 6).toFixed(2)}s`,
          } as CSSProperties,
        };
      }),
    []
  );
  return (
    <div aria-hidden className="effort-pixels pointer-events-none absolute inset-0 overflow-hidden rounded-lg">
      <div className="effort-pixels-grid">
        {cells.map((c, i) => (c ? <span key={i} data-spark={c.spark || undefined} style={c.style} /> : <i key={i} />))}
      </div>
    </div>
  );
}

function EffortSlider({
  options,
  value,
  defaultValue,
  onChange,
}: {
  options: string[];
  value: string | null;
  /** the model's own default — a hollow dot on the track */
  defaultValue: string | null;
  onChange: (e: string | null) => void;
}) {
  const t = useT();
  const railRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const steps = Math.max(1, options.length - 1);
  const defIdx = defaultValue && options.includes(defaultValue) ? options.indexOf(defaultValue) : -1;
  const idx =
    value && options.includes(value)
      ? options.indexOf(value)
      : defIdx >= 0
        ? defIdx
        : middleEffortIndex(options);
  const pct = (i: number) => (i / steps) * 100;
  // the top level gets the pixel field (only where there are levels to climb)
  const top = idx === steps && steps >= 2;
  // thinking off: a plain thumb, no glow
  const tier = isThinkingOff(options[idx]) ? 0 : effortTier(idx, options.length);

  const stepFromX = (clientX: number, r: DOMRect | undefined) => {
    if (!r || r.width <= 0) return idx;
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return Math.round(f * steps);
  };
  const set = (i: number) => onChange(options[Math.min(steps, Math.max(0, i))]);

  const drag = (e: ReactPointerEvent) => {
    e.preventDefault();
    // the keys work after a click, without a focus ring (that is for the keyboard)
    (e.currentTarget as HTMLElement).focus({ focusVisible: false } as FocusOptions);
    setDragging(true);
    // only a step that really changed is saved: each one rewrites the session
    // file, and a drag fires dozens of moves on the same step
    let last = idx;
    const go = (i: number) => {
      const step = Math.min(steps, Math.max(0, i));
      if (step === last) return;
      last = step;
      set(step);
    };
    // the rail as it was when the drag began: nothing that moves meanwhile
    // changes which level the pointer is on
    const rail = railRef.current?.getBoundingClientRect();
    go(stepFromX(e.clientX, rail));
    const move = (ev: PointerEvent) => go(stepFromX(ev.clientX, rail));
    const up = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={t("chat.effort.slider")}
      aria-valuemin={0}
      aria-valuemax={steps}
      aria-valuenow={idx}
      aria-valuetext={options[idx]}
      onPointerDown={drag}
      onKeyDown={(e) => {
        const d =
          e.key === "ArrowRight" || e.key === "ArrowUp" ? 1
          : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1
          : 0;
        if (d) {
          e.preventDefault();
          set(idx + d);
        } else if (e.key === "Home") {
          e.preventDefault();
          set(0);
        } else if (e.key === "End") {
          e.preventDefault();
          set(steps);
        }
      }}
      className={cn(
        "group/slider relative mt-1.5 h-6 cursor-pointer select-none rounded-full bg-secondary outline-none ring-1 ring-inset ring-border/70 focus-visible:ring-2 focus-visible:ring-ring/60",
        top && "effort-top"
      )}
      style={effortLook(idx, options.length)}
    >
      {/* the track up to the thumb, tinted by the level (every level has one) */}
      <span
        aria-hidden
        className="effort-fill pointer-events-none absolute inset-y-0 left-0 rounded-full"
        data-tier={tier || undefined}
        style={{ width: `calc(16px + (100% - 32px) * ${pct(idx) / 100})` }}
      />
      {top && (
        <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
          <EffortPixels key="pixels" />
        </span>
      )}
      {/* the rail the thumb's centre runs along: half a thumb in from each end */}
      <div ref={railRef} className="absolute inset-y-0 left-4 right-4">
        {options.map((o, i) =>
          i === idx ? null : (
            <span
              key={o}
              title={o}
              aria-hidden
              className={cn(
                "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity",
                i === defIdx
                  ? "size-[6px] border border-foreground/50"
                  : i === steps && steps >= 2
                    ? "size-[4px] bg-[hsl(262_83%_66%)]"
                    : "size-[4px] bg-foreground/30",
                top && "opacity-0"
              )}
              style={{ left: `${pct(i)}%` }}
            />
          )
        )}
        <div
          className={cn(
            "effort-thumb absolute top-1/2 h-[34px] w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-black/10 bg-white shadow-[0_1px_3px_rgb(0_0_0/0.25)] group-hover/slider:scale-105",
            top && "effort-thumb-top",
            dragging && "scale-105"
          )}
          data-tier={tier || undefined}
          style={{ left: `${pct(idx)}%` }}
        />
      </div>
    </div>
  );
}
