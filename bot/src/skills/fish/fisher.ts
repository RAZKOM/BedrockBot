// Track XP1 (decision 0110 addendum, docs/dev/survival.md "Fishing for experience"): fishing with a rod, as an experience
// source of the mend job. The bot stands on dry ground by open water, looks at the water, casts, waits for the bite,
// reels in and holds a damaged Mending piece while the catch's orbs come. Measured on BDS 1.26.60.6
// (test/e2e/xp-sources.test.ts XP_PROBE=fish, bds-farm):
//
//   cast     inventory_transaction item_use click_air with the rod held (useItemTransaction, as a bite of food starts):
//            the server throws a `minecraft:fishing_hook` entity along the look (add_entity)
//   bite     entity_event `fish_hook_hook` on the hook entity (the server's `fish_hook_bubble`, `fish_hook_tease` and
//            `fish_hook_position` come before it, as the fish swims up)
//   reel     the same click again: the catch flies to the body, its orbs spawn, the hook is removed (remove_entity);
//            one use of the rod
//
//   findFishSpot  pure: a standing cell on dry ground by a surface of open water (3 x 3 surface cells, air over them)
//                 within reach of a cast, nearest the point asked about
//   Fisher        one cast to the reel (cast, bite, reel) on the wire
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import { useItemTransaction } from '../survival/eat.ts';
import type { TerrainClass } from '../terrain/classify.ts';

export const FISH_ROD = 'fishing_rod';
/** The hook entity's type. */
export const FISH_HOOK = 'fishing_hook';
/** A cast aims at water this far from the standing cell's centre (horizontal blocks), at most. */
export const FISH_CAST_MIN = 2;
export const FISH_CAST_MAX = 5;
/** The water surface this many blocks under the feet at most (a cast from a bank). */
export const FISH_DROP_MAX = 3;
/** A cast with no bite in this long is reeled in and cast again (ms). */
export const FISH_BITE_MS = 60_000;
/** The hook must come within this long of the cast (ms). */
const HOOK_MS = 3000;
/**
 * The hook lands past the cell the look aims at (measured: aimed 6 blocks off, it floated 7.6 off): the water must go on
 * this far (blocks) past the cell along the cast's line.
 */
export const FISH_OVERSHOOT = 2.5;
/** This long after the cast the hook has landed: one not floating on water then is reeled in (ms). */
export const FISH_WATER_MS = 3000;
/** A bite the hand was away for (a hold) is lost this long after it (ms): the fish swims off. */
const BITE_LOST_MS = 1500;

/** The cell classes the spot finder reads (skills/terrain/query.ts classAt). */
export type FishCells = (x: number, y: number, z: number) => Pick<TerrainClass, 'liquid' | 'floor' | 'boxes' | 'danger'> | undefined;

export interface FishSpot {
  /** The feet cell the bot stands in to cast. */
  stand: Vec3;
  /** The water surface cell the cast aims at. */
  water: Vec3;
}

const isWater = (c: ReturnType<FishCells>): boolean => c?.liquid === 'water';
const open = (c: ReturnType<FishCells>): boolean => !!c && c.liquid === undefined && c.boxes.length === 0 && !c.danger;

/** A water cell with open air over it (where a hook floats). */
function surface(cells: FishCells, x: number, y: number, z: number): boolean {
  return isWater(cells(x, y, z)) && open(cells(x, y + 1, z));
}

/** Open water: the cell and its 8 neighbours are surface cells. */
export function openWater(cells: FishCells, x: number, y: number, z: number): boolean {
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (!surface(cells, x + dx, y, z + dz)) return false;
  return true;
}

/** The hook at `p` floats on water (its cell or the one just under it is water). */
export function hookInWater(cells: FishCells, p: Vec3): boolean {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  return isWater(cells(x, Math.floor(p.y), z)) || isWater(cells(x, Math.floor(p.y - 0.3), z));
}

/** The surface goes on FISH_OVERSHOOT past `o` along the line from (`x`, `z`) (where the hook lands). */
function landsIn(has: (x: number, z: number) => boolean, x: number, z: number, o: Vec3): boolean {
  const dx = o.x + 0.5 - x;
  const dz = o.z + 0.5 - z;
  const h = Math.hypot(dx, dz);
  if (h === 0) return false;
  for (let t = 0.5; t <= FISH_OVERSHOOT; t += 0.5) if (!has(Math.floor(o.x + 0.5 + (dx / h) * t), Math.floor(o.z + 0.5 + (dz / h) * t))) return false;
  return true;
}

