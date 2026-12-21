// docs/dev/home.md "Processes": home logistics as processes of the afk task.
//
//   HomeJobProcess (user, PRIORITY.user 40)   `!unload [all]` and `!chests scan`: the job runs now; a
//                                             pre-emption (flee, guard, night, a newer command, !pause)
//                                             cancels it, a resume runs it again from a fresh plan
//                                             (the memory and the inventory say what is left to do)
//   HomeChore (auto, PRIORITY.chore 30)       with nothing else to do and the bot in the home area (Track
//                                             RF23: tasks/home-area.ts, the rule every home chore starts
//                                             by; before, within 8 blocks of home): the first scan of the session (once the blocks
//                                             round home are loaded: world/seen.ts), containers that
//                                             appeared within homeChestRadius (read them), and with
//                                             `autoUnload` on an unload when more than 8 stacks of
//                                             unloadable items or a full shulker box are carried
//                                             (or fewer than ROOM_FLOOR (4) slots are free and
//                                             something is unloadable, a spare empty box included), or
//                                             when a `!get` job just ended at home (its reply then says
//                                             what went where); with nothing to unload,
//                                             the spare empty boxes beyond the stash step's one into the
//                                             chest of spares (the `spares` job, whatever the free slots;
//                                             with no chest of spares they stay, said once); then a tidy job
//                                             when a home chest holds 27 full stacks' worth of one item
//                                             loose and a spare is known (docs/home.md "Full boxes out of
//                                             the chests"; at most every TIDY_BACKOFF_MS when it boxed nothing);
//                                             none of the jobs that move items while a `!test inv`
//                                             save waits for its restore (`held`; scans still run);
//                                             Track BK1: with `mobBow` on, the bow's kit out of the home
//                                             chests (`bow`: a bow when none or only a worn one is carried,
//                                             the arrows up to 64; skills/supply/bow.ts), after an unload due;
//                                             Track BK2 let this job alone run where the home chests are in
//                                             reach (the bot rests by the chests 10 to 13 off and a scan or
//                                             an unload ends 20 off); Track RF23 made that reach the home
//                                             area every job starts in. Out of it with a job due, the status
//                                             says why (`not here: ...`); Track RF42: while the bot carries an
//                                             ender chest and no Silk Touch pickaxe, the one the chests at home
//                                             hold is taken back (`silk`; tasks/process/silk.ts fetchSilkPickaxe)
import { plural } from '../../chat/style.ts';
import type { PutReport, ScanReport, UnloadReport } from '../../skills/home/logistics.ts';
import type { BowKitReport } from '../../skills/supply/bow.ts';
import type { SortReport } from '../../skills/home/unloader.ts';
import { ROOM_FLOOR } from '../../skills/inventory/room.ts';
import type { AreaLook } from '../../world/seen.ts';
import { BaseProcess, PRIORITY, type ProcessKind, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, partial, reasonWords, type JobResult } from './result.ts';
import { choreHere, NOT_HERE } from '../home-area.ts';
import type { Vec3 } from '../../world/types.ts';
import { HOME_WAY_PROBING } from '../mend-threat.ts'; // Track RF59: the walk home's quiet wait

