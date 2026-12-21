// Track SC1, `!scan` (docs/dev/operator.md "The scan"): the run. Rounds of stops (plan.ts planStops over the chunks of
// the area the cache does not hold), each stop visited by the way chosen, then the gaps planned again, until none is
// left or a round shows nothing new.
//
//   teleport   the bot goes spectator (ModeKeeper.enter: the save first, then /gamemode spectator @s), each stop is a
//              /tp @s at STOP_Y over it and a wait until its chunks are in the cache (STOP_WAIT_MS at most); at the end,
//              a stop, a pause, a death or a lost connection: back (ModeKeeper.restore: /tp @s to the start, its chunks,
//              /gamemode <its mode> @s, the save dropped). A spectator is never hurt, never falls, and the automatic
//              processes rest meanwhile (tasks/registry.ts: as in creative)
//   walk       each stop a walk to its middle (the dry ground there when the cache knows it), then a look round
//   fly        each stop a `!fly` trip (the kit's rules: its range, its rockets, its refusals, the rest walked), then a
//              look round; at the end a flight back to the start
//   a stop     is skipped when every chunk it is for is in the cache by then (the way to it showed them)
//   fresh      (`!scan ... fresh`) a chunk counts only once it has been loaded since the scan began (or is loaded at its
//              start): every chunk of the area is visited again, so the map draws it current, not as age-faded memory
//   the pace   each stop is timed; `!scan status` says the time left at the measured pace, and a teleport scan's pace
//              is the next start estimate's (commands-scan.ts)
import { silentLogger, type Logger } from '../../log.ts';
import type { Vec3 } from '../../world/types.ts';
import type { Goal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { plural } from '../../core/style.ts';
import { areaChunks, chunkKey, keyChunk, gamemodeCommand, isSpectator, MAX_ROUNDS, modeWord, planStops, restoreCommands, scanSendable, STOP_Y, timeWords, TP_FIXED_S, tpCommand, type ChunkXZ, type ScanArea, type ScanMethod, type ScanSave, type Stop } from './plan.ts';

/** How long a stop waits for its chunks (measured on BDS: the whole disc of 10 chunks in 3 s after a /tp). */
export const STOP_WAIT_MS = 10_000;
/** How long the way back waits for the chunks under the start before the game mode goes back. */
export const START_WAIT_MS = 10_000;
/** How long a command's effect (the game mode, the teleport) may take to come back from the server. */
export const ANSWER_WAIT_MS = 5000;
/** How long the way back waits for the bot to be in the game (a respawn, a reconnect). */
export const READY_WAIT_MS = 120_000;
/** Failed walks (flights) in a row that end the scan. */
export const MAX_FAILED = 5;
/** Ticks a walk or a flight's stop looks round before it counts what came in. */
export const LOOK_TICKS = 20;

export interface Answer {
  ok: boolean;
  messageId?: string | undefined;
  error?: string | undefined;
}

export interface ScanDeps {
  /** Whether the cache holds column (cx, cz) (WorldCache.known), read at call time; undefined: no cache. */
  known: ((cx: number, cz: number) => boolean) | undefined;
  /** A fresh scan: whether column (cx, cz) is loaded now (World.isLoaded). */
  loaded?(cx: number, cz: number): boolean;
  /** A fresh scan: every column loaded from now on (ChunkStore.onColumnLoaded, after the cache took it); the unsubscribe. */
  onLoaded?(fn: (cx: number, cz: number) => void): () => void;
  position(): Vec3 | undefined;
  /** In the game, the body known, alive. */
  ready(): boolean;
  /** The server's game mode of the bot (World.self.gameMode). */
  gameMode(): string;
  /** Sends one of the scan's commands (plan.ts scanSendable); never rejects. */
  send(cmd: string): Promise<Answer>;
  /** The walk (skills.goto with the settings' rules) and its cancel. */
  goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>;
  cancel(): void;
  /** A `!fly` trip to the feet cell (its whole trip, the rest walked as trips do); its end words when it did not get there. */
  fly(to: Vec3, label: string): Promise<{ ok: boolean; why?: string }>;
  /** The feet cell over the dry ground of column (x, z) the cache knows, `water`, `lava`, or undefined (not known). */
  ground(x: number, z: number): Vec3 | 'water' | 'lava' | undefined;
  /** The scan's save on disk (state.ts ScanStore). */
  store: { read(): ScanSave | undefined; write(s: ScanSave): void; clear(): void };
  sleep(ms: number): Promise<void>;
  waitTicks(n: number): Promise<void>;
  /** A line the owner must see (the way back failed). */
  alert?(m: string): void;
  log?: Logger;
  now?: () => number;
}

/**
 * The spectator's way in and out, one at a time. `restore` is the one way back (the scan's end, a stop, a pause, a death,
 * a reconnect, a restart: the save says where and what): to the start first, its chunks, then the game mode, then the
 * save dropped. Two calls while one runs share it.
 */
export class ModeKeeper {
  private readonly d: ScanDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private restoring: Promise<boolean> | undefined;

  constructor(d: ScanDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? Date.now;
  }

  /** A scan's save is on disk: the bot may be a spectator for it. */
  active(): boolean {
    return this.d.store.read() !== undefined;
  }

  /** The way back running, if any (a scan waits for it before it goes spectator again). */
  idle(): Promise<boolean> {
    return this.restoring ?? Promise.resolve(true);
  }

  /** One of the scan's commands (plan.ts scanSendable), logged. */
  async command(cmd: string): Promise<Answer> {
    if (!scanSendable(cmd)) return { ok: false, error: 'not a scan command' };
    const r = await this.d.send(cmd);
    this.log.info(`scan: ${cmd}: ${r.ok ? 'ok' : 'refused'} ${r.messageId ?? r.error ?? ''}`);
    return r;
  }

  private async until(ok: () => boolean, ms: number): Promise<boolean> {
    const t0 = this.now();
    while (!ok()) {
      if (this.now() - t0 >= ms) return false;
      await this.d.sleep(100);
    }
    return true;
  }

  /** Spectator on (the save written first, so nothing can leave it there unrecorded); the refusal's words, else undefined. */
  async enter(what: string): Promise<string | undefined> {
    await this.idle();
    const at = this.d.position();
    if (!at) return 'I do not know where I am';
    const mode = this.d.gameMode();
    if (!isSpectator(mode) || !this.active()) {
      // a spectator already (none of ours): back to survival when it ends
      this.d.store.write({ v: 1, start: { x: at.x, y: at.y, z: at.z }, mode: modeWord(mode), at: this.now(), what });
    }
    const r = await this.command(gamemodeCommand('spectator'));
    if (!r.ok) {
      this.d.store.clear();
      return `the server refused spectator mode (${r.messageId ?? r.error ?? 'no answer'})`;
    }
    if (!(await this.until(() => isSpectator(this.d.gameMode()), ANSWER_WAIT_MS))) {
      // it may still come: the way back puts it right either way
      await this.restore('spectator never came');
      return 'the server did not make me a spectator';
    }
    return undefined;
  }

  /** Back to the start and the game mode the save holds; true when the bot is out of spectator (or was never in it). */
  restore(why: string): Promise<boolean> {
    this.restoring ??= this.restore0(why).finally(() => {
      this.restoring = undefined;
    });
    return this.restoring;
  }

  private async restore0(why: string): Promise<boolean> {
    const s = this.d.store.read();
    if (!s) return true;
    if (!(await this.until(() => this.d.ready(), READY_WAIT_MS))) {
      this.log.warn(`scan: not back yet (${why}): I am not in the game; the save waits for the next join`);
      return false;
    }
    this.log.info(`scan: back to ${s.mode} at ${fmt(s.start)} (${why})`);
    const [tp, mode] = restoreCommands(s);
    const t = await this.command(tp!);
    if (t.ok) {
      await this.until(() => {
        const p = this.d.position();
        return !!p && Math.hypot(p.x - s.start.x, p.z - s.start.z) < 1 && Math.abs(p.y - s.start.y) < 2;
      }, ANSWER_WAIT_MS);
      // the ground under the start in before the body can fall on it
      const k = this.d.known;
      const cx = Math.floor(s.start.x) >> 4;
      const cz = Math.floor(s.start.z) >> 4;
      if (k) await this.until(() => k(cx, cz), START_WAIT_MS);
      await this.d.waitTicks(10);
    }
    const m = await this.command(mode!);
    const out = m.ok && (await this.until(() => !isSpectator(this.d.gameMode()), ANSWER_WAIT_MS));
    if (out) {
      this.d.store.clear();
      if (!t.ok) this.log.warn(`scan: back to ${s.mode} where I was: the way to the start was refused (${t.messageId ?? t.error ?? ''})`);
      return true;
    }
    const words = `scan: I could not leave spectator mode (${m.messageId ?? m.error ?? 'no answer'}): op me again, or /gamemode ${s.mode} <my name> in the console`;
    this.log.warn(words);
    this.d.alert?.(words);
    return false;
  }
}

export type ScanEndState = 'done' | 'partial' | 'failed' | 'stopped';

export interface ScanEnd {
  state: ScanEndState;
  line: string;
  /** The area's chunks the cache held at the end (a fresh scan: refreshed), and at the start (a fresh scan: held). */
  seen: number;
  seenBefore: number;
  chunks: number;
  gaps: number;
  /** A fresh scan's. */
  fresh?: true;
  /** Stops reached (the one under way at a stop counts) and the seconds a stop took on average (undefined: none timed). */
  stops: number;
  stopS: number | undefined;
}

export interface ScanJob {
  area: ScanArea;
  method: ScanMethod;
  cover: number;
  /** Where the bot stood when asked (the fly scan lands there at the end). */
  start: Vec3;
  /** Every chunk again, whatever the cache holds (`!scan ... fresh`). */
  fresh?: boolean;
  /** A stop's seconds in the start estimate (the time left before a stop is timed). */
  stopS?: number;
}

export interface ScanStats {
  startedAt: number;
  rounds: number;
  stops: number;
  visited: number;
  skipped: number;
  failed: number;
  /** The stop being visited (its block column). */
  at: { x: number; z: number } | undefined;
  /** The stops of the round under way. */
  planned: number;
  /** The stops timed (reached or failed, not skipped) and their time (ms). */
  timed: number;
  stopMs: number;
}

/** The scan's run: start() once; pause() / resume() / stop() from its process. */
export class Scanner {
  readonly job: ScanJob;
  readonly stats: ScanStats;
  readonly keeper: ModeKeeper;
  private readonly d: ScanDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly chunks: ChunkXZ[];
  private seenBefore = 0;
  private paused = false;
  private stopped = false;
  private readonly why = new Map<number, string>();
  private end: ScanEnd | undefined;
  /** A fresh scan: the area's chunks (keys) and those loaded since it began. */
  private readonly areaKeys: Set<number> | undefined;
  private readonly fresh = new Set<number>();
  private knownBefore = 0;
  /** The stop under way has been reached (its teleport made, its walk or flight begun). */
  private underway = false;

  constructor(d: ScanDeps, job: ScanJob, keeper = new ModeKeeper(d)) {
    this.d = d;
    this.job = job;
    this.keeper = keeper;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? Date.now;
    this.chunks = areaChunks(job.area);
    this.areaKeys = job.fresh ? new Set(this.chunks.map((c) => chunkKey(c.cx, c.cz))) : undefined;
    this.stats = { startedAt: this.now(), rounds: 0, stops: 0, visited: 0, skipped: 0, failed: 0, at: undefined, planned: 0, timed: 0, stopMs: 0 };
  }

  get chunkCount(): number {
    return this.chunks.length;
  }

  /** Whether chunk (cx, cz) counts as seen: the cache holds it; a fresh scan's: loaded since the scan began. */
  private readonly has = (cx: number, cz: number): boolean => (this.areaKeys ? this.fresh.has(chunkKey(cx, cz)) : (this.d.known?.(cx, cz) ?? false));

  /** The area's chunks seen now (a fresh scan: refreshed). */
  seen(): number {
    if (!this.areaKeys && !this.d.known) return 0;
    let n = 0;
    for (const c of this.chunks) if (this.has(c.cx, c.cz)) n++;
    return n;
  }

  /** The area's chunks the cache holds now. */
  private held(): number {
    const k = this.d.known;
    if (!k) return 0;
    let n = 0;
    for (const c of this.chunks) if (k(c.cx, c.cz)) n++;
    return n;
  }

  private unseen(): ChunkXZ[] {
    return this.chunks.filter((c) => !this.has(c.cx, c.cz));
  }

  private hasKey(key: number): boolean {
    const c = keyChunk(key);
    return this.has(c.cx, c.cz);
  }

  /** Stops reached so far (the one under way counts once reached). */
  private stopsMade(): number {
    return this.stats.visited + (this.underway ? 1 : 0);
  }

  /** A stop's seconds as measured (undefined: none timed yet). */
  stopSeconds(): number | undefined {
    const s = this.stats;
    return s.timed > 0 ? s.stopMs / s.timed / 1000 : undefined;
  }

  /** Held: a walk cancelled, a spectator put back (a teleport scan goes spectator again when it goes on). */
  pause(): void {
    if (this.paused || this.end) return;
    this.paused = true;
    this.d.cancel();
    if (this.job.method === 'tp') void this.keeper.restore('paused');
  }

  resume(): void {
    this.paused = false;
  }

  /** Ends the run; a teleport scan's way back runs (the result waits for it). */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.d.cancel();
    if (this.job.method === 'tp') void this.keeper.restore('stopped');
  }

  /**
   * `412 of 520 chunks seen, stop 4 of 30, about 1 min 5 s left` while it runs: the time left at the pace measured so
   * far (the start estimate's before a stop is timed), for the stops of the round under way and the way back.
   */
  progress(): string {
    const s = this.stats;
    const at = Math.min(s.visited + s.skipped + s.failed + 1, Math.max(1, s.planned));
    const pace = this.stopSeconds() ?? this.job.stopS;
    const left = pace !== undefined && s.planned > 0 ? Math.max(0, s.planned - at + 1) * pace + (this.job.method === 'tp' ? TP_FIXED_S / 2 : 0) : undefined;
    return `${this.seen()} of ${this.chunks.length} chunks ${this.areaKeys ? 'refreshed' : 'seen'}, stop ${at} of ${s.planned}${s.rounds > 1 ? ` (round ${s.rounds})` : ''}${left !== undefined ? `, about ${timeWords(left)} left` : ''}`;
  }

  async start(): Promise<ScanEnd> {
    let offLoaded: (() => void) | undefined;
    if (this.areaKeys) {
      // a fresh scan: the chunks loaded now are current; every other one counts once it loads again
      const keys = this.areaKeys;
      for (const c of this.chunks) if (this.d.loaded?.(c.cx, c.cz)) this.fresh.add(chunkKey(c.cx, c.cz));
      offLoaded = this.d.onLoaded?.((cx, cz) => {
        const k = chunkKey(cx, cz);
        if (keys.has(k)) this.fresh.add(k);
      });
    }
    this.knownBefore = this.held();
    this.seenBefore = this.areaKeys ? this.knownBefore : this.seen();
    const todo = this.chunks.length - this.seen();
    this.log.info(`scan: ${this.job.method} over ${this.chunks.length} chunks, ${todo} ${this.areaKeys ? `to refresh (${this.knownBefore} held)` : 'not seen'}, cover ${this.job.cover} chunks`);
    let state: ScanEndState = 'done';
    let lastWhy: string | undefined;
    try {
      lastWhy = await this.rounds();
      if (lastWhy !== undefined) state = 'failed';
    } catch (e) {
      lastWhy = e instanceof Error ? e.message : String(e);
      this.log.error(`scan: ${lastWhy}`);
      state = 'failed';
    } finally {
      offLoaded?.();
    }
    if (this.stopped) state = 'stopped';
    // the way back
    if (this.job.method === 'tp') {
      const back = await this.keeper.restore(state === 'stopped' ? 'stopped' : 'the end');
      if (!back && state !== 'stopped') {
        state = 'failed';
        lastWhy = 'I could not leave spectator mode';
      }
    } else if (this.job.method === 'fly' && !this.stopped && this.stats.visited > 0) {
      const p = this.d.position();
      if (p && Math.hypot(p.x - this.job.start.x, p.z - this.job.start.z) > 16) {
        const r = await this.d.fly({ x: Math.floor(this.job.start.x), y: Math.floor(this.job.start.y), z: Math.floor(this.job.start.z) }, 'the start');
        if (!r.ok) this.log.info(`scan: the flight back did not get there (${r.why ?? 'failed'})`);
      }
    }
    const seen = this.seen();
    const gaps = this.chunks.length - seen;
    if (state === 'done' && gaps > 0) state = this.stopped ? 'stopped' : 'partial';
    const stopS = this.stopSeconds();
    this.end = { state, line: this.endLine(state, seen, gaps, lastWhy), seen, seenBefore: this.seenBefore, chunks: this.chunks.length, gaps, stops: this.stopsMade(), stopS, ...(this.areaKeys ? { fresh: true as const } : {}) };
    this.log.info(this.end.line);
    if (stopS !== undefined) this.log.info(`scan: ${stopS.toFixed(2)} s a stop measured over ${plural(this.stats.timed, 'stop')}`);
    return this.end;
  }

  /** The gaps by reason: `12 unreachable on foot, 2 sent nothing`. */
  private gapWords(): string {
    const by = new Map<string, number>();
    for (const c of this.chunks) {
      if (this.has(c.cx, c.cz)) continue;
      const w = this.why.get(chunkKey(c.cx, c.cz)) ?? (this.stopped ? 'not reached before the stop' : 'no stop showed them');
      by.set(w, (by.get(w) ?? 0) + 1);
    }
    return [...by].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${n} ${w}`).join(', ');
  }

  private endLine(state: ScanEndState, seen: number, gaps: number, why: string | undefined): string {
    const way = this.job.method === 'tp' ? 'teleport' : this.job.method;
    const head = state === 'stopped' ? 'scan stopped' : state === 'failed' ? 'scan failed' : state === 'partial' ? 'scan: partly done' : 'scan: done';
    // new: the area's chunks the cache did not hold before
    const fresh = Math.max(0, (this.areaKeys ? this.held() : seen) - this.seenBefore);
    const g = gaps ? `, ${gaps} gap${gaps === 1 ? '' : 's'} left (${this.gapWords()})` : ', no gaps';
    const n = this.stopsMade();
    return `${head}${why ? ` (${why})` : ''}: ${seen} of ${this.chunks.length} chunks ${this.areaKeys ? 'refreshed' : 'seen'} (${fresh} new)${g}; ${way}, ${n} stop${n === 1 ? '' : 's'}, ${timeWords((this.now() - this.stats.startedAt) / 1000)}`;
  }

  /** Waits while paused; false once stopped. */
  private async gate(): Promise<boolean> {
    while (this.paused || !this.d.ready()) {
      if (this.stopped) return false;
      await this.d.sleep(250);
    }
    return !this.stopped;
  }

  /** The rounds; the words of why it ended early, else undefined. */
  private async rounds(): Promise<string | undefined> {
    let failedInRow = 0;
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      if (!(await this.gate())) return undefined;
      const unseen = this.unseen();
      if (unseen.length === 0) return undefined;
      const from = this.d.position() ?? this.job.start;
      const plan = planStops(unseen, this.job.cover, this.job.method, from);
      const before = this.seen();
      this.stats.rounds = round;
      this.stats.planned = plan.stops.length;
      this.stats.stops += plan.stops.length;
      this.log.info(`scan: round ${round}: ${unseen.length} chunks not seen, ${plan.stops.length} stops (${plan.order}, ${Math.round(plan.blocks)} blocks, step ${plan.step} chunks)`);
      for (const stop of plan.stops) {
        if (!(await this.gate())) return undefined;
        if (stop.chunks.every((key) => this.hasKey(key))) {
          this.stats.skipped++;
          continue;
        }
        this.stats.at = { x: stop.x, z: stop.z };
        this.underway = false;
        const t0 = this.now();
        const why = await this.visit(stop);
        if (this.stopped) {
          // the stop under way counts once it was reached (`3 stops` after 4 teleports before)
          if (this.underway) this.stats.visited++;
          this.underway = false;
          return undefined;
        }
        this.underway = false;
        if (why === 'paused') continue; // (the stop again after the resume: the next round plans it)
        this.stats.timed++;
        this.stats.stopMs += this.now() - t0;
        if (why === undefined) {
          this.stats.visited++;
          failedInRow = 0;
          continue;
        }
        this.stats.failed++;
        for (const key of stop.chunks) this.why.set(key, why.gap);
        if (why.fatal) return why.fatal;
        if (++failedInRow >= MAX_FAILED) return `${failedInRow} stops in a row failed (${why.gap})`;
      }
      this.stats.at = undefined;
      if (this.seen() === before) {
        this.log.info(`scan: round ${round} showed nothing new: ending`);
        return undefined;
      }
    }
    return undefined;
  }

  /** One stop: undefined when it was reached, `paused` when held on the way, else why not (its gaps' words). */
  private async visit(stop: Stop): Promise<undefined | 'paused' | { gap: string; fatal?: string }> {
    const m = this.job.method;
    if (m === 'tp') {
      await this.keeper.idle();
      if (this.paused) return 'paused';
      if (!isSpectator(this.d.gameMode()) || !this.keeper.active()) {
        const refused = await this.keeper.enter(`scan ${this.job.area.kind === 'disc' ? `r=${this.job.area.r}` : 'box'}`);
        if (refused) return { gap: 'not teleported to', fatal: refused };
        if (this.paused || this.stopped) return 'paused';
      }
      const to = { x: stop.x + 0.5, y: STOP_Y, z: stop.z + 0.5 };
      const r = await this.keeper.command(tpCommand(to));
      if (r.ok) this.underway = true;
      if (this.paused || this.stopped) return 'paused';
      if (!r.ok) return { gap: 'the teleport was refused', ...(this.stats.visited === 0 ? { fatal: `the teleport was refused (${r.messageId ?? r.error ?? 'no answer'})` } : {}) };
      const seen = await this.look(stop, false);
      if (this.paused || this.stopped) return 'paused';
      return seen ? undefined : { gap: 'the server sent nothing there' };
    }
    if (m === 'walk') {
      const g = this.d.ground(stop.x, stop.z);
      if (g === 'water' || g === 'lava') return { gap: `over ${g}` };
      const at = this.d.position();
      const dist = at ? Math.hypot(stop.x - at.x, stop.z - at.z) : 0;
      const goal: Goal = g ? { type: 'near', p: { x: g.x + 0.5, y: g.y, z: g.z + 0.5 }, r: 4 } : { type: 'xz', x: stop.x, z: stop.z };
      // the stop's chunks come long before its goal (they are within the cover of it): the walk ends once they are
      // all in the cache (on BDS a 312-block walk to a box's middle took 5 min 50 s; its chunks had all come halfway)
      const k = this.d.known;
      let walking = true;
      let shown = false;
      const watch = async (): Promise<void> => {
        while (walking && k) {
          await this.d.waitTicks(LOOK_TICKS);
          if (walking && !this.paused && !this.stopped && stop.chunks.every((key) => this.hasKey(key))) {
            shown = true;
            this.d.cancel();
            return;
          }
        }
      };
      void watch();
      this.underway = true;
      const r = await this.d.goto(goal, { timeoutTicks: 1200 + Math.round(20 * dist) }).finally(() => {
        walking = false;
      });
      if (this.paused || this.stopped) return 'paused';
      if (shown) {
        this.log.info(`scan: the chunks of the stop at ${stop.x} ${stop.z} came on the way: walk ended`);
        return undefined;
      }
      if (!r.ok) {
        if (r.reason === 'interrupted') return 'paused';
        // the way there may have shown them anyway
        return (await this.look(stop, true)) ? undefined : { gap: 'unreachable on foot' };
      }
      return (await this.look(stop, true)) ? undefined : { gap: 'not sent where I walked' };
    }
    const g = this.d.ground(stop.x, stop.z);
    const at = this.d.position();
    const to = g && g !== 'water' && g !== 'lava' ? g : { x: stop.x, y: Math.floor(at?.y ?? this.job.start.y), z: stop.z };
    this.underway = true;
    const r = await this.d.fly(to, `scan stop ${stop.x} ${stop.z}`);
    if (this.stopped) return undefined;
    const ok = await this.look(stop, true);
    if (ok) return undefined;
    return { gap: r.ok ? 'not sent where I flew' : `the flight did not get there (${r.why ?? 'failed'})` };
  }

  /** Waits until the stop's chunks are in the cache (STOP_WAIT_MS at most); true when every one is. */
  private async look(stop: Stop, settle: boolean): Promise<boolean> {
    if (!this.d.known) return false;
    if (settle) await this.d.waitTicks(LOOK_TICKS);
    const all = (): boolean => stop.chunks.every((key) => this.hasKey(key));
    const t0 = this.now();
    while (!all()) {
      if (this.now() - t0 >= STOP_WAIT_MS || this.stopped || this.paused) return all();
      await this.d.sleep(100);
    }
    return true;
  }
}


function fmt(p: Vec3): string {
  return `${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`;
}
