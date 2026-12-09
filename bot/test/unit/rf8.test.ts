// Track RF8: round 7's notes on the Realm (2026-12-09): a status asked before the spawn answered from an empty inventory,
// no command held a slot in the hand (and `!equip slot 2` wore the elytra in it), `!mend` said `in 1 min` for 4 s and took
// the owner's furnace output as its own smelt, the ledger counted far orbs as the bot's losses, `/clear` with no match was a
// refusal, the stash step's boxed logs no longer counted for the gather and the unload's first count left the box out,
// `!get oak_log` counted birch without saying so, log plurals, and the start line's version order. (The armour undo of
// `!equip slot <n>` is in skills/survival.test.ts.)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Chat, notInGameText, parseOwners, type CommandDef } from '../../src/chat/chat.ts';
import { holdLine, parseHoldArgs, registerPanelCommands, type PanelCommandDeps, type PanelKit } from '../../src/chat/commands-panel.ts';
import { smeltLine } from '../../src/chat/commands-smelt.ts';
import { wearReply } from '../../src/chat/commands-survival.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import type { Connection } from '../../src/connection/connection.ts';
import { versionOrderText } from '../../src/connection/versionMemory.ts';
import { silentLogger } from '../../src/log.ts';
import { boxesToEmpty, unloadStartLine, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { entryFor } from '../../src/skills/items/catalog.ts';
import { matchedNothing } from '../../src/skills/test/command.ts';
import { GatherWoodTask, logsHeld } from '../../src/tasks/gatherWood.ts';
import { GatherProcess } from '../../src/tasks/process/gather.ts';
import { chooseMendSource, jobTime, MendJob, type MendJobDeps, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { MendLedger } from '../../src/tasks/mend-ledger.ts';
import type { SmeltJobResult } from '../../src/tasks/process/smelt.ts';
import type { ItemStack } from '../../src/world/types.ts';

const stack = (name: string, count = 1): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
/** A shulker box's wire item holding `items` (NBT `Items`). */
const boxRaw = (items: { name: string; count: number }[]): unknown => ({ extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound', name: '', value: { Items: { type: 'list', value: { type: 'compound', value: items.map((i) => ({ Count: { value: i.count }, Name: { value: `minecraft:${i.name}` } })) } } } } } } });

describe('W1: a command typed before the spawn says the bot is not in the game', () => {
  it('notInGameText: joining or reconnecting, every command but the offline ones', () => {
    expect(notInGameText('connecting', 'fly')).toBe('!fly: not in the game yet (joining the server): ask again once I have spawned');
    expect(notInGameText('closed', 'mend')).toBe('!mend: not in the game (disconnected, reconnecting): ask again once I have spawned');
    for (const c of ['status', 'set', 'help', 'stop', 'queue', 'quit']) expect([c, notInGameText('connecting', c)]).toEqual([c, undefined]);
    expect(notInGameText('spawned', 'fly')).toBeUndefined();
    expect(notInGameText('idle', 'fly')).toBeUndefined();
  });

  it('the dispatch: `!fly status` typed while joining is not run and says so (before: `fly: no elytra, 0 rockets` from the empty inventory)', () => {
    const conn = { state: 'connecting', username: 'Bot', queue: () => undefined, on: () => () => undefined } as unknown as Connection;
    const chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger, maxReplies: 100 });
    const ran: string[] = [];
    for (const name of ['fly', 'status']) chat.register({ name, help: '(x)', run: ({ reply }) => (ran.push(name), reply(`${name}: answered`)) });
    const said: string[] = [];
    chat.onSaid((l) => said.push(l.text));
    const line = (body: string): ChatLine => ({ type: 'chat', source: 'Steve', message: body, body, xuid: '', truth: false });
    chat.handle(line('!fly status'), true);
    chat.handle(line('!status'), true);
    expect(ran).toEqual(['status']);
    expect(said).toEqual(['!fly: not in the game yet (joining the server): ask again once I have spawned', 'status: answered']);
    chat.handle(line('!fly status')); // a job's own step (not typed) is the job's business
    expect(ran).toEqual(['status', 'fly']);
  });
});

describe('W2: a plain way to hold a slot or an item; `!equip slot N` says what it did and how to undo it', () => {
  it('parseHoldArgs and the line', () => {
    const slots: (ItemStack | null)[] = [stack('iron_sword'), null, stack('torch', 12)];
    while (slots.length < 36) slots.push(null);
    slots[20] = stack('netherite_pickaxe');
    expect(parseHoldArgs(['2'], slots)).toEqual({ slot: 2 });
    expect(parseHoldArgs(['netherite_pickaxe'], slots)).toEqual({ slot: 20 });
    expect(parseHoldArgs(['minecraft:torch'], slots)).toEqual({ slot: 2 });
    expect(parseHoldArgs(['9'], slots)).toEqual({ error: 'usage: !hold <slot 0..8 | item> (a slot number is a hotbar slot 0..8)' });
    expect(parseHoldArgs(['elytra'], slots)).toEqual({ error: 'hold: no elytra carried' });
    expect(holdLine(2, stack('torch', 12))).toBe('holding torch x12 (hotbar slot 2) until a job of mine picks another item');
  });

  it('`!hold <item>` in the main inventory: moved into the hotbar, then held', async () => {
    const defs = new Map<string, CommandDef>();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[20] = stack('netherite_pickaxe');
    const selected: number[] = [];
    const kit: PanelKit = {
      busy: false,
      requests: { withScreen: (fn) => fn(), send: () => Promise.resolve({ status: 'ok' }) },
      hotbarWhy: (from) => {
        slots[4] = slots[from]!;
        slots[from] = null;
        return Promise.resolve(4);
      },
    };
    const deps: PanelCommandDeps = {
      chat: { register: (d: CommandDef) => defs.set(d.name, d) } as unknown as Chat,
      task: {},
      world: { inventory: { slots, window: () => undefined, setItem: () => undefined } },
      pve: { hotbar: { select: (n) => (selected.push(n), true), noteRaw: () => undefined } },
      needsWalking: (c) => `${c} needs walking`,
    };
    registerPanelCommands(deps, () => kit);
    expect(defs.get('hold')).toMatchObject({ tier: 'more', group: 'control', example: '!hold 2' });
    const out: string[] = [];
    defs.get('hold')!.run({ args: ['netherite_pickaxe'], reply: (m: string) => out.push(m) } as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(selected).toEqual([4]);
    expect(out).toEqual(['holding netherite_pickaxe x1 (hotbar slot 4) until a job of mine picks another item']);
  });

  it('`!equip slot 2` on a carried elytra: what it did, the way back, and how to hold the slot instead', () => {
    expect(wearReply({ ok: true, item: 'elytra', slot: 1, replaces: 'netherite_chestplate' }, 2)).toBe(
      'equip: wearing elytra (chest) from slot 2, netherite_chestplate into slot 2; kept on until !equip, which puts the best armour back on (to hold slot 2 in the hand instead: !hold 2)',
    );
  });
});

describe('W8: the `!mend` lines and the owner\'s furnace output', () => {
  const base: MendSourceState = { points: 100, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 0, home: new Map(), tried: new Set() };
  const at = { x: 181, y: 57, z: -86 };

  it('a furnace the bot did not fill is no source (Track RF11; Track RF8 took it last); its own furnace output stays the first', () => {
    expect(chooseMendSource({ ...base, theirs: [at], carried: new Map([['raw_iron', 8]]), fuelItems: 8 })).toMatchObject({ kind: 'smelt', item: 'raw_iron' });
    expect(chooseMendSource({ ...base, theirs: [at], ore: { block: 'coal_ore', count: 4 } })).toMatchObject({ kind: 'mine' });
    expect(chooseMendSource({ ...base, theirs: [at] })).toMatchObject({ kind: 'none' });
    expect(chooseMendSource({ ...base, furnaces: [at], carried: new Map([['raw_iron', 8]]), fuelItems: 8 })).toEqual({ kind: 'collect', at });
  });

  it('the job end: the real time; the furnace output of another is never taken (Track RF11; before: `took 64 copper_ingot out of the furnace ... (not mine ...)`)', async () => {
    let left = 2029;
    let now = 0;
    const d: MendJobDeps = {
      pieces: () => [{ name: 'netherite_axe', where: 'carried', slot: 4, left, max: 2031, mending: true, aside: false, wornOut: false } as never],
      hand: { want: undefined, job: false },
      furnaces: () => [],
      theirs: () => [at],
      collect: () => {
        left = 2031;
        now += 4300;
        return Promise.resolve({ n: 64, what: '64 copper_ingot' });
      },
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 0,
      home: () => new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => now,
    };
    const r = await new MendJob(d, 'netherite_axe', 2).run();
    expect(left).toBe(2029); // nothing collected: the furnace is not the bot's
    expect(r.line).not.toContain('copper_ingot');
    expect([jobTime(4300), jobTime(59_400), jobTime(150_000)]).toEqual(['4 s', '59 s', '3 min']);
  });

  it('the collect\'s log: output already in the furnace is taken, not smelted (before: `smelted 64 copper_ingot ... (0 s)`)', () => {
    const r = { crafted: false, take: true, cook: { ok: true, reason: 'done', cooked: { copper_ingot: 64 }, fuel: {}, furnace: at, block: 'furnace', put: 0, ticks: 4 } } as unknown as SmeltJobResult;
    expect(smeltLine(r)).toBe('took 64 copper_ingot out of the furnace at 181 57 -86 (already smelted; nothing put in)');
    const s = { crafted: false, cook: { ok: true, reason: 'done', cooked: { iron_ingot: 8 }, fuel: { coal: 1 }, furnace: at, block: 'furnace', put: 8, ticks: 1600 } } as unknown as SmeltJobResult;
    expect(smeltLine(s)).toBe('smelted 8 iron_ingot in the furnace at 181 57 -86 (80 s, fuel 1 coal)');
    // a smelt sent back to its furnace after a death puts nothing in either, and is the bot's own smelt
    const back = { crafted: false, cook: { ok: true, reason: 'done', cooked: { iron_ingot: 33 }, fuel: {}, furnace: at, block: 'furnace', put: 0, ticks: 3000 } } as unknown as SmeltJobResult;
    expect(smeltLine(back)).toBe('smelted 33 iron_ingot in the furnace at 181 57 -86 (150 s)');
  });
});

describe('W9: the ledger counts as gone only orbs that came near the bot', () => {
  it('an orb seen 100 blocks off that went away is no loss of the bot\'s; one that came within 32 is (before: both counted)', () => {
    const l = new MendLedger();
    const me = { x: 0, y: 64, z: 0 };
    const t = (now: number, orbs: { id: bigint; pos: { x: number; y: number; z: number } }[]) => l.tick({ now, xp: 0, pieces: [], orbs, me, state: () => 'idle' });
    t(1000, [{ id: 1n, pos: { x: 100, y: 64, z: 0 } }, { id: 2n, pos: { x: 20, y: 64, z: 0 } }]);
    t(1050, [{ id: 1n, pos: { x: 100, y: 64, z: 0 } }, { id: 2n, pos: { x: 40, y: 64, z: 0 } }]);
    l.orbGone(1n, { x: 100, y: 64, z: 0 }, me, 1100);
    l.orbGone(2n, { x: 40, y: 64, z: 0 }, me, 1100);
    l.orbGone(3n, { x: 90, y: 64, z: 0 }, me, 1100); // never seen by a tick, removed far off
    t(1150, []);
    expect(l.summary(0).gone).toBe(1);
  });
});

describe('W10: a /clear (and the like) that matched nothing is an answer, not a refusal', () => {
  it('matchedNothing', () => {
    for (const id of ['commands.clear.failure.no.items', 'commands.generic.noTargetMatch', 'commands.testforblock.failed.tile', 'commands.execute.falseCondition', 'commands.effect.failure.notActive', 'commands.tag.remove.failed', 'commands.compare.failed', 'commands.tickingarea-remove.byname.failure']) expect([id, matchedNothing(0, id)]).toEqual([id, true]);
    for (const id of ['commands.generic.permission.selector', 'commands.generic.syntax', 'commands.give.item.notFound', 'commands.clear.failure']) expect([id, matchedNothing(0, id)]).toEqual([id, false]);
    expect(matchedNothing(1, 'commands.clear.failure.no.items')).toBe(false);
  });
});

describe('W12: the stash step\'s boxed logs count; the unload\'s first count holds what it empties out of boxes', () => {
  const inv = () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[3] = stack('oak_log', 11);
    slots[5] = stack('undyed_shulker_box');
    const raws: unknown[] = [];
    raws[5] = boxRaw([{ name: 'oak_log', count: 26 }, { name: 'birch_log', count: 5 }, { name: 'cobblestone', count: 64 }]);
    return { slots, freeSlots: () => [], rawItem: (_w: number, i: number) => raws[i] };
  };

  it('logsHeld: loose and boxed; the gather\'s count and its process line (before: `gather 0/64 logs` with 31 logs boxed)', () => {
    expect(logsHeld(inv())).toBe(42);
    const task = new GatherWoodTask({ inventory: inv(), skills: {} as never, position: () => undefined, ready: () => true, waitTicks: () => Promise.resolve(), corrections: () => 0 });
    task.stats.startCarried = 10;
    expect(task.gathered()).toBe(32);
    const p = new GatherProcess(task, { target: 64, more: true });
    expect(p.progress()).toBe(32);
    expect(p.status().line).toMatch(/^gather 32\/64 logs /);
  });

  it('the start line of `!unload all` counts the box it empties (before: `unloading 5 stacks`, then `24 stacks`)', () => {
    const slots: UnloadSlot[] = [{ slot: 5, name: 'undyed_shulker_box', count: 1, boxUsed: 19 }, { slot: 35, name: 'red_shulker_box', count: 1, boxUsed: 2, flightKit: true }, { slot: 6, name: 'blue_shulker_box', count: 1, boxUsed: 3, named: true }];
    expect(boxesToEmpty(slots, true)).toEqual({ boxes: 2, stacks: 22 });
    expect(boxesToEmpty(slots, false)).toEqual({ boxes: 1, stacks: 3 });
    expect(unloadStartLine({ stacks: 5, fullBoxes: 1 }, { boxes: 1, stacks: 19 }, 90)).toBe('unloading 24 stacks (19 of them out of 1 shulker box) into 90 known containers');
    expect(unloadStartLine({ stacks: 1, fullBoxes: 0 }, { boxes: 0, stacks: 0 }, 1)).toBe('unloading 1 stack into 1 known container');
    expect(unloadStartLine({ stacks: 3, fullBoxes: 2 }, { boxes: 1, stacks: 4 }, 5, true)).toBe('unloading 7 stacks (4 of them out of 1 shulker box) and 1 full shulker box into 5 known containers (held: !resume)');
  });
});

describe('W4: `!get log` says that any log counts, as the count does (Track RF11: a kind named counts that kind)', () => {
  it('the catalog note for a plain log; none for a kind named', () => {
    for (const n of ['wood', 'log', 'logs']) expect([n, entryFor(n)?.note]).toEqual([n, 'any log kind counts']);
    for (const n of ['oak_log', 'oak', 'birch_log']) expect([n, entryFor(n)?.note]).toEqual([n, undefined]); // Track RF11: a kind named counts that kind
  });
});

describe('W13 + W14: log plurals; the start line says which version goes first and why', () => {
  it('no `${n} requests` or `${n} slots free` outside plural() in the bot\'s source', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '../../src');
    const bad: string[] = [];
    const walk = (dir: string): void => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) readFileSync(p, 'utf8').split('\n').forEach((l, i) => {
          if (/\$\{[^}]+\} (requests|slots free)\b/.test(l)) bad.push(`${p.slice(root.length + 1)}:${i + 1}`);
        });
      }
    };
    walk(root);
    expect(bad).toEqual([]);
  });

  it('versionOrderText', () => {
    const v = ['1.26.60', '1.26.70', '1.26.51'];
    expect(versionOrderText(v, '1.26.70')).toBe('game version 1.26.70 first (it joined last time), else 1.26.60, 1.26.51');
    expect(versionOrderText(v, undefined)).toBe('game version 1.26.60 (else 1.26.70, 1.26.51)');
    expect(versionOrderText(v, '1.26.60')).toBe('game version 1.26.60 (else 1.26.70, 1.26.51)');
    expect(versionOrderText(v, '1.21.0')).toBe('game version 1.26.60 (else 1.26.70, 1.26.51)');
    expect(versionOrderText(['1.26.60'], undefined)).toBe('game version 1.26.60');
  });
});
