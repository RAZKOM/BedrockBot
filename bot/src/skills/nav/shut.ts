// Track RF58 (Realm check 54): a start shut in. A walk whose every search was exhaustive from a standable start and found
// no way out of the places it reaches (Track RF60: whatever their number) never leaves where it stands: no target of a job is worth another try from there, and an
// unreachable mark made from there says nothing of any other cell (docs/dev/pathfinding.md "A start shut in").

/** The parts of a plan (navigator.ts PlanRecord, or a probe's PathResult) the rule reads. */
export interface ShutPlan {
  status: 'found' | 'partial' | 'none';
  /** the path's nodes (0: the start is not standable). */
  nodes: number;
  expanded: number;
  limited?: boolean;
  unknown?: boolean;
  /** Track RF60: the search left nodes past its cost or range bound unexpanded (astar PathResult.bounded). */
  bounded?: boolean;
}

/**
 * Track RF58, Track RF60 (Realm check 56): a start is shut in by its region, not by the region's size: an exhaustive
 * search (no node or time budget hit, no unloaded cell touched, no node left past a cost or range bound) that found no
 * way has walked every place to stand the start reaches, and none of them leads out. RF58 also asked for at most 32 such
 * places, and on the Realm a closed 7x7x2 room (49 places) was not shut in: `!get glass 2` fell to `!mine sand`, `!chests
 * scan` walked to all 19 containers. SHUT_NODES now only bounds the cost of believing it (a few thousand places: a
 * search that large ends at its own budget as a rule); past it the walk says `no way out found within N places to stand`
 * (shutOver) and is not judged shut in.
 */
export const SHUT_NODES = 4096;

/** Track RF60: the verdict of the plans of a goto that never left its start (see shutNodes). */
export type ShutVerdict = { shut: number } | { over: number } | undefined;

/**
 * Track RF60: shut in (`shut`: the places to stand), an exhaustive region past SHUT_NODES (`over`: its places), or
 * undefined (it walked, no plan, a plan that found or went part of the way, a search cut short or touching unloaded world,
 * no exhaustive plan at all). A plan bounded by its cost or range is neither proof nor refutation: another plan of the
 * same walk without a bound decides (the plain search a near walk escalates to).
 */
export function shutVerdict(plans: readonly ShutPlan[], segments: number): ShutVerdict {
  if (segments > 0 || plans.length === 0) return undefined;
  let most = 0;
  let proof = false;
  for (const p of plans) {
    if (p.status !== 'none' || p.limited || p.unknown || p.nodes < 1) return undefined;
    if (p.bounded) continue;
    proof = true;
    most = Math.max(most, p.expanded);
  }
  if (!proof) return undefined;
  return most > SHUT_NODES ? { over: most } : { shut: Math.max(1, most) };
}

/**
 * Track RF58 (Realm check 54): the places the body can walk to from its start when a goto never left it because the
 * start is shut in: it walked no segment and every plan was an exhaustive `none` from a standable start (shutVerdict).
 * Undefined otherwise. On the Realm a `!get oak_log 4` from a 1x1 pocket 3 deep searched for the same oak 82 times in
 * 226 s, each search `no path (exhaustive search, 1 node expanded): no move from the start`, and ended `no oak trees
 * within 48 blocks`.
 */
export function shutNodes(plans: readonly ShutPlan[], segments: number): number | undefined {
  const v = shutVerdict(plans, segments);
  return v && 'shut' in v ? v.shut : undefined;
}

/** Track RF60: an exhaustive region past SHUT_NODES, in words (logged, not judged shut in). */
export function shutOver(places: number): string {
  return `no way out found within ${places} places to stand (more than ${SHUT_NODES}: not judged shut in)`;
}

/**
 * Track RF58: a start shut in, in words (a job's end line, `!chests scan`): `I am shut in at 20216 91 -488: no way out
 * without digging` (and the places to stand when more than one).
 */
export function shutWords(at: { x: number; y: number; z: number }, places: number, door?: string): string {
  // (Track RF61: a start an iron door shuts in says the door, SkillResult `shutDoor`: `I am shut in at x y z: the iron
  // door at x y z opens only from the other side`)
  return `I am shut in at ${Math.floor(at.x)} ${Math.floor(at.y)} ${Math.floor(at.z)}: ${door ?? 'no way out without digging'}${places > 1 ? ` (${places} places to stand)` : ''}`;
}
