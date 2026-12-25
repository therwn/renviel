// The element picker the in-app browser pane runs while its toolbar's Pick
// button is on (browser.rs `browser_pick` evaluates it in the page).
//
// One source for two readers: browser.rs `include_str!`s this file and
// injects each script (this one and the unload guard below) from between its
// two markers, and a probe can load the very same text into a real browser.
// So both are String.raw templates: no backtick and no dollar-brace inside.
//
// While it runs, an outline follows the pointer (a fixed box in a closed
// shadow root with pointer-events none: nothing in the page moves), a click
// picks the element under it and Esc cancels. Presses are swallowed in the
// capture phase so the page doesn't react to them; hover still reaches it,
// so a menu that opens on hover can be picked from. Only trusted events
// count: a page's own `el.click()` never picks anything.
//
// The answer goes back as a navigation to https://pick.renviel.invalid/#<json>,
// which browser.rs cancels and reads: a pane can't call app commands
// (`deny_panes`). The script runs in the PAGE's world, so the page can read
// the token and send whatever it likes; browser.rs and lib/pick.ts treat the
// payload as the page's text, and it only ever fills the composer.
//
// `token` = this arming's token; null = only stop a picker that is running.
// Returns "armed", "stopped" or "failed" (browser.rs waits for "armed"; it
// must stay a plain string, WKWebView serialises the result as JSON).
export const PICK_SCRIPT = String.raw`/*<renviel-pick>*/function (token) {
  "use strict";
  var KEY = "__renvielPick";
  try {
    var prev = window[KEY];
    if (typeof prev === "function") prev();
  } catch (e) {}
  if (!token) return "stopped";
  try {
    var doc = document;
    var MAX_TEXT = 300, MAX_HTML = 3000, MAX_ATTR = 200, MAX_STYLE = 120;
    var MAX_LEVELS = 5, MAX_DEPTH = 4, MAX_KIDS = 30, MAX_ATTRS = 24;
    var VOID = { area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, param: 1, source: 1, track: 1, wbr: 1 };
    // their content is code or inert markup, not what the person sees
    var OPAQUE = { script: 1, style: 1, noscript: 1, template: 1 };
    var STYLES = ["display", "position", "width", "height", "color", "background-color", "font-size", "font-weight"];
    var MORE = "…";

    var oneLine = function (s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); };
    // at most n characters, never half a surrogate pair
    var cut = function (s, n) {
      if (s.length <= n) return s;
      var c = s.slice(0, n - 1);
      if (/[\ud800-\udbff]$/.test(c)) c = c.slice(0, -1);
      return c + MORE;
    };
    // CSSOM, not a style attribute or a style element: a page's CSP allows it
    var css = function (el, props) {
      for (var k in props) {
        if (Object.prototype.hasOwnProperty.call(props, k)) el.style.setProperty(k, props[k], "important");
      }
    };

    // ---- the outline: a closed shadow root, so the page's CSS can't reach it
    var host = doc.createElement("renviel-pick");
    css(host, { all: "initial", position: "fixed", left: "0", top: "0", width: "0", height: "0", "pointer-events": "none", "z-index": "2147483647" });
    var root = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    var box = doc.createElement("div");
    css(box, { position: "fixed", display: "none", "box-sizing": "border-box", margin: "0", padding: "0", border: "2px solid #2f80ed", "border-radius": "3px", background: "rgba(47, 128, 237, 0.14)", "pointer-events": "none" });
    var label = doc.createElement("div");
    css(label, { position: "fixed", display: "none", margin: "0", padding: "2px 6px", "border-radius": "4px", background: "#1b4f9c", color: "#ffffff", font: "500 11px/15px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", "white-space": "nowrap", "max-width": "70vw", overflow: "hidden", "text-overflow": "ellipsis", "pointer-events": "none", "box-shadow": "0 1px 3px rgba(0, 0, 0, 0.3)" });
    root.appendChild(box);
    root.appendChild(label);
    (doc.documentElement || doc.body).appendChild(host);

    // a crosshair says the page is being picked from (a constructed sheet:
    // no style element for a CSP to refuse; an engine without them goes without)
    var sheet = null;
    try {
      if (typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in doc) {
        sheet = new CSSStyleSheet();
        sheet.replaceSync("* { cursor: crosshair !important; }");
        doc.adoptedStyleSheets = Array.prototype.slice.call(doc.adoptedStyleSheets).concat([sheet]);
      }
    } catch (e) {
      sheet = null;
    }

    var current = null, frame = 0;
    var hide = function () {
      css(box, { display: "none" });
      css(label, { display: "none" });
    };
    var short = function (el) {
      var s = el.localName;
      var id = el.getAttribute("id");
      if (id) s += "#" + id;
      else if (typeof el.className === "string" && el.className.trim()) s += "." + el.className.trim().split(/\s+/).slice(0, 2).join(".");
      return cut(s, 60);
    };
    var place = function () {
      frame = 0;
      if (!current || !current.isConnected) {
        hide();
        return;
      }
      var r = current.getBoundingClientRect();
      css(box, { display: "block", left: r.left + "px", top: r.top + "px", width: Math.max(r.width, 1) + "px", height: Math.max(r.height, 1) + "px" });
      label.textContent = short(current) + "  " + Math.round(r.width) + " × " + Math.round(r.height);
      var vw = doc.documentElement.clientWidth || window.innerWidth;
      var top = r.top >= 22 ? r.top - 21 : Math.min(r.bottom + 3, window.innerHeight - 20);
      css(label, { display: "block", left: Math.max(0, Math.min(r.left, vw - 140)) + "px", top: Math.max(0, top) + "px" });
    };
    var schedule = function () {
      if (!frame) frame = requestAnimationFrame(place);
    };

    // ---- what is picked
    var elementOf = function (e) {
      var path = typeof e.composedPath === "function" ? e.composedPath() : null;
      var t = path && path.length ? path[0] : e.target;
      while (t && t.nodeType !== 1) t = t.parentNode;
      return t && t !== host ? t : null;
    };
    var esc = function (s) {
      if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(s);
      return s.replace(/[^a-zA-Z0-9_-]/g, function (c) { return "\\" + c; });
    };
    var uniqueId = function (el) {
      var id = el.getAttribute("id");
      if (!id) return null;
      var sel = "#" + esc(id);
      try {
        var scope = el.getRootNode ? el.getRootNode() : doc;
        if (!scope.querySelectorAll) scope = doc;
        if (scope.querySelectorAll(sel).length === 1) return sel;
      } catch (e) {}
      return null;
    };
    // a unique id, else tag:nth-of-type steps up to MAX_LEVELS, body or html
    var selectorOf = function (el) {
      var parts = [];
      for (var cur = el; cur && cur.nodeType === 1 && parts.length < MAX_LEVELS; cur = cur.parentElement) {
        var id = uniqueId(cur);
        if (id) {
          parts.unshift(id);
          break;
        }
        var name = cur.localName;
        if (name === "html" || name === "body") {
          parts.unshift(name);
          break;
        }
        var parent = cur.parentNode;
        if (parent && "firstElementChild" in parent) {
          var same = 0, at = 0;
          for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
            if (c.localName === name) {
              same++;
              if (c === cur) at = same;
            }
          }
          if (same > 1) name += ":nth-of-type(" + at + ")";
        }
        parts.unshift(name);
      }
      return parts.join(" > ");
    };
    var textOf = function (el) {
      var t = typeof el.innerText === "string" ? el.innerText : el.textContent;
      return cut(oneLine(String(t || "").slice(0, MAX_TEXT * 20)), MAX_TEXT);
    };
    // a password or hidden field's value is never copied
    var secret = function (el, name) {
      if (el.localName !== "input" || name.toLowerCase() !== "value") return false;
      var type = String(el.getAttribute("type") || "").toLowerCase();
      return type === "password" || type === "hidden";
    };
    var escText = function (s) {
      return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
    };
    var escAttr = function (s) {
      return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
    };
    var openTag = function (el) {
      var s = "<" + el.localName;
      var attrs = el.attributes || [];
      for (var i = 0; i < attrs.length && i < MAX_ATTRS; i++) {
        var a = attrs[i];
        // an empty style or class says nothing (engines leave style="" behind)
        if (!a.value && (a.name === "style" || a.name === "class")) continue;
        var v = secret(el, a.name) ? MORE : cut(oneLine(a.value), MAX_ATTR);
        s += " " + a.name + (v ? '="' + escAttr(v) + '"' : "");
      }
      if (attrs.length > MAX_ATTRS) s += " " + MORE;
      return s + ">";
    };
    // outerHTML-like, built by hand within MAX_HTML (no clone: a cloned img
    // would load): whitespace collapsed, at most MAX_DEPTH levels and
    // MAX_KIDS children each, a cut marked with an ellipsis
    var htmlOf = function (top) {
      var left = MAX_HTML;
      var mark = function () {
        if (left <= 0) return "";
        left -= 1;
        return MORE;
      };
      var node = function (el, depth) {
        var name = el.localName;
        var open = openTag(el);
        var close = VOID[name] ? "" : "</" + name + ">";
        if (open.length + close.length > left) return null;
        left -= open.length + close.length;
        if (VOID[name]) return open;
        var kids = el.childNodes, inner = "", shown = 0;
        if (OPAQUE[name] || depth >= MAX_DEPTH) return open + (kids.length ? mark() : "") + close;
        for (var i = 0; i < kids.length; i++) {
          var k = kids[i];
          if (k.nodeType === 3) {
            var t = k.data.replace(/\s+/g, " ");
            if (!t.trim()) continue;
            t = escText(cut(t, MAX_ATTR));
            if (t.length > left) {
              inner += mark();
              break;
            }
            inner += t;
            left -= t.length;
          } else if (k.nodeType === 1) {
            shown++;
            var s = shown > MAX_KIDS ? null : node(k, depth + 1);
            if (s === null) {
              inner += mark();
              break;
            }
            inner += s;
          }
        }
        return open + inner + close;
      };
      var out = node(top, 0);
      return out === null ? cut(openTag(top), MAX_HTML) : out;
    };
    var sides = function (cs, p) {
      var t = cs.getPropertyValue(p + "-top"), r = cs.getPropertyValue(p + "-right");
      var b = cs.getPropertyValue(p + "-bottom"), l = cs.getPropertyValue(p + "-left");
      if (t === r && r === b && b === l) return t;
      if (t === b && r === l) return t + " " + r;
      if (r === l) return t + " " + r + " " + b;
      return t + " " + r + " " + b + " " + l;
    };
    var stylesOf = function (el) {
      var cs = window.getComputedStyle(el), out = {};
      for (var i = 0; i < STYLES.length; i++) out[STYLES[i]] = cut(oneLine(cs.getPropertyValue(STYLES[i])), MAX_STYLE);
      out.margin = cut(sides(cs, "margin"), MAX_STYLE);
      out.padding = cut(sides(cs, "padding"), MAX_STYLE);
      return out;
    };
    var describe = function (el) {
      var r = el.getBoundingClientRect();
      return { selector: selectorOf(el), tag: el.localName, text: textOf(el), html: htmlOf(el), styles: stylesOf(el), width: Math.round(r.width), height: Math.round(r.height) };
    };

    // ---- the way back: a navigation the app cancels and reads (through the
    // pane's unload guard below when it is there, so no "Leave site?" asks)
    var send = function (msg) {
      var url = "https://pick.renviel.invalid/#" + encodeURIComponent(JSON.stringify(msg));
      try {
        var go = window.__renvielPickGo;
        if (typeof go === "function") go(url);
        else window.location.href = url;
      } catch (e) {}
    };

    // ---- events (capture, on window: before the page's own listeners)
    var swallow = function (e) {
      if (!e.isTrusted) return false;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return true;
    };
    var onMove = function (e) {
      if (!e.isTrusted) return;
      var el = elementOf(e);
      if (el && el !== current) {
        current = el;
        schedule();
      }
    };
    var onOut = function (e) {
      if (e.isTrusted && !e.relatedTarget) {
        current = null;
        hide();
      }
    };
    var onPress = function (e) { swallow(e); };
    var onClick = function (e) {
      if (!swallow(e)) return;
      var el = elementOf(e) || current;
      if (!el) return;
      var picked = null;
      try {
        picked = describe(el);
      } catch (err) {
        picked = null;
      }
      stop();
      send(picked ? { t: token, el: picked } : { t: token, cancel: true });
    };
    var onKey = function (e) {
      if (!e.isTrusted || (e.key !== "Escape" && e.key !== "Esc")) return;
      swallow(e);
      stop();
      send({ t: token, cancel: true });
    };
    var press = { capture: true, passive: false };
    var calm = { capture: true, passive: true };
    var on = [
      ["mousemove", onMove, calm],
      ["mouseout", onOut, calm],
      ["pointerdown", onPress, press],
      ["mousedown", onPress, press],
      ["pointerup", onPress, press],
      ["mouseup", onPress, press],
      ["dblclick", onPress, press],
      ["auxclick", onPress, press],
      ["contextmenu", onPress, press],
      ["click", onClick, press],
      ["keydown", onKey, press],
      ["scroll", schedule, calm],
      ["resize", schedule, calm]
    ];
    var stop = function () {
      for (var i = 0; i < on.length; i++) window.removeEventListener(on[i][0], on[i][1], on[i][2]);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      current = null;
      if (host.parentNode) host.parentNode.removeChild(host);
      if (sheet) {
        try {
          var mine = sheet;
          doc.adoptedStyleSheets = Array.prototype.filter.call(doc.adoptedStyleSheets, function (s) { return s !== mine; });
        } catch (e) {}
        sheet = null;
      }
      try {
        if (window[KEY] === stop) delete window[KEY];
      } catch (e) {}
    };
    for (var i = 0; i < on.length; i++) window.addEventListener(on[i][0], on[i][1], on[i][2]);
    try {
      Object.defineProperty(window, KEY, { value: stop, configurable: true, writable: true });
    } catch (e) {}
    return "armed";
  } catch (e) {
    return "failed";
  }
}/*</renviel-pick>*/`;

