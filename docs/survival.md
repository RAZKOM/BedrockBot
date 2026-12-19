# Survival

The bot keeps itself alive on its own: it eats, wears its best armour, stops using tools before they break, keeps
blocks to hand, steers clear of mobs and spawners, sleeps at night and gets out of fire.
It also mends its tools, armour and elytra that have Mending from the experience it picks up.

All of this needs walking on (`--walk`, `--home`, `--shelter` or a Realm). Without it every command here answers
`<command> needs a task that can walk (...)`. Every command is owner only.

## What it does by itself

- **Eats** when food drops below 18 (the level at which health comes back), or when health is under 10. It picks the
  food that fills best without waste. It does not eat while walking unless food is under 6 or health under 10 (eating
  slows a player down and the bot would stumble), and not in a fight unless health is under 6. It never starts eating
  in the air, and from the start of a flight's preparation to its takeoff only when food is 10 or under or health
  under 10 (then the takeoff waits for the bite): a bite holds the hand a rocket needs. Rotten flesh, spider
  eyes, pufferfish and poisonous potatoes are eaten only when nothing else is carried and food is under 6; golden
  apples only under health 6; chorus fruit, suspicious stew and enchanted golden apples never.
- **Wears the best armour** it carries as soon as it has it (leather, then golden and chainmail, iron, diamond,
  netherite), never over an elytra or a piece you put on by hand.
- **Stops using a worn tool**: a tool, weapon or armour piece with `toolWearLimit` uses left (10) or fewer is not used
  while a better one is at hand. A piece with Mending is set aside sooner, at `mendAt` (10 %), and mended instead.
- **Keeps throwaway blocks to hand**: at least `throwawayMin` (16) cobblestone, dirt, cobbled deepslate or netherrack
  in the hotbar when it has them.
- **Drops junk when full**: rotten flesh, poisonous potatoes, string and spider eyes go first, until 2 slots are free.
  It never drops tools, weapons, armour, shields, real food, logs, planks, chests, torches, bones or gunpowder.
- **Walks around mobs and spawners**: a path keeps about 4 blocks from hostile mobs and 8 from spawners when there is a
  way around. A goal next to one is still reached.
- **Sleeps at night** in a bed within 8 blocks of the shelter or home, or at the `bed` waypoint.
- **Gets out of fire and lava** ("Fire" below).
- **Mends on the way**: a damaged Mending piece it only carries is held in the hand while experience comes ("Mending"
  below).

## Commands

