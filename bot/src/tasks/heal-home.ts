// `healHome`, a PvE rule, on; docs/dev/pve.md "Healing at home after a flee", decision 0139: a flee at low health ends
// at home or in the shelter, never out in the open.
//
// On the Realm the bot fled at night from 13.5 to 1.0 health: each flight on foot or by elytra ran it to "safe ground"
// in another direction, and between flights the job or the chore took the body on where it stood. The rule
// `backHome` walks home only after a flight that began within 48 of home with no blade, and only with nothing else
// running. The rule here: once a flee has begun (on foot or by elytra), while the health is under the flee's recovery
// mark (fleeHealth + FLEE_RECOVER) the body goes to the nearer of the shelter and home within HEAL_FAR and holds there
// until the health is back over the mark or HEAL_HOLD_MS have passed. It ranks just over the user commands
// (PRIORITY.user + 1): a job or a chore waits, a flee or a guard fight pre-empts it, the food stock (PRIORITY.user + 2)
// may refill from the chests at home while it holds. A command the owner gives after the flee disarms it. The walk
// starts only when backHomeBlock (pve.ts) is clear (no melee hostile near, no archer near, none near home or the way);
// until then the body stands where it is (the flee did the running). It never flies and digs nothing it would not dig
// on a walk home.
import { silentLogger, type Logger } from '../log.ts';
import type { Vec3 } from '../world/types.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './process/manager.ts';

import { plural } from '../chat/style.ts';
/** Home or the shelter farther than this (blocks, level): no walk (the bot guards itself where it is, as before). */
export const HEAL_FAR = 400;
/** Within this of the place (blocks, level) the bot is there. */
export const HEAL_AT = 2.5;
/** Armed this long after the last flee at most (ms). */
export const HEAL_ARM_MS = 10 * 60_000;
/** At the place the body holds at most this long for the health to come back (ms). */
export const HEAL_HOLD_MS = 3 * 60_000;
/** A walk that failed: the next one after this (ms). */
export const HEAL_RETRY_MS = 15_000;
/** The walk's time-out (ticks: 5 minutes). */
export const HEAL_WALK_TICKS = 6000;
/** User processes the rule never takes the body from (the owner's own: a follow, a come, a flight, a portal trip). */
export const HEAL_YIELDS: readonly string[] = ['follow', 'come', 'fly', 'flight', 'portal'];

/** What the rule reads (the PvE controller fills it). */
export interface HealView {
  me: Vec3;
  health: number;
  /** The health the flee recovers to (fleeHealth + FLEE_RECOVER). */
  mark: number;
  shelter: Vec3 | undefined;
  home: Vec3 | undefined;
}

/** The place to heal at: the nearer of the shelter and home within HEAL_FAR, or undefined. */
export function healDest(v: Pick<HealView, 'me' | 'shelter' | 'home'>): { to: Vec3; kind: 'shelter' | 'home'; d: number } | undefined {
  let best: { to: Vec3; kind: 'shelter' | 'home'; d: number } | undefined;
  for (const [kind, p] of [['shelter', v.shelter], ['home', v.home]] as const) {
    if (!p) continue;
    const d = Math.hypot(p.x + 0.5 - v.me.x, p.z + 0.5 - v.me.z);
    if (d > HEAL_FAR) continue;
    if (!best || d < best.d) best = { to: p, kind, d };
  }
  return best;
}

/** At the place: within HEAL_AT level and 2 high. */
export function atDest(me: Vec3, to: Vec3): boolean {
  return Math.hypot(to.x + 0.5 - me.x, to.z + 0.5 - me.z) <= HEAL_AT && Math.abs(to.y - me.y) < 2;
}

export interface HealHost {
  /** The rule (`healHome`). */
  on(): boolean;
  /** undefined: not now (inactive, not spawned, dead). */
  view(): HealView | undefined;
  /** Why the walk may not start now (backHomeBlock), or undefined. */
  blocked(me: Vec3, to: Vec3): string | undefined;
  /** The elytra flee has the body, or the flight on foot runs: not now. */
  fleeing(): boolean;
  /** The user processes now (a new one after arming is the owner's, and so is a follow, a come or a flight: it disarms). */
  userIds(): readonly { name: string }[];
  goto(p: Vec3, timeoutTicks: number): Promise<{ ok: boolean; reason?: string }>;
  cancel(): void;
  log?: Logger;
  now?: () => number;
}

export class HealHomeProcess extends BaseProcess {
  readonly name = 'heal';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  /** Armed by a flee (when), with the user processes then. */
  armed: { at: number; users: Set<{ name: string }> } | undefined;
  private ep: { to: Vec3; kind: string; phase: 'walk' | 'wait' | 'hold'; at: number; walking: boolean } | undefined;
  private nextWalk = 0;
  private said = '';
  /** Status and tests. */
  readonly stats = { armed: 0, walks: 0, reached: 0, healed: 0, timedOut: 0, disarmed: 0 };
  private readonly h: HealHost;
  private readonly log: Logger;
  private readonly now: () => number;

  constructor(h: HealHost) {
    super();
    this.h = h;
    this.log = h.log ?? silentLogger;
    this.now = h.now ?? (() => performance.now());
  }

  get priority(): number {
    return PRIORITY.user + 1;
  }

  /** A flee began (on foot or by elytra): arm the rule. */
  arm(): void {
    if (!this.h.on()) return;
    if (!this.armed) this.stats.armed++;
    this.armed = { at: this.now(), users: new Set(this.armed?.users ?? this.h.userIds()) };
  }

