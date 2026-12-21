# 0172: The bow

Date: 2026-12-13. Status: accepted. It adds a ranged weapon to the fight rules of
[0079](0079-never-die-to-mobs.md) (the reflex, guard, the floors) and the gear rule of decision 0137 (the junk rule) and
0166 (the slots never spare). One new setting (`mobBow`, off), no new dependency, no truth-pack change. Details are in
[../dev/pve.md](../dev/pve.md) "The bow".

## Context

The bot fought with the sword only. An archer or a witch out of reach was chased (taking arrows or potions on the way)
or left alone, a phantom or a ghast was out of reach for good, a zombie on a pillar or across water was ignored after
the path probe, and a creeper was met at the sword's reach. Bows and arrows from skeletons were thrown away as mob gear
(decision 0137). The owner asked for the bow as gear, used where it is the better weapon, never with a player, pet,
villager, golem or calm mob in the line.

## Decisions

1. **The arrow is modelled from the server, not from Java.** A probe (`test/e2e/bow-probe.test.ts`) measured on BDS
   1.26.60 the draw's speed by ticks, the spawn (0.1 under the eye), the drag (0.99) and gravity (0.05) on every tick of
   watched paths, the order (move, then drag and gravity), the damage by range, Infinity and the crossbow's load and click.
   The aim solves the low arc for the measured flight.
