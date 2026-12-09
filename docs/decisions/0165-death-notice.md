# 0165: An owner's or member's death: where and how, whispered once they respawn, kept as a waypoint

Date: 2026-11-30. Status: accepted. It uses the roles of [0155](0155-roles-and-panel-sign-in.md), the chat levels of
[0151](0151-message-levels-and-channels.md) and the per-dimension waypoint names of
[0041](0041-dimensions-portals-nether-safety.md). One new setting, `deathNotice` (on). No new dependency. Details are in
[../death.md](../death.md) and [../dev/death.md](../dev/death.md).

## Context

When a player died, the game said so in the chat, and the bot did nothing. A player who died far away, in the dark or
in the Nether often did not know the spot, and their things vanish 5 minutes after someone comes near. The bot sees
more than the death screen does: the game's death point, the locator bar at any distance, the Nether's positions.

## Decision

1. **The trigger is the game's death message** (`death.*`, the player's name), heard at any distance. Only owners and
   members get a notice; nobody else's death, and not the bot's own (it has its `death` waypoint).
2. **The spot, best source first:** the game's death point (`player_last_death_position` and its dimension, in
   `set_entity_data` near the bot and in every later `add_player` of that player), else the last position the bot had
   before the message (the tracked entity, else the locator bar, which also gives the dimension in the Nether and the
   End). A later death point upgrades a spot that was not one.
3. **No op fallback.** A `/tp`-based or script-based query for a far player's position was left out: the locator bar
   already gives the place and the dimension, it works on a world where the bot is not op'd, and asking the server for
   other players' positions on a timer is the kind of far-player query the owner did not want (decision 0161).
4. **One waypoint a player**, `<name>_death` (`nether_`, `end_` in those dimensions), auto, with the cause as its note
   and the time of the death; a new death replaces it in whatever dimension.
5. **One line, whispered once they respawn.** The quiet level, topic `death`, to that player. It says where, how, what
   is likely lost (lava, fire, cactus, the void) and what they can do now (`!goto <name>_death`, `!nether` first for a
   Nether death); never a promise of something the bot will do by itself. A `/tell` to a dead player is refused (and
   the route then sends it to the public chat), so the line waits for a sign of life and 1 s more; after 5 minutes it
   goes anyway, and it is dropped when the player leaves. The owner's note (`life.playerdied`, Discord and the panel)
   goes at once.

## Measured

On BDS 1.26.60 (bds-hard, flat world, the truth pack's `playerDie` for the server's position; 3 full runs of the e2e on
the final code):

- The death point is the block above the feet; near the bot it came 0 to 60 ms after the message.
- A 40-block fall next to the bot, `/kill` 400 blocks away and `/kill` in the Nether while the bot stayed in the
  overworld: the waypoint matched the server's death block exactly (0.00 off on each axis) in all 9 deaths. The far and
  the Nether deaths were found from the last position or, when the respawn came near the bot before the line went, the
  death point.
- Said at once, all 3 whispers of a run were refused and went to the public chat. Waiting for a sign of life alone,
  the Nether one still was (`commands.generic.noTargetMatch`: the respawn's `add_player` came about 100 ms before the
  player was back in the overworld). With the wait the member's client got the
  whisper 3.1 to 3.4 s after the server's death event (a 2 s respawn delay), 9 of 9, none in the public chat.
- A guest's death: no line, no waypoint.

## Consequences

- A player always learns the spot of a death the bot could place, and can send the bot there; the owner sees every
  owner's and member's death on Discord and in the panel.
- A long fall far from the bot can leave the waypoint a few blocks above the ground (the locator bar's last update was
  in the air) until the player respawns near the bot.
- The line is tagged quiet; when the alert priority of the chat lands, it should carry it.
- Not measured: several players' locator handles at once beyond two (one handle a player is what the mapping relies
  on; a shared handle is ignored), the End, a Realm.

## Addendum: fetching (`!recover`)

Date: 2026-12-01. Two new settings, `recover` (off) and `recoverTeleport` (off). No new dependency. Details in
[../death.md](../death.md) "Fetching your things" and [../dev/death.md](../dev/death.md) "Fetching: `!recover`".

**Context.** With the spot known, the player still had to fetch their things themselves. A feasibility study on BDS
1.26.60 measured what a fetch can count on: the drops land within 7 blocks of the spot 224 ms after the message; they
vanish 300 s after they fall only while a player is near (with nobody near, or one 250 blocks off, they lay over 7
minutes, then were gone 297 s after a player came); lava burns what falls in it but not what was thrown clear (3 of 7
stacks beside a small pool); the void removes everything within 30 ms; an op'd bot brought every stack from 2.5 km in
about 2 s with a ticking area and `/tp`; and with nothing to stop it the bot put on a fetched iron chestplate within
1.5 s.

**Decision.**

1. **`!recover [name]`, a member's command.** A member fetches only their own things, an owner anyone's. It uses the
   `<name>_death` waypoint. Off by default (`recover`): it walks to where someone died, and risky features ship off
   until they are proven on the Realm.
2. **One line before anything moves**: where, how far, how, what is likely lost and the stacks seen falling. Refused
   plainly: the void, the End, and a lava lake (60 % or more of the cells round the spot); a spot beside lava goes,
   for what was thrown clear. No time is ever promised (the clock depends on who is near, which the bot cannot see);
   when it arrives and finds nothing it says so.
3. **The trip is the bot's own ways**: room made at home first, the walk with its auto-flight, the known portal for
   the Nether, every item within 8 blocks of the spot. One user process stands for the job (the queue, the panel,
   `!stop`), its steps on top of it.
