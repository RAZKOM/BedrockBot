// Track SC1 (docs/operator.md "Scanning an area", docs/dev/operator.md "The scan"): `!scan`, the owner's command that
// takes the bot over an area so the server sends every chunk of it and the world cache (the map) holds it.
//   !scan <radius> [x z | home] [tp|fly|walk] [fresh]   a disc round the bot, a point or home (16 to 2048 blocks)
//   !scan x1 z1 x2 z2 [tp|fly|walk] [fresh]              a box (a side at most 4096)
//   !scan status | stop                                  (!stop stops it too)
// Only the chunks the cache does not hold are planned (skills/scan/plan.ts); `fresh` plans every chunk of the area
// again, whatever the cache holds, so the map is drawn current (the README's pictures), and counts what it refreshed. Without a way word: a teleport when the
// bot is op'd, else a flight when the kit covers it, else a walk. The overworld only. One user process (ScanProcess):
// the queue, the panel's activity, !pause and !stop reach it. A teleport scan is done as a spectator, kept on disk
// (skills/scan/state.ts) so a disconnect, a restart or a death puts the bot back where it started, in its game mode.
import type { ChatLine } from '../core/text.ts';
import { plural } from '../core/style.ts';
import { testControlOf } from './commands-test.ts';
import { flyControlOf } from './commands-fly.ts';
import type { TagLike } from '../core/levels.ts';
import { NEEDS_OP } from '../skills/test/ops.ts';
import { elytraWornLimit, flightKitMemoryOf, kitReady, readKit, rocketsAtHand, ROCKET } from '../skills/fly/kit.ts';
import { tripUses } from '../skills/fly/wear.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { standSpot, type ExploreCache } from '../skills/explore/frontier.ts';
import { exploreCacheOf } from './commands-explore.ts';
import { areaChunks, areaWords, chooseMethod, coverOf, isSpectator, parseScanArgs, planStops, scanSendable, timeWords, TP_FIXED_S, TP_STOP_S, type FlyFacts, type ScanMethod, type StopPlan } from '../skills/scan/plan.ts';
import { ModeKeeper, Scanner, type ScanDeps, type ScanEnd } from '../skills/scan/scanner.ts';
import { scanFile, ScanStore } from '../skills/scan/state.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { BaseProcess, PRIORITY, type Process, type ProcessStatus, type StopReason } from '../tasks/process/manager.ts';
import { done, failed, partial, type JobResult } from '../tasks/process/result.ts';
import type { Vec3 } from '../world/types.ts';

/** How long one flight of a fly scan may take (its trip with its walks). */
export const FLY_LEG_MS = 15 * 60_000;
/** A fly scan's trip has ended once no process of it has run for this long. */
const FLY_SETTLE_MS = 2000;
/** A flight's rockets, roughly (docs/flight.md "Rockets": 300 blocks 2 to 3, 600 about 4, 1 200 about 7). */
export const rocketsFor = (blocks: number): number => 1 + blocks / 200;

const WAY: Readonly<Record<ScanMethod, string>> = { tp: 'teleport', fly: 'flying', walk: 'walking' };

/** A scan as a user process: the Scanner runs while it has the body; a pause holds it (a spectator goes back first). */
export class ScanProcess extends BaseProcess {
  readonly name = 'scan';
  readonly kind = 'user' as const;
  readonly result: Promise<JobResult>;
  readonly scanner: Scanner;
  /** The end, once it ended. */
  end: ScanEnd | undefined;
  /** A fly scan's own trip holds the body (its pause is the trip's, not a hold). */
  ownTrip = false;
  private resolve!: (r: JobResult) => void;
  private started = false;

