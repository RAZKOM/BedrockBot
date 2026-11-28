// Track B14 (decision 0140, docs/build.md "Water"): the build's empty buckets filled at the nearest still water of the
// world, for the pours before a source of the build comes back (water.ts comesBack): the pools the farm's water search
// sees round the bot (skills/farm/water.ts: still surface sources of the loaded blocks, and with a world cache the
// columns it remembers with water on top), nearest first; the walk there, the empty bucket on a source in reach for
// every empty bucket carried, and the walk back to where the bot stood.
import type { Vec3 } from '../../world/types.ts';
import { surfaceSource, waterPools, WATER_POOLS, WATER_SEEN, type WaterLookDeps } from '../farm/water.ts';
import type { NavGoal } from '../nav/goals.ts';
import { closestDistance, DEFAULT_CLICK_REACH } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { EYE_HEIGHT } from '../dig/look.ts';

export interface BucketDeps extends WaterLookDeps {
  /** Feet position. */
  position(): Vec3 | undefined;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  /** Use `item` on the block at `p` (skills/farm/click.ts ItemClicker.useOn). */
  useOn(p: Vec3, item: string): Promise<SkillResult>;
  count(item: string): number;
  waitTicks(n: number): Promise<void>;
  log?: { info(m: string): void };
}

/** Sources tried at one pool for one bucket. */
const TAKES = 3;

/**
 * Fill the empty buckets carried at the nearest water and come back: true with a full bucket carried, else why not
 * (`no still water seen within N`, `water at x y z not reached`).
 */
export async function fillAtWorldWater(d: BucketDeps, cancelled: () => boolean, skip: (p: Vec3) => boolean = () => false): Promise<true | string> {
  const from = d.position();
  if (!from) return 'no position';
  const eyeOf = (f: Vec3): Vec3 => ({ x: f.x, y: f.y + EYE_HEIGHT, z: f.z });
  const cell = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  // (never the build's own water: `skip`; a single source of it taken back would be a cell undone)
  const pools = waterPools(d, cell, eyeOf(from), WATER_SEEN, skip);
  if (pools.length === 0) return `no still water seen within ${WATER_SEEN} blocks`;
  let why = '';
  for (const pool of pools.slice(0, WATER_POOLS)) {
    const here = d.position() ?? from;
    const far = Math.hypot(pool.at.x + 0.5 - here.x, pool.at.z + 0.5 - here.z);
    const g = await d.goto({ type: 'near', p: { x: pool.at.x + 0.5, y: pool.at.y, z: pool.at.z + 0.5 }, r: 3 }, { timeoutTicks: Math.max(300, Math.ceil(far * 30)) });
    if (cancelled()) return 'interrupted';
    const me = d.position();
    if (!me) return 'no position';
    const still = surfaceSource((p) => d.blockAt(p));
    const reach = (p: Vec3): boolean => closestDistance(eyeOf(d.position() ?? me), p) <= DEFAULT_CLICK_REACH - 0.5;
    const near = d.find(still, { origin: eyeOf(me), radius: DEFAULT_CLICK_REACH + 1, max: 16 }).filter((p) => reach(p) && !skip(p));
    if (near.length === 0) {
      why = `water at ${pool.at.x} ${pool.at.y} ${pool.at.z} not reached (${g.ok ? 'no still source in reach' : (g.reason ?? 'failed')})`;
      d.log?.info(`build: ${why}`);
      continue;
    }
    let tries = 0;
    for (const s of near) {
      if (d.count('bucket') === 0 || tries >= TAKES * Math.max(1, d.count('bucket'))) break;
      tries++;
      await d.useOn(s, 'bucket');
      if (cancelled()) return 'interrupted';
      await d.waitTicks(4);
    }
    if (d.count('water_bucket') > 0) {
      d.log?.info(`build: ${d.count('water_bucket')} bucket${d.count('water_bucket') === 1 ? '' : 's'} filled at ${pool.at.x} ${pool.at.y} ${pool.at.z} (${Math.round(far)} blocks off)`);
      break;
    }
    why = `water at ${pool.at.x} ${pool.at.y} ${pool.at.z}: the bucket took none`;
  }
  // back to where the bot stood (the step's own stand search takes it from there)
  const back = d.position() ?? from;
  const dist = Math.hypot(from.x - back.x, from.z - back.z);
  if (dist > 2) {
    await d.goto({ type: 'near', p: { x: from.x, y: from.y, z: from.z }, r: 2 }, { timeoutTicks: Math.max(300, Math.ceil(dist * 30)) });
    if (cancelled()) return 'interrupted';
  }
  return d.count('water_bucket') > 0 ? true : why || 'no water got';
}
