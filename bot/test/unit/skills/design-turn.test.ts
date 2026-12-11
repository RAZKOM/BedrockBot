// Track DG7 (decision 0170 addendum 6, docs/build.md "Design"): a design call you can follow (`!design status`, the
// panel's card: the model, the round, the phase and the answer's tokens as they stream), cut by the owner (`!design
// cancel`: what it spent is still counted and said), and a design turned with no call (`!design turn`, and a change whose
// words ask only for a turn): the structure and its block states turned about the footprint's middle, its site work
// with it where the ground lies the same, refused with the change call offered where it does not (the castle on the hills).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../../src/log.ts';
import { DesignCommand, type DesignHost } from '../../../src/chat/commands-design.ts';
import { requiredRole } from '../../../src/chat/roles.ts';
import { DesignsLive } from '../../../src/health/panel/designs.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { ANSWER_CHARS_PER_TOKEN, StreamState } from '../../../src/skills/build/design/api.ts';
import { designPlaces } from '../../../src/skills/build/design/answer.ts';
import { resolveDesignConfig } from '../../../src/skills/build/design/config.ts';
import { designSystem } from '../../../src/skills/build/design/prompt.ts';
import { loadPresets } from '../../../src/skills/build/design/presets.ts';
import { loadDesign, monthSpend, spendFile } from '../../../src/skills/build/design/store.ts';
import { frontOf, parseTurn, turnAnswer, turnAsked, turnBetween, turnCardinal } from '../../../src/skills/build/design/turn.ts';
import { siteFromSnapshot } from '../../../src/skills/build/design/site.ts';
import { listVersions, loadSite } from '../../../src/skills/build/design/versions.ts';
import { billOf } from '../../../src/skills/build/bill.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import type { Sender } from '../../../src/chat/chat.ts';
import { SceneWorld, canGetOf, flatHouse, hillsWorld, hillTop, recipes } from './design-scenes.ts';

const PRESETS = loadPresets().presets;
const HUT = /^EXAMPLE 1[\s\S]*?\n(\{.*\})$/m.exec(designSystem(PRESETS))![1]!;
const KEY = `sk-ant-api03-${'x'.repeat(93)}AA`;
const owner: Sender = { kind: 'player', name: 'Owner', xuid: '1' };

const sse = (events: readonly (readonly [string, unknown])[]): string => events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join('');
const start = (model = 'claude-fable-5-2') => ['message_start', { type: 'message_start', message: { model, usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000, output_tokens: 1 } } }] as const;
/** A whole answer's stream (a thinking block, then the text). */
const answerStream = (text: string): string =>
  sse([
    start(),
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 1 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1200 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);

/** A fetch whose stream the test feeds (`push`), cut when its request's signal aborts (as Node's fetch does). */
function slowFetch() {
  let push: (s: string) => void = () => undefined;
  let close: () => void = () => undefined;
  let called = 0;
  let sentNow: () => void = () => undefined;
  const asked = new Promise<void>((r) => (sentNow = r));
  const fetch = ((_u: string | URL, init?: RequestInit) => {
    called++;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        push = (s) => c.enqueue(new TextEncoder().encode(s));
        close = () => c.close();
        init?.signal?.addEventListener('abort', () => c.error(new DOMException('This operation was aborted', 'AbortError')));
      },
    });
    sentNow();
    return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  }) as typeof globalThis.fetch;
  return { fetch, push: (s: string) => push(s), close: () => close(), asked, calls: () => called };
}

const tick = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

