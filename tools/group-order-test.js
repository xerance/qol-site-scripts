#!/usr/bin/env node
// Prove that NiyaTags paints groups in the order the settings board shows.
//
//   node tools/group-order-test.js
//
// Group order is priority: when a gallery carries tags from more than one
// group, the group nearest the front of cfg.groups wins the card's ring and
// its chips come first. There are three ladders in a fixed order — warn, then
// highlight, then block — so the board reads top to bottom as the order a card
// is painted in, one rule with no invisible second one. Reordering has to
// respect that: dragging a highlight in among the warns puts it just under the
// last warn group rather than above it, and the arrows grey out at the edge of
// a ladder for the same reason.
//
// Block groups paint nothing — their tags go to the site's own block list and
// the galleries never arrive — but they still have to sort and clamp like the
// other two, because the same drag handlers and arrows move them.
//
// Rather than restate that logic here, this lifts the real functions out of
// the script by name and runs them against a stub cfg, so the test and the
// shipped code cannot drift apart. No DOM, no browser: the drag handlers
// themselves are UI and aren't covered here, only the move they ask for.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'niya-tags.user.js');
const src = fs.readFileSync(SRC, 'utf8');

// Each is a top-level `function name(...) { ... }` at one indent inside the
// script's IIFE, so the closing brace is the first one at that indent.
function grab(name) {
    const re = new RegExp('\\n    function ' + name + '\\(([\\s\\S]*?)\\n    \\}', 'm');
    const m = re.exec(src);
    if (!m) throw new Error('could not find function ' + name + ' in niya-tags.user.js');
    return 'function ' + name + '(' + m[1] + '\n}';
}

// The kind order lives in a few consts rather than inside sortGroups, so they
// have to come across too — otherwise the sort runs against an undefined rank
// and every ordering check here would be measuring the stub, not the script.
function grabConst(name) {
    const re = new RegExp('\\n    const ' + name + ' = ([^;]*?);\\n', 'm');
    const m = re.exec(src);
    if (!m) throw new Error('could not find const ' + name + ' in niya-tags.user.js');
    return 'const ' + name + ' = ' + m[1] + ';';
}

const CONSTS = ['KINDS', 'KIND_RANK', 'kindRank'];
const NEEDED = ['sortGroups', 'moveGroupBefore', 'canNudge', 'nudgeGroup', 'precedence'];
let saves = 0;
const ctx = { cfg: null, saveCfg: () => { saves++; }, console };
vm.createContext(ctx);
vm.runInContext(CONSTS.map(grabConst).join('\n') + '\n'
    + NEEDED.map(grab).join('\n')
    + '\nthis.API = { ' + NEEDED.concat(CONSTS).join(', ') + ' };', ctx);
const A = ctx.API;

const G = (id, kind) => ({ id, kind, name: id, color: '#ffffff' });
const KIND_LETTER = { warn: 'w', highlight: 'h', block: 'b' };
const names = list => list.map(g => g.id + '/' + KIND_LETTER[g.kind]).join(' ');
const cfgset = groups => { ctx.cfg = { groups: A.sortGroups(groups) }; };

let fails = 0, ran = 0;
function is(label, got, want) {
    ran++;
    if (got === want) { console.log('  ok   ' + label); return; }
    fails++;
    console.log('  FAIL ' + label + '\n         got  ' + got + '\n         want ' + want);
}

/*── the script and the test agree on what the kinds are ──*/
is('the script knows exactly three kinds, in this order',
    A.KINDS.join(' '), 'warn highlight block');
is('every kind has a letter in this test',
    A.KINDS.every(k => KIND_LETTER[k]), true);
is('an unknown kind ranks as a highlight rather than throwing',
    A.kindRank({ kind: 'nonsense' }), A.KIND_RANK.highlight);
is('a missing group ranks as a highlight too', A.kindRank(null), A.KIND_RANK.highlight);

/*── warn first, and stable within a kind ──*/
is('sort pulls warn groups to the front, keeping their order',
    names(A.sortGroups([G('a', 'highlight'), G('b', 'warn'), G('c', 'highlight'), G('d', 'warn')])),
    'b/w d/w a/h c/h');
is('sort leaves an already-ordered list alone',
    names(A.sortGroups([G('b', 'warn'), G('a', 'highlight')])), 'b/w a/h');
is('sorting twice more changes nothing',
    names(A.sortGroups(A.sortGroups(A.sortGroups(
        [G('a', 'highlight'), G('b', 'warn'), G('c', 'warn')])))), 'b/w c/w a/h');

/*── the third ladder sorts and clamps like the other two ──*/
is('sort puts block groups last, after the highlights',
    names(A.sortGroups([G('b1', 'block'), G('h1', 'highlight'), G('w1', 'warn')])),
    'w1/w h1/h b1/b');
is('sort keeps block groups in their own order',
    names(A.sortGroups([G('b2', 'block'), G('b1', 'block'), G('w1', 'warn')])),
    'w1/w b2/b b1/b');

cfgset([G('w1', 'warn'), G('h1', 'highlight'), G('b1', 'block'), G('b2', 'block')]);
is('a block group comes after every highlight group',
    A.precedence(ctx.cfg.groups[1]) < A.precedence(ctx.cfg.groups[2]), true);
