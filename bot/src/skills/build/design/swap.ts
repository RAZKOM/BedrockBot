// Swapping a design's block kinds (Track DG6, decision 0170 addendum 4, docs/build.md "The bill and swapping block
// kinds"): every cell of one kind replaced by another, as a new version, with no call. The pure half: a block's family
// (its material and its shape: `stone_brick` + `stairs`), the same shape of another material
// (`cobbled_deepslate_stairs` with `stone_bricks` -> `stone_brick_stairs`), the states the new kind keeps (a stair's
// facing, a slab's half, a log's axis: the states the palette gives it with that value), the answer with its legend and
// site blocks swapped, the stored kind closest to a missing one (`!design swap <name> stored`), and the kinds the
// screen offers.
//
// Naming a material's full block (`cobblestone`, `stone_bricks`, `oak_planks`) swaps its building shapes with it (the
// block, stairs, slabs, walls, fences and fence gates of that material, each for the same shape of the new one where it
// has one); naming a shape (`cobblestone_stairs`) swaps that kind alone.
import { bedrockNameOf, type BlockSchema } from '../formats/java.ts';
import type { LegendValue } from './presets.ts';
import { blockId, type BuildBlock } from '../types.ts';
import type { DesignAnswer } from './answer.ts';

/** A block's shape (the suffix of its name, `block` for a full block). */
export type Shape = string;

/** A block's family: its material's stem and its shape (`stone_brick` + `stairs`). */
export interface Family {
  stem: string;
  shape: Shape;
}

/** The shapes a material's full block takes with it in a swap. */
export const FAMILY_SHAPES: ReadonlySet<Shape> = new Set(['block', 'stairs', 'slab', 'double_slab', 'wall', 'fence', 'fence_gate']);

/** Bedrock's names that break the pattern (name -> family). */
const ODD: Readonly<Record<string, Family>> = {
  stone_stairs: { stem: 'cobblestone', shape: 'stairs' },
  normal_stone_stairs: { stem: 'stone', shape: 'stairs' },
  normal_stone_slab: { stem: 'stone', shape: 'slab' },
  normal_stone_double_slab: { stem: 'stone', shape: 'double_slab' },
  prismarine_bricks_stairs: { stem: 'prismarine_brick', shape: 'stairs' },
  end_brick_stairs: { stem: 'end_stone_brick', shape: 'stairs' },
  end_bricks: { stem: 'end_stone_brick', shape: 'block' },
  purpur_block: { stem: 'purpur', shape: 'block' },
  quartz_block: { stem: 'quartz', shape: 'block' },
  wooden_door: { stem: 'oak', shape: 'door' },
  trapdoor: { stem: 'oak', shape: 'trapdoor' },
  wooden_button: { stem: 'oak', shape: 'button' },
  wooden_pressure_plate: { stem: 'oak', shape: 'pressure_plate' },
  fence_gate: { stem: 'oak', shape: 'fence_gate' },
};
const ODD_BACK = new Map(Object.entries(ODD).map(([n, f]) => [`${f.stem}|${f.shape}`, n] as const));

const SHAPE_RE = /^(.+)_(double_slab|slab|stairs|wall|fence_gate|fence|trapdoor|door|button|pressure_plate|log|wood|planks|stained_glass_pane|stained_glass|glazed_terracotta|terracotta|concrete_powder|concrete|wool|carpet)$/;

/** A block's family (`stone_brick_stairs` -> stone_brick + stairs; `oak_planks` -> oak + block; `white_wool` -> white + wool). */
export function familyOf(name: string): Family {
  const n = blockId(name);
  const odd = ODD[n];
  if (odd) return odd;
  const m = SHAPE_RE.exec(n);
  if (m) return m[2] === 'planks' ? { stem: m[1]!, shape: 'block' } : { stem: m[1]!, shape: m[2]! };
  if (n.endsWith('_bricks')) return { stem: n.slice(0, -1), shape: 'block' };
  if (n.endsWith('_tiles')) return { stem: n.slice(0, -1), shape: 'block' };
  return { stem: n, shape: 'block' };
}

