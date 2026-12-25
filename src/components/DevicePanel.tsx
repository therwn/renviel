// The Device panel (backend devices.rs): iOS simulators and Android emulators /
// devices on this computer. A running one's screen is read a few times a second
// while the panel is on screen, and again at once after an input; a click taps,
// a drag swipes (Android, and iOS with idb installed; a drag that ends past the
// screen swipes to its edge); text, an app to install, an app to start and a
// URL to open go through the bar under it. The device picked here is the
// agent's default (`devicePick`). While an agent acts on a device (devices.rs
// `agent-device` `act`), the agent cursor shows where over its screen and a
// badge above it says so, with Stop (the turn's own stop); the turn's end
// (`done`) takes both away. Each device keeps whose agent acts on it, so with
// two sessions on two devices the badge and its Stop are those of the shown
// device's agent, and one turn's end leaves the other's alone. The cursor is
// placed after the layout that shows the badge (which shrinks the screen),
// and again when the screen's box changes size. A closed panel isn't opened
// for it: the chat's row says what the agent did (lib/tool-label.ts).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppWindow, Link2, Package, Play, Power, RefreshCw, Send, Smartphone, Square } from "lucide-react";
import { toast } from "sonner";
import { api, onAgentDevice, pickDir, pickFile, type Device, type DeviceAgentAct } from "../api";
import { useT } from "../i18n";
import { cn } from "@/lib/utils";
import { ICON_BTN_SM } from "@/lib/chrome";
import { IS_MAC } from "@/lib/platform";
import {
  actingAdd,
  actingDone,
  actingPrune,
  actingShown,
  deviceActLabel,
  deviceErrorText,
  devicePixel,
  deviceRunning,
  deviceToElement,
  rememberDevices,
  type DeviceActingMap,
} from "@/lib/devices";
import type { AgentCursorEvent } from "@/lib/agent-cursor";
import { AgentCursor } from "./AgentCursor";

/** screens a second while the panel shows a running device */
const FRAME_MS = 700;
/** the cursor dims to "between steps" this long after an input */
const REST_MS = 1500;
/** the badge goes this long after the agent's last input when no turn's end came */
const AGENT_IDLE_MS = 60_000;

/** where the cursor is: whose input put it there, the point (screen px) and
 *  its caption, and where that was drawn in the screen box */
type Spot = { session: string; platform: string; id: string; x: number; y: number; label: string; drawn: { x: number; y: number } };

