# Getting items: `!get`

`!get <item> [n]` is the one command for new things: the bot works out whether the item is gathered, mined, hunted,
farmed or crafted and does it. When its inventory fills on the way it makes room and goes on.

## What to type

| Command | What it does |
|---|---|
| `!get <item> [n]` / `!get [n] <item>` | get n of the item: `!get 20 oak_log`, `!get coal 4`, `!get wheat` |
| `!get iron 8 coal 16` / `!get 8 iron and 16 coal` | several ores or mined blocks in one trip ("Several ores in one trip") |
| `!get ores 32` | 32 blocks of any ore, in one trip |
| `!get stone_pickaxe`, `!get bed`, `!get kit` | an item a recipe makes, from nothing ("Items a recipe makes") |
| `!get stop` | stop the job `!get` started (else any running gather, mine, food or farm job) |
| `!get status` | what the job is doing, and the last time the inventory filled |

**n is always n more** than the bot has: `!get oak_log 32` with 34 logs carried gathers 32 more (66 carried at the
end), as `!get cobblestone 64` mines 64 more. The same for the mined, hunted and farmed items, and for an item a recipe
makes (`!get iron_ingot 8` smelts 8 more); with no count, a recipe item already carried is enough (`already
carried`), and `!get kit` counts what is carried. The default amounts: 16 logs, 8 ore or blocks, 6 food, the whole
field once. A count above what the command can do is
cut to it (2304 logs, 9216 blocks, 64 food) and the reply says so:
`getting 9216 sand: ... (asked 20000, at most 9216)`.

