# Trading: the inside

`!trades` and `!trade` ([../trading.md](../trading.md), decision [0162](../decisions/0162-villager-trading.md)).

| File | What |
|---|---|
| `bot/src/skills/trade/offers.ts` | `update_trade` read into a window (`parseUpdateTrade`, `plainNbt`, `traderId`), an offer's words, the choice (`buyChoices`, `sellChoices`, `tradesFor`) |
| `bot/src/skills/trade/trader.ts` | the wire: opening a villager (`Trader.open`), the fill and trade requests (`trade`), the take-back and the close |
| `bot/src/skills/trade/book.ts` | `TradeBook`: what the bot remembers, kept in `trades/<server>.json` |
| `bot/src/tasks/process/trade.ts` | `TradeProcess` (a user process) and its result (`tradeResult`, decision 0150) |
| `bot/src/chat/commands-trade.ts` | `!trades`, `!trade`: the job (`TradeJobRunner`: read, choose, pay, walk, trade), the replies, the wiring |
| `bot/src/skills/combat/hostiles.ts` | `PROTECTED_TYPES`, `isProtected`: villagers, wandering traders and iron golems are never a target |

## The packets

Measured on BDS 1.26.60.6 (bds-world: a farmer, a fisherman and a mason).

- **Open.** `interact` `mouse_over_entity` with the villager's runtime id and a point on it, then `inventory_transaction`
  `item_use_on_entity` with `action_type: 'interact'` (the shape that feeds an animal: `skills/food/breed.ts`
  `feedTransaction`), with an empty hand or a harmless item. The server answers with `update_trade` in 150 to 300 ms;
  no `container_open` comes. A baby or a villager with no work answers nothing.
- **The window.** `update_trade { window_id, window_type: 'trading', trade_tier, villager_unique_id, display_name:
  'entity.villager.<profession>', offers }`; `offers` is NBT `{ Recipes: [...], TierExpRequirements }`. Every offer of
  every level is listed; one with `tier` above `trade_tier` is locked. An offer is `{ buyA, buyB?, buyCountA, buyCountB,
  sell, uses, maxUses, tier, netId, demand, priceMultiplierA, rewardExp, traderExp }`; an item `{ Name, Count, Damage
  (32767: any data value), Block? { name, states }, tag? { ench: [{ id, lvl }] } }`. `buyCountA` is the price after the
  villager's demand and discounts (`buyA.Count` the base). The professions' names: `armor` is the armorer, `weapon`
  the weaponsmith, `tool` the toolsmith, `leather` the leatherworker.
- **The id.** `villager_unique_id` arrives as the unique id's unsigned zigzag form (25769803589 for the entity
  add_entity named -12884901795): `traderId` decodes it. The bot keys the book by the entity's own unique id.
- **Fill.** One `item_stack_request` of `place` actions: the price from a hotbar or inventory slot into
  `trade2_ingredient1` slot 4 (a second item into `trade2_ingredient2` slot 5), stack id 0 when the slot is empty. The
  response gives the slot's stack id.
