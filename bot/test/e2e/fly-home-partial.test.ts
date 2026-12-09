// e2e (tag @bds), Track FR2, docs/dev/flight.md "The goal's cell": a home set while standing on a partial block under a
// roof. The home's feet are then fractional: an enchanting table is 0.75 high (the bot stands at y + 0.75, as on the
// Realm's home), a bottom slab 0.5. The goal of a `!fly home` was the cell rounded from the feet (y + 1 for both), a cell
// no walk reaches: the flight landed by the roof and the walk in ended `unreachable` (the corridor re-planned the same leg
// four times, one away note each). Now the goal is the cell the body stands in, and the trip ends on the block.
//   home      `!fly home` from FR2_FROM (150) blocks out, home on the table, then on the slab: the body ends on the block
//   roofed    `!fly` 300 blocks out from under the roof with 3 rockets (under the automatic need): it walks out and flies,
//             saying so (it walked the whole way unsaid)
// FR2=1 runs it (with BDS_E2E=1); FR2_ONLY=home|roofed one case; FR2_OUT=<file> the lines; FR2_BEFORE=1 records only
// (the base source). Env: FLY_BDS_PORT / FLY_BDS_CONTAINER (fly-truth.ts; FR2 ran on bds-act: 19158), FLY_AREA.
// Track FR3: FR2_CORRIDOR=1 gives the bot a world cache and the coarse layer over it (as the live bot has) and turns
// `flyCave` on, so the trip in after the landing is the corridor's (its last walk leg ended on the cell over the block,
// `unreachable`, 4.4 blocks from home on the Realm); the case then asks that the corridor planned the trip.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import { attachCoarseLayer } from '../../src/skills/coarse/index.ts';
import { WorldCache } from '../../src/world/cache/cache.ts';
import { E2E, FEET_Y, giveFlightKit, hdist, prepareServer, privateArea, sleep, startFlyBot, teleport, truthLoaded, until, type FlyBot } from './fly-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.FR2 === '1';
const ONLY = process.env.FR2_ONLY;
const OUT = process.env.FR2_OUT;
const BEFORE = process.env.FR2_BEFORE === '1';
const FROM = Number(process.env.FR2_FROM ?? 150);
const CORRIDOR = process.env.FR2_CORRIDOR === '1';
/** The roof's half width round home and its height over the floor. */
const ROOF = { half: 9, y: 3 } as const;

