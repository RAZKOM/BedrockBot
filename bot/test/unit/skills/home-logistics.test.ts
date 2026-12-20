/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// home logistics (skills/home/logistics.ts) on a fake world: scan (read, fresh,
// forget, double chest), unload (chest trips, memory refreshed), spare shulker boxes when every chest
// is full, `all` (full boxes emptied first), cancellation; and the processes (tasks/process/unload.ts):
// the user job process and the chore's triggers.
import { describe, expect, it } from 'vitest';
import { isShulkerBox, shulkerContents, shulkerSlotsUsed as shulkerSlotsUsedOf } from '../../../src/skills/container/chest.ts';
import { MAX_READS_PER_SCAN, UNREACHABLE_RETRY_MS, unloadLine, type ScanReport, type UnloadReport } from '../../../src/skills/home/logistics.ts';
import { chestKey } from '../../../src/world/cache/chests.ts';
import { setCompactPlanner, setCompactRunner } from '../../../src/skills/home/unloader.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import type { PathResult } from '../../../src/skills/nav/astar.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { displayOf, fakeHome, item, namedBox, nbt } from './home-fakes.ts'; // shared with supply.test.ts
import { AUTO_UNLOAD_STACKS, SPARES_BACKOFF_MS, TIDY_BACKOFF_MS, HomeChore, HomeJobProcess, sparesKeptLine, sparesWanted, type HomeChoreDeps, type HomeRunner } from '../../../src/tasks/process/unload.ts';
import { blocksSeen } from '../../../src/world/seen.ts';

const never = () => false;

describe('home logistics: scan', () => {
  it('reads every container within the radius (a double chest once), skips fresh ones, forgets gone ones', async () => {
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: [item('coal', 20)] },
        '-3,0,0': { kind: 'chest', size: 54 },
        '-3,0,1': { kind: 'chest', size: 54 },
        '0,0,-4': { kind: 'barrel', items: [item('dirt', 5)] },
        '0,0,40': { kind: 'chest' }, // outside homeChestRadius 16
      },
      inv: [],
    });
    const r: ScanReport = await h.logistics.scan(never);
    expect(r).toMatchObject({ ok: true, found: 3, fresh: 0, forgotten: 0, failed: [] }); // 4 blocks: the double chest counts once
    expect(r.read.map((x) => chestKey(x)).sort()).toEqual(['-3,0,0', '0,0,-4', '3,0,0'].sort());
    expect(h.memory.get({ x: 3, y: 0, z: 0 })).toMatchObject({ kind: 'chest', contents: { coal: 20 }, free: 26, size: 27, readAt: 1_000_000 });
    expect(h.memory.get({ x: 0, y: 0, z: -4 })).toMatchObject({ kind: 'barrel', contents: { dirt: 5 } });
    const dbl = r.read.find((x) => x.double)!;
    expect(dbl.size).toBe(54);
    expect(h.memory.get(dbl.partner!)).toBeUndefined();
    expect(h.calls.filter((c) => c.startsWith('open'))).toHaveLength(3);
    // again: everything was read less than 10 minutes ago
    h.boxes.delete('3,0,0');
    const again = await h.logistics.scan(never);
    expect(again).toMatchObject({ found: 2, fresh: 2, forgotten: 1 }); // the double chest once, the barrel
    expect(again.read).toHaveLength(0);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })).toBeUndefined();
  });
});

describe('home logistics: walking distance (Track AN)', () => {
  /** A probe answer: a straight path of `blocks` blocks, or no path. */
  const found = (blocks: number, at: Vec3 = { x: blocks, y: 0, z: 0 }): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });
  // (Track RF60: a probe from home on open ground is cut by its walk bound, `bounded`: an exhaustive `none` would be a start shut in)
  const none: PathResult = { status: 'none', path: [{ x: 0, y: 0, z: 0, feet: 0, move: 'start', cost: 0 }], cost: 0, expanded: 50, ms: 1, unknown: false, limited: false, bounded: true };

  it('probes first, reads the reachable ones, remembers the unreachable ones for an hour; !chests scan (retry) probes them again; homeChestWalk 0 = radius only', async () => {
    let now = 1_000_000;
    const probed: string[] = [];
    const answers: Record<string, PathResult> = { '3,0,0': found(3, { x: 3, y: 0, z: 0 }), '-3,0,0': found(4, { x: -3, y: 0, z: 0 }), '0,0,6': none, '10,0,0': found(40, { x: 10, y: 0, z: 0 }) };
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '-3,0,0': { kind: 'barrel' }, '0,0,6': { kind: 'chest' }, '10,0,0': { kind: 'chest' } },
      inv: [],
      now: () => now,
      probe: async (g) => {
        const k = chestKey((g as { p: Vec3 }).p);
        probed.push(k);
        expect(g).toMatchObject({ type: 'getToBlock', reach: 4, face: false, low: 3 });
        return answers[k];
      },
    });
    h.settings.set('homeChestWalk', '32'); // the default is 64 (multi-floor houses); this fixture's far chest is 40 path blocks away
    const r = await h.logistics.scan(never);
    expect(r).toMatchObject({ ok: true, found: 4, radius: 16, walk: 32, reachable: 2, probes: 4, pending: [] });
    expect(r.read.map((x) => chestKey(x)).sort()).toEqual(['-3,0,0', '3,0,0']);
    expect(r.unreachable!.map((u) => `${chestKey(u.p)} ${u.reason}`).sort()).toEqual(['0,0,6 no path', '10,0,0 path 40 blocks']);
    expect(h.calls.filter((c) => c.startsWith('goto'))).toEqual(['goto 3,0,0', 'goto -3,0,0']); // nearest-neighbour from the bot (0.5, 0, 0.5)
    expect(h.memory.get({ x: 10, y: 0, z: 0 })).toMatchObject({ unreachable: 'path 40 blocks', unreachableAt: 1_000_000, readAt: 0 });
    // the unload never targets an unreachable container
    expect(h.logistics.plan().moves).toEqual([]);
    // 30 min later: the read ones are fresh... no: older than 10 min, read again; the unreachable ones are not probed
    now += 30 * 60_000;
    probed.length = 0;
    const again = await h.logistics.scan(never);
    expect([...new Set(probed)].sort()).toEqual(['-3,0,0', '3,0,0']);
    expect(again.unreachable).toHaveLength(2);
    expect(again.read).toHaveLength(2);
    // !chests scan: retry probes them again (the far one now has a shorter way)
    answers['10,0,0'] = found(20);
    probed.length = 0;
    const retry = await h.logistics.scan(never, { retry: true });
    expect([...new Set(probed)].sort()).toEqual(['0,0,6', '10,0,0']); // the other two are fresh
    expect(retry).toMatchObject({ fresh: 2, reachable: 1 });
    expect(retry.read.map((x) => chestKey(x))).toEqual(['10,0,0']);
    expect(h.memory.get({ x: 10, y: 0, z: 0 })!.unreachable).toBeUndefined();
    expect(h.memory.get({ x: 0, y: 0, z: 6 })!.unreachable).toBe('no path');
    // after an hour the scan probes it again by itself
    now += UNREACHABLE_RETRY_MS + 1;
    probed.length = 0;
    await h.logistics.scan(never);
    expect(probed).toContain('0,0,6');
    // homeChestWalk 0: no probes, every container within the radius is visited (the fake walks anywhere)
    h.settings.set('homeChestWalk', '0');
    probed.length = 0;
    const flat = await h.logistics.scan(never, { force: true, retry: true });
    expect(probed).toEqual([]);
    expect(flat.walk).toBeUndefined();
    expect(flat.read).toHaveLength(4);
    expect(h.memory.get({ x: 0, y: 0, z: 6 })!.unreachable).toBeUndefined(); // read: reachable after all
  });

  it(`reads at most ${MAX_READS_PER_SCAN} per scan, nearest path first, the rest pending; a walk that fails marks the container unreachable`, async () => {
    const containers: Record<string, { kind: string }> = {};
    const answers: Record<string, PathResult> = {};
    for (let i = 0; i < 70; i++) {
      const k = `${(i % 10) - 5},${Math.floor(i / 10)},${(i % 7) - 3}`;
      containers[k] = { kind: 'chest' };
      answers[k] = found(i + 1, { x: (i % 10) - 5, y: Math.floor(i / 10), z: (i % 7) - 3 }); // the fake stands in the chest cell itself
    }
    const first = Object.keys(containers)[0]!;
    const h = fakeHome({ containers, inv: [], probe: async (g) => answers[chestKey((g as { p: Vec3 }).p)], gotoFail: new Set([first]) });
    h.settings.set('homeChestWalk', '100');
    const r = await h.logistics.scan(never);
    expect(r).toMatchObject({ found: 70, reachable: 70 });
    expect(r.read).toHaveLength(MAX_READS_PER_SCAN - 1); // the first one's walk failed
    expect(r.pending).toHaveLength(70 - MAX_READS_PER_SCAN);
    // the pending ones are the longest paths
    const longest = Object.keys(answers).slice(MAX_READS_PER_SCAN);
    expect(r.pending!.map(chestKey).sort()).toEqual(longest.sort());
    const [fx, fy, fz] = first.split(',').map(Number);
    expect(r.unreachable).toEqual([{ p: { x: fx, y: fy, z: fz }, kind: 'chest', reason: 'goto: unreachable', from: expect.anything() as unknown }]); // (Track RF58: where the walk started)
    expect(h.memory.get(r.unreachable![0]!.p)!.unreachable).toBe('goto: unreachable');
    // the next scan of the pending ones reads them
    const next = await h.logistics.scan(never, { force: true, only: r.pending! });
    expect(next.read).toHaveLength(70 - MAX_READS_PER_SCAN);
    expect(next.pending).toEqual([]);
  });

  it('no standable start for the probes: radius only', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [], probe: async () => undefined });
    const r = await h.logistics.scan(never);
    expect(r.walk).toBeUndefined();
    expect(r.read).toHaveLength(1);
  });
});

