// Track RF21: the faults of Realm check 21, each as a rule for any world:
//   - F1: a stop before the crossing out of the home chests' reach walks back and takes the elytra parked back first; the
//     return chore walks home for what is owed from out of reach, and `!stop`'s quiet does not hold it (RC21: `!mend stop`
//     39 off said `0 of 1 elytra taken back`, the elytra at home for 2 min 51 s)
//   - F2: the typed `!mend` job's end line and the `!stop` reply say what the trip left at home, and the trip's line says
//     the stop once (RC21: `mend: nothing mended in 10 s; stopped: stopped (!stop)`, `ended: stopped (stopped)`)
//   - F4: the bow kit and `!get bow` take the best bow across every home chest, not the nearest chest's best
//   - F6: the field junk line says what was done with a bow it joined (RC21: `throwing it away`, then joined)
//   - F7: a spare plain bow with half its uses or more that no join takes is stored as join stock under a cap (RC21's
//     `!unload` threw away spare plain bows with 301 and 102 uses while the kit joined home bows with about 100)
//   - W: `!sleep status` never says when phantoms come by the bot's own count (`phantoms after 3`)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CommandDef } from '../../src/chat/chat.ts';
import { registerPveCommands, type PveCommandDeps } from '../../src/chat/commands-pve.ts';
import { resolveBringItem } from '../../src/skills/home/bring.ts';
import { planUnload, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import * as junk from '../../src/skills/inventory/junk.ts';
import { junkOf, junkPickup, type JunkItem } from '../../src/skills/inventory/junk.ts';
import { bowPick } from '../../src/skills/supply/bow.ts';
import { sameStack, type StackId } from '../../src/tasks/nether-trip.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { MendJob, type MendJobDeps } from '../../src/tasks/process/mend.ts';
import { OwedLedger, ParkedReturn, type ParkedReturnDeps } from '../../src/tasks/process/nether-owed.ts';
import { NetherTripProcess } from '../../src/tasks/process/nether-trip.ts';
import { junkDone, PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { SkillResult } from '../../src/skills/types.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { item, tripWorld } from './nether-fakes.ts';
import { fakeHome } from './skills/home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const never = (): boolean => false;

/** Ticks a manager until `done` or `rounds` rounds. */
async function spin(m: ProcessManager, done: () => boolean, ticks: (() => void)[] = [], rounds = 4000): Promise<void> {
  for (let i = 0; i < rounds && !done(); i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
}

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

const portalWalk = (g: unknown): boolean => (g as { type?: string }).type === 'any';
/** The home point of the trip cases; the chests count within 24 of it (homeChestRadius 16 + 8). */
const HOME: Vec3 = { x: 5, y: -60, z: 1 };
const REACH = 24;
const across = (p: Vec3, h: Vec3 = HOME): number => Math.hypot(p.x - (h.x + 0.5), p.z - (h.z + 0.5));

// ---- F1 -------------------------------------------------------------------------------------------------------------

describe('F1: what a stop before the crossing leaves at home', () => {
  it('`!mend stop` 40 off on the walk to the portal: the trip walks home and takes the elytra back before it ends (before: `0 of 1 elytra taken back`)', async () => {
    const w = tripWorld({ spare: true });
    const ledger = new FakeLedger();
    const deps = w.deps;
    deps.owed = ledger;
    deps.home = () => HOME;
    const homeIn = (): boolean => across(w.pos) <= REACH;
    deps.homeIn = homeIn;
    // the real fetch: the chests at home give nothing out of their reach (commands-nether-trip.ts fetchIds)
    deps.fetch = (ids) => {
      if (!homeIn()) return Promise.resolve(0);
      w.slots[12] = item('elytra');
      return Promise.resolve(ids.length);
    };
    // the walk to the portal never ends by itself; the body is 40 off home on it
    const goto = deps.mover.goto.bind(deps.mover);
    let pending: ((r: SkillResult) => void) | undefined;
    const walks: unknown[] = [];
    deps.mover.goto = (g, o) => {
      walks.push(g);
      if (!portalWalk(g)) return goto(g, o);
      return new Promise((r) => (pending = r));
    };
    deps.mover.cancel = () => {
      pending?.({ ok: false, reason: 'interrupted' });
      pending = undefined;
    };
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && pending !== undefined, w.tickFns);
    expect(w.s.parked).toEqual([12]);
    w.pos.x = HOME.x + 40.5;
    expect(homeIn()).toBe(false);
    expect(p.wrapUp('!mend stop')).toBe('before');
    await spin(m, () => p.done, w.tickFns, 300);
    const r = await p.result;
    expect(r.line).toBe('mend nether: ended before the crossing: !mend stop');
    // walked home (near the home point), then took the very elytra back; nothing owed
    expect(walks.at(-1)).toEqual({ type: 'near', p: HOME, r: 3 });
    expect(w.slots[12]?.name).toBe('elytra');
    expect(ledger.items).toHaveLength(0);
    expect(r.owed).toBeUndefined();
  });

  /** The return chore over one owed elytra, the body `far` blocks from home. */
  function chore(o: { far: number; walkHome?: ParkedReturnDeps['walkHome']; quiet?: boolean; pre?: (m: ProcessManager) => void }) {
    const ledger = new OwedLedger();
    ledger.add([{ name: 'elytra', damage: 0 }]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let far = o.far;
    let t = 0;
    const calls: string[] = [];
    const m = new ProcessManager();
    const d: ParkedReturnDeps = {
      ledger,
      processes: m,
      overworld: () => true,
      homeIn: () => far <= REACH,
      homeDistance: () => far,
      walkHome:
        o.walkHome ??
        (() => {
          calls.push(`walk ${far}`);
          far = 3;
          return Promise.resolve(true);
        }),
      have: () => slots,
      fetch: () => {
        calls.push(`fetch ${far}`);
        if (far > REACH) return Promise.resolve(0);
        slots[4] = item('elytra');
        return Promise.resolve(1);
      },
      cancel: () => undefined,
      now: () => (t += 500), // (a fake clock: each look 0.5 s on)
    };
    if (o.quiet) m.quiet(); // `!stop` came first (nothing in control then)
    o.pre?.(m);
    const c = m.add(new ParkedReturn(d));
    return { ledger, slots, calls, m, c };
  }

  it('the return chore walks home for the elytra from 39 off, idle in the overworld (before: waited for the idle walk home, 2 min 51 s)', async () => {
    const h = chore({ far: 39 });
    await spin(h.m, () => h.ledger.items.length === 0, [], 400);
    expect(h.calls).toEqual(['walk 39', 'fetch 3']);
    expect(h.slots[4]?.name).toBe('elytra');
    expect(h.ledger.items).toHaveLength(0);
  });

  it('`!stop`\'s quiet does not hold it; a command does; it walks no farther than OWED_WALK_MAX', async () => {
    // the quiet: it runs all the same (before: held 5 minutes)
    const q = chore({ far: 39, quiet: true });
    expect(q.m.quietLeft()).toBeGreaterThan(0);
    await spin(q.m, () => q.ledger.items.length === 0, [], 400);
    expect(q.calls).toEqual(['walk 39', 'fetch 3']);
    // a command running: never
    class Job extends BaseProcess {
      readonly kind = 'user' as const;
      readonly name = 'goto';
      get priority(): number {
        return PRIORITY.user;
      }
      protected run(): void {}
      protected halt(): void {}
      status() {
        return { line: 'walking' };
      }
    }
    const job = new Job();
    const u = chore({ far: 39, pre: (m) => void m.add(job) });
    await spin(u.m, () => false, [], 60);
    expect(u.calls).toEqual([]);
    u.m.stop(job, 'stopped');
    await spin(u.m, () => u.ledger.items.length === 0, [], 400);
    expect(u.calls).toEqual(['walk 39', 'fetch 3']);
    // far off: no walk (a far site is left to the owner)
    const f = chore({ far: 300 });
    await spin(f.m, () => false, [], 60);
    expect(f.calls).toEqual([]);
    expect(f.c.note()).toBe('the elytra stays in the chests at home (taken back when I am home)');
  });

  it('the quiet still holds the chore when it was the one in control at the `!stop` (the owner stopped that very work)', async () => {
    let release: (() => void) | undefined;
    const h = chore({ far: 39, walkHome: () => new Promise<boolean>((r) => (release = () => r(false))) });
    await spin(h.m, () => release !== undefined, [], 200);
    expect(h.m.active).toBe(h.c);
    h.m.quiet();
    await spin(h.m, () => false, [], 30);
    expect(h.m.active).toBeUndefined();
    expect(h.m.quietHeld(h.c)).toBe(true);
    expect(h.c.note()).toBe('the elytra stays in the chests at home (taken back when I am home)');
    release?.();
  });

  it('a manager rule: an auto process that outranks the quiet runs in it; one that does not stays held', () => {
    const m = new ProcessManager();
    class Chore extends BaseProcess {
      readonly kind = 'auto' as const;
      readonly name: string;
      readonly outranksQuiet: boolean;
      constructor(name: string, outranks: boolean) {
        super();
        this.name = name;
        this.outranksQuiet = outranks;
        this.persistent = true;
      }
      get priority(): number {
        return PRIORITY.chore;
      }
      override wants(): boolean {
        return true;
      }
      protected run(): void {}
      protected halt(): void {}
      status() {
        return { line: this.name };
      }
    }
    const plain = new Chore('plain', false);
    const kit = new Chore('kit', true);
    m.quiet();
    expect(m.quietHeld(plain)).toBe(true);
    expect(m.quietHeld(kit)).toBe(false);
    m.add(plain);
    m.add(kit);
    m.tick();
    expect(m.active).toBe(kit);
  });
});

// ---- F2 -------------------------------------------------------------------------------------------------------------

describe('F2: the player\'s lines say what the trip left at home', () => {
  const LEFT = 'the elytra stays in the chests at home (taken back when I am home)';

  it('the trip\'s line says the stop once (before: `ended: stopped (stopped)`) and its report carries the note\'s words', async () => {
    const w = tripWorld({ spare: true });
    w.deps.owed = new FakeLedger();
    const goto = w.deps.mover.goto.bind(w.deps.mover);
    w.deps.mover.goto = (g, o) => (portalWalk(g) ? new Promise(() => undefined) : goto(g, o));
    const m = new ProcessManager();
    const p = m.add(new NetherTripProcess(w.deps, { minutes: 3 }));
    await spin(m, () => p.phase === 'there' && w.s.parked.length > 0, w.tickFns);
    m.stop(p, 'stopped');
    const r = await p.result;
    expect(r.why).toBe('stopped by the owner');
    expect(r.line).toMatch(/; ended: stopped by the owner; the elytra stays in the chests at home \(taken back when I am home\)$/);
    expect(r.line).not.toMatch(/stopped \(stopped\)/);
    expect((r as { left?: string }).left).toBe(LEFT);
  });

  it('the typed `!mend` job stopped during its trip: its end line says the elytra stays at home (before: `stopped: stopped (!stop)` alone)', async () => {
    const box: { job?: MendJob } = {};
    const d: MendJobDeps = {
      pieces: () => [{ name: 'netherite_pickaxe', where: 'carried', slot: 3, left: 531, max: 2031, mending: true, aside: false, wornOut: false }],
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
      nether: () => {
        box.job!.aborted = '!stop';
        return Promise.resolve({ n: 0, why: `mend nether: netherite_pickaxe +0 uses in 10 s; ended: stopped by the owner; ${LEFT}`, left: LEFT });
      },
    };
    const job = (box.job = new MendJob(d, undefined, 15));
    const r = await job.run();
    expect(r.line).toBe(`mend: nothing mended in 0 s; stopped: stopped (!stop); ${LEFT}`);
  });

  it('the `!stop` reply says it, and that the walk for it does not wait out the quiet (before: nothing of the elytra)', () => {
    const defs = new Map<string, CommandDef>();
    let note: string | undefined = 'the elytra stays in the chests at home: I take it back first';
    const deps = {
      stop: () => 'the Nether for quartz: walking to the portal and through it',
      stopNote: () => note,
      behaviour: () => 'guarding r=16',
    } as unknown as PveCommandDeps;
    registerPveCommands({ register: (c: CommandDef) => defs.set(c.name, c) } as never, deps);
    const say = (): string[] => {
      const out: string[] = [];
      void defs.get('stop')!.run({ line: {} as never, sender: { kind: 'player', name: 'Steve', xuid: '' }, args: [], reply: (m: string) => out.push(m) });
      return out;
    };
    expect(say()[0]).toMatch(/; no chore or walk home for 5 min \(new work or !resume ends the wait\); the elytra stays in the chests at home: I take it back first$/);
    note = undefined;
    expect(say()[0]).toMatch(/\(new work or !resume ends the wait\)$/);
    // the reply's note is the return chore's (wired by name)
    expect(src('chat/commands-pve.ts')).toMatch(/find\('parked-return'\)\[0\];\s*return r instanceof ParkedReturn \? r\.note\(\) : undefined;/);
    const ledger = new OwedLedger();
    const h = new ParkedReturn({ ledger, processes: new ProcessManager(), overworld: () => true, homeIn: () => false, homeDistance: () => 39, walkHome: () => Promise.resolve(true), have: () => [], fetch: () => Promise.resolve(0), cancel: () => undefined });
    expect(h.note()).toBeUndefined();
    ledger.add([{ name: 'elytra', damage: 0 }]);
    expect(h.note()).toBe('the elytra stays in the chests at home: I take it back first');
  });
});

// ---- F4 -------------------------------------------------------------------------------------------------------------

describe('F4: the best bow across every home chest', () => {
  it('the kit\'s and `!get bow`\'s take walks to the chest with the best bow, not the nearest (before: the nearest chest\'s 133-use bow)', async () => {
    const bow = (left: number): ItemStack => ({ ...item('bow', 1), damage: 384 - left });
    // the scan ends by the chest at -8 (the nearest then): it holds bows of 133 and 90 uses; the one at 3 a bow of 300
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [bow(300)] }, '-8,0,0': { kind: 'chest', items: [bow(133), bow(90)] } }, inv: [] });
    await h.logistics.scan(never);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.bow).toBeGreaterThan(h.memory.get({ x: -8, y: 0, z: 0 })!.bow!);
    const opened = h.calls.length;
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('bow', ['bow']), want: 1, pick: bowPick(0, true) });
    expect(r).toMatchObject({ ok: true, taken: { bow: 1 }, chests: 1 });
    expect(h.calls.slice(opened).filter((c) => c.startsWith('open'))).toEqual(['open 3,0,0']);
    expect(h.inv.find((s) => s?.name === 'bow')?.damage).toBe(384 - 300);
    // the memory follows the take: the chest at 3 holds no bow now
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.bow).toBeUndefined();
  });
});

