// Track RF54: leftovers of Realm check 50.
//   1 (MED) a failed job's end line in the game chat lost its why: RF52's short form cut `mine emerald_ore: failed: got 0
//     of 1 emerald_ore: the emerald_ore I know near is left alone: inside the protected area round home` at 80 bytes
//     after `the emerald_ore I know near...`. The short form of a failure keeps the why (chat/style.ts failShort): the
//     counts and the subject said again go first, the reason stays; a job's own short words still win.
//   2 (LOW) a farm run walked 31 s to a field chest a run before had found full: the farm's chest choice now skips a chest
//     a run found full for the items it had no room for (the farmland record keeps them) and one the home memory holds
//     full, until it is read again with room.
//   3 (LOW) `!chests scan` at home: 92 of 182 containers `unreachable`, about 70 of them the back halves of a storage wall two
//     chests deep (a front chest with a chest beside it and one behind it got no partner); the scan pairs the halves by
//     the chest's block entity (`pairx`/`pairz`) and its short line says the containers left for the chore.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners } from '../../src/chat/chat.ts';
import { mineEndLine } from '../../src/chat/commands-farm.ts';
import { exploreEndLine } from '../../src/chat/commands-explore.ts';
import * as home from '../../src/chat/commands-home.ts';
import { END_ALERT, END_LINE, settingsLevels } from '../../src/chat/levels.ts';
import * as style from '../../src/chat/style.ts';
import { chatShort, CHAT_END_BYTES, wireSize } from '../../src/chat/style.ts';
import { RuntimeSettings, type SettingKey } from '../../src/config/settings.ts';
import type { TextPacket } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import type { Explorer } from '../../src/skills/explore/explorer.ts';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { FarmTask, type FarmChestRecord, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../src/skills/farm/farmer.ts';
import * as discovery from '../../src/skills/home/discovery.ts';
import * as logistics from '../../src/skills/home/logistics.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { findPath, locateNode, NavGrid, TICKS } from '../../src/skills/nav/index.ts';
import type { MineTask } from '../../src/skills/mine/miner.ts';
import { silkByTable } from '../../src/tasks/process/silk-table.ts';
import { chestKey } from '../../src/world/cache/chests.ts';
import { FarmlandMemory } from '../../src/world/cache/farmland.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { connectAndSpawn, setup, type FakeClient } from './connection-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome } from './skills/home-fakes.ts';

// ---- 1: a failed job's end line keeps its why in chat ------------------------------------------------------------------

/** The Realm's mine job: one emerald ore known, inside the protected area round home. */
const emeraldJob = (): MineTask =>
  ({
    quotas: [],
    names: new Set(['emerald_ore', 'deepslate_emerald_ore']),
    opts: { block: 'emerald_ore', count: 1 },
    state: 'none_left',
    stats: { mined: 0, unsafe: [{ why: 'protected_area', p: { x: 335, y: 40, z: -52 } }], skipped: [], rounds: 0, exploreBlocks: 0 },
    lastError: undefined,
  }) as unknown as MineTask;

const EMERALD = 'mine emerald_ore: failed: got 0 of 1 emerald_ore: the emerald_ore I know near is left alone: inside the protected area round home';

/**
 * Every routed command's failure lines as the jobs say them (the Realm's log and the line builders), with words of the
 * why the chat's short form must keep. The table is the list the brief asked for: each fits CHAT_END_BYTES with its why.
 */
