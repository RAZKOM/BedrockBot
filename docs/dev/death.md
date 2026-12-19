# The death notice: how it works

When an owner or a member dies, the bot finds the spot, keeps it as the waypoint `<name>_death` and whispers one line
to them. What the player sees is in the user guide, [../death.md](../death.md). The decision, with its measurements:
[0165](../decisions/0165-death-notice.md). It uses the roles of [0155](../decisions/0155-roles-and-panel-sign-in.md),
the chat levels of [0151](../decisions/0151-message-levels-and-channels.md) and the per-dimension waypoint names of
[0041](../decisions/0041-dimensions-portals-nether-safety.md).

| File | What it holds |
|---|---|
| `bot/src/tasks/death-notice.ts` | everything: the parsers (`parseDeathText`, `deathPointOf`, `causeOf`), the lines (`deathLine`, `deathFoundLine`), `DeathNotice` (the sources, the wait, the upgrade, the waypoint, holding the line until the respawn) and `registerDeathNotice` (the afk task's wiring) |
| `bot/src/tasks/process/locator.ts` | `PlayerLocator.lastSeen(name)`: the last locator position of a player in any dimension, with the dimension (`find` stays the overworld's, for `!come`) and `falling` when the position before it, within 3 s, was higher |
| `bot/src/world/game-rules.ts` | `GameRules` and `gameRulesOf(conn)`: the world's game rules as the server sends them (`start_game.gamerules`, `game_rules_changed`); `keepsInventory(conn)`: `keepInventory`, undefined until the server said it |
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
default). The bot's own death is left to `tasks/respawn.ts` and its `death` waypoint, and what the bot does after it
to `tasks/after-death.ts` ("The bot's own death" below).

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

**A fall's spot.** The last position of a fall far from the bot is often its top: the locator bar was not updated on
the way down (seen on the Realm: the spot said y 150 for a fall that ended on the ground). So a spot from the last
position (`lastSpot`) is checked against the bot's world (`groundBelow`: down from the feet to the first solid block or
liquid, in the bot's dimension; undefined as soon as a block on the way is not loaded):

- **ground known below the feet:** the spot is that ground (`stats.ground`), for any cause: what dropped fell there too;
- **ground not known, and a fall** (`isFall`: `death.fell.*`, `death.attack.fall`) **or a player the bar saw moving
  down** (`lastSeen().falling`): the spot is `below` (`stats.below`). The line says `in the overworld (fell), on the
  ground below X Y Z, where I last saw you`; in the overworld the waypoint keeps x and z only (`y: null`, so `!goto`
  walks to that column's ground, `waypointPosOf`); in the Nether and the End it keeps the y (x and z alone could send a
  walk onto the Nether's roof). The map screen draws such a waypoint at its column (`asWaypoints` and the map schema
  take `y: null`; its label then has no height). The game's death point upgrades it as any spot from the last position;
- **else** the last position as it is.

`!recover` on a waypoint of x and z only takes the ground from the bot's world when it has that column, else refuses
with `recoverColumnLine` (`!goto <wp>` first).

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
| below a fall | `<name>, you died in the overworld (fell), on the ground below X Y Z, where I last saw you. Your things lie there ...` |
| keepInventory on | where and how, then `; you kept your things`: `<name>, you died at X Y Z in the overworld (fell); you kept your things`, `<name>, you fell out of the world near X Z in the overworld; you kept your things`, `<name>, you died (fell) too far away for me to see where; you kept your things`. No loss, no fetch advice; the waypoint is kept |

**Kept things.** The world's `keepInventory` is read as the server sends it (`world/game-rules.ts`: `start_game`'s
`gamerules` at the join, `game_rules_changed` when an operator changes it; BDS 1.26.60 also sends the whole list once
after the join). The notice reads it when the spot is resolved and keeps it on the record (`DeathNoticeRecord.kept`);
`!recover` asks that record first, then the rule now. Unknown (not received): today's words. The found line
(`deathFoundLine`) with it on ends `The waypoint <wp> marks it` instead of the `!goto` advice.

