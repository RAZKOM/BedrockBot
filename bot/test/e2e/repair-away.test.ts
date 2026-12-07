// e2e (tag @bds), Track K10 (decision 0121 addendum 2, docs/flight.md "Renewing an elytra at an anvil"): `!repair` from
// wherever the bot is, on a flat, peaceful server with the truth pack (CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER point
// craft-truth.ts at it; the track ran on bds-act: CRAFT_BDS_PORT=19158 CRAFT_BDS_CONTAINER=bds-act). REPAIR_AWAY=1 runs
// it (with BDS_E2E=1); REPAIR_AWAY_BEFORE=1 expects the old behaviour (run on the source before the track);
// REPAIR_AWAY_ONLY a regular expression of the cases; REPAIR_AWAY_OUT a file the summary lines are appended to.
//   away    a Mending Unbreaking III elytra at 54 uses, 4 phantom membranes in a shulker box in a barrel at home, an
//           anvil beside home, 30 levels; the bot 200 blocks from home (beyond the home chests' reach and the anvil's
//           search), `!repair elytra`: it goes home first, says so with the trip's price, and renews there
//   gone    at home, no membranes anywhere, an elytra remembered in a home chest that was taken out after the scan:
//           `!repair elytra` says the remembered one was not there and what to get
//   worn    the live case: the elytra in the home chest is there but worn (30 uses), the bot's at 54 does not cover a
//           trip of 200 blocks: the swap before the trip takes none, says why as it is, and the way back does not count
//           it as a spare again
//   mending Track K11 (decision 0121 addendum 3): at home, a Mending Unbreaking III elytra at 300 of 432 uses, 4 phantom
//           membranes carried, an anvil, 30 levels: `!repair elytra` says what mends it and changes nothing (the uses,
//           the membranes, the levels, the penalty); `!repair elytra anyway` renews it (2 membranes, 2 levels, the
//           penalty 0 -> 1) and the status lines say its renewals left
//   faranvil Track RF4: the anvil 27 blocks from home (flat), homeChestRadius 32, the world cache open as the CLI opens
//           it: at home and from 2 000 blocks out (home's columns unloaded) `!repair status` names it `by home`; from
//           600 blocks out, with 4 membranes carried and the elytra at 54, `!repair elytra` goes home for it and renews
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { elytraControlOf } from '../../src/chat/commands-elytra.ts';
import { supplyOf } from '../../src/skills/supply/supply.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { openWorldCache } from '../../src/world/cache/index.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const RUN = E2E && process.env.REPAIR_AWAY === '1';
const ONLY = process.env.REPAIR_AWAY_ONLY ? new RegExp(process.env.REPAIR_AWAY_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const BEFORE = process.env.REPAIR_AWAY_BEFORE === '1';
const OUT = process.env.REPAIR_AWAY_OUT;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** How far from home the bot is sent. */
const FAR = 200;
/** Track RF4: the far anvil's distance from home (flat; past 24, within a home chest radius of 32). */
const FAR_ANVIL = 27;

describe.skipIf(!RUN)('@bds repair from away (Track K10, K11)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const home = { x: area.x, y: F, z: area.z };
  const L = { home, barrel: { x: home.x - 3, y: F, z: home.z + 2 }, chest: { x: home.x + 3, y: F, z: home.z + 2 }, anvil: { x: home.x - 3, y: F, z: home.z - 2 } };
  const far = { x: home.x, y: F, z: home.z + FAR };
  const tag = BEFORE ? ' (before)' : '';
  const say = (l: string): void => {
    notes.push(l);
    console.log(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const inv = (b: CraftBot) => b.built.mobility!.world.inventory;
  const self = (b: CraftBot) => b.built.mobility!.world.self;
  const idle = (b: CraftBot, what: string, ms = 300_000): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), ms, what, 500);
  const elytraLeft = (b: CraftBot): number | undefined => elytraControlOf(b.task)?.d.source.state().current?.left;
  const fromHome = (b: CraftBot): number => {
    const p = b.task.position()!;
    return Math.hypot(p.x - (home.x + 0.5), p.z - (home.z + 0.5));
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Away', { home });
    bot = b;
    b.settings.set('autoUnload', false);
    b.settings.set('autoFood', false);
    b.settings.set('autoMend', false);
    b.settings.set('autoRepair', false); // (the chore would renew at home during a case's setup)
    b.settings.set('autoFly', true);
    b.settings.set('flyMin', 20);
    await teleport(b, centre(home));
    await clearArea(b.truth, { x: area.x, z: area.z }, 10, 6);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await teleport(bot, centre(home)).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      for (const p of [L.barrel, L.chest]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearArea(bot.truth, { x: area.x, z: area.z }, 10, 6).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[repair-away e2e${tag}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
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
  /** A fresh home at the area's centre: an empty barrel and chest, the anvil or none, the bot there with an empty inventory and `levels` levels. */
  const freshHome = async (b: CraftBot, o: { anvil: boolean; levels: number }): Promise<void> => {
    await teleport(b, centre(home));
    await clearArea(b.truth, { x: area.x, z: area.z }, 10, 6);
    for (const [p, kind] of [[L.barrel, 'barrel'], [L.chest, 'chest']] as const) {
      await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, kind]);
      await truthLoaded(b.truth, 'container', [p.x, p.y, p.z, 'clear']);
    }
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
  /** An iron chestplate worn and a Mending Unbreaking III elytra at `left` uses in slot 2 (64 rockets in slot 0 with `rockets`). */
  const flightKit = async (b: CraftBot, left: number, rockets = false): Promise<void> => {
    if (rockets) await b.truth.ok('setslot', [b.name, 0, 'firework_rocket', 64]);
    await b.truth.ok('equip', [b.name, 'Chest', 'iron_chestplate', 1]);
    await b.truth.ok('setslot', [b.name, 2, 'elytra', 1, 432 - left]);
    await until(() => (inv(b).slots[2]?.name === 'elytra' ? true : undefined), 5000, 'the elytra');
    await enchant(b, 2, 'mending', 1);
    await enchant(b, 2, 'unbreaking', 3);
    await until(() => (elytraLeft(b) === left ? true : undefined), 5000, `the elytra at ${left}`);
  };
  /** A shulker box holding `n` of `item` moved into the barrel by a hopper (the Script API cannot write a box item into a container). */
  const boxIntoBarrel = async (b: CraftBot, item: string, n: number): Promise<void> => {
    const B = L.barrel;
    await truthLoaded(b.truth, 'set', [B.x, B.y + 1, B.z, 'hopper']);
    // a glass shaft over the hopper: the destroyed box's item pops out sideways otherwise
    await truthLoaded(b.truth, 'fill', [B.x - 1, B.y + 2, B.z - 1, B.x + 1, B.y + 5, B.z + 1, 'glass']);
    await truthLoaded(b.truth, 'fill', [B.x, B.y + 2, B.z, B.x, B.y + 5, B.z, 'air']);
    await truthLoaded(b.truth, 'boxmix', [B.x, B.y + 4, B.z, item, n, 1]);
    await until(async () => ((await b.truth.box(B)).counts.undyed_shulker_box === 1 ? true : undefined), 20_000, 'the box in the barrel', 250);
    await truthLoaded(b.truth, 'fill', [B.x - 1, B.y + 1, B.z - 1, B.x + 1, B.y + 5, B.z + 1, 'air']);
  };
  /** The bot's home memory read again (it stands at home). */
  const scan = async (b: CraftBot): Promise<void> => {
    await b.home.logistics.scan(() => false, { force: true, retry: true });
  };
  /** A command and its final reply (the first line matching `end`), with the seconds it took. */
  const ask = async (b: CraftBot, cmd: string, end: (l: string) => boolean, ms = 400_000): Promise<{ s: number; said: string[]; last: string }> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const last = await b.reply(end, from, ms);
    await idle(b, cmd);
    return { s: (Date.now() - t0) / 1000, said: b.said.slice(from), last };
  };

  it.skipIf(!want('away'))('away: membranes boxed in a barrel at home, the anvil beside home, the bot 200 blocks out: renewed', async () => {
    const b = bot!;
    await freshHome(b, { anvil: true, levels: 30 });
    await boxIntoBarrel(b, 'phantom_membrane', 4);
    await flightKit(b, 54);
    await scan(b);
    const atHome = b.built.mobility!.world.find((bl) => bl.name.endsWith('anvil'), { origin: { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, radius: 24, max: 4 });
    say(`away${tag}: at home the bot's world has the anvils ${JSON.stringify(atHome)} (placed at ${JSON.stringify(L.anvil)})`);
    const known = supplyOf(b.task)?.available(['phantom_membrane']);
    say(`away${tag}: the storage index: ${JSON.stringify(known)}`);
    expect(known?.home).toBe(4);
    await teleport(b, centre(far));
    await b.built.mobility!.loop.waitTicks(40);
    const d0 = fromHome(b);
    // what the bot's world knows of home from here (the loaded columns, the world cache's marks)
    const w = b.built.mobility!.world;
    const seen = w.find((bl) => bl.name.endsWith('anvil'), { origin: { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, radius: 24, max: 4 });
    const server = await b.truth.block(L.anvil).catch((e: unknown) => ({ typeId: `(not read: ${String(e)})` }));
    say(`away${tag}: from ${d0.toFixed(0)} blocks: home's column loaded ${w.isLoaded(home.x >> 4, home.z >> 4)}, anvils known by home ${JSON.stringify(seen)}; the bot's world at the anvil ${w.blockAt(L.anvil)?.name}, under home ${w.blockAt({ ...home, y: home.y - 1 })?.name}; the server at the anvil ${server.typeId}; home ${JSON.stringify(b.task.home?.get())}`);
    const logFrom = b.logs.length;
    const r = await ask(b, '!repair elytra', (l) => l.startsWith('repair: ') && !l.startsWith('repair: going home first'));
    const left = elytraLeft(b);
    say(`away${tag}: ${d0.toFixed(0)} blocks from home: ${r.s.toFixed(1)} s; the elytra 54 -> ${left}; level ${self(b).level}; ${fromHome(b).toFixed(0)} blocks from home at the end; said ${r.said.filter((l) => l.includes('repair')).join(' || ')}`);
    for (const l of b.logs.slice(logFrom).filter((x) => /repair|walking home|home|withdraw|box|supply|chest|barrel|take/.test(x)).slice(0, 40)) say(`away${tag}: log ${l.slice(0, 400)}`);
    say(`away${tag}: carried after: ${inv(b).slots.slice(0, 36).filter((s) => !!s).map((s) => `${s.count} ${s.name}`).join(', ')}`);
    if (BEFORE) {
      expect(r.last).toMatch(/no phantom membrane/);
      expect(left).toBe(54);
    } else {
      expect(r.said[0]).toMatch(/^repair: going home first \(\d+ blocks, about \d+ s (walked|flown)[^)]*\) for 4 phantom membranes in the chests at home/);
      expect(r.last).toMatch(/^repair: elytra 54 -> 432\/432 with 4 phantom membranes/);
      expect(r.said.join(' | ')).toMatch(/went home first \(\d+ blocks in \d+ s\)/);
      expect(left).toBe(432);
      expect(supplyOf(b.task)?.available(['phantom_membrane']).home).toBe(0);
    }
  }, 900_000);

  it.skipIf(!want('gone'))('gone: an elytra remembered at home that was taken out: said, and what to get', async () => {
    const b = bot!;
    await freshHome(b, { anvil: true, levels: 30 });
    await truthLoaded(b.truth, 'chestput', [L.chest.x, L.chest.y, L.chest.z, 'elytra', 1, 1]);
    await flightKit(b, 54);
    await scan(b);
    const before = supplyOf(b.task)?.available(['elytra']).home;
    await truthLoaded(b.truth, 'container', [L.chest.x, L.chest.y, L.chest.z, 'clear']); // (taken out after the scan)
    const r = await ask(b, '!repair elytra', (l) => l.startsWith('repair: '), 120_000);
    const after = supplyOf(b.task)?.available(['elytra']).home;
    say(`gone${tag}: remembered ${before} at home: ${r.s.toFixed(1)} s; the memory then ${after}; said ${r.last}`);
    const r2 = await ask(b, '!repair elytra', (l) => l.startsWith('repair: '), 120_000);
    say(`gone${tag}: again: ${r2.s.toFixed(1)} s; said ${r2.last}`);
    expect(before).toBe(1);
    expect(after).toBe(0);
    if (BEFORE) {
      expect(r.last).not.toMatch(/remembered/);
    } else {
      expect(r.last).toMatch(/get more phantom membranes, or give me a second elytra; the elytra I remembered at home was not there$/);
      expect(r2.last).not.toMatch(/remembered/); // (the memory corrected: not looked for again)
    }
  }, 600_000);

  it.skipIf(!want('mending'))('mending: a Mending elytra above half is mended, not renewed; `anyway` renews it (Track K11)', async () => {
    const b = bot!;
    await freshHome(b, { anvil: true, levels: 30 });
    await b.truth.ok('setslot', [b.name, 4, 'phantom_membrane', 4]);
    await until(() => (inv(b).slots[4]?.name === 'phantom_membrane' ? true : undefined), 5000, 'the membranes');
    await flightKit(b, 300);
    const state = (): string => `elytra ${elytraLeft(b)}/432 penalty ${inv(b).slots[2]?.repairCost ?? 0}, ${inv(b).slots[4]?.count ?? 0} membranes, level ${self(b).level}`;
    const before = state();
    const r = await ask(b, '!repair elytra', (l) => l.startsWith('repair: '), 120_000);
    await b.built.mobility!.loop.waitTicks(20);
    const mid = state();
    say(`mending${tag}: ${before}; \`!repair elytra\` ${r.s.toFixed(1)} s: said ${r.said.filter((l) => l.startsWith('repair')).join(' || ')}; after: ${mid}`);
    if (BEFORE) {
      expect(r.last).toMatch(/^repair: elytra 300 -> 432\/432 with 2 phantom membranes/);
      return;
    }
    expect(r.said.join(' | ')).toMatch(/^repair: the elytra has Mending and 300\/432 uses: mend it rather than renew it \(a renewal now costs 2 levels and leaves 5;/);
    expect(r.said.join(' | ')).toMatch(/!mend elytra 20 mends it \(66 experience points, about 16 min at a furnace\).*!repair elytra anyway renews it now/);
    expect(mid).toBe('elytra 300/432 penalty 0, 4 membranes, level 30');
    const a = await ask(b, '!repair elytra anyway', (l) => l.startsWith('repair: '), 300_000);
    await b.built.mobility!.loop.waitTicks(20);
    const after = state();
    say(`mending${tag}: \`!repair elytra anyway\` ${a.s.toFixed(1)} s: said ${a.said.filter((l) => l.startsWith('repair')).join(' || ')}; after: ${after}`);
    expect(a.last).toMatch(/^repair: elytra 300 -> 432\/432 with 2 phantom membranes for 2 levels \(level 30 -> 28\); prior-work penalty 0 -> 1/);
    expect(after).toBe('elytra 432/432 penalty 1, 2 membranes, level 28');
    // the status lines say the renewals left now that it has a penalty
    const lines: string[] = [];
    for (const cmd of ['!elytra status', '!fly status', '!mend status', '!repair status']) {
      const from = b.said.length;
      await b.command(cmd);
      await b.reply((l) => /^(elytra|fly|mend|repair)[ :]/.test(l), from, 20_000);
      await sleep(500);
      lines.push(...b.said.slice(from));
    }
    say(`mending${tag}: status: ${lines.join(' || ')}`);
    expect(lines.join(' | ')).toMatch(/elytra 432\/432 \(Unbreaking III, covers about \d+ blocks, 5 renewals left\)/);
    expect(lines.join(' | ')).toMatch(/fly: elytra 432\/432 \(5 renewals left\)/);
    expect(lines.join(' | ')).toMatch(/repair: elytra 432\/432 \((Mending, Unbreaking III|Unbreaking III, Mending), penalty 1\) carried, 5 renewals left before too expensive/);
  }, 600_000);

  it.skipIf(!want('worn'))('worn: the elytra remembered at home is there but worn: the swap before a trip says why, and it is not counted again', async () => {
    const b = bot!;
    await freshHome(b, { anvil: false, levels: 30 });
    // the worn one into the chest by the bot itself (truth cannot put a damaged item into a container)
    await b.truth.ok('setslot', [b.name, 5, 'elytra', 1, 432 - 30]);
    await until(() => (inv(b).slots[5]?.name === 'elytra' ? true : undefined), 5000, 'the worn elytra');
    const mob = b.built.mobility!;
    await teleport(b, centre({ x: L.chest.x - 1, y: F, z: L.chest.z - 1 })); // (beside it: the open does not walk)
    const o = await mob.skills.open(L.chest);
    if (!o.ok) throw new Error(`opening the chest: ${o.reason}`);
    const dep = await mob.skills.chest!.depositSlots(o.view, [{ slot: 5, count: 1 }]);
    await mob.skills.closeContainer(o.view);
    if (dep.total !== 1) throw new Error(`storing the worn elytra: ${dep.reason}`);
    await teleport(b, centre(home));
    await flightKit(b, 54, true);
    await scan(b);
    expect(supplyOf(b.task)?.available(['elytra']).home).toBe(1);
    /** One trip: the command, until by the goal with nothing running (or a failure line); the seconds. */
    const trip = async (goal: Vec3): Promise<number> => {
      const t0 = Date.now();
      const from = b.said.length;
      await b.command(`!goto ${goal.x} ${goal.y} ${goal.z}`);
      const off = (): number => {
        const p = b.task.position();
        return p ? Math.hypot(p.x - goal.x, p.z - goal.z) : Infinity;
      };
      await until(() => ((off() < 8 && b.processes.userProcesses().length === 0) || b.said.slice(from).some((l) => /^(home|goto): /.test(l)) ? true : undefined), 400_000, `the trip (said ${b.said.slice(from).join(' | ')})`, 250);
      await idle(b, 'the trip');
      return (Date.now() - t0) / 1000;
    };
    const logFrom = b.logs.length;
    const out = { s: await trip(far) };
    const outLogs = b.logs.slice(logFrom);
    const back0 = b.logs.length;
    await trip(home);
    const backLogs = b.logs.slice(back0);
    const pass = outLogs.filter((l) => l.includes('chests at home gave none'));
    const counted = backLogs.filter((l) => /\b1 (at home|in the chests at home)/.test(l));
    say(`worn${tag}: the trip out ${out.s.toFixed(1)} s; the swap: ${pass.slice(0, 2).map((l) => l.replace(/^\S+ \w+ /, '')).join(' || ')}`);
    say(`worn${tag}: the trip back: lines counting the worn one as a spare: ${counted.length}${counted[0] ? ` (${counted[0].replace(/^\S+ \w+ /, '').slice(0, 240)})` : ''}`);
    expect(pass.length).toBeGreaterThan(0);
    if (BEFORE) {
      expect(pass.some((l) => l.includes('fewer there than remembered'))).toBe(true);
    } else {
      expect(pass.some((l) => l.includes('the 1 there: 30/432, none better than the one at hand for it'))).toBe(true);
      expect(pass.some((l) => l.includes('fewer there than remembered'))).toBe(false);
      expect(counted).toHaveLength(0);
    }
  }, 1_200_000);

  it.skipIf(!want('faranvil'))('faranvil: the anvil 27 blocks from home, homeChestRadius 32, the bot 2 000 blocks out: known by home, and the repair goes home to it (Track RF4)', async () => {
    const b = bot!;
    // the world cache, as the CLI opens it (index.ts): the anvils of columns no longer loaded are its marks
    const cache = openWorldCache(b.built.mobility!.world, { root: mkdtempSync(join(tmpdir(), 'rf4-cache-')), server: 'rf4-faranvil' });
    const anvil = { x: home.x + FAR_ANVIL, y: F, z: home.z };
    try {
      b.settings.set('homeChestRadius', 32);
      await freshHome(b, { anvil: false, levels: 30 });
      await truthLoaded(b.truth, 'set', [anvil.x, anvil.y, anvil.z, 'anvil']);
      await until(() => (b.built.mobility!.world.blockAt(anvil)?.name.endsWith('anvil') ? true : undefined), 5000, 'the far anvil in the model');
      await flightKit(b, 54);
      await b.truth.ok('setslot', [b.name, 3, 'phantom_membrane', 4]);
      await until(() => (inv(b).slots[3]?.name === 'phantom_membrane' ? true : undefined), 5000, 'the membranes');
      const w = b.built.mobility!.world;
      const statusAt = async (where: string): Promise<string> => {
        const r = await ask(b, '!repair status', (l) => l.startsWith('repair: '), 30_000);
        const line = r.said.filter((l) => !l.startsWith('!')).join(' | ');
        say(`faranvil${tag}: ${where}: home's column loaded ${w.isLoaded(home.x >> 4, home.z >> 4)}, the anvil's ${w.isLoaded(anvil.x >> 4, anvil.z >> 4)}; ${line}`);
        return line;
      };
      const near = await statusAt(`at home (${fromHome(b).toFixed(0)} blocks)`);
      // 2 000 blocks out: home's columns are unloaded
      await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 2000.5 });
      await until(() => (!w.isLoaded(anvil.x >> 4, anvil.z >> 4) ? true : undefined), 60_000, 'the anvil column unloaded', 500);
      const farLine = await statusAt(`${fromHome(b).toFixed(0)} blocks out`);
      if (BEFORE) {
        expect(farLine).toMatch(/no anvil within 24 blocks of me or of home/);
        return;
      }
      expect(near).toMatch(new RegExp(`anvil at ${anvil.x} ${anvil.y} ${anvil.z}`));
      expect(farLine).toMatch(new RegExp(`anvil at ${anvil.x} ${anvil.y} ${anvil.z} by home \\(\\d+ blocks away: !repair goes home first\\)`));
      // nearer (600 blocks: still past the loaded columns), the repair goes home and renews at that anvil
      await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 600.5 });
      await until(() => (!w.isLoaded(anvil.x >> 4, anvil.z >> 4) ? true : undefined), 60_000, 'the anvil column unloaded', 500);
      const r = await ask(b, '!repair elytra', (l) => l.startsWith('repair: ') && !l.startsWith('repair: going home first'), 600_000);
      say(`faranvil${tag}: !repair elytra from 600 blocks: ${r.s.toFixed(1)} s; the elytra 54 -> ${elytraLeft(b)}; said ${r.said.filter((l) => l.includes('repair')).join(' || ')}`);
      expect(r.said.join(' | ')).toMatch(new RegExp(`repair: going home first \\(\\d+ blocks, about \\d+ s (walked|flown)[^)]*\\) for the anvil at ${anvil.x} ${anvil.y} ${anvil.z} by home`));
      expect(r.last).toMatch(/^repair: elytra 54 -> 432\/432 with 4 phantom membranes/);
      expect(elytraLeft(b)).toBe(432);
    } finally {
      cache.close();
      b.settings.set('homeChestRadius', 16);
      await teleport(b, centre(home)).catch(() => undefined);
      await truthLoaded(b.truth, 'set', [anvil.x, anvil.y, anvil.z, 'air']).catch(() => undefined);
    }
  }, 1_200_000);
});
