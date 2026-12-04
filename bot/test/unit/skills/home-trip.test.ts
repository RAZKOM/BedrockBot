/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// The fixed limits on what an owner can ask for (docs/mining.md "Limits", docs/farming.md, docs/commands.md) and the
// trip home of a full inventory (skills/home/trip.ts, docs/dev/home.md "The trip home"): the real home
// logistics on the fake home (home-fakes.ts) walk home, unload by the unloader's rules (the kit and a job's own items
// stay), walk back; no home and no room end the job with why; the stash step's job goes on after a trip.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GOTO_TICKS, TOP_TICKS } from '../../../src/chat/commands-nav.ts';
import { MAX_FARM_RADIUS, MAX_MINE, parseMineArgs } from '../../../src/chat/commands-farm.ts';
import { MAX_SMELT, parseSmeltArgs } from '../../../src/chat/commands-smelt.ts';
import { FIELD_MAX } from '../../../src/skills/farm/route.ts';
import { tunnelTo } from '../../../src/health/panel/client/mapdefs.ts';
import { setStash, type Stash } from '../../../src/skills/container/stash.ts';
import { ALL_KIT_WHY, farWhy, HomeTrip, NO_HOME_WHY, NO_ROOM_WHY, setHomeTrip, tooFarToUnload, TRIP_MAX_BLOCKS, tripLine, tripSeconds, walkTicks, type HomeTripDeps, type TripJob, type TripResult } from '../../../src/skills/home/trip.ts';
import { boxOf, checkQuarrySite, parseQuarryArgs, parseTunnelArgs, QUARRY_MAX_AWAY, QUARRY_MAX_DEPTH, QUARRY_MAX_SIDE, QUARRY_PART_SIDE, QUARRY_WALK_TICKS, TUNNEL_MAX_LEN, TUNNEL_MAX_SIDE } from '../../../src/skills/mine/quarry.ts';
import type { MineTask } from '../../../src/skills/mine/miner.ts';
import { GatherWoodTask, type GatherDeps } from '../../../src/tasks/gatherWood.ts';
import type { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { MineProcess } from '../../../src/tasks/process/mine.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { fakeHome, item } from './home-fakes.ts';

const never = () => false;
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('the limits on what an owner asks for', () => {
  it('each limit: its value now (raised or lifted), or the refusal with what to do', () => {
    // (b) the inventory only: a full inventory is a trip home now
    expect(QUARRY_MAX_SIDE).toBe(512); // was 64 on every side
    expect(QUARRY_MAX_DEPTH).toBe(384); // the world's height
    expect(QUARRY_PART_SIDE).toBe(64); // a layer wider than this: in parts
    expect(TUNNEL_MAX_LEN).toBe(4096); // was 256
    expect(MAX_MINE).toBe(100_000); // was 9216
    expect(MAX_SMELT).toBe(2304); // was 64
    // (c) arbitrary: raised
    expect(MAX_FARM_RADIUS).toBe(64); // was 32
    expect(FIELD_MAX).toBe(16_641); // was 8192: a whole square of the largest radius
    // time caps the watchdog guards now
    expect(GOTO_TICKS).toBe(72_000); // 1 h, was 5 min
    expect(TOP_TICKS).toBe(24_000); // 20 min, was 2
    expect(QUARRY_WALK_TICKS).toBe(36_000); // 30 min, was 5
    // (a) safety or server sanity: kept, and the refusal says what to do
    expect(TUNNEL_MAX_SIDE).toBe(9);
    expect(QUARRY_MAX_AWAY).toBe(64);
    const feet = { x: 0, y: -60, z: 0 };
    expect(checkQuarrySite(boxOf({ x: 100, y: -61, z: 0 }, { x: 103, y: -63, z: 3 }), feet, () => ({}))).toBe('the box is 100 blocks away (at most 64): !goto near it first');
    expect(checkQuarrySite(boxOf({ x: 1, y: -61, z: 1 }, { x: 4, y: -63, z: 4 }), feet, () => undefined)).toBe('the box is not loaded (1 -63 1): !goto near it first');
    expect('spec' in parseQuarryArgs(['here', '4', '80', '2'], feet, 0)).toBe(true); // over the old 64
    expect(parseQuarryArgs(['0', '0', '0', '600', '-5', '3'], feet, 0)).toEqual({ error: 'quarry: 601x6x4 is too big (at most 512 across): quarry it in two boxes' });
    expect(parseQuarryArgs(['0', '319', '0', '3', '-66', '3'], feet, 0)).toEqual({ error: 'quarry: 4x386x4 is deeper than the world (at most 384)' });
    expect('spec' in parseTunnelArgs(['east', '4096'], feet, 0)).toBe(true);
    expect('error' in parseTunnelArgs(['east', '4097'], feet, 0)).toBe(true);
    expect(parseMineArgs(['coal_ore', '50000'])).toEqual({ kinds: [{ block: 'coal_ore', count: 50000 }] });
    expect(parseMineArgs(['coal_ore', '100001'])).toEqual({ error: 'usage: !mine <block> [n 1..100000]' });
    expect(parseSmeltArgs(['iron', '2304'])).toMatchObject({ n: 2304 });
    expect(parseSmeltArgs(['iron', '2305'])).toEqual({ error: 'n is 1..2304' });
    // the panel's tunnel-to-here follows the tunnel's limit
    expect(tunnelTo({ x: 4000, z: 0, y: -60, block: 'stone', bot: { x: 0.5, y: -60, z: 0.5 } } as Parameters<typeof tunnelTo>[0])).toEqual({ dir: 'east', length: 4000 });
  });
});

describe('the trip home of a full inventory', () => {
  /** 36 slots: the kit (a pickaxe, food, rockets, torches) and 32 stacks of coal. */
  const fullInv = (): (ItemStack | null)[] => [item('diamond_pickaxe', 1), item('cooked_beef', 10), item('firework_rocket', 64), item('torch', 64), ...Array.from({ length: 32 }, () => item('coal'))];

  function trip(o: { containers?: Parameters<typeof fakeHome>[0]['containers']; home?: Vec3 | null; inv?: (ItemStack | null)[] } = {}) {
    const h = fakeHome({ containers: o.containers ?? { '2,0,0': { kind: 'chest', size: 54 } }, inv: o.inv ?? fullInv() });
    let pos: Vec3 = { x: 100, y: 0, z: 0 };
    const walks: { goal: unknown; ticks: number | undefined }[] = [];
    const said: string[] = [];
    const deps: HomeTripDeps = {
      home: () => (o.home === null ? undefined : (o.home ?? { x: 0, y: 0, z: 0 })),
      position: () => pos,
      goto: async (g, opts) => {
        walks.push({ goal: g, ticks: opts?.timeoutTicks });
        pos = { ...(g as { p: Vec3 }).p };
        return { ok: true };
      },
      logistics: h.logistics,
      free: () => h.inv.filter((s) => !s).length,
      say: (m, tag) => said.push(`${typeof tag === 'string' ? tag : 'tagged'}: ${m}`),
    };
    return { h, t: new HomeTrip(deps), walks, said, pos: () => pos };
  }

  it('walks home, unloads by the rules (the kit and the job\'s own items stay), walks back to where it left', async () => {
    const { h, t, walks, said, pos } = trip();
    const r = await t.run({ label: 'tunnel', cancelled: never, hold: ['torch'] });
    expect(r.ok).toBe(true);
    expect(said).toEqual(['normal: inventory full: unloading at home, back in about 2 min']);
    expect(walks[0]).toEqual({ goal: { type: 'near', p: { x: 0.5, y: 0, z: 0.5 }, r: 2 }, ticks: walkTicks(100) });
    expect(walks.at(-1)).toEqual({ goal: { type: 'block', p: { x: 100, y: 0, z: 0 } }, ticks: walkTicks(100) });
    expect(pos()).toEqual({ x: 100, y: 0, z: 0 });
    expect(r.back).toBe(true);
    expect(r.stored).toEqual({ coal: 32 * 64 });
    expect(r.freeBefore).toBe(0);
    expect(r.freeAfter).toBe(32);
    // the kit kept: tools, food, rockets, and the tunnel's torches (the unloader alone stores torches)
    const left = h.inv.filter((s): s is ItemStack => !!s).map((s) => s.name).sort();
    expect(left).toEqual(['cooked_beef', 'diamond_pickaxe', 'firework_rocket', 'torch']);
    expect(t.stats).toMatchObject({ trips: 1, ok: 1, refused: 0 });
  });

  it('without the job\'s hold the torches are unloaded with the rest (the hold is the job\'s, not a rule)', async () => {
    const { h, t } = trip();
    expect((await t.run({ label: 'quarry', cancelled: never })).ok).toBe(true);
    expect(h.inv.some((s) => s?.name === 'torch')).toBe(false);
  });

  it('no home: refused at once with why, no walk', async () => {
    const { t, walks, said } = trip({ home: null });
    expect(t.refusal()).toBe(NO_HOME_WHY);
    const r = await t.run({ label: 'quarry', cancelled: never });
    expect(r).toMatchObject({ ok: false, why: 'inventory full and no home is set: !home set by a chest, then run it again' });
    expect(walks).toEqual([]);
    expect(said).toEqual([]);
  });

  it('no room at home (the chests are known full): refused at once with why', async () => {
    const full = Array.from({ length: 27 }, () => item('dirt'));
    const { h, t, walks } = trip({ containers: { '2,0,0': { kind: 'chest', items: full } } });
    await h.logistics.scan(never);
    expect(t.refusal()).toBe(NO_ROOM_WHY);
    const r = await t.run({ label: 'mine', cancelled: never });
    expect(r).toMatchObject({ ok: false, why: 'inventory full and no home chest has room: put a chest at home, or !home set' });
    expect(walks).toEqual([]);
  });

  it('no chest at home at all: the trip reads home first, then ends with no room', async () => {
    const { t, walks } = trip({ containers: {} });
    const r = await t.run({ label: 'mine', cancelled: never });
    expect(r).toMatchObject({ ok: false, why: NO_ROOM_WHY });
    expect(walks).toHaveLength(1); // home, not back
  });

  it('everything carried is kit: nothing a chest takes, so the trip says what to do', async () => {
    const inv = Array.from({ length: 36 }, () => item('totem_of_undying', 1));
    const { h, t } = trip({ inv });
    await h.logistics.scan(never);
    expect(t.refusal()).toBe(ALL_KIT_WHY);
    // Track K9: loose rockets with no fireworks box are kit only up to fireworksKeep (64): the rest is a chest's
    const rockets = trip({ inv: Array.from({ length: 36 }, () => item('firework_rocket')) });
    await rockets.h.logistics.scan(never);
    expect(rockets.t.refusal()).toBeUndefined();
  });

  it('home farther than TRIP_MAX_BLOCKS: refused at once with why and what to do, no walk; at the limit it goes', async () => {
    expect(TRIP_MAX_BLOCKS).toBe(1000);
    const far = trip({ home: { x: 100 - 8193, y: 0, z: 0 } }); // the Realm 2026-12-01: a mine 8 193 blocks from home
    expect(far.t.refusal()).toBe(farWhy(8193));
    const r = await far.t.run({ label: 'mine', cancelled: never });
    expect(r).toMatchObject({ ok: false, why: 'inventory full and home is 8193 blocks away: I only go home to unload by myself within 1000 blocks; !home go sends me home, or !drop <item> makes room' });
    expect(far.walks).toEqual([]);
    expect(far.said).toEqual([]);
    const near = trip({ home: { x: 100 - 1000, y: 0, z: 0 } });
    expect(near.t.refusal()).toBeUndefined();
    expect((await near.t.run({ label: 'mine', cancelled: never })).ok).toBe(true);
  });

  it('the walk home after a job that ended with a full inventory keeps the same cap (mine and quarry)', () => {
    // the e2e on bds-dig: the trip was refused 5 000 blocks out, then the mine's end walked home all the same
    expect(tooFarToUnload({ x: 0, y: 0, z: 0 }, { x: 1001, y: 0, z: 0 })).toBe(true);
    expect(tooFarToUnload({ x: 0, y: 0, z: 0 }, { x: 1000, y: 90, z: 0 })).toBe(false);
    expect(tooFarToUnload(undefined, { x: 5000, y: 0, z: 0 })).toBe(false);
    expect(tooFarToUnload({ x: 0, y: 0, z: 0 }, undefined)).toBe(false);
    for (const f of ['commands-farm.ts', 'commands-quarry.ts']) {
      const src = readFileSync(new URL(`../../../src/chat/${f}`, import.meta.url), 'utf8');
      const line = src.split('\n').find((l) => /returnHome\??\.?\(.*inventory full/.test(l) || /lastError\?\.startsWith\('inventory full'\).*returnHome/.test(l));
      expect(line, f).toMatch(/tooFarToUnload\(/);
    }
  });

  it('pre-empted on the way (cancel from the control change): interrupted, not a reason to end', async () => {
    const { t } = trip();
    let cancelled = false;
    const run = t.run({ label: 'quarry', cancelled: () => cancelled });
    t.cancel();
    cancelled = true;
    const r = await run;
    expect(r).toMatchObject({ ok: false, interrupted: true });
    expect(r.why).toBeUndefined();
  });

  it('the start line\'s estimate: home and back at about 3.3 blocks a second, plus the unload', () => {
    expect(tripSeconds(0)).toBe(30);
    expect(tripLine(100)).toBe('inventory full: unloading at home, back in about 2 min');
    expect(tripLine(10)).toBe('inventory full: unloading at home, back in about 1 min');
    expect(tripLine(1000)).toBe('inventory full: unloading at home, back in about 11 min');
    expect(walkTicks(0)).toBe(1200);
    expect(walkTicks(1000)).toBe(20 * (60 + 750));
    expect(walkTicks(1e6)).toBe(72_000);
  });
});

describe('a job that fills up goes home and goes on', () => {
  const fakeStash = (answer: boolean) => ({ needed: () => true, ifFull: async () => answer, cancel: () => undefined }) as unknown as Stash;
  function fakeTrip(r: Partial<TripResult> & { ok: boolean }) {
    const jobs: TripJob[] = [];
    const t = {
      run: async (job: TripJob): Promise<TripResult> => {
        jobs.push(job);
        job.note?.('inventory full: unloading at home, back in about 2 min', 'normal');
        return { stored: {}, freeBefore: 0, freeAfter: 30, back: true, ms: 1, ...r };
      },
    };
    return { t: t as unknown as HomeTrip, jobs };
  }
  function mineTask() {
    const log: string[] = [];
    const t = {
      names: new Set(['coal_ore']),
      state: 'walk',
      lastError: undefined as string | undefined,
      stats: { mined: 3, blacklisted: [], startedAt: 0, unsafe: [], skipped: [], rounds: 0, exploreBlocks: 0 },
      get running() {
        return ['scan', 'walk', 'dig', 'collect', 'waiting', 'paused'].includes(t.state);
      },
      start: () => new Promise(() => undefined),
      pause: () => {
        log.push('pause');
        t.state = 'paused';
      },
      resume: () => {
        log.push('resume');
        t.state = 'scan';
      },
      stop: () => {
        log.push('stop');
        t.state = 'stopped';
      },
      quotas: [],
      quotaLine: () => '',
      exploreLine: () => undefined,
    };
    return { t, log };
  }

  it('the stash step finds no room: a trip home, the job resumes and goes on; the line goes to the owner', async () => {
    const pm = { finished: () => undefined } as unknown as ProcessManager;
    setStash(pm, fakeStash(false));
    const { t: trip, jobs } = fakeTrip({ ok: true });
    setHomeTrip(pm, trip);
    const { t, log } = mineTask();
    const p = new MineProcess(t as unknown as MineTask, { block: 'coal_ore', count: 20 });
    const notes: string[] = [];
    p.note = (m, tag) => notes.push(`${typeof tag === 'string' ? tag : 'tagged'}: ${m}`);
    p.attach(pm);
    p.start();
    p.tick();
    await flush();
    expect(log).toEqual(['pause', 'resume']);
    expect(jobs.map((j) => j.label)).toEqual(['mine']);
    expect(notes).toEqual(['normal: inventory full: unloading at home, back in about 2 min']);
    expect(p.done).toBe(false);
    expect(p.checkpoint()).toEqual({ block: 'coal_ore', mined: 3, want: 20, trips: 1 });
  });

  it('no home or no room: the job ends partly done with the trip\'s why', async () => {
    const pm = { finished: () => undefined } as unknown as ProcessManager;
    setStash(pm, fakeStash(false));
    setHomeTrip(pm, fakeTrip({ ok: false, why: NO_ROOM_WHY }).t);
    const { t, log } = mineTask();
    const p = new MineProcess(t as unknown as MineTask, { block: 'coal_ore', count: 20 });
    p.attach(pm);
    p.start();
    p.tick();
    await flush();
    expect(log).toEqual(['pause', 'stop']);
    expect(t.lastError).toBe(NO_ROOM_WHY);
    const out = await p.outcome;
    expect(out).toMatchObject({ state: 'partial', got: 3, wanted: 20 });
    expect(out.why).toContain('no home chest has room: put a chest at home, or !home set');
  });

  it('a mine that has its count (its end sweep) never stashes or goes home: it ends done as it is', async () => {
    const pm = { finished: () => undefined } as unknown as ProcessManager;
    let asked = 0;
    setStash(pm, { needed: () => true, ifFull: async () => (asked++, false), cancel: () => undefined } as unknown as Stash);
    const { t: trip, jobs } = fakeTrip({ ok: true });
    setHomeTrip(pm, trip);
    const { t, log } = mineTask();
    t.stats.mined = 32;
    const p = new MineProcess(t as unknown as MineTask, { block: 'stone', count: 32 });
    p.attach(pm);
    p.start();
    for (let i = 0; i < 5; i++) p.tick();
    await flush();
    expect(log).toEqual([]); // never paused
    expect(asked).toBe(0);
    expect(jobs).toEqual([]);
    expect(p.done).toBe(false); // the task's end sweep ends it
    t.stats.mined = 31; // one short: the stash step runs as before
    p.tick();
    await flush();
    expect(asked).toBe(1);
    expect(jobs.map((j) => j.label)).toEqual(['mine']);
  });

  it('a home too far: the mine ends partly done with the refusal, said plainly with what to do', async () => {
    const pm = { finished: () => undefined } as unknown as ProcessManager;
    setStash(pm, fakeStash(false));
    setHomeTrip(pm, fakeTrip({ ok: false, why: farWhy(8193) }).t);
    const { t } = mineTask();
    const p = new MineProcess(t as unknown as MineTask, { block: 'stone', count: 32 });
    p.attach(pm);
    p.start();
    p.tick();
    await flush();
    const out = await p.outcome;
    expect(out).toMatchObject({ state: 'partial', got: 3, wanted: 32 });
    expect(out.why).toContain('home is 8193 blocks away');
    expect(out.why).toContain('!home go sends me home');
  });

  it('an interrupted trip resumes the job (the next tick checks again), it does not end it', async () => {
    const pm = { finished: () => undefined } as unknown as ProcessManager;
    setStash(pm, fakeStash(false));
    setHomeTrip(pm, fakeTrip({ ok: false, interrupted: true }).t);
    const { t, log } = mineTask();
    const p = new MineProcess(t as unknown as MineTask, { block: 'coal_ore', count: 20 });
    p.attach(pm);
    p.start();
    p.tick();
    await flush();
    expect(log).toEqual(['pause', 'resume']);
    expect(p.done).toBe(false);
  });

  it('a gather with no chest of its own: the logs stored at home count toward its target', async () => {
    const slots = Array.from({ length: 36 }, (): ItemStack | null => item('oak_log'));
    const deps: GatherDeps = {
      skills: { findTrees: () => [], cancel: () => undefined, status: () => ({}) } as unknown as GatherDeps['skills'],
      inventory: { slots, freeSlots: () => slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0) },
      position: () => ({ x: 0, y: -60, z: 0 }),
      ready: () => true,
      waitTicks: () => Promise.resolve(),
      corrections: () => 0,
    };
    const g = new GatherWoodTask(deps);
    g.stash = { ifFull: async () => false };
    const jobs: string[] = [];
    g.trip = async (job) => {
      jobs.push(job.label);
      slots.fill(null);
      return { ok: true, stored: { oak_log: 36 * 64 }, freeBefore: 0, freeAfter: 36, back: true, ms: 1 };
    };
    expect(await g.start({ target: 3000, noTreeRounds: 1 })).toBe('failed'); // 2304 stored, then no trees for the rest
    expect(jobs).toEqual(['gather']);
    expect(g.stats.storedHome).toBe(2304);
    slots.fill(item('oak_log'));
    g.trip = async () => ({ ok: false, why: NO_HOME_WHY, stored: {}, freeBefore: 0, freeAfter: 0, back: false, ms: 1 });
    expect(await g.start({ target: 3000 })).toBe('failed');
    expect(g.lastError).toBe(NO_HOME_WHY);
  });
});
