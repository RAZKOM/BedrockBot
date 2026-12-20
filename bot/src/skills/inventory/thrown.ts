// decision 0090 decision 13, docs/dev/inventory.md "A drop stays dropped": what the bot throws away
// stays on the ground.
//
// On the Realm (2026-11-16) the room chore dropped 434 cobblestone at its feet three times in 12 s: the bot stood still,
// the stacks lay in its pickup reach and the server handed them back once their pickup delay (about 2 s) ran out. A
// collect after a fight (`collect r=8`) walks to every item in reach, the bot's own throwaways too. Bedrock picks items
// up on the server side when the player's box (grown by about 1 block sideways) touches them, so the body cannot refuse
// a pickup it stands in. Two rules:
//
//   1. the collector skips the item actors the bot threw itself (`ThrownItems`): every drop request the keeper sends
//      (`!drop`, the room chore's junk and stone, the stash step's filler, the keeper's junk at 36 of 36) is announced
//      first; an add_item_entity of that item spawned at the bot's body within THROWN_MATCH_MS is the throw, and its
//      runtime id is skipped by every collect for THROWN_REMEMBER_MS (Track RF12: longer than an item's despawn time). Matched by entity id, so
//      a zombie's rotten flesh dropped next to the bot's own is still picked up;
//   2. the body (`throwAway`, the room chore's junk and stone steps, the stash step's junk): it faces a free direction
//      (no block within 3 cells at the feet and the head, so the throw does not bounce back), looks a little up, drops,
//      and walks out of reach of what it threw (at least THROW_AWAY_R blocks) before the pickup delay ends. That walk
//      never digs or places: a walk that digs out of a tunnel hands back the very blocks it threw (the Realm
//      2026-12-01: 80, 4, 84, 6 and 85 cobblestone thrown in 18 s);
//   3. what came back is not thrown again there: a take_item_entity of one of the bot's own throws by the bot itself
//      (the body stood in it after all) marks the kind and the place for THROWN_BACK_MS (`cameBack`). Every thrower asks
//      first (the stash step, the room chore, the keeper's junk at 36 of 36) and leaves that kind alone there, so a
//      throw and its pickup cannot loop (the Realm 2026-12-01: a mine threw the same 3 dirt and 1 wheat seeds 18 times
//      in 48 s and got nowhere). An owner's `!drop` is not asked: it is a person's order.
//   4. a job that walks on after a throw (`!unload junk` goes from chest to chest at home) names the places it goes to
//      (`ThrowAwayDeps.clearOf`): the throw lands away from them, so the next walk does not pass over it and hand it
//      back (bds-home: the membranes thrown at the barrel were picked up on the walk to the next chest and kept, while
//      the reply said they were thrown away). What came back all the same is counted (`ThrownItems.returned`), so a
//      reply can say it.
//   5. Track RF10 (F4): a throw at home knows where the bot walks next (`ThrowAwayDeps.goesTo`: home, however far): the
//      throw lands on the far side from it, and the walk out of reach stays no farther from it than the bot stood, so the
//      way home does not lead back over the throw (live: the unload threw 9 rotten flesh by a door, the walk out of reach
//      went through the door away from home, and the `!goto home` 16 s later went back over the throw and carried it).
//      The planner's cost round an own throw (nav/avoidance.ts THROWN_WEIGHT) keeps every walk off it where a detour exists.
//   6. Track RF11: the cells a body stands in to read the places kept clear (`standCells`: beside each container, the
//      one the bot stands at too) are where the next chores stand: no throw lands within THROW_STAND_R of one while a
//      free direction lands clear of them all (the Realm: an unload threw 9 rotten flesh into the chest aisle and the
//      home chore, reading the chest beside it 42 s later, stood there and carried them again).
//   7. Track RF12 (Realm round 11, F3): the ways a home chore walks between them are kept clear too, not only the cells
//      beside the containers (`walkCells`: the straight ways between every two of the stand cells, the home and the
//      places the chores use there, a bed, a furnace, a table, within HOME_WALK_SPAN of each other). Two rows of chests
//      with an aisle between: the unload threw from beside the second row and the pile landed in the aisle, 2.8 blocks
//      from every stand cell, where the next chest reading walked across from row to row and carried it all again. When
//      no free direction from where the bot stands lands clear of them, it first walks to the nearest place from which
//      one does (`clearThrowSpots`, never digging or placing); only when none is near does it throw from where it stands.
import type { BlockInfo, EntityInfo, Vec3 } from '../../world/types.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { isBuiltBlock } from '../terrain/classify.ts';
import { WalkFlood } from '../food/walk-flood.ts';

/** Track RF62: a built block this many blocks over the feet at most is a roof (the feet stand inside a building). */
export const ROOF_UP = 8;
/** Track RF62: the walk out of a building to throw from is at most this many steps. */
export const OUTDOOR_STEPS = 32;

