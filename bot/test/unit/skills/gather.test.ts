// GatherWood state machine against fake skills, plus the !gather chat command.
import { describe, expect, it } from 'vitest';
import type { Chat, CommandDef } from '../../../src/chat/chat.ts';
import { registerGatherCommands } from '../../../src/chat/commands.ts';
import type { FellResult, Tree } from '../../../src/skills/index.ts';
import { GatherWoodTask, logsIn, noTreesLine, parseBlockPos, type GatherDeps } from '../../../src/tasks/gatherWood.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { ItemV4 } from '../../../src/world/packets.ts';
import type { ContainerView, ItemStack, Vec3 } from '../../../src/world/types.ts';

const NAMES: Record<number, string> = { 17: 'oak_log', 18: 'birch_log', 6: 'oak_sapling', 300: 'stone_axe' };
const toItem = (i: ItemV4): ItemStack | null => (i.network_id === 0 ? null : { name: NAMES[i.network_id]!, networkId: i.network_id, count: i.count, metadata: 0 });
const v4 = (id: number, count: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: false, block_runtime_id: 0 });

function tree(x: number, h: number): Tree {
  const logs = Array.from({ length: h }, (_, i) => ({ x, y: -60 + i, z: 0 }));
  return { kind: 'oak', logs, base: logs[0]!, top: -60 + h - 1, leaves: 30, partial: false, grounded: true };
}

interface World {
  trees: Tree[];
  chest: number;
  inv: Inventory;
  calls: string[];
  /** fellTree fails for these bases. */
  stubborn: Set<number>;
  /** Hook to inject events (death) during a call. */
  onCall?: (name: string) => void;
}

function addLogs(inv: Inventory, n: number, id = 17): void {
  for (let left = n; left > 0; ) {
    const slot = inv.slots.findIndex((s) => s?.networkId === id && s.count < 64);
    const free = slot >= 0 ? slot : inv.slots.findIndex((s) => !s);
    if (free < 0) return;
    const have = inv.slots[free]?.count ?? 0;
    const put = Math.min(64 - have, left);
    inv.handleInventorySlot({ window_id: 0, slot: free, item: v4(id, have + put) });
    left -= put;
  }
}

function fakeDeps(w: World, opts: { ready?: () => boolean } = {}): GatherDeps {
  let cancelled = 0;
  const skills = {
    findTrees: () => {
      w.calls.push('find');
      return [...w.trees];
    },
    fellTree: (t: Tree): Promise<FellResult> => {
      w.calls.push(`fell ${t.base.x}`);
      const c = cancelled;
      w.onCall?.('fell');
      if (cancelled !== c) return Promise.resolve({ ok: false, reason: 'interrupted', broken: [], left: t.logs, repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 });
      if (w.stubborn.has(t.base.x)) return Promise.resolve({ ok: false, reason: 'logs_left', broken: [], left: t.logs, repaths: 1, digFailures: 0, corrections: 0, ticksDigging: 0 });
      w.trees = w.trees.filter((x) => x !== t);
      addLogs(w.inv, t.logs.length);
      return Promise.resolve({ ok: true, broken: t.logs, left: [], repaths: 1, digFailures: 0, corrections: 1, ticksDigging: 10 });
    },
    collect: () => {
      w.calls.push('collect');
      addLogs(w.inv, 1, 6); // a sapling
      return Promise.resolve({ ok: true as const, gained: {}, pickedUp: 0, skipped: 0, ticks: 5, corrections: 0 });
    },
    goto: () => {
      w.calls.push('goto');
      return Promise.resolve({ ok: true as const });
    },
    open: () => {
      w.calls.push('open');
      return Promise.resolve({ ok: true as const, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: { x: 0, y: -60, z: 0 }, openedAt: 0 } });
    },
    deposit: (_v: ContainerView, filter: (i: ItemStack) => boolean) => {
      w.calls.push('deposit');
      const moved: Record<string, number> = {};
      let total = 0;
      w.inv.slots.forEach((s, i) => {
        if (s && filter(s)) {
          moved[s.name] = (moved[s.name] ?? 0) + s.count;
          total += s.count;
          w.inv.handleInventorySlot({ window_id: 0, slot: i, item: v4(0, 0) });
        }
      });
      w.chest += total;
      return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
    },
    closeContainer: () => Promise.resolve(true),
    cancel: () => {
      cancelled++;
    },
    status: () => ({ running: undefined }),
  } as unknown as GatherDeps['skills'];
  return {
    skills,
    inventory: w.inv,
    position: () => ({ x: 0.5, y: -60, z: 0.5 }),
    ready: opts.ready ?? (() => true),
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    corrections: () => 0,
  };
}

