// e2e (tag @bds), Track F23, docs/dev/flight.md "Fly, then walk: only for the walk it saves": a short `!goto` whose
// goal lies under a wide roof. The nearest landing is the roof's edge, about 22 blocks of walk from the goal, so a
// flight from 57 blocks out saves nothing against the walk the whole way (the Realm, 2026-12-07: a 57-block `!goto home`
// flew 47 blocks to land 55 blocks of walk from home). With flyMin 50 the trip used to fly, then walk; now it walks, and
// says why once. Each run measures the time from `!goto` to `arrived at`.
// FLY_GAIN_BEFORE=1 marks the run as the base source's (the rows say `before`; the expectations of a flight then). Env:
// FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts; F23 ran on bds-act: 19158), FLY_GAIN_RUNS (default 3), FLY_GAIN_OUT a
// JSONL of the rows.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { E2E, FEET_Y, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, truthLoaded, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.FLY_GAIN_BEFORE === '1';
const RUNS = Number(process.env.FLY_GAIN_RUNS ?? 3);
const OUT = process.env.FLY_GAIN_OUT;
/** The roof's half width round the goal (blocks): the nearest landing is this far from it. */
const ROOF = 22;

function note(row: Record<string, unknown>): void {
  console.log(JSON.stringify(row));
  if (OUT) appendFileSync(OUT, `${JSON.stringify(row)}\n`);
}

describe.skipIf(!E2E)('@bds fly: fly-then-walk only for the walk it saves (Track F23)', () => {
  const area = privateArea();
  let bot: FlyBot | undefined;
  const goal: Vec3 = { x: area.x + 40, y: F, z: area.z + 40 };

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('Gain');
    bot.settings.set('flyMin', 50);
    bot.settings.set('autoFly', true);
    // the roof: one layer of stone 3 over the floor, ROOF blocks each way round the goal
    await teleport(bot, { x: goal.x + 0.5, y: F + 6, z: goal.z + 0.5 });
    await truthLoaded(bot.truth, 'fill', [goal.x - 30, F, goal.z - 30, goal.x + 30, F + 5, goal.z + 30, 'air']); // (a fill takes 32 768 blocks at most)
    await truthLoaded(bot.truth, 'fill', [goal.x - ROOF, F + 3, goal.z - ROOF, goal.x + ROOF, F + 3, goal.z + ROOF, 'stone']);
  }, 180_000);

  afterAll(async () => {
    if (bot) await bot.stop();
  }, 60_000);

  it(`a 57-block !goto to a goal under a roof: ${BEFORE ? 'flies, then walks (the base source)' : 'walks, saying why'}`, async () => {
    const b = bot!;
    const times: number[] = [];
    for (let k = 0; k < RUNS; k++) {
      await b.command('!stop');
      await sleep(1500);
      // 57 blocks west of the goal, in the open
      const start = { x: goal.x - 57 + 0.5, y: F, z: goal.z + 0.5 };
      await teleport(b, start);
      await giveFlightKit(b, { rockets: 64 });
      await sleep(1000);
      const from = b.said.length;
      const n0 = b.logs.length;
      const t0 = Date.now();
      await b.command(`!goto ${goal.x} ${goal.y} ${goal.z}`);
      const arrived = await b.reply((s) => s.startsWith('arrived at ') || /^goto: .*(failed|unreachable)/.test(s), from, 180_000);
      const s = (Date.now() - t0) / 1000;
      const said = b.said.slice(from);
      const logs = b.logs.slice(n0);
      const flew = logs.some((l) => l.includes('flight: landed') || l.includes('flight: ended'));
      const price = logs.find((l) => /fly: (no flight to|the flight to) .*; walking the whole way/.test(l));
      const pos = (await b.truth.glide(b.name)).location;
      note({ case: BEFORE ? 'before' : 'after', run: k, s: +s.toFixed(1), flew, arrived, said: said.join(' | '), price: price ?? null });
      times.push(s);
      expect(arrived).toBe(`arrived at ${goal.x} ${goal.y} ${goal.z}`);
      expect(hdist(pos, { x: goal.x + 0.5, z: goal.z + 0.5 })).toBeLessThan(1.5);
      if (BEFORE) {
        expect(flew).toBe(true);
      } else {
        expect(flew).toBe(false);
        expect(price, logs.join('\n')).toMatch(/: walking$/);
        // said once (the same line for the same goal is not said again for a while: commands-fly.ts sayWalk)
        const why = said.filter((l) => /^walking to .*, not flying: a flight would save (no time|only \d+ s|little: most of the way would still be walked) \(it would land \d+ blocks from /.test(l));
        expect(why, said.join(' | ')).toHaveLength(k === 0 ? 1 : 0);
      }
    }
    note({ case: BEFORE ? 'before' : 'after', mean: +(times.reduce((a, x) => a + x, 0) / times.length).toFixed(1) });
  }, RUNS * 200_000 + 60_000);
});
