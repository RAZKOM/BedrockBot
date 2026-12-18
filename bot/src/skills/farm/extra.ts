// Track FD1, docs/farming.md "Other crops": the crops that grow off farmland, harvested and kept up by `!farm` after its
// field. Pure scan here (a block lookup in, the work out, so the unit tests need no server), and the pass that walks to
// the work and does it (ExtraCrops, on the farmer's own skills). Block names and states from the BDS 1.26.60 block data:
//
//   crop            block              ripe when                 the harvest                     kept up
//   melon           melon_block        on a grown stem           dig the fruit (3-7 slices)      the stem stays: it grows another
//   pumpkin         pumpkin            on a grown stem           dig the fruit                   the stem stays
//   sugar cane      reeds              2 blocks tall or more     dig the second block            the bottom block grows again
//   sweet berries   sweet_berry_bush   growth 3 or more          use it (no bone meal held)      the bush stays (growth back to 1)
//   cocoa           cocoa              age 2                     dig the pod                     cocoa beans on the log again
//   nether wart     nether_wart        age 3 (on soul sand)      dig it                          nether wart on the soul sand again
//
// A fruit counts only beside a stem of its kind (melon_stem / pumpkin_stem) that points at it (facing_direction 2..5 by
// the packet's face numbers) or is grown (growth 7) and points nowhere: a pumpkin or melon standing in a build is never
// dug, and a stem never is. The bush is never walked through (terrain/classify.ts: a danger cell, as fire and cactus;
// the planner neither stands in one nor crosses it), only reached from beside it.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { EYE_HEIGHT } from '../dig/look.ts';
import type { DigOptions, DigResult } from '../dig/digger.ts';
import type { CollectOptions, CollectResult } from '../collect/collect.ts';
import type { NavGoal } from '../nav/goals.ts';
import { supportOf, type BlockFace } from '../place/face.ts';
import { closestDistance, type PlaceOptions, type PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import type { ClickResult } from './click.ts';
import { plural } from '../../chat/style.ts';

export type ExtraKind = 'melon' | 'pumpkin' | 'sugar_cane' | 'sweet_berries' | 'cocoa' | 'nether_wart';

export interface ExtraDef {
  kind: ExtraKind;
  /** The block harvested (or used). */
  block: string;
  /** What it gives. */
  item: string;
  /** In the owner's words (`sugar cane`). */
  label: string;
}

export const EXTRA_CROPS: Readonly<Record<ExtraKind, ExtraDef>> = Object.freeze({
  melon: { kind: 'melon', block: 'melon_block', item: 'melon_slice', label: 'melon' },
  pumpkin: { kind: 'pumpkin', block: 'pumpkin', item: 'pumpkin', label: 'pumpkin' },
  sugar_cane: { kind: 'sugar_cane', block: 'reeds', item: 'sugar_cane', label: 'sugar cane' },
  sweet_berries: { kind: 'sweet_berries', block: 'sweet_berry_bush', item: 'sweet_berries', label: 'sweet berries' },
  cocoa: { kind: 'cocoa', block: 'cocoa', item: 'cocoa_beans', label: 'cocoa' },
  nether_wart: { kind: 'nether_wart', block: 'nether_wart', item: 'nether_wart', label: 'nether wart' },
});
export const EXTRA_KINDS: readonly ExtraKind[] = Object.freeze(Object.keys(EXTRA_CROPS) as ExtraKind[]);
/** What the harvests give (the pass's pickups). */
export const EXTRA_ITEMS: ReadonlySet<string> = new Set(EXTRA_KINDS.map((k) => EXTRA_CROPS[k].item));
const BY_BLOCK = new Map<string, ExtraDef>(EXTRA_KINDS.map((k) => [EXTRA_CROPS[k].block, EXTRA_CROPS[k]]));

/** The words that name a crop (`!farm melon`, `!get sugar_cane`): the kind, its block, its item and the usual plurals. */
const WORDS: Readonly<Record<string, ExtraKind>> = {
  melon: 'melon', melons: 'melon', melon_block: 'melon', melon_slice: 'melon', melon_slices: 'melon',
  pumpkin: 'pumpkin', pumpkins: 'pumpkin',
  sugar_cane: 'sugar_cane', sugarcane: 'sugar_cane', cane: 'sugar_cane', reeds: 'sugar_cane',
  sweet_berries: 'sweet_berries', sweet_berry: 'sweet_berries', berries: 'sweet_berries', berry: 'sweet_berries', sweet_berry_bush: 'sweet_berries',
  cocoa: 'cocoa', cocoa_beans: 'cocoa', cocoa_bean: 'cocoa', cocoa_pod: 'cocoa',
  nether_wart: 'nether_wart', nether_warts: 'nether_wart', wart: 'nether_wart', warts: 'nether_wart',
};

/** The crop a word names (`melons`, `minecraft:sugar_cane`, `sweet berries` as `sweet_berries`), or undefined. */
export function extraKindOf(word: string): ExtraKind | undefined {
  return WORDS[word.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_')];
}

/** A bush is used from this growth on (full of berries; the use sets it back to 1). */
export const BERRY_RIPE = 3;
/** A cocoa pod is ripe at this age (the largest). */
export const COCOA_RIPE = 2;
/** Nether wart is ripe at this age (the largest). */
export const WART_RIPE = 3;
/** A stem is grown (it makes fruit beside it) at this growth. */
export const STEM_GROWN = 7;
/** The logs a cocoa pod grows on. */
export const JUNGLE_LOGS: ReadonlySet<string> = new Set(['jungle_log', 'jungle_wood', 'stripped_jungle_log', 'stripped_jungle_wood']);
/** Reach planned for the work (eye to the block's nearest point; the dig and the click check their own). */
export const EXTRA_REACH = 4.3;

const SIDES: readonly { face: BlockFace; d: Vec3 }[] = [
  { face: 'north', d: { x: 0, y: 0, z: -1 } },
  { face: 'south', d: { x: 0, y: 0, z: 1 } },
  { face: 'west', d: { x: -1, y: 0, z: 0 } },
  { face: 'east', d: { x: 1, y: 0, z: 0 } },
];
/** A stem's facing_direction (packet face numbers) -> where its fruit is. */
const STEM_DIR: Readonly<Record<number, Vec3>> = { 2: { x: 0, y: 0, z: -1 }, 3: { x: 0, y: 0, z: 1 }, 4: { x: -1, y: 0, z: 0 }, 5: { x: 1, y: 0, z: 0 } };
/**
 * A cocoa pod's `direction` -> where its log is (only to choose between two logs beside the pod: one log beside it is
 * its log). Measured on BDS 1.26.60 (test/e2e/farm-crops.test.ts, a pod the bot planted on each side of a log).
 */
export const COCOA_LOG: Readonly<Record<number, Vec3>> = { 0: { x: 0, y: 0, z: 1 }, 1: { x: -1, y: 0, z: 0 }, 2: { x: 0, y: 0, z: -1 }, 3: { x: 1, y: 0, z: 0 } };

const add = (p: Vec3, d: Vec3): Vec3 => ({ x: p.x + d.x, y: p.y + d.y, z: p.z + d.z });
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const extraKey = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** The extra crop a block is, or undefined. */
export function extraOf(b: BlockInfo | undefined): ExtraDef | undefined {
  return b ? BY_BLOCK.get(b.name) : undefined;
}

/** A fruit at `p` (melon or pumpkin) has a stem of its kind beside it that grew it: pointing at it, or grown and pointing nowhere. */
export function fruitOnStem(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, kind: 'melon' | 'pumpkin'): boolean {
  const stem = kind === 'melon' ? 'melon_stem' : 'pumpkin_stem';
  for (const s of SIDES) {
    const q = add(p, s.d);
    const b = blockAt(q);
    if (b?.name !== stem) continue;
    const dir = STEM_DIR[num(b.states.facing_direction)];
    if (dir) {
      if (q.x + dir.x === p.x && q.z + dir.z === p.z) return true;
    } else if (num(b.states.growth) >= STEM_GROWN) return true;
  }
  return false;
}

/** The log a cocoa pod at `p` hangs on, and the face of it the pod is on (where the beans are clicked again). */
export function cocoaLog(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, pod: BlockInfo | undefined): { log: Vec3; face: BlockFace } | undefined {
  const logs = SIDES.filter((s) => JUNGLE_LOGS.has(blockAt(add(p, s.d))?.name ?? ''));
  let pick = logs.length === 1 ? logs[0] : undefined;
  if (!pick && logs.length > 1) {
    const d = COCOA_LOG[num(pod?.states.direction)];
    pick = logs.find((s) => s.d.x === d?.x && s.d.z === d.z) ?? logs[0];
  }
  if (!pick) return undefined;
  // the face of the log the pod is on points from the log to the pod: the opposite of the side the log is on
  const face: BlockFace = pick.face === 'north' ? 'south' : pick.face === 'south' ? 'north' : pick.face === 'west' ? 'east' : 'west';
  return { log: add(p, pick.d), face };
}

export interface ExtraWork {
  kind: ExtraKind;
  /** The block dug or used. */
  at: Vec3;
  action: 'dig' | 'use';
  /** Planted again after the harvest: `item` into `cell` by a click on face `face` of the block beside it (place.ts). */
  replant?: { item: string; cell: Vec3; face: BlockFace };
}

export interface ExtraScan {
  work: ExtraWork[];
  /** Work by crop, and the crops seen not ripe yet. */
  ripe: Partial<Record<ExtraKind, number>>;
  growing: Partial<Record<ExtraKind, number>>;
}

/** What the block at `p` asks for: work when it is ripe, `growing` when it is not yet, undefined when it is no extra crop (or a cane's upper block, a stray fruit). */
export function extraWorkAt(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, b: BlockInfo): { work: ExtraWork } | 'growing' | undefined {
  const def = extraOf(b);
  if (!def) return undefined;
  switch (def.kind) {
    case 'melon':
    case 'pumpkin':
      return fruitOnStem(blockAt, p, def.kind) ? { work: { kind: def.kind, at: p, action: 'dig' } } : undefined;
    case 'sugar_cane': {
      // the column's bottom block only: the second block is cut, the bottom one stays and grows again
      if (blockAt(add(p, { x: 0, y: -1, z: 0 }))?.name === 'reeds') return undefined;
      const second = add(p, { x: 0, y: 1, z: 0 });
      return blockAt(second)?.name === 'reeds' ? { work: { kind: 'sugar_cane', at: second, action: 'dig' } } : 'growing';
    }
    case 'sweet_berries':
      return num(b.states.growth) >= BERRY_RIPE ? { work: { kind: 'sweet_berries', at: p, action: 'use' } } : 'growing';
    case 'cocoa': {
      if (num(b.states.age) < COCOA_RIPE) return 'growing';
      const log = cocoaLog(blockAt, p, b);
      return { work: { kind: 'cocoa', at: p, action: 'dig', ...(log ? { replant: { item: 'cocoa_beans', cell: p, face: log.face } } : {}) } };
    }
    case 'nether_wart': {
      if (num(b.states.age) < WART_RIPE) return 'growing';
      const soul = blockAt(add(p, { x: 0, y: -1, z: 0 }))?.name === 'soul_sand';
      return { work: { kind: 'nether_wart', at: p, action: 'dig', ...(soul ? { replant: { item: 'nether_wart', cell: p, face: 'up' as const } } : {}) } };
    }
  }
}

/**
 * The extra crops within `radius` (x and z) and `dy` (y) of any of `centers`; `find` is World.find. Work nearest the first
 * centre first.
 */
export function scanExtra(
  blockAt: (p: Vec3) => BlockInfo | undefined,
  find: (pred: (b: BlockInfo, p: Vec3) => boolean, o: { origin: Vec3; radius: number; max: number }) => Vec3[],
  centers: readonly Vec3[],
  radius: number,
  dy = 4,
  only?: ExtraKind,
): ExtraScan {
  const blocks = only ? new Set([EXTRA_CROPS[only].block]) : new Set(BY_BLOCK.keys());
  const seen = new Set<string>();
  const out: ExtraScan = { work: [], ripe: {}, growing: {} };
  for (const c of centers) {
    const found = find((b, p) => blocks.has(b.name) && Math.abs(p.x + 0.5 - c.x) <= radius + 0.5 && Math.abs(p.z + 0.5 - c.z) <= radius + 0.5 && Math.abs(p.y - c.y) <= dy, {
      origin: c,
      radius: Math.hypot(radius + 0.5, radius + 0.5, dy),
      max: 4096,
    });
    for (const p of found) {
      const k = extraKey(p);
      if (seen.has(k)) continue;
      seen.add(k);
      const b = blockAt(p);
      if (!b) continue;
      const w = extraWorkAt(blockAt, p, b);
      if (!w) continue;
      const kind = extraOf(b)!.kind;
      if (w === 'growing') out.growing[kind] = (out.growing[kind] ?? 0) + 1;
      else {
        out.ripe[kind] = (out.ripe[kind] ?? 0) + 1;
        out.work.push(w.work);
      }
    }
  }
  const o = centers[0];
  if (o) out.work.sort((a, b) => Math.hypot(a.at.x + 0.5 - o.x, a.at.z + 0.5 - o.z) - Math.hypot(b.at.x + 0.5 - o.x, b.at.z + 0.5 - o.z));
  return out;
}

/** `6 melon, 12 sugar cane` (the kinds in EXTRA_KINDS order); empty when there is none. */
export function kindCounts(by: Partial<Record<string, number>>): string {
  return EXTRA_KINDS.filter((k) => (by[k] ?? 0) > 0)
    .map((k) => `${by[k]} ${EXTRA_CROPS[k].label}`)
    .join(', ');
}

/** The farm's line for the other crops it found: `farm: other crops: 6 melon, 12 sugar cane to harvest; 3 sweet berries growing`. */
export function extraLine(scan: ExtraScan): string | undefined {
  const ripe = kindCounts(scan.ripe);
  const growing = kindCounts(scan.growing);
  if (!ripe && !growing) return undefined;
  return `farm: other crops: ${ripe ? `${ripe} to harvest` : 'none ripe'}${growing ? `; ${growing} growing` : ''}`;
}

// ---- the pass -------------------------------------------------------------------------------------------------------

/** The skills the pass uses (BotSkills and the farmer's FarmSkills satisfy it). */
export interface ExtraSkills {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<CollectResult>;
}

export interface ExtraDeps {
  skills: ExtraSkills;
  /** A use of the block with the item (null: a slot holding none of `avoid`; skills/farm/click.ts). */
  click(p: Vec3, item: string | null, opts?: { avoid?: readonly string[] }): Promise<ClickResult>;
  world: {
    blockAt(p: Vec3): BlockInfo | undefined;
    find(pred: (b: BlockInfo, p: Vec3) => boolean, o: { origin: Vec3; radius: number; max: number }): Vec3[];
    readonly inventory: { readonly slots: readonly (ItemStack | null)[]; freeSlots(): number[]; count(name: string): number };
  };
  position(): Vec3 | undefined;
  waitTicks(n: number): Promise<void>;
  /** Each harvest and each planting again, as it is done (the farm's counts). */
  onHarvest?(kind: ExtraKind): void;
  onReplant?(): void;
  log?: Logger;
}

/** What the passes of one run did (the farm's stats). */
export interface ExtraStats {
  /** Harvests by crop. */
  harvested: Partial<Record<ExtraKind, number>>;
  /** Cocoa pods and nether wart planted again. */
  replanted: number;
  /** Track RF27: by crop, the plantings again tried and done. */
  replant: Partial<Record<ExtraKind, { tried: number; done: number }>>;
  /** Track RF27: why a planting again was not done (`out of reach`, `no cocoa_beans carried`), how often. */
  notPlanted: Record<string, number>;
  /** Items picked up by the passes, by name. */
  items: Record<string, number>;
  /** Work the pass could not do (no walk, a refused dig or use, out of reach). */
  failed: number;
}

export function newExtraStats(): ExtraStats {
  return { harvested: {}, replanted: 0, replant: {}, notPlanted: {}, failed: 0, items: {} };
}

/** A piece of work that failed this often is left for the run. */
export const EXTRA_TRIES = 2;
/** The walk to the work is worth at most this factor of the straight line, plus this (blocks; farmer.ts wayBound's). */
const WAY_FACTOR = 2;
const WAY_SLACK = 16;
/** Items within this of where the bot worked are collected (blocks). */
const COLLECT_R = 6;
/** Bone meal grows the bush: never held for the use. */
const BERRY_AVOID: readonly string[] = ['bone_meal'];

export type ExtraEnd = 'done' | 'stopped' | 'full';

/** Track RF27: the player's box (0.6 across, 1.8 high) at feet `p` overlaps block cell `c`. */
export function bodyIn(p: Vec3, c: Vec3): boolean {
  return p.x + 0.3 > c.x && p.x - 0.3 < c.x + 1 && p.z + 0.3 > c.z && p.z - 0.3 < c.z + 1 && p.y + 1.8 > c.y && p.y < c.y + 1;
}

/** Track FD1: the extra crops of one farm run, walked to nearest first, harvested and planted again. */
export class ExtraCrops {
  private readonly d: ExtraDeps;
  private readonly log: Logger;
  private readonly fails = new Map<string, number>();
  readonly stats: ExtraStats = newExtraStats();
  /** The last scan (status, the found line). */
  last: ExtraScan | undefined;

  constructor(d: ExtraDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  /** A new run: the counts and the failures forgotten. */
  reset(): void {
    this.fails.clear();
    Object.assign(this.stats, newExtraStats());
    this.last = undefined;
  }

  /** The crops near now (`only`: of that kind), the failed work left out. */
  scan(centers: readonly Vec3[], radius: number, only?: ExtraKind): ExtraScan {
    const s = scanExtra((p) => this.d.world.blockAt(p), (pred, o) => this.d.world.find(pred, o), centers, radius, 4, only);
    s.work = s.work.filter((w) => (this.fails.get(extraKey(w.at)) ?? 0) < EXTRA_TRIES);
    this.last = s;
    return s;
  }

  private fail(w: ExtraWork, why: string): void {
    const k = extraKey(w.at);
    this.fails.set(k, (this.fails.get(k) ?? 0) + 1);
    this.stats.failed++;
    this.log.info(`farm: ${EXTRA_CROPS[w.kind].label} at ${w.at.x} ${w.at.y} ${w.at.z}: ${why}`);
  }

  private eye(): Vec3 | undefined {
    const p = this.d.position();
    return p && { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
  }

  /** Every extra crop near `centers` harvested (and planted again); `go` false: stopped; fewer than `minFree` slots free: full. */
  async pass(o: { centers: readonly Vec3[]; radius: number; go: () => boolean; minFree: number; only?: ExtraKind }): Promise<ExtraEnd> {
    const inv = this.d.world.inventory;
    for (;;) {
      if (!o.go()) return 'stopped';
      if (inv.freeSlots().length < o.minFree) return 'full';
      const work = this.scan(o.centers, o.radius, o.only).work;
      if (work.length === 0) return 'done';
      const me = this.d.position();
      if (!me) return 'stopped';
      const first = [...work].sort((a, b) => Math.hypot(a.at.x + 0.5 - me.x, a.at.y + 0.5 - me.y, a.at.z + 0.5 - me.z) - Math.hypot(b.at.x + 0.5 - me.x, b.at.y + 0.5 - me.y, b.at.z + 0.5 - me.z))[0]!;
      const eye = this.eye();
      if (!eye || closestDistance(eye, first.at) > EXTRA_REACH) {
        const dist = Math.hypot(first.at.x + 0.5 - me.x, first.at.z + 0.5 - me.z);
        // a stand beside the block, never in a bush (a danger cell to the planner), nothing dug, no fall onto farmland
        const g = await this.d.skills.goto({ type: 'getToBlock', p: first.at, reach: EXTRA_REACH, face: false }, { timeoutTicks: 1200, avoidFarmlandDrops: true, digWay: false, maxWay: Math.ceil(dist * WAY_FACTOR + WAY_SLACK) });
        if (!o.go()) return 'stopped';
        if (!g.ok) {
          if (g.reason === 'interrupted') {
            await this.d.waitTicks(10);
            continue;
          }
          this.fail(first, `no walk to it (${g.reason ?? 'no way'})`);
          continue;
        }
      }
      const here = this.eye();
      const near = here ? work.filter((w) => closestDistance(here, w.at) <= EXTRA_REACH) : [];
      if (!near.includes(first)) {
        this.fail(first, 'out of reach from where the walk ended');
        continue;
      }
      const before = new Map([...EXTRA_ITEMS].map((n) => [n, inv.count(n)]));
      const replants: (NonNullable<ExtraWork['replant']> & { kind: ExtraKind })[] = [];
      for (const w of near) {
        if (!o.go()) return 'stopped';
        if (inv.freeSlots().length < o.minFree) break;
        if (await this.act(w)) {
          this.stats.harvested[w.kind] = (this.stats.harvested[w.kind] ?? 0) + 1;
          this.d.onHarvest?.(w.kind);
          if (w.replant) replants.push({ ...w.replant, kind: w.kind });
        }
      }
      if (!o.go()) return 'stopped';
      // the drops (a bush's berries pop out over it: they are collected from beside it)
      const at = this.d.position() ?? me;
      await this.d.skills.collect(COLLECT_R, 200, { origin: at, filter: (i) => EXTRA_ITEMS.has(i.name), avoidFarmlandDrops: true, near: 1.5 });
      for (const [n, c] of before) {
        const g = inv.count(n) - c;
        if (g > 0) this.stats.items[n] = (this.stats.items[n] ?? 0) + g;
      }
      // planted again with what the harvest gave (a pod's beans, the wart); Track RF27: from within reach of the block it
      // goes on (the pickup walk can end out of reach: Realm check 27, 2 of 3 pods "out_of_reach")
      for (const r of replants) {
        if (!o.go()) return 'stopped';
        const tally = (this.stats.replant[r.kind] ??= { tried: 0, done: 0 });
        tally.tried++;
        const not = (why: string): void => {
          this.stats.notPlanted[why] = (this.stats.notPlanted[why] ?? 0) + 1;
          this.log.info(`farm: planting ${r.item} at ${r.cell.x} ${r.cell.y} ${r.cell.z} again failed (${why})`);
        };
        if (inv.count(r.item) === 0) {
          not(`no ${r.item} carried`);
          continue;
        }
        const on = supportOf(r.cell, r.face);
        const eye0 = this.eye();
        const me1 = this.d.position();
        // (also when the body stands in the cell itself: the pickup walk can end there, and the server refuses a block
        // placed in the body; the goal is beside the cell, never in it)
        if (!eye0 || closestDistance(eye0, on) > EXTRA_REACH || (me1 !== undefined && bodyIn(me1, r.cell))) {
          const me0 = me1 ?? me;
          const dist = Math.hypot(on.x + 0.5 - me0.x, on.z + 0.5 - me0.z);
          const g = await this.d.skills.goto({ type: 'getToBlock', p: r.cell, reach: EXTRA_REACH, face: false }, { timeoutTicks: 600, avoidFarmlandDrops: true, digWay: false, maxWay: Math.ceil(dist * WAY_FACTOR + WAY_SLACK) });
          if (!o.go()) return 'stopped';
          if (!g.ok) {
            not(`no walk back to it: ${g.reason ?? 'no way'}`);
            continue;
          }
        }
        const p = await this.d.skills.place(r.cell, { face: r.face, item: r.item });
        if (p.ok) {
          this.stats.replanted++;
          tally.done++;
          this.d.onReplant?.();
        } else not((p.reason ?? 'refused').replace(/_/g, ' '));
      }
    }
  }

  /** One harvest: the dig, or the use of the bush. */
  private async act(w: ExtraWork): Promise<boolean> {
    const b = this.d.world.blockAt(w.at);
    if (!b || extraOf(b)?.kind !== w.kind) return false; // gone since the scan
    if (w.action === 'use') {
      const r = await this.d.click(w.at, null, { avoid: BERRY_AVOID });
      const after = r.after ?? this.d.world.blockAt(w.at);
      if (r.ok && num(after?.states.growth) < num(b.states.growth)) return true;
      this.fail(w, `the use did nothing (${r.reason ?? 'no change'})`);
      return false;
    }
    const r = await this.d.skills.dig(w.at);
    if (r.ok) return true;
    this.fail(w, `the dig failed (${r.reason ?? 'refused'})`);
    return false;
  }
}

/**
 * `other crops: 6 melon, 3 cocoa; planted again 3 of 3 cocoa; 30 items picked up (...)` for the end line; empty when
 * the passes did nothing. Track RF27: the plantings again by crop, the ones not done and why (`planted again 1 of 3
 * cocoa, 2 of 2 nether wart (2 not: out of reach)`). Track RF28: `harvest` false (a run for that crop alone, whose
 * outcome says its harvest): without the harvest's counts (`planted again 3 of 3 cocoa; 8 cocoa_beans picked up`);
 * the items of one kind said once (`8 cocoa_beans picked up`, not `8 items picked up (8 cocoa_beans)`).
 */
export function extraDone(s: ExtraStats, o: { harvest?: boolean } = {}): string {
  const h = kindCounts(s.harvested);
  if (!h) return '';
  const kinds = Object.entries(s.items).filter(([, n]) => n > 0);
  const got = kinds.map(([k, n]) => `${n} ${k}`).join(', ');
  const items = kinds.length === 1 ? `; ${got} picked up` : got ? `; ${plural(Object.values(s.items).reduce((a, n) => a + n, 0), 'item')} picked up (${got})` : '';
  const replant = replantWords(s);
  return o.harvest === false ? `${replant.replace(/^; /, '')}${items}`.replace(/^; /, '') : `other crops: ${h}${replant}${items}`;
}

/** `; planted again 1 of 3 cocoa, 2 of 2 nether wart (2 not: out of reach)`; empty when none was tried. */
export function replantWords(s: Pick<ExtraStats, 'replant' | 'notPlanted'>): string {
  // (in the crops' own order, as the harvest's counts)
  const kinds = EXTRA_KINDS.map((k) => [k, s.replant[k]] as const).filter((e): e is [ExtraKind, { tried: number; done: number }] => (e[1]?.tried ?? 0) > 0);
  if (kinds.length === 0) return '';
  const each = kinds.map(([k, t]) => `${t.done} of ${t.tried} ${EXTRA_CROPS[k].label}`).join(', ');
  const nots = Object.entries(s.notPlanted);
  const n = nots.reduce((a, [, c]) => a + c, 0);
  return `; planted again ${each}${n ? ` (${n} not: ${nots.map(([w, c]) => (nots.length > 1 ? `${c} ${w}` : w)).join(', ')})` : ''}`;
}
