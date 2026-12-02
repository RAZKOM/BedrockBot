// e2e (tag @bds), docs/home.md: chest discovery, the chest memory, `!stock`,
// `!unload` and the autoUnload chore on bds-home (flat, peaceful, truth pack). One afk-task bot
// (walking, the CLI's wiring, settings in memory) in its own random area with a home of 4 chests and a
// barrel (home-truth.ts buildHome): coal + iron, oak logs (labelled `wood`), an empty double chest,
// 3 empty shulker boxes, a barrel with 5 dirt.
//   scan     `!chests scan` reads all 5 containers; the memory matches truth:container for each (the
//            double chest: one record of 54 slots, the other half its partner)
//   stock    `!stock coal` answers from memory
//   unload   inventory (truth:stuff) 2 stacks of coal, 2 of oak logs, 3 of cobblestone, 32 dirt, bread,
//            an iron pickaxe: `!unload` puts the coal with the coal, the logs with the logs (the `wood`
//            chest), the cobblestone into the empty chest (16 kept), the dirt into the barrel (its own
//            slot type `barrel`), keeps the bread and the pickaxe; every deposit is counted on the
//            shared Containers
//   chore    autoUnload on, 10 stacks of cobblestone, the bot walks back home: the chore unloads them
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chestKey } from '../../src/world/cache/chests.ts';
import { buildHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, removeHome, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot, type HomeLayout } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: chest memory, !stock, !unload (Track AG)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  let L: HomeLayout | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Home');
    bot = b;
    b.settings.set('autoUnload', 'off');
    L = await buildHome(b, area);
    b.task.home!.set(L.home);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await removeHome(bot, L, area);
      await bot.stop();
    }
    console.log(`[home-chests e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('!chests scan reads all 5 containers; the memory matches truth', async () => {
    const b = bot!;
    const l = L!;
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!chests scan');
    expect(await b.reply((s) => s.startsWith('chests: reading '), from)).toMatch(/^chests: reading the containers within 16 blocks of home/);
    const end = await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    notes.push(`scan: ${end} (${((Date.now() - t0) / 1000).toFixed(1)} s from the command)`);
    // the session scan of the chore may have read some of them first: read + fresh = 5
    const m = /^chests: (\d+) within 16 blocks, (\d+) reachable within \d+ path blocks, read (\d+)/.exec(end); // the scan line (homeChestWalk default 64)
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBe(5); // 5 containers: the double chest counts once (6 blocks; decision 0150 addendum)
    const mem = b.home.memory();
    for (const [what, p] of Object.entries({ coal: l.coal, wood: l.wood, boxes: l.boxes, barrel: l.barrel })) {
      const rec = mem.get(p);
      const truth = await b.truth.box(p);
      notes.push(`${what}: memory ${JSON.stringify(rec?.contents)} free ${rec?.free}/${rec?.size}; truth ${JSON.stringify(truth.counts)} free ${truth.free}/${truth.size}`);
      expect(rec?.readAt ?? 0).toBeGreaterThan(0);
      expect(rec!.contents).toEqual(truth.counts);
      expect(rec!.free).toBe(truth.free);
      expect(rec!.size).toBe(truth.size);
    }
    expect(mem.get(l.boxes)!.boxes).toEqual({ empty: 3, full: 0 });
    expect(mem.get(l.barrel)!.kind).toBe('barrel');
    // the double chest: one record of 54 slots, the other half is its partner
    const halves = [mem.get(l.empty), mem.get(l.emptyOther)].filter((r) => r && r.readAt > 0);
    expect(halves).toHaveLength(1);
    const dbl = halves[0]!;
    notes.push(`double chest: record at ${chestKey(dbl)}, size ${dbl.size}, partner ${dbl.partner ? chestKey(dbl.partner) : 'none'}`);
    expect(dbl.size).toBe(54);
    expect(dbl.double).toBe(true);
    expect(dbl.free).toBe(54);
    expect([chestKey(l.empty), chestKey(l.emptyOther)]).toContain(chestKey(dbl.partner!));
    // label the wood chest
    const f2 = b.said.length;
    await b.command(`!chests label ${l.wood.x} ${l.wood.y} ${l.wood.z} wood`);
    expect(await b.reply((s) => s.startsWith('chests: '), f2)).toBe(`chests: chest ${l.wood.x} ${l.wood.y} ${l.wood.z} (wood) labelled`);
    const f3 = b.said.length;
    await b.command('!chests');
    const list = await b.reply((s) => s.startsWith('chests: '), f3);
    notes.push(`!chests: ${list}`);
    expect(list).toMatch(/^chests: 5 remembered \(5 reachable\): /); // the counts by kind first
  }, 180_000);

  it('!stock coal answers from memory', async () => {
    const b = bot!;
    const l = L!;
    const from = b.said.length;
    await b.command('!stock coal');
    const r = await b.reply((s) => s.startsWith('coal: ') || s.startsWith('stock: '), from);
    notes.push(`!stock coal: ${r}`);
    expect(r).toBe(`coal: 20 in chest ${l.coal.x} ${l.coal.y} ${l.coal.z}`);
    const f2 = b.said.length;
    await b.command('!stock shulker');
    const s = await b.reply((x) => x.startsWith('shulker_box: ') || x.startsWith('stock: '), f2);
    notes.push(`!stock shulker: ${s}`);
    expect(s).toBe(`shulker_box: 3 in chest ${l.boxes.x} ${l.boxes.y} ${l.boxes.z} (3 empty)`);
  }, 60_000);

  it('!unload: coal to the coal, logs to the wood chest, cobblestone to the empty chest, dirt to the barrel; keeps food, tools, 16 cobblestone', async () => {
    const b = bot!;
    const l = L!;
    const mob = b.built.mobility!;
    await teleport(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
    await b.truth.ok('give', [b.name, 'bread', 5]);
    await b.truth.stuff(b.name, 'coal', 2);
    await b.truth.stuff(b.name, 'oak_log', 2);
    await b.truth.stuff(b.name, 'cobblestone', 3);
    await b.truth.ok('give', [b.name, 'dirt', 32]);
    const inv = mob.world.inventory;
    await until(() => (inv.count('dirt') === 32 && inv.count('cobblestone') === 192 && inv.count('bread') === 5 ? true : undefined), 10_000, 'the inventory in the model');
    await sleep(300);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!unload');
    const start = await b.reply((s) => s.startsWith('unloading ') || s.startsWith('unload: '), from);
    notes.push(`!unload: ${start}`);
    expect(start).toBe('unloading 8 stacks into 5 known containers');
    const end = await b.reply((s) => s.startsWith('unloaded: ') || s.startsWith('unload: '), from, 180_000);
    const ms = Date.now() - t0;
    const rep = b.home.logistics.lastUnload!;
    notes.push(`unload: ${end} (${(ms / 1000).toFixed(1)} s; ${rep.requests} requests, ${rep.shared} on the shared Containers, ${rep.chests} chest trips)`);
    const at = (p: { x: number; y: number; z: number }) => `${p.x} ${p.y} ${p.z}`;
    expect(end).toContain(`128 coal -> chest ${at(l.coal)}`);
    expect(end).toContain(`128 oak_log -> chest ${at(l.wood)} (wood)`);
    expect(end).toMatch(new RegExp(`176 cobblestone -> double chest (${at(l.empty)}|${at(l.emptyOther)})`));
    expect(end).toContain(`32 dirt -> barrel ${at(l.barrel)}`);
    expect(end).toContain('kept 16 cobblestone');
    // one request per (stack, destination slot): coal and logs top up the partial stack first, then a new slot
    expect(rep.requests).toBe(4 + 4 + 3 + 1);
    expect(rep.shared).toBeGreaterThanOrEqual(rep.requests);
    // truth: the containers and the inventory
    const coal = await b.truth.box(l.coal);
    const wood = await b.truth.box(l.wood);
    const dbl = await b.truth.box(l.empty);
    const barrel = await b.truth.box(l.barrel);
    notes.push(`truth after: coal chest ${JSON.stringify(coal.counts)}, wood ${JSON.stringify(wood.counts)}, double ${JSON.stringify(dbl.counts)}, barrel ${JSON.stringify(barrel.counts)}`);
    expect(coal.counts).toEqual({ coal: 148, iron_ingot: 10 });
    expect(wood.counts).toEqual({ oak_log: 160 });
    expect(dbl.counts).toEqual({ cobblestone: 176 });
    expect(barrel.counts).toEqual({ dirt: 37 });
    const counts = await b.truth.counts(b.name);
    notes.push(`inventory after: ${JSON.stringify(counts)}`);
    expect(counts).toEqual({ iron_pickaxe: 1, bread: 5, cobblestone: 16 });
    // the memory followed every trip
    expect(b.home.memory().get(l.barrel)!.contents).toEqual({ dirt: 37 });
    const f2 = b.said.length;
    await b.command('!stock coal');
    expect(await b.reply((s) => s.startsWith('coal: '), f2)).toBe(`coal: 148 in chest ${at(l.coal)}`);
  }, 240_000);

  it('autoUnload: back home with 10 stacks of cobblestone, the chore unloads them', async () => {
    const b = bot!;
    const l = L!;
    const mob = b.built.mobility!;
    const away = { x: l.home.x + 0.5, y: F, z: l.home.z + 12.5 };
    await teleport(b, away);
    await b.truth.stuff(b.name, 'cobblestone', 10);
    await until(() => (mob.world.inventory.count('cobblestone') === 16 + 640 ? true : undefined), 10_000, 'the cobblestone in the model');
    b.settings.set('autoUnload', 'on');
    const before = b.home.chore.stats.unloads;
    const t0 = Date.now();
    const from = b.said.length;
    await b.command(`!goto ${l.home.x} ${l.home.y} ${l.home.z}`);
    await b.reply((s) => s.startsWith('arrived'), from, 60_000).catch(() => undefined);
    await until(() => (b.home.chore.stats.unloads > before ? true : undefined), 120_000, 'the chore to unload', 500);
    const rep = b.home.logistics.lastUnload!;
    const line = b.logs.filter((x) => x.includes(':home info unload:')).at(-1);
    notes.push(`chore: ${line} (${((Date.now() - t0) / 1000).toFixed(1)} s from the !goto)`);
    expect(rep.ok).toBe(true);
    expect(rep.moved.reduce((a, m) => a + (m.name === 'cobblestone' ? m.count : 0), 0)).toBe(640);
    expect(mob.world.inventory.count('cobblestone')).toBe(16);
    const dbl = await b.truth.box(l.empty);
    expect(dbl.counts.cobblestone).toBe(176 + 640);
    b.settings.set('autoUnload', 'off');
  }, 240_000);

  // decision 0166: the chests by item family
  const at = (p: { x: number; y: number; z: number }) => `${p.x} ${p.y} ${p.z}`;
  const dblName = (l: HomeLayout) => new RegExp(`double chest (${at(l.empty)}|${at(l.emptyOther)})`);
  /** `!unload` with what truth put in the inventory; the end line. */
  const unload = async (b: HomeBot): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!unload');
    const end = await b.reply((s) => s.startsWith('unloaded: ') || s.startsWith('unload: '), from, 180_000);
    await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 60_000, 'the unload done');
    notes.push(`unload: ${end} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return end;
  };

  it('unload by family: raw iron to the ores chest, birch logs to the wood chest, andesite to the stone (double) chest; wool with no family chest and no empty chest to the chest with the most room', async () => {
    const b = bot!;
    const l = L!;
    const inv = b.built.mobility!.world.inventory;
    await teleport(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.stuff(b.name, 'raw_iron', 1);
    await b.truth.stuff(b.name, 'birch_log', 1);
    await b.truth.stuff(b.name, 'andesite', 1);
    await b.truth.ok('give', [b.name, 'red_wool', 16]);
    await until(() => (inv.count('raw_iron') === 64 && inv.count('birch_log') === 64 && inv.count('andesite') === 64 && inv.count('red_wool') === 16 ? true : undefined), 10_000, 'the inventory in the model');
    await sleep(300);
    const plan = b.home.logistics.plan();
    notes.push(`family plan: ${plan.moves.map((m) => `${m.count} ${m.name} -> ${m.to} (${m.rule})`).join(', ')}`);
    expect(plan.moves.map((m) => `${m.name} ${m.rule}`)).toEqual(['raw_iron family', 'birch_log family', 'andesite family', 'red_wool any']);
    const end = await unload(b);
    expect(end).toContain(`64 raw_iron -> chest ${at(l.coal)}`);
    expect(end).toContain(`64 birch_log -> chest ${at(l.wood)} (wood)`);
    expect(end).toMatch(new RegExp(`64 andesite -> ${dblName(l).source}`));
    expect(end).toMatch(new RegExp(`16 red_wool -> ${dblName(l).source}`));
    expect((await b.truth.box(l.coal)).counts.raw_iron).toBe(64);
    expect((await b.truth.box(l.wood)).counts.birch_log).toBe(64);
    expect(await b.truth.counts(b.name)).toEqual({});
    const from = b.said.length;
    await b.command('!chests');
    const first = await b.reply((s) => s.startsWith('chests: '), from);
    await sleep(1500);
    const lines = b.said.slice(from);
    notes.push(`!chests: ${lines.join(' / ')}`);
    expect(first).toMatch(/^chests: 5 remembered \(5 reachable\): .* \| 4 families, 1 mixed$/);
    expect(lines.some((s) => s.startsWith('ores and ingots: 1 container'))).toBe(true);
    expect(lines.some((s) => s.startsWith('shulker boxes: 1 container'))).toBe(true);
    expect(lines.some((s) => s.startsWith('1 container holds more than one family: !chests sort'))).toBe(true);
  }, 240_000);

  it('a full family chest falls back: raw gold with the ores chest full goes to a chest with room, never stays carried', async () => {
    const b = bot!;
    const l = L!;
    const inv = b.built.mobility!.world.inventory;
    await b.truth.chestPut(l.coal, 'iron_ingot', 64, 'all');
    expect((await b.truth.box(l.coal)).free).toBe(0);
    const f0 = b.said.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), f0, 120_000);
    await teleport(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 });
    await b.truth.stuff(b.name, 'raw_gold', 1);
    await until(() => (inv.count('raw_gold') === 64 ? true : undefined), 10_000, 'the raw gold in the model');
    await sleep(300);
    const end = await unload(b);
    expect(end).toMatch(new RegExp(`64 raw_gold -> ${dblName(l).source}`));
    expect((await b.truth.box(l.coal)).counts.raw_gold).toBeUndefined();
    expect((await b.truth.box(l.empty)).counts.raw_gold).toBe(64);
    expect(inv.count('raw_gold')).toBe(0);
  }, 240_000);

  it('!chests sort: the double chest gives its raw gold to a new empty chest (the ores chest is full); the wool stays (no room for its family) and the reply says so', async () => {
    const b = bot!;
    const l = L!;
    const extra = { x: l.home.x + 3, y: F, z: l.home.z - 6 };
    await truthLoaded(b.truth, 'set', [extra.x, extra.y, extra.z, 'chest']);
    try {
      const f0 = b.said.length;
      await b.command('!chests scan');
      await b.reply((s) => /^chests: \d+ within /.test(s), f0, 120_000);
      const before = await b.truth.box(l.empty);
      const from = b.said.length;
      const t0 = Date.now();
      await b.command('!chests sort');
      expect(await b.reply((s) => s.startsWith('chests sort: '), from)).toBe('chests sort: moving stored stacks so each chest holds one family');
      const end = await b.reply((s) => s.startsWith('chests sort: ') && !s.startsWith('chests sort: moving'), from, 180_000);
      await until(() => (b.processes.userProcesses().length === 0 ? true : undefined), 60_000, 'the sort done');
      const after = await b.truth.box(l.empty);
      const target = await b.truth.box(extra);
      notes.push(`!chests sort: ${end} (${((Date.now() - t0) / 1000).toFixed(1)} s); double before ${JSON.stringify(before.counts)}, after ${JSON.stringify(after.counts)}; new chest ${JSON.stringify(target.counts)}`);
      expect(end).toMatch(new RegExp(`^chests sort: moved 64 raw_gold -> chest ${at(extra)} \\(ores and ingots\\); 1 kind stay where they are \\(no chest of their family and no empty chest has room: add a chest; 16 red_wool in ${dblName(l).source}\\)$`));
      expect(target.counts).toEqual({ raw_gold: 64 });
      expect(after.counts.raw_gold).toBeUndefined();
      expect(after.counts.red_wool).toBe(16);
      expect(after.counts.cobblestone).toBe(before.counts.cobblestone);
      expect(await b.truth.counts(b.name)).toEqual({});
    } finally {
      await truthLoaded(b.truth, 'container', [extra.x, extra.y, extra.z, 'clear']).catch(() => undefined);
      await truthLoaded(b.truth, 'set', [extra.x, extra.y, extra.z, 'air']).catch(() => undefined);
    }
  }, 300_000);

  it('the spare judgement: a plain iron sword beside a diamond one is thrown away, an enchanted one is stored, a Mending stone pickaxe stays carried', async () => {
    const b = bot!;
    const l = L!;
    const inv = b.built.mobility!.world.inventory;
    const enchant = async (s: number, ench: string): Promise<void> => {
      b.task.pve!.hotbar.select(s);
      await b.built.mobility!.loop.waitTicks(6);
      await homeCmd('enchant', b.name, ench, '1');
      await until(() => ((inv.slots[s]?.enchants ?? []).length > 0 ? true : undefined), 8000, `${ench} on slot ${s}`);
      b.task.pve!.hotbar.select(0);
      await b.built.mobility!.loop.waitTicks(6);
    };
    await teleport(b, { x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 });
    await b.truth.clearAround({ x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
    await b.truth.ok('clear', [b.name]);
    const kit: [number, string][] = [
      [0, 'diamond_sword'],
      [1, 'iron_sword'],
      [2, 'iron_sword'],
      [3, 'diamond_pickaxe'],
      [4, 'stone_pickaxe'],
    ];
    for (const [s, name] of kit) await b.truth.ok('setslot', [b.name, s, name, 1]);
    await until(() => (inv.count('iron_sword') === 2 && inv.count('stone_pickaxe') === 1 ? true : undefined), 10_000, 'the inventory in the model');
    await enchant(2, 'sharpness');
    await enchant(4, 'mending');
    const plan = b.home.logistics.plan();
    notes.push(`spares plan: junk ${JSON.stringify(plan.junk)}; moves ${plan.moves.map((m) => `${m.slot} ${m.name} -> ${m.to}`).join(', ')}`);
    expect(plan.junk.map((j) => j.slot)).toEqual([1]); // the plain sword only
    expect(plan.moves.map((m) => m.slot)).toEqual([2]); // the enchanted sword is stored; the Mending pickaxe stays
    const stored0 = (await b.truth.box(l.empty)).counts.iron_sword ?? 0;
    const all0 = await Promise.all([l.coal, l.wood, l.empty, l.boxes, l.barrel].map((p) => b.truth.box(p)));
    const end = await unload(b);
    expect(end).toMatch(/threw away 1 iron_sword \(junk\)/);
    const all1 = await Promise.all([l.coal, l.wood, l.empty, l.boxes, l.barrel].map((p) => b.truth.box(p)));
    const swords = (xs: { counts: Record<string, number> }[]) => xs.reduce((a, x) => a + (x.counts.iron_sword ?? 0), 0);
    expect(swords(all1) - swords(all0)).toBe(1);
    expect(inv.count('iron_sword')).toBe(0);
    expect(inv.slots.some((s) => s?.name === 'stone_pickaxe' && (s.enchants ?? []).some((e) => e.id === 26))).toBe(true);
    expect(inv.count('diamond_sword')).toBe(1);
    expect(inv.count('diamond_pickaxe')).toBe(1);
    notes.push(`spares: iron swords in the double chest ${stored0} -> ${(await b.truth.box(l.empty)).counts.iron_sword ?? 0}`);
    await b.truth.clearAround({ x: l.home.x + 0.5, y: F, z: l.home.z + 0.5 }, 20);
    await b.truth.ok('clear', [b.name]);
  }, 240_000);
});
