// Track RF20: the mend and wording faults of Realm check 20, each as a rule for any world:
//   - F6: `!mend stop` before the crossing ends the walk to the portal at once and takes the elytra parked back (RC20: the
//     reply said `the trip to the Nether ends: coming back`, and the trip walked 188.7 blocks, crossed, then came back)
//   - F7: `!mend status` shows `!mend stop`'s hold for its whole time (RC20: the last check's reason, `the night's fights
//     at home ... pay the most now`, three times in 2 minutes while the chore backed off)
//   - W1: a typed `!mend`'s end line says a source passed over once (RC20: `needs something to smelt (... cobblestone ...)`
//     beside `passed over as not worth the time: smelting 64 cobblestone`)
//   - W2: after `!stop` the trip's own end line says it was stopped and what stays at home (RC20: `nethertrip: failed:
//     failed (dug 0)`, the elytra in the chests said nowhere in the game)
//   - W3: the phantom warning never says when phantoms come by the bot's own count (RC20: `2 nights without sleep
//     (phantoms come after 3)` on a night phantoms came)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resultPromise } from '../../src/events/jobs.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import type { SkillResult } from '../../src/skills/types.ts';
import { endLine } from '../../src/tasks/job-alerts.ts';
import { sameStack, type StackId } from '../../src/tasks/nether-trip.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import * as mend from '../../src/tasks/process/mend.ts';
import { MendChore, type MendChoreDeps, type MendJob, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { NetherTripProcess } from '../../src/tasks/process/nether-trip.ts';
import * as night from '../../src/tasks/process/night.ts';
import { item, tripWorld } from './nether-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');

