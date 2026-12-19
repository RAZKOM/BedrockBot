// e2e (tag @bds), Track RF40 (Realm check 38), docs/movement.md: the move corrections the Realm check put on the walkway
// slabs. On bds-home (flat, peaceful, truth pack).
//   eat    a bite while walking (food 10: urgent, eatWhileWalking): on the Realm 6 corrections in a row on a 113-block
//          walk along the walkway's slabs (server behind by 0.7 to 1.2), from the bite's start to its end; the server
//          slows a body that uses an item (decision 0014: 6.3 instead of 11.9 blocks in 65 ticks).
//   slab   a body in a slab's cell after a teleport (the check's /tp to 0.6 over a slab cell with slow falling: the body
//          stood at the cell's floor, then 20 corrections, local 1.0 over the server, and `the server held me`).
// RF40_PROBE=1 prints every correction (local, server, delta) and runs `slab` (a probe: on BDS the body set down in a
// top slab's cell stood under its top half, as on the Realm, but its walk ended unreachable with no correction).
// Env: RF40_ONLY=eat,slab.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { CorrectionEvent } from '../../src/skills/input/inputLoop.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, until, type HomeBot } from './home-truth.ts';

const PROBE = process.env.RF40_PROBE === '1';
const want = (k: string): boolean => process.env.RF40_ONLY === undefined || process.env.RF40_ONLY.split(',').includes(k);
const G = FEET_Y - 1;
const f = (p: Vec3 | undefined): string => (p ? `${p.x.toFixed(4)} ${p.y.toFixed(4)} ${p.z.toFixed(4)}` : '?');

