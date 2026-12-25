// What the agent's `browser_console` tool reads (agent_browser.rs): the page's
// console messages, uncaught errors, unhandled promise rejections, resources
// that failed to load and fetch / XHR answers of 400 and up. And what
// `browser_network` reads: the page's requests (method, address, status,
// kind, time), never a body or a header.
//
// One source for two readers, like pick-script.ts: browser.rs `include_str!`s
// this file and takes each script from between its two markers, and a probe
// can load the very same text into a real browser. So both are String.raw
// templates: no backtick and no dollar-brace inside.
//
// CONSOLE_SCRIPT runs at document start in every frame of the pane (every
// page the pane loads, before the page's own scripts) and keeps the newest 200
// entries under a window property whose name is random per app run (`KEY`).
// The tools read the top document's; a frame's keeper only tells the top
// which sites the frame holds (see "the page's frames" below) and leaves the
// frame's console, fetch and XHR alone.
// The script runs in the PAGE's world: the page can read, flood or forge its
// entries. What it holds is the page's own text, and the tool says so.
//
// CONSOLE_READ_SCRIPT returns the entries newer than `since` whose level is at
// least `rank` (0 = everything, 1 = warnings and up, 2 = errors only), as a
// JSON string (WKWebView serialises the result as JSON). The numbers restart
// with every load of the page, so each load has a random id (`page`) and a
// reader's `since` names the load it was counted in (`sincePage`): counted in
// another load, or past this load's newest number, it reads as "the page
// loaded again" and every entry of this load comes back (`reloaded`).
//
// The requests: fetch and XHR through the same wrappers (method and status),
// everything else from the page's resource timing (a script, a style sheet,
// an image: GET, its status where the engine reports one, else 0 = finished,
// status unknown), the page itself from its navigation timing, and a resource
// whose element failed to load (one row with its timing entry).
// The newest 300 are kept; NETWORK_READ_SCRIPT reads them like the console
// (`since`, `sincePage`), `failed` = only failures and statuses of 400 and up.
//
// The keeper also lists the page's frames for `browser_screenshot`
// (`frames()`, read by FRAMES_READ_SCRIPT): every frame's address, or the
// address its element names, the origin of every frame load the page made,
// and the origins its frames told it (each frame's own document, each frame
// load of theirs), each origin once (500 at most, then it says `over`);
// built from what the keeper took before the page's own scripts ran (see there).
export const CONSOLE_SCRIPT = String.raw`/*<renviel-console>*/function (KEY) {
  "use strict";
  try {
    if (Object.prototype.hasOwnProperty.call(window, KEY)) return;
    var MAX = 200, MAX_TEXT = 2000, MAX_JSON = 500;
    var ring = [], seq = 0, dropped = 0, busy = false;
    var NET_MAX = 300, net = [], netSeq = 0, netDropped = 0;
    // a resource's latest row by address: its element's error event and its
    // timing entry make one row, whichever comes first
    var byUrl = {}, byUrlCount = 0;
    // this document's own id: the numbers restart with every load, so a
    // reader's "since" names the load it counted in
    var page = "";
    try {
      page = (Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4)).replace(/[^a-z0-9]/g, "");
    } catch (e) {}
    if (!page) page = "p" + Date.now();
    var cut = function (s, n) {
      s = String(s);
      return s.length > n ? s.slice(0, n - 1) + "…" : s;
    };
    var show = function (v) {
      try {
        if (typeof v === "string") return v;
        if (v === undefined) return "undefined";
        if (v === null) return "null";
        if (v instanceof Error) return (v.name || "Error") + ": " + v.message + (v.stack ? "\n" + v.stack : "");
        if (typeof v === "object") {
          try {
            var j = JSON.stringify(v);
            if (j !== undefined) return cut(j, MAX_JSON);
          } catch (e) {}
          return Object.prototype.toString.call(v);
        }
        return String(v);
      } catch (e) {
        return "?";
      }
    };
    // one entry; never re-entered (a page's console patch that logs, a getter
    // that throws while being shown)
    var add = function (level, text, where) {
      if (busy) return;
      busy = true;
      try {
        seq += 1;
        ring.push({ seq: seq, t: Date.now(), level: level, text: cut(text, MAX_TEXT), where: where ? cut(where, 300) : "" });
        if (ring.length > MAX) {
          ring.shift();
          dropped += 1;
        }
      } catch (e) {
      } finally {
        busy = false;
      }
    };
    // a request: an absolute address, numbered; its status is filled in
    // when the answer comes (null while it is under way)
    var abs = function (u) {
      try {
        return new URL(String(u), location.href).href;
      } catch (e) {
        return String(u);
      }
    };
    var netAdd = function (method, url, type, status, ms) {
      var o = { seq: 0, t: Date.now(), method: String(method || "GET").toUpperCase().slice(0, 12), url: cut(abs(url), 2000), type: type, status: status, ms: ms == null ? null : ms };
      try {
        netSeq += 1;
        o.seq = netSeq;
        net.push(o);
        if (net.length > NET_MAX) {
          net.shift();
          netDropped += 1;
        }
      } catch (e) {}
      return o;
    };
    var res = function (u, o) {
      if (byUrlCount > 1000) {
        byUrl = {};
        byUrlCount = 0;
      }
      if (!Object.prototype.hasOwnProperty.call(byUrl, u)) byUrlCount += 1;
      byUrl[u] = o;
    };
    var settle = function (o, status) {
      try {
        o.status = status;
        o.ms = Date.now() - o.t;
      } catch (e) {}
    };
    // ---- the page's frames, for browser_screenshot (agent_browser.rs
    // check_frames): a picture shows every frame, so each one's site is
    // checked like the page's. What the list uses is taken here, before the
    // page's own scripts run, so a page can't swap it for a liar later: bound
    // copies of the DOM's own getters, JSON.stringify on strings only (no
    // toJSON is looked up for those), no array or object of the page's kind,
    // and otherwise only what a page can't redefine (a window's frames by
    // number, its location's href, its document). A frame the top can read
    // is listed by its address; one of another origin by the address its
    // element names, or as unknown when no element of a readable document
    // holds it (a closed shadow root, a frame inside another origin's frame).
    var frames = null;
    try {
      frames = (function () {
        var call = Function.prototype.call;
        var protoOf = Object.getPrototypeOf, own = Object.getOwnPropertyDescriptor;
        var getter = function (o, name) {
          for (var x = o; x; x = protoOf(x)) {
            var d = own(x, name);
            if (d) return d.get ? call.bind(d.get) : null;
          }
          return null;
        };
        var str = JSON.stringify, FRAME_MAX = 200;
        var qsa = call.bind(Document.prototype.querySelectorAll);
        var listLength = getter(NodeList.prototype, "length");
        var winLength = getter(window, "length");
        var kinds = [
          typeof HTMLIFrameElement === "function" ? HTMLIFrameElement.prototype : null,
          typeof HTMLFrameElement === "function" ? HTMLFrameElement.prototype : null,
          typeof HTMLObjectElement === "function" ? HTMLObjectElement.prototype : null
        ];
        var windowOf = [], srcOf = [];
        for (var k = 0; k < 3; k++) {
          windowOf[k] = kinds[k] ? getter(kinds[k], "contentWindow") : null;
          srcOf[k] = kinds[k] ? getter(kinds[k], k === 2 ? "data" : "src") : null;
        }
        if (!listLength || !winLength) return null;
        // every frame load the page made, from its resource timing: a frame
        // in a shadow root isn't among a window's frames (Chromium and WebKit
        // leave it out), but its load is reported here, and kept out of the
        // page's reach (its own list, not the request ring a page can flood)
        var loads = "", loadCount = 0, loadsOver = false, LOAD_MAX = 500;
        var indexOf = call.bind(String.prototype.indexOf), sliceOf = call.bind(String.prototype.slice);
        // the top window, or null in the top itself (window.top can't be
        // redefined by a page)
        var topWin = null;
        try {
          topWin = window.top === window ? null : window.top;
        } catch (e) {}
        // an address cut to its origin by hand (no URL object a page could
        // swap): what a frame tells the top needs no more
        var originOf = function (u) {
          u = "" + u;
          var i = indexOf(u, "://");
          if (i < 0) {
            var c = indexOf(u, ":");
            return c < 0 ? "" : sliceOf(u, 0, c + 1);
          }
          for (var j = i + 3; j < u.length; j++) {
            var ch = u[j];
            if (ch === "/" || ch === "?" || ch === "#" || ch === "\\") return sliceOf(u, 0, j);
          }
          return u;
        };
        // a frame tells the top what it holds: its own document's origin at
        // document start, and every frame load of its own timeline. A child
        // document's loads go to ITS timeline, not the top's, and a frame in
        // a shadow root inside a child is in no window's frames, so this is
        // how the top hears of it. Sent with the
        // child's own postMessage taken now, bound to the top: the page's
        // later swaps (the child's or the top's) don't reach it. A message
        // only ever adds to the list: a page that forges one gets refused.
        var TAG = "\u0000" + KEY + ":frame\u0000";
        var tell = null;
        if (topWin) {
          try {
            var postOwn = call.bind(window.postMessage);
            var postTop = topWin.postMessage;
            tell = function (u) {
              var msg = TAG + originOf(u);
              try {
                postOwn(topWin, msg, "*");
                return;
              } catch (e) {}
              try {
                postTop(msg, "*");
              } catch (e) {}
            };
          } catch (e) {}
        }
        // each site once: a frame that keeps reloading (a preview frame, a
        // sign-in's silent renew, an ad slot) adds nothing to the check, so
        // LOAD_MAX caps distinct sites, not loads.
        // Keyed on an entry's JSON text between \u0001 marks (JSON escapes
        // that character, so no entry holds one): an exact match only, so a
        // skipped entry would have read the same.
        var seen = "\u0001", SEEN_MAX = 200000;
        var fresh = function (o) {
          var m = str(o) + "\u0001";
          if (indexOf(seen, "\u0001" + m) >= 0) return false;
          if (seen.length < SEEN_MAX) seen += m;
          return true;
        };
        var keep = function (o) {
          if (!fresh(o)) return;
          if (loadCount >= LOAD_MAX) {
            loadsOver = true;
            return;
          }
          loads += (loadCount ? "," : "") + str(o);
          loadCount += 1;
        };
        // a frame load of this document's timeline, by its origin (the check
        // reads each one's host: agent_browser.rs frames_verdict); a frame
        // tells it to the top
        var addLoad = function (u) {
          var o = originOf(u);
          if (!tell) return keep(o);
          if (fresh(o)) tell(o);
        };
        try {
          var nameOf = getter(PerformanceEntry.prototype, "name");
          var initiator = getter(PerformanceResourceTiming.prototype, "initiatorType");
          var entriesOf = call.bind(PerformanceObserverEntryList.prototype.getEntries);
          if (nameOf && initiator) {
            new PerformanceObserver(function (list) {
              try {
                var es = entriesOf(list);
                for (var i = 0; i < es.length; i++) {
                  var kind = initiator(es[i]);
                  if (kind !== "iframe" && kind !== "frame" && kind !== "object" && kind !== "embed") continue;
                  addLoad("" + nameOf(es[i]));
                }
              } catch (e) {}
            }).observe({ type: "resource", buffered: true });
          }
        } catch (e) {}
        if (tell) {
          // where this frame's document is: also a frame sent elsewhere after
          // its first load, which its parent's timeline doesn't report again
          try {
            tell(window.location.href);
          } catch (e) {}
        } else {
          // the top: what its frames tell, taken before any listener of the
          // page's (this one is the first), and kept from the page's
          try {
            var dataOf = getter(MessageEvent.prototype, "data");
            var stopNow = call.bind(Event.prototype.stopImmediatePropagation);
            if (dataOf) {
              window.addEventListener(
                "message",
                function (e) {
                  var d = null;
                  try {
                    d = dataOf(e);
                  } catch (x) {
                    return;
                  }
                  if (typeof d !== "string" || sliceOf(d, 0, TAG.length) !== TAG) return;
                  try {
                    stopNow(e);
                  } catch (x) {}
                  // an origin already, kept as it came: a forged one only adds
                  keep(sliceOf(d, TAG.length, TAG.length + 300));
                },
                true
              );
            }
          } catch (e) {}
        }
        // the address the element holding window w names, in document doc
        var place = function (doc, w) {
          var list;
          try {
            list = qsa(doc, "iframe,frame,object");
          } catch (e) {
            return null;
          }
          var n = listLength(list);
          for (var i = 0; i < n; i++) {
            var el = list[i];
            for (var j = 0; j < 3; j++) {
              if (!windowOf[j]) continue;
              var cw = null;
              try {
                cw = windowOf[j](el);
              } catch (e) {
                continue;
              }
              if (cw === w) {
                try {
                  return srcOf[j] ? "" + srcOf[j](el) : null;
                } catch (e) {
                  return null;
                }
              }
            }
          }
          return null;
        };
        return function () {
          var out = "", count = 0, over = false;
          var add = function (field, value) {
            out += (count ? "," : "") + "{" + str(field) + ":" + (value === null ? "null" : str(value)) + "}";
            count += 1;
          };
          var walk = function (w, doc) {
            var n;
            try {
              n = winLength(w);
            } catch (e) {
              try {
                n = w.length;
              } catch (e2) {
                return add("src", null);
              }
            }
            for (var i = 0; i < n; i++) {
              if (count >= FRAME_MAX) {
                over = true;
                return;
              }
              var c = null;
              try {
                c = w[i];
              } catch (e) {}
              if (!c) continue;
              var href = null, cdoc = null;
              try {
                href = c.location.href;
                cdoc = c.document;
              } catch (e) {
                href = null;
              }
              if (typeof href === "string") {
                add("href", href);
                walk(c, cdoc);
              } else {
                add("src", doc ? place(doc, c) : null);
                // its own frames: nothing tells their sites
                var m = 1;
                try {
                  m = c.length;
                } catch (e) {}
                if (m !== 0) add("src", null);
              }
            }
          };
          var top = null;
          try {
            top = window.document;
          } catch (e) {}
          walk(window, top);
          return "{\"frames\":[" + out + "],\"loads\":[" + loads + "],\"over\":" + (over || loadsOver ? "true" : "false") + "}";
        };
      })();
    } catch (e) {
      frames = null;
    }
    var noFrames = function () {
      return "{\"error\":\"unavailable\"}";
    };
    Object.defineProperty(window, KEY, {
      value: Object.freeze({
        read: function () {
          return { entries: ring.slice(), seq: seq, dropped: dropped, page: page };
        },
        net: function () {
          var copy = [];
          for (var i = 0; i < net.length; i++) {
            var e = net[i];
            copy.push({ seq: e.seq, t: e.t, method: e.method, url: e.url, type: e.type, status: e.status, ms: e.ms });
          }
          return { entries: copy, seq: netSeq, dropped: netDropped, page: page };
        },
        frames: frames || noFrames
      }),
      enumerable: false,
      configurable: false,
      writable: false
    });

    // a frame's keeper only tells the top which sites it holds (above): the
    // tools read the top's console and requests, so a frame's own console,
    // fetch and XHR stay the engine's (its developer tools then show the
    // frame's own lines, and a widget's frame keeps its native functions)
    // (the same test as the frames part's topWin)
    var sub = false;
    try {
      sub = !!window.top && window.top !== window;
    } catch (e) {}
    if (sub) return;

    // ---- console.*
    var names = ["error", "warn", "log", "info", "debug"];
    for (var n = 0; n < names.length; n++) {
      (function (name) {
        var orig = console[name];
        if (typeof orig !== "function") return;
        console[name] = function () {
          try {
            var parts = [];
            for (var i = 0; i < arguments.length; i++) parts.push(show(arguments[i]));
            add(name, parts.join(" "), "");
          } catch (e) {}
          return orig.apply(this, arguments);
        };
      })(names[n]);
    }

    // ---- uncaught errors, and resources that failed to load (capture phase:
    // an img / script / link error doesn't bubble)
    window.addEventListener("error", function (e) {
      try {
        var t = e.target;
        if (t && t !== window && t.nodeType === 1) {
          var url = t.currentSrc || t.src || t.href || "";
          add("network", "failed to load " + t.localName + (url ? " " + url : ""), "");
          if (url) {
            var u = abs(url), prev = byUrl[u];
            if (prev && prev.status === 0) prev.status = "failed";
            else res(u, netAdd("GET", u, String(t.localName), "failed", null));
          }
          return;
        }
        var where = e.filename ? e.filename + ":" + e.lineno + ":" + e.colno : "";
        add("exception", e.error ? show(e.error) : e.message || "error", where);
      } catch (x) {}
    }, true);
    window.addEventListener("unhandledrejection", function (e) {
      try {
        add("rejection", "unhandled promise rejection: " + show(e.reason), "");
      } catch (x) {}
    });

    // ---- fetch: an answer of 400 and up, or no answer
    var origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function (input, init) {
        var method = "GET", url = "";
        try {
          if (typeof input === "string") url = input;
          else if (input && typeof input.url === "string") {
            url = input.url;
            if (input.method) method = input.method;
          } else url = String(input);
          if (init && init.method) method = String(init.method);
        } catch (e) {}
        var rec = netAdd(method, url, "fetch", null, null);
        var p = origFetch.apply(this, arguments);
        try {
          // a derived promise: the page's own handling of p is untouched
          p.then(
            function (r) {
              settle(rec, r ? r.status : "failed");
              if (r && r.status >= 400) add("network", method.toUpperCase() + " " + url + " -> " + r.status + (r.statusText ? " " + r.statusText : ""), "");
            },
            function (err) {
              if (err && err.name === "AbortError") return settle(rec, "aborted");
              settle(rec, "failed");
              add("network", method.toUpperCase() + " " + url + " failed: " + show(err && err.message ? err.message : err), "");
            }
          );
        } catch (e) {}
        return p;
      };
    }

    // ---- XMLHttpRequest
    var XP = typeof XMLHttpRequest === "function" ? XMLHttpRequest.prototype : null;
    if (XP && typeof WeakMap === "function") {
      var reqs = new WeakMap();
      var origOpen = XP.open, origSend = XP.send;
      XP.open = function (method, url) {
        try {
          reqs.set(this, [String(method || "GET").toUpperCase(), String(url)]);
        } catch (e) {}
        return origOpen.apply(this, arguments);
      };
      XP.send = function () {
        var xhr = this;
        try {
          var what = function () {
            var r = reqs.get(xhr) || ["GET", ""];
            return r[0] + " " + r[1];
          };
          var mu = reqs.get(xhr) || ["GET", ""];
          var rec = netAdd(mu[0], mu[1], "xhr", null, null);
          xhr.addEventListener("load", function () {
            settle(rec, xhr.status);
            if (xhr.status >= 400) add("network", what() + " -> " + xhr.status + (xhr.statusText ? " " + xhr.statusText : ""), "");
          });
          xhr.addEventListener("error", function () {
            settle(rec, "failed");
            add("network", what() + " failed (no answer)", "");
          });
          xhr.addEventListener("abort", function () {
            settle(rec, "aborted");
          });
          xhr.addEventListener("timeout", function () {
            settle(rec, "timeout");
            add("network", what() + " timed out", "");
          });
        } catch (e) {}
        return origSend.apply(this, arguments);
      };
    }

    // ---- everything else the page loads (fetch / XHR are counted above),
    // and the page itself; the status only where the engine reports one
    if (typeof PerformanceObserver === "function") {
      var timing = function (list) {
        try {
          var all = list.getEntries();
          for (var i = 0; i < all.length; i++) {
            var e = all[i];
            var kind = e.entryType === "navigation" ? "document" : String(e.initiatorType || "other");
            if (kind === "fetch" || kind === "xmlhttprequest") continue;
            // 0 = finished, status unknown (WebKit reports none; 2026-12-07 probe)
            var st = typeof e.responseStatus === "number" && e.responseStatus > 0 ? e.responseStatus : 0;
            var u2 = abs(e.name), had = byUrl[u2];
            if (had && had.status === "failed" && had.ms == null) {
              had.ms = Math.round(e.duration || 0);
              continue;
            }
            res(u2, netAdd("GET", u2, kind, st, Math.round(e.duration || 0)));
          }
        } catch (x) {}
      };
      ["navigation", "resource"].forEach(function (type) {
        try {
          new PerformanceObserver(timing).observe({ type: type, buffered: true });
        } catch (x) {}
      });
    }
  } catch (e) {}
}/*</renviel-console>*/`;