is('a tag in no group is still behind the last block group',
    A.precedence(null) > A.precedence(ctx.cfg.groups[3]), true);
is('the first block group cannot go up into the highlights',
    A.canNudge(ctx.cfg.groups[2], -1), false);
is('the last block group cannot go down', A.canNudge(ctx.cfg.groups[3], 1), false);
is('the second block group can go up', A.canNudge(ctx.cfg.groups[3], -1), true);
is('nudging within the block ladder swaps that pair only',
    A.nudgeGroup(ctx.cfg.groups[3], -1) && names(ctx.cfg.groups),
    'w1/w h1/h b2/b b1/b');

cfgset([G('w1', 'warn'), G('h1', 'highlight'), G('b1', 'block')]);
is('dragging a block group up to the warns clamps it back to the blocks',
    A.moveGroupBefore('b1', 'w1'), false);
is('dragging a highlight down into the blocks clamps it to the highlights',
    A.moveGroupBefore('h1', 'b1'), false);
cfgset([G('b1', 'block'), G('b2', 'block'), G('b3', 'block')]);
is('a board of nothing but block groups still reorders',
    A.moveGroupBefore('b3', 'b1') && names(ctx.cfg.groups), 'b3/b b1/b b2/b');

/*── precedence is the list order, with "no group" behind everything ──*/
cfgset([G('w1', 'warn'), G('w2', 'warn'), G('h1', 'highlight'), G('h2', 'highlight')]);
is('the first group outranks the second',
    A.precedence(ctx.cfg.groups[0]) < A.precedence(ctx.cfg.groups[1]), true);
is('the last warn group outranks the first highlight group',
    A.precedence(ctx.cfg.groups[1]) < A.precedence(ctx.cfg.groups[2]), true);
is('a tag in no group comes last of all',
    A.precedence(null) > A.precedence(ctx.cfg.groups[3]), true);
is('chips on a card sort into the board order',
    [3, 1, 0, 2].map(i => ctx.cfg.groups[i])
        .sort((a, b) => A.precedence(a) - A.precedence(b))
        .map(g => g.id).join(' '), 'w1 w2 h1 h2');

/*── the arrows: one step, never across the boundary ──*/
cfgset([G('w1', 'warn'), G('w2', 'warn'), G('h1', 'highlight'), G('h2', 'highlight')]);
is('the top warn group cannot go up', A.canNudge(ctx.cfg.groups[0], -1), false);
is('the second warn group can go up', A.canNudge(ctx.cfg.groups[1], -1), true);
is('the last warn group cannot go down into the highlights',
    A.canNudge(ctx.cfg.groups[1], 1), false);
is('the first highlight group cannot go up into the warns',
    A.canNudge(ctx.cfg.groups[2], -1), false);
is('the last highlight group cannot go down', A.canNudge(ctx.cfg.groups[3], 1), false);
is('nudging the second warn group up swaps the pair',
    A.nudgeGroup(ctx.cfg.groups[1], -1) && names(ctx.cfg.groups), 'w2/w w1/w h1/h h2/h');
is('a refused nudge reports false and changes nothing',
    A.nudgeGroup(ctx.cfg.groups[0], -1) === false && names(ctx.cfg.groups),
    'w2/w w1/w h1/h h2/h');

/*── dragging: "put it before that one" ──*/
cfgset([G('w1', 'warn'), G('h1', 'highlight'), G('h2', 'highlight'), G('h3', 'highlight')]);
is('drag the third highlight to the top of the highlights',
    A.moveGroupBefore('h3', 'h1') && names(ctx.cfg.groups), 'w1/w h3/h h1/h h2/h');
cfgset([G('w1', 'warn'), G('h1', 'highlight'), G('h2', 'highlight')]);
is('drag a highlight above the warn group and it lands under it',
    A.moveGroupBefore('h2', 'w1') && names(ctx.cfg.groups), 'w1/w h2/h h1/h');
cfgset([G('w1', 'warn'), G('w2', 'warn'), G('h1', 'highlight')]);
is('drag the second warn group to the very top',
    A.moveGroupBefore('w2', 'w1') && names(ctx.cfg.groups), 'w2/w w1/w h1/h');
cfgset([G('w1', 'warn'), G('h1', 'highlight'), G('h2', 'highlight')]);
is('dropping past the last column sends it to the end',
    A.moveGroupBefore('h1', null) && names(ctx.cfg.groups), 'w1/w h2/h h1/h');
is('dropping a group on itself does nothing', A.moveGroupBefore('h1', 'h1'), false);
cfgset([G('w1', 'warn'), G('h1', 'highlight')]);
is('a drag the clamp undoes reports false, so the board only redraws',
    A.moveGroupBefore('h1', 'w1'), false);
is('an unknown id is refused', A.moveGroupBefore('nope', 'w1'), false);

/*── and every accepted move wrote the config exactly once ──*/
is('seven moves were accepted above, and seven were saved', saves, 7);

console.log('');
if (fails) {
    console.log(fails + ' of ' + ran + ' group-order checks failed.');
    process.exit(1);
}
console.log('All ' + ran + ' group-order checks passed.');