describe.skipIf(!E2E)('@bds Track RF40: corrections on the walkway: a bite while walking, a body in a slab cell', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const corrections: CorrectionEvent[] = [];

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf40Walk');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: FEET_Y, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 48, 6);
    await b.truth.setHealth(b.name, 20);
    b.built.mobility!.loop.onEvent((e) => {
      if (e.kind === 'correction') corrections.push(e);
    });
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    process.stdout.write(`[rf40-walkway e2e] BDS ${E2E_VERSION}, area cell ${area.cell}\n  ${notes.join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 48, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  /** a walk of 40 blocks east from x0 at row z (sprint as given); food set to 10 after 12 ticks: the kit's urgent bite. */
  async function walkAndEat(b: HomeBot, z: number, sprint: boolean): Promise<{ corr: CorrectionEvent[]; eatLines: string[]; ticks: number }> {
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    await b.truth.ok('setfood', [b.name, 20, 5, 0]);
    await teleport(b, { x: c.x - 30 + 0.5, y: FEET_Y, z: z + 0.5 });
    const from = corrections.length;
    const logFrom = b.logs.length;
    const t0 = Number(mob.loop.state.tick);
    let eat: Promise<unknown> | undefined;
    const off = mob.loop.onBeforeStep(() => {
      if (!eat && Number(mob.loop.state.tick) - t0 >= 12) {
        eat = (async () => {
          await b.truth.ok('setfood', [b.name, 10, 0, 0]);
          await until(() => (b.built.mobility!.world.self.food <= 10 ? true : undefined), 5_000, 'food 10 in the model');
          return kit.eater.eat({ force: true });
        })();
      }
    });
    const g = await mob.skills.goto({ type: 'block', p: { x: c.x + 10, y: FEET_Y, z } }, { timeoutTicks: 1200, sprint });
    off();
    await eat;
    const ticks = Number(mob.loop.state.tick) - t0;
    if (!g.ok) notes.push(`eat walk ${sprint ? 'sprint' : 'walk'}: goto ${g.reason}`);
    return { corr: corrections.slice(from), eatLines: b.logs.slice(logFrom).filter((l) => /\beat: /.test(l)).map((l) => l.replace(/^\S+ \w+ /, '')), ticks };
  }

  it.skipIf(!want('eat'))('eat: a bite while walking and sprinting: the model slows as the server does (Realm: 6 corrections in a row, 0.7 to 1.2)', async () => {
    const b = bot!;
    await homeCmd('difficulty', 'easy'); // (peaceful fills the food bar again at once)
    await b.truth.ok('give', [b.name, 'carrot', 32]);
    await until(() => (b.built.mobility!.world.inventory.count('carrot') >= 32 ? true : undefined), 10_000, 'carrots');
    const runs: { sprint: boolean; n: number; worst: number }[] = [];
    let row = c.z - 20;
    for (const sprint of [false, true, false, true]) {
      const r = await walkAndEat(b, (row += 4), sprint);
      runs.push({ sprint, n: r.corr.length, worst: Math.max(0, ...r.corr.map((e) => e.error ?? 0)) });
      notes.push(`eat ${sprint ? 'sprint' : 'walk'}: ${r.corr.length} corrections in ${r.ticks} ticks; ${r.eatLines.join(' | ')}`);
      if (PROBE)
        for (const e of r.corr) notes.push(`  #${e.count} tick ${e.tick}: local ${f(e.local)} server ${f(e.server)} delta ${f(e.delta)} error ${e.error?.toFixed(4)}`);
    }
    await homeCmd('difficulty', 'peaceful');
    // before: 6 corrections a bite, the model 0.7 to 1.2 ahead; with the slowdown modelled 2 or 3 of 0.02 (BDS corrects
    // any error over about 0.01) and one of 0.12 at a bite's end in 1 of 4
    for (const r of runs) {
      expect(r.n).toBeLessThanOrEqual(3);
      expect(r.worst).toBeLessThan(0.2);
    }
  }, 600_000);

  it.skipIf(!want('slab') || !PROBE)('slab: a body set down in a slab cell walks off it with the server (Realm: 20 corrections, held)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const results: number[] = [];
    let row = c.z + 10;
    for (const half of ['bottom', 'top'] as const) {
      row += 4;
      // a walkway as on the Realm: deepslate bricks with polished deepslate slabs on them, 2 over the ground east of it
      const x0 = c.x;
      await homeCmd('fill', String(x0), String(G + 1), String(row - 1), String(x0 + 6), String(G + 1), String(row + 1), 'deepslate_bricks');
      await homeCmd('fill', String(x0), String(G + 2), String(row - 1), String(x0 + 6), String(G + 2), String(row + 1), 'polished_deepslate_slab', `["minecraft:vertical_half"="${half}"]`);
      await mob.loop.waitTicks(10);
      await b.truth.effect(b.name, 'slow_falling', 10, 0);
      const from = corrections.length;
      await teleport(b, { x: x0 + 3.5, y: G + 2 + 0.6, z: row + 0.5 });
      await mob.loop.waitTicks(40);
      const set = { ...mob.loop.state.pos };
      const cell = mob.world.blockAt({ x: x0 + 3, y: G + 2, z: row });
      notes.push(`slab ${half}: the cell reads ${cell?.name} ${JSON.stringify(cell?.states)}`);
      const settled = corrections.slice(from);
      const before = corrections.length;
      const t0 = Number(mob.loop.state.tick);
      const g = await mob.skills.goto({ type: 'block', p: { x: x0 + 12, y: FEET_Y, z: row } }, { timeoutTicks: 600 });
      const got = corrections.slice(before);
      results.push(got.length);
      notes.push(
        `slab ${half}: set down at ${f(set)} (${settled.length} corrections then: ${settled.map((e) => `server ${f(e.server)}`).join(', ') || '-'}); ` +
          `goto ${g.ok ? 'ok' : g.reason} in ${Number(mob.loop.state.tick) - t0} ticks, ${got.length} corrections${got.length ? `: ${got.slice(0, 4).map((e) => `local ${f(e.local)} server ${f(e.server)}`).join('; ')}` : ''}`,
      );
      await b.truth.ok('effect', [b.name, 'clear']).catch(() => undefined);
    }
    expect(results).toEqual([0, 0]);
  }, 300_000);
});
