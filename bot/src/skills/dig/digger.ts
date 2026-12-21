// dig(p): server-authoritative block breaking through
// `player_auth_input.block_action` on BDS 1.26.51. Per tick, driven by the input loop's extras hook:
//
//   aim      select the tool slot (mob_equipment), turn to the block; wait out the break cooldown
//   tick 0   [start_break(p, face)]                    + input flag 'block_action'
//   1..N-1   [continue_break(p, face)]
//   N        [predict_break(p, face), stop_break(p, face)]   (N = the break-time table)
//   then     nothing; wait for update_block at p (not the original block) until ceil(1.5 N) ticks
//            after tick 0, else abort_break and { ok: false, reason: 'timeout' }
//   broken   [abort_break(p, face)] on the next tick ("button released"; see below)
//   cancel() [abort_break(p, face)] on the next tick, { ok: false, reason: 'interrupted' }
//
// Measured on BDS 1.26.51 (docs/digging.md): the server runs its own break timer from start_break
// and removes the block when it completes, even without continue/predict; an early predict_break is
// answered with an update_block restoring the block, and the server still finishes on time. The
// server keeps mining the position (like a held mouse button) until abort_break: without it, a block
// placed there later is broken immediately and the next dig there finishes early.
import type { Vec3 } from '../../connection/types.ts';
import { blockMining, toolOf } from '../../data/mining.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { plural } from '../../core/style.ts'; // Track RF7 (W8)
import type { BlockInfo, ItemStack } from '../../world/types.ts';
import type { TickExtrasProvider } from '../input/inputLoop.ts';
import type { SkillResult } from '../types.ts';
import { estimateBreak, type BreakConditions } from './breakTime.ts';
import { EYE_HEIGHT, blockCenter, checkReach, faceToward, lookAngles, type Face } from './look.ts';
import { HOTBAR_SIZE } from './tools.ts';

/** Track EC1: a pickaxe with Silk Touch (enchantment 16): the only tool an ender chest is dug with (skills/home/ender.ts isSilkPickaxe). */
function silkPickaxe(s: Pick<ItemStack, 'name' | 'count' | 'enchants'> | null | undefined): boolean {
  return !!s && s.count > 0 && s.name.endsWith('_pickaxe') && (s.enchants ?? []).some((e) => e.id === 16 && (e.lvl ?? 1) > 0);
}
import { bestTool } from '../nav/baritone/helper.ts'; // the shared break rule set's tool choice (Baritone ToolSet.getBestSlot)

/** Survival delay between two breaks (250 ms, Minecraft Wiki "Breaking" / Mojang build-action guide). */
export const BREAK_COOLDOWN_TICKS = 5;
/** Timeout factor (docs/digging.md: a dig gives up after max(ceil(1.5 N), N + 4) ticks). */
export const TIMEOUT_FACTOR = 1.5;
/** Floor for the timeout so near-instant blocks still get a round trip (1.5 N >= N + 4 from N = 8 on). */
export const MIN_TIMEOUT_SLACK = 4;

/** The parts of InputLoop the digger uses. */
export interface DigLoop {
  readonly state: { pos: Vec3; tick: bigint; ready: boolean };
  setCommand(c: { yaw?: number; pitch?: number }): void;
  setTickExtras(fn: TickExtrasProvider | undefined): void;
}

/** The parts of World the digger uses. */
export interface DigWorld {
  blockAt(p: Vec3): BlockInfo | undefined;
  onBlockUpdate(fn: (p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => void): () => void;
  readonly inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number };
}

/** Hotbar slot switching (world/hotbar.ts). */
export interface SlotSelector {
  select(slot: number): boolean;
}

