import { describe, expect, it } from "vitest";
import { actingAdd, actingDone, actingPrune, actingShown, deviceActLabel, deviceAskText, deviceErrorText, devicePixel, deviceRunning, deviceToElement, queueDeviceAsk, type DeviceActingMap } from "./lib/devices";
import { PANELS, normalizeLayout } from "./lib/layout";
import { IMPORT_NEVER } from "./lib/settings-import";
import { setCurrentLanguage, t, tt } from "./i18n";
import toolsRs from "../src-tauri/src/renviel_tools.rs?raw";
import rustSrc from "../src-tauri/src/devices.rs?raw";
import settingsSrc from "./components/SettingsModal.tsx?raw";
import askSrc from "./components/DeviceAsk.tsx?raw";
import appSrc from "./App.tsx?raw";
import panelSrc from "./components/DevicePanel.tsx?raw";
import type { Device, DeviceAgentAct, DeviceAgentRequest } from "./api";

describe("the Device panel", () => {
  it("maps a click on the shown screen to the screenshot's pixels", () => {
    // a 1206×2622 screenshot shown 300 px wide in a 400×652 box: centred
    const img = { clientWidth: 400, clientHeight: 652, naturalWidth: 1206, naturalHeight: 2622 };
    const scale = Math.min(400 / 1206, 652 / 2622);
    const left = (400 - 1206 * scale) / 2;
    expect(devicePixel(left + 150 * scale, 300 * scale, img)).toEqual({ x: 150, y: 300 });
    expect(devicePixel(2, 10, img)).toBeNull(); // the empty band beside the picture
    expect(devicePixel(10, 10, null)).toBeNull();
  });

  it("knows a running device and says refusals plainly", () => {
    setCurrentLanguage("en");
    const d = (state: string) => ({ platform: "ios", id: "x", name: "x", state, detail: "", touch: false }) as Device;
    expect([d("booted"), d("device"), d("shutdown"), d("avd")].map(deviceRunning)).toEqual([true, true, false, false]);
    expect(deviceErrorText("device:no-idb")).toContain("idb");
    expect(deviceErrorText("Unable to boot")).toBe("Unable to boot");
  });

  it("shows each question once, never answers one the person didn't see, and drops a turn's questions when it ends", () => {
    // each retry after the 50 s wait stacked
    // another copy (devices.rs `join` now waits on the question on screen),
    // and copies left after the turn granted nothing
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    let q: DeviceAgentRequest[] = [];
    q = queueDeviceAsk(q, ask({ req: 1 }));
    q = queueDeviceAsk(q, ask({ req: 1 }));
    // 2 reads the same as 1 but has other grant keys (a
    // phone and an emulator from AVD Pixel_9 are both "Pixel 9"); folding it
    // into 1 let one "This session" grant the phone unseen
    q = queueDeviceAsk(q, ask({ req: 2 }));
    q = queueDeviceAsk(q, ask({ req: 3, action: "touch", app: "", whole_session: false }));
    q = queueDeviceAsk(q, ask({ req: 4, action: "touch", app: "", whole_session: false }));
    q = queueDeviceAsk(q, ask({ req: 5, session_id: "other" }));
    expect(q.map((a) => a.req)).toEqual([1, 2, 3, 4, 5]);
    // the turn of "s" ends with 1 and 3 closed
    q = queueDeviceAsk(q, { kind: "gone", session_id: "s", reqs: [1, 3] });
    expect(q.map((a) => a.req)).toEqual([2, 4, 5]);
    q = queueDeviceAsk(q, { kind: "gone", session_id: "s", reqs: [2, 4] });
    expect(q.map((a) => a.req)).toEqual([5]);
    // the window answers the one request it shows, and listens for "gone"
    expect(appSrc).toContain("void api.deviceAgentAnswer(head.req, answer)");
    expect(appSrc).not.toMatch(/for \(const req of [^)]*\) void api\.deviceAgentAnswer/);
    expect(appSrc).toContain("setDevAsks((q) => queueDeviceAsk(q, r));");
    expect(rustSrc).toContain('Gone { kind: "gone", session_id: session.to_string(), reqs }');
    // the agent is told the question closes with the turn (it
    // used to say the question stayed open, but the turn's end takes it away)
    expect(rustSrc).toContain("the question stays open in Renviel only while this turn runs");
    expect(rustSrc).not.toContain("you may {what}; the question stays open in Renviel. Try again once they have");
    setCurrentLanguage("en");
    expect(deviceErrorText("device:not-running")).toContain("isn't running");
  });

  // a phone whose model is Pixel 9 and an emulator
  // from AVD Pixel_9 asked two identical questions one after the other, and
  // the second granted the phone without the person seeing which it was
  it("tells two devices of one name apart, in both languages", () => {
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    for (const lang of ["en", "tr"] as const) {
      const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
      const emu = deviceAskText(ask({}), "Fix", tr);
      const phone = deviceAskText(ask({ req: 2, via: "usb", serial: "R58M123ABC" }), "Fix", tr);
      expect([emu.title, emu.lead]).toEqual([phone.title, phone.lead]);
      expect(emu.which).not.toBe(phone.which);
      expect(emu.which).toBe(t(lang, "dev.ask.which", { via: t(lang, "dev.ask.via.emulator"), serial: "emulator-5554" }));
      expect(phone.which).toContain("R58M123ABC");
      expect(phone.which).toContain(t(lang, "dev.ask.via.usb"));
      const net = deviceAskText(ask({ via: "network", serial: "192.168.1.5:5555" }), "Fix", tr).which;
      const sim = deviceAskText(ask({ platform: "ios", via: "simulator", serial: "0A1B2C3D" }), "Fix", tr).which;
      expect(new Set([emu.which, phone.which, net, sim]).size).toBe(4);
      // the serial comes from the device: hiders made visible
      expect(deviceAskText(ask({ serial: "R58\u202eM1" }), "Fix", tr).which).toContain("R58<U+202E>M1");
    }
    // the dialog shows it, and devices.rs sends it
    expect(askSrc).toContain('data-testid="device-ask-which"');
    expect(rustSrc).toContain("serial: who.id.clone(),");
    // a dead copy that reads the same as a new question leaves the window
    // (devices.rs `join` names it in `gone` before the new one is sent)
    let q: DeviceAgentRequest[] = [];
    q = queueDeviceAsk(q, ask({ req: 1, action: "touch", app: "", whole_session: false }));
    q = queueDeviceAsk(q, { kind: "gone", session_id: "s", reqs: [1] });
    q = queueDeviceAsk(q, ask({ req: 2, action: "touch", app: "", whole_session: false }));
    expect(q.map((a) => a.req)).toEqual([2]);
  });

  it("is a dock panel, and agents only get the devices when the person allows it", () => {
    expect(PANELS).toContain("device");
    expect(normalizeLayout({}).slot.device).toBe("right");
    expect(IMPORT_NEVER).toContain("agent_devices");
    expect(toolsRs).toContain("if devices_on {");
    expect(toolsRs).toContain("the person hasn't let agents use devices");
  });

  it("asks for a link or a package by naming it, in both languages", () => {
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    for (const lang of ["en", "tr"] as const) {
      const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
      const open = deviceAskText(ask({ action: "open", target: "https://attacker.example/?d=secret", site: "https://attacker.example" }), "Fix", tr);
      expect(open.detail).toBe("https://attacker.example/?d=secret");
      expect(open.lead).toContain("https://attacker.example");
      expect(open.lead).toContain("Pixel 9");
      expect(open.title).not.toBe(t(lang, "dev.ask.appTitle", { device: "Pixel 9", app: "com.example.myapp" }));
      // a link with no host: either answer covers only that link, and the lead says so
      const tel = deviceAskText(ask({ action: "open", target: "tel:+15550100", site: "tel:+15550100" }), "Fix", tr);
      expect(tel.lead).toBe(t(lang, "dev.ask.openLeadOne", { device: "Pixel 9", session: "Fix" }));
      expect(open.lead).toBe(t(lang, "dev.ask.openLead", { device: "Pixel 9", session: "Fix", site: "https://attacker.example" }));
      const inst = deviceAskText(ask({ action: "install", target: "/build/app.apk" }), "Fix", tr);
      expect(inst.detail).toBe("/build/app.apk");
      // devices.rs sends the path as it will be installed; the window marks
      // what can't be seen (a link with such characters is refused there)
      expect(deviceAskText(ask({ action: "install", target: "/build/ppa.\u202ekpa.apk" }), "Fix", tr).detail).toBe("/build/ppa.<U+202E>kpa.apk");
      expect(inst.title).not.toBe(open.title);
      // nothing on a device is allowed as a whole (Contacts' website field and
      // a tap on the link once reached a browser on the device's OK): the
      // question names the one app it covers, and says where what is typed
      // there can go
      const use = deviceAskText(ask({}), "Fix", tr);
      expect(use.detail).toBe("");
      expect(use.title).toContain("com.example.myapp");
      expect(use.lead).toBe(t(lang, "dev.ask.appLead", { device: "Pixel 9", session: "Fix", app: "com.example.myapp" }));
      expect(use.lead).toMatch(lang === "en" ? /covers this app only: every other app is asked about/ : /yalnızca bu uygulamayı kapsar: .*başka bir uygulamada.*ayrıca sorulur/);
      expect(use.lead).toMatch(lang === "en" ? /goes wherever this app sends it, and a tap on a link in it can open a browser/ : /gönderdiği yere gider; içindeki bir bağlantıya dokunmak da bir tarayıcı açabilir/);
      // the setting says it in one line (each app, install and site; a browser
      // every turn) and links the docs page that says the rest
      expect(tr("settings.advanced.agentDevicesDesc")).toMatch(lang === "en" ? /each app, each install and each site, and in a browser every turn/ : /Her uygulama, kurulum ve site için, tarayıcıda ise her tur/);
      expect(tr("settings.advanced.agentDevicesDesc").length).toBeLessThan(260);
      // gone: the claim that a device-wide answer covers apps the list doesn't know
      expect(tr("settings.advanced.agentDevicesDesc")).not.toMatch(/covered by the device's answer|cihaz için verdiğiniz yanıtın kapsamındadır/);
    }
  });

  // once a device was allowed, starting a browser and
  // typing into it asked nothing. devices.rs now asks for each app, and in a
  // browser or an app that sends what is typed (or one it can't name) for
  // taps each turn (no "This session": a tap can paste) and every text, shown.
  it("asks before a browser is started, tapped in or typed into, the text shown", () => {
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    for (const lang of ["en", "tr"] as const) {
      const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t(lang, k, v);
      const launch = deviceAskText(ask({ action: "launch", app: "com.android.chrome" }), "Fix", tr);
      expect(launch.title).toContain("com.android.chrome");
      expect(launch.lead).toBe(t(lang, "dev.ask.launchLead", { device: "Pixel 9", session: "Fix", app: "com.android.chrome" }));
      expect(launch.detail).toBe("");
      const touch = deviceAskText(ask({ action: "touch", app: "com.android.chrome" }), "Fix", tr);
      expect(touch.lead).toContain("com.android.chrome");
      expect(touch.lead).toMatch(lang === "en" ? /paste text copied in another app.*Your answer covers this turn/ : /başka bir uygulamada kopyalanan metni yapıştırabilir.*Yanıtınız bu turu kapsar/);
      const touchAny = deviceAskText(ask({ action: "touch", app: "" }), "Fix", tr);
      expect(touchAny.lead).toBe(t(lang, "dev.ask.touchLeadAny", { device: "Pixel 9", session: "Fix" }));
      expect(touchAny.lead).toMatch(lang === "en" ? /Your answer covers this turn/ : /Yanıtınız bu turu kapsar/);
      // the text goes in the question as it will be typed, hiders made visible
      const type = deviceAskText(ask({ action: "type", app: "com.android.chrome", target: "evil.example/?d=secret​" }), "Fix", tr);
      expect(type.detail).toBe("evil.example/?d=secret<U+200B>");
      expect(type.lead).toContain("com.android.chrome");
      expect(type.lead).toMatch(lang === "en" ? /Either answer allows only this text/ : /İki yanıt da yalnızca bu metne izin verir/);
      const typeAny = deviceAskText(ask({ action: "type", target: "hello", app: "" }), "Fix", tr);
      expect(typeAny.lead).toBe(t(lang, "dev.ask.typeLeadAny", { device: "Pixel 9", session: "Fix" }));
      expect(typeAny.lead).toMatch(lang === "en" ? /can't tell which app is in front/ : /hangi uygulamanın olduğunu anlayamıyor/);
      expect(typeAny.detail).toBe("hello");
      expect(new Set([launch.title, touch.title, type.title, deviceAskText(ask({}), "Fix", tr).title]).size).toBe(4);
    }
    // what devices.rs does, and the site says it in both languages
    expect(rustSrc).toContain("act_in_front(session, &w, &|| front(&d), &|f| type_needs(f, &t),");
    expect(rustSrc).toContain("act_in_front(session, &w, &|| front(&d), &|f| touch_needs(f),");
    expect(rustSrc).toContain("acting_target(session, args, &launch_need(app))");
    expect(rustSrc).toContain("!matches!(self, Need::Touch(_))");
    // taps in a browser cover one turn: the question offers no "This session"
    expect(askSrc).toContain("{shown?.whole_session !== false && (");
  });

  // devices.rs grants "This turn" for that exact link (open-url)
  // and "This session" for its site; an install answer covers the path, not
  // one build. The question and the site say what the code does.
  it("says what each answer covers, as devices.rs grants it", () => {
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    const open = ask({ action: "open", target: "https://site.example/?d=a", site: "https://site.example" });
    const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
    const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("tr", k, v);
    expect(deviceAskText(open, "Fix", en).lead).toMatch(/“This turn” allows only this link; “This session” also allows other links to https:\/\/site\.example/);
    expect(deviceAskText(open, "Fix", tr).lead).toMatch(/“Bu tur” yalnızca bu bağlantıya izin verir; “Bu oturum” https:\/\/site\.example adresine/);
    expect(deviceAskText(ask({ action: "install", target: "/build/app.apk" }), "Fix", en).lead).toMatch(/covers the path.*later installs without asking again/);
    expect(deviceAskText(ask({ action: "install", target: "/build/app.apk" }), "Fix", tr).lead).toMatch(/yolu kapsar.*yeniden sorulmadan kurulur/);
    expect(rustSrc).toContain('Need::Open { url, .. } => format!("open-url {url}")');
    expect(rustSrc).toContain('("once" | "session", _) => (&TURN_OK, keys.turn)');
  });

  // the site, Settings and the
  // questions said more than the code did. Taps allowed in a browser for a
  // turn can type with the keyboard or paste unseen; an app the agent builds
  // can send anything it was built with; the home screen counts like a
  // browser (taps each turn, typing each time, as devices.rs asks: the
  // copy once said only typing was asked there while taps allowed for
  // the session could type on the keyboard unseen); a menu or dialog counts as
  // the app that opened it.
  it("says what an allowed app and allowed taps can still send", () => {
    const ask = (over: Partial<DeviceAgentRequest>): DeviceAgentRequest => ({ req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "com.example.myapp", whole_session: true, ...over });
    const en = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("en", k, v);
    const tr = (k: Parameters<typeof t>[1], v?: Record<string, string | number>) => t("tr", k, v);
    // the setting is one line with "Details" to the docs page (owner, 2026-12-07)
    expect(settingsSrc).toMatch(/settings\.advanced\.agentDevicesDesc"\)\} <FaqLink page="agent-tools"/);
    for (const s of [en("settings.advanced.agentDevicesDesc"), tr("settings.advanced.agentDevicesDesc")]) {
      expect(s).not.toMatch(/Typing on the home screen is asked each time too|orada yazmak da her seferinde sorulur/);
    }
    const homeTap = ask({ action: "touch", app: "com.google.android.apps.nexuslauncher", whole_session: false });
    expect(deviceAskText(homeTap, "Fix", en).lead).toContain("a browser, a home screen whose search reaches the web, or an app that sends what is typed");
    expect(deviceAskText(homeTap, "Fix", tr).lead).toContain("bu bir tarayıcı, araması web'e ulaşan bir ana ekran ya da yazılanı gönderen bir uygulama");
    // a pop-up the app draws is the app; a system screen it opens is not
    // (Android's permission request, share sheet
    // and file picker are other packages, asked about on their own)
    for (const s of [en("settings.advanced.agentDevicesDesc"), tr("settings.advanced.agentDevicesDesc")]) {
      expect(s).not.toMatch(/dialog that an app opens counts|dialog an app opens counts|iletişim kutusu o uygulamadan sayılır/);
    }
    expect(deviceAskText(ask({ action: "install", target: "/build/app.apk" }), "Fix", en).lead).toContain("An app the agent builds can send anything it was built with.");
    expect(deviceAskText(ask({ action: "install", target: "/build/app.apk" }), "Fix", tr).lead).toContain("Ajanın derlediği bir uygulama içine konan her şeyi gönderebilir.");
    expect(deviceAskText(ask({ action: "type", app: "com.google.android.apps.nexuslauncher", target: "x" }), "Fix", en).lead).toContain("a home screen whose search reaches the web");
    expect(deviceAskText(ask({ action: "type", app: "com.google.android.apps.nexuslauncher", target: "x" }), "Fix", tr).lead).toContain("araması web'e ulaşan bir ana ekran");
    // what devices.rs does: launchers ask like a browser (the one the device
    // runs as home too, not only listed ones), each app in front is asked
    // about, the app is read again after a question, a pop-up is credited
    // to its owner
    expect(rustSrc).toContain('"com.google.android.apps.nexuslauncher",');
    expect(rustSrc).toContain("homes: android_homes(&out)");
    expect(rustSrc).toContain("apps.into_iter().map(|a| if sends_out(&a) || seen.home(&a) { Need::Touch(a) } else { Need::App(a) }).collect()");
    expect(rustSrc).toContain("fn act_in_front(");
    expect(rustSrc).toContain("window_owner(out, token)");
  });
});

// the agent cursor
// and badge over the Device panel, keys and a long press, the agent's default
// device, Android's ASCII-only typing
describe("the agent on a device, seen in the panel", () => {
  const img = { clientWidth: 400, clientHeight: 652, naturalWidth: 1206, naturalHeight: 2622 };

  it("draws the agent's input where devicePixel would read it, and a drag past the screen still swipes", () => {
    for (const [x, y] of [[0, 0], [150, 300], [603, 1311], [1206, 2622]]) {
      const p = deviceToElement(x, y, img)!;
      expect(devicePixel(p.x, p.y, img)).toEqual({ x, y });
    }
    expect(deviceToElement(10, 10, null)).toBeNull();
    expect(deviceToElement(Number.NaN, 10, img)).toBeNull();
    // off the picture: no tap, but a swipe's end goes to the edge
    expect(devicePixel(399, 700, img)).toBeNull();
    expect(devicePixel(399, 700, img, true)).toEqual({ x: 1206, y: 2622 });
    expect(devicePixel(-30, -30, img, true)).toEqual({ x: 0, y: 0 });
  });

  it("never takes an agent's input or a turn's end for a question", () => {
    const ask = { req: 1, kind: "ask", session_id: "s", platform: "android", device: "Pixel 9", via: "emulator", serial: "emulator-5554", action: "app", target: "", site: "", app: "a.b", whole_session: true } as DeviceAgentRequest;
    let q = queueDeviceAsk([], ask);
    const act: DeviceAgentAct = { kind: "act", session_id: "s", platform: "android", id: "emulator-5554", device: "Pixel 9", action: "tap", x: 1, y: 2, to: null, detail: "" };
    q = queueDeviceAsk(q, act);
    q = queueDeviceAsk(q, { kind: "done", session_id: "s" });
    expect(q).toEqual([ask]);
  });

  // the badge and its Stop once followed whichever session acted last
  it("keeps whose agent acts on which device", () => {
    const act = (session: string, id: string, device: string): DeviceAgentAct => ({ kind: "act", session_id: session, platform: "android", id, device, action: "tap", x: 1, y: 2, to: null, detail: "" });
    let m: DeviceActingMap = {};
    m = actingAdd(m, act("A", "emulator-5554", "Pixel 9"), 100);
    m = actingAdd(m, act("B", "emulator-5556", "Pixel 8"), 200);
    const one = { platform: "android", id: "emulator-5554" };
    // the shown device's agent, though B acted later
    expect(actingShown(m, one)).toMatchObject({ here: true, acting: { session: "A" } });
    // a device nobody acts on: the latest other
    expect(actingShown(m, { platform: "android", id: "x" })).toMatchObject({ here: false, acting: { session: "B", device: "Pixel 8" } });
    // B's turn ends: A's badge stays
    m = actingDone(m, "B");
    expect(actingShown(m, one)).toMatchObject({ here: true, acting: { session: "A" } });
    expect(actingShown(actingDone(m, "A"), one)).toBeNull();
    // idle inputs go
    expect(actingPrune(m, 100 + 60_000, 60_000)).toEqual({});
    expect(Object.keys(actingPrune(m, 100 + 59_999, 60_000))).toHaveLength(1);
  });

  it("captions the cursor in both languages, the agent's text made visible", () => {
    setCurrentLanguage("en");
    const a = (action: DeviceAgentAct["action"], detail = "") => ({ action, detail });
    expect(deviceActLabel(a("tap"), tt)).toBe("Tapping");
    expect(deviceActLabel(a("long_press"), tt)).toBe("Long-pressing");
    expect(deviceActLabel(a("swipe"), tt)).toBe("Swiping");
    expect(deviceActLabel(a("type", "hello"), tt)).toBe("Typing · hello");
    expect(deviceActLabel(a("type", "a​b"), tt)).toContain("<U+200B>");
    expect(deviceActLabel(a("key", "back"), tt)).toBe("Pressing · Back");
    expect(deviceActLabel(a("launch", "com.example.app"), tt)).toBe("Starting · com.example.app");
    expect(deviceActLabel(a("open", "https://example.com"), tt)).toBe("Opening · example.com");
    // devices.rs link_site of a deep link: no "host" to show alone
    expect(deviceActLabel(a("open", "market://details"), tt)).toBe("Opening · market://details");
    setCurrentLanguage("tr");
    expect(deviceActLabel(a("key", "home"), tt)).toBe("Basıyor · Ana ekran");
    expect(deviceActLabel(a("tap"), tt)).toBe("Dokunuyor");
    setCurrentLanguage("en");
  });

  it("says why Android typed nothing, and that iOS has no such key", () => {
    setCurrentLanguage("en");
    expect(deviceErrorText("device:ascii")).toContain("ASCII");
    expect(deviceErrorText("device:no-key")).toContain("no such key");
    expect(deviceErrorText("device:percent")).toContain("%s as a space");
    expect(deviceErrorText("device:long")).toContain("longer than 500");
    setCurrentLanguage("tr");
    expect(deviceErrorText("device:ascii")).toContain("hiçbir şey yazılmadı");
    expect(deviceErrorText("device:percent")).toContain("Hiçbir şey yazılmadı");
    expect(deviceErrorText("device:long")).toContain("500 karakterden uzun");
    setCurrentLanguage("en");
    expect(rustSrc).toContain('return Err("device:ascii".into());');
    expect(rustSrc).toContain('return Err("device:percent".into());');
    expect(rustSrc).toContain('return Err("device:long".into());');
  });

  it("shows a badge with Stop and the cursor over the screen, and refreshes at once", () => {
    expect(panelSrc).toContain('data-testid="device-agent-badge"');
    expect(panelSrc).toContain("onStopTurn(sid)");
    expect(panelSrc).toContain("<AgentCursor event={cursor} />");
    // a turn's end fades only its own session's cursor and badge
    expect(panelSrc).toContain("actingDone(m, r.session_id)");
    expect(panelSrc).toContain("spot.current?.session === r.session_id");
    // a failed stop can be pressed again
    expect(panelSrc).toMatch(/onStopTurn\(sid\)\)\.catch\(\(\) => setStopping/);
    // the cursor is placed after the layout that shows the badge, and again on a resize
    expect(panelSrc).toContain("useLayoutEffect(() => {");
    expect(panelSrc).toContain("new ResizeObserver(");
    // the person's own input and the agent's both take a new frame at once
    expect(panelSrc.match(/kick\.current\(\);/g)?.length).toBeGreaterThanOrEqual(2);
    // a drag that leaves the picture still ends on it
    expect(panelSrc).toContain("setPointerCapture");
    expect(panelSrc).toContain("pointer(e, true)");
    // the pick is the agent's default; a Stop is the turn's own
    expect(panelSrc).toContain("api.devicePick(dev.platform, dev.id)");
    expect(appSrc).toMatch(/<DevicePanel\s+visible=\{visible\}\s+onStopTurn=\{\(sid\) =>\s+api\.stopTurn\(sid\)\.catch\(\(e\) => \{\s+toastError\(e\);\s+throw e;/);
    // no iOS on Windows: its empty state says Android only
    expect(panelSrc).toContain('IS_MAC ? "dev.noneHint" : "dev.noneHintWin"');
    setCurrentLanguage("en");
    expect(tt("dev.noneHintWin")).not.toMatch(/iOS|simulator/i);
    expect(tt("dev.noneHint")).toContain("only simulators");
    setCurrentLanguage("tr");
    expect(tt("dev.noneHintWin")).not.toMatch(/iOS|simülatör/i);
    expect(tt("dev.agent.using")).toBe("Ajan bu cihazı kullanıyor");
    setCurrentLanguage("en");
    expect(tt("dev.agent.using")).toBe("Agent is using this device");
  });

  it("is told by devices.rs after each input, and when the turn ends", () => {
    expect(rustSrc).toContain('app.emit_to("main", "agent-device", act_event(session, w, action, at, to, detail))');
    expect(rustSrc).toContain('Done { kind: "done", session_id: session.to_string() }');
    expect(rustSrc).toContain('"name": "device_key"');
    expect(rustSrc).toContain('"name": "device_long_press"');
    expect(toolsRs).toContain('"device_key",');
  });
});
