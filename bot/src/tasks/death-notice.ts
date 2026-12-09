// An owner's or member's death (decision 0165, docs/death.md, docs/dev/death.md): the bot notices it at any distance,
// finds where, keeps the spot as the waypoint `<name>_death` and says one line to that player.
//
//   the trigger  the death message: `text`, a `death.*` translation with the player's name first. It reaches every
//                player wherever they are (BDS 1.26.60.6, measured with two clients).
//   the spot     best first:
//                1. the game's death point: `player_last_death_position` / `player_last_death_dimension` in the
//                   player's metadata. set_entity_data carries it within about 75 blocks, 0 to 60 ms after the message;
//                   add_player carries it again whenever the player comes into range. It is the block above the
//                   feet, so the feet are y - 1.
//                2. the last position the bot had before the message: the tracked player (in range), else the
//                   locator bar (any distance, any dimension; tasks/process/locator.ts).
//                3. none: the line says so, and the death point fills the waypoint in once the player comes near.
//                No operator command: the locator bar gives the dimension already (decision 0165).
//   a fall       the last position of a fall far away is often its top (the locator bar was not updated on the way
//                down). Over ground the bot's world knows, the spot is that ground; else, for a fall or a player seen
//                moving down, the line says "on the ground below" and the overworld waypoint keeps x and z only.
//   kept things  with the game rule keepInventory on (world/game-rules.ts) the line says where and how and that the
//                things were kept: nothing lies there, so no fetch advice (decision 0165 "Addendum: keepinventory").
//   the upgrade  a death point that arrives later replaces a spot from the last position (the player respawned near
//                the bot), within DEATH_UPGRADE_MS of the death.
//   the line     to that player at the quiet level (whispered while replyTo is whisper), once they are alive again:
//                the server refuses a /tell to a dead player (measured: the line went to the public chat and whispers
//                paused for a minute), so it waits for a sign of life (add_player, a player_location with
//                coordinates, the locator bar showing the player again), then DEATH_ALIVE_GRACE_MS more. After
//                DEATH_TELL_WAIT_MS with no sign it never risks the public chat: a player the locator bar shows waits on
//                for the respawn; for one it cannot see, the line is whispered alone and dropped if the server refuses
//                it. The event life.playerdied notifies the owner at once (Discord, the panel's notes and Activity).
// Owners and members only (chat/roles.ts); the deathNotice setting turns it off.
import { dimensionWords, waypointStoreOf } from '../chat/commands-nav.ts';
import type { TagLike } from '../chat/levels.ts';
import type { Role } from '../chat/roles.ts';
import { inScope, newScope } from '../chat/scope.ts';
import { plural, strip as stripCodes } from '../chat/style.ts';
import type { Vec3 } from '../connection/types.ts';
import { events } from '../events/index.ts';
import { silentLogger, type Logger } from '../log.ts';
import type { WaypointStore } from '../waypoints/store.ts';
import { dimWaypointName } from '../world/dimension.ts';
import { gameRulesOf } from '../world/game-rules.ts';
import type { CommandDeps } from './process/deps.ts';
import { PlayerLocator } from './process/locator.ts';

/** After the death message, wait this long for the game's death point before taking the last position. */
export const DEATH_POINT_WAIT_MS = 1500;
/** A death point that changed this long before the message is this death's (the two arrive in either order). */
export const DEATH_POINT_BEFORE_MS = 1000;
/** A death point arriving later upgrades a weaker spot within this long of the death. */
export const DEATH_UPGRADE_MS = 6 * 3600_000;
/**
 * The line waits this long for a sign that the player respawned (a /tell to a dead player is refused). Then a player
 * the locator bar shows waits on; one it cannot see gets the line whispered alone (never the public chat).
 */
export const DEATH_TELL_WAIT_MS = 5 * 60_000;
/** The ground under a fall's last position is looked for this far down at most (the world's height). */
const GROUND_DEPTH = 384;
/**
 * And this long after the first sign of life: a player who died in another dimension shows (add_player) about 100 ms
 * before they are back in the world, and a /tell then finds nobody (measured on BDS 1.26.60: commands.generic.noTargetMatch).
 */
export const DEATH_ALIVE_GRACE_MS = 1000;
/** The player name part of the waypoint (`nether_` + 19 + `_death` fits the store's 32). */
const NAME_PART_MAX = 19;
const LIMIT = 30_000_000;

// ---- the packets ---------------------------------------------------------------------------------------------------

export interface DeathMessage {
  /** The player who died, as the message names them. */
  name: string;
  /** The translation key (`death.fell.accident.generic`). */
  key: string;
  /** What killed them: `a husk`, or a player's name. */
  killer?: string;
}