`!get` runs the matching command for you as if you had typed it (`!gather`, `!mine`, `!food`, `!kill`, `!farm`), so
`!stop`, `!pause`, `!status` and that command's own replies work as usual. Those commands still work on their own.
Near home `!get` takes the item from the chests at home first and makes only the rest ("One item from the chests at
home" below); a tool, a weapon or armour only plain, never an enchanted one. To have stored things brought to you, use
`!bring` ("`!get` or `!bring`").

## What you see

| You type | The bot says |
|---|---|
| `!get 20 oak_log` | `getting 20 oak_log: gathering oak wood`, then the gather's replies (`gathering 20 oak logs (no chest: keeping them)`, `gather done: 24/20 oak logs gathered, 24 carried`): only oak logs count and only oaks are felled |
| `!get 20 log` | `getting 20 logs: gathering wood (any log kind counts)`, then `gathering 20 logs ...`: any tree is felled |
| `!get 32 oak_log` with 34 oak logs carried | `gathering 32 oak logs more than the 34 I carry (no chest: keeping them)`, then `gather done: 32/32 oak logs gathered, 66 carried` |
| `!get coal 4` | `getting 4 coal: mining coal_ore`, `mining 4 coal_ore/deepslate_coal_ore`, `mine coal: 4/4 done` (the end line names the item asked for: `!get cobblestone 64` ends `mine cobblestone: 64/64 done`) |
| `!get coal 4` with coal stored at home, near home | `getting 4 coal: from the chests at home (64 there)`, then `get coal: took 4 coal` |
| `!get coal 4` with coal stored at home, far from home | `getting 4 coal: the chests hold 64 (!bring coal 4 fetches it); mining coal_ore anyway`: it mines where it is (`getSuggestsBring`) |
| `!get wheat` | `getting wheat: farming wheat (one round of the field)`, `farming r=8 around ...`, then `get wheat: 81 wheat harvested (81 crops in all), the field is done` |
| `!get iron 8 coal 16` | `getting 8 raw_iron, 16 coal: mining iron_ore, coal_ore in one trip`, `mining in one trip: 8 iron_ore, 16 coal_ore`, at the end `mine iron+coal: iron 8/8, coal 16/16 done` |
| `!get ores 32` | `getting 32 ores: mining every ore kind in one trip (n blocks of any ore)`, `mining 32 ores (every kind)`, `mine ores: 32/32 done` |
| `!get bread` | `get: I do not know how to get bread; I can get: wood, ores (coal, iron, gold, copper, diamond, redstone, lapis, emerald, `ores`), stone, dirt, sand, gravel, clay, flint, snow, food (beef, pork, mutton), string, crops (wheat, carrots, potatoes, beetroot)` |
| `!get dragon_egg` | the same, fitted to one chat reply: the list ends at a whole word and says the rest as `and N more` (`..., string and 1 more`); a name longer than 40 characters is shortened with `...` |
| `!get stop` | `stopped mine coal_ore 2/4 (dig, 0 skipped)`, or `get: nothing to stop` |
| `!get status` | `get: 4 coal via !mine coal_ore 4: mine coal_ore 2/4 (dig, 0 skipped); stash: 1 attempts (1 ok, 0 full), last: shulker box at ...: moved 1728 cobblestone in 27 requests (28 on the shared Containers), picked up again, box full`; `get: idle`; `get: idle (last: 8 oak_log via !gather 8)` |

## Catalog

The words `!get` knows (also with `minecraft:` and in the plural):

| Item words | How | Runs | What counts |
|---|---|---|---|
| wood, log(s), tree(s), timber | gather | `!gather n more` | logs; any log kind counts |
| oak, oak_log, oak_wood, birch, spruce, jungle, acacia, dark_oak, mangrove, cherry, pale_oak (and `_log`, `_logs`, `_wood`) | gather | `!gather n more <kind>` | `<kind>_log`; only that kind counts and only its trees are felled (with none near: `no oak trees within 48 blocks (only oak logs count; !get log takes any kind)`) |
| coal, coal_ore, deepslate_coal_ore | mine | `!mine coal_ore n` | coal |
| iron, raw_iron, iron_ore, iron_ingot | mine | `!mine iron_ore n` | raw_iron (`!get iron_ingot` also smelts: "Items a recipe makes") |
| gold, raw_gold, gold_ore | mine | `!mine gold_ore n` | raw_gold |
| copper, raw_copper, copper_ore | mine | `!mine copper_ore n` | raw_copper |
| diamond(s), diamond_ore | mine | `!mine diamond_ore n` | diamond |
| redstone, redstone_dust, redstone_ore | mine | `!mine redstone_ore n` | redstone |
| lapis, lapis_lazuli, lapis_ore | mine | `!mine lapis_ore n` | lapis_lazuli |
| emerald(s), emerald_ore | mine | `!mine emerald_ore n` | emerald |
| quartz, nether_quartz_ore | mine | `!mine quartz_ore n` | quartz |
| stone, cobble, cobblestone | mine | `!mine stone n` | cobblestone |
| dirt, sand, red_sand, gravel, clay, andesite, diorite, granite, tuff, calcite, netherrack, obsidian, deepslate | mine | `!mine <block> n` | the block (clay: clay_ball, deepslate: cobbled_deepslate) |
| snowball(s), snow | mine | `!mine snow n` | snow blocks and snow layers dug with a shovel, counting blocks dug; a snow block drops 4 snowballs (a layer fewer); snow blocks and layers are crafted from them, never got |
| flint | mine | `!mine gravel n` | gravel dug (flint drops from about 1 in 10 gravel) |
| food, meat, beef, steak, pork(chop), mutton, chicken, rabbit | hunt | `!food n` | any food animal counts |
| string, cobweb | hunt | `!kill spider n` | spiders killed |
| wheat, seeds, wheat_seeds, carrot(s), potato(es), beetroot(s), beetroot_seeds | farm | `!farm` | the whole field once (until nothing is left to do), or until n of that crop were harvested |
| melon(_slice), pumpkin, sugar_cane (cane, reeds), sweet_berries (berries), cocoa(_beans), nether_wart | farm | `!farm 16 <crop>` | that crop alone within 16 blocks, once (docs/farming.md "Other crops"); counts the items picked up: `get sugar_cane: 9 picked up (6 harvests)` |
| ores, ore, all_ores, every_ore | mine | `!mine ores n` | every ore kind, n blocks in all (no quota per kind) |
| anything else | - | - | an item a recipe makes is crafted ("Items a recipe makes"); else the reply lists what the bot can get |

Blocks are mined like ores: the nearest one the bot knows, tunnelling to it under the mining safety rules
(docs/mining.md); with `mineSeenOnly` on, only ore it has seen an open face of.

## Several ores in one trip

`!get <item> n <item> n ...` (the count before or after each item; `and` and commas are ignored) where every item is
mined (ores and plain blocks) becomes one `!mine` job: one trip, the nearest block of any kind still short first, so the
bot does not walk the same ground twice. A kind drops out when its count is met; the job ends when every count is met
or nothing is left. `!status` shows `mine: iron 5/8, coal 16/16, diamond 0/4 (dig, 0 skipped)`. Wood, food or a crop
among several is refused: `usage: !get <item> n <item> n ... (several items in one !get are ores and mined blocks
only (oak_log is gathering oak wood))`. In plain speech, "get me 8 iron and a stack of coal" does the same.

## Items a recipe makes

An item the catalog does not know but a recipe makes (`!get stone_pickaxe`, `!get crafting_table`, `!get bed`), and
`!get kit` (`!get kit iron` or `iron kit` for the iron kit), start a job that gathers, mines, hunts, smelts and crafts
one step after the other from what the bot has, planning again after each step:

    getting stone_pickaxe: first !gather 3
    get stone_pickaxe: done in 43 s, 4 steps (gather 3, craft wooden_pickaxe 1, mine stone 3, craft stone_pickaxe 1)

- **Smelting**: `!get iron_ingot [n]` (also `gold_ingot`, `copper_ingot`, `glass`) mines the raw ore, sets a furnace
  down and smelts (plain `!get iron` still mines raw iron). `!get furnace` crafts one from 8 cobblestone and sets it
  down. Iron items (`!get iron_pickaxe`, `bucket`, `shield`, `iron_sword`, the armour pieces) go through it. A target
  worn (armour, the shield in the offhand) counts as carried. A tool worn down to `toolWearLimit` uses (the Digger never
  picks it) does not count as carried for n (Track RF57): `!get iron_shovel 2` with a worn shovel and one fresh one
  carried gets 1 more, as the plan counts; before, the count took the worn one in and the craft made one too many.
  A `!get` done by one craft says its end line to the panel only: the craft's own line (`crafted 1 shield ...`) is the
  one in the chat (before, two lines for one step).
- **A bed**: `!get bed` ends by setting the bed down where the bot sleeps; a bed already there counts. A hunt that finds
  no sheep within 32 walks to the nearest flock it remembers (two at most), and with none left searches once, out
  along the axes up to 96 blocks for at most 300 s (`looked for sheep: walked 412 along the axes in 240 s, none seen`,
  or `..., one seen 71 off`). The iron kit ends with a bed too, when it can.
- **Wool**: `!get red_wool 4` (also a bed's white wool) shears a sheep of the colour before it kills one: with a grown,
  woolly sheep of the colour within 16 blocks or in a pen at home, and shears carried, in its boxes or at home (or 2
  iron ingots to craft a pair), the step is `shear 2 red` (about 2 wool a sheep; [food.md](food.md) "Shearing"). A
  shear step that brought none of the colour makes the job hunt for it after (`kill sheep 4`), as before. With no sheep
  of the colour but its dye carried (`red_dye`), it crafts the wool from white wool and the dye, shearing the white
  wool first when it can; it never makes the dye for this.
- **Worn tools**: a tool near its wear limit (`toolWearLimit`) is replaced before the step that needs it. The crafting
  table it sets down is picked up before it walks off and at the end (within 16 of home it stays). A furnace it set
  down is used again within 64.
- **The night**: at dusk the job ends its step and waits out the night; with nowhere to shelter it works on (`jobDusk`,
  on). With `shellBlocks` on it keeps the 10 blocks of its night shelter. With `jobMorning` on it waits until the sun
  has burned the undead; with `morningWay` on its walks keep 16 blocks from hostiles for 120 s.
- **Setbacks**: a craft or a furnace step that failed is tried again; a mine step stopped for low health waits for
  health; a walk home from the bottom of a shaft digs a stair out. A death ends the job and names the furnace that
  holds the smelt; with `deathReturn` on the bot walks back by day for its things and goes on.
- **Danger on the way**: a step where the bot kept running from mobs says so, and a step that is mostly running away
  ends the job early.
- `!get stop` and `!get status` cover the job; after it ends `!get status` names its end line. Its end line waits for a
  free chat slot when the chat is busy.

| When | The job says |
|---|---|
| a worn tool replaced | `replaced the stone_pickaxe (worn)` |
| the table taken back | `picked up the crafting table` |
| a furnace used again | `used the furnace at x y z again` |
| dusk | `paused for the night at step 6 (mine iron_ore 33: 15 of 33), at the shelter x y z; resuming at dawn`, then `dawn: going on` |
| `jobMorning` | `morning: waiting (the sun is not up)`, then `dawn: going on after 53 s` |
| `morningWay` | `morning: the walk out keeps 16 blocks from hostiles for 120 s (near: zombie 15)` |
| a step tried again | `crafted again at home after no room for a table`, `cooked again after a furnace timeout` |
| health waited for | `waited for health after a step that stopped for it` |
| `deathReturn` | `recovered 5 of 5 stacks in 21 s` |
| running from mobs | `!gather 4: 0 of 4 logs in 182 s: 6 flights took 141 s (skeleton)`; a step mostly spent so ends the job: `...; the step was mostly flight` |
| `!get status` after the job | `get: idle (last: get stick: done in 21 s, 2 steps ...)` |

The full story is in docs/early-game.md.

## One item from the chests at home

Within 64 blocks of home, `!get <item> [n]` for one item takes it from the chests at home first (and from a shulker
box it carries), then makes only what they lack the usual way: a craft, a gather, a mine, a hunt. A word for several
kinds (`wood`, `food`) and a field's round (`!get wheat` with no count) are made as before, and so is a kind a build
keeps for itself. Farther from home it takes only from a box it carries and makes the rest where it is, naming
`!bring` when the chests hold enough. What lies in a shulker box at home is taken out of the box at its chest and the
box goes back into that chest with the rest (a box comes along only when the take empties it); `!bring` brings whole
boxes instead.

A tool, a weapon or a piece of armour comes only plain: an enchanted one at home is yours, and `!bring` takes it.
When the chests hold only enchanted ones, the bot says so and makes a plain one. A worn one is left too, by the rule
the bot uses for its own tools (`toolWearLimit` uses left or fewer, a Mending piece down to `mendAt`): the take picks
the one with the most uses left, and when the chests hold only worn ones the end line says so (`the iron_shovel at
home is worn (10/250 uses left; toolWearLimit 10)`) and the rest is made. On a Realm `!get iron_shovel` took a shovel
with 10 uses left and the bot set it aside at once. The bot keeps the uses left of each plain piece when it reads a
chest, so the first line counts only the ones it would take: with only a worn one at home it says so and makes one
(`get iron_shovel: the iron_shovel at home is worn (10/250 uses left; toolWearLimit 10); I get a fresh one`), where it
said `from the chests at home (1 there)` before.

When the bot stands where it cannot take a step without digging (a pocket, a pit with no way out), a take from home
ends with that: `get oak_log: I am shut in at x y z: no way out without digging; 4 short`, no gather or mine after.
A room whose iron door opens only from outside is the same, said with the door: `get dirt: I am shut in at x y z: the
iron door at x y z opens only from the other side; 192 short`. In the game chat's short form the shortfall stays (`;
192 short`), the door's place or the room's dropped first when the line is too long.

What a `!get` brought stays carried for 5 minutes (or until `!unload`), whatever else the automatic unload at home
stores: the count it brought, not the bot's own surplus of the item ([home.md](home.md) "The automatic unload").

What a stopped build keeps at home (its glass, its planks) is not taken by `!get`; the bot says so before it makes any:
`get glass: the 112 at home are kept for the stopped build (!build resume uses them; !bring glass 2 takes 2 anyway); I
get 2 another way`.

| You type | The bot says |
|---|---|
| `!get iron_leggings 1` with plain iron leggings at home | `getting 1 iron_leggings: from the chests at home (1 there)`, then `get iron_leggings: took 1 iron_leggings` |
| `!get iron_shovel 1` with only a worn shovel at home | `get iron_shovel: the iron_shovel at home is worn (10/250 uses left; toolWearLimit 10)`, then the recipe's replies |
| `!get diamond_pickaxe 1` with only enchanted ones at home | `get diamond_pickaxe: the 2 at home are enchanted (!bring diamond_pickaxe takes one); I get a plain one`, then the recipe's replies |
| `!get iron 8` with 3 raw iron at home | `getting 8 raw_iron: from the chests at home (3 there); 5 more mined after`, then `get raw_iron: took 3 raw_iron; 5 more to get` and the mine's replies for 5 |
| `!get oak_log` with logs at home | 16 from the chests (the default count), nothing felled |

On a Realm `!get iron_leggings 1` felled a birch and dug for iron while plain iron leggings lay in a chest at home.

What a recipe needs comes from home too: before the first gather, mine, hunt or smelt, the bot takes the ingredients its
crafts use from the loose stock in the chests at home (the same rules: nothing out of a box, gear only plain, nothing a
build keeps), says so, and plans again; only what home lacks is gathered or mined. `!get stick 16` with planks at home
takes 8 planks and crafts; `!get iron_pickaxe` with ingots at home takes 3 and the planks or sticks it lacks. A smelt's
input (raw iron to smelt into ingots) is not taken from home: the recipe's crafts are.

The start line says what comes from home first: `!get bowl` with planks at home replies `getting bowl: first 3
birch_planks from the chests at home, then !craft bowl 1` (before, `first !gather 1`, a gather that never ran).

The start line counts the loose stock and names what lies in shulker boxes apart: `getting 64 iron_ingot: from the
chests at home (242 there, 5 192 more in boxes)`.

## A bow and arrows from the stock

`!get bow [n]` and `!get arrow [n]` take from a shulker box the bot carries and then from the chests at home before
they try a recipe: the bow's kit ([pve.md](pve.md) "The bow") is stored more often than made, and a bow needs string the
bot does not get by itself. A bow comes first from the chests at home, one that is not worn (a tenth of its uses left or
more) from any of them; only then from a carried box (a box gives the bow it holds, worn or not) or the best of the
chests.

| You type | The bot says |
|---|---|
| `!get bow 1` with 6 bows at home | `getting 1 bow: from the chests at home (6 there)`, then `get bow: took 1 bow (Infinity, Power II, 384/384 uses)`: the best bow there, one that is not worn first, then Infinity, then Power, then the uses left (a Power II bow with 15 uses left comes after a plain one with 380) |
| `!get bow 1` with bows at home and in a carried box | `getting 1 bow: from the chests at home (51 there), then a carried box` |
| `!get arrow 20` | `getting 20 arrow: from the chests at home (128 there)`, then `get arrow: took 20 arrow` |
| `!get arrows` (no count) | up to 64 carried in all |
| `!get bow` with a bow carried | the recipe's reply as before (`already carried`) |
| more asked than is stored | `getting 54 arrow: from a carried box, then the chests at home (10 there); 24 more crafted after`; the rest goes to the recipe |
| nothing stored | the recipe's reply as before (`no way to get bow yet: it needs string, ...`) |

`!get stop` stops the take; `!get status` names it.

## Obsidian from lava

`!get obsidian` mines obsidian with a diamond or netherite pickaxe. With `obsidianFromLava` on (off by default) it may
make it instead: when it carries a water bucket and a pickaxe that mines obsidian, and still lava with a safe place to
pour from lies within 16 blocks, it pours the water beside the lava so it runs over it, waits for the lava to turn,
takes the water back up with the bucket, and digs the obsidian.

| You type | The bot says |
|---|---|
| `!get obsidian 4` near a lava pool | `getting 4 obsidian: water poured on still lava (obsidianFromLava), the nearest at 120 11 -30`, then `get obsidian: 4/4 got (4 made from lava, 4 dug) in 35 s` |
| no safe place to pour from | the miner's job as before |
| the lava has more lava (or air) under it | `get obsidian: no water poured: the lava at 120 11 -30 has more lava under it: obsidian made on it could not be dug (its drop would fall into the lava); mining obsidian instead`, then the miner's job |
| the lava lies inside the base round home (named before any deep lava farther off) | `get obsidian: no water poured: the obsidian it would make at 120 11 -30 could not be dug (inside the base round home (protectRadius)); mining obsidian instead`, then the miner's job |
| the pour made more than it needed | `get obsidian: 1/1 got (8 made from lava, 1 dug) in 12 s; 7 made obsidian left on the lava` |

Safety: the bot stands two blocks from the lava, on a whole block, never where lava is at its feet or head height within
2 blocks or above it; a place with lava right under the edge it stands at drinks a fire resistance potion first when it
carries one. It takes its water back before it digs and never digs a made block with lava or water beside it (its drop would burn).
So it pours only on lava with a whole block under it, and only when no lava within 4 blocks of it at its height has
more lava or air under it (the water runs over those too): obsidian made there would be a lid over lava it could never
dig. A pool one block deep gives obsidian; a deep lake is refused before any water is poured, in words. When obsidian
it made is left all the same (lava beside it), the end line says that: `get obsidian: 0/4 got (4 made from lava, 0
dug) in 9 s; the obsidian made could not all be dug (lava beside it)`. The obsidian of a portal's frame is never dug.

Before any water is poured, every still lava block the water may reach (the lava at its height within 4 blocks) is
checked against the dig rules that hold whatever the block is: the base round home (`protectRadius`) and a build's
cells. Lava any of them covers is not poured on, and with no other lava the bot says why and mines. A pour that left
any of its obsidian for such a rule, or dug none of what it made, is not followed by another: what is still missing is
mined (`!get obsidian`'s miner, for the rest). One pour turns all the lava the water runs over (a wide pool gives 15
or more at once), so the lava with the least lava round it is poured on first, and the end line says how many made
blocks were left standing on the lava.

## When the inventory fills

While mining, gathering or hunting, the bot makes room when fewer than 2 slots are free, in this order, then goes on
with the job:

1. **A chest**: the one set with `!set stashChest x y z`, else the chest the job was given (`!gather N x y z`). It
   walks there, puts the job's items in and walks back.
2. **The ender vault's bulk boxes** (`vaultKit` bulk, [home.md](home.md) "The ender vault"), when no carried box has
   room and the vault holds an empty bulk box or has room for a full one: the full shulker boxes it carries go into
   the ender chest and an empty one comes out, which step 4 fills; after step 4 fills a box this repeats, up to 3
   times a stash. It needs the same ender chest as the next step. A `bot_loot` box and the flight kit's box never go
   in. The step's log says `my ender vault: moved 1 full shulker box, 1 empty shulker box out`.
3. **Its ender chest** (`stashEnder`, on), when it carries one and a Silk Touch pickaxe, or one stands within 6
   blocks, and (with the vault's bulk boxes) no carried box takes the job's items: the job's items, then other items of value (ore, ingots, gems, anything that is not a block or junk) go in;
   the carried one is set down beside the bot and picked up again ([home.md](home.md) "The ender chest"). Blocks and
   junk never go in, so the steps below still run when those fill the inventory. What the bot uses itself stays
   carried: all gunpowder and paper (its rockets' makings), the arrows while `mobBow` is on, the unload's reserves, the
   water bucket, torches, bone meal and the other items its skills take loose.
4. **A shulker box it carries** (`stashShulker`, on): it sets the box down beside itself, fills it, breaks it and picks
   it up again. A `bot_loot` box first; junk is dropped before a box is filled, and the job's own items go in before
   filler blocks ([home.md](home.md) "Boxing at the chests"). In a narrow shaft it digs a spot for the box:
   `stash: no free cell next to the bot: dug 2 blocks for the box at x y z`. The one plain empty box the bot carries
   is kept for this step: filling it in the field is what it is for, and `!unload` at home empties it and keeps it.
   What a job put into a carried box still counts for that job (a gather of 64 logs with 31 of them boxed says
   `31/64`, not `0/64`).
5. **Junk dropped**: rotten flesh, string and the like, and filler blocks (cobblestone, dirt, gravel, sand), never the
   job's items, ore, ingots or gems; it keeps 16 blocks for pillaring.
6. **A trip home**: a mine, a quarry, a tunnel and a gather without a chest walk home, unload and come back
   ([home.md](home.md) "A full inventory is a trip home").

Tools, weapons, armour, food, totems, shulker boxes and ender chests always stay. A fight, a flight, the night shelter
or a new command interrupts the step; the job checks again afterwards. The log says what each step did: `stash (mine):
0 -> 27 slots free in 4.0 s: shulker box at x y z: moved 1728 cobblestone in 27 requests (28 on the shared Containers),
picked up again, box full`. A `!get` job that ends within 8 blocks of home is followed by an unload, and its
`unloaded: 64 coal -> chest 100 63 -48, ...` line comes after the job's reply.

## `!get` or `!bring`

| | `!get <item> [n]` | `!bring <item> [n] [to <player>\|home]` |
|---|---|---|
| makes or moves | makes new items (gathers, mines, hunts, farms) | moves items already stored in the chests at home |
| takes from chests | near home the item asked for first (gear plain only; out of a box at its chest, the box left there), then makes the rest; a bow and arrows from anywhere | only from chests (half a box or more: whole boxes first; less: loose stacks, then a few out of a box), enchanted pieces too |
| ends | where the job ends; at home `!unload` / the `autoUnload` chore put it away | within 2 blocks of the player; `home`: at home; the console or a player not online: at home within 64 blocks of it, else refused (from the ender chest: kept where the bot stands) |
| stock known | far from home, the reply names `!bring` when the chests already hold n | the reply says what is short |

The same item words work for both (`iron`, `wood`, `coal`, `diamonds`); `!bring` also knows any item the chests hold
(`!bring torches`, `!bring shulker`). In plain speech, "get me coal" is `!get`; "bring me 64 torches" and "fetch some
coal from home" are `!bring`. More on `!bring`: [home.md](home.md) "Bring stored items".

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `stashChest` | `none` | `x y z`: the chest a full inventory is emptied into first |
| `stashShulker` | on | off: never set a carried shulker box down to fill it |
| `stashEnder` | on | off: never put stash items into the ender chest |
| `getSuggestsBring` | on | far from home, the first reply says when the chests at home already hold enough |
| `mineSeenOnly` | off | on: mine only ore the bot has seen an open face of |
| `obsidianFromLava` | off | `!get obsidian` may pour a water bucket on still lava and dig the obsidian ("Obsidian from lava") |
| `jobDusk` | on | a job waits out the night in a shelter and goes on at dawn |
| `jobMorning`, `morningWay`, `shellBlocks`, `deathReturn` | off | the morning wait, the wide walk out, the shelter's blocks, the walk back after a death (docs/early-game.md) |

## When it fails

| Reply | What to do |
|---|---|
| `get: I do not know how to get bread; I can get: ...` | use one of the words listed, or an item a recipe makes |
| `usage: !get <item> n <item> n ... (several items in one !get are ores and mined blocks only ...)` | get wood, food and crops one at a time |
| `mine coal_ore: failed after 2/4 (inventory full and no home is set: !home set by a chest, then run it again)` | `!home set` by a chest, or `!set stashChest x y z`, or give the bot a shulker box |
| `stash: inventory full (...)`, `gather failed: ... (inventory full)` | the same; or `!unload` at home |
| `inventory full and no home chest has room: put a chest at home, or !home set` | add a chest at home |
| a job's end line that names a refused step | the step had no way (no recipe, no source): the reason is in the line |

## What it does not do

- It never takes an enchanted tool, weapon or piece of armour from home, nor what a build keeps; farther than 64
  blocks from home it takes nothing from the chests but a bow and arrows. `!bring` does all of that.
- A recipe's ingredients are still got by the recipe (wood felled for sticks), not taken from home.
- `!get oak_log` counts any log kind, and `!get beef` hunts any food animal.
- A food job checks for room only before a hunt: a long hunt that fills the inventory picks nothing more up until the
  next job. `!farm` keeps its own chest trips.
- It never mines obsidian or makes an eye of ender for `!get ender_chest`: an ender chest in the chests at home is taken
  first (Track RF57: on the Realm one lay in a double chest by home and `!get ender_chest` said it lacked an eye of
  ender), the rest crafted from what is carried or at home.

How it works: [dev/get.md](dev/get.md). Decisions 0025 (`!get` and the stash step), 0040 (`!bring`), 0098 to 0117
(the obtain job, docs/early-game.md).
