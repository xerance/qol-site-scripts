# qol-site-scripts

A small collection of quality-of-life userscripts for a few sites — tracking **what you've
already seen** (visited items, timestamps, update flags, a personal tag system), cutting
long lists down to **what you actually want**, and getting rid of annoyances like popunder
ads.

All are plain userscripts for **Violentmonkey / Tampermonkey**. They store everything
client-side (your userscript manager / the site's `localStorage`) and need no account or
server of their own.

## Scripts

### NiyaVisited — `niya-visited.user.js`
For **koakuma.moe / koakuma.si** (what niyaniya.moe and hdoujin.org became). Highlights
galleries you've opened — tinted blue while there is still something left in them, greyed
out under a big green tick once you have read them end to end — shows a "last viewed" timestamp on each card, and
flags one that has been updated since you looked. Alongside that it shows Koakuma's own read history and
page progress (`📖 14/71`, `✓ 71`), which the site itself only hints at with a hairline
bar — read on your phone and the card is marked on your desktop. Opening a gallery and reading it are
different facts, so they get a badge each. One history across both addresses, no API key.
→ details in [README-niya.md](README-niya.md)

### NiyaTags — `niya-tags.user.js`
Companion to NiyaVisited: colour-codes the tags you **follow** on Koakuma. The site owns
which tags you follow; this sorts them into any number of **warn** and **highlight** groups
(each with a colour) and gives matching galleries coloured chips + a ring. A **block**
group instead hands its tags to Koakuma's own block list, so their galleries drop out of
every listing. Follow, file or unfollow a tag straight from a gallery page, and optionally
let the chips replace the tag text the site prints under each card. **No API key needed.**
→ details in [README-niya.md](README-niya.md)

### F95Visited — `f95-visited.user.js`
For **f95zone.to** (the Latest Updates / SAM grid). **Fades games you've opened** so unseen
ones pop, shows a "last viewed" timestamp, and flags games with an **⬆ UPDATE** badge when
their version is newer than the one you last saw.
→ details in [README-f95.md](README-f95.md)

### CumstVisited — `cumst-visited.user.js`
For **cum.st** (OnlyHaven). **Fades posts, DMs and creators you've opened** so unseen ones pop
out of the grid, and shows a "last viewed" timestamp on each card. Posts and DMs are keyed by
their own ids, so they stay marked wherever they turn up (global feed, creator page, tags,
search). A **"Hide visited" button** in the site's own toolbar (or `Alt`+`V`) hides them
entirely, leaving only what you haven't opened.
→ details in [README-cumst.md](README-cumst.md)

### PawchiveVisited — `pawchive-visited.user.js`
For **pawchive.pw**. **Fades posts and creators you've opened** so unseen ones pop out of
the grid, and shows a "last viewed" timestamp on each card. Posts are keyed by their own
service id, so they stay marked wherever they turn up (global feed, a creator's page, tags,
search). A **"Hide visited" button** above the listing (or `Alt`+`V`) hides them entirely,
leaving only what you haven't opened.
→ details in [README-pawchive.md](README-pawchive.md)

### PawchiveNoPopunders — `pawchive-no-popunders.user.js`
For **pawchive.pw**. Stops the popunder ad window that opens when you click a card. The page
injects its ad loader itself and runs a fallback engine from the script's `onerror`, so
blocking the request alone doesn't help — this drops the script element *before* it's
inserted, so neither handler ever fires, and gates `window.open`, `anchor.click()` and
`form.submit()` to same-site URLs as a backstop that doesn't care what the ad domain is
called this week. Your own clicks are left alone, so the site's in-page navigation still
works; a heavier click shield is there behind a setting if an ad ever gets through.

### PawchiveViewer — `pawchive-viewer.user.js`
For **pawchive.pw** post pages. **Click an image or video to open it in a full-screen viewer**
instead of having the tab jump to the raw file. Page through every picture and video in the
post with the side arrows or `←`/`→` (`Home`/`End` for the first and last), with a `3 / 21`
counter and the file name up top. Full-size images load behind the thumbnail you clicked, and
the next couple are fetched ahead. `1:1` (or `Z`) shows an image at actual size, and you drag
it to pan. Like CumstVideoViewer, **double-click toggles fullscreen** (`F` too), and the viewer
**only closes with its ✕ button**: clicks on the dark margin and the Escape key leave it open
(Escape still leaves fullscreen). A video plays in the site's own player, moved into the viewer
and put back where it was when you close it, so HLS streams keep working. A click on its
picture plays or pauses it, and its control bar works as usual. The player's fullscreen button
takes the whole viewer full screen, arrows included. The viewer handles every click on it
itself, so none of them can set off the popunder. Escape-to-close, close-on-backdrop and
wrap-around are settings at the top of the script.

### CumstNoPopunders — `cumst-no-popunders.user.js`
For **cum.st** (OnlyHaven). Stops the **tab-under**: the ad's listener sits on `document.body`,
and your first click anywhere throws *your own page* into a new window (`window.open(location.href,
'_blank')`) and drops the ad into the window you were already in (`location.href = …`). It works
by keeping the ad script from loading at all — **any `<script src>` that isn't served by cum.st
itself** is dropped before it runs, which doesn't care what the ad network is called this week —
and by refusing `window.open` outright as a backstop. Script-made clicks and form submits that
would leave the site or open a window are cancelled, and your real clicks on site links are kept
away from the ad's listeners so posts open in the same tab (Ctrl/middle-click still open a new
tab). Trade-off: navigation does full page loads instead of the site's in-page routing.

