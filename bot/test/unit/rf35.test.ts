// Track RF35: fixes from Realm check 35.
//   1 (MED) a bring with no one to bring to never starts a long walk: `!bring <item> from ender` with the asker not online
//     (or from the console) keeps the items where the bot stands; a plain `!bring` for a player not online, or from the
//     console, far from home is refused; a player who goes offline on the way gets them kept (or taken home when home is
//     near), and the job is done, not `partly done`.
//   2 the stash step's ender step keeps the flight kit's makings (gunpowder, paper), the bow's arrows, the unload's
//     reserves and the loose kit (the water bucket, torches) out of the ender chest.
//   3 (LOW) a second bring waits for the one under way (queued), and an ender chest session waits for the one under way;
//     `!put`'s end line is the command's answer; `!stock ender_chest` counts; `!mine ender_chest` says why; a clear
//     leaves an ender chest out of its plan, with no `missing`, no `dig: dig:` and no rate for nothing dug; a blast is
//     blamed on a mob that blows up; a low build bills no water bucket; the collect range is a cylinder.
import { describe, expect, it } from 'vitest';
import type { Sender } from '../../src/chat/chat.ts';
import * as bringCmd from '../../src/chat/commands-bring.ts';
import * as homeCmd from '../../src/chat/commands-home.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import * as scope from '../../src/core/scope.ts';
import * as materials from '../../src/skills/build/materials.ts';
import { planBuild, planLine } from '../../src/skills/build/plan.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import type { BuildSpec } from '../../src/skills/build/types.ts';
import * as collect from '../../src/skills/collect/collect.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import * as stash from '../../src/skills/container/stash.ts';
import { resolveBringItem } from '../../src/skills/home/bring.ts';
import type { WithdrawReport } from '../../src/skills/home/logistics.ts';
import type { MineTask } from '../../src/skills/mine/miner.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { bringResult, type BringJob, type BringRunner, type DeliverResult } from '../../src/tasks/process/bring.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { mineEnd } from '../../src/tasks/process/mine.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import { shapeOf } from './skills/build-b35-measure.ts';
import { mob } from './skills/pve-fakes.ts';
import { stepBody } from '../../src/skills/input/physics.ts';
import { IDLE_COMMAND, initialBody, type BlockQuery } from '../../src/skills/input/types.ts';
import { predictBlock } from '../../src/skills/place/place.ts';

// (by the module, so the file runs on the code before the change: the cases fail, not the import)
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const steve: Sender = { kind: 'player', name: 'Steve', xuid: '' };
const rec = (x: number, contents: Record<string, number>): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1 });
const report = (o: Partial<WithdrawReport> = {}): WithdrawReport => ({ ok: true, taken: {}, from: [], boxes: [], carried: 0, chests: 0, requests: 0, ms: 5, ...o });
const stack = (name: string, count: number): ItemStack => ({ name, count, networkId: 1, metadata: 0 });

/** A bring host: Steve online or not, the bot `off` blocks from home, a runner the test resolves by hand. */
function bringRig(o: { online: boolean; off?: number; records?: ChestRecord[]; ender?: Record<string, number> }) {
  const processes = new ProcessManager();
  const calls: string[] = [];
  const pending: { withdraw: ((r: WithdrawReport) => void)[]; deliver: ((r: DeliverResult) => void)[] } = { withdraw: [], deliver: [] };
  const runner: BringRunner = {
    withdraw: (_c, job) => {
      calls.push(`withdraw ${job.want} ${job.item.word}${job.ender ? ' from ender' : ''}`);
      return new Promise((r) => pending.withdraw.push(r));
    },
    deliver: (_c, job) => {
      calls.push(`deliver ${'player' in job.to ? job.to.player : 'home' in job.to ? 'home' : 'here'}`);
      return new Promise((r) => pending.deliver.push(r));
    },
    cancel: () => calls.push('cancel'),
  };
  const host: bringCmd.BringHost & { online?: (n: string) => boolean; position?: () => Vec3 } = {
    processes,
    records: () => o.records ?? [rec(3, { coal: 64 })],
    inventory: () => [],
    home: () => ({ x: 0, y: 64, z: 0 }),
    runner,
    settings: new RuntimeSettings(),
    online: () => o.online,
    position: () => ({ x: 0.5 + (o.off ?? 0), y: 64, z: 0.5 }),
    ...(o.ender ? { ender: { counts: () => o.ender!, readAt: 5, why: () => undefined } } : {}),
  };
  const c = new bringCmd.BringController(host);
  const said: string[] = [];
  return { c, calls, pending, said, processes, run: (a: string, s: Sender = steve) => c.run(s, a.split(' '), (m) => said.push(m)) };
}

