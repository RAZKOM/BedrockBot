// Track CT1: every home chore counts a hostile by the mend chore's rule (tasks/mend-threat.ts choreThreat). Realm check
// 22 found drowned penned in water under the home floor (3 to 6 blocks below, no way out) holding the repair chore off
// for good; Track RP1 moved the repair chore onto the rule. The elytra swap (ELYTRA_THREAT), rockets (ROCKETS_THREAT),
// milk (MILK_THREAT) and the kit's blocks (BLOCKS_THREAT) chores still took any hostile within 16. Now each one is wired
// with choreThreatOf(fightThreatDeps(...)): a penned hostile with no way does not hold it off, one with a way does and
// the chore says `not now: ...`; a walker whose way is not known yet holds the start and not a pass under way.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import type { PathVerdict } from '../../src/skills/combat/pathReach.ts';
import { bucketCounts, BUCKET, MILK, MILK_THREAT, type MilkStockInput } from '../../src/skills/food/milk.ts';
import { rocketCounts, type RocketStockInput, type Stock } from '../../src/skills/fly/rockets.ts';
import type { ElytraPiece, ElytraState } from '../../src/skills/supply/elytra.ts';
import { BLOCKS_THREAT } from '../../src/chat/commands-kit.ts';
import { StandingGoals } from '../../src/tasks/goals.ts';
// (a namespace import: the cases run, and fail one by one, on the base source too, which has choreThreat alone)
import * as rule from '../../src/tasks/mend-threat.ts';
import { ELYTRA_THREAT, ElytraController, type ElytraDeps } from '../../src/tasks/process/elytra.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { MilkController, type MilkDeps } from '../../src/tasks/process/milk.ts';
import { ROCKETS_THREAT, RocketsController, type RocketDeps } from '../../src/tasks/process/rockets.ts';
import { BlocksChore } from '../../src/tasks/shell-refill.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { loadedView } from '../../src/world/seen.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const ME: Vec3 = { x: 0.5, y: 64, z: 0.5 };
const HUSK = 34n;
const WAY = 'not now: a husk 9 blocks off with a way to me (9 path blocks)';

/**
 * The Realm's home: three drowned in water under the grass floor 3 to 6 blocks below (the floor between: no line; their
 * probes find no path), and a husk 9 blocks off on open ground whose probe says `husk` (a way of 9, still running, none).
 */
function home(r: number) {
  const floor = { boxes: [{}], top: 1, leaves: false };
  const grid = { stand: () => undefined, cls: (_x: number, y: number) => (y === 63 ? (floor as never) : undefined) };
  const ents = [mob(31n, 'minecraft:drowned', { x: 0.5, y: 60, z: 2.5 }), mob(32n, 'minecraft:drowned', { x: 2.5, y: 59, z: 3.5 }), mob(33n, 'minecraft:drowned', { x: -2.5, y: 61, z: 1.5 })];
  const entities = new Map<bigint, EntityInfo>(ents.map((e) => [e.runtimeId, e]));
  const mobs = new MobTracker(new FakeSource(), { entities: () => entities, selfRuntimeId: () => 0n, selfPos: () => ME });
  const st = { husk: 'absent' as 'absent' | 'way' | 'probing' | 'none' };
  const pathReach = {
    lookup: (e: EntityInfo): PathVerdict | 'pending' => (e.runtimeId !== HUSK ? { ok: false, reason: 'no path' } : st.husk === 'way' ? { ok: true, blocks: 9 } : st.husk === 'probing' ? 'pending' : { ok: false, reason: 'no path' }),
    peek: (): PathVerdict | undefined => undefined,
  };
  const husk = mob(HUSK, 'minecraft:husk', { x: 0.5, y: 64, z: -8.5 });
  const set = (h: typeof st.husk): void => {
    st.husk = h;
    if (h === 'absent') entities.delete(HUSK);
    else entities.set(HUSK, husk);
  };
  // the rule on the fight's tracker, the planner's grid and the guard's probes (chat/commands-*.ts: fightThreatDeps)
  const deps: rule.HoldThreatDeps = { entities: () => entities, mobs, world: { entities }, grid: () => grid, path: () => pathReach };
  const threat = () => rule.choreThreat(deps, ME, r);
  return { threat, set, wired: { entities, mobs, grid, pathReach } };
}

/** Each chore's look as its chore takes it (its own check interval passed between looks). */
interface Rig {
  look(): boolean;
  why(): string;
  status(): string;
  /** A pass under way: does the chore keep the body? */
  keeps(): boolean;
}

const pieceOf = (source: ElytraPiece['source'], left: number, slot?: number, o: Partial<ElytraPiece> = {}): ElytraPiece => ({ source, left, mending: false, ...(slot !== undefined ? { slot } : {}), ...o });

