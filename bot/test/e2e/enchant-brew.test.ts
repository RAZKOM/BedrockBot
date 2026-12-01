// e2e (tag @bds), enchanting at a table and brewing at a stand, on bds-craft (flat, peaceful, truth pack), decision 0163.
// The commands: `!enchant` best and cheap at a table with 15 bookshelves, a Mending item refused by name and taken back
// whole by slot, `!brew healing 3` from glass bottles filled at water sunk in the floor 3 and 6 blocks away (one plan
// to the water, no unknown slot, no resync), `!brew` with an ingredient missing.
// The probes behind the measured facts of skills/enchant/enchanter.ts and skills/brew/brewer.ts (EB_PROBE, the commands'
// cases then skip): EB_PROBE=enchant: the table over the protocol (the screen, the offers packet, the request that
// takes the result), every packet logged to EB_OUT. EB_PROBE=brew: the stand the same way. EB_PROBE=bottle: a glass
// bottle used on water.
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1, EB_OUT=<file>.
import { appendFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { clickBlockTransaction } from '../../src/skills/container/chest.ts';
import { blockCenter, EYE_HEIGHT, faceToward, lookAngles } from '../../src/skills/dig/look.ts';
import { clearArea, craftCmd, E2E, FEET_Y, prepareServer, privateArea, sleep, startCraftBot, teleport, truthLoaded, until, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const PROBE = new Set((process.env.EB_PROBE ?? '').split(',').filter((s) => s !== ''));
const OUT = process.env.EB_OUT;

const json = (v: unknown, n = 600): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x))?.slice(0, n) ?? 'undefined';