function world(trees: Tree[]): World {
  return { trees, chest: 0, inv: new Inventory(toItem, () => 1n), calls: [], stubborn: new Set() };
}

const CHEST: Vec3 = { x: 0, y: -60, z: 0 };

describe('GatherWoodTask', () => {
  it('find -> fell -> collect until the target is carried, then one trip to the chest; saplings stay', async () => {
    const w = world([tree(3, 5), tree(8, 6), tree(12, 4), tree(20, 5)]);
    const g = new GatherWoodTask(fakeDeps(w));
    const end = await g.start({ target: 10, chest: CHEST });
    expect(end).toBe('done');
    expect(w.chest).toBe(11); // 5 + 6 logs carried when the target was passed
    expect(g.stats).toMatchObject({ deposited: 11, treesFelled: 2, trips: 1, logsBroken: 11 });
    expect(w.calls).toEqual(['find', 'fell 3', 'collect', 'find', 'fell 8', 'collect', 'goto', 'open', 'deposit']);
    expect(w.inv.count('oak_sapling')).toBe(2);
    expect(g.status()).toMatchObject({ state: 'done', target: 10, carried: 0 });
    expect(g.statusLine()).toMatchObject({ task: 'gather', state: 'done', logs: '11/10' });
  });

  it('deposits when the inventory is full, then goes on', async () => {
    const w = world([tree(3, 6), tree(5, 6)]);
    // 34 slots of axes: two slots left
    for (let s = 0; s < 34; s++) w.inv.handleInventorySlot({ window_id: 0, slot: s, item: v4(300, 1) });
    const g = new GatherWoodTask(fakeDeps(w));
    const end = await g.start({ target: 12, chest: CHEST, minFreeSlots: 2 });
    expect(end).toBe('done');
    expect(w.chest).toBe(12);
    expect(g.stats.trips).toBe(2);
    expect(g.stats.inventoryFull).toBeGreaterThan(0);
  });

  it('gives up on a tree it cannot finish and fails when no trees are left', async () => {
    const w = world([tree(3, 5)]);
    w.stubborn.add(3);
    const g = new GatherWoodTask(fakeDeps(w));
    const end = await g.start({ target: 5, chest: CHEST, treeAttempts: 2, noTreeRounds: 2 });
    expect(end).toBe('failed');
    expect(g.stats.treesFailed).toBe(2);
    expect(g.lastError).toMatch(/no trees/);
  });

  it('says that the trees near stand in the base when those are all it found', async () => {
    const w = world([]);
    const deps = fakeDeps(w);
    deps.skills = { ...deps.skills, findTrees: (_r, o) => { if (o?.left) Object.assign(o.left, { base: 7, baseRadius: 48 }); return []; } };
    const g = new GatherWoodTask(deps);
    expect(await g.start({ target: 4, noTreeRounds: 1 })).toBe('failed');
    expect(g.lastError).toBe('no trees within 48 blocks outside the base: the 7 trees near stand within 48 blocks of home, where I fell none (!set protectRadius makes the base smaller, or send me further out)');
    expect(noTreesLine(32, { base: 0, baseRadius: 48 })).toBe('no trees within 32 blocks');
    expect(noTreesLine(48, { base: 1, baseRadius: 24 })).toMatch(/^no trees within 48 blocks outside the base: the 1 tree near stands within 24 blocks of home/);
  });

  it('every pickup of a run shares one memory of drops given up on; the next run starts with none', async () => {
    const w = world([tree(3, 5), tree(8, 6), tree(12, 4)]);
    const deps = fakeDeps(w);
    const seen: (Map<bigint, Vec3> | undefined)[] = [];
    const collect = deps.skills.collect;
    deps.skills = {
      ...deps.skills,
      collect: (r, t, o) => {
        seen.push(o?.missed);
        o?.missed?.set(BigInt(seen.length), { x: 0, y: 0, z: 0 }); // a sapling on the leaves
        return collect(r, t, o);
      },
    };
    const g = new GatherWoodTask(deps);
    expect(await g.start({ target: 10 })).toBe('done');
    expect(seen.length).toBe(2);
    expect(seen[0]).toBeInstanceOf(Map);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[0]!.size).toBe(2);
    w.trees = [tree(14, 5)];
    for (let s = 0; s < 36; s++) w.inv.handleInventorySlot({ window_id: 0, slot: s, item: v4(0, 0) });
    expect(await g.start({ target: 3 })).toBe('done');
    expect(seen[2]).toBe(seen[0]);
    expect(seen[2]!.size).toBe(1); // cleared at the start, one added by this run's pickup
  });

  it('without a chest it stops once it carries the target', async () => {
    const w = world([tree(3, 5), tree(6, 5)]);
    const g = new GatherWoodTask(fakeDeps(w));
    expect(await g.start({ target: 7 })).toBe('done');
    expect(logsIn(w.inv.slots)).toBe(10);
    expect(w.calls).not.toContain('open');
  });

  it('pause (death) interrupts the running skill; resume continues from find-tree', async () => {
    const w = world([tree(3, 5), tree(6, 5)]);
    const deps = fakeDeps(w);
    const g = new GatherWoodTask(deps);
    let died = false;
    w.onCall = (name) => {
      if (name === 'fell' && !died) {
        died = true;
        g.pause('dead');
        setTimeout(() => g.resume(), 5);
      }
    };
    const end = await g.start({ target: 10, chest: CHEST });
    expect(end).toBe('done');
    expect(g.stats.deaths).toBe(1);
    expect(w.chest).toBe(10);
    expect(w.calls.filter((c) => c === 'fell 3').length).toBe(2);
  });

  it('stop() ends the run and waits while the bot cannot act', async () => {
    const w = world([tree(3, 5)]);
    let ready = false;
    const g = new GatherWoodTask(fakeDeps(w, { ready: () => ready }));
    const p = g.start({ target: 50, chest: CHEST });
    await new Promise((r) => setTimeout(r, 5));
    expect(g.state).toBe('waiting');
    ready = true;
    g.stop();
    expect(await p).toBe('stopped');
    expect(g.running).toBe(false);
    expect(() => g.start({ target: 0 })).toThrow();
  });

  it('Track E11: a run stopped while paused (pre-empted by the flight or the night) leaves no pause for the next run', async () => {
    // the measured case (an e2e run): the job's flight rule and `!get stop` stopped a gather the flight on foot held;
    // the next `!get oak_log 2` showed `gather 0/2 logs (find, 0 trees)` for 90 s and logged nothing after its start
    const w = world([tree(3, 5), tree(6, 5), tree(9, 5)]);
    const g = new GatherWoodTask(fakeDeps(w));
    let paused = false;
    w.onCall = (name) => {
      if (name === 'fell' && !paused) {
        paused = true;
        g.pause('preempted');
      }
    };
    const first = g.start({ target: 50 });
    await new Promise((r) => setTimeout(r, 5));
    expect(g.state).toBe('dead');
    g.stop();
    expect(await first).toBe('stopped');
    w.onCall = undefined;
    const calls = w.calls.length;
    const second = await Promise.race([g.start({ target: 4 }), new Promise<string>((r) => setTimeout(() => r('stalled'), 500))]);
    expect(second).toBe('done');
    expect(w.calls.slice(calls)[0]).toBe('find');
    // a pause the run never stopped is still a pause: a new run takes over from it at once
    const w2 = world([tree(3, 5), tree(6, 5)]);
    const g2 = new GatherWoodTask(fakeDeps(w2));
    w2.onCall = () => g2.pause('preempted');
    const old = g2.start({ target: 50 });
    await new Promise((r) => setTimeout(r, 5));
    w2.onCall = undefined;
    expect(await Promise.race([g2.start({ target: 4 }), new Promise<string>((r) => setTimeout(() => r('stalled'), 500))])).toBe('done');
    // the old loop woke, saw a newer run and ended (its promise settles with the state of the moment)
    expect(await Promise.race([old.then(() => 'settled'), new Promise<string>((r) => setTimeout(() => r('hung'), 500))])).toBe('settled');
  });
});

