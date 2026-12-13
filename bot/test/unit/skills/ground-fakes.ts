// Track M16: a grid of ground by height (a hillside, steps, a ledge) for the dodge's tests. Every column is solid up to
// its height (the feet stand at `top(x, z)`); a column with no ground (`top` undefined) has none down to the scan's end.
import type { GridLike } from '../../../src/skills/combat/targeting.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';

const SOLID = { name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]], top: 1, floor: true, leaves: false } as unknown as TerrainClass;
const AIR = { name: 'air', boxes: [], top: 0, floor: false, leaves: false } as unknown as TerrainClass;

export class HeightGrid implements GridLike {
  readonly top: (x: number, z: number) => number | undefined;
  constructor(top: (x: number, z: number) => number | undefined) {
    this.top = top;
  }
  cls(x: number, y: number, z: number): TerrainClass | undefined {
    const t = this.top(x, z);
    return t !== undefined && y < t ? SOLID : AIR;
  }
  stand(x: number, y: number, z: number): number {
    const t = this.top(x, z);
    return t === y ? y : NaN;
  }
}