/** Track RF62: a built block (skills/terrain/classify.ts isBuiltBlock) over the cell `p` within ROOF_UP: inside a building. */
export function underBuiltRoof(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3): boolean {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const y0 = Math.floor(p.y + 1e-6);
  for (let dy = 2; dy <= ROOF_UP; dy++) {
    const n = blockAt({ x, y: y0 + dy, z })?.name;
    if (n && isBuiltBlock(n)) return true;
  }
  return false;
}

/**
 * Track RF62 (Realm check 58): the nearest cell by walk from `feet` (WalkFlood, OUTDOOR_STEPS) a throw lands outside from:
 * no built roof over it nor over the cells 2 off it. On the Realm the home unload threw a spider eye onto the floor of the
 * owner's house (the home point is inside it); a throw is never made under a built roof.
 */
export function outdoorSpot(blockAt: (p: Vec3) => BlockInfo | undefined, feet: Vec3): Vec3 | undefined {
  const flood = new WalkFlood(blockAt);
  const start = flood.startOf(feet);
  if (!start) return undefined;
  const open = (x: number, y: number, z: number): boolean => !underBuiltRoof(blockAt, { x, y, z });
  const n = flood.find(start, OUTDOOR_STEPS, (c) => open(c.x, c.y, c.z) && open(c.x + 2, c.y, c.z) && open(c.x - 2, c.y, c.z) && open(c.x, c.y, c.z + 2) && open(c.x, c.y, c.z - 2));
  return n ? { x: n.x, y: n.y, z: n.z } : undefined;
}

/** A thrown item actor is skipped by the collector this long (ms): an item on the ground despawns after 5 minutes. */
export const THROWN_KEEP_MS = 5 * 60_000;
/**
 * Track RF12 (Realm round 11, F3): ... but an item ages only while its chunk ticks: the bot's own throws are remembered
 * this long (ms), each while its actor is still there (throwSpots asks the entities). The live unload's pile lay in the
 * aisle 6 minutes later (the bot had been 100 blocks off, out of the ticking range) and the chest reading walked over it.
 */
export const THROWN_REMEMBER_MS = 30 * 60_000;
/** An add_item_entity this soon after the drop request is matched to it (ms). */
export const THROWN_MATCH_MS = 2_000;
/** A thrown item spawns at the thrower's body: at most this far from the feet sideways (blocks). */
export const THROWN_SPAWN_H = 1.5;
/** ... and between these heights above the feet (the eye is at 1.62). */
export const THROWN_SPAWN_Y: readonly [number, number] = [-0.5, 2.5];
/** The body walks this far from what it threw (blocks; the pickup box reaches about 1.3 from the body's centre). */
export const THROW_AWAY_R = 4;
/** Thrown items nearer than this after the drop send the body away (blocks, sideways). */
export const THROW_CLEAR_R = 3;
/** A kind the bot picked back up after throwing it is not thrown again near there this long (ms). */
export const THROWN_BACK_MS = 2 * 60_000;
/** ... within this many blocks (sideways) of where it was thrown: the walk away is 4, a job's few steps more. */
export const THROWN_BACK_R = 8;
/** Where a throw is taken to land, in blocks from the feet along its direction (it is aimed 4 out, a little up). */
export const THROW_LAND = 3;
/** A place to keep clear nearer the feet than this is the one the job stands at now: it is not judged (blocks). */
export const THROW_HERE_R = 2.5;
/** ... and one farther than this is not on the next few steps (a throw in the field far from home): not judged either. */
export const THROW_NEAR_R = 16;
/** Track RF10 (F4): where the bot walks next (`goesTo`) counts by its direction: a point this far along it (blocks). */
export const THROW_NEXT_R = 8;
/** Track RF11: a throw lands no nearer a cell a body stands in to read a container than this (blocks; the pickup reaches about 1.5). */
export const THROW_STAND_R = 2.5;

/**
 * Track RF11: the cells a body stands in to read `containers` (within THROW_NEAR_R of `feet`, the one it stands at
 * included): beside each one (the four sides), at its height or a block below, with room for the feet and the head
 * and a floor under them. Pure.
 */
export function standCells(solidAt: (p: Vec3) => boolean | undefined, feet: Vec3, containers: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  const seen = new Set<string>();
  for (const c of containers) {
    if (Math.hypot(c.x + 0.5 - feet.x, c.z + 0.5 - feet.z) > THROW_NEAR_R) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
      for (const dy of [0, -1]) {
        const p = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
        const key = `${p.x},${p.y},${p.z}`;
        if (seen.has(key)) continue;
        if (solidAt(p) === false && solidAt({ ...p, y: p.y + 1 }) === false && solidAt({ ...p, y: p.y - 1 }) === true) {
          seen.add(key);
          out.push(p);
        }
      }
  }
  return out;
}
/** Track RF10 (F4): the walk out of reach ends no farther from where the bot walks next than this more than it stood (blocks). */
export const THROW_TETHER_SLACK = 1;

