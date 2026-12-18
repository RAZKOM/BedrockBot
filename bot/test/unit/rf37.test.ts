// Track RF37: fixes from Realm check 36.
// 1. The split smelt shut the bot in: `!smelt raw_iron 64` walked 81 blocks to a stand in a 1-wide tunnel (x 348 y 57
//    z -68..-60 of the home hall) and set its furnaces at both ends of a 3-cell pocket. The cookers' spot is now the
//    nearest stand by walk from home whose cookers leave its way home, and its way to each other cooker of the run, open
//    (skills/food/split.ts smelterSpot over walk-flood.ts). The home hall is test/unit/fixtures/home-hall.json (the map
//    cache's blocks round the home point; box min 310 52 -70).
// 3. The home chore's unload stored the input of a `!smelt` asked while it finished: a user job's items are claimed
//    (skills/inventory/claims.ts) and the unload holds them back, also in a deposit under way.
// 5. (LOW) a bite started in the gap between two of the farm's walks went on through the next one: 5 corrections.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';
import { GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

interface Slice {
  size: { x: number; y: number; z: number };
  palette: [name: string, states: string][];
  rows: number[][];
}

const MIN = { x: 310, y: 52, z: -70 };
/** the home point of the Realm check (the bot's home: its feet's cell). */
const HOME = { x: 343, y: 57, z: -53 };
/** the 1-wide tunnel the split's stand was in (x 348, y 57, z -68..-60). */
const inTunnel = (p: Vec3): boolean => p.x === 348 && p.y === 57 && p.z >= -68 && p.z <= -60;

/** console block states (`["direction"=1,"open_bit"=true]`) as the block data's plain values (mv1.test.ts). */
function statesOf(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of text.matchAll(/"([^"]+)"=("?)([^,"\]]+)\2/g)) out[m[1]!] = m[2] ? m[3] : m[3] === 'true' ? 1 : m[3] === 'false' ? 0 : Number(m[3]);
  return out;
}

function hall(): (p: Vec3) => BlockInfo | undefined {
  const c = JSON.parse(readFileSync(new URL('./fixtures/home-hall.json', import.meta.url), 'utf8')) as Slice;
  const w = new GenWorld(MIN, c.size);
  let r = 0;
  for (let y = 0; y < c.size.y; y++)
    for (let z = 0; z < c.size.z; z++) {
      const row = c.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = c.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) w.put(MIN.x + x, MIN.y + y, MIN.z + z, name, states ? statesOf(states) : undefined);
      }
    }
  return (p) => w.blockAt(p.x, p.y, p.z);
}

const spotMod = () => import('../../src/skills/food/split.ts');
const floodMod = () => import('../../src/skills/food/walk-flood.ts');

describe('RF37: where a split smelt sets its cookers down (the home hall of the Realm check)', () => {
  it('the stand is the nearest open one by walk, never in the tunnel; with the cookers set down it still walks home (before: the tunnel, 81 blocks, shut in)', async () => {
    const { smelterSpot, SMELTER_WALK, smelterCellOk } = await spotMod();
    const { WalkFlood, cookerBlock } = await floodMod();
    const blockAt = hall();
    for (const k of [2, 3, 4]) {
      const s = smelterSpot(blockAt, HOME, k)!;
      expect(s, `k ${k}`).toBeDefined();
      expect(inTunnel(s.stand)).toBe(false);
      expect(s.walk).toBeLessThanOrEqual(SMELTER_WALK);
      expect(s.cells).toHaveLength(k);
      for (const c of s.cells) {
        expect(inTunnel(c.p)).toBe(false);
        expect(smelterCellOk(blockAt, c.p)).toBe(true);
      }
      // the cookers in place: the stand still walks to home
      const f = new WalkFlood(blockAt);
      for (const c of s.cells) f.set(c.p, cookerBlock());
      const start = f.startOf(s.stand)!;
      const home = f.find(start, 2 * s.walk + 16, (n) => Math.abs(n.x - HOME.x) <= 1 && Math.abs(n.z - HOME.z) <= 1 && Math.abs(n.y - HOME.y) <= 1);
      expect(home, `k ${k}: home on foot`).toBeDefined();
    }
  });

  it('another cooker of the run (the furnace at 341 57 -54) is still walked to within reach with the new ones set down', async () => {
    const { smelterSpot, COOKER_REACH } = await spotMod();
    const { WalkFlood, cookerBlock, reaches } = await floodMod();
    const blockAt = hall();
    const own = { x: 341, y: 57, z: -54 };
    const s = smelterSpot(blockAt, HOME, 3, { others: [own] })!;
    expect(inTunnel(s.stand)).toBe(false);
    const f = new WalkFlood(blockAt);
    f.set(own, cookerBlock());
    for (const c of s.cells) f.set(c.p, cookerBlock());
    expect(f.find(f.startOf(s.stand)!, 2 * s.walk + 16, (n) => reaches(n, own, COOKER_REACH))).toBeDefined();
  });

  it('from inside the tunnel no cooker closes it: the local cells a walk passes stay open', async () => {
    const { smelterSpot } = await spotMod();
    const blockAt = hall();
    const s = smelterSpot(blockAt, { x: 348, y: 57, z: -63 }, 2)!;
    expect(s).toBeDefined();
    for (const c of s.cells) expect(inTunnel(c.p)).toBe(false);
  });
});

