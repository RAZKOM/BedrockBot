# 0108: An elytra on hand (Track K4)

Date: 2026-11-19. Status: accepted. `elytraSpare` on by default (a carried swap, no new body move); the background swap
at home (`autoElytra`) ships off. Details and numbers: [../flight.md](../flight.md) "An elytra on hand (Track K4)".

## Context

Track F20 (ADR 0107) made the takeoff ask whether the elytra covers the trip and walk a trip it does not cover. Nothing
renewed an elytra: once the one the kit puts on was worn, every long trip was walked, though a better elytra lay loose
in the inventory, in a carried shulker box or in a chest at home. The kit reads one elytra only: the one on the back,
else the first carried in slot order, so a worn one in an earlier slot hid a new one behind it. Measured on the test
server before the change: a worn elytra (58 uses) and a new one loose, on the back's slot or in a box, or in a home
chest with the bot at home: `!goto` 400 blocks walked every time, the new one untouched.

Mending repairs only an item worn or held while experience orbs are picked up (on the test server: worn +20 uses for
10 orbs, held in the main hand +20, in the inventory 0, `/xp` 0). After a flight the bot puts its chestplate back on and
carries the elytra, so a Mending elytra is not mended on the ground. The server sends 14 multi recipes (computed
server-side; the grid repair of two worn items is one of that kind) and no grid recipe makes or repairs an elytra; the
recipe index keeps shaped and shapeless grid recipes only. The bot drives no anvil.

## Decision

