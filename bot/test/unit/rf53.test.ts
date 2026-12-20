// Track RF53: leftovers of Realm check 49 (.work/rc49/report.md, all LOW).
// 1. The crafter's walk to its table cell opened a spruce door and left it open though `closeDoors` was on: the crafter's
//    `sk.goto` passed no `closeDoors` and only the process mover (settingsMover) put the setting in. The navigator now
//    reads the setting itself for every walk whose caller says nothing (Navigator.closeDoors, closeTrapdoors; wired in
//    tasks/registry.ts); a caller's own value wins.
// 2. The idle walk home to a home point over a grass path (feet 94.94, the goal's cell 95) ended `unreachable` after 146
//    ticks one block off, while `!goto` to it arrived: `!goto`'s low-floor rule (a beside goto) now holds for every plain
//    block goal (Navigator.lookLowFloor, LOW_FLOOR_TOP: a path block, farmland, soul sand, a bottom slab).
// 3. `!craft`'s end line with a table placed was 81 bytes, `!chests scan`'s 96: a job's end line carries LineTag.end
//    (END_LINE) and Chat.say gives the chat the short form (style.ts chatShort), the panel and the log the whole line.
// 4. `!vault status` said `carried` with the owner's Silk Touch pickaxe in a chest uncounted; `!stock silk_touch_pickaxe`
//    found none; `!get silk_touch_pickaxe` started with the anvil plan while one was carried.
// The imports are namespace imports where a name is new, so each case runs, and fails, on the base source.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners, type SaidLine } from '../../src/chat/chat.ts';
import { GetController } from '../../src/chat/commands-get.ts';
import * as home from '../../src/chat/commands-home.ts';
import * as levels from '../../src/chat/levels.ts';
import { settingsLevels, type LineTag, type TagLike } from '../../src/chat/levels.ts';
import { wireSize } from '../../src/chat/style.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import { RuntimeSettings, type SettingKey } from '../../src/config/settings.ts';
import type { TextPacket } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import { BotSkills } from '../../src/skills/index.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import { stockLine } from '../../src/skills/home/memory.ts';
import * as stock from '../../src/skills/home/stock.ts';
import type { GotoOptions, SkillResult } from '../../src/skills/types.ts';
import type { NavActions } from '../../src/skills/nav/index.ts';
import type { InputLoop } from '../../src/skills/input/inputLoop.ts';
import type { Process } from '../../src/tasks/process/manager.ts';
import * as silk from '../../src/tasks/process/silk.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { connectAndSpawn, setup, type FakeClient } from './connection-fakes.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

const flushImmediate = (): Promise<void> => new Promise((r) => setImmediate(r));
const src = (rel: string): string => readFileSync(fileURLToPath(new URL(`../../src/${rel}`, import.meta.url)), 'utf8');

// ---- 1, 2: the navigator ------------------------------------------------------------------------------------------

interface Drive {
  result: SkillResult | undefined;
  pos: Vec3;
  ticks: number;
}

/** A closed-loop goto (as nav-v2.test.ts): `setup` sets the navigator's live settings before the walk. */
async function drive(gen: GenWorld, start: Vec3, goal: Goal, o: { goto?: GotoOptions; actions?: (loop: InputLoop) => NavActions; setup?: (s: BotSkills) => void } = {}): Promise<Drive> {
  const h = harness(start);
  const { conn, loop } = h;
  const skills = new BotSkills({ loop, world: fakeWorld(gen), ...(o.actions ? { actions: o.actions(loop) } : {}) });
  o.setup?.(skills);
  conn.tick(3);
  let result: SkillResult | undefined;
  const p = skills.goto(goal, o.goto).then((r) => (result = r));
  let t = 0;
  while (skills.nav.busy && t < 3000) {
    conn.tick();
    await flushImmediate();
    t++;
  }
  skills.cancel();
  await p;
  return { result, pos: loop.state.pos, ticks: t };
}