  constructor(scanner: Scanner) {
    super();
    this.scanner = scanner;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {
    if (this.started) {
      this.scanner.resume();
      return;
    }
    this.started = true;
    void this.scanner.start().then(
      (end) => {
        this.end = end;
        if (!this.done) this.finish();
        this.resolve(resultOf(end));
      },
      (e: unknown) => {
        if (!this.done) this.finish();
        this.resolve(failed(`scan: ${e instanceof Error ? e.message : String(e)}`));
      },
    );
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause' && !this.ownTrip) this.scanner.pause();
  }

  protected override onStopped(_reason: StopReason): void {
    this.scanner.stop();
    if (!this.started) this.resolve(failed('scan: stopped before it began'));
  }

  stallSignal(): { value: number } {
    const s = this.scanner.stats;
    return { value: s.visited + s.skipped + s.failed + s.rounds * 1000 };
  }

  status(): ProcessStatus {
    return { line: `scan ${WAY[this.scanner.job.method]}${this.scanner.job.fresh ? ' (fresh)' : ''}: ${this.scanner.progress()}${this.controlled || this.ownTrip ? '' : ' (waiting)'}` };
  }
}

/** The job's result from the scan's end (decision 0150). */
export function resultOf(end: ScanEnd): JobResult {
  const extra = { got: end.seen, wanted: end.chunks };
  if (end.state === 'done') return done(end.line, extra);
  if (end.state === 'partial') return partial(end.line, extra);
  if (end.state === 'stopped') return { state: 'cancelled', by: 'owner', why: end.line, ...extra };
  return failed(end.line, extra);
}

/** What a fly scan may fly: the kit now (an elytra, its uses for every leg, the rockets for every leg). */
export function flyFacts(k: ReturnType<typeof readKit>, wornLimit: number, otherRockets: number): FlyFacts {
  const ready = kitReady(k, wornLimit, otherRockets);
  return {
    refuse: ready.ok ? undefined : ready.line.replace(/^fly: /, ''),
    covers: (legs) => {
      const uses = legs.reduce((n, d) => n + tripUses(d, { hold: true }, k.elytraUnbreaking ?? 0), 0);
      const rockets = Math.ceil(legs.reduce((n, d) => n + rocketsFor(d), 0));
      const have = rocketsAtHand(k, otherRockets);
      if (k.elytraLeft !== undefined && k.elytraLeft - wornLimit < uses) return { ok: false, why: `the elytra has ${k.elytraLeft} uses left (${wornLimit} kept for the landing) and the ${plural(legs.length, 'flight')} need about ${uses}` };
      if (have < rockets) return { ok: false, why: `the ${plural(legs.length, 'flight')} need about ${rockets} rockets and I have ${have}` };
      return { ok: true };
    },
  };
}

export interface ScanOptions {
  values?: Readonly<Record<string, unknown>>;
  /** Tests: the store (else the config folder's file). */
  store?: ScanStore;
  /** Tests: the command runner and the op check (else `!run`'s). */
  control?: () => { runner: { run(cmd: string, o?: { pace?: boolean }): Promise<{ ok: boolean; messageId?: string; error?: string }> }; ops: { ensure(): Promise<{ state: 'op' | 'not_op' | 'unknown'; line: string }> } } | undefined;
  /** Tests: the cache (else the world's). */
  cache?: () => ExploreCache | undefined;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ScanControl {
  running(): ScanProcess | undefined;
  keeper: ModeKeeper;
  store: ScanStore;
  /** The last scan's end, if any. */
  last(): ScanEnd | undefined;
  /** A teleport stop's seconds as the last teleport scan on this server measured them (the next start estimate's). */
  tpStopS(): number | undefined;
}

/** A teleport scan's pace is kept for the next estimate once this many stops were timed (one slow stop is no pace). */
export const PACE_MIN_STOPS = 3;

/** `!scan status` when idle: the last end line without its own `scan` word (`last: done: ...`, `last: stopped: ...`). */
export const idleLine = (last: ScanEnd | undefined): string => (last ? `scan: idle; last: ${last.line.replace(/^scan:? /, '')}` : 'scan: idle');

const controls = new WeakMap<object, ScanControl>();

export function scanControlOf(task: object): ScanControl | undefined {
  return controls.get(task);
}

/** How long a teleport scan's start waits for the bot to stand (an e2e rescan 0.3 s after a scan's way back found it not yet down). */
const GROUND_WAIT_TICKS = 60;

export function registerScanCommands(d: CommandDeps, o: ScanOptions = {}): ScanControl | undefined {
  const { processes, world, mobility, skills, chat, log } = d;
  if (!processes || !world || !mobility || !skills) {
    chat.register({ name: 'scan', help: '(needs walking)', group: 'work', run: ({ reply }) => reply(d.needsWalking('scan')) });
    return undefined;
  }
  const loop = mobility.loop;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const store = o.store ?? new ScanStore(scanFile(o.values), (m) => log.warn(m));
  const cache = (): ExploreCache | undefined => o.cache?.() ?? exploreCacheOf(world.cache);
  const control = () => o.control?.() ?? testControlOf(d.task);
  const mover = settingsMover(skills, d.settings);
  const position = (): Vec3 | undefined => (loop.state.ready ? loop.state.pos : undefined);
  const ready = (): boolean => d.conn.state === 'spawned' && loop.state.ready && world.self.health > 0;
  let proc: ScanProcess | undefined;
  let last: ScanEnd | undefined;
  let tpStopS: number | undefined;
  /** The line the running scan's flights are sent as (its command's). */
  let line: ChatLine | undefined;
  const live = (): ScanProcess | undefined => (proc && !proc.done ? proc : undefined);

  const send = async (cmd: string): Promise<{ ok: boolean; messageId?: string; error?: string }> => {
    if (!scanSendable(cmd)) return { ok: false, error: 'not a scan command' };
    const c = control();
    if (!c) return { ok: false, error: 'the command runner is not ready' };
    const r = await c.runner.run(cmd, { pace: true });
    return { ok: r.ok, ...(r.messageId !== undefined ? { messageId: r.messageId } : {}), ...(r.error !== undefined ? { error: r.error } : {}) };
  };

  /** A `!fly` trip to `to` as the scan's own step (its lines are the scan's command's); its end once nothing of it runs. */
  const fly = async (to: Vec3, label: string): Promise<{ ok: boolean; why?: string }> => {
    const p = live();
    if (!line || !p) return { ok: false, why: 'no scan runs' };
    const before = new Set<Process>(processes.userProcesses());
    const fc = flyControlOf(d.task);
    let said: string | undefined;
    p.ownTrip = true;
    try {
      log.info(`scan: flying to ${to.x} ${to.y} ${to.z} (${label})`);
      chat.handle({ ...line, body: `${chat.prefix}fly ${to.x} ${to.y} ${to.z}`, message: `${chat.prefix}fly ${to.x} ${to.y} ${to.z}` });
      const t0 = now();
      let quiet = now();
      while (now() - t0 < FLY_LEG_MS) {
        if (p.done) break;
        const trip = processes.userProcesses().some((x) => !before.has(x) && !x.done) || (fc?.current() !== undefined && fc.current()?.done !== true);
        if (trip) quiet = now();
        else if (now() - quiet >= FLY_SETTLE_MS) break;
        await sleep(250);
      }
      for (const x of processes.userProcesses()) if (!before.has(x) && !x.done && now() - t0 >= FLY_LEG_MS) processes.stop(x, 'stopped');
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    } finally {
      p.ownTrip = false;
    }
    const at = position();
    const off = at ? Math.hypot(at.x - (to.x + 0.5), at.z - (to.z + 0.5)) : Infinity;
    return off <= 48 ? { ok: true } : { ok: false, why: said ?? `came down ${Number.isFinite(off) ? Math.round(off) : '?'} blocks from it` };
  };

  const deps: ScanDeps = {
    get known() {
      const c = cache();
      return c ? (cx: number, cz: number) => c.known(cx, cz) : undefined;
    },
    loaded: (cx, cz) => world.isLoaded(cx, cz),
    onLoaded: (fn) => world.chunks.onColumnLoaded(fn),
    position,
    ready,
    gameMode: () => world.self.gameMode,
    send,
    goto: (g, opts) => mover.goto(g, opts),
    cancel: () => {
      if (skills.nav.busy) skills.cancel();
    },
    fly,
    ground: (x, z) => {
      const c = cache();
      const cx = Math.floor(x) >> 4;
      const cz = Math.floor(z) >> 4;
      const s = standSpot(c?.summary(cx, cz), cx, cz);
      return 'p' in s ? s.p : 'skip' in s ? s.skip : undefined;
    },
    store,
    sleep,
    waitTicks: (n) => loop.waitTicks(n),
    alert: (m) => chat.say(m, { level: 'quiet', priority: 'alert' }),
    log,
    now,
  };
  const keeper = new ModeKeeper(deps);

  // a save left by a scan a restart or a lost connection cut short: back at the next join, before anything else
  const backAfterJoin = (): void => {
    if (live() || !store.read()) return;
    void keeper.restore('a scan was cut short').then((ok) => {
      if (ok) log.info('scan: back where the cut-short scan started');
    });
  };
  const offSpawn = d.conn.onSpawn(() => {
    // a running scan's own way back runs when it ends or goes on; only a save nobody runs is put right here
    setTimeout(backAfterJoin, 1000);
  });
  if (d.conn.state === 'spawned') setTimeout(backAfterJoin, 1000);
  const stop0 = d.task.stop.bind(d.task);
  d.task.stop = () => {
    offSpawn();
    live()?.scanner.stop();
    stop0();
  };

  const startLine = (method: ScanMethod, plan: StopPlan, seconds: number, area: string, chunks: number, unseen: number, fresh: boolean): string => {
    const stops = plural(plan.stops.length, 'stop');
    const what = fresh ? `${unseen} of ${chunks} chunks to refresh` : `${unseen} of ${chunks} chunks not seen`;
    return `scanning ${area} by ${WAY[method]}${fresh ? ', fresh' : ''}: ${what}, ${stops}, about ${timeWords(seconds)}`;
  };

  chat.register({
    name: 'scan',
    tier: 'more',
    group: 'work',
    example: '!scan 256',
    help: '<radius> [x z | home] [tp|fly|walk] [fresh] | x1 z1 x2 z2 [tp|fly|walk] [fresh] | status | stop (go over an area so every chunk of it is seen: the map fills in; a teleport when I am op\'d, else a flight, else a walk; only the chunks not seen yet, or with fresh all of them again)',
    run: (ctx) => {
      const reply = (m: string, tag?: TagLike): void => ctx.reply(m, tag);
      const here = position();
      const home = d.task.home?.get();
      const ask = parseScanArgs(ctx.args, here, home ? { x: home.x + 0.5, z: home.z + 0.5 } : undefined);
      if ('error' in ask) return reply(ask.error);
      if (ask.op === 'status') {
        const p = live();
        return reply(p ? p.status().line : idleLine(last));
      }
      if (ask.op === 'stop') {
        const p = live();
        if (!p) return reply('scan: not scanning');
        processes.stop(p, 'stopped');
        return;
      }
      if (!here) return reply('scan: not ready yet (I do not know where I am): try again in a moment');
      if (world.self.dimension !== 0) return reply('scan: the overworld only (I am not in it)');
      const c = cache();
      if (!c) return reply('scan: needs the world cache (it is off: BEDROCKBOT_CACHE=0)');
      if (live()) return reply(`scan: one at a time: ${live()!.status().line} (!scan stop first)`);
      const chunks = areaChunks(ask.area);
      const fresh = ask.fresh === true;
      // fresh: every chunk but those loaded now (they are current); else the chunks the cache does not hold
      const unseen = chunks.filter((k) => (fresh ? !world.isLoaded(k.cx, k.cz) : !c.known(k.cx, k.cz)));
      const area = areaWords(ask.area);
      if (unseen.length === 0) return reply(`scan: nothing to do: all ${plural(chunks.length, 'chunk')} of ${area} are ${fresh ? 'loaded now' : 'seen already'}`);
      const publisher = world.chunks.publisherRadius;
      const cover = coverOf(publisher);
      const from = { x: here.x, z: here.z };
      const plans = new Map<ScanMethod, StopPlan>();
      const planOf = (m: ScanMethod): StopPlan => {
        let p = plans.get(m);
        if (!p) plans.set(m, (p = planStops(unseen, cover, m, from)));
        return p;
      };
      const k = readKit(world.inventory, flightKitMemoryOf(d.task));
      const fly = flyFacts(k, elytraWornLimit(d.settings.get('toolWearLimit'), k), supplyOf(d.task)?.carried(ROCKET) ?? 0);
      const go = async (): Promise<void> => {
        const c2 = control();
        const op = c2 ? await c2.ops.ensure() : { state: 'unknown' as const, line: 'the command runner is not ready' };
        const why = op.state === 'not_op' ? op.line.replace(`${NEEDS_OP}: `, '').replace(/ \(permission [^)]*\)/, '') : undefined;
        const choice = chooseMethod(ask.method, { op: { state: op.state, ...(why ? { why } : {}) }, fly, unseen: unseen.length, plan: planOf, from, tpStopS });
        if ('refuse' in choice) return reply(choice.refuse);
        if (live()) return reply(`scan: one at a time: ${live()!.status().line} (!scan stop first)`);
        const start = position() ?? here;
        // a body just set down (the way back of a scan before: survival is taken after the teleport) lands in a few ticks
        for (let i = 0; choice.method === 'tp' && i < GROUND_WAIT_TICKS && !loop.state.onGround && !isSpectator(world.self.gameMode); i += 5) await loop.waitTicks(5);
        if (choice.method === 'tp' && !loop.state.onGround && !isSpectator(world.self.gameMode)) return reply('scan: I am not standing on the ground: a teleport scan starts and ends where I stand (!scan again once I stand)');
        line = ctx.line;
        const stopS = choice.plan.stops.length ? Math.max(0, choice.seconds - (choice.method === 'tp' ? TP_FIXED_S : 0)) / choice.plan.stops.length : undefined;
        const scanner = new Scanner(deps, { area: ask.area, method: choice.method, cover, start: { ...start }, ...(fresh ? { fresh } : {}), ...(stopS !== undefined ? { stopS } : {}) }, keeper);
        const p = new ScanProcess(scanner);
        proc = processes.add(p);
        void p.result.then((r) => {
          last = p.end;
          // a teleport scan's pace is the next one's estimate (the Realm's stops took 1.3 times the first figure)
          if (choice.method === 'tp' && p.end?.stopS !== undefined && scanner.stats.timed >= PACE_MIN_STOPS) tpStopS = p.end.stopS;
          if (r.why) reply(r.why, r.state === 'done' ? 'normal' : 'quiet');
        });
        log.info(`scan: ${area}: ${choice.method}${fresh ? ' fresh' : ''}, ${plural(chunks.length, 'chunk')}, ${unseen.length} ${fresh ? 'to refresh' : 'not seen'}, cover ${cover} (publisher ${publisher ?? '?'}), ${plural(choice.plan.stops.length, 'stop')} (${choice.plan.order}, ${Math.round(choice.plan.blocks)} blocks), about ${Math.round(choice.seconds)} s${choice.method === 'tp' ? ` at ${(tpStopS ?? TP_STOP_S).toFixed(2)} s a stop${tpStopS !== undefined ? ' (measured)' : ''}` : ''}`);
        reply(startLine(choice.method, choice.plan, choice.seconds, area, chunks.length, unseen.length, fresh) + (processes.paused ? ' (held: !resume)' : ''));
      };
      void go();
    },
  });

  const ctl: ScanControl = { running: live, keeper, store, last: () => last, tpStopS: () => tpStopS };
  controls.set(d.task, ctl);
  return ctl;
}
