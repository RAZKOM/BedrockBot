// docs/dev/home.md "Chest memory": what the bot knows about the containers at home.
// One record per container block the bot has found (chest, trapped chest, barrel, shulker box): its
// position and kind, what it held when the bot last looked inside (items by name, free slots, room on
// partial stacks, empty and full shulker boxes), whether it is a double chest (and its other half),
// when it was read, and the label the owner gave it (`!chests label x y z ores`).
//
// Like the herd marks (herds.ts) this is a small sidecar of the world cache's directory:
// `<cache dir>[/dim<n>]/chests.json`, written atomically with the cache's flush (WorldCache.flush /
// flushSync) and read lazily on the first lookup. Without a directory (no world cache attached:
// tests, `BEDROCKBOT_CACHE=0`) the memory lives in memory only.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Vec3 } from '../types.ts';

/** One elytra lying loose in a container when it was read. */
export interface ElytraWear {
  /** Uses left (of 432). */
  left: number;
  mending?: true;
  /** The Unbreaking level (absent: none). */
  unbreaking?: number;
  /** How many enchantments it has (absent: none; the crafting grid's join keeps none). */
  enchants?: number;
  /** The anvil's prior-work tag (NBT `RepairCost`; absent: 0). */
  repairCost?: number;
}

export interface ChestRecord {
  x: number;
  y: number;
  z: number;
  /** Block name: chest, trapped_chest, barrel, undyed_shulker_box ... */
  kind: string;
  /** The owner's label (`ores`, `wood`, `food`, `blocks`, `junk`, `tools`, or free text). */
  label?: string;
  /** decision 0166: what the bot read on the container when it last opened it: its own name (an anvil name) or a sign on it; a family word there names its family. */
  sign?: string;
  /** Window size when read (27; a double chest 54); 0 = never opened. */
  size: number;
  /** Free slots when read. */
  free: number;
  /** Slots holding something when read. */
  stacks: number;
  /** Items by name when read. */
  contents: Record<string, number>;
  /** Room left on partial stacks by item name when read. */
  room: Record<string, number>;
  /** Shulker boxes inside: without items / with items. */
  boxes: { empty: number; full: number };
  /** items inside the full shulker boxes by name (`!bring`, the `!get` hint); absent when none. */
  inBoxes?: Record<string, number>;
  /** the same per full box, in slot order (`!bring` takes a box whole or takes items out of it by what one box holds); absent when none. */
  boxList?: Record<string, number>[];
  /** Full stacks (count = max stack size) by item name when read (the tidy steps need 27 of them); absent when none. */
  fullStacks?: Record<string, number>;
  /** Loose items with Mending by name when read (enchanted_book: the Mending books; `!mending`); absent: read before it was kept. */
  mending?: Record<string, number>;
  /**
   * Track EV1 (decision 0176): loose items with Silk Touch by name when read (enchanted_book: the Silk Touch books a Silk
   * Touch pickaxe is made with; `!get silk_touch_pickaxe`, `!vault`); absent: read before it was kept.
   */
  silk?: Record<string, number>;
  /**
   * Track RF36: loose items with any enchantment by name when read (the vault's fill asks a chest only for the plain ones
   * it holds: on the Realm 7 of 18 withdraws opened a chest whose pieces of the name were all enchanted and took nothing);
   * absent: read before it was kept.
   */
  enchanted?: Record<string, number>;
  /**
   * Track RF59 (Realm check 55): the uses left of each loose plain tool, weapon or armour piece by name when read (a
   * `!get`'s start line counts only the ones its wear rule takes: `!get iron_shovel 1` said `from the chests at home (1
   * there)` for a 10/250 shovel it then left as worn); absent: none, or read before it was kept.
   */
  gearLeft?: Record<string, number[]>;
  /**
   * Track ST1: the loose enchanted books by their enchantments when read (`Efficiency IV`, `Unbreaking II, Mending`: the
   * books the Silk Touch rolls made and put away, and the owner's); absent: none, or read before it was kept.
   */
  books?: Record<string, number>;
  /**
   * Track RF12 (W4): the highest Lure level of the loose fishing rods when read (a rod's price as a source of experience:
   * a Lure III rod taken out of a chest was priced at the plain rate); absent: no rod with Lure, or read before it was kept.
   */
  lure?: number;
  /**
   * Track RF21 (F4): the best rank (combat/bow.ts bowScore) of the loose bows when read: the bow kit and `!get bow` walk to
   * the chest with the best bow, not the nearest (RC21: the nearest chest's best was taken over a better one in the other);
   * absent: no bow that shoots, or read before it was kept.
   */
  bow?: number;
  /**
   * The loose elytras when read, each with its wear (`!elytra status`, the spare renewal: with counts alone a parked or
   * fresh elytra was called a worn spare); absent: none, or read before it was kept.
   */
  elytra?: ElytraWear[];
  /** A double chest (54 slots). */
  double: boolean;
  /** The other half of a double chest (never a target of its own). */
  partner?: Vec3;
  /** Wall-clock ms of the last read (Date.now()); 0 = found but never opened. */
  readAt: number;
  /** why the last scan could not get to it (`no path`, `path 40 blocks`, `goto: unreachable`); scans skip it for an hour (or until `!chests scan`). */
  unreachable?: string;
  /** wall-clock ms when it was found unreachable. */
  unreachableAt?: number;
  /**
   * Track RF56: the cell the walk or the probe that found it unreachable started from: a mark made from somewhere else
   * than where the bot stands now is probed again (logistics.ts markedAway), whatever its age.
   */
  unreachableFrom?: Vec3;
  /**
   * Track RF58: the walk or the probe that made the mark never left its start, shut in (nav/navigator.ts shutNodes): the
   * places it could walk to from there. Such a mark says nothing of any other cell: it is probed again from anywhere else.
   */
  unreachableShut?: number;
}