**It waits for the respawn.** The server refuses a `/tell` to a dead player (the route then sends the text to the
public chat and pauses whispers, `chat.ts onWhisperRefused`), so the line is held until a sign of life since the
message: `add_player` of that player, a `player_location` with coordinates, or the locator bar showing them again
(`visible: true` on their handle). Then it waits `DEATH_ALIVE_GRACE_MS` (1 s) more: after a death in another dimension
the respawn's `add_player` reached the bot about 100 ms before the player was back in the world, and a `/tell` then
got `commands.generic.noTargetMatch`. With no sign after `DEATH_TELL_WAIT_MS` (5 minutes) the player is most likely
still on the death screen, so nothing risks the public chat:

- **the locator bar shows them** (a group handle of theirs): the line waits on, with no limit, for the respawn
  (`stats.waitedOn`); the bar shows a respawn at any distance;
- **it does not** (the bar is off, or the player never had a handle): the line is whispered alone (`DEATH_ALONE_TAG`,
  `to: 'asker'`: a whisper or nothing, tracked without its text, so a refusal is logged and never resent;
  `stats.sentUnseen`). A refusal still pauses whispers for a minute, as any refused `/tell` does.

A player who leaves (`player_list` remove) before the line goes gets nothing. A better spot that comes while the line
is held rewrites it. The event `life.playerdied` (the owner's note) goes at once, not held; for a spot below a fall its
cause reads `fell, on the ground below`.

**Why its registry row is early.** Several modules wrap `chat.say` to watch replies (the kit, mending, `!do`, the test
bench, the queue). The notice binds `chat.say` before they do, so its line is never taken for a reply to a command.

## Who

`chat.roleOf({ kind: 'player', name, xuid })`, the xuid from `player_list`'s `xbox_user_id`: owners (by name or xuid)
and members; a guest's death is counted (`stats.ignored`) and nothing else. `deathNotice` off: nothing.

## Tests

- `bot/test/unit/tasks/death-notice.test.ts`: each fixture case replayed with fake timers (the source, within 1 block
  of the server's position, one line, one event); the exact lines; the source order and the upgrade; held until the
  respawn, the grace, the 5 minutes (waiting on when the bar shows the player, whispered alone when it does not), a
  player who left; the dimensions and one waypoint a player; the roles; the game rules (`start_game`, a change, a new
  session); each line with keepInventory on, off and unknown; a fall's spot (`groundBelow`, the ground known, below,
  moving down, the Nether, the fixture fall seen from afar); the afk task's wiring (a `/tell` command request, `!goto`
  from the overworld to a Nether death, the alone whisper refused and never in the public chat, keepInventory from
  `game_rules_changed` and `!recover`'s refusal).
- `bot/test/unit/tasks/recover-player.test.ts`: the refusals for kept things and for a waypoint of x and z only.
- `bot/test/unit/skills/obtain-wear.test.ts`, `bot/test/unit/chat/kit-setbacks.test.ts`: `deathReturn` with
  keepInventory on (no walk back; the job goes on, or ends without the walk-back advice).
- `bot/test/e2e/hard-death-notice.test.ts` (bds-hard): keepinventory off: a member dies near the bot (a 40-block fall),
  400 blocks away (`/kill` after `/tp`) and in the Nether (`/kill` on the bedrock roof), falls 60 blocks 100 and 400
  blocks away, and a guest dies; keepinventory on: a far death and `!recover`. It checks the line, the whisper the
  member's client gets, the waypoint against the truth pack's `playerDie` position (within 1 block), the map, the spot
  before the respawn, and prints a timeline of the signs of life and the `/tell` outcomes. keepinventory is set back
  as the bot found it at the join.

## Fetching: `!recover`

`!recover [name]` sends the bot to the `<name>_death` spot to pick the things up and hand them back. What the player
sees: [../death.md](../death.md) "Fetching your things". The decision: [0165](../decisions/0165-death-notice.md)
"Addendum: fetching". Behind `recover` (off) and, for the op way, `recoverTeleport` (off).

| File | What it holds |
|---|---|
| `bot/src/tasks/recover-player.ts` | everything of the command: `recoverCheck` (the first line and the refusals), `lavaShare`, `DropWatch` (the stacks seen falling), `teleportDrops` (the op way), `RecoverJob` and its `FetchAnchor`, `recoverEndWords` and `recoverResult` (the end line, decision 0150), `registerRecoverCommands` (the afk task's wiring) |
| `bot/src/skills/items/recovered.ts` | `RecoveredMarks` (whose each stack is, by slot and item identity) and the checks for the rest of the bot: `recoveredSlots`, `recoveredWorn`, `slotsWithoutRecovered` |
| `bot/src/skills/items/death-return.ts` | `dropsLost` (the void: gone; lava and fire: partly) and `dropClockMs` (the despawn clock), shared with the bot's own `deathReturn` |
| `bot/src/chat/commands-kit.ts` | the kit's planner counts `slotsWithoutRecovered`; the walk-back line of `deathReturn` says when lava or fire burned some |
| `bot/src/tasks/registry.ts`, `chat/roles.ts`, `config/settings.ts`, `chat/help.ts` | one row each (the command after `!mending`, a member's command, the two settings in the deaths group) |

### The check

Before anything moves, `recoverCheck` gives one line or a refusal:

- **Kept, first of all:** with keepInventory on at that death (`DeathNoticeRecord.kept`, else the rule now) and nothing
  of theirs carried, `recoverKeptLine`, whether `recover` is on or off.
- **Refused:** the void (the cause, or a spot under the world's floor: y < -64 in the overworld, < 0 elsewhere), the
  End (the spot or the bot there), and a lava lake: `lavaShare` reads the 7 x 7 cells at the feet and one below from the
  bot's world (only in the bot's dimension, at least 20 known), and 60 % lava or more (`LAVA_LAKE_SHARE`) is a lake.
  A death beside a small pool goes: what was thrown clear lies there (3 of 7 stacks in the measured pool).
- **The line:** where, how far (in the same dimension) or `through the portal`, the cause in words, what is likely lost
  (the death notice's words), the stacks seen falling, and `I am an operator ...` for the op way. Never a time.
- **Who:** the command is a member's (`COMMAND_ROLES`); a member only for their own name, an owner for anyone's.

### The stacks seen falling

`DropWatch` keeps the last 30 s of `add_item_entity` packets and, at each death message of another player, the item
actors of the 500 ms before and `DROPS_SEEN_MS` (3 s) after (they came 224 ms after the message), with the bot's
dimension and place. `seen(name, spot)` counts those within `RECOVER_RADIUS` (8) of the spot; undefined when the bot
was in another dimension or more than `DROPS_SEEN_RANGE` (64) from the spot, or the death was not this one (5 s off
the waypoint's time). That number is what the end line counts against and the room asked for; unseen, the end line
counts against what lay there and the room is `RECOVER_ROOM_UNSEEN` (9) slots.

### The job

One user process, `fetch` (`FetchAnchor`), stays on the stack while the job runs: the queue, the panel and `!stop`
see it, and its outcome is the job's (`recoverResult`). Each step is its own user process on top of it, one at a time:
the unload at home (`HomeJobProcess`), the portal (`PortalProcess`), the walk (`pve.walk`: the auto-flight takes a long
trip), the pick-up (`RecoverProcess` with `skills.collect(..., { hard: true })`, the radius `RECOVER_SEARCH`: the 8
and 2 more for a waypoint a block off the body; the walk in is skipped within 4 of the spot, and a failed one within
`RECOVER_CLOSE_ENOUGH` still picks up, since the pick-up walks to each stack itself: a spot in lava has no cell within 2
to stand on), the walk to the player
(`pve.come`) or home, and the park into a chest (`WorkProcess` over `logistics.park`). The anchor stands back while a
step runs (`wants()` is false) and holds the bot between steps.

- **Stops.** `!stop` and `!recover stop` stop the anchor (by the owner: `cancelled`) and every user process the job
  started; the bot's death stops it with the death's result. A change of dimension drops every user process but the
  portal trip (decision 0041), so a `dropped` stop during the portal step puts a new anchor back; the dropped one ends
  `cancelled` by a newer command, which the queue skips.
- **Picked up.** After the pick-up the item actors still within `RECOVER_SEARCH` + 2 of the spot are the ones left;
  the rest are `got`.
- **Back to the overworld** first when the things were in the Nether (home and most players are there).
- **The hand-back.** The player online and in reach (`pve.playerFeet`, then `pve.come`): the bot looks over their head
  and drops each marked stack with the keeper's `drop`, only that slot and only the player's count. For
  `HAND_RECHECK_MS` (3 s) after the drops the marks capture again: a stack the player did not take within its pick-up
  delay lands back at the bot, is marked theirs again and handed over once more; what still comes back is named
  (`n stacks came back to me`, partial). Otherwise home and `logistics.park` on the marked slots, the chests named in
  the end line. No home, a failed walk, full chests or a stop: the bot keeps them and the end line says
  `!recover <name> hands them over`; that `!recover` (same death) skips the trip and only hands back.
- **The end line** (`recoverEndWords`): `<got> of <seen or there> stacks back` (more lying there than it saw fall
  counts as what fell: something else dropped nearby), then what is short: burned (lava, fire), destroyed by the
  cactus, `were gone before I came` (someone near it took them, or they vanished: the clock ran), `left there`
  (inventory full, out of reach); where they went; the notes. Nothing there: `nothing left there: ...`. The result:
  nothing back is failed; short, not handed back or ended early is partial; else done.

### The marks

`RecoveredMarks` (registered on `world.inventory`) watches the 41 slots (36 main, the 4 worn, the offhand) on every
inventory change. While `capture(owner)` runs (the pick-up, the teleport), whatever is new to the inventory is that
owner's; afterwards a stack's mark follows it:

- **a move**: a slot loses marked items and another gains the same identity (`itemPrint`: name, metadata, wear,
  enchantments, an anvil name, a rocket's flight), in one update or two up to `MOVE_GRACE_MS` (3 s) apart;
- **a merge** onto the bot's own stack: only the player's count is marked, and the bot's own part leaves first;
- **gone**: marked items that show up nowhere in 3 s (handed over, parked, dropped, eaten) lose the mark.

The rest of the bot asks `recoveredSlots(inv)`, `recoveredWorn(inv)` or `slotsWithoutRecovered(inv)`. The kit's
planner does. The keeper's junk and hotbar rules, the armour pass, the elytra spares, the mending pieces, the unloader
and the food count each take a one-line call in their own files; until those land, the armour pass may put a player's
piece on, and the hand-back leaves a worn piece on and names it in the end line.

### The op way

With `recoverTeleport` on, the bot op'd (the operator check of `!test`) and the spot in the bot's dimension,
`teleportDrops` sends, in order: `tickingarea remove bbrecover` (one left by a crash), `tickingarea add circle X Y Z 1
bbrecover`, `testfor @e[type=item,x,y,z,r=8]` every 250 ms until the spot has loaded (5 s at most), `tp <that> @s`,
and in a `finally` `tickingarea remove bbrecover`, whatever happened: a refusal, an error, a stop. It touches no other
area (a world may hold build areas) and never sends `/clear` or `/kill`. The items land on the bot; it waits up to 4 s
for the pick-ups. A refusal or a bot without op falls back to the trip, said in the end line.

### The despawn clock

Items vanish 300 s after they fall, but the clock only runs while their chunk ticks (a player within the server's tick
distance): with nobody near, or a player 250 blocks off, they lay over 7 minutes and were gone 297 s after one came.
`!recover` therefore never says how long is left; when it finds nothing it says so. The bot's own `deathReturn` uses
the same rule (`dropClockMs`): a respawn beyond `DROP_ACTIVE_RANGE` (128) counts only the walk's last 128 blocks.

### Tests

- `bot/test/unit/tasks/recover-player.test.ts`: the check (the line, each refusal, the lava share), every end line and
  its result, `DropWatch` (the radius, too far, another dimension), the op way's commands and its cleanup on each path
  (found, nothing there, refused, `/tp` refused, stopped, an error), the job over a fake host (room, the radius 8 given
  to the pick-up, the hand-back to the player or a chest, no home, a failed walk, a stop, the Nether and the dropped
  anchor, the op way and its fallback, a hand-back only) and the command's refusals on the afk task.
- `bot/test/unit/skills/recovered-marks.test.ts`: the capture, moves in one and two updates, a split and a swap, the
  armour swap, a merge and what leaves, the identity, release, the checks.
- `bot/test/unit/skills/obtain-wear.test.ts`: `dropsLost`, `dropClockMs` and the far respawn.
- `bot/test/e2e/hard-recover.test.ts` (bds-hard): a member's fall 40 blocks off (handed back), the same offline (a chest
  at home), a lava death (partly), the void (refused), the op way from far away, `!stop` mid-trip.

## The bot's own death

Track RF36 (user guide: [../survival.md](../survival.md) "After a respawn"). On the Realm (RC36, keepInventory off for
the check) the bot respawned by home with nothing and the food chore started a hunt at once, bare-handed, 110 blocks off
for 2 minutes; the trip home it cut short ended there, and the vault's re-kit judged `I carry no ender chest and know
none near` from where the hunt had ended, with no retry. Its own drops lay unpicked: 64 rockets 3 to 6 blocks from the
spot for 4 minutes at home, and 11 stacks 2.5 to 6 blocks off while it stood 6 blocks from them for 30 s.

| File | What it holds |
|---|---|
| `bot/src/tasks/after-death.ts` | `AfterDeath` (the snapshot, the judgement, the hold, `ownDrop`, `settle`), `DropSweep` (the `drops` process), `deathLost`, `AFTER_DEATH_HOLD_MS` 6 min, `DEATH_SWEEP_NEAR` 32, `OWN_DROPS_MS` 30 min, `SWEEP_TRIES` 3, `SWEEP_TICKS` 600; `setAfterDeath` / `afterDeathOf` by task |
| `bot/src/tasks/respawn.ts` | `afterHooks(fn)`: told when a respawn's hooks are over (all ran, or a new death or a disconnect aborted them), also with no hook |
| `bot/src/tasks/process/manager.ts` | `own(why, lets)`: a trip's hold of the chores that lets the named ones run |
| `bot/src/tasks/registry.ts` | the wiring, right after the trip home's hook |
| `bot/src/chat/commands-vault.ts` | the re-kit hook (it waits for the sweep, judges the ender chest from home and the respawn point too, `rekitPlan`) |

- **What it carried**: a rolling snapshot of the main inventory, the armour and the offhand on every inventory change
  while alive; at the death the inventory before the server's clear (`deathSnapshot`): the clear comes slot by slot,
  partly or wholly before the death event, so the states that began within `CLEAR_BURST_MS` (1 s) of it and hold no
  more than the one before are stepped back over. Own drops match by name, wear and enchantments, else by name
  (a drop's wear may be read from its NBT where the slot's came from its data value).
- **Lost**: keepInventory off (the game rule as the server sent it) and the snapshot held something; not known (no game
  rules read): the respawned inventory holds fewer stacks than the snapshot.
- **The hold**: from the respawn of such a death, `ProcessManager.own('after my death: ...', ['drops'])` holds every
  chore but `drops`; the walk home (`home`, PRIORITY.home) is no chore and runs, and a user's command runs as ever. It
  ends when the respawn's hooks are over (the trip home's, then the vault's re-kit, which ends after the re-kit ran or
  said why not), at a new death, or after `AFTER_DEATH_HOLD_MS`.
- **The sweep**: `drops` (auto, PRIORITY.chore + 2: above the walk home and every chore, below a user's command, held
  by the brake, `!stop`'s quiet and any other trip's hold) wants the body while the death is recent, its drops are not
  lost to the void (`dropsLost`), the bot is in the death's dimension within `DEATH_SWEEP_NEAR` of the spot, item actors
  of the kinds the snapshot held (any kind when it held none) lie within `DEATH_COLLECT_RADIUS` (8) of the spot (those
  seen are not despawned; a chunk with nobody near does not age them) and fewer than `SWEEP_TRIES` rounds ran. A round is
  the collect from the spot (radius 8, `SWEEP_TICKS`, plain walks: an item no near way reaches is given up on and kept
  in `missed`); a full inventory ends the rounds.
- **Own drops**: `ownDrop(item)` takes a pickup of one of the snapshot's stacks (name, wear, enchantments) off the list
  and says it is the bot's own: the loot marks (skills/inventory/owned.ts) never count it as mob loot.
- **The list** (Track RF39): every pickup is crossed off (`ownDrop` from `LootMarks.picked`, before its mob-gear check:
  gear the junk rule never judges, an enchanted crossbow or a pickaxe, is crossed off too), the same identity first,
  then the same name, by count over as many of the list's stacks as the pickup holds. A sweep round's gains that no
  pickup event crossed off (`OwnDeath.crossed` by name, before and after the round) are crossed off at its end
  (`crossOff`: the identities carried now first). A round that leaves none within 8 of the spot ends the list
  (`endList`, `OwnDeath.ended`): nothing picked up after it is of the death's drops (a stack of its own that lay
  farther than 8 from the spot and is picked up later is judged as loot then: plain mob gear the junk rule may throw). On the Realm (RC37) the sweep took
  the bot's own enchanted crossbow back with no crossing off (the loot marks skipped enchanted gear before asking), and
  a plain crossbow off an armour stand 2.9 min later matched its entry by name: `crossbow of mine (my death's drops)`.
- **Where they lie** (Track RF39): once the respawn's hooks are over (or the hold's time ran out), drops still on the
  list that the sweep cannot reach (farther than `DEATH_SWEEP_NEAR`, or in another dimension; never the void's) are said
  once a death at the quiet level, topic `death` (`dropsWhereLine`): `my things lie at x y z (88 off) for about 4 min
  more: !goto death fetches them`. The time left counts from the death when the respawn point and the bot are within
  `DROP_ACTIVE_RANGE` of the spot (the despawn clock ran all along, skills/items/death-return.ts); else `for 5 min once
  I am near`. `!goto death` (the automatic `death` waypoint, waypoints/auto.ts) is offered for an overworld death only:
  the waypoint has no dimension prefix. A walk there brings the bot within the sweep's reach.
- **The re-kit** (chat/commands-vault.ts, decision 0176 addendum): after such a death it waits for the sweep (`settle`,
  up to 2 minutes), then `rekitPlan`: a bare bot takes the whole emergency box; one that got part of its things back
  takes only the parts it had and lacks (an armour part neither worn nor carried, a tool part not carried, food when it
  carries none); everything back: `I still have my gear`. The ender chest is judged from the body, from home and from
  the respawn point (`EnderSessionOptions.from`); one found only from home or the respawn point is walked to (the trip
  home, or a near walk) and judged again. A re-kit that still cannot run is said once in chat when the vault holds an
  emergency box (`vault: no re-kit after my death: ...`), else logged.

### Tests

- `bot/test/unit/rf36.test.ts`: the hold with `lets` (the food chore and the bow kit wait, the walk home and the drops
  run, a second trip holds the drops), `afterHooks` with and without hooks, the snapshot before the clear, the hold's
  three ends, keepInventory on and unknown, the sweep near and far and its origin, `ownDrop`, the ender chest from home,
  `rekitPlan`.
- `bot/test/unit/rf39.test.ts` (Track RF39): the Realm's case (its own enchanted crossbow swept, a mob's plain one
  picked up after: loot), crossing off by identity, name and count, a sweep with no pickup events crossed off by its
  gains with stacks still lying, the line once after the hooks (not near, not for the void, the Nether's words),
  `dropsWhereLine`, `!goto death` walking to the waypoint's block.
- `bot/test/e2e/home-after-death.test.ts` (bds-home): killed 90 blocks from home with the spawn point 30 off and cows
  by it: home and the re-kit first, no hunt before the re-kit's line; killed 25 off with the spawn point 6 from the
  spot: every stack of its own back; `!unload` with a diamond sword and crossbows at home stores its own iron sword and
  worn crossbow.
