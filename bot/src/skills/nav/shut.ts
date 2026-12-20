// Track RF58 (Realm check 54): a start shut in. A walk whose every search was exhaustive from a standable start and found
// only a few places to stand never leaves where it stands: no target of a job is worth another try from there, and an
// unreachable mark made from there says nothing of any other cell (docs/dev/pathfinding.md "A start shut in").

/** The parts of a plan (navigator.ts PlanRecord, or a probe's PathResult) the rule reads. */
export interface ShutPlan {
  status: 'found' | 'partial' | 'none';
  /** the path's nodes (0: the start is not standable). */
  nodes: number;
  expanded: number;
  limited?: boolean;
  unknown?: boolean;
}

/**
 * Track RF58: at most this many places to stand reachable from the start (an exhaustive search's expanded nodes) is a
 * start shut in (a pit, a closed pocket, a room with no door): no walk from it reaches anything outside.
 */
export const SHUT_NODES = 32;

/**
 * Track RF58 (Realm check 54): the places the body can walk to from its start when a goto never left it because the
 * start is shut in: it walked no segment and every plan was an exhaustive `none` from a standable start (not cut by its
 * budget, no unloaded world touched) that expanded at most SHUT_NODES nodes. Undefined otherwise (no plan, a plan that
 * found or went part of the way, a search cut short, a big region: the goal alone is out of reach). On the Realm a
 * `!get oak_log 4` from a 1x1 pocket 3 deep searched for the same oak 82 times in 226 s, each search `no path
 * (exhaustive search, 1 node expanded): no move from the start`, and ended `no oak trees within 48 blocks`.
 */
export function shutNodes(plans: readonly ShutPlan[], segments: number): number | undefined {
  if (segments > 0 || plans.length === 0) return undefined;
  let most = 0;
  for (const p of plans) {
    if (p.status !== 'none' || p.limited || p.unknown || p.nodes < 1 || p.expanded > SHUT_NODES) return undefined;
    most = Math.max(most, p.expanded);
  }
  return Math.max(1, most);
}

/**
 * Track RF58: a start shut in, in words (a job's end line, `!chests scan`): `I am shut in at 20216 91 -488: no way out
 * without digging` (and the places to stand when more than one).
 */
export function shutWords(at: { x: number; y: number; z: number }, places: number): string {
  return `I am shut in at ${Math.floor(at.x)} ${Math.floor(at.y)} ${Math.floor(at.z)}: no way out without digging${places > 1 ? ` (${places} places to stand)` : ''}`;
}
