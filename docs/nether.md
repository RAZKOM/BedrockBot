# The Nether

The bot goes through a lit nether portal into the Nether and back, remembers both ends of the portal, and keeps away
from lava, fire and magma there.
It does not build or light portals, and in the End it only stays away from the void edge.

## Commands

| Command | What it does |
|---|---|
| `!nether` | walk to the overworld's `portal` waypoint (else the nearest portal block within `portalRadius`, 64 blocks), step in and wait for the server to move the bot to the Nether |
| `!overworld` | back through the Nether's `nether_portal` waypoint (else the nearest portal block) |
| `!portal [status]` | which dimension, the portal waypoints, the last dimension change and the fire escapes |

`!nether` and `!overworld` are jobs like a walk: `!stop` ends them, `!pause` holds them, and a fight or a flight can
interrupt them.

## What you see

- `going to the nether (portal 120 64 -30)`, then `in the nether at the portal 15 70 -4 (left through 120 64 -30),
  3.8 s in the portal`. A trip takes about 7 s from 3 blocks away.
- `!portal`: `in the nether; portal 120 64 -30, nether_portal 15 70 -4; changes 2, last overworld -> nether, ack after
  1050 ms, 369 columns dropped; fire escapes 0`.
- After a trip the bot has a `portal` waypoint in the overworld and a `nether_portal` waypoint in the Nether, so the
  next trip goes straight there.

## What changes in the Nether

- **Waypoints are kept per dimension.** `!wp set base` in the Nether saves `nether_base`; `!goto base` there finds it.
  Waypoints of the overworld are not used in the Nether: `!goto home` there answers `waypoint home is in the overworld,
  not in the nether (!overworld first)`.
- **Home and the night shelter are overworld places.** In the Nether the bot does not walk home, guard stays around
  the bot itself, and `!home go` answers `home is in the overworld, ...`.
- **No beds, no night.** `!sleep` answers `sleep: beds explode in the nether`; the night rules are off.
- **No surface.** `!top` answers `top: there is no surface in the Nether (a bedrock ceiling at y 127); use !overworld
  to leave`.
- **A trip stops what it was doing.** Any running job (a walk, a mine) ends when the bot changes dimension (the
  quartz trip below goes on: the crossing is its own step).
- **Lava** is given a block of room whenever there is space; the bot never stands in, swims in or digs next to lava.
  Fire, soul fire, magma and campfires are never stepped on. Soul sand is avoided where a path can go around it.
- **Fire**: when the bot burns it puts the fire out or walks out of it and drinks a fire resistance potion if it has
  one ([survival.md](survival.md) "Fire"). It carries no water bucket: water does not work in the Nether.
- **Piglins** are left alone unless they attack. Wear any golden armour piece: then piglins do not turn on the bot.
  Piglin brutes and hoglins are always fought; ghasts and blazes only when in reach.

## Quartz for mending

Nether quartz pays the most experience of any common ore after diamond, and the Nether is full of it. With
`mendNether` on, the bot may go through the portal it knows to mine quartz with a Mending piece in its hand, and come
back. It is off by default.

| Command | What it does |
|---|---|
| `!mend nether [<piece>] [minutes]` | go now: from the overworld through the `portal` waypoint, mine the quartz round the portal in the Nether for up to `minutes` (3 by default, at most 10), come back through the same portal and walk home. `<piece>` picks the Mending piece (`elytra`); without it the most worn one |
| `!mend` | with `mendNether` on, the trip is one of its sources: it is taken only when it is the fastest (the walk to the portal and back counted). The mending by itself (`autoMend`) takes it the same way. A `!mend` typed while a trip runs waits for that trip and counts what it mended |
| `!mend stop` | before the crossing the walk to the portal ends at once and the elytra left at home is taken back (the reply says when the bot walks home for it first: `...; walking home for the elytra first (43 blocks)`); in the Nether the stay ends and the bot comes back through the portal; with `autoMend` on, the mending by itself then waits 10 minutes (a typed `!mend` starts it again) |
| `!stop` | the trip ends where the bot is; in the Nether say `!overworld` to bring it back |

The rules of a trip:

- **A golden armour piece is worn there.** The bot puts on the golden piece it carries that costs it the least armour
  (a golden helmet is best) and takes it off again after. With none carried it takes one out of the chests at home.
  With none there either the trip is refused: piglins attack a player who wears no gold.