export interface DigOptions {
  /** 'best' (default) = chooseTool over the hotbar; a number = use that hotbar slot; 'current' = no switch. */
  tool?: 'best' | 'current' | number;
  /** Block face to report; default the face seen from the eye. */
  face?: Face;
  /** Own reach (eye to closest point of the block); default look.ts DEFAULT_REACH (5). */
  reach?: number;
  /** server-authoritative-block-breaking-pick-range-scalar of the server; default 1.5. */
  pickRangeScalar?: number;
  /** Fail with 'no_tool' instead of breaking a block the chosen tool cannot harvest. Default false. */
  requireHarvest?: boolean;
  /** Speed conditions for the table (effects, water, airborne). Default none. */
  conditions?: BreakConditions;
  /** Override the expected tick count (tests). */
  expectedTicks?: number;
  /**
   * called once the input with predict_break (the break's own tick) has gone out (a macrotask later), before
   * the server's update_block: a hold that must be in the hand when the block's orbs come (the `!mend` ore hold).
   */
  onPredict?: () => void;
  /**
   * Track EC1 (decision 0175): an ender chest is dug only with this set (skills/home/ender.ts EnderOps.pickUp: one the bot
   * placed itself) and only with a Silk Touch pickaxe in the hand (a plain pickaxe breaks it into 8 obsidian); any other
   * dig of an ender chest is refused (`ender_chest_kept`, `no_silk_touch`).
   */
  ownEnder?: boolean;
}

export type DigResult = SkillResult & {
  /** Block name before the dig. */
  block?: string;
  /** Hotbar slot used and the item in it (null = empty hand). */
  slot?: number;
  item?: string | null;
  /** Table ticks and the timeout used. */
  expected?: number;
  timeoutTicks?: number;
  /** Ticks from the start_break input to the tick the update_block arrived. */
  ticks?: number;
  /** update_block answers that restored the block (a rejected predict_break). */
  restores?: number;
  /** The tick of the start_break input. */
  startTick?: bigint;
  /** Wall-clock ms from queuing the start_break input to the update_block. */
  ms?: number;
};

/** breakMany's options. */
export interface ManyBreakOptions {
  /** Blocks a tick. Default 4, at most MANY_MAX_PER_TICK. */
  perTick?: number;
  /** Ticks to wait for the answers after the last break went out. Default 10. */
  timeoutTicks?: number;
  /** Own reach (eye to the closest point of the block); default look.ts DEFAULT_REACH (5). */
  reach?: number;
  /** server-authoritative-block-breaking-pick-range-scalar of the server; default 1.5. */
  pickRangeScalar?: number;
}

export interface ManyBreakResult {
  ok: boolean;
  reason?: string;
  /** Cells the server answered with another block (broken), in the order they were sent. */
  broken: Vec3[];
  /** Cells not broken: refused (`restored`), no answer (`timeout`), or never sent (`unreachable`, `not_instant`, ...). */
  failed: { pos: Vec3; reason: string }[];
  /** Bot ticks from the first break input to the last answer. */
  ticks: number;
}

interface ManyJob {
  queue: { p: Vec3; original: string }[];
  perTick: number;
  reach: number | undefined;
  scalar: number | undefined;
  /** sent and not answered yet, by key */
  pending: Map<string, { p: Vec3; original: string }>;
  /** the cells sent last tick (released with abort_break on the next) */
  release: Vec3[];
  broken: Vec3[];
  failed: { pos: Vec3; reason: string }[];
  firstTick: bigint | undefined;
  lastTick: bigint | undefined;
  stop: boolean;
}

type Phase = 'aim' | 'breaking' | 'waiting' | 'done';

interface BlockAction {
  action: string;
  position: Vec3;
  face: number;
}

interface Job {
  p: Vec3;
  face: Face;
  original: string;
  expected: number;
  timeoutTicks: number;
  reach: number | undefined;
  scalar: number | undefined;
  aimUntil: bigint;
  phase: Phase;
  startTick: bigint | undefined;
  startedAt: number;
  restores: number;
  result: Omit<DigResult, 'ok' | 'reason'>;
  finish: (r: DigResult) => void;
  onPredict: (() => void) | undefined;
}

