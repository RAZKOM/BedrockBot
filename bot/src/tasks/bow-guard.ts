// `mobBow` (decision 0172, docs/dev/pve.md "The bow"): the bow's turn in a fight. Just over guard's priority, under the
// in-place defence, the night shelter and the flee: while the rule (skills/combat/bow.ts bowTarget) picks a mob, the
// bot stands and shoots it; a melee mob that comes close ends the episode and the sword (guard, the reflex) has it.
// Track BW2: a mob the rule wants but a block keeps out of the line (a pillar's top) is shot from a place a short walk off
// that has a line on it (lineStand), or left with the reason said.
import { silentLogger, type Logger } from '../log.ts';
import { bareType } from '../skills/combat/hostiles.ts';
import type { EntityInfo, Vec3 } from '../world/types.ts';
import { thingName, type BowInLine, type BowPick, type BowShooter, type BowWhy, type ShootOptions, type ShootResult } from '../skills/combat/bow.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './process/manager.ts';

/** guard's priority and a little: a bow pick wins over a chase, the in-place defence (85) and the flee over it. */
export const BOW_PRIORITY = PRIORITY.guard + 5;
/** a mob the bow gave up on (no line, out of range, no shot in time) is left to the sword this long (ms). */
export const BOW_GIVE_UP_MS = 10_000;
/** Track BW2: a mob missed MISS_LIMIT times in a row is left alone this long (ms). */
export const BOW_MISS_GIVE_UP_MS = 30_000;
/** Track BW2: the walks to a place with a line one mob gets before it is given up (BOW_GIVE_UP_MS). */
export const STAND_MOVES = 2;
/** Track BW2: the walk to such a place is given this long (ticks). */
export const STAND_WALK_TICKS = 300;
/** Track BW2: the walks a mob got are forgotten after this long (ms); a bystander in the line is said once in STAND_SAY_MS a mob. */
export const STAND_MOVES_MS = 60_000;
/** Track RF33: a place with a line the walk failed to reach is not offered again for this long (ms). */
export const STAND_REFUSED_MS = 120_000;
export const STAND_SAY_MS = 30_000;
/**
 * Track BW4: the mobs with no place with a line already said (once a mob: RC19 said it every 30 s at home for a zombie 21
 * off it never needed to shoot); the oldest is forgotten past this many.
 */
export const NO_STAND_SAID_MAX = 64;
/**
 * Track RF64 (Realm check 60: 73 such lines in 100 min, 71 mobs, most of them in caves 25 or more off with no way to them
 * on foot): a mob with no place with a line is said at info only within this (blocks) and with a way to it on foot; past
 * it, or out of reach on foot, at debug.
 */
export const NO_STAND_INFO_MAX = 20;
/**
 * Track BW3: a mob the bow was shooting that came close is the sword's this long (ms): one hand-over a mob, not a flip
 * each time the map loses the way to it (RC18: a spider on a wall 4.4 off, bow and sword 4 times in 1.5 s).
 */
export const BOW_HANDOVER_MS = 30_000;
/**
 * Track BW3: a lone archer or witch is the bow's this long (ms) after the dodge and the run first asked about it while the
 * bow has no shot yet (its first look: the mob's position and target come in its first ticks).
 */
export const BOW_FIRST_LOOK_MS = 500;
/** Track BW3: a mob not asked about for this long (ms) gets a new first look when it is met again. */
export const BOW_LOOK_GAP_MS = 5_000;

/** Track BW2: a mob the rule wants with a block in the line, and the place a short walk off with a line on it (or none). */
export interface BowStand {
  e: EntityInfo;
  why: BowWhy;
  dist: number;
  /** the place (a block the feet stand in) with a line on it; none within lineStand's walk */
  at?: Vec3 | undefined;
  /** where the bot stands now */
  from?: Vec3 | undefined;
}

