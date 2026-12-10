// The checks a design passes before it is kept (docs/dev/design.md "The checks", decision 0170). Each failure is a
// line the repair round sends back to the model, positions in the site's frame (site.ts), so it can fix its answer.
// They hold for both parts: the structure (a preset or a new one) and the site work.
//
//   ids       every block id is a Bedrock block of the game's palette, every state one it has with a value it takes;
//             the builder places it (states.ts resolveBlocks: no liquids, no refused family, a door's or bed's two cells)
//   fits      every cell in the slice (x, z, the y range read)
//   apart     no site work block in a cell of the structure (the structure's own blocks and clear cells are its own)
//   built     no cell over or in a block a player built (terrain/classify.ts protect): never dug, never built into
//             (a site `fill` box leaves such a cell as it is: it fills free cells only)
//   liquids   nothing built into water or lava, nothing dug there
//   digs      no dug cell beside water or lava (the builder never digs there), none under sand or gravel that falls in
//   gravity   sand, gravel, concrete powder and anvils stand on a block that stays
//   support   no part floats: each group of touching blocks touches a solid block of the world that stays
//   order     a block clicked onto a face its states name (a log on its side, a stair, a slab, a torch) has a block at
//             one of those faces before it, the world's or one placed before (the site work goes in first)
//   way in    the dug-out space reaches the open air (the bot walks in to dig and to build)
//   lit       no dark floor inside: a cell a mob could spawn in under a roof (in the box of the structure's blocks and
//             clear cells) gets light from a light of the design (inside.ts; decision 0170 addendum 5)
//   doors     a door of the structure (or a fence gate), when it has one, is reached on foot from where the owner stood
//   bill      the blocks are what the bot can get (bill.ts billOf), or with `only what you carry` what it carries
//
// Natural blocks in a structure's cells (the stone of an underground wall the design lines with bricks) and in a site
// `set` box are dug first: the place planner leaves a cell holding another block as it is (`occupied`), so they join
// the dug cells. A site `fill` cell the ground already fills stays ground (no block, no dig).
import { plural } from '../../../chat/style.ts';
import { bedrockNameOf, blockSchema, type BlockSchema } from '../formats/java.ts';
import { DIR_VEC, itemsUsed, resolveBlocks, sameBlock, type Placement } from '../states.ts';
import { plainPlacement } from '../plan.ts';
import type { BlockFace } from '../../place/face.ts';
import { billNeeds, type Bill } from '../bill.ts';
import { blockId, MAX_BUILD_CELLS, type BuildBlock, type Cell } from '../types.ts';
import type { PlacedDesign } from './answer.ts';
import { afterWorld, darkInside, doorReach, spread } from './inside.ts';
import { columnIn, rowsOf, type SiteCell, type SiteSlice } from './site.ts';

/**
 * Blocks a design's structure places at most, and its site work, and the cells it digs: each is one build of the
 * builder (`!build design` builds the digs, the site work, then the structure), whose most is MAX_BUILD_CELLS (decision
 * 0170 addendum 5: 20 000 before; a house is a few hundred to a few thousand, a castle a hundred thousand).
 */
export const MAX_DESIGN_BLOCKS = MAX_BUILD_CELLS;
/** Examples a check names at most. */
const EXAMPLES = 3;

const GRAVITY_RE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|dragon_egg|scaffolding|pointed_dripstone|.*_concrete_powder|concrete_powder)$/;
/** Design blocks the bot walks through (a way into a dig-out may pass them). */
const PASSABLE_RE = /(door|trapdoor|fence_gate|torch|^ladder|sign|carpet|button|pressure_plate|rail|vine|^snow_layer)$/;
const LIQUID_RE = /^(flowing_)?(water|lava)$|^bubble_column$/;

export interface CheckDeps {
  slice: SiteSlice;
  /** The game's palette (default: the bot's version's). */
  schema?: BlockSchema | undefined;
  /** What the bot cannot get of a need (item -> count): each item short with why. */
  bill: (need: ReadonlyMap<string, number>) => { item: string; why: string }[];
}

