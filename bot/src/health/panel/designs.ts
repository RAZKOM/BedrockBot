// The Designs screen's data (docs/panel.md "Designs", docs/dev/design.md "The 3D view", decision 0170 addendum):
//
//   topic `designs` (state)        the saved designs (name, version, size, blocks, what they take, cost, when made),
//                                  the presets, this month's spend, the design call in flight (its seconds and round)
//                                  and how the last one ended; refreshed on every change `!design` reports
//   GET /api/designs               the same, for a page that polls
//   GET /api/designs/view?name=<design>[&rev=<n>] | ?preset=<name> [&tex=1]
//                                  one design's version (or a preset) for the 3D view: its blocks, site work, dug cells
//                                  and the kept site's ground by kind (a palette of shapes and colours), what changed
//                                  from the version it was made from, its versions, its bill now and where it stands;
//                                  with tex=1 and the game's art installed, its kinds' faces in a texture atlas
//   GET /api/designs/bill?name=<design>[&rev=<n>]
//                                  Track DG6: that version's bill now (the builder's own: need, carried, at home,
//                                  missing, how it is got), the stored kinds offered for each missing one and every
//                                  kind of its shape; asked again when the topic's `stock` changes (the chests changed)
//   GET /api/designs/atlas/<key>.png
//                                  that atlas (decision 0061 addendum 2; icons/blocktex.ts), built on first use
//
// A view of more than PACK_FROM cells is sent with its lists of cells packed (decision 0170 addendum 5): runs of cells
// over the view's frame and their kinds as characters (packView; the client's unpackView reads it back).
//
// Read-only: changing a design, making a version current, copying a preset and building are chat commands through
// POST /api/cmd (`!design change ...`, `!design use ...`, `!design from ...`, `!build design ...`), checked by role there.
import { statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import type { DesignCommand } from '../../chat/commands-design.ts';
import { modelShort } from '../../skills/build/design/api.ts';
import { GAME_NAMES, type BillRow, type DesignBill } from '../../skills/build/design/bom.ts';
import { familyOf, shapeKinds, storedOffers } from '../../skills/build/design/swap.ts';
import type { Logger } from '../../log.ts';
import { designPlaces, designSite, type DesignFile } from '../../skills/build/design/answer.ts';
import { presetStructure, type Preset } from '../../skills/build/design/presets.ts';
import { columnIn, rowsOf, siteFromSnapshot, type SiteSnapshot } from '../../skills/build/design/site.ts';
import { snapshotCells } from '../../skills/build/design/need.ts';
import { designPath, scanDesigns } from '../../skills/build/design/store.ts';
import { askOf, designDiff, diffText, listVersions, loadSite, loadVersion, needOf, revOf } from '../../skills/build/design/versions.ts';
import { DesignMissing, DesignsWorker, type DesignSpec, type ViewExtra, type WireNeed } from './designs-worker.ts'; // Track PV1
import { readLayers } from '../../skills/build/formats/layers.ts';
import { placeStructure } from '../../skills/build/formats/index.ts';
import { blockId, type BuildBlock, type Cell } from '../../skills/build/types.ts';
import type { HealthRoute } from '../map/routes.ts';
import { PANEL_BUDGETS } from './budgets.ts';
import { colourOf, shapeOf } from './designshapes.ts';
import type { BlockTextures } from './icons/blocktex.ts';
import { DESIGN_ATLAS_PREFIX, DESIGN_BILL_PATH, DESIGN_VIEW_PATH, DESIGNS_PATH, DESIGNS_TOPIC, VIEW_KIND_CHARS } from './shared.ts';
import type { StreamHub, Topic } from './stream.ts';

/** The topic is sampled this often while a stream listens (the seconds of a call in flight). */
export const SAMPLE_MS = 2000;
/** After a change: the topic is refreshed this much later. */
export const REFRESH_MS = 200;
/** Designs the topic lists (the newest). */
export const TOPIC_DESIGNS = 40;
/** The list is read from the folder again after this long even without a change `!design` reported. */
export const LIST_TTL_MS = 30_000;
/** Ground cells a view carries at most (the nearest the design first). */
export const TERRAIN_MAX = 24_000;
/** decision 0170 addendum 5: a view with more cells than this (its lists together) is sent packed (packView). */
export const PACK_FROM = 20_000;
/** Track PV1: a view's answer or a bill is kept this long at most (the design and the stock are in its key; the world is not). */
export const CACHE_MS = 120_000;
/** Track PV1: answers kept of each (views, bills). */
export const CACHE_MAX = 8;

/** One saved design in the list. */
export interface DesignRow {
  name: string;
  /** Its current version and how many it has. */
  rev: number;
  revs: number;
  about: string;
  /** What was asked for the current version. */
  ask: string;
  size: [number, number, number];
  blocks: number;
  site: number;
  digs: number;
  /** What its blocks take: the most-used items (item, count) and how many kinds. */
  top: [string, number][];
  kinds: number;
  /** Every version's calls together. */
  usd: number;
  created: string;
  preset?: string;
  basedOn?: string;
  /** Track PH1: a file in the folder that cannot be opened: why, in plain words (the other fields are empty). */
  broken?: string;
}

export interface PresetRow {
  name: string;
  about: string;
  size: [number, number, number];
  items: number;
  ground: string;
  repeats: boolean;
}

/** What a design call did (Track DG7: `turn`, like `swap`, makes no call: only a last line has it). */
export type DesignKind = 'new' | 'change' | 'from' | 'bridge' | 'swap' | 'turn';

/** The `designs` topic's value (and GET /api/designs). */
export interface DesignsSummary {
  /** false: this task has no `!design` (no builder) or no designs folder; the screen lists the presets only. */
  on: boolean;
  month: { usd: number; calls: number; budget: number } | null;
  /**
   * The call in flight. Track DG7: the model the round asked (its short name), what the call does (`waiting` for the
   * first event, `thinking`: nothing streams, `writing` its answer) and about how many tokens of the answer came.
   */
  busy: { kind: DesignKind; name: string | null; words: string; secs: number; round: number; model: string | null; phase: 'waiting' | 'thinking' | 'writing'; tokens: number } | null;
  last: { secs: number; ok: boolean; kind: DesignKind; name: string | null; rev: number | null; line: string; usd: number } | null;
  /** Track DG6: changes when what the bot carries or the home chests hold changes (an open bill is asked again). */
  stock: number;
  designs: DesignRow[];
  presets: PresetRow[];
}

/** Track DG6: one row of a design's bill on the screen (bom.ts BillRow, with its offers). */
export interface BillRowView {
  item: string;
  name: string;
  need: number;
  carried: number;
  home: number;
  missing: number;
  cannot: number;
  how: BillRow['how'];
  words: string;
  mins: number | null;
  /** The design's block kinds of this item (a tap marks their cells in the view). */
  blocks: string[];
  /** Its shape (`stairs`, `block`, ...): the kinds `shapes` lists for it. */
  shape: string;
  /** Stored kinds of the same shape, closest first, and how many the bot has of each (missing rows only). */
  offers: [string, number][];
}

/** Track DG6: GET /api/designs/bill (and a view's `bom`). */
export interface DesignBillView {
  name: string;
  rev: number;
  rows: BillRowView[];
  /** `missing 2 kinds, about 15 min to get them`. */
  total: string;
  /** Every kind of each missing row's shape (the swap's other choices). */
  shapes: Record<string, string[]>;
  /** The topic's stock number it was made at. */
  stock: number;
  /** The game's names of the kinds listed whose ids say otherwise (`stone_stairs`: `cobblestone stairs`). */
  names: Record<string, string>;
}

/** Offers a missing row carries at most. */
export const BILL_OFFERS = 6;

/** A design's bill for the screen: its rows, each missing one with the stored kinds of its shape and every kind of it. */
export function billView(c: Pick<DesignCommand, 'stockAll' | 'stockKey' | 'schema'>, d: Pick<DesignFile, 'name'> & { rev?: number }, b: DesignBill): DesignBillView {
  const schema = c.schema();
  const stock = c.stockAll();
  const shapes: Record<string, string[]> = {};
  const rows = b.rows.map((r): BillRowView => {
    const block = r.blocks[0] ?? r.item;
    const shape = familyOf(block).shape;
    const offers: [string, number][] = r.missing > 0 && schema ? storedOffers(block, r.need, stock, schema, b.need, BILL_OFFERS).map((o) => [o.block, o.have]) : [];
    if (r.missing > 0 && schema && !shapes[shape]) shapes[shape] = shapeKinds(shape, schema);
    return { item: r.item, name: r.name, need: r.need, carried: r.carried, home: r.home, missing: r.missing, cannot: r.cannot, how: r.how, words: r.words, mins: r.mins === undefined ? null : Math.round(r.mins * 10) / 10, blocks: r.blocks, shape, offers };
  });
  const names: Record<string, string> = {};
  for (const id of [...rows.flatMap((r) => [...r.blocks, ...r.offers.map(([o]) => o)]), ...Object.values(shapes).flat()]) if (GAME_NAMES[id]) names[id] = GAME_NAMES[id];
  return { name: d.name, rev: d.rev ?? 1, rows, total: b.total.text, shapes, stock: c.stockKey(), names };
}

/** A kind of the view's palette: its name, colour (0xRRGGBB), boxes (6 numbers each, sixteenths) and see-through. */
export interface ViewKind {
  n: string;
  c: number;
  b: number[];
  t?: 1;
}

/**
 * decision 0170 addendum 5: a list of cells packed: `r` the runs over the view's frame (cells in the order x, then z,
 * then y: the empty cells skipped, then the cells in a row, two numbers a run), `k` the cells' kinds, one character a
 * cell from VIEW_KIND_CHARS (`w` 2: two, the first the larger part).
 */
export interface PackedCells {
  r: number[];
  k?: string;
  w?: 2;
}
export type ViewCells = number[] | PackedCells;

/** GET /api/designs/view as sent: a DesignView whose lists of cells may be packed. */
export interface WireView extends Omit<DesignView, 'blocks' | 'site' | 'digs' | 'terrain' | 'diff'> {
  blocks: ViewCells;
  site: ViewCells;
  digs: ViewCells;
  terrain: ViewCells | null;
  diff: (Omit<NonNullable<DesignView['diff']>, 'added' | 'removed' | 'changed'> & { added: ViewCells; removed: ViewCells; changed: ViewCells }) | null;
}

/** GET /api/designs/view */
export interface DesignView {
  kind: 'design' | 'preset';
  name: string;
  rev: number | null;
  about: string;
  ask: string | null;
  versions: { rev: number; from: number | null; ask: string; created: string; usd: number; blocks: number; current: boolean }[];
  /** The world cell of the view's 0 0 0 (a preset: its own frame). */
  origin: [number, number, number];
  /** The frame's size: everything the view shows, the ground too. */
  size: [number, number, number];
  /** The structure's own size (x y z), as `!design list` says it. */
  dims: [number, number, number];
  kinds: ViewKind[];
  /** x y z kind, four numbers a cell, from origin. */
  blocks: number[];
  site: number[];
  /** The dug cells left air (a room, a stairway, a cut; a cell dug to build into shows as its block), x y z, three a cell. */
  digs: number[];
  /** The kept site's ground that shows (cells beside a free one), x y z kind; null without a kept site. */
  terrain: number[] | null;
  /** The site's feet height from origin (the ground the owner stood on), null for a preset. */
  feet: number | null;
  /** What changed from the version it was made from: added and changed cells x y z, removed x y z kind. */
  diff: { from: number; added: number[]; removed: number[]; changed: number[]; text: string } | null;
  /** What it takes now (the bill's summary) and its totals. */
  bill: string;
  /** Track DG6: the bill as a table (a design's; null for a preset). */
  bom: DesignBillView | null;
  totals: { blocks: number; site: number; digs: number };
  /** `at 120 64 -40, facing south` (a preset: its size). */
  where: string;
  usd: number;
  created: string | null;
  /**
   * decision 0061 addendum 2 (asked with tex=1, the art installed): the kinds' faces in the atlas at `atlas`
   * (`cols` tiles a row in `rows` rows, 18 pixels a tile with its edge): per kind 6 codes a box (+x -x +y -y +z -z; tile * 36 +
   * the texture's right axis * 6 + its down axis), null for a kind drawn in its colour.
   */
  tex?: { atlas: string; cols: number; rows: number; faces: (number[] | null)[] };
}

export interface DesignsLiveOptions {
  hub: StreamHub;
  /** The running task's `!design` (none: the task has no builder). */
  source: () => DesignCommand | undefined;
  /** The panel map's colour of a block name (icons/colours.ts BlockColours; absent: the tables alone). */
  colours?: { load(names: Iterable<string>): Promise<void>; peek(name: string): number | null | undefined } | null | undefined;
  /** decision 0061 addendum 2: the game's block textures (null or absent: the views stay in colours). */
  textures?: BlockTextures | null | undefined;
  log?: Logger;
  now?: () => number;
}

const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
const kindKey = (b: Pick<BuildBlock, 'name' | 'states'>): string => {
  const st = b.states ?? {};
  const keys = Object.keys(st).sort();
  return keys.length ? `${blockId(b.name)}[${keys.map((k) => `${k}=${String(st[k])}`).join(',')}]` : blockId(b.name);
};

/** The most of a row's ask (the list shows the start of it; the view has it whole). */
export const ROW_ASK = 160;
const clip = (t: string, n: number): string => (t.length <= n ? t : `${t.slice(0, n - 3)}...`);

/** A design's row of the list. */
export function designRow(d: DesignFile, revs: { rev: number; usd: number }[]): DesignRow {
  const need = [...needOf(d)].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    name: d.name,
    rev: revOf(d),
    revs: Math.max(1, revs.length),
    about: d.about,
    ask: clip(askOf(d), ROW_ASK),
    size: d.size,
    blocks: d.blocks,
    site: d.siteBlocks,
    digs: d.digs.length,
    top: need.slice(0, 3),
    kinds: need.length,
    usd: Math.round((revs.length ? revs.reduce((a, v) => a + v.usd, 0) : d.usd) * 100) / 100,
    created: d.created,
    ...(d.preset ? { preset: d.preset } : {}),
    ...(d.basedOn ? { basedOn: d.basedOn } : {}),
  };
}

