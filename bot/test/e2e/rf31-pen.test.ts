// e2e (tag @bds), Track RF31, docs/food.md "The pen gate": two faults of Realm check 31 in the pen jobs, on bds-home
// (flat, peaceful, truth pack). One afk-task bot (walking, the CLI's wiring, settings in memory, autoFood and autoUnload
// off) in its own random area; a 7 x 7 oak-fence pen 6 blocks east of home with its gate shut on the north side.
//   eave   the north fence under a shelter's eave: spruce stairs 3 over the floor along it and a block either side of
//          it; a chicken held against the inside of the gate, the bot outside with cobblestone, a pickaxe and shears,
//          one sheep in the pen: `!shear`. On the Realm (570c99e9) the step over the fence was tried under the eave
//          (the jump "did not clear it in 40 ticks", or the pillar `no_headroom`) and the bot gave up: here no step is
//          tried under the eave and the bot gets in over another fence, and out again, none of the animals out.
//   slot8  slot 8 holding a milk bucket, the rest of the hotbar tools, wheat and cobblestone in the main inventory (the
//          keeper's throwaway short in the hotbar): `!breed sheep 1` over the fence. On the Realm the survival keeper
//          stocked the cobblestone into slot 8 between the pull's park and its move (`moving wheat 17 -> 8 failed:
//          bad_destination`) and the breed clicked with no wheat. The Realm's round trips stand in here as a wait of
//          LAG_MS after each inventory move's answer (world/containers.ts Containers.move); on BDS's own the window is
//          a tick or two. Here: no bad_destination, the pair fed, slot 8 the milk bucket again afterwards.
//   measure (RF31_MEASURE=1) the lure's range: the chicken held at the gate, seeds in the hand outside the north fence at
//          4 to 12 blocks from it: does it leave the gate within 6 s?
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts; default bds-home on 19196), HOME_VERBOSE=1,
// RF31_NOTES=<file>, RF31_MEASURE=1, RF31_ONLY=eave|slot8|measure.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuntimeSettings } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { Containers } from '../../src/world/containers.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const tag = Math.random().toString(36).slice(2, 6);
const OUT = process.env.RF31_NOTES;
const MEASURE = process.env.RF31_MEASURE === '1';
const ONLY = process.env.RF31_ONLY;
const runs = (what: string): boolean => !ONLY || ONLY.split(',').includes(what);
/** measure: rounds of every distance, and how long the chicken is watched each time */
const MEASURE_ROUNDS = Number(process.env.RF31_ROUNDS ?? 3);
const MEASURE_MS = 8000;
/** the wait after each inventory move's answer (the Realm's round trip, stood in for) */
const LAG_MS = 600;

interface Mob {
  entityId: string;
  typeId: string;
  baby: boolean;
  location: Vec3;
}

