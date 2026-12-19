// e2e (tag @bds), Track RF41, docs/food.md "The pen gate": the lure at a pen's gate (Realm checks 32 and 33: from outside
// 0 of 3, from inside 1 of 2; after a lure that cleared the gate the walk waited 3.7 to 5 s at it).
// On bds-home (flat, peaceful, truth pack). One afk-task bot (the CLI's wiring, settings in memory, autoFood and
// autoUnload off) in its own random area.
//   measure (RF41_MEASURE=1) how far a held food draws an animal on BDS 1.26: a chicken (wheat seeds), a sheep and a cow
//          (wheat), held still at a start, the bot `d` blocks off with the food in the hand: does the animal come to
//          it (within RF41_COME of the bot) within RF41_WATCH_MS? On open ground at 3 to 16 blocks, and across a pen's
//          fence (the animal in a 7 x 7 pen, the bot outside it beyond the east fence): does it come to the fence?
//          With nothing tempting in the hand as the control.
//   lure   a 7 x 7 pen (gate on the north side) with one sheep and a chicken held against the inside of the gate until
//          the bot holds seeds; stone 2 high on both sides of the pen from its north corners 5 cells south, on the
//          cells beside the fence (every place 4 to 6 blocks from the gate taken); the bot north of the gate with shears
//          and seeds and no block to step over the fence on: `!shear`. On e27ca631 the lure finds no place 4 to 6 from
//          the gate and the bot never gets in; now it holds the seeds farther (within the measured reach, where the
//          chicken ends more than 3.5 from the gate), with no 5 s stand at the gate on the way in, before the lure or after it, shears
//          the sheep and leaves, no animal out.
//   ids    (RF41_ONLY=ids) the Bedrock ids of the newer enchantments: each put by /enchant on the held item (a mace,
//          an iron spear) and read back from the item's NBT in the bot's inventory model.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// RF41_NOTES=<file>, RF41_MEASURE=1, RF41_ROUNDS (2), RF41_ONLY=measure|lure|ids, RF41_RUNS (lure runs, 1).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const tag = Math.random().toString(36).slice(2, 6);
const OUT = process.env.RF41_NOTES;
const MEASURE = process.env.RF41_MEASURE === '1';
const ONLY = process.env.RF41_ONLY;
const runs = (what: string): boolean => !ONLY || ONLY.split(',').includes(what);
const ROUNDS = Number(process.env.RF41_ROUNDS ?? 2);
const WATCH_MS = Number(process.env.RF41_WATCH_MS ?? 8000);
/** the animal came to the bot: this near it (horizontal) */
const COME = Number(process.env.RF41_COME ?? 2.5);
const LURE_RUNS = Number(process.env.RF41_RUNS ?? 1);

interface Mob {
  entityId: string;
  typeId: string;
  baby: boolean;
  location: Vec3;
}

const KINDS: { kind: string; food: string }[] = [
  { kind: 'chicken', food: 'wheat_seeds' },
  { kind: 'sheep', food: 'wheat' },
  { kind: 'cow', food: 'wheat' },
];

