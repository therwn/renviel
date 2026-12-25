import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ExternalLink,
  Globe,
  Maximize2,
  Minimize2,
  RotateCw,
  Bot,
  Hand,
  Square,
  UserRound,
  Check,
  SquareDashedMousePointer,
  CodeXml,
  Undo2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { isClosing } from "@/lib/layers";
import { api, BrowserRect, confirmDialog, onAgentBrowser, onBrowserDownloadBlocked, onBrowserPage, onBrowserPick, type BrowserProfile } from "@/api";
import { profileErrorText, profileName, readProfile, saveProfile } from "@/lib/browser-profile";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { tt, useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { ICON_BTN } from "@/lib/chrome";
import { pickErrorText, type PickedElement } from "@/lib/pick";
import { devtoolsErrorText, devtoolsRefusal } from "@/lib/browser-devtools";
import { onMotionChange, reducedMotion } from "@/lib/appearance";
import { useTheme } from "@/lib/theme";
import {
  clearAbove,
  displayUrl,
  latestWins,
  nextPaneLabel,
  overlaps,
  paneBounds,
} from "@/lib/browser";

// layers that sit over the page and handle Esc themselves
const LAYERS =
  '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [role="menu"], [role="listbox"]';
const isTooltip = (el: Element) => !!el.querySelector('[data-slot="tooltip-content"]');
// cards in the transcript that ask for an answer (approval, question, the
// compact offer) are role=alertdialog for screen readers, but they sit in the
// page, under the pane, not over it: they never hide it or keep Esc
const isInline = (el: Element) => el.hasAttribute("data-inline-card");

// the native pane is drawn ABOVE all app UI, so whatever the DOM opens over
// it would sit underneath and look frozen. Modal dialogs hide the pane
// outright; menus, popovers and selects only while they overlap it.
// Tooltips never do — they open on hover with no delay, and hiding the page
// for each one flashed it blank. Toasts don't either: the pane stops above
// them (`toastBoxes` → clearAbove).
function covered(holder: DOMRect): boolean {
  // a panel being dragged: its drop zones and the moving window must not
  // end up under the page (Dock.tsx useDockDrag sets this)
  if (document.body.dataset.dockDrag) return true;
  for (const el of document.querySelectorAll(LAYERS)) {
    if (isTooltip(el) || isInline(el)) continue;
    // a Radix Popover is role=dialog too, but anchored — judged by overlap
    const anchored = !!el.closest("[data-radix-popper-content-wrapper]");
    const modal = !anchored && (el.getAttribute("role") ?? "").includes("dialog");
    if (modal || overlaps(holder, el.getBoundingClientRect())) return true;
  }
  // the avatar's balloon (LioBalloon.tsx): over the page only where it reaches
  // it. Its laid-out box: on screen it is still growing when this looks
  const balloon = document.querySelector<HTMLElement>("[data-lio-balloon]");
  return !!balloon && overlaps(holder, new DOMRect(balloon.offsetLeft, balloon.offsetTop, balloon.offsetWidth, balloon.offsetHeight));
}

// something open that Esc should close before it leaves full screen
// (one on its way out doesn't count: the second of a quick Esc Esc was lost)
function escLayerOpen(): boolean {
  for (const el of document.querySelectorAll(LAYERS)) if (!isTooltip(el) && !isInline(el) && !isClosing(el)) return true;
  return false;
}

// toasts on screen — Sonner keeps the ones past its visible count in the
// DOM, transparent (data-visible=false)
function toastBoxes(): DOMRect[] {
  return [...document.querySelectorAll('[data-sonner-toast]:not([data-visible="false"])')].map((el) =>
    el.getBoundingClientRect()
  );
}

// the Beta handle (BetaReport) sits on the window's right edge, over the
// side panel — the pane stops where it starts so it stays clickable. Only
// while it's really on top: the full-screen overlay paints over it.
function edgeHandle(): DOMRect | null {
  const el = document.querySelector("[data-beta-handle]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return hit && el.contains(hit) ? r : null;
}

// An embedded browser: a real child webview (src-tauri/src/browser.rs) laid
// over a placeholder div, so external pages render natively (no
// X-Frame-Options issues like an iframe). The webview lives on top of the app
// UI — we keep it glued to the placeholder's rect and hide it whenever the
// panel isn't visible.
export default function BrowserView({
  url,
  nonce,
  claim = null,
  active,
  full,
  zoom,
  onToggleFull,
  onClose,
  onPick,
  sessionId,
  profiles,
  onProfilesChanged,
  devtools = false,
}: {
  url: string;
  /** changes on every link click, the same link again included */
  nonce: number;
  /** an agent asked for this page: its request's one-time token, passed
   *  with the pane's creation so that pane becomes the agent's
   *  (agent_browser.rs `claim`) */
  claim?: string | null;
  active: boolean;
  full: boolean;
  /** the app webview's zoom (Settings → Zoom): CSS px → logical px */
  zoom: number;
  onToggleFull: () => void;
  onClose: () => void;
  /** an element the person picked in the page (the page's own text: it may
   *  only fill the composer) */
  onPick: (el: PickedElement) => void;
  /** the open session: its pages use the profile chosen for it */
  sessionId: string | null;
  /** the named profiles (Settings.browser_profiles) */
  profiles: BrowserProfile[];
  onProfilesChanged: (list: BrowserProfile[]) => void;
  /** Settings → Advanced → developer tools for the in-app browser: a pane
   *  gets them when it is made (browser.rs), so a change opens it again */
  devtools?: boolean;
}) {
  const t = useT();
  // where this session's pages keep their cookies (browser_profiles.rs)
  const [profile, setProfile] = useState(() => readProfile(sessionId, profiles));
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const [naming, setNaming] = useState<string | null>(null);
  const holderRef = useRef<HTMLDivElement>(null);
  // label of the pane being opened / shown — page events are matched on it
  const paneRef = useRef<string | null>(null);
  // set once browser_open resolved: the pane exists and can be placed
  const [pane, setPane] = useState<string | null>(null);
  // the element picker runs in the page (toolbar's Pick button); it ends
  // with a pick, Esc, the toggle, a new page or a new pane
  const [picking, setPicking] = useState(false);
  // the pane an agent asked for and whose agent that is (agent_browser.rs
  // `owned`; gone with the pane, `released`), and the agent's turn using it
  // now (`active` until the turn ends, `idle`; `taken` once the person
  // clicked or typed in the page, `took-over`). Said in the toolbar.
  const [owner, setOwner] = useState<{ label: string; session: string } | null>(null);
  const [use, setUse] = useState<{ label: string; session: string; taken: boolean } | null>(null);
  useEffect(() => {
    const un = onAgentBrowser((r) => {
      if (r.kind === "gone") return;
      const { label, session_id: session } = r;
      if (r.kind === "owned" && label) setOwner({ label, session });
      else if (r.kind === "active" && label) setUse({ label, session, taken: false });
      else if (r.kind === "took-over" && label) setUse({ label, session, taken: true });
      else if (r.kind === "idle") setUse((u) => (u?.session === session ? null : u));
      else if (r.kind === "released" && label) {
        setOwner((o) => (o?.label === label ? null : o));
        setUse((u) => (u?.label === label ? null : u));
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);
  const claimRef = useRef(claim);
  claimRef.current = claim;
  const pickingRef = useRef(false);
  pickingRef.current = picking;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const [reloadKey, setReloadKey] = useState(0);
  // what the pane really shows: links, redirects and scripts move it away
  // from the link that opened it
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  // a load we started (open / reload) that hasn't shown a page yet
  const [pending, setPending] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [obscured, setObscured] = useState(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // a hard reload restarts at the page the pane was on, not the first link —
  // that one reload only: a later click on the link opens the link
  const restartRef = useRef<{ link: string; at: string } | null>(null);
  // another session's profile came on screen: the pane closed and waits for
  // the person (`parked`: the page it was on, offered again)
  const parkRef = useRef(false);
  const [parked, setParked] = useState<string | null>(null);
  // the latest "Open in browser" (the toast of a refused download calls it)
  const openExternalRef = useRef<() => Promise<void>>(async () => {});
  // re-places the pane now (set while it is placed) — the DOM watcher below
  // calls it when toasts come and go, so the pane makes room at once
  const syncRef = useRef<(() => void) | null>(null);

  const shownUrl = parked ?? pageUrl ?? pending ?? url;
  const { host, rest } = displayUrl(shownUrl);

  // the agent's chip: this session's agent (using the page now, or not), or
  // another session's, which can't use it while this session is on screen
  // (the chip once said "this session's" for either)
  const ownedHere = !!pane && owner?.label === pane;
  const agentHere = ownedHere && owner?.session === sessionId;
  const busy = agentHere && use?.label === pane && use.session === sessionId ? use : null;
  // the session on screen beside the pane and the cursor's look go to the
  // backend: an agent acts only beside its own session (agent_browser.rs
  // `on_screen`), and its cursor in the page follows the app's theme,
  // motion setting and language
  const { resolved } = useTheme();
  const [reduce, setReduce] = useState(reducedMotion);
  useEffect(() => onMotionChange(() => setReduce(reducedMotion())), []);
  useEffect(() => {
    if (!pane) return;
    const look = {
      theme: resolved,
      reduce,
      click: t("agentBrowser.cursor.click"),
      type: t("agentBrowser.cursor.type"),
      press: t("agentBrowser.cursor.press"),
    };
    void api.browserAgentView(pane, sessionId, look).catch(() => {});
  }, [pane, sessionId, resolved, reduce, t]);
  // while the agent uses the page, a click or a key of the person's in it
  // takes it over: asked once a second, so the toolbar says so at once (the
  // agent's next action hears it anyway)
  const watched = busy && !busy.taken ? pane : null;
  useEffect(() => {
    if (!watched) return;
    const id = setInterval(() => void api.browserAgentTouched(watched).catch(() => {}), 1000);
    return () => clearInterval(id);
  }, [watched]);

  // another session on screen with the panel open: its own profile. The
  // pane on the last session's cookies closes, so it never becomes this
  // session's (nor its agent's: the next `browser_open` would otherwise get
  // the old profile with the new session's id). Nothing opens by itself: the
  // last session's page (its address may carry a token) loads under this
  // profile only if the person asks.
  useEffect(() => {
    const next = readProfile(sessionId, profiles);
    if (next === profileRef.current) return;
    parkRef.current = true;
    setParked(shownUrl);
    setProfile(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    const un = onBrowserPage((p) => {
      if (p.label !== paneRef.current) return;
      setPageUrl(p.url);
      setPending(null);
      setLoading(!p.finished);
      // something loaded after all (a slow server outlived the probe)
      setFailed(null);
      // a new document: the picker of the old one is gone (browser.rs
      // disarms on the same event)
      if (!p.finished) setPicking(false);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // the picker's answer, read by browser.rs from the navigation it cancelled:
  // an element, or null for Esc in the page. One pick per arming, so the
  // button turns off either way.
  useEffect(() => {
    const un = onBrowserPick((p) => {
      if (p.label !== paneRef.current) return;
      setPicking(false);
      if (p.element) onPickRef.current(p.element);
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // the pane refuses every download; say so, or the page just looks broken
  // (the backend sends at most one per pane every few seconds)
  useEffect(() => {
    const un = onBrowserDownloadBlocked((p) => {
      if (p.label !== paneRef.current) return;
      const what = p.name || tt("browser.downloadFile");
      toast.info(tt("browser.downloadBlocked", { host: p.host || "…", what }), {
        id: "browser-download-blocked",
        action: { label: tt("browser.openExternal"), onClick: () => void openExternalRef.current() },
      });
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // (re)create the pane for every link click (the same link again too —
  // `nonce`) and on a hard reload
  useEffect(() => {
    const restart = restartRef.current;
    restartRef.current = null;
    const park = parkRef.current;
    parkRef.current = false;
    if (park) {
      // the old pane closes (the cleanup below ran); no new one yet
      paneRef.current = null;
      setPane(null);
      setPicking(false);
      setPageUrl(null);
      setPending(null);
      setFailed(null);
      setLoading(false);
      return;
    }
    setParked(null);
    const target = restart && restart.link === url ? restart.at : url;
    const label = nextPaneLabel();
    let dead = false;
    let opened = false;
    // set before the open resolves — a fast local page may commit first
    paneRef.current = label;
    setPane(null);
    setPicking(false);
    setPageUrl(null);
    setPending(target);
    setFailed(null);
    setLoading(true);
    // A native webview is visible the moment it exists (there is no hidden
    // creation), so it is only created once its placeholder is on screen
    // with a settled size: a link clicked while another tab was showing
    // (display:none) or while the panel was still growing from 0 put it at
    // a made-up rect over the sidebar and the traffic lights. The wait also
    // keeps an unseen Browser tab from loading (and playing) the page.
    const open = () => {
      const h = holderRef.current?.getBoundingClientRect();
      if (dead || opened || !h || h.width < 2 || h.height < 2) return;
      opened = true;
      ro.disconnect();
      const box = clearAbove(h, toastBoxes());
      api
        .browserOpen(
          label,
          target,
          paneBounds(box.height >= 2 ? box : h, zoomRef.current, edgeHandle()),
          profileRef.current,
          sessionRef.current,
          // the agent's token, for the page it asked for only (a hard reload
          // restarts elsewhere; the backend spends a token once anyway)
          restart ? null : claimRef.current
        )
        .then(() => {
          // an unmount during the open can't close what doesn't exist yet —
          // close it once creation actually lands
          if (dead) void api.browserClose(label).catch(() => {});
          else setPane(label);
        })
        .catch((e) => {
          if (dead) return;
          setFailed(profileErrorText(e));
          setLoading(false);
        });
    };
    // fires on observe, when the tab is shown and for every frame of the
    // panel's expand transition — open once it has stopped moving
    let settle = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(settle);
      settle = window.setTimeout(open, 80);
    });
    if (holderRef.current) ro.observe(holderRef.current);
    return () => {
      dead = true;
      clearTimeout(settle);
      ro.disconnect();
      if (paneRef.current === label) paneRef.current = null;
      if (opened) void api.browserClose(label).catch(() => {});
    };
  }, [url, nonce, reloadKey, profile]);

  // a page that can't load at all (server down, unknown host, bad
  // certificate) leaves WKWebView blank and fires no event: if nothing has
  // shown shortly after a load started, ask whether the server is reachable
  // and explain instead of leaving an empty pane — and give up waiting after
  // a while even when it is (the card clears if the page still arrives).
  // WebView2 shows its own error page, which counts as loaded.
  useEffect(() => {
    if (!pane || !pending) return;
    let dead = false;
    const fail = (why: string) => {
      if (dead) return;
      setFailed(why);
      setLoading(false);
    };
    const probe = setTimeout(() => {
      api.browserProbe(pending).catch((e) => fail(String(e)));
    }, 1500);
    const slow = setTimeout(() => fail(t("browser.noPage")), 15000);
    return () => {
      dead = true;
      clearTimeout(probe);
      clearTimeout(slow);
    };
  }, [pane, pending, t]);

  useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      const h = holderRef.current?.getBoundingClientRect();
      setObscured(!!h && covered(h));
      syncRef.current?.();
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    // style/data-state too: Radix positions a popper after mounting it, and
    // toasts slide in and fan out on hover (data-mounted / data-expanded) —
    // where they end up is only known once they've moved (transitionend)
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "data-state", "data-mounted", "data-removed", "data-expanded", "data-visible", "data-dock-drag"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("transitionend", schedule, true);
    check();
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("transitionend", schedule, true);
    };
  }, [full]);

  const place = useMemo(
    () =>
      pane ? latestWins((r: BrowserRect | null) => api.browserPlace(pane, r)) : null,
    [pane]
  );

  // keep the pane glued to the placeholder — position can change without a
  // size change (sidebar collapse, panel resize end), so poll + resize listener
  useEffect(() => {
    if (!place) return;
    if (!active || obscured || failed) {
      place(null);
      return;
    }
    let last = "";
    const sync = () => {
      const h = holderRef.current?.getBoundingClientRect();
      if (!h || h.width < 2 || h.height < 2) return;
      const box = clearAbove(h, toastBoxes());
      const b = box.height >= 2 ? paneBounds(box, zoom, edgeHandle()) : null;
      const key = b ? `${b.x},${b.y},${b.width},${b.height}` : "hidden";
      if (key === last) return;
      last = key;
      place(b);
    };
    syncRef.current = sync;
    // ResizeObserver tracks every layout step of a drag-resize; the interval
    // only catches position-only drifts (sidebar collapse) it can't see
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    });
    if (holderRef.current) ro.observe(holderRef.current);
    sync();
    const id = setInterval(sync, 400);
    window.addEventListener("resize", sync);
    return () => {
      if (syncRef.current === sync) syncRef.current = null;
      ro.disconnect();
      cancelAnimationFrame(raf);
      clearInterval(id);
      window.removeEventListener("resize", sync);
    };
  }, [place, active, obscured, failed, full, zoom]);

  // Esc leaves full screen (while the app, not the page, has focus) — before
  // the composer's Esc-to-stop, which is hidden behind the overlay. Open
  // dialogs and menus keep their own Esc; toasts don't count (Sonner has no
  // Esc — a 30 s update toast kept Esc from doing anything)
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      // a running picker takes Esc first (below)
      if (e.key !== "Escape" || escLayerOpen() || pickingRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      onToggleFull();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full, onToggleFull]);

  // counts armings: an answer that comes back after the person stopped (or
  // armed again) is not theirs to report
  const armRef = useRef(0);
  const stopPicking = useCallback(() => {
    armRef.current++;
    setPicking(false);
    const label = paneRef.current;
    if (label) void api.browserPick(label, false).catch(() => {});
  }, []);

  // Esc while the app has the keyboard (the Pick button was just clicked)
  // stops the picker; in the page, the script handles Esc itself
  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || escLayerOpen()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stopPicking();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [picking, stopPicking]);

  const togglePick = () => {
    if (!pane) return;
    if (picking) {
      stopPicking();
      return;
    }
    const n = ++armRef.current;
    setPicking(true);
    api.browserPick(pane, true).catch((e) => {
      if (armRef.current !== n || paneRef.current !== pane) return;
      setPicking(false);
      toast.error(pickErrorText(e));
    });
  };

  // a fresh pane at the page it was on (not the link that opened it)
  // another profile: the pane opens again at the page it was on
  const pickProfile = (next: string) => {
    if (next === profile) return;
    saveProfile(sessionId, next);
    restartRef.current = { link: url, at: shownUrl };
    setProfile(next);
  };
  const createProfile = () => {
    const name = naming ?? "";
    api
      .browserProfileAdd(name)
      .then((p) => {
        setNaming(null);
        onProfilesChanged([...profiles, p]);
        pickProfile(p.id);
      })
      .catch((e) => toast.error(profileErrorText(e)));
  };
  const clearProfile = async () => {
    const name = profileName(profile, profiles);
    if (!(await confirmDialog(t("browser.profile.clearAsk", { name }), undefined, { yes: "clear" }))) return;
    // WebView2 holds its data folder while a pane uses it
    if (pane) await api.browserClose(pane).catch(() => {});
    try {
      await api.browserProfileClear(profile, sessionId);
      toast.success(t("browser.profile.cleared", { name }));
    } catch (e) {
      toast.error(profileErrorText(e));
    }
    restartRef.current = { link: url, at: shownUrl };
    setReloadKey((k) => k + 1);
  };
  const removeProfile = async () => {
    const name = profileName(profile, profiles);
    if (!(await confirmDialog(t("browser.profile.removeAsk", { name }), undefined, { yes: "remove" }))) return;
    const id = profile;
    if (pane) await api.browserClose(pane).catch(() => {});
    try {
      await api.browserProfileRemove(id);
    } catch (e) {
      toast.error(profileErrorText(e));
    }
    onProfilesChanged(profiles.filter((p) => p.id !== id));
    saveProfile(sessionId, "default");
    restartRef.current = { link: url, at: shownUrl };
    setProfile("default");
    setReloadKey((k) => k + 1);
  };

  const restart = () => {
    restartRef.current = { link: url, at: shownUrl };
    setReloadKey((k) => k + 1);
  };

  // the setting changed: the pane opens again at its page with (or without)
  // the tools; nothing to do while no pane is open
  const devtoolsRef = useRef(devtools);
  useEffect(() => {
    if (devtoolsRef.current === devtools) return;
    devtoolsRef.current = devtools;
    if (paneRef.current) restart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devtools]);

  const openDevtools = () => {
    if (!pane) return;
    api.browserDevtools(pane).catch((e) => {
      // a pane made before the setting was on: made again, with the tools
      if (devtoolsRefusal(e) === "reopen") {
        restart();
        toast.info(t("browser.devtools.reopened"));
        return;
      }
      toast.error(devtoolsErrorText(e));
    });
  };

  const reload = () => {
    // a page that never loaded (or just failed) has nothing to reload in
    // place — start over
    if (!pane || !pageUrl || failed) {
      restart();
      return;
    }
    setLoading(true);
    setPending(pageUrl);
    api.browserReload(pane).catch(restart);
  };

  const openExternal = async () => {
    // ask for the live URL: in-page navigations (pushState) fire no event
    const live = pane ? await api.browserUrl(pane).catch(() => null) : null;
    const target = live && /^https?:\/\//i.test(live) ? live : shownUrl;
    api.openUrl(target).catch(() => {});
  };
  openExternalRef.current = openExternal;

  return (
    <div
      className={
        full
          ? "fixed inset-0 z-50 flex flex-col bg-background"
          : "flex min-h-0 flex-1 flex-col"
      }
    >
      <div
        // full screen: this row is the window's top edge — the top bar's
        // height and centre line (lib/chrome), clear of the traffic lights
        // and the FloatingChrome buttons like the chat header, and
        // draggable (the page covers every other drag region)
        data-tauri-drag-region={full || undefined}
        className={cn(
          "@container/bar flex shrink-0 items-center gap-0.5 border-b border-border px-2",
          full ? "h-(--topbar-h) pr-3" : "h-9"
        )}
        style={full ? { paddingLeft: "var(--chrome-clear)" } : undefined}
      >
        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
        {ownedHere && !busy && (
          <span
            className="flex shrink-0 items-center gap-1 rounded-full bg-foreground/10 px-1.5 py-px text-caption font-medium"
            title={agentHere ? t("agentBrowser.ownedTip") : t("agentBrowser.otherTip")}
            data-testid="agent-browser-chip"
            data-owner={agentHere ? "this" : "other"}
          >
            <Bot className="size-3" aria-hidden />
            {/* like the busy chip: below 30rem only the icon, so the host
              stays readable (the tip and screen readers keep the words) */}
            <span className="sr-only @[30rem]/bar:not-sr-only">
              {agentHere ? t("agentBrowser.owned") : t("agentBrowser.other")}
            </span>
          </span>
        )}
        {busy && (
          <span
            className="flex shrink-0 items-center gap-1"
            data-testid="agent-browser-chip"
            data-owner="this"
            data-state={busy.taken ? "taken" : "using"}
          >
            {/* a narrow toolbar keeps the host readable: the words go first
              (the tip and screen readers still say them) */}
            <span
              // one height with Stop and the toolbar's buttons (28px, ui-chrome "One height per row")
              className="flex h-7 min-w-0 items-center gap-1.5 rounded-full bg-foreground/10 px-2.5 text-caption leading-none font-medium"
              title={busy.taken ? t("agentBrowser.tookOverTip") : t("agentBrowser.usingTip")}
              aria-live="polite"
            >
              {busy.taken ? <Hand className="size-3 shrink-0" aria-hidden /> : <AgentDots />}
              <span className="sr-only @[30rem]/bar:not-sr-only @[30rem]/bar:truncate">
                {busy.taken ? t("agentBrowser.tookOver") : t("agentBrowser.using")}
              </span>
            </span>
            {busy.taken && (
              <Button
                variant="ghost"
                size="sm"
                className="text-caption @max-[30rem]/bar:w-7 @max-[30rem]/bar:px-0"
                title={t("agentBrowser.handBackTip")}
                onClick={() => void api.browserAgentHandBack(busy.label).catch(() => {})}
                data-testid="agent-browser-hand-back"
              >
                <Undo2 className="size-3.5" aria-hidden />
                <span className="sr-only @[30rem]/bar:not-sr-only">{t("agentBrowser.handBack")}</span>
              </Button>
            )}
            {/* filled like the pill beside it (an outline next to a fill
              reads as shorter at the same height) */}
            <Button
              variant="secondary"
              size="sm"
              className="text-caption @max-[30rem]/bar:w-7 @max-[30rem]/bar:px-0"
              title={t("agentBrowser.stopTip")}
              onClick={() => void api.stopTurn(busy.session).catch(() => {})}
              data-testid="agent-browser-stop"
            >
              <Square className="size-3.5 fill-current" aria-hidden />
              {/* narrow: a 28px square, like the toolbar's icon buttons */}
              <span className="sr-only @[30rem]/bar:not-sr-only">{t("agentBrowser.stop")}</span>
            </Button>
          </span>
        )}
        {/* the host is the only sign of which site this is — it stays
          whole (and in full contrast); the path truncates first */}
        <span
          className="flex min-w-0 flex-1 overflow-hidden text-caption"
          title={shownUrl}
          data-tauri-drag-region={full || undefined}
        >
          <span
            className="max-w-full shrink-0 truncate text-foreground"
            data-tauri-drag-region={full || undefined}
          >
            {host}
          </span>
          <span
            className="min-w-0 truncate text-muted-foreground"
            data-tauri-drag-region={full || undefined}
          >
            {rest}
          </span>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(ICON_BTN, profile !== "default" && "text-foreground")}
              title={t("browser.profile", { name: profileName(profile, profiles) })}
              aria-label={t("browser.profile", { name: profileName(profile, profiles) })}
              data-testid="browser-profile"
            >
              <UserRound />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-max max-w-64">
            {[{ id: "default", name: t("browser.profile.default") }, { id: "temp", name: t("browser.profile.temp") }, ...profiles].map((p) => (
              <DropdownMenuItem key={p.id} onSelect={() => pickProfile(p.id)} className="gap-2">
                <Check className={cn("size-3.5", p.id !== profile && "invisible")} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
              </DropdownMenuItem>
            ))}
            {profile === "temp" && <div className="px-2 pb-1 pl-8 text-caption text-muted-foreground">{t("browser.profile.tempHint")}</div>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setNaming("")}>{t("browser.profile.new")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void clearProfile()}>{t("browser.profile.clear")}</DropdownMenuItem>
            {profile !== "default" && profile !== "temp" && (
              <DropdownMenuItem variant="destructive" onSelect={() => void removeProfile()}>
                {t("browser.profile.remove")}
              </DropdownMenuItem>
            )}
            <div className="px-2 pt-1 pb-1.5 text-caption text-muted-foreground">{t("browser.profile.noImport")}</div>
          </DropdownMenuContent>
        </DropdownMenu>
        <Dialog open={naming != null} onOpenChange={(o) => !o && setNaming(null)}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>{t("browser.profile.newTitle")}</DialogTitle>
              <DialogDescription>{t("browser.profile.newBody")}</DialogDescription>
            </DialogHeader>
            <input
              autoFocus
              value={naming ?? ""}
              maxLength={60}
              onChange={(e) => setNaming(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) createProfile();
              }}
              placeholder={t("browser.profile.namePlaceholder")}
              className="h-9 rounded-md border border-border bg-background px-3 text-body outline-none kbd:focus:border-foreground/30 focus:ring-2 focus:ring-foreground/[0.07]"
            />
            <DialogFooter>
              <Button variant="secondary" size="sm" onClick={() => setNaming(null)}>
                {t("browser.profile.cancel")}
              </Button>
              <Button size="sm" disabled={!naming?.trim()} onClick={createProfile}>
                {t("browser.profile.create")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        {/* a page that hasn't committed yet takes no script: the picker
          waits for one (pageUrl) */}
        <button
          type="button"
          className={cn(ICON_BTN, picking && "bg-ring/15 text-ring hover:bg-ring/20 hover:text-ring")}
          title={picking ? t("pick.armed") : t("pick.start")}
          aria-label={t("pick.start")}
          aria-pressed={picking}
          disabled={!pane || !pageUrl || !!failed}
          onClick={togglePick}
        >
          <SquareDashedMousePointer />
        </button>
        {devtools && (
          <button
            type="button"
            className={ICON_BTN}
            title={t("browser.devtools.open")}
            aria-label={t("browser.devtools.open")}
            disabled={!pane || !!failed}
            onClick={openDevtools}
            data-testid="browser-devtools"
          >
            <CodeXml />
          </button>
        )}
        <button type="button" className={ICON_BTN} title={t("browser.reload")} aria-label={t("browser.reload")} onClick={reload}>
          <RotateCw className={cn(loading && "animate-spin")} />
        </button>
        <button
          type="button"
          className={ICON_BTN}
          title={t("browser.openExternal")}
          aria-label={t("browser.openExternal")}
          onClick={() => void openExternal()}
        >
          <ExternalLink />
        </button>
        <button
          type="button"
          className={ICON_BTN}
          title={full ? t("browser.exitFullscreen") : t("browser.fullscreen")}
          aria-label={full ? t("browser.exitFullscreen") : t("browser.fullscreen")}
          onClick={onToggleFull}
        >
          {full ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button type="button" className={ICON_BTN} title={t("browser.close")} aria-label={t("browser.close")} onClick={onClose}>
          <X />
        </button>
      </div>
      {/* the page is a native view that no rounded corner clips: it stays
        inside the card's curve (owner's darker card around it went 2026-12-24) */}
      <div ref={holderRef} className={cn("relative min-h-0 flex-1", !full && "mx-1.5 mb-1.5")}>
        {parked && !failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-label text-muted-foreground">
            {t("browser.profile.switched", { name: profileName(profile, profiles) })}
            <span className="max-w-full break-all opacity-60">{parked}</span>
            <Button variant="outline" size="sm" onClick={restart}>
              {t("browser.profile.openHere")}
            </Button>
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-label text-muted-foreground">
            {t("browser.failed")}
            <span className="max-w-full break-all opacity-60">{failed}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void openExternal()}
            >
              <ExternalLink /> {t("browser.openExternal")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// three dots, the agent cursor's own mark while it works (its pill pulses the
// same way); still under reduced motion (`motion-safe`)
function AgentDots() {
  return (
    <span className="flex shrink-0 gap-0.5" aria-hidden>
      {[0, 1, 2].map((i) => (
        <i
          key={i}
          className="block size-[3px] rounded-full bg-foreground motion-safe:animate-pulse"
          style={{ animationDelay: `${i * 200}ms` }}
        />
      ))}
    </span>
  );
}