/** Track PH1: the row of a design file that cannot be opened. */
export function brokenRow(name: string, why: string): DesignRow {
  return { name, rev: 0, revs: 0, about: '', ask: '', size: [0, 0, 0], blocks: 0, site: 0, digs: 0, top: [], kinds: 0, usd: 0, created: '', broken: why };
}

export function presetRow(p: Preset): PresetRow {
  return { name: p.name, about: p.about, size: p.size, items: Object.values(p.bill).reduce((a, b) => a + b, 0), ground: p.ground, repeats: !!p.repeat };
}

/** A kind's block states (the textures read them; the view itself does not carry them). */
const KIND_STATES = new WeakMap<ViewKind, Readonly<Record<string, unknown>>>();
/** Track PV1: a kind's block name as the design wrote it (its colour is the art's of it: colourOf). */
const KIND_NAMES = new WeakMap<ViewKind, string>();

/** Track PV1: what the main thread reads of a kind the worker made (its colour, its textures). */
export function kindOrigin(k: ViewKind): { name: string; states: Readonly<Record<string, unknown>> | undefined } {
  return { name: KIND_NAMES.get(k) ?? k.n, states: KIND_STATES.get(k) };
}

/** A palette of kinds shared by the view's parts. */
class Palette {
  readonly kinds: ViewKind[] = [];
  private readonly at = new Map<string, number>();
  private readonly art: ((name: string) => number | null | undefined) | undefined;