describe('Track DG7: the words of a change that ask only for a turn', () => {
  it("the owner's words, and the other ways of saying a turn", () => {
    expect(turnAsked("Can we change the orientation of the castle so its facing the opposite way? I.e. the entrance should be 180degrees rotated. Up to you how you handle the interior.")).toEqual({ deg: 180 });
    expect(turnAsked('rotate it 180')).toEqual({ deg: 180 });
    expect(turnAsked('facing the opposite way')).toEqual({ deg: 180 });
    expect(turnAsked('turn it around please')).toEqual({ deg: 180 });
    expect(turnAsked('entrance to the north')).toEqual({ to: 'north' });
    expect(turnAsked('make the front face east')).toEqual({ to: 'east' });
    expect(turnAsked('rotate it 90 degrees')).toEqual({ deg: 90 });
    expect(turnAsked('turn it 90 degrees counterclockwise')).toEqual({ deg: 270 });
    expect(turnAsked('a quarter turn to the left')).toEqual({ deg: 270 });
    expect(turnAsked('rotate -90')).toEqual({ deg: 270 });
  });

  it('anything more, or two turns that differ, is the change call', () => {
    for (const w of ['rotate it 180 and add a tower', 'add a chimney', 'make the roof stone', 'turn the windows into glass panes', 'rotate the tower 90', 'rotate it 90, then rotate it 180', 'mirror it', 'turn it 45 degrees', 'move the entrance to the north wall'])
      expect(turnAsked(w), w).toBeUndefined();
  });

  it('degrees and sides', () => {
    expect(['90', '180', '270', '-90', '450', '45', 'x'].map(parseTurn)).toEqual([90, 180, 270, 270, 90, undefined, undefined]);
    expect(turnCardinal('north', 90)).toBe('east');
    expect(turnCardinal('west', 180)).toBe('east');
    expect(turnBetween('north', 'west')).toBe(270);
    expect(turnBetween('south', 'south')).toBe(0);
    // the front: the footprint's side nearest a door; none: the side that faced the owner
    const door = { pos: { x: 12, y: 0, z: 10 }, name: 'wooden_door' };
    expect(frontOf([door], { x: 10, y: 0, z: 10 }, { x: 5, y: 4, z: 5 }, 'south')).toEqual({ side: 'north', door: true });
    expect(frontOf([], { x: 10, y: 0, z: 10 }, { x: 5, y: 4, z: 5 }, 'south')).toEqual({ side: 'north', door: false });
  });
});