/** Ticks a manager until `done` or `rounds` rounds. */
async function spin(m: ProcessManager, done: () => boolean, ticks: (() => void)[] = [], rounds = 4000): Promise<void> {
  for (let i = 0; i < rounds && !done(); i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
}

/** The note of what the trip parked (tasks/process/nether-owed.ts OwedLedger's shape). */
class FakeLedger {
  items: StackId[] = [];
  add(ids: readonly StackId[]): void {
    this.items.push(...ids);
  }
  settle(ids: readonly StackId[]): number {
    let n = 0;
    for (const id of ids) {
      const i = this.items.findIndex((x) => sameStack(x, id));
      if (i < 0) continue;
      this.items.splice(i, 1);
      n++;
    }
    return n;
  }
}

/** The portal trip's walk (any of the cells in front of the portal). */
const portalWalk = (g: unknown): boolean => (g as { type?: string }).type === 'any';

/**
 * The trip's world with a spare full elytra in slot 12 (parked at the stow), a fetch that puts the very item back, a note,
 * and (`hang`) a walk to the portal that never ends by itself (the Realm's 188.7 blocks): only a cancel of the walk ends it.
 */
function parkWorld(o: { hang?: boolean } = {}) {
  const w = tripWorld({ spare: true });
  const ledger = new FakeLedger();
  const fetches: StackId[][] = [];
  const deps = w.deps;
  deps.owed = ledger;
  deps.fetch = (ids) => {
    fetches.push([...ids]);
    w.slots[12] = item('elytra');
    return Promise.resolve(ids.length);
  };
  const walks = { portal: 0, cancels: 0 };
  if (o.hang) {
    const goto = deps.mover.goto.bind(deps.mover);
    let pending: ((r: SkillResult) => void) | undefined;
    deps.mover.goto = (g, opts) => {
      if (!portalWalk(g)) return goto(g, opts);
      walks.portal++;
      return new Promise((r) => (pending = r));
    };
    deps.mover.cancel = () => {
      walks.cancels++;
      pending?.({ ok: false, reason: 'interrupted' });
      pending = undefined;
    };
  }
  return { ...w, ledger, fetches, walks };
}

describe('F6: `!mend stop` during the walk to the portal', () => {
  it('ends the walk at once and the trip there, the elytra parked taken back, the gold off (before: walked on, crossed, then came back)', async () => {
    const w = parkWorld({ hang: true });
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.walks.portal > 0, w.tickFns);
    expect(w.s.parked).toEqual([12]);
    expect(w.worn[0]?.name).toBe('golden_helmet');
    const how = p.wrapUp('!mend stop');
    expect(how).toBe('before');
    await spin(m, () => p.done, w.tickFns, 200);
    expect(p.done).toBe(true);
    const r = await p.result;
    expect(w.walks.cancels).toBeGreaterThan(0);
    expect(w.walks.portal).toBe(1);
    expect(w.fw.self.dimension).toBe(0);
    expect(r.refused).toBe(true);
    expect(r.why).toBe('!mend stop');
    expect(r.line).toBe('mend nether: ended before the crossing: !mend stop');
    // the elytra back out of the chests, the note settled, the netherite helmet back on
    expect(w.fetches).toHaveLength(1);
    expect(w.slots[12]?.name).toBe('elytra');
    expect(w.ledger.items).toHaveLength(0);
    expect(w.worn[0]?.name).toBe('netherite_helmet');
    // its own result: ended as asked, said by `!mend stop`'s reply (no failed job)
    expect((await resultPromise(p))!.state).toBe('cancelled');
  });

  it('asked before the stow: nothing is parked or put on (before: the stow and the gold ran first)', async () => {
    const w = parkWorld({ hang: true });
    const m = new ProcessManager();
    const p = new NetherTripProcess(w.deps, { minutes: 3 });
    expect(p.wrapUp('the mend job ended')).toBe('before');
    m.add(p);
    await spin(m, () => p.done, w.tickFns, 200);
    const r = await p.result;
    expect(w.s.parked).toEqual([]);
    expect(w.s.wears).toEqual([]);
    expect(w.walks.portal).toBe(0);
    expect(r.line).toBe('mend nether: ended before the crossing: the mend job ended');
  });

  it('asked while the body waits in the portal: it crosses and comes back at once (a guard: no stop half in the portal)', async () => {
    const w = parkWorld();
    const p = new NetherTripProcess(w.deps, { minutes: 3 });
    let how: string | undefined;
    const ask = (): void => {
      const c = (p as unknown as { crossing?: { phase: string } }).crossing;
      if (how === undefined && c?.phase === 'wait') how = p.wrapUp('!mend stop');
    };
    // (the fake loop's ticks pass inside waitTicks: the ask comes at each wait the portal trip makes)
    const loop = w.deps.portal.loop;
    const wait = loop.waitTicks.bind(loop);
    loop.waitTicks = (n) => (ask(), wait(n));
    const m = new ProcessManager();
    m.add(p);
    await spin(m, () => p.done, w.tickFns);
    const r = await p.result;
    expect(how).toBe('back');
    expect(r.ok).toBe(true);
    expect(r.why).toBe('!mend stop');
    expect(r.quartz).toBe(0);
    expect(r.back).toBe('through the portal');
    expect(w.fw.self.dimension).toBe(0);
    expect(w.slots[12]?.name).toBe('elytra');
  });

  it('the reply says which: `ends before the crossing` or `coming back`', () => {
    const m = src('chat/commands-mend.ts');
    expect(m).toMatch(/const how = trip\.wrapUp\('!mend stop'\);/);
    expect(m).toMatch(/the trip to the Nether ends\$\{how === 'before' \? ' before the crossing' : ': coming back'\}/);
  });
});

describe('W2: the trip\'s own end line', () => {
  it('after `!stop` with the elytra parked: stopped, and what stays at home (before: `nethertrip: failed: failed (dug 0)`)', async () => {
    const w = parkWorld({ hang: true });
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.walks.portal > 0, w.tickFns);
    m.stop(p, 'stopped');
    const r = (await resultPromise(p))!;
    expect(endLine('nethertrip', r)).toBe('nethertrip: failed: stopped by the owner; the elytra stays in the chests at home (taken back when I am home)');
    expect(r.by).toBe('owner');
    expect(w.ledger.items.map((i) => i.name)).toEqual(['elytra']);
  });

  it('a stop that leaves nothing at home is a stop as any job\'s (cancelled: the stop\'s reply says it)', async () => {
    const w = parkWorld({ hang: true });
    w.slots[12] = null; // nothing to park
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.walks.portal > 0, w.tickFns);
    m.stop(p, 'stopped');
    expect(await resultPromise(p)).toEqual({ state: 'cancelled', by: 'owner', why: 'stopped by the owner' });
  });

  it('a trip that ends by itself: done with its end line\'s words (before: `done: ok (dug 0)`)', async () => {
    const w = parkWorld();
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.done, w.tickFns);
    const report = await p.result;
    const r = (await resultPromise(p))!;
    expect(r.state).toBe('done');
    expect(r.why).toBe(report.line.replace(/^mend nether: /, ''));
    expect(endLine('nethertrip', r)).not.toMatch(/\(dug \d+\)|: ok\b/);
  });
});

