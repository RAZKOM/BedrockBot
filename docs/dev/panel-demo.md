# The try-it page: the panel playing a recorded session

`bot/src/health/panel/demo/`. A static copy of the real control panel ([../panel.md](../panel.md)) that anyone can open
in a browser: the map, Items with the storage search, Activity with the jobs and a question, Designs, Settings, Advanced
and the phone layout. No bot and no server are behind it. It plays a few minutes recorded from a live panel, on a loop,
and nothing typed on it reaches anything.

## Files

| File | What |
|---|---|
| `demo/record.ts` | the recorder: a live panel's stream and its API answers for a few minutes, scrubbed before anything is written ("Recording") |
| `demo/pack.ts` | the recording cut to one loop and made into the fixture ("The fixture") |
| `demo/fixture.json.gz` | the fixture the build uses (gzipped JSON, about 0.5 MB) |
| `demo/backend.ts` | the fake backend: the page's fetch and EventSource, answered from the fixture in the browser ("The backend") |
| `demo/build.ts` | the build: the page, the modules, the backend, the fixture and three.js into one folder ("The build") |
| `bot/test/unit/health/panel-demo.test.ts` | the guard tests ("Tests") |

## The build

```sh
pnpm demo:build                          # dist/panel-demo (dist/ is ignored by git)
pnpm demo:build --out <dir> --readme <url> --fixture <file.json.gz>
```

The output is plain files: `index.html`, `demo/fixture.js`, `ui/<hash>/...` (the browser modules as `.js`),
`vendor/three-<version>/` (three.js and its licence, for Designs) and `.nojekyll`. It works from any static file host
and from a sub-path (GitHub Pages under `/<repository>/`): every URL in it is relative. The browser modules need http;
a page opened as `file://` cannot load them.

What the build does on the way, beyond the panel's own page and modules:

