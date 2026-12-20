// e2e (tag @bds), Track RF51 (Realm check 47), docs/dev/home.md "Full boxes out of the chests": a mid-run unload with a
// full inventory. On the Realm a farm's trip home with the hotbar full could not take the empty box before its walk (no
// free hotbar slot, one main slot free), walked 81 blocks to the field's chest, deposited, walked 74 back to the chest
// of spares for the box and 74 out again: 92 s, about 35 of them for the box.
// On bds-home (flat, peaceful): a chest of 3 empty boxes 3 off home (full: 24 stacks of cobblestone with them), a chest
// of 14 full stacks of carrot 40 off, the bot at home with an iron pickaxe and 34 stacks of carrot (the hotbar full,
// one main slot free), `!unload`: the time, the blocks walked, whether the walk went back to the chest of spares after
// the far chest, and what was boxed there, RF51_RUNS runs (2).
// RF51_BEFORE=1: a run of the base source (the notes say `before`). Env: HOME_* (home-truth.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF51_BEFORE === '1';
const RUNS = Number(process.env.RF51_RUNS ?? 2);
const strip = (l: string): string => l.replace(/^\S+ \w+ /, '');

describe.skipIf(!E2E)('@bds Track RF51: the box before the walk with a full hotbar (bds-home)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf51Box');
    bot = b;
    b.settings.set('autoFood', 'off');
    b.settings.set('autoUnload', 'off');
    b.settings.set('throwawayMin', '0');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, { x: c.x + 18, z: c.z }, 26, 4).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      bot.task.home?.set(undefined);
      bot.settings.set('homeChestRadius', '16');
      await bot.stop();
    }
    process.stdout.write(`[rf51-hotbar e2e${BEFORE ? ' before' : ''}] BDS ${E2E_VERSION}, area cell ${area.cell}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  const counts = async (b: HomeBot, p: Vec3): Promise<Record<string, number>> => (await b.truth.ok<{ counts?: Record<string, number> }>('container', [p.x, p.y, p.z]).catch(() => ({ counts: {} }))).counts ?? {};
  const boxes = (r: Record<string, number>): number => Object.entries(r).filter(([k]) => isShulkerBox(k.replace(/^minecraft:/, ''))).reduce((n, [, v]) => n + v, 0);

  it('unload: the box taken before the walk into the main inventory, no walk back for it (before: out, back to the chest of spares, out again)', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    const home: Vec3 = { x: c.x, y: F, z: c.z };
    const S: Vec3 = { x: c.x - 3, y: F, z: c.z + 3 };
    const X: Vec3 = { x: c.x + 40, y: F, z: c.z };
    const runs: { s: number; blocks: number; back: boolean; boxedX: number; took: boolean }[] = [];
    for (let run = 0; run < RUNS; run++) {
      await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
      await clearAreaHome(b.truth, { x: c.x + 18, z: c.z }, 26, 4);
      b.task.home!.set(home);
      b.settings.set('homeChestRadius', '48');
      for (const p of [S, X]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
      await b.truth.chestPut(X, 'carrot', 64, 14);
      await b.truth.chestPut(S, 'undyed_shulker_box', 1, 3);
      await b.truth.chestPut(S, 'cobblestone', 64, 24); // (the chest of spares full, as the home chests on the Realm: the carrots go to the far chest)
      await b.truth.ok('kill', ['@e[type=item]']).catch(() => undefined); // (loose drops picked up on the walks would fill the free slot)
      const freeNow = (): number => inv.slots.slice(0, 36).filter((st) => !st || st.count <= 0).length + Math.max(0, 36 - inv.slots.length);
      // (a give now and then lands split over two slots: given again until one main slot is free)
      let given = '';
      const setupLog = b.logs.length;
      // (and a give now and then finds the inventory full: the whole setup again)
      for (let tries = 0; tries < 4; tries++) {
        try {
          await b.truth.ok('clear', [b.name]);
          await until(() => (inv.slots.slice(0, 36).every((st) => !st || st.count <= 0) ? true : undefined), 10_000, 'cleared');
          await mob.loop.waitTicks(10);
          await b.truth.ok('give', [b.name, 'iron_pickaxe', 1]);
          for (let i = 0; i < 34; i++) await b.truth.ok('give', [b.name, 'carrot', 64]);
          await until(() => (inv.count('iron_pickaxe') >= 1 && inv.count('carrot') >= 34 * 64 ? true : undefined), 15_000, 'the kit');
          await mob.loop.waitTicks(10);
        } catch (e) {
          given += `${tries ? '; ' : ''}${String(e).slice(0, 120)}`;
          continue;
        }
        given += `${tries ? '; ' : ''}${inv.slots.slice(0, 36).map((st) => st?.count ?? 0).join(' ')}`;
        if (freeNow() === 1) break;
      }
      let from = b.said.length;
      await b.command('!chests scan');
      await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
      await until(() => (b.home.logistics.busy ? undefined : true), 60_000, 'the chore idle');
      await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 }); // (the scan walked to the far chest: home again)
      await mob.loop.waitTicks(10);
      // the walk: blocks along the ground and the order of the chests come near (within 4)
      let blocks = 0;
      let last = { ...mob.loop.state.pos };
      const near: string[] = [];
      const off = mob.loop.onBeforeStep(() => {
        const p = mob.loop.state.pos;
        blocks += Math.hypot(p.x - last.x, p.z - last.z);
        last = { ...p };
        for (const [k, q] of [['S', S], ['X', X]] as const) if (Math.hypot(p.x - q.x - 0.5, p.z - q.z - 0.5) < 4 && near.at(-1) !== k) near.push(k);
      });
      const free = freeNow();
      expect(free, `the setup: one main slot free (given: ${given}; now: ${inv.slots.slice(0, 36).map((st) => st?.count ?? 0).join(' ')}; not carrot: ${inv.slots.slice(0, 36).flatMap((st, i) => (st && st.count > 0 && st.name !== 'carrot' ? [`${i} ${st.count} ${st.name}`] : [])).join(', ')}; logs since the give: ${b.logs.slice(setupLog).map(strip).filter((l) => /box|spare|collect|took|pick/.test(l)).slice(0, 6).join(' | ')})`).toBe(1);
      const kit = inv.slots.slice(0, 36).flatMap((st, i) => (st && st.count > 0 && st.name !== 'carrot' ? [`${i} ${st.name}`] : []));
      const logFrom = b.logs.length;
      from = b.said.length;
      const t0 = Date.now();
      await b.command('!unload');
      const end = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload: '), from, 300_000);
      // (up to the reply: a home chore the unload cut short goes on after it and walks home, by the chest of spares)
      const s = (Date.now() - t0) / 1000;
      off();
      await until(() => (b.home.logistics.busy ? undefined : true), 120_000, 'the chore idle');
      const x = await counts(b, X);
      const lines = b.logs.slice(logFrom).map(strip).filter((l) => /unload|tidy|box/.test(l));
      const xi = near.indexOf('X');
      const r = { s, blocks, back: xi >= 0 && near.slice(xi).includes('S'), boxedX: boxes(x), took: lines.some((l) => l.includes('took an empty box from')) };
      runs.push(r);
      notes.push(`unload${BEFORE ? ' (before)' : ''} run ${run + 1}: \`${end}\` in ${s.toFixed(1)} s (${free} slots free before, not carrot: ${kit.join(', ')}), ${blocks.toFixed(0)} blocks walked, chests in order ${near.join(' ')}; boxes in the far chest ${r.boxedX}; carried boxes ${inv.slots.slice(0, 36).filter((st) => !!st && isShulkerBox(st.name)).length}`, ...lines.slice(0, 8).map((l) => `    ${l.slice(0, 240)}`));
    }
    notes.push(`unload${BEFORE ? ' (before)' : ''}: ${(runs.reduce((a, r) => a + r.s, 0) / runs.length).toFixed(1)} s and ${(runs.reduce((a, r) => a + r.blocks, 0) / runs.length).toFixed(0)} blocks a run`);
    if (BEFORE) return;
    for (const r of runs) expect(r.boxedX).toBe(1);
    for (const r of runs) {
      expect(r.took).toBe(true);
      expect(r.back).toBe(false);
    }
  }, 900_000);
});
