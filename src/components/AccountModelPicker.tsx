import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Plus, RotateCcw, Search, Star, Zap } from "lucide-react";
import { toast } from "sonner";
import { api, type ModelInfo, type Profile, type Provider, type Settings } from "../api";
import { providerName, providerSpec } from "../providers";
import { accountLine, accountName } from "@/lib/account-name";
import { defaultModelFor, effortLabel, effortModel, effortOptionsFor, favoriteModels, isFavorite, isThinkingOff, modelInUse, modelName, shownEffort, shownModel, unlistedModel, watchModelLists, type Configured } from "@/lib/models";
import { cliUpdateRefusal } from "@/lib/cli-updates";
import { useInstallsRunning } from "@/lib/installs";
import { IS_MAC, isMod, modKey } from "@/lib/platform";
import { tightestWindow } from "@/lib/quota-warn";
import { windowLeft } from "./usage-ui";
import { isFixedVersion, moreModels, pickPlan, pickerGroups, pickerOrder, quickModels, type MoreRow } from "@/lib/account-model-picker";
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

/** "More models" at its tallest, rem (its class says it: max-h-[23rem]) */
const MORE_HEIGHT = 23;
/** the menu and the wider of its two side menus with the gap, rem */
const MENU_WIDTH = 13.5;
const SIDE_WIDTH = 19.5;

/** The side a side menu opens to: the left (the button sits at the right end of
 *  its line), the right where only that has room, else in the menu's place. */
export type SidePlace = "left" | "right" | "over";
export function sidePlace(right: number, windowWidth: number, rem: number): SidePlace {
  // the menu ends at the button's right edge, pushed in from the window's left
  const end = Math.max(right, 12 + MENU_WIDTH * rem);
  if (end - (MENU_WIDTH + SIDE_WIDTH) * rem >= 12) return "left";
  if (end + SIDE_WIDTH * rem <= windowWidth - 12) return "right";
  return "over";
}

/** A pick that switched the session to another provider remounts the picker
 *  (Chat keys it by provider), so Radix can't give focus back to the old chip:
 *  the new one takes it when it mounts within a moment (keyboard users keep
 *  their place). Keyed by the session's own account the switch went to. */
let refocusChipFor: { id: string; at: number } | null = null;

