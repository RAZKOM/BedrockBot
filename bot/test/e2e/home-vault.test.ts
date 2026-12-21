// e2e (tag @bds), Track EV1, docs/home.md "The ender vault", decision 0176: the bot's ender chest as its vault on
// bds-home (flat, peaceful, truth pack with the `truth/silk_book` loot table), one afk-task bot in its own random area,
// home set where it stands; an ender chest standing by home (anyone's: the bot's ender inventory is reached by any).
//   silk     a chest at home holds a Silk Touch book (`/loot insert ... loot "truth/silk_book"`) and a plain diamond
//            pickaxe, an anvil stands by home, the bot is at level 30: `!get silk_touch_pickaxe` makes a diamond pickaxe
//            with Silk Touch for 4 levels (the book and the pickaxe gone from the chest)
//   fill     the chests at home hold the emergency kit (iron armour and tools, bread, cobblestone, a water bucket,
//            torches), 192 rockets and 4 empty boxes; `!vault fill` makes the emergency box, the rocket box (128) and
//            one empty bulk box in the ender chest; a fresh read of the ender chest shows the kit complete
//   re-kit   the inventory cleared, the spawn point at home, /kill: after the respawn the bot takes the emergency box out,
//            wears the iron armour and carries the tools; the box goes back in empty with its label
//   bulk     40 blocks from home with a full box of raw iron, the carried ender chest and a Silk Touch pickaxe, the
//            inventory full: the stash step puts the full box into the vault and takes the empty bulk box out, the box
//            step fills that one; the ender chest is picked up again
// On 7347d0ca none of this exists (`!get silk_touch_pickaxe` is no item, `!vault` no command, the stash step has no
// vault step).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { stashFor } from '../../src/skills/container/stash.ts';
import { carriedBoxes } from '../../src/skills/home/boxing.ts';
import { isSilkPickaxe } from '../../src/skills/home/ender.ts';
import { readLedger, vaultDiff } from '../../src/skills/home/vault.ts';
import { parseVaultKit } from '../../src/skills/home/vault-kit.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const KIT = 'rockets 128, elytras 0, emergency on, food 16, blocks 32, torches 16, bulk 1';

