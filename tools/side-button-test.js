#!/usr/bin/env node
// Prove that the mouse's back and forward buttons don't record a visit.
//
//   node tools/side-button-test.js            test the working tree
//   node tools/side-button-test.js --before   test the copies in HEAD instead
//
// Every "visited" script marks a card the moment you click it, and listens on
// "auxclick" as well as "click" so a middle-click into a new tab counts. But a
// mouse's back and forward buttons fire "auxclick" too, at whatever the pointer
// happens to be over — so hovering a card and pressing Back used to record a
// visit to that card. Each script now takes only buttons 0 and 1.
//
// The scripts are written for a browser, so this loads each one in a stub DOM,
// keeps whatever it registers on "click" and "auxclick", fires a synthetic
// event per button at a link its own key regex accepts, and watches whether
// storage moves. Buttons 0 and 1 are the positive controls: if those record
// nothing, the stub link is wrong for that script and the run proves nothing,
// so a silent pass is reported as a failure. --before runs the same cases
// against `git show HEAD:` copies, so a fix sitting in the working tree can be
// checked against the behaviour it replaces.
//
// No network and no browser. Nothing here touches your own stored visits.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BEFORE = process.argv.includes('--before');

const BUTTONS = [
    [0, 'left', true],
    [1, 'middle', true],
    [2, 'right', false],
    [3, 'back', false],
    [4, 'forward', false],
];

/*───────────────────────────────────────────────────────────────────────────╗
│  A DOM that is just enough to let a userscript finish booting. Nothing      │
│  renders; the point is only to reach the listener it registers.             │
╚───────────────────────────────────────────────────────────────────────────*/
function el(tag) {
    return {
        tagName: String(tag || 'div').toUpperCase(),
        isConnected: true, children: [], dataset: {}, _attrs: {},
        textContent: '', innerHTML: '', title: '', type: '', value: '',
        hidden: false, checked: false,
        style: { setProperty() {}, removeProperty() {}, cssText: '' },
        classList: {
            _s: new Set(),
            add(...c) { c.forEach(x => this._s.add(x)); },
            remove(...c) { c.forEach(x => this._s.delete(x)); },
            contains(c) { return this._s.has(c); },
            toggle(c, on) {
                if (on === undefined) return this._s.has(c) ? this._s.delete(c) : this._s.add(c);
                return on ? this._s.add(c) : this._s.delete(c);
            },
        },
        setAttribute(k, v) { this._attrs[k] = String(v); },
        getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
        removeAttribute(k) { delete this._attrs[k]; },
        appendChild(c) { this.children.push(c); return c; },
        insertBefore(c) { this.children.push(c); return c; },
        append(...c) { c.forEach(x => this.children.push(x)); },
        prepend(c) { this.children.unshift(c); return c; },
        replaceChildren(...c) { this.children = c; },
        after() {}, before() {}, remove() {},
        addEventListener() {}, removeEventListener() {},
        querySelector() { return null; },
        querySelectorAll() { return []; },
        closest() { return null; },
        matches() { return false; },
        contains() { return false; },
        focus() {}, click() {},
        getBoundingClientRect() {
            return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
        },
    };
}

function makeContext(pathname, gm, ls) {
    const heard = {};
    const doc = Object.assign(el('html'), {
        readyState: 'complete',
        title: 'Some Game [v1.2]',
        addEventListener(type, fn) { (heard[type] = heard[type] || []).push(fn); },
        removeEventListener() {},
        createElement: el,
        createTextNode: () => el('text'),
    });
    doc.head = el('head');
    doc.body = el('body');
    doc.documentElement = doc;

    const ctx = {
        document: doc,
        location: {
            pathname,
            href: 'https://example.test' + pathname,
            origin: 'https://example.test',
            hostname: 'example.test',
            host: 'example.test',
            protocol: 'https:',
            search: '',
        },
        localStorage: {
            getItem: k => (k in ls ? ls[k] : null),
            setItem: (k, v) => { ls[k] = String(v); },
            removeItem: k => { delete ls[k]; },
        },
        GM_getValue: (k, d) => (k in gm ? gm[k] : d),
        GM_setValue: (k, v) => { gm[k] = v; },
        GM_deleteValue: k => { delete gm[k]; },
        MutationObserver: class { observe() {} disconnect() {} },
        // Timers are stubbed out: every script arms a repaint interval, and a
        // live one would keep the process alive long after the test is done.
        setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
        requestAnimationFrame: () => 0,
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
        fetch: () => Promise.reject(new Error('the harness has no network')),
        // Not an ECMAScript built-in, so a bare vm context has no URL — and two of
        // these scripts resolve an href with one before they look at it.
        URL, URLSearchParams,
        navigator: { userAgent: 'side-button-test' },
        history: { pushState() {} },
        DOMParser: class { parseFromString() { return el('html'); } },
        console: { log() {}, warn() {}, error() {} },
        _heard: heard,
    };
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.window.addEventListener = () => {};
    ctx.window.removeEventListener = () => {};
    return ctx;
}

