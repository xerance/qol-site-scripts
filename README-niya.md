# NiyaVisited

**Current version: 4.6.3**

A small userscript for **Koakuma** — `koakuma.moe` (main address) and `koakuma.si`
(mirror). That is where **niyaniya.moe** and **hdoujin.org** went: the two sites merged
into one codebase with one gallery id space. `niyaniya.moe` now serves only a page
listing the new addresses, and `shupogaki.moe` is gone.

It does four things:

1. **Marks galleries you've already opened** — a blue wash over the cover while there
   is still something left in it; once you have read the whole thing the cover goes
   grey and takes a large green tick.
2. **Shows when you opened it** — `👁 3h`, `👁 2d`, in blue.
3. **Shows how far you read**, when Koakuma knows — `📖 14/71` part way, `✓ 71`
   finished, in green rather than blue because it is a fact from your account rather
   than an inference from your clicks. This is a **second badge**, not a replacement:
   the two answer different questions (see below).
4. **Flags a gallery that changed since you looked** — it keeps its full colour, gets an
   orange ring and reads `⬆ NEW` in place of the blue badge, however much of it you had
   already read.

It works on every surface where cards are listed: the homepage rows, `/browse`, search,
`/library`, and the related-gallery rows on a gallery's own page. It leaves the **reader**
(`/g/{id}/read/{n}`) alone.

## Two histories, and why both

Koakuma keeps a history of its own, under **Library → History**, with your place in each
gallery and a CSV export. v4 reads it and shows it. It is **not** a replacement for the
local history, and the script does not treat it as one:

- **The site records reading, not looking.** A history entry appears when you open the
  *reader*. Opening a gallery's page — reading the tags, deciding against it — leaves no
  trace. On the account this was built against the site's history held **1 gallery**
  against **136 favourites**, so almost everything you have seen is invisible to it.
- **The site barely shows it on a listing.** It does draw your place on the cover — a
  hairline bar along the bottom with a screen-reader label beside it — but there is no
  number to read, no date, and no "hide read" filter. The bar is three-quarters of a
  pixel tall and the same colour as half the site's furniture.

So both are shown. What the site adds is the two things a local store cannot know: a
gallery you read **on another device**, and **how far you got**.

**Page numbers come off the card, not the cache.** That hairline bar carries a
`<span class="sr-only">Read 5 of 67 pages</span>`, which is on the page the moment you
close the reader — so the `📖 5/67` pill is never stale, whatever the cached history
says. The cache is kept for the one thing the card never mentions: *when* you read it.
A gallery the card says you have read but the cache has not caught up with triggers one
forced re-read, so the tooltip gets its date too.

`GET /api/v1/me/history` hands that over on nothing but your session cookie — no API key,
no CSRF token, 30 entries a page, newest first. The script reads it on load, at most once
every six hours, and caches the result. **Nothing is ever written to your account**: your
reading places and History page are left exactly as the site made them.

## Visited and read are different things

Since 4.1 each fact gets its own badge, stacked in the corner of the cover:

| badge | source | means |
|---|---|---|
| `👁 3d` | this script | you opened the gallery's page |
| `📖 14/71` | your account | Koakuma says you read to page 14 of 71 |
| `✓ 71` | your account | Koakuma says you read all 71 pages |
| `⬆ NEW` | both | the gallery itself changed since you looked |

### Your own rating, on the cover

Koakuma prints the rating you gave a gallery as a line of text under its title — that
line *is* your rating, not the site's average, which never appears on a card at all. With
**Show your own rating on the cover** on (the default), the score appears as stars:

- **Under the tick**, on a gallery you have finished, so the tick, the page count and the
  stars read as one stack.
- **At the same height** on anything else. A card with no tick still holds the space the
  tick and the page count would have taken, so the stars land on exactly the line they do
  on a finished card and a row of covers reads straight across. Like the tick, they step
  aside while you hover.

Not a corner, which was the first attempt and was wrong: the age mark and the artist's
name on these covers are painted into the image rather than being elements, so nothing can
measure them and which corner is clear changes with the artwork.

Halves are exact: the stars are two copies of `★★★★★`, a dim one and a gold one clipped to
the score, so 4.5 is four and a half rather than rounded to either side.