function elytraRig(threat: () => rule.ChoreThreatLine): Rig {
  let now = 5000;
  const values: Record<string, unknown> = { toolWearLimit: 10, elytraSpare: true, autoElytra: true, autoFly: true, flyMin: 200 };
  const state = (): ElytraState => ({ current: pieceOf('back', 120), spares: [pieceOf('box', 432, 20, { inBox: 0 })], home: 0, homeInReach: false });
  const no = (): never => {
    throw new Error('not in this test');
  };
  const d: ElytraDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => values[k]) as never },
    source: { state, wear: no, swap: no, fromBox: no, fromHome: no },
    position: () => ME,
    home: () => ME,
    isDay: () => true,
    threat,
    cancel: () => undefined,
    waitTicks: () => Promise.resolve(),
    now: () => now,
  };
  const c = new ElytraController(d);
  return {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    keeps: () => c.chore.wants(),
  };
}

function rocketsRig(threat: () => rule.ChoreThreatLine): Rig {
  let now = 5000;
  const none: Stock = { loose: 0, boxed: 0, home: 0 };
  const values: Record<string, unknown> = { fireworksKeep: 64, autoRockets: true, autoFly: true, fireworksMin: 16, flyMin: 200 };
  const input = (keep: number): RocketStockInput => ({ keep, rockets: rocketCounts(4, 0, 0), homeRockets: 0, paper: { ...none, home: 30 }, gunpowder: { ...none, home: 30 }, cane: none, atHome: true, table: false, recipe: true });
  const no = (): never => {
    throw new Error('not in this test');
  };
  const d: RocketDeps = {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => values[k]) as never },
    source: { input, counts: () => rocketCounts(4, 0, 0), fromBoxes: no, fromHome: no, craft: no, stow: no },
    position: () => ME,
    home: () => ME,
    isDay: () => true,
    threat,
    canFly: () => true,
    estimate: (dist) => Math.ceil(dist / 300),
    cancel: () => undefined,
    now: () => now,
  };
  const c = new RocketsController(d);
  return {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    keeps: () => c.chore.wants(),
  };
}

function milkRig(threat: () => rule.ChoreThreatLine): Rig {
  let now = 5000;
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = { name: MILK, count: 1 } as ItemStack;
  slots[30] = { name: BUCKET, count: 1 } as ItemStack;
  const base: MilkStockInput = { keep: 2, milk: 0, empty: 0, boxedMilk: 0, boxedEmpty: 0, homeMilk: 0, homeEmpty: 0, atHome: false, iron: 0, craft: true, table: false };
  const settings = new RuntimeSettings();
  settings.set('autoMilk', true);
  const cow = mob(1n, 'minecraft:cow', { x: 5.5, y: 64, z: 0.5 });
  const no = (): never => {
    throw new Error('not in this test');
  };
  const d: MilkDeps = {
    processes: new ProcessManager(),
    settings,
    milker: { targets: () => [cow], milk: no },
    source: { input: (keep) => ({ ...base, keep, ...bucketCounts(slots) }), fromBoxes: no, fromHome: no, craft: no },
    position: () => ME,
    view: loadedView(() => ME),
    home: () => ME,
    inventory: { slots },
    isDay: () => true,
    threat,
    cancel: () => undefined,
    now: () => now,
  };
  const c = new MilkController(d);
  return {
    look: () => {
      now += 1000;
      return c.chore.wants();
    },
    why: () => c.chore.lastWhy,
    status: () => c.statusLine(),
    keeps: () => c.chore.wants(),
  };
}

function blocksRig(threat: () => rule.ChoreThreatLine): Rig {
  let now = 5000;
  const processes = new ProcessManager();
  const chore = processes.add(
    new BlocksChore({
      enabled: () => true,
      short: () => 10,
      isDay: () => true,
      threat,
      busy: () => false,
      refill: () => new Promise(() => undefined),
      cancel: () => undefined,
      now: () => now,
    }),
  );
  // the blocks chore has no status of its own: `!goals` (and the panel's goal row) say it
  const goals = new StandingGoals({ task: {}, settings: (k) => k === 'shellBlocks', processes });
  return {
    look: () => {
      now += 2000;
      return chore.wants();
    },
    why: () => chore.lastWhy,
    status: () => goals.parts().find((p) => p.startsWith('shell '))!,
    keeps: () => chore.wants(),
  };
}

const CHORES: { name: string; file: string; r: number; rig: (t: () => rule.ChoreThreatLine) => Rig; wiring: RegExp }[] = [
  { name: 'the elytra swap chore', file: 'chat/commands-elytra.ts', r: ELYTRA_THREAT, rig: elytraRig, wiring: /const threat = choreThreatOf\(fightThreatDeps\(world, pve\), \(\) => mobility\.loop\.state\.pos, ELYTRA_THREAT\);/ },
  { name: 'the rockets chore', file: 'chat/commands-rockets.ts', r: ROCKETS_THREAT, rig: rocketsRig, wiring: /const threat = choreThreatOf\(fightThreatDeps\(world, pve\), \(\) => mobility\.loop\.state\.pos, ROCKETS_THREAT\);/ },
  { name: 'the milk chore', file: 'chat/commands-milk.ts', r: MILK_THREAT, rig: milkRig, wiring: /const threat = choreThreatOf\(fightThreatDeps\(world, pve\), \(\) => mobility\.loop\.state\.pos, MILK_THREAT\);/ },
  { name: 'the kit\'s blocks chore', file: 'chat/commands-kit.ts', r: BLOCKS_THREAT, rig: blocksRig, wiring: /const near = choreThreatOf\(fightThreatDeps\(world, pve\), \(\) => d\.position\(\) \?\? \{ x: 0, y: 0, z: 0 \}, BLOCKS_THREAT\);/ },
];