describe('home logistics: unload', () => {
  it('deposits per the plan, chest by chest, and refreshes the memory on every trip', async () => {
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: [item('coal', 20)] },
        '-3,0,0': { kind: 'chest' },
        '0,0,-4': { kind: 'barrel', items: [item('dirt', 5)] },
      },
      inv: [item('iron_pickaxe', 1), item('coal'), item('cobblestone'), item('cobblestone', 30), item('dirt', 32), item('bread', 5)],
    });
    await h.logistics.scan(never);
    const r: UnloadReport = await h.logistics.unload(never);
    expect(r.ok).toBe(true);
    expect(r.left).toEqual([]);
    expect(r.boxes).toBe(0);
    expect(h.boxes.get('3,0,0')!.slots.filter(Boolean).map((s) => `${s!.count} ${s!.name}`)).toEqual(['64 coal', '20 coal']);
    expect(h.boxes.get('0,0,-4')!.slots.filter(Boolean).map((s) => `${s!.count} ${s!.name}`)).toEqual(['37 dirt']);
    expect(h.inv.filter(Boolean).map((s) => `${s!.count} ${s!.name}`)).toEqual(['1 iron_pickaxe', '16 cobblestone', '5 bread']);
    expect(h.memory.get({ x: 0, y: 0, z: -4 })!.contents).toEqual({ dirt: 37 });
    const line = unloadLine(r);
    expect(line).toContain('64 coal -> chest 3 0 0');
    expect(line).toContain('32 dirt -> barrel 0 0 -4');
    expect(line).toContain('78 cobblestone -> chest -3 0 0');
    expect(line).toContain('kept 16 cobblestone, 1 iron_pickaxe, 5 bread');
    expect(r.requests).toBe(5); // coal: top up 20 -> 64, then a new slot; cobblestone 64 + 14; dirt 32
  });

  it('all chests full: an empty box from the box chest takes the rest and goes back full', async () => {
    // two kinds, fewer than 27 stacks each: no tidy step (a chest's own 27 stacks of one kind would be boxed there)
    const stone = Array.from({ length: 27 }, (_, i) => item(i < 13 ? 'stone' : 'dirt'));
    const boxChest = [item('undyed_shulker_box', 1), item('undyed_shulker_box', 1), ...Array.from({ length: 25 }, () => item('stone'))];
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: stone }, '-3,0,0': { kind: 'chest', items: boxChest } },
      inv: [item('iron_pickaxe', 1), ...Array.from({ length: 5 }, () => item('cobblestone'))],
    });
    await h.logistics.scan(never);
    expect(h.memory.get({ x: -3, y: 0, z: 0 })!.boxes).toEqual({ empty: 2, full: 0 });
    const r = await h.logistics.unload(never);
    expect(r).toMatchObject({ ok: true, boxes: 1, left: [] });
    expect(unloadLine(r)).toBe('unloaded: 304 cobblestone -> shulker box (into chest -3 0 0); 1 shulker box filled and stored; kept 16 cobblestone, 1 iron_pickaxe');
    const chest = h.boxes.get('-3,0,0')!;
    const boxes = chest.slots.map((s, i) => (s && isShulkerBox(s.name) ? shulkerContents(chest.raws[i]) : undefined)).filter((x) => x !== undefined);
    expect(boxes).toEqual([{ cobblestone: 304 }, {}]);
    expect(h.memory.get({ x: -3, y: 0, z: 0 })!.boxes).toEqual({ empty: 1, full: 1 });
    expect(h.calls.filter((c) => c.startsWith('place') || c.startsWith('dig') || c === 'collect')).toHaveLength(3);
    expect([...h.boxes.keys()].sort()).toEqual(['-3,0,0', '3,0,0']); // no box left standing
  });

  it('`all` empties a carried full box first and unloads its items', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('coal', 1)] } },
      inv: [item('iron_pickaxe', 1), item('red_shulker_box', 1)],
      invRaws: [undefined, nbt([{ name: 'coal', count: 100 }])],
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never, { all: true });
    expect(r).toMatchObject({ ok: true, emptied: 1 });
    expect(h.boxes.get('3,0,0')!.slots.filter(Boolean).reduce((a, s) => a + s!.count, 0)).toBe(101);
    // the box came back empty and is kept (the stash step's box)
    const box = h.inv.findIndex((s) => s?.name === 'red_shulker_box');
    expect(box).toBeGreaterThanOrEqual(0);
    expect(shulkerContents(h.invRaws[box])).toEqual({});
  });

  it('`all` with a nearly full inventory: the emptied box keeps its slot (the contents never fill it), so it is picked up again and emptied for good once the rest is unloaded', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', size: 100 } },
      inv: [item('red_shulker_box', 1), ...Array.from({ length: 33 }, () => item('gravel'))], // 2 free slots, 3 once the box is placed
      invRaws: [nbt(Array.from({ length: 27 }, () => ({ name: 'sand', count: 64 })))],
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never, { all: true });
    expect(r).toMatchObject({ ok: true, emptied: 1 });
    expect([...h.boxes.keys()]).toEqual(['3,0,0']); // no box left standing
    const box = h.inv.findIndex((s) => s?.name === 'red_shulker_box');
    expect(box).toBeGreaterThanOrEqual(0); // carried again, not left on the ground
    expect(shulkerContents(h.invRaws[box])).toEqual({}); // two stacks out (one slot held back for the box), unloaded, then the rest
    const c = h.boxes.get('3,0,0')!;
    expect(c.slots.reduce((a, s, i) => a + (s?.name === 'sand' ? s.count : 0) + (s && isShulkerBox(s.name) ? (shulkerContents(c.raws[i]).sand ?? 0) : 0), 0)).toBe(27 * 64);
  });

  it('`all` empties every full box it carries and unloads each one before the next (not the fireworks box)', async () => {
    const stacks = (name: string) => Array.from({ length: 27 }, () => ({ name, count: 64 }));
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', size: 54 }, '-3,0,0': { kind: 'chest', size: 54 } },
      inv: [item('red_shulker_box', 1), item('blue_shulker_box', 1), item('lime_shulker_box', 1), item('yellow_shulker_box', 1), ...Array.from({ length: 20 }, () => item('gravel'))], // 12 free slots: no box fits at once
      invRaws: [nbt(stacks('sand')), nbt(stacks('clay_ball')), nbt(stacks('flint')), nbt([{ name: 'firework_rocket', count: 64 }])],
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never, { all: true });
    expect(r).toMatchObject({ ok: true, emptied: 3, left: [] });
    expect([...h.boxes.keys()].sort()).toEqual(['-3,0,0', '3,0,0']); // no box left standing
    // nothing but boxes (the fireworks box and the spare kept for the stash step) stays in the inventory
    expect(h.inv.filter((s) => s && !isShulkerBox(s.name))).toEqual([]);
    const rocket = h.inv.findIndex((s) => s?.name === 'yellow_shulker_box');
    expect(shulkerContents(h.invRaws[rocket])).toEqual({ firework_rocket: 64 });
    // the boxes still carried are empty; the stacks of all three are in the chests, loose or boxed again by the unloader
    for (const [i, s] of h.inv.entries()) if (s && isShulkerBox(s.name) && i !== rocket) expect(shulkerContents(h.invRaws[i])).toEqual({});
    const inChests = [...h.boxes.values()].flatMap((c) => c.slots.map((s, i) => ({ s, raw: c.raws[i] }))).filter((x) => x.s);
    const total = (name: string) => inChests.reduce((a, x) => a + (x.s!.name === name ? x.s!.count : 0) + (isShulkerBox(x.s!.name) ? (shulkerContents(x.raw)[name] ?? 0) : 0), 0);
    expect([total('sand'), total('clay_ball'), total('flint'), total('gravel')]).toEqual([27 * 64, 27 * 64, 27 * 64, 20 * 64]);
  });

  it('a cancelled job ends `interrupted`; no home or no chest answer at once', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [item('coal')] });
    await h.logistics.scan(never);
    h.setCancel('goto');
    const r = await h.logistics.unload(() => h.cancelled());
    expect(r.reason).toBe('interrupted');
    const empty = fakeHome({ containers: {}, inv: [item('coal')] });
    expect((await empty.logistics.unload(never)).reason).toBe('no_chests');
    expect(unloadLine(await empty.logistics.unload(never))).toBe('unload: I know no chest near home yet (!chests scan)');
  });
});

