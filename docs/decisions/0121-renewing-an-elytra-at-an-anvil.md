# 0121: Renewing an elytra at an anvil: membranes first, the cost checked before paying (Track K7)

Date: 2026-11-22. Status: accepted. One new command, `!repair`, and one new setting, `autoRepair`, off by default.
Details and numbers: [../flight.md](../flight.md) "Renewing an elytra at an anvil (Track K7)".

## Context

An elytra has 432 uses. Track K4 (ADR 0108) puts a better one on when one is to hand and Track K5 (ADR 0110) mends one
with Mending from experience, but an elytra without Mending was used until it was worn out and then only replaced: the
bot had no way to renew one. The owner asked for the anvil, and asked first whether phantom membranes still repair an
elytra in current Bedrock.

Measured on BDS 1.26.60.6 (`test/e2e/repair.test.ts` `REPAIR_PROBE=wire` and `ops`, the levels paid read from the
experience attribute and the item read back from the server):

- **Phantom membranes do repair an elytra**: each gives back 108 uses (a quarter of 432) for 1 level; the server takes
  exactly the units the damage needs (`ceil(damage / 108)`, at most 4); a request that consumes more is refused.
- **Two elytras combined**: the uses of both plus 51 (12 % of 432), at most 432, for 2 levels when the target is
  damaged; the enchantments are merged. An enchantment the sacrifice brings costs its level times a multiplier (Mending
  4, from a book 2; Unbreaking 2 a level); one the target already has at that level costs nothing.
- **The prior-work penalty** (NBT `RepairCost`): 0, then 2 x the larger tag + 1 after each operation (1, 3, 7, 15, 31,
  63); every operation costs both pieces' tags in levels. Four renewals of one membrane each cost 1, 2, 4 and 8.
- **Too expensive at 40**: an operation of 40 levels is refused with status 9 (the status of too few levels); 38 and 39
  were paid.
- **The anvil does not take from the armour slot**: with the elytra on the back the request is refused.

## Decision

1. **`!repair [elytra|<item>] [membranes|combine] [last]`** (group `work`; `!repair status`). The elytra at hand (on
   the back, else the one the flight kit puts on) or the most worn carried item. The repair material first (phantom
   membranes for an elytra: they cost a level each and spend no second elytra), from the inventory, the carried boxes or
   the chests at home in reach (Supply.ensure); else a second one combined (carried, out of a carried box or out of the
   chests at home in reach: the elytra controller's own sources). `membranes` and `combine` force one.
2. **The base of a combine** is the piece whose enchantments the other lacks: the result has both pieces' uses and
   enchantments either way, and the enchanted one as the base costs fewer levels (a Mending elytra as the base 2, as the
   sacrifice 6). The reply names the base and the levels both ways.
3. **The checks before paying**, in this order, each a plain refusal and nothing moved: nothing to gain, too expensive
   (40 or more), the levels unknown or short, and the item's last renewal (one that leaves the tag at 63, after which
   every operation costs 40 or more) unless the command says `last`: the reply says the penalty and the next cost first.
   Every reply of a renewal says the penalty before and after and what the next one costs.
