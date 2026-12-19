# LAN control panel (`bot/src/health/panel`)

Phase 7, wave 8 Track AE; the graphical inventory, the status blocks and the responsive layout are
wave 9 Track AP; the interaction (context menus, map actions, grouped settings, command palette) is
wave 10 Track AR; the real item icons are wave 11. Decision records: [decisions/0026-lan-control-panel.md](decisions/0026-lan-control-panel.md),
[decisions/0037-panel-inventory-and-statuses.md](decisions/0037-panel-inventory-and-statuses.md),
[decisions/0039-panel-interactions.md](decisions/0039-panel-interactions.md),
[decisions/0046-item-icons.md](decisions/0046-item-icons.md); the layout by the owner's questions (the Now strip, the
alert slot, the dock, the phone's tabs, one preview) is [decisions/0156-panel-by-the-owners-questions.md](decisions/0156-panel-by-the-owners-questions.md).
It extends the health endpoint ([runbook.md](runbook.md) "Operations") and embeds the debug map
([world-cache.md](world-cache.md)).

The panel makes the bot controllable from a phone or another machine on the owner's LAN without the
game open: one page at `/` on the health server, a push channel (or a JSON endpoint it polls), and one
command bar whose commands run through the same chat command handler as the game.

## Turning it on

Nothing changes until the health server runs: with `healthPort` (or `--health-port`) set, the panel
is at `http://127.0.0.1:<healthPort>/` on the bot's machine, next to `/healthz`, `/metrics` and `/map`
(which keep their paths and answers).

For the LAN, the config file's `panel` block (`pnpm config:init` writes it with a fresh token and
prints the token once):

```jsonc
"healthPort": 9465,
"panel": {
  "host": "0.0.0.0",            // default "127.0.0.1"; on any interface every device signs in ("Sign-in")
  "port": 9466,                 // default: healthPort (one server)
  "token": "q3Xk...24 chars"    // optional, the recovery path ("Sign-in"); A-Z a-z 0-9 . _ ~ -, 16..128 characters; env BEDROCKBOT_PANEL_TOKEN wins
}
```

| `panel.port` | What serves where |
|---|---|
| absent or = `healthPort` | one server on `panel.host:healthPort`: `/healthz`, `/metrics`, `/map`, the panel; every path except `/healthz` and the sign-in page's own needs a signed-in device |
| another port | the health server stays exactly as before (127.0.0.1, open); the panel gets its own server on `panel.host:panel.port` with `/healthz`, `/metrics`, `/map` and the panel, behind the sign-in |
| neither port | off; `!panel` says how to turn it on |

**Every browser signs in once** ("Sign-in"): from the game, by Discord, or from a device already signed in.
Until then the panel serves the sign-in page and nothing else, on the loopback as on any other interface, with or
without a token (decision 0155; before it, a LAN address needed the token and the loopback needed nothing). A port
that is taken exits 2 like the health endpoint.

On start the log names the URLs: `control panel: http://192.168.1.20:9466/ http://127.0.0.1:9466/
(sign-in required; 2 device(s) signed in, kept in .../panel-devices.json)`. In game, `!panel` replies with the
same list (the machine's LAN IPv4 addresses for `0.0.0.0`) and how to sign in, never the token.

**Keep it on the LAN.** The panel can make the bot walk, fight, drop its inventory and quit. Never
port-forward it on the router or expose it through a tunnel. A lost phone: `!panel revoke <name>` signs it out; if
the token leaks, change it in the config file and restart the bot, or turn `panelTokenLogin` off.

## Sign-in

Decision 0155 ([decisions/0155-roles-and-panel-sign-in.md](decisions/0155-roles-and-panel-sign-in.md)). A browser
that is not signed in gets the sign-in page at `/` (`panel/signin.html`, one small page that reads well on a phone)
and nothing else: no state, no map, no commands. The page asks for a six-digit code and shows it; one of three ways
lets it in:

| Way | What happens | The device's role |
|---|---|---|
| In the game | Whisper the code to the bot: `/tell <bot> !panel login 123456` (typed in the open chat it works too, but everyone reads the code). The bot whispers back what the code would sign in: `panel login: Chrome on Windows from 192.168.1.20, asked 40 s ago, would open the panel as an owner for 90 days. If that is your device: !panel login yes within 2 min. If not, do nothing.` Then `!panel login yes` (or `!panel login 123456 yes`) lets it in. | the player's: an owner or a member |
| Discord | "Send a code by Discord" on the page: the bot sends a new code by direct message to a user in `discordUsers`, named by their gamertag, their Discord name or the last 4 digits of their id (nothing to name when one user is listed); it is typed into the page. Your Discord account must be added first: the owner types `!discord add <you>`, or you link it yourself with `/link <gamertag>` in Discord ([discord.md](discord.md) "People", "Linking a gamertag"). The page shows this way only while the bot can send a code by Discord. | that user's (`discordUsers`) |
| Approval | On a device already signed in (Advanced, Access): Approve with the code shows what it would sign in (`Safari on iPhone from 192.168.1.37, asked 10 s ago, would open the panel as a member for 90 days. If that is the device you mean, approve the same code again within 2 min; if not, do nothing.`); Confirm (or the same code again) from the same device within 2 min lets it in (`POST /api/devices/approve {code}` twice, or once with `confirm: true`). | at most the approver's |

The page asks `/api/me` every 2 s and opens the panel once the device is in. A device stays signed in for 90 days
from its sign-in (use does not extend it). Its role is the lower of the role it was given and its owner's role now,
read on every request: a player taken off `members`, or a Discord user taken off `discordUsers`, takes their devices
with them.

The owner lists and signs out devices: `!panel devices`, `!panel revoke <name>` or `!panel revoke all` in the game
(the replies are whispered), or `GET /api/devices` and `POST /api/devices/revoke`; a member sees and signs out only
their own. A signed-out device's open stream ends at once; its next request gets the sign-in page. Advanced, Access
also lists the owner's Discord people (`GET /api/discord/people`, the owner's) with Remove, and Add with a role; both
go through the preview as `!discord remove <id>` and `!discord add <who> member|owner` (decision 0158).

**The bot never says a code.** Every reply about sign-in, approval or devices is whispered to the player who asked,
also with `replyTo chat`: none goes to the public chat, `/me`, the panel's chat list or Discord, and one for a
command from the console, the panel or Discord has no game copy. The events and the logs show `!panel login ******`.

**The token** (`panel.token`, `BEDROCKBOT_PANEL_TOKEN`) is also **the scripts' route**, and keeps working as before
while `panelTokenLogin` is on (the default): `Authorization: Bearer <token>` is an owner on every path, `POST /api/cmd`
included, so a script that sends `!test cmd /time query daytime` (or any owner's command) that way runs it as the
owner; the token in an API call's query (`/api/cmd?token=...`) is taken the same way. Neither makes a device. In a
browser the old `?token=` link makes the browser an owner's device (the token is never kept in a cookie; an old
`bbpanel` cookie becomes a device on the next page load and is cleared). It is the recovery path for a browser and is
not shown on the sign-in page. `!set panelTokenLogin off` ends it for scripts and links alike; devices stay in.

### Threat model

Who can reach the port: anyone on the bot's machine (the loopback); anyone on the LAN or the tailnet when
`panel.host` is not the loopback; anyone at all if the port is ever forwarded or tunnelled (never do that). The
sign-in assumes the worst of these: reaching the port gives the sign-in page and nothing else.

| Path | What it needs | What stops abuse |
|---|---|---|
| any panel path | a signed-in device's `bbdev` cookie (HttpOnly, SameSite=Strict, a random 256-bit id, never a role), checked on every request, the event stream included; or the token | without it: 401 and the sign-in page; on the loopback the `Host` header must name the loopback (DNS rebinding); a POST needs JSON and a same-origin `Origin` (another site's page) |
| `/api/login/start` | nothing: it is how a page asks | 10 a minute in all, at most 20 waiting; the code is bound to the `bbpend` cookie of the browser that asked: only that browser becomes the device, whoever types the code |
| `!panel login <code>` | an owner or a member in the game who types the code | the bot first whispers what the code would sign in (browser and system, address, how long ago) and waits for `yes`: someone who tricks the owner into typing their code ("type !panel login 4821") meets a second question the owner can leave unanswered; it works from the game chat or a whisper only, not from the console, the panel, Discord or the queue |
| a code by Discord | a user in `discordUsers` who reads their direct messages | one code per page while it lasts, at most 5 sent in 10 minutes in all; it works only on the page that asked |
| approval | a signed-in owner's or member's device | a preview before the confirmation; at most the approver's role |
| guessing a code | - | 6 digits, single use, 5 minutes; 5 wrong tries from one source (a player, a page, a device) lock that source for 5 minutes, 15 from everyone lock every code for 5 minutes: someone who can reach the port can hold sign-ins off for 5 minutes at a time, never get in |
| the token (the scripts' route) | `Authorization: Bearer`, the token in an API call's query, or the `?token=` link | an owner on every path; compared in constant time; whoever holds it has the owner's panel, so it stays in the config file (never in chat, a page or a cookie); `panelTokenLogin off` ends it |
| a command from a device | the device's role | the one check in the command dispatch ([commands.md](commands.md) "Who may do what"), the same for every door: `!run`, `!test`, settings, roles, the brake and `!quit` are the owner's |

The address shown is the connection's own (a reverse proxy in front shows its address, not the browser's); a
forwarded header is never read, since anyone could send one. The devices file (`panel-devices.json` beside
`settings.json`) holds each device's name, role, owner, how it signed in, browser label, address and times, and the
sha256 of its cookie's secret, never the secret; it is written readable by its owner only (mode 0600 on macOS and
Linux; on Windows the folder's permissions), as the token cache's folder is. Without a settings file the devices
live in memory until the bot stops. The sign-in page is answered with status 401: a browser shows it, a script sees
that it is not signed in.

Measured on bds-core (n = 6, `test/e2e/panel-signin.test.ts`, players connected to the server): the bot whispered
what the code would sign in 181 to 184 ms after the player's whisper, and the page was in 368 to 371 ms after it; the
same code typed again, by a player who is neither, or in the server console signed nothing in; no packet another
player got held the code; a member's `!set` and `!run` were refused in the game and from their own device, and their
`!say` was said in the chat. The scripts' route (n = 4): a Bearer `POST /api/cmd` of `!test cmd /time query daytime`
answered 200 and the bot said `run /time: ok (1): commands.time.query.daytime [1000]` 229 to 429 ms after the post;
`/api/state`, `/api/jobs`, `/api/devices`, `/api/me` and `/metrics` answered the Bearer; the token in the query of
`POST /api/cmd` answered 200 with no cookie; no device was made.

## The page (`GET /`)

