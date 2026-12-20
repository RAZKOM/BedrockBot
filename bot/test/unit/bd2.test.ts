// Track BD2: builder gaps found while building the demo world (DW1, 2026-12-15): plants and flowers named bare in a
// design are set after the blocks under them, a design built at a new place with its site work fitted to the ground
// there, a map art built instantly on its map square, and the longer words `!design` takes from the panel.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { instantActions, phaseOf, PHASE, setblockCommand, twoCell } from '../../src/skills/operator/instant.ts';
import { placementOf } from '../../src/skills/build/states.ts';
import { silentLogger } from '../../src/log.ts';
import type { Sender } from '../../src/chat/chat.ts';
import { CHAT_LINE_MAX, DesignCommand, wordsTooLong, type DesignHost } from '../../src/chat/commands-design.ts';
import { designAtArgs } from '../../src/chat/commands-build.ts';
import { requiredRole } from '../../src/chat/roles.ts';
import { inScope, newScope } from '../../src/chat/scope.ts';
import { commandMax, DESIGN_WORDS_MAX } from '../../src/health/panel/shared.ts';
import { designPlaces, designSite, type DesignFile } from '../../src/skills/build/design/answer.ts';
import { resolveDesignConfig } from '../../src/skills/build/design/config.ts';
import { designSystem } from '../../src/skills/build/design/prompt.ts';
import { loadPresets } from '../../src/skills/build/design/presets.ts';
import { listDesigns, loadDesign } from '../../src/skills/build/design/store.ts';
import { blockSchema } from '../../src/skills/build/formats/java.ts';
import { parseSpec } from '../../src/skills/build/spec.ts';
import { MAP_SIDE } from '../../src/skills/build/mapart.ts';
import type { BuildBlock, Cell } from '../../src/skills/build/types.ts';
import { SceneWorld, canGetOf } from './skills/design-scenes.ts';

describe('Track BD2 (3): plants and what lies on the ground hang on the block under them, named bare too', () => {
  it('bare wildflowers, petals and litter: on the block under them (before: plain blocks, any face)', () => {
    for (const n of ['wildflowers', 'pink_petals']) {
      const p = placementOf({ name: n });
      expect('need' in p && p.need).toEqual({ faces: ['up'], soil: true });
    }
    const litter = placementOf({ name: 'leaf_litter' });
    expect('need' in litter && litter.need).toEqual({ faces: ['up'] });
  });

  it('their phase is the hanging one, set after the plain blocks of the part and the parts round it (before: plain)', () => {
    for (const n of ['wildflowers', 'pink_petals', 'leaf_litter', 'sweet_berry_bush', 'short_dry_grass', 'firefly_bush', 'crimson_roots', 'nether_sprouts', 'wheat', 'azalea', 'open_eyeblossom']) expect([n, phaseOf(n)]).toEqual([n, PHASE.hangs]);
    for (const n of ['dirt', 'grass_block', 'mangrove_roots', 'crimson_stem', 'azalea_leaves', 'stone_bricks']) expect([n, phaseOf(n)]).toEqual([n, PHASE.plain]);
    // a castle's garden: dirt and the wildflowers on it, in one build (the castle's legend named them bare)
    const r = instantActions({ blocks: [{ pos: { x: 0, y: 128, z: 0 }, name: 'dirt' }, { pos: { x: 0, y: 129, z: 0 }, name: 'wildflowers' }], digs: [] });
    expect(r.actions.map((a) => (a.t === 'want' ? [a.name, a.phase] : a.t))).toEqual([
      ['dirt', PHASE.plain],
      ['wildflowers', PHASE.hangs],
    ]);
  });

  it('a cell set again is one /setblock with its states; a door or a bed is never set again by itself', () => {
    expect(setblockCommand({ pos: { x: 1, y: 2, z: 3 }, name: 'wildflowers', states: {} })).toBe('/setblock 1 2 3 wildflowers');
    expect(setblockCommand({ pos: { x: 1, y: 2, z: 3 }, name: 'torch', states: { torch_facing_direction: 'top' } })).toBe('/setblock 1 2 3 torch ["torch_facing_direction"="top"]');
    expect(twoCell({ pos: { x: 0, y: 0, z: 0 }, name: 'spruce_door', states: { upper_block_bit: false } })).toBe(true);
    expect(twoCell({ pos: { x: 0, y: 0, z: 0 }, name: 'bed', states: {} })).toBe(true);
    expect(twoCell({ pos: { x: 0, y: 0, z: 0 }, name: 'tall_grass', states: { upper_block_bit: true } })).toBe(true);
    expect(twoCell({ pos: { x: 0, y: 0, z: 0 }, name: 'wildflowers', states: {} })).toBe(false);
  });
});