export const CONSOLE_READ_SCRIPT = String.raw`/*<renviel-console-read>*/function (KEY, rank, since, sincePage) {
  "use strict";
  try {
    var o = Object.prototype.hasOwnProperty.call(window, KEY) ? window[KEY] : null;
    if (!o || typeof o.read !== "function") return JSON.stringify({ missing: true, url: String(location.href) });
    var d = o.read();
    var R = { debug: 0, log: 0, info: 0, warn: 1, error: 2, exception: 2, rejection: 2, network: 2 };
    // "since" counted in another load of the page (or past this load's
    // newest): the page loaded again, so everything of this load is new
    var reloaded = since > 0 && ((sincePage !== "" && sincePage !== d.page) || since > d.seq);
    var from = reloaded ? 0 : since;
    var out = [];
    for (var i = 0; i < d.entries.length; i++) {
      var e = d.entries[i];
      if (e && e.seq > from && (R[e.level] || 0) >= rank) out.push(e);
    }
    return JSON.stringify({ entries: out, seq: d.seq, dropped: d.dropped, page: String(d.page || ""), reloaded: reloaded, url: String(location.href) });
  } catch (e) {
    return JSON.stringify({ error: String(e && e.message ? e.message : e) });
  }
}/*</renviel-console-read>*/`;


