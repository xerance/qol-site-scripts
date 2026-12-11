// ==UserScript==
// @name         NiyaTags
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      4.5.1
// @description  Colour-codes the tags you follow on Koakuma (koakuma.moe / koakuma.si). The site owns which tags you follow; this groups them into warn/highlight groups with their own colours, chips them onto cards, restyles them on gallery pages, and lets you follow or unfollow straight from a gallery. A block group hands its tags to the site's own block list, so their galleries drop out of every listing. No API key needed.
// @author       xerance
// @match        *://koakuma.moe/*
// @match        *://koakuma.si/*
// @run-at       document-end
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @license      MIT
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-tags.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-tags.user.js
// ==/UserScript==

(function () {
    'use strict';

    /*───────────────────────────────────────────────────────────────────────╗
    │  How v4 differs from v3, and why                                         │
    │                                                                          │
    │  v3 kept its own list of which tags matter, next to the site's own        │
    │  follow list. Two lists to maintain, and the only way to see tags on a    │
    │  card you hadn't opened was the API — which needs a key, a request queue, │
    │  a cache, and a cache-completeness rule, all so the card could show what  │
    │  the site was perfectly able to render itself.                            │
    │                                                                          │
    │  So: the site owns membership, this script owns meaning.                  │
    │                                                                          │
    │   · Which tags matter = your follow list (Library › Followed tags).       │
    │     Set Gallery cards › Tags to "Followed only" and the server prints     │
    │     a gallery's followed tags on every card, for free — up to eight of     │
    │     them. Past that it truncates, and nothing here can tell: a tag the     │
    │     server left out is a tag this script never sees, so a gallery with     │
    │     nine of your followed tags may miss the ring its warn group would      │
    │     have given it. The cap is the site's, and it is generous enough that   │
    │     it is a footnote rather than a problem.                                │
    │   · What they mean = this script: groups, colours, warn vs highlight.     │
    │                                                                          │
    │  Gone with that: the API key, the request queue, the concurrency limit,   │
    │  the retry cooldown, and the 30-day tag cache with its page-beats-API     │
    │  completeness rule. Nothing to fetch, so nothing to go stale.             │
    │                                                                          │
    │  Writes still go through the API, but as the site's own pages do — the    │
    │  session cookie plus the CSRF token out of <meta name="csrf-token">.      │
    │  POST/DELETE /api/v1/me/relationships/followed-tags accepts either that   │
    │  or a bearer key, so no key is needed here.                               │
    │                                                                          │
    │  One behaviour change worth knowing: groups hold tag IDs now, not         │
    │  labels, so v3's bare-name entries ("lolicon" matching every namespace)   │
    │  are gone. Following is per tag ID anyway, so there is nothing left for   │
    │  a bare name to be ambiguous about.                                      │
    ╚───────────────────────────────────────────────────────────────────────*/

    const API  = '/api/v1';
    const CARD = 'article[data-gallery-card]';

    const CFG_KEY  = 'niya-tags-config';   // v4 shape, see DEFAULT_CFG
    const FOL_KEY  = 'niya-tags-followed'; // { ts, tags: { [tagId]: "ns:name" } }
    const BLK_KEY  = 'niya-tags-blocked';  // same shape, for the site's block list
    const BAK_KEY  = 'niya-tags-v3-backup';
    const DEAD_KEYS = ['niya-tags-cache', 'niya-tags-vocab']; // v2/v3 only

    const FOLLOW_REFRESH = 6 * 3600e3; // re-read the follow list a few times a day
    const FOLLOW_MAX_PAGES = 20;
    const FOLLOW_BATCH = 100;          // the API's own cap per call

    const UNSORTED = '#8a8a93';
    // Darker than unsorted grey: a blocked tag is not waiting to be filed, it
    // is already doing its job, and it should not read as work.
    const BLOCKED = '#4a4a55';

    const PALETTE = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c',
                     '#3498db', '#9b59b6', '#e84393', '#95a5a6'];

    const NS_SHORT = {
        female: 'f', male: 'm', mixed: 'mix', other: 'o', artist: 'a', circle: 'circ',
        parody: 'p', character: 'char', language: 'l', uploader: 'u', category: 'cat',
        magazine: 'mag', cosplayer: 'cos', tag: 't',
    };

    /*───────────────────────────────────────────────────────────────────────╗
    │  Config                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    const DEFAULT_CFG = {
        v: 4,
        groups: [],        // { id, kind: 'warn' | 'highlight' | 'block', name, color }
        assign: {},        // tagId -> groupId. Absent means unsorted.
        known: {},         // tagId -> "namespace:name", so settings can name a tag
        opts: {
            replaceCardTags: true, // hide the site's tag text on cards, chip instead
            nsPrefix: false,       // show the namespace initial on chips
        },
        migrated: false,   // has the v3 follow-these prompt been dealt with
        legacy: null,      // v3 labels waiting to be followed
    };

    // The three ladders, strongest first. Warn is the loud half and highlight
    // the quiet one; block is not paint at all. A block group hands its tags to
    // the site's own block list, which drops every gallery carrying one from
    // every listing — so those galleries never arrive to be painted, and the
    // group's place in this order only decides where its column sits.
    const KINDS = ['warn', 'highlight', 'block'];
    const KIND_RANK = { warn: 0, highlight: 1, block: 2 };
    const kindRank = g => (g && g.kind in KIND_RANK ? KIND_RANK[g.kind] : 1);
    const KIND_NAME = { warn: 'Warn', highlight: 'Highlight', block: 'Block' };

    function newId() {
        return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    // Priority is the order of this list: when a gallery carries tags from
    // several groups, the one nearest the front wins the card's ring. Warn
    // groups always sit above highlight groups, so the list you read in
    // settings is the order a card is painted in and there is no second,
    // invisible rule to keep in your head. Drag a highlight above the warns
    // and it lands just under the last of them instead. Block groups come
    // after both, because nothing they hold can reach a card at all.
    //
    // Stable: equal kinds keep the order they came in, so moving one group
    // never shuffles the others.
    function sortGroups(groups) {
        return groups
            .map((g, i) => [g, i])
            .sort((a, b) => (kindRank(a[0]) - kindRank(b[0])) || (a[1] - b[1]))
            .map(pair => pair[0]);
    }

    // Settings from storage, whatever shape they're in — including v2's
    // `kind: 'hi'` and v3's per-group `tags` arrays. A kind this version does
    // not know becomes a highlight group; coerce rather than drop, or an old
    // group keeps colouring cards while the settings window never lists it.
    // Highlight is the safe landing: it paints, and it touches no account state.
    function normalize(raw) {
        const out = Object.assign({}, DEFAULT_CFG, raw || {});
        out.opts = Object.assign({}, DEFAULT_CFG.opts, out.opts || {});
        out.assign = (out.assign && typeof out.assign === 'object') ? out.assign : {};
        out.known = (out.known && typeof out.known === 'object') ? out.known : {};

        const legacyLabels = [];
        out.groups = (Array.isArray(out.groups) ? out.groups : [])
            .filter(g => g && typeof g === 'object')
            .map(g => {
                const id = g.id || newId();
                // v3 carried the tag list on the group. Remember the labels so the
                // migration can offer to follow them, then drop the array.
                for (const t of (Array.isArray(g.tags) ? g.tags : [])) {
                    const label = String(t).toLowerCase().trim();
                    if (label) legacyLabels.push({ label, group: id });
                }
                return {
                    id,
                    kind: KINDS.includes(g.kind) ? g.kind : 'highlight',
                    name: g.name || 'Unnamed group',
                    color: g.color || PALETTE[0],
                };
            });

        // A config written before the order meant anything is put right here,
        // once, on the way in — after which every write keeps the invariant.
        out.groups = sortGroups(out.groups);

        if (legacyLabels.length && !out.migrated && !out.legacy) out.legacy = legacyLabels;
        if (out.legacy && !out.legacy.length) out.legacy = null;
        out.v = 4;
        delete out.apiKey; // v3; never read, never written again
        return out;
    }

    function loadCfg() {
        let raw;
        try { raw = GM_getValue(CFG_KEY, null); } catch (e) { raw = null; }
        const was = raw && raw.v;
        const out = normalize(raw);
        // Keep v3's settings verbatim the first time we rewrite them, so an
        // accidental upgrade is undoable by hand from the storage tab.
        if (raw && was !== 4) {
            try { GM_setValue(BAK_KEY, raw); } catch (e) { /* not important */ }
        }
        return out;
    }

    function saveCfg() {
        try { GM_setValue(CFG_KEY, cfg); } catch (e) {
            console.warn('NiyaTags: could not save settings.', e);
        }
        repaintAll();
        if (modalRefresh) modalRefresh();
    }

    let cfg = loadCfg();

    /*───────────────────────────────────────────────────────────────────────╗
    │  The follow list                                                         │
    │                                                                          │
    │  There is no API that lists the tags you follow, so this reads the page   │
    │  that does: /library/tags. It is only ever used for the settings window   │
    │  — card painting works off what the server already printed — so a stale   │
    │  or unreadable list costs nothing on screen.                              │
    ╚───────────────────────────────────────────────────────────────────────*/
    function loadFollowed() {
        try { return GM_getValue(FOL_KEY, null) || { ts: 0, tags: {} }; }
        catch (e) { return { ts: 0, tags: {} }; }
    }
    function saveFollowed() {
        try { GM_setValue(FOL_KEY, followed); } catch (e) {
            console.warn('NiyaTags: could not save the follow list.', e);
        }
    }
    let followed = loadFollowed();

    /*───────────────────────────────────────────────────────────────────────╗
    │  The block list                                                          │
    │                                                                          │
    │  The site's own, read from /settings/content, which is where it is shown  │
    │  and undone by hand. It matters more than the follow list does: a block   │
    │  group's column is a claim about account state, and without this the      │
    │  window would be asserting a block it has never seen.                     │
    ╚───────────────────────────────────────────────────────────────────────*/
    function loadBlocked() {
        let raw = null;
        try { raw = GM_getValue(BLK_KEY, null); } catch (e) { raw = null; }
        const out = raw && typeof raw === 'object' ? raw : {};
        return {
            ts: Number(out.ts) || 0,
            tags: out.tags && typeof out.tags === 'object' ? out.tags : {},
        };
    }
    function saveBlocked() {
        try { GM_setValue(BLK_KEY, blocked); } catch (e) {
            console.warn('NiyaTags: could not save the block list.', e);
        }
        // The settings board draws a column straight off this list, so a write
        // here is a change on screen — the same bargain saveCfg makes. Cards do
        // not need it: a blocked gallery is not on the page to repaint.
        if (modalRefresh) modalRefresh();
    }
    let blocked = loadBlocked();
    const isBlocked = id => !!(blocked.tags && blocked.tags[String(id)]);

    const isTagLink = a => /^\/tags\/\d+$/.test(a.getAttribute('href') || '');
    const tagIdOf = a => {
        const m = (a.getAttribute('href') || '').match(/^\/tags\/(\d+)$/);
        return m ? m[1] : null;
    };

    // A tag's "namespace:name", however the surface spells it.
    //
    // Two traps. On a gallery page the site appends its own note to the title of
    // a tag you follow or block — "female:netorare (you follow it)" — and the
    // same wording sits in an sr-only span beside the name, so take it from
    // there rather than guessing, with the known phrasings as a backstop. And a
    // label read out of text content picks up the whitespace between the
    // namespace span and the name span, which must collapse without eating the
    // space inside a name like "female:big breasts".
    const TITLE_NOTE = /\s*\((?:you (?:follow|block|blocked|ignore) it)\)\s*$/i;

    function tidyLabel(s) {
        return String(s || '').replace(/\s+/g, ' ').replace(/:\s+/, ':').trim().toLowerCase();
    }

    function labelOf(a) {
        let title = (a.getAttribute('title') || '').trim();
        for (const sr of a.querySelectorAll('.sr-only')) {
            const note = sr.textContent.trim();
            if (note && title.length > note.length && title.endsWith(note)) {
                title = title.slice(0, -note.length).trim();
            }
        }
        title = title.replace(TITLE_NOTE, '');
        return tidyLabel(title || a.textContent);
    }

    // Remember a tag's label whenever we see one, so the settings window can
    // name tags that aren't on screen.
    function noteLabel(id, label) {
        if (!id || !label || cfg.known[id] === label) return false;
        cfg.known[id] = label;
        return true;
    }

    function parseFollowPage(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        // Signed out, or redirected: the heading is the proof we got the page.
        const h1 = doc.querySelector('h1');
        if (!h1 || !/followed tags/i.test(h1.textContent || '')) return null;
        const out = {};
        for (const a of doc.querySelectorAll('a[href^="/tags/"]')) {
            if (!isTagLink(a)) continue;
            const id = tagIdOf(a);
            const label = labelOf(a);
            if (id && label.includes(':')) out[id] = label;
        }
        return out;
    }

    let followBusy = false;
    async function refreshFollowed(force) {
        if (followBusy) return false;
        if (!force && Date.now() - (followed.ts || 0) < FOLLOW_REFRESH) return false;
        followBusy = true;
        try {
            const tags = {};
            for (let page = 1; page <= FOLLOW_MAX_PAGES; page++) {
                const url = page === 1 ? '/library/tags' : '/library/tags?page=' + page;
                const r = await fetch(url, { credentials: 'same-origin' });
                if (!r.ok) break;
                const got = parseFollowPage(await r.text());
                if (got === null) return false; // signed out — keep what we have
                const fresh = Object.keys(got).filter(id => !(id in tags));
                if (!fresh.length) break;
                Object.assign(tags, got);
            }
            followed = { ts: Date.now(), tags };
            saveFollowed();
            let touched = false;
            for (const [id, label] of Object.entries(tags)) {
                if (noteLabel(id, label)) touched = true;
            }
            if (touched) saveCfg();
            if (modalRefresh) modalRefresh();
            return true;
        } catch (e) {
            console.warn('NiyaTags: could not read the follow list.', e);
            return false;
        } finally {
            followBusy = false;
        }
    }

    const isFollowed = id => !!(followed.tags && followed.tags[id]);

    // The blocked tags sit in a <k-blocked-tags> section of /settings/content,
    // under a list labelled for screen readers. Read the links, not the layout:
    // the <li> around each one is the site's to restyle, but a tag is an
    // <a href="/tags/{id}"> there as it is everywhere else.
    function parseBlockPage(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const list = doc.querySelector('ul[aria-label="Blocked tags"]');
        // No list at all means we were handed a sign-in page or the section was
        // renamed — either way we have not read an empty block list, we have
        // failed to read one, and saying so keeps a stale cache in place.
        if (!list) return null;
        const out = {};
        for (const a of list.querySelectorAll('a[href^="/tags/"]')) {
            if (!isTagLink(a)) continue;
            const id = tagIdOf(a);
            const label = labelOf(a);
            if (id) out[id] = label.includes(':') ? label : (cfg.known[id] || '?');
        }
        return out;
    }

    let blockBusy = false;
    async function refreshBlocked(force) {
        if (blockBusy) return false;
        if (!force && Date.now() - (blocked.ts || 0) < FOLLOW_REFRESH) return false;
        blockBusy = true;
        try {
            const r = await fetch('/settings/content', { credentials: 'same-origin' });
            if (!r.ok) return false;
            const tags = parseBlockPage(await r.text());
            if (tags === null) return false;
            blocked = { ts: Date.now(), tags };
            saveBlocked();                       // redraws the board
            let touched = false;
            for (const [id, label] of Object.entries(tags)) {
                if (label !== '?' && noteLabel(id, label)) touched = true;
            }
            if (touched) saveCfg();
            return true;
        } catch (e) {
            console.warn('NiyaTags: could not read the block list.', e);
            return false;
        } finally {
            blockBusy = false;
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Writing to the site                                                     │
    │                                                                          │
    │  Exactly what the site's own Follow button does: session cookie plus the  │
    │  CSRF token. No API key is involved, and nothing here reads one.          │
    ╚───────────────────────────────────────────────────────────────────────*/
    function csrfToken() {
        const m = document.querySelector('meta[name="csrf-token"]');
        return m ? (m.getAttribute('content') || '') : '';
    }

    let lastTrouble = '';

    // rel: 'followed-tags' | 'blocked-tags'; method: 'POST' | 'DELETE'
    async function writeTagRel(rel, method, ids) {
        const token = csrfToken();
        if (!token) {
            lastTrouble = 'No CSRF token on this page — reload and try again.';
            return false;
        }
        const list = [...new Set(ids.map(String))].filter(Boolean);
        if (!list.length) return true;

        for (let i = 0; i < list.length; i += FOLLOW_BATCH) {
            const slice = list.slice(i, i + FOLLOW_BATCH);
            let r;
            try {
                r = await fetch(API + '/me/relationships/' + rel, {
                    method,
                    credentials: 'same-origin',
                    headers: {
                        'Content-Type': 'application/vnd.api+json',
                        'Accept': 'application/vnd.api+json',
                        'X-CSRF-Token': token,
                    },
                    body: JSON.stringify({ data: slice.map(id => ({ type: 'tags', id })) }),
                });
            } catch (e) {
                lastTrouble = 'The request did not go through.';
                return false;
            }
            if (r.status === 401) { lastTrouble = 'You are signed out — sign in and try again.'; return false; }
            if (r.status === 403) { lastTrouble = 'The site refused the request (403).'; return false; }
            if (r.status === 429) { lastTrouble = 'Rate limited (429) — wait a moment.'; return false; }
            if (!r.ok && r.status !== 204) { lastTrouble = 'The site answered ' + r.status + '.'; return false; }
        }
        lastTrouble = '';
        return true;
    }

    async function followTags(ids) {
        const ok = await writeTagRel('followed-tags', 'POST', ids);
        if (ok) {
            followed.tags = followed.tags || {};
            for (const id of ids) followed.tags[String(id)] = cfg.known[String(id)] || '?';
            saveFollowed();
        }
        return ok;
    }

    async function unfollowTags(ids) {
        const ok = await writeTagRel('followed-tags', 'DELETE', ids);
        if (ok) {
            for (const id of ids) {
                delete followed.tags[String(id)];
                delete cfg.assign[String(id)];
            }
            saveFollowed();
            saveCfg();
        }
        return ok;
    }

    // The site's own block, not ours: every gallery carrying the tag drops out
    // of every listing. Blocking is not following, so the tag leaves the follow
    // list — but its group assignment is left alone, because a block group's
    // whole job is to remember which tags it put here. Callers that are not a
    // block group clear the assignment themselves.
    async function blockTags(ids) {
        const ok = await writeTagRel('blocked-tags', 'POST', ids);
        if (ok) {
            for (const id of ids) {
                delete followed.tags[String(id)];
                blocked.tags[String(id)] = cfg.known[String(id)] || '?';
            }
            saveFollowed();
            saveBlocked();
        }
        return ok;
    }

    // The inverse, and the same call the site's own "unblock" makes. The tag is
    // not re-followed: it was not necessarily followed before it was blocked,
    // and guessing would hand someone a follow they never asked for.
    async function unblockTags(ids) {
        const ok = await writeTagRel('blocked-tags', 'DELETE', ids);
        if (ok) {
            for (const id of ids) delete blocked.tags[String(id)];
            saveBlocked();
        }
        return ok;
    }

    async function resolveLabel(label) {
        try {
            const r = await fetch(API + '/tags?filter[label]=' + encodeURIComponent(label),
                                  { headers: { Accept: 'application/vnd.api+json' } });
            if (!r.ok) return null;
            const j = await r.json();
            const t = (j.data || [])[0];
            if (!t) return null;
            const a = t.attributes || {};
            return {
                id: String(t.id),
                label: ((a.namespace ? a.namespace + ':' : '') + a.name).toLowerCase(),
            };
        } catch (e) { return null; }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Groups                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    const groupById = id => cfg.groups.find(g => g.id === id) || null;
    const groupOfTag = id => groupById(cfg.assign[String(id)]);

    // Lower sorts first. sortGroups already keeps warn groups at the front, so
    // the index alone would do; the kind term is kept as a brace against a
    // config that reached us unsorted, and under the invariant the two agree.
    // A tag in no group comes last, behind every group.
    function precedence(g) {
        if (!g) return 1e6;
        return kindRank(g) * 1000 + cfg.groups.indexOf(g);
    }

    // Put `id` directly in front of `beforeId`, or last when that is null.
    // Phrased as "before this group" rather than "at index n" because the
    // list is rebuilt without the group first, which would shift every index
    // after it and is exactly the arithmetic drag-and-drop gets wrong.
    function moveGroupBefore(id, beforeId) {
        const g = cfg.groups.find(x => x.id === id);
        if (!g || id === beforeId) return false;
        const list = cfg.groups.filter(x => x.id !== id);
        const at = beforeId ? list.findIndex(x => x.id === beforeId) : -1;
        if (at < 0) list.push(g); else list.splice(at, 0, g);
        const sorted = sortGroups(list);
        if (sorted.every((x, i) => x === cfg.groups[i])) return false;
        cfg.groups = sorted;
        saveCfg();
        return true;
    }

    // One step up or down, by swapping with the neighbour. A swap across kinds
    // would only be undone by sortGroups, so it is refused instead — which is
    // what greys the arrow out at the edge of a kind.
    function canNudge(g, delta) {
        const i = cfg.groups.indexOf(g);
        const j = i + delta;
        return i >= 0 && j >= 0 && j < cfg.groups.length
            && cfg.groups[j].kind === g.kind;
    }

    function nudgeGroup(g, delta) {
        if (!canNudge(g, delta)) return false;
        const i = cfg.groups.indexOf(g);
        const list = cfg.groups.slice();
        list[i] = list[i + delta];
        list[i + delta] = g;
        cfg.groups = sortGroups(list);
        saveCfg();
        return true;
    }

    function assignTag(tagId, groupId) {
        const id = String(tagId);
        if (groupId) cfg.assign[id] = groupId;
        else delete cfg.assign[id];
        saveCfg();
    }

    // Filing a tag is local bookkeeping for every group but one. A block group
    // is a lever on the account: dropping a tag in blocks it on the site, and
    // taking it out again unblocks it. Both are asked for before they happen —
    // blocking hides galleries everywhere, and unblocking silently undoing a
    // block someone set by hand would be just as rude.
    //
    // Returns false when nothing was changed, so a caller can leave its own
    // status line alone rather than claim a move that did not happen.
    async function fileTag(tagId, groupId) {
        const id = String(tagId);
        const was = groupOfTag(id);
        const now = groupId ? groupById(groupId) : null;
        const wasBlock = !!(was && was.kind === 'block');
        const nowBlock = !!(now && now.kind === 'block');
        const label = cfg.known[id] || '#' + id;

        if (nowBlock && !wasBlock) {
            if (!isBlocked(id)) {
                if (!confirm(
                    'Block ' + label + ' on Koakuma?\n\n' +
                    'This uses the site\u2019s own block: every gallery with this tag '
                    + 'drops out of every listing until you take the tag out of '
                    + now.name + ' again.'
                )) return false;
                if (!(await blockTags([id]))) { toast(lastTrouble); return false; }
            }
        } else if (wasBlock && !nowBlock) {
            if (isBlocked(id)) {
                if (!confirm(
                    'Unblock ' + label + ' on Koakuma?\n\n' +
                    'Its galleries start showing up in listings again. It is not '
                    + 'followed again, so it leaves this board until you follow it.'
                )) return false;
                if (!(await unblockTags([id]))) { toast(lastTrouble); return false; }
            }
        }
        assignTag(id, groupId);
        return true;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Reading tags out of the page                                            │
    │                                                                          │
    │  Every tag the site renders is an <a href="/tags/{id}"> whose title is    │
    │  "namespace:name" — on a card and on a gallery page alike. That's the     │
    │  whole parser; there is nothing to fetch.                                │
    ╚───────────────────────────────────────────────────────────────────────*/
    function tagsIn(root) {
        const out = [];
        const seen = new Set();
        for (const a of root.querySelectorAll('a[href^="/tags/"]')) {
            if (!isTagLink(a)) continue;
            const id = tagIdOf(a);
            if (!id || seen.has(id)) continue;
            const label = labelOf(a);
            if (!label.includes(':')) continue;
            seen.add(id);
            out.push({ id, label, el: a });
        }
        return out;
    }

    const pageGalleryId = () => {
        const m = location.pathname.match(/^\/g\/(\d+)/);
        return m ? m[1] : null;
    };

    /*───────────────────────────────────────────────────────────────────────╗
    │  Cards                                                                   │
    │                                                                          │
    │  Chips along the bottom of the cover, inside the overlay layer the site   │
    │  already keeps there. The ring is the strongest group's colour. With      │
    │  "replace" on, the site's own tag text is hidden so the same tags aren't  │
    │  printed twice. Writes only happen on a real change, or the observer      │
    │  would feed itself.                                                      │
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

    // Hide the site's own tag row on a card. Each tag sits in its own list item,
    // so hiding the items (and the list once every item is hidden) leaves the
    // rest of the card — title, category, date — exactly as it was.
    function hideSiteTags(card, tags) {
        const lists = new Set();
        for (const t of tags) {
            const item = t.el.closest('li') || t.el;
            if (item === card) continue;
            if (!item.classList.contains('niyat-gone')) item.classList.add('niyat-gone');
            const list = item.parentElement;
            if (list && list !== card) lists.add(list);
        }
        for (const list of lists) {
            const kids = [...list.children];
            const allGone = kids.length && kids.every(k => k.classList.contains('niyat-gone'));
            if (allGone && !list.classList.contains('niyat-gone')) list.classList.add('niyat-gone');
        }
    }

    function showSiteTags(root) {
        for (const el of root.querySelectorAll('.niyat-gone')) el.classList.remove('niyat-gone');
    }

    function dressCard(card, tags) {
        // With "replace" off, only tags you've put in a group are worth drawing;
        // the site's own row is still there for the rest.
        const shown = cfg.opts.replaceCardTags
            ? tags.slice()
            : tags.filter(t => groupOfTag(t.id));

        if (!shown.length) { undressCard(card); return; }

        shown.sort((a, b) => precedence(groupOfTag(a.id)) - precedence(groupOfTag(b.id)));
        const top = groupOfTag(shown[0].id);

        if (cfg.opts.replaceCardTags) hideSiteTags(card, tags);
        else showSiteTags(card);

        if (!card.classList.contains('niyat-hit')) card.classList.add('niyat-hit');
        const layer = overlayOf(card);
        if (!layer) return;

        let ring = layer.querySelector(':scope > .niyat-ring');
        const wantRing = top ? 'inset 0 0 0 3px ' + top.color : '';
        if (wantRing) {
            if (!ring) {
                ring = document.createElement('div');
                ring.className = 'niyat-ring';
                layer.appendChild(ring);
            }
            if (ring.style.boxShadow !== wantRing) ring.style.boxShadow = wantRing;
        } else if (ring) {
            ring.remove();
        }

        let strip = layer.querySelector(':scope > .niyat-chips');
        if (!strip) {
            strip = document.createElement('div');
            strip.className = 'niyat-chips';
            layer.appendChild(strip);
        }
        const colorOf = t => { const g = groupOfTag(t.id); return g ? g.color : UNSORTED; };
        const want = shown.map(t => chipLabel(t.label) + '\u0000' + colorOf(t)).join('\u0001');
        if (strip.dataset.want === want) return; // already exactly this
        strip.dataset.want = want;
        strip.textContent = '';
        for (const t of shown) {
            const g = groupOfTag(t.id);
            const chip = document.createElement('span');
            chip.className = 'niyat-chip' + (g ? '' : ' niyat-chip-unsorted');
            chip.style.background = g ? g.color : UNSORTED;
            chip.textContent = chipLabel(t.label);
            chip.title = t.label + (g ? ' — ' + g.name : ' — unsorted');
            strip.appendChild(chip);
        }
    }

    function undressCard(card) {
        if (card.classList.contains('niyat-hit')) card.classList.remove('niyat-hit');
        const ring = card.querySelector('.niyat-ring');
        if (ring) ring.remove();
        const strip = card.querySelector('.niyat-chips');
        if (strip) strip.remove();
        showSiteTags(card);
    }

    function paintCards() {
        let learned = false;
        for (const card of document.querySelectorAll(CARD)) {
            const tags = tagsIn(card);
            for (const t of tags) if (noteLabel(t.id, t.label)) learned = true;
            if (tags.length) dressCard(card, tags);
            else undressCard(card);
        }
        return learned;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  A gallery's own tag list                                                │
    │                                                                          │
    │  Restyled where it stands rather than rebuilt. The site's chip carries    │
    │  the gallery count and five voting controls; replacing it would mean      │
    │  reimplementing tag voting or quietly dropping it. So the chip keeps its  │
    │  markup and takes the group's colour, and our own button joins the vote   │
    │  controls beside it.                                                     │
    ╚───────────────────────────────────────────────────────────────────────*/
    function decorateGalleryTags() {
        if (!pageGalleryId()) return false;
        let learned = false;

        for (const holder of document.querySelectorAll('[data-tag]')) {
            const a = holder.querySelector('a[href^="/tags/"]');
            if (!a || !isTagLink(a)) continue;
            const id = tagIdOf(a);
            const label = labelOf(a);
            if (!id || !label) continue;
            if (noteLabel(id, label)) learned = true;

            const g = groupOfTag(id);
            const fol = isFollowed(id);

            // Inline styles beat the site's utility classes without !important.
            // The guard is a data attribute rather than a read-back of the style,
            // because the browser normalises what we wrote ("#e74c3c" comes back
            // as "rgb(231, 76, 60)") and the comparison would never match.
            // The second test re-applies the colour if something else wiped the
            // inline style but left the element — another script on the page, or
            // a re-render that keeps the node. Without it the guard would hold a
            // stale "already done" for an anchor that plainly isn't.
            const want = g ? 'g:' + g.color : (fol ? 'f' : '-');
            if (a.dataset.niyat !== want || (want !== '-' && !a.style.boxShadow)) {
                a.style.boxShadow = g ? 'inset 0 0 0 2px ' + g.color
                    : (fol ? 'inset 0 0 0 1px ' + UNSORTED : '');
                a.style.background = g ? rgba(g.color, 0.18) : '';
                a.dataset.niyat = want;
            }

            let btn = holder.querySelector(':scope > .niyat-add');
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'niyat-add';
                btn.addEventListener('click', e => {
                    e.preventDefault();
                    e.stopPropagation();
                    openTagMenu(btn, id, label);
                });
                holder.appendChild(btn);
            }
            const mark = g ? '✓' : (fol ? '●' : '＋');
            if (btn.textContent !== mark) btn.textContent = mark;
            const wantColor = g ? g.color : (fol ? UNSORTED : '');
            if (btn.style.color !== wantColor) btn.style.color = wantColor;
            const wantTitle = g ? 'In ' + g.name
                : (fol ? 'Followed, no group yet' : 'Follow this tag');
            if (btn.title !== wantTitle) btn.title = wantTitle;
        }
        return learned;
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  The per-tag menu                                                        │
    ╚───────────────────────────────────────────────────────────────────────*/
    // `onDone` runs after an action has gone through and the page has been
    // repainted — the search results use it to catch up with a tag that has
    // just been followed or filed from one of their own rows.
    function openTagMenu(anchor, tagId, label, onDone) {
        document.querySelectorAll('.niyat-menu').forEach(m => m.remove());

        const menu = document.createElement('div');
        menu.className = 'niyat-menu';
        const id = String(tagId);
        const fol = isFollowed(id);
        const current = cfg.assign[id] || '';

        const head = document.createElement('div');
        head.className = 'niyat-menu-head';
        head.textContent = label;
        menu.appendChild(head);

        const note = document.createElement('div');
        note.className = 'niyat-menu-note';
        // Blocked outranks followed as the thing worth saying: it is why the
        // tag's galleries have stopped appearing, and blocking drops the follow.
        note.textContent = isBlocked(id) ? 'Blocked on the site'
            : fol ? 'Followed on the site' : 'Not followed yet';
        menu.appendChild(note);

        const act = (text, color, fn) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'niyat-menu-row';
            const dot = document.createElement('span');
            dot.className = 'niyat-dot';
            dot.style.background = color || 'transparent';
            row.appendChild(dot);
            row.appendChild(document.createTextNode(text));
            row.addEventListener('click', async () => {
                row.disabled = true;
                await fn();
                menu.remove();
                repaintAll();
                if (onDone) onDone();
            });
            menu.appendChild(row);
            return row;
        };

        // Picking a paint group follows the tag if it isn't followed yet — that
        // is the whole point: one click puts it on your cards and gives it a
        // colour. A block group needs no follow; fileTag does the blocking, and
        // picking the group a tag is already in takes it back out.
        for (const g of cfg.groups) {
            const here = current === g.id;
            const row = act(g.name + (here ? '  ✓' : ''), g.color, async () => {
                if (g.kind !== 'block' && !here && !fol
                    && !(await followTags([id]))) { toast(lastTrouble); return; }
                await fileTag(id, here ? '' : g.id);
            });
            if (g.kind === 'block') {
                row.title = here
                    ? 'Take it out of ' + g.name + ' and unblock it on the site'
                    : 'Block it on the site: its galleries leave every listing';
            }
        }

        if (!cfg.groups.length) {
            act('Make a group first…', '', async () => openSettings());
        }

        const sep = () => {
            const d = document.createElement('div');
            d.className = 'niyat-menu-sep';
            menu.appendChild(d);
        };
        sep();

        if (fol) {
            if (current) act('Move to unsorted', UNSORTED, async () => assignTag(id, ''));
            act('Unfollow on the site', '', async () => {
                if (!(await unfollowTags([id]))) toast(lastTrouble);
            });
        } else {
            act('Follow, leave unsorted', UNSORTED, async () => {
                if (!(await followTags([id]))) toast(lastTrouble);
            });
        }

        // The one-off, for a tag you want gone without filing it anywhere. A
        // block group is the other way round: it keeps a list you can read back.
        if (isBlocked(id)) {
            act('Unblock on the site', '', async () => {
                if (!(await unblockTags([id]))) { toast(lastTrouble); return; }
                if (cfg.assign[id] && groupOfTag(id)
                    && groupOfTag(id).kind === 'block') assignTag(id, '');
            });
        } else {
            act('Block on the site…', '#000', async () => {
                if (!confirm(
                    'Block ' + label + ' on Koakuma?\n\n' +
                    'This is the site’s own block, not a NiyaTags group: it hides ' +
                    'galleries with this tag from you. Undo it from this menu, or ' +
                    'in Koakuma’s own content settings.'
                )) return;
                if (!(await blockTags([id]))) { toast(lastTrouble); return; }
                assignTag(id, '');
            });
        }

        document.body.appendChild(menu);
        const r = anchor.getBoundingClientRect();
        menu.style.top = (r.bottom + scrollY + 4) + 'px';
        menu.style.left = Math.max(4, Math.min(r.left + scrollX, innerWidth - 240)) + 'px';

        setTimeout(() => {
            document.addEventListener('click', function off(e) {
                if (!menu.contains(e.target)) {
                    menu.remove();
                    document.removeEventListener('click', off, true);
                }
            }, true);
        }, 0);
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Toast                                                                   │
    ╚───────────────────────────────────────────────────────────────────────*/
    let toastTimer = null;
    function toast(msg) {
        if (!msg) return;
        let el = document.querySelector('.niyat-toast');
        if (!el) {
            el = document.createElement('div');
            el.className = 'niyat-toast';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.remove(), 5000);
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
                    <section class="niyat-sec niyat-migrate" hidden></section>
                    <section class="niyat-sec">
                        <label class="niyat-opt"><input type="checkbox" data-opt="replaceCardTags"> Replace the site's tag text on cards with chips</label>
                        <label class="niyat-opt"><input type="checkbox" data-opt="nsPrefix"> Show namespace initial on chips</label>
                    </section>
                    <section class="niyat-sec">
                        <h4>Follow a tag</h4>
                        <p class="niyat-hint">Following is the site's own list, shared with every
                           browser you sign in from. Press <strong>＋</strong> on a result and pick
                           a group: the tag is followed and coloured in one go.</p>
                        <div class="niyat-row">
                            <input type="text" class="niyat-search" placeholder="Start typing a tag…" autocomplete="off">
                        </div>
                        <div class="niyat-results"></div>
                    </section>
                    <section class="niyat-sec niyat-board"></section>
                </div>
                <footer class="niyat-foot">
                    <button type="button" class="niyat-sync">Re-read the site's lists</button>
                    <button type="button" class="niyat-reset">Reset groups and colours…</button>
                </footer>
            </div>`;
        document.body.appendChild(overlay);

        const $ = sel => overlay.querySelector(sel);
        const close = () => { overlay.remove(); modalRefresh = null; };
        $('.niyat-x').addEventListener('click', close);
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

        function setStatus(msg) { $('.niyat-status').textContent = msg || ''; }

        for (const box of overlay.querySelectorAll('[data-opt]')) {
            box.checked = !!cfg.opts[box.dataset.opt];
            box.addEventListener('change', () => {
                cfg.opts[box.dataset.opt] = box.checked;
                if (box.dataset.opt === 'replaceCardTags' && !box.checked) showSiteTags(document);
                saveCfg();
            });
        }

        /*── the board: unsorted, then one row per group ──*/
        function tagChip(id, label, g) {
            const chip = document.createElement('button');
            chip.type = 'button';
            // Blocking drops the follow, so every chip in a block group would
            // otherwise come out struck through and labelled "no longer
            // followed" — true, and the wrong thing to say: the tag is doing
            // exactly what it was put there to do.
            const gone = !isFollowed(id) && !isBlocked(id);
            chip.className = 'niyat-chip niyat-chip-sm' + (gone ? ' niyat-chip-lost' : '');
            chip.style.background = g ? g.color : isBlocked(id) ? BLOCKED : UNSORTED;
            chip.textContent = label || ('#' + id);
            chip.title = gone ? 'No longer followed on the site — click to deal with it'
                : isBlocked(id) ? 'Blocked on the site — click to unblock or file it'
                : 'Move to another group';
            chip.addEventListener('click', () => openTagMenu(chip, id, label || ('#' + id)));
            return chip;
        }

        // Everything the site has blocked that no block group of yours claims.
        // Without this the board hides them completely: they are not followed,
        // so Unsorted leaves them out, and nothing else lists them — which is
        // how you end up unable to see what you have blocked.
        function blockedLoose() {
            const mine = new Set();
            for (const g of cfg.groups) {
                if (g.kind === 'block') {
                    for (const id of tagsOfGroup(g.id)) mine.add(id);
                }
            }
            return Object.keys(blocked.tags || {})
                .filter(id => !mine.has(id))
                .sort((a, b) => (cfg.known[a] || a).localeCompare(cfg.known[b] || b));
        }

        function tagsOfGroup(gid) {
            const out = [];
            for (const [id, assigned] of Object.entries(cfg.assign)) {
                if (assigned === gid) out.push(id);
            }
            // Anything followed and unassigned is unsorted. A blocked tag is
            // not work waiting to be filed, so it stays out of the queue even
            // if the site still lists it as followed.
            if (gid === null) {
                for (const id of Object.keys(followed.tags || {})) {
                    if (!cfg.assign[id] && !isBlocked(id)) out.push(id);
                }
            }
            return [...new Set(out)].sort((a, b) =>
                (cfg.known[a] || a).localeCompare(cfg.known[b] || b));
        }

        // Which column is in the air. Scoped to a render: a drop rebuilds the
        // board, so a dragend arriving afterwards lands on a detached node and
        // has nothing left to clean up.
        let dragId = null;

        function renderBoard() {
            const host = $('.niyat-board');
            host.textContent = '';

            // `mode` is only read when there is no group: 'blocked' for the
            // leftovers the site is hiding, anything else for Unsorted.
            const column = (title, g, mode) => {
                const sec = document.createElement('div');
                sec.className = 'niyat-col' + (mode === 'blocked' ? ' niyat-col-blocked' : '');
                const ids = g ? tagsOfGroup(g.id)
                    : mode === 'blocked' ? blockedLoose() : tagsOfGroup(null);

                const head = document.createElement('div');
                head.className = 'niyat-col-head';

                if (g) {
                    const sw = document.createElement('input');
                    sw.type = 'color';
                    sw.value = g.color;
                    sw.addEventListener('change', () => { g.color = sw.value; saveCfg(); renderBoard(); });

                    const name = document.createElement('input');
                    name.type = 'text';
                    name.value = g.name;
                    name.className = 'niyat-gname';
                    name.addEventListener('change', () => { g.name = name.value; saveCfg(); });

                    const kind = document.createElement('button');
                    kind.type = 'button';
                    kind.className = 'niyat-kind niyat-kind-' + g.kind;
                    kind.textContent = g.kind;
                    kind.title = g.kind === 'block'
                        ? 'A block group hands its tags to the site\u2019s block list. '
                          + 'Click to make it paint cards again, which unblocks them.'
                        : 'Warn, then highlight, then block. Click to change: warn '
                          + 'groups sit above highlight groups whatever the order, '
                          + 'and a block group hides its galleries instead of '
                          + 'painting them.';
                    kind.addEventListener('click', async () => {
                        const next = KINDS[(KINDS.indexOf(g.kind) + 1) % KINDS.length];
                        // Crossing into or out of block is not a relabelling: it
                        // blocks or unblocks everything the group holds. Ask with
                        // the count, because one click can hide a lot of galleries.
                        const mine = tagsOfGroup(g.id);
                        const count = mine.length + (mine.length === 1 ? ' tag' : ' tags');
                        if (next === 'block' && mine.length) {
                            const todo = mine.filter(id => !isBlocked(id));
                            if (todo.length && !confirm(
                                'Make ' + g.name + ' a block group?\n\n'
                                + 'Its ' + count + ' will be blocked on Koakuma, so their '
                                + 'galleries drop out of every listing.'
                            )) return;
                            if (todo.length && !(await blockTags(todo))) {
                                toast(lastTrouble);
                                return;
                            }
                        } else if (g.kind === 'block' && mine.length) {
                            const todo = mine.filter(id => isBlocked(id));
                            if (todo.length && !confirm(
                                g.name + ' is a block group.\n\n'
                                + 'Changing it unblocks its ' + count + ' on Koakuma. '
                                + 'They are not re-followed, so they will not appear on '
                                + 'cards until you follow them again.'
                            )) return;
                            if (todo.length && !(await unblockTags(todo))) {
                                toast(lastTrouble);
                                return;
                            }
                        }
                        g.kind = next;
                        // It has changed ladders, so it moves: to the end of the
                        // warns, the top of the highlights, or in among the blocks.
                        cfg.groups = sortGroups(cfg.groups);
                        saveCfg();
                        renderBoard();
                    });

                    const del = document.createElement('button');
                    del.type = 'button';
                    del.textContent = '✕';
                    del.title = g.kind === 'block'
                        ? 'Delete this group and unblock its tags on the site.'
                        : 'Delete this group. Its tags stay followed and become unsorted.';
                    del.addEventListener('click', async () => {
                        // A deleted block group must not leave its blocks behind:
                        // they would keep hiding galleries with nothing left on
                        // screen to explain why, or to undo it.
                        if (g.kind === 'block') {
                            const todo = tagsOfGroup(g.id).filter(id => isBlocked(id));
                            if (todo.length) {
                                if (!confirm(
                                    'Delete ' + g.name + '?\n\n'
                                    + 'Its ' + todo.length
                                    + (todo.length === 1 ? ' tag' : ' tags')
                                    + ' will be unblocked on Koakuma, so their galleries '
                                    + 'come back to your listings.'
                                )) return;
                                if (!(await unblockTags(todo))) { toast(lastTrouble); return; }
                            }
                        }
                        for (const [id, assigned] of Object.entries(cfg.assign)) {
                            if (assigned === g.id) delete cfg.assign[id];
                        }
                        cfg.groups = cfg.groups.filter(x => x.id !== g.id);
                        saveCfg();
                        renderBoard();
                    });

                    // Each kind counts from one. A single run of numbers would
                    // call the first highlight group "3", which is true of the
                    // whole list and useless as advice: it can never be moved
                    // above a warn group, so its own ladder is the only one it
                    // competes on.
                    const sameKind = cfg.groups.filter(x => x.kind === g.kind);
                    const at = sameKind.indexOf(g);

                    const rank = document.createElement('span');
                    rank.className = 'niyat-rank niyat-rank-' + g.kind;
                    rank.textContent = String(at + 1);
                    rank.title = KIND_NAME[g.kind]
                        + ' priority ' + (at + 1) + ' of ' + sameKind.length
                        + (g.kind === 'warn' ? ''
                           : g.kind === 'block'
                             ? '. Order changes nothing here: a blocked gallery never arrives'
                             : ', behind every warn group');

                    const grip = document.createElement('span');
                    grip.className = 'niyat-grip';
                    grip.textContent = '\u2807';
                    grip.title = 'Drag to reorder';

                    // The arrows are not decoration: dragging needs a pointer and
                    // a steady hand, and these are the same move by keyboard.
                    const mover = (glyph, delta, label) => {
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'niyat-move';
                        b.textContent = glyph;
                        b.disabled = !canNudge(g, delta);
                        b.title = b.disabled
                            ? 'Already ' + label + ' of the '
                              + KIND_NAME[g.kind].toLowerCase() + ' groups'
                            : 'Move ' + label.replace('first', 'up').replace('last', 'down');
                        b.addEventListener('click', () => {
                            if (nudgeGroup(g, delta)) renderBoard();
                        });
                        return b;
                    };

                    head.append(grip, rank, sw, name, kind,
                                mover('\u25B2', -1, 'first'), mover('\u25BC', 1, 'last'), del);

                    /*── dragging a column to a new place in the queue ──*/
                    sec.draggable = true;
                    sec.dataset.gid = g.id;
                    // The colour well and the name box stay pointer tools; without
                    // this, a click-and-wobble in either starts a drag instead of
                    // opening the picker or placing the caret.
                    sw.draggable = false;
                    name.draggable = false;

                    sec.addEventListener('dragstart', e => {
                        dragId = g.id;
                        sec.classList.add('niyat-dragging');
                        if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = 'move';
                            // Firefox ignores a drag that carries no data at all.
                            try { e.dataTransfer.setData('text/plain', g.id); } catch (err) { /* fine */ }
                        }
                    });
                    sec.addEventListener('dragend', () => {
                        dragId = null;
                        sec.classList.remove('niyat-dragging');
                        for (const c of host.querySelectorAll('.niyat-col')) {
                            c.classList.remove('niyat-drop-above', 'niyat-drop-below');
                        }
                    });
                    sec.addEventListener('dragover', e => {
                        if (!dragId || dragId === g.id) return;
                        e.preventDefault();                 // this is a valid target
                        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                        const box = sec.getBoundingClientRect();
                        const above = e.clientY < box.top + box.height / 2;
                        sec.classList.toggle('niyat-drop-above', above);
                        sec.classList.toggle('niyat-drop-below', !above);
                    });
                    sec.addEventListener('dragleave', () => {
                        sec.classList.remove('niyat-drop-above', 'niyat-drop-below');
                    });
                    sec.addEventListener('drop', e => {
                        if (!dragId || dragId === g.id) return;
                        e.preventDefault();
                        const box = sec.getBoundingClientRect();
                        const above = e.clientY < box.top + box.height / 2;
                        // Dropped on the lower half means "after this one", which is
                        // the same as "before whatever follows it" — and before
                        // nothing at all when this is the last group.
                        const here = cfg.groups.findIndex(x => x.id === g.id);
                        const next = cfg.groups[here + 1];
                        const beforeId = above ? g.id : (next ? next.id : null);
                        moveGroupBefore(dragId, beforeId);
                        dragId = null;
                        // Either way: the board redraws, which also clears the
                        // edge marks a snapped-back drag leaves behind.
                        renderBoard();
                    });
                } else {
                    const h = document.createElement('h4');
                    // The count is the point of this column: it is the pile left
                    // to file, so say how big it is without making anyone count
                    // chips.
                    h.textContent = ids.length ? title + ' (' + ids.length + ')' : title;
                    head.appendChild(h);
                    const note = document.createElement('span');
                    note.className = 'niyat-kind niyat-bottom';
                    note.textContent = mode === 'blocked' ? 'hidden by the site'
                                                          : 'bottom priority';
                    note.title = mode === 'blocked'
                        ? 'Blocked on Koakuma, in no block group of yours. Their '
                          + 'galleries are already gone from every listing; file one '
                          + 'into a block group to keep it somewhere you can find it, '
                          + 'or click it to unblock.'
                        : 'Followed tags you have not filed yet. They chip in grey, '
                          + 'behind every group, however the groups below are ordered.';
                    head.appendChild(note);
                }
                sec.appendChild(head);

                const body = document.createElement('div');
                body.className = 'niyat-gtags';
                if (!ids.length) {
                    const empty = document.createElement('span');
                    empty.className = 'niyat-empty';
                    empty.textContent = g ? 'No tags yet.'
                        : mode === 'blocked' ? 'Nothing blocked.' : 'Nothing unsorted.';
                    body.appendChild(empty);
                } else {
                    for (const id of ids) body.appendChild(tagChip(id, cfg.known[id], g));
                }
                sec.appendChild(body);

                // A paint group's tags have to be followed to appear; a block
                // group's have to be blocked to do anything. Either way the
                // column is claiming something about the account, and the point
                // of the line is to admit when the claim is not true.
                if (g && g.kind === 'block') {
                    const loose = ids.filter(id => !isBlocked(id));
                    if (loose.length) {
                        const warn = document.createElement('div');
                        warn.className = 'niyat-lost';
                        warn.textContent = loose.length
                            + (loose.length === 1 ? ' tag is' : ' tags are')
                            + ' not blocked on the site yet, so their galleries still '
                            + 'show up.';
                        const fix = document.createElement('button');
                        fix.type = 'button';
                        fix.className = 'niyat-fixblock';
                        fix.textContent = 'Block ' + (loose.length === 1 ? 'it' : 'them')
                            + ' now';
                        fix.addEventListener('click', async () => {
                            fix.disabled = true;
                            if (!(await blockTags(loose))) toast(lastTrouble);
                            renderBoard();
                        });
                        warn.appendChild(document.createTextNode(' '));
                        warn.appendChild(fix);
                        sec.appendChild(warn);
                    }
                } else if (mode !== 'blocked') {
                    // Every tag in the blocked column is unfollowed by design,
                    // so the follow warning belongs to the other columns only.
                    const lost = ids.filter(id => !isFollowed(id)).length;
                    if (lost) {
                        const warn = document.createElement('div');
                        warn.className = 'niyat-lost';
                        warn.textContent = lost + (lost === 1 ? ' tag is' : ' tags are') +
                            ' no longer followed on the site, so it will not appear on cards.';
                        sec.appendChild(warn);
                    }
                }
                host.appendChild(sec);
            };

            // First, because it is the queue of work: the tags you follow and
            // have not given a meaning to yet. Its priority is the lowest there
            // is, which its head says rather than its position.
            column('Unsorted', null);

            const h4 = document.createElement('h4');
            h4.textContent = 'Groups, strongest first';
            host.appendChild(h4);

            const hint = document.createElement('p');
            hint.className = 'niyat-hint';
            hint.textContent = 'When a gallery carries tags from more than one group, the '
                + 'group highest here wins the ring around the card, and its chips come '
                + 'first along the bottom. Warn, highlight and block are separate '
                + 'ladders, each counting from 1: every warn group is ahead of every '
                + 'highlight group, whatever their numbers. Drag a column by its '
                + 'handle, or use the arrows \u2014 either way a group stays on its own '
                + 'ladder. Block does not paint anything: it hands its tags to the '
                + 'site\u2019s own block list, and order among block groups changes '
                + 'nothing, because a blocked gallery never reaches a listing.';
            host.appendChild(hint);

            // The list is already warn-then-highlight, so a heading at each
            // change of kind splits it into the two ladders without reordering
            // anything. A kind with no groups gets no heading.
            let shown = null;
            for (const g of cfg.groups) {
                if (g.kind !== shown) {
                    shown = g.kind;
                    const bh = document.createElement('div');
                    bh.className = 'niyat-blockhead';
                    const what = document.createElement('strong');
                    what.textContent = KIND_NAME[g.kind];
                    const note = document.createElement('span');
                    note.textContent = g.kind === 'warn'
                        ? 'ahead of every highlight group'
                        : g.kind === 'block'
                          ? 'not painted \u2014 these galleries never reach your listings'
                          : 'only once no warn group matches';
                    bh.append(what, note);
                    host.appendChild(bh);
                }
                column(g.name, g);
            }

            // Last, under the groups: what the site is hiding for you that none
            // of your groups accounts for. Only when there is something to show
            // or a block group to compare it against — someone who has never
            // blocked a tag does not need a column saying so.
            if (blockedLoose().length || cfg.groups.some(g => g.kind === 'block')) {
                column('Blocked', null, 'blocked');
            }

            const add = document.createElement('button');
            add.type = 'button';
            add.className = 'niyat-addgroup';
            add.textContent = '+ Add group';
            add.addEventListener('click', () => {
                cfg.groups.push({
                    id: newId(),
                    kind: 'highlight',
                    name: 'Group ' + (cfg.groups.length + 1),
                    color: PALETTE[cfg.groups.length % PALETTE.length],
                });
                // A new highlight group goes last, which sortGroups already
                // agrees with — run it anyway so there is one way in.
                cfg.groups = sortGroups(cfg.groups);
                saveCfg();
                renderBoard();
            });
            host.appendChild(add);
        }

        /*── tag search: follow and file in one click ──*/
        const search = $('.niyat-search');
        let searchTimer = null;
        search.addEventListener('input', () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => runSearch(search.value.trim()), 250);
        });

        async function runSearch(prefix) {
            const box = $('.niyat-results');
            if (prefix.length < 2) { box.textContent = ''; return; }
            let list = [];
            try {
                const r = await fetch(API + '/tags?filter[prefix]=' + encodeURIComponent(prefix),
                                      { headers: { Accept: 'application/vnd.api+json' } });
                const j = await r.json();
                list = (j.data || []).map(t => {
                    const a = t.attributes || {};
                    return {
                        id: String(t.id),
                        label: ((a.namespace ? a.namespace + ':' : '') + a.name).toLowerCase(),
                        count: a.count,
                        followed: !!(t.meta && t.meta.me && t.meta.me.followed),
                    };
                });
            } catch (e) {
                box.textContent = 'Tag search failed.';
                return;
            }
            box.textContent = '';
            if (!list.length) { box.textContent = 'Nothing matches.'; return; }
            for (const item of list) {
                const row = document.createElement('div');
                row.className = 'niyat-result';
                const ns = document.createElement('span');
                ns.className = 'niyat-ns';
                ns.textContent = item.label.split(':')[0];
                row.appendChild(ns);
                row.appendChild(document.createTextNode(
                    ' ' + item.label + (item.count != null ? '  (' + item.count + ')' : '') +
                    (isFollowed(item.id) || item.followed ? '  · followed' : '')));

                const add = document.createElement('button');
                add.type = 'button';
                add.textContent = '＋';
                add.title = 'Follow and file this tag';
                add.addEventListener('click', () => {
                    // Remember the label first: the menu's heading and the chip
                    // the board is about to draw both read it out of cfg.known.
                    noteLabel(item.id, item.label);
                    // The same menu this tag gets on a gallery page: every group
                    // in its own colour, and picking one follows the tag first if
                    // it needs it. The dropdown this replaces asked where the tag
                    // should land before you had found it — and offered a list of
                    // names with no colours, which is the one thing the groups are
                    // actually told apart by.
                    openTagMenu(add, item.id, item.label, () => {
                        const g = groupOfTag(item.id);
                        setStatus(
                            isBlocked(item.id)
                                ? item.label + ' is blocked on the site'
                                  + (g ? ', in ' + g.name + '.' : '.')
                            : !isFollowed(item.id) ? item.label + ' is not followed.'
                            : g ? item.label + ' is in ' + g.name + '.'
                                : item.label + ' is followed, unsorted.');
                        // Ask the site again rather than patch the row: the
                        // gallery count and the followed mark both came from it.
                        runSearch(search.value.trim());
                    });
                });
                row.appendChild(add);
                box.appendChild(row);
            }
        }

        /*── carrying v3 over ──*/
        function renderMigration() {
            const sec = $('.niyat-migrate');
            const legacy = cfg.legacy;
            if (!legacy || !legacy.length) { sec.hidden = true; sec.textContent = ''; return; }
            sec.hidden = false;
            sec.textContent = '';

            const h = document.createElement('h4');
            h.textContent = 'Carry over from version 3';
            sec.appendChild(h);

            const p = document.createElement('p');
            p.className = 'niyat-hint';
            p.textContent =
                'Version 3 kept its own tag lists. Version 4 colours the tags you follow on ' +
                'Koakuma, so these ' + legacy.length + ' ' +
                (legacy.length === 1 ? 'tag needs' : 'tags need') + ' following before they can ' +
                'appear again. Nothing is followed until you press the button.';
            sec.appendChild(p);

            const list = document.createElement('div');
            list.className = 'niyat-gtags';
            for (const item of legacy) {
                const g = groupById(item.group);
                const chip = document.createElement('span');
                chip.className = 'niyat-chip niyat-chip-sm';
                chip.style.background = g ? g.color : UNSORTED;
                chip.textContent = item.label;
                chip.title = g ? 'Will go to ' + g.name : 'Will be unsorted';
                list.appendChild(chip);
            }
            sec.appendChild(list);

            const row = document.createElement('div');
            row.className = 'niyat-row niyat-migrow';

            const go = document.createElement('button');
            go.type = 'button';
            go.textContent = 'Follow ' + legacy.length + (legacy.length === 1 ? ' tag' : ' tags');
            go.addEventListener('click', async () => {
                go.disabled = true;
                setStatus('Looking the tags up…');

                const resolved = [];
                const missing = [];
                for (const item of legacy) {
                    const hit = await resolveLabel(item.label);
                    if (hit) {
                        noteLabel(hit.id, hit.label);
                        resolved.push({ id: hit.id, group: item.group });
                    } else {
                        missing.push(item.label);
                    }
                }

                if (!resolved.length) {
                    cfg.legacy = null;
                    cfg.migrated = true;
                    saveCfg();
                    renderMigration();
                    setStatus('None of those tags exist on Koakuma any more.');
                    return;
                }

                setStatus('Following ' + resolved.length + '…');
                const ok = await followTags(resolved.map(r => r.id));
                if (!ok) {
                    setStatus(lastTrouble || 'Could not follow those tags.');
                    go.disabled = false;
                    return;
                }
                for (const r of resolved) if (r.group) cfg.assign[r.id] = r.group;
                cfg.legacy = null;
                cfg.migrated = true;
                saveCfg();
                for (const key of DEAD_KEYS) dropKey(key);
                await refreshFollowed(true);
                renderMigration();
                renderBoard();
                setStatus('Followed ' + resolved.length + '.' +
                    (missing.length ? ' Not found: ' + missing.join(', ') + '.' : ''));
            });

            const skip = document.createElement('button');
            skip.type = 'button';
            skip.textContent = 'Skip';
            skip.title = 'Keep the groups, follow nothing.';
            skip.addEventListener('click', () => {
                cfg.legacy = null;
                cfg.migrated = true;
                saveCfg();
                renderMigration();
                setStatus('Nothing was followed. Your groups and colours are still here.');
            });

            row.append(go, skip);
            sec.appendChild(row);
        }

        /*── footer ──*/
        $('.niyat-sync').addEventListener('click', async () => {
            setStatus('Reading your followed and blocked tags…');
            const ok = await refreshFollowed(true);
            const okBlocked = await refreshBlocked(true);
            renderBoard();
            const nBlocked = Object.keys(blocked.tags || {}).length;
            setStatus(!ok ? 'Could not read the list — are you signed in?'
                : 'You follow ' + Object.keys(followed.tags || {}).length + ' tags'
                  + (okBlocked
                     ? (nBlocked ? ' and block ' + nBlocked + '.' : ' and block none.')
                     : '. Could not read the block list.'));
        });

        // Local only. Unfollowing is the site's business, and silently undoing a
        // follow list that syncs to your other devices would be a nasty surprise
        // from a button labelled "reset".
        $('.niyat-reset').addEventListener('click', () => {
            const n = cfg.groups.length;
            if (!confirm(
                'Delete NiyaTags’ groups and colours?\n\n' +
                '• ' + n + ' group' + (n === 1 ? '' : 's') + ' and which tags are in them\n' +
                '• the remembered tag names\n' +
                '• anything left over from v2 and v3\n\n' +
                'Your followed tags on Koakuma are NOT touched — they stay followed and keep ' +
                'showing on cards, just without colours. Unfollow from Library › Followed ' +
                'tags, or one at a time from a gallery page.\n\n' +
                'Your visited history is a separate script and is not touched.'
            )) return;

            cfg = normalize(null);
            cfg.migrated = true;
            try { GM_setValue(CFG_KEY, cfg); } catch (e) {
                console.warn('NiyaTags: could not clear storage.', e);
            }
            for (const key of DEAD_KEYS.concat([BAK_KEY])) dropKey(key);
            document.querySelectorAll(CARD).forEach(undressCard);
            showSiteTags(document);
            repaintAll();
            renderMigration();
            renderBoard();
            setStatus('Groups and colours deleted. Your followed tags are untouched.');
        });

        modalRefresh = () => { renderMigration(); renderBoard(); };
        renderMigration();
        renderBoard();

        // A listing with cards but no tags on any of them is the one site setting
        // this whole script depends on being turned off.
        const cards = document.querySelectorAll(CARD);
        if (cards.length && ![...cards].some(c => tagsIn(c).length) &&
            Object.keys(followed.tags || {}).length) {
            setStatus('No tags on any card here — check Settings › Display › Gallery cards › Tags is not "None".');
        } else if (!Object.keys(followed.tags || {}).length) {
            setStatus('You follow no tags yet. Search for one above, or press ＋ on a gallery page.');
        }

        refreshFollowed(false).then(ok => { if (ok) renderBoard(); });
        // The block columns are assertions about the account, so check them
        // against the site rather than trusting what we last wrote down.
        refreshBlocked(false).then(ok => { if (ok) renderBoard(); });
    }

    function dropKey(key) {
        try {
            if (typeof GM_deleteValue === 'function') GM_deleteValue(key);
            else GM_setValue(key, undefined);
        } catch (e) { /* nothing worth saying */ }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  The button that opens it                                                │
    ╚───────────────────────────────────────────────────────────────────────*/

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
        let btn = document.querySelector('.niyat-open');
        if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'niyat-open';
            btn.textContent = '\u{1F3F7}';
            btn.title = 'NiyaTags settings';
            btn.style.order = '2';   // after NiyaVisited's eye
            btn.addEventListener('click', openSettings);
        }

        // Re-checked on every call, not just the first: the home page rebuilds
        // its strip as the carousel moves, which throws the button away. The
        // corner is the fallback for any page that has no strip at all.
        const slot = toolSlot();
        if (slot) {
            btn.classList.add('niyat-open-inline');
            if (btn.parentElement !== slot) slot.appendChild(btn);
        } else {
            btn.classList.remove('niyat-open-inline');
            if (btn.parentElement !== document.body) document.body.appendChild(btn);
        }
        const pending = !!(cfg.legacy && cfg.legacy.length);
        btn.classList.toggle('niyat-open-dot', pending);
        if (pending) btn.title = 'NiyaTags — tags from version 3 are waiting';
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Styles                                                                  │
    ╚───────────────────────────────────────────────────────────────────────*/
    function rgba(hex, a) {
        const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
        if (!m) return hex;
        return 'rgba(' + parseInt(m[1], 16) + ', ' + parseInt(m[2], 16) + ', ' +
               parseInt(m[3], 16) + ', ' + a + ')';
    }

    const style = document.createElement('style');
    style.textContent = `
        .niyat-gone { display: none !important; }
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
        .niyat-chip-unsorted { color: #f4f4f6; font-weight: 500; }
        /* The same chip as on a card, a little roomier: in settings it is a
           click target that opens the tag menu, not just a label. */
        .niyat-chip-sm { cursor: pointer; pointer-events: auto; border: 0;
                         padding: 3px 7px; border-radius: 4px;
                         font: 700 11px/1.5 system-ui, sans-serif; }
        .niyat-chip-lost { opacity: 0.45; text-decoration: line-through; }
        .niyat-add {
            margin-left: 2px; cursor: pointer;
            background: none; border: 0; font: 700 12px/1 system-ui, sans-serif;
            color: inherit; opacity: 0.75;
        }
        .niyat-add:hover { opacity: 1; }
        .niyat-menu {
            position: absolute; z-index: 100000; min-width: 210px;
            background: #1b1b1f; color: #eee; border: 1px solid #3a3a42;
            border-radius: 6px; padding: 4px; box-shadow: 0 8px 28px rgba(0,0,0,0.5);
        }
        .niyat-menu-head { padding: 4px 8px 0; font: 600 12px/1.3 system-ui, sans-serif; }
        .niyat-menu-note { padding: 0 8px 4px; font: 400 11px/1.3 system-ui, sans-serif; color: #9a9aa5; }
        .niyat-menu-sep { height: 1px; background: #2f2f37; margin: 4px 2px; }
        .niyat-menu-row {
            display: flex; align-items: center; gap: 6px; width: 100%;
            background: none; border: 0; color: inherit; cursor: pointer;
            padding: 5px 8px; border-radius: 4px; font: 500 13px/1.2 system-ui, sans-serif;
            text-align: left;
        }
        .niyat-menu-row:hover { background: #2c2c33; }
        .niyat-menu-row[disabled] { opacity: 0.5; cursor: default; }
        .niyat-dot { width: 10px; height: 10px; border-radius: 50%; flex: none;
                     box-shadow: inset 0 0 0 1px rgba(255,255,255,0.25); }
        .niyat-toast {
            position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%);
            z-index: 100001; max-width: 90vw;
            background: #2a1b1b; color: #ffd9d9; border: 1px solid #5a3030;
            border-radius: 6px; padding: 8px 12px;
            font: 500 13px/1.4 system-ui, sans-serif;
        }
        .niyat-open {
            position: fixed; right: 16px; bottom: 72px; z-index: 99998;
            width: 40px; height: 40px; border-radius: 50%; cursor: pointer;
            border: 1px solid #3a3a42; background: #1b1b1f; color: #eee; font-size: 18px;
        }
        .niyat-open-inline {
            position: static; width: auto; height: auto; border-radius: 6px;
            padding: 2px 9px; margin: 0; font-size: 16px; line-height: 1.5;
            border: 1px solid #4a4a56; background: #24242b; color: #eee;
            opacity: 1;
        }
        .niyat-open-inline:hover { background: #32323c; border-color: #6a6a7a; }
        /* Pushed to the far end of the strip by the auto margin, which is the
           only thing here that depends on the row being a flex container. */
        .niya-tools {
            margin-left: auto; display: flex; align-items: center;
            gap: 5px; padding-left: 14px; flex: none;
        }
        .niyat-open-dot { position: relative; }
        .niyat-open-dot::after {
            content: ''; position: absolute; top: 2px; right: 2px;
            width: 9px; height: 9px; border-radius: 50%;
            background: #e74c3c; border: 1px solid #1b1b1f;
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
        .niyat-migrow { margin-top: 8px; }
        .niyat-row input[type=text] {
            flex: 1; min-width: 0; padding: 6px 8px; border-radius: 5px;
            border: 1px solid #3a3a42; background: #101014; color: inherit;
        }
        .niyat-col { border: 1px solid #262630; border-radius: 7px; padding: 7px 9px;
                     margin-bottom: 8px; background: #17171b; }
        .niyat-col-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

        /*── reordering the groups ──*/
        .niyat-grip {
            cursor: grab; color: #70707c; font-size: 15px; line-height: 1;
            padding: 0 1px; user-select: none;
        }
        .niyat-col:active .niyat-grip { cursor: grabbing; }
        .niyat-rank {
            min-width: 17px; height: 17px; border-radius: 50%; flex: none;
            display: inline-flex; align-items: center; justify-content: center;
            background: #262630; color: #9a9aa5;
            font: 700 10px/1 system-ui, sans-serif;
        }
        /* Warn numbers read a little hotter, so the two ladders don't look like
           one run of numbers that happens to restart. */
        .niyat-rank-warn { background: #3a2626; color: #ffb4a8; }
        /* Block is the coldest of the three: nothing it holds is on screen. */
        .niyat-rank-block { background: #1d1d26; color: #6f6f7d; }
        .niyat-kind-block { color: #8a8a96; }
        .niyat-fixblock {
            margin-left: 2px; cursor: pointer; border: 1px solid #4a3a22;
            background: #2a2015; color: #ffcc77; border-radius: 4px;
            padding: 1px 6px; font: 600 11px/1.5 system-ui, sans-serif;
        }
        .niyat-fixblock:disabled { opacity: 0.5; cursor: default; }
        .niyat-blockhead {
            display: flex; align-items: baseline; gap: 7px;
            margin: 10px 0 5px; padding-bottom: 3px;
            border-bottom: 1px solid #262630;
        }
        .niyat-blockhead strong {
            font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em;
        }
        .niyat-blockhead span { font-size: 11px; color: #70707c; }
        .niyat-blockhead:first-of-type { margin-top: 2px; }
        /* Narrow, because two of them ride in every column head. */
        .niyat-move { padding: 2px 5px !important; font-size: 10px; line-height: 1; }
        .niyat-move:disabled { opacity: 0.3; cursor: default; }
        /* The column being dragged stays visible but clearly lifted out. */
        .niyat-col.niyat-dragging { opacity: 0.4; }
        /* Where it would land, drawn on the column it is over rather than as a
           separate line, which would reflow the board under the pointer. */
        .niyat-col.niyat-drop-above { box-shadow: inset 0 3px 0 0 #6cb6ff; }
        .niyat-col.niyat-drop-below { box-shadow: inset 0 -3px 0 0 #6cb6ff; }
        .niyat-col-head h4 { margin: 0; }
        .niyat-gname { padding: 4px 6px; border-radius: 5px; border: 1px solid #3a3a42;
                       background: #101014; color: inherit; width: 150px; }
        .niyat-kind { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
        /* Not a kind you can toggle, so it is dimmer than the warn/highlight
           button it sits in the same slot as. */
        .niyat-bottom { color: #70707c; }
        /* Set apart from the group columns: this one is the site's state, not a
           rung you can drag, and nothing in it is yours to reorder. */
        .niyat-col-blocked { border-left: 2px solid #3a3a44; padding-left: 8px; }
        .niyat-gtags { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 7px; }
        .niyat-empty { font-size: 12px; color: #70707c; }
        .niyat-lost { margin-top: 6px; font-size: 11px; color: #ffcc77; }
        .niyat-addgroup { background: none; border: 1px dashed #4a4a55; color: #bbb;
                          border-radius: 5px; padding: 4px 8px; cursor: pointer; }
        .niyat-result { display: flex; align-items: center; gap: 6px; padding: 3px 0; font-size: 13px; }
        .niyat-result button { margin-left: auto; background: none; border: 0; color: inherit;
                               cursor: pointer; font-size: 15px; }
        .niyat-ns { font-size: 10px; text-transform: uppercase; color: #9a9aa5;
                    border: 1px solid #3a3a42; border-radius: 3px; padding: 0 4px; }
        /* The column's own controls: the kind toggle and the delete cross.
           A tag chip is a button in here too, and it is not one of these —
           it carries its group's colour and needs the dark text that goes
           with it, the same text a chip on a card gets. Without the :not()
           this rule's extra specificity repainted it white and gave it a
           border, so the chip in settings looked nothing like the real one. */
        .niyat-col button:not(.niyat-chip):not(.niyat-fixblock), .niyat-foot button {
            background: none; border: 1px solid #3a3a42; color: inherit;
            border-radius: 5px; padding: 4px 8px; cursor: pointer;
        }
        .niyat-row button { background: none; border: 1px solid #3a3a42; color: inherit;
                            border-radius: 5px; padding: 4px 10px; cursor: pointer; }

    `;
    (document.head || document.documentElement).appendChild(style);

    /*───────────────────────────────────────────────────────────────────────╗
    │  Painting, all of it                                                     │
    ╚───────────────────────────────────────────────────────────────────────*/
    function repaintAll() {
        const a = paintCards();
        const b = decorateGalleryTags();
        // A label we hadn't seen before is worth keeping, but saving from inside
        // paint would recurse through saveCfg, so write it straight out.
        if (a || b) {
            try { GM_setValue(CFG_KEY, cfg); } catch (e) { /* not important */ }
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Cross-tab sync                                                          │
    ╚───────────────────────────────────────────────────────────────────────*/
    if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(CFG_KEY, (n, o, v, remote) => {
            if (!remote) return;
            cfg = normalize(v);
            repaintAll();
            if (modalRefresh) modalRefresh();
        });
        GM_addValueChangeListener(FOL_KEY, (n, o, v, remote) => {
            if (!remote) return;
            followed = v || { ts: 0, tags: {} };
            repaintAll();
            if (modalRefresh) modalRefresh();
        });
        // Blocking in one tab has to reach the board open in another, or that
        // board goes on offering to block a tag the site has already taken.
        GM_addValueChangeListener(BLK_KEY, (n, o, v, remote) => {
            if (!remote) return;
            blocked = (v && typeof v === 'object' && v.tags) ? v : { ts: 0, tags: {} };
            if (modalRefresh) modalRefresh();
        });
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Run                                                                     │
    ╚───────────────────────────────────────────────────────────────────────*/
    mountButton();
    repaintAll();
    refreshFollowed(false);

    let pending = null;
    const main = document.querySelector('main') || document.body;
    new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => {
            pending = null;
            mountButton();
            repaintAll();
        }, 250);
    }).observe(main, { childList: true, subtree: true });
})();
