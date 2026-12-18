// e2e (tag @bds), Track EC1, docs/home.md "The ender chest", decision 0175: the bot's own ender chest on bds-home (flat,
// peaceful, truth pack), one afk-task bot in its own random area, its home set where it stands (no chests).
//   craft     `!get ender_chest` with nothing carried says what is short; with 8 obsidian, an eye of ender and a crafting
//             table carried it makes one (truth: 1 ender_chest, no obsidian or eye left)
//   no silk   a plain diamond pickaxe: `!put diamond 5 in ender` sets it down, puts 5 in and leaves it standing (a plain
//             pickaxe breaks it into obsidian); a dig of it by any other skill is refused and it still stands; `!bring
//             diamond 5 from ender` takes them out of that standing one (no dig)
//   silk      a Silk Touch diamond pickaxe: the next `!put` uses the standing one and picks it up again; one more `!put`
//             sets the carried one down and picks it up; `!bring diamond 10 from ender to home` the same; at the end the bot
//             carries 20 diamonds and its ender chest, and no ender chest stands in the area
//   RF35      40 blocks from home `!bring diamond 5 from ender to Nobody` (no such player online) takes them out and keeps
//             them where the bot stands, no walk (on 3cc5e044 it walked home); the stash step with the inventory full keeps
//             22 gunpowder and 9 paper carried and puts the diamonds and raw iron in (on 3cc5e044 the gunpowder went in);
//             a `!bring ... from ender` from the console (no position) keeps them where the bot stands
// On 7023a4d8 none of this exists (`!put ... in ender` is a usage error, `!get ender_chest` crafts with the eye as any
// ingredient and nothing opens an ender chest: the chest skill answered `not_a_container:ender_chest`).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stashFor } from '../../src/skills/container/stash.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: the bot\'s ender chest (Track EC1)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Ender');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: area.x + 0.5, y: F, z: area.z + 0.5 }); // the area's chunks load round the bot
    await clearAreaHome(b.truth, area, 12, 5);
    await teleport(b, { x: area.x + 0.5, y: F, z: area.z + 0.5 });
    b.task.home!.set({ x: area.x, y: F, z: area.z });
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, area, 12, 5).catch(() => undefined);
      await bot.truth.clearAround({ x: area.x + 0.5, y: F, z: area.z + 0.5 }, 16).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-ender e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const standing = (b: HomeBot) =>
    b.built.mobility!.world.find((x) => x.name === 'ender_chest', { origin: { x: area.x + 0.5, y: F, z: area.z + 0.5 }, radius: 12, max: 8 }).map((q) => ({ x: q.x, y: q.y, z: q.z }));

  /** a diamond pickaxe in slot 8, held, with Silk Touch when asked. */
  const pickaxe = async (b: HomeBot, silk: boolean): Promise<void> => {
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    await b.truth.ok('setslot', [b.name, 8, 'diamond_pickaxe', 1, 0]);
    await until(() => (inv.slots[8]?.name === 'diamond_pickaxe' && !(inv.slots[8]?.enchants ?? []).length ? true : undefined), 5000, 'a plain pickaxe in slot 8');
    if (!silk) return;
    const hotbar = b.task.pve?.hotbar ?? (mob.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar;
    hotbar?.select(8);
    await mob.loop.waitTicks(10);
    await homeCmd('enchant', b.name, 'silk_touch', '1');
    await until(() => ((inv.slots[8]?.enchants ?? []).some((e) => e.id === 16) ? true : undefined), 5000, 'Silk Touch on the pickaxe');
    hotbar?.select(0);
    await mob.loop.waitTicks(10);
  };

  /** the lines said since the last `run` (RC34: a `!put` near the bot says one line, at its end). */
  let lastLines: string[] = [];
  const run = async (b: HomeBot, cmd: string, end: (s: string) => boolean, ms = 120_000): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const line = await b.reply(end, from, ms);
    await sleep(300);
    lastLines = b.said.slice(from);
    notes.push(`${cmd} -> ${lastLines.join(' | ')} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return line;
  };

  it('crafts one from 8 obsidian and an eye of ender, only when asked; nothing short is crafted', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    await b.truth.ok('clear', [b.name]);
    await sleep(300);
    const short = await run(b, '!get ender_chest', (s) => s.startsWith('get ender_chest'), 30_000);
    expect(short).toContain('8 obsidian and 1 eye of ender short');
    expect((await b.truth.counts(b.name)).ender_chest ?? 0).toBe(0);
    await b.truth.ok('give', [b.name, 'obsidian', 8]);
    await b.truth.ok('give', [b.name, 'ender_eye', 1]);
    await b.truth.ok('give', [b.name, 'crafting_table', 1]);
    await until(() => (inv.count('obsidian') === 8 && inv.count('ender_eye') === 1 ? true : undefined), 10_000, 'the ingredients in the model');
    await sleep(300);
    const made = await run(b, '!get ender_chest', (s) => s.startsWith('get ender_chest: made'), 120_000);
    expect(made).toBe('get ender_chest: made 1');
    const counts = await b.truth.counts(b.name);
    notes.push(`after the craft: ${JSON.stringify(counts)}`);
    expect(counts.ender_chest).toBe(1);
    expect(counts.obsidian ?? 0).toBe(0);
    expect(counts.ender_eye ?? 0).toBe(0);
  }, 240_000);

  it('no Silk Touch: set down, used and left standing; never dug; taken from while it stands', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    await teleport(b, { x: area.x + 0.5, y: F, z: area.z + 0.5 });
    await b.truth.ok('give', [b.name, 'diamond', 20]);
    await pickaxe(b, false);
    await until(() => (inv.count('diamond') === 20 ? true : undefined), 10_000, '20 diamonds in the model');
    const put = await run(b, '!put diamond 5 in ender', (s) => s.startsWith('put: '), 60_000);
    expect(put).toMatch(/^put: 5 diamond into my ender chest, left standing at -?\d+ -?\d+ -?\d+ \(no Silk Touch pickaxe/);
    expect(lastLines).toEqual([put]); // one line, at the end (no walk)
    const at = standing(b);
    expect(at).toHaveLength(1);
    expect((await b.truth.counts(b.name)).diamond).toBe(15);
    expect(inv.count('ender_chest')).toBe(0);
    const ender = b.home.ender!;
    expect(b.home.enderMemory!().counts()).toEqual({ diamond: 5 });
    // any other dig of it is refused (a plain pickaxe would break it into 8 obsidian); it still stands
    const dug = await mob.skills.dig(at[0]!);
    notes.push(`dig of the standing ender chest: ${JSON.stringify(dug)}`);
    expect(dug.ok).toBe(false);
    expect(dug).toMatchObject({ ok: false, reason: 'ender_chest_kept' });
    expect(await ender.pickUp(at[0]!)).toEqual({ ok: false, reason: 'no Silk Touch pickaxe to pick it up (a plain one breaks it into obsidian)' });
    await sleep(500);
    expect(standing(b)).toEqual(at);
    // the standing one is used by !bring (no dig)
    // (Track RF35: from the console, which has no position: kept where the bot stands)
    const back = await run(b, '!bring diamond 5 from ender', (s) => s.startsWith('brought ') || s.startsWith('took ') || s.startsWith('bring: '), 90_000);
    expect(back).toMatch(/^took 5 diamonds \(from the ender chest at -?\d+ -?\d+ -?\d+\); I keep them here$/);
    expect((await b.truth.counts(b.name)).diamond).toBe(20);
    expect(standing(b)).toEqual(at);
    expect(b.home.enderMemory!().counts()).toEqual({});
  }, 300_000);

  it('Silk Touch: the one left standing is picked up after its next use; the carried one is set down and picked up', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    await pickaxe(b, true);
    const first = await run(b, '!put diamond 5 in ender', (s) => s.startsWith('put: '), 60_000);
    expect(first).toMatch(/^put: 5 diamond into my ender chest at -?\d+ -?\d+ -?\d+, picked up again$/);
    await until(() => (inv.count('ender_chest') === 1 ? true : undefined), 10_000, 'the ender chest carried again');
    expect(standing(b)).toEqual([]);
    const second = await run(b, '!put diamond 5 in ender', (s) => s.startsWith('put: '), 60_000);
    expect(second).toBe('put: 5 diamond into my ender chest, set down and picked up again');
    expect(standing(b)).toEqual([]);
    expect(b.home.enderMemory!().counts()).toEqual({ diamond: 10 });
    expect((await b.truth.counts(b.name)).diamond).toBe(10);
    const back = await run(b, '!bring diamond 10 from ender to home', (s) => s.startsWith('brought ') || s.startsWith('bring: '), 90_000); // (Track RF35: `home` said: taken home)
    expect(back).toMatch(/^brought 10 diamonds home \(from my ender chest, set down and picked up again/);
    const counts = await b.truth.counts(b.name);
    notes.push(`at the end: ${JSON.stringify(counts)}`);
    expect(counts.diamond).toBe(20);
    expect(counts.ender_chest).toBe(1);
    expect(counts.obsidian ?? 0).toBe(0);
    expect(standing(b)).toEqual([]);
    expect(b.home.enderMemory!().counts()).toEqual({});
    notes.push(`ender log:\n    ${b.logs.filter((x) => x.includes('ender')).slice(-30).join('\n    ')}`);
  }, 300_000);

  it('Track RF35: a bring from it for a player not online keeps them where the bot stands; the stash step keeps the gunpowder out', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const put = await run(b, '!put diamond 10 in ender', (s) => s.startsWith('put: '), 60_000);
    expect(put).toBe('put: 10 diamond into my ender chest, set down and picked up again');
    // 40 blocks from home: RC35's bring walked home (20 101 blocks) with its asker offline
    const off = { x: area.x + 40, z: area.z };
    await clearAreaHome(b.truth, off, 6, 5);
    await teleport(b, { x: off.x + 0.5, y: F, z: off.z + 0.5 });
    const t0 = Date.now();
    const kept = await run(b, '!bring diamond 5 from ender to Nobody', (s) => s.startsWith('brought ') || s.startsWith('took ') || s.startsWith('bring: '), 90_000);
    expect(lastLines[0]).toMatch(/^taking 5 diamonds out of my ender chest .*\(Nobody is not online: I keep them here\)$/);
    expect(kept).toMatch(/^took 5 diamonds \(from my ender chest, set down and picked up again\); I keep them here$/);
    const at = b.task.position()!;
    notes.push(`kept at ${at.x.toFixed(1)} ${at.y.toFixed(1)} ${at.z.toFixed(1)}, ${Math.hypot(at.x - (off.x + 0.5), at.z - (off.z + 0.5)).toFixed(1)} from where it stood (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    expect(Math.hypot(at.x - (off.x + 0.5), at.z - (off.z + 0.5))).toBeLessThan(3); // no walk home
    expect((await b.truth.counts(b.name)).diamond).toBe(15);
    // the stash step: the inventory full of cobblestone with 22 gunpowder, 9 paper, 15 diamonds, 64 raw iron: the
    // diamonds and the iron go into the ender chest, the flight kit's makings stay carried (RC35: the 22 gunpowder went in)
    b.settings.set('stashEnder', 'on');
    await b.truth.ok('give', [b.name, 'gunpowder', 22]);
    await b.truth.ok('give', [b.name, 'paper', 9]);
    await b.truth.ok('give', [b.name, 'raw_iron', 64]);
    await until(() => (inv.count('gunpowder') === 22 && inv.count('paper') === 9 && inv.count('raw_iron') === 64 ? true : undefined), 10_000, 'the kit in the model');
    const free = inv.freeSlots().length;
    await b.truth.ok('give', [b.name, 'cobblestone', 64 * free]);
    await until(() => (inv.freeSlots().length === 0 ? true : undefined), 10_000, 'the inventory full');
    const st = stashFor(b.processes)!;
    const ok = await st.ifFull({ label: 'mine', wanted: (n) => n === 'diamond' });
    const counts = await b.truth.counts(b.name);
    notes.push(`stash ${String(ok)}: ${JSON.stringify(st.attempts.at(-1)?.steps)}; carried ${JSON.stringify(counts)}; ender ${JSON.stringify(b.home.enderMemory!().counts())}`);
    expect(counts.gunpowder).toBe(22);
    expect(counts.paper).toBe(9);
    expect(counts.diamond ?? 0).toBe(0);
    expect(counts.raw_iron ?? 0).toBe(0);
    expect(b.home.enderMemory!().counts()).toMatchObject({ diamond: 20, raw_iron: 64 });
    expect(counts.ender_chest).toBe(1);
  }, 300_000);
});