describe('remembered forests (Track Z)', () => {
  const log = (x: number, y: number, z: number, cached?: true) => ({ x, y, z, ...(cached ? { cached } : {}) });

  it('no tree near: walks to the nearest log cluster with an any goal, then searches there and finishes', async () => {
    const w = world([]);
    const deps = fakeDeps(w);
    const forest = [tree(100, 5), tree(104, 6)];
    const goals: unknown[] = [];
    (deps.skills as { goto: unknown }).goto = (g: { type: string; goals?: unknown[] }) => {
      w.calls.push(`goto ${g.type}`);
      goals.push(g);
      if (g.type === 'any') w.trees = forest; // arrived: the forest is loaded
      return Promise.resolve({ ok: true });
    };
    const g = new GatherWoodTask(deps);
    const { cachedForests } = await import('../../../src/tasks/gatherWood.ts');
    const remembered = [log(100, -60, 0, true), log(100, -59, 0, true), log(104, -60, 0, true), log(30, -60, 30)];
    g.useForests(cachedForests({ find: () => remembered }));
    expect(await g.start({ target: 8 })).toBe('done');
    expect(w.calls.slice(0, 3)).toEqual(['find', 'goto any', 'find']);
    expect(g.stats.forestWalks).toBe(1);
    const first = goals[0] as { goals: { type: string; p: Vec3; r: number }[] };
    // the nearest cluster (the lone loaded log at 30, 30, 42 blocks; the remembered forest is 100 away) is walked to first
    expect(first.goals[0]!.p).toEqual({ x: 30.5, y: -60, z: 30.5 });
  });

  it('a cluster that yields no tree is blacklisted and the next one is tried; no clusters: the old failure', async () => {
    const w = world([]);
    const deps = fakeDeps(w);
    const walked: number[] = [];
    (deps.skills as { goto: unknown }).goto = (g: { type: string; goals: { p: Vec3 }[] }) => {
      walked.push(Math.floor(g.goals[0]!.p.x));
      if (Math.floor(g.goals[0]!.p.x) === 100) w.trees = [tree(100, 9)];
      return Promise.resolve({ ok: true });
    };
    const black = new Set<string>();
    const bl = { blocked: (p: Vec3) => black.has(`${p.x},${p.y},${p.z}`), failBlock: (p: Vec3) => (black.add(`${p.x},${p.y},${p.z}`), true), has: () => false, failures: 3 };
    const logs = [log(30, -60, 0, true), log(100, -60, 0, true)];
    const { cachedForests } = await import('../../../src/tasks/gatherWood.ts');
    const g = new GatherWoodTask(deps);
    g.useForests(cachedForests({ find: () => logs }, bl));
    expect(await g.start({ target: 8 })).toBe('done');
    expect(walked).toEqual([30, 100]);
    expect(black.has('30,-60,0')).toBe(true);
    expect(g.stats.forestsBlacklisted).toBe(1);
    // nothing anywhere: fails like before after the no-tree rounds
    const w2 = world([]);
    const g2 = new GatherWoodTask(fakeDeps(w2));
    g2.useForests(cachedForests({ find: () => [] }));
    expect(await g2.start({ target: 2, noTreeRounds: 2 })).toBe('failed');
  });

  it('a cluster inside the base is never walked to (its trees are never felled), the one outside is', async () => {
    const w = world([]);
    const deps = fakeDeps(w);
    const walked: number[] = [];
    (deps.skills as { goto: unknown }).goto = (g: { type: string; goals: { p: Vec3 }[] }) => {
      walked.push(Math.floor(g.goals[0]!.p.x));
      if (Math.floor(g.goals[0]!.p.x) === 100) w.trees = [tree(100, 9)];
      return Promise.resolve({ ok: true });
    };
    (deps.skills as { inBase?: unknown }).inBase = (p: Vec3) => Math.hypot(p.x, p.z) <= 48;
    const { cachedForests } = await import('../../../src/tasks/gatherWood.ts');
    const g = new GatherWoodTask(deps);
    g.useForests(cachedForests({ find: () => [log(20, -60, 0), log(30, -60, 5), log(100, -60, 0, true)] }));
    expect(await g.start({ target: 8 })).toBe('done');
    expect(walked).toEqual([100]);
    expect(g.stats.forestsBlacklisted).toBe(0);
    // only base forests: no walk, the no-tree failure
    const w2 = world([]);
    const d2 = fakeDeps(w2);
    let walks = 0;
    (d2.skills as { goto: unknown }).goto = () => (walks++, Promise.resolve({ ok: true }));
    (d2.skills as { inBase?: unknown }).inBase = () => true;
    const g2 = new GatherWoodTask(d2);
    g2.useForests(cachedForests({ find: () => [log(20, -60, 0), log(30, -60, 5)] }));
    expect(await g2.start({ target: 2, noTreeRounds: 1 })).toBe('failed');
    expect(walks).toBe(0);
  });

  it('an unreachable cluster is blacklisted at once', async () => {
    const w = world([]);
    const deps = fakeDeps(w);
    (deps.skills as { goto: unknown }).goto = () => Promise.resolve({ ok: false, reason: 'unreachable' });
    const black = new Set<string>();
    const bl = { blocked: (p: Vec3) => black.has(`${p.x},${p.y},${p.z}`), failBlock: (p: Vec3) => (black.add(`${p.x},${p.y},${p.z}`), true), has: () => false, failures: 3 };
    const { cachedForests } = await import('../../../src/tasks/gatherWood.ts');
    const g = new GatherWoodTask(deps);
    g.useForests(cachedForests({ find: () => [log(50, -60, 0, true)].filter((p) => !black.has(`${p.x},${p.y},${p.z}`)) }, bl));
    expect(await g.start({ target: 2, noTreeRounds: 1 })).toBe('failed');
    expect(g.stats.forestsBlacklisted).toBe(1);
    expect(g.stats.forestWalks).toBe(1);
  });
});

