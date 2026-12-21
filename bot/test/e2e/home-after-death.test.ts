// e2e (tag @bds), Track RF36, docs/survival.md "After a respawn": after a death that lost the bot's things (keepInventory
// off), on bds-home (flat, peaceful, the clock at noon), one afk-task bot in its own random area, home set where it
// stands, an ender chest by home with the vault's emergency box filled by `!vault fill` from a chest at home.
//   rekit    the spawn point 30 blocks from home with 3 grown cows by it (a hunt in reach, nothing hostile), the bot killed
//            90 blocks from home with a stone sword and cobblestone (no food: the food chore wants a hunt): after the
//            respawn it walks home and re-kits from the emergency box before any chore; no hunt starts before the
//            re-kit's line (on 961aac72 the food chore hunted the cows at once, bare, and the re-kit judged the ender
//            chest from there: none near, no re-kit)
//   drops    killed 25 blocks from home with its own crossbow (worn), 64 rockets, an iron sword, bread and cobblestone,
//            the spawn point 6 blocks from the spot: it picks every stack of its own up before it goes home (on 961aac72
//            it walked home and left them lying)
//   junk     a chest at home holding a diamond sword, a golden boot and 2 crossbows: `!unload` stores the bot's own iron
//            sword and worn crossbow (the junk rule keeps its own gear) and throws nothing of them (on 961aac72 both were
//            thrown away as mob gear no better than what the home holds)
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLedger, vaultDiff } from '../../src/skills/home/vault.ts';
import { parseVaultKit } from '../../src/skills/home/vault-kit.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const KIT = 'rockets 0, elytras 0, emergency on, food 16, blocks 32, torches 16, bulk 0';

