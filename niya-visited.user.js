// ==UserScript==
// @name         NiyaVisited
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      3.0.1
// @description  Highlight galleries you've already opened on Koakuma (koakuma.moe / koakuma.si), with a "last viewed" badge and an "updated since you looked" flag. One shared history across both addresses.
// @author       xerance
// @match        *://koakuma.moe/*
// @match        *://koakuma.si/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @license      MIT
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js
// ==/UserScript==

(function () {
    'use strict';

    /*───────────────────────────────────────────────────────────────────────╗
    │  Settings — tweak these if you want a different look.                    │
    ╚───────────────────────────────────────────────────────────────────────*/
    const HIGHLIGHT   = 'rgba(2, 129, 255, 0.22)';   // tint drawn over visited covers
    const BADGE_BG    = 'rgba(2, 129, 255, 0.88)';   // background of the timestamp pill
    const BADGE_FG    = '#ffffff';                   // text color of the timestamp pill
    const TRACK_UPDATES = true;                      // flag a gallery whose stamp moved on
    const UPDATE_BG   = 'rgba(255, 140, 0, 0.95)';   // the "updated" ring and badge
    const STORAGE_KEY = 'niya-visited';              // key holding the data

    /*───────────────────────────────────────────────────────────────────────╗
    │  The site                                                                │
    │                                                                          │
    │  Koakuma is what NiyaNiya and HDoujin became: one site, one gallery id    │
    │  space, served at two addresses (koakuma.moe and its koakuma.si mirror).  │
    │  Both show the same galleries under the same ids, so one history covers    │
    │  them — no per-domain grouping like v2 needed.                            │
    │                                                                          │
    │  It is also plain server-rendered HTML: every link is a real page load,    │
    │  there is no client-side router to chase. So this runs once per page and   │
    │  then sits still, rather than polling the DOM the way the old React SPA     │
    │  forced v2 to.                                                            │
    ╚───────────────────────────────────────────────────────────────────────*/

    // Every gallery card on every surface — home carousels, /browse, /library,
    // search, a gallery page's related rows. The site gives us this hook itself.
    const CARD = 'article[data-gallery-card]';

    /*───────────────────────────────────────────────────────────────────────╗
    │  Storage — a { galleryId: { t, u } } map kept in the userscript          │
    │  manager's OWN storage (GM_setValue/GM_getValue), not in a website's      │
    │  localStorage, so both addresses share one history.                      │
    │                                                                          │
    │    t = when you last opened it                                           │
    │    u = the listing stamp it carried at that moment, so we can tell        │
    │        later that the gallery itself has changed since (see isUpdated)    │
    │                                                                          │
    │  v2 keys were prefixed with a site group ("ny:27442" / "hd:4411"). Those   │
    │  ids belonged to the old sites and were re-minted in the move, so they     │
    │  cannot be mapped onto Koakuma's. Keys here are bare ids, which cannot    │
    │  collide with the prefixed ones — the old entries simply sit there,       │
    │  untouched, in case they're ever worth something.                        │
    ╚───────────────────────────────────────────────────────────────────────*/
    function loadStore() {
        try {
            return GM_getValue(STORAGE_KEY, {}) || {};
        } catch (e) {
            console.warn('NiyaVisited: could not read storage, starting fresh.', e);
            return {};
        }
    }

    function writeStore(s) {
        try {
            GM_setValue(STORAGE_KEY, s);
        } catch (e) {
            console.warn('NiyaVisited: could not save storage.', e);
        }
    }

    // A visit used to be a bare timestamp; now it's { t, u }. Read both.
    const entryOf = raw => (typeof raw === 'number' ? { t: raw } : (raw || null));

    // Record a visit. We re-read → merge → write so a write from the other
    // address at the same moment isn't lost.
    function record(id, stamp) {
        if (!id) return;
        const s = loadStore();
        const prev = entryOf(s[id]) || {};
        s[id] = { t: Date.now(), u: stamp || prev.u };
        writeStore(s);
        store = s;
        paint();
    }

    // Note the stamp against a visit that didn't have one, without touching the
    // visit time itself. Stops an old entry claiming "updated" forever.
    function adoptStamp(id, stamp) {
        const s = loadStore();
        const prev = entryOf(s[id]);
        if (!prev || prev.u === stamp) return;
        s[id] = { t: prev.t, u: stamp };
        writeStore(s);
        store = s;
    }

    let store = loadStore();

    /*───────────────────────────────────────────────────────────────────────╗
    │  Helpers                                                                 │
    ╚───────────────────────────────────────────────────────────────────────*/

    // Pull the gallery id out of "/g/18529" or "/g/18529/read/4".
    function idFromHref(href) {
        const m = (href || '').match(/\/g\/(\d+)/);
        return m ? m[1] : null;
    }

    // Are we inside the reader? Its pages carry no listings, and a badge over
    // the page you're reading would be in the way.
    const isReader = () => /^\/g\/\d+\/read\b/.test(location.pathname);

    // Turn a past timestamp into a short "3h", "2d", "just now" style string.
    function relTime(then) {
        const s = Math.round((Date.now() - then) / 1000);
        if (s < 60)  return 'just now';
        const m = Math.round(s / 60);
        if (m < 60)  return m + 'm';
        const h = Math.round(m / 60);
        if (h < 24)  return h + 'h';
        const d = Math.round(h / 24);
        if (d < 30)  return d + 'd';
        const mo = Math.round(d / 30);
        if (mo < 12) return mo + 'mo';
        return Math.round(mo / 12) + 'y';
    }

    // Full, human-readable timestamp for the badge's hover tooltip.
    const fullTime = then => new Date(then).toLocaleString();

    /*───────────────────────────────────────────────────────────────────────╗
    │  "Updated since you looked"                                              │
    │                                                                          │
    │  Each card carries the gallery's own stamp in a <time datetime>, to the   │
    │  second. We save the stamp a gallery had when you opened it; if the one    │
    │  on the card no longer matches, the gallery has been touched since and     │
    │  stays visible instead of fading into the "seen that" pile.               │
    ╚───────────────────────────────────────────────────────────────────────*/
    function cardStamp(card) {
        const t = card && card.querySelector('time[datetime]');
        const v = t && t.getAttribute('datetime');
        return v ? v.trim() : null;
    }

    function isUpdated(id, card, entry) {
        if (!TRACK_UPDATES) return false;
        const stamp = cardStamp(card);
        if (!stamp) return false;
        if (entry.u) return stamp !== entry.u;

        // Visited before this feature existed: fall back to the clock once, then
        // remember the stamp so the comparison is exact from here on.
        const when = Date.parse(stamp);
        if (Number.isFinite(when) && when > entry.t) return true;
        adoptStamp(id, stamp);
        return false;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Painting                                                                │
    │                                                                          │
    │  Each card is a <figure> (the cover) plus a text block. The figure        │
    │  already holds an absolutely-positioned overlay layer for the language     │
    │  flag and the site's own read-progress bar — the badge goes in there, so   │
    │  it rides along with whatever the site does to card layout next.          │
    │                                                                          │
    │  Writes only happen on a real change, so repainting is free and an        │
    │  observer watching the DOM can't feed itself.                             │
    ╚───────────────────────────────────────────────────────────────────────*/
    function overlayOf(card) {
        const fig = card.querySelector('figure');
        if (!fig) return null;
        let layer = fig.querySelector(':scope > .pointer-events-none.absolute');
        if (!layer) {
            layer = fig.querySelector(':scope > div.absolute');
            if (!layer) {
                layer = document.createElement('div');
                layer.className = 'niya-layer';
                fig.appendChild(layer);
            }
        }
        return layer;
    }

    function mark(card, entry, updated) {
        if (!card.classList.contains('niya-visited')) card.classList.add('niya-visited');
        if (card.classList.contains('niya-updated') !== !!updated) {
            card.classList.toggle('niya-updated', !!updated);
        }

        const layer = overlayOf(card);
        if (!layer) return;
        let badge = layer.querySelector(':scope > .niya-badge');
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'niya-badge';
            layer.appendChild(badge);
        }
        const label = updated ? '⬆ NEW' : '\u{1F441} ' + relTime(entry.t);
        const tip = (updated ? 'Updated since you looked — last viewed ' : 'Last viewed ')
            + fullTime(entry.t);
        if (badge.textContent !== label) badge.textContent = label;
        if (badge.title !== tip) badge.title = tip;
    }

    function clear(card) {
        if (card.classList.contains('niya-visited')) card.classList.remove('niya-visited');
        if (card.classList.contains('niya-updated')) card.classList.remove('niya-updated');
        const badge = card.querySelector('.niya-badge');
        if (badge) badge.remove();
    }

    function paint() {
        if (isReader()) return;
        // One card at a time, not one link at a time: every card holds two /g/
        // links (cover and title), and the home page repeats a gallery across
        // several carousels.
        for (const card of document.querySelectorAll(CARD)) {
            const link = card.querySelector('a[href*="/g/"]');
            const id = idFromHref(link && link.getAttribute('href'));
            if (!id) { clear(card); continue; }
            const entry = entryOf(store[id]);
            if (!entry) { clear(card); continue; }
            mark(card, entry, isUpdated(id, card, entry));
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Recording a visit — on a gallery's own page and in the reader, so       │
    │  opening one straight from a bookmark still counts.                      │
    ╚───────────────────────────────────────────────────────────────────────*/
    function recordVisit() {
        const id = idFromHref(location.pathname);
        if (id) record(id, null);
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Optimistic click tracking — mark a card the moment it's clicked, so     │
    │  the highlight is already there when you come back. "auxclick" covers     │
    │  middle click / open-in-new-tab, which never fires a plain "click".      │
    ╚───────────────────────────────────────────────────────────────────────*/
    function markFromEvent(e) {
        if (e.button === 2) return; // ignore right-click
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        // Resolve the href rather than matching its text: a gallery page links
        // its own pages as /g/{id}/read/{n} too, and we don't want an outside
        // link that merely contains "/g/" counting as a visit.
        let path;
        try {
            const u = new URL(a.href, location.href);
            if (u.host !== location.host) return;
            path = u.pathname;
        } catch (err) { return; }
        const id = idFromHref(path);
        if (!id) return;
        // Save the stamp the card is showing right now, so a later change to it
        // reads as "updated" rather than going unnoticed.
        record(id, cardStamp(a.closest(CARD)));
    }
    document.addEventListener('click', markFromEvent, true);
    document.addEventListener('auxclick', markFromEvent, true);

    /*───────────────────────────────────────────────────────────────────────╗
    │  Cross-tab / cross-address sync — the manager tells us when the store    │
    │  changes in ANY tab, so listings update live with no reload.             │
    ╚───────────────────────────────────────────────────────────────────────*/
    if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(STORAGE_KEY, (name, oldValue, newValue) => {
            store = newValue || {};
            paint();
        });
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Styles                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    const style = document.createElement('style');
    style.textContent = `
        article.niya-visited figure { position: relative; }
        article.niya-visited figure::after {
            content: '';
            position: absolute;
            inset: 0;
            background: ${HIGHLIGHT};
            pointer-events: none;
        }
        /* An updated gallery is news, not history: no tint, ringed instead. */
        article.niya-visited.niya-updated figure::after {
            background: none;
            box-shadow: inset 0 0 0 2px ${UPDATE_BG};
        }
        .niya-layer {
            position: absolute;
            inset: 0;
            pointer-events: none;
        }
        .niya-badge {
            position: absolute;
            right: 6px;
            top: 6px;           /* the flag sits top-left, the site's read-progress
                                   bar along the bottom, and NiyaTags puts its chip
                                   strip there too — this corner is the free one */
            z-index: 2;
            padding: 3px 6px;
            border-radius: 4px;
            background: ${BADGE_BG};
            color: ${BADGE_FG};
            font: 600 11px/1 system-ui, sans-serif;
            white-space: nowrap;
            pointer-events: none;
        }
        .niya-updated > figure .niya-badge {
            background: ${UPDATE_BG};
            color: #111;
            font-weight: 800;
        }
    `;
    (document.head || document.documentElement).appendChild(style);

    /*───────────────────────────────────────────────────────────────────────╗
    │  Run                                                                     │
    │                                                                          │
    │  A page load does the work once. The observer is only here for the bits   │
    │  the site swaps in place (the home page's tab bar and carousels), and     │
    │  the timer only to keep "3h" from going stale on a page left open.        │
    ╚───────────────────────────────────────────────────────────────────────*/
    recordVisit();
    paint();

    let pending = null;
    const main = document.querySelector('main') || document.body;
    new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; paint(); }, 200);
    }).observe(main, { childList: true, subtree: true });

    setInterval(() => { store = loadStore(); paint(); }, 60000);
})();
