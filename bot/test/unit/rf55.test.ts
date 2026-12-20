// Track RF55 (Realm check 51 leftovers): 1 the farm's chest by its walk, not the straight line; 2 a container open waits
// for a bite under way; 3 reason codes and rule names in words in a player's line, `!goto <unknown>` with its head; 4 the
// goto's why searches skip a rule that alone leaves the goal closed off; 5 one skip line per double chest.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners } from '../../src/chat/chat.ts';
import { CODE_WORDS, codeWords } from '../../src/chat/code-words.ts';
import { registerNavChat } from '../../src/chat/commands-nav.ts';
import { registerHardeningCommands } from '../../src/chat/commands.ts';
import type { TextPacket } from '../../src/connection/types.ts';
import { silentLogger } from '../../src/log.ts';
import { ChestSkill } from '../../src/skills/container/chest.ts';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { FarmTask, type FarmChestRecord, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../src/skills/farm/farmer.ts';
import type { BenchWorld } from '../../src/skills/nav/bench/worlds.ts';
import { V, Vox } from '../../src/skills/nav/bench/vox.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { findPath, locateNode, NavGrid, TICKS } from '../../src/skills/nav/index.ts';
import type { NavGotoOptions } from '../../src/skills/nav/navigator.ts';
import { causeWords, ruleTagShort, RULE_WORDS } from '../../src/skills/nav/reach.ts';
import { putLine } from '../../src/skills/home/logistics.ts';
import type { SkillResult } from '../../src/skills/types.ts';
import { lineState } from '../../src/tasks/process/result.ts';
import { WaypointStore } from '../../src/waypoints/store.ts';
import { Containers } from '../../src/world/containers.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { connectAndSpawn, setup, type FakeClient } from './connection-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome } from './skills/home-fakes.ts';
import { runPair } from './skills/reach-sim.ts';
import { recordedLogin } from './world/helpers.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const notes: string[] = [];
const note = (s: string): void => {
  notes.push(s);
  console.log(`RF55 ${s}`);
};

// ---- the farm on a GenWorld with the real planner (PF1's farmSim, with the walks to chests measured) ----------------

interface FarmSim {
  inv: (ItemStack | null)[];
  stored: Map<string, Map<string, number>>;
  log: string[];
  /** the blocks of each walk to a chest (a getToBlock goal), in order. */
  chestWalks: { at: string; blocks: number }[];
  deps: FarmDeps;
}

function farmSim(w: GenWorld, start: Vec3, memory?: FarmChestRecord[]): FarmSim {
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
  const s: FarmSim = { inv, stored: new Map(), log: [], chestWalks: [], deps: undefined as never };
  let pos = { ...start };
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
        if (goal.type === 'getToBlock') s.chestWalks.push({ at: key(goal.p), blocks: r.blocks ?? 0 });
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
        return Promise.resolve({ ok: true, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: p } as never });
      },
      deposit: (_v, filter) => {
        const moved: Record<string, number> = {};
        let total = 0;
        const into = s.stored.get(opened!) ?? new Map<string, number>();
        s.stored.set(opened!, into);
        inv.forEach((i, j) => {
          if (!i || !filter(i)) return;
          moved[i.name] = (moved[i.name] ?? 0) + i.count;
          into.set(i.name, (into.get(i.name) ?? 0) + i.count);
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
    ...(memory ? { chests: () => ({ near: (o: Vec3, r: number) => memory.filter((c) => Math.hypot(c.x + 0.5 - o.x, c.y + 0.5 - o.y, c.z + 0.5 - o.z) <= r) }) } : {}),
    click: () => Promise.resolve({ ok: false, reason: 'no_effect' }),
    position: () => pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  return s;
}

/** A field of ripe carrots x 0..15, z 0..7 (farmland -61), the bot south of it. */
function field(): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: -61, z: 0 }, { x: 15, y: -61, z: 7 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: 0, y: -60, z: 0 }, { x: 15, y: -60, z: 7 }, 'carrots', { growth: 7 });
  return w;
}
const START = { x: 8.5, y: -60, z: 9.5 };
const CENTER = { x: 8, y: -60, z: 4 };

