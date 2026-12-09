# UX: command tiers, help, modes, welcome, hints (wave 9, Track AM)

The bot has 35+ chat commands; an owner needs about nine. Everything still works as before, but the
help shows the **front door** first and keeps the rest one step away. Things the bot does on its own
(cooking after a hunt, eating, armour, sleeping, the food chore, the stash step) are said once in the
deep help instead of asking the owner to type them.
Decision record: [decisions/0034-ux-tiers-help-modes.md](decisions/0034-ux-tiers-help-modes.md).

## Files

| File | What |
|---|---|
| `bot/src/chat/chat.ts` | `CommandDef` gains `tier` (`front` / `more`, default `more`), `group`, `example`, `auto`; `Chat.commandInfo()`, `has()`, `helpReplies()`, `helpSettings`, `hinter` (applied in `say()`), `!commands`; `helpText()` adds the auto lines |
| `bot/src/chat/help.ts` | `FRONT_DOOR`, `GROUP_ORDER`, `splitHelp`, `frontHelp` / `allHelp` / `commandHelp` / `settingsHelp` / `helpReplies`, `SETTING_GROUPS`, `hintFor` (the three rules) |
| `bot/src/chat/modes.ts` | `!mode`, `MODE_CHANGES`, `modeValues` / `currentMode` / `modeLine` / `applyMode`; `registerUxCommands` (one entry in tasks/registry.ts: `!mode`, `!help settings`, the hints, the welcome) |
| `bot/src/chat/welcome.ts` | `attachWelcome`, `welcomeLines`, `welcomeVersion` (the package version) |
| `bot/src/chat/levels.ts` | message levels, channels, topics, `!verbose` (chat-style.md "Levels and channels") |
| `bot/src/chat/commands*.ts`, `health/panel/index.ts` | one line per command: `tier` / `group` / `example` / `auto` |
| `bot/src/config/settings.ts` | `lastWelcomed` (text, default `none`); `chatColor`, `chatLines`, `chatVia` (chat style, off by default) |
| `bot/src/chat/style.ts`, `help-rich.ts`, `commands-style.ts`, `route.ts` | colours, multi-line help and `!set` blocks, `!colors`, the `/tellraw` route: **[chat-style.md](chat-style.md)** (read it before you print more than one line) |
| `bot/src/nl/plan.ts`, `prompt.ts`, `executor.ts` | the `answer` step (`isTalk`), its rules and two examples |
| `bot/src/health/panel/state.ts`, `routes.ts`, `page.ts` | `buildPanelHelp`, `GET /api/help`, the Help section |
| `bot/test/unit/chat/ux.test.ts` | unit tests (real afk registry, fakes) |
| `bot/test/e2e/ux-core.test.ts` | e2e on bds-core |

## Tiers

Every command has a tier and a group. `front` is what `!help` shows; `more` is in `!help all`. A
command registered without a tier is `more` (so `!unload`, `!stock`, `!chests`, `!explore` and
`!build` from the other wave-9 tracks land there until they are tagged at the merge; `build`,
`explore` and `unload` are meant for the front door: help.ts `FRONT_DOOR` has the comment).

