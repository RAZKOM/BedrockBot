// `mobBow` (decision 0172, docs/dev/pve.md "The bow"): the bow's turn in a fight. Just over guard's priority, under the
// in-place defence, the night shelter and the flee: while the rule (skills/combat/bow.ts bowTarget) picks a mob, the
// bot stands and shoots it; a melee mob that comes close ends the episode and the sword (guard, the reflex) has it.
import { silentLogger, type Logger } from '../log.ts';
import { bareType } from '../skills/combat/hostiles.ts';
import type { BowPick, BowShooter, ShootResult } from '../skills/combat/bow.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './process/manager.ts';

/** guard's priority and a little: a bow pick wins over a chase, the in-place defence (85) and the flee over it. */
export const BOW_PRIORITY = PRIORITY.guard + 5;
/** a mob the bow gave up on (no line, out of range, no shot in time) is left to the sword this long (ms). */
export const BOW_GIVE_UP_MS = 10_000;

export interface BowHost {
  /** `mobBow` on, a bow and an arrow carried, nothing else holds the fight (a kill job, a flight). */
  enabled(): boolean;
  /** the rule's pick (bowTarget), or undefined */
  pick(): BowPick | undefined;
  /** a reason to put the bow away now (a melee mob close by), checked every tick of a shot */
  stopWhy(): string | undefined;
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
  readonly counts = { episodes: 0, kills: 0, gaveUp: 0, stopped: 0 };
  private ep: { pick: BowPick } | undefined;
  private picked: BowPick | undefined;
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
    if (this.ep) return true;
    this.picked = undefined;
    if (!this.h.enabled()) return false;
    this.picked = this.h.pick();
    return this.picked !== undefined;
  }

  protected run(t: number): void {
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
      this.log.info(`bow: ${bareType(pick.e.type)} #${pick.e.runtimeId} ${pick.dist.toFixed(1)} off (${WHY[pick.why]}), shooting (${this.h.arrows()} arrows)`);
    }
    void this.h.shooter.shoot(pick.e.runtimeId, { stop: () => this.h.stopWhy() }).then((r) => {
      if (t !== this.token) return;
      this.ended(pick, r);
    });
  }

  private ended(pick: BowPick, r: ShootResult): void {
    const what = `${bareType(pick.e.type)} #${pick.e.runtimeId}`;
    if (r.end === 'dead') this.counts.kills++;
    else if (r.end === 'cancelled') this.counts.stopped++;
    else if (r.end !== 'gone') {
      this.counts.gaveUp++;
      this.h.giveUp(pick.e.runtimeId, BOW_GIVE_UP_MS);
    }
    this.log.info(`bow: ${what} ${END[r.end]}${r.why ? ` (${r.why})` : ''}: ${r.shots} ${r.shots === 1 ? 'shot' : 'shots'}, ${r.hits} ${r.hits === 1 ? 'hit' : 'hits'}`);
    this.ep = undefined;
    this.h.weapon();
    this.yieldControl();
  }

  protected halt(): void {
    // pre-empted (the flee, the in-place defence) or stopped: the draw ends with the weapon back in the hand
    if (this.h.shooter.busy) this.h.shooter.cancel();
    this.h.weapon();
  }

  protected override reset(): void {
    this.ep = undefined;
  }

  behaviour(): string {
    const ep = this.ep;
    return ep ? `shooting ${bareType(ep.pick.e.type)}` : 'bow ready';
  }

  status(): ProcessStatus {
    return { line: this.ep ? `bow: ${this.behaviour()}` : `bow ${this.h.enabled() ? 'ready' : 'off'}` };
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

const END: Record<ShootResult['end'], string> = {
  dead: 'dead',
  gone: 'gone',
  no_bow: 'not shot: no bow to hold',
  no_arrows: 'not shot: no arrows left',
  out_of_range: 'out of range',
  no_line: 'no clear line',
  timeout: 'not dead in time',
  cancelled: 'left to the sword',
};