/** The block of `stem`'s material in `shape` the palette has (`stone_brick`, `stairs` -> `stone_brick_stairs`), or none. */
export function memberOf(stem: string, shape: Shape, schema: BlockSchema): string | undefined {
  const odd = ODD_BACK.get(`${stem}|${shape}`);
  const tries = odd ? [odd] : [];
  if (shape === 'block') tries.push(`${stem}s`, stem, `${stem}_planks`, `${stem}_block`);
  else tries.push(`${stem}_${shape}`);
  return tries.find((t) => schema.has(t) && familyOf(t).shape === shape);
}

/** A block named in words or as an id (`cobbled deepslate stairs`, `minecraft:stone_bricks`, a Java name) as a palette id. */
export function blockNamed(words: string, schema: BlockSchema): string | undefined {
  const id = blockId(words.trim().replace(/\s+/g, '_'));
  if (schema.has(id)) return id;
  const b = bedrockNameOf(id);
  if (schema.has(b)) return b;
  // a plural typed for a singular block (`lanterns`), or the other way round
  for (const t of [id.replace(/s$/, ''), `${id}s`]) if (schema.has(t)) return t;
  return undefined;
}

/** The states of `states` the block `name` has with that value (the rest dropped: the new kind cannot carry them). */
export function keptStates(name: string, states: Readonly<Record<string, unknown>> | undefined, schema: BlockSchema): Record<string, string | number | boolean> | undefined {
  if (!states) return undefined;
  const def = schema.get(blockId(name));
  if (!def) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(states)) {
    const d = def.get(k);
    if (!d) continue;
    const val = typeof v === 'boolean' ? (v ? 1 : 0) : v;
    if ((typeof val === 'string' || typeof val === 'number') && d.values.includes(val)) out[k] = v as string | number | boolean;
  }
  return Object.keys(out).length ? out : undefined;
}

/** What a swap does: each kind of the design to its new kind, and the kinds it named that have no match. */
export interface SwapPlan {
  map: Map<string, string>;
  /** Kinds of the family that stay (the new material has no such shape): `cobblestone_wall (no stone wall)`. */
  kept: string[];
}

/**
 * The kinds `from` names in a design whose block kinds are `kinds`, each to its kind of `to` (see the header); a string
 * says why there is none.
 */
export function swapPlan(from: string, to: string, kinds: ReadonlySet<string>, schema: BlockSchema): SwapPlan | string {
  const f = blockNamed(from, schema);
  if (!f) return `"${from}" is no block I know (a block id, or its name in words: cobbled deepslate stairs)`;
  const t = blockNamed(to, schema);
  if (!t) return `"${to}" is no block I know (a block id, or its name in words: stone brick stairs)`;
  if (f === t) return `${f} with itself changes nothing`;
  const ff = familyOf(f);
  const tf = familyOf(t);
  const map = new Map<string, string>();
  const kept: string[] = [];
  if (ff.shape === 'block' && tf.shape === 'block') {
    for (const k of kinds) {
      const kf = familyOf(k);
      if (k !== f && (kf.stem !== ff.stem || !FAMILY_SHAPES.has(kf.shape))) continue;
      const n = k === f ? t : memberOf(tf.stem, kf.shape, schema);
      if (n) map.set(k, n);
      else kept.push(k);
    }
  } else {
    // one shape: the kind itself (a slab's double too), to the same shape of `to`'s material, or `to` itself
    const same = (shape: Shape): string | undefined => (tf.shape === shape ? (shape === ff.shape ? t : memberOf(tf.stem, shape, schema)) : memberOf(tf.stem, shape, schema));
    for (const k of kinds) {
      const kf = familyOf(k);
      if (k === f) map.set(k, same(ff.shape) ?? t);
      else if (ff.shape === 'slab' && kf.shape === 'double_slab' && kf.stem === ff.stem) {
        const d = memberOf(tf.stem, 'double_slab', schema);
        if (d) map.set(k, d);
        else kept.push(k);
      }
    }
  }
  if (!map.size) return kept.length ? `${tf.stem.replace(/_/g, ' ')} has no ${kept.map((k) => familyOf(k).shape.replace(/_/g, ' ')).join(', ')} to swap ${from} for` : `the design has no ${f.replace(/_/g, ' ')}`;
  return { map, kept };
}

/** Which part a swap changes. */
export type SwapPart = 'all' | 'structure' | 'site';

