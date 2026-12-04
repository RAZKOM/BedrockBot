// e2e (tag @bds): falling blocks (gravel, sand) and the world model. A column of gravel over stone is opened
// from below by a server command and by the bot's own digs, and after each step the model's cells are compared
// with the server's (truth:blocks). The packets that carried the change are counted by name.
// Runs on the dig harness (dig-truth.ts): DIG_BDS_HOST / DIG_BDS_PORT / DIG_BDS_CONTAINER (flat world, truth
// pack); FALL_VERBOSE=1 prints every block packet.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { DIG_CONTAINER, E2E, FEET_Y, RunArea, connectDigBot, consoleCommand, type DigBot } from './dig-truth.ts';
import { decodeBlocks, type BlocksData } from './world-truth.ts';

const VERBOSE = process.env.FALL_VERBOSE === '1';
/** FALL_BEFORE=1: the model as it was before (update_block_synced not applied, no repair from corrections). */
const BEFORE = process.env.FALL_BEFORE === '1';

interface PacketSeen {
  name: string;
  tick: bigint;
  pos?: Vec3;
  block?: string;
  extra?: string;
}

describe.skipIf(!E2E)('@bds falling blocks and the world model (dig harness)', () => {
  let bot: DigBot;
  let area: RunArea;
  const packets: PacketSeen[] = [];

  const cellsOf = (x: number, z: number, y0: number, y1: number): Vec3[] => {
    const out: Vec3[] = [];
    for (let y = y0; y <= y1; y++) out.push({ x, y, z });
    return out;
  };

  /** Model against server on a box: the cells that differ. */
  const compare = async (from: Vec3, to: Vec3): Promise<{ p: Vec3; model: string; server: string }[]> => {
    const { data, ids } = decodeBlocks(await bot.truth.ok<BlocksData>('blocks', [from.x, from.y, from.z, to.x, to.y, to.z]));
    const out: { p: Vec3; model: string; server: string }[] = [];
    let i = 0;
    for (let y = data.from.y; y <= data.to.y; y++)
      for (let z = data.from.z; z <= data.to.z; z++)
        for (let x = data.from.x; x <= data.to.x; x++) {
          const server = (ids[i++] ?? '?').replace('minecraft:', '');
          const model = bot.world.blockAt({ x, y, z })?.name ?? 'unknown';
          if (model !== server) out.push({ p: { x, y, z }, model, server });
        }
    return out;
  };

  /**
   * the model's wrong cells asked for again (world/repair.ts `ask`, a subchunk_request for a loaded column): the diff
   * after the answer. Shows the server answers such a request.
   */
  const refreshed = async (at: Vec3, from: Vec3, to: Vec3): Promise<number> => {
    const was = bot.world.repair.enabled;
    bot.world.repair.enabled = true;
    const asked = bot.world.repair.ask(at, 'test');
    bot.world.repair.enabled = was;
    await bot.loop.waitTicks(20);
    const diff = await compare(from, to);
    console.log(`[fall] refresh asked ${asked}: model differs at ${diff.length} cells after the answer ${JSON.stringify(diff)}`);
    return diff.length;
  };

  const counts = (since: number): Record<string, number> => {
    const c: Record<string, number> = {};
    for (const p of packets.slice(since)) c[p.name] = (c[p.name] ?? 0) + 1;
    return c;
  };

  beforeAll(async () => {
    bot = await connectDigBot('Fall');
    // FALL_BEFORE=1: the model as it was before update_block_synced was applied
    if (BEFORE) {
      bot.world.updates.applySynced = false;
      bot.world.repair.enabled = false;
    }
    area = new RunArea();
    const reg = bot.world.registry;
    const name = (rid: number) => reg.blockInfo(reg.stateIdFromRuntimeId(rid | 0), rid | 0).name;
    const near = (p: Vec3) => Math.abs(p.x - area.x0) < 32 && Math.abs(p.z - area.z0) < 32;
    bot.conn.on('update_block' as string, (p: Record<string, unknown>) => {
      const pos = p.position as Vec3;
      if (near(pos)) packets.push({ name: 'update_block', tick: bot.conn.tick, pos, block: name(Number(p.block_runtime_id)) });
    });
    bot.conn.on('update_block_synced' as string, (p: Record<string, unknown>) => {
      const pos = p.position as Vec3;
      if (near(pos)) packets.push({ name: 'update_block_synced', tick: bot.conn.tick, pos, block: name(Number(p.block_runtime_id)), extra: `${String(p.transition_type)} entity ${String(p.entity_unique_id)}` });
    });
    bot.conn.on('update_subchunk_blocks' as string, (p: Record<string, unknown>) => {
      packets.push({ name: 'update_subchunk_blocks', tick: bot.conn.tick, extra: JSON.stringify(p).slice(0, 200) });
    });
    bot.conn.on('add_entity' as string, (p: Record<string, unknown>) => {
      if (String(p.entity_type) === 'minecraft:falling_block') packets.push({ name: 'add_entity falling_block', tick: bot.conn.tick, pos: p.position as Vec3 });
    });
    bot.conn.on('level_chunk' as string, (p: Record<string, unknown>) => {
      packets.push({ name: 'level_chunk', tick: bot.conn.tick, extra: `${String(p.x)},${String(p.z)}` });
    });
    const box = area.box;
    await bot.teleport(area.home);
    await bot.truth.okLoaded('fill', [box.from.x, FEET_Y, box.from.z, box.to.x, box.to.y, box.to.z, 'air']);
    await bot.truth.okLoaded('fill', [box.from.x, FEET_Y - 1, box.from.z, box.to.x, FEET_Y - 1, box.to.z, 'stone']);
    await bot.truth.ok('clear', [bot.name]);
    await bot.truth.ok('give', [bot.name, 'netherite_pickaxe', 1]);
    await bot.truth.ok('give', [bot.name, 'netherite_shovel', 1]);
    await bot.loop.waitTicks(20);
  }, 90_000);

  afterAll(async () => {
    if (VERBOSE) for (const p of packets) console.log(`[fall] ${p.tick} ${p.name} ${p.pos ? `${p.pos.x},${p.pos.y},${p.pos.z}` : ''} ${p.block ?? ''} ${p.extra ?? ''}`);
    try {
      const box = area.box;
      await bot?.truth.ok('fill', [box.from.x, FEET_Y, box.from.z, box.to.x, box.to.y, box.to.z, 'air']);
      await bot?.truth.ok('fill', [box.from.x, FEET_Y - 1, box.from.z, box.to.x, FEET_Y - 1, box.to.z, 'grass_block']);
    } catch {
      // best effort
    }
    await bot?.close();
  });

  it('a gravel column whose stone a command removes: the model follows the fall', async () => {
    const x = area.x0 + 3;
    const z = area.z0 - 2;
    await bot.truth.ok('fill', [x, FEET_Y, z, x, FEET_Y, z, 'stone']);
    await bot.truth.ok('fill', [x, FEET_Y + 1, z, x, FEET_Y + 4, z, 'gravel']);
    await bot.loop.waitTicks(20);
    expect(await compare({ x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 6, z })).toEqual([]);
    const since = packets.length;
    await consoleCommand(DIG_CONTAINER, 'setblock', String(x), String(FEET_Y), String(z), 'air');
    await bot.loop.waitTicks(60);
    const diff = await compare({ x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 6, z });
    console.log(`[fall] command: packets ${JSON.stringify(counts(since))}; model differs at ${diff.length} cells ${JSON.stringify(diff)}`);
    if (BEFORE && diff.length > 0) {
      expect(await refreshed({ x: x + 0.5, y: FEET_Y, z: z + 0.5 }, { x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 6, z })).toBe(0);
      return;
    }
    expect(diff).toEqual([]);
  });

  it('a gravel column whose stone the bot digs: the model follows the fall, and the landed gravel is dug again', async () => {
    const x = area.x0 + 2;
    const z = area.z0 + 2;
    await bot.truth.ok('fill', [x, FEET_Y, z, x, FEET_Y + 1, z, 'stone']);
    await bot.truth.ok('fill', [x, FEET_Y + 2, z, x, FEET_Y + 5, z, 'gravel']);
    await bot.loop.waitTicks(20);
    let since = packets.length;
    const r1 = await bot.digger.dig({ x, y: FEET_Y, z });
    await bot.loop.waitTicks(10);
    const r2 = await bot.digger.dig({ x, y: FEET_Y + 1, z });
    await bot.loop.waitTicks(60);
    const diff = await compare({ x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 7, z });
    console.log(`[fall] digs ${r1.ok}/${r1.block} ${r2.ok}/${r2.block}: packets ${JSON.stringify(counts(since))}; model differs at ${diff.length} cells ${JSON.stringify(diff)}`);
    if (BEFORE && diff.length > 0) expect(await refreshed({ x: x + 0.5, y: FEET_Y, z: z + 0.5 }, { x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 7, z })).toBe(0);
    else expect(diff).toEqual([]);
    // the gravel now at the feet is dug as gravel
    since = packets.length;
    const r3 = await bot.digger.dig({ x, y: FEET_Y, z });
    await bot.loop.waitTicks(60);
    const diff2 = await compare({ x, y: FEET_Y - 1, z }, { x, y: FEET_Y + 7, z });
    console.log(`[fall] dig of the landed cell ${r3.ok}/${r3.block}/${r3.ok ? '' : r3.reason}: packets ${JSON.stringify(counts(since))}; model differs at ${diff2.length} cells ${JSON.stringify(diff2)}`);
    if (BEFORE) return;
    expect(r3.block).toBe('gravel');
    expect(diff2).toEqual([]);
  });

  it('gravel over a cell dug from beside (a mine face): the model follows every fall', async () => {
    // a 3-wide wall of stone 2 high with gravel 3 deep on top; the bot digs the wall's cells one by one
    const x0 = area.x0 - 3;
    const z = area.z0 + 2;
    await bot.truth.ok('fill', [x0 - 1, FEET_Y, z, x0 + 1, FEET_Y + 1, z + 1, 'stone']);
    await bot.truth.ok('fill', [x0 - 1, FEET_Y + 2, z, x0 + 1, FEET_Y + 4, z + 1, 'gravel']);
    await bot.loop.waitTicks(20);
    const since = packets.length;
    const results: string[] = [];
    for (const c of [...cellsOf(x0, z, FEET_Y, FEET_Y + 1), ...cellsOf(x0 + 1, z, FEET_Y, FEET_Y + 1), ...cellsOf(x0 - 1, z, FEET_Y, FEET_Y + 1)]) {
      const r = await bot.digger.dig(c);
      results.push(`${c.x},${c.y},${c.z} ${r.block}->${r.ok ? 'ok' : r.reason}`);
      await bot.loop.waitTicks(4);
    }
    await bot.loop.waitTicks(60);
    const diff = await compare({ x: x0 - 1, y: FEET_Y - 1, z }, { x: x0 + 1, y: FEET_Y + 5, z: z + 1 });
    console.log(`[fall] face digs ${results.join('; ')}: packets ${JSON.stringify(counts(since))}; model differs at ${diff.length} cells ${JSON.stringify(diff)}`);
    if (BEFORE) return;
    expect(diff).toEqual([]);
  });
});
