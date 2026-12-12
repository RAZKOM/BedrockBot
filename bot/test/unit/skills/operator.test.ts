// Operator mode's pure parts (decision 0157, skills/operator/operator.ts): the words of each command (the box read as
// !quarry reads it, or two waypoints), the parts a box is sent in (32 768 blocks a command, 64 x 384 x 64 a structure),
// the preview's counts from the world model, the refusals and warnings, the commands themselves (never /clear), the
// server's answer in words, and the undo book on disk.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { boxCells, boxOf, boxSize, hereBox, parseBoxWords, type Box } from '../../../src/skills/mine/quarry.ts';
import {
  boxesOverlap,
  changedOf,
  checkPlan,
  cloneCommand,
  clonePlan,
  COMMAND_BLOCKS,
  deleteCommand,
  fillCommand,
  fillPlan,
  holdsItems,
  innerBox,
  loadCommand,
  loadPlan,
  mayOvertake,
  nextStep,
  OperatorBook,
  OPERATOR_MAX_BLOCKS,
  operatorFile,
  parseCloneArgs,
  parseFillArgs,
  parseStructureArgs,
  parseUndoArgs,
  previewLines,
  rotatedSize,
  saveCommand,
  sendable,
  serverWords,
  shellBoxes,
  splitBox,
  stepChanges,
  STRUCTURE_MAX,
  undoNames,
  undoPlan,
  cellsOnce,
  UNDO_KEEP,
  type BlockAt,
  type Facts,
  type FillAsk,
  type ParseCtx,
  farCorners,
  inCommandReach,
  notLoadedWords,
  outOfReachWords,
  reachCommand,
  reachOf,
  UNPLANNED_DETOUR,
  walkBlocks,
  WALK_BLOCKS_PER_S,
} from '../../../src/skills/operator/operator.ts';
import type { Vec3 } from '../../../src/world/types.ts';

const FEET = { x: 0, y: 61, z: 0 };
const WPS: Record<string, Vec3 | string> = { a: { x: 10, y: 60, z: 10 }, b: { x: 12.7, y: 62, z: 14.2 }, sky: 'waypoint sky has no height: !wp set sky where it is, or give x y z' };
const KNOWN = new Set(['stone', 'dirt', 'air', 'oak_planks', 'glass', 'chest', 'cobblestone']);
const ctx: ParseCtx = { feet: FEET, yaw: 0, waypoint: (n) => WPS[n], known: (n) => KNOWN.has(n) };
const fill = (r: ReturnType<typeof parseFillArgs>): FillAsk => {
  if (!('op' in r)) throw new Error(JSON.stringify(r));
  return r;
};

/** A world: stone below y 60, dirt at 60, air above; loaded within 200 of 0 0; `set` overrides cells. */
function world(set: Record<string, string> = {}, loaded = 200): BlockAt {
  return (p) => {
    if (Math.abs(p.x) > loaded || Math.abs(p.z) > loaded) return undefined;
    const k = `${p.x},${p.y},${p.z}`;
    if (set[k]) return { name: set[k] };
    return { name: p.y < 60 ? 'minecraft:stone' : p.y === 60 ? 'dirt' : 'air' };
  };
}
const facts = (o: Partial<Facts> = {}): Facts => ({ blockAt: world(), players: [], self: { x: 0.5, y: 61, z: 0.5 }, sites: [], ...o });

/** The parts cover the box exactly once. */
function partition(b: Box, parts: readonly Box[]): void {
  expect(parts.reduce((n, p) => n + boxCells(p), 0)).toBe(boxCells(b));
  for (const [i, p] of parts.entries()) {
    expect(p.min.x >= b.min.x && p.max.x <= b.max.x && p.min.y >= b.min.y && p.max.y <= b.max.y && p.min.z >= b.min.z && p.max.z <= b.max.z).toBe(true);
    for (const q of parts.slice(i + 1)) expect(boxesOverlap(p, q)).toBe(false);
  }
}

describe('the box words (shared with !quarry)', () => {
  it('here, six numbers, two waypoints; how many words they took', () => {
    expect(parseBoxWords(['here', '3', '4', '2', 'stone'], FEET, 0, 'U')).toEqual({ box: hereBox(FEET, [0, 1], 3, 4, 2), used: 4, dir: [0, 1] });
    expect(parseBoxWords(['here', '3', '4', '2', 'east', 'stone'], FEET, 0, 'U')).toMatchObject({ used: 5, dir: [1, 0] });
    expect(parseBoxWords(['5', '-61', '5', '1', '-64', '2', 'x'], FEET, 0, 'U')).toEqual({ box: { min: { x: 1, y: -64, z: 2 }, max: { x: 5, y: -61, z: 5 } }, used: 6 });
    expect(parseBoxWords(['a', 'b', 'glass'], FEET, 0, 'U', ctx.waypoint)).toEqual({ box: { min: { x: 10, y: 60, z: 10 }, max: { x: 12, y: 62, z: 14 } }, used: 2 });
    expect(parseBoxWords(['a', 'nope'], FEET, 0, 'U', ctx.waypoint)).toEqual({ error: 'no waypoint "nope" (!wp lists them); U' });
    expect(parseBoxWords(['a', 'sky'], FEET, 0, 'U', ctx.waypoint)).toEqual({ error: WPS.sky });
    expect(parseBoxWords(['a', 'b'], FEET, 0, 'U')).toEqual({ error: 'U' }); // !quarry reads no waypoints
    for (const bad of [[], ['here', '3', '4'], ['here', '0', '4', '2'], ['1', '2', '3', '4', '5'], ['1', '2', '3', '4', '5', 'x']]) expect(parseBoxWords(bad, FEET, 0, 'U', ctx.waypoint)).toEqual({ error: 'U' });
  });
});

