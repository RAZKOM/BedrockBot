// Track FM1, docs/dev/farming.md "Terraced fields": a farm job on a terraced field never shuts itself out of its chest.
// The Realm (2026-12-11): `!farm` on a field of terraces one block apart (every row farmland, the only other way down
// round the field's far end) ended `farm: failed (deposit failed 3 times in a row)`: from the top terrace every walk to
// the chest found no way. The farm's walks price a fall onto farmland at 200 ticks and are cut at a near bound (the
// chest: 3 x the distance + 16 blocks); the price counted against the bound, so one terrace step used it up and the
// bounded search ran dry. Track FM1 then took one terrace down as a last resort; Track RF37 (the Realm, 2026-12-18:
// two planned drops of one terrace trampled 2 cells of the owner's field) takes none: the walks take the path or steps
// round the field, within the near bound and then FARM_WAY_LONG more, and with no such way the work is left and said.
// Track RF38 (Realm check 37: that left 1 086 of the owner's 1 611 cells): with no such way, a terrace at a time down
// with the landing prepared (a ripe crop harvested first, a trampled cell tilled and planted again by the farmland watch),
// only with a hoe carried. Here the real FarmTask, the real planner (findPath on a GenWorld, priced as the navigator
// prices every walk but the farmer's) and the real TrampleWatch work such a field; the walks move the body along the
// planned path, and every fall of more than SAFE_FALL onto farmland tramples it (the worst case: measured 1 in 4 for one
// terrace on BDS).
import { describe, expect, it } from 'vitest';
import { FARM_WAY_LONG, FarmTask, farmlandDrop, SAFE_FALL } from '../../../src/skills/farm/farmer.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { farmSim } from './farm-sim.ts';
import { flatGen, type GenWorld } from './genworld.ts';

const GROUND = -61; // the grass of flatGen (feet -60)
const WIDE = 40; // the field's x 0..39
const ROWS = 3; // rows of each terrace (z)
const TERRACES = 4;
const CHEST = { x: 2, y: GROUND + 1, z: -3 };

/** The farmland y of terrace k (0 = the lowest, level with the grass). */
const soilY = (k: number, step: number) => GROUND + k * step;

/**
 * A field of TERRACES terraces of ROWS rows each, `step` blocks apart, every row farmland with ripe carrots, walled on the
 * west, north and east (too high to climb), open to the grass on the south (the chest there). With `stair`, a stone
 * stair beside the east end (x = WIDE) steps down from each terrace: the only way down that is not a fall onto farmland.
 * Terraces below `ripeFrom` are planted and growing (no work).
 */
function terraces(step: number, stair: boolean, ripeFrom = 0): GenWorld {
  const w = flatGen();
  const top = soilY(TERRACES - 1, step) + 6;
  for (let k = 0; k < TERRACES; k++) {
    const y = soilY(k, step);
    const z0 = k * ROWS;
    const z1 = z0 + ROWS - 1;
    if (y > GROUND) w.fill({ x: 0, y: GROUND, z: z0 }, { x: WIDE - 1, y: y - 1, z: z1 }, 'stone');
    w.fill({ x: 0, y, z: z0 }, { x: WIDE - 1, y, z: z1 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: 0, y: y + 1, z: z0 }, { x: WIDE - 1, y: y + 1, z: z1 }, 'carrots', { growth: k >= ripeFrom ? 7 : 0 });
    if (stair && y > GROUND) w.fill({ x: WIDE, y: GROUND, z: z0 }, { x: WIDE, y, z: z1 }, 'stone');
  }
  const zEnd = TERRACES * ROWS;
  w.fill({ x: -1, y: GROUND, z: 0 }, { x: -1, y: top, z: zEnd }, 'stone'); // west
  w.fill({ x: -1, y: GROUND, z: zEnd }, { x: WIDE + 1, y: top, z: zEnd }, 'stone'); // north
  w.fill({ x: stair ? WIDE + 1 : WIDE, y: GROUND, z: 0 }, { x: stair ? WIDE + 1 : WIDE, y: top, z: zEnd }, 'stone'); // east
  w.put(CHEST.x, CHEST.y, CHEST.z, 'chest');
  return w;
}

/** Soil and crops of the field now. */
function fieldNow(w: GenWorld, step: number): { farmland: number; dirt: number; ripe: number; planted: number } {
  const out = { farmland: 0, dirt: 0, ripe: 0, planted: 0 };
  for (let k = 0; k < TERRACES; k++)
    for (let z = k * ROWS; z < (k + 1) * ROWS; z++)
      for (let x = 0; x < WIDE; x++) {
        const y = soilY(k, step);
        const soil = w.blockAt(x, y, z)?.name;
        if (soil === 'farmland') out.farmland++;
        if (soil === 'dirt') out.dirt++;
        const crop = w.blockAt(x, y + 1, z);
        if (crop?.name === 'carrots') {
          if (Number(crop.states.growth) >= 7) out.ripe++;
          else out.planted++;
        }
      }
  return out;
}

