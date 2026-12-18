// Decision 0150 (tasks/process/result.ts, docs/processes.md "How a job ended"): every converted process hands out one
// result, done / partial / failed / cancelled by whom, with a plain why. Each case here failed on the old code: the
// processes had no outcome, a shortfall read as done, a build's stop as cancelled, free text as failed.
import { describe, expect, it } from 'vitest';
import { BringProcess, bringResult, type BringJob, type BringResult } from '../../../src/tasks/process/bring.ts';
import { BoxWorkProcess, BuildProcess } from '../../../src/tasks/process/build.ts';
import { farmResult } from '../../../src/tasks/process/farm.ts';
import { foodResult, type FoodJobResult } from '../../../src/tasks/process/food.ts';
import { gatherResult } from '../../../src/tasks/process/gather.ts';
import { GotoProcess } from '../../../src/tasks/process/goto.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { mendResult } from '../../../src/tasks/process/mend.ts';
import { mineEnd, mineResult, mineShort } from '../../../src/tasks/process/mine.ts';
import { mineEndLine } from '../../../src/chat/commands-farm.ts';
import type { MineTask } from '../../../src/skills/mine/miner.ts';
import { quarryResult } from '../../../src/tasks/process/quarry.ts';
import { buildResult, counted, isJobResult, lineState, obtainResult, skillResult, stepLine, stopped } from '../../../src/tasks/process/result.ts';
import { smeltResult } from '../../../src/tasks/process/smelt.ts';
import { HomeJobProcess, homeJobResult, type HomeJobResult } from '../../../src/tasks/process/unload.ts';
import type { BuildWork, RunnerEnd } from '../../../src/skills/build/runner.ts';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('the result helpers', () => {
  it('counted: all = done, some = partial, none = failed, each with the counts and why', () => {
    expect(counted(8, 8, 'x')).toEqual({ state: 'done', got: 8, wanted: 8 });
    expect(counted(3, 8, 'no more known near', 'iron_ore')).toEqual({ state: 'partial', got: 3, wanted: 8, why: 'got 3 of 8 iron_ore: no more known near' });
    expect(counted(0, 8, 'no more known near')).toMatchObject({ state: 'failed', got: 0, why: 'got 0 of 8: no more known near' });
  });

  it('stopped: the owner and a newer command cancel; a death and a restart fail; the counts are kept', () => {
    expect(stopped('stopped', { got: 2, wanted: 5 })).toMatchObject({ state: 'cancelled', by: 'owner', got: 2, wanted: 5 });
    expect(stopped('replaced')).toMatchObject({ state: 'cancelled', by: 'newer command' });
    expect(stopped('dropped')).toMatchObject({ state: 'cancelled', by: 'newer command' });
    expect(stopped('death')).toMatchObject({ state: 'failed', by: 'death' });
    expect(stopped('dispose')).toMatchObject({ state: 'failed', by: 'restart' });
  });

  it('isJobResult tells a result from an old shape', () => {
    expect(isJobResult({ state: 'done' })).toBe(true);
    expect(isJobResult({ state: 'cancelled', reason: 'stopped' })).toBe(false);
    expect(isJobResult({ state: 'stopped' })).toBe(false);
    expect(isJobResult({ ok: true })).toBe(false);
  });

  it('a reply with no failure word stays done (the words decide only for reply-only commands)', () => {
    expect(lineState('waypoint qa set to 1 2 3')).toBe('done');
    expect(lineState('craft: no diamond for diamond_sword (2 missing)')).toBe('failed');
  });

  it('the obtain job: done, short, stopped after some steps (partial), after none (failed), stopped by the owner or a command', () => {
    expect(obtainResult('get iron_pickaxe: done in 128 s, 6 steps (gather 3, ...)')).toEqual({ state: 'done' });
    expect(obtainResult('get kit: done in 212 s, 7 steps; short: bed (!kill sheep 3 got 0 sheep); steps: ...')).toMatchObject({ state: 'partial', why: 'short of bed (!kill sheep 3 got 0 sheep)' });
    expect(obtainResult('get kit: stopped after 90 s, 4 steps: !mine stone 8 got nothing (none left)', 12)).toMatchObject({ state: 'partial', why: '!mine stone 8 got nothing (none left)' });
    expect(obtainResult('get kit: stopped after 9 s, 1 step: !mine stone 8 got nothing (none left)', 0)).toMatchObject({ state: 'failed' });
    expect(obtainResult('get kit: stopped by !stop after 30 s, 2 steps')).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(obtainResult('get kit: stopped by !queue remove after 30 s, 2 steps')).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(obtainResult('get kit: stopped by !goto after 30 s, 2 steps')).toMatchObject({ state: 'cancelled', by: 'newer command' });
  });
});