// ---- processes ---------------------------------------------------------------------------------

function fakeRunner() {
  const calls: string[] = [];
  let release: (() => void) | undefined;
  const scanRep = (): ScanReport => ({ ok: true, found: 1, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1, pending: runner.nextPending.splice(0) });
  const unloadRep = (moved = 1): UnloadReport => ({ ok: true, moved: moved ? [{ name: 'coal', count: 64, to: 'chest 1 2 3' }] : [], kept: [], left: [], boxes: 0, emptied: 0, chests: 1, requests: 1, shared: 1, ms: 1 });
  const runner: HomeRunner & { calls: string[]; finish(): void; nextPending: Vec3[]; tidyBoxed: number; sparesMoved: number } = {
    calls,
    nextPending: [],
    tidyBoxed: 0,
    sparesMoved: 4,
    // the spares job
    returnSpares: (c) => {
      calls.push('spares');
      return new Promise((r) => {
        release = () => r(c() ? { ...unloadRep(0), ok: false, reason: 'interrupted' } : { ...unloadRep(0), moved: runner.sparesMoved ? [{ name: 'green_shulker_box', count: runner.sparesMoved, to: 'chest 4 5 6' }] : [] });
      });
    },
    tidy: (c) => {
      calls.push('tidy');
      return new Promise((r) => {
        release = () => r({ ...unloadRep(0), ok: !c(), boxed: Array.from({ length: runner.tidyBoxed }, () => ({ item: 'cobblestone', stacks: 27, chest: 'chest 1 2 3', from: 'chest 4 5 6', took: 27, rounds: 1, ms: 1 })) });
      });
    },
    unload: (c, o) => {
      calls.push(`unload${o?.all ? ' all' : ''}`);
      return new Promise((r) => {
        release = () => r(c() ? { ...unloadRep(0), ok: false, reason: 'interrupted' } : unloadRep());
      });
    },
    scan: (c, o) => {
      calls.push(`scan${o?.only ? ` only ${o.only.length}` : ''}`);
      return new Promise((r) => {
        release = () => r(c() ? { ...scanRep(), ok: false, reason: 'interrupted' } : scanRep());
      });
    },
    cancel: () => calls.push('cancel'),
    finish: () => release?.(),
  };
  return runner;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('home logistics: boxing at the chests and named boxes (Track AV)', () => {
  const cobble27 = () => Array.from({ length: 27 }, () => item('cobblestone'));
  const box = () => item('undyed_shulker_box', 1);

  it("the owner's cobblestone: the full chest's stacks into a spare from the box chest, the box back into that chest, then the bot's 10 stacks", async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: cobble27() }, '-3,0,0': { kind: 'chest', items: [box(), box(), box()] } },
      inv: Array.from({ length: 10 }, () => item('cobblestone')),
    });
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(never);
    expect(h.logistics.plan().steps).toEqual([{ kind: 'box', item: 'cobblestone', chest: '3,0,0', stacks: 27, produce: 0, spare: '-3,0,0' }]);
    const r = await h.logistics.unload(never);
    expect(r.ok).toBe(true);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'cobblestone', stacks: 27, chest: 'chest 3 0 0', from: 'chest -3 0 0', took: 25 })]);
    expect(r.left).toEqual([]);
    expect(h.inv.filter((s) => s?.name === 'cobblestone')).toEqual([]);
    const c = h.boxes.get('3,0,0')!;
    expect(c.slots.filter((s) => s?.name === 'cobblestone').length).toBe(10);
    const boxIdx = c.slots.findIndex((s) => s?.name === 'undyed_shulker_box');
    expect(shulkerContents(c.raws[boxIdx])).toEqual({ cobblestone: 27 * 64 });
    expect(h.boxes.get('-3,0,0')!.slots.filter(Boolean)).toHaveLength(2);
    // the memory: the box with its contents, the loose stacks
    expect(h.memory.get({ x: 3, y: 0, z: 0 })).toMatchObject({ contents: { cobblestone: 640, undyed_shulker_box: 1 }, boxes: { empty: 0, full: 1 }, inBoxes: { cobblestone: 1728 }, free: 16 });
    expect(h.memory.get({ x: -3, y: 0, z: 0 })!.boxes).toEqual({ empty: 2, full: 0 });
    expect(unloadLine(r)).toBe('unloaded: 512 cobblestone -> chest 3 0 0; boxed 27 stacks of cobblestone from chest 3 0 0 into a shulker (box from chest -3 0 0)');
  });

  it('bot_loot boxes: the full one is emptied and its sand unloaded (boxing as needed), both stay carried and empty; a named box in a chest is no spare', async () => {
    const sand17 = Array.from({ length: 17 }, () => item('sand'));
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: sand17 },
        // a chest with a named empty box first, then 3 spares
        '-3,0,0': { kind: 'chest', items: [box(), box(), box(), box()], raws: [namedBox('bot_loot')] },
      },
      inv: [box(), box(), ...Array.from({ length: 20 }, () => item('sand'))],
      invRaws: [namedBox('§6Bot_Loot', Array.from({ length: 27 }, () => ({ name: 'sand', count: 64 }))), namedBox('bot_loot')],
    });
    await h.logistics.scan(never);
    expect(h.memory.get({ x: -3, y: 0, z: 0 })!.boxes).toEqual({ empty: 3, full: 0 }); // the named one is not counted
    const r = await h.logistics.unload(never);
    expect(r.ok).toBe(true);
    expect(r.left).toEqual([]);
    expect(r.emptiedNamed).toBe(1);
    expect(r.namedKept).toBe(2);
    expect(unloadLine(r)).toContain('kept 2 bot_loot boxes');
    // both named boxes carried, empty, still named
    const named = h.inv.map((s, i) => ({ s, raw: h.invRaws[i] })).filter((x) => x.s && isShulkerBox(x.s.name));
    expect(named).toHaveLength(2);
    for (const x of named) {
      expect(shulkerContents(x.raw)).toEqual({});
      expect(JSON.stringify(displayOf(x.raw))).toMatch(/bot_loot/i);
    }
    expect(h.inv.some((s) => s?.name === 'sand')).toBe(false);
    // all 64 stacks of sand in the sand chest, loose or boxed (2 boxes), the named box of the spare chest untouched
    const c = h.boxes.get('3,0,0')!;
    const boxedSand = c.slots.reduce((a, s, i) => a + (s && isShulkerBox(s.name) ? (shulkerContents(c.raws[i]).sand ?? 0) : 0), 0);
    const loose = c.slots.reduce((a, s) => a + (s?.name === 'sand' ? s.count : 0), 0);
    expect(boxedSand + loose).toBe(64 * 64);
    // one full box of sand out of the loose stacks and the bot_loot box (fill), then the chest's own stacks boxed
    expect(r.filled).toEqual([expect.objectContaining({ item: 'sand', chest: 'chest 3 0 0', from: 'chest -3 0 0', took: 448 })]);
    expect(r.boxed!.length).toBe(1);
    const spareChest = h.boxes.get('-3,0,0')!;
    expect(JSON.stringify(displayOf(spareChest.raws[0]))).toContain('bot_loot');
  });

  it('a bot_loot box that is not picked up again: the items it held are still unloaded (one more pass), no further box is emptied', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('sand')] } },
      inv: [box(), box()],
      invRaws: [namedBox('bot_loot', Array.from({ length: 5 }, () => ({ name: 'sand', count: 64 }))), namedBox('bot_loot', [{ name: 'sand', count: 64 }])],
    });
    await h.logistics.scan(never);
    h.fail.pickup = true;
    const r = await h.logistics.unload(never);
    expect(h.inv.some((s) => s?.name === 'sand')).toBe(false); // before: the 5 stacks stayed in the inventory
    expect(h.boxes.get('3,0,0')!.slots.reduce((a, s) => a + (s?.name === 'sand' ? s.count : 0), 0)).toBe(6 * 64);
    expect(r.emptiedNamed).toBe(1); // the lost box; the second (still carried, still holding its stack) is left for the next !unload
    expect(h.inv.filter((s) => s && isShulkerBox(s.name))).toHaveLength(1);
  });

  it('a box left on the ground: once its items are unloaded the bot walks back to it and picks it up', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('sand')] } },
      inv: [box()],
      invRaws: [namedBox('bot_loot', Array.from({ length: 5 }, () => ({ name: 'sand', count: 64 })))],
    });
    await h.logistics.scan(never);
    h.fail.pickup = true;
    h.fail.pickupUntilNear = true;
    await h.logistics.unload(never);
    expect(h.inv.some((s) => s?.name === 'sand')).toBe(false);
    expect(h.inv.filter((s) => s && isShulkerBox(s.name))).toHaveLength(1);
  });

  it('the compact runner (Track AV/AW): called once with plan.compact before the chest trips, its fragment in the reply; none installed: unchanged', async () => {
    const build = () => {
      const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [...Array.from({ length: 26 }, () => item('iron_ingot')), item('iron_ingot', 10)] } }, inv: [item('iron_ingot'), item('iron_ingot')] });
      h.settings.set('throwawayMin', '0');
      return h;
    };
    const calls: unknown[] = [];
    setCompactPlanner((sl) => [{ kind: 'iron_ingot', count: sl.filter((x) => x.name === 'iron_ingot').reduce((a, x) => a + x.count, 0) - 2 }]);
    setCompactRunner(async (list) => {
      calls.push(list);
      return 'compacted 126 iron_ingot into 14 iron_block';
    });
    try {
      const h = build();
      await h.logistics.scan(never);
      expect(h.logistics.plan().compact).toEqual([{ kind: 'iron_ingot', count: 126 }]);
      const r = await h.logistics.unload(never);
      expect(calls).toEqual([[{ kind: 'iron_ingot', count: 126 }]]);
      expect(r.compacted).toBe('compacted 126 iron_ingot into 14 iron_block');
      expect(unloadLine(r)).toContain('; compacted 126 iron_ingot into 14 iron_block');
    } finally {
      setCompactRunner(undefined);
    }
    // a runner that throws: the reply says so, the unload goes on
    setCompactRunner(async () => {
      throw new Error('no crafting table');
    });
    try {
      const h3 = build();
      await h3.logistics.scan(never);
      const r3 = await h3.logistics.unload(never);
      expect(r3.compacted).toBe('compact failed: no crafting table');
      expect(r3.moved).toEqual([{ name: 'iron_ingot', count: 54, to: 'chest 3 0 0' }]);
    } finally {
      setCompactRunner(undefined);
      setCompactPlanner(undefined);
    }
    const h2 = build();
    await h2.logistics.scan(never);
    const r2 = await h2.logistics.unload(never);
    expect(r2.compacted).toBeUndefined();
    expect(r2.moved).toEqual([{ name: 'iron_ingot', count: 54, to: 'chest 3 0 0' }]);
    expect(calls).toHaveLength(1);
  });

  describe('box step failures (Track AV)', () => {
    const owner = () => {
      const h = fakeHome({
        containers: { '3,0,0': { kind: 'chest', items: cobble27() }, '-3,0,0': { kind: 'chest', items: [box(), box(), box()] } },
        inv: Array.from({ length: 10 }, () => item('cobblestone')),
      });
      h.settings.set('throwawayMin', '0');
      return h;
    };
    const boxesCarried = (h: ReturnType<typeof owner>) => h.inv.filter((s) => s && isShulkerBox(s.name)).length;
    const boxesOnGround = (h: ReturnType<typeof owner>) => [...h.boxes.keys()].filter((k) => k !== '3,0,0' && k !== '-3,0,0');

    it('the place fails: no box step, the cobblestone goes by the other rules, nothing left in the world', async () => {
      const h = owner();
      await h.logistics.scan(never);
      h.fail.place = true;
      const r = await h.logistics.unload(never);
      expect(r.ok).toBe(true);
      expect(r.boxed ?? []).toEqual([]);
      // the stacks taken out for the box went back; every cobblestone is stored, none carried
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      const stored = [...h.boxes.values()].reduce((n, b) => n + b.slots.reduce((m, x) => m + (x?.name === 'cobblestone' ? x.count : 0), 0), 0);
      expect(stored).toBe(27 * 64 + 640);
      expect(boxesOnGround(h)).toEqual([]);
    });

    it('the pickup fails: the step ends with the reason, the job goes on', async () => {
      const h = owner();
      await h.logistics.scan(never);
      h.fail.pickup = true;
      const r = await h.logistics.unload(never);
      expect(r.ok).toBe(true);
      expect(r.boxed ?? []).toEqual([]);
    });

    it('the target chest filled up meanwhile: storing the full box fails, the box stays carried', async () => {
      const h = owner();
      await h.logistics.scan(never);
      h.fail.onDig = () => {
        const c = h.boxes.get('3,0,0')!;
        c.slots.forEach((x, i) => {
          if (!x) c.slots[i] = item('stone');
        });
      };
      const r = await h.logistics.unload(never);
      expect(r.boxed ?? []).toEqual([]);
      expect(h.inv.some((s, i) => s && isShulkerBox(s.name) && shulkerContents(h.invRaws[i]).cobblestone === 1728) || h.boxes.get('-3,0,0')!.slots.some((s, i) => s && isShulkerBox(s.name) && shulkerContents(h.boxes.get('-3,0,0')!.raws[i]).cobblestone === 1728)).toBe(true);
      expect(boxesOnGround(h)).toEqual([]);
    });

    it('the spare chest was emptied meanwhile: no box step, the memory follows', async () => {
      const h = owner();
      await h.logistics.scan(never);
      h.boxes.get('-3,0,0')!.slots.fill(null);
      const r = await h.logistics.unload(never);
      expect(r.boxed ?? []).toEqual([]);
      expect(h.memory.get({ x: -3, y: 0, z: 0 })!.boxes.empty).toBe(0);
      expect(boxesCarried(h)).toBe(0);
    });

    it('a box broken by someone else before the bot breaks it: no dig, picked up all the same', async () => {
      const h = owner();
      await h.logistics.scan(never);
      h.fail.breakOnClose = true;
      const r = await h.logistics.unload(never);
      expect(r.boxed?.length).toBe(1);
      expect(h.calls.filter((c) => c.startsWith('dig'))).toEqual([]);
      expect(boxesOnGround(h)).toEqual([]);
    });

    it('a box without its wire item is unknown: kept, never a spare, never stored', () => {
      const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: cobble27() } }, inv: [box(), ...Array.from({ length: 3 }, () => item('cobblestone'))] });
      h.invRaws[0] = undefined;
      h.settings.set('throwawayMin', '0');
      const p = h.logistics.plan();
      expect(p.kept).toContainEqual({ name: 'undyed_shulker_box', count: 1, why: 'unknown_box' });
      expect(p.moves.some((m) => m.slot === 0)).toBe(false);
    });
  });

  describe('fill steps: full boxes out of what the bot carries', () => {
    const deep = 'cobbled_deepslate';
    const tenStacks = () => Array.from({ length: 10 }, () => ({ name: deep, count: 64 }));
    /** 4 bot_loot boxes of 10 stacks, 2 loose stacks, `filler` stacks of oak logs (a small inventory; another family than the deepslate's, so they go to the empty chest); a chest with 5 stacks of deepslate, a chest of 3 spares, an empty chest. */
    const owner = (filler = 20) => {
      const h = fakeHome({
        containers: {
          '3,0,0': { kind: 'chest', items: Array.from({ length: 5 }, () => item(deep)) },
          '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
          '0,0,4': { kind: 'chest' },
        },
        inv: [box(), box(), box(), box(), item(deep), item(deep), ...Array.from({ length: filler }, () => item('oak_log'))],
        invRaws: [namedBox('bot_loot', tenStacks()), namedBox('bot_loot', tenStacks()), namedBox('bot_loot', tenStacks()), namedBox('bot_loot', tenStacks())],
      });
      h.settings.set('throwawayMin', '0');
      return h;
    };
    /** Deepslate anywhere: loose or in boxes, carried, in the chests, in boxes standing in the world. */
    const total = (h: ReturnType<typeof owner>): number => {
      let n = h.inv.reduce((a, x, i) => a + (x?.name === deep ? x.count : 0) + (x && isShulkerBox(x.name) ? (shulkerContents(h.invRaws[i])[deep] ?? 0) : 0), 0);
      for (const b of h.boxes.values()) n += b.slots.reduce((a, x, i) => a + (x?.name === deep ? x.count : 0) + (x && isShulkerBox(x.name) ? (shulkerContents(b.raws[i])[deep] ?? 0) : 0), 0);
      return n;
    };
    const onGround = (h: ReturnType<typeof owner>) => [...h.boxes.keys()].filter((k) => !['3,0,0', '-3,0,0', '0,0,4'].includes(k));
    const lootBoxes = (h: ReturnType<typeof owner>) => h.inv.map((x, i) => ({ x, raw: h.invRaws[i] })).filter((y) => y.x && isShulkerBox(y.x.name) && JSON.stringify(displayOf(y.raw) ?? '').includes('bot_loot'));

    it("the owner's deepslate: in rounds through the bot_loot boxes (a small inventory), one full box into the deepslate chest, the rest loose; the boxes kept, empty", async () => {
      const h = owner();
      await h.logistics.scan(never);
      expect(h.logistics.plan().steps).toEqual([{ kind: 'fill', item: deep, chest: '3,0,0', spare: '-3,0,0' }]);
      const before = total(h);
      const r = await h.logistics.unload(never);
      expect(r.ok).toBe(true);
      expect(r.left).toEqual([]);
      expect(r.filled).toEqual([expect.objectContaining({ item: deep, chest: 'chest 3 0 0', from: 'chest -3 0 0', took: 1600 })]);
      // 10 free slots, 2 kept free while a box stands: at most 8 stacks a take, so several rounds
      expect(r.filled![0]!.rounds).toBeGreaterThan(1);
      const c = h.boxes.get('3,0,0')!;
      const boxes = c.slots.map((x, i) => (x && isShulkerBox(x.name) ? shulkerContents(c.raws[i]) : undefined)).filter(Boolean);
      expect(boxes).toEqual([{ [deep]: 1728 }]);
      expect(c.slots.reduce((a, x) => a + (x?.name === deep ? x.count : 0), 0)).toBe(5 * 64 + 4 * 640 + 128 - 1728);
      expect(h.boxes.get('-3,0,0')!.slots.filter(Boolean)).toHaveLength(2);
      expect(lootBoxes(h)).toHaveLength(4);
      for (const b of lootBoxes(h)) expect(shulkerContents(b.raw)).toEqual({});
      expect(h.inv.some((x) => x?.name === deep)).toBe(false);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
      expect(h.memory.get({ x: 3, y: 0, z: 0 })).toMatchObject({ inBoxes: { [deep]: 1728 }, boxes: { empty: 0, full: 1 } });
      expect(unloadLine(r)).toContain(`boxed 1 full box of ${deep} into chest 3 0 0`);
      expect(unloadLine(r)).toContain('kept 4 bot_loot boxes');
    });

    it('a carried spare is used first (no trip to the chest of spares)', async () => {
      const h = owner(0);
      h.inv[6] = box();
      h.invRaws[6] = nbt([]);
      await h.logistics.scan(never);
      expect(h.logistics.plan().steps).toEqual([{ kind: 'fill', item: deep, chest: '3,0,0', spare: 'carried' }]);
      const r = await h.logistics.unload(never);
      expect(r.filled).toEqual([expect.objectContaining({ from: 'my inventory' })]);
      expect(h.boxes.get('-3,0,0')!.slots.filter(Boolean)).toHaveLength(3);
      expect(onGround(h)).toEqual([]);
    });

    it('the place fails: no fill, the deepslate unloads loose as today (what stays in the bot_loot boxes stays), nothing lost or left in the world', async () => {
      const h = owner();
      await h.logistics.scan(never);
      const before = total(h);
      h.fail.place = true;
      const r = await h.logistics.unload(never);
      expect(r.filled).toEqual([]);
      expect(h.inv.some((x) => x?.name === deep)).toBe(false);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
      // the spare went back to the chest of spares
      expect(h.boxes.get('-3,0,0')!.slots.filter(Boolean)).toHaveLength(3);
      expect(lootBoxes(h)).toHaveLength(4);
    });

    it('the spare is placed while the job is cancelled: it is broken and picked up again, the job ends interrupted', async () => {
      const h = owner();
      await h.logistics.scan(never);
      const before = total(h);
      let stop = false;
      h.fail.onPlaced = (key) => {
        if (h.boxes.get(key)!.display === undefined) stop = true; // the spare (unnamed), not a bot_loot box
      };
      const r = await h.logistics.unload(() => stop);
      expect(r.reason).toBe('interrupted');
      expect(onGround(h)).toEqual([]);
      expect(total(h)).toBe(before);
      // resumed (a fresh run): the fill goes on from what is there
      const r2 = await h.logistics.unload(never);
      expect(r2.filled).toHaveLength(1);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
    });

    it('the deepslate chest filled up meanwhile: the full box goes into the emptiest other chest (never the chest of spares); nothing lost', async () => {
      const h = owner();
      await h.logistics.scan(never);
      const before = total(h);
      let filled = false;
      h.fail.onDig = (key) => {
        const b = h.boxes.get(key)!;
        if (b.display !== undefined || filled || b.slots.filter(Boolean).length < 27) return;
        filled = true;
        const c = h.boxes.get('3,0,0')!;
        c.slots.forEach((x, i) => {
          if (!x) c.slots[i] = item('dirt');
        });
      };
      const r = await h.logistics.unload(never);
      expect(filled).toBe(true);
      expect(r.filled).toEqual([expect.objectContaining({ item: deep, chest: 'chest 0 0 4' })]);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
      const other = h.boxes.get('0,0,4')!;
      expect(other.slots.some((x, i) => x && isShulkerBox(x.name) && shulkerContents(other.raws[i])[deep] === 1728)).toBe(true);
      const spareChest = h.boxes.get('-3,0,0')!;
      expect(spareChest.slots.some((x, i) => x && isShulkerBox(x.name) && Object.keys(shulkerContents(spareChest.raws[i])).length > 0)).toBe(false); // no full box in the chest of spares
    });

    it('the filled spare is not picked up again: it is fetched at the end of the run, nothing lost', async () => {
      const h = owner(0);
      await h.logistics.scan(never);
      const before = total(h);
      h.fail.onDig = (key) => {
        if (h.boxes.get(key)!.display === undefined) {
          h.fail.pickup = true;
          h.fail.pickupUntilNear = true;
        }
      };
      const r = await h.logistics.unload(never);
      expect(onGround(h)).toEqual([]);
      expect(total(h)).toBe(before);
      // walked back to it at once, and the box was stored as planned
      expect(r.filled).toHaveLength(1);
    });

    it('M2: too little room for the rounds: the fill is put off until the other items are away, then done; no partly filled box anywhere', async () => {
      const h = owner(26); // 4 bot_loot boxes, 2 loose stacks, 26 stacks of oak logs: 4 free slots (3 with the spare)
      await h.logistics.scan(never);
      const before = total(h);
      const r = await h.logistics.unload(never);
      expect(r.filled).toEqual([expect.objectContaining({ item: deep, chest: 'chest 3 0 0' })]);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
      expect(h.inv.some((x) => x?.name === 'oak_log')).toBe(false);
      const partly = [...h.boxes.values()].flatMap((b) => b.slots.map((x, i) => (x && isShulkerBox(x.name) ? (shulkerContents(b.raws[i])[deep] ?? 0) : -1))).filter((n) => n > 0 && n < 1728);
      expect(partly).toEqual([]);
    });

    it('M3: a bot_loot box not picked up after a take is fetched at once and stays a bot_loot box (never the spare)', async () => {
      const h = owner(0);
      await h.logistics.scan(never);
      const before = total(h);
      let once = false;
      h.fail.onDig = (key) => {
        if (!once && h.boxes.get(key)!.display !== undefined) {
          once = true;
          h.fail.pickup = true;
          h.fail.pickupUntilNear = true;
        }
      };
      const r = await h.logistics.unload(never);
      expect(once).toBe(true);
      expect(r.filled).toHaveLength(1);
      expect(lootBoxes(h)).toHaveLength(4);
      expect(total(h)).toBe(before);
      expect(onGround(h)).toEqual([]);
    });

    it('M4: cancelled while a bot_loot box lies unpicked: it is remembered and fetched by the next run', async () => {
      const h = owner(0);
      await h.logistics.scan(never);
      const before = total(h);
      let stop = false;
      h.fail.onDig = (key) => {
        if (!stop && h.boxes.get(key)!.display !== undefined) {
          stop = true;
          h.fail.pickup = true;
        }
      };
      const r = await h.logistics.unload(() => stop);
      expect(r.reason).toBe('interrupted');
      expect(lootBoxes(h)).toHaveLength(3);
      h.fail.pickup = false;
      const r2 = await h.logistics.unload(never);
      expect(r2.ok).toBe(true);
      expect(lootBoxes(h)).toHaveLength(4);
      expect(total(h)).toBe(before);
    });
  });

  describe("tidy steps: a home chest's own 27 full stacks of one item into a box there", () => {
    const home = (stacks: number, count = 64) => {
      const h = fakeHome({
        containers: {
          '3,0,0': { kind: 'chest', items: Array.from({ length: stacks }, () => item('cobblestone', count)) },
          '-3,0,0': { kind: 'chest', items: [box(), box(), box(), ...Array.from({ length: 20 }, () => item('cobblestone'))] }, // the chest of spares: never tidied
        },
        inv: [item('iron_pickaxe', 1)],
      });
      h.settings.set('throwawayMin', '0');
      return h;
    };
    const onGround = (h: ReturnType<typeof home>) => [...h.boxes.keys()].filter((k) => k !== '3,0,0' && k !== '-3,0,0');
    const cobbleIn = (h: ReturnType<typeof home>, key: string) => h.boxes.get(key)!.slots.reduce((a, x) => a + (x?.name === 'cobblestone' ? x.count : 0), 0);

    it('!unload, the bot carrying none of it: the chest of 30 stacks holds 1 full box + 3 stacks after, the spare chest one box fewer', async () => {
      const h = home(30, 64);
      await h.logistics.scan(never);
      expect(h.logistics.plan().steps).toEqual([]); // not part of the bot's own unload plan
      expect(h.logistics.tidyDue()).toBe(true);
      const r = await h.logistics.unload(never);
      expect(r.ok).toBe(true);
      expect(r.boxed).toEqual([expect.objectContaining({ item: 'cobblestone', stacks: 27, chest: 'chest 3 0 0', from: 'chest -3 0 0' })]);
      const c = h.boxes.get('3,0,0')!;
      expect(c.slots.map((x, i) => (x && isShulkerBox(x.name) ? shulkerContents(c.raws[i]) : undefined)).filter(Boolean)).toEqual([{ cobblestone: 1728 }]);
      expect(cobbleIn(h, '3,0,0')).toBe(3 * 64);
      expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
      expect(cobbleIn(h, '-3,0,0')).toBe(20 * 64);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      expect(onGround(h)).toEqual([]);
      expect(h.logistics.tidyDue()).toBe(false);
      expect(unloadLine(r)).toContain('boxed 27 stacks of cobblestone from chest 3 0 0 into a shulker (box from chest -3 0 0)');
    });

    it('the chore job (tidy): at most MAX_TIDY_STEPS, stops when no spare is left', async () => {
      const h = home(27, 64);
      await h.logistics.scan(never);
      const r = await h.logistics.tidy(never);
      expect(r.ok).toBe(true);
      expect(r.boxed).toHaveLength(1);
      expect(cobbleIn(h, '3,0,0')).toBe(0);
      expect(onGround(h)).toEqual([]);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
    });

    it("27 stacks' worth in partial stacks (26 full): no tidy step is due (M1: the chore never retries it), nothing moves", async () => {
      const h = home(27, 64);
      h.boxes.get('3,0,0')!.slots[0] = item('cobblestone', 60);
      h.boxes.get('3,0,0')!.slots[1] = item('cobblestone', 4);
      h.boxes.get('3,0,0')!.slots.push(item('cobblestone', 64));
      await h.logistics.scan(never);
      expect(h.memory.get({ x: 3, y: 0, z: 0 })!.fullStacks).toEqual({ cobblestone: 26 });
      expect(h.logistics.tidyDue()).toBe(false);
      const r = await h.logistics.tidy(never);
      expect(r.boxed).toEqual([]);
      expect(cobbleIn(h, '3,0,0')).toBe(27 * 64);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name)).length + h.inv.filter((x) => x && isShulkerBox(x.name)).length).toBe(3);
      expect(onGround(h)).toEqual([]);
    });

    it('the place fails: the stacks taken out go back into the chest', async () => {
      const h = home(27, 64);
      await h.logistics.scan(never);
      h.fail.place = true;
      const r = await h.logistics.tidy(never);
      expect(r.boxed).toEqual([]);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      expect(cobbleIn(h, '3,0,0')).toBe(27 * 64); // back into the chest they came from
      expect(onGround(h)).toEqual([]);
      // M1: not tried again until that chest is read anew
      expect(h.logistics.tidyDue()).toBe(false);
    });

    // Track RF5: on the live world a tidy step took a second empty box out of a chest, failed, and the bot carried it on
    // with nothing said (the put-back matched only a box holding the item)
    const boxesIn = (h: ReturnType<typeof home>, key: string) => h.boxes.get(key)!.slots.filter((x) => x && isShulkerBox(x.name)).length;
    const boxesCarried = (h: ReturnType<typeof home>) => h.inv.filter((x) => x && isShulkerBox(x.name)).length;

    it('Track RF5: the place fails: the empty spare the step took goes back into the chest it came from, and a log line says so', async () => {
      const lines: string[] = [];
      const log = { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: (m: string) => void lines.push(m), debug: () => undefined };
      const h = fakeHome({
        containers: {
          '3,0,0': { kind: 'chest', items: Array.from({ length: 27 }, () => item('cobblestone', 64)) },
          '-3,0,0': { kind: 'chest', items: [box(), box(), box(), ...Array.from({ length: 20 }, () => item('cobblestone'))] },
        },
        inv: [item('iron_pickaxe', 1)],
        log,
      });
      h.settings.set('throwawayMin', '0');
      await h.logistics.scan(never);
      h.fail.place = true;
      const r = await h.logistics.tidy(never);
      expect(r.boxed).toEqual([]);
      expect(boxesCarried(h)).toBe(0);
      expect(boxesIn(h, '-3,0,0')).toBe(3);
      expect(cobbleIn(h, '3,0,0')).toBe(27 * 64);
      expect(lines.filter((l) => l.includes('put the empty shulker box taken for cobblestone back into chest -3 0 0'))).toHaveLength(1);
    });

    it('Track RF5: the bot keeps its own empty spare: only the one the step took goes back', async () => {
      const h = home(27, 64);
      h.inv[9] = box(); // the one kept for the stash step (no bot_loot box carried): never this step's spare
      await h.logistics.scan(never);
      h.fail.place = true;
      await h.logistics.tidy(never);
      expect(boxesCarried(h)).toBe(1);
      expect(boxesIn(h, '-3,0,0')).toBe(3);
    });

    it('Track RF5: every hotbar slot holding what the bot keeps: no spare is taken (it could never be placed), nothing carried away', async () => {
      const h = home(27, 64);
      const kit = ['iron_pickaxe', 'iron_axe', 'iron_shovel', 'iron_sword', 'iron_hoe', 'shears', 'diamond_pickaxe', 'diamond_axe', 'diamond_shovel'];
      kit.forEach((n, i) => (h.inv[i] = item(n, 1)));
      for (let i = 9; i < 35; i++) h.inv[i] = item('stone'); // one main slot free: nothing can leave the hotbar
      await h.logistics.scan(never);
      const r = await h.logistics.tidy(never);
      expect(r.boxed ?? []).toEqual([]);
      expect(boxesCarried(h)).toBe(0);
      expect(boxesIn(h, '-3,0,0')).toBe(3);
      expect(h.calls.filter((c) => c.startsWith('place'))).toEqual([]);
    });

    it('Track RF5: a spare that cannot go back is said in the end line', async () => {
      const h = home(27, 64);
      await h.logistics.scan(never);
      // the place fails, and meanwhile someone fills the chest of spares: the box cannot go back
      const spares = h.boxes.get('-3,0,0')!;
      Object.defineProperty(h.fail, 'place', {
        get: () => {
          for (let i = 0; i < 27; i++) spares.slots[i] ??= item('dirt', 64);
          return true;
        },
      });
      const r = await h.logistics.unload(never);
      expect(boxesCarried(h)).toBe(1);
      expect(unloadLine(r)).toContain('kept an empty shulker box from chest -3 0 0: it could not go back');
    });

    /** Cobblestone in chest 3 (loose and in its boxes), and whether any box elsewhere holds some. */
    const inChest = (h: ReturnType<typeof home>) => {
      const c = h.boxes.get('3,0,0')!;
      return c.slots.reduce((a, x, i) => a + (x?.name === 'cobblestone' ? x.count : 0) + (x && isShulkerBox(x.name) ? (shulkerContents(c.raws[i]).cobblestone ?? 0) : 0), 0);
    };
    const boxedElsewhere = (h: ReturnType<typeof home>) =>
      h.inv.some((x, i) => x && isShulkerBox(x.name) && shulkerSlotsUsedOf(h.invRaws[i]) > 0) || h.boxes.get('-3,0,0')!.slots.some((x, i) => x && isShulkerBox(x.name) && shulkerSlotsUsedOf(h.boxes.get('-3,0,0')!.raws[i]) > 0);

    it('H2: a tidy step failing after its first round puts the partly filled box and the stacks back into that chest', async () => {
      const h = home(27, 64);
      for (let i = 1; i <= 20; i++) h.inv[i] = item('stone'); // 15 free slots: two rounds
      await h.logistics.scan(never);
      h.fail.onDig = () => {
        h.fail.place = true; // the second round's place fails
      };
      const r = await h.logistics.tidy(never);
      expect(r.boxed).toEqual([]);
      expect(inChest(h)).toBe(27 * 64);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      expect(boxedElsewhere(h)).toBe(false);
      expect(onGround(h)).toEqual([]);
    });

    it('H2: an interrupted tidy step: what it took goes back into that chest at the start of the next run', async () => {
      const h = home(27, 64);
      for (let i = 1; i <= 20; i++) h.inv[i] = item('stone');
      await h.logistics.scan(never);
      let stop = false;
      h.fail.onDig = () => {
        stop = true;
      };
      const r = await h.logistics.tidy(() => stop);
      expect(r.reason).toBe('interrupted');
      expect(onGround(h)).toEqual([]);
      const r2 = await h.logistics.tidy(never);
      expect(r2.ok).toBe(true);
      expect(inChest(h)).toBe(27 * 64);
      expect(h.inv.some((x) => x?.name === 'cobblestone')).toBe(false);
      expect(boxedElsewhere(h)).toBe(false);
    });

    it('H1: the spare not picked up during a tidy step is fetched (at once), the step completes', async () => {
      const h = home(27, 64);
      await h.logistics.scan(never);
      h.fail.onDig = () => {
        h.fail.pickup = true;
        h.fail.pickupUntilNear = true;
      };
      const r = await h.logistics.tidy(never);
      expect(r.boxed).toHaveLength(1);
      expect(onGround(h)).toEqual([]);
      expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
    });
  });

  it('a full chest and no spare box anywhere: the reply says what is left and why', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: cobble27() } }, inv: Array.from({ length: 3 }, () => item('cobblestone')) });
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never);
    expect(r.left).toEqual([{ name: 'cobblestone', count: 192 }]);
    expect(unloadLine(r)).toBe('unload: nothing moved; left 192 cobblestone (no room; chest 3 0 0 is full and no spare shulker box is known)');
  });
});