4. **The hand-back**: to the player when online and reachable (dropped towards them), else a chest at home, named.
   The end line counts what came back against what the bot saw fall, or what lay there: `7 of 7 stacks back`,
   `4 burned in the lava`, `nothing left there: someone near it took them, or they vanished`; a JobResult (0150).
5. **The things stay the player's.** A mark by slot and item identity follows each fetched stack through the bot's
   own moves until it is handed back; the bot's rules (junk, armour, elytra, mending, the kit, storage) ask one check.
6. **The op way** (`recoverTeleport`, off): with the bot op'd, a ticking area of its own name loads the spot, `/tp`
   brings the items, and the area is removed on every path. Never `/clear`, never `/kill`, never another area.
7. **The bot's own deaths share the rules**: `deathReturn` goes after a lava or fire death (partly), and its despawn
   budget counts the time since the death only when the bot respawned near the spot.

**Consequences.**

- A player can get their things back from a death they could not reach, or while offline; what burned or fell into
  the void is said, not attempted.
- Until every rule asks the mark, the armour pass may put a fetched piece on; the end line says so.
- Not measured yet: the Realm, the ticking range there, the end-to-end runs (on the list for bds-hard).

## Addendum: keepinventory and a fall's spot

Date: 2026-12-01. No new setting, no new dependency. Details in [../death.md](../death.md) "What you see" and "How
exact the spot is", [../dev/death.md](../dev/death.md) "Kept things", "A fall's spot" and "It waits for the respawn".

**Context.** The owner died on purpose on the Realm a few times. The spots were right, but:

- the Realm keeps inventories, and the line still said `Your things lie there and vanish 5 minutes after someone comes
  near. !goto <name>_death sends me there`: nothing lay there, and sending the bot would waste its time;
- a fall far from the bot was placed at its top (`death.fell.accident.generic at ... 150 ... (from the last position)`):
  the locator bar's last update before the death was where the fall began;
- a player who stayed on the death screen for 5 minutes got the line then, while still dead: the server refuses a
  `/tell` to a dead player, and a refused reply is resent to the public chat.

**Decision.**

1. **The world's game rules are read as the server sends them** (`world/game-rules.ts`: `start_game.gamerules` at the
   join, `game_rules_changed` on a change), one store a connection. A rule not received is unknown, never a default.
2. **keepInventory on:** the line says where and how and `you kept your things`; no loss, no fetch advice. The
   waypoint is still kept. `!recover` refuses plainly (`you kept your things when you died (the world keeps
   inventories), so there is nothing to fetch`), on or off, by the rule at that death. The bot's own `deathReturn`
   (decision 0101) never walks back: with it on the job goes on from the respawn. Unknown: today's words.
3. **A fall's spot is where they landed.** A spot from the last position over ground the bot's world knows is that
   ground. Over ground it does not know, a fall (or a player seen moving down) is said as `on the ground below X Y Z`
   and the overworld waypoint keeps x and z only, so `!goto` walks to that column's ground. The game's death point
   upgrades it as before.
4. **The 5-minute fallback never risks the public chat.** With no sign of the respawn, a player the locator bar shows
   waits on for it (the bar shows a respawn at any distance); one it cannot see gets the line as a whisper alone, which
   is dropped if refused. A far respawn signal was looked for and not changed: the respawn of a player far from the
   bot shows as `player_location` with coordinates and the bar's `visible: true` (DR1's raw packets, a respawn out of
   the bot's entity range, 1.2 s after the message), which the notice already took; the late line on the Realm was a
   player who had not respawned.

**Measured** (BDS 1.26.60, its flat world at y -60, a member test player and a guest; the rule found on at the join,
set off for the deaths, on again for the last one; 2 runs of 7 cases):

- keepinventory off, a `/kill` 400 blocks from the bot: `you died at 460 -60 40 in the overworld. Your things lie
  there and vanish ...` as before, 3.2 s after the server's event.
- keepinventory on, the same: `<name>, you died at 460 -60 10 in the overworld; you kept your things`, the waypoint at
  the spot; the member respawned 2.1 s after the death and had the whisper 1.2 s after the respawn. `!recover` from the
  member, with the recover setting off and on: `you kept your things when you died (the world keeps inventories), so
  there is nothing to fetch`.
- A fall from 60 blocks up 100 blocks from the bot, over ground it had loaded: the spot was the ground, 0 blocks off.
- A fall from 60 up 400 blocks off, a column the bot had not loaded: `you died in the overworld (fell), on the ground
  below 460 -60 40, where I last saw you`, the waypoint `460 ? 40`, x and z 0 blocks off, on the map screen at its
  column (the first run found the map dropped a waypoint with no height; it now takes one).
- The near fall, the far kill and the Nether kill kept their spots (0 blocks off); the guest got no line.

**Consequences.**

- On a world that keeps inventories the line is short and true, and nothing sends the bot after things that are not
  there.
- A waypoint of x and z only has no height until the game's point arrives or the bot loads that column; `!recover`
  on it asks for a `!goto` first.
- A refused alone whisper still pauses whispers for a minute, as any refused `/tell` does.
- Not measured: the Realm; the late whisper to a player still dead is unit-tested only (the e2e's far respawn case
  was dropped).

## Addendum (2026-12-09): the away note on a world that keeps inventories (Track RF6)

The bot's own death left the away note `It respawns by itself; what it carried lies at the spot for 5 minutes` on a world that keeps
inventories. Decided: the `life.died` event carries `kept` (the keepInventory game rule as the server last said it,
read at the death, absent when unknown), and the note says `It respawns by itself with its things (the world keeps
inventories): nothing lies at the spot` when it is true; unknown keeps today's words. Measured: unit
(wire.test.ts, fails on the base source). Details in [../away.md](../away.md).
