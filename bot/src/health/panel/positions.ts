// The map's live positions (docs/dev/map.md "Live positions", decision 0161): the bot, every player the bot can see
// and the nearby mobs, on a stream topic of their own, about 10 a second, while a page with the map on screen listens
// (the hub's rule: no stream on the topic, no sampling). Everything else stays on the 1 s topics.
//
//   topic `positions`  (state, out of the replay ring) {dim, e: {<id>: [kind, x, y, z, yaw, name, face?]}}
//                      id `bot` or the entity's runtime id; kind bot | player | hostile | neutral | passive; x y z the
//                      feet, 0.1 block; yaw whole degrees 0..359 (the bot's and the players' facing; 0 for a mob);
//                      name the player's, or the mob's type; face the face's version when the player has one
//   GET /api/face/<id>[?v=<face>]  the face, 8 x 8 PNG (faces.ts), for an owner or a member; 404 without one
//
// A sample reads what is already kept: the bot's feet from its own movement (the input loop, every tick), its facing
// from the command it moves with, the others from the world model's entities (the server's move packets). Nothing is
// added per game tick. A player out of the server's entity range is not in the world model, so not on the map.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Vec3 } from '../../connection/types.ts';
import { bareType, classify, entityFeet } from '../../skills/combat/hostiles.ts';
import type { EntityInfo } from '../../world/types.ts';
import { roleAllows, type Role } from '../../chat/roles.ts';
import type { HealthRoute } from '../map/routes.ts';
import { LIVE_ENTITIES } from '../map/data.ts';
import { principalOf } from './auth.ts';
import { PANEL_BUDGETS } from './budgets.ts';
import type { FaceStore } from './faces.ts';
import { FACE_PATH, POSITIONS_SAMPLE_MS, POSITIONS_TOPIC } from './shared.ts';
import type { StreamHub, Topic } from './stream.ts';

/** One marker: [kind, x, y, z, yaw, name] and the face's version when there is a face. */
export type PositionEntry = [string, number, number, number, number, string] | [string, number, number, number, number, string, string];

/** The positions topic's value. */
export interface PositionsJson {
  /** The bot's dimension (0 overworld, 1 nether, 2 end): every entity the server sends is in it. */
  dim: number;
  e: Record<string, PositionEntry>;
}

export interface PositionsSource {
  /** The bot's feet (its own movement), undefined before the spawn. */
  position(): Vec3 | undefined;
  /** The bot's facing in degrees (the yaw it moves and looks with). */
  yaw(): number | undefined;
  /** The bot's name. */
  name(): string;
  world?: { self: { dimension: number }; entities: ReadonlyMap<bigint, EntityInfo> } | undefined;
  faces?: FaceStore | undefined;
}

/** Players sent at most (a Realm holds 11). */
const MAX_PLAYERS = 64;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const deg = (v: number): number => ((Math.round(v) % 360) + 360) % 360;

function entry(kind: string, p: Vec3, yaw: number, name: string, face: string | undefined): PositionEntry {
  const e: PositionEntry = [kind, r1(p.x), r1(p.y), r1(p.z), deg(yaw), name];
  if (face) e.push(face);
  return e;
}

/** One sample: the bot, the players (up to MAX_PLAYERS) and the nearest mobs (up to `mobs`); no item, no other entity. */
export function samplePositions(src: PositionsSource, mobs = LIVE_ENTITIES): PositionsJson {
  const e: Record<string, PositionEntry> = {};
  const faces = src.faces;
  const pos = src.position();
  if (pos) e.bot = entry('bot', pos, src.yaw() ?? 0, src.name(), faces?.ver(faces.selfId()));
  const world = src.world;
  if (world) {
    const near: { id: string; kind: string; feet: Vec3; d: number; name: string }[] = [];
    let players = 0;
    for (const [rid, en] of world.entities) {
      const kind = classify(en.type);
      if (kind === 'player') {
        if (players++ < MAX_PLAYERS) e[String(rid)] = entry('player', entityFeet(en), en.headYaw, en.username ?? 'player', faces?.ver(en.uniqueId));
      } else if (kind === 'hostile' || kind === 'neutral' || kind === 'passive') {
        const feet = entityFeet(en);
        near.push({ id: String(rid), kind, feet, d: pos ? Math.hypot(feet.x - pos.x, feet.z - pos.z) : 0, name: bareType(en.type) });
      }
    }
    near.sort((a, b) => a.d - b.d);
    for (const m of near.slice(0, mobs)) e[m.id] = entry(m.kind, m.feet, 0, m.name, undefined);
  }
  return { dim: world?.self.dimension ?? 0, e };
}

/** `/api/face/bot` or `/api/face/<runtime id>`. */
const FACE_ID = new RegExp(`^${FACE_PATH.replace(/\//g, '\\/')}(bot|\\d{1,20})$`);

export interface PositionsLiveOptions {
  hub: StreamHub;
  source: PositionsSource;
  /** The topic's sample period (default POSITIONS_SAMPLE_MS). */
  sampleMs?: number;
  /** Who asks (default: the signed-in device's role, auth.ts; the tests hand one in). */
  roleOf?: (req: IncomingMessage) => Role | undefined;
}

export class PositionsLive {
  readonly topic: Topic;
  private readonly src: PositionsSource;
  private readonly roleOf: (req: IncomingMessage) => Role | undefined;

  constructor(o: PositionsLiveOptions) {
    this.src = o.source;
    this.roleOf = o.roleOf ?? ((req) => principalOf(req)?.role);
    this.topic = o.hub.topic(POSITIONS_TOPIC, {
      kind: 'state',
      read: () => samplePositions(o.source),
      sampleMs: o.sampleMs ?? POSITIONS_SAMPLE_MS,
      budget: PANEL_BUDGETS.positions,
      deltaBudget: PANEL_BUDGETS.positionsDelta,
      replay: false,
      named: true,
    });
  }

  /** The unique id behind a positions id (`bot`: the bot's own). */
  private uidOf(id: string): bigint | undefined {
    if (id === 'bot') return this.src.faces?.selfId();
    try {
      return this.src.world?.entities.get(BigInt(id))?.uniqueId;
    } catch {
      return undefined;
    }
  }

  /** GET /api/face/<id>: 200 image/png (a day: the page's URL carries the face's version), 404, 403 below a member. */
  route(): HealthRoute {
    return (path: string, req: IncomingMessage, res: ServerResponse): boolean => {
      const m = FACE_ID.exec(path);
      if (!m) return false;
      const method = req.method ?? 'GET';
      const json = (status: number, body: unknown, cache = 'no-store'): void => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache });
        res.end(method === 'HEAD' ? undefined : `${JSON.stringify(body)}\n`);
      };
      if (method !== 'GET' && method !== 'HEAD') {
        json(405, { error: 'GET only' });
        return true;
      }
      if (!roleAllows(this.roleOf(req) ?? 'guest', 'member')) {
        json(403, { error: 'the faces are for the owner and the members' });
        return true;
      }
      const png = this.src.faces?.png(this.uidOf(m[1]!));
      if (!png) {
        json(404, { error: 'no face for this player' }, 'private, max-age=60');
        return true;
      }
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': png.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      res.end(method === 'HEAD' ? undefined : png);
      return true;
    };
  }
}
