// e2e (tag @bds), Track BK1 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's kit out of
// the home chests on bds-home (flat, peaceful, truth pack). One afk-task bot in its own random area, a home of 2 chests:
//   A  4 east of home   3 plain bows, 3 Infinity bows (the first also Power II), all new
//   B  4 west of home   128 arrows
//   get       `!get bow 1`, `!get arrow 20` with mobBow off: from the chests, the best bow (before: `no way to get bow yet`)
//   none      mobBow on, nothing carried, at home: the home chore takes the best bow left and 64 arrows
//   wornInf   mobBow on, an Infinity bow with 14 uses left: a new Infinity one taken, the worn one into a chest
//   wornPlain mobBow on, a plain bow with 24 uses left: a new plain one from home joined into it in the crafting grid
//             (RF11's join), one bow left, new
// BK1_BASE=1 runs the same steps on the base source and only notes what happened (no assertions); BK1_OUT=<file>
// appends each note to that file.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import type { ItemStack } from '../../src/world/types.ts';
import { E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BASE = process.env.BK1_BASE === '1';
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const INFINITY = 22;
const POWER = 19;

describe.skipIf(!E2E)('@bds home: the bow kit from the home chests (Track BK1)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, a: { x: c.x + 4, y: F, z: c.z }, b: { x: c.x - 4, y: F, z: c.z } };
  const note = (m: string): void => {
    notes.push(m);
    if (process.env.BK1_OUT) appendFileSync(process.env.BK1_OUT, `${BASE ? 'base' : 'new'} ${m}\n`);
  };
  const check = (f: () => void): void => {
    if (!BASE) f();
  };

  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const bows = (b: HomeBot): ItemStack[] => inv(b).slots.slice(0, 36).filter((s): s is ItemStack => !!s && s.name === 'bow');
  const arrows = (b: HomeBot): number => inv(b).slots.slice(0, 36).reduce((a, s) => a + (s?.name === 'arrow' ? s.count : 0), 0);
  const words = (s: ItemStack): string => `${(s.enchants ?? []).map((e) => (e.id === INFINITY ? 'Infinity' : e.id === POWER ? `Power ${e.lvl}` : `ench ${e.id}`)).join('+') || 'plain'} ${384 - (s.damage ?? 0)}/384`;
  const bowLog = (b: HomeBot, from: number): string[] => b.logs.slice(from).filter((l) => l.includes('bow kit:')).map((l) => l.replace(/^.*bow kit:/, 'bow kit:'));

  /** A bow in slot 0 with `damage` and the enchantments, by truth's setslot and the console's /enchant on the held item. */
  async function bowInHand(b: HomeBot, damage: number, ench: readonly (readonly [string, number])[]): Promise<void> {
    await b.truth.ok('setslot', [b.name, 0, 'bow', 1, damage]);
    await until(() => (inv(b).slots[0]?.name === 'bow' ? true : undefined), 5000, 'the bow in slot 0');
    for (const [e, l] of ench) {
      const n = (inv(b).slots[0]?.enchants ?? []).length;
      b.task.pve!.hotbar.select(0);
      await b.built.mobility!.loop.waitTicks(4);
      await homeCmd('enchant', b.name, e, String(l));
      await until(() => ((inv(b).slots[0]?.enchants ?? []).length > n ? true : undefined), 5000, `${e} on the bow`);
    }
  }

  async function storeSlot(b: HomeBot, slot: number, at: Vec3): Promise<void> {
    const mob = b.built.mobility!;
    const o = await mob.skills.open(at);
    if (!o.ok) throw new Error(`opening ${at.x} ${at.z}: ${o.reason}`);
    const dep = await mob.skills.chest!.depositSlots(o.view, [{ slot, count: inv(b).slots[slot]!.count }]);
    await mob.skills.closeContainer(o.view);
    if (dep.total < 1) throw new Error(`storing slot ${slot}: ${dep.reason}`);
  }

  async function reset(b: HomeBot): Promise<void> {
    b.settings.set('mobBow', 'off');
    await teleport(b, centre(L.home));
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv(b).slots.slice(0, 36).every((s) => !s) ? true : undefined), 10_000, 'an empty inventory');
    await sleep(300);
  }

  const chestLine = async (b: HomeBot): Promise<string> => {
    const a = await b.truth.box(L.a);
    const bb = await b.truth.box(L.b);
    return `A ${JSON.stringify(a.counts)} B ${JSON.stringify(bb.counts)}`;
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Bowkit');
    bot = b;
    b.settings.set('mobBow', 'off');
    await teleport(b, centre(L.home));
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 3, c.z - 16, c.x + 16, F - 2, c.z + 16, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 1, c.z - 16, c.x + 16, F - 1, c.z + 16, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']);
    for (const p of [L.a, L.b]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    await b.truth.chestPut(L.a, 'bow', 1, 3);
    await b.truth.chestPut(L.b, 'arrow', 64, 2);
    await b.truth.ok('clear', [b.name]);
    await teleport(b, centre({ x: L.a.x - 2, y: F, z: L.a.z }));
    for (const ench of [[['infinity', 1], ['power', 2]], [['infinity', 1]], [['infinity', 1]]] as const) {
      await bowInHand(b, 0, ench);
      await storeSlot(b, 0, L.a);
      await until(() => (inv(b).slots[0] ? undefined : true), 5000, 'the bow stored');
    }
    b.task.home!.set(L.home);
    await teleport(b, centre(L.home));
    const from = b.said.length;
    await b.command('!chests scan');
    note(`scan: ${await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000)}; ${await chestLine(b)}`);
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      bot.settings.set('mobBow', 'off');
      for (const p of [L.a, L.b]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']).catch(() => undefined);
      await bot.truth.clearAround(centre(L.home), 40).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-bowkit e2e]${BASE ? ' BASE' : ''} area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('get: `!get bow 1` and `!get arrow 20` take from the chests (mobBow off)', async () => {
    const b = bot!;
    await reset(b);
    for (const [cmd, item] of [
      ['!get bow 1', 'bow'],
      ['!get arrow 20', 'arrow'],
    ] as const) {
      const from = b.said.length;
      const t0 = Date.now();
      await b.command(cmd);
      // the end line (`get bow: took ...`), or the obtain job's refusal (`get bow: no way to get bow yet ...`)
      const end = await b.reply((s) => s.startsWith(`get ${item}: `), from, 90_000).catch(() => 'no end line in 90 s');
      const ms = Date.now() - t0;
      await sleep(500);
      const said = b.said.slice(from);
      if (end === 'no end line in 90 s') await b.command('!get stop');
      const counts = await b.truth.counts(b.name);
      note(`get ${item}: ${said.join(' | ')} (${(ms / 1000).toFixed(1)} s; truth inventory ${JSON.stringify(counts)}; bows ${bows(b).map(words).join(', ') || 'none'}; ${await chestLine(b)})`);
      if (item === 'bow')
        check(() => {
          expect(said[0]).toBe('getting 1 bow: from the chests at home (6 there)');
          expect(end).toBe('get bow: took 1 bow (Infinity, Power II, 384/384 uses)');
          expect(counts.bow).toBe(1);
          expect(bows(b)[0]!.enchants?.map((e) => e.id).sort()).toEqual([POWER, INFINITY]);
        });
      else
        check(() => {
          expect(end).toBe('get arrow: took 20 arrow');
          expect(counts.arrow).toBe(20);
        });
    }
  }, 240_000);

  it('none: mobBow on, nothing carried at home: the chore takes the best bow and 64 arrows', async () => {
    const b = bot!;
    await reset(b);
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).length > 0 && arrows(b) >= 64 ? true : undefined), BASE ? 40_000 : 90_000, 'a bow and 64 arrows').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1000);
    note(`none: ${got ? `kit in ${(ms / 1000).toFixed(1)} s` : `no kit after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ') || 'none'}, ${arrows(b)} arrows; ${bowLog(b, from).join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['Infinity 384/384']);
      expect(arrows(b)).toBe(64);
      expect(bowLog(b, from)).toEqual(['bow kit: took a bow (Infinity, 384/384 uses); took 64 arrows, 64 carried']);
    });
  }, 180_000);

  it('wornInf: an Infinity bow with 14 uses left is swapped for a new Infinity one; the worn one goes into a chest', async () => {
    const b = bot!;
    await reset(b);
    await bowInHand(b, 370, [['infinity', 1]]);
    await b.truth.ok('give', [b.name, 'arrow', 64]);
    await until(() => (arrows(b) >= 64 ? true : undefined), 5000, '64 arrows');
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).some((s) => (s.damage ?? 0) === 0) && !bows(b).some((s) => s.damage === 370) ? true : undefined), BASE ? 40_000 : 90_000, 'the new bow, the worn one stored').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1000);
    note(`wornInf: ${got ? `swapped in ${(ms / 1000).toFixed(1)} s` : `no swap after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ')}; ${bowLog(b, from).join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['Infinity 384/384']);
      expect(bowLog(b, from)[0]).toMatch(/^bow kit: took a bow \(Infinity, 384\/384 uses\); the worn one \(Infinity, 14\/384 uses\) into chest /);
    });
  }, 180_000);

  it('wornPlain: a plain bow with 24 uses left is mended by a plain bow from home joined into it (not swapped)', async () => {
    const b = bot!;
    await reset(b);
    await bowInHand(b, 360, []);
    await b.truth.ok('give', [b.name, 'arrow', 64]);
    await until(() => (arrows(b) >= 64 ? true : undefined), 5000, '64 arrows');
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bowLog(b, from).length > 0 && bows(b).length === 1 ? true : undefined), BASE ? 40_000 : 90_000, 'the bow kit line').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(2000);
    const kitLines = bowLog(b, from);
    const truthBows = (await b.truth.counts(b.name)).bow ?? 0;
    note(`wornPlain: ${got ? `done in ${(ms / 1000).toFixed(1)} s` : `nothing after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ')} (truth ${truthBows}); ${kitLines.join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['plain 384/384']);
      expect(truthBows).toBe(1);
      expect(kitLines).toEqual(['bow kit: joined 1 plain bow from home into the worn one (24 -> 384/384 uses)']);
    });
  }, 180_000);
});