The text line is hidden by default, since the stars have already said the number. **Keep
the site's rating line under the title too** brings it back if you want both. It is the one
option in this script that is off unless you ask for it — everything else adds something,
while this one puts back a repeat. With the stars switched off the line is all there is, so
it shows regardless.

This costs no requests — the number is already on the card. The **average** rating is a
different matter: it is not on cards at all, only on a gallery's own page, so showing it
would mean one fetch per card. That is the per-gallery queue v4 deleted, and it is not
coming back for a number.

A card can carry `👁 3d` and `📖 14/71` at once, or either alone — you can read something
on your phone without ever opening it in this browser, and you can open fifty galleries
without reading one. `⬆ NEW` replaces the blue badge rather than joining it: it is the
same fact plus news, and its tooltip still gives the time the blue badge would have shown.

Turn the split off (**Settings → Show visited and read as separate badges**) and you get
4.0's single badge back, where the site's page count wins whenever it has one.

## Three things a cover can be

The cover itself says where you stand, so you can tell at a glance without reading the
pills:

| cover | means |
|---|---|
| **blue wash** | you have opened it, and there is still something left in it — part way through counts |
| **greyed out, big green tick** | finished: every page read, nothing to come back for |
| **orange ring** | changed since you looked, whatever you had read of it |

**Finished is the state worth shouting about,** and it gets two marks at once. The colour
drains from the cover and the text under it (`grayscale(1) brightness(0.45)`) — in a grid
of cover art colour is the loudest channel there is, so taking it away from what you have
finished does more for the ones you haven't than any outline could — and a tick large
enough to read across a whole page lands in the middle of the cover, with the page count
under it. The small `✓ 71` pill stands down when the tick is there rather than saying the
same thing twice.

The tick is an SVG, so it scales with the cover instead of being one fixed size for a
thumbnail and a full-width card alike, and both marks **step aside while you hover**: the
colour comes back and the tick fades out, so nothing is ever hidden from you.

Only *finished* fades. A gallery you abandoned on page 3 keeps the plain blue wash,
because that is one you may well go back to. An updated gallery is never faded or
stamped, however much of it you had read — new pages are the whole point of flagging it.

Each mark has its own switch, so you can keep the pills and drop any of them.

> **On the blue.** Koakuma's own accent is `rgb(47, 116, 208)`, so the blue marks here sit
> in the same family as the site's links, its followed-tag chips and its read-progress
> bar. 4.3 tried violet to separate them; 4.4 went back to blue on purpose. The greyed
> cover and the green tick carry the "done" signal now, which is what needed to stand
> out, and blue for "been here" reads as part of the page rather than stuck on top of it.

## Settings

The **👁** button at the right-hand end of the site's tab strip — the underlined row that
reads *All / Koharu / Sukebe / Koakuma* on the home page, and something else on every other
page. NiyaTags' **🏷** sits beside it if you have both installed, always in that order.
Five switches, all on by default:

- **Show visited and read as separate badges** — off gives one badge, as above.
- **Flag a gallery that changed since you looked** — the `⬆ NEW` check.
- **Tint the cover of a gallery you have opened** — the blue wash on anything unfinished.
- **Stamp a finished gallery with a tick** — the big tick in the middle; off puts the
  `✓ 71` pill back in the corner.
- **Grey out a gallery you have finished** — on anything read end to end.

The orange ring on an updated card stays whatever those are set to; that one is news,
not history. The two cover switches have been renamed as the marks changed — the visited
one from **tint** to **ring** and back to **tint**, the finished one from **tint out** to
**grey out** — and each time the answer you gave is carried forward rather than reset,
because it has always been the same
question: should a gallery you are done with fade back?

Below them is a legend with the real badges in their real colours, and a line saying how
many galleries the site has a reading record for. The footer has **Re-read the site's
history** (the six-hour cache, forced) and **Forget local visits…**, which clears this
script's own record and nothing else — your Koakuma history is untouched, so the green
badges come straight back on the next refresh.

Settings live under `niya-visited-config` and follow you between tabs and across both
addresses, like the histories do.

## How it works (short version)

- When you open a gallery (`/g/{id}`) or its reader, the script saves that id and the
  current time.
- On any listing it checks each card against that list and adds the tint + badges.
- It also marks a card the instant you click it (left **or** middle click), so the
  highlight is already there if you hit **Back** or open it in a new tab. The **back and
  forward buttons on a mouse** are ignored: they fire the same `auxclick` event at
  whatever the pointer is over, which until 4.1 recorded a visit to whatever card you
  happened to be hovering as you navigated away.