  constructor(art?: (name: string) => number | null | undefined) {
    this.art = art;
  }

  of(name: string, states?: Readonly<Record<string, unknown>>): number {
    const key = kindKey({ name, ...(states ? { states } : {}) });
    let i = this.at.get(key);
    if (i === undefined) {
      const s = shapeOf(name, states ?? {});
      i = this.kinds.length;
      const k: ViewKind = { n: blockId(name), c: colourOf(name, this.art), b: s.boxes.flat(), ...(s.see ? { t: 1 as const } : {}) };
      if (states && Object.keys(states).length) KIND_STATES.set(k, states);
      KIND_NAMES.set(k, name);
      this.kinds.push(k);
      this.at.set(key, i);
    }
    return i;
  }
}

/** The most kinds a packed list can name (two characters a cell). */
const PACK_KINDS = VIEW_KIND_CHARS.length * VIEW_KIND_CHARS.length;

/** A list of cells (`stride` numbers a cell, the kind last) packed over a frame of `size` (PackedCells). */
export function packCells(list: readonly number[], stride: 3 | 4, size: readonly [number, number, number], kinds: number): ViewCells {
  if (kinds > PACK_KINDS) return [...list];
  const X = size[0];
  const Z = size[2];
  const n = Math.floor(list.length / stride);
  // each cell's place in the frame and its kind in one number, sorted
  const keyed = new Float64Array(n);
  for (let i = 0; i < n; i++) keyed[i] = ((list[i * stride + 1]! * Z + list[i * stride + 2]!) * X + list[i * stride]!) * PACK_KINDS + (stride === 4 ? list[i * stride + 3]! : 0);
  keyed.sort();
  const C = VIEW_KIND_CHARS;
  const wide = kinds > C.length;
  const r: number[] = [];
  const k: string[] = [];
  let end = 0;
  for (let i = 0; i < n; ) {
    const p0 = Math.floor(keyed[i]! / PACK_KINDS);
    let len = 1;
    while (i + len < n && Math.floor(keyed[i + len]! / PACK_KINDS) === p0 + len) len++;
    r.push(p0 - end, len);
    if (stride === 4) {
      for (let j = 0; j < len; j++) {
        const kind = keyed[i + j]! % PACK_KINDS;
        k.push(wide ? C[Math.floor(kind / C.length)]! + C[kind % C.length]! : C[kind]!);
      }
    }
    end = p0 + len;
    i += len;
  }
  return stride === 4 ? { r, k: k.join(''), ...(wide ? { w: 2 as const } : {}) } : { r };
}

