// Decision 0161: the map's live positions and the players' faces (docs/dev/map.md "Live positions" and "Faces"): the
// face cut out of a skin (the standard layouts, the hat over the face, the skins that have none), the PNG it is served
// as, the store that follows the player list, the sample the topic sends, the hub's rules for a topic out of the replay
// ring that only a stream naming it gets, and GET /api/face/<id>.
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { HealthServer } from '../../../src/connection/health.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import { cutFace, FACE, FaceStore, type SkinLike } from '../../../src/health/panel/faces.ts';
import { decodePng } from '../../../src/health/panel/icons/png.ts';
import { PositionsLive, samplePositions, type PositionsJson, type PositionsSource } from '../../../src/health/panel/positions.ts';
import { HELLO_EVENT, POSITIONS_TOPIC, type StreamHello } from '../../../src/health/panel/shared.ts';
import { StreamHub } from '../../../src/health/panel/stream.ts';
import { applyDelta, type DeltaOp, type Json } from '../../../src/health/panel/client/delta.ts';
import { silentLogger } from '../../../src/log.ts';
import type { EntityInfo } from '../../../src/world/types.ts';
import { onFetchablePort, openSse, type SseStream } from './panel-sse.ts';

/** A w x h skin, every pixel `fill`, with `paint(x, y)` overriding some. */
function skin(w: number, h: number, fill: number[], paint: (x: number, y: number) => number[] | undefined = () => undefined, extra: Partial<SkinLike> = {}): SkinLike {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) data.set(paint(x, y) ?? fill, (y * w + x) * 4);
  }
  return { skin_data: { width: w, height: h, data }, skin_resource_pack: JSON.stringify({ geometry: { default: 'geometry.humanoid.custom' } }), ...extra };
}
const px = (f: Uint8Array, x: number, y: number): number[] => [...f.subarray((y * FACE + x) * 4, (y * FACE + x) * 4 + 4)];
const RED = [200, 20, 20, 255];
const BLUE = [20, 20, 200, 255];
const CLEAR = [0, 0, 0, 0];

