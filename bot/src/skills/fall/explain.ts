// docs/dev/pathfinding.md "Long falls": why a goto that ended `unreachable` did not take a long fall.
// One more plan with the damage budget lifted (in-thread, at most EXPLAIN_MS / EXPLAIN_NODES: a courtesy,
// not a search the tick waits long for): when it finds the goal over a drop deeper than maxDrop, the note
// names the drop, its damage and why the live policy refused it (health and the margin, burning, a hostile
// near, health unknown, or long falls switched off). Not for a goal the blacklist refused (BotSkills).
import { findPath, type PathNode } from '../nav/astar.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { Navigator, NavGotoOptions } from '../nav/navigator.ts';
import type { FallGuard } from './clutch.ts';
import { fallPolicy, type FallPolicy } from './policy.ts';

/** Budget of the explaining plan. */
export const EXPLAIN_MS = 25;
export const EXPLAIN_NODES = 15_000;

const hp = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function explainFallRefusal(
  nav: Pick<Navigator, 'planOptions' | 'grid'>,
  guard: Pick<FallGuard, 'policy' | 'settings' | 'damageOf'>,
  start: { x: number; y: number; z: number; feet?: number; perch?: true } | undefined,
  goal: NavGoal,
  opts?: NavGotoOptions,
): string | undefined {
  const live = guard.policy();
  const st = guard.settings();
  const base: FallPolicy =
    live ??
    fallPolicy({ enabled: true, health: 20, healthKnown: true, absorption: 0, margin: st.fallMargin, epf: 0, burning: false, hostileDistance: Infinity, bucket: false, clutchOn: false, waterWorks: true, clutchMax: st.clutchMaxDrop })!;
  const loose: FallPolicy = { ...base, hpBudget: 1000, clutch: false };
  delete loose.blocked;
  delete loose.refused; // the drops the step-off check refused are what the note explains
  if (!start) return undefined;
  // a small in-thread budget (review: never block the main thread for long): the note is a courtesy
  // (from the perch the body is on, a fence's top, as the goto planned)
  const perch = start.perch && start.feet !== undefined ? { startFeet: start.feet } : {};
  const res = findPath(nav.grid, start, goal, { ...nav.planOptions(opts), falls: loose, maxMs: EXPLAIN_MS, maxNodes: EXPLAIN_NODES, ...perch });
  if (res.status !== 'found') return undefined;
  let worst: { h: number; dmg: number } | undefined;
  for (let i = 1; i < res.path.length; i++) {
    const a = res.path[i - 1]!;
    const b = res.path[i]!;
    const h = a.feet - b.feet;
    if (b.move !== 'drop' || h <= 3 + 1e-6) continue;
    const landing = nav.grid.cls(b.x, b.feet > b.y + 1e-6 ? b.y : b.y - 1, b.z)?.name;
    const dmg = guard.damageOf(h, landing);
    if (!worst || dmg > worst.dmg) worst = { h, dmg };
  }
  if (!worst) return undefined;
  const what = `the way down is a ${hp(+worst.h.toFixed(1))}-block drop (${hp(+worst.dmg.toFixed(1))} HP)`;
  if (!live) return `${what}; long falls are off (!set longFalls on)`;
  if (live.blocked) return `${what}, refused: ${live.blocked}`;
  if (worst.dmg > live.hpBudget) return `${what}, refused: it would leave ${hp(+(live.hpBudget + st.fallMargin - worst.dmg).toFixed(1))} HP, the margin is ${st.fallMargin}`;
  return undefined;
}

/** A found way is a way round when it is at least this many times the straight distance ... */
export const DETOUR_RATIO = 2;
/** ... and at least this many blocks longer. */
export const DETOUR_MIN_BLOCKS = 16;

/**
 * docs/dev/pathfinding.md "Why a walk took no fall": the line a goto logs once when its found way goes round to a goal
 * more than 3 blocks lower (DETOUR_RATIO, DETOUR_MIN_BLOCKS) with no drop deeper than 3 blocks in it: why no fall that
 * hurts shortened it. `live` the live policy (undefined: longFalls off), `level` the goto's (nav/digway.ts: below 2 only
 * the detourFallHp fall, FallPolicy.walkHp), `straight` the start node's distance to the goal. Undefined: no such way.
 */
export function fallDetourLine(live: FallPolicy | undefined, level: number, path: readonly Pick<PathNode, 'x' | 'z' | 'feet' | 'move'>[], straight: number): string | undefined {
  if (path.length < 2) return undefined;
  const down = path[0]!.feet - path.at(-1)!.feet;
  if (down <= 3 + 1e-6) return undefined;
  let blocks = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    if (b.move === 'drop' && a.feet - b.feet > 3 + 1e-6) return undefined; // a long fall is in it
    blocks += Math.hypot(b.x - a.x, b.feet - a.feet, b.z - a.z);
  }
  if (blocks < DETOUR_RATIO * straight || blocks - straight < DETOUR_MIN_BLOCKS) return undefined;
  const levelWhy = (p: FallPolicy): string =>
    level < 2 && !p.walkHp ? 'a fall that hurts is planned only where no other way is found (detourFallHp 0)' : `no fall within ${hp(level < 2 ? Math.min(p.walkHp ?? 0, p.hpBudget) : p.hpBudget)} HP shortens it`;
  const why = live ? (live.blocked ?? levelWhy(live)) : 'long falls are off (longFalls)';
  return `a way of ${blocks.toFixed(0)} blocks to a goal ${straight.toFixed(0)} away and ${down.toFixed(0)} down, with no fall that hurts: ${why}`;
}
