# Survival kit: eating, armour, tool wear, inventory keeping, avoidance (PLAN.md task 7.11)

Track S, wave 6. Everything below was measured on **BDS 1.26.60.6** (`bds-surv`, udp/19182, RakNet,
offline, flat world, **difficulty normal**, truth pack) with bedrock-protocol `c9e1fbf2` /
minecraft-data 3.117.0 + the 1.26.60 patch on 2026-10-29. Decision record:
[decisions/0014-survival-kit.md](decisions/0014-survival-kit.md). Why: in the wave-5 full gate the bot
died once at night in a zombie crowd with no armour and no food.

The kit runs on the afk task whenever walking is on (`--walk`, `--home`, `--shelter`, a Realm target):
`tasks/registry.ts` calls `registerSurvivalCommands(...)`, which builds a `SurvivalKit` on the movement
stack and the PvE controller.

```ts
const kit = new SurvivalKit({ skills, world, loop, hotbar, containers, source, combat: pve.combat, inactive, settings, logger });
await kit.eat();              // !eat
await kit.equip();            // !equip
await kit.drop('string', 5);  // !drop string 5
kit.summary();                // !inv
kit.overrides.avoidMobRadius = 0;   // local override (a settings registry drives `settings` at merge)
```

## Files

| File | What |
|---|---|
| `bot/src/skills/survival/eat.ts` | `FOODS` (nutrition, saturation, use ticks), `wantsToEat`, `chooseFood`, `useItemTransaction` / `releaseItemTransaction`, `EatController` |
| `bot/src/skills/survival/armour.ts` | `armourSlotOf`, `armourScore`, `planArmour`, `ArmourController` (window 120) |
| `bot/src/skills/survival/tools.ts` | `maxDurability` (Bedrock table), `durabilityLeft`, `makeToolOk(limit)`, `hasMending` and `enchantLevel` (Track K5: the one enchantment reader with world/inventory.ts `tagEnchants`) |
| `bot/src/skills/survival/keeper.ts` | `THROWAWAY_BLOCKS`, `DEFAULT_JUNK`, `neverDrop`, `planKeeper`, `InventoryKeeper` (stock, drop junk, `drop(name, n)`) |
| `bot/src/skills/survival/screen.ts` | `StackRequests`: own item stack requests (ids from -100001 down) and the inventory screen (`withScreen`) |
| `bot/src/skills/survival/index.ts` | `SurvivalKit` (the 10-tick rules, the hooks), `SurvivalSettings`, `DEFAULT_SURVIVAL_SETTINGS` |
| `bot/src/skills/nav/avoidance.ts` | `penalty`, `costFunction`, `Avoidance` (sources per plan), `SpawnerIndex` |
| `bot/src/chat/commands-survival.ts` | `registerSurvivalCommands`, `createSurvivalKit`, `survivalKitOf(task)`; `!eat` `!equip` `!inv` `!drop` |
| `bot/src/skills/survival/mend.ts` | Track K5: `gearPieces`, `turnPiece`, `mendQueue`, `mendStatusLine`, `USES_PER_XP` (the pure Mending rules) |
| `bot/src/tasks/mend-hand.ts` | Track K5: `MendHand` (the hold of a carried Mending piece while orbs come: the furnace takes, the watcher, the ore hook) |
| `bot/src/tasks/process/mend.ts` | Track K5: `chooseMendSource`, `MendJob` (`!mend`) |
| `bot/src/chat/commands-mend.ts` | Track K5: `registerMendCommands`, `mendControlOf(task)`; `!mend` |
| `bot/test/unit/skills/mend.test.ts`, `bot/test/e2e/mend.test.ts` | Track K5: unit tests (fakes); the e2e cases and the probes (`MEND_PROBE`) |
| `packs/truth/src/surv.ts` | truth commands `food`, `setfood`, `givedamaged`, `setslot`, `durability`, `unequip`, `items`, `uselog` |
| `docker/compose.surv.yml` | `bds-surv` |
| `bot/test/unit/skills/survival.test.ts` | unit tests (fakes) |
| `bot/test/e2e/surv-{eat,keep,avoid}.test.ts`, `surv-truth.ts` | e2e on bds-surv |

Shared files touched (small, marked `// Track S`): `world/types.ts` + `world/index.ts`
(`ItemStack.damage` from the NBT), `skills/dig/digger.ts` and `skills/combat/combat.ts` (`toolOk`
hooks), `skills/nav/astar.ts` (`PathOptions.cellCost` and its call in `relax`),
`skills/nav/navigator.ts` (`cellCost` option / field, used in `planOptions`, passed to the follower),
`skills/nav/follower.ts` (no pure-pursuit shortcut through penalised cells), `tasks/registry.ts` (one
import, one call), `packs/truth/src/main.ts` (one import, one `Object.assign`), `scripts/bds.mjs`
(`surv` profile), `bot/scripts/e2e-profile.ts` (`SURV_BDS_*`).

## Settings

Read through the injected getter (`SurvivalDeps.settings`, for the settings registry of task 7.9),
then `kit.overrides`, then the defaults:

| Setting | Default | Meaning |
|---|---|---|
| `toolWearLimit` | 10 | a tool / weapon / armour piece with this many uses left or fewer is not chosen |
| `throwawayMin` | 16 | throwaway blocks kept in the hotbar (when the inventory has them) |
| `avoidMobRadius` | 4 | planner penalty radius around hostile mobs (0 = off) |
| `avoidSpawnerRadius` | 8 | planner penalty radius around spawners (0 = off) |
| `throwaway` | cobblestone, dirt, cobbled_deepslate, netherrack | |
| `junk` | rotten_flesh, poisonous_potato, string, spider_eye | dropped when the inventory is full; Track V1: also by the room chore when idle away from the home chests with fewer than 4 free slots ([inventory.md](inventory.md)) |
| `autoEat`, `autoArmour`, `autoKeep` | true | the automatic rules (the commands work regardless) |

## Commands (owner only)

