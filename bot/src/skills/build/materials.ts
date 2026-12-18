// Materials (wave 9, Track AL; docs/build.md "Materials"): the blocks a plan places, against the
// inventory. The survival keeper's throwaway reserve (`throwawayMin` throwaway blocks: cobblestone,
// dirt, cobbled_deepslate, netherrack) is never used by a build: a throwaway kind is available to the
// build only beyond what the reserve needs after the other throwaway kinds are counted. Scaffold
// blocks are throwaway blocks too; they are picked up again, so the reserve may lend them.
// Track BJ (decision 0052): what the carried shulker boxes hold counts too (`boxed`, the task's Supply); the
// runner takes it out of a box when the loose blocks run out.
import { THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import type { Plan } from './plan.ts';

export interface InventoryCounts {
  count(name: string): number;
}

export interface MaterialLine {
  item: string;
  need: number;
  /** Usable for the build (the reserve taken off; Track BJ: with what the carried boxes hold). */
  have: number;
  missing: number;
  /** Track BJ: of `have`, inside the carried shulker boxes. */
  boxed?: number;
}

export interface Materials {
  lines: MaterialLine[];
  /** Throwaway blocks short of the reserve after the build (needs any throwaway kind). */
  reserveShort: number;
  /** Throwaway blocks short of the scaffold peak (after the build and with the reserve lent). */
  scaffoldShort: number;
  ok: boolean;
}

export interface ReserveOptions {
  throwawayMin: number;
  throwaway?: readonly string[];
}

/**
 * Track B29 (decision 0167 addendum 4): the reserve held by the throwaway kinds not in `off` (the kinds the build is
 * short of: what is carried of them is the build's own, so the reserve keeps none of it); `r` itself with none off.
 */
export function reserveWithout(r: ReserveOptions, off: readonly string[] | undefined): ReserveOptions {
  if (!off?.length) return r;
  const kinds = r.throwaway ?? THROWAWAY_BLOCKS;
  const keep = kinds.filter((k) => !off.includes(k));
  return keep.length === kinds.length ? r : { ...r, throwaway: keep };
}

/** Of `item`, how many the build may use (the throwaway reserve kept). */
export function usable(inv: InventoryCounts, item: string, r: ReserveOptions): number {
  const kinds = r.throwaway ?? THROWAWAY_BLOCKS;
  // (Track B14: a full bucket is an empty one the build has filled: both pour its water)
  const have = inv.count(item) + (item === 'bucket' ? inv.count('water_bucket') : 0);
  if (!kinds.includes(item)) return have;
  const others = kinds.filter((k) => k !== item).reduce((n, k) => n + inv.count(k), 0);
  return Math.max(0, have - Math.max(0, r.throwawayMin - others));
}

/**
 * Track B14 (decision 0140): the item names of `materials` that count only while they are carried loose: an item named
 * with its metadata (`banner/15`: the banner item, whose colour no chest or box count keeps) and the buckets of a
 * build with water (a full one is another item). A fetch round never parks them or makes room of them.
 */
export function looseOnlyItems(materials: Readonly<Record<string, number>>): string[] {
  const out = new Set<string>();
  for (const [k, n] of Object.entries(materials)) {
    const at = k.lastIndexOf('/');
    if (n > 0 && at > 0) out.add(k.slice(0, at));
  }
  if ((materials.bucket ?? 0) > 0) for (const b of ['bucket', 'water_bucket']) out.add(b);
  return [...out];
}

/**
 * Track B28 (decision 0169 addendum): the gear of a build that exists (running, paused, stopped or resumable), carried
 * loose like the items above: the water bucket of the water descent off a column or a walkway (descent.ts), and an
 * empty one to fill. The unload never stores them and a round never parks them (a live map art's `!get` unloaded the
 * bucket at home and the build dug every kept column down the long way for 9 hours).
 */
export const BUILD_GEAR: readonly string[] = ['water_bucket', 'bucket'];

/**
 * Track B28 (decision 0169 addendum): what a round brings of the build's bucket when the build comes down by water
 * (`wants`) and carries no water bucket: a full one from the home chests, else an empty one from there to fill when
 * none is carried; nothing when home has neither (the columns are dug down as before, no stop).
 */
export function bucketGear(o: { wants: boolean; carried: (item: string) => number; home: (item: string) => number }): Map<string, number> {
  const out = new Map<string, number>();
  if (!o.wants || o.carried('water_bucket') > 0) return out;
  if (o.home('water_bucket') > 0) out.set('water_bucket', 1);
  else if (o.carried('bucket') <= 0 && o.home('bucket') > 0) out.set('bucket', 1);
  return out;
}

/**
 * The bill of a plan's materials against the inventory and the boxes. Track B29 (decision 0167 addendum 4): `off`, the
 * throwaway kinds the build is short of (BuildJob.scaffoldKinds): their blocks are no scaffold, so the scaffold short
 * does not count them.
 */
export function materialsOf(plan: Pick<Plan, 'materials' | 'scaffoldPeak'>, inv: InventoryCounts, r: ReserveOptions, boxed?: (item: string) => number, off?: readonly string[]): Materials {
  const kinds = r.throwaway ?? THROWAWAY_BLOCKS;
  const lines = Object.entries(plan.materials)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([item, need]) => {
      const inBoxes = boxed?.(item) ?? 0;
      const have = usable(inv, item, r) + inBoxes;
      return { item, need, have, missing: Math.max(0, need - have), ...(inBoxes > 0 ? { boxed: inBoxes } : {}) };
    });
  const throwawayAfter = kinds.reduce((n, k) => n + inv.count(k) + (boxed?.(k) ?? 0), 0) - lines.filter((l) => kinds.includes(l.item)).reduce((n, l) => n + Math.min(l.need, l.have), 0);
  const reserveShort = Math.max(0, r.throwawayMin - throwawayAfter);
  const offAfter = (off ?? []).filter((k) => kinds.includes(k)).reduce((n, k) => {
    const l = lines.find((x) => x.item === k);
    return n + inv.count(k) + (boxed?.(k) ?? 0) - (l ? Math.min(l.need, l.have) : 0);
  }, 0);
  const scaffoldShort = Math.max(0, plan.scaffoldPeak - Math.max(0, throwawayAfter - Math.max(0, offAfter)));
  return { lines, reserveShort, scaffoldShort, ok: lines.every((l) => l.missing === 0) && scaffoldShort === 0 };
}

