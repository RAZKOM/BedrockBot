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
| `!mend` | with `mendNether` on, the trip is one of its sources: it is taken only when it is the fastest (the walk to the portal and back counted). The mending by itself (`autoMend`) takes it the same way |
| `!mend stop` | the stay ends and the bot comes back through the portal |
| `!stop` | the trip ends where the bot is; in the Nether say `!overworld` to bring it back |

The rules of a trip:

- **A golden armour piece is worn there.** The bot puts on the golden piece it carries that costs it the least armour
  (a golden helmet is best) and takes it off again after. Without one the trip is refused: piglins attack a player who
  wears no gold.
- **The elytra stays at home** unless it is the piece being mended: a death in the Nether loses what the bot carries.
  It is put into a chest at home first and taken back after; with no chest at home in reach the trip is refused. The
  bot walks to the portal and never flies on a trip.
- **It goes back at once** when it arrives burning, among fires, or at a portal with no place to stand in front of it.
- **The stay ends** when a ghast aims at the bot or a ghast's fireball comes near, at health or food under 14, at the
  first flight on foot or fire escape, when the bot is more than 32 blocks from the portal, when the piece is mended,
  or at the time bound. Then it goes back through the portal.
- **Only the quartz within 24 blocks of the portal** that it can walk to is mined, nearest first, and none with lava
  beside it or near the blocks of a fortress or a bastion.
- **No drop it cannot climb back**: in the Nether on a trip it steps down at most one block at a time, so it can always
  walk back up to the portal.
- **Fire resistance**: a fire resistance potion it carries is drunk at the first burn.
- **No edge over lava**: on the way it keeps a block away from an edge that drops into a lava sea.
- **The way back**: when the walk to the portal finds no way, it goes back along the cells it stood on and tries again.

What you see: `mend: to the Nether for quartz, a stay of up to 3 min`, then at the end `mend nether: elytra +184 uses,
28 quartz, back through the portal in 4 min; ended: the 3-minute bound`.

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
| `mend nether: ...; I am in the Nether at ... (!overworld takes me back)` | the trip ended in the Nether (`!stop`, or no way back): `!overworld` |
| `mend nether: ...; I am in the portal at ... in the Nether with nothing to stand on in front of it: put a block in front of it, then say !overworld` | the bot has to step out of a portal and in again to travel, and nothing in front of this one holds it: put a block on the floor in front of the portal, then `!overworld` |

## What it does not do

- It does not build or light portals, and does not use the End's exit portal.
- A trip made another way (you push the bot through a portal) records no waypoints.
- It never walks on magma, even where sneaking would be safe.
- It does not explore fortresses and bastions (the quartz trip only keeps away from their blocks), does not barter
  with piglins, and does not dodge or hit back ghast fireballs: a ghast ends the quartz trip's stay instead.
- It does not light or build the portal the quartz trip uses.

How it works: [dev/nether.md](dev/nether.md). Decision 0041 (dimensions, portals, Nether safety); the fire escape is
decision 0126.