// The pane's unload guard: a document-start script of every page in the pane
// (browser.rs adds it beside the capture deny). WebView2 runs a page's
// beforeunload BEFORE it asks the app about a navigation, so a page with
// unsaved changes would ask "Leave site?" about the pick's own navigation,
// which the app is about to cancel anyway (WebKit asks the app first and never
// runs it then). A page's beforeunload listeners run in the order they were
// added, so only a script at document start comes before them: for the one
// navigation it makes to the pick host, this one stops them. Chromium runs
// beforeunload inside the `location.href` assignment, so the quiet spell is
// exactly that assignment. A page can call it too, which only quiets its own
// prompt for a URL that never loads.
export const PICK_GUARD_SCRIPT = String.raw`/*<renviel-pick-guard>*/(function () {
  "use strict";
  var HOST = "https://pick.renviel.invalid/";
  var quiet = false;
  try {
    window.addEventListener("beforeunload", function (e) {
      if (quiet) e.stopImmediatePropagation();
    }, true);
    Object.defineProperty(window, "__renvielPickGo", {
      value: function (url) {
        url = String(url);
        if (url.indexOf(HOST) !== 0) return;
        quiet = true;
        try {
          window.location.href = url;
        } finally {
          quiet = false;
        }
      },
      configurable: false,
      writable: false,
      enumerable: false
    });
  } catch (e) {}
})();/*</renviel-pick-guard>*/`;