/** What the home skills use (WorldCache.chests, or an in-memory ChestMemory). */
export interface ChestMemoryStore {
  get(p: Vec3): ChestRecord | undefined;
  set(r: ChestRecord): void;
  delete(p: Vec3): boolean;
  /** Records within `radius` (3D, block centres) of `origin`, nearest first. */
  near(origin: Vec3, radius: number): ChestRecord[];
  all(): ChestRecord[];
  readonly size: number;
  /** Decision 0065 (the storage index): every dimension's records; absent on fakes (then only the current one counts). */
  byDimension?(): { dim: number; records: ChestRecord[] }[];
  /** Decision 0065: called after every set / delete (the panel's storage topic); returns the unsubscribe. */
  onChange?(fn: (dim: number, p: Vec3) => void): () => void;
}

export const CHEST_FILE = 'chests.json';
const FILE_VERSION = 1;

export interface ChestMemoryOptions {
  /** The cache directory (`<config dir>/cache/<server id>`); undefined = in memory only. */
  dir?: string | undefined;
  /** The dimension lookups refer to. Default 0 (overworld). */
  dimension?: () => number;
  readOnly?: boolean;
  /** Records kept per dimension (the oldest reads are dropped). Default 512. */
  max?: number;
}

export const chestKey = (p: Vec3): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

export class ChestMemory implements ChestMemoryStore {
  private readonly dims = new Map<number, Map<string, ChestRecord>>();
  private readonly dirty = new Set<number>();
  private readonly dir: string | undefined;
  private readonly dimension: () => number;
  private readonly readOnly: boolean;
  private readonly max: number;
  private writing: Promise<void> | undefined;
  private readonly listeners = new Set<(dim: number, p: Vec3) => void>(); // decision 0065
  errors = 0;
  lastError: string | undefined;

  constructor(opts: ChestMemoryOptions = {}) {
    this.dir = opts.dir;
    this.dimension = opts.dimension ?? (() => 0);
    this.readOnly = opts.readOnly ?? false;
    this.max = opts.max ?? 512;
  }

