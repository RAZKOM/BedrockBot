// e2e (tag @bds), Track RF26 (Realm check 27: 7 torches refused on grass_path), docs/light.md "Torch supports": which
// blocks take a torch on BDS. The bot in survival clicks a torch onto the top of each block (a floor torch) and onto
// the side of each block set on a stone pedestal (a wall torch: no floor under the torch's cell), then the server's
// block is read back (truth:blockstates). The planner's rule (plan.ts torchFloor and wallBlock) must say the same of
// every block measured: a floor it plans takes the torch, a floor it leaves out does not, and a wall it plans takes one.
// Out: LIGHT_SUPPORT_OUT (default .work/rf26/support.json under the worktree): every block's floor and wall result.
// Run: BDS_E2E=1 pnpm --filter bot exec vitest run --project e2e light-support --silent=false (bds-light, light-env.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { torchFloor, torchPost, wallBlock } from '../../src/skills/light/plan.ts';
import { LightTruth, lightCmds } from './light-truth.ts';
import { E2E, FEET_Y, clearArea, privateArea, startBuildBot, teleport, type BuildBot } from './build-truth.ts';

const OUT = process.env.LIGHT_SUPPORT_OUT ?? fileURLToPath(new URL('../../../.work/rf26/support.json', import.meta.url));
const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** The blocks measured: a name, its states (`state=value` as truth:setblock takes them) and a label. */
export const SUPPORTS: readonly { label: string; name: string; states?: Record<string, string | number | boolean> }[] = [
  ...['stone', 'cobblestone', 'dirt', 'grass_block', 'coarse_dirt', 'podzol', 'mycelium', 'dirt_with_roots', 'moss_block', 'sand', 'gravel', 'red_sand', 'clay', 'oak_planks', 'oak_log', 'stone_bricks', 'deepslate', 'cobbled_deepslate', 'sandstone', 'smooth_stone', 'white_wool', 'white_concrete', 'white_concrete_powder', 'hardened_clay', 'obsidian', 'netherrack', 'end_stone', 'quartz_block', 'bone_block', 'dried_kelp_block', 'bamboo_block', 'hay_block', 'pumpkin', 'carved_pumpkin', 'melon_block', 'sponge', 'iron_block', 'coal_block', 'redstone_block', 'glowstone', 'sea_lantern', 'shroomlight', 'magma', 'calcite', 'tuff', 'amethyst_block', 'dripstone_block', 'basalt', 'blackstone', 'crimson_nylium', 'nether_wart_block', 'sculk', 'honeycomb_block', 'bookshelf', 'crafting_table', 'barrel', 'furnace', 'jukebox', 'noteblock', 'observer', 'target', 'piston', 'beacon', 'mob_spawner', 'bedrock'].map((name) => ({ label: name, name })),
  ...['grass_path', 'farmland', 'soul_sand', 'soul_soil', 'mud', 'packed_mud', 'mud_bricks', 'mangrove_roots', 'muddy_mangrove_roots', 'glass', 'tinted_glass', 'white_stained_glass', 'glass_pane', 'iron_bars', 'ice', 'packed_ice', 'blue_ice', 'snow', 'honey_block', 'slime', 'scaffolding', 'chest', 'ender_chest', 'undyed_shulker_box', 'hopper', 'composter', 'cauldron', 'lectern', 'enchanting_table', 'stonecutter_block', 'smithing_table', 'daylight_detector', 'white_carpet', 'moss_carpet', 'campfire', 'oak_fence', 'cobblestone_wall', 'oak_double_slab'].map((name) => ({ label: name, name })),
  { label: 'oak_leaves', name: 'oak_leaves', states: { persistent_bit: true } },
  { label: 'azalea_leaves', name: 'azalea_leaves', states: { persistent_bit: true } },
  { label: 'snow_layer 1', name: 'snow_layer', states: { height: 0 } },
  { label: 'oak_slab top', name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } },
  { label: 'oak_slab bottom', name: 'oak_slab', states: { 'minecraft:vertical_half': 'bottom' } },
  { label: 'smooth_stone_slab top', name: 'smooth_stone_slab', states: { 'minecraft:vertical_half': 'top' } },
  { label: 'smooth_stone_slab bottom', name: 'smooth_stone_slab', states: { 'minecraft:vertical_half': 'bottom' } },
  { label: 'oak_stairs', name: 'oak_stairs', states: { upside_down_bit: false, weirdo_direction: 0 } },
  { label: 'oak_stairs upside down', name: 'oak_stairs', states: { upside_down_bit: true, weirdo_direction: 0 } },
  { label: 'oak_trapdoor top', name: 'trapdoor', states: { upside_down_bit: true, open_bit: false, direction: 0 } },
  { label: 'oak_trapdoor bottom', name: 'trapdoor', states: { upside_down_bit: false, open_bit: false, direction: 0 } },
];

interface Result {
  label: string;
  /** The block the server holds there after the setblock (its name). */
  block: string;
  floor: { ok: boolean; reason?: string; got: string };
  wall: { ok: boolean; reason?: string; got: string };
  /** The planner's say: a floor torch goes on it, a wall torch goes on it. */
  plan: { floor: boolean; wall: boolean };
}