/** A view as the route sends it: its lists of cells packed when it has more than PACK_FROM cells together. */
export function packView(v: DesignView): WireView {
  const cells = v.blocks.length / 4 + v.site.length / 4 + v.digs.length / 3 + (v.terrain?.length ?? 0) / 4 + (v.diff ? v.diff.added.length / 3 + v.diff.removed.length / 4 + v.diff.changed.length / 3 : 0);
  if (cells <= PACK_FROM) return v;
  const s = v.size;
  const n = v.kinds.length;
  return {
    ...v,
    blocks: packCells(v.blocks, 4, s, n),
    site: packCells(v.site, 4, s, n),
    digs: packCells(v.digs, 3, s, n),
    terrain: v.terrain === null ? null : packCells(v.terrain, 4, s, n),
    diff: v.diff ? { ...v.diff, added: packCells(v.diff.added, 3, s, n), removed: packCells(v.diff.removed, 4, s, n), changed: packCells(v.diff.changed, 3, s, n) } : null,
  };
}

/** The ground of a kept site that shows: cells not free beside a free one, the design's own cells aside. */
export function terrainCells(snap: SiteSnapshot, taken: ReadonlySet<string>, centre: Cell, max = TERRAIN_MAX): { pos: Cell; name: string }[] {
  const s = siteFromSnapshot(snap);
  const o = s.origin;
  const out: { pos: Cell; name: string; d: number }[] = [];
  const N = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
  for (let z = 0; z < rowsOf(s); z++) {
    for (let x = 0; x < s.side; x++) {
      if (!columnIn(s, x, z)) continue;
      for (let y = s.low; y <= s.high; y++) {
        const c = s.read(x, y, z);
        if (!c || c.free) continue;
        const pos = { x: o.x + x, y: o.y + y, z: o.z + z };
        if (taken.has(k3(pos))) continue;
        let shows = false;
        for (const [dx, dy, dz] of N) {
          const n = s.read(x + dx, y + dy, z + dz);
          // (a free cell the design builds in hides it: the ground under a large build is not sent)
          if ((n?.free || (n?.liquid && !c.liquid)) && !taken.has(`${pos.x + dx},${pos.y + dy},${pos.z + dz}`)) {
            shows = true;
            break;
          }
        }
        if (shows) out.push({ pos, name: c.name, d: Math.abs(pos.x - centre.x) + Math.abs(pos.z - centre.z) + Math.abs(pos.y - centre.y) / 2 });
      }
    }
  }
  if (out.length > max) out.sort((a, b) => a.d - b.d).length = max;
  return out.map(({ pos, name }) => ({ pos, name }));
}

/** Everything a view shows, in world cells, before it is put in its frame. */
interface ViewParts {
  blocks: BuildBlock[];
  site: BuildBlock[];
  digs: Cell[];
  terrain: { pos: Cell; name: string }[];
  removed: BuildBlock[];
  added: Cell[];
  changed: Cell[];
  feet: number | null;
}

