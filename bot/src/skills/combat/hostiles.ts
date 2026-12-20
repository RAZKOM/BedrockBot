// Entity knowledge for PvE (docs/pve.md): classify `entity_type` into hostile /
// neutral / passive / player / item, and track per-mob state the world model does not keep: health
// (`add_entity.attributes`, `update_attributes`), the creeper fuse (`set_entity_data` flag `ignited`),
// the mob's target (`set_entity_data` `target_eid` = the target's UNIQUE id), hurt and death
// animations (`entity_event`). From the bot's own health drops it keeps a `lastHitBy` guess.
//
// Verified on BDS 1.26.60.6 (docs/dev/pve.md "Packets"): a zombie's health arrives in `update_attributes`
// (`minecraft:health`, current) after every hit; `entity_event hurt_animation` carries data 2 for a
// melee hit and 7 for fire; `target_eid` is set when the mob starts chasing a player.
import type { EntityInfo, Vec3 } from '../../world/types.ts';
import { angleDiff, yawTowards } from '../nav/follower.ts';

export type EntityClass = 'hostile' | 'neutral' | 'passive' | 'player' | 'item' | 'other';

/**
 * Always attacked by guard mode. Bedrock ids without the namespace. Every list of mob ids here and elsewhere is held
 * against the game's own entity ids (the recorded login's available_entity_identifiers) by mob-ids.test.ts: that test
 * found `evoker` and `illusioner` here (Java names; Bedrock's evoker is `evocation_illager`, and the illusioner is not
 * in the game), so an evoker was classed `other` and never fought. The bosses (`wither`, `ender_dragon`) are left out
 * on purpose: guard does not take one on.
 */
export const HOSTILE_TYPES: ReadonlySet<string> = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'zombie_villager_v2',
  'skeleton',
  'stray',
  'bogged',
  'parched',
  'wither_skeleton',
  'creeper',
  'spider',
  'cave_spider',
  'witch',
  'pillager',
  'vindicator',
  'evocation_illager', // the evoker (Bedrock's id)
  'ravager',
  'vex',
  'slime',
  'magma_cube',
  'phantom',
  'blaze',
  'ghast',
  'guardian',
  'elder_guardian',
  'silverfish',
  'endermite',
  'shulker',
  'hoglin',
  'zoglin',
  'piglin_brute',
  'breeze',
  'creaking',
  'warden',
]);

/** Attacked only when they hit (or target) the bot, or by an explicit `!kill <type>`. */
export const NEUTRAL_TYPES: ReadonlySet<string> = new Set([
  'enderman',
  'piglin',
  'zombie_pigman', // Bedrock's id of the zombified piglin (a typed `zombified_piglin` is an alias: ALIASES)
  'wolf',
  'bee',
  'iron_golem',
  'llama',
  'trader_llama',
  'panda',
  'polar_bear',
  'goat',
  'dolphin',
]);

/** Non-living or pick-up entities; never a target. */
export const ITEM_TYPES: ReadonlySet<string> = new Set([
  'item',
  'xp_orb',
  'arrow',
  'thrown_trident',
  'snowball',
  'egg',
  'ender_pearl',
  'fireball',
  'small_fireball',
  'wind_charge_projectile',
  'breeze_wind_charge_projectile',
  'splash_potion',
  'lingering_potion',
  'xp_bottle',
  'fishing_hook',
  'tnt',
  'falling_block',
  'armor_stand',
  'painting',
  'leash_knot',
  'boat',
  'chest_boat',
  'minecart',
  'chest_minecart',
  'hopper_minecart',
  'tnt_minecart',
  'command_block_minecart',
  'ender_crystal',
  'lightning_bolt',
  'area_effect_cloud',
  'evocation_fang',
  'shulker_bullet',
  'wither_skull',
  'wither_skull_dangerous',
  'llama_spit',
  'dragon_fireball',
  'eye_of_ender_signal',
  'fireworks_rocket',
  'agent',
  'npc',
  'tripod_camera',
]);

/**
 * Archers (docs/dev/pve.md "Ranged mobs"): sprint straight in when fighting one; break line of sight
 * below health 10. A drowned counts only while it holds an item (a trident; see `isArcher`).
 *
 * docs/dev/pve.md "One archer list": the one list of archer types. Every rule that asks "is this an
 * archer" by type uses it (pve.ts DUEL_ARCHERS is this set; the shooters of mend-threat.ts and RANGED_TYPES are built
 * from it), and a guard test holds it against the game's own mob list and against copies elsewhere: the parched (the
 * desert's skeleton) was here but missing from pve's list, so no pve rule treated it as an archer.
 */
