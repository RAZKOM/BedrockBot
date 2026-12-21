# Survival: how it works

The survival kit (eating, armour, tool wear, the inventory keeper, avoidance of mobs and spawners), sleeping and
phantoms, the fire escape, and Mending: the files, the rules with their constants, the packets and the tests. The
player's side is in [../survival.md](../survival.md). Decisions: [0014](../decisions/0014-survival-kit.md) (the kit),
[0018](../decisions/0018-survival-policy.md) (sleeping), [0110](../decisions/0110-mending.md) (Mending),
[0126](../decisions/0126-fire-escape-and-held-witch.md) (the fire escape),
[0139](../decisions/0139-food-through-a-long-job.md) (the Hunger effect, phantoms). Verified on BDS 1.26.60.6
(`bds-surv`, udp/19182, RakNet, offline, flat world, difficulty normal, truth pack) with bedrock-protocol `c9e1fbf2` /
minecraft-data 3.117.0 and the 1.26.60 patch unless a part says otherwise.

## The survival kit

The kit runs on the afk task whenever walking is on (`--walk`, `--home`, `--shelter`, a Realm target):
`tasks/registry.ts` calls `registerSurvivalCommands(...)`, which builds a `SurvivalKit` on the movement stack and the
PvE controller.

```ts
const kit = new SurvivalKit({ skills, world, loop, hotbar, containers, source, combat: pve.combat, inactive, settings, logger });
await kit.eat();              // !eat
await kit.equip();            // !equip
await kit.drop('string', 5);  // !drop string 5
kit.summary();                // !inv
kit.overrides.avoidMobRadius = 0;   // local override (the settings registry drives `settings`)
```

Settings are read through the injected getter (`SurvivalDeps.settings`, the settings registry), then `kit.overrides`,
then the defaults (`DEFAULT_SURVIVAL_SETTINGS` in skills/survival/index.ts):

| Setting | Default | Meaning |
|---|---|---|
| `toolWearLimit` | 10 | a tool / weapon / armour piece with this many uses left or fewer is not chosen |
| `mendAt` | 10 % | a Mending piece at or under this share of its durability is set aside ("Mending") |
| `throwawayMin` | 16 | throwaway blocks kept in the hotbar (when the inventory has them) |
| `avoidMobRadius` | 4 | planner penalty radius around hostile mobs (0 = off) |
| `avoidSpawnerRadius` | 8 | planner penalty radius around spawners (0 = off) |
| `throwaway` | cobblestone, dirt, cobbled_deepslate, netherrack | kit-only, not a `!set` setting |
| `junk` | rotten_flesh, poisonous_potato, string, spider_eye | kit-only; dropped when the inventory is full; also by the room chore when idle away from the home chests with fewer than 4 free slots ([../inventory.md](../inventory.md)) |
| `autoEat`, `autoArmour`, `autoKeep` | true | kit-only switches for the automatic rules (the commands work regardless); the flee holds `autoEat` off during a flight |

### Files

| File | What |
|---|---|
| `bot/src/skills/survival/eat.ts` | `FOODS` (nutrition, saturation, use ticks), `wantsToEat`, `chooseFood`, `useItemTransaction` / `releaseItemTransaction`, `EatController`, `HungerWatch`, `effectiveFood`, `BAD_FOOD_BELOW` |
| `bot/src/skills/survival/armour.ts` | `armourSlotOf`, `armourScore`, `planArmour`, `ArmourController` (window 120, `wearSlot`, the pins) |
| `bot/src/skills/survival/tools.ts` | `maxDurability` (Bedrock table), `durabilityLeft`, `makeToolOk(limit)`, `hasMending` and `enchantLevel` (the one enchantment reader with world/inventory.ts `tagEnchants`) |
| `bot/src/skills/survival/keeper.ts` | `THROWAWAY_BLOCKS`, `DEFAULT_JUNK`, `neverDrop`, `planKeeper`, `pickHotbarVictim`, `InventoryKeeper` (stock, drop junk, `drop(name, n)`) |
| `bot/src/skills/survival/screen.ts` | `StackRequests`: own item stack requests (ids from -100001 down) and the inventory screen (`withScreen`) |
| `bot/src/skills/survival/index.ts` | `SurvivalKit` (the 10-tick rules, the hooks), `SurvivalSettings`, `DEFAULT_SURVIVAL_SETTINGS` |
| `bot/src/skills/nav/avoidance.ts` | `penalty`, `costFunction`, `Avoidance` (sources per plan), `SpawnerIndex`, `LavaIndex` |
| `bot/src/chat/commands-survival.ts` | `registerSurvivalCommands`, `createSurvivalKit`, `survivalKitOf(task)`; `!eat` `!equip` `!inv` `!drop`; the set-aside alert |
| `bot/src/chat/vitals.ts` | `vitalsOf`: health and food rounded and in words (`HEALTH_CRITICAL` 6, `HEALTH_HURT` 14, `FOOD_HUNGRY` 6), the one source of `!health`, `!status`, the panel's Now strip (`self.healthWord`, `self.foodWord`) and the danger alert |
| `bot/src/tasks/danger.ts` | `DangerWatch`: starving with nothing to eat (`chooseFood`) or critical health for `DANGER_HOLD_MS`, the line again every `DANGER_REPEAT_MS`, the events `life.danger` and `life.recovered`; `registerDanger` (one row in `tasks/registry.ts`), `dangerOf(task)` for the panel's alert slot, `canEatNow` |
| `bot/src/skills/survival/sleep.ts` | `SleepController` (click a bed, the sleeping state from `player_flags`, the refusal texts, the held position, `wake()`), `findBeds`, `bedHead`, `inSleepWindow`, `SLEEP_FROM` / `SLEEP_UNTIL`, `BED_TEXTS` |
| `bot/src/tasks/process/night.ts` | `NightProcess.attachBed`, `requestSleep`, `autoSleep`, `yieldWhile`, the bed routine (`bedLoop`), `sleepStatus`, `nightsAwake` |
| `bot/src/chat/commands-pve.ts` | `!sleep [on \| off \| status]`; wires the sleep controller into the night process (`registerPveCommandsFor`) |
| `bot/src/skills/survival/fire.ts` | `fireEscape`, `fireOuts`, `fireToPutOut`, `straightWalk`, `climbWalk`, `BurnWatch` (the `onfire` flag, hurts while burning, fire resistance) |
| `bot/src/tasks/process/portal.ts` | `FireProcess` (the fire escape as a process) beside the portal trip |
| `bot/src/skills/survival/inwall.ts` | `insideCells`, `stepOut`, `digOk`: the rules of the way out of a block the body is inside |
| `bot/src/tasks/process/inwall.ts` | `InWallProcess` (the way out as a process, above every other); wired in chat/commands-portal.ts (`inWallProcessOf`) |
| `bot/src/skills/survival/mend.ts` | `gearPieces`, `turnPiece`, `mendQueue`, `mendStatusLine`, `USES_PER_XP` (the pure Mending rules) |
| `bot/src/tasks/mend-hand.ts` | `MendHand`: the hold of a carried Mending piece while orbs come (the furnace takes, the watcher, the ore hook, `preselect`) |
| `bot/src/tasks/mend-threat.ts` | `holdThreat`, `walkThreat`, `choreThreat`, `nearHostile`: the hold rule, the walk rule and the mend chore's rule (every home chore's: Track RP1, Track CT1); `fightThreatDeps`, `choreThreatOf`, `cutsPass`, `choreStart`: the one wiring and handling of the chores' rule |
| `bot/src/tasks/process/mend.ts` | `chooseMendSource`, `MendJob` (`!mend`), `postCheck` (the post), `MendChore` (`autoMend`), `parseMendArgs`, `SMELT_XP`, `ORE_XP`; `mendOffers`, `planMendSource`, `planState` (the chore's and the trip's choice by time) |
| `bot/src/tasks/xp-plan.ts` | `XP_RATE`, `XP_FISH`, `upkeepNeed`, `tripNeed`, `priceOffer`, `chooseOffer`, `tripPlan`: which source of experience, by time |
| `bot/src/skills/fish/fisher.ts` | `findFishSpot`, `rodSlot`, `Fisher` (one cast to the reel on the wire) |
| `bot/src/chat/commands-mend.ts` | `registerMendCommands`, `mendControlOf(task)`; `!mend`; `MEND_ORE_NEAR` 24, `WALK_TICKS` 100; the fishing step, the chore's inline ore step, the trip's mend before its flight (`tripMend`, `mendFor`) |
| `packs/truth/src/surv.ts` | truth commands `food`, `setfood`, `givedamaged`, `setslot`, `durability`, `unequip`, `items`, `uselog` |
| `packs/truth/src/gaunt.ts` | truth `bed x y z direction` (both halves), `sleeping player` (`Player.isSleeping`, time of day) |
| `docker/compose.surv.yml` | `bds-surv` |

Shared files the kit reaches into (small, named edits): `world/types.ts` and `world/index.ts` (`ItemStack.damage` from
the NBT), `skills/dig/digger.ts` and `skills/combat/combat.ts` (`toolOk` hooks), `skills/nav/astar.ts`
(`PathOptions.cellCost` and its call in `relax`), `skills/nav/navigator.ts` (`cellCost` option / field, used in
`planOptions`, passed to the follower), `skills/nav/follower.ts` (no pure-pursuit shortcut through penalised cells),
`tasks/registry.ts` (one import, one call), `packs/truth/src/main.ts` (one import, one `Object.assign`),
`scripts/bds.mjs` (`surv` profile), `bot/scripts/e2e-profile.ts` (`SURV_BDS_*`).

### The rules every 10 ticks

While spawned and alive, at most one inventory action at a time, in this order. No pass starts while a craft runs
(`handsBusy`) or while another job's window is open (Track RF45, `othersWindow`: a window that is not the bot's own
inventory screen, opened less than `OTHERS_WINDOW_MS`, 20 s, ago). The stack requests reuse whatever window is open
(`withScreen`), so a hotbar swap under a chest's window goes out as a move inside that chest's screen: on a Realm
(check 42) `hotbar: swapping carrot ... failed: the swap was refused (49)` came 1.1 s after the tidy opened a chest.
Nor while a container open runs (Track RF55, `Containers.opening`).

**A container open waits for a bite** (Track RF55, `world/containers.ts` `OpenGate`, `opener`; `OPEN_BITE_WAIT_TICKS`
80). Every chore's container open goes through `Containers.opener`: the chest skill's `open` (the unload, the farm, the
stash, `!put`, `!get`, the vault, the scan), the cooker's furnace and the crafter's table. The kit sets the gate to its
eater: an open asked while a bite is under way waits for its end (at most 80 ticks, logged `eat: a container open
waited 38 ticks for the bite`), and no automatic bite starts while an open runs. On the Realm (check 51) the home
unload opened two chests 0.5 s into bites (`eat: carrot interrupted`, food 15 -> 15, twice in one trip); BDS 1.26.60
lets a bite go on under an open window, so bds-home shows only the order (rf55.test.ts `bite`: the window opens after
the bite, 3 of 3; before, during it). An urgent bite waits for the open too, and then for the window it opened, as for any
other job's window (above).

1. **Armour** after an inventory change (and on spawn): every armour slot gets the best piece from the inventory
   (0..35) that beats what is worn; points x 10 + toughness (leather < golden = chainmail < iron < diamond < netherite
   per slot), a piece at the wear limit last. Not during a fight, not while digging or placing. Not over a piece worn
   by hand ("Armour worn by hand") or an elytra.
