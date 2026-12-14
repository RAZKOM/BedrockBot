// e2e (tag @bds), decision 0121 addendum 6 (docs/flight.md "A worn spare renewed"): a worn spare elytra and the game's
// ways to renew one, on bds-home (flat, peaceful, truth pack). One afk-task bot in its own random area, home at the
// area's centre, chest S 3 east of home, an anvil 3 west of home:
//   grid    two worn plain elytras put in the 2 x 2 crafting grid with the grid repair (the multi recipe the bow join
//           uses): what Bedrock does with them (refused, or one elytra with both uses and a bonus); one with
//           Unbreaking III and a prior-work penalty of 1 joined with a plain one: what is left of the enchantment and of
//           the penalty (read back with a resync)
//   status  RC21's `!elytra status`: the owner's Mending elytra at 432/432 and a plain spare at 58/432 stored in S by the
//           bot (a chest read keeps their wear), the first on a trip's park note (as RF19's park writes it), the bot far
//           from home: the line before and after (base: `worn spares: 2 at home (out of reach)`)
//   spare   a plain spare at 58/432 and 8 phantom membranes in S, level 30, the bot idle at home, `repairSpares` on: the
//           spare taken out, renewed at the anvil, put back; the line said, the time, the levels, what S holds after
//   join    two plain spares at 58 and 40/432 in S, no membranes: joined in the crafting grid and put back
//   penned  (Track RP1) the `spare` case with three drowned penned in water under the floor (no way to the bot) and a
//           husk 9 off with a way, held by slowness, the guard off, easy for the case: no pass while the husk is there;
//           the husk moved far off, the pass renews the spare (base: the drowned within 16 hold it off for good)
//   swap    (Track CT1) `penned`'s ground with the elytra swap chore (`autoElytra`): the elytra at hand at 58/432 in the
//           kit's slot and a 432/432 spare loose: no swap while the husk is there (`not now: ...`); the husk moved far
//           off, the spare goes where the kit takes it (base: the drowned within 16 hold it off for good)
//   far     (Track RF23) the `spare` case with the bot 40 blocks from home (out of the home area: `!repair status` says
//           `not here: ...`), then 19 off (past the old 16 of the home point, in the home area): the pass starts there
//           (base: nothing, as RC23's bot idle 16.6 off home by the chest the unload ended at)
// EL1_CASES=<a,b>: run only those cases; EL1_BASE=1 runs them on the base source and only notes what happened (no
// assertions); EL1_OUT=<file> appends each note to that file. Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER
// (home-truth.ts), HOME_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { craftControlOf } from '../../src/chat/commands-craft.ts';
import { elytraControlOf } from '../../src/chat/commands-elytra.ts';
import { repairControlOf } from '../../src/chat/commands-repair.ts';
import type { OwedLedger } from '../../src/tasks/process/nether-owed.ts';
import { combinedDamage } from '../../src/skills/survival/tools.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BASE = process.env.EL1_BASE === '1';
const CASES = new Set((process.env.EL1_CASES ?? '').split(',').filter((s) => s !== ''));
const want = (c: string): boolean => CASES.size === 0 || CASES.has(c);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const UNBREAKING = 17;

