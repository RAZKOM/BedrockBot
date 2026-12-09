// The world model repaired from the server's word (docs/world-model.md "Blocks the server says are wrong").
//
// The server corrects the predicted body (correct_player_move_prediction) when its own simulation put the body
// elsewhere. A run of corrections at about one spot, the body put back again and again where the prediction would not
// keep it, means the model's blocks there are not the server's: the prediction fell into a cell the model holds as air
// while the server holds a block there, or walked into a cell the server keeps free. (On the Realm, 2026-12-03: a
// falling gravel the model never saw land; 13 115 corrections in 90 minutes, every walk refused.) The rule:
//   1. REPAIR_RUN corrections in a row, each within REPAIR_GAP_MS of the one before and within REPAIR_NEAR_XZ /
//      REPAIR_NEAR_Y of the run's first, ask the server for the sections round the body again (REPAIR_RADIUS blocks);
//      corrections that move (a fall the prediction did not simulate over unloaded world, a knock-back) never form a run;
//   2. a walk whose body has no standable node where the server holds it on a floor asks too (`ask`);
//   3. the answers replace the sections (ChunkStore.refresh: a subchunk_request for columns already loaded, which the
//      server answers as for a new column); the cells that differ are logged once, in plain words, and the listeners
//      (the navigator: plan again) are told;
//   4. at most one ask in REPAIR_MIN_GAP_MS; an answer that changed nothing keeps that spot quiet for REPAIR_QUIET_MS
//      (the cause is not the blocks: an entity, a block the model has right that the prediction handles wrong).
import { silentLogger, type Logger } from '../log.ts';
import type { ChunkStore, Column } from './chunks.ts';
import type { Correction, Vec3 } from './types.ts';
import { plural } from '../chat/style.ts';

/** corrections in a row at about one spot before the blocks round the body are asked for again. */
export const REPAIR_RUN = 4;
/** a correction later than this after the one before starts a new run. */
export const REPAIR_GAP_MS = 2500;
/** "about one spot": the horizontal and vertical distance from the run's first correction, blocks. */
export const REPAIR_NEAR_XZ = 1;
export const REPAIR_NEAR_Y = 1.5;
/** blocks round the body asked for again (the sections that hold any of them). */
export const REPAIR_RADIUS = 8;
/** the answer's wait; then the repair is reported with what came. */
export const REPAIR_WAIT_MS = 3000;
/** at most one ask in this. */
export const REPAIR_MIN_GAP_MS = 5000;
/** a spot whose answer changed nothing is not asked again for this long (within REPAIR_NEAR_XZ of it). */
export const REPAIR_QUIET_MS = 30_000;
/** cells named in the log line. */
const NAMED = 4;

export interface RepairResult {
  /** the body's feet when asked. */
  at: Vec3;
  why: string;
  /** cells in the box round the body whose block changed with the answer. */
  changed: number;
  /** sections asked for and answered. */
  asked: number;
  answered: number;
  ms: number;
}

export interface RepairDeps {
  chunks: ChunkStore;
  logger?: Logger;
  now?: () => number;
}

interface Pending {
  at: Vec3;
  why: string;
  sentAt: number;
  /** "cx,cz,rel" still awaited. */
  waiting: Set<string>;
  asked: number;
  /** the box's state ids before the ask (undefined: not held). */
  before: (number | undefined)[];
  from: Vec3;
  to: Vec3;
}

export class BlockRepair {
  private readonly d: RepairDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private run: { first: Vec3; last: number; n: number } | undefined;
  private pending: Pending | undefined;
  private lastAsk = -Infinity;
  private quiet: { at: Vec3; until: number } | undefined;
  private readonly fns = new Set<(r: RepairResult) => void>();
  private readonly unsubs: (() => void)[] = [];
  readonly stats = { runs: 0, asked: 0, answered: 0, changed: 0, matched: 0, cells: 0 };
  /** Off: corrections and asks change nothing (the e2e's before case; no setting, the rule is always on). */
  enabled = true;

  constructor(deps: RepairDeps) {
    this.d = deps;
    this.log = deps.logger ?? silentLogger;
    this.now = deps.now ?? Date.now;
    this.unsubs.push(deps.chunks.onSection((col, rel) => this.onSection(col, rel)));
  }

  /** told after every answer (or its wait running out). */
  onRepaired(fn: (r: RepairResult) => void): () => void {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }

  /** an ask whose answer has not all come yet. */
  get asking(): boolean {
    this.expire();
    return this.pending !== undefined;
  }

  /** a correction from the server (World.onCorrection). */
  noteCorrection(c: Correction): void {
    this.expire();
    const t = this.now();
    const r = this.run;
    if (r && t - r.last <= REPAIR_GAP_MS && near(r.first, c.pos)) {
      r.n++;
      r.last = t;
    } else {
      this.run = { first: { ...c.pos }, last: t, n: 1 };
    }
    const run = this.run!;
    if (run.n < REPAIR_RUN) return;
    // one ask a run: a run that goes on after its answer asks again only once its spot may be asked again
    if (this.ask(c.pos, `the server put me back at ${fmtPos(c.pos)} ${plural(run.n, 'time')} in a row`)) {
      this.stats.runs++;
      run.n = 0;
    }
  }