// ---- F6 -------------------------------------------------------------------------------------------------------------

describe('F6: the field junk line says what was done', () => {
  function rig() {
    const s = new FakeSource();
    const loop = Object.assign(new FakeLoop(), { waitTicks: (): Promise<void> => Promise.resolve() });
    const inv = new Inventory(() => null, () => 1n);
    const lines: string[] = [];
    const pve = new PveController({ source: s, world: { entities: new Map(), inventory: inv, self: { runtimeId: 1n, health: 20 } }, loop, skills: new FakeMover(), home: () => undefined, shelter: () => undefined, inactive: () => false, options: {}, log: { info: (m: string) => lines.push(m), warn: () => undefined, error: () => undefined, debug: () => undefined } } as never);
    return { inv, pve, lines };
  }

  it('a skeleton\'s bow joined into the bow kept: `joined 1 bow into the bow kept`, no `throwing it away` (RC21)', async () => {
    const { inv, pve, lines } = rig();
    inv.setItem(0, 16, { name: 'bow', count: 1, networkId: 1, metadata: 0, damage: 384 - 156 });
    const before = pve.junkSnapshot();
    inv.setItem(0, 17, { name: 'bow', count: 1, networkId: 1, metadata: 0, damage: 384 - 192 });
    pve.junkThrow = () => {
      inv.setItem(0, 17, null);
      inv.setItem(0, 16, { name: 'bow', count: 1, networkId: 1, metadata: 0, damage: 36 });
      return Promise.resolve({ dropped: [], joined: 1 });
    };
    await pve.throwPickedJunk(before);
    expect(lines.filter((l) => l.startsWith('pve: picked up junk'))).toEqual(['pve: picked up junk with the drops (1 bow): joined 1 bow into the bow kept']);
    pve.dispose();
  });

  it('the words of a throw: joined and thrown, thrown, kept with why', () => {
    expect(junkDone({ dropped: [{ name: 'bow', count: 1 }, { name: 'rotten_flesh', count: 2 }], joined: 1 })).toBe('joined 1 bow into the bow kept; threw away 1 bow, 2 rotten_flesh');
    expect(junkDone({ dropped: [{ name: 'bow', count: 2 }] })).toBe('threw away 2 bow');
    expect(junkDone({ dropped: [], reason: 'it came back after the last throw here' })).toBe('kept (it came back after the last throw here)');
  });
});

