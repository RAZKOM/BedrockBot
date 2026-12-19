# 0040: `!bring`: stored items to the owner, `!get` stays the maker

Date: 2026-10-30. Status: accepted (PLAN.md Phase 7 wave 10, Track AS; follows 0025 and 0028).
Server: BDS 1.26.60.6 (`bds-home`). Details and numbers: [../home.md](../home.md) "Bring",
[../get.md](../get.md) "`!get` or `!bring`".

## Context

The owner asked for a retrieve command that brings items to the player instead of unloading at home,
or some way to tell fetching already stored items apart from gathering new resources, with either one
ending at the player or at home. Since wave 9 the bot knows what the chests at home hold
(0028) but had no way to take anything back out; `!get` makes new things and must never take from
chests (0034's rule).

## Decisions

1. **Two verbs, not a flag.** `!get` makes new things and ends where the job ends (home: `!unload`);
   `!bring <item> [n] [to <player>|home]` takes stored things and ends at the player. `!get` stays
   chest-free; when the chests already hold n of the item its first reply says so and names `!bring`
   (setting `getSuggestsBring`, on), and it still makes new ones.
2. **The chest memory plans, the chest corrects it.** Carried items count first; the rest comes from
   the nearest chests by the memory's counts; before every chest trip the plan is made again from the
   memory as the last trip left it (a chest that held less only sends the bot on). The memory follows
   every take at once, so `!stock` is right before the next scan.
3. **Shulker boxes are a last resort, taken whole.** The chest record now remembers what full boxes
   hold (`inBoxes`, from the NBT `Items` seen at every read). A box is taken out only when the loose
   stacks are not enough, and both replies say so. No box is opened at home (placing, opening and
   breaking one costs about 5 s and a free cell; not required now).
4. **The delivery is `!come`'s walk**: the tracked player, else the locator bar, trip readiness first,
   within 2 blocks. The items stay carried (handing over is `!drop`). Home, the console, or a player
   who is not online: the bot carries them home and says why.
5. **One user process, two phases** (`BringProcess`): a pre-emption reruns the current phase; the
   withdrawal takes only what is still missing, the walk restarts from where the bot stands.

## Consequences

- `!bring` joins the front door (13 commands; `!help` still fits in 4 messages with a short phrase).
- The NL plan gets a `bring` step; "get me coal" stays `get`.
- Measured on bds-home: 64 torches (40 + 30 from two chests 10 blocks apart) to a player 30 blocks away
  in 13.6 to 13.7 s; 3 stacks the same way in 13.6 to 13.7 s.
- Open: taking the items out of a box (instead of the whole box); handing over by dropping toward the
  player; a `!bring` from chests away from home (only `homeChestRadius` is planned from). Taking items out of a box
  came with decision 0052 ([docs/dev/home.md](../dev/home.md) "Planning (`skills/home/bring.ts`, pure)").

## Measured

e2e `home-bring` on bds-home, 2026-10-30, two runs, 6/6 green each, 89 s per run:

| What | Result |
|---|---|
| 64 torches: 40 + 30 in two chests 10 blocks apart, to a player 30 blocks away | 13.6 / 13.7 s from the command; 1.92 blocks from the player; truth: 64 torches carried, 6 left (memory and truth) |
| 3 stacks of cobblestone (2 + 1) from the same two chests to the same player | 13.6 / 13.7 s; 1.92 blocks from the player; truth 192 cobblestone |
| iron 20 with 8 iron ingots in one chest | 7.4 / 7.5 s; 8 brought, 12 short said twice |
| diamond 2, only in a shulker box | 7.5 s; the box (NBT 2 diamonds) carried, the chest's record without boxes; since decision 0052 the box comes whole because it holds nothing but the 2 diamonds asked for |
| coal home, the bot 20 blocks east | 5.5 / 5.6 s; 1.95 blocks from home, 64 coal |

## Addendum (2026-12-19): `!get` takes one item from home first (Track RF42)

On a Realm (check 40) `!get iron_leggings 1` felled a birch and dug for iron while plain iron leggings lay in a chest
at home (and `!get diamond_pickaxe 1` gathered with only enchanted ones there): `!get` made new things only, as decided here, and the obtain job plans from the
inventory alone. A request for an item should not be met by gathering while the home holds it. Decided:

- Within 64 blocks of home, `!get` of one item takes it from the chests at home (and a carried box) first, through the
  task's supply layer, and makes only the rest by its route. Farther off it makes the item where it is: a walk home
  for a few blocks of stone is not worth it, and the reply still names `!bring` when the chests hold enough.
- A tool, weapon or piece of armour is taken only plain and loose: an enchanted piece at home is the owner's (or the
  bot's own Silk Touch pickaxe) and `!bring` takes it. With only enchanted ones there the reply says so and a plain one
  is made.
- A word for several kinds (`wood`, `food`), a field's round and a kind a build keeps are made as before; a build's own
  `get` steps keep their meaning.
- `!bring` stays the command that moves stored things to the owner; `!get` stays the one that ends with the item made
  or fetched where the bot is. Decision 0034's rule 9 and 0052's rule 5 (`!get` never takes from a container) are
  replaced by this; `!get` still never opens a container itself.
- Open: the obtain job's ingredients (sticks, diamonds) are still got by its own steps, not taken from home. Closed by
  Track RF44 (2026-12-19): within the same 64 blocks the crafts' ingredients are taken from the loose stock at home by
  the same rules before the job gathers or mines; a smelt's input is still got by the job.