describe('the words of each command', () => {
  it('!fill: a block, the modes, a trailing yes, yes / no alone, a block the game does not know', () => {
    expect(fill(parseFillArgs(['1', '60', '1', '3', '62', '3', 'oak_planks'], ctx))).toMatchObject({ box: boxOf({ x: 1, y: 60, z: 1 }, { x: 3, y: 62, z: 3 }), block: 'oak_planks', mode: { kind: 'all' }, yes: false, empty: false });
    expect(fill(parseFillArgs(['1', '60', '1', '3', '62', '3', 'minecraft:glass', 'hollow'], ctx)).mode).toEqual({ kind: 'hollow' });
    expect(fill(parseFillArgs(['a', 'b', 'glass', 'outline', 'yes'], ctx))).toMatchObject({ mode: { kind: 'outline' }, yes: true });
    expect(fill(parseFillArgs(['a', 'b', 'stone', 'keep'], ctx)).mode).toEqual({ kind: 'keep' });
    expect(fill(parseFillArgs(['a', 'b', 'stone', 'replace', 'dirt'], ctx)).mode).toEqual({ kind: 'replace', from: 'dirt' });
    expect(parseFillArgs(['yes'], ctx)).toEqual({ confirm: 'yes' });
    expect(parseFillArgs(['NO'], ctx)).toEqual({ confirm: 'no' });
    expect(parseFillArgs(['a', 'b', 'diamond_house'], ctx)).toEqual({ error: 'fill: cannot run it: no block called "diamond_house" (a block id such as oak_planks, stone or glass)' });
    expect((parseFillArgs(['a', 'b', 'stone', 'replace', 'unobtanium'], ctx) as { error: string }).error).toContain('"unobtanium"');
    for (const bad of [[], ['a', 'b'], ['a', 'b', 'stone', 'sideways'], ['a', 'b', 'stone', 'replace'], ['a', 'b', 'stone', 'keep', 'x']]) expect('error' in parseFillArgs(bad, ctx)).toBe(true);
  });

  it('!empty: the box alone, air', () => {
    expect(fill(parseFillArgs(['here', '4', '4', '2'], ctx, true))).toMatchObject({ block: 'air', mode: { kind: 'all' }, empty: true, yes: false });
    expect(fill(parseFillArgs(['here', '4', '4', '2', 'yes'], ctx, true)).yes).toBe(true);
    expect((parseFillArgs(['here', '4', '4', '2', 'stone'], ctx, true) as { error: string }).error).toMatch(/^usage: !empty <box>/);
  });

  it('!clone: the box, to, a corner (numbers or a waypoint), masked and move in any order', () => {
    expect(parseCloneArgs(['0', '60', '0', '4', '64', '4', 'to', '10', '60', '0'], ctx)).toEqual({ op: 'clone', box: boxOf({ x: 0, y: 60, z: 0 }, { x: 4, y: 64, z: 4 }), to: { x: 10, y: 60, z: 0 }, masked: false, move: false, yes: false });
    expect(parseCloneArgs(['a', 'b', 'to', 'a', 'move', 'masked', 'yes'], ctx)).toMatchObject({ to: { x: 10, y: 60, z: 10 }, masked: true, move: true, yes: true });
    for (const bad of [['a', 'b'], ['a', 'b', 'onto', '1', '2', '3'], ['a', 'b', 'to', '1', '2'], ['a', 'b', 'to', '1', '2', '3', 'force'], ['a', 'b', 'to', '1', '2', '3', 'move', 'move']]) expect('error' in parseCloneArgs(bad, ctx)).toBe(true);
  });

  it('!structure: save, load with rotate and mirror, list, delete; names; yes / no; !undo', () => {
    expect(parseStructureArgs(['save', 'Hut', '0', '60', '0', '4', '64', '4'], ctx)).toEqual({ op: 'save', name: 'hut', box: boxOf({ x: 0, y: 60, z: 0 }, { x: 4, y: 64, z: 4 }) });
    expect(parseStructureArgs(['load', 'hut', '20', '60', '0', 'rotate', '90', 'mirror', 'x', 'yes'], ctx)).toEqual({ op: 'load', name: 'hut', to: { x: 20, y: 60, z: 0 }, rotate: 90, mirror: 'x', yes: true });
    expect(parseStructureArgs(['load', 'hut', 'a'], ctx)).toMatchObject({ to: { x: 10, y: 60, z: 10 }, rotate: 0, mirror: 'none', yes: false });
    expect(parseStructureArgs(['list'], ctx)).toEqual({ op: 'list' });
    expect(parseStructureArgs(['delete', 'hut'], ctx)).toEqual({ op: 'delete', name: 'hut' });
    expect(parseStructureArgs(['yes'], ctx)).toEqual({ confirm: 'yes' });
    expect(parseStructureArgs(['save', 'bbundo_3', 'a', 'b'], ctx)).toEqual({ error: 'structure: cannot use bbundo_3: names starting bbundo_ are kept for !undo' });
    expect((parseStructureArgs(['save', 'my-hut', 'a', 'b'], ctx) as { error: string }).error).toMatch(/cannot use "my-hut" as a name/);
    for (const bad of [[], ['load', 'hut', '1', '2', '3', 'rotate', '45'], ['save', 'hut', 'a'], ['save', 'hut', 'a', 'b', 'x'], ['delete'], ['clear']]) expect('error' in parseStructureArgs(bad, ctx)).toBe(true);
    expect(parseUndoArgs([])).toEqual({ op: 'preview' });
    expect(parseUndoArgs(['yes'])).toEqual({ confirm: 'yes' });
    expect(parseUndoArgs(['list'])).toEqual({ op: 'list' });
    expect('error' in parseUndoArgs(['all'])).toBe(true);
  });
});