const sameBlock = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
const keyOf = (p: Vec3) => `${p.x},${p.y},${p.z}`;
/** the face an abort_break names (the server ends the held button whatever the face). */
const FACE_UP = 1;
/** breakMany's most blocks in one input: BDS took 16 a tick (80 of 80 broken) and dropped the player for 80 in one. */
export const MANY_MAX_PER_TICK = 16;

export class Digger {
  private readonly loop: DigLoop;
  private readonly world: DigWorld;
  private readonly hotbar: SlotSelector | undefined;
  private readonly log: Logger;
  private job: Job | undefined;
  private lastBreakTick: bigint | undefined;
  /** Closing actions (stop_break / abort_break) for a finished job, sent with the next input. */
  private pending: BlockAction[] = [];
  /** tool choice skips slots whose item fails this (worn tools, skills/survival/tools.ts); default all ok. */
  toolOk: (item: ItemStack) => boolean;
  pullTool?: (block: string) => Promise<unknown> | undefined; // pulls a better pickaxe / axe / shovel from the main inventory (skills/container/hotbar-moves.ts HotbarPuller.digHook); undefined = nothing to pull

  /** told the block of every dig whose break input has gone out (SkillSet.digPredict: the `!mend` ore hold). */
  private readonly predictHook: (() => ((block: string) => void) | undefined) | undefined;

  constructor(opts: { loop: DigLoop; world: DigWorld; hotbar?: SlotSelector; logger?: Logger; toolOk?: (item: ItemStack) => boolean; predictHook?: () => ((block: string) => void) | undefined }) {
    this.predictHook = opts.predictHook;
    this.toolOk = opts.toolOk ?? (() => true);
    this.loop = opts.loop;
    this.world = opts.world;
    this.hotbar = opts.hotbar;
    this.log = opts.logger ?? silentLogger;
  }

  /**
   * docs/benchmarks.md: every dig that got as far as a job added up: done and failed (by reason), the ticks
   * from start_break to the block's update and the break-time table's ticks of the done ones (the benchmark's ideal).
   */
  readonly stats = { digs: 0, done: 0, failed: {} as Record<string, number>, ticks: 0, expected: 0 };

  get busy(): boolean {
    return this.job !== undefined || this.many !== undefined;
  }

  private many: (ManyJob & { timeoutTicks: number; finish: (reason?: string) => void }) | undefined;

