// e2e (tag @bds), Track F23 (docs/flight.md "Rockets by need (Track F23)", "No silent walk (Track F23)"; decision 0143):
// an automatic flight goes when its rockets cover the way, whatever `fireworksMin` says, and a trip that walks says why.
// On the Realm a `!goto` 600 blocks off walked with no word: autoFly on, flyMin 50, 30 rockets loose, no box, and
// fireworksMin 32 refused the flight in silence. On bds-fly (flat, peaceful, fall damage on, truth pack). One afk bot:
//   need    20 rockets loose, no box, fireworksMin 32, `!goto` 300 blocks off: it flies (the glide seen, the trip ends
//           within a few blocks of the goal), and the owner is asked for more once
//   noelytra  64 rockets and no elytra, `!goto` 300 blocks off: it walks and says why (`walking to ..., not flying: no
//           elytra ...`), once
//   KIT_KEPT=1   run it (with BDS_E2E=1); KIT_KEPT_ONLY=need|noelytra one case; KIT_KEPT_OUT a file the lines go to
// Env: FLY_BDS_HOST / FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts), FLY_AREA, FLY_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { E2E, FEET_Y, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.KIT_KEPT === '1';
const ONLY = process.env.KIT_KEPT_ONLY;
const OUT = process.env.KIT_KEPT_OUT;

describe.skipIf(!RUN)('@bds fly: rockets by need, no silent walk (Track F23)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: FlyBot | undefined;
  const home: Vec3 = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  const note = (line: string): void => {
    notes.push(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('Need');
    bot.settings.set('autoFly', true);
    bot.settings.set('flyMin', 50);
    await teleport(bot, home);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!stop').catch(() => undefined);
      await sleep(1000);
      await bot.stop();
    }
    console.log(`[fly-need e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 60_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'need')('20 rockets loose, no box, fireworksMin 32: a !goto 300 blocks off flies', async () => {
    const b = bot!;
    await teleport(b, home);
    await giveFlightKit(b, { rockets: 20 });
    b.settings.set('fireworksMin', 32);
    const goal = { x: area.x, y: F, z: area.z + 300 };
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(`!goto ${goal.x} ${goal.y} ${goal.z}`);
    // (the goto's own `walking to <goal>` comes first; the decision's `flying (...)` or `..., not flying: ...` after it)
    const first = await b.reply((s) => s.startsWith('flying') || s.includes('not flying') || s.startsWith('fly: '), from, 30_000).catch((e: unknown) => `none: ${String(e)}`);
    let glided = false;
    let there = false;
    while (Date.now() - t0 < 240_000 && !there) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) glided = true;
      const p = b.task.position();
      there = !!p && hdist(p, { x: goal.x + 0.5, z: goal.z + 0.5 }) < 4 && b.processes.userProcesses().length === 0;
      await sleep(500);
    }
    const p = b.task.position();
    const s = (Date.now() - t0) / 1000;
    const end = b.said.slice(from).find((x) => x.startsWith('landed'));
    const low = b.said.slice(from).filter((x) => x.startsWith('fireworks low'));
    note(`need: first "${first}"; glided ${glided}; ${there ? 'there' : 'NOT there'} in ${s.toFixed(0)} s (${p ? hdist(p, { x: goal.x + 0.5, z: goal.z + 0.5 }).toFixed(1) : '?'} from the goal); end "${end ?? 'none'}"; asked for more ${low.length}x: ${low.join(' | ')}; flight lines ${b.logs.slice(logFrom).filter((l) => / fly: (no automatic|walking to|the walk)|flight: (ended|landed)/.test(l)).slice(0, 6).join(' || ')}`);
    expect(first).toMatch(/^flying /);
    expect(glided).toBe(true);
    expect(there).toBe(true);
    expect(low.length).toBeLessThanOrEqual(2); // asked at the takeoff and, with the count changed, after the landing
  }, 300_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'noelytra')('no elytra: a !goto 300 blocks off walks and says why, once', async () => {
    const b = bot!;
    await teleport(b, home);
    await giveFlightKit(b, { rockets: 64 });
    await b.truth.setslot(b.name, 9, 'air');
    await sleep(1000);
    b.settings.set('fireworksMin', 16);
    const goal = { x: area.x + 40, y: F, z: area.z - 300 };
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command(`!goto ${goal.x} ${goal.y} ${goal.z}`);
    const why = await b.reply((s) => s.includes('not flying'), from, 30_000);
    // a while of the walk: no flight, the line not said again
    let glided = false;
    for (let i = 0; i < 20; i++) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) glided = true;
      await sleep(500);
    }
    const walked = hdist(b.task.position()!, home);
    const said = b.said.slice(from).filter((s) => s.includes('not flying'));
    note(`noelytra: "${why}"; said ${said.length}x; walked ${walked.toFixed(0)} blocks in 10 s; glided ${glided}; log ${b.logs.slice(logFrom).filter((l) => / fly: (no automatic|walking to)/.test(l)).slice(0, 3).join(' || ')}`);
    await b.command('!stop');
    await sleep(1500);
    expect(why).toMatch(/^walking to .* \(\d+ blocks\), not flying: no elytra/);
    expect(said).toHaveLength(1);
    expect(glided).toBe(false);
    expect(walked).toBeGreaterThan(5);
    expect(b.logs.slice(logFrom).some((l) => l.includes('not flying: no elytra'))).toBe(true);
  }, 120_000);
});
