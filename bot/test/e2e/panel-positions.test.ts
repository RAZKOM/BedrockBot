// On bds-core (docs/dev/map.md "Live positions" and "Faces", decision 0161): the map's positions topic and the players'
// faces on a real bot process, with two players connected, each with a classic 64 x 64 skin.
//   positions  one player walks a known path near the bot (east, then north, by its own client's movement); the
//              `positions` topic, as a page with the map on screen gets it, carries the walk about 10 times a second,
//              each sample within a block of where the player's client had it (allowing for the relay: the nearest
//              point of the client's last 500 ms); the bytes per message and per second are noted
//   faces      GET /api/face/<id> for each player is the 8 x 8 face of the skin it joined with; the bot's own skin is
//              the library's persona (no face: 404, the page draws its letter); not signed in, no face (401)
// Env: PANEL_POSITIONS_E2E_PORT (default a random port in 10620..10629), PANEL_POSITIONS_TOKEN (the panel token;
// default a random one), PANEL_POSITIONS_OUT=<file> (the measured lines appended), PANEL_POSITIONS_HOLD_MS (both
// players stay this long at the end, the walker going round a square: for screenshots of the page), core-truth.ts
// (CORE_BDS_*). Needs BDS_E2E=1 and bds-core with the truth pack.
import { appendFileSync } from 'node:fs';
import bedrock, { type ClientOptions } from 'bedrock-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Connection } from '../../src/connection/connection.ts';
import { cutFace } from '../../src/health/panel/faces.ts';
import { decodePng } from '../../src/health/panel/icons/png.ts';
import { applyDelta, type DeltaOp, type Json } from '../../src/health/panel/client/delta.ts';
import { HELLO_EVENT, POSITIONS_TOPIC, type PositionsJson } from '../../src/health/panel/shared.ts';
import { InputLoop, flatWorld, type MoveCommand } from '../../src/skills/input/index.ts';
import { silentLogger } from '../../src/log.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { openSse, type SseStream } from '../unit/health/panel-sse.ts';
import { E2E_VERSION } from './env.ts';
import { PveTruth } from './pve-truth.ts';
import { centre, clearArea, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, prepareServer, privateArea, sleep, uniqueName, waitOnline, type CoreCli } from './core-truth.ts';
import { panelClient, panelPort, quitPanelCli, startPanelCli, type PanelCli } from './panel-e2e.ts';

const panel = panelClient(panelPort(process.env.PANEL_POSITIONS_E2E_PORT, 10620), process.env.PANEL_POSITIONS_TOKEN);
const { base: BASE, auth: AUTH } = panel;

/** A classic 64 x 64 skin: the body `body`, the face `face` with a row of eyes, the hat layer empty. */
function classicSkin(body: number[], face: number[]): Uint8Array {
  const d = new Uint8Array(64 * 64 * 4);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const inFace = x >= 8 && x < 16 && y >= 8 && y < 16;
      const inHat = x >= 40 && x < 48 && y >= 8 && y < 16;
      const eye = inFace && y === 12 && (x === 9 || x === 10 || x === 13 || x === 14);
      d.set(inHat ? [0, 0, 0, 0] : eye ? [255, 255, 255, 255] : inFace ? face : body, (y * 64 + x) * 4);
    }
  }
  return d;
}
const b64 = (s: string | Uint8Array): string => Buffer.from(s).toString('base64');
/** The login's skin fields (bedrock-protocol merges `skinData` into the client's user chain). */
const skinPayload = (img: Uint8Array): Record<string, unknown> => ({
  SkinId: `${Math.random().toString(16).slice(2)}.Custom`,
  SkinData: b64(img),
  SkinImageWidth: 64,
  SkinImageHeight: 64,
  SkinResourcePatch: b64('{"geometry":{"default":"geometry.humanoid.custom"}}'),
  SkinGeometryData: b64('null'),
  SkinAnimationData: '',
  AnimatedImageData: [],
  PersonaPieces: [],
  PieceTintColors: [],
  PersonaSkin: false,
  PremiumSkin: false,
  ArmSize: 'wide',
  SkinColor: '#0',
  CapeData: '',
  CapeId: '',
  CapeImageWidth: 0,
  CapeImageHeight: 0,
  CapeOnClassicSkin: false,
});

interface Player {
  name: string;
  skin: Uint8Array;
  conn: Connection;
  loop: InputLoop;
  truth: PveTruth;
  /** [Date.now(), feet] every 20 ms while connected. */
  trail: [number, Vec3][];
  close(): Promise<void>;
}

