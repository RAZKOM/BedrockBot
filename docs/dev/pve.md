# Fighting mobs: how it works

How the bot fights mobs, guards, follows, runs from danger and heals: targeting, the fight, the reflex, the floors under
low health, the work fights, the elytra flee, healing at home, the Realm harness, packets and tests. What to type and what
the replies mean: [../pve.md](../pve.md). Decisions: [0011](../decisions/0011-pve-and-follow.md) (melee only, players
refused), [0017](../decisions/0017-combat-that-keeps-the-bot-alive.md) (reachable targets, creepers, weapon pull),
[0018](../decisions/0018-survival-policy.md) (the flight on foot, trip readiness),
[0029](../decisions/0029-combat-v3-retargeting-crowd-shield.md) (re-targeting, the crowd rule, the shield),
[0036](../decisions/0036-guard-path-reachable-targets.md) (path-reachable targets),
[0079](../decisions/0079-never-die-to-mobs.md) (the reflex, the floors, `!test mobs`),
[0086](../decisions/0086-landing-looks-at-mobs.md) (the elytra flee), [0100](../decisions/0100-shaft-furnace-bed.md) (the
blade strike), [0104](../decisions/0104-dusk-shell-blocks-creeper-end-line.md) (a creeper in reach),
[0119](../decisions/0119-mine-dangers.md) (`workGuard`, `creeperRise`), [0120](../decisions/0120-two-archers-at-the-work.md)
(`workArchers`, one archer list), [0126](../decisions/0126-fire-escape-and-held-witch.md) (a witch held for the work),
[0139](../decisions/0139-food-through-a-long-job.md) (`healHome`), [0096](../decisions/0096-milk-on-hand.md) (milk).