- **The elytra stays at home** unless it is the piece being mended: a death in the Nether loses what the bot carries.
  It is put into a chest at home first and the very same elytra (its wear and enchantments) is taken back after, every
  one it left; with no chest at home in reach the trip is refused. The bot walks to the portal and never flies on a
  trip. However the trip ends it takes the elytra back: when it cannot at once (the trip was stopped, it ended in the
  Nether, the bot restarted) it takes it out of the chests the next time it is home with nothing else to do.
- **One golden piece is never thrown away**: while the bot wears no golden armour piece and carries no other,
  `!unload` and the junk rule keep the one it carries for the next trip, whatever the chests at home hold.
- **It goes back at once** when it arrives burning, among fires, or at a portal with no place to stand in front of it.
  Where the ground in front of the portal is too low to step in from, it first puts one of its cobblestone or
  netherrack blocks there and stays.
- **The stay ends** when a ghast or a blaze aims at the bot or one of their fireballs comes near, at health or food
  under 14, at the first flight on foot or fire escape, when the bot is more than 32 blocks from the portal, when the
  piece is mended, or at the time bound. Then it goes back through the portal.
- **It waits for the ground round the portal** to arrive from the server before it looks for quartz (up to 20 s); a
  portal whose ground never arrived is not taken for one with no quartz left.
- **Only the quartz within 24 blocks of the portal** is mined, nearest first, and none with lava beside it or near the
  blocks of a fortress or a bastion. Quartz it can walk to is walked to; buried quartz is dug to, as the miner does in
  the overworld: a staircase a block wide straight at it, at most 32 blocks dug for one ore (from where it stands, else
  after a walk near it). Quartz it could not reach from where it had wandered to is tried again from beside the portal
  before the trip calls the portal's quartz used up.
- **The digging is careful**: before each block it looks at every side of it on the live world, and never digs a block
  with lava or any liquid beside it or above it, or with gravel, sand or soul sand on top of it. It never digs a block
  in the ground it walks on (or beside its way) when the hole would drop more than 2 blocks or onto lava or fire, and
  never steps into a dug cell with no floor under it. A dig that opens onto lava anyway is closed at once with a block
  and the bot steps back; the ores by it are left. Carry cobblestone or netherrack for that (it picks up the
  netherrack it digs).
- **No drop it cannot climb back**: in the Nether on a trip it steps down one block at a time, or up to 3 while it
  carries the blocks to pillar back up to the portal's level. On the way back it first climbs to the portal's level
  (a walk, a pillar of its blocks, or a staircase dug up), then walks to the portal.
- **Fire resistance**: a fire resistance potion it carries is drunk at the first burn.
- **No edge over lava**: on the way it keeps a block away from an edge that drops into a lava sea.
- **The way back**: when the walk to the portal finds no way, it goes back along the cells it stood on and tries again.

What you see: `mend: to the Nether for quartz, a stay of up to 3 min`, then at the end `mend nether: elytra +184 uses,
28 quartz (9 dug to), back climbed by a pillar of 4 blocks, then through the portal in 4 min; ended: the 3-minute
bound`. When armour it wears was mended too, the line counts every piece, the named one first: `+204 uses
(netherite_pickaxe +179, netherite_chestplate +23, netherite_boots +2)`. A trip that would be refused says only why,
and nothing starts.
`<piece>` may be the full name (`netherite_pickaxe`) or its kind (`pickaxe`, `boots`).

`!mend` and the mending by itself weigh the trip by what the past trips through the same portal brought: a portal
whose trips found little is chosen less, one that paid well more. After a trip that found no quartz left near the
portal, they leave that portal for 30 minutes (`the last trip, 3 minutes ago, found no more quartz near the portal (it
mined 41 quartz); offered again in 27 minutes`); `!mend nether` goes at any time.

## The End

In the End the bot never takes a drop it cannot climb back up, so it stays off the void edge: a walk over the edge
answers `goto: unreachable`. It does not fight the dragon. `!nether` and `!overworld` there answer `in the End: the way
out is the exit portal on the main island (not handled by this bot yet)`.