2. **Eat** when food < 18 (natural regeneration needs 18), or health < 10 and food < 20. Best food: saturation + 1.5 x
   the nutrition that is not wasted, raw chicken ranked down, golden apples only below health 6, rotten flesh /
   spider eye / pufferfish / poisonous potato only when nothing else is there and food < 6; chorus fruit, suspicious
   stew and enchanted golden apples never. The food in these rules is the bar less what a Hunger effect on the bot
   will still take ("Rotten flesh and the Hunger effect"). A stack in the main inventory is moved into an empty
   hotbar slot first (else swapped with junk or the last non-tool slot, `pickHotbarVictim` in keeper.ts: not the
   selected slot, and the rockets, elytra and shulker boxes, the fireworks box among them, only when nothing else is
   left; the stash step swaps its shulker box the same way when the hotbar is full, since the place skill only
   fetches a box from the main inventory into an EMPTY hotbar slot and otherwise fails with `move_failed`). Not
   during a fight unless health < 6; not while digging / placing; **not while the navigator walks unless food < 6 or
   health < 10** (eating slows the body; since Track RF40 the model slows it too, docs/movement.md "Using an item",
   but a walk's own timing is longer for it), nor within
   `WALK_GAP_TICKS` (20) of a walk's end (`WalkGap`: on the Realm a farm run got 5 corrections at one place from a bite
   that started in the 100 ms between two of its walks and went on into the next). A hit of 4 or more stops
   the bite (above health 6) and pauses automatic eating 3 s. The previously held slot is selected again afterwards.
   **Not in the air, and from a flight's preparation to its takeoff only when urgent** (Track FR4, `autoEatBlocked`;
   `SurvivalKit.flightNow`, wired by chat/commands-fly.ts: `air` while the controller flies, a corridor window is in
   the air or the FlyProcess is past its takeoff; `prepare` from the FlyProcess's start to its takeoff). Urgent is the
   walk's rule (`eatWhileWalking`: food 10 or under, or health under 10); the takeoff then waits for the bite, 60 ticks
   at most (tasks/process/fly.ts `EAT_WAIT_TICKS`, `FlyDeps.eating`). A hungry bot that is not urgent eats after the
   landing: a bite takes the hand the rockets need, and a rocket's slot change cuts the bite (the Realm: an eat 13
   ticks after a `!fly` was asked spoiled the first takeoff, which ended `landed_off` after 10 ticks and flew again).
   **Not while a job holds the eater, unless urgent** (Track RF49, `SurvivalKit.holdEat()`, a release that may be
   called more than once; `biting` for a bite under way; `autoEatBlocked`'s `held`): the box steps hold it from their
   wait for a bite under way to their end (docs/dev/home.md "The box step"); on the Realm a bite began as a
   box's dig ran, switched the hand to the food, and the dig timed out with a full box left standing.
3. **Keeper** (not during a fight): fewer than `throwawayMin` throwaway blocks in the hotbar and some in the main
   inventory -> the biggest stack moves into an empty hotbar slot (or onto a hotbar stack of the same block, or swaps
   with junk in the hotbar). No empty slot left -> drop junk (least useful first, biggest stacks first) until 2 slots
   are free. Never dropped by the keeper: tools, weapons, armour, shields (anything with durability), food (except the
   bad four), logs, stems, wood, planks, chests, torches, bones, gunpowder.

Hooks installed once (and re-applied every 10 ticks to a re-created Digger): `digger.toolOk` and `pve.combat.toolOk` =
`makeToolOk(toolWearLimit)` (with the Mending reserve: "Reading Mending and setting a piece aside"),
`skills.nav.cellCost` = a fresh avoidance cost function per plan. The worn-tool rule treats a worn tool as an empty
hand.

Without walking every survival command answers `<cmd> needs a task that can walk (...)`.

### Armour worn by hand

`!equip slot <n>` / `!equip <item>` (`SurvivalKit.wear`, `ArmourController.wearSlot`) puts that exact piece on with the
same request as the automatic pass (`place` into an empty armour slot, `swap` with the worn piece, which lands in the
slot the new one came from) and **pins** the armour slot to it. While the pinned item is still worn, `plan()` skips the
slot, so neither the automatic pass nor the trip preparation (`prepareTrip`) swaps the better piece back while walking.
The pin ends:

- on `!equip` without arguments (`clearPins`: the best armour again);
- on any other `wear` of that slot: the flight kit's elytra before a takeoff and the chestplate after the landing (a
  feature that needs the slot takes it over; after a flight the chest slot is back to the normal rules);
- by itself when the slot holds anything else (`!drop all`, a broken piece, a swap by the server).

The pins are in memory: a restart forgets them (the elytra stays on anyway: the pass never replaces an elytra). `!inv`
marks a pinned piece `(by hand)`; the kit's status has `armour.pinned`. `!equip <item>` takes the first inventory slot
holding it, hotbar first (`parseEquipArgs`).

### A bite while waiting

Track M15, skills/survival/eat.ts `boundedBite`, tasks/pve.ts `waitBite`. A body that waits (walled in; fleeing at low
health: the flight's bites, the dodge's) eats for the most points a bite: of the foods carried (the usual rules: no
golden apple at health 6 or over, rotten flesh only with nothing else and the food under 6), the one with the most
points, once the bar has room for all of them (food at most 20 less its points). With the health under the carry-on
mark (`fleeHealth` + `FLEE_RECOVER`) and the food under 18 (no regeneration) it eats at once the smallest food that
brings the bar to 18 (none does: the biggest). In the shell one food stays uneaten for the way home
(`SHELL_KEEP_FOOD`), unless the bar is empty; with only that one left and the food under 18 nothing heals in there,
and the shell opens once the mobs are gone (`noheal`). At food 6 or under the flight eats the best food as before (the
sprint first). On the Realm a shell ate a bite at food 18 and 19 (1 or 2 points of a cod's 2 kept): 18 cod went in
three shells, then the bot sat at health 5.8 with nothing to eat. The automatic eating out of danger is unchanged.

### Health that stops short of full

Track RF24, skills/survival/eat.ts `regenMark`. The server's natural regeneration heals whole points, and only while a
whole point fits under 20. Measured on bds-home (BDS 1.26.65, food 20, saturation 5, the truth pack's health against the
bot's `minecraft:health` reading, every second): 19 went to 20 and 18.25 to 19.25 within 4 s, then 19.25 stayed 15 s;
in netherite armour `/damage 2 entity_attack` left 19.568, then 19.136, each unchanged for 12 to 20 s; with no armour
`/damage 1` left 19 and it healed to 20. The bot's reading was the server's to three places at every look: nothing is
stale. An armoured hit takes a part of a point, so the health stops up to a point short of 20 until a whole point is
lost again (on the Realm 19.2 for 13 minutes with food 20). The game's bar shows it full. A mark a wait holds for is met
at 19 when it is higher (`regenMark`): the archers' shell opens at 19 (`HOLD_HEALTH`, before 20: never met after an
armoured hit, so the shell stayed shut until the job was stopped), and the flee's recovery mark (`fleeHealth` +
`FLEE_RECOVER`, the carry-on mark, the walk home to heal) is at most 19 (before 20 with `fleeHealth` 14 or more). Nothing
eats for the lost part: food does not heal it.

### Rotten flesh and the Hunger effect

`skills/survival/eat.ts`. Rotten flesh gives 4 points and the Hunger effect (effect 17, 30 s at level I on Bedrock).

- **A last resort.** With any other food carried it is never chosen; with nothing else it is eaten only while the
  food, counted as below, is under 6 (`BAD_FOOD_BELOW`): to stay alive, not to heal. Natural regeneration needs 18, so
  food that holds at 5 to 9 heals nothing: the cure is real food, which the food stock keeps carried during a long job
  ([food.md](food.md) "A job's food stock").
- **The Hunger counted.** `HungerWatch` follows `mob_effect` for the bot's own runtime id (effect 17: add, modify,
  remove; a respawn clears it). The food the eating rules read is the bar less what the effect will still take
  (`effectiveFood`: the ticks left x 0.005 exhaustion a tick x the level, 4 exhaustion a point; saturation not
  counted), so food 9 under a fresh Hunger reads 8.25 and the eater does not count on it. Measured (BDS 1.26.60.6,
  food 20, no saturation, Hunger I for 20 s): 0.0049 exhaustion a tick, the Java figure. A 30 s Hunger I takes 0.75
  points: the effect is a small part of a bar that falls; the walking, the fights and the healing are the rest.

### Packets

**Eat** (truth: `itemStartUse` / `itemCompleteUse` / `itemStopUse` / `itemReleaseUse` logged by `truth:uselog`, hunger
and saturation by `truth:food`):

| when | packet |
|---|---|
| not held | `mob_equipment` (Hotbar.select); main inventory: `interact open_inventory` -> `container_open` (inventory) -> `item_stack_request place` main -> hotbar -> `container_close` |
| start | `inventory_transaction { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_air', trigger_type: 'player_input', block_position: {0,0,0}, face: 255, hotbar_slot, hand: 'main_hand', held_item: <wire item>, player_pos: <eye>, click_pos: {0,0,0}, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } }` |
| server | own actor flag `action` set (`set_entity_data`); truth `itemStartUse` (useDuration 32) 2 ticks later |
| +31 ticks | **the server finishes by itself**: clientbound `inventory_transaction { transaction_type: 'item_release', actions: [container slot: old -> new stack], transaction_data: { action_type: 'consume' } }`, `inventory_content` (inventory, armor, ui, offhand), `update_attributes` (`player.hunger`, `player.saturation`), actor flag `action` cleared, `level_sound_event burp`; truth `itemCompleteUse` + `itemStopUse` |
| cancel | `inventory_transaction { transaction_type: 'item_release', transaction_data: { action_type: 'release', hotbar_slot, held_item, head_pos: <eye>, hand: 'main_hand' } }` -> truth `itemReleaseUse` + `itemStopUse`, nothing eaten; selecting another slot also stops the use (`itemStopUse`) |
| food 20 | the click does nothing (no event, no change) |
| held count not the server's | (Track RF43) the click does nothing: no truth event; the own `action` flag goes out `off` on packets stamped with the input before the click's and the click's own, and `inventory_content` brings the slot as the server has it, both within a tick on a local BDS. A held item whose stack id differs is taken; so is a `mob_equipment` whose echoed item differs in count or stack id. A pickup into the stack whose slot update is still on its way makes such a click (the farm's walks over its own drops) |
| the server's slot holds another item | the use starts and stops on the same tick (truth `itemStartUse` + `itemStopUse`, the flag `on` then `off`) |
| a tick after a switch | (Track RF46) a click whose `mob_equipment` (a switch to the food's slot) went out with the input before the click's is dropped now and then, silently (no truth event, no flag, no slot sent back): on a Realm 12 of 13 first clicks of a farm run's bites, on a local BDS 1 of 3 standing; 2 or more inputs after the switch, and a tick after a re-announcement of the slot already held, every click started. The eater clicks `CLICK_AFTER_SWITCH` (3) inputs after a switch (the stack's settle counts) |
| after a use on a block | (Track RF48) the first `click_air` after a `click_block` (a planting, a till) or a break (block actions in `player_auth_input`) is dropped silently, however long after (11 to 191 ticks measured); the next `click_air` starts (16 of 16 dropped, every one after a `click_air` taken, bds-home). The connection keeps what the hand last did (`Connection.lastClick`); after a use on a block the eater sends one throwaway `click_air` with the bite's, in the same batch (`primeBite`), and the bite starts at the first try (9 of 9). docs/movement.md "Using an item" |

Not needed: the `start_using_item` input flag, `player_action start_using_item`, a client `item_release consume`.
Start -> complete is 31 ticks in every timed bite (n = 5); bread 10 -> 15 food, saturation 0 -> 6. **Eating while
walking**: 6.3 blocks instead of 11.9 in 65 ticks and **6 corrections** in one bite (the server applies the item-use
slowdown, the client movement model does not), hence the eat rule's walking clause.

Before each click the eater (Track RF44) takes a full hotbar stack of the food over a partial one (`steadySlot`), and
waits up to `SETTLE_MAX` (30) ticks until the held stack has been unchanged `SETTLE_QUIET` (4) ticks (the inventory's
`onChange`, by loop tick) and, for a stack with room, no fresh drop of the food lies in the server's pickup reach
(`EatDeps.pickupNear`: the kit's `pickupNear`, a drop first seen under `PICKUP_FRESH_MS` 1.5 s ago within
`PICKUP_REACH` 2 across, 1.5 down, 2.8 up; a drop lying longer is not being picked up). `EatResult.settled` holds the
ticks waited. See docs/movement.md "Using an item" and docs/dev/farming.md "Bites".

**Armour**: window 120 (`armor`, `inventory_content` has 5 slots: 0 head, 1 chest, 2 legs, 3 feet, 4 unused). With the
inventory screen open: `item_stack_request { requests: [{ request_id, actions: [{ type_id: 'place', legacy_type_id: 1,
count: 1, source: { slot_type: { container_id: 'hotbar' | 'inventory' }, slot, stack_id }, destination: { slot_type: {
container_id: 'armor' }, slot: 0..3, stack_id: 0 } }], custom_names: [], cause: 'chat_public' }] }` -> `inventory_slot {
window_id: 'armor', slot, item (same stack id) }` + `item_stack_response ok` (containers hotbar/inventory count 0, armor
count 1). Replacing a worn piece: `swap` (source the new piece, destination the armour slot). Without the screen:
status 50; a `swap` into an EMPTY armour slot: status 50. (`click_air` with the piece held equips it too; not used.)
world/containers.ts logs a harmless `item_stack_response ...: 1 items in unknown slot <screen window>:<slot>` for the
armour part of the response.

**Drop**: `item_stack_request { actions: [{ type_id: 'drop', legacy_type_id: 3, count, source: { slot_type: {
container_id: 'hotbar' | 'inventory' }, slot, stack_id }, randomly: false }] }` -> response ok with the slot's new count;
the item entity appears about 2.5 blocks in front of the eye. From the hotbar it works without the screen, from the
main inventory only with it (status 49 otherwise). The legacy `inventory_transaction normal` with a `world_interaction`
action also drops (not used); `player_action drop_item` does nothing. Before a drop the bot faces the player who asked
and aims over their head (`faceForDrop`), so it does not pick its own drop up again.

**Durability**: the item NBT, e.g. `extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound', name: '', value:
{ Damage: { type: 'int', value: 245 } } } } }`, in `inventory_transaction` (a give), `inventory_slot` and
`inventory_content`; after a block break the server resends the slot with the new `Damage`. The world model keeps it as
`ItemStack.damage`.

### Avoidance (planner cost)

