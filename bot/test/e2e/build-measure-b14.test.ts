// e2e (tag @bds), Track B14 (docs/build.md "Every block of a file", decision 0140): the measurements behind the
// placements the builder learned in Track B14, on BDS with raw clicks (build-probe.ts): a click on an interactive block
// while sneaking, end rods without a holder, string, vines, coral fans, a candle on a cake, banners, water from buckets
// and bubble columns. One skills-level bot stands still; every trial sets its blocks with truth commands, clicks, and
// reads the server's blocks back. The raw table goes to .work/b14/measure-<stamp>.txt. Gated by BUILD_MEASURE_B14=1 on
// top of BDS_E2E=1 (not part of the gate); BUILD_MEASURE_ONLY=<regexp> runs the groups it matches.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { BlockFace } from '../../src/skills/place/face.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { buildCmd, E2E, FEET_Y, prepareServer, privateArea } from './build-truth.ts';
import { connectProbeBot, truthOk, type ProbeBot } from './build-probe.ts';

const MEASURE = E2E && process.env.BUILD_MEASURE_B14 === '1';
const OUT = fileURLToPath(new URL('../../../.work/b14/', import.meta.url));
const ONLY = process.env.BUILD_MEASURE_ONLY ? new RegExp(process.env.BUILD_MEASURE_ONLY) : undefined;
const want = (group: string): boolean => !ONLY || ONLY.test(group);

/** The cell a click on face `f` of a block places into, relative to that block. */
const DIR: Record<BlockFace, Vec3> = { up: { x: 0, y: 1, z: 0 }, down: { x: 0, y: -1, z: 0 }, east: { x: 1, y: 0, z: 0 }, west: { x: -1, y: 0, z: 0 }, south: { x: 0, y: 0, z: 1 }, north: { x: 0, y: 0, z: -1 } };
const SIDES: BlockFace[] = ['east', 'west', 'north', 'south'];
const plus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
type St = Record<string, string | number | boolean>;

