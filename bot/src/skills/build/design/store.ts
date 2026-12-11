// Where designs and their spend are kept (docs/dev/design.md "Files", decision 0170): one JSON file a design in the
// designs folder (`<config dir>/build/designs/<name>.json`, formats/index.ts designDir), a JSON layer file the builder
// reads like any other with the design's place in the world beside it; and the month's spend in `design-spend.json`
// beside the folder, counted from each call's usage (every call: a refused or cut answer costs too).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DESIGN_NAME_RE, isDesignFile, type DesignFile } from './answer.ts';
import type { Cell } from '../types.ts';

/** A design file's path (the name checked: no path can come from an answer). */
export function designPath(dir: string, name: string): string {
  if (!DESIGN_NAME_RE.test(name)) throw new Error(`"${name.slice(0, 40)}" is no design name (lower case letters, digits and _)`);
  return join(dir, `${name}.json`);
}

function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  renameSync(tmp, file);
}

// ---- a large design in its file (decision 0170 addendum 5) -------------------------------------------------------

/** Cell lists longer than this are kept as boxes in the file (`digBoxes`, a site group's `boxes`). */
export const BOXED_FROM = 256;
/** A design with more blocks and dug cells than this is written without indentation. */
export const COMPACT_FROM = 20_000;
type Box6 = [number, number, number, number, number, number];

/**
 * A greedy cover of cells by boxes (each grown along x, then z, then y from its lowest corner); every cell in exactly
 * one box.
 */
export function cellBoxes(cells: readonly Cell[]): Box6[] {
  const k3 = (x: number, y: number, z: number): string => `${x},${y},${z}`;
  const todo = new Set(cells.map((c) => k3(c.x, c.y, c.z)));
  const sorted = [...cells].sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
  const out: Box6[] = [];
  const has = (x: number, y: number, z: number): boolean => todo.has(k3(x, y, z));
  for (const c of sorted) {
    if (!has(c.x, c.y, c.z)) continue;
    let x2 = c.x;
    while (has(x2 + 1, c.y, c.z)) x2++;
    let z2 = c.z;
    const rowOk = (z: number, y: number): boolean => {
      for (let x = c.x; x <= x2; x++) if (!has(x, y, z)) return false;
      return true;
    };
    while (rowOk(z2 + 1, c.y)) z2++;
    let y2 = c.y;
    const layerOk = (y: number): boolean => {
      for (let z = c.z; z <= z2; z++) if (!rowOk(z, y)) return false;
      return true;
    };
    while (layerOk(y2 + 1)) y2++;
    for (let y = c.y; y <= y2; y++) for (let z = c.z; z <= z2; z++) for (let x = c.x; x <= x2; x++) todo.delete(k3(x, y, z));
    out.push([c.x, c.y, c.z, x2, y2, z2]);
  }
  return out;
}

const boxList = (boxes: readonly (readonly number[])[]): [number, number, number][] => {
  const out: [number, number, number][] = [];
  for (const b of boxes) for (let y = b[1]!; y <= b[4]!; y++) for (let z = b[2]!; z <= b[5]!; z++) for (let x = b[0]!; x <= b[3]!; x++) out.push([x, y, z]);
  return out;
};

/** The file form of a design: its long cell lists as boxes. */
export function packDesign(d: DesignFile): unknown {
  const digs = d.digs.length > BOXED_FROM ? { digs: [], digBoxes: cellBoxes(d.digs.map(([x, y, z]) => ({ x, y, z }))) } : {};
  const site = d.site.map((g) => (g.cells.length > BOXED_FROM ? { block: g.block, cells: [], boxes: cellBoxes(g.cells.map(([x, y, z]) => ({ x, y, z }))) } : g));
  return { ...d, ...digs, site };
}

/** A design as read from its file (its boxes back into cells, the digs highest first), or undefined. */
export function unpackDesign(v: unknown): DesignFile | undefined {
  if (!isDesignFile(v)) return undefined;
  type Group = DesignFile['site'][number] & { boxes?: number[][] };
  const o = v as Omit<DesignFile, 'site'> & { digBoxes?: number[][]; site: Group[] };
  if (!o.digBoxes && !o.site.some((g) => g.boxes)) return v;
  const { digBoxes, ...rest } = o;
  const digs = digBoxes ? boxList(digBoxes).sort((a, b) => b[1] - a[1] || a[0] - b[0] || a[2] - b[2]) : o.digs;
  const site = o.site.map(({ boxes, ...g }: Group) => (boxes ? { ...g, cells: [...g.cells, ...boxList(boxes)] } : g));
  return { ...rest, digs, site };
}

/** Write a design's file (packed; a large one without indentation). */
export function writeDesignJson(file: string, d: DesignFile): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const big = d.blocks + d.siteBlocks + d.digs.length > COMPACT_FROM;
  writeFileSync(tmp, `${big ? JSON.stringify(packDesign(d)) : JSON.stringify(packDesign(d), null, 1)}\n`);
  renameSync(tmp, file);
}

/** A name no design and no structure file has yet (`hut`, `hut_2`, ...): `taken` says whether a name is used. */
export function freeName(want: string, taken: (name: string) => boolean): string {
  const base = (DESIGN_NAME_RE.test(want) ? want : want.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+/, '').slice(0, 36)) || 'design';
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const n = `${base.slice(0, 36)}_${i}`;
    if (!taken(n)) return n;
  }
  return `${base.slice(0, 30)}_${Date.now() % 1_000_000}`;
}