export interface BowHost {
  /** `mobBow` on, a bow and an arrow carried, nothing else holds the fight (a kill job, a flight). */
  enabled(): boolean;
  /** the rule's pick (bowTarget), or undefined */
  pick(): BowPick | undefined;
  /** a reason to put the bow away now (a melee mob close by; Track BW2: a mob nearer than `target` hit the bot), checked every tick of a shot */
  stopWhy(target?: EntityInfo): string | undefined;
  /** Track BW2: with no pick, a mob a block keeps out of the line and the place with a line on it (lineStand), if any. */
  stand?(): BowStand | undefined;
  /** Track BW2: walk to that place (no digging, no placing). */
  walk?(to: Vec3, timeoutTicks: number): Promise<{ ok: boolean; reason?: string }>;
  /**
   * Track RF33: the walk to this place failed: stand() offers it no more for STAND_REFUSED_MS (RC33: the same rim cell
   * 2 blocks off, unreachable from a pit, was picked and refused every 10 s).
   */
  standRefused?(to: Vec3, ms: number): void;
  /** Track BW3: with no pick and no blocked mob, a mob the rule wants but a bystander is in the line to (said once in STAND_SAY_MS). */
  inLine?(): BowInLine | undefined;
  /** Track BW4: the shot's options for this pick (a phantom: one miss, out of range once it is no longer one to shoot). */
  options?(pick: BowPick): ShootOptions;
  /** the clock (ms; tests) */
  now?(): number;
  shooter: BowShooter;
  /** the best weapon in the hand again (the sword for the reflex and guard). */
  weapon(): void;
  /** stop a walk the body was on. */
  cancel(): void;
  /** the bow leaves this mob alone for ms. */
  giveUp(id: bigint, ms: number): void;
  arrows(): number;
  log?: Logger;
  metrics?: { inc(name: string): void } | undefined;
}

export class BowProcess extends BaseProcess {
  readonly name = 'bow';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  /** the rule's counts (status, the tests' rows). */
  readonly counts = { episodes: 0, kills: 0, gaveUp: 0, stopped: 0, moves: 0 };
  private ep: { pick: BowPick } | undefined;
  private picked: BowPick | undefined;
  /** Track BW2: the walk to a place with a line under way, or the one wants() chose. */
  private move: { to: Vec3; s: BowStand; from?: Vec3 } | undefined;
  private moving = false;
  /** Track BW2: the walks each mob got lately (STAND_MOVES_MS; cleared when it dies or is given up). */
  private readonly moves = new Map<bigint, { n: number; at: number }>();
  /** Track BW2: the mobs the bot said it has no place with a line on (Track BW4: once a mob, NO_STAND_SAID_MAX kept). */
  private readonly noStandSaid = new Set<bigint>();
  /** Track BW3: when the bot last said a bystander keeps it from shooting a mob (once a STAND_SAY_MS a mob). */
  private readonly inLineSaid = new Map<bigint, number>();
  private readonly h: BowHost;
  private readonly log: Logger;

  constructor(h: BowHost) {
    super();
    this.h = h;
    this.log = h.log ?? silentLogger;
  }

  get priority(): number {
    return BOW_PRIORITY;
  }

  override wants(): boolean {
    if (this.ep || this.moving) return true;
    this.picked = undefined;
    this.move = undefined;
    if (!this.h.enabled()) return false;
    this.picked = this.h.pick();
    if (this.picked) return true;
    // Track BW2: no line from here: a short walk to a place with one (STAND_MOVES a mob), else it is said why
    const s = this.h.stand?.();
    if (!s) {
      // Track BW3: a bystander in the line (an armour stand, a villager, a player): no shot, said (RC18 said nothing)
      const l = this.h.inLine?.();
      if (l && this.now() - (this.inLineSaid.get(l.e.runtimeId) ?? -Infinity) >= STAND_SAY_MS) {
        this.inLineSaid.set(l.e.runtimeId, this.now());
        this.log.info(`bow: ${bareType(l.e.type)} #${l.e.runtimeId} ${l.dist.toFixed(1)} off (${WHY[l.why]}): not shot, ${thingName(l.who)} in the line`);
      }
      return false;
    }
    const id = s.e.runtimeId;
    const what = `${bareType(s.e.type)} #${id} ${s.dist.toFixed(1)} off (${WHY[s.why]})`;
    const now = this.now();
    const m = this.moves.get(id);
    const n = m && now - m.at < STAND_MOVES_MS ? m.n : 0;
    if (!s.at) {
      // nowhere a short walk off: left as before (it may come into the line), said once a mob
      if (!this.noStandSaid.has(id)) {
        this.noStandSaid.add(id);
        if (this.noStandSaid.size > NO_STAND_SAID_MAX) this.noStandSaid.delete(this.noStandSaid.values().next().value!);
        const line = `bow: ${what}: no clear line from here, nor from a place a short walk off`;
        if (s.why === 'out_of_reach' || s.dist > NO_STAND_INFO_MAX) this.log.debug(line);
        else this.log.info(line);
      }
      return false;
    }
    if (n < STAND_MOVES) {
      this.move = { to: s.at, s, ...(s.from ? { from: s.from } : {}) };
      return true;
    }
    this.moves.delete(id);
    this.h.giveUp(id, BOW_GIVE_UP_MS);
    this.counts.gaveUp++;
    this.log.info(`bow: ${what}: still no clear line after ${n} ${n === 1 ? 'walk' : 'walks'}; left alone ${BOW_GIVE_UP_MS / 1000} s`);
    return false;
  }