describe.skipIf(!E2E)('@bds home: after a death, the way home, the drops and the re-kit first (Track RF36)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const ENDER = at(3, 0);
  const KITCHEST = at(-3, 0);
  const GEAR = at(-3, 2);
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);
  const logsSince = (b: HomeBot, from: number): string[] => b.logs.slice(from);

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Death');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 12, 5);
    for (const dx of [-25, 30, 90]) await clearAreaHome(b.truth, { x: c.x + dx, z: c.z }, 10, 5);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await set(ENDER, 'ender_chest');
    for (const p of [KITCHEST, GEAR]) await set(p, 'chest');
    for (const [id, n] of [['iron_helmet', 1], ['iron_chestplate', 1], ['iron_leggings', 1], ['iron_boots', 1], ['iron_sword', 1], ['iron_pickaxe', 1], ['iron_axe', 1], ['iron_shovel', 1], ['bread', 64], ['cobblestone', 64], ['water_bucket', 1], ['torch', 64]] as const) await b.truth.chestPut(KITCHEST, id, n);
    await b.truth.chestPut(GEAR, 'undyed_shulker_box', 1, 2);
    b.settings.set('vaultKit', KIT);
    const from = b.said.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    await b.command('!vault fill');
    const line = await b.reply((s) => s.startsWith('vault: ') && !s.startsWith('vault: filling'), from, 300_000);
    notes.push(`fill: ${line}`);
    const m = b.home.enderMemory!();
    const em = vaultDiff(readLedger(m.slots(), m.labels(), m.readAt), parseVaultKit(KIT)).themes.find((t) => t.theme === 'emergency');
    expect(em?.short).toBe(0);
    await homeCmd('gamerule', 'keepinventory', 'false');
  }, 600_000);

  afterAll(async () => {
    if (bot) {
      await homeCmd('kill', '@e[type=cow]').catch(() => undefined);
      await homeCmd('kill', '@e[type=item]').catch(() => undefined);
      await clearAreaHome(bot.truth, c, 12, 5).catch(() => undefined);
      for (const dx of [-25, 30, 90]) await clearAreaHome(bot.truth, { x: c.x + dx, z: c.z }, 10, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-after-death e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('rekit: killed away from home with a hunt in reach: home and the re-kit first, no hunt before it', async () => {
    const b = bot!;
    const R = at(30, 0);
    for (const [dx, dz] of [[6, 0], [8, 3], [7, -3]] as const) await homeCmd('summon', 'cow', String(R.x + dx + 0.5), String(F), String(R.z + dz + 0.5), '0', '0', 'minecraft:ageable_grow_up');
    await homeCmd('spawnpoint', b.name, String(R.x), String(F), String(R.z));
    const D = at(90, 0);
    await teleport(b, { x: D.x + 0.5, y: F, z: D.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stone_sword', 1]);
    await b.truth.ok('give', [b.name, 'cobblestone', 16]);
    await sleep(500);
    b.settings.set('autoFood', 'on');
    const from = b.said.length;
    const log0 = b.logs.length;
    const t0 = Date.now();
    await b.truth.ok('kill', [b.name]);
    let line: string;
    try {
      line = await b.reply((s) => s.startsWith('vault: re-kitted') || s.startsWith('vault: no re-kit'), from, 150_000);
    } finally {
      notes.push(`rekit log:\n    ${logsSince(b, log0).filter((x) => /respawn|returning|food|vault|drops|after death|process:/.test(x)).slice(0, 40).join('\n    ')}`);
    }
    notes.push(`rekit: ${line} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    const at0 = b.built.mobility!.loop.state.pos;
    expect(line).toMatch(/^vault: re-kitted from my emergency box \(\d+ items\); wearing 4 pieces$/);
    expect(Math.hypot(at0.x - c.x - 0.5, at0.z - c.z - 0.5)).toBeLessThan(12); // at home
    const before = logsSince(b, log0);
    expect(before.filter((x) => /process: food started|food chore: .*hunting/.test(x))).toEqual([]);
    b.settings.set('autoFood', 'off');
    await homeCmd('kill', '@e[type=cow]');
  }, 300_000);

  it('drops: killed 25 blocks from home with the spawn point 6 off: every stack of its own picked up before it goes home', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const S = at(-25, 0);
    await homeCmd('spawnpoint', b.name, String(S.x), String(F), String(S.z + 6));
    await teleport(b, { x: S.x + 0.5, y: F, z: S.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('setslot', [b.name, 3, 'crossbow', 1, 160]);
    await b.truth.ok('give', [b.name, 'firework_rocket', 64]);
    await b.truth.ok('give', [b.name, 'iron_sword', 1]);
    await b.truth.ok('give', [b.name, 'bread', 16]);
    await b.truth.ok('give', [b.name, 'cobblestone', 32]);
    await until(() => (inv.count('cobblestone') === 32 ? true : undefined), 5000, 'the things in the model');
    await sleep(500);
    const log0 = b.logs.length;
    const t0 = Date.now();
    await b.truth.ok('kill', [b.name]);
    const want = { crossbow: 1, firework_rocket: 64, iron_sword: 1, bread: 16, cobblestone: 32 };
    let got: Record<string, number> = {};
    try {
      await until(async () => {
        got = await b.truth.counts(b.name);
        return Object.entries(want).every(([k, n]) => (got[k] ?? 0) >= n) ? true : undefined;
      }, 90_000, 'every stack of its own back');
    } finally {
      notes.push(`drops: ${JSON.stringify(got)} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n    ${logsSince(b, log0).filter((x) => /respawn|returning|drops|after death|process:|vault|loot:/.test(x)).slice(0, 40).join('\n    ')}`);
    }
    // the sweep's end line comes when its collect ends, a moment after the last pickup
    await until(() => (logsSince(b, log0).some((x) => x.includes('drops: picked up')) ? true : undefined), 15_000, 'the sweep\'s end line');
  }, 240_000);

  it('junk: `!unload` stores its own iron sword and worn crossbow, throws neither', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await b.truth.chestPut(GEAR, 'diamond_sword', 1);
    await b.truth.chestPut(GEAR, 'golden_boots', 1);
    await b.truth.chestPut(GEAR, 'crossbow', 1, 2);
    // its own: given, not picked up from the ground (the drops case's are its own too)
    if (inv.count('crossbow') < 1) await b.truth.ok('setslot', [b.name, 3, 'crossbow', 1, 160]);
    if (inv.count('iron_sword') < 1) await b.truth.ok('give', [b.name, 'iron_sword', 1]);
    await b.truth.ok('give', [b.name, 'rotten_flesh', 3]);
    await until(() => (inv.count('rotten_flesh') === 3 ? true : undefined), 5000, 'the flesh in the model');
    const from = b.said.length;
    const log0 = b.logs.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    await b.command('!unload');
    const end = await b.reply((s) => s.startsWith('unloaded: ') || s.startsWith('unload: '), from, 180_000);
    // what was thrown: the `threw away ... (junk)` parts of the lines only (the unload's line also names what it stored)
    const thrown = logsSince(b, log0).flatMap((x) => [...x.matchAll(/threw away ([^;]*?) \(junk\)/g)].map((m) => m[1]!));
    notes.push(`unload: ${end}\n    thrown: ${thrown.join(' | ')}`);
    expect(thrown.join(' ')).not.toMatch(/crossbow|iron_sword/);
    expect(thrown.join(' ')).toMatch(/rotten_flesh/); // the junk rule still throws junk
    const carried = await b.truth.counts(b.name);
    const chest = await b.truth.box(GEAR);
    const kit = await b.truth.box(KITCHEST);
    notes.push(`after: carried ${JSON.stringify(carried)}, gear chest ${JSON.stringify(chest.counts)}`);
    expect((carried.crossbow ?? 0) + (chest.counts.crossbow ?? 0) + (kit.counts.crossbow ?? 0)).toBe(3);
    expect((carried.iron_sword ?? 0) + (chest.counts.iron_sword ?? 0) + (kit.counts.iron_sword ?? 0)).toBeGreaterThanOrEqual(1);
  }, 300_000);
});
