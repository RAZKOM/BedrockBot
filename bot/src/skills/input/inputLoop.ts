// InputLoop: every tick of the Connection's 20 Hz driver, steps the movement
// model with the current MoveCommand and queues one `player_auth_input`. Handles the server's
// `correct_player_move_prediction` (rewind + replay) and `move_player` teleports of the local player
// (adopt, `handled_teleport` on the next input).
import type {
  CorrectPlayerMovePredictionPacket,
  MovePlayerPacket,
  PlayerAuthInputPacket,
  RespawnPacket,
} from '../../connection/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { buildAuthInput, buildInputFlags } from './flags.ts';
import {
  applyCorrection,
  applyMotion,
  applyTeleport,
  serverStateFromCorrection,
  serverStateFromMovePlayer,
  type HistoryEntry,
} from './history.ts';
import { EffectTracker, sameMoveEffects, type MobEffectPacket } from './effects.ts';
import { GLIDE, PHYSICS, boostTicksExpected, ownEngine } from './physics.ts';
import { newSprintTracker, stepSprint } from './sprint.ts';
import type { BlockQuery, BodyState, MoveCommand, PhysicsEngine, Vec3 } from './types.ts';
import { IDLE_COMMAND, cloneBody, initialBody } from './types.ts';

/**
 * `set_entity_motion` (minecraft-data 1.26.51): velocity in blocks per tick, `tick` = the input tick
 * the server applied it after (0 when not tied to an input). Not in connection/types.ts yet.
 */
export interface SetEntityMotionPacket {
  runtime_entity_id: bigint | number;
  velocity: Vec3;
  tick?: bigint | number;
}

interface UntypedOn {
  on(name: string, fn: (p: unknown) => void): () => void;
}

/** The part of `Connection` the loop uses (a seam for unit tests). `Connection` satisfies it. */
export interface InputConnection {
  readonly runtimeId: bigint;
  readonly spawnPosition: Vec3 | undefined;
  on(name: 'move_player', fn: (p: MovePlayerPacket) => void): () => void;
  on(name: 'correct_player_move_prediction', fn: (p: CorrectPlayerMovePredictionPacket) => void): () => void;
  on(name: 'respawn', fn: (p: RespawnPacket) => void): () => void;
  queue(name: 'player_auth_input', p: PlayerAuthInputPacket): void;
  onTick(fn: (tick: bigint) => void): () => void;
  onSpawn(fn: () => void): () => void;
}

export interface InputLoopOptions {
  world: BlockQuery;
  /** Movement model; default the own engine (physics.ts). */
  engine?: PhysicsEngine;
  logger?: Logger;
  /** Inputs kept for rewinds. Default 200 (10 s). */
  historySize?: number;
  /** Whether sprinting is possible (survival: food above 6). Default always. */
  canSprint?: () => boolean;
  /** whether a glide is possible (an elytra in the chest slot). Default never. */
  canGlide?: () => boolean;
  /**
   * Track SC1: the body hovers where it is (no gravity, no keys): a spectator flies, and the server held a body that fell
   * by the walking model back every 6 ticks (bds-explore: 1.1 blocks a time, 32 corrections in 12 s). Default never.
   */
  hover?: () => boolean;
}

export interface CorrectionEvent {
  kind: 'correction';
  /** Tick of the corrected input. */
  tick: bigint;
  /** Our tick when it arrived. */
  receivedAt: bigint;
  /** Our predicted feet position for that tick (undefined when older than the history). */
  local: Vec3 | undefined;
  /** Server feet position. */
  server: Vec3;
  delta: Vec3;
  onGround: boolean;
  /** Distance local -> server, blocks. */
  error: number | undefined;
  replayed: number;
  /** Corrections so far, this one included. */
  count: number;
}

export interface TeleportEvent {
  kind: 'teleport';
  tick: bigint;
  mode: MovePlayerPacket['mode'];
  /** Feet position. */
  to: Vec3;
  /** Track RF7: the feet before it (undefined before the first spawn). */
  from?: Vec3;
  inFlight: number;
}

export interface ReadyEvent {
  kind: 'ready';
  feet: Vec3;
}

/** `set_entity_motion` for the own player (knockback, explosions, /damage pushes). */
export interface MotionEvent {
  kind: 'motion';
  /** Tick the server tied it to (0 = none). */
  tick: bigint;
  velocity: Vec3;
  /** Later inputs re-simulated from the new velocity. */
  replayed: number;
}

/** the server's `gliding` actor flag for the own player (confirms or ends a glide). */
export interface GlideEvent {
  kind: 'glide';
  gliding: boolean;
  /** The server's tick on the packet (0 = none). */
  tick: bigint;
  /** Inputs re-simulated without the glide when the server ended one we still predicted. */
  replayed: number;
  /**
   * no flag at all confirmed the request within GLIDE.confirmTicks (the server refused it:
   * measured on the first airborne tick of a jump). The model's glide is taken back; while `glide` is
   * still commanded the next airborne tick asks again.
   */
  refused?: true;
}

/** a `mob_effect` for the own player that changes how it moves (effects.ts): the inputs after `tick` were re-simulated. */
export interface EffectEvent {
  kind: 'effect';
  /** add / update / remove, as the packet says. */
  event: string | number;
  effectId: number;
  amplifier: number;
  /** Ticks (0 with a remove). */
  duration: number;
  /** The last input the change leaves as it was. */
  tick: bigint;
  replayed: number;
}

/**
 * Track RF43: what the server made of the bite the eater started (setItemUse): `pending` until the own `action` flag (an
 * item in use) answers the click; `using` the server started it; `refused` it did not (the flag off on a packet after the
 * click, or no answer within USE_CONFIRM_TICKS); `ended` the flag went off after `using` (the bite eaten, or cut).
 * Track RF46: the body is slowed only from `using` on (the inputs since the click re-simulated slowed then).
 */
export type ItemUseState = 'idle' | 'pending' | 'using' | 'refused' | 'ended';

/**
 * Track RF43: the server answered a bite (ItemUseState); the inputs since were re-simulated (Track RF46: slowed from the
 * click on when the server started the bite, at walking pace after its end).
 */