// ---- 1 --------------------------------------------------------------------------------------------------------------

/** Chest A 16 off north in a stone yard open to the north only (a walk round it of about 30); chest B 17 off south in the open. */
const A = { x: 8, y: -60, z: -7 };
const B = { x: 8, y: -60, z: 26 };
function yardField(): GenWorld {
  const w = field();
  w.fill({ x: 3, y: -60, z: -12 }, { x: 13, y: -58, z: -3 }, 'stone');
  w.fill({ x: 4, y: -60, z: -11 }, { x: 12, y: -58, z: -4 }, 'air');
  w.fill({ x: 8, y: -60, z: -12 }, { x: 8, y: -58, z: -12 }, 'air'); // the yard's gate, on the far side
  w.put(A.x, A.y, A.z, 'chest');
  w.put(B.x, B.y, B.z, 'chest');
  return w;
}

describe('1: the farm chooses its chest by the walk, not the straight line (RC51 LOW 3)', () => {
  it('Realm 2026-12-20: a chest nearer in a line behind a long way round, another a short walk off: every deposit goes to the short walk (before: the one nearer in a line)', async () => {
    const s = farmSim(yardField(), START);
    const line = (p: Vec3) => Math.hypot(p.x + 0.5 - START.x, p.z + 0.5 - START.z);
    expect(line(A)).toBeLessThan(line(B)); // A is the nearer in a line
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 8, follow: true, route: true, say: () => undefined });
    const walks = s.chestWalks.map((c) => `${c.at} ${c.blocks.toFixed(1)}`);
    note(`1: ${end}; chest walks ${walks.join(', ')}; ${s.log.filter((l) => /chests by walk|using the chest/.test(l)).join(' | ')}`);
    expect(end).toBe('done');
    expect(s.log).toContain('farm: using the chest at 8 -60 26');
    expect(s.log.find((l) => l.startsWith('farm: chests by walk from 8 -60 9: '))).toMatch(/8 -60 -7 16 off, a walk of (\d+); 8 -60 26 17 off, a walk of (\d+)/);
    const m = /8 -60 -7 16 off, a walk of (\d+); 8 -60 26 17 off, a walk of (\d+)/.exec(s.log.find((l) => l.startsWith('farm: chests by walk'))!)!;
    expect(Number(m[1])).toBeGreaterThan(2 * Number(m[2])); // the yard's chest is the long walk
    expect(s.stored.has('8,-60,-7')).toBe(false);
    expect(s.stored.get('8,-60,26')?.get('carrot') ?? 0).toBeGreaterThan(2000);
    expect(s.chestWalks.every((c) => c.at === '8,-60,26')).toBe(true);
  });

  it('without a planner the choice is the straight line, as before', async () => {
    const s = farmSim(yardField(), START);
    const { plan: _p, ...deps } = s.deps;
    const f = new FarmTask(deps);
    await f.start({ center: CENTER, radius: 8, follow: true, route: false, maxRounds: 1, say: () => undefined });
    expect(s.log).toContain('farm: using the chest at 8 -60 -7');
  });

  it('the chests the run stored in near the field are weighed too (the trip home stored in one by the field)', () => {
    const fsrc = src('skills/farm/farmer.ts');
    expect(fsrc).toMatch(/this\.d\.plan \? this\.byWalk\(\[\.\.\.found, \.\.\.follow, \.\.\.this\.storedNear\(\)\]\)/);
  });
});

// ---- 2 --------------------------------------------------------------------------------------------------------------

