# 0141: The map shows every chunk the bot has seen, at any zoom (Track P6)

Date: 2026-11-27. Status: accepted. It builds on [0060](0060-surface-layer.md) and
[0062](0062-map-screen.md). There is no new setting and no new dependency. Details are in
[../map.md](../map.md) "Overview".

## Context

The map screen fetched full-detail tiles for a window of at most radius 16 chunks (`MAP_TILES_MAX_R`)
round the view's centre. Zoomed out past 33 chunks across, it showed only a square in the middle,
although the world cache keeps every chunk the bot has seen, in memory and in its region files. The
page also dropped every tile outside its window, so a pan back fetched everything again. A full tile
is about 1.4 KB on the wire, so a wider window would cost too much on a phone.

## Decision

1. **An overview built from the cache, in squares.** A square is one cache region (32 x 32 chunks).
   It comes at two levels: fine, 4 blocks a pixel (128 x 128), and coarse, a pixel a chunk (32 x 32).
   A pixel takes the most common surface name of its columns, their mean y for the relief, the class,
   and the mean liquid depth. Each chunk carries its age, with 65 535 meaning never seen. The page
   paints a square with the tiles' rules (`client/squares.ts` on `paint.ts`): the relief, the liquids,
   the class view and the freshness fade. A chunk never seen stays transparent.
2. **Off the bot's hot path.** `health/map/overview.ts` builds a square on request, one at a time, in
   slices of at most 4 ms that yield to the event loop. A remembered chunk is decoded only as far as
   its column arrays and surface (`decodeMapColumns`). A region file is read without entering the
   cache's LRU. A per-chunk token (the record's CRC-32 or the live summary's revision) lets a rebuild
   re-read only what changed. A rebuild runs when the cache's region counter moved, at most every 30
   s, and only while a page asks. The coarse level is kept for 1 024 squares and the fine level for the
   48 most recently asked.
3. **An index, then batches.** The page asks for the index of its view (each square's `ver`), then
   for the squares it lacks or holds at another `ver`, nearest the centre first. One answer carries at
   most 6 fine or 64 coarse squares. A current `ver` comes back as `same`, and a square still
   building comes back in `pending`. The answers are gzipped, and the palette is the tiles' global
   one. No stream topic is used, so the map works the same without the stream, and the cards ask for
   nothing.
4. **Levels on the page.** There is no overview while the tiles' window covers the view. Past it the
   fine level is drawn under the tiles. Below 0.75 device px a block the coarse level is drawn alone,
   with no tile fetched. The zoom now goes out to 1/16 CSS px a block (it was 1/4).
5. **Kept tiles.** The page keeps up to 2 048 tiles (`MAP_TILES_KEEP`) instead of dropping those
   outside the window. That is about two windows of radius 16 and about 30 MB at most in a browser,
   and the oldest fetched outside the window go first. A kept tile is not covered by the `map` topic,
   so one that was loaded is shown as remembered from the moment it left the window, until a fetch
   brings it again.

## Consequences

- The whole area the bot has seen shows at any zoom. On synthetic natural terrain, a coarse answer
  for 27 squares (8 400 chunks) is 19 962 B gzip, and 4 fine squares are 57 846 B. The random-name
  worst case is 201 030 B, under the new budget `mapOverview` of 256 000. A build costs 17 to 56 us
  a chunk on the PC and 28 on the Mac, and no slice ran over 8.2 ms. On a flat test server, 23 936 chunks built in 414 ms
  of sliced work while the bot answered `/healthz` within 5 ms.
- The overview is up to 30 s behind the cache for remembered chunks; the tiles' window stays live.
- `ver` holds a per-process salt, so after a restart, which brings a new palette, the page fetches its
  squares again once.
- A fine square costs about 100 KB on the server and about 150 KB in a browser. The fine level is
  therefore an LRU, and a far zoom uses only the coarse one.
- The modules' budget rose from 218 500 to 240 000 (the overview and squares modules, about 15 KB).

## Measured

Synthetic, from `PANEL_MEASURE=1 ... test/unit/cache/map-overview.test.ts` on the PC. The cache was written to region
files, and its "natural" terrain is noise heights with a few names, water and sand. Gzip is level 6; sizes in bytes.

| Cache | Level | Answer | Raw | Gzip | Build |
|---|---|---|---|---|---|
| 8 400 chunks, a 21-chunk trail over 27 squares | index | 27 squares | 271 | - | - |
| the same | coarse | all 27 squares, 1 answer | 197 055 | 19 962 | 427 to 542 ms in slices (44 to 56 us a chunk, longest slice 8 ms) |
| the same | fine | 6 squares, 1 answer | 443 119 | 36 724 | - |
| 4 096 chunks, a block of 4 squares | coarse | 4 squares | 29 425 | 6 342 | 206 to 227 ms (48 to 51 us a chunk) |
| the same | fine | 4 squares | 295 425 | 57 846 | - |
| the same, random names (worst case) | fine | 4 squares | 296 065 | 201 030 | - |

One full square (1 024 chunks) took 51 ms in all, with the longest slice 5 ms, and timers ran between the slices.
Reading a region file (about 350 KB) takes about 2 ms, and the decode 25 to 28 us a chunk once warm. On a cold process
the first build has one event-loop gap of about 40 ms, which is code warm-up and not a GC pause; after that the
longest gap is about 8 ms. The server's memory is about 1.1 MB for 27 coarse and 6 fine squares. On the Mac (the test
host, at nice 10) the same test built the trail's 27 coarse squares in 272 ms (28 us a chunk, longest slice 8.2 ms)
and the block's 4 in 121 ms (longest slice 4.5 ms); the sizes were the same to a few bytes.

On a flat test server (e2e `panel-overview`), a bot was teleported over a grid of 8 x 8 hops, 20 chunks apart: 23 936
chunks seen, in 36 squares.

- index 609 B, 3 ms;
- all 36 coarse squares in one answer: 212 805 B raw, 5 929 B gzip, 464 ms;
- the server's work: 414 ms, 17 us a chunk, longest slice 4.8 ms;
- the bot's `/healthz` meanwhile answered in at most 5 ms;
- 12 fine squares in 2 answers: 8 135 B gzip, the larger 4 109;
- asked again with their `ver`s: 36 of 36 `same`, 2 097 B.

A flat world compresses far better than real terrain, so the synthetic natural terrain above is the guide for sizes.
The budget `mapOverview` (256 000 gzip) is over the worst case.