`PathOptions.cellCost(x, y, z)` adds ticks to every move that ends in feet cell (x, y, z); the navigator builds it
afresh for every main plan (plan-ahead segments reuse the main plan's snapshot) from `Avoidance.costFn()`:

| source | distance d | radius r | cost per source |
|---|---|---|---|
| hostile mob (`classify` = hostile, never players, not the current combat target) | horizontal from the cell centre to the mob's feet, only within 3 blocks of height | `avoidMobRadius` (4) | `8 + 12 x (r + 1 - d)` for d < r + 1, at most 80 |
| spawner (`mob_spawner`, `trial_spawner`) | 3D from the cell centre to the block centre | `avoidSpawnerRadius` (8) | same |
| the bot's own thrown stack still lying (5 minutes; `Avoidance.throws`, inventory/thrown.ts `throwSpots`) | horizontal, within 3 blocks of height | `THROWN_AVOID_R` (1.3) | 3 times (`THROWN_WEIGHT`, Track RF10: about 107 ticks on the stack) |

A sprinted block costs 3.56 ticks, so crossing the middle of a spawner zone costs about 1 100 extra ticks (any detour
shorter than about 300 blocks wins), one cell at the edge 8 to 20 ticks. A goal inside a zone stays reachable
(passable, never a wall). Spawners come from `SpawnerIndex`: a full `world.find` scan within 48 blocks when the bot
moved 8 blocks since the last scan (at most every 2 s) plus block updates that add or remove one. Mobs come from the
entity tracker up to 96 blocks. The heuristic stays admissible (costs only add). Lava in the Nether uses the same
mechanism ([nether.md](nether.md) "Lava").

The path follower's pure pursuit (aim at the farthest of the next 6 nodes in a walkable straight line) skipped every
detour on open ground: the plan bent to 9 blocks around a spawner, the body passed it at 0.8. It now refuses a straight
line through a cell costing more than the nodes it skips.

## Sleep

In the sleep window (time of day 12542 to 23459, `SLEEP_FROM` / `SLEEP_UNTIL`) the night process wants control when a
bed is known: within 8 blocks of the shelter or of home, or within 2 of the `bed` waypoint (`!wp set bed`); loaded
chunks only. With both a bed and a shelter it prefers the bed (between dusk, 12000, and 12542 it still walks to the
shelter). It walks to within 1.8 blocks of the bed's head, clicks the bed and stays asleep until the server wakes the
bot; then the process ends normally (the dawn home return of night safety follows when a shelter is set).

- A refusal because of monsters (`tile.bed.notSafe`) is not counted: the bot stays next to the bed, fights what comes
  within reach without walking (guard in place) and tries again every 20 s; `tile.bed.noSleep` (not night yet)
  likewise.
- Any other failure (obstructed, occupied, the walk failed, no bed any more) counts; after 3 the beds are given up
  until the next night and the shelter rule takes over.
- Woken in the night (hit, the bed broken): back to bed 2 s later. Pre-empted while asleep (a flight, a fight in
  place): it gets up (`stop_sleeping`).
- An urgent command (`!come now`, `!follow ... now`, `!kill ... now`) makes the night process yield; otherwise the
  night holds the owner's commands until the morning, as with the shelter. The keepalive nudge never runs in bed.
- `autoSleep` (default on) is a saved setting; `!sleep on` / `!sleep off` set it. `!sleep` works with it off and also
  finds a bed within 8 of the bot. Beds work in the overworld only ([nether.md](nether.md)).

**The night skip.** Sleeping resets the phantom insomnia counter. The night is skipped when every player in the
overworld sleeps (BDS `playerssleepingpercentage`, 100 by default): with the owner asleep too (or the bot alone on the
server) the server skips to the morning about 100 ticks (5 s) after the last player lay down and wakes everyone. With
the owner awake the bot sleeps on until the morning; any urgent command wakes it.

### Bed packets

Verified with truth:bed / truth:sleeping:

| when | packet |
|---|---|
| click | `inventory_transaction { item_use, click_block, block_position: <either half>, face, hotbar_slot, held_item, player_pos: <eye>, click_pos: <face centre>, block_runtime_id }` (the door / chest click, docs/interaction.md) |
| any click | `set_spawn_position { spawn_type: 'player', player_position, world_position: <the head> }` and the text `tile.bed.respawnSet`: the respawn point moves to the bed even when sleeping is refused |
| asleep | `level_event_generic` 19602 `{ ableToSleep 1, overworldPlayerCount, sleepingPlayerCount }`; own `set_entity_data { player_flags: 2, player_bed_position: <head block>, flags_extended ... }`; `update_block` of the head (`occupied_bit`); the server holds the body at the head's centre, feet 0.70625 above the block (truth `isSleeping` true) |
| refused | a json text `{"rawtext":[{"text":"§7"},{"translate":"tile.bed.<key>"}]}`: `noSleep` (time of day before 12542 or from 23459 on: 12400 and 23500 refused, 12550 and 23400 slept), `notSafe` (a zombie 4.5 blocks away, also one boxed in glass 5 blocks from the bed), `obstructed` (the bed walled in on every side; a block on top of it is fine), `tooFar` (4 blocks from the foot; 1.5 works) |
| wake | the server: `animate wake_up`, `level_event_generic` (sleepingPlayerCount 0), `set_entity_data { player_flags: 0, boundingbox ... }`, the head's `occupied_bit` cleared, a correction to the cell next to the bed. At the night skip (every player asleep 100 ticks; with `doDaylightCycle` false the time stays, the players are still woken) or when the time is set to the morning |
| get up | client `player_action { action: 'stop_sleeping' }` -> the same wake answer within 2 ticks |

### The sleeping pose

The movement model does not know the sleeping pose: the input loop kept reporting its own body and the server
corrected it once every 16 ticks (37 corrections in 30 s). The controller reports the server's position
(`InputLoop.setPose`, a slot of its own beside the digger's `setTickExtras`: `position` = head centre + 0.90625, no
movement): 0 corrections while asleep, 1 on entering and 1 on leaving the bed. Measurements: decision 0018 "Measured:
sleeping".

## Phantoms

Phantoms spawn over a player who has not slept for 3 nights (the server's time since rest; a sleep and a death reset
it).

- **Sleep** is the only reset the bot makes on purpose (above).
- **Where it fails.** With home moved to a far build site and no bed there, no bed is found and the bot never sleeps:
  phantoms come from the fourth night on, every night, whatever the job. A roof keeps phantoms from diving only while
  the bot stands under it; the bot has no rule to stand under one at night, and a build job works on through the
  night.
- **What it says.** The night process counts the nights that ended without sleep (`nightsAwake`, reset by a sleep)
  and, from the second on, logs once at the start of each night's sleep window why there was no sleep (`night: 2
  nights without sleep that I saw (phantoms come once the server counts 3, and it counts nights before my start too): no
  bed within 8 of the shelter or home; the bed at the bed waypoint x y z is gone (put a bed back there, or give me one:
  !bed sets it down)`). Track RF7: the line reads the `bed` waypoint (`noBedWhy`): none set, not loaded from here, or set
  and loaded with no bed there. Track RF20: the count is the bot's own; the server keeps its own (the nights before the
  bot's start count too, a death resets it) and tells the client neither, so the line never says when phantoms come by
  the bot's count (a Realm night with phantoms was logged `2 nights without sleep (phantoms come after 3)`).
  `!sleep status` ends with the count. A world whose `doInsomnia` game rule is false spawns no phantoms: the night
  process asks the rule as the server said it (world/game-rules.ts, `NightBed.insomnia`) and logs no warning there,
  and `!sleep status` ends `(this world has no phantoms)`; with the rule true or not said yet, the warning as above.
- **Not built.** Setting a bed down by itself: `!bed` can place a carried bed (skills/survival/bed-place.ts), but an
  automatic one needs a free cell off any build's footprint near home, a carried bed (or the wool and planks to craft
  one) and a rule for when the owner wants no bed moved; it would ship off by default.

## The fire escape

`FireProcess` (tasks/process/portal.ts, priority 101, above the flee; the rules in skills/survival/fire.ts) runs when
the bot burns (the server's `onfire` flag, or the body in lava) and lost health within 3 s, its own cell is not clear of
fire and it has no fire resistance. Decision 0126.

### Why the first escape died

It walked to the nearest cell within 6 where nothing burns in the 3 x 3 x 3 round the feet (`fireEscape`) and did not
look at the walk's result. When the fire is in the bot's own cell and the cells round it, the navigator has no node to
start from (fire is a cell it never enters): every walk fails `no standable node` three times (about 2 s), the next
burn picks the same cell, and the body stands in the fire, about 2 health a second through any armour. The Nether
stays saw it twice on a netherrack ledge ([nether.md](nether.md) "Mob hazards measured in the Nether"); the test scenes
found it in the overworld too.

### What a strike does to fire

Measured (`FIRE_CASE=probe`): a strike (start_break) on a fire block puts it out at once (the cell is air the next
tick; the floor stays); a strike on the floor's top face under the fire breaks the floor instead; a block placed into
the fire cell replaces the fire; a pillar block placed into the feet cell puts the fire out the same way. Fire on
netherrack or soul soil never goes out by itself; on wood it burns the planks away.

### The steps of an escape

At most 16 steps and 20 s; when nothing worked, a second before the next try. Each step:

1. the fire in the body's own cell (feet and head) is struck out (`fireToPutOut`);
2. fire resistance on (the effect read from `mob_effect`, id 12) ends it; a clear cell ends it;
3. in lava a block deep (a burnt plank opened the floor over it: the planner has no node there, and a walk it plans
   from the falling body fails at once): first a swim and climb out by hand to the nearest way out level or up to 2
   levels up (`CLIMB_UP`), at most 3 off (`climbWalk`: no block over the body up to the cell's head level, lava swum up
   through; room on the way; a floor under the cell), the jump key held while the body touches lava (it rises about
   0.04 a tick and hops out where it pushes against the edge), at most 5 s;
4. the ways out within 6 (`fireOuts`: the clear cells, and a cell of water or powder snow the body can get into,
   ranked 2 nearer) are asked of the planner on the cached grid (a short search, 15 ms and 4000 nodes) and walked to
   nearest first; a walk that fails drops its cell and the next goes at once; a walk that ends in fire again is a step,
   not a way out;
5. with none planned: the fire on the straight line to the nearest way out the body can walk straight to
   (`straightWalk`: floor under every quarter block but the first half block over the cells the body stands over now,
   room for the body, no lava, at most 8 off on the same level) is struck out, or without one the fire round the body
   (3 x 3); then the straight walk by hand (sprinting past 1.2);
6. then a fire resistance potion if one is carried (aux 12 or 13, `SurvivalKit.drink`); then a pillar of one block
   (the placer's own pillar-up), once an escape.

Out of the fire, still burning at health 10 or less (`FIRE_POTION_HEALTH`), it drinks a fire resistance potion when
one is carried (the 8 s the flames burn on cost 8 health whatever the escape did). Standing on a clear cell it waits
for the flames to go out (about 8 s of `fireTick`). It eats with the survival kit at most once per 10 s, not while in
fire (the server refuses at full food). Strikes break fire blocks only. A water bucket is not carried (it evaporates in
the Nether). `!portal status` counts the fire escapes. Test cases and numbers: decision 0126 "Measured".

## Out of a block the body is inside

A body inside a full block suffocates: a `/tp` into a hillside, falling sand or gravel landing on it, a block a piston
pushes or a player places into its cells. The server deals the in-wall damage (`suffocation`, 1 every 10 ticks before
armour) while the eyes are in a block. Before Track RF22 only a goto freed the body (nav/navigator.ts `digInside`,
decision 0126: no start node, the block dug under the dig way's rules), and an idle bot did nothing: on a Realm a `/tp`
into a dirt hillside cost 0.7 every 0.5 s for 15 s and the bot died with a pickaxe in its hand.

`InWallProcess` (tasks/process/inwall.ts, priority 102: above the fire escape, the flight and the flee) starts when the
server's hurt cause is `suffocation` (MobTracker.onHit's `server`, hostiles.ts `damageCauseWords`) within
`INWALL_HURT_MS` 1.5 s and the body is inside a block (`insideCells`: a cell whose collision box overlaps the body's box;
a floor stood on only touches it). Without the hurt cause wired, a health drop with the eyes inside a block counts. The
process in control is paused (its walk and skill cancelled) and each step of the way out, at most `INWALL_STEPS` 12 and
`INWALL_MS` 20 s, is:

1. a free cell beside the body (`stepOut`: the four sides, the body's box fits at the feet's height, no liquid or
   hazard, ground within `INWALL_DROP` 3 under it, water as a landing, the least drop first): a walk of a block by hand
   (a box the body is already inside does not stop a move out of it: input/physics.ts `clipAxis`), nothing dug;
2. else the block the eyes are in, dug with the hotbar's best tool or the hand (`skills.dig`), then the other cells the
   body is inside, the feet's (no walk starts from inside a block); a block with lava beside it, bedrock, a barrier,
   a portal and the like are never dug (`digOk`); a built block is (the body's life first); a cell is tried twice at
   most (falling sand refills it).

One line an episode: `in a wall: out of dirt at x y z in 0.9 s (dug the dirt at x y z with the hand; health 18.0)`,
`... (stepped out to x y z; ...)`, or `in a wall: still inside stone at x y z after ...` (then 1 s before the next try).
Track RF23: the line goes as soon as the eyes are out of every block, naming the block they were in last (on the Realm,
RC23, the line came about 2 s after the hurt stopped, once the feet were dug too, and said `out of dirt` when sand had
fallen into the eyes' cell and was dug last); the time is to that moment. With a falling block (sand, gravel) in or just
over the eyes' cell the line waits 12 ticks (`INWALL_SETTLE_TICKS`) with the eyes free, so a block that falls in is dug
and named first. What the escape does after the line (the feet's dig) goes to the debug log as `in a wall: then ...`. It needs no setting: nothing else is worth suffocating for.

Not covered: bare hands in stone (7.5 s to dig at about 2 health a second: a death without a step out); a pose lower
than standing (swimming, gliding) is read as standing; a block the server pushes the body out of is left to the server.

Measured on bds-pve (`survival-inwall.test.ts`; no armour, full health; a hill 7 x 7 x 3 laid round a cell, the bot
sent into it by `/tp`; the process removed for `before`; one run a cell before, two after). The server's in-wall
damage there came to 22 in 5.3 to 5.5 s (a death) for a body left inside. Enclosed (no free cell beside the body):
before 6 deaths of 6 (dirt, sand, stone; a diamond pickaxe or bare hands); after 2 deaths of 12, both bare hands in
stone: dirt by hand (the pickaxe digs dirt no faster) eyes out 1.17 to
1.28 s after the `/tp`, 4 damage; sand 1.17 to 1.29 s (the sand over it falls in once: 4 digs), 6 damage; stone with
the pickaxe 0.72 and 0.8 s, 2 damage. With the hill's face beside the body: dirt and stone 0.43 to 0.55 s, 2 damage,
before and after alike (the step and the body's own push out of the block); sand fell into the open cells: before 2
deaths of 2, after 0 of 4 (dug out, 1.17 to 1.29 s). Numbers in decision 0126's addendum.

## Mending

A tool, an armour piece or an elytra with Mending is not worn down to breaking, and the bot mends whatever it can from
the experience it gathers itself. Decision 0110; its "Measured" parts hold the runs.

### The rules Mending follows

Measured on the test server (BDS 1.26.60.6, flat, peaceful; test/e2e/mend.test.ts `MEND_PROBE=rules,furnace,ores,mobs`,
n3 a case unless said):

| Where the damaged Mending piece is | 10 orbs summoned at the feet | the experience bar |
| --- | --- | --- |
| nothing with Mending | - | +10 points (level 1) |
| carried (a hotbar slot not held) | 0 uses | +10 |
| held in the main hand | +20 uses | 0 |
| worn (the elytra on the back) | +20 uses | 0 |
| the offhand: an elytra | refused by the server (item_stack_request status 55) | +10 |
| the offhand: a shield | +20 uses | 0 |

- One orb summoned is one point; a point mends 2 uses (`USES_PER_XP`) and is used up.
- Several damaged Mending pieces worn or held: each orb goes whole to one of them, not by damage (counts in decision
  0110).
- The model follows the mend: a worn piece by `player_armor_damage` (one packet an orb; the entry's slot is half the
  byte, the chest slot arrives named `leggings`), a held one by its slot update; in every case the bot's count equalled
  the server's.

### What each source pays

| Source | Experience (n) | How it reaches the body | Uses a unit | Time a unit with the bot's skills |
| --- | --- | --- | --- | --- |
| raw iron in a furnace | 8 items: 6 points (n6) | orbs at the furnace when the output is taken, about 2 blocks off, picked up 0.03 to 2.2 s later | 1.5 an item | 10 s (furnace), 81 s for 8 |
| raw beef in a furnace | 8 items: 3 (n3) | the same | 0.75 | 10 s |
| cobblestone in a furnace | 8 items: 1 (n3) | the same | 0.25 | 10 s |
| coal ore, mined with an iron pickaxe | 0, 1, 0 (n3) | orbs at the block, about 2.8 blocks off, picked up 0.4 to 1 s after the break | 0 to 2 | about 10 s an ore (`!mine coal_ore 1` from 3 blocks off) |
| lapis ore | 5, 3, 3 | the same | 6 to 10 | the same |
| redstone ore | 2, 1, 2 | the same | 2 to 4 | the same |
| diamond ore | 7, 7, 5 | the same | 10 to 14 | the same |
| nether quartz ore | 2, 3, 3 | the same | 4 to 6 | the same (in the Nether) |
| nether gold ore | 0, 0, 1 | the same | 0 to 2 | the same (in the Nether) |
| a zombie killed (diamond sword, the reflex), the elytra carried | 5 points (n6: 10 uses mended in each run whose orbs were picked up) | 3 orbs at the mob, 3.9 to 4.8 blocks from the feet, not drawn in | 10 | killed in 3.9 to 4.7 s |
| a skeleton killed | 5 points | 3 orbs 5.3 to 6.3 blocks off | 10 | 12.5 to 12.9 s |
| a spider | not killed in 60 s in 2 of 3 runs (it walked off by day); killed in 6 s once, its orbs 4.1 blocks off | | | |
| a phantom (summoned 6 up by day) | burned in the daylight 67 to 70 blocks away in 3 of 3: no orbs near the bot | | | |
| a fish caught (a rod with Lure III; test/e2e/xp-sources.test.ts `XP_PROBE=fish`) | 0 to 5 a catch, 3.3 on average (n18) | 1 to 3 orbs at the body, picked up 0.03 to 2.3 s later | 6.6 | a bite 8 to 11 s after the cast (plain: 24 s) |
| a cow pair bred (`!breed cow 1`, `XP_PROBE=breed`) | 2 to 5 (n3) | 2 or 3 orbs by the calf, 3.7 to 4.5 blocks off, picked up 3 to 4.9 s later | 6 | 12.3 s; a pair breeds once in 5 minutes |

The furnace pays everything it has stored when the output is taken (the cooker takes it once a batch, so one take pays
the whole batch); a worn Mending elytra gained 12 uses from 8 raw iron, the bar 0. A kill's orbs lie where they fell
(hence the walk to them, below).

### Uses an hour

Computed from the rates above, not measured over a day:

- Smelting on one furnace, the bot standing by it: raw iron 0.7 points an item, 360 items an hour: about 500 uses an
  hour; raw food about 250; cobblestone about 70.
- A `!mend` on a coal vein beside the bot: 10 ores in 25 to 45 s for 12 to 20 uses, about 1 000 to 2 800 an hour while
  the vein lasts (veins are small; lapis and diamond pay 3 to 7 times more an ore).
- On the way (no command): what the bot smelts and cooks anyway plus the reflex's kills. `!get kit iron` smelts 9 to
  24 raw iron (13 to 34 uses), a stack of 8 food cooked about 6, each hostile killed near 10. A flight costs about 1.2
  uses a second (a 150-block trip about 31 with its margins, docs/flight.md), so a normal day on the way pays back a
  short flight or two; a long trip needs `!mend` (an hour of iron smelting mends more than a whole elytra's 432 uses).
- Nether quartz near a portal: about 1 200 to 8 600 uses an hour while it lasts ([nether.md](nether.md) "Quartz for
  experience").
- Fishing at water near home (Track XP1): about 1 900 uses an hour with Lure III (measured: the chore by itself, 48
  catches in 8.1 min, the elytra 132 -> 392/432), about 750 with a plain rod (priced from the bites, not run as a
  chore), the piece in the hand after each reel; a rod has 384 uses, one a catch: about an hour of fishing with Lure
  III, 3 plain.

### Reading Mending and setting a piece aside

- **The one reader**: Mending (`ench` id 26) and Unbreaking (17) come from the item NBT's `ench` list
  (world/inventory.ts `tagEnchants`, the same function for an item inside a carried shulker box); `hasMending` and
  `enchantLevel` in skills/survival/tools.ts. Checked on the server with `/enchant` for the four armour pieces, sword,
  axe, pickaxe, shovel, hoe, shield, trident, bow, crossbow, mace, fishing rod, shears, flint and steel and elytra.
- **Set aside** (`mendAt`, default 10 %, 0 = off): the kit's tool rule (`makeToolOk`) refuses a Mending item at or
  under `mendAt` percent of its durability (a diamond pickaxe at 157 of 1561 uses), on top of `toolWearLimit`. The
  Digger does not dig with it, the armour choice does not pick it, the weapon choice takes a worn blade without
  Mending before it and the Mending one only when there is nothing else. Mining ends `no_pickaxe` with the reason when
  the only pickaxe is set aside. A Mending elytra is set aside at 10 % (44 of 432 uses). The owner is told once when an
  item goes under its reserve (checked every 200 ticks; told again only after it rose above it).
- **Whose turn** (`turnPiece`, skills/survival/mend.ts): worn and held pieces mend where they are. Of the damaged
  Mending pieces carried or held, the one set aside first, then the smallest share of its uses left, the elytra on a
  tie (`needier`). When that is the piece already in the hand, nothing is moved: no hold takes the hand off a damaged
  Mending piece for one that needs the points less (Track RF9: a pickaxe at 1050 of 2031 in the hand gave the hand to an
  axe 2 uses short for a whole night's kills). `!mend <piece>` still names its own piece.
- **The test harness** keeps an elytra with Mending under `elytraMin` (a fresh one from `/replaceitem` has no
  enchantments) and notes `elytra on the back: kept, it has Mending (60 uses left; !mend elytra)`.

### Holding the piece

tasks/mend-hand.ts. The piece comes into an empty hotbar slot, else one holding no tool, weapon or rocket (a move, or
one swap with the inventory screen, undone after; with no such slot no hold), is selected while the orbs come (at least
16 ticks after a furnace take or an ore, whose orbs come into view later, 6 for the watcher's hold; then until 4 ticks
with no orb within 8, at most 70: `HOLD_MAX_TICKS`), and the slot held before comes back. The miner holds after every
ore it digs, also those its walk dug on the way. A hostile that can hurt the bot during the hold ("The hold rule") or a
skill taking the hand ends it, and no hold is made while one can. Armour is never taken off; the offhand is never
touched (the server refuses an elytra there; a Mending shield in the offhand is mended where it is; the shield goes
back only into an empty one).

Every refusal is logged: `mend: not held: a zombie 5 blocks off with a clear way to me (6 path blocks)`, `mend: not held
for furnace: a skeleton 12 blocks off with a line on me`, `mend: not held: no hotbar slot free of tools, weapons and
rockets to bring the elytra into`; the hold's own line says what ended it (`ended: a hostile (...)`, `no orb near`,
`the time limit`, `the hand was taken (...)`) and names a worn piece's share (`... 132 -> 138/432; worn:
iron_chestplate +6`). A hold whose hand a skill took back within 2 ticks (`HOLD_TAKEN_TICKS`: the guard's fight putting
the blade back) that mended nothing is no hold: `mend: no hold of the elytra for orbs: the hand was taken (hotbar slot
4: netherite_axe) at once`, counted in `stats.skipped.taken`, not in the holds, and the orbs it left start the next hold
(no quiet after it). Before Track RF9 a night of fights logged dozens of 0-tick holds, each counted and each quieting
those orbs for 200 ticks.

### On the way: furnace takes and the watcher

`mendOnTheWay`, default on.

- **Furnace takes.** Every furnace output take holds the turn piece (skills/food/cook.ts `CookerDeps.mend`: `!cook`,
  `!smelt`, the food chore, the obtain job's smelt and cook steps): the piece comes into a hotbar slot before the
  furnace opens (one swap, undone after the furnace is closed) and is held at each take. The take itself never walks.
- **The watcher.** Orbs within 8 with the hand free (no user process: a command's own steps hold at their takes; no
  walk, no fight, the survival kit idle, not gliding) and no hostile that can hurt the bot during the hold start the
  same hold: the orbs of a reflex kill or of a guard fight once it is over. After a hold that ran out with orbs still
  near and mended nothing (since Track XP1 only then, "A hold that mended nothing" below) the orbs it left near start
  no hold for 200 ticks (not after one a hostile ended: the kill's orbs come next); since Track K12
  only those orbs: a new kill's orbs start a hold at once (the quiet for every orb let points go to the bar on busy
  nights with the hand free and no hostile able to reach).
- **After a fight** (`fightOrbs`, Track K12). The guard's walk to a fight's drops (`PveController.collecting`: since
  Track RF10 by the walk rule of the orbs, `dropsThreat`, below; with the watcher not wired, no other hostile within 16)
  crosses the kill's orbs with the blade in the hand; the watcher now holds the
  piece while it goes, with no walk of its own (`why` `drops`). The walk home that follows (the low-priority `home`
  process) is stopped once while orbs lie within 8: the watcher's hold and its walk to the orbs first, under the hold
  and walk rules, then the walk home is started again (`mend: the orbs of the fight first, then home`); the walk it
  started again is not stopped a second time. Measured: "Where a night's kill points go".
- **No walk cuts the walk home** (Track RF10). The body is looked at when the hold walks, not only when it starts: a
  hold that began with the hand free (the tick after the kill) often walks to the orbs a second after the walk home
  began. That walk is stopped right before the walk to the orbs and started again when the hold ends, every time a walk
  to the orbs would cut it (a cut `home` process ends and nothing walks the bot home after it: round 9 on the Realm, the
  bot stood by the orbs). Anything else holding the body by then (a command, the kit, a flight) gets no walk: `mend: no
  walk to the orbs 5.0 blocks off: the body is busy`. While the walk home runs the hand is not free for a new hold
  either (`handFree`: an active `home` process); the stop above is the one way in. Measured: decision 0110 point 17.
- **A trip takes the body from the hold** (Track FR7). A trip that owns the body (`ProcessManager.own`, RF11: `!fly`,
  `!goto` and the trips home from their first step, before any process of theirs runs) or a user process that starts
  during a hold ends the hold at its next tick (`MendHand` `taken`: `ended: the hand was taken: a trip took the body
  (...)`) and stops its walk to the orbs at the walk's next step (`mend: the walk to the orbs stopped: ...`): the
  watcher's walk and holds ran on into a `!fly` takeoff on the Realm. The hand is not free while a trip owns the body.
  Track M15: nor while a survival step holds it (`PveController.survivalHolds`: the flight on foot, the dodge, the shell
  walled in, stayed in and taken down, the walled-in work from archers): `ended: the hand was taken: taking the shell
  down took the body`. On the Realm the watcher held the elytra between the shell's take-down digs (4 digs timed out,
  one ran with the elytra in the hand) and its walk to orbs took the body out of a dug-in shell through its side.
  Track BK2: nor while the bow's episode runs, from its start (`the bow`, `BowShooter.busy`): RC20's watcher selected
  the Mending pickaxe 3 times in 0.3 s during an episode and the bow's 3 pulls ran out.
- **The junk that walk picks up** (Track RF10). The walk to the orbs goes over the kill's drops; what it picked up that
  is junk (the junk rule, as after the guard's own collect) is thrown away right after the hold, before the walk home
  starts again (`PveController.throwPickedJunk`: `pve: picked up junk on the walk to the orbs (2 rotten_flesh):
  throwing it away`). Track M15: a throw that left nothing (the throw refused it: the kind came back after the last
  throw there) ends the rounds with one line, `pve: the junk on the walk to the orbs stays carried (kept 2 rotten_flesh:
  it came back after the last throw here)`, where the Realm logged `throwing it away` three times in 1 s and threw
  nothing. Any junk throw, at home or not, lands away from the orbs and the other items lying within 16 (`keepOff`:
  where the walk to the orbs and a collect go next), as a home throw lands away from the containers: away from home a
  throw landed by a kill's orbs, the walk to them was refused for it, and a fight there picked the throw back up.
  Track BK2: a walk to the same orb refused again for the same reason (numbers aside) is logged once, the later ones at
  debug (`(said already)`), still counted and kept for `!mend`'s end line; RC20 logged `no walk to the orbs ... they lie
  by what I threw away` every 13.5 s for 2.5 minutes. An orb gone from the world leaves the list.
- **A hold cut at once** (Track RF10). A hold a hostile ended within 6 ticks (`HOLD_CUT_TICKS`) that mended nothing
  is no hold: not counted in the stats or the ledger, no quiet after it (`mend: no hold of the elytra for orbs (ended: a
  hostile (a phantom 24 blocks off flying, with a line on me) after 3 ticks)`, `stats.skipped.cut`). A phantom far off with a
  line on the bot ends a hold in 2 or 3 ticks; those were counted as holds and made the hold counts mean little.
- **A hold that mended nothing** (Track XP1). Neither the held piece nor a worn one gained a use: not a hold (`mend: the
  hold of the pickaxe for orbs mended nothing in 21 ticks (orbs near: 1; ended: the hand was taken ...): not counted`,
  `stats.skipped.nothing`). It quiets the watcher for the orbs it left only when they still lay near at its time limit
  (`unreached`: orbs that do not come); ended by the hand taken, a hostile or the orbs gone elsewhere (the bar, another
  player) it does not, and the same orbs start the next hold once the hand is free. A Realm night logged holds of 19 to
  53 ticks at 1308 -> 1308 with orbs near, and one of 21 ticks the hand was taken from, each counted and quieting.
- **The walk to the orbs.** A kill's orbs fall 4 to 6 blocks off and lie there, so a watcher hold walks once to the
  nearest orb still farther than 1.5 blocks 20 ticks in (no digging, 5 s at most: `WALK_TICKS` 100), under the walk
  rule ("The walk to a kill's orbs with hostiles near"); orbs within 2.5 blocks (`ORB_THROW_R`, and 2 in height) of
  something the bot threw away (`MendHandDeps.throws`, the survival kit's `ThrownItems`) are not walked to: `mend: no
  walk to the orbs 5.0 blocks off: they lie by what I threw away (the walk would pick it back up)` (Track RF9: the
  walk to a fight's orbs picked up the 7 rotten flesh just thrown away, and the throw's line still counted them as
  gone); an ore's hold does the same, and a furnace job's end (the
  window closed) walks to its orbs still lying within 8 (a take's hold can run its 70 ticks with orbs near the furnace
  that never come).
- In a fight the blade, the shield and the armour stay as they are (skills/combat is unchanged).

### The hold rule: which hostiles stop a hold

tasks/mend-threat.ts `holdThreat`. A hold puts a piece that is no blade (an elytra, a spare tool) in the main hand for
0.3 to 3.5 s while the bot stands where it is, its armour on and the shield in the offhand. The first rule was a radius
(any hostile within 16 blocks, its way to the bot never looked at); at a home by a lake and caves that refused every
hold (decision 0110, 6). Now a hostile stops a hold only when it can hurt the bot during it, by the fight rules' own
tests (skills/combat, unchanged), nearest first:

- it hit the bot in the last 10 s (the mob tracker's hit guess);
- it is within the reflex's strike reach (3.9 + 1, eye to box) with a line on the bot;
- a creeper with its fuse lit within 8;
- a shooter (an archer, a witch, a blaze, a ghast, a breeze, a shulker, an evoker, a drowned holding a trident)
  within 16 with a line of sight to the bot's eye (targeting.ts `lineOfSight`: glass and walls block it, a window does
  not);
- a flying mob within its walk bound (below) with a line of sight;
- any other mob whose walking path to the bot (the guard's path probe, pathReach.ts: the bot's own walk, no digging, no
  placing) is no longer than what it walks in the hold (reflex.ts `mobSpeed` x 70 ticks) plus its reach plus one block:
  a zombie 11.2 path blocks, a baby zombie 16.8, a spider 14.6, a creeper 11, an enderman 24.4. A cached path counts 3
  blocks shorter than it was found (the mob may have come that much nearer since), never shorter than the straight
  line; while a new probe runs, a mob that had a path counts by its straight distance and one that had none still has
  none. A mob never probed yet stops a hold within 6 blocks only (a hold or a take waits up to 30 ticks for the probe).

The rule is asked before the piece is moved, before the take and every tick of the hold, and the hand comes back the
tick it says no. Where the body walks away from where it stands, the old radius stays (`MEND_THREAT` 16): `!mend`'s
mine source and the chore's start wait while any hostile is within 16; the walk to lying orbs has its own rule (below).

Nothing in a fight ends a hold by itself: the reflex's blade strike (combat.ts `swapHandOk`) does not take an elytra
out of the hand, it strikes with it; a held pickaxe, shovel or hoe would be swapped for the blade for the strike's tick
and back, and the hold would go on. So the hold rule has to keep a hold out of a fight (measured with the rule
switched off, `MEND_FORCE=1`: decision 0110 "Measured: the hold rule").

### The walk to a kill's orbs with hostiles near

tasks/mend-threat.ts `walkThreat`. The watcher walks to orbs that lie up to 8 blocks off (no digging, at most 5 s) once
a fight is over. The walk asks the hold rule's own tests over the walk and the hold together (100 + 70 ticks), of every
hostile within 16 of the bot or of the orbs: it is refused when a mob hit the bot in the last 10 s; is in strike reach
of the bot or of the orbs with a line; is a creeper with its fuse lit; is a shooter or a flying mob with a line on the
bot or on the orbs; is a walker whose path to the bot is within what it walks in those 170 ticks plus its reach and a
block (a zombie 23.2 path blocks); or is a walker whose way is not known (a probe still running for a mob that had a
path, or no path probe at all). A walker whose probe found no path (a lake behind a wall, a pit, the far side of a
wall) cannot come to the orbs either: the bot walks there without digging, so a way from the mob to the orbs would be a
way to the bot. The refusal is logged (`mend: no walk to the orbs 4.2 blocks off: a zombie 6 blocks off with a clear
way to me (23 path blocks)`), and so is a walk made with a hostile near (`mend: the walk to the orbs with a drowned 6
blocks off (within 16): none within 16 can reach me or the orbs`). With no hostile within 16 the walk goes as before.

The guard's walk to a fight's drops (the collect after a kill) asks the same rule since Track RF10 (`dropsThreat`: from
the bot to where the mob fell, over 200 ticks, the killed mob left out): before, any other hostile within 16 kept the
collect from running while the watcher's walk to the orbs called the same hostile harmless and walked over the drops
anyway. `guard: no walk to the drops: <why>` when it refuses.

### Every point accounted

The probe `MEND_PROBE=account` counts the points a source paid (the orbs the server spawned near the bot: truth's
entity list, every 50 ms), the uses each worn or held piece gained, the points that reached the experience bar, and the
orbs still lying at the end; every point that did not mend is put down to the moment its orb was picked up (before the
hold, in a hold, after the hold ended, never picked up). Results: decision 0110 "Measured: every point accounted".

What it showed: the furnace and the kill lose nothing on flat ground, whatever the furnace's place; points go to the
bar with a damaged Mending piece worn because each orb goes whole to one piece. The ore lost about a quarter because
the hold began only when the server's update_block came back, after the orbs of a block broken beside the bot were
already spawned and often picked up. The rule (skills/dig/digger.ts `predictHook`, tasks/mend-hand.ts `preselect`):
while a `!mend` job has its piece staged in the hotbar, a dig of any ore that pays experience (whoever asked for it:
the miner, the walk's way through) brings the piece into the hand the tick after the break's input has gone out,
before the server answers; the hold that follows takes it over, and with no hold after 1.5 s (`PRESELECT_MS`: the dig
failed) the slot held before comes back. It never moves the piece before the break: the server breaks the block with
what is held then, and lapis, diamond and redstone need the pickaxe. What is left: orbs picked up within two ticks of
the break (one point in seven). Sending the hand change in the break's own batch did not change it, so the digger keeps
the next tick.

### `!mend`: the job and its sources

`MendJob` (tasks/process/mend.ts) gathers experience until the damaged Mending pieces are mended (worst share first) or
the one named is, the bound (`MEND_DEFAULT_MIN` 15, 1 to 120 minutes) or no source. Sources, cheapest first
(`chooseMendSource`):

1. the bot's own furnace (`SmeltControl.held()`: the one a smelt of its left its input in; the output taken, once a
   job);
2. a smelt of what is carried (`SMELT_XP`: raw gold 1 an item, raw iron and copper 0.7, raw food 0.35 by `!cook`,
   cobblestone 0.1; logs and sand are kept; of each throwaway kind only what is over `throwawayMin`, keeper.ts
   `throwawaySpare`: Track RF16, a typed `!mend` smelted the bot's 11 cobblestone beside 16 dirt), sized to the points wanted and to the fuel carried, and for a typed job
   with the home in reach also to the fuel in the chests at home (`homeFuel`: coal and charcoal, then logs, then
   planks, `MEND_HOME_FUEL`): the step carries `fuelHome`, the items to bring, and the job takes them out
   (`withdrawFuel`, the home withdrawal) before it smelts (`mend: fuel out of the chests at home: 8 oak_log`). Before
   Track RF9 a job with no fuel carried stopped `needs fuel` beside chests holding 1 652 logs. The mend chore takes
   only the coal and charcoal at home (since Track XP1; the logs and planks only for a piece set aside or a trip);
3. the same out of the chests at home while they are in reach (the home withdrawal);
4. the ore near (`MEND_ORE_NEAR` 24, outside the base: coal, lapis, redstone, diamond, quartz; `ORE_XP`, quartz counted
   at 3.5 points an ore) with a pickaxe that harvests it, the turn piece held after each ore while its orbs come;
5. fishing (Track XP1, "Fishing for experience" below): a rod carried or in the chests at home, open water within 24
   of home;
6. the post, by night only, with `mendPost` on (below);

A furnace the bot did not fill is never a source (Track RF11): its output is someone else's smelt. Track RF8 took it
last (`took 64 copper_ingot out of the furnace at 10 64 -20 (not mine: ...)`), Track RF11 removed that source; with
nothing else left the job says what it needs (`no source of experience: needs ...`). Before Track RF8 these came first
and the log read `smelted 64 copper_ingot ... (0 s)` for output the bot never put in: commands-smelt.ts `smeltLine`
says `took ... out of the furnace at ... (already smelted; nothing put in)` when the cook put nothing in
(`CookResult.put` 0), for the bot's own furnace.

A smelt step is cut to what one furnace smelts in the time the bound leaves (`smeltFit`: 10 s an item after 15 s for
the walk and the take; 5 s an item, `mendItemMs`, for raw metal with a blast furnace or food with a smoker where the
cooker looks: `!mend elytra 1` puts 9 raw iron in, not 4); with less than one item's time left the job stops on the bound instead (`!mend elytra 1` with
16 raw iron put all 16 in and ran past its minute before Track RF9). A step's experience comes with its output: one
that put items in and took fewer out says so, `put 16 raw_iron in the furnace, took 0 iron_ingot out: the rest is still
in it (the next !mend takes it)`, and with nothing mended the cause is `nothing came out of the furnace yet (its
experience comes with the output)`. A furnace that held nothing gives no step and no line (the collect's log says
`the furnace at 10 64 -20 held nothing to take`, not `took 0 ...`).

The smelt pays as it goes (Track RF17): while input is left the cooker takes what lies in the output every
`COOK_TAKE_TICKS` (1 200 ticks, a minute), each take inside the piece's hold, and a take moves all of the output, into a
matching stack and then other slots (`TAKE_SPLITS` 4), where it took only the room of one stack. A job's step ends as
soon as the pieces have what the job wanted (`need().points` 0), not at the smelt's end. There is no one-minute bound on
a smelt: `smeltFit` fits a step to the time the job's bound leaves (15 minutes by default), and a step is at most
`MEND_STEP_MS` (12 minutes). On a Realm a typed `!mend` smelted 58 raw copper in 581 s beside a carried stack of 18
ingots: the output was taken once, at the end, 46 of 58 (the room of that stack), and 12 ingots and their experience
stayed in the furnace; now the 58 come out over 10 takes and the step ends when the pieces are mended.

A smelt that ends with items still in the furnace says so and leaves them as the bot's own furnace output (Track RF18):
the cooker keeps its last look at the furnace's input and output (`CookResult.leftIn`), logs `cook: left in the furnace
at x y z (interrupted): 5 raw_copper not smelted, 2 copper_ingot not taken`, the smelt's line adds `; left in the
furnace: ... (the next !mend takes it)`, and commands-smelt.ts keeps the furnace as the one its last smelt left items in
(`SmeltControl.held`, with what it holds for the offer's price), so the next `!mend` and the mend chore take it first.
A furnace window gone under a smelt (a lost connection takes the world's windows with it) ends the smelt `interrupted`;
before, the cooker read that as an empty input and ended `done`: on a Realm 29 ingots waited and 59 raw copper went
in, 83 ingots came out and nothing said the other 5.

A typed job takes no source its own offers mark `not worth the time` (Track RF19, `slowOffers`: under `XP_WORTH_PPM`, 1
point a minute, as `chooseOffer` prices an idle need; a smelt of cobblestone at 0.6) unless nothing else is left and the
player named the piece (`!mend pickaxe`); then the choice line says `not worth the time (0.6 points a minute), the last
source left for the piece named`. Unnamed, the job ends with what it passed over: `stopped: no source of experience:
...; passed over as not worth the time: smelting 64 cobblestone from the chests at home (0.6 points a minute) (!mend
<piece> takes it when nothing else is left)`; the needs then name only what pays (Track RF20: `needs something worth
smelting (raw iron, gold or copper or raw food: ...)`, not `cobblestone` beside the cobblestone passed over). On a Realm
a typed `!mend` smelted 58 cobblestone for 0.6 points a minute while its own offers said so. The chore and the trips choose by the planner, unchanged.

A typed job started while a trip to the Nether runs (the chore's, or `!mend nether`'s) adopts it (Track RF19,
`MendJobDeps.netherRunning`, the step's `adopt`): its first step is that trip, waited for and counted with the trip's own
count, and it takes the body and the Mending hand for nothing else until the trip is over (`mend: the trip to the Nether
under way is part of this job`). Before, the job said `a trip to the Nether runs already`, counted it +0, and its next
step's walk to the chests cut the trip's walk to the portal: on a Realm the trip ended `could not reach the portal:
interrupted` with the elytra parked, and the job smelted copper at 3.9 points a minute. `!mend stop` and the job's bound
ask the adopted trip back as they do one the job started.

The piece comes into the hotbar once for the whole job (a move or swap per ore takes longer than the orbs). A step that
gave nothing is not chosen again. The steps are the bot's own commands; `!mend stop`, `!stop` and every command that
moves the bot end the job. The mine source walks and digs away from where the bot stands, so it keeps the strict rule:
with a hostile within 16 the ores wait and the reply says so (`or the coal_ore near mined (not now: a zombie 9 blocks
off (within 16))`). The smelt sources stand at the furnace and use the hold rule. A `!mend` typed in the Nether near
quartz mines it already.

End lines: `mend: elytra 132 -> 143/432 in 2 min: smelted 8 raw_iron; stopped: no source of experience: needs ...`
(the time is the job's own, `jobTime`: seconds under a minute, `in 4 s`, then whole minutes; it read `in 1 min` for a
4.3 s job before Track RF8);
with nothing mended it names the cause, the hand's last refusal in a step that paid nothing: `mend: nothing mended
(uses gained 0: not held: a zombie 5 blocks off with a clear way to me (6 path blocks)) in 1 min: smelted 8 raw_iron;
stopped: ...`. The no-source reason lists what is missing: fuel, something to smelt, an ore with a pickaxe, the post's
reason. The whole end line is logged as `mend: the job's end: ...` (a chat reply may be cut at its limit).
Each piece is paired with itself (Track RF18, `pairPieces`): of its name, never one whose enchantments, prior work or
given name differ (`MendPiece.ident`, `pieceIdent`), the nearest in uses first, then the one in the same place; with
two netherite pickaxes, one at 1531 of 2031 and one full, the line read the full one (`netherite_pickaxe 1531 ->
2031/2031`) where the damaged one had gone to about 1820. A Nether trip's step line says the trip's own count, every
Mending piece's uses, the piece first (`mend: went to the Nether for quartz (41 mined): +204 uses (netherite_pickaxe
+179, netherite_chestplate +23, netherite_boots +2)`), the same words as the trip's own line (Track RF18: the trip said
`netherite_pickaxe +179 uses`, its piece's, and the job `+204 uses`, every piece's).

Each step's choice is logged in one line with the offers it was chosen over (Track RF17, `choiceLine`): `mend: chose a
trip to the Nether for quartz (the portal 60 blocks off) for 57 points: the fastest offer, 22 points a minute; offers:
smelting 64 raw_copper from the chests at home (4.0 points a minute)`. The reason is the job's own: its own furnace's
output first, the planner's fastest offer (the Nether trip), the first source at hand in a typed `!mend`'s order, or
the planner's choice (the chore); at most `CHOICE_OFFERS` 6 other offers, an offer that cannot run with why. The chat
says only the step, as before. Before, a plain `!mend` that went to the Nether said nothing of why.

`!mend status` (`mendStatusLine`): `mend: Mending on elytra 131/432, diamond_pickaxe 1200/1561, diamond_chestplate
500/528 (worn), diamond_sword full; no Mending: trident (1/250, worn out: cannot be mended), diamond_axe`, then the
running job's phase and the chore's line. `!inv` marks `(Mending)` on tools and worn armour and `(worn: !mend)` on a
worn-out Mending one. `!elytra status` and the takeoff's refusal add `it has Mending: !mend elytra mends it (151
experience)` for a damaged Mending elytra.

### Where the points went: the ledger

tasks/mend-ledger.ts `MendLedger` (Track K12), wired in chat/commands-mend.ts. Every tick it reads the bar's total
points (level and progress, `xpTotal`), the uses of every Mending piece worn, held or carried (summed by short name:
`elytra`, `helmet`, `sword`) and the orbs in view; the world's remove event tells it when an orb went, at the body
(within 3 blocks: picked up) or away from it (despawned, or out of view). A rise of a piece's uses or of the bar is
counted only within 8 ticks of an orb going at the body, before or after it (the server may send a piece's new wear
a tick before the orb's removal: a furnace take's did), so a piece taken out of a chest, an anvil's renewal or an
`/xp` is not counted as mending; a kind whose number of pieces changed starts a new baseline. Each rise is put down
to what the bot was doing then: the piece in the hand (a hold), a fight, a walk, a job, idle with a hostile able to
reach it (the hold rule says no) or idle with none. It keeps the last hour.

- `!mend status` adds its own line (the status itself can reach the chat's limit): `mend: the last hour: elytra +40
  uses, helmet +6 uses; 12 points to the experience bar (8 in fights, 4 while walking); orbs 9 left lying, 3 gone
  before they were picked up (about 19 points)`, or `mend: the last hour: no experience picked up`. Orbs not picked up
  are priced at the points a picked-up orb gave in the same window. An orb counts as gone (the bot's loss) only when
  it came within `LEDGER_LYING_R` (32 blocks) of the bot while in view: an orb seen far off (another player's kill, a
  farm at the edge of view) that despawned or left the view is no loss of the bot's (Track RF8; before, every orb
  removed away from the body counted, whatever its distance).
- A `!mend` job's end is followed by `mend: where the points went: ...` for the job's own time; the log's `mend: the
  job's end: ...` line carries both.
