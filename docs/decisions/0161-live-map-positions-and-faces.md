# 0161: The live map: the bot, the players and the mobs about 10 times a second, players as their faces

Date: 2026-11-30. Status: accepted. It adds a topic to the push channel of [0061](0061-panel-push-and-modules.md) and
markers to the map screen of [0062](0062-map-screen.md), inside the layout of
[0156](0156-panel-by-the-owners-questions.md), with the roles of [0155](0155-roles-and-panel-sign-in.md). No new
setting, no new dependency. Details are in [../map.md](../map.md) "The bot and the players" and
[../dev/map.md](../dev/map.md) "Live positions" and "Faces".

## Context

The map placed the bot and the entities from the `map-live` topic, sampled once a second. A walking player jumped about
4 blocks at a time, and a player on an elytra 30. The bot was a white arrow and every player the same light grey dot,
named only at close zoom, with no facing, so the owner could not tell who was where or which way they looked. Each move
redrew the whole map canvas, tiles and all.

## Decision

1. **A topic of its own.** `positions` (a state topic: a snapshot, then deltas) carries the bot, every player the bot
   can see (at most 64) and the 64 nearest hostile, neutral and passive mobs:
   `{dim, e: {<id>: [kind, x, y, z, yaw, name, face?]}}`, places to 0.1 block, facings to whole degrees. It is sampled
   every 100 ms, only while a stream carries it, and a page names it only while the map is on screen and the tab is
   visible. Items, the trail, the path and the places stay on the 1 s `map-live`.
2. **No work per tick.** A sample reads what the bot already keeps: its feet from its own input loop, its facing from
   the command it moves with, the others from the world model (the server's move packets). Pitch is left out: the map
   is 2D, and a delta would carry it on every turn of a head.
3. **Out of the replay ring, named only.** The hub gains two topic options: `replay: false` keeps a topic's messages
   out of the ring (at 10 a second, positions would fill its 512 messages in under a minute and push everything else
   out; a resumed stream gets the snapshot instead), and `named: true` keeps a topic out of a stream that names no
   topics (a script's). The ring now remembers the newest sequence number it dropped, so a resume is judged by what it
   lost, not by its oldest entry.
4. **Smooth on the page.** The markers have their own canvas over the map (`#mapmk`), so a frame redraws them only. A
   marker glides from where it is drawn to each new sample over one sample period, goes on at its speed for at most
   150 ms when the next is late, and stops. A step over 4 blocks faster than 80 blocks a second snaps (a teleport, a
   respawn). Frames come from `requestAnimationFrame` only while something moves or fades, none while the map or the
   tab is hidden. Follow moves the map only when the bot is an eighth of it off the centre, or stops off it, so the
   tiles are not redrawn ten times a second.
5. **Faces.** The bot reads each player's skin from the player list (and a later `player_skin`) and keeps only the
   face: the 8 x 8 front of the head with the hat layer over it (64 x 64 and 64 x 32; a 128 x 128 skin averaged down).
   `GET /api/face/<id>` serves it as an 8 x 8 PNG to an owner or a member, cached a day under its version. The page
   draws it in a square frame (white for the bot) with a small arrow for the facing that starts at the frame's edge,
   the name at close zoom, under the mouse and for 4 s after a tap. A skin with no classic face (a persona from the
   character creator, a custom shape, any other size) is a circle in a colour from the name with its first letter.
   Skins are never written to disk or sent anywhere; only the faces, in memory, at most 256.
6. **Only what the bot can see; far players not wanted (owner, 2026-11-30).** A player who leaves the server's entity
   range fades out over 2 s and is gone; there is no "last seen" text and no query of the bot's own (`/querytarget`) for
   players out of range. The server's entity range does not follow the view distance the bot asks for (on BDS a
   player is tracked at 70 blocks and not at 80 whatever the chunk radius: `tasks/process/locator.ts`), so the bot's
   view distance stays as it is.
7. **Without the stream** the markers come from `map-live` once a second as before, with no facing for the players.

## Consequences

- A page with the map open gets about 10 messages a second while something moves: about 710 bytes a second for the
  bot and two players, under 9 KB a second for ten walking players.
- The hub's replay ring no longer holds every topic; a topic added later at a high rate should take `replay: false`.
- The bot's own marker is a letter: bedrock-protocol logs in with a 256 x 256 persona skin, which has no classic face.
- The browser modules grew by 18 KB (`modules` budget raised to 295 000).

## Measured

On bds-core (BDS in Docker on the PC, a flat world; `bot/test/e2e/panel-positions.test.ts`, n = 5 runs; the bot, a
standing player and a walking player, both players with classic 64 x 64 skins, the walker moved by its own client
along a known path, east for 3.5 s then north):

| What | Measured |
|---|---|
| Messages while the walker walked (5.6 s, 16.7 to 16.8 blocks) | 52 (9.3 a second), 3 908 to 3 963 bytes: 703 to 711 bytes a second, 75 to 76 a message |
| The walker in each message against where its client had it when the message arrived (50 samples) | median 0.18 to 0.19 blocks, 90 % 0.25 to 0.26, max 0.27 to 0.43 |
| The same against the nearest place its client had in the last 500 ms | median 0.04, max 0.06 |
| Its facing | 270 (east) then 180 (north), as walked |
| `GET /api/face/<id>` | 122 and 114 bytes, the cut of the joined skin pixel for pixel, 0 to 7 ms; 401 without sign-in; the bot's 404 (persona) |

On the worst-case fixture (`panel-budgets.test.ts`, far from 0 0, 16-letter names): a snapshot of the bot, 10 players
with faces and 64 mobs 5 346 bytes (budget `positions` 8 000; 866 with no mob, 173 with one player); a delta with all
of them moving 3 135 (`positionsDelta` 6 000); a second of the bot and 10 players walking and turning 8 707
(`positionsSecond` 12 000; 1 517 with one player). One sample on the PC: 20 µs with 10 players, 64 mobs and 40 items
in the world model, 0.7 µs with two players; the hub's diff and its JSON 72 µs with everything moving. So the topic
costs about 1 ms of the bot's time a second while a page watches, and nothing while none does.

In headless Edge (desktop 1440 x 900 and phone 390 x 844, the Map tab): both faces with their names at close zoom, the
bot's letter circle with its arrow, the walker in a new place in each frame 250 ms apart, and the standing player's
arrow clear of its frame's corner for a diagonal facing.

## Open points

- No Realm run and no real phone; the smoothness was seen in headless Edge frames, not by eye on a device.
- Skins with their own geometry but a classic texture are cut as classic when their geometry is not named
  `persona`; such a face may be wrong.
- The mobs' facing is not sent (a dot needs none); mobs beyond the 64 nearest are left out.
- A player in another dimension than the bot is not seen, as before.