| Command | What it does | Example reply |
|---|---|---|
| `!health` | health and food in words ("Health and food in words" below), the deaths and the last death cause | `health 0.6 of 20 (critical), food 0 of 20 (starving, nothing to eat); deaths 1 (last: zombie)` |
| `!eat` | eat the best food now | `ate cooked_beef: food 19 -> 20` |
| `!equip` | wear the best armour carried (and forget pieces worn by hand: an elytra worn by hand comes off for the best chestplate; an elytra the flight put on stays) | `equip: wearing chest diamond_chestplate` |
| `!equip slot <0..35>`, `!equip <item>` | wear exactly that piece or the elytra, even a worse one (the panel's **Wear this**) | `equip: wearing elytra (chest) from slot 14, netherite_chestplate into slot 14; kept on until !equip, which puts the best armour back on`; a hotbar slot adds `(to hold slot 2 in the hand instead: !hold 2)` |
| `!hold <0..8>`, `!hold <item>` | hold that hotbar slot, or a carried item (moved into the hotbar first), in the hand until a job of the bot's picks another item (`!select` is the same) | `holding netherite_pickaxe x1 (hotbar slot 4) until a job of mine picks another item` |
| `!inv` | an inventory summary | `inv 2/36, held 0 iron_sword x1; armour head -, chest -, legs -, feet -; food 20 (best cooked_beef); throwaway 0 in hotbar; tools iron_sword 250/250; items iron_sword x1, cooked_beef x1` |
| `!drop <item> [n]` | drop an item (all of it without n); the bot faces you and throws it towards you | `dropped 10 stone` |
| `!drop all`, `!drop items`, `!drop flightkit`, `!drop slot <0..35>` | everything (worn armour too), everything but food, armour, tools and weapons, the elytra and rockets, one slot | `dropped 41 items of 6 kinds` |
| `!sleep` | go to bed now (at night) | `going to bed at 120 64 -30`, then `sleeping (bed 120 64 -30)`, `good morning (slept 5 s)` |
| `!sleep on`, `!sleep off` | sleep by itself at night or only when asked (saved as `autoSleep`) | `sleep: auto off (only on !sleep; saved as the setting autoSleep)` |
| `!sleep status` | the bed, the nights slept and refused, the nights without sleep | `sleep: auto on, phase idle, bed 120 64 -30; slept 2, refused 1; 0 night(s) in a row without sleep that I saw (phantoms come once the server counts 3, and it counts nights before my start too)` (the bot cannot see the server's own count) |
| `!mend [<piece>] [minutes]` | gather experience until the damaged Mending pieces are mended (or the one named), for up to 15 minutes by default (1 to 120) | `mend: elytra 132 -> 143/432 in 2 min: smelted 8 raw_iron; stopped: ...` (under a minute in seconds: `in 4 s`) |
| `!mend status` | which pieces have Mending and how worn they are | `mend: Mending on elytra 131/432, diamond_pickaxe 1200/1561, diamond_chestplate 500/528 (worn), diamond_sword full; no Mending: trident (1/250, worn out: cannot be mended), diamond_axe`; a piece renewed at an anvil adds its renewals left: `elytra 235/432 (worn) (1 renewal left)` |
| `!mend stop` | stop the mending job | `mend: stopping` |
| `!mend nether [<piece>] [minutes]` | with `mendNether` on: to the Nether through the known portal for quartz, a stay of up to `minutes` (3, at most 10), and back (docs/nether.md "Quartz for mending") | `mend: to the Nether for quartz, a stay of up to 3 min` |

`!drop all` and `!drop items` keep the flight kit (elytra, rockets, the fireworks box) and the bot's named loot boxes;
`!drop flightkit` and `!drop slot <n>` are how to drop those.

### Armour worn by hand

`!equip slot <n>` or `!equip <item>` puts that piece on and keeps it on: the bot does not swap a better piece back while
it walks. It stays on until you type `!equip` with nothing after it, until the bot needs the slot itself (the elytra
before a flight, the chestplate after the landing) or until the piece is gone. `!inv` marks it `(by hand)`. A restart
forgets which pieces you put on by hand.

## Health and food in words

`!health`, `!status`, the panel's Now strip and the danger alert below all round the two bars and name them the same
way, so they never disagree:

- **Health** (of 20) is shown to one decimal (`0.6`, `13.5`, `20`); a living bot never shows 0 (under 0.05 it shows
  0.1). **Food** (of 20) is shown in whole points.
- **Health**: `critical` at 6 or less (three hearts), `hurt` under 14 (seven hearts), `healthy` from 14; `dead` while
  the death screen shows.
- **Food**: `starving` at 0 (health drains), `hungry` at 6 or less (the body cannot sprint), `fed` above.
- **Nothing to eat**: hungry or starving, and nothing carried that the bot may eat now by the eating rule above.
- The word follows the number as it is shown: 6.04 shows as 6, so it is critical.

`!status` adds them to its second line only when health is hurt or worse or food is hungry or worse (`near home (12
blocks); health 6 of 20 (critical), food 4 of 20 (hungry, nothing to eat); !status all: details`), with `nothing to
eat` when `!health` says it. The panel's health and food turn
red at critical, hungry and starving.

## When the bot is in danger

When the bot has been **starving with nothing to eat**, or at **critical health**, for a whole minute, it tells the
owners once, with what you can do:

```
I'm starving with nothing to eat and my health is low (0.6 of 20), 300 blocks from home: bring me food, or !home go sends me home
my health has stayed low: health 3 of 20 (critical), food 15 of 20 (fed), at home: come and help, or !come brings me to you
```

- **To whom**: in the game a whisper to each owner who is in the game (an alert, so the quiet level shows it), in the
  public chat only while no owner is in the game; in the panel's alert slot (with **Send it home** and **See what
  happened**) and as a note on the open panel pages and on Discord when it is set up ([away.md](away.md)
  "Notifications"). An owner set by XUID alone cannot be whispered to (the server's `/tell` takes a name). When the
  server takes no command from the bot for a while the whisper is not sent and the line goes nowhere in the game; the
  panel and Discord still have it.
- **Where it is**: `at home` within `homeChestRadius` blocks of home (16 by default, the radius of the chests at
  home), else how far from home (`300 blocks from home`); without a home, or in the Nether or the End, a waypoint
  within 32 blocks or the coordinates, as in `!status`.
- **Again** every 30 minutes while it lasts (`still in danger after 31 min: ...`), and **once when it is over**: both
  bars clear for a minute (`out of danger after 42 min: health 12 of 20 (hurt), food 18 of 20 (fed)`).
- When one has lasted the minute and the other is true too (it began a moment later), the line names both.
- A short dip (a fight, a fall) is no danger: the minute starts again after a break. A death ends it without another
  line (the death has its own note). While the bot is not in the game nothing is said; the minute starts again when it
  is back.
- Without a home, or at home, the line says `!come brings me to you` instead of `!home go`.
- It only says. What the bot does about it (eating, the food a long job keeps, going home) is unchanged; a build stops
  by itself when it starves at critical health with no food to be had ([build.md](build.md) "Food through a build").

## After a respawn

After a death the bot respawns (after `respawnDelayMs`) and goes home (decision
[0168](decisions/0168-no-takeoff-a-knock-kills.md)). It decides on the respawned body's health, not the dead one's: it
waits up to 5 s for the server to say it. Within 1 000 blocks of home it goes home as any trip does (it flies farther
than `flyMin` with the kit and health over the takeoff floor, else walks). Farther than that the walk would be hours of
corridor, so the trip home is a flight; when it cannot fly the bot stays where it respawned and says, as an alert:

```
I respawned 9512 blocks from home and cannot fly: no elytra (I need one in the inventory or on my back); I stay here (bring me an elytra and rockets, or !home go to walk)
```

`!home go` still walks when you ask. A build stopped by the death does not resume while the bot is farther than 1 000
blocks from home (`!build resume` says so).

After a death that dropped its things (the world's `keepInventory` is off), the trip home, the pick-up of its own
drops and the re-kit from its ender vault ([home.md](home.md) "The ender vault") come before every chore: no hunt, bow
kit, unload, farm or mend starts until the re-kit has run or said why not (at most 6 minutes). A command you give
still runs. With `keepInventory` on nothing dropped and the chores run as ever.

Its own drops: while the bot is within 32 blocks of where it died (in that dimension) and items of the kinds it
carried still lie within 8 blocks of the spot, it walks to them and picks them up, before the walk home and before the
re-kit, which then fills only what is still missing. It never walks back from farther; drops in a hole no short walk
reaches stay where they lie. A pickup of one of its own stacks is its own gear again, never mob loot (the junk rule:
[inventory.md](inventory.md)). Each of its things picked up is crossed off, and once the pick-up finds none left the
list is over: a mob's crossbow picked up later is loot, even when the bot dropped a crossbow too.

Drops it cannot reach from where it is (farther than 32 blocks, or in another dimension) are said once, in one short
line, after the trip home and the re-kit:

```
my things lie at 426 77 -74 (88 off) for about 4 min more: !goto death fetches them
```

Items on the ground last 5 minutes while a player is near them (within about 128 blocks); farther off their clock
waits (`..., for 5 min once I am near`). `!goto death` walks to the spot; there the bot picks up what is left.

## Sleep and phantoms

At night (from time of day 12542 to 23459) the bot walks to a known bed, lies down and sleeps until the server wakes
it. If you sleep too (or the bot is alone on the server) the night is skipped about 5 s after the last player lies
down. If you stay awake the bot sleeps until morning; any urgent command (`!come now`, `!follow ... now`,
`!kill ... now`) gets it up. While it sleeps at night it holds your other commands until the morning, as the night
shelter does.

A bed counts when it is within 8 blocks of the shelter or of home, or at the `bed` waypoint (`!wp set bed` standing by
it). Clicking a bed also moves the bot's respawn point there, even when the server refuses the sleep.

Phantoms come for a player who has not slept for 3 nights. A bot that sleeps every night meets none. If home is far
from any bed the bot never sleeps and phantoms come every night from the fourth on: put a bed within 8 blocks of home or
set the `bed` waypoint. `!sleep status` counts the nights without sleep. A world with the `doinsomnia` game rule off has
no phantoms: the bot then warns of none.

## Fire

When the bot burns and loses health it gets out: it puts out the fire it stands in with a hit, walks to the nearest
safe block (or water, or powder snow), climbs out of shallow lava, and as a last resort drinks a fire resistance potion
if it carries one or puts a block under itself. Out of the fire it waits for the flames to go out (about 8 s, about 8
health) and eats. It carries no water bucket. `!portal status` counts the fire escapes.

## Stuck inside a block

When the bot is inside a block and suffocating (a teleport into a hillside, sand or gravel falling on it) it gets out
at once, before anything else: a step into a free block beside it, or else it digs the block its head is in, then the
one at its feet, with its best tool or by hand. It never digs next to lava. Bare-handed inside stone it cannot dig out
fast enough.

## Mending

A piece with Mending (armour, a tool, a weapon, a shield or an elytra) is repaired by experience only while it is worn
or held, so the bot takes care of it:

- **Set aside, not broken**: at `mendAt` (10 %) of its uses a Mending piece is no longer used (a pickaxe stops
  digging, a sword is used only when there is no other weapon). The bot tells you once: `diamond_pickaxe has Mending and
  is down to 156 uses: set aside so it does not break; !mend diamond_pickaxe gathers experience to mend it`. Several
  set aside at once (on a spawn, when the inventory is first read) are one line, each by name with its uses: `5 items
  with Mending are down to their reserve, set aside so they do not break: 5 netherite_pickaxe (0, 12, 40, 98, 204
  uses); !mend gathers experience to mend them, the worst first` (chat/commands-survival.ts `mendAsideLine`).
- **On the way** (`mendOnTheWay`, on): whenever it takes the output of a furnace, and after a fight whose kill left
  experience orbs, it holds a carried damaged Mending piece in its hand while the orbs come, then gives the hand back.
  It walks a few blocks to orbs lying near when no mob can reach it. After a fight it holds the piece while it picks up
  the drops, and takes the fight's orbs this way before it walks home (`fightOrbs`, on). It never takes armour off and
  never does this while a mob could hurt it. The piece that needs the points most gets them: a damaged Mending tool
  already in its hand keeps the orbs rather than handing them to a carried piece that needs fewer. It does not walk to
  orbs lying by something it just threw away (it would pick the junk back up). If it was on its way home after the
  fight it goes home once the orbs are taken, every time; while it does something else (your command, its upkeep) it
  does not walk to orbs at all. Junk it picks up on the way to the orbs is thrown away again at once. After a fight it
  walks to the drops and the orbs only when no mob near can reach it there (a drowned in a lake behind a wall does not
  stop it).
- **Where the points went**: `!mend status` adds a line for the last hour (`mend: the last hour: elytra +40 uses,
  helmet +6 uses; 4 points to the experience bar (3 in fights, 1 while walking); orbs 3 left lying (about 5 points)`),
  and a `!mend` job's end line is followed by `mend: where the points went: ...` for the job. A piece that was also
  worn meanwhile is said with both: `pickaxe +226 uses (358 mended, 132 worn)`. Each orb mends one
  damaged Mending piece the bot wears or holds, chosen by the game: with a damaged Mending helmet and leggings worn,
  the elytra in the hand gets a quarter to two fifths of what comes while it is held (the rest mends the armour;
  nothing is lost). Points go to the experience bar only when no damaged Mending
  piece is worn or held as the orb is picked up, mostly in a fight (the sword is in the hand). Full pieces take none.
- **`!mend`**: gathers experience on purpose, cheapest first: what waits in a furnace, smelting raw iron, gold, copper,
  raw food or cobblestone it carries or that lies in the chests at home, then mining coal, lapis, redstone, diamond or
  quartz ore it has seen within 24 blocks, then fishing with a rod it carries (or one from the chests at home) at open
  water within 24 blocks of home. With no fuel carried it takes coal, charcoal, logs or planks out of the
  chests at home when they are in reach. A smelt is sized to the time you gave it (`!mend elytra 1` smelts what one
  minute allows); the experience comes as the output is taken out, so a smelt cut short says what went in and what
  came out, and the next `!mend` takes the rest. With `mendPost` on, at night it can also wait at home and let its fights
  supply the experience. It never takes the output of a furnace it did not fill (someone else's smelt); with nothing
  else to use it says what it needs.
  Any command that moves the bot ends it.
- **By itself at home** (`autoMend`, on): by day, idle at home (by the home point or its chests and anvil) with no hostile near, and a Mending
  piece at or under 75 % of its uses, it mends without being asked. Nobody has to type `!mend`: it takes what waits in
  a furnace it filled itself first, then picks the source that mends fastest from what it knows near home, its walk
  there counted: smelting raw metal from the home chests on a furnace already there (at most 32 items an hour, never
  what it carries, never food), fishing at water near home with a rod (Lure makes it much faster), or waiting for the
  night when its fights at home would pay more. A source that pays less than about a point a minute (cobblestone) is
  not worth the walk. It burns coal or charcoal from the home chests as fuel, the logs and planks there only for a piece
  already set aside. With nothing worth it, it does not start (`!mend status` says why) and it does not cut its chest
  upkeep at home. A piece nearly full (431 of 432) never sends it anywhere. Your command, a hostile or the night stops
  it at once. A set-aside Mending piece a build put into the home chests (docs/flight.md "Upkeep by time") is taken
  back out first, then mended. With `mendTrips` on (off by default) it may also dig the ores it has seen near, and fish
  at water up to 64 blocks from home. With `mendNether` on (off by default) it may go through the portal it knows to
  mine quartz in the Nether when that is the fastest (docs/nether.md "Quartz for mending").
- **Before a trip**: when a long `!goto` or `!fly` could fly but the Mending elytra has too few uses for all of it,
  the bot prices three ways: flying the part the elytra covers and walking the rest (docs/flight.md "How far an elytra
  flies"), mending the elytra just enough first and flying the whole way, and walking it all. It takes the fastest,
  and mends first only when that saves at least half a minute. It mends only at a source within 64 blocks of where it
  stands (a furnace, what its own furnace has smelted or will have smelted by then, raw metal in the home chests when
  home is that near, water to fish in with a rod it carries), and
  says the time before it starts: `mending the elytra first (about 4 min of fishing for 96 uses), then flying the 3000
  blocks: about 6 min against 9 min flying 1147 and walking the rest`. `!stop` during the mend ends the whole trip. A
  typed `!fly home` may mend first; the trips home the bot makes by itself (after a respawn, at dawn, after a fight)
  never do, nor does `!come`, and no trip mends first in danger (a fight, a hostile within 16 blocks, health under 10).
  A carried spare elytra that covers the trip goes on instead. A part is flown only when it is about 200 blocks or
  more and saves half a minute on walking it.

What it pays, roughly: smelting raw iron on one furnace mends about 500 uses an hour, twice that on a blast furnace
near home (the bot uses one you placed, never one hoppers or redstone work, and chooses its sources with that rate); fishing with a plain rod about
700, with Lure III about 1 900 (measured: by itself at home the bot took an elytra from 132 to 392 of its 432 uses in 8
minutes; a whole elytra in about 14 minutes); a whole elytra is 432 uses. A flight wears
about 1.2 uses a second.

`!inv` marks Mending pieces `(Mending)` and a worn-out one `(worn: !mend)`. Its items part lists the 8 biggest kinds
by count, then how many more kinds it carries (`..., and 6 more kinds`). `!elytra status` says when a damaged elytra
can be mended.

## Settings

Change with `!set <name> <value>`.

| Setting | Default | What it changes |
|---|---|---|
| `toolWearLimit` | 10 | a tool, weapon or armour piece with this many uses left or fewer is not used (0 to 2000) |
| `mendAt` | 10 | a Mending piece at or under this percent of its uses is set aside to be mended (0 = off) |
| `mendOnTheWay` | on | hold a carried damaged Mending piece while experience comes |
| `autoMend` | on | mend by itself at home by day, from the fastest source near home (furnaces, raw metal in the home chests, fishing), and before a trip the elytra does not cover when mending first and flying is faster than flying part of the way and walking |
| `mendTrips` | off | the mending by itself may also dig the ores near and fish at water farther from home |
| `mendNether` | off | `!mend` and the mending by itself may go to the Nether through the known portal for quartz when that is the fastest source; `!mend nether` goes now (docs/nether.md) |
| `fightOrbs` | on | after a fight, hold a damaged Mending piece while picking up the drops, and take the orbs before the walk home |
| `mendPost` | off | `!mend` at night may wait at home and use the experience of its fights |
| `throwawayMin` | 16 | throwaway blocks kept in the hotbar |
| `avoidMobRadius` | 4 | how far paths keep from hostile mobs (0 = off) |
| `avoidSpawnerRadius` | 8 | how far paths keep from spawners (0 = off) |
| `autoSleep` | on | go to bed by itself at night |

## When it fails

| Reply | What it means, what to do |
|---|---|
| `eat: no food` | nothing edible carried: `!food` hunts, or put food in a home chest |
| `I'm starving with nothing to eat ...: bring me food, or !home go sends me home` | it has been at food 0 with nothing it may eat for a minute: hand it food (drop it near the bot), or send it home where the chests and the food chore are |
| `my health has stayed low: ...: come and help, ...` | health has been at 6 or less for a minute: look at what hurts it (the panel's Activity), or send it home |
| `eat: not hungry (food 20)` | the food bar is full |
| `equip: nothing better (iron_helmet, ...)` | nothing carried beats what it wears |
| `equip: no diamond_helmet in the inventory` | give it the piece first |
| `equip: stick is not armour or an elytra; usage: ...` | `!equip` takes armour pieces and elytras only |
| `drop: no diamond` | it carries none |
| `sleep: not night (time of day 6000; beds work from 12542 to 23459)` | wait for the night |
| `sleep: no bed within 8 blocks of the shelter, home or me (or set the bed waypoint: !wp set bed)` | place a bed near home or set the waypoint |
| `sleep: refused (monsters near; guarding in place, again in 20 s)` | mobs near the bed: it fights what comes and tries again |
| `sleep: giving up for tonight (obstructed)` | after 3 failures (bed walled in, taken, out of reach) it uses the night shelter instead |
| `mend: nothing running` | `!mend stop` with no job |
| `mend: busy already (...; !mend stop ends it)` | one job at a time |
| `mend: minutes are 1..120 (usage: ...)` | the time limit is 1 to 120 minutes |
| `...; stopped: no source of experience: needs ...` | it lists what is missing: fuel, something to smelt, an ore with a pickaxe; bring one |
| `mend: nothing mended (uses gained 0: not held: a zombie 5 blocks off with a clear way to me ...)` | a mob could reach it, so it did not hold the piece; deal with the mob or try later |
| `... (not now: a zombie 9 blocks off (within 16))` | it does not walk off to mine for experience with a hostile within 16 blocks |
| `... or a night at the post (not now: guard is off ...)` | the night option needs `mendPost` on, guard on, a sword or axe, a chestplate worn, health and food 14 or more, home within 8 blocks, the overworld |
| `mend: no Mending on anything` | nothing it carries has Mending |
| `... (1/250, worn out: cannot be mended)` | a worn-out piece without Mending: replace it |

## What it does not do

- It does not eat while walking unless it must.
- It does not place a bed by itself (`!bed` places a carried one where you ask).
- It does not mend at several furnaces at once, nor go to the Nether for quartz by itself.
- It does not move pieces into the offhand to mend them (the server refuses an elytra there).
- It cannot get out of a closed lava pit without a fire resistance potion.

How it works: [dev/survival.md](dev/survival.md). Decisions 0014 (the survival kit), 0018 (sleeping), 0110 (Mending),
0126 (the fire escape), 0139 (food through a long job). Food and hunting: [food.md](food.md).
