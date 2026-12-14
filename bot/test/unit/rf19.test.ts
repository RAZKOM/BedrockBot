// Track RF19: the mend faults of Realm check 19, each as a rule for any world:
//   - F1: what a trip to the Nether parks at home (the elytra not mended) comes back whichever way the trip ends: a trip
//     that never left takes it back before it ends, a refusal after the stow too, and a stop, a death, an end in the
//     Nether or a restart leave it on a note the return chore acts on (RC19: the chore's trip parked the real elytra, a
//     typed `!mend` cut its walk to the portal, the trip ended `failed` before its fetch step, and the bot had no elytra
//     for 46 minutes)
//   - F2: a typed `!mend` adopts the trip the chore started (waits for it, counts it, takes the body for nothing else
//     meanwhile), and `!mend stop` holds the chore off (RC19: `a trip to the Nether runs already`, +0, the trip cut, then
//     copper at 3.9 a minute; 8 s after `!mend stop` the chore started a trip again)
//   - F3: a typed `!mend` takes no source its own offers mark `not worth the time` unless nothing else is left and the
//     piece was named (RC19: `smelting 64 cobblestone ... 0.6 points a minute`)
// (the new module is imported when a case runs, so on the base source each case fails for its own rule)
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { sameStack, type StackId } from '../../src/tasks/nether-trip.ts';
import { ProcessManager, type Process } from '../../src/tasks/process/manager.ts';
import * as mend from '../../src/tasks/process/mend.ts';
import { MendChore, MendJob, type MendChoreDeps, type MendJobDeps, type MendSourceState } from '../../src/tasks/process/mend.ts';
import type * as OwedModule from '../../src/tasks/process/nether-owed.ts';
import { NetherTripProcess, type NetherTripDeps } from '../../src/tasks/process/nether-trip.ts';
import type { ItemStack } from '../../src/world/types.ts';
import { item, tripWorld } from './nether-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const owedModule = async (): Promise<typeof OwedModule> => import('../../src/tasks/process/nether-owed.ts');