/** Decision 0150: how `!unload` or `!chests scan` ended: what stayed carried, the containers it could not read. */
export function homeJobResult(r: HomeJobResult | undefined): JobResult {
  if (!r) return failed('the walk home or a chest failed: run it again from near home');
  if (r.kind === 'bow') return r.report && !r.report.took ? failed(r.report.line) : done(r.report?.line); // Track BK1 (the chore's own)
  if (r.kind === 'silk') return r.report && !r.report.took ? failed(r.report.line) : done(r.report?.line); // Track RF42 (the chore's own)
  if (r.kind === 'sort') {
    // decision 0166: `!chests sort`: what stays where it is for want of room is a partial end
    const s = r.report;
    if (!s.ok && s.reason !== 'no_room') return failed(reasonWords(s.reason, 'the sort failed'));
    const moved = s.moved.reduce((a, m) => a + m.count, 0);
    const left = s.left.reduce((a, l) => a + l.count, 0) + (s.carried ?? []).reduce((a, l) => a + l.count, 0);
    return left > 0 ? (moved > 0 ? partial : failed)(`${left} item${left === 1 ? '' : 's'} stayed where they were: no chest of their family and no empty chest has room: add a chest`) : done();
  }
  if (r.kind === 'put') {
    // Track RF33: `!put`
    const p = r.report;
    const moved = Object.values(p.moved).reduce((a, n) => a + n, 0);
    if (p.ok) return done();
    return (moved > 0 ? partial : failed)(p.reason ?? 'nothing went in');
  }
  if (r.kind === 'scan') {
    const s = r.report;
    if (!s.ok) return failed(reasonWords(s.reason, 'the scan failed'));
    const bad = s.failed.length + (s.unreachable?.length ?? 0);
    // the ones not opened this time say why: read a little while ago, or left for the next look
    const rest = [s.fresh ? `${s.fresh} read less than 10 minutes ago` : '', s.pending?.length ? `${s.pending.length} left for the next look` : ''].filter(Boolean).join(', ');
    const read = `read ${s.read.length} of ${s.found}${rest ? ` (${rest})` : ''}`;
    return bad > 0 ? partial(`${read}; ${bad} I could not open or reach: clear the way to them`, { got: s.read.length, wanted: s.found }) : done(read, { got: s.read.length, wanted: s.found });
  }
  const u = r.report;
  if (!u.ok) return failed(reasonWords(u.reason, 'it failed'));
  const left = u.left.reduce((a, l) => a + l.count, 0);
  const moved = u.moved.length;
  if (left > 0) return (moved > 0 ? partial : failed)(`${left} item${left === 1 ? '' : 's'} stayed carried (${u.left.slice(0, 3).map((l) => l.name).join(', ')}): no room in the home chests: add a chest or an empty shulker box`);
  return done();
}

/** The chore unloads above this many stacks of unloadable items (or with any full shulker box). */
export const AUTO_UNLOAD_STACKS = 8;

/**
 * decision 0090: the unload's trigger. More than AUTO_UNLOAD_STACKS stacks or a full box, as before; and, so that a
 * bot whose kept items fill the inventory (the kit, food, rockets: the Realm bot sat at 36 of 36 with 6 stacks of loot
 * and 5 spare empty boxes, under both bars) unloads too, fewer than ROOM_FLOOR free slots with anything to unload: a
 * stack, a full box or a spare empty box (all but the stash step's one go back to the chest of spares).
 */
export function unloadWanted(load: { stacks: number; fullBoxes: number; spares?: number; free?: number }): boolean {
  if (load.stacks > AUTO_UNLOAD_STACKS || load.fullBoxes > 0) return true;
  return load.free !== undefined && load.free < ROOM_FLOOR && load.stacks + (load.spares ?? 0) > 0;
}
/** After an unload that left items (or failed), the chore waits this long before trying again (ms). */
export const UNLOAD_BACKOFF_MS = 5 * 60_000;
/** After a tidy job that boxed nothing (or failed), the chore waits this long before the next one (ms). */
export const TIDY_BACKOFF_MS = 10 * 60_000;
/** after a spares job that left a box or moved none (or failed), the next one waits this long (ms). */
export const SPARES_BACKOFF_MS = 10 * 60_000;

/**
 * decision 0090 decision 11: the spares job is due when spare empty boxes are carried (all but the stash
 * step's one: `load.spares`) and a chest of spares with room is known, whatever the free slots. The owner: the bot
 * "is carrying shulkers at all times"; at home with 5 free and 6 stacks neither unload bar is met and the five empty
 * boxes stayed.
 */
export function sparesWanted(load: { spares?: number }, chest: 'room' | 'full' | 'none' | undefined): boolean {
  return (load.spares ?? 0) > 0 && chest === 'room';
}