  /**
   * Instant blocks (hardness 0 with the held item: ripe crops, short grass, flowers) from where the body stands,
   * `perTick` a tick, none waiting for the answer to the one before and no break delay between them (docs/digging.md
   * "Instant blocks several a tick"). The held item is kept (no tool breaks them faster). Each break is the instant
   * break of `dig()` (start, predict and stop in one input), the button released (abort_break) with the next input. A
   * cell the server refused (it put the block back) or did not answer is reported, not tried again.
   */
  breakMany(cells: readonly Vec3[], opts: ManyBreakOptions = {}): Promise<ManyBreakResult> {
    const all = (reason: string): ManyBreakResult => ({ ok: false, reason, broken: [], failed: cells.map((pos) => ({ pos, reason })), ticks: 0 });
    if (this.job || this.many) return Promise.resolve(all('busy'));
    if (!this.loop.state.ready) return Promise.resolve(all('not_ready'));
    const inv = this.world.inventory;
    const tool = toolOf(inv.slots[inv.selected]?.name ?? null);
    const eye = this.eye();
    const failed: { pos: Vec3; reason: string }[] = [];
    const queue: { p: Vec3; original: string }[] = [];
    const seen = new Set<string>();
    for (const pos of cells) {
      const p = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
      if (seen.has(keyOf(p))) continue;
      seen.add(keyOf(p));
      const b = this.world.blockAt(p);
      const mining = b ? blockMining(b.name) : undefined;
      if (!b) failed.push({ pos: p, reason: 'unloaded' });
      else if (b.name === 'air' || b.name === 'unknown') failed.push({ pos: p, reason: 'no_block' });
      else if (!mining || mining.hardness < 0 || estimateBreak(mining, tool).ticks > 0) failed.push({ pos: p, reason: 'not_instant' });
      else if (!checkReach(eye, p, opts.reach, opts.pickRangeScalar).ok) failed.push({ pos: p, reason: 'unreachable' });
      else queue.push({ p, original: b.name });
    }
    if (queue.length === 0) return Promise.resolve({ ok: failed.length === 0, broken: [], failed, ticks: 0 });
    return new Promise<ManyBreakResult>((resolve) => {
      const job: ManyJob & { timeoutTicks: number; finish: (reason?: string) => void } = {
        queue,
        perTick: Math.min(MANY_MAX_PER_TICK, Math.max(1, Math.floor(opts.perTick ?? 4))),
        reach: opts.reach,
        scalar: opts.pickRangeScalar,
        pending: new Map(),
        release: [],
        broken: [],
        failed,
        firstTick: undefined,
        lastTick: undefined,
        stop: false,
        timeoutTicks: opts.timeoutTicks ?? 10,
        finish: () => undefined,
      };
      const st = this.stats;
      const off = this.world.onBlockUpdate((q, _before, after) => {
        const c = job.pending.get(keyOf(q));
        if (!c) return;
        job.pending.delete(keyOf(q));
        job.lastTick = this.loop.state.tick;
        st.digs++;
        if (after.name === c.original) {
          job.failed.push({ pos: c.p, reason: 'restored' });
          st.failed.restored = (st.failed.restored ?? 0) + 1;
          return;
        }
        job.broken.push(c.p);
        this.lastBreakTick = this.loop.state.tick;
        st.done++;
        st.ticks += Number(this.loop.state.tick - (job.firstTick ?? this.loop.state.tick));
      });
      job.finish = (reason) => {
        if (this.many !== job) return;
        this.many = undefined;
        off();
        // the button released on the next input (the last tick's cells)
        for (const p of job.release) this.pending.push({ action: 'abort_break', position: p, face: FACE_UP });
        job.release = [];
        for (const c of job.queue) job.failed.push({ pos: c.p, reason: reason ?? 'interrupted' });
        for (const c of job.pending.values()) {
          job.failed.push({ pos: c.p, reason: reason ?? 'timeout' });
          st.digs++;
          st.failed[reason ?? 'timeout'] = (st.failed[reason ?? 'timeout'] ?? 0) + 1;
        }
        job.queue = [];
        job.pending.clear();
        const ticks = job.firstTick !== undefined && job.lastTick !== undefined ? Number(job.lastTick - job.firstTick) : 0;
        this.log.info(`dig: ${job.broken.length} of ${plural(cells.length, 'instant block')} in ${plural(ticks, 'tick')} (${job.perTick} a tick)${job.failed.length ? `, ${job.failed.length} not: ${[...new Set(job.failed.map((f) => f.reason))].join(', ')}` : ''}`);
        resolve({ ok: job.failed.length === 0, ...(reason ? { reason } : {}), broken: job.broken, failed: job.failed, ticks });
      };
      this.many = job;
      this.install();
    });
  }

  /** This tick's block actions for breakMany: release last tick's cells, break the next `perTick`. */
  private manyStep(tick: bigint): ReturnType<TickExtrasProvider> {
    const job = this.many!;
    const acts: BlockAction[] = job.release.map((p) => ({ action: 'abort_break', position: p, face: FACE_UP }));
    job.release = [];
    if (job.stop) {
      job.finish('interrupted');
      return acts.length ? { input_data: ['block_action'], block_action: acts } : undefined;
    }
    const eye = this.eye();
    let sent = 0;
    while (sent < job.perTick && job.queue.length) {
      const c = job.queue.shift()!;
      // the body may have been moved since the call
      if (!checkReach(eye, c.p, job.reach, job.scalar).ok) {
        job.failed.push({ pos: c.p, reason: 'unreachable' });
        continue;
      }
      const face = faceToward(eye, c.p);
      acts.push({ action: 'start_break', position: c.p, face }, { action: 'predict_break', position: c.p, face }, { action: 'stop_break', position: c.p, face });
      job.pending.set(keyOf(c.p), c);
      job.release.push(c.p);
      job.firstTick ??= tick;
      job.lastTick = tick;
      sent++;
    }
    if (sent === 0 && job.queue.length === 0) {
      if (job.pending.size === 0) job.finish();
      else if (job.lastTick !== undefined && Number(tick - job.lastTick) > job.timeoutTicks) job.finish('timeout');
    }
    return acts.length ? { input_data: ['block_action'], block_action: acts } : undefined;
  }