| Command | Tier | Group | Example | Also on its own |
|---|---|---|---|---|
| `!come` | front | go | `!come` | |
| `!follow` | front | go | `!follow` | |
| `!get` | front | work | `!get wood 16` | the stash step: a full inventory during a job goes into `stashChest`, the job chest or a carried shulker box, then junk is dropped |
| `!guard` | front | fight | `!guard on` | |
| `!home` | front | home | `!home set` | it walks home after a respawn, at dawn and after a guard fight |
| `!stop` | front | control | `!stop` | |
| `!do` | front with natural language set up, else more | control | `!do walk home then guard` | |
| `!status` | front | info | `!status` | |
| `!face` | more | go | `!face north` | |
| `!help` | front | info | `!help get` | |
| `!wp` | more | go | `!wp set base` | the death, home and spawn waypoints keep themselves up to date |
| `!fly` | more | go | `!fly home` | `!come` and `!goto` fly by themselves over `flyMin` blocks (`autoFly`), land on the nearest landable cell and walk the rest; the flight kit is never dropped, stashed or unloaded (wave 11 Track AU had it on the front door; Track AU2 moved it here: the owner never needs to say "fly", `!come` and `!goto` decide) |
| `!land` | more | go | `!land` | |
| `!goto` | more | go | `!goto base` | |
| `!top` | more | go | `!top` | |
| `!gather` | more | work | `!gather 16` | |
| `!mine` | more | work | `!mine coal_ore 8` | |
| `!farm` | more | work | `!farm 8` | |
| `!food` | more | work | `!food 8` | with `autoFood` on it hunts by day when the food carried is below `foodMin` (the food chore) |
| `!cook` | more | work | `!cook` | after every hunt (`!food`, `!get beef`, the food chore) when it carries raw food and fuel and a furnace or smoker is within 16 blocks of home |
| `!breed` | more | work | `!breed cow 2` | with `autoBreed` on and `chorePen` set it breeds that pen by day every 10 minutes while a kind has fewer than 8 adults |
| `!kill` | more | fight | `!kill zombie 3` | |
| `!sleep` | more | home | `!sleep` | at night when a bed is known within 8 blocks of the shelter or home, or at the `bed` waypoint (`!sleep off` stops that) |
| `!eat` | more | home | `!eat` | it eats when food drops below 18 or health is low |
| `!equip` | more | home | `!equip` | it puts on better armour as soon as it carries some |
| `!drop` | more | home | `!drop items` | junk (rotten flesh, string, ...) is dropped when the inventory is full |
| `!shelter` | more | home | `!shelter set` | with a shelter set it walks there at dusk and waits out the night inside |
| `!pause` / `!resume` | more | control | `!pause` | |
| `!set` | more | control | `!set fleeHealth 10` | |
| `!mode` | more | control | `!mode careful` | |
| `!verbose` | more | control | `!verbose whisper verbose fly` | |
| `!yes` / `!no` | more | control | `!yes` | |
| `!quit` | more | control | `!quit` | |
| `!inv` | more | info | `!inv` | |
| `!pos` | more | info | `!pos` | |
| `!health` | more | info | `!health` | |
| `!panel` | more | info | `!panel` | |
| `!commands` | more | info | `!commands` | |

**`!do` only with natural language.** With `nl.provider` `none` (no model set up) `!do` cannot
plan anything, so it is `more`: out of `!help`'s front door and out of the welcome, still in
`!help all` and still answering (it says how to set a provider up). Any provider other than `none`
makes it `front` (commands-nl.ts: the tier follows whether a provider was built, not its name).