- **The page** is `renderPanelPage` over the fixture's state with the role owner. It gains a banner (`Demo: a recorded
  session, nothing you do here reaches a bot` with a link to the repository's README, read from the `origin` remote or
  `--readme`), a Content-Security-Policy that allows scripts, styles, images and connections from its own origin only,
  an empty favicon (so the browser asks no `/favicon.ico` of the host's root), and two scripts before the panel's entry:
  `demo/fixture.js` (the fixture on `globalThis.__BB_DEMO__`) and the backend module.
- **The modules** are the ones `assets.ts` serves, type-stripped the same way, renamed `.js` (a file host serves `.ts`
  as video) with their imports to match. A few text changes keep the page in its own folder; each must match a set
  number of times or the build stops (`REWRITES`, `PAGE_LINKS`): the three.js import is made relative to the module, a
  reload goes to `./` and not the host's root, notifications are off, and the page's two links to the bot's own pages
  (the chest list's JSON, the debug map) lead nowhere.
- **No game art.** The fixture's state says the server has no icons (`icons: false`), so the page draws its own glyphs
  and asks for no item, block or face picture; the build holds no image file.

## The backend

`DemoBackend` answers every route the page calls, from the fixture, at the replay's time:

| Route | Answer |
|---|---|
| `GET /api/stream` | `hello`, a snapshot of each topic asked for, then the recorded deltas as their time comes; a heartbeat every 5 s |
| `/api/state`, `/api/jobs`, `/api/designs` | the topic's value now |
| `/api/timeline`, `/api/away`, `/api/help`, `/api/me`, `/api/chests`, `/api/marks`, `/api/devices`, `/api/discord/people`, `/api/storage` | the newest recorded answer at or before now |
| `/api/storage/search?q=` | the bot's own search, run by `pack.ts` for every item, its parts and the usual words; a query that only starts one takes the shortest that it starts |
| `/api/map/tiles`, `/api/map/overview` | the demo area's tiles and the overview's squares, windowed as the server does; tile changes on the `map` topic as recorded |
| `/api/map/slice`, `/api/face/...`, `/api/designs/atlas/...`, `/api/storage/container` | empty or 404, as a panel without them answers |
| `/api/designs/view`, `/api/designs/bill` | the designs and presets in the fixture; another 404 |
| `/api/events` | the session's events by id or time |
| `POST /api/cmd` | a canned reply: `demo: this would run !farm 16 on the bot; the page plays a recording, so nothing was sent` (`!pos` and `!status` answer from the recorded state) |
| `GET /api/preview`, `POST /api/devices/...` | a demo line |

Anything else is a 404 kept in `missed`; the tests check it stays empty.

**The loop.** The replay runs from the page's load and starts again at the loop's end: each open stream gets `hello` and
fresh snapshots, and the map a `reset`. **Times.** Every wall-clock time in an answer or a message (numbers in the
millisecond range of 2017 to 2039, ISO times at a string's start) is moved so the loop's start reads as the page's load:
`5 min ago` means five minutes of the replay.

## The fixture

`pack.ts --rec <dir> --from <s> --to <s> [--views <dir>]` cuts the recording to the loop `[from, to]` and writes
`fixture.json.gz`:

- each state topic (`state`, `jobs`, `map-live`, `positions`, `designs`) is rebuilt value by value from its snapshot and
  deltas, made demo-only and diffed again with the panel's own `client/delta.ts`: no icons; the logs, chat lines and
  notes of the recording alone (the staging before it is left out); the waypoints and the trail within 64 blocks of the
  demo area; the players renamed `Player 1`, ... and their faces left out; the designs named at record time;
- the storage is the bot's own index, summary, overview and search (`StorageLive`) over the demo area's containers as
  they were read at the loop's start, so the storage view is the demo base's and nothing else;
- the map is the window's tiles within a chunk of the demo area, the global palette and the `map` topic's messages;
- the devices and the Discord people are empty lists, and the Discord settings read `none`.

## Recording

1. **Stage the world** (the bot's own commands, as an owner):
   - the bot's home at the demo base (`!home set` there), the bot moved there by `/tp` with slow falling;
   - the chores that move items or fly paused for the recording (`autoUnload`, `autoMend`, `autoRepair`,
     `repairSpares`, `autoFly`, `fleeFly` off, a high `foodReserve`);
   - the day held (`doDaylightCycle` false, `/time set 1000`) and mob spawning off;
   - `!chests scan` at home and a fresh `!scan <r> <x> <z> fresh` of the area, so the storage and the map are current;
   - what the session shows made ready (a field of ripe crops, say).
2. **Record.** With the panel's token in `BEDROCKBOT_PANEL_TOKEN` (never on the command line) and the names to scrub
   in `DEMO_SCRUB` (`{"names":{"<gamertag>":"Bot","<owner>":"Owner","<server>":"Realm"}}`):

   ```sh
   node bot/src/health/panel/demo/record.ts --url http://127.0.0.1:<panel port> --out <dir> --seconds 360 \
     --centre <x>,<z> --area <x0>,<z0>,<x1>,<z1> --designs <name>,<name>
   ```

   Start the session's jobs while it runs (a `!farm`, then a few queue jobs, one of which fails and asks). The
   designs' 3D views and bills come from a second, short recording made with the bot idle (the same command with
   `--views --seconds 5`), given to `pack.ts --views <dir>`: the bot builds a big design's view or bill in one go,
   which held its process for 20 s on a Realm, long enough for the Realm to drop the connection mid-session. Every
   answer and message is scrubbed before it is written: the names given, the names the panel shows by itself (the
   server's name in quotes, the devices, the Discord people), IPv4 addresses, runs of 15 to 20 digits (xuids, Discord
   ids), home folders, tailnet names, e-mail addresses and the token.
3. **Pack, build and look:** `pack.ts`, then `pnpm demo:build`, then open the folder from a local static server under
   a sub-path and click through every screen and the phone layout.
4. **Grep the fixture** for the gamertags, the server's name, the addresses, the token, sign-in codes, home paths and
   device ids before committing it (`zcat fixture.json.gz | grep -i ...`); the test checks the scrubber would find
   nothing more.
5. **Put everything back:** home, the settings, the inventory, the game rules, and the bot idle at home.

## Publishing on GitHub Pages

The build is the site. Either:

- **a branch:** build, then put the folder's files (with `.nojekyll`) at the root of a branch such as `gh-pages` and
  pick that branch and `/ (root)` under Settings, Pages; or
- **an Actions workflow** that runs `pnpm install --frozen-lockfile && pnpm demo:build` and deploys `dist/panel-demo`
  with `actions/upload-pages-artifact` and `actions/deploy-pages` (Settings, Pages, Source: GitHub Actions).

The page then lives at `https://<user>.github.io/<repository>/`.

## Tests

`panel-demo.test.ts` builds the demo from the committed fixture into a temporary folder and checks:

- the build is whole (the page, the modules as `.js`, the backend, the fixture, three.js, `.nojekyll`) and holds no
  picture file;
- the page says it is a demo, carries the policy, loads the fixture and the backend before the panel's entry, and every
  `src` and `href` in it is relative, `data:` or the README link;
- every module imports only built files, and each rewrite took;
- the fixture holds nothing the recorder's scrubber would still take out, and says the server has no icons;
- every `/api/...` path the page's modules name is answered (a command with a demo reply), and the stream sends
  `hello`, snapshots, deltas and starts again at the loop's end;
- the real page on the fake DOM (`panel-dom.ts`) with the backend as its fetch and EventSource, on a desktop through the
  map and every dock tab with a storage search and a typed command, and on a phone through every tab, leaves nothing
  missed and makes every request through the backend.
