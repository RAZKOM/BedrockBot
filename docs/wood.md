# Wood

The bot fells trees for logs, picks up what drops and puts the logs in a chest, or keeps them. It fells tall trees
too, from a pillar it builds and removes again.

## What to type

| Command | What it does |
|---|---|
| `!gather <n>` | fells trees until it has n logs (1 to 100 000), e.g. `!gather 16`; logs go into the configured chest, or the bot keeps them |
| `!gather <n> more` | fells trees until it has n logs more than it carries now (what `!get` runs): with 34 carried, `!gather 32 more` gathers 32 and ends with 66 |
| `!gather <n> x y z` | the same, into the chest at x y z (that chest stays the one for later runs) |
| `!gather` or `!gather status` | what it is doing |
| `!gather stop` | stops it (`!stop` does too) |
| `!get wood 16`, `!get oak_log 16` | the everyday way: `!get` runs the same job (docs/get.md) |

It looks for trees within 48 blocks of the chest (or of where it starts). With none there it walks to a forest it
remembers or has seen from afar, up to 256 blocks away; with a kind asked (`!gather 20 birch`) it walks to that kind's logs
there. Logs of any kind count. Saplings, apples and sticks are picked
up but not counted or stored; one lying on leaves it cannot walk to is left there until the leaves decay and it falls.
Guard, flee and the night shelter take over when they must; the job goes on afterwards, also after a death.

## What you see

```
!gather 16
gathering 16 logs into the chest at 0 -60 0
gather done: 16/16 logs
```

Without a chest: `gathering 16 logs (no chest: keeping them)`; `!gather 32 more` with 34 carried: `gathering 32 logs
more than the 34 I carry (no chest: keeping them)`, then `gather done: 32/32 logs gathered, 66 carried`. A plain
`!gather 16` with 16 or more carried ends at once. `!gather stop` answers `stopped (12 logs deposited)` (into a chest)
or `stopped (12 logs gathered)`, or `not gathering`. The log's end line gives a rate (`(2354/h)`) only for a run of
10 s or more. `!status` shows the job and its progress (`gathering 9/16 logs`).

## How it fells a tree

- It steps next to the trunk first, so the logs fall at its feet and it picks them up as they drop. It fells from the
  bottom up and walks around the tree to reach the higher logs; a tree up to 7 logs high is felled from the ground.
- A taller tree (spruce, jungle, a 2 x 2 trunk up to about 30 high) is felled from a one-block pillar of dirt or
  cobblestone it builds beside the trunk, standing sneaking on top. It takes the pillar down afterwards, block by
  block, and picks up the blocks. Without such blocks, or with a hostile mob within 12 blocks, it builds no pillar and
  leaves the logs it cannot reach. If something else needs the bot while it is up (a fight, `!stop`, the night), it
  first comes down.
- It digs only logs, and leaves: those in the way of its pillar and a leaf a log fell onto (so the log drops to the
  ground). It never fells a "tree" that looks built (a log cabin, logs
  touching planks, glass, a door or a chest) and no tree within `protectRadius` of home: a tree with any log inside it
  is left whole, and the walk to a forest uses the same rule, so it never walks to a tree it then may not fell (Track
  RF57: on the Realm it walked 114 blocks to a trunk just outside the base whose branch reached in, and felled nothing).
- A log that falls onto a ledge or into a hole is fetched with a short walk that may dig natural ground and place a
  few blocks, which it removes again.
- A forest is only logs with a trunk down to the ground: a lone branch log of a big tree whose trunk is out of sight
  is no forest to walk to (on a Realm a walk of 103 blocks went to one such log and felled nothing). A tree whose
  felling is cut short by a hostile mob near, with no log off it, is tried 3 times and then left.

## Running it alone from the command line

The gather task can run on its own, without the chat commands of the afk task:

```sh
cd bot
node src/index.ts --task gather --port 19150 --target-logs 64 --chest 0,-60,0 --exit-when-done
node src/index.ts --task gather --port 19150 --chest 0,-60,0      # then in chat: !gather 64, !gather stop, !status
```

| Option | Default | Meaning |
|---|---|---|
| `--target-logs <n>` | none (wait for `!gather N`) | start at once: n logs into the chest |
| `--chest <x,y,z>` | none | chest block; `!gather N x y z` overrides it. Without a chest the task stops once it carries n logs |
| `--search-radius <n>` | 48 | tree search radius around the chest (else around the start position) |
| `--exit-when-done` | off | disconnect and exit 0 when the target is reached, 1 when the task fails |
| `--allow-dig <names>` | none | blocks besides logs the feller may dig (comma list, e.g. `oak_leaves`) |

Config file: `tasks.gather.{targetLogs, chest ([x,y,z] or "x,y,z"), searchRadius, exitWhenDone, allowDig}`. Common
options (`--respawn-delay`, `--owner`, ...) as in docs/runbook.md. Default username `WoodBot`. In this task `!gather`
answers `gather: <state>, 12/64 logs, carried 4, 3 trees, 95 s` and `!status` carries `task gather, state <s>, logs
<deposited>/<target>, carried <n>, trees <n>, corrections <n>, deaths <n>`. After a death it respawns and goes on; the
respawn point must be near the forest (`/spawnpoint`).

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `protectRadius` | 48 | no tree within this many blocks of home is felled, and no pillar is built there |
| `throwawayMin` | 16 | blocks kept in reserve; a pillar may borrow them until a pillar block was once left behind |

## When it fails

| You see | What to do |
|---|---|
| `gather failed: 3/16 logs (no trees within 48 blocks)` | walk it to a forest, or give a chest near one, and run it again |
| `gather failed: 0/4 logs (no trees within 48 blocks outside the base: the 7 trees near stand within 48 blocks of home, where I fell none (...))` | the only trees near are in the base round home (`protectRadius`): `!set protectRadius` smaller, or send it further out |
| `usage: !gather <n> [x y z] \| stop` | check the count and the chest's coordinates |
| `gather failed: 0/4 oak logs (I am shut in at x y z: no way out without digging)` | the bot stands in a pocket no walk leaves (a hole it fell into, a pit, a 1 x 1 shaft) where it may not dig (the base, built blocks): free it, or `!set protectRadius` smaller; it says so after the first tree's walks instead of trying the same tree again and again |
| `gather failed: ... (inventory full and no chest)` | give it a chest (`!gather 16 x y z`) or room in the inventory |
| `gather failed: ... (deposit failed 3 times in a row)`, `(open chest: ...)`, `(goto chest: ...)` | look at the chest: reachable, not full |

## What it does not do

- It does not plant saplings.
- It does not walk back to where it died to fetch dropped logs; a later pickup near a tree may find them.
- It does not fell trees inside the base, even tall ones the ground does not reach, and it does not walk to a forest
  there when none is near: the failure line counts the trees it left in the base.

How it works: [dev/wood.md](dev/wood.md). Decisions 0006, 0051, 0021.