const strip = (s: string): string => stripCodes(s).trim();

/** `%entity.husk.name` -> `a husk`; `%entity.minecraft:iron_golem.name` -> `an iron golem`; a player's name stays. */
export function killerOf(raw: string): string {
  const s = strip(raw);
  const m = /^%?entity\.(?:minecraft:)?([a-z0-9_]+)(?:\.[a-z0-9_]+)?\.name$/i.exec(s);
  if (!m) return s;
  const what = m[1]!.replace(/_/g, ' ').toLowerCase();
  return `${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what}`;
}

/** A player's death message, or undefined for any other text. */
export function parseDeathText(p: Record<string, unknown>): DeathMessage | undefined {
  if (p.type !== 'translation' || typeof p.message !== 'string') return undefined;
  const key = strip(p.message).replace(/^%/, '');
  if (!/^death\.[A-Za-z0-9_.]+$/.test(key)) return undefined;
  const params = Array.isArray(p.parameters) ? p.parameters : [];
  const name = typeof params[0] === 'string' ? strip(params[0]) : '';
  if (!name) return undefined;
  const killer = typeof params[1] === 'string' && strip(params[1]) ? killerOf(params[1]) : undefined;
  return { name, key, ...(killer ? { killer } : {}) };
}

export interface DeathPoint {
  /** The feet block. */
  pos: Vec3;
  /** Only when the packet carried it (add_player does; set_entity_data only when it changed). */
  dim?: number;
}

/** The game's death point in an entity metadata list (add_player, set_entity_data), or undefined. */
export function deathPointOf(metadata: unknown): DeathPoint | undefined {
  if (!Array.isArray(metadata)) return undefined;
  let pos: Vec3 | undefined;
  let dim: number | undefined;
  for (const m of metadata as { key?: unknown; value?: unknown }[]) {
    if (m?.key === 'player_last_death_position' && m.value && typeof m.value === 'object') {
      const v = m.value as Record<string, unknown>;
      const x = Number(v.x);
      const y = Number(v.y);
      const z = Number(v.z);
      if ([x, y, z].every(Number.isFinite) && Math.abs(x) < LIMIT && Math.abs(z) < LIMIT && Math.abs(y) < 4096) pos = { x, y: y - 1, z }; // the block above the feet
    } else if (m?.key === 'player_last_death_dimension' && typeof m.value === 'number' && Number.isInteger(m.value)) {
      dim = m.value;
    }
  }
  return pos ? { pos, ...(dim !== undefined ? { dim } : {}) } : undefined;
}

// ---- the words -----------------------------------------------------------------------------------------------------

/** What the death does to the things the player carried. */
export type DeathLoss = 'none' | 'lava' | 'fire' | 'cactus' | 'void';

export interface DeathCause {
  /** A few plain words (`fell`, `killed by a husk`); empty when the message says only that they died. */
  words: string;
  loss: DeathLoss;
}

/** How they died, from the translation key (and the killer the message names). */
export function causeOf(key: string, killer?: string): DeathCause {
  const k = key.replace(/^death\./, '');
  const by = killer ? ` by ${killer}` : '';
  const c = (words: string, loss: DeathLoss = 'none'): DeathCause => ({ words, loss });
  if (/outOfWorld/i.test(k)) return c('fell out of the world', 'void');
  if (/lava/i.test(k)) return c('lava', 'lava');
  if (/attack\.(inFire|onFire)/i.test(k)) return c('burned', 'fire');
  if (/cactus/i.test(k)) return c('cactus', 'cactus');
  if (/^fell\.|attack\.fall$|attack\.fall\./i.test(k)) return c('fell');
  if (/drown/i.test(k)) return c('drowned');
  if (/starve/i.test(k)) return c('starved');
  if (/inWall/i.test(k)) return c('suffocated');
  if (/magma|hotFloor/i.test(k)) return c('magma');
  if (/explosion|fireworks/i.test(k)) return c(`blown up${by}`);
  if (/lightning/i.test(k)) return c('struck by lightning');
  if (/freeze/i.test(k)) return c('froze');
  if (/wither/i.test(k)) return c('withered');
  if (/anvil|fallingBlock|stalactite/i.test(k)) return c('crushed');
  if (/stalagmite/i.test(k)) return c('impaled');
  if (/flyIntoWall/i.test(k)) return c('flew into a wall');
  if (/sweetBerry/i.test(k)) return c('berry bush');
  if (/magic|dragonBreath/i.test(k)) return c(`magic${by}`);
  if (/arrow|thrown|trident|bullet|spit|fireball/i.test(k)) return c(`shot${by}`);
  if (/mob|player|sting|thorns|mace|sonicBoom/i.test(k)) return c(`killed${by}`);
  return c(killer ? `killed${by}` : ''); // `generic` (/kill) and any key not known here: no words rather than a guess
}