describe('parts: 32 768 blocks a command, 64 x 384 x 64 a structure', () => {
  it('a box that fits is one part; a larger one tiles of at most 64 a side, layers as many as 32 768 allow', () => {
    const small = boxOf({ x: 0, y: 0, z: 0 }, { x: 31, y: 31, z: 31 }); // 32 768 exactly
    expect(splitBox(small, false)).toEqual([small]);
    const flat = boxOf({ x: 0, y: 0, z: 0 }, { x: 63, y: 8, z: 63 }); // 36 864
    const two = splitBox(flat, false);
    expect(two).toHaveLength(2);
    partition(flat, two);
    const big = boxOf({ x: 0, y: 0, z: 0 }, { x: 99, y: 9, z: 99 }); // 100 000: 4 tiles of 50 x 50, 13 layers a part
    const parts = splitBox(big, true);
    expect(parts).toHaveLength(4);
    partition(big, parts);
    const tall = boxOf({ x: 0, y: -64, z: 0 }, { x: 40, y: 100, z: 40 }); // 41 x 165 x 41
    const t = splitBox(tall, true);
    partition(tall, t);
    for (const p of t) {
      expect(boxCells(p)).toBeLessThanOrEqual(COMMAND_BLOCKS);
      const s = boxSize(p);
      expect(s.x <= STRUCTURE_MAX.x && s.z <= STRUCTURE_MAX.z).toBe(true);
    }
    expect(t[0]!.max.y).toBe(100); // air top first: nothing falls into a part already done
    expect(splitBox(tall, false)[0]!.min.y).toBe(-64);
    const long = boxOf({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 199 }); // 200 in a row: too long for one structure
    expect(splitBox(long, false).map((p) => boxSize(p).z)).toEqual([50, 50, 50, 50]); // the quarry's even tiles
  });

  it('a hollow or an outline over several parts: the faces (and the inside as air), every part a plain fill', () => {
    const b = boxOf({ x: 0, y: 60, z: 0 }, { x: 69, y: 69, z: 69 }); // 343 000: over the limit
    const shell = shellBoxes(b);
    const inner = innerBox(b)!;
    partition(b, [...shell, inner]);
    const p = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: 60, z: 0 }, { x: 59, y: 69, z: 59 }), block: 'glass', mode: { kind: 'hollow' }, yes: false, empty: false });
    expect(p.steps.every((s) => !/ hollow| outline/.test(s.cmd))).toBe(true);
    partition(boxOf({ x: 0, y: 60, z: 0 }, { x: 59, y: 69, z: 59 }), p.steps.map((s) => s.box));
    expect(p.steps.filter((s) => s.cmd.endsWith(' air')).length).toBeGreaterThan(0);
    expect(p.saves).toEqual(p.steps.map((s) => s.box));
    const one = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: 60, z: 0 }, { x: 4, y: 64, z: 4 }), block: 'glass', mode: { kind: 'outline' }, yes: false, empty: false });
    expect(one.steps.map((s) => s.cmd)).toEqual(['/fill 0 60 0 4 64 4 glass outline']);
    expect(shellBoxes(boxOf({ x: 0, y: 0, z: 0 }, { x: 1, y: 5, z: 5 }))).toHaveLength(1); // two thick: all face
  });

  it('a clone in parts: each part to its own place in the copy; a move saves the source too', () => {
    const src = boxOf({ x: 0, y: 0, z: 0 }, { x: 99, y: 9, z: 99 });
    const p = clonePlan({ op: 'clone', box: src, to: { x: 200, y: 0, z: 0 }, masked: false, move: false, yes: false });
    expect(p.steps).toHaveLength(4);
    partition(boxOf({ x: 200, y: 0, z: 0 }, { x: 299, y: 9, z: 99 }), p.steps.map((s) => s.box));
    expect(p.steps[1]!.cmd).toBe(`${cloneCommand(splitBox(src, false)[1]!, p.steps[1]!.box.min, false, false)}`);
    expect(p.reads).toEqual([src]);
    const m = clonePlan({ op: 'clone', box: src, to: { x: 200, y: 0, z: 0 }, masked: true, move: true, yes: false });
    expect(m.saves).toHaveLength(8);
    expect(m.changes).toHaveLength(2);
    expect(m.steps[0]!.cmd).toMatch(/ masked move$/);
  });

  it('a structure load: the target from its size, turned 90 or 270 swaps x and z', () => {
    expect(rotatedSize({ x: 5, y: 3, z: 9 }, 90)).toEqual({ x: 9, y: 3, z: 5 });
    const p = loadPlan({ op: 'load', name: 'hut', to: { x: 10, y: 60, z: 0 }, rotate: 270, mirror: 'none', yes: false }, { x: 5, y: 3, z: 9 });
    expect(p.changes).toEqual([boxOf({ x: 10, y: 60, z: 0 }, { x: 18, y: 62, z: 4 })]);
    expect(p.steps.map((s) => s.cmd)).toEqual(['/structure load hut 10 60 0 270_degrees none false true']);
  });
});

