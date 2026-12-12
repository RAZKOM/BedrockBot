# 0072: Reachability (`!goto` says unreachable only when it is, and why)

Date: 2026-11-07. Status: accepted (Track R1; builds on [0070](0070-water-travel.md) (water, the dig-out, W3's dig
way and levels) and [0066](0066-coarse-layer.md) (the coarse corridor a long goto follows)). Guide:
[../pathfinding.md](../pathfinding.md) "Reachability (Track R1)".

## Context

The owner's requirement: a `!goto` must never say "unreachable" unless it truly is. Walking, swimming and digging are
the guarantee (flight is the flight track's). Before this track nobody knew how often the navigator gave up on a goal
it could reach: the tests were hand-built stations, each passing, and the Realm reports were single cases. The reply
said `goto: unreachable` with no reason, so the owner could not tell a closed world from a rule from a bug.

## Decisions

1. **An oracle, apart from the planner** (`nav/bench/oracle.ts`). An exhaustive search over the navigator's move set
   at the cell level, written on the bench's own voxel palette (not the terrain classes, nav/grid.ts or
   baritone/*), so a planner bug cannot hide itself. It knows the owner's rules and lifts them one at a time, which
   tells a closed world (a) from a closing rule (b) and names the rule. Checked against the planner given 3 M nodes on
   hand cases and random pairs (unit test nav-reach-oracle).
2. **A bench of the REAL navigator, closed loop, offline** (`scripts/reach-bench.ts`, `test/unit/skills/reach-sim.ts`):
   seeded worlds of nine classes, chunks fed round the body, the worker with the live budgets scaled to the owner's M4
   (1.25 x this PC), the coarse layer, the session's dig way, protection, avoidance and falls. The headline number is
   the false unreachables. Alternatives rejected: e2e only (a few stations a run, minutes each: never thousands of
   pairs); the planner alone without the loop (the failures were in the loop: budgets, levels, waypoints, the
   follower).
3. **Four cause classes in the reply** (`nav/reach.ts`, `GotoOptions.explain`, `SkillResult.cause`): `world`,
   `rule:<rule>`, `unloaded`, `budget`. Found by "why" searches when a goto is about to give up: the goal sealed in
   bedrock (a flood, no search), one search with every rule lifted, then the rules its path broke, each alone. They
   ask whether a way exists (weighted heuristic, digs priced by their time only), never for a plan to walk. At most 5
   a goto. Only `!goto` asks (`explain`); every other caller ends as before. Alternatives rejected: one search per
   rule always (7 searches of 2 s before every reply), a penalty search with every relaxation priced (one search, but
   its path mixes rules where one would do, and the planner's moves would all need rule tags).
4. **A search cut by its budget is no answer.** A no-progress result from a limited search is asked again once per
   node, level and waypoint with 4 x the budget; it never escalates on the stand-in's cut search, records the no-retry
   only after the bigger search (a retry of the same budget is a repeat), and never says "trapped". (The levels' fall searches ran at 25-35 nodes/ms under load: ravines and pits
   gave up at level 2.)
5. **The planner never plans on a cell its own path digs** (`dugOnTheWay`), and **the goal's floor is never dug**.
   Both were real plans: a 1-wide stair whose next step stood on the block the step before had dug, a tower climbed
   by digging its own top.
6. **The dig way's budget counts the digs still ahead** on the walked path when a plan-ahead is searched from its end
   (14 of 12 were dug that way). W3's other protections stay: natural terrain only, 200 ticks a block, no fall that
   hurts while a harmless way exists.
7. **A corridor waypoint with no progress is the corridor's failure at once**, whatever unloaded world the search
   touched (unless the waypoint's own cell is unloaded): the raw goal is planned next, with its levels. **Partial
   plans that lead back are no progress either**: a plan-ahead segment ending on a cell the path already went through
   is refused, and a partial main plan ending where an earlier partial plan of the goto began (the same level, any
   waypoint) escalates as a no-progress search does; when the plan touched unloaded world it first waits for the
   chunks, at most `unloadedWaitTicks` a goto, never reset (a wait reset by the plans in between kept a far goal
   waiting until the goto's cap; not waiting at all failed a strip whose chunks came late). The escalation is what
   brings the dig way to goals far in unloaded world that the walk alone does not reach (counting new sections as new
   ground instead left them walking between the two ends until the cap). Two partial ends that
   are each other's best end of a closed search held the body between them until the goto's cap. **`OFF_PATH_LOOP` 6
   partial off-path re-plans from one cell** (one level) are no progress the same way: a dead end whose plan-ahead
   led back along the path, the skip-ahead onto the copy coming back, the off-path check sending the body back to the
   same cell, and the same plans again (240 plans until the cap). Rejected: splicing such a segment in at the cell it
   comes back over (the dead end dropped). It fixed that pair, but goals far in unloaded world that had arrived by way
   of the loop check's escalation to the dig way no longer did (the splice kept handing them new partial ends).
8. **The follower centres on a node beside a hazard** (0.15, not 0.35) and aims no farther than it: a corner cut over
   a lava cell killed the bot in the bench. At a turn beside lava it brakes into the node, leaves it only below
   0.05 blocks a tick, and takes no step while facing more than 10 degrees off its aim. The momentum out of a
   diagonal, and the arc of a turn, carried the body 0.3 into the lava cell beside it. No forward press when the
   body's coast from its velocity would put its box in lava; a drop into a cell beside lava creeps off the edge at
   0.05 blocks a tick (the fall's coast carried the body past the landing's centre), and a leg's end brake waits
   until the body is off the ledge (the slow creep stopped within `arrive` of the landing, on the ledge). When the straight line from
   the body to its aim would sweep the body's box through lava (a leg begun at a node the body is not centred on,
   the corner cut across a lava cell diagonal to the turn), it first goes back to that node's centre. A dive under a
   block two over the target's feet cell (a flooded tunnel two high) is sunk to within 0.19 of the node first and
   never bobbed up into the roof. (The bench's
   lava and water now flow as the server's do: lava cells next to open air and water over air pockets were
   artefacts of the generator.)
9. **The frontier end for a goal in unloaded world**, at a goto's last level only: with no partial end worth walking,
   the node touching unloaded world with the lowest g + h ends the partial path (at most 6 such legs a goto). Not
   for a goal in the loaded world: there it would walk off into the unknown for a goal sealed nearby.
10. **The "why" searches follow the same rules as the plans** (the bench's first full run: 5 of 80 causes wrong).
    A search with every rule lifted that runs out of budget is asked once more with 4 x the budget before the answer
    is `budget`. When the goal is in unloaded world but the goto's last search was exhaustive (the owner's rules
    close the loaded world round the body) or its partial plans looped, the answer is not (c): the searches ask for a way to the unloaded world,
    taking the frontier ahead of the bests. A goal cell that is open but has nothing under it is `rule:place`, unless
    it is sealed. A natural block in the goal cell does not count as "nobody stands there": the dig way's level digs
    it out. A goal under water with no air straight over it (a flooded cave's roof) is `world` at once: no plan ends
    at a dive goal without its way up, whatever rule is lifted (the oracle has the same rule). A way found with every rule lifted whose path breaks none of the owner's rules is `budget`, never the
    nearest rule: the goto's own walk or searches stopped short of a way that is open (a rule was named for a goto
    that had got stuck).
11. **The corridor executor's hand-off lands where a body stands** (minimal edits, the flight track owns the rest):
    a partial corridor's last leg lands towards the trip's goal, never a walk to a cell in the air; under a wide y
    opening the change cell is the dry floor nearest the way on, not the centre column's (the rim over a pit); a
    walk leg ends on the standable cell nearest its portal's cell (flyC handed over a stone cell). When a landed
    window's next proof is partial with no shorter window, the unproven walk goes to the window's landing first,
    not to the stretch's end (a walk of the whole stretch from the takeoff).
12. **Limits kept, not fixed here**: a goal in the loaded world whose only way runs through unloaded world gets no
    frontier end (decision 9), so it is answered with the rule or `unloaded` the loaded world shows; the dig budget
    is per goto, so a walk that spent digs on a way the rest of the world later closes can end `rule:dig_budget`
    where an all-knowing walk would have kept them (the bench's 'long' class); a long walk past a maze of cliffs can
    still time out.

## Consequences

- The bench numbers (docs/dev/pathfinding.md "Reachability", docs/decisions/0009-navigation-v2.md "Measured") are the gate for later navigator work:
  a change that adds false unreachables shows there before the Realm does.
- An unreachable `!goto` takes a few seconds longer: the "why" searches run before the reply.
- The 'unknown' class has no coarse layer: a goal past a maze of cliffs can still time out (no memory of where the
  body has been). The live session has the world cache and the coarse layer, which the bench's 'long' class runs.

## R2: the owner's live settings

Track R2 ran the navigator with the Realm's settings (`allowBreak` and `allowPlace` on, `digPenalty` 500, sprint; from
2026-11-09 `allowPlace` off) and two live incidents as private fixtures, a third from its log (docs/pathfinding.md
"R2: the owner's live settings").

13. **Water over a passable cell is water.** The world model reads no water layer, so a waterlogged block is a free
    cell in a lake; `submerged` counts the head in it under water when water stands over it. A plan whose start has
    the head under water ends with the head out: the start is no best, and any such node counts however near
    (Baritone's 5-block minimum is for dry starts, where a near end is no progress; under water a near end is air).
    No partial plan ends with the head under water on a walking node or on its own pillar's top.
14. **A pillar has to lead somewhere.** A pillar move is tried only when something other than air stands within 8
    levels (`PILLAR_REACH`) over the feet in the 3 x 3 columns round it, or the goal is over it. Pillars over open
    ground spent two thirds of a search's expansions and starved the rest of the plan; a ledge higher than 8 over
    open ground is not pillared to (a goal there is). The column tops it reads count every held section: a block
    update that builds into a section over the ones the chunk was sent with is part of the column.
15. **The corridor never aims into the air.** A vertical opening the coarse layer gives no floor (mine mode: "dug or
    pillared") is passed over to the first waypoint on a floor, and no corridor re-request or re-plan onto a new
    corridor starts while the body is between its path's pillar moves: the incident's pillar was the fine planner
    climbing to a waypoint in the air, then the corridor changing under it.
16. **A refused fall is named.** `rule falls` says the fall it refused and why (`a 20-block fall (16 HP) over the fall
    budget of 12 HP`, or that no fall that hurts is taken now, and the reason). With `allowBreak` the "why" answer does
    not count the dig way's budget.
17. **A high dig price is a preference, not a wall.** A goto that digs anyway (`allowBreak`) at a price above
    DIG_WAY_PRICE (60, the setting's default) gets a level 1: the same moves at 60 a block, no block budget. At 500 a
    block the searches never reach a dug way of a few blocks (the cost of a thousand blocks of walking) and the live
    settings answered `budget` on 5 % of the reachable bench pairs (caves and pits). The dig way of a goto that does
    not dig anyway prices its blocks at DIG_WAY_PRICE at most too (then its own DIG_WAY_PENALTY on top): at 500 + 100
    a block it went nowhere either (`dig_budget` on 22 of 553 pairs with `allowBreak` off and `digPenalty` 500).
18. **An open way is walked.** When the "why" search with every rule lifted finds a way that breaks none of the
    owner's rules, the goto does not answer `budget`: it plans on with the heuristic weighted (3 x) and the dig way's
    price, and walks the found way itself when that goes nowhere; twice a goto at most (the failures one short of the
    limit each time), then the answer as before. A stuck walk (three move timeouts) and a cut search both end here.
    The found way is walked only from where the body stands (from the node nearest it, within a step): the weighted
    plans move the body, and a way from where it stood was "off the path" at once. A goto that digs anyway, whose
    searches were cut, also plans on weighted once when the "why" way breaks a rule, before that rule is the answer:
    with `allowPlace` off the way out of a ravine is a stair dug up its wall, which the plain searches did not reach
    and the "why" search (every rule lifted) answered with a pillar, `rule place` (ravine:11:11 and 11:12, both
    arrived weighted, 69 and 70 blocks dug).
19. **The bench measures the live settings too** (`reach-bench --config live`, `allowPlace` off as on the Realm since
    2026-11-09, and `--place`, `--break`, `--dig-penalty` alone), with a stranded check on every end, and fixtures cut from the bot's world cache
    (`nav/bench/fixture.ts`) kept out of the repository. The bench's `--speed` default stays 1.25 (Track R1's M4
    calibration for a PC); R2's numbers are measured on the owner's Mac at `--speed 1`, the live wall-clock budgets on
    the live machine (through `scripts/mac-run.mjs`). During the incidents the live bot ran on the Mac's efficiency
    cores (launchd `ProcessType Background`) and its searches expanded about 0.35 of the bench's; the fixtures were
    gated at that speed on a PC too.
20. **No more blocks placed than carried.** A path places at most the throwaway blocks the goto carries
    (`PathOptions.throwaway`, counted per node like the dug blocks); before, any count above 0 allowed every pillar,
    and a `!goto home` from a cave on the Realm (2026-11-09) pillared on one block of diorite: `place failed: no_item`.
21. **A waypoint the fine planner cannot reach is failed in every mode.** Its portal is marked failed for each mode the
    goto's corridors plan in (`walk`, and `mine` with `allowBreak`), not the leg's alone: the same goto saw the same
    waypoint unreachable three times, the corridor crossing the portal again in the other mode.
22. **A jump up beside lava lands without sliding.** Forward is released in the air once the feet are over the step
    when the coast would carry the body past the node's centre (lava:1:6 with `allowPlace` off: a dug tunnel under a
    lava pool climbs out by a lava cell; the landing slid 0.26 past the centre into it, dead). Track R1's rules for
    lava covered walks, turns and drops, not jumps.
23. **Settings recommended, not set here**: keep the live settings of 2026-11-09, `allowBreak` on, `allowPlace` off,
    `digPenalty` 500 (measured on the owner's Mac at the live wall-clock budgets, docs/pathfinding.md "Which settings
    to run live"). On the 2194 bench pairs they give 6 false unreachable (0.27 %), no death, no stranded end, damage
    8 HP at most (where the only way is that fall), and the incident fixtures arrive 6 of 6 each. `allowPlace` on is
    safe again after decisions 14, 15 and 20 (the pillar incidents) and measures a little better on worlds 1 to 5 (1
    false against 2, no fall damage, a quarter of the digging), at the price of the blocks it leaves in the world (5 a
    goto at p90, 28 at most): the owner's choice of what the bot leaves behind, not a safety question any more.
    `allowBreak` off is not recommended (fewer goals reachable, 441 or 509 of 553 against 533, the falls take up to
    12 HP, the walks are slower), nor a `digPenalty` of 60 (4 false of 553: the level 1 already digs at 60 a goto that
    needs it, and 500 keeps the plain plans walking where a walk exists). Long walks (200 to 330 blocks) are the weak
    part with `allowBreak` on: 60 of 95 arrive (35 false, against 3 of 35 reachable in R1's configuration), no death,
    no stranded end; the 35 are ways that dig 36 to 57 blocks and take a fall at the budget's edge. They fail safe (an
    answer, the body where a walk can go on), so they do not argue against `allowBreak`, but they are the next work.

Deferred: a stranded fallback (ways down when every way off a raised end hurts: dig the own pillar, dig a stair); no
stranded end was measured with the fixes, so it is left until one is.

## R3: long dig ways

Track R3 took on R2's weak part: at the live settings (`allowBreak` on, `allowPlace` off, `digPenalty` 500) 35 of
the bench's 95 long trips (200 to 330 blocks along the coarse corridor) answered unreachable where the oracle's way
digs 36 to 57 blocks (docs/dev/pathfinding.md "Long dig ways").

24. **A dug way of tens of blocks gets its own search.** When a goto that digs anyway (`allowBreak`) has a main plan
    and its BIG_SEARCH retry both cut by the budget with no progress, it runs the long dig search once for that
    node, level and corridor waypoint, before the corridor fails, the level goes up or a failure counts: the same
    moves, rules and falls as the level, the heuristic weighted (LONG_DIG_WEIGHT 8) and every dug block priced at
    its physical time (LONG_DIG_PRICE 12, the planner's own default dig cost: stopping, aiming, the break cooldown;
    never above the goto's own price). The cause was the search, not a rule: the heuristic prices a block at a
    walk's 3.6 ticks, so a way that digs pays its dig price in full before the search looks past it, and a ravine's
    two walls (a stair down and up, 77 blocks) cost the search 648 000 nodes at the dig way's 60 a block where the
    live 2 s buy about 130 000 on the Mac. Weighted and at 12 a block the same crossing is found in 31 000 nodes
    (240 ms), 7 blocks more dug (84 against 77). The alternatives measured on that crossing: the weight alone (60 a
    block, 16 x: 103 000 nodes; 32 x: 22 000 nodes but 89 blocks), the price alone (12 a block, unweighted: 503 000),
    the price at 0 (16 000 nodes, 96 blocks: every free dig is taken); 12 and 8 together are the knee. Only the plan
    that went nowhere is searched this way; the plans ahead of it and every plan after it are the level's, so a walk
    that exists is still walked at the owner's price, and the dug way is the one the goto could not do without.
    With it 94 of the 95 long pairs arrive (R2: 60); without it the 12 long pairs tried again answered unreachable
    12 of 12. Three bounds, each from a bench pair it
    hurt: its interim answer (the best partial path after 40 ms) is not walked, and a partial answer only towards a
    corridor waypoint, whose next window re-aims it (towards the goal itself, weighted and digging cheaply, its
    partial ends dig into the way: on pits:12:10 into a 2 x 2 tower whose only way up is a stair cut inside it, and
    from the holes no stair was left; the planner's nodes do not remember what the way there dug, so a greedy search
    closes a node it reached the wrong way; with no partial answer at all, on a loaded Mac whose 2 s bought 58 000
    nodes, 5 long pairs failed their waypoints); and it is not run towards a goal in unloaded world (that search went nowhere for the unknown, not
    for a dug way; it tunnelled 54 and 132 blocks on two unknown pairs a walk reaches, and caves:10:6 ran to the cap
    after digging 278).
25. **A goto's own digs are not news to its corridor.** A block the goto's own action changed no longer marks its
    corridor dirty (the coarse layer's change report is dropped for a chunk column the goto changed in the last 2
    ticks), and the walk is not re-planned onto a new corridor while the path ahead still has blocks to dig (as for
    a pillar, decision 15). On the long walks that dug, every dug block re-planned the corridor, and the new plan
    from the half-dug stair aimed elsewhere: the 37 long pairs that dug and arrived in R2 too dug 195 blocks at p90
    then, 105 now, in 26 s at p50 against 61.
26. **A re-plan after answers that do not meet their interim waits for its own final answer.** From the second found
    final answer in a row that does not meet the interim path the body walks (a final that meets one, spliced in,
    starts the count again), the re-plan from where the body stands walks no interim answer (the best partial path
    after 40 ms) and waits for its final; the bench paces its ticks while it waits. lava:20:5 timed out this way in
    R2: the interim plans led west round a hill, the final plans east, and the two took turns 30 times until the cap;
    it arrives now. The first miss re-plans as before (interim walked, the final spliced in), so a goto whose first
    guess was wrong loses nothing.
27. **A walk that stuck is no rule's answer yet.** A goto that digs anyway whose last failure was the walk itself (a
    move timeout, stuck) plans on weighted once before a rule the "why" way breaks is the answer, as one whose
    searches were cut does (decision 18): its plans were ways under the owner's rules, so the rule the "why" search
    (every rule lifted) happens to break blocks nothing. lava:1:10 failed this way 1 run in 3 (three drops on a dug
    way timed out, the "why" way digs beside lava, `rule liquid`; the oracle's way breaks no rule).
28. **Limits kept.** A stair dug down from open ground is planned only towards a goal below the node (the planner's
    `digDescend` rule, Track BC): a ravine crossed towards a waypoint at or above the rim is found only when the
    corridor puts a waypoint lower, as it did on every long pair (19 of the 35 with the goal above the start). A long
    dig way digs more than the oracle's (p90 2.25 x; the oracle digs at no extra cost): the owner sees it in the dug
    counts, and it never digs where the level's plan walks. The bench of 2194 pairs at the
    live settings: 5 false unreachable (0.23 %; R2 6), no death, no stranded end, causes 70 of 71; the long dig
    search costs an honest unreachable answer about 6 s (47 s at p50 against 41). A death older than R3 is open:
    lava:7:10 dies at `--speed 0.4` with R2's navigator as with R3's, a turn by lava at the joint of two plan-aheads.

## R4: a fall closed for a moment

Track R4 (2026-11-12, docs/dev/pathfinding.md "A fall closed for a moment"). On the Realm a goto set off over a
5.2-block drop (0.4 HP with the bot's armour), a hostile came within 16 blocks 1.2 s later, the step-off check refused
the drop, and the goto ended `unreachable (rule falls ...)` at 19.7 health, a few blocks from its goal. The owner's rule:
"unreachable" only when the way is completely blocked, and the bot never dies to mobs.

29. **Why "no fall that hurts while a hostile is near" exists.** It came with the long falls (decision 0049, Track BI,
    2026-10-30) with no measurement of its own: no e2e, the unit test checks its words. It keeps the falls that matter
    away from a fight: a planned fall may leave just `fallMargin` (8), which is `fleeHealth` (8), and one hit from an
    enderman (7) or an armed zombie (5.2 through iron) then puts the bot under the flee line beside the mob; in a fight
    the FallGuard clutches only a fall that would kill, so a fall planned as a clutch lands at full damage; Track M2's
    dodge on real ground took falls of 5 to 13 HP in 7 of 12 runs beside skeletons. The rule stays as it is by default.
30. **A goto holds for a fall closed by something that passes.** The fall policy says when its block passes by itself
    within seconds (a hostile within 16, burning, the health not sent yet) and what the budget is then
    (`FallPolicy.afterBlock`). A goto with `explain` whose answer is `rule falls` alone, its fall closed only by such a
    block and within the budget after it, holds where it stands, reads the policy every 5 ticks and plans again once
    the block has been gone 20 ticks (a hostile on the 16-block line does not flap it), at the level that takes the
    fall; at most `FALL_HOLD_TICKS` 600 (30 s) a goto in all, then the answer it would have given with what it waited
    for (`; held 30 s for a hostile 13 blocks away`). A block that turns into one that does not pass (the health under
    what the fall needs) ends the hold at once. It is on by default: it puts a wait before the same rules and takes no
    fall they did not allow before. The reflex (on live) strikes what comes within reach meanwhile.
31. **A landing refused lately is a moment's too.** The step-off check keeps a refused landing out of the plans for 200
    ticks (decision 0049, review L1). The "why" search with the fall rule lifted kept that refusal and could answer
    `world`; it lifts it now, and `rulesOnPath` / `fallOnPath` name such a fall (`its landing refused at the step-off
    lately`), which holds until it ages out. A landing refused only because of a block that passes comes back into the
    plans when the block passes, not 200 ticks on.
32. **The fall rule is asked first while such a block is on.** The "why" search with every rule lifted digs for nothing
    and pays a fall in HP, so off a tower of planks it digs through the planks and answered `rule built`; with a
    passing block on the fall policy and the fall rule not on its path, the fall rule alone is searched first.
33. **`hostileFallHp` (setting, 0: off).** With a hostile within 16 the budget is min(`hostileFallHp`, health + absorption
    - `fallMargin` - `HOSTILE_FALL_RESERVE` 7) instead of 0, never a clutch: one more hit of the hardest measured melee
    (an enderman, 7) after the landing still leaves the flee line, so at 15 health or less (the defaults) it is closed
    as before. 2 is the value to try (a heart: a 5-block fall unarmoured, about 13 blocks at the armour cap). It changes
    a rule that keeps the bot alive, so it ships off until it has run on the Realm.
34. **Measured.** The real navigator in the bench's closed loop (`nav-r4.test.ts`), a tower of planks 5 high, the goal 10
    blocks from its edge, a zombie 12 blocks off for 40 to 300 ticks from tick 0 to 25: 10 of 10 arrived with the fall
    (2 HP) their only damage, 9 held (the tenth stepped off first), 6 of them refused at the edge as on the Realm;
    before R4 the same pairs ended unreachable at full health in 8 and 23 ticks; a zombie that stays: held 30 s, then
    the old answer with the wait in it. On bds-pve with a real zombie (`nav-hostile-fall.test.ts`, 10 runs a case): before
    R4 10 of 10 unreachable at once; the zombie gone 2 to 10 s into the walk, 10 of 10 arrived in 7.1 to 15.1 s with
    the fall (2 HP) their only damage; the zombie staying, 10 of 10 unreachable after 30.4 s saying what they held
    for; `hostileFallHp` 2, 10 of 10 arrived in 4.2 s with no hold, 0 damage from the zombie. The bench at the live
    settings on the Mac: 2194 pairs, 5 false unreachable as in R3, 0 deaths.
35. **Left as they are** (the same shape, not fixed here): gotos without `explain` (the chores' and the PvE layer's own
    walks) answer `unreachable` with no cause and do not hold; the health under `fallMargin` closes the falls until
    food brings it back (minutes, not seconds); a mob standing in a one-wide way fails the walk as stuck (`budget`);
    a door or pillar cell whose action failed once is not planned again in that goto; an unreachable answer still
    counts towards the goal's blacklist. Where the flight lands (the spot with only a hurting way off) is the flight
    track's.

## R5: a walk starts from wherever the body stands

Track R5 (2026-11-13, docs/dev/pathfinding.md "A walk starts from wherever the body stands"). On the Realm a
flight set the body down on the top of a fence; the goto found `no standable node` at the feet three times and ended
`unreachable` with no plan and no cause. Walks that began on other fence tops started only because the body's
footprint overlapped a column with a node 0.5 lower.

36. **A start where the stand rule has no node: the perch.** A fence, wall or closed gate (top 1.5) is not a floor, and
    that stays so: no path goes onto one. When `locateNode` finds no node, `locatePerch` takes the top the body rests
    on: `NavGrid.perch` gives the feet height on a top the stand rule does not take (a box in the cell below with its top
    from 1 to 1.5; a box in the cell itself with its top under 1 that is not a floor; the highest box under 1 in a
    bowl). The head room must be free, and liquids, scaffolding and climbers are never a perch. The body must be on it:
    the feet no lower than the top and at most `PERCH_ABOVE` 0.05 above it, and a box with its top there under the
    footprint, counting a fence's arms (`boxesAtCell`).
37. **Only the planner's own moves leave a perch.** The search starts there with `PathOptions.startFeet` (`F_PERCH`;
    the worker gets it too): walks, diagonals, a doorway at its level, jumps, drops and long drops, each under the rules
    it has from any node. A perch is never "flat", so no dig, pillar, parkour, sneak, hatch or climb starts there, and
    no move goes into one. The fall policy, the R4 hold and the step-off check apply to the drop off a fence as to any
    drop. A perch is tried only when `locateNode` finds nothing, so every start that worked before is unchanged. It is
    on by default: it only lets a walk begin and adds no step the planner did not have.
38. **A body in the air settles first.** When there is no start and the body is not on the ground and not in water or
    lava, the goto waits without counting a failure: it looks again every 2 ticks, up to `SETTLE_TICKS` 40 (2 s) a
    goto. 40 ticks is a fall from rest of about 48 blocks in the physics model (1.5 blocks in 7 ticks, 5.5 in 13, 16
    in 23). After that, or for a body on the ground, the goto fails as before.
39. **The same start everywhere a goto looks for one.** `Navigator.startOf` (the main search, the "why" search, the line
    drawn when no segment is found, `Navigator.plan`) and `withFallNote` use `locateStart`: `locateNode`, else the perch.
    A plan that came back `none` with an empty path is a start the planner refused (the world changed between the
    lookup and the search). It used to end the goto at once, or fail a corridor waypoint; it now counts a failure and
    plans again in 10 ticks. `safeHere` and the last safe spot stay on `locateNode`: a perch is not a place to stand
    and wait.
40. **Measured.** The shapes table (`nav-r5.test.ts`, about 50 blocks at 5 spots each): fences, walls, gates,
    cauldron and composter rims, magma, cactus, dripstone and the hopper had no start before and have a perch now. The
    blocks that had a node keep the same node. The real navigator in the bench's closed loop, a fence line and a goal
    20 blocks off, 10 runs a case: the post, the rail, the Realm's spot, the edge, the end and a landing 1 over a post
    each arrived 10 of 10 with no damage in 92 to 101 ticks (from the grass: 84); before R5, unreachable with no
    plan in 41 ticks. The fence on a wall 4 high: by a stair, 10 of 10 with no damage; with no stair, a 5.5-block drop,
    10 of 10 with the fall's 2 HP; with a zombie near, 10 of 10 after R4's hold; at 8 health, `rule falls` as before.
    On bds-pve (`nav-perch.test.ts`, a spruce fence line the server joined, 10 runs a case): before R5, 10 of 10
    unreachable with no plan in 2.0 s; the post, the rail, the Realm's spot, the edge, the end and the landing each
    arrived 10 of 10 with no damage in 4.5 to 4.8 s; the stair, 10 of 10 in 7.0 to 7.2 s with no damage; the drop,
    10 of 10 in 5.2 to 5.4 s with the fall's 2 HP. The bench at the live settings on the Mac: 2541 pairs (the long class
    included), 6 false unreachable, 0 deaths; on R4's 2194 pairs the same 5 as R4, and the sixth (a long pair
    interrupted at its tick budget) the same on the base before R4. No pair changed its answer.
41. **Left as they are** (reported, not the same case): a goal on a fence top is still `not standable` (the goal side
    has no perch); `home/reach.ts` (the flight's landing probe), the mine's probe and the panic run plan from
    `locateNode`; inside a cauldron or composter `locateNode` takes a neighbour node 0.31 lower, and the rim then needs a
    jump; the unprone and leaves path keep their own start. Where the flight sets the body down is the flight
    track's.

## R6: a goal on a top the stand rule has no node for

Track R6 (2026-11-13, docs/dev/pathfinding.md "A goal on a top the stand rule has no node for"). The owner's
rule: `!goto` answers `unreachable` only when the goal is closed off. After R5 a goal on a fence, wall or closed gate
top was still `not standable`: `unreachable (rule place)` in 1 tick, or with `allowBreak` on `unreachable (world)`
after 28 plans. A column goal over a fence took 27 plans to the same answer.

42. **A goal on a perch.** A goal cell that is no node and is a perch (decision 36's `NavGrid.perch`) is a perch goal
    (`astar.ts perchGoal`). It may be stood on (`enter`) when its top is a box in the cell below standing over 1 (a
    fence, a wall, a closed gate), no hazard, covering a centred body's footprint. A rim round a hollow (a cauldron, a
    composter), a top in the goal's own cell (a hopper), magma, a cactus and dripstone are perch goals that are never
    stood on.
43. **Onto it by a step or a jump up, never a drop.** `PathOptions.perchGoal` adds the path's last move: from a
    cardinal neighbour node onto the goal's top, a rise of 0 to `MAX_JUMP_RISE` (a walk up to a step, else a jump with
    the head room free). A move down onto a perch is a drop, and the fall rules, R4's hold and the step-off check
    have no answer for a perch, so none is planned. The move ends the path: nothing leaves the goal's top and no other
    perch becomes a node. Every other step is the planner's own under the same rules.
44. **Else next to it, arrived, with a note.** When no neighbour node is 0 to 1.25 under the top (looked at before
    the first plan), or the way onto it fails (no plan, no progress, a loop, a move that does not take: once, with no
    failure counted), the walk ends next to it: a `getToBlock` goal, as a dig is walked to, on the goal's own cell
    with no face for a fence, a wall or a gate (a side cell at the post's level or a level higher: a post in a deck),
    on the block for a top inside its own block (a cauldron). On the post's block a side cell over it is never done,
    and a post in a deck had no end. A radius round the top was tried and rejected: one wide enough for a fence's
    corner took a column two blocks from a cauldron. The switch happens on any failure of the goto, also a move
    timeout far from the goal: the cost is that such a walk ends next to the top where a retry might have reached
    it; it never ends unreachable for it, since every way onto the top passes a cell next to it. The result is `ok` with a `note` (a new optional field of `SkillResult`'s ok branch) that
    says the goal's cell cannot be stood on, why, and how far the body ended from the top; `!goto` puts it in the reply,
    and `GotoReport.perchGoal` records `on` or `beside` with the distance.
45. **A column goal** (`xz`) is looked at the same way only when no cell of the column is a node (one pass down the
    column, once a goto, not decided while part of it is unloaded): on the cell over the column's highest box (a
    fence) or its own cell (a cauldron's inside). A column goal is done at any node of the column, so a column with a
    node under a fence top (a room under a roof, a path under a bridge's rail) keeps the plain goal and the node it
    arrived at before.
46. **On by default, no setting.** It only changes how a walk ends: onto the goal by a step or a jump up, or next to
    it. `Navigator.perchGoals = false` gives the behaviour before, for the tests.
47. **Starting inside a bowl.** In an empty cauldron or composter the start is a neighbour node 0.31 lower (decision
    41) and the first move needs a jump over the rim; the follower walked into the rim and the goto ended unreachable
    after three move timeouts. The follower now jumps when, on the ground, pushing forward and blocked sideways, its
    feet are on a bowl's inside (`follower.ts inBowl`). It is a jump the path's move already asks for at the rim.
48. **The callers' starts.** A caller asking with the body's own position takes `locateStart`; one asking about a cell
    it considers keeps `locateNode`. Changed: `probePath` takes `{ body: true }` (the mine's walk probe and the guard's
    reach probe pass it), the mine's straight probe uses `locateStart`, and the miner no longer marks an ore unreachable
    when its probe had no start (the probe says nothing then). Kept, with a comment: `Navigator.plan` with an explicit
    `from` (a named cell, no caller passes one), `safeHere` and the last safe spot (retreat targets). Not the same
    case: the landing probe and the flight's site probes (landing cells; the flight's files, not changed here), the
    panic run (it walks through `mover.goto`, which has the perch since R5), the unprone path (a floor with no head
    room: it digs and plans again through the navigator).
49. **Measured** (`nav-r6.test.ts`, the real navigator in the bench's closed loop, the goal 15 blocks off, both the
    default and the live settings, 10 runs a changed case): a fence, a wall and a closed gate goal arrived next to them
    10 of 10 in 66 to 67 ticks (before: unreachable in 1 tick, or after 333 with `allowBreak` on); with a block beside
    them, on the top 10 of 10 in 74 to 78 ticks, 0.01 to 0.17 from its centre; a fence with a slab beside it by a jump
    in 78 to 80; a cauldron next to it in 66 to 67; a column goal over a fence next to it in 66 to 67 (before: 328
    ticks and unreachable); no damage, no death. The kinds that are not perches (inside a solid, in the air, no head
    room, a slab's upper half) answer as before. A fence in a deck with fences on its four sides arrived next to it
    on the deck 10 of 10 in 74 to 77 ticks (on the post's block as the goal: unreachable after 316 ticks). A column
    goal with a fence on a roof over a floor arrived on the floor with the same end and plans as before, 10 of 10 in
    both configurations (the first column rule: unreachable after 321 ticks). R5's 249 shape rows are byte for byte the same on the base and on
    this tree. On bds-pve (`nav-perch.test.ts` goal cases, one post on the grass, the goal 20 blocks off, 10 runs a
    case): before, 10 of 10 unreachable (`rule place`) in 1 tick; a spruce fence, a cobblestone wall and a closed gate
    each arrived next to the post 10 of 10 in 4.1 to 4.2 s with the note; with a block of planks beside it, on the top
    10 of 10 in 4.5 to 4.7 s, 0.00 to 0.17 from its centre; no damage. R5's own cases on the same tree gave R5's
    numbers. The bench at the live settings on the Mac: 2541 pairs, 0 deaths, R5's six pairs the same with the same
    causes; one more, caves:5:10, `unloaded` under load (three unit suites on the host), arrived 3 of 3 run alone
    there and on the PC on this tree and the base; no other pair changed its answer. The mob gates no worse: pve-m1,
    pve-combat, pve-creeper 20 of 20, nav-hostile-fall 4 of 4, the gauntlet's live kit 33 cells with no death. On
    the final tree (decisions 44 and 45 as written) the bench gave 0 deaths again. caves:5:10 is `unloaded` on the base too
    when its whole world runs. Three long pairs moved with the load (500 ms corridor searches); long:7:16 arrived
    when run alone. pve-combat was flaky that evening on this tree and on the base alike, and the gauntlet's one
    suffocation (creeper-4, no goto running) did not come back in 5 runs on either tree.
50. **Left as they are.** A perch goal with nothing in reach of it (a fence on a tower 3 high) stays unreachable
    (`rule place`; with `allowBreak` on it said `world` before). A goal given as the fence block's own cell is a goal
    inside a block, as before. The flight's probes are the flight track's. Found on the Realm (2026-11-14) and open:
    a top with less than 1.8 of head room over it (a fence under a roof's eave, where the server holds the body in
    its 1.49-high pose) is no perch, neither as a start (decision 36) nor as a goal: the model has no body lower than
    1.8 at a start.

## R7: a body held low, and a goal nobody stands in

Context (docs/dev/pathfinding.md "A walk that starts where the body is held low"). The fence of decision
50: on the Realm a walk from its top found no standable node three times and ended unreachable after 41 ticks with no
plan. As a goal, the cell over it took 17 plans in 1248 ticks to the same answer. Apart from perches, a `block` goal
inside a block, under a block where the head goes, or in the air answered `unreachable`, in 1 tick or after about 330
ticks with `allowBreak` on. A player walks up to such a goal.

51. **What failed on the Realm.** `NavGrid.perch` asks 1.8 of head room, and the eave leaves 1.5. The log's "in air"
    is the feet cell's block name. The body was on the ground: no line says `airborne`. The first failure came 0.5
    over the top, where the teleport's answer said the body was on the ground, so R5's settle wait (which needs
    `!onGround`) did not run.
52. **The held-low pose, as the server does it.** On bds-pve, under such an eave, the server holds the body at 1.49
    with the `sneaking` flag and no sneak key. The body moves at the sneak speed with no edge back-off, and stands
    again once the standing box is clear. `physics.ts heldLow` models it: the 1.49 box, the sneak speed, no sprint and
    no back-off when the 1.8 box meets a block and the 1.49 box does not. `BodyState.low` marks it, and `sneaking`
    stays false, so nothing is sent. The 1.8 model drew 1 or 2 corrections a run there; this one drew none in the
    four eaves probed, with or without the key.
53. **A low perch is a start only.** `NavGrid.lowPerch` is a top that is no perch only for the head room, with
    1.49 to 1.8 over it. `locateStart` gives it (`F_PERCH | F_LOW`). From it the planner plans cardinal walks off and
    drops, with the crouched head clear in the neighbour column. It plans no step up, diagonal, doorway, climb,
    parkour or pillar, since each would need the full height before the body stands. The settle wait also waits for
    a body whose crouched box rests on nothing (`physics.ts restsOn`), the case of the teleport's answer.
    `Navigator.lowPerch` is on, with no setting: it only lets a walk begin where it could not. `false` gives the
    behaviour before, for the tests.
54. **The same top as a goal ends next to it.** A low top is a perch goal never entered (`low: true`): a body gets
    onto it only crouching, and the planner has no such move. R6's `perchRing` ends the walk next to it, and the
    note says why. A sneak node under a low ceiling (Track BC) was a start and a goal already, and the crawl pose
    (0.6) is the unprone path's. Neither changed.
55. **A goal nobody stands in ends next to it, for `!goto` only.** `GotoOptions.beside` (default false) makes
    `Navigator.lookBeside` decide before the first plan, once:
    - a built block, a fence or a wall block's own cell, or a natural block with no dig to open it: next to it
      (`getToBlock`, a face asked for a full cube only);
    - a floor with a block where the head goes: next to it, unless that block is natural and `allowBreak` is on;
    - open air with its own column's node 1 to 5 under it: under it, on that node, within reach. With `allowPlace` on,
      the pillar's search as before.
    The answer is `ok` with a note: the cell, what is in it, why, and how far the body stopped. `GotoReport.beside`
    records it. A natural block the goto may dig is dug into, as before, because the body then stands in the cell
    itself. Water was a goal already (W3). Lava, open air with no floor within 5, and R6's perch with nothing in reach
    stay `unreachable`: nothing in reach can be stood on, or ending at lava's edge is the hazard rules' call, not the
    goal's.
56. **Why an option.** Of the callers that give a `block` goal, seven act on being in the cell and would be misled by
    `ok` next to it: the branch miner's pickups (in `branch.ts` and `commands-explore.ts`), the miner's `intoHole`, the
    branch layout's `standOn`, the tunnel's steps, the quarry's stair climb (each digs after a failed walk), and the
    portal's step in (steered by hand from the walk's end). Only `!goto` sets it, for coordinates and waypoints alike,
    and through it the `!test goto` series. The series counts an end within 2.5 of the goal cell's floor centre:
    beside a block that is arrived, and under a cell 3 to 5 up it is not. The flight's glide down follows only a
    failed walk, so it takes no glide after an `ok` beside the cell. R6's perch answer stays for every caller: none of
    the strict callers gives a cell over a fence.
57. **Measured** (2026-11-14). On bds-pve, from the fence's top under a planks eave, a bottom stair eave and a top
    stair eave, at the centre and two offsets: 90 of 90 walks arrived, in 77 to 81 ticks (3.8 to 4.0 s), 1 plan, 0
    corrections, 0 damage. Before, 10 of 10 were unreachable in 41 ticks with no plan. Set 0.5 over the top with the
    walk started at once, 10 of 10 arrived. A goal over that fence ended next to it with the note 20 of 20 (before:
    `rule place` in 1 tick). With `beside`, a block of planks, planks where the head goes and a cell 2 over the grass
    ended next to it or under it 30 of 30 in 66 to 69 ticks; without it, 30 of 30 were unreachable in 1 tick.
    Offline, in both configurations, 240 of 240 starts and 80 of 80 goals came out the same.
    R5's 249 shape rows are byte for byte the same. R6's 396 rows differ only by 1 tick in 29 rows. The reach bench
    at the live settings gave 2541 pairs, 0 deaths and 8 false unreachable (R6's count); two long pairs swapped,
    traced to the 500 ms corridor limit. The mob gates passed: pve-m1, pve-creeper, nav-hostile-fall and pve-combat,
    and the gauntlet's live kit (33 cells, 0 deaths).
58. **Left as they are.** `!home go` and the older `!goto` handler of `chat/commands.ts` (`commands-nav.ts` takes the
    name back from it) pass no `beside`; their files are not this track's. `!test goto`'s 2.5 radius counts an end
    under a high air cell as not arrived. A low top with a block beside it at its own height has no crouched step
    onto it, and ends next to it.
59. **On the Realm** (2026-11-14, deployed). The fence of decision 50: a walk from its top, the body set 0.5 over
    it, arrived 3 of 3 (55 blocks, 237 to 239 ticks, the settle wait 4 ticks, one plan from the low perch, 0
    damage); the cell over it as a goal answered `arrived` next to it with the note after 2 ticks and 1 plan, 3 of 3;
    the fence block's own cell as a goal ended next to it 2 of 2 after a walk of 51 blocks. R6's gate goal and an
    ordinary walk home as before. A goal in the air and one with no head room were not run there.

## R8: a `!goto` that stands as near as it gets

Context (docs/dev/pathfinding.md "A `!goto` that stands as near as it gets"). The owner's rule: `!goto` says
`unreachable` only when the goal is completely closed off; a player sent somewhere goes as near as they can and says
where they are. In a Realm sweep of 45 `!test goto` trips (2026-11-14), two walks came within 1.1 and 6 blocks of
their goal, then stood for 65 s and 44 s while the ladder ran, and answered `unreachable`. One goal cell held a nether
portal; the other was open air over a lone block left in a dug-out pit.

60. **Why they stood.** Both goals were R7 `beside` goals. The portal cell fitted no R7 kind: it has no box (not
    `solid`), and it is its column's own cell over the frame (not `in the air`). The planner never enters it
    (`avoidWalkingInto`), so every search failed. For the pit, R7's `in the air` end was the node on the lone block,
    which no walk reaches. From then on every search started at the same node with the goal under 8 off, and none
    found a partial end 5 or more blocks away (`MIN_DIST_PATH`): "no progress". The ladder (4 x the budget, the long
    dig search, two more levels with three searches each, a failure, the "why" searches with their own bigger
    retries) cannot tell anything new from there except what a search at the last level's options tells at once.
61. **A cell no move enters is a goal ended next to it** (`BesideKind` `no entry`, with `beside` only). A hazard with
    no box at the feet, or at the head over an open cell: portal, end portal, end gateway, fire, soul fire, cobweb,
    berry bush, powder snow, wither rose. Decided before the first plan, `getToBlock` with no face, as a block is
    walked to. Liquids are not in it: water is a goal (W3) and lava stays unreachable (R7).
62. **R7's node under an air cell falls back.** When the searches find no way onto it (`besideRing`), the goal becomes
    next to the cell (one of the 8 columns round it with the cell at the feet or the head), once a goto and only if
    one of those columns has a node; no failure is counted. An air cell whose own column's node has its feet less
    than 0.5 under the cell's floor (a path block, farmland) is that node, with no note: the body stands where it was
    asked.
63. **A near end** (`nearNoWay`, with `beside` only). A main search from the body's node that finds no progress, the
    feet within 8 (`NEAR_END`) of the goal cell's floor centre, the body safe (`safeHere`), the cell not lava, not a
    corridor waypoint's search, and the chunks round the goal loaded. What runs then depends on that search. Not cut
    by its budget (exhaustive under its options): a bigger budget or the long dig search finds nothing new, only a
    level with more options can, so one search at the last level, then the answer. Cut by its budget: nothing is
    proven, so each higher level's own search at the main budget, then the last level's bigger search and long dig
    search once each, and R3's weighted open walk once, as before. (A first version that jumped to the last level, or
    to the long dig search, stopped short at the bench's pits:13:11, a goal on a 2 x 2 tower 6 high that the dig
    way's level climbs by a dug stair within its budget and the falls' level does not.) Dropped: the bigger and long
    dig searches of the levels below the last, the failures' three rounds and the "why" searches' bigger retries.
    Each of these searches may end at any node at least 0.25 nearer the cell's centre by the eye (`PathOptions.nearEnd`:
    out of water, no irreversible drop, no pillar, swim or climb; a partial path cut before its first dig, place or
    pillar). Then the answer: the "why" searches with no bigger retry and only the rules the open way broke, each at a
    quarter of the main budget. 8 is about the farthest a body stands from a goal it can see and still be "at" it;
    farther, a bigger search from the same node can find a way round a wall that the first did not reach the end of.
    So the far case keeps its ladder.
64. **What the answer says** (`finishShort`). The eye within 3.9 of the cell's centre (`NEAR_REACH`, R7's reach): `ok`,
    `arrived at X (the goal's cell ... cannot be reached (why): stopped D blocks from it)`. Farther: a failure,
    `stopped short (D blocks from the goal's cell ...: why)`. It is not `unreachable`, because the place was not
    reached but the goal was not closed off either; a caller (and `!test goto`) must still see it as not arrived. The
    why is what the rest of the way needs (a block placed, a fall over the budget, a built block broken), or that
    nothing gets nearer, the world is not loaded, or the budget ran out. `GotoReport.short` and `nearTicks` record it.
65. **On by default, no setting.** It changes only when a `!goto` answers and what it says. The moves, the hazards, the
    fall budget and the edge rule are the same; the body ends where a search under the same rules walked it, and
    `safeHere` holds there. `Navigator.nearEnds = false` gives the behaviour before, for the tests.
66. **`!test goto` counts the reply.** A goto run is arrived only with an `arrived at` reply and the feet within 2.5,
    or a note that says how far it stopped. A failure reply within 2.5, or `stopped short` at any distance, is the end
    `short`, shown in the summary line. The record adds `reply` and `replyDistance`; no field is renamed.
67. **Measured** (2026-11-14). Offline on the Mac at the live budgets, 10 runs a row, both configurations: the portal's
    cell next to it with the note in 69 to 70 ticks, 1 plan (before: `rule place` in 1 tick, or `world` after 355 to
    362 with 29 plans); the pit `stopped short` 6.1 from the cell, the answer 12 to 17 ticks after the last move
    (before: unreachable, 284 to 390 ticks still). On bds-pve, 10 a case: the portal 66 to 67 ticks (before 1 tick, or
    38.6 s with `allowBreak`); the pit `stopped short` 5.1 to 5.8 s after the last move, and 16.7 s with `allowBreak`
    on, where every search is cut (before 15 to 17 s and 29 to 31 s). 0 damage, no death. The reach bench at the live
    settings with `beside` against without (2541 pairs): 2465 at the goal against 2464, 26 more within reach with the
    note, 21 stopped short, 0 deaths, 0 stranded, max damage 8, 3 false answers against 6. One pair lost (pits:3:9,
    which the oracle calls `rule place`) had no near end in its log. R5's and R6's rows the same but for ticks off by
    1 (the base against itself the same); R7's the same but four rows that R8 moved on purpose.
68. **Left as they are.** A near end whose searches are all cut by their budget answers in about 15 s on this PC's
    test server, not in a few seconds. A far goal truly cut off keeps its whole ladder. `!home go`, the older `!goto`
    handler and the flight's walks pass no `beside`. `commands-portal.ts` still says `in the the_end` in its own lines.
69. **On the Realm** (2026-11-14, deployed; six `!test goto` trips, no damage). The portal's cell: decided before the
    first plan, 1 plan, the answer 2.8 s after the walk began with the note (1.42 blocks off); the trip 31 s against
    95 s. The cell over the lone block in the pit: every search was cut, so the slow rule of decision 63 ran, and the
    answer came 15 s after the last move (44 s before): an arrival with the note 3.35 blocks off (`the rest needs a
    block placed`), the eye within 3.9, where the walk had stood 6 off and said `unreachable`. R7's air cell, two
    ordinary waypoints, a trip home and a waypoint in the End (`in the End`) as expected. The series scored by the
    replies; the 207 runs recorded before score the same but the two at the portal (arrived to `short`). Seen there
    the same day and not R8's: a waypoint in a room of a building high in the air, entered and left by a ladder
    with a hatch at its top, was reached, and the trip home from inside it answered `unreachable (world)` in 4 s.
    First read as a room with no way out; that was wrong (corrected 2026-11-15 by probes there). The walk planner
    leaves the room (a goto from inside to the roof: 41 ticks up the ladder and through the hatch), and a trip
    home that starts on the roof flies (a ledge takeoff from the roof's edge under a wider roof 19 over it, 122 s,
    no damage). What found nothing was the flight's takeoff search: a ledge is looked for only on the floor the
    body stands on (the room's 11 cells: no edge), its flood under the roof does not climb a ladder (25 cells,
    none to the open sky), and its takeoff sites are columns' tops under the open sky (none within 48: the
    building stands under the wider roof). It then walked for home, which no walk reaches from a building in the
    air, and the reply was that walk's. Open, and the flight's: a ledge on a floor the walk reaches is a takeoff
    site.

## Addendum: `!goto` digs nothing out of its goal (2026-12-01)

70. **A natural block in a `!goto` goal ends next to it too.** Point 55 dug a natural block in the goal cell (and a
    natural block where the head goes) when the walk may break blocks, so the body stood in the cell. On the Realm
    `!goto` into natural sand dug the sand out and said `arrived at`, while the waypoint guide promised the bot stops
    next to a block it cannot stand in. A player sent to a cell inside a hillside expects the bot beside it, not a
    hole: digging is `!mine`'s and `!quarry`'s. `GotoOptions.besideDig` (default true) keeps point 55 for the other
    callers of `beside`; `!goto` passes false, so a natural block in the cell or at the head is ended next to like a
    built one, with the same note. The walk to it still digs its way where `allowBreak` lets it.

## Addendum: a short walk that digs (2026-12-01)

71. **A goto that digs anyway plans a short goal in two short steps first.** On the Realm a mine's walks to ore 3 to 12
    blocks off took 2 to 10 s each: at the owner's dig price of 500 the plain search was cut by its budget with no
    progress (250 911 to 392 200 nodes), then the 4 x search (1 085 358 and 1 180 343 nodes), then the long dig search
    of point 24 found the way in 93 to 148 nodes. The rule that a search cut by its budget is no answer (point 4)
    held; the price did not: an optimal search at 500 a dug block has to expand the whole loaded world before it may
    dig a few blocks, and a goal that near has no partial end 5 blocks from the start to walk meanwhile. Now, for a goal
    within `SHORT_DIG_GOAL` (16) blocks at a dig price above `DIG_WAY_PRICE` (at 60 or less the plain search digs a short
    way within its budget), from each start node until both steps found nothing there: the level's search bounded by the near walk's cost
    (decision 0127, `nearWay`), exhaustive and small, whose answer is the best way there is; then the short dig search
    (the dig way's price of 60 at most, the heuristic x 4, within the same bound round the start, a quarter of the
    main budget, only a whole way walked); then the plain search and its ladder as before, which give the same answer
    and words when there is no way at all. The price of the rule: a goal that near is dug to rather than walked to by
    a way longer than the near bound (docs/dev/pathfinding.md "A short walk that digs").
72. **The miner's climb back up walks a near way only before it digs its staircase.** The same pattern in a walk
    that digs nothing: a goto without `allowBreak` to a cell it cannot reach has no partial end and searches the whole
    loaded world before it says `unreachable` (1.22 to 1.29 M nodes, 17 to 20 s on bds-dig, out of a pit 4 deep).
    `climbTo` (skills/mine/tunnel.ts, the miner's and the quarry's way up) now bounds its walk and its pillar walk by
    `maxWay` = the near bound plus `CLIMB_RISE_BLOCKS` (8) blocks a block of height; the staircase and the walk after
    it are unchanged. The bound also cut the dig way's levels inside the first walk, which had dug the steps out of a
    shallow pit, so the pillar walk came first and spent a block the job had mined (`!get cobblestone 20` ended with
    19 on bds-build). A staircase of at most `DIG_WAY_MAX_BLOCKS` (12) now goes before the pillar, as that dig way
    did; a longer one after it (a 10-deep shaft: the pillar 6.1 s, a staircase of 24 blocks 21.6 s).

## Addendum: a goal with no way at all (2026-12-01)

73. **A goal closed off by blocks no goto digs ends at the first no-way answer.** After point 71 a goal near the body
    that no way reaches still paid the whole ladder: the short steps, the plain search cut by its budget, the 4 x
    search, the long dig search and the levels, about 2 M nodes and 40 s on the unit clock (an ore in a shell of
    bedrock, an ore with lava round it). Each of those searches answers `no way` only after it has expanded every
    node within its budget, though the answer can be proved in a few hundred cells. Now, for a goto that digs
    (`allowBreak` and the dig action), when a plan of the goal's own search ends with no way (the near walk's step of
    point 71, an exhaustive `none`, or no progress with the whole budget spent), `goalSealed` (nav/reach.ts) floods
    from the goal's cells through every cell a body could stand in or dig open, at most `SEALED_MAX_CELLS` (20 000).
    The walls are lava and the full blocks the break rules never dig (bedrock, barriers; a block beside water or lava,
    under sand or gravel, a built block, one in the base). When the flood touches no unloaded cell and does not reach the
    start, no plan of any level reaches the goal: they all dig under the same rules, and a body cannot pass between
    two full blocks that meet at an edge. The goto then gives up at once with the answer it has: the result kind,
    the reason and the words (`no path (exhaustive search, N nodes expanded)` or `no progress possible (...)`) are those
    the ladder gave, only N is smaller. A `!goto` that stands as near as it gets (point 63) does so as before. Once per
    start node; not towards a corridor waypoint or a goal that moves. The goto's report counts the pocket's cells
    (`sealed`). A walk that digs nothing is bounded by the near walk instead (point 74).
74. **A walk to a block found near the body is worth a near way only.** The same pattern as decision 0127's: the walks
    to an enchanting table, an anvil, a brewing stand, the table where items are mended, a crafting table, a chest a
    stash or a farm stores in, and a villager `!trades near` reads searched the whole loaded world when the block could
    not be reached (1.9 to 3.3 M nodes, 5 to 30 s on the unit clock; one ran into its timeout). Now each passes
    `nearBlockBound` (nav/nearway.ts): `maxWay` = `nearWay(body, block)` for a block within `NEAR_BLOCK_MAX` (48)
    blocks, none farther (a table by a waypoint across the map). What changes: a block that only a way longer than
    3 x the straight line + 16 blocks (at least 24) reaches is refused where it was walked to before; the refusal says
    `no way of N blocks or less gets there: clear a way to it, or bring me closer` (`nearWalk`) where it said
    `unreachable` or nothing.

## Addendum: a goal only a placed block reaches (2026-12-03)

75. **A goal only a pillar reaches ends at the first no-way answer too.** Point 73 covers a goal walled off; a goal
    over the ground still paid the whole ladder when a goto may not place. On the Realm a `!goto` to a treetop 4.6 to 7
    blocks off searched for 69 s: the near end's levels, two searches of 458 896 nodes, the long dig search, the "why"
    search (the pillar, in 44 nodes), then the open walk of point 63 planned on weighted for 8 s more and dug two logs,
    then two searches of 417 424 nodes, and answered `the rest needs a block placed`. Without a placed block the feet
    never rise more than a jump's 1.25 above a floor that is there already (a dig takes blocks away, it adds none), so
    the answer can be proved: `goalNeedsPlace` (nav/reach.ts) floods back from the goal's cells through every cell a
    body could stand in with any block dug, from the cells a move could come from (a jump's rise from the next column,
    level or lower from up to 3 columns, any drop, a dig down), at most `PLACE_MAX_NODES` (4 096) nodes and
    `PLACE_MAX_READS` (400 000) cells read. When it meets neither the start nor unloaded or cached world, and no water,
    ladder, vine, scaffolding, powder snow or slime block (a swim, a climb, a bounce rises without a floor), no plan of
    any level reaches the goal. It is asked where point 73's flood is (and at the near end's `no way nearer`), for a
    goto that may not place, once a start node, not towards a corridor waypoint or a goal that moves; the goto then
    gives up with the answer the ladder gives (the "why" searches of a `!goto`, `rule place`), and the open walk of a
    "why" search whose way placed a block is not walked. A goto that stands as near as it gets (point 63) still does:
    its next plans look for the node nearest the goal within the near walk's bound (decision 0127, `nearWay`), once
    from each start node, and the near end answers there with the same result and words as before. One answer moves:
    a goto that met no way farther than NEAR_END from the cell answered from where its last walk happened to end,
    `unreachable` past NEAR_END and `stopped short` or an arrival with the note within it (a tree 24 blocks off: the
    walks ended more than NEAR_END from the cell, so `unreachable`); the near walk now ends under the tree, and the
    answer is the near end's (`stopped short`, 6.1 blocks). The price: a near end that only a walk longer than the near bound
    reaches is not walked to. `Navigator.placeEnds = false` is the behaviour before (tests); the report counts the
    flood's nodes (`placeOnly`).
76. **The answer's words, one bracket deep.** `!goto`'s reply wrapped the note in a bracket and the note wrapped its
    why, and the rules' words had a bracket of their own: `stopped near X (the goal's cell ... (air) cannot be reached
    (the rest needs a block placed (a goto places no blocks)): stopped 4.56 blocks from it)`, and `stopped 1 blocks`.
    Now `stopped near X: the goal's cell ... (air) cannot be reached: the rest needs a block placed, and a goto places
    none; stopped 4.56 blocks from it`; the perch and beside notes read `cannot be stood on: why; stopped D blocks from
    it`; `1 block` for one (`blocksText`); the needs say what a goto never does after them (`, and a goto breaks no
    built block`). `arrived next to X (its cell cannot be stood on: why; stopped D blocks from it)` is unchanged.

## Addendum: a walk the server holds in place (2026-12-04)

77. **A goto the server holds in place ends.** A model with air where the server has a block (decision 0092,
    "Addendum (2026-12-04)") lets the prediction fall into that cell or walk through it; the server puts the body back
    every few ticks and the goto planned again after each correction until its budget without progress ran out. On
    the Realm one goto ran 6 000 ticks with 526 corrections and the park at home sent 74 walks that each timed out
    after 802 ticks. Now `HELD_CORRECTIONS` (20) corrections in a row at about one spot (within 1 block, 1.5 up or
    down, at most 3 s apart; none counted while a dig or a placement runs) end the goto `corrected` (`the server kept
    moving the bot back`), its note naming the spot and the count. The server's positions are the progress, not the
    prediction's: what the body walked between two corrections the next one undid. A goto with no standable node
    where the body stands first asks the world model to fetch the blocks round it again (once a goto, no failure
    counted) and plans on the answer.
78. **Gotos from a held spot end at once.** The callers' loops (the build's fetch walks, the park at home, the miner,
    collect) sent the next goto from the same spot: 1 276 `no standable node` failures, 68 minutes in all. A goto that
    ended `corrected`, or `unreachable` after a `no standable node` failure, less than 2 blocks from where it started
    counts for that spot; after 3 in a row the next goto from there ends at its first tick with the same
    reason and `every walk from X,Y,Z has failed the same way: ...`, no plan, no goal blacklisted. One real try a
    minute, and at once after a block change near the spot, an answer that changed the blocks round it, or a move
    away. Bounded by attempts against what the server did, never by a clock a long honest walk could hit.
    `Navigator.heldEnds = false` is the behaviour before (tests).

Measured (e2e `nav-falling`, BDS 1.26.60.6, a gravel column that fell across the way with the model left wrong and
the repair off): the walk into it ended `corrected` after 153 ticks and 20 corrections (before: `timeout` after 643
ticks, 94 plans, 101 corrections); the next three gotos from where it was held after 120 ticks each, the fifth and
sixth at their first tick with 0 corrections. With the repair on, the same walk arrived in 123 ticks after 5
corrections. The unit closed loop (`nav-held.test.ts`): a goto held at one spot before ran until the harness stopped
it, 3 000 ticks and 500 corrections.

## Addendum: an iron door that opens from the other side (2026-12-12)

79. **A goal behind iron doors that open from the far side only is answered at once, in the door's words.** With
    `ironDoors` (Track DR1, docs/dev/pathfinding.md "Iron doors") a closed iron door is a
    doorway only with an opener on the walk's side; with none it is a wall, and a goal in a room shut by such doors paid
    the whole ladder before its answer: on the Realm 29 to 54 s, plans of up to 8 s and 700 000 nodes, then `stopped
    short, ... the rest needs a built block broken`, which names the wall and not the door. Now, when a plan finds no
    whole way (an exhaustive `none`, the near walk's step, no progress with the budget spent, or a partial way to a goal
    within 32 blocks), `ironDoorPocket` (nav/reach.ts) floods from the goal's cells as point 73 does, under the goto's
    break rules (a goto that does not dig: natural terrain only, the dig way's), each closed iron door cell a wall. When
    the flood meets such doors, holds the start nowhere, touches nothing unloaded and stays within `SEALED_MAX_CELLS`,
    and no door it met opens for a body standing in front of it outside (`findOpener`, the planner's own rule), the goto
    ends with the cause class `door` (a fifth class beside the four of point 1) and `goto: the iron door at x y z opens
    only from the other side` (or `... has no button, lever or plate on this side`), no "why" search, no near end. The
    flood from the start answers for a body shut in a room whose openers are all outside. Once per start node; only
    with iron doors planned; not towards a corridor waypoint or a goal that moves. A goto that may break the door, a
    door that is open, a wall the dig way digs, or a door with an opener on the walk's side: no claim, the ladder as
    before.

## Measured: an iron door that opens from the other side

On bds-act (BDS 1.26.60, e2e `act-irondoor-far`): a roofed stone brick room 7 x 3 x 5 with an iron door in its north
wall and a stone button only inside it; the `!goto` options from 5 blocks outside: `the iron door at x y z opens only
from the other side` in 0.30 s after one plan, no click; shut in with the button outside, 0.07 s. The code before, on
the same room: `stopped short` in 4.3 s (`4.1 blocks from the goal's cell ...: the rest needs a built block broken`)
and 2.6 s shut in. The unit closed loop
(`nav-irondoor.test.ts`): the same room on the base code ended `unreachable` with a rule cause after the ladder; now
within 20 ticks with the door's words.

## Measured: a goal only a placed block reaches

The unit fixture (`nav-short-dig.test.ts`: rolling ground loaded 10 chunks round the body, a clearing flattened round
the goal), the owner's live settings with nothing to place (`allowBreak`, dig price 500, no throwaway blocks) and the
`!goto` command's options (`explain`, `beside`). Nodes over all the plans of the goto, the walk's ticks, before
(`Navigator.placeEnds = false`) and after.

| scene | before | after |
|---|---|---|
| a tree 4 blocks off (a trunk of 4 logs, leaves round its top), the goal on its top leaf | 1 508 571 nodes, 420 ticks, 12 plans, `stopped short (6.1 blocks ...: the rest needs a block placed ...)` | 31 966 nodes, 26 ticks, 7 plans, the same answer at 6.1 blocks (57 cells flooded) |
| a post of stone 2 high 4 off, the goal on it | 1 495 952 nodes, 420 ticks, 12 plans, `ok`, `... cannot be reached: ...; stopped 2.33 blocks from it` | 25 365 nodes, 24 ticks, 6 plans, the same note at 2.34 blocks (1 cell) |
| the tree 24 off | 2 958 814 nodes, 888 ticks, 17 plans, `unreachable (rule place)`: the walks ended more than NEAR_END from the cell | 195 333 nodes, 113 ticks, 10 plans, `stopped short` 6.1 blocks off (the near walk ended under the tree) |
| a block of stone 5 x 5 x 2 (a stair is dug into it) | walked onto | walked onto, no proof (the flood reaches the start) |

Nothing was dug in any of them, before or after; no open walk after. The flood itself found 1 to 57 nodes on these
scenes.

On a server (BDS 1.26.60, the R8 e2e `nav-near`: the cell 3 over a lone post in a dug-out pit, 15 blocks off, 2 runs a
case): `stopped short` 6.1 blocks from the cell with the same words, the answer 2.4 s after the last move with the
default settings and 2.2 s with `allowBreak` (point 67 measured 5.1 to 5.8 s and 16.7 s, every search cut by its
budget there), 4.5 to 4.8 s for the whole walk, 0 damage; the portal's cell as before (66 to 67 ticks, the note).

## Measured: a goal with no way at all

The unit fixture (`nav-short-dig.test.ts`, rolling ground loaded 10 chunks round the body, the live settings and
budgets, the miner's goal), the goal's cell shut in a shell 5 blocks off, the body free. Nodes over all the plans of
the goto before (`Navigator.sealedEnds = false`) and after.

| scene | dig price | before | after |
|---|---|---|---|
| vault: a shell of bedrock | 500 | 2 046 154 nodes, 851 ticks, 44.9 s, no progress | 855 nodes, 2 ticks, 0.6 s, no path |
| vault | 60 | 1 681 340, no progress | 136 517, no progress |
| lava round the goal | 500 | 1 992 096 | 841 |
| lava | 60 | 1 241 925 | 113 750 |
| a `!goto` into the vault (stands as near as it gets) | 500 | 901 989, stopped short | 928, stopped short, the same note |
| the same | 60 | 738 298 | 227 858 |
| the vault 30 off | 500 | 2 123 361 | 28 760 |
| the vault 30 off | 60 | 1 253 226 | 136 135 |

The walks of point 74 on the same kind of fixture (a block in a closed room of planks 6 off, the body outside): an
enchanting table, a stash chest or a crafting table 3 343 475 nodes and 746 ticks unbounded (the crafting table's walk
ran into its 600-tick timeout at 2 518 114), 9 692 nodes and 11 ticks bounded; a farm's chest or a villager 1 934 760
nodes and 314 ticks, 4 846 and 4. A room with a door: 18 to 28 nodes either way, the same walk. A room whose door is
about 90 blocks of walking round: walked (3 479 nodes, 417 ticks) before, refused (2 900 to 5 800 nodes, 4 to 8 ticks)
after.

## Measured: a short walk that digs

The unit fixture (`nav-short-dig.test.ts`): rolling ground 320 wide loaded 10 chunks round the body, the live settings
(allowBreak, allowPlace with cobblestone, digPenalty 500), the worker at the live budgets on the unit run's work
clock, the miner's goal (an `any` of `threeBlocks`). Nodes over all the walk's plans, ticks from the goto to the
arrival, blocks dug.

| scene | before: plans (nodes) | before | after: plans (nodes) | after |
|---|---|---|---|---|
| walk: a cell on the ground 8 off | found (55) | 55 nodes, 70 ticks, 0 dug | found (55) | 55 nodes, 70 ticks, 0 dug |
| stone3: stone under the dirt beside the body | cut (139 002), 4 x found (246 727) | 385 729 nodes, 155 ticks, 4 dug | none (1 502), short dig found (1 481) | 2 983 nodes, 47 ticks, 4 dug |
| hole: the body in its last ore's hole, the ore 4 off, 1 under the floor | cut (138 552), 4 x found (250 767) | 389 319 nodes, 208 ticks, 4 dug, 2 placed | none (493), short dig found (2 133) | 2 626 nodes, 99 ticks, 4 dug, 2 placed |
| deep: the same, the ore 6 off, 4 under the floor | cut (137 351), 4 x found (450 142) | 587 493 nodes, 316 ticks, 6 dug, 2 placed | none (1 199), short dig found (4 428) | 5 627 nodes, 131 ticks, 7 dug, 1 placed |
| pocket: a closed pocket 20 down, the ore 7 off | found (1 082) | 1 082 nodes, 193 ticks, 14 dug | none (9), short dig found (842) | 851 nodes, 195 ticks, 14 dug |
| vault: the ore 5 off in a shell of bedrock | 9 plans | 1 963 174 nodes, 737 ticks, unreachable | 11 plans | 1 990 986 nodes, 751 ticks, unreachable, the same reason |

The planner alone on a 128-wide hilly world (the deep scene's shape, the ore 8 off and 6 down: 8 blocks dug at the
owner's price): dig price and heuristic weight against nodes and blocks dug.

| dig price | weight 1 | weight 2 | weight 4 | weight 8 |
|---|---|---|---|---|
| 12 | 9 945 (9 dug) | 3 504 (9) | 1 280 (15) | 452 (24) |
| 60 | 52 851 (8) | 21 951 (8) | 6 455 (8) | 1 674 (10) |
| 500 | 118 580 (8) | 113 245 (8) | 104 061 (8) | 77 609 (8) |

60 with weight 4 digs what the owner's price digs in a twentieth of its nodes; 12 with weight 8 (the long dig search)
digs three times as many blocks.

On bds-dig (BDS 1.26.60; the mine e2e's `realm` case: a stone mass under dirt and grass with a stair down to the flat
world, the body in a hole 3 deep, 4 iron ores 4 to 13 blocks off in the walls and under the floor, digPenalty 500,
mode baritone, the planner worker): with the short steps off (`MINE_SHORT_DIGS=0`, before the climb's bound) the four walks to ore planned
266 323, 274 885, 481 105 and 300 392 nodes, each cut by its budget (3.9 to 8.0 s of planning, 13.6 to 27.3 s a
walk), and the walk up out of the pit 1 222 757 nodes (19.5 s) before the staircase; the mine took 137 s. With them,
3 runs: each walk to ore 2 232 to 8 011 nodes (39 to 555 ms of planning), none cut; the walk up 26 688 to 26 806
nodes (0.3 to 0.5 s); the mine 75 to 86 s.

## Measured: the reach bench and the cause classes

The rules: docs/dev/pathfinding.md "Reachability". The bench on this PC, the worker's budgets scaled to the owner's
M4 x 1.25, `--jobs 5`; damage in health points of 20.

Before (the first bench, 837 pairs, worlds 1 to 7 of each class, the generators before `settleLiquid`): 27 false
unreachables of 627 reachable pairs (4.3 %), 1 death (lava), cause agreement 0 (no causes).

| class | before: false of reachable | before: deaths |
|---|---|---|
| hills | 0 of 93 | 0 |
| ravine | 4 of 49 | 0 |
| lava | 1 of 78 | 1 |
| water | 0 of 72 | 0 |
| builds | 0 of 66 | 0 |
| caves | 1 of 62 | 0 |
| pits | 8 of 48 | 0 |
| unknown | 1 of 126 | 0 |
| long | 12 of 33 | 0 |

After (worlds 1 to 20 of every class but long, 2194 pairs):

| class | pairs | oracle reachable | rule (b) | world (a) | arrived of reachable | false unreachable | deaths | cause agrees |
|---|---|---|---|---|---|---|---|---|
| hills | 280 | 258 | 22 | 0 | 257 (99.6 %) | 1 | 0 | 22 of 22 |
| ravine | 232 | 156 | 76 | 0 | 156 (100 %) | 0 | 0 | 76 of 76 |
| water | 222 | 220 | 0 | 2 | 220 (100 %) | 0 | 0 | 2 of 2 |
| lava | 260 | 225 | 35 | 0 | 225 (100 %) | 0 | 0 | 35 of 35 |
| builds | 260 | 212 | 28 | 20 | 212 (100 %) | 0 | 0 | 48 of 48 |
| caves | 260 | 176 | 84 | 0 | 175 (99.4 %) | 1 | 0 | 83 of 84 |
| pits | 320 | 167 | 153 | 0 | 165 (98.8 %) | 2 | 0 | 149 of 149 |
| unknown | 360 | 360 | 0 | 0 | 358 (99.4 %) | 2 | 0 | - |
| **all** | 2194 | 1774 | 398 | 22 | 1768 (99.7 %) | **6 (0.27 % of pairs)** | 0 | 415 of 416 (99.8 %) |

Damage on the arrived pairs: 0 on 1664, 1-2 on 12, 3-5 on 27, 6-10 on 53, 11-12 on 16. Everything over 2 is in pits,
ravines and hills (level 2's falls, within the fall budget; 11-12 in pits and ravines only); lava, water, caves and
builds stay at 2 or less (3 lava pairs took 1 or 2; the bench does not record the source). Four pairs the navigator
reached where the oracle says a rule closes them: three dug 21 blocks (the dig-out of water is not counted in the dig
budget), one dug exactly 12 where the oracle needs a 13th (the two count the last stair step differently). The one
cause that does not agree (caves:5:4) ran to the bench's cap of 6600 ticks without an answer.

The six left: unknown:6:1 and unknown:18:1 (goals 136 and 156 blocks into unloaded world past cliffs, no coarse layer:
the walk spends the dig budget or the partial ends lead back; `rule:dig_budget`), caves:6:2 (a goal in the loaded
world whose only way runs through unloaded world: no frontier end for it, point 12), pits:17:5 (a dig spent before a
refused fall; the per-goto dig budget, point 12), pits:16:11 (the planner finds no 12-dig stair up the tower that the
oracle finds: the last step's count), hills:16:1 (the body freezes at the bench world's edge: a bench artefact).

The long class (trips of 200 to 330 blocks along the coarse corridor, worlds 1 to 6, 95 pairs; world 1 has 5 pairs
only), run apart, four at a time: 35 reachable, 31 arrived, 4 false (long:2:5, long:2:11 and long:6:5
`rule:dig_budget` after digs spent on the way; long:3:2 `rule:dig_budget` where the oracle's way needs exactly 12
digs). long:6:5 arrives when run alone (the searches' budgets are wall-clock: four trips at once plus an e2e cut them
short), so the class's number moves with the load. Before: 12 false of 33 reachable. Causes agree on 47 of 60 rule
pairs (15 before the "why" searches also asked for a way to the unloaded world after partial plans that loop: they
answered `unloaded`); the rest name another rule the loaded world shows (`liquid`, `gravity`, `built`) or ran to the
cap, the oracle's answer being the dig budget or a place, 200 blocks away in unloaded world. No deaths, no damage.

On bds-fly (e2e, this PC): nav-reach 4 of 4 (`lavaRun` walked unhurt, `tower3` climbed with its top kept, `vault`
`world`, `brickRoom` `rule:built`); nav-water 17 of 17. fly-cave on a cave replica with `flyCave` off, three runs:
trip C arrived 3 of 3 (0.1 from the goal, 52 to 70 s, no damage); flyC 0 of 9: the flight's underground windows
failing (one run stopped at health 10.8 after 16.6 damage in flight) and the corridor's walk underground answering
unreachable at the roof opening (open points).

## Measured: the live settings

Points 13 to 23. Every number here is from the owner's Mac (the live machine, an M4), through `scripts/mac-run.mjs`,
at `--speed 1`: the live wall-clock budgets (2000 ms a search, 500 ms a corridor). The Mac was shared with the live
bot and a `!test` series while they ran (load averages up to about 30; the runner drops a run to nice 20 during a
series), so the walks are, if anything, slower than on a quiet machine.

The incident fixtures (`--fixture incident --repeat 3`, twice with `allowPlace` off, once on; damage in HP of 20):

| fixture | `allowPlace` off, 6 runs | `allowPlace` on, 3 runs |
|---|---|---|
| the pillar, from where it stood (`incident-resume`) | 6 of 6 arrived, 4863-5095 ticks, damage 0-1, placed 0, dug 0-1 | 3 of 3 arrived, 4809-5491 ticks, damage 0-2, placed 5-27, dug 0-7 |
| the pillar, from the start (`incident-base`) | 6 of 6 arrived, 4890-5112 ticks, damage 0-3, placed 0, dug 1 | 3 of 3 arrived, 3798-4280 ticks, damage 0, placed 5-22, dug 0-5 |
| the pillar, from the slope (`incident-slope`) | 6 of 6 arrived, 4012-5124 ticks, damage 0-3, placed 0, dug 1-2 | 3 of 3 arrived, 3477-3978 ticks, damage 0, placed 6-7, dug 2 |
| the lake, the cave entry (`cave-entry`) | 6 of 6 arrived, 1795-1824 ticks, damage 0, placed 0, dug 0 | 3 of 3 arrived, 1993-1998 ticks, damage 0, placed 1, dug 0 |

No end stranded, no death. Before the fixes the pillar ended on its top answering unreachable, and the lake drowned at
the incident's planner speed (the head under water from the lake's floor until the air ran out). With `allowPlace`
off the walks take 2 to 3 times the wall time (15 to 53 s against 5 to 21 s: more and longer searches) and about the
same ticks. The third incident (the long walk out of a cave) has no fixture (its cache box was not kept).

The bench at the live settings (`--config live --place off`, worlds 1 to 20 of every class but long, `--jobs 4`;
4000 s):

| class | pairs | oracle reachable | rule (b) | world (a) | arrived of reachable | false unreachable | deaths | stranded | cause agrees | placed / dug p90 | damage max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| hills | 280 | 280 | 0 | 0 | 279 (99.6 %) | 1 | 0 | 0 | - | 0 / 18 | 1 |
| ravine | 232 | 232 | 0 | 0 | 232 (100.0 %) | 0 | 0 | 0 | - | 0 / 49 | 2 |
| water | 222 | 220 | 0 | 2 | 220 (100.0 %) | 0 | 0 | 0 | 1 of 2 | 0 / 0 | 0 |
| lava | 260 | 260 | 0 | 0 | 259 (99.6 %) | 1 | 0 | 0 | - | 0 / 23 | 0 |
| builds | 260 | 212 | 28 | 20 | 212 (100.0 %) | 0 | 0 | 0 | 48 of 48 | 0 / 0 | 2 |
| caves | 260 | 259 | 1 | 0 | 257 (99.2 %) | 2 | 0 | 0 | 1 of 1 | 0 / 108 | 1 |
| pits | 320 | 295 | 25 | 0 | 294 (99.7 %) | 1 | 0 | 0 | 21 of 21 | 0 / 59 | 8 |
| unknown | 360 | 360 | 0 | 0 | 359 (99.7 %) | 1 | 0 | 0 | - | 0 / 9 | 0 |
| **all** | 2194 | 2118 | 54 | 22 | 2112 (99.7 %) | **6 (0.27 % of pairs)** | 0 | 0 | 71 of 72 (98.6 %) | 0 / 37 | 8 |

Ticks p50 411, p90 1241. With `allowBreak` almost every pair is reachable (the oracle's rule pairs are built blocks
and the pillars a goto without `allowPlace` may not build: towers and pit walls). The six: pits:2:13 and
unknown:13:17 (`rule place`: the "why" way pillars, where the oracle's way digs a stair the searches did not finish),
caves:2:12 and caves:17:11 (`unloaded`: the only way runs through unloaded world, point 12), hills:16:1 (the
bench-edge artefact) and lava:20:5 (a timeout: the found plans walk a long way round a hill, the body leaves the path
at the same corner every lap, 30 times, and the interim plans lead back; it arrived twice on a PC at 1.25). The cause
that does not agree (water:7:9, the oracle's `world`) ran to the cap. In 4 pits pairs the navigator arrived where the
oracle said `rule place` (it dug a stair round the tower's side, placed nothing). Damage 8 is two pits pairs whose
only way is an 8 HP fall (the oracle's way too). Dug blocks: 30 cave pairs dig 100 or more (the most 291 where the
oracle's way digs 122).

The first configuration (`--config r1`; 3050 s):

| class | pairs | oracle reachable | rule (b) | world (a) | arrived of reachable | false unreachable | deaths | stranded | cause agrees | placed / dug p90 | damage max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| hills | 280 | 258 | 22 | 0 | 257 (99.6 %) | 1 | 0 | 0 | 22 of 22 | 0 / 6 | 8 |
| ravine | 232 | 156 | 76 | 0 | 156 (100.0 %) | 0 | 0 | 0 | 76 of 76 | 0 / 6 | 12 |
| water | 222 | 220 | 0 | 2 | 220 (100.0 %) | 0 | 0 | 0 | 2 of 2 | 0 / 0 | 1 |
| lava | 260 | 225 | 35 | 0 | 224 (99.6 %) | 1 | 0 | 0 | 35 of 35 | 0 / 0 | 1 |
| builds | 260 | 212 | 28 | 20 | 212 (100.0 %) | 0 | 0 | 0 | 48 of 48 | 0 / 0 | 2 |
| caves | 260 | 176 | 84 | 0 | 175 (99.4 %) | 1 | 0 | 0 | 84 of 84 | 0 / 6 | 1 |
| pits | 320 | 167 | 153 | 0 | 165 (98.8 %) | 2 | 0 | 0 | 149 of 149 | 0 / 9 | 12 |
| unknown | 360 | 360 | 0 | 0 | 358 (99.4 %) | 2 | 0 | 0 | - | 0 / 9 | 0 |
| **all** | 2194 | 1774 | 398 | 22 | 1767 (99.6 %) | **7 (0.32 % of pairs)** | 0 | 0 | 416 of 416 | 0 / 6 | 12 |

Ticks p50 376, p90 1113. The same seven pairs as on a PC at 1.25: the six of the first bench and lava:14:12, a dig
way of 8 blocks whose partial plans lead back and forth (`dig_budget` from there); it arrives at `--speed 1.6` on a PC
and fails at 1.0 and 1.25, a pair on the edge of the searches' budget (in this configuration no pillar is tried, and
its ends are dry).

The long class (worlds 1 to 6, 95 pairs, `--jobs 3`):

| configuration | pairs | oracle reachable | arrived of reachable | false unreachable | deaths | stranded | cause agrees | dug p90 / max | damage max | time |
|---|---|---|---|---|---|---|---|---|---|---|
| live (`--place off`) | 95 | 95 | 60 (63.2 %) | **35** | 0 | 0 | - | 168 / 230 | 1 | 3158 s |
| `--config r1` | 95 | 35 | 32 (91.4 %) | **3** | 0 | 0 | 46 of 60 | 10 / 12 | 8 | 5036 s |

`--config r1` matches the first long run (4 false then: long:2:5, long:2:11 and long:3:2 again, long:6:5 arrives here;
causes 47 of 60 then). With `allowBreak` every long pair is reachable for the oracle; the 35 given up on are all pairs
whose oracle way digs 36 to 57 blocks and takes a fall of 11 or 12 HP (the fall budget's edge): `budget` 17 (the "why"
search with every rule lifted found only a way towards the unloaded world), `rule liquid` 6, `rule place` 4, `rule
built` 4, `rule gravity` 2 (the "why" search from where the walk stood named a rule the oracle's way avoids), 2 at the
bench's cap. The walks behind them: corridor waypoints the fine planner cannot reach (failed and replaced), searches
cut by the 2000 ms budget and re-run at 4 x, the dig way and the hurting falls tried, then partial plans that lead back
and forth. None died and none was stranded (points 24 to 28 fixed them).

Which settings to run live (each switch alone, worlds 1 to 5 of every class but long):

| settings (`--config live` and) | pairs | oracle reachable | arrived of reachable | false unreachable | deaths | stranded | cause agrees | placed p90 / max | dug p90 / max | damage p90 / max | wall s p50 / p90 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **live**: `allowBreak` on, `allowPlace` off, `digPenalty` 500 (`--place off`) | 553 | 533 | 531 (99.6 %) | 2 (0.36 %) | 0 | 0 | 20 of 20 | 0 / 0 | 42 / 291 | 0 / 8 | 0.3 / 10.8 |
| `allowPlace` on | 553 | 537 | 536 (99.8 %) | 1 (0.18 %) | 0 | 0 | 16 of 16 | 5 / 28 | 10 / 152 | 0 / 0 | 0.1 / 10.3 |
| `allowPlace` on, `allowBreak` off | 553 | 509 | 508 (99.8 %) | 1 (0.18 %) | 0 | 0 | 44 of 44 | 5 / 28 | 5 / 12 | 0 / 12 | 0.1 / 21.2 |
| `allowPlace` off, `digPenalty` 60 | 553 | 533 | 529 (99.2 %) | 4 (0.72 %) | 0 | 0 | 19 of 19 | 0 / 0 | 39 / 288 | 0 / 12 | 0.2 / 9.3 |
| `allowPlace` off, `allowBreak` off | 553 | 441 | 441 (100.0 %) | 0 | 0 | 0 | 111 of 112 | 0 / 0 | 6 / 12 | 0 / 12 | 0.2 / 4.7 |
| the first configuration (both off, `digPenalty` 60) | 553 | 441 | 441 (100.0 %) | 0 | 0 | 0 | 112 of 112 | 0 / 0 | 6 / 12 | 0 / 12 | 0.2 / 5.5 |

The false ones: live, pits:2:13 (`rule place`) and caves:2:12 (`unloaded`); `allowPlace` on, caves:2:12; `allowBreak`
off, pits:5:2 (`rule dig_budget`: the dig way's 12 blocks); `digPenalty` 60, those two of the live row, caves:5:10
(`unloaded`) and caves:2:8 (231 blocks dug, at the bench's cap of 6600 ticks). With `allowBreak` off the dig way of 12
blocks is all a goto digs: fewer goals are reachable (441 or 509 of 553 against 533 or 537), the falls take more
(damage to 12 HP) and the walks take longer (the dig way after the plain searches: p90 21 s). Before the dig way's
price cap (point 17) `allowBreak` off answered `dig_budget` on 22 of these pairs; now on 1. `allowPlace` on digs a
quarter as much (p90 10 against 42) and takes no fall damage on these worlds, but leaves the blocks in the world (5 a
goto at p90, 28 at most; up to 27 on the incident fixtures).

On bds-fly (e2e, the Mac's bds-fly through the runner, the live budgets): `nav-cave-entry` (`!goto` with the live
settings, `allowPlace` off) arrived 3 of 3 (71 s each, no damage, nothing placed or broken, 54 ticks with the head
under water crossing the lake; one move timeout on the hillside, then on); on a PC with `allowPlace` on it arrived 9 of
9, and 10 of 12 before the open walks (two runs stuck on a hillside's jumps: three move timeouts, then `budget`).
`nav-pillar` (`allowPlace` on) 3 of 3 each: the plateau climbed (5 blocks placed, 112 ticks, no damage); the walled
yard `rule:falls`, naming the 20-block fall (16 HP over the budget of 12 HP), the body back on the ground. Before the
column-top fix the walled yard answered `budget`: the ring, built over the chunks' sent sections, was not in the column
tops. `nav-reach` 4 of 4 and `nav-water` 17 of 17 as before.

## Measured: long dig ways

Points 24 to 28; the planner experiments on long:1:2's crossing are in docs/dev/pathfinding.md "Long dig ways". The
Mac, `--speed 1`, the live wall-clock budgets, `--config live --place off`.

The long class (worlds 1 to 6, 95 pairs, `--jobs 3`):

| run | pairs | oracle reachable | arrived of reachable | false unreachable | deaths | stranded | dug p50 / p90 / max | damage max | wall s p50 / p90 | time |
|---|---|---|---|---|---|---|---|---|---|---|
| before (the live settings' fixes only) | 95 | 95 | 60 (63.2 %) | **35** | 0 | 0 | 11 / 179 / 230 (arrived) | 1 | 65 / 102 | 3158 s |
| **with the long dig search** | 95 | 95 | 94 (98.9 %) | **1** | 0 | 0 | 74 / 99 / 120 | 1 | 25 / 48 | 2137 s |
| the long dig search alone (no bounds yet) | 95 | 95 | 95 (100.0 %) | **0** | 0 | 0 | 79 / 104 / 120 | 4 | 27 / 52 | 2400 s |
| without the long dig search (the first 12 false pairs) | 12 | 12 | 0 | **12** | 0 | 0 | 5 / 13 / 16 | 0 | 85 / 113 | 483 s |

Of the 35 answered unreachable before, 34 arrive; they dig 85 blocks at p50 (104 at p90; the oracle's ways 49), in 31
s (51 s at p90). The one left, long:2:13, ran to the bench's cap of 6600 ticks: 1119 blocks walked, three of its
corridor's waypoints failed one after another (a partial dug way towards the first, then partial plans that lead back
and forth), the frontier legs after them too slow for the cap. The 37 that dug and arrived before too dig 70 / 105 at
p50 / p90 now against 70 / 195, in 26 s at p50 against 61. Damage 1 on one pair. Of the 23 pairs a walk reaches, 10
dig 1 to 6 blocks (6 before, as few blocks). The third row is the long dig search before its three bounds; with them,
on a Mac loaded by two benches and a `!test` series at once (2 s bought 58 000 nodes instead of 130 000) and no
partial answer walked at all, 5 long pairs failed their waypoints, which is why a partial answer towards a corridor
waypoint is walked. The ablation is the same code with the long dig search off: the corridor and interim fixes alone
arrive at none of the 12 (`budget` 4, `rule liquid` 3, `rule place` 2, `unloaded` 1, 2 at the bench's cap).

The bench (worlds 1 to 20 of every class but long, 2194 pairs, `--jobs 4`; 3596 s):

| class | pairs | oracle reachable | rule (b) | world (a) | arrived of reachable | false unreachable | deaths | stranded | cause agrees | placed / dug p90 | damage max |
|---|---|---|---|---|---|---|---|---|---|---|---|
| hills | 280 | 280 | 0 | 0 | 279 (99.6 %) | 1 | 0 | 0 | - | 0 / 18 | 1 |
| ravine | 232 | 232 | 0 | 0 | 232 (100.0 %) | 0 | 0 | 0 | - | 0 / 49 | 2 |
| water | 222 | 220 | 0 | 2 | 220 (100.0 %) | 0 | 0 | 0 | 1 of 2 | 0 / 0 | 0 |
| lava | 260 | 260 | 0 | 0 | 260 (100.0 %) | 0 | 0 | 0 | - | 0 / 23 | 0 |
| builds | 260 | 212 | 28 | 20 | 212 (100.0 %) | 0 | 0 | 0 | 48 of 48 | 0 / 0 | 2 |
| caves | 260 | 259 | 1 | 0 | 257 (99.2 %) | 2 | 0 | 0 | 1 of 1 | 0 / 103 | 1 |
| pits | 320 | 295 | 25 | 0 | 294 (99.7 %) | 1 | 0 | 0 | 20 of 20 | 0 / 59 | 8 |
| unknown | 360 | 360 | 0 | 0 | 359 (99.7 %) | 1 | 0 | 0 | - | 0 / 9 | 0 |
| **all** | 2194 | 2118 | 54 | 22 | 2113 (99.8 %) | **5 (0.23 % of pairs)** | 0 | 0 | 70 of 71 (98.6 %) | 0 / 38 | 8 |
| before | 2194 | 2118 | 54 | 22 | 2112 (99.7 %) | 6 (0.27 %) | 0 | 0 | 71 of 72 (98.6 %) | 0 / 37 | 8 |

Ticks p50 391, p90 1213. The five: hills:16:1 (the bench-edge artefact) and caves:17:11 (`unloaded`, point 12) as
before; pits:2:13 (`rule place`: a 2 x 2 tower 9 high whose only way up is a stair cut inside it; the level's searches
are cut, the long dig search finds no whole way, the "why" way pillars), unknown:13:17 (`rule place`, as before; it
arrived in 2 of 4 runs of it) and caves:2:12 (`budget`: `unloaded` before, the only way through unloaded world).
lava:20:5 and lava:1:10 arrive. The cause that does not agree is water:7:9 again. Dug blocks: the p90 over all pairs is
38 against 37, from pairs that arrive now and dug nothing then (lava:20:5 23 blocks, caves:2:12 21); over the 2116
pairs that arrived in both runs it is 39 in both, and the bench digs 381 blocks fewer in all (22 420 against 22 801).
The long dig search ran on 82 pairs, 72 of them the oracle's rule or world answers (built-up goals, the pits'
towers): an honest unreachable answer takes 47 s at p50 now against 41 (61 against 53 at p90).

On a loaded Mac (the long class and the bench at once, a `!test` series running too: a search's 2 s bought about
58 000 nodes instead of 130 000), before the partial answers towards a waypoint were walked: long 90 of 95, the bench 8
false and one death. The death, lava:7:10, is older than the long dig search: the same pair dies at `--speed 0.4` 3 of
3 with the navigator before it too (and arrives at 0.7 and above, 2 of 2 at 1). Its path walks east along a lava
pool's edge and turns south at a node with lava straight ahead, the turn the joint of two plan-aheads; the body comes
into the turn too fast and its box reaches 0.22 into the lava cell. The lava turn rules of point 8 do not catch it
there (open points).

On bds-fly (e2e, the Mac's bds-fly through the runner, the live budgets): `nav-cave-entry` arrived 3 of 3 (70 s each,
no damage, 54 ticks with the head under water crossing the lake, nothing placed or broken), `nav-pillar` 2 of 2 (the
plateau climbed, the walled yard `rule:falls`, 3 runs each), `nav-reach` 4 of 4, `nav-water` 17 of 17.

## Measured: a fall closed for a moment

Points 29 to 35. The Realm case they answer: the goto planned the drop at its last level and set off; 1.2 s
later a hostile came within 16 blocks, the step-off check refused the drop (`the 5.2-block drop ahead is no longer safe`),
the re-plan had no fall that hurts to give, and the goto ended
`unreachable (rule falls: a 5.2-block fall (0.4 HP), no fall that hurts now: a hostile ...)` at 19.7 health.

Offline (`test/unit/skills/nav-r4.test.ts`, the real navigator in the closed loop of the reach
bench): a tower of planks 5 high on a grass floor (the dig way never digs a built block, so the only way off is a
5-block fall, 2 HP), the goal 10 blocks from its edge, a zombie 12 blocks off brought in by the "server" and taken
away again.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| no zombie (the control) | 1 | arrived | 2 (the fall) | 85 ticks |
| no hold, the zombie from the start | 1 | `unreachable (rule falls: a 5-block fall (2 HP), no fall that hurts now: a hostile 13 blocks away)` | 0 | 8 ticks |
| no hold, the zombie while the body walks to the edge (`no longer safe`, re-plan, unreachable) | 1 | unreachable, the same words | 0 | 23 ticks |
| the zombie from tick 0 to 25 for 40 to 300 ticks | 10 | arrived 10 of 10, 9 held (6 of them refused at the edge first, 5 in an earlier run: the timing moves it; the tenth stepped off before the zombie came) | 2 each (the fall), 0 deaths | held 40 to 310 ticks, the zombie's stay and up to 0.5 s; 84 to 403 ticks in all |
| a zombie that stays | 1 | held 600 ticks, then `unreachable (rule falls: ...; held 30 s for a hostile 13 blocks away)` | 0 | 609 ticks |
| `hostileFallHp` 2, a zombie that stays | 1 | arrived, no hold | 2 | 85 ticks |
| `hostileFallHp` 2 at 15 health, the zombie for 60 ticks | 1 | held 70 ticks (15 - 8 - 7 leaves nothing to fall with), arrived | 2 | 159 ticks |

On bds-pve (`test/e2e/nav-hostile-fall.test.ts`, BDS 1.26.60, midnight, the bot with an iron sword and no armour, the
reflex on): the same tower and goal built on the server, a real zombie summoned on the floor 8 blocks out (it cannot
climb to the bot), the walk through the PvE layer with `explain` as `!goto` has it.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| no hold (`Navigator.fallHoldTicks` 0) | 10 | 10 unreachable, `rule falls: a 5-block fall (2 HP), no fall that hurts now: a hostile 12 blocks away` | 0 | |
| the zombie taken away 2, 4, 6, 8 or 10 s into the walk (twice each) | 10 | arrived 10 of 10 | 2 each (the fall), 0 from the zombie, 0 deaths | 7.1 to 15.1 s (the zombie's time and 5 s); held 55 to 215 ticks |
| the zombie stays | 10 | 10 unreachable after 30.3 to 30.4 s, `...; held 30 s for a hostile 12 blocks away` | 0 | |
| `hostileFallHp` 2, the zombie stays | 10 | arrived 10 of 10, no hold | 2 each (the fall), 0 from the zombie | 4.2 s |

A zombie summoned on the tower's top beside the bot (tried once) never struck it in 30 s and the reflex never struck it
either: the goto held the 30 s and answered unreachable. A hostile that neither leaves nor comes within reach keeps the
fall closed for the whole hold; with `hostileFallHp` the bot would have dropped.

The reach bench (no mobs in its worlds; `--config live --speed 1 --worlds 20`, the owner's Mac): 2194 pairs, 5 false
unreachable (the five of the long dig search's run), 0 deaths, damage 8 at most. The base the same day on the 2083
pairs both runs finished (one of its workers ran out of memory in the long class, stopped there): 6 false, the sixth
lava:7:10, the open lava-turn death, which arrived in this run; no other pair changed its answer or its cause. The mob
e2e on the same tree: `pve-m1`, `pve-combat` and `pve-creeper` on bds-pve 20 of 20 (the goto under attack arrived in
8.1 s at 20 health); the gauntlet's live kit on bds-gaunt, 33 cells, one death in the first run (husk-1, by
suffocation, no mob hit, no goto running), the cell 3 of 3 alive when run again.

On the Realm (deployed with the hold on and `hostileFallHp` 0): ten walks home after a flight
(`!test goto home from cave_start 5`, twice), nine arrived, the way down from the landing spot costing up to 1.3 HP. No hold arose there:
no hostile came within 16 while a fall was the only way. The tenth walk began on a fence top with no start node (the
perch, points 36 to 41). The hold was first seen there with the perch's deploy: the only way down a 5.2-block fall
(0.4 HP), a hostile 15 to 16 blocks away, the goto held its 30 s, the hostile did not leave and the answer was
unreachable with the wait in it, at full health (`hostileFallHp`, off there, is the setting for that case; with
`flyLandOver` on the flight stands on the landing's floor and the walk in needs no fall).

## Measured: a walk from a perch

Points 36 to 41. Offline (`nav-r5.test.ts`, the real navigator in the closed loop of the reach bench): a fence line on
a grass floor, the goal 20 blocks off. Each run puts the body at a slightly different spot along the line.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| no perch, no wait, the Realm's spot on a post | 1 | `no standable node` 3 times, unreachable with no plan | 0 | 41 ticks |
| the control: the same walk from the grass | 10 | arrived 10 of 10 | 0 | 84 ticks |
| a post's centre | 10 | arrived 10 of 10, a perch start | 0 | 92 to 95 ticks |
| the rail between two posts | 10 | arrived 10 of 10 | 0 | 94 to 95 |
| the Realm's spot (the middle of a post) | 10 | arrived 10 of 10 | 0 | 93 to 94 |
| the edge of a post | 10 | arrived 10 of 10 | 0 | 92 to 93 |
| the end of the line | 10 | arrived 10 of 10 | 0 | 94 to 95 |
| landing: 1 over a post, the goto asked at once | 10 | arrived 10 of 10, settled first | 0 | 97 to 101 |
| landing, no perch | 1 | unreachable with no plan | 0 | 41 |
| a fence on a wall of planks 4 high, a stair of planks down | 10 | arrived 10 of 10 by the stair | 0 | 142 to 145 |
| the same wall with no stair (a 5.5-block drop) | 10 | arrived 10 of 10 | 2 each (the fall) | 106 to 109 |
| the drop, a zombie 12 blocks off for a while | 10 | arrived 10 of 10, held for it first | 2 each (the fall) | 178 to 268 |
| the drop at 8 health | 1 | `unreachable (rule falls: a 5.5-block fall (2 HP), no fall that hurts now: health 8 with margin 8 ...)` | 0 | 6 |

On bds-pve (`test/e2e/nav-perch.test.ts`, BDS 1.26.60, noon, no mobs): a spruce fence line built by the console's
`fill` (the server joins the posts north and south: the rows record the connection states), the goal on the grass 20
blocks off, the walk through the PvE layer with `explain` as `!goto` has it.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| `Navigator.perch` off, `settleTicks` 0, the middle of a post | 10 | 10 unreachable, `no standable node` 3 times, no plan | 0 | 2.0 to 2.1 s (41 ticks) |
| a post's centre | 10 | arrived 10 of 10, one plan from a perch | 0 | 4.5 to 4.7 s (91 to 93 ticks) |
| the rail between two posts | 10 | arrived 10 of 10 | 0 | 4.6 to 4.7 s |
| the Realm's spot (the middle of a post) | 10 | arrived 10 of 10 | 0 | 4.6 s |
| the edge of a post (0.01 over its side) | 10 | arrived 10 of 10 | 0 | 4.5 to 4.6 s |
| the end of the line (joined on one side only) | 10 | arrived 10 of 10 | 0 | 4.6 to 4.7 s |
| landing: teleported 1 over a post, the walk asked at once | 10 | arrived 10 of 10, 2 to 4 ticks settling first | 0 | 4.6 to 4.8 s |
| the fence on a wall of planks 4 high, a stair of planks down | 10 | arrived 10 of 10 by the stair | 0 | 7.0 to 7.2 s |
| the same wall with no stair (a 5.5-block drop) | 10 | arrived 10 of 10, 3 plans from the perch (the levels up to the one that takes the fall) | 2 each (the fall), 0 deaths | 5.2 to 5.4 s |

The same walk from the grass took 84 ticks offline (4.2 s; not run on the server), so a start on a fence costs the
step down, about 8 ticks.

The reach bench (`--config live --speed 1 --worlds 20`, the owner's Mac): 2541 pairs with the long class, 6 false
unreachable, 0 deaths. On the 2194 pairs of the fall hold's run (no long class), the same 5 false unreachable and no
pair with another answer. The sixth, a long pair interrupted at its 6600-tick budget after 107 dug blocks, is the same
tick for tick on the base before the fall hold. On the 2394 pairs this run shares with that base, the base had one
more false unreachable and one death: the lava pair. One worker ran out of memory (a 6 GB heap) on the sixth pair of
long world 1, so 13 of that world's 18 pairs did not run; the base run stopped at the same pair, and a rerun of that
world alone was still on it after 15 minutes. The mob gates on the same tree: `pve-m1`, `pve-combat` and `pve-creeper`
on bds-pve 20 of 20. The gauntlet's live kit on bds-gaunt, 33 cells: 0 deaths and 55.3 damage in all; the lowest
health was 1.1 in `mixed-8`, 28 of its 29.9 from a witch's potions. `nav-hostile-fall` on bds-pve passed 4 of 4.

On the Realm (deployed): eight walks home after a flight (`!test goto home from cave_start`, five with `flyLandOver`
off so that the flights end on the roofs and fence tops round the landing, three with it on). No walk began from a
perch and none waited to settle: every body had a node under its footprint, so the perch has run on the test server
only. Seven arrived; the eighth held for a fall (above). Four walks that began on a fence top before the perch had
started because the body's footprint overlapped a column with a node.

## Measured: a goal on a perch

Points 42 to 50. Offline (`test/unit/skills/nav-r6.test.ts`, the real navigator in the closed loop of the reach
bench, a 48 x 48 grass floor, the goal 15 blocks east; "default" is `allowBreak` off, "live" is `allowBreak` on and
`digPenalty` 500; before n = 1, after n = 10 for each changed row, both configurations the same unless stated):

| Goal | Before | After |
|---|---|---|
| inside a solid (planks) | unreachable: `world` (default), `rule built` after 330 ticks (live) | the same |
| in the air | unreachable: `rule place` (live after 323 ticks) | the same |
| no head room | unreachable: `rule place` (default), `rule built` (live) | the same |
| a slab's upper half | arrived, on the node over the slab, 80 ticks | the same |
| over a fence, a wall or a closed gate | unreachable: `rule place` in 1 tick (default), `world` after 333 ticks and 28 plans (live) | arrived next to it with the note, 1.73 to 1.84 from the top's centre, 66 to 67 ticks, 1 plan |
| the same with a block of planks beside it | unreachable, as above | arrived on the top, 0.01 to 0.17 from its centre, 74 to 78 ticks, 1 plan |
| a fence with a bottom slab beside it (a jump of 1.0) | unreachable | arrived on the top by a jump, 0.10 to 0.24 from its centre, 78 to 80 ticks |
| a fence, the block beside it walled in (no head room for the step) | unreachable | arrived next to it with the note, 306 to 308 ticks, 24 plans, 0 failures counted |
| a fence in a line of fences | unreachable | arrived next to it, 66 to 67 ticks |
| a fence at a pit's edge, a block beside it (live) | unreachable | arrived on the top, 0 damage |
| in a cauldron | unreachable: `world` (default), `rule built` (live) | arrived next to it with the note, 0.91 to 1.09 from the inside's centre, 66 to 67 ticks |
| a column goal (a waypoint with no height) over a fence | unreachable after 328 ticks and 27 plans | arrived next to it, 66 to 67 ticks |
| the same with a block beside it | unreachable after 324 ticks | arrived on the top, 74 to 78 ticks |
| a fence in a deck, its four cardinal neighbours fences too (no step onto it) | unreachable: `rule place` (default), `world` after 320 ticks (live) | arrived next to it on the deck, 1.45 to 1.53 from the top's centre, 74 to 77 ticks |
| a column goal with a fence on a roof 2 over a floor (a node under the fence) | arrived on the floor under the roof, 70 to 71 ticks | the same end and plans in 10 of 10 a configuration; ticks the same within 1, as the same run twice |
| a fence on a tower of planks 3 high | unreachable: `rule place` (default), `world` (live) | unreachable `rule place` in both: nothing in reach of it is a node, and a goto places no blocks |

Damage 0 and no death in every row.

On bds-pve (`test/e2e/nav-perch.test.ts` goal cases, BDS 1.26.60, noon, no mobs): one post built by the console's
`fill` on the grass, the walk from 20 blocks off through the PvE layer with `explain` as `!goto` has it, the default
settings.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| `Navigator.perchGoals` off, a goal over a spruce fence | 10 | 10 unreachable, `rule place` | 0 | 1 tick |
| a goal over a spruce fence | 10 | arrived 10 of 10 next to it with the note, 1.72 to 1.82 from the top's centre | 0 | 4.1 to 4.2 s (83 to 84 ticks) |
| a goal over a cobblestone wall | 10 | arrived 10 of 10 next to it, the same | 0 | 4.1 to 4.2 s |
| a goal over a closed fence gate | 10 | arrived 10 of 10 next to it, the same | 0 | 4.1 to 4.2 s |
| the fence with a block of planks beside it | 10 | arrived 10 of 10 on the top, 0.00 to 0.17 from its centre | 0 | 4.5 to 4.7 s (91 to 95 ticks) |
| the wall with a block beside it | 10 | arrived 10 of 10 on the top, the same | 0 | 4.5 to 4.7 s |
| the gate with a block beside it | 10 | arrived 10 of 10 on the top, the same | 0 | 4.5 to 4.7 s |

Starting inside a bowl (point 47), 10 starts a block, at the centre and at offsets up to 0.25 along x and z, the goal
15 blocks off: cauldron 10 of 10 in 70 to 94 ticks, composter 10 of 10 in 69 to 93, no damage.

The 249 rows of `nav-r5.test.ts`'s shapes table (`R5_SHAPES_OUT`) were written on the base tree and on this one: the
files are byte for byte the same.

The reach bench (`--config live --speed 1 --worlds 20`, the owner's Mac): 2541 pairs, 0 deaths, max damage 8,
compared pair by pair with the perch's run. Its six (five false unreachable and long:18:3 interrupted at its 6600-tick
budget) are the same pairs with the same causes. One more pair, caves:5:10, ended `unloaded` after 1109 ticks and 30 s
of wall time; in the perch's run it arrived in 2781 ticks. It ran while three unit suites shared the host. Run alone it
arrived 3 of 3 on the Mac (2655 to 2657 ticks, 9.7 s) and once each on the PC on this tree and on the base (2797 and
2796 ticks). No other pair changed its answer or its cause. As before, one worker ran out of memory (a 6 GB heap) in
the long class. On the final tree (the column rule and the beside goal) the bench again: 2541 pairs, 0 deaths, max
damage 8; four pairs changed. caves:5:10 is `unloaded` again, and the base ends it the same way when its whole world
runs (1206 and 1208 ticks, 15 dug). long:2:13 (interrupted at its budget) and long:7:16 (`budget`) arrived in the
perch's run, and long:18:3 (interrupted there) arrived. On the PC, three pairs at a time, the base and this tree gave
long:2:13 interrupted and long:18:3 arrived on both, and long:7:16 arrived on the base and not here; run alone on this
tree long:7:16 arrived (3796 ticks against the base's 3765, 90 dug both). No bench record carries the note of a walk
that ended next to a perch goal.

The mob gates on the same tree: `pve-m1`, `pve-combat` and `pve-creeper` on bds-pve 20 of 20; `nav-hostile-fall` 4 of
4; `nav-perch`'s start cases 90 of 90 with the perch's times; the gauntlet's live kit on bds-gaunt, 33 cells, 0 deaths,
52.2 damage in all, the lowest health 1.9 in `mixed-8` (28 of its damage from a witch's potions); `gaunt-mine` 2 of 2
and `mine-cave` on bds-farm 4 of 4. On the final tree: `pve-m1` and `pve-creeper` passed and `nav-hostile-fall` 4 of 4.
`pve-combat` failed one or two of its 12 tests in 3 of 4 runs, the base in 2 of 3 the same evening, the two-zombie
flank test failing on both, so the server was flaky that evening. The gauntlet had one death, creeper-4 by
suffocation with no goto running; run again, 5 of 5 alive on this tree and 5 of 5 on the base. On the merged tree:
the unit suite three times on the test host, `nav-perch`'s goal cases 35 of 35 with the same numbers, `pve-combat` 12
of 12.

On the Realm (deployed): a goal on the cell over a closed fence gate that stands in a fence line on the ground, walked
to from the home: 5 of 5 arrived next to it with the note, 2.03 to 2.07 from the top's centre, no damage; one walk in
112 ticks and four longer ones in 147 to 152, 1 plan in four and 3 in one. Ordinary walks on the same build: home
from a roof's deck 2 of 2 (14.1 s a run) and home from the gate 3 of 3 (10.4 s), no damage; the home's chest probe
found 90 of 193 containers in reach, as before the change. Not seen there: a walk that ends on a top and a column goal
(none can be asked for in chat). Found there: a fence under a roof's eave (a block 1.5 over the fence's top) is no
perch: as a start (the body put on the top by `/tp`) the server holds the body there in its 1.49-high pose, `no
standable node` three times and unreachable after 41 ticks with no plan; as a goal the walk went up to the deck and
stood one block from the fence, then planned 17 times in 1248 ticks (62 s) and answered unreachable (points 51 to 54
fixed both).

## Measured: a body held low and a block goal nobody stands in

Points 51 to 59. The server's behaviour under an eave (the probe cases of `test/e2e/nav-low.test.ts`, bds-pve, BDS
1.26.60, 1 run a case and a key in four eaves) is in docs/dev/pathfinding.md "A walk that starts where the body is held
low".

On bds-pve (`test/e2e/nav-low.test.ts`, BDS 1.26.60, noon, no mobs): the fence line under the eave as in the probes,
each walk through the PvE layer with `explain` as `!goto` has it, at the default settings. The start cases walk from
the top to 15 blocks east on the grass. A run's spot moves by up to 0.04 along the line.

| Case | n | Result | Damage | Time |
|---|---|---|---|---|
| `Navigator.lowPerch` off, from the top's centre, planks eave | 10 | 10 unreachable, `no standable node` 3 times, 0 plans | 0 | 41 ticks (2.0 to 2.1 s) |
| from the top, planks eave: centre / offset along the line / offset across it | 10 each | arrived 10 of 10 each, 1 plan, 0 corrections, 0.03 to 0.08 from the goal | 0 | 77 to 81 ticks (3.8 to 4.0 s) |
| the same, a bottom stair half as the eave | 10 each | the same | 0 | 77 to 81 ticks |
| the same, a top stair half as the eave | 10 each | the same | 0 | 77 to 81 ticks |
| set 0.5 over the top and the walk at once (8 of 10 started with the state saying on the ground) | 10 | arrived 10 of 10, the settle wait 0 to 2 ticks, 1 correction (the landing) | 0 | 80 to 82 ticks (4.0 to 4.1 s) |
| a goal on the cell over the fence, before | 10 | 10 unreachable, `rule place`, 0 plans | 0 | 1 tick |
| the same goal, planks eave / bottom stair eave | 10 each | arrived 10 of 10 next to it with the note, 1.33 from the goal cell (1.76 from the top's centre) | 0 | 66 ticks (3.3 s) |
| a block of planks as the goal, `beside` off / on | 10 / 10 | unreachable `world` in 1 tick / arrived 10 of 10 next to it with the note, 0.87 from the cell | 0 | 66 ticks (3.3 s) |
| planks where the head goes, `beside` off / on | 10 / 10 | unreachable `rule place` in 1 tick / arrived 10 of 10 next to it, 0.87 | 0 | 66 ticks |
| a cell 2 over the grass, `beside` off / on | 10 / 10 | unreachable `rule place` in 1 tick / arrived 10 of 10 under it, 2.0 | 0 | 69 ticks (3.4 to 3.5 s) |

Offline (`test/unit/skills/nav-r7.test.ts`, the real navigator in the bench's closed loop, the Mac): a 48 x 48 grass
floor, the fence line and the four eaves as on the server, both the default and the live settings (`allowBreak` on,
`allowPlace` off, `digPenalty` 500). The start: with `lowPerch` off unreachable in 41 ticks with 0 plans and 3
failures, in every eave and configuration; with it, at the centre and the two offsets, 10 runs each, arrived 240 of 240
in 77 to 81 ticks, 1 plan, 0 damage; set 0.5 over the top, arrived 10 of 10 in 80 ticks. The goal over the fence:
before, unreachable `rule place` in 1 tick (default), and `world` after 323 to 330 ticks and 28 plans (live); after,
next to it with the note, 80 of 80 in 66 ticks, 1.74 to 1.75 from the top's centre, 0 damage.

A `block` goal nobody stands in (`nav-r7.test.ts`, the goal 15 blocks east, the Mac, n = 1 a row offline; the changed
kinds also ran 10 of 10 on bds-pve, above; "after" is with `beside`, without it every row is the "before" column):

| Goal cell | Before, default | Before, live | After, default | After, live |
|---|---|---|---|---|
| inside natural stone underground | arrived, dug in, 320 ticks, 24 plans | arrived, dug in, 103 ticks | the same | the same |
| inside a stone boulder on the grass | arrived, dug in, 301 ticks, 24 plans | arrived, dug in, 83 ticks | the same | the same |
| inside a block of planks | unreachable `world`, 1 tick | unreachable `rule built`, 328 ticks, 28 plans | next to it, 66 ticks, 1 plan, 1.02 from the cell | the same |
| a fence block's own cell | unreachable `world`, 1 tick | unreachable `rule built`, 328 ticks | next to it, 66 ticks, 1.02 | the same |
| no head room, planks over the cell | unreachable `rule place`, 1 tick | unreachable `rule built`, 328 ticks | next to it, 66 ticks, 1.02 | the same |
| no head room, stone over the cell | unreachable `rule place`, 1 tick | arrived, the stone dug, 83 ticks | next to it, 66 ticks | arrived, dug, as before |
| in the air 1, 2, 5 over the floor | unreachable `rule place`, 1 tick | unreachable `rule place`, 314 to 328 ticks, 28 plans | under it, 69 ticks, 1 plan | the same |
| in the air 6 over the floor | unreachable `rule place`, 1 tick | unreachable, 311 ticks | the same | the same |
| in water | arrived, 66 ticks | arrived, 66 ticks | the same | the same |
| in lava | unreachable `world`, 1 tick | unreachable `world`, 350 ticks | the same | the same |
| a fence on a tower 3 high | unreachable `rule place`, 318 ticks | unreachable `rule place`, 321 ticks | the same | the same |

Damage 0 and no death in every row.

The perch's 249 shape rows were written on the base tree and on this one: byte for byte the same. The perch goals'
396 table rows have the same replies, notes, ends, plans and damage on both trees; in 29 of them the ticks differ by
1, within the 66 to 67 given for the same rows.

The reach bench (`--config live --place off --speed 1 --worlds 20`, the Mac, alone on the host): 2541 pairs, 0 deaths,
0 stranded, max damage 8, and 8 false unreachable, the count of the perch goals' final run: caves:2:12, caves:17:11,
pits:2:13, hills:16:1 and unknown:13:17, plus caves:5:10 (`unloaded`, also the base's answer when its whole world
runs), long:2:13 and long:18:3 (both interrupted at their 6600-tick budget). The perch goals' per-pair results were
not at hand, so the first five were compared by count only. That run named long:2:13 and long:7:16; here long:7:16
arrived and long:18:3 did not: the long pairs whose corridors are planned under a 500 ms search limit move with the
host's load. No bench walk started from a low perch or ended with a beside note: the bench's worlds have no eave over
a fence, and the bench passed no `beside`. One worker ran out of memory (a 6 GB heap) in the long class.

The mob gates on this tree: `pve-m1` 4 of 4, `pve-creeper` 4 of 4, `nav-hostile-fall` 4 of 4 and `pve-combat` 12 of 12
on bds-pve; the gauntlet's live kit on bds-gaunt, 33 cells, 0 deaths, 48.1 damage in all, the lowest health 1.3. On
the merged tree: `nav-low` with 5 runs a case, 75 of 75 walks as in the table (the starts 77 to 83 ticks, the goals 66,
the kinds 66 to 69, the before cases unreachable in 41 ticks and in 1 tick), `nav-perch`, `nav-hostile-fall` and
`pve-m1` passed; the unit suite on the Mac passed three runs (2 880 tests each), and a fourth failed the worker test's
interim timing, a known flake on a loaded host.

On the Realm (deployed; the `!test goto` series, which sets the body down, sends `!goto` and counts the end): a spruce
fence on a deck under a roof's eave, the eave's stairs 1.5 over the fence's top.

- The start: the body set 0.5 over the top and a walk home of 55 blocks asked at once, 3 runs: 3 of 3 arrived in 237
  to 239 ticks (14 s with the series' own steps), 0 damage. The log each time: the settle wait (4 ticks), `starting
  from a perch ... (on spruce_fence: no standable node there; under 1.8 of head room, the body held crouched)`, the
  server's pose line with the 1.49 box, one plan from the perch (a second, ordinary one on the way in one run), and no
  correction but the teleport's own. Before: `no standable node` three times and unreachable after 41 ticks.
- The top as a goal, from the deck one block away, 3 runs: 3 of 3 `arrived at ... (the goal's cell ... (on
  spruce_fence) cannot be stood on (under 1.8 of head room: a body gets onto it only crouching): stopped 1.8 blocks
  from it)` after 2 ticks and 1 plan. Before: unreachable after 1248 ticks and 17 plans.
- The fence block's own cell as a goal, from the home, a walk of 51 blocks, 2 runs: 2 of 2 arrived next to it with the
  note (`inside spruce_fence, no room for a body in it`), 1.02 from the cell, in 184 and 192 ticks, 0 damage.
- As before: the goal over a closed gate 2 of 2 next to it with its note (2.04 from it); an ordinary walk home 2 of
  2; the home's chest probe the same count as before the deploy; no damage in the 12 runs.

Not seen on the Realm: a goal in the air or under a block where the head goes (the test server only), and a low perch
a flight ended on (flights have landed on the chosen site since `flyLandOver`). One reply of the three in a row at the
fence was dropped by the chat rate limit (older than this change); the log has the line.

## Measured: a goto that stands as near as it gets

Points 60 to 69. The two Realm trips (a sweep of 45 `!test goto` trips to every saved waypoint and a sample of pairs):
the portal's cell, the walk 1.1 blocks from it, `unreachable (budget ...)` after 1303 ticks and 15 plans (65 s
standing); the cell over a lone block in a pit (the waypoint saved on ground since dug away, the block 3 under the
cell), the walk at the pit's edge 6 from the cell (5.5 across: a jump of 5.5 is no move the planner has), the "why"
searches found the way with `place` lifted (75 nodes), `unreachable (rule place ...)` after 875 ticks, 44 s still.

Offline (`test/unit/skills/nav-r8.test.ts`, the real navigator in the bench's closed loop, the Mac at the live
wall-clock budgets, 10 runs a row, the start offset by up to 0.4 across the line). The portal: a frame along x with its
bottom row flush with the grass, the goal the portal's lower west cell, the walk from 15 blocks off. The pit: grass with
a pit 11 wide and 12 deep dug round the goal's column, one post left in it with its top 3 under the goal's cell, the
walk from 15 off. "Still" is the ticks from the body's last move to the answer. "Before" is `Navigator.nearEnds` off,
with `beside`.

| Case | Before, default | Before, live | After, default | After, live |
|---|---|---|---|---|
| a goal cell inside a nether portal | unreachable `rule place`, 1 tick, 0 plans, 15 from it | unreachable `world`, 355 to 362 ticks (still 287 to 295), 29 plans, 1.0 to 1.2 from it | next to it with the note, 69 to 70 ticks, still 1, 1 plan, 0.9 to 1.0 from it | the same |
| a goal cell over a lone post in a pit | unreachable `rule place`, 329 to 333 ticks (still 284 to 287), 30 plans | unreachable `rule place`, 414 to 436 ticks (still 368 to 390), 29 plans | `stopped short` 6.1 from it, `the rest needs a block placed`, 61 to 62 ticks, still 16 to 17, 7 plans | the same, 58 ticks, still 12, 6 plans |

Damage 0 and no death in every run. Also (1 run each): a goal over a post in a pit 25 wide, the edge 11.5 off, keeps
the ladder (unreachable after 284 ticks); the pit without `beside` stays unreachable; a goal cell over a path block
arrives on it with no note, feet 0.06 under the cell's floor (before: the note
`(air, 0.06 over the floor) ... the walk ends under it: stopped 0.07 blocks from it`); a cobweb's cell ends next to it with the note; a fence on a tower 3 high,
the eye within 3.9 of the cell, arrives within reach with the note (4.15 from the cell).

On bds-pve (`test/e2e/nav-near.test.ts`, BDS 1.26.60, noon, no mobs, 10 runs a case, the PvE layer's walk with
`explain` and `beside` as `!goto` gives it; the default settings, and `allowBreak` on as live; each site on a platform
of stone 14 high so the pit fits; this PC's times):

| Case | Before | After |
|---|---|---|
| portal, default | unreachable `rule place`, 1 tick | next to it, 66 to 67 ticks (3.3 s), 1 plan, 1.3 to 1.45 from the cell, still 0 |
| portal, `allowBreak` on | unreachable `budget`, 773 to 777 ticks (38.6 to 38.9 s), still 717 to 720 | next to it, 66 to 67 ticks, the same |
| pit, default | unreachable `rule place`, 358 to 371 ticks, still 308 to 321 | `stopped short` 6.1, 152 to 165 ticks, still 102 to 115 (5.1 to 5.8 s), 9 plans |
| pit, `allowBreak` on | unreachable `rule place`, 626 to 669 ticks, still 580 to 623 (29 to 31 s) | `stopped short` 6.1, 380 to 382 ticks, still 334 to 336 (16.7 s), 9 plans |

Damage 0, no death and no portal travel in the 80 runs. The pit with `allowBreak` on is the slow one: the platform is
14 blocks of stone, so every search that may dig is cut by its budget, and the cut rule runs the next levels'
searches, the last level's bigger and long dig searches and the open walk before it answers. In the closed loop the
same shape answers in 12 ticks: there the searches are not cut.

The ladder's tests with `beside` (`REACH_SIM_BESIDE=1`): nav-r2, nav-r3, nav-r4, nav-digway and nav-reach, 69 of 69
passed (this PC). The earlier rows (`R5_OUT`, `R6_OUT`, `R7_OUT`, the base tree and this one, this PC): the perch
starts' 103 rows and the perch goals' 396 have the same replies, notes, plans and ends; 27 and 70 rows differ in their
ticks, all by 1 but one by 2. Two runs of the base tree differ the same way (21 and 69 rows by 1 tick, one by 3): the
closed loop waits on the worker's answers by the wall clock. The held-low rows (398): the same, plus four that moved on
purpose. With `beside`, a goal inside natural stone (underground, and a boulder) with the default settings is still dug
into, in 103 and 82 ticks with 5 and 4 plans where it took 322 and 302 ticks and 24 plans (the near end goes to the
dig way's level at once); and the fence on a tower 3 high now arrives within reach with the note in 71 and 74 ticks
where it was unreachable `rule place` after 319 and 344.

The reach bench (`--config live --place off --speed 1 --worlds 20 --jobs 4`, the Mac, alone on the host; 2541 pairs;
this tree without `--beside` stands for the base, since nothing of the near end runs without `beside`):

- Without `beside`: 2464 at the goal, 0 deaths, 0 stranded, max damage 8, 6 the oracle reaches and the walk did not
  (caves:2:12, pits:2:13, unknown:13:17, hills:16:1, caves:17:11, long:18:3; the previous run had 8).
- With `beside` (`--beside`): 2465 at the goal, 26 more arrived within reach with the note, 21 stopped short, 0
  deaths, 0 stranded, max damage 8, 3 the oracle reaches and the walk did not (caves:2:12 and caves:17:11 unreachable
  as before, hills:16:1 stopped short 7.8 from its goal: `no way nearer found within the searches' budget`). 47 pairs
  had a near end; from the last move to the answer 42 to 534 ticks, the median 374.
- One pair at the goal without `beside` was not with it: pits:3:9 (a 2 x 2 tower 12 high, which the oracle calls `rule
  place`). Its log has no near end: the body never stood within 8 of the goal. Run alone on this PC, 3 times each
  way, it arrived 6 of 6 (2216 to 2218 ticks, 38 dug) with and without `beside`: among 4 jobs at once its searches,
  all cut by their budgets, come out differently.
- Two pairs arrived with `beside` and not without: unknown:13:17 and long:18:3 (the long pair that swaps with the
  host's load under the 500 ms corridor limit).

A first version (one search at the last level, or the long dig search, after any near end) lost pits:13:11 on the
bench (stopped short 6.1 under the goal on a 2 x 2 tower that the dig way's level climbs). The same pair on the base
tree arrived on the Mac's first bench run and was unreachable on this PC's.

Gates: lint; the unit suite on the Mac three times (2 900 tests, 3 of 3 passed); on bds-pve `nav-low` (24),
`nav-perch` (16), `nav-hostile-fall` (4), `pve-m1` (4), `pve-creeper` (4), `pve-combat` (12) passed, and `nav-low`'s
`beside` cases again on the final tree.

On the Realm (deployed; `!test goto <waypoint> from home 1`, six trips, no damage, no death):

- The portal's cell: decided before the first plan (`(portal) cannot be stood on (portal: a cell the walk never
  enters): the walk ends next to it`), walked to with 1 plan in 57 ticks, and answered `arrived at ... (...: stopped
  1.42 blocks from it)` 2.8 s after the walk began. The trip took 31 s where it took 95 s (65 s of them searches from
  1.1 blocks off, then `unreachable`).
- The cell over the lone block in the pit: every search was cut by its budget there, so the slow rule ran: the next
  two levels' searches (the body went from 5.1 to 3.3 blocks off on the first), the bigger and the long dig search, the
  open walk, then the "why" searches (`place lifted: found, 61 expanded`). The answer came 19.5 s after the first near
  end, 15 s after the last move: `arrived at ... (the goal's cell ... (air, 3 over the floor) cannot be reached (the
  rest needs a block placed (a goto places no blocks)): stopped 3.35 blocks from it)`, an arrival with the note and not
  `stopped short` because the node nearest the cell has the eye within 3.9 of it. Before: 44 s of searches from the
  pit's edge 6 blocks off, then `unreachable`.
- The others as before: the air cell 2 over a floor ended under it with its note; two ordinary waypoints and a trip
  home arrived in their usual times; a waypoint in the End answered `is in the End, not in the overworld`.
- The scoring: the six runs were scored by their replies (`reply` `ok` five times, `fail` once, `replyDistance` set
  for the three noted arrivals). Replayed over the 207 goto runs recorded there before: 205 score as they did, and the
  two runs that ended `unreachable` 1.1 blocks from the portal go from arrived to `short`.

## Open points

From the guide's limits, per part (the rules: docs/dev/pathfinding.md "Reachability"):

- The bench: its worlds are generated, not real places (the incident fixtures are the exception); the 'unknown' class
  has no coarse layer, so a goal far past a maze of cliffs can still time out (the body has no memory of where it has
  been); the explanation costs a few seconds of searching before the reply; a rule pair is named by what opens the
  way alone, which is not always what the owner would change.
- A cave replica: the cave flight's walk down from the roof opening does not arrive: the dry floor under the opening is
  a pocket the cave cannot be walked to from. The only walk out of it digs up 6 blocks and goes round over the
  surface: about 500 nodes, exactly 12 digs, most of it outside the loaded world; the goto there answers
  `rule:dig_budget` (the bench's closed loop on the replica's cells). A loaded goal whose only way runs through
  unloaded world is not given the frontier end, which would walk a sealed goal's goto off into the unknown.
- The live settings: a ledge more than 8 levels over open flat ground with nothing in between is not pillared to (a
  goal there is); the stranded fallback (ways down: the own pillar dug, a stair dug) is not added, no stranded end
  having been measured once the corridor stopped aiming into the air; with `allowBreak` the level 1 and the open walks
  dig many blocks at times (291 on one cave pair of the bench, the 90th percentile 37); a goto whose searches were cut
  and whose "why" way breaks a rule plans on weighted once more before answering (about 20 s more before a rule
  answer); the long class and the incident fixtures are the only walks over a few hundred blocks measured; the
  waypoint marks in every mode (point 21) have no guard test.
- Long dig ways: a stair dug down from open ground is planned only towards a goal below the node (`digDescend`), so a
  ravine crossed towards a waypoint at or above its rim is found only when the corridor puts a waypoint lower (it did on
  every long pair, 19 of the 35 with the goal above the start); the long dig way digs about twice what the oracle's
  does (p90 2.25 x); the coarse layer still sees a ravine as open air (its dig portals are not changed); the
  follower's corner shortcut that left lava:20:5's path at the same corner every lap (the aim running ahead of the
  passed node) is not changed; the follower's turn by lava at a plan-ahead joint (lava:7:10 at `--speed 0.4`) is open.
- The fall hold has run on the test server; on the Realm one hold ran its 30 s with the hostile staying.
- The perch has run on the test server only (no Realm walk began from a perch); a walk that ends on a perch top and a
  column goal have run offline and on the test server only.
- Not seen on the Realm: a goal in the air or under a block where the head goes, and a low perch a flight ended on.
- `commands-portal.ts` builds `in the ${dimensionName(...)}` in several lines (`already in the the_end`,
  `beds explode in the the_end`).