describe('home processes', () => {
  it('HomeJobProcess: runs as a user process; a pre-emption cancels, the resume runs the job again', async () => {
    const pm = new ProcessManager();
    const runner = fakeRunner();
    const p = pm.add(new HomeJobProcess(runner, { kind: 'unload' }));
    expect(p.name).toBe('unload');
    expect(runner.calls).toEqual(['unload']);
    const other = new HomeJobProcess(fakeRunner(), { kind: 'scan' });
    pm.add(other); // a newer user command pre-empts it
    expect(runner.calls).toEqual(['unload', 'cancel']);
    runner.finish(); // the cancelled run ends: ignored
    await tick();
    pm.stop(other);
    expect(runner.calls).toEqual(['unload', 'cancel', 'unload']);
    runner.finish();
    const r = await p.result;
    expect(r?.kind).toBe('unload');
    expect(p.done).toBe(true);
  });

  function chore(over: Partial<HomeChoreDeps> = {}) {
    const runner = fakeRunner();
    let t = 0;
    const state = { atHome: true, idle: true, auto: true, stacks: 0, full: 0, known: 2, getEnded: false };
    const said: UnloadReport[] = [];
    const c = new HomeChore({
      runner,
      atHome: () => state.atHome,
      homeSeen: () => ({ seen: true }),
      idle: () => state.idle,
      autoUnload: () => state.auto,
      load: () => ({ stacks: state.stacks, fullBoxes: state.full }),
      known: () => state.known,
      getEnded: () => {
        const e = state.getEnded;
        state.getEnded = false;
        return e;
      },
      onGetUnload: (r) => said.push(r),
      now: () => t,
      ...over,
    });
    return { c, runner, state, said, advance: (ms: number) => (t += ms) };
  }

  it('HomeChore: the session scan at home first, then unloads above the threshold; never away from home or with a user process', async () => {
    const h = chore();
    const pm = new ProcessManager();
    h.state.atHome = false;
    pm.add(h.c);
    expect(h.runner.calls).toEqual([]);
    h.state.atHome = true;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']);
    h.runner.finish();
    await tick();
    expect(h.c.sessionScan).toBe(false);
    h.state.stacks = AUTO_UNLOAD_STACKS;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']); // 8 stacks: not more than 8
    h.state.stacks = AUTO_UNLOAD_STACKS + 1;
    h.state.idle = false;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']); // a user process exists
    h.state.idle = true;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload']);
    h.runner.finish();
    await tick();
    expect(h.c.stats).toMatchObject({ scans: 1, unloads: 1 });
    // autoUnload off: no unload
    h.state.auto = false;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload']);
  });

  it('HomeChore: the session scan waits until the columns round home are loaded (else it would end the search on what it has not seen)', async () => {
    let loaded = false;
    const view = { position: () => ({ x: 2, y: 64, z: 2 }), isLoaded: () => loaded };
    const h = chore({ homeSeen: () => blocksSeen(view, { x: 0, y: 64, z: 0 }, 16) });
    const pm = new ProcessManager();
    pm.add(h.c);
    for (let i = 0; i < 3; i++) {
      h.advance(2000);
      pm.tick();
    }
    expect(h.runner.calls).toEqual([]);
    expect(h.c.sessionScan).toBe(true);
    loaded = true;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']);
    h.runner.finish();
    await tick();
    expect(h.c.sessionScan).toBe(false);
  });

  it('HomeChore, Track T3 follow-up: while a !test inv save waits no unload, spares or tidy job starts and unloadDue is false; scans still run', async () => {
    let held: string | undefined = 'a !test inv fullbar save from 09:30:31 UTC waits for its restore';
    const room = { free: 0, spares: 2, stacks: 30 };
    const h = chore({ load: () => ({ stacks: room.stacks, fullBoxes: 1, free: room.free, spares: room.spares }), held: () => held, tidyDue: () => true, spareChest: () => 'room' });
    const pm = new ProcessManager();
    pm.add(h.c);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']); // the session scan reads chests, it moves nothing
    h.runner.finish();
    await tick();
    for (let i = 0; i < 5; i++) {
      h.advance(2000);
      pm.tick();
    }
    expect(h.runner.calls).toEqual(['scan']);
    expect(h.c.unloadDue()).toBe(false); // the room chore at home does not wait for an unload that will not come
    held = undefined;
    expect(h.c.unloadDue()).toBe(true);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload']);
  });

  it('HomeLogistics, Track T3 follow-up: unload, tidy and spares end at once with the reason while a save waits; nothing walked or moved', async () => {
    const f = fakeHome({ containers: { '5,0,0': { kind: 'chest' } }, inv: [item('coal', 64), item('oak_log', 64)], held: () => 'a !test inv early save from 09:30:31 UTC waits for its restore' });
    const u = await f.logistics.unload(() => false);
    expect(u).toMatchObject({ ok: false, reason: 'held: a !test inv early save from 09:30:31 UTC waits for its restore', moved: [] });
    expect((await f.logistics.tidy(() => false)).reason).toMatch(/^held: /);
    expect((await f.logistics.returnSpares(() => false)).reason).toMatch(/^held: /);
    expect(f.calls).toEqual([]);
  });

  it('HomeChore, Track V1: fewer than 4 slots free with anything to unload (a spare empty box counts) unloads too; unloadDue says so first', async () => {
    const room = { free: 10, spares: 0, stacks: 0 };
    const h = chore({ load: () => ({ stacks: room.stacks, fullBoxes: 0, free: room.free, spares: room.spares }) });
    const pm = new ProcessManager();
    pm.add(h.c);
    h.advance(2000);
    pm.tick();
    h.runner.finish(); // the session scan
    await tick();
    room.stacks = 3;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']); // 3 stacks, 10 free: as before
    expect(h.c.unloadDue()).toBe(false);
    room.free = 3;
    expect(h.c.unloadDue()).toBe(true);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload']);
    expect(h.c.unloadDue()).toBe(true); // running
    h.runner.finish();
    await tick();
    // nothing to unload but two spare boxes: they go back to the chest of spares
    room.stacks = 0;
    room.spares = 2;
    h.advance(6 * 60_000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload', 'unload']);
    h.runner.finish();
    await tick();
    // 3 free with nothing to unload: no unload (the room chore asks the owner instead)
    room.spares = 0;
    h.advance(6 * 60_000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'unload', 'unload']);
    expect(h.c.unloadDue()).toBe(false);
  });

  // decision 0090 decision 11: on the Realm the bot at home with 5 free and 6 stacks kept its 5 empty boxes
  it('HomeChore, Track V1 follow-up: spare boxes go back whatever the free slots, with a chest of spares; a job that moved none waits', async () => {
    const room = { free: 5, spares: 4, stacks: 6 };
    const chest: 'room' | 'full' | 'none' = 'room';
    const said: string[] = [];
    const h = chore({ load: () => ({ stacks: room.stacks, fullBoxes: 0, free: room.free, spares: room.spares }), spareChest: () => chest, say: (l) => said.push(l) });
    h.c.sessionScan = false;
    const pm = new ProcessManager();
    pm.add(h.c);
    expect(h.c.unloadDue()).toBe(true); // the room chore waits for it
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares']); // not an unload: 6 stacks and 5 free meet neither bar
    expect(h.c.status().line).toBe('home chore: putting the spare shulker boxes away');
    room.spares = 0;
    h.runner.finish();
    await tick();
    expect(h.c.stats.spares).toBe(1);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares']); // none left
    // two more spares (a refill emptied a box); the job moves none (the chest was full after all): it waits
    room.spares = 2;
    h.runner.sparesMoved = 0;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares', 'spares']);
    h.runner.finish();
    await tick();
    h.advance(SPARES_BACKOFF_MS - 1000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares', 'spares']);
    expect(h.c.unloadDue()).toBe(false);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares', 'spares', 'spares']);
    h.runner.finish();
    await tick();
    // away from home, with a user process, or with autoUnload off: never
    h.runner.sparesMoved = 4;
    h.advance(SPARES_BACKOFF_MS + 1000);
    for (const k of ['atHome', 'idle', 'auto'] as const) {
      h.state[k] = false;
      h.advance(2000);
      pm.tick();
      h.state[k] = true;
    }
    expect(h.runner.calls).toEqual(['spares', 'spares', 'spares']);
    expect(said).toEqual([]);
  });

  it('HomeChore, Track V1 follow-up: no chest of spares: the boxes stay and it says so once; a chest of spares later takes them', async () => {
    const room = { free: 5, spares: 4, stacks: 0 };
    let chest: 'room' | 'full' | 'none' = 'none';
    const said: string[] = [];
    const logged: string[] = [];
    const h = chore({ load: () => ({ stacks: room.stacks, fullBoxes: 0, free: room.free, spares: room.spares }), spareChest: () => chest, say: (l) => said.push(l), log: { info: (m) => logged.push(m) } });
    h.c.sessionScan = false;
    const pm = new ProcessManager();
    pm.add(h.c);
    for (let i = 0; i < 20; i++) {
      h.advance(2000);
      pm.tick();
    }
    expect(h.runner.calls).toEqual([]);
    expect(h.c.unloadDue()).toBe(false);
    expect(said).toEqual(['home chore: I keep 4 spare shulker boxes: I know no chest of spares at home (a chest holding an empty shulker box, or one labelled boxes or shulkers; then !chests scan)']);
    expect(logged.filter((l) => l.includes('I keep'))).toHaveLength(1);
    // the full chest of spares says nothing new while the first line stands (once)
    chest = 'full';
    h.advance(2000);
    pm.tick();
    expect(said).toHaveLength(1);
    // the owner adds room: the boxes go
    chest = 'room';
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['spares']);
    h.runner.finish();
    await tick();
    // later full again with new spares: said again (once)
    chest = 'full';
    h.advance(2000);
    pm.tick();
    h.advance(2000);
    pm.tick();
    expect(said).toEqual([said[0], 'home chore: I keep 4 spare shulker boxes: the chest of spares at home is full']);
  });

  it('sparesWanted and sparesKeptLine', () => {
    expect(sparesWanted({ spares: 1 }, 'room')).toBe(true);
    expect(sparesWanted({ spares: 0 }, 'room')).toBe(false);
    expect(sparesWanted({}, 'room')).toBe(false);
    expect(sparesWanted({ spares: 3 }, 'full')).toBe(false);
    expect(sparesWanted({ spares: 3 }, 'none')).toBe(false);
    expect(sparesWanted({ spares: 3 }, undefined)).toBe(false);
    expect(sparesKeptLine(1, 'none')).toContain('I keep 1 spare shulker box:');
    expect(sparesKeptLine(2, 'room')).toBeUndefined();
    expect(sparesKeptLine(0, 'none')).toBeUndefined();
  });

  it('HomeChore: with nothing to unload, a tidy job when one is due; after one that boxed nothing it waits', async () => {
    let due = true;
    const h = chore({ tidyDue: () => due });
    h.c.sessionScan = false;
    h.state.stacks = AUTO_UNLOAD_STACKS + 1;
    const pm = new ProcessManager();
    pm.add(h.c);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['unload']); // the bot's own items first
    h.state.stacks = 0;
    h.runner.finish();
    await tick();
    h.runner.tidyBoxed = 2;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['unload', 'tidy']);
    h.runner.finish();
    await tick();
    // it boxed something: the next one may follow at once; this one boxes nothing: back off
    h.runner.tidyBoxed = 0;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['unload', 'tidy', 'tidy']);
    h.runner.finish();
    await tick();
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['unload', 'tidy', 'tidy']);
    h.advance(TIDY_BACKOFF_MS);
    due = false;
    pm.tick();
    expect(h.runner.calls).toEqual(['unload', 'tidy', 'tidy']); // nothing due
    expect(h.c.stats.tidies).toBe(2);
  });

  it('HomeChore: an appeared container is read; a !get job that ended at home is unloaded even below the threshold and reported', async () => {
    const h = chore();
    const pm = new ProcessManager();
    h.c.sessionScan = false;
    pm.add(h.c);
    h.c.appeared({ x: 1, y: 2, z: 3 });
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan only 1']);
    h.runner.finish();
    await tick();
    expect(h.c.pending.size).toBe(0);
    h.state.stacks = 2;
    h.state.getEnded = true;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan only 1', 'unload']);
    h.runner.finish();
    await tick();
    expect(h.said).toHaveLength(1);
    expect(h.c.stats.getUnloads).toBe(1);
    // a !get job that ended away from home: nothing
    h.state.atHome = false;
    h.state.getEnded = true;
    h.advance(2000);
    pm.tick();
    h.state.atHome = true;
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan only 1', 'unload']);
  });

  it('HomeChore (Track AN): the containers a scan left pending (read cap) are read at the next idle moment', async () => {
    const h = chore();
    const pm = new ProcessManager();
    pm.add(h.c);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan']);
    h.runner.nextPending.push({ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 });
    h.runner.finish();
    await tick();
    expect(h.c.sessionScan).toBe(false);
    expect(h.c.pending.size).toBe(2);
    h.advance(2000);
    pm.tick();
    expect(h.runner.calls).toEqual(['scan', 'scan only 2']);
    h.runner.finish();
    await tick();
    expect(h.c.pending.size).toBe(0);
  });
});