/**
 * The composer's one picker for the account, its model and the effort: one
 * chip (the provider's mark, the model, its effort) and one short menu (owner,
 * 2026-12-25): up to four models of the session's account, then Effort and
 * More models, each a menu at its side. There is no "Auto" row: the model
 * shown is the session's, else the Settings default, else the one the
 * account's list marks as what its CLI runs, else the one its last turn ran,
 * else "Chosen by the CLI" (lib/models.ts `shownModel`). Picking a model of
 * another account asks first, then switches the session to it (the usual
 * handoff, refused mid-turn) and sets that model.
 */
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
  /** the side menu that is open */
  const [sub, setSub] = useState<"effort" | "more" | null>(null);
  const [place, setPlace] = useState<SidePlace>("left");
  /** a model of another account waiting for the person's yes (the handoff) */
  const [pending, setPending] = useState<MoreRow | null>(null);
  const [query, setQuery] = useState("");
  /** accounts whose whole list is shown ("Show more") */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  /** the stars as the menu opened: a star given now moves no row under the pointer */
  const [starsAtOpen, setStarsAtOpen] = useState(favorites);
  /** The highlighted row of "More models": its place and, once the person moved
   *  it, its key. A list that arrives above it moves the place, not the model. */
  const [active, setActive] = useState<{ i: number; key: string | null }>(TOP_ROW);
  const chipRef = useRef<HTMLButtonElement>(null);
  /** Where the menu hangs: the chip's right edge, which stays put (the chip is at
   *  the right of its line, so a longer name moves its left edge). A chip that is
   *  gone (the menu fades out) leaves the menu where it was. */
  const lastRect = useRef<DOMRect | null>(null);
  const anchor = useRef({
    getBoundingClientRect: () => {
      const c = chipRef.current?.getBoundingClientRect();
      if (c?.width) lastRect.current = c;
      return lastRect.current ?? new DOMRect();
    },
  });
  /** upward from the chat's composer; downward where the chip sits high (the
   *  start view) and a full list has more room below */
  const [side, setSide] = useState<"top" | "bottom">("top");
  const measure = () => {
    const c = chipRef.current?.getBoundingClientRect();
    if (!c) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const above = c.top - topClearance();
    setSide(above >= MORE_HEIGHT * rem || above >= window.innerHeight - c.bottom ? "top" : "bottom");
    setPlace(sidePlace(c.right, window.innerWidth, rem));
  };
  // everything is cleared as it opens, not as it closes: the closing menu
  // fades out showing what it showed
  const openMenu = (first: "effort" | "more" | null) => {
    measure();
    setSub(first);
    setQuery("");
    setPending(null);
    setExpanded(new Set());
    setActive(TOP_ROW);
    setStarsAtOpen(favorites);
    setOpen(true);
  };
  const close = () => setOpen(false);
  // ⌘⇧M: the chat asks for the models (never on the first render)
  const seenSignal = useRef(openSignal);
  useEffect(() => {
    if (openSignal === seenSignal.current) return;
    seenSignal.current = openSignal;
    openMenu("more");
    // (already open: Radix gives no focus of its own then)
    requestAnimationFrame(() => searchRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal]);
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  const order = useMemo(() => pickerOrder(pickerGroups(profiles, currentId)), [profiles, currentId]);
  const current = profiles.find((p) => p.id === currentId);
  const ownSpec = providerSpec(provider);

  // ONE shown model and ONE shown effort for the session's account, as the
  // turn sends them (engine::model_for_profile / applied_effort)
  const effective = value ?? settingsModel;
  const shown = shownModel(effective, models, lastModel, configured);
  const shownInfo = shown ? models?.find((m) => m.slug === shown) : undefined;
  const effortOptions = effortOptionsFor(provider, models, effortModel(effective, shown, configured));
  const chosen = effort && effortOptions.includes(effort) ? effort : null;
  const effLabel = shownEffort(effortOptions, effort, settingsEffort, shownInfo?.default_effort);
  const effIdx = effLabel ? Math.max(0, effortOptions.indexOf(effLabel)) : 0;
  // thinking off wears no effect: it is the absence of the ladder
  const effTier = isThinkingOff(effLabel) ? 0 : effortTier(effIdx, effortOptions.length);

  // the other accounts' lists, read while "More models" is open
  const [others, setOthers] = useState<Record<string, ModelInfo[]>>({});
  const otherKey = order.filter((p) => p.id !== currentId && providerSpec(p.provider).model).map((p) => p.id).join("\n");
  const reading = open && (sub === "more" || !!pending);
  useEffect(() => {
    if (!reading || !otherKey) return;
    const ids = otherKey.split("\n");
    return watchModelLists(order.filter((p) => ids.includes(p.id)), (id, list) => setOthers((o) => ({ ...o, [id]: list })));
    // `order` is a new array with every quota reading; the ids decide
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, otherKey]);
  const listOf = (p: Profile): ModelInfo[] | null => (p.id === currentId ? models : (others[p.id] ?? null));

  const recent = useMemo(() => (open ? readRecentModels(provider) : []), [open, provider]);
  const quick = models && ownSpec.model ? quickModels(models, favoriteModels(starsAtOpen, provider, models), shown, recent) : [];
  const unlisted = unlistedModel(models, effective);
  const more = moreModels(
    order.filter((p) => providerSpec(p.provider).model).map((account) => ({ account, list: listOf(account), starred: favoriteModels(starsAtOpen, account.provider, listOf(account)) })),
    { currentId, quick: quick.map((m) => m.slug), query, expanded },
  );
  const rows = [...more.groups.flatMap((g) => g.rows), ...more.typed];
  const q = query.trim();
  /** an account's list is still being read */
  const waiting = more.groups.some((g) => g.list === null);
  const kept = active.key ? rows.findIndex((r) => r.key === active.key) : -1;
  const row0 = kept >= 0 ? kept : Math.min(active.i, rows.length - 1);
  // a half-read search highlights nothing by itself when all it has is the
  // words as typed: Enter would send them as a model id
  const at = !active.key && waiting && rows[row0]?.kind === "typed" ? -1 : row0;
  const atKey = rows[at]?.key;
  const highlight = (i: number) => setActive({ i, key: rows[i]?.key ?? null });
  useEffect(() => {
    // "Show more" is gone once it is picked: the row in its place takes over
    if (active.key && kept < 0 && atKey) setActive({ i: at, key: atKey });
    panelRef.current?.querySelector<HTMLElement>(`[data-row="${at}"]`)?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atKey]);
  // The highlight starts on the first row, and again with every search. After
  // the effect above, which would keep the old place in the new results.
  useEffect(() => setActive(TOP_ROW), [q, sub]);

  // this picker's own menu: with split panes, another picker's may still be
  // fading out in the document
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** "More models" keeps its height while it is searched: it grows away from
   *  the chip, so a shorter list moved the search box while it was typed in */
  const moreRef = useRef<HTMLDivElement>(null);
  const [heldHeight, setHeldHeight] = useState<number>();
  const search = (next: string) => {
    if (!q && next.trim()) setHeldHeight(moreRef.current?.offsetHeight);
    setQuery(next);
  };
  const soon = (f: () => void) => requestAnimationFrame(f);
  /** a card's ticked row takes the focus, else its first */
  const focusCard = (card: "main" | "effort") =>
    soon(() => {
      const el = panelRef.current?.querySelector<HTMLElement>(`[data-card="${card}"]`);
      (el?.querySelector<HTMLElement>('[data-item][aria-checked="true"]') ?? el?.querySelector<HTMLElement>("[data-item]"))?.focus({ preventScroll: true });
    });
  const openSub = (which: "effort" | "more", focus: boolean) => {
    if (sub !== which) setQuery("");
    setSub(which);
    if (!focus) return;
    if (which === "more") soon(() => searchRef.current?.focus());
    else focusCard("effort");
  };
  const closeSub = () => {
    const from = sub;
    setSub(null);
    setQuery("");
    soon(() => panelRef.current?.querySelector<HTMLElement>(`[data-sub="${from}"]`)?.focus({ preventScroll: true }));
  };
  const cancelSwitch = () => {
    setPending(null);
    soon(() => searchRef.current?.focus());
  };
  // a side menu opens on hover too, a moment after the pointer rests on its row
  const hoverTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);
  const hoverSub = (which: "effort" | "more") => {
    window.clearTimeout(hoverTimer.current);
    // never in the menu's own place, never away from the search in use (the
    // way from "More models" up to its search crosses "Effort")
    if (place === "over" || sub === which || q || document.activeElement === searchRef.current) return;
    hoverTimer.current = window.setTimeout(() => openSub(which, false), 120);
  };

  const pick = async (row: Pick<MoreRow, "account" | "slug">, confirmed = false) => {
    const target = row.account;
    if (target.id !== currentId && running) return;
    const own = target.id === currentId;
    const list = listOf(target);
    const plan = pickPlan(target, currentId, row.slug, own ? effective : defaultModelFor(target, settingsModels), list);
    // another account: asked first, never done by a stray click or Enter
    if (plan.switchTo && !confirmed) {
      setPending(row as MoreRow);
      return;
    }
    close();
    if (plan.switchTo) {
      refocusChipFor = { id: plan.switchTo, at: Date.now() };
      const ok = await onSwitch(plan.switchTo);
      if (ok === false) return;
    }
    // after a switch too: the switch alone can leave the old model behind
    // (pickPlan); either way the model in effect is now the picked one
    onModel(plan.model, list ? effortOptionsFor(target.provider, list, row.slug) : undefined);
    if (list?.some((m) => m.slug === row.slug)) rememberRecent(target.provider, row.slug);
  };
  const choose = (r: MoreRow) => {
    if (r.kind === "rest") {
      highlight(rows.indexOf(r));
      setExpanded((x) => new Set(x).add(r.account.id));
      searchRef.current?.focus();
    } else void pick(r);
  };
  const setLevel = (level: string | null) => {
    onEffort(level);
    close();
  };
  useEffect(() => {
    const r = refocusChipFor;
    if (!r || r.id !== currentId || Date.now() - r.at >= 5000) return;
    // a frame later: Radix builds the trigger again right after the first
    // render when the menu hangs on a virtual anchor. Not if the person is
    // somewhere else by then
    const frame = requestAnimationFrame(() => {
      refocusChipFor = null;
      if (!document.activeElement || document.activeElement === document.body) chipRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [currentId]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const last = Math.max(0, rows.length - 1);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length) highlight(e.key === "ArrowDown" ? (at + 1) % rows.length : (at <= 0 ? rows.length : at) - 1);
    } else if ((e.key === "Home" || e.key === "End") && !query) {
      e.preventDefault();
      highlight(e.key === "Home" ? 0 : last);
    } else if (isMod(e) && e.key.toLowerCase() === "d") {
      // ⌘D / Ctrl+D: star the highlighted model (the browsers' bookmark key)
      e.preventDefault();
      const r = rows[at];
      if (r?.kind === "model") onToggleFavorite?.(r.account.provider, r.slug);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (rows[at]) choose(rows[at]);
    }
  };
  /** the two menus of rows: ↑ ↓ Home End move, ← → open and leave a side menu,
   *  1 to 4 pick a model, letters go into the open search */
  const onMenuKey = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    const card = el.closest<HTMLElement>("[data-card]");
    if (!card || el === searchRef.current || e.nativeEvent.isComposing) return;
    const kind = card.dataset.card;
    if (e.key === "Tab") {
      // rows take no Tab, as in every menu: it would leave the app's place in
      // the page. From the menu it goes into the open search
      if (kind !== "more" && (sub !== "more" || e.shiftKey)) e.preventDefault();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      const items = [...card.querySelectorAll<HTMLElement>("[data-item]")];
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(el);
      const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (i + 1) % items.length : (i <= 0 ? items.length : i) - 1;
      items[to].focus();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (kind !== "main") {
        e.preventDefault();
        closeSub();
      } else if (el.dataset.sub) {
        e.preventDefault();
        openSub(el.dataset.sub as "effort" | "more", true);
      }
    } else if (isMod(e) && e.key.toLowerCase() === "d" && el.dataset.slug) {
      e.preventDefault();
      onToggleFavorite?.(provider, el.dataset.slug);
    } else if (kind === "main" && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1) {
      const m = /^[1-9]$/.test(e.key) ? quick[Number(e.key) - 1] : undefined;
      if (m && current) {
        e.preventDefault();
        void pick({ account: current, slug: m.slug });
      } else if (sub === "more" && /\p{L}/u.test(e.key)) searchRef.current?.focus();
    }
  };

  // a list that marks nothing (or that couldn't be read) and no turn yet: the
  // CLI picks, said as such: a level alone names nothing
  // (a removed account runs nothing: no name beside a logo that isn't its own)
  const fullLabel = ownSpec.model && !accountGone
    ? (shown ? modelInUse(shownInfo, shown) : models ? t("chat.model.cliChoice") : null)
    : null;
  // Pi's rows are "model · service": the button has the model, its hint the service
  const modelLabel = fullLabel && shown && provider === "pi" ? modelName(shown.slice(shown.indexOf("/") + 1)) : fullLabel;
  const accountText = current ? accountLine(current, profiles) : "";
  const showEffortChip = !!effLabel && ownSpec.effort && effortOptions.length > 1;
  const levelName = (
    <span className={cn("shrink-0", effortTextClass(effTier))} data-tier={effTier || undefined} style={effortLook(effIdx, effortOptions.length)} data-testid="effort-level">
      {effortLabel(effLabel, t)}
    </span>
  );
  const nameOf = (m: ModelInfo) => modelInUse(m, m.slug) ?? m.display_name;
  /** an account's tightest live window, as % left (null: no snapshot) */
  const leftOf = (p: Profile) => {
    const w = tightestWindow(p.quota);
    return w ? Math.round(windowLeft(w)) : null;
  };
  const star = (p: Provider, slug: string, label: string, lit: boolean, shownAlways: boolean) => {
    const on = isFavorite(favorites, p, slug);
    if (!onToggleFavorite && !on) return null;
    const what = t(on ? "composer.unfavorite" : "composer.favorite");
    return (
      <button
        type="button"
        tabIndex={-1}
        disabled={!onToggleFavorite}
        aria-pressed={on}
        aria-label={`${what}: ${label}`}
        title={`${what} (${modKey("D")})`}
        onClick={() => onToggleFavorite?.(p, slug)}
        data-testid="model-star"
        className={cn(
          "absolute top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:cursor-default",
          shownAlways ? "right-1.5" : "right-7",
          lit || (shownAlways && on) ? "opacity-100" : "opacity-0 group-has-[:focus-visible]/row:opacity-100 group-hover/row:opacity-100",
        )}
      >
        <Star className={cn("size-3.5", on && "fill-current text-foreground")} />
      </button>
    );
  };
  // the menu follows the pointer like the app's other menus, but never takes
  // the keyboard away from the search
  const follow = (e: { currentTarget: HTMLElement }) => {
    if (document.activeElement !== searchRef.current && document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true });
  };
  const subRow = (which: "effort" | "more", label: string, aside?: ReactNode) => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      data-item=""
      data-sub={which}
      aria-haspopup={which === "effort" ? "menu" : "dialog"}
      aria-expanded={sub === which}
      onPointerMove={follow}
      onPointerEnter={() => hoverSub(which)}
      onPointerLeave={() => window.clearTimeout(hoverTimer.current)}
      onClick={() => openSub(which, true)}
      className={cn(ROW, sub === which && "bg-accent")}
    >
      {place === "left" && <ChevronLeft className="-ml-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {aside}
      {place !== "left" && <ChevronRight className="-mr-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
    </button>
  );
  /** in the menu's own place a side menu starts with the way back */
  const backRow = (label: string, inMenu = false) =>
    place === "over" && (
      <>
        <button type="button" role={inMenu ? "menuitem" : undefined} onClick={closeSub} data-item="" tabIndex={-1} aria-label={`${t("chat.picker.back")}: ${label}`} className={cn(ROW, "text-muted-foreground")}>
          <ChevronLeft className="-ml-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{label}</span>
        </button>
        <div role="separator" className={LINE} />
      </>
    );
  const sideClass = cn(
    CARD,
    place === "over"
      ? "relative max-h-(--radix-popover-content-available-height)"
      : cn("picker-side absolute bottom-0 max-h-(--radix-popover-content-available-height) group-data-[side=bottom]/menu:bottom-auto group-data-[side=bottom]/menu:top-0", place === "left" ? "right-full mr-1" : "left-full ml-1"),
  );

  const effortCard = (
    <div key="effort" role="menu" aria-label={t("chat.effort.title")} data-card="effort" data-testid="picker-effort" className={cn(sideClass, "w-[19rem] overflow-y-auto")}>
      {backRow(t("chat.effort.title"), true)}
      {effortOptions.length > 1 &&
        effortOptions.map((o, i) => {
          const on = o === effLabel;
          const top = i === effortOptions.length - 1 && effortOptions.length > 2;
          const tier = isThinkingOff(o) ? 0 : effortTier(i, effortOptions.length);
          return (
            <button
              key={o}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              tabIndex={-1}
              data-item=""
              data-level={o}
              onPointerMove={follow}
              onClick={() => setLevel(o)}
              style={effortLook(i, effortOptions.length)}
              data-tier={tier || undefined}
              className={cn(ROW, "group/row", on && "effort-row-on")}
            >
              {on && top && <EffortPixels />}
              <EffortBars options={effortOptions} idx={i} on={on} />
              <span className={cn("relative mr-auto shrink-0", on && "font-medium", on && effortTextClass(tier))}>{effortLabel(o, t)}</span>
              {o === shownInfo?.default_effort && <span className={cn("relative shrink-0 rounded-full bg-secondary px-1.5 text-caption", on ? "text-foreground" : "text-muted-foreground")}>{t("chat.effort.defaultTag")}</span>}
              {/* the top level spends more of the plan: said on its row while it is
                  the one in use or the one about to be picked */}
              {top && (
                <span title={t("chat.effort.topWarn")} className={cn("relative min-w-0 truncate text-caption text-warn", !on && "hidden group-focus/row:inline group-hover/row:inline")} data-testid="effort-top-warning">
                  {t("chat.effort.topWarn")}
                </span>
              )}
              {on && <Check aria-hidden className="relative size-3.5 shrink-0 text-ring" />}
            </button>
          );
        })}
      {effortOptions.length < 2 && <Note text={models === null ? t("chat.model.loading") : effortOptions.length ? t("chat.effort.one", { level: effortLabel(effortOptions[0], t) }) : t("chat.effort.none")} />}
      {chosen && effortOptions.length > 1 && (
        <button type="button" role="menuitem" tabIndex={-1} data-item="" title={t("chat.effort.resetTitle")} onPointerMove={follow} onClick={() => setLevel(null)} data-testid="effort-reset" className={cn(ROW, "text-muted-foreground")}>
          <RotateCcw className="size-3.5 w-4.5 shrink-0" aria-hidden />
          <span className="truncate">{t("chat.effort.useDefault")}</span>
        </button>
      )}
      {fast && (
        <>
          <div role="separator" className={LINE} />
          <button type="button" role="menuitemcheckbox" aria-checked={fast.on} tabIndex={-1} data-item="" data-testid="fast-mode" onPointerMove={follow} onClick={() => fast.onChange(!fast.on)} className={cn(ROW, "items-center gap-3")}>
            <span className="min-w-0 flex-1">
              {t("composer.fast")}
              <span className="block text-caption leading-snug text-muted-foreground">{t("composer.fastDesc")}</span>
            </span>
            <span aria-hidden className={cn("relative h-4 w-7 shrink-0 rounded-full transition-colors", fast.on ? "bg-warn" : "bg-foreground/20")}>
              <span className={cn("absolute top-0.5 size-3 rounded-full bg-white shadow-sm transition-[left]", fast.on ? "left-3.5" : "left-0.5")} />
            </span>
          </button>
        </>
      )}
    </div>
  );

  const optionId = (i: number) => `amp-row-${i}`;
  const moreRow = (r: MoreRow) => {
    const i = rows.indexOf(r);
    const own = r.account.id === currentId;
    const label = r.kind === "rest" ? t("chat.picker.showMore", { n: r.count ?? 0 }) : r.kind === "typed" ? t("chat.model.custom", { id: r.slug }) : nameOf(r.model!);
    const selected = own && r.kind !== "rest" && r.slug === shown;
    const blocked = !own && running && r.kind !== "rest";
    const fixed = !!r.model && isFixedVersion(r.model, listOf(r.account));
    const aside = r.kind === "typed" ? accountName(r.account) : fixed ? t("chat.model.fixed") : r.model && windowAside(r.model);
    return (
      <div key={r.key} className="group/row relative">
        <button
          type="button"
          id={optionId(i)}
          data-row={i}
          role="option"
          aria-selected={selected}
          aria-disabled={blocked || undefined}
          tabIndex={-1}
          onMouseMove={() => at !== i && highlight(i)}
          onClick={() => choose(r)}
          title={fixed ? t("chat.model.fixedTitle") : r.model?.description || undefined}
          className={cn(ROW, i === at && "bg-accent", r.kind === "model" && "pr-9", r.kind === "rest" && "text-muted-foreground", blocked && "cursor-not-allowed opacity-50")}
        >
          {r.kind === "typed" && <ProviderLogo provider={r.account.provider} />}
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {aside && <span className="max-w-28 shrink-0 truncate text-caption text-muted-foreground">{aside}</span>}
          {selected && <Check aria-hidden className="size-3.5 shrink-0 text-ring" />}
        </button>
        {r.kind === "model" && star(r.account.provider, r.slug, label, i === at, true)}
      </div>
    );
  };
  const otherGroup = more.groups.find((g) => g.account.id !== currentId)?.account.id;
  const busyNote = <div className="px-2.5 pt-1.5 text-caption leading-snug text-warn">{t("chat.picker.busy")}</div>;
  const moreCard = (
    // a press on a row, a heading or a note leaves the keyboard in the search
    // (the search itself and the list's scrollbar keep their own press)
    <div key="more" ref={moreRef} onMouseDown={(e) => !(e.target as Element).matches("input, [role=listbox]") && e.preventDefault()} role="dialog" aria-label={t("chat.picker.moreModels")} data-card="more" data-testid="picker-more" style={{ minHeight: q ? heldHeight : undefined }} className={cn(sideClass, "flex w-[19rem] flex-col")}>
      {backRow(t("chat.picker.moreModels"))}
      <label className="mb-1 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-secondary px-2.5 text-muted-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/60">
        <Search className="size-3.5 shrink-0" aria-hidden />
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={onSearchKey}
          role="combobox"
          aria-expanded
          aria-controls="amp-model-list"
          aria-activedescendant={rows[at] ? optionId(at) : undefined}
          placeholder={t("chat.model.searchOrType")}
          aria-label={t("chat.model.searchOrType")}
          className="min-w-0 flex-1 bg-transparent text-label text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      <div id="amp-model-list" role="listbox" aria-label={t("chat.model.heading")} className="min-h-0 max-h-[17.5rem] flex-1 overflow-y-auto">
        {more.groups.map((g) => {
          const own = g.account.id === currentId;
          const left = leftOf(g.account);
          const oneGrok = g.account.provider === "grok" && !q && g.list?.length === 1;
          const typeOnly = g.list?.length === 0;
          // the session's own account is named when it has more to show than the
          // menu, or when it is billed by use
          if (own && g.account.auth_kind !== "apikey" && !g.rows.length && !oneGrok && !typeOnly && g.list !== null) return null;
          return (
            <div key={g.account.id} role="group" aria-label={accountLine(g.account, profiles)}>
              {g.account.id === otherGroup && running && busyNote}
              <div
                className="flex items-center gap-1.5 px-2.5 pb-0.5 pt-2 text-caption text-muted-foreground"
                data-account={g.account.id}
                title={[accountLine(g.account, profiles), left != null ? t("chat.picker.left", { name: accountName(g.account), n: left }) : null, own ? t("chat.picker.here") : null].filter(Boolean).join(" · ")}
              >
                <ProviderLogo provider={g.account.provider} />
                <span className="min-w-0 truncate">{accountTitle(g.account)}</span>
                <LimitRing left={left} />
              </div>
              {/* what running there means, said before a model is picked */}
              {g.account.auth_kind === "apikey" && <div className="px-2.5 pb-0.5 text-caption leading-snug text-warn">{t("chat.accounts.apiKey")}</div>}
              {afterLimit && !own && g.account.provider === current?.provider && (
                <div className="px-2.5 pb-0.5 text-caption leading-snug text-warn">{t("chat.accounts.sameProviderLimit", { name: providerName(provider) })}</div>
              )}
              {g.rows.map(moreRow)}
              {g.list === null && <Note text={t("chat.model.loading")} />}
              {typeOnly && <Note text={t("chat.model.customHint")} />}
              {oneGrok && <GrokPlanNote />}
            </div>
          );
        })}
        {more.typed.length > 0 && more.groups.length > 0 && <div role="separator" className={LINE} />}
        {running && !otherGroup && more.typed.some((r) => r.account.id !== currentId) && busyNote}
        {more.typed.map(moreRow)}
        {q && !rows.length && !waiting && <Note text={t("chat.model.none")} />}
      </div>
      {onAddAccount && (
        <>
          <div role="separator" className={LINE} />
          <button
            type="button"
            onClick={() => {
              close();
              onAddAccount();
            }}
            data-testid="picker-add-account"
            className={cn(ROW, "shrink-0 text-muted-foreground hover:text-foreground focus:text-foreground")}
          >
            <Plus className="size-4 shrink-0" aria-hidden /> {t("chat.picker.addAccount")}
          </button>
        </>
      )}
    </div>
  );

  // the question before a switch: the provider beside the name (one email is
  // often signed in to several) and the mode this session will run in there
  const switchPerm = pending && permModes && pending.account.provider !== provider ? (permModes[pending.account.provider] || providerSpec(pending.account.provider).defaultPerm) : null;
  const switchOption = pending && switchPerm ? providerSpec(pending.account.provider).perm.find((o) => o.id === switchPerm) : undefined;
  const switchMode = switchOption ? (switchOption.labelKey ? t(switchOption.labelKey) : switchOption.label) : null;
  const switchTo = pending ? accountTitle(pending.account) : "";
  const confirmCard = pending && (
    <div className={cn(CARD, "w-[18rem] p-3")} data-testid="picker-confirm" role="alertdialog" aria-label={t("chat.picker.confirm", { to: switchTo })}>
      <div className="text-body font-medium">{t("chat.picker.confirm", { to: switchTo })}</div>
      <div className="mt-1 text-label leading-snug text-muted-foreground">
        {t("chat.picker.confirmBody", { model: pending.model ? nameOf(pending.model) : pending.slug })}
        {switchMode && <> {t("chat.picker.confirmMode", { mode: switchMode })}</>}
      </div>
      {/* a typed id has no account heading that said it before */}
      {pending.account.auth_kind === "apikey" && <div className="mt-1 text-label leading-snug text-warn">{t("chat.accounts.apiKey")}</div>}
      {afterLimit && pending.account.provider === provider && <div className="mt-1 text-label leading-snug text-warn">{t("chat.accounts.sameProviderLimit", { name: providerName(provider) })}</div>}
      {running && <div className="mt-1 text-label leading-snug text-warn">{t("chat.picker.busy")}</div>}
      <div className="mt-3 flex justify-end gap-1.5">
        <button type="button" onClick={cancelSwitch} className="h-7 rounded-full border border-border px-3 text-label hover:bg-accent">
          {t("chat.picker.confirmCancel")}
        </button>
        <button type="button" autoFocus onClick={() => void pick(pending, true)} disabled={running} className="h-7 rounded-full bg-primary px-3 text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          {t("chat.picker.confirmGo")}
        </button>
      </div>
    </div>
  );

  /** a model without a choice of levels: what it does instead */
  const effortFixed = effortOptions.length ? t("chat.effort.one", { level: effortLabel(effortOptions[0], t) }) : t("chat.effort.none");
  const mainCard = (
    <div role="menu" aria-label={t("chat.picker.aria")} data-card="main" data-testid="picker-main" className={cn(CARD, "max-h-(--radix-popover-content-available-height) w-[13.25rem] overflow-y-auto")}>
      {ownSpec.model && (
        <>
          {accountGone ? (
            <Note text={t("chat.model.accountGone")} />
          ) : models === null ? (
            <Note text={t("chat.model.loading")} />
          ) : (
            <>
              {/* the model in use isn't in the CLI's list: it is sent as it is */}
              {unlisted && (
                <button type="button" role="menuitemradio" aria-checked tabIndex={-1} data-item="" title={unlisted} onPointerMove={follow} onClick={close} className={ROW}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{unlisted}</span>
                    <span className="block text-caption leading-snug text-muted-foreground">{t("chat.model.unlisted")}</span>
                  </span>
                  <Check aria-hidden className="size-3.5 shrink-0 text-ring" />
                </button>
              )}
              {quick.map((m, i) => {
                const on = m.slug === shown;
                const fixed = isFixedVersion(m, models);
                return (
                  <div key={m.slug} className="group/row relative">
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      aria-keyshortcuts={`${i + 1}${onToggleFavorite ? ` ${IS_MAC ? "Meta" : "Control"}+D` : ""}`}
                      tabIndex={-1}
                      data-item=""
                      data-slug={m.slug}
                      title={fixed ? t("chat.model.fixedTitle") : m.description || undefined}
                      onPointerMove={follow}
                      onClick={() => current && void pick({ account: current, slug: m.slug })}
                      className={cn(ROW, "group-has-[:focus-visible]/row:pr-14 group-hover/row:pr-14")}
                    >
                      <span className="min-w-0 flex-1 truncate">{nameOf(m)}</span>
                      {/* (the star takes its place) */}
                      {fixed && <span className="mr-5 shrink-0 text-caption text-muted-foreground group-has-[:focus-visible]/row:hidden group-hover/row:hidden">{t("chat.model.fixed")}</span>}
                      <span className="absolute right-2.5 grid w-3.5 place-items-center text-caption tabular-nums text-muted-foreground">
                        {on ? <Check aria-hidden className="size-3.5 text-ring" /> : <span aria-hidden>{i + 1}</span>}
                      </span>
                    </button>
                    {star(provider, m.slug, nameOf(m), false, false)}
                  </div>
                );
              })}
            </>
          )}
          {(accountGone || models === null || unlisted || quick.length > 0) && <div role="separator" className={LINE} />}
        </>
      )}
      {(ownSpec.effort || fast) &&
        // a model without levels (Claude's Haiku): said, not left out — the row
        // vanishing read as a broken menu
        (effortOptions.length > 1 || fast ? (
          subRow("effort", t("chat.effort.title"), showEffortChip && levelName)
        ) : models?.length && !accountGone ? (
          // the arrows reach it and it says why: a screen reader walks the items
          <div
            role="menuitem"
            aria-disabled
            tabIndex={-1}
            data-item=""
            aria-label={`${t("chat.effort.title")}: ${effortFixed}`}
            className={cn(ROW, "cursor-default text-muted-foreground hover:bg-transparent")}
            title={effortFixed}
            data-testid="effort-fixed"
          >
            {place === "left" && <span className="-ml-0.5 size-3.5 shrink-0" />}
            <span className="flex-1">{t("chat.effort.title")}</span>
            <span>{effortOptions.length ? effortLabel(effortOptions[0], t) : t("chat.effort.fixed")}</span>
          </div>
        ) : null)}
      {subRow("more", t("chat.picker.moreModels"))}
    </div>
  );

  return (
    <Popover open={open} onOpenChange={(o) => (o ? openMenu(null) : close())}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverTrigger asChild>
        <button
          ref={chipRef}
          aria-label={`${t("chat.picker.aria")}: ${[accountText, fullLabel, showEffortChip ? effortLabel(effLabel, t) : null].filter(Boolean).join(" · ")}`}
          title={[accountText, fullLabel !== modelLabel && fullLabel].filter(Boolean).join("\n") || undefined}
          data-testid="account-model-chip"
          className="ml-auto flex h-7 min-w-0 items-center gap-1.5 rounded-full px-2 text-caption text-muted-foreground hover:bg-accent hover:text-accent-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
        >
          <ProviderLogo provider={provider} />
          {modelLabel && <span className="max-w-40 truncate">{modelLabel}</span>}
          {fast?.on && <Zap aria-label={t("composer.fastOn")} className="size-3.5 text-warn" />}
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
        // its right edge on the chip's: the menu stays still whatever opens beside it
        align="end"
        side={side}
        ref={panelRef}
        // the same while it fades out (12 when closed moved the closing menu)
        collisionPadding={{ top: topClearance(), right: 12, bottom: 12, left: 12 }}
        data-testid="account-model-panel"
        onKeyDown={onMenuKey}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (sub === "more") soon(() => searchRef.current?.focus());
          else focusCard("main");
        }}
        // Esc steps back before it closes: the question, the search, the side menu
        onEscapeKeyDown={(e) => {
          if (!pending && !sub) return;
          e.preventDefault();
          if (pending) cancelSwitch();
          else if (sub === "more" && query) setQuery("");
          else closeSub();
        }}
        // the menus themselves are the cards: this is only where they hang
        className="group/menu w-auto overflow-visible rounded-none border-0 bg-transparent p-0 shadow-none"
      >
        {confirmCard || (
          <>
            {(place !== "over" || !sub) && mainCard}
            {sub === "effort" && effortCard}
            {sub === "more" && moreCard}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

const TOP_ROW = { i: 0, key: null };
/** one look for the menu, its side menus and the question */
const CARD = "rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg";
const ROW = "relative flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-body outline-hidden select-none hover:bg-accent focus:bg-accent";
const LINE = "mx-2.5 my-1 h-px shrink-0 bg-border/60";

/** "Claude · Work"; the provider alone once when the account wears its name */
const accountTitle = (p: Profile) => [...new Set([providerName(p.provider), accountName(p)])].join(" · ");

/** the level as rising bars, lit up to it (Off lights none) */
function EffortBars({ options, idx, on }: { options: string[]; idx: number; on: boolean }) {
  const ladder = options.filter((o) => !isThinkingOff(o));
  const lit = ladder.indexOf(options[idx]);
  return (
    <span aria-hidden className={cn("relative flex h-3 w-4.5 shrink-0 items-end gap-[1.5px]", on && lit >= 0 && "effort-bars")}>
      {ladder.map((o, i) => (
        <i key={o} className={cn("w-[2.5px] rounded-[1.5px] bg-current", i > lit && "opacity-20")} style={{ height: `${4 + (8 * i) / Math.max(1, ladder.length - 1)}px` }} />
      ))}
    </span>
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
  return <div className="px-2.5 py-1.5 text-label leading-snug text-muted-foreground">{text}</div>;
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
    <div aria-hidden className="effort-pixels pointer-events-none absolute inset-0 overflow-hidden rounded-md">
      <div className="effort-pixels-grid">
        {cells.map((c, i) => (c ? <span key={i} data-spark={c.spark || undefined} style={c.style} /> : <i key={i} />))}
      </div>
    </div>
  );
}
