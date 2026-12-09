// A walk the server holds in place (docs/dev/pathfinding.md "A walk the server holds in place").
//
// The server corrects the predicted body when its own simulation put it elsewhere. A goto whose body the server puts
// back at one spot again and again makes no step towards its goal however often it plans: on the Realm (2026-12-03)
// a model with air where the server had a fallen gravel kept one goto re-planning for 6 000 ticks and the callers'
// loops sent 400 more gotos from the same spot over 68 minutes. Two bounds, both counted against no progress, never a
// clock a long honest walk could hit:
//   1. in a goto (HeldRun): HELD_CORRECTIONS corrections in a row at about one spot (each within HELD_GAP_TICKS of the
//      one before, within HELD_NEAR_XZ / HELD_NEAR_Y of the run's first; none counted while a dig or a placement runs)
//      end the goto `corrected` (the server kept moving the bot back) with where and how often in its note: the server
//      never let the body leave that spot, whatever the prediction walked between two corrections;
//   2. across gotos (HeldSpots): HELD_GOTOS gotos in a row that ended held from one spot (`corrected`, or `no standable
//      node` there), each ending under HELD_MOVE blocks from where it started: the next goto from that spot ends at
//      once with the same reason and a note that says so, until HELD_RETRY_TICKS after the last real try (then one
//      real try), a block within HELD_BLOCK_NEAR of the spot changes, the blocks round the body were asked again and
//      changed (world/repair.ts), a goto from there arrives, or the body is moved away.
import type { SkillResult } from '../types.ts';
import type { Vec3 } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';

export const HELD_CORRECTIONS = 20;
export const HELD_GAP_TICKS = 60;
export const HELD_NEAR_XZ = 1;
export const HELD_NEAR_Y = 1.5;
export const HELD_GOTOS = 3;
export const HELD_RETRY_TICKS = 1200;
export const HELD_MOVE = 2;
export const HELD_BLOCK_NEAR = 4;

/** within HELD_NEAR_XZ horizontally and HELD_NEAR_Y vertically. */
export function nearSpot(a: Vec3, b: Vec3): boolean {
  return Math.hypot(a.x - b.x, a.z - b.z) <= HELD_NEAR_XZ && Math.abs(a.y - b.y) <= HELD_NEAR_Y;
}

export function spotWords(p: Vec3): string {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}

/** The corrections of one goto at about one spot. */
export class HeldRun {
  pos: Vec3 | undefined;
  n = 0;
  /** goto ticks of the run's first and last correction. */
  since = 0;
  last = 0;

  note(server: Vec3, t: number): void {
    if (this.pos && t - this.last <= HELD_GAP_TICKS && nearSpot(this.pos, server)) {
      this.n++;
      this.last = t;
      return;
    }
    this.pos = { ...server };
    this.n = 1;
    this.since = t;
    this.last = t;
  }

  reset(): void {
    this.pos = undefined;
    this.n = 0;
  }

  /**
   * the goto ends: HELD_CORRECTIONS in a row. The server's own positions are the progress here: a run is a server that
   * kept the body within one spot (what the prediction walked between two corrections was undone by the next).
   */
  held(): boolean {
    return this.pos !== undefined && this.n >= HELD_CORRECTIONS;
  }

  words(t: number): string {
    return `the server held me at ${spotWords(this.pos ?? { x: 0, y: 0, z: 0 })}: ${plural(this.n, 'correction')} in a row over ${((t - this.since) / 20).toFixed(0)} s with no step forward`;
  }
}

interface Spot {
  pos: Vec3;
  /** gotos in a row that ended held from here. */
  n: number;
  /** navigator ticks of the first and of the last real try. */
  first: number;
  last: number;
  reason: string;
  why: string;
  /** gotos refused since the last real try (the first one is logged, the rest quietly). */
  refusals: number;
}

/** Gotos that ended held from one spot, across gotos. */
export class HeldSpots {
  private spot: Spot | undefined;
  /** gotos refused at once. */
  refused = 0;

  get current(): Readonly<Spot> | undefined {
    return this.spot;
  }

  /**
   * a goto ended: `start` where its body stood at its first tick, `moved` how far from there it ended, `held` whether
   * it ended held (`corrected`, or no standable node where it stood), `why` its reason in words.
   */
  ended(start: Vec3, moved: number, r: SkillResult, held: boolean, why: string, clock: number): void {
    if (r.ok || moved >= HELD_MOVE) {
      this.spot = undefined;
      return;
    }
    if (!held) return;
    const s = this.spot;
    if (s && nearSpot(s.pos, start)) {
      s.n++;
      s.last = clock;
      s.reason = r.reason;
      s.why = why;
      s.refusals = 0;
      return;
    }
    this.spot = { pos: { ...start }, n: 1, first: clock, last: clock, reason: r.reason, why, refusals: 0 };
  }

  /** the goto starting with the body at `pos` ends at once: its result; undefined: it runs (a real try is counted as one). */
  refuse(pos: Vec3, clock: number): SkillResult | undefined {
    const s = this.spot;
    if (!s) return undefined;
    if (!nearSpot(s.pos, pos)) {
      this.spot = undefined; // moved away
      return undefined;
    }
    if (s.n < HELD_GOTOS || clock - s.last >= HELD_RETRY_TICKS) return undefined;
    this.refused++;
    s.refusals++;
    const left = Math.ceil((HELD_RETRY_TICKS - (clock - s.last)) / 20);
    return {
      ok: false,
      reason: s.reason,
      note: `every walk from ${spotWords(s.pos)} has failed the same way: ${s.n} in a row over ${Math.round((s.last - s.first) / 20)} s (${s.why}); the next real try in ${left} s, or at once when a block near me changes`,
    };
  }

  /** a block changed at `p`: a spot near it may be walked from again. */
  blockChanged(p: Vec3): void {
    const s = this.spot;
    if (s && Math.abs(p.x - s.pos.x) <= HELD_BLOCK_NEAR && Math.abs(p.y - s.pos.y) <= HELD_BLOCK_NEAR && Math.abs(p.z - s.pos.z) <= HELD_BLOCK_NEAR) this.spot = undefined;
  }

  clear(): void {
    this.spot = undefined;
  }
}
