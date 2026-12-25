// @ts-nocheck: the installer below must stay plain JavaScript (see why).
//
// The agent cursor's drawing (AGENTS.md → "Agent cursor", docs/agents/agent-tools.md):
// one function, three surfaces. The in-app browser injects it into the page
// (`String(fn)`, or the Rust side takes the text between the two markers with
// `include_str!`, like console-script.ts), the Device panel and the desktop
// overlay window call it in Renviel's own DOM through components/AgentCursor.tsx.
//
// So the function between the markers:
//   - imports nothing and names nothing outside its own body but the browser's
//     standard globals (agent-cursor.test.ts runs it behind a scope that records
//     every free name it reads);
//   - is plain JavaScript, no TypeScript syntax (the test parses the marked text
//     as JS), which is why this file is not type-checked: agent-cursor.ts gives
//     it its type and the tests check what it does;
//   - sets every style through a constructable stylesheet and the CSSOM (a page's
//     CSP `style-src` blocks inline style attributes and <style> elements, not
//     these), inside a closed shadow root, and never takes a pointer event.
//
// installer(mount?):
//   - no mount: a fixed layer over the whole page (top layer when the engine has
//     popovers), its API on `window[Symbol.for("renviel.agentCursor")]`;
//   - mount (a positioned element): an absolute layer filling it, coordinates
//     relative to it, its API on the element under the same key.
// Both are idempotent: a second call returns the API already there.
//
// The page can see and call the page-mode API (it is the page's own world). It
// carries nothing but what is sent: send only what the page shows already.
export const installAgentCursor = /*<renviel-agent-cursor>*/ function (mount) {
  "use strict";
  var KEY = Symbol.for("renviel.agentCursor");
  var owner = mount || window;
  var have = Reflect.get(owner, KEY);
  if (have && typeof have.send === "function") return have;

  var NS = "http://www.w3.org/2000/svg";
  // the arrow: rows of dots, the tip at the top left (a solid pointer is the
  // person's, dots are the agent's)
  var ROWS = ["X", "XX", "XXX", "XXXX", "XXXXX", "XX.X", "...XX"];
  var PITCH = 3.25, R = 1.25, PAD = 2.5;
  var IDLE_MS = 10000;
  var COLORS = {
    // opaque on purpose (ui-chrome: icons need opaque colours); the edge is the
    // opposite tone so the dots read over any page or desktop
    dark: { dot: "rgb(226 228 236)", edge: "rgb(16 16 17)", surface: "rgb(22 22 23)", text: "rgb(226 228 236)", line: "rgb(58 58 62)" },
    light: { dot: "rgb(17 17 18)", edge: "rgb(255 255 255)", surface: "rgb(255 255 255)", text: "rgb(17 17 18)", line: "rgb(222 222 225)" },
  };

  // the maths (agent-cursor.ts keeps typed copies; the test checks they agree)
  var glideMs = function (dist) {
    return Math.min(450, Math.max(160, 120 + dist * 0.5));
  };
  var easeOut = function (t) {
    var u = 1 - Math.min(1, Math.max(0, t));
    return 1 - u * u * u;
  };
  var control = function (a, b, bend) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var k = bend === undefined ? 0.12 : bend;
    // perpendicular, bowed upwards (or to the left on a straight vertical move)
    var px = -dy * k, py = dx * k;
    if (py > 0 || (py === 0 && px > 0)) { px = -px; py = -py; }
    return { x: (a.x + b.x) / 2 + px, y: (a.y + b.y) / 2 + py };
  };
  var curve = function (a, c, b, t) {
    var u = 1 - t;
    return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
  };
  var num = function (v) {
    return typeof v === "number" && isFinite(v) ? Math.max(-1e5, Math.min(1e5, v)) : null;
  };
  var now = function () {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  };
  var frame = typeof requestAnimationFrame === "function"
    ? function (f) { return requestAnimationFrame(f); }
    : function (f) { return setTimeout(function () { f(now()); }, 16); };

  var CSS =
    ":host{all:initial!important;display:block!important;position:" + (mount ? "absolute" : "fixed") + "!important;inset:0!important;" +
    "width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;" +
    "overflow:" + (mount ? "hidden" : "visible") + "!important;pointer-events:none!important;z-index:2147483647!important;" +
    "contain:layout style!important;user-select:none!important}" +
    "*{pointer-events:none!important;box-sizing:border-box}" +
    ".layer{position:absolute;inset:0;font:500 11.5px/16px -apple-system,BlinkMacSystemFont,\"SF Pro Text\",\"Segoe UI Variable\",\"Segoe UI\",system-ui,sans-serif;" +
    "letter-spacing:0;text-transform:none;-webkit-font-smoothing:antialiased;" +
    "--dot:" + COLORS.dark.dot + ";--edge:" + COLORS.dark.edge + ";--surface:" + COLORS.dark.surface + ";--text:" + COLORS.dark.text + ";--line:" + COLORS.dark.line + "}" +
    ".layer.light{--dot:" + COLORS.light.dot + ";--edge:" + COLORS.light.edge + ";--surface:" + COLORS.light.surface + ";--text:" + COLORS.light.text + ";--line:" + COLORS.light.line + "}" +
    ".fx{position:absolute;inset:0;width:100%;height:100%;overflow:visible}" +
    ".d{fill:var(--dot);stroke:var(--edge);stroke-width:2;paint-order:stroke fill}" +
    ".box{fill:none;stroke-linecap:round;stroke-linejoin:round}" +
    ".box.halo{stroke:var(--edge);stroke-width:4.5;stroke-dasharray:0 5.5}" +
    ".box.ink{stroke:var(--dot);stroke-width:2.5;stroke-dasharray:0 5.5}" +
    ".cur{position:absolute;left:0;top:0;opacity:0;transition:opacity .16s ease-out;will-change:transform}" +
    ".arrow{position:absolute;left:" + -PAD + "px;top:" + -PAD + "px;overflow:visible;transition:opacity .16s ease-out}" +
    ".pill{position:absolute;left:14px;top:17px;display:flex;align-items:center;gap:6px;max-width:260px;height:22px;padding:0 9px 0 8px;" +
    "border-radius:11px;background:var(--surface);color:var(--text);border:1px solid var(--line);white-space:nowrap;" +
    "box-shadow:0 1px 2px rgb(0 0 0 / .14)}" +
    ".pill.flipy{top:auto;bottom:10px}" +
    ".pill.off{display:none}" +
    ".pd{display:flex;gap:2px;flex:none}.pd i{display:block;width:3px;height:3px;border-radius:50%;background:var(--text)}" +
    ".lbl{overflow:hidden;text-overflow:ellipsis}.lbl:empty{display:none}" +
    "@keyframes rvpulse{0%,100%{opacity:.25}50%{opacity:1}}" +
    ".rest .pd i{animation:rvpulse 1.2s ease-in-out infinite}.rest .pd i:nth-child(2){animation-delay:.2s}.rest .pd i:nth-child(3){animation-delay:.4s}" +
    ".still .pd i{animation:none!important}" +
    "@media (prefers-reduced-motion:reduce){.pd i{animation:none!important}.cur{transition-duration:.12s}}";

  var el = function (tag, cls) {
    var n = document.createElement(tag);
    if (cls) n.setAttribute("class", cls);
    return n;
  };
  var svg = function (tag, attrs) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) n.setAttribute(k, String(attrs[k]));
    return n;
  };

  var host = document.createElement("renviel-agent-cursor");
  host.setAttribute("aria-hidden", "true");
  // inline !important beats a page's rules for the element (the :host rule loses to them)
  var hs = host.style;
  hs.setProperty("all", "initial", "important");
  hs.setProperty("position", mount ? "absolute" : "fixed", "important");
  hs.setProperty("inset", "0", "important");
  hs.setProperty("display", "block", "important");
  hs.setProperty("pointer-events", "none", "important");
  hs.setProperty("z-index", "2147483647", "important");
  hs.setProperty("overflow", mount ? "hidden" : "visible", "important");
  hs.setProperty("background", "transparent", "important");
  hs.setProperty("border", "0", "important");
  hs.setProperty("margin", "0", "important");
  hs.setProperty("padding", "0", "important");
  var top = !mount && typeof host.showPopover === "function";
  if (top) {
    host.setAttribute("popover", "manual");
    hs.setProperty("width", "100%", "important");
    hs.setProperty("height", "100%", "important");
    hs.setProperty("max-width", "none", "important");
    hs.setProperty("max-height", "none", "important");
  }
  var root = host.attachShadow({ mode: "closed" });
  try {
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
  } catch (e) {
    // an engine without constructable sheets: a <style> (a strict CSP may block it)
    var st = document.createElement("style");
    st.textContent = CSS;
    root.appendChild(st);
  }

  var layer = el("div", "layer");
  var fx = svg("svg", { class: "fx" });
  var cur = el("div", "cur");
  var cols = 0;
  for (var r = 0; r < ROWS.length; r++) cols = Math.max(cols, ROWS[r].length);
  var aw = PAD * 2 + (cols - 1) * PITCH, ah = PAD * 2 + (ROWS.length - 1) * PITCH;
  var arrow = svg("svg", { class: "arrow", width: aw, height: ah, viewBox: "0 0 " + aw + " " + ah });
  var dots = svg("g", {});
  for (var y = 0; y < ROWS.length; y++)
    for (var x = 0; x < ROWS[y].length; x++)
      if (ROWS[y][x] === "X") dots.appendChild(svg("circle", { class: "d", cx: PAD + x * PITCH, cy: PAD + y * PITCH, r: R }));
  arrow.appendChild(dots);
  var pill = el("div", "pill off");
  var pd = el("span", "pd");
  pd.appendChild(el("i"));
  pd.appendChild(el("i"));
  pd.appendChild(el("i"));
  var lbl = el("span", "lbl");
  lbl.setAttribute("dir", "auto");
  pill.appendChild(pd);
  pill.appendChild(lbl);
  cur.appendChild(arrow);
  cur.appendChild(pill);
  layer.appendChild(fx);
  layer.appendChild(cur);
  root.appendChild(layer);

  var mq = function (q) {
    try {
      return typeof matchMedia === "function" && matchMedia(q).matches;
    } catch (e) {
      return false;
    }
  };
  var S = {
    visible: false,
    x: 0,
    y: 0,
    at: false,
    rest: false,
    gliding: false,
    theme: mq("(prefers-color-scheme: dark)") ? "dark" : "light",
    reduce: mq("(prefers-reduced-motion: reduce)"),
    label: "",
    scale: 1,
  };

  // one loop for every running tween; a tween with a tag replaces the earlier one
  // (a tween started or stopped from inside a step or a `done` is safe)
  var tweens = [];
  var running = [];
  var looping = false;
  var seq = 0;
  var loop = function () {
    var t = now();
    running = tweens;
    tweens = [];
    var done = [];
    for (var i = 0; i < running.length; i++) {
      var w = running[i];
      if (w.dead) continue;
      var p = w.ms <= 0 ? 1 : Math.min(1, Math.max(0, (t - w.start) / w.ms));
      w.step(p);
      if (w.dead) continue;
      if (p >= 1) done.push(w);
      else tweens.push(w);
    }
    running = [];
    for (var j = 0; j < done.length; j++) if (!done[j].dead && done[j].done) done[j].done();
    if (tweens.length) frame(loop);
    else looping = false;
  };
  var stop = function (tag) {
    var all = tweens.concat(running);
    for (var i = 0; i < all.length; i++) if (all[i].tag === tag) all[i].dead = true;
    tweens = tweens.filter(function (w) {
      return !w.dead;
    });
  };
  var stopAll = function () {
    var all = tweens.concat(running);
    for (var i = 0; i < all.length; i++) all[i].dead = true;
    tweens = [];
  };
  var tween = function (tag, ms, step, done) {
    stop(tag);
    tweens.push({ tag: tag, ms: ms, start: now(), step: step, done: done, dead: false });
    if (!looping) {
      looping = true;
      frame(loop);
    }
  };

  var attach = function () {
    var parent = mount || document.documentElement;
    if (!host.isConnected || host.parentNode !== parent) parent.appendChild(host);
    if (top) {
      // the top of the top layer, over a page's own dialogs and popovers
      try {
        if (host.matches(":popover-open")) host.hidePopover();
        host.showPopover();
      } catch (e) {}
    }
  };
  // `forget`: the next event appears at its target (after a turn or an idle
  // pause) instead of gliding from the last spot (after a screenshot's hide)
  var detach = function (forget) {
    stopAll();
    S.visible = false;
    if (forget) S.at = false;
    S.gliding = false;
    if (host.parentNode) host.parentNode.removeChild(host);
    while (fx.firstChild) fx.removeChild(fx.firstChild);
    box = null;
  };

  var size = function () {
    if (mount) return { w: mount.clientWidth || 0, h: mount.clientHeight || 0 };
    return { w: window.innerWidth || 0, h: window.innerHeight || 0 };
  };
  var fit = function () {
    // keep the pill on screen: to the left near the right edge, above near
    // the bottom, and where neither side fits (a narrow Device panel) as far
    // in as it goes, never cut by the edge
    var s = size();
    if (s.w > 0) pill.style.maxWidth = Math.max(60, Math.min(260, s.w - 8)) + "px";
    var pw = pill.offsetWidth || 120;
    var left = 14;
    if (s.w > 0 && S.x + 14 + pw > s.w - 4) {
      left = -10 - pw;
      if (S.x + left < 4) left = Math.min(14, Math.max(4 - S.x, s.w - 4 - pw - S.x));
    }
    pill.style.left = left + "px";
    pill.classList.toggle("flipy", s.h > 0 && S.y + 17 + 24 > s.h - 4);
  };
  var place = function (x, y) {
    S.x = x;
    S.y = y;
    cur.style.transform = "translate(" + x + "px," + y + "px)";
    fit();
  };
  var press = function (s) {
    S.scale = s;
    var o = PAD;
    dots.setAttribute("transform", s === 1 ? "" : "translate(" + o + " " + o + ") scale(" + s + ") translate(" + -o + " " + -o + ")");
  };
  var paint = function () {
    layer.setAttribute("class", "layer " + (S.theme === "light" ? "light" : "dark") + (S.rest ? " rest" : "") + (S.reduce ? " still" : ""));
    // at rest the arrow dims and the pill stays readable
    cur.style.opacity = S.visible ? "1" : "0";
    arrow.style.opacity = S.rest ? "0.5" : "1";
    var showPill = !!S.label || S.rest;
    pill.classList.toggle("off", !showPill);
    if (showPill) fit();
  };

  var idle = null;
  var poke = function () {
    if (idle) clearTimeout(idle);
    idle = setTimeout(function () {
      idle = null;
      hide(true);
    }, IDLE_MS);
  };

  var fade = function (node, ms, after) {
    tween("fade-" + ++seq, ms, function (p) {
      node.setAttribute("opacity", String(1 - p));
    }, function () {
      if (node.parentNode) node.parentNode.removeChild(node);
      if (after) after();
    });
  };

  // a ring of 8 dots: it grows and fades, or (reduced motion) stays and fades
  var ring = function (x, y) {
    var g = svg("g", {});
    var parts = [];
    for (var k = 0; k < 8; k++) {
      var c = svg("circle", { class: "d", cx: x, cy: y, r: 1.5 });
      parts.push(c);
      g.appendChild(c);
    }
    var at = function (rad) {
      for (var k = 0; k < 8; k++) {
        var a = (k * Math.PI) / 4;
        parts[k].setAttribute("cx", String(x + Math.cos(a) * rad));
        parts[k].setAttribute("cy", String(y + Math.sin(a) * rad));
      }
    };
    fx.appendChild(g);
    if (S.reduce) {
      at(13);
      fade(g, 450);
      return;
    }
    at(5);
    tween("ring-" + ++seq, 350, function (p) {
      at(5 + 15 * easeOut(p));
      g.setAttribute("opacity", String(1 - p * p));
    }, function () {
      if (g.parentNode) g.parentNode.removeChild(g);
    });
  };

  var box = null;
  var outline = function (rect) {
    if (box && box.parentNode) box.parentNode.removeChild(box);
    box = null;
    if (!rect) return;
    var rx = num(rect.x), ry = num(rect.y), rw = num(rect.w), rh = num(rect.h);
    if (rx === null || ry === null || rw === null || rh === null || rw <= 0 || rh <= 0) return;
    var g = svg("g", {});
    var a = { x: rx - 3, y: ry - 3, width: rw + 6, height: rh + 6, rx: 5 };
    var halo = svg("rect", a);
    halo.setAttribute("class", "box halo");
    var ink = svg("rect", a);
    ink.setAttribute("class", "box ink");
    g.appendChild(halo);
    g.appendChild(ink);
    fx.appendChild(g);
    box = g;
  };
  var unbox = function () {
    if (box) fade(box, S.reduce ? 120 : 160);
    box = null;
  };

  // the glide from where the cursor is to the target, then `then`
  var go = function (x, y, then) {
    stop("glide");
    S.gliding = false;
    var first = !S.at;
    S.visible = true;
    S.at = true;
    attach();
    var dist = Math.hypot(x - S.x, y - S.y);
    if (first || S.reduce || dist < 1) {
      place(x, y);
      paint();
      if (then) then();
      return;
    }
    var a = { x: S.x, y: S.y }, b = { x: x, y: y };
    var c = control(a, b);
    S.gliding = true;
    paint();
    tween("glide", glideMs(dist), function (p) {
      var q = curve(a, c, b, easeOut(p));
      place(q.x, q.y);
    }, function () {
      S.gliding = false;
      place(x, y);
      if (then) then();
    });
  };

  var click = function () {
    if (S.reduce) {
      ring(S.x, S.y);
      return;
    }
    press(0.85);
    tween("press", 100, function () {}, function () {
      press(1);
      ring(S.x, S.y);
    });
  };

  var swipe = function (a, b) {
    var dist = Math.hypot(b.x - a.x, b.y - a.y);
    var n = Math.max(1, Math.floor(dist / 9));
    var trail = function (x, y, ms) {
      var d = svg("circle", { class: "d", cx: x, cy: y, r: 1.5 });
      fx.appendChild(d);
      fade(d, ms);
    };
    if (S.reduce) {
      for (var i = 0; i <= n; i++) trail(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, 600);
      place(b.x, b.y);
      return;
    }
    var dropped = 0;
    tween("glide", Math.min(600, Math.max(220, dist * 0.9)), function (p) {
      var e = easeOut(p);
      place(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e);
      var want = Math.floor(e * n);
      while (dropped < want) {
        dropped++;
        trail(a.x + ((b.x - a.x) * dropped) / n, a.y + ((b.y - a.y) * dropped) / n, 450);
      }
    }, function () {
      place(b.x, b.y);
    });
  };

  var hide = function (soft) {
    if (idle) {
      clearTimeout(idle);
      idle = null;
    }
    S.rest = false;
    S.label = "";
    if (!soft) {
      detach(false);
      return;
    }
    S.visible = false;
    paint();
    tween("hide", 180, function () {}, function () {
      detach(true);
    });
  };

  var send = function (ev) {
    try {
      if (!ev || typeof ev !== "object") return;
      if (ev.theme === "light" || ev.theme === "dark") S.theme = ev.theme;
      if (typeof ev.reduce === "boolean") S.reduce = ev.reduce;
      var type = ev.type;
      if (type === "hide") {
        hide(!!ev.fade);
        return;
      }
      if (type !== "move" && type !== "click" && type !== "type" && type !== "swipe" && type !== "rest") return;
      stop("hide");
      poke();
      if (typeof ev.label === "string") {
        var t = ev.label.replace(/\s+/g, " ").trim();
        S.label = t.length > 60 ? t.slice(0, 59) + "…" : t;
      } else if (type !== "rest") S.label = "";
      lbl.textContent = S.label;
      S.rest = type === "rest";
      if (type !== "type") unbox();
      var x = num(ev.x), y = num(ev.y);
      if (type === "type" && ev.rect && (x === null || y === null)) {
        var rx = num(ev.rect.x), ry = num(ev.rect.y), rh = num(ev.rect.h);
        if (rx !== null && ry !== null && rh !== null) {
          x = rx + 10;
          y = ry + rh / 2;
        }
      }
      if (type === "rest" || x === null || y === null) {
        if (S.visible) attach();
        paint();
        return;
      }
      if (type === "move") go(x, y);
      else if (type === "click") go(x, y, click);
      else if (type === "type") {
        outline(ev.rect);
        go(x, y);
      } else if (type === "swipe") {
        var to = ev.to && num(ev.to.x) !== null && num(ev.to.y) !== null ? { x: num(ev.to.x), y: num(ev.to.y) } : null;
        go(x, y, to ? function () { swipe({ x: x, y: y }, to); } : null);
      }
      paint();
    } catch (e) {}
  };

  var api = {
    version: 1,
    send: send,
    set: function (o) {
      if (!o) return;
      if (o.theme === "light" || o.theme === "dark") S.theme = o.theme;
      if (typeof o.reduce === "boolean") S.reduce = o.reduce;
      paint();
    },
    state: function () {
      return {
        visible: S.visible && host.isConnected,
        x: S.x,
        y: S.y,
        rest: S.rest,
        gliding: S.gliding,
        theme: S.theme,
        reduce: S.reduce,
        label: S.label,
        scale: S.scale,
        opacity: S.visible ? (S.rest ? 0.5 : 1) : 0,
      };
    },
    remove: function () {
      if (idle) clearTimeout(idle);
      idle = null;
      detach(true);
      try {
        delete owner[KEY];
      } catch (e) {}
    },
    math: { glideMs: glideMs, easeOut: easeOut, control: control, curve: curve },
  };
  paint();
  Object.defineProperty(owner, KEY, { value: api, configurable: true, enumerable: false, writable: false });
  return api;
} /*</renviel-agent-cursor>*/;