export interface ItemUseEvent {
  kind: 'use';
  state: ItemUseState;
  /** The server's tick on the packet (0 = none, or the confirmation window ran out). */
  tick: bigint;
  replayed: number;
}

export type InputLoopEvent = CorrectionEvent | TeleportEvent | ReadyEvent | MotionEvent | GlideEvent | EffectEvent | ItemUseEvent;

/**
 * Track RF43: inputs after a bite's click with no answer from the server's `action` flag before the loop takes the bite
 * as not started (measured on BDS 1.26.60: the flag answers 1 to 3 inputs after the click, on or off; the rest is room
 * for a Realm's latency, as GLIDE.confirmTicks).
 */
export const USE_CONFIRM_TICKS = 12;

/** Track RF49: corrections this many inputs after an item use is let go say the sprint state (`useNote`). */
export const USE_NOTE_TICKS = 100;

/**
 * Track RF50: a correction teaches the server's pace in a bite (`learnUseScale`) when the inputs up to it were this many
 * inputs in a bite with the same keys (a walk slowed from a sprint is within 2e-5 of its pace in a bite by then).
 */
export const USE_SCALE_STEADY = 12;
/** Track RF50: the bounds of a learnt item use scale (PHYSICS.itemUseScale 0.1833; seen: 0.173 on a Realm). */
export const USE_SCALE_MIN = 0.15;
export const USE_SCALE_MAX = 0.21;
/**
 * Track RF51 (Realm check 47): a reading of the scale this far (a fraction) off the model's starts the lesson, and the
 * readings' mean this far off the scale last said is said again. On the Realm the readings scatter by about 1.5 %
 * (0.1735, 0.1708, 0.1734 in 4 minutes), each just over the 1 % that took it as a new scale.
 */
export const USE_SCALE_MOVE = 0.01;

/** See `InputLoop.setTickExtras`. */
export type TickExtrasProvider = (tick: bigint) => Partial<PlayerAuthInputPacket> | undefined;

export interface InputLoopState {
  /** Feet position. */
  pos: Vec3;
  /** End-of-tick velocity, blocks per tick. */
  vel: Vec3;
  onGround: boolean;
  collidedHorizontally: boolean;
  collidedVertically: boolean;
  /** Corrections received since construction. */
  corrections: number;
  /** `set_entity_motion` packets applied since construction. */
  motions: number;
  /** The body sprinted on the last tick (sprint key, sticky sprint or a double-tapped forward). */
  sprinting: boolean;
  /** The body touched water / lava on the last tick. */
  inWater: boolean;
  inLava: boolean;
  /**
   * the body glides (elytra); boost ticks of a firework rocket left. the expected
   * ticks left (`boostTicksExpected`): the loop itself boosts until the rocket's remove_entity, up to
   * GLIDE.boostMaxTicks, and this is at least 1 for as long as it does.
   */
  gliding: boolean;
  boostTicks: number;
  /**
   * the server holds the own player in the crawl / swim pose out of water (its `crawling` or
   * `swimming` actor flag, or a bounding box under 1 block high, not gliding): a glide that ended under less
   * than 1.8 of headroom leaves the body there (skills/fly/prone.ts digs it free).
   */
  prone?: boolean;
  /**
   * the own box height the server last sent (`boundingbox_height`: 1.8 standing, 1.49 crouched, 0.6 crawling
   * or gliding); undefined before the first. A body held crouched where it cannot stand (under 1.8 of head room) reads
   * 1.49 with no sneak key.
   */
  poseHeight?: number;
  teleports: number;
  /** Tick of the last input sent. */
  tick: bigint;
  /** A position is known and inputs are being sent. */
  ready: boolean;
}

export class InputLoop {
  world: BlockQuery;
  /** Movement model; may be swapped between runs (the physics spike does). */
  engine: PhysicsEngine;
  private readonly conn: InputConnection;
  private readonly log: Logger;
  private readonly historySize: number;
  private readonly canSprint: () => boolean;
  private readonly canGlide: () => boolean;
  private readonly hover: () => boolean;
  /**
   * the bot's own status effects by input tick (its `mob_effect` packets; cleared on a spawn or a respawn). The
   * movement model gets the movement effects of each input (MoveCommand.effects); other skills read the rest.
   */
  readonly effects = new EffectTracker();
  /** a rocket was used since the last input: the next input carries boostStart. */
  private pendingBoost: number | undefined;
  /** the tick of the input that carried start_gliding, until the server's flag confirms it. */
  private glideRequestTick: bigint | undefined;
  private sprint = newSprintTracker();
  private cmd: MoveCommand = { ...IDLE_COMMAND };
  private prevCmd: MoveCommand | undefined;
  /** the last input jumped off the ground (a glide request on the next one is refused). */
  private lastJumped = false;
  private body: BodyState = initialBody({ x: 0, y: 0, z: 0 });
  private history: HistoryEntry[] = [];
  private ready = false;
  private skipNext = false;
  /**
   * Track RF40: an item is in use: the move is slowed as the server slows it. Track RF46: only once the server started
   * the use (its `action` flag on); from the click until then the body walks on at its pace and only the sprint stops.
   */
  private itemUse = false;
  /** Track RF46: the eater holds a bite (setItemUse(true) until false): no sprint, as the server's use allows none. */
  private useHeld = false;
  /** Track RF43: the input whose batch carried the bite's click (setItemUse(true)), and what the server made of it. */
  private useClick: bigint | undefined;
  /**
   * Track RF46: the first input after the eater let the bite go (setItemUse(false)). Track RF50: the eater lets go by its
   * own count; a server that ends the use later (its `action` off stamped after this) slowed the inputs between too.
   */
  private useLetGo: bigint | undefined;
  /** Track RF50: the server's scale of a move in a bite, once a correction showed it differs (`learnUseScale`). */
  private useScale: number | undefined;
  /** Track RF51: the readings of the scale since the lesson (their sum and count): the scale is their mean. */
  private useReadings = { sum: 0, n: 0 };
  /** Track RF51: the scale the last lesson line said. */
  private useScaleSaid: number | undefined;
  /** Track RF50: inputs from the eater's let-go to the server's end of the last bite (`useNote`; negative: a cut bite). */
  private useEndLag: number | undefined;
  /** Track RF46: the last input a correction set to the server's state (a re-simulation starts after it). */
  private anchorTick = -1n;
  private useState: ItemUseState = 'idle';
  private handledTeleport = false;
  private corrections = 0;
  private motions = 0;
  private teleports = 0;
  private lastTick = 0n;
  private unsubscribers: (() => void)[] = [];
  private readonly listeners = new Set<(e: InputLoopEvent) => void>();
  private readonly tickWaiters = new Set<{ until: bigint; resolve: () => void }>();
  private readonly beforeStep = new Set<(tick: bigint, state: InputLoopState) => void>();
  private tickExtras: TickExtrasProvider | undefined;
  /** the body-pose slot (sleeping), separate from the tick-extras slot digging uses. */
  private pose: TickExtrasProvider | undefined;

