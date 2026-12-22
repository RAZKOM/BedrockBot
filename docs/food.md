# Food

The bot keeps itself fed: it hunts cows, pigs, sheep, chickens and rabbits, fishes, cooks the meat and fish in a furnace
or smoker near home, and refills its food during a long job.
It leaves your penned farm animals alone, remembers where herds were, and can breed a pen of animals for you, shear
its sheep and pick up its eggs.

The commands need walking on and are owner only; without walking they answer `<command> needs a task that can walk
(...)`. Eating itself is the survival kit's ([survival.md](survival.md)).

## Commands

| Command | What it does |
|---|---|
| `!food [n]` | hunt for n food items (1 to 64, default 8) within 48 blocks, then remembered herds within 200 blocks, then cook them. Example: `!food 8` |
| `!food [n] pen` | the same, and animals inside pens may be taken too, never below 2 adults of a kind per pen |
| `!food status` | the food carried, whether the food chore runs and why not, the herds near, the food stock, breeding |
| `!food herds` | the herds the bot remembers within 200 blocks |
| `!cook` | cook the raw food carried in a cooker of its own near home: a smoker or furnace of its own standing there, else one carried, from the home chests or crafted, set down outside every build and picked up after; coal out of the home chests when it carries too little. Over 256 blocks from home: in a furnace or smoker within 32 blocks of the bot |
| `!fish [n]` | fish at open water within 32 blocks until n catches (1 to 256, default 10), then cook the raw cod and salmon at a furnace near. Example: `!fish 10` |
| `!fish <m>m` | the same for m minutes (1 to 120): `!fish 5m`, `!fish 5 min` |
| `!fish status` / `!fish stop` | the catches so far and the rod; stop it (`!stop` does too) |
| `!shear [n] [colour] [r<radius>]` | shear the grown sheep within 16 blocks (radius 4 to 48) and in the pens within 24 of home, at most n (1 to 64), only that colour when given, and pick the wool up. Example: `!shear`, `!shear 3 red` |
| `!shear status` / `!shear stop` | the sheep near by colour, the shears and the last run; stop it |
| `!eggs [r<radius>]` | pick up the eggs on the ground within 16 blocks (4 to 48) and in the chicken pens within 24 of home. Example: `!eggs` |
| `!eggs status` / `!eggs stop` | the eggs lying near and carried; stop it |
| `!breed [type] [n]` | feed n pairs (1 to 8, default 1) of adult animals within 16 blocks so they breed. Example: `!breed cow 2` |
| `!breed pen here` | standing inside a pen: make it the pen the bot keeps (also `!breed pen x y z`, `!breed pen none`) |
| `!breed status` | the pen, its animals now, the breeding chore's last check and run |

`!get beef` and `!get food 6` start the same hunt ([get.md](get.md)); `!get red_wool 4` shears a red sheep before it
kills one. `!stop` ends a hunt, a fishing, a shearing, an egg round, a cook or a breeding,
`!pause` holds it; a fight, a flight or the night interrupts it and it goes on afterwards.

## What you see

- `!food 6`: `gathering 6 food items (cow 4+1 baby within 48; wild animals, pens left alone)`, then `food: 6/6 items
  from 2 cow; cooked 6 cooked_beef`. With `foodLeave` 2 the start says `keeping 2 wild of each`. With herds walked to:
  `food: 4/4 items from 2 cow (1 walk to remembered herds)`.
- `!food 6 pen` with only penned cows near: `gathering 6 food items (no wild food mobs; in pens cow 4+1 baby within
  48; wild animals, pens down to 2 of each)`.
- `!food status`: `food: 0 points carried (foodMin 10), auto on, day, next try in 512 s; cow 2 within 48; last chore:
  4 items (none_left); foodStock 40, ...; 1 herd(s) remembered within 200; autoBreed off, chorePen none`.
- `!food herds`: `food: 2 herd(s) remembered: 120 -60 4 (118 blocks, 3 min ago): cow 4 | ...` (wild counts, then
  `pen cow 3`).
- `!cook`: `cooking 8 beef in a furnace of mine set down near home and picked up after, about 2 min`, then `cooked 8
  cooked_beef in the furnace at 7 -60 9 (80 s, fuel 1 coal); furnace placed at 7 -60 9 and picked up again; food
  carried 64 points`. A furnace cooks an item in 10 s, a smoker in 5 s; the bot waits by it. The estimate counts the
  set-down and pick-up of a cooker of its own (15 s) and the take of fuel out of the home chests (10 s): on a Realm a
  cook said `about 60 s` and took 81 s before. A smoker it carries or
  finds in the home chests goes down for food before a furnace; more than 8 items are split over up to `smeltCookers`
  cookers of its own (smokers first, as `!smelt` splits). A cooker of its own already standing near home is used and
  left standing. The start line's plan counts the coal the cook takes out of the home chests first, so it says the
  split it runs; cookers it took out of the home chests go back into the chest they came from after the cook
  (`picked up 2 (2 back in the chests at home)`), one carried before stays carried.