Guard, flee, follow, come and kill run as processes on the process manager ([../processes.md](../processes.md):
priorities, pre-emption, `!pause` / `!resume` / `!stop`). Where this page says a PvE behaviour owns the movement
(`ownsMovement`, night safety's `inactive`, follow keeping the bot outside at night), docs/processes.md is the current
rule: night outranks user commands once a shelter is set.

**PvE only. The bot never attacks a player, under any command**: the combat skill itself refuses any entity of type
`minecraft:player` or with a username, every target list skips players, and `!kill player` / `!kill <a player's name>` is
refused with a reply (decision 0011).

The goal is a Realm on normal difficulty with the bot surviving nights. All of it runs on the hardened AFK task when walking
is on (`--walk`, `--home`, `--shelter` or a Realm target); without walking every command answers
`<cmd> needs a task that can walk (...)`.

## Files

| Path | What |
|---|---|
| `bot/src/skills/combat/hostiles.ts` | `classify(type)` (hostile / neutral / passive / player / item / other), type-name matching (`zombified_piglin` = `zombie_pigman`, `villager` = `villager_v2`), entity feet / box / reach, `MobTracker`: per-mob health, creeper fuse (`ticksLit`), `target_eid`, hurt and death animations, own health drops and the `lastHitBy` guess; `ARCHER_TYPES`, `SHOOTER_TYPES`, `RANGED_TYPES` ("One archer list") |
| `bot/src/skills/combat/combat.ts` | `CombatController`: `fight(runtimeId, opts)`, `attack(runtimeId)`, `selectWeapon()`, `pullWeapon()`, the attack packet builders, `coverCell`, `strikeDamage`, `strikeItem` |
| `bot/src/skills/combat/reflex.ts` | the reflex (strikes the hostile that reaches the bot soonest, under every task; never a friend) |
| `bot/src/skills/combat/dodge.ts` | the dodge (`mobDodge`) and the potion side step (`potionSideStep`) |
| `bot/src/skills/survival/seal.ts` | the seal-in (a shell of throwaway blocks, or a hole dug under the feet); also the wall of `workArchers` |
| `bot/src/skills/combat/targeting.ts` | `isThreat`, `nearestHostile`, `pickThreat` (reachability-aware, creepers first), `reachability`, `wantsFlee(threat)`, `afterFight` / `ignoreMsAfter`; `inReach` / `pickInReach` (re-targeting), `crowdOf` / `crowded` / `crowdThreat` (the crowd rule); `lineOfSight`, `ignoreMob`, `userWalking`, `walkThreat`, `parseWalkRule` |
| `bot/src/skills/combat/pathReach.ts` | `PathReach` (bounded probe plans from the bot to a mob, verdicts cached per mob, `stats`), `mobGoal`, `pathVerdict`, `probeNavOf` |
| `bot/src/skills/combat/shield.ts` | `ShieldController`: shield into the offhand, archer shot prediction (`threat`, `shotDue`), the offhand item stack request |
| `bot/src/skills/container/hotbar-moves.ts` | `ensureInHotbar` (main inventory -> hotbar through the task's Containers), `HotbarPuller` (failure memory, the Digger's `pullTool` hook; with a full inventory the exchange `swap` and a failure line once a minute; `hold` for `bare`), `digToolScore` |
| `bot/src/skills/follow/follow.ts` | `FollowController`: `follow({ runtimeId } \| { playerName })`, `come(playerName)`, `stop()` |
| `bot/src/tasks/pve.ts` | `PveController`: guard, flee, follow, come, kill, a resumable goto, the behaviour line, options, `rules` (`PveRules`, `PVE_RULES_DEFAULT`), `pveFloor`, `creeperBackOff`, `creeperStrikesEnough`, `workThreat`, `workWitch`, `heldWorkWitch`, `workJob`, `archersSeen`, `archersView`, `potionStep` |
| `bot/src/tasks/creeper-rise.ts` | `riseFrom`, `RiseProcess` (`creeperRise`) |
| `bot/src/tasks/work-archers.ts` | `archersPress`, `ArchersProcess` (`workArchers`) |
| `bot/src/skills/combat/bow.ts` | the bow (`mobBow`): `ARROW_MODEL`, `bowSpeed`, `flight`, `solvePitch`, `aimAt`, `TargetTrack`, `arrowPath`, `bystander`, `bowScore`, `crossbowScore`, `bestBowSlot`, `bowGearSlots`, `bowTarget`, `meleeClose`, `BowShooter` |
| `bot/src/tasks/bow-guard.ts` | `BowProcess` (`mobBow`), `BOW_PRIORITY` |
| `bot/src/tasks/heal-home.ts` | `HealHomeProcess` (`healHome`) |
| `bot/src/tasks/process/blade.ts` | the blade craft with a lone archer in sight (`PveRules.craftBlade`, off; the crafter's side is wired in `chat/commands-craft.ts`) |
| `bot/src/tasks/process/readiness.ts` | trip readiness: `needsPrep`, `longTrip`, `hasChestplate`, `checkTrip`, `splitNow`, `prepareTrip` |
| `bot/src/tasks/process/locator.ts` | `PlayerLocator`: far players from `player_list` + `player_location` / `locator_bar` |
| `bot/src/skills/fly/flee.ts`, `bot/src/chat/commands-fly.ts` (`flee`, `fleeReady`, `cancelFlee`) | the elytra flee as a flight mode (the numbers and the pure choices, `fleeToward`; the flight itself) |
| `bot/src/skills/fly/landmobs.ts` | a landing's look at hostile mobs ([../flight.md](../flight.md)) |
| `bot/src/skills/test/mobs.ts` | `!test mobs` (the gauntlet's sets on the Realm under testMode) |
| `bot/src/skills/test/bare.ts` | `!test mobs ... bare` (the hotbar's blades stowed for the series and put back) |
| `bot/src/chat/commands-pve.ts` | `!follow` `!come` `!stop` `!guard` `!kill` (with `now`), `!sleep`; wires the survival kit, the sleep controller, the night yield and the elytra flee's entry point |
| `bot/src/tasks/registry.ts` | the afk task builds a `PveController` with its movement stack |
| `packs/truth/src/pve.ts` | truth commands `summon`, `mobs`, `near`, `entity`, `killmobs`, `clearmobs`, `sethealth`, `movemob`, `effect`, `hurtlog` (packs/truth/README.md) |
| `packs/truth/src/combat.ts` | truth commands `combatlog` (melee hits with the held item, creeper triggers, explosions, projectile hits on players) and `held` |
| `packs/truth/src/shield.ts` | truth commands `stance` (isSneaking, offhand item and durability) and `blocklog` (mob melee swings and projectiles reaching a player, with the stance and the shield's durability) |
| `packs/truth/src/gaunt.ts` | truth commands `bed`, `sleeping` |
| `docker/compose.pve.yml` | `bds-pve`, udp/19144, flat, difficulty normal |
| `docker/compose.gaunt.yml` | `bds-gaunt`, udp/19188, flat, difficulty normal |

The test files are listed under "Tests".

## Starting and status

```sh
pnpm --filter bot start -- --task afk --home <x,y,z> --guard 16                    # guard home from the start
pnpm --filter bot start -- --task afk --walk --owner YourName                       # then !guard on, !follow ...
pnpm bot:realm -- --home <x,y,z> --shelter <x,y,z> --guard 16 --flee-health 8       # the Realm (the owner runs this)
```

Config file (`tasks.afk`): `"tasks": { "afk": { "guard": 16, "fleeHealth": 8 } }` (`guard` may also be `true`, `false` or
`{ "on": true, "radius": 24 }`). CLI flags win.

| Command (owner only) | Effect |
|---|---|
| `!follow [name] [now]` | follow the player (default: the sender) until `!stop` (trip readiness at the start) |
| `!come [name] [now]` | one walk to within 2 blocks of the player's current position (beyond the entity range: to the locator bar position first); trip readiness |
| `!stop` | cancel follow / come / kill / a fight / a goto and a pending home return; guard stays as set |
| `!guard [status]`, `on`, `off`, `<radius>` | guard mode (default radius 16, 2 to 64) |
| `!kill <type> [n] [now]` | kill up to n (1..64, default 1) mobs of that type within 32 blocks, nearest first, picking up drops after each; players refused |
| `!status` | adds `behaviour ...` (below) |

`task.status()` (metrics `taskStatus.pve`) has `behaviour`, `guard`, `fleeHealth`, `health`, `target`, `follow` (state,
distance, last known position), `lastHitBy`, counters, `ignored` and `probes` ("Path-reachable targets"),
`reflex: { hits, landed, kills, potionSteps }` and `taken`; metrics counters `pve.guard`, `pve.fights`, `pve.kills`,
`pve.flees`, `pve.fight.<outcome>`. The behaviour line (`!status`): `idle`, `guarding r=16`, `following Steve`,
`coming to Steve`, `fighting zombie`, `fighting zombie (in place)`, `collecting drops`, `fleeing`, `walking to x y z`,
`returning home`, `fighting zombie (kill zombie 1/3)`.

## Foreground and episodes

The owner's behaviour (idle, follow, come, a goto from `!goto` / `!home go`, kill) is the foreground. A guard fight
(fight, then pick up drops within 8 blocks) or a flight is an episode that suspends it and, when no other threat is in
range, resumes it: follow starts again, the goto is re-issued (its chat reply comes when it really ends). An idle bot with a
home walks back home after a guard fight that started in the home area (within `guardRadius` + `CHASE_EXTRA`, 16 + 16, of
home), wherever the chase ended, or that ended in it (`guardWalksHome`); a fight that started far out does not send it home.
Before (Track RF5), only where the fight ended counted: a chase that ended past the home area left the idle bot there, and
the next fight from there was centred on the bot, so each chase could take it farther (on the live world the idle bot was
found guarding 57 blocks from home). Rules are evaluated every 5 ticks.

### Guard targets

`!guard on`: targets are hostiles, plus neutral mobs that hit the bot in the last 10 s or target it (`target_eid`), never
players, passive mobs or items. Range: within the radius of home (of the bot when no home is set, while following or a
command runs, and while the bot is farther than the radius from home), and a mob that hit the bot in the last 10 s whatever
the centre; at most radius + 16 from the bot, within 6 blocks of height, and reachable ("Targeting"). A fight far from home
does not walk home afterwards. Priority: a creeper within 6 blocks, then the mob that hit us, then mobs targeting us, then
the nearest. After a fight the mob is ignored for 10 s (`out_of_range`), 30 s (`unreachable`), 3 s (`took_cover`), not at
all (`killed`, `creeper_avoided`, `interrupted`, `crowded`) or 30 s (anything else).

Why the centre follows the bot when it is far: a `!mine sand` job 1400 blocks from home ended `inventory full` (the stash
step's box-to-hotbar move and junk drop answered `busy` while a keeper pass held the survival kit's lock); with no command
left, guard measured its radius from home, so no mob near the bot was a target, and husks and a drowned hit it 105 times
over 40 minutes without a blow back; the flight at 7 health never got clear of the drowned. With that death came: the kit's
`drop` and `hotbar` wait up to 5 s for a running op (`queued`); a mine or quarry job that ends `inventory full` goes home
(it unloads there) when nothing else is queued; the flight's `caught` rule ("The flight on foot").

### The fight

`CombatController.fight` picks the best hotbar weapon (sword > axe > anything; with no sword or axe in the hotbar one is
moved in from the main inventory first, "Weapon pull"). Farther than 3.5 blocks (or another level): navigator `near` goal
radius 2.5, re-planned when the target moved 1.5 blocks, sprint beyond 8 (always against archers and creepers), pitch towards
the target. Within 3.5 blocks on the same level: the navigator is cancelled and the controller steers (yaw at most 40
degrees per tick towards the target, pitch at its upper body, forward while farther than 2.2, back while closer than 1.0).
Strike when the eye is within 3.0 of the target's box, the view within 35 degrees and 10 ticks after the last strike.

- Creepers: hit and run ("Creepers"); a creeper coming within 6 blocks during any other fight is fought first, then the
  fight goes back to its target (`FightResult.interludes`).
- Archers: sprint straight in; below health 10 take cover ("Ranged mobs").
- Flying mobs: never chased (struck only within reach).
- Ends `killed` (death animation or health 0), `gone`, `exploded`, `out_of_range` (farther than 32 for 100 ticks), `timeout`
  (1200 ticks), `unreachable` (a failed approach, the stall watchdog, or a flying target 20 ticks out of reach),
  `creeper_avoided`, `took_cover`, `crowded`, `interrupted` or `refused_player`. `approach: false` = defend in place.

### A fight never digs

Track RF32 (combat.ts `FIGHT_WALK`): every walk of a fight carries `digWay: false`: the sword's approach, its step back
and its walk to cover, and the bow's walk to a place with a line (tasks/pve.ts, the BowProcess host's `walk`). Without
it a walk with no plain way went on to the navigator's dig way (up to 12 natural blocks) and, when every search ended
`none`, to the shut-in dig-out (up to 128). On the Realm the bow's walk for a skeleton from a clear's pit went `shut in
... digging out, up to 128 natural blocks`: 11 stone tunnelled through caves and a hole cut in the grass, the bot off
the job's site. `allowBreak: false` alone never stopped that: the dig way is its own switch. A bot in an open-top pit
is not shut in for a fight: its way out is the stair or the pit column of the job it stands in, never a tunnel. The
flee and the walks home keep their own rules (the flight on foot may dig out of a real enclosure). Unit:
test/unit/rf32.test.ts; e2e: test/e2e/rf32-bow.test.ts (bds-pve: a skeleton on the rim of a pit 3 deep, 9 off, no line
from the pit's floor; for 40 s no stone of the block may go and the bot stays in the pit).

### Follow

`near` goal radius 3 around the target's feet, re-planned when it moved more than 2 blocks since the last plan (not while
the last walk reached it), sprint when more than 8 away, stop and face it within 3 (`followDistance`). When the target
leaves the tracked set: walk to its last known position (or, after a teleport followed by leaving view within 2 s, to where
it was before the jump) and wait there; resume when it is tracked again. Players are found by the `add_player` username
(case-insensitive, `§` codes stripped). Beyond the entity range the locator bar gives the position ("Trip readiness",
"Packets").

### Night shelter cooperation

While night safety wants the shelter (dusk to dawn, a shelter set): inside it guard only defends in place; on the way there
neither guard nor flee interrupts (that would count as a failed retreat). While a PvE behaviour owns the movement (any
episode or a non-idle foreground) night safety pauses, so an explicit `!follow` keeps the bot out until `!stop`. After a
death, follow / come / kill / the episode are dropped (guard stays on); the after-respawn home hook walks home.

### Flee in short

Health below `fleeHealth` (default 8) with a hostile within 16, or a creeper within 6 with health below 10: run away first,
home only when the threat is not between, eat when 8 clear, keep away until the health is back to `fleeHealth` + 6. While
the health stays low, guard only defends in place (hostiles within reach, no walking). The bot does not face the attacker
while running (the navigator owns the yaw). The full rules: "The flight on foot".

## Targeting

`PveController.pickThreat` / `isThreat` / `nearestHostile` are one-line calls into `skills/combat/targeting.ts`. Why it
exists (decision 0017): the Realm bot died 6 times in one day (2 arrows, 2 creeper explosions, 1 melee, 1 unknown); a guard
fight locked on an unreachable phantom while a creeper walked up, and a fight held cooked beef because the sword was in the
main inventory.

- **Reachable or not a target.** A candidate is (a) within reach now: eye to box at most 3.2, in sight ("Path-reachable
  targets"), or (b) standing on, or at most 1.5 blocks above, a cell the navigator's grid can stand in (`NavGrid.stand` on
  the cells under its box), within 6 blocks of height and the guard radius (`reachability(grid, me, e)` ->
  `'now' | 'cell' | false`), and a probe path within `guardReach`. Unknown terrain counts as (b).
- **Flying mobs** (phantom, ghast, vex, blaze, breeze, bee, allay, parrot, bat, happy ghast) only under (a), never chased.
  One that hit the bot while out of reach is ignored for 10 s and the next reachable threat is picked in the same
  evaluation. A fight on a flying mob only faces it and strikes within reach; 20 ticks out of reach end it `unreachable`.
- **Rank**: a creeper within 6 blocks first, then the mob that hit us (10 s), then mobs targeting us, then the nearest.
- **Below health 10** creepers are not engaged: a creeper within 8 blocks is still picked first, and the fight on it only
  runs until it is 11 blocks away (`creeper_avoided`); in place (health below `fleeHealth`, inside the shelter) creepers are
  never picked. `PveController.wantsFlee(threat)` is true for a creeper within 8 blocks below health 10 (the hook for the
  flee process).
- **After a fight** (`afterFight`, also the guard process): `out_of_range` 10 s, `unreachable` 30 s, `took_cover` 3 s,
  `killed` / `creeper_avoided` / `interrupted` / `crowded` not ignored, anything else 30 s. The ignore list never blocks
  another mob: the next one is picked on the next evaluation.

### Re-targeting within reach

Inside a fight (`CombatController`, `targeting.inReach` / `pickInReach`; decision 0029). Why: a guard fight stayed locked
on one zombie while a second one landed 10 hits.

- **On every strike cycle** (10 ticks after the last strike) the target is re-picked among the threats within reach (eye to
  box at most 3.2; players, the dead and, below health 10 or in place, creepers left out): **a mob that hit us in the last
  10 s first, then a creeper, then the nearest**; the current target gets a 0.3-block bonus so two equidistant mobs do not
  flap.
- **A target out of reach while another threat is in reach is dropped at once** (no chase while anything is in reach),
  except right after our own strike knocked it there: then the decision waits for the next strike cycle (it usually walks
  back into reach by then).
- **The new target is faced at once** (one tick, not 40 degrees per tick). BDS does not check the view direction of an
  attack strictly ("Packets"); a 180-degree turn at 40 per tick cost 5 ticks per switch.
- **Kill, next**: when the target dies another threat within reach is fought next in the same fight; when nothing is in
  reach and the fight was switched away from the requested target, it goes back to it. `FightResult` keeps the requested
  target (`runtimeId`, `type`, `ok` = it died) and adds `retargets` (switches away from a live target), `kills`,
  `shieldTicks`; the log line ends with `, 2 retarget(s), 2 kill(s)`; switches log
  `combat: retarget zombie #433 -> zombie #434 (it hit us, strike cycle)` / `(zombie out of reach)`, the next mob after a
  kill `combat: next ...`.
- **Not** while the target is a creeper (hit and run moves the bot out of reach on purpose) or during a creeper interlude;
  `FightOptions.retarget: false` (or `combat.retarget = false`) is the old single target.
- **Who hit us**: `MobTracker` takes the attacker from BDS's own signal. The attacker's
  `entity_event { event_id: 'arm_swing' }` arrives in the same batch as the bot's hurt (`set_entity_motion` knockback,
  `entity_event hurt_animation` data 2, `update_attributes` health) and matched truth:blocklog's attacker in every hit of the
  probe (two zombies taking turns). A mob within 5 blocks that swung in the last 250 ms is the guess (`why: 'swing'`, the
  latest swing wins), before the older rules (targets us, faces us, ranged, nearest). Every mob that hit us within 10 s ranks
  the same (`MobTracker.hitUsWithin`), not only the very last one: with the last one only, two zombies taking turns made the
  bot switch on every hit.

Next to the bot re-targeting is slightly worse than a single target (knockback keeps both zombies off either way and
focusing on one kills it sooner); an earlier version that switched at once on every knockback and turned 40 degrees per
tick took 13 hits against 5, hence the knockback grace and the instant turn. The gain is a fight on a target out of reach
while another mob is in reach. The numbers: decision 0029 "Measured: re-targeting".

### The crowd rule

**3 or more melee threats within 4 blocks (3D, feet to feet) and health below 12**: the fight ends `crowded` and the PvE
controller turns it into a flight, like a creeper the bot does not engage (`targeting.crowded` / `crowdThreat`,
`wantsFlee(threat)` is true for the members; one line in `PveController.fleeReason`). Melee = a threat that is not a
creeper, not an archer and not another ranged mob (a drowned without a trident is melee). While a fight runs the fight
decides: the flee trigger counts the crowd only when no fight runs, or within 5 ticks of a `crowded` end
(`combat.crowdedRecently`, so a kill job's next fight does not hide it). A fight started within 3 s of a `crowded` end
applies no crowd rule (no flight came: flee was on its cooldown or cornered), so the bot defends instead of ending fights
forever. The numbers are constants in targeting.ts (`CROWD_COUNT` 3, `CROWD_RANGE` 4, `CROWD_HEALTH` 12);
`combat.crowdRule = false` turns the rule off on both sides. Counters: `totals.crowded`, metrics `pve.fight.crowded`.

In iron armour against 3 zombies the rule did not reduce the damage (a zombie hit is 1.4 through iron, the flight on foot
runs at 11 health without the rule too, and a flight with 3 zombies on its heels takes hits); it is kept for the unarmoured
case and larger crowds. The numbers: decision 0029 "Measured: the crowd rule".

## Path-reachable targets

Decision 0036. The terrain rule says nothing about a path: on a `!come`, `!goto`, `!get` or `!unload` walk guard picked a
hostile standing on a standable cell behind a wall, a fence or a window, the fight pre-empted the walk, the approach failed
`unreachable` up to 3 times (each a full plan), the mob was ignored for 10 s and the next guard tick picked it again or its
neighbour. The rules (`targeting.pickThreat`, `skills/combat/pathReach.ts`, `CombatController`):

- **Within reach means in sight.** "Within reach now" also needs a line of sight: no cell with a collision box up to its top
  (not leaves) between the eye and the mob's upper body, head or lower body (`lineOfSight`). Glass blocks it; a 1-block
  window, a fence below the line, a slab do not. BDS accepts melee hits through a glass wall: without the rule the bot
  walked into the glass and killed a penned zombie through it in 58 to 96 ticks; the zombie cannot hit back, so it is no
  threat and not worth the detour.
- **A probe plan before committing.** A candidate not within reach (in sight) gets a bounded probe plan (the pattern of
  `skills/home/reach.ts`: 4 000 nodes, 300 ms, sliced on the main thread with a yield between 8 ms slices, never digging or
  placing, no mob-avoidance cost) from the bot's feet to a cell centre within 1.5 blocks (3D) of the mob's feet: its own
  cell or a neighbour, never the far side of a 1-thick wall (1.8 at the least). The path length in blocks must be at most
  **`guardReach`** (setting, default 24 path blocks; 0 = the terrain rule only, no probes).
- **No path or too long: ignored for 30 s** with the reason (`no path`, `no path within 4000 nodes`,
  `path 31 blocks > guardReach 24`), and the next candidate is looked at in the same evaluation. While the best-ranked
  candidate's probe runs, only mobs within reach are picked (no worse pick meanwhile). A candidate whose straight distance
  is beyond the limit + 2.5 is skipped without a probe.
- **Cache**: one probe at a time; a verdict is kept per mob for 5 s and probed again when the mob, or the bot, moved more
  than 3 blocks; a start that is not standable (in the air) gives no verdict and is tried again after 0.5 s. A crowd of 10
  costs one probe per tick at most, usually far fewer. The last verdict stays readable (`PathReach.peek`) for 30 s
  (`KEEP_MS`, the guard's prune drops it after), also while the next probe runs and past an attempt with no verdict: the
  home chores' rule (docs/dev/survival.md "The mend chore") reads it meanwhile. Before (Track RF24), the prune dropped
  a verdict as it went stale, so every 5 s a drowned penned 5 blocks under the home floor was `its way to me not known
  yet` for the few ticks its next probe ran: a repair pass started a tick before was cut and started again 0.11 s later
  (Realm check 25).
- **A queue for every mob asked about** (Track RF42): each mob a `lookup` asks about is remembered for `WANT_MS` 10 s
  (`wants`), and when a probe ends the next starts at once for the mob asked about with no verdict to read (never
  probed, or its last one older than `KEEP_MS`), the longest waiting first, then for one whose verdict is older than
  `REFRESH_MS` 15 s, so `peek` never runs out for a mob still asked about. A mob gone from the world or dead (`gone`,
  wired in tasks/pve.ts) leaves the queue. Before, a probe started only inside a `lookup` that found the slot free, for
  the first mob in the asker's order: the vault chore asks every 5 s and a verdict is fresh for 5 s, so its nearest
  one or two hostiles were probed in turn at every look and the third and beyond never; on the Realm (check 40) the
  zombies, creepers and drowned in a cave and water under home stayed `not known yet` and held the vault chore for 29
  minutes with a gap to fill. Now one ask sets off a probe for each mob in turn (a penned mob's probe runs to its node
  budget, about 15 to 24 ms of search: on bds-home 10 probes to 5 drowned penned under the floor took 79 to 85 ms in
  all, spread over 8 ms slices). `waiting(rid)` says how long a mob asked about has had no
  verdict at all; the home chores' rule (tasks/mend-threat.ts `choreThreat`) times such a mob out after `WAIT_MAX_MS`
  15 s (a start no probe can take): from then on it counts only within `PENDING_NEAR` 6 with a line of sight, so a mob
  in water or a cave under home never holds a home chore for good. A probe still running holds a chore's start with its
  own reason (`choreStart`: `not now: a drowned 15 blocks off, its way to me not known yet`); before, the chore kept its
  last reason, which named a drowned killed 10 minutes before.
- **Restraint while a user walk runs** (**`guardWhileWalking`**, `reach` | `near` | `all`, default `near`): while any user
  process other than a kill job runs and is not held by `!pause` (come, follow, goto, get, unload, build, explore, gather,
  farm, mine, food ...), guard engages only a mob within reach (in sight), or (`near`) a melee threat, a creeper or an
  archer that targets the bot within **6 path blocks** of the bot's cell (probed as above; a candidate farther than 8.5
  blocks in a straight line is not probed). Everything else is left alone until the walk ends (the walk's own mob avoidance
  keeps the distance); a mob that is reachable but more than 6 path blocks off is not ignored, only left. `reach`: within
  reach only. `all`: as without a walk (the `guardReach` rule). Creepers count as melee threats here (a creeper walking up
  during a walk is worse than a zombie). Track RF63 (targeting.ts `penArcher`, `PEN_JOBS`, `PEN_ARCHER_MS` 10 s): while a
  pen job runs (`eggs`, `shear`, `breed`, `milk`, not held by `!pause`), an archer that hit the bot in the last 10 s or
  targets it is not restrained (the `guardReach` rule): on the Realm a skeleton about 10 off hit the bot twice inside the
  pen during `!eggs`, left alone by the 6-block rule, and a pen chicken died that night.
- **A command before the drops** (Track RF63, GuardProcess `tick`, ProcessManager `lastSeq`, `userSince`): the walk to a
  fight's drops (phase `collect`) ends when a user process was added since it began (`guard: the walk to the drops of
  ... ends: breed was asked for`); on the Realm `!breed` began 10.5 s after it was said, held by an 18-block walk to
  drops. A fight itself is never cut short this way.
- **An animal's death** (Track RF63, MobTracker `onDeath` (once a mob, with its `MobState`), PveController
  `noteAnimalDeath`, `animalDeathLine`, `ANIMAL_DEATH_R` 48, `ANIMAL_DEATH_MS` 6 s, `ANIMAL_DEATH_NEAR` 24, BowShooter
  `lastShot`): a passive animal's `death_animation` within 48 of the bot is logged at info with its last hurt within 6 s
  and the server's cause (`damageCauseWords`: 3 is a projectile), the nearest hostile within 24 of it, and the bot's own
  fight target or last arrow within 6 s; the bot's own fight target at debug. Pickups (skills/inventory/thrown.ts
  `pickupLevel`, `JOB_OWN_PICKUPS`): during `eggs`, `shear`, `breed`, `milk`, `light` or `explore` a pickup of anything
  but the job's own (eggs, wool, torches) is at info: on the Realm 2 feathers and a raw chicken came in on `!eggs` with
  no line. Track RF64 (`UNDEAD_ANIMALS`): an undead horse (zombie or skeleton horse) gets no animal line: on a Realm a
  zombie horse burning at dawn was logged as an animal's death.
- **Pens and the guard** (Track RF64, the pve's `gateLeft` and `penAcross`, set by the registry from the session's
  `PenGateGuard`; docs/dev/food.md "Pens"): `GuardProcess.run` shuts the pen gates a walk left open within reach
  (`closeLeft`) before `combat.fight` starts (none open: the fight starts as before; a stop meanwhile starts none), and
  `collectAfterFight` passes `across` to the collect: a drop on the other side of a pen's fence from the body is left
  where it lies. The mend watcher's orb walk (`walkBlocked`) is refused the same way. On a Realm (check 60) the guard
  fought in an open gateway for 64 ticks, its pickup walked into the pen for wool, and the orb walk left it by the gate
  as a sheep went out.
- **Fast failure in the fight**: an approach goto that ends `unreachable` ends the fight at once
  (`FightOptions.approachTries`, default 1; it was 3 gotos, each with the navigator's own 3 failed plans), and a stall
  watchdog (`FightOptions.stallTicks`, default 60, 0 = off) ends the target `unreachable` when the bot neither got 0.5
  blocks closer (eye to box) nor landed a hit for 60 ticks while out of reach, or struck 5 times in reach without a hit
  landing (a partial plan that walks into a wall, a near goal reached on the wrong side of a fence). Not for creepers (hit
  and run) or flying mobs (their own rule). The watchdog also resets when the body has moved 1.5 blocks (`STALL_MOVE`), out
  of reach only and for at most 300 ticks after the last real progress (`STALL_WALK_TICKS`; decision 0079 decision 20).
  `unreachable` ignores the mob for 30 s. Out of reach is more than the reach + 0.3 from the eyes, or (Track RF49) more
  than the reach with no strike at all since the last progress: a target 3.0 to 3.3 off could neither be struck nor
  end the fight (on a Realm a pig in a pocket 2 below a ledge, 3.2 from the eyes: 0 attacks in 60 s).
- **The approach's goal from the eyes** (Track RF49, combat.ts `approachAbove`, `APPROACH_SIDE` 0.6): the sword's
  approach is a `near` goal 2.5 around the target's feet whose stand may be at most `floor(height + reach - 1.62 - 0.6)`
  over them (`above`: a pig, sheep or chicken 1, a zombie or skeleton 2), so a stand at its edge reaches the target's box
  from the eyes. Before, a ledge 2 over a pig met the goal (the feet 2.27 off) with the pig 3.2 from the eyes: the walk
  ended `ok` every 0.5 s and the fight never struck. The hunt's walks to a herd or a target first take no fall that
  costs health (`hurtFalls: false`), and the fall rules as they are only when that finds no way (docs/dev/food.md).
- **A hit clears the ignore**: a mob that hit the bot after it was ignored is a target again at once (it is reachable after
  all, or the bot must flee); not a flying one (its own 10 s rule).
- **Status**: `PveController.status()` has `ignored` (`[{ runtimeId, type, reason, leftS }]`, also
  `PveController.ignored()`) and `probes` (`PathReach.stats`: probes, found, failed, cached answers, total and largest ms,
  nodes). Log lines: `guard: zombie #580 ignored for 30 s (no path within 4000 nodes)`,
  `guard: zombie #580 hit us: no longer ignored (was: no path)`,
  `combat: no progress on zombie #12 for 60 ticks (closest 2.9, now 3.4, 0 strike(s) without a hit): unreachable`.

Probe cost: on bds-pve a probe to a zombie in a closed glass pen in the flat world runs to its node budget, 4 000 nodes in 15
to 24 ms of search time (spread over 8 ms slices); a probe that finds its mob in the open takes 0.1 to 0.2 ms. Unit
(generated flat world): a 45-block detour round a 41-long glass wall is found in well under 300 ms. Per walk of 30 blocks
past one penned zombie: 1 probe, about 24 ms in all. The walk and gauntlet numbers: decision 0036 "Measured".

## Shield

`skills/combat/shield.ts`, decision 0029. A shield in the inventory goes to the **offhand** (only when no fight runs and no
other window is open; an offhand holding anything else, a totem, is left alone; a refused move is not retried for 30 s). In
a fight the shield is **raised** (the bot sneaks) while an archer's shot is due and the bot is not striking, and for **10
ticks after a creeper's fuse lights**, backing off facing the creeper (forward -1), then the usual sprint away. It is never
raised on a strike tick or within reach of a melee target (`f.striking`), and never outside fights (the idle shield of the
reflex is the exception: "The reflex").

Verified on BDS 1.26.60.6 (truth:stance, truth:blocklog, docker bds-pve):

- **Offhand placement**, with the inventory screen open (`interact open_inventory` ->
  `container_open { window_id: 2, window_type: 'inventory' }`):
  `item_stack_request { requests: [{ request_id, actions: [{ type_id: 'place', legacy_type_id: 1, count: 1, source: {
  slot_type: { container_id: 'hotbar' }, slot: 1, stack_id: 2 }, destination: { slot_type: { container_id: 'offhand' },
  slot: 1, stack_id: 0 } }], custom_names: [], cause: 'chat_public' }] }` ->
  `item_stack_response { status: 'ok', containers: [{ hotbar, slot 1, count 0 }, { offhand, slot 1, count 1, item_stack_id
  2 }] }` and `inventory_content { window_id: 'offhand' (119), input: [shield] }`; truth:stance then shows
  `minecraft:shield` in the Offhand equipment slot. The same request **without the screen is refused (status 50)**, as for
  armour. (The offhand's `slot_type` slot is 1; the model keeps it in window 119 slot 0.) Request ids count down from
  -300001.
- **Raising it is only sneaking**: player_auth_input `sneak_down` / `sneaking` / `start_sneaking` (`MoveCommand.sneak`). The
  server answers with the actor flag `sneaking` in set_entity_data and stamps the offhand item's `blocking_tick`
  (inventory_content 119: `blocking_tick: [0, <tick>]`, back to 0 when the sneak ends); Script API `Player.isSneaking` is
  true. No item-use or interact packet is involved.
- **What it blocks**: standing still facing a zombie, shield up for 8 s: the zombie swung 5 times, 0 damage, 0 hurt events,
  20 shield durability used (the same in every one of 4 suite runs); shield down: 7 swings, 7 hits, 21 damage. Each blocked
  zombie hit cost the shield 4 durability, a blocked arrow 5; a zombie hitting from **behind** still did 3 (only the front
  is covered), and a blocked zombie came back after about 30 ticks instead of 20 (knockback).
- **The archer's draw is not visible to a client**: a skeleton sends no flag or metadata while it draws (only `target_eid`
  when it starts targeting). The shot shows as `level_sound_event { sound_id: 'bow', entity_unique_id: <the skeleton, as
  [hi, lo]> }` with the arrow's `add_entity`. On normal it shot every 61 ticks, the first shot 62 ticks after `target_eid`.
  So the shot is **predicted**: from the last bow sound (else from when it started targeting us) every 61 ticks, the shield
  up from 14 ticks before to 8 after (`shotDue`); plus any arrow first seen less than 20 ticks ago within 12 blocks flying at
  the bot. Archers farther than 16 blocks are not watched.

The prediction catches about a quarter of the arrows; the ones that get through mostly arrive while the bot is in reach of
the skeleton, striking, or outside the predicted window (the skeleton's period shifts after it is hit). Sneaking slows the
approach. Backing off with the shield for 10 ticks does not let a creeper's fuse run out. The duel numbers: decision 0029
"Measured: the shield".

## Creepers

Measured on bds-pve, normal difficulty (truth:combatlog):

| What | Measured |
|---|---|
| Fuse lights (`minecraft:start_exploding`) | creeper 2.8 to 3.4 blocks from the player (feet to feet; 2.80 to 3.34), so at every melee strike (reach ends at about 3.3) |
| Fuse goes out (`minecraft:stop_exploding`) | at 6.65 to 7.26 blocks |
| Explosion after the trigger | 31 ticks (every run) |
| Explosion damage, no armour | 8.6 at 4 blocks (8.55 to 8.59), 2.0 at 5.5 blocks (1.97 to 2.00) (bot standing still, normal) |

Protocol (`CombatController`, hit and run): approach sprinting (sprint knockback), strike, then sprint straight away until 8
blocks without waiting for the ignited flag, wait until the fuse has been out 10 ticks, close in again. Never more than 10
ticks within 3 blocks (then the same retreat). A lit fuse within 7 blocks at any other moment: run straight away. Against a
wall for 6 ticks while running (a crater): the navigator walks to a point 10 blocks away instead. A creeper coming within 6
blocks during a fight on anything else is fought first, then the fight goes back to its target (`FightResult.interludes`),
so `!kill` jobs are covered as well as guard. Below health 10 the fight on a creeper runs only until it is 11 blocks away
(`creeper_avoided`; with 10 blocks it kept walking after the bot). The duel numbers: decision 0017 "Measured".

## Weapon pull

`skills/container/hotbar-moves.ts`. `ensureInHotbar({ hotbar, containers, inventory, score, toolOk })` moves the
best-scoring item from the main inventory (9..35) into the hotbar when it beats everything there: an empty hotbar slot,
else the least useful hotbar item (no durability before food before tools, never a candidate itself, the selected slot
last) is parked in a free main-inventory slot first. The moves are `Containers.move` `place` requests inside one inventory
screen (`interact open_inventory` -> `container_open` -> requests -> `container_close`; another open window is waited for
up to 40 ticks), so they share the task's request-id counter. Items failing the `toolOk` predicate (`toolWearLimit`) are
never candidates. `HotbarPuller` adds a 10 s memory of failures per job.

**One owner of the slots** (Track RF31): the pull holds the inventory (`own()`, the model's `owned`) for its screen, so
the survival kit's keeper starts no stocking pass in between; the source, the target and the park slot are chosen
inside the screen from the model as it is then, and a move refused `bad_destination` (a slot taken under the pull all
the same) is planned once more with another slot. On the Realm (check 31) the keeper stocked cobblestone into the slot
the pull had just emptied by parking, between the park and the move, and the pull failed
`moving wheat 17 -> 8 failed: bad_destination` (twice, a breeding and a lure). `putBack` takes a pulled `bucket`
that came back as a `milk_bucket` (or any `_bucket`) as the same pull.

**A full inventory**: with no free main-inventory slot to park the hotbar item in, the wanted item and that hotbar item
exchange places in one `swap` stack request (`HotbarPuller.swap`, the survival kit's `exchange`, set by the kit when it
starts; predicted with each stack's own wire item, rolled back when refused, under the screen the pull holds). The hotbar
item given up is chosen as for parking, so a weapon pull never gives up another blade, a dig pull never another tool for
that block, and `keep` items stay. A bot that fights mobs fills its inventory with their drops, so this is the usual state,
not a corner: without it the pull failed `no_space` without a word and every fight went on with whatever the hotbar held (a
tool or a fist) while the sword sat in the main inventory. Without the exchange (no survival kit) the pull still fails
`no_space`. A failed pull says so, once a minute a job and reason:
`hotbar: the pull for weapon failed: no_space (...); it goes on with what the hotbar holds`. On bds-pve
(`test/e2e/pve-combat.test.ts`, every slot full, the sword in slot 20, one zombie):
`iron_sword moved from slot 20 to 8 (cobblestone exchanged into 20)`, every hit with the sword, no item lost (decision 0079
decision 31).

Other moves between slots with a full inventory: the survival kit's `toHotbar` (the food a meal needs, the stash's box)
swaps with a hotbar slot by itself and needs no free slot; the flight kit's `rocketsToHotbar` swaps when the inventory is
full; the keeper's stocking swaps with junk. PlaceSkill's `selectItem` (`hotbarRoom`) and the farm's click
(`farm/click.ts`, the same `hotbarRoom`) still need a free main slot for a full hotbar and fail `move_failed`; the blocks
they place are usually in the hotbar already (the keeper keeps them there), so they are left as they are. The storage's
`freeHotbarSlot` needs two free slots by design (one for a box).

- Combat: no sword or axe in the hotbar -> the best sword / axe of the main inventory is moved in and selected; the approach
  goes on meanwhile and strikes wait for it (at most 40 ticks). `FightResult.pulled`, `totals.pulls`.
- Digger: `Digger.pullTool` (installed by the combat controller every 20 ticks, like `toolOk`) moves a pickaxe / axe /
  shovel that breaks the block faster (or at all) than anything in the hotbar before the tool choice; the dig then picks it.
- Breeding (`skills/food/breed.ts`, [../food.md](../food.md)): the food an animal takes is pulled the same way
  (`breed <kind>`).

All three get the exchange with a full inventory when the survival kit runs, and the failure line.

## Ranged mobs

Archers: skeleton, stray, bogged, parched, pillager, and a drowned that holds an item (the tracker keeps the held item's
network id from `mob_equipment`). Fighting one, the bot sprints straight in (the approach goto and the melee steering both
sprint). Below health 10 it breaks the line of sight instead: `coverCell` looks for the nearest standable cell within 6
blocks (one level up or down) where both lines from the mob's eye to the body (feet + 0.4 and + 1.5) cross a solid cell,
the bot walks there and the fight ends `took_cover`. Every own health drop while the nearest hostile (32 blocks) is an
archer counts as an arrow hit (`FightResult.arrowHits`, `totals.arrowHits`). Which mobs count as archers and shooters:
"One archer list".

## The bow

`mobBow` (off by default; decision 0172): with a bow (or a crossbow) and an arrow carried, the bot shoots where the sword
is the worse weapon. Code: `skills/combat/bow.ts` (the physics, the aim, the line of fire, the rule, the shooter) and
`tasks/bow-guard.ts` (`BowProcess`).

**The arrow, measured on BDS 1.26.60** (`test/e2e/bow-probe.test.ts`, 30 draws at pitch 0 and -30 with the truth pack's
`combatlog` throw records and `watch` paths):

| What | Measured | In the code |
|---|---|---|
| draw | the server counts the use from the `click_air` to the `release` (`uselog`: 72000 less the ticks left); 2 ticks loose nothing, 3 give 0.32 blocks a tick, 4 0.44, 7 0.82, 8 0.95, 10 1.24, 14 1.86, 20 and more 3.0 | `bowSpeed`: 3 x (f^2 + 2f) / 3, f = ticks / 20, none under 0.1 of full power; `FULL_DRAW` 20, the shooter lets go after 21 |
| spawn | 0.1 under the eye, the view's direction, the draw's speed | `ARROW_MODEL.spawnDy` -0.1 |
| flight | each tick it moves by its speed, then keeps 0.99 of it and loses 0.05 of the vertical (fitted on every tick: drag 0.989 to 0.992, gravity 0.0494 to 0.0506) | `flight`, `heightAt` |
| water | a tick that ends in water keeps 0.6 of the speed instead of 0.99 (Track BW2, the probe's `water` case: 3 full draws into a basin 8 deep, 26 ticks in water, 0.571 to 0.625, median 0.600), gravity 0.05 as in air: under water it sinks 0.125 a tick at most and goes about 2.5 blocks on after the surface | `WATER_DRAG` 0.6 (`ARROW_MODEL.waterDrag`), `inWater` (a water cell under its surface; full under more water), `flight` and `throughAt` with the map |
| damage in water | a drowned held with its head 1 under the surface of the basin (resistance I), 6 to 18 off, 2 shots each with the air aim and the aim through water: 16 hits in 16, 5.8 to 8.9 where the arrow came at 1.8 a tick, 2.4 to 7.9 at 1.1, 1.7 to 4.8 at 0.4 to 0.66; its head 5 under: 16 misses (no arc gets there) | `wetShot`: no shot with more than `WATER_REACH` 5 blocks of water on the way or under `WATER_MIN_SPEED` 1.2 at the body (half the damage or less) |
| range | level from the eye, a full draw lands 24.5 to 25.9 out on flat ground; at -30 it flies past 45 | the low arc up to -45 (`solvePitch`) |
| damage | 6.1 to 10.7 a full-draw hit on a zombie (24 hits at 6 to 30 blocks, and from 6 below at 10 and 20), the cause `projectile` | 2 or 3 arrows a zombie or skeleton |
| ammo | a shot takes an arrow; with Infinity none (3 shots, 3 arrows kept; 1 arrow kept through 3 shots); with no arrow the use does not start | `hasInfinity`, `arrowsCarried` |
| crossbow | the use held 25 ticks loads it (`complete`, the arrow taken then); a release before that loads nothing; a `click_air` with it loaded fires: 3.12 to 3.17 blocks a tick | `CROSSBOW_LOAD`, `BOLT_SPEED`; the shooter holds 27, lets go, clicks when the aim holds |
| aim | the release goes out before the tick's `player_auth_input` (`onBeforeStep`), so the server takes the last tick's look | each tick sends the aim for a release next tick (`RELEASE_LAG` 2); the release waits until that look is within `AIM_SLACK` 0.25 blocks of the aim for a release now (a tick less of lead) |

**The aim** (`aimAt`): the middle of the body where it will be when the arrow arrives: the level motion (`TargetTrack`, the
mob's server positions over 5 ticks; `EntityInfo.vel` is only the knockback) carried on for the flight's ticks and
`RELEASE_LAG` 2, the vertical motion for a flyer only; the low arc for the drop. Measured on BDS: 24 of 24 hits on a
standing zombie from 6 to 30 blocks and from 6 below; walking zombies and creepers 9 of 9 (coming in at 0.09 to 0.16
blocks a tick); a strafing skeleton 3 of 3 at 17 to 20, 0 of 3 at 7 to 10 (its turns are quicker than the flight).
Through water (Track BW2; RC17: drowned 15 to 27 off in water, 9 hits in 119 shots aimed as in air): when the air aim's
arrow meets water before the point (`wetWay`), the aim is solved again with the water drag (`aimThrough`: `throughAt`,
the arrow's path over the map, and a bisection of the pitch) and carries the blocks flown in water (`wet`) and the speed
where it gets there (`arrive`); an arc that only just gets that far, over the body's top, is none (the air aim marked
`wet` Infinity). The damage goes with the speed at the hit (about 2 a block a tick, with the full draw's critical part:
6.1 to 10.7 at 3 in air), so a shot with water on its way is taken only within `WATER_REACH` and `WATER_MIN_SPEED`
(`wetShot`); the shooter waits on such an aim and ends `no_line` (`the water slows the arrow`) after 2 s.

**The line of fire.** `arrowPath` follows the arc in steps of at most 0.25 to the point and on past it (a miss flies on)
until it is `OVERSHOOT` 64 level blocks past the point or `MISS_DROP` 8 under the lowest point of its path before the
target (Track RF63: 16 blocks on before; a miss at a phantom 16 off a little over the eye comes down about 40 blocks
out, and on the Realm a pen about 38 blocks behind such a shot lost a chicken that night, its cause not in the log),
ending where a block's collision box stops it (`arrowStops`: any box, slabs, fences, glass and leaves
too); a box before the point (more than 0.6 before it: a mob with its back to a wall is no stop) is no line. Before the
point the path also keeps `ARROW_CLEAR` 0.15 from every collision box in the cells round it (`arrowNear`; Track BW3: the
point's own cell alone let a path 0.04 over a pillar's top edge through, and the bot missed a zombie on that pillar 3
times in a row); not within the first block of the bow (`CLEAR_FROM`: a bot at a wall or under a low roof shoots as
before). Measured with the probe's `edge` case (a held zombie on a 3 x 3 pillar's top 5 high, 11 to 12 off, one full draw
aimed by the module at each distance behind the near face, 3 a distance):

| least distance of the path to the top's near edge | hits |
|---|---|
| 0.31, 0.22, 0.16, 0.11, 0.07 | 15 of 15 |
| 0.05 | 0 of 3 (each arrow in the pillar's face just under its edge) |
| 0.02 | 2 of 3 |
| 0 | 0 of 3 |

The arrows' own spread was about 0.1 blocks at 12 (where they struck the body); `ARROW_CLEAR` is twice the least that
held, for that spread and the release's slack (`AIM_SLACK`). A mob in the line's blocks this way is `blocked` (the walk
for a line, below). `bystander`:
any player within `PLAYER_MARGIN` 2 of the path (the body's axis), and any other entity that is no threat
(`targeting.isThreat`: a pet, a villager, an iron golem, a passive mob, a neutral one that leaves the bot alone) within
`BYSTANDER_MARGIN` 1 of its box, and any other entity an arrow would hit (Track BW2: `thingBox`, an armour stand, a
painting, a leash knot, an end crystal, a boat or a cart; they were "items" before, and RC17's armour stand by a
skeleton's pillar was broken by the second arrow); items, orbs, arrows and other projectiles are none (`ARROW_PASSES`).
An item frame's cell stops the arrow (`ARROW_HITS_NAMES`: frames have no collision box in the map). A hostile near the
line may be hit. A mob the rule would shoot but for a bystander is `bowChoice`'s `inLine`; with no pick and no blocked mob
the process says it once in 30 s a mob (`bow: skeleton #12 12.0 off (an archer out of reach): not shot, an armour stand in
the line`; Track BW3: RC18 said nothing for a stand), and the shooter's end names the thing in plain words (`thingName`:
`no clear line (a villager in the line)`, where it said `villager_v2 near the line`).

**When it shoots** (`bowTarget`, read by `BowProcess.wants`): nothing while a melee threat (not an archer, a witch or a
flyer) the sword can get at is within `MELEE_NEAR` 6; then the threats within `BOW_RANGE` 24 and guard's area (guard off:
only a mob that targets the bot or hit it in the last 10 s) with a full-draw aim, a clear path and no bystander: an
archer from `RANGED_NEAR` 4 that the sword cannot get at, or any with no sword or axe carried (with one, an archer it can
reach is the sword's: the live kit's rush cleared one at 7 in 2.4 to 3 s, the bow in 4.2 to 5.5 s; 4 of them with 1.4 to 2
damage by the rush, 4.1 to 4.2 by the bow, standing still to draw while the others shoot), a witch from 4 (a lone one
took 4.9 to 5.1 s against 1.8 to 1.9, 0 damage both; in the crowd of 8 her potions cost 21 to 27 a run with the rush, none
with the bow), a flyer (a phantom only as "Phantoms" below), a creeper from `CREEPER_MIN` 9 to `CREEPER_SHOOT` 16 (it walks 2.7 blocks in a draw: the gauntlet's creepers 7 off got no shot in 4
runs), any other threat the sword cannot get at (`targeting.reachability` false: across water, a gap, up more than 6; or
guard left it unreachable or its path too long). With no sword or axe carried (`blade` false, `carriesBlade`) a
full-draw arrow (6 to 11) beats the fist (1) at any range: every other threat is shot too (`no_blade`) and only a creeper
within 6 ends the shooting. The `bareArcher` flight on foot from a lone archer (the only hostile within `FLEE_SCAN`
16) is not taken while the bow is shooting (the low rule, under `fleeHealth`, still runs), or at `FLY_SHOOTER_HEALTH` 14
or more when the rule above has a shot now: the bare kit ran from one skeleton at 20 health with the bow carried, and a
bow fight cut at 13 ran from a pillager 2 hits down and died to its bolts in the back. With any other hostile near, or no
shot, it runs as before: 4 skeletons killed the bare kit that stood to shoot in 2 runs of 2, and the mixed sets of 4 and 8
killed it in 4 runs of 6, where it lived through all 4 by running (0 to 3 damage). The dodge (`mobDodge`) takes the same
exemption (`bowTakesArcher`, Track BW2): fleeReason's dodge branch starts no flight from a lone archer the bow takes on,
and a dodge under way ends when the bow has a shot and no other hostile is within `BOW_LONE_END` 24 (`flee: dodge over:
the bow has a shot (health 20.0)`; at the start's 16, 4 skeletons at 14 to 17 ended a dodge and started it again the next
tick, and that run died). The bow's first look (Track BW3): a lone archer or witch first asked about `BOW_FIRST_LOOK_MS`
500 ms ago or less is the bow's while it has no shot yet (a mob's position and target come in its first ticks: RC18's
dodge started 85 ms after a skeleton was summoned, where alone at the same spot the bow started 25 to 86 ms after the
summon); then the dodge or the run as before; a mob not asked about for `BOW_LOOK_GAP_MS` 5 s gets a new first look. The
dodge counts a blade anywhere carried as `bareArcher` does (`carriesBlade`, the hotbar or the main slots: guard pulls it
to the hand; RC18 dodged with a sword in a main slot). On the Realm
the bare bot dodged one skeleton 15 off for 36 to 41 s at full health and then shot it dead in about 3 s. A creeper
first, then a mob that hit the bot within `BOW_HIT_MS` 10 s (`hitUs`, Track BW2), then the nearest; while such a mob has
no shot (it is the sword's: guard goes for it) no target farther off than it is taken (RC17: the bow held a drowned 28 off
for 6 s while a skeleton 15 off shot the bot). The process (`BOW_PRIORITY`, guard's 60 + 5: under the in-place defence 85,
the night shelter, the flee and the rise) stops a walk, pulls the best bow (`bowScore`: one that is not worn, `bowWorn`,
before every worn one (Track BK2), then Infinity, Power, uses left; 0 for a spent bow, 1 use left; a crossbow only with
no bow) into the hand with combat's `HotbarPuller`, and the shooter draws, aims every tick and lets go.
It ends when the mob dies or leaves, a melee mob closes in (`meleeClose`: left to the sword), a mob nearer than the target
hits the bot (`hitterFirst`, the process's `stopWhy(target)`: `cancelled (skeleton #14 hit me)`; Track BW4: not when the
target is a creeper, which `bowChoice` puts first too: in the gauntlet's mixed 4 a creeper 9.5 off was taken up and
given up for a skeleton's hit 13 times in 0.4 s), no shot came for 2 s
(no line, an aim that does not hold, out of range, too much water: the bow leaves that mob alone 10 s, `BOW_GIVE_UP_MS`),
`MISS_LIMIT` 3 misses in a row (`missed`: left 30 s, `BOW_MISS_GIVE_UP_MS`; RC17: 24 shots and 2 hits at one drowned),
the arrows or the bow run out, or 30 s; the
weapon is held again at the end (a draw cut by the slot change looses nothing). The lines: `bow: skeleton #12 14.3 off (an
archer out of reach), shooting (64 arrows)` and `bow: skeleton #12 dead: 3 shots, 2 hits`.

**The sword's turn and a job's** (Track BW3, `bowMay` on every candidate of `bowChoice`; RC18 at night: guard's fights cut
5 times, `process: bow started (was guard)` and `combat: zombie interrupted after 6 ticks`, the bow on a zombie 22 to 25
off and then `left to the sword (zombie close by)` with no arrow loosed; a spider on a wall 4.4 off went from the bow to the
sword and back 4 times in 1.5 s; the instant build's walk cut for a creeper 22 off, 3 misses):

| Case | The bow takes |
|---|---|
| a melee mob the sword cannot get at (`out_of_reach`) | only within `meleeRange`, guard's radius (16): farther off it is no threat to the bot, and if it finds a way the sword meets it; nor is it walked for, and the walk for a line keeps it within that radius of the place (`lineStand`'s `why`: a zombie at a pillar's back edge 8 high had its nearest line 10 blocks back, 21 off) |
| guard fights (`sword.fighting`, `GuardProcess.sword`: its episode's mob) | never that mob; another only when it is a threat to the body (`bodyThreat`: it hit the bot within `BOW_HIT_MS`, or a creeper in the band that targets the bot) and guard's mob is farther than `SWORD_HOLD` 8 (a zombie walks the 2 blocks to `MELEE_NEAR` in about a draw) |
| guard picked a mob this round and has not started | that mob only when it is one the bow is for (`BOW_KINDS`: an archer or a witch, a flyer, a creeper in the band); a mob the map has no way to but guard means to fight stays the sword's; any other mob as before |
| guard picked a mob this round that is no mob the bow is for (Track BW4) | it holds the turn as its fight does: another mob only when it is a threat to the body and guard's mob is farther than `SWORD_HOLD` (RC19: a phantom 14.9 off and a skeleton 20.8 off shot between two kills, `bow started (was guard)`) |
| between guard's fights (Track BW4: guard's last fight ended within `GUARD_NEXT_MS` 3 s, or its episode is collecting the drops) | guard's next mob (`PveController.guardNext`: the nearest threat within guard's radius that is not flying, not left alone and not known to be out of the sword's reach) as a pick that has not started: the same as the row above |
| no guard mob, a job holds the body or waits (`job`: the active process ranks under guard, a command, a chore or the walk home; or the bow holds it with a command waiting; Track BW4: or a command not held, or a process under guard's rank paused by another, `ProcessManager.waiting`: a goto guard stopped for its fight) | only a threat to the body (`bodyThreat`; Track BW4: also a phantom diving at the bot) |
| a blade carried: none | the bare bot's rules as before (the bow beats the fist) |

A hand-over has hysteresis: when the mob shot is the one that came close (`stopWhy`'s melee mob is the target), it is the
sword's for `BOW_HANDOVER_MS` 30 s (the bow's leave), so the map losing the way to it again (a spider on a wall) does not
give it back. Measured with the probe's `night` and `job` cases (decision 0172, Track BW3), and the `between` and
`paused` cases (Track BW4: RC19's three `bow started (was guard)`, a zombie on a pillar shot as soon as guard's
first kill ended, and a walk guard paused for its fight given to the bow for a step to a line).

**The hand** (Track BW4). The shooter pulls the bow into the hand again when something takes it after the pull or during a
draw (a bite, a strike: RC19 ended an episode `not shot: no bow to hold` as the eater fetched a carrot in the same ticks):
`EQUIP_TRIES` 3 pulls an episode, `EQUIP_RETRY_TICKS` 5 apart; a draw the hand lost is begun again. The episode ends
`no_bow` only when no bow is carried or the pulls ran out (`the hand was taken 3 times`). The survival kit counts the
bow's episode as a fight (`SurvivalDeps.shooting`, the eater's `fighting()`): it does not start eating while the bow
shoots, and does not stop a shot to eat, but for the low-health bite as in a sword fight. The Mending hand (Track BK2,
tasks/mend-hand.ts; RC20: it selected the Mending pickaxe 3 times in 0.3 s during an episode and the bow's pulls ran
out) does not hold for orbs while an episode runs, from its start (`BowShooter.busy`): `PveController.survivalHolds`
names `the bow`, so the watcher's `bodyTaken` starts no hold and ends one under way, as for a flight or a fight.

**Phantoms** (Track BW4; RC19: one night's phantoms took 18 episodes, 33 shots for 31 hits and 5 kills, the arrows from
64 to 9 in about 10 minutes; most episodes ended `out of range` after 2 hits, the phantom climbing away). A phantom
circling or climbing is not shot: it is too high for the aim (`solvePitch` aims at most 45 degrees up), it is elsewhere by
the time the arrow arrives, and the arrows shot up are lost. The rule (`phantomShot`, in `bowChoice` before the line):

| Case | The bow |
|---|---|
| it dives at the bot (`phantomDiving`: its motion over 5 ticks, `PveController.noteFlyers` feeding a `TargetTrack` for every flyer within 40, comes at the body at `DIVE_CLOSE` 0.15 a tick or more, and at 0.7 or more of its speed), and at that speed the release (`FULL_DRAW` + `RELEASE_LAG` ticks from the draw's start, less the ticks drawn) comes before it is `PHANTOM_STRIKE` 5 from the body; to take it up, `DIVE_START_SLACK` 1.5 times the ticks to the release (a dive speeds up as it comes: taken up from 11.5 to 12.6 off at the plain margin, it came into reach 0.1 to 0.6 s later with no release), and (Track BK2) the room to 5 at no less than `DIVE_SPEED` 0.4 a tick lasts the release and `DIVE_PULL_TICKS` 2 for the pull: a dive is taken up only from 14.6 or farther off (RC20: 8 of 11 episodes ended `it dives into reach before the release` 0.25 to 0.8 s in, 7 with no shot, taken up 10.7 to 13.8 off at 0.15 to 0.2 a tick; BDS dives come in at 0.38 to 0.51 near the body) | shoots (`a phantom diving at me`); during a job or guard's fight it is a threat to the body |
| it dives at the bot and would be within 5 before the release | not shot; under fire the episode ends at once (`left to the sword (it dives into reach before the release): 1 shot, 0 hits, 1 in flight`: an arrow loosed just before is said in flight, its hit counted in the bow's stats only) and the weapon is held again for the strike |
| it is within `PHANTOM_NEAR` 12 (feet to feet) and farther than 5 (body to body) with at most `PHANTOM_KILL_HP` 12 health (two arrows' least damage), not diving, not leaving the bot at `DIVE_CLOSE` or more a tick, not hurt within `PHANTOM_CLIMB_MS` 2 s when taken up (a struck phantom turns and climbs away: taken up 5.4 to 6.9 off just after the sword's strike, every such episode ended `it flew off` in 0.25 to 0.3 s with no release), and still within 12 at the release at its speed | shoots (`a phantom near and hurt`) |
| `ARROW_RESERVE` 16 arrows or fewer carried (a bow of Infinity takes none: no reserve) | never: those are kept for the ground's mobs |
| it misses once (`PHANTOM_MISSES`, the shooter's `missLimit`) | ends `missed (a miss)`, the phantom left alone `BOW_MISS_GIVE_UP_MS` 30 s |
| it is no longer one to shoot (`phantomLeft`, every tick, `LEFT_TICKS` 5 in a row) | ends `out of range (it flew off)` or `(the last 16 arrows are kept)`, at once rather than after 2 s with no aim |
| a block in the line | no walk for a line on any flyer (RC19 stepped 4 blocks for a phantom 6.3 off) |

Measured on BDS with the probe's `phantom` case: summoned 18 over the bot (6 to its side) a phantom glides down to 14
over it and stays there, out of the aim's 45 degrees; summoned 6 to 10 over it, or 30 over it and 12 off, it dives once
(coming at the body at 0.15 to 0.57 a tick, 0.8 to 1.0 of its speed, as the bot sees it), takes the sword's or the
reflex's strike 4.1 to 4.6 from the body, and climbs at 0.2 to 0.8 a tick away from the bot to about 60 over it, where
it circles. Shot at every dive, a dive from 5 to 10 off left no time for a draw: the bow was in the hand at the strike
and the reflex struck with it (1 damage, against 9 with the sword), hence `PHANTOM_STRIKE`. One circling
more than 32 off may despawn (a phantom gone from the world is not one killed: the probe counts deaths from the server's
hurt log). Decision 0172 "Track BW4" has the arrows a phantom killed before and after. Track BK2 set `DIVE_SPEED` by
replaying the rules over the tracks of BW4's probe runs (every tick of every phantom as the bot saw it; an episode from
each take-up to the release, to a dive into reach, or to 5 ticks with no dive): BW4's slack alone took up 99, 45 came to
the release, 23 dives came into reach first and 31 ended; with the speed floor 48: 31, 1 and 16 (the floor alone 49:
32, 0, 17; a slack of 2.5 alone 51: 34, 1, 16; a floor of 0.35 55: 35, 2, 18). A dive the floor leaves is the sword's.

**A place with a line** (Track BW2; RC17: a zombie on a 3 x 3 pillar's top, knocked back from the edge by the first hit,
was out of the line for the 41 s left). `bowChoice` gives the rule's pick and the first mob it would shoot but for a
block in the line (`blocked`). With no pick, `lineStand` looks for the nearest place within `STAND_WALK` 12 of the feet
(the first place to stand in each column from the feet's level, dry, at most `STAND_TRIES` 400 aims) with a full-draw
line on it: within `BOW_RANGE`, no nearer the mob than a block less than now (nor than `RANGED_NEAR`, a creeper
`CREEPER_MIN`), no block, not too much water, no bystander, the line holding from `STAND_SLACK` 0.6 nearer the mob too
(a walk ends near its goal: a place at the line's very edge had a block in the way where the bot stopped), inside
guard's area (its chase reach round its centre: home while the bot is there, else the bot), with the mob in the rule's
band from there (Track BW4: level within the view's `range`, and a creeper at most `CREEPER_SHOOT` less `STAND_BAND` 1,
15, in 3D: RC19 `stepping to ... (8 blocks)` walked 11.3 and left a creeper 7 up about 17 off, out of the band, never
shot; the probe's copy, a creeper on a 3 x 3 pillar 6 high whose near face is 12 off, ended 19.2 off); kept a second
while neither moves a cell. The process walks there (no digging, no
placing, 15 s: `bow: zombie #9 11.2 off (no way to it on foot): no clear line from here; stepping to 2 -60 -5 (6
blocks) for one`), at most `STAND_MOVES` 2 a mob in a minute, then leaves it 10 s (`still no clear line after 2
walks`); a melee mob that comes close or a nearer mob's hit ends the walk. With no such place it says so once a mob
(Track BW4; it was once in 30 s, and RC19's log had the line every 30 s for a far zombie the bot stood watching at home;
the last 64 mobs said are kept, a dead mob's line goes; `no clear line from here, nor from a place a short walk off`)
and waits: the mob may come into the line. Track RF64 (`NO_STAND_INFO_MAX` 20): the line is at info only for a mob within
20 with a way to it on foot, else at debug; on a Realm 73 such lines in 100 minutes were for 71 cave mobs, most 25 or
more off with no way to them. A shot that
ended for a block in the line gives no 10 s leave the first time in a minute: the next pick or a walk decides.

**Gear.** With `mobBow` on, the best bow carried that shoots and the arrow stacks, the biggest first, while fewer than
`ARROW_KEEP` 64 are kept with them, are kept by the unload (`bowGearSlots` in the home logistics' `gearKeep`; Track BW3:
a kept slot that is no gear stays and is said with the kept, `kept ... 1 bow, 53 arrow`, where RC18's line left the
arrows out) and are kept slots for the junk rule (spare bows are junk as before, but for the join stock: Track RF21,
a spare plain bow with half its uses or more that no join takes now is stored, the most uses first, while the home
chests hold fewer than `BOW_STOCK_CAP` 48 bows, [inventory.md](inventory.md) "The junk rule"); with no bow that shoots (none, or the
only one spent) nothing is kept. The best bow is the one `bowScore` ranks first, so a bow that is not worn is kept over
a worn one whatever their enchantments (Track BK2; RC20: the field junk kept a worn Power II bow, 15 uses, threw away a
plain one with 356 after joining a skeleton's bow into it). Arrows are never junk while the setting is on
(`JunkOptions.bowGear`, set from `mobBow` by the unload, the field junk, the pickup, `!unload junk`, the stash step and
the room for a take; Track BK2; RC20: with the only bow carried spent, 1 use, `bowGearSlots` kept nothing and the unload
threw 72 arrows away as over their cap): the ones the unload does not keep are stored like loot, a chest's are never
taken out as junk (`junkCandidate`), and a pickup tops the carried ones up to 64 whatever the home chests hold (Track
BW2; RC17: with 1064 arrows at home the cap was 0, and a fight's pickup threw the bow's 57 away: `pve: picked up junk
with the drops (57 arrow)`). With the setting off the arrows' cap is as before (64 with a bow kept, less the home's).

**The kit from home** (Track BK1, `skills/supply/bow.ts`; RC17 and after: an unload with `mobBow` off had stored the
bow, the bot carried none, and `!get bow 1` answered `no way to get bow yet: it needs string, ...` while the home chests
held 51). With `mobBow` on, the home chore's `bow` job (tasks/process/unload.ts: at home, idle, a read chest known, no
`!test inv` save held; after an unload that is due and not held back by the unload's back-off, also with `autoUnload`
off) takes what `bowKitNeed` says the kit lacks and the chest memory says the home chests hold: a bow when none that
shoots is carried (`bowScore` over 0), a mend or a better one when the best carried is worn (fewer than `BOW_WORN_SHARE`
10 % of a new bow's uses left: 38 of 384), and the arrows up to `ARROW_KEEP` 64 when fewer than `ARROW_LOW` 32 are carried or a
bow is fetched anyway (a fight's few shots send it nowhere; with no bow carried or to take, none). The take is
Supply.ensure's home route with a choice read at the chest (`bowPick`: the bow choice's own ranking, one that is not
worn, then Infinity, then Power, then the uses left); the carried boxes are not asked (a box gives any bow, worn too).
The pick is read per chest, nearest first, and the memory keeps no wear, so a take by the ranking alone gives the best
of the first chest with bows, worn or not (RC20: a Power II bow with 15 uses over about 49 plain bows with 200 to 380 in
the other chests): with no bow that shoots carried, the take asks every chest for one that is not worn first
(`takeFreshFirst`, `bowPick(0, true)`; the withdrawal passes over a chest whose bows the choice refused,
[home.md](home.md) "The withdrawal") and only then for the best there is. Track RF21: the chest memory keeps each
chest's best bow by this ranking (`ChestRecord.bow`, read at every open), and the take walks to the chest with the best
bow first (`bowPick`'s `chest`, the withdrawal's plan ranks chests by it, then the nearest; a chest read before that was
kept ranks as a plain bow just not worn, `UNREAD_BOW_RANK`), for the kit and `!get bow` alike; RC21: both took the best
bow of the nearest chest and never looked at the other one's. A worn plain bow (the one
carried, or the one just taken when only worn ones were at home) is mended, not swapped: plain bows from home
(`joinPick`, the most uses left first) are taken one at a time and joined into it in the crafting grid by RF11's join
(commands-home.ts `joinBows`: junk.ts `bowJoins` and `Crafter.combine`, [inventory.md](inventory.md) "Bows of one kind
combine") while it is worn, at most `JOIN_TAKES` 3 takes a pass; a take that gave none, a join the server refused or
(Track RF22) a join that does not pay (`bowJoinPays`: the kept bow no longer worn and the join losing more than 38 uses
past 384) ends it (the bow taken is then a spare, the junk rule's: join stock). Only when no plain bow from home was joined into it is a worn
plain bow swapped
(for one that ranks above it and is not worn itself; the worn one is then the junk rule's). A worn enchanted bow is never
joined (the join strips the enchantments): it is swapped for a bow that ranks above it and is not worn itself (any bow
that is not worn, a plain one too: Track BK2) and goes into a home chest (`HomeLogistics.park`, never junk), or, with
none at home, kept (an anvil may join it later).
One log line a pass: `bow kit: took a bow (Infinity, 384/384 uses); took 64 arrows, 64 carried`, `bow kit: joined 1
plain bow from home into the worn one (24 -> 384/384 uses)`, `bow kit: took a bow (24/384 uses); joined 1 plain bow
from home into it (...)`, `bow kit: took a bow (Infinity, 384/384 uses); the worn one (Infinity, 14/384 uses) into
chest x y z`, `bow kit: no bow taken (...)`. The memory keeps no wear, so a part the chests gave none of is not
asked of them again until their count of it changes (`BowKit.need`, as `HomeElytraMiss`), and a pass that took nothing
waits `BOW_BACKOFF_MS` 10 min. The `bow` job runs where the home chests are in reach (the logistics' `inReach`:
home's chest radius plus 8 across, 16 up or down; since Track RF23 the home area every job of the chore starts in,
docs/dev/home.md "The home area"), not only within the chore's 8 of home
(Track BK2; RC20: the bot rested 10 to 13 off home and a scan or an unload ended 20 to 22 off, and each pass took a
`!home go`); its take walks to the chests. A bow job cut there goes on when the body is free again while the chests are
in reach; the other jobs kept the 8 until Track RF23. `!get bow` takes a bow that is not worn from the home chests first, then from the
carried boxes and the chests by the ranking (`stockBows`; a box gives any bow); `!get bow` and `!get arrow` take from
the carried boxes and the home chests before the
obtain job ([../get.md](../get.md) "A bow and arrows from the stock"); a recipe is still not tried for want of string,
flint or feathers to find.

**In the gauntlet** (decision 0172 "Measured"; `MOBS_BOW=1` gives every kit a bow and 64 arrows, `MOBS_AB=mobBow` turns
it off and on by turns, each row has the bow's shots, hits by range, arrows and kills): with a sword the live kit fights
as before but for a witch (shot, 4.9 s against 1.8, no damage either way) and the mixed 4 (11.4 s against 14.6); with no
blade the bare kit clears a lone skeleton, pillager, witch or two zombies in 4.4 to 7.6 s with 0 to 4 damage, where it
ran from them for the whole minute or took 19 to 20; it still runs from 4 skeletons and the mixed sets. 206 hits of 215
arrows over every run with it on; 0 deaths with the last rules. With `mobDodge` on as well (Track BW2, `MOBS_SET=
mobDodge=true`): before, the bare kit dodged a lone skeleton or pillager the whole minute with 0 shots and a witch for 48
s; after, it clears them in 4.1 to 6.5 s (16 of 16 runs with two zombies), as with the dodge off; 4 skeletons and the mixed sets are dodged as before (0
deaths in 9 runs on, 15 off, after the dodge's end radius `BOW_LONE_END`).

## The flight on foot

`tasks/pve.ts` (the flee process), decision 0018. Why: on the Realm the flight ran home through the mobs, and a bot at 8
health went straight back into the fight.

| Rule | Value |
|---|---|
| Triggers | health below `fleeHealth` (8) with a hostile (`isThreat`) within 16; or a creeper within 6 with health below 10, whatever `fleeHealth` says; the crowd rule; not while night safety walks to the shelter; at the shelter / home only for a threat within 6 |
| Duel instead | one melee mob alone within 16 (no archer, no creeper) and health for 3 more of its hits (the last hit taken within a minute, else 3): no low-health or recovery flight; guard fights it (in place below `fleeHealth`). Not when guard is off, when guard ignores that mob (a failed fight), or when the bot lost 4 or more health in the last 6 s (losing: a zombie hit it 10 times in 10 s while the duel rule waited). A zombie chases as fast as the bot runs: one gauntlet run fled 60 s over 260 blocks with a zombie on its heels and was hit 8 times on the way. Up to 2 archers alone are dueled too ("The floors") |
| Start | a threat within 4: 10 ticks of sprinting straight away by hand before the first plan (a zombie hits once a second; a zombie with a sword, 5.2 through iron armour, killed the bot in 2 hits while the first plan started) |
| Leg 1, `away` | `runAway` from every threat within 24 (`from` is a function: the navigator re-checks it at the path's end), goal radius 16, until the nearest threat is 12 away |
| Leg 2, `home` | the shelter, else home, within `FLEE_DEST_MAX` (200 blocks, level; farther is no goal: Track RF16), when every threat within 24 is more than 60 degrees off the home bearing or farther than home (`homeClear`); also when there is no farther place (the last `far` leg was unreachable: an enclosed area; the planner's mob avoidance takes the way around), when 40 blocks were run, or when the danger is over and no command waits |
| Leg 2, `far` | home blocked or none: `runAway` to nearest + 6 (at least 16, at most 40); with `healHome` kept near home ("Healing at home after a flee") |
| On land | every `away` and `far` leg ends on a cell with no water or lava in the feet (`runAway`'s `dry`); when no such cell is found (`unreachable`), the rest of that flight's legs may end in water (Track RF16: a flee ran into a lake) |
| Re-planning | checked every 2 s; a running leg is kept unless the nearest threat gained on the bot (every new goto stops the body briefly) |
| No plan | a leg that cannot start or finds no way (typically: knocked into the air, `no standable node`) with a threat within 8: 15 ticks of sprinting straight away by hand (yaw away from the threats, weighted by 1/d²), then plan again; without a threat near: 1 s standing. With `fleeNoFall` the run by hand keeps to safe cells (`dodge.ts safeHeading`: that way, else up to 90 degrees off it; none: the body stands; a step down that does not hurt counts as safe since Track M16) |
| No fall that hurts | `PveRules.fleeNoFall` (on): every leg is a goto with `hurtFalls: false` (docs/dev/pathfinding.md "A walk that takes no fall that hurts"). The fall rules close the falls that hurt only while a hostile is within 16, and the flight runs past 16 by design: on built ground (`gaunt-dodge`, bare, two skeletons) the run took drops of 4 to 8 (1 to 5 health) in 7 of 21 runs, the ledge cell in 3 of 3 off its end |
| Eating | (health below 10, or recovering with food below 18: natural regeneration needs 18, and a run showed the bot stuck at 12 health for minutes because every kit bite after a flight was cut off by the next guard fight) and every hostile 8 or more away: the kit's `eat()` (one bite at a time); the kit's own automatic eating is held for the flight and restored after. The flee eats from food 10 (`EAT_BEFORE_SPRINT_LOST`, `FOOD_SPRINT_EAT`: below 7 the body cannot sprint) |
| Ends | arrived (10 s before another flight); 2 s out of danger when there is no home to go to (none, or farther than `FLEE_DEST_MAX`) or a command waits; cornered (the 4th no-plan in a row with a threat within 4: guard defends in place; 3 s); caught (a threat within 2.5 that keeps hitting the bot for 3 s of the flight: guard defends in place; 3 s); 60 s |
| Hysteresis | after a flight, for up to 1 min, a melee hostile within 12 starts a flight again (not a fight) until the health is back to `fleeHealth` + 6 (14); no cooldown after a safe end while recovering. Ranged mobs (`RANGED_TYPES`: the archers, the witch, blaze, ghast, breeze, shulker, evocation_illager and drowned; "One archer list") never start a recovery flight: running from an archer in a line only gives it targets (the first gauntlet runs lost 20 health to two skeletons that way) |

Status: `fleeing away (12)`, `fleeing away (up to 40)`, `fleeing to home 10 -60 3, 12 blocks left`; log lines
`flee: health 7.5 < 8 with zombie at 1.9; running away, then to home ... when clear`,
`flee: away -> far, nearest threat 12.2`, `flee: far -> home (home clear)`,
`flee: recovering (health 11.8 < 14) with zombie at 6.5`, `flee: arrived after 13.9 s (12 blocks)`. A start the health
does not explain names its rule (fleeReason's `cause`, Track BW2): `flee: a crowd in reach (health 13.0)`, `flee: no
blade with a witch near (health 12.0 < 14)`, `flee: no blade with a shooter in sight (health 12.0 < 14)`, `flee: no blade
with a shooter in sight (health 20.0): dodging` (before, a dodge at full health was logged `recovering (health 20.0 <
14)`). Each flee start emits the event `combat.flee`.

A home far off (Track RF16, bot/test/e2e/gaunt-dodge.test.ts with `DODGE_HOME_FAR`, the slope and water cells, bare,
`mobDodge` on, 2 runs a cell): with home 3 000 blocks off the flight's `home` leg ran 336 blocks in 60 s and the next run
left the gauntlet; with `FLEE_DEST_MAX` no `home` leg in 4 runs, flights out of danger after 3.2 to 3.5 s, 0 deaths,
0 ticks in water (the cells' archers stay in reach, so each run's last flight still ends at 60 s).

Rule sets tried before these (decision 0018 "Measured"): no hysteresis died fleeing at 7.9 and fighting again at 8.1;
hysteresis from every hostile within 16 gave 29 flights, stuck running from archers; without the duel rule 2 of 4 runs were
stuck for 240 s with a zombie on the heels of 60 s flights; the duel rule without the losing / ignored checks died 3 times in
3 runs.

## Trip readiness

`tasks/process/readiness.ts`, decision 0018. A user process that will walk more than 16 blocks (horizontal distance to the
target: the player for `!come` and the start of `!follow`, the goal of a walk through `pve.walk` (`!goto`, `!home go`), the
nearest target of `!kill`) first prepares when food or health is below 14: the best armour from the inventory (`!equip`),
then the best food until the food bar is full (at most 6 bites; the server refuses at 20). Status `preparing: eating` (the
stack line `preparing: eating (then coming to Steve)`), the chat reply `coming to Steve (eating first)`,
`following Steve (eating first)`, `killing 3 zombie (eating first)`. The check runs at every (re)start of the process, so a
come interrupted by a fight eats again before going on. Goals without a place (`!top`) never prepare.

**Stock steps** (`PveController.addTripStock`, run in the order added after the armour and the eating): the `milk` phase
("Milk on hand", decision 0096) and the `rockets` phase ([../flight.md](../flight.md) "Rockets on hand": before a trip
that may fly, rockets crafted from the paper and gunpowder carried, loose or in the carried boxes, when fewer than the
flight needs are carried; never the chests at home, never a walk). Each step is asked with the trip's goal; a step with
nothing to do is skipped.

**Night rule**: at night (time of day 12542 to 23459, the sleep window) without a chestplate (worn, or in the inventory to
put on) `!come`, `!follow` and `!kill` beyond 16 blocks are refused:
`come: it is night and I have no chestplate; add "now" to go anyway (!come now)`. With `now` at the end (`!come now`,
`!follow Steve now`, `!kill zombie 3 now`) the command goes, and the night process (shelter, bed) yields to it. Walks are
never refused: going home at night is the safe move.

**Far players**: BDS sends a player as an entity only within about 75 blocks of the bot (a second client tracked at 70, not
at 80, with chunk radius 10 or 16). Beyond that the locator bar reports it ("Packets"), so `!come` walks to the locator
position and then to the tracked player.

## Server rules

Measured on bds-pve, BDS 1.26.60, `test/e2e/pve-rules.test.ts`:

| Rule | Measured |
|---|---|
| Reach | an attack lands up to 6.2 from the eye to the target's box (6.9 feet to feet); 6.7 misses. The fight strikes at 3.0, the reflex at 3.9 (`REFLEX_REACH`) |
| Facing | does not matter: hits at 0, 90 and 180 degrees off the view, also walking away |
| Hurt time | 10 ticks: 4 of 40 every-tick attacks land, 10 ticks apart |
| Several mobs | 3 different mobs hit in the same tick (3 tries) |
| Knockback, by weapon (20 ticks) | along the line from the bot to the mob (0 degrees off), not the view. Fist 1.65 blocks, iron sword 1.62, Knockback I 2.54, Knockback II 4.45 to 4.57; sprinting: fist 2.21, Knockback II 6.31 |
| Knockback, by mob (fist) | zombie 1.63, husk 1.67, skeleton 1.67, creeper 1.29, spider 1.15, cave spider 1.15, witch 1.67, pillager 1.67, slime 1.69, drowned 1.66, zombie villager 1.67 |
| A mob's reach | a zombie hits from 1.2 to 1.7 feet to feet |
| Critical | a falling hit does 1.5 times (iron sword: 2.76 standing, 4.13 falling, against resistance III) |
| Shield (sneaking) | blocks at 0 and 90 degrees (and 45: 1 of 3 through); not at 135 or 180 |
| Creeper | the fuse lights at 3.03 to 3.15 feet to feet; fist strikes from 3.9 do not keep it off (2 strikes, lit, 4.1 damage) |
| Eating | an attack 12 ticks into a bite lands and the bite goes on |
| Kite | one zombie, a fist, the bot standing still, 20 s: strikes at 3.0, 3.5 or 3.9 gave 16 to 23 strikes and no hit taken |

On bds-gaunt, BDS 1.26.60 (`pve-rules.test.ts` case `strike`, `test/e2e/gaunt-probe.test.ts`; the truth pack logs throws
and landings, `combatlog`, and sets effects, `effects`):

| Rule | Measured |
|---|---|
| A strike with the shield up | lowers it for about 13 to 16 ticks: a skeleton at 8, the bot sneaking with a shield, 45 s a row: no strikes 8 of 8 arrows blocked; a strike every 20 ticks: hurt 13, 2 and 5 ticks after a strike, blocked 17 to 19 after; every 10 or 4 ticks: every arrow hurt; no shield: 4 of 4 hurt (`SHIELD_DOWN_TICKS` 16) |
| Witch, throw | from 4 and 8 blocks, none from 12 or 16 (held in place), one every 61 ticks; the potion flies 4 ticks at 4 blocks, 10 to 12 at 8 |
| Witch, potions | harming 6, the same bare and in netherite (armour does nothing); poison 1 every about 25 ticks for 45 s (it stops at 1 health); slowness 90 s; 2 to 4 throws in 25 s |
| Witch, dodging | a side step at each throw lands the potion 3.7 blocks off: damage 22 to 11, poison 45 s to 12.6 s; a 2-high wall or a pillar between: 0 throws |
| Witch, the kill | a netherite sword: 3 hits of 9 in 1.7 s (sprinting 1.6 to 1.7 s, falling hits 2.1 to 2.2 s: 9, 9, 13.5); she drank nothing |
| Weakness | a fist's 0.9 becomes 0.3 |
| Skeleton, aim | at where the bot is when it lets go, no lead (off by under 1 block); the arrow flies 3 to 19 ticks |
| Skeleton, hits | standing: 3 of 5 at 6, 3 of 3 at 10, 1 of 1 at 14; running across at 0.21 a tick: 1 of 5, 1 of 5, 0 of 3, the hits at the turns only; turning when an arrow is let go: 1 of 5, 2 of 5, 1 of 3 |
| Cover | a 2-high pillar between, or the bot in a 2-deep hole: 0 shots from a held skeleton; a pillager held with slowness shot none (not a measurement of its rule) |
| Corner | a free skeleton follows round a wall: 3 shots after the bot was behind it, 1 hit |

Other server facts the fight rests on are under "Packets" (the attack, damage per hit, knockback per hit).

## Never die to common mobs

Decision 0079. The goal: no death to the common mobs (zombies and their kinds, skeletons and strays, creepers, spiders,
phantoms, drowned, witches, endermen that attacked, pillagers, slimes; not the warden), bare-handed as well as in the kit.
The pieces: the reflex, the floors of the health rule, the work fights ("Fighting for a job at work"), the elytra flee, and
the harness that judges them (`!test mobs`, the gauntlet).

### The reflex

`skills/combat/reflex.ts`, setting `mobReflex`, on by default (decision 0079 decision 26; it shipped off for a while under
decision 15 because the live kit's damage in `mixed-8` was worse with it, the witch's poison deciding the damage: "Judging
the reflex on real ground"). Bare-handed the reflex is where most of the gains came from.

Every tick before the step: the hostiles within 3.9 (eye to box, `REFLEX_REACH`) with a line of sight, out of their hurt
time and not struck by the bot in the last 10 ticks, up to 3 a tick, in this order: a lit creeper, a mob that hit the bot in
the last 2 s, then the one that reaches the bot soonest (its distance less its reach, over its speed). The strike is the
combat skill's `attack` (no turning, the keys untouched), so a goto, a mining job, eating or guard's own fight go on. Under a
flight only while the body comes down onto its landing, with `flyLandMobs` on or in an elytra flee
([../flight.md](../flight.md) "The landing looks at hostile mobs (Track M3)": from 5.5 there, the blade in the hand).

With the shield up (sneaking, or a threat the shield would face) a strike lowers it for about 16 ticks ("Server rules"), so
only what is worth that (`worthTheShield`): a lit creeper within 4.5, or a melee mob 2 ticks or less from reaching the bot
and outside the shield's 90 degrees (it would hit round it anyway). Never an archer or a witch while the shield is up. In the
died runs of the gauntlet 0 of 5 arrows came within 16 ticks of a reflex strike.

**The idle shield**: with `mobReflex` on, nothing running (no task, no walk, no fight) and a shield in hand, a threat the
shield can face (an archer drawing on the bot) gets the shield raised and the body turned to it
(`shield: raised while idle`); it is let down when the threat goes. Why: two live-kit `mixed-8` deaths were a bot standing at home at 1 health (the
witch's poison stops there) with a skeleton shooting at it from 10 and the shield down.

**Hold the ground**: at low health with the reflex on, up to 3 melee mobs within 8 (`HOLD_MAX`), no creeper within the
flee's range, no archer or witch in sight within 16 and fewer than 2 melee hits in 3 s, the bot stands and strikes instead of
running (`holdGround`, decision 0079 decision 23).

Never struck: a player, a passive mob, iron, snow and copper golems, villagers, a wandering trader, an allay, the warden,
the creaking, the dragon, the wither. A neutral mob (an enderman, a piglin, a wolf, a bee, ...) only when the server says it
targets the bot and the hit guess blamed it within 10 s.

Log: `reflex: zombie #12 in reach (2.8 feet, eta 0.4 s): striking` once an engagement, `reflex: zombie #12 down (...)`.
Metrics: `pve.reflex.hits`, `pve.reflex.kills`; the PvE status (`!status`, the panel) has `reflex: { hits, landed, kills }`.

#### The blade strike

`PveRules.bladeStrike`, on; decision 0100. The reflex strikes with whatever the hand holds, and the hand holds what the
running job needs: a pillar's block, a pickaxe between digs, nothing. A strike with cobblestone or the fist takes 0.9 from a
zombie (20 health), a stone pickaxe 3.9, a stone sword 5.9 (8.9 a critical). On a fresh world a mine step's walk pillared up
a one-wide shaft of its own digging, a zombie came down it, and the reflex struck it 14 times with the cobblestone; the bot
died 20 to 0 in 6 s (guard off, the flight at 6 health found no way out of the shaft).

With the rule on, a reflex strike made while the hand holds a block item, a digging tool (pickaxe, shovel, hoe, shears)
while no dig runs, or nothing, is made with the best sword or axe in the hotbar: `mob_equipment` to the blade, the swing and
the attack with that slot, `mob_equipment` back, all queued before the same tick's input (the hand is back before the job's
next action). Never while a blade is held (nothing to gain), during a dig (the dig's hand), while eating (food in hand, the
meal ends if the slot changes), during guard's or a flight's own fight (they choose their weapon), or with an item used by
holding it (a bow, a shield, a bucket, rockets, a totem). The worn blade is taken too (the fight takes it too).
`combat.totals.bladeStrikes` counts them.

The shaft replica (`test/e2e/early-shaft.test.ts`): the flat world, a 5 x 5 block 10 high with a one-wide shaft, the early
kit (a stone pickaxe, a stone sword in the hotbar, 32 cobblestone), `!goto` to the top with `allowPlace`, a zombie summoned
6 over the feet once they are 2 up, difficulty normal, midnight, guard off. With stone walls the walk can dig round the
zombie; obsidian walls stand in for a fresh world's hits that kept the body in the air (the walk waited with
`no start node while in the air` and the place at the top was refused). The live kit (a sword held) is not changed by the
rule (the gauntlet's `live` rows with `MOBS_AB_RULE=bladeStrike`). The numbers: decision 0100 "Measured".

#### A creeper in reach

`PveRules.creeperReach`, off; decision 0079 decisions 70 and 71, decision 0104. On a fresh world a mine step's walk
(pillaring up between two ore veins, no armour, guard off) had a creeper and a spider come up by day; the reflex struck the
creeper, the fuse burned out 2 s later and the blast took the bot from 18 to 0. The replica
(`test/e2e/early-creeper.test.ts`: the flat world, a stone block 21 x 5 x 4 with a tunnel one wide and two high through it,
16 iron ore in its wall; the early kit: a stone pickaxe, a stone sword in the hotbar, no armour, guard off, difficulty
normal; `!mine iron_ore 16`, then a creeper summoned in the tunnel) showed, for any world:

- **The strikes are what keep a creeper off.** Each strike knocks it back and the fuse goes out; it lights again when the
  creeper is back within about 3. A fuse runs 31 ticks; in the runs it burned 19 to 28 ticks before a strike cut it, and the
  full 31 once.
- **In sight from 3.9, a creeper never gets to light**: the bot in the straight tunnel struck it at reach every 10 ticks (its
  hurt time), 7 strikes with a wooden pickaxe, the fuse never lit.
- **Round a corner the first strike comes at 1 block.** The mine digs a pocket into the wall and stands in it; the creeper
  comes into sight at the pocket's mouth, already inside its fuse distance. That is where the fuse burned 19 to 31 ticks.
- **A dig keeps the pickaxe in the hand.** The blade strike does not swap during a dig, so the strikes were the pickaxe's (4
  a strike, 5 to kill) with the stone sword (6, 4 to kill) in the hotbar.

The fresh world's death was not reproduced: there the creeper came with a spider while the walk pillared up, and how many
strikes landed in its 2 s is not in the log.

**The rule (`creeperReach`).** With guard off (guard's own hit and run takes a creeper on when it is on), the body leaves a
creeper the strikes do not deal with, by the flight on foot (`creeper`) at any health: one within 6 (`CREEPER_BLAST_REACH`)
whose fuse has burned 12 ticks (`CREEPER_LIT_BACKOFF`), or one within 5 while the strike in hand needs more than 5 strikes to
kill it (`creeperStrikesEnough`: a fist, a block, a wooden tool); it holds until that creeper is 8 away or gone, and never
starts walled in (a shell, a seal). The reflex strikes on as before. It is better in no cell of the replica and its one blast
hit harder: the flight starts in the pocket the mine dug, whose only way out is past the creeper
(`flee: no threat within 16 after 2.9 s (2 blocks)`), and a body that runs stops striking. **It ships off** (a switch of
`PveController.rules`, `PVE_RULES_DEFAULT`; the replica flips it with `EARLY_CREEPER_RULE=on`). A first form of the rule
also kept the reflex from striking a creeper the strikes could not kill within one fuse (a stone sword needs 4 strikes, 30
ticks and more): one run, 8 flights in 45 s, 2 ore mined, the creeper alive and following; dropped (the strikes kill it over
several fuses, each one cut).

With the rule off nothing of the fight changes: `skills/combat/reflex.ts` is untouched, and the flight's new reason is asked
only with the rule on and guard off. `MobTracker.ticksLit` (the ticks a creeper's fuse has burned, from the `ignited` flag)
and `strikeDamage` / `CombatController.strikeItem` (what a reflex strike would be made with and what it takes) stay for the
rule and the replica. The numbers: decision 0104 "Measured: a creeper in reach".

### The floors

The health rule, `pveFloor` in tasks/pve.ts, in order:

| Floor | When |
|---|---|
| fight on | no danger (no flee trigger), or a duel worth it: one melee mob with health for 3 of its hits, or up to 2 archers alone (skeleton, stray, bogged, parched, pillager) with health for 2 arrows, given up after 8 lost in 6 s |
| eat | every mob 8 or more away, food below 20, something to eat; with no blade in the hotbar also no ranged mob within 16 (an archer or a witch hits from 8 to 15) |
| back off | the flight on foot with the reflex striking behind it; with no blade a witch within 16 starts one below 14 health |
| elytra flee | setting `fleeFly` (off), where a takeoff can be made (the elytra and 3 loose rockets, the column over the body open 8 up, the overworld; "The elytra flee"). With no blade in the hotbar: at every flee trigger, before the flight on foot, and below 14 health with an archer or a witch in sight. With a blade: from 6 health down, and once running has failed (caught or cornered within 20 s) or the health is critical (4 or less with a melee mob within 3, or 8 or less with a hit in the last 3 s, or with `sealIn` on and the shell possible 14 or less with a hit in the last 3 s and 3 shooters in sight). A real flight: jump, wings, a rocket, 96 blocks away from the hostiles (home when that is 48 to 400 blocks off and clear), landing with the look at hostile mobs; at most once in 30 s |
| seal in | as the elytra flee, when it cannot go; before a run has failed where the shell is the better move (`shellFirst`, "The seal-in": no blade and hit with an archer or a witch in sight, at night at any health and by day under 14; no sprint left and low with a melee mob within 6); from a dodge as from a run; setting `sealIn` (off); at most once in 30 s |
| defend | none of the above: guard defends in place |

#### The seal-in

`skills/survival/seal.ts`. With 10 throwaway blocks, 9 under a ceiling (cobblestone, cobbled deepslate, dirt, netherrack,
stone and its kinds, planks; never a block that falls, burns, is worth keeping or does something): the four cells round the
feet, the four round the head, a support beside the roof in the open and the one over the head, the side facing the nearest
mob first. Without them, on dirt or grass, the dig-in: the 3 cells under the feet straight down (each dirt-like, the walls
and the floor under them solid: no cave, no liquid), then the first cell dug roofed with the dirt it gave. Then it eats,
heals and watches, and opens once the threat is gone (below); out, it takes the shell down. Log lines `floor: seal in
(...)`, `seal: dug in 3 deep, 1 block(s) placed`, `floor: sealed in (...)`, `floor: opening the shell (clear, health 14.0,
after 41 s)`, `floor: out of the shell (clear): 10 block(s) picked up, 0 left`.

The shell is a technique the bot chooses (Track M13, decision 0079 decisions 75 to 78; Track M14: 79 to 81),
with `sealIn` on and the shell possible where the body stands:

- **When.** The floors ask for it when running has failed or the health is critical (as the elytra flee, when that
  cannot go), and before any run where a run is the worse move (`shellFirst`, any time of day, with or without a blade):
  no blade carried with an archer or a witch in sight within 16 and a hit in the last 3 s, at night at any health
  (Track M12's bare night) and by day under `FLY_SHOOTER_HEALTH` (14); and the food at 6 or under (no sprint) below
  `fleeHealth` with a melee mob within 6 (they keep up with a walk). The elytra flee still comes first where it can go.
  The dodge asks too (a dodge is a run across the line of fire): before, it never sealed while dodging.
- **Inside: the watch.** `shellWatch`: a live hostile within `SHELL_WATCH` (16, level) and 8 up or down, or within
  `SHELL_WATCH_SHOOTER` (24) when it hurts from afar (an archer, a witch, a blaze: `RANGED_TYPES`) or targets the bot.
  A hit in the last 1.5 s through a cell that came open (a blast, a block a mob stood in) with a
  hostile in the watch builds the shell again (`SHELL_REPAIRS`, 2 at most; not a dig-in). Track M15: it eats only a
  bite that keeps every point (`waitBite`, docs/dev/survival.md "A bite while waiting"), keeps one food for the way home
  (`SHELL_KEEP_FOOD`), and starts no bite in the step that opens the shell (a bite fetched into the hand as the first
  dig began made the dig time out). With only the kept food left and the food under 18 nothing heals in there
  (`canHeal`).
- **The body is the shell's.** Track M15: every step of the flight (the run, the dodge) and of the shell (walling in,
  the stay, the take-down) holds the body and the hand as a trip does (`survivalHolds`, read by the mend watcher's
  `taken` and `handFree`): no hold of a Mending piece starts, one under way ends, its walk to orbs stops. On the Realm
  the watcher held the elytra between the take-down's digs (4 timed out, one ran with the elytra in the hand) and its
  walk to orbs took the body out of a dug-in shell through its side.
- **Out** (`shellExit`): with the watch clear for `SHELL_CLEAR_MS` (2 s): at once when a player is within 16 (someone
  came and the mobs are dead: the rescue), else once the health is at the carry-on mark (`fleeHealth` + `FLEE_RECOVER`,
  14 by default), else at once when nothing would heal it in there (no food to eat and the food under 18: no
  regeneration). With a hostile in the watch: never below the mark; at the mark after `SHELL_HOLD_MAX_MS` (10 min) the
  side away from it opens and the rest stays up. Never by the clock: the night shell of Track M12 stayed shut until day
  (`NIGHT_SEAL_MAX_MS`), and a player who killed the mobs round it found it waiting there.
- **Only its own blocks (Track RF33).** The shell keeps each cell it placed with the block it put there, the body's feet
  cell and the dimension (`Shell.placed`, `feet`, `dim`). The doorway and the take-down dig a cell only while that block
  still stands in it (`shellOwns`; dirt grown to grass still counts); a side with any other block in it is never the one
  opened (`openSide`'s `canOpen`). The body in another dimension, or more than `SHELL_STRAY` (6) blocks from the feet cell
  (a teleport, a portal, a respawn), leaves the shell behind: checked every tick (`shellGuard`), the episode ends, the
  record is dropped and nothing of it is dug (`left my shell behind (in another dimension now): its blocks stay there`).
  Realm check 33: a shell sealed in the Nether opened 14 s after a teleport home and dug the barrel beside the body
  there. The same rule holds for every other "undo what I placed": the scaffold record and the builder's scaffold (by
  dimension, a throwaway kind only; a build resumed in another dimension is refused), the night, smelt and archers'
  shells (by name and dimension), the crafting tables left standing (by dimension) and the pen's step block (by name, the
  body by it).
- **The take-down.** Out with the watch clear, the cells the shell placed (every try's, a dig-in's roof, the supports,
  a doorway whose dig failed; not the column under the feet) that still hold a shell block are dug nearest first, each
  with `requireHarvest` (no stone broken by hand for nothing: cobblestone with no pickaxe stays), and stopped as soon as
  a hostile is in the watch or the health drops (`TAKEDOWN_HURT`, 0.5); the drops are picked up within 3 (`collectShell`,
  the shell's kinds only). The doorway (the side or a dig-in's roof) is dug whatever the tool. Phase `unseal` between the
  doorway and the end (the harness counts the bot out from there). Track M14: the drops of every block dug out, the
  doorway's too, are collected, and the count waits up to `SHELL_PICKUP_WAIT_TICKS` (30) for them (a pickup comes a
  moment after its dig: on the Realm `0 block(s) picked up` was said and the doorway's block came 1 s later). Track M15:
  a dig that failed for a moment (`timeout`, the digger busy) is tried again after a bite under way has ended,
  `TAKEDOWN_TRIES` (3) in all, before its block counts as left (`no_tool`, out of reach: once); what stands is read from
  the world after, and the line names why: `(a zombie 9 blocks off came)`, `(I was hurt)`, `(no tool of mine digs them
  up)`, `(a dig failed 3 times)`, `(the ground under my feet)`. On the Realm a timed-out doorway dig was never tried
  again and the line said `0 left` with it standing; a dug-in shell's roof stayed; `no tool of mine digs them up` was
  said with a pickaxe carried.
- **Lines.** One line to the game (quiet, the `danger` topic) when the shell is up: `walled myself in at health 7 of 20
  (too hungry to outrun them; a zombie 2 blocks off and 3 more): I come out once they are gone`; one when it is out: why,
  how long, the health before and after, the blocks: `out of my shell after 41 s: the mobs are gone and a player is here;
  health 7 -> 9 of 20; picked up 10 blocks` (`picked up 8 blocks, left 2 standing (a zombie 9 blocks off came)`, `left its 8
  blocks standing (no tool of mine digs them up)`, `picked up 9 blocks, left 1 standing (a dig failed 3 times)`, `a zombie 2 blocks off still about after 10 min 0 s, with the health to carry
  on; ...; the rest of the shell stays up`). Status: `walled in, waiting for the mobs to go (a witch 9 blocks off)`,
  `walled in, healing to health 14 before I come out`, `taking my shell down`.
- **A shell that did not go up is none.** A dig-in whose digging stopped (a dig timed out, the body left the hole) is
  tried once more like an open surface shell, then the episode ends and the other floors act; a hole dug to its depth
  with its roof open stays (only a shot from straight over it reaches in). Track M14: a surface shell too. After its
  builds (`SEAL_TRIES`) the wall cells round the feet and the head are read from the world (`shellGaps`): one still
  open (no block with a box half a cell high or more: air, a plant, a carpet) ends the episode with `floor: the shell did
  not close (2 of 8 wall cell(s) open: 168 78 -298 rejected, ...)` and nothing said in game; the other floors act (the
  run, the elytra flee, the fight). Only the roof may stay open (what comes over the walls: a spider, an arrow from high
  up), and the walled-in line says `, the roof open`. Before, the line was said whatever stayed open: on the Realm with 9
  of 11 cells open, and the bot stood 71 s in the open.
- **Building it** (Track M14, `seal()`). A cell the placer refuses as `occupied` that holds a wild plant with no box
  (`wildPlant`: a flower, leaf litter, a bush, a sapling, short dry grass; never a torch, a rail, a crop) is dug by hand
  and placed again (on the Realm's grass two ring cells and the two supports under a step down held one; the cells over
  them then had nothing to place against). A cell with no face (`no_face`: what was planned as its face stayed open) gets
  a support found then (`supportPath`: the shortest line of free cells, at most 3, round the body's column from one with a
  face in the world, never through a cell that would not take a block). A cell the server refused or did not answer for
  (`rejected`, `timeout`: a mob standing in it) is tried again `SEAL_RETRY_TICKS` (4) later, while the reflex pushes the
  mob. The open cells' line names what stands in a cell (`occupied (oak_slab)`). While the shell's blocks are placed or
  dug the reflex strikes with the hand as it is (no swap to the blade: `building`).
- **Measured** (bds-gaunt, `gaunt-mobs` MOBS_RESCUE: the mobs round a shell removed, killed by iron golems, or removed
  with a player brought beside it). Before, every shell opened at full health whatever happened round it: 38 to 62 s
  after the last of four zombies was gone, and a bare night shell still shut 125 s after a player had cleared the
  skeletons and the witch. After: 2.6 to 4.4 s after the mobs with a player there, 12 to 20 s without one from 7 health
  (the health to 14; 34 to 70 s from 1), the blocks picked up with a pickaxe; with cobblestone and no pickaxe the
  doorway by hand adds about 20 s. A stone-kit dig-in under four skeletons and a witch: 3 deaths of 3 before, 0 after.
  The numbers: decision 0079 "Measured: Track M13". Track M14 (`zombie-4`, health 7, food 6, poppies in the ring cells,
  or the ground one lower on two sides with poppies in the cells and the supports): before, all 8 wall cells open in 8
  of 8 shells and `walled myself in` said in each (one bot hit to 1 health inside); after, 0 open in 8 of 8, up in 4.4
  to 4.6 s (1.5 s on clear ground), 0 deaths; decision 0079 "Measured: Track M14".

- **The dig-in falls in**: a body standing on the edge of the first dug cell never fell in while the centring sneaked (a
  sneaking body does not walk off an edge). The centring walks (no sneak) when it is to fall into the hole, it tries 3 times,
  and the next digs take the cell under the feet where they are; a body that left the hole ends the dig-in
  (`the body left the hole`).
- **The surface shell closes**: the roof cell over the head touches the head ring only at its edges, so there is no face to
  place it against (8 placed and the roof open in every run before the fix, one of them 24 damage inside). In the open a
  support block goes first on the head ring block of the side facing the nearest mob, then the roof (10 blocks on open
  ground, 9 under a ceiling). The body is put on its cell's middle before the shell (a body 0.4 off the middle overlaps the
  next cell, whose block then will not go in), the cells still open get a second pass after another centring, and a shell
  left open is built again once from where the body is (`floor: the shell is open (...), building it again`).
- **Under 3 shooters or more** (archers or a witch, in sight within 16) with the shell possible, critical (the seal) comes at
  14 health with a hit in the last 3 s instead of 8: 10 blocks take about 2 s, and runs sealed at 7, 3 and 2 health before.
  Only with `sealIn` on: with it off nothing changes.
- **The bare night** (Track M12, now a case of `shellFirst`): at night (time of day 12 000 to 23 000), with no sword or
  axe carried, an archer or a witch in sight within 16 and the shell possible, a hit in the last 3 s is critical at any
  health: the shell goes up at the first hit instead of after a run has failed. A bare hand does not end what shoots it, a
  run does not get out of a witch's reach for long (she follows), and she throws only at what she sees. It opens by the
  watch like any shell (a witch within 24 keeps it shut). Line: `floor: seal in (health 14.0 while running, shot at night
  with no sword)` (or `floor: seal in (health 14.0, witch at 9.6; shot at night with no sword)` before any run).

#### The witch, by kit

With a blade (`firstTarget` in tasks/pve.ts, passed to targeting) a witch within 12 in the line of sight is the first target
(score -500, before an archer or a melee mob in place) while the bot has 8 health or more; at any health when she is within
8 (her throw range: a run does not get out of it before her next throw, and three deaths ran from her at 6 to 7 blocks with
her one hit from dead) or within 2 s of her throw (a splash potion first seen within 2.5 of her; her next throw is 61 ticks
off). With the reflex on the way to her need not be clear of melee mobs (they are struck in passing, decision 0079 decision
18); with it off, only while no other melee mob stands within 2 of the line to her beyond 3 blocks from the bot. She is
looked for 10 up or down (`FIRST_MAX_DY`, other mobs 6), and an `unreachable` note on her is tried again after 3 s
(`FIRST_RETRY_MS`). The flight does not start for her then; guard fights her with the approach even when it defends in place
(low health: an in-place fight, reach 5 and no walk, stood 6 from her and never struck), and a fight with her that ended out
of range does not leave her ignored for 10 s (she stood at 6 for 5 s throwing; a path verdict still holds). She dies in 1.7 s
to a netherite sword and throws once in 3 s, so the throw it takes is cheaper than the run (her throws reach across the run,
and the poison keeps on). With no blade: the dodge (below) when it is on, else the flight below 14 health. The work fight on
her with guard off: "Fighting for a job at work".

#### Drops after a fight

Guard walks to the drops only when no other live hostile is within 16 (the killed one left out: it is listed through its
death animation). The collect walk took up to 10 s next to a witch at 4.5 and a spider at 2 with no fight (a live-kit
`mixed-8` death).

#### The potion side step

With `mobReflex` (`potionStep` in tasks/pve.ts, `potionSideStep` in dodge.ts): a splash or lingering potion within 12 whose
level motion (from its position the tick before: the client does not keep a projectile's velocity up) points at the bot gets
a sprint at right angles to it for 12 ticks at most, on safe cells only, the side away from a melee mob within 6. It runs on
the ground, with no walk and no process but guard (a guard fight's steering is overridden for the 12 ticks and takes over
after), and not while guard fights a witch (decision 0079 decision 19). Log `reflex: side step from a potion (7.3 away)`;
`reflex.potionSteps` in the PvE status, metric `pve.reflex.potionSteps`. Why: with the reflex killing the melee mobs where
they stand the bot stood still while she threw (her poison landed in 9 of 13 live-kit `mixed-8` runs against 6 of 15 with
the reflex off). A 12-tick step is 3.4 blocks, inside a splash's 4, so the step alone does not take the body out of it.

#### The dodge

`skills/combat/dodge.ts`, setting `mobDodge`, off. With no blade, no melee mob within 6 and an archer (skeleton, stray,
bogged, parched, pillager) or a witch within 16 in the line of sight, the flight's first phase is the dodge: the body sprints
across the line of fire (the sum of the ways away from each shooter, the near ones weighing most, turned 90 degrees),
drifting out to 10 to 18 from an archer and 13 to 20 from a witch (mostly out inside 6 or with a witch inside 13), and turns
round at most every 60 ticks and only with nothing in the air towards it (a turn is when the arrows hit). Each tick the next
2.4 blocks of the heading (samples at 0.8, 1.6 and 2.4) must be ground the body walks onto (`groundAt`, Track M16): the same
level, a step down whose drops, summed along the way, are a fall that does not hurt (fall/damage.ts `fallDamage`, 3 blocks),
or a block up with room over it and over the cell it is jumped from (the dodge holds jump while such a block is within 1.6);
no liquid, nothing that hurts, no cell not known: else the other way, else straight out, else along the edge, else the
refuge (below), else the ordinary flight. A hillside is crossed that way: before Track M16 only cells on the body's own level
counted, so across a slope of 1 in 2 there were none and the dodge ran straight out along it to the slope's side edge. The
edge margin (`EDGE_MARGIN` 2.5, `pushSafe`): on each shooter's push line (from the shooter through the bot: the way its
arrow knocks the body) and on the line out, the ground is followed out to 2.5 blocks (a sample every half block): a wall 2
high stops the push (safe), a block 1 high carries the body on (a knock is a hop), and the drops crossed, summed, with
`PUSH_LIFT` (1 block, the hop) on top, must be a fall that does not hurt: 2 blocks of steps at most (a slope of 1 in 2 or
1 in 1 is no edge; steps of 2, or a drop of 3, are: on bds-gaunt a push off a 3-block drop cost 1 health). When one line
is not safe, the dodge drifts back in, away from those edges, and takes no heading with any part along such a line (the
other way, straight out or along the edge, each only when it closes in on none of them). A heading that runs with a
shooter's push line (within 60 degrees of it) keeps the margin from `RUN_CARRY` (1 block) on along it, not only from where
the body is: hit while it sprints that way, the run's own speed adds to the push (on bds-gaunt a body running out along a
ledge to the margin was put 5.6 blocks on, over the end).

The refuge (`refuge`, Track M16): when none of them is safe (a ledge 1 wide with the shooter at its end and the end behind),
or when a shooter's own push line goes over an edge and the way in is no ground (a ledge 1 wide with the shooter to its
side: every heading along the ledge keeps the edge on the push line), the dodge searches, over the same ground
(`REFUGE_STEPS` 12 at most, 600 cells), and takes the first of:

1. the nearest cell where every shooter's push line keeps the margin and the dodge can go on (a way across the nearest
   shooter's line, either side, is ground it walks) or no shooter sees it (a full block on the line from its eye to the
   body's head and chest); one out of sight at most `COVER_EXTRA` 4 steps farther than the nearest is taken instead;
2. "leave the ledge when it is the only place left": the nearest drop off the ledge onto such a cell whose damage
   (fall/damage.ts, the worn armour's factor) the fall policy's own budget pays: `afterBlock`, what it gives once no
   hostile is near (health and absorption above `fallMargin`), less its reserve for a hostile near
   (`HOSTILE_FALL_RESERVE` 7: one more hit after the landing still leaves the margin; tasks/pve.ts `dodgeLeave`). At
   full health with the default margin of 8 that is 5, an 8-block drop bare. The cap `hostileFallHp` is not applied
   here: the drop takes the body out of the shooter's line, which staying cannot. Long falls off: none;
3. the nearest cell that keeps the margin alone: the body is held there, in the line of fire.

Already at the chosen cell with no heading, or nothing found: the ordinary flight. Log `flee: dodge: no way across here
that an arrow cannot push me off; to safer ground` and, for a drop, `flee: dodge: no place on this ledge out of the line of
fire; dropping off it (health 20.0)`, each once a dodge. On a ledge 1 wide that is a dead end with the archer at its end,
holding the body at the margin (the third, which is also Track M12's dropped straight-in form) took 22 to 28 from arrows in
40 s and died in 1 run of 4; pushed off the end at once (the code before) it took 6 and lived: so the drop comes first
there. A shooter the bot's map shows no line to but that hit
the bot within `DODGE_HIT_MS` (3 s, tasks/pve.ts `dodgeShooters`) is dodged too: on the hillside the ground between hid a
skeleton from the bot's eye while its arrows pushed the body off the slope's side. An arrow moves a bare body 1.5 to 2.1 blocks along its
line in the next 20 ticks, standing or sprinting, from 6 to 14 out (`gaunt-probe` `knock`, 13 hits, median 1.7; the live
armour 0.7 to 1.1); 2.5 is the most plus the body's half width. It was 1.3 blocks, looked at on the line out only and at
its end only: an arrow put a body standing 1 from an 8-block edge over it. It bites food right after a shot when hungry.
It ends when no shooter has a line (`out of the line of fire`) or after 60 s. It ships off because it is steered by hand on the bot's own map ("Dodging on real
ground").

#### Counts and log lines

`pve.taken.<type>` (hits taken by the attacker's type), `pve.floor.<floor>` (backoff, eat, fly, seal); the PvE status has
`taken: { zombie: 3, skeleton: 1 }`. One `[pve]` line per decision.

## Fighting for a job at work

With guard off (the default) the reflex strikes only what comes within reach and the flee starts below `fleeHealth`; these
rules cover what shoots at a job at work, a witch the fight could not finish, and a creeper under a pillar. The scenes are
in `test/e2e/early-mine.test.ts` (the flat world, the early kit: stone sword, pickaxe and axe, no armour, guard off,
`!mine iron_ore 24` in an open patch, difficulty normal).

### Shooters at the work

Setting `workGuard`, on by default; decision 0119 and its addendum. With guard off nothing fought an archer or a witch while
a job worked. For a witch it was worse: the flee leaves a witch the bot "fights first" (`firstTarget`: a blade, her within
12, the health, a line on her) alone, a rule written for guard on, so with guard off she was neither fought nor run from.

**The rule (`PveController.workThreat`, guard's own fight).** With `workGuard` on, guard off and a job at work (a user
process other than `kill`, `goto`, `come` or `follow`; not under `!pause`; a blade in the hotbar), guard's fight (priority
60, with its approach, the reflex striking as before) takes:

- a witch the bot fights first by `firstTarget` (within 10 blocks of height), before anything else;
- else, at `WORK_ARCHER_HEALTH` 14 or more, the nearest archer (skeleton, stray, bogged, parched, pillager: "One archer
  list") within `WORK_ARCHER_RANGE` 16 and 6 of height, with a line on the bot, that aims at it or hit it in the last 10 s,
  **while it is the only archer within that range** (`WORK_ARCHERS_MAX` 1; counted seen or not, aiming or not). A fight for
  the work on an archer ends when a second one comes within the range
  (`guard: 2 archers within 16: the fight for the work on skeleton #12 ends (workGuard)`).

Mobs guard ignores stay ignored; a fight for the work does not walk home after it
(`guard: skeleton #12 12.0 off shooting at the work (workGuard), fighting`). Nothing else changes: the flee's triggers, the
duel rule (`canDuel` still answers no with guard off, so below `fleeHealth` the flight on foot comes as before), the reflex,
melee mobs and creepers.

Why the lone archer: with every aiming archer fought, the first of two skeletons died every time, but its 7 to 10 s of
approach and fight cost about 8 health while the second shot. Counting only the archers that aimed and were in sight changed
little (the second was not yet aiming, or not in sight from the hole the mine had dug, when the first fight began); counting
those in sight, aiming or not, with the health bar, still let a fight begin in 3 of 5 (a second archer on real ground comes
into range after the first). Hence the count of every archer in range, the health bar for an archer fight, and the end of the
fight when a second comes. For any world: against a witch or one archer the fight is the answer (a witch throws every 61
ticks; a stone sword kills her in 5 strikes and a skeleton in 4, for 0 to 5 damage, against about 25 a minute of work under
fire); against two archers a stone-sword fight with no armour is not better than the work and its flee, so the rule leaves
them to the flee or to `workArchers`. The numbers: decision 0119 "Measured: the shooters at the work".

### A witch held for the work

Decision 0126. A fight on a witch ended 3 s after it began with her alive, guard ignored her 30 s, and the job walked off
exploring with her following and throwing (13 damage, on the Realm with the live kit). Why: a scene had filled iron ore into
the cell the bot stood in; every walk had no node to start from (`no standable node`) until the server pushed the body out
(about 12 s there; on a flat test server never); the fight's approach failed `unreachable` at once (one try), the fight's end
(`targeting.afterFight`) put her on the ignore list for `PATH_IGNORE_MS` 30 s, nothing else in guard looked at her, and with
every ore of the patch unreachable from inside the block the job explored. Two rules, for everyone:

- **The body inside a block is dug out** before a goto counts a failure (`Navigator.digInside`, the dig way's rules: natural
  terrain only, at most 2 blocks a goto; [../pathfinding.md](../pathfinding.md) "The body inside a block (Track M11)"). The
  fight's approach, the job's walks and the fire escape all start from the freed cell.
- **A witch fought for the work and not killed is held** (`PveController.workWitch`): she is not ignored after the fight; she
  is fought again `WORK_WITCH_REFIGHT_MS` (1 s) after a fight on her ended; between fights guard holds the job still
  (`guard: holds the work: witch #12 9.1 off was fought and is not dead (workGuard)`, the panel's behaviour
  `holding the work: witch fought and not dead`), so the job cannot walk off while she is within 16. The hold ends when she
  is dead, gone, 16 or more off and not aiming at the bot, 60 s after the first fight (`WORK_WITCH_HOLD_MS`), after
  `WORK_WITCH_UNREACHABLE_MAX` 2 fights in a row that ended `unreachable` (she stands where no fight gets to, on a pillar or
  over a gap: standing still in her throw range is worse than the work going on, and the fight's 30 s ignore applies as
  before), or when no job is at work
  (`guard: the hold on witch #12 ends: ... (workGuard, 2 fight(s), 7.0 s)`). `firstTarget`'s health rule and the flee decide
  as before (a fight below the health bar is not begun again; the flee runs below `fleeHealth`).

The hold is proven by unit tests only (`skills/work-guard.test.ts`: the refight, the ignore passed over, the work held, each
end, the health rule); in the replica (`early-mine.test.ts` `witchlive`) every fight killed her. The numbers: decision 0126
"Measured: the witch held".

### A creeper under the feet

Setting `creeperRise`, off; decision 0119. A creeper cannot climb. A bot that has built up (a pillar to an ore in a cliff,
the top of a shaft) and digs its way back down comes down onto one that waits at the foot: the fuse lights at about 3 blocks
(feet to feet), with the body 2 to 3 blocks over it. On a fresh world one such blast took the bot from 20 to 0 (the walk dug
its pillar of 9 down with the creeper and a zombie at its foot; the reflex struck the zombie first).

**The rule** (`tasks/creeper-rise.ts`, a process at the flee's priority, added after it so a tie is its): while the fuse of
a live creeper at least 2 blocks under the feet (`RISE_BELOW`) and within 3 level (`RISE_SIDE`) burns, with 2 throwaway
blocks and the two cells over the head free, the body goes 2 blocks up by the navigator's own pillar move (place moves only,
about 26 ticks) and stands until that creeper is gone or 3 s (`RISE_HOLD_MS`); then the job's walk plans again. The blast
then comes 4 to 5 under the feet, but its push throws the body off a one-wide top in most runs (a fall that costs 2 to 4).
It removes the near-fatal blast and costs about 6 a run where the strikes usually cost less: it ships off. Not for a creeper
beside the body on the same level (a body that goes up 2 next to it stays in its blast: that is the flee's back-off,
`creeperReach`). The numbers: decision 0119 "Measured: a creeper under the feet".

### One archer list

Decision 0120. Four lists said which mobs shoot and did not agree (`ARCHER_TYPES`, `RANGED_TYPES`, pve's `DUEL_ARCHERS`
without the parched and `FLEE_RANGED` without parched, breeze or shulker and with an `evoker`, the hold's `SHOOTERS` in
`mend-threat.ts` with `evoker` too), so no pve rule treated the parched, the desert's skeleton, as an archer. Bedrock has no
`evoker` id: its evoker is `evocation_illager` (the game's own list of entity ids, `available_entity_identifiers` at login,
138 ids on BDS 1.26.60).

One list of archers and one of the other shooters, both in hostiles.ts, read by every rule:

| List | What | Read by |
|---|---|---|
| `ARCHER_TYPES` | skeleton, stray, bogged, parched, pillager | `isArcher` (the fight's sprint in, the cover below 10); pve's `DUEL_ARCHERS` is this set (the duel, the flee's shooter scan, the dodge, `workGuard`, `workArchers`) |
| `SHOOTER_TYPES` | witch, blaze, ghast, breeze, shulker, evocation_illager, drowned | the hold's `SHOOTERS` (without the drowned: an archer there only with a trident, by `isArcher`) |
| `RANGED_TYPES` | the two together | pve's `FLEE_RANGED` is this set (no recovery flight from a ranged mob; the low-health flee's exceptions) |

By type only, on purpose: a drowned with a trident is an archer for the fight's sprint in (`isArcher` reads the held item)
and a melee mob for the duel, the work fight and the shooter memory (those were measured on skeletons and pillagers, and a
drowned walks in and strikes as well as it throws). A guard test (`test/unit/skills/archer-lists.test.ts`) holds the lists
against each other, every id against the game's list in the login fixture, and the source against a copy of an archer id
anywhere but hostiles.ts and the test mob tables. The parched scene: decision 0120 "Measured: the parched".

### Two archers at the work

Setting `workArchers`, off; decision 0120. `workGuard` takes one archer; two or more were left to the job and the flee, and
the flee's runs end 16 from them, inside their range, so the next arrow started the next run (two skeletons 10 and 12 off a
mine in the open: 41 to 44 damage in 2 minutes, the lowest health 2 or 3, 16 to 23 flights, the job stopped at health 8).

**The rule (`tasks/work-archers.ts`, `ArchersProcess`).** A process at the flee's priority, added after the flee and the
rise (a tie is its: walled in, no flight runs out of the shell). With the setting on and guard off, it starts when:

- a job is at work (`PveController.workJob`: `workGuard`'s test, a user job other than `kill`, `goto`, `come`, `follow`, not
  under `!pause`);
- two archers or more (`ARCHERS_MIN`) are within 16 (`ARCHERS_RANGE`) and 6 of height, seen or not, and one of them shoots
  (it aims at the bot with a line on its eye, or hit it in the last 10 s: `PveController.archersSeen`);
- none is within 4 level (`ARCHERS_REACH`: the reflex strikes it), no melee mob is within 6 and no creeper within 8 (the
  flee's and the reflex's cases);
- the body is on the ground where a shell can go up (`canSealHere`: blocks for it, or ground to dig in).

Then the body stands and walls itself in with the night shell's own wall (`skills/survival/seal.ts`: the 9 cells round the
feet and the head and the one over it with throwaway blocks, the side facing the nearest archer first; a hole dug down in
dirt where there are too few blocks); a shell left open is built once more, then kept as it is. In the shell it eats
whenever the food is under 20 (the health comes back only at 18 or more), and waits until fewer than two archers are within
16 and the health is full (`HOLD_HEALTH` 20) for 3 s (`CLEAR_MS`: a skeleton forgets a target it cannot see after about 3
s); then it digs open the side away from them (`openSide`; a dug-in shell through its roof) and the job goes on. One archer
left is `workGuard`'s fight, from full health. A job that has waited 60 s in all (`WAIT_MS`) walled in is stopped, with
`N archers still within 16 after S s`; the shell stays shut. At most one shell every 5 s (`RETRY_MS`). Hit in the shell (the
health 2 under the best it had there, `SHELL_HIT`: an open cell the archers shoot through, a blast) it ends at once and
leaves the body to the flee and the job for 30 s (`SHELL_HIT_RETRY_MS`): the shell does not hold a body under fire, and the
flee cannot take it from a process of its own priority. No measured run was hit in a shell; every hit came in `workGuard`'s
fight on the last archer.

Log lines `archers: 2 archers within 16 shooting at the work (nearest 12.0, health 20.0): walling in`,
`archers: walled in (10 placed), health 20.0`, `archers: 1 archer(s) within 16, health 20.0: opening the shell`,
`archers: hit in the shell (health 20.0 -> 16.0): out of it`; status `archers: walled in from archers, eating and waiting`.

Why it works: a skeleton that loses its line on the bot walks up to it, and at the wall it is in the reflex's reach. In
`early-mine.test.ts` (`archers`, `door`; the ways not taken in [../early-game.md](../early-game.md) "Two archers at the
work (Track E13)"): the damage a run 0 to 9 against 41 to 44, the lowest health 11 to 20 against 2 or 3, the job done in 9
of 10 against none.

## The Realm harness: `!test mobs`

`skills/test/mobs.ts`, decision 0079 decisions 8 and 25. `!test mobs <set> [n] [<seconds>s] [force] [bare]` (testMode on,
cheats on, the bot op'd; the words after the set in any order): at least 150 blocks from home (`MOBS_MIN_HOME`), n runs
(default 1, at most `MOBS_MAX_RUNS` 20) of the set summoned round the bot (on a ring 7 blocks out, a flying one 10 up) under
one name tag (`m1t<hex>`), each run until the mobs are dead, the bot dies or the time is up (`MOBS_SECONDS` 60, 10 to
`MOBS_MAX_SECONDS` 300), then `/kill @e[name=<tag>]` (its own mobs only, also on `!test stop`). Sets: each mob alone
(`zombie`, `husk`, `baby`, `drowned`, `zvillager`, `skeleton`, `stray`, `creeper`, `spider`, `cavespider`, `phantom`,
`witch`, `pillager`, `slime`, `enderman`), `zombie4`, `skeleton4`, `creeper4`, `spider4`, `phantom4`, `mixed4`, `mixed8`. A
good run prints (bds-pve, bare-handed, `test/e2e/pve-testmobs.test.ts`):

```
test mobs zombie4: 2 runs of 4 mobs (30 s each) from <x y z>, keepInventory on, mobGriefing off, ground flat (16/16 level), name tag m1tf745ad
test mobs zombie4 run 1/2: alive, damage 0 (lowest 20), hits none, cleared in 28.7 s, reflex 88, floors none
test mobs zombie4 run 2/2: alive, damage 0 (lowest 20), hits none, 1 left after 30.2 s, reflex 89, floors none
test mobs zombie4: 2/2 runs, 0 deaths, cleared 1/2, damage 0/0 (mean 0), clear median 28.7 s, reflex 177, floors none
```

A bad one says `DIED` in a run line and `1 death` in the summary; the JSONL file in `tests/` has one line per run (the hits
by type, the floors, the reflex strikes, the lowest health). The hits and floors of a run are the difference of copies of
the PvE counters at its start and its end (decision 0079 decision 29: reading the live counter objects made every run say
`hits none` and `floors none`; records written before carry neither). A mob out of sight is not counted as cleared until the
server confirms it is gone (`cleared in ... (the server has none)`; a flight of 96 blocks takes the bot out of view of its
mobs).

### The Realm checks

Before the first run the series asks the server for two game rules (`/gamerule keepinventory`, `/gamerule mobgriefing`;
the bot is op there) and looks at the ground of the ring (`RING_POINTS` 16 points 7 out), and says all three in its first
line: `test mobs zombie4: 2 runs of 4 mobs (30 s each) from <x y z>, keepInventory on, mobGriefing off, ground flat (16/16
level), name tag m1t...`. It refuses (`preflightRefusal`):

- keepInventory off or unanswered: `test mobs: keepInventory is off: a death would drop the kit; not running`;
- a set with a creeper while mobGriefing is on (or unread) unless the command ends in `force` (its blast digs the owner's
  ground);
- a ring that is mostly not standable or a slope:
  `test mobs: the ring 7 blocks round the bot is a slope (its mobs would go downhill): a slope (5/16 level, 9 on other
  levels); find flat open ground` (a mob summoned into a wall suffocates, one over a drop falls, one in water swims: the run
  would measure the place, not the bot). Fewer than half the points level (`RING_MIN_SHARE`) is refused.

Ground words: `flat` (16 of 16 points level), `mostly flat` (8 or more), `a slope` (most points standable within 8 levels
but fewer than 8 level), `rough`, `unknown`. The driver must put the bot back on the flat cell before every set: a set's
fight and the drops take it a few blocks off, and the next set is refused as a slope. "Cleared" is not comparable at night
(guard may go after a wild mob while the reflex kills the set in place).

### `bare`

`skills/test/bare.ts`, decision 0079 decisions 28 and 30. With the word `bare` the series is fought with no blade (a sword or
an axe) in the hotbar, so the floors meant for a bot without one run on a world where the kit carries a sword: the elytra
flee comes first at every flee trigger (with a blade it comes only from 6 health down), and the dodge may step (with
`mobDodge` on).

- **Stow**: before the first run every blade in hotbar slots 0..8 moves into a free main-inventory slot, one whole-stack move
  each through the survival kit's inventory screen (`SurvivalKit.moveSlot`, the containers' predicted `place` move). Nothing
  is destroyed or given: the item keeps its enchantments and wear. With no free slot left the blade exchanges places with a
  main-inventory stack the fight would not take as a weapon (`weaponScore` 0: a block first, then food, then the rest; never a
  pickaxe, shovel, hoe, trident, mace or another blade), one `swap` stack request (`SurvivalKit.swapSlots`, the request the
  survival kit already used to bring a box into a full hotbar), so `bare` needs no free slot: the first line says
  `netherite_sword 0 <-> 13 (cobblestone)`. Only when every main-inventory stack is a weapon is the series refused
  (`test mobs: bare needs 1 inventory slot free or holding something that is no weapon ...; make room first`), and then
  nothing moves. The exchanged stack sits in the blade's hotbar slot for the series; the restore swaps it back.
- **Hold**: until the series ends the hotbar puller (`HotbarPuller.hold`) passes blades over. It is the one road from the
  main inventory into the hotbar for the fight's weapon pull, the Digger's axe pull and a breeding pull; without the hold the
  first fight would bring the sword straight back. Selecting a weapon only looks at the hotbar, so it finds none.
- **Keep**: after each run's restore a blade that came into the hotbar since (a `/give` of the kit lands in the first free
  slot, a pickup) moves out too.
- **Restore**: however the series ends (finished, `!test stop`, a death, an error) each blade goes back to the hotbar slot it
  came from, after a death's recovery and once a flight in the air has come down (the inventory screen is not opened in the
  air). A slot taken meanwhile exchanges with the blade (the same `swap` request): the occupant goes into the slot the blade
  comes from, whole, and nothing needs a free slot
  (`netherite_sword back in slot 8 (exchanged with gunpowder, now in slot 10)`). A slot is taken that way as a rule, not by
  chance: a kit that fights mobs picks up their drops, and the server puts a pickup on the first stack it fits on, else in
  the first empty slot, the hotbar first; the bot does not choose that slot, and keeping the slot filled with a placeholder
  would cost a stack and still fail for a drop of the placeholder's kind, so the exchange at the end is the answer. A blade a
  pull moved meanwhile is looked for by its name in the main inventory, then in the hotbar, and exchanged into its own slot
  from there. The hold ends in any case. keepInventory is required for every series, so a death keeps the slots.

What is not a blade still counts for the fight: a pickaxe, shovel, hoe, trident or mace in the hotbar is still the weapon the
fight selects (better than a fist), only not one for the guard's `hasBlade()`. The offhand is not looked at. The first line
says `bare (netherite_sword 0 -> 10)` (and `fleeFly is off` when it is), each run line ends `, bare`, the summary
`, bare: netherite_sword 0 -> 10; netherite_sword back in slot 0`; the records gain `bare`, `stowed` (and `bladeInHotbar`
when a blade could not be moved out before a run), the summary `bare`, `stowed`, `restored`. A series without the word moves
nothing. The e2e cases: decision 0079 "Measured: `bare`".

### The gauntlet

`test/e2e/gaunt-mobs.test.ts`. 33 cells a kit, each a fresh spot of flat grass, the bot at full health and food with the kit,
guard on (radius 16, as on the Realm), the home point on the spot, the mobs summoned on a ring 7 out, 60 s: each mob alone,
2 and 4 of a kind, `witch-2`, `mixed-4`, `mixed-8` (zombie, skeleton, creeper, spider, phantom, baby zombie, witch, husk;
`mixed-4` and the `act-` cells the first 4), `act-<activity>` (a mixed 4 during a goto, a mining job, eating, just after a
landing) and `seal-5` (4 skeletons and a witch). Kits: `bare` (no weapon, no armour, 8 bread) on bds-gaunt; `live` (the
netherite set, a netherite sword, a shield, 16 cooked beef, 32 cobblestone) and `kb2` (the same with Knockback II) on
bds-pve; `blocks` (bare with 32 cobblestone, the seal-in's cell). More kits for an early game (`MOBS_KITS`) are in the cases
below.

Options: `MOBS_REPEAT` (n runs a cell), `MOBS_AB=<setting>` (every run once with the setting off and once on, alternating),
`MOBS_AB_RULE=<rule>` (the same for a `PveController.rules` switch), `MOBS_SET=a=true,b=false`, `MOBS_ROW` (one JSON line a
run), `MOBS_TRACE_ALL`, `MOBS_ELYTRA=1` (each kit carries an elytra and 64 rockets), `MOBS_HARD=1` (hard difficulty, the
crowds only). The variance between runs of one cell is large: the bars are judged on repeats of the cells that kill
(`mixed-8`, the witch and archer cells), not on one run a cell. The tables: decision 0079 "Measured: the gauntlet, rounds 1
and 2" and the later "Measured" parts.

## Judging the reflex on real ground

Decision 0079 decisions 17 to 27. The reflex was judged on 30 runs a side of `mixed-8` for the live kit and for bare hands
with `mobDodge` on, the whole gauntlet 3 times each way, idle nights, the dodge on built ground (bds-pve and bds-gaunt, BDS
1.26.60, normal difficulty), and the sets on the Realm. What it showed, for any world:

- What cost the reflex was the witch: with the melee mobs dying in place the bot stood still at home and her potions landed.
  The potion side step did not change it (a 12-tick step is 3.4 blocks, inside a splash's 4). With the reflex on, the way to
  her need not be clear (decision 18): she is fought first, throws far fewer potions, and the live kit's damage falls below
  the reflex-off side; the potion step then has nothing left to do (it is skipped while guard fights her).
- Bare-handed at the defaults the archers and the witch still kill: the reflex does not reach them and the dodge that does
  is off.
- A bare-handed bot's floor at night is out of sight (the seal-in or a roof), not a run: every night death was a bot running
  at low health (a spider is faster than the flight and bites 2 a second; endermen hit 7; a witch's poison takes it to 1 and
  she follows).
- The reflex struck only hostiles on the Realm (zombies, skeletons, spiders, phantoms, the witch, pillagers, zombie villagers
  and a wild creeper), no friendly hit in any run.

The numbers (the 30-run series, the final gauntlet, the idle nights, the Realm sets): decision 0079 "Measured: the reflex
judged".

### Dodging on real ground

`test/e2e/gaunt-dodge.test.ts`. Bare, `mobDodge` on, two skeletons, 60 s a run, 3 runs a cell; each cell built round the bot
(trees, a slope of 1 in 2, a cliff 8 high 4 from the bot, a water pool, a lava pool 3 out, a cave mouth, a ledge 5 high).
Never a step onto a cell not known safe while dodging (`unsafeWhileDodging` at most 1 tick a run). Falls that cost health
had two causes: the push of an arrow on a body near an edge (the dodge kept 1.3 blocks behind it, on the line out only),
and the flight's own run away, nav's walk, which took a hurting fall once no hostile was within 16. With the margin of 2.5
on every push line and the walk that takes no hurting fall (Track M12) the runs with such a fall went from 11 of 21 to 5
of 20 (46 health to 20), the cliff and the cave to none. On a slope of 1 in 2 the dodge's level cells gave out and the
run away ended at the side edge, where an arrow put it over (10 of 10 runs); on a ledge 1 wide with the archer at its end
every run ended at the other end, pushed off (9 of 9). With the hillside's steps, the push line's drops, the refuge, the
drop off a dead-end ledge and the shooter that hit kept in sight (Track M16): the slope 0 of 10, the ledge 10 of 10 with
the drop it chose (5 each, the arrows' damage gone), the other cells 0 hurting falls not chosen in 25 runs, 0 deaths.
With the live kit
(`DODGE_KIT=live`, a witch, a spider or a skeleton below or above the bot on sloped and stepped ground and a ledge) every cell
cleared; before decision 20 the witch on a ledge 5 below was written off as unreachable (`closest 6.0, now 8.5`) and the
spider once. The numbers: decision 0079 "Measured: the dodge on real ground", "Measured: Track M12" and "Measured: Track
M16".

The idle nights with no blade (Track M12, 15 nights a side on the flat gauntlet): with `sealIn` off 5 deaths (a witch's
potions twice, arrows, melee mobs), each at the end of a run at low health; with it on none, the shell up in 3 of the 15
(once a melee mob at 7 health, twice `bareNight` at 16 and 19 health, shut until dawn). The floor at night for a bare
hand is out of sight, not a run; `sealIn` stays off until it has been run on real ground (decision 0079 decision 74).
With the shell's exit by the watch (Track M13, 6 more nights a side): off 2 deaths (an enderman, a witch), on none; the
two night shells held to the night's end because hostiles stayed in their watch; a shell whose mobs were killed opened
at once with a player there, at 14 health without one.

## The elytra flee

Setting `fleeFly`, off; decision 0086 (decisions 9 to 14; the landing's look at hostile mobs, decisions 1 to 8, is in
[../flight.md](../flight.md) "The landing looks at hostile mobs (Track M3)"). What a player does when the mobs are too many:
jump, open the wings, a rocket, and come down somewhere else. The first form was `!fly home` sent by the guard: it needed a
home, planned a trip like any other before it moved (the landing search first), landed itself as soon as the health was under
`fleeHealth` (which is when it was asked), and the guard and flee took the body back the next tick (decision 0079 decision 22
added a hand-over of up to 6 s, `FLY_HANDOVER_MS`). The flee is now a flight of its own kind:

| | |
|---|---|
| The entry point | `flyControlOf(task).flee(why)` (`chat/commands-fly.ts`), asked by the flee process through `PveController.fleeFlight` (wired in `chat/commands-pve.ts`). It resolves with what happened: `flew` (a takeoff was made), `ok` (the body stands again after a flight), where, how far, how many rockets, the nearest hostile known there. `fleeReady()` says whether a takeoff can be made where the body stands and why not; `cancelFlee()` drops it on the ground and lands it in the air (the owner's `!stop`, `!fly stop` and `!land` do the same) |
| What it needs | the elytra (in the inventory or on the back, not worn out), 3 loose rockets (a jump takeoff fires 1 to 3; a go-around at the landing 1 or 2; the fireworks box is not opened in a flee), the overworld, no water round the body, and the column over it open 8 blocks up. Under a roof there is no flee: `fleeReady` says `a roof 3 over the feet` and the other floors stay in charge |
| The takeoff | the jump, the wings on the jump's fall, a rocket once the server has the glide: along the first heading within 90 degrees of the way away from the hostiles (the sum of the ways away from each, the near ones weighing most) whose simulated climb is clear; else straight up the column over the body; else along any heading that is clear. It starts from the ground and from rest: a body in the middle of a walk's jump or a knockback is waited for, a second at the most (a flee asked in a sprint jump started its glide a fifth of a block over the ground along the walk's heading and ended 4 blocks on) |
| Where to | home, when it lies 48 to 400 blocks away, no hostile round the body stands on the way to it (every one more than 60 degrees off its bearing: a mob that followed the body away from home stands between the two, and a flight home over it only turns it round) and none is known within 24 of it; else a point 96 blocks away on the bearing away from the hostiles (30, 60 and 90 degrees either side when that column is water or lava), kept near home by `healHome` ("Flees that keep near home"). The ground there is found from the air by the landing search with the look at hostile mobs, whatever `flyLandMobs` says: never within 12 of a creeper, beside what else is hostile; the brain's look and the reflex in the elevator as in any flight with the look |
| What it never does | land because the health is low (a flight's rule: `fleeHealth` is passed as 0), place a block (no refill from the box before or after), or go on if the takeoff's simulation is not clear |
| The body | the flee's trip is a process above the flight on foot (`fleefly`, auto, `PRIORITY.flee + 0.5`): from the ask to the end of the flight the flight on foot and the guard do not ask for the body (`flyHandover`). A walk home that waits its turn is dropped when the flee is asked: it would walk the body straight back (a flee that landed 96 blocks off at 7 health was walked home within 13 s, to the witch, and died there) |
| After it | the recovery rule of the flight on foot holds from the landing on (no fight below `fleeHealth` + 6 for a minute); the flee is not asked again for 30 s; `healHome` takes the body home to heal |

Its lines: `elytra flee: landed at x y z, 96 blocks from where it began after 7 s, 1 rockets; no hostile known near` (or
`ended (<reason>)`, `the nearest hostile 12 off`), and `no elytra flee: <reason>` when no takeoff was made
(`no elytra flee: no clear climb from here on any heading, none straight up`); the flight on foot goes on in the same look.
The floors' log line is `floor: elytra flee (...)`.

How a flee goes: asked at the first flee trigger (a witch's potion at 11 health, an archer in sight below 14), the flight's
first tick about half a second later (the elytra put on; then the jump and the first rocket once the server has the glide),
96 blocks away after 6 to 8 s on 1 rocket, landed by the brake with no hostile known near. A pillager follows (it sees 64
blocks), so a second flee comes from where the first landed; home is a destination only when no hostile round the body stands
on the way to it (a second flee flown home, back the way the pillager came, died there with the pillager 23 blocks from the
landing). A witch's poison lands anyway: the poison of the potion that started the flee runs for 45 s and takes the health to
1; what killed before was her next potion, which a body 96 blocks away does not get. The numbers: decision 0086 "Measured".

### When the guard asks for it

The floors ("The floors") with `fleeFly` on and a takeoff possible:

- **No blade in the hotbar**: at every flee trigger, before the flight on foot. A fist does not end a fight, and every
  bare-handed death in the gauntlet was a body running on foot at low health. And earlier against what a fist does not
  reach: an archer or a witch with a line on the bot starts it below 14 health (`FLY_SHOOTER_HEALTH`, the number the flight
  on foot already uses for a witch): the takeoff takes half a second to a second, and at 8 health with two skeletons
  shooting that is one arrow too late.
- **With a blade**: the flight on foot first (a blade wins most fights, and the takeoff costs the chestplate for the
  flight); the elytra flee from 6 health down (`FLY_FIRST_HEALTH`), and as before once running has failed (caught, cornered)
  or the health is critical.
- **Where it cannot go** (a roof, fewer than 3 rockets, a flight in the air, asked within the last 30 s): the floors as they
  were: the flight on foot, the seal-in, the stand.
- **Only at a flee trigger**: the floors are asked when the flight on foot would start. With the reflex on, the hold
  (`holdGround`: 1 to 3 melee mobs within 8, no creeper near, no archer or witch in sight, fewer than 2 melee hits in 3 s)
  takes the low-health trigger away, so against melee mobs alone neither the flight on foot nor the elytra flee starts, at
  any health, until the second melee hit within 3 s. Then both are asked as above (the e2e `core-process` hold case, the unit
  `afk-processes` twin).

### Without rockets, and under a roof

- **Fewer than 3 rockets**: no flee. A glide needs height to begin with: from flat ground a jump gives 1.25 blocks, which is
  a glide of about 12 blocks at walking pace and no gain over running. From a ledge 12 or more over the ground the flight code
  can glide down without a rocket (`glideDown`, [../flight.md](../flight.md) "Glide down"): about 10 blocks out for every
  block of height. That is not wired into the flee: it would need a ledge search under attack and has not been tried. A
  bare-handed bot with an elytra and no rockets has the flight on foot, the dodge and the seal-in.
- **Under a roof or in a cave**: no flee (the column over the body must be open 8 up, and the takeoff's simulation clear).
  What is lost there is what was lost without it: bare-handed against archers and a witch with `mobDodge` off, and a bot at
  low health with a melee mob as fast as it is.

### Flees that keep near home

`skills/fly/flee.ts` `fleeToward`, decision 0139, used by the elytra flee's goal (chat/commands-fly.ts) when home is not
itself the goal (home between 48 and 400 off, clear, nothing hostile near it) and `healHome` is on. Of the bearings away from
the hostiles (straight away, then 30, 60 and 90 degrees either side), in order:

1. the first whose landing, 96 off, is nearer home than the body now (when the body is more than 48 from home) and within
   `FLEE_LEASH` (160) of home;
2. else the first whose landing is within 160 of home;
3. else the first on which a shorter flight (down to `FLEE_SHORT`, 48) lands within 160;
4. else (the hostiles stand between the body and home) a 48-block flight on the bearing whose landing is nearest home.

A landing over water or a hazard is never taken. Without a home, or with `healHome` off, the old rule: the first bearing
whose landing is not water or a hazard. On fakes (unit tests): with the hostiles behind, each landing of a chain is nearer
home than the last; with them always between the bot and home, 8 flees stay within about 200 of home (straight away, 8 x
96).

## Early-game kits

A bot early in a world has neither bare hands nor a netherite set: it has stone tools, then iron, and often nothing but
food after a death. The rules below were measured with three early kits on top of the live kit (decision 0079,
decisions 32 to 38; the numbers in its "Measured: early-game kits"). They ran on bds-pve and bds-gaunt (BDS 1.26.60,
normal difficulty) with the gauntlet (`test/e2e/gaunt-mobs.test.ts`).

The gauntlet's kits, each with 16 bread and no elytra:

| kit | what it carries |
|---|---|
| `none` | nothing but the bread |
| `stone` | a stone sword, pickaxe, axe and shovel; no armour, no shield |
| `iron` | an iron sword, the iron set, a shield, a stone pickaxe and shovel |
| `live` | the netherite set, a netherite sword, a shield, cooked beef (the bot's own kit) |

`MOBS_TIME=day` runs a cell at noon instead of midnight (summoned undead have no helmet and burn). `MOBS_TRACE` writes
each death's last 10 s tick by tick; `MOBS_TRACE_ALL=1` the whole run, a row a tick.

The weapon kits kill one mob of any kind in 2 to 4 s. What kills them is a crowd of archers with a witch (`seal-5`: four
skeletons and a witch), four skeletons, and the witch's poison in `mixed-8`. The `none` kit dies where bare hands died
(the archers, the pillager, the witch: a fist does not reach them), and takes 15 to 18 from one zombie or drowned by day.

### What killed the early kits

Read from the traces of each death's last 10 s:

- **Standing at home in an archer's line.** The stone kit stood at home at 6 to 7 health while the fourth skeleton shot
  it from 10 to 15. No flee (at home a flee starts only for a threat within 6), no duel (the duel with an archer wants
  more than twice the last hit, an arrow of 3 or 4 without armour), and guard at low health defends in place and does
  not walk to an archer.
- **The flight on foot went home, into the skeletons.** Home counts as clear when no threat stands nearer than it in its
  direction (the angle rule); skeletons 12 to 15 from home beside it or beyond it left home "clear" and in their range.
- **A tick of poison read as a hit of 1.** The witch's poison takes 1 health every 25 ticks, down to 1. Each tick came
  to the guard as a hit, blamed on the nearest skeleton (the attacker guess takes a ranged mob within 20), and became the
  duel's "last hit": twice 1 is 2, so the duel went on at 3 health and the next arrow killed.
- **The legs of the flight changed every second.** Poisoned at 1 health, a husk 10 to 12 behind and a skeleton in and
  out of view at 15: the flight switched between `far` and `home` every 10 to 20 ticks, each switch a new walk, each new
  walk stops the body for a moment, and it never sprinted.
- **The flight on foot walks.** The walk sprints only while more than 8 blocks of straight path are left (5, plus 3 it
  keeps to stop in), and a leg of the flight is about that long: 0.18 to 0.20 blocks a tick, under a walk's 0.216 (a
  sprint is 0.281).

### The kit rules (`PveController.rules`)

Each rule is a choice the guard or the flight on foot already makes, so each is a switch of the controller, not a
setting (`PveRules`, `PVE_RULES_DEFAULT`, on by default; the gauntlet turns them off with `MOBS_RULES` or flips them with
`MOBS_AB_RULE`):

| rule | what it does | why |
|---|---|---|
| `archerDuel` | With a blade, below `fleeHealth`, within 16 of home (`ARCHER_DUEL_HOME`; no shelter), only archers within 16 (2 at most; no melee mob, creeper or witch) and one with a line on the bot: that archer is a duel (`canDuel`) and guard's first target, fought with the approach, not in place (`archerDuelTarget`). Not at 5 health or under (`ARCHER_DUEL_MIN`, after the poison, below) | standing still in an archer's line is the one choice that is sure to lose; at 5 or under one arrow ends it and the flight on foot is the better bet |
| `poison` | The bot's own poison (`mob_effect`, effect 19) is tracked (`MobTracker.selfPoison`). A drop of 1 while poisoned is the poison: no attacker guess, not the duel's last hit, counted as `pve.taken.poison`. The duel's margin and the archer duel's floor count the health the poison will leave (`healthAfterPoison`: one every 25 ticks at level I, 12 at II, until it ends, never below 1); low health (the flee) stays the health itself | the poison stops at 1 whatever the armour; a duel judged on 9 health was a duel at 1. Counted in low health too, the bot ran from the witch who poisoned it and she followed |
| `shooterHome` | Home is no place to flee to while an archer or a witch stands within 16 of it (`SHOOTER_HOME`, `shooterNear`), seen or not: no `home` leg, not even after `FLEE_FAR` out. At home, an archer with a line on the bot is fled from at low health, whatever its distance (not a witch) | archers shoot at home too; the angle rule is for melee mobs that walk after the bot. A witch walks after a bot that runs, and guard at home kills her |
| `legHold` | A leg of the flight on foot holds 2 s (`FLEE_LEG_HOLD_MS`) unless a threat comes within `FLEE_URGENT` (6); `home` or `far` goes back to `away` only with the nearest threat inside `FLEE_AWAY` - 3 (`FLEE_LEG_BAND`); `home` again only once home has stayed clear for 2 s; never on towards a home no longer clear (`fleeLeg`) | each change of leg is a new walk, and a new walk stops the body |
| `fleeLong` | The `away` and `far` legs run 8 blocks farther than they need (`FLEE_LONG`, `fleeRadius`) | a longer leg is a walk long enough to sprint, and fewer new walks |

The duel's floor counts the poison but low health does not: with low health counting the poison the stone kit fled from
the witch who poisoned it in 4 of 5 `mixed-8` runs, she walked after it at 12 to 15 blocks and her harming killed it at 1
health 100 and 150 blocks out. For the same reason only an archer is fled from at home, never a witch.

Not taken: the approach to an archer sprinting (`archerSprint`, a nav option to sprint to the path's end). The approach is
a path of 2 to 6 blocks, under the 8 a sprint needs; with the sprint it was quicker, but a sprint's strike knocks the
skeleton farther back, and the fights took longer and cost more. `sealIn` stays off (decision 27): it places blocks, and
its measured case for an early kit is flat ground only, n 5.

### A mob out of sight in `!test mobs`

`!test mobs` used to clear a run when it saw none of its mobs for 3 s, which cleared a run after a flee of 96 blocks
with the mobs still alive. With a mob gone from view without its death seen, it now asks the server:
`/testfor @e[name=<tag>]`, at most every 2 s (`COUNT_EVERY_MS`), answered by the command's success count (0 = none:
cleared, `clearedBy: server`). A count above 0 keeps the run going; at the end the run says
`N left after T s (N out of sight)`. No answer clears it as before, with `(none in sight, the server did not answer)`
in the line (`clearedBy: unconfirmed`); a rate-limited ask is asked again. The gauntlet never had the fault (it reads the server's entity list).
`!test mobs` has no kit option: a Realm without cheats cannot give stone or iron items or take the worn armour off;
`bare` stows the blades only.

### Checking the kit rules on the Realm

The rules are on with the update; no setting changes. With the netherite set a run seldom reaches low health, so the
Realm shows the rules' log lines, not their effect on deaths. By night, near home, `fleeHealth` as it is:

- `!test mobs skeleton4 5 bare` and `!test mobs witch 5 bare`: `pve: took 1.0 damage (poison, N s left), health H, A
  once it ends` (a poison tick, not a hit: the run's `hits` no longer name a skeleton for it), `flee: an archer or a
  witch within 16 of home: not running there while it stays`, and after the run `N left after T s (N out of sight)` or
  `cleared` (the server was asked, not only the bot's view).
- `!test mobs mixed8 5`: the same lines, and `guard: skeleton #N within 16 blocks, fighting (the archer at home, health
  H: not standing in its line)` when only archers are left at low health. The bar: no death, and the series' damage a
  run not above the last `mixed8` series.

Tests: `test/unit/skills/early-kit.test.ts`, `test/e2e/pve-m4.test.ts`.

## Witches and arrows under poison

Three more rules for the rows the early-kit rules left dying, and a cleaner test harness (decision 0079, decisions 39 to
44; the numbers in its "Measured: witches and arrows under poison"). Same servers and gauntlet as "Early-game kits".

### Clean test cells

The 64 cells of a server's private area are shared by every pve suite and every run, and blocks a run leaves (a
seal-in's shell, a pen, a build of a crashed case) are where the next run stands; deaths there were
`death.attack.inWall`, counted as zombie hits.

- **Every case starts on clean ground** (`cleanSpot` in `test/e2e/pve-truth.ts`): the flat world's layers are laid under
  a square round the spot (dirt 2, grass 1, the bedrock under them untouched), the air over it is cleared, the entities
  near it are removed, and the spot's cells are read back from the server (feet and head round the spot must be air and
  the floor grass, or the case fails as a harness error). Every pve suite (combat, creeper, crowd, events, follow, m1,
  m4, m5, night, rules, testmobs, walls) and the gauntlet's spots call it. A spot that was not clean is said in the log
  (`clean spot X Y Z: it was not clean (...)`, and to `PVE_CLEAN_LOG`).
- **A death no mob caused is a harness failure, never a row's death** (`skills/test/death.ts`): the death message's key
  says it (`death.attack.inWall`, `fall`, `outOfWorld`, ...), and with no message (`health_zero`) the killing hit's
  cause in the server's hurt log. The gauntlet runs such a run again (up to 2 times) and counts it apart (`harness: N`);
  a pve case fails with the cause (`expectAlive`). `!test mobs` names the cause of a death in its run line (`DIED
  (death.attack.arrow)`, `(<cause>: not a mob)`).
- **A case's leftover flight is stopped**: a flight on foot the previous run started walked the bot 90 blocks home after
  the next teleport and the next run's zombies were never in view (`timed out waiting for tracked`); each run now stops
  it first.

### What killed under poison

- **The way home ran past the archer.** At 1 to 2 health (the poison stops at 1) the bot stood 30 to 50 blocks out with
  nothing within 16 for 2 s, so the flight counted the danger as over and home as clear, and walked home; the skeleton
  that had followed it out stood beside that way and shot it at 11 to 15. `shooterHome` looks at home only (within 16 of
  it); these archers were 20 to 40 from home.
- **A bite in the witch's reach.** A bot with no blade fled the witch at 1 to 2 health, poisoned, with her walking after
  it at 13 to 16 (her throw reaches about 10); each bite slows the body for 1.6 s (an item in use), she came to 10 to 12
  and her harming killed it. A bite heals nothing while the poison holds the health at 1.
- **The witch first with archers shooting.** With a stone sword at home at 7 to 10 health, guard fought the witch first
  (the witch-first rule: within 8 at any health) while two skeletons 8 to 12 off shot; her harming (6) took it to 1 to 4
  and the next arrow killed it. A stone or iron sword needs 5 or more hits on her, a netherite one 3 (1.7 s).
- **Out of the server's range is not gone.** bds-pve sends a skeleton 24, 40 and 56 blocks off and not one 72, 88 or 104
  off (pve-m5 `range`). A bot 53 out at 1 health had no entity for the skeleton standing at home.

### The poison rules (`PveController.rules`, on by default)

| rule | what it does | why |
|---|---|---|
| `shooterWay` | Below `fleeHealth`, no `home` leg while a live archer or witch stands within 16 (`SHOOTER_WAY`) of the way from the bot to home, seen or not, behind the bot excepted (`shooterOnWay`); the bot stays out (`far`) until the health is back. Archers and witches the server stopped sending 48 or more off (`SHOOTER_LOST_FAR`) are kept at their last place for 60 s (`SHOOTER_MEMORY_MS`, `rememberedShooters`); one lost nearer is taken for dead | the angle rule and `shooterHome` see only what stands nearer than home in its direction or at home; an archer that followed the bot out stands beside the way |
| `poisonBite` | In the flight on foot, no bite while the bot is poisoned and an archer or a witch is within 24 (`FLEE_SCAN` + 8), unless the food is down to `FOOD_SPRINT_EAT` (`biteHeld`) | a bite slows the body and heals nothing under the poison; she follows at 13 to 16 and throws from 10 |
| `witchCrowd` | At 10 health or under (`WITCH_CROWD_HEALTH`: her harming 6 and an arrow 4), with an archer with a line on the bot within 16 and no sword better than iron (`WITCH_CROWD_BLADE`, a diamond sword's score), the witch is not the first target (`firstTarget`); the floors decide as for any mob | one throw and one arrow are the health, and a stone or iron sword does not kill her before her next throw |

An early form of `witchCrowd` for any blade took the live kit's lowest health down; it now leaves diamond and netherite
swords alone.

Lines in the log: `flee: an archer or a witch within 16 of the way to home: staying out at health H`, `flee: no bite
while poisoned with an archer or a witch within 24 (health H, food F)` (once a flight each), `guard: the witch is not
first at health H with an archer shooting (...)` (at most every 30 s). The poison tick's line rounds the health to one
decimal.

### Checking the poison rules on the Realm

The rules are on with the update; no setting changes. No early kit can be given on a Realm without cheats; with the
netherite set a run seldom reaches the health where the rules act, so `bare` (the blades stowed) is the nearest, and the
Realm shows the rules' lines rather than their effect on deaths. By night, near home, `fleeHealth` as it is:

- `!test mobs witch 5 bare`: `flee: no bite while poisoned with an archer or a witch within 24 (...)` and, when the
  flight is far out, `flee: an archer or a witch within 16 of the way to home: staying out at health H`; the run's lowest
  health and damage against the last `witch 5 bare` series (on the Realm before these rules: 5 of 5 alive, damage up to
  9).
- `!test mobs skeleton4 5 bare`: the way line when a flight ends far out; every run alive.
- `!test mobs mixed8 5`: the live kit; no death, and no line of `witchCrowd` (the netherite sword is exempt).
- A death in any series says its cause in the run line (`DIED (death.attack.arrow)`); one marked `not a mob` is the
  ground or a block, not the rules.

Tests: `test/unit/skills/m5-rules.test.ts`, `test/e2e/pve-m5.test.ts`.

## Archer groups, crossbows

Two rules for a bot with no blade against archers and for a crowd of shooters at home, and a fix to the pve-combat flank
case (decision 0079, decisions 45 to 50; the numbers in its "Measured: archer groups, crossbows").

### What kills a bot with no blade and a pillager

Traced over whole runs of the no-kit `pillager-1` cell by night: every bolt that landed did 4.

- **The fist chase is the killer.** Guard chased the pillager from 20 health; it backed off and shot every 47 ticks (its
  reload) from 2 to 5 blocks, 20 to 9 in about 7 s. The flight on foot started at 5 to 7 health with the fourth bolt.
- **The flight on foot keeps it at its reach.** On the `far` leg the pillager followed at 8 to 16 and in line of sight,
  but only bolts from 8.3 to 9.6 blocks landed, one about every 26 s. From 20 health the same leg is about 5 bolts of
  margin.
- So the run is not what fails; it starts 4 bolts too late. Breaking the line with the ground, closing in between bolts
  and cover were not needed for this cell.

### The archer rules (`PveController.rules`, on by default)

| rule | what it does | why |
|---|---|---|
| `bareArcher` | With no blade carried (`carriesBlade`: the hotbar or the main slots, since the fight fetches a blade from a main slot before its first strike; a pickaxe is no blade), an archer (skeleton, stray, bogged, pillager) within 16 (`FLEE_SCAN`) with a line on the bot starts the flight on foot at any health; at home too (`shooterHome` keeps a flight from an archer in sight at home). At 14 health (`FLY_SHOOTER_HEALTH`) or over the flight stays on foot (`foot`): the elytra flee for shooters starts below 14 and is not moved up (a takeoff costs rockets, which a world without cheats has to craft) | a fist does not reach an archer; the chase stands at 2 to 5 blocks in front of a bolt every 47 ticks, the flight keeps it at 8 to 10 with a bolt every 26 s |
| `volley` | At `fleeHealth` or over, the flight on foot also starts when the health is at most one round of the shooters in sight (`volleyLow`): 2 or more (`VOLLEY_MIN_SHOOTERS`) archers within 16 and witches within 10 (`VOLLEY_WITCH_RANGE`) with a line on the bot, each counted at its own last hit on the bot (else the last hit of its kind; at most 6, `VOLLEY_SHOT_MAX`, since a hit is blamed on a guess), and before any hit an arrow at 4 (`VOLLEY_ARROW`) less 4 % a point of the armour worn and her harming at 6 (`VOLLEY_HARMING`). It changes only when the flight starts | a fight at home at 8 to 13 health with three skeletons and a witch: one throw and one arrow are more than the margin over `fleeHealth` 8. Counting the last hits leaves an armoured bot fighting: the netherite set's four skeletons that have not hit are 3.2, not 16 |

As first merged `bareArcher` asked the hotbar only; on the Realm a bot in netherite with the sword stowed in a main slot
then ran from one skeleton at 20 health and cleared none of its runs. A stowed sword is fetched by the fight, so the rule
asks for no blade anywhere in the inventory, and `bare` (blades stowed) no longer shows it. The `bare` cases of
`pve-testmobs` turn the rule off, since they test the stow, the restore and the elytra flee's ask.

Neither rule acts for the live kit: it has a blade, and through the netherite set one skeleton and a witch are under
`fleeHealth` (0.8 and 6 before they hit, about 1.5 and 6 after); four skeletons are 3.2 before they hit and about 6
after.

Lines in the log (at the flight's start): `flee: health H at most one round of N shooters in sight (D) with <mob> at
<distance>; running away` and `flee: no blade with an archer in sight (health H) with <mob> at <distance>; running
away`.

### The flank case in pve-combat

"Two zombies 2 blocks apart, the bot between them" failed about once in 6 file runs with one zombie left after 3 fights
and 40 s, about 15 damage taken. The cause is the bot's own flight on foot: the two zombies hit 3 at a time, after 5
hits the health is 5, under `fleeHealth` 8, and the controller's flight takes the body away while the fight the case
started keeps going to its 600-tick timeout; three fights pass the case's 40 s. A zombie in armour makes it likely
(summoned as the server gears them; `PVE_FLANK_GEAR=keep`), one in diamond armour (`PVE_FLANK_GEAR=diamond`, 1.1 to 1.3 a
hit) every time.

The case measures the choice of target, not the flight, so it keeps the bot's health at 12 or over while a pair runs (the
hits are still counted from the server's hurt log), takes the zombies' own gear off (`strip`, the default), and writes
the bot's hits on each zombie and whether a flight started into its line. How a fight started by a skill (not by guard)
ends when the flight starts was not changed.

### Not taken against archers

- **Cover, a pillar, the seal-in for the pillager.** `bareArcher` alone took the cell to no deaths, and anything that
  places or digs blocks would ship off with its own measured case (`sealIn` stays off: decision 27, a shell on ground it
  was not tried on can strand the bot).
- **Closing in between bolts with a blade.** Not needed: the stone and iron kits' `pillager-1` never died; the rule is
  for no blade only.

### Checking the archer rules on the Realm

The rules are on with the update; no setting changes. `bare` (the blades stowed in main slots) does not show
`bareArcher`, since the rule counts a stowed blade as carried. By night, near home, `fleeHealth` as it is:

- `!test mobs skeleton 5 bare`: no `flee: no blade with an archer in sight` line (the stowed sword counts); every run
  alive. With `fleeFly` on the flight stays on foot while the health is 14 or over; under 14 the elytra flee may take it.
- `!test mobs pillager 5 bare`: the same; every run alive.
- `!test mobs skeleton4 5`: the netherite set; no `at most one round` line is expected; every run alive. A line there
  means a drop was blamed on a skeleton that was not its arrow.
- `!test mobs mixed8 5`: the live kit; every run alive.

Tests: `test/unit/skills/m6-rules.test.ts`, `test/e2e/pve-m6.test.ts`.

## The live kit's margin

The live kit (the netherite set, a netherite sword, a shield, cooked beef) had not died in the gauntlet, but its lowest
health was 1 to 2 in most `mixed-8` runs. Two rules raise it: a rush at the witch and milk against her poison (decision
0079, decisions 51 to 57; the numbers in its "Measured: the live kit's margin").

### Measuring the lowest health

A gauntlet run ended once its mobs were dead, while the witch's poison often had 20 to 40 s to run, so the lowest health
was read before the poison was done. `MOBS_POISON_WAIT=1` keeps a cleared run going while the bot is poisoned, up to
`MOBS_SECONDS` (60) from the start, and the row gives the seconds of poison left at the end. With whole-run traces
(`MOBS_TRACE_ALL=1`) each hit on the bot has its cause from the server's hurt log: poison (magic with no damager),
harming (the witch's potion), arrow, melee, explosion. `MOBS_MILK=<n>` gives that many milk buckets on top of any kit;
a run's line counts its rushes and drinks (`rushes N`, `milk N`).

### Where the live kit's health goes

- **The poison is the margin.** It is 80 to 100 % of the damage in every cell with a witch. It takes 1 health every 25
  ticks for up to 45 s through any armour and stops at 1, so one splash that lands close takes a bot at 20 to 1 or 2.
  Natural regeneration at food 20 gave about 1 health every 80 ticks: it does not keep up.
- **The health goes under 6 after the fight, not in it**, mostly standing at home with nothing running: the mobs were
  dead; the poison was not.
- **She throws before guard reaches her.** Guard took the witch as its first target at tick 0 to 15 of `mixed-8`, her
  first potion came at tick 62 to 92 (142 once), and she died at a median tick 225 (126 to 323). The fight on her was
  held up three ways: the creeper interlude (`creeper within 6: fighting it first`, 60 to 135 ticks of hit and run),
  re-picks to a mob in reach (a spider, a zombie), and the shield raised for the skeleton's shot (a sneak: the body crept
  at 4 to 5 blocks from her).
- **One witch alone is no danger** to this kit (`witch-1`: killed in 2 to 3 s, no hit); two are, since the second throws
  while the first is fought.

### The witch rush and the milk cure (`PveController.rules`, on by default)

| rule | what it does | why |
|---|---|---|
| `witchRush` | When guard takes a witch as its first target (`firstTarget`) with a diamond or netherite sword in the hotbar (`WITCH_CROWD_BLADE`) and the reflex on, the fight is a rush (`FightOptions.rush`): no creeper interlude unless the creeper is lit or within 3.5 (`RUSH_CREEPER_NEAR`; below `lowHealth` the creeper is run from as before), no re-pick to a mob in reach (the reflex strikes those), the shield stays down, the approach sprints from any distance, and within 8 (`RUSH_STEER`) the fight steers straight at her when the line is known safe ground cell by cell (`safeCell`: a floor, room for the body, no liquid, nothing that hurts). While her path probe runs guard starts no fight on a mob in reach (`firstWaits`). Log: `guard: witch #N within 16 blocks, fighting (a rush: before her next throw)` and `combat: witch killed after N ticks, ..., rushed N ticks` | each of the three hold-ups above put her next throw before her death. The navigator sprints only with more than 8 blocks of straight path left, so the approach from 7 walked |
| `milkCure` | With a milk bucket in the inventory (slots 0 to 35): drink it once the poison would still take more than 3 (`CURE_MIN_LOSS`), with no live witch within 16 (`CURE_WITCH_CLEAR`), no mob within 8 (`FLEE_EAT_CLEAR`), no fight running and no elytra flight. Milk clears every effect in one drink (32 ticks; an empty bucket is left). Log: `pve: drinking milk against the poison (S s left, health H, A once it ends)` then `pve: milk drunk: the poison is gone` | the poison is the margin and it acts after the fight; a witch is taken to throw poison at a target that is not poisoned (the game's rule as known, not measured here), so the drink waits for her. Without milk the rule does nothing |

The rush uses moves the fight already makes (the approach's sprint against an archer, the close steering it has within
3.5); what is new is when they are chosen, and the straight steer from 8 runs only over ground the planner's grid knows
to be safe; farther, or over unknown ground, the navigator approaches as before, so on broken ground the rush is no
faster. An iron sword or worse does not rush: she takes 5 hits or more. The milk is drunk by the eater
(`EatController.drink`, the same use-item click as food, at any hunger).

Neither rule acts for the early kits: the rush needs a diamond or netherite sword, the cure needs milk.

`test/e2e/pve-m7.test.ts` checks what each rule stands on, one run a side: the live kit against a witch 7 off with a
zombie 2 off and a skeleton 10 off (on: rushed, she dies; off: no rush), and the bot poisoned for 30 s by the server
with a milk bucket and no mob near (on: the poison is gone within 6 s and the bucket is empty; off: still poisoned).

### What the bot should carry

The rush works with what the live kit has. The cure needs milk; the bot keeps `milkKeep` (2) milk buckets on hand by
itself ("Milk on hand"). One bucket clears one poisoning and leaves an empty bucket, which a cow fills again. Two buckets
in the main inventory cover two poisonings that come apart (with two witches both dead before the drink, one bucket did
for both). A milk bucket does not stack, so each takes a slot. The gauntlet's milk rows gave the kit two (`MOBS_MILK=2`)
and never used more than one a run.

A golden apple was not tried: the eater keeps it for under 6 health (`precious`), and its regeneration II for 5 s
(believed, not measured on Bedrock here) gives back about 4 against the poison's 18.

### Not taken for the margin

- **Eating to keep the regeneration.** At food 20 about 1 health every 80 ticks against the poison's 1 every 25; the bot
  already eats at once after a fight (`eat: cooked_beef ... food 17 -> 20` within seconds of the last kill).
- **Backing off from her throw.** The potion side step stays off while guard fights her (it took the keys from the
  approach and she lived longer, decision 19). With the rush she is mostly dead before her first throw; a throw that is
  still coming is cheaper to cure than to dodge.
- **A switch to the witch in the middle of another fight.** In `seal-5` the harness summons the four skeletons first, so
  guard is already on one when the witch appears. A guard that breaks off a fight for her was not built; in a world the
  mobs do not come in the harness's order.

### Checking the rush and the cure on the Realm

Both rules are on with the update; no setting changes. By night, near home, the live kit (sword in the hotbar):

- `!test mobs witch 5`: `guard: witch #N within 16 blocks, fighting (a rush: before her next throw)` and `combat: witch
  killed after N ticks, ..., rushed N ticks` (the test servers: 35 to 140 ticks); every run alive.
- `!test mobs mixed8 5 force`: the same two lines in most runs; `combat: creeper ... fighting it first` should not come
  while the witch's fight runs unless the creeper is lit or within 3.5. Every run alive. A run line's lowest health is
  read until its mobs are dead, so a poison still running after that is not in it: the `pve: took 1.0 damage (poison, S
  s left) ...` lines count what one splash did.
- With a milk bucket carried: after a poisoning, `pve: drinking milk against the poison (...)` then `pve: milk drunk:
  the poison is gone`, once the witch is dead and no mob is within 8. Without milk no such line.

Tests: `test/unit/skills/m7-rules.test.ts`, `test/e2e/pve-m7.test.ts`.

## Milk on hand

The bot keeps milk buckets against the witch's poison (decision 0096). Code: `skills/food/milk.ts` (the rules and the
`Milker`), `tasks/process/milk.ts` (the job, `!milk`, the chore, the controller), `chat/commands-milk.ts`. Numbers in
decision 0096 "Measured".

### The milk stock

`milkKeep` (default 2, 0 to 9; 0 turns it all off) is the number of milk buckets the bot keeps (`planMilk`). The missing
ones come from the cheapest source first:

1. milk out of the carried shulker boxes;
2. milk out of the home chests, only while they are in reach (below; the withdrawal of `!bring`, which walks to them);
3. empty buckets (loose, then out of the boxes, then out of the home chests in reach) filled at an adult cow, mooshroom
   or goat;
4. with no bucket anywhere (carried, boxed, in the home chests) and `milkCraft` on (the default): one bucket crafted from
   3 iron ingots at a crafting table that is carried or near, then filled. One at most, while the bot has no bucket at
   all: the ingots have other uses. With no iron nothing is done, and the status says so.

**The home chests in reach** (`homeChestReach`, skills/home/reach.ts): within `homeChestRadius` + 8 blocks of the home
point across (the containers are found within `homeChestRadius` of it) and 16 up or down, or within the home logistics'
own "at home" (`atHome`: 8 across, 4 up or down). A bot idle in a shelter, another room or another floor of the base
counts; one out on a trip does not, and the reason says how far it is and the limit: `2 more: 213 buckets in the chests
at home, out of reach: I am 40 blocks from home (they count within 24)`.

Who uses which source:

| who | sources | when |
|---|---|---|
| the readiness of a long trip (over 16 blocks: `!goto`, `!come`, `!follow`, `!kill`, `!explore`, `!bring`) | 1 and 2 only: no walk to a cow and no craft before a trip | the `milk` phase after the armour and the eating (`preparing: milk`); log `trip: milk: ...` |
| `!milk [n]` (a user process, priority 40) | all four, to `n` (default the larger of `milkKeep` and the buckets carried) | at any time; the reply says what it got and what was short |
| the milk chore (`autoMilk`, **off** by default; chore priority 30) | all four | by day, idle, in the home area (docs/dev/home.md "The home area", Track RF23), no hostile within 16 that can reach the bot or shoot it (Track CT1; `not now: ...` in `!milk status`), under `milkKeep` and a step to take; again 30 s after a job that gained milk, 10 min after one that did not or when no mob is near home; walks home after |

"No mob near home" is a verdict only for an area the bot has seen ([../world-model.md](../world-model.md) "Seen
areas"): `milkRange` round home all within 64 blocks of the bot, its columns loaded, for 2 s without a break. Before
that the chore looks again at its next check (each second) and `!milk status` says `looking for a cow near home (in
view for 1.0 s, still looking)`; a mob that comes into view meanwhile starts the pass. With the area seen and none
there it waits 10 minutes and says so once at the normal level (`milk: no cow, mooshroom or goat within 24 blocks of
home; I look again in 10 min (bring one near home, or !milk far)`). A `milkRange` over 64 less the bot's distance from
home is not seen whole (over 64 never is): the chore never backs off on it and starts when a mob comes into view.

### Milking

Only adult mobs within 24 blocks (`MILK_RADIUS`) of the centre (home for the chore, the bot for `!milk`), 4 up or down,
on dry ground (no water or lava at or under their feet), nearest first. The walk is the usual navigation with its safety
rules (doors and gates closed behind). Inside a pen the gates are closed behind the bot and it leaves the pen at the end,
also when it milked from the open gateway (the pens of the mobs it went to are kept, read before the walk while the gate
is shut, so the fence line counts; outside them their open gates within 4.5 blocks are closed). A hostile within 16
(`MILK_THREAT`) that can reach the bot or shoot it ends the job at once (`milk: ... (a zombie 7 blocks off with a way to
me (9 path blocks))`; Track CT1: docs/dev/survival.md "The mend chore": drowned penned in water with no way
out do not, nor a walker whose way is not known yet); guard and flee pre-empt it like any job. A
mob that does not fill the bucket in 3 clicks is left alone for 30 s.

**The click** (BDS 1.26.60, verified by truth on bds-home): `interact` `{ action_id: 'mouse_over_entity',
target_entity_id }`, then `inventory_transaction` `item_use_on_entity` with `action_type: 'interact'`, the hotbar slot of
the empty bucket and the bucket as `held_item`: the breeder's `feedTransaction` with a bucket. The server turns a single
bucket into a milk bucket in that slot; from a stack, one bucket goes and the milk bucket lands in a free slot. The milk
was in the model 2 to 3 ticks after the click (12 clicks); one cow filled three buckets in a row.

### Cows farther out

`!milk far [n]` looks for an adult cow, mooshroom or goat within `milkRange` (default 24, 24 to 96) of the bot, in view
or seen in the last 30 minutes (`MilkSightings`: the bot remembers where the milkable adults were when they went out of
view, fed from the entity tracker's removals; 16 up or down beyond 24), walks there by the normal walk (a time limit of 20
ticks a block, at least 300), milks there (24 blocks, 4 up or down, round the bot) and walks home. A sighting found empty
on arrival is forgotten; at most 4 walks a job. By day only: at night it refuses, and night falling or a hostile within
16 stops the walk. The start reply names the target (`the nearest within 64: a cow 50 blocks away`); with none known it
names the nearest one it knows (`2 short of 2: no cow, mooshroom or goat known within 30 blocks (the nearest I know: a
cow 49 blocks away)`). The end reply says where it went:
`milk: 2 milk buckets carried (2 from a cow); went to a cow 50 blocks away; walked home`. Plain `!milk` keeps 24; the chore looks within `milkRange` of home, so the default changes
nothing.

### Milk and the unload

`!unload` and the room chore keep `milkKeep` milk buckets and, with fewer carried, the empty buckets that would refill
the rest (keep reason `milk_reserve`). Further milk and empty buckets are stored like loot, so the empty buckets the
drinks leave do not pile up and the unload never undoes the stock.

**A full inventory** (decision 0096, decision 12; docs/home.md "Room for a take"). A take from the home chests with no
free slot for it unloads the stacks it needs first, by the unloader's rules (loot only: the kit, the reserves,
`milk_reserve` and the carried boxes stay), then takes; for empty buckets it leaves room for the milk buckets they turn
into. The reply ends `made room: unloaded 2 stacks (64 andesite, 64 granite)`; out of reach of home nothing is unloaded
and the reason says so.

### Milk in the status and the replies

Shown while milk buckets are carried or `autoMilk` is on (decision 0096, decision 14). `!status` has `milk N/K (...)` (the
empty buckets carried and, when nothing can be done, why: `milk 0/2 (no bucket and no iron (3 iron ingots make one))`,
`milk 1/2 (1 more need a bucket)`); `!milk status` gives the same with the chore's state and the next pass (`next: 2
bucket from home, 2 at the cows`); the web panel's vitals have a `milk` row (`1 of 2 milk buckets, 1 empty
(refilling)`).

A step that got less than it wanted is the reason the reply gives, before what the plan expected: `milk: 0 milk buckets
carried (nothing new); 2 short of 2: buckets out of the chests at home: the chests at home gave none (fewer there than
remembered)`. The log has the plan at the start of each pass (`milk: plan for 2: 2 bucket from the chests at home, 2 at
the cows`, or `milk: plan for 2: nothing to do (...)` with the reason) and one line per short step
(`milk: buckets out of the chests at home: got 0 of 2 (...)`); a take from home also logs the withdrawal's `bring: withdraw ...` line.

### Checking milk on the Realm

- With empty buckets and a cow, mooshroom or goat within 24 blocks, `!milk` answers `milk: 0 of 2 carried, 2 empty
  buckets; getting 2`, then `milk: 2 milk buckets carried (2 from a cow)`; the log has `milk: cow #N milked (T ticks)` per
  bucket. With milk in a carried box or a home chest, a `!goto` of more than 16 blocks logs
  `trip: milk: 2 milk buckets carried (...)` before the walk. With `!set autoMilk on`, after a drink by day near home:
  `milk chore: 1 of 2 milk buckets carried: 1 at the cows`, then `milk chore: done, milk: 2 milk buckets carried (1 from a cow)`.
- Empty buckets only in the home chests, the bot within `homeChestRadius` + 8 of home: `!milk status` ends `next: 2
  bucket from home, 2 at the cows`; `!milk` logs the plan, `bring: withdraw done: took 2 bucket ...`, `milk: cow #N
  milked (T ticks)` twice, and answers `milk: 2 milk buckets carried (2 from a cow)`. A take that gets less answers `...
  short of 2: buckets out of the chests at home: <why>` and logs `milk: buckets out of the chests at home: got N of 2
  (<why>)`; further from home the reply ends `out of reach: I am N blocks from home (they count within M)`.
- Every slot full and buckets in a home chest: `!milk` logs `withdraw: no room for 2 stacks: unloading 2 first`,
  `withdraw: made room: unloaded 2 stacks (...) into 1 container in T s; 2 free`, then the take and the milking; the
  reply ends `made room: unloaded 2 stacks (...)`. The same for `!bring bucket 2 home` (1 stack) and `!rockets` with
  paper and gunpowder at home. No sword, armour, food, rockets or shulker box leaves.
- By day, `!set milkRange 64`, then `!milk far` near home: the start reply names `the nearest within 64: a cow N blocks
  away` (or `none known within 64 (the nearest I know: ...)`), the log `milk: walking to a cow N blocks away (T ticks at
  most)`, `milk: the walk to the cow ended there, D blocks from it`, the milking, `milk: walked home`; the reply ends
  `went to a cow N blocks away; walked home`. At night `!milk far` answers `milk: !milk far walks by day only (it is
  night)`. `!set milkRange 24` puts it back.

Tests: `test/unit/skills/milk.test.ts`, `test/unit/skills/milk-far.test.ts`, `test/e2e/home-milk.test.ts` (bds-home and
bds-farm), `test/e2e/home-rockets.test.ts` (the full inventory with rockets).

## A run starts at rest

A gauntlet run must start with the bot on its spot and nothing running; one that did not made the no-kit `pillager-1`
numbers wrong (decision 0079, decision 45; the numbers in its "Measured: a run starts at rest"). No change to the bot.

### Why a run started off its spot

In an A/B series the runs of the two sides alternate on one bot, and after a death the respawn's return home
(`afterRespawn` in `tasks/registry.ts`) walks to the home point of the run that died, the spot before, 40 blocks along
the row. It starts once the chunks are in after the respawn, while the harness sets up the next run, and the harness
stopped jobs only at a run's end. The next run's mobs were summoned with the bot 8.6 to 11.4 blocks off its spot (median
9.8), still walking away under the `home` job, and the pillager first in sight at 16 (median 15.9 against 7.0 from
rest). The flight on foot then started at the edge of the scan and the pillager did not close in: the `on` runs after an
`off` run that died took almost nothing. A few other runs also started away from rest (the run before's flight still
going, once 39 blocks off).

### The gauntlet's start rule (`test/e2e/gaunt-mobs.test.ts`)

- After a death (in a run, or after its end while the harness cleans up) the harness waits for the respawn's return home
  and stops it; before each run's setup and after it, every job is stopped until none runs.
- Before the mobs are summoned the bot must stand within 1 of its spot with no job running; else the run is a harness run
  (`not at rest at the start (D from the spot, P running)`), run again and kept apart like a block's death.
- Each row names the server it ran on (`server`: the container, the BDS build its image was created with, the version the
  server advertised), and the log has `gauntlet server: <container> <build> (pong <version>), image <image>`.

### The flight with no blade, from rest

`bareArcher` on, each run after a run that lived: the flight starts at 20 health within a tick of the summon with the
pillager at 7.0. It runs `away` for about 24 ticks (sprinting 79 % of them) and then the `far` leg for the rest of the
minute: 184 to 263 blocks, then `flee: gave up (60 s)`. The pillager follows the whole way at a median 11.5; the bolts
land on the `far` leg, all from 8.0 to 9.9 blocks, one about every 18 s (358 ticks), 3 or 4 each. The body sprints on
33 % of the `far` leg's ticks. At the end of the flight guard takes the pillager up again with a fist ("Losing a
following archer").

## Losing a following archer

Three rules for a bot with no blade that an archer follows (decision 0079, decisions 58 to 63; the numbers in its
"Measured: losing a following archer"). Each acts only for a bot with no blade carried (no sword or axe in the hotbar or
the main slots), so the live kit and every kit with a blade flee and fight as before.

The gauntlet's rows here also give where the run ended (`endFromSpot`, `maxFromSpot`), when the bot was home again
(`homeS`: within 3 of its spot after having been 20 or more out), the last hit's second, a track point every 5 s (the
distance out, the nearest mob, the job, the health) and the flight's, guard's and floors' lines. `MOBS_SECONDS=240` runs
the long case (4 minutes); a run ends early at a death or once the server reports every mob gone (the server stops
sending them).

### How the pillager and the skeleton follow

From the vanilla behaviour pack the servers run (`entities.brarchive`): the pillager has `nearest_attackable_target`
with `must_see` and `within_radius` 16, `follow_range` 64, `ranged_attack` from 8, movement 0.35; the skeleton `must_see`,
`attack_radius` 15, movement 0.25, `avoid_sun`. Neither has `can_open_doors`. The skeleton and the pillager despawn only
by day in light 8 or more, after 30 s inactive and more than 54 from every player, and never once persistent; their
`nearest_attackable_target` sets `set_persistent` when it takes the bot as its target. What makes the server report a
skeleton gone was not found (not a despawn).

- **The pillager follows every flight to its end.** In the traces it walks at 0.265 blocks a tick while the bot sprints
  at 0.27 to 0.29 (sticky sprint, BDS): the gap holds while the bot sprints and closes on the `far` leg's turns and
  re-plans, where it sprints on only a third of the ticks. It keeps to 8 to 15 behind, a bolt about every 15 s. At `flee:
  gave up (60 s)` the 2 s cooldown handed the body to guard, which fist-chased the pillager: the bot turned back into it
  and took a bolt from 2 to 6 blocks, then `bareArcher` started a new flight, and the second flight died. `shooterHome`
  and `shooterWay` keep the bot out while the pillager is near the way home or home, and the pillager stays near the bot.
- **The skeletons give up.** They shoot from 15 and are forgotten at 16 out of sight; they stay 15 to 40 off and are
  reported gone. After the first flight's minute the bot stood 55 to 100 out and flipped between the `far` and the `home`
  leg whenever a skeleton came back within 16.

### The follow rules (`PveController.rules`)

| rule | default | what it does |
|---|---|---|
| `followRun` | **on** | A `far` leg with an archer within `FLEE_SCAN` + 8 (24; seen or not) runs `FOLLOW_RUN` (32) past it (`followRunRadius`, no `FLEE_FAR` cap); a long leg the planner cannot find falls back to `fleeRadius` for the rest of the flight. No `home` leg while such an archer is within `FLEE_SCAN` + 8 of the bot or of the way home (`archerNearWay`, "After the flight"): the way home turns the body back towards it. A flight that gives up (60 s) with the archer still within `FLEE_SCAN` + 8 (seen or not) ends with no cooldown, so the next flight starts as soon as it is seen again and there are no 2 s for guard to fill. Log: `flee: a long leg from pillager at D (to R from it)` and `flee: pillager following at D: not to home while it is within 24 of the way`, each once a flight |
| `sprintJump` | off | On the `far` leg from such an archer, with the food over 10 (the sprint's eat floor, `SPRINT_JUMP_FOOD`), the path follower jumps while it sprints on a straight level run (`sprintJumpOk` in `skills/nav/follower.ts`: the aim 4.5 or more ahead on the same level, more than 8 blocks of walk left, facing within 8 degrees, no hazard beside the way, not the last leg). A nav option (`GotoOptions.sprintJump`); off because it is a new way of moving the body, run on flat cells only (decision 27) |
| `craftBlade` | off | A lone archer in sight (no other hostile within 24, `BLADE_LONE`), health 14 or over, no melee mob within 8 and the materials for a sword: the bot crafts the best it can (iron, stone, wooden) where it stands through the crafter (`tasks/process/blade.ts`, a job at priority 90, over guard and under the flight) and leaves the table it placed standing (the next craft near it picks it up; digging it by hand took about 4.5 s under fire); the flight on foot waits for it, then guard fights with the sword. Below 10 health the craft is left to the flight; a failed craft waits 30 s. Log: `blade: no blade with pillager in sight (health H): crafting a stone_sword`, `blade: crafted stone_sword after T s (...)`. Off because it places a block and stands still in an archer's line for 2 s |

`followRun` as first built had two gaps: the flight took a `home` leg with the pillager still behind it (the leg rule had
home clear the moment the pillager was 12 or more off to the side, and each such leg turned the body back for about 15
ticks before the hold sent it out again), and the restart at the minute's end looked for the pillager in sight within
16, while it was often 16 to 18 behind at that tick, so the 2 s cooldown held and guard took the body. Both now use 24,
seen or not. `craftBlade` as first built also crafted with more archers near (the craft under four bows, then a fight with
no armour); it now crafts only for a lone archer.

### Not taken against a follower

The gauntlet keeps the terrains these were tried on (`MOBS_TERRAIN=trees|walls|doors`).

- **Cover (`coverLeg`).** The legs from an archer went to the nearest cell within 10 that no archer had a line to.
  `MOBS_TERRAIN=walls` (cobblestone walls 3 high and 4 to 7 long, laid at random round the spot, none within 10): the bot
  stood behind a wall 15 blocks out and the pillager walked round it: a target out of sight is kept for 3 s (`must_see`),
  and it closes 8 blocks in that time. Every run with it died. Removed.
- **Gates closed behind the flight (`fleeDoors`).** `MOBS_TERRAIN=doors`: a roofless room of cobblestone 4 high, 12 from
  the spot each way, a closed fence gate in each side (neither mob opens one). With `closeDoors` asked on every leg the
  gate the bot left by stayed open, and the pillager left the room behind the bot. The walk schedules the close for the
  node after the gate, and the flight's next walk (a new leg, or the 2 s re-plan) drops it. Removed; making the close
  outlive a re-plan is a navigator change not made.
- **The seal-in at the minute's end (`sealFollowed`).** A flight that gave up with the archer still in sight sealed in
  (`sealIn` on; with no blocks carried every one was a dig-in). The dig-in took 4 to 6 s under fire (3 to 7 health); 5
  of 10 closed and took no hit after it, with the pillager standing over the hole; 4 were left open (knocked off the
  cell, or the body did not drop into the hole). Removed.

### Checking the follow rules on the Realm

`followRun` is on with the update; `sprintJump` and `craftBlade` are off. The live kit carries a blade, so none of the
three changes what it does: by night, near home, `!test mobs mixed8 5` and `!test mobs pillager 5` give no `flee: a long
leg` and no `blade:` line, every run alive. `bare` stows the blades in main slots and still counts as carried, so it does
not show the rules either.

To see `followRun`, the blades (swords and axes) go into a chest first, nothing else changed:

- `!test mobs pillager 3`: a flight from the pillager at full health (`flee: no blade with an archer in sight`), then
  `flee: a long leg from pillager at D (to R from it)` and `flee: pillager following at D: not to home while it is within
  24 of the way` once a flight, and no `flee: far -> home` while the pillager is in view; at the minute's end `flee: gave
  up (60 s)` is followed by a new flight as soon as the pillager is seen again, mostly not by `guard: pillager ...
  fighting`. Every run alive. `test/e2e/pve-m9.test.ts` checks the same on bds-pve (`M9_TRACE=1` prints a line a second:
  the leg, the job, the health, the pillager's distance and sight).

The other two are switches of `PveController.rules` (`PVE_RULES_DEFAULT`, no chat setting), so trying them there takes a
build with the switch on:

- `sprintJump` on: the same, the body jumping on the straight parts of the long leg; the food falls about 3 points
  faster. Watch for a jump off an edge or into a hole.
- `craftBlade` on, a few planks, sticks and cobblestone carried and one pillager or skeleton:
  `blade: no blade with pillager in sight (health 20): crafting a stone_sword`, then `blade: crafted stone_sword after T s` (the test servers
  1.7 to 1.9 s) and a guard fight. The crafting table is left where it was placed.

Tests: `test/unit/skills/m9-rules.test.ts`, `test/e2e/pve-m9.test.ts`.

## After the flight

Two rules that take a bot with no blade home after a flight on foot, and the home-leg check of `followRun` (decision
0079, decisions 64 to 69; the numbers in its "Measured: after the flight"). Both rules act only for a bot with no blade
carried, so the live kit and every kit with a blade flee, fight and go home as before.

The gauntlet's options for these rows: the kit `empty` (nothing, no food), `MOBS_HOME_WAIT=1` (a run whose mobs are all
gone goes on while the bot is out and not home yet), `MOBS_START_OUT=<d>` (the run starts d blocks east of the home
point), and in each 5 s track point the nearest mob's distance from the spot and the food.

### Why the skeleton row flips between legs

Traced tick by tick over ten `skeleton-4` runs, nearly every `home -> far` flip came with the nearest skeleton 22 to 24
off and none within 24 when the home leg began: `followRun` blocks the home leg while an archer is within 24, the home
leg starts the tick none is, and the way home walks back towards the skeleton that stood between the bot and home; at
24 the leg is blocked again. The home leg lasted a median 0.5 s and came about every 3 s (the 2 s leg hold). The rest
were `shooterHome` (a skeleton within 16 of home). After the first flight's minute nothing started another flight (no
skeleton within 16 with a line on the bot) and nothing took the bot home: it stood where the flight left it.

### What ends the pillager's chase

The pillager: `follow_range` 64, a target taken with `must_see` and kept 3 s out of sight, movement 0.35 (0.265 blocks a
tick measured), no `avoid_sun` (it does not burn), and it is made persistent when it takes the bot as its target
(`set_persistent`): no despawn by day or by night.

- **Daylight does not end it.** At noon the pillager followed every run.
- **Hunger makes it worse.** With no food the food fell to 6; from there the bot cannot sprint and its flight ticks moved
  0.212 to 0.218 blocks a tick against 0.250 before, the bolts came closer together, and every run died.
- **Distance does not end it.** The flight averages 0.24 blocks a tick over its minute (about 290 blocks) and the
  pillager walks at 0.265 when it walks; it keeps 12 behind because it stops to shoot.

So nothing in the world ends the chase: the bot needs food and a way to break it (a closed door, a blade).

### The way home rules (`PveController.rules`)

| rule | default | what it does |
|---|---|---|
| `jobHome` | **on** | Track RF5. A user process arms it when the bot is in the home area as it starts (`guardRadius` + `CHASE_EXTRA` of home) and it is no placing command; a placing command (`PLACING_JOBS`: `goto`, `come`, `follow`, `fly`) disarms it. Track RF48: the process is seen as it is added (`ProcessManager.onAdded`, before its first start, the body where the job starts), so a job of any length counts; the `JOB_HOME_EVERY` (20) tick poll alone missed one that started and ended between two looks (on a Realm an owner's `!unload` of 0.5 s at a field chest 22.5 off home, and the bot stood there 5 minutes), and judged where the body stood at the first look, not at the start. The poll still sees a process added while the bot was inactive. Every `JOB_HOME_EVERY` ticks the rest of the rule is looked at. Once no user process is left and nothing runs for `JOB_HOME_IDLE_MS` (60 s), a bot farther than `JOB_HOME_AT` (8, level) from home walks home as the home return (`returnHome`, `ifIdle`) when the way is clear and it is within `JOB_HOME_MAX` (256; farther: `staying here (more than 256 to walk)`, disarmed, so a far site is not walked back from) (the `backHome` checks: a walk home queued, the elytra flee, the night shelter, `homeWayBlock`). Log: `idle after <jobs>, N blocks from home: not home yet: <why>` once a reason, then the home return's line. Why: a `!mend` from home ends wherever its last ore step left the bot, and nothing took an idle bot back (`!mend` and some other jobs call no `returnHome`). The idle wait leaves room for a next command; the chores at home run within 8. Track RF45: this walk's gate counts a melee hostile only when it can come to the bot (`homeWayBlock(me, home, { reach: true })`, `walkerReaches`): one that hit the bot lately or flies always; else the path probe's verdict ("Path-reachable targets", the queue): no path, no hold; a probe pending holds within `PENDING_NEAR` (6) or while it has waited under `WAIT_MAX_MS` (15 s); a path holds when its length less `MOVED` is within 24. On a Realm (check 42) `idle after get, 13 blocks from home: not home yet: a hostile within 24` held for a zombie 23 off with no way to the bot. The flee's `backHome` and the heal's walk keep the plain rule (any melee hostile within 24). Track RF53: a home point over a low floor (the cell over a grass path, farmland or a bottom slab) is walked to its floor's node; on a Realm (check 49) the walk home to the cell over a grass path ended `unreachable` one block off (docs/dev/pathfinding.md "A block goal nobody stands in"). Track RF58: a user process added while this walk home is under way (`jobHomeWalk`) arms the rule again wherever the body stands, so the walk comes back once that job ends; on a Realm (check 54) an owner's gather 84 blocks out cut it, the far check (`guardRadius` + `CHASE_EXTRA`) left the rule unarmed and the bot stood there 133 s. And with `reach` an archer or a witch counts only when it has a line on the bot (`lineOfSight` from the eyes over the navigator's grid, as CT1's chore rule), and a melee walker whose path probe is still pending only while it has waited under `WAIT_MAX_MS`, then only within `PENDING_NEAR` and in sight; on the Realm a skeleton in the caves under the field held the walk home after a chore. A teleport (an operator's `/tp`, `!test cmd /tp`) is no job: it neither arms nor disarms the rule, so a bot put somewhere by a teleport after the rule's walk home stays there, as a placing command leaves it (Realm check 60: 26 min at a tp spot 22 blocks from home with `processes: idle`, the rule disarmed by its walk home 2 min before; the guard's walk home after its next fight took it back) |
| `backHome` | **on** | A flight on foot that starts within `BACK_HOME_ARM` (48) of home arms the way back (a later flight farther out keeps it armed). Once no job runs, the bot walks home as the home return (`returnHome`: the normal nav, 300 s at most) when the way is clear (`backHomeBlock`): no melee mob within `FLEE_SCAN` + 8 (24) of the bot, no archer or witch within `FLEE_SCAN` (16) of it, and none within `SHOOTER_HOME` (16) of home or `SHOOTER_WAY` (16) of the way there, the ones out of view counted 60 s where they were last seen (`SHOOTER_MEMORY_MS`). Home (within `BACK_HOME_AT`, 3), a death, a command, `stop()` or 10 min after the flight (`BACK_HOME_MS`) disarm it; a new flight pre-empts the walk and arms it again. Nothing is looked at while a job runs (the flight's own first tick on the home point would disarm it otherwise). In the flight, the home leg is not taken past an archer or a witch on the way at any health (`shooterWay` alone acts at low health only). Log: `flee: not home yet: <why>` once a reason, then `flee: nothing near: returning home to x y z` |
| `followHome` | off | While an archer follows (within 24), the flight may take its home leg when home is ahead: every archer and witch known is at least `FOLLOW_HOME_LEAD` (4) farther from home than the bot and none is on the way (`homeAhead`); that leg asks the walk to close the gates and doors it opens behind it (`closeDoors`). Guard does not start a fist chase of such an archer. Log: `flee: home ahead of every archer (health H): home, closing the doors behind`. Off: it helps only behind a door the walk does close, which the bot cannot know of a home, a flight's re-plan drops the close, and on open ground home is where the pillager catches up |

With the pillager following, `backHome` changes nothing: the walk comes once the pillager drops back.

**At home, and what holds a walk home (Track RF7).** After jobs that work the home chests only (`HOME_CHEST_JOBS`:
`chests`) `jobHome` counts the bot home within `homeChestRadius` (16), not 8: the chests are part of home, and a scan
that ended 13 blocks out among them armed a walk home (`jobHomeAt`). Track RF46: `unload` is no longer one of them: an
unload ends at the last chest it used, which may be a field's chest out of the home area, and an owner's `!unload` that
ended 23 blocks off home left the bot there; it walks home after it as after `!put`. For both walks home an archer or a witch
near home holds the walk only when it could shoot a body standing there (`shooterSeesHome`: in sight of the eye at
home), and one near the way only when it sees the way at its nearest point (`shooterOnWay(..., sight = true)`; the
flight's own checks keep the old rule). A skeleton shut in a room of the house above home (a floor between) held a walk
home for 7.5 minutes on a live world. A wait for such a shooter lasts at most `HOME_SHOT_WAIT_MS` (2 minutes): then the
log says once `flee: not home: <why> for 2 min; staying here (the guard or a player can clear it; !home go walks
anyway)` (jobHome: `idle after <jobs>, N blocks from home: staying here: <why> for 2 min (...)`) and the rule is
disarmed. A melee mob near the bot still holds the walk without a limit (it is a fight, not a wait).

**No far walk home (Track RF62).** Every walk home the bot makes by itself has `jobHome`'s bound: `returnHome`
(tasks/pve.ts) walks no farther than `JOB_HOME_MAX` (256, level) unless its caller gives its own `walkMax` (the trip
home after a respawn: `RESPAWN_WALK_MAX`, decision 0168). Past it the result is `far: N blocks from home, more than 256
to walk`, the log says it each time and the owner hears it once per home point until a walk home within the bound
(`homeTooFar`, `homeTooFarLine`: `home is 400 blocks off, too far to walk (more than 256): staying here; !home go walks
there`). The flight wrapper (chat/commands-fly.ts `homeTrip`) flies such a trip when a flight covers it, and a part
flight only when the walk it leaves is within the bound; else the same line with why it does not fly. `!eggs` and
`!breed` hand the job's start to their walk home and walk only from within `HOME_RETURN_NEAR` (64) of home, and
`placeFurnace`'s walk home has the bound too. `!home go` is the owner's and walks any way. On a Realm `!breed` and
`!eggs` at a base 20 000 blocks out set off home at once (`food: returning home`).

`!stop` (`stopCommands`) disarms `jobHome` and `backHome` and holds the chores and the home return for
`STOP_QUIET_MS` (5 minutes, the process manager's `quiet`, decision 0012 addendum 2026-12-09): a walk home these rules
would start waits until a command starts work, `!resume`, or the 5 minutes end. Guard, flee and night are not held.

### The way home check of `followRun`

`followRun` first shut the home leg while an archer stood within 24 of the bot. An archer just past 24 that stood towards
home let the leg start, and its first blocks walked back within 24 of it: the next look shut the leg again (the
skeleton flips above). Now the leg stays shut while an archer is within 24 of the bot or of the way home
(`archerNearWay`: the level distance to the line from the bot to home); one beyond the bot, away from home, does not hold
it. The log line reads `flee: pillager following at D: not to home while it is within 24 of the way`.

### Not taken after the flight

- **Ending the flight once no archer follows within 24.** The first `backHome` also ended a flight on foot that was out of
  danger with no archer within 24, so that the home return (with its checks) and not the flight's home leg took the bot
  back. With skeletons it made things worse: each flight ran 17 blocks, ended, and a skeleton that had kept following
  came within 16 in sight 3 s later and started the next one. Removed: the flight runs its minute as before.

### Checking the way home on the Realm

`backHome` is on with the update; `followHome` is off. The live kit carries a blade, so neither changes what it does: by
night, near home, `!test mobs mixed8 5` and `!test mobs pillager 5` give no `flee: nothing near: returning home` and no
`flee: not home yet` line, every run alive.

To see `backHome`, the blades (swords and axes) go into a chest first, nothing else changed, the bot at home by night:

- `!test mobs skeleton 3` (or a skeleton or two met in the open): a flight from home (`flee: no blade with an archer in
  sight`), `flee: an archer or a witch within 16 of the way to home: staying out at health H` while one stands between,
  and at the minute's end `flee: gave up (60 s)`. Then, while a skeleton stays near, `flee: not home yet: an archer or a
  witch within 16 of the way home` (or `of home`), and once none is, `flee: nothing near: returning home to x y z` and
  the bot walks back (the test servers: 8 of 10 home, 10 s a median after the walk started, no damage on the walks).

`followHome` is a switch of `PveController.rules` (`PVE_RULES_DEFAULT`, no chat setting): trying it there takes a build
with the switch on, a home with walls and a gate, and a pillager met outside with home ahead of the bot: `flee: home
ahead of every archer (health H): home, closing the doors behind`. Watch whether the gate is closed after it.

Tests: `test/unit/skills/m10-rules.test.ts`, `test/e2e/pve-m10.test.ts` (the walk home on bds-pve).

## Healing at home after a flee

`tasks/heal-home.ts`, a PvE rule (`PveController.rules.healHome`, on), decision 0139. A night of flees took a bot from 13.5 to
1.0 health: each flight, on foot or by elytra, ended on "safe ground" in another direction, and between them a job or a chore
took the body on from wherever it stood. `backHome` walks home only after a flight that began within 48 of home with no
blade, and only with nothing else running. The rule:

- **Armed** by every flee start (the flight on foot's episode, an elytra flee that took off).
- **While the health is under the flee's recovery mark** (`fleeHealth` + 6, 14 by default), the body goes to the nearer of
  the shelter and home within 400 (`HEAL_FAR`) and holds there until the health is back over the mark or 3 minutes have
  passed (`HEAL_HOLD_MS`). Arriving at the other of the two (the flee's own walk often ends at the shelter) counts.
- **Its rank**: an auto process at `PRIORITY.user + 1` (41): a job or a chore waits (the build resumes after), a flee or a
  guard fight pre-empts it, the food stock (42) may refill from the home chests while it holds.
- **The walk** starts only when `backHomeBlock` is clear (no melee hostile within 24, no archer or witch within 16, none near
  the place or the way); until then the body stands where the flee left it. It never flies.
- **The owner first**: a command given after the flee disarms it, and so does a follow, a come, a flight or a portal trip
  that runs; 10 minutes after the flee it is disarmed anyway (`HEAL_ARM_MS`).
- **Bites**: the flight on foot also eats under the recovery mark with the food under 18 (when a bite's clearance holds), not
  only under health 10: without 18 food there is no regeneration.
- **The flight on foot's far legs keep near home**: with a home within 400 of where the flight began, a far leg's `runAway`
  goal also asks for a cell within `FLEE_TETHER` (64) of home, or within the flight's start distance when that was farther
  (sideways or nearer home, never farther out). A tethered leg that finds no way drops the tether for the rest of that flight
  (`flee: no far leg within ... of home: untethered`): the tether never takes the last way out. The first leg away (12 from
  every threat) is never tethered. On a test server a night of archers took the flights 161 blocks from home without it (six
  flights, each giving up after 60 s and ending farther out).

## Packets

BDS 1.26.60.6, verified.

- **Locator bar** (`tasks/process/locator.ts`): for every other player the server sends
  `player_location { entity_unique_id, type: 'coordinates', position: <eye, feet + 1.62> }` and
  `locator_bar { waypoints: [{ group_handle, waypoint: { update_flags, visible, world_position: { position, dimension_id },
  texture_path, icon_size, color, client_position_authority, actor_unique_id }, action: add | update | remove }] }` at the
  join and when the player moves (seen at 20, 120 and 300 blocks; the first one at a join has y 32769.6 and is ignored).
  `player_list` `add` records map the username to `entity_unique_id`. The updates are coarse: after a teleport the reported
  position was once 16 blocks short of the real one, small moves (1 block steps) sent nothing, and `type_hide` comes when the
  player enters the entity range (the last position is kept). After teleports BDS sometimes sends no locator update at all;
  a fresh join is reported again. `!come` therefore walks to the last known position and re-aims at the tracked player once
  it is in range (at most 4 legs); `I cannot see Steve` only when nothing was ever reported.
- **Attack**: `inventory_transaction` `{ transaction: { legacy: { legacy_request_id: 0 }, transaction_type:
  'item_use_on_entity', actions: [], transaction_data: { entity_runtime_id, action_type: 'attack', hotbar_slot, hand:
  'main_hand', held_item (the wire item as the server sent it, air when empty), player_pos (eye), click_pos: {0,0,0} } } }`,
  preceded by `animate` `{ action_id: 'swing_arm', runtime_entity_id: self, data: 0, has_swing_source: true, swing_source:
  'attack', hand: 'main_hand' }`. The server checks reach and the 10-tick hurt invulnerability; it does not check the view
  direction strictly (the bot faces the target anyway). An iron sword did 6.9 per hit on zombies and skeletons (they wear
  nothing), 7.0 on creepers; 3 hits kill a 20-health mob. Knockback pushes the mob 2 to 4 blocks per hit. No attack packet
  was ever rejected for reach or view (decision 0011 "Measured").
- **Mob health**: `add_entity.attributes` (`minecraft:health` value/max) and `update_attributes` for the mob's runtime id
  after every change (`current`).
- **Hurt / death**: `entity_event` `hurt_animation` with `data` 2 for a melee hit, 7 for fire; `death_animation` on death;
  the entity is removed about 1 s later. `data` is the damage cause (ActorDamageCause: 5 a fall, 9 drowning ...). One
  for the bot's own runtime id is kept (`MobTracker.takeSelfHurt`, within 1 s, taken once) and names the cause on the
  movement log's health line (`health 19.2 -> 19.0 (attack)`, `damageCauseWords`); with none the line says `(fall)` only
  after a landing from over 3 blocks within 20 ticks, as before (Track RF14: a drowned's hit was logged `(fall)`). The
  bot's own event comes before its health in the same batch (`update_attributes`, sometimes on the next tick), so the
  attacker guess looks at it (not taking it): a mob is guessed only when the cause is a mob's (`MOB_DAMAGE_CAUSES`: an
  attack, a projectile, magic, an entity's blast, thorns, a ram, a sonic boom) or when no cause came; a fall, suffocation,
  fire or lava names no mob and pve's line says the cause (`pve: took 0.7 damage (suffocation)`, a fall with its height),
  and a mob guessed for a mob's cause says it too (`(projectile: probably skeleton #12, ranged)`; Track RF33: a
  projectile only on a mob that shoots one, Track RF35: an entity's blast only on a creeper, a ghast or a wither, since
  Realm check 35 logged a creeper's blast as `explosion: probably skeleton`; a creeper gone with its blast leaves no
  guess and no mob is named); a drowning is the
  server's word when it sent one (Track RF15: a fall beside a skeleton was `probably skeleton #75902, ranged` and made
  guard say the skeleton hit it, a suffocation in a floor `probably drowned #30342, ranged`). The bot's own poison (`poison`
  rule) is told by the server's cause first too: a drop of 1 or less while poisoned is the poison only when the cause is
  `magic` (a poison tick's) or none came; a fall under poison is the fall (Track RF16: `took 0.2 damage (poison, 31 s
  left)` while the movement line had `(fall)`).
- **Targeting**: `set_entity_data` `target_eid` = the target's **unique** id (start_game `entity_id` for the bot) when a mob
  starts chasing; 0 when it stops.
- **Creeper fuse**: actor flag `ignited` in `set_entity_data` `flags`.
- **Player positions**: `add_player.position` is the **feet**, `move_player.position` the eye (feet + 1.62). The entity
  tracker stores the eye for both (bot/src/world/entities.ts).
- **Script API `Entity.id`** equals the entity's unique id, so e2e tests map truth entities to tracked runtime ids by
  `uniqueId`.
- Own damage arrives as `update_attributes` (self, `minecraft:health`) or `set_health`.

## Truth requests

`packs/truth/src/combat.ts` and `packs/truth/src/shield.ts`:

| Command | Reply |
|---|---|
| `stance player` (`shield.ts`) | `{ name, isSneaking, offhand: { typeId, amount, damage, maxDurability } \| null, health, tick }` |
| `blocklog [sinceTick] [player\|*]` | `{ now, events: [{ tick, kind: melee\|projectile, player, sneaking, attackerId, attackerType, projectile, shieldDamage }] }`: every mob melee hit (entityHitEntity) and projectile reaching a player, blocked or not, with the stance and the offhand shield's durability damage one tick later |
| `combatlog [sinceTick] [player\|*]` | `{ now, events: [{ tick, kind: hit\|trigger\|explosion\|projectile, player, entityId, typeId, item, selectedSlot, eventId, distance, location, players }] }`: melee hits by players with the item in the selected slot at that moment; every creeper behaviour trigger with the nearest player's distance; explosions with the players within 16 blocks; projectiles hitting a player with the shooter and distance |
| `held player` | `{ name, selectedSlot, typeId, amount }` |

## Tests

```sh
pnpm --filter bot exec vitest run --project unit combat follow pve targeting hotbar-moves   # fakes only
node scripts/bds.mjs --profile pve up && node scripts/bds.mjs --profile pve pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve           # combat + creeper + follow + night (~6 min)
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e pve-combat pve-creeper --silent=false   # the combat gate (~3 min)
BDS_E2E=1 BDS_PVE_NIGHT=1 pnpm --filter bot exec vitest run --project e2e pve   # with the night run (opt-in)
```

Unit tests on fakes: `bot/test/unit/skills/{combat,follow,pve}.test.ts` (`pve-fakes.ts`);
`bot/test/unit/skills/{targeting,combat-survive,hotbar-moves,hotbar-moves-full}.test.ts` (`combat-fakes.ts`; `-full`: the
puller with a full inventory); `bot/test/unit/skills/combat-v3.test.ts` (re-targeting, crowd, shield);
`bot/test/unit/skills/targeting-walls.test.ts` (path-reachable targets, fakes and a generated flat world);
`blade-strike.test.ts`, `creeper-reach.test.ts`, `archer-lists.test.ts`, `flee-fly.test.ts`; `skills/work-guard.test.ts`,
`creeper-rise.test.ts`, `work-archers.test.ts`; `bot/test/unit/flee-readiness.test.ts`, `night-bed.test.ts`,
`skills/sleep.test.ts`, `afk-processes`, `food-safety.test.ts` (`healHome`); `bot/test/unit/rf48.test.ts` (`jobHome` armed
at a job's start: a job that starts and ends between two looks, the start's position, a short placing job, the
manager's `onAdded`).

E2e files: `bot/test/e2e/pve-{combat,follow,night,creeper}.test.ts` with `pve-truth.ts` on bds-pve;
`bot/test/e2e/pve-crowd.test.ts`, `bot/test/e2e/pve-walls.test.ts`, `bot/test/e2e/early-creeper.test.ts`;
`bot/test/e2e/gaunt-{come,flee,trip,sleep}.test.ts` with `gaunt-truth.ts` on bds-gaunt; `bot/test/e2e/rf48-unload-home.test.ts`
(`RF48_CYCLES`, `RF48_BEFORE=1`) on bds-home: `!unload` at a chest 20 off home, the job about 0.1 s,
then the walk home.

- `pve-combat`: 3 zombies one after another (each checked dead on the server, hits counted from `truth:hurtlog`), a skeleton,
  a creeper (0 explosion damage), guard (zombie 10 blocks from home, fight, back home), flee (health set to 5 with a zombie
  near, run to the shelter 14 blocks away), `!kill player` / `!kill <name>` refused with a second client next to the bot, and
  the combat skill refusing that player directly; the server's hurt log shows no damage to it. A sword only in
  main-inventory slot 20 (beef in slot 0) moved into the hotbar before the first strike (every server-side hit shows
  `minecraft:iron_sword` in truth:combatlog, truth:held afterwards); guard with a phantom summoned 12 blocks up (the bot stays
  within 3 blocks of home for 8 s) and a zombie walking up meanwhile (killed); 5 skeleton duels in full iron armour (worn by
  the survival kit), each in its own spot, arrow hits counted by the bot and by the server (`PVE_SKELETON_RUNS`, default 5);
  the weapon pull with every slot full.
- `pve-creeper`: the fuse distance and explosion damage measured (bot standing still, put 4 and 5.5 blocks from the lit
  creeper), 5 creeper duels at full health without armour (`PVE_CREEPER_RUNS`, default 5; survival required, damage, fuse
  triggers and explosions reported per run), and a creeper at health 8 (`creeper_avoided`, no strike, at least 8 blocks away
  by the server, `wantsFlee` true). Every creeper gets a fresh spot 24 blocks from the last; the ground is restored (dirt,
  grass, air) at the end.
- `pve-combat` re-targeting: on / off alternating (`PVE_RETARGET_RUNS`, default 5 each; zombies with resistance
  `PVE_RETARGET_RESISTANCE`, default 1): two zombies 2 blocks apart with the bot between them (both die, the fight switches at
  least once, not worse than the single target beyond noise), and a zombie behind the bot while it is sent at one 8 blocks
  away (fewer hits than the single target). Hits from truth:hurtlog. The zombies' own gear is taken off (`PVE_FLANK_GEAR`:
  `strip`, the default; `keep`; `diamond` on the first zombie) and the bot's health is kept at 12 or over while a pair runs,
  so the flight on foot never takes the body out of the fight being measured; each line gives the bot's hits on each zombie.
- `pve-m6`: no blade and a pillager 7 off with `bareArcher` off and on (on: the flight starts before a second bolt and no
  fist strikes it; off: guard chases it with a fist), and a stone sword at 11 health with three skeletons in sight with
  `volley` off and on (on: the flight starts; off: it does not).
- `pve-crowd`: crowd rule (health 10, 4 zombies: `crowded`, then a flight); 3 zombies at health 11 in iron armour with the
  rule on / off (`PVE_CROWD_RUNS`, default 3; damage, deaths, kills, flights in 45 s); shield into the offhand and blocking a
  zombie (truth:stance, truth:blocklog); skeleton duels with / without the shield (`PVE_SHIELD_RUNS`, default 5;
  `PVE_SHIELD_SKELETON_RESISTANCE`, default 2); creeper duels with the shield (`PVE_SHIELD_CREEPER_RUNS`, default 3; 0
  explosion damage). About 12 min.
- `pve-walls`: during a `!goto` 30 blocks along a route, guard on, iron armour: (a) a zombie 4 blocks away in a closed 3-high
  glass pen (arrives within 40 s, 0 fights, the zombie on the ignore list with a reason), (b) the pen beside the route with a
  1-block window (arrives within 40 s, every fight starts with the zombie within reach), (c) a zombie in the open walking up
  (fought and killed, then arrives). Prints the probe costs. `PVE_WALLS_OLD=1` runs it with `guardReach 0` and
  `guardWhileWalking all` for comparison (measurements only). About 45 s.
- `pve-m5`: how far the server sends a skeleton (24 to 104 along x; 24 must be sent); `shooterWay` off and on at 3 health 40
  from home with a zombie 13 to the side and a skeleton beside the way (off: the bot comes within 20 of home; on: never within
  28 of home nor 16 of the skeleton); `poisonBite` (`biteHeld` false, true once the server's poison is on the bot with a witch
  20 off, false with the rule off, false once the poison is cleared). Each side ends with full health and no flight running.
  About 70 s. Unit: `m5-rules` (the way's geometry, the memory, `witchCrowd` with and without a netherite sword, `biteHeld`),
  `test-death` (which death is a mob's). Every pve suite starts each case on a clean spot (`cleanSpot`, pve-truth).
- `pve-follow`: a pig with slowness 255 teleported 3 blocks every 2 s for 102 blocks; a second client (a real offline player,
  an owner) types `!come`, `!follow`, `!status`, `!stop`; leaving view (a 400-block teleport) -> last known position ->
  waiting -> resumed.
- `pve-night`: natural spawning and the daylight cycle on, time 16000, guard radius 16 at home for 6000 ticks; 0 deaths
  required. Opt-in with `BDS_PVE_NIGHT=1` (the bot once died in a crowd under machine load before armour and food came);
  `BDS_PVE_NIGHT_TICKS` and `BDS_PVE_NIGHT_START` change it.
- `pve-rules` (server rules), `gaunt-probe`, `pve-m1` (tasks under attack, friendly fire), `pve-testmobs` (`!test mobs`,
  `bare`), `early-shaft`, `early-creeper`, `early-mine` (`witchlive`, `pillar`, `archers`, `door`, `parched`), `gaunt-mobs`
  (the gauntlet), `gaunt-dodge`, `gaunt-fleefly`, `core-process` (the hold case).

Every run uses its own random 256-block cell from x, z = 8192, random truth request ids and a per-run summon tag; summoned
mobs are removed at the end (`truth:killmobs`), the night run also clears every non-player entity within 96 blocks of home.

### The survival policy on bds-gaunt

```sh
pnpm --filter bot exec vitest run --project unit flee-readiness night-bed sleep pve afk-processes
node scripts/bds.mjs --profile gaunt up && node scripts/bds.mjs --profile gaunt pack
BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e gaunt- --silent=false     # ~12 min (the gauntlet: 5 runs)
```

Env: `GAUNT_BDS_HOST` (127.0.0.1), `GAUNT_BDS_PORT` (19188), `GAUNT_BDS_CONTAINER` (bds-gaunt), `GAUNT_RUNS` (5),
`GAUNT_VERBOSE=1`. Every run uses a random 256-block cell from x, z = 24576, random truth ids, a per-run summon tag,
`--no-config` values (waypoints and settings in memory), and removes its mobs, drops and blocks at the end.

- `gaunt-come` (a): the gauntlet. A second client (owner) 80 blocks away; iron armour, iron sword, 8 bread, guard 16,
  midnight; 6 zombies and 2 skeletons summoned 10 to 15 blocks ahead as the bot passes marks 5, 20, 30, 45, 55; `!come`; per
  run: arrival time, damage (truth hurt log), fights, kills, flees, lowest health. Required: 5 of 5 alive at arrival. The
  harness reconnects the player when BDS stops reporting it.
- `gaunt-flee` (b): a ring corridor, home behind a slowed zombie, health 7, no food: the distance to the zombie and to home
  grow first, home within 60 s (two rings).
- `gaunt-trip` (c): food 6, `!come` from 30 blocks: `(eating first)`, `preparing: eating`, food 20 without moving, then the
  walk; at night without a chestplate `!come` refused, `!come now` goes.
- `gaunt-sleep` (d): [../survival.md](../survival.md) "Sleep".

The numbers: decision 0018 "Measured". Manual check left for the Realm: `!come` and `!follow` from the owner's own client
(the e2e uses a second offline client, which is a real player entity to the bot), and a night with `--guard 16`.

## Known limits

- **The bow** (`mobBow`, off; "The bow") shoots standing only, never on a walk or a flight, picks up none of its arrows
  (only those it walks over, up to 64), and was measured on built test ground only; phantoms are mostly missed (they circle
  out of the line). The water model is the drag only: a drowned that swims deeper than the shot allows is left, and
  currents are not counted. The walk to a place with a line looks 12 blocks round and takes the walk's way (no digging,
  no placing); a place whose walk failed is not offered again for `STAND_REFUSED_MS` (2 min, Track RF33: the same rim
  cell out of a pit was picked every 10 s). Track PF2: the walk has a near walk's bound (`maxWay: nearWay(...)`,
  decision 0127), so a place no short way reaches ends `unreachable` within a few ticks (Realm: 9 identical searches of
  234 000 nodes, then the walk's 15 s timeout, for a place 6 blocks off), and the next place with a line is walked to
  while the mob has walks left (`STAND_MOVES` 2, the failed one counted): `bow: zombie #12: no short way to x y z
  (unreachable); another place next`; a walk that ran its time still gives the mob up `BOW_GIVE_UP_MS`; it does not climb or tower for a line, and the mob that falls off its pillar away from the bot is the
  sword's again, beyond guard's radius if the walk took the bot back. During a job or guard's fight it shoots only a
  threat to the body (Track BW3): an archer shooting at a walk is shot after its first hit, and a melee mob out of the
  sword's reach beyond guard's radius is left, as is one whose only line is from beyond it (a zombie at the far edge of a
  pillar's top). The edge clearance (`ARROW_CLEAR`) was measured on a pillar's top edge
  only, not on leaves, fences or slabs. A phantom is shot only diving at the bot or near and hurt (Track BW4): one that
  circles high is left to the sword's or the reflex's strike when it dives, and the dive was measured on BDS's summoned
  phantoms (the Realm's may swoop differently); a creeper whose only line is from farther than 15 is not walked for. No critical hits (no jump attacks). Sprint knockback is used against creepers only.
- The fight's shield is raised only inside fights (not while walking or fleeing; idle only with the reflex's idle shield),
  the archer's shot is predicted (61 ticks, measured for skeletons on normal; other archers and other difficulties may
  differ), and it covers the front only. Sneaking slows the approach to an archer while the shield is up. Re-targeting does
  not reduce hits when both zombies are next to the bot (knockback keeps them off either way); see "Re-targeting within
  reach".
- Eating and armour come from the survival kit ([../survival.md](../survival.md)); the flight on foot eats when 8 clear,
  trip readiness before long trips. Health regenerates slowly (food 18 or more); a recovering bot runs from melee hostiles
  within 12 for up to a minute, so a guard bot at 8 to 14 health does not defend home.
- A guard fight once stayed on its target while another zombie hit the bot (10 hits in 13 s from a second zombie); the fight
  re-targets a mob within reach since ("Re-targeting within reach"). A flight from a zombie at 1.6 blocks takes 1 or 2 more
  hits before the sprint pulls away.
- `!follow` / `!come` beyond about 75 blocks use the locator bar; a player in another dimension (or with the locator bar off:
  gamerule `locatorbar` false) stays `I cannot see Steve`.
- Melee-range steering (the last 3.5 blocks) does not avoid holes or lava; the navigator handles everything farther. Flying
  mobs are fought only within reach. A ground mob not within reach needs a probe path of at most `guardReach` blocks; the
  probe never digs or pillars, so a mob reachable only that way is left alone, and one in a cave below the probe's 4 000 nodes
  counts as unreachable. During walks guard leaves mobs farther than 6 path blocks alone (`guardWhileWalking`). The stall
  watchdog also ends a fight on a mob that keeps its distance for 3 s.
- Creeper hit and run walks the bot 8 blocks back and forth (about 100 ticks per creeper); in a crowd the retreat can meet
  other mobs. Cover from archers ignores leaves and glass panes as cover and walks the navigator's path to it (possibly
  through the line of fire).
- Endermen are neutral: guard ignores them until one hits or targets the bot.
- While running away the bot does not face the attacker.
- `!follow` overrides the night shelter until `!stop`.
- The dodge falls off cliffs on real ground (arrow knockback near an edge, nav's run away takes hurting falls); a bare-handed
  bot at night still dies running at low health; the elytra flee needs open sky and 3 rockets and does not glide down from a
  ledge without them (decision 0079 "Open points: the reflex judged", decision 0086 "Open points").
