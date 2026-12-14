# 0110: Mending what the bot uses (Track K5)

Date: 2026-11-20. Status: accepted. The hold on the way (`mendOnTheWay`) is on by default: it moves no armour, never
touches the blade or the shield while a hostile can reach the bot (decision 6) and adds no walk that a hostile could
cut (decision 9). `!mend` is a typed command; the post (decision 8) and the chore (decision 10) ship off. Details and
numbers: [../survival.md](../survival.md) "Mending (Track K5)" and "Mending, part two (Track K6)".

## Context

Track K4 (ADR 0108) puts a better elytra on when the one at hand is worn, but nothing renewed a worn one, and the owner
asked that the bot "mend whatever it can" and know which of the things it uses have Mending. Mending repairs a piece
only while it is worn or held when experience orbs are picked up; between flights the bot wears its chestplate and
carries the elytra, a spare pickaxe or a trident, so the experience it picks up (furnace outputs, ores, kills) went
into the experience bar. The old `!mend <item>` moved a tool into the offhand and told the owner to wear armour or
the elytra by hand.

Measured on the test server (BDS 1.26.60.6, flat, peaceful, n3 a case, test/e2e/mend.test.ts MEND_PROBE):

- One orb summoned is one point; a point mends 2 uses of one damaged Mending piece worn (any armour slot, the elytra
  on the back) or held in the main hand, and gives no experience then. A piece only carried gets nothing (+10 points
  to the bar, 3 of 3). The offhand refuses an elytra (item_stack_request status 55, 3 of 3); a Mending shield in the
  offhand is mended (+20 uses for 10 orbs, 3 of 3).
- With several damaged Mending pieces worn or held, each orb goes whole to one of them, not by damage: an elytra held
  (332/432), a chestplate (128/528) and leggings (445/495) worn took 7 / 3 / 10, 8 / 9 / 3 and 5 / 6 / 9 of 20 single orbs;
  a worn elytra and a held pickaxe 9 / 1, 7 / 3, 5 / 5, 6 / 4, 7 / 3 of 10; a held elytra (132/432) and a worn diamond
  chestplate (228/528) 4 / 6, 6 / 4, 3 / 7.
- A furnace pays when its output is taken, as orbs at the furnace about 2 blocks from the bot, picked up 0.03 to
  2.2 s later: 8 raw iron 6 points (3 of 3), 8 beef 3 (3 of 3), 8 cobblestone 1; a Mending elytra worn during the take
  gained 12 uses from the iron, the bar 0.
- The model knows the mended wear: the worn piece by `player_armor_damage` (one packet an orb), the held one by its
  slot update; the bot's counts equalled the server's in every case.
- The one enchantment reader (world/inventory.ts `tagEnchants`, also for items inside a shulker box) read Mending and
  Unbreaking off every kind enchanted with `/enchant`: the four armour pieces, sword, axe, pickaxe, shovel, hoe,
  shield, trident, bow, crossbow, mace, fishing rod, shears, flint and steel, elytra.

## Decision

1. **Which piece gets the hand (`turnPiece`, skills/survival/mend.ts).** Worn and held pieces mend where they are (the
   server shares the orbs among them). Of the damaged Mending pieces only carried, the one set aside first (it is not
   used until mended: a set-aside pickaxe digs nothing), then the one with the smallest share of its uses left (it
   reaches its limit first), the elytra on a tie. `!mend <piece>`: that kind only, held too.