// ---- F7 -------------------------------------------------------------------------------------------------------------

describe('F7: spare plain bows as join stock, under a cap', () => {
  const b = (slot: number, left: number): JunkItem => ({ slot, name: 'bow', count: 1, damage: 384 - left });
  // the kit bow kept (bowGearSlots: `keep`), full; RC21's two spares with 301 and 102 uses
  const items = [b(0, 384), b(5, 301), b(6, 102)];
  const keep = new Set([0]);

  it('with 41 bows at home: the 301 one stored, the 102 one junk (before: both thrown away)', () => {
    const picks = junkOf(items, { bowGear: true, keep, stored: { bow: 41 } });
    expect(picks.map((p) => p.slot)).toEqual([6]);
    expect(junk.BOW_STOCK_SHARE).toBe(0.5);
    expect(junk.BOW_STOCK_CAP).toBe(48);
    // the unload stores it like loot
    const slots: UnloadSlot[] = items.map((i) => ({ slot: i.slot, name: 'bow', count: 1, damage: i.damage }));
    const chest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 20, contents: { bow: 41 }, room: {}, boxes: { empty: 0, full: 0 } };
    const p = planUnload(slots, [chest], { bowGear: true, keepGear: keep });
    expect(p.junk.map((j) => j.slot)).toEqual([6]);
    expect(p.moves.filter((m) => m.name === 'bow').map((m) => m.slot)).toEqual([5]);
  });

  it('the cap: at 48 bows at home every spare is junk; at 47 only the best one is kept', () => {
    expect(junkOf(items, { bowGear: true, keep, stored: { bow: 48 } }).map((p) => p.slot)).toEqual([5, 6]);
    const three = [...items, b(7, 250)];
    expect(junkOf(three, { bowGear: true, keep, stored: { bow: 47 } }).map((p) => p.slot)).toEqual([6, 7]);
  });

  it('a spare the kept bow takes in a join is joined, not stored; `mobBow` off: as before', () => {
    // (Track RF22, F6: a join only when it pays: beside a kept 156 the 301's join would lose 92 uses, so it is stock; the
    // 102 is joined whole. A worn kept bow takes both.)
    const used = [b(0, 156), b(5, 301), b(6, 102)];
    expect(junkOf(used, { bowGear: true, keep, stored: { bow: 41 } }).map((p) => p.slot)).toEqual([6]);
    const worn = [b(0, 20), b(5, 301), b(6, 102)];
    expect(junkOf(worn, { bowGear: true, keep, stored: { bow: 41 } }).map((p) => p.slot)).toEqual([5, 6]);
    expect(junkOf(items, { keep, stored: { bow: 41 } }).map((p) => p.slot)).toEqual([5, 6]);
  });

  it('a pickup: a 301-use bow on the ground is picked up for the stock, a 102-use one is left', () => {
    const carried = [b(0, 384)];
    const opts = { bowGear: true, keep, stored: { bow: 41 } };
    expect(junkPickup({ name: 'bow', count: 1, damage: 384 - 301 }, carried, opts)).toBe(false);
    expect(junkPickup({ name: 'bow', count: 1, damage: 384 - 102 }, carried, opts)).toBe(true);
  });
});

// ---- W --------------------------------------------------------------------------------------------------------------

describe('W: `!sleep status`', () => {
  it('says the count is the bot\'s own and never when phantoms come by it (before: `phantoms after 3`)', () => {
    const s = src('chat/commands-pve.ts');
    expect(s).not.toMatch(/phantoms after 3/);
    expect(s).toMatch(/night\(s\) in a row without sleep that I saw \(\$\{rules\.bool\('doInsomnia'\) === false \? 'this world has no phantoms' : PHANTOM_COUNT_WORDS\}\)/);
    expect(src('tasks/process/night.ts')).toMatch(/export const PHANTOM_COUNT_WORDS = 'phantoms come once the server counts 3, and it counts nights before my start too';/);
  });
});