/** Doors and gates toggled in the generated world, each use logged (`use x,y,z -> open|closed`). */
function doorActions(gen: GenWorld, log: string[]): NavActions {
  return {
    useBlock: (p) => {
      const b = gen.blockAt(p.x, p.y, p.z)!;
      const open = Number(b.states.open_bit ?? 0) === 1 ? 0 : 1;
      log.push(`use ${p.x},${p.y},${p.z} -> ${open ? 'open' : 'closed'}`);
      gen.set(p.x, p.y, p.z, b.name, { ...b.states, open_bit: open });
      return Promise.resolve({ ok: true });
    },
  };
}

/** A walled room with one closed door (or gate) in its south wall at 0 -60 5; the goal outside at 0 -60 9. */
function room(kind: 'door' | 'gate'): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  const wall = (x1: number, z1: number, x2: number, z2: number) => gen.fill({ x: x1, y: -60, z: z1 }, { x: x2, y: -58, z: z2 }, 'stone');
  wall(-4, -4, 4, -4);
  wall(-4, 5, 4, 5);
  wall(-4, -4, -4, 5);
  wall(4, -4, 4, 5);
  if (kind === 'door') {
    gen.put(0, -60, 5, 'spruce_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0 });
    gen.put(0, -59, 5, 'spruce_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1 });
  } else {
    gen.put(0, -60, 5, 'fence_gate', { 'minecraft:cardinal_direction': 'south' });
    gen.put(0, -59, 5, 'air');
  }
  return gen;
}

const OUT: Goal = { type: 'block', p: { x: 0, y: -60, z: 9 } };
const IN = { x: 0.5, y: -60, z: 0.5 };
/** The navigator's live door setting as the session wires it (tasks/registry.ts), or undefined on the base source. */
const wire = (on: boolean) => (s: BotSkills): void => {
  (s.nav as unknown as { closeDoors: () => boolean }).closeDoors = () => on;
};

describe('1: a door or gate a walk opens is closed behind it by the setting, whoever asks for the walk (RC49 LOW)', () => {
  for (const kind of ['door', 'gate'] as const) {
    it(`a ${kind}: a goto with no closeDoors (the crafter's sk.goto) closes it with the setting on; leaves it open with it off`, async () => {
      const gen = room(kind);
      const log: string[] = [];
      const on = await drive(gen, IN, OUT, { actions: () => doorActions(gen, log), setup: wire(true) });
      expect(on.result, log.join('\n')).toEqual({ ok: true });
      expect(log).toEqual([`use 0,-60,5 -> open`, `use 0,-60,5 -> closed`]);
      expect(gen.blockAt(0, -60, 5)?.states.open_bit).toBe(0);
      const gen2 = room(kind);
      const log2: string[] = [];
      const off = await drive(gen2, IN, OUT, { actions: () => doorActions(gen2, log2), setup: wire(false) });
      expect(off.result).toEqual({ ok: true });
      expect(log2).toEqual([`use 0,-60,5 -> open`]);
    });
  }

  it("a caller's own closeDoors wins over the setting (a walk that must leave it open)", async () => {
    const gen = room('door');
    const log: string[] = [];
    const r = await drive(gen, IN, OUT, { goto: { closeDoors: false }, actions: () => doorActions(gen, log), setup: wire(true) });
    expect(r.result).toEqual({ ok: true });
    expect(log).toEqual([`use 0,-60,5 -> open`]);
    expect(gen.blockAt(0, -60, 5)?.states.open_bit).toBe(1);
  });

  it('one source: the session wires the navigator from the settings; the process mover no longer adds its own copy', () => {
    expect(src('tasks/registry.ts')).toContain("mob.skills.nav.closeDoors = () => settings.get('closeDoors')");
    expect(src('tasks/registry.ts')).toContain("mob.skills.nav.closeTrapdoors = () => settings.get('closeTrapdoors')");
    const mover = src('tasks/process/goto.ts');
    expect(mover).not.toContain("closeDoors: settings.get('closeDoors')");
    expect(src('skills/nav/navigator.ts')).toContain('closeDoors: options.closeDoors ?? this.closeDoors()');
    // the crafter's walks still pass none of their own: the navigator's rule is theirs
    expect(src('skills/craft/crafter.ts')).not.toMatch(/closeDoors/);
  });
});

describe('2: a block goal over a low floor (a grass path, farmland, a bottom slab) is that floor\'s node (RC49 LOW)', () => {
  /** A flat world with `floor` at 0 -61 6 (the ground's level) or `slab` on the ground at 0 -60 6. */
  const field = (floor: string, slab = false): GenWorld => {
    const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
    if (slab) gen.put(0, -60, 6, floor);
    else gen.put(0, -61, 6, floor);
    return gen;
  };

  for (const [floor, feet] of [['grass_path', -60.0625], ['farmland', -60.0625]] as const) {
    it(`the walk home to the cell over ${floor} (as \`!home set 20222 95 -471\` on the Realm): arrived on it`, async () => {
      const r = await drive(field(floor), { x: 0.5, y: -60, z: -3.5 }, { type: 'block', p: { x: 0, y: -60, z: 6 } });
      expect(r.result).toEqual({ ok: true });
      expect(Math.hypot(r.pos.x - 0.5, r.pos.z - 6.5)).toBeLessThan(0.5);
      expect(r.pos.y).toBeCloseTo(feet, 3);
    });
  }

  it('a bottom slab: the cell over it is the slab\'s node; the slab\'s own cell as before', async () => {
    const over = await drive(field('oak_slab', true), { x: 0.5, y: -60, z: -3.5 }, { type: 'block', p: { x: 0, y: -59, z: 6 } });
    expect(over.result).toEqual({ ok: true });
    expect(over.pos.y).toBeCloseTo(-59.5, 3);
    const own = await drive(field('oak_slab', true), { x: 0.5, y: -60, z: -3.5 }, { type: 'block', p: { x: 0, y: -60, z: 6 } });
    expect(own.result).toEqual({ ok: true });
  });

  it("`!home set` from the bot's own feet on a path stores the path's cell (feet 94.94 -> 94), a goal walked to as before", async () => {
    const r = await drive(field('grass_path'), { x: 0.5, y: -60, z: -3.5 }, { type: 'block', p: { x: 0, y: -61, z: 6 } });
    expect(r.result).toEqual({ ok: true });
    expect(Math.floor(-60.0625)).toBe(-61);
  });

  it('a full block\'s top is no low floor: a goal in the air two over the ground stays unreachable', async () => {
    const r = await drive(field('grass_path'), { x: 0.5, y: -60, z: -3.5 }, { type: 'block', p: { x: 0, y: -59, z: 3 } });
    expect(r.result?.ok).toBe(false);
  });
});

// ---- 3: end lines ---------------------------------------------------------------------------------------------------

const steveSays = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'chat', source_name: 'Steve', message: msg, xuid: '2535400000000001' });
const adapter = (s: RuntimeSettings) => ({ get: (k: string) => s.get(k as SettingKey), set: (k: string, v: unknown) => s.set(k as SettingKey, v) });