/** A fall's death message (`death.fell.*`, `death.attack.fall`): the last position may be the top of the fall. */
export function isFall(key: string): boolean {
  return /^(death\.)?(fell\.|attack\.fall$|attack\.fall\.)/i.test(key);
}

const LIQUID = /water|lava|bubble_column/;

/**
 * The feet y of the ground under `feet` in a world model: the first block below that is solid or a liquid, plus one.
 * Undefined when a block on the way is not known (a column the bot has not loaded) or none is found.
 */
export function groundBelow(blockAt: (p: Vec3) => { name: string; solid: boolean } | undefined, feet: Vec3, depth = GROUND_DEPTH): number | undefined {
  const x = Math.floor(feet.x);
  const z = Math.floor(feet.z);
  const top = Math.floor(feet.y + 1e-6);
  for (let y = top - 1; y >= top - depth; y--) {
    const b = blockAt({ x, y, z });
    if (!b) return undefined;
    if (b.solid || LIQUID.test(b.name)) return y + 1;
  }
  return undefined;
}

/** The waypoint's name for `player` (overworld form; dimWaypointName adds `nether_` / `end_`). */
export function deathWaypointName(player: string): string {
  const s = player.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[-_]+/, '').slice(0, NAME_PART_MAX).replace(/[-_]+$/, '');
  return `${s || 'player'}_death`;
}

export interface DeathSpot {
  /** The feet block. */
  pos: Vec3;
  dim: number;
  /** `point`: the game's death point; `last`: the last position the bot had before the message. */
  source: 'point' | 'last';
  /**
   * `pos` is where the bot last saw them, in the air (a fall, or moving down), and the ground under it is not known:
   * the spot is on the ground below `pos`. A spot over ground the bot knows has that ground as its y instead.
   */
  below?: true;
}

const xyz = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;

/** Where, in words: `at X Y Z in the overworld`, or for a spot below a fall `in the overworld, on the ground below X Y Z, where I last saw you`. */
function whereWords(s: DeathSpot, how: string): string {
  return s.below ? ` in ${dimensionWords(s.dim)}${how}, on the ground below ${xyz(s.pos)}, where I last saw you` : ` at ${xyz(s.pos)} in ${dimensionWords(s.dim)}${how}`;
}

/** The waypoint's position: x and z only for a spot below a fall in the overworld (!goto walks to that column's ground). */
export function waypointPosOf(s: DeathSpot): { x: number; y: number | null; z: number } {
  return s.below && s.dim === 0 ? { x: s.pos.x, y: null, z: s.pos.z } : s.pos;
}

/** With the world's keepInventory on: nothing lies at the spot. */
const KEPT = 'you kept your things';

/** What the player can do now to get the bot there. */
function hint(dim: number, wp: string, prefix: string): string {
  if (dim === 1) return `${prefix}nether, then ${prefix}goto ${wp}, sends me there`;
  if (dim === 2) return `the waypoint ${wp} marks it`;
  return `${prefix}goto ${wp} sends me there`;
}

const LOSS: Record<DeathLoss, string> = {
  none: 'Your things lie there and vanish 5 minutes after someone comes near.',
  lava: 'Lava burns what falls in it: only what landed beside it may be left.',
  fire: 'Fire may have burned some of your things.',
  cactus: 'The cactus may have destroyed some of your things.',
  void: '',
};

/**
 * The one line to the player who died. `wp`: the waypoint's name as typed in the spot's dimension. `kept`: the world's
 * keepInventory (true: where and how only, and that the things were kept; false or unknown: what is likely lost and how
 * to send the bot there).
 */
export function deathLine(o: { name: string; cause: DeathCause; spot: DeathSpot | undefined; wp: string; prefix?: string; kept?: boolean | undefined }): string {
  const p = o.prefix ?? '!';
  const s = o.spot;
  if (o.cause.loss === 'void') {
    const near = s ? ` near ${Math.floor(s.pos.x)} ${Math.floor(s.pos.z)} in ${dimensionWords(s.dim)}` : '';
    return o.kept ? `${o.name}, you fell out of the world${near}; ${KEPT}` : `${o.name}, you fell out of the world${near}: the void destroys everything that falls in, so nothing is left to fetch`;
  }
  const how = o.cause.words ? ` (${o.cause.words})` : '';
  if (!s) return o.kept ? `${o.name}, you died${how} too far away for me to see where; ${KEPT}` : `${o.name}, you died${how} too far away for me to see where. When you come near me I learn the spot (${p}wp ${o.wp})`;
  if (o.kept) return `${o.name}, you died${whereWords(s, how)}; ${KEPT}`;
  return `${o.name}, you died${whereWords(s, how)}. ${LOSS[o.cause.loss]} ${hint(s.dim, o.wp, p)}`;
}