describe('Track DG7: `!design turn` and a change that only turns (no call)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-turn-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  function host(fetch: typeof globalThis.fetch): DesignHost {
    const scene = flatHouse();
    let t = Date.UTC(2026, 11, 11, 0);
    return {
      config: resolveDesignConfig({ monthlyUsd: 5 }),
      dir: join(tmp, `c${Math.random().toString(36).slice(2)}`, 'build', 'designs'),
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch,
      log: silentLogger,
      world: () => scene.world,
      asker: () => ({ pos: { x: scene.feet.x + 0.5, y: scene.feet.y, z: scene.feet.z + 0.5 }, yaw: 0 }),
      waypoint: () => undefined,
      dimension: () => 0,
      stock: () => ({ carried: new Map(scene.carried), home: new Map(scene.home) }),
      canGet: (items) => canGetOf(items),
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      now: () => (t += 1000),
      schema: blockSchema(),
    };
  }
  const say = async (c: DesignCommand, args: string): Promise<string[]> => {
    const lines: string[] = [];
    await c.run({ sender: owner, args: args.split(' '), reply: (m) => lines.push(m) });
    return lines;
  };

  it('turns the hut 180 about its middle: its door faces the other way, its path and footing with it; no call, no cost', async () => {
    let calls = 0;
    const h = host(() => {
      calls++;
      return Promise.resolve(new Response(answerStream(HUT), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    });
    const c = new DesignCommand(h);
    await say(c, 'a small hut');
    expect(calls).toBe(1);
    const v1 = loadDesign(h.dir!, 'cobble_hut')!;
    const spent = monthSpend(spendFile(h.dir!), Date.UTC(2026, 11, 11)).usd;
    const lines = await say(c, 'turn cobble_hut 180');
    expect(lines[0]).toBe('design cobble_hut v2 (from v1): turned 180 clockwise about its middle');
    expect(lines[1]).toMatch(/; no call, no cost; details and materials in the panel \(Designs\)/);
    expect(calls).toBe(1);
    expect(monthSpend(spendFile(h.dir!), Date.UTC(2026, 11, 11)).usd).toBe(spent);
    const v2 = loadDesign(h.dir!, 'cobble_hut')!;
    expect([v2.rev, v2.rotation, v2.at, v2.size, v2.blocks]).toEqual([2, 180, v1.at, v1.size, v1.blocks]);
    // the owner's facing kept with it turns too (the panel says the front from it)
    expect(v2.asked).toEqual({ ...v1.asked, facing: { north: 'south', south: 'north', east: 'west', west: 'east' }[v1.asked.facing] });
    // the door: on the north wall facing west in v1, on the south wall facing east in v2 (its state turned with it)
    const door = (d: typeof v1) => designPlaces(d).find((b) => b.name === 'wooden_door' && b.states?.upper_block_bit === 0)!;
    expect(door(v1)).toMatchObject({ pos: { z: v1.at[2] }, states: { 'minecraft:cardinal_direction': 'west' } });
    expect(door(v2)).toMatchObject({ pos: { z: v2.at[2] + v2.size[2] - 1 }, states: { 'minecraft:cardinal_direction': 'east' } });
    // the gravel path in front of the door goes round to the new front (the superflat lies the same everywhere)
    const gravel = (d: typeof v1) => d.site.find((g) => g.block === 'gravel')!.cells.map(([, , z]) => z);
    expect(Math.max(...gravel(v1))).toBeLessThan(v1.at[2]);
    expect(Math.min(...gravel(v2))).toBeGreaterThan(v2.at[2] + v2.size[2] - 1);
    // back: v1, and a turn the other way round
    expect((await say(c, 'turn cobble_hut 45'))[0]).toMatch(/^usage: !design turn <name> 90\|180\|270/);
    expect((await say(c, 'turn nohut 90'))[0]).toBe('design: no design nohut (!design list)');
  });

  it("a change whose words ask only for a turn is a turn, and says so; the front named by a side", async () => {
    let calls = 0;
    const h = host(() => {
      calls++;
      return Promise.resolve(new Response(answerStream(HUT), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    });
    const c = new DesignCommand(h);
    await say(c, 'a small hut');
    const lines = await say(c, 'change cobble_hut Can we change the orientation of the hut so its facing the opposite way? Up to you how you handle the interior.');
    expect(calls).toBe(1);
    expect(lines[0]).toBe('design cobble_hut v2 (from v1): turned 180 clockwise about its middle (the words asked only for a turn: done with no call)');
    // its entrance (the door on the south side now) to the east: a turn of 270
    expect((await say(c, 'change cobble_hut entrance to the east'))[0]).toBe('design cobble_hut v3 (from v2): turned 270, its entrance from south to east (the words asked only for a turn: done with no call)');
    expect((await say(c, 'change cobble_hut entrance to the east'))[0]).toBe('design cobble_hut: its entrance faces east already; nothing turned');
    expect(listVersions(h.dir!, 'cobble_hut').map((v) => v.rev)).toEqual([1, 2, 3]);
    expect(calls).toBe(1);
  });

  it('the hut on ground that falls away: its footing and path fitted to the step would lie on ground of another height turned, so the turn is refused and the call offered', async () => {
    // the system prompt's example site: ground 0 for the first 8 rows, one lower from there (the hut's fill box is the step's)
    const scene = flatHouse();
    const stepped = new SceneWorld((_x, y, z) => {
      const top = z >= 206 ? -62 : -61;
      return y > top ? 'air' : y === top ? 'grass_block' : y >= -63 ? 'dirt' : y === -64 ? 'bedrock' : undefined;
    });
    let calls = 0;
    const h: DesignHost = {
      ...host(() => {
        calls++;
        return Promise.resolve(new Response(answerStream(HUT), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
      }),
      world: () => stepped,
      asker: () => ({ pos: { x: scene.feet.x + 0.5, y: scene.feet.y, z: scene.feet.z + 0.5 }, yaw: 0 }),
    };
    const c = new DesignCommand(h);
    expect((await say(c, 'a small hut'))[1]).toMatch(/^design cobble_hut: /);
    const lines = await say(c, 'turn cobble_hut 180');
    expect(lines).toEqual(['design cobble_hut: not turned: its ground work is fitted to the ground where it stands: 2 of its 2 pieces would lie on ground of another height turned; !design change cobble_hut turn it 180 and fit the ground work again asks the model (a paid call)']);
    expect(listVersions(h.dir!, 'cobble_hut')).toHaveLength(1);
    expect(calls).toBe(1);
    // the words offered are no turn alone: they go to the call
    expect(turnAsked('turn it 180 and fit the ground work again')).toBeUndefined();
  });

  it('the castle on the hills, as the owner asked: one level and its footings are made again where they lie, turned with no call; a terrace is refused', async () => {
    const rec = JSON.parse(readFileSync(new URL('../fixtures/design/castle-hills.json', import.meta.url), 'utf8')) as { words: string; rounds: string[] };
    let n = 0;
    const fetch = (() => Promise.resolve(new Response(rec.rounds[Math.min(n++, rec.rounds.length - 1)], { status: 200, headers: { 'content-type': 'text/event-stream' } }))) as typeof globalThis.fetch;
    const feet = { x: 1000.5, y: hillTop(1000, 1000) + 1, z: 1000.5 };
    const carried = new Map([['oak_planks', 128], ['cobblestone', 256], ['torch', 64], ['oak_log', 32]]);
    const home = new Map([['stone_bricks', 512], ['spruce_planks', 256], ['glass', 128]]);
    const world = hillsWorld();
    let t = Date.UTC(2026, 11, 10, 6);
    const h: DesignHost = {
      ...host(fetch),
      config: resolveDesignConfig({ monthlyUsd: 40 }),
      world: () => world,
      asker: () => ({ pos: feet, yaw: 0 }),
      stock: () => ({ carried: new Map(carried), home: new Map(home) }),
      bill: (m) => billOf({ need: new Map(Object.entries(m)), loose: carried, home, recipes, furnaceNear: true }),
      self: () => feet,
      now: () => (t += 1000),
    };
    const c = new DesignCommand(h);
    const made = await say(c, rec.words);
    const name = /^design ([a-z0-9_]+): /.exec(made[1] ?? '')![1]!;
    const calls = n;
    const v1 = loadDesign(h.dir!, name)!;
    const lines = await say(c, `change ${name} Can we change the orientation of the castle so its facing the opposite way? I.e. the entrance should be 180degrees rotated. Up to you how you handle the interior.`);
    expect(n).toBe(calls);
    expect(lines[0]).toBe(`design ${name} v2 (from v1): turned 180 clockwise about its middle (the words asked only for a turn: done with no call)`);
    expect(lines[1]).toMatch(/; no call, no cost; /);
    const v2 = loadDesign(h.dir!, name)!;
    expect(v2.rotation).toBe((v1.rotation + 180) % 360);
    expect([v2.at, v2.size, v2.blocks]).toEqual([v1.at, v1.size, v1.blocks]);
    // its level and footings were made again on the ground the turned castle stands on
    expect(v2.answer!.site!.level!.length).toBe(v1.answer!.site!.level!.length);
    expect(v2.siteBlocks).not.toBe(v1.siteBlocks);
    // a terrace (levels at two heights) is the ground's: refused
    const slice = siteFromSnapshot(loadSite(h.dir!, name, v1.slice)!);
    const a = v1.answer!;
    const [x1, z1, x2, z2] = a.site!.level![0]!.area;
    const mid = Math.floor((z1 + z2) / 2);
    const y = a.site!.level![0]!.y;
    const terraced = { ...a, site: { ...a.site, level: [{ area: [x1, z1, x2, mid] as [number, number, number, number], y }, { area: [x1, mid + 1, x2, z2] as [number, number, number, number], y: y - 4 }] } };
    expect(turnAnswer(terraced, 180, slice.origin, slice, PRESETS)).toEqual({ ok: false, why: expect.stringMatching(/^its ground work is terraced at 2 heights, fitted to the ground where it stands: \d+ of its \d+ pieces would lie on ground of another height turned$/) as string });
  });
});

describe('Track DG7: a call you can follow, and cancel', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'design-run-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('the stream: thinking streams nothing; the answer counted in tokens as it comes', () => {
    const st = new StreamState();
    expect(st.progress()).toEqual({ phase: 'waiting', chars: 0, tokens: 0 });
    st.feed('message_start', JSON.stringify(start()[1]));
    st.feed('content_block_start', JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }));
    expect(st.progress().phase).toBe('thinking');
    st.feed('content_block_start', JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }));
    st.feed('content_block_delta', JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'x'.repeat(1400) } }));
    expect(st.progress()).toEqual({ phase: 'writing', chars: 1400, tokens: Math.round(1400 / ANSWER_CHARS_PER_TOKEN) });
  });

  it('`!design status`, the panel\'s card, a second `!design`, and `!design cancel`: what it spent is counted and said', async () => {
    const f = slowFetch();
    const scene = flatHouse();
    const dir = join(tmp, 'c1', 'build', 'designs');
    let t = Date.UTC(2026, 11, 11, 0, 17);
    const c = new DesignCommand({
      config: resolveDesignConfig({ monthlyUsd: 5 }),
      dir,
      key: () => ({ state: 'set', key: KEY, source: 'file' }),
      fetch: f.fetch,
      log: silentLogger,
      world: () => scene.world,
      asker: () => ({ pos: { x: scene.feet.x + 0.5, y: scene.feet.y, z: scene.feet.z + 0.5 }, yaw: 0 }),
      waypoint: () => undefined,
      dimension: () => 0,
      stock: () => ({ carried: new Map(scene.carried), home: new Map(scene.home) }),
      canGet: (items) => canGetOf(items),
      bill: () => undefined,
      taken: () => false,
      presets: () => PRESETS,
      now: () => t,
      schema: blockSchema(),
    });
    const lines: string[] = [];
    const reply = (m: string): number => lines.push(m);
    await c.run({ sender: owner, args: ['status'], reply });
    expect(lines.pop()).toBe('design: no call running');
    const run = c.run({ sender: owner, args: 'a small hut'.split(' '), reply });
    await f.asked;
    t += 65_000;
    expect(c.statusLine()).toBe('design: designing ("a small hut") for 1 min 5 s: round 1 by Fable 5.2, asking; !design cancel stops it');
    f.push(sse([start(), ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }]]));
    await tick();
    expect(c.statusLine()).toMatch(/: round 1 by Fable 5\.2, thinking \(nothing comes until it writes\); !design cancel stops it$/);
    f.push(sse([['content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'x'.repeat(2800) } }]]));
    await tick();
    expect(c.statusLine()).toMatch(/: round 1 by Fable 5\.2, writing its answer, about 2 000 tokens so far; !design cancel stops it$/);
    // the panel's card reads the same
    const hub = new StreamHub({ boot: 'x' });
    const live = new DesignsLive({ hub, source: () => c, now: () => t });
    expect(live.summary().busy).toEqual({ kind: 'new', name: null, words: 'a small hut', secs: 65, round: 0, model: 'Fable 5.2', phase: 'writing', tokens: 2000 });
    // a second design while it runs: which one, and how long so far
    await c.run({ sender: owner, args: ['a', 'shed'], reply });
    expect(lines.pop()).toBe('design: one at a time: designing ("a small hut") for 1 min 5 s (!design status; !design cancel stops it)');
    // a member may read the status, not cancel or turn
    expect(requiredRole('design', ['status'])).toBe('member');
    expect(requiredRole('design', ['cancel'])).toBe('owner');
    expect(requiredRole('design', ['turn', 'hut', '90'])).toBe('owner');
    // the owner cancels: the stream is cut, what it spent is counted (at least) and said
    await c.run({ sender: owner, args: ['cancel'], reply });
    expect(lines.pop()).toBe('design: cancelling designing ("a small hut") (what it spent is still paid; the end line says how much)');
    t += 5000;
    await run;
    // input 1000 x $8 + cache write 2000 x $10 + 2000 answer tokens x $40, a million each: $0.108
    expect(lines.pop()).toBe('design: cancelled after 1 min 10 s; nothing saved; spent at least $0.11 by Fable 5.2 (the thinking of a cut call is paid too and not told)');
    expect(monthSpend(spendFile(dir), t).usd).toBeCloseTo(0.108, 6);
    expect(c.running).toBe(false);
    expect(c.lastNow()).toMatchObject({ ok: false, usd: expect.closeTo(0.108, 6) as number });
    await c.run({ sender: owner, args: ['cancel'], reply });
    expect(lines.pop()).toBe('design: no call running');
    expect(c.statusLine()).toMatch(/^design: no call running; the last \(0 s ago\): design: cancelled after 1 min 10 s/);
    expect(f.calls()).toBe(1);
    live.stop();
    hub.close();
  });
});