export function saveDesign(dir: string, d: DesignFile): string {
  const file = designPath(dir, d.name);
  writeDesignJson(file, d);
  return file;
}

export function loadDesign(dir: string, name: string): DesignFile | undefined {
  let file: string;
  try {
    file = designPath(dir, name);
  } catch {
    return undefined;
  }
  if (!existsSync(file)) return undefined;
  try {
    return unpackDesign(JSON.parse(readFileSync(file, 'utf8')) as unknown);
  } catch {
    return undefined;
  }
}

/** Every design in the folder, the newest first. */
export function listDesigns(dir: string): DesignFile[] {
  return scanDesigns(dir).designs;
}

/** A file in the designs folder that is no design one can open: its name and why, in plain words. */
export interface BrokenDesign {
  name: string;
  why: string;
}

/**
 * Track PH1: every design in the folder, the newest first, and the `.json` files that cannot be opened (not readable,
 * not JSON, not a design, or no design name), by name: one such file never hides the others.
 */
export function scanDesigns(dir: string): { designs: DesignFile[]; broken: BrokenDesign[] } {
  const designs: DesignFile[] = [];
  const broken: BrokenDesign[] = [];
  let files: string[];
  try {
    files = existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    files = [];
  }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const name = f.slice(0, -5);
    if (!DESIGN_NAME_RE.test(name)) {
      broken.push({ name, why: 'its file name is no design name' });
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(dir, f), 'utf8');
    } catch {
      broken.push({ name, why: 'the file cannot be read' });
      continue;
    }
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      broken.push({ name, why: 'the file is not JSON (cut short or damaged)' });
      continue;
    }
    let d: DesignFile | undefined;
    try {
      d = unpackDesign(v);
    } catch {
      d = undefined;
    }
    if (d) designs.push(d);
    else broken.push({ name, why: 'the file is not a design this bot reads' });
  }
  designs.sort((a, b) => b.created.localeCompare(a.created) || a.name.localeCompare(b.name));
  broken.sort((a, b) => a.name.localeCompare(b.name));
  return { designs, broken };
}

/** Remove a design and its versions (versions.ts); false when there is none of that name. */
export function forgetDesign(dir: string, name: string): boolean {
  if (!loadDesign(dir, name)) return false;
  rmSync(designPath(dir, name), { force: true });
  rmSync(join(dir, 'versions', name), { recursive: true, force: true });
  return true;
}

// ---- the month's spend ------------------------------------------------------------------------------------------

/** The spend file beside the designs folder. */
export function spendFile(dir: string): string {
  return join(dirname(dir), 'design-spend.json');
}

/** `2026-12` (UTC, the Claude Console's month). */
export function monthKey(t: number): string {
  return new Date(t).toISOString().slice(0, 7);
}

interface MonthData {
  usd: number;
  calls: number;
  /** decision 0170 addendum 3: the same by model (a month written before has none). */
  models?: Record<string, { usd: number; calls: number }>;
}

interface SpendData {
  months: Record<string, MonthData>;
}

function readSpendData(file: string): SpendData {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<SpendData>;
    return { months: v.months && typeof v.months === 'object' ? v.months : {} };
  } catch {
    return { months: {} };
  }
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** What designs cost this month (UTC) and how many calls. */
export function monthSpend(file: string, now: number): { usd: number; calls: number } {
  const m = readSpendData(file).months[monthKey(now)];
  return { usd: n(m?.usd), calls: n(m?.calls) };
}

/**
 * This month's spend by model, the dearest first (calls counted before models were: `unknown`, so the parts add up to
 * the month's whole).
 */
export function monthByModel(file: string, now: number): { model: string; usd: number; calls: number }[] {
  const m = readSpendData(file).months[monthKey(now)];
  if (!m) return [];
  const out = Object.entries(m.models && typeof m.models === 'object' ? m.models : {}).map(([model, v]) => ({ model, usd: n(v?.usd), calls: n(v?.calls) }));
  const usd = n(m.usd) - out.reduce((s, o) => s + o.usd, 0);
  const calls = n(m.calls) - out.reduce((s, o) => s + o.calls, 0);
  if (calls > 0) out.push({ model: 'unknown', usd: Math.max(0, usd), calls });
  return out.sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));
}

/** Count a call's cost in this month's spend (and in its model's, when it is said). */
export function addSpend(file: string, usd: number, now: number, model?: string): { usd: number; calls: number } {
  const d = readSpendData(file);
  const k = monthKey(now);
  const m = d.months[k] ?? { usd: 0, calls: 0 };
  const add = Math.max(0, usd);
  const next: MonthData = { ...m, usd: n(m.usd) + add, calls: n(m.calls) + 1 };
  if (model) {
    const models = { ...(m.models ?? {}) };
    const was = models[model];
    models[model] = { usd: n(was?.usd) + add, calls: n(was?.calls) + 1 };
    next.models = models;
  }
  d.months[k] = next;
  writeJson(file, d);
  return { usd: next.usd, calls: next.calls };
}
