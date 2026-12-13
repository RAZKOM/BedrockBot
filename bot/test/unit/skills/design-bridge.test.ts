// decision 0170 addendum 2, docs/build.md "Bridges", docs/dev/design.md "A bridge": `!design bridge` plans a bridge
// between two points from copies of a span segment with no call (the line, a turn, the rise by steps, the supports,
// the ends' landings, the strip of ground it keeps), checks it like any design and walks its deck end to end; words
// beyond its supports go to one call with the plan (a recorded answer here); it refuses what it cannot draw.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DesignCommand, type DesignHost } from '../../../src/chat/commands-design.ts';
import type { Sender } from '../../../src/chat/chat.ts';
import { placeAnswer } from '../../../src/skills/build/design/answer.ts';
import { BRIDGE_LIMITS, bridgeAnswer, deckFamily, feetAt, planBridge, presetSegment, segmentOf, supportsOf, walkErrors, type BridgePlan, type Supports } from '../../../src/skills/build/design/bridge.ts';
import { checkDesign } from '../../../src/skills/build/design/check.ts';
import { DESIGN_JOB_MODELS, resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { columnIn, rowsOf, siteFromSnapshot, siteText, snapshotSite } from '../../../src/skills/build/design/site.ts';
import { loadDesign } from '../../../src/skills/build/design/store.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import type { Cell } from '../../../src/skills/build/types.ts';
import { gapWorld, SceneWorld } from './design-scenes.ts';

const PRESETS = loadPresets().presets;
const schema = blockSchema()!;
const SEG = presetSegment(PRESETS.get('bridge_segment')!);
if (typeof SEG === 'string') throw new Error(SEG);
const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;

const A = { x: 103, y: 64, z: 200 };
const B = { x: 127, y: 67, z: 200 };

function plan(world: SceneWorld, from: Cell, to: Cell, supports: Supports = { kind: 'pillars' }): BridgePlan {
  const r = planBridge(world, { from: feetAt(world, from), to: feetAt(world, to), segment: SEG as never, supports, schema });
  if (!r.ok) throw new Error(r.why);
  return r.plan;
}

/** A plan placed and checked as `!design bridge` does: the check's errors and the walk's. */
function checked(p: BridgePlan): { errors: string[]; walk: string[]; site: number; blocks: number } {
  const slice = siteFromSnapshot(snapshotSite(p.slice));
  const placed = placeAnswer(bridgeAnswer(p, 'bridge', 'a test bridge'), slice.origin, PRESETS, BRIDGE_LIMITS);
  if (!placed.ok) throw new Error(placed.errors.join('; '));
  const res = checkDesign(placed.placed, { slice, schema, bill: () => [] });
  return { errors: res.errors, walk: walkErrors(placed.placed, res, slice, p.from, p.to, p.corner), site: res.site.length, blocks: res.blocks };
}

describe('the bridge plan (no call)', () => {
  it('a straight line across a 20-wide gap rising 3: copies of the segment, three steps, pillars at the posts, walkable', () => {
    const p = plan(gapWorld(), A, B);
    expect(p).toMatchObject({ length: 24, rise: 3, steps: 3 });
    expect(p.copies).toBe(Math.ceil(25 / SEG.step));
    expect(p.pillars).toBeGreaterThanOrEqual(2);
    expect(p.corner).toBeUndefined();
    // the deck climbs by one at most from station to station
    for (let i = 1; i < p.stations.length; i++) expect(Math.abs(p.stations[i]!.pos.y - p.stations[i - 1]!.pos.y)).toBeLessThanOrEqual(1);
    expect(p.stations[0]!.pos.y).toBe(63);
    expect(p.stations.at(-1)!.pos.y).toBe(66);
    // the steps are stairs of the deck's family, rising toward the far end
    const stairs = p.blocks.filter((b) => b.name.endsWith('_stairs'));
    expect(stairs.length).toBeGreaterThanOrEqual(3);
    // where the deck meets the far bank the ground is the deck: nothing dug there before it is reachable
    expect(p.blocks.filter((b) => b.pos.x >= 125 && b.pos.y <= 66)).toEqual([]);
    const c = checked(p);
    expect(c.errors).toEqual([]);
    expect(c.walk).toEqual([]);
    expect(c.site).toBeGreaterThan(0); // the pillars (site work, built first)
  });

  it('the same line the other way falls by steps and walks the same', () => {
    const p = plan(gapWorld(), B, A);
    expect(p).toMatchObject({ length: 24, rise: -3, steps: 3 });
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('a level line along z', () => {
    const w = new SceneWorld((x, y, z) => {
      const gap = z >= 205 && z <= 214;
      if (gap) return y <= 55 ? 'stone' : 'air';
      return y > 63 ? 'air' : y === 63 ? 'grass_block' : 'dirt';
    });
    const p = plan(w, { x: 100, y: 64, z: 202 }, { x: 100, y: 64, z: 217 });
    expect(p).toMatchObject({ length: 15, rise: 0, steps: 0 });
    expect(p.stations.every((s) => s.heading === 'south')).toBe(true);
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('a turn: two runs with a corner square, its pillars and rails, still walked end to end', () => {
    const w = new SceneWorld((_x, y) => (y > 63 ? 'air' : y === 63 ? 'grass_block' : 'dirt'));
    const p = plan(w, { x: 100, y: 64, z: 200 }, { x: 130, y: 64, z: 220 }, { kind: 'none' });
    expect(p.corner).toBeDefined();
    expect([p.corner!.x, p.corner!.z]).toEqual([130, 200]); // the longer run first
    expect(p.stations.filter((s) => s.kind === 'corner')).toHaveLength(1);
    expect(new Set(p.stations.map((s) => s.heading))).toEqual(new Set(['east', 'south']));
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('a segment that cannot turn is refused with the plain line: the points must share an x or a z', () => {
    const even = segmentOf('even', [['pp'], ['..'], ['..']], { p: 'oak_planks' }, [0, 0, 1]);
    if (typeof even === 'string') throw new Error(even);
    const w = new SceneWorld((x, y) => (y > 63 ? 'air' : 'grass_block'));
    const r = planBridge(w, { from: { x: 100, y: 64, z: 200 }, to: { x: 120, y: 64, z: 210 }, segment: even, supports: { kind: 'none' }, schema });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.why).toMatch(/do not share an x or a z.*give two points on one line \(the same x or the same z\)$/);
  });

  it('a rise steeper than one a block is refused', () => {
    const w = new SceneWorld((x, y) => (y > (x >= 110 ? 70 : 63) ? 'air' : 'stone'));
    const r = planBridge(w, { from: { x: 105, y: 64, z: 0 }, to: { x: 110, y: 71, z: 0 }, segment: SEG, supports: { kind: 'none' }, schema });
    expect(!r.ok && r.why).toMatch(/^a rise of 7 over 6 blocks is steeper than one up a block$/);
  });

  it('supports: none, arches (more site work than pillars), and a material', () => {
    const w = gapWorld();
    const pillars = plan(w, A, B);
    const none = plan(w, A, B, { kind: 'none' });
    const arches = plan(w, A, B, { kind: 'arches' });
    const cobble = plan(w, A, B, { kind: 'pillars', block: 'cobblestone' });
    expect(none.pillars).toBe(0);
    expect(none.fill.filter((b) => b.pos.y < 62).length).toBe(0); // nothing under the deck (the landings aside)
    expect(arches.fill.length).toBeGreaterThan(pillars.fill.length);
    expect(cobble.fill.some((b) => b.name === 'cobblestone')).toBe(true);
    for (const p of [none, arches, cobble]) expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('over water the posts get no pillar (the builder does not build in liquids), and the reply says so', () => {
    const p = plan(gapWorld({ water: true }), A, B);
    expect(p.pillars).toBe(0);
    expect(p.notes.join(' ')).toMatch(/over water or lava have no pillar \(the builder does not build in liquids\)/);
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('a dry pit with no way out keeps its pillars out (the bot builds a pillar from its foot and could not climb out)', () => {
    // (Track B41: 19 deep, past the column out of a pit; B40's 13 deep is climbed out of now)
    const p = plan(gapWorld({ closed: true, floor: 44 }), A, B);
    expect(p.pillars).toBe(0);
    expect(p.notes.join(' ')).toMatch(/over a pit I could not climb out of have no pillar/);
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('Track B40: a dry pit no walk leaves but whose sides the builder cuts steps up (3 and 6 high) gets its pillars', () => {
    // (B39 kept them out: the builder stood on the floor of a gap 3 deep for good; it climbs out by steps now)
    const p = plan(gapWorld({ closed: true, floor: 60 }), A, B);
    expect(p.pillars).toBeGreaterThan(0);
    expect(p.notes.join(' ')).not.toMatch(/could not climb out/);
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('Track B41: a dry pit 13 deep (past the steps cut up its side) gets its pillars: the builder climbs out on a column', () => {
    // (B40 kept them out: a side over 6 high was not climbed)
    const p = plan(gapWorld({ closed: true }), A, B);
    expect(p.pillars).toBeGreaterThan(0);
    expect(p.notes.join(' ')).not.toMatch(/could not climb out/);
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('the ends meet the ground: a landing down to an end lower than the deck', () => {
    // the near end stands on a bank that falls away: the deck starts at the feet and the landing fills under it
    const w = new SceneWorld((x, y) => {
      const top = x < 100 ? 60 : x <= 104 ? 63 : x <= 124 ? 40 : 63;
      return y > top ? 'air' : y === top ? 'grass_block' : 'dirt';
    });
    const p = plan(w, { x: 102, y: 64, z: 0 }, { x: 127, y: 64, z: 0 });
    expect(checked(p)).toMatchObject({ errors: [], walk: [] });
  });

  it('refuses: two points more than 256 apart, a line through a player-built block, an unloaded part (which part to visit)', () => {
    const w = gapWorld();
    const far = planBridge(w, { from: A, to: { x: A.x + 257, y: 64, z: 200 }, segment: SEG, supports: { kind: 'pillars' }, schema });
    expect(!far.ok && far.why).toBe('the two points are 257 blocks apart along the ground: a bridge reaches 256 at most');
    const built = gapWorld();
    for (let y = 64; y <= 66; y++) built.set({ x: 104, y, z: 200 }, 'oak_planks');
    const b = planBridge(built, { from: feetAt(built, A), to: feetAt(built, B), segment: SEG, supports: { kind: 'pillars' }, schema });
    expect(!b.ok && b.why).toMatch(/^the line runs through .* a player built \(at 104 6\d 200.*\): choose ends round them$/);
    const unl = gapWorld({ unloadedFrom: 118 });
    const u = planBridge(unl, { from: A, to: { x: 127, y: 67, z: 200 }, segment: SEG, supports: { kind: 'pillars' }, schema });
    expect(!u.ok && u.why).toMatch(/^the line is not loaded from x 118 z \d+ \(\d+ blocks from the first end\).*take me near that part first \(!goto 118 /);
  });

  it('the walk check finds a deck that does not walk: a missing deck block, a step of two', () => {
    const p = plan(gapWorld(), A, B, { kind: 'none' });
    const mid = p.stations[10]!.pos;
    const broken: BridgePlan = { ...p, blocks: p.blocks.filter((b) => !(b.pos.x === mid.x && b.pos.y === mid.y)) };
    const c = checked(broken);
    expect(c.walk.length).toBe(1);
    expect(c.walk[0]).toMatch(/^the bridge cannot be walked from one end to the other: .* the walk stops near /);
  });
});

describe('the strip it keeps', () => {
  it('a strip 16 to each side of the line: rows apart from its side, the columns far from the line left out, kept and read back', () => {
    const p = plan(gapWorld(), A, B);
    const s = p.slice;
    expect(rowsOf(s)).toBeLessThan(s.side);
    expect(columnIn(s, 0, 0)).toBe(true); // 16 out from the first end along x, 16 off the line: inside (Chebyshev)
    const snap = snapshotSite(s);
    expect(snap.mask?.length).toBeGreaterThan(0);
    const back = siteFromSnapshot(snap);
    expect(rowsOf(back)).toBe(rowsOf(s));
    for (let z = 0; z < rowsOf(s); z += 3) for (let x = 0; x < s.side; x += 3) expect(columnIn(back, x, z)).toBe(columnIn(s, x, z));
    expect(back.bridge).toBe(s.bridge);
    expect(siteText(back)).toContain(s.bridge!);
  });

  it('the segment: bridge_segment along z, its walk in the middle; deck families', () => {
    expect(SEG).toMatchObject({ name: 'bridge_segment', walk: (SEG.width - 1) / 2 });
    expect(deckFamily('oak_planks', schema)).toEqual({ stairs: 'oak_stairs', slab: 'oak_slab' });
    expect(deckFamily('stone_bricks', schema)).toEqual({ stairs: 'stone_brick_stairs', slab: 'stone_brick_slab' });
    expect(deckFamily('cobblestone', schema)).toMatchObject({ stairs: 'stone_stairs' });
  });

  it('the words: supports alone need no call, anything more does', () => {
    expect(supportsOf('', schema)).toEqual({ supports: { kind: 'pillars' }, rest: '' });
    expect(supportsOf('no supports', schema)).toEqual({ supports: { kind: 'none' }, rest: '' });
    expect(supportsOf('with arches', schema)).toEqual({ supports: { kind: 'arches' }, rest: '' });
    expect(supportsOf('cobblestone pillars', schema)).toEqual({ supports: { kind: 'pillars', block: 'cobblestone' }, rest: '' });
    expect(supportsOf('arches of stone_bricks', schema)).toEqual({ supports: { kind: 'arches', block: 'stone_bricks' }, rest: '' });
    expect(supportsOf('with lamps every 8 and arches', schema)).toEqual({ supports: { kind: 'arches' }, rest: 'lamps every 8' });
  });
});

describe('!design bridge (the command, a fake host)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-bridge-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const owner: Sender = { kind: 'player', name: 'Owner', xuid: '1' };

  function host(o: Partial<DesignHost> = {}): DesignHost {
    const world = gapWorld();
    let t = Date.UTC(2026, 11, 9, 12);
    return {
      config: resolveDesignConfig({ monthlyUsd: 2 }),
      dir: join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs'),
      key: () => ({ state: 'unset' }),
      log: silentLogger,
      world: () => world,
      asker: () => ({ pos: { x: A.x + 0.5, y: A.y, z: A.z + 0.5 }, yaw: 0 }),
      waypoint: (n) => (n === 'far' ? { x: B.x, y: B.y, z: B.z } : undefined),
      dimension: () => 0,
      stock: () => ({ carried: new Map([['oak_planks', 640], ['oak_fence', 128], ['oak_stairs', 32], ['stone_bricks', 256]]), home: new Map() }),
      canGet: () => [],
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      self: () => ({ x: A.x + 0.5, y: A.y, z: A.z + 0.5 }),
      now: () => (t += 1000),
      schema,
      ...o,
    };
  }
  async function run(h: DesignHost, args: string): Promise<string[]> {
    const lines: string[] = [];
    await new DesignCommand(h).run({ sender: owner, args: args.split(' '), reply: (m) => lines.push(m) });
    return lines;
  }

  it('the plain bridge: no key needed, no call, $0; saved as a design with its bridge and its strip', async () => {
    const h = host();
    const lines = await run(h, 'bridge here to far');
    expect(lines[0]).toMatch(/^design bridge: a bridge of bridge_segment, 24 blocks along, a rise of 3 by 3 steps, \d+ pillars$/);
    expect(lines[1]).toMatch(/^\d+ wide, \d+ tall, \d+ deep: \d+ blocks \+ \d+ for the ground work; .*; no call, no cost; details and materials in the panel \(Designs\); !build design bridge builds it$/);
    expect(lines).toHaveLength(2);
    const d = loadDesign(h.dir!, 'bridge')!;
    expect(d).toMatchObject({ usd: 0, model: 'none', bridge: { from: [103, 64, 200], to: [127, 67, 200], using: 'bridge_segment', supports: 'pillars', length: 24 } });
    expect(d.slice).toBeDefined();
  });

  it('coordinates, `using` a span preset, supports words; a second one gets the next name', async () => {
    const h = host();
    const lines = await run(h, 'bridge 103 64 200 to 127 67 200 using bridge_segment no supports');
    expect(lines[0]).toMatch(/, no supports$/);
    expect((await run(h, 'bridge here to far with arches'))[0]).toMatch(/^design bridge_2: /);
  });

  it('refuses plainly: a point it cannot read, a segment that is not a span, the planner\'s refusals', async () => {
    const h = host();
    expect(await run(h, 'bridge nowhere to far')).toEqual(['design: bridge: no waypoint nowhere (a point is x y z, a waypoint or here)']);
    expect((await run(h, 'bridge here to far using large_house'))[0]).toMatch(/^design: bridge: .*span/);
    expect(await run(h, 'bridge here to 400 64 200')).toEqual(['design: no bridge: the two points are 297 blocks apart along the ground: a bridge reaches 256 at most']);
    expect((await run(h, 'bridge here')).at(0)).toMatch(/^usage: !design bridge /);
  });

  it('words beyond supports go to one call (a recorded answer); without a key it says so and calls nothing', async () => {
    const h = host();
    const lines = await run(h, 'bridge here to far with lamps every 8');
    expect(lines.at(-1)).toMatch(/^design: no Claude API key/);
    // with a key: the plan goes to the call and the answer is checked and walked like the plain one
    const sent: string[] = [];
    const k = host({
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch: (async (_u: string | URL, init?: RequestInit) => {
        await Promise.resolve();
        const body = JSON.parse(init?.body as string) as { model: string; messages: { content: { text: string }[] }[] };
        expect(body.model).toBe(DESIGN_JOB_MODELS.bridge);
        sent.push(body.messages[0]!.content.map((c) => c.text).join('\n'));
        const plain = planBridge(gapWorld(), { from: feetAt(gapWorld(), A), to: feetAt(gapWorld(), B), segment: SEG, supports: { kind: 'pillars' }, schema });
        if (!plain.ok) throw new Error(plain.why);
        const a = bridgeAnswer(plain.plan, 'lamp_bridge', 'a bridge with lamps every 8');
        return new Response(sseOf(JSON.stringify(a)), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch,
    });
    const out = await run(k, 'bridge here to far with lamps every 8');
    expect(out[0]).toMatch(/^designing a bridge of bridge_segment, 24 blocks along: "with lamps every 8"/);
    expect(out[1]).toMatch(/^design lamp_bridge: a bridge of bridge_segment, 24 blocks along, .*: a bridge with lamps every 8$/);
    expect(out.at(-1)).toMatch(/; this design cost \$\d/);
    expect(sent[0]).toContain('BRIDGE');
    expect(loadDesign(k.dir!, 'lamp_bridge')).toMatchObject({ bridge: { length: 24 } });
  });

  it('the recorded calls (two real answers: lanterns on the posts; a turn with arches) replay to the same lines', async () => {
    const rec = JSON.parse(readFileSync(new URL('../fixtures/design/bridge-rounds.json', import.meta.url), 'utf8')) as { presets: string[]; steps: { args: string[]; lines: string[]; rounds: string[] }[] };
    expect(rec.presets).toEqual([...PRESETS.keys()].sort());
    for (const step of rec.steps) {
      let n = 0;
      const h = host({
        key: () => ({ state: 'set', key: KEY, source: 'file' }),
        fetch: (async () => { await Promise.resolve(); return new Response(step.rounds[Math.min(n++, step.rounds.length - 1)], { status: 200, headers: { 'content-type': 'text/event-stream' } }); }),
        stock: () => ({ carried: new Map([['oak_planks', 640], ['oak_fence', 128], ['oak_stairs', 32], ['stone_bricks', 256], ['torch', 32], ['lantern', 16]]), home: new Map() }),
        config: resolveDesignConfig({ monthlyUsd: 25, model: 'claude-fable-5-2' }), // (recorded on Fable 5.2: its usage priced as Fable's)
      });
      const lines = await run(h, step.args.join(' '));
      expect(lines[0]).toMatch(/^designing a bridge of bridge_segment, \d+ blocks along: "with /); // the words as asked (recorded before they were)
      expect(lines.slice(1)).toEqual(step.lines.slice(1));
      const d = loadDesign(h.dir!, /^design ([^\s:]+)/.exec(step.lines[1]!)![1]!)!;
      expect(d.bridge?.length).toBeGreaterThan(20);
      expect(d.need?.lantern).toBeGreaterThan(0);
    }
  });
});

/** An answer streamed as the API does (message_start, one text block, the usage). */
function sseOf(text: string): string {
  const ev = (e: string, d: unknown): string => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
  return [
    ev('message_start', { type: 'message_start', message: { model: 'claude-fable-5-2', usage: { input_tokens: 9000, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000, output_tokens: 1 } } }),
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }),
    ev('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 6000 } }),
    ev('message_stop', { type: 'message_stop' }),
  ].join('');
}