describe('the command reach (decision 0157, "Addendum: the command reach")', () => {
  const self = { x: 8.5, y: 64, z: 8.5 }; // chunk 0 0
  it('a disc of 4 chunks round the bot\'s chunk: the Realm\'s measure, chunk (0, 4) takes commands, (0, 5) and (3, 4) do not', () => {
    expect(inCommandReach({ x: 8, z: 4 * 16 + 15 }, self)).toBe(true);
    expect(inCommandReach({ x: 8, z: 5 * 16 }, self)).toBe(false);
    expect(inCommandReach({ x: 3 * 16, z: 4 * 16 }, self)).toBe(false);
    expect(inCommandReach({ x: -2 * 16, z: -3 * 16 }, self)).toBe(true);
    expect(inCommandReach({ x: 6 * 16, z: 0 }, self, 6)).toBe(true);
  });

  it('the far corners: one a chunk beyond the reach, the farthest first; a box within it asks nothing', () => {
    expect(farCorners([boxOf({ x: -30, y: 60, z: -30 }, { x: 40, y: 70, z: 40 })], self)).toEqual([]);
    const b = boxOf({ x: 0, y: -80, z: 0 }, { x: 90, y: 70, z: 70 });
    expect(farCorners([b], self)).toEqual([{ x: 90, y: -64, z: 70 }, { x: 90, y: -64, z: 0 }]);
    // a clone's two boxes: each box's corners, one per chunk
    expect(farCorners([boxOf({ x: 0, y: 60, z: 0 }, { x: 4, y: 62, z: 4 }), boxOf({ x: 100, y: 60, z: 0 }, { x: 104, y: 62, z: 4 })], self)).toEqual([{ x: 100, y: 60, z: 0 }]);
  });

  it('the answer: the block test passed or failed means the server takes commands there; outOfWorld means not', () => {
    const a = (ok: boolean, messageId: string) => ({ ok, successCount: ok ? 1 : 0, messageId, params: [] });
    expect(reachCommand({ x: 90, y: -64, z: 70 })).toBe('/testforblock 90 -64 70 air');
    expect(sendable(reachCommand({ x: 1, y: 2, z: 3 }))).toBe(true);
    expect([reachOf(a(true, 'commands.testforblock.success')), reachOf(a(false, 'commands.testforblock.failed.tile')), reachOf(a(false, 'commands.generic.outOfWorld')), reachOf(a(false, 'commands.testforblock.outOfWorld')), reachOf(a(false, 'commands.generic.permission.selector'))]).toEqual([true, true, false, false, undefined]);
    expect(reachOf({ ok: false, successCount: 0, params: [], error: 'timeout' })).toBeUndefined();
  });

  it('the refusal says what to do: the box\'s middle when it fits there, split it when the bot is at the middle already, both else; never !goto near it', () => {
    const small = boxOf({ x: 100, y: 60, z: 0 }, { x: 140, y: 62, z: 30 });
    expect(outOfReachWords('fill', [small], { x: 140, y: 60, z: 30 }, self)).toBe("fill: cannot run it: 140 30 is out of the server's reach from me (134 blocks): move me to the box's middle (!goto 120 64 15), then ask again; nothing was changed");
    const wide = boxOf({ x: -100, y: 60, z: 0 }, { x: 120, y: 62, z: 10 });
    expect(outOfReachWords('fill', [wide], { x: 120, y: 60, z: 10 }, { x: 10.5, y: 64, z: 5.5 })).toBe("fill: cannot run it: 120 10 is out of the server's reach from me (110 blocks): split the box (each part within 64 blocks of me), then ask again; nothing was changed");
    expect(outOfReachWords('empty', [wide], { x: 120, y: 60, z: 10 }, { x: 300.5, y: 64, z: 5.5 })).toBe("empty: cannot run it: 120 10 is out of the server's reach from me (180 blocks): move me to the box's middle (!goto 10 64 5) and split the box, then ask again; nothing was changed");
    expect(serverWords({ ok: false, successCount: 0, messageId: 'commands.generic.outOfWorld', params: [] })).toBe("out of the server's reach from me: move me to the box's middle, or split the box (commands.generic.outOfWorld)");
    // a box the world model lacks: far, walk near it; near (within the reach), the chunk is still to come
    expect(notLoadedWords({ x: 500, y: 60, z: 0 }, self)).toBe('the box is not loaded (500 60 0): !goto near it first, then ask again');
    expect(notLoadedWords({ x: 20, y: 60, z: 0 }, self)).toBe('I do not have that part of the world from the server yet (20 60 0): wait a moment, then ask again');
  });

  it('Track RF14 (W2): the walks to a build\'s parts: none to a part within the reach, to the nearest place beside one out of it, then on from there (RF15: with no plan of the ground, its way round the build times UNPLANNED_DETOUR)', async () => {
    const a = boxOf({ x: 200, y: 60, z: 0 }, { x: 231, y: 70, z: 31 });
    const b = boxOf({ x: 232, y: 60, z: 0 }, { x: 263, y: 70, z: 31 });
    const whole = boxOf({ x: 200, y: 60, z: 0 }, { x: 263, y: 70, z: 31 });
    expect(await walkBlocks([boxOf({ x: 0, y: 60, z: 0 }, { x: 31, y: 70, z: 31 })], whole, self)).toBe(0);
    const one = await walkBlocks([a], whole, self);
    // to a place beside the whole build from which part a's corners are within 4 chunks: about 190 blocks east
    expect(one).toBeGreaterThan(180 * UNPLANNED_DETOUR);
    expect(one).toBeLessThan(195 * UNPLANNED_DETOUR);
    // part b from the place beside part a: a little more, never the whole way again
    const two = await walkBlocks([a, b], whole, self);
    expect(two).toBeGreaterThanOrEqual(one);
    expect(two - one).toBeLessThan(64 * UNPLANNED_DETOUR);
    expect(WALK_BLOCKS_PER_S).toBeGreaterThan(4);
  });
});