  fileOf(dim: number): string | undefined {
    if (!this.dir) return undefined;
    return dim === 0 ? join(this.dir, CHEST_FILE) : join(this.dir, `dim${dim}`, CHEST_FILE);
  }

  private records(dim = this.dimension()): Map<string, ChestRecord> {
    let m = this.dims.get(dim);
    if (m) return m;
    m = new Map();
    this.dims.set(dim, m);
    const file = this.fileOf(dim);
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; chests?: unknown };
        if (raw.version === FILE_VERSION && Array.isArray(raw.chests)) {
          for (const v of raw.chests) {
            const r = parseRecord(v);
            if (r) m.set(chestKey(r), r);
          }
        }
      } catch (e) {
        this.errors++;
        this.lastError = `reading ${file}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    return m;
  }

  get size(): number {
    return this.records().size;
  }

  get(p: Vec3): ChestRecord | undefined {
    return this.records().get(chestKey(p));
  }

  set(r: ChestRecord): void {
    const dim = this.dimension();
    const m = this.records(dim);
    const k = chestKey(r);
    m.delete(k);
    m.set(k, r);
    while (m.size > this.max) {
      let oldest: string | undefined;
      let at = Infinity;
      for (const [kk, v] of m) {
        if (v.readAt < at) {
          at = v.readAt;
          oldest = kk;
        }
      }
      if (oldest === undefined) break;
      m.delete(oldest);
    }
    this.dirty.add(dim);
    this.changed(dim, r);
  }

  delete(p: Vec3): boolean {
    const dim = this.dimension();
    const had = this.records(dim).delete(chestKey(p));
    if (had) {
      this.dirty.add(dim);
      this.changed(dim, p);
    }
    return had;
  }

  /** Decision 0065: the storage index reads every dimension (overworld, nether, the end, and any other loaded). */
  byDimension(): { dim: number; records: ChestRecord[] }[] {
    const dims = new Set([0, 1, 2, ...this.dims.keys()]);
    return [...dims].sort((a, b) => a - b).map((dim) => ({ dim, records: [...this.records(dim).values()] }));
  }

  /** Decision 0065: a listener for every set / delete (the panel's storage topic); a listener that throws is ignored. */
  onChange(fn: (dim: number, p: Vec3) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private changed(dim: number, p: Vec3): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(dim, p);
      } catch {
        // a listener's problem is its own
      }
    }
  }

  near(origin: Vec3, radius: number): ChestRecord[] {
    const out: { r: ChestRecord; d: number }[] = [];
    for (const r of this.records().values()) {
      const d = Math.hypot(r.x + 0.5 - origin.x, r.y + 0.5 - origin.y, r.z + 0.5 - origin.z);
      if (d <= radius) out.push({ r, d });
    }
    out.sort((a, b) => a.d - b.d);
    return out.map((o) => o.r);
  }

  all(): ChestRecord[] {
    return [...this.records().values()];
  }

  private snapshot(dim: number): string {
    return `${JSON.stringify({ version: FILE_VERSION, chests: [...(this.dims.get(dim)?.values() ?? [])] })}\n`;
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

/** Track RF59: a file's lists of uses left by name made whole (non-numbers dropped, empty lists left out). */
function usesLists(v: unknown): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [k, l] of Object.entries(v as Record<string, unknown>)) {
    const ns = Array.isArray(l) ? l.map(Number).filter((n) => Number.isFinite(n)) : [];
    if (ns.length) out[k] = ns;
  }
  return out;
}

function numbers(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, c] of Object.entries(v as Record<string, unknown>)) {
    const n = Number(c);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

/** A file's elytra wear list made whole (entries without a number of uses are dropped). */
function wearList(v: readonly unknown[]): ElytraWear[] {
  const out: ElytraWear[] = [];
  for (const x of v) {
    const e = (x ?? {}) as Record<string, unknown>;
    const left = Number(e.left);
    if (!Number.isFinite(left)) continue;
    const n = (k: string): number => (Number.isFinite(Number(e[k])) && Number(e[k]) > 0 ? Number(e[k]) : 0);
    out.push({ left, ...(e.mending === true ? { mending: true as const } : {}), ...(n('unbreaking') ? { unbreaking: n('unbreaking') } : {}), ...(n('enchants') ? { enchants: n('enchants') } : {}), ...(n('repairCost') ? { repairCost: n('repairCost') } : {}) });
  }
  return out;
}

function parseRecord(v: unknown): ChestRecord | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const n = ['x', 'y', 'z', 'size', 'free', 'stacks', 'readAt'].map((k) => Number(o[k] ?? 0));
  if (!n.every((x) => Number.isFinite(x)) || typeof o.kind !== 'string') return undefined;
  const b = (o.boxes ?? {}) as { empty?: unknown; full?: unknown };
  const p = o.partner as Vec3 | undefined;
  const partner = p && [p.x, p.y, p.z].every((x) => Number.isFinite(Number(x))) ? { x: Number(p.x), y: Number(p.y), z: Number(p.z) } : undefined;
  const u = o.unreachableFrom as Vec3 | undefined;
  const from = u && [u.x, u.y, u.z].every((x) => Number.isFinite(Number(x))) ? { x: Number(u.x), y: Number(u.y), z: Number(u.z) } : undefined;
  return {
    x: n[0]!,
    y: n[1]!,
    z: n[2]!,
    kind: o.kind,
    ...(typeof o.label === 'string' && o.label ? { label: o.label } : {}),
    ...(typeof o.sign === 'string' && o.sign ? { sign: o.sign } : {}),
    size: n[3]!,
    free: n[4]!,
    stacks: n[5]!,
    contents: numbers(o.contents),
    room: numbers(o.room),
    boxes: { empty: Number(b.empty ?? 0) || 0, full: Number(b.full ?? 0) || 0 },
    ...(o.inBoxes && typeof o.inBoxes === 'object' && Object.keys(numbers(o.inBoxes)).length ? { inBoxes: numbers(o.inBoxes) } : {}),
    ...(Array.isArray(o.boxList) && o.boxList.length ? { boxList: o.boxList.map(numbers) } : {}),
    ...(o.fullStacks && typeof o.fullStacks === 'object' && Object.keys(numbers(o.fullStacks)).length ? { fullStacks: numbers(o.fullStacks) } : {}),
    ...(o.mending && typeof o.mending === 'object' ? { mending: numbers(o.mending) } : {}),
    ...(o.silk && typeof o.silk === 'object' ? { silk: numbers(o.silk) } : {}),
    ...(o.enchanted && typeof o.enchanted === 'object' ? { enchanted: numbers(o.enchanted) } : {}),
    ...(o.gearLeft && typeof o.gearLeft === 'object' ? { gearLeft: usesLists(o.gearLeft) } : {}), // Track RF59
    ...(o.books && typeof o.books === 'object' ? { books: numbers(o.books) } : {}), // Track ST1
    ...(Number(o.lure) > 0 ? { lure: Number(o.lure) } : {}),
    ...(Number(o.bow) > 0 ? { bow: Number(o.bow) } : {}),
    ...(Array.isArray(o.elytra) && o.elytra.length ? { elytra: wearList(o.elytra) } : {}),
    double: o.double === true,
    ...(partner ? { partner } : {}),
    readAt: n[6]!,
    ...(typeof o.unreachable === 'string' && o.unreachable ? { unreachable: o.unreachable, unreachableAt: Number(o.unreachableAt) || 0, ...(from ? { unreachableFrom: from } : {}), ...(Number(o.unreachableShut) > 0 ? { unreachableShut: Number(o.unreachableShut) } : {}) } : {}),
  };
}
