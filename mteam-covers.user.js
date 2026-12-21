// ==UserScript==
// @name         MTeamCovers
// @namespace    https://github.com/xerance/qol-site-scripts
// @version      1.1.0
// @description  Large cover art on M-Team (mTorrent) browse lists. Wide-row or gallery-grid layout, built from the search API's imageList so every torrent gets a cover, not just the handful the site renders.
// @author       xerance
// @match        https://*.m-team.cc/*
// @run-at       document-start
// @grant        none
// @noframes
// @license      MIT
// @downloadURL https://raw.githubusercontent.com/xerance/qol-site-scripts/master/mteam-covers.user.js
// @updateURL   https://raw.githubusercontent.com/xerance/qol-site-scripts/master/mteam-covers.user.js
// ==/UserScript==

/*
 * HOW IT WORKS
 *
 * M-Team's browse list is a React SPA. The row thumbnails are <img> inside an
 * antd <Image>, hard-capped at 52x70, and for most rows the site renders its
 * emptyImg placeholder instead of the real art — even though the API response
 * for that same page carries a usable cover for ~100% of rows.
 *
 * So we do not scrape the DOM for images. We tap XMLHttpRequest at
 * document-start and read the JSON of POST /api/torrent/search. Each item has:
 *     id, name, smallDescr, imageList[], dmmCode, dmmInfo{actressList, maker,
 *     series, productNumber, keywordList}, status{seeders, leechers, discount…}
 * We keep an id -> record map and paint from that. No extra network requests,
 * no per-torrent detail fetches (unlike the Gazelle/empornium script, which has
 * to fetch each torrent page because Gazelle has no list API).
 *
 * `@grant none` is deliberate, not laziness: it runs the script in the page's
 * own context, which is the only way patching XMLHttpRequest.prototype reaches
 * the site's requests. Under a GM_* grant the script gets a sandboxed window
 * and the tap sees nothing. Config therefore lives in localStorage rather than
 * GM_setValue, which is fine here — it is one site and one origin.
 *
 * Painting is done with plain DOM nodes inserted into the React table, plus a
 * MutationObserver that repaints when React swaps the tbody (sort, paginate,
 * filter, route change). React never owns our nodes, so it never fights us.
 */