describe('RF35 1: a bring with no one to bring to never starts a long walk', () => {
  it('RC35: `!bring diamond 5 from ender` 20 101 blocks from home, the asker not online: taken out and kept here, no walk', async () => {
    const t = bringRig({ online: false, off: 20_101, ender: { diamond: 12 } });
    t.run('diamond 5 from ender');
    expect(t.said).toEqual(['taking 5 diamonds out of my ender chest (12 there when I last looked) (Steve is not online: I keep them here)']);
    await flush();
    t.pending.withdraw[0]!(report({ taken: { diamond: 5 }, from: ['my ender chest, set down and picked up again'], carried: 5, chests: 1 }));
    await flush();
    expect(t.calls).toEqual(['withdraw 5 diamond from ender', 'deliver here']);
    t.pending.deliver[0]!({ ok: true, at: 'here' });
    await flush();
    expect(t.said[1]).toBe('took 5 diamonds (from my ender chest, set down and picked up again); I keep them here');
  });

  it('the console has no position: an ender bring keeps them here; `home` said walks home', () => {
    const t = bringRig({ online: true, ender: { diamond: 12 } });
    t.run('diamond 5 from ender', { kind: 'console' });
    expect(t.said[0]).toBe('taking 5 diamonds out of my ender chest (12 there when I last looked) (the console has no position: I keep them here)');
    const u = bringRig({ online: false, ender: { diamond: 12 } });
    u.run('diamond 5 from ender to home');
    expect(u.said[0]).toBe('bringing 5 diamonds to home (from my ender chest: 12 there when I last looked)');
  });

  it('a plain bring for a player not online, or from the console, far from home: refused, no walk; near home: as before', async () => {
    const far = bringRig({ online: false, off: 500 });
    far.run('coal 5');
    expect(far.said).toEqual(['bring: Steve is not online and home is 500 blocks off: nobody to bring coal to (!bring coal home fetches them home)']);
    far.run('coal 5', { kind: 'console' });
    expect(far.said[1]).toBe('bring: the console has no position and home is 500 blocks off: nobody to bring coal to (!bring coal home fetches them home)');
    await flush();
    expect(far.calls).toEqual([]);
    const near = bringRig({ online: false, off: 10 });
    near.run('coal 5');
    expect(near.said[0]).toBe('bringing 5 coal to Steve (from 1 chest)');
    const online = bringRig({ online: true, off: 500 });
    online.run('coal 5');
    expect(online.said[0]).toBe('bringing 5 coal to Steve (from 1 chest)');
  });

  it('the player gone on the way: kept here when home is far, home when near; all came is done, not `partly done`', () => {
    const job: BringJob = { item: resolveBringItem('diamond', ['diamond']), want: 5, to: { player: 'Steve' } };
    expect(bringCmd.offlineFallback(job, 'Steve', 10)).toEqual({ ok: true, at: 'home', fallback: 'Steve is not online, so I took them home' });
    expect(bringCmd.offlineFallback(job, 'Steve', 20_101)).toEqual({ ok: true, at: 'here', fallback: 'Steve is not online, so I keep them here (home is 20101 blocks off)' });
    expect(bringCmd.offlineFallback({ ender: true }, 'Steve', 10)).toEqual({ ok: true, at: 'here', fallback: 'Steve is not online, so I keep them here' });
    expect(bringCmd.homeOff({ x: 100.5, y: 64, z: 0.5 }, { x: 0, y: 64, z: 0 })).toBe(100);
    const w = report({ taken: { diamond: 5 }, from: ['chest 3 0 0'], carried: 5, chests: 1 });
    // RC35: `job bring partly done` though all 5 came
    expect(bringResult({ withdraw: w, deliver: { ok: true, at: 'home', fallback: 'Steve is not online, so I took them home' } }, job).state).toBe('done');
    expect(bringResult({ withdraw: w, deliver: { ok: true, at: 'here', fallback: 'Steve is not online, so I keep them here' } }, job).state).toBe('done');
    expect(bringCmd.endLine(job, { withdraw: w, deliver: { ok: true, at: 'here', fallback: 'Steve is not online, so I keep them here (home is 20101 blocks off)' } })).toBe('took 5 diamonds (from 1 chest); Steve is not online, so I keep them here (home is 20101 blocks off)');
  });
});