// An event whose target resolves to `a` for any selector, which is all the
// handlers ask of it.
function target(href, extra) {
    const a = Object.assign(el('a'), extra || {});
    a.setAttribute('href', href);
    a.href = 'https://example.test' + href;
    return { nodeType: 1, closest: () => a };
}

function source(file) {
    if (!BEFORE) return fs.readFileSync(path.join(ROOT, file), 'utf8');
    return execFileSync('git', ['show', 'HEAD:' + file], { cwd: ROOT, encoding: 'utf8' });
}

function run(test) {
    const gm = {}, ls = {};
    const ctx = makeContext(test.pathname, gm, ls);
    vm.runInNewContext(source(test.file), ctx, { filename: test.file });

    const handlers = [...new Set((ctx._heard.click || []).concat(ctx._heard.auxclick || []))];
    if (!handlers.length) throw new Error('registered no click or auxclick handler');

    const state = () => JSON.stringify(gm) + '\u0000' + JSON.stringify(ls);
    const rows = [];
    for (const [button, name, shouldRecord] of BUTTONS) {
        for (const k of Object.keys(gm)) delete gm[k];
        for (const k of Object.keys(ls)) delete ls[k];
        const before = state();
        const ev = {
            button, isTrusted: true, type: button === 0 ? 'click' : 'auxclick',
            target: test.target(), preventDefault() {}, stopPropagation() {},
        };
        let threw = null;
        for (const fn of handlers) {
            try { fn(ev); } catch (e) { threw = e.message; }
        }
        const recorded = state() !== before;
        rows.push({ button, name, recorded, shouldRecord, threw, ok: recorded === shouldRecord });
    }
    return rows;
}

/*───────────────────────────────────────────────────────────────────────────╗
│  The cases. Each link below is one the script's own key regex accepts —     │
│  get it wrong and buttons 0 and 1 record nothing, which the harness         │
│  reports as a failure rather than letting it pass quietly.                  │
╚───────────────────────────────────────────────────────────────────────────*/
const TESTS = [
    {
        file: 'niya-visited.user.js',
        pathname: '/browse',
        target: () => target('/g/19536'),
    },
    {
        file: 'cumst-visited.user.js',
        pathname: '/creators/onlyfans/32696630',
        target: () => target('/creators/onlyfans/32696630/post/2870973120'),
    },
    {
        file: 'pawchive-visited.user.js',
        pathname: '/posts',
        // Its handler wants a real card: not a user card, but inside a post one.
        target: () => target('/fanbox/user/12345/post/67890',
            { matches: () => false, closest: () => el('article') }),
    },
    {
        file: 'f95-visited.user.js',
        pathname: '/sam/latest',
        target: () => target('/threads/some-slug.281153/', { closest: () => null }),
    },
];

let failures = 0;
console.log(BEFORE ? 'Testing the copies in HEAD.\n' : 'Testing the working tree.\n');
for (const test of TESTS) {
    let rows;
    try {
        rows = run(test);
    } catch (e) {
        console.log('FAIL ' + test.file + ' — ' + e.message);
        failures++;
        continue;
    }
    const bad = rows.filter(r => !r.ok);
    console.log((bad.length ? 'FAIL ' : 'ok   ') + test.file);
    for (const r of rows) {
        if (!bad.length && r.ok) continue;
        console.log('       button ' + r.button + ' (' + r.name + ') '
            + (r.recorded ? 'recorded a visit' : 'recorded nothing')
            + ', expected ' + (r.shouldRecord ? 'a visit' : 'nothing')
            + (r.ok ? '' : '   <-- wrong')
            + (r.threw ? '   [threw: ' + r.threw + ']' : ''));
    }
    failures += bad.length ? 1 : 0;
}

if (failures) {
    console.log('\n' + failures + ' of ' + TESTS.length + ' scripts behaved wrongly.');
    process.exit(1);
}
console.log('\nAll ' + TESTS.length + ' scripts ignore the side buttons and still record a real click.');