/** Ticks a manager until `done` or 4000 rounds. */
async function spin(m: ProcessManager, done: () => boolean, ticks: (() => void)[] = []): Promise<void> {
  for (let i = 0; i < 4000 && !done(); i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
}

/**
 * The note as the trip uses it (tasks/process/nether-owed.ts OwedLedger's shape, kept here so the trip's own cases need
 * no new module and fail on the base source for their rule).
 */
class FakeLedger {
  items: { id: StackId; at: number }[] = [];
  ids(): StackId[] {
    return this.items.map((x) => x.id);
  }
  add(ids: readonly StackId[]): void {
    for (const id of ids) this.items.push({ id, at: 0 });
  }
  settle(ids: readonly StackId[]): number {
    let n = 0;
    for (const id of ids) {
      const i = this.items.findIndex((x) => sameStack(x.id, id));
      if (i < 0) continue;
      this.items.splice(i, 1);
      n++;
    }
    return n;
  }
  clear(): void {
    this.items = [];
  }
}

/** The trip's world with a spare full elytra in slot 12 (parked), a fetch that puts the very item back, and a note. */
function parkWorld(o: { walk?: (goal: unknown) => boolean } = {}) {
  const w = tripWorld({ spare: true, ...(o.walk ? { walk: o.walk } : {}) });
  const ledger = new FakeLedger();
  const fetches: StackId[][] = [];
  const deps = w.deps as NetherTripDeps & { owed?: unknown };
  deps.owed = ledger;
  deps.fetch = (ids) => {
    fetches.push([...ids]);
    w.slots[12] = item('elytra');
    return Promise.resolve(ids.length);
  };
  return { ...w, ledger, fetches };
}

/** The portal's walk (the PortalProcess asks for any of the cells in front of the portal). */
const portalWalk = (g: unknown): boolean => (g as { type?: string }).type === 'any';

describe('F1: what the trip parks at home comes back', () => {
  it('a trip that never left (its walk to the portal cut, RC19 `could not reach the portal: interrupted`) takes the elytra back before it ends (before: ended with it in the chest)', async () => {
    const w = parkWorld({ walk: (g) => !portalWalk(g) });
    const r = await new Promise<Awaited<NetherTripProcess['result']>>((res) => {
      const p = new NetherTripProcess(w.deps, { minutes: 3 });
      const m = new ProcessManager();
      m.add(p);
      void spin(m, () => p.done, w.tickFns).then(() => res(p.result));
    });
    expect(r.refused).toBe(true);
    expect(r.why).toMatch(/^the way there: could not reach the portal/);
    expect(w.s.parked).toEqual([12]);
    expect(w.fetches).toHaveLength(1);
    expect(w.fetches[0]!.map((i) => i.name)).toEqual(['elytra']);
    expect(w.slots[12]?.name).toBe('elytra');
    expect(w.ledger.items).toHaveLength(0);
    expect(r.line).not.toMatch(/stays in the chests at home/);
  });

  it('a refusal after the stow (no golden piece came out of the chests) takes the elytra back (before: left in the chest)', async () => {
    const w = parkWorld();
    w.slots[5] = null; // no golden piece carried: one in the chests at home, which gives none
    const d = w.deps;
    d.goldHome = () => ({ golden_helmet: 1 });
    d.fetchGold = () => Promise.resolve(false);
    const r = await new Promise<Awaited<NetherTripProcess['result']>>((res) => {
      const p = new NetherTripProcess(d, { minutes: 3 });
      const m = new ProcessManager();
      m.add(p);
      void spin(m, () => p.done, w.tickFns).then(() => res(p.result));
    });
    expect(r.refused).toBe(true);
    expect(r.why).toMatch(/no golden armour piece/);
    expect(w.s.parked).toEqual([12]);
    expect(w.fetches).toHaveLength(1);
    expect(w.ledger.items).toHaveLength(0);
  });

  it('a trip stopped after the stow leaves the elytra on the note and says so; the return chore takes it back at home (before: no note, no take)', async () => {
    const { ParkedReturn } = await owedModule();
    // the walk to the portal never ends: the stop comes during it
    const w = parkWorld();
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    w.deps.mover.goto = (g, o) => (portalWalk(g) ? new Promise(() => undefined) : goto(g, o));
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.s.parked.length > 0, w.tickFns);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    m.stop(p, 'stopped');
    const r = await p.result;
    expect(r.why).toBe('stopped by the owner'); // (Track RF21: the stop said once)
    expect(r.line).toMatch(/; the elytra stays in the chests at home \(taken back when I am home\)$/);
    expect(w.ledger.items.map((x) => x.id.name)).toEqual(['elytra']);
    expect(w.slots[12]).toBeNull();
    // the return chore: at home, idle, in the overworld
    const logs: string[] = [];
    const back = m.add(
      new ParkedReturn({
        ledger: w.ledger as unknown as OwedModule.OwedLedger,
        processes: m,
        overworld: () => w.fw.self.dimension === 0,
        homeIn: () => true,
        have: () => [...w.slots, ...w.worn],
        fetch: (ids) => w.deps.fetch!(ids) as Promise<number>,
        cancel: () => undefined,
        log: { info: (s) => logs.push(s), warn: (s) => logs.push(s), debug: () => undefined, error: () => undefined },
      }),
    );
    await spin(m, () => w.ledger.items.length === 0);
    expect(w.slots[12]?.name).toBe('elytra');
    expect(back.stats.back).toBe(1);
    expect(logs).toContain('nether trip: the elytra taken back out of the chests at home');
  });

  it('the note outlives a restart: saved beside the queue file and read again, then taken back', async () => {
    const o = await owedModule();
    const dir = mkdtempSync(join(tmpdir(), 'rf19-'));
    try {
      const file = o.owedFileOf(join(dir, 'realm.json'));
      expect(file).toBe(join(dir, 'realm.parked.json'));
      const id: StackId = { name: 'elytra', damage: 0, enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] };
      const a = new o.OwedLedger({ save: (items) => o.saveOwedFile(file!, items) });
      a.add([id]);
      // a restart: a new note from the file
      const b = new o.OwedLedger({ items: o.loadOwedFile(file), save: (items) => o.saveOwedFile(file!, items) });
      expect(b.ids()).toEqual([{ name: 'elytra', damage: 0, enchants: [{ id: 17, lvl: 3 }, { id: 26, lvl: 1 }] }]);
      const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
      const m = new ProcessManager();
      m.add(
        new o.ParkedReturn({
          ledger: b,
          processes: m,
          overworld: () => true,
          homeIn: () => true,
          have: () => slots,
          fetch: () => {
            slots[4] = item('elytra', 1, { enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] });
            return Promise.resolve(1);
          },
          cancel: () => undefined,
        }),
      );
      await spin(m, () => b.items.length === 0);
      expect(b.items).toHaveLength(0);
      expect(o.loadOwedFile(file)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the return chore waits for a command, the Nether and home; an elytra carried again (by hand, `!elytra`) settles the note with no walk', async () => {
    const o = await owedModule();
    const ledger = new o.OwedLedger();
    ledger.add([{ name: 'elytra', damage: 12 }]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let user: Process[] = [{} as Process];
    let over = false;
    let home = false;
    let now = 0;
    let fetched = 0;
    const c = new o.ParkedReturn({
      ledger,
      processes: { userProcesses: () => user },
      overworld: () => over,
      homeIn: () => home,
      have: () => slots,
      fetch: () => (fetched++, Promise.resolve(0)),
      cancel: () => undefined,
      now: () => now,
    });
    const ask = (): boolean => ((now += 1000), c.wants());
    expect(ask()).toBe(false); // a command runs
    user = [];
    expect(ask()).toBe(false); // in the Nether
    over = true;
    expect(ask()).toBe(false); // the chests at home out of reach
    home = true;
    expect(ask()).toBe(true);
    // carried again: settled, nothing fetched
    slots[7] = item('elytra', 1, { damage: 12 });
    const d = new o.ParkedReturn({ ledger, processes: { userProcesses: () => [] }, overworld: () => true, homeIn: () => true, have: () => slots, fetch: () => (fetched++, Promise.resolve(0)), cancel: () => undefined, now: () => (now += 1000) });
    expect(d.wants()).toBe(false);
    expect(ledger.items).toHaveLength(0);
    expect(fetched).toBe(0);
  });

  it('the trip and the chore are wired: the note beside the queue file, the trip adds and settles it', () => {
    const t = src('chat/commands-nether-trip.ts');
    expect(t).toMatch(/new ParkedReturn\(/);
    expect(t).toMatch(/owed, \/\/ Track RF19/);
    expect(src('chat/commands-mend.ts')).toMatch(/owedFileOf\(queueFileOf\(extra\.values\)\)/);
    expect(src('tasks/registry.ts')).toMatch(/registerMendCommands\(d, \{ values: ctx\.values \}\)/);
  });
});

// ---- F2 -------------------------------------------------------------------------------------------------------------

const pick = (left: number): MendPiece[] => [{ name: 'netherite_pickaxe', where: 'carried', slot: 3, left, max: 2031, mending: true, aside: false, wornOut: false }];

describe('F2: a typed `!mend` and the chore over the trip', () => {
  it('a typed job adopts the trip under way: waits for it, counts it, takes the body for nothing else meanwhile (before: `runs already`, +0, a smelt out of the chests)', async () => {
    let running = true;
    let left = 531;
    const log: string[] = [];
    const order: string[] = [];
    const steps: unknown[] = [];
    const d: MendJobDeps & { netherRunning?: () => boolean } = {
      pieces: () => pick(left),
      hand: { want: undefined, job: false, stage: () => (order.push(`stage${running ? ' (trip running)' : ''}`), Promise.resolve()) },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 0,
      homeFuel: () => 40,
      home: () => new Map([['raw_copper', 38]]),
      withdraw: () => (order.push('withdraw'), Promise.resolve(0)),
      withdrawFuel: () => (order.push('fuel'), Promise.resolve(0)),
      ore: () => undefined,
      run: () => (order.push('run'), Promise.resolve(undefined)),
      now: () => 0,
      log: { info: (m: string) => log.push(m) },
      netherSource: () => ({ portal: { x: 329, y: 63, z: 64 }, walk: 102 }),
      netherRunning: () => running,
      nether: (step) => {
        steps.push(step);
        order.push('trip');
        running = false;
        left = 2031;
        return Promise.resolve({ n: 23, why: 'mend nether: netherite_pickaxe +1500 uses, 23 quartz', uses: 1500, usesLine: 'netherite_pickaxe +1500 uses' });
      },
    };
    const r = await new MendJob(d, undefined, 15).run();
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ kind: 'nether', adopt: true });
    expect(order[0]).toBe('trip');
    expect(order).not.toContain('withdraw');
    expect(order).not.toContain('stage (trip running)');
    expect(log).toContain('mend: went to the Nether for quartz (23 mined): netherite_pickaxe +1500 uses');
    expect(r.why).toBe('every Mending piece is mended');
  });

  it('the chore\'s own pass never adopts (it hands the body to the trip it starts)', async () => {
    const steps: unknown[] = [];
    const d: MendJobDeps & { netherRunning?: () => boolean } = {
      pieces: () => pick(531),
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 0,
      home: () => new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => 0,
      netherRunning: () => true,
      nether: (step) => (steps.push(step), Promise.resolve({ n: 0, why: 'x' })),
    };
    await new MendJob(d, undefined, 15, { cap: () => 32, spent: () => undefined }).run();
    expect(steps).toEqual([]);
  });

  it('`!mend stop` holds the chore off 10 minutes or until a typed `!mend` (before: a trip again 8 s later)', () => {
    let now = 10_000;
    let runs = 0;
    const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, backIn: () => undefined, run: () => (runs++, new Promise(() => undefined)) };
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [] },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: () => undefined,
      pieces: () => pick(531),
      busy: () => false,
      job: () => job as unknown as MendJob,
      cancel: () => undefined,
      now: () => now,
    };
    const c = new MendChore(d) as MendChore & { holdOff?: (ms: number) => void; unhold?: () => void };
    expect(mend.MEND_STOP_HOLD_MS).toBe(10 * 60_000);
    c.holdOff?.(mend.MEND_STOP_HOLD_MS);
    now += 8_000;
    expect(c.wants()).toBe(false);
    expect(c.line()).toContain('(held by !mend stop for 10 more minutes)');
    now += 9 * 60_000;
    expect(c.wants()).toBe(false);
    now += 60_000;
    expect(c.wants()).toBe(true);
    // a typed `!mend` ends the hold at once
    const e = new MendChore({ ...d, job: () => ({ ...job }) as unknown as MendJob }) as typeof c;
    e.holdOff?.(mend.MEND_STOP_HOLD_MS);
    now += 2000;
    expect(e.wants()).toBe(false);
    e.unhold?.();
    now += 2000;
    expect(e.wants()).toBe(true);
    expect(runs).toBe(0);
  });

  it('`!mend stop` holds the chore and says so in one line; a typed `!mend` lifts the hold; the typed job adopts the trip', () => {
    const m = src('chat/commands-mend.ts');
    expect(m).toMatch(/chore\.holdOff\(MEND_STOP_HOLD_MS\);/);
    expect(m).toMatch(/autoMend waits \$\{Math\.round\(MEND_STOP_HOLD_MS \/ 60_000\)\} min \(!mend starts it again\)/);
    expect(m.match(/chore\.unhold\(\);/g)).toHaveLength(2);
    expect(m).toMatch(/netherRunning: \(\) => nether\?\.current\(\) !== undefined/);
    expect(m).toMatch(/if \(running && line\) log\.info\(`mend: the trip to the Nether under way is this job's step/);
  });
});

// ---- F3 -------------------------------------------------------------------------------------------------------------

const state = (o: Partial<MendSourceState> & { typed?: { named: boolean } }): MendSourceState => ({ points: 520, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });

describe('F3: a typed `!mend` and a source not worth the time', () => {
  const cobble = new Map([['cobblestone', 64]]);

  it('unnamed: no step, and the `none` names what it passed over (before: `smelting 64 cobblestone` at 0.6 a minute)', () => {
    const c = mend.chooseMendSource(state({ home: cobble, typed: { named: false } }));
    expect(c.kind).toBe('none');
    expect((c as { why: string }).why).toMatch(/; passed over as not worth the time: smelting 64 cobblestone from the chests at home \(0\.6 points a minute\) \(!mend <piece> takes it when nothing else is left\)$/);
  });

  it('the piece named and nothing else left: taken, and the choice says why', () => {
    const s = state({ home: cobble, typed: { named: true } });
    const c = mend.chooseMendSource(s);
    expect(c).toMatchObject({ kind: 'smelt', item: 'cobblestone', from: 'home' });
    expect(mend.choiceLine(s, c as mend.MendStep)).toMatch(/^chose smelting 64 cobblestone from the chests at home for 520 points: not worth the time \(0\.6 points a minute\), the last source left for the piece named;/);
  });

  it('a source worth the time comes first even when the piece is named; the chore\'s order is unchanged', () => {
    const home = new Map([['cobblestone', 64], ['raw_copper', 38]]);
    expect(mend.chooseMendSource(state({ home, typed: { named: true } }))).toMatchObject({ kind: 'smelt', item: 'raw_copper' });
    // (no `typed`: the chore and the older callers)
    expect(mend.chooseMendSource(state({ home: cobble }))).toMatchObject({ kind: 'smelt', item: 'cobblestone' });
  });

  it('a typed job with only cobblestone at home ends saying why, smelting nothing (before: withdrew 58 cobblestone)', async () => {
    const order: string[] = [];
    const d: MendJobDeps = {
      pieces: () => pick(997),
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 64,
      home: () => cobble,
      withdraw: () => (order.push('withdraw'), Promise.resolve(0)),
      ore: () => undefined,
      run: () => (order.push('run'), Promise.resolve(undefined)),
      now: () => 0,
    };
    const r = await new MendJob(d, undefined, 15).run();
    expect(order).toEqual([]);
    expect(r.why).toMatch(/passed over as not worth the time: smelting 64 cobblestone/);
  });
});
