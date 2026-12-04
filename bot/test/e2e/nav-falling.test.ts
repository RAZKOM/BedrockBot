// e2e (tag @bds): walks over and through falling gravel, with the world model against the server's blocks.
// 1. A body on a gravel that fell into a hole under it (the model kept the gravel in the body's cell and air under
//    it when it missed the fall): the server holds the body there with corrections; a goto from there.
// 2. A walk through a gravel column that falls across its way while it walks (its support removed by a command).
// Each case runs three ways in one session: `before` (update_block_synced not applied, no repair from corrections,
// no end for a held walk: the model as it was), `repair` (the fall still missed, the repair from corrections and the
// held bounds on), `after` (everything on). The lines `[nav-fall]` give the corrections, the walk's end and the cells
// the model had wrong.
// Runs on the move harness (move-truth.ts): MOVE_BDS_HOST / MOVE_BDS_PORT / MOVE_BDS_CONTAINER (a flat world with the
// truth pack: grass at -61, feet at -60).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E, FEET_Y, MOVE_CONTAINER, connectBot, disconnectBot, teleport, type MoveBot } from './move-truth.ts';
import { consoleCommand } from './skills-truth.ts';
import { decodeBlocks, type BlocksData } from './world-truth.ts';

/** A corner of flat ground away from the other suites' areas. */
const X0 = 1800;
const Z0 = 1800;
type Mode = 'before' | 'repair' | 'after';
const MODES: Mode[] = ['before', 'repair', 'after'];

