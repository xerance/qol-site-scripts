// ==UserScript==
// @name         NiyaTags
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      3.1.0
// @description  Your own "My Tags" for Koakuma (koakuma.moe / koakuma.si) — group tags into any number of highlight/warn groups, each with its own color; matching galleries get colored chips + a ring. Settings window and on-page tagging included.
// @author       xerance
// @match        *://koakuma.moe/*
// @match        *://koakuma.si/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @license      MIT
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-tags.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-tags.user.js
// ==/UserScript==

(function () {
    'use strict';

    /*───────────────────────────────────────────────────────────────────────╗
    │  Where tags come from on Koakuma                                         │
    │                                                                          │
    │  Three sources, cheapest first:                                          │
    │                                                                          │
    │   1. A gallery's own page lists every tag in the DOM. Free, complete,     │
    │      and it happens whenever you open something.                         │
    │   2. Listing cards carry tags too — but only if you've set                │
    │      Settings › Display › Gallery cards › Tags to "Up to 4" or "Up to 8".  │
    │      Partial by design, so it's a hint, never a cached answer.            │
    │   3. The official API, /api/v1/galleries/{id}?include=tags. This is the    │
    │      only way to fill in cards you haven't opened — and per the API docs   │
    │      it returns no tags at all without an API key ("Verified members       │
    │      create keys in Settings › API keys"). Paste one into the settings     │
    │      window and the script uses it.                                       │
    │                                                                          │
    │  The old 5-requests-per-window ceiling is gone: a key buys 240 requests    │
    │  a minute, so there's no elaborate scheduler here any more — just a small   │
    │  queue that does what's on screen first.                                  │
    ╚───────────────────────────────────────────────────────────────────────*/

    const API      = '/api/v1';
    const CARD     = 'article[data-gallery-card]';
    const CFG_KEY   = 'niya-tags-config'; // { groups:[...], opts:{...}, apiKey }
    const CACHE_KEY = 'niya-tags-cache';  // { [galleryId]: { tags:[label], ts } }

    const CACHE_TTL      = 30 * 864e5; // re-check a gallery's tags monthly
    const RETRY_COOLDOWN = 60000;      // ms before re-trying a lookup that failed
    const CONCURRENCY    = 3;          // parallel lookups; the limit is 240/min

    const PALETTE = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c',
                     '#3498db', '#9b59b6', '#e84393', '#95a5a6'];

    // Namespace short forms, for the optional prefix on chips.
    const NS_SHORT = {
        female: 'f', male: 'm', mixed: 'mix', other: 'o', artist: 'a', circle: 'circ',
        parody: 'p', character: 'char', language: 'l', uploader: 'u', category: 'cat',
        magazine: 'mag', cosplayer: 'cos', tag: 't',
    };

    /*───────────────────────────────────────────────────────────────────────╗
    │  Config                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    const DEFAULT_CFG = {
        groups: [],                     // { id, kind:'highlight'|'warn', name, color, tags[] }
        opts: { visibleFirst: true, nsPrefix: false },
        apiKey: '',
    };

    // Settings from storage, whatever shape they're in. v2 wrote `kind: 'hi'`
    // for a highlight group; anything that isn't a warn group is a highlight
    // one, so coerce it — otherwise an old group keeps matching and colouring
    // cards while the settings window, which knows only the two names below,
    // never lists it and you can't reach it to change or delete it.
    function normalize(raw) {
        const out = Object.assign({}, DEFAULT_CFG, raw || {});
        out.opts = Object.assign({}, DEFAULT_CFG.opts, out.opts || {});
        out.groups = (Array.isArray(out.groups) ? out.groups : [])
            .filter(g => g && typeof g === 'object')
            .map(g => Object.assign({}, g, {
                id: g.id || 'g' + Math.random().toString(36).slice(2, 10),
                kind: g.kind === 'warn' ? 'warn' : 'highlight',
                name: g.name || 'Unnamed group',
                color: g.color || PALETTE[0],
                tags: Array.isArray(g.tags) ? g.tags : [],
            }));
        return out;
    }

    function loadCfg() {
        let raw;
        try { raw = GM_getValue(CFG_KEY, null); } catch (e) { raw = null; }
        return normalize(raw);
    }

    function saveCfg() {
        try { GM_setValue(CFG_KEY, cfg); } catch (e) {
            console.warn('NiyaTags: could not save settings.', e);
        }
        rebuildIndex();
        paint();
        if (modalRefresh) modalRefresh();
    }

    let cfg = loadCfg();

    /*───────────────────────────────────────────────────────────────────────╗
    │  Cache                                                                   │
    ╚───────────────────────────────────────────────────────────────────────*/
    function loadCache() {
        try { return GM_getValue(CACHE_KEY, {}) || {}; } catch (e) { return {}; }
    }
    function saveCache() {
        try { GM_setValue(CACHE_KEY, cache); } catch (e) {
            console.warn('NiyaTags: could not save cache.', e);
        }
    }
    let cache = loadCache();

    // `src` says how complete this is. A gallery's own page lists every tag;
    // the API hands back only what your "Gallery cards" setting allows, which
    // is why an API answer must never overwrite a page one.
    function remember(id, tags, src) {
        const prev = cache[id];
        if (prev && prev.src === 'page' && src !== 'page') return;
        cache[id] = { tags, ts: Date.now(), src: src || 'api' };
        saveCache();
    }
    function cached(id) {
        const hit = cache[id];
        if (!hit) return null;
        if (Date.now() - hit.ts > CACHE_TTL) return null;
        return hit.tags;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Matching                                                                │
    │                                                                          │
    │  A group entry is either "female:lolicon" (that exact tag) or "lolicon"   │
    │  (that name in any namespace). Both forms are indexed up front so a card   │
    │  match is a couple of map lookups, not a scan of every group.             │
    ╚───────────────────────────────────────────────────────────────────────*/
    let exact = new Map();  // "female:lolicon" -> [groupId...]
    let bare = new Map();   // "lolicon"        -> [groupId...]

    function rebuildIndex() {
        exact = new Map();
        bare = new Map();
        for (const g of cfg.groups) {
            for (const t of g.tags || []) {
                const key = String(t).toLowerCase().trim();
                if (!key) continue;
                const map = key.includes(':') ? exact : bare;
                if (!map.has(key)) map.set(key, []);
                map.get(key).push(g.id);
            }
        }
    }
    rebuildIndex();

    const groupById = id => cfg.groups.find(g => g.id === id) || null;

    // Warn groups outrank highlight groups; within a kind, higher in the list wins.
    function precedence(g) {
        return (g.kind === 'warn' ? 0 : 1) * 1000 + cfg.groups.indexOf(g);
    }

    // Which of a gallery's tags belong to a group of yours, and to which.
    function matchesFor(tags) {
        const hits = [];
        for (const label of tags || []) {
            const low = String(label).toLowerCase();
            const name = low.includes(':') ? low.slice(low.indexOf(':') + 1) : low;
            const ids = (exact.get(low) || []).concat(bare.get(name) || []);
            for (const id of new Set(ids)) {
                const g = groupById(id);
                if (g) hits.push({ label, group: g });
            }
        }
        return hits;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Reading tags out of the page                                            │
    │                                                                          │
    │  Every tag chip the site renders carries its id in data-tag and its full   │
    │  "namespace:name" in the anchor's title — on a gallery page and on a card  │
    │  alike. That's the whole parser.                                         │
    ╚───────────────────────────────────────────────────────────────────────*/
    function tagsIn(root) {
        const out = [];
        for (const a of root.querySelectorAll('a[href^="/tags/"][title]')) {
            // Only a real tag link: /tags/{id}, titled "namespace:name". The nav's
            // /tags, /tags/tracker and friends have neither.
            if (!/^\/tags\/\d+$/.test(a.getAttribute('href') || '')) continue;
            const label = (a.getAttribute('title') || '').trim().toLowerCase();
            if (label.includes(':')) out.push(label);
        }
        return out;
    }

    const idFromHref = href => {
        const m = (href || '').match(/\/g\/(\d+)/);
        return m ? m[1] : null;
    };
    const idOfCard = card => {
        const a = card.querySelector('a[href*="/g/"]');
        return idFromHref(a && a.getAttribute('href'));
    };
    const pageGalleryId = () => {
        const m = location.pathname.match(/^\/g\/(\d+)/);
        return m ? m[1] : null;
    };

    /*───────────────────────────────────────────────────────────────────────╗
    │  Looking tags up through the API                                         │
    ╚───────────────────────────────────────────────────────────────────────*/
    const failedAt = new Map(); // galleryId -> when its last lookup failed
    const queue = [];
    let running = 0;
    let apiTrouble = '';        // last thing the API complained about, for settings

    function apiHeaders() {
        const h = { 'Accept': 'application/vnd.api+json' };
        if (cfg.apiKey) h['Authorization'] = 'Bearer ' + cfg.apiKey.trim();
        return h;
    }

    async function fetchTags(id) {
        const r = await fetch(`${API}/galleries/${id}?include=tags`, {
            headers: apiHeaders(),
            credentials: 'omit', // the key is the credential; don't ride on the session
        });
        if (r.status === 401) { apiTrouble = 'The API key was rejected (401).'; return null; }
        if (r.status === 403) { apiTrouble = 'The API key lacks the read scope (403).'; return null; }
        if (r.status === 429) { apiTrouble = 'Rate limited (429) — backing off.'; return null; }
        if (!r.ok) { apiTrouble = 'The API answered ' + r.status + '.'; return null; }

        const body = await r.json();
        const inc = Array.isArray(body.included) ? body.included : [];
        const tags = inc
            .filter(x => x.type === 'tags' && x.attributes)
            .map(x => (x.attributes.namespace ? x.attributes.namespace + ':' : '') +
                      x.attributes.name)
            .map(s => s.toLowerCase());

        if (!tags.length) {
            apiTrouble = cfg.apiKey
                ? 'The API returned no tags. Check Settings › Display › Gallery cards › Tags.'
                : 'No API key set — the API returns no tags without one.';
            return null;
        }
        apiTrouble = '';
        return tags;
    }

    function pump() {
        while (running < CONCURRENCY && queue.length) {
            // On-screen cards first, so what you're looking at fills in first.
            if (cfg.opts.visibleFirst) {
                queue.sort((a, b) => (onScreen(b.card) ? 1 : 0) - (onScreen(a.card) ? 1 : 0));
            }
            const job = queue.shift();
            if (cached(job.id)) continue;
            running++;
            fetchTags(job.id)
                .then(tags => { if (tags) { remember(job.id, tags, 'api'); paint(); }
                                else failedAt.set(job.id, Date.now()); })
                .catch(() => failedAt.set(job.id, Date.now()))
                .finally(() => { running--; pump(); });
        }
    }

    function onScreen(el) {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.bottom > 0 && r.top < innerHeight;
    }

    function request(id, card) {
        // Without a key the API answers with no tags at all, so a listing would
        // fire off one pointless request per card — 48 of them a page, against
        // an anonymous ceiling of 120 a minute that your own browsing shares.
        if (!cfg.apiKey) return;
        if (cached(id)) return;
        if (queue.some(j => j.id === id)) return;
        const failed = failedAt.get(id);
        if (failed && Date.now() - failed < RETRY_COOLDOWN) return;
        queue.push({ id, card });
        pump();
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Painting the cards                                                      │
    │                                                                          │
    │  Chips go along the bottom of the cover, inside the overlay layer the      │
    │  site already keeps there. The ring is the highest-precedence group's      │
    │  color. Writes only happen on a real change.                             │
    ╚───────────────────────────────────────────────────────────────────────*/
    function overlayOf(card) {
        const fig = card.querySelector('figure');
        if (!fig) return null;
        return fig.querySelector(':scope > div.absolute') || fig;
    }

    function chipLabel(label) {
        const i = label.indexOf(':');
        const ns = i < 0 ? '' : label.slice(0, i);
        const name = i < 0 ? label : label.slice(i + 1);
        if (!cfg.opts.nsPrefix || !ns) return name;
        return (NS_SHORT[ns] || ns[0]) + ':' + name;
    }

    function dressCard(card, tags) {
        const hits = matchesFor(tags);
        if (!hits.length) { undressCard(card); return; }

        // One chip per tag, strongest group first.
        hits.sort((a, b) => precedence(a.group) - precedence(b.group));
        const top = hits[0].group;

        card.classList.add('niyat-hit');
        const layer = overlayOf(card);
        if (!layer) return;

        let ring = layer.querySelector(':scope > .niyat-ring');
        if (!ring) {
            ring = document.createElement('div');
            ring.className = 'niyat-ring';
            layer.appendChild(ring);
        }
        if (ring.style.boxShadow.indexOf(top.color) < 0) {
            ring.style.boxShadow = `inset 0 0 0 3px ${top.color}`;
        }

        let strip = layer.querySelector(':scope > .niyat-chips');
        if (!strip) {
            strip = document.createElement('div');
            strip.className = 'niyat-chips';
            layer.appendChild(strip);
        }
        const want = hits.map(h => chipLabel(h.label) + '\u0000' + h.group.color).join('\u0001');
        if (strip.dataset.want === want) return; // already exactly this
        strip.dataset.want = want;
        strip.textContent = '';
        for (const h of hits) {
            const chip = document.createElement('span');
            chip.className = 'niyat-chip';
            chip.style.background = h.group.color;
            chip.textContent = chipLabel(h.label);
            chip.title = h.label + ' — ' + h.group.name;
            strip.appendChild(chip);
        }
    }

    function undressCard(card) {
        if (card.classList.contains('niyat-hit')) card.classList.remove('niyat-hit');
        const ring = card.querySelector('.niyat-ring');
        if (ring) ring.remove();
        const strip = card.querySelector('.niyat-chips');
        if (strip) strip.remove();
    }

    function paint() {
        for (const card of document.querySelectorAll(CARD)) {
            const id = idOfCard(card);
            if (!id) continue;

            let tags = cached(id);
            if (!tags) {
                // The site may be rendering a few tags on the card itself. Good
                // enough to colour with, not good enough to cache as the truth.
                const onCard = tagsIn(card);
                if (onCard.length) tags = onCard;
            }

            if (tags) dressCard(card, tags);
            else undressCard(card);

            // Ask for the full set unless we already have it cached.
            if (!cached(id) && cfg.groups.length) request(id, card);
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  A gallery's own page — free tags, and the + control on each chip        │
    ╚───────────────────────────────────────────────────────────────────────*/
    function harvestGalleryPage() {
        const id = pageGalleryId();
        if (!id) return;
        const tags = tagsIn(document);
        if (tags.length) remember(id, tags, 'page');
    }

    function decorateGalleryTags() {
        if (!pageGalleryId()) return;
        for (const holder of document.querySelectorAll('[data-tag]')) {
            const a = holder.querySelector('a[href^="/tags/"]');
            const label = a && (a.getAttribute('title') || '').trim().toLowerCase();
            if (!label) continue;

            const hits = matchesFor([label]);
            const top = hits.sort((x, y) => precedence(x.group) - precedence(y.group))[0];
            if (top) {
                a.style.boxShadow = 'inset 0 0 0 2px ' + top.group.color;
                a.style.background = rgba(top.group.color, 0.18);
            } else {
                a.style.boxShadow = '';
                a.style.background = '';
            }

            let btn = holder.querySelector(':scope > .niyat-add');
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'niyat-add';
                btn.addEventListener('click', e => {
                    e.preventDefault();
                    e.stopPropagation();
                    openTagMenu(btn, label);
                });
                holder.appendChild(btn);
            }
            const mark = top ? '✓' : '＋';
            if (btn.textContent !== mark) btn.textContent = mark;
            btn.style.color = top ? top.group.color : '';
            btn.title = top ? 'In ' + top.group.name : 'Add to a group';
        }
    }

    function openTagMenu(anchor, label) {
        document.querySelectorAll('.niyat-menu').forEach(m => m.remove());
        if (!cfg.groups.length) { openSettings(); return; }

        const menu = document.createElement('div');
        menu.className = 'niyat-menu';
        for (const g of cfg.groups) {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'niyat-menu-row';
            const inIt = (g.tags || []).some(t => String(t).toLowerCase() === label);
            row.innerHTML = `<span class="niyat-dot" style="background:${g.color}"></span>`;
            row.appendChild(document.createTextNode(g.name + (inIt ? '  ✓' : '')));
            row.addEventListener('click', () => {
                toggleTagInGroup(g.id, label);
                menu.remove();
            });
            menu.appendChild(row);
        }
        document.body.appendChild(menu);
        const r = anchor.getBoundingClientRect();
        menu.style.top = (r.bottom + scrollY + 4) + 'px';
        menu.style.left = Math.min(r.left + scrollX, innerWidth - 220) + 'px';

        setTimeout(() => {
            document.addEventListener('click', function off(e) {
                if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', off, true); }
            }, true);
        }, 0);
    }

    function toggleTagInGroup(groupId, label) {
        const g = groupById(groupId);
        if (!g) return;
        g.tags = g.tags || [];
        const i = g.tags.findIndex(t => String(t).toLowerCase() === label);
        if (i >= 0) g.tags.splice(i, 1); else g.tags.push(label);
        saveCfg();
        decorateGalleryTags();
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Settings window                                                         │
    ╚───────────────────────────────────────────────────────────────────────*/
    let modalRefresh = null;

    function openSettings() {
        if (document.querySelector('.niyat-overlay')) return;

        const overlay = document.createElement('div');
        overlay.className = 'niyat-overlay';
        overlay.innerHTML = `
            <div class="niyat-win" role="dialog" aria-label="NiyaTags settings">
                <header class="niyat-head">
                    <strong>NiyaTags</strong>
                    <button type="button" class="niyat-x" aria-label="Close">✕</button>
                </header>
                <div class="niyat-status"></div>
                <div class="niyat-body">
                    <section class="niyat-sec">
                        <label class="niyat-opt"><input type="checkbox" data-opt="visibleFirst"> Load on-screen galleries first</label>
                        <label class="niyat-opt"><input type="checkbox" data-opt="nsPrefix"> Show namespace initial on chips</label>
                    </section>
                    <section class="niyat-sec">
                        <h4>API key</h4>
                        <p class="niyat-hint">Listing cards only get tags through the API, and the API
                           returns none without a key. Make one at
                           <a href="/settings/api-keys" target="_blank" rel="noreferrer">Settings › API keys</a>
                           with the <code>read</code> scope.</p>
                        <div class="niyat-row">
                            <input type="password" class="niyat-key" placeholder="Paste your API key" autocomplete="off">
                            <button type="button" class="niyat-test">Test</button>
                        </div>
                    </section>
                    <section class="niyat-sec niyat-groups"></section>
                    <section class="niyat-sec">
                        <h4>Add tags</h4>
                        <div class="niyat-row">
                            <input type="text" class="niyat-search" placeholder="Start typing a tag…" autocomplete="off">
                            <select class="niyat-dest"></select>
                        </div>
                        <div class="niyat-results"></div>
                    </section>
                </div>
                <footer class="niyat-foot">
                    <button type="button" class="niyat-clear">Clear tag cache</button>
                    <button type="button" class="niyat-reset">Reset everything…</button>
                </footer>
            </div>`;
        document.body.appendChild(overlay);

        const $ = sel => overlay.querySelector(sel);
        const close = () => {
            overlay.remove();
            modalRefresh = null;
        };
        $('.niyat-x').addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

        for (const box of overlay.querySelectorAll('[data-opt]')) {
            box.checked = !!cfg.opts[box.dataset.opt];
            box.addEventListener('change', () => {
                cfg.opts[box.dataset.opt] = box.checked;
                saveCfg();
            });
        }

        const keyBox = $('.niyat-key');
        keyBox.value = cfg.apiKey || '';
        keyBox.addEventListener('change', () => {
            cfg.apiKey = keyBox.value.trim();
            failedAt.clear();
            saveCfg();
        });
        $('.niyat-test').addEventListener('click', async () => {
            cfg.apiKey = keyBox.value.trim();
            saveCfg();
            const probe = pageGalleryId() ||
                idOfCard(document.querySelector(CARD) || document.createElement('div'));
            if (!probe) { setStatus('Open a listing or a gallery, then test.'); return; }
            setStatus('Testing…');
            const tags = await fetchTags(probe);
            setStatus(tags
                ? `Key works — read ${tags.length} tags.` +
                  (tags.length <= 8
                    ? ' That is capped by Settings \u203A Display \u203A Gallery cards \u203A Tags — set it to "Up to 8" for more.'
                    : '')
                : (apiTrouble || 'No tags came back.'));
        });

        $('.niyat-clear').addEventListener('click', () => {
            cache = {};
            saveCache();
            failedAt.clear();
            paint();
            setStatus('Tag cache cleared.');
        });

        // Everything this script has ever stored, including anything left over
        // from v2 — the old per-site tag cache and the vocabulary list v3 no
        // longer uses. Your API key goes with it.
        $('.niyat-reset').addEventListener('click', () => {
            const n = cfg.groups.length;
            if (!confirm(
                `Delete all NiyaTags data?\n\n` +
                `• ${n} group${n === 1 ? '' : 's'} and ${n ? 'their tags' : 'no tags'}\n` +
                `• the cached gallery tags\n` +
                `• your API key\n` +
                `• anything left over from v2\n\n` +
                `This cannot be undone. Your visited history is a separate script and is not touched.`
            )) return;

            cfg = normalize(null);
            cache = {};
            try {
                GM_setValue(CFG_KEY, cfg);
                GM_setValue(CACHE_KEY, {});
                GM_setValue('niya-tags-vocab', undefined); // v2 only; v3 never writes it
            } catch (e) {
                console.warn('NiyaTags: could not clear storage.', e);
            }
            failedAt.clear();
            queue.length = 0;
            rebuildIndex();
            document.querySelectorAll(CARD).forEach(undressCard);
            decorateGalleryTags();
            if (modalRefresh) modalRefresh();
            $('.niyat-key').value = '';
            setStatus('All NiyaTags data deleted.');
        });

        const search = $('.niyat-search');
        let searchTimer = null;
        search.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => runSearch(search.value.trim()), 200);
        });

        async function runSearch(prefix) {
            const box = $('.niyat-results');
            if (prefix.length < 2) { box.textContent = ''; return; }
            let list = [];
            try {
                const r = await fetch(`${API}/tags?filter[prefix]=${encodeURIComponent(prefix)}`,
                                      { headers: { Accept: 'application/vnd.api+json' } });
                const j = await r.json();
                list = (j.data || []).map(t => ({
                    label: (t.attributes.namespace ? t.attributes.namespace + ':' : '') + t.attributes.name,
                    count: t.attributes.count,
                }));
            } catch (e) {
                box.textContent = 'Tag search failed.';
                return;
            }
            box.textContent = '';
            if (!list.length) { box.textContent = 'Nothing matches.'; return; }
            for (const item of list) {
                const row = document.createElement('div');
                row.className = 'niyat-result';
                row.innerHTML = `<span class="niyat-ns">${item.label.split(':')[0]}</span>`;
                row.appendChild(document.createTextNode(
                    ' ' + item.label + (item.count != null ? `  (${item.count})` : '')));
                const add = document.createElement('button');
                add.type = 'button';
                add.textContent = '＋';
                add.addEventListener('click', () => {
                    const dest = $('.niyat-dest').value;
                    if (!dest) { setStatus('Make a group first.'); return; }
                    toggleTagInGroup(dest, item.label.toLowerCase());
                });
                row.appendChild(add);
                box.appendChild(row);
            }
        }

        function setStatus(msg) {
            $('.niyat-status').textContent = msg || '';
        }

        function renderGroups() {
            const host = $('.niyat-groups');
            host.textContent = '';
            for (const kind of ['highlight', 'warn']) {
                const h = document.createElement('h4');
                h.textContent = kind === 'warn' ? 'Warn groups' : 'Highlight groups';
                host.appendChild(h);

                for (const g of cfg.groups.filter(x => x.kind === kind)) {
                    const row = document.createElement('div');
                    row.className = 'niyat-group';

                    const sw = document.createElement('input');
                    sw.type = 'color';
                    sw.value = g.color;
                    sw.addEventListener('change', () => { g.color = sw.value; saveCfg(); });

                    const name = document.createElement('input');
                    name.type = 'text';
                    name.value = g.name;
                    name.className = 'niyat-gname';
                    name.addEventListener('change', () => { g.name = name.value; saveCfg(); });

                    const del = document.createElement('button');
                    del.type = 'button';
                    del.textContent = '✕';
                    del.title = 'Delete this group';
                    del.addEventListener('click', () => {
                        cfg.groups = cfg.groups.filter(x => x.id !== g.id);
                        saveCfg();
                        renderGroups();
                        fillDest();
                    });

                    const tags = document.createElement('div');
                    tags.className = 'niyat-gtags';
                    for (const t of g.tags || []) {
                        const chip = document.createElement('span');
                        chip.className = 'niyat-chip niyat-chip-sm';
                        chip.style.background = g.color;
                        chip.textContent = t;
                        chip.title = 'Remove';
                        chip.addEventListener('click', () => {
                            toggleTagInGroup(g.id, String(t).toLowerCase());
                            renderGroups();
                        });
                        tags.appendChild(chip);
                    }

                    row.append(sw, name, del, tags);
                    host.appendChild(row);
                }

                const add = document.createElement('button');
                add.type = 'button';
                add.className = 'niyat-addgroup';
                add.textContent = '+ Add group';
                add.addEventListener('click', () => {
                    cfg.groups.push({
                        id: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                        kind,
                        name: (kind === 'warn' ? 'Warn ' : 'Highlight ') +
                              (cfg.groups.filter(x => x.kind === kind).length + 1),
                        color: PALETTE[cfg.groups.length % PALETTE.length],
                        tags: [],
                    });
                    saveCfg();
                    renderGroups();
                    fillDest();
                });
                host.appendChild(add);
            }
        }

        function fillDest() {
            const sel = $('.niyat-dest');
            const keep = sel.value;
            sel.textContent = '';
            for (const g of cfg.groups) {
                const o = document.createElement('option');
                o.value = g.id;
                o.textContent = g.name;
                sel.appendChild(o);
            }
            if (keep) sel.value = keep;
        }

        modalRefresh = () => { renderGroups(); fillDest(); };
        renderGroups();
        fillDest();

        if (!cfg.apiKey) {
            setStatus('No API key set — only galleries you have opened will be tagged.');
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  The button that opens it                                                │
    ╚───────────────────────────────────────────────────────────────────────*/
    function mountButton() {
        if (document.querySelector('.niyat-open')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'niyat-open';
        btn.textContent = '\u{1F3F7}';
        btn.title = 'NiyaTags settings';
        btn.addEventListener('click', openSettings);

        // On a gallery page, sit next to Favorite; elsewhere, float.
        const fav = [...document.querySelectorAll('button')]
            .find(b => /^favorite$/i.test(b.textContent.trim()));
        if (pageGalleryId() && fav && fav.parentElement) {
            btn.classList.add('niyat-open-inline');
            fav.parentElement.appendChild(btn);
        } else {
            document.body.appendChild(btn);
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Styles                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    function rgba(hex, a) {
        const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
        if (!m) return hex;
        return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
    }

    const style = document.createElement('style');
    style.textContent = `
        .niyat-ring {
            position: absolute; inset: 0;
            border-radius: inherit; pointer-events: none; z-index: 1;
        }
        .niyat-chips {
            position: absolute; left: 0; right: 0; bottom: 0;
            display: flex; flex-wrap: wrap; gap: 2px;
            padding: 3px; z-index: 3; pointer-events: none;
            background: linear-gradient(to top, rgba(0,0,0,0.55), rgba(0,0,0,0));
        }
        .niyat-chip {
            padding: 1px 5px; border-radius: 3px;
            font: 700 10px/1.4 system-ui, sans-serif; color: #111;
            white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis;
        }
        .niyat-chip-sm { cursor: pointer; pointer-events: auto; }
        .niyat-add {
            margin-left: 2px; cursor: pointer;
            background: none; border: 0; font: 700 12px/1 system-ui, sans-serif;
            color: inherit; opacity: 0.75;
        }
        .niyat-add:hover { opacity: 1; }
        .niyat-menu {
            position: absolute; z-index: 100000; min-width: 180px;
            background: #1b1b1f; color: #eee; border: 1px solid #3a3a42;
            border-radius: 6px; padding: 4px; box-shadow: 0 8px 28px rgba(0,0,0,0.5);
        }
        .niyat-menu-row {
            display: flex; align-items: center; gap: 6px; width: 100%;
            background: none; border: 0; color: inherit; cursor: pointer;
            padding: 5px 8px; border-radius: 4px; font: 500 13px/1.2 system-ui, sans-serif;
            text-align: left;
        }
        .niyat-menu-row:hover { background: #2c2c33; }
        .niyat-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
        .niyat-open {
            position: fixed; right: 16px; bottom: 72px; z-index: 99998;
            width: 40px; height: 40px; border-radius: 50%; cursor: pointer;
            border: 1px solid #3a3a42; background: #1b1b1f; color: #eee; font-size: 18px;
        }
        .niyat-open-inline {
            position: static; width: auto; height: auto; border-radius: 6px;
            padding: 6px 10px; margin-left: 6px;
        }
        .niyat-overlay {
            position: fixed; inset: 0; z-index: 99999;
            background: rgba(0,0,0,0.55); display: flex;
            align-items: center; justify-content: center;
        }
        .niyat-win {
            width: min(680px, 94vw); max-height: 88vh; display: flex; flex-direction: column;
            background: #17171b; color: #e8e8ea; border: 1px solid #3a3a42;
            border-radius: 10px; font: 400 14px/1.45 system-ui, sans-serif;
        }
        .niyat-head, .niyat-foot {
            display: flex; align-items: center; justify-content: space-between;
            padding: 10px 14px; border-bottom: 1px solid #2a2a31;
        }
        .niyat-foot { border-bottom: 0; border-top: 1px solid #2a2a31; }
        .niyat-x { background: none; border: 0; color: inherit; cursor: pointer; font-size: 15px; }
        .niyat-status { padding: 0 14px; color: #ffcc77; font-size: 12px; min-height: 16px; }
        .niyat-body { overflow: auto; padding: 10px 14px; display: flex; flex-direction: column; gap: 16px; }
        .niyat-sec h4 { margin: 0 0 6px; font-size: 13px; text-transform: uppercase; color: #9a9aa5; }
        .niyat-hint { margin: 0 0 8px; font-size: 12px; color: #9a9aa5; }
        .niyat-hint a { color: #6cb6ff; }
        .niyat-opt { display: block; margin: 3px 0; }
        .niyat-row { display: flex; gap: 6px; }
        .niyat-row input[type=text], .niyat-row input[type=password] {
            flex: 1; min-width: 0; padding: 6px 8px; border-radius: 5px;
            border: 1px solid #3a3a42; background: #101014; color: inherit;
        }
        .niyat-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 6px 0; }
        .niyat-gname { padding: 4px 6px; border-radius: 5px; border: 1px solid #3a3a42;
                       background: #101014; color: inherit; width: 150px; }
        .niyat-gtags { display: flex; flex-wrap: wrap; gap: 3px; flex-basis: 100%; }
        .niyat-addgroup { background: none; border: 1px dashed #4a4a55; color: #bbb;
                          border-radius: 5px; padding: 4px 8px; cursor: pointer; margin: 4px 0 10px; }
        .niyat-result { display: flex; align-items: center; gap: 6px; padding: 3px 0; font-size: 13px; }
        .niyat-result button { margin-left: auto; background: none; border: 0; color: inherit;
                               cursor: pointer; font-size: 15px; }
        .niyat-ns { font-size: 10px; text-transform: uppercase; color: #9a9aa5;
                    border: 1px solid #3a3a42; border-radius: 3px; padding: 0 4px; }
        .niyat-group button, .niyat-foot button {
            background: none; border: 1px solid #3a3a42; color: inherit;
            border-radius: 5px; padding: 4px 8px; cursor: pointer;
        }
        .niyat-row button { background: none; border: 1px solid #3a3a42; color: inherit;
                            border-radius: 5px; padding: 4px 10px; cursor: pointer; }
    `;
    (document.head || document.documentElement).appendChild(style);

    /*───────────────────────────────────────────────────────────────────────╗
    │  Cross-tab sync                                                          │
    ╚───────────────────────────────────────────────────────────────────────*/
    if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(CFG_KEY, (n, o, v) => {
            cfg = normalize(v);
            rebuildIndex();
            paint();
            decorateGalleryTags();
        });
        GM_addValueChangeListener(CACHE_KEY, (n, o, v) => { cache = v || {}; paint(); });
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Run                                                                     │
    ╚───────────────────────────────────────────────────────────────────────*/
    harvestGalleryPage();
    mountButton();
    decorateGalleryTags();
    paint();

    let pending = null;
    const main = document.querySelector('main') || document.body;
    new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => {
            pending = null;
            mountButton();
            decorateGalleryTags();
            paint();
        }, 250);
    }).observe(main, { childList: true, subtree: true });

    // Scrolling changes what's on screen, which changes what to look up first.
    addEventListener('scroll', () => { if (queue.length) pump(); }, { passive: true });
})();