/** the line said once when spare boxes stay for want of a chest of spares (undefined: none to say). */
export function sparesKeptLine(spares: number, chest: 'room' | 'full' | 'none' | undefined): string | undefined {
  if (spares <= 0 || chest === undefined || chest === 'room') return undefined;
  const boxes = `${spares} spare shulker box${spares === 1 ? '' : 'es'}`;
  return chest === 'full'
    ? `home chore: I keep ${boxes}: the chest of spares at home is full`
    : `home chore: I keep ${boxes}: I know no chest of spares at home (a chest holding an empty shulker box, or one labelled boxes or shulkers; then !chests scan)`;
}
/** Track BK1: after a bow-kit pass that took nothing, the next one waits this long (ms; the kit's own memory waits for the chests to change too). */
export const BOW_BACKOFF_MS = 10 * 60_000;
/** Track RF42: after a Silk Touch pickaxe fetch that took none, the next one waits this long (ms). */
export const SILK_BACKOFF_MS = 10 * 60_000;
/** After a scan that failed for some containers, the chore does not retry them for this long (ms). */
export const SCAN_BACKOFF_MS = 2 * 60_000;
/** The chore looks at its triggers at most this often (ms). */
const CHECK_MS = 1000;

export type HomeJob = { kind: 'unload'; all?: boolean; junk?: boolean } | { kind: 'scan'; force?: boolean; session?: boolean; retry?: boolean; only?: { x: number; y: number; z: number }[]; probeOnly?: boolean } | { kind: 'tidy' } | { kind: 'spares' } | { kind: 'sort' } | { kind: 'bow' } | { kind: 'silk' } | PutJob; // retry; spares; sort (decision 0166); bow (Track BK1); silk (Track RF42)
export type HomeJobResult = { kind: 'unload'; report: UnloadReport } | { kind: 'scan'; report: ScanReport } | { kind: 'tidy'; report: UnloadReport } | { kind: 'spares'; report: UnloadReport } | { kind: 'sort'; report: SortReport } | { kind: 'bow'; report: BowKitReport | undefined } | { kind: 'silk'; report: SilkFetchReport | undefined } | { kind: 'put'; report: PutReport };

/** Track RF42: what the home chore's Silk Touch pickaxe fetch did (`took`: one is carried now; `line`: its words). */
export interface SilkFetchReport {
  took: boolean;
  line: string;
}

/** Track RF33, `!put <item> [n] in x y z`: the stacks `pick` names (read when the job runs) into the container at `at`. */
export interface PutJob {
  kind: 'put';
  at: { x: number; y: number; z: number };
  what: string;
  pick: () => readonly { slot: number; count: number; name: string }[];
}

/** What the processes drive (HomeLogistics satisfies it; unit tests fake it). */
export interface HomeRunner {
  unload(cancelled: () => boolean, opts?: { all?: boolean; junk?: boolean }): Promise<UnloadReport>; // junk (`!unload junk`)
  scan(cancelled: () => boolean, opts?: { force?: boolean; session?: boolean; retry?: boolean; only?: { x: number; y: number; z: number }[] }): Promise<ScanReport>;
  /** The home chests' own full boxes' worth into spares (tidy steps only). */
  tidy?(cancelled: () => boolean): Promise<UnloadReport>;
  /** the spare empty boxes beyond the stash step's one into the chest of spares, nothing else. */
  returnSpares?(cancelled: () => boolean): Promise<UnloadReport>;
  /** decision 0166, `!chests sort`: stored stacks moved so each chest holds one family. */
  sort?(cancelled: () => boolean): Promise<SortReport>;
  /** Track BK1: the bow's kit out of the home chests (skills/supply/bow.ts BowKit.pass; undefined: nothing lacked). */
  bowKit?(cancelled: () => boolean): Promise<BowKitReport | undefined>;
  /** Track RF42: a Silk Touch pickaxe out of the home chests (tasks/process/silk.ts fetchSilkPickaxe; undefined: none there). */
  silk?(cancelled: () => boolean): Promise<SilkFetchReport | undefined>;
  /** Track RF33, `!put`: stacks into one named container. */
  put?(cancelled: () => boolean, at: { x: number; y: number; z: number }, pick: PutJob['pick']): Promise<PutReport>;
  /** Cancel the running skill (goto, dig, ...). */
  cancel(): void;
}

