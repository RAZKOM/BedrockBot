// e2e (tag @bds), Track K9 (decision 0121 addendum "Upkeep by time", docs/flight.md "Upkeep by time"): the upkeep
// decision on a flat, peaceful server with the truth pack (bds-craft by default; CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER
// point it at another). UPKEEP=1 runs it (with BDS_E2E=1); UPKEEP_ONLY a regular expression of the cases:
//   elytra   a worn-out Mending Unbreaking III elytra at 51 uses (44 kept for mending), phantom membranes in a home chest,
//            an anvil 4 blocks from home, autoFly on: a loop of trips 300 blocks out and home again. With autoRepair on
//            the renewal chore renews it at home (a Mending one too, the anvil being hours quicker than experience) and
//            the trips after it fly; UPKEEP_BEFORE=1 (autoRepair off, as before: nothing renews) every trip is walked.
//   noanvil  the same without the anvil: the trips are walked and the bot says once what an anvil near home would let it do
//   pickaxe  `!build clear` of a 12 x 12 x 3 block of cobblestone by home with two Mending netherite pickaxes set aside
//            (184 and 198 uses, under their mending reserve of 204) and four stone pickaxes, 30 levels: with autoRepair on
//            the start combines the two at the anvil and the digs go with netherite; UPKEEP_BEFORE=1 with stone
//   UPKEEP_OUT  a file the summary lines are appended to
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { elytraControlOf } from '../../src/chat/commands-elytra.ts';
import { repairControlOf } from '../../src/chat/commands-repair.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.UPKEEP === '1';
const ONLY = process.env.UPKEEP_ONLY ? new RegExp(process.env.UPKEEP_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const BEFORE = process.env.UPKEEP_BEFORE === '1';
const OUT = process.env.UPKEEP_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** The trips out and home again a loop runs, and how far out. */
const LOOPS = 3;
const FAR = 300;

describe.skipIf(!RUN)('@bds upkeep: a worn piece kept up by the time it saves the job (Track K9)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const L = { home: { x: area.x, y: F, z: area.z }, chest: { x: area.x - 3, y: F, z: area.z + 2 }, anvil: { x: area.x - 3, y: F, z: area.z - 2 } };
  const say = (l: string): void => {
    notes.push(l);
    console.log(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const inv = (b: CraftBot) => b.built.mobility!.world.inventory;
  const self = (b: CraftBot) => b.built.mobility!.world.self;
  const idle = (b: CraftBot, what: string, ms = 300_000): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), ms, what, 500);
  const elytraLeft = (b: CraftBot): number | undefined => elytraControlOf(b.task)?.d.source.state().current?.left;

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Upkeep', { home: L.home });
    bot = b;
    b.settings.set('autoUnload', false);
    b.settings.set('autoFood', false);
    b.settings.set('autoMend', false);
    b.settings.set('autoFly', true);
    b.settings.set('flyMin', 20);
    b.settings.set('autoRepair', false); // on (after) once a case's home and kit are set: the chore never starts mid-setup
    await teleport(b, centre(L.home));
    await clearArea(b.truth, { x: area.x, z: area.z }, 12, 6);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await truthLoaded(bot.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, { x: area.x, z: area.z }, 12, 6).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 12, F - 1, area.z - 12, area.x + 12, F - 1, area.z + 12, 'grass_block']).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[upkeep e2e${BEFORE ? ' before' : ''}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 180_000);

  /** Enchant the item in hotbar slot `s`. */
  const enchant = async (b: CraftBot, s: number, ench: string, lvl: number): Promise<void> => {
    const n = (inv(b).slots[s]?.enchants ?? []).length;
    b.task.pve!.hotbar.select(s);
    await b.built.mobility!.loop.waitTicks(4);
    await craftCmd('enchant', b.name, ench, String(lvl));
    await until(() => ((inv(b).slots[s]?.enchants ?? []).length > n ? true : undefined), 5000, `${ench} on slot ${s}`);
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(6);
  };
  /** autoRepair as the run asks (after: on), the chore's next check now (a case before may have left it waiting). */
  const repairOn = (b: CraftBot): void => {
    const c = repairControlOf(b.task);
    if (c) c.chore.nextTry = -Infinity;
    b.settings.set('autoRepair', !BEFORE);
  };
  /** A fresh home: the chest (with `chest` in it), the anvil or none, an empty inventory with `levels` levels. */
  const freshHome = async (b: CraftBot, o: { anvil: boolean; chest: [string, number][]; levels: number }): Promise<void> => {
    b.settings.set('autoRepair', false);
    repairControlOf(b.task)?.chore.drop(); // (a pass a case before left running)
    await teleport(b, centre(L.home));
    await clearArea(b.truth, { x: area.x, z: area.z }, 12, 6);
    await truthLoaded(b.truth, 'set', [L.chest.x, L.chest.y, L.chest.z, 'chest']);
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']);
    for (const [it, n] of o.chest) await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, it, n, 1]);
    if (o.anvil) {
      await truthLoaded(b.truth, 'set', [L.anvil.x, L.anvil.y, L.anvil.z, 'anvil']);
      await until(() => (b.built.mobility!.world.blockAt(L.anvil)?.name.endsWith('anvil') ? true : undefined), 5000, 'the anvil in the model');
    }
    await b.truth.ok('clear', [b.name]);
    await craftCmd('xp', '-30000L', b.name);
    await sleep(300);
    if (o.levels > 0) await craftCmd('xp', `${o.levels}L`, b.name);
    await until(() => ((self(b).level ?? 0) === o.levels ? true : undefined), 5000, `level ${o.levels}`);
  };
  /** The flight kit: 64 rockets, an iron chestplate worn, a Mending Unbreaking III elytra at `left` uses in slot 2. */
  const flightKit = async (b: CraftBot, left: number): Promise<void> => {
    await b.truth.ok('setslot', [b.name, 0, 'firework_rocket', 64]);
    await b.truth.ok('equip', [b.name, 'Chest', 'iron_chestplate', 1]);
    await b.truth.ok('setslot', [b.name, 2, 'elytra', 1, 432 - left]);
    await until(() => (inv(b).slots[2]?.name === 'elytra' ? true : undefined), 5000, 'the elytra');
    await enchant(b, 2, 'mending', 1);
    await enchant(b, 2, 'unbreaking', 3);
    await until(() => (elytraLeft(b) === left ? true : undefined), 5000, `the elytra at ${left}`);
  };
  /** One trip: the command, until idle; the seconds, the elytra's uses before and after, the blocks from the goal at the end. */
  const trip = async (b: CraftBot, cmd: string, goal: Vec3): Promise<{ s: number; flown: boolean; uses: string; off: number }> => {
    const u0 = elytraLeft(b);
    const t0 = Date.now();
    const from = b.said.length;
    await b.command(cmd);
    // (the trip ends by the goal with nothing running, or on a failure line)
    const off = (): number => {
      const p = b.task.position();
      return p ? Math.hypot(p.x - goal.x, p.z - goal.z) : Infinity;
    };
    await until(() => ((off() < 8 && b.processes.userProcesses().length === 0) || b.said.slice(from).some((l) => /^(home|goto): /.test(l)) ? true : undefined), 400_000, `${cmd} (said ${b.said.slice(from).join(' | ')})`, 250);
    await idle(b, cmd);
    const s = (Date.now() - t0) / 1000;
    const u1 = elytraLeft(b);
    const p = b.task.position()!;
    return { s, flown: u0 !== undefined && u1 !== undefined && u1 < u0, uses: `${u0} -> ${u1}`, off: Math.hypot(p.x - goal.x, p.z - goal.z) };
  };
  /** At home: `ms` for the renewal chore (it checks a second while idle), longer while its job runs (at most 2 min more). */
  const stayHome = async (b: CraftBot, ms: number): Promise<number> => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms || ((repairControlOf(b.task)?.chore.running ?? false) && Date.now() - t0 < ms + 120_000)) await sleep(500);
    return (Date.now() - t0) / 1000;
  };

  const loop = async (b: CraftBot, label: string): Promise<{ trips: { s: number; flown: boolean; uses: string; off: number; what: string }[]; said: string[] }> => {
    const from = b.said.length;
    const out: { s: number; flown: boolean; uses: string; off: number; what: string }[] = [];
    const far = { x: L.home.x + FAR, y: F, z: L.home.z };
    for (let i = 0; i < LOOPS; i++) {
      await stayHome(b, 15_000);
      await idle(b, 'home before the trip');
      const t = await trip(b, `!goto ${far.x} ${far.y} ${far.z}`, far);
      out.push({ ...t, what: 'out' });
      say(`${label}: trip ${2 * i + 1} out ${t.s.toFixed(1)} s ${t.flown ? 'flown' : 'walked'} (elytra ${t.uses}, ${t.off.toFixed(1)} off)`);
      const h = await trip(b, `!goto ${L.home.x} ${L.home.y} ${L.home.z}`, L.home); // (this harness has no `!home`)
      out.push({ ...h, what: 'home' });
      say(`${label}: trip ${2 * i + 2} home ${h.s.toFixed(1)} s ${h.flown ? 'flown' : 'walked'} (elytra ${h.uses}, ${h.off.toFixed(1)} off)`);
    }
    return { trips: out, said: b.said.slice(from) };
  };

  it.skipIf(!want('elytra'))('elytra: a Mending elytra at 51, membranes at home, an anvil: renewed once at home, the trips after it fly', async () => {
    const b = bot!;
    await freshHome(b, { anvil: true, chest: [['phantom_membrane', 8]], levels: 30 });
    await flightKit(b, 51);
    await b.home.logistics.scan(() => false, { force: true, retry: true });
    repairOn(b);
    const logFrom = b.logs.length;
    const r = await loop(b, `elytra${BEFORE ? ' (before)' : ''}`);
    await stayHome(b, 5000);
    const renewals = b.logs.slice(logFrom).filter((l) => /repair chore: the elytra at \d+ uses/.test(l));
    const flown = r.trips.filter((t) => t.flown);
    const walked = r.trips.filter((t) => !t.flown);
    const mean = (xs: { s: number }[]): string => (xs.length ? (xs.reduce((a, t) => a + t.s, 0) / xs.length).toFixed(1) : '-');
    say(`elytra${BEFORE ? ' (before)' : ''}: ${r.trips.length} trips of ${FAR} blocks: ${flown.length} flown (mean ${mean(flown)} s), ${walked.length} walked (mean ${mean(walked)} s); all ${r.trips.reduce((a, t) => a + t.s, 0).toFixed(0)} s; renewals ${renewals.length}; the elytra ${elytraLeft(b)}; level ${self(b).level}; said ${r.said.filter((l) => /repair|upkeep|anvil/.test(l)).join(' || ')}`);
    for (const l of b.logs.slice(logFrom).filter((x) => x.includes('repair')).slice(0, 12)) say(`elytra: log ${l}`);
    if (BEFORE) {
      expect(renewals).toHaveLength(0);
      expect(flown).toHaveLength(0);
    } else {
      // (the chore renews it at its first check idle at home, before the first trip)
      expect(renewals).toHaveLength(1);
      expect(flown.length).toBeGreaterThanOrEqual(r.trips.length - 1);
    }
  }, 1_800_000);

  it.skipIf(!want('noanvil') || BEFORE)('noanvil: no anvil near home: every trip walked, the line said once', async () => {
    const b = bot!;
    await freshHome(b, { anvil: false, chest: [['phantom_membrane', 8]], levels: 30 });
    await flightKit(b, 51);
    await b.home.logistics.scan(() => false, { force: true, retry: true });
    const from = b.said.length;
    const logFrom = b.logs.length;
    repairOn(b);
    const far = { x: L.home.x + FAR, y: F, z: L.home.z };
    const trips: string[] = [];
    await stayHome(b, 15_000);
    for (const [cmd, goal] of [[`!goto ${far.x} ${far.y} ${far.z}`, far], [`!goto ${L.home.x} ${L.home.y} ${L.home.z}`, L.home]] as const) {
      const t = await trip(b, cmd, goal);
      trips.push(`${t.s.toFixed(1)} s ${t.flown ? 'flown' : 'walked'}`);
      await stayHome(b, 15_000);
    }
    const lines = b.said.slice(from).filter((l) => l.startsWith('an anvil within 24 blocks of home would let me renew the elytra'));
    say(`noanvil: trips ${trips.join(', ')}; the line ${lines.length} times: ${lines[0] ?? '-'}`);
    for (const l of b.logs.slice(logFrom).filter((x) => x.includes('repair')).slice(0, 8)) say(`noanvil: log ${l}`);
    say(`noanvil: the chore ${repairControlOf(b.task)?.chore.lastWhy ?? '-'}`);
    expect(lines).toEqual(['an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and fly the trips I walk now']);
    expect(trips.every((t) => t.endsWith('walked'))).toBe(true);
  }, 900_000);

  it.skipIf(!want('pickaxe'))('pickaxe: two set-aside Mending netherite pickaxes and four stone ones, a clear of 432 cobblestone: combined at the start, the digs with netherite', async () => {
    const b = bot!;
    await freshHome(b, { anvil: true, chest: [], levels: 30 });
    // the two netherite pickaxes (Mending, Unbreaking III, Efficiency V) at 184 and 198 uses; four stone pickaxes
    for (const [slot, left] of [
      [1, 184],
      [2, 198],
    ] as const) {
      await b.truth.ok('setslot', [b.name, slot, 'netherite_pickaxe', 1, 2031 - left]);
      await until(() => (inv(b).slots[slot]?.name === 'netherite_pickaxe' ? true : undefined), 5000, `pickaxe ${slot}`);
      await enchant(b, slot, 'mending', 1);
      await enchant(b, slot, 'unbreaking', 3);
      await enchant(b, slot, 'efficiency', 5);
    }
    for (const slot of [3, 4, 5, 6]) await b.truth.ok('setslot', [b.name, slot, 'stone_pickaxe', 1]);
    await until(() => (inv(b).slots[6]?.name === 'stone_pickaxe' ? true : undefined), 5000, 'the stone pickaxes');
    const box = { min: { x: L.home.x + 3, y: F, z: L.home.z - 6 }, max: { x: L.home.x + 14, y: F + 2, z: L.home.z + 5 } };
    await truthLoaded(b.truth, 'fill', [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z, 'cobblestone']);
    await until(() => (b.built.mobility!.world.blockAt(box.max)?.name.endsWith('cobblestone') ? true : undefined), 5000, 'the block in the model');
    const from = b.said.length;
    const logFrom = b.logs.length;
    repairOn(b);
    const t0 = Date.now();
    await b.command(`!build clear ${box.min.x} ${box.min.y} ${box.min.z} ${box.max.x} ${box.max.y} ${box.max.z}`);
    const label = `clear ${box.min.x} ${box.min.y} ${box.min.z} ${box.max.x} ${box.max.y} ${box.max.z}`;
    const end = await until(() => b.said.slice(from).find((x) => x.startsWith('build ') && /: (done|stopped|cancelled|failed)/.test(x)), 1_500_000, 'the end line', 1000);
    await idle(b, 'the clear over');
    const s = (Date.now() - t0) / 1000;
    const logs = b.logs.slice(logFrom);
    const decision = logs.find((l) => l.includes('upkeep: the tools for'));
    const combined = b.said.slice(from).find((l) => l.startsWith('upkeep: combined'));
    let left = 0;
    for (let x = box.min.x; x <= box.max.x; x++) for (let y = box.min.y; y <= box.max.y; y++) for (let z = box.min.z; z <= box.max.z; z++) if (b.built.mobility!.world.blockAt({ x, y, z })?.name.endsWith('cobblestone')) left++;
    const tools = inv(b)
      .slots.slice(0, 36)
      .map((x, i) => (x?.name.includes('pickaxe') ? `${i}:${x.name}@${(x.name.startsWith('netherite') ? 2031 : 131) - (x.damage ?? 0)}` : undefined))
      .filter(Boolean);
    say(`pickaxe${BEFORE ? ' (before)' : ''}: ${end} (${s.toFixed(0)} s from the command); ${label}; tools after ${tools.join(' ')}; level ${self(b).level}; cobblestone left in the box ${left}`);
    say(`pickaxe: decision ${decision ?? '-'}`);
    say(`pickaxe: said ${b.said.slice(from).join(' || ')}`);
    expect(end).toMatch(/: done/); // (the cells the clear finds out of reach stay: `16 skipped (out of reach)`)
    if (BEFORE) expect(combined).toBeUndefined();
    else {
      expect(combined).toMatch(/^upkeep: combined two netherite pickaxes set aside \(184 \+ 198 -> 625\/2031, \d+ levels?\): the 432 cobblestone left to dig on this build go in about \d+ (s|min) less than the digs with stone pickaxe$/);
      expect(tools.some((x) => (x!).includes('netherite_pickaxe'))).toBe(true);
    }
  }, 1_800_000);
});