describe('2: a container open waits for a bite under way, and no bite starts while it runs (RC51 LOW 4)', () => {
  const fakeSource = { on: () => () => undefined, queue: () => undefined } as never;

  it('Containers.opener: the open goes after the bite, `opening` holds while it runs', async () => {
    const c = new Containers(fakeSource, {} as never);
    const order: string[] = [];
    let biting = true;
    c.openGate = {
      busy: () => biting,
      wait: async () => {
        order.push('wait');
        await Promise.resolve();
        biting = false;
        order.push('bite done');
      },
    };
    const r = await c.opener(() => {
      order.push(`open (opening ${c.opening})`);
      return Promise.resolve('opened');
    });
    expect(r).toBe('opened');
    expect(order).toEqual(['wait', 'bite done', 'open (opening true)']);
    expect(c.opening).toBe(false);
    // no bite under way: no wait
    order.length = 0;
    await c.opener(() => Promise.resolve(order.push('open')));
    expect(order).toEqual(['open']);
  });

  it("the chest skill's open goes through it (and a cooker's and a crafting table's)", async () => {
    let through = 0;
    const containers = { opener: <T,>(fn: () => Promise<T>) => (through++, fn()) } as never;
    const chest = new ChestSkill({ source: fakeSource, loop: { state: { ready: false } } as never, world: {} as never, containers });
    expect(await chest.open({ x: 0, y: 0, z: 0 })).toEqual({ ok: false, reason: 'not_ready' });
    expect(through).toBe(1);
    expect(src('skills/food/cook.ts')).toMatch(/c\.opener \? c\.opener\(\(\) => this\.openNow\(pos\)\) : this\.openNow\(pos\)/);
    expect(src('skills/craft/crafter.ts')).toMatch(/table && c\.opener \? c\.opener\(\(\) => this\.openNow\(table\)\) : this\.openNow\(table\)/);
  });

  it("the survival kit sets the gate to its bite and starts no automatic bite while an open runs", () => {
    const k = src('skills/survival/index.ts');
    expect(k).toMatch(/deps\.containers\.openGate = this\.openGate;/);
    expect(k).toMatch(/busy: \(\) => this\.eater\.busy,/);
    expect(k).toMatch(/othersWindow\(this\.d\.containers\.open, performance\.now\(\)\) \|\| \(this\.d\.containers\.opening \?\? false\)/);
  });
});

// ---- 3 --------------------------------------------------------------------------------------------------------------

const consoleSay = (msg: string): TextPacket => ({ needs_translation: false, category: 'authored', type: 'announcement', source_name: 'Server', message: `[Server] ${msg}`, xuid: '' });

