// Felling in a closed loop without a server: FakeConnection -> InputLoop ->
// BotSkills (goto + Digger) on a generated world, with a stand-in "server" that removes a block a
// few ticks after the bot's start_break. Checks the order (bottom up), re-pathing when the next
// log is out of reach, refusing non-logs, skipping unreachable logs, and cancel.
import { describe, expect, it } from 'vitest';
import { treeShape } from '../../../../packs/truth/src/woodShapes.ts';
import { BotSkills } from '../../../src/skills/index.ts';
import { fellTree, footCovers, footSpots, standSpots, trunkFoot, type FellDeps, type FellResult } from '../../../src/skills/tree/feller.ts';
import { detectTree } from '../../../src/skills/tree/tree.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { fakeWorld, harness } from './fakes.ts';
import { flatGen, type GenWorld } from './genworld.ts';

function plant(w: GenWorld, x: number, z: number, h: number): Vec3[] {
  const s = treeShape(x, -60, z, h);
  for (const p of s.logs) w.put(p.x, p.y, p.z, 'oak_log');
  for (const p of s.leaves) if (w.blockAt(p.x, p.y, p.z)?.name === 'air') w.put(p.x, p.y, p.z, 'oak_leaves');
  return s.logs;
}

function setup(gen: GenWorld, start: Vec3) {
  const { conn, loop } = harness(start);
  const inventory = new Inventory(() => null, () => 7n);
  const world = { ...fakeWorld(gen), blockAt: (p: Vec3) => gen.blockAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), inventory };
  const skills = new BotSkills({ loop, world });
  const digs: { p: Vec3; tick: number; feet: Vec3 }[] = [];
  const pending: { p: Vec3; at: number }[] = [];
  let t = 0;
  /** One server tick: the bot's input, then breaks that are due. */
  const tick = () => {
    conn.tick();
    t++;
    const last = conn.sent.at(-1);
    for (const a of (last?.block_action ?? []) as { action: string; position: Vec3 }[]) {
      if (a.action === 'start_break') {
        digs.push({ p: { ...a.position }, tick: t, feet: { ...loop.state.pos } });
        pending.push({ p: { ...a.position }, at: t + 3 });
      }
      if (a.action === 'abort_break') {
        const i = pending.findIndex((q) => q.p.x === a.position.x && q.p.y === a.position.y && q.p.z === a.position.z);
        if (i >= 0) pending.splice(i, 1);
      }
    }
    for (const q of pending.filter((q) => q.at <= t)) {
      pending.splice(pending.indexOf(q), 1);
      gen.set(q.p.x, q.p.y, q.p.z, 'air');
    }
  };
  conn.tick(5);
  return { conn, loop, skills, digs, tick, ticks: () => t };
}

