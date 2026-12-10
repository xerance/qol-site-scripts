# NiyaVisited

**Current version: 3.0.1**

A small userscript for **Koakuma** — `koakuma.moe` (main address) and `koakuma.si`
(mirror). That is where **niyaniya.moe** and **hdoujin.org** went: the two sites merged
into one codebase with one gallery id space. `niyaniya.moe` now serves only a page
listing the new addresses, and `shupogaki.moe` is gone.

It does three things:

1. **Highlights galleries you've already opened** — visited covers get a blue tint.
2. **Shows a "last viewed" timestamp** on each visited card (e.g. `👁 3h`, `👁 2d`).
3. **Flags a gallery that changed since you looked** — it keeps its full colour, gets an
   orange ring and reads `⬆ NEW` instead of a timestamp.

It works on every surface where cards are listed: the homepage rows, `/browse`, search,
`/library`, and the related-gallery rows on a gallery's own page. It leaves the **reader**
(`/g/{id}/read/{n}`) alone.

> **Why not just use the site's own history?** Koakuma does now track what you've read,
> under **Library → History**, complete with a read-progress bar and CSV export. But that
> marker only appears on the History page itself — a gallery you've read front to back
> shows up completely unmarked when you meet it again on `/browse`. There is no "hide
> read" filter either. Browsing still gives you no signal, which is the gap this fills.

## How it works (short version)

- When you open a gallery (`/g/{id}`) or its reader, the script saves that id and the
  current time.
- On any listing it checks each card against that list and adds the tint + badge.
- It also marks a card the instant you click it (left **or** middle click), so the
  highlight is already there if you hit **Back** or open it in a new tab.
- Cards carry the gallery's own timestamp in a `<time datetime>`, to the second. The
  script saves the stamp a gallery had when you opened it; if the one on the card no
  longer matches, the gallery has been touched since and is flagged `⬆ NEW` instead of
  being dimmed into the "seen that" pile.

History lives in your userscript manager's own storage (via `GM_setValue`/`GM_getValue`),
not in any one website, so **koakuma.moe and koakuma.si share one history** — open a
gallery on one and it shows visited on the other. Open tabs update live, no reload.

Each saved entry is `{ t, u }`: `t` is when you last opened it, `u` is the listing stamp
it carried at that moment.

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

Open the script and edit the **Settings** block near the top:

```js
const HIGHLIGHT   = 'rgba(2, 129, 255, 0.22)';   // tint over visited covers
const BADGE_BG    = 'rgba(2, 129, 255, 0.88)';   // timestamp pill background
const BADGE_FG    = '#ffffff';                   // timestamp pill text color
const TRACK_UPDATES = true;                      // set false to drop the ⬆ NEW flag
const UPDATE_BG   = 'rgba(255, 140, 0, 0.95)';   // the "updated" ring and badge
```

The badge sits bottom-right of the cover, clear of the language flag (top-left) and the
site's own read-progress bar (along the bottom). Move it via the `.niya-badge` rule in the
styles section.

## Clearing your history

The history lives in your userscript manager, not in the page, so clear it there:

- **Violentmonkey / Tampermonkey:** open the dashboard → **NiyaVisited** → the **Storage**
  (or **Values**) tab → delete the `niya-visited` entry.

## Notes / limits

- This is a **bare** version: no hiding, no filtering, no import/export, no settings panel —
  just highlight + timestamp + the updated flag. Those can be added later if you want them.
- A gallery is flagged `⬆ NEW` on the strength of its listing stamp moving. That stamp
  changes for any edit to the gallery, not only for added pages.
