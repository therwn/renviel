// An agent's visual in the chat (the `renviel` tool show_visual, visuals.rs):
// its page in an <iframe sandbox="allow-scripts"> from the app's own scheme —
// an opaque origin under a no-network policy — sized to what it draws, in the
// app's colours (sent on load and on every theme change), with full screen,
// reload, and a still copy (no script) to open in the browser or save as HTML
// above it.
import { addToDraft } from "@/lib/drafts";
import { stripInvisible } from "@/lib/untrusted";
import { useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { toastError } from "@/lib/error-text";
import { ChevronLeft, ChevronRight, CodeXml, Copy, Download, ExternalLink, FileCode2, ImageDown, LayoutDashboard, Maximize2, PictureInPicture2, RotateCcw, TriangleAlert } from "lucide-react";
import { api, pickSavePath } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./AgentCard";
import { appZoom } from "@/lib/use-window-chrome";
import { afterUpdate, snapshotRect, linkHost, linkOpensDirectly, readRefusal, readVisualMessage, refusalText, themeVars, visualFixText, visualUrl, WEBVIEW2_URL, type VisualRefusal, type VisualUpdate } from "@/lib/visuals";
import { sameVisual, VisualCodeContext } from "@/lib/visual-code";
import { VisualCodeInline } from "./VisualCode";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const STUB = typeof window !== "undefined" && (window as unknown as { __RENVIEL_STUB__?: boolean }).__RENVIEL_STUB__ === true;
const isLight = () => !document.documentElement.classList.contains("dark");
/** after a link question is closed, the frame's links are ignored this long */
const LINK_MUTE_MS = 5000;

/** one frame of the visual: the page, its height, the theme bridge */
function VisualFrame({
  session,
  id,
  version,
  push,
  title,
  onLink,
  onError,
  toDraft,
}: {
  session: string;
  id: string;
  /** an older version; undefined = the newest */
  version?: number;
  /** new data for the page without reloading it (update_visual) */
  push?: { seq: number; data: unknown } | null;
  title: string;
  onLink: (href: string) => void;
  onError: (msg: string) => void;
  /** where rv.send's text goes: the message box (addToDraft) */
  toDraft: (session: string, text: string) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(160);
  // the browser mock has no custom scheme: the page goes in as srcdoc
  const [srcdoc, setSrcdoc] = useState<string | null>(null);
  const [src] = useState(() => visualUrl(session, id, isLight(), undefined, version));
  useEffect(() => {
    if (!STUB) return;
    void invoke<string>("visual_page", { sessionId: session, id, light: isLight(), version: version ?? null }).then(setSrcdoc, () => setSrcdoc(""));
  }, [session, id, version]);
  // rv.data and every rv.onData in the page (BOOT)
  useEffect(() => {
    if (push) ref.current?.contentWindow?.postMessage({ rv: 1, type: "data", data: push.data }, "*");
  }, [push]);
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  // a link the frame sends opens the pane by itself only after the person's
  // own click in the frame (its script can post one too, on a timer): one
  // link per click into it; else a single question at a time, and none for a
  // while after the person closed one
  const toastId = `visual-link-${useId()}`;
  const used = useRef(true);
  const sent = useRef(true);
  const asking = useRef(false);
  const muteUntil = useRef(0);
  const sendTheme = useCallback(() => {
    const w = ref.current?.contentWindow;
    if (w) w.postMessage({ rv: 1, type: "theme", ...themeVars() }, "*");
  }, []);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      // only this frame's own messages
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const m = readVisualMessage(e.data);
      if (!m) return;
      if (m.type === "size") setH(m.h);
      else if (m.type === "ready") sendTheme();
      else if (m.type === "link") link(m.href);
      else if (m.type === "error") onError(m.msg);
      else if (m.type === "send") sendText(m.text);
      // rv.state.set: kept for this card's own visual
      else if (m.type === "state") void invoke("visual_state_set", { sessionId: session, id, json: m.json }).catch(() => {});
    };
    // rv.send: text for the message box, never sent. Same rule as a
    // link, and its own once-per-click: anything the script posts on its own
    // (a timer, a second call) is dropped without a word
    const sendText = (raw: string) => {
      const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
      const ok = linkOpensDirectly({
        frameFocused: document.activeElement === ref.current,
        windowFocused: document.hasFocus(),
        activation: activation ? activation.isActive : null,
        used: sent.current,
      });
      const text = stripInvisible(raw).trim();
      if (!ok || !text) return;
      sent.current = true;
      toDraft(session, text);
      toast.success(tRef.current("visual.fixAdded"), { id: `${toastId}-send` });
    };
    const link = (href: string) => {
      const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
      if (
        linkOpensDirectly({
          frameFocused: document.activeElement === ref.current,
          windowFocused: document.hasFocus(),
          activation: activation ? activation.isActive : null,
          used: used.current,
        })
      ) {
        used.current = true;
        onLink(href);
        return;
      }
      const host = linkHost(href);
      if (!host || asking.current || Date.now() < muteUntil.current) return;
      asking.current = true;
      const done = () => {
        asking.current = false;
        muteUntil.current = Date.now() + LINK_MUTE_MS;
      };
      toast(tRef.current("visual.linkAsk", { host }), {
        id: toastId,
        duration: 15_000,
        action: {
          label: tRef.current("visual.linkOpen"),
          onClick: () => {
            done();
            onLink(href);
          },
        },
        onDismiss: done,
        onAutoClose: done,
      });
    };
    // focus moving into the frame (a click in it) arms one link
    const onBlur = () => {
      used.current = false;
      sent.current = false;
    };
    window.addEventListener("message", onMsg);
    window.addEventListener("blur", onBlur);
    // the app's theme or palette changed: the visual follows
    const mo = new MutationObserver(sendTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => {
      window.removeEventListener("message", onMsg);
      window.removeEventListener("blur", onBlur);
      mo.disconnect();
    };
  }, [sendTheme, onLink, onError, toastId, session, id, toDraft]);
  // a question left open goes with the frame
  useEffect(() => () => void toast.dismiss(toastId), [toastId]);
  if (STUB && srcdoc === null) return <div className="h-40 animate-pulse rounded-lg bg-muted" />;
  return (
    <iframe
      ref={ref}
      title={title}
      // scripts only: no same origin, no top navigation, popups, forms or downloads
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      {...(STUB ? { srcDoc: srcdoc ?? "" } : { src })}
      onLoad={sendTheme}
      // as tall as what it draws (+2 px against rounding, which drew a scrollbar)
      className="block w-full border-0 bg-transparent"
      style={{ height: Math.min(Math.max(h + 2, 60), 6000) }}
    />
  );
}

