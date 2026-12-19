# 0163: Enchanting and brewing at the world's own table and stand, never an enchanted item by name

Date: 2026-11-30. Status: accepted. It uses the anvil's item stack requests of [0121](0121-renewing-an-elytra-at-an-anvil.md),
a job's result of [0150](0150-how-a-job-ended.md), the watchdog of [0152](0152-watchdog-brake-alerts.md) and the roles
of [0155](0155-roles-and-panel-sign-in.md). No new setting, no new dependency. Details are in
[../enchanting-brewing.md](../enchanting-brewing.md) and [../dev/enchanting-brewing.md](../dev/enchanting-brewing.md).

## Context

The bot could renew an item at an anvil but not enchant one, and it could not brew. A player with a table, a stand,
levels and the ingredients still had to do both by hand. Two things make doing it for them risky: the offers of a
table differ from what its tooltip shows (each offer can hold several enchantments), and an enchanted item, Mending
gear above all, is worth more than anything the table gives, so putting the wrong stack on the table is a loss.

## Decision

1. **The world's own table and stand.** `!enchant` and `!brew` walk to one the bot can see within 48 blocks, or the
   one within 8 blocks of a named waypoint. The bot never builds or places either.
2. **The whole offer.** The offers are read from `player_enchant_options`, every enchantment of each; `best` takes the
   highest the bot can pay, `cheap` the lowest, a named enchantment the offer with the most of it. The reply says what
   the item got, the levels and lapis it took, the three costs and the table's power from its bookshelves.
3. **No experience farming.** The levels are the ones the bot has; with none, or too few for any offer, it says so and
   what each offer needs.
4. **Never an enchanted item by name.** An item with any enchantment never goes on a table (or into a stand) when named
   by its kind, whoever asks; the plain stack of a name goes first. The owner can name one exactly by its slot.