const FAILURES: [string, string, string][] = [
  ['!mine (protected area)', EMERALD, 'inside the protected area round home'],
  ['!mine (worn pickaxe)', 'mine coal_ore: failed: got 0 of 100 coal_ore: the pickaxe is worn out (stone_pickaxe 6 left, stone_pickaxe 10 left, stone_pickaxe 10 left, stone_pickaxe 2 left, stone_pickaxe 0 left...)', 'the pickaxe is worn out'],
  ['!get (mine none known)', 'mine deepslate: failed: got 0 of 3 deepslate: no more deepslate known near: explore further, or mine elsewhere', 'no more deepslate known near'],
  ['!mine (no pickaxe)', 'mine emerald_ore: failed: got 0 of 1 emerald_ore: no pickaxe that can mine emerald_ore is carried or at home (an iron one or better)', 'no pickaxe that can mine'],
  ['!fly (corridor)', 'fly: the corridor to home failed: the walk leg to 343 58 -53 failed (unreachable), and the plan from here is the same way (walk 69, walk 4); 0 rockets, 0 cruises, 0 underground, 2 walks, 1 re-plan, 17.7 s', '(unreachable)'],
  ['!fly (glide lost)', 'fly: the glide was lost (the elytra is at its last use: it is broken) in the air near 120 90 -40; I fell; 2 rockets, 1 cruise, 0 underground, 0 walks, 0 re-plans, 41.2 s', 'the elytra is at its last use'],
  ['!goto (held back)', 'goto: failed: the server kept moving the bot back (the server held me at 614,62,63: 20 corrections in a row over 35 s with no step forward)', 'the server kept moving the bot back'],
  ['!goto (stopped short)', "goto: stopped short (7.5 blocks from the goal's cell 2328,72,3068 (air): the rest needs a built block broken, and a goto breaks no built block)", 'the rest needs a built block broken'],
  ['!mend (no source)', 'mend: nothing mended in 2 s; stopped: no source of experience: needs fuel (coal, charcoal, planks or logs) for the smelt, or a coal, lapis, redstone, diamond or quartz ore the bot has seen near with a pickaxe', 'no source of experience'],
  ['!fill (undo)', "fill: failed: what is there could not be saved for !undo (that place is not loaded: !goto near it (commands.generic.outOfWorld)); nothing was changed", 'could not be saved for !undo'],
  ['!light', "light: failed: 19909 118 -403 to 19990 167 -327: no torch placed in 4 s; 50 spawn spots still dark (5 out of reach on foot: `instant` places them if I am op'd)", 'no torch placed'],
  ['nethertrip', 'nethertrip: failed: stopped by the owner; 3 elytra stay in the chests at home: I take them back first', 'stopped by the owner'],
  ['job alert (queue)', 'ask #1: job #25 !goto old_mine failed (no waypoint "old_mine" (!wp list)): retry it, go on with the next, or pause the queue? !answer 1 retry|next|stop (!yes retry, !no next); in 5 min 0 s: next', 'no waypoint'],
  ['!get obsidian (lava)', 'get obsidian: 0/1 got (1 made from lava, 0 dug) in 3 s; no more still lava with a safe place to pour from', 'no more still lava'],
  ['!get silk_touch_pickaxe', 'get silk_touch_pickaxe: making the enchanting table and its bookshelves failed (crafting 1 enchanting_table made 0 (no table))', 'no table'],
  ['!enchant', 'enchant: could not get to the enchanting table at 2320 65 3008: no way of 35 blocks or less gets there: clear a way to it, or bring me closer', 'no way'],
  ['!explore', 'explore r=64: 12 cells visited (3 unreachable), 4 new chunks cached; remembered there: 0 ores, 1 forests, 0 herds, 2 containers; 1 min 2 s; failed: no standable start', 'no standable start'],
  ['job alert (end)', 'farm: failed: no chest near took the harvest (2 chests tried): the chests at 389 74 -63 and 340 66 -45 are full', 'no chest near took the harvest'],
];

