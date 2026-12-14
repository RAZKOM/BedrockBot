# 0126: A fire escape that reaches its cell, a witch held for the work, a body dug out of a block (Track M11)

Date: 2026-11-22. Status: accepted. No new setting: three existing rules change for everyone. Details and numbers:
[../survival.md](../survival.md) "The fire escape (Track M11)", [../pve.md](../pve.md) "A witch fought for the work
and not dead (Track M11)", [../pathfinding.md](../pathfinding.md) "The body inside a block (Track M11)".

## Context

- **The fire escape.** Track N2 (../dev/nether.md "Mob hazards measured in the Nether") watched the iron-kit bot die
  twice standing in fire on a netherrack ledge: `FireProcess` walked to the nearest cell clear of fire (`fireEscape`)
  and did not look at the walk's result, so every burn picked the same cell, two blocks down, 3 and 5 times in a
  row. Rebuilt on a test server (test/e2e/pve-fire.test.ts) with the bot's own rules and the live kit, the ledge was a
  death in 10 of 10, and so were most overworld fires: a fire spread over a wooden floor 8 of 10, lava's fire beside
  a pool 9 of 10. The cause in all three: the fire stood in the bot's own cell and the cells round it, the navigator
  never enters a fire cell, so the walk had no node to start from (`no standable node`, three failures, about 2 s)
  and the next burn chose the same cell again while the body stood in the fire (about 2 health a second).
