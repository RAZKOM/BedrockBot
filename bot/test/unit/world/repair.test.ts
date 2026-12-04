// The world model repaired from the server's corrections (world/repair.ts) and falling blocks (update_block_synced),
// on synthetic packets.
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/log.ts';
import { World } from '../../../src/world/index.ts';
import { REPAIR_GAP_MS, REPAIR_MIN_GAP_MS, REPAIR_QUIET_MS, REPAIR_RUN, REPAIR_WAIT_MS, type RepairResult } from '../../../src/world/repair.ts';
import { encodeSubChunk, fillSection, recordedLogin, ReplaySource } from './helpers.ts';

const AIR = -604749536;
const BEDROCK = -173245189;
const DIRT = -2108756090;
const GRASS = -567203660;

/** Flat-world bottom section (y -64 .. -49): bedrock, dirt, dirt, grass, air above. */
const FLAT = fillSection((_x, y) => [BEDROCK, DIRT, DIRT, GRASS][y] ?? AIR);

interface Req {
  origin: { x: number; y: number; z: number };
  requests: { x: number; y: number; z: number }[];
}

function setup() {
  const src = new ReplaySource();
  const clock = { t: 1_000_000 };
  const deferred: (() => void)[] = [];
  const lines: string[] = [];
  const logger: Logger = { debug: () => {}, info: (m) => lines.push(m), warn: (m) => lines.push(`WARN ${m}`), error: (m) => lines.push(`ERROR ${m}`) };
  const world = new World(src, { logger, now: () => clock.t, defer: (fn) => deferred.push(fn) });
  const { startGame, itemRegistry } = recordedLogin();
  src.emit('start_game', startGame);
  src.emit('item_registry', itemRegistry as unknown as Record<string, unknown>);
  const requests = () => src.sent.filter((s) => s.name === 'subchunk_request').map((s) => s.params as unknown as Req);
  const answer = (r: Req, section: (rel: number) => number[] | undefined) =>
    src.emit('subchunk', {
      cache_enabled: false,
      dimension: 0,
      origin: r.origin,
      entries: r.requests.map((q) => {
        const sec = section(q.y);
        return { dx: q.x, dy: q.y, dz: q.z, result: sec ? 'success' : 'success_all_air', payload: sec ? encodeSubChunk([sec], { y: r.origin.y + q.y }) : undefined };
      }),
    });
  // column 0,0 with two sections: the flat one and air
  src.emit('level_chunk', { x: 0, z: 0, dimension: 0, sub_chunk_count: 0, highest_subchunk_count: 2, cache_enabled: false, blobs: [], payload: Buffer.alloc(0) });
  while (deferred.length) deferred.shift()!();
  for (const r of requests()) answer(r, (rel) => (rel === 0 ? FLAT : undefined));
  const correct = (feet: { x: number; y: number; z: number }, onGround = true) =>
    src.emit('correct_player_move_prediction', { prediction_type: 'player', position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, delta: { x: 0, y: -0.0784, z: 0 }, on_ground: onGround, tick: 1n });
  const repaired: RepairResult[] = [];
  world.repair.onRepaired((r) => repaired.push(r));
  return { src, world, clock, lines, requests, answer, correct, repaired };
}

const GRAVEL_UNDER = (reg: World['registry']) => {
  const gravel = reg.runtimeIdOf(reg.stateIdOf('gravel')!);
  // the server's section: the flat world with a gravel where the dirt at 5,-62,5 was dug and the grass over it fell in
  return fillSection((x, y, z) => (x === 5 && z === 5 && (y === 2 || y === 3) ? gravel : ([BEDROCK, DIRT, DIRT, GRASS][y] ?? AIR)));
};