describe('RF35 3: a second bring waits for the one under way', () => {
  it('RC35: two brings 6 s apart: the second queued (not stopping the first), started when the first ends', async () => {
    const t = bringRig({ online: true, ender: { diamond: 12 } });
    t.run('diamond 5 from ender');
    t.run('diamond 3 from ender');
    expect(t.said[1]).toBe('bringing 3 diamonds to Steve (from my ender chest: 12 there when I last looked) (after the bring under way)');
    await flush();
    expect(t.calls).toEqual(['withdraw 5 diamond from ender']); // the first not stopped
    t.pending.withdraw[0]!(report({ taken: { diamond: 5 }, from: ['my ender chest at 1 0 0'], carried: 5, chests: 1 }));
    await flush();
    t.pending.deliver[0]!({ ok: true, at: 'player' });
    await flush();
    await flush();
    expect(t.said[2]).toBe('brought 5 diamonds (from my ender chest at 1 0 0)');
    expect(t.calls).toEqual(['withdraw 5 diamond from ender', 'deliver Steve', 'withdraw 3 diamond from ender']);
    // !bring stop ends the queue too
    t.run('diamond 2 from ender');
    t.run('stop');
    expect(t.said.at(-1)).toMatch(/and 1 waiting bring/);
  });
});

describe('RF35 2: the ender stash keeps the flight kit and the chores\' items out', () => {
  it('RC35: the 22 gunpowder never go in; paper, the water bucket, torches, the bow\'s arrows and the reserves stay; the finds go in', () => {
    const slots: (ItemStack | null)[] = [
      stack('diamond', 30),
      stack('gunpowder', 22),
      stack('paper', 9),
      stack('water_bucket', 1),
      stack('torch', 40),
      stack('arrow', 64),
      stack('raw_iron', 40),
      stack('phantom_membrane', 10),
      stack('cobblestone', 64),
      ...Array.from({ length: 27 }, () => null),
    ];
    const moves = stash.enderMoves(slots, (n) => n === 'diamond', { fireworksKeep: 64, arrows: true });
    expect(moves.map((m) => `${m.count} ${m.name}`)).toEqual(['30 diamond', '40 raw_iron', '2 phantom_membrane']);
    // arrows are no stash item unless a job gets them; then the bow's kit (mobBow on) keeps them, with the bow off they go in
    const arrowJob = (n: string): boolean => n === 'arrow';
    expect(stash.enderMoves(slots, arrowJob, { arrows: true }).map((m) => m.name)).not.toContain('arrow');
    expect(stash.enderMoves(slots, arrowJob, {}).map((m) => m.name)).toContain('arrow');
    expect(stash.ENDER_KIT_KEEP.has('gunpowder')).toBe(true);
  });
});