  /** Track BW2: the mob's shot ended for a block in the line before, within STAND_MOVES_MS (noted now). */
  private blockedAgain(id: bigint): boolean {
    const now = this.now();
    const was = this.blockedAt.get(id);
    this.blockedAt.set(id, now);
    return was !== undefined && now - was < STAND_MOVES_MS;
  }
  private readonly blockedAt = new Map<bigint, number>();

  private now(): number {
    return this.h.now?.() ?? performance.now();
  }

  protected run(t: number): void {
    if (this.moving || (!this.ep && !this.picked && this.move)) return this.walkTo(t);
    const pick = this.ep?.pick ?? this.picked;
    this.picked = undefined;
    if (!pick) {
      this.yieldControl();
      return;
    }
    const resumed = this.ep !== undefined;
    this.ep = { pick };
    this.h.cancel();
    if (!resumed) {
      this.counts.episodes++;
      this.h.metrics?.inc('pve.bow');
      this.log.info(`bow: ${bareType(pick.e.type)} #${pick.e.runtimeId} ${pick.dist.toFixed(1)} off (${pick.phantom ? PHANTOM_WHY[pick.phantom] : WHY[pick.why]}), shooting (${this.h.arrows()} arrows)`);
    }
    void this.h.shooter.shoot(pick.e.runtimeId, { ...this.h.options?.(pick), stop: () => this.h.stopWhy(pick.e) }).then((r) => {
      if (t !== this.token) return;
      this.ended(pick, r);
    });
  }

  /** Track BW2: the walk to a place with a line on the mob; there the rule picks it again (or it is left, said). */
  private walkTo(t: number): void {
    const m = this.move;
    if (!m || !this.h.walk) {
      this.move = undefined;
      this.yieldControl();
      return;
    }
    if (this.moving) return; // resumed: the walk goes on
    const id = m.s.e.runtimeId;
    const now = this.now();
    const was = this.moves.get(id);
    this.moves.set(id, { n: (was && now - was.at < STAND_MOVES_MS ? was.n : 0) + 1, at: now });
    this.moving = true;
    this.counts.moves++;
    this.h.cancel();
    this.h.weapon();
    const walk = Math.max(1, Math.round(Math.hypot(m.to.x - (m.from?.x ?? m.to.x), m.to.z - (m.from?.z ?? m.to.z))));
    this.log.info(`bow: ${bareType(m.s.e.type)} #${id} ${m.s.dist.toFixed(1)} off (${WHY[m.s.why]}): no clear line from here; stepping to ${Math.floor(m.to.x)} ${Math.floor(m.to.y)} ${Math.floor(m.to.z)}${m.from ? ` (${walk} ${walk === 1 ? 'block' : 'blocks'})` : ''} for one`);
    void this.h.walk(m.to, STAND_WALK_TICKS).then((r) => {
      if (t !== this.token) return;
      this.moving = false;
      this.move = undefined;
      if (!r.ok) {
        this.h.standRefused?.(m.to, STAND_REFUSED_MS);
        // Track PF2: a place no short way reaches is answered in a few ticks (the walk's near bound): the next place
        // with a line is tried while the mob has walks left (STAND_MOVES; this one counted), the place not again
        // (STAND_REFUSED_MS). A walk that ran its time (or was cut) gives the mob up as before.
        const quick = r.reason === 'unreachable' || r.reason === 'blacklisted';
        if (quick && (this.moves.get(id)?.n ?? STAND_MOVES) < STAND_MOVES) {
          this.log.info(`bow: ${bareType(m.s.e.type)} #${id}: no short way to ${Math.floor(m.to.x)} ${Math.floor(m.to.y)} ${Math.floor(m.to.z)} (${r.reason}); another place next`);
          this.yieldControl();
          return;
        }
        this.moves.delete(id);
        this.h.giveUp(id, BOW_GIVE_UP_MS);
        this.counts.gaveUp++;
        this.log.info(`bow: ${bareType(m.s.e.type)} #${id}: the walk to a place with a line failed (${r.reason ?? 'no way'}); left alone ${BOW_GIVE_UP_MS / 1000} s`);
      }
      this.yieldControl();
    });
  }