/** The line once a spot the first line could not give is known. */
export function deathFoundLine(o: { name: string; spot: DeathSpot; wp: string; prefix?: string; kept?: boolean | undefined }): string {
  const p = o.prefix ?? '!';
  const where = o.spot.below ? `on the ground below ${xyz(o.spot.pos)} in ${dimensionWords(o.spot.dim)}` : `${xyz(o.spot.pos)} in ${dimensionWords(o.spot.dim)}`;
  return `${o.name}, I know where you died now: ${where}. ${o.kept ? `The waypoint ${o.wp} marks it` : hint(o.spot.dim, o.wp, p)}`;
}

// ---- the watch -----------------------------------------------------------------------------------------------------

export interface PlayerDiedData {
  player: string;
  cause: string;
  at?: Vec3;
  dim: number;
  waypoint: string;
}

export interface DeathNoticeDeps {
  source: { on(name: string, fn: (p: Record<string, unknown>) => void): () => void };
  /**
   * The newest position the bot has of a player: the tracked entity, else the locator bar (dim undefined: not told;
   * falling: the position before it was higher).
   */
  lastPosition(name: string): { feet: Vec3; dim: number | undefined; falling?: boolean } | undefined;
  /** The feet y of the ground under `feet` in the bot's world (groundBelow); undefined when not known there. */
  ground?(feet: Vec3, dim: number): number | undefined;
  /** The world's keepInventory game rule; undefined while the server has not said it. */
  kept?(): boolean | undefined;
  selfName(): string;
  selfDim(): number;
  roleOf(name: string, xuid: string): Role;
  /** The deathNotice setting. */
  enabled(): boolean;
  waypoints: Pick<WaypointStore, 'set' | 'get' | 'delete'>;
  /**
   * Say one line to that player. `alone`: a whisper to them or nothing, never the public chat (a refused /tell is not
   * resent): the line said without a sign that they respawned.
   */
  tell(name: string, text: string, alone?: boolean): void;
  emit?(d: PlayerDiedData): void;
  prefix?: string;
  log?: Logger;
  now?: () => number;
}

/** A death the bot has told of. */
export interface DeathNoticeRecord {
  name: string;
  key: string;
  cause: DeathCause;
  /** Date.now() of the death message. */
  t: number;
  spot: DeathSpot | undefined;
  /** The store name of the waypoint (with its dimension's prefix), when there is a spot. */
  waypoint: string | undefined;
  /** The lines said (or waiting for the player to respawn). */
  lines: string[];
  /** The world's keepInventory at the death (undefined: not known). */
  kept?: boolean;
}

interface Waiting {
  name: string;
  lines: string[];
  /** Undefined while the line waits on for a respawn the locator bar will show. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface Pending {
  msg: DeathMessage;
  t: number;
  last: { feet: Vec3; dim: number | undefined; falling?: boolean } | undefined;
  timer: ReturnType<typeof setTimeout>;
}

export class DeathNotice {
  private readonly d: DeathNoticeDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly offs: (() => void)[] = [];
  /** add_player runtime id -> name (set_entity_data names the entity by runtime id only). */
  private readonly names = new Map<string, string>();
  private readonly xuids = new Map<string, string>();
  /** player_list: the unique id and the uuid of a player -> the name (lower case). */
  private readonly uids = new Map<string, string>();
  private readonly uuids = new Map<string, string>();
  /** The locator bar's group handle -> the player (null: seen for two players). */
  private readonly handles = new Map<string, string | null>();
  /** When each player's death message came, and when they last showed they were alive (Date.now()). */
  private readonly deadAt = new Map<string, number>();
  private readonly aliveAt = new Map<string, number>();
  /** Lines held until the player is alive again. */
  private readonly waiting = new Map<string, Waiting>();
  /** The last death point that changed (set_entity_data), by player. */
  private readonly changed = new Map<string, { point: DeathPoint; t: number }>();
  private readonly pending = new Map<string, Pending>();
  private readonly told = new Map<string, DeathNoticeRecord>();
  readonly stats = { messages: 0, ignored: 0, told: 0, fromPoint: 0, fromLast: 0, none: 0, upgraded: 0, heldForRespawn: 0, sentUnseen: 0, waitedOn: 0, droppedLeft: 0, ground: 0, below: 0 };