- If the site changes its HTML, the hook to check first is `article[data-gallery-card]`
  (the site's own attribute) and the `<figure>` overlay the badge is placed in.

---

# NiyaTags (companion script)

**Current version: 3.1.0**

`niya-tags.user.js` is a **separate** userscript in this folder — your own "My Tags"
system (like E-Hentai's), independent of NiyaVisited so you can install and toggle it on
its own. It marks galleries whose tags match your lists with coloured chips and a ring.

## What it does

- You organize tags into **groups**. There are two kinds — **Highlight** groups (things to
  spot) and **Warn** groups (things to flag or avoid) — and you can make as many of each as
  you like, each with its own name and colour.
- On listings, each card is checked against every group. Matching tags appear as chips
  along the bottom of the cover **in that group's colour**, plus a ring around the card.
  **Precedence** (which group colours the ring when a card matches several): warn groups
  beat highlight groups, and within a kind the group higher in the list wins.
- On a gallery's own page, every tag gets a small **＋** button for filing it into a group,
  and tags already in one are tinted with that group's colour.

## Where the tags come from

This is the part that changed most in the move to Koakuma. Three sources, cheapest first:

1. **A gallery's own page** lists every tag in the DOM. Free and complete — opening a
   gallery caches its tags as a side effect.
2. **Listing cards** carry a few tags, governed by **Settings › Display › Gallery cards ›
   Tags**. *Followed only* (the default) shows just the tags you follow on the site; *Up
   to 4* and *Up to 8* show more. The script colours with whatever is there, but never
   caches it as the full answer — it's capped, and ordered by what you follow.
3. **The official API** (`/api/v1/galleries/{id}?include=tags`) is the only way to fill in
   galleries you haven't opened.

> **The API needs a key, and it is capped.** In the API docs' own words, a gallery's tags "follow your
> Gallery cards setting, as in the list of galleries: **none without an API key**". Make
> one under **Settings › API keys** (Koakuma asks for a verified account) with the
> `read` scope, and paste it into the script's settings window. Be aware the API returns
> the **same capped set** your Gallery cards setting allows — with *Followed only* it hands
> back just your followed tags, so a key is not a way around the cap. Only a gallery's own
> page has everything. Without a key the script still works — it just only knows about galleries you have actually opened, and it makes
> **no** API requests at all rather than firing off a pointless one per card.

The old rate-limit gymnastics are gone with the old API: a key buys **240 requests a
minute** rather than the five-per-window ceiling `api.schale.network` imposed, so there's
no priority scheduler any more — just a small queue, three at a time, doing whatever is on
screen first.

## Using it

- On **listing pages**, a floating **🏷 button** sits bottom-right.
- On a **gallery page**, the button appears inline next to **Favorite**.

### Settings window

- **Load on-screen galleries first** (default on): visible cards are looked up before
  off-screen ones, re-prioritised as you scroll.
- **Show namespace initial on chips** (default off): chips read `f:tanned` rather than
  `tanned`. `f`=female, `m`=male, `a`=artist, `l`=language, `p`=parody, `u`=uploader,
  `o`=other, `t`=tag, `mix`=mixed, `mag`=magazine, `char`=character, `circ`=circle,
  `cat`=category, `cos`=cosplayer.
- **API key:** paste it and hit **Test** — it reports back what the API actually did
  (works / rejected / no tags), rather than failing silently.
- **Groups:** two sections, *Highlight* and *Warn*. **+ Add group** makes as many as you
  want; each has a colour swatch, an editable name, a delete, and its tag chips (click a
  chip to remove that tag).
- **Adding tags:** type two or more characters and the picker queries the site's own tag
  completion (`/api/v1/tags?filter[prefix]=`), which needs no key. Results show the
  namespace and how many galleries carry the tag. Pick the destination group in the
  dropdown and press **＋**.
- **Matching rule:** an entry with a namespace (`female:lolicon`) matches that exact tag;
  a bare entry (`lolicon`) matches that name in *any* namespace.

The weekly "vocabulary" cache v2 kept is gone — the live completion endpoint replaced it.

## Storage / clearing

Stored in your userscript manager, like NiyaVisited:

- `niya-tags-config` — your groups (`{id, kind, name, color, tags[]}`), the two display
  options, and your API key.
- `niya-tags-cache` — cached gallery→tags, keyed by bare gallery id, re-checked monthly.
  Each entry records whether it came from a gallery page (complete) or the API (capped),
  and a page entry is never overwritten by an API one. Wipe it with **Clear tag cache**.

**Reset everything…** in the settings footer deletes the lot: groups, cached tags, your
API key, and anything v2 left behind (its `ny:`/`hd:` cache entries and the
`niya-tags-vocab` key v3 never uses). It asks first, and it does not touch NiyaVisited.

> **Upgrading from v2?** Your groups carry over — they're just tag names. v2 labelled a
> highlight group `hi` where v3 writes `highlight`; v3 reads both, so an old group shows
> up in the settings window and can be renamed or deleted like any other. The tag *cache*
> does not: it was keyed `ny:`/`hd:` against the old sites' gallery ids, which were
> re-minted in the move. Clear it, or let the entries age out.

## Notes / limits

- The chip strip sits along the **bottom** of the cover; NiyaVisited's badge is **top-right**
  and the language flag is top-left, so the three don't collide. Reposition via the
  `.niyat-chips` rule.
- Without an API key, a listing only lights up for galleries you've opened before (or for
  whatever few tags the site puts on cards, if you turn that on).
- If the site changes its HTML, the hook to check first is `a[href^="/tags/"][title]`,
  where the title is `namespace:name`. Note that gallery pages wrap each tag in a
  `[data-tag]` element (it carries the vote buttons) and **listing cards do not** — so
  anything that keys off `[data-tag]` sees tags on gallery pages only.
