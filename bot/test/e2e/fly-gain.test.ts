// e2e (tag @bds), Track F23, docs/dev/flight.md "Fly, then walk: only for the walk it saves": a short `!goto` whose
// goal lies under a wide roof. The nearest landing is the roof's edge, about 22 blocks of walk from the goal, so a
// flight from 57 blocks out saves nothing against the walk the whole way (the Realm, 2026-12-07: a 57-block `!goto home`
// flew 47 blocks to land 55 blocks of walk from home). With flyMin 50 the trip used to fly, then walk; now it walks, and
// says why once. Each run measures the time from `!goto` to `arrived at`.
// Track F24 (docs/dev/flight.md "Fly, then walk: the flight's own price"), three more cases. Each has a goal under a roof
// 12 blocks each way, the start 80 blocks out and a bedrock wall 5 high half way across the straight line (the walk goes
// round its end: about 116 blocks), so the landing (about 67 blocks out, past the climb's handover) is 12 blocks of walk
// from the goal. The decided trip (autoFly on) is timed against the walk alone (autoFly off):
//   open   the roof 3 over the floor, `flyWayDown` off (its default): the flight comes down along the ground and is
//          faster than the walk; it must still fly
//   realm  shaped like the Realm's trips home of round 5: the roof 10 over the floor and `flyWayDown` on (as live). The
//          decided trips must be no slower than the walk alone, whichever they take (on this flat server the flight
//          came in at 25 to 35 over the floor and took 13.2 to 16.1 s against 22 s walked: it flies; the Realm's slow way down
//          over trees and roofs is in the unit cases, test/unit/skills/fly-then-walk-f24.test.ts)
//   long   the open goal from 330 blocks out: the flight still goes (proven by the straight line alone)
// FLY_GAIN_BEFORE=1 marks the run as the base source's (the rows say `before`; the expectations of a flight then; the
// `f23` case's `before` is the source before Track F23). Env: FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts; F23 and F24
// ran on bds-act: 19158), FLY_GAIN_RUNS (default 3), FLY_GAIN_CASES (default `f23,open,realm,long`), FLY_GAIN_OUT a JSONL
// of the rows; FLY_ROCKETS=crafted (fly-truth.ts) flies the Realm's crafted rockets (F24 ran with it).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { E2E, FEET_Y, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, truthLoaded, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.FLY_GAIN_BEFORE === '1';
const RUNS = Number(process.env.FLY_GAIN_RUNS ?? 3);
const OUT = process.env.FLY_GAIN_OUT;
const CASES = (process.env.FLY_GAIN_CASES ?? 'f23,open,realm,long').split(',').map((s) => s.trim());
/** The roof's half width round the goal (blocks): the nearest landing is this far from it. */
const ROOF = 22;
/** F24 open and realm: the roof's half width, the start's distance, the wall's distance from the start and its half length. */
const REALM = { roof: 12, start: 80, wall: 40, half: 41 } as const;
/** F24 long: the start's distance (north of the goal, inside this run's own cell of the grid). */
const LONG = 330;
/** F24 realm: how much slower than the walk alone the decided trips may be on the mean (s). */
const FASTER_SLACK = 1.5;

function note(row: Record<string, unknown>): void {
  console.log(JSON.stringify(row));
  if (OUT) appendFileSync(OUT, `${JSON.stringify(row)}\n`);
}

const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;