/**
 * `materials for fill 5x3x5 cobblestone: 75 cobblestone; need 75 more cobblestone` /
 * `...: have everything` (+ the scaffold and reserve notes).
 */
export function materialsLine(label: string, m: Materials, scaffolds = 0): string {
  const want = m.lines.map((l) => `${l.need} ${l.item}`).join(', ') || 'nothing';
  const missing = m.lines.filter((l) => l.missing > 0).map((l) => `${l.missing} more ${l.item}`);
  if (m.scaffoldShort) missing.push(`${m.scaffoldShort} more throwaway blocks for scaffolding`);
  const notes = materialsNotes(m, scaffolds);
  return `materials for ${label}: ${want}; ${missing.length ? `need ${missing.join(', ')}` : 'have everything'}${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

/** The materials line's notes: the scaffold blocks, the reserve short, what comes out of the carried boxes. */
export function materialsNotes(m: Materials, scaffolds = 0): string[] {
  const notes: string[] = [];
  if (scaffolds) notes.push(`${scaffolds} scaffold block${scaffolds === 1 ? '' : 's'}, picked up again`);
  if (m.reserveShort) notes.push(`throwaway reserve ${m.reserveShort} short, never built with`);
  const fromBoxes = m.lines.filter((l) => l.boxed && l.need > l.have - l.boxed).map((l) => `${Math.min(l.boxed!, l.need - (l.have - l.boxed!))} ${l.item}`);
  if (fromBoxes.length) notes.push(`out of my shulker boxes as needed: ${fromBoxes.join(', ')}`); // Track BJ
  return notes;
}

/**
 * Track RF35: a build this low (its cells' heights span at most this many blocks) is placed from the ground and from
 * columns no higher than a harmless drop: it needs no water bucket to come down (bucketGear's `wants`).
 */
export const LOW_BUILD_SPAN = 4;

/** Track RF35: the build's cells span at most LOW_BUILD_SPAN heights (none: low). */
export function lowBuild(spec: { places: readonly { pos: { y: number } }[] }): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (const b of spec.places) {
    lo = Math.min(lo, b.pos.y);
    hi = Math.max(hi, b.pos.y);
  }
  return hi < lo || hi - lo + 1 <= LOW_BUILD_SPAN;
}

/**
 * Track B28, Track RF35: a build comes down off its columns by water (bucketGear's `wants`): it keeps the scaffold the
 * build hides (`keepScaffold` on, or `map` for a map art), walks walkways or rises on a column (B35), and it is not a low
 * build whose plan stands on no column over a harmless drop (`stepDrop`). Never a clear or a replace, nor with
 * `buildScaffold` off.
 */
export function bucketWanted(
  spec: { kind: string; map?: boolean | undefined; places: readonly { pos: { y: number } }[] },
  steps: readonly { op: string; height?: number }[] | undefined,
  o: { scaffold: boolean; keepMode: string; walkways: boolean; rise: number; stepDrop: number },
): boolean {
  if (spec.kind === 'clear' || spec.kind === 'replace' || !o.scaffold) return false;
  if (lowBuild(spec) && !(steps ?? []).some((s) => s.op === 'pillar' && (s.height ?? 0) > o.stepDrop)) return false;
  return o.keepMode === 'on' || (o.keepMode === 'map' && spec.map === true) || o.walkways || o.rise > 0;
}
