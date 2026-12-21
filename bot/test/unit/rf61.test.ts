/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF61 (Realm check 57), the leftovers:
//   1 the count a `!get` brought at home is kept from the chore's unload whatever else is carried or due (the bot's own
//     surplus of the kind and every other stack are stored as before); the take from home sets the keep.
//   2 a start shut in by an iron door that opens only from outside says the door in every job: the scan's probe from the
//     body, the scan's walks, the get's take (and the take ends shut: no `!mine` after it). The navigator's part is in
//     skills/nav-irondoor.test.ts (DR2).
//   3 the lines: the shut get's game line keeps its shortfall; `!chests unreachable` counts every mark as `clear` does;
//     the farm's collects say the drops they gave up once a run.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shutGetLine, shutGetShort } from '../../src/chat/commands-get.ts';
import { scanLine, scanShort } from '../../src/chat/commands-home.ts';
import { CHAT_END_BYTES, chatShort, wireSize } from '../../src/chat/style.ts';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { NavGrid } from '../../src/skills/nav/index.ts';
import { startDoorBar } from '../../src/skills/nav/reach.ts';
import { shutWords } from '../../src/skills/nav/shut.ts';
import { resolveBringItem } from '../../src/skills/home/bring.ts';
import { unloadLine } from '../../src/skills/home/logistics.ts';
import { unreachableLines } from '../../src/skills/home/memory.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

const never = () => false;
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const capture = (lines: string[]) => ({ debug() {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) });
const carried = (inv: readonly (ItemStack | null)[], name: string): number => inv.filter((s) => s?.name === name).reduce((a, s) => a + s!.count, 0);
const stored = (h: ReturnType<typeof fakeHome>, name: string): number => [...h.boxes.values()].reduce((a, b) => a + b.slots.filter((s) => s?.name === name).reduce((x, s) => x + s!.count, 0), 0);
/** an exhaustive search from a standable start that found no way, over `places` places to stand. */
const noWay = (from: Vec3, places: number): PathResult => ({ status: 'none', path: [{ x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z), feet: Math.floor(from.y), move: 'walk' as const, cost: 0 }], cost: 0, expanded: places, ms: 1, unknown: false, limited: false });

// ---- 1: the `!get` keep --------------------------------------------------------------------------------------------

describe('Track RF61 (1): the count a `!get` brought stays carried through the chore\'s unload', () => {
  /** the Realm's carry after `!get dirt 192` (17:57): the 192 taken, 51 of the bot's own dirt, its coal, logs and gunpowder. */
  const realmCarry = (): ItemStack[] => [item('dirt', 64), item('dirt', 64), item('dirt', 64), item('dirt', 51), item('coal', 7), item('oak_log', 3), item('gunpowder', 2)];

  it('Realm 2026-12-20: own dirt and other stacks due: the 192 stay, the surplus and the rest are stored (before: all 243 dirt stored 0.7 s after the take)', async () => {
    const kept = new Map([['dirt', 192]]);
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('dirt', 10)] }, '5,0,0': { kind: 'chest', items: [item('coal', 5)] } }, inv: realmCarry(), gotKept: () => kept });
    await h.logistics.scan(never);
    expect(h.logistics.load().stacks).toBeGreaterThan(0); // an unload is due: the coal, the logs, the surplus
    const rep = await h.logistics.unload(never);
    const dirt = carried(h.inv, 'dirt');
    // the reserve's and the get's dirt said once (bds-home, before: `kept 16 dirt, 192 dirt`)
    expect(unloadLine(rep)).toContain(`kept ${dirt} dirt`);
    expect(unloadLine(rep)).not.toMatch(/ dirt, \d+ dirt/);
    expect(dirt).toBeGreaterThanOrEqual(192);
    expect(dirt).toBeLessThan(243); // (the bot's own surplus over the throwaway reserve went)
    expect(carried(h.inv, 'coal')).toBe(0);
    expect(carried(h.inv, 'oak_log')).toBe(0);
    expect(stored(h, 'dirt')).toBe(10 + 243 - dirt);
    // with no keep (the take that set none on ac057358) the 192 went too
    const was = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('dirt', 10)] }, '5,0,0': { kind: 'chest', items: [item('coal', 5)] } }, inv: realmCarry() });
    await was.logistics.scan(never);
    await was.logistics.unload(never);
    expect(carried(was.inv, 'dirt')).toBeLessThan(192);
  });

  it('the got count alone is no unload due; once the keep lapses the unload stores it', async () => {
    let kept = new Map([['dirt', 192]]);
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('dirt', 10)] } }, inv: [item('dirt', 64), item('dirt', 64), item('dirt', 64)], gotKept: () => kept });
    await h.logistics.scan(never);
    expect(h.logistics.load().stacks).toBe(0);
    expect(h.logistics.planStacks(false)).toBe(0);
    kept = new Map();
    expect(h.logistics.load().stacks).toBeGreaterThan(0);
  });

  it('the take from home sets the keep before its process ends; the job route keeps the count asked at most what is carried; no kind is kept whole', () => {
    const s = src('chat/commands-home.ts');
    // (the take's process: the count it brought, before `return { got, ...`)
    const take = s.slice(s.indexOf('const got = Math.max(0, supply.loose(item) - loose);'), s.indexOf('return { got, ...(bow'));
    expect(take).toMatch(/keepGot\(item, got\);/);
    expect(s).toMatch(/keepGot\(job\.item\.item, job\.item\.count > 0 \? Math\.min\(job\.item\.count, carried\) : carried\)/);
    expect(s).toMatch(/claimed: \(\) => claimedItems\(d\.task\),/);
    expect(s).not.toMatch(/withGot/);
    expect(s).toMatch(/gotKeep\.clear\(\); \/\/ \(Track RF60: the owner's unload stores/);
  });
});