- **The witch at the work.** On the Realm (2026-11-22, the live kit, guard off, `workGuard` on) the fight on a witch 8
  off ended after 3 s with her alive, she was ignored 30 s, the job walked off exploring and she followed it,
  throwing; 13 damage. The scene had filled iron ore into the cell the bot stood in: no walk had a start node until
  the server pushed the body out (about 12 s), the fight's approach failed `unreachable` at once (`approachTries` 1),
  `targeting.afterFight` ignored her for `PATH_IGNORE_MS` 30 s, and with every ore of the patch unreachable the job
  explored. Rebuilt on a test server (early-mine.test.ts `witchlive`) the server never freed the body: a death in 10
  of 10 (24 damage each, the witch's potions).

## Decision

1. **The fire escape tries every way out, nearest first, and does the next best when none is walked to**
   (`FireProcess.escape`, skills/survival/fire.ts). Each step: a strike puts out the fire in the body's own cell
   (measured: start_break on a fire block leaves air at once, 1 tick; striking the floor's top face breaks the floor
   instead); fire resistance on ends it; a clear cell ends it. Else the ways out (`fireOuts`: cells clear of fire as
   before, and water and powder snow, ranked 2 nearer) are asked of the planner before a walk (a short search on the
   cached grid) and walked to nearest first; a walk that fails drops its cell and the next goes at once. In lava a
   block deep (no node there either): a swim and climb out by hand with the jump key held (`climbWalk`). With none
   planned: the fire on the straight line to the nearest way out the body can walk straight to (`straightWalk`: floor
   and room every quarter block) is put out, or without one the fire round the body; then a straight walk by hand
   through the fire; then a fire resistance potion if one is carried; then a pillar of one block. At most 16 steps
   and 20 s; when nothing worked, a second before the next try. Out of the fire, still burning at health 10 or less,
   it drinks a fire resistance potion when one is carried. Not chosen: a water bucket (the Nether, and the bot carries
   none on purpose); a new setting (the old rule killed the bot in every case built; the new one acts only where the
   old one did, and its strikes break only fire blocks).
2. **A witch fought for the work and not killed is held** (`PveController.workWitch`, `heldWorkWitch`, the guard
   process's hold). The fight's end without her death starts a hold: she is not ignored for the fight's 30 s, she is
   fought again `WORK_WITCH_REFIGHT_MS` (1 s) after a fight on her ended, and between fights guard holds the work
   still (the job does not walk off). The hold ends at her death, at `WORK_WITCH_HOLD_RANGE` 16 with her not aiming
   at the bot, after `WORK_WITCH_HOLD_MS` 60 s from the first fight, after `WORK_WITCH_UNREACHABLE_MAX` 2 fights in a
   row that ended `unreachable` (a witch no fight reaches: standing still in her throw range is worse than the work
   going on; the fight's 30 s ignore then applies), or with no job at work; `firstTarget`'s health rule and the flee
   decide as before.
3. **A body inside a block is dug out** (`Navigator.digInside`): no start node because a block's box is where the
   body is (its feet cell above the floor it stands on, or its head cell): with the dig way on (the default) or a goto
   that digs anyway, that block is dug under the dig way's rules (natural terrain unless the goto digs anyway, the
   break rules: no liquid beside, no gravity block over, not in the protected area), at most 2 a goto, no failure
   counted meanwhile. This frees the body for every walk: the job's, the fight's approach, the fire's.

## Consequences

- Fire, n10 a case, the live kit (before -> after): the ledge 10 deaths -> 0 (8 damage each: the 8 s the flames burn
  on after the fire is out), out of the fire at once; the wood floor 8 -> 0 (8 to 11 damage, the lowest 11); lava's
  fire 9 -> 0 (8 to 15, the lowest 7).
- The witch, n10 (the Realm's scene, the live kit): 10 deaths (24 damage each) -> 0 (no damage; the body dug out of
  the ore at once, she died to the reflex 2.9 to 3.9 s after she came). The hold did not act there (every fight
  killed her): it is proven by unit tests only.
- A fire on the way is struck out (fire blocks only); a hand walk may step through fire the planner would not; a body
  inside natural terrain digs it out (a block the server would have pushed it out of in time, or never).
- The last resorts in a closed 1 x 1 lava pit (n3 an arm): the potion saved the bot 3 of 3 (4 damage); the pillar
  never rose in lava, 3 deaths of 3. Digging out through a wall is not built.
- Not proven: the hand walk through fire and a climb out of lava 2 deep on a server (unit tests only); the hold on a
  server; the Realm; soul fire; a ghast's fire in a real Nether stay; a body inside a block with lava beside it.

## Measured: the fire escape

test/e2e/pve-fire.test.ts on bds-pve, BDS 1.26.65. The live kit (netherite armour, a shield, cooked beef), full health
and food, difficulty normal, the clock frozen at noon, no natural spawns, fire tick on; a run ends at death or 3 s
clear of fire and not burning, at most 45 s; n10 a case:

- **ledge** (the Nether stays' scene): a netherrack ledge one wide, bedrock beside it, the only clear cell within reach
  a closed pocket 2 below, fire in the bot's cell and both cells beside it along the ledge.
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
dropped into the lava a block deep, and no step worked from there (no start node; the pillar was not tried): hence the
climb (it ran in 1 run of the final 10, out after 3.0 s with 5.4 lava damage). A first wood batch (before the final
code) gave 0 deaths in 10, 8 to 14 damage.

The last resorts (`FIRE_CASE=pit`: lava in the feet cell of a 1 x 1 pit with cobblestone walls 3 high: no way out
within reach, nothing a strike puts out; n3 an arm): without a potion the pillar was tried 7 times a run and never rose
(in lava the jump key lifts the body about 0.04 a tick, not a jump): 3 deaths of 3 (22 damage, lava 19.6). With a fire
resistance potion carried: drunk 1.9 s into the escape, 4 damage (lava 3.4), the lowest 16, no death in 3; the bot then
stands in the lava with the effect on (the escape does not run while it lasts, 3 minutes for this potion).

## Open points: the fire escape

- A way out of a closed lava pit without a potion (digging out through the wall: not built; the dig way's rule leaves
  a block with lava beside it alone); leaving lava while fire resistance lasts; the ghast rule (decision 0041 "Open
  points: a Nether trip for experience", item 1).
- Not proven: the hand walk through fire on a server (none of the scenes needed it); the climb out of lava 2 deep
  (unit tests only; 1 deep ran in 1 of the final lava runs); water and powder snow as ways out on a server; soul fire;
  a ghast's fire in a real Nether stay (the ledge is the scene the stays died in, rebuilt with set fire, not
  fireballs); lava over the head; the iron kit (all runs wore netherite); the Realm.

## Measured: the witch held

The rules: [../dev/pve.md](../dev/pve.md) "A witch held for the work". On the Realm (the live kit: netherite armour, a
netherite sword and pickaxe, a shield; guard off, `workGuard` on, `!mine` at a patch a scene laid round the bot, a witch
summoned 8 off) the fight on her ended 3 s after it began with her alive and the job walked off with her throwing: 13
damage; the server pushed the body out of the ore after about 12 s there. The replica (`early-mine.test.ts` `witchlive`,
bds-pve, BDS 1.26.65; the live kit, guard off, `workGuard` on, difficulty normal, the patch filled round the standing bot so
its feet are inside an ore block, a witch 8 off; a run ends at a death, her death, or 60 s; n10 a side):

| arm | deaths | damage a run | lowest health | fights | she died | mined in the run | what happened |
|---|---|---|---|---|---|---|---|
| before | 10 of 10 | 24 in all 10 (her potions 17, the poison's magic 7) | 0 | 1 a run, ended at once (`unreachable`) | in none | 0 | the body stayed inside the ore; no walk, no fight; the mine stopped at 0 of 24 on `health low` after 11.6 to 11.9 s in 8 runs; dead after 12.7 to 13.2 s |
| after | 0 of 10 | 0 in all 10 | 20 | 1 a run | in all 10, 2.9 to 3.9 s after she came (3 strikes) | 3 or 4 | the goto dug the body out of the ore at once (1 block a run), the fight went to her and the reflex killed her before her first throw |

## Addendum: out of a block while idle (Track RF22, 2026-12-14)

Realm check 22: a `/tp` put the bot inside a dirt hillside; it took 0.7 every 0.5 s for 15 s and died idle with a
pickaxe in its hand. Point 3 frees a body only for a goto: nothing walked, so nothing dug. Decided: a process above every
other (`InWallProcess`, priority 102) starts at the server's in-wall damage with the body inside a full block and gets
out at once: a step into a free cell beside the body, else the block at the eyes dug with the best tool carried or the
hand, then the feet's; never a block with lava beside it or an unbreakable one; a built block is dug (the body's life
first); one log line. It needs no setting. Rejected: starting at a body inside a block with no damage (a stale or
unloaded cell in the model would dig the owner's blocks with nothing at stake); leaving it to the next goto (an idle bot
has none).

Measured on bds-pve (`survival-inwall.test.ts`, no armour, full health, a hill 7 x 7 x 3 round the cell the bot is sent
into by `/tp`; the eyes out of every block, seconds after the `/tp`; one run a cell before, two after):

| scene | material | kit | before | after |
|---|---|---|---|---|
| enclosed | dirt | pickaxe / bare | died (22 damage in 5.3 s) both | 1.17 to 1.28 s, 4 damage (dug by hand) |
| enclosed | sand | pickaxe / bare | died both | 1.17 to 1.29 s, 6 damage (the sand over falls in: 4 digs) |
| enclosed | stone | diamond pickaxe | died | 0.72 and 0.8 s, 2 damage |
| enclosed | stone | bare | died | died both (a hand digs stone in 7.5 s) |
| face beside | dirt, stone | pickaxe / bare | 0.49 s, 2 damage | 0.43 to 0.55 s, 2 damage (stepped out) |
| face beside | sand | pickaxe / bare | died both (the sand fell into the open cells) | 1.17 to 1.29 s, 6 damage |

From the first in-wall hurt the dig of dirt by hand takes 0.75 s, so a body is out within about 1 s of the first hurt
for every material and kit but bare hands in stone. Unit cases: `test/unit/rf22.test.ts` (F4).
