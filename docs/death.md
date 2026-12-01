# When you die: where, how, and the waypoint

When an owner or a member of the bot dies, the bot tells them where and how, in one whispered line, and keeps the
spot as a waypoint. It works at any distance and in the Nether. Your things wait at that spot, so you, or the bot, can
go back for them: `!recover` sends the bot to fetch them and bring them back to you ("Fetching your things").

How it works inside: [dev/death.md](dev/death.md); the decision: [0165](decisions/0165-death-notice.md).

## What you see

A whisper from the bot, about a second after you respawn (the game refuses a whisper to a player who is dead, so the
bot waits for you to respawn, however long you stay on the death screen):

```
Steve, you died at 120 64 -30 in the overworld (fell). Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there
```

In a world that keeps inventories (`/gamerule keepinventory true`) nothing lies there, so the line says only where and
how:

```
Steve, you died at 120 64 -30 in the overworld (fell); you kept your things
```

The waypoint is kept all the same, in case you want to go back.

- **Where**: the block you died on, and the dimension.
- **How**, in a few words: `fell`, `lava`, `drowned`, `killed by a zombie`, `blown up by a creeper`. A `/kill` or a
  death the game names only as "died" gives no words.
- **What is likely lost**:
  - Lava burns what falls in it, so only what landed beside it may be left.
  - Fire and cactus may have destroyed some of it.
  - The void destroys everything. Then the line says `nothing is left to fetch` and gives no `!goto`.
- **What you can do now**: `!goto steve_death` sends the bot there. For a death in the Nether it says
  `!nether, then !goto steve_death`.

The owner also gets it on Discord and in the panel: a note `Steve died` and a row in Activity.

## The waypoint

Each owner and member has one: `<name>_death` (`steve_death`), in lower case.

- In the Nether it is `nether_steve_death` and in the End `end_steve_death`. In that dimension, `!goto steve_death` finds it.
- Only your last death is kept: a new death replaces the old waypoint, in whatever dimension.
- `!wp steve_death` shows where, how and when: `waypoint steve_death (auto): 120 64 -30 (fell), set 2026-12-01T12:00:00.000Z`.
- It shows on the panel's map like any waypoint.
- `!wp del steve_death` removes it.

## How long your things wait

Things you drop vanish 5 minutes after they fall, but that clock only runs while a player is near enough for the spot
to be active. So when you respawn far away and nobody else is near, they wait until someone comes. Then the 5
minutes start. If you or someone else stays near the spot, 5 minutes is all they have.

## Fetching your things: `!recover`

The bot can go to the spot, pick up what lies there and bring it back to you. It is off until the owner turns it on:
`!set recover on`.

- `!recover` sends it for your own things. An owner can send it for anyone's: `!recover Steve`.
- `!recover status` says what it is doing and whose things it carries. `!recover stop` (or `!stop`) stops it.

**First, before it moves**, one line says where, how far and what is likely lost:

```
fetching Steve's things: 120 64 -30 in the overworld, 124 blocks away (fell). I saw 7 stacks fall.
```

