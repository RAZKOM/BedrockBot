# 0019: Food gathering: hunt passive mobs as a process, cook over item stack requests, an automatic chore below user commands

Date: 2026-10-29. Status: accepted (PLAN.md task 7.16, Track X). Server: BDS 1.26.60.6 (`bds-food`,
flat world, difficulty easy, truth pack). Details and numbers: [../food.md](../food.md).

## Context

On 2026-10-29 the Realm bot died 6 times; its health sat at 5.5 for hours because it carried no food
and had no way to get any. The survival kit (0014) eats what is carried; nothing put food into the
inventory. Survival of the bot outranks finishing any command, but an automatic behaviour must not
fight the owner's commands or the protective processes (flee, guard, night; 0012).

## Decisions

1. **Hunting reuses the PvE stack.** Targets come from the entity tracker; the walk is a `near` goal
   through the settings mover (so the planner opens gates and honours `closeDoors`); the kill is
   `CombatController.fight` (which refuses players on its own); drops come from `collect`. No combat,
   nav or collect code changed. Food is counted as the inventory delta around each kill.

2. **Never empty a herd; never kill babies.** A kind is hunted only while it has more than
   `foodLeave` (default 2) adults within the 48-block radius; babies are skipped (they drop nothing)
   and do not count as herd. Babies come from the `baby` actor flag in `add_entity` /
   `set_entity_data` metadata, tracked by a small listener in skills/food (combat/hostiles.ts was not
   this track's). Nearest first, weighted by the expected food per kill.

3. **Cooking is a furnace window driven by item stack requests (verified, not guessed).** The probe
   pinned window 2 / type `furnace` or `smoker`, slots 0 input, 1 fuel, 2 output, slot types
   `furnace_ingredient` / `smoker_ingredient`, `furnace_fuel`, `furnace_output`, `place` into the
   first two and `take` from the output, all `ok` with the chest-style click to open. The cooker
   sends its own requests (ids from -200001, disjoint from world/containers.ts and the survival kit),
   predicts the destination slot so world/containers.ts can apply the response, records hotbar wire
   items, and waits at the furnace until the batch is done. Without fuel or a furnace the food stays
   raw: eating raw beef beats starving, and the eat rules already rank raw below cooked.

4. **`!food` and `!cook` are user processes; the automatic trigger is a new chore priority 30.**
   Between user commands (40) and the home return (20): anything the owner asks for, and every
   protective process, pre-empts it; it still beats walking home. It starts only when `autoFood` is
   on, no user process exists (so never during a `!goto`), it is day (23000 to 11500), the food
   carried is below `foodMin` (10) hunger points and a target is in range. One process object,
   registered once (persistent), holds at most one job; at night it stops wanting control and goes
   on the next day.

5. **Backoff instead of searching.** When the trigger sees nothing to hunt, or an attempt gains
   nothing, the next attempt is 10 minutes later (30 s after one that gained food). The chore does
   not roam beyond 48 blocks looking for animals; that would be a long unplanned trip away from
   home and the shelter.

6. **Wiring through the stable registration point.** One import and one line in the afk task's
   registration list (`registerFoodCommands(d, { containers, clock })`), one priority constant, three
   settings, one truth file; everything else lives in the track's own files.

## Consequences

- A bot with no food now feeds itself by day when animals are near: in the e2e the chore started
  within about 1 s of the food being cleared and gathered 3 to 5 items from 2 cows; it never started
  during a `!goto`, and started 0.2 to 0.4 s after the arrival.
- The leave rule protects herds but cannot tell the owner's animals from wild ones; near a breeding
  pen the owner should raise `foodLeave` or switch `autoFood` off. Without breeding, a herd near home
  ends at `foodLeave` adults and the chore then backs off every 10 minutes.
- With 2 cows allowed per 4, the loot table (1 to 3 beef per cow) decides whether `!food 6` reaches 6;
  the e2e asserts the kills and survivors, not a fixed yield.
- The cooker blocks the bot at the furnace for 10 s per item (5 s in a smoker); a guard fight or flight
  pre-empts it and the next run collects what was cooked meanwhile.
- PRIORITY gains a fourth auto level; later chores (farming rounds, restocking) can share it.

## Rejected

- **Hunting inside the survival kit's 10-tick rules**: the kit acts in place (eat, equip, drop); a
  hunt walks and fights and must yield to guard, flee and night, which only the process manager does.
- **Starting the chore while a user command is paused or queued**: the owner's intent comes first;
  the chore waits for an empty user stack.
- **Loading the furnace and leaving**: needs a memory of furnaces and their contents across restarts;
  waiting 40 s for a typical batch is simpler and was measured.
- **Killing until n items regardless of the herd**: emptying the area of animals ends the food supply.

## Measured

e2e on bds-food (BDS 1.26.60.6, difficulty easy), `food-gather` (3 tests); the two gate runs 3/3 green in 112.4 s and
103.4 s:

| What | Results |
|---|---|
| `!food 6`, 4 adult cows + 1 calf in a 7 x 7 oak-fence pen 18 to 24 blocks from home, closed gate | done in 9.7 to 13.2 s (walk 20 blocks, gate opened 5 ticks after the click, 2 kills of 13 to 20 ticks with 2 hits each, pickup); 2 cows killed every time, 2 adults and the calf left; raw beef in the inventory (truth) 5, 5, 6, 6, 4 over five runs; then home again |
| `!cook`: furnace 3 blocks from home, 4 beef and 2 coal | `cooked 4 cooked_beef ... (41 s, fuel 1 coal)` 41.7 to 41.9 s after the command (4 x 10 s cooking + walk + requests); truth: 4 cooked beef, 0 beef, 1 coal left, furnace empty |
| auto trigger, idle at home | the chore started 0.75 to 1.04 s after the truth `clear` of the inventory food (its check runs every second), killed 2 of 4 adults, 3 to 4 beef |
| auto trigger during a 40-block `!goto` | 0 starts in 121 to 124 samples (every 50 ms) during the walk although the food was cleared 7.8 s before the arrival; the chore started 0.17 to 0.38 s after the arrival, 2 kills, 4 to 5 items, 2 cows left |

The smoker cooks an item in 5 s (the probe); only beef in a furnace runs in the e2e.

## Open points

- The leave rule keeps `foodLeave` wild adults of each kind within 48 blocks; the default became 0 when the owner asked
  for only the pens to be kept (it was 2; pens are recognised since decision 0027). A pen the detector misses counts as
  wild.
- With `foodLeave` 2 and 4 cows, `!food 6` can kill only 2 cows: 2 to 6 beef by the loot table (the e2e saw 4 to 6).
  The test therefore asserts the 2 kills, the 2 survivors and at least 2 beef, and logs when fewer than 4 came.
- Fish are not caught, crops are left to `!farm`; cooked mutton / chicken / rabbit / porkchop and smokers are covered by
  the unit tests and the probe but only beef in a furnace runs in the e2e.
- The cooker waits at the furnace (10 s per item); it could load the furnace and come back later.
- Not yet tested on a Realm.