2. **The hold (tasks/mend-hand.ts).** The piece comes into a hotbar slot that holds no tool, weapon or rocket (one
   move into an empty hotbar slot or one swap with the inventory screen, undone after; with none such no hold), is
   selected while the orbs come (at least 16 ticks after a furnace take or an ore, whose orbs come into view later,
   6 for the watcher's hold: with 6, 3 of 5 points of a coal vein went to the bar; then until 4 ticks with no orb within 8, at most 70), and the slot held
   before comes back. The miner also holds after ores its walk dug on the way. It ends at once when
   a hostile can hurt the bot during it (decision 6) or a skill takes the hand. Nothing takes armour off or touches the
   offhand.
3. **On the way (`mendOnTheWay`, default on).** At every furnace output take (skills/food/cook.ts `CookerDeps.mend`:
   the swap before the furnace opens, the hold around each take: `!cook`, `!smelt`, the food chore, the obtain job's
   steps); and orbs within 8 with the hand free (no user process, no walk, no fight, the survival kit idle, not
   gliding) and no hostile that can hurt the bot (decision 6): a reflex kill's or a guard fight's orbs once the fight is over. A kill's orbs
   lay 4 to 6 blocks off and were not drawn in, so a watcher hold walks once to the nearest orb still farther than 1.5
   blocks 20 ticks in (no digging, 5 s at most); so does an ore's hold, and a furnace job's end walks to its orbs
   still lying within 8 (a take's orbs behind the furnace never came in 2 runs of 15); the take itself never walks. The
   walks keep the strict rule (no hostile within 16). A watcher hold that mended nothing waits 200 ticks before the next
   (not one a hostile ended). While a hostile can reach the bot the blade, the shield and the armour stay as they are
   (skills/combat is unchanged).
4. **`!mend [<piece>] [minutes]`** gathers experience on purpose until the damaged Mending pieces (worst first) or the
   one named are mended, the time bound (default 15 min) or no source: the furnaces where the cooker looks (their
   output taken once a job), a smelt of what is carried (the most experience an item first, sized to the points
   wanted and the fuel), the same out of the chests at home while in reach, then the ore near (coal, lapis, redstone,
   diamond, quartz, outside the base) with a pickaxe that harvests it, the hold after each ore. The job's piece comes into
   the hotbar once for the whole job (a swap per ore was slower than the orbs). Steps are the bot's own
   commands; `!stop` and every command that moves the bot end the job. With no source it says what it needs; with
   nothing mended the end line says `uses gained 0` and the hand's refusal. The mine source keeps the strict rule.
5. **Knowing Mending.** `!mend status` lists each piece with and without Mending and its wear (`no Mending: trident
   (1/250, worn out: cannot be mended)`); `!inv` marks `(Mending)`; `!elytra status` and the takeoff's refusal say a
   damaged Mending elytra can be mended. The worn-tool rule keeps a Mending piece worth keeping (`mendAt`). The test
   harness keeps an elytra with Mending under `elytraMin` (a fresh one from `/replaceitem` has no enchantments).

6. **The hold rule (addendum, 2026-11-20; tasks/mend-threat.ts).** The rule was a radius: no hold, and a hold ended,
   with any hostile within 16, its way to the bot never looked at. On the Realm that was true at the owner's home at
   every hour (drowned in the lake and mobs in the caves around a walled base: 3 within 16 at noon, 11 within 32, none
   fighting), so a smelt there mended nothing (`held the elytra for furnace 0 ticks ... 132 -> 132`) and by day no hold
   was made and nothing was logged. Reproduced on the test server: a walled, roofed room with the furnace, drowned in a
   lake beside it, a zombie in a pit, zombies and a skeleton behind the walls, 7 within 16: the take 0 uses, a kill's
   orbs inside the room 0. Now a hostile stops a hold only when it can hurt the bot during it, from what the fight rules
   already know (skills/combat unchanged): it hit the bot in the last 10 s; it is in strike reach with a line on the
   bot; a lit creeper within 8; a shooter within 16 with a line of sight (`lineOfSight`); a flying mob within its walk
   bound with a line; any other mob whose walking path (the guard's `PathReach` probe) is within what it walks in the
   hold (`mobSpeed` x 70 ticks + its reach + 1: a zombie 11.2, a spider 14.6). A cached path counts 3 blocks shorter, a
   mob whose probe has not answered stops a hold within 6 only. The rule is asked before the move, before the take and
   every tick, and the hand comes back the tick it says no. The walks keep the radius (they leave where the bot stands);
   so does `!mend`'s mine source. (Decision 9 gives the walk to lying orbs its own rule.) Every refusal is logged (`mend: not held: a zombie 5 blocks off with a clear way to
   me (6 path blocks)`), and `!mend`'s end line names `uses gained 0` and the cause. After: the room's take 10 to 12 uses
   with the same mobs near; a zombie charging from 15 on open ground (n5): the hold ended at 10.9 to 11.0 blocks, 2.9 to
   3.0 s before the zombie was in strike reach; a spider (n5) 2.5 and 2.6 s; no hold in the hand at a mob's strike reach
   in any run; damage 0 with and without holds (the reflex killed every zombie first). The reflex's blade strike (Track
   E3, `swapHandOk`) does not take a held elytra out of the hand (it strikes with it), and takes a held pickaxe, shovel
   or hoe out only for the strike's tick; the rule is what keeps a hold out of a fight.

Track K6 (addenda, 2026-11-20; ../dev/survival.md "Mending"):

7. **Every point accounted; the ore hold starts at the break (skills/dig/digger.ts `predictHook`, tasks/mend-hand.ts
   `preselect`).** A probe counts the points each source pays, the uses mended, the bar and when each lost orb was
   picked up (n10 a source). A furnace take lost nothing in the open, against a wall, in a nook one block wide or with
   the bot 3 off (226 of 226 points mended in 40 runs; 226 of 227 measured again); a reflex kill lost nothing; with a
   damaged Mending piece worn the points split between the pieces, which is what the Realm's `178 -> 184` (3 of 6)
   shows, so the hold's line now names the worn share. Ores lost 85 of 369 points (23 %): the hold began when the server's update_block came back, after the orbs
   of a block broken beside the bot were spawned and often picked up. Now, while a `!mend` job's piece is staged, any
   dig of an ore that pays experience brings the piece into the hand the tick after the break's input has gone out
   (the slot held before comes back after 1.5 s with no hold to take it over): 53 of 371 (14 %). The piece is never
   moved before the break, because the server breaks with what is held then. Sending the change in the break's own
   batch mended no more (56 of 357), so it was not kept.
8. **The post: kills by night as the last `!mend` source (`mendPost`, default off; tasks/process/mend.ts
   `postCheck`).** By night at home (or where the bot stands with no home), with guard on, a blade, a chestplate,
   health and food at 14 or more, and no night shelter or bed due, the job stands and the rules that exist kill what
   comes; the watcher holds the piece for each kill's orbs. It never seeks mobs, and the first flight on foot ends it
   for the night; it ends too at dawn, at those bounds, after 30 s farther from home than the guard's radius + 8, at
   the job's bound. Each refusal is named in the end line (logged whole). On the gauntlet's idle night (n5 a kit, about 550 s): live kit
   37.6 uses a night, iron 30.4, the watcher alone (live, n3) 41.3; 0 deaths in 13 nights, at most 6.6 damage a night.
   The post mends no more than the watcher (the kills are the guard's either way; a quarter to a third of a kill's
   points mend, the hold rule refusing while other hostiles can reach), so it stays off; it is safe to turn on with
   either kit, and it cannot start without a blade and a chestplate. With the first bound (8 off home for 30 s) it
   ended in 7 of 10 nights during guard fights 13 to 20 off.
9. **The walk to lying orbs with hostiles near (tasks/mend-threat.ts `walkThreat`).** The walk (8 off at most, no
   digging, 5 s) is refused by the hold rule's tests over the walk and the hold (170 ticks: a zombie's bound 23.2 path
   blocks), asked of every hostile within 16 of the bot or of the orbs, with the lines taken from both; a walker whose
   probe found no path cannot reach the orbs either (the bot walks there without digging), and one whose way is not
   known refuses it. In a walled room with 6 or 7 hostiles within 16 that cannot reach (n10): the strict rule walked 0
   of 10 (2.9 uses a run), the rule 10 of 10 (5.8), damage 0; with a doorway and a zombie outside, both walked 0 of 10,
   damage 0. `!mend`'s mine source and the chore's start keep the radius of 16: they walk farther and dig.
10. **The chore (`autoMend`, default on since 2026-11-23, off before; tasks/process/mend.ts `MendChore`).** By day, idle, at home (within 16), no
    hostile within 16, a Mending piece at or under 75 % of its uses: a `!mend` job with the cheap sources only (the
    output of a furnace the bot's own smelt left, and raw ore out of the home chests smelted on a furnace already
    there), never what is carried, the ore near or the post. At most 32 items smelted in any hour (about 45 uses, a
    short flight's wear, for 4 coal); a pass that mended nothing waits 10 minutes. The smelt runs inside the chore's
    own process so that a typed command pre-empts it. Tested on a flat server: 8 raw iron in a home chest smelted and
    10 to 12 uses mended, 3 of 3; not measured over a day on a real home.
11. **Where the points went (addendum, Track K12; tasks/mend-ledger.ts `MendLedger`).** A passive count, every tick,
    of the rises of every Mending piece's uses and of the bar's points, taken only within 8 ticks of an orb going
    within 3 blocks of the bot, before or after it (so a piece out of a chest, an anvil or an `/xp` is not counted), each put down to
    what the bot was doing then, and of the orbs that went away or lie, priced at the window's points an orb. `!mend
    status` adds the last hour as its own line (`mend: the last hour: elytra +40 uses, helmet +6 uses; 12 points to
    the experience bar (8 in fights, 4 while walking); orbs 9 left lying (about 15 points)`), and a `!mend` job's end
    line is followed by `mend: where the points went: ...` for the job. Its own line, because the status can already
    reach the chat's limit.
12. **A night's kill points (addendum, Track K12).** Three changes to the watcher; the hold rule and the walk rule are
    unchanged. (a) The quiet after a hold that mended nothing is for the orbs that hold left near, not for every orb:
    a new kill's orbs start a hold at once. (b) `fightOrbs` (default on): the guard's walk to a fight's drops
    (it runs only with no other hostile within 16) holds the piece while it goes, with no walk of the hold's own; (c)
    the same setting stops the walk home after a fight (the low-priority home return) once while orbs lie within 8:
    the hold and its walk to the orbs first, then the walk home again. Taking armour off at night to give the elytra
    the worn pieces' share is not done (an owner choice: "Measured: where a night's kill points go").
13. **Another's furnace output is the last source (addendum, Track RF8).** A `!mend` on the Realm opened a furnace the
    owner had filled, took 64 copper ingots as its first step and logged `smelted 64 copper_ingot ... (0 s)`. Decided:
    the job's first source is the bot's own furnace only (the one a smelt of its left its input in); the other
    furnaces where the cooker looks come after every other source, the post included, and the step says whose they
    were: `took 64 copper_ingot out of the furnace at x y z (not mine: no other source of experience; they are with me
    now)`. The mend chore never opens them (as before). A take the cooker put nothing into is logged as a take
    (`took ... (already smelted; nothing put in)`), not a smelt, and a job's time is said in seconds under a minute
    (`in 4 s`, not `in 1 min`). Whether the bot should ever take another's output, or hand it back after, is the
    owner's to choose; the items stay with the bot until it unloads.
14. **The ledger's gone orbs are the bot's own (addendum, Track RF8).** An orb counts as gone only when it came within
    32 blocks of the bot (`LEDGER_LYING_R`) while in view; an orb seen only far off that despawned or left the view is
    no loss of the bot's (another player's kill, a farm at the edge of view). Measured: unit rf8.test.ts (fails on
    the base source, which counted every orb removed away from the body).
15. **The neediest piece keeps the hand; a hold a fight takes at once is none (addendum, Track RF9).** On the Realm a
    night's kills went to an axe 2 uses short while a pickaxe at about half its uses was in the hand: the turn looked
    at carried pieces only, and each hold moved the hand off the pickaxe. Decided: the turn ranks the held piece with
    the carried ones (set aside first, then the smallest share, the elytra on a tie) and no hold moves the hand off a
    damaged Mending piece that ranks first. A hold whose hand a skill took back within 2 ticks and that mended nothing
    is not counted and does not quiet the watcher for its orbs (the round's log had dozens of `0 ticks` holds). Nothing
    new happens in a fight (no swap mid-fight), so no setting. The watcher's walk to orbs keeps 2.5 blocks off the
    bot's own throws (the walk had picked the thrown junk back up). Measured: unit rf9.test.ts (fails on the base
    source).
16. **A `!mend` smelt fits its bound, brings its fuel, and says what came out (addendum, Track RF9).** A smelt step is
    cut to what one furnace smelts in the time the bound leaves (`smeltFit`); a typed job with the home in reach takes
    coal, charcoal, logs or planks out of the chests at home when it carries too little (the mend chore does not); a
    step that took out less than it put in says `put N ... in the furnace, took M ... out: the rest is still in it`; an
    empty furnace is no step and no line. Measured: unit rf9.test.ts (fails on the base source).
17. **No walk to the orbs cuts the walk home; one rule for the walk to a fight's drops (addendum, Track RF10).** On
    the Realm the guard's walk home after a kill was cut twice in a night by the watcher's walk to the orbs, and nothing
    walked the bot home after (it stood 10 to 12 blocks from home for 2 minutes): the hold had started with the hand
    free in the moment before the walk home did, and only a hold started during the walk home stopped and restarted it.
    Decided: the body is looked at when the hold walks; a walk home is stopped right before the walk to the orbs and
    started again after the hold, every time; anything else holding the body gets no walk (`the body is busy`); a
    running walk home is not a free hand. The junk the walk to the orbs picked up is thrown away after the hold, as after
    the guard's collect. The guard's walk to the drops asks the walk rule of the orbs (`dropsThreat`) instead of `no
    other hostile within 16`, so the two walks over one kill's ground follow one rule (the owner's to keep or not: the
    collect now runs with a hostile within 16 that cannot reach the bot). A hold a hostile ended within 6 ticks that
    mended nothing is not counted and does not quiet the watcher (a far phantom's line ended holds in 2 or 3 ticks).
    Measured: "Measured: the walk home after a fight"; unit rf10.test.ts (fails on the base source).
18. **The chore asks for a source before it takes the body (addendum, Track RF10).** With no source it does not start
    (the reason kept for `!mend status`, logged once, 10 minutes' wait); it waits while another chore is at work; the
    home chore's job it cut runs again (decision 0012 addendum, Track RF10).
19. **The gear is kept usable without a command: the source is chosen by time (addendum, Track XP1;
    tasks/xp-plan.ts).** The owner (2026-12-09): nobody will ever tell the bot to mend; it should not sit idle for hours
    but go and mend by the fastest way it knows near, if it is worth the time. The chore (point 10) and a trip's
    readiness price every source the bot knows of now as points a minute that reach the piece while it runs plus the
    seconds before it pays (the walk, a withdrawal, the setup), for the points wanted, and run the fastest; the bot's
    own furnace output is always taken first. Idle, nothing under 1 point a minute runs (`XP_WORTH_PPM`: a smelt of
    cobblestone is not worth the walk), and the night's fights at home are an offer of their own (2.25 points a minute
    from dusk; when they pay the most the chore waits for them). A piece nearly full is never a need (the chore's 75 %
    stays). The rates are in ../dev/survival.md "Choosing a source of experience".
20. **What may cost the owner or the bot.** A source that walks and digs away from where the bot stands (the ore near)
    or out of the home's reach (water 24 to 64 blocks from home) runs by itself only with `mendTrips` on (default
    off, the rule for anything that can kill the bot). The home's coal and charcoal may be burnt as fuel by the chore;
    its logs and planks only when the need is critical (a piece set aside, a trip waiting on it). The chore's bound of
    32 items an hour limits the smelts only; the other sources are bounded by the pass (10 minutes), the need and the
    interrupts (any command, a hostile within 16, the night).
21. **Fishing is a source (skills/fish/fisher.ts).** With a rod carried, or one out of the chests at home, at open
    water near home: a catch pays about 3.3 points as orbs at the body; the piece comes into the hand the tick after
    the reel (the orbs are picked up 0.03 to 2 s after they spawn) and is held while they come (15 of 18 points
    reached it; worn, 18 of 18). With Lure III a bite comes 8 to 11 s after the cast on average, plain 24 s: about 14
    and 6 points a minute, the fastest source a home without raw ore has. A typed `!mend` fishes after the ore near,
    before the post. The server's equipment packet for the rod's wear after the reel crosses the hold's select: a
    selection that moved with no select of the client's own is the server's, and the hold selects the piece again; a
    skill's select still ends it. A hook that lies on dry ground 3 s after the cast is reeled in, and the water aimed at
    must go on 2.5 blocks past the cell (the hook lands past the look's point).
    Two notes of the Realm's round 10 go with it: the chore waits while any process is at work, whatever its rank, and
    while a walk home has not ended (it took the guard's walk home after a fight 0.24 s into it, twice); a hold that
    mended nothing (neither the held piece nor a worn one gained) is not counted as a hold and quiets the watcher only
    for orbs still near at its time limit (holds of 19 to 53 ticks at 1308 -> 1308, one the hand was taken from after
    21 ticks, were counted and quieted). Unit xp1.test.ts, 3 cases that fail on the base rules.
22. **A trip the elytra does not cover (the trip readiness's `mend` step).** Walking it against mending the
    shortfall at the best offer and flying; the mend runs only when it saves 30 s or more and the offer holds the whole
    need, and it stops at the uses the trip needs. A carried spare that covers the trip goes on instead (Track K4).
    Flying the part the elytra covers and walking the rest is priced and said, not flown.

## Not built

- Mob grinding (a spawner or a dark room as a source).
- Trading and breeding as sources of the chore (Track XP1 measured them, "Measured: the sources the chore chooses
  from"): a trade spends what the owner keeps (crops sold, emeralds paid) and a breed needs the animals penned and
  fed; both need a rule for what may be spent before they run by themselves.
- A flight that ends short of its goal on purpose (fly the part a worn elytra covers, walk the rest): priced by the
  trip's plan, not flown.
- A rod crafted when none is carried or stored (string and sticks).
- The Nether trip for quartz (../dev/nether.md "Quartz for experience"): on a generated Nether a median of about 220
  quartz ores lay within 32 of a site and some within 16 at 6 of 10 sites; `!mine quartz_ore 5` took 15 to 111 s for
  15 to 18 points (about 1 200 to 8 600 uses an hour while it lasts; a whole elytra is about 63 ores). Not built: a
  `!mend` source would need the portal trip as one job, a bounded stay and the Nether's mob hazards (ghast fireballs,
  lava edges, fortresses, piglins and gold) measured with the bot's rules, which they are not; a death there costs
  the piece being mended.
- The ore orbs picked up within two ticks of the break (one point in seven): a hold before the break would change the
  tool the server breaks with.

## Consequences

The elytra and every Mending piece the bot carries are renewed by what the bot does anyway (cooking, smelting) and on
request by `!mend`; the K4 spare swap stays for an elytra without Mending. A held piece costs a hotbar slot for at most
3.5 s at a take.

## Measured: the sources

The rates each source pays and how its orbs reach the body are kept in docs/dev/survival.md "What each source pays".
The kills, before the walk to lying orbs: a zombie's 3 orbs lay 3.9 to 4.8 blocks from the feet and 1 of 3 runs picked
up 2 of 3 orbs; a skeleton's 5.3 to 6.3 off and 0 of 3 runs picked any up; a spider's orbs (killed once in 6 s) lay 4.1
off and were not picked up. After the walk: a zombie's orbs all picked up in 3 of 3 runs, a skeleton's in 2 of 3.

## Measured: the hold rule

test/e2e/mend.test.ts `MEND_PROBE=reach`: flat open ground, easy, midnight, guard off so only the reflex fights, a
diamond sword in the hotbar, no armour, the mob summoned 15 blocks off and 3 orbs 5 blocks behind the bot, n5 a side.

| Mob | How far it came in 3.5 s while charging | With holds (mendOnTheWay on) | Without holds | Damage on / off |
| --- | --- | --- | --- | --- |
| zombie | 8 to 8.5 blocks (2.3 to 2.5 a second); a baby 15 to 5 in about 2 s | 4 of 5: a hold made at 14.5 to 14.9, ended by the rule at 10.9 to 11.0 (`a zombie 11 blocks off with a clear way to me (10 path blocks)`), the zombie in strike reach 2.9 to 3.0 s later; 1 of 5 a baby: `not held for orbs: a zombie 15 blocks off with a clear way to me (14 path blocks)` | no hold | 0 / 0 in every run |
| spider | 13 blocks (3.7 to 3.8 a second) | a hold ended by the rule at 14.3 to 14.5 in 2 of 5 (strike reach 2.5 and 2.6 s later); 3 of 5 the spider walked off or waited, the hold ran out or its orbs came | no hold | 0 / 0 |
| skeleton | an arrow crosses 16 blocks in well under a second; it shoots about every 3 s, so a hold in its line would see one | 3 of 5 never held (within 16 with a line); 1 held while it was farther, ended when it came within 16 with a line (`a skeleton 16 blocks off with a line on me`); 1 held with no line to it | no hold | 3, 8, 0, 0, 0 / 7, 0, 0, 0, 0 (one arrow 3 or 4 on easy, no armour; the holds had no part in them) |

The reflex kills a zombie on easy with a diamond sword before it lands a hit, so the damage says little; what it shows
is that no hold was in the hand when a mob came within strike reach, in any run. With the rule switched off
(`MEND_FORCE=1`, a zombie 8 off, n3): the zombie came within strike reach with the elytra in the hand 3 of 3, the hand
stayed on the elytra 1.2 to 2.2 s longer, and the hold ended by its own rule (`no orb near`, `the time limit`), never
`the hand was taken`.

## Measured: before and after

test/e2e/mend.test.ts on bds-farm: a Mending elytra at 132/432 carried in main-inventory slot 20 unless said; n is runs
of the case.

| Case | Before (the tree without Mending holds) | After |
| --- | --- | --- |
| `!smelt iron 8` near a furnace (on the way) | 0 uses; the 5 or 6 points to the bar (a carried piece gets nothing, n3) | a hold at the take only: 10 to 12 uses in 13 of 15 runs, the bar 0; in 2 the hold ran its 70 ticks with 2 orbs near the furnace that never came, 8 uses and 1 point to the bar; with the walk at the job's end: 10 to 12 uses in 6 of 6, the bar 0; the held slot and slot 20 back each time |
| the same with a Mending iron chestplate worn at 140/240 | the chestplate alone mended | elytra + chestplate 10 to 12 uses in 14 runs (for example 0 + 12, 8 + 2, 12 + 0, 6 + 4, 0 + 10, 6 + 6), the bar 0; `!mend status` lists both, the chestplate `(worn)` |
| `!mend elytra 10` with 8 raw iron and 2 coal carried | no such command (the old `!mend` moved a tool to the offhand) | `mend: elytra 132 -> 140..144/432 in 1 min: smelted 8 raw_iron; stopped: no source of experience: ...` in 15 runs (138 once, before the walk at the job's end) |
| `!mend 5` with an iron pickaxe and a coal vein in the floor 3 blocks off | - | 6 ores with a swap per ore and a 6-tick hold: +4, +4 uses, 3 and 5 points to the bar (n2); 10 ores, the piece staged once, 16 ticks, the walk's own ore digs held too: +10 to +20 uses in 11 of 12 runs (0 to 7 points to the bar), 0 uses and 3 points in 1 (a run before the hold lines were logged); with the walk to an ore's orbs: +10 to +16 uses in 6 of 6, 2 to 4 points to the bar |
| `!smelt iron 8` in a walled, roofed room, 7 hostiles within 16 that cannot reach (drowned in a lake beside it, a zombie in a pit, zombies and a skeleton behind the walls), midnight, easy | the first hold rule (a radius of 16): 0 uses, 6 points to the bar | the hold rule: 12 uses, the bar 0 (`held the elytra for furnace 16 ticks (orbs near: 2; ended: no orb near): 132 -> 144/432`) |
| a zombie killed inside that room (it was summoned 1 block from the bot) | 0 uses, 5 points to the bar | 0 uses, 5 to the bar: the orbs fell on the bot and were picked up before the fight's end freed the hand (`held the elytra for orbs 6 ticks (orbs near: 0 ...)`) |
| a zombie / a skeleton killed by the reflex, the elytra carried (the watcher) | 1 of 3 / 0 of 3 runs mended (orbs 4 to 6 off, not drawn in) | with the walk to the orbs: zombie 10 uses 3 of 3, skeleton 10 uses 2 of 3 (one run's orbs lay 9.6 off, out of reach of the 8-block look) |

## Measured: every point accounted

test/e2e/mend.test.ts `MEND_PROBE=account`: flat ground, easy, a Mending elytra at 132/432 carried in main-inventory
slot 20, n10 a source unless said. Before = the hold as first merged; after = with the ore hold at the break
(decision 7).

| Source | Before | After |
| --- | --- | --- |
| `!smelt iron 8`, the furnace in the open | paid 5 or 6, all mended (56 of 56), the bar 0, 0 orbs left | 57 of 57 mended, the bar 0, 0 orbs left |
| the furnace against a wall | 54 of 54 mended, the bar 0 | 57 of 57, the bar 0 |
| the furnace in a nook one block wide (the bot cannot stand beside it) | 58 of 58 mended, the bar 0 | 58 of 58, the bar 0 |
| the bot 3 blocks from the furnace when the take is made | 58 of 58 mended, the bar 0 | 54 of 55, the bar 1: one orb lay 3.7 s 3 off the bot and was picked up as the walk's hold was being made |
| the same smelt with a damaged Mending iron chestplate worn (n5) | 28 points: the elytra 12 (0 to 6 a run), the chestplate the rest (1 / 4, 6 / 0, 3 / 3, 0 / 6, 2 / 3), the bar 0 | the same split; the hold's line names the worn share |
| `!mend 5` on 10 lapis ores beside the bot, an iron pickaxe | paid 369 (34 to 43 a run), mended 284, the bar 85 (23 %): 52 picked up within 0.1 s of a break while the hold was being made, 27 after a hold ended, 6 before one began (the walk's own ore digs, whose holds began 0.25 to 0.57 s after the break) | paid 371, mended 318, the bar 53 (14 %; 0 to 15 a run): 46 within 0.1 s of a break, 4 after, 3 before; the lapis dropped as before (55 to 81 carried after 10 ores) |
| a zombie killed by the reflex, the watcher's hold | paid 57 (one run 2 kills), all mended, the bar 0 | 50 of 50, the bar 0 |

The hand change sent in the break's own batch instead of the next tick: 56 of 357 points to the bar (n10), no better.
On the Realm a smelt with a damaged Mending piece worn showed `orbs near: 2; 178 -> 184` (3 of 6 points): the worn
piece took the other half.

## Measured: the post

The gauntlet's idle night (test/e2e/gaunt-mobs.test.ts `MOBS_NIGHT=1 MOBS_NIGHT_MEND=post|watch`, bds-gaunt): flat open
ground, easy, natural spawning and the daylight cycle on from dusk to dawn, about 550 s; guard on, radius 16, home where
the bot stands; a Mending elytra at 132/432 carried in slot 20; `post`: `mendPost` on and `!mend elytra 15` typed at
dusk; `watch`: no command, the watcher only; the post with its first, 8-block bound.

| Kit | n nights | Uses over the night | Of these in the `!mend` job | Kills | Damage a night | Lowest health | Deaths |
| --- | --- | --- | --- | --- | --- | --- | --- |
| live (netherite, a netherite sword, a shield), post | 5 | 8, 26, 54, 56, 44 (about 245 an hour of night) | 8, 26, 10, 46, 36 (the post ended at the home bound in 3) | 14, 12, 11, 16, 25 | 0, 0.7, 3.1, 0.7, 0.9 | 17.9 | 0 |
| iron (the iron set, an iron sword, a shield), post | 5 | 62, 20, 12, 26, 32 (about 200 an hour) | 30, 10, 12, 12, 10 (the home bound in 4) | 19, 5, 6, 13, 12 | 0, 0, 6.6, 0, 6.3 | 16.2 | 0 |
| live, watch (no `!mend`) | 3 | 56, 30, 38 (about 270 an hour) | - | 15, 8, 12 | 0, 0, 2.4 | 17.6 | 0 |

Live: 37.6 uses a night at the post, 41.3 without. A kill's points mended: about 94 of 390 points of 78 kills (live,
post); 62 of 175 (watch). 0 deaths in 13 nights, at most 6.6 damage a night.

## Measured: the walk to lying orbs

test/e2e/mend.test.ts `MEND_PROBE=walk`: midnight, easy, a walled and roofed room 13 x 5 inside, drowned in a lake
beside it, a zombie in a pit, zombies and a skeleton behind the walls, 6 or 7 hostiles within 16; 3 orbs summoned 5
blocks from the bot; n10 a cell.

| Room | Strict (no walk with a hostile within 16) | The walk rule |
| --- | --- | --- |
| shut | 0 of 10 walks; 2.9 uses a run (the orbs that drifted in by themselves); damage 0 | 10 of 10 walks; 5.8 uses a run (4 to 6); damage 0 |
| a doorway in the far wall, a zombie 12 off outside it | 0 of 10 walks; damage 0 | 0 of 10 walks (refused 10 of 10, each by a mob with a way in: a zombie or a drowned at 21 to 25 path blocks); damage 0 |

In the open room the mobs came in through the doorway and the reflex fought them; the holds for those kills' orbs were
ended by the hold rule as each mob came near (`ended: a hostile (a zombie 9 blocks off with a clear way to me (9 path
blocks))`), and no damage was taken in 20 runs.

## Measured: Nether quartz

test/e2e/nether-quartz.test.ts `NETHER_PROBE=quartz`, bds-nether: a default generated world, 10 sites 160 blocks apart
on a line through the Nether, the first standable cell near y 64 at each standing in for a portal's arrival; mob
spawning off.

| What | Value |
| --- | --- |
| quartz ores within 32 of the site | 651, 134, 950, 995, 91, 60, 161, 287, 516, 0 (median about 220; the tenth site's 0 is not explained: a valley without quartz or a count that failed) |
| within 16 | 96, 3, 139, 184, 0, 11, 0, 11, 94, 0 |
| the nearest | 4.7 to 23.5 blocks (median about 10) |
| with a face open to air in the bot's model | 2 to 58 a site: most quartz is inside the netherrack, found by the miner's digging, not seen from the site |
| `!mine quartz_ore 5`, an iron pickaxe (the first 3 sites) | 5 of 5 in 38, 111 and 15 s; 15, 18 and 18 points (3 to 3.6 an ore); damage 0; ended 0 to 8 blocks from the site |

A site with quartz near pays 30 to 36 uses in 15 to 111 s of mining: about 1 200 to 8 600 uses an hour while it lasts,
against about 500 an hour for raw iron on one furnace and about 1 000 to 2 800 for an Overworld coal vein. A whole
elytra (432 uses) is about 60 to 70 ores: 3 to 23 minutes of mining (3 to 22 s an ore), two portal crossings of about
7 s each and the walks to and from the portals, at a site with quartz within 16 (6 of 10 sites). The stays with mobs
that followed: decision 0041 "Measured: stays with mobs".

## Measured: where a night's kill points go

Track K12, bds-gaunt: gaunt-mobs `MOBS_NIGHT=1 MOBS_NIGHT_MEND=watch` with test/e2e/mend-night.ts counting every orb,
natural spawns dusk to dawn (about 580 s), guard 16 round home, the live kit; a Mending elytra at 132/432 carried.
Arm "elytra": no other damaged Mending piece. Arm "armour": the helmet and the leggings damaged Mending, the
chestplate and the boots full Mending, the sword Mending. 3 nights an arm before (the base's rules) and after. Points
are experience points (1 point = 2 uses); orbs not picked up are priced at the points a picked-up orb gave.

| Arm | Kills | Points picked up | Not picked up | A kill: elytra / bar / other pieces / lost | Damage (nights) | Lowest | Deaths |
| --- | --- | --- | --- | --- | --- | --- | --- |
| elytra, before | 47 | 153: elytra 92, bar 61 (fights 24, walks 17, idle 20) | 16 orbs, about 26 | 1.96 / 1.30 / 0 / 0.55 | 1.9, 1.1, 4.4 | 17.5 | 0 |
| elytra, after | 66 | 251: elytra 180, bar 71 (fights 23, walks 10, idle 33, the elytra held 5) | 18 orbs, about 32 | 2.73 / 1.08 / 0 / 0.48 | 2.5, 1.9, 1.5 | 18.1 | 0 |
| armour, before | 32 | 110: elytra 28, helmet 26, leggings 39, sword 9, bar 6, the rest 3 | 30 orbs, about 52 | 0.88 / 0.19 / 2.38 / 1.64 | 0, 4.1, 2.8 | 15.9 | 0 |
| armour, after | 39 | 144: elytra 25, helmet 36, leggings 42, sword 19, bar 14, the rest 8 | 25 orbs, about 43 | 0.64 / 0.36 / 2.69 / 1.10 | 0, 7.1, 3.6 | 13.9 | 0 |

Why orbs were not picked up (orbs; before -> after): never within 8 of the bot while its hand was free 27 -> 20,
held for but not reached 17 -> 20, within 8 with the hand free and no hold 2 -> 3. Full Mending pieces took nothing
(a picked-up orb gave 1.61 to 1.76 points in either arm, so none went unseen into a full piece); carried pieces took
nothing. With the two damaged
worn pieces the elytra took 23 to 40 of each 100 points picked up while it was held: the rest mended the armour.

Safety: 0 deaths in 12 nights; HP lost per kill 0.18 before (14.3 over 79 kills), 0.16 after (16.6 over 105); the
7.1 night was a zombie's hit and 3 ticks of fire (a burning zombie at dawn), during a guard fight. `fightOrbs` moves
the bot only under the walk rule and holds only under the hold rule, so it ships on.

The owner's choice that is left: the worn pieces' share. With k damaged Mending pieces worn, a held elytra gets about
1 in k + 1 of each orb (the armour arm's elytra 0.64 to 0.88 points a kill against 2.73 alone). Taking damaged armour
off at night would give the elytra the rest at the cost of the armour on a night of fights; keeping the armour full by
day (the chore mends worn pieces too) gives the same without it. Neither is done here.

## Measured: the chore

test/e2e/mend.test.ts, bds-farm, by day: 8 raw iron in a chest at home, 2 coal carried, a furnace where the cooker
looks, the elytra at 132/432 in slot 20; `autoMend` on: `mend chore: mend: elytra 132 -> 144/432 in 1 min: smelted 8
raw_iron from the chests at home; stopped: no source of experience: ...`, +12 uses, and `!mend status` says `autoMend
on; 8 of 32 items this hour` (3 of 3 runs, 10 to 12 uses each).

## Measured: the sources the chore chooses from

Track XP1, test/e2e/xp-sources.test.ts on bds-farm (flat, peaceful), the bot by a 7 x 7 pool 3 deep:

- Fishing (`XP_PROBE=fish`, 18 catches): a plain rod bit after 17 to 32 s (24 on average, n3), Lure III after 2.4 to
  17 s (8 to 11 on average, n15); a catch paid 0 to 5 points (3.3 on average) as 1 to 3 orbs spawned at the body,
  picked up 0.03 to 2.3 s later. A worn Mending elytra took all 18 points of 5 catches (36 uses); the elytra brought
  into the hand the tick after the reel took 15 of 18 (30 uses, 3 to the bar). The rod lost one use a catch.
- The chore by itself (`XP_PROBE=chore`): home by the pool, a Mending elytra at 132/432 carried, a rod with Lure III
  carried, no raw metal and no furnace. Before Track XP1 the chore found no source and never started. The first build
  started fishing 0.5 s after `autoMend` went on but mended 10 uses in 6 minutes: after each reel the server's
  `player_hotbar` packet (the rod's slot, `select_slot` true) moved the model's selection back to the rod under the
  hold (`no hold of the elytra for fish: the hand was taken (hotbar slot 2: fishing_rod) at once`), the model and the
  server then disagreed on the hand and the casts stalled. With the rod announced before every cast and the hold
  selecting the piece again after a server's packet: 132 -> 392/432 in 8.1 minutes (48 catches in two steps of 24,
  +124 and +118 uses at the steps' ends; 260 uses, 130 points, 16 points to the bar; 3 of 53 holds mended nothing),
  about 1 900 uses an hour; the whole need of 300 uses in about 9 to 10 minutes.
- Breeding (`XP_PROBE=breed`, `!breed cow 1`, n3): 2 to 5 points a pair as 2 or 3 orbs 3.7 to 4.5 blocks from the
  feet, picked up 3 to 4.9 s later; 12.3 s a pair, the wheat and a pair ready to breed (once in 5 minutes) needed.
- Trading (`XP_PROBE=trade`): not measured. With the summoned farmer's trades read (`trades: read 1 of 1 villager
  near me`), `!trade` found no villager buying wheat or potatoes (2 runs), so no trade ran; the probe stays for the
  next track (a villager whose trades are read after it took its profession).

## Measured: the walk home after a fight

test/e2e/mend.test.ts, bds-farm, by night on easy, home set, a damaged Mending elytra carried, 4 runs a way
(`MEND_HOME_WAY`). `late` forces the live order: guard off, the bot 7 blocks from home, a zombie 4 off killed by the
reflex, the walk home started 600 ms into the watcher's hold (its walk to the orbs comes at tick 20, as on the Realm
0.9 s after the walk home began). Base source: 1 of 4 home within 45 s; three times the walk home was cut by the walk to
the orbs and the bot stood 10 to 12 blocks from home with nothing running, as on the Realm. Now: 4 of 4, 8.9 to 10.5 s
after the kill (`mend: the orbs of the fight first, then home`), +10 uses each. `guard` (the guard fights a zombie
summoned 12 off home and walks home): base 6 of 6 (5.5 to 9.0 s; the walk home starts before the hold there), now 4 of
4 (8.3 to 10.9 s). With the walk home started at once (no delay) the base went home 4 of 4 too: the walk left the
orbs behind before the hold walked.

## Open points

- Several furnaces at once: the cooker uses one furnace a batch; a raw-iron smelt pays about 500 uses an hour on one
  furnace, the bot standing by it.
- The offhand: the server refuses an elytra there, and a Mending shield in the offhand is mended where it is; no other
  piece is moved into the offhand (the shield goes back only into an empty one).
- A night's losses (counted since Track K12, "Measured: where a night's kill points go"): the bar still takes about
  1.1 points a kill with the elytra alone, in fights (the sword is in the hand: 23 of 71) and idle (33 of 71: orbs
  that reached the bot between holds, 10 of them with a hostile able to reach); a tenth to a fifth of the orbs are held
  for and not reached (the walk rule) or never come near the free hand.
- The chore was not measured on a real home over a day (how often it starts, what it takes from the chests), nor with
  a furnace the owner keeps for other things.
- A `!mend` quartz trip to the Nether: not built; what it would need is in decision 0041 "Open points: a Nether trip
  for experience".

## Addendum (2026-12-09): another's furnace is no source (Track RF11)

Point 13 (Track RF8) left another's furnace output as the job's last source and the owner's choice open. Decided: a
furnace the bot did not fill is never opened by `!mend` or the mend chore; the job's furnace source is the bot's own
furnace only (the one a smelt of its left its input in). With no other source the job ends saying what it needs.
Measured: unit rf11.test.ts W3 and rf8.test.ts W8 (fail on the base source).

## Addendum (2026-12-09): mending first, the part and the walk (Track XP2)

Point 22 weighed mending first only against walking the whole trip, and ran the mend silently as a readiness step.
Since Track FR5 a trip the elytra does not cover flies the part it covers and walks the rest, which is often faster
than either. Decided:

1. **The fastest of three.** The trip's flight decision (chat/commands-fly.ts `coverShort`, the hook decision 0097
   point 24 left) prices flying the part and walking the rest (the part decided: its takeoff, flight and walks), mending
   first at the best source near the start and flying the whole trip, and walking it all (tasks/xp-plan.ts
   `tripPlan`). The mend wins only when it saves `XP_TRIP_SAVE_S` (30 s) on the better of the other two and its source
   holds the whole need. No new setting: `autoMend` turns it on and off, `mendTrips` keeps its meaning (the risky
   sources).
2. **Near the start only.** A trip mends at a source that pays within `XP_TRIP_NEAR` (64) blocks of the body; water
   far from home is a risky source (`mendTrips`). A trip that starts far from any source is flown in part or walked.
3. **Said up front, one trip.** The choice is said as the trip's first line with the times (`mending the elytra first
   (about 4 min of fishing for 96 uses), then flying the 3000 blocks: about 6 min against 9 min flying 1147 and walking
   the rest`). The mend is a step of the trip (`TripMendProcess`): it owns the body, survival pre-empts it and it goes
   on, and one stop ends the mend and the trip. The readiness's `mend` step no longer mends by itself. The mend is
   sized to the uses the whole flight will ask for at its takeoff (its cruise and a held goal counted), not to the
   first ask's: mended to the first, the takeoff asked 27 uses more and the trip flew a part.
4. **Who may.** `!goto` and `!fly` (a trip's own start); never the trips home (after a respawn the bot may be in
   danger) nor `!come`, nor a `!fly` to a player. `!fly` goes ahead instead of `(walk: !goto)` when mending first wins.

Measured: unit xp2.test.ts (9 cases) and fly.test.ts "Track XP2" (6 cases); on the base source 15 of them fail (the
guard that the trips home never mend passes on both). xp1.test.ts's trip case now takes the part where it took the mend
(the 400 blocks the elytra covers flown first beat a smelt of 10 minutes). The e2e: test/e2e/xp-sources.test.ts
`XP_PROBE=trip` on bds-farm (see the track's commit for the runs).

## Addendum (2026-12-09): a trip takes the body from the watcher (Track FR7)

On the Realm the watcher's hold and its walk to orbs ran on into a `!fly` takeoff. Decided: the body is the trip's
from its first step (`ProcessManager.own`, decision of Track RF11) or a user process's from its start; either ends a
watcher hold at its next tick and stops the walk to the orbs at the walk's next step, and the hand is not free for a
new hold while a trip owns it. Rules: [../dev/survival.md](../dev/survival.md) "A trip takes the body from the hold".
Measured: unit fr7.test.ts W2 (fails on the base source).

## Addendum (2026-12-09): the chore's hostiles, its smelt, the rod's Lure (Track RF12)

1. **Hostiles.** Point 16's strict rule for the chore (any hostile within 16) kept it off by day while 4 drowned swam in
   the water by home, saying nothing. Decided: the chore is kept off by a hostile within 16 that can reach the bot or
   hurt it from where it is, by the hold rule's tests (a hit, strike reach, a lit creeper, a shooter or a flyer with a
   line of sight, a walker with a path of at most 32 blocks; a drowned with a trident counts by its line), and says why
   once a state (log, `!mend status`). A walker whose probe has not answered keeps it from starting until it does.
   The steps that stand at their source (fishing, the ore) stop by the same rule, for the chore and `!mend` alike.
2. **The smelt goes.** The chore's smelt fills the furnace and leaves; the output is its first source once ready (within
   20 s), another source runs meanwhile, and the chore asks again when it is ready. A trip's mend still waits there.
3. **The rod's Lure.** A rod at home is priced by its Lure as the chest memory read it; the rod fished with and the one
   the unload keeps are the most Lure first.

Measured: unit rf12.test.ts F2, W3, W4 (fail on the base source). Details in [../dev/survival.md](../dev/survival.md)
"The mend chore" and "Fishing for experience".

## Addendum (2026-12-10): the survival steps hold the body, the chore's area (Track M15)

1. **The survival steps.** On the Realm the watcher held the elytra between a shell's take-down digs and walked the body
   out of a dug-in shell to its orbs. Decided: a step of the flight or the shell (decision 0079 point 82) takes the body
   from the watcher as a trip does (`taken`, `handFree`).
2. **The chore's area.** The chore ran only within 16 of home; the bot idles by the home's containers where the chest
   scan ends (21.5 off on the Realm) and the chore never started there, silently. Decided: the chore's reach is the
   home's area: within 16 of home or within 6 of one of the home's containers (`outOfHomeArea`); out of it it says why
   once a state (log, `!mend status`).

Measured: unit m15.test.ts F1, F5 (fail on the base source). Details in [../dev/survival.md](../dev/survival.md)
"A trip takes the body from the hold" and "The mend chore".

## Addendum (2026-12-10): danger, the furnace's output, Lure's rate (Track FR8)

1. **A typed `!fly home` may mend first**; the trips home the bot makes by itself never do (point of Track XP2), and no
   trip mends first in danger: a fight on, a hostile within 16 blocks, or health under 10.
2. **The bot's own furnace output is a trip's offer**: the input the smelting chore left, its `SMELT_XP`, ready or due,
   priced with its wait. Before, a trip's mend weighed only the chore's sources (`mendOffers`): the chore's own smelt,
   which pays 32 raw iron's 22 points at once on the take (+44 uses on the Realm), was no offer of a trip.
3. **Fishing is priced at the measured rate**: Lure III a catch every 9 s (about 19 points a minute; measured 16 to 21
   on bds-farm and the Realm), Lure I and II between it and the plain rod's 27 s.

Measured: unit fr8.test.ts W10, W11 and skills/fly-fr8.test.ts W9 (fail on the base source). Details in
[../dev/flight-kit.md](../dev/flight-kit.md) "Mending first" and [../dev/survival.md](../dev/survival.md).

## Addendum (2026-12-13): the throwaway blocks are no source (Track RF16)

A typed `!mend` on a Realm took `!smelt cobblestone 11`: the bot's own cobblestone, carried beside 16 dirt with
`throwawayMin` 16, for 1.1 points. Decided: a smelt for experience takes of each throwaway kind (cobblestone, dirt,
cobbled deepslate, netherrack) only what is over `throwawayMin`, kind by kind (the kinds do not stand in for each other
everywhere: cobblestone takes a creeper's blast, dirt does not). The chests at home are not the bot's stock and stay a
source as before.

Measured: unit rf16.test.ts (fails on the base source). Details in [../dev/survival.md](../dev/survival.md)
"`!mend`: the job and its sources".

## Addendum (2026-12-13): the choice said, each use counted once, a smelt that pays as it goes (Track RF17)

Realm check 17: a plain `!mend` went to the Nether with no word of why; the ledger said `pickaxe +358` and `+547` for
real changes of 226 and 340; a typed `!mend` stood 581 s by a furnace for 58 raw copper and took 46 ingots out.

1. **The choice in one log line.** Each step logs what it chose, for how many points, why (its own furnace first, the
   fastest offer, the first at hand in the typed order, the planner's choice) and the other offers with their rates.
   The chat stays as terse as before; the panel has no mend offers to show it in.
2. **The ledger's mending is gross; the wear is said beside it.** The counted mending was right (the quartz's points
   matched it); the pieces' own wear meanwhile was the gap. A piece both mended and worn is said as its change with
   both parts, `+226 uses (358 mended, 132 worn)`.
3. **A smelt pays as it goes.** The output is taken every minute while input is left, all of it (more than one stack
   if needed), and a step ends once the pieces have what the job wanted. No one-minute bound was ever decided: a step
   fits the job's bound (15 minutes by default) and is at most 12 minutes.

Measured: unit rf17.test.ts (F3, F4, F5 fail on the base source). Details in [../dev/survival.md](../dev/survival.md)
"`!mend`: the job and its sources" and "Where the points went: the ledger".

## Addendum (2026-12-13): the end line's pieces, one count for a trip, the furnace's leftovers (Track RF18)

Realm check 18: with two netherite pickaxes the end line read the full one (`1531 -> 2031/2031`); a Nether trip said
`+179 uses` (its piece's) where the job said `+204 uses` (every piece's); a smelt cut short by a lost connection took 83
of 88 ingots and said nothing of the rest.

1. **Each piece paired with itself.** By name, never across differing enchantments, prior work or given name, the
   nearest in uses first, then the same place.
2. **One count for a trip.** The trip's line and the job's step line both say every Mending piece's uses, the piece
   first, from the trip's own count.
3. **What a smelt leaves is said and kept.** The furnace's last seen input and output are logged and kept as the bot's
   own furnace output, which the next `!mend` takes first; a furnace window gone mid-smelt ends it `interrupted`.

Measured: unit rf18.test.ts (F3, F4, F5 fail on the base source). Details in [../dev/survival.md](../dev/survival.md)
"`!mend`: the job and its sources".

## Addendum (2026-12-13): a typed `!mend` and the chore's trip, `!mend stop`, sources not worth the time (Track RF19)

Realm check 19: the chore started a trip to the Nether; a typed `!mend` 11 s later said `a trip to the Nether runs
already`, counted it +0, and its smelt's walk cut the trip short with the elytra parked at home; 8 s after `!mend stop`
the chore started a trip again; a typed `!mend` smelted cobblestone at 0.6 points a minute, which its own offers called
not worth the time.

1. **A typed job adopts the trip under way.** It waits for it as its first step, counts it, and takes the body for
   nothing else meanwhile.
2. **`!mend stop` holds the chore off** for 10 minutes or until the next typed `!mend`, and says so in its one line.
3. **A typed job takes no source under the worth rate** (`XP_WORTH_PPM`) unless nothing else is left and the player
   named the piece; it says which source it passed over, or why it took it.

Measured: unit rf19.test.ts (F2, F3 fail on the base source). Details in [../dev/survival.md](../dev/survival.md)
"`!mend`: the job and its sources" and "The mend chore".

## Addendum (2026-12-14): a blast furnace or smoker smelts at its own rate (Track SB1)

The offers priced every smelt at a furnace's 6 items a minute. With a blast furnace where the cooker looks, a smelt of
raw metal or ore runs at 12 (raw iron 8.4 points a minute, not 4.2), and with a smoker a cook at 12 (4.2, not 2.1)
(`MendSourceState.fast`, `mendItemMs`). A typed `!mend`'s step is fitted to its bound at that rate too (`!mend elytra
1` puts 9 raw iron in, not 4). Measured: the offer for 32 raw iron with the bot's own cookers read on bds-home, 4.2
before, 8.4 after; unit sb1.test.ts. Details in [../dev/survival.md](../dev/survival.md) "The offers".

## Addendum (2026-12-14): no rate from the owner's machine (Track SB2)

The offers' fast rates (`MendSourceState.fast`, Track SB1) came from any blast furnace or smoker where the cooker looks,
so a hopper-fed blast furnace (the owner's automatic smelter) priced every raw iron smelt at 8.4 points a minute and
sent the chore's smelt into it. A cooker that is part of a machine is no cooker now (decision 0099, addendum SB2): the
rates, the chore and a typed `!mend` never count or use it. Measured on bds-home: with only a hopper-fed blast furnace
by home the fast cookers read `ores: true` before, `ores: false` after.
