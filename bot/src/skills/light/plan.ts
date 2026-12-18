// Track LT1 (docs/light.md, decision 0174): the torches that light an area. Everything here is pure.
//
//   targets    the spawn spots of the area a hostile could spawn on now (spawn.ts darkSpots, at night: the block light)
//   places     every cell of the area a torch can go: on a floor (a whole, solid top under it), on a post (a fence or a
//              wall under it) or on a wall (a solid full cube beside it, the torch at the feet or the head of a floor
//              beside the wall). Never in or next to redstone or a machine part (dust, repeaters, comparators,
//              observers, pistons, hoppers, droppers, rails, levers, buttons, plates, a door on a circuit, a cooker
//              in a machine, ...: `machineCells`), never on farmland, in a crop or over farmland, never in water,
//              never where someone stands (`avoid`)
//   cover      each place's own light reaches some targets (a flood fill from it, its light 14, through the world as it
//              is); the fewest places that reach every target: the greedy set cover (the place that lights the most
//              targets not yet lit, a wall before a post before a floor when they tie), then the torches no target
//              needs are dropped. Floor places on every other cell first, all of them only when a target is left
//              (`sparse`). A target no place reaches is left (said)
import type { Vec3 } from '../../world/types.ts';
import type { BlockFace } from '../place/face.ts';
import { spread, type BlockAt, type LightBlock, type LightGrid } from './model.ts';
import { SAFE_LIGHT, darkSpots, openCell, spawnFloor, wholeTop } from './spawn.ts';

/** A torch's light (Bedrock: 14). */
export const TORCH_LIGHT = 14;
/** The largest area `!light` plans (cells of its box). */
export const LIGHT_MAX_CELLS = 128 * 128 * 48;

export type SpotKind = 'wall' | 'post' | 'floor';

/** One torch: its cell, what holds it, the face of the holder clicked to place it, its state for a /setblock. */
export interface TorchSpot {
  p: Vec3;
  kind: SpotKind;
  support: Vec3;
  /** The face of `support` clicked (place.ts PlaceOptions.face: the torch goes at support + offset(face)). */
  face: BlockFace;
  /** Bedrock's `torch_facing_direction` of the torch (top, or the side its wall is on). */
  facing: 'top' | 'north' | 'south' | 'east' | 'west';
  /** Targets this torch lights that no other chosen torch does (for the lines). */
  lights: number;
}

export interface LightPlan {
  /** Spawn spots in the area (a mob fits, on a spawn floor). */
  spots: number;
  /** Of those, dark enough for a hostile at night (block light at most SPAWN_RULE.maxBlockLight). */
  dark: Vec3[];
  /** Of those, dark enough by day as well (under a roof). */
  darkDay: number;
  torches: TorchSpot[];
  /** Dark spots no allowed place lights. */
  unlit: Vec3[];
  /** Places left out, by why (`next to redstone`, `farmland`, ...). */
  skipped: Record<string, number>;
  /** Places looked at. */
  places: number;
}

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** Redstone and machine parts: a torch never goes in, on or next to one (26 neighbours). */
const MACHINE =
  /^(redstone_wire|(un)?powered_repeater|(un)?powered_comparator|observer|(sticky_)?piston|(sticky_)?piston_arm_collision|moving_block|hopper|dropper|dispenser|crafter|(golden|detector|activator)?_?rail|lever|redstone_(torch|block|lamp)|unlit_redstone_torch|lit_redstone_lamp|daylight_detector(_inverted)?|target|tripwire_hook|trip_wire|tripwire|note_block|(calibrated_)?sculk_sensor|trapped_chest|lightning_rod|copper_bulb|.*_copper_bulb|.*_button|.*_pressure_plate|redstone_ore|lit_redstone_ore|comparator|repeater)$/;
/** Doors, trapdoors and gates: part of a circuit when a machine part touches them. */
const OPENER = /(_door|_trapdoor|_fence_gate|^iron_door|^iron_trapdoor)$/;
/** Crops and plants of a farm: no torch in them. */
const CROP = /^(wheat|carrots|potatoes|beetroot|melon_stem|pumpkin_stem|attached_.*_stem|nether_wart|torchflower_crop|pitcher_crop|sweet_berry_bush|reeds|sugar_cane|cocoa|bamboo|bamboo_sapling|cactus)$/;
const COOKERS = /^(lit_)?(furnace|smoker|blast_furnace)$/;
/** A post a torch stands on (its top clicked): a fence, a wall, a pane, iron bars (measured on BDS: Track RF26). */
const POST = /(_fence|_wall|glass_pane)$|^(cobblestone_wall|mossy_cobblestone_wall|iron_bars)$/;
/**
 * Track RF26 (Realm check 27: 7 torches refused on grass_path): floors BDS 1.26 refuses a floor torch on, measured
 * block by block with the bot's own click (bot/test/e2e/light-support.test.ts, docs/light.md "Torch supports"):
 * a path, farmland, a shulker box, chests, a lectern, a composter, a cauldron, an enchanting table, a stonecutter, a
 * daylight sensor, a carpet, a campfire, leaves, scaffolding, a snow layer, a bottom slab, stairs right way up, a
 * trapdoor. Some are spawn floors or whole on top, so the shape alone does not say it.
 */