async function drive(h: ReturnType<typeof setup>, p: Promise<FellResult>, max = 6000, during?: (t: number) => void): Promise<FellResult> {
  let done: FellResult | undefined;
  void p.then((r) => (done = r));
  for (let i = 0; i < max && !done; i++) {
    during?.(i);
    h.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
  // let the last promise callbacks run
  for (let i = 0; i < 5 && !done; i++) await new Promise((r) => setTimeout(r, 0));
  if (!done) throw new Error('fell did not finish');
  return done;
}

describe('fellTree (closed loop)', () => {
  it('walks to the tree and breaks every log bottom up', async () => {
    const gen = flatGen();
    const logs = plant(gen, 6, 2, 6);
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const tree = h.skills.treeAt(logs[3]!)!;
    const r = await drive(h, h.skills.fellTree(tree));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.broken).toEqual(logs);
    expect(r.left).toEqual([]);
    expect(h.digs.map((d) => d.p)).toEqual(logs);
    // felled from beside the foot, where the drops land (decision 0006 "Addendum: wood at a player's pace")
    for (const d of h.digs) expect(footCovers(d.feet, trunkFoot(tree))).toBe(1);
    expect(r.repaths).toBeGreaterThanOrEqual(1); // it had to walk there first
    expect(r.corrections).toBe(0);
    for (const p of logs) expect(gen.blockAt(p.x, p.y, p.z)?.name).toBe('air');
    // leaves untouched
    expect(gen.blockAt(6, -56, 4)?.name).toBe('oak_leaves');
  });

  it('a tree in reach from where the body stands is felled from beside its foot, not from there (the drops land at the feet)', async () => {
    const gen = flatGen();
    const logs = plant(gen, 3, 0, 5);
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const tree = h.skills.treeAt(logs[0]!)!;
    // the bottom log is in reach from the start (3 blocks off), the foot is not in the pickup box
    expect(footCovers({ x: 0.5, y: -60, z: 0.5 }, trunkFoot(tree))).toBe(0);
    const r = await drive(h, h.skills.fellTree(tree));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.repaths).toBe(1); // the one walk beside the foot
    const first = h.digs[0]!;
    expect(footCovers(first.feet, trunkFoot(tree))).toBe(1);
    expect(Math.hypot(first.feet.x - 3.5, first.feet.z - 0.5)).toBeLessThan(1.6);
    // `foot: false`: as before, from the start
    const gen2 = flatGen();
    const logs2 = plant(gen2, 3, 0, 5);
    const h2 = setup(gen2, { x: 0.5, y: -60, z: 0.5 });
    const r2 = await drive(h2, h2.skills.fellTree(h2.skills.treeAt(logs2[0]!)!, { foot: false }));
    expect(r2).toMatchObject({ ok: true, repaths: 0 });
    expect(footCovers(h2.digs[0]!.feet, trunkFoot(tree))).toBe(0);
  });

  it('a short tree with leaves at head height all round its trunk: no leaf dug, felled from outside them as before', async () => {
    const gen = flatGen();
    const logs = plant(gen, 6, 0, 4);
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (dx || dz) gen.put(6 + dx, -59, dz, 'oak_leaves');
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const tree = h.skills.treeAt(logs[0]!)!;
    const r = await drive(h, h.skills.fellTree(tree));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(r.broken).toEqual(logs);
    expect(r.leavesDug).toBe(0);
    expect(h.digs.every((d) => d.p.x === 6 && d.p.z === 0)).toBe(true);
  });

  it('skips logs nobody can reach from the ground (9-high trunk) and reports them', async () => {
    const gen = flatGen();
    const logs = plant(gen, 3, 0, 9);
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const tree = h.skills.treeAt(logs[0]!)!;
    const r = await drive(h, h.skills.fellTree(tree));
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('logs_left');
    expect(r.broken).toEqual(logs.slice(0, 7));
    expect(r.left).toEqual(logs.slice(7));
  });

  it('cancel() interrupts a running fell', async () => {
    const gen = flatGen();
    const logs = plant(gen, 2, 0, 5);
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const tree = h.skills.treeAt(logs[0]!)!;
    const r = await drive(h, h.skills.fellTree(tree), 6000, (t) => {
      if (t === 6) h.skills.cancel();
    });
    expect(r.reason).toBe('interrupted');
    expect(h.skills.status().running).toBeUndefined();
  });

  it('a new skill call cancels the running one (skills never overlap)', async () => {
    const gen = flatGen();
    const logs = plant(gen, 8, 0, 5);
    const h = setup(gen, { x: 0.5, y: -60, z: 0.5 });
    const fell = h.skills.fellTree(h.skills.treeAt(logs[0]!)!);
    expect(h.skills.status().running).toBe('fell');
    let fellResult: FellResult | undefined;
    void fell.then((r) => (fellResult = r));
    for (let i = 0; i < 3; i++) h.tick();
    const g = h.skills.goto({ type: 'xz', x: -3, z: 0 });
    expect(h.skills.status().running).toBe('goto');
    for (let i = 0; i < 400 && h.skills.nav.busy; i++) {
      h.tick();
      await Promise.resolve();
    }
    expect(await g).toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(fellResult?.reason).toBe('interrupted');
    expect(h.digs).toEqual([]);
  });
});