describe('3: reason codes and rule names in words in a player\'s line (RC51 LOW 1, 2, 6)', () => {
  let client: FakeClient;
  let chat: Chat;
  let result: SkillResult;

  async function start(): Promise<void> {
    const { conn, clients } = setup({ username: 'Bot' });
    chat = new Chat(conn, { owners: parseOwners([]), log: silentLogger, maxReplies: 100 });
    result = { ok: true };
    registerNavChat(chat, { store: new WaypointStore(), position: () => ({ x: 1.5, y: -60, z: 2.5 }), walk: (_g: NavGoal, _o: NavGotoOptions) => Promise.resolve(result) });
    registerHardeningCommands(chat, { health: () => ({ health: 20, deaths: 0, dead: false }), goto: () => Promise.resolve({ ok: false, reason: 'old goto' }), position: () => undefined });
    chat.start();
    client = await connectAndSpawn(conn, clients);
  }
  async function say(msg: string): Promise<string[]> {
    client.sent = [];
    client.receive('text', consoleSay(msg));
    await vi.advanceTimersByTimeAsync(60);
    return client.sentOf('text').map((p) => String(p.message));
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("Realm: `!put dirt 1 in x y z` into a full chest says `it is full` (before: `container_full`)", async () => {
    const stone = (): ItemStack => ({ name: 'stone', networkId: 1, count: 64, metadata: 0 });
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: Array.from({ length: 27 }, stone) } }, inv: [{ name: 'dirt', networkId: 2, count: 1, metadata: 0 }] });
    const r = await h.logistics.put(() => false, { x: 3, y: 0, z: 0 }, () => [{ slot: 0, count: 1, name: 'dirt' }]);
    expect(r.reason).toBe('it is full');
    expect(putLine(r, '1 dirt')).toBe('put: no 1 dirt went into the chest at 3 0 0: it is full');
  });

  it('any line with a reason code reaches the game in words; a `!say` text stays as typed', async () => {
    await start();
    const sent: string[] = [];
    client.sent = [];
    chat.say('put: no 1 dirt went into the chest at 1 2 3: container_full', 'quiet');
    chat.say('mine emerald_ore: skipped 1 block: protected_area', 'quiet');
    chat.say('craft: failed (no_table)', 'quiet');
    chat.say('a barrel? not_a_container:barrel', 'quiet');
    chat.say('container_full is my word', { to: 'chat', level: 'quiet' });
    await vi.advanceTimersByTimeAsync(60);
    sent.push(...client.sentOf('text').map((p) => String(p.message)));
    expect(sent.join('\n')).toContain('put: no 1 dirt went into the chest at 1 2 3: it is full');
    expect(sent.join('\n')).toContain('mine emerald_ore: skipped 1 block: in the base'); // (the item name kept)
    expect(sent.join('\n')).toContain('craft: failed (no table)');
    expect(sent.join('\n')).toContain('a barrel? barrel is no container');
    expect(sent.join('\n')).toContain('container_full is my word');
  });

  it('codeWords: whole codes only, never inside a longer word, a path or a tag', () => {
    expect(codeWords('deposited {} (container_full)')).toBe('deposited {} (it is full)');
    expect(codeWords('iron_ingot, no_items_here, x/no_item, rule:protected_area')).toBe('iron_ingot, no_items_here, x/no_item, rule:protected_area');
    expect(codeWords('next_to_liquid; gravity_above; inventory_full')).toBe('beside water or lava; under sand or gravel; my inventory is full');
  });

  it('guard: every reason code in bot/src has words, and no code word is an item name', () => {
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(new URL('../../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    const codes = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\breason: '([a-z]+(?:_[a-z]+)+)'/g)) codes.add(m[1]!);
    // (and every member of an exported `...Reason` union: BreakReason, EatReason, CraftReason ...)
    for (const f of files) for (const u of readFileSync(f, 'utf8').matchAll(/export type \w*Reason =([\s\S]*?);/g)) for (const m of u[1]!.matchAll(/'([a-z]+(?:_[a-z]+)+)'/g)) codes.add(m[1]!);
    expect(codes.size).toBeGreaterThan(100);
    expect([...codes].filter((c) => CODE_WORDS[c] === undefined)).toEqual([]);
    const items = new Set(recordedLogin().itemRegistry.itemstates.map((i) => i.name.replace(/^minecraft:/, '')));
    expect(items.size).toBeGreaterThan(500);
    expect(Object.keys(CODE_WORDS).filter((k) => items.has(k))).toEqual([]);
  });

  it("Realm: `!goto` into a glass pocket in the base: the game line says the rules' plain words, whole (before: `goto: unreachable (rule protected_area + built: no digging in the base...)`, cut)", async () => {
    const note = causeWords({ cls: 'rule', rules: ['protected_area', 'built'] });
    expect(note).toBe(`${RULE_WORDS.protected_area}; ${RULE_WORDS.built}`);
    expect(ruleTagShort('rule:protected_area+built')).toBe('no digging in the base; no breaking built blocks');
    expect(ruleTagShort('rule:falls')).toBeUndefined();
    expect(ruleTagShort('world')).toBeUndefined();
    await start();
    result = { ok: false, reason: 'unreachable', cause: 'rule:protected_area+built', note };
    const lines = await say('!goto 20211 95 -462');
    // (a console command's game copy gets the whole line first, then the chat's form: chat/style.ts endLines)
    expect(lines).toContain('goto: unreachable (no digging in the base (protectRadius); no breaking built blocks)');
    const end = 'goto: unreachable (no digging in the base; no breaking built blocks)';
    expect(lines).toContain(end);
    expect(Buffer.byteLength(end)).toBeLessThanOrEqual(80);
    expect(lines.join('\n')).not.toMatch(/protected_area|rule /);
  });

  it('`!goto <unknown waypoint>` answers with its `goto:` head, and the queue still reads it as a failure', async () => {
    await start();
    expect(await say('!goto nowhere_rc51')).toEqual(['goto: no waypoint "nowhere_rc51" (!wp list)']);
    expect(lineState('goto: no waypoint "nowhere_rc51" (!wp list)')).toBe('failed');
  });
});