If the bot is pushed into the End's exit portal, it skips the end credits by itself and the server sends it to the
overworld spawn; this shows as a death with an unknown cause. For a short time its chat replies come as plain chat.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `portalRadius` | 64 | how far `!nether` and `!overworld` look for a portal block when no portal waypoint is known (8 to 256 blocks) |
| `mendNether` | off | mending may go to the Nether through the known portal to mine quartz when that is the fastest source; `!mend nether` goes now |

## When it fails

| Reply | What it means, what to do |
|---|---|
| `nether: no nether portal known in the overworld: no portal waypoint and no portal block within 64 blocks (...)` | build and light a portal, or wait in front of one and say `!wp set portal` |
| `already in the nether` | it is there |
| `overworld: in the overworld, not the Nether` | `!overworld` works from the Nether only |
| `nether: could not reach the portal at ...: ...` | no walk to the portal; bring the bot nearer |
| `nether: could not reach the remembered portal (portal ...): ...` | the waypoint is out of reach; walk it nearer or set the waypoint again |
| `overworld: no free cell in front of the portal at ...` | the portal has no floor or room in front of it; clear a block in front of it |
| `overworld: the portal at ... has no place in front of it to step out onto and in again` | the bot stands in a portal it has to leave for a moment to travel: put a block on the floor in front of it, then `!overworld` |
| `nether: stood in the portal at ... twice for 15 s without travelling` | the portal is not lit or does not lead anywhere |
| `mend: the trip to the Nether is off (!set mendNether on turns it on)` | the trip is off by default |
| `mend nether: no golden armour piece to wear (...): bring a golden helmet` | give the bot a golden helmet (any golden piece works) |
| `mend nether: no portal known in the overworld: ...` | take the bot through the portal once with `!nether`, or stand in front of it and say `!wp set portal` |
| `mend nether: the elytra would come along (...)` | the bot leaves a spare elytra in a chest at home first: start the trip from home (`!home go`), with a home chest that has room |
| `mend nether: the elytra I wear would come along (...)` | put a chestplate on the bot, or name the elytra: `!mend nether elytra` |
| `mend nether: health 12 under 14: let me heal first` | wait until the bot has healed and eaten |
| `mend nether: no pickaxe with Mending carried or worn` | the piece named has no Mending, or is not carried: `!mend status` lists the Mending pieces |
| `mend nether: ...; ended: no quartz found within 24 blocks of the portal (3 of 12 chunks round it never loaded)` | the server did not send the ground round the portal in 20 s: try again later |
| `mend nether: ...; ended: a dig opened onto lava at x y z and it could not be closed` | the bot had no block to close it with: give it cobblestone or netherrack before the next trip |
| `mend nether: ...; the elytra stays in the chests at home (taken back when I am home)` | the trip ended before it could take the elytra back (`!stop`, a death, an end in the Nether): once the bot is in the overworld with nothing else to do it walks home for it (from up to 256 blocks off, also in the 5 minutes after `!stop`) and takes it; `!elytra` takes it at once. `!stop`'s reply says so too (`...; the elytra stays in the chests at home: I take it back first`) |
| `mend nether: ...; I am in the Nether at ... (!overworld takes me back)` | the trip ended in the Nether (`!stop`, or no way back): `!overworld` |
| `mend nether: ...; I am in the portal at ... in the Nether with nothing to stand on in front of it: put a block in front of it, then say !overworld` | the bot has to step out of a portal and in again to travel, and nothing in front of this one holds it (it had no block of its own to put there, or none would hold): put a block on the floor in front of the portal, then `!overworld` |

## What it does not do

- It does not build or light portals, and does not use the End's exit portal.
- A trip made another way (you push the bot through a portal) records no waypoints.
- It never walks on magma, even where sneaking would be safe.
- It does not explore fortresses and bastions (the quartz trip only keeps away from their blocks), does not barter
  with piglins, and does not dodge or hit back ghast or blaze fireballs: a ghast or a blaze aiming at it ends the quartz
  trip's stay instead.
- It does not light or build the portal the quartz trip uses.
- At a portal that opened on a platform in the air, the quartz trip finds no way down it could climb back and brings
  nothing; in a soul sand valley most quartz lies under soul sand and is left.

How it works: [dev/nether.md](dev/nether.md). Decision 0041 (dimensions, portals, Nether safety); the fire escape is
decision 0126.
