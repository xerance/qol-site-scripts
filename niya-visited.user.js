// ==UserScript==
// @name         NiyaVisited
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      4.0.0
// @description  Highlight galleries you've already opened on Koakuma (koakuma.moe / koakuma.si), with a "last viewed" badge and an "updated since you looked" flag. Folds in Koakuma's own read history and page progress, which the site itself only shows on its History page. One shared history across both addresses.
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
    const READ_BG     = 'rgba(32, 168, 96, 0.92)';   // badge for progress the site knows
    const STORAGE_KEY = 'niya-visited';              // key holding the data
    const READ_KEY    = 'niya-visited-read';         // cache of the site's read history

    const READ_REFRESH   = 6 * 3600e3; // re-read the site's history a few times a day
    const READ_PAGE_SIZE = 30;         // the API's own maximum
    const READ_MAX_PAGES = 40;         // 1200 entries; a stop, not an expectation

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
    │  The site's own read history                                             │
    │                                                                          │
    │  Koakuma records a gallery once you actually READ it, with your place in  │
    │  it, and `GET /api/v1/me/history` hands that over on nothing but the      │
    │  session cookie — no API key, no CSRF, 30 entries a page, newest first.    │
    │                                                                          │
    │  It is not a replacement for the local history, and this script does not  │
    │  treat it as one: opening a gallery's page is not reading it, so the site  │
    │  has no record of the far larger set of galleries you have merely looked   │
    │  at. What it adds is the two things the local store cannot know —          │
    │  a gallery you read on another device, and how far through it you got —    │
    │  and the site itself only ever shows those on /library/history, never on   │
    │  a listing card.                                                          │
    │                                                                          │
    │  So the two are merged: visited is "in either", and the badge prefers the  │
    │  site's page count when there is one. Nothing is written to your account.  │
    ╚───────────────────────────────────────────────────────────────────────*/
    function loadRead() {
        try { return GM_getValue(READ_KEY, null) || { ts: 0, items: {} }; }
        catch (e) { return { ts: 0, items: {} }; }
    }

    function saveRead() {
        try { GM_setValue(READ_KEY, read); } catch (e) {
            console.warn('NiyaVisited: could not cache the read history.', e);
        }
    }

    let read = loadRead();
    const readOf = id => (read.items && read.items[id]) || null;

    let readBusy = false;
    async function refreshRead(force) {
        if (readBusy) return false;
        if (!force && Date.now() - (read.ts || 0) < READ_REFRESH) return false;
        readBusy = true;
        try {
            const items = {};
            for (let page = 1; page <= READ_MAX_PAGES; page++) {
                const r = await fetch(
                    `/api/v1/me/history?page[number]=${page}&page[size]=${READ_PAGE_SIZE}`,
                    { credentials: 'same-origin', headers: { Accept: 'application/vnd.api+json' } });
                // Signed out, or the endpoint said no: keep whatever we had.
                if (!r.ok) return false;
                const body = await r.json();
                const rows = Array.isArray(body.data) ? body.data : [];
                for (const row of rows) {
                    const rel = row.relationships && row.relationships.gallery;
                    const id = rel && rel.data && String(rel.data.id);
                    if (!id) continue;
                    const at = row.attributes || {};
                    const when = Date.parse(at.viewed_at);
                    items[id] = {
                        v: Number.isFinite(when) ? when : Date.now(),
                        p: typeof at.page === 'number' ? at.page : null,
                        n: typeof at.pages === 'number' ? at.pages : null,
                    };
                }
                const total = body.meta && body.meta.page && body.meta.page.total;
                if (!rows.length || (total != null && page * READ_PAGE_SIZE >= total)) break;
            }
            read = { ts: Date.now(), items };
            saveRead();
            paint();
            return true;
        } catch (e) {
            console.warn('NiyaVisited: could not read the site history.', e);
            return false;
        } finally {
            readBusy = false;
        }
    }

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

        // Known only from the site's history: there is no remembered stamp to
        // compare, so the clock is all there is. No stamp is adopted either —
        // that belongs to a local visit, and there hasn't been one.
        if (!entry.local) {
            const moved = Date.parse(stamp);
            return Number.isFinite(moved) && moved > entry.t;
        }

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
        // The site's page count beats a relative time when there is one: "71/71"
        // says more than "3d", and nothing else on a listing will tell you.
        const done = entry.pages != null && entry.page != null && entry.page >= entry.pages;
        let label, tip;
        if (updated) {
            label = '⬆ NEW';
            tip = 'Updated since you looked — last seen ' + fullTime(entry.t);
        } else if (done) {
            label = '\u2713 ' + entry.pages;
            tip = 'Finished all ' + entry.pages + ' pages — ' + fullTime(entry.t);
        } else if (entry.page != null && entry.pages != null) {
            label = '\u{1F4D6} ' + entry.page + '/' + entry.pages;
            tip = 'Read to page ' + entry.page + ' of ' + entry.pages + ' — ' + fullTime(entry.t);
        } else {
            label = '\u{1F441} ' + relTime(entry.t);
            tip = 'Last viewed ' + fullTime(entry.t);
        }
        if (badge.textContent !== label) badge.textContent = label;
        if (badge.title !== tip) badge.title = tip;
        // A card the site has progress for gets its own class, so the colour can
        // differ from a plain "you opened this".
        const prog = entry.page != null && entry.pages != null;
        if (card.classList.contains('niya-read') !== prog) card.classList.toggle('niya-read', prog);
    }

    function clear(card) {
        if (card.classList.contains('niya-visited')) card.classList.remove('niya-visited');
        if (card.classList.contains('niya-updated')) card.classList.remove('niya-updated');
        if (card.classList.contains('niya-read')) card.classList.remove('niya-read');
        const badge = card.querySelector('.niya-badge');
        if (badge) badge.remove();
    }

    // One view of a gallery from both sources. `t` is the most recent sighting
    // either of them knows about, so "3d ago" never reads older than the truth.
    function mergedEntry(id) {
        const local = entryOf(store[id]);
        const site = readOf(id);
        if (!local && !site) return null;
        return {
            t: Math.max(local ? local.t : 0, site ? site.v : 0),
            u: local ? local.u : null,
            local: !!local,
            page: site ? site.p : null,
            pages: site ? site.n : null,
        };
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
            const entry = mergedEntry(id);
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
        GM_addValueChangeListener(READ_KEY, (name, oldValue, newValue) => {
            read = newValue || { ts: 0, items: {} };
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
        /* Progress the site knows about reads as fact, not as a guess. */
        .niya-read:not(.niya-updated) > figure .niya-badge {
            background: ${READ_BG};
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
    refreshRead(false);

    let pending = null;
    const main = document.querySelector('main') || document.body;
    new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; paint(); }, 200);
    }).observe(main, { childList: true, subtree: true });

    setInterval(() => { store = loadStore(); paint(); }, 60000);
})();