// ---- (1) a saved design built somewhere else ---------------------------------------------------------------------------

const PRESETS = loadPresets().presets;
const HUT = /^EXAMPLE 1[\s\S]*?\n(\{.*\})$/m.exec(designSystem(PRESETS))![1]!;
const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const owner: Sender = { kind: 'player', name: 'Owner', xuid: '1' };
const sse = (text: string): string =>
  (
    [
      ['message_start', { type: 'message_start', message: { model: 'claude-fable-5-2', usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000, output_tokens: 1 } } }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1200 } }],
      ['message_stop', { type: 'message_stop' }],
    ] as const
  )
    .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
    .join('');

/**
 * The hut drawn on a superflat (grass at -61) round 100 -60 200; the new place round 520 200: grass at -58 (three
 * higher), with a hill two higher still north of z 199 (a log on it) and a hollow two lower south of z 201.
 */
const groundOf = (x: number, z: number): number => (x < 400 ? -61 : z < 199 ? -56 : z > 201 ? -60 : -58);
const world = new SceneWorld((x, y, z) => {
  if (x > 5000) return undefined; // (not loaded)
  const g = groundOf(x, z);
  if (x === 519 && z === 198 && y > g && y <= g + 3) return 'oak_log';
  return y > g ? 'air' : y === g ? 'grass_block' : y >= -63 ? 'dirt' : y === -64 ? 'bedrock' : undefined;
});

