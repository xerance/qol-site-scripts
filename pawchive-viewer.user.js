// ==UserScript==
// @name         PawchiveViewer
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      1.0.0
// @description  pawchive.pw post pages: click an image or video to open it in a full-screen viewer. Page through the post with the arrows or ←/→, double-click toggles fullscreen, and it only closes with its X button.
// @match        *://pawchive.pw/*
// @match        *://*.pawchive.pw/*
// @author       xerance
// @license      MIT
// @run-at       document-start
// @grant        none
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/pawchive-viewer.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/pawchive-viewer.user.js
// ==/UserScript==

(function () {
    'use strict';

    /*───────────────────────────────────────────────────────────────────────╗
    │  Settings                                                                │
    ╚───────────────────────────────────────────────────────────────────────*/
    const CLOSE_ON_ESCAPE   = false; // true: Escape closes the viewer too (it always leaves fullscreen first)
    const CLOSE_ON_BACKDROP = false; // true: a click on the dark area around the picture closes it
    const WRAP              = false; // true: → on the last item goes back to the first, and ← the other way
    const AUTOPLAY          = true;  // a video starts playing when it's shown in the viewer
    const PRELOAD           = 2;     // full-size images fetched ahead (and behind) of the one on screen
    const CONTROLS_STRIP    = 48;    // px at the bottom of an inline video left to its own controls
    const IDLE_MS           = 2500;  // the toolbar and arrows fade after this long without the mouse moving; 0 keeps them

    // What counts as an item, in page order: the post's file thumbnails and its
    // inline video players (plain MP4 or the site's HLS streams, usually wrapped
    // in a Plyr player once the page has run). A file with no full-size copy —
    // a post's cover image, often — is a bare <img> with no link around it; it
    // is shown as it is, so it still takes its place when paging through.
    const BARE_SEL = '.post__files .post__thumbnail > figure > img';
    const ITEM_SEL = '.post__files a.fileThumb, video.post__video, ' + BARE_SEL;
    const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv)$/i;

    let root = null;      // the overlay, only in the DOM while open
    let items = [];
    let index = -1;
    let parked = null;    // { video, placeholder } — a page video on loan to the viewer
    let savedOverflow = '';
    let touchX = null;

    /*───────────────────────────────────────────────────────────────────────╗
    │  Items                                                                   │
    ╚───────────────────────────────────────────────────────────────────────*/
    function nameFromUrl(url) {
        try {
            const u = new URL(url, location.href);
            return u.searchParams.get('f') || decodeURIComponent(u.pathname.split('/').pop());
        } catch (e) { return ''; }
    }

    function describe(el) {
        if (el.tagName === 'VIDEO') {
            const video = el;
            // A Plyr-wrapped video is borrowed together with its player, so its
            // controls keep working in the viewer.
            el = video.closest('.plyr') || video;
            const sum = el.closest('li') && el.closest('li').querySelector('summary');
            const name = sum ? (sum.firstChild && sum.firstChild.nodeType === 3 ? sum.firstChild.textContent : sum.textContent).trim() : '';
            const src = video.querySelector('source');
            const url = (src && src.src) || video.currentSrc || video.src || '';
            return { kind: 'pagevideo', el, video, name, href: /\.m3u8(\?|$)/i.test(url) ? '' : url };
        }
        if (el.tagName === 'IMG') {
            const src = el.currentSrc || el.src || el.getAttribute('data-src') || '';
            return { kind: 'image', el, name: nameFromUrl(src), href: src, thumb: '' };
        }
        const href = el.href;
        const name = el.getAttribute('download') || nameFromUrl(href);
        const img = el.querySelector('img');
        const thumb = img ? (img.getAttribute('src') || img.getAttribute('data-src') || '') : '';
        const kind = VIDEO_EXT.test(name) || VIDEO_EXT.test(new URL(href).pathname) ? 'video' : 'image';
        return { kind, el, name, href, thumb };
    }

    const collect = () => [...document.querySelectorAll(ITEM_SEL)].map(describe);

    /*───────────────────────────────────────────────────────────────────────╗
    │  Overlay                                                                 │
    ╚───────────────────────────────────────────────────────────────────────*/
    const CSS = `
.post__files .post__thumbnail > figure > img{cursor:zoom-in}
.pwv-root{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.97);color:#eee;
  font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;user-select:none;-webkit-user-select:none}
.pwv-stage{position:absolute;inset:0;display:flex;overflow:hidden}
.pwv-stage>*{margin:auto;display:block}
.pwv-root img.pwv-media{max-width:100vw;max-height:100vh;width:auto;height:auto;object-fit:contain;cursor:default}
.pwv-root video.pwv-media{width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;
  object-fit:contain;background:#000;margin:0!important;border:0!important;border-radius:0!important}
.pwv-root .plyr.pwv-media{width:100vw!important;height:100vh!important;max-width:none!important;margin:0!important;border-radius:0!important}
.pwv-root .plyr.pwv-media .plyr__video-wrapper{height:100%!important;padding:0!important;aspect-ratio:auto!important}
.pwv-root .plyr.pwv-media video{width:100%!important;height:100%!important;max-height:none!important;object-fit:contain}
.pwv-root.pwv-zoom .pwv-stage{overflow:auto}
.pwv-root.pwv-zoom img.pwv-media{max-width:none;max-height:none;cursor:grab}
.pwv-root.pwv-drag img.pwv-media{cursor:grabbing}
.pwv-bar{position:absolute;top:0;left:0;right:0;display:flex;align-items:center;gap:10px;padding:8px 60px 8px 12px;
  background:linear-gradient(rgba(0,0,0,.75),rgba(0,0,0,0));pointer-events:none;transition:opacity .2s}
.pwv-bar>*{pointer-events:auto}
.pwv-count{font-weight:600;white-space:nowrap}
.pwv-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.8;min-width:0}
.pwv-tool{flex:none;color:#eee;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.2);border-radius:6px;
  padding:3px 9px;font:inherit;font-size:13px;text-decoration:none;cursor:pointer}
.pwv-tool:hover{background:rgba(255,255,255,.25)}
.pwv-tool[hidden]{display:none}
.pwv-status{opacity:.7;font-size:12px;white-space:nowrap}
.pwv-btn{position:absolute;display:flex;align-items:center;justify-content:center;border:0;padding:0;cursor:pointer;
  color:#fff;background:rgba(0,0,0,.45);border-radius:50%;transition:background .15s,opacity .2s}
.pwv-btn:hover{background:rgba(255,255,255,.22)}
.pwv-btn[disabled]{opacity:.15;cursor:default}
.pwv-close{top:8px;right:10px;width:40px;height:40px;font-size:22px;z-index:2}
.pwv-prev,.pwv-next{top:50%;width:52px;height:52px;margin-top:-26px;font-size:34px;line-height:1}
.pwv-prev{left:12px}.pwv-next{right:12px}
.pwv-root.pwv-isvideo .pwv-prev,.pwv-root.pwv-isvideo .pwv-next{margin-top:-60px}
.pwv-root.pwv-idle .pwv-bar,.pwv-root.pwv-idle .pwv-prev,.pwv-root.pwv-idle .pwv-next{opacity:0}
.pwv-root.pwv-idle{cursor:none}
.pwv-msg{color:#ccc;text-align:center;padding:20px}
.pwv-msg a{color:#8cf}
@media (max-width:600px){.pwv-prev,.pwv-next{width:40px;height:40px;margin-top:-20px;font-size:26px}.pwv-hint{display:none}}
`;

    function injectCss() {
        if (document.getElementById('pwv-css')) return;
        const s = document.createElement('style');
        s.id = 'pwv-css';
        s.textContent = CSS;
        (document.head || document.documentElement).appendChild(s);
    }

    function build() {
        injectCss();
        root = document.createElement('div');
        root.className = 'pwv-root';
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-modal', 'true');
        root.setAttribute('aria-label', 'Media viewer');
        root.innerHTML = `
<div class="pwv-stage"></div>
<div class="pwv-bar">
  <span class="pwv-count"></span><span class="pwv-name"></span>
  <span class="pwv-status"></span>
  <button class="pwv-tool" data-act="zoom" title="Actual size / fit (Z)">1:1</button>
  <a class="pwv-tool" data-act="orig" target="_blank" rel="noopener noreferrer" title="Open the original file in a new tab">Original ↗</a>
  <span class="pwv-status pwv-hint">←/→ browse · double-click fullscreen</span>
</div>
<button class="pwv-btn pwv-prev" data-act="prev" title="Previous (←)" aria-label="Previous">‹</button>
<button class="pwv-btn pwv-next" data-act="next" title="Next (→)" aria-label="Next">›</button>
<button class="pwv-btn pwv-close" data-act="close" title="Close" aria-label="Close">✕</button>`;
        root.addEventListener('touchstart', (e) => {
            touchX = e.touches.length === 1 && !root.classList.contains('pwv-zoom') && !isVideo() ? e.touches[0].clientX : null;
        }, { passive: true });
        root.addEventListener('touchend', (e) => {
            if (touchX == null) return;
            const dx = e.changedTouches[0].clientX - touchX;
            touchX = null;
            if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
        });
        root.addEventListener('mousemove', wake);
        // Clicks let through to a borrowed player stop here, short of the document.
        root.addEventListener('click', (e) => e.stopPropagation());
        root.addEventListener('mousedown', (e) => e.stopPropagation());
        root.addEventListener('mouseup', (e) => e.stopPropagation());
        // At 1:1, drag the picture to pan around it.
        root.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || !root.classList.contains('pwv-zoom') || e.target.tagName !== 'IMG') return;
            e.preventDefault();
            const stage = $('.pwv-stage');
            const x0 = e.clientX + stage.scrollLeft, y0 = e.clientY + stage.scrollTop;
            root.classList.add('pwv-drag');
            const move = (m) => { stage.scrollLeft = x0 - m.clientX; stage.scrollTop = y0 - m.clientY; };
            const up = () => {
                root && root.classList.remove('pwv-drag');
                window.removeEventListener('mousemove', move, true);
                window.removeEventListener('mouseup', up, true);
            };
            window.addEventListener('mousemove', move, true);
            window.addEventListener('mouseup', up, true);
        });
        document.body.appendChild(root);
    }

    const $ = (sel) => root.querySelector(sel);
    const isVideo = () => !!(items[index] && items[index].kind !== 'image');

    // Hide the toolbar and arrows once the mouse has been still for a moment,
    // so they don't sit on the picture; any movement brings them back. Not while
    // the pointer rests on them, and not over a paused video (its controls are
    // what you're about to use).
    let idleTimer = 0;
    function wake() {
        if (!root) return;
        root.classList.remove('pwv-idle');
        clearTimeout(idleTimer);
        if (IDLE_MS > 0) idleTimer = setTimeout(() => {
            if (!root || root.querySelector('.pwv-bar:hover, .pwv-btn:hover')) return;
            const v = root.querySelector('.pwv-stage video');
            if (!v || !v.paused) root.classList.add('pwv-idle');
        }, IDLE_MS);
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Showing an item                                                         │
    ╚───────────────────────────────────────────────────────────────────────*/
    // A page video is moved into the viewer rather than copied: the site attaches
    // hls.js to that element, and a copy would have no stream. Moving it in one
    // synchronous step doesn't pause it or detach its source.
    function returnVideo() {
        if (!parked) return;
        const { el, video, placeholder } = parked;
        parked = null;
        video.pause();
        el.classList.remove('pwv-media');
        if (placeholder.parentNode) placeholder.parentNode.replaceChild(el, placeholder);
        else el.remove();
    }

    function setStatus(t) { if (root) $('.pwv-status').textContent = t || ''; }

    function show(i) {
        if (!items.length) return;
        if (WRAP) i = (i + items.length) % items.length;
        if (i < 0 || i >= items.length) return;
        index = i;
        const it = items[i];
        const stage = $('.pwv-stage');

        returnVideo();
        stage.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); });
        stage.textContent = '';
        root.classList.remove('pwv-zoom', 'pwv-idle');
        root.classList.toggle('pwv-isvideo', it.kind !== 'image');
        setStatus('');

        $('.pwv-count').textContent = items.length > 1 ? `${i + 1} / ${items.length}` : '';
        $('.pwv-name').textContent = it.name || '';
        $('.pwv-name').title = it.name || '';
        const orig = $('[data-act="orig"]');
        orig.hidden = !it.href;
        if (it.href) orig.href = it.href;
        $('[data-act="zoom"]').hidden = it.kind !== 'image';
        $('.pwv-prev').disabled = !WRAP && i === 0;
        $('.pwv-next').disabled = !WRAP && i === items.length - 1;
        $('.pwv-prev').hidden = $('.pwv-next').hidden = items.length < 2;

        if (it.kind === 'image') {
            const img = document.createElement('img');
            img.className = 'pwv-media';
            img.alt = it.name || '';
            img.draggable = false;
            // The thumbnail is already in cache: show it at once, swap in the full file when it lands.
            if (it.thumb) img.src = it.thumb;
            stage.appendChild(img);
            setStatus('loading…');
            const full = new Image();
            full.onload = () => {
                if (items[index] !== it) return;
                img.src = it.href;
                setStatus('');
            };
            full.onerror = () => {
                if (items[index] !== it) return;
                setStatus('');
                stage.textContent = '';
                const m = document.createElement('div');
                m.className = 'pwv-msg';
                m.innerHTML = 'This file didn\'t load. <a target="_blank" rel="noopener noreferrer">Open it directly ↗</a>';
                m.querySelector('a').href = it.href;
                stage.appendChild(m);
            };
            full.src = it.href;
            if (!it.thumb) img.src = it.href;
        } else if (it.kind === 'pagevideo') {
            const { el, video } = it;
            const ph = document.createElement('div');
            ph.className = 'pwv-placeholder';
            ph.style.cssText = `width:${el.offsetWidth}px;height:${el.offsetHeight}px;max-width:100%;margin:0 auto;background:#000`;
            el.parentNode.replaceChild(ph, el);
            parked = { el, video, placeholder: ph };
            el.classList.add('pwv-media');
            stage.appendChild(el);
            if (AUTOPLAY) { const r = video.play(); if (r && r.catch) r.catch(() => {}); }
        } else {
            const v = document.createElement('video');
            v.className = 'pwv-media';
            v.controls = true;
            v.playsInline = true;
            v.src = it.href;
            stage.appendChild(v);
            if (AUTOPLAY) { const r = v.play(); if (r && r.catch) r.catch(() => {}); }
        }
        preload(i);
        wake();
    }

    function preload(i) {
        for (let d = 1; d <= PRELOAD; d++) {
            for (const j of [i + d, i - d]) {
                const it = items[WRAP ? (j + items.length) % items.length : j];
                if (it && it.kind === 'image' && !it.preloaded) { it.preloaded = true; new Image().src = it.href; }
            }
        }
    }

    function go(step) { if (root) show(index + step); }

    function open(el) {
        items = collect();
        const i = items.findIndex((it) => it.el === el || it.video === el);
        if (i < 0) return false;
        if (!root) {
            build();
            savedOverflow = document.documentElement.style.overflow;
            document.documentElement.style.overflow = 'hidden';
        }
        show(i);
        return true;
    }

    function close() {
        if (!root) return;
        if (document.fullscreenElement && root.contains(document.fullscreenElement)) document.exitFullscreen().catch(() => {});
        returnVideo();
        root.querySelectorAll('video').forEach((v) => v.pause());
        root.remove();
        root = null;
        items = [];
        index = -1;
        clearTimeout(idleTimer);
        document.documentElement.style.overflow = savedOverflow;
    }

    function toggleFullscreen() {
        if (!root) return;
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    }

    function toggleZoom() {
        if (!root || isVideo()) return;
        root.classList.toggle('pwv-zoom');
        const stage = $('.pwv-stage');
        const img = stage.querySelector('img');
        if (root.classList.contains('pwv-zoom') && img) {
            // Start the 1:1 view centred on the picture, not at its top-left corner.
            stage.scrollLeft = (img.offsetWidth - stage.clientWidth) / 2;
            stage.scrollTop = (img.offsetHeight - stage.clientHeight) / 2;
        }
    }

    /*───────────────────────────────────────────────────────────────────────╗
    │  Events — all on window, capture phase, registered at document-start     │
    │  so they run before the site's (and its popunder's) own listeners.       │
    ╚───────────────────────────────────────────────────────────────────────*/
    const inRoot = (t) => !!(root && t && root.contains(t));

    window.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;

        if (inRoot(t)) {
            // Nothing inside the viewer reaches the page: the ad script listens on
            // the document for any click. A click inside a borrowed Plyr player is
            // let through to the player and stopped at the viewer's edge instead
            // (see build), since Plyr's controls listen on its own elements.
            if (t.closest('[data-plyr="fullscreen"]')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                toggleFullscreen(); // the viewer, not just the player, so the arrows come along
                return;
            }
            if (t.closest('.plyr')) return;
            e.stopImmediatePropagation();
            const act = t.closest('[data-act]');
            if (act) {
                const a = act.dataset.act;
                if (a === 'orig') return;
                e.preventDefault();
                if (a === 'close') close();
                else if (a === 'prev') go(-1);
                else if (a === 'next') go(1);
                else if (a === 'zoom') toggleZoom();
                return;
            }
            if (CLOSE_ON_BACKDROP && (t === root || t.classList.contains('pwv-stage'))) close();
            return;
        }

        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;

        const thumb = t.closest('.post__files a.fileThumb') || (t.matches(BARE_SEL) ? t : null);
        if (thumb) {
            if (open(thumb)) { e.preventDefault(); e.stopImmediatePropagation(); }
            return;
        }

        // An inline video: a click on the picture (or Plyr's big play button) opens
        // it in the viewer; the player's control bar keeps working in place.
        const plyr = t.closest('.plyr');
        if (plyr) {
            const v = plyr.querySelector('video.post__video');
            if (!v || t.closest('.plyr__controls, .plyr__menu__container')) return;
            if (open(v)) { e.preventDefault(); e.stopImmediatePropagation(); }
            return;
        }
        if (t.tagName === 'VIDEO' && t.classList.contains('post__video')) {
            const r = t.getBoundingClientRect();
            if (e.clientY > r.bottom - CONTROLS_STRIP) return; // native controls
            if (open(t)) { e.preventDefault(); e.stopImmediatePropagation(); }
        }
    }, true);

    // Double-click anywhere but the toolbar, buttons and a player's control bar
    // toggles fullscreen. This also keeps the browser's (or Plyr's) own
    // double-click-to-fullscreen from taking just the video full screen and
    // leaving the arrows behind. Both clicks of the pair still reach the player,
    // so its click-to-pause toggles twice and the play state ends up unchanged.
    window.addEventListener('dblclick', (e) => {
        if (!inRoot(e.target)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.target.closest('.pwv-bar, .pwv-btn, .plyr__controls, .plyr__menu__container')) return;
        toggleFullscreen();
    }, true);

    window.addEventListener('keydown', (e) => {
        if (!root) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        let handled = true;
        switch (e.key) {
            case 'ArrowLeft': case 'PageUp': go(-1); break;
            case 'ArrowRight': case 'PageDown': go(1); break;
            case 'Home': show(0); break;
            case 'End': show(items.length - 1); break;
            case 'f': case 'F': toggleFullscreen(); break;
            case 'z': case 'Z': toggleZoom(); break;
            case ' ': {
                const v = root.querySelector('.pwv-stage video');
                if (v) { if (v.paused) { const r = v.play(); if (r && r.catch) r.catch(() => {}); } else v.pause(); }
                break;
            }
            case 'Escape':
                // The browser leaves fullscreen on its own; otherwise Escape only
                // closes the viewer if asked to.
                if (!document.fullscreenElement && CLOSE_ON_ESCAPE) close();
                break;
            default: handled = false;
        }
        if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
        wake();
    }, true);

    // The site swaps pages in place (htmx). Should that happen with the viewer
    // open — the Back button, say — clean up rather than leave the page locked.
    const bail = () => { if (root) close(); };
    // The style sheet goes in up front too, for the zoom-in cursor on unlinked thumbnails.
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectCss);
    else injectCss();
    window.addEventListener('popstate', bail);
    document.addEventListener('htmx:beforeSwap', bail);
    window.addEventListener('pagehide', bail);
})();