// ---- 2: a start shut in by an iron door ------------------------------------------------------------------------------

/** skills/nav-irondoor.test.ts's shutRoom: a stone-brick room x -3..3, z -3..4, y -60..-58, roof, iron door (0, -60, 5). */
function shutRoom(): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  gen.fill({ x: -4, y: -61, z: -4 }, { x: 4, y: -57, z: 5 }, 'stone_bricks');
  gen.fill({ x: -3, y: -60, z: -3 }, { x: 3, y: -58, z: 4 }, 'air');
  gen.put(0, -60, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 0 });
  gen.put(0, -59, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 1, open_bit: 0 });
  return gen;
}
const DOOR_WORDS = 'the iron door at 0 -60 5 opens only from the other side';

describe('Track RF61 (2): a start an iron door shuts in says the door', () => {
  it('reach.ts startDoorBar: inside the room with the button outside, the door; outside, an opener inside, the door open or a gap in the wall: none', () => {
    const gen = shutRoom();
    gen.put(1, -59, 6, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 }); // outside, on the wall
    const INSIDE = { x: 0.5, y: -60, z: 0.5 };
    expect(startDoorBar(new NavGrid(gen), INSIDE)).toEqual({ x: 0, y: -60, z: 5, otherSide: true });
    expect(startDoorBar(new NavGrid(gen), { x: 0.5, y: -60, z: 9.5 })).toBeUndefined(); // the open world (it touches the unloaded edge)
    const none = shutRoom();
    expect(startDoorBar(new NavGrid(none), INSIDE)).toEqual({ x: 0, y: -60, z: 5, otherSide: false }); // no opener at all
    const inner = shutRoom();
    inner.put(1, -59, 4, 'stone_button', { facing_direction: 2, button_pressed_bit: 0 }); // inside: the planner's matter
    expect(startDoorBar(new NavGrid(inner), INSIDE)).toBeUndefined();
    const opened = shutRoom();
    opened.put(0, -60, 5, 'iron_door', { 'minecraft:cardinal_direction': 'west', upper_block_bit: 0, open_bit: 1 });
    expect(startDoorBar(new NavGrid(opened), INSIDE)).toBeUndefined();
    const gap = shutRoom();
    gap.put(-3, -59, 5, 'air');
    gap.put(-3, -60, 5, 'air');
    expect(startDoorBar(new NavGrid(gap), INSIDE)).toBeUndefined();
    // a chest set into the wall (the Realm cell's own): no way through it
    const chest = shutRoom();
    chest.put(2, -60, 5, 'chest');
    chest.put(1, -59, 6, 'stone_button', { facing_direction: 3, button_pressed_bit: 0 });
    expect(startDoorBar(new NavGrid(chest), INSIDE)).toEqual({ x: 0, y: -60, z: 5, otherSide: true });
  });

  it('shutWords with the door: `I am shut in at x y z: the iron door ... opens only from the other side`', () => {
    expect(shutWords({ x: 20214.5, y: 95, z: -488.5 }, 1, 'the iron door at 20214 95 -488 opens only from the other side')).toBe('I am shut in at 20214 95 -489: the iron door at 20214 95 -488 opens only from the other side');
    expect(shutWords({ x: 1, y: 2, z: 3 }, 49)).toBe('I am shut in at 1 2 3: no way out without digging (49 places to stand)');
  });

  it("Realm 2026-12-20: `!chests scan` from the door's cell: the probe from the body says the door (before: `no way out without digging`)", async () => {
    const lines: string[] = [];
    const all = new Set(['3,0,0', '5,0,0']);
    const h = fakeHome({
      containers: Object.fromEntries([...all].map((k) => [k, { kind: 'chest' }])),
      inv: [],
      gotoFail: all,
      probe: async (_g, from) => noWay(from, 1),
      shutDoor: (cell) => (cell.x === 40 ? DOOR_WORDS : undefined),
      log: capture(lines),
    });
    h.setPos({ x: 40.5, y: -3, z: 0.5 });
    const r = await h.logistics.scan(never);
    expect(r.shutIn).toEqual({ at: { x: 40, y: -3, z: 0 }, places: 1, door: DOOR_WORDS });
    expect(lines.filter((l) => l.includes('shut in'))).toEqual([`chests: I am shut in at 40 -3 0: ${DOOR_WORDS} (probed from where I stand): 2 containers left for a scan from elsewhere, none marked by this scan`]);
    expect(scanLine(r)).toContain(`I am shut in at 40 -3 0: ${DOOR_WORDS}`);
    expect(scanShort(r)).toMatch(/^chests: shut in by the iron door at 0 -60 5: read 0 of 2, 2 left, in / /* (Track RF63: the why first) */);
  });

  it("the scan's walk and the get's take from the cell: the goto's `shutDoor` said, the take ends shut (before: `no chest with glass reached`, then `!mine sand`)", async () => {
    const lines: string[] = [];
    const all = new Set(['3,0,0', '5,0,0']);
    const scan = fakeHome({ containers: Object.fromEntries([...all].map((k) => [k, { kind: 'chest' }])), inv: [], gotoFail: all, gotoShut: 1, gotoShutDoor: DOOR_WORDS, log: capture(lines) });
    scan.setPos({ x: 40.5, y: -3, z: 0.5 });
    const r = await scan.logistics.scan(never);
    expect(r.shutIn).toEqual({ at: { x: 40, y: -3, z: 0 }, places: 1, door: DOOR_WORDS });
    expect(lines.some((l) => l.startsWith(`chests: I am shut in at 40 -3 0: ${DOOR_WORDS}:`))).toBe(true);
    const fail = new Set<string>(); // (the chest read first, then the bot shut in)
    const take = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('glass', 16)] } }, inv: [], gotoFail: fail, gotoShut: 1, gotoShutDoor: DOOR_WORDS });
    await take.logistics.scan(never);
    fail.add('3,0,0');
    take.setPos({ x: 1.5, y: 0, z: 1.5 });
    const w = await take.logistics.withdraw(never, { item: resolveBringItem('glass', ['glass']), want: 2 });
    expect(w.shutIn).toEqual({ at: { x: 1, y: 0, z: 1 }, places: 1, door: DOOR_WORDS });
    expect(w.reason).toBe(`I am shut in at 1 0 1: ${DOOR_WORDS}`);
  });
});