describe('Track BD2 (1): `!build design <name> at <place>` builds a copy there, its ground work fitted to the ground there (no call)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'bd2-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  let calls = 0;
  const host = (): DesignHost => {
    let t = Date.UTC(2026, 11, 15, 0);
    return {
      config: resolveDesignConfig({ monthlyUsd: 5 }),
      dir: join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs'),
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch: () => {
        calls++;
        return Promise.resolve(new Response(sse(HUT), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      },
      log: silentLogger,
      world: () => world,
      asker: () => ({ pos: { x: 100.5, y: -60, z: 200.5 }, yaw: 0 }),
      waypoint: (n) => (n === 'meadow' ? { x: 520, y: -57, z: 200 } : undefined),
      dimension: () => 0,
      stock: () => ({ carried: new Map([['cobblestone', 640], ['oak_planks', 256], ['dirt', 256], ['gravel', 64], ['glass', 64], ['torch', 32], ['oak_log', 64]]), home: new Map() }),
      canGet: (items) => canGetOf(items),
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      now: () => (t += 1000),
      schema: blockSchema(),
    };
  };
  /** Each column's surface once the design's digs and site work are done: the highest solid cell under its lowest block. */
  const surfaces = (d: DesignFile): Map<string, number> => {
    const dug = new Set(d.digs.map(([x, y, z]) => `${x},${y},${z}`));
    const site = new Set(designSite(d).map((b) => `${b.pos.x},${b.pos.y},${b.pos.z}`));
    const low = new Map<string, number>();
    for (const b of designPlaces(d)) {
      const k = `${b.pos.x},${b.pos.z}`;
      low.set(k, Math.min(low.get(k) ?? Infinity, b.pos.y));
    }
    const out = new Map<string, number>();
    for (const [k, yb] of low) {
      const [x, z] = k.split(',').map(Number) as [number, number];
      for (let y = yb - 1; y > -64; y--) {
        const key = `${x},${y},${z}`;
        const n = world.blockAt({ x, y, z })?.name ?? 'air';
        if (site.has(key) || (!dug.has(key) && n !== 'air')) {
          out.set(`${x - d.at[0]},${z - d.at[2]}`, y);
          break;
        }
      }
    }
    return out;
  };

  it('the hut moved: its structure kept, three higher; the hill cut down, the hollow filled, the log dug; the path laid again; the same ask builds the same copy', async () => {
    const c = new DesignCommand(host());
    const h = (c as unknown as { h: DesignHost }).h;
    await c.run({ sender: owner, args: 'a small hut'.split(' '), reply: () => undefined });
    expect(calls).toBe(1);
    const v1 = loadDesign(h.dir!, 'cobble_hut')!;
    const lines: string[] = [];
    const r = await c.placeAt('cobble_hut', ['520', '-57', '200'], 0, (m) => lines.push(m));
    expect(r).toEqual({ name: 'cobble_hut_at_520_200' });
    expect(calls).toBe(1); // no call
    // (Track RF58: the design named once, the place in the words; no cost said for a copy that made no call)
    expect(lines[0]).toMatch(/^design cobble_hut v1 moved to 520 -57 200: (on the ground|sunk [^,]+), \d+ columns of ground fitted \(\d+ cut down, \d+ filled up\)$/);
    expect(lines[1]).not.toMatch(/no call|cost/);
    const m = loadDesign(h.dir!, 'cobble_hut_at_520_200')!;
    expect(m.movedFrom).toEqual({ name: 'cobble_hut', rev: 1, at: [520, -57, 200], turn: 0 });
    // the structure: the same blocks, its middle over 520 200, three higher (as high over the feet given as over the old)
    const d = { x: m.at[0] - v1.at[0], y: m.at[1] - v1.at[1], z: m.at[2] - v1.at[2] };
    expect([d.y, m.size, m.rotation, m.blocks]).toEqual([3, v1.size, v1.rotation, v1.blocks]);
    expect(m.at[0] + Math.floor((m.size[0] - 1) / 2)).toBe(520);
    expect(m.at[2] + Math.floor((m.size[2] - 1) / 2)).toBe(200);
    const key = (b: BuildBlock) => `${b.pos.x},${b.pos.y},${b.pos.z} ${b.name} ${JSON.stringify(b.states ?? {})}`;
    expect(designPlaces(m).map(key).sort()).toEqual(designPlaces(v1).map((b) => key({ ...b, pos: { x: b.pos.x + d.x, y: b.pos.y + d.y, z: b.pos.z + d.z } })).sort());
    // the surface under every column of it as the old one was, three higher: on the hill, on the flat and in the hollow
    const s0 = surfaces(v1);
    const s1 = surfaces(m);
    expect(s1.size).toBe(s0.size);
    for (const [k, y] of s0) expect([k, s1.get(k)]).toEqual([k, y + 3]);
    // the hill and the log on it dug; the hollow filled with dirt
    const digs = new Set(m.digs.map(([x, y, z]) => `${x},${y},${z}`));
    const hillCol = designPlaces(m).find((b) => b.pos.z < 199)!.pos;
    expect(digs.has(`${hillCol.x},-56,${hillCol.z}`)).toBe(true);
    if (m.at[0] <= 519 && m.at[0] + m.size[0] > 519 && m.at[2] <= 198) expect(digs.has('519,-55,198')).toBe(true);
    const dirt = designSite(m).filter((b) => b.name === 'dirt' && b.pos.z > 201);
    expect(dirt.length).toBeGreaterThan(0);
    // the gravel path in front of the door: laid again, moved with it
    const gravel = (x: DesignFile, o = { x: 0, y: 0, z: 0 }) => designSite(x).filter((b) => b.name === 'gravel').map((b) => `${b.pos.x + o.x},${b.pos.y + o.y},${b.pos.z + o.z}`).sort();
    expect(gravel(v1).length).toBeGreaterThan(0);
    expect(gravel(m)).toEqual(gravel(v1, d));
    // the same ask again: the same copy, nothing saved again; another place: another copy
    const again: string[] = [];
    expect(await c.placeAt('cobble_hut', ['520', '-57', '200'], 0, (l) => again.push(l))).toEqual({ name: 'cobble_hut_at_520_200' });
    expect(again).toEqual([]);
    expect(await c.placeAt('cobble_hut', ['meadow'], 90, () => undefined)).toEqual({ name: 'cobble_hut_at_meadow' });
    const t = loadDesign(h.dir!, 'cobble_hut_at_meadow')!;
    expect([t.rotation, t.size]).toEqual([(v1.rotation + 90) % 360, [v1.size[2], v1.size[1], v1.size[0]]]);
    expect(listDesigns(h.dir!).map((x) => x.name).sort()).toEqual(['cobble_hut', 'cobble_hut_at_520_200', 'cobble_hut_at_meadow']);
    // refusals: an unknown design, a place not loaded, a place not known
    expect(await c.placeAt('nohut', ['meadow'], 0, () => undefined)).toBe('no design nohut (!design list)');
    expect(await c.placeAt('cobble_hut', ['nowhere'], 0, () => undefined)).toBe('no waypoint nowhere (a point is x y z, a waypoint or here)');
    const far = await c.placeAt('cobble_hut', ['9000', '-57', '9000'], 0, () => undefined);
    expect(typeof far === 'string' ? far : '').toMatch(/^the place 9000 -57 9000 is not loaded: I must be near it/);
  });

  it("the words: the place, a turn, the rest for the build; the owner's", () => {
    expect(designAtArgs(['design', 'castle', 'at', 'home'])).toEqual({ name: 'castle', where: ['home'], turn: 0, rest: [] });
    expect(designAtArgs(['design', 'Castle', 'at', '10', '64', '-20', '180', 'instant', 'yes'])).toEqual({ name: 'castle', where: ['10', '64', '-20'], turn: 180, rest: ['instant', 'yes'] });
    expect(designAtArgs(['design', 'castle', 'at'])).toMatch(/^usage: !build design <name> at <x y z\|waypoint\|here>/);
    expect(designAtArgs(['design', 'castle'])).toBeUndefined();
    expect(designAtArgs(['design', 'castle', 'fetch'])).toBeUndefined();
    expect(requiredRole('build', ['design', 'castle', 'at', 'home'])).toBe('owner');
    expect(requiredRole('build', ['design', 'castle'])).toBe('member');
  });
});

// ---- (2) a map art built instantly ----------------------------------------------------------------------------------

describe('Track BD2 (2): `!build file <name> map [x z] instant`: flat at one level from the ground, a noob line, what is over it cleared', () => {
  /** A 128 x 1 x 128 art: white with a black first row; the ground at 70, a hill at 74 in its north-east, a hollow at 66. */
  const art = (rows = MAP_SIDE) => ({ name: 'art', size: { x: MAP_SIDE, y: 1, z: rows }, blocks: Array.from({ length: MAP_SIDE * rows }, (_, i) => ({ pos: { x: i % MAP_SIDE, y: 0, z: Math.floor(i / MAP_SIDE) }, name: Math.floor(i / MAP_SIDE) === 0 ? 'black_concrete' : 'white_concrete' })) });
  // the map square holding 0 0 runs from -64 to 63
  const ground = (x: number, z: number): number => (x >= 40 && z < -40 ? 74 : x < -50 && z > 50 ? 66 : 70);
  const blockAt = (p: Cell): string | undefined => (p.y <= ground(p.x, p.z) ? 'grass_block' : p.x === 0 && p.z === 0 && p.y <= 73 ? 'oak_log' : 'air');
  const above = (x: number, z: number, y: number) => {
    for (let yy = 80; yy >= y; yy--) {
      const n = blockAt({ x, y: yy, z });
      if (n !== 'air') return { y: yy, name: n! };
    }
    return undefined;
  };
  const ctx = (file = art()) => ({ feet: { x: 0, y: 71, z: 0 }, load: () => file, ground: (x: number, z: number) => ground(x, z), above, instantMap: { blockAt } });

  it('the most common ground (70): the art at 71, a noob line north at z -65, the hill and the log over it cleared, the hollow left under it', () => {
    const r = parseSpec(['file', 'art', 'map', '0', '0'], ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ys = new Set(r.spec.places.map((b) => b.pos.y));
    expect([...ys]).toEqual([71]); // flat (before: over the highest ground, 75, with no clearing)
    expect(r.spec.places.length).toBe(MAP_SIDE * MAP_SIDE + MAP_SIDE);
    // the noob line: the first row's blocks again one north
    const noob = r.spec.places.filter((b) => b.pos.z === -65);
    expect([noob.length, new Set(noob.map((b) => b.name))]).toEqual([MAP_SIDE, new Set(['black_concrete'])]);
    // what stands over it: the hill (72..74 over its 71) and the log (72, 73) dug; nothing under the hollow filled
    const hill = 24 * 25 * 3; // x 40..63, z -65 (the noob line) .. -41
    expect(r.spec.digs!.length).toBe(hill + 2);
    expect(r.spec.digs).toContainEqual({ x: 0, y: 73, z: 0 });
    expect(r.spec.note).toMatch(/^map square -64 -64 to 63 63; level 71, one over the most common ground \(70: \d+ of 16384 columns\); noob line added at z -65; 1802 blocks over it cleared \(601 columns\); 182 columns float over lower ground$/);
    expect(r.args).toEqual(['file', 'art', 'map', '-64', '71', '-64']);
  });

  it('a file with its noob line: none added; a y given: that level; valley: refused', () => {
    const r = parseSpec(['file', 'art', 'map', '0', '60', '0'], ctx(art(MAP_SIDE + 1)));
    expect(r.ok && [new Set(r.spec.places.map((b) => b.pos.y)), r.spec.places.length, Math.min(...r.spec.places.map((b) => b.pos.z))]).toEqual([new Set([60]), MAP_SIDE * (MAP_SIDE + 1), -65]);
    expect(r.ok && r.spec.note).toMatch(/level 60 \(given\)/);
    expect(r.ok && r.spec.note).not.toMatch(/noob line/);
    expect(parseSpec(['file', 'art', 'map', '0', '0', 'valley'], ctx())).toEqual({ ok: false, error: 'map: an instant map art is flat (no valley): !build file <name> map [x z | x y z] instant' });
  });
});

// ---- (4) the longer words of a !design from the panel ------------------------------------------------------------

describe('Track BD2 (4): a !design takes 1000 characters of words from the panel; the game chat keeps its line and says how much fits', () => {
  const castle = 'a large gothic castle about 70 across on this hilltop, terraced into the slope with towers at each corner, '.repeat(5).trim();

  it('the panel: a !design line up to its own limit; every other command 256', () => {
    expect(castle.length).toBeGreaterThan(256);
    expect(commandMax(`!design at 19950 129 -365 ${castle}`)).toBe(DESIGN_WORDS_MAX + 160);
    expect(commandMax('!goto 1 2 3')).toBe(256);
    expect(wordsTooLong(['at', '1', '2', '3', ...castle.split(' ')], 'panel')).toBeUndefined();
    expect(wordsTooLong(['change', 'castle', ...'x'.repeat(DESIGN_WORDS_MAX + 1).split(' ')], 'panel')).toBe(`design: the words are ${DESIGN_WORDS_MAX + 1} characters: at most ${DESIGN_WORDS_MAX}`);
  });

  it('the game chat: a line as long as the chat holds is refused, with how many characters of words fit', () => {
    const args = ['change', 'castle', ...castle.split(' ')];
    const head = '!design change castle ';
    expect(wordsTooLong(args, 'chat')).toBe(`design: a game chat line holds ${CHAT_LINE_MAX} characters, and the game cuts a longer one: ${CHAT_LINE_MAX - 1 - head.length} characters of words fit after "!design change castle" (these are ${castle.length} characters); the panel takes ${DESIGN_WORDS_MAX}`);
    expect(wordsTooLong(['change', 'castle', 'add', 'a', 'chimney'], 'chat')).toBeUndefined();
    expect(wordsTooLong(['list'], 'chat')).toBeUndefined();
    // through the command, said in the game's chat: refused before any call
    const lines: string[] = [];
    const c = new DesignCommand({ config: resolveDesignConfig({}), dir: undefined, key: () => ({ state: 'unset' }), log: silentLogger, world: () => undefined, asker: () => undefined, waypoint: () => undefined, dimension: () => 0, stock: () => undefined, canGet: () => [], bill: () => undefined, taken: () => false, presets: () => PRESETS, now: () => 0 } as unknown as DesignHost);
    void inScope(newScope('chat', '!design'), () => c.run({ sender: owner, args, reply: (m) => lines.push(m) }));
    expect(lines[0]).toMatch(/^design: a game chat line holds 256 characters/);
  });
});
