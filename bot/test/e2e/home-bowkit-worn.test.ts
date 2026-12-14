// e2e (tag @bds), Track BK2 (decision 0172 addendum, docs/dev/pve.md "The bow"): the bow's kit and the unload under
// `mobBow` with worn and spent bows, on bds-home (flat, peaceful, truth pack). One afk-task bot in its own random area,
// home at the area's centre, three chests:
//   N  3 east of home    the case's worn bow (Power II, 15 of 384 uses): the nearest chest to a bot at home
//   P  6 west of home    plain bows with 380, 300, 250, 200 and 184 uses
//   R  6 north of home   128 arrows
//   first  mobBow on, nothing carried, at home: the kit's first take (RC20: the worn Power II from the nearest chest)
//   get    `!get bow 1` with mobBow off: the same choice by the stock step
//   swap   mobBow on, the worn Power II carried, N empty: swapped for a plain bow and parked (RC20: kept)
//   reach  mobBow on, nothing carried, the bot 20 blocks from home (outside 8, the chests in reach): the kit runs (RC20:
//          only within 8 of home)
//   spent  mobBow on, the only bow carried spent (1 use), 72 arrows, no bow at home: `!unload` stores the arrows (RC20:
//          `threw away ... 72 arrow (junk)`)
//   best   Track RF21: N holds plain bows with 200 and 184 uses (none worn), P plain ones with 380 and 300: the kit's
//          take and `!get bow 1` take the 380 from P (RC21: the nearest chest's best, never compared with the other's)
// BK2_BASE=1 runs the same steps on the base source and only notes what happened (no assertions); BK2_OUT=<file> appends
// each note to that file. Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BASE = process.env.BK2_BASE === '1';
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const INFINITY = 22;
const POWER = 19;
const WAIT = 60_000;
/** The plain bows of P: uses left. */
const PLAIN = [380, 300, 250, 200, 184];