export interface CheckResult {
  errors: string[];
  /** Not the model's to fix (cells not loaded, ...): said with the result. */
  notes: string[];
  /** World cells to dig before any block goes in (both parts), highest first. */
  digs: Cell[];
  /** What the blocks of both parts take, by item (the bill's need). */
  need: Map<string, number>;
  /** The structure's blocks placed (cells it fills, the doors' upper halves aside). */
  blocks: number;
  /** The site work's blocks to build (its `set` cells and the free cells of its `fill` boxes), after the digs. */
  site: BuildBlock[];
  /** decision 0170 addendum 5: the dark floor cells inside (world cells; the "lit" error's), for the bot's own torches. */
  dark?: Cell[];
}

const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
const SIX: readonly Cell[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
];
const add = (a: Cell, b: Cell): Cell => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: Cell, k: number): Cell => ({ x: a.x * k, y: a.y * k, z: a.z * k });
/** Where the block clicked for a face lies from the new block (the face's block is on its other side). */
const SIDE_OF: Readonly<Record<BlockFace, string>> = { up: 'bottom', down: 'top', east: 'west', west: 'east', south: 'north', north: 'south' };

/** A state value as the palette lists it (a boolean is a byte). */
function stateValue(v: unknown): string | number | undefined {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' || typeof v === 'number') return v;
  return undefined;
}

/** Problems of one block id and its states against the palette (none: it is a block the game knows). */
export function paletteErrors(name: string, states: Readonly<Record<string, unknown>> | undefined, schema: BlockSchema): string[] {
  const id = blockId(name);
  const def = schema.get(id);
  if (!def) {
    const bedrock = bedrockNameOf(id);
    const hint = bedrock !== id && schema.has(bedrock) ? ` (Bedrock calls it ${bedrock})` : '';
    return [`"${id}" is not a Bedrock block id${hint}`];
  }
  const out: string[] = [];
  for (const [k, raw] of Object.entries(states ?? {})) {
    const d = def.get(k);
    if (!d) {
      out.push(`${id} has no state "${k}" (its states: ${[...def.keys()].join(', ') || 'none'})`);
      continue;
    }
    const v = stateValue(raw);
    const ok = v !== undefined && (d.type === 'string' ? typeof v === 'string' : typeof v === 'number') && d.values.includes(v);
    if (!ok) out.push(`${id} state ${k}=${JSON.stringify(raw)} is not one of ${d.values.map((x) => JSON.stringify(x)).join(', ')}`);
  }
  return out;
}

/** decision 0170: what an `only what you carry` design needs beyond the carried counts. */
export function carriedShort(need: ReadonlyMap<string, number>, carried: ReadonlyMap<string, number>): { item: string; why: string }[] {
  return [...need].filter(([k, n]) => (carried.get(k) ?? 0) < n).map(([k, n]) => ({ item: k, why: `${n} needed, ${carried.get(k) ?? 0} carried (only what the bot carries)` }));
}

/** What a bill cannot get, as check lines. */
export function billShort(b: Pick<Bill, 'cannot'> | undefined): { item: string; why: string }[] {
  return (b?.cannot ?? []).map((x) => ({ item: x.item, why: `${x.n} it cannot get (${x.why})` }));
}

/** A list with its count and the first few examples: `3 cells (x 1 y 0 z 2, ...)`. */
function some(list: readonly string[]): string {
  return `${list.slice(0, EXAMPLES).join('; ')}${list.length > EXAMPLES ? `; +${list.length - EXAMPLES} more` : ''}`;
}