- `!breed cow 1`: `breeding 1 cow pair`, then `breed: fed 1/1 cow pair, 1 baby so far, 2 wheat used`. A calf comes
  about 3 s after the second feed.
- `!breed cow 2` with three grown cows and a calf in the pen: `breed: fed 1/2 cow pairs, 1 baby so far, 2 wheat used;
  only 3 cows were ready within 16 blocks (not ready: 1 baby)`. When fewer pairs than asked were fed, the line says
  why: how many were ready and what the others were (babies, fed in the last 5 minutes, already in love), one that did
  not take the food or could not be reached, the rest on the other side of a fence, or the food running out.
- `!breed pen here`: `breed: chorePen 120 64 -30, pen 7 x 5 (35 cells), 4 cows + 1 baby; !set autoBreed on to breed
  it by itself`.

## What it does by itself

- **The food chore** (`autoFood`, on): by day, when the bot has nothing else to do and the food it carries is worth
  fewer than `foodMin` (10) points, it hunts near home and cooks what it gets. Cooked beef is worth 8 points, raw beef
  3, bread 5; rotten flesh, spider eyes, pufferfish and poisonous potatoes do not count. It starts only with time to be
  back before dusk, and only within 64 blocks of home (it walks to remembered herds within 128 of home). A hunt still
  going at dusk ends and the bot walks home. When it finds nothing it looks again 10 minutes later; it decides that only
  after it has seen the area round it for 2 seconds (right after a walk, a respawn or a teleport it looks again each
  second instead), and says `food: ... nothing to hunt within 48 blocks; I look again in 10 min`.
- **Fishing instead** (`foodFish`, on): when the chore finds nothing to hunt, it carries a usable rod and open water is
  within 24 blocks, it fishes instead, for 5 minutes at most and only when that and the walk are done by the hunt's
  back-by time (11000). It aims at about twice `foodMin` in fish (3 to 16 fish), counts only the fish, and cooks them
  after as a hunt does: `food: 0 food points carried and nothing to hunt within 48 blocks; fishing instead at the water
  6 blocks off, 4 fish or 5 min at most`. It never fetches a rod for this and never fishes at night. With no furnace
  within 32 blocks it says `food: 4 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home` and
  cooks them the next time it is within 32 blocks of home, by the cook's rules below.
- **Food during a long job** (`foodStock`, 40 points): once a job has run a minute and the food carried (loose and in
  carried shulker boxes) drops under the stock, the job waits while the bot takes food from the home chests (up to
  twice the stock), cooks raw food at a furnace near it, or hunts by day near home and cooks at home. Then the job goes
  on. 40 points is 5 cooked beef or 8 bread, about a night of healing. If nothing can be had it tries again 10 minutes
  later and the job goes on meanwhile; "nothing to hunt near home" counts only once the bot has seen home's area (at
  work farther out it looks again each second).
- **Food through a build** (decision 0154 addendum; [build.md](build.md) "Food through a build"): the stock above
  refills only within 64 blocks of home, so a build looks after its own food wherever its site is. Each fetch round at
  home takes food while fewer than `foodStock` points are carried. Under `foodMin` points carried the build's next step
  is a trip home for food alone; with no food at home it says so once and goes on. Starving (the food bar at 0) at
  health 6 or less with no food to be had, the build stops and says why instead of working on to death.
- **Cooking after a hunt or a fishing**: near home (within 64 blocks) it cooks as `!cook` does: in a cooker of its own,
  set down by the smelter's rules (2 blocks from anything of yours, never beside or under a build, outside every build
  of its own, a way out kept) and picked up after, the coal out of the home chests. With no fuel carried or loose at
  home it sets nothing down and says the fuel it lacks. With no spot for one of its own, or `cookFurnace` off, it uses
  a free furnace or smoker near home and says why. Far from home it cooks only at a furnace or smoker within 32 blocks
  of where it is, else keeps the raw meat (`!cook` at home cooks it). It never walks round the cookers of a kitchen:
  one that holds anything it did not put there is passed over from then on, after 2 such it leaves the rest alone, and
  its walks to a cooker are short ones with no digging.
- **The cook's fuel is kept**: while raw food is carried, the idle unload at home leaves a little coal or charcoal
  carried for it (1 for every 8 items, 4 at most), as it keeps what a `!get` brought.