export const ARCHER_TYPES: ReadonlySet<string> = new Set(['skeleton', 'stray', 'bogged', 'parched', 'pillager']);

/**
 * Mobs that hurt from a distance and are not archers: a witch's potions, a blaze's and a ghast's fire, a breeze's wind
 * charge, a shulker's bullet, an evoker's fangs (`evocation_illager`, Bedrock's id), and the drowned (an archer only with
 * a trident: `isArcher`).
 */
export const SHOOTER_TYPES: ReadonlySet<string> = new Set(['witch', 'blaze', 'ghast', 'breeze', 'shulker', 'evocation_illager', 'drowned']);

/** Mobs that attack from a distance (the bot is hurt while they are far away): the archers and the other shooters. */
export const RANGED_TYPES: ReadonlySet<string> = new Set([...ARCHER_TYPES, ...SHOOTER_TYPES]);

/**
 * Track RF33: the mobs whose own act is a projectile (the server's cause `projectile`): the archers, a blaze's and a
 * ghast's fireball, a breeze's wind charge, a shulker's bullet, a drowned's trident, a witch's thrown potion. Only these
 * are guessed for a projectile's hurt (RC33: `projectile: probably magma_cube`, and a magma cube shoots nothing).
 */
export const PROJECTILE_TYPES: ReadonlySet<string> = new Set([...ARCHER_TYPES, 'blaze', 'ghast', 'breeze', 'shulker', 'drowned', 'witch']);
/** Bedrock's damage cause of a projectile (ActorDamageCause). */
export const PROJECTILE_CAUSE = 3;
/** Track RF35: Bedrock's damage cause of an entity's blast (ActorDamageCause EntityExplosion). */
export const BLAST_CAUSE = 11;
/** Track RF35: the mobs whose blast hurts (a creeper's, a ghast's fireball, a wither's skull): only they are named for one. */
export const BLAST_TYPES: ReadonlySet<string> = new Set(['creeper', 'ghast', 'wither']);

/**
 * docs/dev/pve.md "Targeting": mobs that fly. They are fought only while within reach
 * and never chased (the Realm bot locked onto an unreachable phantom while a creeper walked up).
 */
export const FLYING_TYPES: ReadonlySet<string> = new Set(['phantom', 'ghast', 'vex', 'blaze', 'breeze', 'bee', 'allay', 'parrot', 'bat', 'happy_ghast']);

export function isFlying(type: string): boolean {
  return FLYING_TYPES.has(bareType(type));
}

export function isCreeper(type: string): boolean {
  return bareType(type) === 'creeper';
}

/**
 * An archer: skeleton, stray, bogged, parched, pillager, or a drowned that holds something (BDS sends
 * `mob_equipment` for a drowned's trident; the tracker keeps the network id, not the name, so any
 * held item counts: a drowned with a nautilus shell is treated as an archer too, which only means the
 * bot sprints in).
 */
export function isArcher(e: Pick<EntityInfo, 'type' | 'runtimeId'>, mobs?: { get(rid: bigint): { heldNetworkId?: number | undefined } | undefined }): boolean {
  const t = bareType(e.type);
  if (ARCHER_TYPES.has(t)) return true;
  return t === 'drowned' && (mobs?.get(e.runtimeId)?.heldNetworkId ?? 0) !== 0;
}

/** Common names people type for Bedrock ids (`!kill zombified_piglin`). */
const ALIASES: Readonly<Record<string, string>> = {
  zombified_piglin: 'zombie_pigman',
  zombie_piglin: 'zombie_pigman',
  zombievillager: 'zombie_villager',
};

/** `minecraft:zombie` / `Zombie` / `zombie` -> `zombie`. */
export function bareType(type: string): string {
  const t = type.trim().toLowerCase();
  return t.startsWith('minecraft:') ? t.slice('minecraft:'.length) : t;
}

/** What a typed name means as a Bedrock id (aliases resolved), without the namespace. */
export function normalizeTypeName(name: string): string {
  const t = bareType(name).replace(/\s+/g, '_');
  return ALIASES[t] ?? t;
}

/** True when `entityType` is what a typed name means (`zombie_villager` matches `zombie_villager_v2`). */
export function typeMatches(entityType: string, typed: string): boolean {
  const a = bareType(entityType);
  const b = normalizeTypeName(typed);
  return a === b || a === `${b}_v2` || (b.endsWith('_v2') && a === b.slice(0, -3));
}

export function classify(type: string): EntityClass {
  const t = bareType(type);
  if (t === 'player') return 'player';
  if (HOSTILE_TYPES.has(t)) return 'hostile';
  if (NEUTRAL_TYPES.has(t)) return 'neutral';
  if (ITEM_TYPES.has(t) || t.endsWith('_minecart') || t.endsWith('_boat')) return 'item';
  if (PASSIVE_TYPES.has(t)) return 'passive';
  return 'other';
}

