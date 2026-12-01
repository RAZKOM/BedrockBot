# The death notice: how it works

When an owner or a member dies, the bot finds the spot, keeps it as the waypoint `<name>_death` and whispers one line
to them. What the player sees is in the user guide, [../death.md](../death.md). The decision, with its measurements:
[0165](../decisions/0165-death-notice.md). It uses the roles of [0155](../decisions/0155-roles-and-panel-sign-in.md),
the chat levels of [0151](../decisions/0151-message-levels-and-channels.md) and the per-dimension waypoint names of
[0041](../decisions/0041-dimensions-portals-nether-safety.md).

| File | What it holds |
|---|---|
| `bot/src/tasks/death-notice.ts` | everything: the parsers (`parseDeathText`, `deathPointOf`, `causeOf`), the lines (`deathLine`, `deathFoundLine`), `DeathNotice` (the sources, the wait, the upgrade, the waypoint, holding the line until the respawn) and `registerDeathNotice` (the afk task's wiring) |
| `bot/src/tasks/process/locator.ts` | `PlayerLocator.lastSeen(name)`: the last locator position of a player in any dimension, with the dimension (`find` stays the overworld's, for `!come`) |
| `bot/src/waypoints/store.ts` | the optional `note` of a waypoint (the cause) and `set(..., { at })` (the time of the death, not of an upgrade) |
| `bot/src/chat/commands-nav.ts` | `!wp <name>` shows the note; `!goto <name>` also finds `nether_` and `end_` names from the overworld and says which dimension to go to first |
| `bot/src/events/registry.ts`, `health/panel/notes.ts` | the event `life.playerdied` (an alert: a note on Discord and in the panel, a row in Activity) |
| `bot/src/tasks/registry.ts` | one row, right after the nav commands (see "The line" for why there) |
| `bot/test/unit/fixtures/death-packets-1.26.60.json` | the raw packets of seven deaths seen by a bot on BDS 1.26.60 (generic, fall, lava, void, mob, far, Nether), each with the server's own death position |

## The trigger

The game's death message: a `text` packet of type `translation` whose `message` starts with `death.`, the player's
name the first parameter and the killer (`%entity.husk.name`) the second when there is one:

```
{ type: 'translation', message: 'death.fell.accident.generic', parameters: ['Steve'] }
{ type: 'translation', message: 'death.attack.mob', parameters: ['Steve', '%entity.husk.name'] }
```

It reaches every player at any distance and in any dimension while the gamerule `showdeathmessages` is on (the
default). The bot's own death is left to `tasks/respawn.ts` and its `death` waypoint.

## The spot, best source first

1. **The game's death point.** A player's metadata holds `player_last_death_position` (a `vec3i`, the block **above**
   the feet: the feet are `y - 1`) and `player_last_death_dimension` (0, 1, 2). It comes in `set_entity_data`, only the
   changed keys, 0 to 60 ms after the message when the player is in the bot's entity range (about 75 blocks), and in
   every `add_player` of that player afterwards (the respawn near the bot, the next time they come into range).
2. **The last position before the message.** The tracked entity when the player is near; else the locator bar.
   `locator_bar` `add` names the player (`actor_unique_id`) and its `group_handle`; `update`s carry only the handle, so
   updates are mapped by handle (a handle seen for two players is ignored). In the Nether and the End the bar is the
   only source: `player_location` is `type_hide` there, while `locator_bar` still gives the position with
   `dimension_id` 1 or 2 (and `visible: false`). The y is the eye: feet = y - 1.62.
3. No third source: an op fallback (`/execute ... run tp` or the truth of a script) was left out; the locator bar
   already gives the dimension, and a bot that is not op'd must work the same (decision 0165).

The notice waits `DEATH_POINT_WAIT_MS` (1.5 s) for the death point; a changed point up to 1 s **before** the message
counts too (the two can come in either order). Without it the spot is the last position snapshotted at the message.
A death point that comes later (the respawn near the bot, up to 6 h after) **upgrades** a spot that was not a point:
the waypoint moves; a line goes out only when there was no spot at all before (`deathFoundLine`). A point-spot is
final.

## The waypoint

`<slug>_death`, the player's name in lower case with any run of other characters than letters, digits, `_` and `-` made one `_`, cut to 19
characters; `nether_` or `end_` before it for those dimensions (`dimWaypointName`). One a player: the names of the
other dimensions are deleted when it is set. It is `auto`, its `note` is the cause in words (`fell`, `lava`, `killed by
a husk`) and its `at` the time of the death. The map reads it like every waypoint (`task.status().nav.waypoints`).

## The line

One line at the quiet level, topic `death` (`DEATH_TAG`), said in a chat scope of that player, so it is whispered while
`replyTo` is `whisper`. The forms (`deathLine`):

| Case | Line |
|---|---|
| a spot | `<name>, you died at X Y Z in the overworld (<cause>). Your things lie there and vanish 5 minutes after someone comes near. !goto <wp> sends me there` |
| Nether | ends `!nether, then !goto <wp>, sends me there` |
| End | ends `the waypoint <wp> marks it` |
| lava, fire, cactus | the middle says what is likely lost (`Lava burns what falls in it: only what landed beside it may be left.`) |
| the void | `<name>, you fell out of the world near X Z in ...: the void destroys everything that falls in, so nothing is left to fetch` |
| no spot | `<name>, you died (<cause>) too far away for me to see where. When you come near me I learn the spot (!wp <wp>)` |

**It waits for the respawn.** The server refuses a `/tell` to a dead player (the route then sends the text to the
public chat and pauses whispers, `chat.ts onWhisperRefused`), so the line is held until a sign of life since the
message: `add_player` of that player, a `player_location` with coordinates, or the locator bar showing them again
(`visible: true` on their handle). Then it waits `DEATH_ALIVE_GRACE_MS` (1 s) more: after a death in another dimension
the respawn's `add_player` reached the bot about 100 ms before the player was back in the world, and a `/tell` then
got `commands.generic.noTargetMatch`. With no sign at all it goes after `DEATH_TELL_WAIT_MS` (5 minutes); a player who
leaves (`player_list` remove) before that gets nothing. A better spot that comes while the line is held rewrites it.
The event `life.playerdied` (the owner's note) goes at once, not held.

**Why its registry row is early.** Several modules wrap `chat.say` to watch replies (the kit, mending, `!do`, the test
bench, the queue). The notice binds `chat.say` before they do, so its line is never taken for a reply to a command.

## Who

`chat.roleOf({ kind: 'player', name, xuid })`, the xuid from `player_list`'s `xbox_user_id`: owners (by name or xuid)
and members; a guest's death is counted (`stats.ignored`) and nothing else. `deathNotice` off: nothing.

## Tests

- `bot/test/unit/tasks/death-notice.test.ts`: each fixture case replayed with fake timers (the source, within 1 block
  of the server's position, one line, one event); the exact lines; the source order and the upgrade; held until the
  respawn, the grace, the 5 minutes, a player who left; the dimensions and one waypoint a player; the roles; the afk
  task's wiring (a `/tell` command request, `!goto` from the overworld to a Nether death).
- `bot/test/e2e/hard-death-notice.test.ts` (bds-hard): a member dies near the bot (a 40-block fall), 400 blocks away
  (`/kill` after `/tp`) and in the Nether (`/kill` on the bedrock roof), and a guest dies; it checks the line, the
  whisper the member's client gets, the waypoint against the truth pack's `playerDie` position (within 1 block), the
  map, and prints a timeline of the signs of life and the `/tell` outcomes.