async function skinnedPlayer(prefix: string, skin: Uint8Array): Promise<Player> {
  const name = uniqueName(prefix);
  const conn = new Connection({ version: E2E_VERSION, username: name, logger: silentLogger, reconnect: false, createClient: (o) => bedrock.createClient({ ...o, skinData: skinPayload(skin) } as ClientOptions) });
  const loop = new InputLoop(conn, { world: flatWorld(FEET_Y - 1), logger: silentLogger });
  loop.start();
  await conn.connect(CORE_TARGET);
  const truth = new PveTruth(conn, CORE_CONTAINER);
  await waitOnline(truth, name);
  const trail: [number, Vec3][] = [];
  const t = setInterval(() => {
    if (loop.state.ready) trail.push([Date.now(), { ...loop.state.pos }]);
    if (trail.length > 20_000) trail.splice(0, 10_000);
  }, 20);
  return {
    name,
    skin,
    conn,
    loop,
    truth,
    trail,
    close: async () => {
      clearInterval(t);
      loop.stop();
      await conn.disconnectAndFlush('test done');
    },
  };
}

/** Teleport the player's body and wait until its own client took it. */
async function place(p: Player, feet: Vec3, yaw: number): Promise<void> {
  const seen = new Promise<void>((resolve) => {
    const off = p.loop.onEvent((e) => {
      if (e.kind === 'teleport' && Math.hypot(e.to.x - feet.x, e.to.z - feet.z) < 0.01) {
        off();
        resolve();
      }
    });
  });
  p.loop.release();
  await p.truth.tp(p.name, feet, yaw, 0);
  await seen;
  p.loop.setCommand({ yaw, pitch: 0 });
  await p.loop.waitTicks(10);
}
const walk = (yaw: number): Partial<MoveCommand> => ({ forward: 1, strafe: 0, yaw, pitch: 0, jump: false, sneak: false, sprint: false });