describe.skipIf(!E2E)('@bds walks over and through falling gravel', () => {
  let bot: MoveBot;
  const lines: string[] = [];

  const setMode = (m: Mode) => {
    bot.world.updates.applySynced = m === 'after';
    bot.world.repair.enabled = m !== 'before';
    bot.skills.nav.heldEnds = m !== 'before';
    bot.skills.nav.heldSpots.clear();
  };

  /** the model against the server on a box: the cells that differ. */
  const compare = async (from: Vec3, to: Vec3): Promise<string[]> => {
    const { data, ids } = decodeBlocks(await bot.truth.ok<BlocksData>('blocks', [from.x, from.y, from.z, to.x, to.y, to.z]));
    const out: string[] = [];
    let i = 0;
    for (let y = data.from.y; y <= data.to.y; y++)
      for (let z = data.from.z; z <= data.to.z; z++)
        for (let x = data.from.x; x <= data.to.x; x++) {
          const server = (ids[i++] ?? '?').replace('minecraft:', '');
          const model = bot.world.blockAt({ x, y, z })?.name ?? 'unknown';
          if (model !== server) out.push(`${x},${y},${z} model ${model} server ${server}`);
        }
    return out;
  };

  const clearArea = async () => {
    await bot.truth.fill({ x: X0 - 4, y: FEET_Y, z: Z0 - 6 }, { x: X0 + 26, y: FEET_Y + 8, z: Z0 + 6 }, 'air');
    await bot.truth.fill({ x: X0 - 4, y: FEET_Y - 1, z: Z0 - 6 }, { x: X0 + 26, y: FEET_Y - 1, z: Z0 + 6 }, 'grass_block');
    await bot.truth.fill({ x: X0 - 4, y: FEET_Y - 2, z: Z0 - 6 }, { x: X0 + 26, y: FEET_Y - 2, z: Z0 + 6 }, 'dirt');
  };

  beforeAll(async () => {
    bot = await connectBot('NavFall');
    await teleport(bot, { x: X0 + 0.5, y: FEET_Y, z: Z0 + 0.5 });
    await clearArea();
    await bot.loop.waitTicks(20);
  }, 120_000);

  afterAll(async () => {
    console.log(`[nav-fall e2e]\n  ${lines.join('\n  ')}`);
    try {
      await clearArea();
    } catch {
      // best effort
    }
    await disconnectBot(bot);
  });

  it.each(MODES)('a body on a gravel that fell into a hole under it, then a goto from there (%s)', async (mode) => {
    setMode(mode);
    await clearArea();
    const p = { x: X0 + 6, z: Z0 };
    // a hole one deep in the floor, a gravel set over it: the server drops it into the hole at once
    await bot.truth.fill({ x: p.x, y: FEET_Y - 1, z: p.z }, { x: p.x, y: FEET_Y - 1, z: p.z }, 'air');
    await bot.loop.waitTicks(4);
    await bot.truth.fill({ x: p.x, y: FEET_Y, z: p.z }, { x: p.x, y: FEET_Y, z: p.z }, 'gravel');
    await bot.loop.waitTicks(20);
    const scene = await compare({ x: p.x, y: FEET_Y - 2, z: p.z }, { x: p.x, y: FEET_Y + 2, z: p.z });
    const c0 = bot.corrections.length;
    const asked0 = bot.world.repair.stats.asked;
    await teleport(bot, { x: p.x + 0.5, y: FEET_Y, z: p.z + 0.5 });
    await bot.loop.waitTicks(40);
    const idle = bot.corrections.length - c0;
    const goal = { x: X0 + 20, y: FEET_Y, z: Z0 };
    const t0 = performance.now();
    const res = await bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 600 });
    const ms = performance.now() - t0;
    const rep = bot.skills.status().lastGoto!;
    const after = await compare({ x: p.x, y: FEET_Y - 2, z: p.z }, { x: p.x, y: FEET_Y + 2, z: p.z });
    const truth = await bot.truth.pos(bot.name);
    lines.push(
      `[nav-fall] held ${mode}: model wrong at ${scene.length} cells before the teleport (${scene.join('; ')}); corrections ${idle} in the 2 s standing, ${bot.corrections.length - c0} in all; ` +
        `repairs asked ${bot.world.repair.stats.asked - asked0}; goto ${res.ok ? 'ok' : `${res.reason}${res.note ? ` (${res.note})` : ''}`} after ${rep.ticks} ticks (${(ms / 1000).toFixed(1)} s), ${rep.plans.length} plans, ${rep.corrections} corrections, ${rep.failures} failures; ` +
        `the body at ${truth.location.x.toFixed(2)},${truth.location.y.toFixed(2)},${truth.location.z.toFixed(2)}; model wrong after at ${after.length} cells`,
    );
    if (mode === 'before') {
      expect(scene.length).toBeGreaterThan(0); // the fall was missed
      return;
    }
    expect(res.ok).toBe(true);
    expect(after).toEqual([]);
    if (mode === 'after') expect(scene).toEqual([]);
  }, 120_000);

  it.each(MODES)('a walk through a gravel column that falls across its way (%s)', async (mode) => {
    setMode(mode);
    await clearArea();
    const z = Z0;
    const col = X0 + 10;
    // a stone shelf 3 over the floor with gravel 3 high on it, over the straight way from start to goal
    await bot.truth.fill({ x: col, y: FEET_Y + 3, z }, { x: col, y: FEET_Y + 3, z }, 'stone');
    await bot.truth.fill({ x: col, y: FEET_Y + 4, z }, { x: col, y: FEET_Y + 6, z }, 'gravel');
    await teleport(bot, { x: X0 + 0.5, y: FEET_Y, z: z + 0.5 }, -90);
    await bot.loop.waitTicks(10);
    const c0 = bot.corrections.length;
    let pulled = false;
    let pull: Promise<unknown> | undefined;
    const off = bot.loop.onBeforeStep((_t, s) => {
      if (!pulled && s.pos.x > X0 + 4) {
        pulled = true;
        pull = consoleCommand(MOVE_CONTAINER, 'setblock', String(col), String(FEET_Y + 3), String(z), 'air');
      }
    });
    const goal = { x: X0 + 20, y: FEET_Y, z };
    const res = await bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 600 });
    off();
    await pull;
    await bot.loop.waitTicks(10);
    const rep = bot.skills.status().lastGoto!;
    const diff = await compare({ x: col, y: FEET_Y - 1, z }, { x: col, y: FEET_Y + 7, z });
    const truth = await bot.truth.pos(bot.name);
    lines.push(
      `[nav-fall] column ${mode}: goto ${res.ok ? 'ok' : `${res.reason}${res.note ? ` (${res.note})` : ''}`} after ${rep.ticks} ticks, ${rep.distance.toFixed(1)} blocks, ${rep.plans.length} plans, ${rep.corrections} corrections (${bot.corrections.length - c0} in all), ${rep.failures} failures; ` +
        `the body at ${truth.location.x.toFixed(2)},${truth.location.y.toFixed(2)},${truth.location.z.toFixed(2)}; model wrong at ${diff.length} cells (${diff.join('; ')})`,
    );
    expect(pulled).toBe(true);
    if (mode === 'after') {
      expect(res.ok).toBe(true);
      expect(diff).toEqual([]);
    }
  }, 120_000);

  it('the fallen column with the model left wrong (no fall applied, no repair): the walk held there ends `corrected`, and the gotos after it from that spot', async () => {
    bot.world.updates.applySynced = false;
    bot.world.repair.enabled = false;
    bot.skills.nav.heldEnds = true;
    bot.skills.nav.heldSpots.clear();
    await clearArea();
    const z = Z0;
    const col = X0 + 10;
    await bot.truth.fill({ x: col, y: FEET_Y + 3, z }, { x: col, y: FEET_Y + 3, z }, 'stone');
    await bot.truth.fill({ x: col, y: FEET_Y + 4, z }, { x: col, y: FEET_Y + 6, z }, 'gravel');
    await teleport(bot, { x: X0 + 0.5, y: FEET_Y, z: z + 0.5 }, -90);
    await bot.loop.waitTicks(10);
    await consoleCommand(MOVE_CONTAINER, 'setblock', String(col), String(FEET_Y + 3), String(z), 'air');
    await bot.loop.waitTicks(30);
    const goal = { x: X0 + 20, y: FEET_Y, z };
    const ends: string[] = [];
    const results: { ok: boolean; reason?: string; ticks: number; refused: boolean }[] = [];
    // the first walks from the start to the column, the next ones from where it was held (that one counts there too: it
    // moved more than 2 blocks); after 3 held from the spot, the next ones end at once
    for (let i = 0; i < 6; i++) {
      const c0 = bot.corrections.length;
      const res = await bot.skills.goto({ type: 'block', p: goal }, { timeoutTicks: 600 });
      const rep = bot.skills.status().lastGoto!;
      results.push({ ok: res.ok, ...(res.ok ? {} : { reason: res.reason }), ticks: rep.ticks, refused: !!rep.heldRefused });
      ends.push(`${i + 1}: ${res.ok ? 'ok' : `${res.reason}${res.note ? ` (${res.note})` : ''}`} after ${rep.ticks} ticks, ${bot.corrections.length - c0} corrections`);
    }
    lines.push(`[nav-fall] column held (no repair): ${ends.join('; ')}`);
    expect(results[0]).toMatchObject({ ok: false, reason: 'corrected', refused: false });
    expect(results[0]!.ticks).toBeLessThan(400);
    expect(results.slice(1, 4).every((r) => !r.refused && r.reason === 'corrected')).toBe(true);
    expect(results.slice(4).every((r) => r.refused && r.reason === 'corrected' && r.ticks <= 2)).toBe(true);
    bot.skills.nav.heldSpots.clear();
  }, 180_000);
});