export function DevicePanel({ visible, onStopTurn }: { visible: boolean; onStopTurn?: (sessionId: string) => Promise<unknown> | void }) {
  const t = useT();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [field, setField] = useState("");
  const [acting, setActing] = useState<DeviceActingMap>({});
  // the session whose Stop was pressed (its button waits for the turn's end)
  const [stopping, setStopping] = useState<string | null>(null);
  const [cursor, setCursor] = useState<AgentCursorEvent | null>(null);
  // the latest input to draw: drawn after the render that shows the badge
  const [pendingAct, setPendingAct] = useState<{ a: DeviceAgentAct; n: number } | null>(null);
  const spot = useRef<Spot | null>(null);
  const restTimer = useRef(0);
  const imgRef = useRef<HTMLImageElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const down = useRef<{ x: number; y: number } | null>(null);
  // a new frame now (after an input), the poll going on from there
  const kick = useRef<() => void>(() => {});
  // where the agent last touched each device (screen px): its typing and keys show there
  const lastAt = useRef(new Map<string, { x: number; y: number }>());

  const load = useCallback(() => {
    api.deviceList().then(
      (list) => {
        rememberDevices(list);
        setDevices(list);
        setPick((cur) => (cur && list.some((d) => d.id === cur) ? cur : (list.find(deviceRunning) ?? list[0])?.id ?? null));
      },
      () => setDevices([])
    );
  }, []);
  useEffect(() => {
    if (visible) load();
  }, [visible, load]);

  const dev = devices?.find((d) => d.id === pick) ?? null;
  const running = !!dev && deviceRunning(dev);
  const devRef = useRef(dev);
  devRef.current = dev;

  // the device picked here is the one an agent uses when it names none (gap 11)
  useEffect(() => {
    if (dev) void api.devicePick(dev.platform, dev.id).catch(() => {});
  }, [dev?.platform, dev?.id]);

  // the screen, only while it can be seen
  useEffect(() => {
    if (!visible || !dev || !running) {
      setShot(null);
      kick.current = () => {};
      return;
    }
    let dead = false;
    let timer = 0;
    let inFlight = false;
    let again = false;
    const tick = () => {
      inFlight = true;
      again = false;
      api
        .deviceScreenshot(dev.platform, dev.id)
        .then((s) => !dead && setShot(s), () => {})
        .finally(() => {
          inFlight = false;
          if (!dead) timer = window.setTimeout(tick, again ? 0 : FRAME_MS);
        });
    };
    kick.current = () => {
      if (dead) return;
      if (inFlight) {
        again = true;
        return;
      }
      clearTimeout(timer);
      tick();
    };
    tick();
    return () => {
      dead = true;
      clearTimeout(timer);
      kick.current = () => {};
    };
  }, [visible, dev?.id, dev?.platform, running]);

  // a pixel of the device's screen → a point in the screen box (the cursor's container)
  const place = (px: number, py: number) => {
    const img = imgRef.current;
    const p = deviceToElement(px, py, img);
    return p && img ? { x: p.x + img.offsetLeft, y: p.y + img.offsetTop } : null;
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  const tRef = useRef(t);
  tRef.current = t;

  const restSoon = () => {
    clearTimeout(restTimer.current);
    restTimer.current = window.setTimeout(() => setCursor({ type: "rest" }), REST_MS);
  };

  // another device shown: the cursor of the last one goes
  useEffect(() => {
    spot.current = null;
    setCursor({ type: "hide" });
  }, [dev?.id]);

  // an input on the shown device: a new frame, and the cursor where it went
  // (measured now, after the render that may have added the badge above)
  useLayoutEffect(() => {
    const a = pendingAct?.a;
    const shown = devRef.current;
    if (!a || !shown || shown.id !== a.id || shown.platform !== a.platform) return;
    kick.current();
    const label = deviceActLabel(a, tRef.current);
    const img = imgRef.current;
    const centre = img ? { x: img.naturalWidth / 2, y: img.naturalHeight / 2 } : null;
    const at = a.x != null && a.y != null ? { x: a.x, y: a.y } : null;
    if (at) lastAt.current.set(a.id, at);
    const from = at ?? lastAt.current.get(a.id) ?? centre;
    const p = from && placeRef.current(from.x, from.y);
    if (!from || !p) return;
    let ev: AgentCursorEvent;
    let end = { dev: from, drawn: p };
    if (a.action === "tap" || a.action === "long_press") ev = { type: "click", ...p, label };
    else if (a.action === "swipe") {
      const to = a.to && placeRef.current(a.to.x, a.to.y);
      ev = to ? { type: "swipe", ...p, to, label } : { type: "move", ...p, label };
      if (a.to && to) {
        lastAt.current.set(a.id, a.to);
        end = { dev: a.to, drawn: to };
      }
    } else if (a.action === "type") ev = { type: "type", ...p, label };
    else ev = { type: "move", ...p, label };
    spot.current = { session: a.session_id, platform: a.platform, id: a.id, x: end.dev.x, y: end.dev.y, label, drawn: end.drawn };
    setCursor(ev);
    restSoon();
  }, [pendingAct]);

  // the screen's box changed size (the panel resized, the badge came or
  // went): the cursor moves to where its point now is
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const s = spot.current;
      const shown = devRef.current;
      if (!s || !shown || shown.id !== s.id || shown.platform !== s.platform) return;
      const p = placeRef.current(s.x, s.y);
      // where it already is (the input just drawn): left alone, so a tap's ring isn't cut short
      if (!p || (Math.abs(p.x - s.drawn.x) < 1 && Math.abs(p.y - s.drawn.y) < 1)) return;
      s.drawn = p;
      setCursor({ type: "move", ...p, label: s.label });
      restSoon();
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [running, !!shot]);

  // the agents' inputs on the devices: whose agent acts on which, and the turn's end
  useEffect(() => {
    let n = 0;
    const timers = new Set<number>();
    const un = onAgentDevice((r) => {
      if (r.kind === "act") {
        rememberDevices([{ id: r.id, name: r.device }]);
        setActing((m) => actingAdd(m, r, Date.now()));
        setStopping((s) => (s === r.session_id ? null : s));
        // an agent that stops without a turn's end: its badge goes after a while
        const timer = window.setTimeout(() => {
          timers.delete(timer);
          setActing((m) => actingPrune(m, Date.now(), AGENT_IDLE_MS));
        }, AGENT_IDLE_MS + 50);
        timers.add(timer);
        setPendingAct({ a: r, n: ++n });
      } else if (r.kind === "done") {
        setActing((m) => actingDone(m, r.session_id));
        setStopping((s) => (s === r.session_id ? null : s));
        // only that session's cursor fades
        if (spot.current?.session === r.session_id) {
          spot.current = null;
          clearTimeout(restTimer.current);
          setCursor({ type: "hide", fade: true });
        }
      }
    });
    return () => {
      clearTimeout(restTimer.current);
      for (const timer of timers) clearTimeout(timer);
      void un.then((f) => f());
    };
  }, []);

  const act = (p: Promise<unknown>, after?: () => void) => {
    setBusy(true);
    p.then(
      () => {
        after?.();
        // the result on screen now, not at the next poll
        kick.current();
      },
      (e) => toast.error(deviceErrorText(e))
    ).finally(() => setBusy(false));
  };

  const pointer = (e: React.PointerEvent<HTMLImageElement>, clamp = false) => devicePixel(e.nativeEvent.offsetX, e.nativeEvent.offsetY, imgRef.current, clamp);

  if (devices == null) return <div className="p-4 text-label text-muted-foreground">…</div>;

  // the badge: the agent on the shown device, else the one that acted last elsewhere
  const badge = actingShown(acting, dev);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="device-panel">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <Smartphone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <select
          value={pick ?? ""}
          onChange={(e) => setPick(e.target.value || null)}
          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-label outline-none"
          aria-label={t("dev.pick")}
        >
          {devices.length === 0 && <option value="">{t("dev.none")}</option>}
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} · {d.detail} · {t(deviceRunning(d) ? "dev.on" : "dev.off")}
            </option>
          ))}
        </select>
        {dev && (
          <button
            type="button"
            className={ICON_BTN_SM}
            disabled={busy || dev.state === "offline" || dev.state === "unauthorized"}
            title={running ? t("dev.shutdown") : t("dev.boot")}
            aria-label={running ? t("dev.shutdown") : t("dev.boot")}
            onClick={() => act(running ? api.deviceShutdown(dev.platform, dev.id) : api.deviceBoot(dev.platform, dev.id), () => setTimeout(load, 1500))}
          >
            {running ? <Power /> : <Play />}
          </button>
        )}
        <button type="button" className={ICON_BTN_SM} title={t("dev.refresh")} aria-label={t("dev.refresh")} onClick={load}>
          <RefreshCw />
        </button>
      </div>

      {badge && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-2.5 py-1 text-label" role="status" data-testid="device-agent-badge">
          <span className="relative flex size-2 shrink-0" aria-hidden>
            <span className="absolute inline-flex size-full rounded-full bg-foreground opacity-40 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2 rounded-full bg-foreground" />
          </span>
          {(() => {
            const said = badge.here ? t("dev.agent.using") : t("dev.agent.usingOther", { device: badge.acting.device });
            return (
              <span className="min-w-0 flex-1 truncate font-medium" title={said}>
                {said}
              </span>
            );
          })()}
          {onStopTurn && (
            <button
              type="button"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-label text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              disabled={stopping === badge.acting.session}
              title={t("dev.agent.stopTip")}
              onClick={() => {
                const sid = badge.acting.session;
                setStopping(sid);
                // a stop that failed: the button can be pressed again
                void Promise.resolve(onStopTurn(sid)).catch(() => setStopping((s) => (s === sid ? null : s)));
              }}
              data-testid="device-agent-stop"
            >
              <Square className="size-2.5 fill-current" aria-hidden /> {t("dev.agent.stop")}
            </button>
          )}
        </div>
      )}

      <div ref={boxRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-background p-2">
        {devices.length === 0 ? (
          <p className="max-w-64 text-center text-label text-muted-foreground">{t(IS_MAC ? "dev.noneHint" : "dev.noneHintWin")}</p>
        ) : !running ? (
          <p className="max-w-64 text-center text-label text-muted-foreground">{t("dev.offHint")}</p>
        ) : shot ? (
          <img
            ref={imgRef}
            src={shot}
            alt={t("dev.screen")}
            draggable={false}
            className={cn("max-h-full max-w-full touch-none select-none rounded-lg object-contain", dev?.touch ? "cursor-pointer" : "cursor-default")}
            onPointerDown={(e) => {
              down.current = pointer(e);
              // the drag's end reaches the picture also when it leaves it
              if (down.current) e.currentTarget.setPointerCapture?.(e.pointerId);
            }}
            onPointerUp={(e) => {
              const from = down.current;
              down.current = null;
              const to = pointer(e, true);
              if (!dev?.touch || !from || !to) return;
              const far = Math.hypot(to.x - from.x, to.y - from.y) > 24;
              act(far ? api.deviceSwipe(dev.platform, dev.id, from.x, from.y, to.x, to.y) : api.deviceTap(dev.platform, dev.id, to.x, to.y));
            }}
            onPointerCancel={() => {
              down.current = null;
            }}
            data-testid="device-screen"
          />
        ) : (
          <p className="text-label text-muted-foreground">…</p>
        )}
        {running && shot && <AgentCursor event={cursor} />}
      </div>

      {dev && running && (
        <div className="flex shrink-0 flex-col gap-1.5 border-t border-border p-2">
          {!dev.touch && <p className="text-caption text-muted-foreground">{t(dev.platform === "ios" ? "dev.noTouchIos" : "dev.noTouch")}</p>}
          <div className="flex items-center gap-1">
            <input
              value={field}
              onChange={(e) => setField(e.target.value)}
              placeholder={t("dev.field")}
              className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-label outline-none kbd:focus:border-foreground/30"
              aria-label={t("dev.field")}
            />
            <button type="button" className={ICON_BTN_SM} disabled={busy || !field || !dev.touch} title={t("dev.type")} aria-label={t("dev.type")} onClick={() => act(api.deviceText(dev.platform, dev.id, field), () => setField(""))}>
              <Send />
            </button>
            <button type="button" className={ICON_BTN_SM} disabled={busy || !field.trim()} title={t("dev.launch")} aria-label={t("dev.launch")} onClick={() => act(api.deviceLaunch(dev.platform, dev.id, field.trim()))}>
              <AppWindow />
            </button>
            <button type="button" className={ICON_BTN_SM} disabled={busy || !field.trim()} title={t("dev.openUrl")} aria-label={t("dev.openUrl")} onClick={() => act(api.deviceOpenUrl(dev.platform, dev.id, field.trim()))}>
              <Link2 />
            </button>
            <button
              type="button"
              className={ICON_BTN_SM}
              disabled={busy}
              title={t(dev.platform === "ios" ? "dev.installIos" : "dev.installAndroid")}
              aria-label={t(dev.platform === "ios" ? "dev.installIos" : "dev.installAndroid")}
              onClick={() => {
                const choose = dev.platform === "ios" ? pickDir() : pickFile([{ name: "APK", extensions: ["apk"] }]);
                void choose.then((path) => path && act(api.deviceInstall(dev.platform, dev.id, path), () => toast.success(t("dev.installed"))));
              }}
            >
              <Package />
            </button>
          </div>
          <p className="text-caption text-muted-foreground">{t("dev.fieldHint")}</p>
        </div>
      )}
    </div>
  );
}