describe.skipIf(!E2E)('@bds light: torch supports (bds-light)', () => {
  let bot: BuildBot;
  let lt: LightTruth;
  const area = privateArea();
  const A = { x: area.x + 43000, z: area.z };
  const results: Result[] = [];

  beforeAll(async () => {
    bot = await startBuildBot('ls', '', {}, { at: v(A.x + 0.5, FEET_Y + 4, A.z + 0.5), settings: { autoUnload: false, autoMend: false, autoFly: false, autoRepair: false, buildResume: false, allowBreak: false, allowPlace: false } });
    lt = new LightTruth(bot.truth);
    await lightCmds(['gamerule', 'dodaylightcycle', 'false'], ['gamerule', 'domobspawning', 'false'], ['gamerule', 'randomtickspeed', '0'], ['time', 'set', 'noon'], ['difficulty', 'peaceful']);
  }, 180_000);

  afterAll(async () => {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(results, null, 1)}\n`);
    await lightCmds(['gamerule', 'randomtickspeed', '1'], ['difficulty', 'normal']).catch(() => undefined);
    await bot?.truth.ok('clear', [bot.name]).catch(() => undefined);
    await bot?.stop();
  });

  it('every block measured: the server takes a torch where the planner plans one, and only there', async () => {
    const mob = bot.built.mobility!;
    const torches = (): number => mob.world.inventory.slots.reduce((n, s) => n + (s?.name.replace(/^minecraft:/, '') === 'torch' ? s.count : 0), 0);
    await lightCmds(['gamemode', 'survival', bot.name], ['clear', bot.name], ['give', bot.name, 'torch', '64']);
    const read = async (p: Vec3): Promise<string> => {
      const s = await lt.states(p, p);
      const pal = s.palette[s.runs[0]![0]]!;
      const f = pal.states.torch_facing_direction;
      return `${pal.typeId.replace(/^minecraft:/, '')}${f !== undefined ? ` ${String(f)}` : ''}`;
    };
    // rows of ROW blocks, 3 apart, each row's ground cleared when the bot gets there
    const ROW = 12;
    for (const [i, s] of SUPPORTS.entries()) {
      const x = A.x + (i % ROW) * 3;
      const z = A.z + Math.floor(i / ROW) * 10;
      if (i % ROW === 0) {
        await teleport(bot, v(A.x + 18.5, FEET_Y + 2, z + 2.5));
        await clearArea(bot.truth, { x: A.x + 18, z: z + 2 }, 20, 6);
      }
      const floorAt = v(x, FEET_Y, z); // the floor torch over it, on the ground
      const wallAt = v(x, FEET_Y + 1, z + 4); // on a stone pedestal; its torch south of it, no floor under the torch
      // (a name this server does not know is left out, said)
      const known = await lt.set(floorAt, s.name, s.states ?? {}).then(
        () => true,
        (e: unknown) => (console.log(`[rf26] ${s.label}: not set (${e instanceof Error ? e.message.slice(0, 120) : String(e)})`), false),
      );
      if (!known) continue;
      await lt.set(v(x, FEET_Y, z + 4), 'stone');
      await lt.set(wallAt, s.name, s.states ?? {});
      if (torches() < 4) await lightCmds(['give', bot.name, 'torch', '64']);
      await teleport(bot, v(x + 0.5, FEET_Y, z + 2.5));
      const fr = await mob.skills.place(v(x, FEET_Y + 1, z), { item: 'torch', face: 'up', jump: false, sneak: true });
      await mob.loop.waitTicks(4);
      const wr = await mob.skills.place(v(x, FEET_Y + 1, z + 5), { item: 'torch', face: 'south', jump: false, sneak: true });
      await mob.loop.waitTicks(4);
      const block = (await read(floorAt)).split(' ')[0]!;
      const b = mob.world.blockAt(floorAt);
      const r: Result = {
        label: s.label,
        block,
        floor: { ok: fr.ok, ...(fr.ok ? {} : { reason: fr.reason }), got: await read(v(x, FEET_Y + 1, z)) },
        wall: { ok: wr.ok, ...(wr.ok ? {} : { reason: wr.reason }), got: await read(v(x, FEET_Y + 1, z + 5)) },
        plan: { floor: !!b && torchFloor(b), wall: !!b && wallBlock(b) },
      };
      results.push(r);
      console.log(`[rf26] ${s.label} (${block}): floor ${r.floor.got}${r.floor.reason ? ` (${r.floor.reason})` : ''}, wall ${r.wall.got}${r.wall.reason ? ` (${r.wall.reason})` : ''}; planned floor ${r.plan.floor}, wall ${r.plan.wall}`);
    }
    // the planner never plans a torch the server refuses (the Realm's grass_path) ...
    const floorTook = (r: Result): boolean => r.floor.got === 'torch top';
    const wallTook = (r: Result): boolean => r.wall.got === 'torch north';
    expect(results.filter((r) => r.plan.floor && !floorTook(r)).map((r) => r.label)).toEqual([]);
    expect(results.filter((r) => r.plan.wall && !wallTook(r)).map((r) => r.label)).toEqual([]);
    // ... and the floors the server takes are planned (a fence and a wall are posts: planned as `post`, apart)
    // (a post is planned as a post; a hopper is a machine no torch goes next to: plan.ts `MACHINE`)
    expect(results.filter((r) => !r.plan.floor && floorTook(r) && !torchPost({ name: r.block }) && r.block !== 'hopper').map((r) => r.label)).toEqual([]);
  }, 1_200_000);
});
