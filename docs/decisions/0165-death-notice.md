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