describe('the commands: only /fill, /clone and /structure (and /testforblock, which asks)', () => {
  it('every builder makes a sendable command; /clear and anything else is never sent', () => {
    const b = boxOf({ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 });
    const all = [fillCommand(b, 'air', { kind: 'all' }), fillCommand(b, 'stone', { kind: 'replace', from: 'dirt' }), cloneCommand(b, { x: 9, y: 2, z: 3 }, true, true), saveCommand('bbundo_1', b), loadCommand('bbundo_1', b.min), deleteCommand('bbundo_1')];
    expect(all).toEqual([
      '/fill 1 2 3 4 5 6 air',
      '/fill 1 2 3 4 5 6 stone replace dirt',
      '/clone 1 2 3 4 5 6 9 2 3 masked move',
      '/structure save bbundo_1 1 2 3 4 5 6 false disk true',
      '/structure load bbundo_1 1 2 3 0_degrees none false true',
      '/structure delete bbundo_1',
    ]);
    for (const c of all) expect(sendable(c)).toBe(true);
    for (const c of ['/clear @s shulker_box', '/clear', '/kill @e', '/op x', '/fill', 'fill 1 2 3', '/fill 1 2 3 4 5 6 air\n/clear']) expect([c, sendable(c)]).toEqual([c, false]);
    expect(undoNames(4, 1)).toEqual(['bbundo_4']);
    expect(undoNames(4, 3)).toEqual(['bbundo_4_1', 'bbundo_4_2', 'bbundo_4_3']);
  });

  it("the server's answer in plain words, its own words in brackets; the count it changed", () => {
    expect(serverWords({ ok: false, successCount: 0, messageId: 'commands.generic.permission.selector', params: [] })).toBe("I am not op'd: op me, then ask again (commands.generic.permission.selector)");
    expect(serverWords({ ok: false, successCount: 0, messageId: 'commands.fill.tooManyBlocks', params: ['40000', '32768'] })).toBe('too many blocks for one command (commands.fill.tooManyBlocks [40000, 32768])');
    expect(serverWords({ ok: false, successCount: 0, params: [], error: 'timeout' })).toBe('the server did not answer in time');
    expect(changedOf({ ok: true, successCount: 1, messageId: 'commands.fill.success', params: ['432'] })).toBe(432);
    expect(changedOf({ ok: true, successCount: 1, params: [] })).toBe(1);
  });
});

