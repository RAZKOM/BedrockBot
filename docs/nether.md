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
- **A trip stops what it was doing.** Any running job (a walk, a mine) ends when the bot changes dimension.
- **Lava** is given a block of room whenever there is space; the bot never stands in, swims in or digs next to lava.
  Fire, soul fire, magma and campfires are never stepped on. Soul sand is avoided where a path can go around it.
- **Fire**: when the bot burns it puts the fire out or walks out of it and drinks a fire resistance potion if it has
  one ([survival.md](survival.md) "Fire"). It carries no water bucket: water does not work in the Nether.
- **Piglins** are left alone unless they attack. Wear any golden armour piece: then piglins do not turn on the bot.
  Piglin brutes and hoglins are always fought; ghasts and blazes only when in reach.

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

## When it fails

| Reply | What it means, what to do |
|---|---|
| `nether: no nether portal known in the overworld: no portal waypoint and no portal block within 64 blocks (...)` | build and light a portal, or wait in front of one and say `!wp set portal` |
| `already in the nether` | it is there |
| `overworld: in the overworld, not the Nether` | `!overworld` works from the Nether only |
| `nether: could not reach the portal at ...: ...` | no walk to the portal; bring the bot nearer |
| `nether: could not reach the remembered portal (portal ...): ...` | the waypoint is out of reach; walk it nearer or set the waypoint again |
| `overworld: no free cell in front of the portal at ...` | the portal has no floor or room in front of it; clear a block in front of it |
| `nether: stood in the portal at ... twice for 15 s without travelling` | the portal is not lit or does not lead anywhere |

## What it does not do

- It does not build or light portals, and does not use the End's exit portal.
- A trip made another way (you push the bot through a portal) records no waypoints.
- It never walks on magma, even where sneaking would be safe.
- It knows nothing of fortresses and bastions, does not barter with piglins, and does not dodge or hit back ghast
  fireballs. A ghast's fire on netherrack does not go out, so a long stay near ghasts is unsafe.
- It does not mine Nether quartz for Mending by itself; `!mend` typed in the Nether near quartz does.

How it works: [dev/nether.md](dev/nether.md). Decision 0041 (dimensions, portals, Nether safety); the fire escape is
decision 0126.