function frame(p: ViewParts, art: ((n: string) => number | null | undefined) | undefined): Pick<DesignView, 'origin' | 'size' | 'kinds' | 'blocks' | 'site' | 'digs' | 'terrain'> & { rel: (c: Cell) => [number, number, number]; diff: { added: number[]; removed: number[]; changed: number[] } } {
  const all: Cell[] = [...p.blocks.map((b) => b.pos), ...p.site.map((b) => b.pos), ...p.digs, ...p.terrain.map((t) => t.pos), ...p.removed.map((b) => b.pos)];
  const lo = { x: Infinity, y: Infinity, z: Infinity };
  const hi = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const c of all) {
    lo.x = Math.min(lo.x, c.x);
    lo.y = Math.min(lo.y, c.y);
    lo.z = Math.min(lo.z, c.z);
    hi.x = Math.max(hi.x, c.x);
    hi.y = Math.max(hi.y, c.y);
    hi.z = Math.max(hi.z, c.z);
  }
  if (!all.length) {
    lo.x = lo.y = lo.z = 0;
    hi.x = hi.y = hi.z = 0;
  }
  const rel = (c: Cell): [number, number, number] => [c.x - lo.x, c.y - lo.y, c.z - lo.z];
  const pal = new Palette(art);
  const cells = (list: BuildBlock[]): number[] => list.flatMap((b) => [...rel(b.pos), pal.of(b.name, b.states)]);
  const blocks = cells(p.blocks);
  const site = cells(p.site);
  const removed = cells(p.removed);
  const terrain = p.terrain.flatMap((t) => [...rel(t.pos), pal.of(t.name)]);
  return {
    origin: [lo.x, lo.y, lo.z],
    size: [hi.x - lo.x + 1, hi.y - lo.y + 1, hi.z - lo.z + 1],
    kinds: pal.kinds,
    blocks,
    site,
    digs: p.digs.flatMap(rel),
    terrain,
    rel,
    diff: { added: p.added.flatMap(rel), removed, changed: p.changed.flatMap(rel) },
  };
}

const FACING: Record<string, string> = { north: 'north', south: 'south', east: 'east', west: 'west' };
const DIM = ['', ' in the Nether', ' in the End'];

/** A design's version for the 3D view. */
export function designView(dir: string, d: DesignFile, bill: string, art?: (n: string) => number | null | undefined, bom: DesignBillView | null = null): DesignView {
  const versions = listVersions(dir, d.name);
  const base = d.from !== undefined ? loadVersion(dir, d.name, d.from) : undefined;
  const blocks = designPlaces(d);
  const site = designSite(d);
  const taken = new Set([...blocks, ...site].map((b) => k3(b.pos)));
  // the wire boxes are the cells left air (a room, a stairway, a cut); a cell dug to build into shows as its block
  const digs = d.digs.map(([x, y, z]) => ({ x, y, z })).filter((c) => !taken.has(k3(c)));
  const snap = loadSite(dir, d.name, d.slice);
  const centre = { x: d.at[0] + Math.floor(d.size[0] / 2), y: d.at[1], z: d.at[2] + Math.floor(d.size[2] / 2) };
  const terrain = snap ? terrainCells(snap, taken, centre) : [];
  const diff = base ? designDiff(base, d) : undefined;
  const f = frame({ blocks, site, digs, terrain, removed: diff?.removed ?? [], added: diff?.added.map((b) => b.pos) ?? [], changed: diff?.changed.map((b) => b.pos) ?? [], feet: d.asked.y }, art);
  const dim = typeof d.asked.dimension === 'number' ? (DIM[d.asked.dimension] ?? '') : '';
  return {
    kind: 'design',
    name: d.name,
    rev: revOf(d),
    about: d.about,
    ask: askOf(d),
    versions: versions.map((v) => ({ rev: v.rev, from: v.from ?? null, ask: v.ask, created: v.created, usd: v.usd, blocks: v.blocks + v.siteBlocks, current: v.current })),
    origin: f.origin,
    size: f.size,
    dims: d.size,
    kinds: f.kinds,
    blocks: f.blocks,
    site: f.site,
    digs: f.digs,
    terrain: snap ? f.terrain : null,
    feet: d.asked.y - f.origin[1],
    diff: diff && base ? { from: revOf(base), ...f.diff, text: diffText(diff) || 'no block changed' } : null,
    bill,
    bom,
    totals: { blocks: d.blocks, site: d.siteBlocks, digs: d.digs.length },
    where: d.bridge ? `from ${d.bridge.from.join(' ')} to ${d.bridge.to.join(' ')}${d.bridge.turn ? `, turning at ${d.bridge.turn[0]} ${d.bridge.turn[2]}` : ''}${dim}` : `at ${d.at.join(' ')}${FACING[d.asked.facing] ? `, its front to the ${FACING[d.asked.facing]}` : ''}${dim}`,
    usd: d.usd,
    created: d.created,
  };
}


/** A preset for the 3D view (its own frame, turned 0). */
export function presetView(p: Preset, bill: string, art?: (n: string) => number | null | undefined): DesignView {
  const t = presetStructure(p);
  const s = readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name);
  const blocks = placeStructure(s, { x: 0, y: 0, z: 0 }, 0);
  const own = new Set(blocks.map((b) => k3(b.pos)));
  const digs: Cell[] = [];
  for (const [x1, y1, z1, x2, y2, z2] of t.clear) {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) if (!own.has(`${x},${y},${z}`)) digs.push({ x, y, z });
  }
  const f = frame({ blocks, site: [], digs, terrain: [], removed: [], added: [], changed: [], feet: null }, art);
  return {
    kind: 'preset',
    name: p.name,
    rev: null,
    about: p.about,
    ask: null,
    versions: [],
    origin: f.origin,
    size: f.size,
    dims: p.size,
    kinds: f.kinds,
    blocks: f.blocks,
    site: [],
    digs: f.digs,
    terrain: null,
    feet: null,
    diff: null,
    bill,
    bom: null,
    totals: { blocks: blocks.length, site: 0, digs: digs.length },
    where: p.ground === 'buried' ? 'dug into the ground' : p.ground === 'span' ? 'across a gap' : 'on level ground',
    usd: 0,
    created: null,
  };
}

