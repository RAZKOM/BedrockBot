# 0011: PvE and follow: melee only, players refused at the lowest layer, guard as an interrupting episode

Date: 2026-10-29. Status: accepted (PLAN.md tasks 7.4, 7.5 and the command part of 7.6). Server: BDS
1.26.60.6 (`bds-pve`, flat world, difficulty normal, truth pack). Details and numbers:
[../pve.md](../pve.md).

## Decisions

1. **No PvP, enforced in the combat skill, not only in the commands.** `CombatController.fight` and
   `attack` refuse any entity of type `minecraft:player` or with a username (`refused_player`), and
   the per-tick fight loop re-checks before every strike. Every target list in tasks/pve.ts skips
   players too, and `!kill` refuses `player`, selectors and the name of any tracked player with a
   clear reply. A bug in target selection can therefore not hit a player: the packet is never built.

2. **Melee with a held weapon, nothing else.** Attacks are `inventory_transaction`
   `item_use_on_entity` / `attack` plus an `animate` swing, on a 10-tick cadence (the mob's hurt
   invulnerability; Bedrock has no attack cooldown). The best hotbar weapon is selected once per
   fight (sword > axe > anything). No bow, shield, armour or potion handling: they need item use
   timing and inventory management that the Realm goal (survive the night on normal) did not need
   in the measurements (0 to 5 health lost per mob with an iron sword).

3. **The navigator approaches, the controller steers the last 3.5 blocks.** Far away the fight uses
   a `near` goal (radius 2.5) re-planned when the target moved 1.5 blocks; within 3.5 blocks on the
   same level it cancels the navigator and steers yaw/pitch/forward itself every tick, because the
   path follower owns the yaw and Bedrock movement is yaw-relative (facing the target and walking
   along a path cannot both hold). The cost: in melee range the bot does not avoid holes. Accepted
   for now (melee range only; the navigator handles everything farther).

4. **Creepers: run when the fuse is lit, else hit and back off.** With the `ignited` flag set and the
   creeper within 7 blocks, the bot runs straight away and waits until the fuse has been out for 10
   ticks; after each strike on a creeper it backs off for 8 ticks. Measured: killed with 3 hits and
   no explosion damage.

5. **Guard is an episode that interrupts the foreground behaviour and resumes it.** The owner's
   behaviour (idle, follow, come, a goto, kill) is the foreground; a guard fight or a flight is an
   episode that suspends it (follow stopped, goto cancelled with its promise kept open) and resumes
   it when no threat is left in range. `!goto` and `!home go` go through this layer (tasks/registry.ts
   `task.goto`), so a zombie on the way does not turn into a `goto: interrupted` reply. An idle bot
   with a home walks back home after a fight.

6. **The night shelter wins.** While night safety wants the shelter: inside it, guard only defends in
   place (hostiles within reach, no walking); on the way there neither guard nor flee interrupts
   (interrupting would count as a failed retreat, measured in the first flee run). Conversely, while
   a PvE behaviour owns the movement, night safety pauses (`inactive`), so the two never fight over
   the navigator. An explicit `!follow` therefore keeps the bot out of the shelter until `!stop`.

7. **Flee is simple.** Below `fleeHealth` (8) with a hostile within 16: run (sprinting) to the
   shelter, else home, else 12 blocks straight away from the nearest hostile; while the health stays
   low guard only defends in place. The bot does not keep facing the attacker while running (the
   navigator owns the yaw); it faces it again when it stops. No eating yet (PLAN.md 7.7), so health
   only comes back through natural regeneration while food is 18 or more.

8. **Mob state is kept beside the world model, not in it.** `MobTracker` (skills/combat/hostiles.ts)
   keeps health, the creeper fuse, `target_eid`, hurt and death animations per runtime id from its own
   packet subscriptions. `EntityInfo` keeps its shape; the only world-model change is that
   `add_player` positions (feet on the wire) are stored as eye positions like `move_player`'s.

9. **Follow re-plans on target movement, not on a timer**, and after a teleport followed by leaving
   view it goes to where the target was before the jump (a 400-block teleport is not a place to walk
   to), then waits there.

## Measured

On bds-pve (normal difficulty, iron sword only, no armour), from the e2e runs (`truth:hurtlog` is the server's own record
of every hit; the tests in [../dev/pve.md](../dev/pve.md) "Tests"):