describe('BlockRepair: the blocks round the body asked again after a run of corrections at one spot', () => {
  it('a body the server holds where the model has air: after REPAIR_RUN corrections at one spot the sections round it are asked again, the answer replaces them and the change is logged once', () => {
    const h = setup();
    const reg = h.world.registry;
    // the model has air at 5,-62,5 and 5,-61,5 (a dug cell and the grass over it, its fall missed); the server holds the body at -60
    h.src.emit('update_block', { position: { x: 5, y: -62, z: 5 }, block_runtime_id: AIR, flags: {}, layer: 0 });
    h.src.emit('update_block', { position: { x: 5, y: -61, z: 5 }, block_runtime_id: AIR, flags: {}, layer: 0 });
    const n0 = h.requests().length;
    for (let i = 0; i < REPAIR_RUN - 1; i++) {
      h.correct({ x: 5.5, y: -60, z: 5.4 + i * 0.05 });
      h.clock.t += 300;
    }
    expect(h.requests().length).toBe(n0); // not yet
    h.correct({ x: 5.5, y: -60, z: 5.6 });
    const asked = h.requests().slice(n0);
    // the box 8 round the feet (y -68 .. -52) is in the column's section 0 only
    expect(asked).toEqual([{ dimension: 0, origin: { x: 0, y: -4, z: 0 }, requests: [{ x: 0, y: 0, z: 0 }] }]);
    expect(h.world.chunks.stats.refreshes).toBe(1);
    expect(h.world.repair.asking).toBe(true);
    h.clock.t += 80;
    h.answer(asked[0]!, (rel) => (rel === 0 ? GRAVEL_UNDER(reg) : undefined));
    expect(h.world.blockAt({ x: 5, y: -62, z: 5 })?.name).toBe('gravel');
    expect(h.world.blockAt({ x: 5, y: -61, z: 5 })?.name).toBe('gravel');
    expect(h.world.repair.asking).toBe(false);
    expect(h.repaired).toEqual([{ at: { x: 5.5, y: -60, z: 5.6 }, why: `the server put me back at 5,-60,5 ${REPAIR_RUN} times in a row`, changed: 2, asked: 1, answered: 1, ms: 80 }]);
    const said = h.lines.filter((l) => l.startsWith('world: '));
    expect(said).toEqual([
      `world: the server put me back at 5,-60,5 ${REPAIR_RUN} times in a row; I asked the server for the blocks round me again: 2 blocks were not what I had (gravel at 5,-62,5 where I had air; gravel at 5,-61,5 where I had air)`,
    ]);
  });

  it('corrections that move (a fall the prediction did not simulate, as after a teleport over unloaded world) never ask', () => {
    const h = setup();
    const n0 = h.requests().length;
    // a body falling with slow falling: the server 0.8 to 1.1 lower at each correction
    for (const y of [-50, -50.82, -51.68, -52.77, -53.9, -55.0]) {
      h.correct({ x: 5.5, y, z: 5.5 }, false);
      h.clock.t += 300;
    }
    // a walk corrected along its way
    for (let i = 0; i < 6; i++) {
      h.correct({ x: 1.5 + i * 1.5, y: -60, z: 5.5 });
      h.clock.t += 300;
    }
    expect(h.requests().length).toBe(n0);
    expect(h.world.repair.stats.asked).toBe(0);
  });

  it('corrections at one spot farther apart than REPAIR_GAP_MS are not a run', () => {
    const h = setup();
    const n0 = h.requests().length;
    for (let i = 0; i < REPAIR_RUN * 2; i++) {
      h.correct({ x: 5.5, y: -60, z: 5.5 });
      h.clock.t += REPAIR_GAP_MS + 1;
    }
    expect(h.requests().length).toBe(n0);
  });

  it('an answer that changed nothing keeps the spot quiet for REPAIR_QUIET_MS, and an answer that never comes is reported once its wait runs out', () => {
    const h = setup();
    const n0 = h.requests().length;
    const run = () => {
      for (let i = 0; i < REPAIR_RUN; i++) {
        h.correct({ x: 5.5, y: -60, z: 5.5 });
        h.clock.t += 200;
      }
    };
    run();
    const [r] = h.requests().slice(n0);
    h.answer(r!, (rel) => (rel === 0 ? FLAT : undefined));
    expect(h.lines.filter((l) => l.startsWith('world: '))).toEqual([`world: the server put me back at 5,-60,5 ${REPAIR_RUN} times in a row; I asked the server for the blocks round me again: they were what I had`]);
    h.clock.t += REPAIR_MIN_GAP_MS;
    run();
    run();
    expect(h.requests().length).toBe(n0 + 1); // quiet
    expect(h.world.repair.ask({ x: 5.5, y: -60, z: 5.5 }, 'test')).toBe(false);
    h.clock.t += REPAIR_QUIET_MS;
    run();
    expect(h.requests().length).toBe(n0 + 2);
    // no answer: reported when its wait has run out, then asked again
    h.clock.t += REPAIR_WAIT_MS + 1;
    expect(h.world.repair.asking).toBe(false);
    expect(h.lines.at(-1)).toMatch(/^WARN world: the server put me back at 5,-60,5 \d+ times in a row; I asked the server for the blocks round me again: no answer in 3\.\d s$/);
  });

  it('ask: a walk with no standable node where the server holds the body asks at once; at most one ask in REPAIR_MIN_GAP_MS; off does nothing', () => {
    const h = setup();
    const n0 = h.requests().length;
    expect(h.world.repair.ask({ x: 5.5, y: -60, z: 5.5 }, 'a walk found no floor under me at 5,-60,5')).toBe(true);
    expect(h.requests().length).toBe(n0 + 1);
    h.answer(h.requests().at(-1)!, (rel) => (rel === 0 ? FLAT : undefined));
    expect(h.world.repair.ask({ x: 9.5, y: -60, z: 9.5 }, 'again')).toBe(false); // within REPAIR_MIN_GAP_MS
    h.clock.t += REPAIR_MIN_GAP_MS;
    expect(h.world.repair.ask({ x: 100.5, y: -60, z: 100.5 }, 'unloaded')).toBe(false); // nothing loaded there
    h.world.repair.enabled = false;
    expect(h.world.repair.ask({ x: 9.5, y: -60, z: 9.5 }, 'off')).toBe(false);
    expect(h.requests().length).toBe(n0 + 1);
  });
});