1. **The stock rule (`chooseElytra`, skills/supply/elytra.ts).** When the elytra at hand does not cover the trip
   (`tripCover`; a trip no new elytra covers asks nothing) or, for the chore and `!elytra`, has fewer than 100 uses over
   its worn limit: the cheapest source first, loose, then a carried box, then the chests at home, these only while they
   are in reach (Track K2's rule, docs/dev/home.md "Making room for a take", as for the milk and the rockets). Within a source the piece with the most uses left of those
   that cover the need: every swap is a body action, and the most uses give the most trips before the next one. The
   best fit was not chosen: it keeps a new elytra back but swaps again on the next trip.
2. **The swap.** A loose spare goes on in place of the worn one by one armour swap (the worn one comes into the spare's
   slot), or, with no elytra worn, into the slot the kit reads by one slot exchange; one in a carried box is taken out
   of that box slot only (`Supply.takeFromBox`, the box placed, opened, broken and picked up as every box take); one in a
   home chest by the home withdrawal, the stacks read at the chest (`WithdrawRequest.pick`: only one that covers the
   need, the most uses first; the memory keeps no uses). The worn one stays carried.
3. **The keep rule (`elytraToStore`, `UnloadSlot.store`).** The elytra with the most uses always stays. Every other
   carried one that is low (under 100 uses over its worn limit) and has no Mending is unloaded like loot; a better spare
   and a Mending one stay. The only flyable elytra is never stored, and worn ones do not pile up.
4. **Where it runs.** The takeoff: `autoFly` (`!goto`, `!come`, the trip home) and `!fly` ask the rule before a trip is
   refused for its elytra, and the flight's preparation asks it again (FlyProcess.prepare); a walk's re-checks only look
   (nothing moves while a walk runs). The trip readiness gains an `elytra` phase: before a long trip that may fly, carried
   sources only (never a walk to storage). `!elytra [status]` (a user process). The elytra chore (auto, chore priority,
   `autoElytra`, default off): by day, idle, within 16 of home, no hostile within 16. It runs before the rockets in the
   registration order, since the rockets' trip step asks whether the kit flies.
5. **It says what it needs.** The refusal of a trip says why no spare helped (`; no spare that covers it (carried, in
   the boxes or at home in reach)`, and the uses of the spares that are short), `!status` has an `elytra` part, `!elytra
   status` the whole stock, the web panel's vitals an `elytra` row.
6. **`elytraSpare` (default on) switches the takeoff's and the readiness's swap and the keep rule.** Off, the bot does
   what it did before.
7. **Not built, written down with the evidence (docs/flight.md):** wearing a Mending elytra to take experience (a walk to
   an experience farm moves the body: it would be a typed command and a default-off chore), the grid repair of two worn
   elytra (a multi recipe: the crafter would need to send the server's recipe id and predict an output the server
   computes; not measured whether the server takes it), phantom membranes at an anvil (an anvil screen, its request and
   the experience levels it costs; the bot drives no anvil).

## Consequences

- With a better elytra carried or boxed, a trip the worn one does not cover is flown on the better one instead of
  walked; at home a chest's elytra is used the same way. The worn one is carried back and stored at the next unload.
- Nothing new moves the body by default: the swap is an inventory request or a box placed beside the bot, as the rocket
  refill out of a carried box was; a home chest is only walked to while it is in reach, as for the milk and rockets.
- The trip readiness's stock steps grew by one (`elytra`), registered before the rockets.
- `!status` carries one more part; the web page grew by the two setting rows and the vitals row (docs/panel.md budgets).
- The stock is limited to what the bot has: nothing renews an elytra yet. Proven on the test server only.

## Measured

The rules are in [../dev/flight-kit.md](../dev/flight-kit.md) "An elytra on hand". On bds-fly (BDS 1.26.60.6,
`test/e2e/fly-elytra-spare.test.ts`), 3 runs a case, a worn elytra of 58 uses (28 over the worn limit of 30; it covers
about 120 blocks) and `!goto` 400 blocks away (the trip needs about 43 uses).

Before (`K4_BEFORE=1`, which runs with `elytraSpare` off):

| case | reply | flown | the elytra after |
|---|---|---|---|
| a new one loose (slot 10, the worn one in slot 9) | `fly: the elytra has 58 uses left (30 kept for the landing) and the trip of 400 blocks needs about 43: not flying; walking` | 0 of 3, walked | both as they were |
| the worn one on the back, a new one loose | none (the line is said once a goal and a count, and the case before had said it) | 0 of 3, walked | both as they were |
| a new one in a carried shulker box | the same | 0 of 3, walked | the box untouched |
| a new one in a home chest, the bot at home (scanned) | the same | 0 of 3, walked | the chest still holds it |
| nothing better anywhere | the same | 0 of 3, walked | - |
| `!unload` at home with the worn one and a new one carried | `kept ... 2 elytra` | - | both carried (every elytra is gear) |

(A first pass of this table had the home case's chest broken at its end with the elytra inside: the next case picked it
up and flew. The suite now removes what a broken chest drops; that pass is not counted.)

After:

| case | reply | flown | the elytra after |
|---|---|---|---|
| a new one loose | `flying (400 blocks; ...)`, `arrived at ...` | 3 of 3, 1 from the goal, no damage | the new one (406 in each run) in slot 9, the worn one (58) in slot 10 |
| the worn one on the back, a new one loose | the same | 3 of 3, no damage | the new one on the back (414, 399, 407), the worn one (58) in the spare's slot |
| a new one in a carried box | the same | 3 of 3, no damage | the new one (409, 415, 410) loose, the worn one (58) carried |
| a new one in a home chest, at home | the same; `bring: withdraw done: took 1 elytra ... (0.5 s)` | 3 of 3, no damage | the chest empty, the new one (414, 409, 408) flown, the worn one carried |
| nothing better anywhere | `...: not flying; no spare that covers it (carried, in the boxes or at home in reach); walking` | 0 of 3, walked | the worn one only |
| `!unload` with the worn one and a new one carried | `unloaded: ..., 1 elytra -> chest ...; kept ..., 1 elytra` | - | the worn one in the chest, the new one carried |

A flight of 400 blocks took 17 to 33 uses of the new elytra. From `!goto` to `arrived` took 24 to 34 s in every flown
case (12 of 12), the box case 29 to 34 s with the box placed, opened, broken and picked up.

Mending (bds-fly, 3 runs, a Mending elytra at 132 uses and 10 experience orbs summoned at the feet): worn on the back
+20 uses (152), held in the main hand +20, carried in the inventory +0; `/xp 200` with it worn +0.

## Open points

- An elytra without Mending was renewed only by a better one; one with Mending is mended since decision 0110, one
  without is renewed at an anvil since decision 0121.
- The home route takes a loose elytra stack only by its uses; one inside a shulker box in a chest is taken by the
  withdrawal's box rules without reading its uses.
- The readiness pass (carried sources only) is covered by unit tests; on the server the takeoff's question made every
  swap. The chore and `!elytra` are proven by unit tests only. The second cover check (the Unbreaking addendum of
  decision 0107) is proven by unit tests only: on the server the first ask made every swap.
- Proven on the test server (flat, peaceful) only; not on the Realm.

## Addendum (2026-12-14): the elytra at hand by its worth, not its slot (Track SB2)

The one the kit puts on with none worn, and the stock rule's "elytra at hand", was the first carried in slot order. On
a Realm (RC24) a worn plain elytra (62/432) given into an earlier slot became the one at hand, and the repair chore took
it as the elytra in use. Now (`elytraAtHand`, fly/kit.ts): the worn one; else Mending first, then the most uses left,
then the one flown last (the kit memory keeps its mark as it comes off the back), then the first slot. Since the slot
no longer chooses, the stock rule's swap with no elytra worn puts the spare on the back in place of the chestplate
(before: a slot exchange). A Mending elytra that does not cover a trip stays the one at hand between flights, so each
such trip swaps a covering spare on again: one armour move a trip, kept because the Mending one is the one the bot
keeps up. Unit: sb2.test.ts.
