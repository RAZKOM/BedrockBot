// Track RF59 (Realm check 55): a container that is part of a machine is never a deposit's choice (docs/home.md "A machine's
// chest", docs/dev/home.md). On the Realm the farm's end stash chose 340 66 -45, the output chest of the owner's hopper
// smelter (the hopper at 340 66 -44 points into it), and an earlier run's mid-run deposit had stored 121 carrots there;
// the home unload had no such rule either. One rule for every chest the bot picks by itself to put things in: the farm
// (its chest, the end stash), the home unload (its targets, the spares, the sort, the room a take makes) and a build's
// park. A container the owner names (`!put ... in x y z`, `!farm ... x y z`, `stashChest`, `!gather N x y z`) is used
// as named.
import type { BlockInfo, EntityInfo, Vec3 } from '../../world/types.ts';
import { cookerMachine } from '../food/finder.ts';
import { chestNeighbours, chestPairOf } from '../home/discovery.ts';

/** What the rule reads: the blocks, and where they are known the entities (a hopper minecart) and block entities (a double chest's pair). */
export interface MachineView {
  blockAt(p: Vec3): BlockInfo | undefined;
  readonly entities?: ReadonlyMap<bigint, Pick<EntityInfo, 'type' | 'pos'>>;
  blockEntityAt?(p: Vec3): Record<string, unknown> | undefined;
}

/**
 * Why the container at `p` is part of a machine, or undefined: the rule cooker.ts keeps cookers by (Track SB2
 * `cookerMachine`: a hopper over it or under it, a hopper beside it pointing into it, redstone touching it, a hopper
 * minecart within 2) read at the container and, for a double chest, at its other half (the block entity's pair, else
 * the chests of its kind beside it): a chest a hopper feeds, or one a hopper empties into a cooker or anywhere else.
 * A cell not loaded says nothing.
 */
export function chestMachine(view: MachineView, p: Vec3): string | undefined {
  const at = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
  const kind = view.blockAt(at)?.name ?? '';
  const blockAt = (q: Vec3): BlockInfo | undefined => view.blockAt(q);
  const pair = chestPairOf(view.blockEntityAt && ((q) => view.blockEntityAt!(q)), blockAt, at, kind);
  const halves = pair ? [pair] : chestNeighbours(blockAt, at, kind);
  const own = cookerMachine(view, at);
  if (own) return own;
  for (const h of halves) {
    const why = cookerMachine(view, h);
    if (why) return `${why} (at its other half ${h.x} ${h.y} ${h.z})`;
  }
  return undefined;
}

/** `part of a machine: a hopper beside it pointing into it`: the words the skip lines use. */
export function machineWords(why: string): string {
  return `part of a machine: ${why}`;
}
