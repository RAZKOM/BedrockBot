// World-model types. Pure types, no runtime code.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Axis-aligned box in block-local coordinates, minecraft-data order: [minX, minY, minZ, maxX, maxY, maxZ]. */
export type Box = readonly [number, number, number, number, number, number];

export interface BlockInfo {
  /** Block name without namespace, minecraft-data style (`oak_log`). `unknown` for unresolved runtime ids. */
  name: string;
  /** Index into the registry's blockStates (minecraft-data state id). -1 when unknown. */
  stateId: number;
  /** Block states as plain values (`{ pillar_axis: 'y' }`); bytes stay numbers (0/1). */
  states: Readonly<Record<string, unknown>>;
  /** Mining hardness; -1 = unbreakable (bedrock), as minecraft-data reports it. */
  hardness: number;
  /** True when the block has at least one collision box. */
  solid: boolean;
  /** Collision boxes for this state (empty for air, flowers, water). */
  boxes: readonly Box[];
}

export interface EntityInfo {
  runtimeId: bigint;
  /** Unique (persistent) id; `remove_entity` refers to entities by this id. */
  uniqueId: bigint;
  /** `minecraft:player`, `minecraft:item`, `minecraft:cow`, ... */
  type: string;
  /** Player name for players. */
  username?: string;
  /** Item stack for item actors (`minecraft:item`). */
  item?: ItemStack;
  /** Position as the server sends it. For players this is the eye position (feet + 1.62). */
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  headYaw: number;
  onGround: boolean;
  /** Wall-clock ms of the last update (performance.now()). */
  updatedAt: number;
}

export interface ItemStack {
  /** Item name without namespace (`oak_log`); `unknown:<id>` if the registry does not know it. */
  name: string;
  /** Network (runtime) item id from `item_registry`. */
  networkId: number;
  count: number;
  metadata: number;
  stackId?: number;
  blockRuntimeId?: number;
  /** durability used up (the item NBT's `Damage`), when the item has one. */
  damage?: number;
  /** a firework rocket's flight duration (the item NBT's `Fireworks.Flight`: 1 to 3 for a crafted one), when it has one: its burn is ten ticks longer a step (skills/fly/burn.ts). */
  flight?: number;
  /** enchantments (the item NBT's `ench`: Bedrock ids, protection 0, feather falling 2), when it has any. */
  enchants?: { id: number; lvl: number }[];
  /** the anvil's prior-work tag (the item NBT's `RepairCost`), when it has one over 0 (skills/items/anvil.ts). */
  repairCost?: number;
  /** the name given at an anvil (the item NBT's `display.Name`), when it has one. */
  customName?: string;
}

export interface ContainerView {
  /** Numeric window id (0 inventory, 119 offhand, 120 armor, 124 ui, 1..99 open containers). */
  id: number;
  slots: readonly (ItemStack | null)[];
}

export interface SelfState {
  /** Feet position (eye - 1.62), as last reported by the server. */
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  yaw: number;
  pitch: number;
  health: number;
  /** the server sent the health (set_health / the health attribute); false = the default 20 is a guess. */
  healthKnown?: boolean;
  /** absorption hearts (the `minecraft:absorption` attribute), 0 without. */
  absorption?: number;
  food: number;
  /** the experience level (the `minecraft:player.level` attribute), undefined until the server sent it. */
  level?: number;
  /** the progress into the next level, 0 to 1 (the `minecraft:player.experience` attribute). */
  xpProgress?: number;
  gameMode: string;
  runtimeId: bigint;
  dimension: number;
  /**
   * Track MP2: the server moved the body this many times (its own move_player, a respawn, a dimension change): a
   * teleport, never a walk. The map's trail breaks there (health/map/data.ts).
   */
  moves?: number;
}

export interface Correction {
  /** Feet position. */
  pos: Vec3;
  delta: Vec3;
  onGround: boolean;
  tick: bigint;
}

export interface FindOptions {
  origin: Vec3;
  /** Max Euclidean distance from origin (blocks). */
  radius: number;
  /** Stop after this many matches (closest first). */
  max: number;
  /**
   * Restrict the search to an indexed block class (fast path through the per-section index).
   * Without it every non-air block in range is visited.
   */
  class?: BlockClass;
}

/** Block classes with a per-section position index. */
export type BlockClass = 'log' | 'leaves' | 'chest';

/**
 * Minimal packet source the world model needs. `Connection` satisfies it; tests use a replay driver.
 * Handlers receive decoded packets exactly as bedrock-protocol produces them.
 */
export interface PacketSource {
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void;
  queue(name: string, params: Record<string, unknown>): void;
  onTick?(fn: (tick: bigint) => void): () => void;
  /** packets that could not be parsed (Connection.onReadError). */
  onReadError?(fn: (f: { id?: number | undefined; name?: string | undefined }) => void): () => void;
  /** Track RF48: what the hand last did this session: a block (a click on one, a break) or a click into the air (Connection.lastClick). */
  lastClick?(): HandClick | undefined;
}

/** Track RF48: the hand's last use: on a block (an item_use `click_block`, a block action) or into the air (`click_air`). */
export type HandClick = 'block' | 'air';

export interface WorldView {
  blockAt(p: Vec3): BlockInfo | undefined;
  isLoaded(cx: number, cz: number): boolean;
  find(pred: (b: BlockInfo, p: Vec3) => boolean, opts: FindOptions): Vec3[];
  readonly entities: ReadonlyMap<bigint, EntityInfo>;
  readonly self: SelfState;
  readonly inventory: {
    readonly slots: readonly (ItemStack | null)[];
    readonly selected: number;
    window(id: number): ContainerView | undefined;
  };
  onBlockUpdate(fn: (p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => void): () => void;
  onCorrection(fn: (c: Correction) => void): () => void;
}