  private disarm(why: string): void {
    if (!this.armed) return;
    this.armed = undefined;
    this.ep = undefined;
    this.stats.disarmed++;
    this.log.info(`heal: ${why}`);
  }

  override wants(): boolean {
    const a = this.armed;
    if (!a) return false;
    if (!this.h.on()) {
      this.disarm('the rule is off');
      return false;
    }
    const now = this.now();
    // (a hold has its own limit, HEAL_HOLD_MS; a walk that never got there or a wait that never cleared end here)
    if (this.ep?.phase !== 'hold' && now - a.at > HEAL_ARM_MS) {
      this.disarm(`${HEAL_ARM_MS / 60_000} min since the flee`);
      return false;
    }
    const users = this.h.userIds();
    if (users.some((u) => !a.users.has(u))) {
      this.disarm('a command came after the flee');
      return false;
    }
    const owners = users.find((u) => HEAL_YIELDS.includes(u.name));
    if (owners) {
      this.disarm(`the ${owners.name} goes on (the owner's)`);
      return false;
    }
    if (this.h.fleeing()) return false;
    const v = this.h.view();
    if (!v || v.health <= 0) return false;
    if (v.health >= v.mark) {
      if (this.ep?.phase === 'hold') this.stats.healed++;
      this.disarm(`health ${v.health.toFixed(1)} back over ${v.mark}${this.ep ? ` at ${this.ep.kind}` : ''}`);
      return false;
    }
    const dest = healDest(v);
    if (!dest) {
      this.disarm(`no shelter or home within ${HEAL_FAR}`);
      return false;
    }
    if (this.ep?.phase === 'hold' && now - this.ep.at > HEAL_HOLD_MS) {
      this.stats.timedOut++;
      this.disarm(`held ${HEAL_HOLD_MS / 60_000} min at ${this.ep.kind} at health ${v.health.toFixed(1)}`);
      return false;
    }
    if (this.controlled && this.ep) this.step(this.token);
    return true;
  }

  protected run(t: number): void {
    const v = this.h.view();
    const dest = v ? healDest(v) : undefined;
    if (!v || !dest) {
      this.yieldControl();
      return;
    }
    const same = this.ep?.to.x === dest.to.x && this.ep.to.y === dest.to.y && this.ep.to.z === dest.to.z;
    if (!this.ep || !same) {
      this.ep = { to: dest.to, kind: dest.kind, phase: atDest(v.me, dest.to) ? 'hold' : 'walk', at: this.now(), walking: false };
      this.log.info(`heal: health ${v.health.toFixed(1)} < ${v.mark} after a flee: ${this.ep.phase === 'hold' ? `holding at ${dest.kind}` : `to ${dest.kind} ${dest.to.x} ${dest.to.y} ${dest.to.z} (${plural(Math.round(dest.d), 'block')}) to heal`}`);
    }
    this.step(t);
  }

  /** One look: walk when the way is clear, else stand; at the place, hold. Called on run and on every arbitration while it has control. */
  private step(t: number): void {
    const ep = this.ep;
    if (!ep || t !== this.token) return;
    const v = this.h.view();
    if (!v) return;
    // at the other place (the flee's walk took the body to the shelter, the heal was going home): it holds there
    if (ep.phase !== 'hold' && !atDest(v.me, ep.to)) {
      for (const [kind, p] of [['shelter', v.shelter], ['home', v.home]] as const) {
        if (!p || !atDest(v.me, p)) continue;
        if (ep.walking) this.h.cancel();
        ep.walking = false;
        ep.to = p;
        ep.kind = kind;
        break;
      }
    }
    if (atDest(v.me, ep.to)) {
      if (ep.phase !== 'hold') {
        ep.phase = 'hold';
        ep.at = this.now();
        this.stats.reached++;
        this.log.info(`heal: at ${ep.kind}: holding until health ${v.mark} (now ${v.health.toFixed(1)}), ${HEAL_HOLD_MS / 60_000} min at most`);
      }
    } else if (!ep.walking && this.now() >= this.nextWalk) {
      const why = this.h.blocked(v.me, ep.to);
      if (why) {
        if (why !== this.said) this.log.info(`heal: standing: ${why}`);
        this.said = why;
        ep.phase = 'wait';
      } else {
        this.said = '';
        ep.phase = 'walk';
        ep.walking = true;
        this.stats.walks++;
        void this.h.goto(ep.to, HEAL_WALK_TICKS).then(
          (r) => {
            ep.walking = false;
            if (t !== this.token || this.ep !== ep) return;
            if (!r.ok) {
              this.nextWalk = this.now() + HEAL_RETRY_MS;
              this.log.info(`heal: walk to ${ep.kind}: ${r.reason ?? 'failed'}; standing`);
            }
          },
          () => {
            ep.walking = false;
            this.nextWalk = this.now() + HEAL_RETRY_MS;
          },
        );
      }
    }
  }

  protected halt(): void {
    if (this.ep?.walking) this.h.cancel();
    if (this.ep) this.ep.walking = false;
  }

  protected override reset(): void {
    this.armed = undefined;
    this.ep = undefined;
  }

  status(): ProcessStatus {
    const ep = this.ep;
    return { line: ep ? `heal: ${ep.phase === 'hold' ? `holding at ${ep.kind}` : ep.phase === 'wait' ? `waiting to walk to ${ep.kind}` : `to ${ep.kind}`}` : 'heal: armed' };
  }
}