/** Run every check on a placed design. */
export function checkDesign(p: PlacedDesign, d: CheckDeps): CheckResult {
  const s = d.slice;
  const schema = d.schema ?? blockSchema();
  const errors: string[] = [];
  const notes: string[] = [];
  const local = (c: Cell): Cell => ({ x: c.x - s.origin.x, y: c.y - s.origin.y, z: c.z - s.origin.z });
  const at = (c: Cell): string => {
    const l = local(c);
    return `x ${l.x} y ${l.y} z ${l.z}`;
  };
  const read = (c: Cell): SiteCell | undefined => {
    const l = local(c);
    return s.read(l.x, l.y, l.z);
  };
  const inSlice = (c: Cell): boolean => {
    const l = local(c);
    return columnIn(s, l.x, l.z) && l.y >= s.low && l.y <= s.high;
  };
  const sitePlaces = p.site.places;
  const all: BuildBlock[] = [...p.places, ...sitePlaces];

  // ---- the size
  if (p.places.length > MAX_DESIGN_BLOCKS) errors.push(`the structure places ${plural(p.places.length, 'block')}: at most ${MAX_DESIGN_BLOCKS} (the builder's most for one build); make it smaller or hollow`);
  if (sitePlaces.length > MAX_DESIGN_BLOCKS) errors.push(`the site work places ${plural(sitePlaces.length, 'block')}: at most ${MAX_DESIGN_BLOCKS}`);
  if (all.length === 0 && p.clears.length === 0 && p.site.digs.length === 0) errors.push('the design places no block and digs nothing');

  // ---- ids and states (each kind once)
  if (schema) {
    const seen = new Set<string>();
    const bad: string[] = [];
    for (const b of all) {
      const k = `${b.name}|${JSON.stringify(b.states ?? {})}`;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const e of paletteErrors(b.name, b.states, schema)) if (!bad.includes(e)) bad.push(e);
    }
    errors.push(...bad.slice(0, 12));
    if (bad.length > 12) errors.push(`+${bad.length - 12} more id or state problems`);
  }
  if (all.some((b) => LIQUID_RE.test(blockId(b.name)))) errors.push('water and lava are no design blocks (the builder places solid blocks; leave liquids out)');
  const resolved = resolveBlocks(all.map((b) => ({ pos: b.pos, name: b.name, ...(b.states ? { states: b.states } : {}) })));
  const refusedBy = new Map<string, string[]>();
  for (const r of resolved.refused) {
    const why = `${blockId(r.block.name)}: ${r.reason}`;
    const l = refusedBy.get(why) ?? [];
    l.push(at(r.block.pos));
    refusedBy.set(why, l);
  }
  for (const [why, cells] of refusedBy) errors.push(`the builder cannot place ${why} (${some(cells)})`);

  // ---- in the slice
  const outside = [...all.map((b) => b.pos), ...p.clears, ...p.site.digs].filter((c) => !inSlice(c));
  if (outside.length) errors.push(`${plural(outside.length, 'cell')} ${outside.length === 1 ? 'lies' : 'lie'} outside the site (x 0..${s.side - 1}, z 0..${rowsOf(s) - 1}${s.inside ? ', the columns of the strip' : ''}, y ${s.low}..${s.high}): ${some(outside.map(at))}`);

  // ---- the two parts apart
  const structAt = new Map<string, BuildBlock>();
  for (const b of p.places) structAt.set(k3(b.pos), b);
  const clearSet = new Set(p.clears.map(k3));
  const overlap = sitePlaces.filter((b) => structAt.has(k3(b.pos)) || clearSet.has(k3(b.pos)));
  if (overlap.length) errors.push(`${overlap.length} site work blocks are in the structure's own cells (its blocks or clear boxes): ${some(overlap.map((b) => at(b.pos)))}; the site work goes round and under it`);

  // ---- the world under the design
  const digs = new Map<string, Cell>();
  const built: string[] = [];
  const wetBuild: string[] = [];
  const unknown: string[] = [];
  for (const b of p.places) {
    if (!inSlice(b.pos)) continue;
    const c = read(b.pos);
    if (!c) {
      unknown.push(at(b.pos));
      continue;
    }
    if (c.built) built.push(`${at(b.pos)} (${c.name})`);
    else if (c.liquid) wetBuild.push(`${at(b.pos)} (${c.liquid})`);
    else if (!c.free && !sameBlock(blockId(b.name), c.name)) digs.set(k3(b.pos), b.pos);
  }
  // the site work's blocks: `fill` only where the cell is free, `set` anywhere (a natural block there dug first)
  const site: BuildBlock[] = [];
  for (const b of sitePlaces) {
    if (!inSlice(b.pos) || structAt.has(k3(b.pos)) || clearSet.has(k3(b.pos))) continue;
    const c = read(b.pos);
    const block: BuildBlock = { pos: b.pos, name: b.name, ...(b.states ? { states: b.states } : {}) };
    if (!c) {
      unknown.push(at(b.pos));
      site.push(block);
      continue;
    }
    if (c.liquid) {
      wetBuild.push(`${at(b.pos)} (${c.liquid})`);
      continue;
    }
    if (b.mode === 'fill') {
      if (c.free) site.push(block);
      continue; // (the ground's own block, or a player's, stays)
    }
    if (c.built) {
      built.push(`${at(b.pos)} (${c.name})`);
      continue;
    }
    if (!c.free && !sameBlock(blockId(b.name), c.name)) digs.set(k3(b.pos), b.pos);
    site.push(block);
  }
  const siteAt = new Map<string, BuildBlock>();
  for (const b of site) siteAt.set(k3(b.pos), b);
  const placeAt = new Map<string, BuildBlock>([...siteAt, ...structAt]);
  const liquidCells: string[] = [];
  const dugSet = new Set<string>();
  for (const c0 of [...p.clears, ...p.site.digs]) {
    if (!inSlice(c0) || dugSet.has(k3(c0))) continue;
    dugSet.add(k3(c0));
    if (placeAt.has(k3(c0))) continue; // (a block goes in: its cell is dug only when the world's block is another)
    const c = read(c0);
    if (!c) {
      unknown.push(at(c0));
      continue;
    }
    if (c.built) built.push(`${at(c0)} (${c.name})`);
    else if (c.liquid) liquidCells.push(`${at(c0)} (${c.liquid})`);
    else if (!c.free) digs.set(k3(c0), c0);
  }
  if (built.length) errors.push(`${plural(built.length, 'cell')} ${built.length === 1 ? 'is' : 'are'} ${built.length === 1 ? 'a block' : 'blocks'} a player built, which a design never digs, replaces or builds into: ${some(built)}`);
  if (wetBuild.length) errors.push(`${plural(wetBuild.length, 'cell')} to build ${wetBuild.length === 1 ? 'is' : 'are'} water or lava (the builder does not build into liquids): ${some(wetBuild)}`);
  if (liquidCells.length) errors.push(`${plural(liquidCells.length, 'cell')} to dig ${liquidCells.length === 1 ? 'is' : 'are'} water or lava (the builder does not dig liquids): ${some(liquidCells)}`);
  if (unknown.length) notes.push(`${plural(unknown.length, 'cell')} ${unknown.length === 1 ? 'was' : 'were'} not loaded when it was checked`);
  // the digs: never beside water or lava (the builder leaves those), never under a block that falls in
  const wet: string[] = [];
  const falls: string[] = [];
  for (const c of digs.values()) {
    for (const o of SIX) {
      const n = add(c, o);
      if (digs.has(k3(n))) continue;
      const w = read(n);
      if (w?.liquid && !placeAt.has(k3(n))) {
        wet.push(`${at(c)} beside ${w.liquid} at ${at(n)}`);
        break;
      }
    }
    const up = { x: c.x, y: c.y + 1, z: c.z };
    const u = read(up);
    if (u?.gravity && !digs.has(k3(up)) && !u.built) falls.push(`${u.name} at ${at(up)} over ${at(c)}`);
  }
  if (wet.length) errors.push(`${plural(wet.length, 'cell')} to dig ${wet.length === 1 ? 'touches' : 'touch'} water or lava, which the builder never digs beside (and the water would flood in): ${some(wet)}; keep a wall of the world's blocks between`);
  if (falls.length) errors.push(`${plural(falls.length, 'cell')} to dig ${falls.length === 1 ? 'is' : 'are'} under sand or gravel that would fall in: ${some(falls)}`);

  // ---- what stays after the build: solid world blocks not dug, and the design's blocks
  const stays = (c: Cell): boolean => {
    if (placeAt.has(k3(c))) return true;
    if (digs.has(k3(c)) || dugSet.has(k3(c))) return false;
    const w = read(c);
    return !!w && w.solid;
  };
  // gravity blocks stand on something
  const loose: string[] = [];
  for (const b of placeAt.values()) {
    if (!GRAVITY_RE.test(blockId(b.name))) continue;
    if (!stays({ x: b.pos.x, y: b.pos.y - 1, z: b.pos.z })) loose.push(`${blockId(b.name)} at ${at(b.pos)}`);
  }
  if (loose.length) errors.push(`${plural(loose.length, 'block')} that fall${loose.length === 1 ? 's' : ''} (sand, gravel, concrete powder, anvils) ${loose.length === 1 ? 'has' : 'have'} nothing under ${loose.length === 1 ? 'it' : 'them'}: ${some(loose)}`);
  // no part floats: groups of touching blocks (both parts), each touching a world block that stays
  const groupOf = new Map<string, number>();
  let groups = 0;
  const floating: string[] = [];
  let floatingBlocks = 0;
  for (const b of placeAt.values()) {
    const k = k3(b.pos);
    if (groupOf.has(k)) continue;
    const g = groups++;
    const queue: Cell[] = [b.pos];
    groupOf.set(k, g);
    let held = false;
    let n = 0;
    while (queue.length) {
      const c = queue.pop()!;
      n++;
      for (const o of SIX) {
        const q = add(c, o);
        const qk = k3(q);
        if (placeAt.has(qk)) {
          if (!groupOf.has(qk)) {
            groupOf.set(qk, g);
            queue.push(q);
          }
        } else if (!held && !digs.has(qk) && !dugSet.has(qk)) {
          const w = read(q);
          if (!w || w.solid) held = true; // (a cell not loaded is not called floating)
        }
      }
    }
    if (!held) {
      floating.push(`${n} block${n === 1 ? '' : 's'} round ${at(b.pos)} (${blockId(b.name)})`);
      floatingBlocks += n;
    }
  }
  if (floating.length) errors.push(`${floatingBlocks} blocks float: nothing of the world that stays is under or beside them (${some(floating)}); every part must touch the ground or a block that stays`);
  // an order to place them in: a block clicked onto a face of a neighbour its states name (a log on its side, a stair, a
  // slab, a torch, a door) needs a block at one of those faces before it, the world's or one placed before; the site
  // work goes in before the structure (a plain block goes on any face or on a scaffold: the support rule covers it)
  const plOf = new Map(resolved.cells.map((c) => [k3(c.block.pos), c.placement] as const));
  const ready = new Set<string>();
  const holds = (c: Cell): boolean => ready.has(k3(c)) || (!placeAt.has(k3(c)) && !digs.has(k3(c)) && !dugSet.has(k3(c)) && !!read(c)?.solid);
  const unordered: string[] = [];
  for (const part of [siteAt, structAt]) {
    let todo: { b: BuildBlock; pl: Placement }[] = [];
    for (const b of part.values()) {
      const pl = plOf.get(k3(b.pos));
      const w = read(b.pos);
      const there = !!w && !digs.has(k3(b.pos)) && sameBlock(blockId(b.name), w.name);
      if (!pl || plainPlacement(pl) || there) ready.add(k3(b.pos));
      else todo.push({ b, pl });
    }
    for (let changed = true; changed && todo.length; ) {
      changed = false;
      todo = todo.filter(({ b, pl }) => {
        if (!pl.need.faces.some((f) => holds(add(b.pos, scale(DIR_VEC[f], -1))))) return true;
        ready.add(k3(b.pos));
        changed = true;
        return false;
      });
    }
    for (const { b, pl } of todo) unordered.push(`${blockId(b.name)} at ${at(b.pos)} (needs a block on its ${[...new Set(pl.need.faces.map((f) => SIDE_OF[f]))].join(' or ')} side first)`);
  }
  if (unordered.length) errors.push(`${plural(unordered.length, 'block')} ${unordered.length === 1 ? 'has' : 'have'} nothing to be placed against: the builder places ${unordered.length === 1 ? 'it' : 'each'} by clicking the face of a neighbour its states name, and none of those neighbours is there before it (${some(unordered)}); start such a row from a block that is there (a log laid along x needs one at its east or west end, a stair or a slab one under it or beside it), or use a plain block`);

  // ---- a dig-out's way in: its open space reaches the open air
  const dugCells = [...p.clears, ...p.site.digs];
  if (dugCells.length) {
    const open = (c: Cell): boolean => {
      const b = placeAt.get(k3(c));
      if (b) return PASSABLE_RE.test(blockId(b.name));
      if (dugSet.has(k3(c)) || digs.has(k3(c))) return true;
      const w = read(c);
      return !!w && w.free;
    };
    const outside2 = (c: Cell): boolean => {
      const l = local(c);
      const g = s.ground[l.z * s.side + l.x];
      return g !== undefined && l.y >= g;
    };
    const start = dugCells.filter((c) => inSlice(c) && open(c));
    const seen = new Set(start.map(k3));
    const queue = [...start];
    let out = false;
    let steps = 0;
    while (queue.length && !out && steps < 200_000) {
      const c = queue.shift()!;
      steps++;
      if (outside2(c)) {
        out = true;
        break;
      }
      for (const o of SIX) {
        const q = add(c, o);
        const qk = k3(q);
        if (seen.has(qk) || !inSlice(q)) continue;
        seen.add(qk);
        if (open(q)) queue.push(q);
      }
    }
    if (start.length && !out) errors.push('the dug-out space has no way in from the open air: dig an entrance to the surface (a stair of 1-block steps, 2 cells high), the bot walks in to dig and to build');
  }

  // ---- decision 0170 addendum 5: the insides once built: no dark floor under a roof, a door reached on foot
  const dugAir = [...p.clears, ...p.site.digs].filter((c) => inSlice(c) && !placeAt.has(k3(c)));
  const after = afterWorld({ places: [...placeAt.values()], dug: dugAir, read });
  const dark = darkInside(after, p.places, [...p.places.map((b) => b.pos), ...p.clears.filter(inSlice)], s.origin.y + s.high);
  if (dark.length) errors.push(`${plural(dark.length, 'floor cell')} inside ${dark.length === 1 ? 'is' : 'are'} dark, where a mob spawns (${spread(dark, EXAMPLES).map(at).join('; ')}${dark.length > EXAMPLES ? `; +${dark.length - EXAMPLES} more` : ''}): put a torch or a lantern within 12 cells of each (the light falls by 1 a cell and passes open cells, glass, slabs and stairs, not walls)`);
  const from = { x: s.origin.x + s.site.x, y: s.origin.y, z: s.origin.z + s.site.z };
  const reach = s.bridge ? undefined : doorReach(after, p.places, from, inSlice);
  if (reach?.start && !reach.reached) errors.push(`no door of the structure is reached on foot from where the owner stood (${at(from)}): ${some(reach.doors.map(at))}; give the way to one a path, steps of 1 block with 2 cells of head room, and the door at its floor`);

  // ---- the bill (both parts; a cell that holds its block already takes none)
  const need = new Map<string, number>();
  const kept = new Set([...placeAt.keys()]);
  const cells = resolved.cells.filter((c) => {
    if (!kept.has(k3(c.block.pos))) return false;
    const w = read(c.block.pos);
    return !(w && !w.free && sameBlock(blockId(c.block.name), w.name));
  });
  const materials: Record<string, number> = {};
  for (const c of cells) for (const [item, n] of itemsUsed(c.placement)) materials[item] = (materials[item] ?? 0) + n;
  for (const [k, v] of billNeeds(materials)) need.set(k, v);
  if (need.size) {
    const short = d.bill(need);
    for (const x of short.slice(0, 10)) errors.push(`${x.item}: ${x.why}`);
    if (short.length > 10) errors.push(`+${short.length - 10} more kinds the bot cannot get`);
  }
  const digList = [...digs.values()].sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
  if (digList.length > MAX_DESIGN_BLOCKS) errors.push(`the design digs ${plural(digList.length, 'cell')}: at most ${MAX_DESIGN_BLOCKS} (the builder's most for one build); level less ground or dig less`);
  const structureCells = resolved.cells.filter((c) => structAt.has(k3(c.block.pos))).length;
  return { errors, notes, digs: digList, need, blocks: structureCells, site, ...(dark.length ? { dark } : {}) };
}
