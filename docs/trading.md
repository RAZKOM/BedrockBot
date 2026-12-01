# Trading with villagers

The bot buys from villagers and sells to them, as you would at their trade screen: it walks up, opens the villager's
trades with a right click, and trades. It remembers what each villager it has seen offers, so `!trades` tells you who
sells what without walking round the village. Decision [0162](decisions/0162-villager-trading.md); the inside is in
[dev/trading.md](dev/trading.md).

## Commands

| Command | What it does |
|---|---|
| `!trades` | What the villagers the bot knows trade, nearest first: the profession, the level, each offer (`1 emerald -> 6 bread (16 left)`) and how long ago it read them (`read 2 min ago`). Offers of higher levels are counted, not listed. At most 4 villagers; `!trades <waypoint>` for those near a place. |
| `!trades near` | Walks up to each villager within 24 blocks, reads its trades, then `!trades` lists them. |
| `!trades <waypoint>` | The villagers the bot knows within 48 blocks of that waypoint. |
| `!trade <item> [n]` | Buys n (default: one trade's worth) from the best offer it knows: the fewest emeralds an item, then the nearest villager (`!trade bread 12`, `!trade mending` for a Mending book). |
| `!trade sell <item> [n]` | Sells n (default: all it carries, in whole trades) to the villager who pays best (`!trade sell wheat 40`). |
| `!trade status` / `!trade stop` | What it is doing (the villager, how many so far), or stop. |

Everyone may use `!trades` (it only reads what the bot remembers); `!trades near` and `!trade` are for the bot's owners
and members ([commands.md](commands.md) "Who may do what").

## What happens

`!trade bread 12` answers at once with its plan (`trade: buying 12 bread for 2 emeralds from a farmer (novice) 14 blocks
away`), then:

1. **Payment.** What it carries counts first. When that is not enough it takes emeralds (or what the trade asks) out of
   its carried shulker boxes, then from the chests at home (it walks home for them, as `!bring` does). `!get` never
   takes from chests, so the payment does not go through it.
2. **The walk.** It walks to the villager without digging, without placing blocks, closing the doors it opens and
   keeping off falls onto farmland. A villager that has wandered off is followed (three tries).
3. **The trade.** It opens the villager's trades, reads them again (the window is the truth: a villager restocks and
   levels up) and trades until it has the number you asked for, the villager has no more of that trade, or the payment
   runs out. Several trades go in one step when they fit a stack.
4. **The end line**, one of:
   - done: `trade: bought 12 bread for 2 emeralds from a farmer (novice) in 4.1 s`
   - partly done, with why and what to do: `trade: bought 6 of 12 bread for 1 emerald: out of emerald (none left
     carried, in my boxes or in the chests I know): bring emerald, or get some with !trade sell <item>`;
     `... the farmer (novice) has no more of that trade for now (a villager restocks at its workstation, up to twice a
     day): !trade bread again later`
   - failed: `trade: no villager I know sells diamond: !trades lists what they trade, !trades near reads the ones near
     me`; `trade: could not get to the farmer (novice) at ...: ...`; `trade: the farmer (novice) did not open its
     trades (busy with someone, or it lost its work): ...`

When no villager it knows makes the trade, `!trade` reads the villagers within 24 blocks first (those it read in the last
10 minutes are not read again).

## Never a hit

The bot only ever right-clicks a villager. Villagers, wandering traders and iron golems are never a target: the bot does
not fight one even when it hits the bot (an iron golem defends its village: the bot walks off instead), its guard and
reflex leave them alone, and `!kill villager` (or a wandering trader, an iron golem) is refused: `refused: I never attack
villagers, wandering traders or iron golems`. Before clicking it holds an empty hand or an item that does nothing to a
villager (never a name tag or a spawn egg).

## What the bot remembers

Each villager it has read, by the villager's own id (which stays the same when the server restarts): its profession, its
level, its offers with the uses left, where it stood, its workstation when one was next to it, and when it was read. The
list is kept in `trades/<server>.json` next to the config file, at most 200 villagers. It can be out of date: `!trades`
says how old each entry is, `!trades near` reads them again, and every trade reads the villager's window again first.

## Limits

- One villager a command. When it runs out, the end line says how many other villagers you know make the trade:
  `!trade <item>` again picks the next best.
- An enchanted or renamed stack is never used as payment.
- Wandering traders are read and traded with like villagers; they do not restock.
- The panel has no trade list of its own: type `!trades` in its command bar (it runs at once, it only reads).
