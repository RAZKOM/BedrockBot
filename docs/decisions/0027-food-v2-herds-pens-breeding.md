# 0027: Food v2: herd marks beside the world cache, pens by flood fill, breeding over the mob click

Date: 2026-10-30. Status: accepted (Track AF, wave 8). Server: BDS 1.26.60.6 (`bds-food`, flat world,
difficulty easy, truth pack). Details and numbers: [../food.md](../food.md) "Herd memory", "Pens",
"Breeding", "Measured (food v2)". Builds on [0019](0019-food-gathering.md).

## Context

Food gathering (0019) stopped at 48 blocks from the bot, killed animals without ever replacing them
(`foodLeave` was the only brake), and could not tell the owner's farm animals from wild ones, so the
Realm bot runs with `autoFood` off. The owner wants the bot to feed itself without emptying the farm,
and the farm to grow back.

## Decisions

1. **Herd marks are a sidecar of the world cache, not block marks.** Block marks live in the chunk
   summaries and are rebuilt from the blocks whenever a column loads (the ore memory had to carry its
   `seen` flag across that rebuild, 0021); an animal is not a block and moves. One mark kind, one per
   16-block cell and dimension (mean position, adults and babies per kind, wild and penned, time),
   stored as `herds.json` beside the region files and written with the cache's flush
   (`WorldCache.herds`, four small lines in cache.ts, one optional field on `CachedTerrain`). Without a
   cache the same store lives in memory. Marks are rewritten from the entity tracker once a second and
   dropped when the bot is within 32 blocks and the tracker shows the cell empty for 2.5 s (the
   tracker keeps cows to about 80 blocks, measured).

2. **Remembered herds extend the hunt, not replace it.** The tracker within 48 blocks first (as in
   0019); only when that is exhausted does the job walk to the nearest mark within 200 blocks that
   offers more than the leave rule allows, at most 4 walks per job, with the normal walk (so guard,
   flee and night pre-empt it as for every user process, and the resume walks on). Stale marks near the
   bot (cell empty in the tracker) are not followed. The food chore may start on a mark too.

3. **A pen is "enclosed by fences within 12 blocks", decided by a flood fill on the mob's level.**
   Fences, walls and fence gates (open or closed) and anything 1.5 high or two blocks high are walls;
   at least one fence, wall or gate must be on the rim; unloaded blocks mean "not a pen". The rule the
   owner can predict: animals inside fences are never hunted, except in the `chorePen` pen or with
   `!food n pen`, and never below 2 adults of a kind per pen; babies never. The leave rule counts wild
   animals only. Results are memoized per interior cell for 10 s (one fill per pen, at most 625 cells).

4. **Breeding is the attack packet with `action_type: 'interact'`.** Verified on BDS 1.26.60.6: with
   the food selected, an `item_use_on_entity` / `interact` transaction (plus the client's
   `mouse_over_entity` hover) takes one item and sets the `inlove` actor flag within 2 to 3 ticks; the
   calf appears 3.1 to 3.4 s after the second parent is fed. Fed parents are remembered for the vanilla
   5-minute cooldown (not fed again, spared by the hunt). `!breed [type] [n]` is a user process.

5. **The breeding chore is a second chore at priority 30, after the food chore.** On with `autoBreed`
   (default off) and a `chorePen` (a new text setting: `x y z` or `none`); it does nothing while the
   food chore runs; once per 10 minutes it walks to the pen and feeds pairs of a kind with fewer than 8
   adults there when the bot carries the food.

6. **Gates are closed.** Hunting or breeding inside a pen with the planner's `closeDoors` was not
   enough (a walk that ends just inside the gate does not close it, and an already open gate is never
   closed), and cows walked out of the open gate in the e2e. The hunter and the breeder close the pen's
   open gates within reach after walking in, and walk out through the nearest gate and close it after
   the work.

7. **A text setting kind.** `chorePen` needed a value that is neither a number nor a switch; settings.ts
   gained a `text` kind with its own parser (validated, persisted like the others).

## Consequences

- The Realm bot can run `autoFood` on near the owner's farm: the farm animals are inside fences. Food
  runs reach herds up to 200 blocks away that the bot has passed.