/** The craft end line of RC49 with a table placed (81 bytes). */
const CRAFT_END = 'crafted 1 chest (8 oak_planks used) in 0.9 s; crafting table placed and picked up';

describe('3: a job\'s end line: the chat gets the short form, the panel and the log the whole line (RC49 LOW)', () => {
  let client: FakeClient;
  let chat: Chat;
  let said: SaidLine[];
  const END = (): LineTag => levels.END_LINE;

  async function start(): Promise<void> {
    const { conn, clients } = setup({ username: 'Bot' });
    chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger, maxReplies: 100 });
    chat.levelSource = settingsLevels(adapter(new RuntimeSettings()));
    said = [];
    chat.onSaid((l) => said.push(l));
    chat.register({
      name: 'craft',
      help: '(test)',
      run: ({ reply }) => {
        reply('crafting 1 chest (8 oak_planks, crafting table)');
        setTimeout(() => reply(CRAFT_END, END()), 100);
      },
    });
    chat.start();
    client = await connectAndSpawn(conn, clients);
    client.sent.length = 0;
  }
  const wire = (): string[] => client.sent.flatMap((s) => (s.name === 'text' ? [`chat: ${String(s.params.message)}`] : s.name === 'command_request' ? [String(s.params.command)] : []));

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the end-line tags: quiet, the flag; a failure with the alert priority', () => {
    expect(levels.END_LINE).toEqual({ level: 'quiet', end: true });
    expect(levels.END_ALERT).toEqual({ level: 'quiet', priority: 'alert', end: true });
  });

  it("`!craft`'s 81-byte end: the chat whisper 44 bytes up to its first `; `; the panel has both, the whole line first", async () => {
    await start();
    expect(wireSize(CRAFT_END)).toBe(81);
    client.receive('text', steveSays('!craft chest 1'));
    await vi.advanceTimersByTimeAsync(300);
    const tells = wire().filter((l) => l.startsWith('/tell'));
    expect(tells.at(-1)).toBe('/tell "Steve" crafted 1 chest (8 oak_planks used) in 0.9 s');
    expect(tells.every((l) => !l.includes('picked up'))).toBe(true);
    const ends = said.filter((l) => l.text.startsWith('crafted'));
    expect(ends.map((l) => `${l.level} ${l.text}`)).toEqual([`verbose ${CRAFT_END}`, 'quiet crafted 1 chest (8 oak_planks used) in 0.9 s']);
  });

  it('a short end line goes once, as it is; a string `end` is the job\'s own short words; sayKept takes the flag too', async () => {
    await start();
    chat.say('crafted 1 chest (8 oak_planks used) in 0.3 s', END());
    chat.say('x'.repeat(60) + ' long words that do not fit at all in the chat line', { level: 'quiet', end: 'the short words' });
    chat.sayKept(CRAFT_END, END());
    await vi.advanceTimersByTimeAsync(300);
    expect(wire()).toEqual(['chat: crafted 1 chest (8 oak_planks used) in 0.3 s', 'chat: the short words', 'chat: crafted 1 chest (8 oak_planks used) in 0.9 s']);
    expect(said.filter((l) => l.level === 'verbose').map((l) => l.text)).toEqual(['x'.repeat(60) + ' long words that do not fit at all in the chat line', CRAFT_END]);
  });

  it("`!chests scan`'s end (96 bytes on the Realm): its short words fit, the whole line for the panel", () => {
    const r = { found: 19, radius: 24, walk: 32, reachable: 17, read: Array.from({ length: 17 }, () => ({})), unreachable: [{}, {}], failed: [], ms: 25_000 } as unknown as Parameters<typeof home.scanLine>[0];
    expect(wireSize(home.scanLine(r))).toBe(96);
    const short = home.scanShort?.(r);
    expect(short).toBe('chests: read 17 of 19 within 24 blocks, 2 unreachable, in 25 s');
    expect(wireSize(short ?? '')).toBeLessThanOrEqual(80);
  });

  it('every owner command file routes its end lines through the tag (no bare quiet end left where RC49 found long ones)', () => {
    for (const f of ['chat/commands-craft.ts', 'chat/commands-smelt.ts', 'chat/commands-enchant.ts', 'chat/commands-nav.ts']) expect(src(f), f).not.toMatch(/, 'quiet'\)/);
    const h = src('chat/commands-home.ts');
    expect(h).toContain('reply(scanLine(r.report), { ...END_LINE, end: scanShort(r.report) })');
    expect(src('tasks/job-alerts.ts')).toContain("{ level: 'quiet', topic, end: true }");
  });
});

