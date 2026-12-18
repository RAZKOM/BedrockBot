// Track B3 (decision 0128, docs/build.md "Resume"): a build's progress on disk, so `!build resume` (and a start after a
// restart, the `buildResume` setting) goes on where it stopped.
//
// The file is <config dir>/build/<server>.json (BEDROCKBOT_BUILD_DIR/<server>.json for tests; `buildProgress` in the CLI
// values names a file of its own; memory only with --no-config). It holds the command (its words and the feet it was
// typed at, so `~` and a file's default anchor come out the same), the label, a structure file's name and SHA-256, the
// targets' box, the cells done as a bitset over that box (base64), who started it (the fetch's commands run as them),
// and the state: `running` (the bot went away while building: a restart resumes it), `stopped` (`!build stop`, a death,
// a stop: only `!build resume` goes on) or `done`. Written atomically (a temp file, then a rename), at most every
// SAVE_MS while cells are done and at once when the state changes.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { waypointsLocation } from '../../waypoints/store.ts';
import type { BuildKind, Cell } from './types.ts';
import { plural } from '../../chat/style.ts';

/** Saves while cells are done: at most this often. */
export const SAVE_MS = 10_000;
/** A scaffold block placed is saved within this (a restart right after a pillar still knows its column). */
export const SCAFFOLD_SAVE_MS = 1000;
/**
 * The most cells a progress box holds: 16 Mi, a 2 MiB bitset in memory (Track B7: a map art's box is 9.5 M cells; 8 Mi
 * before).
 */
export const PROGRESS_MAX_CELLS = 16 * 1024 * 1024;
/** Track B7: a bitset larger than this is saved deflated (`z`: a map art's 1.2 MB of mostly zeros saves as a few KB). */
export const PROGRESS_DEFLATE_BYTES = 64 * 1024;

export type ProgressState = 'running' | 'stopped' | 'done';

export interface ProgressOwner {
  type: string;
  source: string;
  xuid: string;
}

export interface ProgressData {
  v: 1;
  /** The `!build` words (without `build`). */
  args: string[];
  /** The feet the command was typed at. */
  feet: Cell;
  label: string;
  kind: BuildKind;
  /** A structure file: its name and the SHA-256 of what was read (its bytes). */
  file?: { name: string; sha256: string };
  /** The targets' box (the bitset's cells, x fastest, then z, then y). */
  box: { min: Cell; max: Cell };
  /** Target cells (without the refused ones). */
  total: number;
  /** Cells done. */
  count: number;
  /**
   * Track B33 (decision 0160 addendum 4): cells of the build holding another block when it ended, left as they are (in
   * `total`, never in `count`): a build done but for them is done (`resumable` false).
   */
  held?: number;
  done: string;
  /** Track B7: `done` is deflated (raw deflate, then base64). */
  z?: 1;
  /**
   * Track B30 (decision 0160 addendum): a valley map art's supports, a bitset over the box as `done` is (always deflated,
   * base64), kept when the build starts: a resume builds the same supports (BuildProgress.supportCells).
   */
  supports?: string;
  state: ProgressState;
  fetch: boolean;
  /** Scaffold blocks of the build out in the world (`x,y,z`): a resume digs those still there first. */
  scaffolds?: string[];
  /**
   * Track B22 (decision 0160): scaffold blocks left hidden under the build, as column runs `x,y,z,n` (n blocks up from
   * x y z): never dug, and up on them is up on the build (the way down reads them).
   */
  kept?: string[];
  /**
   * Track B4 (decision 0129): shulker boxes the build set down and has not picked up again (`x,y,z`): standing (an
   * interrupted break) or broken and lying on the ground. Saved as soon as it changes; a resume picks them up first.
   */
  boxes?: { standing: string[]; left: string[] };
  owner?: ProgressOwner;
  /**
   * Track RF33: the dimension the build is in (undefined: a progress from before). A resume in another dimension is
   * refused: its cells and its scaffold left out are at the same coordinates in the other one.
   */
  dim?: number;
  /**
   * Track B15 (decision 0144): the shulker box kinds the build places and the items it uses: after a restart the home
   * chores still know a stopped build's boxes and items (no box of them a spare, none of them boxed).
   */
  kinds?: { boxes: string[]; items: string[]; loose?: string[] };
  /** ISO time of the save. */
  at: string;
}