  /** Eye position from the input loop's feet position. */
  eye(): Vec3 {
    const f = this.loop.state.pos;
    return { x: f.x, y: f.y + EYE_HEIGHT, z: f.z };
  }

  /** Turn the view to a point (block centre for a block position with integer coordinates). */
  lookAt(p: Vec3): { yaw: number; pitch: number } {
    const a = lookAngles(this.eye(), p);
    this.loop.setCommand(a);
    return a;
  }

  /** Abort a running dig (abort_break is sent with the next input). */
  cancel(): void {
    this.many?.finish('interrupted');
    const job = this.job;
    if (!job || job.phase === 'done') return;
    // Resolve now: the loop may not tick any more (disconnected). The abort rides on the next input.
    this.complete(job, { ok: false, reason: 'interrupted' }, job.startTick !== undefined ? 'abort_break' : undefined);
  }

  dig(pos: Vec3, opts: DigOptions = {}): Promise<DigResult> {
    if (this.job || this.many) return Promise.resolve({ ok: false, reason: 'busy' });
    const p = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
    if (!this.loop.state.ready) return Promise.resolve({ ok: false, reason: 'not_ready' });
    const block = this.world.blockAt(p);
    if (!block) return Promise.resolve({ ok: false, reason: 'unloaded' });
    if (block.name === 'air' || block.name === 'unknown') return Promise.resolve({ ok: false, reason: 'no_block', block: block.name });
    const mining = blockMining(block.name);
    if (!mining) return Promise.resolve({ ok: false, reason: 'unknown_block', block: block.name });
    if (mining.hardness < 0) return Promise.resolve({ ok: false, reason: 'unbreakable', block: block.name });

    const eye = this.eye();
    const reach = checkReach(eye, p, opts.reach, opts.pickRangeScalar);
    if (!reach.ok) {
      this.log.info(`dig ${fmt(p)}: out of reach (${reach.reason}, ${reach.distance.toFixed(2)} / server ${reach.serverDistance.toFixed(2)})`);
      return Promise.resolve({ ok: false, reason: 'unreachable', block: block.name });
    }

    // Tool.
    const pulling = (opts.tool === undefined || opts.tool === 'best') && block.name !== 'ender_chest' ? this.pullTool?.(block.name) : undefined; if (pulling) return pulling.then(() => this.dig(pos, opts), () => this.dig(pos, opts));
    const inv = this.world.inventory;
    let slot = inv.selected;
    if (opts.tool === undefined || opts.tool === 'best') {
      slot = bestTool(mining.name, inv.slots, inv.selected, opts.conditions, this.toolOk)?.slot ?? inv.selected; // worn tools count as an empty hand; helper bestTool
    } else if (typeof opts.tool === 'number') {
      if (!Number.isInteger(opts.tool) || opts.tool < 0 || opts.tool >= HOTBAR_SIZE) return Promise.resolve({ ok: false, reason: 'bad_slot' });
      slot = opts.tool;
    }
    const item = inv.slots[slot]?.name ?? null;
    // Track EC1: an ender chest only by the ender skill's own pick-up, with Silk Touch in the hand
    if (block.name === 'ender_chest') {
      if (!opts.ownEnder) return Promise.resolve({ ok: false, reason: 'ender_chest_kept', block: block.name });
      if (!silkPickaxe(inv.slots[slot])) return Promise.resolve({ ok: false, reason: 'no_silk_touch', block: block.name, slot, item });
    }
    const est = estimateBreak(mining, toolOf(item), opts.conditions);
    if (opts.requireHarvest && !est.canHarvest) return Promise.resolve({ ok: false, reason: 'no_tool', block: block.name, slot, item });
    if (slot !== inv.selected) {
      if (!this.hotbar) return Promise.resolve({ ok: false, reason: 'no_hotbar', block: block.name });
      this.hotbar.select(slot);
    }

    const expected = opts.expectedTicks ?? est.ticks;
    const timeoutTicks = Math.max(Math.ceil(TIMEOUT_FACTOR * expected), expected + MIN_TIMEOUT_SLACK);
    const face = opts.face ?? faceToward(eye, p);
    this.lookAt(blockCenter(p));

    const now = this.loop.state.tick;
    // One input carries the new look (and follows the mob_equipment) before start_break; the
    // survival cooldown since the previous break must also have passed.
    let aimUntil = now + 2n;
    // a break tick past the loop's tick is from an earlier session: the tick restarts at a rejoin (on the Realm a dig after
    // a drop waited until the new count passed the old one, 5 minutes)
    if (this.lastBreakTick !== undefined && this.lastBreakTick > now) this.lastBreakTick = undefined;
    if (this.lastBreakTick !== undefined) {
      const ready = this.lastBreakTick + BigInt(BREAK_COOLDOWN_TICKS);
      if (ready > aimUntil) aimUntil = ready;
    }

    return new Promise<DigResult>((resolve) => {
      const job: Job = {
        p,
        face,
        original: block.name,
        expected,
        timeoutTicks,
        reach: opts.reach,
        scalar: opts.pickRangeScalar,
        aimUntil,
        phase: 'aim',
        startTick: undefined,
        startedAt: 0,
        restores: 0,
        result: { block: block.name, slot, item, expected, timeoutTicks },
        finish: resolve,
        onPredict: opts.onPredict,
      };
      this.job = job;
      const offUpdate = this.world.onBlockUpdate((q, _before, after) => {
        if (!sameBlock(q, p) || job.phase === 'done' || job.startTick === undefined) return;
        if (after.name === job.original) {
          job.restores++;
          this.log.debug(`dig ${fmt(p)}: server restored ${after.name} (restore #${job.restores})`);
          return;
        }
        const ticks = Number(this.loop.state.tick - job.startTick);
        const ms = performance.now() - job.startedAt;
        this.lastBreakTick = this.loop.state.tick;
        this.log.info(`dig ${fmt(p)}: ${job.original} -> ${after.name} after ${plural(ticks, 'tick')} (expected ${expected}, slot ${slot} ${item ?? 'hand'}${item && !toolOf(item) ? ' (no tool: as the hand)' : ''})`); // (Track B34: a block held is no tool)
        // Release the button: BDS keeps mining the position until abort_break (stop_break and
        // predict_break do not end it), so a block placed there later would break at once.
        this.complete(job, { ok: true, ...job.result, ticks, ms }, 'abort_break');
      });
      const prevFinish = job.finish;
      job.finish = (r) => {
        offUpdate();
        prevFinish(r);
      };
      this.install();
    });
  }