describe('the preview: counts from the world model, warnings and refusals', () => {
  const box = boxOf({ x: 4, y: 59, z: 4 }, { x: 15, y: 62, z: 12 }); // 12 x 4 x 9, rows y 59 stone, 60 dirt, 61 and 62 air

  it('the box, its size and the blocks it replaces by kind -> the new block; cells already so; kept ones', () => {
    const p = fillPlan(fill(parseFillArgs(['4', '59', '4', '15', '62', '12', 'oak_planks'], ctx)));
    const c = checkPlan(p, facts());
    expect(c.refusal).toBeUndefined();
    const l = previewLines(p, c);
    expect(l.summary).toBe('fill: 12 x 4 x 9 (432 blocks) at 4 59 4 to 15 62 12: 216 air, 108 dirt, 108 stone -> oak_planks');
    expect(l.careful).toBeUndefined();
    expect(l.hint).toBe('fill: !fill yes runs it (one command, after saving what is there for !undo); !fill no drops it');
    const keep = fillPlan({ op: 'fill', box, block: 'glass', mode: { kind: 'keep' }, yes: false, empty: false });
    expect(previewLines(keep, checkPlan(keep, facts())).summary).toBe('fill: 12 x 4 x 9 (432 blocks) at 4 59 4 to 15 62 12: 216 air -> glass; 216 left as they are');
    const again = fillPlan({ op: 'fill', box, block: 'dirt', mode: { kind: 'replace', from: 'dirt' }, yes: false, empty: false });
    expect(checkPlan(again, facts()).refusal).toBe('fill: nothing to change (108 already as asked, 324 left as they are)');
    const empty = fillPlan(fill(parseFillArgs(['4', '59', '4', '15', '62', '12'], ctx, true)));
    expect(previewLines(empty, checkPlan(empty, facts())).summary).toBe('empty: 12 x 4 x 9 (432 blocks) at 4 59 4 to 15 62 12: 108 dirt, 108 stone -> air; 216 already air');
    const big = fillPlan(fill(parseFillArgs(['0', '20', '0', '99', '29', '99', 'air'], ctx)));
    expect(previewLines(big, checkPlan(big, facts())).hint).toBe(`fill: !fill yes runs it (4 parts of at most ${COMMAND_BLOCKS} blocks, 8 commands with the saves for !undo); !fill no drops it`);
  });

  it('warned: containers (what they hold goes too), blocks someone built, a site the builder keeps', () => {
    const set = { '5,61,5': 'chest', '6,61,5': 'shulker_box', '7,61,5': 'oak_planks', '8,61,5': 'glass' };
    const p = fillPlan({ op: 'fill', box, block: 'stone', mode: { kind: 'all' }, yes: false, empty: false });
    const c = checkPlan(p, facts({ blockAt: world(set), sites: [{ label: 'file house', box: boxOf({ x: 10, y: 60, z: 10 }, { x: 20, y: 65, z: 20 }), running: false, state: 'done' }] }));
    expect(c.refusal).toBeUndefined();
    expect(previewLines(p, c).careful).toBe('fill: careful: it replaces 1 chest, 1 shulker_box (what they hold goes too; !undo puts it back) and 2 blocks someone built (1 glass, 1 oak_planks); it overlaps the site of the build file house (done) at 10 60 10 to 20 65 20');
    // one container: `what it holds`
    const one = checkPlan(p, facts({ blockAt: world({ '5,61,5': 'chest' }) }));
    expect(previewLines(p, one).careful).toBe('fill: careful: it replaces 1 chest (what it holds goes too; !undo puts it back)');
    expect(holdsItems('minecraft:red_shulker_box')).toBe(true);
    expect(holdsItems('ender_chest')).toBe(false);
  });

  it('refused: a player in or on the box, the bot, a running build, not loaded, outside the world, too large, a copy over its own box', () => {
    const p = fillPlan({ op: 'fill', box, block: 'stone', mode: { kind: 'all' }, yes: false, empty: false });
    expect(checkPlan(p, facts({ players: [{ name: 'Alex', feet: { x: 6.5, y: 63, z: 6.5 } }] })).refusal).toBe('fill: cannot run it: Alex is in or on the box (at 6 63 6): ask them to step off, then ask again');
    expect(checkPlan(p, facts({ players: [{ name: 'Alex', feet: { x: 6.5, y: 66, z: 6.5 } }] })).refusal).toBeUndefined(); // well above it
    expect(checkPlan(p, facts({ self: { x: 5.5, y: 61, z: 5.5 } })).refusal).toBe('fill: cannot run it: I am in or on the box (at 5 61 5): move me off it first (!goto), then ask again');
    expect(checkPlan(p, facts({ sites: [{ label: 'fill 5x3x5 cobblestone', box: boxOf({ x: 14, y: 60, z: 0 }, { x: 18, y: 62, z: 4 }), running: true, state: 'running' }] })).refusal).toBe('fill: cannot run it: the box overlaps the build running at 14 60 0 to 18 62 4 (fill 5x3x5 cobblestone): !build stop first, or pick another box');
    expect(checkPlan(p, facts({ blockAt: world({}, 10) })).refusal).toBe('fill: cannot run it: I do not have that part of the world from the server yet (11 59 4): wait a moment, then ask again');
    expect(checkPlan(p, facts({ blockAt: world({}, 10), self: { x: 300.5, y: 61, z: 0.5 } })).refusal).toBe('fill: cannot run it: the box is not loaded (11 59 4): !goto near it first, then ask again');
    const wide = fillPlan({ op: 'fill', box: boxOf({ x: 4, y: 59, z: 4 }, { x: 40, y: 59, z: 4 }), block: 'stone', mode: { kind: 'all' }, yes: false, empty: false });
    expect(checkPlan(wide, facts({ blockAt: world({}, 31), self: { x: 300.5, y: 61, z: 0.5 } })).refusal).toBe('fill: cannot run it: the box is not loaded (32 59 4): !goto near it first, then ask again'); // one cell a chunk column first
    const deep = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: -70, z: 0 }, { x: 1, y: -60, z: 1 }), block: 'stone', mode: { kind: 'all' }, yes: false, empty: false });
    expect(checkPlan(deep, facts()).refusal).toBe('fill: cannot run it: the box reaches below the world (y -64 is the lowest)');
    const huge = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: 0, z: 0 }, { x: 99, y: 30, z: 99 }), block: 'stone', mode: { kind: 'all' }, yes: false, empty: false });
    expect(checkPlan(huge, facts()).refusal).toBe(`fill: cannot run it: 310000 blocks is more than one go takes (${OPERATOR_MAX_BLOCKS}): do it in smaller boxes`);
    const over = clonePlan({ op: 'clone', box, to: { x: 10, y: 59, z: 4 }, masked: false, move: false, yes: false });
    expect(checkPlan(over, facts()).refusal).toBe('clone: cannot run it: the copy would overlap its own box: put the corner farther away');
    const moved = clonePlan({ op: 'clone', box, to: { x: 40, y: 59, z: 4 }, masked: false, move: true, yes: false });
    expect(checkPlan(moved, facts({ players: [{ name: 'Alex', feet: { x: 6.5, y: 61, z: 6.5 } }] })).refusal).toMatch(/Alex is in or on the box/); // the source becomes air
  });

  it('a clone: what the copy replaces, by kind, and the copy itself; a move leaves air', () => {
    const src = boxOf({ x: 0, y: 60, z: 0 }, { x: 2, y: 61, z: 0 }); // dirt row, air row
    const p = clonePlan({ op: 'clone', box: src, to: { x: 10, y: 59, z: 0 }, masked: false, move: false, yes: false }); // onto stone, dirt
    const c = checkPlan(p, facts());
    expect(previewLines(p, c).summary).toBe("clone: 3 x 2 x 1 (6 blocks) at 0 60 0 to 2 61 0 onto 10 59 0 to 12 60 0: 3 dirt, 3 stone -> the copy's 3 air, 3 dirt");
    const masked = clonePlan({ op: 'clone', box: src, to: { x: 10, y: 59, z: 0 }, masked: true, move: true, yes: false });
    expect(previewLines(masked, checkPlan(masked, facts({ self: { x: 50.5, y: 61, z: 50.5 } }))).summary).toBe("clone: 3 x 2 x 1 (6 blocks) at 0 60 0 to 2 61 0 onto 10 59 0 to 12 60 0 (moved: the box becomes air): 3 stone -> the copy's 3 dirt; 3 dirt -> air; 3 the same already; 3 left as they are (masked)");
  });

  it('a fill part already as asked is not sent (stepChanges)', () => {
    const p = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: 61, z: 0 }, { x: 99, y: 70, z: 99 }), block: 'air', mode: { kind: 'all' }, yes: false, empty: false });
    expect(p.steps.map((s) => stepChanges(s, world()))).toEqual([0, 0, 0, 0]);
    const q = fillPlan({ op: 'fill', box: boxOf({ x: 0, y: 59, z: 0 }, { x: 3, y: 61, z: 3 }), block: 'dirt', mode: { kind: 'all' }, yes: false, empty: false });
    expect(stepChanges(q.steps[0]!, world())).toBe(32);
    expect(stepChanges(q.steps[0]!, world({}, 1))).toBeUndefined();
  });

  it('an undo: the parts saved, their boxes, what is there now', () => {
    const e = { n: 3, label: 'fill 12 x 4 x 9 at 4 59 4 to 15 62 12 with oak_planks', at: 0, parts: [{ name: 'bbundo_3', min: box.min, max: box.max }] };
    const p = undoPlan(e);
    expect(p.steps.map((s) => s.cmd)).toEqual(['/structure load bbundo_3 4 59 4 0_degrees none false true']);
    expect(previewLines(p, checkPlan(p, facts()), '3 min ago').summary).toBe('undo: puts back what fill 12 x 4 x 9 at 4 59 4 to 15 62 12 with oak_planks changed 3 min ago: 4 59 4 to 15 62 12 (432 blocks, now 216 air, 108 dirt, 108 stone)');
    expect(previewLines(p, checkPlan(p, facts())).hint).toBe('undo: !undo yes runs it (1 command); !undo no drops it');
  });

  it('Track RF13 (W2): an instant build stopped and resumed saved a part again: the preview counts each cell once, the undo still loads every save, the oldest last', () => {
    // part 1 (x 0 to 9) saved by the first run, part 2 (x 10 to 19) too; the resume saved part 2 again, and part 3
    const b1 = boxOf({ x: 0, y: 61, z: 0 }, { x: 9, y: 62, z: 1 });
    const b2 = boxOf({ x: 10, y: 61, z: 0 }, { x: 19, y: 62, z: 1 });
    const b2r = boxOf({ x: 12, y: 61, z: 0 }, { x: 19, y: 63, z: 1 }); // (a resume's part box may be another shape)
    const b3 = boxOf({ x: 20, y: 61, z: 0 }, { x: 29, y: 62, z: 1 });
    const e = {
      n: 4,
      label: 'build preset wall at 0 61 0 instantly',
      at: 0,
      parts: [
        { name: 'bbundo_4_1', ...b1, g: 0 },
        { name: 'bbundo_4_2', ...b2, g: 1 },
        { name: 'bbundo_4_3', ...b2r, g: 2 },
        { name: 'bbundo_4_4', ...b3, g: 3 },
      ],
    };
    // 4 chests: 2 in part 1, 2 in part 2 (both inside the resume's box too)
    const set = { '1,61,0': 'chest', '2,61,0': 'chest', '13,61,0': 'chest', '14,61,1': 'chest' };
    const p = undoPlan(e);
    // before: 40 + 40 + 48 + 40 = 168 blocks, `6 chest` for the 4 there; now the resume's box adds its 16 cells above
    expect(p.blocks).toBe(40 + 40 + 16 + 40);
    const c = checkPlan(p, facts({ blockAt: world(set) }));
    expect(c.tally!.into.get('?')!.get('chest')).toBe(4);
    expect([...c.tally!.into.get('?')!.values()].reduce((n, v) => n + v, 0)).toBe(136);
    expect(previewLines(p, c).summary).toMatch(/\(136 blocks, now 132 air, 4 chest\)$/);
    // every save loaded, the resume's before the first run's of the same part (the oldest state last)
    expect(p.steps.map((s) => s.cmd.split(' ')[2])).toEqual(['bbundo_4_4', 'bbundo_4_3', 'bbundo_4_2', 'bbundo_4_1']);
    expect(cellsOnce([b1, b1, b2])).toBe(80);
  });
});