2. **The release waits for the aim that goes with it.** The release is queued before the tick's input packet, so the
   server takes the look sent the tick before. Each tick sends the aim for a release on the next one, and the shooter
   lets go only when that look is within 0.25 blocks at the target of the aim for a release now, after a full draw (21
   ticks). (Comparing it with the next tick's aim instead never let go at a phantom: it moves 0.6 a tick.)
3. **Lead from positions, not velocity.** `EntityInfo.vel` carries only knockback; the mob's motion is its server
   positions over 5 ticks, carried on for the flight and 2 ticks of release lag, level only unless it flies.
4. **Nobody near the line, also past the target.** Players within 2 blocks of the path to the target and 16 blocks on
   (a miss flies on), any non-threat entity within a block of its box; a block's box before the target is no line. A
   hostile near the line may be hit.
5. **The bow where the sword is worse, the sword otherwise.** An archer from 4 blocks that the sword cannot get at (one
   it reaches is rushed: quicker, and fewer arrows taken than standing still to draw), a witch from 4, a flyer, a creeper
   from 16 to 9, any mob the sword cannot get at; nothing while a melee mob the sword can reach is within 6. With no
   sword or axe every threat is shot (a creeper within 6 aside), and a lone archer (the only hostile within 16) is shot, not
   run from, while the bow is shooting (down to `fleeHealth`) or at 14 health or more with a shot now; with any other
   hostile near, or no shot, the bot runs as before. A process just over guard (65) takes the body for it; the in-place defence, the night
   shelter, the flee and the rise outrank it. A mob with no shot for 2 s is left to the sword for 10 s.
6. **The best bow and the arrows are gear while the setting is on**: the unload keeps them, the junk rule keeps the bow
   and up to 64 arrows; spare bows are junk as before.
7. **Off by default** (`mobBow`): a new weapon that stands still to shoot ships off until it has run on real ground.

## Measured

The arrow (BDS 1.26.60, the probe): the table in [../dev/pve.md](../dev/pve.md) "The bow". A standing zombie was hit 24
times in 24 from 6 to 30 blocks and from 6 below; walking zombies and creepers 9 of 9; a strafing skeleton 3 of 3 at 17
to 20 and 0 of 3 at 7 to 10.

The rules, with the full bot and guard on: a zombie on a pillar 7 high and 10 off was not killed in 25 s with `mobBow`
off (0 shots) and was killed in 7.5 s with it on (1 shot, 1 hit); with a villager in the line to a skeleton on a pillar,
0 shots in 10 s and the villager unhurt, then 1 shot and 1 hit once it was gone.

The gauntlet (bds-gaunt, the mobs summoned in a ring 7 blocks round the bot, the kit's bow in the main inventory and 64
arrows): `mobBow` off, 2 runs a cell, against the final rules, 3 runs a cell (2 where a cell's rule did not change after
the A/B run). Damage is a run's mean, time the mean time to clear.

| Kit, cell | Off | On |
|---|---|---|
| live, 1 skeleton | 0, 2.7 s | 0, 2.6 s, no shot (the sword's) |
| live, 4 skeletons | 1.4, 13.9 s | 1.2, 14.3 s, no shot |
| live, 1 pillager | 0.5, 3.0 s | 0.3, 2.7 s, no shot |
| live, 1 witch | 0, 1.8 s | 0, 4.9 s, 7 of 7 hits |
| live, 2 phantoms | 0 of 2 cleared | 1 of 2 cleared, 1 of 2 hits |
| live, 2 zombies; 2 creepers | 0, 5.3 s; 0, 6.2 s | 0, 4.9 s; 0, 6.2 s, no shot |
| live, mixed 4 | 1.4, 14.6 s | 0.8, 11.4 s, 3 of 3 hits |
| bare, 1 skeleton | runs 60 s, not cleared | 3.0, 4.4 s, 9 of 9 hits |
| bare, 1 pillager | runs 60 s, not cleared | 4.0, 5.6 s, 9 of 12 hits |
| bare, 1 witch | 20 (lowest 1), not cleared | 0, 5.2 s, 11 of 11 hits |
| bare, 2 zombies | 19.3 (lowest 5.4), 1 of 2 in 32 s | 0, 7.6 s, 18 of 18 hits |
| bare, 4 skeletons; mixed 4; mixed 8 | runs: 4; 0; 1.5 | runs: 2.3; 0; 0 |

0 deaths in the 63 runs with the setting off, and in the 36 runs of the last rules (the live kit's 15 before the end of a
stuck draw was added). The live kit's mixed 8 is the witch's potions either way: 1.6 to 28.9 damage off (3 of 4 runs over
27), 0.7 to 28.7 on (3 of 7). Over every run with it on, 206 hits of 215 arrows: 123 of 131 within 8 blocks, 78 of 79 at
8 to 16, 5 of 5 at 16 to 24. The rules were set by these runs: an archer at 7 shot by the live kit took 4.2 to 5.5 s
against 2.4 to 3 s by the rush, and 4 of them 4.1 to 4.2 damage against 1.4 to 2 (decision 5); a creeper 7 off was never
shot in 4 runs (now from 9 to 16); the bare kit standing to shoot died in 2 of 2 runs against 4 skeletons, 1 of 2 against
a pillager (its flight cut the bow fight at 13 health), and in 5 of 10 runs of the mixed sets (stuck at full draw with an
aim that never held, now ended after 2 s). pve-combat on bds-pve (the default settings): 13 of 13.

## Not done

Shooting while walking or flying; picking up the arrows shot; crafting a bow or arrows when they run out; tipped
arrows chosen by effect; the crossbow's damage (its load and shot were measured, not a hit); phantoms (1 hit in 3 shots
over 4 runs: they circle out of the line and the shot is given up); a skeleton strafing within 10 (0 of 3 in the probe);
a bare bot against two archers or more (it runs, as before); a real world's hills, forests and caves.

## Addendum: Track BW2 (2026-12-13)

Realm check 17 found five faults with `mobBow` on: a fight's pickup threw the bow's 57 arrows away (1064 at home took the
junk rule's arrow cap to 0); a bare bot with `mobDodge` on dodged one skeleton 36 to 41 s before the bow killed it in
about 3 s, its flight line `recovering (health 20.0 < 14)`; drowned 15 to 27 off in water took 119 arrows for 9 hits,
and the bow kept on one while a skeleton nearer shot the bot; an armour stand in the line was shot through and broken;
a zombie on a pillar's top, knocked back from the edge by the first hit, was out of the line for good. Details are in
[../dev/pve.md](../dev/pve.md) "The bow".

8. **The carried arrows and the best bow are the bow's gear whatever home holds.** With the setting on, the junk rule's
   arrow cap is `ARROW_KEEP` with nothing taken off for the home chests (`JunkOptions.bowGear`), and the slots the unload
   keeps (`bowGearSlots`) are never thrown as surplus; a pickup tops the arrows up to 64.
9. **The bow before the dodge.** The dodge, like the run from a lone archer (decision 5), starts no flight from a lone
   shooter the bow has a shot at (`bowTakesArcher`), and a dodge under way ends when the bow has one and no other hostile
   is within 24 (`BOW_LONE_END`: an end at the start's 16 flipped back and forth in a crowd at that range). The flight's
   start line names its cause (a crowd, a witch, the shooters, the dodge) where it said `recovering`.
10. **Water is modelled, and a mob deep in it is left.** A tick that ends in water keeps 0.6 of the arrow's speed
    (measured, gravity as in air). When the air aim meets water the aim is solved again through it, and a shot is taken
    only with at most 5 blocks of water on the way and 1.2 blocks a tick at the body (below it the damage is half or
    less): a drowned near the surface is still shot, one deep in the water is not.
11. **Misses end a target**: 3 in a row leave the mob alone 30 s.
12. **A mob that hit the bot comes first.** One that hit it within 10 s is the first target; while it is the sword's, no
    mob farther off is shot, and a shot under way at a farther mob ends at such a hit.
13. **Everything an arrow would hit is a bystander**: armour stands, paintings, leash knots, end crystals, boats and carts
    by their boxes, item frames as a stop; only items, orbs and projectiles are not.
14. **A short walk for a line.** With no shot for a block in the way, the nearest place within 12 blocks with a full-draw
    line (dry, within range, no nearer the mob, inside guard's area, the line holding from 0.6 nearer too) is walked to
    on the walk's own way, at most twice a mob in a minute; with no such place the log says so and the bot waits.
15. **Still off by default.** The faults are fixed on built ground; the next Realm check decides.

### Measured

The probe's new `faults` and `water` cases (`test/e2e/bow-probe.test.ts`, bds-pve; the base is ffcc4785 with the same
probe file):

| case | base | after |
|---|---|---|
| armour stand 7 off in the line to a skeleton on a pillar | 2 shots while in line, the stand broken | 0 shots while in line, the stand whole |
| minecart in the line | 1 shot while in line | 0 shots while in line |
| zombie on a 3 x 3 pillar 8 high, at its centre | 0 shots in 40 s | a step to a line, 1 hit knocked it off, the sword killed it: dead in 7.7 and 8.5 s (2 runs) |
| the same at its back edge | 0 shots in 40 s, 0 walked | a walk of 6 to 7 blocks, 1 hit; the hit knocked it off the back (onto the ground, the sword's) |
| a zombie on a pillar shot at, a skeleton 11 off shoots the bot | 6 shots at the zombie after the skeleton's first hit, the skeleton dead 14.6 and 15.2 s after it came, 6.4 and 9.6 damage | 0 shots after the hit (`left to the sword (skeleton #… hit me)`), dead 8.7 s after it came, 6.4 damage |
| a drowned free in a basin 8 deep, 15 off | 13 shots, 4 hits, dead in 15.1 s | 0 shots (its feet 5.7 to 7.9 under the surface the whole 30 s) |
| a drowned held with its head 1 under, 6 to 18 off | | 16 hits of 16 (water aim 5.8 to 8.9 damage within 10, 2.4 to 7.9 at 14, 3.0 to 4.8 at 18) |
| the same, its head 5 under | | 16 misses of 16 (no arc gets there): now not shot |

The gauntlet on bds-gaunt, bare kit with the bow (`MOBS_BOW=1`), `mobDodge` on, `MOBS_AB=mobBow` (2 runs a cell a side;
the crowd cells 3 more each side after decision 9's end radius, the single cells 2 more with the bow on; times and
damage are the means of each set of 2 or 3):

| cell | base, bow on | after, bow on | bow off (either) |
|---|---|---|---|
| 1 skeleton | dodged 60 s, 0 shots, not cleared; `recovering (health 20.0 < 14)` | 4 of 4 cleared in 4.1 to 4.6 s, 3 to 4.5 damage, 11 of 11 hits | dodged 60 s, 1.5 to 2.5 |
| 1 pillager | 0 shots, not cleared, 7 damage | 4 of 4 in 6.2 to 6.5 s, 5.5, 14 of 19 | not cleared, 5.5 to 7.5 |
| 1 witch | 1 of 2 cleared, in 53.8 s (4 shots after 48 s of dodge) | 4 of 4 in 4.9 s, 0, 14 of 14 | not cleared, 0 |
| 2 zombies | | 4 of 4 in 6.8 to 6.9 s, 0, 22 of 22 | 2 of 2 in 28.6 s, 3 |
| 4 skeletons; mixed 4; mixed 8 | | 0 deaths in 9 (5.3; 0; 1.3) | 0 deaths in 15 (1.3 to 5.5; 0; 1.3 to 4) |

Two deaths in the first set with the bow on, none with it off: a dodge from 4 skeletons ended when one of them was the
only hostile within 16 for a moment and started again at once, and the bot died to their arrows 13 s later (decision 9's
end radius 24 came from it); in `mixed-4` the dodge held the body for all 41 s with a skeleton following at 6 to 7 (5
arrows) and no bow episode, the dodge's own case; neither was met in the 9 runs after. pve-combat on bds-pve (the
default settings): 12 and 11 of 13 in two full runs (the base 13 of 13 once): the misses were the re-targeting case's
hit count (20 against 10 and 12 against 6 over 5 runs a side) and a flee to the shelter that timed out once; alone, the
flee passed, and the re-targeting case over 10 runs a side passed on both (31 against 27; the base 19 against 13). The
bow is off there.

## Addendum: Track BW3 (2026-12-13)

Realm check 18, the check before the setting goes on live, found the bow and guard's sword taking the body from each
other at night: five guard fights cut (`process: bow started (was guard)`, `combat: zombie interrupted after 6 ticks`),
the bow on a zombie 22 to 25 off the map had no way to, then `left to the sword (zombie close by)` with no arrow loosed,
and again; a spider on a wall 4.4 off went from one to the other 4 times in 1.5 s. The bow cut the instant build's walk
for a creeper 22 off (3 misses). The dodge took a sword in a main slot for no blade, and started 85 ms after a lone
skeleton came, before the bow had looked. A slowed zombie on a pillar's top 13.2 off was missed 3 times in a row: the
model's path passed 0.04 over the top's near edge. The unload's `kept` list left out the bow's arrows; a stand in the
line gave no bow line and a villager's said `villager_v2`. Details are in [../dev/pve.md](../dev/pve.md) "The bow".

16. **The sword's fight is the sword's.** While guard fights a mob the bow takes neither it nor another mob, but for a
    threat to the body (a mob that hit the bot within 10 s, or a creeper in the bow's band that targets the bot) while
    guard's mob is more than 8 blocks off (`SWORD_HOLD`: a zombie walks the 2 blocks to the sword's 6 in about a draw).
    Guard's pick before its fight goes to the bow only when it is a mob the bow is for (an archer or a witch, a flyer, a
    creeper in the band).
17. **A melee mob out of the sword's reach is shot only within guard's radius.** Farther off it is no threat to the bot,
    and if it finds a way the sword meets it; it is not walked for either, and the walk for a line (decision 14) ends
    within that radius of it.
18. **One hand-over a mob.** The mob shot that comes within the sword's 6 is the sword's for 30 s (`BOW_HANDOVER_MS`), not
    the bow's again the next time the map loses the way to it.
19. **A job's walk is cut only for a threat to the body.** With a command, a chore or the walk home holding the body (or
    waiting while the bow holds it), and no guard mob, the bow takes only a mob that hit the bot or a creeper in the band
    that targets it. The brief's "a creeper within 9 that comes on" is read as the band (9 to 16): the bow never draws on
    a creeper nearer than 9.
20. **The dodge counts a blade anywhere carried**, as the run from a lone archer does: it is pulled to the hand.
21. **The bow's first look.** A lone archer or witch first met 500 ms ago or less (`BOW_FIRST_LOOK_MS`) is the bow's while
    it has no shot yet; then the dodge or the run as before. The Realm's log did not show why the bow had no shot in
    those 85 ms (no debug lines; the same spot alone gave the bow its start 25 to 86 ms after the summon).
22. **An arrow needs room past a block's edge.** Before the target the path keeps `ARROW_CLEAR` 0.15 from every block's
    box in the cells round it (not within the bow's first block): measured, a path 0.07 or more past a pillar's edge hit
    15 of 15, 0.05 missed 3 of 3 (each arrow in the edge), 0.02 hit 2 of 3; twice the least that held, for the arrows'
    spread and the release's slack. Such a mob is a blocked one: the walk for a line (decision 14) finds a place.
23. **Plain words.** The unload's `kept` list names the bow's arrows (a kept slot that is no gear stays and is said with
    the kept); a bystander in the line is said once in 30 s a mob (`not shot, an armour stand in the line`), and a thing
    is named in plain words (`a villager`, `an armour stand`, a player by name).
24. **On live after this track.** The default stays off; the coordinator turns `mobBow` on live after the merge.

### Measured

The probe's new `night`, `job`, `dodge` and `edge` cases (`test/e2e/bow-probe.test.ts`, bds-pve; the base is cbc207a9
with the same probe file). `night`: guard on (radius 16), a netherite sword, a bow and 64 arrows, netherite armour;
zombies 5 and 12 off, one on a plateau 7 high 24.5 off with a stair a block wide down from it, a spider behind a wall
5 high 3 off (it climbs it 3 to 4 off) or 5 off; 90 s.

| night, `mobBow` on | base | after |
|---|---|---|
| guard's fights cut by the bow (`bow started (was guard)`, `combat: zombie interrupted`) | 5 in 6 runs (2, 0, 2, 0, 1, 0) | 0 in 7 |
| the bow's episodes | 10 in 6 runs (19 shots, 13 hits, 5 walks for a line), all on the plateau's zombie 20 to 25 off | 0 in 7 |
| the three near mobs dead (wall 3 off, 4 runs a side) | 12.9, 18.2, 28.0, 14.9 s | 12.3, 6.3, 12.5, 8.4 s |
| the plateau's zombie | shot from 20 to 25 off, dead by the bow in 4 of 6 | left; it came down to the sword in 2 of 7 |
| damage | at most 0.4 a run (the spider) | at most 0.7 a run (the spider) |

With `mobBow` off (5 runs) the night was as the after column (0 bow, at most 0.7 damage). RC18's spider going from bow
to sword 4 times was not met on BDS in the 13 runs with the bow on (the hand-over is held by a unit case).

`job`: guard on, an iron sword, the bow and 64 arrows, a walk of 40 blocks along x (2 runs a case a side):

| case | base | after |
|---|---|---|
| a creeper slowed on a pillar 7 high 22 off (RC18's) | the walk cut 2 of 2, 1 shot each, the walk 13.8 and 14.4 s | not cut, 7.9 and 7.9 s |
| a zombie slowed on a pillar 7 high 11 to 12 off | the bow took the body 2 of 2 (a step for a line; one ended `missed (3 misses in a row)`), 17.3 and 14.7 s | not taken during the walk, 10.6 and 10.6 s |
| a creeper 13 to 16 off on the ground that comes on | cut 2 of 2, dead (3 of 3 hits), 13.4 and 11.9 s | cut 2 of 2, dead (3 of 3), 11.7 and 11.7 s |

`dodge`: a lone skeleton summoned 15 off, `mobDodge` on, guard on (3 runs a case a side):

| case | base | after |
|---|---|---|
| an iron sword in a main slot, no bow | dodged 3 of 3 (the flight started 205 to 221 ms after the summon), 60.4, 60.3 and 36.1 s (the sword after a dodge of 30 s), 0, 7 and 8 damage | 0 dodges, guard pulled the sword and killed it in 4.8 to 5.5 s, 4 damage each |
| a bow and 64 arrows, `mobBow` on | 0 dodges (the bow's start 172 to 280 ms after the summon), dead in 4.0 to 4.2 s, 9 of 9 hits | the same: 171 to 211 ms, 4.0 to 4.2 s, 9 of 9 |

RC18's start of the dodge 85 ms after the summon, before the bow had looked, was not met on BDS (the first look is held
by a unit case).

The gauntlet on bds-gaunt (`MOBS_BOW=1`; 2 runs a cell; times and damage the means): the bare kit with `mobDodge` and
`mobBow` on (after only; BW2's after in brackets), the live kit with `MOBS_AB=mobBow`:

| cell | bare, after (BW2) | live, base: bow on / off | live, after: bow on / off |
|---|---|---|---|
| 1 skeleton | 2 of 2 in 4.6 s (4.1), 2 damage, 6 of 6 hits | 2.4 s, 0 shots / 2.6 s | 2.6 s, 0 shots / 2.5 s |
| 1 pillager | 2 of 2 in 4.6 s (6.2), 3.5, 6 of 6 | | |
| 1 witch | 2 of 2 in 4.4 s (4.9), 0, 6 of 6 | 5.2 s, 7 of 7 hits / 1.9 s | 4.5 s, 6 of 6 / 2.1 s |
| 2 zombies | 2 of 2 in 6.8 s (6.8), 0, 11 of 11 | | |
| 4 skeletons; mixed 4 | dodged as before, 0 shots (4.5; 2 damage) | mixed 4: 12.8 s, 1.8 damage, 4 of 4 / 12.0 s, 0 | mixed 4: 9.9 s, 0.6, 3 of 3 / 8.0 s, 0 |

0 deaths in the 36 gauntlet runs; every cell cleared but the bare crowds (as before).

BW2's `faults` case on the final source (BW2's after in brackets): an armour stand and a minecart in the line, 0 shots
while in line, the thing whole, and now `not shot, an armour stand in the line` (`a minecart`) said; a zombie slowed on
a 3 x 3 pillar 8 high, at its top's middle: a step of 4 blocks back for a line (2 to 3 before the clearance), 1 hit that
knocked it off the back, where it lay 16.4 off, beyond guard's 16, for the rest of the 40 s in 2 of 2 (dead in 7.7 and
8.5 s: from the nearer place it lay within 16); at its back edge, the nearest line is 18 or more off with no clearance
at all (21 with it): no walk, `no clear line from here, nor from a place a short walk off` once in 30 s (a walk of 6 to
7 and 1 hit); a zombie up a pillar 18 off and a skeleton 11 off shooting the bot: the zombie is not shot (out of the
sword's reach beyond guard's radius), the sword killed the skeleton 4.2 s after it came with 0 damage (8.7 s, 6.4); a
drowned deep in a basin: 0 shots (0).

## Addendum: Track BK1 (2026-12-13)

With `mobBow` on live, the bot got no bow by itself: after an unload with the setting off had stored the bow, it carried
none, and `!get bow 1` answered `no way to get bow yet: it needs string, which is not gathered, mined, hunted or crafted
from those` while the home chests held 51 bows (it never looked there). Details are in [../dev/pve.md](../dev/pve.md)
"The bow" ("The kit from home") and [../get.md](../get.md) "A bow and arrows from the stock".

25. **The kit comes from home by itself.** With the setting on, the home chore (at home, idle, a read chest known, no
    `!test inv` save held; after an unload that is due, with `autoUnload` on or off) takes what the kit lacks and the chest
    memory says the chests hold: a bow when none that shoots is carried, the arrows up to `ARROW_KEEP` 64 when fewer than
    `ARROW_LOW` 32 are carried or a bow is fetched anyway. The bow is chosen at the chest by the bow choice's own ranking
    (Infinity, then Power, then the uses left). The carried boxes are not asked: a box gives any bow, worn too.
26. **A worn bow is mended or swapped at the same step.** Worn is fewer than `BOW_WORN_SHARE` 10 % of a new bow's uses
    left (38 of 384). A worn plain bow (the one carried, or the one just taken when only worn ones were at home) is
    mended, not swapped: plain bows from home are joined into it in the crafting grid by RF11's join (junk.ts
    `bowJoins` and `Crafter.combine`, [../dev/inventory.md](../dev/inventory.md) "Bows of one kind combine"), the most
    uses left first, while it is worn, at most `JOIN_TAKES` 3 takes a pass (one still worn after a join is not
    swapped: the join is its mend); only when no plain bow from home was joined into it is it swapped for a better one (the worn one is then a spare, the junk rule's). A worn enchanted bow is never joined (the
    join strips the enchantments): it is swapped for a bow from home that ranks above it and is not worn itself, and
    goes into a home chest (never junk), or, with none better at home, kept (an anvil may join it later).
