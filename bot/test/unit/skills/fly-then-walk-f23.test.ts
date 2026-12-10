// Track F23 (the Realm, 2026-12-07): a 57-block `!goto home` chose fly-then-walk (`flying 47 blocks to 55 blocks from
// home, then walking`), the flight came down off its landing after 14 ticks with 0 rockets, the walk took 20 s, and the
// failed flight left an away note `job fly failed` while the trip went on fine.
//   - the price of fly-then-walk: the walk it saves against the flight and the walk after its landing
//     (skills/fly/landprice.ts flyThenWalkWorth; docs/dev/flight.md "Fly, then walk: only for the walk it saves")
//   - a trip's flight that ends where the trip walks on is one step of the trip: failed, `onward`, no note
//     (tasks/process/fly.ts flyResult, events/jobs.ts, health/panel/notes.ts, events/timeline.ts)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { buildTimeline } from '../../../src/events/timeline.ts';
import { noteFor } from '../../../src/health/panel/notes.ts';
import { FLY_LAND_SHARE_MAX, FLY_SAVE_MIN_S, flyThenWalkWorth, PATH_MIN_S_PER_BLOCK } from '../../../src/skills/fly/landprice.ts';
import { flightSeconds } from '../../../src/skills/fly/plan.ts';
import { flyResult, walksOnAfter } from '../../../src/tasks/process/fly.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { JobResult } from '../../../src/tasks/process/result.ts';

describe('fly-then-walk is priced by the walk it saves', () => {
  it('the Realm trip: 17.5 s of walk the whole way against a 10 s flight and 13.3 s of walk after it: walked', () => {
    // the log: the landing 55 blocks of walk (13.3 s by its path), the flight 47 blocks; the walk itself 76 blocks in 17.5 s
    const a = flyThenWalkWorth({ walkAllS: 17.5, walkAllBy: 'path', flyS: flightSeconds(47), landWalkS: 13.3 });
    expect(flightSeconds(47)).toBe(10);
    expect(a.fly).toBe(false);
    expect(a.saveS).toBeCloseTo(-5.8, 1);
    expect(a.why).toBe('no time');
    expect(a.line).toMatch(/saves -5\.8 s .* walking$/);
    // the straight line's lower bound (56 blocks) proves nothing here, so the walk is probed
    expect(flyThenWalkWorth({ walkAllS: 56 * PATH_MIN_S_PER_BLOCK, walkAllBy: 'line', flyS: 10, landWalkS: 13.3 }).fly).toBe(false);
  });

  it('a long trip whose landing is a short walk from the goal flies (proven by the straight line alone)', () => {
    const a = flyThenWalkWorth({ walkAllS: 600 * PATH_MIN_S_PER_BLOCK, walkAllBy: 'line', flyS: flightSeconds(590), landWalkS: 6 });
    expect(a.fly).toBe(true);
    expect(a.why).toBeUndefined();
  });

  it('under FLY_SAVE_MIN_S saved: walked, saying how little', () => {
    const a = flyThenWalkWorth({ walkAllS: 30, walkAllBy: 'path', flyS: 12, landWalkS: 12 });
    expect(a.saveS).toBeCloseTo(6, 6);
    expect(a.fly).toBe(false);
    expect(a.why).toBe('only 6 s');
    expect(FLY_SAVE_MIN_S).toBe(10);
  });

  it('the walk after the landing more than half the whole walk: walked, even when it saves time', () => {
    const a = flyThenWalkWorth({ walkAllS: 100, walkAllBy: 'path', flyS: 12, landWalkS: 55 });
    expect(a.saveS).toBeGreaterThan(FLY_SAVE_MIN_S);
    expect(a.fly).toBe(false);
    expect(a.why).toBe('most of the walk');
    expect(FLY_LAND_SHARE_MAX).toBe(0.5);
    expect(flyThenWalkWorth({ walkAllS: 100, walkAllBy: 'path', flyS: 12, landWalkS: 50 }).fly).toBe(true);
  });

  it('no walk found the whole way: the flight goes', () => {
    const a = flyThenWalkWorth({ walkAllS: Infinity, walkAllBy: 'none', flyS: 10, landWalkS: 13 });
    expect(a.fly).toBe(true);
    expect(a.line).toMatch(/walking the whole way no walk found/);
  });
});