describe('the undo book', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bb-operator-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const entry = (n: number) => ({ n, label: `fill ${n}`, at: n, parts: [{ name: `bbundo_${n}`, min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }] });

  it(`keeps the newest ${UNDO_KEEP}, hands back the ones pushed out; the structures by name; on disk across a restart`, () => {
    const file = join(dir, 'operator', 'local.json');
    const b = new OperatorBook(file);
    const out: number[] = [];
    for (let i = 0; i < UNDO_KEEP + 2; i++) out.push(...b.addUndo(entry(b.takeNumber())).map((e) => e.n));
    expect(out).toEqual([1, 2]);
    expect(b.undos().map((e) => e.n)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    b.putStructure({ name: 'hut', size: { x: 5, y: 3, z: 5 }, from: boxOf({ x: 0, y: 0, z: 0 }, { x: 4, y: 2, z: 4 }), at: 1 });
    const again = new OperatorBook(file);
    expect(again.lastUndo()?.n).toBe(12);
    expect(again.takeNumber()).toBe(13);
    expect(again.structure('hut')?.size).toEqual({ x: 5, y: 3, z: 5 });
    again.dropUndo(12);
    again.dropStructure('hut');
    expect(new OperatorBook(file).lastUndo()?.n).toBe(11);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { structures: unknown[] }).structures).toEqual([]);
  });

  it('a broken file: an empty book and a warning; no file (--no-config): memory only', () => {
    const file = join(dir, 'bad.json');
    writeFileSync(file, '{"v":2}');
    const warned: string[] = [];
    expect(new OperatorBook(file, (m) => warned.push(m)).undos()).toEqual([]);
    expect(warned[0]).toMatch(/could not be read \(not an operator book/);
    const mem = new OperatorBook(undefined);
    mem.addUndo(entry(mem.takeNumber()));
    expect(mem.lastUndo()?.n).toBe(1);
    expect(operatorFile(undefined)).toBeUndefined();
    expect(operatorFile({ 'no-config': true })).toBeUndefined();
    expect(operatorFile({ 'no-config': false }, { BEDROCKBOT_OPERATOR_DIR: dir })).toMatch(/[\\/]bb-operator-[^\\/]+[\\/][\w.-]+\.json$/);
  });
});