  constructor(conn: InputConnection, opts: InputLoopOptions) {
    this.conn = conn;
    this.world = opts.world;
    this.engine = opts.engine ?? ownEngine;
    this.log = opts.logger ?? silentLogger;
    this.historySize = opts.historySize ?? 200;
    this.canSprint = opts.canSprint ?? (() => true);
    this.canGlide = opts.canGlide ?? (() => false);
    this.hover = opts.hover ?? (() => false);
  }

  /** Subscribe to the connection. Call before `connect()` so the spawn is seen. */
  start(): void {
    if (this.unsubscribers.length) return;
    this.unsubscribers.push(
      this.conn.onSpawn(() => {
        const eye = this.conn.spawnPosition;
        if (eye) this.reset({ x: eye.x, y: eye.y - PHYSICS.eyeHeight, z: eye.z });
      }),
      this.conn.on('respawn', (p) => {
        if (p.state === 1) this.reset({ x: p.position.x, y: p.position.y - PHYSICS.eyeHeight, z: p.position.z });
      }),
      this.conn.on('move_player', (p) => {
        this.onMovePlayer(p);
      }),
      this.conn.on('correct_player_move_prediction', (p) => {
        this.onCorrection(p);
      }),
      // Not in the typed overloads (kept stable for other fakes): Connection's untyped `on` serves it.
      (this.conn as unknown as UntypedOn).on('set_entity_motion', (p) => {
        this.onMotion(p as SetEntityMotionPacket);
      }),
      (this.conn as unknown as UntypedOn).on('mob_effect', (p) => {
        this.onEffect(p as MobEffectPacket);
      }),
      // the own `gliding` actor flag confirms a glide or ends it (ground, water, no elytra)
      (this.conn as unknown as UntypedOn).on('set_entity_data', (p) => {
        this.onEntityData(p as { runtime_entity_id: bigint | number; metadata?: { key?: string; value?: unknown }[]; tick?: bigint | number });
      }),
      this.conn.onTick((tick) => {
        this.onTick(tick);
      }),
    );
    // Already spawned (loop created late): start from the spawn point.
    const eye = this.conn.spawnPosition;
    if (eye && !this.ready) this.reset({ x: eye.x, y: eye.y - PHYSICS.eyeHeight, z: eye.z });
  }

  stop(): void {
    for (const u of this.unsubscribers) u();
    this.unsubscribers = [];
  }

  get state(): InputLoopState {
    const b = this.body;
    return {
      pos: { ...b.pos },
      vel: { ...b.vel },
      onGround: b.onGround,
      collidedHorizontally: b.collidedHorizontally,
      collidedVertically: b.collidedVertically,
      corrections: this.corrections,
      motions: this.motions,
      sprinting: b.sprinting,
      inWater: b.inWater ?? false,
      inLava: b.inLava ?? false,
      gliding: b.gliding ?? false,
      boostTicks: boostTicksExpected(b.boostTicks ?? 0),
      prone: this.ownPose.prone && !(b.gliding ?? false) && !(b.inWater ?? false),
      ...(this.ownPose.height !== undefined ? { poseHeight: this.ownPose.height } : {}),
      teleports: this.teleports,
      tick: this.lastTick,
      ready: this.ready,
    };
  }

  get command(): Readonly<MoveCommand> {
    return { ...this.cmd };
  }

  /** Change the desired motion from the next tick on (unspecified fields keep their value). */
  setCommand(c: Partial<MoveCommand>): void {
    this.cmd = { ...this.cmd, ...c };
  }

  /**
   * Track RF40: an item is in use from the next tick on (a bite: EatController), or no longer. The server slows a body
   * using an item (PHYSICS.itemUseScale, no sprint); without it a bite while walking cost 6 corrections on BDS and on
   * the Realm (the model 0.7 to 1.2 ahead).
   * Track RF46 (Realm check 43): the slowdown waits for the server's start (its `action` flag on, a tick or two after
   * the click); the inputs since the click are then re-simulated slowed. Until then only the sprint stops (the stop
   * goes to the server as a flag, so both agree whatever the answer). A click the server drops with no answer at all
   * slowed the model for USE_CONFIRM_TICKS inputs before: in a farm run with a Hunger effect 33 of 34 corrections came
   * within 3 s of a bite, 15 of them over 0.3 (0.41 to 0.86), the server always ahead.
   */
  setItemUse(on: boolean): void {
    this.useHeld = on;
    this.itemUse = false;
    if (on) {
      // Track RF43: the click goes out with the next input's batch; the server's `action` flag answers it
      this.useClick = this.lastTick + 1n;
      this.useLetGo = undefined;
      this.useState = 'pending';
    } else this.useLetGo = this.lastTick + 1n;
  }

  /**
   * Track RF43: what the server made of the last bite (ItemUseState). On BDS 1.26.60 a click whose held item's count is
   * not the server's (a pickup into the stack still on its way to the client) starts nothing: the server answers with the
   * `action` flag off and the slot's content, while a model that slowed the body for the bite fell 0.7 to 1.2 behind
   * (a correction every 6 ticks until the eater's timeout). The loop takes such a bite back out of the model at once.
   */
  get itemUseState(): ItemUseState {
    return this.useState;
  }

