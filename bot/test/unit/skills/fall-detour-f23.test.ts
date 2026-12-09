// Track F23 (the Realm, 2026-12-07): at the map-art site four gotos walked 80 blocks round a 5-block drop at 19.8 HP with
// longFalls on and fallMargin 8. The guess was a hostile within 16 (fall/policy.ts FALL_HOSTILE_RADIUS); the log says
// otherwise: each goto's first plan (`plan (start, worker) found, 69 nodes, 78.8 blocks`) was the plain walk, and a fall
// that hurts is planned only where that walk finds no way (nav/digway.ts levels: 0 and 1 take harmless landings only).
//   - the cause, with no hostile anywhere: the level-0 planner walks round; the full policy (level 2) drops
//   - `detourFallHp` (default 0, the rule before; 2 since Track F24): HP one fall may cost while a walk round it exists
//   - the goto says once why no fall shortened its way round (fall/explain.ts fallDetourLine)
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/log.ts';
import { BotSkills } from '../../../src/skills/index.ts';
import { SETTING_DEFS } from '../../../src/config/settings.ts';
import { DEFAULT_FALL_SETTINGS } from '../../../src/skills/fall/clutch.ts';
import { fallDamage } from '../../../src/skills/fall/damage.ts';
import { fallDetourLine } from '../../../src/skills/fall/explain.ts';
import { fallPolicy, type FallPolicy, type FallPolicyInputs } from '../../../src/skills/fall/policy.ts';
import { harmlessFalls } from '../../../src/skills/nav/digway.ts';
import { NavGrid, findPath, type PathResult } from '../../../src/skills/nav/index.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { fakeWorld, harness } from './fakes.ts';
import { flatGen, type GenWorld } from './genworld.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const live = (o: Partial<FallPolicyInputs> = {}): FallPolicyInputs => ({ enabled: true, health: 19.8, healthKnown: true, absorption: 0, margin: 8, epf: 0, burning: false, hostileDistance: Infinity, bucket: false, clutchOn: true, waterWorks: true, clutchMax: 40, ...o });
const policy = (o: Partial<FallPolicyInputs> = {}): FallPolicy => fallPolicy(live(o))!;

/**
 * A strip 31 long and 5 wide, 5 blocks over the flat ground (feet -55 on it, -60 below), every edge a 5-block cliff; the
 * only way down without a fall is a staircase at its east end (x 31..34). The start is near the west end, the goal on the
 * ground 4 blocks off the west edge: the walk round is about 70 blocks, the drop 5 blocks (2 HP).
 */
function ledge(): GenWorld {
  const g = flatGen({ x: -32, y: -64, z: -32 }, { x: 96, y: 40, z: 64 });
  g.fill({ x: 0, y: -60, z: 0 }, { x: 30, y: -56, z: 4 }, 'stone');
  for (let i = 0; i < 4; i++) g.fill({ x: 31 + i, y: -60, z: 2 }, { x: 31 + i, y: -57 - i, z: 2 }, 'stone');
  return g;
}
const START: Vec3 = { x: 2, y: -55, z: 2 };
const GOAL = { type: 'block' as const, p: { x: -3, y: -60, z: 2 } };
const longDrop = (r: PathResult) => r.path.find((n, i) => i > 0 && n.move === 'drop' && r.path[i - 1]!.feet - n.feet > 3);
const blocks = (r: PathResult): number => r.path.reduce((s, n, i) => (i ? s + Math.hypot(n.x - r.path[i - 1]!.x, n.feet - r.path[i - 1]!.feet, n.z - r.path[i - 1]!.z) : 0), 0);

describe('the cause: a fall that hurts is planned only where the plain walk finds no way', () => {
  it('no hostile near, 19.8 HP, margin 8: the policy gives 11.8 HP, the 5-block drop costs 2, yet the plain walk goes round', () => {
    const p = policy();
    expect(p.blocked).toBeUndefined();
    expect(p.hpBudget).toBeCloseTo(11.8, 6);
    expect(fallDamage(5)).toBe(2);
    const g = ledge();
    // level 0 (nav/digway.ts harmlessFalls): about 70 blocks round, no long drop
    const walk = findPath(new NavGrid(g), START, GOAL, { falls: harmlessFalls(p) });
    expect(walk.status).toBe('found');
    expect(longDrop(walk)).toBeUndefined();
    expect(blocks(walk)).toBeGreaterThan(60);
    // level 2 (the full policy, only planned when level 0 finds nothing): the drop
    const drop = findPath(new NavGrid(g), START, GOAL, { falls: p });
    expect(longDrop(drop)).toBeDefined();
    expect(blocks(drop)).toBeLessThan(15);
  });

  it('a hostile within 16 only caps the fall (hostileFallHp 2, the live setting) and blocks it with hostileFallHp 0', () => {
    expect(policy({ hostileDistance: 9, hostileFallHp: 2 })).toMatchObject({ hpBudget: 2, hostileCap: 2 });
    expect(policy({ hostileDistance: 9 }).blocked).toBe('a hostile 9 blocks away');
  });
});