describe('faces (decision 0161)', () => {
  it('64 x 64: the face at 8,8 with the hat at 40,8 over it; a half-transparent hat mixes; the face is opaque', () => {
    const s = skin(64, 64, CLEAR, (x, y) => {
      if (x >= 8 && x < 16 && y >= 8 && y < 16) return x === 8 && y === 8 ? [10, 20, 30, 0] : RED; // one face pixel stored transparent
      if (x === 40 && y === 9) return BLUE; // the hat's pixel (0, 1)
      if (x === 41 && y === 9) return [20, 20, 200, 128]; // half (1, 1)
      return undefined;
    });
    const f = cutFace(s)!;
    expect(f).toHaveLength(FACE * FACE * 4);
    expect(px(f, 0, 0)).toEqual([10, 20, 30, 255]); // the game draws the face opaque
    expect(px(f, 3, 3)).toEqual(RED);
    expect(px(f, 0, 1)).toEqual(BLUE);
    expect(px(f, 1, 1)).toEqual([110, 20, 110, 255]); // 128/255 of the hat over the face
  });

  it('128 x 128: every number doubled, each face pixel the mean of its 2 x 2 block', () => {
    const s = skin(128, 128, CLEAR, (x, y) => {
      if (x >= 16 && x < 32 && y >= 16 && y < 32) return (x + y) % 2 ? RED : BLUE; // a checker: each 2 x 2 block averages
      if (x >= 80 && x < 82 && y >= 16 && y < 18) return [255, 255, 255, 255]; // the hat's pixel (0, 0) white
      return undefined;
    });
    const f = cutFace(s)!;
    expect(px(f, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(f, 5, 5)).toEqual([110, 20, 110, 255]);
  });

  it('64 x 32 (the old layout): a hat region with no transparent pixel is no hat', () => {
    const noHat = skin(64, 32, BLUE, (x, y) => (x >= 8 && x < 16 && y >= 8 && y < 16 ? RED : undefined)); // the hat region opaque blue
    expect(px(cutFace(noHat)!, 4, 4)).toEqual(RED);
    const hat = skin(64, 32, CLEAR, (x, y) => (x >= 8 && x < 16 && y >= 8 && y < 16 ? RED : x === 44 && y === 12 ? BLUE : undefined));
    expect(px(cutFace(hat)!, 4, 4)).toEqual(BLUE);
    expect(px(cutFace(hat)!, 3, 3)).toEqual(RED);
  });

  it('no face: a persona, a persona geometry, an odd size, data of the wrong length, nothing in the face region', () => {
    expect(cutFace(skin(64, 64, RED, undefined, { persona: true }))).toBeNull();
    expect(cutFace(skin(64, 64, RED, undefined, { skin_resource_pack: '{"geometry":{"default":"geometry.persona_5a1b"}}' }))).toBeNull();
    expect(cutFace(skin(256, 256, RED))).toBeNull(); // bedrock-protocol's default (a persona at 256 x 256)
    expect(cutFace(skin(64, 48, RED))).toBeNull();
    expect(cutFace({ skin_data: { width: 64, height: 64, data: new Uint8Array(100) } })).toBeNull();
    expect(cutFace(skin(64, 64, CLEAR))).toBeNull();
    expect(cutFace(undefined)).toBeNull();
    expect(cutFace(skin(64, 64, RED, undefined, { skin_resource_pack: 'not json' }))).not.toBeNull(); // no patch: the standard layout
  });

  it('the store follows the player list: add, a new skin, remove, a new game; the PNG is 8 x 8 and made once', () => {
    const src = new EventEmitter();
    const store = new FaceStore({
      on: (name, fn) => {
        src.on(name, fn);
        return () => src.off(name, fn);
      },
    });
    src.emit('start_game', { entity_id: -5n, runtime_entity_id: 1n });
    expect(store.selfId()).toBe(-5n);
    const red = skin(64, 64, RED);
    // the bot itself, a player with a face, a persona; the outer shape of bedrock-protocol's PlayerRecords
    src.emit('player_list', { records: { type: 'add', records_count: 3, records: [
      { uuid: 'u-bot', entity_unique_id: -5n, username: 'UnitBot', skin_data: red },
      { uuid: 'u-1', entity_unique_id: -12n, username: 'Alex', skin_data: skin(64, 64, BLUE) },
      { uuid: 'u-2', entity_unique_id: -13n, username: 'Persona', skin_data: skin(256, 256, RED, undefined, { persona: true }) },
    ] } });
    expect(store.size()).toBe(3);
    expect(store.ver(-5n)).toMatch(/^[0-9a-f]{8}$/);
    expect(store.ver(-13n)).toBe(''); // known, no face
    expect(store.ver(-99n)).toBeUndefined();
    const png = store.png(-12n)!;
    expect(store.png(-12n)).toBe(png); // kept
    const back = decodePng(png);
    expect([back.w, back.h]).toEqual([8, 8]);
    expect([...back.data.subarray(0, 4)]).toEqual(BLUE);
    expect(store.png(-13n)).toBeUndefined();
    const before = store.ver(-12n);
    src.emit('player_skin', { uuid: 'u-1', skin: skin(64, 64, RED) });
    expect(store.ver(-12n)).not.toBe(before);
    expect([...decodePng(store.png(-12n)!).data.subarray(0, 4)]).toEqual(RED);
    src.emit('player_list', { records: { type: 'remove', records_count: 1, records: [{ uuid: 'u-1' }] } });
    expect(store.ver(-12n)).toBeUndefined();
    src.emit('start_game', { entity_id: -6n });
    expect(store.size()).toBe(0);
    store.dispose();
    expect(src.listenerCount('player_list')).toBe(0);
  });
});

/** A world with the bot at (0, 64, 0) and these entities. */
function world(ents: Partial<EntityInfo>[]): NonNullable<PositionsSource['world']> {
  const m = new Map<bigint, EntityInfo>();
  for (const e of ents) m.set(e.runtimeId!, { uniqueId: -e.runtimeId!, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...e } as EntityInfo);
  return { self: { dimension: 0 }, entities: m };
}

describe('the positions sample (decision 0161)', () => {
  it('the bot from its own movement, the players at their feet with their facing, the nearest mobs; no item', () => {
    const w = world([
      { runtimeId: 10n, type: 'minecraft:player', username: 'Alex', pos: { x: 3.04, y: 65.62, z: -2 }, headYaw: -90.4 },
      { runtimeId: 11n, type: 'minecraft:zombie', pos: { x: 10, y: 64, z: 0 } },
      { runtimeId: 12n, type: 'minecraft:cow', pos: { x: 2, y: 64, z: 0 } },
      { runtimeId: 13n, type: 'minecraft:item', pos: { x: 1, y: 64, z: 0 } },
      { runtimeId: 14n, type: 'minecraft:wolf', pos: { x: 30, y: 64, z: 0 } },
    ]);
    const p = samplePositions({ position: () => ({ x: 0.04, y: 64, z: 0.55 }), yaw: () => 370.4, name: () => 'UnitBot', world: w });
    expect(p).toEqual({
      dim: 0,
      e: {
        bot: ['bot', 0, 64, 0.6, 10, 'UnitBot'],
        '10': ['player', 3, 64, -2, 270, 'Alex'],
        '12': ['passive', 2, 64, 0, 0, 'cow'],
        '11': ['hostile', 10, 64, 0, 0, 'zombie'],
        '14': ['neutral', 30, 64, 0, 0, 'wolf'],
      },
    });
    expect(Object.keys(samplePositions({ position: () => ({ x: 0, y: 64, z: 0 }), yaw: () => 0, name: () => 'b', world: w }, 1).e).sort()).toEqual(['10', '12', 'bot']); // the nearest mob only
    expect(samplePositions({ position: () => undefined, yaw: () => undefined, name: () => 'b' })).toEqual({ dim: 0, e: {} }); // before the spawn
  });
});

// ---- the hub: a topic out of the ring, named only ------------------------------------------------
const servers: HealthServer[] = [];
const streams: SseStream[] = [];
const hubs: StreamHub[] = [];
afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  for (const h of hubs.splice(0)) h.close();
  for (const s of servers.splice(0)) await s.stop();
});
async function serve(hub: StreamHub, ...routes: ((p: string, q: IncomingMessage, r: ServerResponse) => boolean)[]): Promise<string> {
  hubs.push(hub);
  const { server, port } = await onFetchablePort(
    () => {
      const s = new HealthServer({ port: 0, metrics: new Metrics(), log: silentLogger });
      s.use(hub.route());
      for (const r of routes) s.use(r);
      return s;
    },
    (s) => s.start(),
    (s) => s.stop(),
  );
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}
const sse = async (url: string, headers: Record<string, string> = {}): Promise<SseStream> => {
  const s = await openSse(url, headers);
  streams.push(s);
  return s;
};
const data = <T>(m: { data: string }): T => JSON.parse(m.data) as T;

