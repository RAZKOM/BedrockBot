// e2e (tag @bds), Track LT1, docs/light.md "Measured on BDS": what the server says about light and where hostiles
// spawn, on bds-light (light-env.ts). Gated by LIGHT_MEASURE=1 on top of BDS_E2E=1 (a measurement, not part of a gate).
//   scenes   small builds (a room round a torch, pillars, tunnels through one block of each material, tunnels from each
//            light source, an overhang and a box with a hole under the sky), each read back with its blocks and states
//            (truth:blockstates) and the server's light of every cell (truth:light: getLightLevel, getSkyLightLevel),
//            the sky scene at noon and at midnight
//   spawns   a dark roofed room round one torch, an open yard round one torch and a dark room floored with patches of
//            many blocks, the bot (creative) between them; natural spawning on, every natural spawn logged with the
//            light at its feet (truth:spawnlog, the monster family), LIGHT_SPAWN_S seconds by day and as long by night
//            (LIGHT_PHASES), the mobs cleared every 5 s so the caps stay free
// Out: LIGHT_OUT (default .work/lt1/measure.json under the repository): {scenes: [{name, time, states, light}], spawns}.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { LightTruth, lightCmds, type LightRead, type SpawnRow, type StatesRead } from './light-truth.ts';
import { E2E, FEET_Y, clearArea, privateArea, sleep, startBuildBot, teleport, type BuildBot } from './build-truth.ts';

const MEASURE = E2E && process.env.LIGHT_MEASURE === '1';
const OUT = process.env.LIGHT_OUT ?? fileURLToPath(new URL('../../../.work/lt1/measure.json', import.meta.url));
const SPAWN_S = Number(process.env.LIGHT_SPAWN_S ?? 240);
/** The spawn test's phases (`noon,midnight`). */
const PHASES = (process.env.LIGHT_PHASES ?? 'noon,midnight').split(',') as ('noon' | 'midnight')[];
const ONLY = process.env.LIGHT_MEASURE_ONLY ? new RegExp(process.env.LIGHT_MEASURE_ONLY) : undefined;
const want = (name: string): boolean => !ONLY || ONLY.test(name);

const FLOOR = FEET_Y - 1; // the grass top, -61
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

interface Scene {
  name: string;
  time: string;
  states: StatesRead;
  light: LightRead;
}

