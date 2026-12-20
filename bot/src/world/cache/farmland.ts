// Track RF45 (Realm check 42, docs/dev/farming.md "Farmland the farm knows"): the farmland cells the farmer has seen, and
// the chests near a field it found no way to. A cell of a field that is dirt now is tilled only when this record says it
// was farmland: the owner's dirt (a terrace's step, a path) was never farmland the farmer saw, so it is never tilled. On
// the Realm the rule before (RF44: dirt with farmland on all four sides) tilled 8 of the owner's step cells, dirt for
// months. A chest a run found no way to is kept out of the next runs' choice for CHEST_REFUSED_MS; Track RF54: so is one a
// run found full, for the items it had no room for, until it is read again with room (skills/farm/farmer.ts refusedBefore).
//
// Like the herd marks (herds.ts) a small sidecar of the world cache's directory, `<cache dir>[/dim<n>]/farm.json`,
// written with the cache's flush (WorldCache.flush / flushSync) and read lazily on the first lookup; in memory only
// without a directory (tests, `BEDROCKBOT_CACHE=0`).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Vec3 } from '../types.ts';

export const FARM_FILE = 'farm.json';
const FILE_VERSION = 1;

/** A cell not seen as farmland for this long is forgotten (the owner may have made it something else since). */
export const FARMLAND_KEEP_MS = 30 * 24 * 3600_000;
/** A cell seen again is written again only after this long (a field of 1 600 cells is scanned every round). */
export const FARMLAND_REFRESH_MS = 3600_000;
/** Cells kept per dimension (the ones seen longest ago dropped). */
export const FARMLAND_MAX = 65_536;
/** How long a chest with no way to it (Track RF54: or found full) stays out of the farm's choice. */
export const CHEST_REFUSED_MS = 24 * 3600_000;

/** One farmland cell as last seen. */
export interface FarmlandCell extends Vec3 {
  /** The crop block on it when last seen with one (`carrots`), else undefined. */
  crop?: string | undefined;
  /** Wall-clock ms it was last seen as farmland. */
  at: number;
}

/** A chest the farm found no use, kept out of its choice until `until`. */
export interface RefusedChest extends Vec3 {
  why: string;
  /** Wall-clock ms. */
  until: number;
  /** Track RF54: wall-clock ms it was found no use (a read of the chest after it says whether it still is). */
  at?: number;
  /** Track RF54: a full chest: the items it had no room for (another item may still go in). */
  items?: string[];
}

/** What the farmer uses (WorldCache.farm, or an in-memory FarmlandMemory). */
export interface FarmlandRecord {
  /** The soil at `p` is farmland now (with `crop` on it when there is one). */
  seen(p: Vec3, crop?: string): void;
  /** The cell's record when it was seen as farmland within FARMLAND_KEEP_MS. */
  get(p: Vec3): FarmlandCell | undefined;
  /** The cell is no farmland any more by the owner's hand (a path, a block): forgotten. */
  forget(p: Vec3): void;
  /** Known cells with x, y, z within [min, max] (inclusive). */
  within(min: Vec3, max: Vec3): FarmlandCell[];
  /** Keep the chest out of the farm's choice for `ms` (Track RF54: `items`, a full chest's items it had no room for). */
  refuseChest(p: Vec3, why: string, ms?: number, items?: readonly string[]): void;
  /** The chest's refusal while it holds. */
  chestRefused(p: Vec3): RefusedChest | undefined;
}

export interface FarmlandMemoryOptions {
  /** The cache directory (`<config dir>/cache/<server id>`); undefined = in memory only. */
  dir?: string | undefined;
  /** The dimension lookups refer to. Default 0 (overworld). */
  dimension?: () => number;
  readOnly?: boolean;
  now?: () => number;
  max?: number;
}

interface DimData {
  cells: Map<string, FarmlandCell>;
  chests: Map<string, RefusedChest>;
}

const key = (p: Vec3): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

export class FarmlandMemory implements FarmlandRecord {
  private readonly dims = new Map<number, DimData>();
  private readonly dirty = new Set<number>();
  private readonly dir: string | undefined;
  private readonly dimension: () => number;
  private readonly readOnly: boolean;
  private readonly now: () => number;
  private readonly max: number;
  private writing: Promise<void> | undefined;
  errors = 0;
  lastError: string | undefined;

  constructor(opts: FarmlandMemoryOptions = {}) {
    this.dir = opts.dir;
    this.dimension = opts.dimension ?? (() => 0);
    this.readOnly = opts.readOnly ?? false;
    this.now = opts.now ?? (() => Date.now());
    this.max = opts.max ?? FARMLAND_MAX;
  }

  /** `dir` for the overworld, `dir/dim<n>` for the others (like the region files). */
  fileOf(dim: number): string | undefined {
    if (!this.dir) return undefined;
    return dim === 0 ? join(this.dir, FARM_FILE) : join(this.dir, `dim${dim}`, FARM_FILE);
  }

