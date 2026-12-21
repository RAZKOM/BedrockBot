// Track RF27 on BDS (docs/food.md "Fishing", docs/farming.md "Other crops"): the faults of Realm check 27.
//   RF27_CASE=pond    a 5 x 5 pond 2 deep whose water stands a block under its bank, the bot 3 back on the bank: !fish 3
//   RF27_CASE=bank    a lake bank with a ridge 1 high between the stand and the water: !fish 2
//   RF27_CASE=next    an armour stand in front of the planned stand takes the casts: the job goes on from the next stand
//   RF27_CASE=cook    no furnace near: the fish kept raw said in the end line, then cooked by the food chore at home
//   RF27_CASE=cocoa   cocoa pods on a log and sugar cane 7 off: the pods planted again after the pickup walk, the end
//                     line by crop
//   RF27_CASE=wheat   a check, no fault (it passes on 81817900 too): a 20 x 20 ripe field with two water lines,
//                     `!farm 16`: the wheat harvested, carried, left lying (Realm check 27: 360 harvested, 310 carried;
//                     here 360 harvested, 360 carried, none lying)
//   RF27_CASE=probe   the hook's flight: casts at pitches from a bank 0 to 3 blocks over a wide pool, the hook's own
//                     packets from the throw to where it settles (HOOK_FLIGHT in features/fish/cast.ts)
// Lines to RF27_OUT. Run one file a hold on the PC (docs/testing.md):
//   BDS_E2E=1 CRAFT_BDS_PORT=19186 CRAFT_BDS_CONTAINER=bds-farm RF27_CASE=probe pnpm exec vitest run --project e2e test/e2e/rf27-fish-cocoa.test.ts
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { service } from '../../src/core/services.ts';
import { FISHING } from '../../src/features/fish/fishing.ts';
import type { FishJob } from '../../src/features/fish/job.ts';
import { EYE_HEIGHT } from '../../src/skills/dig/look.ts';
import { useItemTransaction } from '../../src/skills/survival/eat.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

/** The fishing that ended last. */
const fished = (task: object): FishJob | undefined => {
  const f = service(task, FISHING);
  return f?.busy ? undefined : f?.job;
};

const F = FEET_Y;
const CASES = new Set((process.env.RF27_CASE ?? '').split(',').filter((s) => s !== ''));
const OUT = process.env.RF27_OUT;