export const NETWORK_READ_SCRIPT = String.raw`/*<renviel-network-read>*/function (KEY, since, sincePage, failed) {
  "use strict";
  try {
    var o = Object.prototype.hasOwnProperty.call(window, KEY) ? window[KEY] : null;
    if (!o || typeof o.net !== "function") return JSON.stringify({ missing: true, url: String(location.href) });
    var d = o.net();
    var reloaded = since > 0 && ((sincePage !== "" && sincePage !== d.page) || since > d.seq);
    var from = reloaded ? 0 : since;
    var out = [];
    for (var i = 0; i < d.entries.length; i++) {
      var e = d.entries[i];
      if (!e || e.seq <= from) continue;
      var bad = typeof e.status === "string" || (typeof e.status === "number" && e.status >= 400);
      if (failed && !bad) continue;
      out.push(e);
    }
    return JSON.stringify({ entries: out, seq: d.seq, dropped: d.dropped, page: String(d.page || ""), reloaded: reloaded, url: String(location.href) });
  } catch (e) {
    return JSON.stringify({ error: String(e && e.message ? e.message : e) });
  }
}/*</renviel-network-read>*/`;

// FRAMES_READ_SCRIPT returns the keeper's frame list (a JSON string made
// there, out of the page's reach), or `missing` when the document has no
// keeper (a page the document-start script didn't run in).
export const FRAMES_READ_SCRIPT = String.raw`/*<renviel-frames-read>*/function (KEY) {
  "use strict";
  try {
    var o = window[KEY];
    if (!o || typeof o.frames !== "function") return JSON.stringify({ missing: true });
    return o.frames();
  } catch (e) {
    return JSON.stringify({ error: String(e && e.message ? e.message : e) });
  }
}/*</renviel-frames-read>*/`;
