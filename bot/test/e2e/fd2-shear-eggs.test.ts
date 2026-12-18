// e2e (tag @bds), Track FD2, docs/food.md "Shearing" and "Eggs", on bds-home (flat, peaceful, truth pack). One afk-task
// bot (walking, the CLI's wiring, settings in memory, autoFood and autoUnload off) in its own random area; home at the
// area's centre; a 7 x 7 oak-fence pen 6 blocks east with its gate shut on the north side, and in it a white sheep, a red
// one (the sheep's own `wololo` event), a lamb (`minecraft:entity_born`) and a sheared one (`minecraft:on_sheared`); a
// 5 x 5 chicken pen 10 blocks west, gate shut, two chickens.
//   shear    no shears, 2 iron ingots: `!shear` crafts a pair and shears the white and the red sheep, the wool picked up
//            (truth: white and red wool carried), the lamb and the sheared sheep left, no sheep killed, the gate shut
//   again    `!shear` again: nothing to shear, the reply says why (the lamb, the sheared ones)
//   get      a fresh red sheep: `!get red_wool 1` shears it (the obtain job's `shear 1 red` step), none killed
//   dye      red dye and white wool carried, every red sheep sheared: `!get red_wool 1` crafts it, none killed
//   eggs     14 eggs carried; 3 eggs and a brown one in the chicken pen, one egg loose by the bot: `!eggs` picks up all
//            five (truth: 18 eggs: a stack of 16 and one of 2, and the brown one), the gate shut
//   chore    autoEggs on, 2 eggs in the chicken pen: the chore picks them up by itself
// The time per sheep and per egg goes into the notes.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// FD2_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { eggCounts } from '../../src/skills/food/eggs.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const tag = Math.random().toString(36).slice(2, 7);
/** FD2_NOTES=<file>: the notes (times per sheep and per egg, the replies) appended there. */
const OUT = process.env.FD2_NOTES;