describe('every converted process ends with a result', () => {
  it('gather: logs of the target, and why it stopped short', () => {
    expect(gatherResult('done', 10, 10, undefined).state).toBe('done');
    expect(gatherResult('failed', 4, 10, undefined)).toMatchObject({ state: 'partial', got: 4, wanted: 10, why: expect.stringMatching(/no more trees found near/) as string });
    expect(gatherResult('failed', 0, 10, 'no axe').state).toBe('failed');
    expect(gatherResult('dead', 2, 10, undefined)).toMatchObject({ state: 'failed', why: expect.stringMatching(/died/) as string });
  });

  it('mine: none left with some mined is partly done, and says what would let it finish', () => {
    expect(mineResult('done', 8, 8, 'iron_ore', undefined).state).toBe('done');
    expect(mineResult('none_left', 3, 8, 'iron_ore', undefined)).toMatchObject({ state: 'partial', why: 'got 3 of 8 iron_ore: no more iron_ore known near: explore further, or mine elsewhere' });
    expect(mineResult('no_pickaxe', 0, 8, 'diamond_ore', undefined)).toMatchObject({ state: 'failed', why: expect.stringMatching(/no pickaxe that can mine diamond_ore is carried: craft or bring one/) as string });
    expect(mineResult('failed', 5, 8, 'coal_ore', 'inventory full')).toMatchObject({ state: 'partial', why: expect.stringMatching(/unload at home/) as string });
  });

  it('mine: one end line for the chat and the note, with where the ore is when branch mining was not started', () => {
    // the Realm 2026-12-01: the chat said `0/2, no seen emerald_ore left`, the note other words, the reason only in the log
    const skip = 'emerald is mined at y 232 in the mountains (standing at y 63)';
    const r = mineResult('none_left', 0, 2, 'emerald_ore', undefined, skip);
    expect(r).toMatchObject({ state: 'failed', why: `got 0 of 2 emerald_ore: no more emerald_ore known near, and ${skip}: bring me up into the mountains, then run it again` });
    expect(mineShort('none_left', 'iron_ore', undefined, 'inside the base (protectRadius 48 round home) and no way out of it found')).toMatch(/: walk me out of the base, then run it again$/);
    expect(mineShort('no_pickaxe', 'iron_ore', 'the netherite_pickaxe is set aside to be mended (10 uses left; !mend)')).toBe('the netherite_pickaxe is set aside to be mended (10 uses left; !mend): bring another pickaxe, or mend this one');
    // a task: the chat's end line carries the result's why word for word, the skips and the rounds included
    const task = { state: 'none_left', names: new Set(['emerald_ore']), quotas: [], opts: { block: 'emerald_ore', count: 2 }, lastError: undefined, stats: { mined: 0, unsafe: [], skipped: [{ p: { x: 0, y: 0, z: 0 }, why: 'next to liquid' }], rounds: 0, exploreBlocks: 0, startedAt: 1 } } as unknown as MineTask;
    const end = mineEnd(task);
    expect(end.why).toBe('got 0 of 2 emerald_ore: no more emerald_ore known near: explore further, or mine elsewhere; 1 skipped: next to liquid');
    expect(mineEndLine(task)).toBe(`mine emerald_ore: failed: ${end.why!}`);
  });

  it('quarry and tunnel: cells left or a blocked way are partly done once anything was dug', () => {
    expect(quarryResult('done', 120, 0, 'quarry 8x4x8: layer 4/4', undefined).state).toBe('done');
    expect(quarryResult('done', 120, 3, 'quarry 8x4x8: layer 4/4', undefined).state).toBe('partial');
    expect(quarryResult('blocked', 40, 0, 'tunnel 1x2x20: block 7/20', 'liquid at 1 2 3')).toMatchObject({ state: 'partial', why: 'tunnel 1x2x20: block 7/20: liquid at 1 2 3' });
    expect(quarryResult('failed', 0, 0, 'quarry', 'inventory full').state).toBe('failed');
  });

  it('farm: its rounds done, or the farmer\'s error', () => {
    expect(farmResult('done', 12, undefined)).toMatchObject({ state: 'done', got: 12 });
    expect(farmResult('failed', 0, 'no hoe')).toMatchObject({ state: 'failed', why: 'farming stopped: no hoe' });
  });

  it('food: a hunt that got nothing failed (old code: a food run that got nothing could read as done); a cook counts what it cooked', () => {
    const r = (o: Partial<FoodJobResult>): FoodJobResult => ({ ok: false, reason: 'none_left', gained: 0, killed: 0, kinds: {}, ...o });
    expect(foodResult(r({ ok: true, reason: 'done', gained: 6 }), 6, true).state).toBe('done');
    expect(foodResult(r({ gained: 2 }), 6, true)).toMatchObject({ state: 'partial', got: 2, wanted: 6, why: expect.stringMatching(/no animals left to hunt near/) as string });
    expect(foodResult(r({}), 6, true).state).toBe('failed');
    const cook = { ok: false, reason: 'no_fuel' as const, cooked: { cooked_beef: 3 }, fuel: {}, ticks: 0 };
    expect(foodResult(r({ reason: 'no_fuel', cook }), 0, false)).toMatchObject({ state: 'partial', why: 'cooked 3, then: no fuel: bring coal, charcoal or wood' });
    expect(foodResult(r({ reason: 'nothing_to_cook' }), 0, false)).toMatchObject({ state: 'failed', why: 'nothing raw to cook is carried' });
  });

  it('smelt: smelted all, some then a cause (partial), or none', () => {
    const cook = (n: number) => ({ ok: n > 0, reason: 'done' as const, cooked: { iron_ingot: n }, fuel: {}, ticks: 0 });
    expect(smeltResult({ ok: true, reason: 'done', crafted: false, cook: cook(8) })).toMatchObject({ state: 'done', got: 8 });
    expect(smeltResult({ ok: false, reason: 'no_fuel', crafted: false, cook: cook(3) })).toMatchObject({ state: 'partial', got: 3 });
    expect(smeltResult({ ok: false, reason: 'no_furnace_item', crafted: false })).toMatchObject({ state: 'failed', why: expect.stringMatching(/no furnace carried/) as string });
  });

  it('goto and come: arrived, or why not in words', () => {
    expect(skillResult({ ok: true })).toEqual({ state: 'done' });
    expect(skillResult({ ok: false, reason: 'unreachable', note: 'sealed in bedrock' })).toMatchObject({ state: 'failed', why: expect.stringMatching(/^no way there was found.*\(sealed in bedrock\)$/) as string });
    // next to a goal cell nobody stands in, within its reach (nextTo): arrived, done, the note kept as its why
    const note = "the goal's cell 17812,-60,18299 (air) cannot be stood on: no head room: oak_planks over it; stopped 1.03 blocks from it";
    expect(skillResult({ ok: true, note, nextTo: 'no head room: oak_planks over it' })).toEqual({ state: 'done', why: note });
    // only near it (under a cell 4 over the floor, within reach of a cell it could not get onto): partly done
    const under = "the goal's cell 5,68,5 (air, 4 over the floor) cannot be stood on: in the air: the walk ends under it; stopped 4 blocks from it";
    expect(skillResult({ ok: true, note: under })).toEqual({ state: 'partial', why: under });
    const short = "the goal's cell 4,66,9 (air, 3 over the floor) cannot be reached: the rest needs a block placed, and a goto places none; stopped 3.35 blocks from it";
    expect(skillResult({ ok: true, note: short })).toEqual({ state: 'partial', why: short });
    expect(skillResult({ ok: false, reason: 'stopped short', note: '6.0 blocks from the goal' }).state).toBe('failed');
    const long = `${note}; ${'and more words '.repeat(12)}`;
    const why = skillResult({ ok: true, note: long }).why!; // (partial: no nextTo)
    expect(why.length).toBeLessThanOrEqual(200);
    expect(why).toMatch(/ (and|more|words)\.\.\.$/);
  });

  it('a reply that says nothing was set or known is no success', () => {
    expect(lineState('chests: no home set (!home set)')).toBe('failed');
    expect(lineState('unload: no home set (!home set)')).toBe('failed');
    expect(lineState('unload: I know no chest near home yet (!chests scan)')).toBe('failed');
    expect(lineState('home: 10 64 20')).toBe('done');
  });

  it('bring: fewer in the chests than asked is partly done; none is failed with what to do', () => {
    const job: BringJob = { item: { word: 'torch', names: ['torch'], boxes: false }, want: 64, to: { player: 'Steve' } };
    const w = (carried: number) => ({ ok: true, taken: { torch: carried }, from: [], boxes: [], carried, chests: 1, requests: 1, ms: 1 });
    const res = (carried: number, at: 'player' | 'home' | 'here' = 'player'): BringResult => ({ withdraw: w(carried), deliver: { ok: true, at } });
    expect(bringResult(res(64), job).state).toBe('done');
    expect(bringResult(res(20), job)).toMatchObject({ state: 'partial', got: 20, wanted: 64, why: expect.stringMatching(/only 20 were in the chests I know/) as string });
    expect(bringResult({ withdraw: w(0), deliver: undefined }, job)).toMatchObject({ state: 'failed', why: expect.stringMatching(/^no torch in the chests I know/) as string });
    expect(bringResult(res(64, 'home'), job).state).toBe('done'); // (Track RF35: all came, kept home or here as the end line says: done)
    expect(bringResult(undefined, job).state).toBe('failed');
  });

  it('unload and chests scan: items left carried, containers not read', () => {
    const u = (o: object): HomeJobResult => ({ kind: 'unload', report: { ok: true, moved: [], kept: [], left: [], boxes: 0, emptied: 0, ...o } as never });
    expect(homeJobResult(u({ moved: [{}] })).state).toBe('done');
    expect(homeJobResult(u({ moved: [{}], left: [{ name: 'cobblestone', count: 64 }] }))).toMatchObject({ state: 'partial', why: expect.stringMatching(/64 items stayed carried \(cobblestone\): no room/) as string });
    const s: HomeJobResult = { kind: 'scan', report: { ok: true, found: 5, read: [{}, {}, {}] as never, fresh: 0, forgotten: 0, failed: [{ p: { x: 0, y: 0, z: 0 }, reason: 'x' }], requests: 0, ms: 0 } };
    expect(homeJobResult(s)).toMatchObject({ state: 'partial', got: 3, wanted: 5 });
    // the ones not opened say why
    const fresh: HomeJobResult = { kind: 'scan', report: { ok: true, found: 4, read: [{}] as never, fresh: 2, forgotten: 0, failed: [], requests: 0, ms: 0, pending: [{ x: 1, y: 0, z: 0 }] } };
    expect(homeJobResult(fresh)).toEqual({ state: 'done', got: 1, wanted: 4, why: 'read 1 of 4 (2 read less than 10 minutes ago, 1 left for the next look)' });
    expect(homeJobResult(undefined).state).toBe('failed');
  });

  it('mend: mended, some uses, none, or stopped', () => {
    expect(mendResult({ line: '', uses: 40, steps: [], why: 'every Mending piece is mended' }, undefined).state).toBe('done');
    expect(mendResult({ line: '', uses: 12, steps: [], why: 'the 10-minute bound' }, undefined)).toMatchObject({ state: 'partial', why: '12 uses mended, not all: the 10-minute bound', by: 'time limit' });
    // its own bound is a limit, not a fault: a long mend's end makes no alert (health/panel/notes.ts LONG_NOT_NOTED)
    expect(mendResult({ line: '', uses: 12, steps: [], why: 'no source: no furnace output' }, undefined).by).toBeUndefined();
    expect(mendResult({ line: '', uses: 0, steps: [], why: 'no source: no furnace output, no smeltables, no ore near' }, undefined).state).toBe('failed');
    expect(mendResult({ line: '', uses: 3, steps: [], why: 'stopped (!queue remove)' }, '!queue remove')).toMatchObject({ state: 'cancelled', by: 'owner' });
  });

  it('build (the adapter): skipped cells are partly done, a stop with a cause is not the owner, a fetch hand-over is a step', () => {
    expect(buildResult({ state: 'done' }, '96 / 96 placed, 0 skipped')).toEqual({ state: 'done', got: 96, wanted: 96 });
    expect(buildResult({ state: 'done' }, '95 / 96 placed, 1 skipped')).toMatchObject({ state: 'partial', why: '95 of 96 placed, 1 cell skipped: !build more says why' });
    expect(buildResult({ state: 'stopped', reason: 'cannot get 4 quartz_block' }, '27 / 31 placed, 0 skipped')).toMatchObject({ state: 'partial', got: 27, wanted: 31 });
    expect(buildResult({ state: 'stopped', reason: 'cannot get 4 quartz_block' }, '0 / 31 placed, 0 skipped').state).toBe('failed');
    expect(buildResult({ state: 'stopped', reason: 'stopped' }, '27 / 31 placed, 0 skipped')).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(buildResult({ state: 'cancelled', reason: 'replaced' }, '27 / 31 placed, 0 skipped')).toMatchObject({ state: 'cancelled', by: 'newer command' });
    expect(buildResult({ state: 'restock', items: ['stone'] }, '27 / 31 placed, 0 skipped')).toMatchObject({ state: 'done', step: true });
  });

  it('a build\'s box step: its line by its words (fact 4: `took ... out of 2 chests` is no failure), as a step', () => {
    expect(stepLine('took 64 stone out of 2 chests at home')).toEqual({ state: 'done', why: 'took 64 stone out of 2 chests at home', step: true });
    expect(stepLine('failed: no box')).toMatchObject({ state: 'failed', step: true });
    expect(stepLine('cancelled: stopped')).toMatchObject({ state: 'cancelled', by: 'owner', step: true });
  });
});