describe('Track B37: the next step with a player standing in some (nextStep)', () => {
  const b = (x0: number, x1: number, y = 61): Box => ({ min: { x: x0, y, z: 0 }, max: { x: x1, y, z: 0 } });
  const step = (box: Box, more: { reads?: Box; phase?: number } = {}) => ({ box, ...more });

  it('a step a player stands in is put aside; the next ones that touch nothing of it go first; it goes when they step out', () => {
    const steps = [step(b(0, 4)), step(b(10, 14)), step(b(20, 24))];
    const sent = [false, false, false];
    const inFirst = (s: { box: Box }) => s.box.min.x === 0;
    expect(nextStep(steps, sent, inFirst)).toEqual({ go: 1 });
    sent[1] = true;
    expect(nextStep(steps, sent, inFirst)).toEqual({ go: 2 });
    sent[2] = true;
    expect(nextStep(steps, sent, inFirst)).toEqual({ wait: 0 });
    expect(nextStep(steps, sent, () => false)).toEqual({ go: 0 });
    sent[0] = true;
    expect(nextStep(steps, sent, () => false)).toBeUndefined();
  });

  it('held back with it: a later step over the same cells, a copy of its cells, a step changing what it copies, a later phase', () => {
    const held = step(b(0, 4));
    expect(mayOvertake(held, step(b(4, 8)))).toBe(false); // (the later fill would be overwritten)
    expect(mayOvertake(held, step(b(10, 14), { reads: b(0, 4) }))).toBe(false); // (a /clone of what it builds)
    expect(mayOvertake(step(b(10, 14), { reads: b(20, 24) }), step(b(20, 24)))).toBe(false); // (it copies what this changes)
    expect(mayOvertake(held, step(b(10, 14), { phase: 1 }))).toBe(false); // (a falling block before the plain ones)
    expect(mayOvertake(held, step(b(10, 14)))).toBe(true);
    expect(mayOvertake(held, step(b(0, 4, 62)))).toBe(true); // (the layer over it: no cell in common)
    // a chain: the first held holds the second, which holds the third (over the second's cells), not the fourth
    const steps = [held, step(b(4, 8)), step(b(8, 9)), step(b(30, 31))];
    expect(nextStep(steps, [false, false, false, false], (s) => s === held)).toEqual({ go: 3 });
    expect(nextStep(steps, [false, false, false, true], (s) => s === held)).toEqual({ wait: 0 });
  });
});