describe('RF35 3: the small lines', () => {
  it('`!put`\'s end line is the command\'s answer (the panel waits for it); `!stock ender_chest` counts, `!stock ender` lists', async () => {
    const s = scope.newScope('panel', '!put diamond 5 in ender');
    let done!: () => void;
    const end = new Promise<void>((r) => (done = r));
    scope.inScope(s, () => homeCmd.endAnswer(end));
    expect(scope.laterAnswer(s)).toBeDefined();
    done();
    await scope.laterAnswer(s);
    expect(homeCmd.enderListing('ender')).toBe(true);
    expect(homeCmd.enderListing('ender_chest')).toBe(false);
  });

  it('RC35 `!mine ender_chest`: nothing mined and the one known left alone says why, not `explore further`', () => {
    const task = { state: 'none_left', names: new Set(['ender_chest']), quotas: [], opts: { block: 'ender_chest', count: 1 }, lastError: undefined, stats: { mined: 0, unsafe: [{ p: { x: 1, y: 2, z: 3 }, why: 'protected' }], skipped: [], rounds: 0, exploreBlocks: 0, startedAt: 1 } } as unknown as MineTask;
    expect(mineEnd(task).why).toBe('got 0 of 1 ender_chest: the ender_chest I know near is left alone: protected (a container or a built block: never mined); my own is picked up by !put <item> in ender with Silk Touch');
    // some mined: the left-alone count with its reason
    const some = { ...task, state: 'none_left', opts: { block: 'iron_ore', count: 5 }, names: new Set(['iron_ore']), stats: { ...task.stats, mined: 2, unsafe: [{ p: { x: 0, y: 0, z: 0 }, why: 'next_to_liquid' }, { p: { x: 0, y: 0, z: 1 }, why: 'next_to_liquid' }] } } as unknown as MineTask;
    expect(mineEnd(some).why).toMatch(/; 2 left alone: beside water or lava$/);
  });

  it('RC35: a clear over an ender chest leaves it out of the plan, said once; no `missing`, no `dig: dig:`, no rate for nothing dug', async () => {
    const w = new FlatWorld();
    const G = FLOOR_Y + 1;
    w.set({ x: 0, y: G, z: 0 }, 'ender_chest');
    w.set({ x: 1, y: G, z: 0 }, 'dirt');
    const spec: BuildSpec = { kind: 'clear', label: 'clear 2x1x1', places: [], box: { min: { x: 0, y: G, z: 0 }, max: { x: 1, y: G, z: 0 } } };
    const plan = planBuild(w, spec, { start: { x: 0, y: G, z: 3 }, scaffold: false, maxColumn: 6, shapeOf });
    const digs = plan.steps.filter((s) => s.op === 'dig').map((s) => ('pos' in s ? `${s.pos.x} ${s.pos.y} ${s.pos.z}` : ''));
    expect(digs).toEqual([`1 ${G} 0`]);
    expect((plan as { spared?: unknown[] }).spared).toHaveLength(1);
    expect(planLine(plan)).toContain(`1 ender chest left standing at 0 ${G} 0 (never dug)`);
    // a dig the server refuses: one `dig:` in the reason
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: G, z: 3.5 });
    const r = new BuildRunner(plan, { ...bot.deps(), dig: () => Promise.resolve({ ok: false, reason: 'ender_chest_kept' }) });
    await r.run();
    expect(r.stats.skipped.map((s) => s.reason)).toEqual(['dig: ender_chest_kept']);
    expect(r.stats.dug).toBe(0);
    expect(r.rate()).toBeUndefined(); // RC35: `133 blocks/min` for 0 dug
  });

  it('RC35 `explosion: probably skeleton`: a blast is blamed only on a mob that blows up (or shoots a blast)', () => {
    const map = new Map<bigint, EntityInfo>();
    const me = { x: 0.5, y: 64, z: 0.5 };
    map.set(5n, mob(5n, 'minecraft:skeleton', { x: 6.5, y: 64, z: 0.5 }));
    const t = new MobTracker({ on: () => () => undefined }, { entities: () => map, selfRuntimeId: () => 0n, selfPos: () => me });
    expect(t.guessAttacker(8, 11)).toBeUndefined();
    map.set(6n, mob(6n, 'minecraft:creeper', { x: 2.5, y: 64, z: 0.5 }));
    expect(t.guessAttacker(8, 11)?.type).toMatch(/creeper/);
  });

  it('RC35: a wall of 4 stone_bricks 1 high bills no water bucket; a tall build or a high column still does', () => {
    const o = { scaffold: true, keepMode: 'off', walkways: false, rise: 16, stepDrop: 3 };
    const wall = { kind: 'file', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y: 64, z: 0 } })) };
    expect(materials.bucketWanted(wall, [{ op: 'place' }], o)).toBe(false);
    expect(materials.bucketWanted(wall, [{ op: 'pillar', height: 6 }], o)).toBe(true);
    const tower = { kind: 'file', places: Array.from({ length: 12 }, (_, y) => ({ pos: { x: 0, y: 64 + y, z: 0 } })) };
    expect(materials.bucketWanted(tower, [], o)).toBe(true);
    expect(materials.bucketWanted(tower, [], { ...o, rise: 0 })).toBe(false);
  });

  it('RC35: the collect range is level radius and as far up or down: drops on a pit floor 7 down and 4 off are in r=8', () => {
    const origin = { x: 0.5, y: 64, z: 0.5 };
    expect(collect.inCollectRange({ x: 4.5, y: 57, z: 0.5 }, origin, 8)).toBe(true); // 8.06 in 3D
    expect(collect.inCollectRange({ x: 8.6, y: 64, z: 0.5 }, origin, 8)).toBe(false);
    expect(collect.inCollectRange({ x: 0.5, y: 55, z: 0.5 }, origin, 8)).toBe(false);
  });
});

describe('RF35 4: a ladder climb with clicks holds in the model as on the server', () => {
  it('BDS shaftladder: while a ladder placement waits for its answer the body on a ladder, sneaking, does not fall', () => {
    // a shaft x 0 z 0 with ladders in its cells y 0..9 (the walls round it stone)
    const real: BlockQuery = {
      solidAt: (x, _y, z) => x !== 0 || z !== 0,
      boxesAt: (x, _y, z) => (x !== 0 || z !== 0 ? [[0, 0, 0, 1, 1, 1]] : []),
      climbableAt: (x, y, z) => x === 0 && z === 0 && y >= 0 && y <= 9,
    };
    const predicted = predictBlock(real, { x: 0, y: 6, z: 0 }); // a click on the next ladder up, unanswered yet
    const hold = { ...IDLE_COMMAND, sneak: true };
    let s = { ...initialBody({ x: 0.5, y: 2.15, z: 0.3 }), vel: { x: 0, y: -0.0784, z: 0 } };
    for (let i = 0; i < 5; i++) s = stepBody(s, hold, predicted).state;
    expect(s.pos.y).toBeCloseTo(2.15, 4); // RF34 / RC34: it fell 0.08, 0.16, 0.23 a tick and the server held it
  });
});