  // ---- internals ------------------------------------------------------------------------------

  private install(): void {
    this.loop.setTickExtras((tick) => this.onTick(tick));
  }

  private complete(job: Job, r: DigResult, close: 'stop_break' | 'abort_break' | undefined): void {
    if (job.phase === 'done') return;
    job.phase = 'done';
    if (this.job === job) this.job = undefined;
    if (close) this.pending.push({ action: close, position: job.p, face: job.face });
    const st = this.stats;
    st.digs++;
    if (r.ok) {
      st.done++;
      st.ticks += r.ticks ?? 0;
      st.expected += job.expected;
    } else st.failed[r.reason ?? 'failed'] = (st.failed[r.reason ?? 'failed'] ?? 0) + 1;
    job.finish({ ...job.result, restores: job.restores, startTick: job.startTick, ...r });
  }

  private onTick(tick: bigint): ReturnType<TickExtrasProvider> {
    const closing = this.pending.splice(0);
    const own = this.many ? this.manyStep(tick) : this.step(tick);
    const actions = [...closing, ...((own?.block_action as BlockAction[] | undefined) ?? [])];
    if (!this.job && !this.many && this.pending.length === 0) this.loop.setTickExtras(undefined);
    return actions.length ? { input_data: ['block_action'], block_action: actions } : undefined;
  }

