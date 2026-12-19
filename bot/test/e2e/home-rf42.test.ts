// e2e (tag @bds), Track RF42 (Realm check 40), docs/home.md "The ender vault" and "The Silk Touch pickaxe", docs/get.md:
// on bds-home (flat, peaceful, truth pack), one afk-task bot in its own random area, home set where it stands, chests and
// an ender chest by home, autoUnload off.
//   kit      the bot carries a plain netherite pickaxe, a Silk Touch diamond pickaxe, an ender chest and cobblestone:
//            `!unload` stores the cobblestone and keeps the Silk Touch pickaxe (on 9435b5cc it was stored: the netherite
//            one outranks it, the Realm's idle unload stored it and left the carried ender chest with nothing to pick it
//            up with)
//   restore  the Silk Touch pickaxe put into a chest at home (`!put`): `!vault status` names it, `!get silk_touch_pickaxe`
//            takes it back; put there again with an ender chest carried, the home chore takes it back by itself (on
//            9435b5cc: `Silk Touch pickaxe: none`, the job wants a book and an anvil, the chore never takes it)
//   get      plain iron leggings in a chest at home: `!get iron_leggings 1` takes them (on 9435b5cc: gathers wood to
//            craft them); enchanted iron boots alone at home: `!get iron_boots 1` says they are enchanted
//   vault    difficulty easy, the guard off, five drowned penned in water under the floor 9 to 11 blocks south, the
//            bot idle at home by day: autoVault on starts the vault chore by itself (its first open of the ender chest)
//            within a minute (on 9435b5cc the guard's probes reached only the nearest one or two and the chore waited for
//            the rest for good: `its way to me not known yet`)
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isSilkPickaxe } from '../../src/skills/home/ender.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: Realm check 40 (Track RF42)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const ENDER = at(3, 0);
  const STORE = at(-3, 0);
  const GEAR = at(-3, 2);
  const POOL = { x0: c.x - 1, z0: c.z + 9, x1: c.x + 1, z1: c.z + 11 };
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);
  const where = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf42');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 14, 5);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await set(ENDER, 'ender_chest');
    for (const p of [STORE, GEAR]) await set(p, 'chest');
    await homeCmd('time', 'set', 'noon');
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      for (const p of [STORE, GEAR]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await bot.truth.cleanup().catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [POOL.x0, F - 3, POOL.z0, POOL.x1, F - 2, POOL.z1, 'dirt']).catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
      await clearAreaHome(bot.truth, c, 14, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-rf42 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const run = async (b: HomeBot, cmd: string, end: (s: string) => boolean, ms = 180_000): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const line = await b.reply(end, from, ms);
    await sleep(300);
    notes.push(`${cmd} -> ${b.said.slice(from).join(' | ')} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return line;
  };
  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const silkCarried = (b: HomeBot): boolean => inv(b).slots.slice(0, 36).some((s) => isSilkPickaxe(s));
  /** `/enchant` on the item in `slot` (held for it, then the hotbar's first slot again). */
  const enchant = async (b: HomeBot, slot: number, name: string, ench: string, check: () => boolean): Promise<void> => {
    const mob = b.built.mobility!;
    await b.truth.ok('setslot', [b.name, slot, name, 1, 0]);
    await until(() => (inv(b).slots[slot]?.name === name ? true : undefined), 5000, `${name} in slot ${slot}`);
    const hotbar = b.task.pve?.hotbar ?? (mob.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar;
    hotbar?.select(slot);
    await mob.loop.waitTicks(10);
    await homeCmd('enchant', b.name, ench, '1');
    await until(() => (check() ? true : undefined), 5000, `${ench} on the ${name}`);
    hotbar?.select(0);
    await mob.loop.waitTicks(5);
  };

  it('kit: `!unload` keeps the Silk Touch pickaxe beside a netherite one and stores the rest', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('setslot', [b.name, 0, 'netherite_pickaxe', 1, 0]);
    await enchant(b, 8, 'diamond_pickaxe', 'silk_touch', () => isSilkPickaxe(inv(b).slots[8]));
    await b.truth.ok('give', [b.name, 'ender_chest', 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 128]);
    await until(() => (inv(b).count('cobblestone') === 128 && inv(b).count('ender_chest') === 1 ? true : undefined), 10_000, 'the items in the model');
    const scan = await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    expect(scan).toMatch(/read [1-9]/);
    const line = await run(b, '!unload', (s) => /^unloaded: |^unload: nothing moved/.test(s), 120_000);
    const [stored = '', kept = ''] = line.split('; kept ');
    expect(stored).toMatch(/^unloaded: 112 cobblestone/); // (16 kept: the throwaway reserve)
    expect(stored).not.toMatch(/pickaxe/);
    expect(kept).toMatch(/\b1 diamond_pickaxe\b/);
    expect(silkCarried(b)).toBe(true);
    expect(inv(b).count('netherite_pickaxe')).toBe(1);
    for (const p of [STORE, GEAR]) expect((await b.truth.box(p)).counts.diamond_pickaxe ?? 0).toBe(0);
    expect((await b.truth.counts(b.name)).diamond_pickaxe).toBe(1);
  }, 300_000);

  it('restore: a stored Silk Touch pickaxe is named by `!vault status`, taken by `!get silk_touch_pickaxe`, and taken back by the home chore while an ender chest is carried', async () => {
    const b = bot!;
    if (!silkCarried(b)) await enchant(b, 8, 'diamond_pickaxe', 'silk_touch', () => isSilkPickaxe(inv(b).slots[8]));
    // no ender chest carried: the chore leaves it where it lies
    await homeCmd('clear', b.name, 'ender_chest');
    await until(() => (inv(b).count('ender_chest') === 0 ? true : undefined), 10_000, 'no ender chest carried');
    const put = await run(b, `!put diamond_pickaxe in ${where(STORE)}`, (s) => /^put\b/.test(s) && !s.startsWith("put: putting"), 120_000);
    notes.push(`put: ${put}`);
    await until(() => (!silkCarried(b) ? true : undefined), 10_000, 'the pickaxe put away');
    await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    const rec = b.home.memory().all().find((r) => r.x === STORE.x && r.z === STORE.z);
    notes.push(`the chest's record: ${JSON.stringify({ contents: rec?.contents, silk: rec?.silk })}`);
    expect(rec?.silk).toMatchObject({ diamond_pickaxe: 1 });
    const from = b.said.length;
    await b.command('!vault status');
    await b.reply((s) => s.startsWith('vault: Silk Touch pickaxe:'), from, 30_000);
    const status = b.said.slice(from).find((s) => s.startsWith('vault: Silk Touch pickaxe:'));
    notes.push(`!vault status: ${b.said.slice(from).join(' | ')}`);
    expect(status).toBe('vault: Silk Touch pickaxe: none carried; 1 in the chests at home (!get silk_touch_pickaxe takes it)');
    const got = await run(b, '!get silk_touch_pickaxe', (s) => s.startsWith('get silk_touch_pickaxe:'), 180_000);
    expect(got).toMatch(/^get silk_touch_pickaxe: took the diamond pickaxe with Silk Touch out of the chests at home \(slot \d+\); it picks my ender chest up again$/);
    expect(silkCarried(b)).toBe(true);
    expect((await b.truth.box(STORE)).counts.diamond_pickaxe ?? 0).toBe(0);
    // put away again, then an ender chest carried: the home chore takes it back by itself
    await run(b, `!put diamond_pickaxe in ${where(STORE)}`, (s) => /^put\b/.test(s) && !s.startsWith("put: putting"), 120_000);
    await until(() => (!silkCarried(b) ? true : undefined), 10_000, 'the pickaxe put away again');
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.truth.ok('give', [b.name, 'ender_chest', 1]);
    await until(() => (silkCarried(b) ? true : undefined), 90_000, 'the home chore took the Silk Touch pickaxe back');
    const took = 'home chore: get silk_touch_pickaxe: took the diamond pickaxe with Silk Touch out of the chests at home';
    await until(() => (b.logs.slice(logFrom).some((l) => l.includes(took)) ? true : undefined), 15_000, "the chore's line (logged as the job ends)").catch(() => undefined);
    const chore = b.logs.slice(logFrom).filter((l) => /home chore|silk/.test(l));
    notes.push(`the chore took it back in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${chore.join(' | ')}`);
    expect(chore.some((l) => l.includes(took))).toBe(true);
  }, 420_000);

  it('get: `!get iron_leggings 1` takes the plain ones at home; `!get iron_boots 1` says the ones at home are enchanted', async () => {
    const b = bot!;
    // (better leggings and boots worn, so the kit's armour step wears neither iron piece)
    await homeCmd('replaceitem', 'entity', b.name, 'slot.armor.legs', '0', 'diamond_leggings');
    await homeCmd('replaceitem', 'entity', b.name, 'slot.armor.feet', '0', 'diamond_boots');
    await b.built.mobility!.loop.waitTicks(10);
    await b.truth.chestPut(GEAR, 'iron_leggings', 1);
    await enchant(b, 7, 'iron_boots', 'protection', () => (inv(b).slots[7]?.enchants ?? []).length > 0);
    await run(b, `!put iron_boots in ${where(GEAR)}`, (s) => /^put\b/.test(s) && !s.startsWith("put: putting"), 120_000);
    await until(() => (inv(b).count('iron_boots') === 0 ? true : undefined), 10_000, 'the boots put away');
    await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    const from = b.said.length;
    const legs = await run(b, '!get iron_leggings 1', (s) => s.startsWith('get iron_leggings:'), 120_000);
    expect(b.said.slice(from)[0]).toBe('getting 1 iron_leggings: from the chests at home (1 there)');
    expect(legs).toBe('get iron_leggings: took 1 iron_leggings');
    expect(inv(b).count('iron_leggings')).toBe(1);
    expect(b.logs.some((l) => /!gather|gathering wood/.test(l) && l.includes('iron_leggings'))).toBe(false);
    const boots = await run(b, '!get iron_boots 1', (s) => s.startsWith('get iron_boots:'), 30_000);
    expect(boots).toBe('get iron_boots: the one at home is enchanted (!bring iron_boots takes it); I get a plain one');
    await run(b, '!get stop', (s) => /stop|nothing to stop/.test(s), 30_000);
    expect((await b.truth.box(GEAR)).counts.iron_boots).toBe(1);
  }, 300_000);

  it('vault: autoVault on with five drowned penned under the floor: the chore starts by itself within a minute', async () => {
    const b = bot!;
    const pve = b.task.pve!;
    const guardWas = pve.guard.on;
    const mobsNear = (): number => [...b.built.mobility!.world.entities.values()].filter((e) => e.type.includes('drowned')).length;
    try {
      await homeCmd('difficulty', 'easy');
      pve.setGuard({ on: false });
      await truthLoaded(b.truth, 'fill', [POOL.x0, F - 3, POOL.z0, POOL.x1, F - 2, POOL.z1, 'water']);
      await sleep(800);
      for (let i = 0; i < 5; i++) await b.truth.summon('drowned', { x: POOL.x0 + (i % 3) + 0.5, y: F - 3, z: POOL.z0 + Math.floor(i / 3) + 0.5 });
      await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
      await until(() => (mobsNear() >= 5 ? true : undefined), 15_000, 'the drowned in the model');
      await homeCmd('time', 'set', 'noon');
      const logFrom = b.logs.length;
      const t0 = Date.now();
      b.settings.set('vaultKit', 'rockets 0, elytras 0, emergency off, bulk 0');
      b.settings.set('autoVault', 'on');
      const started = await until(() => (b.logs.slice(logFrom).some((l) => l.includes('vault chore: read my ender chest')) ? true : undefined), 90_000, 'the vault chore started').then(
        () => true,
        () => false,
      );
      const lines = b.logs.slice(logFrom).filter((l) => l.includes('vault chore'));
      notes.push(`vault chore (${started ? 'started' : 'not started'}) after ${((Date.now() - t0) / 1000).toFixed(1)} s, ${mobsNear()} drowned near: ${lines.join(' | ')}; probes ${JSON.stringify(pve.pathReach.stats)}`);
      expect(started).toBe(true);
    } finally {
      b.settings.set('autoVault', 'off');
      await b.truth.cleanup().catch(() => undefined);
      await truthLoaded(b.truth, 'fill', [POOL.x0, F - 3, POOL.z0, POOL.x1, F - 2, POOL.z1, 'dirt']).catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
      pve.setGuard({ on: guardWas });
    }
  }, 300_000);
});