export class DesignsLive {
  readonly topic: Topic;
  private readonly o: DesignsLiveOptions;
  private readonly now: () => number;
  private watched: DesignCommand | undefined;
  private off: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private list: { rev: number; at: number; rows: DesignRow[] } | undefined;
  /** Track PV1: the views' answers and the bills, kept (CACHE_MS, CACHE_MAX each), and the ones being made. */
  private readonly bodies = new Map<string, { at: number; v: { raw: Uint8Array; zip: Uint8Array } }>();
  private readonly bills = new Map<string, { at: number; v: DesignBillView }>();
  private readonly running = new Map<string, Promise<unknown>>();
  private work: DesignsWorker | undefined;
  /** views and bills made, answers kept and asked again, asks that joined one being made */
  readonly stats = { refreshes: 0, lists: 0, views: 0, bills: 0, kept: 0, joined: 0 };

  constructor(o: DesignsLiveOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.topic = o.hub.topic(DESIGNS_TOPIC, { kind: 'state', read: () => this.summary(), sampleMs: SAMPLE_MS, budget: PANEL_BUDGETS.designs, deltaBudget: PANEL_BUDGETS.designsDelta });
    this.watch();
  }

  /** Follow the task's `!design` (registered with the task's commands; a test may swap it). */
  private watch(): DesignCommand | undefined {
    const c = this.o.source();
    if (c !== this.watched) {
      this.off?.();
      this.watched = c;
      this.list = undefined;
      this.off = c?.onChange(() => this.changed());
    }
    return c;
  }