Note what it *can't* do. Once a foreign script is running and hears a click, it can take the
window and nothing in the page can stop it: `location`'s `href`/`assign`/`replace` are
non-configurable own properties of the window, so no userscript can hook or cancel them, and
Firefox has no Navigation API to cancel the navigation with either. The same goes for the ad
cards the site now puts in the grid — those are cross-origin iframes, and a click inside one is
the iframe's business, not the page's. Keep uBlock Origin on for those.

### CumstVideoViewer — `cumst-video-viewer.user.js`
For **cum.st** (OnlyHaven) post pages. In the video viewer, **double-click toggles
fullscreen**, and the viewer **only closes with its X button**: clicks on the dark margin
around the player and the Escape key no longer close it (Escape still leaves fullscreen).
A single click still plays/pauses. On desktop, double-clicking the left/right side no longer
seeks ±10s; double-tap seeking on touch screens is unchanged.

### MTeamCovers — `mteam-covers.user.js`
For **M-Team** (`kp.m-team.cc`). Replaces the 52×70 px row thumbnail with **large cover
art** — either a wide row that keeps every column the site shows, or a card grid. The site
draws a placeholder for most rows, but its own list API carries a cover for nearly all of
them, so the script reads the response the page already asked for and paints from that: no
extra requests, and art on torrents that looked like they had none. Also prints the DMM
actress/maker/series and tags M-Team has but doesn't show, and unclamps the one-line title
so long (or translated) names are readable without hovering.
→ details in [README-mteam.md](README-mteam.md)

### SubtitleCatLangFilter — `subtitlecat-lang-filter.user.js`
For **subtitlecat.com** subtitle pages. Adds a **floating "🌐 Languages" button in the
bottom-right corner** that opens a filter panel: tick the languages you want and the ~150-row
grid shows only those, or flip **"only languages with a subtitle"** to hide every row that
still needs translating. Your picks are remembered across pages and visits, and the button
shows how many of the languages are still on screen.
→ details in [README-subtitlecat.md](README-subtitlecat.md)

## Install

1. Install **Violentmonkey** or **Tampermonkey**.
2. Click the install link for each script you want. Your manager will offer to install it.