describe.skipIf(!E2E)('@bds home: the pen jobs past a roof eave and with slot 8 taken (Track RF31)', () => {
  const area = privateArea();
  const c = area;
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const home = { x: c.x, y: F, z: c.z };
  const pen = { x: c.x + 6, y: F, z: c.z - 3 };
  const gate = { x: pen.x + 3, y: F, z: pen.z };
  const rest = { x: gate.x + 0.5, y: F, z: gate.z + 1.35 };
  const inside = (p: Vec3): boolean => p.x > pen.x + 0.5 && p.x < pen.x + 6.5 && p.z > pen.z + 0.5 && p.z < pen.z + 6.5;
  const botIn = (p: Vec3): boolean => p.x > pen.x + 1 && p.x < pen.x + 6 && p.z > pen.z + 1 && p.z < pen.z + 6;
  const named = new Map<string, string>();
  let resting = '';
  const pin = { on: false, timer: undefined as NodeJS.Timeout | undefined };

  async function summon(kind: string, at: Vec3): Promise<string> {
    const name = `${kind[0]!.toUpperCase()}${named.size}${tag}`;
    await homeCmd('summon', kind, String(at.x + 0.5), String(F), String(at.z + 0.5), '0', '0', 'minecraft:entity_born', name);
    await sleep(300);
    await homeCmd('event', 'entity', `@e[type=${kind},name=${name}]`, 'minecraft:ageable_grow_up');
    named.set(name, kind);
    return name;
  }
  const tpNamed = (name: string, p: Vec3): Promise<void> => homeCmd('tp', `@e[type=${named.get(name)!},name=${name}]`, String(p.x), String(p.y), String(p.z)).catch(() => undefined);
  async function herd(b: HomeBot): Promise<Mob[]> {
    return (await b.truth.ok<{ mobs: Mob[] }>('herd', [pen.x + 3.5, F, pen.z + 3.5, 40])).mobs;
  }
  async function outside(b: HomeBot): Promise<string[]> {
    const out = (await herd(b)).filter((m) => !inside(m.location));
    for (const m of out) {
      const k = m.typeId.replace('minecraft:', '');
      await homeCmd('tp', `@e[type=${k},x=${Math.floor(m.location.x)},y=${Math.floor(m.location.y)},z=${Math.floor(m.location.z)},dx=0,dy=1,dz=0]`, String(pen.x + 3.5), String(F), String(pen.z + 4.5)).catch(() => undefined);
    }
    return out.map((m) => `${m.typeId.replace('minecraft:', '')} at ${m.location.x.toFixed(1)} ${m.location.z.toFixed(1)}`);
  }
  const gateOpenNow = (b: HomeBot): boolean => {
    const blk = b.built.mobility!.world.blockAt(gate);
    return blk ? classify(blk).open : false;
  };
  const holdsSeeds = (b: HomeBot): boolean => {
    const inv = b.built.mobility!.world.inventory;
    return (inv.slots[inv.selected]?.name ?? '').includes('seeds');
  };
  function startPin(b: HomeBot): void {
    stopPin();
    pin.on = true;
    pin.timer = setInterval(() => {
      if (!pin.on) return;
      if (gateOpenNow(b) || holdsSeeds(b)) {
        pin.on = false;
        return;
      }
      void tpNamed(resting, rest);
    }, 300);
  }
  function stopPin(): void {
    pin.on = false;
    if (pin.timer) clearInterval(pin.timer);
    pin.timer = undefined;
  }
  async function give(b: HomeBot, item: string, n: number): Promise<void> {
    const inv = b.built.mobility!.world.inventory;
    const before = inv.count(item);
    await b.truth.ok('give', [b.name, item, n]);
    await until(() => (inv.count(item) >= before + n ? true : undefined), 10_000, `${n} ${item} in the model`);
  }
  const command = (cmd: string, start: (s: string) => boolean, end: (s: string) => boolean, ms = 180_000) => async (b: HomeBot): Promise<string> => {
    const from = b.said.length;
    await b.command(cmd);
    const s = await b.reply(start, from, 20_000);
    if (end(s)) return s;
    return b.reply((x) => x !== s && end(x), from, ms);
  };

  beforeAll(async () => {
    await prepareServer();
    const settings = new RuntimeSettings();
    settings.applyStartup('autoFood', false);
    settings.applyStartup('autoUnload', false);
    const b = await startHomeBot('Eave', {}, { settings });
    bot = b;
    await teleport(b, centre(home));
    await b.truth.clearAround(centre(home), 56);
    await clearAreaHome(b.truth, c, 24, 6);
    await truthLoaded(b.truth, 'pen', [pen.x, pen.y, pen.z, 7, 7]);
    await summon('sheep', { x: pen.x + 4, y: F, z: pen.z + 4 });
    await summon('sheep', { x: pen.x + 3, y: F, z: pen.z + 5 });
    resting = await summon('chicken', { x: pen.x + 3, y: F, z: pen.z + 1 });
    await until(async () => ((await herd(b)).filter((m) => inside(m.location)).length >= 3 ? true : undefined), 15_000, 'three animals in the pen');
    b.task.home!.set(home);
  }, 240_000);

  afterAll(async () => {
    stopPin();
    if (bot) {
      for (const [name, kind] of named) await homeCmd('kill', `@e[type=${kind},name=${name}]`).catch(() => undefined);
      await bot.truth.clearAround(centre(home), 40).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf31 e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.skipIf(!runs('eave'))('`!shear` past the chicken at the gate with the north fence under an eave: no step tried under it, in and out over another fence', async () => {
    const b = bot!;
    // the eave: spruce stairs 3 over the floor along the north fence and a block either side of it
    for (let x = pen.x - 1; x <= pen.x + 7; x++) for (let z = pen.z - 1; z <= pen.z + 1; z++) await homeCmd('setblock', String(x), String(F + 3), String(z), 'spruce_stairs');
    await b.truth.ok('clear', [b.name]);
    await give(b, 'cobblestone', 16);
    await give(b, 'stone_pickaxe', 1);
    await give(b, 'shears', 1);
    await teleport(b, centre(home));
    for (const [name, kind] of named) if (kind === 'sheep') await tpNamed(name, { x: pen.x + 3.5, y: F, z: pen.z + 4.5 });
    await tpNamed(resting, rest);
    startPin(b);
    await sleep(600);
    const logs0 = b.logs.length;
    const t0 = Date.now();
    let wasIn = false;
    const watch = setInterval(() => {
      if (botIn(b.built.mobility!.loop.state.pos)) wasIn = true;
    }, 100);
    let end: string;
    try {
      end = await command('!shear', (s) => s.startsWith('shearing ') || s.startsWith('shear: '), (s) => s.startsWith('shear: '))(b);
    } catch (e) {
      end = `(no end: ${(e as Error).message.slice(0, 160)})`;
    }
    await until(() => (b.processes.busy() ? undefined : true), 90_000, 'the bot idle').catch(() => undefined);
    clearInterval(watch);
    stopPin();
    await sleep(2000);
    const out = await outside(b);
    const lines = b.logs.slice(logs0).filter((l) => /(pen:|step|lure)/.test(l) && !l.includes('goto {')).map((l) => l.replace(/^\S+ \w+ /, ''));
    const underEave = lines.filter((l) => new RegExp(`fence at -?\\d+ ${F} ${pen.z}\\b`).test(l) || /did not clear it|no_headroom/.test(l));
    note(`eave: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; in the pen ${wasIn ? 'yes' : 'no'}; out: ${out.join(', ') || 'none'}; ${lines.join(' | ')}`);
    for (let x = pen.x - 1; x <= pen.x + 7; x++) for (let z = pen.z - 1; z <= pen.z + 1; z++) await homeCmd('setblock', String(x), String(F + 3), String(z), 'air');
    expect(underEave, 'no step tried under the eave').toEqual([]);
    expect(wasIn, 'the bot got into the pen').toBe(true);
    expect(out).toEqual([]);
    expect(end).toMatch(/^shear: 2 sheep sheared/);
  }, 300_000);

  it.skipIf(!runs('slot8'))('`!breed sheep 1` with slot 8 holding a milk bucket and the keeper\'s throwaway short: the wheat comes to the hotbar, the pair fed, slot 8 put back', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const inv = mob.world.inventory;
    await b.truth.ok('clear', [b.name]);
    await sleep(500);
    // the hotbar: 8 tools, the milk bucket in slot 8; then the wheat and the cobblestone into the main inventory
    for (const t of ['iron_sword', 'iron_pickaxe', 'iron_axe', 'iron_shovel', 'shears', 'bow', 'fishing_rod', 'flint_and_steel']) await give(b, t, 1);
    await give(b, 'milk_bucket', 1);
    await give(b, 'cobblestone', 32);
    await give(b, 'wheat', 8);
    b.task.pve!.hotbar.select(0);
    const layout = inv.slots.slice(0, 9).map((s) => s?.name ?? '-');
    expect(layout[8]).toBe('milk_bucket');
    expect(inv.slots.slice(0, 9).some((s) => s?.name === 'cobblestone')).toBe(false);
    // the sheep by the south fence, the bot outside it: fed over the fence
    const sheep = [...named].filter(([, k]) => k === 'sheep').map(([n]) => n);
    await tpNamed(sheep[0]!, { x: pen.x + 2.5, y: F, z: pen.z + 5.5 });
    await tpNamed(sheep[1]!, { x: pen.x + 4.5, y: F, z: pen.z + 5.5 });
    await tpNamed(resting, { x: pen.x + 1.5, y: F, z: pen.z + 2.5 });
    await teleport(b, { x: pen.x + 3.5, y: F, z: pen.z + 8.5 });
    await sleep(1000);
    const proto = Containers.prototype as unknown as { move: (...a: Parameters<Containers['move']>) => ReturnType<Containers['move']> };
    const orig = proto.move;
    proto.move = async function (this: Containers, ...args: Parameters<Containers['move']>) {
      const r = await orig.apply(this, args);
      await sleep(LAG_MS);
      return r;
    };
    const logs0 = b.logs.length;
    const t0 = Date.now();
    let end: string;
    try {
      end = await command('!breed sheep 1', (s) => s.startsWith('breeding') || s.startsWith('breed:'), (s) => s.startsWith('breed:'))(b);
      await until(() => (b.processes.busy() ? undefined : true), 60_000, 'the bot idle').catch(() => undefined);
      await sleep(1500);
    } catch (e) {
      end = `(no end: ${(e as Error).message.slice(0, 160)})`;
    } finally {
      proto.move = orig;
    }
    const lines = b.logs.slice(logs0).filter((l) => /(hotbar|keeper|breed:)/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    const after = inv.slots.slice(0, 9).map((s) => s?.name ?? '-');
    note(`slot8: "${end}" in ${((Date.now() - t0) / 1000).toFixed(1)} s; hotbar before ${layout.join(',')}; after ${after.join(',')}; ${lines.join(' | ')}`);
    expect(lines.filter((l) => /bad_destination|the pull for breed sheep failed/.test(l))).toEqual([]);
    expect(end).toMatch(/^breed: fed 1\/1 sheep pair/);
    expect(after[8], 'slot 8 put back').toBe('milk_bucket');
    expect(await outside(b)).toEqual([]);
  }, 240_000);

  it.skipIf(!MEASURE || !runs('measure'))('measure: how far off seeds in the hand move the chicken off the gate (from outside the north fence)', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await give(b, 'wheat_seeds', 4);
    const inv = b.built.mobility!.world.inventory;
    const seedSlot = (): number => inv.slots.findIndex((s, k) => k < 9 && !!s && s.name.endsWith('wheat_seeds'));
    for (const [name, kind] of named) if (kind === 'sheep') await tpNamed(name, { x: pen.x + 4.5, y: F, z: pen.z + 5.5 });
    // each distance with the seeds in the hand, and a control with nothing in it (the chicken let go all the same)
    const plan: { off: number; seeds: boolean }[] = [];
    for (let round = 0; round < MEASURE_ROUNDS; round++) for (const off of [3, 5, 7, 9, 11, 14]) plan.push({ off, seeds: true }, ...(off === 5 ? [{ off, seeds: false }] : []));
    for (const { off, seeds } of plan) {
      await teleport(b, { x: gate.x + off + 0.5, y: F, z: gate.z - 1.5 });
      b.task.pve!.hotbar.select(seedSlot() === 0 ? 1 : 0);
      await tpNamed(resting, rest);
      startPin(b);
      await sleep(1500);
      stopPin();
      await tpNamed(resting, rest);
      const me = b.built.mobility!.loop.state.pos;
      const dist = Math.hypot(me.x - rest.x, me.z - rest.z);
      if (seeds) b.task.pve!.hotbar.select(seedSlot());
      else pin.on = false;
      const t0 = Date.now();
      let left: number | undefined;
      while (Date.now() - t0 < MEASURE_MS) {
        const ch = (await herd(b)).find((m) => m.typeId === 'minecraft:chicken');
        if (ch && Math.hypot(ch.location.x - (gate.x + 0.5), ch.location.z - (gate.z + 0.5)) > 2) {
          left = Date.now() - t0;
          break;
        }
        await sleep(200);
      }
      b.task.pve!.hotbar.select(seedSlot() === 0 ? 1 : 0);
      note(`measure lure: ${seeds ? 'seeds' : 'no seeds (control)'} ${dist.toFixed(1)} from the chicken (${off} along the fence from the gate, outside): ${left === undefined ? `it stayed at the gate ${MEASURE_MS / 1000} s` : `off the gate after ${(left / 1000).toFixed(1)} s`}`);
      await sleep(1500);
    }
    await outside(b);
  }, 1_200_000);
});