describe.skipIf(!RUN)('@bds fly: a home on a partial block under a roof (Track FR2)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: FlyBot | undefined;
  let coarse: { cache: WorldCache; dir: string; detach: () => void } | undefined;
  const note = (line: string): void => {
    notes.push(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };

  /** a roofed site round `h` with `block` (one of the names, the first the server takes) on the floor at h. */
  const site = async (b: FlyBot, h: Vec3, blocks: string[][]): Promise<string> => {
    await teleport(b, { x: h.x + 0.5, y: F + ROOF.y + 3, z: h.z + 0.5 });
    await truthLoaded(b.truth, 'fill', [h.x - 24, F, h.z - 24, h.x + 24, F + 8, h.z + 24, 'air']);
    await truthLoaded(b.truth, 'fill', [h.x - ROOF.half, F + ROOF.y, h.z - ROOF.half, h.x + ROOF.half, F + ROOF.y, h.z + ROOF.half, 'stone']);
    for (const [name, ...states] of blocks) {
      try {
        await truthLoaded(b.truth, 'setblock', [h.x, F, h.z, name!, ...states]);
        return name!;
      } catch {
        // the next name
      }
    }
    throw new Error(`no block of ${blocks.map((x) => x[0]).join(', ')} placed`);
  };

  /**
   * stand on the block at h and keep the body's feet as home (a home point read from the feet, as the Realm's was:
   * y 57.75; `!home set` stores the floored cell and was never wrong).
   */
  const homeOn = async (b: FlyBot, h: Vec3): Promise<Vec3> => {
    await teleport(b, { x: h.x + 0.5, y: F + 1, z: h.z + 0.5 });
    await sleep(1500);
    const feet = await until(() => b.task.position(), 5000, 'the body on the block');
    if (!b.task.home) throw new Error('the test bot has no home point');
    b.task.home.set({ x: feet.x, y: feet.y, z: feet.z });
    return await until(() => b.task.home?.get(), 5000, 'the home point');
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await startFlyBot('Part');
    bot.settings.set('autoFly', true);
    bot.settings.set('flyMin', 50);
    if (CORRIDOR) {
      // (as index.ts does: the cache over the live world, the coarse layer over the cache, attached to the navigator)
      const dir = mkdtempSync(join(tmpdir(), 'bb-fr3-e2e-'));
      const cache = new WorldCache({ dir, flushIntervalMs: 0, logger: silentLogger });
      const mob = bot.built.mobility!;
      cache.attach(mob.world);
      const layer = attachCoarseLayer(mob.world);
      if (!layer) throw new Error('no coarse layer: the world has no cache');
      const off = mob.skills.nav.attachCoarse(layer.layer, { minBlocks: () => 96 });
      coarse = { cache, dir, detach: () => (off(), layer.detach()) };
      bot.settings.set('flyCave', 'on');
    }
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await bot.command('!stop').catch(() => undefined);
      await sleep(1000);
      await bot.stop();
    }
    if (coarse) {
      coarse.detach();
      coarse.cache.close();
      rmSync(coarse.dir, { recursive: true, force: true });
    }
    console.log(`[fly-home-partial e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 60_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'home')(`!fly home to a home on a 0.75 and a 0.5 high block under a roof, from ${FROM} blocks`, async () => {
    const b = bot!;
    const cases: { h: Vec3; blocks: string[][] }[] = [
      { h: { x: area.x + 40, y: F, z: area.z + 40 }, blocks: [['enchanting_table']] },
      { h: { x: area.x + 40, y: F, z: area.z + 340 }, blocks: [['smooth_stone_slab', 'minecraft:vertical_half=bottom'], ['oak_slab', 'minecraft:vertical_half=bottom'], ['stone_block_slab', 'minecraft:vertical_half=bottom']] },
    ];
    for (const c of cases) {
      const block = await site(b, c.h, c.blocks);
      const home = await homeOn(b, c.h);
      await teleport(b, { x: c.h.x - FROM + 0.5, y: F, z: c.h.z + 0.5 });
      await giveFlightKit(b, { rockets: 64 });
      await sleep(1000);
      const from = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command('!fly home');
      // the trip: the flight, then the walk in; it ends when no user process has run for 3 s after the glide
      let glided = false;
      let idle = 0;
      while (Date.now() - t0 < 180_000 && idle < 6) {
        const g = await b.truth.glide(b.name).catch(() => undefined);
        if (g?.isGliding) glided = true;
        idle = glided && !g?.isGliding && b.processes.userProcesses().length === 0 ? idle + 1 : 0;
        await sleep(500);
      }
      const end = b.said.slice(from).at(-1) ?? 'none';
      const p = b.task.position()!;
      const s = (Date.now() - t0) / 1000;
      const logs = b.logs.slice(logFrom);
      const plans = logs.filter((l) => l.includes('corridor: plan ')).length;
      const unreachable = logs.filter((l) => l.includes('unreachable')).length;
      const said = b.said.slice(from);
      note(`${BEFORE ? 'before' : 'after'}${CORRIDOR ? ' (corridor)' : ''} ${block}: home feet y ${(home.y - F).toFixed(2)} over the floor; end ${end}; at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}, ${hdist(p, { x: c.h.x + 0.5, z: c.h.z + 0.5 }).toFixed(2)} from home, ${s.toFixed(1)} s; ${plans} corridor plans, ${unreachable} unreachable lines; said: ${said.join(' | ')}`);
      if (BEFORE) continue;
      expect(glided).toBe(true);
      expect(end).not.toMatch(/failed|unreachable/);
      expect(hdist(p, { x: c.h.x + 0.5, z: c.h.z + 0.5 })).toBeLessThan(1);
      expect(Math.abs(p.y - home.y)).toBeLessThan(0.2);
      expect(said.filter((l) => l.includes('failed'))).toEqual([]);
      if (CORRIDOR) expect(plans).toBeGreaterThan(0); // (the corridor took the trip in)
    }
  }, 600_000);

  it.skipIf(ONLY !== undefined && ONLY !== 'roofed')('!fly 300 blocks from under a roof with 3 rockets: walks out, takes off, says so', async () => {
    const b = bot!;
    const h: Vec3 = { x: area.x + 400, y: F, z: area.z + 40 };
    await site(b, h, [['stone']]);
    await teleport(b, { x: h.x + 2.5, y: F, z: h.z + 0.5 });
    await giveFlightKit(b, { rockets: 3 });
    await sleep(1000);
    const goal = { x: h.x + 300, y: F, z: h.z };
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(`!fly ${goal.x} ${goal.y} ${goal.z}`);
    let glided = false;
    while (Date.now() - t0 < 90_000 && !glided) {
      const g = await b.truth.glide(b.name).catch(() => undefined);
      if (g?.isGliding) glided = true;
      await sleep(500);
    }
    const s = (Date.now() - t0) / 1000;
    const said = b.said.slice(from);
    note(`${BEFORE ? 'before' : 'after'} roofed !fly on 3 rockets: ${glided ? `gliding after ${s.toFixed(1)} s` : 'never glided in 90 s'}; said: ${said.join(' | ')}`);
    await b.command('!stop');
    await sleep(2000);
    if (BEFORE) return;
    expect(said[0]).toMatch(/: walking to a takeoff site for /);
    expect(glided).toBe(true);
    expect(said.some((l) => /^fly: 3 rockets at hand, under the \d+ I want for this flight/.test(l))).toBe(true);
  }, 180_000);
});