describe.skipIf(!E2E)('@bds enchant and brew: a table with 15 bookshelves, a brewing stand', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const feet = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  const tableAt: Vec3 = { x: area.x + 4, y: F, z: area.z };
  const standAt: Vec3 = { x: area.x, y: F, z: area.z + 3 };
  const note = (line: string): void => {
    notes.push(line);
    console.log(line);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${line}\n`);
  };
  const inv = (b: CraftBot) => b.built.mobility!.world.inventory;
  const self = (b: CraftBot) => b.built.mobility!.world.self;
  const setBlock = (b: CraftBot, p: Vec3, block: string) => truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, block]);

  /** 15 bookshelves round the table, the side towards the bot (west) open: 11 at the table's level, 4 above. */
  const shelfCells = (): Vec3[] => {
    const t = tableAt;
    const low: Vec3[] = [];
    for (let dz = -2; dz <= 2; dz++) low.push({ x: t.x + 2, y: t.y, z: t.z + dz });
    for (const dz of [-2, 2]) for (let dx = -1; dx <= 1; dx++) low.push({ x: t.x + dx, y: t.y, z: t.z + dz });
    const high = low.slice(0, 4).map((p) => ({ ...p, y: p.y + 1 }));
    return [...low, ...high];
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Ench');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, feet);
    await clearArea(b.truth, { x: area.x, z: area.z }, 8, 6);
    await setBlock(b, tableAt, 'enchanting_table');
    for (const p of shelfCells()) await setBlock(b, p, 'bookshelf');
    await setBlock(b, standAt, 'brewing_stand');
    await until(() => (b.built.mobility!.world.blockAt(tableAt)?.name === 'enchanting_table' ? true : undefined), 5000, 'the table in the model');
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await clearArea(bot.truth, { x: area.x, z: area.z }, 8, 6).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 8, F - 1, area.z - 8, area.x + 8, F - 1, area.z + 8, 'grass_block']).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[enchant-brew e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  /** Log the packets a screen touches (relative time). */
  const watch = (b: CraftBot, log: string[], names: readonly string[]): void => {
    const t0 = Date.now();
    const rel = (): string => `${((Date.now() - t0) / 1000).toFixed(2)}s`;
    for (const n of names) {
      b.conn.on(n, (p: unknown) => {
        if (n === 'update_attributes') {
          const a = (p as { attributes?: { name: string; current: number }[] }).attributes?.filter((x) => /level|experience/.test(x.name));
          if (!a?.length) return;
          log.push(`${rel()} ${n} ${json(a)}`);
          return;
        }
        if (n === 'inventory_content' && (p as { window_id?: unknown }).window_id === 'inventory') {
          log.push(`${rel()} ${n} inventory (${(p as { input: unknown[] }).input.length} slots)`);
          return;
        }
        log.push(`${rel()} ${n} ${json(p, 2000)}`);
      });
    }
  };

  /** The chest click on `at`; the window opened. */
  const openAt = async (b: CraftBot, at: Vec3): Promise<{ id: number; type: string } | undefined> => {
    const mob = b.built.mobility!;
    const pos = mob.loop.state.pos;
    const eye = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z };
    mob.loop.setCommand(lookAngles(eye, blockCenter(at)));
    await mob.loop.waitTicks(3);
    let opened: { id: number; type: string } | undefined;
    const off = b.conn.on('container_open', (raw) => {
      const p = raw as unknown as { window_id: unknown; window_type: unknown };
      opened = { id: Number(p.window_id), type: String(p.window_type) };
    });
    b.conn.queue('inventory_transaction', clickBlockTransaction({ pos: at, face: faceToward(eye, at), hotbarSlot: inv(b).selected, held: b.task.pve!.hotbar.rawItem(inv(b).selected), eye, blockRuntimeId: mob.world.chunks.runtimeIdAt(at.x, at.y, at.z) ?? 0 }));
    await until(() => opened, 4000, 'container_open').catch(() => undefined);
    off();
    return opened;
  };

  /** Requests of our own (ids from -900001 down) and their responses. */
  const requester = (b: CraftBot) => {
    let next = -900001;
    const responses = new Map<number, unknown>();
    b.conn.on('item_stack_response', (raw) => {
      for (const r of (raw as unknown as { responses: { request_id: number }[] }).responses) responses.set(r.request_id, r);
    });
    const send = async (actions: Record<string, unknown>[], names: string[] = [], cause = 'chat_public'): Promise<{ id: number; r: unknown }> => {
      const id = next;
      next -= 2;
      b.conn.queue('item_stack_request', { requests: [{ request_id: id, actions, custom_names: names, cause }] });
      await until(() => (responses.has(id) ? true : undefined), 3000, `response ${id}`).catch(() => undefined);
      return { id, r: responses.get(id) };
    };
    return { send, peek: () => next };
  };
  const slot = (container: string, s: number, stack: number | undefined) => ({ slot_type: { container_id: container }, slot: s, stack_id: stack ?? 0 });

  it.skipIf(!PROBE.has('enchant'))('probe enchant: the table screen, the offers and the request that takes the result', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const variant = process.env.EB_WIRE ?? 'a';
    const log: string[] = [];
    const offers: unknown[] = [];
    b.conn.on('player_enchant_options', (p: unknown) => offers.push(p));
    watch(b, log, ['container_open', 'container_close', 'inventory_content', 'inventory_slot', 'item_stack_response', 'container_set_data', 'packet_violation_warning', 'disconnect', 'update_attributes', 'player_enchant_options', 'level_event', 'level_sound_event']);
    await b.truth.ok('clear', [b.name]);
    await craftCmd('xp', '-30000L', b.name);
    await sleep(300);
    const item = process.env.EB_ITEM ?? 'iron_pickaxe';
    const levels = Number(process.env.EB_LEVELS ?? 30);
    const lapis = Number(process.env.EB_LAPIS ?? 3);
    await b.truth.ok('setslot', [b.name, 1, item, 1]);
    if (lapis > 0) await b.truth.ok('setslot', [b.name, 2, 'lapis_lazuli', lapis]);
    if (levels > 0) await craftCmd('xp', `${levels}L`, b.name);
    await until(() => (inv(b).slots[1]?.name === item ? true : undefined), 5000, 'the kit');
    // EB_PRE=efficiency:1: the item enchanted first (held, /enchant)
    if (process.env.EB_PRE) {
      const [e, l] = process.env.EB_PRE.split(':');
      b.task.pve!.hotbar.select(1);
      await mob.loop.waitTicks(4);
      await craftCmd('enchant', b.name, e!, l ?? '1');
      await until(() => ((inv(b).slots[1]?.enchants ?? []).length > 0 ? true : undefined), 5000, 'the enchant').catch(() => undefined);
    }
    b.task.pve!.hotbar.select(8);
    await mob.loop.waitTicks(4);
    await until(() => ((self(b).level ?? 0) === levels ? true : undefined), 5000, `level ${levels}`).catch(() => undefined);
    note(`enchant ${variant}: kit ${item}, ${lapis} lapis, level ${self(b).level}; table ${mob.world.blockAt(tableAt)?.name}`);
    const opened = await openAt(b, tableAt);
    note(`enchant ${variant}: opened ${json(opened)}`);
    expect(opened).toBeDefined();
    const { send, peek } = requester(b);
    const player = (s: number) => slot(s < 9 ? 'hotbar' : 'inventory', s, inv(b).slots[s]?.stackId);
    const inSlot = Number(process.env.EB_IN_SLOT ?? 14);
    const lapisSlot = Number(process.env.EB_LAPIS_SLOT ?? 15);
    const fill = await send([
      { type_id: 'place', legacy_type_id: 1, count: 1, source: player(1), destination: slot('enchanting_input', inSlot, 0) },
      ...(lapis > 0 ? [{ type_id: 'place', legacy_type_id: 1, count: lapis, source: player(2), destination: slot('enchanting_lapis', lapisSlot, 0) }] : []),
    ]);
    note(`enchant ${variant}: fill ${json(fill.r, 1200)}`);
    await until(() => (offers.length > 0 ? true : undefined), 3000, 'player_enchant_options').catch(() => undefined);
    await sleep(500);
    note(`enchant ${variant}: offers ${json(offers, 4000)}`);
    if (process.env.EB_FIXTURE && offers.length) writeFileSync(process.env.EB_FIXTURE, JSON.stringify(offers.at(-1), (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x), 2));
    const fr = fill.r as { containers?: { slot_type: { container_id: string }; slots: { slot: number; item_stack_id: number; count: number }[] }[] } | undefined;
    const sid = (c: string, s: number): number | undefined => fr?.containers?.find((x) => x.slot_type.container_id === c)?.slots.find((x) => x.slot === s)?.item_stack_id;
    const inId = sid('enchanting_input', inSlot);
    const lapisId = sid('enchanting_lapis', lapisSlot);
    const last = offers.at(-1) as { options?: { cost: number; option_id: number }[] } | undefined;
    const pick = Number(process.env.EB_PICK ?? 2);
    const opt = last?.options?.[pick];
    const zz = (v: number): number => (v >= 0 ? 2 * v : -2 * v - 1);
    const recipe = process.env.EB_RECIPE !== undefined ? Number(process.env.EB_RECIPE) : opt ? (process.env.EB_RAWID ? opt.option_id : zz(opt.option_id)) : pick;
    const legacy = Number(process.env.EB_LEGACY ?? 12);
    const typeId = process.env.EB_TYPE ?? 'craft_recipe';
    const outId = peek();
    const dstKind = process.env.EB_DST ?? 'inv';
    const consumeLapis = Number(process.env.EB_CONSUME ?? pick + 1);
    const actions: Record<string, unknown>[] = [{ type_id: typeId, legacy_type_id: legacy, recipe_network_id: recipe, times_crafted: 1 }];
    if (!variant.includes('noconsume')) {
      actions.push({ type_id: 'consume', legacy_type_id: 5, count: 1, source: slot('enchanting_input', inSlot, inId) });
      if (consumeLapis > 0) actions.push({ type_id: 'consume', legacy_type_id: 5, count: consumeLapis, source: slot('enchanting_lapis', lapisSlot, lapisId) });
    }
    if (!variant.includes('nooutput')) {
      const dst = dstKind === 'input' ? slot('enchanting_input', inSlot, 0) : slot('hotbar', 3, 0);
      actions.push({ type_id: 'place', legacy_type_id: 1, count: 1, source: slot('creative_output', 50, outId), destination: dst });
    }
    const lv0 = self(b).level;
    const craft = await send(actions);
    note(`enchant ${variant}: craft (recipe ${recipe}, type ${typeId}/${legacy}, consume lapis ${consumeLapis}, dst ${dstKind}) -> ${json(craft.r, 1500)}`);
    await sleep(1500);
    note(`enchant ${variant}: level ${lv0} -> ${self(b).level}`);
    inv(b).requestResync('enchant probe');
    await sleep(800);
    for (let i = 0; i < 9; i++) if (inv(b).slots[i]) note(`enchant ${variant}: model slot ${i} ${json(inv(b).slots[i])}`);
    b.conn.queue('container_close', { window_id: opened!.id, window_type: opened!.type, server: false });
    await sleep(1500);
    inv(b).requestResync('enchant probe');
    await sleep(800);
    for (let i = 0; i < 36; i++) if (inv(b).slots[i]) note(`enchant ${variant}: after close slot ${i} ${json(inv(b).slots[i])}`);
    note(`enchant ${variant}: truth counts ${json(await b.truth.craftinv(b.name))}`);
    for (const l of log) note(`  pkt ${l}`);
  }, 180_000);

  it.skipIf(!PROBE.has('brew'))('probe brew: the stand screen, its slots, the fuel and a brew of 20 s', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const log: string[] = [];
    watch(b, log, ['container_open', 'container_close', 'inventory_content', 'inventory_slot', 'item_stack_response', 'container_set_data', 'packet_violation_warning', 'disconnect', 'level_event', 'level_sound_event']);
    await b.truth.ok('clear', [b.name]);
    await sleep(300);
    await b.truth.ok('setslot', [b.name, 1, process.env.EB_INGREDIENT ?? 'nether_wart', 1]);
    await b.truth.ok('setslot', [b.name, 2, 'blaze_powder', 1]);
    await craftCmd('give', b.name, 'potion', '3', process.env.EB_BOTTLE_AUX ?? '0');
    b.task.pve!.hotbar.select(8);
    await until(() => (inv(b).count('potion') === 3 ? true : undefined), 5000, 'the bottles');
    const bottleSlots = inv(b).slots.map((s, i) => (s?.name === 'potion' ? i : -1)).filter((i) => i >= 0);
    note(`brew: kit ${json(inv(b).slots.slice(0, 9))}`);
    note(`brew: raw bottle ${json(inv(b).rawItem(0, bottleSlots[0]!), 900)}`);
    const opened = await openAt(b, standAt);
    note(`brew: opened ${json(opened)}; window ${json(inv(b).window(opened?.id ?? -1)?.slots)}`);
    expect(opened).toBeDefined();
    const { send } = requester(b);
    const player = (s: number) => slot(s < 9 ? 'hotbar' : 'inventory', s, inv(b).slots[s]?.stackId);
    const fuelSlot = Number(process.env.EB_FUEL_SLOT ?? 4);
    const fuel = await send([{ type_id: 'place', legacy_type_id: 1, count: 1, source: player(2), destination: slot('brewing_fuel', fuelSlot, 0) }]);
    note(`brew: fuel ${json(fuel.r, 1000)}`);
    const bottles = await send(bottleSlots.map((s, k) => ({ type_id: 'place', legacy_type_id: 1, count: 1, source: player(s), destination: slot('brewing_result', 1 + k, 0) })));
    note(`brew: bottles ${json(bottles.r, 1500)}`);
    const ing = await send([{ type_id: 'place', legacy_type_id: 1, count: 1, source: player(1), destination: slot('brewing_input', 0, 0) }]);
    note(`brew: ingredient ${json(ing.r, 1000)}`);
    const t0 = Date.now();
    await sleep(Number(process.env.EB_WAIT_MS ?? 22_000));
    note(`brew: after ${((Date.now() - t0) / 1000).toFixed(1)} s the window ${json(inv(b).window(opened!.id)?.slots, 1500)}`);
    // take the bottles back: from brewing_result 1..3 into the empty slots
    const free = (): number => inv(b).slots.findIndex((s, i) => i < 36 && !s);
    for (const k of [1, 2, 3]) {
      const it = inv(b).window(opened!.id)?.slots[k];
      const dst = free();
      const r = await send([{ type_id: 'take', legacy_type_id: 0, count: 1, source: slot('brewing_result', k, it?.stackId), destination: slot(dst < 9 ? 'hotbar' : 'inventory', dst, 0) }]);
      note(`brew: take ${k} (${json(it)}) -> ${dst}: ${json(r.r, 800)}`);
      await mob.loop.waitTicks(2);
    }
    b.conn.queue('container_close', { window_id: opened!.id, window_type: opened!.type, server: false });
    await sleep(1000);
    inv(b).requestResync('brew probe');
    await sleep(800);
    for (let i = 0; i < 36; i++) if (inv(b).slots[i]) note(`brew: after close slot ${i} ${json(inv(b).slots[i])}`);
    note(`brew: truth counts ${json(await b.truth.craftinv(b.name))}`);
    for (const l of log) note(`  pkt ${l}`);
  }, 180_000);

  it.skipIf(!PROBE.has('bottle'))('probe bottle: a glass bottle used on a water source', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const log: string[] = [];
    watch(b, log, ['inventory_slot', 'inventory_content', 'update_block', 'level_sound_event', 'level_event', 'item_stack_response']);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('setslot', [b.name, 1, 'glass_bottle', 3]);
    const water: Vec3 = { x: area.x - 2, y: F - 1, z: area.z };
    await setBlock(b, water, 'water');
    await until(() => (mob.world.blockAt(water)?.name === 'water' ? true : undefined), 5000, 'the water in the model');
    await until(() => (inv(b).count('glass_bottle') === 3 ? true : undefined), 5000, 'the bottles');
    b.task.pve!.hotbar.select(1);
    await mob.loop.waitTicks(4);
    const how = process.env.EB_CLICK ?? 'block';
    for (let i = 0; i < 3; i++) {
      const pos = mob.loop.state.pos;
      const eye = { x: pos.x, y: pos.y + EYE_HEIGHT, z: pos.z };
      mob.loop.setCommand(lookAngles(eye, blockCenter(water)));
      await mob.loop.waitTicks(3);
      const tx = clickBlockTransaction({ pos: water, face: 1, hotbarSlot: 1, held: b.task.pve!.hotbar.rawItem(1) ?? inv(b).rawItem(0, 1), eye, blockRuntimeId: mob.world.chunks.runtimeIdAt(water.x, water.y, water.z) ?? 0 });
      if (how === 'air') (tx as { transaction: { transaction_data: Record<string, unknown> } }).transaction.transaction_data.action_type = 'click_air';
      b.conn.queue('inventory_transaction', tx);
      await sleep(800);
      note(`bottle ${how} ${i}: glass_bottle ${inv(b).count('glass_bottle')}, potion ${inv(b).count('potion')}; slots ${json(inv(b).slots.slice(0, 9).map((s) => (s ? `${s.count} ${s.name}:${s.metadata}` : '-')))}`);
    }
    note(`bottle: water ${json(mob.world.blockAt(water))}; truth ${json(await b.truth.craftinv(b.name))}`);
    await setBlock(b, water, 'grass_block');
    for (const l of log) note(`  pkt ${l}`);
  }, 120_000);

  // ---- the commands (skipped while probing) ----------------------------------------------------------------------

  const REAL = PROBE.size === 0;

  /** Back to the start, the inventory cleared, `levels` levels, these items in these slots (`aux`: a potion's). */
  const kit = async (b: CraftBot, levels: number, items: readonly (readonly [number, string, number])[]): Promise<void> => {
    await teleport(b, feet);
    await b.truth.ok('clear', [b.name]);
    await craftCmd('xp', '-30000L', b.name);
    for (const [s, n, c] of items) await b.truth.ok('setslot', [b.name, s, n, c]);
    if (levels > 0) await craftCmd('xp', `${levels}L`, b.name);
    b.task.pve!.hotbar.select(8);
    await until(() => (items.every(([s, n, c]) => inv(b).slots[s]?.name === n && inv(b).slots[s]?.count === c) && (self(b).level ?? 0) === levels ? true : undefined), 8000, 'the kit in the model');
    await sleep(300);
  };

  /** The command as the console says it; the bot's line that starts with `head`, and how long it took. */
  const ask = async (b: CraftBot, text: string, head: string, timeoutMs = 60_000): Promise<{ line: string; s: number }> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(text);
    const line = await b.reply((s) => s.startsWith(head), from, timeoutMs);
    const s = (Date.now() - t0) / 1000;
    note(`${text} -> ${line} (${s.toFixed(1)} s)`);
    return { line, s };
  };

  /** Screens the bot opened while `fn` ran. */
  const screens = async <T>(b: CraftBot, fn: () => Promise<T>): Promise<{ v: T; opened: string[] }> => {
    const opened: string[] = [];
    const off = b.conn.on('container_open', (raw) => opened.push(String((raw as unknown as { window_type: unknown }).window_type)));
    try {
      return { v: await fn(), opened };
    } finally {
      off();
    }
  };

  it.skipIf(!REAL)('!enchant best: the highest offer at level 30 with 15 bookshelves, 3 levels and 3 lapis', async () => {
    const b = bot!;
    await kit(b, 30, [
      [0, 'diamond_pickaxe', 1],
      [1, 'lapis_lazuli', 6],
    ]);
    const { line } = await ask(b, '!enchant diamond_pickaxe best', 'enchant:');
    expect(line).toMatch(/^enchant: diamond_pickaxe got .+ for 3 levels and 3 lapis \(the best of 3 offers: \d+, \d+, 30; table power 15; level 30 -> 27\)$/);
    await until(() => ((inv(b).slots.find((s) => s?.name === 'diamond_pickaxe')?.enchants?.length ?? 0) > 0 ? true : undefined), 5000, 'the enchanted pickaxe in the model');
    const pick = inv(b).slots.find((s) => s?.name === 'diamond_pickaxe')!;
    note(`best: the pickaxe holds ${json(pick.enchants)}; level ${self(b).level}; lapis ${inv(b).count('lapis_lazuli')}`);
    expect(self(b).level).toBe(27);
    expect(inv(b).count('lapis_lazuli')).toBe(3);
    const truth = await b.truth.craftinv(b.name);
    expect(truth.counts).toMatchObject({ diamond_pickaxe: 1, lapis_lazuli: 3 });
  }, 120_000);

  it.skipIf(!REAL)('!enchant cheap: the lowest offer, 1 level and 1 lapis', async () => {
    const b = bot!;
    await kit(b, 30, [
      [0, 'diamond_pickaxe', 1],
      [1, 'lapis_lazuli', 6],
    ]);
    const { line } = await ask(b, '!enchant diamond_pickaxe cheap', 'enchant:');
    expect(line).toMatch(/^enchant: diamond_pickaxe got .+ for 1 level and 1 lapis \(the cheapest of 3 offers: \d+, \d+, 30; table power 15; level 30 -> 29\)$/);
    await until(() => (self(b).level === 29 ? true : undefined), 5000, 'level 29');
    expect(inv(b).count('lapis_lazuli')).toBe(5);
  }, 120_000);

  it.skipIf(!REAL)('a Mending pickaxe is refused by name; the owner naming its slot gets the table, which offers nothing, and keeps the pickaxe', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await kit(b, 30, [
      [0, 'diamond_pickaxe', 1],
      [1, 'lapis_lazuli', 3],
    ]);
    b.task.pve!.hotbar.select(0);
    await mob.loop.waitTicks(4);
    await craftCmd('enchant', b.name, 'mending', '1');
    await until(() => ((inv(b).slots[0]?.enchants ?? []).some((e) => e.id === 26) ? true : undefined), 5000, 'Mending on the pickaxe');
    b.task.pve!.hotbar.select(8);
    await mob.loop.waitTicks(4);
    const at = { ...mob.loop.state.pos };
    const refused = await screens(b, () => ask(b, '!enchant diamond_pickaxe', 'enchant:'));
    expect(refused.v.line).toBe('enchant: my diamond pickaxe has Mending, and I never put an enchanted item on the table (the owner can name it exactly: slot <n>)');
    expect(refused.opened).toEqual([]);
    expect(Math.hypot(mob.loop.state.pos.x - at.x, mob.loop.state.pos.z - at.z)).toBeLessThan(0.5);
    // the console is an owner: by its slot the pickaxe goes on; the table offers nothing for an enchanted item
    const logFrom = b.logs.length;
    const named = await screens(b, () => ask(b, '!enchant slot 0', 'enchant:'));
    // the table's slots are in the inventory model: no unknown slot, and nothing enchanted asks for no resync
    expect(b.logs.slice(logFrom).filter((l) => /unknown slot|asked the server for the whole inventory/.test(l))).toEqual([]);
    expect(named.opened).toEqual(['enchantment']);
    expect(named.v.line).toBe('enchant: did not enchant the diamond_pickaxe: the table offers nothing for the diamond_pickaxe: it is already enchanted (Mending) (table power 15)');
    await until(() => ((inv(b).slots.find((s) => s?.name === 'diamond_pickaxe')?.enchants ?? []).some((e) => e.id === 26) ? true : undefined), 5000, 'the Mending pickaxe back');
    expect(inv(b).count('lapis_lazuli')).toBe(3);
    expect(self(b).level).toBe(30);
    const truth = await b.truth.craftinv(b.name);
    expect(truth.counts).toMatchObject({ diamond_pickaxe: 1, lapis_lazuli: 3 });
  }, 120_000);

  it.skipIf(!REAL)('!brew healing 3: glass bottles filled at water, nether wart, glistering melon, the potions carried', async () => {
    const b = bot!;
    const water: Vec3 = { x: area.x - 3, y: F - 1, z: area.z };
    await setBlock(b, water, 'water');
    await until(() => (b.built.mobility!.world.blockAt(water)?.name === 'water' ? true : undefined), 5000, 'the water in the model');
    await kit(b, 0, [
      [0, 'nether_wart', 1],
      [1, 'glistering_melon_slice', 1],
      [2, 'blaze_powder', 1],
      [3, 'glass_bottle', 3],
    ]);
    const { line, s } = await ask(b, '!brew healing 3', 'brew:', 150_000);
    expect(line).toMatch(/^brew: 3 healing potions in \d+ s \(2 brews of 20 s at the brewing stand at -?\d+ -?\d+ -?\d+; fuel left for 18\)$/);
    expect(s).toBeLessThan(90);
    await until(() => (inv(b).slots.filter((x) => x?.name === 'potion' && x.metadata === 21).length === 3 ? true : undefined), 5000, 'three healing potions in the model');
    const truth = await b.truth.craftinv(b.name);
    expect(truth.counts).toEqual({ potion: 3 });
    const stand = await b.truth.box(standAt).catch((e: unknown) => ({ error: String(e) }));
    note(`brew: the stand after ${json(stand)}`);
    if ('total' in stand) expect(stand.total).toBe(0);
    await setBlock(b, water, 'grass_block');
  }, 200_000);

  it.skipIf(!REAL)('!brew with the water sunk in the floor 6 blocks away: filled from the floor beside it, a short search', async () => {
    const b = bot!;
    await teleport(b, feet);
    const water: Vec3 = { x: area.x - 6, y: F - 1, z: area.z };
    await setBlock(b, water, 'water');
    await until(() => (b.built.mobility!.world.blockAt(water)?.name === 'water' ? true : undefined), 5000, 'the water in the model');
    await kit(b, 0, [
      [0, 'nether_wart', 1],
      [1, 'glistering_melon_slice', 1],
      [3, 'glass_bottle', 3],
    ]);
    const from = b.logs.length;
    const { line, s } = await ask(b, '!brew healing 3', 'brew:', 150_000);
    const walks = b.logs.slice(from).filter((l) => l.includes('goto {"type":"getToBlock"')).map((l) => l.replace(/^.*goto /, ''));
    note(`brew, water 6 away in the floor: ${line} (${s} s); walks: ${walks.join(' / ')}`);
    expect(line).toMatch(/^brew: 3 healing potions in \d+ s \(2 brews of 20 s at the brewing stand at -?\d+ -?\d+ -?\d+; fuel left for \d+\)$/);
    // the walk to the water: one plan, found at once (on the Realm a floor-level pool cost a search of 1.2 M nodes)
    expect(walks.length).toBeGreaterThan(0);
    expect(walks[0]).toMatch(/: ok after \d+ ticks, .* 1 plan\(s\)/);
    // the stand's and the bottles' slots are in the inventory model (no unknown slot, no resync); a bottle filled is no refusal
    const after = b.logs.slice(from);
    expect(after.filter((l) => /unknown slot|asked the server for the whole inventory|with glass_bottle: rejected/.test(l))).toEqual([]);
    const truth = await b.truth.craftinv(b.name);
    expect(truth.counts).toEqual({ potion: 3 });
    await setBlock(b, water, 'grass_block');
  }, 200_000);

  it.skipIf(!REAL)('!brew with one free slot: 3 bottles refused before any is filled; 2 bottles fill (the last in its own slot) and brew', async () => {
    // the Realm 2026-12-01: one free slot, `!brew` filled one bottle, the next fell on the ground, and the line blamed the bottles
    const b = bot!;
    const water: Vec3 = { x: area.x - 3, y: F - 1, z: area.z };
    await setBlock(b, water, 'water');
    await until(() => (b.built.mobility!.world.blockAt(water)?.name === 'water' ? true : undefined), 5000, 'the water in the model');
    const filler = (from: number): (readonly [number, string, number])[] => Array.from({ length: 35 - from }, (_, i) => [from + i, 'cobblestone', 64] as const);
    // 3 glass bottles, 34 slots taken: 1 free, 2 needed
    await kit(b, 0, [[0, 'nether_wart', 1], [1, 'glistering_melon_slice', 1], [2, 'blaze_powder', 1], [3, 'glass_bottle', 3], ...filler(4)]);
    expect(inv(b).freeSlots().length).toBe(1);
    const at = { ...b.built.mobility!.loop.state.pos };
    const r = await screens(b, () => ask(b, '!brew healing 3', 'brew:', 60_000));
    expect(r.v.line).toBe('brew: filled 0 of 3 water bottles: no room: water bottles do not stack, 2 free slots are needed and 1 is free; make room (!drop <item>, or !unload at home), then brew again');
    expect(r.opened).toEqual([]);
    expect(Math.hypot(b.built.mobility!.loop.state.pos.x - at.x, b.built.mobility!.loop.state.pos.z - at.z)).toBeLessThan(0.5); // no walk to the water
    expect((await b.truth.craftinv(b.name)).counts).toMatchObject({ glass_bottle: 3 });
    // 2 glass bottles, the same one free slot: the first fills into it, the last in its own slot; then 2 healing potions
    await kit(b, 0, [[0, 'nether_wart', 1], [1, 'glistering_melon_slice', 1], [2, 'blaze_powder', 1], [3, 'glass_bottle', 2], ...filler(4)]);
    expect(inv(b).freeSlots().length).toBe(1);
    const ok = await ask(b, '!brew healing 2', 'brew:', 150_000);
    expect(ok.line).toMatch(/^brew: 2 healing potions in \d+ s /);
    const truth = await b.truth.craftinv(b.name);
    note(`brew with one free slot: ${json(truth.counts)}`);
    expect(truth.counts).toMatchObject({ potion: 2 });
    expect(truth.counts.glass_bottle ?? 0).toBe(0);
    await setBlock(b, water, 'grass_block');
  }, 240_000);

  it.skipIf(!REAL)('!brew with an ingredient missing says it in one line and nothing moves', async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    await kit(b, 0, [
      [0, 'nether_wart', 1],
      [1, 'glass_bottle', 3],
    ]);
    const at = { ...mob.loop.state.pos };
    const r = await screens(b, () => ask(b, '!brew swiftness 3', 'brew:'));
    // the stand has fuel left from the brew before, so no blaze powder is asked for
    expect(r.v.line).toBe('brew: missing 1 sugar for 3 swiftness potions (I looked in my inventory, my boxes and the chests at home I know)');
    expect(r.opened).toEqual([]);
    expect(Math.hypot(mob.loop.state.pos.x - at.x, mob.loop.state.pos.z - at.z)).toBeLessThan(0.5);
    expect(inv(b).count('glass_bottle')).toBe(3);
    expect(inv(b).count('potion')).toBe(0);
  }, 60_000);

  it.skipIf(!REAL)('!stop while a step brews: the bottles and the ingredient come back out of the stand', async () => {
    const b = bot!;
    await kit(b, 0, [
      [0, 'nether_wart', 1],
      [1, 'glistering_melon_slice', 1],
      [2, 'blaze_powder', 1],
    ]);
    await craftCmd('give', b.name, 'potion', '3', '0');
    await until(() => (inv(b).count('potion') === 3 ? true : undefined), 5000, 'three water bottles');
    let opened = 0;
    const off = b.conn.on('container_open', () => opened++);
    const from = b.said.length;
    await b.command('!brew healing 3');
    await until(() => (opened > 0 && inv(b).count('potion') === 0 ? true : undefined), 20_000, 'the bottles in the stand');
    await sleep(3000);
    off();
    const t0 = Date.now();
    await b.command('!stop');
    const line = await b.reply((s) => s.startsWith('brew:'), from, 20_000);
    await until(() => (inv(b).slots.filter((x) => x?.name === 'potion' && x.metadata === 0).length === 3 && inv(b).count('nether_wart') === 1 ? true : undefined), 10_000, 'the bottles and the wart back');
    note(`!stop mid-brew -> ${line}; the bottles and the wart back ${((Date.now() - t0) / 1000).toFixed(1)} s after the stop`);
    expect(line).toBe('brew: stopped (0 made)');
    const stand = await b.truth.box(standAt).catch((e: unknown) => ({ error: String(e) }));
    note(`stop: the stand after ${json(stand)}`);
    if ('total' in stand) expect(stand.total).toBe(0);
    const truth = await b.truth.craftinv(b.name);
    expect(truth.counts).toMatchObject({ potion: 3, nether_wart: 1, glistering_melon_slice: 1 });
  }, 90_000);
});