describe("1: a failed or refused job's end line in chat keeps its why (RC50 MED)", () => {
  it('Realm 2026-12-20: `!mine emerald_ore` in the protected area: the chat says why (before: cut after `the emerald_ore I know near...`)', () => {
    expect(mineEndLine(emeraldJob())).toBe(EMERALD);
    expect(wireSize(EMERALD)).toBeGreaterThan(CHAT_END_BYTES);
    expect(chatShort(EMERALD)).toBe('mine emerald_ore: failed: inside the protected area round home');
  });

  it.each(FAILURES)('%s: the short form fits and keeps the why', (_what, full, why) => {
    const short = chatShort(full);
    expect(wireSize(short), short).toBeLessThanOrEqual(CHAT_END_BYTES);
    expect(short, short).toContain(why);
  });

  it("a job's own short words win over the rule; a line that fits goes whole; a success's short form is RF52's", () => {
    expect(chatShort(EMERALD, 'mine emerald_ore: none outside the protected area')).toBe('mine emerald_ore: none outside the protected area');
    expect(chatShort('mine stone: failed: got 0 of 3 stone: none near')).toBe('mine stone: failed: got 0 of 3 stone: none near');
    expect(chatShort('crafted 1 chest (8 oak_planks used) in 0.9 s; crafting table placed and picked up')).toBe('crafted 1 chest (8 oak_planks used) in 0.9 s');
    // the job's own words too long: cut at their end, never the whole line's
    const own = chatShort(EMERALD, `mine emerald_ore: ${'none here '.repeat(10)}`);
    expect(own.startsWith('mine emerald_ore: none here')).toBe(true);
    expect(wireSize(own)).toBeLessThanOrEqual(CHAT_END_BYTES);
  });

  it('`failShort` leaves a line with no failure in it to the head rules', () => {
    expect(style.failShort('chests: 19 within 24 blocks, 17 reachable within 32 path blocks, read 17, 2 unreachable, 1 forgotten, in 25 s')).toBeUndefined();
    expect(style.failShort('build: design castle: 120 of 400 parts done; out of oak_planks; !build resume carries on in 3 s')).toBeUndefined();
  });

  it("the explore's failure says its why after `; failed: `; `!put` with nothing put says why first", () => {
    const e = { summary: () => 'explore r=64: 12 cells visited (3 unreachable), 4 new chunks cached; remembered there: 0 ores, 1 forests, 0 herds, 2 containers; 1 min 2 s', lastError: 'no standable start' } as unknown as Explorer;
    expect(exploreEndLine(e, 'failed')).toMatch(/; failed: no standable start$/);
    const r = { ok: false, reason: 'it is full', at: { x: 322, y: 64, z: -56 }, block: 'minecraft:barrel', moved: {}, left: 64 };
    expect(logistics.putShort?.(r, '64 carrot')).toBe('put: no 64 carrot went in: it is full');
    expect(logistics.putShort?.({ ...r, ok: true, moved: { carrot: 64 }, left: 0 }, '64 carrot')).toBeUndefined();
  });

  it("the enchanting corner's failed make: its own short words with the innermost why (before: the generic cut)", async () => {
    const why = 'crafting 1 enchanting_table made 0 (no table)';
    const r = await silkByTable({ makeItems: () => Promise.resolve(why), log: silentLogger } as never, { ok: true, shelves: 15 } as never, { kind: 'corner' } as never, () => false);
    expect(r).toMatchObject({ ok: false, line: `get silk_touch_pickaxe: making the enchanting table and its bookshelves failed (${why})`, short: 'get silk_touch_pickaxe: the enchanting table was not made (no table)' });
    expect(chatShort(r.line, r.short)).toBe('get silk_touch_pickaxe: the enchanting table was not made (no table)');
  });

  describe('through the chat', () => {
    let client: FakeClient;
    let chat: Chat;
    const steveSays = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'chat', source_name: 'Steve', message: msg, xuid: '2535400000000001' });
    const adapter = (s: RuntimeSettings) => ({ get: (k: string) => s.get(k as SettingKey), set: (k: string, v: unknown) => s.set(k as SettingKey, v) });
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("the mine's failed end whispered to its asker with the why; the whole line first for the panel", async () => {
      const { conn, clients } = setup({ username: 'Bot' });
      chat = new Chat(conn, { owners: parseOwners(['Steve']), log: silentLogger, maxReplies: 100 });
      chat.levelSource = settingsLevels(adapter(new RuntimeSettings()));
      const said: string[] = [];
      chat.onSaid((l) => said.push(`${l.level} ${l.text}`));
      chat.register({ name: 'mine', help: '(test)', run: ({ reply }) => void setTimeout(() => reply(EMERALD, END_ALERT), 100) });
      chat.start();
      client = await connectAndSpawn(conn, clients);
      client.sent.length = 0;
      client.receive('text', steveSays('!mine emerald_ore 1'));
      await vi.advanceTimersByTimeAsync(300);
      const tells = client.sent.flatMap((s) => (s.name === 'command_request' ? [String(s.params.command)] : [])).filter((l) => l.startsWith('/tell'));
      expect(tells.at(-1)).toBe('/tell "Steve" mine emerald_ore: failed: inside the protected area round home');
      expect(said.filter((l) => l.includes('emerald_ore:'))).toEqual([`verbose ${EMERALD}`, 'quiet mine emerald_ore: failed: inside the protected area round home']);
      expect(END_LINE.end).toBe(true);
    });
  });
});

