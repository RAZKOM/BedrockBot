// e2e (tag @bds), decision 0137, docs/dev/inventory.md "The junk rule", docs/dev/home.md "Junk is never stored": the bot never
// fills its inventory and the home chests with mob trash. One afk-task bot (walking, the CLI's wiring) with a home of
// 4 chests and a barrel (home-truth.ts buildHome) on a flat, peaceful test server with the truth pack.
//   pickup   away from home, a diamond sword carried and no armour worn: a pig summoned with a mob's loot spawned
//            around it (a plain iron sword, a leather chestplate, rotten flesh, arrows, coal, bones, gunpowder);
//            `!kill pig`; the collect after the fight takes the coal, bones, gunpowder, the porkchop and the leather
//            chestplate (better than none worn) and leaves the iron sword, the rotten flesh and the arrows (no bow) on
//            the ground (the walk to the coal picks up what lies within reach of it: thrown away again at once)
//   unload   at home, carried: a diamond sword, a plain iron sword, a Sharpness iron sword, rotten flesh, string,
//            arrows (no bow), 12 phantom membranes, coal, bones; `!unload`: the chests gain the coal, the bones, the
//            Sharpness sword (any enchantment keeps a piece, decision 0166) and 8 membranes, never the plain sword, the flesh, the string, the arrows or the other
//            4 membranes; those are thrown away (on the ground, not carried) and the reply says so
//   clean    an iron chestplate worn; junk put into the chests by truth (rotten flesh, a plain iron sword, string, a
//            leather and a golden chestplate, 12 more membranes) and `!unload junk`: the junk leaves the chests (both
//            chestplates rank below the worn one), 8 membranes stay in all, the coal and the Sharpness sword stay; the
//            reply says how much
//   rows     Track RF12: two rows of chests with an aisle; a throw from the aisle lands off it and is not carried again
// Gated: BDS_E2E=1 HOME_JUNK=1. Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHome, clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, removeHome, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot, type HomeLayout } from './home-truth.ts';
import type { Vec3 } from '../../src/world/types.ts';

const F = FEET_Y;
/** The pickup case's ground round the summon point: the kill, the loot and the junk thrown away again (a throw and the walk clear of it reach 8 more). */
const LOOT_R = 24;
const RUN = E2E && process.env.HOME_JUNK === '1';

