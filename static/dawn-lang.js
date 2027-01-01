/* Dawn Lang v1 — the ONE carrier of the user's language between Dawn apps (canon: Dawn-Lang-Flow.md).
 * Served from https://dawnstudio.app/lib/dawn-lang/v1/dawn-lang.js. Each app keeps its own translations and its own
 * toggle; this file only makes sure the choice survives a hop, a redirect and a reload.
 *
 *   read order   ?lang=  ->  localStorage["dawn-lang"]  ->  the app's own default
 *   on a toggle  the app sets <html lang>; this file sees it, saves it, and rewrites every Dawn link on the page
 *
 * Static page, in <head> BEFORE the app's own script (it must run first, so no defer / async):
 *   <script src="https://dawnstudio.app/lib/dawn-lang/v1/dawn-lang.js" data-langs="en,zh" data-key="openlaw-lang"></script>
 *     data-langs  the app's own codes (default "en,zh"). An app in one language lists one: it never changes the saved
 *                 choice, and its links still carry the language the visitor came with.
 *     data-key    the app's own storage key, when it has one: it is filled before the app reads it.
 *     data-json   that key holds JSON ("\"en\""), as jotai and usehooks write it.
 *     data-click  for a page that keeps no choice of its own: the selector of its own language button, {lang} being the
 *                 app's code ("#langBtn", "#b-{lang}"). It is pressed once after load when the page shows another language.
 *   An app with no key of its own may also start from:  var L = window.DawnLang && DawnLang.pick(["en","zh"]) || "en";
 * Offline-first app: serve a byte-identical copy from its own origin with the same tag ("copy" in fleet.json keeps it
 * honest). An app that does not set <html lang> calls DawnLang.set(code) on a choice.
 *
 * Codes on the wire: "zh" is 繁中, "zh-Hans" is 简体, the rest are the plain BCP 47 primary codes (en, ja, ko, ...).
 */
