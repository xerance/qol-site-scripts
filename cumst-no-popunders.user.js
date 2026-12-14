// ==UserScript==
// @name         CumstNoPopunders
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      1.1.0
// @description  Stops the "tab-under" popunder on cum.st by keeping third-party ad scripts from loading at all, and refusing every window.open as a backstop.
// @match        *://cum.st/*
// @match        *://*.cum.st/*
// @author       xerance
// @license      MIT
// @run-at       document-start
// @grant        none
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/cumst-no-popunders.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/cumst-no-popunders.user.js
// ==/UserScript==

// What goes wrong, and why the script is shaped the way it is:
//
//   The ad on cum.st is no longer ExoClick's popMagic. A third-party loader
//   (today cdn.ambersequence.com, tomorrow some other throwaway name) evals a
//   payload that puts a click listener on document.body. The first click
//   anywhere on the page does:
//
//     window.open(location.href, '_blank');   // YOUR page, into a new window
//     location.href = <ad URL>;               // the AD, into the window you're in
//
//   That is a "tab-under", and it is the exact inverse of what this script used
//   to assume. The old gates let same-site URLs through window.open, so handing
//   them cum.st's own address sails straight past; and the off-site half never
//   touches window.open at all — it is a plain assignment to location.
//
//   There is no catching that second half. `location` is [LegacyUnforgeable]:
//   href, assign and replace are own, non-configurable properties of the
//   window, so no page script — a userscript included — can hook or cancel
//   them, and Firefox has no Navigation API to cancel the navigation with
//   either. Nor can the caller be told apart from the site's own code: the ad's
//   payload is eval'd, so its stack frames carry no script URL to judge it by.
//
//   So the only defence that can actually work is to keep the script from
//   running in the first place, and that can't be a list of ad-network names —
//   the old one (exoclick, popmagic, magsrv…) matched nothing the site loads
//   today. It is now "anything not served by cum.st itself", which doesn't care
//   what the network is called this week. Everything below that is a backstop
//   for the day one gets through anyway.