/** The cast's line from the eye to the water's top is clear of boxes (the cells it crosses, sampled). */
function clearLine(cells: FishCells, eye: Vec3, to: Vec3): boolean {
  const d = Math.hypot(to.x - eye.x, to.y - eye.y, to.z - eye.z);
  const n = Math.max(2, Math.ceil(d * 3));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const c = cells(Math.floor(eye.x + (to.x - eye.x) * t), Math.floor(eye.y + (to.y - eye.y) * t), Math.floor(eye.z + (to.z - eye.z) * t));
    if (c && c.liquid === undefined && c.boxes.length > 0) return false;
  }
  return true;
}

/**
 * A place to fish near `around`: a feet cell on solid ground (not in water, nothing over the head) from which a cast
 * reaches open water FISH_CAST_MIN to FISH_CAST_MAX blocks off, the surface at most FISH_DROP_MAX under the feet and going
 * on FISH_OVERSHOOT past the cell aimed at, the line clear. Nearest `around` first (then the water nearest the cast's middle). `r`: blocks round `around` searched.
 * The water is found first (one pass over the area), then only the cells round open water are tried as places to
 * stand: a dry area costs one read a cell.
 */
export function findFishSpot(cells: FishCells, around: Vec3, r: number, dy = 8): FishSpot | undefined {
  const ax = Math.floor(around.x);
  const ay = Math.floor(around.y);
  const az = Math.floor(around.z);
  const R = r + FISH_CAST_MAX;
  const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  // the surface cells (water with open air over it) in reach of any standing cell
  const surf = new Set<string>();
  const list: Vec3[] = [];
  for (let x = ax - R; x <= ax + R; x++) {
    for (let z = az - R; z <= az + R; z++) {
      for (let y = ay - dy - FISH_DROP_MAX; y < ay + dy; y++) {
        if (!isWater(cells(x, y, z)) || !open(cells(x, y + 1, z))) continue;
        surf.add(key(x, y, z));
        list.push({ x, y, z });
      }
    }
  }
  const openAt: Vec3[] = list.filter((w) => {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (!surf.has(key(w.x + dx, w.y, w.z + dz))) return false;
    return true;
  });
  if (openAt.length === 0) return undefined;
  // the standing cells a cast from reaches some open water
  const tried = new Set<string>();
  let best: { spot: FishSpot; score: number } | undefined;
  for (const w of openAt) {
    for (let x = w.x - FISH_CAST_MAX; x <= w.x + FISH_CAST_MAX; x++) {
      for (let z = w.z - FISH_CAST_MAX; z <= w.z + FISH_CAST_MAX; z++) {
        if (Math.hypot(x - ax, z - az) > r) continue;
        for (let y = w.y + 1; y <= w.y + FISH_DROP_MAX; y++) {
          if (y < ay - dy || y > ay + dy) continue;
          const k = key(x, y, z);
          if (tried.has(k)) continue;
          tried.add(k);
          const near = Math.hypot(x - ax, y - ay, z - az);
          if (best && near > best.score + 0.01) continue;
          // a standing cell: solid floor, two open cells
          const floor = cells(x, y - 1, z);
          if (!floor?.floor || floor.liquid !== undefined || floor.danger || !open(cells(x, y, z)) || !open(cells(x, y + 1, z))) continue;
          const eye = { x: x + 0.5, y: y + EYE_HEIGHT, z: z + 0.5 };
          let water: { p: Vec3; d: number } | undefined;
          for (const o of openAt) {
            const h = Math.hypot(o.x - x, o.z - z);
            if (h < FISH_CAST_MIN || h > FISH_CAST_MAX || o.y >= y || o.y < y - FISH_DROP_MAX) continue;
            if (!landsIn((wx, wz) => surf.has(key(wx, o.y, wz)), eye.x, eye.z, o)) continue;
            if (!clearLine(cells, eye, { x: o.x + 0.5, y: o.y + 1, z: o.z + 0.5 })) continue;
            const d = Math.abs(h - (FISH_CAST_MIN + FISH_CAST_MAX) / 2);
            if (!water || d < water.d) water = { p: o, d };
          }
          if (!water) continue;
          const score = near + water.d * 0.01;
          if (!best || score < best.score) best = { spot: { stand: { x, y, z }, water: water.p }, score };
        }
      }
    }
  }
  return best?.spot;
}