describe.skipIf(!E2E || CASES.size === 0)('@bds RF27: fishing stands and casts, the cook line, the cocoa replant', () => {
  const area = privateArea();
  const cx = area.x;
  const cz = area.z;
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const note = (line: string): void => {
    notes.push(line);
    console.log(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };
  const world = (b: CraftBot) => b.built.mobility!.world;
  const inv = (b: CraftBot) => world(b).inventory;
  const cmd = (...w: (string | number)[]) => craftCmd(...w.map(String));
  const item = async (b: CraftBot, slot: number, name: string, damage: number, enchants: readonly (readonly [string, number])[]): Promise<void> => {
    b.task.pve!.hotbar.select(slot);
    await b.built.mobility!.loop.waitTicks(4);
    await b.truth.ok('setslot', [b.name, slot, name, 1, damage]);
    await until(() => (inv(b).slots[slot]?.name === name ? true : undefined), 5000, `the ${name} in slot ${slot}`);
    for (const [e, l] of enchants) {
      await cmd('enchant', b.name, e, l);
      await sleep(300);
    }
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(10);
  };
  const ground = async (b: CraftBot): Promise<void> => {
    // (the items an earlier case left: a pickup walk would go for them)
    await cmd('kill', '@e[type=item]').catch(() => undefined);
    await clearArea(b.truth, { x: cx, z: cz }, 24, 10).catch(() => undefined);
    await truthLoaded(b.truth, 'fill', [cx - 24, F - 4, cz - 24, cx + 24, F - 2, cz + 24, 'dirt']).catch(() => undefined);
    await truthLoaded(b.truth, 'fill', [cx - 24, F - 1, cz - 24, cx + 24, F - 1, cz + 24, 'grass_block']).catch(() => undefined);
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Rf');
    bot = b;
    b.settings.set('autoUnload', false);
    b.settings.set('autoFood', false);
    b.settings.set('autoMend', false);
    await teleport(b, { x: cx + 0.5, y: F, z: cz + 0.5 });
    await ground(b);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await ground(bot);
      await bot.stop();
    }
    console.log(`[rf27 e2e] area cell ${area.cell} (${cx}, ${cz})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  /** The hook's track while a fishing job runs (the test's own look at the entity tracker, every 2 ticks). */
  const watchHooks = (b: CraftBot): { stop(): string[] } => {
    const loop = b.built.mobility!.loop;
    const seen = new Map<bigint, Vec3[]>();
    let on = true;
    void (async () => {
      while (on) {
        for (const e of world(b).entities.values()) if (e.type.includes('fishing_hook')) seen.set(e.runtimeId, [...(seen.get(e.runtimeId) ?? []), { ...e.pos }]);
        await loop.waitTicks(2);
      }
    })();
    return {
      stop: () => {
        on = false;
        return [...seen.values()].map((t) => {
          const last = t[t.length - 1]!;
          const b0 = world(b).blockAt({ x: Math.floor(last.x), y: Math.floor(last.y - 0.3), z: Math.floor(last.z) })?.name;
          return `first ${(t[0]!.x - cx).toFixed(1)} ${(t[0]!.y - F).toFixed(1)} ${(t[0]!.z - cz).toFixed(1)}, last ${(last.x - cx).toFixed(1)} ${(last.y - F).toFixed(1)} ${(last.z - cz).toFixed(1)} (on ${b0})`;
        });
      },
    };
  };
  /** `!fish n` from where the bot stands: the end line, the hooks, the log's fish lines. */
  const fishRun = async (b: CraftBot, label: string, n: number, waitMs = n * 90_000 + 60_000): Promise<string> => {
    const logFrom = b.logs.length;
    const from = b.said.length;
    const lastBefore = fished(b.task);
    const hooks = watchHooks(b);
    await b.command(`!fish ${n}`);
    const start = await b.reply((s) => /^(fishing|fish:)/.test(s.replace(/§./g, '')), from, 15_000);
    note(`${label}: ${start.replace(/§./g, '')}`);
    let end = start.replace(/§./g, '');
    if (end.startsWith('fishing ')) {
      try {
        await until(() => (fished(b.task) !== lastBefore && fished(b.task) ? true : undefined), waitMs, 'the fishing to end');
      } catch (e) {
        // (what it did meanwhile, and stopped so the next case starts clean)
        for (const h of hooks.stop()) note(`${label}:   hook ${h}`);
        for (const l of b.logs.slice(logFrom).filter((x) => x.includes('fish')).slice(-30)) note(`${label}:   log ${l.slice(0, 260)}`);
        await b.command('!fish stop').catch(() => undefined);
        throw e;
      }
      end = fished(b.task)!.endLine();
    }
    note(`${label}: ${end}`);
    for (const h of hooks.stop()) note(`${label}:   hook ${h}`);
    for (const l of b.logs.slice(logFrom).filter((x) => x.includes('fish')).slice(0, 30)) note(`${label}:   log ${l.slice(0, 260)}`);
    return end;
  };

  // Realm check 27: 9 of 9 casts dry at two ponds and one lake stand. The old spot finder aimed the look at a cell 2 to 5
  // off and checked the eye's straight line; the hook flies under it (features/fish/cast.ts). Every case below threw
  // every cast onto land on 81817900 (the hook's flight over these cells, flown offline with the probe's model, and
  // run here).

  // a 5 x 5 pond 2 deep whose water stands a block under its bank (the ground round it a block higher): from the bank 3
  // back the old aim (a cell 4 off, pitch 34) came down on the bank's top 0.35 or more before the water
  it.skipIf(!CASES.has('pond'))('pond: a 5 x 5 pond 2 deep under its bank: every cast lands in the water', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await truthLoaded(b.truth, 'fill', [cx - 12, F, cz - 12, cx + 12, F, cz + 12, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [cx - 2, F - 2, cz - 2, cx + 2, F, cz + 2, 'air']);
    await truthLoaded(b.truth, 'fill', [cx - 2, F - 2, cz - 2, cx + 2, F - 1, cz + 2, 'water']);
    await until(() => (world(b).blockAt({ x: cx, y: F - 1, z: cz })?.name.includes('water') && world(b).blockAt({ x: cx, y: F, z: cz + 4 })?.name === 'grass_block' ? true : undefined), 10_000, 'the pond in the model');
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    await teleport(b, { x: cx + 0.5, y: F + 1, z: cz + 5.5 });
    const end = await fishRun(b, 'pond', 3);
    expect(end).toMatch(/^fish: done: 3 catches in /);
  }, 420_000);

  // a lake bank with a ridge 1 high between the stand and the water (2 blocks of bank past it): the old aim (a cell 5
  // off, pitch 19) passed the eye's line over the ridge and the hook came down on its top
  it.skipIf(!CASES.has('bank'))('bank: a ridge 1 high between the stand and the lake: the casts land in the water', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await truthLoaded(b.truth, 'fill', [cx - 10, F - 2, cz + 4, cx + 10, F - 1, cz + 14, 'water']);
    await truthLoaded(b.truth, 'fill', [cx - 3, F, cz + 1, cx + 3, F, cz + 1, 'grass_block']);
    await until(() => (world(b).blockAt({ x: cx, y: F - 1, z: cz + 8 })?.name.includes('water') && world(b).blockAt({ x: cx, y: F, z: cz + 1 })?.name === 'grass_block' ? true : undefined), 10_000, 'the bank in the model');
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    await teleport(b, { x: cx + 0.5, y: F, z: cz + 0.5 });
    // (a long cast over the ridge, 12 out: 5 casts for 2 bites on BDS, 2.2 min)
    const end = await fishRun(b, 'bank', 2, 480_000);
    expect(end).toMatch(/^fish: done: 2 catches in /);
  }, 600_000);

  // Realm check 27: after 3 dry casts the whole place was left (a second !fish: "did not reach the water an hour ago").
  // An armour stand in front of the stand (the spot finder does not know it) takes every cast from there; the next stand
  // of the same water is tried in the same job
  it.skipIf(!CASES.has('next'))('next: a stand whose casts do not reach the water: the job goes on from the next stand', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await truthLoaded(b.truth, 'fill', [cx - 8, F - 2, cz + 3, cx + 8, F - 1, cz + 12, 'water']);
    await until(() => (world(b).blockAt({ x: cx, y: F - 1, z: cz + 6 })?.name.includes('water') ? true : undefined), 10_000, 'the lake in the model');
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    // (each case its own stand: one an earlier case left for the hour is not met)
    await teleport(b, { x: cx - 4 + 0.5, y: F, z: cz + 0.5 });
    const plan = service(b.task, FISHING)!.spot(b.task.position()!, 32);
    if (typeof plan === 'string') throw new Error(plan);
    note(`next: planned stand ${plan.stand.x - cx} ${plan.stand.z - cz}, float at ${plan.water.x - cx} ${plan.water.z - cz}, pitch ${plan.aim?.pitch}`);
    // the stand a block ahead of the stand along the cast, on the bank (2 high: the hook meets it)
    const dx = plan.water.x + 0.5 - (plan.stand.x + 0.5);
    const dz = plan.water.z + 0.5 - (plan.stand.z + 0.5);
    const h = Math.hypot(dx, dz);
    const at = { x: plan.stand.x + 0.5 + (dx / h) * 1.2, z: plan.stand.z + 0.5 + (dz / h) * 1.2 };
    await b.truth.ok('summon', ['armor_stand', at.x, F, at.z, 'rf27stand']);
    await sleep(1500);
    const end = await fishRun(b, 'next', 2);
    await cmd('kill', '@e[type=armor_stand,r=40]').catch(() => undefined);
    expect(fished(b.task)!.stats.dry).toEqual([plan.stand]); // (the blocked stand given up, and no other)
    expect(end).toMatch(/^fish: done: 2 catches in /);
  }, 480_000);

  // Realm check 27: no furnace within 32, no fish cooked and nothing said. The line says so; the food chore cooks them
  // when the bot is next at home (a furnace there)
  it.skipIf(!CASES.has('cook'))('cook: no furnace near: the fish kept raw are said, then cooked at home', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    await truthLoaded(b.truth, 'fill', [cx - 8, F - 2, cz + 3, cx + 8, F - 1, cz + 12, 'water']);
    await until(() => (world(b).blockAt({ x: cx, y: F - 1, z: cz + 6 })?.name.includes('water') ? true : undefined), 10_000, 'the lake in the model');
    await item(b, 5, 'fishing_rod', 40, [['mending', 1]]);
    await cmd('give', b.name, 'coal', 8);
    await cmd('give', b.name, 'cod', 1);
    await until(() => (inv(b).count('coal') >= 8 && inv(b).count('cod') >= 1 ? true : undefined), 5000, 'the coal and the cod');
    await teleport(b, { x: cx + 4 + 0.5, y: F, z: cz + 0.5 });
    const end = await fishRun(b, 'cook', 1);
    expect(end).toMatch(/^fish: done: 1 catch in /);
    expect(end).toMatch(/\d+ raw fish kept \(no furnace or smoker within 32 blocks\); I cook them at home/);
    // home 60 blocks off with a furnace by it: the chore cooks them there
    const home = { x: cx - 60, y: F, z: cz };
    await truthLoaded(b.truth, 'fill', [home.x - 4, F, home.z - 4, home.x + 4, F + 3, home.z + 4, 'air']);
    await cmd('setblock', home.x + 2, F, home.z, 'furnace');
    b.task.home!.set(home);
    b.settings.set('autoFood', true);
    try {
      await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
      await until(() => (inv(b).count('cooked_cod') + inv(b).count('cooked_salmon') > 0 ? true : undefined), 90_000, 'the fish cooked at home');
      note(`cook: at home: ${b.logs.filter((l) => /later cook|a fishing kept/.test(l)).map((l) => l.slice(0, 200)).join(' | ')}`);
    } finally {
      b.settings.set('autoFood', false);
      b.task.home!.set(undefined);
    }
  }, 480_000);

  // Realm check 27: 2 of 3 pods not planted again ("out_of_reach" after the pickup walk) and the end line said "3 planted
  // again" (1 cocoa, 2 wart). Cocoa on a jungle log and sugar cane 7 off, both in reach of the bot between them (no
  // field: the farm goes to the other crops at once): the pickup walk ends by the cane, 5 or more from the log
  it.skipIf(!CASES.has('cocoa'))('cocoa: the pods planted again after the pickup walk, the end line by crop', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    const log = { x: cx, z: cz };
    await cmd('fill', log.x, F, log.z, log.x, F + 2, log.z, 'jungle_log');
    const pods: { p: Vec3; dir: number }[] = [
      { p: { x: log.x + 1, y: F + 1, z: log.z }, dir: 1 },
      { p: { x: log.x, y: F + 1, z: log.z + 1 }, dir: 2 },
      { p: { x: log.x - 1, y: F + 2, z: log.z }, dir: 3 },
    ];
    for (const d of pods) await cmd('setblock', d.p.x, d.p.y, d.p.z, 'cocoa', `["age"=2,"direction"=${d.dir}]`);
    // the cane: 3 tall on grass by water, 7 east of the log
    await cmd('setblock', cx + 8, F - 1, cz, 'water');
    await cmd('fill', cx + 7, F, cz, cx + 7, F + 2, cz, 'reeds');
    await until(() => (world(b).blockAt(pods[2]!.p)?.name === 'cocoa' && world(b).blockAt({ x: cx + 7, y: F + 2, z: cz })?.name === 'reeds' ? true : undefined), 10_000, 'the garden in the model');
    await teleport(b, { x: cx + 3.5, y: F, z: cz + 0.5 });
    const from = b.said.length;
    const logFrom = b.logs.length;
    await b.command('!farm 10');
    const end = (await b.reply((x) => /^farm: (done|stopped|failed|gave up)/.test(x.replace(/§./g, '')), from, 300_000)).replace(/§./g, '');
    note(`cocoa: ${end}`);
    for (const l of b.logs.slice(logFrom).filter((x) => /cocoa|planting|other crops/.test(x)).slice(0, 20)) note(`cocoa:   log ${l.slice(0, 240)}`);
    await sleep(1000);
    for (const d of pods) expect(world(b).blockAt(d.p)?.name).toBe('cocoa');
    for (const d of pods) expect(Number(world(b).blockAt(d.p)?.states.age)).toBe(0);
    expect(end).toMatch(/planted again 3 of 3 cocoa/);
    expect(end).not.toMatch(/ \d+ planted again/);
  }, 480_000);

  // Realm check 27 (a check, item 6): 360 wheat harvested on a 20 x 20 field with two water lines, 310 carried after,
  // autoUnload off. Where the rest went: the same field here, the wheat carried, the farm's counts and the wheat items
  // left lying (where: in the water lines or not) after the run
  it.skipIf(!CASES.has('wheat'))('wheat: a 20 x 20 field with two water lines: the wheat harvested, carried and left lying', async () => {
    const b = bot!;
    await ground(b);
    await b.truth.ok('clear', [b.name]);
    b.settings.set('autoUnload', false);
    const x0 = cx - 10;
    const z0 = cz - 10;
    await truthLoaded(b.truth, 'fill', [x0, F - 1, z0, x0 + 19, F - 1, z0 + 19, 'farmland', '["moisturized_amount"=7]']);
    for (const wx of [x0 + 4, x0 + 15]) await truthLoaded(b.truth, 'fill', [wx, F - 1, z0, wx, F - 1, z0 + 19, 'water']);
    await truthLoaded(b.truth, 'fill', [x0, F, z0, x0 + 19, F, z0 + 19, 'wheat']);
    await cmd('fill', x0, F, z0, x0 + 19, F, z0 + 19, 'wheat', '["growth"=7]', 'replace', 'wheat');
    for (const wx of [x0 + 4, x0 + 15]) await truthLoaded(b.truth, 'fill', [wx, F, z0, wx, F, z0 + 19, 'air']);
    await cmd('give', b.name, 'diamond_hoe', 1);
    await until(() => (Number(world(b).blockAt({ x: x0 + 19, y: F, z: z0 + 19 })?.states.growth) === 7 ? true : undefined), 10_000, 'the ripe field in the model').catch((e: unknown) => {
      throw new Error(`${String(e)}: ${JSON.stringify(world(b).blockAt({ x: x0 + 19, y: F, z: z0 + 19 }))}`);
    });
    await teleport(b, { x: x0 + 9.5, y: F, z: z0 - 1.5 });
    const from = b.said.length;
    await b.command('!farm 16');
    const end = (await b.reply((x) => /^farm: (done|stopped|failed|gave up)/.test(x.replace(/§./g, '')), from, 400_000)).replace(/§./g, '');
    note(`wheat: ${end}`);
    await sleep(3000);
    const carried = (await b.truth.craftinv(b.name)).counts;
    note(`wheat: carried ${carried.wheat ?? 0} wheat, ${carried.wheat_seeds ?? 0} seeds`);
    const lying = await b.truth.ok<{ items: { typeId: string; amount: number; location: Vec3 }[] }>('items', [cx, F, cz, 24]).catch((e: unknown) => ({ items: [], error: String(e) }));
    const wheat = lying.items.filter((i) => i.typeId.endsWith('wheat'));
    const inWater = wheat.filter((i) => world(b).blockAt({ x: Math.floor(i.location.x), y: Math.floor(i.location.y), z: Math.floor(i.location.z) })?.name.includes('water'));
    note(`wheat: lying ${wheat.reduce((a, i) => a + i.amount, 0)} wheat in ${wheat.length} items (${inWater.reduce((a, i) => a + i.amount, 0)} in water): ${wheat.slice(0, 20).map((i) => `${i.amount} at ${(i.location.x - x0).toFixed(1)} ${(i.location.y - F).toFixed(1)} ${(i.location.z - z0).toFixed(1)}`).join(', ')}`);
    for (const l of b.logs.filter((x) => /sweep|missed|in water/.test(x)).slice(-12)) note(`wheat:   log ${l.slice(0, 220)}`);
    b.settings.set('autoUnload', false);
    expect(end).toMatch(/^farm: done/);
  }, 600_000);

  it.skipIf(!CASES.has('probe'))('probe: the hook from the throw to where it settles, by pitch and bank height', async () => {
    const b = bot!;
    const loop = b.built.mobility!.loop;
    // a pool 20 long (east) and 13 wide, 3 deep; the bank's edge at x = cx, the water from cx + 1
    await truthLoaded(b.truth, 'fill', [cx + 1, F - 3, cz - 6, cx + 20, F - 1, cz + 6, 'water']);
    await item(b, 5, 'fishing_rod', 0, []);
    const hook = (): { id: bigint; pos: Vec3; vel: Vec3 } | undefined => {
      for (const e of world(b).entities.values()) if (e.type.includes('fishing_hook')) return { id: e.runtimeId, pos: { ...e.pos }, vel: { ...e.vel } };
      return undefined;
    };
    const use = (slot: number): void => {
      const me = b.task.position()!;
      const raw = inv(b).rawItem(0, slot);
      if (!raw) throw new Error(`nothing in slot ${slot} to use`);
      b.conn.queue('inventory_transaction', useItemTransaction({ hotbarSlot: slot, held: raw, eye: { x: me.x, y: me.y + EYE_HEIGHT, z: me.z } }));
    };
    // the hook's own packets: its spawn (position, motion) and every move after, by the bot's tick
    let tick = 0;
    let hookId: bigint | undefined;
    const raw: string[] = [];
    const fmt = (v: unknown): string => {
      const o = v as { x?: number; y?: number; z?: number } | undefined;
      return o && typeof o.x === 'number' ? `${o.x.toFixed(3)},${(o.y ?? 0).toFixed(3)},${(o.z ?? 0).toFixed(3)}` : JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? String(x) : x));
    };
    const offs = [
      b.conn.on('add_entity', (p) => {
        const q = p as unknown as { entity_type: string; runtime_id: bigint | number; position: Vec3; velocity: Vec3; pitch: number; yaw: number };
        if (!String(q.entity_type).includes('fishing_hook')) return;
        hookId = BigInt(q.runtime_id);
        const me = b.task.position()!;
        raw.push(`t${tick} add pos ${(q.position.x - me.x).toFixed(3)},${(q.position.y - me.y).toFixed(3)},${(q.position.z - me.z).toFixed(3)} vel ${fmt(q.velocity)} pitch ${q.pitch} yaw ${q.yaw}`);
      }),
      ...(['move_entity', 'move_entity_delta', 'set_entity_motion'] as const).map((name) =>
        b.conn.on(name, (p) => {
          const q = p as unknown as { runtime_entity_id: bigint | number; position?: Vec3; velocity?: Vec3; x?: number; y?: number; z?: number };
          if (hookId === undefined || BigInt(q.runtime_entity_id) !== hookId) return;
          const me = b.task.position()!;
          if (name === 'set_entity_motion') raw.push(`t${tick} motion ${fmt(q.velocity)}`);
          else if (q.position) raw.push(`t${tick} move ${(q.position.x - me.x).toFixed(3)},${(q.position.y - me.y).toFixed(3)},${(q.position.z - me.z).toFixed(3)}`);
          else raw.push(`t${tick} delta ${q.x !== undefined ? (q.x - me.x).toFixed(3) : '-'},${q.y !== undefined ? (q.y - me.y).toFixed(3) : '-'},${q.z !== undefined ? (q.z - me.z).toFixed(3) : '-'}`);
        }),
      ),
    ];
    let ticking = true;
    void (async () => {
      while (ticking) {
        await loop.waitTicks(1);
        tick++;
      }
    })();
    const heights = (process.env.RF27_HEIGHTS ?? '0,1,2,3').split(',').map(Number);
    const pitches = (process.env.RF27_PITCHES ?? '-20,-10,0,10,20,30,40,50,60,75').split(',').map(Number);
    for (const h of heights) {
      // the stand: a column h high on the bank's last cell (its top at F - 1 + h)
      if (h > 0) await truthLoaded(b.truth, 'fill', [cx, F, cz, cx, F + h - 1, cz, 'stone']);
      await teleport(b, { x: cx + 0.5, y: F + h, z: cz + 0.5 });
      for (const pitch of pitches) {
        const me = b.task.position()!;
        b.task.pve!.hotbar.select(5);
        loop.setCommand({ yaw: -90, pitch });
        await loop.waitTicks(6);
        raw.length = 0;
        hookId = undefined;
        raw.push(`t${tick} use (eye ${(me.y + EYE_HEIGHT - F).toFixed(2)} over the feet's floor)`);
        use(5);
        const t0 = Date.now();
        const first = await until(() => hook(), 3000, 'the hook').catch(() => undefined);
        if (!first) {
          note(`probe h${h} pitch ${pitch}: no hook`);
          continue;
        }
        const track: string[] = [];
        let last = first.pos;
        for (let i = 0; i < 70; i++) {
          const k = hook();
          if (!k) break;
          if (i < 30 || i % 10 === 0) track.push(`${i}:${(k.pos.x - me.x).toFixed(2)},${(k.pos.y - me.y).toFixed(2)},${(k.pos.z - me.z).toFixed(2)}`);
          last = k.pos;
          await loop.waitTicks(1);
        }
        note(`probe h${h} pitch ${pitch}: eye ${(me.y + EYE_HEIGHT - (F - 1)).toFixed(2)} over the water cell's floor; first seen ${Date.now() - t0} ms after; settled ${(last.x - me.x).toFixed(2)} ${(last.y - me.y).toFixed(2)} ${(last.z - me.z).toFixed(2)} from the feet; track ${track.join(' ')}`);
        note(`probe h${h} pitch ${pitch} raw: ${raw.slice(0, 45).join(' | ')}`);
        use(5);
        await loop.waitTicks(10);
      }
      if (h > 0) await truthLoaded(b.truth, 'fill', [cx, F, cz, cx, F + h - 1, cz, 'air']);
    }
    ticking = false;
    for (const off of offs) off();
  }, 900_000);
});