describe('fellTree: drops on the leaves after a fell from the ground', () => {
  function fake(drops: Vec3[]) {
    const gen = flatGen();
    const logs = plant(gen, 0, 0, 5);
    const blockAt = (p: Vec3) => gen.blockAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    const dug: Vec3[] = [];
    const waits: number[] = [];
    const deps: FellDeps = {
      blockAt,
      state: () => ({ pos: { x: 1.5, y: -60, z: 0.5 }, corrections: 0 }), // beside the foot
      dig: (p) => {
        dug.push(p);
        gen.set(p.x, p.y, p.z, 'air');
        return Promise.resolve({ ok: true, ticks: 15 });
      },
      goto: () => Promise.resolve({ ok: false, reason: 'unreachable' }),
      stand: () => undefined,
      cancelled: () => false,
      waitTicks: (n) => {
        waits.push(n);
        return Promise.resolve();
      },
      drops: () => drops,
    };
    return { gen, logs, tree: detectTree(blockAt, logs[0]!)!, deps, dug, waits };
  }

  it('the leaf under a log drop resting on the leaves beside the trunk is dug, so it falls', async () => {
    // the lowest leaves of a 5-high test tree are at y + 3 (-57): a drop at -55.875 rests on the leaf at (1, -57, 0)
    const f = fake([{ x: 1.4, y: -55.875, z: 0.6 }]);
    expect(f.gen.blockAt(1, -57, 0)?.name).toBe('oak_leaves');
    const r = await fellTree(f.tree, f.deps);
    expect(r.ok).toBe(true);
    expect(f.dug.filter((p) => p.y === -57 && p.x === 1 && p.z === 0).length).toBe(1);
    expect(r.leavesDug).toBe(1);
    expect(f.waits).toContain(10);
  });

  it('a drop on the ground: no leaf dug, no wait', async () => {
    const f = fake([{ x: 1.4, y: -59.875, z: 0.6 }]);
    const r = await fellTree(f.tree, f.deps);
    expect(r.ok).toBe(true);
    expect(r.leavesDug).toBe(0);
    expect(f.dug.length).toBe(f.logs.length);
    expect(f.waits).toEqual([]);
  });
});

describe('standSpots', () => {
  it('prefers cells that reach more logs and are close to the tree', () => {
    const gen = flatGen();
    const logs = plant(gen, 0, 0, 6);
    const h = setup(gen, { x: 10.5, y: -60, z: 0.5 });
    const spots = standSpots(logs[5]!, { stand: (x, y, z) => h.skills.nav.grid.stand(x, y, z) }, { reach: 4.75, radius: 4, from: { x: 10.5, y: -60, z: 0.5 }, others: logs });
    expect(spots.length).toBeGreaterThan(0);
    const best = spots[0]!;
    // next to the trunk, on the ground
    expect(Math.max(Math.abs(best.cell.x), Math.abs(best.cell.z))).toBe(1);
    expect(best.feet).toBe(-60);
  });
});

describe('footSpots / footCovers (where the drops land)', () => {
  const flat = (x: number, y: number) => (y === -60 ? -60 : Number.NaN);
  it('the 8 cells round a 1 x 1 trunk, the nearest to the body first; the trunk column itself never', () => {
    const logs = [0, 1, 2, 3].map((i) => ({ x: 0, y: -60 + i, z: 0 }));
    const spots = footSpots({ logs }, logs[0]!, { stand: (x, y) => flat(x, y) }, { reach: 4.75, from: { x: 5.5, y: -60, z: 0.5 }, others: logs });
    expect(spots.length).toBe(8);
    expect(spots.every((s) => s.covers === 1 && Math.max(Math.abs(s.cell.x), Math.abs(s.cell.z)) === 1)).toBe(true);
    expect(spots[0]!.cell).toEqual({ x: 1, y: -60, z: 0 });
  });

  it('a 2 x 2 trunk: a cell beside two of its columns before a corner cell beside one', () => {
    const logs = [
      { x: 0, y: -60, z: 0 },
      { x: 1, y: -60, z: 0 },
      { x: 0, y: -60, z: 1 },
      { x: 1, y: -60, z: 1 },
    ];
    const spots = footSpots({ logs }, logs[0]!, { stand: (x, y) => flat(x, y) }, { reach: 4.75, from: { x: 0.5, y: -60, z: -5 }, others: logs });
    expect(spots[0]!.covers).toBe(2);
    expect(spots.at(-1)!.covers).toBe(1);
  });

  it('a slope: a cell one or two lower still takes the drops, one higher does not', () => {
    const foot = trunkFoot({ logs: [{ x: 0, y: 64, z: 0 }, { x: 0, y: 65, z: 0 }] });
    expect(footCovers({ x: 1.5, y: 64, z: 0.5 }, foot)).toBe(1);
    expect(footCovers({ x: 1.5, y: 62, z: 0.5 }, foot)).toBe(1);
    expect(footCovers({ x: 1.5, y: 65, z: 0.5 }, foot)).toBe(0);
    expect(footCovers({ x: 2.5, y: 64, z: 0.5 }, foot)).toBe(0); // two cells off
    // the ground beside the trunk one higher on every side: no cell
    const logs = [{ x: 0, y: 64, z: 0 }];
    expect(footSpots({ logs }, logs[0]!, { stand: (x, y) => (y === 65 ? 65 : Number.NaN) }, { reach: 4.75, from: { x: 3.5, y: 65, z: 0.5 }, others: logs })).toEqual([]);
  });
});