describe.skipIf(!MEASURE)('@bds build: measure the placements of Track B14', () => {
  const area = privateArea();
  let bot: ProbeBot | undefined;
  const rows: string[] = [];
  const stand: Vec3 = { x: area.x + 0.5, y: FEET_Y, z: area.z + 0.5 };
  /** The holder's cell: two east of the bot, one up (a cobblestone post under it). */
  const H: Vec3 = { x: area.x + 2, y: FEET_Y + 1, z: area.z };
  const lo: Vec3 = { x: area.x - 4, y: FEET_Y, z: area.z - 5 };
  const hi: Vec3 = { x: area.x + 8, y: FEET_Y + 6, z: area.z + 5 };
  let opened: { id: number; type: string } | undefined;

  /** BUILD_MEASURE_LOG=<file>: every row appended as it comes (the table itself is written at the end). */
  const LOG = process.env.BUILD_MEASURE_LOG;
  const note = (group: string, what: string, result: string): void => {
    rows.push(`${group.padEnd(12)} ${what.padEnd(64)} -> ${result}`);
    if (LOG) appendFileSync(LOG, `${rows[rows.length - 1]!}\n`);
  };
  const set = (p: Vec3, name: string, st: St = {}): Promise<unknown> => truthOk(bot!.truth, 'setblock', [p.x, p.y, p.z, name, ...Object.entries(st).map(([k, v]) => `${k}=${String(v)}`)]);
  const fill = (a: Vec3, b: Vec3, name: string): Promise<unknown> => truthOk(bot!.truth, 'fill', [a.x, a.y, a.z, b.x, b.y, b.z, name]);
  const wipe = async (): Promise<void> => {
    await fill(lo, hi, 'air');
    await fill({ x: lo.x, y: FEET_Y - 1, z: lo.z }, { x: hi.x, y: FEET_Y - 1, z: hi.z }, 'grass_block');
  };
  const read = async (p: Vec3): Promise<string> => {
    const blk = await bot!.block(p);
    const st = Object.entries(blk.states)
      .map(([k, v]) => `${k.replace(/^minecraft:/, 'mc:')}=${String(v)}`)
      .join(',');
    return `${blk.typeId.replace(/^minecraft:/, '')}{${st}}`;
  };
  const ticks = (n: number): Promise<void> => bot!.loop.waitTicks(n);
  const sneak = async (on: boolean): Promise<void> => {
    bot!.loop.setCommand({ sneak: on });
    await ticks(6);
  };
  const held = (): string => {
    const inv = bot!.world.inventory;
    return inv.slots.filter(Boolean).map((s) => `${s!.name}${s!.metadata ? `/${s!.metadata}` : ''}x${s!.count}`).join(' ');
  };
  /** Close a window a click opened (a container, a table). */
  const closeOpen = async (): Promise<string> => {
    await ticks(4);
    const o = opened;
    if (!o) return '';
    bot!.containers.close(o.id, o.type);
    opened = undefined;
    await ticks(6);
    return ` (opened a ${o.type} window)`;
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await connectProbeBot('B14');
    bot.containers.onOpen((c) => {
      opened = { id: c.id, type: c.type };
    });
    await bot.teleport(stand, -90);
    await fill({ x: lo.x, y: FEET_Y - 3, z: lo.z }, { x: hi.x, y: FEET_Y - 2, z: hi.z }, 'dirt');
    await wipe();
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await wipe().catch(() => undefined);
      await bot.close();
    }
    mkdirSync(OUT, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(`${OUT}measure-${stamp}.txt`, rows.join('\n') + '\n');
    console.log(`[build-measure-b14] ${rows.length} rows -> ${OUT}measure-${stamp}.txt`);
  }, 60_000);

  // 1. a click on an interactive block: with the sneak key it places against it, without it the block is used
  it.skipIf(!want('sneak'))('sneak: a click on a block whose click does something', async () => {
    const b = bot!;
    const holders: [string, St?][] = [
      ['cauldron'], ['crafter'], ['smithing_table'], ['crafting_table'], ['furnace'], ['smoker'], ['blast_furnace'], ['barrel'], ['chest'], ['trapped_chest'], ['ender_chest'],
      ['white_shulker_box'], ['undyed_shulker_box'], ['hopper'], ['dispenser'], ['dropper'], ['anvil'], ['enchanting_table'], ['loom'], ['stonecutter_block'], ['grindstone'],
      ['cartography_table'], ['brewing_stand'], ['beacon'], ['noteblock'], ['unpowered_repeater'], ['unpowered_comparator'], ['daylight_detector'], ['cake'], ['bell'], ['lectern'],
      ['composter'], ['jukebox'], ['respawn_anchor'], ['fence_gate'], ['trapdoor'], ['trapdoor', { upside_down_bit: true }], ['pale_oak_trapdoor', { upside_down_bit: true }],
      ['iron_trapdoor', { upside_down_bit: true }], ['wooden_button', { facing_direction: 1 }], ['cherry_button', { facing_direction: 1 }], ['stone_button', { facing_direction: 1 }],
      ['lever', { lever_direction: 'up_north_south' }], ['flower_pot'], ['decorated_pot'], ['chiseled_bookshelf'], ['oak_shelf'], ['bed'], ['tripwire_hook', { direction: 3 }],
      ['fletching_table'], ['bookshelf'],
    ];
    const list = process.env.BUILD_MEASURE_HOLDERS ? holders.filter(([n]) => new RegExp(process.env.BUILD_MEASURE_HOLDERS!).test(n)) : holders;
    const T = plus(H, DIR.up);
    for (const [name, st] of list) {
      for (const key of [true, false]) {
        await wipe();
        await set({ x: H.x, y: H.y - 1, z: H.z }, 'cobblestone');
        if (name === 'tripwire_hook') await set(plus(H, { x: -1, y: 0, z: 0 }), 'cobblestone');
        let setOk = '';
        try {
          await set(H, name, st ?? {});
        } catch (e) {
          setOk = `setblock failed: ${String(e).slice(0, 80)}`;
        }
        if (setOk) {
          note('sneak', `${name} ${JSON.stringify(st ?? {})}`, setOk);
          break;
        }
        await b.loadout([['cobblestone', 8]]);
        await ticks(4);
        const before = await read(H);
        await sneak(key);
        await b.click(H, 'up', { item: 'cobblestone' });
        const win = await closeOpen();
        await sneak(false);
        const t = await read(T);
        const after = await read(H);
        note('sneak', `${name} ${JSON.stringify(st ?? {})} top, cobblestone, sneak ${key ? 'on' : 'off'}`, `${t.startsWith('cobblestone') ? 'PLACED' : `not placed (${t})`}${win}${after !== before ? `; the holder ${before} became ${after}` : ''}; left ${held()}`);
      }
    }
  }, 1_800_000);

  // 2. the file's own pairs: the block that goes on the interactive holder, placed with the sneak key
  it.skipIf(!want('pairs'))('pairs: what the file hangs on interactive blocks', async () => {
    const b = bot!;
    const pairs: { holder: string; st?: St; face: BlockFace; item: string; give?: string }[] = [
      { holder: 'cauldron', face: 'east', item: 'jungle_sign' },
      { holder: 'cauldron', face: 'east', item: 'pale_oak_sign' },
      { holder: 'cauldron', st: { fill_level: 6, cauldron_liquid: 'water' }, face: 'east', item: 'jungle_sign' },
      { holder: 'crafter', face: 'up', item: 'gray_carpet' },
      { holder: 'smithing_table', face: 'up', item: 'gray_carpet' },
      { holder: 'pale_oak_trapdoor', st: { upside_down_bit: true }, face: 'up', item: 'flower_pot' },
      { holder: 'pale_oak_trapdoor', st: { upside_down_bit: false }, face: 'up', item: 'flower_pot' },
      { holder: 'cherry_button', st: { facing_direction: 1 }, face: 'up', item: 'end_rod' },
      { holder: 'tripwire_hook', st: { direction: 3 }, face: 'up', item: 'end_rod' },
      { holder: 'tripwire_hook', st: { direction: 3 }, face: 'up', item: 'cobblestone' },
      { holder: 'chest', face: 'up', item: 'gray_carpet' },
      { holder: 'oak_shelf', face: 'east', item: 'jungle_sign' },
    ];
    for (const p of pairs) {
      for (const key of [true, false]) {
        await wipe();
        await set({ x: H.x, y: H.y - 1, z: H.z }, 'cobblestone');
        if (p.holder === 'tripwire_hook') await set(plus(H, { x: -1, y: 0, z: 0 }), 'cobblestone');
        await set(H, p.holder, p.st ?? {});
        await b.loadout([[p.item, 4]]);
        await ticks(4);
        const before = await read(H);
        await sneak(key);
        await b.click(H, p.face, { item: p.item });
        const win = await closeOpen();
        await sneak(false);
        const T = plus(H, DIR[p.face]);
        const t = await read(T);
        await ticks(40);
        const later = await read(T);
        const after = await read(H);
        note('pairs', `${p.item} on ${p.holder} ${JSON.stringify(p.st ?? {})} face ${p.face}, sneak ${key ? 'on' : 'off'}`, `${t}${later !== t ? `; 2 s later ${later}` : ''}${win}${after !== before ? `; the holder ${before} became ${after}` : ''}; left ${held()}`);
      }
    }
  }, 900_000);

  // 3. end rods: the facing from the face clicked, and that nothing has to hold them
  it.skipIf(!want('rod'))('rod: an end rod stays without its holder', async () => {
    const b = bot!;
    for (const face of ['up', 'down', ...SIDES] as BlockFace[]) {
      await wipe();
      // the support so that the rod lands in H's cell
      const S = plus(H, { x: -DIR[face].x, y: -DIR[face].y, z: -DIR[face].z });
      await set(S, 'cobblestone');
      await b.loadout([['end_rod', 4]]);
      await ticks(4);
      await b.click(S, face, { item: 'end_rod' });
      const t = await read(H);
      await set(S, 'air');
      await ticks(40);
      const later = await read(H);
      note('rod', `end_rod on the ${face} face, then the holder removed`, `${t}; 2 s after the holder went: ${later}`);
    }
    // a second rod on the first (the rods of a pair hold each other in a file)
    await wipe();
    const S = plus(H, { x: 0, y: 0, z: 1 });
    await set(S, 'cobblestone');
    await b.loadout([['end_rod', 4]]);
    await ticks(4);
    await b.click(S, 'north', { item: 'end_rod' });
    const a = await read(H);
    await set(S, 'air');
    await ticks(10);
    await b.click(H, 'south', { item: 'end_rod' });
    const second = await read(S);
    note('rod', 'a rod on the north face of a block, the block removed, a second rod on the first one\'s south face', `first ${a}; second ${second}; first now ${await read(H)}`);
  }, 600_000);

  // 4. string: trip_wire, where it can go, and that nothing has to hold it
  it.skipIf(!want('string'))('string: trip_wire from string', async () => {
    const b = bot!;
    for (const [holder, face] of [['cobblestone', 'up'], ['white_carpet', 'up'], ['cobblestone', 'east'], ['cobblestone', 'down']] as [string, BlockFace][]) {
      await wipe();
      const S = plus(H, { x: -DIR[face].x, y: -DIR[face].y, z: -DIR[face].z });
      if (holder === 'white_carpet') await set({ x: S.x, y: S.y - 1, z: S.z }, 'cobblestone');
      await set(S, holder);
      await b.loadout([['string', 8]]);
      await ticks(4);
      await b.click(S, face, { item: 'string' });
      const t = await read(H);
      // one more on the first one's top (a file stacks them)
      await b.click(H, 'up', { item: 'string' });
      const above = await read(plus(H, DIR.up));
      await set(S, 'air');
      await ticks(40);
      note('string', `string on the ${face} face of ${holder}; one more on its top; the holder removed`, `${t}; above ${above}; 2 s after the holder went: ${await read(H)} / above ${await read(plus(H, DIR.up))}`);
    }
  }, 600_000);

  // 5. vines: one face a click; a second face; under a block; on leaves; what holds them
  it.skipIf(!want('vine'))('vine: a face a click', async () => {
    const b = bot!;
    for (const holder of ['cobblestone', 'azalea_leaves', 'glass', 'oak_slab']) {
      for (const face of SIDES) {
        await wipe();
        const S = plus(H, { x: -DIR[face].x, y: 0, z: -DIR[face].z });
        await set(S, holder);
        await b.loadout([['vine', 8]]);
        await ticks(4);
        await b.click(S, face, { item: 'vine' });
        const t = await read(H);
        await ticks(40);
        note('vine', `vine on the ${face} face of ${holder}`, `${t}; 2 s later ${await read(H)}`);
        if (holder !== 'cobblestone') break;
      }
    }
    // a second face into the same cell
    await wipe();
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'cobblestone');
    await set(plus(H, { x: 0, y: 0, z: -1 }), 'cobblestone');
    await b.loadout([['vine', 8]]);
    await ticks(4);
    await b.click(plus(H, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    const one = await read(H);
    await b.click(plus(H, { x: 0, y: 0, z: -1 }), 'south', { item: 'vine' });
    const two = await read(H);
    await b.click(H, 'up', { item: 'vine' });
    note('vine', 'a vine on the west block, then one on the north block into the same cell, then a click on the vine itself', `${one}; then ${two}; then ${await read(H)}; left ${held()}`);
    // under a block; and a vine whose holder goes while a vine hangs over it
    await wipe();
    await set(plus(H, DIR.up), 'cobblestone');
    await b.loadout([['vine', 8]]);
    await ticks(4);
    await b.click(plus(H, DIR.up), 'down', { item: 'vine' });
    note('vine', 'vine on the bottom face of a block', await read(H));
    await wipe();
    const top = plus(H, DIR.up);
    await set(plus(top, { x: -1, y: 0, z: 0 }), 'cobblestone');
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'cobblestone');
    await b.click(plus(top, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    await b.click(plus(H, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    const pair = `${await read(top)} over ${await read(H)}`;
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'air');
    await ticks(60);
    note('vine', 'two vines one over the other on two blocks, the lower block removed', `${pair}; 3 s later the lower one: ${await read(H)}`);
  }, 600_000);

  // 5b. every face of the blocks that take what the hand holds (a shelf, a decorated pot, a chiseled bookshelf), with
  // the sneak key and without; a wall fan on every side; a carpet, a sign and string on a few more holders
  it.skipIf(!want('faces'))('faces: the blocks that take the item in the hand, by face', async () => {
    const b = bot!;
    for (const [holder, st] of [['oak_shelf', { 'minecraft:cardinal_direction': 'east' }], ['decorated_pot', {}], ['chiseled_bookshelf', { direction: 3 }], ['lectern', {}], ['composter', {}], ['jukebox', {}]] as [string, St][]) {
      for (const face of ['up', 'east', 'west', 'north'] as BlockFace[]) {
        for (const key of [true, false]) {
          await wipe();
          await set({ x: H.x, y: H.y - 1, z: H.z }, 'cobblestone');
          await set(H, holder, st);
          await b.loadout([['smooth_quartz', 8]]);
          await ticks(4);
          const before = await read(H);
          await sneak(key);
          await b.click(H, face, { item: 'smooth_quartz' });
          const win = await closeOpen();
          await sneak(false);
          const t = await read(plus(H, DIR[face]));
          const after = await read(H);
          note('faces', `${holder} ${face} face, smooth_quartz, sneak ${key ? 'on' : 'off'}`, `${t.startsWith('smooth_quartz') ? 'PLACED' : `not placed (${t})`}${win}${after !== before ? `; the holder ${before} became ${after}` : ''}; left ${held() || 'nothing'}`);
        }
      }
    }
    for (const item of ['dead_brain_coral_fan', 'dead_fire_coral_fan']) {
      for (const face of SIDES) {
        await wipe();
        const S = plus(H, { x: -DIR[face].x, y: 0, z: -DIR[face].z });
        await set(S, 'cobblestone');
        await b.loadout([[item, 4]]);
        await ticks(4);
        await b.click(S, face, { item });
        const t = await read(H);
        await set(S, 'air');
        await ticks(40);
        note('faces', `${item} on the ${face} face; the holder removed`, `${t}; 2 s after: ${await read(H)}`);
      }
    }
    // a floor fan: what holds it (a slab, glass, leaves), and that it goes when its floor goes
    for (const holder of ['cobblestone', 'glass', 'azalea_leaves', 'oak_slab', 'smooth_quartz_stairs']) {
      await wipe();
      const S = { x: H.x, y: H.y - 1, z: H.z };
      await set(S, holder);
      await b.loadout([['dead_brain_coral_fan', 4]]);
      await ticks(4);
      await b.click(S, 'up', { item: 'dead_brain_coral_fan' });
      const t = await read(H);
      await set(S, 'air');
      await ticks(40);
      note('faces', `dead_brain_coral_fan on the top of ${holder}; the holder removed`, `${t}; 2 s after: ${await read(H)}`);
    }
    // a vine placed on a scaffold block under a vine, the scaffold removed
    await wipe();
    const top = plus(H, DIR.up);
    await set(plus(top, { x: -1, y: 0, z: 0 }), 'cobblestone');
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'dirt');
    await b.loadout([['vine', 8]]);
    await ticks(4);
    await b.click(plus(top, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    await b.click(plus(H, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    const pair = `${await read(top)} over ${await read(H)}`;
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'air');
    await ticks(200);
    note('faces', 'a vine under a vine, placed on a block that is then removed', `${pair}; 10 s later ${await read(top)} over ${await read(H)}`);
    // a vine with nothing behind it and no vine over it
    await wipe();
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'dirt');
    await b.click(plus(H, { x: -1, y: 0, z: 0 }), 'east', { item: 'vine' });
    const lone = await read(H);
    await set(plus(H, { x: -1, y: 0, z: 0 }), 'air');
    await ticks(200);
    note('faces', 'a vine alone, its block removed', `${lone}; 10 s later ${await read(H)}`);
  }, 1_200_000);

  // 5c. a vine under a vine: clicked on the upper vine (its bottom, its side), on a vine beside it, with the sneak key too
  it.skipIf(!want('hang'))('hang: a vine under or beside a vine', async () => {
    const b = bot!;
    const top = plus(H, DIR.up);
    const west = (p: Vec3): Vec3 => plus(p, { x: -1, y: 0, z: 0 });
    for (const [what, at, face] of [['the bottom face of the vine over it', top, 'down'], ['the east face of the vine over it', top, 'east'], ['the west face of the vine over it', top, 'west'], ['the top face of the block under it', plus(H, DIR.down), 'up']] as [string, Vec3, BlockFace][]) {
      for (const key of [false, true]) {
        await wipe();
        await set(west(top), 'cobblestone');
        await set(plus(H, DIR.down), 'cobblestone');
        await b.loadout([['vine', 8]]);
        await ticks(4);
        await b.click(west(top), 'east', { item: 'vine' });
        const upper = await read(top);
        await sneak(key);
        await b.click(at, face, { item: 'vine' });
        await sneak(false);
        const t = await read(H);
        await ticks(100);
        note('hang', `a vine (${upper}) and a click on ${what}, sneak ${key ? 'on' : 'off'}`, `under it ${t}; 5 s later ${await read(H)}; the upper ${await read(top)}; left ${held()}`);
      }
    }
    // beside a vine: the east face of a vine block
    await wipe();
    await set(west(H), 'cobblestone');
    await b.loadout([['vine', 8]]);
    await ticks(4);
    await b.click(west(H), 'east', { item: 'vine' });
    await b.click(H, 'east', { item: 'vine' });
    note('hang', 'a vine, then a click on its east face', `${await read(H)} and east of it ${await read(plus(H, DIR.east))}`);
    // two vines side by side under two vines, the inner holder a vine: do they stay
    await wipe();
    await set(west(top), 'cobblestone');
    await set(west(H), 'cobblestone');
    await b.click(west(top), 'east', { item: 'vine' });
    await b.click(west(H), 'east', { item: 'vine' });
    await set(west(H), 'air');
    await ticks(100);
    note('hang', 'a vine under a vine, its own block removed: 5 s later', `${await read(top)} over ${await read(H)}`);
  }, 600_000);

  // 5d. bubble columns in a pool: water that flows over soul sand, a source that forms there by itself, a bucket on
  // it, and whether a bubble column counts as a source for the cell beside it
  it.skipIf(!want('bubble'))('bubble: soul sand under a pool', async () => {
    const b = bot!;
    const base = { x: area.x + 2, y: FEET_Y, z: area.z };
    const cell = (dz: number): Vec3 => ({ x: base.x, y: base.y, z: base.z + dz });
    const floorOf = (dz: number): Vec3 => ({ x: base.x, y: base.y - 1, z: base.z + dz });
    const trough = async (soul: number[]): Promise<void> => {
      await wipe();
      await fill({ x: base.x - 1, y: base.y - 1, z: base.z - 3 }, { x: base.x + 1, y: base.y, z: base.z + 3 }, 'stone');
      for (const dz of [-1, 0, 1]) {
        await set(cell(dz), 'air');
        await set(floorOf(dz), soul.includes(dz) ? 'soul_sand' : 'stone');
      }
    };
    const row = async (): Promise<string> => `${await read(cell(-1))} | ${await read(cell(0))} | ${await read(cell(1))}`;
    // soul sand under the middle: sources poured at both ends, the middle fills by itself
    await trough([0]);
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(-1), 'up', { item: 'water_bucket' });
    await ticks(20);
    const one = await row();
    await b.click(floorOf(1), 'up', { item: 'water_bucket' });
    await ticks(60);
    const two = await row();
    await ticks(200);
    note('bubble', 'soul sand under the middle of three cells, a source poured at each end', `after the first ${one}; 3 s after the second ${two}; 10 s later ${await row()}`);
    // a full bucket on the soul sand under that middle cell (it holds a source or flowing water)
    await b.loadout([['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(0), 'up', { item: 'water_bucket' });
    await ticks(40);
    note('bubble', 'then a full bucket on the soul sand (its top face)', `${await row()}; left ${held()}`);
    // the empty bucket on the middle cell, then the full one on the soul sand at once
    await b.loadout([['bucket', 1]]);
    await ticks(4);
    await b.click(cell(0), 'up', { item: 'bucket' });
    await ticks(2);
    const took = `${await row()}; left ${held()}`;
    await b.click(floorOf(0), 'up', { item: 'water_bucket' });
    await ticks(40);
    note('bubble', 'then the empty bucket on the middle cell and the full one back on the soul sand 2 ticks later', `taken: ${took}; poured: ${await row()}; left ${held()}`);
    // the soul sand set under water that is there already
    await trough([]);
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(-1), 'up', { item: 'water_bucket' });
    await b.click(floorOf(1), 'up', { item: 'water_bucket' });
    await ticks(60);
    const before = await row();
    await set(floorOf(0), 'soul_sand');
    await ticks(40);
    note('bubble', 'three sources over stone, then soul sand set under the middle', `${before}; 2 s after ${await row()}`);
    // a bubble column and a source with a cell between: does the cell fill
    await trough([-1]);
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(-1), 'up', { item: 'water_bucket' });
    await ticks(10);
    await b.click(floorOf(1), 'up', { item: 'water_bucket' });
    await ticks(80);
    note('bubble', 'a bucket on soul sand at one end, a bucket on stone at the other: the cell between', await row());
  }, 600_000);

  // 6. coral fans: dead ones on a floor and a wall, a living one out of water
  it.skipIf(!want('coral'))('coral: fans', async () => {
    const b = bot!;
    for (const item of ['dead_brain_coral_fan', 'dead_horn_coral_fan', 'brain_coral_fan']) {
      for (const face of ['up', 'east', 'north', 'down'] as BlockFace[]) {
        for (const yaw of face === 'up' ? [0, -90] : [-90]) {
          await wipe();
          const S = plus(H, { x: -DIR[face].x, y: -DIR[face].y, z: -DIR[face].z });
          await set(S, 'cobblestone');
          await b.loadout([[item, 4]]);
          await ticks(4);
          await b.click(S, face, { item, view: { yaw, pitch: 30 } });
          const t = await read(H);
          await ticks(100);
          const later = await read(H);
          note('coral', `${item} on the ${face} face, view ${yaw}`, `${t}${later !== t ? `; 5 s later ${later}` : '; the same 5 s later'}; left ${held()}`);
        }
      }
    }
  }, 900_000);

  // 7. a candle on a cake
  it.skipIf(!want('cake'))('cake: a candle on a cake', async () => {
    const b = bot!;
    for (const candle of ['candle', 'white_candle']) {
      for (const food of [20, 10]) {
        for (const key of [false, true]) {
          await wipe();
          await set({ x: H.x, y: H.y - 1, z: H.z }, 'cobblestone');
          await b.loadout([['cake', 1], [candle, 4]]);
          await truthOk(b.truth, 'setfood', [b.name, food]);
          await ticks(4);
          await b.click({ x: H.x, y: H.y - 1, z: H.z }, 'up', { item: 'cake' });
          const cake = await read(H);
          await sneak(key);
          await b.click(H, 'up', { item: candle });
          await sneak(false);
          note('cake', `cake, then ${candle} on its top, food ${food}, sneak ${key ? 'on' : 'off'}`, `${cake}; then ${await read(H)}; left ${held()}`);
        }
      }
    }
    await truthOk(b.truth, 'setfood', [b.name, 20]);
  }, 600_000);

  // 8. grindstones: the attachment and the direction from the face and the view
  it.skipIf(!want('grind'))('grind: grindstones', async () => {
    const b = bot!;
    for (const face of ['up', 'down', ...SIDES] as BlockFace[]) {
      for (const yaw of [0, -90]) {
        await wipe();
        const S = plus(H, { x: -DIR[face].x, y: -DIR[face].y, z: -DIR[face].z });
        await set(S, 'cobblestone');
        await b.loadout([['grindstone', 4]]);
        await ticks(4);
        await b.click(S, face, { item: 'grindstone', view: { yaw, pitch: 0 } });
        const t = await read(H);
        await set(S, 'air');
        await ticks(40);
        note('grind', `grindstone on the ${face} face, view ${yaw}; the holder removed`, `${t}; 2 s after: ${await read(H)}`);
      }
    }
  }, 600_000);

  // 9. banners: the item, the colour, the block on a wall and on a floor
  it.skipIf(!want('banner'))('banner: banners by colour', async () => {
    const b = bot!;
    for (const [how, give] of [['banner 15', ['banner', '1', '15']], ['banner 7', ['banner', '1', '7']], ['banner 0', ['banner', '1', '0']], ['white_banner', ['white_banner', '1']]] as [string, string[]][]) {
      await wipe();
      await set(plus(H, { x: -1, y: 0, z: 0 }), 'cobblestone');
      await truthOk(b.truth, 'clear', [b.name]);
      await ticks(4);
      await buildCmd('give', b.name, ...give);
      await ticks(20);
      const inv = held();
      const name = b.world.inventory.slots.find(Boolean)?.name;
      if (!name) {
        note('banner', `/give ${how}`, 'nothing given');
        continue;
      }
      await b.click(plus(H, { x: -1, y: 0, z: 0 }), 'east', { item: name });
      const wall = await read(H);
      note('banner', `/give ${how}: ${inv}; on the east face`, `${wall}; left ${held()}`);
    }
    for (const yaw of [0, 45, 90, -90, 180]) {
      await wipe();
      await set({ x: H.x, y: H.y - 1, z: H.z }, 'cobblestone');
      await truthOk(b.truth, 'clear', [b.name]);
      await buildCmd('give', b.name, 'banner', '1', '15');
      await ticks(20);
      await b.click({ x: H.x, y: H.y - 1, z: H.z }, 'up', { item: 'banner', view: { yaw, pitch: 30 } });
      note('banner', `banner on the top face, view ${yaw}`, await read(H));
    }
    for (const face of SIDES) {
      await wipe();
      const S = plus(H, { x: -DIR[face].x, y: 0, z: -DIR[face].z });
      await set(S, 'cobblestone');
      await truthOk(b.truth, 'clear', [b.name]);
      await buildCmd('give', b.name, 'banner', '1', '15');
      await ticks(20);
      await b.click(S, face, { item: 'banner' });
      const t = await read(H);
      await set(S, 'air');
      await ticks(40);
      note('banner', `banner on the ${face} face; the holder removed`, `${t}; 2 s after: ${await read(H)}`);
    }
  }, 600_000);

  // 10. water: a bucket poured, taken back, two sources with a cell between, bubble columns
  it.skipIf(!want('water'))('water: buckets, the infinite source, bubble columns', async () => {
    const b = bot!;
    // a trough one deep: three cells in a row (z - 1, z, z + 1 at x + 2), stone all round and under
    const base = { x: area.x + 2, y: FEET_Y, z: area.z };
    const cell = (dz: number): Vec3 => ({ x: base.x, y: base.y, z: base.z + dz });
    const trough = async (floor: string, cells = [-1, 0, 1]): Promise<void> => {
      await wipe();
      await fill({ x: base.x - 1, y: base.y - 1, z: base.z - 3 }, { x: base.x + 1, y: base.y, z: base.z + 3 }, 'stone');
      for (const dz of cells) {
        await set(cell(dz), 'air');
        await set({ x: base.x, y: base.y - 1, z: base.z + dz }, floor);
      }
    };
    const floorOf = (dz: number): Vec3 => ({ x: base.x, y: base.y - 1, z: base.z + dz });
    const row = async (): Promise<string> => `${await read(cell(-1))} | ${await read(cell(0))} | ${await read(cell(1))}`;
    const model = (dz: number): string => {
      const m = b.world.blockAt(cell(dz));
      return m ? `${m.name}${JSON.stringify(m.states ?? {})}` : 'unloaded';
    };

    await trough('stone');
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(-1), 'up', { item: 'water_bucket' });
    await ticks(20);
    note('water', 'a water bucket on the floor of the first cell (top face)', `${await row()}; the bot's model: ${model(-1)} | ${model(0)} | ${model(1)}; left ${held()}`);
    await b.click(floorOf(1), 'up', { item: 'water_bucket' });
    await ticks(40);
    note('water', 'a second bucket on the third cell: a cell between two sources', `${await row()}; the bot's model: ${model(-1)} | ${model(0)} | ${model(1)}; left ${held()}`);
    // take the middle back with the empty bucket (the click on the water itself)
    await b.click(cell(0), 'up', { item: 'bucket' });
    await ticks(4);
    const took = `${await row()}; left ${held()}`;
    await ticks(40);
    note('water', 'the empty bucket on the middle cell (the water itself, top face)', `${took}; 2 s later ${await row()}`);
    // take an end cell back: does it come back
    await b.click(cell(-1), 'up', { item: 'bucket' });
    await ticks(60);
    note('water', 'the empty bucket on an end cell (one source beside it)', `3 s later ${await row()}; left ${held()}`);

    // a bucket on a side face; a bucket into flowing water
    await trough('stone');
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click({ x: base.x, y: base.y, z: base.z - 2 }, 'south', { item: 'water_bucket' });
    await ticks(30);
    const first = await row();
    await b.click(floorOf(0), 'up', { item: 'water_bucket' });
    await ticks(30);
    note('water', 'a bucket on the side face of the wall beside the first cell, then one on the floor of the second (flowing) cell', `${first}; then ${await row()}; left ${held()}`);

    // one source in a row of three: where the flow ends
    await trough('stone');
    await b.loadout([['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(0), 'up', { item: 'water_bucket' });
    await ticks(40);
    note('water', 'one bucket in the middle of three cells', await row());

    // bubble columns: soul sand and magma under a source
    for (const floor of ['soul_sand', 'magma']) {
      await trough(floor, [0]);
      await b.loadout([['water_bucket', 1]]);
      await ticks(4);
      await b.click(floorOf(0), 'up', { item: 'water_bucket' });
      await ticks(4);
      const at4 = await read(cell(0));
      await ticks(40);
      const at44 = await read(cell(0));
      const m = model(0);
      await b.click(cell(0), 'up', { item: 'bucket' });
      await ticks(20);
      note('water', `a bucket on ${floor}`, `after 4 ticks ${at4}; after 44 ${at44}; the bot's model ${m}; the empty bucket on it: ${await read(cell(0))}; left ${held()}`);
    }
    // a source over a source over soul sand: the column's height
    await trough('soul_sand', [0]);
    await fill({ x: base.x - 1, y: base.y + 1, z: base.z - 1 }, { x: base.x + 1, y: base.y + 1, z: base.z + 1 }, 'stone');
    await set({ x: base.x, y: base.y + 1, z: base.z }, 'air');
    await b.loadout([['water_bucket', 1], ['water_bucket', 1]]);
    await ticks(4);
    await b.click(floorOf(0), 'up', { item: 'water_bucket' });
    await ticks(20);
    await b.click({ x: base.x, y: base.y + 1, z: base.z - 1 }, 'south', { item: 'water_bucket' });
    await ticks(40);
    note('water', 'two sources one over the other on soul sand', `${await read(cell(0))} under ${await read({ x: base.x, y: base.y + 1, z: base.z })}; left ${held()}`);
  }, 900_000);
});