describe('RF37: a user job\'s items are never unloaded', () => {
  it('the claims of a job: held while it runs, let go at its end', async () => {
    const { claimItems, claimedItems } = await import('../../src/skills/inventory/claims.ts');
    const task = {};
    expect(claimedItems(task).size).toBe(0);
    const a = claimItems(task, ['raw_iron', 'minecraft:coal']);
    const b = claimItems(task, ['coal', 'furnace']);
    expect([...claimedItems(task)].sort()).toEqual(['coal', 'furnace', 'raw_iron']);
    a();
    expect([...claimedItems(task)].sort()).toEqual(['coal', 'furnace']);
    b();
    b();
    expect(claimedItems(task).size).toBe(0);
    expect(claimedItems({}).size).toBe(0);
  });

  it('the unload keeps a claimed kind: planned or under way (before: the 8 raw iron of a !smelt stored, `smelted nothing`)', async () => {
    const never = () => false;
    // no claim: the raw iron is stored (the unload as it was)
    const free = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [item('raw_iron', 8), item('cobblestone', 64), item('dirt', 32)] });
    await free.logistics.scan(never);
    await free.logistics.unload(never);
    expect(free.inv.some((s) => s?.name === 'raw_iron')).toBe(false);
    const claimed = new Set<string>(['raw_iron']);
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [item('raw_iron', 8), item('cobblestone', 64), item('dirt', 32)], claimed: () => claimed });
    await h.logistics.scan(never);
    await h.logistics.unload(never);
    expect(h.inv.filter((s) => s?.name === 'raw_iron').reduce((a, s) => a + s!.count, 0)).toBe(8);
    expect(h.boxes.get('3,0,0')!.slots.some((s) => s?.name === 'cobblestone')).toBe(true);
    // claimed after the plan, while the deposit runs (the smelt pre-empts the chore's last requests): skipped too. The
    // claim comes once the first stack is in the chest (the plan, made before, has the raw iron in it).
    const chest = (): readonly unknown[] => g.boxes.get('3,0,0')?.slots ?? [];
    const g: ReturnType<typeof fakeHome> = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [item('cobblestone', 64), item('raw_iron', 8), item('dirt', 32)], claimed: () => (chest().some(Boolean) ? new Set(['raw_iron']) : new Set()) });
    await g.logistics.scan(never);
    await g.logistics.unload(never);
    expect(g.boxes.get('3,0,0')!.slots.some((s) => s?.name === 'cobblestone')).toBe(true);
    expect(g.inv.filter((s) => s?.name === 'raw_iron').reduce((a, s) => a + s!.count, 0)).toBe(8);
  });
});

describe('RF37: the automatic bite waits through the gap between two walks', () => {
  it('walking for WALK_GAP_TICKS after a walk ends (before: a bite went in during a 2-tick gap)', async () => {
    const { WalkGap, WALK_GAP_TICKS } = await import('../../src/skills/survival/index.ts');
    const g = new WalkGap();
    expect(g.walking(false)).toBe(false);
    for (let i = 0; i < 30; i++) g.tick(true);
    g.tick(false);
    g.tick(false);
    expect(g.walking(false)).toBe(true); // the farm's next stand follows in a tick or two
    for (let i = 2; i < WALK_GAP_TICKS; i++) g.tick(false);
    expect(g.walking(false)).toBe(true);
    g.tick(false);
    expect(g.walking(false)).toBe(false);
  });
});