(function (root) {
  "use strict";
  var KEY = "dawn-lang", PARAM = "lang";
  /* Dawn domains, subdomains included. dawn-lang.test.js checks every products.json address against this list, so a
     product on a new domain turns the gate red until it is added here. */
  var DOMAINS = ["dawnstudio.app", "hectorchan.com", "openmusic.lol", "realufo.org", "huntsteals.com", "moneyrate.lol",
    "holdr.lol", "pennyvest.space", "clipbin.lol", "globalnewsshorts.com"];
  var ALIAS = { zh: "zh", yue: "zh", cmn: "zh", hk: "zh", zht: "zh", "zh-hant": "zh", "zh-hk": "zh", "zh-tw": "zh", "zh-mo": "zh",
    zhs: "zh-Hans", cmns: "zh-Hans", "zh-hans": "zh-Hans", "zh-cn": "zh-Hans", "zh-sg": "zh-Hans" };

  /** Any code an app uses -> the code on the wire; null for something that is not a language code. */
  function norm(code) {
    var c = String(code == null ? "" : code).trim().toLowerCase().replace(/_/g, "-");
    if (ALIAS[c]) return ALIAS[c];
    if (/^zh-hans-/.test(c)) return "zh-Hans";
    if (/^zh-/.test(c)) return "zh";
    return /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(c) ? c.split("-")[0] : null;
  }
  /** The app's own code for a wanted language; 简体 falls back to 繁中 (still Chinese); null when the app has neither. */
  function match(want, langs) {
    var w = norm(want), i;
    if (!w) return null;
    if (langs.indexOf(want) >= 0) return want;
    for (i = 0; i < langs.length; i++) if (norm(langs[i]) === w) return langs[i];
    return w === "zh-Hans" ? match("zh", langs) : null;
  }
  function isDawn(host) {
    host = String(host || "").toLowerCase();
    return DOMAINS.some(function (d) { return host === d || host.slice(-d.length - 1) === "." + d; });
  }
  /** url with ?lang=<lang> when it is a link to a Dawn page on another origin; anything else comes back unchanged. */
  function href(url, lang, base) {
    var l = norm(lang === undefined ? carried() : lang), u, b = base || (root.location && root.location.href);
    if (!l) return url;
    try { u = new URL(url, b); } catch (e) { return url; }
    if (!/^https?:$/.test(u.protocol) || !isDawn(u.hostname)) return url;
    if (b && u.origin === new URL(b).origin) return url;
    /* files and APIs are not pages */
    if (/^(api|mcp|assets|cdn)\./.test(u.hostname) || /^\/(api|lib)\//.test(u.pathname) || /\.(?!html?$)[a-z0-9]{2,5}$/i.test(u.pathname)) return url;
    if (u.searchParams.get(PARAM) === l) return url;
    u.searchParams.set(PARAM, l);
    return u.href;
  }

  var langs = ["en", "zh"], came = null, started = false;
  function stored() { try { return root.localStorage.getItem(KEY); } catch (e) { return null; } }
  function save(l) {
    /* a page may keep a finer code of the same language (the blog's "cmn"): do not flatten it */
    if (norm(stored()) === l) return;
    try { root.localStorage.setItem(KEY, l); } catch (e) { /* storage blocked: the link still carries it */ }
  }
  function param() {
    try { return norm(new URLSearchParams(root.location.search).get(PARAM)); } catch (e) { return null; }
  }
  /** What the visitor wants, in the app's own code, or null when the app should use its own default. */
  function pick(list) {
    var l = list || langs, p = param(), hit = p && match(p, l);
    if (hit) { save(p); return hit; }
    return match(stored(), l);
  }
  /** The language links carry: what the page shows, unless the app cannot show what the visitor asked for. */
  function carried() {
    var want = came || norm(stored()), doc = root.document, shown = norm(doc && doc.documentElement.lang);
    if (want && (!match(want, langs) || match(want, langs) === match(shown, langs))) return want;
    return shown || want;
  }
  function links() {
    var doc = root.document;
    if (doc && doc.querySelectorAll) Array.prototype.forEach.call(doc.querySelectorAll("a[href]"), link);
  }
  function link(a) {
    var was = a.getAttribute("href"), now = was && href(was);
    if (now && now !== was) a.setAttribute("href", now);
  }
  /** The visitor chose a language (the app's own code). */
  function set(code) {
    var l = norm(code);
    if (!l || !match(l, langs)) return;
    came = null;
    save(l);
    /* ?lang= beats storage on load, so an old one in the address bar would undo the choice on reload */
    try {
      var u = new URL(root.location.href);
      if (u.searchParams.has(PARAM) && norm(u.searchParams.get(PARAM)) !== l) {
        u.searchParams.set(PARAM, l);
        root.history.replaceState(root.history.state, "", u.href);
      }
    } catch (e) { /* sandboxed page */ }
    links();
  }
  function start(o) {
    o = o || {};
    if (o.langs && o.langs.length) langs = o.langs;
    came = param();
    var hit = pick(), doc = root.document;
    if (hit && o.key) { try { root.localStorage.setItem(o.key, o.json ? JSON.stringify(hit) : hit); } catch (e) {} }
    if (started || !doc) return hit;
    started = true;
    var html = doc.documentElement, last = norm(html.lang);
    new root.MutationObserver(function () {
      var now = norm(html.lang);
      if (now === last) return;
      last = now;
      /* the app catching up with what the visitor already asked for is not a new choice */
      if (norm(match(came || stored(), langs)) === now) links(); else set(now);
    }).observe(html, { attributes: true, attributeFilter: ["lang"] });
    /* links the app adds or rewrites later; link() leaves a right one alone, so its own write ends here */
    new root.MutationObserver(function (recs) {
      (recs || []).forEach(function (r) {
        if (r.type === "attributes") { if (r.target.matches("a[href]")) link(r.target); return; }
        Array.prototype.forEach.call(r.addedNodes || [], function (n) {
          if (n.nodeType !== 1) return;
          if (n.matches("a[href]")) link(n);
          Array.prototype.forEach.call(n.querySelectorAll("a[href]"), link);
        });
      });
    }).observe(html, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
    /* and once more when the visitor reaches for one, before the browser follows it */
    ["pointerdown", "focusin", "click", "auxclick", "contextmenu"].forEach(function (ev) {
      doc.addEventListener(ev, function (e) {
        var a = e.target && e.target.closest && e.target.closest("a[href]");
        if (a) link(a);
      }, true);
    });
    var ready = function () {
      if (hit && o.click && norm(html.lang) !== norm(hit)) {
        var b = doc.querySelector(o.click.replace("{lang}", hit));
        if (b) b.click();
      }
      links();
    };
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", ready); else ready();
    return hit;
  }

  var api = { KEY: KEY, DOMAINS: DOMAINS, norm: norm, match: match, isDawn: isDawn, href: href, pick: pick, set: set, start: start, carried: carried };
  root.DawnLang = api;
  if (typeof module === "object" && module.exports) module.exports = api;
  var me = root.document && root.document.currentScript;
  if (me && me.hasAttribute && (me.hasAttribute("data-langs") || me.hasAttribute("data-key") || /\/dawn-lang\/v1\/dawn-lang\.js/.test(me.src || ""))) {
    start({ langs: (me.getAttribute("data-langs") || "en,zh").split(","), key: me.getAttribute("data-key"), click: me.getAttribute("data-click"),
      json: me.hasAttribute("data-json") });
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