// ---- 3: the lines ----------------------------------------------------------------------------------------------------

describe('Track RF61 (3): the lines', () => {
  it("Realm 2026-12-20: the shut get's game line keeps `; 2 short` (before: cut at the first `; `)", () => {
    const why = 'I am shut in at 20216 91 -488: no way out without digging (49 places to stand)';
    const full = shutGetLine('glass', 0, 2, why);
    expect(full).toBe('get glass: I am shut in at 20216 91 -488: no way out without digging (49 places to stand); 2 short');
    expect(chatShort(full)).toBe('get glass: I am shut in at 20216 91 -488: no way out without digging'); // (the old game line)
    expect(shutGetShort('glass', 0, 2, why)).toBe('get glass: I am shut in at 20216 91 -488: no way out without digging; 2 short');
    const door = shutGetShort('glass', 0, 2, `I am shut in at 20214 95 -489: ${'the iron door at 20214 95 -488 opens only from the other side'}`);
    expect(door).toBe('get glass: shut in by the iron door at 20214 95 -488; 2 short');
    expect(shutGetShort('glass', 1, 1, undefined)).toBe('get glass: I am shut in: no way out without digging; took 1; 1 short');
    for (const l of [door, shutGetShort('glass', 0, 2, why), shutGetShort('netherite_upgrade_smithing_template', 12, 52, 'I am shut in at -1234567 -64 -1234567: no way out without digging (4000 places to stand)')]) {
      expect(wireSize(l)).toBeLessThanOrEqual(CHAT_END_BYTES);
      expect(l).toMatch(/ short$/);
    }
    // the get's two routes give it the short form
    const s = src('chat/commands-get.ts');
    expect(s.match(/shutGetShort\((s\.)?item, got, rest, r\.why\)/g)).toHaveLength(2);
  });

  it('Realm 2026-12-20: `!chests unreachable` counts the 21 marks `clear` counts; the 2 past the radius said and listed last (before: `19 unreachable`)', () => {
    const at = (x: number, y: number, z: number, mins: number): ChestRecord => ({ x, y, z, kind: 'barrel', readAt: 1, contents: {}, free: 0, room: {}, boxes: { empty: 0, full: 0 }, unreachable: 'goto: no path within 4000 nodes', unreachableAt: 60_000 * (10 - mins) } as unknown as ChestRecord);
    const home = { x: 343.5, y: 57, z: -52.5 };
    const records = [...Array.from({ length: 19 }, (_, i) => at(330 + i, 57, -58, 2)), at(20202, 100, -475, 5), at(20202, 100, -481, 5)];
    const lines = unreachableLines(records, 600_000, home, 3, 256, 17);
    expect(lines[0]).toMatch(/^chests: 21 unreachable \(2 farther than 17 blocks from home, listed last\): barrel /);
    expect(lines.join(' ')).toMatch(/and \d+ more/);
    // the command lists every mark, the radius said
    expect(src('chat/commands-home.ts')).toMatch(/unreachableLines\(memory\(\)\.all\(\), Date\.now\(\), at, 3, 256, h \? d\.settings\.get\('homeChestRadius'\) \+ 1 : undefined\)/);
  });

  it("Realm 2026-12-20: a collect with the farm's tally gives up its drops into it, said once by the run (before: `N passed over ...` in every collect line)", async () => {
    const entities = new Map<bigint, EntityInfo>();
    for (let i = 1; i <= 5; i++)
      entities.set(BigInt(i), { runtimeId: BigInt(i), uniqueId: BigInt(i), type: 'minecraft:item', item: { name: 'carrot', networkId: 0, count: 1, metadata: 0 }, pos: { x: 0.5 + i, y: -59.9375, z: 2.5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });
    const lines: string[] = [];
    const run = async (tally?: { left: Set<bigint>; level: Set<bigint> }): Promise<void> => {
      const state = { pos: { x: 0.5, y: -59.0625, z: 0.5 }, corrections: 0, tick: 0n }; // on farmland one terrace up
      const deps: CollectDeps = {
        entities: () => entities,
        state: () => state,
        waitTicks: (n) => {
          state.tick += BigInt(n);
          return Promise.resolve();
        },
        goto: () => {
          state.tick += 4n;
          return Promise.resolve({ ok: false, reason: 'unreachable' });
        },
        inventory: { slots: [], room: () => 64, count: () => 0 },
        cancelled: () => false,
        logger: capture(lines),
      };
      await collectItems(8, 400, deps, { levelSkip: true, ...(tally ? { tally } : {}) });
    };
    await run();
    expect(lines.at(-1)).toMatch(/passed over on a level no walk reached/);
    const tally = { left: new Set<bigint>(), level: new Set<bigint>() };
    await run(tally);
    await run(tally);
    expect(lines.at(-1)).not.toMatch(/passed over|left where it lay/);
    expect(tally.level.size).toBe(4); // (the first was walked to; the same 4 drops over two collects: counted once)
    // the farm hands its tally to every pickup and says it at the run's end
    const f = src('skills/farm/farmer.ts');
    expect(f).toMatch(/tally: this\.pickTally \}/);
    expect(f).toMatch(/drops given up by the pickups: \$\{t\.level\.size\} on a level no walk reached, \$\{t\.left\.size\} left where they lay before/);
  });
});