(function () {
  'use strict';

  // ---- Settings ----------------------------------------------------------
  // Drop every <script src> that isn't served by cum.st itself.
  const BLOCK_THIRD_PARTY_SCRIPTS = true;
  // Let the page open same-site windows. Off by default: the tab-under's first
  // move is window.open on cum.st's own URL, so "same-site" stopped being a
  // safe thing to allow. Ctrl/middle-click still opens tabs — that's the
  // browser, not window.open — so nothing you do by hand needs this.
  const ALLOW_SITE_WINDOW_OPEN = false;
  // ------------------------------------------------------------------------

  const SITE = /(^|\.)cum\.st$/i;
  // Second filter, for ad code proxied through cum.st's own origin, where the
  // host check sees nothing wrong.
  const AD_SRC = /exacdn|exoclick|exosrv|realsrv|magsrv|popunder|popmagic|smartpop|tsyndicate|juicyads|adsterra|trafficjunky/i;

  const isSiteUrl = (u) => {
    try {
      const url = new URL(u, location.href);
      return url.protocol === 'javascript:' ? false : SITE.test(url.hostname);
    } catch { return false; }
  };
  const isForeignScriptUrl = (src) => {
    try {
      const u = new URL(src, location.href);
      return /^https?:$/.test(u.protocol) && !SITE.test(u.hostname);
    } catch { return false; }
  };
  const log = (...a) => console.debug('[nopop]', ...a);

  // 1. Keep foreign scripts from running at all (parser-inserted and dynamic).
  const neuter = (el) => {
    if (!el || el.tagName !== 'SCRIPT') return;
    const src = el.src || el.getAttribute('src') || '';
    const foreign = src && BLOCK_THIRD_PARTY_SCRIPTS && isForeignScriptUrl(src);
    if (foreign || (src && AD_SRC.test(src)) || el.id === 'popmagicldr' || el.hasAttribute('data-msg-idzone')) {
      el.type = 'javascript/blocked';
      el.removeAttribute('src');
      el.remove();
      log('blocked script', src || el.id);
    }
  };
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      neuter(n);
      if (n.querySelectorAll) n.querySelectorAll('script').forEach(neuter);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Firefox fires this right before a script runs, which is a firmer hook than
  // the observer for scripts the parser put there. Other engines never fire it
  // and fall back to the observer, which gets there first anyway for anything
  // with a src, since the fetch hasn't finished when the record is delivered.
  document.addEventListener('beforescriptexecute', (e) => {
    const src = e.target && (e.target.src || e.target.getAttribute('src'));
    if (src && BLOCK_THIRD_PARTY_SCRIPTS && isForeignScriptUrl(src)) {
      e.preventDefault();
      log('cancelled script', src);
    }
  }, true);

  const blocked = (a) => a && a.tagName === 'SCRIPT' && a.type === 'javascript/blocked';
  // appendChild/insertBefore take the node first and must hand it back; the
  // variadic pair just drop what's blocked. The old code filtered the argument
  // list for all four, so appendChild(adScript) became appendChild() and threw
  // a TypeError in the caller — which is the page's code, not the ad's.
  for (const fn of ['appendChild', 'insertBefore']) {
    const orig = Node.prototype[fn];
    Node.prototype[fn] = function (node, ...rest) {
      if (node && node.tagName === 'SCRIPT') neuter(node);
      if (blocked(node)) return node;
      return orig.call(this, node, ...rest);
    };
  }
  for (const fn of ['append', 'prepend']) {
    const orig = Element.prototype[fn];
    if (!orig) continue;
    Element.prototype[fn] = function (...args) {
      args.forEach((a) => a && a.tagName === 'SCRIPT' && neuter(a));
      const kept = args.filter((a) => !blocked(a));
      if (!kept.length) return undefined;
      return orig.apply(this, kept);
    };
  }

  // 2. window.open gets nothing. Checking the URL is no help here — the
  //    tab-under asks for the page you are already on — and the caller can't be
  //    identified either, so the only answer that holds is "no".
  const fakeWin = () => {
    const w = { closed: true, close() {}, focus() {}, blur() {}, postMessage() {}, document: { write() {}, close() {} } };
    w.location = { href: 'about:blank', replace() {}, assign() {} };
    w.opener = null;
    return w;
  };
  const patchOpen = (win) => {
    try {
      const origOpen = win.open;
      if (origOpen.__nopop) return;
      const wrapped = function (url, ...rest) {
        // Never the page we're on: that is the tab-under, whatever asked for it.
        let self = false;
        try { self = url !== undefined && new URL(String(url), location.href).href === location.href; } catch {}
        if (ALLOW_SITE_WINDOW_OPEN && url && !self && isSiteUrl(url)) return origOpen.call(this, url, ...rest);
        log('blocked window.open', url);
        return fakeWin();
      };
      wrapped.__nopop = true;
      wrapped.toString = () => 'function open() { [native code] }';
      win.open = wrapped;
    } catch {}
  };
  patchOpen(window);

  // Ad scripts sometimes grab a clean window.open from a fresh iframe.
  const cwDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
    ...cwDesc,
    get() { const w = cwDesc.get.call(this); if (w) patchOpen(w); return w; },
  });

  // 3. The other two ways to open a window without window.open. A _blank anchor
  //    or form clicked by script is never something you did, whoever it points
  //    at, so those go too — same-site or not.
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.target === '_blank' || (this.href && !isSiteUrl(this.href))) {
      log('blocked anchor.click', this.href);
      return;
    }
    return origClick.call(this);
  };
  const origSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    if (this.target === '_blank' || (this.action && !isSiteUrl(this.action))) {
      log('blocked form.submit', this.action);
      return;
    }
    return origSubmit.call(this);
  };

  // 4. Click shield: on real clicks on site links, stop every other click
  //    listener (the popunder hooks document/body) and let the browser follow
  //    the link natively. Script-made clicks are cancelled if they'd leave the
  //    site or open a window.
  const shield = (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    if (!e.isTrusted) {
      if (a.target === '_blank' || !isSiteUrl(a.href)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        log('blocked synthetic click', a.href);
      }
      return;
    }
    if (!isSiteUrl(a.href)) return; // user clicked a real external link; leave it alone
    if (e.target.closest('button, input, select, textarea')) return; // in-card controls
    e.stopImmediatePropagation();
    if (e.type === 'click' && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      // Force same-tab navigation even if something set target=_blank.
      e.preventDefault();
      location.assign(a.href);
    }
  };
  for (const t of ['click', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']) {
    window.addEventListener(t, shield, { capture: true, passive: false });
  }
})();