export const NO_TORCH_FLOOR = /^(grass_path|dirt_path|farmland|.*shulker_box|chest|trapped_chest|ender_chest|lectern|composter|cauldron|enchanting_table|stonecutter_block|daylight_detector(_inverted)?|.*_carpet|carpet|(soul_)?campfire|.*leaves|scaffolding|snow_layer)$/;
/**
 * Floors BDS takes a torch on though mobs do not spawn there (measured, Track RF26): glass, tinted and stained glass,
 * honey, stairs upside down (their whole top).
 */
const TORCH_ONLY_FLOOR = /(^|_)glass$|^honey_block$|_stairs$/;

export function isMachinePart(b: Pick<LightBlock, 'name'> | undefined): boolean {
  return !!b && MACHINE.test(bare(b.name));
}

export interface PlanInput {
  blockAt: BlockAt;
  /** The area (inclusive). */
  box: { min: Vec3; max: Vec3 };
  /** The light now (model.ts computeLight over the box). */
  grid: LightGrid;
  /** Cells next to a hopper minecart and other machine parts the blocks do not show (entities). */
  machineCells?: readonly Vec3[];
  /** Extra places a torch must not go (a player's build site; a cell the job found refused or out of reach), with why. */
  avoid?: (p: Vec3, spot: Pick<TorchSpot, 'kind' | 'support'>) => string | undefined;
}

const N6: readonly Vec3[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
];
const SIDES: readonly { d: Vec3; dir: 'east' | 'west' | 'south' | 'north' }[] = [
  { d: { x: 1, y: 0, z: 0 }, dir: 'east' },
  { d: { x: -1, y: 0, z: 0 }, dir: 'west' },
  { d: { x: 0, y: 0, z: 1 }, dir: 'south' },
  { d: { x: 0, y: 0, z: -1 }, dir: 'north' },
];
const OPP: Readonly<Record<string, BlockFace>> = { east: 'west', west: 'east', south: 'north', north: 'south' };
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/**
 * Bedrock's `torch_facing_direction` of a torch on a wall that lies `dir` of it: the wall's side (measured on BDS: a
 * torch set `east` with its wall to the west drops at once; the builder's states.ts reads it the same way).
 */
export function wallFacing(dir: 'east' | 'west' | 'south' | 'north'): TorchSpot['facing'] {
  return dir;
}

/** A solid, full, opaque cube a wall torch holds on (stone, planks; never glass, leaves, a chest or a slab). */
export function wallBlock(b: LightBlock | undefined): boolean {
  if (b?.boxes.length !== 1) return false;
  const x = b.boxes[0]!;
  const full = x[0] <= 0.001 && x[1] <= 0.001 && x[2] <= 0.001 && x[3] >= 0.999 && x[4] >= 0.999 && x[5] >= 0.999;
  const n = bare(b.name);
  return full && !/(glass|leaves|ice|slime|honey|_slab|shulker_box|chest|barrel|spawner|scaffolding|magma)/.test(n) && !COOKERS.test(n) && !isMachinePart(b);
}

/**
 * A floor a torch stands on (its top clicked), as BDS takes one (Track RF26, measured: NO_TORCH_FLOOR): a spawn floor
 * or a whole solid top, glass and honey too, never a floor the server refuses. A fence, a wall, a pane: `torchPost`.
 */
export function torchFloor(b: LightBlock | undefined): boolean {
  if (!b) return false;
  const n = bare(b.name);
  if (NO_TORCH_FLOOR.test(n) || POST.test(n)) return false;
  if (TORCH_ONLY_FLOOR.test(n) && (wholeTop(b) || n === 'honey_block')) return true;
  return spawnFloor(b) || (wholeTop(b) && wallBlock(b));
}

/** A post a torch stands on (a fence, a wall, a pane, iron bars). */
export function torchPost(b: Pick<LightBlock, 'name'> | undefined): boolean {
  return !!b && POST.test(bare(b.name));
}

/**
 * Why no torch may go in cell `p` (held by `support`), or undefined: a machine part in or next to it (26 cells) or as
 * its holder, a crop or farmland, water.
 */