/** The progress file: `buildProgress` in the values, BEDROCKBOT_BUILD_DIR/<server>.json, <config dir>/build/<server>.json, or none (--no-config). */
export function buildProgressFile(values: Readonly<Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!values) return undefined;
  if (typeof values.buildProgress === 'string' && values.buildProgress) return values.buildProgress;
  const loc = waypointsLocation(values, env);
  const name = `${loc.server.replace(/[^\w.-]/g, '_')}.json`;
  if (env.BEDROCKBOT_BUILD_DIR) return join(env.BEDROCKBOT_BUILD_DIR, name);
  return loc.file ? join(dirname(dirname(loc.file)), 'build', basename(name)) : undefined;
}

/** SHA-256 of a file's bytes, or of `fallback` when the file cannot be read (a structure made in a test). */
export function fileHash(file: string | undefined, fallback: () => string): string {
  const h = createHash('sha256');
  try {
    if (file && existsSync(file)) {
      h.update(readFileSync(file));
      return h.digest('hex');
    }
  } catch {
    // the fallback below
  }
  h.update(fallback());
  return h.digest('hex');
}

const CELL_KEY = /^-?\d+,-?\d+,-?\d+$/;
const KEPT_KEY = /^-?\d+,-?\d+,-?\d+,\d+$/;

const volume = (b: { min: Cell; max: Cell }) => (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);