- **Fuel**: coal and charcoal (8 items each), dried kelp blocks (20), coal blocks (80), planks and logs (1.5 each). It
  puts in one kind that covers the whole batch and adds more if it runs out.
- **The breeding chore** (`autoBreed`, off): with a pen set, by day every 10 minutes while a kind in the pen has fewer
  than 8 adults, it walks into the pen, feeds the ready pairs, walks out and closes the gate. It needs the food
  carried (2 per pair). A pen it cannot see and knows nothing about, it walks to and looks at; it says the pen is
  empty only after it has seen it.

## Pens and herds

**An animal standing inside a fenced area is a farm animal.** The bot never kills farm animals, except in the pen you
set (`!breed pen here` or `!set chorePen x y z`) or when you type `!food n pen`, and even then it leaves at least 2
adults of each kind in every pen. Babies are never killed. Wild animals (outside fences) may all be hunted, unless you
raise `foodLeave`.

A pen is an area closed by fences, walls or fence gates (open or closed), at most 25 x 25, on one level.

### The pen gate

Every walk through a pen's gate keeps the animals in: the shearing, the eggs, the milk, the breeding, the hunt in a
pen, a fight that chases into one, `!goto` and the walk home. For each pass the bot:

1. **Puts away the food animals follow.** Holding wheat, seeds, carrots and the like, it takes another slot in hand at
   the gate, so the animals stop following it there.
2. **Waits for a clear gate.** It opens the gate only when no animal of the pen stands within 2 blocks of it, and waits
   up to 5 s at the gate. If one stays, it leaves that animal or egg for now, and the next one tries again. A line
   says why, at most once a minute: `pen: the gate at 20264 95 -462 stays shut, a chicken 0.8 from it`.
3. **Shuts the gate at once.** It closes the gate as soon as its body is through, before it walks on. On a test
   server the gate stood open about 0.75 s a pass, where it was 1.1 s before.
   When a walk stops just past the gate or is cut short (a fight takes over its chase, a pickup ends there), the bot
   closes the gate itself about half a second after its body is clear of the gateway, within reach. If it is not back
   within 30 s, it says the gate was left open. Before a fight takes the bot away from such a gate, it shuts the gate
   first, stepping out of the gateway to the side it stands on (log: `pen: the gate at ... a walk left open is shut
   before the fight`). On a Realm a gate stood open 64 ticks while the bot fought in its gateway.
4. **Checks the count.** A second after the gate shut, it looks for any animal of the pen that is now outside. If one
   got out, one line says so: `pen: a chicken got out by the gate at 20264 95 -462; not chased`. The bot does not
   chase or kill it.

**Only real danger opens a crowded gate.** With an animal at the gate, the bot opens it at once only when it is itself
in danger: its health is under `fleeHealth`, or a creeper with its fuse lit is within 6 blocks
(`goto: the gate (...) opened at once (health 5.0, under 8), a chicken 0.4 from it`). A hostile near the gate, a fight's
chase, the flee, a run to shelter or home is no reason: the bot waits at the crowded gate like any walk, then crosses
another way (below) or fights from where it stands (`goto: waiting at the gate (...): a sheep 1.0 from it (a zombie
6.3 off: no danger to me, the gate stays shut)`). On a Realm a chicken and a sheep got out by gates opened at once for a
zombie 6 blocks off and a phantom. Through a clear gate such a walk goes at once with its hand as it is. The gate is
still closed behind, and an animal that got out is still said.

**No chore crosses a pen's fence.** Walks the bot makes by itself for a chore (the pickup after a guard's fight, the
walk to experience orbs for Mending) never go into a pen that holds animals, nor out of one: what lies on the other side
of the fence is left where it lies (log: `collect: white_wool at ... not walked to (it lies in the pen at ... (no chore
walks into a pen)): left where it lies`). On a Realm the pickup after a fight walked into a pen for wool, and the orb
walk then left it by the gate as a sheep went out. A job that works in the pen (shearing, eggs, milk, breeding, the
hunt in a pen) and your own commands still go in.

Every walk closes a pen's gate behind it, even with `closeDoors` off. Even standing in the open gateway, the bot does
not stop animals: in a test, chickens and lambs slipped past it.

### Out of a pen, and in, past an animal at the gate

Chickens like to rest right against the inside of a gate, and an animal there does not move off by itself. The bot
never opens a gate on it. To get out, it tries these in turn:

1. **Waits a moment where it stands.** It does not walk up to the gate and stand pressed against the animal (pressed
   against a shut gate, a chicken ended half outside it in a test).
