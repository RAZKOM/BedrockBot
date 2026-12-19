// e2e (tag @bds), Track RF46 (Realm check 43), docs/farming.md "Seeds and the chest": the farm's end stash. On the Realm a
// `!farm` run ended 65 blocks from home with 206 carrots over the keep and said nothing: its stash looked for a chest only
// within the radius + 16 of the start or the bot, and the field's own chests stood 26 to 30 off the start. On bds-home
// (flat, randomtickspeed 0, autoUnload on): a field of 8 x 8 ripe carrots, the bot with an iron hoe, `!farm 4`.
//   known  a chest 16 and 16 off the field's far corner (out of the radius + 16 of the start and of every cell), in the
//          home logistics' chest memory: the run's end stores the carrots over the keep there.
//   none   no chest, home 40 blocks off: the end says what it could not store and why (`...; I take them home`) and the
//          bot walks home with them.
// Env: HOME_BDS_* (home-truth.ts), RF46_BEFORE=1 (the old code's run: notes only), RF46_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF46_BEFORE === '1';
const OUT = process.env.RF46_NOTES;
const W = 8;

describe.skipIf(!E2E)("@bds Track RF46: the farm's end stash uses a chest near the field, or says why not", () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const seen = new Set<unknown>();
  const x0 = c.x - W / 2;
  const z0 = c.z - W / 2;
  const chest: Vec3 = { x: x0 + W - 1 + 16, y: F, z: z0 + W - 1 + 16 };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf46Stash');
    bot = b;
    b.settings.set('autoUnload', 'on');
    b.settings.set('autoFood', 'off');
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await teleport(b, { x: c.x + 8.5, y: F, z: c.z + 8.5 }); // (the field and the chest loaded)
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, { x: c.x + 10, z: c.z + 10 }, 32, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      bot.task.home?.set(undefined);
      await bot.stop();
    }
    process.stdout.write(`[rf46-farm-stash e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  /** the field afresh (then `setup`: the clear wipes what stood near it), the bot at its north edge with a hoe; `!farm 4` to its end. */
  async function farm(b: HomeBot, label: string, setup?: () => Promise<void>): Promise<{ end: string; said: string[]; logs: string[] }> {
    const mob = b.built.mobility!;
    await clearAreaHome(b.truth, { x: c.x + 10, z: c.z + 10 }, 32, 6);
    await truthLoaded(b.truth, 'field', [x0, F - 1, z0, W, W, 'carrots', 7]);
    await setup?.();
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await until(() => (mob.world.inventory.count('iron_hoe') >= 1 ? true : undefined), 10_000, 'hoe');
    await teleport(b, { x: c.x + 0.5, y: F, z: z0 - 1.5 });
    await until(() => (mob.world.blockAt({ x: x0 + W - 1, y: F, z: z0 + W - 1 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    const from = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm 4');
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
    seen.add(proc);
    const end = await Promise.race([proc.result.then((r) => String(r)), new Promise<string>((r) => setTimeout(() => r('timeout'), 240_000))]);
    if (end === 'timeout') await b.command('!stop');
    const logs = b.logs.slice(from).map((l) => l.replace(/^\S+ \w+ /, ''));
    const said = logs.filter((l) => /^\[bot\] said .*farm: /.test(l) || /\bfarm: .*(not stored|using the chest|no chest near the field for|deposited)/.test(l));
    note(`${label}: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${proc.task.endLine()}; carrots carried ${mob.world.inventory.count('carrot')}\n      ${said.join('\n      ')}`);
    return { end, said, logs };
  }

  it('a chest the chest memory knows near the field takes what the run carries over its keep (before: nothing stored, nothing said)', async () => {
    const b = bot!;
    const r = await farm(b, 'known', async () => {
      await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'chest']);
      homeControlOf(b.task)!.memory().set({ x: chest.x, y: chest.y, z: chest.z, kind: 'chest', size: 27, free: 27, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: Date.now() });
    });
    const stored: Record<string, number> = (await b.truth.ok<{ counts?: Record<string, number> }>('container', [chest.x, chest.y, chest.z]).catch(() => ({ counts: {} }))).counts ?? {};
    note(`known: chest holds ${JSON.stringify(stored)}`);
    if (BEFORE) return;
    expect(r.end).toBe('done');
    expect(r.logs.some((l) => l.includes(`farm: using the chest at ${chest.x} ${chest.y} ${chest.z} for the seeds left (a known one near the field)`))).toBe(true);
    expect(Object.entries(stored).filter(([k]) => k.includes('carrot')).reduce((n, [, v]) => n + v, 0)).toBeGreaterThan(0);
  }, 400_000);

  it('no chest near the field, home 40 off: the end says what it did not store and why, and the bot walks home with it (before: nothing said, stayed)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'air']);
    homeControlOf(b.task)!.memory().delete(chest);
    const home = { x: c.x - 40, y: F, z: c.z - 4 };
    b.task.home!.set(home);
    const r = await farm(b, 'none');
    const line = r.logs.find((l) => l.includes('over what I keep not stored'));
    await until(() => {
      const p = mob.position();
      return p && Math.hypot(p.x - home.x - 0.5, p.z - home.z - 0.5) < 4 ? true : undefined;
    }, 90_000, 'home').catch(() => undefined);
    const p = mob.position();
    const off = p ? Math.hypot(p.x - home.x - 0.5, p.z - home.z - 0.5) : NaN;
    note(`none: line ${line ?? '(none)'}; ${off.toFixed(1)} blocks from home after`);
    if (BEFORE) return;
    expect(r.end).toBe('done');
    expect(line).toMatch(/farm: \d+ carrot over what I keep not stored: no chest near the field; I take them home$/);
    expect(off).toBeLessThan(4);
  }, 400_000);
});