  /**
   * asks the server for the sections round `at` again; false when not asked (off, an ask in flight, one asked within
   * REPAIR_MIN_GAP_MS, a quiet spot, nothing loaded there).
   */
  ask(at: Vec3, why: string): boolean {
    this.expire();
    if (!this.enabled || this.pending) return false;
    const t = this.now();
    if (t - this.lastAsk < REPAIR_MIN_GAP_MS) return false;
    if (this.quiet && t < this.quiet.until && near(this.quiet.at, at)) return false;
    const store = this.d.chunks;
    const from = { x: Math.floor(at.x) - REPAIR_RADIUS, y: Math.floor(at.y) - REPAIR_RADIUS, z: Math.floor(at.z) - REPAIR_RADIUS };
    const to = { x: Math.floor(at.x) + REPAIR_RADIUS, y: Math.floor(at.y) + REPAIR_RADIUS, z: Math.floor(at.z) + REPAIR_RADIUS };
    const waiting = new Set<string>();
    let asked = 0;
    for (let cx = from.x >> 4; cx <= to.x >> 4; cx++) {
      for (let cz = from.z >> 4; cz <= to.z >> 4; cz++) {
        const col = store.column(cx, cz);
        if (!col?.loaded) continue;
        const rels: number[] = [];
        for (let cy = from.y >> 4; cy <= to.y >> 4; cy++) {
          const rel = cy - col.minCY;
          if (rel >= 0 && rel < col.count) rels.push(rel);
        }
        if (rels.length === 0 || !store.refresh(cx, cz, rels)) continue;
        for (const rel of rels) waiting.add(`${cx},${cz},${rel}`);
        asked += rels.length;
      }
    }
    if (asked === 0) return false;
    const before: (number | undefined)[] = [];
    forBox(from, to, (x, y, z) => before.push(store.stateIdAt(x, y, z)));
    this.pending = { at: { ...at }, why, sentAt: t, waiting, asked, before, from, to };
    this.lastAsk = t;
    this.stats.asked++;
    return true;
  }

  dispose(): void {
    for (const u of this.unsubs.splice(0)) u();
    this.fns.clear();
  }

  private onSection(col: Column, rel: number): void {
    const p = this.pending;
    if (!p) return;
    if (!p.waiting.delete(`${col.cx},${col.cz},${rel}`)) return;
    if (p.waiting.size === 0) this.done();
  }

  /** an ask whose wait ran out is reported with what came. */
  private expire(): void {
    if (this.pending && this.now() - this.pending.sentAt > REPAIR_WAIT_MS) this.done();
  }

  private done(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    const store = this.d.chunks;
    const reg = store.registry;
    const named: string[] = [];
    let changed = 0;
    let i = 0;
    forBox(p.from, p.to, (x, y, z) => {
      const was = p.before[i++];
      const now = store.stateIdAt(x, y, z);
      if (was === now || was === undefined || now === undefined) return;
      changed++;
      if (named.length < NAMED) named.push(`${reg.nameOf(now) ?? 'an unknown block'} at ${x},${y},${z} where I had ${reg.nameOf(was) ?? 'an unknown block'}`);
    });
    const answered = p.asked - p.waiting.size;
    const ms = this.now() - p.sentAt;
    this.stats.answered += answered > 0 ? 1 : 0;
    this.stats.cells += changed;
    const head = `world: ${p.why}; I asked the server for the blocks round me again`;
    if (answered === 0) {
      this.log.warn(`${head}: no answer in ${(ms / 1000).toFixed(1)} s`);
    } else if (changed > 0) {
      this.stats.changed++;
      this.quiet = undefined;
      this.log.info(`${head}: ${changed} block${changed === 1 ? ' was' : 's were'} not what I had (${named.join('; ')}${changed > named.length ? '; ...' : ''})${answered < p.asked ? `; ${p.asked - answered} of ${plural(p.asked, 'part')} did not come` : ''}`);
    } else {
      this.stats.matched++;
      this.quiet = { at: p.at, until: this.now() + REPAIR_QUIET_MS };
      this.log.info(`${head}: they were what I had`);
    }
    const r: RepairResult = { at: p.at, why: p.why, changed, asked: p.asked, answered, ms };
    for (const fn of [...this.fns]) fn(r);
  }
}

function near(a: Vec3, b: Vec3): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) <= REPAIR_NEAR_XZ && Math.abs(a.y - b.y) <= REPAIR_NEAR_Y;
}

function forBox(from: Vec3, to: Vec3, fn: (x: number, y: number, z: number) => void): void {
  for (let y = from.y; y <= to.y; y++) for (let z = from.z; z <= to.z; z++) for (let x = from.x; x <= to.x; x++) fn(x, y, z);
}

function fmtPos(p: Vec3): string {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}