function runJob(r: HomeRunner, job: HomeJob, cancelled: () => boolean): Promise<HomeJobResult> {
  if (job.kind === 'unload') return r.unload(cancelled, { all: job.all ?? false, ...(job.junk ? { junk: true } : {}) }).then((report) => ({ kind: 'unload', report }));
  if (job.kind === 'tidy') return (r.tidy ? r.tidy(cancelled) : Promise.reject(new Error('no tidy'))).then((report) => ({ kind: 'tidy', report }));
  if (job.kind === 'sort') return (r.sort ? r.sort(cancelled) : Promise.reject(new Error('no sort job'))).then((report) => ({ kind: 'sort', report }));
  if (job.kind === 'bow') return (r.bowKit ? r.bowKit(cancelled) : Promise.reject(new Error('no bow kit'))).then((report) => ({ kind: 'bow', report }));
  if (job.kind === 'silk') return (r.silk ? r.silk(cancelled) : Promise.reject(new Error('no silk fetch'))).then((report) => ({ kind: 'silk', report }));
  if (job.kind === 'put') return (r.put ? r.put(cancelled, job.at, job.pick) : Promise.reject(new Error('no put job'))).then((report) => ({ kind: 'put', report }));
  if (job.kind === 'spares') return (r.returnSpares ? r.returnSpares(cancelled) : Promise.reject(new Error('no spares job'))).then((report) => ({ kind: 'spares', report }));
  return r.scan(cancelled, { ...(job.force ? { force: true } : {}), ...(job.session ? { session: true } : {}), ...(job.retry ? { retry: true } : {}), ...(job.only ? { only: job.only } : {}), ...(job.probeOnly ? { probeOnly: true } : {}) }).then((report) => ({ kind: 'scan', report }));
}

/** `!unload [all]`, `!chests scan` (user). */
export class HomeJobProcess extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind = 'user';
  readonly result: Promise<HomeJobResult | undefined>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: HomeJobResult | undefined) => void;
  private readonly runner: HomeRunner;
  readonly job: HomeJob;
  private runs = 0;

  constructor(runner: HomeRunner, job: HomeJob) {
    super();
    this.runner = runner;
    this.job = job;
    this.name = job.kind === 'unload' ? 'unload' : job.kind === 'put' ? 'put' : 'chests';
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, homeJobResult);
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    this.runs++;
    void runJob(this.runner, this.job, () => t !== this.token || this.done).then(
      (r) => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve(r);
      },
      () => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve(undefined);
      },
    );
  }

  protected halt(): void {
    this.runner.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve(undefined);
  }

  behaviour(): string {
    return this.job.kind === 'unload' ? 'unloading at home' : this.job.kind === 'put' ? `putting ${this.job.what} into a container` : this.job.kind === 'sort' ? 'sorting the chests at home by family' : 'reading the chests at home';
  }

  status(): ProcessStatus {
    const state = this.controlled ? 'running' : this.runs > 0 ? 'paused' : 'waiting';
    return { line: `${this.job.kind === 'unload' ? `unload${this.job.kind === 'unload' && this.job.all ? ' all' : ''}` : this.job.kind === 'put' ? `put ${this.job.what}` : this.job.kind === 'sort' ? 'chests sort' : 'chests scan'} (${state})` };
  }
}

