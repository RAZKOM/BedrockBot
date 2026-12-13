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