- With `autoBreed` and `chorePen` set and wheat (or the kind's food) carried, the pen refills to 8
  adults of a kind, and the food chore may take the pen down to 2 adults: a sustainable loop.
- `!food 6` in the 0019 e2e had to become `!food 6 pen` (its cows are in a pen); the auto-trigger test
  sets the pen as `chorePen`.
- Open: odd pen shapes (sloped fences, pens larger than 25 x 25, barns without fences) read as no pen;
  only cows were bred in the tests; marks are per bot.

## Rejected

- **Herd marks as block marks inside the chunk summaries**: rebuilt on every load, so they would need
  the same carry-over the ore memory needed, for data that is not about blocks at all.
- **Leaving pens to `foodLeave`**: the owner cannot predict which 2 animals within 48 blocks survive.
- **Detecting pens from the cache's 2-bit classes**: a fence and a stone block are both `solid`; the
  fill needs the real block (fence, gate, height), and animals near the bot are in loaded chunks anyway.
- **Breeding as part of the food chore**: different trigger (a pen and its food, not hunger), different
  period, and it must not delay eating; a separate process at the same priority stays simple.

## Measured

e2e on bds-food (BDS 1.26.60.6, difficulty easy), `food-herds` (2 tests) and `food-breed` (3 tests); the two gate runs
of all `food-` suites: 8/8 green in 242.3 s and 226.2 s:

| What | Results |
|---|---|
| herd mark | 4 cows summoned 120 blocks east, the bot 6 blocks from them: one mark `{"cow":{"adults":4}}` in their cell within 1 s |
| entity tracker range | walking away, the cows stayed in the tracker up to 75.0 to 81.0 blocks; at home (112 blocks) none |
| `!food 4` from 112 blocks, `foodLeave 0` | the walk back to the mark (121 blocks) and the hunt: done in 28.3 to 34.7 s, 2 to 3 kills, 4 to 6 beef (truth inventory), `(1 walk to remembered herds)` |
| `!food 6`, 2 cows in a 7 x 7 pen, 2 free, `foodLeave 0` | the 2 free cows killed in 5.8 to 8.0 s, the pen untouched (truth: 2 in the pen, 0 outside), no walk to the stale mark of the cows just killed |
| `!breed cow 1`, 2 cows in a pen, 16 wheat | both fed 2.6 to 6.6 s after the command (walk 7 to 15 blocks, each feed taken in 2 to 3 ticks), calf 3.1 to 3.4 s after the second feed (5.6 to 10.0 s after the command); 14 wheat left; gate closed |
| `autoBreed on`, 4 adults in the chorePen (2 just bred) | the chore started 0.8 to 1.0 s after the `!set`, walked 13 blocks into the pen, fed the 2 ready cows, calf; next look 10 min later |
| `autoBreed off` | 8 s with a chorePen, wheat and 2 cows: no check, no process, no wheat used |
| `!food 6 pen` (food-gather test 1 with the new rules) | 2 of 4 penned cows killed, 2 adults and the calf left, gate closed afterwards |
| gates | open 1.1 s while the bot entered, 1.0 s while it left; truth `open_bit` false after every run |
| `HerdMemory.observe` | 0.15 ms mean, 1.2 ms max |

## Open points

- Pens are found on the mob's own level with a 12-block fill. A pen larger than 25 x 25, a pen on a slope whose fence
  steps up, or a pen in a chunk that is not fully loaded reads as no pen (its animals count as wild and follow
  `foodLeave`); raise `foodLeave` near such farms. A barn of two-high walls without any fence, wall or gate is not a
  pen either.
- The home return after a job walks with the owner's `closeDoors` setting; the hunt and the breeder already left the
  pen and closed its gate, so only other doors on the way are affected.
- Herd marks record what the tracker sees; a herd that moved is found again only when the bot passes within about 80
  blocks. Marks are not shared between bots.
- Breeding was verified with cows and sheep (wheat; sheep in decision 0127's addendum "the breed job's short runs had a
  calf in the pen"); the other kinds' foods are vanilla facts, not measured here. No sheep shearing, no egg collection.
- The chore hunts within 48 blocks first, then walks to remembered herds within 200 blocks; with nothing in range and
  no herd remembered it looks again every 10 minutes.

## Addendum (2026-12-09): `!breed` checks before it starts, and looks in the known pen (Track RF6)

On the live world `!breed cow 2` at home said `breeding 2 cow pairs`, 2 ms later `breed: no two cows ready within 16
blocks`, and left the away note `job breed failed`; the cows were in the chore's pen about 25 blocks off. Decided:
`!breed` checks first (two ready adults of the kind and the food for them) round the bot, else in the chorePen's pen
when it is within `BREED_PEN_NEAR` (48) blocks; the job then looks there (`breeding 2 cow pairs in the pen at X Y Z`).
A refusal starts no job, so it leaves no failed-job note, and says what to do: without the food `hand me 4, or !bring
wheat 4 from the chests at home`; without a pair, where it looked and `call me to them and try again`. Measured: unit
(food-v2.test.ts, 2 cases, fail on the base source). Details in [../food.md](../food.md) "Pens and herds" and "When it fails".