- Cards carry the gallery's own timestamp in a `<time datetime>`, to the second. The
  script saves the stamp a gallery had when you opened it; if the one on the card no
  longer matches, the gallery has been touched since and is flagged `⬆ NEW` instead of
  being dimmed into the "seen that" pile.

History lives in your userscript manager's own storage (via `GM_setValue`/`GM_getValue`),
not in any one website, so **koakuma.moe and koakuma.si share one history** — open a
gallery on one and it shows visited on the other. Open tabs update live, no reload.

Each saved entry is `{ t, u }`: `t` is when you last opened it, `u` is the listing stamp
it carried at that moment. The site's history is cached separately under
`niya-visited-read` as `{ ts, items: { id: { v, p, n } } }` — when you read it, your page,
and the page count.

A gallery known **only** from the site's history has no remembered stamp to compare, so
its `⬆ NEW` check falls back to the clock, and no stamp is adopted for it — that belongs
to a local visit, and there hasn't been one.

> **Upgrading from v2?** Your old history does not carry over, and can't. v2 keyed
> galleries by the old sites' ids, tagged `ny:` or `hd:`; the move re-minted every id
> (old NiyaNiya ids ran past 27 000, Koakuma's newest is around 19 200), so there is no
> way to map them forward. v3 keys bare Koakuma ids, which can't collide with the old
> prefixed ones — so the old entries are left sitting in storage untouched rather than
> deleted. Clear them yourself if you want the space back.

## Install

[**Install NiyaVisited**](https://raw.githubusercontent.com/xerance/qol-site-scripts/master/niya-visited.user.js) — open that link with Violentmonkey or Tampermonkey
installed and it will offer to install the script. Installing from the link registers
the script's update URL, so later fixes show up as an update prompt rather than needing a re-paste.

You can also save the file and use your manager's "install from file" option, or paste the
contents into a new script.

Then visit koakuma.moe, open a gallery and go back to the listing — it should be tinted
with a timestamp badge in the corner of the cover.

## Customizing the look

Behaviour is in the settings window; the colours are at the top of the script:

```js
const HIGHLIGHT   = 'rgba(2, 129, 255, 0.22)';   // wash over a visited cover
const VISIT_BG    = 'rgba(2, 129, 255, 0.88)';   // "you opened this" pill
const DONE_FILTER = 'grayscale(1) brightness(0.45)'; // a finished cover
const DONE_FADE   = '0.45';                      // and the text under it
const BADGE_FG    = '#ffffff';                   // text colour of the pills
const UPDATE_BG   = 'rgba(255, 140, 0, 0.95)';   // the "updated" ring and badge
const READ_BG     = 'rgba(32, 168, 96, 0.92)';   // "the site says you read it"
```

Refresh behaviour is three constants below those: `READ_REFRESH` (6 hours),
`READ_PAGE_SIZE` (30, the API's own maximum) and `READ_MAX_PAGES` (40, so a very long
history can't turn one page load into hundreds of requests).

The badges sit top-right of the cover, clear of the language flag (top-left) and the
site's own read-progress bar (along the bottom) — and of NiyaTags' chip strip, which
takes the bottom too. Move them via the `.niya-badges` rule in the styles section; the
pills themselves are `.niya-badge` plus `.niya-badge-seen`, `-read` or `-new`.

## Clearing your history

**Forget local visits…** in the settings window does it for the local half. Or go to the
storage directly, since it lives in your userscript manager rather than in the page:

- **Violentmonkey / Tampermonkey:** open the dashboard → **NiyaVisited** → the **Storage**
  (or **Values**) tab → delete the `niya-visited` entry. Delete `niya-visited-read` too
  and it is simply re-read from the site on the next page load; delete
  `niya-visited-config` to go back to the default settings.

Clearing the script's storage does **not** clear Koakuma's own history — that is on your
account, under **Library → History**, which has its own *Clear* button.

## Notes / limits

- This is still a **bare** version: no hiding, no filtering, no import/export — just
  highlight + badges + the updated flag.
- Signed out, the site's history simply isn't available; the script keeps the cached copy
  and carries on with the local one.
- A gallery is flagged `⬆ NEW` on the strength of its listing stamp moving. That stamp
  changes for any edit to the gallery, not only for added pages.
- Visits recorded by mistake before 4.1 (see the mouse side buttons, above) can't be told
  apart from real ones afterwards. **Forget local visits…** is the blunt fix; the site's
  half of the history is unaffected by it.
- If the site changes its HTML, the hooks to check first are `article[data-gallery-card]`
  (the site's own attribute), the `<figure>` overlay the badges are placed in, and the
  `Read 5 of 67 pages` label inside the figure that the `📖` pill is read from. For the
  read history it is `/api/v1/me/history`, whose entries carry `viewed_at`, `page` and
  `pages` with the gallery id under `relationships.gallery`.
---

# NiyaTags (companion script)

**Current version: 4.5.1**

`niya-tags.user.js` is a **separate** userscript in this folder, independent of NiyaVisited
so you can install and toggle it on its own. It colour-codes the tags you follow on
Koakuma.

> **v4 is a different design from v3.** v3 kept its own list of which tags matter, next to
> the site's own follow list — two lists to maintain, and an API key just so cards could
> show tags the server was already willing to render. v4 splits the job: **the site owns
> which tags you follow, this script owns what they mean.** The API key, the request
> queue and the tag cache are gone with it. See *Upgrading from v3* below.

## What it does

- Which tags matter is your **Koakuma follow list** (Library › Followed tags). Set
  **Settings › Display › Gallery cards › Tags** to *Followed only* — the default — and the
  server prints a gallery's followed tags on every card, for free — **up to eight**.
  Past eight it truncates, and the script can only colour what the server printed, so a
  gallery carrying nine of your followed tags may miss the ring its warn group would
  otherwise have given it. In practice eight is plenty; it is a footnote, not a problem.
- This script sorts those followed tags into **groups**, each with a name and a colour.
  A group is a **warn** group (things to flag), a **highlight** group (things to spot), or
  a **block** group — which paints nothing and instead hands its tags to Koakuma's own
  block list, so galleries carrying them drop out of every listing. A followed tag in no
  group is **unsorted** and chips in grey.
- On listings, matching tags appear as chips along the bottom of the cover **in their
  group's colour**, plus a ring around the card. **Precedence** for the ring: warn groups
  beat highlight groups, and within a kind the group higher in the list wins.
- On a gallery's own page every tag gets a small button — **＋** to follow it, **●** for
  followed-but-unsorted, **✓** for one in a group — and tags in a group take that group's
  colour. The site's own chip is restyled where it stands, so its gallery count and its
  five voting controls keep working.

## No API key

Following and unfollowing go through
`POST`/`DELETE /api/v1/me/relationships/followed-tags`, which accepts either a bearer key
**or** the site's session cookie plus the CSRF token from `<meta name="csrf-token">` — the
same pair the site's own Follow button uses. The script uses the latter, so there is
nothing to create, paste or store. Reading needs no key either: the tags are already in
the page.

The one thing with no API behind it is *listing* your followed tags, so the script reads
`/library/tags` itself, a few times a day and whenever you press **Re-read follow list**.
That list is only used to populate the settings window — cards are painted from what the
server already printed — so a stale or unreadable copy costs nothing on screen.

## Using it

- The **🏷 button** sits at the right-hand end of the site's tab strip: the underlined row
  of links under the header, which reads *All / Koharu / Sukebe / Koakuma* on the home page
  and on Browse, *Overview / Collections / …* on a gallery, *Display / Content filtering /
  …* in settings. Different links on every page, but always present — which is why it is a
  steadier home for the button than a corner of the viewport.
- On any page with no such strip, it falls back to floating in the bottom-right corner.
- NiyaVisited's **👁** shares the same slot and sits to its left. Neither script knows
  whether the other is installed; whichever loads first builds the slot, and a CSS `order`
  on each button keeps them in that order regardless.

### The per-tag menu

One menu does all the filing, wherever you meet a tag — its button on a gallery page, its
chip in the settings window, or **＋** on a search result:

- **Pick a group** — files the tag there, and follows it first if it isn't followed yet.
  That is the one-click path: follow and colour in a single action. Picking the group it's
  already in takes it out again.
- **Follow, leave unsorted** / **Move to unsorted** — followed, grey, no group.
- **Unfollow on the site** — removes it from your follow list everywhere, and forgets its
  group.
- **Block on the site…** — this is *Koakuma's own block*, not a NiyaTags group: it hides
  galleries carrying the tag from you. It asks first, and you undo it in Koakuma's
  settings, not here.

### Settings window

- **Replace the site's tag text on cards with chips** (default on): hides the tag row the
  site prints under a card and shows the same tags as coloured chips on the cover instead,
  so they aren't listed twice. Turn it off and the site's row stays, with chips only for
  tags you've put in a group.
- **Show namespace initial on chips** (default off): chips read `f:tanned` rather than
  `tanned`. `f`=female, `m`=male, `a`=artist, `l`=language, `p`=parody, `u`=uploader,
  `o`=other, `t`=tag, `mix`=mixed, `mag`=magazine, `char`=character, `circ`=circle,
  `cat`=category, `cos`=cosplayer.
- **Follow a tag:** type two or more characters and the picker queries the site's own tag
  completion (`/api/v1/tags?filter[prefix]=`). Results show the namespace, how many
  galleries carry the tag, and whether you already follow it. Press **＋** on a result for
  [the per-tag menu](#the-per-tag-menu) — the same one a tag gets on a gallery page, with
  every group in its own colour — and pick where it goes. The result line then re-reads
  itself from the site, so its *followed* mark is never a guess.
- **The board:** **Unsorted** first — the tags you follow but haven't filed, with a count
  in its heading and `bottom priority` beside it — then one row per group, strongest
  first, and last a **Blocked** column of everything Koakuma is hiding for you that none
  of your block groups accounts for. Each group row carries its priority number, a drag handle, a colour swatch, an
  editable name, a
  **warn / highlight / block** toggle, up and down arrows, a delete, and its tags as
  chips — click a chip to move it. Deleting a group leaves its tags followed; they just
  become unsorted. Deleting a *block* group unblocks its tags first, so it can't leave
  galleries hidden with nothing on screen to explain why.
- A tag you've filed but have since unfollowed on the site shows **struck through**, with
  a note saying it won't appear on cards.

### Priority: the board order is the answer

A gallery often carries tags from more than one of your groups. The group **nearest the
top of the board** wins: it colours the ring around the card, and its chips come first
along the bottom of the cover. So the board reads top to bottom as the order a card is
painted in — there is no second, invisible rule to remember.

**Warn, highlight and block are separate ladders**, under their own headings, each
numbered from 1. Every warn group is ahead of every highlight group whatever the numbers
say, so `Warn 2` still beats `Highlight 1`. The numbering is per kind because that is the
only comparison a group can lose: a highlight group can never climb above a warn one, so
calling the first highlight group "3" would describe the list rather than tell you
anything you can act on. Warn numbers are tinted to keep the two runs distinct.

Order among **block** groups changes nothing, and the board says so rather than implying
otherwise: a blocked gallery never reaches a listing, so there is no card for a block
group to win. They sort last because that is where "paints nothing" belongs.

Two ways to change the order within a ladder:

- **Drag a row** by the handle (`⠇`) on its left. A blue line on the top or bottom edge
  of the row you're over shows where it would land.
- **The ▲ and ▼ arrows**, one step at a time. Same move, no pointer precision needed.

A group **stays on its own ladder**. Drag a highlight up among the warns and it lands at
the top of the highlights rather than above them; drag a warn group to the bottom and it
stops at the end of the warns. The arrows grey out at those edges for the same reason.
The one way to change ladders is the **warn / highlight / block** toggle, which cycles in
that order, moves the group to the bottom of the warns, the top of the highlights, or in
among the blocks, and renumbers. Toggling *into* or *out of* block is not a relabelling —
it blocks or unblocks everything the group holds — so it asks first, with the count.

A followed tag in no group is last of all, behind every group. **Unsorted** still sits at
the *top* of the board, because it is the pile of work rather than a rung on a ladder:
its heading counts what is left to file, and `bottom priority` beside it says where those
tags come on a card. Position in the board is priority for groups only.

> Why warn beats order: a warn group exists to stop you, and a flag you can bury by
> dragging something above it isn't a flag. Order decides between groups of the same
> kind, which is where it is actually ambiguous.

### Block groups

A block group is the one kind that reaches outside the script. Filing a tag into one calls
the same endpoint Koakuma's own block control calls, and taking it out again calls the
inverse — so the group is a list you can read back and change, rather than a one-way trip
through the site's settings page.

Both directions **ask first**, because both are visible site-wide: blocking hides
galleries everywhere, and unblocking a tag somebody set by hand would be just as
presumptuous.

Three things worth knowing:

- **Blocking is not following.** A blocked tag leaves your follow list, which is the
  site's behaviour, not ours. Unblocking does **not** follow it again — guessing would
  hand you a follow you never asked for — so the tag leaves the board until you follow it
  back. The menu's **Follow, leave unsorted** is right there for that.
- **A blocked tag's chips never appear on a card**, because the card never appears. The
  column in settings is the only place you see the group's contents.
- **The column tells you when it is lying.** The block list is read back from
  `/settings/content`, so if a tag is filed in a block group but isn't actually blocked on
  the site — you blocked it in another browser, or a request failed — the column says so
  and offers a **Block them now** button. If that page can't be read at all, it keeps the
  last list it knew and says the read failed, rather than reporting "none blocked" and
  offering to block everything again.

A single tag can still be blocked without filing it anywhere, from **Block on the site…**
in its menu; when it's already blocked that entry becomes **Unblock on the site**.

#### The Blocked column

Tags blocked that way belong to no group, and a blocked tag isn't followed — so without
somewhere to show them they'd appear nowhere on the board at all. The **Blocked** column
at the foot of the board is that place: everything the site is hiding for you that no
block group of yours claims, marked `hidden by the site` and chipped in a darker grey
than unsorted, because it isn't work waiting to be done.

Click a chip there to unblock it, or file it into a block group — which costs no request,
since the tag is already blocked; it just moves from the leftovers into a group you named.
The column disappears when it's empty and you have no block group, so blocking nothing
costs you no clutter.

## Storage / clearing

Stored in your userscript manager, like NiyaVisited:

- `niya-tags-blocked` — the tags Koakuma has blocked for you, as last read from
  `/settings/content`, so a block group's column can admit when it is out of step. A
  cache of the site's state; deleting it changes nothing on the site.
- `niya-tags-config` — your groups (`{id, kind, name, color}`), which tag id is in which
  group, the tag names it has learned, and the two display options.
- `niya-tags-followed` — a copy of your follow list with the time it was read, so the
  settings window has something to show before the next refresh.
- `niya-tags-v3-backup` — your v3 settings exactly as they were, written once when v4
  first runs, in case you want to undo the upgrade by hand.

**Reset groups and colours…** in the settings footer deletes the groups, the group
assignments, the learned names and anything v2 or v3 left behind. It asks first. It
**does not unfollow anything** — your followed tags stay followed and keep showing on
cards, just without colours; unfollow from Library › Followed tags, or one at a time from
a gallery page. It does not touch NiyaVisited either.

> **Upgrading from v3?** Your groups, names and colours carry over. The tags in them do
> not carry over automatically, because v4 colours what you *follow* and v3's tags were
> only ever local. So on first run the 🏷 button gets a red dot, and the settings window
> offers to follow them: it lists exactly which tags and which group each will land in,
> and **nothing is followed until you press the button**. Press *Skip* and the groups stay,
> empty, until you follow those tags yourself.
>
> One rule changed with it: a group holds **tag ids** now, so v3's bare entries
> (`lolicon` matching the name in any namespace) are gone. Following is per tag id
> anyway, so the migration resolves each v3 entry to one real tag — and tells you if a
> label no longer matches anything.

## Notes / limits

- **You can only colour tags you follow.** That is the trade for having one list instead
  of two. A warn group therefore means following the thing you want flagged, which is the
  same intent — you want it surfaced. If you'd rather not see it at all, that's the site's
  **block**, in the per-tag menu.
- Set **Gallery cards › Tags** to *None* and there is nothing on a card to colour. The
  settings window says so if it sees a listing whose cards carry no tags at all.
- The chip strip sits along the **bottom** of the cover; NiyaVisited's badge is
  **top-right** and the language flag is top-left, so the three don't collide. Reposition
  via the `.niyat-chips` rule.
- If the site changes its HTML, the hooks to check first are `a[href^="/tags/{id}"]` with
  `title="namespace:name"` (both on cards and on gallery pages), the `[data-tag]` wrapper
  that carries the vote buttons on **gallery pages only**, and the `h1` on `/library/tags`
  that the follow-list reader uses to tell a real page from a redirect to sign-in.