describe.skipIf(!E2E)('@bds fly: fly-then-walk only for the walk it saves (Tracks F23, F24)', () => {
  const area = privateArea();
  let bot: FlyBot | undefined;
  const goal: Vec3 = { x: area.x + 40, y: F, z: area.z + 40 };
  /** F24: the open site's goal (and the long trip's), and the realm site's. */
  const rg: Vec3 = { x: area.x + 300, y: F, z: area.z + 40 };
  const rh: Vec3 = { x: area.x + 600, y: F, z: area.z + 300 };

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('Gain');
    bot.settings.set('flyMin', 50);
    bot.settings.set('autoFly', true);
    if (CASES.includes('f23')) {
      // the roof: one layer of stone 3 over the floor, ROOF blocks each way round the goal
      await teleport(bot, { x: goal.x + 0.5, y: F + 6, z: goal.z + 0.5 });
      await truthLoaded(bot.truth, 'fill', [goal.x - 30, F, goal.z - 30, goal.x + 30, F + 5, goal.z + 30, 'air']); // (a fill takes 32 768 blocks at most)
      await truthLoaded(bot.truth, 'fill', [goal.x - ROOF, F + 3, goal.z - ROOF, goal.x + ROOF, F + 3, goal.z + ROOF, 'stone']);
    }
    // F24: a site from one place in its middle (the server keeps it loaded round it): the air cleared in strips (a fill
    // takes 32 768 blocks at most), the roof `roofY` over the floor, the wall
    const site = async (g: Vec3, roofY: number): Promise<void> => {
      await teleport(bot!, { x: g.x - 35 + 0.5, y: F + roofY + 4, z: g.z + 0.5 });
      for (let x = g.x - REALM.start - 10; x <= g.x + 20; x += 20) await truthLoaded(bot!.truth, 'fill', [x, F, g.z - 50, x + 19, F + roofY + 2, g.z + 50, 'air']);
      await truthLoaded(bot!.truth, 'fill', [g.x - REALM.roof, F + roofY, g.z - REALM.roof, g.x + REALM.roof, F + roofY, g.z + REALM.roof, 'stone']);
      await truthLoaded(bot!.truth, 'fill', [g.x - REALM.start + REALM.wall, F, g.z - REALM.half, g.x - REALM.start + REALM.wall, F + 4, g.z + REALM.half, 'bedrock']);
    };
    if (CASES.includes('open') || CASES.includes('long')) await site(rg, 3);
    if (CASES.includes('realm')) await site(rh, 10);
  }, 300_000);

  afterAll(async () => {
    if (bot) await bot.stop();
  }, 60_000);

  /** One `!goto` from `start` to `to`, timed to `arrived at`; the flight's numbers from the log. */
  async function trip(caseName: string, k: number, start: Vec3, to: Vec3, extra: Record<string, unknown> = {}): Promise<{ s: number; flew: boolean; said: string[]; price: string | undefined }> {
    const b = bot!;
    await b.command('!stop');
    await sleep(1500);
    await teleport(b, start);
    await giveFlightKit(b, { rockets: 64 });
    await sleep(1000);
    const from = b.said.length;
    const n0 = b.logs.length;
    const t0 = Date.now();
    await b.command(`!goto ${to.x} ${to.y} ${to.z}`);
    const arrived = await b.reply((s) => s.startsWith('arrived at ') || /^goto: .*(failed|unreachable)/.test(s), from, 240_000);
    const s = (Date.now() - t0) / 1000;
    const said = b.said.slice(from);
    const logs = b.logs.slice(n0);
    const end = logs.find((l) => l.includes('flight: landed') || l.includes('flight: ended'));
    const flew = end !== undefined;
    const price = logs.find((l) => /fly: (no flight to|the flight to) .*; walking the whole way/.test(l));
    const pos = (await b.truth.glide(b.name)).location;
    const ticks = end ? Number(/ (\d+) ticks,/.exec(end)?.[1] ?? NaN) : undefined;
    const maxY = end ? Number(/max y (-?[\d.]+)/.exec(end)?.[1] ?? NaN) : undefined;
    const brake = end ? Number(/\((\d+) ticks braked/.exec(end)?.[1] ?? 0) : undefined;
    // (the brain's own rim, when it flew in over what stands round the landing: plan.ts landingRim)
    const rim = logs.find((l) => l.includes('way down: ') && l.includes('of the landing reaches'));
    note({ case: caseName, arm: BEFORE ? 'before' : 'after', run: k, s: +s.toFixed(1), flew, ...(flew ? { ticks, maxY, brake, rim: rim ? /reaches (\d+) over its floor/.exec(rim)?.[1] ?? rim : null } : {}), arrived, said: said.join(' | '), price: price ?? null, ...extra });
    expect(arrived).toBe(`arrived at ${to.x} ${to.y} ${to.z}`);
    expect(hdist(pos, { x: to.x + 0.5, z: to.z + 0.5 })).toBeLessThan(1.5);
    return { s, flew, said, price };
  }

  it.skipIf(!CASES.includes('f23'))(`a 57-block !goto to a goal under a roof: ${BEFORE ? 'flies, then walks (the base source)' : 'walks, saying why'}`, async () => {
    const times: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      // 57 blocks west of the goal, in the open
      const r = await trip('f23', k, { x: goal.x - 57 + 0.5, y: F, z: goal.z + 0.5 }, goal);
      times.push(r.s);
      if (BEFORE) {
        expect(r.flew).toBe(true);
      } else {
        expect(r.flew).toBe(false);
        expect(r.price).toMatch(/: walking$/);
        // said once (the same line for the same goal is not said again for a while: commands-fly.ts sayWalk); the goal
        // named once and the landing's walk said as such (F24, W14)
        const why = r.said.filter((l) => /^walking to .*, not flying: a flight would save (no time|only \d+ s|little: most of the way would still be walked) \(the landing would leave \d+ blocks to walk\)$/.test(l));
        expect(why, r.said.join(' | ')).toHaveLength(k === 0 ? 1 : 0);
        for (const l of why) expect(l.split(`${goal.x} ${goal.y} ${goal.z}`)).toHaveLength(2);
      }
    }
    note({ case: 'f23', arm: BEFORE ? 'before' : 'after', mean: +mean(times).toFixed(1) });
  }, RUNS * 200_000 + 60_000);

  /**
   * F24 open and realm: RUNS decided trips (autoFly on), then (after only) RUNS walks alone (autoFly off) from the same
   * start. `flies`: what the decided trip must do on this source; `faster`: the decided trips may fly or walk, and must
   * be no slower than the walk alone (within FASTER_SLACK s).
   */
  async function site(caseName: 'open' | 'realm', g: Vec3, wayDown: boolean, flies: boolean | 'faster'): Promise<void> {
    const b = bot!;
    b.settings.set('flyWayDown', wayDown);
    const start = { x: g.x - REALM.start + 0.5, y: F, z: g.z + 0.5 };
    const decided: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      b.settings.set('autoFly', true);
      const r = await trip(caseName, k, start, g, { flyWayDown: wayDown });
      decided.push(r.s);
      if (flies !== 'faster') expect(r.flew, r.price).toBe(flies);
      if (!BEFORE) expect(r.price).toMatch(flies === 'faster' ? (r.flew ? /: flying$/ : /: walking$/) : flies ? /: flying$/ : /: walking$/);
    }
    const walked: number[] = [];
    if (!BEFORE) {
      for (let k = 0; k < RUNS; k++) {
        b.settings.set('autoFly', false);
        const r = await trip(caseName, k, start, g, { flyWayDown: wayDown, autoFly: false });
        walked.push(r.s);
        expect(r.flew).toBe(false);
      }
    }
    b.settings.set('autoFly', true);
    b.settings.reset('flyWayDown');
    note({ case: caseName, arm: BEFORE ? 'before' : 'after', decided: +mean(decided).toFixed(1), ...(walked.length ? { walked: +mean(walked).toFixed(1) } : {}) });
    if (flies === 'faster' && walked.length) expect(mean(decided)).toBeLessThanOrEqual(mean(walked) + FASTER_SLACK);
  }

  it.skipIf(!CASES.includes('open'))('F24 open: 80 blocks to a goal under a low roof, a wall across the way, no rim: flies (faster than the walk)', async () => {
    await site('open', rg, false, true);
  }, RUNS * 2 * 260_000 + 60_000);

  it.skipIf(!CASES.includes('realm'))(`F24 realm: the same under a roof 10 high, flyWayDown on: ${BEFORE ? 'flies (the base source)' : 'no slower than the walk'}`, async () => {
    await site('realm', rh, true, BEFORE ? true : 'faster');
  }, RUNS * 2 * 260_000 + 60_000);

  it.skipIf(!CASES.includes('long'))(`F24 long: ${LONG} blocks to the same goal: flies`, async () => {
    const b = bot!;
    b.settings.set('autoFly', true);
    const times: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      const r = await trip('long', k, { x: rg.x + 0.5, y: F, z: rg.z + LONG + 0.5 }, rg);
      times.push(r.s);
      expect(r.flew).toBe(true);
      // (a goal whose ground is not loaded at the takeoff is held over and landed near: no fly-then-walk price is asked)
      if (!BEFORE && r.price) expect(r.price).toMatch(/at least, by the straight line; .*: flying$/);
    }
    note({ case: 'long', arm: BEFORE ? 'before' : 'after', mean: +mean(times).toFixed(1) });
  }, RUNS * 260_000 + 60_000);
});