describe.skipIf(!E2E)('@bds home: the ender vault (Track EV1)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const ENDER = at(3, 0);
  const KITCHEST = at(-3, 0);
  const ROCKETS = at(-3, 2);
  const BOOKS = at(-3, -2);
  const ANVIL = at(0, 3);
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Vault');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 12, 5);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await set(ENDER, 'ender_chest');
    for (const p of [KITCHEST, ROCKETS, BOOKS]) await set(p, 'chest');
    await set(ANVIL, 'anvil');
    for (const [id, n] of [['iron_helmet', 1], ['iron_chestplate', 1], ['iron_leggings', 1], ['iron_boots', 1], ['iron_sword', 1], ['iron_pickaxe', 1], ['iron_axe', 1], ['iron_shovel', 1], ['bread', 64], ['cobblestone', 64], ['water_bucket', 1], ['torch', 64]] as const) await b.truth.chestPut(KITCHEST, id, n);
    await b.truth.chestPut(ROCKETS, 'firework_rocket', 64, 3);
    await b.truth.chestPut(ROCKETS, 'undyed_shulker_box', 1, 4);
    await b.truth.chestPut(BOOKS, 'diamond_pickaxe', 1);
    await homeCmd('loot', 'insert', String(BOOKS.x), String(BOOKS.y), String(BOOKS.z), 'loot', '"truth/silk_book"');
    await homeCmd('xp', '30L', b.name);
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      for (const p of [KITCHEST, ROCKETS, BOOKS]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 12, 5).catch(() => undefined);
      await clearAreaHome(bot.truth, { x: c.x + 40, z: c.z }, 8, 5).catch(() => undefined);
      await homeCmd('xp', '-1000L', bot.name).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-vault e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  let lastLines: string[] = [];
  const run = async (b: HomeBot, cmd: string, end: (s: string) => boolean, ms = 180_000): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const line = await b.reply(end, from, ms);
    await sleep(300);
    lastLines = b.said.slice(from);
    notes.push(`${cmd} -> ${lastLines.join(' | ')} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return line;
  };
  /** The ledger as the ender memory holds it, against the test's kit. */
  const diff = (b: HomeBot) => {
    const m = b.home.enderMemory!();
    return vaultDiff(readLedger(m.slots(), m.labels(), m.readAt), parseVaultKit(KIT));
  };

  it('silk: a Silk Touch book from a chest at home on a plain diamond pickaxe at the anvil, for 4 levels', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const self = b.built.mobility!.world.self;
    await until(() => ((self.level ?? 0) >= 30 ? true : undefined), 10_000, 'level 30 in the model');
    const scan = await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    expect(scan).toMatch(/read [1-9]/);
    const silkRec = b.home.memory().all().find((r) => r.x === BOOKS.x && r.z === BOOKS.z);
    notes.push(`the book chest's record: ${JSON.stringify({ contents: silkRec?.contents, silk: silkRec?.silk })}`);
    expect(silkRec?.silk).toEqual({ enchanted_book: 1 });
    const before = self.level ?? 0;
    const line = await run(b, '!get silk_touch_pickaxe', (s) => s.startsWith('get silk_touch_pickaxe:'), 180_000);
    expect(line).toMatch(/^get silk_touch_pickaxe: made one: a diamond pickaxe with Silk Touch for 4 levels at the anvil at -?\d+ -?\d+ -?\d+ \(slot \d+\); it picks my ender chest up again$/);
    expect(inv.slots.slice(0, 36).some((s) => isSilkPickaxe(s))).toBe(true);
    await until(() => (self.level === before - 4 ? true : undefined), 10_000, 'the level 4 lower');
    const chest = await b.truth.box(BOOKS);
    expect(chest.counts.enchanted_book ?? 0).toBe(0);
    expect(chest.counts.diamond_pickaxe ?? 0).toBe(0);
    expect((await b.truth.counts(b.name)).diamond_pickaxe).toBe(1);
  }, 300_000);

  it('fill: `!vault fill` makes the emergency box, the rocket box and an empty bulk box from the chests at home', async () => {
    const b = bot!;
    b.settings.set('vaultKit', KIT);
    const line = await run(b, '!vault fill', (s) => s.startsWith('vault: ') && !s.startsWith('vault: filling'), 300_000);
    notes.push(`vault log:\n    ${b.logs.filter((x) => /vault|ender|box/.test(x)).slice(-30).join('\n    ')}`);
    // 4 armour pieces, 4 tools, 16 bread, 32 cobblestone, a water bucket, 16 torches
    expect(line).toBe('vault: made the emergency box (73 items); made the rockets box (128 items); put in 1 empty box; the vault holds the whole kit');
    // a fresh read of the ender chest (the server's window)
    const read = await b.home.ender!.session(() => false, () => Promise.resolve(true));
    expect(read.ok).toBe(true);
    const d = diff(b);
    notes.push(`after the fill: ${JSON.stringify(d.themes.map((t) => [t.theme, t.slot, t.short]))}, bulk ${JSON.stringify(d.bulk)}`);
    expect(d.themes.map((t) => [t.theme, t.short])).toEqual([['emergency', 0], ['rockets', 0]]);
    expect(d.themes.every((t) => t.slot !== undefined)).toBe(true);
    expect(d.bulk).toMatchObject({ want: 1, empty: 1 });
    const kit = await b.truth.box(KITCHEST);
    expect(kit.counts.iron_helmet ?? 0).toBe(0);
    expect(kit.counts.bread).toBe(48);
    expect((await b.truth.box(ROCKETS)).counts.firework_rocket).toBe(64);
    // nothing of the kit left carried (the box took what was gathered)
    const carried = await b.truth.counts(b.name);
    expect(carried.iron_helmet ?? 0).toBe(0);
    expect(carried.firework_rocket ?? 0).toBe(0);
  }, 420_000);

  it('re-kit: after a death the emergency box is taken out, worn and carried; the empty box goes back', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    await b.truth.ok('clear', [b.name]);
    await homeCmd('spawnpoint', b.name, String(c.x), String(F), String(c.z));
    await sleep(500);
    const from = b.said.length;
    const t0 = Date.now();
    await b.truth.ok('kill', [b.name]);
    const line = await b.reply((s) => s.startsWith('vault: re-kitted') || s.startsWith('vault: no re-kit'), from, 180_000);
    notes.push(`re-kit: ${line} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    expect(line).toBe('vault: re-kitted from my emergency box (73 items); wearing 4 pieces');
    const worn = survivalKitOf(b.task)!.armour.worn();
    expect(worn.map((w) => w?.name)).toEqual(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']);
    expect(inv.count('iron_pickaxe')).toBe(1);
    expect(inv.count('bread')).toBe(16);
    const d = diff(b);
    const em = d.themes.find((t) => t.theme === 'emergency')!;
    expect(em.slot).toBeDefined(); // back in, labelled, empty
    expect(em.short).toBeGreaterThan(0);
  }, 300_000);

  it('bulk: away from home a full box goes into the vault and the empty bulk box comes out for the produce', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    const off = { x: c.x + 40, z: c.z };
    await clearAreaHome(b.truth, off, 8, 5);
    await teleport(b, { x: off.x + 0.5, y: F, z: off.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    // a Silk Touch pickaxe (slot 8), the ender chest, a full box of raw iron (dropped and picked up)
    await b.truth.ok('setslot', [b.name, 8, 'diamond_pickaxe', 1, 0]);
    await until(() => (inv.slots[8]?.name === 'diamond_pickaxe' ? true : undefined), 5000, 'the pickaxe in slot 8');
    const hotbar = b.task.pve?.hotbar ?? (mob.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar;
    hotbar?.select(8);
    await mob.loop.waitTicks(10);
    await homeCmd('enchant', b.name, 'silk_touch', '1');
    await until(() => (isSilkPickaxe(inv.slots[8]) ? true : undefined), 5000, 'Silk Touch on the pickaxe');
    hotbar?.select(0);
    await b.truth.ok('give', [b.name, 'ender_chest', 1]);
    const drop = { x: off.x, y: F, z: off.z + 3 };
    await b.truth.ok('boxmix', [drop.x, drop.y, drop.z, 'raw_iron', 64, 27]);
    await sleep(500);
    for (let i = 0; i < 3 && !carriedBoxes(inv).some((x) => x.used === 27); i++) await mob.skills.collect(5, 160, { origin: { x: drop.x + 0.5, y: F, z: drop.z + 0.5 }, filter: (it) => isShulkerBox(it.name) });
    await until(() => (carriedBoxes(inv).some((x) => x.used === 27) ? true : undefined), 10_000, 'the full box carried');
    await teleport(b, { x: off.x + 0.5, y: F, z: off.z + 0.5 });
    await b.truth.ok('give', [b.name, 'diamond', 30]);
    await until(() => (inv.count('diamond') === 30 ? true : undefined), 10_000, '30 diamonds in the model');
    const free = inv.freeSlots().length;
    await b.truth.ok('give', [b.name, 'cobblestone', 64 * free]);
    await until(() => (inv.freeSlots().length === 0 ? true : undefined), 10_000, 'the inventory full');
    const st = stashFor(b.processes)!;
    const t0 = Date.now();
    const ok = await st.ifFull({ label: 'mine', wanted: (n) => n === 'diamond' });
    const steps = st.attempts.at(-1)?.steps ?? [];
    notes.push(`stash ${String(ok)} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(steps.map((s) => ({ kind: s.kind, total: s.total, moved: s.moved, reason: s.reason })))}`);
    const v = steps.findIndex((s) => s.kind === 'vault');
    expect(v).toBeGreaterThanOrEqual(0);
    expect(steps[v]!.moved).toMatchObject({ 'full shulker box': 1, 'empty shulker box out': 1 });
    expect(steps.findIndex((s) => s.kind === 'shulker')).toBeGreaterThan(v);
    expect(steps.some((s) => s.kind === 'shulker' && (s.moved.diamond ?? 0) > 0)).toBe(true);
    const boxes = carriedBoxes(inv);
    expect(boxes.some((x) => x.used === 27 && (x.contents.raw_iron ?? 0) > 0)).toBe(false); // the iron box is in the vault
    expect(boxes.some((x) => (x.contents.diamond ?? 0) === 30)).toBe(true);
    expect(inv.count('ender_chest')).toBe(1); // picked up again
    expect(b.built.mobility!.world.find((x) => x.name === 'ender_chest', { origin: { x: off.x + 0.5, y: F, z: off.z + 0.5 }, radius: 8, max: 4 })).toEqual([]);
    const m = b.home.enderMemory!();
    const l = readLedger(m.slots(), m.labels(), m.readAt);
    const iron = l.boxes.find((x) => x.contents.raw_iron === 1728);
    expect(iron).toMatchObject({ theme: 'bulk', labelled: true, used: 27 });
  }, 300_000);
});