describe('the positions topic (decision 0161)', () => {
  it('about 10 a second, only while a stream names it; out of the ring: a resume replays the rest and sends its snapshot', async () => {
    const hub = new StreamHub({ boot: 'p1', ring: 8 });
    let x = 0;
    let n = 0;
    hub.topic('state', { kind: 'state', read: () => ({ n, pad: 'x'.repeat(200) }) });
    const live = new PositionsLive({ hub, source: { position: () => ({ x: (x += 0.4), y: 64, z: 0 }), yaw: () => 0, name: () => 'UnitBot' } });
    const base = await serve(hub);
    const plain = await sse(`${base}/api/stream`);
    expect(data<StreamHello>(await plain.next(HELLO_EVENT)).topics).toEqual(['state']); // not asked by name: not sent
    await new Promise((r) => setTimeout(r, 300));
    expect(hub.stats().topics[POSITIONS_TOPIC]!.published).toBe(0); // nobody listens: no sample
    const s = await sse(`${base}/api/stream?topics=state,${POSITIONS_TOPIC}`);
    const t0 = Date.now();
    let have = data<{ snap: PositionsJson }>(await s.next(POSITIONS_TOPIC)).snap as unknown as Json;
    let last = '';
    let got = 0;
    while (Date.now() - t0 < 1000) {
      const m = await s.next(POSITIONS_TOPIC, 1000);
      have = applyDelta(have, data<{ d: DeltaOp[] }>(m).d);
      last = m.id;
      got++;
    }
    expect(got).toBeGreaterThanOrEqual(7); // 10 a second on an idle machine; a loaded one sends fewer
    expect(got).toBeLessThanOrEqual(12);
    expect(Math.abs((have as unknown as PositionsJson).e.bot![1] - x)).toBeLessThanOrEqual(1); // the newest sample (a read may be under way)
    // the ring held none of them: a resume from the last one replays the state's change and sends the positions' snapshot
    s.close();
    n = 1;
    hub.refresh('state');
    const r = await sse(`${base}/api/stream?topics=state,${POSITIONS_TOPIC}`, { 'last-event-id': last });
    expect(data<StreamHello>(await r.next(HELLO_EVENT)).resumed).toBe(true);
    expect(data<{ d: DeltaOp[] }>(await r.next('state')).d).toEqual([['s', ['n'], 1]]);
    expect(data<{ snap: PositionsJson }>(await r.next(POSITIONS_TOPIC)).snap.e.bot![0]).toBe('bot');
    r.close();
    for (let i = 0; i < 50 && hub.stats().clients > 1; i++) await new Promise((q) => setTimeout(q, 10));
    plain.close();
    for (let i = 0; i < 50 && hub.stats().clients > 0; i++) await new Promise((q) => setTimeout(q, 10));
    const at = hub.stats().topics[POSITIONS_TOPIC]!.published;
    await new Promise((q) => setTimeout(q, 300));
    expect(hub.stats().topics[POSITIONS_TOPIC]!.published).toBe(at); // the last stream left: the sampling stopped
    expect(live.topic).toBeDefined();
  });

  it('GET /api/face/<id>: the 8 x 8 PNG for an owner or a member, cached by its version; 404 without a face; 403 below a member', async () => {
    const src = new EventEmitter();
    const faces = new FaceStore({
      on: (name, fn) => {
        src.on(name, fn);
        return () => src.off(name, fn);
      },
    });
    src.emit('start_game', { entity_id: -5n });
    src.emit('player_list', { records: { type: 'add', records: [{ uuid: 'a', entity_unique_id: -5n, username: 'UnitBot', skin_data: skin(64, 64, RED) }, { uuid: 'b', entity_unique_id: -10n, username: 'Alex', skin_data: skin(256, 256, RED) }] } });
    let role: 'owner' | 'member' | 'guest' = 'member';
    const hub = new StreamHub();
    const live = new PositionsLive({ hub, roleOf: () => role, source: { position: () => undefined, yaw: () => 0, name: () => 'UnitBot', world: world([{ runtimeId: 10n, type: 'minecraft:player', username: 'Alex', pos: { x: 0, y: 0, z: 0 } }]), faces } });
    const base = await serve(hub, live.route());
    const r = await fetch(`${base}/api/face/bot?v=${faces.ver(-5n)}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('cache-control')).toBe('private, max-age=86400');
    const img = decodePng(Buffer.from(await r.arrayBuffer()));
    expect([img.w, img.h, ...img.data.subarray(0, 4)]).toEqual([8, 8, ...RED]);
    expect((await fetch(`${base}/api/face/10`)).status).toBe(404); // a persona: the page draws the letter
    expect((await fetch(`${base}/api/face/77`)).status).toBe(404); // nobody
    expect((await fetch(`${base}/api/face/x`)).status).toBe(404); // not this route (the server's 404)
    expect((await fetch(`${base}/api/face/bot`, { method: 'POST' })).status).toBe(405);
    role = 'guest';
    expect((await fetch(`${base}/api/face/bot`)).status).toBe(403);
    role = 'owner';
    expect((await fetch(`${base}/api/face/bot`)).status).toBe(200);
  });
});