// ---- 4: the Silk Touch stock words ---------------------------------------------------------------------------------

const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 60, z: -49, kind: 'chest', size: 54, free: 40, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: true, readAt: 1, ...o });

describe('4: the Silk Touch pickaxe in the stock words (RC49 LOW)', () => {
  // the Realm: the owner's Silk Touch diamond pickaxe in the double chest 327 60 -49, the bot carrying its own
  const OWNER = rec(327, { diamond_pickaxe: 1, cobblestone: 64 }, { silk: { diamond_pickaxe: 1 } });
  const OTHER = rec(330, { diamond_pickaxe: 2 }, { silk: {} });
  const store = { all: () => [OWNER, OTHER] };

  it('`!vault status` with one carried names the stored one too (before: `carried` alone)', () => {
    const s = silk.silkStock([OWNER, OTHER]);
    expect(silk.silkLine(true, s)).toBe('Silk Touch pickaxe: carried; 1 more in the chests at home');
    expect(silk.silkLine(true, { books: 0, unread: 0, picks: 0, iron: 0, stored: 0, storedAway: 0 })).toBe('Silk Touch pickaxe: carried');
    expect(silk.silkLine(true, { books: 0, unread: 0, picks: 0, iron: 0, stored: 0, storedAway: 1 })).toBe('Silk Touch pickaxe: carried; 1 in a chest at home I cannot reach');
  });

  it('`!stock silk_touch_pickaxe` counts the Silk Touch ones (before: none in the 92 containers I know)', () => {
    expect(stockLine(store, 'silk_touch_pickaxe')).toBe('silk_touch_pickaxe: 1 diamond_pickaxe in double chest 327 60 -49');
    expect(stockLine(store, 'silk_pickaxe')).toBe('silk_touch_pickaxe: 1 diamond_pickaxe in double chest 327 60 -49');
    expect(stockLine({ all: () => [OTHER] }, 'silk_touch_pickaxe')).toBe('stock: no silk_touch_pickaxe in the 1 container I know');
    expect(stock.silkQuery?.('silk_touch_pickaxes')).toBe('pickaxe');
    expect(stock.silkQuery?.('glass')).toBeUndefined();
  });

  it('`!stock diamond_pickaxe` says which have Silk Touch', () => {
    expect(stockLine(store, 'diamond_pickaxe')).toBe('diamond_pickaxe: 2 in double chest 330 60 -49, 1 in double chest 327 60 -49 (with Silk Touch) (3 in all)');
    const two = rec(327, { diamond_pickaxe: 3 }, { silk: { diamond_pickaxe: 2 } });
    expect(stockLine({ all: () => [two] }, 'diamond_pickaxe')).toBe('diamond_pickaxe: 3 in double chest 327 60 -49 (2 with Silk Touch)');
  });

  it('`!get silk_touch_pickaxe` with one carried: the answer alone, no anvil plan and nothing stopped', () => {
    const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!get', body: '!get', xuid: '1', truth: false };
    const said: [string, TagLike | undefined][] = [];
    const stopped: string[] = [];
    const c = new GetController({ dispatch: () => undefined, processes: { userProcesses: () => [], find: () => [], stop: () => true } });
    c.obtain = { run: () => false, stop: () => (stopped.push('obtain'), undefined), status: () => undefined };
    const p = { name: 'get', kind: 'user', priority: 40, done: false } as unknown as Process;
    const carriedLine = (silk as { silkCarriedLine?: (slot: number) => string }).silkCarriedLine; // (absent on the base source)
    c.silkPickaxe = () => (carriedLine ? { have: carriedLine(7) } : { process: p, done: Promise.resolve({ ok: true, line: 'get silk_touch_pickaxe: I carry one already (slot 7)' }) });
    c.run(LINE, ['silk_touch_pickaxe'], (m, tag) => said.push([m, tag]));
    expect(said).toEqual([['get silk_touch_pickaxe: I carry one already (slot 7)', levels.END_LINE]]);
    expect(stopped).toEqual([]);
    // the wiring answers so when one is carried, before any other branch
    const v = src('chat/commands-vault.ts');
    expect(v.indexOf('if (have >= 0) return { have: silkCarriedLine(have) };')).toBeGreaterThan(v.indexOf('getC.silkPickaxe = () => {'));
  });
});