// ---- F7 -------------------------------------------------------------------------------------------------------------

const pick = (left: number): MendPiece[] => [{ name: 'netherite_pickaxe', where: 'carried', slot: 3, left, max: 2031, mending: true, aside: false, wornOut: false }];

describe('F7: `!mend status` while `!mend stop` holds the chore', () => {
  it('the hold shows for its whole time, also while the chore backs off after a pass; a typed `!mend` takes it off (before: the last check\'s reason)', () => {
    let now = 100_000;
    const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, backIn: () => undefined, run: () => new Promise(() => undefined) };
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
    const stale = "the night's fights at home (night in 6 min) pay the most now (2.2 points a minute)";
    const c = new MendChore(d);
    // the chore's last pass ended: it backs off, its last reason the planner's
    c.lastWhy = stale;
    c.nextTry = now + 5 * 60_000;
    c.holdOff(mend.MEND_STOP_HOLD_MS);
    for (const [after, left] of [[1_000, 10], [40_000, 10], [61_000, 9], [120_000, 8], [9 * 60_000, 1]] as const) {
      now = 100_000 + after;
      expect(c.wants()).toBe(false);
      expect(c.line(), `${after} ms after`).toBe(`autoMend on (held by !mend stop for ${left} more minute${left === 1 ? '' : 's'})`);
    }
    // the hold over: the chore's own reasons again
    now = 100_000 + mend.MEND_STOP_HOLD_MS + 1;
    expect(c.line()).not.toMatch(/held by !mend stop/);
    // a typed `!mend` lifts it from the status at once
    c.holdOff(mend.MEND_STOP_HOLD_MS);
    expect(c.line()).toMatch(/held by !mend stop for 10 more minutes/);
    c.unhold();
    expect(c.line()).not.toMatch(/held by !mend stop/);
  });
});

// ---- W1 -------------------------------------------------------------------------------------------------------------

const state = (o: Partial<MendSourceState> & { typed?: { named: boolean } }): MendSourceState => ({ points: 520, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });

describe('W1: a source passed over is said once', () => {
  it('a typed `!mend` with only cobblestone and cobbled deepslate at home: the needs name what pays, the passed-over says the cobblestone (before: both)', () => {
    const home = new Map([['cobblestone', 64], ['cobbled_deepslate', 64]]);
    const c = mend.chooseMendSource(state({ home, typed: { named: false } }));
    expect(c.kind).toBe('none');
    const why = (c as { why: string }).why;
    expect(why).toMatch(/^no source of experience: needs something worth smelting \(raw iron, gold or copper or raw food: carried or in the chests at home in reach\), or a coal/);
    expect(why.match(/cobblestone/g)).toHaveLength(1);
    expect(why).toMatch(/; passed over as not worth the time: smelting 64 cobblestone from the chests at home \(0\.6 points a minute\), smelting 64 cobbled_deepslate/);
  });

  it('nothing passed over: the needs as before (a guard)', () => {
    const c = mend.chooseMendSource(state({ typed: { named: false } }));
    expect((c as { why: string }).why).toMatch(/^no source of experience: needs something to smelt \(raw iron, gold or copper, raw food, cobblestone: carried or in the chests at home in reach\)/);
    expect((mend.chooseMendSource(state({})) as { why: string }).why).toMatch(/needs something to smelt \(raw iron, gold or copper, raw food, cobblestone:/);
  });
});

// ---- W3 -------------------------------------------------------------------------------------------------------------

describe('W3: the phantom warning', () => {
  it('says the count is the bot\'s own and never when phantoms come by it (before: `2 nights without sleep (phantoms come after 3)`)', () => {
    const words = (night as { nightWarning?: (n: number, why: string) => string }).nightWarning;
    expect(typeof words).toBe('function');
    const line = words!(2, 'no bed within 8 of the shelter or home');
    expect(line).toBe('night: 2 nights without sleep that I saw (phantoms come once the server counts 3, and it counts nights before my start too): no bed within 8 of the shelter or home');
    expect(line).not.toMatch(/phantoms come after 3/);
    expect(src('tasks/process/night.ts')).toMatch(/\.warn\(nightWarning\(this\.nightsAwake, why\)\)/);
  });
});