describe.skipIf(!E2E)('@bds home: the lure at a pen gate (Track RF41)', () => {
  const area = privateArea();
  const c = area;
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const named = new Map<string, string>();

  async function summon(kind: string, at: Vec3): Promise<string> {
    const name = `${kind[0]!.toUpperCase()}${named.size}${tag}`;
    await homeCmd('summon', kind, String(at.x), String(F), String(at.z), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    await homeCmd('event', 'entity', `@e[type=${kind},name=${name}]`, 'minecraft:ageable_grow_up');
    named.set(name, kind);
    return name;
  }
  const tpNamed = (name: string, p: Vec3): Promise<void> => homeCmd('tp', `@e[type=${named.get(name)!},name=${name}]`, String(p.x), String(p.y), String(p.z)).catch(() => undefined);
  async function herd(b: HomeBot, at: Vec3, r = 40): Promise<Mob[]> {
    return (await b.truth.ok<{ mobs: Mob[] }>('herd', [at.x, F, at.z, r])).mobs;
  }
  async function give(b: HomeBot, item: string, n: number): Promise<void> {
    const inv = b.built.mobility!.world.inventory;
    const before = inv.count(item);
    await b.truth.ok('give', [b.name, item, n]);
    await until(() => (inv.count(item) >= before + n ? true : undefined), 10_000, `${n} ${item} in the model`);
  }

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false);
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Lure', {}, { settings });
    bot = b;
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await b.truth.clearAround({ x: c.x + 0.5, y: F, z: c.z + 0.5 }, 56);
    await clearAreaHome(b.truth, c, 24, 6);
    b.task.home!.set({ x: c.x, y: F, z: c.z - 20 });
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      for (const [name, kind] of named) await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      await bot.truth.clearAround({ x: c.x + 0.5, y: F, z: c.z + 0.5 }, 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf41-pen e2e] BDS ${E2E_VERSION}, area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.skipIf(!MEASURE || !runs('measure'))('measure: how far a held food draws a chicken, a sheep and a cow, on open ground and across a fence', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    await b.truth.ok('clear', [b.name]);
    await give(b, 'wheat_seeds', 4);
    await give(b, 'wheat', 4);
    await give(b, 'stick', 1);
    const slotOf = (item: string): number => inv.slots.findIndex((s, k) => k < 9 && !!s && s.name.endsWith(item));
    // the pen: 7 x 7 west of the centre, the animal in its middle, the bot outside beyond the east fence
    const pen = { x: c.x - 14, z: c.z - 3 };
    await truthLoaded(b.truth, 'pen', [pen.x, F, pen.z, 7, 7]);
    const penMid = { x: pen.x + 3.5, y: F, z: pen.z + 3.5 };
    const eastFence = pen.x + 6; // the fence cells' x; the animal's x past pen.x + 5.2 is pressed against it
    // open ground: the animal at `open`, the bot east of it
    const open = { x: c.x - 2 + 0.5, y: F, z: c.z + 12.5 };
    const tally = new Map<string, { n: number; came: number; ms: number[] }>();
    for (const { kind, food } of KINDS) {
      const name = await summon(kind, open);
      await sleep(1500);
      const plan: { where: 'open' | 'fence'; d: number; food: boolean }[] = [];
      for (let r = 0; r < ROUNDS; r++) {
        for (const d of [3, 5, 7, 9, 11, 13, 16]) plan.push({ where: 'open', d, food: true });
        plan.push({ where: 'open', d: 5, food: false });
        for (const d of [4, 6, 8]) plan.push({ where: 'fence', d, food: true });
        plan.push({ where: 'fence', d: 4, food: false });
      }
      for (const t of plan) {
        const start = t.where === 'open' ? open : penMid;
        const me = { x: start.x + t.d, y: F, z: start.z };
        await teleport(b, me);
        b.task.pve!.hotbar.select(slotOf('stick'));
        // held at the start a moment with nothing tempting in the hand, then the food (or the stick: the control)
        for (let i = 0; i < 5; i++) {
          await tpNamed(name, start);
          await sleep(300);
        }
        if (t.food) b.task.pve!.hotbar.select(slotOf(food));
        const t0 = Date.now();
        let came: number | undefined;
        let best = Infinity;
        let last: Vec3 | undefined;
        while (Date.now() - t0 < WATCH_MS) {
          const m = (await herd(b, start, 30)).find((x) => x.typeId === `minecraft:${kind}`);
          if (m) {
            last = m.location;
            const dd = Math.hypot(m.location.x - me.x, m.location.z - me.z);
            best = Math.min(best, dd);
            const ok = t.where === 'open' ? dd <= COME : m.location.x > eastFence - 0.8 && Math.abs(m.location.z - me.z) <= 1.6;
            if (ok && came === undefined) {
              came = Date.now() - t0;
              break;
            }
          }
          await sleep(200);
        }
        b.task.pve!.hotbar.select(slotOf('stick'));
        const k = `${kind} ${t.where} ${t.food ? t.d : `${t.d} control`}`;
        const s = tally.get(k) ?? { n: 0, came: 0, ms: [] };
        s.n++;
        if (came !== undefined) {
          s.came++;
          s.ms.push(came);
        }
        tally.set(k, s);
        note(`measure ${kind} ${t.where} ${t.d} ${t.food ? food : 'nothing tempting'}: ${came === undefined ? `did not come in ${WATCH_MS / 1000} s` : `came in ${(came / 1000).toFixed(1)} s`} (nearest ${best.toFixed(1)}, last ${last ? `${(last.x - me.x).toFixed(1)} ${(last.z - me.z).toFixed(1)} from the bot` : 'not seen'})`);
        await sleep(500);
      }
      await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      named.delete(name);
    }
    for (const [k, s] of tally) note(`tally ${k}: came ${s.came} of ${s.n}${s.ms.length ? ` (${s.ms.map((x) => (x / 1000).toFixed(1)).join(', ')} s)` : ''}`);
  }, 3_600_000);

  it.skipIf(!runs('lure'))('`!shear` past a chicken at the gate with every place 4 to 6 from it walled: the lure held farther, in through the gate at once, out again', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    const pen = { x: c.x + 4, z: c.z - 12 };
    const gate = { x: pen.x + 3, y: F, z: pen.z };
    const rest = { x: gate.x + 0.5, y: F, z: gate.z + 1.35 };
    const inside = (p: Vec3): boolean => p.x > pen.x + 0.5 && p.x < pen.x + 6.5 && p.z > pen.z + 0.5 && p.z < pen.z + 6.5;
    const botIn = (p: Vec3): boolean => p.x > pen.x + 1 && p.x < pen.x + 6 && p.z > pen.z + 1 && p.z < pen.z + 6;
    await truthLoaded(b.truth, 'pen', [pen.x, F, pen.z, 7, 7]);
    for (const x of [pen.x - 1, pen.x + 7]) for (let z = pen.z - 1; z <= pen.z + 4; z++) for (const y of [F, F + 1]) await homeCmd('setblock', String(x), String(y), String(z), 'stone');
    const gateOpen = (): boolean => {
      const blk = mob.world.blockAt(gate);
      return blk ? classify(blk).open : false;
    };
    const holdsSeeds = (): boolean => (inv.slots[inv.selected]?.name ?? '').includes('seeds');
    for (let run = 1; run <= LURE_RUNS; run++) {
      const sheep = await summon('sheep', { x: pen.x + 3.5, y: F, z: pen.z + 4.5 });
      const hen = await summon('chicken', rest);
      await b.truth.ok('clear', [b.name]);
      await give(b, 'shears', 1);
      await give(b, 'wheat_seeds', 4);
      await teleport(b, { x: gate.x + 0.5, y: F, z: gate.z - 3.5 });
      // the chicken held against the gate until the bot holds seeds or the gate opens
      let pin = true;
      const pinTimer = setInterval(() => {
        if (!pin) return;
        if (gateOpen() || holdsSeeds()) {
          pin = false;
          return;
        }
        void tpNamed(hen, rest);
      }, 300);
      await sleep(1500);
      const logs0 = b.logs.length;
      const at: number[] = [];
      const clock = setInterval(() => {
        while (at.length < b.logs.length) at.push(Date.now());
      }, 50);
      // the chicken's way (every 0.4 s): where the lure drew it
      const track: { t: number; x: number; z: number }[] = [];
      let tracking = true;
      const tracker = (async () => {
        while (tracking) {
          const m = (await herd(b, rest, 30).catch(() => [] as Mob[])).find((x) => x.typeId === 'minecraft:chicken');
          if (m) track.push({ t: Date.now(), x: m.location.x, z: m.location.z });
          await sleep(400);
        }
      })();
      let wasIn = false;
      const watch = setInterval(() => {
        if (botIn(mob.loop.state.pos)) wasIn = true;
      }, 100);
      const t0 = Date.now();
      const from = b.said.length;
      let end: string;
      try {
        await b.command('!shear');
        end = await b.reply((x) => x.startsWith('shear: '), from, 150_000);
      } catch (e) {
        end = `(no end: ${(e as Error).message.slice(0, 160)})`;
      }
      await until(() => (b.processes.busy() ? undefined : true), 60_000, 'the bot idle').catch(() => undefined);
      clearInterval(watch);
      clearInterval(pinTimer);
      clearInterval(clock);
      tracking = false;
      await tracker;
      while (at.length < b.logs.length) at.push(Date.now());
      await sleep(1500);
      const mobs = await herd(b, { x: pen.x + 3.5, y: F, z: pen.z + 3.5 }, 30);
      const out = mobs.filter((m) => (m.typeId === 'minecraft:sheep' || m.typeId === 'minecraft:chicken') && !inside(m.location)).map((m) => `${m.typeId.replace('minecraft:', '')} at ${m.location.x.toFixed(1)} ${m.location.z.toFixed(1)}`);
      const idx = (re: RegExp): number => b.logs.findIndex((l, i) => i >= logs0 && re.test(l));
      const lureAt = idx(/pen: the lure \(/);
      const intoAt = idx(/pen: into the pen past the crowded gate by/);
      const lines = b.logs.slice(logs0).filter((l) => /(pen:|waiting at the gate|stayed crowded|lure)/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
      const lureLine = lureAt >= 0 ? b.logs[lureAt]! : '';
      const inSecs = lureAt >= 0 && intoAt >= 0 ? ((at[intoAt] ?? t0) - (at[lureAt] ?? t0)) / 1000 : undefined;
      const tLure = lureAt >= 0 ? (at[lureAt] ?? t0) : undefined;
      const way = track.filter((p) => tLure === undefined || (p.t >= tLure - 9000 && p.t <= tLure + 500)).map((p) => `${((p.t - t0) / 1000).toFixed(1)}s ${(p.x - gate.x - 0.5).toFixed(1)},${(p.z - gate.z - 0.5).toFixed(1)}`);
      const waits = b.logs.slice(lureAt >= 0 ? lureAt : logs0).filter((l) => l.includes('waiting at the gate')).length;
      note(`lure ${run}: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; in the pen ${wasIn ? 'yes' : 'no'}; out: ${out.join(', ') || 'none'}; lure to in ${inSecs === undefined ? '-' : `${inSecs.toFixed(1)} s`}; gate waits after the lure ${waits}; ${lines.join(' | ')}; the chicken from the gate, to the lure's end: ${way.join(' ')}`);
      for (const n of [sheep, hen]) {
        await homeCmd('kill', `@e[type=${named.get(n)!},name=${n}]`).catch(() => undefined);
        named.delete(n);
      }
      expect(lureLine, 'the lure held and the gate clear').toMatch(/clear after/);
      expect(wasIn, 'the bot got into the pen').toBe(true);
      expect(out).toEqual([]);
      expect(end).toMatch(/^shear: \d+ sheep sheared/);
      expect(inSecs ?? 99, 'in through the gate soon after the lure').toBeLessThan(8);
      const stands = b.logs.slice(logs0, intoAt >= 0 ? intoAt : undefined).map((l) => /stayed crowded for (\d+) ticks/.exec(l)?.[1]).filter((x): x is string => !!x).map(Number);
      expect(stands.filter((t) => t > 20), 'no 5 s stand at the gate on the way in').toEqual([]);
    }
  }, 900_000);

  it.skipIf(ONLY === undefined || !runs('ids'))('ids: the Bedrock ids of Wind Burst, Density, Breach and Lunge, read back from the items', async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const found: string[] = [];
    for (const [item, ench, lvl] of [['mace', 'wind_burst', 3], ['mace', 'density', 5], ['mace', 'breach', 4], ['iron_spear', 'lunge', 3]] as const) {
      await b.truth.ok('clear', [b.name]);
      await sleep(500);
      await give(b, item, 1);
      b.task.pve!.hotbar.select(inv.slots.findIndex((x, k) => k < 9 && x?.name === item));
      await sleep(300);
      const r = await homeCmd('enchant', b.name, ench, String(lvl)).then(() => 'ok', (e: unknown) => String(e).slice(0, 120));
      const got = await until(() => {
        const it = inv.slots.find((x) => x?.name === item);
        return it?.enchants?.length ? it.enchants : undefined;
      }, 5000, `${ench} on the ${item}`).catch(() => undefined);
      found.push(`${ench} ${lvl} on ${item}: ${got ? got.map((e) => `id ${e.id} level ${e.lvl}`).join(', ') : `not read (${r})`}`);
    }
    note(`ids: ${found.join('; ')}`);
    expect(found.join(' ')).toMatch(/wind_burst 3 on mace: id 38 level 3/);
    expect(found.join(' ')).toMatch(/density 5 on mace: id 39 level 5/);
    expect(found.join(' ')).toMatch(/breach 4 on mace: id 40 level 4/);
    expect(found.join(' ')).toMatch(/lunge 3 on iron_spear: id 41 level 3/);
  }, 120_000);
});