| Command | Reply |
|---|---|
| `!eat` | `ate cooked_beef: food 19 -> 20` / `eat: no food` / `eat: not hungry (food 20)` |
| `!equip` | the best armour (and forgets the pieces worn by hand): `equip: wearing chest diamond_chestplate` / `equip: nothing better (iron_helmet, ...)` |
| `!equip slot <0..35>`, `!equip <item>` | wear exactly that piece or the elytra, even a worse one (the panel's **Wear this**): `equip: wearing elytra (chest), netherite_chestplate into slot 14; kept on until !equip` |
| `!inv` | `inv 2/36, held 0 iron_sword x1; armour head -, chest -, legs -, feet -; food 20 (best cooked_beef); throwaway 0 in hotbar; tools iron_sword 250/250; items iron_sword x1, cooked_beef x1` |
| `!drop <item> [n]` | `dropped 10 stone` / `drop: no diamond` |
| `!mend [status]`, `!mend [<piece>] [minutes]`, `!mend stop` | Track K5 (below): `mend: Mending on elytra 131/432, ...; no Mending: ...` / `mend: elytra 132 -> 142/432 in 1 min: smelted 8 raw_iron; stopped: ...` |

Without walking every command answers `<cmd> needs a task that can walk (...)`.

## Behaviour

Every 10 ticks, while spawned and alive, at most one inventory action at a time, in this order:

1. **Armour** after an inventory change (and on spawn): every armour slot gets the best piece from the
   inventory (0..35) that beats what is worn; points x 10 + toughness (leather < golden = chainmail <
   iron < diamond < netherite per slot), a piece at the wear limit last. Not during a fight, not while
   digging or placing. Not over a piece worn by hand (below) or an elytra.

### Armour worn by hand

`!equip slot <n>` / `!equip <item>` (`SurvivalKit.wear`, `ArmourController.wearSlot`) puts that exact
piece on with the same request as the automatic pass (`place` into an empty armour slot, `swap` with
the worn piece, which lands in the slot the new one came from) and **pins** the armour slot to it.
While the pinned item is still worn, `plan()` skips the slot, so neither the automatic pass nor the
trip preparation (`prepareTrip`) swap the better piece back while walking. The pin ends:

- on `!equip` without arguments (`clearPins`: the best armour again);
- on any other `wear` of that slot: the flight kit's elytra before a takeoff and the chestplate after
  the landing (a feature that needs the slot takes it over; after a flight the chest slot is back to
  normal rules);
- by itself when the slot holds anything else (`!drop all`, a broken piece, a swap by the server).

The pins are in memory: a restart forgets them (the elytra stays on anyway: the pass never replaces
an elytra). `!inv` marks a pinned piece `(by hand)`; the kit's status has `armour.pinned`.
2. **Eat** when food < 18 (natural regeneration needs 18), or health < 10 and food < 20. Best food:
   saturation + 1.5 x the nutrition that is not wasted, raw chicken ranked down, golden apples only
   below health 6, rotten flesh / spider eye / pufferfish / poisonous potato only when nothing else is
   there and food < 6; chorus fruit, suspicious stew and enchanted golden apples never. Since Track K8
   the food in these rules is the bar less what a Hunger effect on the bot will still take ("Rotten
   flesh and the Hunger effect" below). A stack in the
   main inventory is moved into an empty hotbar slot first (else swapped with junk or the last
   non-tool slot, `pickHotbarVictim` in keeper.ts: not the selected slot, and the rockets, elytra and
   shulker boxes, the fireworks box among them, only when nothing else is left; the stash step swaps
   its shulker box in the same way when the hotbar is full, since the place skill only fetches a box
   from the main inventory into an EMPTY hotbar slot and otherwise fails with `move_failed`). Not during a fight unless health < 6; not while digging / placing; **not while the
   navigator walks unless food < 6 or health < 10** (see Packets: eating slows the body and the
   movement model does not know it). A hit of 4 or more stops the bite (above health 6) and pauses
   automatic eating 3 s. The previously held slot is selected again afterwards.
3. **Keeper** (not during a fight): fewer than `throwawayMin` throwaway blocks in the hotbar and some
   in the main inventory -> the biggest stack moves into an empty hotbar slot (or onto a hotbar stack
   of the same block, or swaps with junk in the hotbar). No empty slot left -> drop junk (least useful
   first, biggest stacks first) until 2 slots are free. Never dropped by the keeper: tools, weapons,
   armour, shields (anything with durability), food (except the bad four), logs, stems, wood, planks,
   chests, torches, bones, gunpowder.

Hooks installed once (and re-applied every 10 ticks to a re-created Digger):
`digger.toolOk` and `pve.combat.toolOk` = `makeToolOk(toolWearLimit)`, `skills.nav.cellCost` = a fresh
avoidance cost function per plan.

## Packets (BDS 1.26.60.6, verified)

**Eat** (truth: `itemStartUse` / `itemCompleteUse` / `itemStopUse` / `itemReleaseUse` logged by
`truth:uselog`, hunger and saturation by `truth:food`):

| when | packet |
|---|---|
| not held | `mob_equipment` (Hotbar.select); main inventory: `interact open_inventory` -> `container_open` (inventory) -> `item_stack_request place` main -> hotbar -> `container_close` |
| start | `inventory_transaction { legacy: { legacy_request_id: 0 }, transaction_type: 'item_use', actions: [], transaction_data: { action_type: 'click_air', trigger_type: 'player_input', block_position: {0,0,0}, face: 255, hotbar_slot, hand: 'main_hand', held_item: <wire item>, player_pos: <eye>, click_pos: {0,0,0}, block_runtime_id: 0, client_prediction: 'success', client_cooldown_state: 'off' } }` |
| server | own actor flag `action` set (`set_entity_data`); truth `itemStartUse` (useDuration 32) 2 ticks later |
| +31 ticks | **the server finishes by itself**: clientbound `inventory_transaction { transaction_type: 'item_release', actions: [container slot: old -> new stack], transaction_data: { action_type: 'consume' } }`, `inventory_content` (inventory, armor, ui, offhand), `update_attributes` (`player.hunger`, `player.saturation`), actor flag `action` cleared, `level_sound_event burp`; truth `itemCompleteUse` + `itemStopUse` |
| cancel | `inventory_transaction { transaction_type: 'item_release', transaction_data: { action_type: 'release', hotbar_slot, held_item, head_pos: <eye>, hand: 'main_hand' } }` -> truth `itemReleaseUse` + `itemStopUse`, nothing eaten; selecting another slot also stops the use (`itemStopUse`) |
| food 20 | the click does nothing (no event, no change) |

Not needed: the `start_using_item` input flag, `player_action start_using_item`, a client `item_release
consume`. Measured: start -> complete 31 ticks in every timed bite (n = 5); bread 10 -> 15 food, saturation 0 -> 6.
**Eating while walking**: 6.3 blocks instead of 11.9 in 65 ticks and **6 corrections** in one bite (the
server applies the item-use slowdown, the client movement model does not), hence rule 2.

**Armour**: window 120 (`armor`, `inventory_content` has 5 slots: 0 head, 1 chest, 2 legs, 3 feet, 4
unused). With the inventory screen open: `item_stack_request { requests: [{ request_id, actions: [{
type_id: 'place', legacy_type_id: 1, count: 1, source: { slot_type: { container_id: 'hotbar' |
'inventory' }, slot, stack_id }, destination: { slot_type: { container_id: 'armor' }, slot: 0..3,
stack_id: 0 } }], custom_names: [], cause: 'chat_public' }] }` -> `inventory_slot { window_id: 'armor',
slot, item (same stack id) }` + `item_stack_response ok` (containers hotbar/inventory count 0, armor
count 1). Replacing a worn piece: `swap` (source the new piece, destination the armour slot).
Without the screen: status 50; a `swap` into an EMPTY armour slot: status 50. (`click_air` with the
piece held equips it too; not used.) world/containers.ts logs a harmless `item_stack_response ...:
1 items in unknown slot <screen window>:<slot>` for the armour part of the response.

**Drop**: `item_stack_request { actions: [{ type_id: 'drop', legacy_type_id: 3, count, source: {
slot_type: { container_id: 'hotbar' | 'inventory' }, slot, stack_id }, randomly: false }] }` -> response
ok with the slot's new count; the item entity appears about 2.5 blocks in front of the eye. From the
hotbar it works without the screen, from the main inventory only with it (status 49 otherwise). The
legacy `inventory_transaction normal` with a `world_interaction` action also drops (not used);
`player_action drop_item` does nothing.

**Durability**: the item NBT, e.g. `extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound',
name: '', value: { Damage: { type: 'int', value: 245 } } } } }`, in `inventory_transaction` (a give),
`inventory_slot` and `inventory_content`; after a block break the server resends the slot with the new
`Damage`. The world model keeps it as `ItemStack.damage`.

## Avoidance (planner cost)

`PathOptions.cellCost(x, y, z)` adds ticks to every move that ends in feet cell (x, y, z); the
navigator builds it afresh for every main plan (plan-ahead segments reuse the main plan's snapshot)
from `Avoidance.costFn()`:

| source | distance d | radius r | cost per source |
|---|---|---|---|
| hostile mob (`classify` = hostile, never players, not the current combat target) | horizontal from the cell centre to the mob's feet, only within 3 blocks of height | `avoidMobRadius` (4) | `8 + 12 x (r + 1 - d)` for d < r + 1, at most 80 |
| spawner (`mob_spawner`, `trial_spawner`) | 3D from the cell centre to the block centre | `avoidSpawnerRadius` (8) | same |

A sprinted block costs 3.56 ticks, so crossing the middle of a spawner zone costs about 1 100 extra
ticks (any detour shorter than about 300 blocks wins), one cell at the edge 8 to 20 ticks. A goal
inside a zone stays reachable (passable, never a wall). Spawners come from `SpawnerIndex`: a full
`world.find` scan within 48 blocks when the bot moved 8 blocks since the last scan (at most every
2 s) plus block updates that add or remove one. The heuristic stays admissible (costs only add).

The path follower's pure pursuit (aim at the farthest of the next 6 nodes in a walkable straight line)
skipped every detour on open ground: the plan bent to 9 blocks around a spawner, the body passed it at
0.8. It now refuses a straight line through a cell costing more than the nodes it skips.

## Measured (e2e on bds-surv)

Two full runs of the three suites (11 tests each, 95.6 s and 96.8 s), 2026-10-29:

| What | Result |
|---|---|
| Food set to 10, bread only in the main inventory | eaten 2.4 to 2.5 s after the truth `setfood` (fetch into hotbar slot 8, select, click, 31 ticks start -> complete), food 10 -> 15, saturation 0 -> 6, the sword selected again |
| Food set to 4 with rotten flesh in slot 0 and bread in slot 1 | 3 breads (4 -> 19), rotten flesh untouched |
| Full iron armour given into the hotbar and main inventory | all four worn 2.1 to 2.6 s after the first piece arrived (two screens: head + chest, then legs + feet as they arrive) |
| Zombie hits on normal (truth hurt log, health reset between hits) | health lost 3, 3, 3 without armour; 1.38, 1.38, 1.38 with full iron |
| Pickaxe with 5 uses left in slot 0 (selected) and a fresh one in slot 1 | stone dug with slot 1 in 7 to 8 ticks (its damage 0 -> 1, seen in the model), slot 0 still 245 |
| Worn diamond sword (5 left) and a stone sword | the combat skill picks the stone sword; with `toolWearLimit` 2 the diamond one |
| 40 cobblestone in slot 20, slot 8 free | in slot 8 after 0.25 to 0.55 s |
| Full inventory with 20 rotten flesh in slot 35 | dropped after 0.7 to 0.9 s (one item entity of 20 next to the bot), bones, stone, cobblestone, pickaxe kept |
| `!drop stone 10` | `dropped 10 stone`, one item entity of 10, 20 left |
| goto 32 blocks with a spawner on the straight line | closest approach 8.88 blocks (control with radius 0: 0.88), 149 instead of 128 ticks, 0 corrections, plan 3.5 ms / 202 nodes expanded |
| goto 32 blocks past a zombie in a glass box | closest approach 4.84 blocks (control: 1.89), 133 instead of 128 ticks, 0 corrections |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit survival            # 27 unit tests (fakes)
node scripts/bds.mjs --profile surv up && node scripts/bds.mjs --profile surv pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e surv-       # surv-eat, surv-keep, surv-avoid (~2 min)
BDS_E2E=1 PVE_BDS_PORT=19182 PVE_BDS_CONTAINER=bds-surv pnpm --filter bot exec vitest run --project e2e pve-combat pve-follow
```

Env: `SURV_BDS_HOST` (127.0.0.1), `SURV_BDS_PORT` (19182), `SURV_BDS_CONTAINER` (`bds-surv`),
`SURV_VERBOSE=1` (bot logs); version and transport from `bot/test/e2e/env.ts`. Every run uses its own
random 256-block cell from x, z = 12288, random truth request ids, a per-run summon tag, and removes its
mobs and drops at the end.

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

## Sleep (wave 7, Track W)

Decision record: [decisions/0018-survival-policy.md](decisions/0018-survival-policy.md). Why: the
Realm bot met phantoms every night because it never slept.

| File | What |
|---|---|
| `bot/src/skills/survival/sleep.ts` | `SleepController` (click a bed, the sleeping state from `player_flags`, the refusal texts, the held position, `wake()`), `findBeds`, `bedHead`, `inSleepWindow`, `SLEEP_FROM` / `SLEEP_UNTIL`, `BED_TEXTS` |
| `bot/src/tasks/process/night.ts` | `NightProcess.attachBed`, `requestSleep`, `autoSleep`, `yieldWhile`, the bed routine (`bedLoop`), `sleepStatus` |
| `bot/src/chat/commands-pve.ts` | `!sleep [on \| off \| status]`; wires the sleep controller into the night process (`registerPveCommandsFor`) |
| `packs/truth/src/gaunt.ts` | truth `bed x y z direction` (both halves), `sleeping player` (`Player.isSleeping`, time of day) |
| `bot/test/unit/skills/sleep.test.ts`, `bot/test/unit/night-bed.test.ts` | unit tests (fakes) |
| `bot/test/e2e/gaunt-sleep.test.ts` | e2e on bds-gaunt |

**Rules.** In the sleep window (time of day 12542 to 23459) the night process wants control when a bed
is known: within 8 blocks of the shelter or of home, or within 2 of the `bed` waypoint (`!wp set bed`).
With both a bed and a shelter it prefers the bed (between dusk, 12000, and 12542 it still walks to the
shelter). It walks to within 1.8 blocks of the bed's head, clicks the bed and stays asleep until the
server wakes the bot; then the process ends normally (the dawn home return of night safety follows
when a shelter is set). A refusal because of monsters (`tile.bed.notSafe`) is not counted: the bot
stays next to the bed, fights what comes within reach without walking (guard in place) and tries again
every 20 s; `tile.bed.noSleep` (not night yet) likewise. Any other failure (obstructed, occupied, the
walk failed, no bed any more) counts; after 3 the beds are given up until the next night and the shelter
rule takes over. Woken in the night (hit, the bed broken): back to bed 2 s later. Pre-empted while
asleep (a flight, a fight in place): it gets up (`stop_sleeping`). An urgent command (`!come now`,
`!follow ... now`, `!kill ... now`) makes the night process yield; otherwise the night holds the
owner's commands until the morning, as with the shelter. The keepalive nudge never runs in bed.

| Command | Reply |
|---|---|
| `!sleep` | `going to bed at 24965 -60 26496`, then `sleeping (bed 24965 -60 26496)` and `good morning (slept 5 s)`; refusals: `sleep: refused (monsters near; guarding in place, again in 20 s)`, `sleep: giving up for tonight (obstructed)`; before: `sleep: not night (time of day 6000; beds work from 12542 to 23459)`, `sleep: no bed within 8 blocks of the shelter, home or me (or set the bed waypoint: !wp set bed)`. Works with auto-sleep off and also finds a bed within 8 of the bot |
| `!sleep off` / `!sleep on` | auto-sleep (default on; in memory) |
| `!sleep status` | `sleep: auto on, phase idle, bed 24965 -60 26496; slept 2, refused 1` |

**Phantoms and the night skip.** Sleeping resets the phantom insomnia counter (phantoms spawn only
around players who have not slept for 3 in-game days), so a bot that sleeps every night meets none.
The night is skipped when every player in the overworld sleeps (BDS `playerssleepingpercentage`, 100 by
default): with the owner asleep too (or the bot alone on the server) the server skips to the morning
about 100 ticks (5 s) after the last player lay down and wakes everyone. With the owner awake the bot
sleeps on until the morning; any urgent command wakes it.

**Packets (BDS 1.26.60.6, verified with truth:bed / truth:sleeping)**:

| when | packet |
|---|---|
| click | `inventory_transaction { item_use, click_block, block_position: <either half>, face, hotbar_slot, held_item, player_pos: <eye>, click_pos: <face centre>, block_runtime_id }` (the door / chest click, docs/interaction.md) |
| any click | `set_spawn_position { spawn_type: 'player', player_position, world_position: <the head> }` and the text `tile.bed.respawnSet`: the respawn point moves to the bed even when sleeping is refused |
| asleep | `level_event_generic` 19602 `{ ableToSleep 1, overworldPlayerCount, sleepingPlayerCount }`; own `set_entity_data { player_flags: 2, player_bed_position: <head block>, flags_extended ... }`; `update_block` of the head (`occupied_bit`); the server holds the body at the head's centre, feet 0.70625 above the block (truth `isSleeping` true) |
| refused | a json text `{"rawtext":[{"text":"§7"},{"translate":"tile.bed.<key>"}]}`: `noSleep` (time of day before 12542 or from 23459 on: 12400 and 23500 refused, 12550 and 23400 slept), `notSafe` (a zombie 4.5 blocks away, also one boxed in glass 5 blocks from the bed), `obstructed` (the bed walled in on every side; a block on top of it is fine), `tooFar` (4 blocks from the foot; 1.5 works) |
| wake | the server: `animate wake_up`, `level_event_generic` (sleepingPlayerCount 0), `set_entity_data { player_flags: 0, boundingbox ... }`, the head's `occupied_bit` cleared, a correction to the cell next to the bed. At the night skip (every player asleep 100 ticks; with `doDaylightCycle` false the time stays, the players are still woken) or when the time is set to the morning |
| get up | client `player_action { action: 'stop_sleeping' }` -> the same wake answer within 2 ticks |

While asleep the movement model does not know the sleeping pose: the input loop kept reporting its own
body and the server corrected it once every 16 ticks (37 corrections in 30 s). The controller now
reports the server's position (`InputLoop.setPose`, a slot of its own beside the digger's
`setTickExtras` since wave 9 Track AK: `position` = head centre + 0.90625, no movement): 0 corrections while asleep, 1 on entering and 1 on leaving the bed.

**Measured (gaunt-sleep e2e, bds-gaunt, every run)**: home = shelter, bed 4 blocks east, time set to
18000 with the daylight cycle on, a zombie boxed in glass 5 blocks from the bed: refused (monsters)
1.7 to 1.8 s after the time change, the bot waiting 0.4 blocks from the bed head (`waiting to sleep
(monsters near)`); zombie removed: asleep 22.3 to 22.4 s after the time change (the 20 s retry; truth
`isSleeping`, at the head, feet -59.294 on a -60 floor); the night skipped (the bot alone) and the bot
up 5 s later at time of day 2 to 8, next to the bed; 2 corrections in all (into and out of the bed);
the night process ended. `!sleep off` then night: still awake after 3 s; `!sleep`: `going to bed` ->
`sleeping (bed ...)` after 1.9 s -> `good morning (slept 5 s)` after 6.9 s.

## Mending (Track K5)

The owner: a tool, an armour piece or an elytra with Mending is not worn down to breaking, and the bot mends whatever
it can from the experience it gathers itself. Decision: [decisions/0110-mending.md](decisions/0110-mending.md).

### The rules Mending follows (measured)

On the test server (BDS 1.26.60.6, flat, peaceful; test/e2e/mend.test.ts `MEND_PROBE=rules,furnace,ores,mobs`, n3 a
case unless said):

| Where the damaged Mending piece is | 10 orbs summoned at the feet | the experience bar |
| --- | --- | --- |
| nothing with Mending | - | +10 points (level 1) |
| carried (a hotbar slot not held) | 0 uses | +10 |
| held in the main hand | +20 uses | 0 |
| worn (the elytra on the back) | +20 uses | 0 |
| the offhand: an elytra | refused by the server (item_stack_request status 55) | +10 |
| the offhand: a shield | +20 uses | 0 |

- One orb summoned is one point; a point mends 2 uses (`USES_PER_XP`) and is used up.
- Several damaged Mending pieces worn or held: each orb goes whole to one of them, not by damage (counts of single
  orbs: an elytra held at 332/432, a chestplate at 128/528 and leggings at 445/495 worn: 7 / 3 / 10, 8 / 9 / 3,
  5 / 6 / 9 of 20; a worn elytra and a held pickaxe: 9 / 1, 7 / 3, 5 / 5, 6 / 4, 7 / 3 of 10).
- The model follows the mend: a worn piece by `player_armor_damage` (one packet an orb; the entry's slot is half the
  byte, the chest slot arrives named `leggings`, as Track F20 found), a held one by its slot update; in every case the
  bot's count equalled the server's.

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
| a zombie killed (diamond sword, the bot's reflex), the elytra carried | 5 points (n6: 10 uses mended in each run whose orbs were picked up) | 3 orbs at the mob, 3.9 to 4.8 blocks from the feet; not drawn in: before the walk 1 of 3 runs picked up 2 of 3 orbs, after it 3 of 3 runs all | 10 | killed in 3.9 to 4.7 s |
| a skeleton killed | 5 points | 3 orbs 5.3 to 6.3 blocks off; before the walk 0 of 3 runs picked any up, after it 2 of 3 runs all | 10 | 12.5 to 12.9 s |
| a spider | not killed in 60 s in 2 of 3 runs (it walked off by day); killed in 6 s once, its orbs 4.1 blocks off not picked up (before the walk) | | | |
| a phantom (summoned 6 up by day) | burned in the daylight 67 to 70 blocks away in 3 of 3: no orbs near the bot | | | |

The furnace pays everything it has stored when the output is taken (the cooker takes it once a batch, so one take pays
the whole batch); a worn Mending elytra gained 12 uses from 8 raw iron, the bar 0.

### What the bot does

- **The one reader**: Mending (`ench` id 26) and Unbreaking (17) come from the item NBT's `ench` list
  (world/inventory.ts `tagEnchants`, the same function for an item inside a carried shulker box); `hasMending` and
  `enchantLevel` in skills/survival/tools.ts. Checked on the server with `/enchant` for the four armour pieces, sword,
  axe, pickaxe, shovel, hoe, shield, trident, bow, crossbow, mace, fishing rod, shears, flint and steel and elytra.
- **Set aside** (`mendAt`, default 10 %, 0 = off): the survival kit's tool rule (`makeToolOk`) refuses a Mending
  item at or under `mendAt` percent of its durability (a diamond pickaxe at 157 of 1561 uses), on top of
  `toolWearLimit`. The Digger does not dig with it, the armour choice does not pick it, the weapon choice takes a
  worn blade without Mending before it and the Mending one only when there is nothing else. Mining ends `no_pickaxe`
  with the reason when the only pickaxe is set aside. A Mending elytra is set aside at 10 % (44 of 432 uses).
  The owner is told once when an item goes under its reserve.
- **Whose turn** (`turnPiece`, skills/survival/mend.ts): worn and held pieces mend where they are. Of the damaged
  Mending pieces only carried, the one set aside first, then the smallest share of its uses left, the elytra on a tie.
- **The hold** (tasks/mend-hand.ts): the piece comes into an empty hotbar slot, else one holding no tool, weapon or
  rocket (a move, or one swap with the inventory screen, undone after; with no such slot no hold), is selected while
  the orbs come (at least 16 ticks after a furnace take or an ore, whose orbs come into view later, 6 for the watcher's hold; then until 4 ticks with no orb
  within 8, at most 70), and the slot held before comes back. The miner holds after every ore it digs, also those its
  walk dug on the way. A hostile that can hurt the bot during the hold (the hold rule, below) or a skill taking the hand
  ends it, and no hold is made while one can. Armour is never taken off; the offhand is never touched. Every refusal
  is logged: `mend: not held: a zombie 5 blocks off with a clear way to me (6 path blocks)`, `mend: not held for
  furnace: a skeleton 12 blocks off with a line on me`, `mend: not held: no hotbar slot free of tools, weapons and
  rockets to bring the elytra into`, and the hold's own line says what ended it (`ended: a hostile (...)`, `no orb
  near`, `the time limit`, `the hand was taken (...)`).
- **On the way** (`mendOnTheWay`, default on): every furnace output take holds the turn piece (skills/food/cook.ts
  `CookerDeps.mend`: `!cook`, `!smelt`, the food chore, the obtain job's smelt and cook steps). Orbs within 8 with
  the hand free (no user process: a command's own steps hold at their takes; no walk, no fight, the survival kit
  idle, not gliding) and no hostile that can hurt the bot during the hold start the same hold: the orbs of a reflex
  kill or of a guard fight once it is over. A kill's orbs fall 4 to 6 blocks off and lay there (measured below), so a
  watcher hold walks once to the nearest orb still farther than 1.5 blocks 20 ticks in (no digging, 5 s at most), only
  with no hostile within 16 at all (the body leaves where it stands: `mend: no walk to the orbs 5.3 blocks off: a
  zombie 13 blocks off (within 16)`); an ore's hold does the same, and a
  furnace job's end (the window closed) walks to its orbs still lying within 8 (in 2 of 15 runs a take's hold ran its
  70 ticks with 2 orbs near the furnace that never came, and a point went to the bar). The take itself never walks. A watcher hold that mended nothing
  waits 200 ticks (not one a hostile ended: the kill's orbs come next). In a fight the blade, the shield and the armour
  stay as they are (skills/combat is unchanged).
- **`!mend [<piece>] [minutes]`**: gathers experience until the damaged Mending pieces are mended (worst share first)
  or the one named is, the bound (default 15, 1 to 120 minutes) or no source. Sources, cheapest first: the furnaces
  where the cooker looks (their output taken, once a job); a smelt of what is carried (`SMELT_XP`: raw gold 1 an item,
  raw iron and copper 0.7, raw food 0.35 by `!cook`, cobblestone 0.1; logs and sand are kept), sized to the points
  wanted and to the fuel carried; the same out of the chests at home while they are in reach (the home withdrawal);
  then the ore near (within 24, outside the base: coal, lapis, redstone, diamond, quartz) with a pickaxe that harvests
  it, the turn piece held after each ore while its orbs come. The piece comes into the hotbar once for the whole job
  (a move or swap per ore takes longer than the orbs: in the first runs 3 of 5 points of six coal ores went to the bar). A step that gave nothing is not chosen again. The end
  line: `mend: elytra 132 -> 143/432 in 2 min: smelted 8 raw_iron; stopped: no source of experience: needs ...`.
  With nothing mended it names the cause, the hand's last refusal in a step that paid nothing: `mend: nothing mended
  (uses gained 0: not held: a zombie 5 blocks off with a clear way to me (6 path blocks)) in 1 min: smelted 8 raw_iron;
  stopped: ...`. The mine source walks and digs away from where the bot stands, so it keeps the strict rule: with a
  hostile within 16 the ores wait and the reply says so (`or the coal_ore near mined (not now: a zombie 9 blocks off
  (within 16))`). The smelt sources stand at the furnace and use the hold rule: drowned in the lake beside the base no
  longer refuse a smelt at home.
  `!mend stop`, `!stop` and every command that moves the bot end the job.
- **`!mend status`**: `mend: Mending on elytra 131/432, diamond_pickaxe 1200/1561, diamond_chestplate 500/528 (worn),
  diamond_sword full; no Mending: trident (1/250, worn out: cannot be mended), diamond_axe`. `!inv` marks
  `(Mending)` on tools and worn armour and `(worn: !mend)` on a worn-out Mending one. `!elytra status` and the
  takeoff's refusal add `it has Mending: !mend elytra mends it (151 experience)` for a damaged Mending elytra.
- **The test harness** keeps an elytra with Mending under `elytraMin` (a fresh one from `/replaceitem` has no
  enchantments) and notes `elytra on the back: kept, it has Mending (60 uses left; !mend elytra)`.

### The hold rule: which hostiles stop a hold (tasks/mend-threat.ts)

A hold puts a piece that is no blade (an elytra, a spare tool) in the main hand for 0.3 to 3.5 s while the bot stands
where it is, its armour on and the shield in the offhand. The first rule was a radius: any hostile within 16 blocks, its
way to the bot never looked at. At a home by a lake and caves that is every hour: on the Realm three drowned lay within
16 at noon and eleven hostiles within 32, none fighting and none able to reach the bot through its walls, and a smelt
of 8 raw iron there mended nothing by night (`held the elytra for furnace 0 ticks`) and by day (no hold: the refusal
was not logged). The same on the test server, a walled and roofed room with the furnace inside, drowned in a lake
beside it, a zombie in a pit, zombies and a skeleton behind the walls (7 within 16): the take 0 uses, the 6 points to
the bar.

Now a hostile stops a hold only when it can hurt the bot during it, by the fight rules' own tests (skills/combat,
unchanged), nearest first:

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
tick it says no. Where the body walks away from where it stands, the old radius stays: `!mend`'s mine source waits
while any hostile is within 16 (the walk to lying orbs has its own rule since Track K6, "The walk to a kill's orbs
with hostiles near" below).

Measured (test/e2e/mend.test.ts `MEND_PROBE=reach`, flat open ground, easy, midnight, guard off so only the reflex
fights, a diamond sword in the hotbar, no armour, the mob summoned 15 blocks off and 3 orbs 5 blocks behind the bot,
n5 a side):

| Mob | How far it came in 3.5 s while charging | With holds (mendOnTheWay on) | Without holds | Damage on / off |
| --- | --- | --- | --- | --- |
| zombie | 8 to 8.5 blocks (2.3 to 2.5 a second); a baby 15 to 5 in about 2 s | 4 of 5: a hold made at 14.5 to 14.9, ended by the rule at 10.9 to 11.0 (`a zombie 11 blocks off with a clear way to me (10 path blocks)`), the zombie in strike reach 2.9 to 3.0 s later; 1 of 5 a baby: `not held for orbs: a zombie 15 blocks off with a clear way to me (14 path blocks)` | no hold | 0 / 0 in every run |
| spider | 13 blocks (3.7 to 3.8 a second) | a hold ended by the rule at 14.3 to 14.5 in 2 of 5 (strike reach 2.5 and 2.6 s later); 3 of 5 the spider walked off or waited, the hold ran out or its orbs came | no hold | 0 / 0 |
| skeleton | an arrow crosses 16 blocks in well under a second; it shoots about every 3 s, so a hold in its line would see one | 3 of 5 never held (within 16 with a line); 1 held while it was farther, ended when it came within 16 with a line (`a skeleton 16 blocks off with a line on me`); 1 held with no line to it | no hold | 3, 8, 0, 0, 0 / 7, 0, 0, 0, 0 (one arrow 3 or 4 on easy, no armour; the holds had no part in them) |

The reflex kills a zombie on easy with a diamond sword before it lands a hit, so the damage says little; what it shows
is that no hold was in the hand when a mob came within strike reach, in any run.

What a hold in a fight would do (the same probe with the rule switched off, `MEND_FORCE=1`, a zombie 8 off, n3): the
zombie came within strike reach with the elytra in the hand 3 of 3, and the hand stayed on the elytra 1.2 to 2.2 s
longer; the reflex's blade strike (Track E3, combat.ts `swapHandOk`) does not take an elytra out of the hand, it
strikes with it, and the hold ended by its own rule (`no orb near`, `the time limit`), never `the hand was taken`. A
held pickaxe, shovel or hoe would be swapped for the blade for the strike's tick and back, and the hold would go on.
So nothing in the fight ends a hold: the hold rule has to.

### Before and after (test/e2e/mend.test.ts, bds-farm, 2026-11-20)

A Mending elytra at 132/432 carried in main-inventory slot 20 unless said; n is runs of the case.

| Case | Before (the tree without K5) | After |
| --- | --- | --- |
| `!smelt iron 8` near a furnace (on the way) | 0 uses; the 5 or 6 points to the bar (the rules probe: a carried piece gets nothing, n3) | a hold at the take only: 10 to 12 uses in 13 of 15 runs, the bar 0; in 2 the hold ran its 70 ticks with 2 orbs near the furnace that never came, 8 uses and 1 point to the bar; with the walk at the job's end: 10 to 12 uses in 6 of 6, the bar 0; the held slot and slot 20 back each time |
| the same with a Mending iron chestplate worn at 140/240 | the chestplate alone mended | elytra + chestplate 10 to 12 uses in 14 runs (for example 0 + 12, 8 + 2, 12 + 0, 6 + 4, 0 + 10, 6 + 6), the bar 0; `!mend status` lists both, the chestplate `(worn)` |
| `!mend elytra 10` with 8 raw iron and 2 coal carried | no such command (the old `!mend` moved a tool to the offhand) | `mend: elytra 132 -> 140..144/432 in 1 min: smelted 8 raw_iron; stopped: no source of experience: ...` in 15 runs (138 once, before the walk at the job's end) |
| `!mend 5` with an iron pickaxe and a coal vein in the floor 3 blocks off | - | 6 ores with a swap per ore and a 6-tick hold: +4, +4 uses, 3 and 5 points to the bar (n2); 10 ores, the piece staged once, 16 ticks, the walk's own ore digs held too: +10 to +20 uses in 11 of 12 runs (0 to 7 points to the bar), 0 uses and 3 points in 1 (a run before the hold lines were logged); with the walk to an ore's orbs: +10 to +16 uses in 6 of 6, 2 to 4 points to the bar |
| `!smelt iron 8` in a walled, roofed room, 7 hostiles within 16 that cannot reach (drowned in a lake beside it, a zombie in a pit, zombies and a skeleton behind the walls), midnight, easy | the first hold rule (K5 as merged): 0 uses, 6 points to the bar | the hold rule: 12 uses, the bar 0 (`held the elytra for furnace 16 ticks (orbs near: 2; ended: no orb near): 132 -> 144/432`) |
| a zombie killed inside that room (it was summoned 1 block from the bot) | 0 uses, 5 points to the bar | 0 uses, 5 to the bar: the orbs fell on the bot and were picked up before the fight's end freed the hand (`held the elytra for orbs 6 ticks (orbs near: 0 ...)`); a kill's orbs that lie 4 to 6 off still wait for no hostile within 16 (the walk's rule) |
| a zombie / a skeleton killed by the reflex, the elytra carried (the watcher) | 1 of 3 / 0 of 3 runs mended (orbs 4 to 6 off, not drawn in) | with the walk to the orbs: zombie 10 uses 3 of 3, skeleton 10 uses 2 of 3 (one run's orbs lay 9.6 off, out of reach of the 8-block look) |

### Uses an hour (computed from the rates above, not measured over a day)

- Smelting on one furnace, the bot standing by it: raw iron 0.7 points an item, 360 items an hour: about 500 uses an
  hour; raw food about 250; cobblestone about 70.
- A `!mend` on a coal vein beside the bot: 10 ores in 25 to 45 s for 12 to 20 uses, about 1 000 to 2 800 an hour while
  the vein lasts (veins are small; lapis and diamond pay 3 to 7 times more an ore).
- On the way (no command): what the bot smelts and cooks anyway plus the reflex's kills. `!get kit iron` smelts 9 to
  24 raw iron (13 to 34 uses), a stack of 8 food cooked about 6, each hostile killed near 10. A flight costs about 1.2
  uses a second (a 150-block trip about 31 with its margins, docs/flight.md), so a normal day on the way pays back a
  short flight or two; a long trip needs `!mend` (an hour of iron smelting mends more than a whole elytra's 432 uses).

### Not built

- **A background chore**, **kills as a source** and **the Nether**: Track K6 below (the chore and the post are built,
  both off by default; the Nether is assessed).
- **Several furnaces at once**: the cooker uses one furnace a batch; a raw-iron smelt pays about 500 uses an hour on
  one furnace, the bot standing by it.
- **The offhand**: the server refuses an elytra there, and a Mending shield in the offhand is mended where it is; no
  other piece is moved into the offhand (the shield goes back only into an empty one).

## Mending, part two (Track K6)

Where the points a source pays go when they do not mend the piece, kills by night as a `!mend` source, the walk to
lying orbs with hostiles near, quartz and the Nether, and a chore. Decision: [decisions/0110-mending.md](decisions/0110-mending.md)
decisions 7 to 10.

### Where every point goes (test/e2e/mend.test.ts `MEND_PROBE=account`)

Each run counts the points a source paid (the orbs the server spawned near the bot: truth's entity list, every 50
ms), the uses each worn or held piece gained, the points that reached the experience bar, and the orbs still lying at
the end; every point that did not mend is put down to the moment its orb was picked up: before the hold, in a hold,
after the hold ended, or never picked up. Flat ground, easy, a Mending elytra at 132/432 carried in main-inventory
slot 20, n10 a source unless said.

| Source | Before (K5 as merged) | After (K6) |
| --- | --- | --- |
| `!smelt iron 8`, the furnace in the open | paid 5 or 6, all mended (56 of 56), the bar 0, 0 orbs left | 57 of 57 mended, the bar 0, 0 orbs left |
| the furnace against a wall | 54 of 54 mended, the bar 0 | 57 of 57, the bar 0 |
| the furnace in a nook one block wide (the bot cannot stand beside it) | 58 of 58 mended, the bar 0 | 58 of 58, the bar 0 |
| the bot 3 blocks from the furnace when the take is made | 58 of 58 mended, the bar 0 | 54 of 55, the bar 1: one orb lay 3.7 s 3 off the bot and was picked up as the walk's hold was being made |
| the same smelt with a damaged Mending iron chestplate worn (n5) | 28 points: the elytra 12 (0 to 6 a run), the chestplate the rest (1 / 4, 6 / 0, 3 / 3, 0 / 6, 2 / 3), the bar 0 | the same split; the hold's line now names the worn share (`... 132 -> 138/432; worn: iron_chestplate +6`) |
| `!mend 5` on 10 lapis ores beside the bot, an iron pickaxe | paid 369 (34 to 43 a run), mended 284, the bar 85 (23 %): 52 picked up within 0.1 s of a break while the hold was being made, 27 after a hold ended, 6 before one began (the walk's own ore digs, whose holds began 0.25 to 0.57 s after the break) | paid 371, mended 318, the bar 53 (14 %; 0 to 15 a run): 46 within 0.1 s of a break, 4 after, 3 before; the lapis dropped as before (55 to 81 carried after 10 ores) |
| a zombie killed by the reflex, the watcher's hold | paid 57 (one run 2 kills), all mended, the bar 0 | 50 of 50, the bar 0 |

So the furnace and the kill lose nothing on flat ground, whatever the furnace's place; the points that went to the bar
on the Realm (`orbs near: 2; 178 -> 184`, 3 of 6 points) are what the probe shows when a damaged Mending piece is worn:
each orb goes whole to one piece, and the worn piece took the other half. The ore lost about a quarter because the
hold began only when the server's update_block came back, after the orbs of a block broken beside the bot were already
spawned and often picked up. The rule now (skills/dig/digger.ts `predictHook`, tasks/mend-hand.ts `preselect`): while a
`!mend` job has its piece staged in the hotbar, a dig of any ore that pays experience (whoever asked for it: the
miner, the walk's way through) brings the piece into the hand the tick after the break's input has gone out, before
the server answers; the hold that follows takes it over, and with no hold after 1.5 s (the dig failed) the slot held
before comes back. It never moves the piece before the break: the server breaks the block with what is held then, and
lapis, diamond and redstone need the pickaxe. What is left: orbs picked up within two ticks of the break (one point
in seven). Sending the hand change in the break's own batch did not change it (n10: 56 of 357 to the bar), so the
digger keeps the next tick.

### The post: kills by night as a `!mend` source (`mendPost`, default off)

A kill pays 5 points (10 uses) for a zombie or a skeleton, and by night the mobs come to where the bot idles. The post
is that spot: home when a home is set (the bot within 8 blocks of it; guard centres on home while no command runs),
else where the bot stands. It is the last `!mend` source, after the furnaces, the smelts and the ore near, and only by
night: the job stands there and lets the rules that already exist kill what comes: guard (16 blocks round home), the
reflex, the flee rules, the shield, the armour; none of them is changed. The watcher holds the job's piece for each
kill's orbs once the fight is over (the hold rule), and walks to orbs that lie when the walk rule allows (below). The
post never looks for mobs (no `!kill`, no walk out), and never fights what the rules would flee: the first flight on
foot ends it for the night.

Refused, with the reason named in `!mend`'s end line (`or a night at the post (not now: guard is off (...))`; it comes
last, so a reply cut at the chat's limit can lose it: the whole line is logged as `mend: the job's end: ...`):

- the setting off (`mendPost is off`, named by night only);
- in the Nether or the End (no night there; ghasts and piglins are not the night's mobs);
- by day, or with the time of day not known;
- guard off (the post is the fight rules killing what comes), no sword or axe carried, no chestplate worn (the night
  rule of `!come`, `!follow` and `!kill`);
- health or food under 14 (the trip readiness's `PREP_BELOW`: under it the bot prepares before going anywhere);
- the night shelter or the bed taking the bot in tonight (the post never keeps the bot out of them);
- home more than 8 blocks off (the post is home).

It is asked before the step and every half second while the job stands; it ends the post at dawn, at those bounds, at
the first flight on foot, after 30 s farther from home than the guard's radius plus 8 (`POST_GUARD_SPAN`: a guard
fight is the post's work; with the 8-block bound the post ended in 7 of 10 nights at 13 to 20 blocks off while the
guard went on killing), at the job's time bound, or when every piece is mended. The end line: `mend: elytra 132 -> 152/432 in 1 min: stood at the post
(home) for 2 kills; stopped: the post: the 1-minute bound`.

Measured on the gauntlet's idle night (test/e2e/gaunt-mobs.test.ts `MOBS_NIGHT=1 MOBS_NIGHT_MEND=post|watch`, bds-gaunt:
flat open ground, easy, natural spawning and the daylight cycle on from dusk to dawn, about 550 s; guard on, radius
16, home where the bot stands; a Mending elytra at 132/432 carried in slot 20; `post`: `mendPost` on and `!mend
elytra 15` typed at dusk; `watch`: no command, the watcher only; the 8-block bound of the first form of the post):

| Kit | n nights | Uses over the night | Of these in the `!mend` job | Kills | Damage a night | Lowest health | Deaths |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live (netherite, a netherite sword, a shield), post | 5 | 8, 26, 54, 56, 44 (about 245 an hour of night) | 8, 26, 10, 46, 36 (the post ended at the home bound in 3) | 14, 12, 11, 16, 25 | 0, 0.7, 3.1, 0.7, 0.9 | 17.9 | 0 |
| iron (the iron set, an iron sword, a shield), post | 5 | 62, 20, 12, 26, 32 (about 200 an hour) | 30, 10, 12, 12, 10 (the home bound in 4) | 19, 5, 6, 13, 12 | 0, 0, 6.6, 0, 6.3 | 16.2 | 0 |
| live, watch (no `!mend`) | 3 | 56, 30, 38 (about 270 an hour) | - | 15, 8, 12 | 0, 0, 2.4 | 17.6 | 0 |

What it shows:

- The post adds no uses to what the watcher mends anyway: the kills are the guard's, with or without the job, and the
  watcher holds for their orbs either way (live: 37.6 uses a night at the post, 41.3 without). What the post gives is
  a `!mend` that does not end at night with `no source of experience`, and an end line with its kills.
- About a quarter to a third of a kill's points mend (live, post: about 94 of 390 points of 78 kills; watch: 62 of
  175). Two causes are known: with other hostiles about the hold rule refuses a hold or ends it, and a kill beside the
  bot leaves orbs that are picked up before the fight's end frees the hand (the room case of K5); how the night's
  losses split between them was not counted. The hold rule is the safety rule; it was not loosened.
- Safe with both kits as measured (0 deaths in 13 nights, at most 6.6 damage a night); the post itself takes nothing
  from safety, since the guard and the flee rules do the fighting whether it stands or not. It needs a blade and a
  chestplate, so no bare or early kit without them can start it. It stays off: it does not mend more.

### The walk to a kill's orbs with hostiles near (tasks/mend-threat.ts `walkThreat`)

The watcher walks to orbs that lie up to 8 blocks off (no digging, at most 5 s) once a fight is over. K5 kept the walk
strict: no walk with any hostile within 16. At a home with water and caves round it that is every night, so a kill's
orbs that fell 4 to 6 off were left. The walk now asks the hold rule's own tests over the walk and the hold together
(100 + 70 ticks), of every hostile within 16 of the bot or of the orbs: it is refused when a mob hit the bot in the
last 10 s; is in strike reach of the bot or of the orbs with a line; is a creeper with its fuse lit; is a shooter or a
flying mob with a line on the bot or on the orbs; is a walker whose path to the bot is within what it walks in those
170 ticks plus its reach and a block (a zombie 23.2 path blocks); or is a walker whose way is not known (a probe still
running for a mob that had a path, or no path probe at all). A walker whose probe found no path (a lake behind a wall, a
pit, the far side of a wall) cannot come to the orbs either: the bot walks there without digging, so a way from the mob
to the orbs would be a way to the bot. The refusal is logged as before (`mend: no walk to the orbs 4.2 blocks off: a
zombie 6 blocks off with a clear way to me (23 path blocks)`), and so is a walk made with a hostile near (`mend: the
walk to the orbs with a drowned 6 blocks off (within 16): none within 16 can reach me or the orbs`).

Measured (test/e2e/mend.test.ts `MEND_PROBE=walk`, midnight, easy, a walled and roofed room 13 x 5 inside, drowned in a
lake beside it, a zombie in a pit, zombies and a skeleton behind the walls, 6 or 7 hostiles within 16; 3 orbs summoned
5 blocks from the bot; n10 a cell):

| Room | Strict (K5) | The walk rule |
| --- | --- | --- |
| shut | 0 of 10 walks; 2.9 uses a run (the orbs that drifted in by themselves); damage 0 | 10 of 10 walks; 5.8 uses a run (4 to 6); damage 0 |
| a doorway in the far wall, a zombie 12 off outside it | 0 of 10 walks; damage 0 | 0 of 10 walks (refused 10 of 10, each by a mob with a way in: a zombie or a drowned at 21 to 25 path blocks); damage 0 |

In the open room the mobs came in through the doorway and the reflex fought them; the holds for those kills' orbs were
ended by the hold rule as each mob came near (`ended: a hostile (a zombie 9 blocks off with a clear way to me (9 path
blocks))`), and no damage was taken in 20 runs.

What stays strict: `!mend`'s mine source (it walks to ores up to 24 off and digs) and the chore's start (it walks to the
chests and the furnace): both wait while any hostile is within 16.

### Quartz and the Nether (assessed; not built)

Nether quartz ore pays 2 to 5 points (4 to 10 uses) an ore with any pickaxe, the most of any common ore after diamond,
and the Nether is full of it. What the bot does there today (docs/nether.md): it goes through a portal with `!nether`
and back with `!overworld` (the trip records both portals as waypoints), walks with the Nether's costs (lava within 20
blocks kept 2 off the path, fire, soul fire and magma never stood on, no digging beside a liquid), escapes fire and
lava burns (`FireProcess`), treats ghasts and blazes as archers and flyers (fought only in reach), piglins as neutral
(never a threat while it wears a golden piece; brutes always hostile) and hoglins as hostile. The miner works there as
anywhere (`!mine quartz_ore 5`), and `!mend`'s ore source looks at the loaded blocks within 24 of the bot (quartz
counted at 3.5 points an ore), so a `!mend` typed in the Nether near quartz mines it already.

Measured (test/e2e/nether-quartz.test.ts `NETHER_PROBE=quartz`, bds-nether: a default generated world, 10 sites 160
blocks apart on a line through the Nether, the first standable cell near y 64 at each standing in for a portal's
arrival; mob spawning off, so no hazard from mobs was measured):

| What | Value |
| --- | --- |
| quartz ores within 32 of the site | 651, 134, 950, 995, 91, 60, 161, 287, 516, 0 (median about 220; the tenth site's 0 is not explained: a valley without quartz or a count that failed) |
| within 16 | 96, 3, 139, 184, 0, 11, 0, 11, 94, 0 |
| the nearest | 4.7 to 23.5 blocks (median about 10) |
| with a face open to air in the bot's model | 2 to 58 a site: most quartz is inside the netherrack, found by the miner's digging, not seen from the site |
| `!mine quartz_ore 5`, an iron pickaxe (the first 3 sites) | 5 of 5 in 38, 111 and 15 s; 15, 18 and 18 points (3 to 3.6 an ore); damage 0; ended 0 to 8 blocks from the site |

So a site with quartz near pays 30 to 36 uses in 15 to 111 s of mining: about 1 200 to 8 600 uses an hour while
it lasts, against about 500 an hour for raw iron on one furnace and about 1 000 to 2 800 for an Overworld coal vein.
A whole elytra (432 uses) is about 60 to 70 ores.

What a `!mend` quartz trip would need, none of it built:

- **The way there and back as one job**: `!nether` from home to the `portal` waypoint, a bounded stay (a time and a
  uses bound; back at the first flight on foot, at health or food under 14, at a ghast's line), `!overworld` and the
  walk home; a death in the Nether loses the elytra being mended, so the trip must carry the piece only when it is the
  one being mended and never fly there.
- **The Nether's own threats as rules**: ghast fireballs (no dodge or deflection), a fall into a lava sea from an
  edge (`maxDrop` is the Overworld's), wither skeletons and blazes near a fortress, a bastion's piglins; none is
  measured with mobs (the probe below runs with mob spawning off).
- **Gold**: a golden piece worn, or the piglins turn on the bot when one is hit.

With the numbers above a trip for a whole elytra is about 63 ores: 3 to 23 minutes of mining (3 to 22 s an ore),
two portal crossings of about 7 s each and the walks to and from the portals, at a site with quartz within 16 (6 of
10 sites). The build would be a `quartz` source for `!mend` that dispatches `!nether`, a bounded `!mine quartz_ore`
and `!overworld`, with the stay's rules above; it was not built because none of the Nether's mob hazards has been
measured with the bot's rules, and a death there costs the piece being mended. Track N2 measured those hazards and
did not build it: [The Nether for experience (Track N2)](#the-nether-for-experience-track-n2) below.

### The chore (`autoMend`, default on; tasks/process/mend.ts `MendChore`)

The shape of the milk, rockets and elytra chores: an auto process at chore priority that asks once a second and runs
only by day, with no user process, no `!mend` running, no fight, the survival kit idle, no respawn or save hold, the
bot within 16 blocks of home and no hostile within 16 (the strict rule: the chore walks to the chests and the
furnace). It starts for a Mending piece at or under 75 % of its uses (`MEND_CHORE_SHARE`; a piece nearly full would
send the bot to the chests for a point or two) and runs a `!mend` job with the cheap sources only:

- the output of the furnace a smelt left its input in (a smelt stopped by a flee, a fight or a death: the output is
  known to wait there; other furnaces are not opened on the chance);
- raw iron, gold or copper out of the chests at home in reach (`MEND_CHORE_MIN_XP` 0.7 points an item: not
  cobblestone, not food), withdrawn and smelted on a furnace already standing where the cooker looks (it never crafts
  or sets one down), with the fuel carried.

Never what is carried (that stock may be on its way somewhere), never food, never the ore near, never the post. The
smelt runs inside the chore's own process (`SmeltControl.inline`): a user process of its own would pre-empt the chore
that started it. A typed command pre-empts the chore and ends its pass; `!mend` ends it too.

The bound: at most 32 items smelted by the chore in any hour (`MEND_CHORE_ITEMS_HOUR`, a ledger of the last hour).
32 raw iron pay about 22 points (45 uses) in 320 s of one furnace and burn 4 coal; that is a short flight's wear back
each hour of idling at home, while a day of such hours still stops at 12 stacks: a stock of ore the owner keeps for
something else is not turned into ingots, nor the carried fuel burnt, by a chore nobody asked for. A pass that mended
nothing waits 10 minutes. `!mend status` adds the chore: `autoMend on; 8 of 32 items this hour`, or why it waits
(`no Mending piece at or under 75 % of its uses`, `the bound of 32 items smelted in the last hour`, `no home set`).

Tested (test/e2e/mend.test.ts, bds-farm, by day): 8 raw iron in a chest at home, 2 coal carried, a furnace where the
cooker looks, the elytra at 132/432 in slot 20; `autoMend` on: `mend chore: mend: elytra 132 -> 144/432 in 1 min:
smelted 8 raw_iron from the chests at home; stopped: no source of experience: ...`, +12 uses, and `!mend status` says
`autoMend on; 8 of 32 items this hour` (3 of 3 runs, 10 to 12 uses each).

What was not measured: the chore on a real home over a day (how often it starts, what it takes from the chests), and
with a furnace the owner keeps for other things.

## The Nether for experience (Track N2)

Track K6 left the quartz trip unbuilt because none of the Nether's mob hazards had been measured with the bot's
rules. Track N2 measured them first, with the rule that the trip is built only if the stays are safe: no death in the
series and the damage bounded. They were not: three deaths, all with the iron kit, two of them in the stays that ran
the trip's own bounds. **The trip is not built**; this section is what the stays found and what a trip would need.

### How it was measured (test/e2e/nether-stay.test.ts `NETHER_PROBE=stay`)

A flat test server whose Nether generates as on any world (nether wastes, basalt deltas, soul sand valleys), difficulty
normal, mob spawning on for the run (set back off at its end), fall and fire damage on, fire spreading, keepInventory
on. The bot runs the rules the live bot runs: guard on with a radius of 16, the reflex, the flee at 8, the fire escape,
the shield. Two kits: the live one (netherite armour, sword and pickaxe, a shield in the offhand, 16 cooked beef, 32
cobblestone) and the iron one (iron armour, sword and pickaxe, bread, the same shield and blocks). At each site a lit
portal stands on a stone platform in the overworld; `!nether` goes through and the server links or builds the Nether
side (a real arrival); then a stay of `!mine quartz_ore 5` typed again after each end, as an owner would, and
`!overworld`. Damage by cause and by the damaging mob from the server's own record (truth:hurtlog); the mobs within 32
from the bot's entity list. Natural spawning near a portal gave few close mobs in 5 minutes, so a second series
summoned the Nether's mobs 20 s into the stay: walkers 10 to 14 blocks off, ghasts in open air 16 to 24 off and 3 to
10 up, blazes 8 to 12 off.

### What the stays found

Natural spawning, the live kit, 5-minute stays:

| Site | Arrival | Deaths | Damage (by) | Lowest health | Points | Quartz | Out to | Mobs within 32 (nearest) | Back |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | nether wastes | 0 | 0 | 20 | 215 | 65 | 19.8 | a magma cube (28.5), 2 zombified piglins (22.9) | through the portal |
| 1 | nether wastes | 0 | 4 (a fall) | 16 | 195 | 56 | 18.7 | 5 piglins (16.3), 4 hoglins (28.3), 3 zombified piglins | through the portal |
| 2 | nether wastes | 0 | 0 | 20 | 302 | 80 | 50.5 | a ghast (29.7), 4 piglins (25.6), a zombified piglin | through the portal |
| 3 | nether wastes | 0 | 0 | 20 | 276 | 77 | 21.7 | a zombified piglin (18.7) | another portal |
| 4 | nether wastes | 0 | 5.1 (hoglins) | 16.9 | 196 | 51 | 22.4 | 6 hoglins (1), 5 zombified piglins (1), 2 piglins (2.3), a magma cube (5.7); 5 fights | through the portal |
| 5 | nether wastes | 0 | 0 | 20 | 303 | 70 | 50.6 | 69 magma cubes (1.1; splits), 2 ghasts (22.2), a zombified piglin; 17 fights | another portal |

Summoned mobs, 160-second stays:

| Kit, site | Summoned | Arrival | Deaths | Damage (by) | Lowest health | Points | Back |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live 0 | 2 ghasts | basalt deltas | 0 | 3.4 (fireballs) | 17.6 | 187 | another portal |
| live 1 | 4 piglins | basalt deltas | 0 | 0 (no piglin targeted the bot) | 20 | 153 | **no way to the portal** |
| live 2 | 3 hoglins | nether wastes | 0 | 1.9 (a hoglin) | 18.1 | 178 | through the portal |
| live 3 | 4 magma cubes | nether wastes | 0 | 0 (15 cubes, 5 fights) | 20 | 189 | through the portal |
| live 4 | 2 blazes | nether wastes | 0 | 0 | 20 | 104 | another portal |
| iron 5 | 2 ghasts | soul sand valley | **1** (on fire, from a ghast) | 30.2: burning 19, fireballs 11.2 | 1.9 | 18 | died |
| iron 6 | 3 hoglins | nether wastes | 0 | 11.8: piglins' crossbows 9, hoglins 2.7 | 13.2 | 124 | **no free cell in front of the portal** |
| iron 7 | 3 piglins, 3 magma cubes | nether wastes | 0 | 18.2: piglins' crossbows 15.1, magma cubes 3.1 | 6.8 | 151 | through the portal |

The same three iron sites again, a second visit to each portal, with the bounds a trip would have (written as
`!mend nether`, run here, then taken out of the tree: the stay ends and the bot goes back through the portal at the
first fire escape, at health or food under 14, at the first flight on foot or after 3 minutes; `!mine quartz_ore` in
steps of at most 5; a carried Mending elytra held at each break; when the portal's walk finds no way, back along a
trail of the cells it stood on):

| Site | Deaths | Damage (by) | Lowest health | What happened |
| --- | --- | --- | --- | --- |
| iron 5 | **1** (on fire) | 23.2: burning 17, fireballs 6.2 | 0.8 | a ghast was at the portal on arrival (the first visit's, most likely: summoned mobs carry a name and never despawn, and that stay's kill ran after the bot had died there); two fireballs in 5 s set it alight on a ledge 6 above the arrival, in the place the first visit died; the fire escape chose the same cell two blocks down five times and never reached it; the bound sent it back at health 13.8, but the portal's walk found no way and the trail's first hop failed; it burned to death 8 s after arriving |
| iron 6 | **1** (lava) | 21.1: lava 19.9 | 1.8 | lava round the arrival had grown since the first visit (lava within 16: 75 cells, then 175; the nearest 3.3, then 1); two mine steps mined nothing in 180 s and the body never moved more than 0.5 from the arrival; after the 3-minute bound `!overworld` found no free cell in front of the portal, as on the first visit; standing there it caught fire and died in lava 6 s later without moving (after the trip had ended) |
| iron 7 | 0 | 11.5: magma cubes 7.6, a piglin 3.8 | 9.5 | back through the portal at health 13 after 27 s in the Nether, +39 points, the elytra 132 -> 160 |

The two piglin sites a third time, with the plain stay (no trip) and a golden helmet in place of the iron one:

| Site | Deaths | Damage (by) | Lowest health | Points | Piglins within 32 / targeting the bot | What happened |
| --- | --- | --- | --- | --- | --- | --- |
| iron 6 | 0 | 0 | 20 | 0 | 8 / 0 | one `!mine` that never ended: the body did not move more than 0.3 from the arrival in 160 s; `!overworld`: no free cell in front of the portal, a third time |
| iron 7 | 0 | 3.1 (magma cubes) | 16.9 | 154 | 8 / 0 | 7 mine steps, 35 quartz; back through the portal |

With iron and no gold, piglins targeted the bot at both sites on both visits (2 and 3, then 2 and 7) and did 9 and
15.1, then 0 and 3.8; with the golden helmet none of 8 did at either site, and no piglin damage.

### The causes, and the rules that cover them

- **A ghast's fire (both deaths at iron 5).** The fireballs light the ground, and fire on netherrack or soul soil
  does not go out; the burning (about 1 a second, through any armour) and the blasts took 17 to 20 health in 8 to 12
  s. Both times the bot stood in fire on a ledge and the fire escape (`FireProcess`: a clear cell within 6, then wait)
  chose a cell two blocks down and did not reach it (3 and 5 escapes in a row to the same cell: the escape does not
  look at its walk's result, so the next burn picks the same nearest cell). No rule keeps the
  bot out of a ghast's line or leaves when one shoots: guard ignores a flyer out of reach for 10 s. The trip's bounds
  did not save it: the bound came at health 13.8, and both ways back (the portal's walk, the trail) failed from the
  ledge. The netherite kit had no death but did not meet this case (its ghast stay was in a basalt delta, 3.4
  damage): fire passes through armour, so the kit does not cover it.
- **Lava round the portal (the death at iron 6).** The miner never digs a block with lava beside it
  (`breakBlocker`), yet between the two visits the lava within 16 of the arrival more than doubled. A second trip to a
  portal finds the ground the last one left; this portal also had no free cell in front of it on either visit, so the
  bot could not leave that way.
- **Piglins' crossbows (iron: 9 and 15.1, then 0 and 3.8).** Piglins turn on a player who wears no golden piece.
  With the live kit 1 of 17 piglins seen targeted the bot and none hurt it (4 were summoned within 14 and came to 0.1);
  with the iron kit 2 to 7 a stay targeted it. The existing rule is the gold one (`wearsGold`: a piglin is never fought
  while a golden piece is worn, docs/nether.md). The small change is a golden piece worn: measured above on the same
  two sites, piglin damage went to 0 (none of 8 targeted the bot). Why the netherite stays were left alone was not
  found (the kit has no gold).
- **Hoglins and magma cubes**: guard and the reflex fought them (up to 17 fights a stay); 1.9 to 5.1 damage with netherite, 2.7 to 7.6 with iron. Bounded.
- **Blazes**: two summoned 8 to 12 off, no damage.
- **A fall**: 4 once (a drop the miner took).
- **The way back.** In 1 of 11 live stays the portal's walk found no way: the miner had left the bot in a shaft in a
  basalt delta, 6 under the portal and 16 off it, and each walk ran 3 plans of about 100 000 nodes that reached the
  unloaded world (3 of 3 walks from that cell failed). Four short walks back up the way it came reached the portal and
  `!overworld` went through (1 of 1). At iron 6 the server-built portal had no standable cell in front of it
  (`no free cell in front of the portal`) on all three visits: no walk helps there. In 4 of 13 returns the server
  sent the bot to a portal of its own 130 to 190 blocks from the one it left (these test portals do not stand at
  matching coordinates; an owner's linked pair does).
- **Not seen**: a lava fall, a burn from lava under a mined block, a wither skeleton or a blaze near a fortress, a
  bastion, piglin brutes, a crimson forest's piglins turned by a hit.

Quartz paid what K6 measured: 3.3 to 3.9 points an ore, 195 to 303 points in a 5-minute stay with the live kit
(about 400 to 600 uses).

### What a trip would need before it is built

1. A ghast rule: back through the portal (or under cover) when a ghast targets the bot or a fireball lands near; or
   fire resistance carried and drunk at the first burn.
2. A fire escape that reaches its cell: when the walk to it fails, another cell (or the portal) instead of the same
   cell again while the bot stands in the fire. Built since: "The fire escape (Track M11)" below (the ledge's
   rebuilt case went from 10 deaths in 10 to none).
3. An arrival check: back at once when the bot arrives burning, among fires, or at a portal with no standable cell in
   front of it; and the portal's walk able to step in from the frame's own side when the front has no floor.
4. A golden piece worn for the stay (the measured fix for piglins; or the trip refused without one).
5. The way back along a trail of where the bot stood, when the portal's walk finds none (measured on one shaft).
6. The bounds the trip was written with: a time bound, health and food 14, the first flight, a radius round the
   portal (the miner takes the nearest ore it sees: the stays went out to 50), the K6 hold for the piece.

The trip's code as it was measured (the job, its 23 unit tests, an e2e that was never run) is not in the tree; the
harness keeps the stays (`NETHER_PROBE=stay` with `STAY_KIT`, `STAY_SUMMON`, `STAY_GOLD`, `STAY_BACK`).

## The fire escape (Track M11)

`FireProcess` (tasks/process/portal.ts, priority 101, above the flee; the rules in skills/survival/fire.ts) runs when
the bot burns (the server's `onfire` flag, or the body in lava) and lost health within 3 s, its own cell is not clear
of fire and it has no fire resistance. ADR 0126.

### Why it died

Until this track it walked to the nearest cell within 6 where nothing burns in the 3 x 3 x 3 round the feet
(`fireEscape`) and did not look at the walk's result. When the fire is in the bot's own cell and the cells round it,
the navigator has no node to start from (fire is a cell it never enters): every walk fails `no standable node` three
times (about 2 s), the next burn picks the same cell, and the body stands in the fire, about 2 health a second through
any armour. Track N2 saw it twice on a netherrack ledge; the scenes below found it in the overworld too.

### What a player can do about the fire it stands in (measured, `FIRE_CASE=probe`)

A strike (start_break) on a fire block puts it out at once (the cell is air the next tick; the floor stays); a strike
on the floor's top face under the fire breaks the floor instead; a block placed into the fire cell replaces the fire;
a pillar block placed into the feet cell puts the fire out the same way. Fire on netherrack or soul soil never goes
out by itself; on wood it burns the planks away.

### The rule now

Each step of an escape (at most 16 steps and 20 s; when nothing worked, a second before the next try):

1. the fire in the body's own cell (feet and head) is struck out (`fireToPutOut`);
2. fire resistance on (the effect read from `mob_effect`, id 12) ends it; a clear cell ends it;
3. in lava a block deep (a burnt plank opened the floor over it: the planner has no node there, and a walk it plans
   from the falling body fails at once): first a swim and climb out by hand to the nearest way out level or up to 2
   levels up (`CLIMB_UP`), at most 3 off (`climbWalk`: no block over the body up to the cell's head level, lava swum up
   through; room on the way; a floor under the cell), the jump key held while the body touches lava (it rises about
   0.04 a tick and hops out where it pushes against the edge), at most 5 s;
4. the ways out within 6 (`fireOuts`: the clear cells as before, and a cell of water or powder snow the body can get
   into, ranked 2 nearer) are asked of the planner on the cached grid (a short search, 15 ms and 4000 nodes) and
   walked to nearest first; a walk that fails drops its cell and the next goes at once; a walk that ends in fire again
   is a step, not a way out;
5. with none planned: the fire on the straight line to the nearest way out the body can walk straight to
   (`straightWalk`: floor under every quarter block but the first half block over the cells the body stands over now,
   room for the body, no lava, at most 8 off on the same level) is struck out, or without one the fire round the body
   (3 x 3); then the straight walk by hand (sprinting past 1.2);
6. then a fire resistance potion if one is carried (aux 12 or 13, `SurvivalKit.drink`); then a pillar of one block
   (the placer's own pillar-up), once an escape.

Out of the fire, still burning at health 10 or less (`FIRE_POTION_HEALTH`), it drinks a fire resistance potion when
one is carried (the 8 s the flames burn on cost 8 health whatever the escape did). Eating stays as it was (once per 10
s, not while in fire). Strikes break fire blocks only. A water bucket is still not carried.

### Before and after (test/e2e/pve-fire.test.ts, bds-pve, BDS 1.26.65, 2026-11-22)

The live kit (netherite armour, a shield, cooked beef), full health and food, difficulty normal, the clock frozen at
noon, no natural spawns, fire tick on; a run ends at death or 3 s clear of fire and not burning, at most 45 s; n10 a
case:

- **ledge** (N2's, in the Nether): a netherrack ledge one wide, bedrock beside it, the only clear cell within reach a
  closed pocket 2 below, fire in the bot's cell and both cells beside it along the ledge.
- **wood**: a 7 x 7 oak floor, fire set over 5 x 5 round the bot (it spreads and burns the planks away).
- **lava**: lava's fire beside a pool: planks under the bot and east of it, fire in the bot's cell and north, south
  and east; lava poured west of it as the fire is lit (a burnt plank opens a hole the lava flows into).

| case | arm | deaths | damage per run | lowest health | out of the fire (s) | escapes a run |
|---|---|---|---|---|---|---|
| ledge | before | 10 of 10 | 20 to 22 | 0 | never | 5 to 7 (all to the same cell) |
| ledge | after | 0 of 10 | 8 | 13 | 0.3 | 1 |
| wood | before | 8 of 10 | 8 to 22 | 0 (13 and 2 for the two that lived) | 0.3 to 10.1 (5 runs never) | 3 to 47 |
| wood | after | 0 of 10 | 8 to 11 | 11 to 13 | 0.3 | 1 to 2 |
| lava | before | 9 of 10 | 11 to 22 (lava 21.4 of all) | 0 (11 for the one that lived) | 1.7 to 7.1 (7 runs never) | 2 to 9 |
| lava | after | 0 of 10 | 8 to 15 | 7 to 13 | 0.3 to 3.0 | 1 to 2 |

Before, the damage was the burning itself (`fireTick` 180 to 210 of a case's 10 runs, fire 3 to 5) and, in the lava
case, the lava. After, the 8 of each run is the burning after the fire is out (about 8 s): 2 to 5 strikes a run, 1 to
4 walks. The lava case's first batch with the new rule had 2 deaths in 9: the plank under the bot burnt, the body
dropped into the lava a block deep, and no step worked from there (no start node; the pillar was not tried): hence
the climb (it ran in 1 run of the final 10, out after 3.0 s with 5.4 lava damage). A first wood batch (before the
final code) gave 0 deaths in 10, 8 to 14 damage.

The last resorts (`FIRE_CASE=pit`: lava in the feet cell of a 1 x 1 pit with cobblestone walls 3 high: no way out
within reach, nothing a strike puts out; n3 an arm): without a potion the pillar was tried 7 times a run and never
rose (in lava the jump key lifts the body about 0.04 a tick, not a jump): 3 deaths of 3 (22 damage, lava 19.6). With a
fire resistance potion carried: drunk 1.9 s into the escape, 4 damage (lava 3.4), the lowest 16, no death in 3; the
bot then stands in the lava with the effect on (the escape does not run while it lasts, 3 minutes for this potion).

### Still missing

A way out of a closed lava pit without a potion (digging out through the wall: not built; the dig way's rule leaves a
block with lava beside it alone); leaving lava while fire resistance lasts; the ghast rule (survival.md N2 item 1).

### Not proven

The hand walk through fire on a server (none of these scenes needed it); the climb out of lava 2 deep (unit tests
only; 1 deep ran in 1 of the final lava runs); water and powder snow as ways out on a server; soul fire; a ghast's fire
in a real Nether stay (the ledge is the scene N2 died in, rebuilt with set fire, not fireballs); lava over the head;
the iron kit (all runs wore netherite); the Realm.

## Rotten flesh and the Hunger effect (Track K8, ADR 0139)

`skills/survival/eat.ts`. Rotten flesh gives 4 points and the Hunger effect (effect 17, 30 s at level I on
Bedrock). The rules:

- **A last resort.** With any other food carried it is never chosen; with nothing else it is eaten only while
  the food, counted as below, is under 6 (`BAD_FOOD_BELOW`): to stay alive, not to heal. Natural regeneration
  needs 18, so food that holds at 5 to 9 heals nothing: the cure is real food, which the food stock keeps
  carried during a long job (docs/food.md "A job's food stock").
- **The Hunger counted.** `HungerWatch` follows `mob_effect` for the bot's own runtime id (effect 17: add,
  modify, remove; a respawn clears it). The food the eating rules read is the bar less what the effect will
  still take (`effectiveFood`: the ticks left x 0.005 exhaustion a tick x the level, 4 exhaustion a point;
  saturation not counted), so food 9 under a fresh Hunger reads 8.25 and the eater does not count on it.
  Measured on a test server (BDS 1.26.60.6, food 20, no saturation, Hunger I for 20 s): 0.0049 exhaustion a
  tick, the Java figure. A 30 s Hunger I takes 0.75 points: the effect is a small part of a bar that falls;
  the walking, the fights and the healing are the rest.

## Phantoms (Track K8, ADR 0139)

Phantoms spawn over a player who has not slept for 3 nights (the server's time since rest; a sleep and a
death reset it). What the bot does about it:

- **Sleep.** The night process sleeps in a bed it finds within 8 of the shelter or of home, or at the `bed`
  waypoint (loaded chunks only), with `autoSleep` on (default on) or after `!sleep`. That is the only reset it
  makes on purpose.
- **Where it fails.** With home moved to a far build site and no bed there, no bed is found and the bot never
  sleeps: phantoms come from the fourth night on, every night, whatever the job. A roof keeps phantoms from
  diving only while the bot stands under it; the bot has no rule to stand under one at night, and a build job
  works on through the night.
- **What it says now.** The night process counts the nights that ended without sleep (`nightsAwake`, reset by
  a sleep) and, from the second on, logs once at the start of each night's sleep window why there was no sleep
  (`night: 2 nights without sleep (phantoms come after 3): no bed within 8 of the shelter or home, none at the
  bed waypoint`). `!sleep status` ends with the count.
- **Not built.** Setting a bed down by itself: `!bed` can place a carried bed (skills/survival/bed-place.ts),
  but an automatic one needs a free cell off any build's footprint near home, a carried bed (or the wool and
  planks to craft one) and a rule for when the owner wants no bed moved; it would ship off by default. Until
  then the owner sets the `bed` waypoint or puts a bed within 8 of home.

## Open points

- Eating while walking is avoided, not fixed: the input loop could apply the item-use slowdown so a
  walking bite costs no corrections.
- The armour response logs a harmless warning in world/containers.ts (unknown slot of the screen
  window); armour and drops bypass `Containers.move`.
- Two Containers in one process would share request ids from -1 down; the kit creates the afk task's
  Containers (none existed). A task that already has one should pass it instead (`createSurvivalKit`).
- Avoidance does not look at mobs beyond 96 blocks or spawners beyond 48 (re-plans pick them up on the
  way); plan-ahead segments reuse the main plan's snapshot of moving mobs.
- The worn-tool rule treats a worn tool as an empty hand: with nothing else at hand the selected worn
  tool may still be used (the server breaks with what is held).
- Not tested on a Realm.