describe('Track CT1: every home chore uses the reachable-threat rule', () => {
  for (const ch of CHORES) {
    it(`${ch.name}: drowned penned under the floor do not hold it off, a husk with a way does and it says so; an unknown way holds the start, not a pass (before: any hostile within 16)`, () => {
      // the husk 9 off with a way to the bot holds it off, said in its status
      const w = home(ch.r);
      w.set('way');
      const held = ch.rig(w.threat);
      expect(held.look()).toBe(false);
      expect(held.why()).toBe(WAY);
      expect(held.status()).toContain(WAY);
      // still probing: no start, nothing new said; no path: it starts past the drowned
      w.set('probing');
      expect(held.look()).toBe(false);
      w.set('none');
      expect(held.look()).toBe(true);
      expect(held.why()).toBe('');
      // the drowned under the floor alone: it starts
      const d = home(ch.r);
      const free = ch.rig(d.threat);
      expect(free.look()).toBe(true);
      // under way: the husk's probe still running goes on; the husk with a way stops it
      d.set('probing');
      expect(free.keeps()).toBe(true);
      d.set('way');
      expect(free.keeps()).toBe(false);
      // the chat layer wires it so: the mend chore's rule, no longer any hostile within 16
      const s = src(ch.file);
      expect(s).toMatch(ch.wiring);
      expect(s).not.toMatch(/classify\(e\.type\) !== 'hostile'/);
    });
  }

  it('the milker ends a milking under way by the same rule: a walker whose way is not known yet does not end it', () => {
    const s = src('chat/commands-milk.ts');
    expect(s).toMatch(/return t && !t\.pending \? t\.why : undefined;/);
    expect(s).toMatch(/closeGates: \(pen, cancelled\) => closePenGates\(penMove, pen, cancelled\),\n {4}threat: cuts,/);
  });

  it('one helper for all six chores: the mend and repair chores take the same wiring and the same pass rule', () => {
    expect(src('chat/commands-mend.ts')).toMatch(/const threatDeps: HoldThreatDeps = fightThreatDeps\(world, pve\);/);
    expect(src('chat/commands-repair.ts')).toMatch(/threat: choreThreatOf\(threatDeps, \(\) => mobility\.loop\.state\.pos, REPAIR_THREAT\)/);
    for (const f of ['tasks/process/mend.ts', 'tasks/process/repair.ts', 'tasks/process/elytra.ts', 'tasks/process/rockets.ts', 'tasks/process/milk.ts', 'tasks/shell-refill.ts']) expect(src(f), f).toMatch(/!cutsPass\((this\.)?d\.threat\(\)\)|!cutsPass\(t\)/);
    // the wiring helper gives the rule its sources: the same verdicts as the rule on them
    const w = home(16);
    const { entities, mobs, grid, pathReach } = w.wired;
    const wired = rule.choreThreatOf(rule.fightThreatDeps({ entities }, { mobs, mover: { nav: { grid } }, pathReach }), () => ME, 16);
    expect(wired()).toBeUndefined();
    w.set('way');
    expect(wired()).toMatchObject({ why: 'a husk 9 blocks off with a way to me (9 path blocks)', pending: false });
    w.set('probing');
    expect(wired()).toMatchObject({ pending: true });
    // the rules: a plain line and a known way cut a pass, a probe still running does not
    const { choreStart, cutsPass, NOT_NOW } = rule;
    expect(cutsPass(undefined)).toBe(false);
    expect(cutsPass('a zombie 3 blocks off')).toBe(true);
    expect(cutsPass({ why: 'x', pending: false })).toBe(true);
    expect(cutsPass({ why: 'x', pending: true })).toBe(false);
    // the start: said once a state, kept while a probe runs, cleared with none
    expect(choreStart({ why: 'a husk', pending: false }, '')).toEqual({ start: false, why: `${NOT_NOW}a husk`, said: `${NOT_NOW}a husk` });
    expect(choreStart({ why: 'a zombie', pending: false }, `${NOT_NOW}a husk`)).toEqual({ start: false, why: `${NOT_NOW}a zombie` });
    expect(choreStart({ why: 'a husk', pending: true }, `${NOT_NOW}a husk`)).toEqual({ start: false, why: `${NOT_NOW}a husk` });
    expect(choreStart(undefined, `${NOT_NOW}a husk`)).toEqual({ start: true, why: '' });
    expect(choreStart(undefined, 'no home set')).toEqual({ start: true, why: 'no home set' });
  });
});