describe('Track FM1, RF37 and RF38: a farm job on a terraced field never shuts itself out of its chest, and steps down onto its farmland only prepared', () => {
  it('terraces one block apart, a hoe carried, the only other way down round the far end: every deposit gets to the chest round the field, nothing trampled (FM1: a step down each terrace)', async () => {
    const step = 1;
    const w = terraces(step, true);
    const top = TERRACES - 1;
    const s = farmSim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true, true, CHEST);
    // the walk the base planner refused: from the top terrace to the chest within its near bound (3 x 16.2 + 16 blocks)
    const goal: NavGoal = { type: 'getToBlock', p: CHEST, reach: 4, face: false };
    const bound = { maxWay: 65 };
    expect(s.deps.plan!(goal, bound)?.status).toBe('none');
    const down = s.deps.plan!(goal, { ...bound, drops: true }); // (FM1's way: a step down each terrace)
    expect(down?.status).toBe('found');
    expect(down!.path.filter((n, i) => i > 0 && down!.path[i - 1]!.feet - n.feet > SAFE_FALL).length).toBe(top);
    const round = s.deps.plan!(goal, { maxWay: 65 + FARM_WAY_LONG }); // round the far end and down the stair
    expect(round?.status).toBe('found');
    expect(farmlandDrop(round!.path, (q) => w.blockAt(q.x, q.y, q.z))).toBe(0);

    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const st = f.stats;
    const now = fieldNow(w, step);
    const line = f.endLine();
    console.log([...s.log.filter((l) => /no walk|no stand now|drops onto/.test(l)), ''].join('\n') + `RF37 terraces: ${line}; trips ${st.trips}, stands ${st.stands}, walks refused ${st.walksRefused}, drop ways ${st.dropWays}, tilled ${st.tilled}, trampled ${s.trampled.length}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(line).toMatch(/^farm: done/);
    expect(st.trips).toBeGreaterThanOrEqual(1);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
    expect(s.trampled).toEqual([]); // (FM1: a cell or more trampled, then tilled again)
    expect(st.tilled).toBe(0);
    expect(now.dirt).toBe(0);
    expect(now.farmland).toBe(WIDE * ROWS * TERRACES);
    expect(now.ripe + now.planted).toBe(WIDE * ROWS * TERRACES);
  });

  it('work only on the top terrace, the bot at the chest, no stair: its stands are reached by jumping up the terraces (no stand refused)', async () => {
    const step = 1;
    const top = TERRACES - 1;
    const w = terraces(step, false, top);
    const s = farmSim(w, { x: 2.5, y: GROUND + 1, z: -1.5 }, false, false, CHEST);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 20.5, y: soilY(top, step) + 1, z: top * ROWS + 1.5 }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const st = f.stats;
    const now = fieldNow(w, step);
    console.log([...s.log.filter((l) => /no walk|no stand now|drops onto/.test(l)), ''].join('\n') + `RF37 top terrace: ${f.endLine()}; stands ${st.stands}, walks refused ${st.walksRefused}, trampled ${s.trampled.length}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(st.walksRefused).toBe(0); // the top terrace's stands: three jumps onto farmland up from the grass, no other way
    expect(st.harvested).toBe(WIDE * ROWS);
    expect(now.ripe).toBe(0);
    expect(now.dirt).toBe(0); // jumps up onto farmland trample nothing (measured 0 of 1; no fall)
    expect(s.trampled).toEqual([]);
  });

  it('terraces one block apart, no stair, full, the bot on the top terrace with a hoe: down a terrace at a time to the chest, each landing tilled and planted again, the whole field worked (RF37: the job stopped)', async () => {
    const step = 1;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = farmSim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true, true, CHEST);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const line = f.endLine();
    const st = f.stats;
    const now = fieldNow(w, step);
    console.log([...s.log.filter((l) => /stepped down|walk: trampled/.test(l)).slice(0, 8), ''].join('\n') + `RF38 down to the chest: ${line}; landings ${st.landings} (trampled ${st.landingsTrampled}), sim trampled ${s.trampled.length}, watch ${JSON.stringify(s.watch.stats)}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(line).toMatch(/^farm: done, nothing left to harvest or plant: 480 farmland, none empty/);
    expect(line).toMatch(/\(\d+ trampled during the run, tilled and planted again\); stepped down a terrace onto farmland \d+ times \(the only way\)/);
    expect(st.landings).toBeGreaterThanOrEqual(top);
    expect(s.trampled.length).toBe(st.landingsTrampled); // (the sim tramples every landing: the worst case)
    expect(st.landingsLeft).toBe(0);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
    expect(now.dirt).toBe(0);
    expect(now.farmland).toBe(WIDE * ROWS * TERRACES);
    expect(now.ripe + now.planted).toBe(WIDE * ROWS * TERRACES);
  });

  it('the field not full, no way down but drops, a hoe carried: every terrace worked, the landings tilled and planted again (RF37: the top terrace only, the rest left)', async () => {
    const step = 1;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = farmSim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true, false, CHEST);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const line = f.endLine();
    const now = fieldNow(w, step);
    console.log(`RF38 no way down, a hoe: ${line}; landings ${f.stats.landings}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(f.stats.harvested).toBe(WIDE * ROWS * TERRACES);
    expect(f.stats.landings).toBeGreaterThanOrEqual(top);
    expect(now.dirt).toBe(0);
    expect(now.ripe).toBe(0);
    expect(now.planted).toBe(WIDE * ROWS * TERRACES);
    expect(line).toMatch(/^farm: done, nothing left to harvest or plant/);
    expect(s.said.some((l) => l.includes('drops onto farmland'))).toBe(false);
  });

  it('the field not full, no way down but drops, no hoe: the top terrace is worked and the rest left and said, a hoe named; nothing trampled', async () => {
    const step = 1;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = farmSim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, false, false, CHEST);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const line = f.endLine();
    const now = fieldNow(w, step);
    console.log(`RF38 no way down, no hoe: ${line}; said ${JSON.stringify(s.said.filter((l) => l.includes('drops onto')))}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(s.trampled).toEqual([]);
    expect(now.dirt).toBe(0);
    expect(f.stats.harvested).toBeGreaterThanOrEqual(WIDE * ROWS); // the top terrace
    expect(f.stats.landings).toBe(0);
    expect(line).toMatch(/farmland left( \(\d+ of them empty\))?: the only way to them drops onto farmland \(a path or steps down the terraces lets me reach them, or a hoe: I step down and till what the landing tramples\)/);
    expect(s.said.some((l) => /the only way to .* drops onto farmland \(it would trample it\); leaving .* \(with a hoe I step down and till what the landing tramples\)/.test(l))).toBe(true);
  });

  it('the sweep passes over the drops on a level no walk reaches: one walk tried, nothing trampled (before: one walk per drop, the Realm: 8 in 11 s)', async () => {
    const step = 1;
    const top = TERRACES - 1;
    const w = terraces(step, false, TERRACES); // every terrace planted and growing: no work
    const s = farmSim(w, { x: 6.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, false, false, CHEST);
    const ents = new Map<bigint, { type: string; pos: Vec3; item?: ItemStack }>();
    const below = top - 1;
    for (let i = 0; i < 6; i++) ents.set(BigInt(i + 1), { type: 'minecraft:item', pos: { x: 2.5 + 2 * i, y: soilY(below, step) + 1, z: below * ROWS + 1.5 }, item: { name: 'carrot', networkId: 1, count: 1, metadata: 0 } });
    (s.deps.world as { entities?: typeof ents }).entities = ents;
    const goto0 = s.deps.skills.goto.bind(s.deps.skills);
    const lower: string[] = [];
    s.deps.skills.goto = (g, o) => {
      if (g.type === 'block' && g.p.y === soilY(below, step)) lower.push(`${g.p.x} ${g.p.z}`);
      return goto0(g, o);
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    expect(end).toBe('done');
    expect(s.trampled).toEqual([]);
    expect(lower).toHaveLength(1);
    expect(s.log.some((l) => /farm: sweep of 6 drops: .*; 5 cells on a level no walk reached passed over/.test(l))).toBe(true);
  });

  it('a hoe carried: the last sweep steps down onto the level of the drops it left and picks them up there; the landing tilled again (Realm check 37: 58 carrots left lying)', async () => {
    const step = 1;
    const top = TERRACES - 1;
    const w = terraces(step, false, TERRACES);
    const s = farmSim(w, { x: 6.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true, false, CHEST);
    const ents = new Map<bigint, { type: string; pos: Vec3; item?: ItemStack }>();
    const below = top - 1;
    for (let i = 0; i < 6; i++) ents.set(BigInt(i + 1), { type: 'minecraft:item', pos: { x: 2.5 + 2 * i, y: soilY(below, step) + 1.0625, z: below * ROWS + 1.5 }, item: { name: 'wheat_seeds', networkId: 1, count: 1, metadata: 0 } });
    (s.deps.world as { entities?: typeof ents }).entities = ents;
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    console.log(`RF38 sweep down: ${f.endLine()}; ${s.log.filter((l) => /sweep of|stepped down/.test(l)).join(' | ')}`);
    expect(end).toBe('done');
    expect(ents.size).toBe(0);
    expect(s.inv.count('wheat_seeds')).toBe(6);
    expect(f.stats.landings).toBe(1);
    expect(fieldNow(w, step).dirt).toBe(0);
    expect(s.log.some((l) => l.includes('farm: sweep of 6 drops: stepped down a terrace for the 6 drops on a level no walk reached'))).toBe(true);
  });

  it('terraces two blocks apart and no hoe: the job stops, saying in plain words it cannot get back without trampling, and tramples nothing', async () => {
    const step = 2;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = farmSim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, false, true, CHEST);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const line = f.endLine();
    expect(end).toBe('failed');
    expect(line).toMatch(/^farm: stopped: I can't get back to the chest at 2 -60 -3 from the field without a drop onto farmland \(it would trample it\)/);
    expect(s.trampled).toEqual([]);
    expect(fieldNow(w, step).dirt).toBe(0);
  });
});