27. **What the chests gave none of is not asked again until they change.** The memory keeps no wear (the elytra's
    rule, `HomeElytraMiss`, Track K10): a part that came back empty waits for the count there to change, and a pass that
    took nothing waits 10 minutes. One log line a pass (`bow kit: took a bow (Infinity, 384/384 uses); took 64 arrows, 64
    carried`).
28. **`!get bow` and `!get arrow` take from the stock before a recipe.** `!get` had no chest source at all ([0040](0040-bring.md):
    it makes, `!bring` moves). The narrowest one is these two items only: from the carried boxes, then the home chests
    (Supply.ensure, the best bow first), the rest to the obtain job as before. Every other item stays `!bring`'s.

### Measured

`test/e2e/home-bowkit.test.ts` on bds-home (BDS 1.26.65): a home with 3 plain and 3 Infinity bows (one also Power II) in
one chest and 128 arrows in another; the base is 5b1ca552 with the same test file (`BK1_BASE=1`, no assertions, 40 s a
wait).

| case | base | after (2 runs) |
|---|---|---|
| `!get bow 1`, `mobBow` off | `get bow: no way to get bow yet: it needs string, ...` (0.2 s), nothing taken | `getting 1 bow: from the chests at home (6 there)`, `get bow: took 1 bow (Infinity, Power II, 384/384 uses)` in 1.6 and 1.6 s |
| `!get arrow 20` | `get arrow: no way to get arrow yet: it needs flint, ...`, nothing taken | `get arrow: took 20 arrow` in 2.4 and 2.5 s |
| `mobBow` on, nothing carried, at home | no bow, 0 arrows after 40 s | the best Infinity bow left and 64 arrows in 3.7 and 3.9 s, one `bow kit:` line |
| an Infinity bow with 14 uses left | kept after 40 s | a new Infinity bow in 2.3 and 2.1 s, the worn one into a chest |
| a plain bow with 24 uses left (the worn Infinity one also at home) | kept after 40 s | a fresh plain bow from home joined into it in the grid in 2.1 and 2.9 s: `joined 1 plain bow from home into the worn one (24 -> 384/384 uses)`, one bow carried (the truth pack's count) |

## Addendum: Track BW4 (2026-12-13)

Realm check 19, the first with `mobBow` on live, found the bow's arrows spent on phantoms: 18 episodes in about 10
minutes of night, 33 shots for 31 hits and 5 kills, the arrows from 64 to 9; most episodes ended `out of range` after 2
hits, the phantom climbing away, and arrows shot up are never picked up. The bow still took the body between guard's
fights and during a walk guard had paused (`process: bow started (was guard)` 3 times, once for a phantom 22.8 off with
no shot), and one episode ended `not shot: no bow to hold` as the eater fetched a carrot in the same ticks. The walk for
a line on a creeper 15.4 off and 7 up (`stepping to ... (8 blocks)`) walked 11.3 and left it about 17 off, out of the
band, never shot. At home the log said `no clear line` every 30 s for a far zombie. Details are in
[../dev/pve.md](../dev/pve.md) "The bow".

29. **A phantom only diving at the bot, or near and hurt.** A phantom circling or climbing is too high for the aim, gone
    by the time the arrow comes, and the arrows shot up are lost. It is shot while it comes at the bot's body
    (`phantomDiving`: its motion over 5 ticks comes at the body at `DIVE_CLOSE` 0.15 a tick or more, within about 45
    degrees) from far enough off for the release to come before it is `PHANTOM_STRIKE` 5 from the body (nearer, the
    sword's strike meets it, and the bow in the hand would take the sword's place; 1.5 times the margin to take it up,
    as a dive speeds up), or when it is within `PHANTOM_NEAR` 12 and farther than 5 with at most `PHANTOM_KILL_HP` 12
    health, not climbing away nor struck in the last 2 s, and still within 12 at the release; one miss leaves it 30 s,
    and the episode ends as soon as it is no longer such a phantom (`out of range (it flew off)`; a dive into reach
    before the release: `left to the sword`). A diving phantom is a threat to the body (decision 19).
30. **Arrows kept for the ground.** No phantom is shot with `ARROW_RESERVE` 16 arrows or fewer carried (a bow of
    Infinity has no reserve): the archers, witches and creepers the bow is for come on foot.
31. **No walk for a line on a flyer**: it is elsewhere by the time the walk ends.
32. **Guard's next mob is the sword's.** Guard's pick that has not started holds the turn as its fight does unless it is
    a mob the bow is for (decision 16), and between two fights (while guard collects the drops, and `GUARD_NEXT_MS` 3 s
    after a fight while guard probes the next path) its next mob within its radius counts as such a pick.
33. **A paused job is a job.** A command not held by `!pause`, and a process under guard's rank that guard or the bow
    paused (a walk stopped for a fight), keep the job's rule (decision 19): only a threat to the body is shot.
34. **The hand is pulled again.** A pull or a draw that lost the hand (a bite, a strike) is tried again, 3 pulls an
    episode; the episode ends `no bow` only with no bow carried. The survival kit counts the bow's episode as a fight
    (no bite while health is 6 or more).
35. **The walk for a line keeps the mob in the band**: within the view's range from the place, and a creeper within 15
    (`CREEPER_SHOOT` less a block: the walk ends near its goal, not on it). With no such place it says so once a mob.
36. **A creeper's shot is not given up for a nearer hitter.** A creeper in the band comes before a mob that hit the bot
    in the choice (`bowChoice` ranks it first; decision 12 left it so); the shot's stop for a nearer mob that hit the
    bot now agrees, where the two took turns each tick (the gauntlet's mixed 4: 13 episodes in 0.4 s on one creeper).
37. **On live as before.** The default stays off; live keeps `mobBow` on.

### Measured

The probe's new `phantom`, `between`, `paused` and `creeper` cases (`test/e2e/bow-probe.test.ts`, bds-pve; the base is
5b1ca552 with the same probe file). `phantom`: netherite armour and sword, a bow and 64 arrows, guard on (radius 16),
`mobBow` on; 3 phantoms summoned in a ring over the bot (`<up>x<ring>`), 60 s, 2 runs a setup. Summoned 18 over it (6 to
its side) they glide to 14 over it and stay there, out of the aim: 0 shots in 3 runs of 120 s on the base. From 6 to 10
over it they dive once, take the sword's strike and climb to about 65 over it, where they circle (some despawn).

| phantom, 2 runs a setup | base: episodes, shots / hits, arrows used, phantoms dead | after |
|---|---|---|
| 6 over, 16 off | 3, 4 / 4, 4, 0 | 4, 4 / 4, 3, 0 |
| 10 over, 7 off | 3, 2 / 1, 2, 0 | 0, 0, 0, 0 |
| 8 over, 12 off | 5, 7 / 6, 7, 1 (the bow's) | 5, 1 / 1, 1, 0 |
| all 18 phantoms | 11 episodes, 13 shots, 11 hits, 13 arrows, 1 dead: 13 arrows a kill | 9 episodes, 5 shots, 5 hits, 4 arrows, 0 dead |
| the phantoms' health drops of 1 (the sword's strike with the bow in the hand; with the sword 9) | 13 of 24 | 2 of 19 |

No damage to the bot in any run. Kills are rare on BDS either way: a struck phantom climbs out of the aim and stays up.
The first version shot every dive (no `PHANTOM_STRIKE`): 16 episodes, 4 shots, 3 hits, but 14 of 18 health drops were
the bow-hand strike of 1 (dives from 5 to 10 off taken up with no time for a draw), which set the strike margin, the
start margin and the 2 s after a strike.

`between`: guard on, the kit above; zombies 4 and 12 off on the ground and one slowed on a 3 x 3 pillar 7 high 12 off
(out of the sword's reach, no threat to the body). `paused`: an iron sword, the bow, a walk of 40 blocks with a zombie
coming down the way from 26 off (guard stops the walk for it) and a zombie slowed on a pillar 7 high 10 to 19 off.
`creeper`: a creeper slowed at the back of a 3 x 3 pillar's top whose near face is 12 off, 6 high (RC19's 15.4 off) or 5.

| case | base | after |
|---|---|---|
| between, `mobBow` on: the bow's start between guard's two fights | 2 of 2 (`bow started (was guard)` on the pillar's zombie 14.4 and 14.6 off, then `left to the sword (zombie close by)`) | 0 of 4: the pillar's zombie shot once both are dead |
| between: cleared | 15.2 and 15.6 s, 0 and 0.7 damage | 13.6, 13.9 and 14.2 s, and once not (the hit knocked it back from the edge, out of the line) in 60 s; 0 damage |
| paused: the bow during the walk | 2 of 2 (`bow started (was guard)`, a step of 2 and 4 blocks for a line, 0 shots); the walk 10.1 and 11.5 s | 0 of 2; 9.3 and 9.2 s |
| creeper 6 high | a walk of 4 blocks to a place 19.2 off (level 18.3), 0 shots, 2 of 2 | no walk, `no clear line from here, nor from a place a short walk off` once, 0 shots |
| creeper 5 high | (a place in the band, as before) | a walk of 9 and 10 blocks to the side, the creeper 14.5 off from there, 1 shot and 1 hit each (knocked back out of the line), not dead in 30 s |

With `mobBow` off the `between` runs were as before (0 bow; the pillar's zombie left). BW3's `night` case after the
guard and job rules (2 runs, the bow on): 0 episodes, 0 guard fights cut, cleared in 51.1 and 19.6 s, 0 damage. RC19's
`not shot: no bow to hold` was not met on BDS (the retries are held by unit cases).

The gauntlet on bds-gaunt (`MOBS_BOW=1`, 2 runs a cell a side; times and damage the means): the live kit with
`MOBS_AB=mobBow`, the bare kit with `mobDodge` and `mobBow` on (BW3's after, the base here, in brackets).

| cell | live, bow on | live, bow off | bare |
|---|---|---|---|
| 2 and 4 phantoms (10 over, 7 off) | 1 episode, 0 shots in 4 runs (base: 7 episodes, 2 shots, 0 hits); cleared 1 of 4, 0 damage | cleared 1 of 4, 0 damage | 2 phantoms: 0 shots, 0 damage |
| 1 skeleton | 2.9 and 2.7 s, 0 shots (2.6) | 2.9 s | 4.5 s, 4 damage, 6 of 6 hits (4.6) |
| 1 pillager | | | 4.6 s, 3.5, 6 of 6 (4.6) |
| 1 witch | 5.5 s, 8 of 8 hits, 0 damage (4.5) | 2.1 s | 5.0 s, 0, 7 of 7 (4.4) |
| 2 zombies | | | 7.1 s, 0, 11 of 11 (6.8) |
| mixed 4 | 11.1 and 13.8 s, 0.9 and 3.3 damage, 0 shots (9.9 s, 0.6) | 11.0 s, 1.0 | |
| mixed 8 | 0.2 damage, cleared 1 of 2 | 28 damage (lowest 1.3), cleared 1 of 2 | |

Before decision 36 the mixed 4 with the bow on took 15.4 s and 1.2 damage, one run's creeper taken up and given up 13
times. 0 deaths to mobs in the 45 gauntlet runs; 4 more were the harness's (3 at a spot inside a block, suffocating
from the start, and one not at rest), and the cells were run again.

## Addendum: Track BK2 (2026-12-13)

Realm check 20, the first with the kit from home on live, found the kit's choices wrong. The unload threw 72 arrows away
while the only bow carried was spent (1 use left): with no bow that shoots nothing was kept for the bow, and the arrows
were over their cap. The kit and `!get bow` took a Power II bow with 15 uses left over about 49 plain bows with 200 to
380, and the field junk kept that bow and threw a plain one with 356 away after joining a skeleton's bow into it. The
kit ran only within 8 of home, where the bot rests 10 to 13 off and a scan or an unload ends 20 to 22 off (each pass
took a `!home go`). The Mending hand selected the pickaxe 3 times in 0.3 s while the bow drew and used up its pulls; a
refused walk to orbs was logged every 13.5 s for 2.5 minutes. And 8 of 11 phantom episodes ended `left to the sword (it
dives into reach before the release)` 0.25 to 0.8 s in, 7 with no shot. Details are in [../dev/pve.md](../dev/pve.md)
"The bow".

38. **Arrows are never junk while the setting is on**, whatever bow is carried, even none that shoots. The unload keeps
    arrow stacks, the biggest first, until 64 or a little more are kept beside the best bow that shoots, and stores the
    rest like loot; with no bow that shoots it keeps none and stores them all. A chest's arrows are never taken out as
    junk, and every pickup (a fight's collect, the builder's) tops the carried ones up to 64. A spent bow (1 use left)
    is not kit.
39. **A bow that is not worn comes first.** The bow choice's ranking puts every bow with a tenth of its uses or more
    before every worn one, then Infinity, Power and the uses left as before (decision 25). It is the one ranking for the
    hand, the unload's and the junk rule's kept bow, the kit's take and `!get bow`. A worn enchanted bow is swapped for
    any bow that is not worn, a plain one too (a worn Power II bow shoots 4 more times; a plain one with 356 uses
    shoots 356 more).
40. **Every chest is asked for a bow that is not worn first.** The memory keeps no wear, and the take reads its choice
    at each chest, nearest first: a take by the ranking alone gave the best of the first chest, worn or not. With no
    bow that shoots carried the kit asks for one that is not worn first, and only then for the best there is; `!get bow`
    asks the home chests for one that is not worn before a carried box (a box gives any bow) and the rest. The
    withdrawal leaves a chest whose stacks its choice refused out of its next round, so the round goes to the next chest.
41. **The kit where the chests are in reach.** The home chore's `bow` job runs where the home logistics count the
    chests in reach (`homeChestRadius` plus 8 across, 16 up or down); its take walks to them. The chore's other jobs
    keep the 8 of home: an unload, a scan and a tidy are what the bot does on arriving, and they stay there.
42. **The Mending hand waits for the bow.** No hold for orbs starts while a bow episode runs, from its start, and one
    under way ends, as for a flight or the flee. A walk to the same orbs refused for the same reason is logged once.
43. **A dive taken up only with time for the release.** At take-up the room to 5 from the body is counted at the dive's
    own speed or `DIVE_SPEED` 0.4 a tick, whichever is faster (a dive speeds up as it comes in), and must last the
    release and 2 ticks for the pull: no dive is taken up nearer than 14.6. A dive already drawn on keeps BW4's margin.
    The arrow budget stays as decision 30 left it.
44. **On live as before.** The default stays off; live keeps `mobBow` on.

### Measured

`test/e2e/home-bowkit-worn.test.ts` on bds-home: three chests, N 3 east of home (the nearest to a bot at home) with the
case's worn Power II bow (15 of 384 uses), P 6 west with plain bows of 380, 300, 250, 200 and 184 uses, R 6 north with
128 arrows; each case after a fresh `!chests scan`. The base is 43d761fd with the same test file (`BK2_BASE=1`, no
assertions, 40 s a wait; swap and reach also run on their own, with no case before them).

| case | base | after (2 runs) |
|---|---|---|
| `mobBow` on, nothing carried, at home | the Power II bow with 15 uses from N, in 4.2 and 3.9 s | the plain bow with 380 uses from P and 64 arrows, in 7.3 and 7.3 s (`bow kit: took a bow (380/384 uses); took 64 arrows, 64 carried`) |
| `!get bow 1`, `mobBow` off | `get bow: took 1 bow (Power II, 15/384 uses)` in 1.4 and 1.4 s | `get bow: took 1 bow (380/384 uses)` in 3.8 and 3.8 s |
| the worn Power II carried, N empty | kept after 40 s: `bow kit: no bow taken (the chests at home gave none (the 5 there do not fit))` | swapped for the plain 380 in 3.1 and 2.3 s, the worn one into a chest |
| nothing carried, 20 blocks from home | nothing after 40 s, the bot still 20.0 off | the kit in 8.9 and 9.1 s, its take ending by P 5.2 from home |
| the only bow spent (1 use), 72 arrows, `!unload` | `threw away 2 rotten_flesh, 72 arrow (junk)` (3 of 3) | `unloaded: 72 arrow -> chest ..., 1 bow -> chest ...`, 0 arrows thrown |

The probe's new `mendhand` case on bds-pve: netherite armour and sword, a bow and 64 arrows, a diamond pickaxe with
Mending and 800 damage in the hotbar, guard on, `mobBow` and `mendOnTheWay` on; a zombie slowed on a 3 x 3 pillar 7 high
whose near face is 11 off (the bow's: out of the sword's reach, no threat to a hold), and 3 orbs summoned 2 off the bot
every second for 30 s or until it is dead; 2 runs a side.

| mendhand | base | after |
|---|---|---|
| the bow's episodes and their ends | 3 a run, every one `not shot: no bow to hold (the hand was taken 3 times)` 0.45 to 0.6 s after its start, between them the watcher's holds of 70 ticks | 1 a run, a shot that hit and knocked the zombie off |
| the pickaxe in the hand while an episode ran | 13 and 11 of 33 ticks, 11 and 10 times | 0 of 87 and 0 of 87 |
| shots; the zombie | 0 shots; alive after 30 s | 1 shot, 1 hit; dead in 7.4 and 9.0 s (the sword's, once on the ground) |

The probe's `phantom` case on bds-pve (BW4's: netherite kit, a bow and 64 arrows, guard on radius 16, 3 phantoms
summoned over the bot, 60 s a run), 12 runs a side: 5 with them 6 over and 16 off, 5 with 8 over and 12 off, 2 with 10
over and 7 off (where neither side started an episode).

| phantom | base | after |
|---|---|---|
| episodes; with no arrow loosed | 25; 17, 14 of them `left to the sword (it dives into reach before the release)` 0.2 to 1.4 s in | 9; 2, both a dive into reach |
| take-ups of a dive | 11.8 to 24.2 off, 12 of them nearer than 14.6 | 14.9 to 23.7 off |
| shots, hits, arrows used | 8, 8, 7 | 7, 7, 6 |
| 8 over and 12 off | 13 episodes, 0 shots | 0 episodes |
| phantoms dead; hits taken | 0; 2 (3.0 health) | 0; 1 (1.5 health) |

Of the two after: one taken up 23.7 off, the bot saw the dive at 0.46 a tick, and the next ticks it came in at 0.7 to
0.84 a tick (a phantom's place reaches the bot every other tick or less, so a far dive's speed is read in jumps); the
other was drawn on and ended 11.3 off at 0.37 a tick, a jump of 0.6 in one tick in its last look.

The unit cases are in `test/unit/bk2.test.ts` (13, every one fails on the base source) and
`test/unit/skills/home-bring.test.ts` (the withdrawal passing a chest its choice refused). Still missing: no Realm run;
a far dive whose speed the bot reads in jumps can still be taken up and end with no arrow; the kit takes no bow from a
carried box.

## Addendum: Track RF21 (2026-12-14)

Realm check 21 found two of the kit's choices short. The kit and `!get bow` took the best bow of the nearest home chest
and never compared the other one, and a closing `!unload` threw away 2 spare plain bows with 301 and 102 uses while the
kit joined home bows with about 100 into its worn one. Details are in [../dev/pve.md](../dev/pve.md) "The bow" and
[../dev/inventory.md](../dev/inventory.md) "The junk rule".

45. **The best bow across the home chests.** The chest memory keeps each chest's best bow by the bow choice's ranking
    (`ChestRecord.bow`, read at every open), and a take of a bow walks to the chest with the best one first, then the
    nearest; a chest read before that was kept ranks as a plain bow that is just not worn. Rejected: opening every
    chest with bows before each take (a walk to each).
46. **Spare plain bows above half their uses are join stock, under a cap.** With `mobBow` on, a spare plain bow carried
    or on the ground with at least half a new bow's uses that no join takes now (the kept plain bow is not worn) is no
    junk: the unload stores it, the most uses first, while the home chests hold fewer than 48 bows with the ones kept
    so. A bow does not stack, so the cap is in slots: the stock never grows past it, and the kit's joins (3 bows a pass
    at most) take it down again. Rejected: storing every spare bow (the home held about 40 already: the chests would
    fill with worn bows); junking every spare as before (the kit then joins worse bows from home than the ones thrown).

The unit cases are in `test/unit/rf21.test.ts`.

## Addendum: Track RF22 (2026-12-14)

Realm check 22: the unload joined good spares into a kept bow that had lost a single use (a 222 into a 300 lost 138
uses), because a join was made whenever the kept plain bow had lost any use; RF21's join stock was reached only beside
a kept bow never used. Details in [../dev/inventory.md](../dev/inventory.md) "Bows of one kind combine".

47. **A join only when it pays.** A spare plain bow is joined into the kept one when the kept one is worn (under a
    tenth of its uses left: `BOW_WORN_SHARE`), or when the join loses at most a tenth of a new bow's uses (38) past
    the 384 a bow holds (`bowJoinPays`, `bowJoinWaste`: both bows' uses left and the grid's 5 % bonus, less 384).
    A spare the kept bow does not take stays a spare: join stock under decision 46 with `mobBow` on, else junk; a
    pickup is judged alike, and the kit's joins from home stop at the first that does not pay. Rejected: joining only
    when the sum stays within 384 (two half-worn bows would never be joined, and the kit's own joins of three bows of
    about 100 each into a worn one lose nothing anyway); keeping the old rule with a larger stock (it throws away the
    uses the stock was meant to keep).

The unit cases are in `test/unit/rf22.test.ts`.