/** The rod to fish with: a carried rod with uses over `keep`, the most Lure then the most uses first (its slot), else undefined. */
export function rodSlot(slots: readonly (ItemStack | null)[], ok: (s: ItemStack) => boolean): number | undefined {
  let best: { i: number; left: number } | undefined;
  slots.slice(0, 36).forEach((s, i) => {
    if (s?.name !== FISH_ROD || !ok(s)) return;
    // Track RF12 (W4, W12): the rod with the most Lure first (it bites in a third of the time), then the least worn
    const lure = s.enchants?.find((e) => e.id === 24)?.lvl ?? 0;
    const left = 1000 * lure - (s.damage ?? 0);
    if (!best || left > best.left) best = { i, left };
  });
  return best?.i;
}

export interface FisherDeps {
  loop: { readonly state: { pos: Vec3 }; setCommand(c: { yaw?: number; pitch?: number }): void; waitTicks(n: number): Promise<void> };
  source: { queue(name: string, params: object): void; on(name: string, fn: (p: Record<string, unknown>) => void): () => void };
  inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number; rawItem(window: number, slot: number): ItemV4 | undefined };
  select(slot: number): void;
  entities(): ReadonlyMap<bigint, EntityInfo>;
  /** The cells, for the look whether the hook landed on water (none: not looked at). */
  cells?: FishCells;
  log?: Logger;
}

export interface CastResult {
  /** A fish bit and the rod was reeled in at the bite. */
  bite: boolean;
  /**
   * Why no bite: `no hook` (the cast threw none), `no bite` (FISH_BITE_MS), `not in the water` (the hook landed on dry
   * ground: reeled in), `the hook is gone`, `the hand left the rod` (a hold took the hand while the hook was out: the
   * server takes the hook in), `cancelled`, `the rod is gone`.
   */
  why?: string;
  /** Ms from the cast to the bite. */
  ms: number;
  /** Where the hook floated (a second after the cast). */
  hook?: Vec3;
}

interface HookEvent {
  runtime_entity_id: bigint | number;
  event_id: string | number;
}

/** The wire of one cast (see the file comment). */
export class Fisher {
  private readonly d: FisherDeps;
  private readonly log: Logger;
  /** Casts and bites so far (the status, the tests). */
  readonly stats = { casts: 0, bites: 0, empty: 0, dry: 0 };
  /** A hook this fisher threw and could not reel in (the hand was away): the next cast reels it in first. */
  private out: bigint | undefined;