- **Trade.** One request: `craft_recipe` (wire type 12, as for crafting: `skills/craft/crafter.ts`) with the offer's
  `netId` and `times_crafted: k`, a `consume` of the price times k from each ingredient slot with its stack id, and a
  `place` of the goods times k from `creative_output` slot 50 (stack id: the request's own id) into a player slot.
  20 clay for 2 emeralds went in one request as well as one at a time. No `inventory_slot` and no new `update_trade`
  follow: the response is the confirmation and the uses are counted by the bot.
- **Refusal.** A destination slot the server holds otherwise is refused (status 50) and the price stays in the
  ingredient slot. A fill onto an occupied ingredient slot is refused the same way.
- **Close.** `container_close { window_id, window_type: 'trading' }`; the server answers with its own. What the
  ingredient slots hold when the window closes is **lost** (one emerald of one, measured), so the bot places it back
  into the inventory before every close (a drop at the feet when there is no room), then, when anything moved in the
  window (a stack request was sent since it opened), reads the whole inventory from the server again (the bought
  stacks' data, a block's id). A window only read (`!trades near`) moved nothing and asks for nothing.
- **Speed.** A fill and a trade took 260 to 290 ms on a loaded PC.

Request ids count down from -600001 (the other ranges: `world/containers.ts` from -1, `survival/screen.ts` -100001,
`food/cook.ts` -200001, `combat/shield.ts` -300001, `craft/crafter.ts` -400001, `items/anvil-use.ts` -500001). A
session holds the inventory's slots (`Inventory.own`) so the survival kit moves nothing meanwhile.

## What the bot remembers

`TradeBook`: per villager its id, profession, level, offers (with the uses), where it stood (moved along whenever a
trade command looks at the villagers in view), its workstation (the profession's block within 4 blocks when it was read: a composter for a farmer, a
lectern for a librarian, ...) and when it was read. At most 200, the oldest read dropped first. The file is
`trades/<server>.json` beside the config file's `waypoints/` (`BEDROCKBOT_TRADES_DIR` overrides it), written to a
temporary file and renamed. A trade reads the window again before trading and the window replaces the record; a
refused trade marks the offer used up.

## The choice

`buyChoices`: open offers (the villager's level reaches them, uses left) whose goods are the item, or an enchanted
item with that enchantment (`!trade mending`), that cost emeralds; sorted by emeralds an item, then by distance from
the bot (the villager's position in view, else the remembered one). `sellChoices`: open offers taking the item alone for
emeralds; the fewest items an emerald first. `tradesFor`: whole trades for n items within the uses left. A request
makes as many trades as keep the price and the goods within one stack each (`batchSize`: 6 for 1 emerald -> 10
bricks).

## The job

`TradeJobRunner.go` (a `TradeProcess`, PRIORITY.user 40, so a flee, the guard or the night pre-empt it and it goes on
from what it did):

1. **Choose.** With no offer known for the item, read the villagers within 24 blocks not read in the last 10 minutes.
2. **Pay.** For each item the trade takes, what is carried counts; the rest comes through the supply layer
   (`supplyOf(task).ensure(item, n, { home: true })`: the carried boxes, then the home chests by `!bring`'s withdrawal).
   No trade affordable: the end line says what is missing and what to do.
3. **Walk.** `goto` near the villager (2 blocks, then 1.5) with `allowBreak: false`, `allowPlace: false`, `digWay:
   false`, `closeDoors: true`, `avoidFarmlandDrops: true`; three tries while it wanders. Reach is 3 blocks from the eye
   to the villager's middle.
4. **Trade** with the offer as the window shows it now (its `netId`, else the same items), until the count, the uses
   or the payment end.
5. **End line**, mapped to a result with `counted(got, wanted, short, item)`: done, partly done with why (out of payment,
   the offer used up and how many other villagers make it, a full inventory, the server not answering), failed (none
   known, no way there, no window).

## Never a hit

`isThreat` (`skills/combat/targeting.ts`) is false for `PROTECTED_TYPES` before anything else, so neither the guard,
the reflex nor a flee's fight takes one, even an iron golem that hits the bot; `CombatSkill.fight` refuses one
(`refused_protected`); `!kill` answers `KILL_PROTECTED` for a typed villager, wandering trader or iron golem. The trade
itself sends only the interact click.

## The Mending kit

`!mending` ([../trading.md](../trading.md) "A Mending book for your gear"; decision 0162 "Addendum: the Mending kit").

| File | What |
|---|---|
| `bot/src/skills/items/mending.ts` | the rules, pure: the gear and books wherever the bot keeps them (`gearOf`, `booksOf`, `boxItems`), the offers (`bookOffers`), the choices (`chooseBook`, `chooseTarget`, `allTargets`), the refusals (`itemRefusal`), the anvil's check (`costCheck`), the emeralds (`missingLine`, `saleHints`), the lines |
| `bot/src/tasks/process/mending.ts` | `MendingJob` and `MendingProcess` (a user process with a result, decision 0150) |
| `bot/src/chat/commands-mending.ts` | `!mending`: the arguments (`parseMendingArgs`) and the wiring |

- **Gear.** `survival/mend.ts gearPieces` gives what is worn, in the offhand, held and carried, with its Mending; a
  carried shulker box's NBT `Items` (as `boxElytra` reads them) gives the boxed gear and books; the chest records give
  counts by name and, since this kit, `ChestRecord.mending` (the loose items with Mending by name, filled where
  `skills/home/logistics.ts` builds a record; absent on a record read before, which status says as "not known yet").
  Boxes come from `supplyOf(task).boxes()` (not the fireworks box) less any box whose kind or contents a build uses
  (`tasks/process/build.ts buildKindsOf`).
- **The book.** Mending alone first (carried, boxed, home; the lowest prior-work penalty), one with more on it only
  with `extra`. Else the cheapest open offer in the trade book whose goods are an enchanted book with Mending; with none
  known and villagers in view not read in the last 10 minutes, the trade code's read runs first. The buy is the trade
  code's own (`TradeController.runner.go({ kind: 'buy', item: 'mending', want: 1 })`), so the payment, the walk and
  the trade are `!trade`'s.
- **Every check before anything moves.** `itemRefusal` (no durability, Mending already, Infinity:
  `NOT_WITH_MENDING`), `costCheck` (`anvil.ts combineOp` with the book as the sacrifice: Mending's book multiplier 2 at
  level 1, plus both prior-work penalties; `checkOp` with `last: true`, so 40 or more is refused with the cost), the
  levels, `missingLine` (the emeralds and the plain book the offer asks against `supplyOf(task).available`), an anvil
  within 48 blocks in the world model.
- **The anvil.** `!repair`'s `AnvilUser` (`repairControlOf(task).d.anvil`): `takeOff(to, armour)` for a worn piece
  (any armour slot), `use(at, { input, material: { slot: book, count: 1 } })`. Just before, the slots are checked again:
  the target without Mending and the book with exactly the chosen enchantments, else nothing is sent. The result
  predicted is `combineOp`'s; the server's inventory after is what the end line and `!mending status` read. A worn
  piece is worn again (`survivalKitOf(task).armour.wear`). The anvil's wear in the end line is its block before and
  after (`anvil`, `chipped_anvil`, `damaged_anvil`, gone).
- **An elytra with Mending already** gets `elytraRenewLine`: `!repair`'s previews (`membranes`, `combine`) when the
  bot has levels and the material, else experience (`!mend elytra`).

## Tests

- `bot/test/unit/skills/trade.test.ts`: the window from a mason's captured `update_trade`
  (`bot/test/unit/fixtures/update-trade-mason-1.26.60.json`), the choice, the wire requests (buy, sell, refusal and
  take-back, no attack anywhere), the job on fakes (done, partly done out of emeralds or with the offer used up,
  failed), the book's file, the roles and `isThreat`.
- `bot/test/e2e/trade.test.ts` on bds-world (`BDS_E2E=1 CORE_BDS_PORT=19142 CORE_BDS_CONTAINER=bds-world`, panel
  ports 10670..10679): a farmer next to a composter; `!trades` with nothing known, `!trades near`, a buy, a sell, a
  partly done buy out of emeralds, the server's hurt log with no villager in it, `!kill villager` refused.
- `bot/test/unit/skills/mending-kit.test.ts`: the gear and books read from the inventory, a box's NBT and the chest
  records, the choice of book and item, the refusals, the anvil's cost and its 40-level refusal, the missing emeralds
  with what could be sold, the lines, the arguments and roles, the job on fakes (bought, carried, refused before
  anything moves, a worn piece taken off and worn again, `all` until the emeralds run out).
- `bot/test/e2e/mending.test.ts` on bds-world (panel ports 10690..10699; its own 256-block grid at 26 624): librarians
  summoned next to a lectern (`minecraft:become_librarian`, slowed) and read by the bot until one sells a Mending book
  at its level; `!mending status`, `!mending iron_pickaxe` (the server's inventory and level after), again (refused),
  one emerald short (the missing line, nothing spent). `MK2_PROBE=lib` stops after the librarian.