(function () {
  'use strict';

  // ----------------------------------------------------------------- config
  const LS = 'mtbc.cfg';
  const DEFAULTS = {
    mode: 'rows',      // 'rows' | 'grid' | 'off'
    width: 300,        // cover width in rows mode (px)
    gridMin: 300,      // min card width in grid mode (px)
    hoverZoom: true,   // big floating preview on hover
    meta: true,        // show actress / maker / series line
    tags: true,        // DMM keyword chips on grid cards
    tagLimit: 6,       // how many of them
    hideCn: false,     // hide releases carrying the 中字 (burnt-in Chinese subs) label
  };

  // The label M-Team puts on releases with burnt-in Chinese subtitles. It is
  // matched against the API's labelsNew array, never against the page: a page
  // translator rewrites the badge text ("Chinese subtitles"), so the DOM is not
  // a reliable place to read it from. `hasChineseSubtitle` is a different flag —
  // a separate subtitle file, which is not what this hides.
  const CN_LABEL = '中字';
  let CFG = Object.assign({}, DEFAULTS);
  try { Object.assign(CFG, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (e) {}
  const saveCfg = () => { try { localStorage.setItem(LS, JSON.stringify(CFG)); } catch (e) {} };

  // ------------------------------------------------------------- API tap
  // id -> { img, imgs[], name, smallDescr, dmm }
  const DB = new Map();

  function upgradeUrl(u) {
    if (!u || typeof u !== 'string') return '';
    // attach.m-team.co is dead; the same path serves fine from attach.m-team.cc,
    // and dropping the .thumb.jpg suffix gives the full-size original.
    u = u.replace('://attach.m-team.co/', '://attach.m-team.cc/')
         .replace(/\.thumb\.jpg$/i, '');
    // DMM: ps = postage-stamp, pl = large.
    u = u.replace(/ps\.jpg(\?|$)/i, 'pl.jpg$1');
    return u;
  }

  function ingest(list) {
    if (!Array.isArray(list)) return 0;
    let n = 0;
    for (const it of list) {
      if (!it || !it.id) continue;
      const imgs = (it.imageList || []).map(upgradeUrl).filter(Boolean);
      let dmm = it.dmmInfo;
      if (typeof dmm === 'string') { try { dmm = JSON.parse(dmm); } catch (e) { dmm = null; } }
      DB.set(String(it.id), {
        img: imgs[0] || '',
        imgs,
        name: it.name || '',
        smallDescr: it.smallDescr || '',
        dmm: dmm && typeof dmm === 'object' ? dmm : null,
        cn: Array.isArray(it.labelsNew) && it.labelsNew.includes(CN_LABEL),
      });
      n++;
    }
    return n;
  }

  (function tapXhr() {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, url) {
      this.__mtbcUrl = url;
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const url = String(this.__mtbcUrl || '');
      if (/\/api\/torrent\/(search|fetchHistory|collection)/.test(url)) {
        this.addEventListener('load', () => {
          try {
            const j = JSON.parse(this.responseText);
            const d = j && j.data;
            const list = Array.isArray(d) ? d : (d && d.data) || null;
            if (ingest(list)) schedule();
          } catch (e) { /* not ours */ }
        });
      }
      return send.apply(this, arguments);
    };
    // Some builds use fetch for part of the API; cover that too.
    const ofetch = window.fetch;
    if (typeof ofetch === 'function') {
      window.fetch = function (input, init) {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const p = ofetch.apply(this, arguments);
        if (/\/api\/torrent\/(search|fetchHistory|collection)/.test(url)) {
          p.then(r => {
            r.clone().json().then(j => {
              const d = j && j.data;
              const list = Array.isArray(d) ? d : (d && d.data) || null;
              if (ingest(list)) schedule();
            }).catch(() => {});
          }).catch(() => {});
        }
        return p;
      };
    }
  })();

  // ------------------------------------------------------------------- CSS
  const CSS = `
  :root { --mtbc-w: ${CFG.width}px; --mtbc-grid: ${CFG.gridMin}px; }

  /* --- toolbar ------------------------------------------------------ */
  #mtbc-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;
    margin:8px 0;padding:6px 10px;border-radius:8px;font-size:12px;
    background:rgba(127,127,127,.12);}
  #mtbc-bar b{font-weight:600;opacity:.75;letter-spacing:.04em}
  #mtbc-bar button{cursor:pointer;border:1px solid rgba(127,127,127,.4);
    background:transparent;color:inherit;border-radius:6px;padding:2px 9px;font-size:12px}
  #mtbc-bar button.on{background:#e8a33d;border-color:#e8a33d;color:#1b1b1b;font-weight:600}
  #mtbc-bar input[type=range]{width:120px;vertical-align:middle}
  #mtbc-bar label{display:flex;align-items:center;gap:4px;opacity:.85}

  /* --- wide-row mode ------------------------------------------------ */
  /* one class on <body> hides every marked row and card, in any mode */
  body.mtbc-hidecn [data-mtbc-cn="1"]{display:none !important}

  body.mtbc-rows table.table-fixed{table-layout:auto !important}
  body.mtbc-rows tr:has(.mtbc-cover) .ant-image:not(.mtbc-keep){display:none !important}
  /* M-Team truncates the title to one line with an ellipsis
     (span.ant-typography.overflow-hidden.text-ellipsis.whitespace-nowrap), so a
     translated page — Google Translate makes titles much longer — needs a
     hover to be read at all. There is room beside a 300px cover: let it wrap. */
  body.mtbc-rows tr:has(.mtbc-cover) td:first-child .ant-typography{
    white-space:normal !important;overflow:visible !important;
    text-overflow:clip !important;-webkit-line-clamp:unset !important;display:block !important}
  body.mtbc-rows tr:has(.mtbc-cover) td:first-child .inline-flex{
    flex-wrap:wrap;white-space:normal !important}
  body.mtbc-rows tr:has(.mtbc-cover) td:first-child > .flex{align-items:flex-start !important}
  body.mtbc-rows tr:has(.mtbc-cover) td:first-child .w-2.flex-grow{padding-top:8px;padding-bottom:8px}
  body.mtbc-rows .mtbc-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
  body.mtbc-rows .mtbc-tags b{font-weight:500;font-size:10px;line-height:1.5;padding:1px 5px;
    border-radius:3px;background:rgba(127,127,127,.2);opacity:.85}
  /* A fixed 3:2 tile, not an auto-height image: it keeps every row the same
     height whatever the cover's own aspect is, and it reserves the space
     before the lazy image arrives, so rows don't jump while you scroll.
     The hover preview still shows the whole uncropped image. */
  .mtbc-cover{flex:0 0 auto;width:var(--mtbc-w);aspect-ratio:3/2;
    margin:6px 12px 6px 10px;border-radius:6px;overflow:hidden;
    background:rgba(127,127,127,.15);position:relative;line-height:0;
    align-self:flex-start;cursor:pointer}
  .mtbc-cover img{position:absolute;inset:0;width:100%;height:100%;
    object-fit:cover;object-position:center;display:block}
  .mtbc-cover .mtbc-n{position:absolute;right:4px;bottom:4px;font-size:10px;line-height:1;
    padding:2px 5px;border-radius:4px;background:rgba(0,0,0,.6);color:#fff}

  /* --- meta line ---------------------------------------------------- */
  .mtbc-meta{font-size:11px;opacity:.72;margin-top:3px;display:flex;gap:8px;flex-wrap:wrap}
  .mtbc-meta span{white-space:nowrap}
  .mtbc-meta i{font-style:normal;opacity:.55;margin-right:3px}

  /* --- grid mode ---------------------------------------------------- */
  body.mtbc-grid table.table-fixed{display:none !important}
  #mtbc-grid{display:grid;gap:14px;margin:10px 0 20px;
    grid-template-columns:repeat(auto-fill,minmax(var(--mtbc-grid),1fr))}
  .mtbc-card{display:flex;flex-direction:column;border-radius:10px;overflow:hidden;
    background:rgba(127,127,127,.10);text-decoration:none;color:inherit;
    transition:transform .12s ease, box-shadow .12s ease}
  .mtbc-card:hover{transform:translateY(-2px);box-shadow:0 6px 20px rgba(0,0,0,.35)}
  /* the image is taken out of flow, otherwise a portrait cover ignores the
     aspect-ratio and stretches the whole card (and with it the grid row) */
  .mtbc-card .mtbc-thumb{position:relative;width:100%;aspect-ratio:3/2;overflow:hidden;
    background:rgba(127,127,127,.18);line-height:0}
  .mtbc-card .mtbc-thumb img{position:absolute;inset:0;width:100%;height:100%;
    object-fit:cover;display:block}
  .mtbc-card .mtbc-badges{position:absolute;top:6px;left:6px;display:flex;gap:4px;flex-wrap:wrap}
  .mtbc-card .mtbc-badges em{font-style:normal;font-size:10px;font-weight:700;
    padding:2px 6px;border-radius:4px;background:#2ea043;color:#fff}
  .mtbc-card .mtbc-badges em.half{background:#d29922}
  .mtbc-card .mtbc-size{position:absolute;right:6px;bottom:6px;font-size:11px;
    padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.65);color:#fff}
  .mtbc-card .mtbc-body{padding:7px 9px 9px;display:flex;flex-direction:column;gap:4px;flex:1}
  /* The title gets the block of space the tag list occupies in the empornium
     script: it wraps over as many lines as it needs, no hover required. */
  .mtbc-card .mtbc-title{font-size:12.5px;line-height:1.4;font-weight:600;
    overflow-wrap:anywhere;word-break:break-word}
  .mtbc-card .mtbc-sub{font-size:11px;opacity:.65;line-height:1.35;
    display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .mtbc-card .mtbc-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px}
  .mtbc-card .mtbc-tags b{font-weight:500;font-size:10px;line-height:1.5;padding:1px 5px;
    border-radius:3px;background:rgba(127,127,127,.2);opacity:.85}
  /* pinned to the bottom so cards in a row line up however long the titles are */
  .mtbc-card .mtbc-stats{display:flex;gap:10px;font-size:11px;opacity:.8;margin-top:auto;padding-top:4px}
  .mtbc-card .mtbc-stats .up{color:#3fb950}
  .mtbc-card .mtbc-stats .dn{color:#f85149}

  /* --- hover zoom --------------------------------------------------- */
  #mtbc-zoom{position:fixed;z-index:99999;pointer-events:none;display:none;
    border-radius:8px;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.6);
    background:#111;max-width:46vw;max-height:80vh}
  #mtbc-zoom img{display:block;max-width:46vw;max-height:80vh}
  `;

  function injectCss() {
    if (document.getElementById('mtbc-css')) return;
    const s = document.createElement('style');
    s.id = 'mtbc-css';
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function syncVars() {
    const r = document.documentElement.style;
    r.setProperty('--mtbc-w', CFG.width + 'px');
    r.setProperty('--mtbc-grid', CFG.gridMin + 'px');
    document.body.classList.toggle('mtbc-rows', CFG.mode === 'rows');
    document.body.classList.toggle('mtbc-grid', CFG.mode === 'grid');
    document.body.classList.toggle('mtbc-hidecn', !!CFG.hideCn);
  }

  // --------------------------------------------------------------- helpers
  const txt = el => (el && el.innerText || '').replace(/\s+/g, ' ').trim();

  function rowId(tr) {
    const a = tr.querySelector('a[href*="/detail/"]');
    if (!a) return '';
    const m = (a.getAttribute('href') || '').match(/\/detail\/(\d+)/);
    return m ? m[1] : '';
  }

  function metaLine(rec) {
    if (!CFG.meta || !rec.dmm) return null;
    const d = rec.dmm, bits = [];
    if (d.actressList && d.actressList.length) bits.push(['', d.actressList.slice(0, 3).join(', ')]);
    if (d.maker) bits.push(['maker', d.maker]);
    if (d.series) bits.push(['series', d.series]);
    if (d.productNumber) bits.push(['', d.productNumber.toUpperCase()]);
    if (!bits.length) return null;
    const el = document.createElement('div');
    el.className = 'mtbc-meta';
    for (const [k, v] of bits) {
      const s = document.createElement('span');
      if (k) { const i = document.createElement('i'); i.textContent = k; s.appendChild(i); }
      s.appendChild(document.createTextNode(v));
      el.appendChild(s);
    }
    return el;
  }

  // Keep whatever you were looking at under the cursor across a relayout:
  // note where the first partly-visible row/card sits, then scroll by however
  // far it moved. Without this, changing the cover size throws you up or down
  // the list by thousands of pixels.
  function withScrollAnchor(fn) {
    const sel = CFG.mode === 'grid' ? '.mtbc-card' : 'table tbody tr';
    let anchor = null, before = 0;
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.bottom > 0) { anchor = el; before = r.top; break; }
    }
    fn();
    // offsetParent goes null when the anchor is itself what got hidden; its
    // rect is then meaningless, so leave the scroll where it is.
    if (anchor && anchor.isConnected && anchor.offsetParent !== null) {
      const after = anchor.getBoundingClientRect().top;
      if (after !== before) scrollBy(0, after - before);
    }
  }

  function tagRow(rec) {
    if (!CFG.tags || !rec.dmm || !rec.dmm.keywordList || !rec.dmm.keywordList.length) return null;
    const tg = document.createElement('div');
    tg.className = 'mtbc-tags';
    for (const k of rec.dmm.keywordList.slice(0, CFG.tagLimit)) {
      const b = document.createElement('b');
      b.textContent = k;
      tg.appendChild(b);
    }
    return tg;
  }

  function makeImg(src) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer'; // DMM/attach hosts are happier without one
    img.src = src;
    img.addEventListener('error', () => { img.closest('.mtbc-cover,.mtbc-thumb')?.classList.add('is-empty'); img.remove(); });
    return img;
  }

  // --------------------------------------------------------------- filtering
  // Marks rows and cards so CSS can hide them, instead of hiding them here.
  // The mark is a data attribute, not a class: React rewrites className when it
  // re-renders a row and would drop a class of ours, but it leaves attributes it
  // does not know about alone. Toggling the filter is then one class on <body>,
  // with no repaint and nothing to undo.
  //
  // Runs in every mode, Off included — "hide these releases" is a filter on the
  // listing, not part of the cover layout.
  function stamp(table) {
    let hidden = 0;
    for (const tr of table.querySelectorAll('tbody tr')) {
      const rec = DB.get(rowId(tr));
      if (!rec) continue;                 // not in the API response we saw
      if (rec.cn) { tr.dataset.mtbcCn = '1'; hidden++; }
      else if (tr.dataset.mtbcCn) delete tr.dataset.mtbcCn;
    }
    return hidden;
  }

  // ------------------------------------------------------------ rows mode
  function paintRows(tbody) {
    for (const tr of tbody.querySelectorAll('tr')) {
      if (tr.querySelector('.mtbc-cover')) continue;
      const id = rowId(tr);
      if (!id) continue;
      const rec = DB.get(id);
      if (!rec || !rec.img) continue;

      const cell = tr.querySelector('td');
      if (!cell) continue;
      const flex = cell.querySelector('.flex') || cell.firstElementChild || cell;

      const box = document.createElement('div');
      box.className = 'mtbc-cover';
      box.appendChild(makeImg(rec.img));
      if (rec.imgs.length > 1) {
        const n = document.createElement('span');
        n.className = 'mtbc-n';
        n.textContent = '+' + (rec.imgs.length - 1);
        box.appendChild(n);
      }
      bindZoom(box, rec);

      // clicking the cover opens the torrent, same as the title link
      box.style.cursor = 'pointer';
      box.addEventListener('click', e => {
        e.preventDefault();
        const a = tr.querySelector('a[href*="/detail/"]');
        if (a) a.click();
      });

      flex.insertBefore(box, flex.firstChild);

      const titleA = tr.querySelector('a[href*="/detail/"]');
      const holder = titleA && titleA.parentElement;
      if (holder && !holder.querySelector('.mtbc-meta, .mtbc-tags')) {
        const m = metaLine(rec);
        if (m) holder.appendChild(m);
        const tg = tagRow(rec);
        if (tg) holder.appendChild(tg);
      }
    }
  }

  function unpaintRows(root) {
    (root || document).querySelectorAll('.mtbc-cover,.mtbc-meta,.mtbc-tags').forEach(n => n.remove());
  }

  // ------------------------------------------------------------ grid mode
  // Kept across repaints on purpose. React owns the node we sit next to, and
  // when it re-renders that subtree our grid gets detached with it. Looking the
  // host up by id would then find nothing, build a fresh one and reload every
  // cover — which is the flashing. Re-attaching the same node keeps the cards,
  // and the signature below keeps it from rebuilding when nothing changed.
  let gridHost = null;

  function paintGrid(table) {
    if (!gridHost) {
      gridHost = document.createElement('div');
      gridHost.id = 'mtbc-grid';
    }
    const host = gridHost;
    if (!host.isConnected) table.parentNode.insertBefore(host, table);

    // Rebuild only when the page's contents actually changed, otherwise every
    // repaint would mutate the DOM and re-trigger the observer forever.
    const rows = [...table.querySelectorAll('tbody tr')];
    const sig = rows.map(tr => rowId(tr) + (DB.has(rowId(tr)) ? '*' : '')).join(',')
      + '|' + CFG.meta + CFG.hoverZoom + CFG.tags + CFG.tagLimit;
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;

    host.textContent = '';

    for (const tr of rows) {
      const id = rowId(tr);
      if (!id) continue;
      const rec = DB.get(id) || { img: '', imgs: [], dmm: null };
      const tds = tr.children;

      const card = document.createElement('a');
      card.className = 'mtbc-card';
      card.href = '/detail/' + id;
      if (rec.cn) card.dataset.mtbcCn = '1';

      const thumb = document.createElement('div');
      thumb.className = 'mtbc-thumb';
      if (rec.img) thumb.appendChild(makeImg(rec.img));

      // promo badges (FREE / 50% …) lifted from the row's own markup
      const badges = document.createElement('div');
      badges.className = 'mtbc-badges';
      const promo = txt(tds[0]).match(/\b(FREE|50%|30%|2X FREE|2X)\b/i);
      if (promo) {
        const em = document.createElement('em');
        em.textContent = promo[1].toUpperCase();
        if (/%/.test(promo[1])) em.className = 'half';
        badges.appendChild(em);
      }
      thumb.appendChild(badges);

      const size = document.createElement('span');
      size.className = 'mtbc-size';
      size.textContent = txt(tds[3]);
      thumb.appendChild(size);

      const body = document.createElement('div');
      body.className = 'mtbc-body';

      const t = document.createElement('div');
      t.className = 'mtbc-title';
      // rec.name is the clean release name from the API; the row's own text
      // has the promo badge and tag labels mixed into it.
      const titleA = tr.querySelector('a[href*="/detail/"]');
      t.textContent = rec.name || (titleA && titleA.getAttribute('title')) || txt(titleA);
      body.appendChild(t);

      if (rec.smallDescr) {
        const s = document.createElement('div');
        s.className = 'mtbc-sub';
        s.textContent = rec.smallDescr;
        body.appendChild(s);
      }
      const m = metaLine(rec);
      if (m) body.appendChild(m);

      const tg = tagRow(rec);
      if (tg) body.appendChild(tg);

      const stats = document.createElement('div');
      stats.className = 'mtbc-stats';
      stats.innerHTML =
        '<span class="up">↑ ' + txt(tds[4]) + '</span>' +
        '<span class="dn">↓ ' + txt(tds[5]) + '</span>' +
        '<span>' + txt(tds[2]) + '</span>';
      body.appendChild(stats);

      card.appendChild(thumb);
      card.appendChild(body);
      bindZoom(thumb, rec);
      host.appendChild(card);
    }
  }

  function removeGrid() {
    // detach but keep the built cards, so switching modes doesn't re-fetch
    if (gridHost) gridHost.remove();
  }

  // ------------------------------------------------------------ hover zoom
  let zoomEl = null;
  function bindZoom(el, rec) {
    if (!CFG.hoverZoom || !rec.img) return;
    el.addEventListener('mouseenter', () => {
      if (!zoomEl) {
        zoomEl = document.createElement('div');
        zoomEl.id = 'mtbc-zoom';
        zoomEl.appendChild(document.createElement('img'));
        document.body.appendChild(zoomEl);
      }
      zoomEl.firstChild.src = rec.img;
      zoomEl.style.display = 'block';
    });
    el.addEventListener('mousemove', e => {
      if (!zoomEl) return;
      const pad = 18;
      const w = zoomEl.offsetWidth || 400, h = zoomEl.offsetHeight || 300;
      let x = e.clientX + pad, y = e.clientY + pad;
      if (x + w > innerWidth) x = e.clientX - w - pad;
      if (y + h > innerHeight) y = Math.max(8, innerHeight - h - 8);
      zoomEl.style.left = x + 'px';
      zoomEl.style.top = y + 'px';
    });
    el.addEventListener('mouseleave', () => { if (zoomEl) zoomEl.style.display = 'none'; });
  }

  // --------------------------------------------------------------- toolbar
  function toolbar(table) {
    if (document.getElementById('mtbc-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'mtbc-bar';
    bar.innerHTML =
      '<b>COVERS</b>' +
      '<button data-m="off">Off</button>' +
      '<button data-m="rows">Rows</button>' +
      '<button data-m="grid">Grid</button>' +
      '<label>size <input type="range" id="mtbc-size" min="120" max="520" step="10">' +
      '<output id="mtbc-sizeval" style="min-width:2.4em;text-align:right;opacity:.6"></output></label>' +
      '<label><input type="checkbox" id="mtbc-zoomcb"> hover zoom</label>' +
      '<label><input type="checkbox" id="mtbc-metacb"> metadata</label>' +
      '<label><input type="checkbox" id="mtbc-tagcb"> tags</label>' +
      '<label title="Hide releases labelled ' + CN_LABEL + ' — burnt-in Chinese subtitles">' +
      '<input type="checkbox" id="mtbc-cncb"> hide ' + CN_LABEL + '</label>' +
      '<span id="mtbc-count" style="opacity:.5;margin-left:auto"></span>';
    table.parentNode.insertBefore(bar, table);

    const refreshBtns = () => bar.querySelectorAll('button').forEach(b =>
      b.classList.toggle('on', b.dataset.m === CFG.mode));
    bar.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      CFG.mode = b.dataset.m; saveCfg(); refreshBtns(); hardRepaint();
    }));

    const size = bar.querySelector('#mtbc-size');
    const out = bar.querySelector('#mtbc-sizeval');
    size.value = CFG.mode === 'grid' ? CFG.gridMin : CFG.width;
    out.textContent = size.value;
    // While dragging, only the number changes. Resizing 100 covers on every
    // pixel of travel relayouts the whole list under the scroll position, which
    // is what made the page jump around; the size is committed on release.
    size.addEventListener('input', () => { out.textContent = size.value; });
    size.addEventListener('change', () => withScrollAnchor(() => {
      if (CFG.mode === 'grid') CFG.gridMin = +size.value; else CFG.width = +size.value;
      saveCfg(); syncVars();
    }));

    const z = bar.querySelector('#mtbc-zoomcb');
    z.checked = CFG.hoverZoom;
    z.addEventListener('change', () => { CFG.hoverZoom = z.checked; saveCfg(); hardRepaint(); });

    const mt = bar.querySelector('#mtbc-metacb');
    mt.checked = CFG.meta;
    mt.addEventListener('change', () => { CFG.meta = mt.checked; saveCfg(); hardRepaint(); });

    const tg = bar.querySelector('#mtbc-tagcb');
    tg.checked = CFG.tags;
    tg.addEventListener('change', () => { CFG.tags = tg.checked; saveCfg(); hardRepaint(); });

    // No repaint: the rows and cards are already marked, so this is one class
    // on <body>. Anchored, because hiding a third of the page moves everything
    // under the scroll position otherwise.
    const cn = bar.querySelector('#mtbc-cncb');
    cn.checked = CFG.hideCn;
    cn.addEventListener('change', () => withScrollAnchor(() => {
      CFG.hideCn = cn.checked; saveCfg(); syncVars(); updateCount();
    }));

    refreshBtns();
  }

  // ----------------------------------------------------------------- paint
  function findTable() {
    const tables = document.querySelectorAll('table');
    for (const t of tables) if (t.querySelector('tbody a[href*="/detail/"]')) return t;
    return null;
  }

  function hardRepaint() {
    unpaintRows();
    removeGrid();
    syncVars();
    paint();
  }

  // Our own DOM writes would wake the observer again, so painting is guarded:
  // mutations produced while `painting` is true are ignored.
  let painting = false;
  let lastHidden = 0;

  function updateCount() {
    const c = document.getElementById('mtbc-count');
    if (!c) return;
    c.textContent = CFG.hideCn && lastHidden
      ? lastHidden + ' ' + CN_LABEL + ' hidden · ' + DB.size + ' covers cached'
      : DB.size + ' covers cached';
  }

  function paint() {
    painting = true;
    try {
      const table = findTable();
      if (!table) return;
      injectCss();
      syncVars();
      toolbar(table);

      if (CFG.mode === 'rows') { removeGrid(); paintRows(table.querySelector('tbody') || table); }
      else if (CFG.mode === 'grid') { unpaintRows(table); paintGrid(table); }
      else { unpaintRows(table); removeGrid(); }

      lastHidden = stamp(table);
      updateCount();
    } finally {
      // runs after the observer has delivered this task's mutation records
      setTimeout(() => { painting = false; }, 0);
    }
  }

  let timer = null;
  function schedule() {
    if (painting) return;
    clearTimeout(timer);
    timer = setTimeout(paint, 80);
  }

  // --------------------------------------------------------------- startup
  function boot() {
    injectCss();
    // Ignore churn inside our own nodes. Page translators (Google Translate)
    // rewrite every text node they touch, including the ones we added, and
    // each rewrite would otherwise bounce straight back into a repaint.
    const OURS = '#mtbc-grid,#mtbc-bar,#mtbc-zoom,.mtbc-cover,.mtbc-meta,.mtbc-tags';
    new MutationObserver(records => {
      for (const r of records) {
        const t = r.target;
        if (t && t.nodeType === 1 && t.closest && t.closest(OURS)) continue;
        schedule();
        return;
      }
    }).observe(document.body, { childList: true, subtree: true });
    // SPA route changes
    for (const k of ['pushState', 'replaceState']) {
      const orig = history[k];
      history[k] = function () { const r = orig.apply(this, arguments); schedule(); return r; };
    }
    addEventListener('popstate', schedule);
    schedule();
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