export function torchBlocked(blockAt: BlockAt, p: Vec3, support: Vec3, machine: ReadonlySet<string>): string | undefined {
  const here = blockAt(p);
  if (!here || !openCell(here)) return 'taken';
  const n = bare(here.name);
  if (n !== 'air' && n !== 'cave_air') return 'taken';
  const below = blockAt({ x: p.x, y: p.y - 1, z: p.z });
  if (below && bare(below.name) === 'farmland') return 'farmland';
  const sup = blockAt(support);
  if (sup && (bare(sup.name) === 'farmland' || CROP.test(bare(sup.name)))) return 'farmland';
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (machine.has(key({ x: p.x + dx, y: p.y + dy, z: p.z + dz }))) return 'next to redstone';
  if (machine.has(key(support))) return 'next to redstone';
  return undefined;
}

/**
 * The machine cells of a box grown by 2: its redstone and machine parts, the doors, trapdoors and gates they touch
 * (doors on a circuit), cookers in a machine (a hopper over, under or into them, redstone on them), and `extra`.
 */
export function machineCells(blockAt: BlockAt, box: { min: Vec3; max: Vec3 }, extra: readonly Vec3[] = []): Set<string> {
  const out = new Set<string>(extra.map(key));
  const openers: Vec3[] = [];
  const cookers: Vec3[] = [];
  for (let y = box.min.y - 2; y <= box.max.y + 2; y++)
    for (let z = box.min.z - 2; z <= box.max.z + 2; z++)
      for (let x = box.min.x - 2; x <= box.max.x + 2; x++) {
        const p = { x, y, z };
        const b = blockAt(p);
        if (!b) continue;
        const n = bare(b.name);
        if (isMachinePart(b)) out.add(key(p));
        else if (OPENER.test(n)) openers.push(p);
        else if (COOKERS.test(n)) cookers.push(p);
      }
  const touches = (p: Vec3): boolean => N6.some((d) => out.has(key(add(p, d))));
  for (const p of [...openers, ...cookers]) if (touches(p)) out.add(key(p));
  // a door's other half
  for (const p of openers) if (out.has(key(p))) for (const d of [N6[4]!, N6[5]!]) if (OPENER.test(bare(blockAt(add(p, d))?.name ?? ''))) out.add(key(add(p, d)));
  return out;
}

/**
 * Every place a torch may go in the box, and the places left out by why. `sparse`: floor places on every other cell only
 * (x + z even; walls and posts all): a floor torch lights much what its neighbour's would, and half the places plan in
 * half the time.
 */
export function torchPlaces(input: PlanInput, machine: ReadonlySet<string>, sparse = false): { places: Omit<TorchSpot, 'lights'>[]; skipped: Record<string, number> } {
  const { blockAt, box } = input;
  const places: Omit<TorchSpot, 'lights'>[] = [];
  const skipped: Record<string, number> = {};
  const skip = (why: string): void => {
    skipped[why] = (skipped[why] ?? 0) + 1;
  };
  for (let y = box.min.y; y <= box.max.y; y++)
    for (let z = box.min.z; z <= box.max.z; z++)
      for (let x = box.min.x; x <= box.max.x; x++) {
        const p = { x, y, z };
        const here = blockAt(p);
        if (!here || !openCell(here) || !['air', 'cave_air'].includes(bare(here.name))) continue;
        const below = blockAt({ x, y: y - 1, z });
        const found: Omit<TorchSpot, 'lights'>[] = [];
        if (below && POST.test(bare(below.name))) found.push({ p, kind: 'post', support: { x, y: y - 1, z }, face: 'up', facing: 'top' });
        else if ((!sparse || ((x + z) & 1) === 0) && torchFloor(below)) found.push({ p, kind: 'floor', support: { x, y: y - 1, z }, face: 'up', facing: 'top' });
        // a wall torch at the feet or the head of a floor (a mob or the bot stands beside it)
        const floorUnder = (d: number): boolean => {
          const f = blockAt({ x, y: y - d, z });
          return wholeTop(f) && (d === 1 || openCell(blockAt({ x, y: y - 1, z })));
        };
        if (floorUnder(1) || floorUnder(2))
          for (const s of SIDES) {
            const sp = add(p, s.d);
            if (!wallBlock(blockAt(sp))) continue;
            found.push({ p, kind: 'wall', support: sp, face: OPP[s.dir]!, facing: wallFacing(s.dir) });
            break;
          }
        // one torch a cell: the wall first (it takes no floor), else the post or the floor
        for (const f of [...found].sort((u, v) => KIND_RANK[v.kind] - KIND_RANK[u.kind])) {
          const why = torchBlocked(blockAt, f.p, f.support, machine) ?? input.avoid?.(f.p, f);
          if (why) skip(why);
          else {
            places.push(f);
            break;
          }
        }
      }
  return { places, skipped };
}