describe.skipIf(!E2E)('@bds home: a worn spare elytra renewed (decision 0121 addendum 6)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, s: { x: c.x + 3, y: F, z: c.z }, anvil: { x: c.x - 3, y: F, z: c.z } };
  const note = (m: string): void => {
    notes.push(m);
    console.log(m);
    if (process.env.EL1_OUT) appendFileSync(process.env.EL1_OUT, `${new Date().toISOString()} ${BASE ? 'base' : 'new'} ${m}\n`);
  };
  const check = (f: () => void): void => {
    if (!BASE) f();
  };
  const setting = (b: HomeBot, k: string, v: string): string => {
    try {
      b.settings.set(k as Parameters<typeof b.settings.set>[0], v);
      return `${k} ${v}`;
    } catch (e) {
      return `${k}: ${e instanceof Error ? e.message : String(e)}`;
    }
  };

  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const self = (b: HomeBot) => b.built.mobility!.world.self;
  const elytras = (b: HomeBot): { slot: number; s: ItemStack }[] => inv(b).slots.slice(0, 36).flatMap((s, slot) => (s?.name === 'elytra' ? [{ slot, s }] : []));
  const words = (s: ItemStack): string => `${432 - (s.damage ?? 0)}/432${(s.enchants ?? []).length ? ` (${(s.enchants ?? []).map((e) => `${e.id}:${e.lvl}`).join('+')})` : ''}${s.repairCost ? ` rc ${s.repairCost}` : ''}`;
  const durability = (b: HomeBot) => b.truth.ok<{ slots: { slot: number; typeId: string; amount: number; damage: number }[]; equipment: Record<string, { typeId: string; damage: number | null } | undefined> }>('durability', [b.name]);

  /** An empty inventory and these elytras (slot, damage), the hand on the empty slot 8. */
  async function elytraKit(b: HomeBot, list: readonly [number, number][], extra: readonly [number, string, number][] = []): Promise<void> {
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv(b).slots.slice(0, 36).every((s) => !s) ? true : undefined), 10_000, 'an empty inventory');
    for (const [slot, damage] of list) await b.truth.ok('setslot', [b.name, slot, 'elytra', 1, damage]);
    for (const [slot, name, n] of extra) await b.truth.ok('setslot', [b.name, slot, name, n]);
    b.task.pve!.hotbar.select(8);
    await until(() => (list.every(([slot, damage]) => inv(b).slots[slot]?.name === 'elytra' && (inv(b).slots[slot]?.damage ?? 0) === damage) ? true : undefined), 5000, 'the elytras in the model');
  }

  /** Enchant the item in hotbar slot `s` (selected for the console's /enchant on the held item). */
  async function enchant(b: HomeBot, s: number, ench: string, lvl: number): Promise<void> {
    const n = (inv(b).slots[s]?.enchants ?? []).length;
    b.task.pve!.hotbar.select(s);
    await b.built.mobility!.loop.waitTicks(4);
    await homeCmd('enchant', b.name, ench, String(lvl));
    await until(() => ((inv(b).slots[s]?.enchants ?? []).length > n ? true : undefined), 5000, `${ench} on slot ${s}`);
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(6);
  }

  /** The whole inventory asked of the server again (the items' NBT: the prior-work tag, the enchantments). */
  async function resync(b: HomeBot): Promise<void> {
    const i = inv(b);
    const gen = i.contentGeneration;
    i.requestResync('the e2e reads the NBT');
    await until(() => (i.contentGeneration > gen ? true : undefined), 5000, 'the resync');
    await b.built.mobility!.loop.waitTicks(4);
  }

  /** Exactly `levels` levels. */
  async function levels(b: HomeBot, n: number): Promise<void> {
    await homeCmd('xp', '-30000L', b.name);
    await sleep(300);
    if (n > 0) await homeCmd('xp', `${n}L`, b.name);
    await until(() => ((self(b).level ?? -1) === n ? true : undefined), 5000, `level ${n}`);
  }

  /** The elytra made in slot 0 (damage, enchantments) put into chest S by the bot itself (a plain deposit, no read). */
  async function storeElytra(b: HomeBot, damage: number, ench: readonly [string, number][] = []): Promise<void> {
    await b.truth.ok('setslot', [b.name, 0, 'elytra', 1, damage]);
    await until(() => (inv(b).slots[0]?.name === 'elytra' ? true : undefined), 5000, 'the elytra in slot 0');
    for (const [e, l] of ench) await enchant(b, 0, e, l);
    await teleport(b, centre({ x: L.s.x, y: F, z: L.s.z + 2 }));
    const mob = b.built.mobility!;
    const o = await mob.skills.open(L.s);
    if (!o.ok) throw new Error(`opening S: ${o.reason}`);
    const dep = await mob.skills.chest!.depositSlots(o.view, [{ slot: 0, count: 1 }]);
    await mob.skills.closeContainer(o.view);
    if (dep.total < 1) throw new Error(`storing the elytra: ${dep.reason}`);
    await until(() => (inv(b).slots[0] ? undefined : true), 5000, 'the elytra stored');
  }

  /** The elytras in S as the server sends them in the chest's window (uses, enchantments, prior-work tag). */
  async function chestElytras(b: HomeBot): Promise<string> {
    const mob = b.built.mobility!;
    let o = await mob.skills.open(L.s);
    // (Track RP1: one try more after a failed open, the bot's own work at the chest maybe not over)
    for (let i = 0; i < 2 && !o.ok; i++) {
      await sleep(1500);
      o = await mob.skills.open(L.s);
    }
    if (!o.ok) return `not opened: ${o.reason}`;
    const list = o.view.slots.flatMap((st) => (st?.name === 'elytra' ? [words(st)] : []));
    await mob.skills.closeContainer(o.view);
    return list.length ? list.join(', ') : 'none';
  }

  /** S emptied, the inventory emptied; then these elytras stored in S and the chests read (`!chests scan`). */
  async function stockS(b: HomeBot, list: readonly [number, readonly [string, number][]][], membranes = 0): Promise<void> {
    await truthLoaded(b.truth, 'container', [L.s.x, L.s.y, L.s.z, 'clear']);
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv(b).slots.slice(0, 36).every((x) => !x) ? true : undefined), 10_000, 'an empty inventory');
    for (const [damage, ench] of list) await storeElytra(b, damage, ench);
    if (membranes > 0) await b.truth.chestPut(L.s, 'phantom_membrane', membranes, 1);
    await teleport(b, centre(L.home));
    const from = b.said.length;
    await b.command('!chests scan');
    await b.reply((x) => /^chests: \d+ within /.test(x), from, 120_000);
    await teleport(b, centre(L.home));
    await sleep(500);
  }

  const recordOfS = (b: HomeBot): string => {
    const r = b.home.logistics.records().find((x) => x.x === L.s.x && x.y === L.s.y && x.z === L.s.z);
    return r ? `${JSON.stringify(r.contents)}, wear ${'elytra' in r ? JSON.stringify((r as { elytra?: unknown }).elytra) : 'not kept'}` : 'no record';
  };
  const ledgerOf = (b: HomeBot): OwedLedger | undefined => (b.processes.find('parked-return')[0] as unknown as { d?: { ledger?: OwedLedger } } | undefined)?.d?.ledger;

  /** The chore's spare pass done (its log line), or undefined after `ms`. */
  async function sparePass(b: HomeBot, from: number, ms: number): Promise<string | undefined> {
    try {
      return await until(() => b.logs.slice(from).find((l) => l.includes(' repair chore: spares: ')), ms, 'the spare pass', 250);
    } catch {
      return undefined;
    }
  }

  /** A command and its replies starting with `prefix`, joined. */
  async function ask(b: HomeBot, text: string, prefix: string, timeoutMs = 45_000): Promise<string> {
    const from = b.said.length;
    await b.command(text);
    await b.reply((s) => s.startsWith(prefix), from, timeoutMs);
    await sleep(1500);
    return b.said.slice(from).filter((s) => s.startsWith(prefix)).join(' | ');
  }

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Elytra');
    bot = b;
    for (const k of ['autoUnload', 'autoFood', 'autoRepair', 'autoElytra', 'autoMend']) {
      try {
        b.settings.set(k as Parameters<typeof b.settings.set>[0], 'off');
      } catch {
        // (a setting the source does not have)
      }
    }
    await teleport(b, centre(L.home));
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 3, c.z - 16, c.x + 16, F - 2, c.z + 16, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 1, c.z - 16, c.x + 16, F - 1, c.z + 16, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']);
    await truthLoaded(b.truth, 'set', [L.s.x, L.s.y, L.s.z, 'chest']);
    await truthLoaded(b.truth, 'set', [L.anvil.x, L.anvil.y, L.anvil.z, 'anvil']);
    await until(() => (b.built.mobility!.world.blockAt(L.anvil)?.name === 'anvil' ? true : undefined), 5000, 'the anvil in the model');
    b.task.home!.set(L.home);
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [L.s.x, L.s.y, L.s.z, 'clear']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.truth.clearAround(centre(L.home), 32).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-elytra-renew e2e]${BASE ? ' BASE' : ''} area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it.runIf(want('grid'))('grid: two worn elytras in the crafting grid (the bow join): what Bedrock does with them', async () => {
    const b = bot!;
    const craft = craftControlOf(b.task);
    expect(craft).toBeDefined();
    const id = craft!.recipes.repairId();
    note(`grid: the grid repair recipe ${id === undefined ? 'not sent' : `sent (network id ${id})`}`);
    expect(id).toBeTypeOf('number');
    // two plain worn elytras: 58 and 40 uses left
    await elytraKit(b, [
      [0, 374],
      [1, 392],
    ]);
    const t0 = Date.now();
    const r = await craft!.crafter.combine(0, 1, id);
    const ms = Date.now() - t0;
    await sleep(500);
    const d = (await durability(b)).slots.filter((s) => s.typeId === 'minecraft:elytra');
    await resync(b);
    note(`grid plain 58 + 40: ${JSON.stringify(r)} in ${ms} ms; the server holds ${d.length} elytra (${d.map((s) => `${432 - s.damage}/432`).join(', ')}); the model ${elytras(b).map((e) => words(e.s)).join(', ')}; predicted ${432 - combinedDamage('elytra', 374, 392)}/432`);
    // Unbreaking III with a prior-work penalty of 1 (one membrane at the anvil first) joined with a plain one
    await elytraKit(b, [[0, 300]], [[2, 'phantom_membrane', 1]]);
    await enchant(b, 0, 'unbreaking', 3);
    await levels(b, 10);
    await teleport(b, centre({ x: L.anvil.x + 2, y: F, z: L.anvil.z }));
    const rep = await ask(b, '!repair membranes', 'repair');
    await resync(b);
    const before = elytras(b).map((e) => words(e.s)).join(', ');
    note(`grid: the first one renewed at the anvil: ${rep}; the model ${before}`);
    await b.truth.ok('setslot', [b.name, 1, 'elytra', 1, 392]);
    await until(() => (elytras(b).length === 2 ? true : undefined), 5000, 'the second elytra');
    const a = elytras(b).find((e) => (e.s.enchants ?? []).some((x) => x.id === UNBREAKING))?.slot ?? 0;
    const other = elytras(b).find((e) => e.slot !== a)!.slot;
    const r2 = await craft!.crafter.combine(a, other, id);
    await sleep(500);
    const d2 = (await durability(b)).slots.filter((s) => s.typeId === 'minecraft:elytra');
    await resync(b);
    note(`grid Unbreaking III rc 1 (${before}) + plain 40: ${JSON.stringify(r2)}; the server holds ${d2.length} elytra (${d2.map((s) => `${432 - s.damage}/432`).join(', ')}); the model after a resync ${elytras(b).map((e) => words(e.s)).join(', ')}`);
    await teleport(b, centre(L.home));
  }, 300_000);

  it.runIf(want('status'))('status: a parked 432/432 and a spare at 58 are no `worn spares` (RC21)', async () => {
    const b = bot!;
    for (const k of ['repairSpares', 'autoRepair']) setting(b, k, 'off');
    await stockS(b, [
      [0, [
        ['mending', 1],
        ['unbreaking', 3],
      ]],
      [374, []],
    ]);
    note(`status: S as the chest memory has it: ${recordOfS(b)}`);
    const ledger = ledgerOf(b);
    note(`status: the park note ${ledger ? 'there' : 'missing (no parked-return)'}`);
    // far from home (the chests out of reach), the owner's elytra on the park note as a trip leaves it
    await teleport(b, centre({ x: c.x + 80, y: F, z: c.z }));
    const id = { name: 'elytra', damage: 0, enchants: [{ id: 26, lvl: 1 }, { id: UNBREAKING, lvl: 3 }] };
    ledger?.add([id]);
    const away = await ask(b, '!elytra status', 'no elytra', 20_000).catch((e: unknown) => `no reply (${String(e)})`);
    note(`status: far from home: ${away}`);
    ledger?.settle([id]);
    await teleport(b, centre(L.home));
    const home = await ask(b, '!elytra status', 'no elytra', 20_000).catch((e: unknown) => `no reply (${String(e)})`);
    note(`status: at home (nothing on the note): ${home}`);
    check(() => {
      expect(away).toMatch(/no spare \(carried, in the boxes or at home in reach\); 58 at home \(out of reach\); left at home by a trip: 432\/432 \(taken back when I am home\)/);
      expect(away).not.toMatch(/worn spares/);
      expect(home).toMatch(/spares: (432 at home, 58 at home|58 at home, 432 at home)/);
    });
  }, 300_000);

  it.runIf(want('spare'))('spare: a plain spare at 58/432 in a chest at home renewed with membranes at the anvil and put back', async () => {
    const b = bot!;
    setting(b, 'repairSpares', 'off');
    await stockS(b, [[374, []]], 8);
    await levels(b, 30);
    const before = { chest: await chestElytras(b), memory: recordOfS(b), level: self(b).level, membranes: await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [L.s.x, L.s.y, L.s.z]) };
    await teleport(b, centre(L.home));
    const status0 = await ask(b, '!elytra status', 'no elytra', 20_000).catch(() => 'no reply');
    note(`spare before: S ${before.chest}, ${before.membranes.counts?.['minecraft:phantom_membrane'] ?? 0} membranes; memory ${before.memory}; level ${before.level}; ${status0}`);
    const from = b.logs.length;
    const saidFrom = b.said.length;
    const t0 = Date.now();
    note(`spare: ${setting(b, 'repairSpares', 'on')}`);
    const done = await sparePass(b, from, BASE ? 60_000 : 150_000);
    const s = (Date.now() - t0) / 1000;
    await sleep(1500);
    await teleport(b, centre(L.home));
    const after = { chest: await chestElytras(b), memory: recordOfS(b), level: self(b).level, membranes: await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [L.s.x, L.s.y, L.s.z]) };
    const status1 = await ask(b, '!elytra status', 'no elytra', 20_000).catch(() => 'no reply');
    const chore = b.logs.slice(from).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
    note(`spare after ${done ? `${s.toFixed(1)} s` : `nothing in ${s.toFixed(0)} s`}: S ${after.chest}, ${after.membranes.counts?.['minecraft:phantom_membrane'] ?? 0} membranes; memory ${after.memory}; level ${after.level}; ${status1}`);
    note(`spare: the chore's lines: ${chore.join(' | ') || 'none'}; said: ${b.said.slice(saidFrom).join(' | ') || 'nothing'}`);
    setting(b, 'repairSpares', 'off');
    check(() => {
      expect(done).toMatch(/renewed a spare elytra: 58 -> 432\/432 with 4 phantom membranes for 4 levels \(5 renewals left\); back in the chests at home/);
      expect(after.chest).toBe('432/432 rc 1');
      expect(after.level).toBe(26);
      expect(after.membranes.counts?.['minecraft:phantom_membrane']).toBe(4);
    });
  }, 300_000);

  it.runIf(want('far'))('far: the spare pass starts 19 off home (the home area); 40 off it says why it does not', async () => {
    const b = bot!;
    setting(b, 'repairSpares', 'off');
    await stockS(b, [[374, []]], 8);
    await levels(b, 30);
    // 40 off: out of the home area, the spare due
    await teleport(b, centre({ x: L.home.x, y: F, z: L.home.z - 40 }));
    const from0 = b.logs.length;
    note(`far: ${setting(b, 'repairSpares', 'on')} 40 off home`);
    await sleep(5000);
    const status40 = await ask(b, '!repair status', 'repair:', 20_000).catch(() => 'no reply');
    const lines40 = b.logs.slice(from0).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
    note(`far: 40 off for 5 s: ${status40}; the chore's lines ${lines40.join(' | ') || 'none'}`);
    // 19 off: in the home point's reach (16 + 8), out of the old 16
    const from = b.logs.length;
    const t0 = Date.now(); // (from the /tp: the teleport's own settle, 1 s and more, counts)
    await teleport(b, centre({ x: L.home.x, y: F, z: L.home.z - 19 }));
    const started = await until(() => b.logs.slice(from).find((l) => l.includes(' repair chore: a worn spare')), BASE ? 60_000 : 30_000, 'the pass started', 250).catch(() => undefined);
    const startS = (Date.now() - t0) / 1000;
    const done = started ? await sparePass(b, from, 150_000) : undefined;
    const s = (Date.now() - t0) / 1000;
    const status19 = started ? '' : await ask(b, '!repair status', 'repair:', 20_000).catch(() => 'no reply');
    await sleep(1500);
    await teleport(b, centre(L.home));
    const after = { chest: await chestElytras(b), level: self(b).level };
    const lines = b.logs.slice(from).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
    note(`far: 19 off: the pass ${started ? `started in ${startS.toFixed(1)} s` : `did not start in ${startS.toFixed(0)} s (${status19})`}, ${done ? `done in ${s.toFixed(1)} s` : 'not done'}; S ${after.chest}; level ${after.level}; the chore's lines ${lines.join(' | ') || 'none'}`);
    setting(b, 'repairSpares', 'off');
    check(() => {
      expect(status40).toContain('(not here: 40 blocks from home, out of the home area)');
      expect(lines40).toEqual(['repair chore: not here: 40 blocks from home, out of the home area']);
      expect(started).toBeDefined();
      expect(done).toMatch(/renewed a spare elytra: 58 -> 432\/432 with 4 phantom membranes for 4 levels \(5 renewals left\); back in the chests at home/);
      expect(after.chest).toBe('432/432 rc 1');
    });
  }, 300_000);

  it.runIf(want('join'))('join: two plain spares at 58 and 40/432 and no membranes: joined in the crafting grid, put back', async () => {
    const b = bot!;
    setting(b, 'repairSpares', 'off');
    await stockS(b, [
      [374, []],
      [392, []],
    ]);
    await levels(b, 30);
    const before = await chestElytras(b);
    note(`join before: S ${before}; memory ${recordOfS(b)}; level ${self(b).level}`);
    const from = b.logs.length;
    const t0 = Date.now();
    note(`join: ${setting(b, 'repairSpares', 'on')}`);
    const done = await sparePass(b, from, BASE ? 60_000 : 150_000);
    const s = (Date.now() - t0) / 1000;
    await sleep(1500);
    await teleport(b, centre(L.home));
    const after = await chestElytras(b);
    const chore = b.logs.slice(from).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
    note(`join after ${done ? `${s.toFixed(1)} s` : `nothing in ${s.toFixed(0)} s`}: S ${after}; memory ${recordOfS(b)}; level ${self(b).level}; the chore's lines: ${chore.join(' | ') || 'none'}`);
    setting(b, 'repairSpares', 'off');
    check(() => {
      expect(done).toMatch(/joined two worn spare elytras \(40 and 58\/432\) in the crafting grid: one at 119\/432, no levels; back in the chests at home/);
      expect(after).toBe('119/432');
      expect(self(b).level).toBe(30);
    });
  }, 300_000);

  /**
   * Track RP1's `penned` ground (Track CT1: shared with `swap`): easy for the case, the guard off, three drowned penned
   * in a 3 x 3 pool 2 deep under the floor south of home (stone round it, the grass floor over it), a husk 9 blocks north
   * on open ground held by slowness (a hostile with a way to the bot); the bot at home. Put back after `body`.
   */
  async function penned(b: HomeBot, body: (p: { huskId: string; mobsNear: () => string; away: () => Promise<void> }) => Promise<void>): Promise<void> {
    const pve = b.task.pve!;
    const guardWas = pve.guard.on;
    const pool = { x0: c.x - 1, z0: c.z + 2, x1: c.x + 1, z1: c.z + 4 };
    const husk = { x: c.x + 0.5, y: F, z: c.z - 8.5 };
    const mobsNear = (): string => {
      const me = b.task.position()!;
      const out: string[] = [];
      for (const e of b.built.mobility!.world.entities.values()) {
        if (!/drowned|husk/.test(e.type)) continue;
        out.push(`${e.type.replace(/^minecraft:/, '')} ${Math.hypot(e.pos.x - me.x, e.pos.y - me.y, e.pos.z - me.z).toFixed(1)}`);
      }
      return out.join(', ') || 'none';
    };
    try {
      await homeCmd('difficulty', 'easy');
      pve.setGuard({ on: false });
      await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 2, pool.z1, 'water']);
      await sleep(800);
      for (let i = 0; i < 3; i++) await b.truth.summon('drowned', { x: pool.x0 + i + 0.5, y: F - 3, z: c.z + 3.5 });
      const h = await b.truth.summon('husk', husk);
      await b.truth.effect(h.entityId, 'slowness', 600, 10);
      await teleport(b, centre(L.home));
      await until(() => ((mobsNear().match(/drowned|husk/g) ?? []).length >= 4 ? true : undefined), 10_000, 'the mobs in the model');
      // (the husk far off: the drowned with no way stay)
      const away = async (): Promise<void> => {
        await b.truth.moveMob(h.entityId, { x: c.x + 0.5, y: F, z: c.z + 110.5 });
      };
      await body({ huskId: h.entityId, mobsNear, away });
    } finally {
      await b.truth.cleanup().catch(() => undefined);
      await truthLoaded(b.truth, 'fill', [pool.x0, F - 3, pool.z0, pool.x1, F - 2, pool.z1, 'stone']).catch(() => undefined);
      await homeCmd('difficulty', 'peaceful').catch(() => undefined);
      pve.setGuard({ on: guardWas });
    }
  }

  // Track RP1 (RC22 F1): the Realm's home had drowned in water under its floor, 3 to 6 blocks below the bot, with no way
  // out; the chore counted any hostile within 16 and the spare pass never started (or was cut short of the chest). Here:
  // the `spare` case's chest and anvil, easy for the case, three drowned penned in a 3 x 3 pool 2 deep under the floor
  // south of home (stone round it, the grass floor over it), and a husk 9 blocks north on open ground, held in place by
  // slowness, the guard off: a hostile with a way to the bot. With the husk there the pass must not start; the husk moved
  // far off, the drowned still there: the pass renews the spare (base: never).
  it.runIf(want('penned'))('penned: drowned penned under the floor do not hold the spare pass off; a husk with a way does', async () => {
    const b = bot!;
    setting(b, 'repairSpares', 'off');
    await stockS(b, [[374, []]], 8);
    await levels(b, 30);
    try {
      await penned(b, async ({ mobsNear, away }) => {
        note(`penned: the bot at home, mobs ${mobsNear()}; S ${await chestElytras(b)}; level ${self(b).level}`);
        await teleport(b, centre(L.home));
        const from = b.logs.length;
        // (a back-off a case before left, e.g. `no phantom membranes` after the join, is not this case's)
        const chore = repairControlOf(b.task)?.chore;
        if (chore) chore.nextTry = -Infinity;
        note(`penned: ${setting(b, 'repairSpares', 'on')}`);
        // the husk with a way: no pass
        await sleep(40_000);
        const held = b.logs.slice(from).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
        const status = await ask(b, '!repair status', 'repair', 20_000).catch(() => 'no reply');
        note(`penned: 40 s with the husk 9 off (a way) and the drowned under the floor: the chore's lines ${held.join(' | ') || 'none'}; ${status}; mobs ${mobsNear()}`);
        // the husk gone: only the drowned with no way
        await away();
        const t0 = Date.now();
        const from2 = b.logs.length;
        const started = await until(() => b.logs.slice(from2).find((l) => l.includes(' repair chore: a worn spare')), BASE ? 60_000 : 30_000, 'the pass started', 250).catch(() => undefined);
        const startS = (Date.now() - t0) / 1000;
        const done = await sparePass(b, from2, BASE ? 5_000 : 150_000);
        const s = (Date.now() - t0) / 1000;
        await sleep(1500);
        const lines = b.logs.slice(from2).filter((l) => l.includes(' repair chore: ')).map((l) => l.replace(/^\S+ info /, ''));
        await teleport(b, centre(L.home));
        const after = { chest: await chestElytras(b), level: self(b).level, membranes: await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [L.s.x, L.s.y, L.s.z]) };
        note(`penned: the husk moved off; the pass ${started ? `started in ${startS.toFixed(1)} s` : 'did not start'}, ${done ? `done in ${s.toFixed(1)} s` : `not done in ${s.toFixed(0)} s`}; S ${after.chest}, ${after.membranes.counts?.['minecraft:phantom_membrane'] ?? 0} membranes; level ${after.level}; mobs ${mobsNear()}; the chore's lines ${lines.join(' | ') || 'none'}`);
        setting(b, 'repairSpares', 'off');
        check(() => {
          expect(held.some((l) => l.includes('a worn spare'))).toBe(false);
          expect(done).toMatch(/renewed a spare elytra: 58 -> 432\/432 with 4 phantom membranes for 4 levels \(5 renewals left\); back in the chests at home/);
          expect(after.chest).toBe('432/432 rc 1');
          expect(after.level).toBe(26);
        });
      });
    } finally {
      setting(b, 'repairSpares', 'off');
    }
  }, 420_000);

  // Track CT1: the elytra swap chore (`autoElytra`) counted any hostile within 16 (ELYTRA_THREAT), as the repair chore
  // did before RP1: on `penned`'s ground, the elytra at hand worn to 58/432 in the kit's slot and a 432/432 spare carried
  // loose, no swap while the husk with a way is there (`!elytra status` says `not now: ...`); the husk moved far off,
  // the drowned still under the floor: the chore puts the spare where the kit takes it (base: never).
  it.runIf(want('swap'))('swap: drowned penned under the floor do not hold the elytra swap off; a husk with a way does', async () => {
    const b = bot!;
    setting(b, 'autoElytra', 'off');
    const kitSlot = 9;
    const spareSlot = 10;
    const usesAt = (slot: number): string => {
      const st = inv(b).slots[slot];
      return st?.name === 'elytra' ? `${432 - (st.damage ?? 0)}/432` : 'none';
    };
    try {
      await penned(b, async ({ mobsNear, away }) => {
        await elytraKit(b, [
          [kitSlot, 374],
          [spareSlot, 0],
        ]);
        note(`swap: the bot at home, mobs ${mobsNear()}; slot ${kitSlot} ${usesAt(kitSlot)}, slot ${spareSlot} ${usesAt(spareSlot)}`);
        await teleport(b, centre(L.home));
        const ctl = elytraControlOf(b.task);
        if (ctl) ctl.chore.nextTry = -Infinity;
        const from = b.logs.length;
        note(`swap: ${setting(b, 'autoElytra', 'on')}`);
        // the husk with a way: no swap
        await sleep(30_000);
        const held = b.logs.slice(from).filter((l) => l.includes(' elytra chore: ')).map((l) => l.replace(/^\S+ info /, ''));
        const status = await ask(b, '!elytra status', 'elytra', 20_000).catch(() => 'no reply');
        note(`swap: 30 s with the husk 9 off (a way) and the drowned under the floor: the chore's lines ${held.join(' | ') || 'none'}; ${status}; slot ${kitSlot} ${usesAt(kitSlot)}; mobs ${mobsNear()}`);
        // the husk gone: only the drowned with no way
        await away();
        const t0 = Date.now();
        const from2 = b.logs.length;
        const started = await until(() => b.logs.slice(from2).find((l) => / elytra chore: (?!done|not now)/.test(l)), BASE ? 60_000 : 30_000, 'the swap started', 250).catch(() => undefined);
        const startS = (Date.now() - t0) / 1000;
        const done = await until(() => b.logs.slice(from2).find((l) => l.includes(' elytra chore: done')), BASE ? 5_000 : 30_000, 'the swap done', 250).catch(() => undefined);
        const s = (Date.now() - t0) / 1000;
        await sleep(1000);
        const lines = b.logs.slice(from2).filter((l) => l.includes(' elytra chore: ')).map((l) => l.replace(/^\S+ info /, ''));
        note(`swap: the husk moved off; the swap ${started ? `started in ${startS.toFixed(1)} s` : 'did not start'}, ${done ? `done in ${s.toFixed(1)} s` : `not done in ${s.toFixed(0)} s`}; slot ${kitSlot} ${usesAt(kitSlot)}, slot ${spareSlot} ${usesAt(spareSlot)}; mobs ${mobsNear()}; the chore's lines ${lines.join(' | ') || 'none'}`);
        setting(b, 'autoElytra', 'off');
        check(() => {
          expect(held.some((l) => /(^| )elytra chore: (?!not now)/.test(l))).toBe(false);
          // (said once a state: the first reason, maybe a drowned not probed yet within 6; the status has the one now)
          expect(held.some((l) => /(^| )elytra chore: not now: /.test(l))).toBe(true);
          expect(status).toMatch(/autoElytra on.*\(not now: a husk 9 blocks off with a way to me \(\d+ path blocks\)\)/);
          expect(started).toBeDefined();
          expect(done).toBeDefined();
          expect(usesAt(kitSlot)).toBe('432/432');
        });
      });
    } finally {
      setting(b, 'autoElytra', 'off');
    }
  }, 300_000);
});