  /** Track BW2: a walk to a place with a line ends when the sword's turn comes (a melee mob close, a nearer mob hit the bot). */
  tick(): void {
    if (!this.moving || !this.move) return;
    const why = this.h.stopWhy(this.move.s.e);
    if (!why) return;
    this.log.info(`bow: the walk for a line stopped (${why})`);
    this.h.cancel();
    this.moving = false;
    this.move = undefined;
    this.token++;
    this.yieldControl();
  }

  private ended(pick: BowPick, r: ShootResult): void {
    const what = `${bareType(pick.e.type)} #${pick.e.runtimeId}`;
    if (r.end === 'dead') {
      this.counts.kills++;
      this.moves.delete(pick.e.runtimeId);
      this.blockedAt.delete(pick.e.runtimeId);
      this.noStandSaid.delete(pick.e.runtimeId);
      this.inLineSaid.delete(pick.e.runtimeId);
    } else if (r.end === 'cancelled') this.counts.stopped++;
    else if (r.end === 'no_line' && r.blocked && this.h.stand && !this.blockedAgain(pick.e.runtimeId)) {
      // Track BW2: a block came into the line (the mob knocked back from a pillar's edge): the next pick or a walk to a
      // place with a line decides (stand), no give-up yet (the second such end within STAND_MOVES_MS: given up)
    } else if (r.end !== 'gone') {
      this.counts.gaveUp++;
      this.moves.delete(pick.e.runtimeId);
      this.h.giveUp(pick.e.runtimeId, r.end === 'misses' ? BOW_MISS_GIVE_UP_MS : BOW_GIVE_UP_MS);
    }
    // (Track BW4: a shot still in flight is said: a phantom's dive into reach ends the episode as the arrow flies)
    this.log.info(`bow: ${what} ${END[r.end]}${r.why ? ` (${r.why})` : ''}: ${r.shots} ${r.shots === 1 ? 'shot' : 'shots'}, ${r.hits} ${r.hits === 1 ? 'hit' : 'hits'}${r.flying ? `, ${r.flying} in flight` : ''}`);
    this.ep = undefined;
    this.h.weapon();
    this.yieldControl();
  }

  protected halt(): void {
    // pre-empted (the flee, the in-place defence) or stopped: the draw ends with the weapon back in the hand
    if (this.h.shooter.busy) this.h.shooter.cancel();
    if (this.moving) {
      this.h.cancel();
      this.moving = false;
      this.move = undefined;
    }
    this.h.weapon();
  }

  protected override reset(): void {
    this.ep = undefined;
    this.moving = false;
    this.move = undefined;
  }

  behaviour(): string {
    const ep = this.ep;
    return ep ? `shooting ${bareType(ep.pick.e.type)}` : this.moving && this.move ? `walking for a line on ${bareType(this.move.s.e.type)}` : 'bow ready';
  }

  status(): ProcessStatus {
    return { line: this.ep || this.moving ? `bow: ${this.behaviour()}` : `bow ${this.h.enabled() ? 'ready' : 'off'}` };
  }
}

const WHY: Record<BowPick['why'], string> = {
  archer: 'an archer out of reach',
  witch: 'a witch out of reach',
  flyer: 'a flying mob',
  creeper: 'a creeper before it closes in',
  out_of_reach: 'no way to it on foot',
  no_blade: 'no sword or axe carried',
};

/** Track BW4: a phantom's reason in the start line (phantomShot). */
const PHANTOM_WHY: Record<NonNullable<BowPick['phantom']>, string> = {
  dive: 'a phantom diving at me',
  kill: 'a phantom near and hurt',
};

const END: Record<ShootResult['end'], string> = {
  dead: 'dead',
  gone: 'gone',
  no_bow: 'not shot: no bow to hold',
  no_arrows: 'not shot: no arrows left',
  out_of_range: 'out of range',
  no_line: 'no clear line',
  misses: 'missed',
  timeout: 'not dead in time',
  cancelled: 'left to the sword',
};