**`!verbose`** shows and sets how much the bot says on each channel (public chat, whispers, Discord,
the panel, the console, the log): [chat-style.md "Levels and channels"](chat-style.md#levels-and-channels).

**`!goto` stays `more`.** `!come` brings the bot to the owner, `!home go` walks home, and a saved place
needs `!wp set` first (itself `more`); `!do go to the mine` reaches the same `!goto` in plain words.
Coordinates are rarely what an owner in the game wants to type.

**Deletion candidates** (rule: a `more` command without an automatic trigger): `!stock`, `!gather`, `!mine`
(both behind `!get wood` / `!get iron`), `!farm`, `!kill`, `!goto`, `!top`, `!pause`, `!resume`,
`!set`, `!pos`, `!quit`, `!health`, `!inv`, `!panel`, `!yes`, `!no`, `!mode`, `!commands`. Most are
still the plumbing of `!get` and `!do` (they dispatch `!gather` / `!mine` / `!farm` / `!kill`), the
panel or the tests, so "candidate" means: hide, do not remove, until nothing dispatches them.

## Help formats

At most 256 characters per message (the chat cuts there) and the chat's 8 replies per 10 s.

These are the plain forms (what runs with the default settings, and what the tests and the panel compare).
With `chatLines` on, `!help`, `!help all`, `!help <command>`, `!help settings` and `!set` are headed multi-line
blocks built from the same metadata (`help-rich.ts`); with `chatColor` on they are coloured. See
[chat-style.md](chat-style.md) and `!colors`.

`!help` (front door, at most 4 messages; the last names `!help all` and `!help <command>`):

```
front door: go: !follow (follow a player; default you), !come (walk to you, or to the named player) | work: !get (makes wood, ores, stone, food, crops; never takes from chests) | fight: !guard (fight hostiles near home)
home: !home (home point; go walks there) | control: !stop (stop every command; guard and night keep running), !do (say it in plain words: a plan, !yes runs it; or ask me something)
info: !status (what I am doing and what is next; all: the details), !help (this list; all: every command) | more: !mode careful|normal|bold, !help settings, !help all, !help <command>
```

When the front door grows past 3 messages (more front commands after a merge) the phrases are
dropped and only the names stay.

`!help all` / `!commands` (every command, at most 4 messages): what an owner asks for by group, front door first,
then what the bot does by itself, then the tools (see "What `!help` shows"):

```
all commands (69): go: follow come wp goto top face nether overworld fly land learn; work: get build explore gather farm mine food breed quarry tunnel craft smelt; fight: guard kill; home: unload bring home drop stock
control: stop pause resume set do yes no mode verbose answer queue; info: status help commands inv goals health; I do these by myself; you can also ask: sleep eat equip cook chests hold select offhand compact furnace mend milk elytra repair rockets bed shelter
for testing and checks: colors boxes portal test pos quit; !help <command> explains one
```

`!help <command>` (syntax and description, example, the auto line):

```
!cook: cook the raw food carried in the furnace or smoker within 16 blocks of home [work, by itself]
example: !cook
also on its own: after every hunt (!food, !get beef, the food chore) when it carries raw food and fuel and a furnace or smoker is within 16 blocks of home
```

The description is the last parenthesis of the command's `help` text, the syntax what comes before
it. The bracket names the group and where the command sits: `front door`, `more`, `by itself` or `a tool`. `!help nosuch`: `no command !nosuch; !help all lists every command`.

`!help settings` and a bare `!set` (the mode first, then the settings you may want to change by group with
their values, then the way to the rest):

```
settings you may want to change: mode normal (!mode careful|normal|bold); safety: fleeHealth 8, guardRadius 16, protectRadius 48, autoSleep on; walking: allowBreak off, allowPlace off; work: deathReturn off; food: autoFood on, foodMin 10
home: autoUnload on; flight: autoFly on, flyMin 200; chat: chatColor off; messages: replyTo whisper, verboseChat quiet; !set <key> explains one, !set all lists all 154
```

`!help settings all` and `!set all` (every setting, as `!help settings` was before):

```
settings: mode normal (!mode careful|normal|bold); safety: fleeHealth 8, guardRadius 16, avoidMobRadius 4, avoidSpawnerRadius 8; walking: allowBreak off, allowPlace off, closeDoors off, sprint on, followDistance 3, plannerThreads 1
work: mineSeenOnly off, mineTunnelLen 32, useBoneMeal on, toolWearLimit 10, throwawayMin 16, stashChest none, stashShulker on; food: autoFood on, foodMin 10, foodLeave 0, autoBreed off, chorePen none
other: nudgeInterval 240, nlConfirm on, lastWelcomed none; !set <key> explains one
```

## Modes

`!mode careful | normal | bold | status` sets several settings at once through the same runtime
settings as `!set` (live, saved to settings.json; `!set <key>` still changes one key afterwards). A
key a mode leaves at the default is reset (removed from settings.json).

| Setting | careful | normal (defaults) | bold |
|---|---|---|---|
| `fleeHealth` | 12 | 8 | 6 |
| `guardRadius` | 8 | 16 | 24 |
| `avoidMobRadius` | 8 | 4 | 3 |
| `avoidSpawnerRadius` | 16 | 8 | 8 |
| `allowBreak` | off | off | on |
| `allowPlace` | off | off | on |

Replies: `mode careful: fleeHealth 12, guardRadius 8, avoidMobRadius 8, avoidSpawnerRadius 16,
allowBreak off, allowPlace off (was normal)`; `!mode status`: `mode careful (...)`, or after
`!set fleeHealth 9`: `mode custom (careful but fleeHealth 9 instead of 12) (...)` (the nearest mode
and the keys that differ).

## What `!help` shows

Plain `!help` is what an owner asks for. Two kinds of command stay typeable and in `!help all` but under
headings of their own (help.ts `BY_ITSELF`, `TOOLS`; `!help <command>` says `by itself` or `a tool`):

**I do these by myself; you can also ask** (a behaviour the bot runs on its own; typing it does the
same thing now):

| Command | Why |
|---|---|
| `!shelter` | it walks to the shelter at dusk by itself; the command only sets one |
| `!sleep` | it sleeps at night by itself when a bed is known (`autoSleep`) |
| `!eat` | it eats when food drops below 18 or health is low |
| `!equip`, `!hold` (`!select`), `!offhand` | it puts on better armour, holds the right tool or weapon and puts a shield in the offhand by itself |
| `!cook` | it cooks after every hunt when a furnace is near home |
| `!compact` | `!unload` compacts a kind by itself when its chest cannot take the load (`compactOnUnload`) |
| `!furnace` | the cooker sets one down when raw food waits and none stands near; `!get furnace` and `!get kit iron` run it |
| `!bed` | `!get bed` and `!get kit iron` run it as a step; the night rule sleeps in it |
| `!elytra`, `!repair`, `!rockets`, `!mend` | the flight kit's upkeep: a trip puts on a better elytra and crafts the rockets it needs first; Mending pieces are mended at the furnace takes; `autoElytra`, `autoRepair`, `autoRockets` do the rest at home by day |
| `!milk` | a long trip takes the milk buckets it needs first; `autoMilk` fills them at the cows near home |
| `!chests` | the first time each session it stands near home it reads every container there; `scan` and `label` are rarely needed |

**for testing and checks** (no owner needs them for a task): `!test`, `!colors`, `!quit`, `!pos` (`!status`
says where it is), `!boxes`, `!portal`.

## `!status`

Two quiet lines (chat-style.md "Levels and channels": they show on every channel):

```
doing: walking to 10 -60 3, 24 blocks of walk left, eta 8 s for Steve; next: !mine coal_ore 8 (+2 more)
near home (12 blocks); health 6 of 20 (critical); !status all: details
```

- **doing**: the running job's own line; `for <player>` when a player typed it, `for the console`, `the panel`
  or `Discord`, the name of whoever queued it for a queued job, `(by itself)` for a chore, a fight or a
  flight the bot started; `(held by !pause: !resume)` while paused; `nothing` when idle.
- **next**: the next waiting command of the queue (`+N more`), else the job paused behind the running one.
- **where**: `at <waypoint>` within 3 blocks, `near <waypoint> (N blocks)` within 32 (the nearest of this
  dimension, never a death point), else `at x y z`; `in the Nether` / `in the End` outside the overworld.
- **health and food** only when health is hurt or worse (under 14) or food hungry or worse (6 or less), with the
  word `!health` uses ([survival.md](survival.md) "Health and food in words").

`!status all` is the old reply (uptime, position, the process stack, the extra lines).

## Settings a newcomer sees

`!set` and `!help settings` show 15 settings (help.ts `FIRST_SETTINGS`; `settings.ts` is unchanged); `!set all`
and `!help settings all` show every one, and `!set <key>` works for every key as before.

| Setting | Why it is shown first |
|---|---|
| `fleeHealth` | when it runs from a fight: the first safety knob |
| `guardRadius` | how far from home `!guard` fights |
| `protectRadius` | the base it never digs or builds in |
| `allowBreak`, `allowPlace` | whether a walk may dig through or pillar up: the owner's world |
| `autoSleep` | sleeping at night (it skips the night for everyone on a server) |
| `autoFood`, `foodMin` | the food chore: whether it hunts by itself and when |
| `autoUnload` | whether it empties its inventory into the home chests by itself |
| `autoFly`, `flyMin` | whether trips are flown and from how far |
| `deathReturn` | whether it goes back for its things after a death |
| `replyTo` | replies whispered to the asker or said in the chat |
| `verboseChat` | how much it says in the public chat |
| `chatColor` | coloured replies |

## Welcome

The first time an owner (by name) is seen after a new bot version, chatting or joining (a
`player_list` add), the bot whispers them 3 lines through the update notifier's path
(`whisperOwners`: `/tell "<owner>" ...` as a command_request). They are written for an owner who has
never used the bot: what it does, five commands to try, and where the rest is:

```
BedrockBot 0.1.0: I fetch and craft things, walk or fly where you send me, build, farm, guard home and look after myself
try !come, !get wood 16, !home set, !guard on, !status
!help lists the rest, !help <command> explains one, !verbose sets how much I say
```

With natural language set up (`!do` on the front door, see Tiers) the fourth command is
`!do <what to do>` instead of `!guard on`. Then `lastWelcomed = <version>` is stored, so it never
repeats for that version (also not after a reconnect; with a settings file also not after a
restart). The version is the `version` of `bot/package.json` (0.1.0): a release that changes what a
new owner should know bumps it. A player_list add before the spawn waits for the spawn (1 s
retries). On BDS the owner receives a `whisper` text packet from the bot (plus a json
`commands.message.display.outgoing` echo).

## Hints

Exactly three rules (help.ts `hintFor`, pure), appended to the end-of-job reply when it still fits in
one message:

1. a mine / gather / food job ends (`mine coal_ore: 8/8 done`, `gather done: 24/20 logs`,
   `food: 6/6 items ...`) with fewer than 4 free slots: `(!unload at home)`, or
   `(inventory nearly full)` while there is no `!unload` (checked at runtime, `chat.has('unload')`);
2. a food run ends with raw food carried and no furnace or smoker within 16 blocks of home (and the
   reply does not already say so): `(no furnace within 16 of home: raw)`;
3. `!get <unknown>`: no hint; the categories line already says what works and stays one message.

## Natural-language answers

`!do what can you do`, `Bot, can you cook?`: the model may answer with a plan of a single
`{"command":"answer","text":"..."}` step (up to 200 characters). The bot says the text verbatim and
runs nothing. The schema rejects an answer mixed with other steps. The prompt tells the model to
answer from the command reference (now every chat command with its "also on its own" line) and the
bot state it already receives, never to invent abilities, and to prefer a plan when the owner asked
for an action.

## `!get` and chests

`!get` makes new things; bringing stored things is a later command. Its catalog has four strategies
(gather, mine, hunt, farm), each a process that produces items; the stash step only deposits; the
chest skill has open / deposit / close and no way to take items out. A unit test pins this
(`ux.test.ts` "!get never takes from chests").

## Panel Help tab

The control panel (docs/panel.md) has a Help section: the registry as a table (tier, group, syntax,
help, example, also on its own), the modes table with the current mode, and the settings by group
with values, defaults and descriptions. It is fetched once, when the section is first opened, from
`GET /api/help` (same token check as the rest); `/api/state` is unchanged.

## Measured (bds-core, BDS 1.26.60.6, 2026-10-29, ux-core, 2 runs)

| Step | Result |
|---|---|
| `!help` | 3 messages (219, 180, 186 characters), the front door exactly, in 1.5 s (incl. the 1.2 s quiet wait) |
| `!help cook` / `!help all` | 3 messages (with the example and the auto line) / 1 message with all 35 commands |
| `!mode careful` | fleeHealth 12 (`!set fleeHealth` agrees), `!mode status` careful, `custom (careful but fleeHealth 9 instead of 12)` after `!set fleeHealth 9` |
| welcome | 4 whispers 0.26 s after the owner's first chat line; none after more chat and after the bot reconnected with the same settings |
| `!do what can you do` | one line (the answer), no process, `!status` `processes: idle` |

## Measured (bds-reg, BDS 1.26.65.1, 2026-11-29, ux-core, 2 runs; ADR 0151)

ux-core takes its server from `CORE_BDS_HOST` / `CORE_BDS_PORT` / `CORE_BDS_CONTAINER`, so it ran on
bds-reg (udp 19192, cheats on, players operators by default) with `CORE_BDS_PORT=19192
CORE_BDS_CONTAINER=bds-reg`.

| Step | Result |
|---|---|
| `!help` / `!help cook` / `!help all` | 4 messages (99, 238, 242, 153 characters) in 1.4 s / 3 / 2 |
| welcome | 3 whispers 0.26 s after the owner's first chat line (the new text, keyed on 0.1.0); none after more chat and a reconnect |
| a player's `!pos`, the bot deopped (member permission) | whispered to that player 0.26 s after the line; the `/tell` answered `success_count 1`, `commands.message.display.outgoing`; a second player who is a member got nothing of it, not in the chat either |
| the same with the second player an operator | that player got the server's grey command feedback line (json `commands.message.display.outgoing`, the bot's name, the asker's name and the text): the game shows other players' command feedback to operators while the `sendcommandfeedback` game rule is on; the bot cannot hide it |
| `!set replyTo chat`, then `!pos` | in the chat for everyone |
| cheats off | not measured: bds-reg's server properties are written from its compose file at each start, so turning cheats off needs a new container |

## Tests

```
pnpm --filter bot exec vitest run --project unit chat/ux chat.test nl            # unit
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e ux-core                 # bds-core (udp 19180)
```

## Measured (bds-reg, BDS 1.26.65.1, 2026-11-30, ux-core, 2 runs)

| Step | Result |
|---|---|
| `!status` (idle, at spawn) | `doing: nothing` / `at spawn; !status all: details`; `!status all` as before (`processes: idle`) |
| `!face north` / `east` / `south` (console) | `facing north` in 0.5 to 0.6 s; the server's yaw of the bot -180, -90, 0 (0 degrees off) |
| `!mine 2 coal_ore` (2 placed ore 2 and 3 blocks away, a stone pickaxe) | `mining 2 coal_ore/deepslate_coal_ore`, then `mine coal_ore: 2/2 done` in 7.4 s |

## Open points

- The left and right of the direction hint are not measured with a real player's yaw (unit tests only).

- `/tell` with cheats off is not measured (see the bds-reg table).
- The hint is appended inside `Chat.say`, after the wrappers of the panel (ChatTap) and the
  natural-language executor: the panel's bot-chat list shows the reply without the hint.
- `!help all` is one message today; tagging the wave-9 commands may push it to two.