describe("a trip's flight that ends where the trip walks on is one step of it", () => {
  it('flyResult: a leg that came down short is failed, a step, onward; anything else as before', () => {
    expect(flyResult({ ok: false, reason: 'landed_off' }, true)).toEqual({ state: 'failed', why: 'landed off; the trip walked on', step: true, onward: true });
    for (const reason of ['roof', 'no_landing', 'no_glide', 'fly: no open sky over the start', 'fly: health 6 under 8']) {
      expect(walksOnAfter(reason), reason).toBe(true);
      expect(flyResult({ ok: false, reason }, true).onward, reason).toBe(true);
    }
    // not a leg (`!fly` from the corridor, the flee): as before
    expect(flyResult({ ok: false, reason: 'landed_off' }, false)).toEqual({ state: 'failed', why: 'landed off' });
    // the worn elytra is said to the owner by the trip (`landed (the elytra is worn) ...; walking the rest`), and the trip
    // walks on: a step of it too since Track FR8 (F3: it left `away: note job fly failed` and `goto: failed: elytra worn`)
    expect(walksOnAfter('elytra_worn')).toBe(false);
    expect(flyResult({ ok: false, reason: 'elytra_worn' }, true).onward).toBe(true);
    expect(flyResult({ ok: true }, true)).toEqual({ state: 'done' });
    expect(flyResult({ ok: false, reason: 'interrupted' }, true)).toEqual({ state: 'cancelled', why: 'interrupted' });
  });

  describe('its job event makes no note and counts with its trip', () => {
    let seen: BotEvent[];
    beforeEach(() => {
      events.reset();
      events.strict = true;
      seen = [];
      events.subscribe((e) => seen.push(e));
    });
    afterEach(() => {
      events.reset();
    });

    class Step extends BaseProcess {
      readonly kind = 'user' as const;
      readonly name: string;
      readonly outcome: Promise<JobResult>;
      private out!: (r: JobResult) => void;
      constructor(name: string) {
        super();
        this.name = name;
        this.outcome = new Promise((r) => {
          this.out = r;
        });
      }
      get priority(): number {
        return PRIORITY.user;
      }
      protected run(): void {}
      protected halt(): void {}
      end(r: JobResult): void {
        this.finish();
        this.out(r);
      }
      status(): ProcessStatus {
        return { line: `${this.name} line` };
      }
    }
    const flush = () => new Promise((r) => setTimeout(r, 0));

    it('the Realm trip: fly ends landed_off (a leg), then the goto walks home: one note-free failure and one done', async () => {
      const m = new ProcessManager();
      const fly = m.add(new Step('fly'));
      fly.end(flyResult({ ok: false, reason: 'landed_off' }, true));
      await flush();
      const walk = m.add(new Step('goto'));
      walk.end({ state: 'done' });
      await flush();
      const failed = seen.find((e) => e.kind === 'job.failed')!;
      expect(failed.data).toMatchObject({ job: 'fly', reason: 'landed off; the trip walked on', kind: 'user', onward: true });
      expect(noteFor(failed)).toBeUndefined();
      const tl = buildTimeline(seen, { since: 0, now: Date.now() + 1 });
      expect(tl.counts.jobs).toMatchObject({ done: 1, failed: 0 });
    });

    it('the same flight ended where nothing walks on (not a leg): its note as before', async () => {
      const m = new ProcessManager();
      const fly = m.add(new Step('fly'));
      fly.end(flyResult({ ok: false, reason: 'landed_off' }, false));
      await flush();
      const failed = seen.find((e) => e.kind === 'job.failed')!;
      expect((failed.data as { onward?: boolean }).onward).toBeUndefined();
      expect(noteFor(failed)?.title).toBe('job fly failed');
      expect(buildTimeline(seen, { since: 0, now: Date.now() + 1 }).counts.jobs.failed).toBe(1);
    });
  });
});