/** An answer with its kinds swapped (legend and site blocks), its states kept where the new kind has them. */
export function swapAnswer(a: DesignAnswer, map: ReadonlyMap<string, string>, part: SwapPart, schema: BlockSchema): DesignAnswer {
  const one = (v: LegendValue): LegendValue => {
    const name = blockId(typeof v === 'string' ? v : v.name);
    const to = map.get(name);
    if (!to) return v;
    const states = typeof v === 'string' ? undefined : keptStates(to, v.states, schema);
    return states ? { name: to, states } : to;
  };
  const out: DesignAnswer = JSON.parse(JSON.stringify(a)) as DesignAnswer;
  if (part !== 'site' && out.structure.legend) for (const k of Object.keys(out.structure.legend)) out.structure.legend[k] = one(out.structure.legend[k]!);
  if (part !== 'structure' && out.site) {
    for (const f of out.site.fill ?? []) f.block = one(f.block);
    for (const s of out.site.set ?? []) s.block = one(s.block);
    // (Track RF14, F2: the level's and the footing's kinds too, so a change made from this version keeps them)
    for (const lv of out.site.level ?? []) {
      const fill = lv.block ?? 'dirt';
      if (lv.top !== undefined) lv.top = one(lv.top);
      if (one(fill) !== fill) lv.block = one(fill);
    }
    for (const f of out.site.footing ?? []) f.block = one(f.block);
  }
  return out;
}

/**
 * Track RF14 (F2): a saved design's site work with its kinds swapped (none with `only structure`), cell for cell as it was
 * made: a swap changes kinds only, so the site work is never worked out again from the answer (its `level` and
 * `footing` read the ground, which a swap must not need).
 */
export function swapSite(blocks: readonly BuildBlock[], map: ReadonlyMap<string, string>, part: SwapPart, schema: BlockSchema): BuildBlock[] {
  if (part === 'structure') return blocks.map((b) => ({ ...b }));
  return blocks.map((b) => {
    const to = map.get(blockId(b.name));
    if (!to) return { ...b };
    const states = keptStates(to, b.states, schema);
    return { pos: b.pos, name: to, ...(states ? { states } : {}) };
  });
}

/** How alike two stems are: the words they share (`cobbled_deepslate` and `deepslate_brick`: 1). */
export function closeness(a: string, b: string): number {
  const w = new Set(a.split('_'));
  return b.split('_').filter((x) => w.has(x)).length;
}

/** A stored kind offered for a missing one: its id and how many the bot has (carried and at home). */
export interface Offer {
  block: string;
  have: number;
}

/**
 * The stored kinds of `block`'s shape, closest first then the most held (`have` is what is left after the design's own
 * need of it), those holding `need` or more first; a full block needs a shared word (lantern is no swap for cobblestone).
 */
export function storedOffers(block: string, need: number, stock: ReadonlyMap<string, number>, schema: BlockSchema, used: ReadonlyMap<string, number> = new Map(), max = 6): Offer[] {
  const f = familyOf(block);
  const out: (Offer & { c: number })[] = [];
  for (const [name0, n0] of stock) {
    const name = blockId(name0);
    if (name === block || !schema.has(name)) continue;
    const nf = familyOf(name);
    if (nf.shape !== f.shape) continue;
    const c = closeness(f.stem, nf.stem);
    if (f.shape === 'block' && c === 0) continue;
    const have = n0 - (used.get(name) ?? 0);
    if (have <= 0) continue;
    out.push({ block: name, have, c });
  }
  out.sort((x, y) => Number(y.have >= need) - Number(x.have >= need) || y.c - x.c || y.have - x.have || x.block.localeCompare(y.block));
  return out.slice(0, max).map(({ block: b, have }) => ({ block: b, have }));
}

/** Every block of the palette in a shape (the screen's "any kind of that family"), sorted; at most `max`. */
export function shapeKinds(shape: Shape, schema: BlockSchema, max = 120): string[] {
  const out: string[] = [];
  for (const n of schema.keys()) if (familyOf(n).shape === shape && !/^(waxed_|exposed_|weathered_|oxidized_)/.test(n) && !n.includes('_double_')) out.push(n);
  return out.sort().slice(0, max);
}