| What | Result |
|---|---|
| Zombie, summoned 6 blocks away, iron sword | killed in 38 to 64 ticks (1.9 to 3.2 s, approach included; 12 kills over 4 runs), always 3 hits of 6.9; 3 attack packets per kill in the last runs (3 or 4 in the first: a 4th fell into the 10-tick invulnerability or behind the knockback); health lost per zombie 0 to 3 (one zombie hit, 3 on normal) |
| Skeleton, 10 blocks away | killed in 69 to 107 ticks, 3 hits; 0 to 5 health lost (arrows while approaching) |
| Creeper, 6 blocks away | killed in 108 to 127 ticks with 3 hits, 0 explosion damage (it never got to light its fuse within 7 blocks; the run-away path is unit-tested) |
| Guard, zombie summoned 10 blocks from home | fight started 0.3 to 0.5 s after the summon, zombie dead after 3.8 to 4.1 s, bot back home after 6.5 to 8.2 s, 0 damage |
| Flee, health set to 5 with a husk 5 blocks away | `fleeing` 0.7 to 0.8 s later, inside the shelter 14 blocks away after 3.5 to 3.8 s |
| Follow a pig teleported 3 blocks every 2 s, 102 blocks | distance before each teleport max 3.04, mean 2.93 (limit 4), 1 correction |
| `!come` from a second client 21 blocks away | within 1.8 to 2.3 blocks after 3.9 to 4.4 s |
| `!follow` while the owner jumps 8 blocks every 3 s | 2.84 to 3.03 blocks 3 s after each jump; a 400-block teleport -> `lost` -> `waiting` 0.9 blocks from the last position, resumed when the owner came back |
| Night, guard r=16 at home, natural spawning, 6000 ticks from 16000 (4 runs) | 0 deaths in every run; 3 to 7 kills per run (zombies, skeletons, spiders, a creeper), min health 8 to 16, damage taken 4 to 16 (skeleton arrows, zombies when two came at once); every attack packet accepted (9/9, 12/12, 18/18, 24/24) |
| Attack packets accepted | 100 % in the night runs; 3 of 4 in duels (an early repeat inside the invulnerability window); no packet was ever rejected for reach or view |

## Addendum (2026-12-08): an idle bot goes home after a chase or a job from home (Track RF5)

On the live world the idle bot was found guarding 57 blocks from home, 43 hours after a job started at home. Two ways
leave it out: a guard fight walked home only when it ended within the home area (`guardRadius` + 16 of home), so a chase
that ended past that left the bot where it stood, and the next fight was centred on the bot; and a job started at home
(a `!mend`'s ore steps) could end away from it with nothing taking the idle bot back. Decided: a guard fight that started
in the home area walks home from wherever it ended (one that started far out still does not send the bot home: it is
not sent 1 400 blocks home), and a job that started in the home area and left the bot more than 8 blocks out walks it
home after 60 s idle with the way clear, up to 256 blocks out (rule `jobHome`, on). The owner's placing commands (`!goto`, `!come`, `!follow`,
`!fly`) are left alone: the bot stays where it was sent. No setting changed. Measured: unit (m10-rules.test.ts, 5 cases,
all fail on the base source). Details in [../pve.md](../pve.md) "Guard" and [../dev/pve.md](../dev/pve.md)
"Foreground and episodes", "The way home rules".

## Addendum (2026-12-09): a shooter holds a walk home only when it could shoot there, and for 2 minutes at most (Track RF7)

On the live world two skeletons inside the house above home held the walk home for 7.5 minutes: an archer within 16
of home counted whatever stood between, and the wait had no end. An unload that ended 13 blocks out among the home
chests armed `jobHome`'s walk home. Decided: for the walks home (`backHome`, `jobHome`) an archer or a witch near home
counts only in sight of the eye at home, and one near the way only in sight of the way's nearest point; such a wait
lasts at most 2 minutes, is said once and disarms the rule (`!home go` walks anyway); after jobs that work the home
chests the bot is home within `homeChestRadius`. The flight's own shooter checks are unchanged. Measured: unit
(m10-rules.test.ts, 4 cases, fail on the base source). Details in [../pve.md](../pve.md) "Back home with no blade" and
[../dev/pve.md](../dev/pve.md) "The way home rules".