- Each use counts once (Track RF17): the ledger also keeps every fall of a piece's uses while its number of pieces
  stays (`worn`), and a piece both mended and worn in the window is said as its real change with both parts:
  `pickaxe +226 uses (358 mended, 132 worn)`; one not worn as before, `elytra +40 uses`. On a Realm's Nether trips the
  line said `pickaxe +358` and `+547` for real changes of 226 and 340: the mending was right (53 quartz at 3.5 points
  an ore, half a point a use: 358 uses), and the 140 digs had worn 132 off meanwhile; read as the change it counted
  the wear twice.

The same counting, kept per orb and per kill with the bot's state, is the e2e probe test/e2e/mend-night.ts (below).

### The post: kills by night as a `!mend` source

`mendPost`, default off; tasks/process/mend.ts `postCheck`. A kill pays 5 points (10 uses) for a zombie or a skeleton,
and by night the mobs come to where the bot idles. The post is that spot: home when a home is set (the bot within 8
blocks of it; guard centres on home while no command runs), else where the bot stands. It is the last `!mend` source,
after the furnaces, the smelts and the ore near, and only by night: the job stands there and lets the rules that exist
kill what comes: guard (16 blocks round home), the reflex, the flee rules, the shield, the armour; none of them is
changed. The watcher holds the job's piece for each kill's orbs once the fight is over (the hold rule), and walks to
orbs that lie when the walk rule allows. The post never looks for mobs (no `!kill`, no walk out), and never fights
what the rules would flee: the first flight on foot ends it for the night.