export function VisualCard({
  session,
  id,
  title,
  onOpenLink,
  inWindow = false,
  toDraft = addToDraft,
}: {
  session: string;
  id: string;
  title: string;
  /** a link the visual's page opened (http(s) only) */
  onOpenLink: (href: string) => void;
  /** drawn in its own window: no "open in a window" there */
  inWindow?: boolean;
  /** where text for the message box goes (the visual's window hands it to the main window) */
  toDraft?: (session: string, text: string) => void;
}) {
  const t = useT();
  const [nonce, setNonce] = useState(0);
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // versions (update_visual): how many, which one is on screen (null =
  // the newest), the latest title, data posted in without a reload
  const [versions, setVersions] = useState(1);
  const [shown, setShown] = useState<number | null>(null);
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const [push, setPush] = useState<{ seq: number; data: unknown } | null>(null);
  // this computer's web view gets no visual (no_webrtc.rs): the card says
  // why in the visual's place, with no still copy, picture or window
  const [refused, setRefused] = useState<VisualRefusal | null>(null);
  const state = useRef({ versions, shown });
  state.current = { versions, shown };
  useEffect(() => {
    let live = true;
    void invoke<{ versions: number; title: string; refused?: unknown }>("visual_info", { sessionId: session, id })
      .then((v) => {
        if (!live) return;
        setVersions(Math.max(1, v.versions));
        if (v.title) setNewTitle(v.title);
        setRefused(readRefusal(v.refused));
      })
      .catch(() => {});
    const un = listen<VisualUpdate>("visual-updated", (e) => {
      const u = e.payload;
      if (u.session !== session || u.id !== id) return;
      const next = afterUpdate(state.current, u);
      setVersions(next.versions);
      setShown(null);
      setError(null);
      if (next.push) setPush((p) => ({ seq: (p?.seq ?? 0) + 1, data: u.data }));
      else {
        setPush(null);
        setNonce((n) => n + 1);
      }
      void invoke<{ versions: number; title: string }>("visual_info", { sessionId: session, id }).then((v) => v.title && setNewTitle(v.title), () => {});
    });
    return () => {
      live = false;
      void un.then((f) => f());
    };
  }, [session, id]);
  const name = newTitle || title || t("visual.untitled");
  const onError = useCallback((m: string) => setError(m), []);
  const version = shown ?? undefined;
  // its code: in the right side's Code panel, else (no panels here) under the visual
  const codeHost = useContext(VisualCodeContext);
  const [inline, setInline] = useState(false);
  const inPanel = sameVisual(codeHost?.open, { session, id });
  const codeShown = codeHost ? inPanel : inline;
  const toggleCode = () => (codeHost ? codeHost.show(inPanel ? null : { session, id, version }) : setInline((o) => !o));
  // the panel follows the version on screen
  const panelVersion = codeHost?.open?.version;
  const showCode = useRef(codeHost?.show);
  showCode.current = codeHost?.show;
  const stepped = useRef(version);
  useEffect(() => {
    if (stepped.current === version) return;
    stepped.current = version;
    if (inPanel && panelVersion !== version) showCode.current?.({ session, id, version });
  }, [version, inPanel, panelVersion, session, id]);
  // the file name a saved copy gets
  const stem = name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "visual";
  const step = (d: number) => {
    const to = Math.min(Math.max((shown ?? versions) + d, 1), versions);
    setShown(to === versions ? null : to);
    setPush(null);
    setError(null);
  };
  // a copy that leaves the app runs no script (visuals.rs still_copy): in the
  // person's browser nothing stops WebRTC, so the copy is the page as this
  // card's frame draws it now, scripts taken out (BOOT's `still`)
  const body = useRef<HTMLDivElement>(null);
  const still = () =>
    new Promise<string>((resolve, reject) => {
      const w = body.current?.querySelector("iframe")?.contentWindow;
      if (!w) return reject(new Error("visual:still"));
      const done = () => {
        window.removeEventListener("message", on);
        clearTimeout(timer);
      };
      const on = (e: MessageEvent) => {
        if (e.source !== w) return;
        const m = readVisualMessage(e.data);
        if (m?.type !== "still") return;
        done();
        if (m.html) resolve(m.html);
        else reject(new Error("visual:still"));
      };
      const timer = setTimeout(() => {
        done();
        reject(new Error("visual:still"));
      }, 5000);
      window.addEventListener("message", on);
      w.postMessage({ rv: 1, type: "still" }, "*");
    });
  const failed = (e: unknown) => (/visual:still/.test(String(e)) ? toast.error(t("visual.stillFailed")) : toastError(e));
  const open = async () => {
    try {
      await invoke("visual_open", { sessionId: session, id, html: await still() });
    } catch (e) {
      failed(e);
    }
  };
  const save = async () => {
    try {
      const html = await invoke<string>("visual_still", { sessionId: session, id, html: await still() });
      const path = await pickSavePath(`${stem}.html`, [{ name: "HTML", extensions: ["html"] }]);
      if (path) await api.writeFile(path, html);
    } catch (e) {
      failed(e);
    }
  };
  // a picture of the frame as it shows: the webview's own pixels, so the
  // frame is brought into view and the menu is gone first
  const picture = async (save: boolean) => {
    const frame = body.current?.querySelector("iframe");
    if (!frame) return;
    try {
      const to = save ? await pickSavePath(`${stem}.png`, [{ name: "PNG", extensions: ["png"] }]) : null;
      if (save && !to) return;
      frame.scrollIntoView({ block: "nearest" });
      await new Promise((r) => setTimeout(r, 220));
      // inside the chat's scroll area (a button floating over it aside)
      let view: Element | null = frame.parentElement;
      while (view && view !== document.body && !/(auto|scroll)/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
      const box = (view ?? document.body).getBoundingClientRect();
      const viewport = { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, innerWidth), bottom: Math.min(box.bottom, innerHeight) };
      const rect = snapshotRect(frame.getBoundingClientRect(), viewport, appZoom());
      if (!rect) {
        toast.error(t("visual.snapHidden"));
        return;
      }
      document.documentElement.dataset.snapshot = "";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await invoke("visual_snapshot", { rect, saveTo: to });
      delete document.documentElement.dataset.snapshot;
      if (!save) toast.success(t("visual.copied"));
    } catch (e) {
      delete document.documentElement.dataset.snapshot;
      if (String(e) === "snapshot:hidden") toast.error(t("visual.snapHidden"));
      else toastError(e);
    }
  };
  const btn = "grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";
  const btnSm = "grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40";
  return (
    <div
      data-visual-id={id}
      className="my-1.5 w-full min-w-0 max-w-full overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.05)] transition-shadow data-[flash]:ring-2 data-[flash]:ring-ring/50"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
        <LayoutDashboard className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-body font-medium">{name}</span>
        {versions > 1 && (
          // its versions (update_visual): the newest unless the person steps back
          <span className="flex shrink-0 items-center text-caption tabular-nums text-muted-foreground">
            <button type="button" className={btnSm} aria-label={t("visual.older")} title={t("visual.older")} disabled={(shown ?? versions) <= 1} onClick={() => step(-1)}>
              <ChevronLeft className="size-3.5" />
            </button>
            <span aria-live="polite">{t("visual.version", { n: shown ?? versions, of: versions })}</span>
            <button type="button" className={btnSm} aria-label={t("visual.newer")} title={t("visual.newer")} disabled={shown === null} onClick={() => step(1)}>
              <ChevronRight className="size-3.5" />
            </button>
          </span>
        )}
        {error && (
          <span className="flex shrink-0" title={error}>
            <StatusBadge tone="red">{t("visual.error")}</StatusBadge>
          </span>
        )}
        {error && (
          // one click puts the error in the message box for the agent; nothing is sent
          <button
            type="button"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => {
              toDraft(session, visualFixText(name, id, error, t));
              toast.success(t("visual.fixAdded"));
            }}
          >
            {t("visual.fix")}
          </button>
        )}
        <button type="button" className={cn(btn, codeShown && "bg-accent text-foreground")} title={t(codeShown ? "visual.codeHide" : "visual.codeShow")} aria-label={t("visual.codeShow")} aria-pressed={codeShown} onClick={toggleCode}>
          <CodeXml className="size-3.5" />
        </button>
        {!inWindow && !refused && (
          // beside the chat while it moves on
          <button
            type="button"
            className={btn}
            title={t("visual.window")}
            aria-label={t("visual.window")}
            onClick={() => void api.openVisualWindow(session, id).catch((e) => toastError(e))}
          >
            <PictureInPicture2 className="size-3.5" />
          </button>
        )}
        {!refused && (
          // full screen, reload, the still copy and pictures: only for a drawn visual
          <>
            <button type="button" className={btn} title={t("visual.full")} aria-label={t("visual.full")} onClick={() => setFull(true)}>
              <Maximize2 className="size-3.5" />
            </button>
            <button
              type="button"
              className={btn}
              title={t("visual.reload")}
              aria-label={t("visual.reload")}
              onClick={() => {
                setError(null);
                setPush(null);
                setNonce((n) => n + 1);
              }}
            >
              <RotateCcw className="size-3.5" />
            </button>
            <button type="button" className={btn} title={t("visual.open")} aria-label={t("visual.open")} onClick={() => void open()}>
              <ExternalLink className="size-3.5" />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger className={btn} title={t("visual.saveMenu")} aria-label={t("visual.saveMenu")}>
                <Download className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => void picture(true)}>
                  <ImageDown /> {t("visual.savePng")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void picture(false)}>
                  <Copy /> {t("visual.copyImage")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void save()}>
                  <FileCode2 /> {t("visual.save")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
      <div ref={body} className={cn("px-3 py-2.5")}>
        {refused ? (
          // what to update, in the person's language (the scheme's own page is English)
          <div role="status" className="flex items-start gap-2 py-1 text-body text-muted-foreground">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
            <div className="min-w-0 space-y-1.5">
              <p>{refusalText(refused, t)}</p>
              {refused.kind !== "engine" && (
                <button
                  type="button"
                  className="rounded-md text-caption text-foreground underline underline-offset-2 hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  onClick={() => void api.openUrl(WEBVIEW2_URL).catch((e) => toastError(e))}
                >
                  {t("visual.refused.get")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <VisualFrame key={`${nonce}:${shown ?? "new"}`} session={session} id={id} version={version} push={push} title={name} onLink={onOpenLink} onError={onError} toDraft={toDraft} />
        )}
      </div>
      {!codeHost && inline && <VisualCodeInline visual={{ session, id, version }} />}
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent className="flex h-[min(88vh,960px)] w-[min(94vw,1200px)] max-w-none flex-col content-stretch gap-0 p-0 sm:max-w-none">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2.5 pr-12">
            <LayoutDashboard className="size-4 text-muted-foreground" aria-hidden />
            <DialogTitle className="truncate text-body font-medium">{name}</DialogTitle>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-4">
            {full && !refused && <VisualFrame key={`${nonce}:${shown ?? "new"}`} session={session} id={id} version={version} push={push} title={name} onLink={onOpenLink} onError={onError} toDraft={toDraft} />}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** while the agent is still writing it */
export function VisualPending({ title }: { title: string }) {
  const t = useT();
  return (
    <div className="my-1.5 flex h-28 w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-border text-body">
      <LayoutDashboard className="size-4 text-muted-foreground" aria-hidden />
      <span className="working-shimmer font-medium">{title ? t("visual.makingNamed", { title }) : t("visual.making")}</span>
    </div>
  );
}