describe.skipIf(!E2E)('@bds home: the bow kit and the unload with worn and spent bows (Track BK2)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, n: { x: c.x + 3, y: F, z: c.z }, p: { x: c.x - 6, y: F, z: c.z }, r: { x: c.x, y: F, z: c.z - 6 } };
  const note = (m: string): void => {
    notes.push(m);
    if (process.env.BK2_OUT) appendFileSync(process.env.BK2_OUT, `${BASE ? 'base' : 'new'} ${m}\n`);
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
    await until(() => (inv(b).slots[0]?.name === 'bow' && (inv(b).slots[0]?.damage ?? 0) === damage ? true : undefined), 5000, 'the bow in slot 0');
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

  /** The chests as each case wants them: N's worn bows, P's plain ones, R's arrows; then a scan (the memory). */
  async function stock(b: HomeBot, o: { n: [number, [string, number][]][]; p: number[]; r: number }): Promise<void> {
    b.settings.set('mobBow', 'off');
    for (const at of [L.n, L.p, L.r]) await truthLoaded(b.truth, 'container', [at.x, at.y, at.z, 'clear']);
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv(b).slots.slice(0, 36).every((s) => !s) ? true : undefined), 10_000, 'an empty inventory');
    for (const [at, list] of [
      [L.n, o.n],
      [L.p, o.p.map((u) => [384 - u, []] as [number, [string, number][]])],
    ] as const) {
      if (!list.length) continue;
      await teleport(b, centre({ x: at.x, y: F, z: at.z + 2 }));
      for (const [damage, ench] of list) {
        await bowInHand(b, damage, ench);
        await storeSlot(b, 0, at);
        await until(() => (inv(b).slots[0] ? undefined : true), 5000, 'the bow stored');
      }
    }
    if (o.r > 0) await b.truth.chestPut(L.r, 'arrow', 64, Math.ceil(o.r / 64));
    await teleport(b, centre(L.home));
    const from = b.said.length;
    await b.command('!chests scan');
    await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
    // the scan walks to the chests: back to home's centre, where N is the nearest (a take opens the nearest chest first)
    await teleport(b, centre(L.home));
    // each case on its own: an earlier case's pass that took nothing holds the bow job back 10 minutes (BOW_BACKOFF_MS)
    for (const p of b.task.processes?.find('home-chore') ?? []) (p as unknown as { bowAfter: number }).bowAfter = 0;
    await sleep(500);
  }

  const chestLine = async (b: HomeBot): Promise<string> => {
    const out: string[] = [];
    for (const [k, at] of Object.entries({ N: L.n, P: L.p, R: L.r })) out.push(`${k} ${JSON.stringify((await b.truth.box(at)).counts)}`);
    return out.join(' ');
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Bowworn');
    bot = b;
    b.settings.set('mobBow', 'off');
    await teleport(b, centre(L.home));
    await truthLoaded(b.truth, 'fill', [c.x - 24, F - 3, c.z - 24, c.x + 24, F - 2, c.z + 24, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x - 24, F - 1, c.z - 24, c.x + 24, F - 1, c.z + 24, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [c.x - 24, F, c.z - 24, c.x + 24, F + 6, c.z + 24, 'air']);
    for (const p of [L.n, L.p, L.r]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    b.task.home!.set(L.home);
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      bot.settings.set('mobBow', 'off');
      for (const p of [L.n, L.p, L.r]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [c.x - 24, F, c.z - 24, c.x + 24, F + 6, c.z + 24, 'air']).catch(() => undefined);
      await bot.truth.clearAround(centre(L.home), 48).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-bowkit-worn e2e]${BASE ? ' BASE' : ''} area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const WORN_POWER: [number, [string, number][]] = [384 - 15, [['power', 2]]];

  it('first: mobBow on, nothing carried, the nearest chest holds only a worn Power II bow: a plain bow that is not worn', async () => {
    const b = bot!;
    await stock(b, { n: [WORN_POWER], p: PLAIN, r: 128 });
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).length > 0 && bowLog(b, from).length > 0 ? true : undefined), WAIT, 'a bow and the kit line').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1500);
    note(`first: ${got ? `kit in ${(ms / 1000).toFixed(1)} s` : `no kit after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ') || 'none'}, ${arrows(b)} arrows; ${bowLog(b, from).join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['plain 380/384']);
      expect(bowLog(b, from)[0]).toBe('bow kit: took a bow (380/384 uses); took 64 arrows, 64 carried');
    });
    b.settings.set('mobBow', 'off');
  }, 300_000);

  it('get: `!get bow 1` (mobBow off) takes the plain bow that is not worn, not the worn Power II in the nearest chest', async () => {
    const b = bot!;
    await stock(b, { n: [WORN_POWER], p: PLAIN, r: 0 });
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get bow 1');
    const end = await b.reply((s) => s.startsWith('get bow: '), from, 90_000).catch(() => 'no end line in 90 s');
    const ms = Date.now() - t0;
    await sleep(500);
    const said = b.said.slice(from);
    note(`get: ${said.join(' | ')} (${(ms / 1000).toFixed(1)} s); bows ${bows(b).map(words).join(', ') || 'none'}; ${await chestLine(b)}`);
    check(() => {
      expect(said[0]).toBe('getting 1 bow: from the chests at home (6 there)');
      expect(end).toBe('get bow: took 1 bow (380/384 uses)');
      expect(bows(b).map(words)).toEqual(['plain 380/384']);
    });
  }, 300_000);

  it('swap: the worn Power II carried, plain bows at home: swapped for the best plain one, the worn one into a chest', async () => {
    const b = bot!;
    await stock(b, { n: [], p: PLAIN, r: 0 });
    await bowInHand(b, WORN_POWER[0], WORN_POWER[1]);
    await b.truth.ok('give', [b.name, 'arrow', 64]);
    await until(() => (arrows(b) >= 64 ? true : undefined), 5000, '64 arrows');
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).some((s) => !s.enchants?.length) && !bows(b).some((s) => s.enchants?.length) ? true : undefined), BASE ? 40_000 : WAIT, 'a plain bow, the worn one stored').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1500);
    note(`swap: ${got ? `swapped in ${(ms / 1000).toFixed(1)} s` : `no swap after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ')}; ${bowLog(b, from).join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['plain 380/384']);
      expect(bowLog(b, from)[0]).toMatch(/^bow kit: took a bow \(380\/384 uses\); the worn one \(Power II, 15\/384 uses\) into chest /);
    });
    b.settings.set('mobBow', 'off');
  }, 300_000);

  it('reach: nothing carried, the bot 20 blocks from home (the chests in reach, not at home): the kit runs', async () => {
    const b = bot!;
    await stock(b, { n: [], p: PLAIN, r: 128 });
    await teleport(b, centre({ x: c.x + 20, y: F, z: c.z }));
    await sleep(1000);
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).length > 0 && arrows(b) >= 64 ? true : undefined), BASE ? 40_000 : WAIT, 'a bow and 64 arrows').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1500);
    const me = b.built.mobility!.loop.state.pos;
    note(`reach: ${got ? `kit in ${(ms / 1000).toFixed(1)} s` : `no kit after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ') || 'none'}, ${arrows(b)} arrows; at ${(Math.hypot(me.x - (c.x + 0.5), me.z - (c.z + 0.5))).toFixed(1)} from home; ${bowLog(b, from).join(' / ') || 'no bow kit line'}`);
    check(() => {
      expect(got).toBe(true);
      expect(bowLog(b, from)[0]).toBe('bow kit: took a bow (380/384 uses); took 64 arrows, 64 carried');
    });
    b.settings.set('mobBow', 'off');
  }, 300_000);

  /** Track RF21 (F4): N, the nearest, holds plain bows that are not worn but worse than P's. */
  const BEST_N: [number, [string, number][]][] = [
    [384 - 200, []],
    [384 - 184, []],
  ];

  it('best (Track RF21): mobBow on, nothing carried, the nearest chest holds plain bows with 200 and 184 uses: the 380 from the other', async () => {
    const b = bot!;
    await stock(b, { n: BEST_N, p: [380, 300], r: 128 });
    const from = b.logs.length;
    const t0 = Date.now();
    b.settings.set('mobBow', 'on');
    const got = await until(() => (bows(b).length > 0 && bowLog(b, from).length > 0 ? true : undefined), WAIT, 'a bow and the kit line').catch(() => false);
    const ms = Date.now() - t0;
    await sleep(1500);
    note(`best: ${got ? `kit in ${(ms / 1000).toFixed(1)} s` : `no kit after ${(ms / 1000).toFixed(0)} s`}; bows ${bows(b).map(words).join(', ') || 'none'}, ${arrows(b)} arrows; ${bowLog(b, from).join(' / ') || 'no bow kit line'}; ${await chestLine(b)}`);
    check(() => {
      expect(got).toBe(true);
      expect(bows(b).map(words)).toEqual(['plain 380/384']);
    });
    b.settings.set('mobBow', 'off');
  }, 300_000);

  it('bestget (Track RF21): `!get bow 1` (mobBow off) with the same chests: the 380 from the other chest', async () => {
    const b = bot!;
    await stock(b, { n: BEST_N, p: [380, 300], r: 0 });
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get bow 1');
    const end = await b.reply((s) => s.startsWith('get bow: '), from, 90_000).catch(() => 'no end line in 90 s');
    const ms = Date.now() - t0;
    await sleep(500);
    note(`bestget: ${b.said.slice(from).join(' | ')} (${(ms / 1000).toFixed(1)} s); bows ${bows(b).map(words).join(', ') || 'none'}; ${await chestLine(b)}`);
    check(() => {
      expect(end).toBe('get bow: took 1 bow (380/384 uses)');
      expect(bows(b).map(words)).toEqual(['plain 380/384']);
    });
  }, 300_000);

  it('spent: the only bow carried spent, 72 arrows: `!unload` stores the arrows, throws none', async () => {
    const b = bot!;
    await stock(b, { n: [], p: [], r: 128 });
    await b.truth.ok('setslot', [b.name, 0, 'bow', 1, 384]);
    await b.truth.ok('give', [b.name, 'arrow', 72]);
    await b.truth.ok('give', [b.name, 'rotten_flesh', 2]);
    await until(() => (arrows(b) >= 72 && inv(b).slots[0]?.name === 'bow' ? true : undefined), 5000, 'the kit');
    const from = b.logs.length;
    const r0 = (await b.truth.box(L.r)).counts.arrow ?? 0;
    b.settings.set('mobBow', 'on');
    const said = b.said.length;
    const t0 = Date.now();
    await b.command('!unload');
    const end = await b.reply((s) => s.startsWith('unloaded: ') || s.startsWith('unload: '), said, 120_000).catch(() => 'no end line');
    const ms = Date.now() - t0;
    await sleep(1500);
    const lines = b.logs.slice(from).filter((l) => /unload: |threw away/.test(l)).map((l) => l.replace(/^.*?(unload: |inventory: )/, '$1'));
    // the arrows in a throw line's junk words (`threw away 2 rotten_flesh, 72 arrow (junk)`)
    const thrown = lines.map((l) => /(\d+) arrow\b/.exec(/threw away (.*?) \(junk\)/.exec(l)?.[1] ?? '')).find((m) => m !== null) ?? null;
    const r1 = (await b.truth.box(L.r)).counts.arrow ?? 0;
    note(`spent: ${end} (${(ms / 1000).toFixed(1)} s); arrows thrown ${thrown ? thrown[1] : 0}, into R ${r1 - r0}, carried ${arrows(b)}; ${lines.join(' / ')}`);
    check(() => {
      expect(thrown).toBeNull();
      expect(r1 - r0 + arrows(b)).toBe(72);
    });
    b.settings.set('mobBow', 'off');
  }, 300_000);
});