Refused, with the reason named in `!mend`'s end line (`or a night at the post (not now: guard is off (...))`; it comes
last, so a reply cut at the chat's limit can lose it: the whole line is logged):

- the setting off (`mendPost is off`, named by night only);
- in the Nether or the End (no night there; ghasts and piglins are not the night's mobs);
- by day, or with the time of day not known;
- guard off (the post is the fight rules killing what comes), no sword or axe carried, no chestplate worn (the night
  rule of `!come`, `!follow` and `!kill`);
- health or food under 14 (the trip readiness's `PREP_BELOW`: under it the bot prepares before going anywhere);
- the night shelter or the bed taking the bot in tonight (the post never keeps the bot out of them);
- home more than 8 blocks off (the post is home).

It is asked before the step and every half second while the job stands; it ends the post at dawn, at those bounds, at
the first flight on foot, after 30 s (`POST_AWAY_MS`) farther from home than the guard's radius plus 8
(`POST_GUARD_SPAN`: a guard fight is the post's work; with an 8-block bound the post ended in 7 of 10 nights at 13 to
20 blocks off while the guard went on killing), at the job's time bound, or when every piece is mended. The end line:
`mend: elytra 132 -> 152/432 in 1 min: stood at the post (home) for 2 kills; stopped: the post: the 1-minute bound`.

It stays off because it mends no more than the watcher does anyway (the kills are the guard's, with or without the
job); what it gives is a `!mend` that does not end at night with `no source of experience`, and an end line with its
kills. About a quarter to a third of a kill's points mend: with other hostiles about the hold rule refuses a hold or
ends it, and a kill beside the bot leaves orbs that are picked up before the fight's end frees the hand; the split is
counted in "Where a night's kill points go" below. The hold rule is the safety rule; it was not loosened. It needs a
blade and a chestplate, so no bare or early kit can start it. Nights measured: decision 0110 "Measured: the post".

### Where a night's kill points go

The game gives each orb whole to one damaged Mending piece the bot wears or holds, chosen at random; a full piece takes
none, a piece only carried takes none, and with no damaged Mending piece worn or held the points go to the experience
bar. So where a night's kill points go depends on what is in the hand when each orb is picked up, and on which worn
pieces are damaged. The gauntlet counts it (test/e2e/mend-night.ts with gaunt-mobs `MOBS_NIGHT=1
MOBS_NIGHT_MEND=watch MOBS_ACCOUNT=<file>`): natural spawns from dusk to dawn, guard 16 round home, the live kit
(netherite, a diamond sword) and a damaged Mending elytra carried; `MOBS_NIGHT_KIT=mending` makes the helmet and the
leggings damaged Mending pieces (the chestplate and the boots full Mending, the sword Mending). Per kill it groups the
orbs, says which went at the body and what each rise went to (the bar, the elytra, a worn piece, the sword) with what
the bot was doing, and why each orb not picked up was not: never within 8 of the bot while its hand was free (the
fight went on, or the kill was far out), held for but not reached (the walk rule said no, or the orbs were farther than
the walk), within 8 with the hand free and no hold.

What was lost before Track K12, 6 nights (decision 0110 "Measured: where a night's kill points go"):

- **To the bar** (no damaged Mending piece in the hand): in fights (the sword is held), on the walk home after a fight
  (the home return keeps the hand from being free) and on the walk to the drops, and idle in the 200 ticks after a
  hold that mended nothing (the watcher's quiet was for every orb, so a new kill's orbs waited).
- **Lying or gone**: orbs of a kill far out or in a fight that went on, and orbs the walk rule kept the bot from.
- **To the worn pieces**: with damaged Mending armour worn, the worn pieces take most of what a hold picks up (with
  two damaged worn pieces the elytra took 23 to 40 of each 100 points picked up while it was held). Nothing is lost there: the armour is
  mended instead.

Three changes, none of which loosens the hold rule or the walk rule: the quiet after a hold is for the orbs it left
(a new kill's orbs start a hold at once); the walk to a fight's drops holds the piece (it runs only with no other
hostile within 16); the walk home after a fight is stopped once for its orbs (`fightOrbs`, on: "The watcher" above).
With the elytra only, the elytra's points a kill went from 1.96 to 2.73 and the bar's from 1.30 to 1.08; with the
damaged armour worn the pieces mended 3.26 points a kill before and 3.33 after, orbs not picked up 1.64 -> 1.10. No
death in 12 nights; the HP lost per kill 0.18 before, 0.16 after.

### The mend chore

`autoMend`, default on; tasks/process/mend.ts `MendChore`. The shape of the milk, rockets and elytra chores: an auto
process at chore priority that asks once a second and runs only by day, with no user process, no `!mend` running, no
fight, the survival kit idle, no respawn or save hold, the bot in the home area and no hostile within 16 that can
reach it or hurt it from where it is (below). The home area is every home chore's (docs/dev/home.md "The home area",
Track RF23): the home point's reach (`homeChestRadius` + 8 across, 16 up or down) and 8 across of each known home
container and of the anvil by home, where the home chores leave the bot standing (Track M15 had its own: 16 of home or
6 of a container). Out of it with a piece to mend the chore says why once a state: `mend chore: not here: 22 blocks
from home, out of the home area` in the log and `(not here: 22 blocks from home, out of the home area)` in `!mend
status`. On the Realm the bot idled by the barrels where the chest scan ends, 21.5 from home: the chore never started
there, and said nothing. It starts for a Mending piece at or
under 75 % of its uses (`MEND_CHORE_SHARE`; a piece nearly full would send the bot to the chests for a point or two)
and runs a `!mend` job with the cheap sources only:

- the output of the furnace a smelt left its input in (a smelt stopped by a flee, a fight or a death: the output is
  known to wait there; other furnaces are not opened on the chance);
- raw iron, gold or copper out of the chests at home in reach (`MEND_CHORE_MIN_XP` 0.7 points an item: not
  cobblestone, not food), withdrawn and smelted on a furnace already standing where the cooker looks (it never crafts
  or sets one down), with the fuel carried.

Never what is carried (that stock may be on its way somewhere), never food, never the post; the ore near only with
`mendTrips`. Since Track XP1 the chore does not take these in a fixed order: it prices them with fishing and the
night's fights and runs the fastest worth its time ("Choosing a source of experience" below).

Since Track RF10 the chore asks for its source before it takes the body: with none (no furnace output known, no raw
ore at home, no fuel) it does not start, logs `mend chore: the elytra at 300/432: not now: no source of experience:
...` once a reason and waits 10 minutes; before, it pre-empted the home chore's chest reading (the newer of two chores
of one rank wins), ended in no time with nothing done, and the reading was not taken up again. It also waits while
another chore is at work (an auto process at chore rank or above that is not idle). A home chore job another chore cut
(its chest reading, its unload) runs again first when the body is free, at home and with no user process, whatever
the next look would start. Since Track XP1 any process at work keeps the body from the chore whatever its rank, and a
walk home not yet ended does too (on the Realm the chore took the guard's walk home after a fight 0.24 s into it, the
walk ranked under the chores): the chore asks again when it is over, no timer. The
smelt runs inside the chore's own process (`SmeltControl.inline`): a user process of its own would pre-empt the chore
that started it. A typed command pre-empts the chore and ends its pass; `!mend` ends it too. `!mend stop` ends the
pass under way and holds the chore off for 10 minutes (Track RF19, `MEND_STOP_HOLD_MS`, `MendChore.holdOff`), or until
the next typed `!mend` or `!mend nether` (`unhold`); the reply says so in its one line (`mend: stopping; autoMend waits
10 min (!mend starts it again)`) and `!mend status` shows `(held by !mend stop for 7 more minutes)` for the hold's whole
time, read from the hold itself (Track RF20, `MendChore.holdWhy`: the status said the last check's reason, `the night's
fights at home ... pay the most now`, three times in 2 minutes while the chore backed off after its pass); a typed
`!mend` lifts it from the status too. On a Realm the chore started a trip to the Nether again 8 s after a `!mend stop`.

**Which hostiles keep it off** (Track RF12, tasks/mend-threat.ts `choreThreat`). The hold rule's tests over the chore's
minutes: a hostile within 16 counts when it hit the bot in the last 10 s, is in strike reach, is a lit creeper within 8,
is a shooter (an archer, a witch, a drowned with a trident, ...) within 16 with a line of sight to the bot's eye or a
flying mob with one, or is a walker whose path to the bot (the guard's probe, no digging or placing) is at most 32
blocks (`CHORE_PATH`). A walker with no path (water it cannot leave, a wall, a pit) does not count. A walker whose probe
has not answered yet keeps the chore from starting until it does, and stops a pass under way only within 6 blocks;
Track RF42: the chore's reason then names it (`not now: a zombie 14 blocks off, its way to me not known yet`, said
once a state like a threat; before, the last reason stayed and nothing was said), and a walker no probe has answered
in `WAIT_MAX_MS` 15 s (a start no probe can take) counts only within 6 blocks with a line of sight. Every mob the rule
asks about is probed in turn (the guard's probe queue, [pve.md](pve.md) "Path-reachable targets"). The chore says why it does not start once a state: `mend chore: not now: a zombie 10 blocks off with
a way to me (12 path blocks)` in the log, and `!mend status` shows the line it has now. On the Realm 4 drowned in the
water within 16 of home kept the chore from starting by day for minutes, silently (the old rule: any hostile within
16); killed, it started 1.3 s later. The steps that stand at their source (the fishing between casts and in a cast, the
ore step) stop by the same rule, for the chore and for `!mend`: on bds-farm the chore started past 3 drowned penned in
water 13 blocks off, and its fishing ended at once for them (`fishing ended: a hostile (a drowned 13 blocks off (within
16))`) before the steps took the rule.

**Every home chore takes this rule** (Track RP1, Track CT1). The repair chore, the elytra swap (`autoElytra`), the
rockets (`autoRockets`), the milk (`autoMilk`) and the kit's blocks (`shellBlocks`) chores count a hostile as the mend
chore does, each within its own 16 (`REPAIR_THREAT`, `ELYTRA_THREAT`, `ROCKETS_THREAT`, `MILK_THREAT`, `BLOCKS_THREAT`).
One wiring serves all six (`fightThreatDeps`: the fight's mob tracker, the planner's grid, the guard's path probes;
`choreThreatOf`: the rule from where the bot stands at each ask) and one handling: a pass under way is cut by a threat
that is more than a probe still running (`cutsPass`); the start waits for any threat, says `not now: ...` for one that
is (`choreStart`, once a state in the log) and, Track RF42, for a probe still running too, naming the mob (before, it
waited silently keeping the last reason: on the Realm the vault chore's named a drowned killed 10 minutes before).
The eggs and the vault chores take the same rule. The milk job's milker asks the rule at each
cow and every 5 ticks of a far walk, ending for a threat that is more than a probe. Each chore's status shows the reason
(`!elytra status`, `!rockets status`, `!milk status`, `!repair status`); the blocks chore has none of its own, so
`!goals` and the panel's goal row show any chore's `not now: ...` (and since Track RF23 its `not here: ...` out of
the home area, docs/dev/home.md "The home area"). On bds-home (BDS 1.26.60) three drowned penned
under the floor about 4 blocks below the bot held the elytra swap off for good under the old rule; with the rule the
swap waited for a husk 9 blocks off with a way and started 0.3 to 1.1 s after it went (5 runs).

**The smelt fills the furnace and goes** (Track RF12). The chore's smelt puts the fuel and the input in and leaves
(`CookOptions.leave`, the smelt job ends `left` with the ticks until the input is smelted); the furnace is the bot's own
output from then on (`SmeltControl.held`, `readyIn`). Until it is ready within 20 s (`MEND_FURNACE_WAIT_MS`) it is no
source to stand by: the pass takes another source meanwhile (fishing) and fills no second furnace, or ends with `the
furnace at x y z smelts what I put in (ready in 250 s): I come back for its output`, and the chore asks again when the
output is ready (`MendJob.backIn`, the report's `backIn`). Then the furnace's output is its first source. A trip's mend
still waits at the furnace (the trip is priced on it); a typed `!mend` runs `!smelt` as before. On the Realm the
chore's smelt of 32 raw iron stood 53 s by the furnace, took nothing out and was pre-empted: the time paid nothing.

The bound: at most 32 items smelted by the chore in any hour (`MEND_CHORE_ITEMS_HOUR`, a ledger of the last hour). 32
raw iron pay about 22 points (45 uses) in 320 s of one furnace and burn 4 coal: a short flight's wear back each hour
of idling at home, while a day of such hours still stops at 12 stacks, so a stock of ore the owner keeps for something
else is not turned into ingots, nor the carried fuel burnt, by a chore nobody asked for. A pass that mended nothing
waits 10 minutes. `!mend status` adds the chore: `autoMend on; 8 of 32 items this hour`, or why it waits (`no Mending
piece at or under 75 % of its uses`, `the bound of 32 items smelted in the last hour`, `no home set`, `not here: ...`).
The chore's replies start `mend chore: `.

### Choosing a source of experience

Since Track XP1 nobody has to type `!mend` for the gear to stay usable: the chore and the trip readiness choose the
source by time (tasks/xp-plan.ts, decision 0110 points 19 to 24). The typed `!mend` keeps its fixed order above (with
fishing after the ore near).

**The need.** Idle (`upkeepNeed`): a Mending piece at or under `XP_UPKEEP_SHARE` (75 %) of its uses; the job then
mends every damaged Mending piece to full. A piece nearly full never sends the bot anywhere (431 of 432 is no need).
Critical: a piece set aside at `mendAt` (it is not used until mended). A trip (`tripNeed`): the elytra lacks
`need - (left - limit)` uses for the trip (fly/wear.ts `tripCover`); the points for them and `XP_TRIP_MARGIN` (5), never
past full; none when the elytra covers the trip, has no Mending, or no elytra could cover it. A trip's need is
critical.

**The offers** (tasks/process/mend.ts `mendOffers`): each source the bot knows of now, as points a minute that reach
the piece while it runs (`ppm`), the seconds before it pays (`setupS`: the walk at 3.8 blocks a second, a withdrawal
from the chests at home 9 s, the furnace's setup 15 s) and what it holds (`cap`):

| Offer | ppm | Setup | Notes |
| --- | --- | --- | --- |
| a smelt of raw iron or copper (the chore: from the chests at home) | 4.2 (0.7 an item, 6 items a minute); 8.4 with a blast furnace where the cooker looks (12 items a minute, `fast.ores`, Track SB1; never one that is part of a machine, Track SB2) | 15 s, a withdrawal 9 s, fuel from home 9 s | the hour's bound: 32 items |
| a smelt of raw gold | 6; 12 with a blast furnace | the same | |
| cooking raw food (a typed `!mend` only) | 2.1; 4.2 with a smoker (`fast.food`) | 15 s | |
| a smelt of cobblestone | 0.6 | 15 s | under the idle worth (1 a minute): never idle |
| the ore near | `ORE_XP` x 0.86 x 6 (coal 5.2, lapis or quartz 18, diamond 26) | the walk to the nearest | risky (`mendTrips`) |
| fishing | `XP_FISH`: 2.8 points a catch reach the piece, a catch every 27 s plain, 21, 15, 9 s at Lure I, II, III (6.2 to 18.7; Lure III measured 16 to 21 points a minute: the chore n48, the Realm's chore and a trip's mend, Track FR8) | the walk to the bank, 12 s, a rod from home 9 s | water within 24 of home; to 64 risky |
| the night's fights at home | 2.25 (`nightPpm`) | the seconds to dusk | passive: no step, the bot idles |
| the trip to the Nether for quartz (`mendNether`, Tracks NQ1, NQ2) | 33.5 (`XP_NETHER`: 50 points picked up a minute x 0.67; a portal's own past trips replace it: `portalPrice`) | the walk to the overworld's `portal` waypoint and back, two crossings of 12 s | at most 67 points (`tripPoints` 100 picked up, the average of the digging trips to new portals: 108); a typed `!mend` and the chore, never a trip's mend; offered with why it would be refused (no golden piece or pickaxe, health or food under 14, the last trip through the portal found the quartz within 24 mined out over loaded ground, a trip ended 10 minutes ago without mending) so never chosen then (docs/dev/nether.md "The quartz trip") |

The bot's own furnace output is not an offer of the chore: it is always taken first (it is free and waiting). A
trip's mend prices it as an offer of its own (Track FR8): the furnace the smelting chore left filled, its input's
`SMELT_XP`, ready or due, `smeltSetupS` + its wait + `collectS` (5 s) (docs/dev/flight-kit.md "Mending first"). The
owner's furnaces are never the chore's.

**The price** (`priceOffer`): `seconds = setupS + points / ppm x 60` for the points wanted (or all the offer holds),
and the rate over that time. **The choice** (`chooseOffer`): the fastest rate wins. Idle, nothing under `XP_WORTH_PPM`
(1 point a minute) runs: a smelt of cobblestone is not worth the walk, and with the night near its fights win (the
chore then waits: `not now: the night's fights at home (night in 5 min) pay the most now`). A risky offer (a dig away
from where the bot stands, water out of the home's reach) only with `mendTrips` on (default off). Fuel: the chore and
the trip take coal and charcoal out of the chests at home; logs and planks only when the need is critical (a piece set
aside, a trip waiting). The chore logs its choice and what it passed over as it starts: `mend chore: fishing at the
water 6 blocks off (14 points a minute; about 9 min for 116 of 116 points); passed over: smelting 32 raw_iron from the
chests at home (3.6 points a minute)`. A portal it would have taken but for its refusal is named in a few words in the
reason it gives for waiting (`!mend status`, `!goals`; Track RF23, the source's `refusedShort`, nether-trip.ts
`sourceRefusalShort`): `the night's fights at home (night in 3 min) pay the most now (1.9 points a minute); the portal:
mined out, offered again in 24 min` (or `no quartz in reach last trip, ...`, `a trip ended 4 min ago, ...`, `no golden
armour piece`, `no pickaxe`, `health or food under 14`). On the Realm (RC23) a mined-out portal was passed over with no
word, so the chore's wait read as if nothing else were on offer.

**The chore with the planner.** The pass (`MendChore`, 10 minutes) runs the chosen step, then chooses again, until the
need is met, its bound, or a step that paid nothing (that source is not chosen again in the pass). The hour's bound of
32 items limits only the smelts: a chore that may fish does not stop on it. Any command, a hostile within 16 or the
night ends it as before. The chore's ore step (with `mendTrips`) is dug inline (`mineInline`: the nearest exposed ores,
the piece in the hand at each break), since a `!mine` of its own would be a user process that pre-empts the chore.

**A trip** (Track XP2, decision 0110, Track XP2 addendum; docs/dev/flight-kit.md "Mending first"): when the worn or carried
Mending elytra does not cover a trip and no carried spare does (the elytra's own step puts that on), the trip's flight
decision (chat/commands-fly.ts `coverShort`) asks `tripPlan` for the fastest of three: flying the part the elytra
covers and walking the rest (Track FR5, priced by its real takeoff, flight and walks once the part is decided),
mending the shortfall at the best offer near the start and flying the whole trip (`flySeconds`), and walking it all
(`walkSeconds`). The mend wins only when it saves 30 s or more (`XP_TRIP_SAVE_S`) on the better of the other two and
the offer holds the whole need. **Near the start**: a trip's offers are those that pay within `XP_TRIP_NEAR` (64)
blocks of the body (`XpOffer.walk`, `nearOffers`, `MendPlan.near`): the water's stand, the ore, the home for its
stock (a smelt or a rod at home), the bot's furnace; water far from home is searched round the body and stays a risky
offer (`mendTrips`). The job stops at the uses the trip needs (`until`), not at full, and runs as a user process of
its own (tasks/process/mend.ts `TripMendProcess`, the readiness stock's `mendFor`): survival pre-empts it and it runs
again to the same `until`; the trip's stop ends it and the trip. The trip readiness's `mend` step itself mends nothing
(its `needed` is false): the choice is said up front by the flight. The plan's line goes to the log once a trip:
`fly: the elytra does not cover the trip to x (3000 blocks; short by 48 points): mending the elytra first (48 points,
fishing at the water 6 blocks off: about 4 min) and flying
(about 2 min) beats flying 1147 blocks and walking the rest (about 9 min) and walking (about 13 min)`.

### Fishing for experience

skills/fish/fisher.ts. The place (`findFishSpot`): a standing cell on solid ground near home (24 blocks, 64 with
`mendTrips`) from which a cast's hook, flown as the server flies it (`castFlight`, below), comes down in the water
clear of every block and floats where the water is 2 deep and goes on `FLOAT_MARGIN` (0.7) round it, also when it is
thrown `FLIGHT_SPREAD` (8 %) slower or faster; the water's top at most `FISH_DROP_MAX` (4) under the feet; nearest
home first. The stands tried are the cells within 9 of deep water, nearest first, at most 48 of them and 12 000
flights a search (a dry shore costs no more). Track RF64 (`STAND_FAIL_NEAR` 2, `FishSearchInfo`; Realm check 60: `!fish`
from home said `no open water within 32` with a pond 30 off, its tries spent on the lawn cells by a narrow arm of it):
only a stand with water in reach counts as one of the 48, a stand none of whose casts works passes over the stands
within 2 of it (1 up or down) for the rest of the search, and a search that found water but no stand names the water
(`no stand within 32 blocks casts into the water (12 stands tried); the nearest open water is at x y z, 9 blocks
off`). Of a stand's casts (the yaws toward the water in reach, 5 degrees apart;
pitches -10 to 60 by 5) the one with the most water round where it floats (to 1.45) wins, then the one that floats
nearest 7 blocks out. The spot carries the aim (`FishSpot.aim`: yaw, pitch, where it floats and the eye it was
planned from); a body more than 0.25 off that eye has its pitch found again from where it stands (`aimFrom`).
A stand whose casts threw no hook, lost it, landed it on dry ground or had no bite in 60 s 3 times running is left,
with the cells beside it, for an hour (Track RF27: the whole place was; the next stand of the same water is offered).
The rod (`rodSlot`): the carried rod with the most Lure, then the most uses over the worn-tool limit, else
one out of the chests at home (the home withdrawal, the most Lure first). Since Track RF12 a rod at home is priced by its
Lure as the chest memory read it (`ChestRecord.lure`, the best Lure of the loose rods in a chest; a Lure III rod taken
out of a chest was priced at the plain rate, 6.1 points a minute against about 18 measured), and the unload keeps the
best rod carried (the most Lure, then Mending, then the most uses left; a Mending rod stays as any Mending piece): the
Realm's unload stored the Lure III rod and kept a fished plain one with Mending.

The cast on the wire (measured on BDS 1.26.60.6, test/e2e/xp-sources.test.ts `XP_PROBE=fish`): the rod held, an
`inventory_transaction` `item_use` `click_air` (as a bite of food starts) throws a `minecraft:fishing_hook` entity
along the look; the server sends `fish_hook_tease` events as the fish swims up, then `fish_hook_hook` on the hook at
the bite; the same click reels in: the catch flies to the body and its orbs spawn at the body (0.8 to 1.2 blocks from
the feet), picked up 0.03 to 2 s later; one use of the rod a catch. The piece is put into the hand the tick after the
reel (`MendHand.preselect`) and held while the orbs come (`catchOrbs('fish')`); the next cast selects the rod again.

What the cast keeps right:

- The rod's slot is announced (`mob_equipment`) before every cast, even when the model has it selected. After a reel
  the server sends an equipment packet for the rod's wear that crosses the hold's own select and moves the model's
  selection back to the rod while the server holds the piece. The hold (tasks/mend-hand.ts) tells this from a skill
  taking the hand by the inventory's count of the client's own selections (world/inventory.ts `selects`): a selection
  that moved with no select of the client's is the server's, and the piece is selected again (3 times at most,
  `HOLD_RESELECT`); a skill's select still ends the hold.
- 3 s after the cast (`FISH_WATER_MS`) the hook must float on water (its cell or the one under it is water,
  `hookInWater`); one on dry ground is reeled in and counts as a miss.
- A hold that has the hand while the hook is out (the watcher's, for orbs of the last catch that came late): BDS takes
  the hook in as the hand leaves the rod (3 times in a 4-minute run of about 25 casts); the cast ends `the hand left the rod`,
  which is no miss of the place, and the next cast throws again. A hook still out when the hand comes back is reeled
  in on a bite within 1.5 s, or by the next cast before it throws.
- The body off its bank cell by more than 1.2 blocks is walked back before the next cast; the holds at a bank never
  walk to orbs (the catch's orbs come to the body, a step there can be into the water).

| Case (bds-farm, Lure III unless said) | Bite after the cast | Points a catch | Where they went |
| --- | --- | --- | --- |
| a plain rod, nothing with Mending (n3) | 17 to 32 s, 24 on average | 0 to 3 (6 in 3) | the bar |
| Lure III, nothing with Mending (n5) | 2.4 to 14 s, 7.6 | 1 to 5 (17 in 5) | the bar |
| Lure III, a Mending elytra worn (n5) | 2.9 to 17 s, 8.0 | 2 to 5 (18 in 5) | the elytra 36 uses, the bar 0 |
| Lure III, the elytra into the hand the tick after the reel (n5) | 8.1 to 14 s, 11.2 | 2 to 5 (18 in 5) | the elytra 30 uses, the bar 3 |
| the chore by itself (`XP_PROBE=chore`, Lure III, the hold after each reel, n48) | a catch every 10 s with the reel and the hold | 3.0 (146 in 48) | the elytra 260 uses (130 points), the bar 16 |

The hook's flight (Track RF27, measured on BDS 1.26.65 from its own `add_entity` and `move_entity_delta` packets,
test/e2e/rf27-fish-cocoa.test.ts `RF27_CASE=probe`, pitches -20 to 75 from a bank 0 to 3 blocks over a wide pool;
`HOOK_FLIGHT`): it appears 1.24 over the feet and 0.15 ahead whatever the pitch, moves 2.63 x 0.91 along the look in
its first tick with 0.074 off its rise, and each tick after keeps 0.91 of its speed with 0.166 more fall; the tick after
it enters the water it moves 0.82 of that tick's way across, then half the last each tick, below the surface, and
floats up where it stops. Every position of the probe is within 0.01 of that; where it settled within 0.1 (0.4 for one
steep cast from 2 over the water). From a bank 1 over the surface it settles 12.8 blocks out with the look level, 7.8 at
20 degrees down, 5.0 at 40, 3.3 at 60; at 75 it lands on the bank. `castFlight` flies it over the cells in steps of 0.2,
its middle and 0.15 to each side and under it (`HOOK_HALF`) stopped by any box; the glide stops at a bank or a rise of
the bottom. The old place (a cell 2 to 5 off, the eye's straight line clear) put the hook 3 or more blocks past the look
and under the eye's line: on Realm check 27, 9 of 9 casts from 3 stands came down on land (a pond 3.5 blocks behind its
bank: the hook met the bank 1.4 before the water; a lake stand with a block 1 high beside it: the hook's path ran 0.01
under the block's top). On BDS the old look came down on a pond's bank (the water a block under the bank) and on a
ridge 1 high between the stand and a lake, 3 of 3 and 3 of 3; the planned casts landed in the water. BDS let one cast
through whose middle passed 0.01 under a block's top; the Realm did not: the flight keeps 0.15 clear.
The log says where each cast that missed came down and where it was at the look (`fish: not in the water from x y z
(aimed yaw Y pitch P to float at x y z; it came down at ..., was at ... (grass_block) at the look)`). A catch is a fish (cod, salmon, pufferfish) or now and then
junk or a treasure (a bowl, leather, a nautilus shell): the bot keeps or throws it as any other pickup.

## Tests

```sh
pnpm --filter bot exec vitest run --project unit survival            # the kit (fakes)
pnpm --filter bot exec vitest run --project unit mend                # Mending (skills/mend.test.ts, the post and chore tests)
node scripts/bds.mjs --profile surv up && node scripts/bds.mjs --profile surv pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e surv-       # surv-eat, surv-keep, surv-avoid (~2 min)
BDS_E2E=1 PVE_BDS_PORT=19182 PVE_BDS_CONTAINER=bds-surv pnpm --filter bot exec vitest run --project e2e pve-combat pve-follow
```

| File | What |
|---|---|
| `bot/test/unit/skills/survival.test.ts` | the kit's rules on fakes (27 tests when written) |
| `bot/test/unit/food-safety.test.ts` | rotten flesh, the Hunger effect, the food stock |
| `bot/test/unit/skills/sleep.test.ts`, `bot/test/unit/night-bed.test.ts` | the sleep controller and the bed routine |
| `bot/test/unit/fire-escape.test.ts`, `bot/test/unit/nether.test.ts` | the fire escape, BurnWatch, FireProcess |
| `bot/test/unit/rf22.test.ts` | the way out of a block (the rules, the process on a fake loop), with Track RF22's other cases |
| `bot/test/e2e/survival-inwall.test.ts` | the way out of a block on bds-pve (`INWALL_MAT`, `INWALL_KIT`, `INWALL_SCENE`, `INWALL_ARM=before` removes the process) |
| `bot/test/unit/skills/mend.test.ts`, `bot/test/unit/tasks/mend-post-chore.test.ts` | Mending rules, the post, the chore |
| `bot/test/unit/xp1.test.ts` | the choice by time, the trip's plan, the place to fish, one cast on fakes, the hold after a reel |
| `bot/test/e2e/xp-sources.test.ts` | what fishing and breeding pay on bds-farm (`XP_PROBE=fish,breed`; `trade` is written, its villager's trades did not list the crops), the chore fishing by itself (`XP_PROBE=chore`, `XP_CHORE_MIN`; every log line of the run to `<XP_OUT>-chore-log.txt`) |
| `bot/test/e2e/surv-{eat,keep,avoid}.test.ts`, `surv-truth.ts` | the kit on bds-surv |
| `bot/test/e2e/gaunt-sleep.test.ts`, `gaunt-food.test.ts`, `gaunt-mobs.test.ts` | sleeping, food through a night, the post's nights (`MOBS_NIGHT=1 MOBS_NIGHT_MEND=post\|watch`) on bds-gaunt; where each kill's points go (`MOBS_NIGHT_KIT=elytra,mending` a kit a night, `MOBS_ACCOUNT=<file>`: test/e2e/mend-night.ts, "Where a night's kill points go") |
| `bot/test/e2e/pve-fire.test.ts` | the fire escape on bds-pve (`FIRE_CASE=probe`, `pit`, the ledge, wood and lava cases) |
| `bot/test/e2e/mend.test.ts` | Mending on bds-farm; probes `MEND_PROBE=rules,furnace,ores,mobs`, `reach`, `account`, `walk`, `MEND_FORCE=1` |
| `bot/test/e2e/nether-quartz.test.ts`, `nether-stay.test.ts` | quartz near Nether sites (`NETHER_PROBE=quartz`), the stays with mobs (`NETHER_PROBE=stay`, `STAY_KIT`, `STAY_SUMMON`, `STAY_GOLD`, `STAY_BACK`) |

Env for the surv suites: `SURV_BDS_HOST` (127.0.0.1), `SURV_BDS_PORT` (19182), `SURV_BDS_CONTAINER` (`bds-surv`),
`SURV_VERBOSE=1` (bot logs); version and transport from `bot/test/e2e/env.ts`. Every run uses its own random 256-block
cell from x, z = 12288, random truth request ids, a per-run summon tag, and removes its mobs and drops at the end.

### Truth commands

| Command | Reply |
|---|---|
| `food player` | `{ name, food, saturation, exhaustion, health, tick }` |
| `setfood player food [sat] [exh]` | the same after setting |
| `givedamaged player typeId damage [n]` | n items with that durability damage in the first free slots |
| `setslot player slot typeId\|air [amount] [damage]` | one inventory slot exactly |
| `durability player` | `{ slots: [{ slot, typeId, amount, damage, maxDurability }], equipment: { Head: {...}, ... } }` |
| `unequip player` | empties the armour and offhand slots |
| `items x y z r [typeId]` | item entities within r with their item type and amount |
| `uselog [sinceTick] [player\|*]` | `{ now, events: [{ tick, kind: start\|complete\|stop\|release, player, typeId, useDuration }] }` |
| `bed x y z direction` | a bed, both halves (gaunt.ts) |
| `sleeping player` | `Player.isSleeping` and the time of day (gaunt.ts) |