The server renders the structure, the settings tables and the current state as JSON. Then the page's
browser modules (TypeScript under `health/panel/client/`, type-stripped at startup and served by the
bot; "Browser modules" below) fill every node from that JSON at once. After that the push channel
keeps them current: `GET /api/stream`, with `/api/state?lite=1` polling as the fallback ("Live
updates"; decision 0061).

There is no build step and nothing external:

- no CDN and no web fonts (the system font);
- no image files in the page: the item glyphs and the strip's and tab bar's icons are inline SVG,
  and the real item icons are requests to the panel itself ("Item icons" below).

The machine may be offline from the internet.

**Browsers.** A current Chrome, Edge, Firefox or Safari, on a desktop or a phone, over plain http on the LAN or a
tailnet (no feature the page needs asks for https; notifications do, docs/away.md). By the features the code uses, the
page needs iOS Safari 15.4 or later (`Array.prototype.at`, `100dvh`) and the Designs screen's 3D view 16.4 or later
(three.js 0.187 uses class static blocks); an older one says the view could not load and the rest works.

### Layout

Decision [0156](decisions/0156-panel-by-the-owners-questions.md). The page is laid out by the questions
the owner asks, in their order: is it all right, does it ask me something, why did it stop, what
happened. Each fact has one home.

| Place | What it holds | Shown |
|---|---|---|
| **Now strip** (`#now`) | the link dot and stale badge, where (dimension, day, clock, position), the job in plain words with its count, time left and a bar, why (its step, which queue job, who added it, its try), health, food, armour, free slots, Pause / Resume and Stop | always |
| **Alert slot** (`#alerts`) | the link state when the bot is not in the game ("When the bot is not connected"), then one alert at a time: the brake, a question, a stalled job, each with its own buttons | always, when there is something |
| **Map** (`#stage`) | the map screen ([map.md](map.md)) with its drawing tools | always on a desktop; the Map tab on a phone |
| **Command bar** (`#cmdbar`) | the last replies, six chips, one command box with suggestions | under the map on a desktop; the Command tab on a phone |
| **Activity** | now, the questions, the queue (next), the results (earlier) with filters, the notes, the bot chat, one detail level and one time window | a dock tab; the Now tab on a phone |
| **Items** | one search over carried and stored, then Carried (the inventory grid), Stored (containers, freshness, categories) or Changes | a dock tab; the Items tab on a phone |
| **Designs** | the saved designs and the presets, the one picked in 3D with its versions; for an owner: change it by words, make a version current, copy a preset, build it ("Designs") | a dock tab (widens the dock); the Designs tab on a phone |
| **Settings** | the mode, the 15 settings `!set` shows (`FIRST_SETTINGS`), the standing goals ("Keeps up by itself") | a dock tab; the More tab on a phone |
| **Advanced** | All settings (every other one, with search, groups and changed only), Log, Processes, Diagnostics (the bot's other numbers, the counters, the connection, notifications, Discord, the theme, the debug map), Access (who is signed in, the devices), Commands (the reference) | a dock tab; More, then Advanced on a phone |
| **Preview** (`#pv`) | every action before it is sent ("The preview") | opened by an action |

**Desktop** (from 800 px wide): the strip on top, the alert slot under it, the map on the left with
the command bar under it, and a dock on the right with five tabs: Activity, Items, Designs, Settings, Advanced.
The map never leaves the screen. Designs and Advanced widen the dock. The dock's tab is kept in this browser
(`localStorage` `bbpanel-view`, read and written in try/catch); a tiny script in `<head>` applies it
before the first paint.

![The desktop layout on a real world: the Now strip, the map over the bot's whole base, and Activity's results: the queued jobs done after a farm run, one failed with Retry, and the question it asked](media/panel-jobs.webp)

**Phone** (under 800 px, `PHONE_MAX_PX` 799): not the desktop squeezed. It opens on **Now**: the strip
grown into a card, the alert with full-width buttons, then Activity. A tab bar holds Now, Map,
Command, Items, Designs and More (Designs one tap from any tab: decision 0156's addendum). On the other tabs the strip
folds to one line with Stop. Command opens the command bar as a bottom sheet; the preview is a bottom sheet over any
tab. Buttons are at least 38 px high, rows wrap, and nothing is wider than the screen at 360 px (the fake-DOM tests check
the CSS). The page's own `<html data-tab>` (the tab that shows) is no tab button: a tap anywhere bubbles up to it and
switches nothing (Track PH1: before, it took the Command sheet down the moment it opened, in every real browser).
The Activity count (open questions plus notes since the last look) shows on the Activity tab and the
Now tab, and in the tab title: `(2) BedrockBot panel`. Screenshots: [Now](media/phone-away.webp),
[Now, the queue](media/phone-jobs.webp), [Map, a chest's actions](media/phone-map.webp), [Items](media/phone-cards.webp).

Dark by default; **theme** in Advanced, Diagnostics switches and remembers the choice in the browser
(`localStorage` `bbpanel-theme`). Without a stored choice the browser's `prefers-color-scheme: light`
gives the light theme. A tiny script in `<head>` sets the theme before the first paint (no dark flash
on a light phone).

A page that does not show the map (a phone on another tab) joins no map topic and runs no map timer.

### The Now strip

`client/shell.ts`. From the state and the `jobs` topic:

- **Where**: `overworld · day 12 · 14:05 · 120 64 -340` (the clock from the time of day, 06:00 at
  tick 0).
- **The job**: a pill (idle, working, paused, waiting, brake on), the job's own line, its count
  (`12/32`, `1 200 / 4 096` read from the line) with a bar, and `about 1 min 35 s left` from the ETA.
- **Why**: the job's step, then `queued job #4, added by <player>, try 2 of 3` (decision 0153) or
  `typed`, then `3 waiting`.
- **Vitals**: health, food, armour points and free slots, each a number with a thin bar. Health and food are
  rounded and turn red as `!health` words them: critical, hungry, starving (the state's `self.healthWord` and
  `self.foodWord`; [survival.md](survival.md) "Health and food in words").
- **Buttons**: Pause (`!pause`) or Resume (`!resume`), whichever applies, and Stop (`!stop`); they send
  at once.

### The alert slot

One alert at a time, the most urgent first. It carries its own buttons, so it is answered from any
tab.

| Alert | Text | Buttons |
|---|---|---|
| **Starving** or **Health low** (the state's `danger`: the bot starving with nothing to eat or at critical health for a minute, [survival.md](survival.md) "When the bot is in danger") | the line the bot said in the game, and since when | Send it home (the preview of `!home go`), See what happened |
| **Brake on** (decision 0152, the state's `brake`) | `The bot stopped working: 3 deaths in 12 min.` | See what happened (Activity), Release the brake (`!brake release`, owner only) |
| **A question** (the away block's first ask) | the question and its countdown | a button per choice (`!answer <id> <choice>`), the default marked |
| **Stalled** (a queue job the watchdog ended, or a note whose title ends in "stalled", newer than the last look) | `#7 !goto 1 2 3 made no progress, so the watchdog stopped it.` and why | Retry (the preview of `!queue retry <id>`), See what happened, Leave it (kept in `bbpanel-alert`) |
| **Job ended short** or **No progress** (the newest note of a long job that ended short, `job.long`, or of a job whose count of work stands still, `job.nowork`, newer than the last look and than the stalled one; none once a `job.working` note says it got on again; [processes.md](processes.md) "When a long job ends short", "Working without getting anywhere") | the note's title and the line the bot said | See what happened, Leave it |

**See what happened** goes to Activity's Earlier list, filtered to **Needs a look**, and scrolls to it (on a phone the
Now tab already shows Activity under the alert). The alert leaves out a note's last sentence that points to the panel's
Activity (it is for Discord and the game). On a phone the label sits above the text, the buttons under it.

While the brake is on, Run now is off in every preview; Add to queue still works, and the queue goes
on once the brake is released.

### Activity

`client/jobs.ts`, `client/away.ts`; the away guide is [away.md](away.md), the queue's [queue.md](queue.md).

- **The window**: since I last looked (the default), 1 h, 8 h, 24 h or 7 days, with the summary line
  `while away 3 h 12 min: 5 jobs done, 1 failed, 0 deaths, 1 reconnect`. "Last look" is a time kept in
  this browser (`bbpanel-seen`); **Mark seen** and leaving Activity set it.
- **Detail**: Quiet, Normal, Verbose or Debug (`bbpanel-level`, default Normal): how many lines a job
  shows, the same four levels as the bot's messages (decision 0151).
- **Now**: the running queue job with its age, its try and a Stop (the preview of `!queue remove
  <id>`), and the running group's lines.
- **Questions**: each open question with its choices and countdown.
- **Next**: the waiting jobs in order with up, down and remove (`!queue move <id> <pos>`, `!queue
  remove <id>`, at once), the queue's line (`paused (!goto was typed)`, the hold), what happens after a
  failed job (`!queue onfail next|stop`), Pause queue, Resume queue, and Clear (the preview of `!queue
  clear`).
- **Earlier**: newest first, filtered by All, Needs a look, Jobs or By itself. Each job carries its
  result (decision 0150): **done**, **partly done** (with a bar from `40 of 64`), **failed** (why),
  **cancelled**, or **stalled** (the watchdog ended it), and `(2 tries)` after a retry. Its lines, a line
  of facts (items gained and lost, fights, kills, damage, chores) and one fold (`7 more: 3 commands, 4
  item changes`) that fetches every line of the group (`GET /api/events`); a failed, stalled or partly
  done job offers Retry (the preview of `!queue retry <id>`). What happened between jobs is the "By
  itself" group. Without the timeline (an old bot) it shows the queue's ended jobs.
- **Notes**: the newest notes.
- **Bot chat and replies**: the newest 100 lines this device's person may read ("The bot chat" below), also
  replies that arrive later, such as `arrived at ...`; `(not sent to the game)` when the chat layer dropped one,
  docs/chat-style.md "The reply queue".

The timeline (`GET /api/timeline`) is fetched when Activity shows, when the window changes, and again
(at most every 3 s) when the state's `away.mark` moves. The queue arrives on the `jobs` topic, which the
page always joins (the strip and the preview read it); without a stream it polls `GET /api/jobs` every
3 s while Activity or Settings shows.

### The bot chat

A reply goes to whoever sent the command, never into a list other people read (decision 0155 "Addendum: whose
replies"). Who reads a line on the panel:

| The line | Shown on |
|---|---|
| said by no command (a chore, an alert, a death, a note) | every signed-in device |
| heard in the game's open chat (a reply to a command typed in the open chat, `!say`) | every signed-in device: everyone near the bot read it anyway |
| a reply to a command from the panel, the game (whispered) or Discord, said during the command or later (`arrived at`, the lists `!discord people` and `!discord setup` fetch) | the devices of the person who sent it, and every owner's |
| a reply to a command with no person (the scripts' token, the console, a job queued from Discord or the console) | every owner's device |
| a line for the asker alone that the panel never shows (a sign-in code) | no device |

A device's person is the player who signed it in, or the Discord person who did and the player linked to them; a
command carries its sender's person (`CommandScope.person`, a queued job its `by`). An owner reads every line, as an
owner reads the whole log. The other places that show a command's outcome follow the same rule: a queued job's end
line (Jobs, Activity's results, the notes) says `the answer went to Steve only` for such a reply, and the log keeps it
without its text (the Advanced log is a member's too; a whole Discord id there shows as its last 4 digits).

Where it travels: `/api/state` and the page's embedded state carry the newest 30 lines the viewer reads (the first
paint and the poll of a browser without a stream). The streams share one `state` topic, so it carries no chat; the
`chat` topic (an event topic) sends a stream that opens the newest 100 its device reads, `{"snap":[{"id":17,"ts":...,
"text":"...","sent":true}]}`, then each line `{id, ts, text, sent}` to that audience only. A resume replays the lines
it missed that its device reads. The page keeps the newest 100 and shows each id once. The server keeps 100 lines
everyone reads and 100 a person for the last 32 people who sent a command (`index.ts` `ChatTap`).

**Settings that name people.** `discordUsers`, `discordChannels`, `discordNotes` and `members` (Discord ids with their
gamertags, channel ids, the members' gamertags: `chat/roles.ts` `OWNER_SETTINGS`) are an owner's to read. A member's
device never gets them: not in `/api/state`, the page's rows, `/api/help`, the shared `state` topic or the replies to
`!set`; the rows are simply not there. Owners' streams get their values on the `owner` topic (an event topic: the rows
when a stream opens, again after each change), and the page's Settings fill them from it. Diagnostics' Discord lines
(`GET /api/away` `discord`, `discordBot`) are an owner's too. The events, the log and the queue show such a command as
`!set discordUsers ***` or `!discord add ***`.

Why 100: the state held 30, so a page that opened again (a reload, a phone back from sleep past the replay ring)
showed only the last 30, and a `!discord setup`, a `!build` materials list or a few chores in a row pushed the
answer a player had just asked for out of it. 100 lines of the longest text are about 53 KB once, when a stream
opens (the `chat` budget).

### Items

`client/inventory.ts`, `client/storage.ts`, `client/bring.ts`; the storage guide is
[storage.md](storage.md).

- **One search** over what the bot carries and what is stored (`GET /api/storage/search`): each result
  with its places, Bring... and Show on map.
- **Carried**: the inventory grid ("The inventory grid" below), the selected slot's details and the
  cell's menu.
- **Stored**: how fresh the containers are, **Read them now** (the preview of `!chests scan`), the
  ender vault's card once the bot's ender chest was read (each theme box against its kit, the bulk boxes, the Silk
  Touch pickaxe, `autoVault`; [home.md](home.md) "The ender vault"), the categories.
- **Changes**: the recent changes to the containers.

**Bring...** is one picker shared by Items and the map's chest sheet. It builds `!bring <item> <n>
[home]` and opens the preview.

### The inventory grid

The inventory looks like the game's: a 9 x 3 grid of the main inventory (slots 9..35) with the
hotbar (slots 0..8) as a separate bottom row, the selected hotbar slot outlined in the accent
colour, and the four armour slots (head, chest, legs, feet) plus the offhand **beside** it when the
tab is at least 430 px wide (a container query), or as a row above it on a phone. Cells scale with
the tab (about 30 px on a 360 px phone, 46 px at most).

Each cell shows the game's own icon when there is one ("Item icons" below) and otherwise is drawn: a
hand-drawn 16 x 16 glyph for the item's class (`sword`,
`pickaxe`, `axe`, `shovel`, `hoe`, `bow`, `shield`, `helmet`, `chestplate`, `leggings`, `boots`,
`food`, `block`, `ore`, `box`, `bucket`, `torch`, else a plain rounded `item` tile) in the item's
colour (the material's colour for iron / gold / diamond / netherite / wood / stone / leather / ... ,
else a colour from an FNV-1a hash of the name, so the same item has the same colour everywhere), a
2 to 3 letter abbreviation in the corner (`Co` cobblestone, `ISw` iron sword, `USB` undyed shulker
box), the count when above 1, and a **durability bar** (green above 50 %, yellow above 20 %, red
below) on tools, weapons and armour (NBT `Damage` against the durability tables of
`skills/survival/tools.ts`). Hovering shows the full name, count, durability and box contents (the details line adds
an item's anvil renewals left once it has been renewed: `, 1 anvil renewal left`);
**tapping a cell** shows them in the line under the grid and opens the cell's menu ("Inventory menu"
below; tap again to close). Empty armour slots show a diagonal stroke.

### Item icons

A cell asks `GET /icons/<name>.png` once per item name (`cobblestone`, `iron_sword`; Bedrock names,
lower case) and shows the picture over its glyph when it arrives; the count, the durability bar and
the tooltip are the same. The glyph and the letters stay when the answer is a 404 (an item with no
icon), when the request fails, or when the server says it has no pictures (`icons: false` in the
state: the package below is not installed; the panel logs `panel: item pictures off (the
minecraft-assets package is not installed: pnpm install); ...` once and asks for nothing). A name that answered 404 is remembered by the page, so it is not asked again.

Where the pictures come from: the `minecraft-assets` npm package (PrismarineJS, MIT; the art is
Mojang's), folder `26.1` of `node_modules`, installed by `pnpm install` like any dependency (the Mac
gets it through `pnpm deploy:server`). Nothing of it is in git. The server (`health/panel/icons/`) reads
the item and block models and textures on the first request and renders each icon on demand:

- **a flat item** (`iron_sword`, `bread`, `bucket`) is its texture, untouched (16 x 16; the first
  frame of an animated one), with the game's tints: leather armour brown, the potion's liquid, a
  lily pad, short grass, ferns and vines the grass green;
- **a block** (`cobblestone`, `oak_stairs`, `glass`, `oak_leaves`, `grass_block`) is its model as
  the inventory draws it: the game's `display.gui` view (rotation 30, 225, 0), top face lit 100 %,
  the left (east) face 80 % and the right (north) face 60 %, translucent faces over what is behind,
  32 x 32; grass, leaves and vines carry the plains tint;
- **no icon** (404): chests, shulker boxes, beds, banners, heads, the shield and the conduit are
  drawn by the client's entity renderer, not from a block model; also technical blocks and
  Bedrock-only content (cinnabar, sulfur, poplar, `element_N`). The cell keeps its glyph.

Bedrock names that differ from Java's are mapped (`names.ts` `ALIASES`: `wooden_door`, `reeds`,
`snow`, `stone_stairs`, `fireworks`, `brick_block`, ...). Over the creative catalogue and the block
palette (1772 identifiers) 604 are drawn as blocks, 596 as flat items, 572 have no icon.

The route (`routes.ts`) sits behind the same sign-in as everything else and takes `GET` / `HEAD`:
`200 image/png` (`cache-control: private, max-age=86400`), `404 {"error":"no icon for this item"}`
(`private, max-age=300`), `500` when the files cannot be read (not cached, tried again on the next
request). The name must match `[a-z0-9_]{1,64}`; the reader only opens paths named by the package's
own index files and refuses anything outside `^[a-z0-9_]+(/[a-z0-9_]+)*$`. Rendered icons are kept
in memory (4096 names at most). A new game version: change `ASSET_VERSION` (`icons/source.ts`) and
the package pin.

### Designs

Decision [0170](decisions/0170-designs-from-claude.md) and its addenda; `client/designs.ts`, `client/bom.ts`,
`client/viewer.ts`, `client/scene.ts`, `health/panel/designs.ts`. What `!design` made ([build.md](build.md) "Design") and the presets that
ship with the bot, and the one picked in 3D. Members may look; the actions are an owner's and are the chat commands.

- **The lists.** Saved designs, newest first (40 at most), each with its name and version, what it is, its size, its
  blocks and dug cells, its most-used items, what its versions cost and when it was made; then the presets with their
  size and items. Over them: this month's spend against `design.monthlyUsd`, the call in flight as a card (Track
  DG7: `Designing a new version of gothic castle`, the words asked, `Opus 5.5, round 1, 3 min; thinking (nothing comes
  until it writes)` or `writing: about 4 300 tokens so far`, the time counted every second, and an owner's **Cancel**,
  which sends `!design cancel`: what the call spent is still paid, and its end line says it) and how the last call
  ended. The `designs` topic keeps them current while the screen shows; without the stream, or while the stream has
  brought no list 5 s after the screen showed, the screen asks `GET /api/designs` every 5 s while it shows.
  A file in the designs folder that cannot be opened (not JSON, cut short, not a design, no design name) is listed
  after the designs by its name with `Cannot open:` and why (`the file is not JSON (cut short or damaged)`); it never
  hides the others, and a tap on it opens nothing (Track PH1).
- **The view.** A tap opens the design (its current version) or the preset in the 3D view: drag to turn, a wheel or a
  pinch to zoom, a right drag or two fingers to move. Under it: the layer slider (the layers from the bottom up to it:
  slide it down to see into a room under the ground), and switches for the site work (tinted amber, the cells it digs
  as light wire boxes), the ground (the site as it was read, dim and see-through; a design made before sites were
  kept has none) and the changes. A version made by a change shows what changed from the version before: added cells
  in green, changed in amber, removed in red, with the line `From v2: 45 blocks removed, 12 fewer cells dug`. Then what
  it is and what was asked, its size and counts, where it stands, its cost and age. A large design (decision 0170
  addendum 5: a castle or a town of a hundred thousand blocks) comes packed, a tenth of the bytes, and the view draws
  only the blocks that show: a block closed in on all six sides by full blocks is left out ([dev/design.md](dev/design.md)
  "The 3D view").
- **Materials** (Track DG6, decision 0170 addendum 4): the version's bill as a table, one row a kind: its picture and
  plain name, how many it needs, carries, has at home and misses, and how the bot gets the missing ones (`craft from
  372 cobbled deepslate, which I would mine (about 6 min)`, `I cannot get them by myself`); the kinds missing first
  (those it cannot get at the top), the total over it (`missing 2 kinds, about 15 min to get them`). The numbers are the
  builder's own (`!build materials design <name>` and `!design bill <name>` say the same); `GET /api/designs/bill`
  answers them, and the screen asks again when the `designs` topic's `stock` number changes (the bot's inventory or
  the home chests changed). A tap on a kind marks its cells in the view (outlined, the rest of the design faint); a
  second tap clears it. On a phone the carried column folds away and the how line goes under its row.
- **Swaps** (an owner's, on the current version): each missing kind has a choice of what to swap it for: the stored
  kinds of its shape first, closest first (`stone brick stairs: 140 stored`, `spruce stairs: 40 stored, 60 short`),
  then every kind of that shape; **Swap** sends `!design swap <name> <block> with <block>`. **Use stored kinds** (shown
  when a stored kind holds a missing one's count) sends `!design swap <name> stored`. A swap is a new version with no
  call and no cost; it opens like a change, and Make current on the old version goes back.
- **Versions.** Every version with what was asked for it, its blocks, cost and age: a tap shows it; **Make current**
  (an owner's) sends `!design use <name> v<n>`.
- **Change it** (an owner's): `change it: add a chimney, remove the porch` sends `!design change <name> <words>`. The
  call runs in the bot; the screen shows its progress and opens the new version with what changed marked when it
  ends. Track DG7: the box takes as many characters as the panel's command does (Track BD2: 1 000 characters of words: a
  `!design` line may be 1 160 characters, every other command 256);
  it sends once (the box and its button wait while it goes) and the line under it says how it went: `Sent: designing
  v2 of ... The card at the top follows it.`, the new version's line for a change done as a turn, or `Not done:` and
  why (too long, not an owner, the month's budget, no such design); the words stay until the bot took them, and while
  another design's view loads the box waits (`Wait: the design is still loading.`).
- **Turn it** (an owner's, Track DG7): 90° right, 180° and 90° left send `!design turn <name> <90|180|270>`: the next
  version turned about the middle of its footprint, with no call and no cost ([build.md](build.md) "Turning a design");
  the line under the change box says it, or why it was not turned. A preset has **Copy** instead: the words and an optional place (a waypoint or x y z) send `!design from <preset>
  [at <place>] [<words>]`.
- **Build...** (an owner's) opens the preview with what the build does, where and the bill; Run now or Add to queue
  sends `!build design <name>`, which builds the current version (a version that is not current says to make it
  current first).
- **Game textures** (decision 0061 addendum 2): a switch under the view, off by default and kept in this browser
  (`bbpanel-dgtex`); the view then draws each block with the game's own textures (a log's bark and rings, a furnace's
  front, the grass tinted) instead of one colour a kind. It is absent when the bot has no item icons (no
  `minecraft-assets` package). On, the view is asked with `tex=1` and its atlas, one small PNG built by the bot the
  first time and kept by the browser, is fetched; with the switch off neither is. An atlas that does not load in 8 s
  leaves the view in colour. A chest, water and the blocks the game draws another way stay in their colour.
- **Bridge** (an owner's, decision 0170 addendum 2): from, to (each `x y z`, a waypoint or `here`), an optional
  segment (opening a span preset fills it in) and optional words send `!design bridge <from> to <to> [using
  <segment>] [<words>]` ([build.md](build.md) "Bridges"). A plain bridge comes back at once and costs nothing; one
  with words shows its call like a change. The new bridge opens in the view.

three.js is loaded the first time Designs opens (a page that never opens it never fetches it, "Browser modules"); a
browser that cannot draw it says `The 3D view could not load here: reload the page, or open the panel in another
browser.` and the rest of the screen works.

### Settings

`client/settings.ts`. The Settings tab holds what the owner changes: the **mode** (`careful`,
`normal`, `bold` or `custom`, computed from the values like `!mode status`, with a button per mode that
opens the preview of `!mode <name>` listing what it would change: `fleeHealth: 8 -> 12`), the 15
settings `!set` shows (`FIRST_SETTINGS`), and **Keeps up by itself**: each standing goal with a switch
(`!set <setting> on|off`), what it keeps, its relation to the queue and its last run with its end line.
**All settings** goes to Advanced, where every other setting is, grouped like `!help settings`
(safety, walking, work, food, other), with a search over the name, the description and the group, and
**changed only**.

Each row: the name, where its value came from (default / file / startup / chat), the description; the
control (a **switch** for on / off, sent when flipped; a number box with the setting's min and max and
a **set** button or Enter; a **select** for word choices such as `guardWhileWalking` reach / near / all;
a text box with the allowed form, `x y z|none`, for the rest); the range, the default and **Reset**
(`!set <key> default`), shown only when the value differs (the row then has an accent bar). Settings
send at once: each is one `!set`, which the owner can set back.

### Advanced

- **All settings**: above.
- **Log**: the last 50 log lines (all loggers), with a level filter (all, info and up, warnings and
  errors, errors), a module filter (every `[module]` seen so far) and a text filter.
- **Processes**: the process stack as a numbered list (a state badge: active / idle / paused / held by
  `!pause`; the name; user or auto and the priority; the line and ETA), each user process with a Stop
  (the preview of `!stop`, which ends every user command), and the raw `!status` reply.
- **Diagnostics**: the bot's other numbers (saturation from the server's `update_attributes`, the time,
  the position, the dimension, the weather from the server's rain and thunder events, the flight, the
  deaths this run and the last death's cause; the **milk**, **rockets** and **elytra** rows only while
  there is something to say, the same rule as their `!status` parts); **Connection** (server, game
  version, state, uptime and session, reconnects, kicks, the last disconnect); **Fights** (fights,
  kills, retargets, flees, guard triggers, damage taken and in how many hits, the last hit);
  **World memory** (chests remembered, reachable or not, read; herds and animals; forests; ores seen
  within 64 blocks; the **chest list**, `GET /api/chests`); **Planner** (`plannerThreads`, plans,
  forwarding time, crashes and starts); **Notifications** (the bot's switch `!set notify on|off`, this
  device's switch `bbpanel-notify`, what this browser can do); **Discord** (the webhook's and the
  Discord bot's status lines, read from `GET /api/away` while Diagnostics shows, every 10 s, never
  streamed); **This page** (stream or polling, the theme, the debug map `/map`).
- **Access**: who is signed in (`GET /api/me`: the name, the role, the device and its days left), the
  signed-in devices (`GET /api/devices`: every device for an owner, a member's own) with Sign out (`POST
  /api/devices/revoke`; "Sign out here" on this browser's row goes to the sign-in page), and Approve for a
  code another device shows (`POST /api/devices/approve`, for an owner or a member). Approving is two steps,
  as in the game: Approve shows what the code would sign in (the browser, its address, when it asked, the
  role), and Confirm sends the same code again within 2 minutes; an owner picks the role it gets (an owner
  or a member). The section ends with what each role may do. The sign-in itself is in "Sign-in" above.
- **Commands**: the command registry, the modes and the settings (`GET /api/help`), fetched when
  opened.

### Roles

The server writes the device's role on the page's root (`<html data-role="member">`, decision 0155), so
nothing the role may not use shows even before `GET /api/me` answers `{role, name, device}`; the script in `<head>`
never sets a role over it (Track PH1: it set `owner`, so a member's page showed the owner's controls until
`/api/me` answered). A 401 from
`/api/me`, or from any other API call while the page is open (signed out, expired, its person's role gone),
sends the browser to `/`, the sign-in page (`client/main.ts` `signInOn401`). The page's CSS hides what the
role may not use (`data-need="member"` or `"owner"` on the control):

| Role | May |
|---|---|
| owner | everything: every command, the settings, the roles and the brake |
| member | every command except changing the settings (`!set <key> <value>`, `!mode <mode>`, the `!verbose` levels), the roles, the brake (`!brake release`), `!run`, `!test` and `!quit`; the settings read-only, without those that name people ("The bot chat") and without Diagnostics' Discord lines |
| anyone else | no panel: a device whose person is neither is signed out, so the sign-in page is all it gets; in the game the read-only commands (`!help`, `!status`, `!pos`, a bare `!queue` ...) |

The preview says the same as the command dispatch (`client/preview.ts` `allowed` mirrors `chat/roles.ts`
`COMMAND_ROLES`; a guard test runs every command of it for a member and a guest), and the server checks
again at `/api/cmd`. The chip next to the bot's name shows who and the role (`<player> · member`); a tap
opens Access.

### When the bot is not connected

The link block (`#panel-link`, at the top of the alert slot) shows whenever the bot is not in the game,
and goes away by itself on the first state after it spawned again; nothing to reload. It comes from
`state.link` (`panelLink` in `state.ts`, from `Connection.link`, the metrics' last disconnect and the
respawn controller) and the page's `linkView` (`menu.ts`, so the unit tests run the same code):

| Phase | Block | What still works |
|---|---|---|
| `connecting` (the first join, or before it) | **Connecting**, for how long, the last disconnect if any | `!status`, `!set`, `!mode`, `!help`, `!panel`, `!stop`, `!pause`, `!resume` |
| `reconnecting` (a session ended, the backoff runs) | **Disconnected: reconnecting** or **Kicked: reconnecting** (red), the last disconnect (kind, reason, how long ago), **next try in 12 s (attempt 3)** or **attempt 3 running**, since when | the same |
| `signin` (a Realm join waits for the Microsoft device code) | **Not signed in**, the code in large type, a link to the sign-in page, when the code expires | the same |
| `dead` (spawned, between the death and the respawn) | **Dead: respawning**, the cause, how long ago, **respawn in 2 s** (or: automatic respawn is off) | every command (they queue for after the respawn); no inventory or map actions |
| `offline` (closed for good: the bot is stopping) | **Offline**, since when, the last disconnect | the same as `connecting` |
| the panel does not answer (a poll failed: the bot process restarts or stopped) | **Panel not answering**, for how long; the red **stale** badge in the strip | nothing is sent; the page keeps polling every 2 s and comes back by itself |

While it shows, the inventory cells and the map are greyed (`body.is-offline`), a cell's menu lists no
command entries (only local ones such as a box's contents) and says why, and the preview of a command
that needs the game has Run now off (`The bot is not in the game: Run now is off until the bot is
back; Add to queue still works.`; `offlineOk` in `menu.ts` is the list of what still runs). The
same list holds for every channel: a command typed in the game, on the panel or on Discord while the bot is joining or
reconnecting is not run (it would answer from an empty inventory, `fly: no elytra, 0 rockets`) and says `!fly: not in
the game yet (joining the server): ask again once I have spawned` (chat.ts `notInGameText`); `!status`, `!set`,
`!help`, `!stop`, `!quit` and the rest of `offlineOk` still answer. The
inventory line says `(last known)`. The block is one column on a phone, and the spinner stops with
`prefers-reduced-motion`.

### Live updates

Decision 0061. Each new state, from the stream or a poll, renders into the nodes the server
rendered. A node is written only when what it shows changed:

- a text node when its text changed;
- a bar when its width changed;
- an inventory cell when its item, count, durability or contents changed (a signature per cell);
- the process list when the stack changed.

Nothing replaces the page's HTML. So there is no flicker, an open `<details>`, a half-typed command
or a setting being edited stays as it is, and the log keeps its scroll position.

**How the state arrives** (`client/transport.ts`):

| When | What the page does |
|---|---|
| visible tab, `EventSource` there | `GET /api/stream?topics=state,jobs` (plus `map`, `map-live` and `positions` while the map shows, `storage` while Items shows): a snapshot, then a delta about once a second while something changes, and 250 ms after each command; no polling |
| the stream refused (503: 8 streams open; 401), no state within 6 s (a proxy that buffers), or 3 drops in a row | polls `/api/state?lite=1` every 2 s; tries the stream again after 30 s, doubling per failure up to 8 min |
| no `EventSource` (an old browser) | polls every 2 s, as before |
| hidden tab (`document.hidden`) | closes the stream and polls every 10 s; visible again reopens the stream at once, resuming from the last id |

**Why a hidden tab polls instead of keeping the stream:** the server keeps no per-client throttle
state, a background tab does not hold one of the 8 stream slots, and phones suspend background tabs
anyway.

A dropped stream behaves like a failed poll: the **stale** badge and **Panel not answering** show
until the next state. `EventSource` reconnects by itself, with `Last-Event-ID`. A delta applies only
to a state from the same stream. A delta that does not apply, or comes before any snapshot, makes the
page reopen the stream without an id, which brings a fresh snapshot. A polled state also drops the
id.

**A topic joined later** (a screen that opens: Designs, Items, the map) reopens the stream resuming from the last id,
and names the topics the last stream did not carry in `new=`: the hub sends those as a fresh stream would (a state
topic's snapshot) and none of the ring's messages from before. Without it a resumed stream gets only what it missed,
and a page that opened Designs after another page had read the topic waited for ever on an empty list (Track PH1, the
owner's phone). The Designs screen also asks `GET /api/designs` when one poll interval passed with no list from the
stream.

**A page of another version** (left open across a restart with new code: a phone's tab kept for days, a tab restored
from the back-forward cache) reloads itself: each `hello` says the page version the bot serves now (`ui`, the browser
modules' hash) and the page carries its own on `<body data-ui>`; when they differ it goes to `/` at once, or, while a
command is typed or a preview is open, says `A new version of the panel is out: reload the page.` and reloads at the
next state after that. It reloads once per version (`localStorage` `bbpanel-reloaded`), never in a loop. The page
itself is `no-store` and its modules have the version in their URL, so the reload brings the new code.

Every 30th render logs its time in the browser's console, at level debug / verbose. Examples:
`panel: render 0.42 ms, state 9524 bytes`, and for a streamed state
`panel: render 0.10 ms, state 341 bytes (stream delta)`. Fallbacks log too:
`panel: stream off (refused); polling, next try in 30 s`.

## Interaction

**Everything is a chat command.** Every action, switch, Reset, Stop, Pause / Resume, mode, chip and
answer sends one `!command` to `POST /api/cmd`, exactly like a command typed in the game: the chat
handler parses it, checks the owner, logs `panel: !drop cobblestone 64 (as Steve)`, counts it and
replies. The panel has no other way to change anything, so what it can do is what the owner can type
in the game, and the log is the one audit trail. The reply pops up at the bottom of the screen for 5 s
and also shows over the command bar.

### The preview

`client/preview.ts`. One card serves every action: the command bar, a chip, the map's point and box
actions, an inventory cell, an Items row, Bring..., a Retry, a Stop of a queue job, Clear, Read them
now and a mode. It shows a plain title, the exact command and the checks, then **Run now**, **Add to
queue** or **Cancel**. Nothing is sent before a tap.

![The preview of a command typed in the bar while a typed farm job runs and three queue jobs wait](media/panel-preview.webp)

| Check | When | Effect |
|---|---|---|
| what the caller knows | a box's size, a limit, what a mode changes, how a plain sentence is planned | shown |
| the role | the signed-in role may not run it | Run now and Add to queue off |
| the link | the bot is not in the game and the command needs it | Run now off; Add to queue works |
| the brake | the brake is on | Run now off; Add to queue works |
| the running work | a queue job runs: `Run now goes first: #3 !mine 64 iron_ore waits and goes on after it. The queue waits while it runs and goes on by itself when it has ended. Add to queue puts it behind #5.` (the same command: `#3 ... ends (this one replaces it)`; a paused queue: `The queue stays paused.`); a typed job runs: `Run now replaces get (getting 32 oak_log).`; a bare `!stop`: `!stop ends #3 !mine 64 iron_ore and pauses the queue: !queue resume goes on.` | shown |
| the bot's own preview | an operator command ([operator.md](operator.md): `!fill`, `!empty`, `!clone`, `!undo`, a `!structure load`) | its lines from `GET /api/preview` (what the box holds and what it becomes, a `careful:` line as a warning, the parts); Run now off while the bot is asked and when it refuses; Run now and Add to queue send the command with `yes` |

**Run now** is red when the action destroys something (a drop, a dig, a quarry, a mode, Clear, a Stop),
which replaces the old two-tap arming. **Add to queue** sends `!queue add <command>`; it is hidden for
what the queue refuses (`NOT_QUEUED`, the same list as `QUEUE_REFUSE` in `tasks/queue.ts`: a guard test
keeps them equal). After a Run now the queue goes on by itself when the command has ended ([queue.md](queue.md)
"A command typed meanwhile"); only a bare `!stop` pauses it.
A waypoint's name is asked in the card. A command that only answers (`!status`, `!pos`, `!inv`, a bare
`!queue`, `!wp list` ...) runs at once without the card.

### The command bar

`client/commands.ts`. One box: type `goto farm`, `get 32 iron_ingot` or `!bring torch 16` (the `!` is
added). Suggestions as you type: the commands (`GET /api/help`, loaded on the first focus; name prefix
first, then the name or the help containing the text, at most 12), then after a space the waypoints
after `goto` and `fly`, and the items carried or stored after `get`, `bring`, `stock` and `craft`.
Enter opens the preview. Text that is no command goes to the planner as `!do <text>`: its plan comes
back as a reply, and `!yes` runs it. Six chips cover the common commands: Come to me (`!come`), Go home
(`!home go`), Unload (`!unload`), Eat (`!eat`), Guard on (`!guard on`), Status (`!status`); each opens the
preview (Status runs at once).

### Inventory menu

Tap (or right-click) a cell; the menu's title is the slot and the item with its durability or box
contents. What the menu model (`health/panel/menu.ts` `cellActions`) offers:

| Cell | Entries (command) |
|---|---|
| a hotbar slot that is not held, empty or not | **Select (hold slot n)** (`!select <0..8>`) |
| armour or an elytra in the inventory | **Wear this** (`!equip slot <n>`: exactly this piece, even when it is worse than the worn one; an elytra goes into the chest slot, **Wear this (chest slot)**; the piece it replaces goes into this cell's slot), **Wear the best armour** (`!equip`) |
| shield, totem of undying, arrows, fireworks, nautilus shell, maps | **To the offhand** (`!offhand <item>`) |
| food | **Eat (best food)** (`!eat`: the eater picks the food) |
| a shulker box | **Show contents** (local: the line under the grid) |
| any item | **Drop 1** (`!drop <item> 1`, stacks only), **Drop the stack (n)** / **Drop** (`!drop <item> <n>`, red), **Drop all n item** when more than this stack is carried (`!drop <item>`, red), **Unload now** (`!unload`) |
| the offhand | **Back into the inventory** (`!offhand clear`) |
| worn armour | nothing (no command takes one piece off; `!drop all` sheds everything) |

Each entry opens the preview; a red one has a red Run now. The menu closes on Escape or a tap
elsewhere.

A piece worn with **Wear this** stays on: the survival kit's automatic armour pass skips that armour
slot while the chosen item is still worn (`ArmourController` pins, `docs/survival.md` "Armour worn by
hand"). **Wear the best armour** (`!equip`) forgets the choices; the flight kit's own elytra swap
(before a takeoff, the chestplate after the landing) ends the pin on the chest slot.

`!drop <item> <n>` drops that many of the item, smallest stacks and the main inventory first (the
survival kit's rule), so "the stack" is the cell's count, not necessarily that cell.

### Map screen

Decision 0062. The map screen has its own guide, [map.md](map.md). It covers the views, gestures,
layers (surface, classes, Y-slice), the shared painting (`client/paint.ts`, also behind `/map`), the
wire (`/api/map/tiles`, the `map` and `map-live` topics, `/api/map/slice`, `/tex/`), the overlays,
and the point and box actions. Every action opens the preview with its exact `!command`.

Each box action carries its limits as data (`mapdefs.ts` `boxLimit`, docs/commands.md "Limits"), and an
action over one is off in the sheet with the reason and what to do:

- a quarry at most 512 across (`600 across: a quarry is at most 512. Split it in 2.`), and starting
  within 64 blocks of the bot (`93 blocks from the bot: a quarry starts within 64. Send it near first
  (Go here), then quarry.`);
- Clear and Fill at most 262 144 blocks, Floor its area, Wall its length times its height (`300 000
  blocks: a build is at most 262 144. Split it in 2.`).

A box is no longer held to 64 on a side: the bot's own limits decide.

### Where each feature went

Every feature of the five old views (map, cards, storage, jobs, away) and where it is now; the guard
test `panel-shell.test.ts` checks that each one's controls are in that place and that each place has a
way to it.

| Feature (before) | Now |
|---|---|
| map canvas, layers, Y-slice, overlays, overview, follow, zoom | Map (the stage) |
| the map's tap sheet and box sheet with their actions | Map; Send and Queue are the preview's Run now and Add to queue |
| the map HUD (health, food, the job, Stop) | the Now strip |
| the header (name, link dot, stale badge) | the Now strip |
| the header (connection, server, task, version), the light / dark button | Advanced, Diagnostics |
| the offline banner | the alert slot's link block |
| the away banner | the alert slot (brake, question, stalled) |
| the inventory card and its cell menu | Items, Carried |
| the Bot card: armour, free slots | the Now strip |
| the Bot card: saturation, clock, position, dimension, weather, flight, milk, rockets, elytra, deaths | Advanced, Diagnostics (the clock and position also in the strip) |
| the Status card: the job, its ETA, Pause / Resume | the Now strip |
| the Status card: the process stack with Stop, the raw `!status` | Advanced, Processes |
| the Commands card: command box, palette, replies | the command bar |
| the Commands card: quick buttons | six fixed chips; the editor is gone (the suggestions do the rest) |
| the Commands card: bot chat | Activity, Bot chat and replies |
| the Combat, Memory, Planner and Connection cards, the chest list | Advanced, Diagnostics |
| the Log card | Advanced, Log |
| the Settings card: the mode and the 15 of `!set` | Settings |
| the Settings card: every other setting, search, changed only | Advanced, All settings |
| the Help card | Advanced, Commands |
| the Storage view: search, results, Bring, Show on map | Items (one search over carried and stored) |
| the Storage view: containers, freshness, Read them now, categories, recent changes | Items, Stored and Changes |
| the Bring picker | Bring..., from Items or the map's chest; its command goes to the preview |
| the Jobs view: running, waiting with up / down / remove, pause, resume, clear, the failure rule | Activity, Now and Next |
| the Jobs view: ended jobs with Retry | Activity, Earlier (results) |
| the Jobs view: standing goals | Settings, Keeps up by itself |
| the Jobs view: the add box | Add to queue in the preview |
| the Away view: summary, window, mark seen, questions, notes, timeline | Activity |
| the Away view: the group by hour | gone: jobs are groups, and the time between them is "By itself" |
| the Away view: notification switches, Discord lines | Advanced, Diagnostics |
| the two-tap arming, the storage confirm, the map's Send / Queue | the preview |
| the clock dial | the time as text in the strip and in Diagnostics |
| (new) the detail level, the Earlier filters, results with a bar, the brake, the stalled alert | Activity, the alert slot |
| (new) who is signed in, the devices, Approve | Advanced, Access |

### The new commands

Two inventory actions had no command; they are ordinary owner commands (`chat/commands-panel.ts`,
`!help select`), usable in the game too:

| Command | What |
|---|---|
| `!hold <0..8 \| item>` (`!select` the same) | hold the item in that hotbar slot, or a carried item (a main-inventory one is moved into the hotbar first, `SurvivalKit.hotbarWhy`), through the PvE controller's `Hotbar` (`mob_equipment`); reply `holding iron_sword x1 (hotbar slot 2) until a job of mine picks another item` (the next job's tool choice takes the hand back) |
| `!offhand <item>` | move the first stack of that item (hotbar first) into the offhand: with the inventory screen open, `item_stack_request` `place` from `hotbar` / `inventory` slot n to `{ container_id: 'offhand' }` slot 1, the shield controller's verified request; an occupied offhand is emptied into a free slot first; reply `offhand: totem_of_undying` |
| `!offhand clear` | the offhand back into the first free slot (main inventory first): `place` from the offhand slot 1; reply `offhand: shield moved back into the inventory` |
| `!offhand` | what the offhand holds |

Both go through the survival kit's `StackRequests` (one inventory screen at a time with the kit's own
drops and armour moves; `busy` while the kit works). A shield moved out goes back by itself while the
bot is idle (the shield controller, [dev/pve.md](dev/pve.md) "Shield"); a totem stays.

### Not from the panel, and why

- **Crafting** ([crafting.md](crafting.md), decision 0045): `!craft <item> [n]` and `!compact [kind]`
  are typed in the command bar (the suggestions offer the items after `craft`); no inventory cell
  offers a `Craft...` entry yet.
- Taking off one worn armour piece, mining a clicked spot, build markers: no command does it.
- Moving stacks around (hotbar drag): no `!move` command; not needed for any action above.
- The long build texts of `GET /api/build` are not shown yet.

## Push channel (`GET /api/stream`)

Decision 0061; the hub is `health/panel/stream.ts` (`StreamHub`), one per panel. The channel is
Server-Sent Events behind the same sign-in as every route.

**What a client receives:**

- `retry: 2000`, then a `hello` event: `{"boot":"Xk3...","resumed":false,"topics":["state"],"hb":5000}`;
- then a message per topic, `event: <topic>`, `id: <boot>.<seq>`, `data: <JSON>`.

**Topic kinds:**

- **State topics** (`state`) send `{"snap": <value>}` on connect, then `{"d": [<ops>]}` deltas.
- **Event topics** pass each published value through as it is.

**The panel's own topics:**

| Topic | Kind | What |
|---|---|---|
| `state` | state | the lite state (what `/api/state?lite=1` answers) without the bot chat and the settings that name people |
| `owner` | event | an owner's settings that name people ("The bot chat"), on owners' streams alone: `{"snap":{"settings":[...]}}` when the stream opens, `{"settings":[...]}` after each change |
| `chat` | event | the bot chat its device reads ("The bot chat"): `{"snap":[...]}` when the stream opens, then each line; a line for one person reaches only that person's and the owners' streams, live and in a replay (`StreamHub` `audience`, `publishTo`) |
| `events` | event | every bot event as it is recorded (decision 0059, [events.md](events.md)): the stored record plus its display text, e.g. `{"id":412,"ts":1762300000000,"kind":"command.received","sev":"info","data":{"command":"set","text":"!set guardRadius 9","source":"panel","sender":"console"},"text":"!set guardRadius 9 from console (panel)"}`, 200 to 400 bytes |

Other modules add their own topics: `map`, `map-live` and `positions` ([map.md](map.md); `positions`, the bot, the
players and the mobs about 10 times a second, is decision 0161's), `storage` ([storage.md](storage.md)),
and `jobs` (decision 0115: `health/panel/jobs.ts` `JobsLive`, a state topic). `jobs` carries `{on, queue, goals}`: the
queue's view (paused and why, the failure policy, the running job, every waiting job, the last 10 ended, oldest
first so that a new end is an append op, the hold line) and the goals' rows. It is sampled every second and refreshed
150 ms after each queue change.

`index.ts` subscribes to the event bus while the panel serves (`events.subscribe`) and unsubscribes in
`stop()`. A page that connects late asks `GET /api/events` once for what it missed, then follows the
topic. Event ids increase across restarts, so a gap shows. Activity's timeline ("Activity" above)
reads the history through `GET /api/timeline` and `GET /api/events`, not through this topic.

**Resuming.** One sequence numbers every message of every topic. A client that reconnects with
`Last-Event-ID` (or `?last=<id>`) gets what it missed from the replay ring (512 messages, 1 MiB),
and `hello.resumed` is true. An id from another boot, or one older than the ring, gets fresh
snapshots instead. A topic registered with `replay: false` (`positions`: 10 messages a second would fill the ring in
under a minute) keeps its messages out of the ring; a resumed stream gets its snapshot instead.

**Query.** `?topics=state,events` limits the stream to those topics (400 when none is registered).
Without it the stream carries every topic but those registered with `named: true` (`positions`), which only a stream
naming them gets.

**Deltas** (`client/delta.ts`, the same code on both sides) are a list of ops on JSON paths:

| Op | Meaning | Example |
|---|---|---|
| `["s", path, value]` | set the key or array index at `path` (`[]`: the whole value) | `["s", ["inventory", "slots", 9, "count"], 63]` |
| `["d", path]` | delete the object key at `path` | `["d", ["self", "lastDeath"]]` |
| `["a", path, drop, tail]` | a ring that scrolled: drop `drop` items from the front, append `tail` | `["a", ["logs"], 1, ["... INFO  [move] arrived"]]` |

The diff writes each change in the shortest JSON form:

- one changed inventory cell is one `s` op;
- a scrolled log is one `a` op;
- anything else is replaced.

The hub computes each delta once per publish for every client. It sends a snapshot instead when the
delta would be longer.

**When the state is sent:**

- the state topic is sampled every second (`STATE_SAMPLE_MS`), only while a stream listens;
- a command from the panel pushes 250 ms after it runs;
- an unchanged state sends nothing.

**Limits:**

| What | Value | Beyond it |
|---|---|---|
| streams at once | 8 | 503 with `retry-after: 30` (the page polls instead) |
| socket buffer per client | 256 KiB unsent | the client is dropped (log line); it reconnects and resumes, and the others never wait for it |
| heartbeat | an `hb` event after 5 s of quiet | the page's watchdog: no state or heartbeat for 15 s and the page falls back to polling |

**Headers:** `cache-control: no-store, no-transform`, `x-accel-buffering: no` (so nginx does not
buffer the stream).

**Stopping.** `stop()` ends every stream, and a stopping hub answers 503.

`hub.stats()` gives these counters:

- clients, opened, refused, dropped, resumed and the sequence;
- per topic: published, snapshots, last and largest message and largest delta.

### Add a topic

Something new the page should hear about without polling (an event list, a job queue, map tiles,
notifications) is a topic. Nothing in the panel's files changes.

1. **Server.** In the module that owns the data, take `panel.hub` from `setupPanel`'s result, then
   register once and publish.
   - An event:
     ```ts
     const notes = panel.hub.topic('notes', { kind: 'event', budget: 2_000 });
     notes.publish({ ts: Date.now(), text: 'emptied the chest at 100 64 -50' });
     ```
   - A value the page mirrors:
     ```ts
     const jobs = panel.hub.topic('jobs', { kind: 'state', read: () => jobList(), sampleMs: 1000, budget: 8_000, deltaBudget: 1_000 });
     ```
     Then call `jobs.refresh()` after a change, or let `sampleMs` poll `read`. `jobs.publish(v)`
     also works. A topic sampled several times a second takes `replay: false` (out of the replay
     ring) and `named: true` (only for a stream that names it), as `positions` does.

   Topic names are `[a-z][a-z0-9-]*`. `hello`, `hb` and a name already registered throw.
2. **Fallback route.** If the data must also reach a page that cannot stream, add it with
   `panel.use((path, req, res) => ...)`. Routes added this way sit behind the panel's sign-in, are
   tried after the panel's own routes and before the modules, and work before or after `start()`.
   Only `state` has a built-in polling fallback.
3. **Page.** In the part's module (`client/<part>.ts`, set up from `main.ts`), call
   `page.listen('notes', (data, id) => ...)` inside the setup (the same for the panel's own
   `events` topic). The transport adds the topic to
   `?topics=` and reopens a running stream, resuming from the last id. A listener that throws is
   logged and the stream goes on. A listener is called only while the page streams: a polling page
   needs step 2.
4. **Tests.**
   - A unit test publishes through a real hub. `panel-stream.test.ts` and `panel-server.test.ts`
     ("... a module adds a topic and a route") show the pattern with `openSse` from
     `test/unit/health/panel-sse.ts`.
   - A page test uses `runPage(html, { stream: true })` and `FakeEventSource.emit` from
     `panel-dom.ts`.

**Reviewer checklist** for a new topic:

- [ ] The payload is JSON with no secrets: no token, no sign-in data, no file paths of the machine.
      Everything on a topic reaches every page.
- [ ] It has a `budget` (and a `deltaBudget` for state). The numbers are in this file's "Budgets"
      table, or the reason they are not.
- [ ] It is published from one owning module. Nothing publishes on a topic another module owns.
- [ ] State topics are idempotent snapshots. Event topics tolerate a replay after a resume: the page
      may see an event twice after a lost ring, so events carry an id or timestamp.
- [ ] Sampling (`sampleMs`) is only for values without a change signal. It runs only while a stream
      listens, but `read` must still be cheap (well under 1 ms).
- [ ] The page side has a fallback, or the card says it needs the stream.
- [ ] There is a test on a real hub, and on the page with the fake EventSource.

## Browser modules

Decision 0061; `health/panel/assets.ts`. The page's script is the TypeScript files under
`health/panel/client/` plus `health/panel/shared.ts`.

**Serving.** At startup the bot strips their types once with Node's `module.stripTypeScriptTypes`,
keeps the results in memory, and serves them as native ES modules:

- **URL:** `GET /ui/<hash>/client/main.ts`. `<hash>` is 12 characters over every module, so a bot
  started with other code serves new URLs.
- **Relative imports** (`./menu.ts`, `../shared.ts`) resolve under the same prefix, as in the
  source tree.
- **Answer:** `text/javascript; charset=utf-8`, `cache-control: private, max-age=31536000,
  immutable`, an ETag (304 on `If-None-Match`), `x-content-type-options: nosniff`, and gzip when
  the browser accepts it.
- **The page** carries one `<script type="module" src=".../client/boot.ts">` and a
  `<link rel="modulepreload">` per module, so the browser fetches them in parallel on the first
  visit and from its cache afterwards.
- **Other hashes:** a module of another hash (an old tab after a restart) answers 404
  `another version of the page: reload it`.

**Rules,** checked at load (on a problem the panel logs it and does not start) and by
`panel-modules.test.ts`:

- A client module imports only `./<module>.ts` and `../shared.ts`. There is no Node module, no
  server module, no package and no CDN.
- `shared.ts` holds constants and wire types. Its only imports are `export type ... from`, which
  stripping erases.
- A type-only import is written `import type { X }`, or mixed with a value
  (`import { a, type X }`). Never write `import { type X }` alone: it strips to `import {} from`,
  which the browser would fetch.
- No dynamic `import()`, but one: `boot.ts`'s `vendor` loader (decision 0061's addendum), which imports only a URL
  under `/vendor/` and reaches the modules through `Env.vendor`. It is how the Designs screen gets three.js, served by
  `vendor.ts` from the installed `three` package under `/vendor/three-<version>/` (its two module files, gzipped,
  immutable), never one of these modules and never from a CDN.
- Only `boot.ts` reads browser globals (`document`, `window`, `fetch`, `EventSource`,
  `localStorage`...). It builds an `Env` and calls `start(env)` in `main.ts`, and every other module
  gets what it needs through that. This is why the tests run the real modules on a fake DOM.
- The client type-checks without the DOM lib, through its own small interfaces (`client/dom.ts`).
- The server imports only the pure modules: `client/delta.ts` (the stream computes deltas) and
  `client/menu.ts` (re-exported by `health/panel/menu.ts` for the tests and the e2e).
- A file with only types (`client/page.ts`) is not served.
- Every module is reachable from `boot.ts`. Each module stays under its byte budget.

**Adding a part** is one module, `client/<part>.ts`, exporting `setup<Part>(page, views)` that returns a
render function, plus one line in `main.ts` to call it and its render. The markup stays in `page.ts`, in the place
of "Layout" that answers the question it serves; a new feature also gets a row in `panel-shell.test.ts`'s feature
list, which checks that it is reachable.

## Budgets

`health/panel/budgets.ts` (`PANEL_BUDGETS`) has one budget per piece instead of one cap on the whole
page, so a new card raises the piece it lives in. Raise a number only with the reason written in
"Measured" below.

| Piece | Budget | Worst case (unit fixture) | Live (bds-core e2e) | Enforced by |
|---|---|---|---|---|
| `html`: `GET /` (structure, CSS, glyphs, the embedded lite state) | 221 000 (Track ST1's `silkByTable` and `silkRollLevels` rows took it to 220 259; 219 500 after Track SM2's `smeltCookers` and `smelterKeep` rows and the longer `!smelt` help took it to 218 883; 218 000 after Track EV1's `autoVault`, `vaultKit` and `vaultMendingElytra` rows and the Storage view's vault card took it to 217 586; 215 500 after Track EC1's `stashEnder` and `netherEnderSpares` rows took it to 215 271; 214 000 after Track NP1's `obsidianFromLava` row took it to 213 754; 213 500 after Track FD2's `autoEggs` row took it to 213 113; 213 000 after Track FD1's `foodFish` row took it to 212 460; 212 000 after Track EL1's `repairSpares` row and the longer `autoRepair` description took it to 211 881; 211 500 after Track BW1's `mobBow` row took it to 211 085; 210 500 after Track NQ1's `mendNether` row took it to 210 402; 210 000 after Track DR1's `ironDoors` row took it to 209 728; 209 500 after Track CB1's `buildInstantInFlight` row took it to 209 049; 209 000 after Track PH1's Designs tab on the phone's tab bar, the page's version on the body and the role left to the server, with Track DG7's call card, Turn row and the change box's state line, 208 272 measured; DG7 alone 207 970, PH1 alone 207 312; 207 500 after decision 0171's `buildRise` row, Track B35, with Track DG6's materials table and Track B33's row, 206 995 measured; 206 500 after Track DG6's materials table on the Designs screen: its box, the "Use stored kinds" button, the table's and the swap's styles and the phone's folded columns, with Track B33's row, 206 319 measured; 205 500 after decision 0157 addendum's `buildInstantRate` row, Track B33, 205 170 measured; 205 000 after decision 0170 addendum 2's bridge form and decision 0061 addendum 2's textures switch on the Designs screen, 204 443 measured; 204 000 after decision 0170 addendum's Designs screen: its section, its dock button, its styles and the phone's one column for it, 203 449 measured; 200 000 after decision 0110's `mendTrips` row and the longer `autoMend` description, Track XP1, 199 161 measured; 199 000 after decision 0110's `fightOrbs` row, Track K12, 198 409 measured; 198 000 after decision 0070's `detourFallHp` row, 197 761 measured; 197 500 after decision 0169's `buildWalkways` row, 197 094 measured; 196 500 after decision 0165 addendum's `recover` and `recoverTeleport` rows, 195 756 measured, and the vitals' words `self.healthWord`, `self.foodWord` and the danger alert `danger` in the embedded state, 52 bytes more; 194 500 after decision 0158's `discordSync`, `discordOwnerRole`, `discordMemberRole` and `discordNicknames` rows and Access's Discord list with its Add, 193 517 measured; 191 000 after decision 0155's `members` and `panelTokenLogin` rows, the longer `discordUsers` description and Access's role choice and Confirm, 190 351 measured; 190 000 after decision 0156's layout: the Now strip, the alert slot, the preview card, the dock, the phone's tab bar and its icons, Access; the CSS 19 639 -> 23 006 bytes; 188 493 measured, 178 305 on its base; 179 000 after decision 0153's `retryMax` and `resumeTyped` rows, 178 124 measured; 177 500 after decision 0152's `stallMinutes` and `brake` rows, 176 853 measured; 176 000 after the message levels' `replyTo` and seven `verbose*` rows, 175 334 measured; 171 000 after Track E14's `farmRoute` row, 170 471 measured; 170 000 after Track K8's `foodStock` row, 169 768 measured; 169 000 after Track B3's `buildColumnMax`, `buildBurst` and `buildResume` rows, 168 395 measured; 167 000 after Track E13's `workArchers` row, 165 806 measured; 166 000 after Track D3's `discordText` row and the Away view's Discord section, 165 109 measured; 165 000 after Track E12's two setting rows, 164 302 measured on Track D3's base; 163 500 after Track D1's four Discord setting rows, 162 940 measured; 161 000 after Tracks E11 and N1's setting rows, 160 487 measured; 160 000 after Track P5's Away view, 159 144 measured; 154 000 after Track K6's two setting rows, 153 211 measured; 152 500 after Track P4, 149 000 before it, raised by the tracks after K3 with their setting rows; 120 000 before decision 0065) | 220 259 (2026-12-18, with Track ST1's two Silk Touch rows); 218 883 (2026-12-18, with Track SM2's two smelt rows); 217 586 (2026-12-18, with Track EV1's three vault rows and the vault card); 215 271 (2026-12-18, with Track EC1's `stashEnder` and `netherEnderSpares` rows); 213 754 (2026-12-18, with Track NP1's `obsidianFromLava` row); 213 113 (2026-12-17, with Track FD2's `autoEggs` row); 212 460 (2026-12-17, with Track FD1's `foodFish` row); 211 881 (2026-12-14, with Track EL1's `repairSpares` row); 210 402 (2026-12-13, with Track NQ1's `mendNether` row); 208 272 (2026-12-11, Track PH1 with Track DG7); 207 312 (2026-12-11, with Track PH1's Designs tab and the page's version); 206 995 (2026-12-10, with Track B35's `buildRise` row, Track B33's row and Track DG6's materials table); 206 319 (2026-12-10, with Track B33's row and Track DG6's materials table); 205 170 (2026-12-10, with Track B33's `buildInstantRate` row); 204 443 (2026-12-10, with decision 0170's addendum 2 and decision 0061's addendum 2); 203 449 (2026-12-10, with decision 0170's addendum); 199 161 (2026-12-09, with Track XP1's `mendTrips` row); 198 409 (2026-12-09, with Track K12's `fightOrbs` row); 197 094 (2026-12-04, with decision 0169); 195 756 (2026-12-01, with decision 0165's addendum); 193 578 (2026-11-30, with decisions 0157 and 0158: the `members` description names the world commands); 193 517 (2026-11-30, with decision 0158); 190 351 (2026-11-30, with decision 0155); 188 493 (2026-11-30, decision 0156: the worst-case fixture's CSS 23 010, embedded state 23 721, glyphs and icons 8 890, the 15 front setting rows 9 191, the other settings 89 881); 178 305 on its base; the older measures are in the decision records | 176 797 to 182 535 (bds-reg, 2026-11-30: panel-core fresh and with its loaded inventory) | `panel-budgets`, `panel-menu`, `panel-core`, `panel-actions`, `panel-stream`, `panel-map` |
| `module`: one browser module, raw | 20 000 | 18 867 (2026-11-30, `mapview.ts` with decision 0161; `away.ts` 16 256, `positions.ts` 16 229, `paint.ts` 15 605, `mapdefs.ts` 12 117, `storage.ts` 10 015, `shell.ts` 9 610) | the same | load at startup (refuses), `panel-budgets`, `panel-stream` |
| `modules`: all modules, raw | 363 000 (Track EV1's vault card, `renderVault` in `client/storage.ts`: 362 754 measured; 361 500 after Track MP2's spawners off by default, `storedSwitch` in `client/mapdefs.ts` and prefs version 3 in `client/mapview.ts`: 361 037 measured in 41 modules, 120 842 gzip; 361 000 after Track MP2: a jump breaks the map's trail and a herd's ring fades by its age in `client/overlays.ts`, the fade's hour of grace in `client/paint.ts`, `HERD_MAP_MS` in `shared.ts`: 360 713 measured in 41 modules, 120 710 gzip; 360 000 after Track SC1: the map's Scan this area box action and its limit in `client/mapdefs.ts`, `!scan` owner-only in `client/preview.ts`: 359 532 measured in 41 modules, 120 248 gzip; 359 500 after Track PH1: the phone's Designs tab, the `new=` topics, the reload of a page of another version, the list by GET while a stream brings none and the files that cannot be opened, with Track DG7's call card and the change box's sent state (`client/designrun.ts` 4 510, the Turn row, `page.run`): 359 011 measured in 41 modules, 120 094 gzip; DG7 alone 355 722, PH1 alone 352 822; 350 000 after decision 0170 addendum 5's packed views: `unpackView` and the six-sides test in `client/scene.ts` 12 611, the kinds' alphabet in `shared.ts` 12 766: 349 648 measured in 40 modules, 116 717 gzip; 346 000 after Track DG6's materials table: `client/bom.ts` 7 487, a module of its own with the rows, the marks and the swaps, its hooks in `client/designs.ts` 16 878, the mark in `client/scene.ts` 8 969 and `client/viewer.ts` 11 892, the bill types in `shared.ts` 12 354: 345 557 measured in 40 modules, 115 338 gzip; 337 500 after decision 0061 addendum 2's textures: the atlas load and the switch in `client/designs.ts` 16 081, the faces' UVs in `client/scene.ts` 8 658, the texture material in `client/viewer.ts` 11 826, with decision 0170 addendum 2's bridge form: 336 915 measured in 39 modules, 111 997 gzip; 330 500 after decision 0170 addendum's Designs screen: `client/designs.ts` 13 613, `client/scene.ts` 6 508, `client/viewer.ts` 9 967 and their hooks in `boot.ts`, `dom.ts`, `main.ts`, `preview.ts` and `shared.ts`, 329 904 measured in 39 modules, 109 972 gzip; three.js itself is the `three` row, never a module; 298 000 after who may ask for a design, decision 0170: the rule of `!design` and the member's line in `client/preview.ts`, 297 637 measured; 297 500 after the alert slot's long job that ended short and job that gets nowhere, `client/shell.ts` 12 370: 296 690 measured; 296 500 after the per-person bot chat and the owner's settings, decision 0155 "Addendum: whose replies", with the vitals' words and the danger alert in the Now strip: 295 714 measured; 295 000 after decision 0161: the live markers `client/positions.ts` 16 229, their wiring in `client/mapview.ts` 18 438 -> 18 867, leaving a topic and the frame clock in `transport.ts`, `main.ts`, `dom.ts`, `boot.ts`, `overlays.ts`, `shared.ts` 1 633 together, 293 122 measured in 36 modules, 97 799 gzip; 276 000 after decision 0157: the bot's own preview of an operator command before Run now, `client/preview.ts` 9 026 -> 10 490, 274 754 measured, 92 046 gzip; 274 000 after decision 0158: Access's Discord list with Remove and Add, `client/access.ts` 6 250 -> 8 801, 273 290 measured, 91 522 gzip; 272 000 after decision 0155: Access's two-step approve `client/access.ts` 6 250, the role rules and the running-work line `client/preview.ts` 8 973, who is signed in `client/shell.ts` 10 486, the sign-in on a 401 in `client/main.ts`; 270 000 after decision 0156: the strip and the alert slot `client/shell.ts` 9 610, the preview `client/preview.ts` 7 062, the devices `client/access.ts` 4 089, the notifications split out of `client/away.ts` into `client/notify.ts` 6 173, Activity's results; 240 000 before it, 120 000 before decision 0062, 170 000 before decision 0065, 200 000 before Track P5, 216 000 before Track D3, 218 500 before Track P6) | 362 754 (2026-12-18, with Track EV1's vault card); 361 037 (2026-12-15, 41 modules, 120 842 gzip, with Track MP2's spawners off); 360 713 (2026-12-15, 41 modules, 120 710 gzip, with Track MP2); 359 737 (2026-12-15, 41 modules, 120 301 gzip, with Track RF25's Scan fresh box action); 359 532 (2026-12-14, 41 modules, 120 248 gzip, with Track SC1); 359 011 (2026-12-11, 41 modules, 120 094 gzip, Track PH1 with Track DG7); 352 822 (2026-12-11, 40 modules, 117 805 gzip, with Track PH1); 349 648 (2026-12-10, 40 modules, 116 717 gzip, with decision 0170's addendum 5 on Track DG6's tree); 345 557 (2026-12-10, 40 modules, 115 338 gzip, with Track DG6 on Track B33's tree); 336 915 (2026-12-10, 39 modules, 111 997 gzip, with decision 0061's addendum 2); 329 904 (2026-12-10, 39 modules, 109 972 gzip, with decision 0170's addendum); 297 637 (2026-12-09, with decision 0170); 296 690 (2026-12-01, 36 modules, 98 878 gzip, with the job alerts); 293 122 (2026-11-30, 36 modules, 97 799 gzip, with decision 0161); 274 754 (2026-11-30, 35 modules, 92 046 gzip, with decisions 0157 and 0158); 273 290 (2026-11-30, with decision 0158); 270 542 (2026-11-30, 35 modules, 90 794 gzip, with decision 0155); 265 016 (2026-11-30, 35 modules, 89 011 gzip; 236 171 in 31 modules on its base); 236 169 (2026-11-27, 77 878 gzip, with Track P6's overview); 217 445 (2026-11-21, with Track D3's Discord lines); 214 277 (2026-11-20, with Track P5's Away view); 195 255 (2026-11-20, with Track P4's Jobs view); 184 231 (decision 0065) | the same | `panel-budgets`, `panel-stream` |
| `snapshot`: a state snapshot (= the lite poll) | 25 900 (Track ST1's `silkByTable` and `silkRollLevels` rows took the worst case to 25 705; 25 700 after Track SM2's `smeltCookers` and `smelterKeep` rows took it to 25 593; 25 500 after Track EV1's `autoVault`, `vaultKit` and `vaultMendingElytra` rows took the worst case to 25 484; 25 300 after Track EC1's `stashEnder` and `netherEnderSpares` rows took the worst case to 25 244; 25 200 after Track NP1's `obsidianFromLava` row took the worst case to 25 130; 25 100 after Track FD1's `foodFish` row took the worst case to 25 018; 25 000 after Track DR1's `ironDoors` row took the worst case to 24 807; 24 800 after Track CB1's `buildInstantInFlight` row took the worst case to 24 755; 24 700 after decision 0157 addendum's `buildInstantRate` row, Track B33, took the worst case to 24 642; 24 600 after decision 0110's `fightOrbs` row, Track K12, took the worst case to 24 531; 24 500 after decision 0169's `buildWalkways` row took it to 24 425; 24 400 after decision 0165 addendum's `recover` and `recoverTeleport` rows took it to 24 253, and the vitals' words and the danger alert add 52 bytes; 24 200 after decision 0158's four Discord role rows took it to 24 089; 24 000 before) | 25 705 (2026-12-18, with Track ST1's two Silk Touch rows); 25 593 (2026-12-18, with Track SM2's two smelt rows); 25 484 (2026-12-18, with Track EV1's three vault rows); 25 244 (2026-12-18, with Track EC1's `stashEnder` and `netherEnderSpares` rows); 25 130 (2026-12-18, with Track NP1's `obsidianFromLava` row); 25 018 (2026-12-17, with Track FD1's `foodFish` row); 24 693 (2026-12-10, with Track B35's `buildRise` row and Track DG6); 24 642 (2026-12-10, with Track B33's `buildInstantRate` row); 24 584 (2026-12-09, with Track XP1's `mendTrips` row); 24 531 (2026-12-09, with Track K12); 24 425 (2026-12-04, with decision 0169); 24 253 (2026-12-01, with decision 0165's addendum); 24 089 (2026-11-30, with decision 0158; 19 569 when last written here) | 7.6 to 12.5 KB | `panel-budgets`, `panel-stream`, a log warning once at run time |
| `delta`: one state delta on a busy second | 4 000 | 682 (14 ops) | 340 to 660 | `panel-budgets`, `panel-stream`, a log warning once at run time |
| `event`: one message on the `events` topic | 2 000 | - | 242 | `panel-stream`, a log warning once at run time |
| `chat`: the `chat` topic's snapshot (the newest 100 bot-chat lines a device reads) | 60 000 | 52 881 (100 lines of about 480 characters) | - | `panel-budgets`, a log warning once at run time |
| `mapMessage`: one `map` topic message (decision 0062; since Track RF25 the tiles over it go in the next seconds' messages, so it is a cap: [dev/map.md](dev/map.md) "Wire") | 96 000 | 75 259 (21 synthetic worst-case tiles); 87 737 the largest part of a whole radius 16 window changed at once (1000 synthetic tiles, 1 397 868 bytes, in 17 messages) | 1.0 KB (1 tile) to 39 KB (27 tiles); 359 700 on the Realm before Track RF25 (a zoom out over a scanned disc sent a fetched window again; the stream was dropped) | `panel-budgets`, `map-live`, `panel-map`, a log warning once |
| `mapLive`: a `map-live` snapshot | 24 000 | 13 894 | - | `panel-budgets`, `map-live`, a log warning once |
| `mapLiveDelta`: a `map-live` delta on a busy second | 4 000 | 1 276 | - | `panel-budgets`, a log warning once |
| `positions`: a `positions` snapshot (decision 0161) | 8 000 | 5 346 (the bot, 10 players with faces and 64 mobs, far from 0 0); 866 with no mob, 173 with 1 player | - | `panel-budgets`, `panel-positions`, a log warning once |
| `positionsDelta`: one `positions` delta | 6 000 | 3 135 (the bot, 10 players and 64 mobs all moving at once) | 75 to 76 on average over all messages (bds-core, the bot and 2 players, one walking) | `panel-budgets`, a log warning once |
| `positionsSecond`: the `positions` topic's bytes a second | 12 000 | 8 707 (the bot and 10 players walking and turning, 10 messages); 1 517 with 1 player; 31 357 with 64 mobs moving too (held to 10 deltas' budget, 60 000) | 703 to 711 (bds-core: 9.3 messages a second, 75 to 76 bytes each, the bot and 2 players, one walking) | `panel-budgets`, `panel-positions` e2e |
| `mapFetch`: `GET /api/map/tiles` r=8, gzipped | 120 000 | 38 904 (smooth overworld; random art 596 004, only printed) | r=4 9.6 to 23.8 KB | `panel-budgets`, `map-live` |
| `mapOverview`: one `GET /api/map/overview` answer, gzipped (Track P6, decision 0141) | 256 000 | 57 846 (a batch of 4 fine squares of synthetic natural terrain; coarse, 27 squares in one answer: 19 962; random-name worst case, 4 fine squares: 201 030) | flat test world: coarse 36 squares 5 929, fine 6 squares at most 4 655 | `map-overview`, `panel-overview` |
| `storage`: a `storage` topic snapshot (decision 0065) | 8 000 | 2 785 (512 containers: the summary is bounded) | 793 (bds-home, 2 chests) | `panel-storage`, `panel-storage` e2e, a log warning once |
| `storageDelta`: a `storage` delta after a deposit | 3 000 | 1 807 | 284 and 448 (a deposit) | `panel-storage`, a log warning once |
| `storageSearch`: one `GET /api/storage/search` answer | 32 000 | 23 103 (12 items, 8 places each, 512 containers) | 637 ("diamonds", 2 places) | `panel-storage`, `panel-storage` e2e |
| `storageFetch`: `GET /api/storage` | 160 000 | 120 457 (512 containers, every one by fullness) | 1 037 (2 chests) | `panel-storage` |
| `jobs`: a `jobs` topic snapshot (= `GET /api/jobs`; Track P4) | 24 000 | 20 216 (32 waiting jobs of 200 characters, a running one, 10 ended with 200-character end lines, every goal with a 200-character last line) | 2 436 (bds-core, 4 ended jobs, 8 goals) | `panel-jobs`, a log warning once |
| `jobsDelta`: a `jobs` delta when a job ends and the next starts | 2 000 | 480 and 458 (the worst case's two busiest changes) | - | `panel-jobs`, a log warning once |
| `away`: the `away` block's share of the lite state (ADR 0116) | 8 000 | 4 738 (4 open questions of 6 choices and 3 notes, every text at its limit) | 302 (bds-core: a note, no question) | `panel-away` |
| `timeline`: one `GET /api/timeline` answer (ADR 0116) | 160 000 | 149 313 (48 job groups, 10 head lines of 160 characters each, 160-character end lines, 300 characters of facts) | 1 879 (bds-core: 4 groups, 16 events) | `panel-away` |
| `designs`: a `designs` topic snapshot (= `GET /api/designs`; decision 0170 addendum) | 30 000 | 25 775 (40 designs with 40-character names, 160-character abouts and asks, the 8 presets, a 600-character last line) | 3 697 (a local panel: 4 designs, the 8 presets) | `panel-designs`, a log warning once |
| `designsDelta`: a `designs` delta | 8 000 | 5 920 (a design saved: every row under it moves one place); 284 for a call's second and round | - | `panel-designs`, a log warning once |
| `designView`: one `GET /api/designs/view` answer, gzipped (decision 0170 addendum) | 96 000 | 83 937 (ground all caves, cut at its 24 000-cell cap; 81 164 before Track DG6's materials table); 27 963 for the large house on a 48 x 48 slice of hills (8 664 ground cells; 25 628 before the table); decision 0170 addendum 5, packed: a castle of 94 951 blocks and 81 953 of site work on a 192 slice 43 398 (548 KB gzipped unpacked), the real calls' castle 83 across 23 557 and walled town 122 across 24 498 | 1 927 to 4 435 (a local panel: the large_house preset, the large house copied onto the recorded stone-house site, the underground house, the starter house's v3) | `panel-designs` |
| `designAtlas`: one design view's texture atlas (`GET /api/designs/atlas/<key>.png`, decision 0061 addendum 2), fetched only when the device's game textures switch is on | 40 000 | 7 285 for the large house (163 faces), 2 064 to 7 285 for the eight presets | 10 960 on the wire for the large house on a 48 x 48 slice of hills (its ground's faces too) | `panel-designtex` |
| `three`: three.js's two module files, gzipped (`/vendor/three-<version>/`, decision 0061 addendum) | 430 000 | 420 158 (0.187.0: `three.module.js` 129 714 + `three.core.js` 290 444), fetched once when Designs first opens, then cached | the same | `panel-designs` |

To print the worst case:
`PANEL_MEASURE=1 pnpm --filter bot exec vitest run --project unit test/unit/health/panel-budgets.test.ts`.

## API

| Request | Answer |
|---|---|
| `GET /api/state` | `PanelState` JSON (below) |
| `GET /api/state?lite=1` | the same without what does not change while the bot runs: `commands` and `quick` left out, `settings` rows only `key`, `value`, `source`; `"lite": true` (what the page polls when it does not stream; Track AP) |
| `GET /api/stream[?topics=state,events][&last=<id>][&new=<topics>]` | decision 0061: Server-Sent Events ("Push channel"): `hello` (with `ui`, the page version), then per topic a snapshot and deltas (state) or each message (events), ids `<boot>.<seq>`, resume with `Last-Event-ID` (the topics in `new=` start with a snapshot, none of the ring before; Track PH1); heartbeats `hb`; 400 no such topic, 503 at 8 streams (`retry-after: 30`) or stopping, 405 other methods |
| `GET /ui/<hash>/<path>.ts` | decision 0061: a browser module, type-stripped ("Browser modules"): `text/javascript`, immutable cache, ETag / 304, gzip; `HEAD` the same without the body; 404 another hash or no such module; 405 other methods |
| `GET /api/chests` | the remembered containers, nearest first: `[{"x":10,"y":-60,"z":4,"kind":"chest","label":"ores","stacks":12,"size":27,"top":[["coal",320],["iron_ore",40]],"unreachable":null,"readAt":1761753600000}]` (`[]` without a world cache; Track AP) |
| `GET /api/build` | Track B5 (decision [0130](decisions/0130-build-replies-that-fit.md)): the full texts of the builder's long replies (what `!build more` pages through), the newest first: `{"texts":[{"topic":"materials","title":"materials for file house at 100 -60 20","lines":["..."],"at":1763900000000}]}` (`{"texts":[]}` without a builder; at most 400 lines a text, one text a topic); no card shows them yet ([build.md](build.md) "Replies that fit the chat") |
| `GET /api/marks` | Track AR: what the panel's map draws beyond `/map.json`, within 256 blocks of the bot, nearest first, at most 200 each: `{"chests":[{"x":10,"y":-60,"z":4,"kind":"chest","label":"ores","unreachable":false}],"herds":[{"x":5.5,"y":-60,"z":5.5,"n":5,"kind":"cow","penned":true,"at":1765800000000}]}` (empty lists without a world cache; a wild herd not seen for 10 min is left out) |
| `GET /api/marks?cx&cz&r` | decision 0062: the same for a window (centre chunk, radius in chunks, at most 16), plus `blocks` from the cache's marks (`{"ore":[[x,y,z,"diamond_ore"]],"spawner":[...],"bed":[...],"station":[...],"farmland":[...],"forest":[[x,y,z,logs]]}`, nearest first, only the kinds present) and chest contents (`top`, `stacks`, `size`, `readAt`); [dev/map.md](dev/map.md) "Wire" |
| `GET /api/map/tiles?cid&cx&cz&r&pal[&since&win][&live=1]` | decision 0062: the compact tiles of a window (r up to 16), the palette entries from index `pal`, the window registered for the `map` topic; `live=1` adds the overlays ([dev/map.md](dev/map.md) "Wire") |
| `GET /api/jobs` | decision 0115: the `jobs` topic's value (`JobsSummary`: `on`, `queue` with the running, waiting and last 10 ended jobs, `goals`, `me`: the owner the panel runs as); `on: false`, `queue: null` on a task without walking; 405 other methods |
| `GET /api/preview?cmd=<command>` | decision 0157: an owner's only (403 otherwise): the bot's preview of an operator command, `{ok, lines}`, the same lines the chat shows plus what is saved first and how many parts; `ok` false when it is refused (the refusal is the line). Nothing is sent and nothing waits for a `yes` |
| `GET /api/timeline?since=<ms>\|hours=<h>&group=job\|hour&tz=<min>` | ADR 0116: the away timeline of a window (`since` wall-clock ms, clamped to the last 31 days; else `hours`, default 8, at most 744): `{since, to, group, total, truncated, counts, line, groups: [{key, kind, title, from, to, state, end, head, moreHead, folded, ids, facts}], olderGroups}`, newest group first, at most 48; `tz` = the page's minutes east of UTC (an hour group starts at the page's whole hour); 400 on a bad parameter; 405 other methods ([away.md](away.md) "The timeline") |
| `GET /api/away` | ADR 0116: the state's `away` block with every kept note (20) and the rate limiter's counters (`offered`, `sent`, `folded`, `waiting`) |
| `GET /sw.js` | ADR 0116: the service worker a secure page registers to show a notification on a phone (two listeners: claim, and a tap focuses or opens the panel); plain `text/javascript` |
| `GET /api/storage`, `/api/storage/search?q=`, `/api/storage/container?x&y&z&dim` | decision 0065: the storage index (the summary with every category and container; a ranked search with every place and its last changes; one container as remembered); the `storage` topic pushes the summary; [dev/storage.md](dev/storage.md) "Wire" |
| `GET /api/designs` | decision 0170 addendum: the `designs` topic's value (`DesignsSummary`: the saved designs newest first with their current version, ask, size and cost, the presets, the month's spend and budget, the call running now and the last call's line); `HEAD` the same; 405 other methods |
| `GET /api/designs/view?name=<design>[&rev=<n>]`, `?preset=<preset>` | decision 0170 addendum: one version of a design (the current one without `rev`) or a preset as the 3D view draws it (`DesignView`: its blocks with their kinds' colours and shapes, the site work, the dug cells left as air, the kept site's ground, what changed from the version it came from, its versions with what each asked), gzipped when the browser takes it; 400 without a name or preset or with a `rev` that is not a whole number, 404 no such design, version or preset |
| `GET /api/designs/view?...&tex=1` | decision 0061 addendum 2: the same view with `tex` (the atlas's URL, its columns and rows, and per kind its six faces, `tile * 36 + right * 6 + down`, east west up down south north; a kind with no model box has none and stays in its colour); without the `minecraft-assets` package the plain view |
| `GET /api/designs/atlas/<key>.png` | decision 0061 addendum 2: a view's texture atlas (`image/png`, `cache-control: private, max-age=31536000, immutable`: its key is a hash of its tiles), built from the installed package on the view's request and kept; 404 a key it does not hold (or no package), 405 other methods |
| `GET /vendor/three-<version>/three.module.js`, `three.core.js` | decision 0061 addendum: three.js from the installed `three` package, loaded once by the Designs screen (`text/javascript`, gzipped when the browser takes it, immutable cache, ETag / 304); 404 another file or version, 503 when the package cannot be read, 405 other methods |
| `GET /api/map/slice?y&cx&cz&r&pal` | decision 0062: the Y-slice: the cache class of every cell at y and the block names of loaded columns (r up to 8); 400 without a numeric y |
| `GET /api/face/<id>` | decision 0161: a player's face, 8 x 8 `image/png` cut from their skin (`id` the `positions` topic's: `bot` or a runtime id), `cache-control: private, max-age=86400` (the page adds the face's version as `?v=`); 403 below a member; 404 `{"error":"no face for this player"}` (no classic skin, or not seen); `HEAD` the same without the body; 405 other methods ([dev/map.md](dev/map.md) "Faces") |
| `GET /tex/<block>.png` | decision 0062: the block's 16 x 16 top face from the installed game's art (the same allowlist and cache as `/icons/`), or 404 and the map keeps the colour |
| `GET /icons/<name>.png` | the item's icon (`image/png`, 16 x 16 or 32 x 32), or 404 `{"error":"no icon for this item"}`; `HEAD` the same without the body; 405 other methods ("Item icons") |
| `POST /api/cmd` `{"text":"!wp set base"}` | 200 `{"command":"!wp set base","ok":true,"replies":["waypoint base set to 10 -60 20"]}` (a command the device's role does not reach: its refusal as the reply; a command with no reply during the call: its first answer, waited for up to 3 s; `!run` and `!test cmd`: their result, waited for up to 70 s, only that command's lines); 409 `ok:false` + `error` when there is no owner to run as; 400 bad body; 401 not signed in; 413 body over 4 KiB; 429 over 5 commands per second; 405 other methods |
| `GET /api/me` | decision 0155 ("Sign-in"): `{"role":"owner","name":"Steve","device":{...}}` for a signed-in device (`device` null for the token); else 401 `{"error","pending","discord"}`: `pending` is this browser's code while it waits (`{"code","expiresAt","sent"}`, `sent` once a Discord code went out), `discord` whether a code can go by Discord; the first answer after someone let the page in sets the device cookie |
| `POST /api/login/start` `{}` | 200 `{"code":"123456","expiresAt":...,"discord":false}` and the `bbpend` cookie (a page that asks again replaces its own code); 429 over 10 a minute or 20 waiting |
| `POST /api/login/discord` `{"user":"1234"}` | a code by Discord for this page to the user named (the last 4 digits of the id, the whole id, or the gamertag `discordUsers` gives them; nothing with one user listed): 200 `{"sent":true}`; 400 no sign-in waiting; 404 no such user, or not an owner or a member; 429 one was sent for this page, or 5 in 10 minutes; 503 the Discord bot is off |
| `POST /api/login/finish` `{"code":"123456"}` | the Discord code typed into the page that asked: 200 as `/api/me`, with the device cookie; 401 wrong, late or locked |
| `GET /api/devices` | `{"devices":[{"id","name","label","player","role","by","address","createdAt","expiresAt","lastSeen","current"}]}` (`id` and `name` are the same word; `player` whose it is: the player, `Discord ...1234` or `the config token`): every device for an owner, a member's own; never a secret or a hash |
| `POST /api/devices/approve` `{"code":"123456"[,"role":"member"][,"confirm":true]}` | the first time: 200 `{"confirmed":false,"device","role","text","message"}` (what it would sign in, never the code); the same code again from the same device within 2 min, or `confirm: true`: the page is let in with the role asked for, at most the approver's, 200 `{"confirmed":true,"message"}`; 400 a wrong code (counted as a try); 401 not signed in |
| `POST /api/devices/revoke` `{"id":"chrome-windows"}` or `{"name":...}` | signs it out (`all`: every one, an owner only); 200 `{"revoked":[...]}`; 403 a member naming another's device; 404 no such device |
| `GET /api/events`, `/api/events/summary`, `/api/events/kinds` | decision 0059: the bot's event history (filters, the 8-hour summary, the registry); mounted from `bot/src/events/routes.ts`, documented in [dev/events.md](dev/events.md) "Query API" |
| `GET /healthz`, `/metrics`, `/map`, `/map.json` | as before (runbook "Operations") |

`PanelState` (`v` 1; `bot/src/health/panel/state.ts`):

```jsonc
{
  "v": 1, "ts": 1761753600000,
  "bot": { "name": "AfkBot", "server": "127.0.0.1:19180 (raknet)", "task": "afk", "state": "spawned", "healthy": true, "gameVersion": "1.26.60" },
  "status": ["status: up 2m, session 2m, ..., task afk, behaviour idle, ...", "processes: idle"],
  "stack": [{ "name": "goto", "kind": "user", "priority": 40, "state": "active", "line": "walking to 18311 -60 17027", "etaS": null }],
  "paused": false,                      // Track AR: !pause holds the commands; null without the process manager
  "self": { "health": 20, "food": 20, "pos": { "x": 0.5, "y": -60, "z": 0.5 }, "dimension": "overworld", "timeOfDay": 6000, "phase": "day",
            "saturation": 5, "weather": "clear", "day": 12, "deaths": 1,
            "lastDeath": { "cause": "death.attack.mob", "ts": "2026-10-29T18:00:00.000Z", "messages": ["%entity.zombie.name"] } },
  "inventory": { ... },                 // below
  "icons": true,                        // wave 11: the server can answer /icons/<name>.png (false: the package is missing)
  "job": { "name": "get", "state": "active", "line": "getting 32 oak_log: 12/32", "etaS": 95 },
  "combat": { "fights": 14, "kills": 12, "retargets": 3, "flees": 1, "guardTriggers": 9, "hits": 21, "damageTaken": 37.5, "lastHit": { "damage": 3, "agoS": 42 } },
  "memory": { "chests": { "known": 9, "reachable": 8, "unreachable": 1, "read": 7 }, "herds": 4, "animals": 23, "forests": 6,
              "ores": 11, "oreKinds": { "iron_ore": 6, "coal_ore": 4, "diamond_ore": 1 }, "radius": 64, "ms": 0.55 },
  "planner": { "threads": 1, "running": true, "plans": 120, "interims": 14, "results": 118, "failed": 2, "forwardMs": 230.4, "maxForwardMs": 3.21, "starts": 1, "crashes": 0 },
  "conn": { "server": "127.0.0.1:19180 (raknet)", "version": "1.26.60", "state": "spawned", "uptimeS": 7380, "sessionS": 7300, "reconnects": 1, "disconnects": 1, "kicks": 0,
            "lastDisconnect": "2026-10-29T16:00:00.000Z closed: server restart" },
  "settings": [{ "key": "guardRadius", "kind": "number", "value": "16", "default": "16", "min": 2, "max": 64, "unit": "blocks", "source": "default", "description": "..." }],
  "logs": ["2026-10-29T18:52:53.123Z INFO  [health] panel: !wp set panel (as console, the token, an owner)", "..."],
  "chat": [{ "ts": 1761753600000, "text": "waypoint panel set to 18304 -60 17024", "sent": true }],
  "commands": ["status", "pos", "quit", "help", "..."],
  "link": { "phase": "reconnecting", "state": "connecting", "since": 1761753597000, "retryAt": 1761753612000, "attempt": 3,
            "lastDisconnect": { "ts": "2026-10-29T16:00:00.000Z", "kind": "kick", "reason": "kicked_for_idle" },
            "signIn": null, "death": null },   // "When the bot is not connected"; phase "online" = no banner
  "brake": { "trigger": "deaths", "why": "3 deaths in 12 min", "since": 1761753600000 },   // decision 0152, the alert slot; null while it is off
  "away": { "notify": true, "mark": 4120,      // ADR 0116: away mode (null without it); mark = the newest notable/alert, queue or ask event id
            "notes": [{ "id": 3, "ts": 1761753600000, "kind": "life.died", "event": 4118, "title": "the bot died", "body": "died (zombie) at ... It respawns by itself; ...", "n": 1, "ask": null }],
            "asks": [{ "id": 2, "key": "queue-fail", "text": "job #4 !craft diamond_sword failed (...): retry it, go on with the next, or pause the queue?",
                       "choices": [{ "id": "retry", "label": "retry it (next in line)", "n": 1, "yes": true, "no": false }, "..."],
                       "default": "next", "askedAt": 1761753600000, "until": 1761753720000 }] },
  "quick": ["!come", "!home go", "!unload", "!eat", "!guard on", "!status"]   // the command bar's six chips (decision 0156)
}
```

A source that throws gives its fallback (`null`, `[]`, `"unknown"`) instead of a 500. The Track AP
fields are additive (`v` stays 1); each is `null` when its source is missing or throws: `inventory`
without the world model (a task without walking), `combat` without the PvE controller, `memory`
without a world cache, `planner` without the navigator; `saturation`, `weather` until the server sent
them. `job` is the active user process, else the first user process (held or paused), else `null`.
`memory` is counted at most every 15 s (`MEMORY_TTL_MS`; it reads cached chunk summaries), so it can
be that old; `ms` is what the last count took.

`inventory` (`bot/src/health/panel/inventory.ts`):

```jsonc
{
  "slots": [                       // 36: 0..8 the hotbar, 9..35 the main inventory; null = empty
    { "name": "iron_sword", "count": 1, "icon": "sword", "colour": "#c9ccd1", "abbr": "ISw",
      "dur": { "left": 125, "max": 250, "pct": 50 } },               // tools, weapons, armour only
    { "name": "cobblestone", "count": 64, "icon": "block", "colour": "#8d8f93", "abbr": "Co" },
    { "name": "undyed_shulker_box", "count": 1, "icon": "box", "colour": "#...", "abbr": "USB",
      "box": { "known": true, "stacks": 3, "items": [["cobblestone", 128], ["iron_ingot", 10]], "more": 0 } },
    null, "..."
  ],
  "armour": [ { "name": "iron_helmet", ... }, null, null, null ],   // head, chest, legs, feet (window 120)
  "offhand": { "name": "shield", ... },                             // window 119 slot 0, or null
  "selected": 2,                   // the selected hotbar slot
  "armourPoints": 15,              // of 20, from the worn pieces
  "free": 14                       // empty slots of the 36
}
```

`icon` is one of the glyph classes above; `colour` is `#rrggbb`; `abbr` 1 to 3 letters. A shulker
box's `items` are its contents from the raw wire item's NBT `Items`, by kind, biggest first, at most
8 kinds (`more` counts the rest); `known: false` when the bot moved the box itself since the server
last sent the slot (the raw item is gone until the server sends it again).

## Commands from the panel

`POST /api/cmd` builds a chat line and hands it to `Chat.handle`: the same parsing, role check, logging
(`!wp from Steve`), command events and metrics (`chat.run`) as a command typed in the game. It runs **as the
device's player** when a player signed the device in (so `!come` without a name targets them), else **as the first
owner**: the first name in `owners`, else the first `xuid:` owner, else the server console when `consoleOwner` is
on; with no owner at all the panel answers 409. Either way the line carries **the device's role** (decision 0155),
and the dispatch checks the command against it: a member's device is refused `!set guardRadius 8` as the member is in
the game. Every panel command is logged first: `panel: !wp set panel (as Steve, device chrome-windows, an owner)`
(`the token` in place of the device for a script's Bearer).

Replies are captured by wrapping the chat instance's `say` (everything the bot says goes through it),
so they also go to the game chat, exactly as when the owner typed the command there. The replies said
during the call come back in the response; a command that said nothing during the call (it answers after a wait of its
own: `!build file` reads and plans the file first) is waited for up to 3 s (`FIRST_REPLY_MS`, health/panel/index.ts
`ChatTap.firstOf`) and its first answer comes back, with the other lines of that same moment. Later ones (`arrived
at`, `kill zombie: 3/3 done`) appear in the bot chat of the sender's devices ("The bot chat": the `chat` topic, or
the next poll's `chat`). Before, `!build file` from the panel came back `replies: []` and its start line showed in
the chat only (it is said about 170 ms after the call). A command silent for 3 s still answers with no reply.

Discord is a second door to the same path (ADR 0118, [discord.md](discord.md)): a command from an allowed Discord
user is one chat line through `Chat.handle` with that user's role (decision 0155: a bare id in `discordUsers` an
owner, `=member` a member, `=<gamertag>` that player's role and name; otherwise as the first owner), typed, its source
`discord` instead of `panel`, logged `discord: !goto home (as Steve, an owner, from <discord user id>)`. The replies
are captured the same way and go back to Discord as a reply message; later lines follow for 2 min. What Discord may
not run (`!quit`, `!test`, `!run`, `!learn`, a change to its own door: the `discord*` settings, `members`,
`panelTokenLogin`) is refused before the line reaches the handler.

## Auth (`panel/auth.ts`)

Every request except `/healthz` and the sign-in page's own (`/api/me`, `/api/login/*`) needs one of ("Sign-in"):

| How | Use |
|---|---|
| `Cookie: bbdev=<secret>` | a signed-in device (HttpOnly, SameSite=Strict, Path=/, 90 days); its role from the devices file and its owner's role now |
| `Authorization: Bearer <token>` | the scripts' route: `curl`, the builder's scripts, the e2e (an owner on every path, `POST /api/cmd` included; no device), while `panelTokenLogin` is on |
| `?token=<token>` | while `panelTokenLogin` is on: on an API call (`/api/...`, or any POST) the same as a Bearer; on a page load (a GET outside `/api/`) the recovery link: the browser becomes an owner's device (`bbdev`) and is redirected (303) to the same URL without the token, so it leaves the address bar |

Missing, wrong, signed out or expired: 401 (`/` serves the sign-in page, the API answers JSON; a dead `bbdev` cookie
is cleared). Tokens are compared in constant time (SHA-256 of both sides).

Served on the loopback, the `Host` header must be a loopback name (127.x, localhost, [::1]), so a web page cannot
reach the panel through DNS rebinding.

`POST` needs `content-type: application/json` and, when the browser sends an `Origin`, one equal to
`http://<Host>` or (ADR 0116) `https://<Host>`, the same host behind any HTTPS front the user runs (a reverse
proxy such as Caddy or nginx, `tailscale serve`, or another). The front must pass the `Host` header unchanged, pass
`Origin` and the token through, and not buffer `/api/stream` ([away.md](away.md) "A secure page"). Another site's page cannot send that without a CORS preflight, which the
server never answers. `/api/cmd` is limited to 5 commands per second (sliding window; 429 beyond).

**No credentials are shown or stored by the panel.** The token lives only in the config file (or the
environment); the page never contains it, `!panel` never prints it, and no cookie holds it. A device's cookie holds
a random secret the devices file keeps only as its sha256. Log lines are redacted before the ring stores them
(`token=`, `Bearer`, `"token":`, device-code sign-in codes become `***`; a panel sign-in code is `******` in the
events and the logs). The bot account's sign-in tokens (prismarine-auth cache) are never read.

## Files

| File | What |
|---|---|
| `health/panel/index.ts` | `setupPanel` (wiring, `!panel`), `planPanel` (where it serves), `panelLine` (the owner a command runs as), `panelUrls`, `ChatTap` (the bot's replies: the lines at or under `verbosePanel`, default `verbose`, chat-style.md "Levels and channels", each kept for its audience, "The bot chat", and the `chat` topic); decision 0061: the stream hub and its `state` topic (`panel.hub`, `panel.stateTopic`), the push after a command, the route list other modules add to (`panel.use`) |
| `health/panel/auth.ts` | `checkRequest` (the device cookie, the token as recovery, loopback Host, POST rules), `panelAuth` (the health server hook; the sign-in page on a 401 at `/`; a signed-out device's streams end), `signInRoutes` (`/api/me`, `/api/login/*`, `/api/devices*`), `RateLimiter` |
| `health/panel/devices.ts` | decision 0155: `DeviceBook` (the pending sign-ins and their codes, the wrong-try locks, the devices, their file), `deviceLabel`, `devicesFileOf` |
| `health/panel/signin.html` | decision 0155: the sign-in page (plain HTML, its own small script; light and dark) |
| `chat/roles.ts` | decision 0155: the roles, `COMMAND_ROLES` (each command's required role), `roleOf`, `!role`, `!say` ([commands.md](commands.md) "Who may do what") |
| `health/panel/routes.ts` | `/`, `/api/state` (and `?lite=1`), `/api/help`, `/api/chests`, `/api/marks` (Track AR), `/api/build` (Track B5), `/api/cmd` (`/api/stream` and `/ui/<hash>/*` are mounted next to it by `index.ts`) |
| `health/panel/stream.ts` | decision 0061: `StreamHub` (topics, snapshots and deltas, the sequence and replay ring, heartbeats, the stream cap, slow clients, the sampler, `stats()`), `parseEventId` |
| `health/panel/assets.ts` | decision 0061: the browser modules: `loadClientModules` (strip and check), `ClientModules` (hash, URLs, the `/ui/<hash>/` route), `clientModules()` (once per process), `ENTRY_MODULE` |
| `health/panel/shared.ts` | decision 0061: constants and wire types shared by the server and the page (poll and stream timings, storage keys, icon classes, `StreamHello`, `export type` of the state shapes) |
| `health/panel/budgets.ts` | decision 0061: `PANEL_BUDGETS` ("Budgets") |
| `health/panel/state.ts` | `PanelState`, `buildPanelState`, `liteState`, quick commands, `buildPanelHelp` |
| `health/panel/inventory.ts` | Track AP: the `inventory` block: `buildInventory`, `iconClassOf`, `itemColour`, `itemAbbr`, `durabilityOf`, `boxContents` |
| `health/panel/memory.ts` | Track AP: the `memory` counts (`buildMemory`) and the chest list (`chestRows`) |
| `health/panel/glyphs.ts` | Track AP: the hand-drawn item glyphs (inline SVG symbols); the fallback of the icons |
| `health/panel/icons/book.ts` | wave 11: `IconBook.png(name)`: the rules (flat, block or none), the caches, the answer for `/icons/<name>.png` |
| `health/panel/icons/source.ts` | the asset folder of the `minecraft-assets` package (`ASSET_VERSION`), `FsAssets` (path allowlist) |
| `health/panel/icons/models.ts`, `render.ts` | the model's parent chain (`resolveModel`) and the `display.gui` renderer (`renderModel`: projection, shading, front-to-back compositing) |
| `health/panel/icons/names.ts`, `png.ts` | the Bedrock -> Java name aliases, the solid parents, the tints; the pngjs wrapper (decode, encode, first frame, tint, overlay) |
| `health/panel/client/boot.ts`, `main.ts`, `page.ts`, `dom.ts` | decision 0061: the entry (the only module reading browser globals); the wiring (`start(env)`: theme, every part, render, stale marker); the shared `Page` object (`send`, `preview`, `listen`); the small DOM interfaces and helpers (`makeUi`, `nice`, `dur`, ...) |
| `health/panel/client/transport.ts`, `delta.ts` | decision 0061: how the state arrives (stream, fallback polling, hidden tab, `on(topic)`); the delta codec (also used by the server) |
| `health/panel/client/views.ts`, `shell.ts`, `preview.ts`, `access.ts`, `notify.ts` | decision 0156: which dock tab, phone tab and Advanced section shows (`views.shows`, `bbpanel-view`); the Now strip, the alert slot, who is signed in (`setupShell`, `countOf`, `clockOf`); the one preview (`setupPreview`, `readOnly`, `allowed`, `roleOf`, `runningLine`, `NOT_QUEUED`); Advanced, Access (`setupAccess`, `devicesOf`); the notification switches and the Discord lines (`setupNotify`) |
| `health/panel/client/inventory.ts`, `cards.ts`, `logs.ts`, `settings.ts`, `link.ts`, `commands.ts`, `popup.ts`, `tables.ts` | the cells and their menu; Diagnostics and Processes (the bot's other numbers, the counters, the stack); the log and its filter; the settings controls and the mode; the link block; the command bar (chips, suggestions, `barCommand`, `argSuggestions`); toast and menu; Help and the chest list |
| `health/panel/page.ts` | the page (`renderPanelPage`): structure and CSS (themes, the desktop grid, the phone's one column and tab bar), the Now strip, the alert slot, the map screen (`mapScreenHtml`), the preview card, the Bring picker, the command bar, the dock with Activity, Items (the 41 inventory cells), Settings (the front rows) and Advanced (every other row, the sections), the tab bar; `STATUS_BLOCKS`; the dock's tab before the first paint (`VIEW_BOOT`) |
| `health/panel/client/menu.ts` (re-exported by `health/panel/menu.ts`) | Track AR: the menu model (`cellActions`, `settingActions`, `setCommand`, `settingVisible`, `modeOf`, `modeChanges`, `stackActions`, `paletteMatch`, `offlineOk`, `linkView`, `parseLog`, `logVisible`); a typed module since decision 0061 (it was the `MENU_JS` string): the page imports it, the server and the tests through `menu.ts` |
| `health/panel/client/paint.ts`, `tiles.ts`, `mapview.ts`, `mapinput.ts`, `maptex.ts`, `overlays.ts`, `mapsheet.ts`, `mapdefs.ts`; `health/map/live.ts` | decision 0062: the map screen (the painting shared with `/map`, the tile store, the view, gestures, textures, overlays, the action sheet, the registries; `MapLive`: the `map` and `map-live` topics, `/api/map/tiles`, `/api/map/slice`); one line each in [dev/map.md](dev/map.md) "Files" |
| `health/panel/positions.ts`, `faces.ts`; `client/positions.ts` | decision 0161: `PositionsLive` (the `positions` topic, `GET /api/face/<id>`), `FaceStore` (the faces cut from the player list's skins, in memory only), the page's live markers on `#mapmk` (the glide, faces, names, follow); [dev/map.md](dev/map.md) "Live positions" and "Faces" |
| `health/panel/storage.ts`; `client/storage.ts`, `bring.ts`, `storedefs.ts` | decision 0065: `StorageLive` (the storage routes and topic, the recent changes); Items (the search, Stored, Changes), the Bring picker, the actions as data; [dev/storage.md](dev/storage.md) "Files" |
| `health/panel/icons/blocktex.ts` | decision 0061 addendum 2: `BlockTextures` (each kind's faces from the Java model of its Bedrock states, the atlas and its cache); [dev/design.md](dev/design.md) "The 3D view" |
| `health/panel/designs.ts`, `designs-worker.ts`, `designshapes.ts`, `vendor.ts`; `client/designs.ts`, `scene.ts`, `viewer.ts` | decision 0170 addendum: `DesignsLive` (the `designs` topic, `/api/designs`, `/api/designs/view`: a version or a preset as `DesignView`, made in a worker and kept: [dev/design.md](dev/design.md) "The panel's heavy work"), the blocks' shapes and colours, the three.js route; the Designs screen (the list, the facts, the versions, Change, Build, the preset copy), the scene as plain data (instances by kind, the layer cut, the frame), the three.js drawing (instanced meshes, the orbit, zoom and pan); [dev/design.md](dev/design.md) "The 3D view" |
| `health/panel/jobs.ts`; `client/jobs.ts` | decision 0115: `JobsLive` (the `jobs` topic, `/api/jobs`); Activity's Now and Next and Settings' goals (`setupJobs`, `queueLine`: the line Add to queue sends); the queue and the goals themselves are `tasks/queue.ts` and `tasks/goals.ts` ([queue.md](queue.md)) |
| `health/panel/away.ts`; `notes.ts`; `client/away.ts` | ADR 0116: `AwayLive` (the state's `away` block, `/api/timeline`, `/api/away`, `/sw.js`); `noteFor` and `NoteLimiter` (what notifies, what it says, the rate limit); Activity's window, detail level, results, questions and notes, the count and the tab title (`setupAway`, `resultOf`, `gotOf`); the timeline is `events/timeline.ts`, the questions `tasks/ask.ts` and `chat/commands-ask.ts` ([away.md](away.md)) |
| `health/panel/demo/` | Track DEMO1: the try-it page: `build.ts` (`pnpm demo:build`), the fake backend `backend.ts`, the recorder `record.ts`, `pack.ts` and the fixture; [dev/panel-demo.md](dev/panel-demo.md) |
| `health/panel/marks.ts` | Track AR: `GET /api/marks` (`mapMarks`: chests and herds near the bot); decision 0062: a window (`marksWindow`), chest contents, the block marks (`blockMarks`) |
| `health/map/routes.ts` | Track AR: `liftTaskStatus` (the afk task's waypoints and shelter into `/map.json`) |
| `chat/commands-panel.ts` | Track AR: `!select`, `!offhand` (one line in `tasks/registry.ts`) |
| `health/panel/logRing.ts` | `LogRing`: the last log lines (wraps `console.error`, which every logger writes with), redaction |
| `connection/health.ts` | `host` option, `auth` hook (every path but `/healthz`), `use()` for routes of any method |
| `config/config.ts`, `resolve.ts`, `init.ts` | the `panel` block, `BEDROCKBOT_PANEL_TOKEN`, the generated token |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit test/unit/health                       # sign-in (panel-auth, panel-devices, panel-server "panel sign-in"), rate limit, state shape, HTTP, config; Track AP: inventory, statuses, memory, payload, page markup, the script on a fake DOM
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-core --silent=false     # bds-core (~15 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-actions --silent=false  # Track AR, bds-core (~20 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-stream --silent=false   # decision 0061, bds-core (~28 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-storage --silent=false  # decision 0065, bds-home (~22 s)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-queue --silent=false    # decision 0115, bds-core (~13 min: order, failure, preempt, partial, restart, night, goal, stall, brake, resume, death; P4_CASE= picks)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-away --silent=false     # ADR 0116, bds-core (~2.5 min: timeline, answer, timeout; P5_CASE= picks)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-signin --silent=false   # decision 0155, bds-core (~27 s: signin, member, owner; R1_CASE= picks, ports 10620..10629)
PANEL_MEASURE=1 pnpm --filter bot exec vitest run --project unit test/unit/health/panel-budgets.test.ts  # print the worst-case budgets
```

Decision 0061 unit tests:

- `panel-delta.test.ts`: the delta ops, a cell as one op and a scrolled log as one op, the real state
  on a busy second, and 300 random edits that round-trip.
- `panel-stream.test.ts`, the hub over real HTTP:
  - names, kinds and ids;
  - hello, then a snapshot, then deltas; an unchanged value sends nothing; events pass through;
  - one sequence over every topic;
  - resuming with `Last-Event-ID` or `?last=`; another boot, or a gap the ring lost, gets a snapshot;
  - the sampler, heartbeats, the topic filter and 400;
  - the cap (503) and `close()`; a slow client dropped while the others go on.
- `panel-transport.test.ts`, the page's transport on the fake DOM with a fake `EventSource`:
  - the stream opens at once, and a snapshot and deltas render with no polling;
  - a command schedules no poll;
  - a delta before a snapshot, or one that does not apply, reopens the stream;
  - a drop shows the stale badge and **Panel not answering**, and a resumed delta clears them;
  - refused or 3 drops lead to polling, with retry and back-off;
  - the open and quiet watchdogs;
  - a hidden tab polls every 10 s and reopens with `&last=`;
  - `page.listen` adds a topic, and a throwing listener is contained;
  - without `EventSource` the page polls.
- `panel-modules.test.ts`, the guards in "Browser modules":
  - the import rules and `shared.ts` type-only exports;
  - no globals outside `boot.ts`;
  - the server imports only `delta.ts` and `menu.ts`;
  - every module is reachable from the entry, and types-only files are not served;
  - the loader refuses a Node import, a server import, `import { type X }` and `import()`.
- `panel-budgets.test.ts`: every piece of "Budgets" on the worst-case fixture.
- `panel-designs.test.ts` (decision 0170 addendum): the `designs` topic and `/api/designs` under their budgets with
  40 designs, the deltas of a call and a design saved, the view of a version (what changed, the kinds' colours, the
  kept ground, where it stands) and of a preset, the worst-case view under `designView`, the three.js route (its
  version, files, budget, 404s) and the one vendor import, the shapes and colours, the scene's cut and frame, and the
  screen on the fake DOM: the list, a view, Change and Build through the preview, the preset copy, the running call,
  a new version opened by itself and a version made current elsewhere.
- `panel-designtex.test.ts` (decision 0061 addendum 2): the Java state of Bedrock states and the variant picked, an
  atlas from a fake package pinned pixel by pixel (a log's rings on its ends, a furnace's front its way, the leaves
  tinted, each tile's edge repeated, one build per key), the faces' UVs, the `tex=1` view and the atlas route, every
  preset textured from the installed package under `designAtlas` (chests stay in colour), and the switch on the fake
  DOM (absent with no icons, off by default, kept per device, the view asked again with `tex=1`).
- `panel-server.test.ts`:
  - the modules behind the sign-in: 401, `text/javascript`, types stripped, the API paths present;
  - immutable cache, ETag, 304, `HEAD`, 404 for another hash;
  - the stream through the panel: 401, the panel's `events` topic (an event on the bus arrives with its text; `stop()` unsubscribes), a module's own topic (`jobs`) plus a `panel.use`
    route, a snapshot of the lite state, and `!set guardRadius 8` arriving as a delta within 1.5 s.
- `panel-page.test.ts` runs the real modules (`start(env)`) on the fake DOM (`panel-dom.ts`). It
  also checks that the page's only script is the entry module, with a modulepreload for every
  module.
- `panel-shell.test.ts` (decision 0156): the guard that every feature of the old views is reachable (the
  feature list of "Where each feature went", each with its controls in its place and a way to that
  place); `NOT_QUEUED` equal to `QUEUE_REFUSE`; what runs without a preview; what each role may send; the
  running-work line; the command bar's words and suggestions; the map's limits as data; the strip's
  count and clock; the brake, stalled and question alerts; `GET /api/me` (404, member, 401); Access
  (the devices, Sign out, Approve, a bot without device sign-in); the phone CSS.

`panel-stream` e2e (bds-core; `PANEL_E2E_PORT`, default a random port in 9940..9949). It runs the CLI
with `--walk --health-port <port>` and a token, then checks:

- the page under its budget, one entry module plus a modulepreload per module;
- every module 401 without the token; with it `text/javascript`, immutable, types stripped, gzip
  (the same code) and 304;
- `/api/stream` 401 without the token, then hello and a snapshot (time and size); 10 s idle (deltas,
  heartbeats, bytes per second), and the applied state equals `?lite=1`;
- `!set guardRadius 9` from the panel arriving as a delta (latency), and a truth `give` of 7 oak
  planks arriving as an inventory delta;
- a resume with `Last-Event-ID` replaying only deltas after a change made while away; the result
  equals a fresh snapshot, and another boot's id gets a snapshot;
- 8 streams open and the ninth 503 with `retry-after: 30`, while `?lite=1` still answers;
- `!quit` ending the streams and exiting 0.

Item icons unit tests (`panel-icons.test.ts`, with `minecraft-assets` really installed): the PNG
helpers; model resolution; the cube's three faces pinned pixel by pixel (top, left x 0.8, right x
0.6); front-to-back compositing; tints; `IconBook`'s rules on an in-memory asset set; about 65 real
names (blocks, tools, food, armour, potions, leaves, grass) all resolving at 16 and 32 px, grass
green, entity-rendered items undefined. `panel-server.test.ts`: `/icons/<name>.png` behind the sign-in
(200, 404, 405, `state.icons`), and the panel without the package; `panel-page.test.ts`: the script
asks once per name, never for an empty cell or when `icons` is false, and falls back on a 404.

Track AR unit tests: `panel-menu.test.ts` (the menu model for every kind of cell, the map column,
settings, modes, processes, the palette and the log filter; `/api/marks`; `liftTaskStatus`; the
grouped settings markup; `!select` and `!offhand` against fakes: the request shapes, the model
before and after, a refusal), `panel-page.test.ts` (the script on the fake DOM: a tap opens the
menu, an action opens the preview and Run now posts its command and toasts the reply, a destructive drop's
Run now is red and Cancel sends nothing, the box shows its contents locally, Stop per user process and Pause /
Resume by `paused`, Reset, the switches and a mode through the preview, the changed-only and search filters, the
six chips, the log filters, the suggestions), `panel-server.test.ts`
(`paused`, `/api/marks` behind the sign-in). The map card's tests (its poll, its right-click menu, Walk
here and the waypoint prompt) became the map screen's tests in decision 0062; see [map.md](map.md)
"Tests". The fake-DOM harness (`panel-dom.ts`) is a phone on its Now tab unless a test passes `desktop: true`;
the background reads (`/api/timeline`, `/api/jobs`, `/api/away`, `/api/storage`, `/api/help`) stay
pending unless a test lists them in `serve`, and `/api/me` and `/api/devices` answer 404 unless a test
`route`s them.

Offline banner unit tests: `panel-menu.test.ts` (`panelLink` for every phase, `linkView`'s titles and
rows, `offlineOk`, **Wear this** for armour and the elytra), `panel-page.test.ts` (the markup hides the
banner while online; reconnecting shows why and when, greys the cells and the actions that
need the game, empties the cell menu but for local entries, refuses `!goto` and sends `!status`, and
the next poll with the bot spawned clears all of it; sign-in shows the code and the link; dead keeps
the commands; a failed poll shows **Panel not answering** until the next answer),
`connection-reconnect.test.ts` (`Connection.link`: since when, the scheduled retry and the attempt).

`panel-actions` (bds-core; `PANEL_ACTIONS_E2E_PORT`, default a random port in 9650..9659): the CLI with
`--walk --health-port <port>` and a token; every action is computed with the menu model from the live
`/api/state` or `/map.json` and posted as the page does: a cell's **Select** (the state's `selected`
and `!inv`'s `held`), **Drop the stack** (truth inventory 128 -> 64 and a 64 item entity), **To the
offhand** with a totem then **Back into the inventory**, then a shield (the state's `offhand`), the
map's **Walk here** 6 blocks east on the column's surface from the tile (truth position), **Set
waypoint here** (`!wp <name>` and the waypoint in `/map.json`), a setting's **Reset**, and the
**Stop** button of a running 30-block `!goto` (the stack empties, the bot stands short of the goal);
plus the page markers, the page under 160 KB (since decision 0061 under `PANEL_BUDGETS.html`) and the
poll under 24 KB.

Track AR, measured on bds-core (2026-10-30, two runs each green): the page 104.9 KB (panel-core's
loaded inventory: 109.6 KB; the unit test's worst case 116.6 KB, script 45.7 KB, glyphs 2.9 KB;
limit 160 KB), the poll (`?lite=1`) 5.1 KB fresh and 9.8 KB with panel-core's inventory (worst case
16.8 KB; limit 24 KB); `/api/marks` 24 bytes on a fresh cache. Select: `POST` 2.8 to 3.5 ms, the
state shows the new slot after about 230 ms; Drop the stack: the truth inventory 128 -> 64 after 0.8
s, the item entity 64; a totem into the offhand after 0.43 s; Walk here 5.1 to 6.0 blocks in 1.4 to
1.7 s; Stop: the stack empty 4 ms after the reply, the bot 4.2 of 30 blocks along.

`panel-core` (bds-core, udp 19180; `PANEL_E2E_PORT`, default a random port in 9640..9649): the CLI
with `--walk --health-port <port>` and `BEDROCKBOT_PANEL_TOKEN`; `/api/state` 401 without the token,
the status and stack with it; the page markers and the cookie flow; `!wp set panel` and `!wp panel`
from the panel; `!goto x y z` from the panel moves the bot (truth position, the `goto` process in the
stack while it walks, `arrived at` in the panel chat); the log tail shows `panel: !wp set panel (as
console)`; Track AP: with iron armour, an iron sword, 20 cobblestone stacks (truth `give`) and a shulker box
holding 2 cobblestone stacks and 10 iron ingots (placed with truth `set`, filled with vanilla
`replaceitem`, broken with `setblock ... destroy`, picked up) `/api/state` carries them in `inventory`
(every slot equal to truth `inv`, the armour worn in its slots with full durability, 15 armour
points, the box's contents), `?lite=1` is under 20 KB, the page has the 41-cell grid and every status
block and no external URL, and `!set guardRadius 20` from the panel shows in `settings` (source
`chat`); `!panel` prints the loopback URL; 7 parallel commands get 429s; `!quit` from the panel
exits 0.

Measured on bds-core (2026-10-29, Windows dev machine, other agents' suites running): `/api/state`
about 5.3 KB, median 0.7 to 0.9 ms, max under 2 ms over 20 requests; the page 23.5 KB; `!wp set
panel` answered in 3 to 4 ms; `!goto` 7 blocks away arrived after 1.8 to 2.0 s; `!quit` exit 0 after
about 0.6 s.

Track AP, measured on bds-core (2026-10-29/30, two runs): with 22 slots used, iron armour and the
box, `/api/state` 14.6 to 14.7 KB and the page's poll (`?lite=1`) 9.5 to 9.6 KB, median 0.7 to
0.8 ms over 10 requests; the `inventory` block 2.5 KB; the memory count 0.53 to 0.55 ms (fresh
cache); the page 67 KB (fresh bot: 62 KB). Worst case in the unit test (36 stacks with tools, 20
cobblestone stacks, 6 shulker boxes, one with 27 kinds, iron armour, a shield, 50 log lines of 120
characters, 30 chat lines): poll 16.5 KB (`settings` 1.7 KB instead of 6.4 KB), full state 22.2 KB,
inventory 4.2 KB, the page 75 KB (script 17 KB, glyphs 3 KB). Render time (the script on the unit
test's fake DOM, every one of the 36 cells changing on every poll): median 0.16 ms, max 1.8 ms over
50 polls; a browser adds layout and paint, which the console line (`panel: render ... ms`) shows.

### Measured (decision 0061)

**Live, on bds-core** (2026-11-05, Windows dev machine, other agents' BDS containers running).
Four green runs of `BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e panel-stream
--silent=false`, two before and two after merging the event store (decision 0059). The numbers are
from the last two:

| What | Value |
|---|---|
| page | 95.9 KB, down from 140 to 150 KB with the inline script |
| the 16 modules | 94.1 KB raw, 32.1 KB gzip; largest `map.ts` 14.5 / 4.8 KB, `menu.ts` 13.6 / 4.5 KB, `transport.ts` 8.1 / 2.6 KB |
| first snapshot | 7.6 KB, 2 ms after the request |
| idle, 10 s | 9 deltas, median 340 bytes, max 372 to 410 bytes (the clock, uptime, the status line, the log); 0 heartbeats, since the deltas keep the stream busy; about 315 bytes/s, where polling moved a 7 to 12 KB state every 2 s (3.5 to 6 KB/s) |
| `!set` from the panel to the delta on the page | 267 to 269 ms (630 to 660 bytes) |
| the same command on the `events` topic | 242 bytes (`!set guardRadius 9 from console (panel)`), also listed by `/api/events` |
| a truth `give` of 7 oak planks to the inventory delta | 730 to 740 ms (about 450 to 480 bytes: the cell, the clock, the status line) |
| resume after a 2.5 s gap with a change | 1 delta replayed, 680 bytes, instead of an 8.4 KB snapshot |
| cap | 8 streams open, the ninth 503 (`retry-after: 30`); `?lite=1` meanwhile in 1 ms |

The existing e2e still pass on the same container after the merge: `panel-core` (6 tests, port
9946) and `panel-actions` (8 tests, port 9947 or 9948). Two changes to them:

- their page caps now use `PANEL_BUDGETS.html`;
- panel-actions now expects **Drop the stack** to send `!drop slot <n>`. That has been the menu's
  command since `!drop slot` shipped; the test was stale.

**Worst-case unit fixture** (`PANEL_MEASURE=1 ... panel-budgets.test.ts`):

| What | Value |
|---|---|
| page | 108 328 bytes: CSS 11.7 KB, embedded state 19.5 KB, glyphs 7.2 KB, preload links 1.1 KB; the rest is the server-rendered structure |
| snapshot | 19 569 bytes |
| busy-second delta | 682 bytes, 14 ops: two cells, a scrolled log, a chat line, vitals, position, the clock, the stack line, uptime |
| delta with the whole inventory reversed and 5 log lines | 3 835 bytes |

**Startup.** Stripping and checking the modules takes 14 to 17 ms, once per process.

### Measured (decision 0062)

These numbers come from a live run on bds-cache, a generated world (2026-11-05, Windows dev machine,
other agents' BDS containers running). `panel-map` passed four runs in a row
(ports 9952 to 9954, then 9950), and [decisions/0062](decisions/0062-map-screen.md) "Measured" has the payload table.

| What | Value |
|---|---|
| page | 104.4 KB, 23 modules (159.9 KB raw, 52.6 KB gzip; the map screen about 79 KB of it) |
| a block set by truth, to its tile on the `map` topic | 71 to 922 ms (the tick is 1 s) |
| `map` messages | 1 tile 1.0 KB; the first after a registration 25 tiles 35.7 KB |
| 10 s open, r=4, the bot standing | 12 `map` messages, 14.7 KB raw (2.4 KB gzip); the old poll would have moved 22.0 KB raw (7.1 KB gzip) |
| surface of 40 sampled columns against truth | 40 of 40 in every run |
| Y-slice of 2 304 cells at the platform and at a natural height | 2 304 of 2 304 in every run |
| Go here, 8 blocks | 1.9 to 2.2 s |
| box Clear, 6 dirt blocks | 9.7 to 9.9 s |

**The existing e2e on bds-cache.** These also pass on the same container:

- `panel-core` (6 tests), `panel-actions` (8) and `panel-stream` (6), with `CORE_BDS_PORT=19184
  CORE_BDS_CONTAINER=bds-cache CORE_FEET_Y=240`, ports 9955 to 9957;
- `cache-map` (1) and `cache-surface` (1), with `CACHE_HEALTH_PORT` 9958 / 9959.

Two changes to the older tests:

- panel-core's page marker is now `id="mapscreen"`;
- panel-actions accepts `blocks` in `/api/marks`.

### Measured (decision 0065)

A live run on bds-home, a flat world (2026-11-06, Windows dev machine). `panel-storage` passed three
runs in a row (ports 9985, 9986 and 9988). The shared helper is `test/e2e/panel-e2e.ts`.

| What | Value |
|---|---|
| page | 109.5 KB, 27 modules (184.2 KB raw, 61.2 KB gzip) |
| `!chests scan` to both chests in `GET /api/storage` | 4.3 s |
| `GET /api/storage` (2 chests) | 1 037 bytes |
| search "diamonds" (2 places, one in a shulker box) | 637 bytes |
| `storage` snapshot | 793 bytes |
| `!unload` to the deposit on the `storage` topic | 0.9 s, 2 deltas of 284 and 448 bytes |
| `!bring diamond 2` to the observer (the bot at the player with the diamonds) | 4.5 to 4.7 s |

**The existing panel e2e on bds-home.** These were moved onto the shared helper and pass on
bds-home:

- `panel-core` (6 tests) and `panel-actions` (8), with `CORE_BDS_PORT=19196
  CORE_BDS_CONTAINER=bds-home`, ports 9981 and 9982;
- `panel-stream` (6), port 9983;
- `panel-map` (7), with `CACHE_BDS_PORT=19196 CACHE_BDS_CONTAINER=bds-home`, port 9984.

`home-chests` and `home-bring` (10 tests) pass too; `!stock` now counts through
`skills/home/stock.ts`.

### Measured (decision 0170 addendum)

The Designs screen on a local panel (the real page, modules, `designs` topic and routes over 4 saved designs and the
8 presets), headless Edge over its DevTools port with software WebGL on the Windows dev machine, a 390 x 844 phone
(touch) and a 1440 x 900 desktop (mouse), 2026-12-10:

| What | Value |
|---|---|
| a design tapped to its view drawn (the view fetched, the scene built) | 167 to 171 ms (polled every 150 ms) |
| an orbit drag of 60 moves by touch or mouse | a frame drawn for every move (60 and 61); the frame's main-thread time 0.3 ms on average, 0.8 at worst; 15 to 23 WebGL draw calls a frame (the underground house, the starter house, the large house on its site: one instanced mesh per kind and shape) |
| three.js | 420 158 bytes gzipped, fetched once when Designs first opens |

The GPU's time was not measured (software WebGL runs in the browser's GPU process), nor a real phone.

### Measured (decision 0061 addendum 2)

The game textures on the same kind of local panel (the large house copied onto a 48 x 48 slice of hills, the
installed `minecraft-assets`), headless Edge with software WebGL, 2026-12-10, each at a 390 x 844 phone, the same
phone with the CPU 4 times slower, and a 1440 x 900 desktop:

| What | Textures off | Textures on |
|---|---|---|
| fetched when the design opens | the view, 11 665 bytes on the wire | the view with its faces, 12 015, and its atlas, 10 960 (once: the browser keeps it) |
| tapped to drawn | 168 ms (phone), 187 (phone, CPU / 4), 169 (desktop) | 171, 186, 165 |
| an orbit drag of 60 moves, the frame's main-thread time | 0.4 ms average, 0.7 worst (phone); 2 and 4.9 (CPU / 4); 0.4 and 0.8 (desktop) | 0.3 and 1 (phone); 2.1 and 6 (CPU / 4); 0.4 and 0.9 (desktop) |
| draw calls a frame | 25 | 25 (one texture for every kind: the instanced meshes are the same) |

The atlases of the eight presets are 2 064 to 7 285 bytes. Screenshots of both widths were compared by eye: every
preset and two bridges (one with lanterns, one with arches and a turn) textured, faces turned as the game turns them.

### Measured (decision 0156)

A live run on bds-reg, a flat peaceful world (BDS 1.26.65.1, 2026-11-30, Windows dev machine), one suite at a time,
with `CORE_BDS_PORT=19192 CORE_BDS_CONTAINER=bds-reg` (and the same for `CACHE_BDS_*` and `HOME_BDS_*`), health ports
10630 to 10639.

| What | Value |
|---|---|
| page | 176 797 bytes fresh, 182 535 with panel-core's loaded inventory; 35 modules 265 016 bytes raw, 89 011 gzip |
| worst-case fixture | the page 188 493 bytes (178 305 on its base): CSS 23 010, embedded state 23 721, glyphs and the strip's icons 8 890, the 15 front setting rows 9 191, the other settings 89 881 |
| `!set` from the panel to the delta on the page | 280 ms (793 bytes) |
| a truth `give` to the inventory delta | 721 ms (455 bytes) |
| resume after a gap with a change | 1 delta replayed (818 bytes) instead of a 13 280-byte snapshot |
| headless Edge over its DevTools port, a 390 x 844 phone and a 1440 x 900 desktop | the scroll width equals the viewport on Now, Map and with the preview open (390) and on Activity and Items (1440): nothing scrolls sideways |

Every panel e2e passed on it: `panel-core` 6 of 6, `panel-actions` 8 of 8, `panel-stream` 6 of 6, `panel-away` 3 of
3 (162 s), `panel-queue` 11 of 11 (638 s), `panel-storage` 4 of 4, `panel-map` 7 of 7, `panel-overview` 2 of 2 and
`panel-discord` 4 of 4. Changes to the older tests:

- panel-core's page markers are `id="now"` and `id="now-where"` (the clock dial is gone), panel-map's `id="btn-stop"`,
  `id="tb-map"` and `id="dt-activity"`;
- panel-away and panel-queue put their observer 30 blocks from the area instead of 40, so a server at the default
  tick distance keeps the whole area loaded while it is cleared.