describe('parseBlockPos and !gather', () => {
  it('parses x,y,z', () => {
    expect(parseBlockPos('10,-60,-3')).toEqual({ x: 10, y: -60, z: -3 });
    expect(parseBlockPos('1 2 3')).toEqual({ x: 1, y: 2, z: 3 });
    expect(parseBlockPos('1,2')).toBeUndefined();
    expect(parseBlockPos(undefined)).toBeUndefined();
  });

  it('!gather N [x y z] | stop | status', () => {
    const defs: CommandDef[] = [];
    const chat = { register: (d: CommandDef) => defs.push(d) } as unknown as Chat;
    const calls: unknown[] = [];
    registerGatherCommands(chat, {
      start: (n, c) => {
        calls.push(['start', n, c]);
        return `start ${n}`;
      },
      stop: () => 'stopped',
      status: () => 'status line',
    });
    const run = (args: string[]) => {
      let out = '';
      defs[0]!.run({ args, reply: (m) => (out = m), sender: { kind: 'console' }, line: {} as never });
      return out;
    };
    expect(defs[0]!.name).toBe('gather');
    expect(run(['64'])).toBe('start 64');
    expect(run(['16', '1', '-60', '2'])).toBe('start 16');
    expect(calls).toEqual([
      ['start', 64, undefined],
      ['start', 16, { x: 1, y: -60, z: 2 }],
    ]);
    expect(run(['stop'])).toBe('stopped');
    expect(run([])).toBe('status line');
    expect(run(['abc'])).toMatch(/usage/);
    expect(run(['5', '1', '2'])).toMatch(/usage/);
  });
});