/** The saved progress, or undefined (no file; unreadable: logged). */
export function loadProgress(file: string | undefined, warn: (m: string) => void = () => undefined): ProgressData | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as ProgressData;
    if (d?.v === 1 && Array.isArray(d.args) && d.box && typeof d.done === 'string') return d;
    warn(`build: ${file} is not a build progress file (v 1)`);
  } catch (e) {
    warn(`build: ${file} could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  return undefined;
}

/** A build's cells done and its state, kept in memory and written to the file. */
export class BuildProgress {
  readonly data: ProgressData;
  private readonly bits: Uint8Array;
  private readonly sx: number;
  private readonly sz: number;
  private readonly file: string | undefined;
  private savedAt = -Infinity;
  private dirty = false;
  private readonly now: () => number;
  private readonly warn: (m: string) => void;
  private readonly scaff = new Set<string>();
  /** Track B22: the kept scaffold runs (`x,y,z,n`). */
  private readonly keptRuns = new Set<string>();
  /** Track B4: the boxes out (`x,y,z`). */
  private boxesOut: { standing: string[]; left: string[] } = { standing: [], left: [] };
  /** Track B30: a valley art's supports over the box (undefined: none kept, a progress from before). */
  private sup: Uint8Array | undefined;

  constructor(file: string | undefined, data: Omit<ProgressData, 'v' | 'done' | 'count' | 'at' | 'state'> & Partial<Pick<ProgressData, 'done' | 'count' | 'state'>>, o: { now?: () => number; warn?: (m: string) => void } = {}) {
    const n = volume(data.box);
    if (n > PROGRESS_MAX_CELLS) throw new Error(`a box of ${plural(n, 'cell')} is too big to keep progress for`);
    this.file = file;
    this.now = o.now ?? Date.now;
    this.warn = o.warn ?? (() => undefined);
    this.sx = data.box.max.x - data.box.min.x + 1;
    this.sz = data.box.max.z - data.box.min.z + 1;
    this.bits = new Uint8Array(Math.ceil(n / 8));
    if (data.done) {
      let b = Buffer.from(data.done, 'base64');
      if (data.z === 1) b = inflateRawSync(b, { maxOutputLength: this.bits.length + 1 });
      this.bits.set(b.subarray(0, this.bits.length));
    }
    if (typeof data.supports === 'string') {
      try {
        const sb = inflateRawSync(Buffer.from(data.supports, 'base64'), { maxOutputLength: this.bits.length + 1 });
        this.sup = new Uint8Array(this.bits.length);
        this.sup.set(sb.subarray(0, this.sup.length));
      } catch (e) {
        this.warn(`build: the supports kept in the progress could not be read (${e instanceof Error ? e.message : String(e)}): found again`);
      }
    }
    for (const k of data.scaffolds ?? []) if (CELL_KEY.test(k)) this.scaff.add(k);
    for (const k of data.kept ?? []) if (KEPT_KEY.test(k)) this.keptRuns.add(k);
    const b = data.boxes;
    if (b) this.boxesOut = { standing: (b.standing ?? []).filter((k) => CELL_KEY.test(k)), left: (b.left ?? []).filter((k) => CELL_KEY.test(k)) };
    this.data = { v: 1, ...data, done: '', count: 0, state: data.state ?? 'running', at: new Date(this.now()).toISOString() };
    delete this.data.z;
    delete this.data.scaffolds;
    delete this.data.kept;
    delete this.data.boxes;
    delete this.data.supports;
    let c = 0;
    for (const byte of this.bits) for (let k = byte; k; k &= k - 1) c++;
    this.data.count = c;
  }

  private index(c: Cell): number {
    const { min, max } = this.data.box;
    if (c.x < min.x || c.y < min.y || c.z < min.z || c.x > max.x || c.y > max.y || c.z > max.z) return -1;
    return ((c.y - min.y) * this.sz + (c.z - min.z)) * this.sx + (c.x - min.x);
  }

  has(c: Cell): boolean {
    const i = this.index(c);
    return i >= 0 && (this.bits[i >> 3]! & (1 << (i & 7))) !== 0;
  }

  /** A cell done (saved within SAVE_MS). */
  mark(c: Cell): void {
    const i = this.index(c);
    if (i < 0 || (this.bits[i >> 3]! & (1 << (i & 7))) !== 0) return;
    this.bits[i >> 3]! |= 1 << (i & 7);
    this.data.count++;
    this.dirty = true;
    if (this.now() - this.savedAt >= SAVE_MS) this.save();
  }

  /** A done cell not done any more (a resume found it changed: placed again). */
  unmark(c: Cell): void {
    const i = this.index(c);
    if (i < 0 || (this.bits[i >> 3]! & (1 << (i & 7))) === 0) return;
    this.bits[i >> 3]! &= ~(1 << (i & 7));
    this.data.count--;
    this.dirty = true;
  }

  get count(): number {
    return this.data.count;
  }

  /**
   * Track B30: the build's cells in all, as a resume counts them (its spec's: a total that held cells no longer in the
   * build said `118934 of 118730 done`). Saved with the next save.
   */
  setTotal(n: number): void {
    if (n === this.data.total) return;
    this.data.total = n;
    this.dirty = true;
  }

  /** Track B33: the cells holding another block at the build's end (left as they are; 0: none). */
  setHeld(n: number): void {
    const v = n > 0 ? n : undefined;
    if (v === this.data.held) return;
    if (v === undefined) delete this.data.held;
    else this.data.held = v;
    this.dirty = true;
  }

  /** Track B30 (decision 0160 addendum): a valley art's supports, kept for its resumes (saved with the next save). */
  setSupports(cells: readonly Cell[]): void {
    const sup = new Uint8Array(this.bits.length);
    for (const c of cells) {
      const i = this.index(c);
      if (i >= 0) sup[i >> 3]! |= 1 << (i & 7);
    }
    this.sup = sup;
    this.dirty = true;
  }

  /** Track B30: the supports kept (undefined: none kept, a progress from before; a build with none: empty). */
  supportCells(): Cell[] | undefined {
    if (!this.sup) return undefined;
    const out: Cell[] = [];
    const { min } = this.data.box;
    for (let i = 0; i < this.sup.length; i++) {
      const byte = this.sup[i]!;
      if (!byte) continue;
      for (let k = 0; k < 8; k++) {
        if (!(byte & (1 << k))) continue;
        const n = i * 8 + k;
        out.push({ x: min.x + (n % this.sx), y: min.y + Math.floor(n / (this.sx * this.sz)), z: min.z + (Math.floor(n / this.sx) % this.sz) });
      }
    }
    return out;
  }

  /** A scaffold block of the build placed (`up`) or dug. */
  scaffold(c: Cell, up: boolean): void {
    const k = `${c.x},${c.y},${c.z}`;
    if (up === this.scaff.has(k)) return;
    if (up) this.scaff.add(k);
    else this.scaff.delete(k);
    this.scaffGen++;
    this.dirty = true;
    if (up && this.now() - this.savedAt >= SCAFFOLD_SAVE_MS) this.save();
  }

  /** Track B22: `n` scaffold blocks from `base` up left hidden under the build (saved with the next save). */
  keep(base: Cell, n: number): void {
    if (n <= 0) return;
    this.keptRuns.add(`${base.x},${base.y},${base.z},${n}`);
    this.scaffGen++;
    this.dirty = true;
  }

  /** decision 0167: bumped by every scaffold block placed or dug and every kept run (a cache of the cells no walk digs). */
  get scaffoldGen(): number {
    return this.scaffGen;
  }

  private scaffGen = 0;

  /** Track B22: the scaffold runs left hidden, `[x, y, z, n]`. */
  keptRunsOf(): number[][] {
    return [...this.keptRuns].map((k) => k.split(',').map(Number));
  }

  /** The scaffold blocks out, as cells. */
  scaffoldCells(): Cell[] {
    return [...this.scaff].map((k) => {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      return { x, y, z };
    });
  }

  /**
   * Track B4: the shulker boxes out in the world now (Supply.outstanding); saved at once when it changed, so a restart
   * right after a box is set down still knows it.
   */
  setBoxes(o: { standing: readonly Cell[]; left: readonly Cell[] }): void {
    const ks = (l: readonly Cell[]) => [...new Set(l.map((c) => `${c.x},${c.y},${c.z}`))].sort();
    const next = { standing: ks(o.standing), left: ks(o.left) };
    if (JSON.stringify(next) === JSON.stringify(this.boxesOut)) return;
    this.boxesOut = next;
    this.save();
  }

  /** Track B4: the boxes out as cells (standing, left on the ground). */
  boxCells(): { standing: Cell[]; left: Cell[] } {
    const cell = (k: string): Cell => {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      return { x, y, z };
    };
    return { standing: this.boxesOut.standing.map(cell), left: this.boxesOut.left.map(cell) };
  }

  /** Every cell done, in box order. */
  *cells(): Generator<Cell> {
    const { min } = this.data.box;
    for (let i = 0; i < this.bits.length; i++) {
      const byte = this.bits[i]!;
      if (!byte) continue;
      for (let k = 0; k < 8; k++) {
        if (!(byte & (1 << k))) continue;
        const n = i * 8 + k;
        const x = n % this.sx;
        const z = Math.floor(n / this.sx) % this.sz;
        const y = Math.floor(n / (this.sx * this.sz));
        yield { x: min.x + x, y: min.y + y, z: min.z + z };
      }
    }
  }

  setState(state: ProgressState): void {
    if (this.data.state === state && !this.dirty && this.savedAt !== -Infinity) return;
    this.data.state = state;
    this.save();
  }

  /** Write the file now (nothing without a file). */
  save(): void {
    this.savedAt = this.now();
    this.dirty = false;
    if (!this.file) return;
    this.data.at = new Date(this.now()).toISOString();
    const big = this.bits.length > PROGRESS_DEFLATE_BYTES; // Track B7
    this.data.done = (big ? deflateRawSync(this.bits) : Buffer.from(this.bits)).toString('base64');
    if (big) this.data.z = 1;
    if (this.scaff.size) this.data.scaffolds = [...this.scaff];
    if (this.keptRuns.size) this.data.kept = [...this.keptRuns];
    if (this.boxesOut.standing.length || this.boxesOut.left.length) this.data.boxes = this.boxesOut;
    if (this.sup) this.data.supports = deflateRawSync(this.sup).toString('base64'); // Track B30
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      this.warn(`build: progress not saved to ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.data.done = '';
      delete this.data.z;
      delete this.data.scaffolds;
      delete this.data.kept;
      delete this.data.boxes;
      delete this.data.supports;
    }
  }

  /** Track B15: the build's box kinds and items, kept in the file (written with the next save). */
  setKinds(kinds: { boxes: string[]; items: string[]; loose?: string[] }): void {
    this.data.kinds = { boxes: [...kinds.boxes], items: [...kinds.items], ...(kinds.loose?.length ? { loose: [...kinds.loose] } : {}) }; // (Track B16: the loose-only items)
    this.dirty = true;
  }

  /**
   * Track B15: the build still to do: not `done`, or done with cells left (a resume goes on). Track B33: the cells left
   * holding another block are no cells left.
   */
  resumable(): boolean {
    return this.data.state !== 'done' || this.data.count + (this.data.held ?? 0) < this.data.total;
  }

  /** Write what is not written yet. */
  flush(): void {
    if (this.dirty) this.save();
  }
}
