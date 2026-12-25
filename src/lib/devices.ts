// Pure helpers for the Device panel (components/DevicePanel.tsx, backend devices.rs).
import type { Device, DeviceAgentAct, DeviceAgentEvent, DeviceAgentRequest } from "../api";
import { tt, type I18nKey } from "../i18n";
import { showInvisible } from "./untrusted";

type T = (key: I18nKey, vars?: Record<string, string | number>) => string;

/** a simulator that is booted or a device adb can talk to */
export const deviceRunning = (d: Device) => d.state === "booted" || d.state === "device";

type Shown = { clientWidth: number; clientHeight: number; naturalWidth: number; naturalHeight: number };

/** object-contain: the picture fills one side and is centred on the other */
function fit(img: Shown) {
  const scale = Math.min(img.clientWidth / img.naturalWidth, img.clientHeight / img.naturalHeight);
  return { scale, left: (img.clientWidth - img.naturalWidth * scale) / 2, top: (img.clientHeight - img.naturalHeight * scale) / 2 };
}

/** A point on the shown screen (CSS px inside the image) as a pixel of the
 *  screenshot itself, which is what the device's tap takes. Off the picture:
 *  null, or with `clamp` its nearest edge (a swipe that ends past the screen
 *  still swipes to it). */
export function devicePixel(offsetX: number, offsetY: number, img: Shown | null, clamp = false): { x: number; y: number } | null {
  if (!img || !img.clientWidth || !img.clientHeight || !img.naturalWidth || !img.naturalHeight) return null;
  const { scale, left, top } = fit(img);
  // whole pixels first: the picture's own edge maps back a hair past it
  let x = Math.round((offsetX - left) / scale);
  let y = Math.round((offsetY - top) / scale);
  if (x < 0 || y < 0 || x > img.naturalWidth || y > img.naturalHeight) {
    if (!clamp) return null;
    x = Math.min(Math.max(x, 0), img.naturalWidth);
    y = Math.min(Math.max(y, 0), img.naturalHeight);
  }
  return { x: Math.round(x), y: Math.round(y) };
}

/** `devicePixel` the other way: a pixel of the screenshot as a point on the
 *  shown picture (CSS px inside the image), where the agent cursor goes. */
export function deviceToElement(px: number, py: number, img: Shown | null): { x: number; y: number } | null {
  if (!img || !img.clientWidth || !img.clientHeight || !img.naturalWidth || !img.naturalHeight) return null;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  const { scale, left, top } = fit(img);
  return { x: left + px * scale, y: top + py * scale };
}

const clipText = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const KEY_NAME: Record<string, I18nKey> = {
  back: "dev.key.back",
  home: "dev.key.home",
  enter: "dev.key.enter",
  delete: "dev.key.delete",
  app_switch: "dev.key.appSwitch",
};

/** a key `device_key` presses, in words ("" for one it doesn't know) */
export function deviceKeyName(key: string, t: T): string {
  const k = KEY_NAME[key];
  return k ? t(k) : "";
}

/** The agent cursor's caption for an input (`Tap`, `Type · hello`, `Key ·
 *  Back`). It comes from the agent, so hiding characters are made visible. */