describe.skipIf(!MEASURE)('light measure (bds-light)', () => {
  let bot: BuildBot;
  let lt: LightTruth;
  const scenes: Scene[] = [];
  let spawns: (SpawnRow & { phase: string })[] = [];
  const meta: Record<string, unknown> = {};
  const area = privateArea();
  const A = { x: area.x + 40000, z: area.z };

  const save = (): void => {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify({ meta, scenes, spawns }, null, 0));
  };

  beforeAll(async () => {
    bot = await startBuildBot('lm', '', {}, { at: v(A.x + 0.5, FEET_Y + 20, A.z + 0.5) });
    lt = new LightTruth(bot.truth);
    await lightCmds(['gamemode', 'creative', bot.name], ['difficulty', 'normal'], ['gamerule', 'dodaylightcycle', 'false'], ['gamerule', 'doweathercycle', 'false'], ['gamerule', 'domobspawning', 'false'], ['time', 'set', 'noon'], ['weather', 'clear']);
    meta.area = A;
  }, 120_000);

  afterAll(async () => {
    save();
    await lightCmds(['gamerule', 'domobspawning', 'false'], ['time', 'set', 'noon']).catch(() => undefined);
    await bot?.stop();
  });

  /** A block, or a note in meta.failed when the server does not take it (an unknown name or state). */
  const put = async (p: Vec3, name: string, st: Record<string, string | number | boolean> = {}): Promise<boolean> => {
    try {
      await lt.set(p, name, st);
      return true;
    } catch (e) {
      ((meta.failed ??= []) as string[]).push(`${name} ${JSON.stringify(st)}: ${(e as Error).message.slice(0, 160)}`);
      return false;
    }
  };
  /** A box of stone with air inside (walls, floor and roof one thick). */
  const shell = async (min: Vec3, max: Vec3): Promise<void> => {
    await lt.fill(min, max, 'stone');
    await lt.fill(v(min.x + 1, min.y + 1, min.z + 1), v(max.x - 1, max.y - 1, max.z - 1), 'air');
  };
  /** Read a scene after the light settled (two reads 1 s apart must agree). */
  const read = async (name: string, min: Vec3, max: Vec3, time = 'noon'): Promise<Scene> => {
    await sleep(1500);
    let light = await lt.light(min, max);
    for (let i = 0; i < 5; i++) {
      await sleep(1000);
      const again = await lt.light(min, max);
      const same = again.light.every((x, k) => x === light.light[k]) && again.sky.every((x, k) => x === light.sky[k]);
      light = again;
      if (same) break;
    }
    const states = await lt.states(min, max);
    const s = { name, time, states, light };
    scenes.push(s);
    save();
    return s;
  };

  it('scenes: the room round a torch, pillars, materials, sources, the sky', async () => {
    if (!['room', 'pillars', 'materials', 'sources', 'sky'].some(want)) return;
    const y0 = FLOOR;
    await clearArea(bot.truth, A, 40, 12);
    await teleport(bot, v(A.x + 0.5, FEET_Y + 12, A.z + 0.5));
    // 1. a closed room 17 x 3 x 17 inside, the torch on the floor in the middle
    if (want('room')) {
      const o = v(A.x - 30, y0, A.z - 30);
      await shell(o, v(o.x + 18, y0 + 4, o.z + 18));
      await lt.set(v(o.x + 9, y0 + 1, o.z + 9), 'torch', { torch_facing_direction: 'top' });
      await read('room', o, v(o.x + 18, y0 + 4, o.z + 18));
    }
    // 2. the same room with pillars and a wall, the torch off the middle
    if (want('pillars')) {
      const o = v(A.x - 8, y0, A.z - 30);
      await shell(o, v(o.x + 18, y0 + 4, o.z + 18));
      for (const [x, z] of [[4, 4], [12, 6], [6, 12], [13, 13]] as const) await lt.fill(v(o.x + x, y0 + 1, o.z + z), v(o.x + x, y0 + 3, o.z + z), 'stone');
      await lt.fill(v(o.x + 9, y0 + 1, o.z + 2), v(o.x + 9, y0 + 3, o.z + 14), 'stone');
      await lt.fill(v(o.x + 9, y0 + 1, o.z + 8), v(o.x + 9, y0 + 2, o.z + 8), 'air'); // a doorway
      await lt.set(v(o.x + 5, y0 + 1, o.z + 9), 'torch', { torch_facing_direction: 'top' });
      await read('pillars', o, v(o.x + 18, y0 + 4, o.z + 18));
    }
    // 3. tunnels 1 x 1 x 12 in stone, a torch at the start, one block of a material 4 along
    const tunnels = async (name: string, o: Vec3, rows: { at0?: [string, Record<string, string | number | boolean>]; at4?: [string, Record<string, string | number | boolean>] }[]): Promise<void> => {
      const n = rows.length;
      await lt.fill(v(o.x - 1, y0, o.z - 1), v(o.x + 12, y0 + 2, o.z + 2 * n - 1), 'stone');
      for (let i = 0; i < n; i++) {
        const z = o.z + 2 * i;
        await lt.fill(v(o.x, y0 + 1, z), v(o.x + 11, y0 + 1, z), 'air');
        const r = rows[i]!;
        const s0 = r.at0 ?? ['torch', { torch_facing_direction: 'top' }];
        await put(v(o.x, y0 + 1, z), s0[0], s0[1]);
        if (r.at4) await put(v(o.x + 4, y0 + 1, z), r.at4[0], r.at4[1]);
      }
      await read(name, v(o.x - 1, y0, o.z - 1), v(o.x + 12, y0 + 2, o.z + 2 * n - 1));
    };
    if (want('materials')) {
      const mats: [string, Record<string, string | number | boolean>][] = [
        ['air', {}],
        ['glass', {}],
        ['oak_leaves', { persistent_bit: true }],
        ['water', { liquid_depth: 0 }],
        ['oak_slab', { 'minecraft:vertical_half': 'bottom' }],
        ['oak_slab', { 'minecraft:vertical_half': 'top' }],
        ['oak_stairs', { upside_down_bit: false, weirdo_direction: 0 }],
        ['oak_fence', {}],
        ['ice', {}],
        ['hopper', {}],
        ['chest', {}],
        ['glass_pane', {}],
        ['web', {}],
        ['snow_layer', { height: 3 }],
        ['farmland', {}],
        ['stone', {}],
        ['packed_ice', {}],
        ['slime', {}],
        ['tinted_glass', {}],
        ['trapdoor', {}],
        ['scaffolding', {}],
        ['dirt_path', {}],
        ['soul_sand', {}],
        ['cobblestone_wall', {}],
        ['white_carpet', {}],
        ['spruce_leaves', { persistent_bit: true }],
        ['honey_block', {}],
        ['mud', {}],
      ];
      await tunnels('materials', v(A.x + 14, y0, A.z - 38), mats.map((m) => ({ at4: m })));
    }
    if (want('sources')) {
      const srcs: [string, Record<string, string | number | boolean>][] = [
        ['torch', { torch_facing_direction: 'top' }],
        ['torch', { torch_facing_direction: 'east' }],
        ['soul_torch', { torch_facing_direction: 'top' }],
        ['redstone_torch', { torch_facing_direction: 'top' }],
        ['copper_torch', { torch_facing_direction: 'top' }],
        ['lantern', { hanging: false }],
        ['soul_lantern', { hanging: false }],
        ['glowstone', {}],
        ['sea_lantern', {}],
        ['shroomlight', {}],
        ['ochre_froglight', {}],
        ['end_rod', {}],
        ['campfire', {}],
        ['soul_campfire', {}],
        ['lit_pumpkin', {}],
        ['crying_obsidian', {}],
        ['magma', {}],
        ['enchanting_table', {}],
        ['ender_chest', {}],
        ['lit_furnace', {}],
        ['furnace', {}],
        ['amethyst_cluster', {}],
        ['glow_lichen', { multi_face_direction_bits: 1 }],
        ['brown_mushroom', {}],
        ['lit_redstone_lamp', {}],
        ['beacon', {}],
      ];
      await tunnels('sources', v(A.x + 30, y0, A.z - 38), srcs.map((s) => ({ at0: s })));
    }
    // 4. under the sky: a roof 7 x 7 on air, a closed box with one hole in its roof, a trench; at noon and at midnight
    if (want('sky')) {
      const o = v(A.x - 30, y0, A.z + 10);
      await lt.fill(v(o.x + 2, y0 + 4, o.z + 2), v(o.x + 8, y0 + 4, o.z + 8), 'stone');
      await shell(v(o.x + 11, y0, o.z + 2), v(o.x + 17, y0 + 5, o.z + 8));
      await lt.set(v(o.x + 14, y0 + 5, o.z + 5), 'air');
      await lt.fill(v(o.x + 2, y0 - 1, o.z + 12), v(o.x + 17, y0, o.z + 12), 'air'); // a trench 2 deep
      await lt.fill(v(o.x + 4, y0 + 3, o.z + 14), v(o.x + 6, y0 + 3, o.z + 16), 'glass'); // a glass roof
      await lt.fill(v(o.x + 9, y0 + 3, o.z + 14), v(o.x + 11, y0 + 3, o.z + 16), 'oak_leaves'); // leaves
      const max = v(o.x + 19, y0 + 5, o.z + 18);
      await read('sky', v(o.x, y0 - 1, o.z), max, 'noon');
      await lightCmds(['time', 'set', 'midnight']);
      await read('sky', v(o.x, y0 - 1, o.z), max, 'midnight');
      await lightCmds(['time', 'set', '23000']);
      await read('sky', v(o.x, y0 - 1, o.z), max, 'sunrise');
      await lightCmds(['time', 'set', 'noon']);
    }
    expect(scenes.length).toBeGreaterThan(0);
  }, 600_000);

  it('spawns: a dark room, a yard round a torch, floors, by day and by night', async () => {
    if (!want('spawns')) return;
    const P = { x: A.x + 256, z: A.z };
    const y0 = FLOOR;
    await teleport(bot, v(P.x + 0.5, FEET_Y + 10, P.z + 0.5));
    await sleep(3000);
    await clearArea(bot.truth, P, 60, 8);
    await teleport(bot, v(P.x + 0.5, FEET_Y, P.z + 0.5));
    // the room: 31 x 3 x 31 inside, the torch in the middle
    const R = v(P.x - 48, y0, P.z - 16);
    await shell(R, v(R.x + 32, y0 + 4, R.z + 32));
    await lt.fill(v(R.x, y0, R.z), v(R.x + 32, y0, R.z + 32), 'grass_block');
    await lt.set(v(R.x + 16, y0 + 1, R.z + 16), 'torch', { torch_facing_direction: 'top' });
    // the yard: open, the torch in the middle
    const Y = v(P.x + 16, y0, P.z - 16);
    await lt.set(v(Y.x + 16, y0 + 1, Y.z + 16), 'torch', { torch_facing_direction: 'top' });
    // the floors: a dark room of patches 5 x 5
    const F = v(P.x - 16, y0, P.z - 48);
    await shell(F, v(F.x + 32, y0 + 4, F.z + 32));
    const floors: [string, Record<string, string | number | boolean>, number][] = [
      ['grass_block', {}, 0],
      ['glass', {}, 0],
      ['oak_leaves', { persistent_bit: true }, 0],
      ['ice', {}, 0],
      ['oak_slab', { 'minecraft:vertical_half': 'bottom' }, 1],
      ['oak_slab', { 'minecraft:vertical_half': 'top' }, 0],
      ['oak_stairs', { upside_down_bit: true, weirdo_direction: 0 }, 0],
      ['white_carpet', {}, 1],
      ['snow_layer', { height: 0 }, 1],
      ['dirt_path', {}, 0],
      ['farmland', {}, 0],
      ['stone', {}, 0],
    ];
    meta.floors = [];
    for (let i = 0; i < 36; i++) {
      const [name, st, up] = floors[i % floors.length]!;
      const px = F.x + 1 + 5 * (i % 6);
      const pz = F.z + 1 + 5 * Math.floor(i / 6);
      (meta.floors as unknown[]).push({ name, states: st, up, min: v(px, y0, pz), max: v(px + 4, y0, pz + 4) });
      for (let dx = 0; dx < 5; dx++) for (let dz = 0; dz < 5; dz++) if (!(await put(v(px + dx, y0 + up, pz + dz), name, st))) break;
    }
    meta.spawnSetup = { P, R, Y, F, torchR: v(R.x + 16, y0 + 1, R.z + 16), torchY: v(Y.x + 16, y0 + 1, Y.z + 16) };
    const region = async (name: string, min: Vec3, max: Vec3): Promise<void> => {
      const s = await read(name, min, max);
      expect(s.light.light.length).toBeGreaterThan(0);
    };
    // the room's and the yard's floors and feet layers (two reads each: a box holds 4096 cells)
    await region('spawn-room', v(R.x, y0, R.z), v(R.x + 32, y0 + 2, R.z + 32));
    await region('spawn-yard', v(Y.x, y0, Y.z), v(Y.x + 32, y0 + 2, Y.z + 32));
    for (const phase of PHASES) {
      await lightCmds(['time', 'set', phase], ['kill', '@e[type=!player]']);
      await lt.spawnStart(undefined, true);
      await lightCmds(['gamerule', 'domobspawning', 'true']);
      const t0 = Date.now();
      while (Date.now() - t0 < SPAWN_S * 1000) {
        await sleep(5000);
        await bot.truth.clearAround(v(P.x, FEET_Y, P.z), 120);
      }
      await lightCmds(['gamerule', 'domobspawning', 'false']);
      const got = await lt.spawnStop();
      spawns = spawns.concat(got.map((s) => ({ ...s, phase })));
      meta[`spawns-${phase}`] = got.length;
      save();
    }
    expect(spawns.length).toBeGreaterThan(0);
  }, 1_800_000);
});
