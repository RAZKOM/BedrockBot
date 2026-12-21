# Fighting mobs

The bot fights hostile mobs with whatever is in its hotbar, guards home, follows you, and runs, flies or walls itself in
when a fight goes badly. It never attacks a player, under any command.

## Never players

Every command here is about mobs. `!kill player` and `!kill <a player's name>` are refused with
`refused: I never attack players (PvE only)`, and nothing the bot does on its own strikes a player, a pet, a villager, a
golem or a passive animal. Endermen, piglins, wolves and bees are left alone until one attacks the bot.

These commands need a bot that can walk (started with `--walk`, `--home`, or on a Realm). Without that each one answers
`<command> needs a task that can walk (start with --walk, --home or --target realm)`.

## What to type

| Command | What it does |
|---|---|
| `!guard on` / `!guard off` | fight hostile mobs near home (radius 16 by default) |
| `!guard 24` | guard on, with a radius of 24 blocks (2 to 64) |
| `!guard` or `!guard status` | `guard on, radius 16; idle` |
| `!kill zombie 3` | kill up to 3 zombies within 32 blocks, nearest first, picking up the drops (1 to 64; `!kill 3 zombies` works too) |
| `!follow` / `!follow Steve` | follow you (or Steve) until `!stop` |
| `!come` / `!come Steve` | walk to you (or Steve), once |
| `!stop` | stop following, coming, killing and walking; guard, running from danger and the night rules keep going |
| `!milk` | fill empty buckets at a cow and keep milk against a witch's poison ("Milk on hand") |
| `!status` | the bot's line includes what it is doing: `guarding r=16`, `following Steve`, `fighting zombie`, `fleeing`, ... |

Add `now` at the end of `!follow`, `!come` or `!kill` to go at night without a chestplate (below).

## What you see

- `!guard on` -> `guard on, radius 16`.
- `!kill zombie 3` -> `killing 3 zombie`, then `kill zombie: 3/3 done`, or `kill zombie: 1/3, no more within 32 blocks`, or
  `kill zombie: stopped after 1/3` when something stopped it.
- `!come` -> `coming to Steve`, then `here (Steve)`; `come: I cannot see Steve` when the bot has never had a position for
  you (another dimension, or the locator bar turned off).
- `!follow` -> `following Steve`.
- `!stop` -> `stopped (was following Steve); guarding r=16`.
- Before a long trip with low food or health: `coming to Steve (eating first)`; the bot eats and puts on its best armour
  before it leaves.

## Guard

With guard on the bot fights hostile mobs within the radius of home (or of itself when no home is set, while it follows or
runs a command, or when it is far from home). A mob that hits the bot is fought wherever it is. A neutral mob is fought only
once it hits or targets the bot. After the fight the bot picks up the drops (only when nothing else hostile is within 16)
and walks back home: from wherever the chase ended when the fight started near home (within the radius plus 16), but not
when it started far out.

**Home again when idle.** After a job that started near home (a mend, a mine, a gather, a build...) left the bot more than 8
blocks out, the bot walks home once it has been idle a minute and nothing hostile is near, and guards there. Not after
`!goto`, `!come`, `!follow` or `!fly`: the bot stays where you sent it. A job started far from home, or one that ended more than 256 blocks out,
leaves it where the job ended.

What guard leaves alone:

- mobs it cannot reach: behind glass, across water, up a cliff, or more than `guardReach` blocks of walking away (it ignores
  them for 30 seconds and looks again);
- flying mobs it cannot reach (a phantom high up is struck only when it swoops in);
- while the bot is walking somewhere for you (`!come`, `!goto`, a job), mobs more than a few blocks off its way
  (`guardWhileWalking`). Not an archer shooting at it during a pen job (`!eggs`, `!shear`, `!breed`, `!milk`): its
  arrows that miss the bot fly into the pen, so it is fought as when the bot is idle.

After a fight the walk to the drops gives way to a command you give meanwhile: the command starts at once
(`guard: the walk to the drops of zombie #12 ends: breed was asked for`).

