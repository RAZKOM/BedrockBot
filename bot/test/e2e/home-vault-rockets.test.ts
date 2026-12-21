// e2e (tag @bds), Track RF47, docs/home.md "The ender vault", decision 0176 addendum: the vault's rockets made by the bot
// on bds-home (flat, peaceful, noon), one afk-task bot in its own random area, home set where it stands, an ender chest by
// home. As on the Realm of check 42b: every rocket at home is in a shulker box of the owner's (in a chest), the paper and
// gunpowder lie loose in another chest, and the bot carries its own flight kit (64 rockets, the round of 22 paper and 22
// gunpowder for `fireworksKeep` 64).
//   chore     `autoVault` on, the kit `rockets 96`: the vault chore makes 96 rockets from 32 paper and 32 gunpowder out of
//             the chest, puts them into a new rockets box (an empty box from the chests at home) and the box into the
//             ender chest; the owner's rocket box is never opened, the bot's own rockets, paper and gunpowder stay
//   no paper  the paper gone from the chest, the kit `rockets 192`: `!vault status` and `!vault fill` say that none can be
//             made and why (`paper: none left over my own 22`); nothing is crafted, the carried round stays
// On 5bd91b38 the vault never crafts: the chore says `rockets: only in boxes at home` and does nothing.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLedger, vaultDiff } from '../../src/skills/home/vault.ts';
import { parseVaultKit } from '../../src/skills/home/vault-kit.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: the vault makes its rockets (Track RF47)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const ENDER = at(3, 0);
  const STOCK = at(-3, 0); // loose paper and gunpowder, an empty shulker box
  const OWNER = at(-3, 3); // the owner's box of 1 728 rockets
  const HOPPER = at(-3, 3, 1);
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('VaultRk');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 12, 5);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await set(ENDER, 'ender_chest');
    await set(STOCK, 'chest');
    await set(OWNER, 'chest');
    await b.truth.chestPut(STOCK, 'paper', 64, 2); // 128
    await b.truth.chestPut(STOCK, 'gunpowder', 64, 2);
    await b.truth.chestPut(STOCK, 'undyed_shulker_box', 1, 1);
    // the owner's box of rockets into its chest: dropped onto a hopper over the chest (no command gives a filled box)
    await set(HOPPER, 'hopper');
    await b.truth.ok('boxmix', [HOPPER.x, HOPPER.y + 1, HOPPER.z, 'firework_rocket', 64, 27]);
    let owner = await b.truth.box(OWNER);
    for (let i = 0; i < 20 && (owner.counts.undyed_shulker_box ?? 0) < 1; i++) {
      await sleep(500);
      owner = await b.truth.box(OWNER);
    }
    notes.push(`the owner's chest: ${JSON.stringify(owner.counts)}`);
    await set(HOPPER, 'air');
    // the bot's own flight kit: 64 rockets and the round of paper and gunpowder
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'firework_rocket', 64]);
    await b.truth.ok('give', [b.name, 'paper', 22]);
    await b.truth.ok('give', [b.name, 'gunpowder', 22]);
    const inv = b.built.mobility!.world.inventory;
    await until(() => (inv.count('gunpowder') === 22 && inv.count('paper') === 22 && inv.count('firework_rocket') === 64 ? true : undefined), 10_000, 'the flight kit in the model');
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      bot.settings.set('autoVault', false);
      for (const p of [STOCK, OWNER]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 12, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-vault-rockets e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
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
  const diff = (b: HomeBot, kit: string) => {
    const m = b.home.enderMemory!();
    return vaultDiff(readLedger(m.slots(), m.labels(), m.readAt), parseVaultKit(kit));
  };

  it('chore: autoVault makes 96 rockets from the loose paper and gunpowder at home and stores them in a new rockets box', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const KIT = 'rockets 96, elytras 0, emergency off, bulk 0';
    const scan = await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    expect(scan).toMatch(/read [1-9]/);
    const ownerRec = b.home.memory().all().find((r) => r.x === OWNER.x && r.z === OWNER.z);
    notes.push(`the owner's chest's record: ${JSON.stringify({ contents: ownerRec?.contents, inBoxes: ownerRec?.inBoxes })}`);
    expect(ownerRec?.inBoxes?.firework_rocket).toBe(1728);
    b.settings.set('vaultKit', KIT);
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('autoVault', true);
    // (the chore's first pass reads the ender chest, then takes its step: `read my ender chest; made ...`)
    let line: string;
    try {
      line = await until(() => b.logs.slice(from).find((x) => /vault chore: (read my ender chest; )?(made|topped|making|topping)|vault chore: .*next look in/.test(x)), 180_000, 'the chore\'s rockets step');
    } finally {
      notes.push(`vault log:\n    ${b.logs.slice(from).filter((x) => /vault|ender|craft/.test(x)).slice(-20).join('\n    ')}`);
    }
    notes.push(`chore: ${line} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    b.settings.set('autoVault', false);
    expect(line).toMatch(/vault chore: (read my ender chest; )?made 96 rockets for the rockets box \(32 paper, 32 gunpowder\)$/);
    // a fresh read of the ender chest: the rockets box holds the 96
    const read = await b.home.ender!.session(() => false, () => Promise.resolve(true));
    expect(read.ok).toBe(true);
    const d = diff(b, KIT);
    notes.push(`after: ${JSON.stringify(d.themes.map((t) => [t.theme, t.slot, t.short]))}`);
    expect(d.themes.map((t) => [t.theme, t.short])).toEqual([['rockets', 0]]);
    expect(d.themes[0]!.slot).toBeDefined();
    // the materials out of the chest, the box too; the owner's box untouched; the bot's own kit still carried
    const stock = await b.truth.box(STOCK);
    expect(stock.counts.paper).toBe(96);
    expect(stock.counts.gunpowder).toBe(96);
    expect(stock.counts.undyed_shulker_box ?? 0).toBe(0);
    const owner = await b.truth.box(OWNER);
    expect(owner.counts.undyed_shulker_box).toBe(1);
    expect(owner.counts.firework_rocket ?? 0).toBe(0);
    const carried = await b.truth.counts(b.name);
    expect(carried.firework_rocket).toBe(64);
    expect(carried.paper).toBe(22);
    expect(carried.gunpowder).toBe(22);
    expect(inv.count('firework_rocket')).toBe(64);
  }, 300_000);

  it('no paper: `!vault status` and `!vault fill` say none can be made and why; nothing crafted', async () => {
    const b = bot!;
    const KIT = 'rockets 192, elytras 0, emergency off, bulk 0';
    await truthLoaded(b.truth, 'container', [STOCK.x, STOCK.y, STOCK.z, 'clear']);
    await b.truth.chestPut(STOCK, 'gunpowder', 64, 1);
    const scan = await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    expect(scan).toMatch(/read [1-9]/);
    b.settings.set('vaultKit', KIT);
    const from = b.said.length;
    await b.command('!vault status');
    await b.reply((s) => s.startsWith('vault: autoVault'), from, 30_000);
    const lines = b.said.slice(from);
    notes.push(`!vault status -> ${lines.join(' | ')}`);
    expect(lines).toContain('vault: rockets 96/192: none to make (paper: none left over my own 22)');
    const fill = await run(b, '!vault fill', (s) => s.startsWith('vault: ') && !s.startsWith('vault: filling'), 120_000);
    expect(fill).toMatch(/rockets: only in boxes at home, none to make \(paper: none left over my own 22\)/);
    const carried = await b.truth.counts(b.name);
    expect(carried.paper).toBe(22);
    expect(carried.gunpowder).toBe(22);
    expect(carried.firework_rocket).toBe(64);
    expect((await b.truth.box(STOCK)).counts.gunpowder).toBe(64);
  }, 240_000);
});