describe('the processes hand out their outcome', () => {
  /** A mover whose walks end when told. */
  function mover() {
    let end: ((r: { ok: boolean; reason?: string }) => void) | undefined;
    return {
      goto: () =>
        new Promise<{ ok: boolean; reason?: string }>((r) => {
          end = r;
        }),
      cancel: () => undefined,
      nav: { busy: false },
      end: (r: { ok: boolean; reason?: string }) => end?.(r),
    };
  }

  it('goto: failed with why; stopped by !stop = cancelled by the owner; replaced = cancelled by a newer command', async () => {
    const pm = new ProcessManager();
    const m1 = mover();
    const a = pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 5, y: -60, z: 5 } }, mover: m1 as never, position: () => ({ x: 0, y: -60, z: 0 }) }));
    m1.end({ ok: false, reason: 'unreachable' });
    expect((await a.outcome).state).toBe('failed');
    const m2 = mover();
    const b = pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 5, y: -60, z: 5 } }, mover: m2 as never, position: () => ({ x: 0, y: -60, z: 0 }) }));
    pm.stopUser();
    expect(await b.outcome).toMatchObject({ state: 'cancelled', by: 'owner' });
    const c = pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 5, y: -60, z: 5 } }, mover: mover() as never, position: () => ({ x: 0, y: -60, z: 0 }) }));
    pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 6, y: -60, z: 5 } }, mover: mover() as never, position: () => ({ x: 0, y: -60, z: 0 }) }));
    expect(await c.outcome).toMatchObject({ state: 'cancelled', by: 'newer command' });
    pm.onDeath();
    pm.dispose();
  });

  it('build: a runner that stops on a cannot get makes a partial outcome, not a cancel', async () => {
    let end!: (e: RunnerEnd) => void;
    const runner = {
      plan: { spec: { label: 'hut', kind: 'place' }, refused: [] },
      stats: { placed: 27, dug: 0, replaced: 0, skipped: [] },
      total: 31,
      busy: false,
      run: () => new Promise<RunnerEnd>((r) => (end = r)),
      pause: () => undefined,
      etaS: () => undefined,
      rate: () => undefined,
    } as unknown as BuildWork;
    const pm = new ProcessManager();
    const p = pm.add(new BuildProcess(runner));
    await flush();
    end({ state: 'stopped', reason: 'fetch round 3: cannot get 16 snow_layer' });
    expect(await p.outcome).toMatchObject({ state: 'partial', got: 27, wanted: 31, why: 'stopped at 27 of 31 placed: fetch round 3: cannot get 16 snow_layer' });
  });

  it('a box step: its success line is done (a step), never failed', async () => {
    const pm = new ProcessManager();
    const p = pm.add(new BoxWorkProcess('taking out of the chests', () => Promise.resolve('took 64 stone out of 2 chests at home')));
    expect(await p.outcome).toMatchObject({ state: 'done', step: true });
  });

  it('bring and unload through the manager', async () => {
    const pm = new ProcessManager();
    const w = { ok: true, taken: { torch: 20 }, from: [], boxes: [], carried: 20, chests: 1, requests: 1, ms: 1 };
    const b = pm.add(new BringProcess({ withdraw: () => Promise.resolve(w), deliver: () => Promise.resolve({ ok: true, at: 'player' }), cancel: () => undefined }, { item: { word: 'torch', names: ['torch'], boxes: false }, want: 64, to: { player: 'Steve' } }));
    expect(await b.outcome).toMatchObject({ state: 'partial', got: 20, wanted: 64 });
    const runner = { unload: () => Promise.resolve({ ok: true, moved: [{}], kept: [], left: [{ name: 'dirt', count: 5 }], boxes: 0, emptied: 0 } as never), scan: () => Promise.reject(new Error('x')), cancel: () => undefined };
    const u = pm.add(new HomeJobProcess(runner, { kind: 'unload' }));
    expect(await u.outcome).toMatchObject({ state: 'partial' });
  });
});
