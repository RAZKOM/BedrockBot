# When you die: where, how, and the waypoint

When an owner or a member of the bot dies, the bot tells them where and how, in one whispered line, and keeps the
spot as a waypoint. It works at any distance and in the Nether. Your things wait at that spot, so you, or the bot, can
go back for them.

How it works inside: [dev/death.md](dev/death.md); the decision: [0165](decisions/0165-death-notice.md).

## What you see

A whisper from the bot, about a second after you respawn (the game refuses a whisper to a player who is dead, so the
bot waits; if you stay on the death screen for 5 minutes it whispers anyway):

```
Steve, you died at 120 64 -30 in the overworld (fell). Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there
```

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

## How exact the spot is

- **When you die within about 75 blocks of the bot**, the game itself tells the bot the block you died on: it is exact.
- **Farther away**, the bot takes the last place it saw you on the locator bar. That is exact for most deaths. For a
  long fall it can be a little above the ground.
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
| The waypoint is a few blocks off after a long fall far away | The locator bar's last update was in the air. Come near the bot once, and the game's exact spot replaces it. |
| `!goto steve_death` says `waypoint nether_steve_death is in the Nether, not in the overworld (!nether first)` | You died in the Nether and the bot is in the overworld. `!nether` first, then `!goto steve_death`. |
| The line came only after 5 minutes | You stayed on the death screen; the bot whispers once you respawn. |
| You left before respawning and got no line | The bot drops it: a whisper finds nobody. The owner's note on Discord and in the panel went out at once. |