// ---- 2: the farm skips a chest remembered full -------------------------------------------------------------------------

/** A field of ripe carrots x 0..15, z 0..7; chest A 4 north of it (the near one), chest B 14 south of it. */
const A = { x: 8, y: -60, z: -4 };
const B = { x: 8, y: -60, z: 22 };
const CENTER = { x: 8, y: -60, z: 4 };
const START = { x: 8.5, y: -60, z: 9.5 };
function field(): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: -61, z: 0 }, { x: 15, y: -61, z: 7 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: 0, y: -60, z: 0 }, { x: 15, y: -60, z: 7 }, 'carrots', { growth: 7 });
  w.put(A.x, A.y, A.z, 'chest');
  w.put(B.x, B.y, B.z, 'chest');
  return w;
}

interface FarmSim {
  opened: string[];
  stored: Map<string, number>;
  log: string[];
  deps: FarmDeps;
}

/** The real FarmTask on a GenWorld with the real planner (Track PF1's harness); chests in `full` take nothing. */
function farmSim(w: GenWorld, known: FarmlandMemory, full: Set<string>, records: FarmChestRecord[] = []): FarmSim {
  const inv: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  const add = (name: string, n: number): void => {
    for (let left = n; left > 0; ) {
      let i = inv.findIndex((x) => x?.name === name && x.count < 64);
      if (i < 0) i = inv.findIndex((x) => !x);
      if (i < 0) return;
      const have = inv[i]?.count ?? 0;
      const put = Math.min(64 - have, left);
      inv[i] = { name, networkId: 1, count: have + put, metadata: 0 };
      left -= put;
    }
  };
  for (let i = 0; i < 35; i++) add('carrot', 64); // full but one slot: the first step is a deposit
  const s: FarmSim = { opened: [], stored: new Map(), log: [], deps: undefined as never };
  let pos = { ...START };
  let opened: string | undefined;
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: FarmPlanOptions & { from?: Vec3 | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { costs: { walk: TICKS.sprint }, ...(o.drops ? {} : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  s.deps = {
    skills: {
      goto: (goal, o) => {
        const r = plan(goal, { maxWay: o?.maxWay, drops: o?.avoidFarmlandDrops === false });
        if (r?.status !== 'found') return Promise.resolve({ ok: false, reason: 'unreachable' });
        const end = r.path[r.path.length - 1];
        if (end) pos = { x: end.x + 0.5, y: end.feet, z: end.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = at(p);
        w.set(p.x, p.y, p.z, 'air');
        if (b?.name === 'carrots' && Number(b.states.growth) >= 7) add('carrot', 3);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const item = String(o?.item);
        if (at({ ...p, y: p.y - 1 })?.name !== 'farmland' || at(p)?.name !== 'air') return Promise.resolve({ ok: false, reason: 'rejected' });
        const i = inv.findIndex((x) => x?.name === item);
        if (i < 0) return Promise.resolve({ ok: false, reason: 'no_item' });
        inv[i] = inv[i]!.count > 1 ? { ...inv[i]!, count: inv[i]!.count - 1 } : null;
        w.set(p.x, p.y, p.z, cropForSeed(item)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: (p) => {
        opened = key(p);
        s.opened.push(opened);
        return Promise.resolve({ ok: true, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: p } as never });
      },
      deposit: (_v, filter) => {
        if (full.has(opened!)) return Promise.resolve({ ok: false, reason: 'container_full', moved: {}, total: 0, requests: 1, errors: 0 });
        const moved: Record<string, number> = {};
        let total = 0;
        inv.forEach((i, j) => {
          if (!i || !filter(i)) return;
          moved[i.name] = (moved[i.name] ?? 0) + i.count;
          s.stored.set(opened!, (s.stored.get(opened!) ?? 0) + i.count);
          total += i.count;
          inv[j] = null;
        });
        return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
      },
      closeContainer: () => Promise.resolve(true),
      cancel: () => undefined,
    },
    plan: (goal, o?: FarmPlanOptions) => plan(goal, o ?? {}),
    stand: (x, y, z) => new NavGrid(w).stand(x, y, z),
    world: {
      blockAt: at,
      find: (pred, o) => {
        const out: { p: Vec3; d: number }[] = [];
        const r = Math.ceil(o.radius);
        const [cx, cy, cz] = [Math.floor(o.origin.x), Math.floor(o.origin.y), Math.floor(o.origin.z)];
        for (let y = Math.max(cy - r, w.minY); y <= Math.min(cy + r, w.maxY); y++)
          for (let z = cz - r; z <= cz + r; z++)
            for (let x = cx - r; x <= cx + r; x++) {
              const d = Math.hypot(x + 0.5 - o.origin.x, y + 0.5 - o.origin.y, z + 0.5 - o.origin.z);
              const b = d <= o.radius ? w.blockAt(x, y, z) : undefined;
              if (b && b.name !== 'air' && pred(b, { x, y, z })) out.push({ p: { x, y, z }, d });
            }
        return out.sort((a, b) => a.d - b.d).slice(0, o.max).map((e) => e.p);
      },
      inventory: { slots: inv, freeSlots: () => inv.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0), count: (n: string) => inv.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0) },
    },
    click: () => Promise.resolve({ ok: false, reason: 'no_effect' }),
    position: () => pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    known: () => known,
    chests: () => ({ near: (o: Vec3, radius: number) => records.filter((c) => Math.hypot(c.x + 0.5 - o.x, c.y + 0.5 - o.y, c.z + 0.5 - o.z) <= radius) }),
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  return s;
}

const runFarm = async (s: FarmSim): Promise<FarmTask> => {
  const f = new FarmTask(s.deps);
  await f.start({ center: CENTER, radius: 8, follow: true, route: true, say: () => undefined });
  return f;
};

describe('2: a farm run passes over a chest remembered full (RC50 LOW)', () => {
  const kA = `${A.x},${A.y},${A.z}`;
  const kB = `${B.x},${B.y},${B.z}`;

  it('Realm 2026-12-20: a run found the near chest full; the next run never walks to it (before: opened again, `container_full`)', async () => {
    const known = new FarmlandMemory();
    const full = new Set([kA]);
    const one = farmSim(field(), known, full);
    await runFarm(one);
    expect(one.opened[0]).toBe(kA); // the first run finds it full
    expect(one.stored.get(kB) ?? 0).toBeGreaterThan(2000);
    expect(known.chestRefused(A)).toMatchObject({ why: 'full', items: ['carrot'] });
    const two = farmSim(field(), known, full);
    await runFarm(two);
    expect(two.opened).not.toContain(kA);
    expect(two.opened[0]).toBe(kB);
    const said = two.log.filter((l) => l.startsWith(`farm: not the chest at ${A.x} ${A.y} ${A.z}`));
    expect(said).toHaveLength(1); // once a run
    expect(said[0]).toMatch(/\(full when a run opened it \d+ min ago, no room for carrot; skipped until it is read with room, or in \d+ h\)$/);
  });

  it('read again with room since (the home memory): chosen again', async () => {
    const known = new FarmlandMemory();
    known.refuseChest(A, 'full', undefined, ['carrot']);
    const read: FarmChestRecord = { ...A, kind: 'chest', size: 27, free: 20, contents: {}, room: { carrot: 1280 }, readAt: Date.now() + 1000 };
    const s = farmSim(field(), known, new Set(), [read]);
    await runFarm(s);
    expect(s.opened[0]).toBe(kA);
    expect(s.stored.get(kA) ?? 0).toBeGreaterThan(2000);
  });

  it('a chest the home memory holds full with no room for the harvest is passed over at once, said once', async () => {
    const rec: FarmChestRecord = { ...A, kind: 'chest', size: 27, free: 0, contents: { cobblestone: 1728 }, room: {}, readAt: Date.now() - 3 * 3600_000 };
    const s = farmSim(field(), new FarmlandMemory(), new Set(), [rec]);
    await runFarm(s);
    expect(s.opened).not.toContain(kA);
    expect(s.log.filter((l) => l.startsWith(`farm: not the chest at ${A.x} ${A.y} ${A.z} (remembered full when read 3 h ago, no room for carrot)`))).toHaveLength(1);
    // with room for carrots (a partial stack) it is used
    const part = farmSim(field(), new FarmlandMemory(), new Set(), [{ ...rec, room: { carrot: 40 } }]);
    await runFarm(part);
    expect(part.opened[0]).toBe(kA);
  });

  it('a full chest refused for other items is no refusal for these', async () => {
    const known = new FarmlandMemory();
    known.refuseChest(A, 'full', undefined, ['potato']);
    const s = farmSim(field(), known, new Set());
    await runFarm(s);
    expect(s.opened[0]).toBe(kA);
  });

  it('the refusal keeps its items and time in the farm file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf54-'));
    try {
      let t = 1_000_000;
      const a = new FarmlandMemory({ dir, now: () => t });
      a.refuseChest(A, 'full', undefined, ['carrot', 'potato']);
      await a.flush();
      t += 60_000;
      const b = new FarmlandMemory({ dir, now: () => t });
      expect(b.chestRefused(A)).toMatchObject({ why: 'full', at: 1_000_000, items: ['carrot', 'potato'] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- 3: `!chests scan`: double chests two deep ---------------------------------------------------------------------------

describe('3: a wall of chests two deep: the back halves are no containers of their own (RC50 LOW)', () => {
  const never = () => false;
  const found = (at: Vec3): PathResult => ({ status: 'found', path: [{ x: at.x, y: at.y, z: at.z + 2, feet: at.y, move: 'start', cost: 0 }, { x: at.x, y: at.y, z: at.z + 1, feet: at.y, move: 'walk' as const, cost: 1 }], cost: 1, expanded: 2, ms: 1, unknown: false, limited: false });
  const none: PathResult = { status: 'none', path: [{ x: 0, y: 0, z: 0, feet: 0, move: 'start', cost: 0 }], cost: 0, expanded: 50, ms: 1, unknown: false, limited: false };
  // fronts at z -3 (x -1..1), backs at z -4; -1 and 0 are doubles front to back, 1's are singles (no pair)
  const containers = {
    '-1,0,-3': { kind: 'chest', size: 54 },
    '-1,0,-4': { kind: 'chest', size: 54 },
    '0,0,-3': { kind: 'chest', size: 54 },
    '0,0,-4': { kind: 'chest', size: 54 },
    '1,0,-3': { kind: 'chest' },
    '1,0,-4': { kind: 'chest' },
  };
  const pairs: Record<string, { pairx: number; pairz: number; pairlead: number }> = {
    '-1,0,-3': { pairx: -1, pairz: -4, pairlead: 1 },
    '-1,0,-4': { pairx: -1, pairz: -3, pairlead: 0 },
    '0,0,-3': { pairx: 0, pairz: -4, pairlead: 1 },
    '0,0,-4': { pairx: 0, pairz: -3, pairlead: 0 },
  };
  const wall = (o: { entities?: boolean } = {}) => {
    const probed: string[] = [];
    const h = fakeHome({
      containers,
      inv: [],
      probe: (g) => {
        const p = (g as { p: Vec3 }).p;
        probed.push(chestKey(p));
        return Promise.resolve(p.z === -3 ? found(p) : none);
      },
      ...(o.entities === false ? {} : { blockEntityAt: (p: Vec3) => pairs[chestKey(p)] }),
    });
    h.settings.set('homeChestWalk', '32');
    return { h, probed };
  };

  it('chestPairOf: the block entity names the other half beside it, of the same kind', () => {
    const at = (p: Vec3) => (chestKey(p) in containers ? { name: 'chest', stateId: 1, states: {}, hardness: 2.5, solid: true, boxes: [] } : undefined);
    expect(discovery.chestPairOf?.((p) => pairs[chestKey(p)], at, { x: 0, y: 0, z: -3 }, 'chest')).toEqual({ x: 0, y: 0, z: -4 });
    expect(discovery.chestPairOf?.((p) => pairs[chestKey(p)], at, { x: 1, y: 0, z: -3 }, 'chest')).toBeUndefined();
    expect(discovery.chestPairOf?.(() => ({ pairx: 5, pairz: 5 }), at, { x: 0, y: 0, z: -3 }, 'chest')).toBeUndefined(); // not beside it
    expect(discovery.chestPairOf?.((p) => pairs[chestKey(p)], at, { x: 0, y: 0, z: -3 }, 'barrel')).toBeUndefined();
  });

  it('the scan: 4 containers, the back halves neither probed nor unreachable; only the single behind is (before: 6, 3 unreachable)', async () => {
    const { h, probed } = wall();
    const r = await h.logistics.scan(never, { force: true, retry: true });
    expect(r).toMatchObject({ ok: true, found: 4, reachable: 3 });
    expect(r.unreachable!.map((u) => chestKey(u.p))).toEqual(['1,0,-4']);
    expect([...new Set(probed)].sort()).toEqual(['-1,0,-3', '0,0,-3', '1,0,-3', '1,0,-4']); // (the back halves never)
    expect(h.memory.get({ x: 0, y: 0, z: -3 })).toMatchObject({ size: 54, partner: { x: 0, y: 0, z: -4 } });
    expect(h.memory.get({ x: 0, y: 0, z: -4 })).toBeUndefined();
    expect(home.scanLine(r)).toMatch(/^chests: 4 within 16 blocks, 3 reachable within 32 path blocks, read 3, 1 unreachable/);
  });

  it('without block entities the scan is as before (no pairs made up)', async () => {
    const { h } = wall({ entities: false });
    const r = await h.logistics.scan(never, { force: true, retry: true });
    expect(r.found).toBe(6);
    expect(r.unreachable!.map((u) => chestKey(u.p)).sort()).toEqual(['-1,0,-4', '0,0,-4', '1,0,-4']);
  });

  it("`!chests scan`'s short line says the ones left for the chore (Realm: 64 read of 182, 26 left unsaid)", () => {
    const r = { found: 182, radius: 24, walk: 32, reachable: 90, read: Array.from({ length: 64 }, () => ({})), pending: Array.from({ length: 26 }, () => ({})), unreachable: Array.from({ length: 92 }, () => ({})), failed: [], ms: 49_000 } as unknown as Parameters<typeof home.scanLine>[0];
    const short = home.scanShort(r);
    expect(short).toBe('chests: read 64 of 182 within 24 blocks, 26 read later, 92 unreachable, in 49 s');
    expect(wireSize(short)).toBeLessThanOrEqual(CHAT_END_BYTES);
    expect(home.scanLine(r)).toContain('read 64 (26 pending: the home chore reads them next)');
  });
});