/** What the chore looks at (wired in chat/commands-home.ts; faked in the unit tests). */
export interface HomeChoreDeps {
  runner: HomeRunner;
  /**
   * In the home area (Track RF23: HomeLogistics.area, the rule every home chore starts by; before, within 8 blocks of
   * home), and a home is set.
   */
  atHome(): boolean;
  /** Track RF23: out of the home area, the words (`22 blocks from home, out of the home area`). */
  away?(): string | undefined;
  /**
   * The blocks within homeChestRadius of home as the bot sees them (world/seen.ts, for blocks): the session's scan
   * finds the containers in the loaded columns only, so it waits until they are all loaded.
   */
  homeSeen(): AreaLook;
  /** No user process is there (running, paused or held). */
  idle(): boolean;
  autoUnload(): boolean;
  /** Unloadable stacks carried and full shulker boxes; the spare empty boxes and the free slots (optional). */
  load(): { stacks: number; fullBoxes: number; spares?: number; free?: number };
  /** Read containers remembered around home. */
  known(): number;
  /** A tidy job is due (a home chest holds a full box's worth of one item loose, a spare is known). */
  tidyDue?(): boolean;
  /** the chest of spares known at home (`room`: one with a free slot). */
  spareChest?(): 'room' | 'full' | 'none';
  /** a line for the owner (the spare boxes kept for want of a chest of spares, once). */
  say?(line: string): void;
  /** Track BK1: `mobBow` is on and the bow's kit lacks what the home chests hold (skills/supply/bow.ts BowKit.need). */
  bowKitDue?(): boolean;
  /**
   * Track RF42: the bot carries an ender chest and no Silk Touch pickaxe, and the chest memory knows one in the chests at
   * home (the idle unload of 8de951b0 stored the bot's own: Realm check 40).
   */
  silkDue?(): boolean;
  /** A `!get` job ended (since the last call): true once per job. */
  getEnded?(): boolean;
  /**
   * skills/test/guard.ts: why the jobs that move items (unload, spares, tidy) wait now: a `!test inv`
   * save waits for its restore, and the preset's made-up items must not reach the owner's chests. Scans still run.
   */
  held?(): string | undefined;
  /** The report of an unload run for a `!get` job (the line goes to chat). */
  onGetUnload?(r: UnloadReport): void;
  /** Track RF45: how far the bot stands from home (blocks, level); undefined: no home or no position. */
  homeFar?(): number | undefined;
  /** Track RF59: where the bot stands (the shut start's cell: no scan again while it stands there). */
  position?(): Vec3 | undefined;
  /**
   * Track RF45: walk home now (the home return, `ifIdle`); the words why not now (a hostile that can come to the bot), or
   * undefined when the walk started.
   */
  walkHome?(why: string): string | undefined;
  now?: () => number;
  log?: { info(m: string): void };
}

/**
 * Track RF45 (Realm check 42): a job of the chore that ends farther than this from home (blocks, level) walks the bot home
 * after it when no other job is due. On the Realm the tidy walked ~74 blocks to the field's chest and left the bot
 * standing there, 18 off home, until the owner's `!home go`.
 */
export const CHORE_HOME_BACK = 8;

/** The automatic scans and unloads (auto, PRIORITY.chore). Registered once; never done. */
export class HomeChore extends BaseProcess {
  readonly name = 'home-chore';
  readonly kind: ProcessKind = 'auto';
  private readonly d: HomeChoreDeps;
  private readonly now: () => number;
  /** The first scan of this session is still due. */
  sessionScan = true;
  /** Containers that appeared within the radius (read them). */
  readonly pending = new Map<string, { x: number; y: number; z: number }>();
  private job: HomeJob | undefined;
  private forGet = false;
  private getWaiting = false;
  private running = false;
  private lastCheck = -Infinity;
  private unloadAfter = 0;
  private tidyAfter = 0;
  private scanAfter = 0;
  private sparesAfter = 0;
  private bowAfter = 0;
  private silkAfter = 0;
  /** The kept-spares line said last (said again only after a chest of spares with room was known meanwhile). */
  private sparesSaid: string | undefined;
  last: HomeJobResult | undefined;
  /** Track RF23: why no job starts now (`not here: ...` out of the home area with one due), or ''. */
  lastWhy = '';
  /** Track RF45: a job ended away from home (CHORE_HOME_BACK): the walk home is due once no other job is. */
  private homeAfter: string | undefined;
  private homeSaid: string | undefined;
  readonly stats = { scans: 0, unloads: 0, getUnloads: 0, tidies: 0, spares: 0, bows: 0, silks: 0 };

