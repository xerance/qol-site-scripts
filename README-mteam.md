# MTeamCovers

**Current version: 1.0.0**

A userscript for **M-Team** (`kp.m-team.cc` and the other `*.m-team.cc` fronts) that puts
large cover art on the browse lists, in place of the 52×70 px thumbnail the site uses.

Two layouts, switched from a toolbar above the list:

- **Rows** (default) — the table stays, with a 300 px cover at the head of each row.
  Everything the site shows is still there: size, seeders, leechers, age, promo badges, the
  download and bookmark buttons, and the column sorting.
- **Grid** — the table is hidden and the same torrents are drawn as a card grid: cover,
  promo badge, size, title, actress/maker/series, tags, seeders/leechers/age.

Plus, in both: the DMM metadata M-Team already has but doesn't print, a hover preview of the
full uncropped image, and a size slider.

## Where the covers come from

This is the part worth knowing, because it isn't what you'd guess from looking at the page.

M-Team renders its own `emptyImg.svg` placeholder for most rows, so it looks like the great
majority of torrents simply have no art. They do. The response to the list's own
`POST /api/torrent/search` carries a usable `imageList[0]` for essentially every item —
mostly DMM jacket images up to 1920×1080 — along with a `dmmInfo` object holding the
actress list, maker, series, product number and keywords. The site just doesn't draw it.

So the script doesn't scrape the DOM for images and doesn't fetch anything per torrent. It
taps `XMLHttpRequest` at `document-start`, reads the JSON the page was already asking for,
and paints from that. **No extra network requests are made.** That's the difference from the
Gazelle/empornium thumbnail scripts, which have to fetch each torrent page because those
trackers have no list API.

One repair on top: covers from the old `attach.m-team.co` host are dead links. The same paths
serve fine from `attach.m-team.cc`, and dropping the `.thumb.jpg` suffix gives the full-size
original, so those URLs get rewritten.

## Toolbar

| Control | What it does |
| --- | --- |
| **Off / Rows / Grid** | Layout. `Off` leaves the site untouched without disabling the script. |
| **size** | Cover width in Rows mode, minimum card width in Grid. Applies when you let go of the handle — dragging it live would relayout a hundred covers per pixel and throw the page around. |
| **hover zoom** | Floating preview of the whole uncropped image. |
| **metadata** | The actress / maker / series / product-number line. |
| **tags** | DMM keyword chips (6 by default; `tagLimit` in the config). |

Settings are remembered in `localStorage` under `mtbc.cfg`, per domain. Clear them from the
console with `localStorage.removeItem('mtbc.cfg')`.

## Notes

- **Long titles.** M-Team truncates the title to one line with an ellipsis. If you browse with
  a page translator, English runs far longer than the Japanese it replaces and most of the
  title disappears. The script unclamps the site's own title element so it wraps instead —
  it doesn't rebuild the text, so translators keep working on it normally.
- **Covers are cropped to 3:2 tiles.** That keeps every row the same height and reserves the
  space before the lazy image lands, so nothing jumps while you scroll. The occasional
  portrait cover loses its edges in the tile; hover shows it whole.
- **Only visible covers download.** Images are lazy, so a 100-row page loads a dozen or so
  until you scroll.
- **`@grant none` is required.** The script has to run in the page's own context for the
  XMLHttpRequest tap to see the site's requests; under a GM_* grant it would get a sandboxed
  window and the tap would see nothing. That's also why config lives in `localStorage`
  rather than `GM_setValue`.
