// Where far players are (docs/dev/pve.md "Trip readiness"). BDS only sends a player as an
// entity (add_player, move_player) within about 75 blocks (measured on bds-gaunt: tracked at 70, not at
// 80, whatever chunk radius the client asks for), so `!come` from farther away had no position. The
// locator bar fills the gap (BDS 1.26.60.6, verified): for every other player the server sends
//
//   player_location { entity_unique_id, type: 'coordinates', position: <eye, feet + 1.62> }
//   locator_bar { waypoints: [{ waypoint: { world_position: { position, dimension_id }, actor_unique_id }, action }] }
//
// at the join and whenever the player moved (seen at 20, 120 and 300 blocks); player_list `add`
// records map the username to the unique id. A player_list `remove` forgets it; `type_hide` (sent when
// the player comes into entity range) keeps the last position.
//
// Only a locator bar `add` names the player (`actor_unique_id`); its `update`s carry the `group_handle` alone, so the
// handle is mapped to the player from the add (a handle seen for two players is not used). A player in another
// dimension gets no `player_location`: only the bar's `world_position` with its `dimension_id` (seen for the Nether).
// `find` keeps to the overworld, as `!come` always did; `lastSeen` is the newest position in any dimension (the death
// notice, tasks/death-notice.ts).
import type { Vec3 } from '../../connection/types.ts';

const EYE = 1.62;

const toBig = (v: unknown): bigint | undefined => {
  try {
    return BigInt(v as bigint | number | string);
  } catch {
    return undefined;
  }
};

export interface LocatedPlayer {
  feet: Vec3;
  /** performance.now() of the last update. */
  at: number;
}

/** The newest position in any dimension: `dim` from the locator bar (undefined: only `player_location` told it). */
export interface SeenPlayer extends LocatedPlayer {
  dim: number | undefined;
  /** The position before it, within FALL_SEEN_MS in the same dimension, was higher: the player was moving down. */
  falling?: true;
}

/** Two positions this far apart (ms) or nearer tell a player moving down (the death notice's fall, tasks/death-notice.ts). */
export const FALL_SEEN_MS = 3000;

export class PlayerLocator {
  private readonly byName = new Map<string, bigint>();
  private readonly byUuid = new Map<string, bigint>();
  private readonly pos = new Map<bigint, LocatedPlayer>();
  private readonly seen = new Map<bigint, SeenPlayer>();
  /** The locator bar's group handle -> the player it was added for; null when two players shared it. */
  private readonly byHandle = new Map<string, bigint | null>();
  /** The dimension the locator bar last gave for a player. */
  private readonly dims = new Map<bigint, number>();
  private readonly unsubs: (() => void)[] = [];
  /** Updates received (both packets). */
  updates = 0;

  constructor(source: { on(name: string, fn: (p: Record<string, unknown>) => void): () => void }) {
    this.unsubs.push(
      source.on('player_list', (p) => {
        const recs = (p.records as { records?: unknown[] } | unknown[] | undefined) ?? [];
        const list = Array.isArray(recs) ? recs : (recs.records ?? []);
        for (const r of list as Record<string, unknown>[]) {
          const uuid = typeof r.uuid === 'string' ? r.uuid : undefined;
          if (r.type === 'add' && typeof r.username === 'string') {
            const uid = toBig(r.entity_unique_id);
            if (uid === undefined) continue;
            this.byName.set(clean(r.username), uid);
            if (uuid) this.byUuid.set(uuid, uid);
          } else if (r.type === 'remove' && uuid) {
            const uid = this.byUuid.get(uuid);
            this.byUuid.delete(uuid);
            if (uid !== undefined) {
              this.pos.delete(uid);
              this.seen.delete(uid);
              this.dims.delete(uid);
              for (const [n, u] of this.byName) if (u === uid) this.byName.delete(n);
            }
          }
        }
      }),
      source.on('player_location', (p) => {
        const uid = toBig(p.entity_unique_id);
        if (uid === undefined) return;
        const v = p.position as Vec3 | undefined;
        if (p.type === 'coordinates' && v) {
          this.set(uid, v);
          this.setSeen(uid, v, this.dims.get(uid));
        }
        // type_hide: the player came into entity range (the bar hides it); keep the last position, it is still the best guess once out of range again
      }),
      source.on('locator_bar', (p) => {
        for (const w of (p.waypoints ?? []) as { group_handle?: unknown; waypoint?: { world_position?: { position?: Vec3; dimension_id?: number }; actor_unique_id?: unknown }; action?: string }[]) {
          const handle = typeof w.group_handle === 'string' ? w.group_handle : undefined;
          const actor = toBig(w.waypoint?.actor_unique_id);
          if (actor !== undefined && handle) {
            const had = this.byHandle.get(handle);
            this.byHandle.set(handle, had === undefined || had === actor ? actor : null);
          }
          const uid = actor ?? (handle ? (this.byHandle.get(handle) ?? undefined) : undefined);
          const wp = w.waypoint?.world_position;
          const v = wp?.position;
          if (uid === undefined || !v) continue;
          const dim = typeof wp.dimension_id === 'number' ? wp.dimension_id : 0;
          if (Math.abs(v.y) <= 4096) this.dims.set(uid, dim);
          if (dim === 0) this.set(uid, v);
          this.setSeen(uid, v, dim);
        }
      }),
      source.on('start_game', () => {
        this.pos.clear();
        this.seen.clear();
        this.dims.clear();
        this.byHandle.clear();
      }),
    );
  }

  dispose(): void {
    for (const u of this.unsubs.splice(0)) u();
  }

  private set(uid: bigint, eye: Vec3): void {
    if (Math.abs(eye.y) > 4096) return; // the first one at a join is at y 32769 (not placed yet)
    this.updates++;
    this.pos.set(uid, { feet: { x: eye.x, y: eye.y - EYE, z: eye.z }, at: performance.now() });
  }

  private setSeen(uid: bigint, eye: Vec3, dim: number | undefined): void {
    if (Math.abs(eye.y) > 4096) return;
    const feet = { x: eye.x, y: eye.y - EYE, z: eye.z };
    const at = performance.now();
    const had = this.seen.get(uid);
    // the same place again (player_location and the bar's update of one move): it keeps what the move before said
    const same = had?.feet.x === feet.x && had.feet.y === feet.y && had.feet.z === feet.z;
    const falling = same ? had.falling === true : had !== undefined && had.dim === dim && at - had.at <= FALL_SEEN_MS && had.feet.y - feet.y > 0.5;
    this.seen.set(uid, { feet, at, dim, ...(falling ? { falling: true as const } : {}) });
  }

  /** Feet of a player by name from the locator, if the server told us (the overworld only). */
  find(name: string): LocatedPlayer | undefined {
    const uid = this.byName.get(clean(name));
    return uid === undefined ? undefined : this.pos.get(uid);
  }

  /** The newest position of a player in any dimension, with the dimension when the locator bar gave it. */
  lastSeen(name: string): SeenPlayer | undefined {
    const uid = this.byName.get(clean(name));
    return uid === undefined ? undefined : this.seen.get(uid);
  }
}

function clean(name: string): string {
  return name.replace(/§./g, '').toLowerCase();
}