// ---- 4 --------------------------------------------------------------------------------------------------------------

function flatVox(): Vox {
  const v = new Vox(48, 48);
  for (let x = 0; x < 48; x++)
    for (let z = 0; z < 48; z++) {
      v.set(x, -64, z, V.bedrock);
      for (let y = -63; y <= -62; y++) v.set(x, y, z, V.stone);
      v.set(x, -61, z, V.grass);
    }
  return v;
}

describe("4: the goto's why searches skip a rule that alone leaves the goal closed off (RC51 OBS / LOW 2)", () => {
  it('Realm: a goal in a glass pocket inside the base: the answer at once, `rule:protected_area+built`, with no single-rule search (before: 4 searches cut by their budget)', async () => {
    const v = flatVox();
    // the pocket: glass all round (floor, walls, roof) the goal's two cells, 6 blocks inside the base
    v.fill({ x: 29, y: -61, z: 23 }, { x: 31, y: -58, z: 25 }, V.glass);
    v.set(30, -60, 24, V.air);
    v.set(30, -59, 24, V.air);
    const w: BenchWorld = { cls: 'fixture', seed: 0, vox: v, loadRadius: 4, coarse: false, home: { x: 24, y: -60, z: 24 }, protectRadius: 24, pairs: [{ start: { x: 10, y: -60, z: 24 }, goal: { x: 30, y: -60, z: 24 }, tag: 'pocket' }] };
    const r = await runPair(w, w.pairs[0]!, new Map(), { speed: 1.25, timeoutTicks: 6000, allowBreak: true, allowPlace: true, logLines: 400 });
    const why = r.log.filter((l) => l.includes('why search'));
    note(`4: ${r.reply} (${r.cause}); ${r.ticks} ticks, ${r.wallMs} ms; ${why.length} why lines: ${why.map((l) => l.replace(/^.*goto: /, '')).join(' | ')}`);
    expect(r.ok).toBe(false);
    expect(r.cause).toBe('rule:protected_area+built');
    expect(r.reply).toBe('goto: unreachable (no digging in the base (protectRadius); no breaking built blocks)');
    // the every-rule search, then no single-rule search ran
    expect(why.filter((l) => /why search \([a-z_]+ lifted\): (found|partial|none)/.test(l))).toEqual([]);
    expect(why.filter((l) => l.includes('lifted): not needed, the goal stays closed off')).length).toBeGreaterThanOrEqual(2);
    expect(r.ticks).toBeLessThan(120);
  }, 300_000);
});

// ---- 5 --------------------------------------------------------------------------------------------------------------

describe('5: a chest kept out of the choice is said once per double chest (RC51 LOW 5)', () => {
  it('a double chest remembered full: one line naming both halves (before: one for each half)', async () => {
    const w = field();
    w.put(8, -60, -3, 'chest');
    w.put(9, -60, -3, 'chest');
    w.put(8, -60, 20, 'chest');
    const full = (x: number): FarmChestRecord => ({ x, y: -60, z: -3, kind: 'chest', size: 54, free: 0, contents: { stone: 3456 }, room: {}, readAt: Date.now() - 3 * 3600_000 });
    const s = farmSim(w, START, [full(8), full(9)]);
    const f = new FarmTask(s.deps);
    await f.start({ center: CENTER, radius: 8, follow: true, route: false, maxRounds: 1, say: () => undefined });
    const lines = s.log.filter((l) => l.startsWith('farm: not the chest at'));
    note(`5: ${lines.join(' | ')}`);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^farm: not the chest at (8|9) -60 -3 \(nor its other half at (9|8) -60 -3\) \(remembered full when read 3 h ago, no room for carrot\)$/);
    expect(s.log).toContain('farm: using the chest at 8 -60 20');
  });
});