export const PASSIVE_TYPES: ReadonlySet<string> = new Set([
  'pig',
  'cow',
  'sheep',
  'chicken',
  'rabbit',
  'horse',
  'donkey',
  'mule',
  'skeleton_horse',
  'zombie_horse',
  'cat',
  'ocelot',
  'parrot',
  'fox',
  'villager',
  'villager_v2',
  'wandering_trader',
  'mooshroom',
  'squid',
  'glow_squid',
  'cod',
  'salmon',
  'tropicalfish',
  'pufferfish',
  'turtle',
  'bat',
  'snow_golem',
  'strider',
  'axolotl',
  'frog',
  'tadpole',
  'allay',
  'camel',
  'sniffer',
  'armadillo',
  'happy_ghast',
  'copper_golem',
  'nautilus',
]);

/**
 * Decision 0162: the village's people and their guards, never hit: no fight, no reflex, no `!kill`, even when one hits
 * the bot (an iron golem defends its village; the bot walks off instead).
 */
export const PROTECTED_TYPES: ReadonlySet<string> = new Set(['villager', 'villager_v2', 'wandering_trader', 'iron_golem']);

/** A villager, a wandering trader or an iron golem (by type or a typed name: `villagers` matches `villager_v2`). */
export function isProtected(type: string): boolean {
  const t = normalizeTypeName(type);
  return PROTECTED_TYPES.has(t) || PROTECTED_TYPES.has(t.replace(/s$/, ''));
}

/** A player entity (by type or because it carries a username). Never a target, under any command. */
export function isPlayerEntity(e: Pick<EntityInfo, 'type' | 'username'>): boolean {
  return classify(e.type) === 'player' || e.username !== undefined;
}

/** Feet position of a tracked entity: players are sent at eye height (feet + 1.62), mobs at the feet. */
export function entityFeet(e: Pick<EntityInfo, 'type' | 'pos' | 'username'>): Vec3 {
  return isPlayerEntity(e) ? { x: e.pos.x, y: e.pos.y - 1.62, z: e.pos.z } : { ...e.pos };
}

/** Approximate collision box (width, height) by type; vanilla values, default 0.6 x 1.8. */
export function entitySize(type: string): { w: number; h: number } {
  switch (bareType(type)) {
    case 'zombie':
    case 'husk':
    case 'drowned':
    case 'zombie_villager':
    case 'zombie_villager_v2':
    case 'zombie_pigman':
    case 'piglin':
    case 'piglin_brute':
      return { w: 0.6, h: 1.9 };
    case 'skeleton':
    case 'stray':
    case 'bogged':
    case 'parched':
      return { w: 0.6, h: 1.99 };
    case 'wither_skeleton':
      return { w: 0.72, h: 2.5 };
    case 'creeper':
      return { w: 0.6, h: 1.7 };
    case 'spider':
      return { w: 1.4, h: 0.9 };
    case 'cave_spider':
      return { w: 0.7, h: 0.5 };
    case 'enderman':
      return { w: 0.6, h: 2.9 };
    case 'witch':
    case 'pillager':
    case 'vindicator':
    case 'evocation_illager':
      return { w: 0.6, h: 1.95 };
    case 'slime':
    case 'magma_cube':
      return { w: 1.0, h: 1.0 };
    case 'phantom':
      return { w: 0.9, h: 0.5 };
    case 'pig':
      return { w: 0.9, h: 0.9 };
    case 'cow':
    case 'mooshroom':
      return { w: 0.9, h: 1.3 };
    case 'sheep':
      return { w: 0.9, h: 1.3 };
    case 'chicken':
      return { w: 0.6, h: 0.8 };
    case 'iron_golem':
      return { w: 1.4, h: 2.9 };
    case 'silverfish':
    case 'endermite':
      return { w: 0.4, h: 0.3 };
    default:
      return { w: 0.6, h: 1.8 };
  }
}

/** Point the bot aims at: the middle of the upper half of the target's box. */
export function aimPoint(e: Pick<EntityInfo, 'type' | 'pos' | 'username'>): Vec3 {
  const f = entityFeet(e);
  return { x: f.x, y: f.y + entitySize(e.type).h * 0.7, z: f.z };
}

