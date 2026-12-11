// ==UserScript==
// @name         NiyaVisited
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      4.6.3
// @description  Highlight galleries you've already opened on Koakuma (koakuma.moe / koakuma.si), with a "last viewed" badge and an "updated since you looked" flag. Shows Koakuma's own read history and page progress as a badge of its own, which the site itself only shows on its History page. One shared history across both addresses.
// @author       xerance
// @match        *://koakuma.moe/*
// @match        *://koakuma.si/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @license      MIT
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js
// ==/UserScript==

(function () {
    'use strict';

    /*───────────────────────────────────────────────────────────────────────╗
    │  Settings — colours here, behaviour in the settings window (the 👁       │
    │  button, bottom right).                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    const HIGHLIGHT   = 'rgba(2, 129, 255, 0.22)';   // wash over a visited cover
    const VISIT_BG    = 'rgba(2, 129, 255, 0.88)';   // "you opened this" pill
    const DONE_FILTER = 'grayscale(1) brightness(0.45)'; // a finished cover
    const DONE_FADE   = '0.45';                      // and the text under it
    const BADGE_FG    = '#ffffff';                   // text color of the pills
    const UPDATE_BG   = 'rgba(255, 140, 0, 0.95)';   // the "updated" ring and badge
    const READ_BG     = 'rgba(32, 168, 96, 0.92)';   // "the site says you read it"
    const STORAGE_KEY = 'niya-visited';              // local visits
    const READ_KEY    = 'niya-visited-read';         // cache of the site's read history
    const CFG_KEY     = 'niya-visited-config';       // the options below

    const READ_REFRESH   = 6 * 3600e3; // re-read the site's history a few times a day
    const READ_PAGE_SIZE = 30;         // the API's own maximum
    const READ_MAX_PAGES = 40;         // 1200 entries; a stop, not an expectation

    /*───────────────────────────────────────────────────────────────────────╗
    │  Options                                                                 │
    │                                                                          │
    │  splitBadges — two badges instead of one. "Visited" is this script's own  │
    │    record of you opening a gallery page; "read" is Koakuma's record of    │
    │    you reading it, with your place in it. They are different facts and     │
    │    one can be true without the other, so the default is to show both.     │
    │  trackUpdates — flag a gallery whose own stamp has moved since you         │
    │    looked at it.                                                          │
    │  tint — the blue wash over a visited cover. The badge says the same        │
    │    thing, so this is only about how loud it is.                           │
    ╚───────────────────────────────────────────────────────────────────────*/
    const DEFAULT_CFG = { v: 2, splitBadges: true, trackUpdates: true,
                          tintVisited: true, fadeFinished: true, doneStamp: true,
                          coverRating: true, keepRatingLine: false };

    function normalizeCfg(raw) {
        const out = Object.assign({}, DEFAULT_CFG,
            (raw && typeof raw === 'object') ? raw : {});
        // Every option is on unless it was deliberately turned off, so a config
        // written by an older version simply gains the new ones switched on.
        // One switch, three names. v1's "tint" covered every visited card;
        // v2's "tintFinished" narrowed it to the finished ones; v3 greys them
        // out instead of washing them. Each time it is the same question —
        // should a gallery you are done with fade back? — so the answer is
        // carried forward rather than reset.
        const was = raw && typeof raw === 'object'
            ? (raw.tintFinished !== undefined ? raw.tintFinished : raw.tint)
            : undefined;
        if (typeof was === 'boolean' && (!raw || raw.fadeFinished === undefined)) {
            out.fadeFinished = was;
        }
        delete out.tint;
        delete out.tintFinished;
        // Same again for the visited mark, a ring in v3 and a wash either side
        // of it.
        const wasVisited = raw && typeof raw === 'object'
            ? (raw.tintVisited !== undefined ? raw.tintVisited : raw.ringVisited)
            : undefined;
        if (typeof wasVisited === 'boolean' && (!raw || raw.tintVisited === undefined)) {
            out.tintVisited = wasVisited;
        }
        delete out.ringVisited;
        out.v = 4;
        out.splitBadges   = out.splitBadges   !== false;
        out.trackUpdates  = out.trackUpdates  !== false;
        out.tintVisited   = out.tintVisited   !== false;
        out.doneStamp     = out.doneStamp     !== false;
        out.fadeFinished  = out.fadeFinished  !== false;
        out.coverRating   = out.coverRating   !== false;
        // The one option that is off unless asked for, rather than on unless
        // refused. Everything else here adds something; this one puts back a
        // line the stars have already said, so the default that does not
        // repeat itself is the quiet one.
        out.keepRatingLine = out.keepRatingLine === true;
        return out;
    }

    let cfg;
    try { cfg = normalizeCfg(GM_getValue(CFG_KEY, null)); }
    catch (e) { cfg = normalizeCfg(null); }

    function applyCfg() {
        const root = document.documentElement;
        root.classList.toggle('niya-no-tint', !cfg.tintVisited);
        root.classList.toggle('niya-no-stamp', !cfg.doneStamp);
        root.classList.toggle('niya-no-fade', !cfg.fadeFinished);
        // The class hides the site's own rating line. It is only right to hide
        // it while the stars are up on the cover saying the same thing.
        root.classList.toggle('niya-no-cover-rating', !cfg.coverRating);
        root.classList.toggle('niya-keep-rating-line', !!cfg.keepRatingLine);
    }

    function saveCfg() {
        try { GM_setValue(CFG_KEY, cfg); } catch (e) {
            console.warn('NiyaVisited: could not save settings.', e);
        }
        applyCfg();
        paint();
    }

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

    /*───────────────────────────────────────────────────────────────────────╗
    │  Progress, straight off the card                                         │
    │                                                                          │
    │  The site draws your place in a gallery onto the cover itself: a hairline │
    │  bar along the bottom, with a screen-reader label beside it —             │
    │                                                                          │
    │    <div class="absolute bottom-0 left-0 h-0.75 bg-accent w-[7%]">        │
    │        <span class="sr-only">Read 5 of 67 pages</span>                   │
    │    </div>                                                                │
    │                                                                          │
    │  which is the freshest source there is: it is on the page the moment you  │
    │  close the reader, while the cached history below can be hours behind.    │
    │  So the card wins on page numbers, and the cache is there for the one     │
    │  thing the card never says — WHEN you read it.                            │
    ╚───────────────────────────────────────────────────────────────────────*/
    const CARD_PROGRESS = /^Read\s+(\d+)\s+of\s+(\d+)\s+pages?$/i;

    function cardProgress(card) {
        for (const sr of card.querySelectorAll('figure .sr-only')) {
            const m = CARD_PROGRESS.exec((sr.textContent || '').replace(/\s+/g, ' ').trim());
            if (m) return { p: +m[1], n: +m[2] };
        }
        return null;
    }

    function isUpdated(id, card, entry) {
        if (!cfg.trackUpdates) return false;
        const stamp = cardStamp(card);
        if (!stamp) return false;
        if (entry.u) return stamp !== entry.u;
        // All we know is that the card says you have read some of it, with no
        // date from either side. Nothing to compare, so nothing is "new".
        if (!entry.t) return false;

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

    /*── your own rating ─────────────────────────────────────────────────────
     |  The site prints it on a card you have rated and on no other, as a line
     |  under the title: "You rated it 4.5", with the words themselves in an
     |  sr-only span so that stripping them leaves the number. The same shape
     |  as the "(you follow it)" note NiyaTags has to strip off a tag title.
     |
     |  So this costs nothing. The average rating is a different matter: it is
     |  not on the card at all, only on the gallery's own page, so putting that
     |  up here would mean a request per card — which is the queue this script
     |  does not have and is better for not having.
     ────────────────────────────────────────────────────────────────────────*/
    function cardRating(card) {
        const el = card.querySelector('[title="Your rating"]');
        if (!el) return null;
        let text = el.textContent || '';
        for (const sr of el.querySelectorAll('.sr-only')) {
            text = text.replace(sr.textContent, ' ');
        }
        const score = parseFloat(text.trim());
        return isFinite(score) && score > 0 ? Math.min(score, 5) : null;
    }

    // Under the tick when there is one, so the two read as one stack. With no
    // tick, in the middle of the cover where the tick would have been — the
    // same place, so there is one spot to look at rather than one per state.
    //
    // Not a corner. A corner looks free in the DOM and is not: the age mark and
    // the artist's name on these covers are painted into the image itself, so
    // nothing can be measured and which corner is clear changes with the art.
    // The middle has the same problem, except the stamp already answers it —
    // it steps aside on hover — and this borrows that answer.
    function markRating(card) {
        const score = cfg.coverRating ? cardRating(card) : null;
        let el = card.querySelector('.niya-stars');
        if (score == null) {
            if (el) el.remove();
            const empty = card.querySelector('.niya-rate-solo');
            if (empty) empty.remove();
            if (card.classList.contains('niya-rated')) card.classList.remove('niya-rated');
            return;
        }
        if (!card.classList.contains('niya-rated')) card.classList.add('niya-rated');
        if (!el) {
            el = document.createElement('span');
            el.className = 'niya-stars';
            el.appendChild(document.createElement('span')).className = 'niya-stars-on';
        }
        const stamp = card.querySelector('.niya-stamp');
        let solo = card.querySelector('.niya-rate-solo');
        // The tick's own stack wins whenever there is one, so the holder that
        // stands in for it goes away rather than sitting behind it.
        if (stamp && solo) { solo.remove(); solo = null; }
        if (!stamp && !solo) {
            const layer = overlayOf(card);
            if (!layer) return;
            solo = document.createElement('div');
            solo.className = 'niya-rate-solo';
            // The same two things a stamp puts above its stars, kept and
            // hidden. Centring the stars on their own put them higher than a
            // stamped card's, which is wrong in a grid where the eye expects
            // one line. Working the offset out in CSS would mean knowing the
            // tick's height, and that is a percentage of the cover; letting
            // the real elements hold the space is exact at any size.
            solo.innerHTML = TICK_SVG + '<span class="niya-stamp-n">&nbsp;</span>';
            layer.appendChild(solo);
        }
        const home = stamp || solo;
        if (!home) return;
        // Last child either way: inside the stamp that is the row under the
        // page count, and the stamp is a flex column, so nothing has to know
        // how tall the tick is.
        if (el.parentElement !== home || home.lastElementChild !== el) home.appendChild(el);
        const pct = (score / 5 * 100).toFixed(1) + '%';
        const on = el.firstElementChild;
        if (on && on.style.width !== pct) on.style.width = pct;
        const tip = 'You rated it ' + score;
        if (el.title !== tip) el.title = tip;
    }

    function mark(card, entry, updated) {
        if (!card.classList.contains('niya-visited')) card.classList.add('niya-visited');
        if (card.classList.contains('niya-updated') !== !!updated) {
            card.classList.toggle('niya-updated', !!updated);
        }

        const layer = overlayOf(card);
        if (!layer) return;
        // A card the site has progress for keeps its own class, as a hook.
        const prog = entry.page != null && entry.pages != null;
        if (card.classList.contains('niya-read') !== prog) card.classList.toggle('niya-read', prog);

        // Finished is the one state worth getting out of the way. Part way
        // through is not: that is a gallery you may well want to go back to,
        // so it keeps the plain visited highlight. An updated gallery is never
        // faded, however much of it you had read — new pages are the point.
        const done = prog && entry.page >= entry.pages && !updated;
        if (card.classList.contains('niya-done') !== done) card.classList.toggle('niya-done', done);

        let stamp = layer.querySelector(':scope > .niya-stamp');
        if (isStamped(entry, updated)) {
            if (!stamp) {
                stamp = document.createElement('div');
                stamp.className = 'niya-stamp';
                stamp.innerHTML = TICK_SVG + '<span class="niya-stamp-n"></span>';
                layer.appendChild(stamp);
            }
            const count = entry.pages + (entry.pages === 1 ? ' page' : ' pages');
            const n = stamp.querySelector('.niya-stamp-n');
            if (n && n.textContent !== count) n.textContent = count;
            const tip = readPill(entry).tip;
            if (stamp.title !== tip) stamp.title = tip;
        } else if (stamp) {
            stamp.remove();
        }

        let box = layer.querySelector(':scope > .niya-badges');
        if (!box) {
            box = document.createElement('div');
            box.className = 'niya-badges';
            layer.appendChild(box);
        }

        // Reconcile against what is already there, writing only on a real
        // change, so the observer that calls this cannot feed itself.
        const want = pillsFor(entry, updated);
        while (box.children.length > want.length) box.lastElementChild.remove();
        while (box.children.length < want.length) box.appendChild(document.createElement('div'));
        want.forEach((pill, i) => {
            const el = box.children[i];
            const cls = 'niya-badge niya-badge-' + pill.kind;
            if (el.className !== cls) el.className = cls;
            if (el.textContent !== pill.label) el.textContent = pill.label;
            if (el.title !== pill.tip) el.title = pill.tip;
        });
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  What the pills say                                                      │
    │                                                                          │
    │  Two sources, two facts. "Visited" is ours: you opened the gallery's      │
    │  page. "Read" is the site's: you went through it in the reader, and how   │
    │  far you got. Either can be true on its own — a gallery read on your      │
    │  phone was never opened in this browser, and most of what you browse you  │
    │  never read — so by default each gets a pill of its own.                  │
    │                                                                          │
    │  Merged is the one-pill behaviour of 4.0, where the site's page count     │
    │  wins when there is one, because "14/71" says more than "3d".             │
    ╚───────────────────────────────────────────────────────────────────────*/
    function readPill(entry) {
        // The card gives numbers without a date, so say "Read all 67 pages"
        // rather than inventing a time for it.
        const when = entry.tSite ? ' — ' + fullTime(entry.tSite) : '';
        const done = entry.pages != null && entry.page != null && entry.page >= entry.pages;
        if (done) {
            return { kind: 'read', label: '✓ ' + entry.pages,
                     tip: 'Read all ' + entry.pages +
                          (entry.pages === 1 ? ' page' : ' pages') + when };
        }
        if (entry.page != null && entry.pages != null) {
            return { kind: 'read', label: '\u{1F4D6} ' + entry.page + '/' + entry.pages,
                     tip: 'Read to page ' + entry.page + ' of ' + entry.pages + when };
        }
        // In the site's history, with no place recorded in it.
        return { kind: 'read', label: '\u{1F4D6} ' + relTime(entry.tSite),
                 tip: 'Read on the site' + when };
    }
    const seenPill = entry => ({
        kind: 'seen', label: '\u{1F441} ' + relTime(entry.tLocal),
        tip: 'You opened this — ' + fullTime(entry.tLocal),
    });

    const newPill = entry => ({
        kind: 'new', label: '⬆ NEW',
        tip: 'Updated since you looked — last seen ' + fullTime(entry.t),
    });

    // Finished, and the big tick in the middle of the cover is saying so. The
    // corner pill would only repeat it, so it stands down.
    function isStamped(entry, updated) {
        return cfg.doneStamp && !updated && entry.page != null && entry.pages != null
            && entry.page >= entry.pages;
    }

    // A disc rather than a bare glyph: on a greyed cover a filled shape reads
    // from across the page, where a thin tick would not.
    const TICK_SVG =
        '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<circle cx="12" cy="12" r="11" fill="' + READ_BG + '"/>' +
        '<path d="M6.8 12.4l3.6 3.6L17.2 9" fill="none" stroke="#fff" stroke-width="2.6" ' +
        'stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function pillsFor(entry, updated) {
        const hasProgress = entry.page != null && entry.pages != null;
        const stamped = isStamped(entry, updated);

        if (!cfg.splitBadges) {
            if (updated) return [newPill(entry)];
            if (stamped) return [];
            if (entry.site && hasProgress) return [readPill(entry)];
            return [{ kind: 'seen', label: '\u{1F441} ' + relTime(entry.t),
                      tip: 'Last viewed ' + fullTime(entry.t) }];
        }

        const out = [];
        // "Updated" stands in for the visit pill: it is that same fact plus
        // news, and its tooltip carries the time the visit pill would show.
        if (updated) out.push(newPill(entry));
        else if (entry.local) out.push(seenPill(entry));
        if (entry.site && !stamped) out.push(readPill(entry));
        return out;
    }
    function clear(card) {
        if (card.classList.contains('niya-visited')) card.classList.remove('niya-visited');
        if (card.classList.contains('niya-updated')) card.classList.remove('niya-updated');
        if (card.classList.contains('niya-read')) card.classList.remove('niya-read');
        if (card.classList.contains('niya-done')) card.classList.remove('niya-done');
        const box = card.querySelector('.niya-badges');
        if (box) box.remove();
        const stamp = card.querySelector('.niya-stamp');
        if (stamp) stamp.remove();
    }

    // One view of a gallery from both sources, with each source's own time kept
    // as well as the newer of the two, so a split pill can date itself honestly.
    function mergedEntry(id, onCard) {
        const local = entryOf(store[id]);
        const site = readOf(id);
        if (!local && !site && !onCard) return null;
        const tLocal = (local && local.t) || 0;
        const tSite = (site && site.v) || 0;
        return {
            t: Math.max(tLocal, tSite),
            tLocal: tLocal || null,
            // Null when the card is all we have: the numbers are current, the
            // date is not ours to guess.
            tSite: tSite || null,
            u: local ? local.u : null,
            local: !!local,
            site: !!site || !!onCard,
            page: onCard ? onCard.p : (site ? site.p : null),
            pages: onCard ? onCard.n : (site ? site.n : null),
        };
    }
    let chasedDates = false;

    function paint() {
        if (isReader()) return;
        let undated = false;
        // One card at a time, not one link at a time: every card holds two /g/
        // links (cover and title), and the home page repeats a gallery across
        // several carousels.
        for (const card of document.querySelectorAll(CARD)) {
            const link = card.querySelector('a[href*="/g/"]');
            const id = idFromHref(link && link.getAttribute('href'));
            const onCard = id ? cardProgress(card) : null;
            const entry = id ? mergedEntry(id, onCard) : null;
            if (entry) {
                if (onCard && !entry.tSite) undated = true;
                mark(card, entry, isUpdated(id, card, entry));
            } else {
                clear(card);
            }
            // You can rate a gallery you never opened, so this runs for every
            // card rather than only the visited ones — and after mark/clear,
            // either of which may have just rebuilt the stamp it sits in.
            markRating(card);
        }

        // Something on this page has been read since the history was last
        // cached. The pills are already right — the card said so — but the
        // date behind them is missing, so fetch it once and let the repaint
        // that follows fill the tooltips in.
        if (undated && !chasedDates) { chasedDates = true; refreshRead(true); }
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
    │                                                                          │
    │  Only the left and middle buttons open anything. The back and forward     │
    │  buttons on a mouse (button 3 and 4) also fire "auxclick", at whatever    │
    │  the pointer happens to be over — so going back while the cursor rests    │
    │  on a card used to record that card as visited. They are navigation, not  │
    │  a click on the page, and are ignored here along with the right button.   │
    ╚───────────────────────────────────────────────────────────────────────*/
    function markFromEvent(e) {
        if (e.button !== 0 && e.button !== 1) return;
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
        GM_addValueChangeListener(CFG_KEY, (name, oldValue, newValue, remote) => {
            if (!remote) return;   // our own write already painted
            cfg = normalizeCfg(newValue);
            applyCfg();
            paint();
        });
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Settings window                                                         │
    │                                                                          │
    │  Opened from the 👁 button, which sits above NiyaTags' own button rather  │
    │  than on top of it when both scripts are installed.                      │
    ╚───────────────────────────────────────────────────────────────────────*/
    function dropKey(key) {
        try {
            if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
            else GM_setValue(key, undefined);
        } catch (e) { /* nothing worth saying */ }
    }

    const OPT_TEXT = {
        splitBadges: ['Show visited and read as separate badges',
            'Off: one badge, with the site’s page count winning when it has one.'],
        trackUpdates: ['Flag a gallery that changed since you looked',
            'Compares the date on the card against the one it had when you opened it.'],
        tintVisited: ['Tint the cover of a gallery you have opened',
            'A blue wash, until you have read the whole thing.'],
        doneStamp: ['Stamp a finished gallery with a tick',
            'A large tick in the middle of the cover, which the corner pill ' +
            'then stands down for. It steps aside while you hover.'],
        coverRating: ['Show your own rating on the cover',
            'Stars under the tick, on a gallery you have rated. The site ' +
            'already prints the rating as a line of text under the title; this ' +
            'moves it onto the cover, where the rest of what you did with a ' +
            'gallery is. Nothing is fetched — the number is on the card either ' +
            'way.'],
        keepRatingLine: ['Keep the site’s rating line under the title too',
            'Off: with the stars on the cover, the line underneath only says ' +
            'the same number again. On: you get both. Nothing happens either ' +
            'way unless the option above is on — with the stars off, the ' +
            'site’s line is all there is and it always shows.'],
        fadeFinished: ['Grey out a gallery you have finished',
            'Colour drained from the cover and the text under it, so what you ' +
            'are done with drops out of the way. Hover to see it properly. One ' +
            'that has changed since stays bright.'],
    };

    function openSettings() {
        if (document.querySelector('.niyav-overlay')) return;

        const overlay = document.createElement('div');
        overlay.className = 'niyav-overlay';
        overlay.innerHTML =
            '<div class="niyav-win" role="dialog" aria-label="NiyaVisited settings">' +
                '<header class="niyav-head">' +
                    '<strong>NiyaVisited</strong>' +
                    '<button type="button" class="niyav-x" aria-label="Close">✕</button>' +
                '</header>' +
                '<div class="niyav-status"></div>' +
                '<div class="niyav-body">' +
                    '<section class="niyav-sec niyav-opts"></section>' +
                    '<section class="niyav-sec">' +
                        '<h4>What a badge means</h4>' +
                        '<div class="niyav-legend"></div>' +
                    '</section>' +
                '</div>' +
                '<footer class="niyav-foot">' +
                    '<button type="button" class="niyav-sync">Re-read the site’s history</button>' +
                    '<button type="button" class="niyav-forget">Forget local visits…</button>' +
                '</footer>' +
            '</div>';
        document.body.appendChild(overlay);

        const $ = sel => overlay.querySelector(sel);
        const close = () => overlay.remove();
        $('.niyav-x').addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        const setStatus = msg => { $('.niyav-status').textContent = msg || ''; };

        /*── the options ──*/
        const opts = $('.niyav-opts');
        for (const [key, [title, hint]] of Object.entries(OPT_TEXT)) {
            const label = document.createElement('label');
            label.className = 'niyav-opt';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = !!cfg[key];
            box.addEventListener('change', () => { cfg[key] = box.checked; saveCfg(); });
            label.appendChild(box);
            label.appendChild(document.createTextNode(' ' + title));
            opts.appendChild(label);
            const note = document.createElement('p');
            note.className = 'niyav-hint';
            note.textContent = hint;
            opts.appendChild(note);
        }

        /*── the legend: the real pills, so the colours are the colours ──*/
        const legend = $('.niyav-legend');
        const rows = [
            ['seen', '\u{1F441} 3d', 'You opened this gallery’s page three days ago.'],
            ['read', '\u{1F4D6} 14/71', 'Koakuma says you read to page 14 of 71 — on any device.'],
            ['read', '✓ 71', 'Koakuma says you read all 71 pages.'],
            ['new', '⬆ NEW', 'The gallery itself has changed since you looked.'],
        ];
        for (const [kind, label, text] of rows) {
            const row = document.createElement('div');
            row.className = 'niyav-key';
            const pill = document.createElement('div');
            pill.className = 'niya-badge niya-badge-' + kind;
            pill.textContent = label;
            row.appendChild(pill);
            row.appendChild(document.createTextNode(text));
            legend.appendChild(row);
        }
        const count = Object.keys(read.items || {}).length;
        setStatus(count
            ? 'The site has a reading record for ' + count +
              (count === 1 ? ' gallery.' : ' galleries.')
            : 'The site has no reading record yet — it only counts the reader.');

        /*── footer ──*/
        $('.niyav-sync').addEventListener('click', async () => {
            setStatus('Reading the site’s history…');
            const ok = await refreshRead(true);
            const n = Object.keys(read.items || {}).length;
            setStatus(ok
                ? 'Read ' + n + (n === 1 ? ' entry' : ' entries') + ' from the site.'
                : 'Could not read it — are you signed in on this address?');
        });

        $('.niyav-forget').addEventListener('click', () => {
            if (!confirm(
                'Forget every gallery this script has recorded you opening?\n\n' +
                'Koakuma’s own history is NOT touched: anything you actually read ' +
                'stays, and its green badges come back on the next refresh. Only this ' +
                'script’s local "you opened it" record goes.\n\n' +
                'Your tag groups are a separate script and are not touched.')) return;
            dropKey(STORAGE_KEY);
            store = {};
            paint();
            setStatus('Local visits forgotten.');
        });
    }


    /*── where the button lives ──────────────────────────────────────────────
     |  The site's tab strip: the underlined, sideways-scrolling row of links
     |  under the header. It reads "All / Koharu / Sukebe / Koakuma" on the home
     |  page and on Browse, "Overview …" on a gallery, "Display …" in settings —
     |  different links every time, but always there, which is what makes it a
     |  better home for a settings button than a corner of the viewport.
     |
     |  The main nav is also a scrolling <ul> of links, so the underline is part
     |  of the test rather than decoration: it is the one thing the strip has
     |  and the nav above it does not.
     ──────────────────────────────────────────────────────────────────────────*/
    function tabRow() {
        for (const u of document.querySelectorAll('ul')) {
            const cls = (u.className || '').toString();
            if (/overflow-x-auto/.test(cls) && /border-b/.test(cls)
                && u.querySelector(':scope > li > a')) return u;
        }
        return null;
    }

    // One slot, shared with the other Niya script. Neither knows whether the
    // other is installed, so whichever runs first builds it and the second
    // finds it. Their buttons carry a CSS `order`, so they sit in the same
    // order however the two happen to load.
    function toolSlot() {
        const row = tabRow();
        if (!row) return null;
        let slot = row.querySelector(':scope > li.niya-tools');
        if (!slot) {
            slot = document.createElement('li');
            slot.className = 'niya-tools';
            row.appendChild(slot);
        }
        return slot;
    }

    function mountButton() {
        if (isReader()) return;   // nothing to set over a page you are reading
        let btn = document.querySelector('.niyav-open');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'niyav-open';
            btn.textContent = '\u{1F441}';
            btn.title = 'NiyaVisited settings';
            btn.style.order = '1';   // before NiyaTags' label
            btn.addEventListener('click', openSettings);
        }

        // Re-checked on every call, not just the first: the home page rebuilds
        // its strip as the carousel moves, which throws the button away. The
        // corner is the fallback for any page that has no strip at all.
        const slot = toolSlot();
        if (slot) {
            btn.classList.add('niyav-open-inline');
            if (btn.parentElement !== slot) slot.appendChild(btn);
        } else {
            btn.classList.remove('niyav-open-inline');
            if (btn.parentElement !== document.body) document.body.appendChild(btn);
        }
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
            pointer-events: none;
        }
        /* Opened, and still worth going back to: the blue wash. Part way
           through counts as this. */
        html:not(.niya-no-tint) article.niya-visited:not(.niya-done):not(.niya-updated) figure::after {
            background: ${HIGHLIGHT};
        }
        /* Finished: the colour goes. In a grid of cover art colour is the
           loudest channel there is, so draining it from what you are done with
           does more than any mark could do to what you are not — and it is the
           whole card, because a greyed cover over a bright title still reads as
           half untouched. Hover brings it back. */
        html:not(.niya-no-fade) article.niya-done:not(.niya-updated) > figure img {
            filter: ${DONE_FILTER};
            transition: filter 0.15s ease;
        }
        html:not(.niya-no-fade) article.niya-done:not(.niya-updated) > :not(figure) {
            opacity: ${DONE_FADE};
            transition: opacity 0.15s ease;
        }
        html:not(.niya-no-fade) article.niya-done:not(.niya-updated):hover > figure img {
            filter: none;
        }
        html:not(.niya-no-fade) article.niya-done:not(.niya-updated):hover > :not(figure) {
            opacity: 1;
        }
        /* An updated gallery is news, not history — however much of it you had
           read, it is ringed rather than faded. */
        article.niya-visited.niya-updated figure::after {
            background: none;
            box-shadow: inset 0 0 0 2px ${UPDATE_BG};
        }

        /* The finished stamp: one mark big enough to read across a whole grid
           at a glance, rather than a pill you have to go looking for. It is an
           SVG so it scales with the cover instead of being one fixed size for
           a thumbnail and a full-width card alike, and it steps aside on hover
           so it is never in the way of the art underneath. */
        .niya-stamp, .niya-rate-solo {
            position: absolute;
            inset: 0;
            z-index: 2;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 5px;
            pointer-events: none;
            transition: opacity 0.15s ease;
        }
        .niya-stamp svg, .niya-rate-solo svg {
            width: 34%;
            min-width: 30px;
            max-width: 76px;
            height: auto;
            filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.55));
        }
        .niya-stamp-n {
            font: 700 11px/1 system-ui, sans-serif;
            color: #fff;
            text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
        }
        article:hover .niya-stamp, article:hover .niya-rate-solo { opacity: 0; }

        /* Two rows of the same five stars, the gold one clipped to the score,
           which is the only way to draw half a star without an image or a
           glyph that half the fonts do not have. */
        .niya-stars {
            position: relative;
            display: inline-block;
            flex: none;
            /* Bigger than the page count above it, not matched to it: the
               count is a detail you read if you care, the score is the thing
               worth seeing from across a grid. A fixed size, unlike the tick,
               which scales at 34% of the cover — percentages mean the
               container's width for a width and the parent's size for a
               font-size, so the same trick does not carry over here. */
            font: 20px/1 system-ui, sans-serif;
            letter-spacing: 2px;
            /* The empty stars have to survive whatever the cover is: at 0.32
               white they disappeared into pale artwork, and "two and a half"
               with nothing behind it does not say out of how many. Brighter,
               and both halves get a hard dark outline so the shape holds on
               light art as well as dark. The tick's own stack never needed
               this because a finished cover is greyed out under it. */
            color: rgba(255, 255, 255, 0.72);
            text-shadow: 0 0 2px rgba(0, 0, 0, 0.95), 0 1px 3px rgba(0, 0, 0, 0.75);
            pointer-events: none;
        }
        .niya-stars::before { content: '★★★★★'; }
        .niya-stars-on {
            position: absolute;
            left: 0;
            top: 0;
            overflow: hidden;
            white-space: nowrap;
            color: #f5c518;
        }
        .niya-stars-on::before { content: '★★★★★'; }
        /* No tick to sit under: the corner nothing else is using. */
        /* A rated gallery you have not finished has no tick and no page count,
           but still holds the space for both, so its stars land on the same
           line as a stamped card's. visibility rather than display: these have
           to take up room, which is the entire reason they are here. */
        .niya-rate-solo > svg,
        .niya-rate-solo > .niya-stamp-n { visibility: hidden; }
        /* Moved onto the cover, so the site's own line would only repeat it —
           unless you would rather have both, which is what the second class is
           for. With the stars off entirely the line is all there is, so the
           first class alone brings it back. */
        html:not(.niya-no-cover-rating):not(.niya-keep-rating-line)
        article[data-gallery-card] [title="Your rating"] {
            display: none;
        }
        .niya-layer {
            position: absolute;
            inset: 0;
            pointer-events: none;
        }
        .niya-badges {
            position: absolute;
            right: 6px;
            top: 6px;           /* the flag sits top-left, the site's read-progress
                                   bar along the bottom, and NiyaTags puts its chip
                                   strip there too — this corner is the free one */
            z-index: 2;
            display: flex;
            flex-direction: column;
            align-items: flex-end;
            gap: 3px;
            pointer-events: none;
        }
        .niya-badge {
            padding: 3px 6px;
            border-radius: 4px;
            background: ${VISIT_BG};
            color: ${BADGE_FG};
            font: 600 11px/1 system-ui, sans-serif;
            white-space: nowrap;
        }
        /* What the site knows, it knows as fact rather than as our guess. */
        .niya-badge-read { background: ${READ_BG}; }
        .niya-badge-new {
            background: ${UPDATE_BG};
            color: #111;
            font-weight: 800;
        }

        /*── settings ──*/
        .niyav-open {
            position: fixed; right: 16px; bottom: 120px; z-index: 99998;
            width: 40px; height: 40px; border-radius: 50%; cursor: pointer;
            border: 1px solid #3a3a42; background: #1b1b1f; color: #eee; font-size: 17px;
        }
        .niyav-open-inline {
            position: static; width: auto; height: auto; border-radius: 6px;
            padding: 2px 9px; margin: 0; font-size: 16px; line-height: 1.5;
            border: 1px solid #4a4a56; background: #24242b; color: #eee;
            opacity: 1;
        }
        .niyav-open-inline:hover { background: #32323c; border-color: #6a6a7a; }
        /* Pushed to the far end of the strip by the auto margin, which is the
           only thing here that depends on the row being a flex container. */
        .niya-tools {
            margin-left: auto; display: flex; align-items: center;
            gap: 5px; padding-left: 14px; flex: none;
        }
        .niyav-overlay {
            position: fixed; inset: 0; z-index: 99999;
            background: rgba(0,0,0,0.55); display: flex;
            align-items: center; justify-content: center;
        }
        .niyav-win {
            width: min(520px, 94vw); max-height: 88vh; display: flex; flex-direction: column;
            background: #17171b; color: #e8e8ea; border: 1px solid #3a3a42;
            border-radius: 10px; font: 400 14px/1.45 system-ui, sans-serif;
        }
        .niyav-head, .niyav-foot {
            display: flex; align-items: center; justify-content: space-between;
            padding: 10px 14px; border-bottom: 1px solid #2a2a31;
        }
        .niyav-foot { border-bottom: 0; border-top: 1px solid #2a2a31; }
        .niyav-x { background: none; border: 0; color: inherit; cursor: pointer; font-size: 15px; }
        .niyav-status { padding: 0 14px; color: #ffcc77; font-size: 12px; min-height: 16px; }
        .niyav-body { overflow: auto; padding: 10px 14px; display: flex;
                      flex-direction: column; gap: 16px; }
        .niyav-sec h4 { margin: 0 0 6px; font-size: 13px; text-transform: uppercase; color: #9a9aa5; }
        .niyav-opt { display: block; margin: 5px 0; }
        .niyav-hint { margin: 2px 0 0 22px; font-size: 12px; color: #9a9aa5; }
        .niyav-key { display: flex; align-items: center; gap: 8px; margin: 5px 0; font-size: 13px; }
        .niyav-foot button {
            background: none; border: 1px solid #3a3a42; color: inherit;
            border-radius: 5px; padding: 4px 8px; cursor: pointer;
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
    applyCfg();
    recordVisit();
    paint();
    mountButton();
    refreshRead(false);

    let pending = null;
    const main = document.querySelector('main') || document.body;
    new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => { pending = null; paint(); mountButton(); }, 200);
    }).observe(main, { childList: true, subtree: true });

    setInterval(() => { store = loadStore(); paint(); }, 60000);
})();