  constructor(d: DeathNoticeDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => Date.now());
    const s = d.source;
    this.offs.push(
      s.on('player_list', (p) => {
        const recs = (p.records as { records?: unknown[] } | unknown[] | undefined) ?? [];
        for (const r of (Array.isArray(recs) ? recs : (recs.records ?? [])) as Record<string, unknown>[]) {
          const uuid = typeof r.uuid === 'string' ? r.uuid : undefined;
          if (r.type === 'add' && typeof r.username === 'string') {
            const key = strip(r.username).toLowerCase();
            this.xuids.set(key, typeof r.xbox_user_id === 'string' ? r.xbox_user_id : '');
            const uid = idOf(r.entity_unique_id);
            if (uid !== undefined) this.uids.set(uid, key);
            if (uuid) this.uuids.set(uuid, key);
          } else if (r.type === 'remove' && uuid) {
            const key = this.uuids.get(uuid);
            if (key) this.left(key);
          }
        }
      }),
      s.on('locator_bar', (p) => {
        for (const w of (Array.isArray(p.waypoints) ? p.waypoints : []) as { group_handle?: unknown; waypoint?: { visible?: unknown; actor_unique_id?: unknown } }[]) {
          const handle = typeof w.group_handle === 'string' ? w.group_handle : undefined;
          if (!handle) continue;
          const uid = idOf(w.waypoint?.actor_unique_id);
          const named = uid === undefined ? undefined : this.uids.get(uid);
          if (named) {
            const had = this.handles.get(handle);
            this.handles.set(handle, had === undefined || had === named ? named : null);
          }
          const key = this.handles.get(handle);
          if (key && w.waypoint?.visible === true) this.alive(key); // hidden at the death, shown again at the respawn
        }
      }),
      s.on('player_location', (p) => {
        const uid = idOf(p.entity_unique_id);
        const key = uid === undefined ? undefined : this.uids.get(uid);
        if (key && p.type === 'coordinates') this.alive(key); // a dead player's is `type_hide`; coordinates come with the respawn
      }),
      s.on('add_player', (p) => {
        if (typeof p.username !== 'string') return;
        const name = strip(p.username);
        this.alive(name.toLowerCase()); // a player is added (in range) alive: after a death, at the respawn
        const id = idOf(p.runtime_id);
        if (id !== undefined) {
          if (this.names.size > 500) this.names.clear();
          this.names.set(id, name);
        }
        const point = deathPointOf(p.metadata);
        if (point) this.onPoint(name, point, false);
      }),
      s.on('set_entity_data', (p) => {
        const id = idOf(p.runtime_entity_id);
        const name = id === undefined ? undefined : this.names.get(id);
        if (!name) return; // not another player (the bot's own entity is never an add_player)
        const point = deathPointOf(p.metadata);
        if (point) this.onPoint(name, point, true);
      }),
      s.on('text', (p) => {
        const msg = parseDeathText(p);
        if (msg) this.onDeath(msg);
      }),
      s.on('start_game', () => this.names.clear()), // runtime ids start again on a new session
    );
  }

  dispose(): void {
    for (const o of this.offs.splice(0)) o();
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    for (const w of this.waiting.values()) if (w.timer) clearTimeout(w.timer);
    this.waiting.clear();
  }

  /** A sign the player is alive: the lines held since their death go out DEATH_ALIVE_GRACE_MS after the first one. */
  private alive(key: string): void {
    if (this.aliveSinceDeath(key)) return; // the first sign counts
    this.aliveAt.set(key, this.now());
    const w = this.waiting.get(key);
    if (!w) return;
    if (w.timer) clearTimeout(w.timer);
    w.timer = this.sendLater(key, DEATH_ALIVE_GRACE_MS, true);
  }

  /** The player left the game: a held line is dropped (the owner's note went out already). */
  private left(key: string): void {
    const w = this.waiting.get(key);
    if (!w) return;
    if (w.timer) clearTimeout(w.timer);
    this.waiting.delete(key);
    this.stats.droppedLeft += w.lines.length;
    this.log.info(`death notice: ${w.name} left before respawning; the line to them is dropped`);
  }

  /** The last death told of for `name` this run. */
  last(name: string): DeathNoticeRecord | undefined {
    return this.told.get(name.toLowerCase());
  }

  private onDeath(msg: DeathMessage): void {
    this.stats.messages++;
    const key = msg.name.toLowerCase();
    if (key === strip(this.d.selfName()).toLowerCase()) return; // the bot's own death: tasks/respawn.ts, the `death` waypoint
    let on = false;
    let role: Role = 'guest';
    try {
      on = this.d.enabled();
      role = this.d.roleOf(msg.name, this.xuids.get(key) ?? '');
    } catch {
      // a setting that cannot be read: nothing said
    }
    if (!on || role === 'guest') {
      this.stats.ignored++;
      this.log.debug(`death notice: ${msg.name} died (${msg.key}); ${on ? 'not an owner or member' : 'deathNotice is off'}`);
      return;
    }
    const t = this.now();
    this.deadAt.set(key, t);
    const old = this.pending.get(key);
    if (old) clearTimeout(old.timer);
    const c = this.changed.get(key);
    if (c && t - c.t <= DEATH_POINT_BEFORE_MS) {
      this.pending.delete(key);
      this.resolve(msg, t, this.spotOf(c.point));
      return;
    }
    let last: Pending['last'];
    try {
      last = this.d.lastPosition(msg.name);
    } catch {
      last = undefined;
    }
    const timer = setTimeout(() => {
      const p = this.pending.get(key);
      if (p?.timer !== timer) return;
      this.pending.delete(key);
      this.resolve(p.msg, p.t, p.last ? this.lastSpot(p.msg, p.last) : undefined);
    }, DEATH_POINT_WAIT_MS);
    timer.unref?.();
    this.pending.set(key, { msg, t, last, timer });
  }

  private selfDim(): number {
    try {
      return this.d.selfDim();
    } catch {
      return 0;
    }
  }

  /**
   * The spot from the last position: over ground the bot's world knows, that ground (a fall far away often left its
   * top as the last position); a fall or a player moving down over ground it does not know: below that position.
   */
  private lastSpot(msg: DeathMessage, last: NonNullable<Pending['last']>): DeathSpot {
    const dim = last.dim ?? this.selfDim();
    const pos = blockOf(last.feet);
    let ground: number | undefined;
    try {
      ground = this.d.ground?.(pos, dim);
    } catch {
      ground = undefined;
    }
    if (ground !== undefined && ground < pos.y) {
      this.stats.ground++;
      this.log.info(`death notice: ${msg.name}'s last position ${xyz(pos)} was ${plural(pos.y - ground, 'block')} above the ground: the spot is the ground`);
      return { pos: { ...pos, y: ground }, dim, source: 'last' };
    }
    if (ground === undefined && (isFall(msg.key) || last.falling === true)) {
      this.stats.below++;
      return { pos, dim, source: 'last', below: true };
    }
    return { pos, dim, source: 'last' };
  }

  private keptNow(): boolean | undefined {
    try {
      return this.d.kept?.();
    } catch {
      return undefined;
    }
  }

  /** A point without its dimension is in the bot's: the player was in range to send it. */
  private spotOf(point: DeathPoint): DeathSpot {
    return { pos: point.pos, dim: point.dim ?? this.selfDim(), source: 'point' };
  }

  private onPoint(name: string, point: DeathPoint, changed: boolean): void {
    const key = name.toLowerCase();
    const t = this.now();
    if (changed) this.changed.set(key, { point, t });
    const p = this.pending.get(key);
    if (p) {
      clearTimeout(p.timer);
      this.pending.delete(key);
      this.resolve(p.msg, p.t, this.spotOf(point));
      return;
    }
    const r = this.told.get(key);
    // a later point is that death's (the player respawned near the bot); a point-spot is final
    if (!r || r.spot?.source === 'point' || t - r.t > DEATH_UPGRADE_MS) return;
    this.upgrade(r, this.spotOf(point));
  }

  /** Keep the spot as the waypoint, dropping the player's death waypoint in the other dimensions. */
  private keep(name: string, spot: DeathSpot | undefined, note: string, at: string): string | undefined {
    const base = deathWaypointName(name);
    const keepName = spot ? dimWaypointName(spot.dim, base) : undefined;
    try {
      for (const d of [0, 1, 2]) {
        const n = dimWaypointName(d, base);
        if (n !== keepName && this.d.waypoints.get(n)) this.d.waypoints.delete(n);
      }
      if (spot && keepName) this.d.waypoints.set(keepName, waypointPosOf(spot), { auto: true, note, at });
    } catch (e) {
      this.log.warn(`death notice: the waypoint ${keepName ?? base} could not be kept (${e instanceof Error ? e.message : String(e)})`);
    }
    return keepName;
  }

  private resolve(msg: DeathMessage, t: number, spot: DeathSpot | undefined): void {
    const cause = causeOf(msg.key, msg.killer);
    const at = new Date(t).toISOString();
    const waypoint = this.keep(msg.name, spot, cause.words || 'died', at);
    const wp = deathWaypointName(msg.name);
    const kept = this.keptNow();
    const line = deathLine({ name: msg.name, cause, spot, wp, kept, ...(this.d.prefix ? { prefix: this.d.prefix } : {}) });
    const r: DeathNoticeRecord = { name: msg.name, key: msg.key, cause, t, spot, waypoint, lines: [line], ...(kept !== undefined ? { kept } : {}) };
    this.told.set(msg.name.toLowerCase(), r);
    this.stats.told++;
    if (!spot) this.stats.none++;
    else if (spot.source === 'point') this.stats.fromPoint++;
    else this.stats.fromLast++;
    this.log.info(`death notice: ${msg.name} died (${msg.key}) ${spot ? `${spot.below ? 'below ' : 'at '}${xyz(spot.pos)} in dimension ${spot.dim} (from ${spot.source === 'point' ? 'the death point' : 'the last position'}, ${this.now() - t} ms after the message)` : 'somewhere the bot could not see'}; keepInventory ${kept === undefined ? 'unknown' : kept ? 'on' : 'off'}`);
    this.say(msg.name, line);
    try {
      (this.d.emit ?? emitPlayerDied)({ player: msg.name, cause: spot?.below ? [cause.words, 'on the ground below'].filter(Boolean).join(', ') : cause.words, ...(spot ? { at: spot.pos } : {}), dim: spot?.dim ?? this.selfDim(), waypoint: waypoint ?? wp });
    } catch {
      // the event is a copy: never breaks the line
    }
  }

  private upgrade(r: DeathNoticeRecord, spot: DeathSpot): void {
    const had = r.spot;
    if (had?.dim === spot.dim && !had.below && had.pos.x === spot.pos.x && had.pos.y === spot.pos.y && had.pos.z === spot.pos.z) {
      r.spot = spot; // the same block: now known exactly
      return;
    }
    r.waypoint = this.keep(r.name, spot, r.cause.words || 'died', new Date(r.t).toISOString());
    r.spot = spot;
    this.stats.upgraded++;
    this.log.info(`death notice: ${r.name}'s death spot is ${xyz(spot.pos)} in dimension ${spot.dim} (the death point${had ? `; it was ${had.below ? 'below ' : ''}${xyz(had.pos)} in dimension ${had.dim} from the last position` : ''})`);
    const prefix = this.d.prefix ? { prefix: this.d.prefix } : {};
    const w = this.waiting.get(r.name.toLowerCase());
    const held = w && r.lines[0] !== undefined ? w.lines.indexOf(r.lines[0]) : -1;
    if (w && held >= 0) {
      // the first line still waits for the respawn: it says the better spot instead
      const line = deathLine({ name: r.name, cause: r.cause, spot, wp: deathWaypointName(r.name), kept: r.kept, ...prefix });
      w.lines[held] = line;
      r.lines[0] = line;
      return;
    }
    if (had) return; // the line gave a spot already; the waypoint moves without another line
    const line = deathFoundLine({ name: r.name, spot, wp: deathWaypointName(r.name), kept: r.kept, ...prefix });
    r.lines.push(line);
    this.say(r.name, line);
  }

  /**
   * Says the line once the player is alive again: DEATH_ALIVE_GRACE_MS after the first sign of life since the death
   * message, else DEATH_TELL_WAIT_MS after the message whatever happened.
   */
  private say(name: string, line: string): void {
    const key = name.toLowerCase();
    const sinceAlive = this.aliveSinceDeath(key) ? this.now() - (this.aliveAt.get(key) ?? 0) : undefined;
    if (sinceAlive !== undefined && sinceAlive >= DEATH_ALIVE_GRACE_MS) {
      this.tellNow(name, line);
      return;
    }
    const w = this.waiting.get(key);
    if (w) {
      w.lines.push(line);
      return;
    }
    if (sinceAlive === undefined) this.stats.heldForRespawn++;
    this.waiting.set(key, { name, lines: [line], timer: this.sendLater(key, sinceAlive === undefined ? DEATH_TELL_WAIT_MS : DEATH_ALIVE_GRACE_MS - sinceAlive, sinceAlive !== undefined) });
  }

  private aliveSinceDeath(key: string): boolean {
    return (this.aliveAt.get(key) ?? -Infinity) > (this.deadAt.get(key) ?? -Infinity);
  }

  /** Does the locator bar show this player (a group handle of theirs)? Then their respawn shows from any distance. */
  private seesRespawn(key: string): boolean {
    for (const k of this.handles.values()) if (k === key) return true;
    return false;
  }

  /**
   * The held lines of `key` go out in `ms`. With no sign of the respawn by then, nothing risks the public chat (a /tell
   * to a player still dead is refused, and a refused reply is resent there): a player the locator bar shows waits on
   * for the respawn; one it cannot see gets the lines whispered alone, dropped if refused.
   */
  private sendLater(key: string, ms: number, sign = false): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const x = this.waiting.get(key);
      if (x?.timer !== timer) return;
      const unseen = !sign && !this.aliveSinceDeath(key); // a timer a sign of life started: the respawn was seen
      if (unseen && this.seesRespawn(key)) {
        x.timer = undefined;
        this.stats.waitedOn++;
        this.log.info(`death notice: no sign that ${x.name} respawned in ${DEATH_TELL_WAIT_MS / 60_000} min; the line waits for the respawn`);
        return;
      }
      this.waiting.delete(key);
      if (unseen) {
        this.stats.sentUnseen++;
        this.log.info(`death notice: no sign that ${x.name} respawned in ${DEATH_TELL_WAIT_MS / 60_000} min, and the locator bar does not show them; whispering it alone (dropped if refused)`);
      }
      for (const l of x.lines) this.tellNow(x.name, l, unseen);
    }, ms);
    timer.unref?.();
    return timer;
  }

  private tellNow(name: string, line: string, alone = false): void {
    try {
      this.d.tell(name, line, alone);
    } catch (e) {
      this.log.warn(`death notice: the line to ${name} could not be said (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}

/** A runtime id as the packets give it (a bigint, a number or a string), as a map key. */
function idOf(v: unknown): string | undefined {
  return typeof v === 'bigint' || typeof v === 'number' || typeof v === 'string' ? String(v) : undefined;
}

function blockOf(p: Vec3): Vec3 {
  return { x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) };
}

function emitPlayerDied(d: PlayerDiedData): void {
  events.emit('life.playerdied', d);
}

/** The line's tag: a quiet line (decision 0151) of its own topic, sent before any reply (an alert, decision 0164). */
export const DEATH_TAG: TagLike = { level: 'quiet', topic: 'death', priority: 'alert' };
/** The same line said without a sign of the respawn: a whisper to that player or nothing, never the public chat. */
export const DEATH_ALONE_TAG: TagLike = { level: 'quiet', topic: 'death', priority: 'alert', to: 'asker' };

const notices = new WeakMap<object, DeathNotice>();
/** The afk task's death notice (tests, the next track's `!recover`). */
export function deathNoticeOf(task: object): DeathNotice | undefined {
  return notices.get(task);
}

/**
 * Wires the death notice into the afk task. Registered right after the nav commands (it needs their waypoint store)
 * and before the wrappers of chat.say that watch a job's replies (the obtain job, mend, the plans, the tests, the
 * queue): its line belongs to no job, so it is said through the plain say taken here.
 */
export function registerDeathNotice(d: CommandDeps): DeathNotice | undefined {
  const store = waypointStoreOf(d.task);
  if (!store) return undefined;
  const own = d.pve ? undefined : new PlayerLocator(d.conn);
  const locator = d.pve?.locator ?? own!;
  const say = d.chat.say.bind(d.chat);
  const rules = gameRulesOf(d.conn); // before the join: start_game carries the rules
  const notice = new DeathNotice({
    source: d.conn,
    lastPosition: (name) => {
      const near = d.pve?.trackedPlayerFeet(name); // in range: the bot's own dimension, newer than the bar
      if (near) return { feet: near, dim: d.world?.self.dimension ?? 0 };
      const seen = locator.lastSeen(name);
      return seen ? { feet: seen.feet, dim: seen.dim, ...(seen.falling ? { falling: true } : {}) } : undefined;
    },
    ground: (feet, dim) => (d.world?.self.dimension === dim ? groundBelow((p) => d.world!.blockAt(p), feet) : undefined),
    kept: () => rules.bool('keepInventory'),
    selfName: () => d.selfName(),
    selfDim: () => d.world?.self.dimension ?? 0,
    roleOf: (name, xuid) => d.chat.roleOf({ kind: 'player', name, xuid }),
    enabled: () => d.settings.get('deathNotice'),
    waypoints: store,
    // to that player as a command's reply would be: whispered while replyTo is whisper, else in the chat; `alone`
    // (no sign of the respawn): a whisper to them or nothing, never resent to the public chat
    tell: (name, text, alone) => void inScope(newScope('chat', '(death notice)', Date.now(), { kind: 'player', name }), () => say(text, alone ? DEATH_ALONE_TAG : DEATH_TAG)),
    prefix: d.chat.prefix,
    log: d.log,
  });
  notices.set(d.task, notice);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    notice.dispose();
    own?.dispose();
    stop();
  };
  return notice;
}
