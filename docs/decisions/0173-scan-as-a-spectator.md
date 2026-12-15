# 0173: A teleport scan runs as a spectator, and the way back is kept on disk

Date: 2026-12-14. Status: accepted. It adds `!scan` (Track SC1) next to the operator commands of
[0157](0157-operator-mode.md): the owner's, op'd with cheats on for a teleport. No new setting, no new dependency, no
truth-pack change. Details are in [../dev/operator.md](../dev/operator.md) "The scan".

## Context

The map and the world cache hold only the chunks the server has sent the bot. The owner asked for a command that
takes the bot over an area so the map holds all of it, with a teleport when the bot is op'd. A teleport far out has
killed the bot before: `/spreadplayers` dropped it at y 321 into chunks the server had not loaded and it fell to its
death twice. A bot teleported high above unloaded ground in survival falls the same way, or lands in water, lava, a
cave or a mob's reach; one teleported down to the ground needs that ground known first, which is what the scan is
for.

## Decisions

1. **A teleport scan is done as a spectator.** Measured on BDS 1.26.65.1: `/gamemode spectator @s` is answered in
   83 ms; a `/tp @s x 200 z` 600 blocks out took 153 ms and the chunks round the stop had all come 3 s later (the
   full disc of the server's radius, 317 chunks at 10); a spectator held inside the ground at y 20 took no damage.
   Each stop is high above the ground (y 200); nothing there can hurt a spectator, and nothing waits for ground.
2. **The bot holds still while a spectator.** Its local walking model fell (about 1.1 blocks) and the server
   corrected it every 6 ticks (32 corrections in 12 s); in spectator the input loop sends no keys and no fall.
   The automatic processes rest as in creative (no chore, guard or eating while it is a spectator).
3. **The way back is the same for every end, and it is kept on disk first.** Before the bot turns spectator it
   writes where it stood and its game mode next to the config file (`scan/<server>.json`). At the end, a stop, a
   pause by another job and a death (after the respawn) it teleports back to where it stood, waits until that chunk
   is there and half a second more, and only then takes its old game mode again; the file is removed once it is
   out of spectator. A lost connection or a restart finds the file at the next join and does the same. A refused way
   back (the bot lost op) keeps the file and tells the owner what to type.
4. **Only the bot itself.** The scan sends three command shapes and nothing else: `/tp @s x y z`,
   `/gamemode <mode> @s` and `/effect @s slow_falling ...`; any other target or command is refused before sending.
5. **Without op it flies or walks, with the usual rules.** A flight scan is a chain of `!fly` trips (the kit's wear,
   rockets and landing rules, refused up front when the kit does not cover the legs); a walk scan is a chain of walks
   with the goto's hazard rules. No new movement code.

## Consequences

- A teleport scan of a disc of radius 512 (28 stops) takes about a minute and leaves the bot
  where it started, as it was.
- The bot is a spectator for the scan's length: it does nothing else then, and a player sees it as a spectator.
- A server that refuses the way back (the bot de-op'd during a scan) leaves it a spectator until the owner sets its
  game mode or ops it again; it is said in chat.

## Measured

On bds-explore (BDS 1.26.65.1, `bot/test/e2e/scan.test.ts`): see [../dev/operator.md](../dev/operator.md) "The scan".

## Open points

- No Realm run: a Realm's chunk sending and its answer to `/gamemode` were not measured.
- Slow falling is not used: a spectator does not need it. `/effect @s slow_falling 0` (measured: it removes the
  effect) stays in the allowed commands for a fall-safe teleport in survival, unused for now.