describe.skipIf(!E2E)('@bds home: shearing and eggs (Track FD2)', () => {
  const area = privateArea();
  const c = area;
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const L = {
    home: { x: c.x, y: F, z: c.z },
    /** the sheep pen: 7 x 7 from here (interior +1..+5), its gate in the middle of the north side */
    pen: { x: c.x + 6, y: F, z: c.z - 3 },
    /** the chicken pen: 5 x 5 from here (interior +1..+3), its gate in the middle of the north side */
    coop: { x: c.x - 10, y: F, z: c.z - 3 },
  };
  const gate = { x: L.pen.x + 3, y: F, z: L.pen.z };
  const coopGate = { x: L.coop.x + 2, y: F, z: L.coop.z };

  const counts = async (b: HomeBot): Promise<Record<string, number>> => b.truth.counts(b.name);
  /** The grown sheep and the lambs in the pen, and how many in all within 40 (a sheep out of the pen is still alive). */
  async function sheepInPen(b: HomeBot): Promise<{ adults: number; lambs: number; all: number }> {
    const r = await b.truth.ok<{ mobs: { typeId: string; baby: boolean; location: Vec3 }[] }>('herd', [L.pen.x + 3.5, F, L.pen.z + 3.5, 40]);
    const s = r.mobs.filter((m) => m.typeId === 'minecraft:sheep');
    const inside = s.filter((m) => m.location.x > L.pen.x + 1 && m.location.x < L.pen.x + 6 && m.location.z > L.pen.z + 1 && m.location.z < L.pen.z + 6);
    if (inside.length < s.length) note(`sheep out of the pen: ${s.filter((m) => !inside.includes(m)).map((m) => `${m.baby ? 'lamb' : 'sheep'} at ${m.location.x.toFixed(1)} ${m.location.y.toFixed(1)} ${m.location.z.toFixed(1)}`).join(', ')}`);
    return { adults: inside.filter((m) => !m.baby).length, lambs: inside.filter((m) => m.baby).length, all: s.length };
  }
  async function closed(b: HomeBot, g: Vec3): Promise<boolean> {
    const r = await truthLoaded<{ states?: Record<string, unknown> }>(b.truth, 'block', [g.x, g.y, g.z]).catch(() => undefined);
    return r?.states?.open_bit !== true;
  }
  /** A sheep in the pen: grown, then its event (wololo: red; minecraft:on_sheared), named so the event finds it. */
  async function sheep(at: Vec3, name: string, events: string[]): Promise<void> {
    await homeCmd('summon', 'sheep', String(at.x + 0.5), String(F), String(at.z + 0.5), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    for (const e of events) await homeCmd('event', 'entity', `@e[type=sheep,name=${name}]`, e);
  }
  async function give(b: HomeBot, item: string, n: number): Promise<void> {
    const inv = b.built.mobility!.world.inventory;
    const before = inv.count(item);
    await b.truth.ok('give', [b.name, item, n]);
    await until(() => (inv.count(item) >= before + n ? true : undefined), 10_000, `${n} ${item} in the model`);
  }
  async function reset(b: HomeBot): Promise<void> {
    await teleport(b, centre(L.home));
    await b.truth.ok('clear', [b.name]);
    await until(() => (b.built.mobility!.world.inventory.slots.slice(0, 36).every((s) => !s) ? true : undefined), 10_000, 'an empty inventory');
    await sleep(300);
  }

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false); // the food chore would hunt the sheep and the chickens
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Shear', {}, { settings });
    bot = b;
    await teleport(b, centre(L.home));
    await b.truth.clearAround(centre(L.home), 40);
    await clearAreaHome(b.truth, c, 24, 6);
    await truthLoaded(b.truth, 'pen', [L.pen.x, L.pen.y, L.pen.z, 7, 7]);
    await truthLoaded(b.truth, 'pen', [L.coop.x, L.coop.y, L.coop.z, 5, 5]);
    await sheep({ x: L.pen.x + 2, y: F, z: L.pen.z + 2 }, `W${tag}`, ['minecraft:ageable_grow_up']);
    await sheep({ x: L.pen.x + 4, y: F, z: L.pen.z + 2 }, `R${tag}`, ['minecraft:ageable_grow_up', 'wololo']);
    await sheep({ x: L.pen.x + 2, y: F, z: L.pen.z + 4 }, `L${tag}`, []);
    await sheep({ x: L.pen.x + 4, y: F, z: L.pen.z + 4 }, `S${tag}`, ['minecraft:ageable_grow_up', 'minecraft:on_sheared']);
    for (let i = 0; i < 2; i++) await homeCmd('summon', 'chicken', String(L.coop.x + 1.5 + i * 2), String(F), String(L.coop.z + 2.5), '0', '0', 'minecraft:ageable_grow_up');
    await until(async () => {
      const s = await sheepInPen(b);
      return s.adults >= 3 && s.lambs >= 1 ? true : undefined;
    }, 10_000, 'three grown sheep and a lamb in the pen');
    b.task.home!.set(L.home);
    await reset(b);
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      bot.settings.set('autoEggs', false);
      await bot.truth.clearAround(centre(L.home), 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[fd2 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('!shear with 2 iron ingots and no shears: a pair crafted, the white and the red sheep sheared, the wool picked up, the gate shut', async () => {
    const b = bot!;
    await reset(b);
    await give(b, 'iron_ingot', 2);
    const sheep0 = await sheepInPen(b);
    const from = b.said.length;
    const logs0 = b.logs.length;
    const t0 = Date.now();
    await b.command('!shear');
    const start = await b.reply((s) => s.startsWith('shearing ') || s.startsWith('shear: '), from);
    const end = await b.reply((s) => s.startsWith('shear: ') && s !== start, from, 120_000);
    const secs = (Date.now() - t0) / 1000;
    const clicks = b.logs.slice(logs0).filter((l) => / shear: \w+ sheep #\d+ sheared \(\d+ ticks\)/.test(l)).map((l) => l.replace(/.* shear: /, ''));
    note(`shear: "${start}" -> "${end}" after ${secs.toFixed(1)} s; ${clicks.join(', ')}`);
    note(`shear log: ${b.logs.slice(logs0).filter((l) => l.includes(' shear: ')).map((l) => l.replace(/.* shear: /, '')).join(' | ')}`);
    expect(end).toMatch(/^shear: 2 sheep sheared \(1 white, 1 red\), \d+ wool picked up \(/);
    expect(end).toContain('shears crafted from 2 iron ingots');
    const per = /(\d+\.\d) s a sheep/.exec(end)?.[1];
    note(`time per sheep: ${per} s (the craft and the walk in counted in the first)`);
    const t = await counts(b);
    note(`truth: ${JSON.stringify(t)}`);
    expect(t.white_wool ?? 0).toBeGreaterThanOrEqual(1);
    expect(t.red_wool ?? 0).toBeGreaterThanOrEqual(1);
    expect(t.shears ?? 0).toBe(1);
    expect(t.iron_ingot ?? 0).toBe(0);
    expect(await sheepInPen(b)).toEqual(sheep0); // none killed, the lamb still a lamb
    expect(await closed(b, gate)).toBe(true);
  }, 200_000);

  it('!shear again: nothing to shear, and the reply says why', async () => {
    const b = bot!;
    await teleport(b, centre(L.home));
    const from = b.said.length;
    await b.command('!shear');
    const end = await b.reply((s) => s.startsWith('shear: no sheep sheared'), from, 30_000);
    note(`again: ${end}`);
    expect(end).toBe('shear: no sheep sheared; no sheep to shear within 16 blocks or in the pen at home (1 lamb, 3 sheared)');
    expect(await closed(b, gate)).toBe(true);
  }, 60_000);

  it('!get red_wool 1 with a woolly red sheep in the pen: sheared, not killed', async () => {
    const b = bot!;
    await teleport(b, centre(L.home));
    await sheep({ x: L.pen.x + 3, y: F, z: L.pen.z + 3 }, `R2${tag}`, ['minecraft:ageable_grow_up', 'wololo']);
    await sleep(1000);
    const before = (await counts(b)).red_wool ?? 0;
    const sheep0 = await sheepInPen(b);
    const from = b.said.length;
    const logs0 = b.logs.length;
    const t0 = Date.now();
    await b.command('!get red_wool 1');
    const end = await b.reply((s) => /^get red_wool: (done|stopped)/.test(s), from, 150_000);
    note(`get: ${end} after ${((Date.now() - t0) / 1000).toFixed(1)} s; steps: ${b.logs.slice(logs0).filter((l) => / -> \d+ items gained /.test(l)).map((l) => l.replace(/.*: !/, '!')).join(' | ')}`);
    expect(end).toMatch(/^get red_wool: done/);
    expect(b.logs.slice(logs0).some((l) => l.includes('!shear 1 red -> '))).toBe(true);
    expect(b.logs.slice(logs0).some((l) => l.includes('!kill sheep'))).toBe(false);
    expect((await counts(b)).red_wool ?? 0).toBeGreaterThan(before);
    expect(await sheepInPen(b)).toEqual(sheep0);
    expect(await closed(b, gate)).toBe(true);
  }, 200_000);

  it('!get red_wool 1 with red dye and white wool carried, no woolly red sheep: crafted, no sheep killed', async () => {
    const b = bot!;
    await reset(b);
    await give(b, 'red_dye', 1);
    await give(b, 'white_wool', 1);
    const sheep0 = await sheepInPen(b);
    const from = b.said.length;
    const logs0 = b.logs.length;
    const t0 = Date.now();
    await b.command('!get red_wool 1');
    const end = await b.reply((s) => /^get red_wool: (done|stopped)/.test(s), from, 90_000);
    note(`dye: ${end} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(end).toMatch(/^get red_wool: done/);
    expect(b.logs.slice(logs0).some((l) => l.includes('!craft red_wool 1 -> '))).toBe(true);
    expect(b.logs.slice(logs0).some((l) => l.includes('!kill sheep'))).toBe(false);
    const t = await counts(b);
    expect(t.red_wool).toBe(1);
    expect(t.red_dye ?? 0).toBe(0);
    expect(await sheepInPen(b)).toEqual(sheep0);
  }, 120_000);

  it('!eggs: the eggs in the chicken pen and one loose, picked up and counted in stacks of 16; the gate shut', async () => {
    const b = bot!;
    await reset(b);
    await give(b, 'egg', 14);
    for (const [dx, dz, kind] of [[1, 1, 'egg'], [2, 2, 'egg'], [3, 1, 'egg'], [3, 3, 'brown_egg']] as const) {
      await b.truth.ok('spawnitem', [L.coop.x + dx + 0.5, F + 0.2, L.coop.z + dz + 0.5, kind, 1]);
    }
    await b.truth.ok('spawnitem', [L.home.x - 3 + 0.5, F + 0.2, L.home.z + 2 + 0.5, 'egg', 1]);
    await sleep(1500); // the items settle and come into view
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!eggs');
    const start = await b.reply((s) => s.startsWith('picking up eggs'), from);
    const end = await b.reply((s) => s.startsWith('eggs: '), from, 120_000);
    note(`eggs: "${start}" -> "${end}" after ${((Date.now() - t0) / 1000).toFixed(1)} s; time per egg: ${/(\d+\.\d) s an egg/.exec(end)?.[1]} s`);
    expect(end).toMatch(/^eggs: 5 eggs \(4 egg, 1 brown egg\) picked up in \d+ s/);
    const t = await counts(b);
    note(`truth: egg ${t.egg}, brown_egg ${t.brown_egg}; model ${JSON.stringify(eggCounts(b.built.mobility!.world.inventory.slots))}`);
    expect(t.egg).toBe(18);
    expect(t.brown_egg).toBe(1);
    const stacks = b.built.mobility!.world.inventory.slots.slice(0, 36).filter((s) => s?.name === 'egg').map((s) => s!.count).sort((x, y) => y - x);
    expect(stacks).toEqual([16, 2]);
    expect(await closed(b, coopGate)).toBe(true);
  }, 200_000);

  it('autoEggs: the chore picks up the eggs in the chicken pen at home by itself', async () => {
    const b = bot!;
    await reset(b);
    const logs0 = b.logs.length;
    for (const [dx, dz] of [[1, 3], [3, 2]] as const) await b.truth.ok('spawnitem', [L.coop.x + dx + 0.5, F + 0.2, L.coop.z + dz + 0.5, 'egg', 1]);
    await sleep(1000);
    const t0 = Date.now();
    b.settings.set('autoEggs', true);
    try {
      await until(() => (b.logs.slice(logs0).some((l) => l.includes(' eggs chore: done, ')) ? true : undefined), 90_000, 'the eggs chore done');
      note(`chore: ${((Date.now() - t0) / 1000).toFixed(1)} s; ${b.logs.slice(logs0).filter((l) => l.includes(' eggs chore: ')).map((l) => l.replace(/.* eggs chore: /, '')).join(' | ')}`);
      expect((await counts(b)).egg ?? 0).toBeGreaterThanOrEqual(2);
      expect(await closed(b, coopGate)).toBe(true);
    } finally {
      b.settings.set('autoEggs', false);
    }
  }, 150_000);
});