describe.skipIf(!E2E)('core: the map\'s live positions and the players\' faces (decision 0161)', () => {
  const area = privateArea();
  const HOME = { x: area.x, y: FEET_Y, z: area.z };
  const notes: string[] = [];
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[panel-positions] ${line}`);
  };
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let walker: Player | undefined;
  let other: Player | undefined;
  const open: SseStream[] = [];

  beforeAll(async () => {
    await prepareServer({ time: 'noon' });
    walker = await skinnedPlayer('PosWalk', classicSkin([60, 90, 160, 255], [220, 170, 120, 255]));
    other = await skinnedPlayer('PosStand', classicSkin([40, 140, 60, 255], [120, 80, 50, 255]));
    await place(walker, { x: HOME.x - 9.5, y: FEET_Y, z: HOME.z + 4.5 }, 270); // the area's chunks load round a player
    await sleep(2000);
    await clearArea(walker.truth, HOME, 20, 4);
    run = startPanelCli(panel, { prefix: 'bot-e2e-positions-', args: ['--walk'] }); // a task that walks: the movement stack and the world model
    cli = run.cli;
    await waitOnline(walker.truth, cli.name);
    await walker.truth.tp(cli.name, centre(HOME), 0, 0);
    await panel.healthy(30_000);
    await place(other, { x: HOME.x + 3.5, y: FEET_Y, z: HOME.z - 2.5 }, 135);
    await place(walker, { x: HOME.x - 9.5, y: FEET_Y, z: HOME.z + 4.5 }, 270);
    await sleep(1000);
  }, 120_000);

  afterAll(async () => {
    for (const s of open) s.close();
    await quitPanelCli(panel, cli);
    await walker?.truth.cleanup().catch(() => undefined);
    for (const p of [walker, other]) await p?.close().catch(() => undefined);
    run?.cleanup();
    const text = `[panel-positions e2e] port ${panel.port}, area cell ${area.cell}\n  ${notes.join('\n  ')}\n`;
    console.log(text);
    if (process.env.PANEL_POSITIONS_OUT) appendFileSync(process.env.PANEL_POSITIONS_OUT, text);
  }, 60_000);

  it('positions: a walk arrives about 10 times a second, each sample within a block of the walker\'s own client', async () => {
    expect((await fetch(`${BASE}/api/stream?topics=${POSITIONS_TOPIC}`)).status).toBe(401);
    const s = await openSse(`${BASE}/api/stream?topics=${POSITIONS_TOPIC}`, AUTH);
    open.push(s);
    await s.next(HELLO_EVENT);
    const first = await s.next(POSITIONS_TOPIC, 5000);
    let have = (JSON.parse(first.data) as { snap: PositionsJson }).snap as unknown as Json;
    const at = (v: Json, name: string): [string, number[]] | undefined => {
      const e = Object.entries((v as unknown as PositionsJson).e).find(([, x]) => x[5] === name);
      return e ? [e[0], e[1].slice(1, 5) as number[]] : undefined;
    };
    expect(at(have, walker!.name), 'the walker in the first snapshot').toBeDefined();
    expect(at(have, other!.name)?.[1][3], 'the other player faces 135').toBe(135);
    expect((have as unknown as PositionsJson).e.bot?.[5]).toBe(cli!.name);
    // walk: east 3.5 s, then north 2 s
    const samples: { at: number; p: number[]; bytes: number }[] = [];
    const t0 = Date.now();
    walker!.loop.setCommand(walk(270));
    const turn = setTimeout(() => walker!.loop.setCommand(walk(180)), 3500);
    let bytes = 0;
    let msgs = 0;
    try {
      while (Date.now() - t0 < 5500) {
        const m = await s.next(POSITIONS_TOPIC, 3000);
        have = applyDelta(have, (JSON.parse(m.data) as { d: DeltaOp[] }).d);
        bytes += m.bytes;
        msgs++;
        const w = at(have, walker!.name);
        if (w && m.at - t0 > 300) samples.push({ at: m.at, p: w[1], bytes: m.bytes });
      }
    } finally {
      clearTimeout(turn);
      walker!.loop.setCommand({ forward: 0, yaw: 180, pitch: 0 });
    }
    const secs = (Date.now() - t0) / 1000;
    // each sample against the walker's own client: at the moment it arrived, and the nearest point of its last 500 ms
    const trail = walker!.trail;
    const near = (ms: number, p: number[], back: number): number => {
      let best = Infinity;
      for (const [t, q] of trail) if (t <= ms && t >= ms - back) best = Math.min(best, Math.hypot(q.x - p[0]!, q.y - p[1]!, q.z - p[2]!));
      return best;
    };
    const now = samples.map((x) => near(x.at, x.p, 40));
    const relay = samples.map((x) => near(x.at, x.p, 500));
    const q = (xs: number[], f: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * f))] ?? NaN;
    const moved = Math.hypot(samples.at(-1)!.p[0]! - samples[0]!.p[0]!, samples.at(-1)!.p[2]! - samples[0]!.p[2]!);
    note(`walk ${secs.toFixed(1)} s, ${moved.toFixed(1)} blocks: ${msgs} positions messages (${(msgs / secs).toFixed(1)} a second), ${bytes} bytes (${Math.round(bytes / secs)} a second, ${Math.round(bytes / msgs)} a message) with the bot, 2 players and no mob`);
    note(`samples of the walker ${samples.length}: off its client at arrival median ${q(now, 0.5).toFixed(2)}, 90 % ${q(now, 0.9).toFixed(2)}, max ${Math.max(...now).toFixed(2)} blocks; nearest of the last 500 ms median ${q(relay, 0.5).toFixed(2)}, max ${Math.max(...relay).toFixed(2)}`);
    expect(moved).toBeGreaterThan(15);
    expect(samples.length / secs).toBeGreaterThanOrEqual(7);
    expect(Math.max(...relay)).toBeLessThanOrEqual(1);
    // the turn shows in the facing: east (270) first, north (180) at the end
    expect(samples[3]!.p[3]).toBe(270);
    expect(samples.at(-1)!.p[3]).toBe(180);
  });

  it('faces: each player\'s 8 x 8 face from the skin it joined with; the bot\'s persona has none; not signed in, no face', async () => {
    const s = await openSse(`${BASE}/api/stream?topics=${POSITIONS_TOPIC}`, AUTH);
    open.push(s);
    const v = (JSON.parse((await s.next(POSITIONS_TOPIC, 5000)).data) as { snap: PositionsJson }).snap;
    s.close();
    for (const p of [walker!, other!]) {
      const [id, e] = Object.entries(v.e).find(([, x]) => x[5] === p.name)!;
      expect(e[6], `${p.name}'s face version`).toMatch(/^[0-9a-f]{8}$/);
      const t = Date.now();
      const r = await fetch(`${BASE}/api/face/${id}?v=${e[6]}`, { headers: AUTH });
      const ms = Date.now() - t;
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('image/png');
      const png = Buffer.from(await r.arrayBuffer());
      const img = decodePng(png);
      expect([img.w, img.h]).toEqual([8, 8]);
      expect([...img.data]).toEqual([...cutFace({ skin_data: { width: 64, height: 64, data: p.skin }, skin_resource_pack: '{"geometry":{"default":"geometry.humanoid.custom"}}' })!]);
      note(`face of ${p.name.slice(0, 7)}...: ${png.length} bytes PNG, ${ms} ms`);
      expect((await fetch(`${BASE}/api/face/${id}`)).status).toBe(401);
    }
    const bot = await fetch(`${BASE}/api/face/bot`, { headers: AUTH });
    expect(bot.status).toBe(404);
    expect(v.e.bot?.[6]).toBeUndefined();
  });

  it.runIf(Number(process.env.PANEL_POSITIONS_HOLD_MS) > 0)('hold: the walker goes round a square while the page is filmed', async () => {
    const until0 = Date.now() + Number(process.env.PANEL_POSITIONS_HOLD_MS);
    note(`hold ${process.env.PANEL_POSITIONS_HOLD_MS} ms on port ${panel.port}`);
    let leg = 0;
    while (Date.now() < until0) {
      walker!.loop.setCommand(walk([270, 180, 90, 0][leg++ % 4]!));
      await sleep(2500);
    }
    walker!.loop.setCommand({ forward: 0, yaw: 0, pitch: 0 });
  }, 600_000);
});