  private data(dim = this.dimension()): DimData {
    let d = this.dims.get(dim);
    if (d) return d;
    d = { cells: new Map(), chests: new Map() };
    this.dims.set(dim, d);
    const file = this.fileOf(dim);
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; cells?: unknown; chests?: unknown };
        if (raw.version === FILE_VERSION) {
          if (Array.isArray(raw.cells))
            for (const v of raw.cells) {
              if (!Array.isArray(v)) continue;
              const n = v.slice(0, 4).map(Number);
              if (n.length < 4 || !n.every(Number.isFinite)) continue;
              const c: FarmlandCell = { x: n[0]!, y: n[1]!, z: n[2]!, at: n[3]!, ...(typeof v[4] === 'string' && v[4] ? { crop: v[4] } : {}) };
              d.cells.set(key(c), c);
            }
          if (Array.isArray(raw.chests))
            for (const v of raw.chests) {
              const o = (v ?? {}) as Record<string, unknown>;
              const n = ['x', 'y', 'z', 'until'].map((k) => Number(o[k]));
              if (!n.every(Number.isFinite)) continue;
              const c: RefusedChest = { x: n[0]!, y: n[1]!, z: n[2]!, until: n[3]!, why: typeof o.why === 'string' ? o.why : 'no use' };
              if (Number.isFinite(Number(o.at)) && o.at !== undefined) c.at = Number(o.at);
              if (Array.isArray(o.items)) c.items = o.items.filter((x): x is string => typeof x === 'string');
              d.chests.set(key(c), c);
            }
        }
      } catch (e) {
        this.errors++;
        this.lastError = `reading ${file}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    return d;
  }

  get size(): number {
    return this.data().cells.size;
  }

  seen(p: Vec3, crop?: string): void {
    const dim = this.dimension();
    const cells = this.data(dim).cells;
    const k = key(p);
    const old = cells.get(k);
    const now = this.now();
    const c = crop ?? old?.crop;
    if (old && old.crop === c && now - old.at < FARMLAND_REFRESH_MS) return;
    cells.delete(k); // newest last
    cells.set(k, { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: now, ...(c ? { crop: c } : {}) });
    while (cells.size > this.max) {
      const first = cells.keys().next().value;
      if (first === undefined) break;
      cells.delete(first);
    }
    this.dirty.add(dim);
  }

  get(p: Vec3): FarmlandCell | undefined {
    const c = this.data().cells.get(key(p));
    return c && this.now() - c.at <= FARMLAND_KEEP_MS ? c : undefined;
  }

  forget(p: Vec3): void {
    const dim = this.dimension();
    if (this.data(dim).cells.delete(key(p))) this.dirty.add(dim);
  }

  within(min: Vec3, max: Vec3): FarmlandCell[] {
    const out: FarmlandCell[] = [];
    const now = this.now();
    for (const c of this.data().cells.values()) {
      if (c.x < min.x || c.x > max.x || c.y < min.y || c.y > max.y || c.z < min.z || c.z > max.z) continue;
      if (now - c.at <= FARMLAND_KEEP_MS) out.push(c);
    }
    return out;
  }

  refuseChest(p: Vec3, why: string, ms = CHEST_REFUSED_MS, items?: readonly string[]): void {
    const dim = this.dimension();
    const now = this.now();
    this.data(dim).chests.set(key(p), { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), why, until: now + ms, at: now, ...(items?.length ? { items: [...items] } : {}) });
    this.dirty.add(dim);
  }

  chestRefused(p: Vec3): RefusedChest | undefined {
    const dim = this.dimension();
    const chests = this.data(dim).chests;
    const c = chests.get(key(p));
    if (!c) return undefined;
    if (c.until > this.now()) return c;
    chests.delete(key(p));
    this.dirty.add(dim);
    return undefined;
  }

  private snapshot(dim: number): string {
    const d = this.dims.get(dim);
    const now = this.now();
    const cells = [...(d?.cells.values() ?? [])].map((c) => (c.crop ? [c.x, c.y, c.z, c.at, c.crop] : [c.x, c.y, c.z, c.at]));
    const chests = [...(d?.chests.values() ?? [])].filter((c) => c.until > now);
    return `${JSON.stringify({ version: FILE_VERSION, cells, chests })}\n`;
  }

  /** Writes the changed dimensions (async, temp file + rename). */
  async flush(): Promise<void> {
    if (this.readOnly || !this.dir || this.dirty.size === 0) return;
    if (this.writing) await this.writing;
    const dims = [...this.dirty];
    this.dirty.clear();
    const p = (async () => {
      for (const dim of dims) {
        const file = this.fileOf(dim)!;
        const tmp = `${file}.${process.pid}.tmp`;
        try {
          await mkdir(dirname(file), { recursive: true });
          await writeFile(tmp, this.snapshot(dim), 'utf8');
          await rename(tmp, file);
        } catch (e) {
          this.dirty.add(dim);
          this.errors++;
          this.lastError = `writing ${file}: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    })();
    this.writing = p;
    await p;
    if (this.writing === p) this.writing = undefined;
  }

  /** Synchronous write of the changed dimensions (exit). */
  flushSync(): void {
    if (this.readOnly || !this.dir) return;
    for (const dim of [...this.dirty]) {
      const file = this.fileOf(dim)!;
      try {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, this.snapshot(dim), 'utf8');
        renameSync(tmp, file);
        this.dirty.delete(dim);
      } catch (e) {
        this.errors++;
        this.lastError = `writing ${file}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  }
}