/** Distance from `eye` to the nearest point of the entity's box (vanilla reach is measured like this). */
export function reachDistance(eye: Vec3, e: Pick<EntityInfo, 'type' | 'pos' | 'username'>): number {
  const f = entityFeet(e);
  const { w, h } = entitySize(e.type);
  const half = w / 2;
  const cx = clamp(eye.x, f.x - half, f.x + half);
  const cy = clamp(eye.y, f.y, f.y + h);
  const cz = clamp(eye.z, f.z - half, f.z + half);
  return Math.hypot(eye.x - cx, eye.y - cy, eye.z - cz);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---- per-mob state from packets --------------------------------------------------------------

export interface MobState {
  runtimeId: bigint;
  health: number | undefined;
  maxHealth: number | undefined;
  /** Creeper fuse lit (`ignited` actor flag). */
  ignited: boolean;
  /** now() when the fuse was last seen to light (cleared when it goes out). */
  litAt?: number | undefined;
  /** Unique id of the entity this mob targets (`target_eid`); 0 / undefined = none. */
  targetUid: bigint | undefined;
  /** Monotonic ms (now()) of the last hurt animation, and its data (2 = melee hit, 7 = fire). */
  lastHurtAt: number | undefined;
  lastHurtData: number | undefined;
  hurts: number;
  /** death_animation seen, or health 0. */
  dead: boolean;
  /** network id of the item in the mob's main hand (`mob_equipment`), 0 = empty / unknown. */
  heldNetworkId?: number;
  /** now() of the mob's last `arm_swing` entity_event (a melee attack). */
  lastSwingAt?: number;
  /** the `baby` actor flag (a baby zombie: small and fast). */
  baby?: boolean;
}

export interface HitGuess {
  runtimeId: bigint;
  type: string;
  /** now() of the health drop. */
  at: number;
  /**
   * How it was picked: it swung its arm at the moment of the hit (BDS sends the attacker's
   * `entity_event arm_swing` in the same batch as our hurt), the mob targets us, faces us within 4
   * blocks, or is a ranged mob in range.
   */
  why: 'swing' | 'target' | 'facing' | 'ranged' | 'nearest';
  damage: number;
}

/** What the tracker subscribes to (`Connection` satisfies it). */
export interface MobPacketSource {
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void;
}

export interface MobTrackerOptions {
  /** The tracked entities (World.entities). */
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  /** Own runtime id (World.self.runtimeId). */
  selfRuntimeId: () => bigint;
  /** Own feet position, for the attacker guess. */
  selfPos: () => Vec3 | undefined;
  /** the bot's eyes are in a water cell (skills/survival/surface.ts headInWater); drowning attribution. */
  headInWater?: () => boolean;
  /** a drop of 1 while the bot is poisoned is the poison (cause `poison`, no attacker guess). Default off. */
  poisonCause?: () => boolean;
  /**
   * Track FR7 (W11): what the body was doing, for a drop no mob is guessed for (bodyHitNote: a fall, a glide, lava);
   * undefined when nothing is known. It goes to the onHit listeners as `note`.
   */
  bodyCause?: () => string | undefined;
  now?: () => number;
}

/** why a health drop came without a mob guess. `poison`, a tick of the bot's own poison (MobTrackerOptions.poisonCause). */
export type HitCause = 'drowning' | 'poison';

/**
 * An own health drop: the mob guessed (none when the server's cause is no mob's), the damage, a cause the tracker found
 * itself, a note when no mob is guessed (the server's cause, else what the body was doing), the server's cause in words.
 */
export type HitListener = (h: HitGuess | undefined, damage: number, cause?: HitCause, note?: string, server?: string) => void;

/**
 * Track FR7 (W11): the cause of a health drop no mob is guessed for, from what the body was doing: `a fall of 4.2
 * blocks` (landed within a second), `gliding: flying into a block` (in the air on the elytra with no mob in reach: the
 * glide's own damage), `in lava`; else `no mob in reach, the cause not seen`. The Realm's takeoff of round 11 said
 * `took 0.5 damage` and nothing more.
 */
export function bodyHitNote(o: { fall?: number | undefined; gliding?: boolean; inLava?: boolean }): string {
  if (o.inLava) return 'in lava';
  if (o.fall !== undefined) return `a fall of ${o.fall.toFixed(1)} blocks`;
  if (o.gliding) return 'gliding: flying into a block';
  return 'no mob in reach, the cause not seen';
}

/** Track RF14 (W5): a hurt event of the bot's own names the cause of a health drop this soon after it (ms). */
export const SELF_HURT_MS = 1000;
/** Bedrock's damage cause of drowning (ActorDamageCause Drowning). */
const DROWNING_CAUSE = 9;
/** Track RF16 (F6): Bedrock's damage cause of a poison tick (ActorDamageCause Magic, as a harming potion). */
const MAGIC_CAUSE = 14;

/** Track RF14 (W5): Bedrock's damage causes (ActorDamageCause) in a word or two. */
const DAMAGE_CAUSES: Readonly<Record<number, string>> = {
  1: 'contact',
  2: 'attack',
  3: 'projectile',
  4: 'suffocation',
  5: 'fall',
  6: 'fire',
  7: 'burning',
  8: 'lava',
  9: 'drowning',
  10: 'explosion',
  11: 'explosion',
  12: 'void',
  14: 'magic',
  15: 'wither',
  16: 'starving',
  17: 'anvil',
  18: 'thorns',
  19: 'falling block',
  20: 'piston',
  21: 'flying into a wall',
  22: 'magma',
  23: 'fireworks',
  24: 'lightning',
  27: 'freezing',
  28: 'stalactite',
  29: 'stalagmite',
  30: 'ram',
  31: 'sonic boom',
  32: 'campfire',
  33: 'soul campfire',
  34: 'mace',
};

/**
 * Track RF14 (W5): a damage cause (the data of `entity_event hurt_animation`: 2 a mob's melee hit and 7 burning are seen
 * on mobs, docs/dev/pve.md) in words for the logs; an unknown one by its number.
 */
export function damageCauseWords(cause: number): string {
  return DAMAGE_CAUSES[cause] ?? `cause ${cause}`;
}

/**
 * Track RF15 (F3): the damage causes a mob's own act makes (a hit, an arrow or a fireball, a witch's harming potion or an
 * evoker's fangs, a creeper's blast, a warden's boom, a goat's ram, a guardian's thorns): only a hurt with one of these
 * (or with no cause from the server) is blamed on a mob; a fall, suffocation, fire or lava never is.
 */
export const MOB_DAMAGE_CAUSES: ReadonlySet<number> = new Set([2, 3, 11, 14, 18, 30, 31]);

/** Bedrock's effect id of Poison (mob_effect effect_id). */
export const POISON_EFFECT = 19;
/** ticks between two poison damages at level I (amplifier 0); II every 12 (Minecraft's 25 >> amplifier). */
export const POISON_TICKS = 25;

/** the poison on the bot (mob_effect): its level (amplifier) and when it ends (now() ms). */
export interface SelfPoison {
  amplifier: number;
  until: number;
}

/** the damage a poison still does: one every 25 >> amplifier ticks until it ends; it stops at 1 health. */
export function poisonLeft(p: SelfPoison | undefined, now: number, health: number): number {
  if (!p || now >= p.until) return 0;
  const every = Math.max(1, POISON_TICKS >> Math.max(0, p.amplifier));
  return Math.max(0, Math.min(health - 1, Math.floor((p.until - now) / 50 / every)));
}

interface AttrLike {
  name: string;
  current?: number;
  value?: number;
  max?: number;
}

interface MetaLike {
  key: string;
  value: unknown;
}

const toBig = (v: unknown): bigint => (typeof v === 'bigint' ? v : BigInt(v as number | string));

/**
 * Per-mob state the world model does not keep, plus the bot's own damage and a `lastHitBy` guess:
 * when the bot's health drops, the attacker is (0) a mob within 5 blocks that swung its arm in the
 * last 250 ms (verified on BDS 1.26.60.6: the attacker's `entity_event arm_swing` arrives
 * with the hurt; the most recent swing wins), else (1) the nearest mob within 6 blocks whose
 * `target_eid` is the bot, else (2) the nearest hostile within 4 blocks facing the bot (yaw within
 * 60 degrees), else (3) the nearest ranged hostile within 20 blocks, else (4) the nearest hostile
 * within 4 blocks.
 */
export class MobTracker {
  readonly mobs = new Map<bigint, MobState>();
  /** The bot's own unique id (start_game.entity_id); mobs name it in `target_eid`. */
  selfUniqueId: bigint | undefined;
  /** Own health from set_health / update_attributes. */
  selfHealth: number | undefined;
  /** own air supply (set_entity_data `air`, 0..300 ticks), undefined until the server sends it. */
  selfAir: number | undefined;
  /** the poison on the bot (mob_effect for its own runtime id), undefined with none. */
  selfPoison: SelfPoison | undefined;
  lastHitBy: HitGuess | undefined;
  /** per mob, now() of the last own health drop attributed to it (the guess). */
  readonly hitAt = new Map<bigint, number>();
  /** now() of the last own health drop. */
  lastDamageAt: number | undefined;
  /** Track RF14 (W5): the bot's own last `hurt_animation` (its data: the damage cause), not taken yet. */
  private selfHurt: { at: number; cause: number } | undefined;
  private readonly o: MobTrackerOptions;
  private readonly now: () => number;
  private readonly unsubs: (() => void)[] = [];
  private readonly hitFns = new Set<HitListener>();
  /** Track RF63: listeners of an entity's death_animation (any entity but the bot: a pen animal's death is logged). */
  private readonly deathFns = new Set<(rid: bigint, st: MobState) => void>();

  constructor(source: MobPacketSource, opts: MobTrackerOptions) {
    this.o = opts;
    this.now = opts.now ?? (() => performance.now());
    this.unsubs.push(
      source.on('start_game', (p) => {
        this.mobs.clear();
        if (p.entity_id !== undefined) this.selfUniqueId = toBig(p.entity_id);
      }),
      source.on('add_entity', (p) => {
        const rid = toBig(p.runtime_id);
        const st = this.fresh(rid);
        for (const a of (p.attributes ?? []) as AttrLike[]) this.attr(st, a);
        this.meta(st, (p.metadata ?? []) as MetaLike[]);
      }),
      source.on('update_attributes', (p) => {
        const rid = toBig(p.runtime_entity_id);
        if (rid === this.o.selfRuntimeId()) {
          for (const a of (p.attributes ?? []) as AttrLike[]) if (a.name === 'minecraft:health') this.ownHealth(a.current ?? a.value);
          return;
        }
        const st = this.state(rid);
        for (const a of (p.attributes ?? []) as AttrLike[]) this.attr(st, a);
      }),
      source.on('set_health', (p) => {
        this.ownHealth(p.health as number | undefined);
      }),
      source.on('set_entity_data', (p) => {
        const rid = toBig(p.runtime_entity_id);
        if (rid === this.o.selfRuntimeId()) {
          for (const m of (p.metadata ?? []) as MetaLike[]) if (m.key === 'air' && typeof m.value === 'number') this.selfAir = m.value;
          return;
        }
        this.meta(this.state(rid), (p.metadata ?? []) as MetaLike[]);
      }),
      source.on('entity_event', (p) => {
        const rid = toBig(p.runtime_entity_id);
        if (rid === this.o.selfRuntimeId()) {
          // (Track RF14, W5: the server's own cause of the bot's hurt, for the movement log's health line)
          if (p.event_id === 'hurt_animation' && typeof p.data === 'number') this.selfHurt = { at: this.now(), cause: p.data };
          return;
        }
        const st = this.state(rid);
        if (p.event_id === 'hurt_animation') {
          st.lastHurtAt = this.now();
          st.lastHurtData = typeof p.data === 'number' ? p.data : undefined;
          st.hurts++;
        } else if (p.event_id === 'death_animation') {
          const first = !st.dead;
          st.dead = true;
          // (Track RF63: a death the listeners hear of once, with the mob's last hurt)
          if (first) for (const fn of [...this.deathFns]) fn(rid, st);
        } else if (p.event_id === 'arm_swing') {
          st.lastSwingAt = this.now(); // the attacker of the hit that comes with it
        }
      }),
      source.on('mob_equipment', (p) => {
        // a drowned's trident (isArcher); the main hand only (not the offhand window)
        const rid = toBig(p.runtime_entity_id);
        if (rid === this.o.selfRuntimeId() || p.window_id === 'offhand' || p.window_id === 119) return;
        this.state(rid).heldNetworkId = (p.item as { network_id?: number } | undefined)?.network_id ?? 0;
      }),
      source.on('remove_entity', () => {
        this.prune();
      }),
      // the bot's own poison (a witch's potion: 1 every 25 ticks for up to 45 s, never below 1 health)
      source.on('mob_effect', (p) => {
        if (p.runtime_entity_id === undefined || toBig(p.runtime_entity_id) !== this.o.selfRuntimeId() || p.effect_id !== POISON_EFFECT) return;
        if (p.event_id === 'remove' || p.event_id === 3) this.selfPoison = undefined;
        else this.selfPoison = { amplifier: typeof p.amplifier === 'number' ? p.amplifier : 0, until: this.now() + (typeof p.duration === 'number' ? p.duration : 0) * 50 };
      }),
      source.on('respawn', (p) => {
        if (p.state === 1) {
          this.selfHealth = undefined;
          this.selfAir = undefined;
          this.selfPoison = undefined;
        }
      }),
    );
  }

  dispose(): void {
    for (const u of this.unsubs.splice(0)) u();
  }

  /**
   * Track RF14 (W5): the cause the server gave with the bot's last hurt (`entity_event hurt_animation` for its own
   * runtime id, data: the damage cause) when it came within `ms`, in words (damageCauseWords); taken once.
   */
  takeSelfHurt(ms = SELF_HURT_MS): string | undefined {
    const h = this.selfHurt;
    this.selfHurt = undefined;
    return h && this.now() - h.at <= ms ? damageCauseWords(h.cause) : undefined;
  }

  /**
   * Called with the guess (or undefined) on every own health drop; `server` is the server's own cause of it in words
   * (damageCauseWords) when its hurt event came first, as it does in the same batch.
   */
  onHit(fn: HitListener): () => void {
    this.hitFns.add(fn);
    return () => {
      this.hitFns.delete(fn);
    };
  }

  /** Track RF63: called once when an entity (not the bot) shows its death animation, with its state (the last hurt). */
  onDeath(fn: (rid: bigint, st: MobState) => void): () => void {
    this.deathFns.add(fn);
    return () => {
      this.deathFns.delete(fn);
    };
  }

  get(rid: bigint): MobState | undefined {
    return this.mobs.get(rid);
  }

  /** The mob targets the bot (`target_eid` = our unique id). */
  targetsUs(rid: bigint): boolean {
    const t = this.mobs.get(rid)?.targetUid;
    return t !== undefined && this.selfUniqueId !== undefined && t === this.selfUniqueId;
  }

  /** the mob hit us (by the guess) within the last `ms`. */
  hitUsWithin(rid: bigint, ms: number): boolean {
    const at = this.hitAt.get(rid);
    return at !== undefined && this.now() - at < ms;
  }

  /** the mob showed a hurt animation within `ms` (it is in its hurt time: the server takes no other hit). */
  inHurtTime(rid: bigint, ms = 450): boolean {
    const at = this.mobs.get(rid)?.lastHurtAt;
    return at !== undefined && this.now() - at < ms;
  }

  /** ticks since a creeper's fuse lit (0 while unlit or unknown). */
  ticksLit(rid: bigint): number {
    const st = this.mobs.get(rid);
    return st?.ignited && st.litAt !== undefined ? Math.max(0, (this.now() - st.litAt) / 50) : 0;
  }

  /** Forget mobs no longer tracked by the world model. */
  prune(): void {
    const ents = this.o.entities();
    for (const rid of [...this.mobs.keys()]) if (!ents.has(rid)) this.mobs.delete(rid);
    for (const rid of [...this.hitAt.keys()]) if (!ents.has(rid)) this.hitAt.delete(rid);
  }

  /**
   * Who probably hit the bot just now (see the class comment); undefined when no candidate.
   * Exposed for unit tests; `onHit` listeners get it on every own health drop.
   */
  guessAttacker(damage = 0, cause?: number): HitGuess | undefined {
    const me = this.o.selfPos();
    if (!me) return undefined;
    const at = this.now();
    let best: { e: EntityInfo; d: number; why: HitGuess['why']; rank: number } | undefined;
    for (const e of this.o.entities().values()) {
      const cls = classify(e.type);
      if (cls === 'player' || cls === 'item' || cls === 'passive') continue;
      // (Track RF33: the server said projectile: only a mob that shoots one)
      if (cause === PROJECTILE_CAUSE && !PROJECTILE_TYPES.has(bareType(e.type))) continue;
      // (Track RF35: a blast: only a mob that blows up or shoots one; the creeper itself is gone with it, so often none:
      // Realm check 35 logged a creeper's blast as `explosion: probably skeleton, ranged`)
      if (cause === BLAST_CAUSE && !BLAST_TYPES.has(bareType(e.type))) continue;
      const f = entityFeet(e);
      const d = Math.hypot(f.x - me.x, f.y - me.y, f.z - me.z);
      let why: HitGuess['why'] | undefined;
      let rank = 9;
      const swing = this.mobs.get(e.runtimeId)?.lastSwingAt;
      if (d <= 5 && swing !== undefined && at - swing <= 250) {
        why = 'swing';
        rank = -1;
        // the most recent swing first (two mobs swinging: the later one came with this hit)
        if (!best || best.rank > -1 || swing > (this.mobs.get(best.e.runtimeId)?.lastSwingAt ?? -Infinity)) best = { e, d, why, rank };
        continue;
      } else if (d <= 6 && this.targetsUs(e.runtimeId)) {
        why = 'target';
        rank = 0;
      } else if (cls === 'hostile' && d <= 4 && facing(e, me)) {
        why = 'facing';
        rank = 1;
      } else if (cls === 'hostile' && d <= 20 && RANGED_TYPES.has(bareType(e.type))) {
        why = 'ranged';
        rank = 2;
      } else if (cls === 'hostile' && d <= 4) {
        why = 'nearest';
        rank = 3;
      }
      if (!why) continue;
      if (!best || rank < best.rank || (rank === best.rank && d < best.d)) best = { e, d, why, rank };
    }
    return best ? { runtimeId: best.e.runtimeId, type: best.e.type, at, why: best.why, damage } : undefined;
  }

  private ownHealth(h: number | undefined): void {
    if (h === undefined || !Number.isFinite(h)) return;
    const prev = this.selfHealth;
    this.selfHealth = h;
    if (prev !== undefined && h < prev && h > 0) {
      const damage = prev - h;
      this.lastDamageAt = this.now();
      // (Track RF15, F3: the server's own cause, its hurt event coming just before the health in the same batch, is
      // looked at, not taken: the movement log's health line takes it. A fall, suffocation or fire is no mob's: a fall
      // beside a skeleton was `probably skeleton, ranged`, a suffocation in a floor `probably drowned, ranged`.)
      const server = this.selfHurt && this.now() - this.selfHurt.at <= SELF_HURT_MS ? this.selfHurt.cause : undefined;
      const raw = server === undefined || MOB_DAMAGE_CAUSES.has(server) ? this.guessAttacker(damage, server) : undefined;
      // a drop of 1 (at most the level's tick) while poisoned is the poison, not the mob the guess would blame
      const poisoned = this.o.poisonCause?.() === true && this.selfPoison !== undefined && this.now() < this.selfPoison.until + 1000 && damage <= 1 + 1e-6
        // (Track RF16, F6: the server's cause first: poison's own ticks come as `magic`; a fall under poison was `(poison)`)
        && (server === undefined || server === MAGIC_CAUSE);
      const drowned = server === undefined ? this.drowning(raw) : server === DROWNING_CAUSE;
      const cause = drowned ? 'drowning' : poisoned ? 'poison' : undefined;
      const guess = cause ? undefined : raw;
      if (guess) {
        this.lastHitBy = guess;
        this.hitAt.set(guess.runtimeId, guess.at);
      }
      // (Track FR7, W11: no mob guessed: what the body was doing; RF15: or the server's cause, a fall with its height)
      const body = !guess && !cause ? this.o.bodyCause?.() : undefined;
      const words = server === undefined ? undefined : damageCauseWords(server);
      const note = !guess && !cause ? (words === undefined ? body : words === 'fall' && body?.startsWith('a fall') ? body : words) : undefined;
      for (const fn of [...this.hitFns]) fn(guess, damage, cause, note, words);
    }
  }

  /**
   * a health drop with the head under water is drowning when the air is out (the server's
   * `air` at 20 or below: it sends the value in steps), or, without an air value, unless a mob swung
   * at the bot with the hit (a drowned under water).
   */
  drowning(guess: HitGuess | undefined): boolean {
    if (!(this.o.headInWater?.() ?? false)) return false;
    if (this.selfAir !== undefined) return this.selfAir <= 20;
    return guess?.why !== 'swing';
  }

  private fresh(rid: bigint): MobState {
    const st: MobState = { runtimeId: rid, health: undefined, maxHealth: undefined, ignited: false, targetUid: undefined, lastHurtAt: undefined, lastHurtData: undefined, hurts: 0, dead: false };
    this.mobs.set(rid, st);
    return st;
  }

  private state(rid: bigint): MobState {
    return this.mobs.get(rid) ?? this.fresh(rid);
  }

  private attr(st: MobState, a: AttrLike): void {
    if (a.name !== 'minecraft:health') return;
    const v = a.current ?? a.value;
    if (typeof v === 'number') {
      st.health = v;
      if (v <= 0) st.dead = true;
    }
    if (typeof a.max === 'number') st.maxHealth = a.max;
  }

  private meta(st: MobState, list: MetaLike[]): void {
    for (const m of list) {
      if (m.key === 'flags' && m.value && typeof m.value === 'object') {
        const lit = (m.value as { ignited?: boolean }).ignited === true;
        if (lit && !st.ignited) st.litAt = this.now(); // how long the fuse has burned (pve.ts creeperBackOff)
        if (!lit) st.litAt = undefined;
        st.ignited = lit;
        st.baby = (m.value as { baby?: boolean }).baby === true;
      } else if (m.key === 'target_eid') {
        const t = toBig(m.value);
        st.targetUid = t === 0n || t === -1n ? undefined : t;
      }
    }
  }
}

/** The entity looks at `p` within 60 degrees (head yaw if sent, else body yaw). */
export function facing(e: Pick<EntityInfo, 'pos' | 'yaw' | 'headYaw'>, p: Vec3, maxDeg = 60): boolean {
  const dx = p.x - e.pos.x;
  const dz = p.z - e.pos.z;
  if (Math.hypot(dx, dz) < 0.3) return true;
  const want = yawTowards(dx, dz);
  return Math.abs(angleDiff(e.headYaw, want)) <= maxDeg || Math.abs(angleDiff(e.yaw, want)) <= maxDeg;
}