2. **Lures the animal away.** If it carries a food that every animal at the gate follows (seeds for chickens, wheat
   for cows and sheep, and so on), it holds it at a spot where the animals end up away from the gate. An animal comes
   to food held up to 12 blocks off and stops about 2 blocks short of it. Behind a fence it walks to the fence in line
   with the food, so from outside the bot does not stand straight out from the gate: the animal would stay at it. The
   bot picks the spot it reaches soonest whose animals end more than 3.5 blocks from the gate, else one where they end
   more than 2 off. When no animal is within that distance of the gate (the walk's own rule is 2: the margin keeps an
   animal drawn just past 2 from coming back while it walks), it puts the food away and walks out, waiting at most a
   second at the gate. When the bot cannot lure (no such food, or no spot that draws the animals off the gate), its log
   says why.
3. **Steps over the fence.** It needs a block it can dig again at once: dirt and the like, or stone and cobblestone
   when it carries a pickaxe. Where no animal stands within 2 blocks (in a crowded pen it waits up to 10 s for such a
   place), it puts the block by the fence and stands on it, jumps over the fence, and digs the block again from the
   other side. The block stands only for that moment.
   Left standing, it would let animals out: in a test, 7 and 9 of 10 animals crowded round such a block for 30 s
   climbed out over the fence. It never steps where a roof, an eave or a slab hangs 3 blocks or less above the fence or
   the floor on either side of it: the jump would hit it. If a step fails, it tries another place along the fence, up
   to 3 places. The block it dug drops on the far side of the fence, out of reach. The bot picks it up the next time it
   is on that side.
4. **Steps aside, and tries the gate again.** It picks a spot 3 blocks or more from the gate that a short check shows
   it can reach. It does not aim at a spot inside a shelter it cannot reach.
5. **Opens the gate anyway only with a real need.** That is being hungry (food 6 or less) with no food carried, or
   being hurt (health 6 or less). One line says so: `pen: I opened the gate at 20264 95 -462 with a chicken 0.3 from
   it (hungry with no food carried, food 4)`. Otherwise it stays in the pen and says why: `pen: I stay in the pen at
   20265 95 -458: a chicken 0.3 from it at its gate; no wheat_seeds to lure chicken; ...`. Give it seeds or dirt, or
   move the animal.

To get in when an animal sits at the gate, the shearing, milking, breeding, egg pickup and hunt do the same from
outside, once a run for each pen: the lure along the fence, then the step over the fence. When the bot carries a
block to step on, or a food that the animals at the gate follow, these jobs do not wait at the crowded gate first: the
lure and the step come at once. An egg lying
on a pen's fence is picked up from outside, never waited for at the gate. A `!goto` or the walk home
whose way runs through such a gate crosses it the same way once, in or out, and walks on.

Where it can, the job is done over the fence instead. The bot shears, milks and feeds (for breeding) an animal that
stands by the fence from outside the pen. An animal that follows the food comes to the fence by itself when the bot
holds its food.

**What the end line says.** When the gate stays crowded, the job says so, not some other cause: `shear: no sheep
sheared; 4 sheep behind the crowded gate at 20264 95 -462`, `milk: 1 milk bucket carried (1 from a cow); the other 1
not milked: 1 cow behind the crowded gate at ...`, `breed: none fed this time: 2 sheep behind the crowded gate at ...
(kept shut for the animals in it)`, `eggs: none picked up of 2 seen; 2 eggs behind the crowded gate at ... (out of
reach over the fence)`. Such a run counts as done, not failed, in the away notes: keeping the animals in was the
choice. Wool that a shearing over the fence dropped inside the pen is picked up through the gate. Experience orbs lying
in a pen behind a crowded gate are left: the bot does not wait at the gate for them. If the gate is
crowded, the wool is left and said: `2 wool left in the pen at ... (its gate crowded)`. That clause is checked again
at the end of the run: wool the bot picked up after it got into the pen is not said as left. `picked up N wool` in the
log counts wool only (an egg picked up on the way is not wool).

### Animals in pens are not killed by other jobs

`!kill sheep` and the hunt a `!get` runs (wool, leather, meat) never kill an animal in a pen, or one pressed against its
fence or gate. They take wild animals only. When the only ones near are penned, the end line says so:
`kill sheep: 0/1, the 4 sheep near are in pens (!kill sheep <n> pen takes from a pen down to 2)`. `!kill sheep 1 pen`
takes from pens too, always leaving 2 adults of the kind in each pen. When a `!get` for wool finds the sheep or their
wool behind a crowded gate, it stops and says so. It never kills a sheep for that wool.