5. **What is short is said before anything moves.** `!brew` plans its steps and rounds (3 bottles a round, one
   ingredient a step a round, one blaze powder when the stand's fuel last seen is too low), counts what it carries,
   what its carried boxes and the chests at home hold, and says everything missing in one line. Otherwise it fetches,
   fills glass bottles at water, and stays at the stand while each step brews.
6. **Take it all back.** A table keeps nothing when its screen closes, so the enchanter takes back what it put in,
   done or not; the brewer does the same at the stand, which would keep it, so nobody's stand is left holding the
   bot's bottles. A stand already holding bottles or an ingredient is not used.
7. **A member's commands**, as the other work (`COMMAND_ROLES`).

## Measured

On BDS 1.26.60.6 (bds-craft), with a table and 15 bookshelves and a stand set by command, levels by `/xp`:

- The option id is the recipe network id of the choice; minecraft-data reads it as zigzag and BDS writes it plain, so it
  is turned back before it is sent (sent as read: status 37). Taking option k took k + 1 levels and k + 1 lapis; the
  item got exactly the offer's listed enchantments (3 of 3); an enchanted item got no offers; the item and lapis left in
  the table at close were lost.
- `!enchant best` at level 30: the third offer (30), level 27, in 1.2 s; `cheap`: the first, level 29, 1.3 s; a Mending
  pickaxe by name: refused in 0.3 s with no screen opened; by slot as the owner: no offers, the pickaxe, its Mending,
  the lapis and the levels all kept.
- A glass bottle on a water source fills one, the water stays (3 of 3). A brew step is 20 s (the brew time 400 to 0); one
  blaze powder into an empty tank burns at once for 20 brews. `!brew healing 3` from glass bottles: 3 healing potions
  in 42 s, the stand empty after. Without sugar, `!brew swiftness 3`: the missing line in 0.6 s, nothing moved.

## Consequences

- An item whose enchantments are worth keeping is never lost to a table by a careless name; the owner can still
  enchant it on purpose (a table offers nothing for an enchanted item anyway, so this is mostly for books).
- Ingredients are fetched, not made: blaze powder from rods, glass bottles from glass, glistering melon and the other
  crafted ingredients come from `!craft` first; the Nether ones (nether wart, blaze rods, ghast tears, magma cream)
  from the player.
- The stand's fuel is remembered only for the stands seen in this run; a stand never seen asks for one blaze powder.

## Addendum: water a level down

On a Realm a `!brew` walked to water sunk in a floor with nothing under the floor, and found no way: the walk's goal
(`getToBlock`, next to the block in reach) took a side cell only where the block was at the feet or at the head, so
water one level under the feet, beside them, had no cell at all. The plain walk and the dig way each ended at once (225
nodes), and the falls that hurt then searched everything below, into unloaded world: about 1.9 M nodes and 15 s before
`could not get to the water`. A player just stands on the floor beside the water and fills the bottle.

1. **The goal.** A side cell's feet may be one level above the block (`high`, default 1), the block still in reach and,
   when it has an exposed face, that face turned to the eye: water sunk in a floor, a chest set into it. Every
   `getToBlock` caller was checked: the walks to blocks the bot uses (water, a table, a stand, a furnace, a chest, a
   crop, a dig target) take it as it is; the walk to an item on the ground (`collect`) and the navigator's own goals
   beside a cell (the perch ring, the look beside, the beside ring) keep `high: 0`, as an item's pickup box and a cell
   to stand next to do not reach down a level.
2. **The bound.** When the plain walk or the dig way ended an exhaustive `none` that touched no unloaded world, the
   falls that hurt search only within a near walk's range round the bot (docs/dev/pathfinding.md "A near walk has a
   bound", "After a closed level").

Measured: the guard unit test (water one level under a floor in the air, the bot 6 blocks away) finds the side cell in
under 1 000 nodes; a goal no cell serves (with `high: 0`) ends `unreachable` in 3 plans of under 20 000 nodes, none
touching unloaded world, the body never leaving the floor. On bds-craft, `!brew healing 3` with the water sunk in the
floor 3 blocks away: 3 potions in 42 s, as before; 6 blocks away: 3 potions in 45 s, the walk to the water one plan
(5.1 blocks in 30 ticks), with no unknown slot, no inventory resync and no refused bottle click in the log.


## Addendum (2026-12-18): the bot's own table for Silk Touch (Track ST1)

The ender vault's `!get silk_touch_pickaxe` (0176) put a Silk Touch book from the home chests on a pickaxe, and a home
with none (as on the Realm checked) had no way to one, though its chests held the materials for a table of power 15
several times over. Decided, as an exception to point 1 and within points 3 and 4:

1. **A table of its own, for this job only.** With no table within 48 blocks of home, `!get silk_touch_pickaxe` sets
   down an enchanting table and 15 bookshelves by home (docs/dev/enchanting-brewing.md "The enchanting corner"): on
   natural flat ground within 48 steps' walk, by the split smelt's spot rules (nothing of the owner's within 2 on any
   axis, no built block within 2, never closing a way, not over the corner's own blocks), from the home's materials
   (the craft chain, books from paper and leather). The blocks are the bot's own, recorded and kept standing; the
   `enchanting` waypoint marks the table. A table the owner set near home is used as it stands, and nothing is built.
   `!enchant` still only uses tables that stand.
2. **Offers read, not guessed.** The seed changes only when an enchant is taken, so a plain diamond pickaxe's offers are
   read each round for free and a book takes the cheapest offer (1 level, 1 lapis) to change them; Silk Touch on the
   pickaxe or a book is taken when the levels pay it (a book keeps the anvil's 4). An offer with Silk Touch the levels do
   not pay is never rolled away. The levels a run spends are capped (`silkRollLevels`, 30) and the end line says what was
   spent and got.
3. **The plan and its price first.** The plan line names the corner or the table, the books against those at home, the
   cap and the level, and every refusal says what is missing: too few levels for the table's top offer (still never an
   experience farm: the mend chore's Nether trips are where levels come from), no lapis, no place, the materials.
4. **What the rolls make stays at home.** The enchanted books go into a chest at home, and the chest memory notes them
   by enchantment (`ChestRecord.books`).

Measured on bds-home (Track ST1's e2e, `test/e2e/home-silk-table.test.ts`): the same item read twice got the same three
offers; from a home with the materials and no table, the corner set down and Silk Touch got in 31 to 41 s; over 32 runs
every one ended with a Silk Touch pickaxe, 30 straight from the table, at a median of 5 levels and 5 lapis (max 20).
Details in docs/dev/enchanting-brewing.md "Measured".