describe('detourFallHp: a fall that saves a walk round', () => {
  it('2 by default since Track F24 (the Realm: 9 of 9 such falls, 0.4 HP each); 0 turns it off and level 0 walks round as before', () => {
    expect(DEFAULT_FALL_SETTINGS.detourFallHp).toBe(2);
    expect(SETTING_DEFS.detourFallHp.default).toBe(2);
    expect(policy().walkHp).toBeUndefined(); // (the policy's own input absent: none)
    expect(policy({ detourFallHp: 0 }).walkHp).toBeUndefined();
  });

  it('detourFallHp 2: level 0 takes the 2 HP drop instead of 70 blocks round', () => {
    const p = policy({ detourFallHp: 2 });
    expect(p.walkHp).toBe(2);
    expect(harmlessFalls(p).hpBudget).toBe(2);
    const r = findPath(new NavGrid(ledge()), START, GOAL, { falls: harmlessFalls(p) });
    expect(r.status).toBe('found');
    expect(longDrop(r)).toBeDefined();
    expect(blocks(r)).toBeLessThan(15);
  });

  it('detourFallHp 1: the 2 HP drop is over it: round', () => {
    const r = findPath(new NavGrid(ledge()), START, GOAL, { falls: harmlessFalls(policy({ detourFallHp: 1 })) });
    expect(longDrop(r)).toBeUndefined();
  });

  it('within the budget and the hostile rule: none when blocked, the hostile cap when one is near, none under the margin', () => {
    expect(policy({ detourFallHp: 4, hostileDistance: 9 }).walkHp).toBeUndefined(); // hostileFallHp 0: blocked
    expect(policy({ detourFallHp: 4, hostileDistance: 9, hostileFallHp: 2 }).walkHp).toBe(2);
    expect(policy({ detourFallHp: 4, health: 9.5 }).walkHp).toBe(1.5); // 9.5 - 8
    expect(policy({ detourFallHp: 4, health: 7 }).walkHp).toBeUndefined();
    expect(policy({ detourFallHp: 4, burning: true }).walkHp).toBeUndefined();
  });
});

describe('why no fall shortened a way round: one line a goto', () => {
  const g = ledge();
  const walk = findPath(new NavGrid(g), START, GOAL, { falls: harmlessFalls(policy()) });
  const straight = Math.hypot(START.x - GOAL.p.x, START.y - GOAL.p.y, START.z - GOAL.p.z);

  it('names the rule: the levels, a hostile, the health, longFalls off', () => {
    expect(fallDetourLine(policy(), 0, walk.path, straight)).toMatch(/^a way of \d+ blocks to a goal 7 away and 5 down, with no fall that hurts: a fall that hurts is planned only where no other way is found \(detourFallHp 0\)$/);
    expect(fallDetourLine(policy({ hostileDistance: 6 }), 0, walk.path, straight)).toMatch(/: a hostile 6 blocks away$/);
    expect(fallDetourLine(policy({ health: 8 }), 0, walk.path, straight)).toMatch(/: health 8 with margin 8$/);
    expect(fallDetourLine(undefined, 0, walk.path, straight)).toMatch(/: long falls are off \(longFalls\)$/);
    expect(fallDetourLine(policy({ detourFallHp: 1 }), 0, walk.path, straight)).toMatch(/: no fall within 1 HP shortens it$/);
  });

  it('nothing for a way with the drop in it, a goal not below, or a way that is no way round', () => {
    const drop = findPath(new NavGrid(g), START, GOAL, { falls: policy() });
    expect(fallDetourLine(policy(), 2, drop.path, straight)).toBeUndefined();
    const flat = findPath(new NavGrid(g), START, { type: 'block', p: { x: 28, y: -55, z: 2 } }, { falls: harmlessFalls(policy()) });
    expect(fallDetourLine(policy(), 0, flat.path, 26)).toBeUndefined();
    expect(fallDetourLine(policy(), 0, walk.path, blocks(walk))).toBeUndefined();
  });

  it('closed loop: the goto walks round and logs the line once; with detourFallHp 2 it drops and arrives in a fraction of the time', async () => {
    const run = async (detourFallHp: number): Promise<{ res: unknown; ticks: number; lines: string[]; minFeet: number }> => {
      const lines: string[] = [];
      const logger: Logger = { debug() {}, info: (m: string) => lines.push(m), warn() {}, error() {} };
      const h = harness(START);
      const world = { ...fakeWorld(ledge()), self: { health: 19.8, food: 20, healthKnown: true } };
      const skills = new BotSkills({ loop: h.loop, world, logger });
      skills.falls.settings = () => ({ ...DEFAULT_FALL_SETTINGS, detourFallHp });
      h.conn.tick(3);
      let res: unknown;
      void skills.goto(GOAL).then((r) => (res = r));
      let ticks = 0;
      let minFeet = Infinity;
      for (; ticks < 1500 && res === undefined; ticks++) {
        h.conn.tick();
        await flush();
        minFeet = Math.min(minFeet, h.loop.state.pos.y);
      }
      skills.dispose();
      return { res, ticks, lines: lines.filter((l) => l.includes('no fall that hurts:')), minFeet };
    };
    const before = await run(0);
    expect(before.res).toEqual({ ok: true });
    expect(before.lines).toHaveLength(1);
    expect(before.lines[0]).toMatch(/^goto: a way of \d+ blocks to a goal \d+ away and 5 down, with no fall that hurts: a fall that hurts is planned only where no other way is found \(detourFallHp 0\)$/);
    const after = await run(2);
    expect(after.res).toEqual({ ok: true });
    expect(after.lines).toHaveLength(0);
    expect(after.ticks).toBeLessThan(before.ticks / 3);
    console.log(`F23 ledge: detourFallHp 0 walked round in ${before.ticks} ticks; detourFallHp 2 dropped in ${after.ticks} ticks`);
  });
});
