# 0079: Never die to common mobs (Track M1)

Date: 2026-11-09. Status: accepted. Builds on [0018](0018-survival-policy.md) (flee v2, the duel rule) and the guard and fight
rules of [../pve.md](../pve.md) (waves 7 to 9). Details, measurements and the gauntlet tables: [../pve.md](../pve.md) "Never die
to common mobs (Track M1)".

## Context

The bot must not die to the common mobs: zombies and their kinds, skeletons and strays, creepers, spiders, phantoms, drowned,
witches, endermen that attacked, pillagers, slimes (not the warden), bare-handed as well as in its kit. Before this track the
guard fought only what it had chosen as a target, with the fight's own reach of 3.0 and its turning and walking; a mob it had not
chosen could hit the bot for free, and a task (a goto, a mining job, eating) had no defence at all unless guard broke it off.

The gauntlet (`test/e2e/gaunt-mobs.test.ts`, 31 cells a kit) measured it first: bare-handed on bds-gaunt the bot died in 10 of
31 cells (a single baby zombie, drowned, stray, witch, enderman or pillager; 4 zombies, 4 skeletons, 4 creepers, the mixed 8).
With the live kit (netherite, a sword, a shield, food) on bds-pve it died in none, but took 18 health from 4 zombies and 32 from
the mixed 8 in a minute.

The six `death.attack.player` deaths in the Realm log were attacks by a player (the damage sizes and the rhythm fit no mob, and
the bot's attacker guess skipped players); they are not a mob problem and this track does not touch them.

## Measured on the server (bds-pve, BDS 1.26.60)

- An attack lands up to 6.2 from the eye to the target's box (6.9 feet to feet), and misses at 6.7. The way the bot faces does
  not matter (hits at 0, 90 and 180 degrees, also walking away).
- A mob takes damage once in 10 ticks (hurt time): 4 of 40 every-tick attacks land. Three mobs can be hit in the same tick.
- Knockback goes along the line from the bot to the mob, not the way the bot looks: 1.65 blocks in 20 ticks with a fist, 1.62
  with an iron sword, 2.54 with Knockback I, 4.5 with Knockback II, 2.2 sprinting with a fist, 6.3 sprinting with Knockback II;
  by mob, 1.15 (spiders) to 1.69 (slime).
- A zombie hits from 1.2 to 1.7 feet to feet. A creeper's fuse lights at 3.0 to 3.15; fist hits from 3.9 do not keep it off.
- A shield (sneaking) blocks from the front and the side (0 to 90 degrees), not from behind.
- A falling hit does 1.5 times the damage. An attack while eating lands and does not stop the bite.
- One free zombie against a bot standing still with fist strikes from 3.0 to 3.9: 16 to 23 strikes and no hit taken in 20 s
  (the knockback keeps it out of its own reach).

## Decisions

1. **The reflex** (`skills/combat/reflex.ts`, setting `mobReflex`, on in round 1, off in round 2: decision 15, on again: decision 26): every tick, before the step, up to 3 hostiles in reach
   (3.9 eye to box, line of sight, their hurt time over, each not struck by us in the last 10 ticks) get a strike, without
   turning the body or touching the keys (the server does not need the bot to face them). Order: a lit creeper, a mob that hit
   the bot in the last 2 s, then the soonest to reach the bot ((distance - its reach) / its speed). It runs under every task
   (walking, mining, eating, building) and under guard's own fight, and not in flight.
2. **Never a friend**: never a player, a passive mob, an iron or snow golem, a villager, a wandering trader, an allay, the
   warden, the creaking, the dragon or the wither. A neutral mob (enderman, piglin, wolf, bee, llama, polar bear, ...) only
   when the server says it targets the bot and the hit guess blamed it for a hit within 10 s.
3. **The health rule, in order** (`pveFloor` in tasks/pve.ts): fight on (no danger, or a duel worth it); eat when every mob is 8
   or more away; back off (the flight on foot, the reflex striking behind it); when running failed (caught or cornered within
   20 s) or the health is 4 or less with a melee mob within 3, or 8 or less with a hit taken in the last 3 s: the elytra flee, then the seal-in,
   then defend in place. Each of the elytra flee and the seal-in is tried at most once in 30 s.
4. **Archers alone are closed in on** (up to 2 skeletons, strays, bogged or pillagers): the duel rule takes them (it gives up
   after 8 health lost in 6 s, against 4 for a melee mob, with health for 2 more arrows). Running from them in the open kept
   the bot in their range. With no blade in the hotbar: **no bite in a ranged mob's range** (the eat floor needs every mob 8
   away and no ranged mob within 16) and **a witch** within 16 starts a flight below 14 health (its harming potion is 6 at
   once, on top of its poison). With a blade both stay as before: in the kit a bite is worth an arrow, and the fight is
   better than a run through a crowd.
5. **The elytra flee** (setting `fleeFly`, off): `!fly home` as the first owner, through the chat command, only with an owner,
   a home and the flight kit ready (`skills/fly/kit.ts readKit`, `kitReady`). Nothing in the flight code changed.
6. **The seal-in** (`skills/survival/seal.ts`, setting `sealIn`, off): the four cells round the feet, the four round the head,
   the one over it, throwaway blocks only (never one that falls, burns, is worth keeping or does something), the side facing
   the nearest mob first; then eat and wait until 18 health (5 min at most), then open the side away from the mobs. Without
   the blocks, on dirt or grass, the dig-in: 3 cells straight down (dirt-like, solid walls and floor, no cave, no liquid), the
   first one roofed with the dirt it gave; it opens through the roof.
7. **Counts an owner can read**: the PvE status (`!status`, the panel) and the metrics: `pve.reflex.hits`, `pve.reflex.kills`,
   `pve.taken.<type>`, `pve.floor.<floor>`; one `[pve]` line per decision (`reflex: zombie #12 in reach (2.8): striking`,
   `floor: seal in (...)`).
8. **`!test mobs`** (skills/test/mobs.ts) runs the gauntlet's sets on the Realm under testMode: 150 blocks from home at least,
   its mobs under one name tag, removed at the end and on `!test stop` (only that tag).

## Round 2 (2026-11-10)

Measured on bds-gaunt (BDS 1.26.60, `pve-rules.test.ts` case `strike`, `gaunt-probe.test.ts`; the tables in
[../pve.md](../pve.md)): a strike with the shield up lowers it for 13 to 16 ticks; a witch throws from 8 (not 12) once every
61 ticks, harming 6 through any armour, poison down to 1 health; a skeleton aims where the bot is when it lets go, so running
across its line at sprint takes 2 hits in 13 arrows against 7 in 9 standing; a 2-high block or a 2-deep hole stops both. In
the died round-1 and round-2 runs 0 of 5 arrows landed within 16 ticks of a reflex strike: the reflex's deaths were the witch.

9. **The reflex keeps the shield**: with the shield up it strikes only a lit creeper within 4.5 or a melee mob 2 ticks from the
   bot outside the shield's 90 degrees; never an archer or a witch (`worthTheShield`).
10. **The idle shield**: with `mobReflex` on and nothing running, a shield in hand and an archer's shot due or an arrow coming,
    the body faces it sneaking (two live-kit `mixed-8` deaths stood at 1 health with the shield down under a skeleton).
11. **The witch first, with a blade**: within 12 and in sight, at 8 health or more, at any health within 8 (her throw range)
    or for 2 s after her throw (her next is 61 ticks off), the way to her clear of other melee mobs: guard's first target, and
    no flight from her; fought with the approach also when guard defends in place, and not ignored after an out-of-range fight.
    Running from her does not work: she follows and throws across the run.
12. **The dodge, without a blade** (`skills/combat/dodge.ts`, setting `mobDodge`, off): across the shooters' line at sprint,
    drifting out of their range, turning only with nothing in the air, every step on a known safe cell, else the ordinary
    flight. It ships off: it is steered by hand on the bot's own map and has run on flat test ground only.
13. **The seal closes**: the dig-in's centring walks rather than sneaks when the body is to fall into the hole, 3 tries, the
    next digs under the feet where they are. The surface shell centres the body first, puts a support beside the roof in the
    open (the roof has no face to go against otherwise: it was open in every round-2 run before), gives open cells a second
    pass and an open shell one more build. With `sealIn` on, 3 shooters in sight and the shell possible, the seal comes at 14
    health instead of 8. Out only at full health and with the mobs gone or at day.
14. **The potion side step** (with the reflex): a potion within 12 whose level motion points at the bot gets a 12-tick sprint
    at right angles to it on safe cells, with no walk and no process but guard (it overrides a guard fight's steering for those
    ticks). The reflex killing the melee mobs in place left the bot standing still under her throws.

15. **The reflex ships off.** The bar for it on: the live kit's deaths and damage in `mixed-8` and every other live-kit cell
    not worse than the base code at the same number of runs. Final code, `mixed-8`: on, live 0 deaths in 10, damage 23.8
    (base 3 in 10, 18.0); Knockback II 1 in 5, 17.7 (base 0 in 5, 15.6). Off: live 1 in 10, 25.4; Knockback II 0 in 5, 19.8.
    Not met, so off. The idle shield and the potion side step come with it (both need `mobReflex`). The damage is the witch's
    poison (down to 1 health in 9 of 10 runs either way); the deaths with it on were her harming at low health, the one with it
    off a zombie on a bot running at 1 health. The owner decides whether a bare-handed bot gets it on.
16. **Guard collects drops only with no other hostile within 16** (the collect walk stood 10 s by a witch and a spider).

## Addendum: Track M2 (2026-11-10)

The numbers are in [../pve.md](../pve.md) "Track M2". 30 runs a side of `mixed-8` for the live kit and for bare hands with
`mobDodge` on, the whole gauntlet 3 times each way, idle nights, the dodge on built ground (bds-pve and bds-gaunt).