  changed(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.stats.refreshes++;
      this.topic.refresh();
    }, REFRESH_MS);
    this.timer.unref?.();
  }

  private rows(c: DesignCommand, dir: string): DesignRow[] {
    const now = this.now();
    if (this.list?.rev === c.rev && now - this.list.at < LIST_TTL_MS) return this.list.rows;
    this.stats.lists++;
    // Track PH1: a file that cannot be opened (or whose row does not read) is listed as such; it never hides the others
    const { designs, broken } = scanDesigns(dir);
    const rows: DesignRow[] = [];
    for (const d of designs.slice(0, TOPIC_DESIGNS)) {
      try {
        rows.push(designRow(d, listVersions(dir, d.name)));
      } catch (e) {
        this.o.log?.debug(`designs: ${d.name}: ${e instanceof Error ? e.message : String(e)}`);
        rows.push(brokenRow(d.name, 'its blocks do not read'));
      }
    }
    for (const b of broken.slice(0, Math.max(0, TOPIC_DESIGNS - rows.length))) rows.push(brokenRow(b.name, b.why));
    this.list = { rev: c.rev, at: now, rows };
    return rows;
  }

  /** The topic's value. */
  summary(): DesignsSummary {
    const c = this.watch();
    const presets = c ? [...c.presets().values()].map(presetRow) : [];
    if (!c?.dir) return { on: false, month: null, busy: null, last: null, designs: [], presets, stock: 0 };
    const now = this.now();
    const b = c.busyNow();
    const l = c.lastNow();
    const m = c.spend();
    return {
      on: true,
      month: m ? { ...m, usd: Math.round(m.usd * 100) / 100 } : null,
      busy: b ? { kind: b.kind, name: b.name ?? null, words: b.words.slice(0, 200), secs: Math.max(0, Math.round((now - b.t0) / 1000)), round: b.round, model: b.model ? modelShort(b.model) : null, phase: b.phase, tokens: b.tokens } : null,
      last: l ? { secs: Math.max(0, Math.round((now - l.at) / 1000)), ok: l.ok, kind: l.kind, name: l.name ?? null, rev: l.rev ?? null, line: l.line, usd: l.usd } : null,
      designs: this.rows(c, c.dir),
      presets,
      stock: c.stockKey(),
    };
  }

  /**
   * One design's version (or a preset) for the 3D view, unpacked (the tests read it); a string: why there is none. Track
   * PV1: a design's is laid out in the worker (DesignsWorker) with its bill (`bill`), its colours and textures read here.
   */
  async view(q: { name?: string; rev?: number; preset?: string; tex?: boolean }): Promise<DesignView | string> {
    const c = this.watch();
    if (!c) return 'no designs in this task';
    if (q.preset !== undefined) return this.presetOf(c, q.preset, q.tex === true);
    const spec = this.specOf(c, q.name, q.rev);
    if (typeof spec === 'string') return spec;
    try {
      this.stats.views++;
      const { colours, extra } = await this.dressing(c, spec, q.tex === true);
      return await this.worker().plain(spec, colours, extra);
    } catch (e) {
      if (e instanceof DesignMissing) return e.message;
      throw e;
    }
  }

  /** GET /api/designs/view's answer: packed JSON and gzipped (Track PV1: made in the worker, kept, made once). */
  async viewBody(q: { name?: string; rev?: number; preset?: string; tex?: boolean }): Promise<{ raw: Uint8Array; zip: Uint8Array } | string> {
    const c = this.watch();
    if (!c) return 'no designs in this task';
    if (q.preset !== undefined) {
      const v = await this.presetOf(c, q.preset, q.tex === true);
      if (typeof v === 'string') return v;
      const w = packView(v);
      return { raw: viewBody(w, false), zip: viewBody(w, true) };
    }
    const spec = this.specOf(c, q.name, q.rev);
    if (typeof spec === 'string') return spec;
    const tex = q.tex === true && !!this.o.textures;
    try {
      return await this.once(this.bodies, `v:${spec.name}|${spec.rev ?? ''}|${spec.stamp}|${c.stockKey()}|${tex ? 1 : 0}`, async () => {
        this.stats.views++;
        const { colours, extra } = await this.dressing(c, spec, tex);
        return this.worker().body(spec, colours, extra);
      });
    } catch (e) {
      if (e instanceof DesignMissing) return e.message;
      throw e;
    }
  }

  /** Whether the views can carry the game's textures (the art installed). */
  textures(): boolean {
    return !!this.o.textures;
  }

  /** A preset's view (small: on this thread), with its textures when asked. */
  private async presetOf(c: DesignCommand, name: string, tex: boolean): Promise<DesignView | string> {
    this.stats.views++;
    const p = c.presets().get(name);
    if (!p) return `no preset ${name}`;
    const names = new Set<string>();
    for (const v of Object.values(p.legend ?? {})) names.add(blockId(typeof v === 'string' ? v : v.name));
    const v = presetView(p, c.billOf(new Map(Object.entries(p.bill))).line, await this.artOf(names));
    if (!tex) return v;
    const t = await this.texOf(v.kinds.map((k) => ({ n: k.n, s: KIND_STATES.get(k), b: k.b })));
    return t ? { ...v, tex: t } : v;
  }

  /** A design's version as the worker is asked for it (Track PV1: its stamp changes when its file does); a string: no designs. */
  private specOf(c: DesignCommand, name: string | undefined, rev: number | undefined): DesignSpec | string {
    if (!c.dir || !name) return 'no such design';
    let st = 'none';
    try {
      const f = statSync(designPath(c.dir, name));
      st = `${f.mtimeMs}:${f.size}`;
    } catch {
      // (none: the worker says so)
    }
    return { dir: c.dir, name, ...(rev !== undefined ? { rev } : {}), stamp: `${c.rev}|${st}` };
  }

  /** What the main thread adds to a design's view: its kinds' colours, its bill and (asked) its textures. */
  private async dressing(c: DesignCommand, spec: DesignSpec, tex: boolean): Promise<{ colours: number[]; extra: ViewExtra }> {
    const [head, bom] = await Promise.all([this.worker().view(spec), this.billOfSpec(c, spec)]);
    const art = await this.artOf(head.art);
    const colours = head.kinds.map((k) => colourOf(k.name, art));
    const t = tex ? await this.texOf(head.kinds.map((k) => ({ n: k.n, s: k.s, b: k.b }))) : undefined;
    return { colours, extra: { bill: bom.total, bom, ...(t ? { tex: t } : {}) } };
  }

  /** The panel map's colours of `names` (computed once per name, kept by BlockColours); none: the tables alone. */
  private async artOf(names: Iterable<string>): Promise<((n: string) => number | null | undefined) | undefined> {
    const colours = this.o.colours;
    if (!colours) return undefined;
    try {
      await colours.load(names);
    } catch (e) {
      this.o.log?.debug(`designs: the block colours did not load: ${e instanceof Error ? e.message : String(e)}`);
    }
    return (n) => colours.peek(n);
  }

  /** decision 0061 addendum 2: a view's kinds' faces in an atlas; none when the art does not read (logged). */
  private async texOf(kinds: { n: string; s: Readonly<Record<string, unknown>> | undefined; b: number[] }[]): Promise<DesignView['tex']> {
    const t = this.o.textures;
    if (!t) return undefined;
    try {
      const r = await t.view(kinds);
      return r.key ? { atlas: `${DESIGN_ATLAS_PREFIX}${r.key}.png`, cols: r.cols, rows: Math.ceil(r.tiles / r.cols), faces: r.faces } : undefined;
    } catch (e) {
      this.o.log?.debug(`designs: the block textures did not read: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  /** Track DG6: a design's version's bill now (GET /api/designs/bill); a string: why there is none. */
  async bill(q: { name: string; rev?: number }): Promise<DesignBillView | string> {
    const c = this.watch();
    if (!c?.dir) return 'no designs in this task';
    const spec = this.specOf(c, q.name, q.rev);
    if (typeof spec === 'string') return spec;
    try {
      return await this.billOfSpec(c, spec);
    } catch (e) {
      if (e instanceof DesignMissing) return e.message;
      throw e;
    }
  }

  /**
   * Track PV1: the bill, kept until the design or the stock changes (or CACHE_MS): the cells it reads come from the
   * worker, the world is read here in slices (need.ts snapshotCells), the need is counted in the worker, and the
   * builder's bill of it here (the craft chain: milliseconds since chain.ts keeps what it searched).
   */
  private billOfSpec(c: DesignCommand, spec: DesignSpec): Promise<DesignBillView> {
    return this.once(this.bills, `b:${spec.name}|${spec.rev ?? ''}|${spec.stamp}|${c.stockKey()}`, async () => {
      const w = this.worker();
      const world = c.designWorld();
      let n: WireNeed;
      if (world) {
        const { cells } = await w.cells(spec);
        n = await w.need(spec, await snapshotCells(world, cells));
      } else n = await w.needAll(spec);
      this.stats.bills++;
      return billView(c, { name: spec.name, rev: n.rev }, c.billOfNeed({ need: new Map(n.need), blocksOf: new Map(n.blocksOf) }));
    });
  }

  /** A kept result, the one being made, or a new one (Track PV1: two panels asking for the same make it once). */
  private once<T>(kept: Map<string, { at: number; v: T }>, key: string, make: () => Promise<T>): Promise<T> {
    const hit = kept.get(key);
    if (hit && this.now() - hit.at < CACHE_MS) {
      this.stats.kept++;
      return Promise.resolve(hit.v);
    }
    const run = this.running.get(key);
    if (run) {
      this.stats.joined++;
      return run as Promise<T>;
    }
    const p = make()
      .then((v) => {
        kept.delete(key);
        kept.set(key, { at: this.now(), v });
        while (kept.size > CACHE_MAX) kept.delete(kept.keys().next().value!);
        return v;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }

  private worker(): DesignsWorker {
    return (this.work ??= new DesignsWorker({ ...(this.o.log ? { log: this.o.log } : {}) }));
  }

  route(): HealthRoute {
    return (path: string, req: IncomingMessage, res: ServerResponse): boolean => {
      const atlas = path.startsWith(DESIGN_ATLAS_PREFIX);
      if (path !== DESIGNS_PATH && path !== DESIGN_VIEW_PATH && path !== DESIGN_BILL_PATH && !atlas) return false;
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        send(res, 405, { error: 'method not allowed' });
        return true;
      }
      if (atlas) {
        this.sendAtlas(path.slice(DESIGN_ATLAS_PREFIX.length), res, method === 'HEAD');
        return true;
      }
      if (path === DESIGNS_PATH) {
        try {
          send(res, 200, this.summary(), method === 'HEAD');
        } catch (e) {
          send(res, 500, { error: e instanceof Error ? e.message : String(e) });
        }
        return true;
      }
      const sp = new URL(req.url ?? path, 'http://localhost').searchParams;
      const name = (sp.get('name') ?? '').toLowerCase().slice(0, 40);
      if (path === DESIGN_BILL_PATH) {
        const r = sp.get('rev');
        const n = r === null || r === '' ? undefined : Number(r);
        if (!name || (n !== undefined && (!Number.isInteger(n) || n < 1))) {
          send(res, 400, { error: 'name (and rev, a whole number)' });
          return true;
        }
        this.bill({ name, ...(n !== undefined ? { rev: n } : {}) }).then(
          (b) => (typeof b === 'string' ? send(res, 404, { error: b }, method === 'HEAD') : send(res, 200, b, method === 'HEAD')),
          (e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }),
        );
        return true;
      }
      const preset = sp.get('preset');
      const revText = sp.get('rev');
      const rev = revText === null || revText === '' ? undefined : Number(revText);
      if ((rev !== undefined && (!Number.isInteger(rev) || rev < 1)) || (!name && preset === null)) {
        send(res, 400, { error: 'name (and rev, a whole number) or preset' });
        return true;
      }
      const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
      this.viewBody({ ...(name ? { name } : {}), ...(rev !== undefined ? { rev } : {}), ...(preset !== null ? { preset: preset.toLowerCase().slice(0, 40) } : {}), ...(sp.get('tex') === '1' ? { tex: true } : {}) }).then(
        (v) => (typeof v === 'string' ? send(res, 404, { error: v }) : sendZipped(res, zip ? v.zip : v.raw, method === 'HEAD', zip)),
        (e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }),
      );
      return true;
    };
  }

  /** GET /api/designs/atlas/<key>.png: the atlas a view named (its key is its tiles, so it is kept as immutable). */
  private sendAtlas(file: string, res: ServerResponse, head: boolean): void {
    const key = /^([0-9a-f]{16})\.png$/.exec(file)?.[1];
    const t = this.o.textures;
    if (!key || !t) return send(res, 404, { error: 'no such atlas' });
    t.atlas(key).then(
      (png) => {
        if (res.headersSent) return;
        if (!png) return send(res, 404, { error: 'no such atlas (open the view again)' });
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable', 'content-length': png.length });
        res.end(head ? undefined : png);
      },
      (e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }),
    );
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.off?.();
    void this.work?.stop();
    this.work = undefined;
  }
}

/** A view answer, gzipped when the browser takes it (a large site's ground is most of it and packs well). */
export function viewBody(v: WireView, zip: boolean): Buffer {
  const raw = Buffer.from(`${JSON.stringify(v)}\n`, 'utf8');
  return zip ? gzipSync(raw, { level: 6 }) : raw;
}

function sendZipped(res: ServerResponse, body: Uint8Array, head: boolean, zip: boolean): void {
  if (res.headersSent) return;
  const out = Buffer.isBuffer(body) ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': out.length, vary: 'accept-encoding', ...(zip ? { 'content-encoding': 'gzip' } : {}) });
  res.end(head ? undefined : out);
}

function send(res: ServerResponse, status: number, body: unknown, head = false): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(head ? undefined : `${JSON.stringify(body)}\n`);
}