  constructor(d: FisherDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  private eye(): Vec3 {
    const p = this.d.loop.state.pos;
    return { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
  }

  private use(slot: number): boolean {
    const raw = this.d.inventory.rawItem(0, slot);
    if (!raw) return false;
    this.d.source.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: raw, eye: this.eye() }));
    return true;
  }

  /** The newest hook entity (the one this cast threw: none other is looked for). */
  private hook(before: ReadonlySet<bigint>): EntityInfo | undefined {
    for (const e of this.d.entities().values()) if (e.type.endsWith(FISH_HOOK) && !before.has(e.runtimeId)) return e;
    return undefined;
  }

  /**
   * One cast: the rod in hotbar slot `slot` selected, the look at the water cell's top, the cast, the bite (or `maxMs`),
   * the reel; `afterReel` runs the tick after the reel (the Mending hold). A cast that threw no hook, or whose hook went
   * before a bite, is reeled in as it is.
   */
  async cast(slot: number, water: Vec3, o: { cancelled: () => boolean; maxMs?: number; afterReel?: () => Promise<void> }): Promise<CastResult> {
    const loop = this.d.loop;
    const inv = this.d.inventory;
    const maxMs = o.maxMs ?? FISH_BITE_MS;
    if (inv.slots[slot]?.name !== FISH_ROD) return { bite: false, why: 'the rod is gone', ms: 0 };
    // the rod's slot is announced before every cast, selected or not: a server's equipment packet after the last reel
    // can move the model's selection where the server's did not move
    this.d.select(slot);
    loop.setCommand(lookAngles(this.eye(), { x: water.x + 0.5, y: water.y + 0.9, z: water.z + 0.5 }));
    await loop.waitTicks(3);
    if (this.out !== undefined && this.d.entities().has(this.out)) {
      // a hook left out while the hand was away: this use reels it in
      this.use(slot);
      await loop.waitTicks(5);
    }
    this.out = undefined;
    const before = new Set<bigint>();
    for (const e of this.d.entities().values()) if (e.type.endsWith(FISH_HOOK)) before.add(e.runtimeId);
    let bitten: bigint | undefined;
    let bitAt = 0;
    const off = this.d.source.on('entity_event', (raw) => {
      const p = raw as unknown as HookEvent;
      if (String(p.event_id) === 'fish_hook_hook') {
        bitten = BigInt(p.runtime_entity_id);
        bitAt = Date.now();
      }
    });
    const t0 = Date.now();
    const hand = (): boolean => inv.selected === slot && inv.slots[slot]?.name === FISH_ROD;
    try {
      if (!this.use(slot)) return { bite: false, why: 'the rod is gone', ms: 0 };
      this.stats.casts++;
      let h: EntityInfo | undefined;
      while (!h && Date.now() - t0 < HOOK_MS) {
        await loop.waitTicks(1);
        h = this.hook(before);
      }
      if (!h) return { bite: false, why: 'no hook', ms: Date.now() - t0 };
      const id = h.runtimeId;
      let at: Vec3 | undefined;
      let looked = false;
      /** The hand left the rod during the cast (a hold of the watcher's): the server takes the hook in. */
      let left = false;
      for (;;) {
        await loop.waitTicks(1);
        const ms = Date.now() - t0;
        if (at === undefined && ms >= 1000) at = { ...(this.d.entities().get(id)?.pos ?? h.pos) };
        if (bitten !== undefined && bitten !== id) bitten = undefined; // another's hook
        if (bitten === id && hand()) break;
        // (a hold has the hand: measured on BDS, the server takes the hook in as the hand leaves the rod; a bite the hand
        // was away for is lost after a moment)
        if (!hand()) left = true;
        if (bitten === id && Date.now() - bitAt > BITE_LOST_MS) bitten = undefined;
        if (o.cancelled()) {
          this.reel(slot, id);
          return { bite: false, why: 'cancelled', ms, ...(at ? { hook: at } : {}) };
        }
        if (!this.d.entities().has(id)) return { bite: false, why: left ? 'the hand left the rod' : 'the hook is gone', ms, ...(at ? { hook: at } : {}) };
        if (inv.slots[slot]?.name !== FISH_ROD) {
          this.out = id;
          return { bite: false, why: 'the rod is gone', ms, ...(at ? { hook: at } : {}) };
        }
        if (!looked && ms >= FISH_WATER_MS && this.d.cells) {
          looked = true;
          const p = this.d.entities().get(id)?.pos;
          if (p && !hookInWater(this.d.cells, p)) {
            this.reel(slot, id);
            this.stats.dry++;
            return { bite: false, why: 'not in the water', ms, hook: { ...p } };
          }
        }
        if (ms > maxMs) {
          this.reel(slot, id);
          this.stats.empty++;
          return { bite: false, why: 'no bite', ms, ...(at ? { hook: at } : {}) };
        }
      }
      this.reel(slot, id);
      this.stats.bites++;
      if (o.afterReel) {
        await loop.waitTicks(1);
        await o.afterReel();
      }
      return { bite: true, ms: bitAt - t0, ...(at ? { hook: at } : {}) };
    } finally {
      off();
    }
  }

  /** The reel: the rod's use, when the hand holds it; else the hook is left for the next cast to reel in. */
  private reel(slot: number, id: bigint): void {
    if (this.d.inventory.slots[slot]?.name === FISH_ROD && this.d.inventory.selected === slot) this.use(slot);
    else {
      this.out = id;
      this.log.info('fish: the rod is not in the hand to reel in (the next cast reels the hook in)');
    }
  }
}