17. **Eat before the sprint is lost**: the survival kit's bite while walking or fleeing comes at food 10 (6 before), and the
    flee eats from 10 (`EAT_BEFORE_SPRINT_LOST`, `FOOD_SPRINT_EAT`). Below 7 the body cannot sprint and 3 zombies keep up
    (round 2's `act-eat` death).
18. **With the reflex on the witch's way need not be clear**: the melee mobs on it are struck in passing. With the rule the
    reflex killed the ring at home while she threw at a still body (potions within 4 of the bot 54 of 62 against 26 of 72 with
    it off, her damage 20.5 against 14.9 a run); without it she throws 42 in 30 runs against 72.
19. **No potion side step while guard fights a witch**: the step turned the body away from her for 12 ticks; it does not get
    out of a splash's 4 blocks either way.
20. **A target the bot walks after is not stalled**: the combat watchdog's "no progress in 60 ticks" also resets when the body
    has moved 1.5 blocks (`STALL_MOVE`), out of reach only and for at most 300 ticks after the last real progress
    (`STALL_WALK_TICKS`; in reach the strikes without a hit stay the measure). On a slope or a ledge the reach measured from
    the eye kept its distance while the bot walked round to her and the witch was written off as unreachable while she could
    still throw. Without the bounds a fight on a zombie the blade could not finish walked on to its 600-tick timeout
    (`pve-combat` flank, 1 of 20 runs).
21. **A first target (the witch) is looked for 10 up or down** (`FIRST_MAX_DY`, other mobs 6), and an "unreachable" note on
    her is tried again after 3 s (`FIRST_RETRY_MS`), not held for the note's whole life.
22. **The elytra flee hands the body over**: for up to 6 s after `!fly home` is sent (`FLY_HANDOVER_MS`), while a `fly` process
    runs, the flee and guard do not want the body. Before it the takeoff was accepted and taken back the next tick (4 of 4
    deaths in a pen).
23. **Hold the ground with the reflex**: at low health with the reflex on, up to 3 melee mobs within 8 (`HOLD_MAX`), no creeper
    within the flee's range, no archer or witch in sight within 16 and fewer than 2 melee hits in 3 s, the bot stands and
    strikes instead of running (a run at low health was what the melee mobs killed).
24. **The dodge keeps off edges**: when the cell 1.3 behind the line out (`EDGE_MARGIN`) is not known safe it drifts back in,
    and when straight out is not clear it runs along the line across the shot before it gives up. Not enough on a cliff: an
    arrow's knockback still put the body over in 1 of 3 runs and the flight's run away (nav, its last level takes hurting
    falls) in the others. `mobDodge` stays off.
25. **`!test mobs` asks the server first**: `/gamerule keepinventory` and `/gamerule mobgriefing`, both said in the first line
    with the ground of the ring 7 out (16 points: level, standable within 8 levels, or not). It refuses with keepInventory off
    or unanswered, a creeper set while mobGriefing is on unless the command says `force`, and a ring mostly not standable or a
    slope.
26. **The reflex is on by default again.** The bar (deaths and damage over 30 runs a side of `mixed-8` not higher with it on,
    in the live kit and bare, and no friendly fire) is met on the final code: live 0 deaths in 30, damage 17.0 a run, against
    4 and 22.0 off; bare with `mobDodge` on 0 and 1.5 against 17 and 22.0. The whole gauntlet 3 times each way: live 0 of 99 both
    ways, damage 130 against 193; bare with `mobDodge` on 2 of 99 against 8, 371 against 832. No friendly hit in those 318
    runs, in the friendly-fire case (`pve-m1`) or in 3 live nights; one bare night counted 3 hits on something outside the
    harness's hostile list, its type not recorded (the night line names them now; 5 nights since have none). The idle shield
    and the potion side step come with it.
27. **`mobDodge`, `sealIn` and `fleeFly` stay off**: the dodge still falls off a cliff on real ground (decision 24), the bare
    nights still die (to a witch's poison and endermen), and the elytra flee lands itself at low health next to the mobs
    (decision 22; the flight code is not this track's).

## Consequences

- Measured (the tables in [../pve.md](../pve.md)): bare-handed deaths 10 of 31 cells before, 6 after, damage 459 to 282; the
  live kit 0 and 0 deaths, damage 87 to 35; Knockback II 0 and 1 (`mixed-8`), damage 104 to 46. Idle nights: live and
  Knockback II alive (0.4 and 1.9 damage), bare died twice to skeletons. The tasks under attack finish; no friendly hit.
- Round 1 not met: bare-handed against archers and a witch in the open, and the live kit's `mixed-8` (3 deaths in 5 repeats
  with the reflex). Round 2 (final code, defaults, one run a cell): live 0 of 33 cells, damage 55; Knockback II 1 of 33
  (`seal-5`), 71; bare 9 of 33, 422. Repeats: live `witch-1` and `witch-2` 0 deaths in 10 each, `mixed-8` 1 in 10 (reflex
  off) and 0 in 10 (on) against 3 in 10 for the base code; bare with `mobDodge` on 0 deaths in 5 each of `skeleton-1`,
  `skeleton-2`, `skeleton-4`, `pillager-1`, `drowned-1` and `witch-1`; the shell of blocks 3 of 3 under 4 skeletons and a witch.
- Bare with `mobDodge` on, the whole gauntlet twice: 2 deaths in 66 runs (an enderman, 3 zombies on a bot at food 6 that cannot
  sprint); at hard 0 of 7 crowds (the defaults 4 of 7). Its idle nights: 1 death in each of 2 (melee mobs on a fleeing bot;
  round 1 with the defaults 2 deaths in 1 night, to skeletons). Hard crowds with the kit: live 0 of 7, Knockback II 1 of 7
  (`skeleton-4`).
- Still not met: bare-handed with the defaults (the dodge is off), the bare dig-in under archers (pushed off the column), and the
  witch's poison in `mixed-8` (to 1 health in 9 of 10 runs; armour does not reduce it).
- The reflex costs a scan of the tracked entities a tick. It never moves the body, so a task's walk and its digs go on; the
  strike's swing is the only thing the server sees.
- The fight's own strikes still happen at 3.0 when guard fights; the reflex adds the mobs guard did not choose.
- The elytra flee and the seal-in ship off: either can strand or kill the bot on terrain they were not tried on (a takeoff
  under a roof, a seal in lava's reach). The owner turns them on after a try.
- Open: a falling hit (1.5 times) is not used; knockback by the line could push a mob off a ledge on purpose; a sprint strike
  (more knockback) needs the keys, which the reflex does not touch.

## Addendum: Track T2 (2026-11-15)

28. **`!test mobs ... bare` stows the blades, it does not destroy them.** The kit on a test world carries a sword, so the
    floors for a bot without one (the elytra flee first, the dodge) never run there. With the word `bare` the hotbar's swords
    and axes move into free main-inventory slots before the first run (the survival kit's inventory screen and the
    containers' predicted move: the item keeps its enchantments and wear), the hotbar puller passes blades over until the
    end (`HotbarPuller.hold`, the one road from the main inventory into the hotbar, so the fight's weapon pull cannot undo
    it), a blade the kit's restore gave into the hotbar moves out after each restore, and every blade goes back to its slot
    however the series ends, after a death's recovery and once a flight has come down. Too few free slots refuse the series
    before anything moves. `/clear` and `/give` were not used: a given item has no enchantments on Bedrock.
29. **A run's hits and floors are copies of the counters at its start.** The series read the PvE controller's live counter
    objects at the start and again at the end, so every run said `hits none, floors none`; records before this carry neither.
30. **`bare` exchanges when the inventory is full** (Track T2, from the Realm). A kit that fights mobs picks up their drops
    and the server puts a pickup into the first empty slot, the hotbar first, so at a series' end the blade's hotbar slot
    is usually taken and the inventory often full: the restore left the sword in the main inventory. The restore now
    exchanges the blade with whatever holds its slot, one `swap` stack request under the inventory screen
    (`SurvivalKit.swapSlots`, the request the survival kit already used for a box into a full hotbar), predicted with each
    stack's own wire item: nothing is dropped, nothing needs a free slot. The stow uses the same exchange with a main stack
    the fight would not select as a weapon (`weaponScore` 0), so `bare` no longer needs a free slot; it is refused only when
    every main stack is a weapon. The pickup's slot is not the bot's to choose, so it is not steered.
31. **The hotbar puller exchanges with a full inventory** (Track T2 follow-up, from the Realm). No ADR owned the puller (Track
    V's weapon pull is described in pve.md only), so this addendum records it. With a full hotbar and no free main slot the
    pull failed `no_space` without a word, and a bot whose inventory was full of drops fought every fight after with a tool
    or a fist. Now the wanted item and the hotbar item the pull would have parked exchange places in one `swap` request (the
    survival kit's `exchange`, the request `swapSlots` and the kit's `toHotbar` send), with the same choice of the item given
    up, for every job of the puller: the fight's weapon, the Digger's tool, a breeding item. A failed pull is said in the log
    once a minute a job and reason, so a fight with the wrong weapon is visible.

## Addendum: Track M4 (2026-11-16)

The numbers are in [../pve.md](../pve.md) "Track M4: early-game kits". The gauntlet gained three kits a bot has early in a
world (`none`: food only; `stone`: stone tools, no armour; `iron`: the iron set, an iron sword, a shield) and a day time
(`MOBS_TIME=day`). One run a cell of each kit by day and by night (198 runs), then A/B series of 10 runs a side on the rows
that killed, on bds-pve and bds-gaunt.

32. **Five rules, each on by default, kept as switches of the controller** (`PveController.rules`, `PVE_RULES_DEFAULT`), not
    settings: each changes a choice the guard or the flight on foot already makes (whom to fight, which leg to run, how far a
    leg runs), none places or digs a block or moves the body in a way it did not move before. They are switches so that the
    gauntlet can measure each (`MOBS_RULES`, `MOBS_AB_RULE`). The bar for a rule that only changes choices (no row worse
    with the live kit) is met: the live kit's `mixed-8` 0 deaths in 10 either way (damage 26.8 off, 21.7 on), every cell
    once with them on 0 of 33 (1.4 a run); no row of the early kits has more deaths with them on (pve.md's table).
33. **`archerDuel`: with a blade, archers alone near home are closed in on.** At low health with a blade, within 16 of home
    (`ARCHER_DUEL_HOME`), no shelter, only archers within the flee's scan (2 at most, no melee mob, creeper or witch) and one
    in sight: that archer is a duel and guard's first target, fought with the approach. Before, the bot stood at home in the
    archer's line: no flee (at home only for a threat within 6, Track W), no duel (twice the last arrow was more than the
    health), and guard in place does not walk. Not at 5 health or under (`ARCHER_DUEL_MIN`, after the poison): with the duel
    at any health the stone kit's `seal-5` fought two skeletons at 2 to 5 and died in 4 of 5.
34. **`poison`: the bot's own poison is the poison, not a hit.** `MobTracker` reads the bot's `mob_effect` (effect 19) and a
    drop of 1 while poisoned gets the cause `poison`: no attacker guess, no last hit for the duel, its own counter. The
    duel's margin and the archer duel's floor count the health the poison will leave (`healthAfterPoison`). Before, each
    tick was blamed on a ranged mob within 20 and became the duel's last hit of 1, so the bot dueled a skeleton at 3 health.
    Low health (the flee) stays the health itself: counted with the poison, the stone kit fled from the witch who poisoned it
    in 4 of 5 `mixed-8` runs, she walked after it, and her harming killed it at 1 health 100 blocks out in 2 of 5 (0 of 5
    before). The poison alone stops at 1.
35. **`shooterHome`: home is no refuge while an archer or a witch stands within 16 of it** (`SHOOTER_HOME`, seen or not),
    and at home an archer with a line on the bot is fled from at low health whatever its distance (not a witch: she walks
    after a bot that runs, and guard at home kills her, decision 18). Home's
    clearance is an angle rule (Track W), made for mobs that walk after the bot; archers 12 to 15 from home beside it made it
    "clear" and in range. In 17 of 26 stone-kit `seal-5` deaths the flight had a leg home in its last 10 s.
36. **`legHold`: a leg of the flight on foot holds 2 s** (`FLEE_LEG_HOLD_MS`) unless a threat comes within 6; `away` comes
    back only with the nearest threat inside 9 (`FLEE_LEG_BAND`); `home` again only once home has stayed clear 2 s. Each
    change of leg is a new walk and a new walk stops the body; the iron kit's `mixed-8` death changed leg every 0.5 to 1 s.
37. **`fleeLong`: the `away` and `far` legs run 8 farther** (`FLEE_LONG`, up to `FLEE_FAR`). The walk sprints only with more
    than 8 blocks of straight path left, and a leg of 16 is about that: over the screen's flee ticks the body sprinted in 13 %
    of the `away` ticks and none of the `far` ones.
38. **Not taken: the approach to an archer sprinting** (5 runs a side of the stone kit's `skeleton-4`: 1 death against 0,
    damage 20.6 against 14.6; a sprint's strike knocks the skeleton back out of reach). **`sealIn` stays off**; with the
    rules on it saved the stone kit's `seal-5` in the runs where it sealed, measured in pve.md. **`!test mobs` has no kit
    option**: a Realm without cheats cannot give stone or iron items or take the worn armour off, so the early kits are
    measured on test servers only; on the Realm `bare` is the nearest.

## Addendum: Track M5 (2026-11-16)

The numbers are in [../pve.md](../pve.md) "Track M5: witches and arrows under poison". The rows that still killed on
Track M4's code were measured again (10 runs a side), the deaths' last 10 s read tick by tick, and each fix A/B'd on its
rows and on the live kit's and the stone kit's `mixed-8`, on bds-pve and bds-gaunt.

39. **Test cells are cleaned before a case, and a death no mob caused is a harness failure.** Every pve suite and the
    gauntlet lay the ground under their spot, clear the air and the entities, and read the spot back (`cleanSpot`); a
    death whose message or killing hit is a block, the ground or the void (`skills/test/death.ts`) fails the case or is
    run again in the gauntlet, never counted as a row's death. Track M4's pve-combat deaths were all `death.attack.inWall`
    in other runs' blocks; with the cleaning, 10 dirty spots were found and laid again and no case met a block death.
40. **`shooterWay`: at low health the way home has to be clear of archers and witches too**, not only home: no `home` leg
    while one stands within 16 of the line from the bot to home (behind the bot excepted), seen or not, and the danger
    being over no longer makes home clear on its own then. A switch of the controller like decisions 32 to 37 (a choice of
    leg only). The case: a poisoned bot at 1 to 2 health far out with nothing within 16 walked home past the skeleton that
    had followed it out (every stone-kit `mixed-8` death, half the stone `seal-5` deaths on Track M4's code).
41. **Archers and witches out of the server's range are remembered**: one the server stops sending 48 blocks or more from
    the bot is kept at its last place for 60 s for `shooterWay`; one lost nearer is taken for killed. bds-pve sends entities
    to about 56 blocks and not from 72; a bot waiting 53 out had no entity for the skeleton at home.
42. **`poisonBite`: no bite in the flight on foot while poisoned with an archer or a witch within 24**, unless the food is
    down to the sprint's floor. A bite slows the body for 1.6 s and heals nothing while the poison holds the health at 1;
    the witch follows a fleeing bot at 13 to 16 and throws from about 10. `none` `witch-2`: damage 27.4 to 15.7 a run, the
    lowest health's median 1 to 3.5, 10 runs a side.
43. **`witchCrowd`: with a stone or iron sword, the witch is not the first target at 10 health or under while an archer
    shoots** (her harming 6 and one arrow 4). Track M1's witch-first rule stands for diamond and netherite swords, which
    kill her in 3 hits: an early form for every blade took the live kit's lowest-health median from 5.3 to 1.4 (5 a side).
    Iron `seal-5`: 1 death in 10 to 0, damage 22.6 to 15.0, lowest median 1.6 to 8.9; stone `seal-5` unchanged (1 in 10
    either way).
44. **All three ship on**: choice-only, and no row is worse in deaths. Off and on, 10 runs a side: stone `seal-5` by day
    2 to 0, iron `seal-5` 1 to 0, iron `mixed-8` 1 to 0, no kit `witch-1` 4 to 0, `skeleton-4` 4 to 0; stone `seal-5` by
    night 1 and 1; the live kit's `mixed-8` 0 and 0 (damage 22.4 to 26.0, the poison's luck: `witchCrowd` leaves its
    sword alone). No kit `pillager-1` dies in about 6 in 10 either way (19 of 32 off, 19 of 31 on, three series). Not done:
    anything that places or digs or moves the body in a new way (cover from archers, a longer or faster run from a
    following witch); see 0079-never-die-to-mobs.md "Open points: after the flight".

## Addendum: Track M6 (2026-11-16)

The numbers are in [../pve.md](../pve.md) "Track M6: archer groups, crossbows". The no-kit `pillager-1` cell was traced
tick by tick over whole runs, each rule A/B'd at 10 runs a side on its rows and on the live kit's and the stone kit's
`mixed-8`, on bds-pve and bds-gaunt.

45. **`bareArcher`: with no blade carried (the hotbar or the main slots), an archer with a line on the bot within 16 is
    run from at any health.** (As first merged it asked the hotbar only; on the Realm, 2026-11-17, the `bare` series ran
    from one skeleton at 20 health in netherite with the sword in a main slot and cleared 0 of 5: the fight fetches a
    stowed blade, so a stowed blade counts.)
    A fist chase stood 2 to 5 blocks in front of the pillager, a bolt (4) every 47 ticks, 20 to 9 health in about 7 s,
    and the flight on foot started at 5 to 7 with the fourth bolt; once running, the bolts that landed came from 8.3 to
    9.6 blocks about every 26 s. The run was right and late. No kit `pillager-1`: 8 deaths in 10 to 0, damage 23.9 to
    14.3 a run (Track M8: first given as 2.9, a harness fault that started 8 of the 10 `on` runs off their spot after
    the `off` run's death; run from rest, the pillager follows the whole minute and a bolt lands about every 18 s).
    A choice of when the flight starts, like decisions 32 to 44.
46. **It does not move the elytra flee up.** At 14 health or over (`FLY_SHOOTER_HEALTH`) the flight `bareArcher` starts
    stays on foot; Track M3's rule for shooters (the elytra flee below 14 with no blade) and every floor below 14 choose
    as before. A takeoff costs rockets, which a world without cheats has to craft.
47. **`volley`: at `fleeHealth` or over, the flight on foot also starts when the health is at most one round of the
    shooters in sight** (2 or more archers within 16 and witches within 10 with a line on the bot). Each counts what its
    own last hit on the bot did (else its kind's last hit; at most 6, since a hit is blamed on a guess), and before any
    hit an arrow at 4 less 4 % a point of the armour worn and her harming at 6. Counting what they did, not a fixed
    floor, keeps an armoured bot fighting: four skeletons that have not hit are 3.2 against the netherite set and 16
    against no armour. Stone `seal-5` by night: the flight started at a median of 9 health against 6, damage 29.0 to 25.2,
    no death either side in 10.
48. **Both ship on**: choice-only, no row is worse in deaths. Off and on, 10 runs a side: no kit `pillager-1` 8 to 0,
    `skeleton-4` 1 to 0, `mixed-8` 0 and 0 (damage 16.8 to 0.3); stone `seal-5`, `mixed-8`, `skeleton-4` and iron
    `seal-5` 0 and 0 (damage 29.0 to 25.2, 25.8 to 25.5, 14.9 to 8.8, 23.7 to 20.1); the live kit's `mixed-8` 0 and 0 in
    15 a side, where neither rule acts (a blade, and one skeleton and a witch through netherite are under `fleeHealth`;
    no line of either rule in its log): its damage, 18.6 and 24.0, is where the witch's poison landed. Not done: ground
    other than flat cells, activities with no blade, anything that places blocks; see 0079-never-die-to-mobs.md "Open points: after the flight".
49. **No block is placed for archers.** Cover, a pillar and the seal-in were not built: `bareArcher` alone took the
    pillager cell to no deaths, and closing in between bolts is not needed with a blade (the stone and iron kits'
    `pillager-1` never died in Track M4). `sealIn` stays off (decision 27).
50. **The pve-combat flank case keeps the bot out of the flight it does not measure.** Its flake (one zombie left after
    3 fights and 40 s, about once in 6 file runs) was the controller's own flight on foot: after 5 zombie hits the
    health is 5, under `fleeHealth`, and the flight took the body while the fight ran to its timeout; a zombie in armour
    made it likely, and a zombie in diamond armour made it happen in 2 of 2 runs. The case keeps the health at 12 or over
    while a pair runs and takes the zombies' own gear off; with the diamond zombie, 8 of 8 runs then killed both.

## Addendum: Track M7 (2026-11-16)

The numbers are in [../pve.md](../pve.md) "Track M7: the live kit's margin". The live kit's `mixed-8`, `witch-1`,
`witch-2` and `seal-5` by night were measured with whole-run traces, 15 runs a side for each A/B, on bds-pve and
bds-gaunt.

51. **A run is measured until its poison is over.** The gauntlet ended a run at its last kill, while the witch's poison
    often had 20 to 40 s to go; the lowest health read there was not the lowest. `MOBS_POISON_WAIT=1` keeps the run
    going while the bot is poisoned (up to `MOBS_SECONDS`), and the hits are split by cause from the server's hurt log.
52. **The poison is the live kit's margin.** With the code of Track M6 it was 80 to 100 % of the damage in every cell
    with a witch (`mixed-8` 16.7 of 21.0 a run, `seal-5` 26.5 of 28.7, `witch-2` all of it); the lowest health's median
    was 1 to 1.7, and the health went under 6 mostly after the last kill, at home with nothing running. One witch alone
    did no damage (`witch-1`: dead in 2 to 3 s).
53. **`witchRush`: a witch guard takes first is fought as a rush, with a diamond or netherite sword and the reflex on.**
    She threw at tick 62 to 92 and died at a median tick 225: the creeper interlude, re-picks to mobs in reach and the
    shield's sneak held the fight up. The rush leaves those to the reflex (a lit creeper or one within 3.5 still goes
    first), keeps the shield down, sprints the approach, and within 8 steers straight at her over ground the grid knows
    is safe; guard starts no fight on a mob in reach while her path probe runs. `mixed-8`: she died at a median tick 86,
    before her first potion in 9 of 15 runs against 2; damage 21.0 to 7.1 a run, lowest median 1.7 to 18.8, poisoned
    runs 13 to 4. `seal-5` (the skeletons are summoned first, so guard is already in a fight when she appears): damage
    28.7 to 17.9, poisoned runs 15 to 9, lowest median 1.2 to 1.3. `witch-2`: no gain (the second witch throws while
    the first is rushed; poisoned runs 13 of 16 to 15 of 15, damage 22.0 to 29.0, lowest 1 either way). `witch-1`: no
    damage either way. No death on either side in 121 runs.
54. **It ships on.** It changes when the fight's existing moves are used (the sprint it makes against an archer, the
    close steering it makes within 3.5), places and digs nothing, and steers straight only over cells checked safe one
    by one (a floor, room for the body, no liquid, nothing that hurts); elsewhere the navigator approaches as before. No
    row is worse in deaths and the lowest health's median is better or equal on every row; `witch-2` costs damage (its
    lowest stays at 1, as before). An iron sword or worse does not rush: she takes 5 hits or more (decision 43).
55. **`milkCure`: carried milk is drunk once the poison would take more than 3 more, with no witch within 16, no mob
    within 8, no fight and no flight.** Milk clears every effect in one drink. With two buckets carried and the rush on,
    off and on, 15 runs a side: `mixed-8` damage 15.1 to 4.1, lowest median 6.5 to 18.4, 10th percentile 1 to 11;
    `seal-5` 16.2 to 4.5, 1.2 to 17.9, 1 to 11.9; `witch-2` 23.2 to 3.0, 1 to 17, 1 to 17; no run under 6 with it, one
    bucket a run at most, no death either side. The drink waits for the witch because she is taken to throw poison at
    a target that is not poisoned (the game's rule as known; not measured here, nor the drink with her alive). It ships
    on: without milk it does nothing, and the live bot carries none. The bot does not get milk by itself; whether it
    carries some is the owner's choice (../dev/pve.md "What the bot should carry").
56. **Not taken.** Eating for regeneration (at food 20 about 1 health every 80 ticks against the poison's 1 every 25);
    the potion side step in her fight (decision 19 stands); a golden apple (kept for under 6 health; not measured
    against the poison); a guard that breaks off another fight for a witch.
57. **The early kits are unchanged.** The rush needs a diamond or netherite sword and the cure needs milk, so neither
    acts for the `none`, `stone` and `iron` kits. Track M6's seven rows were run again on the final code, 10 runs a side
    (2026-11-17): 0 deaths in 140 (Track M6's on side: 0 in 70).

## Addendum: Track M9 (2026-11-17)

The numbers are in [../pve.md](../pve.md) "Track M9: losing a following archer". The no-kit `pillager-1` and
`skeleton-4` cells were run for 4 minutes a run, and each rule A/B'd from rest by night, 120 s a run, on bds-pve and
bds-gaunt.

58. **The long case is the pillager's.** With no blade, 4 minutes a run, 10 runs a cell: `pillager-1` 9 deaths (66 to
    137 s), `skeleton-4` none. The pillager walks at about a sprint (0.35, 0.265 blocks a tick measured), follows a
    flight for its whole minute and about 250 blocks, and lands its bolts where the flight turns or re-plans; at the
    minute's end guard took the body for a fist chase (a bolt from 2 to 6 blocks), and the second flight died. Skeletons
    (0.25) drop back and are reported gone (not a despawn: by night they do not, Track M10); the bot stands 55 to 100 out and gets home in 2 of 10.
59. **`followRun`: with no blade, a `far` leg from an archer within 24 runs 32 past it, no `home` leg while it is
    within 24, and a flight that gives up with it within 24 (seen or not) has no cooldown.** A leg long and straight
    enough is sprinted whole (67 % of the far leg's ticks against 34 %; the bolts on it 91 to 46 in 16 runs). As first
    built the home leg was still taken (34 legs in 17 runs, the pillager a median 13 behind, each turned back after about
    15 ticks) and the restart looked for the archer in sight within 16 (often 16 to 18 behind at the minute's end, so
    guard took the body); both found from a `pve-m9` failure and fixed. The fixed rule, 10 a side: `pillager-1` 6
    deaths to 0, damage 28.2 to 9.7, lowest median 0 to 13.5; `skeleton-4` 0 and 0, 6.7 to 1.9, 16 to 20 (first built:
    7 of 16 to 0, 27.7 to 12.4; skeletons 5.4 to 4.4). **It ships on**: a choice of the leg, its length and the cooldown,
    nothing placed or dug, no new movement, and a bot with a blade (the live kit) is untouched. The bot stays out while
    the archer follows (home in 0 of 20 `on` runs).
60. **`sprintJump`: on such a leg, with the food over 10, the path follower jumps while it sprints on straight level
    runs.** `pillager-1` with `followRun` on, 15 a side: damage 13.7 to 2.7, lowest median 11 to 17, the bolts on the far
    leg 47 to 3; `skeleton-4`: 8.5 to 4.0; the food at the end 16 to 13. **It ships off**: a new way of moving the body,
    measured on flat cells only (decision 27's rule for anything that can kill the bot). A nav option
    (`GotoOptions.sprintJump`), so other callers can take it up once it has run on real ground.
61. **`craftBlade`: no blade, a lone archer in sight, health 14 or over and a sword's materials: craft the best sword
    where the body stands, then fight.** The sword was in hand 1.7 to 1.9 s after the start in 15 of 15 runs and the
    pillager dead at a median 5.4 s: damage 13.8 to 5.3, lowest median 10 to 13; a lone skeleton 5.8 to 3.5. With four
    skeletons it lost (the craft under four bows, then a fight with no armour), so it waits for a lone archer. The table
    it places is left standing (digging it by hand took about 4.5 s under fire) and is picked up by the next craft near
    it. **It ships off**: it places a block and stands still in an archer's line for 2 s.
62. **Not taken: cover, gates closed behind, the seal-in at the minute's end.** Cover behind walls killed 4 of 4 (the
    pillager walks round a wall within the 3 s it keeps a target out of sight); the walk's gate close never ran under the
    flight's re-plans (the gate open at every sample, 4 of 4); the dig-in at the minute's end took 4 to 6 s under fire and
    lost 4 of 10 against 0. All three were removed; the gauntlet keeps the terrains (`MOBS_TERRAIN=trees|walls|doors`).
63. **Tracks M4 and M5 measured again from rest.** Every A/B row of the two with a death on either side, 10 a side, the
    later rules off on both sides: Track M4's rules 59 of 80 deaths to 22 (first 63 to 18), Track M5's 15 of 70 to 4
    (first 20 to 11); Track M5's no-kit `pillager-1` row goes 7 to 3 where it first went 7 to 10. Decisions 32 to 44 stand
    as made; the tables in docs/pve.md are corrected in place, the first numbers kept under them.

## Addendum: Track M10 (2026-11-17)

The numbers are in [../pve.md](../pve.md) "Track M10: after the flight". The long case ran again with `followRun` on,
each new rule was A/B'd from rest by night, and Track M6's A/B rows with deaths ran again, on bds-pve and bds-gaunt.

64. **With `followRun` the long case lives; nothing ends the pillager's chase.** No kit, 4 minutes a run, 10 runs a
    cell: `pillager-1` 0 deaths (Track M9: 9), 21.8 damage a run, the bot about 1 100 blocks out at the end and never
    home; `skeleton-4` 0 deaths, 1.9. The pillager keeps 12 to 14 behind for the whole run in 8 of 10; it is made
    persistent when it takes its target, does not burn, and at noon (3 runs) still followed, one run dying at 170 s.
    With no food every run (5 of 5) died 11 to 57 s after the food reached 6 and the sprint ended. Skeletons are not
    despawned by night either (decision 58's "despawn" corrected): the server reports them gone, cause not found.
65. **The skeleton row's flips are `followRun`'s edge.** 117 of 120 `home -> far` flips came with a skeleton 22 to 24
    off: the home leg starts the tick none is within 24, walks back towards the skeleton that stands between, and is
    blocked again at 24 within a median 0.5 s. Nothing walked the bot home after a flight that gave up.
66. **`backHome`: with no blade, a flight that starts within 48 of home is followed by a walk home once nothing runs and
    the way is clear**: no melee mob within 24, no archer or witch within 16 of the bot, of home or of the way (the
    remembered ones too); in the flight no home leg past an archer or a witch on the way at any health. `skeleton-4`, 10
    a side, 240 s: home 1 of 10 to 8 of 10 (a median 125 s into the run, 10 s after the walk started, no damage on the
    walks), `home -> far` flips 160 to 8, damage 2.6 to 1.2, lowest median 16.5 to 20, deaths 0 and 0. `pillager-1`: 0
    and 0 deaths, damage 22.8 and 23.3; the walk comes only once the pillager drops back (1 of 10 runs: 275 blocks home
    in 52 s, no damage; the `off` side's such run stood 346 out). **It ships on**: the walk is the existing home return
    with the existing nav, it starts only with nothing near, any hostile pre-empts it, and a bot with a blade (the live
    kit) is untouched. As first built the walk never came after a flight from the home point (the at-home check disarmed
    it on the flight's first tick); fixed and guarded by a unit test. A variant that also ended the flight once no
    archer was within 24 made the skeletons follow the bot out (2 runs, 449 and 572 blocks out, 26 and 34 flights): not
    taken.
67. **`followHome`: while an archer follows, a home leg when home is ahead of every archer, closing the doors behind.**
    From 24 out, `pillager-1`, 120 s: in a room with a gate a side, 6 a side, home 0 to 6 of 6 (8 to 9 s), damage 11.3
    to 5.8, lowest median 11 to 18, the gate shut behind the bot within 5 s in 7 of 8 runs with the rule (in the eighth
    it stayed open and the pillager came in: 27 damage, out again); on flat ground 4 a side: home 1 to 4 of 4 but damage
    3.8 to 18.8, lowest median 16.5 to 8.5 (home is where the pillager catches up). **It ships off**: it helps only
    behind a door the walk does close, which the bot cannot know of a home, and the close is dropped by a re-plan
    (decision 62).
68. **Track M6 measured again from rest.** No kit, 10 a side, the later rules off on both sides: `pillager-1` 4 deaths
    to 0 (first 8 to 0), damage 25.7 to 12.7; `skeleton-4` 1 to 0 (first 1 to 0), 22.6 to 3.7. Decisions 45 to 49 stand;
    the rows in docs/pve.md are corrected in place, the first numbers kept under them.
69. **`followRun` shuts the home leg while an archer is within 24 of the way home**, not only of the bot
    (`archerNearWay`). An archer just past 24 towards home let the leg start and walk back within 24 of it (the long
    case's flips; on bds-pve 14 samples of a home leg with the pillager within 24 in a `pve-m9` run). `pve-m9` five runs
    one at a time: 5 of 5 on the code before this track, 5 of 5 with it; the pillager never dropped back in them, so the
    check acted in unit tests only, and the gauntlet rows were not run again with it.
70. **The reflex's strikes are what keep a creeper off; they stay as they are (Track E7).** A fresh world's mine step
    lost a bot to a creeper it had struck (18 to 0). In a tunnel replica with the early kit and guard off
    (`test/e2e/early-creeper.test.ts`), the code as it was: 28 runs, no death, one blast (2.8 damage), 27 creepers
    killed in 4.6 to 6.8 s. Each strike knocks the creeper back and cuts its fuse (lit 2 to 3 times a run, 19 to 31
    ticks at the longest, of the fuse's 31); struck in sight from 3.9 it never lights (7 strikes with a wooden
    pickaxe); round the corner of the pocket a mine digs the first strike comes at 1 block. A form of the rule that
    kept the reflex from striking a creeper it could not kill within one fuse gave 8 flights in 45 s with the creeper
    alive: not taken.
71. **`creeperReach`: with guard off, leave a creeper whose fuse has burned 12 ticks within 6, or one within 5 while
    the strike in hand needs more than 5 strikes.** The flight on foot at any health, held until the creeper is 8
    away. Same replica, 5 runs a cell, without and with: a creeper walking in, damage 2.8 in one run of 5 against 15.4
    in one of 5 (the flight starts in the mine's pocket and makes 2 blocks in 3 s), 4 of 5 killed both ways; a creeper
    appearing 2 off, 0 damage both ways, 5 of 5 killed against 2 of 5; a wooden pickaxe and no sword, 0 damage both
    ways, 5 of 5 killed both ways, 6 s against 20 s. **It ships off**: better in no cell. Details: docs/pve.md "A
    creeper in reach", ADR 0104.

## Addendum: Track M12 (2026-12-09)

The dodge on built ground (`gaunt-dodge`, bare, `mobDodge` on), an arrow's push (`gaunt-probe` `knock`) and idle nights
(`gaunt-mobs` MOBS_NIGHT, `sealIn` A/B by night) before and after, on bds-gaunt; the numbers are in "Measured: Track M12".

72. **The dodge keeps 2.5 blocks of safe ground on every push line** (`EDGE_MARGIN`, `pushSafe` in
    skills/combat/dodge.ts): from each shooter through the bot and along the way out, a sample every half block up to 2.5
    must be a safe cell or a wall must come first. With an edge on one, the dodge drifts back in and takes no heading with
    any part along such a line (each line on its own, not their sum); with no way across, the ordinary flight as before
    (straight in, away from the edge, was tried: 1 run of 20 with a hurting fall instead of 5, but 1 death to arrows; not
    taken). The margin is measured: an arrow moves a bare body 1.5 to 2.1 blocks along its
    line in the next 20 ticks (median 1.7, 13 hits, standing or sprinting, 6 to 14 out; the live armour 0.7 to 1.1), and
    2.5 is the most plus the body's half width. `mobDodge` stays off (decision 27): see "Measured: Track M12".
73. **`GotoOptions.hurtFalls` false: a walk that takes no fall that costs health**, whatever the health and whether a
    hostile is near. It reuses the fall rules (`noHurtFalls` in skills/fall/policy.ts: the policy a hostile near gives with
    `hostileFallHp` 0: no budget, no clutch, no hold for a passing block, the levels' escalation to the full policy
    skipped); no second rule. The flight on foot asks for it on every leg, and its sprint by hand with no plan keeps to safe
    cells (`safeHeading`: the heading or the nearest of 30, 60, 90 degrees off it whose next cells are safe; else the body
    stands). Setting: `PveRules.fleeNoFall`, **on**: it chooses a way and places, breaks and moves nothing by itself.
74. **The bare night (`bareNight`, under `sealIn`, off): at night with no blade, a hit with an archer or a witch in sight
    within 16 is critical at any health, and the shell stays shut until day** (`NIGHT_SEAL_MAX_MS`, 10 min). A bare hand
    does not end what shoots it, a witch follows, and she throws only at what she sees; opened at full health with no mob
    within 16 the bot met her again. It places or digs blocks, so it is part of `sealIn` and ships off with it. What
    would justify `sealIn` on: idle nights with no blade, at least 10 a side, deaths on the off side and none on the on
    side, no death in a shell, and the same on real ground (a shell on a slope, among trees, at a cave mouth). On the
    flat gauntlet the first part holds (15 nights a side: 5 deaths off, 0 on; "Measured: Track M12"); real ground has
    not been run, so it stays the owner's choice. (Track M13: the shell no longer stays shut until day; decision 76.)

## Addendum: Track M13 (2026-12-09)

The owner on decision 74: hiding in a shell is welcome as a way to heal the bot knows by itself, but a bot whose mobs a
player came and killed must not wait in there until morning. The shell, the night shell included, opened by a rule of
health and the clock (`SEAL_LEAVE_HEALTH` 20, `SEAL_MAX_MS` 5 min, the bare night's `NIGHT_SEAL_MAX_MS` until day);
on bds-gaunt a bare bot walled in at night was still in 125 s after a player came and the last mob was gone, at full
health (`gaunt-mobs` MOBS_RESCUE, "Measured: Track M13"). Decisions 75 to 78; docs/dev/pve.md "The seal-in".

75. **The shell is a technique the bot chooses** (`shellFirst` in tasks/pve.ts, a case of `critical`), with `sealIn` on
    and the shell possible where the body stands, any time of day, with or without a blade: besides a run that failed
    and the critical health (as before), before any run where a run is the worse move: no blade with an archer or a
    witch in sight within 16 and a hit in the last 3 s, at night at any health (decision 74) and by day under
    `FLY_SHOOTER_HEALTH` 14 (where the elytra flee takes shooters on too); and no sprint left (food 6 or under) below
    `fleeHealth` with a melee mob within 6 (decision 17: three zombies kept 2 to 3 blocks behind a bot at food 6). The
    elytra flee still comes first where it can go, and a dodge asks as a run does (before, nothing sealed while dodging).
76. **It opens as soon as the threat is gone** (`shellExit`): with no hostile in the shell's watch for 2 s
    (`shellWatch`: a live hostile within 16 level and 8 up or down; one that hurts from afar or targets the bot within
    24): at once with a player within 16 (the rescue), else at the carry-on mark (`fleeHealth` + `FLEE_RECOVER`, 14 by
    default: the flight's own recovery mark), else at once when nothing would heal it in there (no food and the food
    under 18). With a hostile in the watch it never leaves below the mark; at the mark after `SHELL_HOLD_MAX_MS` (10 min)
    the side away from it opens. Never by the clock alone: `NIGHT_SEAL_MAX_MS`, the night's "until day",
    `SEAL_LEAVE_HEALTH` and `SEAL_MAX_MS` are gone (decision 74's night shell now opens by the watch; a witch within 24
    still keeps it shut, the case that made decision 74 hold it). Why 14 and not 20: a shell is a place to heal from
    critical to able to run or fight again, which is what the flight's recovery asks; and on a rescue the player is there.
77. **Out, the shell is taken down and its blocks picked up**: the cells the shell placed that still hold a shell block,
    nearest first, each dug only with a carried tool that harvests it (`requireHarvest`: cobblestone with no pickaxe
    stays; a fist takes 10 s a block for nothing), stopped as soon as a hostile is in the watch, then the drops within 3
    (the shell's kinds only). The doorway is dug whatever the tool. One line going in, one coming out (quiet, the
    `danger` topic): why, how long, the health before and after, the blocks picked up or left; `!status` says what it
    waits for. With hostiles still near after 10 min the rest stays up.
78. **A shell that did not go up is none**: a dig-in whose digging stopped is tried once more (as an open surface shell
    is), then the episode ends and the other floors act (before, the bot stood in the open, `sealed`, and was shot dead:
    the `stone` kit in `seal-5` 3 of 3 before; after, the first try failed in both shells, once a dig's timeout under
    hits, once a body pushed off its cell, and the second went up both times, 0 deaths). While the shell's blocks are
    placed or dug the reflex strikes with the hand as it is (no swap to the blade mid-dig: the timeout before came 0.4 s
    into the first dig of a bot with a stone sword next to a witch; the swap is one cause, not the only one).

## Addendum: Track M14 (2026-12-09)

On the Realm a bot said `walled myself in` with 9 of its 11 cells open and stood 71 s in the open: the placer refused
the ring cells that held a flower or leaf litter (`occupied`: a block with no box that is not on its replaceable list),
the cells over them then had nothing to place against (`no_face`), and decision 78 only read a dig-in's state, never a
surface shell's. Decisions 79 to 81; docs/dev/pve.md "The seal-in".

79. **Walled in means the walls are up** (`shellGaps` in skills/survival/seal.ts): after the builds the eight wall cells
    round the feet and the head are read from the world; a cell counts as closed with a block whose box is half a cell
    high or more (a slab, a chest: no mob walks through). One still open ends the episode as decision 78's failed dig-in
    does (`floor: the shell did not close (N of 8 wall cell(s) open: ...)` to the log, nothing in game) and the other
    floors act. Only the roof may stay open, and the walled-in line then says `, the roof open`.
80. **The shell clears its own cells** (`seal()`): a cell refused as `occupied` that holds a wild plant with no box
    (`wildPlant`: flowers, leaf litter, bushes, saplings, mushrooms, roots; never a torch, a rail or a crop: those are
    someone's) is dug by hand and placed again; a cell left with no face gets a support then (`supportPath`: at most 3
    free cells round the body's column from one with a face, never the body's cells or one that refused a block); a cell
    the server refused or did not answer for (a mob in it) is tried again `SEAL_RETRY_TICKS` (4) later. The open list
    names what stands in a cell.
81. **The take-down counts what came back** (W6): the drops of the doorway and of every block dug are collected once the
    watch is clear, and the count waits up to `SHELL_PICKUP_WAIT_TICKS` (30 ticks) for as many blocks as were dug.

## Addendum: Track M15 (2026-12-10)

On the Realm (round 12) the take-down left blocks standing and said the wrong thing: the mend watcher held the elytra
between its digs (4 digs timed out, a dirt dig ran with the elytra in the hand) and the line said `left 3 standing (no
tool of mine digs them up)` with a pickaxe carried; a doorway dig that timed out was never tried again (`0 left` with
its cobblestone standing); a dug-in shell's roof was not in the list, and the watcher's walk to orbs had taken the body
out of the hole through its side. Inside, the shells ate a bite at food 18 and 19: 18 cod in three shells, then health
5.8 with nothing to eat. Decisions 82 to 84; docs/dev/pve.md "The seal-in".

82. **The body is the flight's and the shell's** (`survivalHolds`): every step of the flight on foot (the run, the dodge)
    and of the shell (walling in, the stay, the take-down) holds the body and the hand as a trip does (decision 0110
    addendum of Track FR7): no Mending hold starts, one under way ends, its walk to orbs stops. The walled-in work from
    archers too.
83. **The take-down takes down what the episode placed and says what is left** (`takeDown`, `shellLeft`): its list is
    every cell the episode placed (every try's, the supports, a dug-in shell's roof, a doorway whose dig failed). A dig
    that failed for a moment (`timeout`, the digger busy) is tried again after a bite under way has ended,
    `TAKEDOWN_TRIES` (3) in all; `no_tool` and out of reach once. It stops for a hostile in the watch (as before) and for
    a health drop of more than 0.5 (`I was hurt`). What stands is read from the world after, and the line names why:
    a mob came, the bot was hurt, no tool digs them, a dig failed 3 times, the ground under the feet.
84. **A bite in the shell keeps every point** (skills/survival/eat.ts `boundedBite`): the food with the most points once
    the bar has room for all of them; under the carry-on mark with the food under 18 the smallest that brings it to 18
    at once; one food kept for the way home (`SHELL_KEEP_FOOD`; the shell then counts it as nothing to heal with); no
    bite started in the step that opens the shell. The flight's bites at low health use the same rule (above food 6).

Measured (bds-gaunt, gaunt-mobs zombie-4 at health 7 and food 6, sealIn on, MOBS_RESCUE=kill, a Mending elytra at
132/432 carried, 8 orbs summoned round the bot as the take-down starts: `MOBS_MEND=1 MOBS_ORBS=8 MOBS_ORBS_AT=open`, 2
runs a kit). Base source, `pick` (cobblestone and a stone pickaxe): the watcher held the elytra between the digs (2 or 3
holds a run, `ended: the hand was taken`), 2 or 3 digs a run timed out, and 3 and 2 blocks stood after (read from the
server), said `left 3 standing (no tool of mine digs them up)`. Track M15: no hold in the take-down, 10 of 10 blocks
picked up, none standing, both runs; `stone` (the dug-in shell): its roof dug and picked up, none standing, as on the base.
Unit m15.test.ts (18 cases): 17 fail on the base source (the 18th, `no_tool`, is the old rule kept).

## Addendum: Track M16 (2026-12-12)

The dodge (`mobDodge`, decisions 12, 24, 72) still took hurting falls on a hillside and on a ledge 1 wide (Open points:
Track M12). On bds-gaunt, bare with `mobDodge` on, 10 of 10 runs on the two cells fell and hurt: on the hillside the
dodge's ways across were level cells only, so on a slope of 1 in 2 it had none and the flight ran along the slope to its
side edge, where an arrow from a skeleton the bot's map showed no line to (the hill between) pushed it over; on the
ledge, with the archer at its end, every way ended at the dead end in the line of fire and an arrow put it over the end.
Decisions 85 to 90; docs/dev/pve.md "The dodge"; skills/combat/dodge.ts.

85. **The dodge walks a hillside's steps** (`groundAt`, `ahead` in its `steps` form): a way across may go a block up
    (with a jump, room over the body for it) or down a step whose fall costs nothing (fall/damage.ts, the same rule as
    every fall). The run away by hand (`safeHeading`) takes such steps down too.
86. **A push line counts the drops it crosses** (`pushSafe`): the arrow's push is followed over the ground for
    `EDGE_MARGIN` (2.5), a block up resetting it, the drops summed with `PUSH_LIFT` (1, the push's own lift); unsafe
    when that sum costs health. A wall 2 high ends it safe.
87. **The refuge** (`refuge`): with no safe heading (or a shooter's own push line going over an edge), the dodge walks
    to the nearest place where every push line keeps the margin and a way across is ground it walks, or no shooter sees
    it (a covered place up to 4 steps farther is taken instead); 12 steps at most.
88. **Leave the ledge when it is the only place left**: failing that, the nearest drop off the ledge onto such a place
    that the fall policy's budget once no hostile is near pays for, less its reserve for a hostile near (`afterBlock`
    minus `HOSTILE_FALL_RESERVE`: health above `fallMargin` + 7, the armour's factor; tasks/pve.ts `dodgeLeave`; none
    with long falls off). The cap `hostileFallHp` is not applied: the drop takes the body out of the shooter's line, and
    holding the margin in it took 22 to 28 from arrows and died once in 4 runs. Without the reserve a bot at 11 health
    on a cave mouth's plateau dropped 8 and landed at 5. Failing that too, the body is held at the margin.
89. **A heading with a push line keeps the margin a block on** (`RUN_CARRY`): a body sprinting out along a shooter's
    line to the margin was put 5.6 blocks on by a hit, over the end; such a heading is taken only when the margin holds
    1 block farther along it.
90. **A shooter that hit is dodged out of sight** (`DODGE_HIT_MS`, 3 s): `dodgeShooters` keeps an archer or witch the
    map shows no line to when it hit the bot within 3 s (hit memory of skills/combat/hostiles.ts).

`mobDodge` stays off (decision 27): see "Measured: Track M16" for the numbers that would turn it on.

Open points: Track M15. No Realm run yet. The kit's own eating out of danger still eats at low health whatever the
bite loses. A fight's knockback can still carry the bot onto its own throw.

## Measured: early-game kits

Decisions 32 to 38; how the rules work: docs/dev/pve.md "Early-game kits". bds-pve and bds-gaunt (BDS 1.26.60, normal
difficulty), the gauntlet (`test/e2e/gaunt-mobs.test.ts`), 2026-11-16.

**The screen** (one run a cell, the code before the five rules). Deaths / runs and the mean damage a run.

| cell | iron day | iron night | none day | none night | stone day | stone night |
|---|---|---|---|---|---|---|
| zombie-1 | 0/1 0 | 0/1 0 | 0/1 17 | 0/1 3 | 0/1 0 | 0/1 0 |
| husk-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 3 | 0/1 0 | 0/1 0 |
| baby-1 | 0/1 0 | 0/1 0 | 0/1 8 | 0/1 3 | 0/1 0 | 0/1 0 |
| drowned-1 | 0/1 0 | 0/1 0 | 0/1 18 | 0/1 0 | 0/1 0 | 0/1 0 |
| zvillager-1 | 0/1 0 | 0/1 0 | 0/1 16 | 0/1 3 | 0/1 0 | 0/1 0 |
| skeleton-1 | 0/1 0 | 0/1 0 | 0/1 15 | 0/1 17 | 0/1 0 | 0/1 0 |
| stray-1 | 0/1 0 | 0/1 0 | 0/1 16 | 0/1 17 | 0/1 0 | 0/1 0 |
| creeper-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| spider-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| cavespider-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| phantom-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| witch-1 | 0/1 0 | 0/1 0 | **1**/1 26 | **1**/1 23 | 0/1 0 | 0/1 0 |
| enderman-1 | 0/1 0 | 0/1 0 | 0/1 7 | 0/1 0 | 0/1 0 | 0/1 0 |
| pillager-1 | 0/1 1.9 | 0/1 1.4 | **1**/1 24 | **1**/1 24 | 0/1 4 | 0/1 7 |
| slime-1 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| zombie-2 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 4 | 0/1 0 |
| zombie-4 | 0/1 0 | 0/1 0 | 0/1 3 | 0/1 0 | 0/1 4 | 0/1 3 |
| skeleton-2 | 0/1 1.9 | 0/1 1.9 | 0/1 19 | **1**/1 33 | 0/1 8 | 0/1 3 |
| skeleton-4 | 0/1 3.3 | 0/1 3.8 | **1**/1 24 | **1**/1 25 | 0/1 8 | **1**/1 33 |
| creeper-2 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| creeper-4 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| spider-2 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 2 | 0/1 0 |
| spider-4 | 0/1 0 | 0/1 0.9 | 0/1 0 | 0/1 20 | 0/1 0 | 0/1 0 |
| phantom-2 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| phantom-4 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 | 0/1 0 |
| witch-2 | 0/1 2 | 0/1 1 | **1**/1 28 | 0/1 29 | 0/1 1 | 0/1 2 |
| seal-5 | 0/1 9.8 | 0/1 13.8 | 0/1 33 | 0/1 0 | **1**/1 23 | **1**/1 28 |
| mixed-4 | 0/1 1.9 | 0/1 0 | 0/1 10 | **1**/1 26 | 0/1 0 | 0/1 8 |
| mixed-8 | 0/1 15.9 | **1**/1 27.9 | 0/1 12 | **1**/1 29 | 0/1 3 | 0/1 13 |
| act-goto | 0/1 0 | 0/1 0 | 0/1 9 | 0/1 27 | 0/1 8 | 0/1 10 |
| act-mine | 0/1 1.9 | 0/1 1.9 | 0/1 11 | 0/1 11 | 0/1 7 | 0/1 0 |
| act-eat | 0/1 3.8 | 0/1 5.2 | 0/1 4 | 0/1 17 | 0/1 12 | 0/1 11 |
| act-landed | 0/1 2.4 | 0/1 0 | 0/1 15 | 0/1 14 | 0/1 5 | 0/1 0 |
| **all** | **0** of 33, 1.4 a run | **1** of 33, 1.8 a run | **4** of 33, 9.5 a run | **6** of 33, 9.8 a run | **1** of 33, 2.7 a run | **2** of 33, 3.6 a run |

**The traces.** The stone kit's `skeleton-4` killed three skeletons and stood at home at 6 to 7 health while the fourth
shot it dead from 10 to 15. In 17 of 26 stone-kit `seal-5` deaths the flight had a leg home in its last 10 s, at 1 to 6
health, the skeletons 12 to 15 from home. The poison tick read as a hit was seen in the stone kit's `seal-5` and the iron
kit's `mixed-8`. The iron kit's `mixed-8` death switched legs every 10 to 20 ticks. Over every flee tick of the screen
the body had the sprint in 13 % of the `away` ticks, 32 % of `home` and 0 % of `far`, and covered 0.18 to 0.20 blocks a
tick (a walk 0.216, a sprint 0.281).

**Before and after** (the five rules off, then on, alternating, 5 runs a side a chunk, two chunks,
`MOBS_AB_RULE=legHold,archerDuel,fleeLong,poison,shooterHome`; the `off` side is the code before the rules). Rows marked
(r) were measured again from rest (decision 63: the gauntlet with every run from rest, 10 a side over both servers, the
later rules off on both sides via `MOBS_RULES`, 0 harness reruns); their first numbers follow the table.

| kit, time | cell | off: deaths, damage a run | on: deaths, damage a run |
|---|---|---|---|
| stone, night | `skeleton-4` | **6** of 10, 20.3 (r) | **0** of 10, 18.5 (r) |
| stone, night | `seal-5` | **10** of 10, 25.3 (r) | **5** of 10, 28.9 (r) |
| stone, night | `mixed-8` | **3** of 10, 28.6 (r) | **2** of 10, 26.6 (r) |
| stone, night | `act-goto` | 0 of 3, 6.0 | 0 of 3, 1.3 |
| stone, night | `act-eat` | 0 of 3, 10.3 | 0 of 3, 11.3 |
| stone, day | `seal-5` | **7** of 10, 23.9 (r) | **0** of 10, 20.2 (r) |
| iron, night | `mixed-8` | 0 of 10, 21.9 | 0 of 10, 27.1 |
| iron, night | `seal-5` | **4** of 10, 17.5 (r) | **0** of 10, 17.4 (r) |
| none, night | `witch-1` | **10** of 10, 26.9 (r) | **5** of 10, 29.3 (r) |
| none, night | `skeleton-4` | **9** of 10, 26.7 (r) | **1** of 10, 22.8 (r) |
| none, night | `pillager-1` | **10** of 10, 24.5 (r) | **9** of 10, 27.5 (r) |
| live, night | `mixed-8` | 0 of 10, 26.8 | 0 of 10, 21.7 |

First measured (off; on): stone `skeleton-4` 8, 22.2; 0, 18.8; stone `seal-5` 10, 24.1; 2, 25.3; stone `mixed-8` 6,
26.5; 1, 16.1; stone day `seal-5` 6, 21.5; 1, 15.3; iron `seal-5` 7, 22.4; 3, 19.4; no-kit `witch-1` 9, 25.1; 2, 28.1;
no-kit `skeleton-4` 7, 24.6; 3, 22.9; no-kit `pillager-1` 10, 26.6; 6, 27.2. Over the eight rows the rules take the
deaths from 59 of 80 to 22 of 80 (first 63 to 18); the stone `seal-5` and the no-kit `witch-1` and `pillager-1` rows keep
more deaths on the `on` side than first measured, the stone `mixed-8` row's `off` side fewer.

The live kit with the rules on, every cell once by night: 0 deaths in 33, 1.4 damage a run (the code before: 0 of 99,
1.3 a run). The iron kit's `mixed-8` damage is the witch's poison landing or not (29 to 30 in the runs it landed, 1.4 to
4.7 in the others; 7 of 10 off, 9 of 10 on), not a floor: no flee in 8 of 10 runs either side. Its off side in the series
before the last change died 3 times in 10.

**How the rules came in** (the same A/B, 5 or 10 runs a side, the stone kit by night unless it says otherwise; `off` is
the code before the rules each time):

| step | rows | off | on |
|---|---|---|---|
| `legHold`, `archerDuel` | `skeleton-4`; `seal-5` (10 a side) | 5 of 10; 10 of 10 | 3 of 10; 7 of 10 |
| and `fleeLong` | `skeleton-4`; `seal-5` (5 a side) | 5 of 5; 5 of 5 | 2 of 5; 2 of 5 |
| `fleeLong` alone, the other two on | `skeleton-4` (5 a side) | 2 of 5 | 1 of 5 |
| the three | iron `mixed-8` (5 a side) | 0 of 5 | 1 of 5: poisoned to 1.2, then a duel with a skeleton at 2 to 4 (the poison tick read as a hit) |
| `poison`, `shooterHome` (first form), the three on | `seal-5` (10 a side) | 9 of 10 | 5 of 10 |
| all five, the duel's floor of 5, low health counting the poison, the at-home flee from witches too | `seal-5`; `skeleton-4`; iron `mixed-8`; stone `mixed-8` (10, 10, 10, 5 a side) | 10; 6; 3; 0 | 5; 1; 0; **2 of 5** |
| the last change: low health the health itself, the at-home flee from archers only | the before-and-after table | | |

The step before the last made the stone kit's `mixed-8` worse: poisoned, its low health counted 1, so it fled from the
witch who poisoned it in 4 of 5 runs (1 of 5 off); she walked after it at 12 to 15 blocks and her harming killed it at 1
health 100 and 150 blocks out.

**Not taken.** `archerSprint` (the approach to an archer sprinting), `skeleton-4`, 5 runs a side: the fights cleared in
17.6 s against 15.1, damage 20.6 against 14.6, 1 death against 0. **`sealIn` with the rules** (the seal alone A/B'd,
`legHold` and `archerDuel` on, the stone kit's `seal-5` by night, 5 a side): 4 deaths of 5 off, 2 of 5 on, and both
runs in which it sealed lived; the measured case for turning it on with an early kit, n 5, flat ground only.

**The `!test mobs` clear.** Before the server count, a `bare` series cleared a run `cleared in 7.6 s` after a flee of
96 blocks with its mobs alive.

## Open points: early-game kits

- **The bar (no death under every activity) is not met for the early kits.** On the final code the stone kit still died
  2 in 10 in `seal-5` by night, 1 in 10 in `mixed-8` and in `seal-5` by day; the iron kit 3 in 10 in `seal-5`; the `none`
  kit 2 to 6 in 10 against one witch, four skeletons or one pillager. The remaining deaths: the witch's harming (6, which
  armour does not reduce) while guard fights her at 6 or 7 health with skeletons shooting (the iron kit, 2 of 3); arrows
  while the poison holds the bot at 1 to 4 (the archer duel's floor leaves it to the flight on foot, which archers
  outrange); a witch who walks after a far flight and throws harming at 1 health 150 blocks out; once a home leg that ran
  past a skeleton 5 to 10 off. A bot with no blade has no answer to archers in the open but distance; the seal-in is the
  measured one and it ships off. Open: keeping out of a witch's throw at 6 health or under.
- **Not run on the Realm.** The early kits cannot be set up there (no cheats), so `!test mobs` has no kit option.
- The rows are flat grass, guard radius 16, home on the spot; cliffs, caves and water are not in them.

## Measured: witches and arrows under poison

Decisions 39 to 44; how the rules work: docs/dev/pve.md "Witches and arrows under poison". bds-pve and bds-gaunt (BDS
1.26.60, normal difficulty), the gauntlet with the early kits, 2026-11-16.

**Clean cells.** On 2026-11-16, 10 spots were not clean: one with oak planks at feet and head (a seal-in's wall), four
filled with stone to head height. Proof: pve-combat four runs (13 cases each), pve-testmobs two runs (8 of 8 each), 21
gauntlet logs: no `inWall` or suffocation anywhere, 0 harness reruns in the gauntlet. The pve-combat runs that failed
failed on non-harness cases (the leftover flight, once; a kit bite in the weapon-pull case, fixed with full food).

**The rows that still killed** (the code of decisions 32 to 38, 10 runs a side; deaths, mean damage a run, the median of
each run's lowest health):

| kit, time | cell | deaths | damage | lowest (median) |
|---|---|---|---|---|
| stone, night | `seal-5` | **4** of 10 | 25.4 | 1 |
| stone, night | `mixed-8` | **3** of 10 | 28.5 | 1 |
| stone, night | `witch-2` | 0 of 10 | 3.7 | 19 |
| iron, night | `seal-5` | 0 of 10 | 19.0 | 8.6 |
| none, night | `witch-1` | **2** of 10 | 23.2 | 1 |
| none, night | `witch-2` | **2** of 10 | 21.8 | 1 |
| none, night | `skeleton-4` | **2** of 10 | 21.4 | 5 |

With the `off` sides of the A/B series below (the same code) the stone kit's `seal-5` died 8 times in 30 and its
`mixed-8` 4 times in 30. The traces: the way home past the archer killed all three stone `mixed-8` deaths, two of four
stone `seal-5` deaths, one of the two `none` `skeleton-4` deaths and one `none` `witch-1` death; the bite in the witch's
reach both `none` `witch-2` deaths; the witch first with archers shooting two of four stone `seal-5` deaths. bds-pve
sends a skeleton 24, 40 and 56 blocks off and not one 72, 88 or 104 off (pve-m5 `range`).

**Each rule on its rows** (5 runs a side a chunk, the other rules as they were then; deaths, mean damage, lowest median):

| rule | kit, cell | off | on |
|---|---|---|---|
| `shooterWay` (no memory yet) | stone `mixed-8` | 1 of 10, 21.8, 1.5 | **0** of 10, 24.6, 1 |
| `shooterWay` (no memory yet) | stone `seal-5` | 3 of 10, 24.7, 1 | **0** of 10, 24.9, 1 |
| `shooterWay` | none `pillager-1` | 6 of 10, 27.9, 0 | 5 of 10, 27.8, 0.5 |
| `shooterWay` (again) | none `pillager-1` | 6 of 10, 25.9, 0 | 4 of 10, 25.0, 1 |
| `poisonBite` (`shooterWay` on) | none `witch-2` | 0 of 10, 27.4, 1; 24 bites | 0 of 10, **15.7**, 3.5; 3 bites |
| `witchCrowd` (the others on) | stone `seal-5` | 1 of 10, 29.1, 1 | 1 of 10, 28.8, 1 |
| `witchCrowd` (the others on) | iron `seal-5` | 1 of 10, 22.6, 1.6 | **0** of 10, **15.0**, 8.9 |

On the live kit's `mixed-8` an early form of `witchCrowd` (any blade) took the lowest health's median from 5.3 to 1.4 in
5 runs a side.

**Before and after** (`MOBS_AB_RULE=shooterWay,poisonBite,witchCrowd`: the three off then on, alternating, 5 a side a
chunk, one chunk on each server; deaths, mean damage a run, lowest median). Rows marked (r) were measured again from rest
(decision 63); first numbers below.

| kit, time | cell | off | on |
|---|---|---|---|
| live, night | `mixed-8` | 0 of 10, 22.4, 1.6 | 0 of 10, 26.0, 1.3 |
| stone, night | `mixed-8` | 0 of 10, 24.5, 1 | 0 of 10, 24.8, 1 |
| stone, night | `seal-5` | **1** of 10, 24.6, 1 (r) | 0 of 10, 27.6, 1 (r) |
| stone, day | `seal-5` | 0 of 10, 20.3, 2 (r) | **1** of 10, 22.5, 1.5 (r) |
| iron, night | `seal-5` | **1** of 10, 23.5, 1.9 (r) | 0 of 10, 21.1, 1.7 (r) |
| iron, night | `mixed-8` | **1** of 10, 26.7, 1.6 (r) | 0 of 10, 24.6, 1.7 (r) |
| none, night | `witch-1` | **2** of 10, 28.6, 1 (r) | 0 of 10, 24.8, 1 (r) |
| none, night | `skeleton-4` | **3** of 10, 21.5, 2.5 (r) | 0 of 10, 23.5, 4 (r) |
| none, night | `pillager-1` | **7** of 10, 26.6, 0 (r) | **3** of 10, 26.4, 2 (r) |
| none, night | `mixed-8` | 0 of 10, 14.9, 11 | 0 of 10, 14.4, 9.5 |
| stone, night | `act-goto` | 0 of 4, 2.0, 18 | 0 of 4, 4.5, 16 |
| stone, night | `act-eat` | 0 of 4, 14.5, 7.5 | 0 of 4, 12.0, 10.5 |
| stone, night | `skeleton-4` | 0 of 10, 16.8, 7.5 | 0 of 10, 18.7, 4 |

First measured (off; on): stone `seal-5` 1, 25.5, 1; 1, 24.0, 1; stone day `seal-5` 2, 19.9, 1.5; 0, 19.2, 4.5; iron
`seal-5` 1, 20.4, 1.9; 0, 15.6, 12.9; iron `mixed-8` 1, 22.5, 1.5; 0, 17.9, 1.9; no-kit `witch-1` 4, 30.1, 1; 0, 16.4,
1; no-kit `skeleton-4` 4, 21.0, 3.5; 0, 20.0, 5; no-kit `pillager-1` 7 of 12, 27.7, 0; 10 of 11, 27.5, 0. Over the seven
rows 15 deaths in 70 off and 4 in 70 on (first 20 in 72 and 11 in 71). The witch rows' damage gap (30.1 to 16.4) and the
iron `seal-5` lowest median of 12.9 did not come back; the no-kit `pillager-1` row now goes the rules' way (7 to 3),
where it first went the other (7 to 10). Every run of this table and the per-rule table: 0 harness reruns.

- **The live kit** died in none of 20; its damage went up 22.4 to 26.0 and the lowest health's median down 1.6 to 1.3.
  The runs that took the most on either side are the ones the witch's poison landed in (its 1 point a second down to 1,
  then an arrow). `witchCrowd` leaves a netherite sword alone, and the other two act only in a flight below
  `fleeHealth`, which most of the live kit's runs never start: the difference is where the poison landed, not a rule.
- **`pillager-1` with no kit** is the same either way in the first series: the 12 and 11 above with the two `shooterWay`
  series make 19 deaths in 32 off and 19 in 31 on; no poison and no witch there, so `shooterWay` is the only rule that
  can act. With decisions 32 to 38 on: 6 in 10. From rest: 7 of 10 off, 3 of 10 on (the first series ran while a run
  after a death started with the bot walking off its spot).

## Open points: witches and arrows under poison

- **A crossbow with no blade and no armour.** `none` `pillager-1` died in about 6 runs in 10: the pillager follows the
  flight on foot at 9 to 16 and hits 4 at a time; every death's last 10 s are the `far` leg with the pillager in line of
  sight. Running does not outpace it and the bot has nothing to fight it with; cover, a block between, a pillar place
  blocks. (Decisions 45 and 59 answered it for a bot with no blade.)
- **The fight at home against 3 archers and a witch.** The stone kit's one night `seal-5` death on the `on` side: a
  fight at home at 8 to 13 health with three skeletons and a witch; one throw (6) and one arrow (4) are more than the
  margin over `fleeHealth` 8. (Decision 47, `volley`.)
- **A fight among several archers above `fleeHealth`.** In one `none` `skeleton-4` death guard fought a skeleton at 13
  health with three more 4 to 15 off; two arrows took 9 to 0 in under a second. (Decision 47.)
- **The lowest health stays at 1** in many rows on both sides: the poison holds the health at 1 and the rules keep the
  bot alive there, they do not keep it higher.
- **Activities.** Only `act-goto` and `act-eat` with the stone kit were run again (4 runs a side, no death either side).
- **The Realm.** No early kit can be given there; the Realm recipe checks that the rules act and that the live kit's
  series stay clean.

## Measured: archer groups, crossbows

Decisions 45 to 50; how the rules work: docs/dev/pve.md "Archer groups, crossbows". bds-pve and bds-gaunt (BDS 1.26.60,
normal difficulty), the gauntlet, 2026-11-16.

**The traces.** `none` `pillager-1` by night, the code of decisions 39 to 44, 6 runs traced whole (`MOBS_TRACE_ALL=1`):
4 of 6 died (`death.attack.arrow`), 25.8 damage a run. Every bolt that landed did 4.

| part of the run | bolts | ticks there | a bolt every | median ticks between bolts | sprinting |
|---|---|---|---|---|---|
| guard, a fist chasing it | 17 | 1 245 | 73 ticks | 47 | 22 % |
| the flight's `away` leg | 11 | 723 | 66 ticks | 47 | 46 % |
| the flight's `far` leg | 7 | 3 675 | 525 ticks (26 s) | 276 | 38 % |

In these runs no bolt landed from farther than 9.6; the `far` leg's bolts killed at 1 to 6 health.

**Before and after** (`MOBS_AB_RULE=volley,bareArcher`; the `pillager-1` row `bareArcher` alone; the rules off then on,
alternating, 5 a side a chunk, one chunk on each server; deaths, mean damage a run, lowest median). Rows marked (r) were
measured again from rest (decision 68: 10 a side, 5 a side a chunk, `pillager-1` one chunk on each server, `skeleton-4`
both on bds-gaunt, `MOBS_RULES=witchRush=false,milkCure=false,followRun=false`, 0 harness reruns).

| kit, time | cell | off | on |
|---|---|---|---|
| none, night | `pillager-1` | **4** of 10, 25.7, 1 (r) | 0 of 10, 12.7, 13.5 (r) |
| none, night | `skeleton-4` | **1** of 10, 22.6, 4 (r) | 0 of 10, 3.7, 16 (r) |
| none, night | `mixed-8` | 0 of 10, 16.8, 7 | 0 of 10, 0.3, 20 |
| stone, night | `seal-5` | 0 of 10, 29.0, 1 | 0 of 10, 25.2, 1 |
| stone, night | `mixed-8` | 0 of 10, 25.8, 1 | 0 of 10, 25.5, 1 |
| stone, night | `skeleton-4` | 0 of 10, 14.9, 7 | 0 of 10, 8.8, 12 |
| iron, night | `seal-5` | 0 of 10, 23.7, 1.8 | 0 of 10, 20.1, 1.8 |
| live, night | `mixed-8` | 0 of 15, 18.6, 1.8 | 0 of 15, 24.0, 1.1 |

First measured: `pillager-1` **8** of 10, 23.9, 0 against 0 of 10, 2.9, 20 (and the `on` side from rest 0 of 10, 14.3,
11); `skeleton-4` **1** of 10, 19.6, 4.5 against 0 of 10, 2.7, 16.5. The 2.9 and 20 were a harness fault: 8 of those 10
`on` runs came after an `off` run's death and started with the bot walking off its spot, out of the pillager's reach
("Measured: a run starts at rest" below); the same applies to one `on` run of no-kit `skeleton-4` (0 damage after
the one death off; the other 9 took 3.0 a run). Every run of this table: 0 harness reruns. The no-kit rows, stone
`seal-5` and half of stone `mixed-8` ran before two later details of `volley` (the armour term, which is 0 with no
armour, and the cap of 6 on a blamed hit); the other rows ran on the final code.

- **No kit.** With `bareArcher` the bot runs from the first archer in sight at full health and the pillager follows it
  the whole minute, a bolt from 8 to 9.9 blocks about every 18 s. The other mobs of `mixed-8` do not catch a bot that
  runs from 20 health. One more `pillager-1` chunk on the final code (both rules): 4 deaths in 5 off, 0 in 4 on (its `on`
  damage, 2.8 a run, has the same fault: 3 of the 4 came after a death; the last run stopped on a truth-pack timeout, a
  harness error).
- **The Realm's kit with the blades stowed** (`pve-testmobs`, the `bare` cases: a netherite sword moved out of the
  hotbar, the elytra, rockets, `fleeFly` on; `!test mobs skeleton4 1 bare 40s`): with `bareArcher` the bot ran on foot
  from the start, damage 0, lowest health 20, in both cases, and the elytra flee was not asked (it is below 14).
- **On the Realm, the blades stowed** (2026-11-17, `!test mobs skeleton 5 bare` and `pillager 5 bare`, netherite worn):
  with the rule as first merged (a blade in the hotbar only) the bot ran from one archer at 20 health, every run alive
  (damage 0.3 and 0.5 a run) but cleared 0 of 5 each, where `skeleton4 5 bare` had cleared 5 of 5 before.
- **Stone `seal-5` by night** died in neither side of these 20 runs. With `volley` the flight started at a median of 9
  health against 6 (on two runs at 20: four skeletons and a witch in sight before any hit are 22), and the damage fell
  29.0 to 25.2; the lowest health stays at 1.
- **Stone `skeleton-4`**: with `volley` the damage fell 14.9 to 8.8 and the lowest median rose 7 to 12 (four skeletons in
  sight count 16 against no armour before they hit, so the flight can start at 16 rather than under 8).
- **The live kit** died in none of 30; neither rule acted (no line of either in the bot's log of a third chunk,
  `GAUNT_VERBOSE=1`). The damage is where the witch's poison landed: 9 of 15 runs off and 13 of 15 on took more than 10
  from it, the others 0.9 to 10 in all.
- **The witch's distance on the live kit.** On the Realm the poison of one splash lasted longer than before (4 of 5
  runs), so whole-run traces of the live kit's `mixed-8` with decisions 40 to 43 off and on (5 runs a side): poisoned in
  3 of 5 runs either way; 6, 27 and 28 poison hits off, 14, 28 and 28 on; the witch at 1.8 to 6.8 blocks in the 30
  ticks before the poison started off, 2.7 to 4.3 on; the median distance to her while the fight had her as its target
  7.8 off, 7.3 on. No sign that the bot fights her from closer with those rules; how long one splash poisons depends on
  how near it lands.

**The flank case.** `PVE_FLANK_GEAR=keep`, 15 runs a side, no failure: one of 60 zombies took 8 hits at 2.8 where the
rest took 4 or 5 at 4.1 to 4.6. `PVE_FLANK_GEAR=diamond` (1.1 to 1.3 a hit): 0 and 1 of 2 zombies dead after 1 202
ticks in 2 of 2 runs, the log showing the flight starting at 6 health in the middle of the pair. With the fix and the
diamond zombie: 8 of 8 runs both dead (194 to 307 ticks), no flight.

## Open points: archer groups, crossbows

- **Ground other than flat grass.** On a hillside, in a ravine or in a forest the run may be slower or the line may break
  sooner; not measured.
- **Activities with no blade.** `bareArcher` starts the flight from full health whatever the bot is doing, so a job done
  with no blade stops while an archer is in sight within 16. No activity was run with the `none` kit; the stone kit's
  activity rows have a blade and were not run again.
- **`volley` against deaths.** The one stone `seal-5` death by night did not come back on either side (0 of 20), so what
  `volley` is shown to do is start the flight earlier (median 9 against 6) and lower the damage (29.0 to 25.2, iron
  `seal-5` 23.7 to 20.1), not save a run that died.
- **The lowest health stays at 1** with the witch's poison, on both sides, for the stone and iron kits.
- **The flight during a fight called directly.** How a fight started by a skill (not by guard) ends when the flight
  starts was not changed; the flank case keeps the bot out of the flight.
- **The Realm.** No early kit can be given there; the rules' effect on deaths is measured on the test servers only.

## Measured: the live kit's margin

Decisions 51 to 57; how the rules work: docs/dev/pve.md "The live kit's margin". bds-pve and bds-gaunt (BDS 1.26.60,
normal difficulty), the gauntlet by night, `MOBS_POISON_WAIT=1` and `MOBS_TRACE_ALL=1`, 2026-11-16. One `seal-5` series
without the poison wait read a median lowest health of 12 with the poison still on.

**Where the health goes** (the code of decisions 45 to 50, 15 runs a cell):

| cell | deaths | damage a run | poison | harming | arrow | melee | lowest median (p10) | poisoned |
|---|---|---|---|---|---|---|---|---|
| `mixed-8` | 0 | 21.0 | 16.7 | 2.7 | 1.3 | 0.2 | 1.7 (1.1) | 13 of 15 |
| `witch-1` | 0 | 0 | 0 | 0 | 0 | 0 | 20 (20) | 0 of 15 |
| `witch-2` (13 runs) | 0 | 24.5 | 24.5 | 0 | 0 | 0 | 1 (1) | 11 of 13 |
| `seal-5` | 0 | 28.7 | 26.5 | 0.3 | 1.8 | 0 | 1.2 (1) | 15 of 15 |

`mixed-8`: in 10 of 15 runs the health went under 6; 6 of them stood at home with nothing running, 2 were walking home, 1
was in the flight's `far` leg, 1 in guard's fight with the witch. `witch-2`: all 11 runs under 6 stood at home;
`seal-5`: 13 of 15 (1 in the `far` leg, 1 in guard). Only 2 of 15 `mixed-8` runs saw no potion before she died.

**Before and after** (15 runs a side; deaths, mean damage a run, the median of each run's lowest health and its 10th
percentile, poison included). `witchRush`: `MOBS_AB_RULE=witchRush`, off then on, alternating, 5 a side a chunk over both
servers (`witch-1` and `witch-2` in larger chunks; `witch-2` has 16 off). `milkCure`: `MOBS_MILK=2` and
`MOBS_AB_RULE=milkCure`, with `witchRush` on both sides.

| cell | before | `witchRush` | `witchRush`, 2 buckets, `milkCure` off | `witchRush` and `milkCure` |
|---|---|---|---|---|
| `mixed-8` | 0 of 15, 21.0, 1.7 (1.1) | 0 of 15, 7.1, 18.8 (1.1) | 0 of 15, 15.1, 6.5 (1) | 0 of 15, 4.1, 18.4 (11) |
| `witch-1` | 0 of 15, 0, 20 (20) | 0 of 15, 0, 20 (20) | - | - |
| `witch-2` | 0 of 16, 22.0, 1 (1) | 0 of 15, 29.0, 1 (1) | 0 of 15, 23.2, 1 (1) | 0 of 15, 3.0, 17 (17) |
| `seal-5` | 0 of 15, 28.7, 1.2 (1) | 0 of 15, 17.9, 1.3 (1) | 0 of 15, 16.2, 1.2 (1) | 0 of 15, 4.5, 17.9 (11.9) |

No run of these 211 died; no harness rerun. After the move to minecraft-data 3.119.0, one more `mixed-8` chunk with both
rules as one A/B (`MOBS_AB_RULE=witchRush,milkCure`, 2 buckets, 5 a side): off 0 of 5, 24.1, 1.9 (1.2); on 0 of 5,
4.5, 19.1 (11.1).

- **`mixed-8` with the rush.** She died at a median tick 86 (63 to 289) against 225, before her first potion in 9 of 15
  runs against 2; poisoned runs 13 to 4 of 15. The third column is the same code again (its milk is not drunk): poisoned
  8 of 15, lowest median 6.5. Over the 30 rush runs, 12 were poisoned against 13 of 15 before; where a potion lands it
  still takes the bot to 1 or 2, so the 10th percentile does not move without milk.
- **`seal-5`.** The rush cut the poisoned runs 15 to 9 of 15 and the damage 28.7 to 17.9; the median of the lowest
  health stays about 1. Her fight starts at a median tick 33 (20 to 36) against 6 to 11 in `mixed-8`; with the rush she
  died at a median tick 91 against 125, before her first potion in 5 of 15 runs against 0.
- **`witch-2`.** Every run was poisoned (13 of 16 before) and the damage rose 22.0 to 29.0 (a splash that lands nearer
  poisons longer); the lowest health was 1 on both sides; milk takes it to 3.0.
- **Milk.** Drunk in 6 of 15 `mixed-8` runs, 5 of 15 `seal-5` runs and 15 of 15 `witch-2` runs, one bucket a run every
  time. With it no run went under 6 in any cell; the 10th percentile of the lowest health rose from 1 to 11 or more.
- **The early kits** (2026-11-17, `MOBS_AB_RULE=witchRush,milkCure`, 10 runs a side by night): 0 deaths in all 140. Off
  and on, damage and lowest median: no kit `pillager-1` 13.0, 11 and 14.0, 12; `skeleton-4` 4.3, 16 and 4.8, 16;
  `mixed-8` 0 and 0; stone `seal-5` 17.3, 1 and 21.5, 1; `mixed-8` 27.8, 1 and 26.2, 1; `skeleton-4` 8.5, 12 and 5.7,
  12; iron `seal-5` 18.1, 8.6 and 19.7, 1.5. The two sides run the same code for these kits. The no-kit `pillager-1`
  damage is 13 to 14 also with the code before (8 runs: 14.1 a run, no death); the 2.9 of decision 45's first table was
  the harness's.
- **The Realm recipe's reference** (the test servers, whole runs): the rush 35 to 140 ticks; lowest median 18.8 with the
  rush against 1.7 before.

## Open points: the live kit's margin

- **`witch-2` with the rush alone.** Two witches throw at once; the rush kills the first in time and the second's poison
  lands. The lowest health stays at 1 there without milk.
- **The `seal-5` lowest health without milk** is still about 1.
- **Holding the ground at 1 to 4 health.** With the reflex on, `holdGround` (decision 23) keeps the bot fighting 1 to 3
  melee mobs instead of the flight at low health. In 229 whole-run traces of the live kit, 98 runs went to 4 or under
  and none had a melee mob within 8 at any of those ticks: the low health came from the poison after the fights. Whether
  the hold should yield under some health is not measured.
- **The Realm.** None of the rows ran there.
- **Ground.** All rows ran on the gauntlet's flat cells; on broken ground the rush is no faster than the code before.

## Measured: a run starts at rest

How the gauntlet keeps it: docs/dev/pve.md "A run starts at rest". bds-pve and bds-gaunt (both BDS 1.26.60.6, normal
difficulty; the containers date from 2026-10-30 and were not recreated, so the compose files' 1.26.65.1 had not taken
effect for the runs of decisions 45 to 57 either), the gauntlet, no kit, `pillager-1`, by night, whole-run traces,
2026-11-17. No change to the bot.

**The same cell, runs that follow a run that lived** (`bareArcher` on, no A/B):

| code | runs | deaths | damage a run | lowest median |
|---|---|---|---|---|
| `bareArcher` on its own base (before the stack move) | 5 | 0 | 11.2 | 14 |
| `bareArcher` as merged | 10 | 0 | 11.5 | 13 |
| the code after the home-chest milk change | 10 | 0 | 13.8 | 10 |

The bot's code and the servers gave the same number; the order of the runs did not. The same A/B on the later code with
the gauntlet as it was, 10 runs a side over both servers: off 8 deaths, 25.4, 0; on 0 deaths, 3.3, 20, with 7 of 10 `on`
runs taking no damage (decision 45's first table: 8 deaths, 23.9, 0 and 0 deaths, 2.9, 20). By the run before:

| `on` runs | old gauntlet: runs | bolts a run | damage a run | decision 45's rows: runs | damage a run |
|---|---|---|---|---|---|
| after an `off` run that died | 8 | 0.3 | 0.9 (7 with none) | 8 | 1.8 (6 with none) |
| after an `off` run that lived | 2 | 3.5 | 13.0 | 2 | 7.5 |

The early-kit rows of decision 57 ran `MOBS_AB_RULE=witchRush,milkCure`, where both sides are the same code for a bot with
no kit; its no-kit runs never died, so no run there started off its spot.

**The flight with no blade, from rest** (25 runs, each after a run that lived): 184 to 263 blocks in the minute, `flee:
gave up (60 s)` in every run; 82 bolts landed, all on the `far` leg, all from 8.0 to 9.9 blocks, one every 358 ticks:
3.3 a run, 12.4 damage, no death.

**The start rule.** Before the wait for a death in the cleanup it caught one run in 21 (12.6 off its spot, after a death
that came just past a run's 60 s); the final series had none. The row again, `MOBS_AB_RULE=bareArcher`, off then on, 5 a
side a chunk, one chunk on each server: no kit `pillager-1` off **6** of 10, 27.4, 0; on 0 of 10, 14.3, 11. Every run
started on its spot with nothing running and the pillager at 7.0. The 6 `on` runs right after a death took 14.5 a run,
the 4 after a run that lived 14.0. With the first version of the start rule (no wait for a death in the cleanup; the run
it caught was run again): off 6 of 10, 27.7, 0; on 0 of 10, 11.7, 12.5.

## Open points: a run starts at rest

- **The run does not shake the pillager.** It follows for the whole 60 s and about 250 blocks and lands a bolt every
  18 s; at the end of the flight (`gave up`) guard takes it up again with a fist. (Decisions 58 to 69.)
- Only the runs right after a death started off their spot; the A/B rows with deaths on both sides were run again from
  rest (decisions 63 and 68).

## Measured: losing a following archer

Decisions 58 to 63; how the rules work: docs/dev/pve.md "Losing a following archer". bds-pve and bds-gaunt (both BDS
1.26.60.6, normal difficulty, not recreated), the gauntlet with every run from rest, by night, whole-run traces,
2026-11-17.

**The long case** (no kit, `MOBS_SECONDS=240`, the code before these rules with `bareArcher` on, 10 runs a cell):

| cell | deaths | damage a run | lowest median | flights given up (60 s) | end: blocks from the spot (median, range) | home again |
|---|---|---|---|---|---|---|
| `pillager-1` | **9** of 10, at 66 to 137 s (median 101) | 29.9 | 0 | 11 | 389 (281 to 557) | 0 of 10 |
| `skeleton-4` | 0 of 10 | 7.6 | 15.5 | 14 | 59 (2 to 100) | 2 of 10 |

- **The pillager.** About 250 blocks a minute, 8 to 15 behind, a bolt about every 15 s. At the give-up guard fist-chased
  it in 7 of 11 cases (44 damage over the 11 give-ups in the 5 s after them). 9 runs died in the second minute on the
  second flight; the one that lived had the pillager walk off at the start.
- **The skeletons** (movement 0.25 against the pillager's 0.35, about a sprint) stay 15 to 40 off and are reported gone
  at 121 to 215 s in 8 of 10 runs. After the first flight's minute the bot stands 55 to 100 out (84 s idle a run) and
  flips `home -> far` 43 times over the 10 runs. (First written as a despawn at random 32 or more out; not a despawn,
  decision 64.)

**Each rule on its rows** (from rest, by night, 120 s a run; `MOBS_AB_RULE=<rule>`, off then on alternating, 2 or 3 a
side a chunk over both servers; deaths, mean damage a run, lowest median):

| rule (the others) | kit, cell | off | on |
|---|---|---|---|
| `followRun` (`bareArcher` on) | none `pillager-1`, 10 a side | **6** of 10, 28.2, 0 | 0 of 10, 9.7, 13.5 |
| `followRun` | none `skeleton-4`, 10 a side | 0 of 10, 6.7, 16 | 0 of 10, 1.9, 20 |
| `sprintJump` (`followRun` on) | none `pillager-1`, 15 a side | 0 of 15, 13.7, 11 | 0 of 15, **2.7**, 17 |
| `sprintJump` (`followRun` on) | none `skeleton-4`, 10 a side | 0 of 10, 8.5, 16 | 0 of 10, 4.0, 16.5 |
| `craftBlade` (`followRun` on) | `mats` `pillager-1`, 15 a side | 0 of 15, 13.8, 10 | 0 of 15, **5.3**, 13 |
| `craftBlade` (`followRun` on) | `mats` `skeleton-1`, 8 a side | 0 of 8, 5.8, 20 | 0 of 8, 3.5, 16 |

`mats` is the `none` kit with 4 cobblestone, 2 sticks and 4 oak planks. One harness run (not at rest) in the first
`followRun` series was run again; none in the others. The `followRun` rows are the rule after its fix; the `sprintJump`
and `craftBlade` rows ran with `followRun` as first built.

- **`followRun`.** With the legs to `FLEE_FAR` the body sprinted on 34 % of the `far` leg's ticks (0.220 blocks a tick)
  and 91 bolts landed in 16 runs; with the long leg 67 % (0.247) and 46 in 17. At the minute's end guard took the body
  for a fist chase after 14 of the `off` side's 16 give-ups; with the rule after 3 of 18 (the pillager out of sight at
  that tick). The pillager still follows (median 11.4 either side). As first built: the `home` leg in 14 of 17 `on`
  runs, 34 legs, the pillager a median 13 off (`far -> home (home clear), nearest threat 16.6`, then `home -> far` at
  10.9 within 0.75 s); `pillager-1` 16 a side 7 of 16, 27.7, 1 against 0 of 16, 12.4, 11; `skeleton-4` 10 a side 0,
  5.4, 16 against 0, 4.4, 16. With the fix, after the `on` side's 10 give-ups guard started a fight within 1 s 4 times
  (the pillager in guard's radius before the flight sees it), with 4 damage in the 5 s after them (`off`: 9 times, 48);
  home legs came only in one run, with the pillager gone from the bot's view. No run on either side got home within the
  2 minutes (`skeleton-4`: 1 of 10 off, 0 of 10 on; the bot ends a median 62 out with the rule against 100).
- **`sprintJump`.** On the `far` leg the body moved at 0.271 blocks a tick against 0.254, the pillager's median distance
  was 14.2 against 11.2, and 3 bolts landed on that leg in 15 runs against 47. The food at the end: a median of 13
  (lowest 13, no run ate) against 16 (every run ate).
- **`craftBlade`.** The sword was in the hotbar 1.7 to 1.9 s after the start in 15 of 15 runs (the table crafted from
  the planks, placed, used, left standing); guard killed the pillager at a median 5.4 s, one or two bolts in. A lone
  skeleton died at a median 5.7 s. As first built, with more archers near: `skeleton-4`, 6 a side, 9.7 to 10.2 damage,
  the lowest median 14.5 to 12.5.

**Not taken.** `coverLeg`: `MOBS_TERRAIN=walls`, `pillager-1`, 90 s: off 0 of 3, 10.3 a run; on **4 of 4** died, at 18
to 34 s. `fleeDoors`: `MOBS_TERRAIN=doors`, the gate the bot left by open at every 5 s sample in 4 of 4 runs, as with it
off; the pillager left the room behind the bot by 11 s in every run (damage 6.5 and 4.8 a run in 40 s). `sealFollowed`:
`pillager-1`, 10 a side: off 0 deaths, 16.7, 9.5; on **4** deaths (70 to 75 s), 17.3, 5.5.

**Decisions 32 to 44 from rest** (decision 63): the corrected rows are in "Measured: early-game kits" and "Measured:
witches and arrows under poison", marked (r).

## Open points: losing a following archer

- **Losing the pillager.** No rule shook it: with `followRun` (and `sprintJump`) it still followed each flight for the
  whole minute at a median 11 to 14 blocks, and the flight still gave up after 60 s. Breaking its line of sight did not
  help on flat ground; a flight that ends inside a closed room needs the gate close to outlive a re-plan.
- **Ground other than flat.** A long leg on a hillside, in a forest or along a cliff has more turns, and the sprint-jump's
  checks (`sprintJumpOk`) were exercised on flat ground only.
- **Getting home.** The rules do not change the way home: with the pillager near the way home (`shooterWay`,
  `shooterHome`) the bot stays out. (Decision 66, `backHome`, walks it home once nothing is near.)
- **`craftBlade` with a table to walk to, an axe, or iron.** Every run crafted a stone sword from the inventory grid's
  table; the wooden and iron recipes, a table already standing, and the craft with a melee mob coming were tested by unit
  tests only. A table left standing on the Realm is a block left in the world.
- **The Realm.** None of the rows ran there; `followRun` acts only with no blade carried, which the live kit never is.
  On the test servers: 0 deaths in 10, 9.7 damage a run.

## Measured: after the flight

Decisions 64 to 69; how the rules work: docs/dev/pve.md "After the flight". bds-pve and bds-gaunt (both BDS 1.26.60.6,
normal difficulty, not recreated), the gauntlet with every run from rest, by night unless a row says day, whole-run
traces, 2026-11-17.

**The long case with `followRun`** (no kit, `MOBS_SECONDS=240`, 10 runs a cell; deaths, mean damage a run, lowest
median; the flights given up (60 s) and what came within 2 s of each; the end; home again within 3 of the spot after 20
or more out):

| cell | deaths | damage a run | lowest median | given up: then a flight, guard, nothing | end: blocks from the spot (median, range) | home again |
|---|---|---|---|---|---|---|
| `pillager-1` | 0 of 10 | 21.8 | 7.5 | 28: 23, 1, 4 | 1 094 (46 to 1 159) | 0 of 10 |
| `skeleton-4` | 0 of 10 | 1.9 | 18.5 | 13: 0, 0, 13 | 22 (1 to 57) | 4 of 10 (141 to 234 s) |

Before `followRun`: `pillager-1` 9 of 10 deaths, 29.9, 0, 389 out, 0 home; `skeleton-4` 0, 7.6, 15.5, 59 out, 2 home.

- **The pillager.** Each flight gives up after its minute about 290 blocks on (median 291 of 28; 46 to 301), and the
  next starts at once: about 1 100 blocks in four minutes. It keeps a median 12 to 14 behind in every minute; the bolts
  land through the run (10, 15, 18 and 14 in minutes one to four over the ten runs, 5.7 a run). In the 5 s after the 28
  give-ups the bot took 29 damage. The food falls to a lowest median of 12 (lowest 9); the bot eats its bread on the long
  leg. In 2 of 10 runs the pillager dropped back on its own (once from 30 s, once from 160 s) and was reported gone 44 to
  119 s later.
- **The skeletons** stay 18 to 30 from the bot and 20 to 48 from the spot; the bot stands where the flight left it (133 s
  idle a run) and gets home only on a later flight's own home leg (4 of 10).
- **The flips.** 120 `home -> far` flips over the ten `skeleton-4` runs (before `followRun`: 43); 117 with the nearest
  skeleton 22 to 24 off and none within 24 when the home leg began, the other 3 `shooterHome`.

**What ends the chase** (240 s a run, no kit):

| case | runs | deaths | damage a run | lowest median | the pillager's distance (median by minute) | runs it dropped back |
|---|---|---|---|---|---|---|
| night, 16 bread (the long case) | 10 | 0 | 21.8 | 7.5 | 12 to 14 | 2 |
| noon, 16 bread (`MOBS_TIME=day`) | 3 | 1 (170 s) | 25.7 | 1 | 9 to 13 | 0 |
| night, no food (kit `empty`) | 5 | **5** (167 to 224 s) | 23.4 | 0 | 12 to 13 | 0 |

At noon one run died at 170 s on its eighth bolt (`shooterWay` kept it out at 4 health). With no food the food fell to 6
at 156 to 201 s, the bolts came 8 to 30 s apart against about 30 before, and every run died 11 to 57 s later.

**Each rule on its rows** (from rest, by night; `MOBS_AB_RULE=<rule>`, off then on, one a side a chunk (`backHome`) or two
(`followHome`), the chunks over both servers, the other rules as shipped; deaths, mean damage a run, lowest median; home
again):

| rule | kit, cell | off | on |
|---|---|---|---|
| `backHome` | none `skeleton-4`, 240 s, 10 a side | 0 of 10, 2.6, 16.5; home 1 of 10 | 0 of 10, **1.2**, 20; home **8** of 10 |
| `backHome` | none `pillager-1`, 240 s, 10 a side | 0 of 10, 22.8, 7; home 0 of 10 | 0 of 10, 23.3, 8; home 1 of 10 |
| `followHome` | none `pillager-1`, the doors room, from 24 out, 120 s, 6 a side | 0 of 6, 11.3, 11; home 0 of 6 | 0 of 6, 5.8, 18; home **6** of 6 |
| `followHome` | none `pillager-1`, flat, from 24 out, 120 s, 4 a side | 0 of 4, 3.8, 16.5; home 1 of 4 | 0 of 4, **18.8**, 8.5; home 4 of 4 |

`MOBS_HOME_WAIT=1` on the `backHome` rows; `MOBS_TERRAIN=doors` is the roofless room (cobblestone 4 high, 12 from the
spot each way, a closed fence gate in each side), the run starting 24 east of the spot, outside the east gate, with home
ahead of the bot and the pillager summoned round it. 0 harness reruns; three `backHome` chunks ended on a truth timeout
(two at once, one on each server, and one later on bds-gaunt) and were run again, the run each had written set aside.

- **`backHome` with skeletons.** `home -> far` flips 160 to 8 over the ten runs. `flee: not home yet: an archer or a witch
  within 16 of the way home` (or `of home`) held the walk 26 times over the ten runs; then 9 walks in 8 runs, a median
  10 s to the home point, no damage on any. Home in 8 of 10 at 82 to 175 s (median 125); the two that stayed out were
  held by a skeleton near home or the way and then flown from again (one still in a flight at the end). The `off` side
  got home in 1 of 10, at 190 s, on a later flight's home leg.
- **`backHome` with the pillager.** 37 flights against 38 over the ten runs, 28 give-ups against 29, the bot about 1 120
  out at the end on both sides. In 1 of 10 `on` runs the pillager had dropped back by the first give-up (60 s), and the
  bot walked the 275 blocks home in 52 s with no damage; in the one `off` run where it dropped back the bot stood 346 out
  to the end.
- **`followHome`.** In the room the bot was on the home point 8 to 9 s after the start in every run, the gate it came in
  by shut behind it within 5 s in 5 of 6 (7 of 8 with two runs of a first look), and the pillager stood outside the
  walls. In the sixth the gate stayed open: two bolts on the way in, the pillager inside by 11 s, two more took the bot
  to 6 and a new flight ran it out of the room (27 damage). On flat ground the bot was home at 5 to 6 s with the
  pillager following and nothing between: 18.8 a run against 3.8 for the long leg away.
- **`archerNearWay`.** On bds-pve, in a `pve-m9` run with `backHome` off on both sides, the pillager dropped back past 24
  and 14 samples (100 ms apart) of the home leg had it within 24. `pve-m9`, five runs one at a time on bds-pve,
  `M9_TRACE=1` and the bot's log on: 5 of 5 on the code before the check, 5 of 5 with it. The earlier runs before the
  check, with a gauntlet chunk on the other server: 3 of 5, the 2 failures with no second flight (the pillager dropped
  back past 24 on a short `far` leg and was not seen again within the 75 s the case waits). In none of the ten later runs
  did the pillager drop back, so the check acted in the unit tests only (m10-rules).
- **Not taken: ending the flight once no archer follows within 24** (2 runs): 26 and 34 flights a run, the bot 449 and
  572 blocks out, home in neither (off: 1 of 2). **The first build of `backHome`** walked in 1 of 5 `on` runs (after a
  second flight that started farther out).

**Decisions 45 to 49 from rest** (decision 68): the corrected rows are in "Measured: archer groups, crossbows", marked
(r).

## Open points: after the flight

- **Losing the pillager.** Nothing ended its chase: not distance, not daylight; hunger ended the bot. With 16 bread the
  bot lives the four minutes but runs about 1 100 blocks from home, and `backHome` cannot walk it back while the pillager
  follows (home in 1 of 10, the run where it dropped back).
- **A closed door behind the flight.** `followHome` reaches home with the pillager following, but the gate close is asked
  of the walk and a flight's re-plan drops it (decision 62). On the home leg, which is not re-planned, the gate was shut
  within 5 s in 7 of 8 runs; in the eighth it stayed open (not traced). The rule cannot know whether a home has walls, and
  on open ground it is worse.
- **Ground other than flat.** The walk home's checks (a skeleton within 16 of the way) were measured on flat ground only.
- **Why the server reports a skeleton gone.** Not a despawn; not found.
- **The Realm.** None of the rows ran there; both rules act only with no blade carried, which the live kit never is.
- **`archerNearWay` in the gauntlet.** The gauntlet rows were not run again with the check.

## Measured: the reflex in round 2

Decision 15; how the reflex works: docs/dev/pve.md "The reflex". The bar for it on was the live kit's deaths and damage in
`mixed-8` (and every other live-kit cell) not worse than the base code at the same number of runs. On the final code of
round 2, `mixed-8`, 10 runs live and 5 with Knockback II (bds-gaunt and bds-pve):

| series | kit | runs | deaths | damage mean (median) | witch's potions | runs her poison landed (10 or more) | other damage | lowest health (median) |
|---|---|---|---|---|---|---|---|---|
| base code | live | 10 | 3 | 18.0 (18.1) | 8.4 | 4 | 9.6 | 7.9 |
| base code | kb2 | 5 | 0 | 15.6 (11.5) | 8.2 | 2 | 7.4 | 13.5 |
| final, reflex on | live | 10 | 0 | 23.8 (28.6) | 21.7 | 9 | 2.0 | 1.4 |
| final, reflex on | kb2 | 5 | 1 | 17.7 (15.6) | 14.6 | 4 | 3.1 | 6.4 |
| final, reflex off (then the default) | live | 10 | 1 | 25.4 (27.7) | 18.7 | 9 | 6.8 | 1.5 |
| final, reflex off (then the default) | kb2 | 5 | 0 | 19.8 (23.2) | 14.5 | 4 | 5.3 | 3.5 |

The reflex took the damage from everything but the witch from about 7 to about 2 a run and had 1 death in 15 against the
base's 3, but the damage was worse and Knockback II died once: not met, so it shipped off then. The witch's poison decides
the damage: it takes the health down to 1 whatever else happened, so a run is about 2 or about 25 by whether it landed.
Over all the round-2 series it landed in about 7 runs of 10 with the reflex on and about 4 of 10 on the base code and with
the reflex off in round 1; the round-2 witch rule (closing on her) brings it on with the reflex off too (9 of 10 above).
Every round-2 death with the reflex on was the witch's harming at low health; the one death with it off was a zombie
catching a bot that ran at 1 health with nothing striking behind it. A strike's lowering of the shield killed nobody: 0
of the 5 arrows in the died runs came within 16 ticks of a reflex strike. Her poison landed in 9 of 13 live-kit `mixed-8`
runs with the reflex on against 6 of 15 with it off (the potion side step, decision 14).

## Measured: the gauntlet, rounds 1 and 2

The harness: docs/dev/pve.md "The gauntlet". 33 cells a kit (31 in round 1). Columns: `r1 before` the code before decision
1 (`bare`) and round 1's code with the reflex off (`live`, `kb2`); `r1 after` round 1's defaults; `final` the defaults of
round 2 (the reflex, the dodge, the elytra flee and the seal-in off); `bare final, reflex on` the same with `mobReflex` on
(one run of the code a few changes before the last: the targeting and collect changes do not touch a bot with no blade).
Each cell is deaths / damage taken in its 60 s, one run a cell.

| cell | bare r1 before | bare r1 after | bare final (default) | bare final, reflex on | live r1 before | live final | kb2 r1 before | kb2 final |
|---|---|---|---|---|---|---|---|---|
| zombie-1 | 0 / 21 | 0 / 6 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0.7 | 0 / 0 | 0 / 0 |
| husk-1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 3 | 0 / 0 | 0 / 0.7 | 0 / 0 | 0 / 0 |
| baby-1 | **died** / 27 | 0 / 3 | 0 / 9 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| drowned-1 | **died** / 27 | **died** / 22 | 0 / 11 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| zvillager-1 | 0 / 15 | 0 / 3 | 0 / 3 | 0 / 3 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| skeleton-1 | 0 / 17 | **died** / 28 | 0 / 16 | **died** / 34 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| stray-1 | **died** / 31 | 0 / 16 | 0 / 19 | 0 / 23 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| creeper-1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| spider-1 | 0 / 14 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| cavespider-1 | 0 / 0 | 0 / 0 | 0 / 3 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| phantom-1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| witch-1 | **died** / 29 | **died** / 28 | **died** / 24 | **died** / 30 | 0 / 0 | 0 / 0 | 0 / 1 | 0 / 1 |
| enderman-1 | **died** / 21 | 0 / 0 | 0 / 0 | 0 / 7 | 0 / 0 | 0 / 0 | 0 / 8 | 0 / 0 |
| pillager-1 | **died** / 26 | **died** / 26 | **died** / 25 | **died** / 23 | 0 / 0 | 0 / 0 | 0 / 5 | 0 / 0.9 |
| slime-1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1 | 0 / 0 |
| zombie-2 | 0 / 3 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| zombie-4 | **died** / 27 | 0 / 0 | 0 / 15 | 0 / 6 | 0 / 18.1 | 0 / 0.7 | 0 / 13.4 | 0 / 0.7 |
| skeleton-2 | 0 / 32 | **died** / 26 | **died** / 32 | **died** / 27 | 0 / 0.9 | 0 / 0.9 | 0 / 0 | 0 / 0 |
| skeleton-4 | **died** / 27 | **died** / 22 | **died** / 21 | **died** / 26 | 0 / 6.2 | 0 / 2.1 | 0 / 4.4 | 0 / 4.4 |
| creeper-2 | 0 / 10.3 | 0 / 0 | 0 / 9.7 | 0 / 0 | 0 / 0.6 | 0 / 0.9 | 0 / 0 | 0 / 0 |
| creeper-4 | **died** / 20 | 0 / 0 | **died** / 25.7 | 0 / 0 | 0 / 8.1 | 0 / 7.6 | 0 / 0 | 0 / 0 |
| spider-2 | 0 / 2 | 0 / 0 | 0 / 16 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| spider-4 | 0 / 18 | 0 / 6 | 0 / 16 | 0 / 10 | 0 / 0 | 0 / 0 | 0 / 19.9 | 0 / 0 |
| phantom-2 | 0 / 6 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1.5 |
| phantom-4 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 1.5 | 0 / 0 | 0 / 0 | 0 / 0 |
| mixed-4 | 0 / 0 | 0 / 14 | 0 / 18 | 0 / 14 | 0 / 3.1 | 0 / 2.9 | 0 / 4.5 | 0 / 2.1 |
| mixed-8 | **died** / 24 | 0 / 7 | **died** / 25 | 0 / 10 | 0 / 32.2 | 0 / 15.2 | 0 / 27.8 | 0 / 6.1 |
| act-goto | 0 / 23 | 0 / 32 | 0 / 16 | 0 / 31 | 0 / 4.2 | 0 / 0 | 0 / 1.9 | 0 / 0.9 |
| act-mine | 0 / 13 | 0 / 0 | 0 / 23 | **died** / 30 | 0 / 1.4 | 0 / 0.9 | 0 / 5.4 | 0 / 0.9 |
| act-eat | 0 / 19 | 0 / 19 | **died** / 28.1 | 0 / 24 | 0 / 4.2 | 0 / 3.6 | 0 / 6.8 | 0 / 6.4 |
| act-landed | 0 / 7 | 0 / 24 | 0 / 15 | 0 / 13 | 0 / 6.8 | 0 / 0.9 | 0 / 4.7 | 0 / 1.1 |
| witch-2 | - | - | **died** / 26 | **died** / 25 | - | 0 / 2 | - | 0 / 20 |
| seal-5 | - | - | **died** / 26 | **died** / 28 | - | 0 / 15.9 | - | **died** / 24.9 |
| **all** | 10 of 31 / 459 | 6 of 31 / 282 | 9 of 33 / 422 | 8 of 33 / 367 | 0 of 31 / 87 | 0 of 33 / 55 | 0 of 31 / 104 | 1 of 33 / 71 |

Round 2 by kit (one run a cell, the final defaults): `live` 0 deaths in 33, damage 55 (round 1 87 in 31); `kb2` 1 death
(`seal-5`: 4 skeletons and a witch, a harming potion at 4 health; the other 32 cells 0) against 0 in round 1, damage 71
against 104; `bare` 9 of 33 against 10 of 31 before and 6 of 31 with round 1's defaults (the reflex on: with it on again, 8
of 33).

**Repeats on the final code** (10 runs a cell for the live kit, 5 for `kb2` and bare):

| cell, kit, settings | runs | deaths | damage mean |
|---|---|---|---|
| `mixed-8`, live, reflex off (then the default) | 10 | 1 | 25.4 |
| `mixed-8`, live, reflex on | 10 | 0 | 23.8 |
| `mixed-8`, live, base code | 10 | 3 | 18.0 |
| `mixed-8`, kb2, reflex off / on / base | 5 / 5 / 5 | 0 / 1 / 0 | 19.8 / 17.7 / 15.6 |
| `witch-1`, live, reflex off | 10 | 0 | 0 |
| `witch-2`, live, reflex off | 10 | 0 | 0.8 |
| `witch-1`, bare, `mobDodge` on | 5 | 0 | |
| `skeleton-1`, `skeleton-2`, `skeleton-4`, `pillager-1`, `drowned-1`, bare, `mobDodge` on | 5 each | 0 each | |
| `seal-5`, blocks, `sealIn` on, the mobs removed at 100 s | 3 | 0 | 0 inside the shell |
| every cell, bare, `mobDodge` on (the rest default) | 2 each, 66 in all | 2 (`enderman-1`, `act-eat`) | 7.8 (516 in all) |

Bare with `mobDodge` on, the whole gauntlet twice: 2 deaths in 66 runs against 9 in 33 with the defaults. The two deaths
are melee mobs on a fleeing bot: an enderman that teleports next to it (7 a hit, 4 hits), and 3 zombies on a bot that
started at food 6 (`act-eat`: no sprint at 6 or less, so the zombies keep up with the flight at 2 to 3 blocks).

**Idle nights** (dusk to dawn in the open, natural spawning on, normal difficulty, about 550 s), bare with `mobDodge` on: 2
nights, 1 death in each (night 1: 73 damage, hits by spiders 9, zombies 7, skeletons 5, a creeper and a slime; night 2: 63
damage, skeletons 5, spiders 6, zombies 2, creepers 2, a zombie villager 2); round 1, bare with the defaults: 2 deaths in 1
night, 21 of 22 hits by skeletons. The archers are no longer the cause; the melee mobs on a bot that runs at low health
are.

**Hard difficulty** (`MOBS_HARD=1`, the crowds `zombie-4`, `skeleton-4`, `creeper-4`, `spider-4`, `phantom-4`, `mixed-4`,
`mixed-8`, one run each, bds-gaunt for every kit): bare with the defaults died in 4 of 7 (`zombie-4`, `skeleton-4`,
`mixed-4`, `mixed-8`; damage 106); bare with `mobDodge` on in 0 of 7 (damage 85); the live kit 0 of 7 (damage 63, lowest
health 1.4 under 4 creepers); Knockback II 1 of 7 (`skeleton-4`, 26 from arrows through the netherite; damage 52).

**Tasks under attack** (`test/e2e/pve-m1.test.ts`, bare, 3 zombies, bds-pve): a 40-block goto arrived in 8.1 s at 20
health; `!mine sand 12` ended 12/12 done at 20 health; eating from food 6 reached 20 at 20 health. **Friendly fire**: a
second player, a villager, a wolf tamed to that player, a cow, an iron golem and an enderman that had not attacked, held
within 2.2 of the bot for 40 s with 3 zombies coming in: every hit by the bot on the zombies, with the reflex on (the case
turns it on).

## Open points: the gauntlet, rounds 1 and 2

- Bare-handed with the defaults (`mobDodge` off) the archers and the witch still kill (`skeleton-2`, `skeleton-4`,
  `pillager-1`, `witch-1`, `witch-2`); with `mobDodge` on they lived in every repeat, so the dodge is the floor that held,
  and it ships off only because it is steered by hand on flat test ground. A fist does 1 (a skeleton has 20 health, a
  pillager 24, a witch 26 and drinks healing), the hurt time allows 2 strikes a second at best, and an arrow is about 4
  every 3 s from up to 15 blocks: a lone skeleton needs 10 s of contact at the very least while it backs off.
- The bare dig-in does not save `seal-5` (4 skeletons and a witch): the dig times out or is cancelled when the arrows push
  the body more than 1.5 off the column; the shell of blocks does (3 of 3).
- The live kit's `mixed-8` stays at about 1 death in 10: the witch's poison takes the bot to 1 health in 9 of 10 runs
  whatever the reflex does.

## Measured: `bare`

Decisions 28 to 31; how it works: docs/dev/pve.md "`bare`". On bds-pve (`test/e2e/pve-testmobs.test.ts`, the sword in slot
0, rockets and bread in the hotbar, the elytra in the main inventory, `fleeFly` and the guard on, `skeleton4 1 bare 40s`):
the sword was out of the hotbar at every one of 172 looks while the run went, the elytra flee was asked once and flew
(landed 96 blocks off after 7 s, one rocket), and the sword was back in slot 0 with its enchantment after the summary. The
run said `cleared in 7.6 s` although the bot had flown off (the harness counted a mob it no longer saw as gone; it asks the
server since). With every other slot full of cobblestone (the second case of the same file: no free slot at the stow or
the restore) the stow said `netherite_sword 0 <-> 10 (cobblestone)`, the flee was asked and flew as before, and the summary
said `netherite_sword back in slot 0 (exchanged with cobblestone, now in slot 10)`, the enchantment kept and every stack of
cobblestone still there. On the Realm a full inventory once left the sword in the main inventory
(`stays in slot 10 (slot 8 holds gunpowder, no free slot)`) until a later fight's weapon pull, before the exchange.

## Measured: the reflex judged

Decisions 17 to 27; what it showed: docs/dev/pve.md "Judging the reflex on real ground". bds-pve or bds-gaunt (BDS
1.26.60, normal difficulty) unless it says otherwise.

**The reflex, 30 runs a side.** `mixed-8` (zombie, skeleton, creeper, spider, phantom, baby zombie, witch, husk), 60 s,
`MOBS_AB=mobReflex`. Damage is the mean a run; "witch" is her harming and poison; "potions near" the splash potions that
broke within 4 of the bot of those she threw.

| series (code) | kit | side | runs | deaths | damage | witch | other | lowest health (median) | potions near | friendly |
|---|---|---|---|---|---|---|---|---|---|---|
| `final3` (before decision 18) | live | off | 30 | 1 | 20.7 | 14.9 | 5.9 | 3.2 | 26 / 72 | 0 |
| `final3` | live | on | 30 | 0 | 22.4 | 20.5 | 1.9 | 1.3 | 54 / 62 | 0 |
| `final4` (the final code) | live | off | 30 | 4 | 22.0 | 15.3 | 6.7 | 2.0 | 31 / 72 | 0 |
| `final4` | live | on | 30 | **0** | **17.0** | 15.5 | 1.5 | 5.1 | 32 / 42 | 0 |
| bare, `mobDodge` on | bare | off | 30 | 20 | 23.8 | 0 | 23.8 | 0 | - | 0 |
| bare, `mobDodge` on | bare | on | 30 | **0** | **0.3** | 0 | 0.3 | 20 | - | 0 |
| bare, `mobDodge` on (the final code) | bare | off | 30 | 17 | 22.0 | 0 | 22.0 | 0 | - | 0 |
| bare, `mobDodge` on (the final code) | bare | on | 30 | **0** | **1.5** | 0.7 | 0.8 | 20 | 4 / 5 | 0 |

In `final3` the potion side step fired 26 times in 30 runs and did not change her damage; in `final4` she throws 42
potions in 30 runs against 72 and the step fires 0 times. The bare series ran on the code before decision 18, which does
not touch a bot with no blade.

**The final gauntlet** (3 runs a cell, 99 runs a column; deaths / mean damage; live on bds-pve, bare on bds-gaunt). `old
defaults` is the reflex and the dodge off, `defaults` the reflex on (decision 26), `recommended` for a bare-handed bot both
on.

| cell | bare, old defaults | bare, defaults | bare, `mobDodge` on, reflex off | bare, recommended | live, reflex off | live, defaults |
|---|---|---|---|---|---|---|
| zombie-1 | 1/3 7.3 | 0/3 4.0 | 0/3 4.0 | 0/3 2.0 | 0/3 0 | 0/3 0 |
| stray-1 | 1/3 21.3 | 1/3 21.7 | 0/3 0 | 0/3 0 | 0/3 0 | 0/3 0 |
| witch-1 | 3/3 30.3 | 3/3 29.3 | 0/3 17.3 | 0/3 0 | 0/3 0 | 0/3 0 |
| enderman-1 | 0/3 7.0 | 1/3 21.0 | 2/3 16.3 | 1/3 14.0 | 0/3 0 | 0/3 1.2 |
| pillager-1 | 3/3 25.3 | 3/3 26.0 | 0/3 3.7 | 0/3 9.0 | 0/3 0 | 0/3 0.2 |
| zombie-2 | 1/3 17.0 | 0/3 15.0 | 0/3 21.0 | 0/3 11.0 | 0/3 0.7 | 0/3 0 |
| zombie-4 | 0/3 18.0 | 0/3 6.0 | 1/3 17.0 | 0/3 3.0 | 0/3 1.8 | 0/3 0.5 |
| skeleton-2 | 2/3 26.7 | 3/3 28.0 | 0/3 2.7 | 0/3 1.7 | 0/3 0.8 | 0/3 0 |
| skeleton-4 | 3/3 25.7 | 3/3 26.7 | 0/3 5.3 | 0/3 7.0 | 0/3 2.4 | 0/3 1.7 |
| creeper-4 | 2/3 23.6 | 0/3 0 | 1/3 24.3 | 0/3 0 | 0/3 9.0 | 0/3 0 |
| witch-2 | 3/3 25.3 | 3/3 28.7 | 0/3 21.3 | 0/3 8.3 | 0/3 1.7 | 0/3 0.7 |
| seal-5 | 3/3 25.0 | 3/3 24.7 | 0/3 9.0 | 0/3 6.3 | 0/3 11.5 | 0/3 13.2 |
| mixed-4 | 0/3 10.3 | 1/3 18.3 | 0/3 9.0 | 1/3 12.3 | 0/3 3.3 | 0/3 0.8 |
| mixed-8 | 3/3 25.3 | 1/3 17.0 | 2/3 27.0 | 0/3 1.3 | 0/3 22.7 | 0/3 22.0 |
| act-mine | 1/3 20.7 | 0/3 18.7 | 0/3 10.8 | 0/3 9.3 | 0/3 1.2 | 0/3 0.7 |
| act-eat | 0/3 17.0 | 0/3 12.3 | 2/3 22.0 | 0/3 7.5 | 0/3 4.2 | 0/3 1.0 |
| act-landed | 0/3 20.0 | 1/3 16.7 | 0/3 4.3 | 0/3 2.7 | 0/3 1.6 | 0/3 0 |
| the other 16 cells | 0 deaths | 0 deaths | 0 deaths | 0 deaths | 0 deaths | 0 deaths |
| **all 99** | **26**, 1312 | **23**, 1128 | **8**, 832 | **2**, 371 | **0**, 193 | **0**, 130 |

Friendly hits in all 594 runs: 0. Bare at the defaults the archers and the witch still kill (`skeleton-2`, `skeleton-4`,
`pillager-1`, `witch-1`, `witch-2`, `seal-5`, 18 of the 23 deaths). The bare columns before `defaults` ran on the code
before decision 18.

**The idle nights** (dusk to dawn in the open, natural spawning, about 550 s):

| kit, settings | nights | deaths | damage | lowest |
|---|---|---|---|---|
| bare, defaults | 1 | 1 | 70 | 0 |
| bare, `mobDodge` and `mobReflex` on (bds-gaunt) | 3 | 0 | 24, 32, 54 | 10, 8, 6 |
| bare, `mobDodge` and `mobReflex` on (bds-pve) | 2 | 1 | 35, 66 | 3, 1 |
| bare, `mobDodge` and `mobReflex` on (bds-gaunt, later) | 2 | 3 (2 and 1) | 74, 40 | 3, 4 |
| bare, `mobReflex` on (the defaults) | 1 | 3 | 102 | 0 |
| live, `mobReflex` on | 3 | 0 | 1.9, 2.0, 1.6 | 18.1, 18.6, 18.4 |

The bare death at the defaults, tick by tick (the gauntlet's trace file): guard chased a skeleton 20 blocks across the open
(arrows 4 and 3), turned on a spider at 10 health, followed it another 20 blocks with the spider staying 2.3 to 3.1 away and
no strike landing, then fled at 6 health; the spider is faster than the flight and bit 2 a second to death. The bare death
with the recommended settings (bds-pve, which spawns witches at night): a witch's poison took the bot to 1 health, the dodge
kept it running 13 from her for 20 s (she follows; a fist does not kill her), and an enderman hit it for 7. The later
bds-gaunt nights: endermen 3 of the deaths (7 a hit, on a bot fleeing at 5 to 6 health), a zombie with a zombie horse
beside it at 8 health, skeletons on a bot fleeing at 1 to 4 health, and the witch's poison to 1.

**`!test mobs` on the Realm** (this code, the live kit, at night with wild phantoms, skeletons, zombies and a creeper
joining in): the rules read `keepInventory on, mobGriefing on`, so every set with a creeper (`creeper4`, `mixed4`,
`mixed8`) was left out; two places were refused (`rough`, `a slope`) and a flat one found from the map was taken.
`mobReflex` off and on, the same sets, deaths / mean damage a run:

| set (runs) | reflex off | reflex on | reflex strikes |
|---|---|---|---|
| zombie4 (3) | 0 / 0.5 | 0 / 0.4 | 28 |
| skeleton4 (3) | 0 / 0.9 | 0 / 1.5 | 20 |
| spider4 (3) | 0 / 0 | 0 / 0 | 20 |
| witch (3) | 0 / 0, dead in 3 s | 0 / 0, dead in 3 s | 6 |
| phantom4 (2) | 0 / 0.6 | 0 / 0 | 0 |
| pillager (2) | 0 / 0 | 0 / 0 | 4 |
| **all 16** | **0**, 5.3 in all | **0**, 5.6 in all | 78 |

The reflex struck zombies, skeletons, spiders, phantoms, the witch, pillagers, zombie villagers and a wild creeper (twice),
and nothing else. In one run guard went after a wild skeleton for 36 s while the reflex killed the set's zombies in place.

## Measured: the dodge on real ground

`test/e2e/gaunt-dodge.test.ts`: bare, `mobDodge` on, two skeletons, 60 s a run, 3 runs a cell; each cell built round the
bot (trees, a slope of 1 in 2, a cliff 8 high 4 from the bot, a water pool, a lava pool 3 out, a cave mouth, a ledge 5
high).

| cell | deaths | fall damage | burns | in water at the end | notes |
|---|---|---|---|---|---|
| trees | 0 | 0 | 0 | no | 0 to 3 damage |
| cliff | 0 | 6, 5, 6 | 0 | no | over the edge in every run: once while dodging (an arrow's knockback at the edge), twice on the flight's run away |
| water | 1 of 3 | 6 in 1 | 0 | no | a death to arrows; never stuck in the water |
| cave | 0 | 6, 6, 13 | 0 | no | once while dodging, twice on the flight (the 13 a drop of 17 on the way home) |
| lava, slope, ledge | not completed on bds-pve | | | | the spots far out did not load (a harness fault); on bds-gaunt before: lava no burns, slope 0 falls, ledge 0 falls |

`unsafeWhileDodging` 0 in every run. With the live kit (`DODGE_KIT=live`, a witch, a spider or a skeleton below or above
the bot on sloped and stepped ground and a ledge, 3 runs a cell, bds-pve and bds-gaunt): 18 of 18 cleared, no unreachable
verdict, no fall.

## Open points: the reflex judged

- **The dodge's falls** that cost health (arrow knockback at an edge; the flight's run away by nav takes a hurting fall at
  its last level). It would take an edge margin of about 2 blocks (knockback is about 1) and a nav goal option that never
  takes a fall that costs health.
- **Bare nights**: 4 deaths in 7 recommended nights, 3 in the one night at the new defaults; every night death was a bot
  running at low health. A bare-handed bot's floor at night is out of sight (the seal-in or a roof), not a run.
- **The Realm** could not show the reflex's gain, which is in the mixed crowds with a creeper in them (mobGriefing on there
  left the creeper sets out). The driver must put the bot back on the flat cell before every set.

## Measured: Track M12

bds-gaunt (BDS 1.26.60, normal difficulty), decisions 72 to 74. **The dodge on built ground** (`test/e2e/gaunt-dodge.test.ts`,
bare, `mobDodge` on, two skeletons, 40 s a run, 3 runs a cell; the cells as in "Measured: the dodge on real ground").
Falls that cost health, a run each, and what took them (the phase when the body left the ground):

| cell | before | after |
|---|---|---|
| trees, water, lava | 0, 0, 0 each | 0, 0, 0 each |
| slope | 1, 3, 1 (drops 4, 5, 3: the run away once, the dodge twice) | 4, 3, 1 (drops 6, 5: the dodge; 4: the run away) |
| cliff | 0, 6, 5 (drop 8: the dodge once, the run far once) | 0, 0, 0 |
| cave | 5, 5, 5 (drop 8: the dodge, the run far, the run away) | 0, 0, 0 |
| ledge | 5, 5, 5 (drop 8 off its end: the run far) | 6, 6 (drop 8 off its end: an arrow while running away; the third run's spot did not load) |
| runs with a hurting fall | 11 of 21, 46 health | 5 of 20, 20 health |

0 deaths either way, `unsafeWhileDodging` at most 1 tick a run either way. The cliff and the cave are cured (the margin
and the walk with no hurting fall); what is left is the slope (the dodge's safe cells are level cells, and on a slope of
1 in 2 the way across is mostly not level, so the dodge hands the body to the run away near the cell's side edge) and the
ledge (1 wide and 8 high with the archer at its end: every run away ends at the other end, in the line of fire). A third
form, straight in away from the edge when no way across is safe: 1 run of 20 with a hurting fall (3 health), but the body
stood in the line of fire for up to 39 s and 1 run died to arrows (slope, 26 damage): not taken.

**An arrow's push** (`gaunt-probe` `knock`, a skeleton and a pillager held at 6, 10 and 14, the bot standing and
sprinting across, the body's move along the arrow's line in the 20 ticks after a hit): bare 1.5 to 2.1 blocks (13 hits,
median 1.7), the live armour 0.7 to 1.1 (14 hits). The pillager hit only from 6.

**Idle nights** (`gaunt-mobs` MOBS_NIGHT: natural spawns and the clock from dusk to dawn, no blade, `bare` with no armour
and `armour` with the live armour; `sealIn` off on even nights, on on odd ones). Before: the code as it was; after:
decisions 72 to 74 (6 more bare nights after, 3 a side).

| | nights | deaths | damage a night | lowest | sealed in |
|---|---|---|---|---|---|
| bare, `sealIn` off, before | 3 | 1 (a witch) | 16.3 | 1 | - |
| bare, `sealIn` off, after | 6 | 3 (a skeleton; an enderman and a zombie in one night) | 17.5 | 2 | - |
| bare, `sealIn` on, before | 3 | 0 | 9.0 | 7 | 1 (a melee mob at 7 health) |
| bare, `sealIn` on, after | 6 | 0 | 9.5 | 1 | 1 (`bareNight`, at 16 health; shut until dawn, 253 s) |
| armour, `sealIn` off, before | 3 | 0 | 7.4 | 13.5 | - |
| armour, `sealIn` off, after | 3 | 1 (a witch) | 9.8 | 1.6 | - |
| armour, `sealIn` on, before | 3 | 0 | 2.5 | 17.8 | 0 |
| armour, `sealIn` on, after | 3 | 0 | 4.8 | 13.6 | 1 (`bareNight`, at 18.9 health; shut until dawn) |

`sealIn` off: 5 deaths in 15 nights (two to a witch's potions, one to arrows, two to melee mobs, each at the end of a
run at low health). On: 0 in 15. The shell went up in 3 of the 15 on-nights; the rest needed none. The off side is the
default and decisions 72 to 74 do not change it on flat ground (no drop there for the walk with no hurting fall to
avoid), so its deaths before and after are the same rules. On the night that came down to 1 health with `sealIn` on,
a witch's poison caught a bot that was running with the witch out of sight: `bareNight` asks for a shooter in sight.

**The live kit**: `test/e2e/pve-combat.test.ts` on bds-pve 13 of 13 after.

## Open points: Track M12

- **The dodge on a slope**: its safe cells are cells on the body's own level; a way across a slope of 1 in 2 is
  mostly a step up or down, so the dodge gives the body to the run away, which ends at an edge in the line of fire.
  A safe cell one up or one down would keep the dodge going there.
- **A ledge with the archer at its end** has no safe answer on foot: every way away ends at the other end in the line of
  fire. Only a way down (stairs, water) or cover helps.
- **`sealIn` on real ground** with the bare night: a shell on a slope, among trees, at a cave mouth, and a dig-in on
  sand or gravel, have not been run.
- **A witch out of sight**: her poison still runs after the bot has run out of her sight; the bare night then does not
  seal (no shooter in sight). A shell at the first potion seen, while she is still in sight, would.
- No run on the Realm.

## Measured: Track M13

bds-gaunt (BDS 1.26.60, normal difficulty), decisions 75 to 78, `sealIn` on. **The rescue** (`gaunt-mobs` MOBS_RESCUE:
15 s after the shell is up the cell's mobs are removed (`/kill`), killed by two iron golems summoned 3 blocks off the
shell, or removed with a second player brought 4 blocks off it; out = the episode leaves `sealed`, the doorway dug).
Before: the base source; after: decisions 75 to 78. Kits: `blocks` (32 cobblestone, bread, no tool, no blade), `pick`
(the same and a stone pickaxe), `stone` (stone sword and tools, no blocks: the dig-in).

Four zombies (`zombie-4`, midnight, the bot set to health 7 and food 6), seconds from the last mob gone to out, and
the health out:

| kit | /kill | golem | player | health out | blocks left in the world |
|---|---|---|---|---|---|
| `blocks`, before | 62.0 | 46.9 | 60.7 | 20, 20, 20 | 8 each |
| `blocks`, after | 38.0 | 22.5 | 23.1 | 19, 20, 16 | 8 each (no pickaxe) |
| `pick`, after | 20.0 | 15.4 | 4.2 | 14, 14, 10 | not read (the run ended at the doorway; in `seal-5` none, 10 of 10 picked up twice) |
| `stone` (dug in), before | 42.9 | 38.2 | 41.6 | 20, 20, 20 | none (a hole 3 deep) |
| `stone` (dug in), after | 17.6 | 11.8 | 2.6 | 14, 14, 10 | none (a hole 3 deep) |

Before, every shell opened at full health whatever happened round it (about 58 s in); after, at 14 (about 33 s in) or at
once with a player there. The `blocks` kit's doorway is 2 cobblestone dug by hand, about 20 s of each of its numbers.
In all 15 runs the shell went up within 3 s, 0 damage inside, 0 deaths.

Four skeletons and a witch at midnight (`seal-5`, full health):

| kit | before | after |
|---|---|---|
| `blocks` | 2 shells of 3 (the third ran with no hit); in at 150 s, 82 s after a golem and 125 s after a player had cleared them, at 20 health | 1 shell of 3 (two ran); out 22.5 s after the golem (the doorway by hand) at 20 |
| `pick` | (not run) | 2 shells of 3 (one ran); out 4.3 s after `/kill`, 4.4 s after the player, all 10 blocks picked up |
| `stone` | 3 deaths of 3 (`dig-in: timeout`, then shot in the open) | 0 deaths; 2 shells of 3 (the first dig-in failed both times, the second went up at 2 health; out at 14, 70 s and 34 s after the mobs, healing from 1); the third ran, lowest 1 (a witch's poison) |

**Idle nights** (`gaunt-mobs` MOBS_NIGHT as in "Measured: Track M12": natural spawns and the clock from dusk to dawn, no
blade, `bare` and `armour`; `sealIn` off on even nights, on on odd ones), after decisions 75 to 78:

| | nights | deaths | damage a night | lowest | walled in | shut in |
|---|---|---|---|---|---|---|
| bare, `sealIn` off | 3 | 1 (an enderman) | 16.0 | 2 | - | - |
| bare, `sealIn` on | 3 | 0 | 3.0 | 15 | 1 (shot at night with no sword, at 16) | 318 s, to the night's end |
| armour, `sealIn` off | 3 | 1 (a witch) | 14.4 | 0 | - | - |
| armour, `sealIn` on | 3 | 0 | 4.0 | 13.4 | 1 (the same, at 19.5) | 471 s, to the night's end |

Both night shells held to the end of the night because the watch never cleared for 2 s (zombies 3 and 5 blocks off when
they went up, the night's spawns after): the threat was still there, so the shell stayed shut, as decision 76 asks;
Track M12's shells were shut until day whatever was round them (253 s on its bare night). With the rescue cells above
that is the difference: the clock no longer keeps a bot in, the mobs do. Over Track M12's nights and these: `sealIn` on
0 deaths in 21 nights, off 7 in 21.

**The live kit**: `test/e2e/pve-combat.test.ts` on bds-pve 13 of 13 after (`sealIn` off, its default).

**On by default?** The flat numbers favour `sealIn` on: 0 deaths in 21 nights with it against 7 without, the `stone` kit
under four skeletons and a witch 0 deaths of 3 against 3 of 3, and out 2.6 to 4.4 s after a rescue with a player
there. It stays off: it places and digs blocks in the world, and decision 74's bar (the same on real ground: a slope,
trees, a cave mouth, sand or gravel under a dig-in) has not been run. The proposal: on once a run of the night and the
`seal-5` and `zombie-4` cells on real ground shows no death in a shell; the owner's choice.

## Open points: Track M13

- **A shell of cobblestone with no pickaxe** opens by hand: about 10 s a block, 20 s for the doorway, with the mobs
  gone; its other 8 blocks stay in the world (dug only with a tool that harvests them). Dirt, where the bot carries
  both, would open in a moment; the block choice does not look at the tools carried.
- **The watch is distance only**: any hostile within 16 (24 for one that shoots or hunts the bot) keeps the shell shut,
  one that cannot reach the bot too (behind a wall, across water). At the carry-on mark the 10-minute hold bounds it.
- **The first dig-in under fire** still failed in both stone-kit shells (a dig's timeout under hits, a body pushed off
  its cell); the second try went up both times, at 2 health. A dig-in that keeps digging from where the body is would
  be sooner.
- **No run on real ground** (a slope, trees, a cave mouth) and none on the Realm.

## Measured: Track M14

bds-gaunt (BDS 1.26.60, normal difficulty), decisions 79 to 81, `sealIn` on, `zombie-4` at midnight, the bot set to
health 7 and food 6, the mobs removed (`/kill`) 15 s after the shell is up, 2 runs a kit. Kits `blocks` (32
cobblestone, bread, no tool) and `pick` (the same and a stone pickaxe). Ground: `flowers` (poppies in every ring cell
within 2 but the body's), `ledge` (the ground one lower west and north, poppies in the east and south ring cells and in
the two cells under the step, the Realm case), and flat with the mobs 1.5 blocks off (in the ring cells). Open = wall
cells round the feet and the head read from the server with no block (of 8).

| ground | before: open | before: said walled in | after: open | after: up in | after: deaths |
|---|---|---|---|---|---|
| flowers | 8 in 4 of 4 shells | 4 of 4 | 0 in 4 of 4 | 3.7 to 4.5 s | 0 |
| ledge | 8 in 4 of 4 shells | 4 of 4 | 0 in 4 of 4 (12 blocks: 2 supports) | 4.4 to 4.6 s | 0 |
| mobs in the ring | 0 in 4 of 4 | 4 of 4 | 0 in 4 of 4 | 2.3 to 2.4 s | 0 |

Before, the shells on plants placed 0 blocks (`occupied` for the poppies, `no_face` for the cells over them) and the
line was said; one `pick` bot was hit to 1 health in its open shell. After, the plants are dug (3 s more than on clear
ground) and on the ledge the two supports go in; the take-down with a pickaxe picked up 10 of 10 (12 of 12 on the
ledge) in 7 of 8, 9 of 10 once (a drop not reached in the wait; the count said 9). Zombies standing in the ring cells
did not stop the shell on flat ground before or after: the retry of a refused cell was not needed there.

**The live kit**: `test/e2e/pve-combat.test.ts` on bds-pve 13 of 13 after (`sealIn` off, its default).

**The harness** (bds-pve, `pve-testmobs` "Track M14", the bot in full netherite): `/damage @s 8` with no cause took 2.1;
with `override`, `void`, `starve` or `magic` it took 8.0 each, so the first cause in `VITALS_CAUSES` sets the health
through any armour. `!test mobs zombie 1 10s health 6 food 4`: the food to 4 in 4 hunger bursts, the health to 6.0 with
one `/damage 14 override`, the run line `run 1/1 from health 6 food 4`; `keephealth keepfood` from health 9 food 7:
`run 1/1 from health 9 food 7`. In 2 of 3 whole-file runs the set-up run did not run, its line saying nothing of why;
with the reason said: `the food at 9 after 12 hunger bursts (asked 4)`, the bot eating back the bread an earlier case
left (decision 0075 addendum: now refused at once with food carried).

## Open points: Track M14

- **An unclosed shell's blocks stay in the world**: the episode that ends with `the shell did not close` leaves what it
  placed (the other floors act at once); it is not taken down.
- **A cell a mob keeps standing in** was not reproduced on bds-gaunt (zombies 1.5 blocks off were pushed or moved
  before the place); the retry is proven by unit cases only.
- **No run on the Realm**: its grass with leaf litter is the case the `ledge` ground copies.

## Measured: Track M16

bds-gaunt (BDS 1.26.60, normal difficulty), decisions 85 to 90. `test/e2e/gaunt-dodge.test.ts`, bare, `mobDodge` on, two
skeletons, 40 s a run; the cells as in "Measured: the dodge on real ground". Before: the base source (Track M12's), 5
runs a cell, twice; after: decisions 85 to 90.

| cell | before: runs with a hurting fall | before: fall, damage a run | after: runs with a hurting fall | after: fall, damage a run |
|---|---|---|---|---|
| slope (1 in 2) | 10 of 10 | 1 to 3; 8 to 12 | 0 of 10 | 0; 0 to 4 (arrows) |
| ledge (1 wide, 8 high, a dead end) | 9 of 9 | 6 (pushed off its end); 12 to 14 | 10 of 10, each the drop chosen | 5 (the drop); 5 |
| cave mouth | - | - | 1 of 8 (the drop at 11 health, landed at 5, before the reserve); 0 of 5 after it | 0; 0 to 9 |
| trees, cliff, water, lava | - | - | 0 of 12 | 0; 0 to 6 |

0 deaths before and after. The slope's falls before were the flight's run along the hillside to its side edge, an arrow
pushing the body over it (in 4 of 5 runs of the second set the arrow came 9 to 10 ticks before the takeoff from a
skeleton the bot's map showed no line to), once the run in a corner; the ledge's were an arrow at the dead end. In
between, the refuge held at the margin with no drop (4 runs, the fifth not finished): 0 falls, but 22, 27, 28 from
arrows and 1 death, and a fall of 6 when a body running out to the margin was pushed 5.6 blocks on (decision 89).

**The archer and witch rules** (`mobDodge` off, 1 run a cell, the hill and ledge cells): bare, slope 6 damage, ledge 27
(lowest 3), steps-skeleton 0; slope-witch and steps-witch died to her potions (27 magic each), ledge-witch 25 (lowest 1).
With the live kit (`mobDodge` off, its default): 0 deaths, 0 falls; slope and ledge 0 damage, the witches cleared in
6.4 to 8.8 s (3, 3 and 0 damage), the two skeletons on the steps in 11.3 s (0.9).

**The live kit**: `test/e2e/pve-combat.test.ts` on bds-pve 13 of 13 after (a first try 12 of 13: the re-targeting
case's hit count, 20 against at most 18, a melee comparison the dodge takes no part in; the rerun passed).

**What would justify `mobDodge` on** (decision 27): no death and at most 1 run in 10 with a fall that was not chosen on
every gaunt-dodge cell (now: 0 deaths in 40 runs, 0 falls that were not chosen), the dodge's numbers no worse than
`mobDodge` off on the same cells bare (off: 2 deaths in 6 on the witch cells, 27 on the ledge), and a run on a real
world's hillside, cave mouth and ledge (none yet).

## Open points: Track M16

- **The drop off a ledge** costs 5 at full health bare on an 8-block ledge; the dodge takes it only when the fall policy
  leaves `fallMargin` + 7 after it. A ledge higher than the budget pays: held at the margin, in the line of fire.
- **A witch against a bare bot** on a hillside killed it in 2 of 3 runs with `mobDodge` off; the dodge's potion side
  step and the witch rule were not run bare on those cells with `mobDodge` on.
- **Cover**: the refuge takes a covered cell within 4 steps; on built cells it was never the answer (no cover there).
- No run on a real world or the Realm.