**An animal's death near the bot** (within 48 blocks) has a log line with what the bot knows of it: its last hurt and
the cause the server gave, the nearest hostile, and the bot's own arrow or fight in the seconds before (`animal: chicken
#30 died at 20261 95 -455 (hurt 0.4 s before: projectile; skeleton #42 9.1 off; no strike or arrow of mine)`). An
animal the bot kills itself (a hunt, `!kill`) is a debug line; an undead horse is none. A pen job says every pickup that
is not its own (a feather on `!eggs`) in the log.

**Pens.** Before a fight takes the bot away from a pen gate a walk left open, the bot shuts it. The walk to a fight's
drops never goes into a pen with animals, nor out of one: a drop on the other side of the fence is left where it lies.
A fight's chase waits at a pen gate with an animal at it like any walk; only the bot's own danger (low health, a
creeper's fuse lit close by) opens it at once (docs/food.md "The pen gate").

How it fights: the best sword or axe in the hotbar (it moves one in from the inventory when the hotbar has none, even with
a full inventory); it sprints at archers; it hits a creeper and backs off until the fuse goes out, then hits again; below 10
health it hides from archers behind a block and leaves creepers alone. A shield in the inventory goes into the off hand and
is raised against arrows and creeper blasts.

## The reflex

With `mobReflex` on (the default) the bot strikes any hostile mob that comes within reach, whatever it is doing: walking,
mining, eating, building. It does not stop the job or turn to face it; the mob is struck in passing. It strikes with a sword or
axe from the hotbar even while the hand holds a block or a pickaxe. It never strikes players, pets, villagers or golems.

With the reflex on and a shield in hand, a bot standing idle raises the shield towards an archer aiming at it, and steps
aside from a witch's thrown potion.

## When the health runs low

- **Running away.** Below `fleeHealth` (8) with a hostile within 16, or near a creeper below 10 health, the bot runs away
  from the mobs first and then home or to the shelter when the way is clear. It eats when every mob is 8 or more away and
  stays away until its health is back to `fleeHealth` + 6. One zombie alone it fights instead, while it has the health for
  it. `!status` shows `fleeing away (12)` or `fleeing to home x y z, 12 blocks left`. While running it takes the long way
  round rather than jump down a drop that would hurt it; where there is no other way, it does not go down.
- **Fighting archers and witches.** Running from an archer in the open only gives it a target, so up to two archers alone
  are fought, and a witch within 8 is fought first: her potions reach across any run ("Archers, witches and poison").
- **Home to heal.** After running away at low health, the bot walks home (or to the shelter, whichever is nearer, up to
  400 blocks) once no hostile is near the way, and waits there until its health is back or 3 minutes have passed. A job
  waits meanwhile and goes on after. Any command you give cancels this.
- **Back home with no blade.** After running on foot with no sword or axe from a place within 48 blocks of home, the bot
  walks home by itself once nothing chases it and the way is clear: no hostile within 24 of it, no archer or witch within
  16 of it, of home or of the way. An archer or a witch near home or the way counts only when it could shoot there: one
  shut in a room of your house does not hold the walk. When such a shooter holds it for 2 minutes the bot stays where it
  is (the guard or you can clear it; `!home go` walks anyway). It gives up 10 minutes after it ran; a command, a death
  or another run stops the walk.
  While a pillager still follows, it does not walk home.
- **The elytra flee** (`fleeFly`, off): the bot takes off with its elytra and lands about 96 blocks away from the mobs, or
  at home when home is 48 to 400 blocks away and no mob stands in the way. It needs the elytra, 3 rockets in the inventory
  and open sky over it, in the overworld; under a roof or in a cave it cannot. With a sword or axe in the hotbar it flies
  only from 6 health down or when running has failed; without one it flies at the first sign of danger.
- **Walling in** (`sealIn`, off): a way to heal that the bot picks by itself when it is the best way to stay alive and it
  cannot fly off. It builds a shell of 10 throwaway blocks around itself (or digs 3 blocks down into dirt) when running
  is not working (low health and still being hit, a mob on it), when it is too hungry to outrun the mobs (food 6 or less:
  no sprint), or with no sword or axe when an archer or a witch hits it (at night at any health, by day under 14).
  A flower or leaf litter in the way is dug out first. It counts as walled in only once every wall is up: where the
  shell cannot close (a mob keeps standing in its place) it runs, flies or fights instead, and says nothing about a
  shell; an open roof it accepts, and says so. Inside it eats and heals (a bite only when the food bar has room for all of
  it, or to get healing going again at low health, and one food kept for the way home), and it comes out as soon as the mobs are gone:
  no hostile within 16 blocks of it (an archer, a witch or one hunting it within 24) and its health back to 14
  (`fleeHealth` + 6), or at once when a player is near (you came to help and the mobs are dead). Not by the clock: a shell put up at night opens at night when nothing is
  left. With hostiles still near it stays while its health is low; after 10 minutes at 14 or more it opens the side
  away from them. Out with nothing near, it takes the shell down and picks its blocks up (only blocks a tool it carries
  digs: cobblestone needs a pickaxe; the rest stays up; a dig that fails is tried again; it stops when a mob comes or
  it is hurt, and says which). While it flees, walls itself in, waits and takes the shell down, nothing else uses its
  hands (no Mending hold, no walk to orbs). It says one line going in and one coming out:
  `walled myself in at health 7 of 20 (too hungry to outrun them; a zombie 2 blocks off and 3 more): I come out once
  they are gone`, then `out of my shell after 41 s: the mobs are gone and a player is here; health 7 -> 9 of 20;
  picked up 10 blocks`. `!status` says what it waits for (`walled in, waiting for the mobs to go (a witch 9 blocks off)`,
  `walled in, healing to health 14 before I come out`).
- **Dodging** (`mobDodge`, off): with no sword or axe, the bot sprints across an archer's or witch's line of fire
  instead of away from it, keeping 2.5 blocks from any edge an arrow could push it over. On a hillside it runs up and
  down the steps (it jumps a block up, and takes a step down only when the drop does not hurt). On a narrow ledge where
  an arrow could push it off, it walks to the nearest ground where it can dodge again, or out of the archer's sight; on a
  ledge that is a dead end with the archer at its end, it drops off when its health pays for the fall and still
  leaves `fallMargin` and 7 more, since standing there in the arrows is worse. It ships off until a check on a real world.
- **Last**: guard defends where the bot is.

## Archers, witches and poison

These are fixed choices of guard and of running away: none has a setting, nothing to turn on.

- **With no sword or axe** (a pickaxe is no blade; a sword anywhere in the inventory counts), the bot runs from any
  skeleton, stray, bogged or pillager that can see it within 16 blocks, even at full health: a fist cannot reach an
  archer. From 14 health up it runs on foot; below 14 the elytra flee (`fleeFly`) may take over.
- **A pillager follows a bot with no blade for as long as it runs**, about 250 blocks a minute, a bolt every 15 to 18 s;
  daylight and distance do not stop it. With 16 bread the bot lives through four minutes of it but ends about 1 100
  blocks from home; with no food it dies once its food bar is down to 6 (it can no longer sprint). Give the bot a sword
  (a stone one will do) and food: with a blade it fights archers instead.
- **A lone archer near home** (two at most, nothing else near) is closed in on and fought by a bot with a blade and low
  health, not stood in front of; at 5 health or under it runs.
- **Home is not a safe place to run to** while an archer or a witch is within 16 blocks of it, or of the way there. At low
  health the bot stays out until its health is back. A skeleton or witch that went out of sight far away is remembered
  where it was for 60 s.
- **Several shooters at once**: with 2 or more archers (within 16) and witches (within 10) able to hit it, the bot runs as
  soon as its health is at most what one shot from each would take, even above `fleeHealth`. Armour counts: in
  netherite it keeps fighting.
- **The witch first or not.** With a diamond or netherite sword the bot rushes a witch (sprints at her, ignores the other
  mobs in reach, shield down) to kill her before her next throw. With a stone or iron sword, at 10 health or less with
  an archer shooting, the witch is no longer its first target.
- **Poison** takes 1 health every 1.25 s and stops at 1: it does not kill by itself. While poisoned and running with an
  archer or a witch within 24 the bot does not stop to eat (a bite slows it and heals nothing under poison) unless its
  food is very low. Milk cures it ("Milk on hand").

What you see in the log:

- `flee: no blade with an archer in sight (health 20) with skeleton at 11.2; running away`
- `flee: no blade with a shooter in sight (health 20.0): dodging with skeleton at 15.5; running away` (`mobDodge` on)
- `flee: health 9 at most one round of 2 shooters in sight (...) with skeleton at 9.0; running away`
- `flee: an archer or a witch within 16 of home: not running there while it stays`, `flee: an archer or a witch within
  16 of the way to home: staying out at health 6.0`
- `flee: no bite while poisoned with an archer or a witch within 24 (health 4.0, food 12)`
- `flee: pillager following at 9.5: not to home while it is within 24 of the way`, `flee: a long leg from pillager at
  9.5 (to 42 from it)`
- `flee: not home yet: <why>`, then `flee: nothing near: returning home to x y z` (the walk home with no blade)
- `guard: the witch is not first at health 9.0 with an archer shooting (...)`
- `pve: took 1.0 damage (poison, 20 s left), health 9.0, 1.0 once it ends` (poison damage, not a hit)
- `pve: took 0.5 damage, health 19.5 (gliding: flying into a block)`: a drop no mob is guessed for names what the body
  was doing (`a fall of 4.2 blocks`, `in lava`, `gliding: flying into a block`; else `no mob in reach, the cause not
  seen`)

The rules and their numbers: [dev/pve.md](dev/pve.md) "Early-game kits", "Witches and arrows under poison", "Archer
groups, crossbows", "The live kit's margin", "A run starts at rest", "Losing a following archer", "After the flight".

## The bow

With `!set mobBow on` and a bow (or a crossbow) and arrows in its inventory, the bot shoots where the sword is the worse
weapon:

- a skeleton, stray or pillager 4 blocks off or more that it cannot walk to, or any with no sword or axe carried (one
  it can reach is the sword's: the rush is quicker and takes fewer arrows);
- a witch 4 blocks off or more (in a crowd her potions cost the most);
- a flying mob (a ghast, a blaze); a phantom only while it dives at the bot from far enough off for the arrow to go
  before it is within 5 blocks, counting on the dive to speed up as it comes in (so not from nearer than about 15
  blocks; the sword meets those), or when it is within 12 blocks, already hurt (one or two
  arrows kill it) and not climbing away after a strike, and never with 16 arrows or fewer left (those are kept for the
  mobs on the ground; a bow with Infinity shoots on). A phantom shot that misses once, or that flies off, is left alone
  for a while;
- a creeper from 16 blocks in to 9, before it reaches the bot (nearer, a draw is not done before it is close);
- any hostile it cannot walk to (across water or a gap, up a cliff) within guard's radius; one farther off is no
  threat, and if it finds a way the sword meets it.

It stands still, draws fully (a second), aims where the mob will be when the arrow arrives (the arrow's drop and the mob's
walk counted) and lets go. A zombie or spider within 6 blocks ends the shooting: the sword takes over, and that mob stays
the sword's for 30 seconds. While guard is fighting, or about to fight its next mob after a kill, the bow leaves that
fight alone; it takes over only for a mob that hit the bot, a creeper coming on or a phantom diving at it, and only when
guard's mob is more than 8 blocks off. While a job has the bot or waits for it (a command, a chore, the walk home, also
while guard has stopped it for a fight), the bow shoots only such a threat, not a mob far off. With no sword or
axe it shoots every mob at any range (a creeper within 6 aside), and a lone archer it has a shot at is shot instead of run
from or dodged (`mobDodge`) while the bot's health is 14 or more, or once the shooting has begun, until the health is
under `fleeHealth` (with any other mob near, or no shot, it runs or dodges as without the bow; a lone archer that has just
come gets half a second for the bow's first look). A sword or an axe anywhere in the inventory counts as one: it is
pulled to the hand, and the bot does not dodge. Guard decides the area as
for the sword; with guard off it shoots only at a mob that goes for it.

It never shoots with a player within 2 blocks of the arrow's way, or a pet, villager, iron golem, animal or calm neutral
mob within a block of it, or an armour stand, a painting, an item frame, a minecart or a boat in the way, also past the
target where a miss flies on (followed until it comes down, up to 64 blocks past the target: a miss at a flying mob
lands far behind it, in a pen as like as not), and never through a block or close past a block's edge (an arrow that grazes the edge of a
mob's pillar sticks in it). A mob it found no clear shot at for 2 seconds is left to the sword for 10 seconds. When
something is in the way it says so in the log, in plain words (`not shot, an armour stand in the line`, `a villager in
the line`).

- A creeper coming on comes first; then a mob that hit the bot in the last 10 seconds, and while the sword has it no
  mob farther off is shot.
- A mob it missed 3 times in a row is left alone for 30 seconds.
- An arrow slows at once in water: a mob in water is shot only when the arrow goes through 5 blocks of water or less and
  still flies fast enough to do half its damage; a mob deeper is left (the sword's, or out of reach).
- A mob on a pillar or a ledge that a block keeps out of the line (a hit knocks it back from the edge) is shot from a
  place up to 12 blocks off that has a line on it, inside guard's area and no nearer the mob, and from where the mob is
  still one it shoots (a creeper 15 blocks off or nearer): the bot walks there, at most twice for one mob; with no such
  place it says so in the log once for that mob and waits. It never walks for a line on a flying mob.
- If something takes the hand as the bow is pulled or drawn (a bite, a strike), it pulls the bow again, up to 3 times;
  it does not start eating while it shoots unless its health is under 6, and a Mending piece is not held for orbs while
  it shoots.

It uses the best bow it carries and pulls it into the hotbar itself: a bow with fewer than a tenth of its uses left
(worn) comes after every bow that is not, then Infinity first, then Power, then the uses left; an Infinity bow uses no
arrows, and a bow with one use left does not shoot. With the setting on, arrows are never thrown away, whatever bow it
carries (even none that shoots) and however many the home chests hold: the unload keeps whole stacks of them, 64 or a
little more, beside the best bow (named in its `kept` list) and stores the rest like loot (all of them when no bow
carried shoots), and arrows on the ground are picked up until it carries 64. Of the
bows it carries, the junk rule keeps the best one that is not worn. Where the home chests are in reach (home's chest
radius and 8 more), it takes what this kit lacks out of them by itself: a bow that is not worn when it carries no bow
that shoots (a worn one only when home has no other), and arrows up to 64 when it carries fewer than 32. `!get bow`
takes a bow that is not worn from the home chests first, then from a carried shulker box or the chests; `!get arrow`
from a carried box or the home chests first ([get.md](get.md)). A worn bow is mended when it is plain: plain bows from
the home chests are joined into it in the crafting grid, as the spares are ([inventory.md](inventory.md)). An enchanted
one is never joined (that would strip its enchantments): it is swapped for a bow from home that is not worn, even a
plain one, and put in a chest, or kept when home has none. It does not craft a bow or arrows.

## Fighting while at work

With guard off (the default), a job at work (`!mine`, `!gather`, a build, ...) is defended by the reflex and these
settings:

- `workGuard` (on): a lone archer that shoots at the bot, or a witch near it, is fought with the blade, then the job goes
  on. A witch the fight could not finish holds the job until she is dead or gone, so it does not walk off with her
  throwing.
- `workArchers` (off): two archers or more shooting at the job: the bot walls itself in, eats, and opens the wall once
  fewer than two are within 16 and its health is full. After 60 seconds walled in the job stops with
  `N archers still within 16 after S s`.
- `creeperRise` (off): a creeper lit under a pillar the bot stands on: the bot builds 2 blocks up and lets it blow below.

## Following and coming

`!follow` keeps the bot within 3 blocks of you (`followDistance`), sprinting to catch up. When you leave its sight it walks
to where it last saw you and waits; it goes on when it sees you again. `!come` walks to you once. Far away (beyond about 75
blocks) it walks to where the locator bar shows you, then to you.

Before a trip of more than 16 blocks with food or health below 14 the bot puts on its best armour and eats until full
(`preparing: eating`). It also takes milk and crafts rockets from what it carries when a long trip needs them.

**At night without a chestplate** `!come`, `!follow` and `!kill` farther than 16 blocks are refused:
`come: it is night and I have no chestplate; add "now" to go anyway (!come now)`. Type `!come now` to go anyway. `!goto`
and `!home go` are never refused: going home at night is the safe move. `!follow` keeps the bot outside at night until you
type `!stop`.

## Milk on hand

A witch's poison takes the health down to 1. A milk bucket cures it: with one carried, the bot drinks it once the poison
would still take more than 3 health, with no live witch within 16, no mob within 8, and not in a fight or a flight. One
drink clears every effect and leaves an empty bucket. The bot keeps `milkKeep` milk buckets (2) and gets them by itself.

| Command | What it does |
|---|---|
| `!milk` | get milk buckets up to `milkKeep` (or the buckets it carries, if more): out of its shulker boxes, then the chests at home (when it is near home), then empty buckets filled at an adult cow, mooshroom or goat within 24 blocks, then, with no bucket anywhere, one bucket crafted from 3 iron ingots at a crafting table it carries or one near |
| `!milk 4` | the same, up to 4 (1 to 9) |
| `!milk far` / `!milk far 2` | by day only: walk to the nearest adult cow, mooshroom or goat within `milkRange` blocks (in view or seen in the last 30 minutes), milk it, walk home |
| `!milk status` | what is carried, in the boxes and at home, the animals near, and what the next pass would do (`next: 2 bucket from home, 2 at the cows`) |

- A long trip (`!goto`, `!come`, `!follow`, `!kill`, `!explore`, `!bring`, over 16 blocks) first takes the missing milk out
  of the carried boxes and the home chests (`preparing: milk`); it never walks to a cow or crafts a bucket before a trip.
- `!unload` keeps `milkKeep` milk buckets (and the empty buckets that would refill the rest); more is stored like loot.
  Each bucket takes a slot: milk does not stack. `milkKeep 0` turns the stock, the trip step and the reserve off.
- `autoMilk` (off): by day, idle at home (by the home point or its chests and anvil) with no hostile within 16 and fewer than `milkKeep`, the bot
  refills its empty buckets at a cow near home and walks home after. It decides "no cow near home" only after it has
  seen the whole area round home for 2 seconds (a bot that has just walked in looks again each second); then it says
  `milk: no cow, mooshroom or goat within 24 blocks of home; I look again in 10 min` and waits. Bring a cow near home,
  or use `!milk far`.
- The home chests count within `homeChestRadius` + 8 blocks of home (16 up or down).

Replies: `milk: 0 of 2 carried, 2 empty buckets; getting 2`, then `milk: 2 milk buckets carried (2 from a cow)`.
`!milk far` names its target (`the nearest within 64: a cow 50 blocks away`) and ends `went to a cow 50 blocks away;
walked home`. A full inventory at home is handled: the bot unloads loot into the home chests first (never the sword,
armour, food, rockets or shulker boxes) and the reply ends `made room: unloaded 2 stacks (...)`. `!status` shows
`milk 1/2 (...)` while milk is carried or `autoMilk` is on; the web panel's vitals have a `milk` row
(`1 of 2 milk buckets, 1 empty (refilling)`).

How the stock is kept: [dev/pve.md](dev/pve.md) "Milk on hand".

## Settings

Change them with `!set <name> <value>`.

| Setting | Default | What it changes |
|---|---|---|
| `guardRadius` | 16 | guard fights mobs within this many blocks of home (2 to 64; `!guard 24` sets it too) |
| `fleeHealth` | 8 | run away below this health with a hostile near (0 = never) |
| `guardReach` | 24 | a mob is fought only if the bot can walk to it in this many blocks (0 = no check) |
| `guardWhileWalking` | `near` | while the bot walks for you: `reach` fights only mobs in reach, `near` also mobs closing in within 6 blocks, `all` as when idle |
| `mobReflex` | on | strike hostiles in reach under every activity |
| `fleeFly` | off | the elytra flee |
| `sealIn` | off | wall itself in to heal when that is the best way to stay alive; out once the mobs are gone |
| `mobDodge` | off | with no sword or axe, run across an archer's line of fire |
| `mobBow` | off | shoot with a carried bow or crossbow ("The bow") |
| `workGuard` | on | with guard off, fight a lone archer or a witch that attacks a job |
| `workArchers` | off | with guard off, wall in from two archers or more shooting at a job |
| `creeperRise` | off | build 2 up over a lit creeper under the feet |
| `hostileFallHp` | 0 | how much health a planned drop may cost with a hostile within 16 (0 = no drop that hurts) |
| `followDistance` | 3 | how close `!follow` keeps |
| `milkKeep` | 2 | milk buckets kept against poison (0 = off) |
| `autoMilk` | off | by day, idle at home: refill empty buckets at a cow within 24 of home |
| `milkCraft` | on | with no bucket anywhere, craft one from 3 iron ingots |
| `milkRange` | 24 | how far `!milk far` walks to a cow (24 to 96) |
| `flyLandMobs` | off | a flight's landing keeps away from creepers and strikes mobs as it comes down ([flight.md](flight.md)) |

For a bot that fights bare-handed, turn on `mobDodge` (with the reflex on): in tests it lived through archers and witches
that otherwise kill a bot with no weapon. Turn on `fleeFly` when the bot carries an elytra and rockets.

## Testing on a Realm: `!test mobs`

With `testMode` on, cheats on and the bot an operator, `!test mobs <set> [n] [<seconds>s] [force] [bare] [keephealth]
[keepfood] [health N] [food N]` summons a set of
mobs 7 blocks around the bot and records how it does. It runs at least 150 blocks from home, removes only its own mobs at
the end (and on `!test stop`), and needs keepInventory on.

- Sets: one of a kind (`zombie`, `husk`, `baby`, `drowned`, `zvillager`, `skeleton`, `stray`, `creeper`, `spider`,
  `cavespider`, `phantom`, `witch`, `pillager`, `slime`, `enderman`), four of a kind (`zombie4`, `skeleton4`, `creeper4`,
  `spider4`, `phantom4`), `mixed4`, `mixed8`.
- `n`: runs (1 to 20); `40s`: the time limit of a run (10 to 300 s, default 60).
- `force`: run a set with a creeper although mobGriefing is on (its blast breaks blocks).
- `bare`: the bot's swords and axes are moved out of the hotbar for the series and put back after, so the rules for a bot
  with no weapon (the elytra flee first, the dodge) can be tried. Nothing is destroyed. The swords still count as carried,
  so the bot still fights archers ("Archers, witches and poison"); to try a bot with no blade at all, put its swords and
  axes in a chest first.
- Each run starts at full health and food. `keephealth` and `keepfood` start it at what the bot has instead; `health 6`
  and `food 4` bring them down to that before the mobs come (the food first, with hunger; the health with `/damage`
  causes that armour does not soften; the health lands within 1 above the number). With food 18 or more the bot heals
  back on its own, so a low health holds best with a low food too. A food under 18 needs a bot with nothing to eat (it
  eats under 18): with food carried the run is not run and says so. The run's line then starts `run 1/2 from health 6.4
  food 4: ...`; a run that could not be set up says so and why (`run 1/2: not run (health / food: ...)`). What the low
  health sets off at once (a flight, walling in) is the run's: its `floors` count from before the health is brought down.

Each run prints a line like `test mobs zombie4 run 1/2: alive, damage 0 (lowest 20), hits none, cleared in 28.7 s, reflex
88, floors none`, and the series a summary. `cleared` means the server was asked and has none of the mobs left
(`(none in sight, the server did not answer)` when it did not answer); `2 left after 60 s (1 out of sight)` when the time
ran out. `DIED (death.attack.arrow)` marks a death and names its cause; `(<cause>: not a mob)` means the ground or a block
killed the bot, not a mob.

## When it fails

| You see | What to do |
|---|---|
| `refused: I never attack players (PvE only)` | intended; it never fights players |
| `usage: !kill <mob type> [n 1..64]` | give a mob type the bot knows (`zombie`, `cave spider`) and a count of 1 to 64 |
| `kill zombie: 0/3, no more within 32 blocks` | go nearer to the mobs, or `!goto` there first |
| `come: I cannot see Steve` | the bot never had your position: be in the same dimension, with the locator bar on (gamerule `locatorbar`) |
| `come: it is night and I have no chestplate; ...` | add `now` (`!come now`), or give it a chestplate |
| `usage: !follow <name> (the console has no position)` | from the console name the player to follow |
| guard does not fight a mob you see | it may be behind a wall or more than `guardReach` blocks of walking away, or the bot is walking for you (`guardWhileWalking`); the log says `guard: zombie #580 ignored for 30 s (no path)` |
| the bot runs instead of fighting | its health is under `fleeHealth` + 6 after a recent flight; it fights again once healed |
| `no elytra flee: <reason>` in the log | the flee could not take off (`a roof 3 over the feet`, `2 rockets at hand (a flee needs 3)`, `not in the overworld`, `in water`); it runs on foot instead |
| `hotbar: the pull for weapon failed: ...` | the sword could not be moved into the hotbar; make room in the inventory |
| `test mobs: keepInventory is off: a death would drop the kit; not running` | `/gamerule keepinventory true` first |
| `test mobs: mobGriefing is on and the set has a creeper ...; add "force" to run it anyway` | add `force`, or pick a set with no creeper |
| `test mobs: the ring 7 blocks round the bot is a slope ...; find flat open ground` | move the bot to flat open ground |
| `test mobs: 40 blocks from home; go at least 150 away first` | go farther from home |
| `test mobs: bare needs 1 inventory slot free or holding something that is no weapon ...` | make room in the inventory |
| `milk 0/2 (no bucket and no iron (3 iron ingots make one))` | give it a bucket, or 3 iron ingots and a crafting table (carried or near) |
| `milk 1/2 (1 more need a bucket)` | it has one bucket only: give it another |
| `... out of reach: I am 40 blocks from home (they count within 24)` | the home chests count only near home: bring the bot home first (`!home go`), or raise `homeChestRadius` |
| `... the chests at home gave none (fewer there than remembered)` | the chests held fewer buckets than the bot remembered: refill them; `!chests scan` reads them again |
| `milk: ... (a zombie 7 blocks away)` | a hostile within 16 ends the milking at once: deal with the mob, then `!milk` again |
| `2 short of 2: no cow, mooshroom or goat known within 30 blocks (the nearest I know: a cow 49 blocks away)` | raise `milkRange` (`!set milkRange 64`, then `!milk far`), or walk the bot nearer |
| `milk: !milk far walks by day only (it is night)` | wait for day |

## What it does not do

- It makes no jump attacks. The bow (`mobBow`, off) was tried on test ground only; it does not shoot while
  walking, does not go for the arrows it shot, and often misses a skeleton strafing within 10 blocks. It leaves a phantom
  circling high above (the sword or the reflex meets it when it dives). During a job it waits for an archer's first hit
  before it shoots back.
- The elytra flee does not work under a roof, in a cave, outside the overworld, or with fewer than 3 rockets.
- The dodge was tried on built test ground only (cliffs, slopes, caves, ledges, water, lava), not on a real world. On
  a narrow ledge that is a dead end it drops off and takes the fall; on a ledge higher than its health pays for it
  stays in the arrows. It builds no cover. The shell has been tried on flat test ground only.
- A bot with no weapon at night can still die running at low health; keep it under a roof, give it a sword, or turn on
  `sealIn` (on flat test ground: no death in 21 nights with it, 7 deaths in 21 without). Walled in at night with mobs
  standing round the shell, it stays in until they go (at dawn most burn), at most 10 minutes once its health is 14.
- Guard does not dig or build to reach a mob, and neither does the bow: no walk of a fight digs a way, not even the
  way out of a place it seems shut in (a pit, a cave). A mob with no way to it on foot is shot from where the bot
  stands or left.
- While running away it does not face the mobs behind it.
- Against archers it builds no cover, pillar or shell (`sealIn`, off, is the only defence that places blocks); it does not
  close gates behind it while it runs, and it does not craft a sword in a fight.
- The rules against archers, witches and poison were tried on flat ground only: not on hills, in caves, in forests or
  near water.
- Milk: only cows were tried (mooshrooms and goats take the same click), not on broken ground, near water or in a base
  with floors. Inside a pen the bot closes the gate behind it and leaves the pen. A cow that does not fill the bucket in
  3 tries is left alone for 30 s.

How it works: [dev/pve.md](dev/pve.md). Decisions: 0011 (players never), 0018 (running away), 0079 (the reflex and the
last resorts), 0086 (the elytra flee), 0119 and 0120 (fighting for a job), 0139 (home to heal), 0096 (milk), 0172 (the
bow).
