// Track LT1: helpers of the light-* e2e (docs/light.md) on bds-light (light-env.ts): the server's light levels
// (truth:light) and its natural spawns (truth:spawnlog), on top of the builder's harness (build-truth.ts).
import './light-env.ts';
import type { Vec3 } from '../../src/world/types.ts';
import type { BuildTruth} from './build-truth.ts';
import { buildCmd, truthLoaded } from './build-truth.ts';

export { LIGHT_CONTAINER } from './light-env.ts';

/** One natural spawn as truth:spawnlog logs it. */
export interface SpawnRow {
  typeId: string;
  monster: boolean;
  x: number;
  y: number;
  z: number;
  cell: Vec3;
  light: number | null;
  sky: number | null;
  below: string | null;
  tick: number;
  timeOfDay: number;
}

/** A box's light as truth:light reads it: index ((y - min.y) * size.z + (z - min.z)) * size.x + (x - min.x). */
export interface LightRead {
  from: Vec3;
  to: Vec3;
  size: Vec3;
  light: number[];
  sky: number[];
  timeOfDay: number;
}

/** A box's blocks with their states (truth:blockstates), as palette + runs in the same order. */
export interface StatesRead {
  from: Vec3;
  to: Vec3;
  size: Vec3;
  palette: { typeId: string; states: Record<string, string | number | boolean> }[];
  runs: [number, number][];
}

export const lightIndex = (r: Pick<LightRead, 'from' | 'size'>, c: Vec3): number => ((c.y - r.from.y) * r.size.z + (c.z - r.from.z)) * r.size.x + (c.x - r.from.x);

export class LightTruth {
  readonly truth: BuildTruth;
  constructor(truth: BuildTruth) {
    this.truth = truth;
  }

  /** The light of a box of at most 4096 cells. */
  light(min: Vec3, max: Vec3): Promise<LightRead> {
    return truthLoaded<LightRead>(this.truth, 'light', [min.x, min.y, min.z, max.x, max.y, max.z]);
  }

  /** The blocks of a box of at most 4096 cells with their states. */
  states(min: Vec3, max: Vec3): Promise<StatesRead> {
    return truthLoaded<StatesRead>(this.truth, 'blockstates', [min.x, min.y, min.z, max.x, max.y, max.z]);
  }

  /** Log natural spawns from now (in `box`; `monsters`: the monster family only). */
  spawnStart(box?: { min: Vec3; max: Vec3 }, monsters = false): Promise<unknown> {
    return this.truth.ok('spawnlog', ['start', ...(box ? [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z] : []), ...(monsters ? ['monsters'] : [])]);
  }
  /** The whole log, a page at a time (a truth reply is one chat line). */
  async spawnRead(): Promise<SpawnRow[]> {
    const out: SpawnRow[] = [];
    for (;;) {
      const r = await this.truth.ok<{ spawns: SpawnRow[]; count: number }>('spawnlog', ['read', out.length, 150], 20_000);
      out.push(...r.spawns);
      if (!r.spawns.length || out.length >= r.count) return out;
    }
  }
  /** Logging ends; the whole log. */
  async spawnStop(): Promise<SpawnRow[]> {
    await this.truth.ok('spawnlog', ['stop'], 20_000);
    return this.spawnRead();
  }
  /** One block with states (truth:setblock). */
  set(p: Vec3, block: string, states: Record<string, string | number | boolean> = {}): Promise<unknown> {
    return truthLoaded(this.truth, 'setblock', [p.x, p.y, p.z, block, ...Object.entries(states).map(([k, v]) => `${k}=${String(v)}`)]);
  }

  fill(min: Vec3, max: Vec3, block: string): Promise<unknown> {
    return truthLoaded(this.truth, 'fill', [min.x, min.y, min.z, max.x, max.y, max.z, block], 60_000);
  }
}

/** Console commands of the light server, one after another. */
export async function lightCmds(...cmds: string[][]): Promise<void> {
  for (const c of cmds) await buildCmd(...c);
}