const KIND_RANK: Readonly<Record<SpotKind, number>> = { wall: 2, post: 1, floor: 0 };

/**
 * The fewest torches (a greedy cover) whose light reaches SAFE_LIGHT at every dark spot of the box. Each place's
 * light is its own flood fill through the grid (a torch in an open cell; its light 14).
 */
export function planLight(input: PlanInput): LightPlan {
  const dk = darkSpots(input.blockAt, input.grid, input.box);
  const machine = machineCells(input.blockAt, input.box, input.machineCells ?? []);
  // the sparse places first; all of them only when a spot is left that they do not light
  const first = cover(input, dk, machine, true);
  return first.unlit.length ? cover(input, dk, machine, false) : first;
}

function cover(input: PlanInput, dk: ReturnType<typeof darkSpots>, machine: ReadonlySet<string>, sparse: boolean): LightPlan {
  const g = input.grid;
  const { places, skipped } = torchPlaces(input, machine, sparse);
  // the target of each grid cell (-1: none), and one reused level array
  const targetId = new Int32Array(g.block.length).fill(-1);
  dk.night.forEach((p, i) => (targetId[g.index(p)] = i));
  const level = new Uint8Array(g.block.length);
  const touched: number[] = [];
  const covers: Int32Array[] = [];
  for (const f of places) {
    if (dk.night.length === 0 || !g.inside(f.p)) {
      covers.push(new Int32Array(0));
      continue;
    }
    const i0 = g.index(f.p);
    // its own light alone: a flood fill (the cells it reaches, reset after)
    level[i0] = TORCH_LIGHT;
    touched.length = 0;
    spread(g, level, [i0], touched);
    touched.push(i0);
    const got: number[] = [];
    for (const i of touched) {
      if (level[i]! >= SAFE_LIGHT) {
        const t = targetId[i]!;
        if (t >= 0) got.push(t);
      }
      level[i] = 0;
    }
    covers.push(Int32Array.from(got));
  }
  // greedy cover, lazily: a place's gain only falls as targets get lit, so the top of the heap is checked again
  // before it is taken (ties: the wall before the post before the floor, then the order found)
  const lit = new Uint8Array(dk.night.length);
  const chosen: number[] = [];
  const gain = (k: number): number => {
    let n = 0;
    for (const t of covers[k]!) if (!lit[t]) n++;
    return n;
  };
  const heap = new GainHeap((a, b) => a.g - b.g || KIND_RANK[places[a.k]!.kind] - KIND_RANK[places[b.k]!.kind] || b.k - a.k);
  places.forEach((_, k) => {
    if (covers[k]!.length) heap.push({ k, g: covers[k]!.length });
  });
  for (let top = heap.pop(); top; top = heap.pop()) {
    const g1 = gain(top.k);
    if (g1 === 0) continue;
    if (g1 < top.g) {
      heap.push({ k: top.k, g: g1 });
      continue;
    }
    chosen.push(top.k);
    for (const t of covers[top.k]!) lit[t] = 1;
  }
  // drop a torch every target of which another chosen torch lights too (the last chosen first)
  const count = new Uint16Array(dk.night.length);
  for (const k of chosen) for (const t of covers[k]!) count[t]!++;
  const keep = new Set(chosen);
  for (const k of [...chosen].reverse()) {
    if (covers[k]!.every((t) => count[t]! >= 2)) {
      keep.delete(k);
      for (const t of covers[k]!) count[t]!--;
    }
  }
  const torches: TorchSpot[] = chosen.filter((k) => keep.has(k)).map((k) => ({ ...places[k]!, lights: covers[k]!.filter((t) => count[t] === 1).length }));
  const unlit = dk.night.filter((_, t) => !lit[t]);
  return { spots: dk.spots, dark: dk.night, darkDay: dk.day, torches, unlit, skipped, places: places.length };
}

/** A max-heap of places by gain (`cmp` > 0: a before b). */
class GainHeap {
  private readonly a: { k: number; g: number }[] = [];
  private readonly cmp: (a: { k: number; g: number }, b: { k: number; g: number }) => number;
  constructor(cmp: (a: { k: number; g: number }, b: { k: number; g: number }) => number) {
    this.cmp = cmp;
  }
  push(x: { k: number; g: number }): void {
    const a = this.a;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cmp(a[i]!, a[p]!) <= 0) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }
  pop(): { k: number; g: number } | undefined {
    const a = this.a;
    if (!a.length) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.cmp(a[l]!, a[m]!) > 0) m = l;
        if (r < a.length && this.cmp(a[r]!, a[m]!) > 0) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}