export function deviceActLabel(a: Pick<DeviceAgentAct, "action" | "detail">, t: T): string {
  const detail = clipText(showInvisible(a.detail ?? ""), 24);
  switch (a.action) {
    case "tap":
      return t("dev.act.tap");
    case "long_press":
      return t("dev.act.longPress");
    case "swipe":
      return t("dev.act.swipe");
    case "type":
      return t("dev.act.type", { text: detail });
    case "key":
      return t("dev.act.key", { key: deviceKeyName(a.detail, t) || detail });
    case "launch":
      return t("dev.act.launch", { app: detail });
    case "open":
      // devices.rs `act_link`: a web link comes as `https://host` and reads
      // as the host; a deep link comes whole (`market://details?id=com.x`)
      return t("dev.act.open", { site: /^https?:\/\//i.test(detail) ? detail.replace(/^https?:\/\//i, "") : detail });
  }
  return "";
}

/** A link as a chat row names it: a web link's host; any other link whole
 *  (`new URL("market://details?id=x").host` is "details", which is no site). */
export function linkSite(u: string): string {
  try {
    const url = new URL(u);
    if (/^https?:$/.test(url.protocol) && url.host) return url.host;
  } catch {
    /* not a URL the browser reads: as it is */
  }
  return u;
}

// Device names by id, for the chat's rows (lib/tool-label.ts: "Tapped on
// Pixel 9"): what the panel listed and what the agent acted on.
const NAMES = new Map<string, string>();

export function rememberDevices(list: { id: string; name: string }[]) {
  for (const d of list) if (d.id && d.name) NAMES.set(d.id, d.name);
}

/** the name of the device with `id`, "" when none is known */
export function deviceName(id: string): string {
  return NAMES.get(id) ?? "";
}

/** The device a device tool's result names (devices.rs `done_on` /
 *  `device_named`: "tapped on Pixel 9 (android emulator-5554)", "Pixel 9
 *  (android emulator-5554): a picture of …"), "" when it names none. */
export function deviceOfResult(output: string | null | undefined): string {
  if (!output) return "";
  const done = /^(?:tapped|pressed and held|swiped|pressed [a-z_]+|typed|installed|launched|opened) on (.+) \((?:ios|android) [^\s()]+\)$/m.exec(output);
  if (done) return done[1];
  const shot = /^(.+) \((?:ios|android) [^\s()]+\): /m.exec(output);
  return shot ? shot[1] : "";
}

/** The agents acting on devices now, by device (`platform` + `id`): each
 *  device's latest input and whose turn made it (DevicePanel's badge). */
export type DeviceActing = { session: string; platform: string; id: string; device: string; at: number };
export type DeviceActingMap = Record<string, DeviceActing>;

const actKey = (platform: string, id: string) => `${platform}\u001f${id}`;

/** `a` acted on its device at `now`. */
export function actingAdd(m: DeviceActingMap, a: Pick<DeviceAgentAct, "session_id" | "platform" | "id" | "device">, now: number): DeviceActingMap {
  return { ...m, [actKey(a.platform, a.id)]: { session: a.session_id, platform: a.platform, id: a.id, device: a.device, at: now } };
}

/** `session`'s turn ended: its devices are no longer acted on. */
export function actingDone(m: DeviceActingMap, session: string): DeviceActingMap {
  const out: DeviceActingMap = {};
  for (const [k, v] of Object.entries(m)) if (v.session !== session) out[k] = v;
  return out;
}

/** inputs older than `ms` go (an agent that stopped without a turn's end) */
export function actingPrune(m: DeviceActingMap, now: number, ms: number): DeviceActingMap {
  const out: DeviceActingMap = {};
  for (const [k, v] of Object.entries(m)) if (now - v.at < ms) out[k] = v;
  return out;
}

/** What the badge is about: the agent on the shown device (`here`), else
 *  the one that acted last on another; null when none acts. */
export function actingShown(m: DeviceActingMap, shown: { platform: string; id: string } | null): { acting: DeviceActing; here: boolean } | null {
  const own = shown ? m[actKey(shown.platform, shown.id)] : undefined;
  if (own) return { acting: own, here: true };
  let latest: DeviceActing | null = null;
  for (const v of Object.values(m)) if (!latest || v.at > latest.at) latest = v;
  return latest ? { acting: latest, here: false } : null;
}

/** a refusal in the person's words (`device:<code>[:<detail>]`) */
export function deviceErrorText(e: unknown): string {
  const s = String(e).replace(/^Error:\s*/, "");
  const m = /^device:([a-z-]+)(?::(.*))?$/s.exec(s);
  if (!m) return s;
  switch (m[1]) {
    case "no-idb":
      return tt("dev.err.noIdb");
    case "no-adb":
      return tt("dev.err.noAdb");
    case "no-emulator":
      return tt("dev.err.noEmulator");
    case "package":
      return tt("dev.err.package");
    case "app":
      return tt("dev.err.app");
    case "url":
      return tt("dev.err.url");
    case "timeout":
      return tt("dev.err.timeout");
    case "unknown":
      return tt("dev.err.unknown");
    case "not-running":
      return tt("dev.err.notRunning");
    case "ios-mac":
      return tt("dev.err.iosMac");
    case "no-screen":
      return tt("dev.err.noScreen");
    case "ascii":
      return tt("dev.err.ascii");
    case "percent":
      return tt("dev.err.percent");
    case "long":
      return tt("dev.err.long");
    case "no-key":
      return tt("dev.err.noKey");
    default:
      return m[2] || s;
  }
}

const VIA: Record<DeviceAgentRequest["via"], I18nKey> = {
  simulator: "dev.ask.via.simulator",
  emulator: "dev.ask.via.emulator",
  usb: "dev.ask.via.usb",
  network: "dev.ask.via.network",
};

/** What the device question (DeviceAsk.tsx) says: the device, the action, the
 *  app it concerns and, for a link, a package or a text, the whole link, path
 *  or text, and which device it is (`which`: how it is connected and its
 *  serial, so a phone and an emulator both called "Pixel 9" read apart).
 *  Everything in it comes from the agent or the device, so hiding
 *  characters are made visible. */
export function deviceAskText(
  r: DeviceAgentRequest,
  session: string,
  t: (key: I18nKey, vars?: Record<string, string | number>) => string,
): { title: string; lead: string; detail: string; which: string } {
  const which = t("dev.ask.which", { via: t(VIA[r.via] ?? "dev.ask.via.usb"), serial: showInvisible(r.serial ?? "") });
  return { ...askText(r, session, t), which };
}

function askText(
  r: DeviceAgentRequest,
  session: string,
  t: (key: I18nKey, vars?: Record<string, string | number>) => string,
): { title: string; lead: string; detail: string } {
  const device = showInvisible(r.device);
  const detail = showInvisible(r.target ?? "");
  if (r.action === "open") {
    const site = showInvisible(r.site || r.target || "");
    // a link with no host (tel:, sms:, one the url crate can't read): its "site"
    // is the link itself, and either answer covers only that link
    const one = !r.site || r.site === r.target;
    return { title: t("dev.ask.openTitle", { device }), lead: t(one ? "dev.ask.openLeadOne" : "dev.ask.openLead", { device, session, site }), detail };
  }
  const app = showInvisible(r.app ?? "");
  if (r.action === "launch") {
    return { title: t("dev.ask.launchTitle", { device, app }), lead: t("dev.ask.launchLead", { device, session, app }), detail: "" };
  }
  // "" = devices.rs couldn't tell which app is in front
  if (r.action === "touch") {
    return { title: t("dev.ask.touchTitle", { device }), lead: app ? t("dev.ask.touchLead", { device, session, app }) : t("dev.ask.touchLeadAny", { device, session }), detail: "" };
  }
  if (r.action === "type") {
    return { title: t("dev.ask.typeTitle", { device }), lead: app ? t("dev.ask.typeLead", { device, session, app }) : t("dev.ask.typeLeadAny", { device, session }), detail };
  }
  if (r.action === "install") {
    return { title: t("dev.ask.installTitle", { device }), lead: t("dev.ask.installLead", { device, session }), detail };
  }
  // "app": start one app and tap, swipe and type in it (devices.rs Need::App)
  return { title: t("dev.ask.appTitle", { device, app }), lead: t("dev.ask.appLead", { device, session, app }), detail: "" };
}

/** The device questions after `r`: a question joins the queue once (by its
 *  `req`), and `gone` drops the questions a turn's end closed or a newer one
 *  replaced (devices.rs `join`: one no call waits on any more that reads the
 *  same). Two questions are never folded into one here: devices.rs already
 *  makes a call wait on the question open for the same session and grant
 *  keys, so two left on screen ask for different grants, and one click must
 *  answer only the one shown. Two devices of one name read apart by `which`.
 *  An agent's input (`act`) and a turn's end (`done`) are the Device panel's,
 *  never a question. */
export function queueDeviceAsk(q: DeviceAgentRequest[], r: DeviceAgentEvent): DeviceAgentRequest[] {
  if (r.kind === "gone") {
    const gone = new Set(r.reqs);
    return q.filter((a) => !gone.has(a.req));
  }
  if (r.kind !== "ask") return q;
  return q.some((a) => a.req === r.req) ? q : [...q, r];
}