  constructor(d: HomeChoreDeps) {
    super();
    this.persistent = true;
    this.d = d;
    this.now = d.now ?? (() => Date.now());
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  /** A new session (spawn): the first scan near home is due again. */
  newSession(): void {
    this.sessionScan = true;
  }

  /** A container block appeared at p (within the radius): read it at the next chance. */
  appeared(p: { x: number; y: number; z: number }): void {
    this.pending.set(`${p.x},${p.y},${p.z}`, { x: p.x, y: p.y, z: p.z });
  }

  /**
   * Track RF59 (Realm check 55): a scan found the start shut in at `cell` (ScanReport.shutIn): the containers it left are
   * pending, and no scan of the chore's runs while the body stands in that cell (a walk from there gets nowhere). On the
   * Realm the chore scanned again from the pocket 1 s after `!chests scan` had said shut in.
   */
  shutAt(cell: Vec3 | undefined): void {
    this.shut = cell ? { x: cell.x, y: cell.y, z: cell.z } : undefined;
  }

  /** Track RF59: the cell the last scan found shut in, until the body leaves it. */
  private shut: Vec3 | undefined;

  /** Track RF59: the body still stands in the shut start's cell (the shut mark is dropped once it left). */
  private stillShut(): boolean {
    const s = this.shut;
    const p = this.d.position?.();
    if (!s || !p) return false;
    if (Math.floor(p.x) === s.x && Math.floor(p.y) === s.y && Math.floor(p.z) === s.z) return true;
    this.shut = undefined;
    return false;
  }

  override wants(): boolean {
    if (this.running) return true;
    // Track RF10 (W7): a job another process took the body from goes on once the body is free again (on a live world
    // the mend chore took it from the chest reading twice and the reading was not taken up again), while the bot is
    // still at home with no command
    if (this.cut) {
      if (this.job === this.cut && this.d.atHome() && this.d.idle()) return true;
      this.cut = undefined;
    }
    const t = this.now();
    if (this.d.getEnded?.()) this.getWaiting = true;
    if (t - this.lastCheck < CHECK_MS) return this.job !== undefined;
    this.lastCheck = t;
    this.job = this.next(t);
    if (!this.job && this.homeAfter) this.backHome(this.homeAfter);
    return this.job !== undefined;
  }

  /**
   * Track RF45: after a job that ended away from home, with no other job due: the walk home (the home return) unless the
   * bot is back within CHORE_HOME_BACK, a command runs, or a hostile can come to it (said once; looked at again).
   */
  private backHome(what: string): void {
    const d = this.d;
    const far = d.homeFar?.();
    if (far === undefined || far <= CHORE_HOME_BACK || !d.idle()) {
      this.homeAfter = undefined;
      this.homeSaid = undefined;
      return;
    }
    const why = `home chore: ${what} done ${plural(Math.round(far), 'block')} from home`;
    const not = d.walkHome?.(why);
    if (not === undefined) {
      this.homeAfter = undefined;
      this.homeSaid = undefined;
      return;
    }
    if (not !== this.homeSaid && not !== HOME_WAY_PROBING) d.log?.info(`${why}: not home yet: ${not}`); // (Track RF59: a probe under way says nothing)
    this.homeSaid = not;
  }

  /** The job due now, if any. */
  next(t: number): HomeJob | undefined {
    const d = this.d;
    if (!d.atHome()) {
      this.getWaiting = false; // a !get job that ended away from home unloads nothing
      // Track RF23: out of the home area with a job due (an unload, the bow's kit), the status says why (`not here: ...`)
      const due = d.idle() && (this.unloadWantedNow(t) || this.bowJob(t) !== undefined || this.silkJob(t) !== undefined);
      const here = choreHere({ inside: false, ...(d.away ? { away: d.away() ?? 'out of the home area' } : {}) }, this.lastWhy, due);
      this.lastWhy = here.why;
      if (here.said) d.log?.info(`home chore: ${here.said}`);
      return undefined;
    }
    if (this.lastWhy.startsWith(NOT_HERE)) this.lastWhy = '';
    if (!d.idle()) return undefined;
    if ((this.sessionScan || this.pending.size > 0) && t >= this.scanAfter && !this.stillShut()) {
      // the session's scan ends the search for the session: it says what is at home only once home's blocks are in
      if (!this.sessionScan) return { kind: 'scan', force: true, only: [...this.pending.values()] };
      if (this.d.homeSeen().seen) return { kind: 'scan', session: true }; // Track PF1 (F2): SESSION_FRESH_MS
    }
    if (!d.autoUnload() || d.known() === 0) {
      this.getWaiting = false;
      return this.bowJob(t) ?? this.silkJob(t); // (Track BK1: the bow's kit is no unload; Track RF42: nor the Silk Touch pickaxe)
    }
    if (d.held?.() !== undefined) {
      this.getWaiting = false; // a !get job's unload too: the preset's items are no loot
      return undefined;
    }
    const load = d.load();
    if (this.getWaiting && (load.stacks > 0 || load.fullBoxes > 0)) {
      this.forGet = true;
      return { kind: 'unload' };
    }
    this.getWaiting = false;
    if (t >= this.unloadAfter && unloadWanted(load)) return { kind: 'unload' };
    const bow = this.bowJob(t); // Track BK1: after an unload due (not held back by its back-off), before the spares and the tidy
    if (bow) return bow;
    const silk = this.silkJob(t); // Track RF42: the Silk Touch pickaxe the chests at home hold, back as the bot's kit
    if (silk) return silk;
    if (t < this.unloadAfter) return undefined;
    // the spare boxes go back whatever the free slots; with no chest of spares they stay, said once
    if (this.d.runner.returnSpares && (load.spares ?? 0) > 0) {
      const chest = this.d.spareChest?.();
      if (sparesWanted(load, chest)) {
        this.sparesSaid = undefined;
        if (t >= this.sparesAfter) return { kind: 'spares' };
      } else {
        const line = sparesKeptLine(load.spares ?? 0, chest);
        if (line && this.sparesSaid === undefined) {
          this.sparesSaid = line;
          this.d.log?.info(line);
          this.d.say?.(line);
        }
      }
    }
    if (t >= this.tidyAfter && this.d.runner.tidy && this.d.tidyDue?.()) return { kind: 'tidy' };
    return undefined;
  }

  /** Track RF23: an unload is due now by the chore's own rules (autoUnload, chests known, no save held, its back-off). */
  private unloadWantedNow(t: number): boolean {
    const d = this.d;
    return d.autoUnload() && d.known() > 0 && d.held?.() === undefined && t >= this.unloadAfter && unloadWanted(d.load());
  }

  /** Track BK1: the bow's kit job when due (the chests known, no save held, not within BOW_BACKOFF_MS of an empty pass). */
  private bowJob(t: number): HomeJob | undefined {
    const d = this.d;
    if (!d.runner.bowKit || t < this.bowAfter || d.known() === 0 || d.held?.() !== undefined || !d.bowKitDue?.()) return undefined;
    return { kind: 'bow' };
  }

  /** Track RF42: the Silk Touch pickaxe's fetch when due (the chests known, no save held, not within SILK_BACKOFF_MS of an empty one). */
  private silkJob(t: number): HomeJob | undefined {
    const d = this.d;
    if (!d.runner.silk || t < this.silkAfter || d.known() === 0 || d.held?.() !== undefined || !d.silkDue?.()) return undefined;
    return { kind: 'silk' };
  }

  /**
   * an unload runs or would start now (the room chore, tasks/process/room.ts, leaves the room at home to it).
   * No side effects: the same conditions as `next` without the scans and the `!get` hand-over.
   */
  unloadDue(): boolean {
    if (this.running && (this.job?.kind === 'unload' || this.job?.kind === 'spares')) return true;
    const d = this.d;
    if (!d.atHome() || !d.idle() || !d.autoUnload() || d.known() === 0 || this.now() < this.unloadAfter || d.held?.() !== undefined) return false;
    const load = d.load();
    if (unloadWanted(load)) return true;
    // the spares job frees slots too (the room chore waits for it)
    return !!d.runner.returnSpares && this.now() >= this.sparesAfter && sparesWanted(load, d.spareChest?.());
  }

  protected run(tok: number): void {
    const job = this.job ?? this.next(this.now());
    if (!job) return;
    this.job = job;
    this.running = true;
    const forGet = this.forGet;
    void runJob(this.d.runner, job, () => tok !== this.token).then(
      (r) => this.ended(tok, job, r, forGet),
      () => this.ended(tok, job, undefined, forGet),
    );
  }

  private ended(tok: number, job: HomeJob, r: HomeJobResult | undefined, forGet: boolean): void {
    if (tok !== this.token) return; // paused or stopped meanwhile: run() starts it again on resume
    this.running = false;
    this.job = undefined;
    this.cut = undefined;
    this.last = r;
    const t = this.now();
    if (job.kind === 'scan') {
      this.stats.scans++;
      const failed = r?.kind === 'scan' ? r.report.failed.length : 1;
      if (r?.kind === 'scan' && r.report.ok) {
        this.sessionScan = false;
        for (const p of job.only ?? []) this.pending.delete(`${p.x},${p.y},${p.z}`);
        if (!job.only) this.pending.clear();
        // a container that could not be opened is not retried at once (it stays for the next session);
        // one the bot cannot walk to is remembered as unreachable by the scan itself, and the
        // reachable ones beyond the scan's read cap are read at the next idle moment
        for (const p of r.report.pending ?? []) this.appeared(p);
      }
      if (r?.kind === 'scan') this.shutAt(r.report.shutIn?.at); // (Track RF59)
      if (failed > 0 || r?.kind !== 'scan' || !r.report.ok) this.scanAfter = t + SCAN_BACKOFF_MS;
    } else if (job.kind === 'tidy') {
      this.stats.tidies++;
      const rep = r?.kind === 'tidy' ? r.report : undefined;
      if (!rep || !rep.ok || !rep.boxed?.length) this.tidyAfter = t + TIDY_BACKOFF_MS;
    } else if (job.kind === 'bow') {
      this.stats.bows++;
      const rep = r?.kind === 'bow' ? r.report : undefined;
      if (!rep?.took) this.bowAfter = t + BOW_BACKOFF_MS;
    } else if (job.kind === 'silk') {
      this.stats.silks++;
      const rep = r?.kind === 'silk' ? r.report : undefined;
      if (rep) this.d.log?.info(`home chore: ${rep.line}`);
      if (!rep?.took) this.silkAfter = t + SILK_BACKOFF_MS;
    } else if (job.kind === 'spares') {
      this.stats.spares++;
      const rep = r?.kind === 'spares' ? r.report : undefined;
      // a job that moved no box, or left one, is not repeated at once (the memory may say room a chest no longer has)
      if (!rep || !rep.ok || rep.moved.length === 0 || rep.left.length > 0) this.sparesAfter = t + SPARES_BACKOFF_MS;
    } else {
      this.stats.unloads++;
      if (forGet) {
        this.stats.getUnloads++;
        this.forGet = false;
        this.getWaiting = false;
        if (r?.kind === 'unload') this.d.onGetUnload?.(r.report);
      }
      const rep = r?.kind === 'unload' ? r.report : undefined;
      if (!rep || !rep.ok || rep.left.length > 0 || rep.moved.length === 0 || rep.junkWhy !== undefined) this.unloadAfter = t + UNLOAD_BACKOFF_MS; // junk it could not drop
    }
    this.d.log?.info(`home chore: ${job.kind} done`);
    // Track RF45: away from home after it: the walk home once nothing else is due (wants)
    const far = this.d.homeFar?.();
    if (far !== undefined && far > CHORE_HOME_BACK && this.d.walkHome) {
      this.homeAfter = job.kind;
      this.lastCheck = -Infinity; // (looked at again at the next wants)
    }
    this.yieldControl();
  }

  protected halt(): void {
    // a job that just ended gives control back without cancelling anything
    if (!this.running) return;
    this.running = false;
    this.cut = this.job; // (Track RF10: taken up again by wants)
    this.d.runner.cancel();
  }

  protected override reset(): void {
    this.running = false;
    this.job = undefined;
    this.cut = undefined;
  }

  /** Track RF10 (W7): the job a pre-emption cut (it runs again when the chore has the body back). */
  private cut: HomeJob | undefined;

  behaviour(): string {
    const k = this.job?.kind;
    return k === 'unload' ? 'unloading at home' : k === 'bow' ? "taking the bow's kit from the chests at home" : k === 'silk' ? 'taking my Silk Touch pickaxe from the chests at home' : k === 'tidy' ? 'boxing full stacks in the chests at home' : k === 'spares' ? 'putting the spare shulker boxes away at home' : 'reading the chests at home';
  }

  status(): ProcessStatus {
    const j = this.job;
    const what = !j ? 'idle' : j.kind === 'unload' ? 'unloading' : j.kind === 'bow' ? "taking the bow's kit from the chests" : j.kind === 'silk' ? 'taking my Silk Touch pickaxe from the chests' : j.kind === 'tidy' ? 'boxing full stacks in the chests' : j.kind === 'spares' ? 'putting the spare shulker boxes away' : j.kind === 'sort' ? 'sorting the chests by family' : j.kind === 'put' ? `putting ${j.what} into a container` : `reading ${j.only ? j.only.length : 'all'} containers`;
    return { line: `home chore: ${what}${!j && this.lastWhy ? ` (${this.lastWhy})` : ''}` };
  }
}