A hunt (`!food`) picks up the drops of each kill before it makes a new one. When the drops lie behind a crowded pen
gate and the bot cannot get in, the hunt ends and says where they lie. It kills no other animal for them. A penned
animal the bot cannot reach over the fence is not given up at once: the bot gets into its pen past the crowded gate
(once a pen) and goes for it again.

The bot remembers where it saw herds (kept on disk with the world cache), and when nothing is left within 48 blocks it
walks to the nearest remembered herd within 200 blocks, up to 4 times a job.

### Setting up a pen for breeding

1. Go inside the pen and say `!breed pen here`. The bot answers with the pen's size and animals, or `breed: no
   fenced pen at ... (a fence, wall or gate all round, at most 25 x 25; stand inside it); chorePen not changed`.
2. `!set autoBreed on`, and give the bot the food: wheat for cows, sheep and mooshrooms; carrots, potatoes or beetroot
   for pigs; seeds for chickens; dandelions or carrots for rabbits.
3. `!breed status` shows the pen, its animals and what the chore did last. The food chore may also take that pen down
   to 2 adults of a kind, so the pen refills and feeds the bot.

## Fishing

`!fish 10` walks to a bank by open water, holds its best rod, casts and reels in at the bite:

```
!fish 10
fishing 8 catches from the stand at 12 -60 1 (5 blocks of walk), casting to 12 -61 7
fish: done: 8 catches in 2.4 min (6 cod, 1 nautilus_shell, 1 bowl); of them 1 treasure, 1 junk; a catch every 18 s; the rod got 48 uses back by Mending
```

The end line stays under about 180 characters: when it would be longer it leaves out the catch rate first, then the
Mending part, then the treasure and junk count, never the catches or what became of the raw fish. Idle, `!fish status`
says the last one after `last:` (`fish: idle; rod 384 uses left, Mending; last: done: 3 catches in 35 s ...`); once no
raw fish is carried any more its promise to cook them at home reads `none left raw`.

- **Where it stands and how it casts**: the hook does not go where the eye looks. It is thrown from a little under the
  eye and comes down 3 or more blocks past the cell the look points at (from a bank a block over the water: about 13
  blocks out with the look level, 8 at 20 degrees down, 3 at 60), and its path runs under the eye's line. So the bot
  works the cast out over the blocks round it before it chooses: the stand is a dry cell on solid ground by water (the
  water's top at most 4 under the feet), and the cast is a look whose hook comes down in the water clear of every block
  on its way (a bank's edge, a ridge, a block beside the feet) and floats where the water is 2 deep and goes on round
  it. A pond too small for that, or a bank from which every cast would land on the bank, is not chosen.
- **Which stand**: of up to 8 stands that work, the nearest by walk: each is probed by a short walk plan with no
  digging, nearest first, until none left can be nearer. A stand no such walk reaches (a cell walled in by fences or
  trapdoors, a planter, a ledge) is passed over and left for the session (the log names it). When the walk to the
  chosen stand fails anyway, the next stand is tried, up to 3 a job. The end line's time counts the walks and the
  looks with the casts, and the cook after them, whose share is said with what it cooked (`cooked 4 cooked_cod (51 s
  of it)`).
- **The bite**: the server sends the hook entity's `fish_hook_hook` event when a fish takes the hook (its
  `fish_hook_bubble`, `fish_hook_tease` and `fish_hook_position` events come before it as the fish swims up). The bot
  reels in on that event, not on the hook's motion or a sound. A cast with no bite in 60 s is reeled in and cast again.
- **A stand that does not work**: after 3 casts in a row with no bite (the hook not in the water, or no bite in 60 s)
  the bot leaves that stand (and the cells beside it) for an hour and goes on from the next stand or bank of the same
  water, up to 3 stands a job. The log says where each dry cast came down and floated. Another `!fish` or the chore
  meanwhile chooses another stand of the same water, not the one left.
- **The catch** is counted by what arrives in the inventory after the reel: fish (cod, salmon, tropical fish,
  pufferfish), treasure (an enchanted book, a bow, an enchanted rod, a saddle, a name tag, a nautilus shell) and junk
  (the rest: a bowl, leather, a stick, a lily pad ...). All of it is kept; the end line says how many of each.
- **The rod**: the best usable one: Lure first, then Mending, then the least worn; never one worn down to
  `toolWearLimit`. With none carried it takes one from the chests at home when home is in reach. Each catch costs the
  rod one use, and with Mending its own orbs give it uses back: the end line counts them.
- **Cooking**: raw cod and salmon are cooked after the fishing as after a hunt (near home in a cooker of its own).
  With none there (or no fuel carried) the end line says so: `...; 3 raw fish kept (no furnace or smoker within 32
  blocks); I cook them at home`; the food chore cooks them the next time the bot is at home with fuel. It never
  crafts a furnace out in the wild for this.
- **How long**: with a plain rod a bite comes 8 to 29 s after the cast (17.5 s on average over 8 casts), the catch is
  carried under a second after the reel, so about 3 catches a minute; Lure makes the bites sooner. Each catch's orbs
  gave a Mending rod about 6 uses back, far more than the one use a catch costs.

`!pause`, a fight, a flight or the night interrupt it; it walks back to the bank and fishes on afterwards, the catches
kept.

## Shearing

`!shear` shears every grown sheep with wool near the bot and in the pens at home, and picks the wool up:

```
!shear
shearing 2 sheep of 2 near
shear: 2 sheep sheared (1 white, 1 red), 5 wool picked up (3 white, 2 red) in 12 s, 4.0 s a sheep; left: 1 lamb, 3 sheared; shears crafted from 2 iron ingots; shears 236 uses left
```

- **Which sheep**: grown ones with wool, within 16 blocks of the bot (or the radius given) and, near home, the sheep in
  a pen within 24 blocks of home. Lambs and sheep already sheared are left; the end line counts them. A sheep in water
  or over a drop is not walked to. A colour (`!shear red`, `!shear light_gray`, also `silver` and `grey`) takes that
  colour only.
- **Never a hit**: the bot holds the shears and uses them on the sheep (a right click), as a player does. It never
  attacks a sheep for its wool here; the sheep stays, grows its wool back by eating grass and can be shorn again.
- **The wool**: a sheep drops 1 to 3 wool of its colour; the bot picks it up round the sheep before the next one.
- **The pen**: it goes in and out by the pen gate rule ("The pen gate" above) and closes the gate again after each
  pickup. A sheep that slips out anyway is said and not chased. The log line for the walk out counts the gates by the
  world (`shear: left the pen (1 gate closed)`, `...; a gate still open at x y z`), and says `stayed in the pen
  (<why>; ...)` when the bot did not get out.
- **A hostile near** (at night): the bot stands where it is up to 10 s for it to go, or for the guard's fight, then
  shears on; the fight's pause is no end either, the job goes on after it. It stops (`hostile`) only when the hostile
  stays, or after 4 such stands in one job. On a Realm night shearings ended at the first hostile after 2 of 14 and 1
  of 14 sheep before.
- **The count**: a sheep the world shows sheared counts even when a fight cut the pass right after the click, and the
  wool counted is what came into the inventory since the command (wool the guard's pickup brought in too). On a Realm a
  shearing of 2 said `1 sheep sheared` before.
- **The shears**: the best pair carried, else one from its boxes or the chests at home, else it crafts a pair from 2
  iron ingots it carries. With none to be had it refuses before it starts; shears in the home chests out of reach are
  said (`!get shears` there). Unbreaking or Mending first, then the least worn; never a pair worn down to `toolWearLimit`.
  A shearing costs the shears one use (238 in all).
- **How long**: on a test server about 4 s a sheep in a pen of 7 x 7 (the craft and the walk in counted in the first),
  9 to 11 s for a single sheep from 6 blocks off.

## Eggs

`!eggs` picks up the eggs (white, brown and blue) lying within 16 blocks of the bot and in the chicken pens within 24
of home:

```
!eggs
picking up eggs: 5 eggs (4 egg, 1 brown egg)
eggs: 5 eggs (4 egg, 1 brown egg) picked up in 9 s, 1.8 s an egg; 19 carried
```

- A pen is entered and left by the pen gate rule ("The pen gate" above), and its gate is closed again after the pickup.
- A hostile near stands the job as for the shearing (up to 10 s, 4 times a job; a fight between is no end). The end
  line counts the job as a whole by the world: the eggs that came in since the command over every pass, every egg seen
  once (on a Realm `eggs: none picked up of 1 seen` came after a first pass took 2). An egg laid after the bot's last
  look is said as new, not as one it failed to reach: `...; 1 left lying, new since I looked`.
- Eggs are kept: they are never thrown as junk (cake and pumpkin pie need them). They stack to 16, so a full stack
  takes a new slot; with no room for an egg the rest are left lying and the end line says how many.
- Eggs the bot threw itself are not picked up again.
- After `!eggs` or `!breed` it walks home only when the job started within 64 blocks of home; no walk home the bot
  makes by itself is longer than 256 blocks (it stays and says once that home is too far: `!home go` walks there).
- **By itself** (`autoEggs`, off by default): by day, idle within 24 blocks of home, with eggs lying in that area and
  room for them, it picks them up, then waits at least 30 s (10 min after a run that picked up none).
- **How long**: about 2 s an egg on a test server (5 eggs, 4 in a pen of 5 x 5 and 1 loose, in 9 to 11 s).

## Settings

Change with `!set <name> <value>`, for example `!set autoFood off` or `!set chorePen 120 64 -30`.

| Setting | Default | What it changes |
|---|---|---|
| `autoFood` | on | the food chore may hunt by itself, and a long job may stop to refill its food |
| `foodMin` | 10 | the chore hunts when the food carried is worth fewer hunger points (0 to 200) |
| `foodFish` | on | with nothing to hunt near, the chore fishes instead when it carries a rod and open water is within 24 blocks |
| `foodLeave` | 0 | wild adults of each kind left alive within 48 blocks (0 to 16); raise it near a farm whose fences the bot does not see as a pen |
| `foodStock` | 40 | food points a job of a minute or more keeps carried (0 to 400; 0 = a job never stops for food) |
| `cookFurnace` | on | with raw food and no cooker of its own near home, set one down (carried, from the home chests or crafted from 8 cobblestone) outside every build and pick it up after the cook; off: a free cooker near home only |
| `autoEggs` | off | by day, idle at home: pick up the eggs on the ground within 24 of home (a chicken pen: in through the gate, closed behind) |
| `autoBreed` | off | breed the pen's animals by itself |
| `chorePen` | none | the pen (a block inside it) the breeding chore keeps and the hunt may take down to 2 of a kind; `!breed pen here` sets it |

## When it fails

| Reply | What it means, what to do |
|---|---|
| `food: 5/6 items from 2 cow, nothing left to hunt within 48 blocks (keeping 2 of each)` | no more animals it may take near; lower `foodLeave`, add `pen`, or go elsewhere |
| `food: stopped after 2/6 items` | `!stop` or another command ended it |
| `food: no herds remembered within 200 blocks` | it has seen no herd near |
| `usage: !food [n 1..64] \| status` | n is 1 to 64 |
| `cook: no raw food` | nothing to cook |
| `fish: no open water within 32 blocks a cast reaches (2 deep, a dry bank by it)` | take it to a pond, a river or the sea; the hook floats where the water is 2 deep for 0.7 blocks round it, so a pond needs 3 x 3 of water 2 deep when its water is level with the bank (the top a block under the feet); a pond whose water lies lower needs 4 x 4 (its top 2 or 3 under the feet) or 5 x 5 (4 under) for the cast to clear its edge, and the water's top may be at most 4 under the feet |
| `fish: no stand within 32 blocks casts into the water (12 stands tried); the nearest open water is at x y z, 9 blocks off` | water was found, but no place to stand casts into it (a narrow arm, water under a roof or walled in); a stand whose cast fails passes over the stands round it (2 blocks), so farther water is reached before the 48 tries run out. `!goto` nearer the water you mean, then `!fish` |
| `...; N stands whose casts did not reach the water left for an hour` | every stand of that water near was tried in the last hour: try another pond, or a bank not beside those |
| `fish: no stand by the water within 32 blocks that I can walk to without digging (3 stands tried: ...)` | every stand near is walled in or out of a short walk: open a way, or take it to other water |
| `fish: no fishing rod (carried or in the chests at home)` | give it a rod (3 sticks and 2 string) |
| `fish: my fishing rod is worn down to toolWearLimit (N uses kept)` | mend or repair the rod, or give it another |
| `fish: the casts from x y z, x y z and x y z do not reach the water: 2 catches in 3 min ...` | 3 casts in a row had no bite from each of 3 stands (the hook on land, or no fish in 60 s); those stands are left for an hour. The log's `fish: not in the water from ... (aimed ...; it came down at ..., was at ... (block) at the look)` lines say where the hook went |
| `fish: ...; 3 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home` | nothing to do: the food chore cooks them at home (with fuel carried); or `!cook` at a furnace |
| `usage: !fish [n 1..256 \| <minutes 1..120>m] \| stop \| status` | the count or the minutes |
| `cook: no furnace or smoker within 16 blocks of home` | no cooker of its own to be had (none carried, at home or craftable) and none free near home: give it a furnace, a smoker or 8 cobblestone, or place one |
| `cook: no fuel for 8 beef: 1 coal or charcoal (or 6 planks or logs) wanted; none carried and none loose in the chests at home` | nothing was set down: give it fuel or put some in a home chest |
| `cooked 8 cooked_beef in the furnace at x y z (80 s, fuel 1 coal) (no free spot for one of mine by home (...))` | no cell for a cooker of its own 2 from your things and outside every build: it used a free one of yours; leave a little open ground by home |
| `cook: no furnace or smoker within 32 blocks; the raw food is kept (!cook cooks it at home)` | after a hunt far from home: `!cook` at home |
| `cook: no fuel (coal, charcoal, planks, logs, dried kelp blocks)` | give it fuel; it says what it cooked first, if anything |
| `cook: the furnaces there hold things that are not mine` | every furnace or smoker near holds an input, fuel or output it did not put there; it never takes or burns what is yours: empty one, or place one for it |
| `cook: the input left the furnace at X Y Z: something pulls from it (2 beef gone)` | a hopper or minecart it could not see takes from that furnace; it leaves that one alone from now on |
| `cook: timeout in the furnace` | the furnace stopped cooking with fuel in it; check the furnace |
| `breed: no wheat for the cows (2 per pair): hand me 4, or !bring wheat 4 from the chests at home` | give it the kind's food; nothing was started |
| `breed: no two cows ready within 16 blocks of me or in the pen at X Y Z (babies, and parents fed in the last 5 minutes, do not count): call me to them and try again` | wait 5 minutes or bring it nearer; a pair must be on the same side of every fence. It looks round itself first, then in the pen set with `!breed pen here` when that pen is within 48 blocks; nothing was started, so no failed job is noted |
| `shear: no sheep sheared; no sheep to shear within 16 blocks or in the pen at home (1 lamb, 3 sheared)` | every sheep near is a lamb or already sheared: wait for the wool to grow back (they eat grass), or call it to other sheep |
| `shear: no shears (carried, in my boxes or at home) and no 2 iron ingots to make some` | give it shears or 2 iron ingots; nothing was started |
| `shear: no shears carried or in my boxes (2 in the chests at home, out of reach from here: !get shears there) and no 2 iron ingots to make some` | the home chests hold shears but the bot is away: `!get shears` near home, or bring it a pair |
| `shear: no sheep sheared; the sheep near were not sheared (the server refused)` | the server refused the click (a lamb that looked grown, a sheep just sheared); those sheep are left for 30 s |
| `shear: ...; stopped for a zombie 7 blocks away` | a hostile came near and the fight took over; `!shear` again when it is over |
| `shear: ...; the shears wore down to toolWearLimit` | the pair reached `toolWearLimit` during the run: mend or repair it, or give it another |
| `usage: !shear [n 1..64] [colour] [r<radius 4..48>] \| stop \| status` | the count, the colour word or the radius |
| `eggs: no eggs on the ground near me or by home` | no eggs lying in reach: chickens lay one every 5 to 10 minutes |
| `eggs: ...; 3 left lying (no room: eggs stack to 16)` | no room for another egg: empty some slots |
| `eggs: ...; stopped for a zombie 7 blocks away` | a hostile came near; `!eggs` again when it is over |
| `breed: the cows did not take the food` | the animals refused; try again later |
| `breed: the wheat I carry could not be put in my hand (the hotbar move was refused): none fed` | the server refused the move into the hotbar; nothing was fed and the bot did not walk; try again |
| `breed: stopped after 0/1 pairs` | `!stop` or another command ended it |
| `food while building <label>: 0 food points carried (under foodMin 10), and the home chests hold no food: put food in a home chest (...)` | a build ran low and home has no food (by the chest memory; `!chests scan` reads them again); the build goes on |
| `food while building <label>: ..., and the last trip home for food brought none: bring me food (...)` | a food round found less than the chests were thought to hold; no food round again for 10 minutes |
| `food while building <label>: ..., and this build makes no trip home for food (...): bring me food (...)` | a build of one section with all its blocks in hand makes no rounds; bring it food |
| `build <label>: stopped at N / M placed ...: starving with no food at home or carried: put food in a home chest and !build resume` | the bot starved at health 6 or less with no food anywhere it could get; give it food or put some at home, then `!build resume` |
| `!food status` shows `no hunt at time of day 11400 (...)` or `no hunt 200 blocks from home (within 64 only)` | the chore hunts only by day with time to come back and near home; your own `!food` is not held to this |

## What it does not do

- Crops are `!farm`'s. It does not fish from a boat, in the Nether, or through ice.
- It does not dye sheep, and shears no sheep by itself (only `!shear` and `!get <colour>_wool`); the eggs chore is
  off until you turn `autoEggs` on. It does not hatch eggs.
- A pen bigger than 25 x 25, on a slope whose fence steps up, or not fully loaded is not seen as a pen (its animals
  count as wild); a barn without any fence, wall or gate neither.
- The food chore does not hunt farther than 64 blocks from home, nor at night.
- It waits at the furnace while it cooks; it does not load the furnace and come back later.

How it works: [dev/food.md](dev/food.md). Decisions 0019 (hunting and cooking), 0027 (herds, pens, breeding), 0139
(food through a long job), 0154's addendum (food through a build).