/** Track RF12 (F3): two places a home chore walks between this near each other (blocks) have their straight way kept clear. */
export const HOME_WALK_SPAN = 12;
/** Track RF12 (F3): places on another floor than the feet by more than this are not judged (blocks). */
export const HOME_WALK_DY = 3;
/** Track RF12 (F3): the walk to a place a clear throw goes from looks this far from the feet (blocks). */
export const THROW_SEEK_R = 12;
/** Track RF12 (F3): ... and tries this many of them (nearest first) before it throws where it stands. */
export const THROW_SEEK_TRIES = 3;
/** Track RF12 (F3): the blocks besides the containers a home chore walks to (a bed, a furnace, a table, an anvil). */
export const HOME_STATION = /(^|_)bed$|furnace$|^smoker$|^lit_smoker$|^crafting_table$|anvil$/;

/**
 * Track RF12 (F3): the cells (`x,z`) a home chore walks over between `points` (the stand cells, home, the stations): every
 * cell whose centre lies within `r` of the straight way between two points no more than HOME_WALK_SPAN apart (sideways), on
 * the feet's floor (within HOME_WALK_DY), the points themselves included. Pure.
 */
export function walkCells(points: readonly Vec3[], feetY: number, r: number = THROW_STAND_R): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const ps: { x: number; z: number }[] = [];
  for (const p of points) {
    if (Math.abs(p.y - feetY) > HOME_WALK_DY) continue;
    const k = `${Math.floor(p.x)},${Math.floor(p.z)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    ps.push({ x: Math.floor(p.x) + 0.5, z: Math.floor(p.z) + 0.5 });
  }
  const mark = (a: { x: number; z: number }, b: { x: number; z: number }): void => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    for (let x = Math.floor(Math.min(a.x, b.x) - r); x <= Math.floor(Math.max(a.x, b.x) + r); x++)
      for (let z = Math.floor(Math.min(a.z, b.z) - r); z <= Math.floor(Math.max(a.z, b.z) + r); z++) {
        const k = `${x},${z}`;
        if (out.has(k)) continue;
        const cx = x + 0.5 - a.x;
        const cz = z + 0.5 - a.z;
        const t = len2 > 0 ? Math.max(0, Math.min(1, (cx * dx + cz * dz) / len2)) : 0;
        if (Math.hypot(cx - t * dx, cz - t * dz) < r) out.add(k);
      }
  };
  for (let i = 0; i < ps.length; i++) {
    mark(ps[i]!, ps[i]!);
    for (let j = i + 1; j < ps.length; j++) if (Math.hypot(ps[i]!.x - ps[j]!.x, ps[i]!.z - ps[j]!.z) <= HOME_WALK_SPAN) mark(ps[i]!, ps[j]!);
  }
  return out;
}

/** Track RF12 (F3): the point a throw in direction `d` from `feet` is taken to land on. */
function landing(feet: Vec3, d: { x: number; z: number }): { x: number; z: number } {
  return { x: feet.x + d.x * THROW_LAND, z: feet.z + d.z * THROW_LAND };
}

/** Track RF12 (F3): a throw from `feet` in a free direction lands off `walk` (and the stand cells): that direction, else undefined. */
export function clearThrow(solidAt: (p: Vec3) => boolean | undefined, feet: Vec3, walk: ReadonlySet<string>, stands: readonly Vec3[] = []): { x: number; z: number } | undefined {
  const d = throwDirection(solidAt, feet, [], undefined, stands, walk);
  if (!d) return undefined;
  const l = landing(feet, d);
  if (walk.has(`${Math.floor(l.x)},${Math.floor(l.z)}`)) return undefined;
  return stands.every((s) => Math.hypot(l.x - (s.x + 0.5), l.z - (s.z + 0.5)) >= THROW_STAND_R) ? d : undefined;
}

/**
 * Track RF12 (F3): the standing cells within THROW_SEEK_R of `feet` (nearest first, on its floor give or take 2) from
 * which a throw lands clear of `walk` (clearThrow), at most `max` of them. Pure.
 */
export function clearThrowSpots(solidAt: (p: Vec3) => boolean | undefined, feet: Vec3, walk: ReadonlySet<string>, stands: readonly Vec3[] = [], max = THROW_SEEK_TRIES): Vec3[] {
  const fx = Math.floor(feet.x);
  const fz = Math.floor(feet.z);
  const fy = Math.floor(feet.y + 1e-6);
  const cells: { p: Vec3; d: number }[] = [];
  for (let dx = -THROW_SEEK_R; dx <= THROW_SEEK_R; dx++)
    for (let dz = -THROW_SEEK_R; dz <= THROW_SEEK_R; dz++) {
      const d = Math.hypot(dx, dz);
      if (d > THROW_SEEK_R || d < 1 || walk.has(`${fx + dx},${fz + dz}`)) continue;
      for (const dy of [0, 1, -1, 2, -2]) {
        const p = { x: fx + dx, y: fy + dy, z: fz + dz };
        if (solidAt(p) === false && solidAt({ ...p, y: p.y + 1 }) === false && solidAt({ ...p, y: p.y - 1 }) === true) {
          cells.push({ p, d: d + Math.abs(dy) * 0.5 });
          break;
        }
      }
    }
  cells.sort((a, b) => a.d - b.d);
  const out: Vec3[] = [];
  for (const c of cells) {
    if (clearThrow(solidAt, { x: c.p.x + 0.5, y: c.p.y, z: c.p.z + 0.5 }, walk, stands)) out.push(c.p);
    if (out.length >= max) break;
  }
  return out;
}

interface Pending {
  name: string;
  left: number;
  at: number;
  feet: Vec3 | undefined;
}

/** The item actors the bot threw itself (one per bot, registered under its inventory model: `thrownFor`). */
export class ThrownItems {
  private readonly pending: Pending[] = [];
  private readonly ids = new Map<bigint, { name: string; count: number; until: number; at: Vec3 | undefined; away?: boolean }>();
  /** Kinds the bot picked back up after throwing them: where they were thrown, until when they stay unthrown there; `away`: a throw it walked away from. */
  private readonly back: { name: string; at: Vec3 | undefined; until: number; away: boolean }[] = [];
  /** Items of the bot's own throws it picked back up, by name, since it started (never trimmed: callers take differences). */
  private readonly returnedBy = new Map<string, number>();
  /** Track RF12 (W10): items the bot picked up that were not its own throws, by name, since it started (callers take differences). */
  private readonly othersBy = new Map<string, number>();
  private readonly now: () => number;
  private readonly position: () => Vec3 | undefined;
  readonly stats = { expected: 0, matched: 0, back: 0 };

  constructor(o: { position: () => Vec3 | undefined; now?: () => number }) {
    this.position = o.position;
    this.now = o.now ?? (() => Date.now());
  }

  /** A drop request for `count` of `name` goes out now (announced before it is sent: the item actor may come first). */
  expect(name: string, count: number): void {
    const t = this.now();
    this.trim(t);
    this.pending.push({ name: bare(name), left: count, at: t, feet: this.position() });
    this.stats.expected++;
  }

  /** An entity was added (EntityTracker.onAdd): the bot's own throw when it matches an announced drop. */
  added(e: EntityInfo): void {
    if (e.type !== 'minecraft:item' || !e.item) return;
    const t = this.now();
    this.trim(t);
    const name = bare(e.item.name);
    const p = this.pending.find((x) => x.name === name && x.left > 0 && spawnedAt(e.pos, x.feet));
    if (!p) return;
    p.left -= e.item.count;
    this.ids.set(e.runtimeId, { name, count: e.item.count, until: t + THROWN_REMEMBER_MS, at: p.feet });
    this.stats.matched++;
  }

  /** Did the bot throw this item actor (within THROWN_REMEMBER_MS)? */
  has(runtimeId: bigint): boolean {
    const x = this.ids.get(runtimeId);
    if (!x) return false;
    if (x.until > this.now()) return true;
    this.ids.delete(runtimeId);
    return false;
  }

  /**
   * Track RF6: these item actors are a throw the body walked away from (throwAway), not a drop at the feet (the keeper's
   * junk at 36 of 36, which runs during walks): `cameBack` tells them apart for a thrower that walks away itself.
   */
  markAway(runtimeIds: readonly bigint[]): void {
    for (const id of runtimeIds) {
      const x = this.ids.get(id);
      if (x) x.away = true;
    }
  }

  /** An item actor was taken (take_item_entity): one of the bot's throws taken by the bot itself came back. */
  taken(runtimeId: bigint, byBot: boolean, item?: { name: string; count: number }): void {
    const x = this.ids.get(runtimeId);
    // Track RF12 (W10): `item` (what the actor was): a pickup by the bot of an item it did not throw is counted (`others`)
    if (!x) {
      if (byBot && item && item.count > 0) this.othersBy.set(bare(item.name), (this.othersBy.get(bare(item.name)) ?? 0) + item.count);
      return;
    }
    this.ids.delete(runtimeId);
    if (!byBot || x.until <= this.now()) return;
    this.returnedBy.set(x.name, (this.returnedBy.get(x.name) ?? 0) + x.count);
    this.back.push({ name: x.name, at: x.at ?? this.position(), until: this.now() + THROWN_BACK_MS, away: x.away ?? false });
    this.stats.back++;
  }

  /**
   * Did a throw of `name` near `at` (default: the feet now) come back within THROWN_BACK_MS? Then it is not thrown there
   * again. `away` (Track RF6): asked by a thrower that walks away from its throw (throwAway): only a throw the body
   * walked away from counts. A drop at the feet that came back (the keeper's at 36 of 36 during a walk) says nothing of
   * a throw that walks clear; on the live world one left 4 rotten flesh and 1 string carried through the next unload.
   */
  cameBack(name: string, at: Vec3 | undefined = this.position(), o: { away?: boolean } = {}): boolean {
    const t = this.now();
    this.trim(t);
    const n = bare(name);
    return this.back.some((b) => b.name === n && (!o.away || b.away) && (!b.at || !at || Math.hypot(b.at.x - at.x, b.at.z - at.z) <= THROWN_BACK_R));
  }

  /** Items of its own throws the bot picked back up, by name, since it started: a job takes the difference over its run. */
  returned(): ReadonlyMap<string, number> {
    return new Map(this.returnedBy);
  }

  /**
   * Track RF12 (W10): items the bot picked up that it had not thrown, by name, since it started (a throw takes the
   * difference over its walk: a zombie's rotten flesh picked up on the walk out of reach is no throw that came back).
   */
  others(): ReadonlyMap<string, number> {
    return new Map(this.othersBy);
  }

  /** The runtime ids thrown and still remembered. */
  list(): bigint[] {
    this.trim(this.now());
    return [...this.ids.keys()];
  }

  /** The runtime ids thrown within the last `ms` (the ones a walk keeps off: THROWN_BACK_MS, as long as `cameBack` holds). */
  recent(ms: number = THROWN_BACK_MS): bigint[] {
    const t = this.now();
    this.trim(t);
    return [...this.ids].flatMap(([id, x]) => (x.until - THROWN_REMEMBER_MS > t - ms ? [id] : []));
  }

  private trim(t: number): void {
    for (let i = this.pending.length - 1; i >= 0; i--) if (t - this.pending[i]!.at > THROWN_MATCH_MS || this.pending[i]!.left <= 0) this.pending.splice(i, 1);
    for (const [id, x] of this.ids) if (x.until <= t) this.ids.delete(id);
    for (let i = this.back.length - 1; i >= 0; i--) if (this.back[i]!.until <= t) this.back.splice(i, 1);
    while (this.ids.size > 512) this.ids.delete(this.ids.keys().next().value!);
  }
}

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/**
 * Where the bot's own throws lie (ThrownItems.recent over THROWN_REMEMBER_MS, the item actors still on the ground): the
 * planner keeps a walk off them (nav/avoidance.ts AvoidanceDeps.throws), so no walk hands them back while they lie there.
 * Track RF6: it was the last 2 minutes only; on the live world the unload threw 1 spider eye and 3 arrows by a home
 * chest, and the walk home 161 s later went over them and picked both back up.
 */
export function throwSpots(t: ThrownItems | undefined, entities: ReadonlyMap<bigint, EntityInfo>): Vec3[] {
  return (t?.recent(THROWN_REMEMBER_MS) ?? []).flatMap((id) => {
    const e = entities.get(id);
    return e ? [e.pos] : [];
  });
}

/**
 * Track RF6: what of a throw really left the inventory: per kind, the keeper's count (`dropped`, its drop requests) but
 * never more than the carried count fell (`before` - `after`, read once the walk out of reach ended). `back`: the kinds
 * that did not all go (thrown and taken back at once, or a drop the server did not take), for the line to say.
 */
export function leftInventory(dropped: readonly { name: string; count: number }[], before: (name: string) => number, after: (name: string) => number): { dropped: { name: string; count: number }[]; back: { name: string; count: number }[] } {
  const asked = new Map<string, number>();
  for (const d of dropped) asked.set(d.name, (asked.get(d.name) ?? 0) + d.count);
  const out: { name: string; count: number }[] = [];
  const back: { name: string; count: number }[] = [];
  for (const [name, n] of asked) {
    const gone = Math.max(0, Math.min(n, before(name) - after(name)));
    if (gone > 0) out.push({ name, count: gone });
    if (gone < n) back.push({ name, count: n - gone });
  }
  return { dropped: out, back };
}

/** A report's `dropped` less what came back and is still carried (`back`, returnedSince): what really stays thrown (the line counts it). */
export function lessReturned<T extends { dropped?: { name: string; count: number }[] }>(rep: T, back: readonly { name: string; count: number }[]): T {
  if (back.length === 0 || !rep.dropped) return rep;
  const dropped = rep.dropped.map((d) => ({ ...d }));
  for (const b of back) {
    let left = b.count;
    for (const d of dropped) {
      if (d.name !== b.name || left <= 0) continue;
      const n = Math.min(left, d.count);
      d.count -= n;
      left -= n;
    }
  }
  return { ...rep, dropped }; // a kind that all came back stays, at 0: `threw away 0 phantom_membrane`, then why
}

/**
 * What of its own throws the bot picked back up since `before` (a snapshot of ThrownItems.returned) and still carries
 * (`carried`: the inventory's count), by name.
 */
export function returnedSince(t: ThrownItems | undefined, before: ReadonlyMap<string, number> | undefined, carried: (name: string) => number): { name: string; count: number }[] {
  if (!t || !before) return [];
  return [...t.returned()].flatMap(([name, n]) => {
    const count = Math.min(n - (before.get(name) ?? 0), carried(name));
    return count > 0 ? [{ name, count }] : [];
  });
}

/** A job's reply with what came back added: `...; 4 phantom_membrane came back to me on my way and I still carry it (!drop phantom_membrane)`. */
export function withReturned(line: string, back: readonly { name: string; count: number }[]): string {
  if (back.length === 0) return line;
  const what = back.map((b) => `${b.count} ${b.name}`).join(', ');
  const full = `${line}; ${what} came back to me on my way and I still carry ${back.length === 1 && back[0]!.count === 1 ? 'it' : 'them'} (!drop ${back[0]!.name})`;
  return Buffer.byteLength(full) <= 256 ? full : `${line}; ${what} came back to me`;
}

/**
 * Track RF9 (W15): one log line for an item the bot picked up (take_item_entity by the bot): `pickup: 1 lead at 240 72
 * -125`; one of its own throws: `pickup: 7 rotten_flesh at 245 66 -130 (my own throw, back)`. Undefined for an actor that
 * is no item. On a live world a lead and a throw of 7 rotten flesh came into the inventory with no line naming them.
 */
export function pickupLine(e: Pick<EntityInfo, 'type' | 'pos' | 'item'>, own: boolean): string | undefined {
  if (e.type !== 'minecraft:item' || !e.item) return undefined;
  const at = `${Math.floor(e.pos.x)} ${Math.floor(e.pos.y)} ${Math.floor(e.pos.z)}`;
  return `pickup: ${e.item.count} ${bare(e.item.name)} at ${at}${own ? ' (my own throw, back)' : ''}`;
}

/** Track RF10 (F4, W9): the walking jobs: a pickup during one is unlooked for and logged at info (a mine or a gather picks up its own work). */
export const WALK_JOBS: ReadonlySet<string> = new Set(['goto', 'come', 'follow', 'fly', 'bring', 'portal', 'surface']);

/**
 * Track RF10 (F4, W9): the level of a pickup's line. One of the bot's own throws back is always told (info), whatever
 * runs: on a live world a home junk throw came back on a `!goto home` with no line at info. Otherwise info unless a
 * collect runs (its end line counts what it gained) or a job that picks up its own work runs (a mine, a gather, a build:
 * every block would be a line); a walk picks nothing up on purpose, so a pickup on a walk is told.
 */
export function pickupLevel(own: boolean, collecting: boolean, job: string | undefined, item?: string): 'info' | 'debug' {
  if (own) return 'info';
  if (collecting) return 'debug';
  if (job === undefined || WALK_JOBS.has(job)) return 'info';
  // Track RF63: a job whose own pickups are of a few kinds tells any other (Realm check 59: 2 feathers and a raw chicken
  // came in on `!eggs` with no line)
  const mine = JOB_OWN_PICKUPS[job];
  return mine && item !== undefined && !mine(bare(item)) ? 'info' : 'debug';
}

/**
 * Track RF63: the jobs whose own pickups are of a few kinds (the eggs, the wool, the torches the light job takes back);
 * a pickup of anything else during one is unlooked for and logged at info. Jobs not listed (a mine, a farm, a build) pick
 * up their own work of many kinds: debug as before.
 */
export const JOB_OWN_PICKUPS: Readonly<Record<string, (name: string) => boolean>> = {
  eggs: (n) => n === 'egg',
  shear: (n) => n.endsWith('_wool') || n === 'wool',
  breed: () => false,
  milk: () => false,
  light: (n) => n === 'torch',
  explore: () => false,
};

/** An item actor at `p` spawned at the body standing at `feet` (unknown feet: yes). */
function spawnedAt(p: Vec3, feet: Vec3 | undefined): boolean {
  if (!feet) return true;
  const dy = p.y - feet.y;
  return Math.hypot(p.x - feet.x, p.z - feet.z) <= THROWN_SPAWN_H && dy >= THROWN_SPAWN_Y[0] && dy <= THROWN_SPAWN_Y[1];
}

const registry = new WeakMap<object, ThrownItems>();

/** The survival kit registers (or, at dispose, removes) the bot's ThrownItems under its inventory model. */
export function setThrown(inventory: object, t: ThrownItems | undefined): void {
  if (t) registry.set(inventory, t);
  else registry.delete(inventory);
}

/** The bot's ThrownItems for `inventory`, if a survival kit runs on it. */
export function thrownFor(inventory: object | undefined): ThrownItems | undefined {
  return inventory ? registry.get(inventory) : undefined;
}

/** The 8 directions on the ground, the axes first. */
const DIRS: readonly { x: number; z: number }[] = [
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
  { x: 0, z: -1 },
  { x: Math.SQRT1_2, z: Math.SQRT1_2 },
  { x: -Math.SQRT1_2, z: Math.SQRT1_2 },
  { x: -Math.SQRT1_2, z: -Math.SQRT1_2 },
  { x: Math.SQRT1_2, z: -Math.SQRT1_2 },
];

/**
 * A direction to throw in from `feet`: no block (and nothing unloaded) within 3 cells at the feet and the head, so the
 * items fly away and do not bounce back. With places to keep clear (`clear`: block positions the job walks to next;
 * those within THROW_HERE_R of the feet left out), the one whose landing point (THROW_LAND out) is farthest from the
 * nearest of them; then one whose opposite is free too (the body steps back that way). Track RF11: of the free
 * directions, only those landing at least THROW_STAND_R from every cell a body stands in to read them (`stands`), while
 * one does. Track RF12 (F3): and off the cells a home chore walks over (`walk`, walkCells), while one does.
 */
export function throwDirection(solidAt: (p: Vec3) => boolean | undefined, feet: Vec3, clear: readonly Vec3[] = [], next?: Vec3, stands: readonly Vec3[] = [], walk?: ReadonlySet<string>): { x: number; z: number } | undefined {
  const fy = Math.floor(feet.y + 1e-6);
  const free = (d: { x: number; z: number }, n: number): boolean => {
    for (let k = 1; k <= n; k++)
      for (const dy of [0, 1]) {
        const s = solidAt({ x: Math.floor(feet.x + d.x * k), y: fy + dy, z: Math.floor(feet.z + d.z * k) });
        if (s !== false) return false;
      }
    return true;
  };
  const free3 = DIRS.filter((d) => free(d, 3));
  // Track RF11: not into a cell where the next chores stand to read a container (an aisle), while another way is free
  const clearOfStands = (d: { x: number; z: number }): boolean => stands.every((s) => Math.hypot(feet.x + d.x * THROW_LAND - (s.x + 0.5), feet.z + d.z * THROW_LAND - (s.z + 0.5)) >= THROW_STAND_R) && !walk?.has(`${Math.floor(feet.x + d.x * THROW_LAND)},${Math.floor(feet.z + d.z * THROW_LAND)}`);
  const outOfAisle = free3.filter(clearOfStands);
  const open = outOfAisle.length > 0 ? outOfAisle : free3;
  const away = clear.map((p) => ({ x: p.x + 0.5, z: p.z + 0.5 })).filter((p) => {
    const r = Math.hypot(p.x - feet.x, p.z - feet.z);
    return r >= THROW_HERE_R && r <= THROW_NEAR_R;
  });
  // Track RF10 (F4): where the bot walks next, however far, by its direction (a point THROW_NEXT_R along it)
  const along = nextPoint(feet, next);
  if (along) away.push(along);
  // the landing point's distance to the nearest place kept clear (none: Infinity, every direction ties)
  const room = (d: { x: number; z: number }): number => Math.min(...away.map((p) => Math.hypot(feet.x + d.x * THROW_LAND - p.x, feet.z + d.z * THROW_LAND - p.z)));
  const best = Math.max(...open.map(room));
  const top = open.filter((d) => room(d) >= best - 0.1);
  return top.find((d) => free({ x: -d.x, z: -d.z }, 2)) ?? top[0];
}

/** Track RF10 (F4): a point THROW_NEXT_R towards `next` (its block centre) from `feet`, or undefined when it is under the feet. */
function nextPoint(feet: Vec3, next: Vec3 | undefined): { x: number; z: number } | undefined {
  if (!next) return undefined;
  const dx = next.x + 0.5 - feet.x;
  const dz = next.z + 0.5 - feet.z;
  const r = Math.hypot(dx, dz);
  if (r < THROW_HERE_R) return undefined;
  const k = Math.min(r, THROW_NEXT_R) / r;
  return { x: feet.x + dx * k, z: feet.z + dz * k };
}

export interface ThrowAwayDeps {
  /** The feet. */
  position(): Vec3 | undefined;
  /** A block with a collision box at `p` (undefined: not loaded). */
  solidAt(p: Vec3): boolean | undefined;
  lookAt(p: Vec3): Promise<void>;
  waitTicks(n: number): Promise<void>;
  /** The drop itself (SurvivalKit.drop through the keeper, which announces it to ThrownItems). */
  drop(): Promise<{ ok: boolean; dropped: number; reason?: string }>;
  thrown(): ThrownItems | undefined;
  entities(): ReadonlyMap<bigint, EntityInfo>;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  /** Block positions the job walks to after the throw (`!unload junk`: the home's containers): the throw lands away from them. */
  clearOf?(): readonly Vec3[];
  /** Track RF10 (F4): where the bot walks next however far (home): the throw lands away from it, the walk out of reach keeps to its side. */
  goesTo?(): Vec3 | undefined;
  /**
   * Track RF12 (F3): with `clearOf`, the other places the home chores walk to (home, a bed, a furnace, a table): the ways
   * between them and the containers' stand cells are kept clear of the throw (walkCells).
   */
  walksTo?(): readonly Vec3[];
  /**
   * Track M15 (W4): where the bot walks next near here (the orbs and the items lying near: the watcher's walk to the orbs,
   * a collect): the throw lands away from them, as from a home's containers (on the Realm, away from home, a throw landed
   * by a kill's orbs: the walk to them was refused, and a fight there picked the throw back up).
   */
  keepOff?(): readonly Vec3[];
}

export interface ThrowAwayResult {
  ok: boolean;
  dropped: number;
  reason?: string;
  /** The walk out of reach: 'ok', why it failed, or undefined when none was needed. */
  away?: string;
  /** Track RF12 (F3): the cell the bot walked to first so the throw lands clear of the home's walks (undefined: none needed or found). */
  from?: Vec3;
  /** Thrown item actors seen. */
  seen: number;
}

/** The walking bot as throwAway uses it (the commands' Mobility). */
export interface ThrowBody {
  position(): Vec3 | undefined;
  world: { blockAt(p: Vec3): { name: string; boxes: readonly unknown[] } | undefined; readonly entities: ReadonlyMap<bigint, EntityInfo> };
  skills: { lookAt(p: Vec3): Promise<void>; goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult> };
  loop: { waitTicks(n: number): Promise<void> };
}

/** throwAway's deps from the walking bot, the bot's ThrownItems and the drops to run. */
export function throwDeps(mob: ThrowBody, thrown: () => ThrownItems | undefined, drop: ThrowAwayDeps['drop']): ThrowAwayDeps {
  return {
    position: () => mob.position(),
    solidAt: (p) => {
      const b = mob.world.blockAt(p);
      return b && b.name !== 'unknown' ? b.boxes.length > 0 : undefined;
    },
    lookAt: (p) => mob.skills.lookAt(p),
    waitTicks: (n) => mob.loop.waitTicks(n),
    drop,
    thrown,
    entities: () => mob.world.entities,
    goto: (g, o) => mob.skills.goto(g, o),
  };
}

/** Face a free direction, drop, and walk out of reach of what was thrown (see the file comment). */
export async function throwAway(d: ThrowAwayDeps): Promise<ThrowAwayResult> {
  let feet = d.position();
  const next = d.goesTo?.();
  const clear = d.clearOf?.() ?? [];
  const solid = (p: Vec3): boolean | undefined => d.solidAt(p);
  const stands = feet ? standCells(solid, feet, clear) : [];
  // Track RF12 (F3): at home, off the ways the chores walk too; when no throw from here lands clear of them, first to the
  // nearest place one does (never digging or placing; none reached: from here, as before)
  let walk: Set<string> | undefined;
  let spot: Vec3 | undefined;
  if (feet && clear.length > 0) {
    walk = walkCells([...stands, ...(d.walksTo?.() ?? [])], feet.y);
    if (walk.size > 0 && !clearThrow(solid, feet, walk, stands)) {
      for (const p of clearThrowSpots(solid, feet, walk, stands)) {
        const g = await d.goto({ type: 'block', p }, { timeoutTicks: 300, allowBreak: false, allowPlace: false, digWay: false });
        if (g.ok) {
          spot = p;
          feet = d.position() ?? feet;
          break;
        }
        if (g.reason === 'interrupted') break;
      }
    }
  }
  const off = (d.keepOff?.() ?? []).map((p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }));
  const dir = feet ? throwDirection(solid, feet, off.length ? [...clear, ...off] : clear, next, stands, walk) : undefined;
  if (feet && dir) {
    // a little above the eye, 4 blocks out: the throw carries further than looking straight ahead
    await d.lookAt({ x: feet.x + dir.x * 4, y: feet.y + 1.62 + 1.2, z: feet.z + dir.z * 4 });
    await d.waitTicks(2); // the new look goes out with the next input, before the drop request
  }
  const known = new Set(d.thrown()?.list() ?? []);
  const r = await d.drop();
  const out: ThrowAwayResult = { ok: r.ok, dropped: r.dropped, ...(r.reason ? { reason: r.reason } : {}), seen: 0, ...(spot ? { from: spot } : {}) };
  if (r.dropped <= 0) return out;
  const mine = (): EntityInfo[] => {
    const ids = d.thrown()?.list() ?? [];
    const ents = d.entities();
    return ids.filter((id) => !known.has(id)).flatMap((id) => (ents.has(id) ? [ents.get(id)!] : []));
  };
  for (let i = 0; i < 10 && mine().length === 0; i++) await d.waitTicks(1);
  // the items land in a few ticks; their pickup delay is about 2 s
  await d.waitTicks(6);
  const items = mine();
  out.seen = items.length;
  d.thrown()?.markAway(items.map((e) => e.runtimeId)); // Track RF6: a walk-away throw (cameBack's `away`)
  const at = d.position();
  if (!at || items.length === 0) return out;
  if (!items.some((e) => Math.hypot(e.pos.x - at.x, e.pos.z - at.z) < THROW_CLEAR_R)) return out;
  const from = (): Vec3[] => mine().map((e) => e.pos);
  // never digs or places: blocks dug on the way out are the very kind thrown (the Realm 2026-12-01, a tunnel)
  const opts = { timeoutTicks: 120, allowBreak: false, allowPlace: false, digWay: false };
  // Track RF10 (F4): on the side of where the bot walks next (no farther from it than it stands), else anywhere
  const tether = next ? { x: next.x + 0.5, z: next.z + 0.5, r: Math.hypot(next.x + 0.5 - at.x, next.z + 0.5 - at.z) + THROW_TETHER_SLACK } : undefined;
  let g = await d.goto({ type: 'runAway', from: () => from(), r: THROW_AWAY_R, ...(tether ? { tether } : {}) }, opts);
  if (!g.ok && tether && g.reason !== 'interrupted') g = await d.goto({ type: 'runAway', from: () => from(), r: THROW_AWAY_R }, opts);
  out.away = g.ok ? 'ok' : (g.reason ?? 'failed');
  return out;
}