| Script | Site | Version | |
| --- | --- | --- | --- |
| NiyaVisited | koakuma.moe / koakuma.si | 4.6.3 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js) |
| NiyaTags | koakuma.moe / koakuma.si | 4.5.1 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-tags.user.js) |
| F95Visited | f95zone.to | 1.1.1 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/f95-visited.user.js) |
| CumstVisited | cum.st | 1.3.5 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/cumst-visited.user.js) |
| CumstNoPopunders | cum.st | 1.1.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/cumst-no-popunders.user.js) |
| CumstVideoViewer | cum.st | 1.0.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/cumst-video-viewer.user.js) |
| PawchiveVisited | pawchive.pw | 1.1.1 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/pawchive-visited.user.js) |
| PawchiveNoPopunders | pawchive.pw | 1.0.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/pawchive-no-popunders.user.js) |
| PawchiveViewer | pawchive.pw | 1.0.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/pawchive-viewer.user.js) |
| MTeamCovers | kp.m-team.cc | 1.1.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/mteam-covers.user.js) |
| SubtitleCatLangFilter | subtitlecat.com | 1.2.0 | [install](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/subtitlecat-lang-filter.user.js) |

They're independent — install any subset. Installing from these links registers each
script's update URL, so later fixes arrive as an update prompt; saving the file and using your
manager's "install from file" option, or pasting the contents into a new script, works too.

See each script's README for settings, storage keys, and how to clear history.

## Maintaining

A version shows up in two places: the table above, and the line under each script's own
README heading. Both are generated from the `@version` headers, so after bumping a script
run:

```sh
node tools/sync-readme-versions.js
```

It rewrites whatever drifted and says what it touched; a run on an already-current tree
changes nothing. `--check` reports drift without writing and exits non-zero. Nothing is
hand-listed — scripts are found by globbing `*.user.js` and matched to a README heading by
their `@name`, so a new script is picked up as soon as it exists.

To have this check and the two below run on every commit:

```sh
cp tools/pre-commit .git/hooks/pre-commit
```

It only ever refuses a commit, never edits or stages anything for you: fix whichever check
complained, or pass `git commit --no-verify` to skip it once. Both checks read the working
tree rather than what's staged, so a partial commit of a half-fixed file can still get
through — it's a safety net, not a gate. Without `node` on `PATH` the hook steps aside
instead of blocking you. It's a copy, so run that line again whenever `tools/pre-commit`
itself changes.

### Testing the side-button guard

Every "visited" script marks a card the moment you click it, and listens on `auxclick` as
well as `click` so a middle-click into a new tab counts. A mouse's back and forward buttons
fire `auxclick` too, at whatever the pointer is over — which is how hovering a card and
pressing **Back** used to record a visit to it. All four scripts now take only buttons 0 and
1, and that is checked by:

```sh
node tools/side-button-test.js
```

It loads each script in a stub DOM, keeps whatever it registers on `click` and `auxclick`,
fires a synthetic event per button at a link the script's own key regex accepts, and watches
whether storage moves. Buttons 0 and 1 are the positive controls — if those record nothing
the stub link is wrong for that script, so a silent pass is reported as a failure rather than
being allowed through. `--before` runs the same cases against the copies in `HEAD`, so a fix
sitting in the working tree can be checked against the behaviour it replaces. No network, no
browser, and it never touches your own stored visits.

### Testing group order

NiyaTags treats the order of its groups as priority, with warn groups pinned above
highlight groups and block groups last of the three, so the settings board reads top to
bottom as the order a card is painted in. Reordering has to keep that true:

```sh
node tools/group-order-test.js
```

It lifts `sortGroups`, `moveGroupBefore`, `canNudge`, `nudgeGroup` and `precedence` straight
out of `niya-tags.user.js` by name — along with the `KINDS` and `KIND_RANK` consts the sort
leans on — and runs them against a stub config, so the test can't drift from the shipped
code. It covers all three ladders: the warn pin, a drag that the pin clamps in either
direction, the arrows greying out at the edge of a kind, a board of nothing but block
groups, and that each accepted move saves exactly once. The drag handlers themselves are
UI and aren't covered — only the move they ask for.