  /** Release all movement keys (keeps yaw and pitch). */
  release(): void {
    this.setCommand({ forward: 0, strafe: 0, jump: false, sneak: false, sprint: false });
  }

  /**
   * Run `fn` at the start of every tick, before the body is stepped, so a controller (path
   * following, lookAt) can set the command the same tick sees. Returns an unsubscribe function.
   */
  onBeforeStep(fn: (tick: bigint, state: InputLoopState) => void): () => void {
    this.beforeStep.add(fn);
    return () => {
      this.beforeStep.delete(fn);
    };
  }

  onEvent(fn: (e: InputLoopEvent) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** Resolves after `n` more inputs have been sent. */
  waitTicks(n: number): Promise<void> {
    return new Promise((resolve) => {
      this.tickWaiters.add({ until: this.lastTick + BigInt(n), resolve });
    });
  }

  /**
   * Debug / test hook: shift the local position without any input that would explain it (the server
   * should correct it). Never used by skills.
   */
  nudge(d: Vec3): void {
    this.body = { ...cloneBody(this.body), pos: { x: this.body.pos.x + d.x, y: this.body.pos.y + d.y, z: this.body.pos.z + d.z } };
  }

  /**
   * Per-tick extras (digging): `fn(tick)` is called once per sent input; its fields are
   * merged into that `player_auth_input` and its `input_data` flags are appended to the loop's own.
   * One provider at a time; `undefined` removes it.
   */
  setTickExtras(fn: TickExtrasProvider | undefined): void {
    this.tickExtras = fn;
  }

  /**
   * a firework rocket was used this tick (the item-use transaction goes out in the same
   * batch): the glide boost runs for `ticks` ticks from the next input on. by default the
   * longest burn measured (GLIDE.boostMaxTicks); the rocket's remove_entity ends it through `endBoost`.
   * A rocket while one burns extends the boost (the server's union of the two), never shortens it.
   */
  boost(ticks: number = GLIDE.boostMaxTicks): void {
    this.pendingBoost = ticks;
  }

  /**
   * the server removed the boosting rocket: the boost ended `agoTicks` inputs ago (the
   * packet's latency; GLIDE.boostEndLag, measured). The inputs since are re-simulated
   * without it, also when the model's own boost already ran out after that point.
   */
  endBoost(agoTicks: number = GLIDE.boostEndLag): void {
    this.pendingBoost = undefined;
    const at = this.lastTick - BigInt(Math.max(0, agoTicks));
    const index = this.history.findIndex((e) => e.tick >= at);
    if (index < 0) {
      if ((this.body.boostTicks ?? 0) > 0) this.body = { ...cloneBody(this.body), boostTicks: 0 };
      return;
    }
    // nothing to undo when no input from there on was boosted
    const boosted = (i: number): boolean => (this.history[i]!.cmd.boostStart ?? (i > 0 ? this.history[i - 1]!.state.boostTicks ?? 0 : 0)) > 0;
    let any = false;
    for (let i = index; i < this.history.length && !any; i++) any = boosted(i);
    if (!any) return;
    const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
    for (let i = index; i < entries.length; i++) entries[i]!.cmd = { ...entries[i]!.cmd, boostStart: 0 };
    this.replayFrom(entries, index);
  }

  /**
   * a pose provider (the sleeping body held at the bed), a second slot beside
   * `setTickExtras` so a dig or a hotbar move neither replaces it nor is replaced by it. Merged like
   * the tick extras, after them: its fields win. One provider at a time; `undefined` removes it.
   */
  setPose(fn: TickExtrasProvider | undefined): void {
    this.pose = fn;
  }

  // ---- internals ------------------------------------------------------------------------------

  private emit(e: InputLoopEvent): void {
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch (err) {
        this.log.error(`input loop listener threw: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  private reset(feet: Vec3): void {
    this.body = initialBody(feet);
    this.effects.clear();
    this.sprint = newSprintTracker();
    this.history = [];
    this.prevCmd = undefined;
    this.skipNext = false;
    this.handledTeleport = false;
    this.ready = true;
    this.log.debug(`input loop ready at feet ${fmt(feet)}`);
    this.emit({ kind: 'ready', feet: { ...feet } });
  }

  private onTick(tick: bigint): void {
    // decision 0138: the connection's tick clock starts at 1 again with every spawn (a reconnect). A wait
    // begun before it was due at a tick of the old clock, hundreds of thousands on after a day, and never ended: a
    // container step in flight at a reconnect (its close waits in ticks) hung with the box standing and the home
    // logistics' lock held, and every box job after it hung too, until a restart. The waits keep the ticks they had left.
    if (tick <= this.lastTick) {
      for (const w of this.tickWaiters) w.until = tick - 1n + (w.until > this.lastTick ? w.until - this.lastTick : 0n);
      this.lastTick = tick - 1n;
    }
    if (!this.ready) return;
    this.glideUnconfirmed();
    this.useUnconfirmed();
    if (this.beforeStep.size) {
      const st = this.state;
      for (const fn of [...this.beforeStep]) {
        try {
          fn(tick, st);
        } catch (err) {
          this.log.error(`input loop controller threw: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    const cmd = { ...this.cmd };
    const prev = this.body;
    let state: BodyState;
    let jumped = false;
    let simulated = false;
    let moving = true;
    // BDS's own sprint rules (sticky sprint, double-tapped forward): the body sprints when the server will
    const simCmd: MoveCommand = { ...cmd, sprint: stepSprint(this.sprint, cmd, prev, this.canSprint() && !this.itemUse && !this.useHeld) };
    if (this.itemUse) this.slowed(simCmd);
    // the movement effects on this input (Slow Falling, Levitation, Jump Boost, Speed, Slowness)
    const fx = this.effects.moveAt(tick);
    if (fx) simCmd.effects = fx;
    // the glide only with an elytra on; a rocket used since the last input starts its boost here
    if (cmd.glide && !this.canGlide()) simCmd.glide = false;
    // BDS refuses a glide request on the input right after a ground jump (4 of 4) and takes it
    // from the next one on: the glide starts an input later then
    if (cmd.glide && this.lastJumped && prev.gliding !== true) simCmd.glide = false;
    if (this.pendingBoost !== undefined) {
      // BDS ignores a rocket used on an input the body enters without gliding (no rocket entity,
      // 4 of 4, also on the input that starts the glide): no boost then
      if (prev.gliding === true) simCmd.boostStart = Math.max(this.pendingBoost, prev.boostTicks ?? 0);
      else this.log.debug('input loop: rocket used before the glide; the server ignores it, no boost');
      this.pendingBoost = undefined;
    }
    if (this.skipNext) {
      // first input after a teleport: the server takes the teleport state without simulating it
      this.skipNext = false;
      state = cloneBody(prev);
    } else if (this.hover()) {
      // Track SC1: a spectator hovers: no fall, no keys
      state = { ...cloneBody(prev), vel: { x: 0, y: 0, z: 0 }, onGround: false };
      moving = false;
    } else {
      const r = this.engine.step(prev, simCmd, this.world);
      state = r.state;
      jumped = r.jumped;
      simulated = r.simulated;
      moving = r.simulated;
    }
    if (!moving) this.sprint = newSprintTracker(); // no keys reach the server this tick
    const sentCmd = moving ? cmd : { ...IDLE_COMMAND, yaw: cmd.yaw, pitch: cmd.pitch };
    const flags = buildInputFlags({
      cmd: sentCmd,
      prevCmd: this.prevCmd,
      state,
      prevState: prev,
      jumped,
      handledTeleport: this.handledTeleport,
    });
    this.handledTeleport = false;
    if (state.gliding === true && prev.gliding !== true) this.glideRequestTick = tick;
    const packet = buildAuthInput({ tick, cmd: sentCmd, state, flags, moving });
    for (const extras of [this.tickExtras?.(tick), this.pose?.(tick)]) {
      if (!extras) continue;
      const { input_data: extraFlags, ...fields } = extras;
      Object.assign(packet, fields);
      if (extraFlags) packet.input_data = [...packet.input_data, ...extraFlags.filter((f) => !packet.input_data.includes(f))];
    }
    this.conn.queue('player_auth_input', packet);

    // the history keeps what was simulated (the effective sprint), so replays reproduce it
    this.history.push({ tick, cmd: moving ? simCmd : sentCmd, state: cloneBody(state), simulated });
    if (this.history.length > this.historySize) {
      this.history.splice(0, this.history.length - this.historySize);
      this.effects.prune(this.history[0]!.tick);
    }
    this.prevCmd = sentCmd;
    this.lastJumped = jumped;
    this.body = state;
    this.lastTick = tick;
    for (const w of [...this.tickWaiters]) {
      if (tick >= w.until) {
        this.tickWaiters.delete(w);
        w.resolve();
      }
    }
  }

  /** re-simulate `entries` from `index` on (each from the previous entry's state) and adopt the result. */
  private replayFrom(entries: HistoryEntry[], index: number): number {
    let replayed = 0;
    for (let i = Math.max(1, index); i < entries.length; i++) {
      const e = entries[i]!;
      const prevState = entries[i - 1]!.state;
      e.state = e.simulated ? this.engine.step(prevState, e.cmd, this.world).state : cloneBody(prevState);
      replayed++;
    }
    this.history = entries;
    if (entries.length) this.body = cloneBody(entries[entries.length - 1]!.state);
    return replayed;
  }

  /** the own pose from the server's actor data (`crawling` / `swimming` flags, `boundingbox_height`), see InputLoopState.prone. */
  private readonly ownPose = { crawling: false, swimming: false, height: undefined as number | undefined, prone: false };
  private onPose(metadata: { key?: string; value?: unknown }[] | undefined): void {
    if (!metadata) return;
    const flags = metadata.find((m) => m.key === 'flags')?.value as { crawling?: boolean; swimming?: boolean } | undefined;
    if (flags && typeof flags.crawling === 'boolean') this.ownPose.crawling = flags.crawling;
    if (flags && typeof flags.swimming === 'boolean') this.ownPose.swimming = flags.swimming;
    const h = metadata.find((m) => m.key === 'boundingbox_height')?.value;
    if (typeof h === 'number') this.ownPose.height = h;
    const prone = this.ownPose.crawling || this.ownPose.swimming || (this.ownPose.height !== undefined && this.ownPose.height < 1);
    if (prone !== this.ownPose.prone) this.log.info(`pose: ${prone ? 'prone' : 'standing'} (crawling ${this.ownPose.crawling}, swimming ${this.ownPose.swimming}, box height ${this.ownPose.height?.toFixed(2) ?? '?'})`);
    this.ownPose.prone = prone;
  }

  /**
   * a glide request the server never confirmed (no `gliding` flag GLIDE.confirmTicks inputs
   * after it): BDS refused it, so the inputs from the request on are re-simulated without the glide.
   * Without this the model glided on while the server fell (a correction every few ticks, measured on
   * a request on the first airborne tick of a jump). `cmd.glide` stays: the next airborne input asks again.
   */
  private glideUnconfirmed(): void {
    const req = this.glideRequestTick;
    if (req === undefined || !this.body.gliding || this.lastTick - req < BigInt(GLIDE.confirmTicks)) return;
    this.glideRequestTick = undefined;
    const index = this.history.findIndex((e) => e.tick >= req);
    let replayed = 0;
    if (index >= 0) {
      const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
      for (let i = index; i < entries.length; i++) entries[i]!.cmd = { ...entries[i]!.cmd, glide: false };
      replayed = this.replayFrom(entries, index);
    }
    this.body = { ...cloneBody(this.body), gliding: false, boostTicks: 0 };
    this.log.info(`glide request at tick ${req} not confirmed by ${this.lastTick}: refused, replayed ${replayed}`);
    this.emit({ kind: 'glide', gliding: false, tick: 0n, replayed, refused: true });
  }

  /** Track RF43: a bite's click no `action` flag answered within USE_CONFIRM_TICKS inputs: not started. */
  private useUnconfirmed(): void {
    if (this.useState !== 'pending' || this.useClick === undefined || this.lastTick - this.useClick < BigInt(USE_CONFIRM_TICKS)) return;
    this.useRefused(0n);
  }

  /**
   * Track RF43: the server did not start the bite. Track RF46: the body was never slowed for it (the slowdown waits for
   * the start), so nothing is re-simulated; the sprint may start again.
   */
  private useRefused(tick: bigint): void {
    const from = this.useClick ?? this.lastTick;
    this.useState = 'refused';
    this.itemUse = false;
    this.useHeld = false;
    this.log.info(`item use at tick ${from} not started by the server (${tick > 0n ? `flag off at ${tick}` : `no answer in ${USE_CONFIRM_TICKS} ticks`}, now ${this.lastTick})`);
    this.emit({ kind: 'use', state: 'refused', tick, replayed: 0 });
  }

  /**
   * Track RF46: the server started the bite: the inputs from its click until the eater let it go (or now) are slowed and
   * re-simulated from the click, or from after the last correction since (the server's own state, slowed already).
   */
  private useStarted(): number {
    const from = this.useClick ?? this.lastTick + 1n;
    const to = this.useLetGo;
    const inUse = (t: bigint): boolean => t >= from && (to === undefined || t < to);
    const index = this.history.findIndex((e) => inUse(e.tick) && e.cmd.useItem !== true);
    if (index < 0) return 0;
    const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
    for (let i = index; i < entries.length; i++) if (inUse(entries[i]!.tick)) entries[i]!.cmd = this.slowed({ ...entries[i]!.cmd, sprint: false });
    return this.replayAfterAnchor(entries, index);
  }

  /** Track RF50: the command as a move in a bite: `useItem`, at the server's scale when one was learnt. */
  private slowed(cmd: MoveCommand): MoveCommand {
    cmd.useItem = true;
    if (this.useScale !== undefined) cmd.useScale = this.useScale;
    else delete cmd.useScale;
    return cmd;
  }

  /**
   * Track RF50 (Realm check 46): the server ended the use after input `tick`. The inputs after it are re-simulated not
   * slowed (as before: an end before the eater's own mark, a cut bite), and those from the eater's let-go up to it slowed: the eater lets go by its own count (the
   * food's use ticks), and on the Realm the server's use outlasted it (bites `done after 33/34 ticks`); the model
   * sprinted from the let-go while the server still slowed the body, and corrections of 0.15 to 0.2 came 7 to 10 inputs
   * later (0.94 where the server's body, that far behind, still stood against a door's panel the model had passed).
   */
  private useEnded(tick: bigint): number {
    const from = this.useLetGo;
    const click = this.useClick;
    this.useEndLag = from === undefined ? undefined : Number(tick) - Number(from);
    const lateEnd = (t: bigint): boolean => from !== undefined && t >= from && t <= tick && (click === undefined || t >= click);
    const index = this.history.findIndex((e) => (e.tick > tick && e.cmd.useItem === true) || (lateEnd(e.tick) && e.cmd.useItem !== true));
    if (index < 0) return 0;
    const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
    for (let i = index; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.tick > tick && e.cmd.useItem) {
        const cmd = { ...e.cmd, useItem: false };
        delete cmd.useScale;
        e.cmd = cmd;
      } else if (lateEnd(e.tick) && !e.cmd.useItem) e.cmd = this.slowed({ ...e.cmd, sprint: false });
    }
    return this.replayAfterAnchor(entries, index);
  }

  /**
   * Track RF50 (Realm check 46): the server's pace in a bite from a correction in a steady one. On a Realm every steady
   * correction in a bite showed the body at 0.0204 a tick where the model walked 0.0216 (PHYSICS.itemUseScale, measured
   * on BDS 1.26.60, which moves it at 0.0215): 0.02 to 0.05 ahead at each correction in a bite, and on stairs a body
   * 0.047 ahead stepped up where the server's had not reached the step yet (0.50 in y). Taken only when the inputs up to
   * the corrected one were USE_SCALE_STEADY inputs in a bite with the same keys, both bodies on the ground moving the
   * same way, and the ratio within the bounds; the scale then holds for the session (one server). Returns the new scale.
   * Track RF51 (Realm check 47): the first reading more than USE_SCALE_MOVE off the model's scale starts the lesson; from
   * then on every such reading counts and the scale is their mean, said again only when it moved USE_SCALE_MOVE from the
   * scale last said. Before, each reading more than 1 % off the scale then was taken alone: on the Realm three lessons in
   * 4 minutes (0.1735, 0.1708, 0.1734), each a reading's scatter.
   */
  private learnUseScale(server: { tick: bigint; vel: Vec3; onGround: boolean }): number | undefined {
    const at = this.history.findIndex((e) => e.tick === server.tick);
    if (at < USE_SCALE_STEADY - 1 || !server.onGround) return undefined;
    const last = this.history[at]!;
    const keys = (c: MoveCommand): string => `${c.forward} ${c.strafe} ${c.sneak} ${c.jump} ${c.useScale ?? ''}`;
    for (let i = at - USE_SCALE_STEADY + 1; i <= at; i++) {
      const e = this.history[i]!;
      const turn = Math.abs(((e.cmd.yaw - last.cmd.yaw + 540) % 360) - 180);
      if (!e.simulated || !e.cmd.useItem || e.cmd.effects || e.cmd.glide || keys(e.cmd) !== keys(last.cmd) || turn > 2 || !e.state.onGround) return undefined;
    }
    const mv = Math.hypot(last.state.vel.x, last.state.vel.z);
    const sv = Math.hypot(server.vel.x, server.vel.z);
    if (mv < 0.01 || sv < 0.005) return undefined;
    const cos = (last.state.vel.x * server.vel.x + last.state.vel.z * server.vel.z) / (mv * sv);
    if (cos < 0.995) return undefined; // (a wall or a corner turned the server's body: no pace to read)
    const was = last.cmd.useScale ?? PHYSICS.itemUseScale;
    const reading = was * (sv / mv);
    if (reading < USE_SCALE_MIN || reading > USE_SCALE_MAX) return undefined;
    if (this.useScale === undefined && Math.abs(reading - was) < was * USE_SCALE_MOVE) return undefined;
    this.useReadings = { sum: this.useReadings.sum + reading, n: this.useReadings.n + 1 };
    const scale = this.useReadings.sum / this.useReadings.n;
    this.useScale = scale;
    const said = this.useScaleSaid;
    if (said === undefined || Math.abs(scale - said) >= said * USE_SCALE_MOVE) {
      this.useScaleSaid = scale;
      const of = this.useReadings.n > 1 ? `, the mean of ${this.useReadings.n} readings` : '';
      this.log.info(`input loop: the server moves a body in a bite at ${sv.toFixed(4)} a tick, the model at ${mv.toFixed(4)}: item use scale ${scale.toFixed(4)} from now on (was ${(said ?? PHYSICS.itemUseScale).toFixed(4)}${of})`);
    } else this.log.debug(`input loop: item use scale reading ${reading.toFixed(4)}: ${scale.toFixed(4)}, the mean of ${this.useReadings.n} readings`);
    return scale;
  }

  /**
   * Track RF46: replayFrom(entries, index), but never over a correction's state: an input a correction set to the
   * server's state at or after `index` is kept and the replay starts after it (the server's state holds its own use).
   */
  private replayAfterAnchor(entries: HistoryEntry[], index: number): number {
    const anchor = this.anchorTick >= 0n ? entries.findIndex((e) => e.tick === this.anchorTick) : -1;
    return this.replayFrom(entries, anchor >= index ? anchor + 1 : index);
  }

  /**
   * Track RF43: the own `action` flag (an item in use) against the bite under way. An `on` starts it (only a bite of ours
   * sets it). An `off` stamped with the click's input or later is the server's answer: the click rides in that input's
   * batch ahead of it, so a packet stamped with it was sent after the click was handled (measured on BDS 1.26.60: the
   * answers come stamped with the input before the click's and with the click's, the started bite's `on` with the one
   * before; a packet of the input before may be older than the click, so its `off` is no answer).
   */
  private onUseFlag(action: boolean, tick: bigint): void {
    // Track RF46: an `on` after the confirmation window ran out (a start that came late) is the start all the same
    const late = this.useState === 'refused' && action && this.useClick !== undefined && (tick === 0n || tick >= this.useClick);
    if (this.useState === 'pending' || late) {
      if (action) {
        this.useState = 'using';
        // Track RF46: slowed from here while the eater holds the bite, and the inputs since its click
        this.itemUse = this.useLetGo === undefined;
        if (this.itemUse) this.useHeld = true;
        const replayed = this.useStarted();
        if (late) this.log.info(`item use at tick ${this.useClick} started by the server after all (now ${this.lastTick}): replayed ${replayed}`);
        this.emit({ kind: 'use', state: 'using', tick, replayed });
      } else if (tick > 0n && this.useClick !== undefined && tick >= this.useClick) this.useRefused(tick);
      return;
    }
    if (this.useState === 'using' && !action) {
      this.useState = 'ended';
      // the server stopped slowing the body after that input (an end before the eater's own mark: a cut bite)
      const replayed = tick > 0n ? this.useEnded(tick) : 0;
      this.itemUse = false;
      this.useHeld = false;
      this.emit({ kind: 'use', state: 'ended', tick, replayed });
    }
  }

  /** the server's `gliding` flag for the own player. */
  private onEntityData(p: { runtime_entity_id: bigint | number; metadata?: { key?: string; value?: unknown }[]; tick?: bigint | number }): void {
    if (!this.ready || BigInt(p.runtime_entity_id) !== this.conn.runtimeId) return;
    this.onPose(p.metadata);
    const flags = p.metadata?.find((m) => m.key === 'flags')?.value as { gliding?: boolean; action?: boolean } | undefined;
    if (flags && typeof flags.action === 'boolean') this.onUseFlag(flags.action, BigInt(p.tick ?? 0));
    if (!flags || typeof flags.gliding !== 'boolean') return;
    const tick = BigInt(p.tick ?? 0);
    if (flags.gliding) {
      this.glideRequestTick = undefined;
      this.emit({ kind: 'glide', gliding: true, tick, replayed: 0 });
      return;
    }
    if (!this.body.gliding) return;
    // a flags packet of the tick that carried our start_gliding (or older) describes the state before it:
    // the server confirms with the next one (measured: the request at tick N is confirmed at N + 1)
    if (this.glideRequestTick !== undefined && (tick === 0n || tick <= this.glideRequestTick)) return;
    // the server ended (or refused) a glide we still predict: no glide from the input after its tick on
    const index = tick > 0n ? this.history.findIndex((e) => e.tick > tick) : this.history.length - 1;
    let replayed = 0;
    if (index >= 0) {
      const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
      for (let i = index; i < entries.length; i++) entries[i]!.cmd = { ...entries[i]!.cmd, glide: false };
      replayed = this.replayFrom(entries, index);
    }
    this.body = { ...cloneBody(this.body), gliding: false, boostTicks: 0 };
    this.cmd = { ...this.cmd, glide: false };
    this.glideRequestTick = undefined;
    this.log.info(`glide ended by the server at tick ${tick} (now ${this.lastTick}); replayed ${replayed}`);
    this.emit({ kind: 'glide', gliding: false, tick, replayed });
  }

  /**
   * Track RF49 (Realm check 45): within USE_NOTE_TICKS of an item use the correction line also says the model's sprint,
   * the sprint key, forward and how long ago the use was let go. On the Realm a farm walk after a bite took corrections
   * of 0.12 and 0.65 with the server at sprint pace (0.147 a tick) and the model walking; on BDS 1.26.60 neither a bite
   * mid-sprint with the key let go nor a farm walk over farmland with a bite reproduced it (the use ends the server's
   * sprint there), so the next Realm check reads it from these lines.
   */
  private useNote(): string {
    const using = this.itemUse || this.useHeld;
    // (plain numbers: a log line never throws, whatever a packet's tick came as)
    const ago = this.useLetGo === undefined ? undefined : Number(this.lastTick) - Number(this.useLetGo);
    if (!using && (ago === undefined || !(ago <= USE_NOTE_TICKS))) return '';
    const when = using ? 'an item in use' : ago! <= 0 ? 'the use let go now' : `the use let go ${ago} ticks ago`;
    // Track RF50: when the server's end came after the let-go (its inputs re-slowed), and a learnt scale
    const lag = !using && this.useState === 'ended' && this.useEndLag !== undefined && this.useEndLag >= 0 ? `, the server's end ${this.useEndLag} after` : '';
    const scale = this.useScale !== undefined ? `, use scale ${this.useScale.toFixed(4)}` : '';
    return `; sprint ${this.body.sprinting ? 'on' : 'off'}, key ${this.cmd.sprint ? 'on' : 'off'}, forward ${this.cmd.forward}, ${when}${lag}${scale}`;
  }

  private onCorrection(p: CorrectPlayerMovePredictionPacket): void {
    if (p.prediction_type !== 'player' || !this.ready) return;
    const server = serverStateFromCorrection(p);
    // Track RF50: a correction in a steady bite teaches the server's pace in one; the inputs after it replay at it
    const scale = this.learnUseScale(server);
    if (scale !== undefined) for (const e of this.history) if (e.tick > server.tick && e.cmd.useItem) e.cmd = { ...e.cmd, useScale: scale };
    const out = applyCorrection(this.history, this.body, server, this.engine, this.world);
    this.body = out.state;
    this.history = out.history;
    if (out.history.some((e) => e.tick === server.tick)) this.anchorTick = server.tick; // (Track RF46)
    this.corrections++;
    const error = out.predicted ? dist(out.predicted, server.pos) : undefined;
    this.log.info(
      `correction #${this.corrections} for tick ${server.tick} (now ${this.lastTick}): local ${out.predicted ? fmt(out.predicted) : '?'} server ${fmt(server.pos)} ` +
        `error ${error?.toFixed(4) ?? '?'} delta ${fmt(server.vel)} onGround ${server.onGround} replayed ${out.replayed}${this.useNote()}`,
    );
    this.emit({
      kind: 'correction',
      tick: server.tick,
      receivedAt: this.lastTick,
      local: out.predicted,
      server: server.pos,
      delta: server.vel,
      onGround: server.onGround,
      error,
      replayed: out.replayed,
      count: this.corrections,
    });
  }

  /**
   * a `mob_effect` for the own player: the tracker takes it, and the inputs after the packet's tick that move
   * differently with it are re-simulated (an effect given or ended while inputs were in flight).
   */
  private onEffect(p: MobEffectPacket): void {
    if (p.runtime_entity_id === undefined || BigInt(p.runtime_entity_id) !== this.conn.runtimeId) return;
    const at = this.effects.apply(p, this.lastTick);
    if (at === undefined) return;
    const index = this.history.findIndex((e) => e.tick > at);
    let replayed = 0;
    if (index >= 0 && this.history.slice(index).some((e) => !sameMoveEffects(e.cmd.effects, this.effects.moveAt(e.tick)))) {
      const entries = this.history.map((e) => ({ ...e, state: cloneBody(e.state) }));
      for (let i = index; i < entries.length; i++) {
        const e = entries[i]!;
        const cmd: MoveCommand = { ...e.cmd };
        delete cmd.effects;
        const fx = this.effects.moveAt(e.tick);
        if (fx) cmd.effects = fx;
        e.cmd = cmd;
      }
      replayed = this.replayFrom(entries, index);
    }
    const amplifier = typeof p.amplifier === 'number' ? p.amplifier : 0;
    const duration = typeof p.duration === 'number' ? p.duration : 0;
    this.log.debug(`effect ${String(p.event_id)} ${p.effect_id} level ${amplifier + 1} for ${duration} ticks after input ${at} (now ${this.lastTick}); replayed ${replayed}`);
    this.emit({ kind: 'effect', event: p.event_id, effectId: p.effect_id, amplifier, duration, tick: at, replayed });
  }

  private onMotion(p: SetEntityMotionPacket): void {
    if (!this.ready || BigInt(p.runtime_entity_id) !== this.conn.runtimeId) return;
    const velocity = { x: p.velocity.x, y: p.velocity.y, z: p.velocity.z };
    const tick = BigInt(p.tick ?? 0);
    const out = applyMotion(this.history, this.body, tick, velocity, this.engine, this.world);
    this.body = out.state;
    this.history = out.history;
    this.motions++;
    this.log.info(`motion ${fmt(velocity)} at tick ${tick} (now ${this.lastTick}); replayed ${out.replayed}`);
    this.emit({ kind: 'motion', tick, velocity, replayed: out.replayed });
  }

  private onMovePlayer(p: MovePlayerPacket): void {
    if (BigInt(p.runtime_id) !== this.conn.runtimeId) return;
    this.cmd = { ...this.cmd, yaw: p.yaw, pitch: p.pitch };
    if (p.mode === 'rotation') return;
    const tp = serverStateFromMovePlayer(p);
    const from = this.ready ? { ...this.body.pos } : undefined;
    const out = applyTeleport(this.history, this.body, tp, this.engine, this.world);
    this.body = out.state;
    this.history = out.history;
    this.skipNext = out.skipNext;
    this.sprint = newSprintTracker();
    if (p.mode === 'teleport' || p.mode === 'reset') this.handledTeleport = true;
    this.teleports++;
    if (!this.ready) {
      this.ready = true;
      this.emit({ kind: 'ready', feet: { ...tp.pos } });
    }
    this.log.info(`teleport (${p.mode}) to feet ${fmt(tp.pos)} at server tick ${tp.tick}; in flight ${out.inFlight}`);
    this.emit({ kind: 'teleport', tick: tp.tick, mode: p.mode, to: { ...tp.pos }, ...(from ? { from } : {}), inFlight: out.inFlight });
  }
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function fmt(v: Vec3): string {
  return `(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;
}