describe.skipIf(!RUN)('@bds home: junk is never stored (Track B12)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  let L: HomeLayout | undefined;

  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const carried = (b: HomeBot, name: string): number => inv(b).count(name);
  /** Item entities within r of `at` by name (truth:items, the server's own count). */
  const ground = async (b: HomeBot, at: Vec3, r: number): Promise<Record<string, number>> => {
    const res = await b.truth.ok<{ items: { typeId: string; amount: number }[] }>('items', [at.x, at.y, at.z, r]);
    const out: Record<string, number> = {};
    for (const it of res.items) {
      const n = it.typeId.replace(/^minecraft:/, '');
      out[n] = (out[n] ?? 0) + it.amount;
    }
    return out;
  };
  /** Every home container's counts added up (truth:container). */
  const chests = async (b: HomeBot): Promise<Record<string, number>> => {
    const l = L!;
    const out: Record<string, number> = {};
    for (const p of [l.coal, l.wood, l.empty, l.boxes, l.barrel]) {
      const c = await b.truth.box(p);
      for (const [k, v] of Object.entries(c.counts)) out[k] = (out[k] ?? 0) + v;
    }
    return out;
  };
  /** Enchant the item in hotbar slot `s` (the console's /enchant works on the held item). */
  const enchant = async (b: HomeBot, s: number, ench: string): Promise<void> => {
    b.task.pve!.hotbar.select(s);
    await b.built.mobility!.loop.waitTicks(6);
    await homeCmd('enchant', b.name, ench, '1');
    await until(() => ((inv(b).slots[s]?.enchants ?? []).length > 0 ? true : undefined), 8000, `${ench} on slot ${s}`);
    b.task.pve!.hotbar.select(0);
    await b.built.mobility!.loop.waitTicks(6);
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Junk');
    bot = b;
    b.settings.set('autoUnload', 'off');
    // the chests are read here, once: the chore's first scan of the session walks to them, and when it ran into the
    // pickup case it took the bot home, 40 blocks from the pig (`kill pig: 0/1, no more within 32 blocks`)
    b.home.chore.sessionScan = false;
    L = await buildHome(b, area);
    b.task.home!.set(L.home);
    const from = b.said.length;
    await b.command('!chests scan');
    notes.push(`setup: ${await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000)}`);
    b.home.chore.pending.clear(); // the double chest the bot placed was seen appear: read by the scan above
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await removeHome(bot, L, area);
      await bot.truth.clearAround({ x: area.x + 40.5, y: F, z: area.z + 0.5 }, 24).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-junk e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('pickup: the collect after a fight leaves the junk on the ground and takes the rest', async () => {
    const b = bot!;
    const spot = { x: area.x + 40, y: F, z: area.z };
    await teleport(b, { x: spot.x + 0.5, y: F, z: spot.z + 0.5 });
    await b.truth.clearAround({ x: spot.x + 0.5, y: F, z: spot.z + 0.5 }, LOOT_R);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('unequip', [b.name]).catch(() => undefined);
    await b.truth.ok('setslot', [b.name, 0, 'diamond_sword', 1]);
    await b.truth.ok('setslot', [b.name, 1, 'bread', 8]);
    await until(() => (carried(b, 'diamond_sword') === 1 && carried(b, 'bread') === 8 ? true : undefined), 10_000, 'the kit in the model');
    const pig = { x: spot.x + 3.5, y: F, z: spot.z + 0.5 };
    await b.truth.summon('pig', pig);
    // a hit pig runs: once it died 15 blocks off, beyond the collect after the fight (8 around the kill), so the loot
    // spawned here was never in its reach; slowed, it dies beside the loot as a mob that drops it would
    await homeCmd('effect', '@e[type=pig]', 'slowness', '120', '255', 'true');
    const loot: [string, number, number, number][] = [
      ['iron_sword', 1, 3.2, 1.4],
      ['leather_chestplate', 1, 3.8, -0.6],
      ['rotten_flesh', 5, 2.6, 0.2],
      ['arrow', 6, 4.2, 1.0],
      ['coal', 3, 3.0, -0.4],
      ['bone', 2, 4.0, 0.0],
      ['gunpowder', 2, 2.8, 1.1],
    ];
    for (const [name, n, dx, dz] of loot) await b.truth.ok('spawnitem', [spot.x + dx, F + 0.2, spot.z + dz, name, n]);
    await sleep(1500);
    const before = await ground(b, { x: spot.x + 0.5, y: F, z: spot.z + 0.5 }, LOOT_R);
    notes.push(`pickup: on the ground before: ${JSON.stringify(before)}`);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!kill pig 1');
    const killed = await b.reply((s) => s.startsWith('kill pig: '), from, 90_000); // after the collect
    notes.push(`pickup: ${killed}`);
    expect(killed).toBe('kill pig: 1/1 done');
    await until(() => (carried(b, 'coal') >= 3 && carried(b, 'bone') >= 2 ? true : undefined), 30_000, 'the coal and bones picked up').catch(() => undefined);
    await sleep(3000);
    const after = await ground(b, { x: spot.x + 0.5, y: F, z: spot.z + 0.5 }, LOOT_R);
    const me = b.built.mobility!.position();
    notes.push(`pickup: the bot ${me ? Math.hypot(me.x - spot.x - 0.5, me.z - spot.z - 0.5).toFixed(1) : '?'} blocks from where the pig was summoned`);
    const have: Record<string, number> = Object.fromEntries(['coal', 'bone', 'gunpowder', 'porkchop', 'leather_chestplate', 'iron_sword', 'rotten_flesh', 'arrow'].map((n) => [n, carried(b, n)]));
    const worn = inv(b).window(120)?.slots.flatMap((x) => (x ? [x.name] : [])) ?? [];
    notes.push(`pickup: ${((Date.now() - t0) / 1000).toFixed(1)} s; said ${JSON.stringify(b.said.slice(from))}`);
    notes.push(`pickup: log ${JSON.stringify(b.logs.slice(logFrom).filter((x) => /collect r=|picked up junk|threw|thrown|dropped/.test(x)).map((x) => x.replace(/^\S+ /, '')))}`);
    notes.push(`pickup: carried after ${JSON.stringify(have)}, worn ${JSON.stringify(worn)}; on the ground after ${JSON.stringify(after)}`);
    expect(have.coal).toBe(3);
    expect(have.bone).toBe(2);
    expect(have.gunpowder).toBe(2);
    expect(have.leather_chestplate! + (worn.includes('leather_chestplate') ? 1 : 0)).toBe(1); // better than none worn: taken
    expect(have.iron_sword).toBe(0);
    expect(have.rotten_flesh).toBe(0);
    expect(have.arrow).toBe(0);
    expect(after.iron_sword).toBe(1);
    expect(after.rotten_flesh).toBe(5);
    expect(after.arrow).toBe(6);
    await b.truth.clearAround({ x: spot.x + 0.5, y: F, z: spot.z + 0.5 }, LOOT_R);
  }, 180_000);

  it('unload: junk is thrown away, never stored; the Sharpness sword, coal, bones and 8 membranes are stored', async () => {
    const b = bot!;
    const l = L!;
    await teleport(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 });
    await b.truth.clearAround({ x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('unequip', [b.name]).catch(() => undefined);
    const kit: [number, string, number][] = [
      [0, 'diamond_sword', 1],
      [1, 'iron_sword', 1],
      [2, 'iron_sword', 1],
      [3, 'bread', 8],
      [9, 'rotten_flesh', 20],
      [10, 'string', 5],
      [11, 'arrow', 30],
      [12, 'phantom_membrane', 12],
      [13, 'coal', 16],
      [14, 'bone', 6],
    ];
    for (const [s, n, c] of kit) await b.truth.ok('setslot', [b.name, s, n, c]);
    await until(() => (carried(b, 'iron_sword') === 2 && carried(b, 'bone') === 6 ? true : undefined), 10_000, 'the inventory in the model');
    await enchant(b, 2, 'sharpness'); // decision 0166: any enchantment (a Mending piece would stay carried)
    const c0 = await chests(b);
    notes.push(`unload: chests before ${JSON.stringify(c0)}`);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!unload');
    const line = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload:'), from, 120_000);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 60_000, 'the unload done');
    await sleep(2000);
    const c1 = await chests(b);
    const gained: Record<string, number> = {};
    for (const [k, v] of Object.entries(c1)) if (v !== (c0[k] ?? 0)) gained[k] = v - (c0[k] ?? 0);
    const g = await ground(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
    notes.push(`unload: ${((Date.now() - t0) / 1000).toFixed(1)} s; reply ${JSON.stringify(b.said.slice(from))}`);
    notes.push(`unload: chests gained ${JSON.stringify(gained)}; on the ground ${JSON.stringify(g)}; carried iron_sword ${carried(b, 'iron_sword')} diamond_sword ${carried(b, 'diamond_sword')}`);
    expect(line).toMatch(/threw away .*rotten_flesh.*\(junk\)/);
    expect(gained.coal).toBe(16);
    expect(gained.bone).toBe(6);
    expect(gained.phantom_membrane).toBe(8);
    expect(gained.iron_sword).toBe(1); // the Sharpness one: worse than the diamond sword, stored like loot
    for (const n of ['rotten_flesh', 'string', 'arrow']) expect(gained[n] ?? 0, n).toBe(0);
    expect(carried(b, 'rotten_flesh') + carried(b, 'string') + carried(b, 'arrow') + carried(b, 'phantom_membrane')).toBe(0);
    expect(carried(b, 'iron_sword')).toBe(0);
    expect(carried(b, 'diamond_sword')).toBe(1);
    expect(g.rotten_flesh).toBe(20);
    expect(g.string).toBe(5);
    expect(g.arrow).toBe(30);
    expect(g.phantom_membrane).toBe(4);
    expect(g.iron_sword).toBe(1);
    await b.truth.clearAround({ x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
  }, 240_000);

  it('!unload junk: takes the junk out of the chests, throws it away and says how much', async () => {
    const b = bot!;
    const l = L!;
    await b.truth.chestPut(l.coal, 'rotten_flesh', 64, 2);
    await b.truth.chestPut(l.coal, 'iron_sword', 1);
    await b.truth.chestPut(l.wood, 'string', 12);
    await b.truth.chestPut(l.wood, 'leather_chestplate', 1);
    await b.truth.chestPut(l.wood, 'golden_chestplate', 1);
    await b.truth.chestPut(l.barrel, 'phantom_membrane', 12);
    // an iron chestplate worn: both chestplates in the chest rank below it (none worn, the bot would put the better
    // one on once it holds it: the first run's leather chestplate left the chest that way and was never thrown)
    await homeCmd('replaceitem', 'entity', b.name, 'slot.armor.chest', '0', 'iron_chestplate');
    await until(() => (inv(b).window(120)?.slots.some((x) => x?.name === 'iron_chestplate') ? true : undefined), 10_000, 'the iron chestplate worn');
    // the memory reads what truth put in
    const fs0 = b.said.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), fs0, 120_000);
    const c0 = await chests(b);
    notes.push(`clean: chests before ${JSON.stringify(c0)}`);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!unload junk');
    const start = await b.reply((s) => s.startsWith('unload junk: taking'), from, 15_000);
    const end = await b.reply((s) => s.startsWith('unload junk: ') && !s.startsWith('unload junk: taking'), from, 180_000);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 60_000, 'the job done');
    await sleep(2000);
    const c1 = await chests(b);
    const g = await ground(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
    notes.push(`clean: ${((Date.now() - t0) / 1000).toFixed(1)} s; ${start} | ${end}`);
    const kept = Object.fromEntries(['phantom_membrane', 'rotten_flesh', 'string', 'iron_sword', 'leather_chestplate', 'golden_chestplate'].map((n) => [n, carried(b, n)]));
    notes.push(`clean: chests after ${JSON.stringify(c1)}; on the ground ${JSON.stringify(g)}; carried ${JSON.stringify(kept)}`);
    notes.push(`clean: log ${JSON.stringify(b.logs.filter((x) => /threw away|came back|unload junk: /.test(x)).slice(-12).map((x) => x.replace(/^\S+ /, '')))}`);
    // what was thrown stays thrown: the walks between the chests never pick it back up (the throw lands away from them)
    expect(kept).toEqual({ phantom_membrane: 0, rotten_flesh: 0, string: 0, iron_sword: 0, leather_chestplate: 0, golden_chestplate: 0 });
    expect(end).toMatch(/^unload junk: threw away .*\(from \d+ chests?\), \d+ in all$/);
    expect(c1.rotten_flesh ?? 0).toBe(0);
    expect(c1.string ?? 0).toBe(0);
    expect(c1.leather_chestplate ?? 0).toBe(0);
    expect(c1.golden_chestplate ?? 0).toBe(0); // below the worn iron chestplate
    expect(c1.iron_sword).toBe(1); // the Sharpness one stored by the unload; the plain one is gone
    expect(c1.phantom_membrane).toBe(8);
    expect(c1.coal).toBe(c0.coal);
    expect(c1.bone).toBe(c0.bone);
    expect(g.rotten_flesh).toBe(128);
    expect(g.string).toBe(12);
    expect(g.phantom_membrane).toBe(12);
    expect(g.iron_sword).toBe(1);
    expect(g.leather_chestplate).toBe(1);
    const total = Number(/, (\d+) in all$/.exec(end)?.[1]);
    expect(g.golden_chestplate).toBe(1);
    expect(total).toBe(128 + 12 + 12 + 1 + 1 + 1);
    await b.truth.clearAround({ x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
  }, 300_000);

  // Track RF12 (F3): a home of two rows of 9 chests 8 blocks apart, walls behind both rows and at the west end, open to
  // the east. The bot stands in the aisle at the west end of the second row (where the Realm's unload threw) with 20
  // rotten flesh and `!unload`s: the pile must land off the aisle and the rows' fronts (it walks east first), and the
  // next chest reading does not carry it again. Run alone: `-t rows`.
  it('rows: a throw at a home of two chest rows lands off the aisle between them', async () => {
    const b = bot!;
    const l = L!;
    const O = { x: area.x + 70, z: area.z };
    await clearAreaHome(b.truth, { x: O.x + 4, z: O.z + 4 }, 16, 6);
    await truthLoaded(b.truth, 'fill', [O.x - 1, F, O.z - 1, O.x + 9, F + 1, O.z - 1, 'stone']);
    await truthLoaded(b.truth, 'fill', [O.x - 1, F, O.z + 9, O.x + 9, F + 1, O.z + 9, 'stone']);
    await truthLoaded(b.truth, 'fill', [O.x - 1, F, O.z - 1, O.x - 1, F + 1, O.z + 9, 'stone']);
    await truthLoaded(b.truth, 'fill', [O.x, F, O.z, O.x + 8, F, O.z, 'chest']);
    await truthLoaded(b.truth, 'fill', [O.x, F, O.z + 8, O.x + 8, F, O.z + 8, 'chest']);
    const home = { x: O.x + 4, y: F, z: O.z + 4 };
    try {
      b.task.home!.set(home);
      await teleport(b, { x: O.x + 0.5, y: F, z: O.z + 7.5 });
      await b.truth.ok('clear', [b.name]);
      let from = b.said.length;
      await b.command('!chests scan');
      notes.push(`rows: ${await b.reply((s) => /^chests: \d+ within /.test(s), from, 180_000)}`);
      await teleport(b, { x: O.x + 0.5, y: F, z: O.z + 7.5 });
      await b.truth.ok('setslot', [b.name, 9, 'rotten_flesh', 20]);
      await until(() => (carried(b, 'rotten_flesh') === 20 ? true : undefined), 10_000, 'the flesh in the model');
      from = b.said.length;
      const logFrom = b.logs.length;
      await b.command('!unload');
      const line = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload'), from, 120_000);
      await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 60_000, 'the unload done');
      await sleep(3000);
      const items = await b.truth.ok<{ items: { typeId: string; amount: number; location: Vec3 }[] }>('items', [home.x + 0.5, F, home.z + 0.5, 24]);
      const flesh = items.items.filter((i) => i.typeId === 'minecraft:rotten_flesh');
      const inRows = flesh.filter((i) => i.location.x >= O.x - 0.5 && i.location.x < O.x + 9.5 && i.location.z >= O.z && i.location.z < O.z + 9);
      notes.push(`rows: reply ${JSON.stringify(line)}; log ${JSON.stringify(b.logs.slice(logFrom).filter((x) => /threw|thrown|came back/.test(x)).map((x) => x.replace(/^\S+ /, '')))}`);
      notes.push(`rows: the flesh on the ground ${flesh.map((i) => `${i.amount} at ${(i.location.x - O.x).toFixed(1)} ${(i.location.z - O.z).toFixed(1)}`).join(', ')} (from the row origin; the aisle is x 0..9, z 1..8), carried ${carried(b, 'rotten_flesh')}`);
      expect(flesh.reduce((a, i) => a + i.amount, 0)).toBe(20);
      expect(inRows).toEqual([]);
      // the next reading of the rows (the home chore's walk from chest to chest) carries none of it again
      from = b.said.length;
      await b.command('!chests scan');
      notes.push(`rows: again ${await b.reply((s) => /^chests: \d+ within /.test(s), from, 180_000)}; carried after ${carried(b, 'rotten_flesh')}`);
      expect(carried(b, 'rotten_flesh')).toBe(0);
    } finally {
      b.task.home!.set(l.home);
      await clearAreaHome(b.truth, { x: O.x + 4, z: O.z + 4 }, 16, 6).catch(() => undefined);
      await b.truth.clearAround({ x: home.x + 0.5, y: F, z: home.z + 0.5 }, 24).catch(() => undefined);
    }
  }, 480_000);
});