It counts the stacks only when it was near enough to see them fall; it never says how long they will last (see "How
long your things wait").

**Then:**

1. **Room.** When it lacks free slots for what fell (9 when it did not see), it unloads at home first, as it does for
   itself.
2. **The way.** It walks, flies for a long trip, and goes through the portal it knows for a death in the Nether.
3. **The pick-up.** Everything within 8 blocks of the spot (it looks 2 blocks further, in case the spot it was told is
   a block off where you fell).
4. **Back to you.** If you are online and it can get to you, it walks up and drops the things towards you. Otherwise it
   walks home and puts them in a chest there, and says which chest. A stack you do not pick up in time lands back at
   the bot: it walks up and drops it again, and the end line names any that still came back.

**The last line** counts what came back against what it saw fall, or what lay there when it came:

```
Steve's things: 7 of 7 stacks back; handed to Steve
Steve's things: 3 of 7 stacks back (4 burned in the lava); handed to Steve
Steve's things: 5 of 5 stacks back; put in chest 3 -60 -2 at home: Steve is not online
Steve's things: nothing left there: someone near it took them, or they vanished
```

The queue and the panel show it as done, partly done (some burned, some were gone, some could not be handed back),
failed (nothing came back) or stopped.

**While it carries them, they stay yours.** The bot marks each stack it picks up as yours, and the mark follows the
stack when the bot moves it in its inventory. Its kit does not count your things as its own. The bot's other habits
(dropping junk, putting on better armour, swapping in a better elytra, mending, unloading at home) are being taught to
leave them alone too; until then it may still put on your armour while it carries it, and the last line says so.

**The quick way, for an operator.** With `!set recoverTeleport on` and the bot op'd (cheats on), it brings the things
to itself with the game's commands instead of going there: a ticking area loads the spot, `/tp` moves the items, and
the area is removed again, also when it fails or is stopped. It never clears or kills anything, and touches no other
ticking area. It cannot bring back what burned or fell into the void. When the bot is not op'd, it goes there.

**What it refuses**, plainly:

- **Nothing dropped**: in a world that keeps inventories you kept your things, so there is nothing to fetch (whether
  `recover` is on or off).
- **The void**: nothing is left.
- **The End**: most of it is the void, and the bot does not go there.
- **A lava lake**: what fell in burned, and it does not walk into lava. A death beside a small pool is fetched: what
  was thrown clear is often still there.
- **Someone else's things**, for a member: a member sends it only for their own.

### When `!recover` does not work

| You see | Why, and what to do |
|---|---|
| `you kept your things when you died (the world keeps inventories), so there is nothing to fetch` | The world keeps inventories: nothing lies there. It says so whether `recover` is on or off. |
| `I know only the column where Steve died (x 3000, z 2000), not how high the ground is there: ...` | A long fall far away. `!goto steve_death` takes the bot there; then `!recover` goes. |
| `recover is off: !set recover on turns it on ...` | The owner has not turned it on. |
| `I know no death of Steve (no waypoint steve_death) ...` | No waypoint: the death notice was off, or the death was not seen. `!set deathNotice on` for next time; you can still `!goto` a spot you know. |
| `recover: a member may send me only for their own things ...` | Ask an owner. |
| `Steve's things: I could not get there: ...` | The walk found no way. Open a way, or go yourself. |
| `Steve's things: nothing left there: ...` | The things were gone when it came: someone near it took them, or they vanished (5 minutes once someone is near). |
| `... I carry them: !recover Steve hands them over` | It could not hand them back (stopped, you were away and it has no home, the chests were full). `!recover Steve` again gives them to you without going back. |
| `... 1 stack came back to me: !recover Steve hands them over` | You did not pick a stack up in time, twice, and it landed back at the bot. Stand still near it and send that command. |
| `... I put on their iron_chestplate by mistake and still wear it: !drop all sheds what I wear` | Its armour habit took your piece. `!drop all` near you sheds it. |
| `... the ticking area bbrecover may still be there (/tickingarea remove bbrecover)` | The quick way could not remove its area. Run that command. |

| Setting | Default | What it does |
|---|---|---|
| `recover` | off | `!recover` fetches an owner's or member's things. |
| `recoverTeleport` | off | With the bot op'd, `!recover` brings the things with the game's commands instead of going there. |

## How exact the spot is

- **When you die within about 75 blocks of the bot**, the game itself tells the bot the block you died on: it is exact.
- **Farther away**, the bot takes the last place it saw you on the locator bar. That is exact for most deaths. A long
  fall is different: the last place it saw you is often where the fall began.
  - When the bot has that part of the world loaded (it is near enough to see the ground there), the spot is that
    ground.
  - Otherwise the line says `you died in the overworld (fell), on the ground below 3000 150 2000, where I last saw you`,
    and the waypoint keeps only x and z: `!goto steve_death` walks to that column and down to its ground.
- **When you respawn near the bot** (at the world spawn or your bed), the game tells it the exact block. The line,
  which waits for your respawn, then says that block. If you respawn near the bot later, after the line, the waypoint
  moves to the exact block without a second line.

## Who gets a line

Owners and members ([commands.md](commands.md) "Who may do what"). Everyone else's deaths are ignored, and so are the
bot's own deaths (it has its own `death` waypoint).

## Settings

| Setting | Default | What it does |
|---|---|---|
| `deathNotice` | on | Notices owners' and members' deaths, whispers the line and keeps the waypoint. `!set deathNotice off` turns it off. |

The line is whispered while `replyTo` is `whisper` (the default); with `!set replyTo chat` it goes to the chat.

## When it does not work

| You see | Why, and what to do |
|---|---|
| No line at all | The game's death messages are off: `/gamerule showdeathmessages true`. Or you are not an owner or member: `!role` says what you are. Or `deathNotice` is off. |
| `Steve, you died (fell) too far away for me to see where. When you come near me I learn the spot (!wp steve_death)` | You died far from the bot and the locator bar told it nothing (it is off: `/gamerule locatorbar true`). Come within about 75 blocks of the bot and the game tells it the spot; then it whispers where. |
| `!wp steve_death` shows `?` for the height | A long fall far from the bot: it knows the column, not the ground. `!goto steve_death` still gets there; come near the bot once, and the game's exact spot replaces it. |
| `!goto steve_death` says `waypoint nether_steve_death is in the Nether, not in the overworld (!nether first)` | You died in the Nether and the bot is in the overworld. `!nether` first, then `!goto steve_death`. |
| The line came only when you respawned, minutes later | You stayed on the death screen; the bot whispers once you respawn, never in the public chat. When it cannot see you at all (the locator bar is off), it tries the whisper after 5 minutes, and nothing is said if you are still dead. || You left before respawning and got no line | The bot drops it: a whisper finds nobody. The owner's note on Discord and in the panel went out at once. |