4. **The anvil**: one within 24 blocks of the bot, walked to; **never placed** (an anvil is 31 iron and a block in the
   owner's base; the bot uses one that is there). A worn elytra is taken off (the inventory screen), renewed and put on
   again; the result stays where the base was otherwise. The item's anvil name is sent back so it stays and costs
   nothing.
5. **`autoRepair`** (default off; a goal row): by day, idle within 16 of home, no hostile within 16, an anvil within 24,
   the elytra at hand under 100 uses over its worn limit, **without Mending** (a Mending elytra is mended with
   experience, which never raises the penalty), membranes to hand and the levels: the membranes only (a combine spends
   an elytra: the owner's call), never the last renewal. A pass that changed nothing waits 10 minutes.
6. **The takeoff's refusal** for the elytra (Track F20: the trip needs more uses than the elytra has) adds
   `; !repair renews it at an anvil (N phantom membranes, M levels: 432/432)` when the renewal `!repair` would pay covers
   the trip, or the levels it would need when only they are short.
7. **Phantom membranes are not hunted.** Phantoms come at night to a player who has not slept for three nights; the
   bot sleeps when it can (`autoSleep`), so it sees few. It reports what it has (`!repair status`).

## Consequences

- An elytra without Mending can be renewed about five times (the tag then is 31 and the next membrane renewal costs 32
  to 35 levels); the guard keeps the sixth, after which nothing renews it, behind `last`.
- Items other than the elytra use the game's documented materials and multipliers, not measured here; a wrong
  estimate costs a refusal by the server (it computes the cost itself and refuses what the levels do not cover), never
  levels the bot did not count.
- The anvil wears down by chance with use and breaks in the end (in the probes a fresh one went chipped after 1 to 3
  uses a few times; a chipped one worked alike); the bot uses any of the three stages and says when the anvil is gone.
- Not proven: anything on the Realm; the walk to an anvil farther than reach; membranes or a second elytra fetched from
  the carried boxes or the chests at home (unit tests only); the chore on a server; enchanted books (measured, not used
  by `!repair`).

## Measured

The game's anvil rules as measured and the bot's rules are in [../dev/flight-kit.md](../dev/flight-kit.md) "Renewing an
elytra at an anvil". The bot's own `!repair` on bds-farm (BDS 1.26.60.6, 2026-11-22, `test/e2e/repair.test.ts`), flat,
peaceful, an anvil 2 blocks off, 3 of 3 runs, every case each run:

- A worn elytra (300 damage) with 4 membranes at level 30: taken off, renewed with 3 membranes for 3 levels, put on
  again; the server's chest slot 0 damage, 1 membrane left, level 27, the tag 1.
- A plain elytra (300 damage) and a Mending one (350 damage), no membranes: the Mending one the base, 2 levels; the
  server holds one elytra, 167 damage, with Mending, in the Mending one's slot.
- Level 1 with 4 membranes: `repair: not enough levels: it costs 3 and I have 1`; nothing changed.
- Four renewals of one membrane each on an elytra at 431 damage: 1, 2, 4 and 8 levels, the penalty 0 -> 1 -> 3 -> 7 ->
  15; the same for a second one after the first got Mending and Unbreaking III; then `!repair combine` refused as too
  expensive (40 levels) with the levels and both elytras unchanged.

## Open points

- Not proven: anything on the Realm; the walk to an anvil farther than reach; membranes or a second elytra fetched from
  the carried boxes or the chests at home (unit tests only); the chore on a server; items other than the elytra.
- Enchanted books are measured (a Mending book: 2 levels) but `!repair` does not use them.
- The bot never places an anvil, even one it carries.
- Phantoms are not hunted; the membranes come from what the bot finds or the owner stores.

## Addendum (2026-12-04): upkeep by time (Track K9)

On a live map art every fetch trip, about 210 to 280 blocks each way, was walked (41 to 72 s, about 75 s at the far
end): the elytra had Mending and 51 of 432 uses, its mending reserve kept 44, so no trip was covered, while membranes,
levels and an anvil were at home. Point 5 left a Mending elytra to experience, and nothing else renewed it. A manual
`!repair` at home renewed it in 12.6 s (4 membranes, 4 levels) and the next trip flew 272 blocks in 26 s; one sent a few
seconds after a round found the bot 30 blocks out on its way back, out of the anvil's reach. Details in
[../flight.md](../flight.md) "Upkeep by time". No new setting: `autoRepair` (still off by default) covers it.

8. **One decision, priced in seconds** over the use the running job still expects (skills/items/upkeep.ts): going
   without (the trips the elytras to hand do not cover walked, the digs the usable tools do not cover made with the
   stone pickaxes a build makes), a renewal at an anvil (the walk there and back, the material made loose, the
   operation and a price for the renewal itself: 300 s over the renewals left after it), a combine of two pieces of one
   kind (tools only, both set aside or worn, the result keeping every enchantment of both), or mending by experience
   (the points over the points a minute the sources at hand pay; none at a build site). The cheapest that saves at
   least 30 s is done; otherwise nothing changes and nothing is said. Point 3's checks stand: levels are not time.
9. **At a job's natural points only**: a build's fetch round at home after its take and before the trip back, a build's
   start at home, and the chore. A build tells it the trips (the one back and two a round for the rounds left, from what
   its cells still need beyond what it carries) and the scaffold blocks left to dig (those dug so far per cell done).
10. **Point 5 widened**: the chore renews a Mending elytra too when the anvil is quicker than mending it by experience
    at the chore's rate, which it nearly always is (hours against a minute); never its last renewal.
11. **A tool renewal spends only the units the digs need**; a usable piece is never spent, and the bot always keeps a
    pickaxe that harvests what the job digs.
12. **No anvil in reach** and a renewal there worth 3 minutes or more: the build says once a build what an anvil within
    24 blocks of home would let it do and save; the chore says it once. The anvil is still never placed (point 4).
13. **Carry or park.** A live build stopped with its inventory full while it carried six Mending netherite pickaxes set
    aside to be mended (6 of 36 slots) at a site with no experience source: the unload and the build's park keep a tool
    kept for mending (decision 0166). Such a piece is now an option of the decision too: at a fetch round at home, where
    nothing mends it at the site and nothing else chose it, the pieces go into the home chests in one visit when the
    rounds their slots save are worth more than the visit and 30 s. The mend chore takes one back out at home before it
    mends (the pieces it parked, remembered while the bot runs).
14. **Loose rockets with no fireworks box.** The same live build carried 430 to 480 loose rockets in 7 slots: with no
    fireworks box every loose rocket was kept by the unload (`keepOnDropItems`), whatever `fireworksKeep` said. Now,
    with no fireworks box carried and `fireworksKeep` over 0, the unload keeps `fireworksKeep` loose rockets (the
    hotbar's stacks first) and stores the rest like loot (skills/home/unloader.ts `looseRocketKeep`), and a fetch
    round's park puts the whole stacks beyond max(`fireworksKeep`, the trips left times the rockets a trip burns plus
    what one flight wants at hand) into the home chests in the same visit as the set-aside pieces. With a fireworks
    box, or `fireworksKeep` 0, nothing changes. Not done: making a fireworks box out of a spare empty shulker box by
    itself (which box carries the kit is the owner's choice; `!fly box` names one).
15. **More than one renewal a build.** On the live build a renewed elytra was worn again after about 2.5 hours of fetch
    rounds (about 380 uses, 12 to 13 a trip of 210 to 270 blocks), and the next renewal cost 5 levels (penalty 1). The
    price of renewing now counts the renewals after it (upkeep.ts `renewSeries`): one before each trip out from home
    that the elytras to hand no longer cover there and back, while the membranes to hand last, the levels left pay it
    and it is not the last, each with the rising penalty and its own price; the trips after the last one walk. A trip's
    wear is the takeoff's own need for it (wear.ts `tripUses`, 12 for 240 blocks with Unbreaking III, as measured live),
    not the flight's seconds alone (8), which counted half the renewals a long build needs. The done line names the
    renewals expected after it, or why the trips after them walk.

## Addendum 2 (2026-12-05): the repair from anywhere (Track K10)

On the live world `!repair` about 200 blocks from home refused with no membranes in reach while four were boxed in a
barrel at home; 39 blocks from the anvil beside home it said `no anvil within 24 blocks`; and an elytra the storage index
remembered at home was offered on every trip although the chest held only a worn one the swap refused, each time with
`fewer there than remembered`. The causes: the home chests counted only within the home reach (point 4's walk, made for
a bot standing at home), the anvil looked for round the bot alone, and a chest read that gives none said the memory was
wrong when the item was there but did not fit. Details in [../flight.md](../flight.md) "Renewing an elytra at an anvil".

16. **The means count wherever the storage index knows them.** A plan counts the membranes and second elytras carried,
    in carried boxes and in the chests at home, boxed ones too, near or far. When what it needs is at home (the
    membranes, a remembered second elytra, or the anvil by home) and the bot is out of the home reach, `!repair` goes
    home first, once, says so with the trip's price (flown when `autoFly` and the elytra at hand cover it, else walked)
    and renews there. The chore and the upkeep never travel; they use what is in reach. A box at home holding no more
    than the want comes along whole (as `!bring` takes a full box); the supply now takes its items out where the bot
    stands, where before the fetch ended with none loose and said `fewer there than remembered`.
17. **Point 4 widened: the anvil is looked for by home too.** One within 24 blocks of the bot, else within 24 of home,
    else one seen or remembered within 48 of the bot (the world cache now keeps anvils among the blocks it remembers in
    columns not loaded); with the means at home, the one by home first. The bot walks to one within 48 blocks; with no
    anvil known and home not in sight, the trip home looks there. Home is in sight only when every column within 24
    blocks of it is loaded with its ground: on a test server 200 blocks out, home's own column was still loaded while
    the next one, holding the anvil 4 blocks from home, was not, and a far column can arrive with no sections (all air).
    The chore counts the anvil by home and prices the walk. Still never placed.
18. **A remembered piece that is not there is said once.** A chest read at home that gives none says whether the memory
    was wrong (`fewer there than remembered`) or the item was there and did not fit (`the 1 there: 54/432, none better
    than the one at hand`); the swap before a trip does not count such a piece again until the chests change, and the
    repair names the miss in its reply and takes the next way.
19. **The upkeep is held to its price.** Each renewal or combine the upkeep takes carries its priced stop (the walk to
    the anvil and back, the material, the operation); one that runs past twice that and 30 s is given up and said, and
    the job goes on. The chore was already safe: it starts only with no job running and any command preempts it.
20. **The short case says what to do**: `get more phantom membranes` (none), `N more phantom membranes would fill it`
    (a renewal short of full), and the long build's `then N trips walked (no phantom membranes left: get more)`.

## Addendum 3 (2026-12-07): renewals kept for when they are needed (Track K11)

On the live world `!repair elytra` at home renewed a Mending elytra at 235 of 432 uses: 2 membranes for 17 levels, 235 ->
432, and the prior-work penalty went 15 -> 31. One renewal is left (the next costs 32 levels or more and leaves 63), and
after it the elytra can never be renewed again; experience would have mended the same 197 uses with nothing that lasts.
Point 3 guarded the last renewal only, and the upkeep (point 8) priced a renewal at 300 s over the renewals left after
it, so with long trips ahead it would renew a Mending elytra above half too (the decision priced the far trips walked,
not the renewal the next round could make). Details in [../flight.md](../flight.md) "Renewals are kept for when they
are needed" and "Upkeep by time".

21. **A Mending piece above half is mended, not renewed, by `!repair`** (anvil.ts `mendFirst`, more than half its uses):
    the reply says what mends it and the time (`!mend <piece> N`, the points and the minutes at a furnace's 4.2 points a
    minute) and how to renew it anyway (`!repair <piece> anyway`; `last` implies `anyway`). Nothing moves first. At or
    under half, or without Mending, `!repair` renews as before.
22. **The last renewal** (point 3) is still refused unless `last`; the reply now says `!repair <piece> last spends it`
    and, with Mending, what mends it. A piece with **no renewal left** (every operation 40 levels or more, both pieces'
    tags counted in a combine) is said as such before anything moves (no trip home first, no walk to the anvil), with
    what mends it or `use another <piece>`. The takeoff's hint names the command that would do it (`!repair last`,
    `!repair anyway`).
23. **The upkeep spends a renewal only when a trip needs it.** While the elytras to hand cover the next two trips (the
    one back now and the next one home, where the next fetch round decides again) the renewal is refused (`the elytra
    covers the next 2 trips: renewed when a trip needs it`). Spent at about 60 uses the same renewal gains about 370
    uses, against 197 at 235. An elytra above half that does not cover them (very long trips) is renewed: the upkeep's
    own jobs pass `anyway`, since the decision already found the trip needs it.
24. **A last renewal the upkeep keeps is said** once a build when spending it would save the job `UPKEEP.askS` (3
    minutes) or more, priced at `UPKEEP.renewalS` for it: `the elytra has 1 renewal left (prior-work penalty 31) and I
    keep it: spent now it would save about 9 min on this build; !repair elytra last spends it, or !mend elytra mends it`.
    The upkeep never spends it (point 8 unchanged).
25. **The renewals left in the status lines** of a piece renewed before (a penalty over 0): `!elytra status` and
    `!status`, `!fly status`, `!mend status` and the panel's item details; `!repair status` already said them. A piece
    never renewed shows nothing more.

Measured on bds-act (flat, BDS 1.26.60.6), the e2e repair-away case `mending`: a Mending
Unbreaking III elytra at 300 of 432 uses, 4 membranes carried, an anvil 4 blocks off, 30 levels. Before, `!repair elytra`
renewed it in 1.0 s: 300 -> 432 with 2 membranes for 2 levels, penalty 0 -> 1. After, the same command answered in 0.2 s
with `the elytra has Mending and 300/432 uses: mend it rather than renew it (a renewal now costs 2 levels and leaves 5;
...)` and `!mend elytra 20 mends it (66 experience points, about 16 min at a furnace); !repair elytra anyway renews it
now`. Uses, membranes, levels and penalty were unchanged (300, 4, 30, 0). `!repair elytra anyway` then renewed it as
before in 1.0 s (300 -> 432, 2 membranes, 2 levels, penalty 0 -> 1), and `!elytra status`, `!fly status`, `!mend
status` and `!repair status` each said `5 renewals left`. The 13 new unit cases (repair-k11) fail on the base source; a
14th guards that a Mending piece at or under half, or one without Mending, is renewed as before.

Not done: the chore (point 10) is unchanged (it starts only under 100 uses over the worn limit, below half); the
renewal's time price (300 s over the renewals left after it) is unchanged; a set-aside tool is renewed by the upkeep only
when it is not usable now, as before.

## Addendum 4 (2026-12-07): the anvil by home from far away (Track RF4)

26. **The anvil by home is looked for within the home chest radius** (`homeChestRadius`, at least 24) of home's centre,
    measured flat, and up to 16 blocks above or below home's floor (`ANVIL_HOME_RISE`). Before, it was looked for within 24
    blocks counting the height. The search includes the anvils the world cache remembers in columns the bot no longer has
    loaded, so an anvil seen once is found from any distance. The same radius is used by the status line, the "home is out
    of sight" check, the chore's ask and the upkeep's anvil. The no-anvil line names the radius when it is past 24 (`no
    anvil within 24 blocks of me or 32 of home`).

What went wrong: `!repair status` from 9 600 blocks off said `no anvil within 24 blocks of me or of home` while an anvil
stood 23.4 blocks from home's centre, measured flat, and 7 blocks higher. That is 24.5 blocks counting the height.

Unit cases in rf4.test.ts fail on the base source: an anvil 23.4 flat and 7 up, found from 9 600 blocks off, and
one 27 blocks off with a radius of 32. A third case guards that an anvil far above or below home is not taken.

Not measured yet: the e2e repair-away case `faranvil` puts an anvil 27 blocks from home, sets `homeChestRadius` 32,
and runs `!repair status` from 2 000 blocks and `!repair elytra` from 600. It was written but not run, because the PC
test queue was blocked.

## Addendum 5 (2026-12-09): `!repair status` follows the renewal rules (Track RF6)

On the live world `!repair status` offered `full with 1 phantom membrane for 32 levels` for a Mending elytra at
427/432 with one renewal left, which `!repair` itself refuses (Addendum 3), and said `penalty 31`, a number players do
not use. Decided: the status line offers a renewal the way `!repair` would treat it: a Mending piece above half says
what mends it and `!repair <item> anyway`; the last renewal is said as kept, with `!repair <item> last` and its price;
other pieces as before. The prior-work number is left out of the status (`N renewals left before too expensive`
says what it means); the log lines keep it. Measured: unit (repair-k11.test.ts, 2 cases, fail on the base source).

## Addendum 6 (2026-12-14): a Mending elytra goes to an anvil last; worn spares renewed (Track EL1)

Three faults. On the live world the bot's Mending elytra reached a prior-work penalty of 31 (`1 renewal left`) while
the mend chore kept it near 432: point 10 (Addendum 1) let the chore renew a Mending elytra whenever the anvil was
quicker than mending it, which it nearly always is, and the upkeep renewed one whenever a trip needed it. A worn spare
without Mending (one at 58/432 in a home chest) was never renewed: the chore and `!repair` renew only the elytra at
hand. And RC21's `!elytra status` called the real elytra, parked at 432/432 by a trip, a worn spare (`worn spares: 2 at
home (out of reach)`): the chest memory kept counts only. Details in [../flight.md](../flight.md) "A Mending elytra goes
to an anvil last" and "A worn spare renewed", [../dev/flight-kit.md](../dev/flight-kit.md) "Worn spares".

27. **A Mending elytra goes to an anvil only as a last resort** (point 10 replaced). The chore and the upkeep never
    take one while a Mending source is on (`autoMend`, or `mendOnTheWay`), and with none only once it is worn to its
    limit (44 uses at `toolWearLimit` 10); point 3 keeps its last renewal, so the penalty after a renewal the bot makes
    is at most 31 and one renewal is always left. That is what "the penalty is safe" means here: the bot never spends
    the renewal after which nothing renews it. `!repair` on one a source keeps up is refused with what mends it at any
    uses, and renews it with `anyway` (point 21 widened); the status and the takeoff's hint offer `anyway` alike.
28. **The chest memory keeps each loose elytra's wear** (uses, Mending, Unbreaking, the number of enchantments, the
    prior-work tag) at every read. `!elytra status` says an elytra at home by its uses, the memory's count beyond those
    as `wear unknown`, and one on a Nether trip's park note (decision 0041) apart as the bot's own: `left at home by a
    trip: 432/432 (taken back when I am home)`. Only a known wear under the worn limit is a worn spare.
29. **`repairSpares`** (new, default off; in the flight group). Inside the `autoRepair` chore's checks (by day, idle
    within 16 of home, no hostile near): a worn spare elytra without Mending, carried or in the chests at home in reach
    with its wear known, never a parked one, is renewed with phantom membranes at an anvil when they bring it over
    100 uses past its worn limit, the levels pay it and it is not its last renewal; with no membranes, the two most
    worn spares with no enchantment are joined in the crafting grid. What the pass took out of the chests goes back.
    The line says what it cost. The setting is off until the Realm has run it.
30. **The crafting grid joins two elytras** on BDS 1.26.60: both uses and 5 % of 432, no levels, no enchantment kept,
    the prior-work penalty reset to 0 (measured: 58 + 40 -> 119; an Unbreaking III elytra with penalty 1 + a plain 40
    -> 301 with neither). So two plain worn spares are joined in the grid rather than combined at the anvil (which adds
    12 % but costs 2 levels and raises both penalties); an enchanted one is never joined (an anvil combine keeps the
    enchantments, and stays the owner's call: point 5).
31. **The anvil is still never placed or crafted** (point 4). With none within reach of home and a spare renewal ready,
    the chore says once `an anvil within 24 blocks of home would let me renew the spare elytra (58/432: 4 phantom
    membranes, 4 levels)` and does nothing. No home chore leaves a lasting block of the bot's own at home, and an anvil
    is 31 iron in the owner's base.

Measured on bds-home (BDS 1.26.60, `test/e2e/home-elytra-renew.test.ts`, base d8de8cda with the same test file, one
run on the base, two after): `!elytra status` far from home with the real elytra (Mending, Unbreaking III, 432/432) on a trip's park note
and a plain spare at 58 in a chest, base `no elytra; no spare (...); worn spares: 2 at home (out of reach)`, after `no
elytra; no spare (...); 58 at home (out of reach); left at home by a trip: 432/432 (taken back when I am home)`. A plain
spare at 58/432 and 8 membranes in a chest 3 east of home, an anvil 3 west, level 30, `repairSpares` on: base nothing in
60 s; after, 6.3 and 6.8 s to `renewed a spare elytra: 58 -> 432/432 with 4 phantom membranes for 4 levels (5 renewals left);
back in the chests at home`, the chest holding the elytra at 432/432 with penalty 1 and 4 membranes, level 26. Two
plain spares at 58 and 40, no membranes: base nothing in 60 s; after, 3.9 and 3.6 s to one at 119/432 back in the chest, level
30. Unit: `bot/test/unit/el1.test.ts` (20 cases, all fail on the base source); the K9, K10 and K11 cases that renewed a
Mending elytra with `autoMend` on now leave it, or run with nothing to mend it.

Not done: nothing hunts phantoms for membranes; an enchanted worn spare is renewed only with membranes; no Realm run.

## Addendum 7 (2026-12-14): the chore's hostiles, its planned work, a spare out of reach (Track RP1)

Realm check 22 (an anvil 23 blocks from home, 260 membranes, the spare 58/432 in a chest): `repairSpares` never finished.
Three drowned in water 3 to 6 blocks under the home floor, with no way out, held the chore off at its usual rest spots
(any hostile within 16 in 3D), and twice cut a pass 4 to 5 blocks short of the chest. A pass it had planned ran after a
`!stop` with the bot 41 blocks from home, was refused there as `no worn spare elytra` and waited 10 minutes, the reason
shown next to `worn spares 58/432 at home`. Details in [../dev/flight-kit.md](../dev/flight-kit.md) "What `!repair`
renews and how" and "Worn spares".

32. **A hostile holds the chore off only when it can reach the bot or shoot it**, by the mend chore's rule
    (tasks/mend-threat.ts `choreThreat`, decision 0110's hold tests over the chore: a way of at most 32 path blocks by the
    guard's probe, a shooter with a line, a flying mob in sight, a lit creeper, one that hit the bot) within 16. The
    repair chore reuses that rule rather than having one of its own. A walker whose way is not known yet keeps a pass
    from starting and does not cut one under way.
33. **Planned work does not outlive its setting or a `!stop`**: turned off, or stopped by the owner since it was planned,
    it is dropped, and the next look plans afresh with every check (where the bot is, the back-off, the threat).
34. **A worn spare at home out of reach is no "none"**: said so, and looked at again at the next check, not after 10
    minutes. A look with nothing to say clears the last reason.
35. **`!repair` on a full Mending elytra says it needs nothing** (and which setting keeps it up), not a mend of 0 points
    or the last renewal.
36. **`!elytra status` reads the overworld home's chests from any dimension** (the chest memory is per dimension); out of
    the overworld they are out of reach.

The other home chores with the blanket rule (any hostile within 16): the elytra swap (`ELYTRA_THREAT`), the rockets
(`ROCKETS_THREAT`), the milk (`MILK_THREAT`) and the kit's blocks (`BLOCKS_THREAT`) chores; the unload and the bow kit
have no hostile check (the guard takes the body), and the mend chore already had this rule (Track RF12).

Measured on bds-home (BDS 1.26.60, `test/e2e/home-elytra-renew.test.ts` `penned`, base e3bb3e44 with the same test
file): three drowned penned in water under the floor about 4 blocks below the bot and a husk 9 blocks off with a way,
held by slowness: no pass in 40 s while the husk stood there; the husk moved off, base nothing in 65 s, after the
spare renewed and back in the chest 8.3 to 9.1 s later (4 runs, the pass starting 0.5 to 1.0 s after the husk left).
Unit: `bot/test/unit/el1.test.ts` (7 new cases, all fail on the base source).

Not done: the elytra, rockets, milk and blocks chores keep the blanket rule (their `threat` is a plain line; each
needs its own `pending` handling); no Realm run.

## Addendum 8 (2026-12-14): every home chore takes the rule (Track CT1)

Point 32 holds for every home chore: the elytra swap (`ELYTRA_THREAT`), rockets (`ROCKETS_THREAT`), milk
(`MILK_THREAT`) and the kit's blocks (`BLOCKS_THREAT`) chores now count a hostile by `choreThreat` too, so the drowned
penned under the Realm's home floor hold none of them off.

37. **One wiring and one handling for all six chores** (tasks/mend-threat.ts): `fightThreatDeps` and `choreThreatOf`
    wire the rule; `cutsPass` decides a pass under way (a probe still running does not cut it); `choreStart` decides a
    start (it waits for any threat, says `not now: ...` for a real one, once a state in the log). The mend and repair
    chores keep their behaviour on the same pieces.
38. **The milk job's milker ends a milking by the same rule** (at each cow, every 5 ticks of a far walk), for the chore
    and for `!milk`: a hostile with no way to the bot does not end it.
39. **A chore's `not now: ...` shows in `!goals` and the panel's goal row**, since the blocks chore has no status line.

Measured on bds-home (BDS 1.26.60, `test/e2e/home-elytra-renew.test.ts` `swap`: `penned`'s ground, the elytra at hand
at 58/432 and a 432/432 spare loose, `autoElytra` on; base 66abf417 with the same test file): with the husk there no
swap in 30 s, base and after (after: `autoElytra on (not now: a husk 9 blocks off with a way to me (9 path blocks))`);
the husk moved off, base nothing in 65 s; after, the swap started 0.3 to 1.1 s later and was done 0.5 to 1.6 s later
(5 runs). Unit: `bot/test/unit/ct1.test.ts` (6 cases, all fail on the base source). Not done: no Realm run.

## Addendum 9 (2026-12-14): one home area for every home chore (Track RF23)

On a Realm (check 23) the unload ended by a home chest 16.6 blocks from the home point and the bot stood idle there for
4 minutes with a worn spare due: the repair chore started only within 16 of the home point (`REPAIR_HOME`) and said
nothing. The home's chests and the anvil by home lie up to about 23 out. Each home chore had its own distance: 16 of the
home point for the repair, elytra swap, rockets and milk chores, 16 of home or 6 of a container for the mend chore
(Track M15), 8 of home for the home chore's jobs, and the chests' reach (`homeChestRadius` + 8) for its bow job (Track
BK2).

40. **One home area for every home chore**: the home point's reach (`homeChestRadius` + 8 across, 16 up or down: the
    bow job's rule) and 8 across, 16 up or down of each known home container and of the anvil by home
    (skills/home/reach.ts `homeArea`, `HomeLogistics.area`; tasks/home-area.ts `choreArea`). Anywhere the home
    logistics can work from counts as home; each chore walks the rest. The food stock, a build's upkeep and the PvE walk
    home are no idle chores and keep their own distances.
41. **A chore due out of the area says why**: `not here: 43 blocks from home, out of the home area` in its status, its
    goal row and once a state in its log (tasks/home-area.ts `choreHere`); a chore with nothing due says nothing.
42. **A refused `!repair` starts no process**: the refusals that need no walk (nothing to renew, the renewals spent, a
    Mending elytra a source keeps up) are said before any process starts (`RepairController.refusal`), so a refusal
    never cuts the home chore's work or leaves `job repair failed` as an away note.

Measured on bds-home (BDS 1.26.60, `test/e2e/home-elytra-renew.test.ts` `far`: the `spare` case's chest 3 east of
home with a plain spare at 58/432 and 8 membranes, the anvil 3 west, level 30, `repairSpares` on; base 96bd5b57 with the
same test file, one run; after, three runs): 40 off home, base nothing said, after `!repair status` said `(not here: 40
blocks from home, out of the home area)` and the log once; then 19 off, base no pass in 61 s, after the pass started 0.0
to 1.1 s after the bot stood there and the spare was renewed and back in the chest 8.3 to 9.7 s later (432/432 with
penalty 1, level 26). Unit: `bot/test/unit/rf23.test.ts` (13 cases, all fail on the base source). Not done: no Realm run.

Details in [../dev/home.md](../dev/home.md) "The home area".