  /** the job's onPredict after this tick's input has gone out (the input is sent when onTick returns). */
  private predicted(job: Job): void {
    const f = job.onPredict;
    const g = this.predictHook?.();
    if (!f && !g) return;
    job.onPredict = undefined;
    const run = () => {
      // (still waiting for the server, or broken already; not after a timeout or a cancel with the block still there)
      if (job.phase !== 'waiting' && this.world.blockAt(job.p)?.name === job.original) return;
      f?.();
      g?.(job.original);
    };
    // A macrotask later: the hook's hotbar change goes out with the next tick. Sent in the break's own batch instead
    // (an input-loop hook run right after the input was queued) it mended no more (n10: 56 of 357 points to the bar,
    // 53 of 371 this way), so the loop has no such hook.
    setTimeout(run, 0);
  }

  /** This tick's block actions for the running job. */
  private step(tick: bigint): ReturnType<TickExtrasProvider> {
    const job = this.job;
    if (!job || job.phase === 'done') return undefined;
    const act = (action: string) => ({ action, position: job.p, face: job.face });

    if (job.phase === 'aim') {
      if (tick < job.aimUntil) return undefined;
      // Still in reach (the bot may have been moved while aiming)?
      if (!checkReach(this.eye(), job.p, job.reach, job.scalar).ok) {
        this.complete(job, { ok: false, reason: 'unreachable' }, undefined);
        return undefined;
      }
      job.startTick = tick;
      job.startedAt = performance.now();
      job.phase = job.expected <= 0 ? 'waiting' : 'breaking';
      this.log.debug(`dig ${fmt(job.p)}: start_break at tick ${tick}, face ${job.face}, expect ${plural(job.expected, 'tick')}`);
      const actions = job.expected <= 0 ? [act('start_break'), act('predict_break'), act('stop_break')] : [act('start_break')];
      if (job.expected <= 0) this.predicted(job);
      return { input_data: ['block_action'], block_action: actions };
    }

    const rel = Number(tick - job.startTick!);
    if (rel > job.timeoutTicks) {
      this.log.info(`dig ${fmt(job.p)}: timeout after ${plural(rel, 'tick')} (expected ${job.expected}); ${plural(job.restores, 'restore')}`);
      this.complete(job, { ok: false, reason: 'timeout' }, undefined);
      return { input_data: ['block_action'], block_action: [act('abort_break')] };
    }
    if (job.phase === 'breaking') {
      // Moved out of reach while breaking (teleport, knockback): the server would ignore the break.
      if (!checkReach(this.eye(), job.p, job.reach, job.scalar).ok) {
        this.complete(job, { ok: false, reason: 'unreachable' }, undefined);
        return { input_data: ['block_action'], block_action: [act('abort_break')] };
      }
      if (rel >= job.expected) {
        job.phase = 'waiting';
        this.predicted(job);
        return { input_data: ['block_action'], block_action: [act('predict_break'), act('stop_break')] };
      }
      return { input_data: ['block_action'], block_action: [act('continue_break')] };
    }
    return undefined;
  }
}

function fmt(p: Vec3): string {
  return `(${p.x}, ${p.y}, ${p.z})`;
}
