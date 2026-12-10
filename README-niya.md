# NiyaVisited

**Current version: 3.0.0**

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

**Current version: 2.3.3**

> **⚠️ Out of date — does not run on Koakuma.** This script still targets the old
> niyaniya.moe / hdoujin.org sites, and needs a rewrite: tag links changed from
> `/tag/female:bondage` to a numeric `/tags/68`, galleries lost the hash key its API
> calls were built on, and `api.schale.network` is gone in favour of Koakuma's own
> `/api/v1/` endpoints. Everything below describes the old behaviour.

`niya-tags.user.js` is a **separate** userscript in this folder — your own "My Tags"
system (like E‑Hentai's), independent of NiyaVisited so you can install/toggle it on its
own. It marks galleries whose tags match your lists, as colored chips on the card.

## What it does

- You organize tags into **groups**. There are two kinds — **Highlight** groups (things to
  spot) and **Warn** groups (things to flag/avoid) — and you can make **as many of each as
  you like**, each with its own **name and color**.
- On listings, each card is checked against every group and shows the matching tags as
  chips **in that group's color**, plus a ring. **Precedence** (used for the ring when a
  card matches several groups): warn groups beat highlight groups, and within a kind the
  group higher in the list wins.
- Tags come from the site's **JSON API** (`/books/detail/{id}/{key}`). Since listing cards
  don't include tags, the script looks each gallery up once and **caches** it. Galleries you
  open are cached for free. The API is **strictly rate‑limited (5 req/window)**, so lookups
  run **one at a time**, honoring the `x-ratelimit-*` headers (backing off until the window
  resets and leaving a token for the site itself). A full page therefore fills in **over
  ~20 s** — but it's **visible‑first**: whatever is on screen loads first, re‑prioritized
  as you scroll, so what you're looking at fills in quickly and off‑screen cards follow.
  Nothing gets stuck tagless: a throttled response is re‑queued, not cached as empty.

## Using it

- On **listing pages**, a floating **🏷 button** sits bottom‑right, just **above the site's
  own "Filters" button**.
- On a **gallery `/g/` page**, the button appears **right‑aligned in the action row** next
  to *Copy Tags / Copy Link / Source* (the floating one is hidden there).
- Either way, click it for the settings window.

### Settings window

- Highlighting is always on — there's no master switch to forget. A gallery is only
  marked once one of your groups actually has a tag in it, so an empty setup is quiet.
- **Load on‑screen galleries first** (default on): visible cards load before off‑screen ones,
  re‑prioritized as you scroll. Turn it **off** to load strictly top‑to‑bottom instead.
- **Show namespace initial on chips** (default off): card chips prefix the namespace, e.g.
  `f:tanned` for `female:tanned`, instead of just the name. One letter where it's unique,
  longer only for first-letter clashes: `f`=female, `m`=male, `a`=artist, `l`=language,
  `o`=other, `p`=parody, `t`=tag, `u`=uploader, `mag`=magazine, `mix`=mixed, `char`=character,
  `circ`=circle, `cat`=category, `cos`=cosplayer. The chip colour still shows its group.
- **Groups:** two sections, *Highlight groups* and *Warn groups*. Use **+ Add group** to
  make as many as you want; each group has a color swatch, an editable name, a delete (✕),
  and its tag chips. That's the "how many groups" control — add/remove freely.
- **Adding tags:** type in the search box, choose the destination group in the **“Add to”**
  dropdown, then hit **+** on a result (or press Enter). The search substring‑matches real
  tag names and lists the actual namespaced tags that exist — e.g. `film` → `filming` (any
  namespace), `female:filming`, `male:filming` — each with a colored **namespace badge**.
- **Matching rule:** an entry with a namespace (`female:lolicon`) matches that exact tag; a
  bare entry (`lolicon`) matches that tag in *any* namespace.
- Where suggestions come from (cached ~weekly, per site): the tag API
  (`api.hdoujin.org` / `api.schale.network`) for real `female:`/`male:`/`mixed:` content
  tags and `artist:`/`circle:` names; the API's flat filter list for every other name
  (parody, character, …) as bare suggestions; the `/tags` page for `tag:` names; and every
  tag on galleries you've browsed (which carry the real `parody:`/`character:` namespaces).

## Adding tags from a gallery page

On any gallery's `/g/` page, each tag gets a small **＋** button (it shows **✓** and turns
the group color once the tag is in a group):

- Click it to open a **mini menu** of your groups (each with its color dot). Click a group
  to add the tag there; click again to remove it. A tag can be in **multiple** groups.
- Tags already in a group are **tinted** with that group's color right on the page (the
  highest‑precedence group's color if it's in several), so you see your picks in context.
- The ＋ buttons are on every gallery page, always: tagging is never gated behind
  another setting.

## Storage / clearing

Stored in your userscript manager (like NiyaVisited). Keys:

- `niya-tags-config` — your groups (`{id, kind, name, color, tags[]}`) and the two display
  options. Upgrading from v1.x auto‑migrates your old highlight/warn lists into a
  **Highlight 1** and **Warn 1** group, keeping their colors and tags.
- `niya-tags-cache` — cached gallery→tags (grouped `ny:`/`hd:` like visited). Wipe it with
  the **Clear tag cache** button in settings.
- `niya-tags-vocab` — the cached tag vocabulary for the picker (real API tags + `/tags`),
  per site group, auto‑refreshes weekly.

## Notes / limits

- The chip strip sits along the **bottom of the thumbnail** (above the title), clear of the
  NiyaVisited badge up top. Reposition via the `.niya-tags-chips` rule if you like.
- Suggestions for namespaces other than `tag:` depend on what you've browsed (see "Where
  suggestions come from" above) — they're not all known up front.
