// Track FD2, docs/food.md "Shearing", docs/dev/food.md "Shearing and eggs": wool from sheep without hurting one.
// Pure rules plus the Shearer skill:
//
//   sheepMeta     a sheep's colour (the actor data's `color`: 0 white ... 15 black, the dye order) and its `sheared` flag,
//                 from add_entity / set_entity_data; SheepTracker keeps them by runtime id
//   shearTargets  the sheep to shear: adults (a lamb has no wool to give: the game refuses it), not sheared, of the colour
//                 asked (any by default), within the radius of the bot or penned within SHEAR_HOME_R of home, not in water
//                 or lava, nearest first
//   bestShears    the shears to use: over `toolWearLimit` uses left (the survival kit's rule, the Mending reserve too),
//                 Unbreaking or Mending first, then the least worn
//   Shearer       one sheep after the other: walk next to it (the normal walk, closeDoors: a pen's gate is closed behind,
//                 the pen left after with its gates closed), the shears in the hand, look at it, the right click on the
//                 mob (breed.ts feedTransaction: `item_use_on_entity` / `interact`, never an attack), the sheared flag
//                 within SHEAR_WAIT ticks, then the wool picked up round it (collect with closeDoors). The game's own rule
//                 (the sheep's `minecraft:interact`: shears in the hand, not a baby, still woolly; 1 to 3 wool of its colour,
//                 the shears one use) decides; a sheep that refuses is left alone SHEAR_IGNORE_MS.
//                 A hostile within SHEAR_THREAT that can reach the bot or shoot it ends the pass (`hostile`).
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { bareType, entityFeet, entitySize, isPlayerEntity } from '../combat/hostiles.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import { ENCH_MENDING, enchantLevel, ENCH_UNBREAKING } from '../survival/tools.ts';
import { feedTransaction, PullUndo, type BreedHotbar, type BreedLoop, type BreedMover, type BreedPuller } from './breed.ts';
import { wetCell } from './milk.ts';
import { GateMisses, GatePast, insidePen, inPenOrRim, walkSkips, leaveLine, type Pen, type ThreatHold } from './pen.ts';
import type { GotoOptions, SkillResult } from '../types.ts';

export const SHEARS = 'shears';
export const SHEEP = 'sheep';
/** Iron ingots a pair of shears takes (a 2 x 2 recipe: no table). */
export const SHEARS_IRON = 2;
/** `!shear` looks this far round the bot by default (blocks, horizontal), and at most SHEAR_RADIUS_MAX. */
export const SHEAR_RADIUS = 16;
export const SHEAR_RADIUS_MAX = 48;
/** ... and at most this many blocks above or below it. */
export const SHEAR_DY = 4;
/** Sheep penned within this of home count too (the pen at home). */
export const SHEAR_HOME_R = 24;
/** `!shear n`: at most this many sheep. */
export const SHEAR_MAX_N = 64;
/** Eye to the mob's aim point for the click (the milker's). */
export const SHEAR_REACH = 3;
/** Ticks the sheared flag is waited for after the click (the milker's bucket came in 2 to 3). */
export const SHEAR_WAIT = 20;
/** A sheep that refused (or could not be reached) is left alone this long (ms). */
export const SHEAR_IGNORE_MS = 30_000;
/** A hostile this near that can reach the bot or shoot it ends the pass (tasks/mend-threat.ts choreThreat). */
export const SHEAR_THREAT = 16;
/** The wool round a sheared sheep is picked up within this (blocks) and this many ticks. */
export const WOOL_PICKUP_R = 4;
export const WOOL_PICKUP_TICKS = 100;
/** Shears' uses when new (Bedrock 238). */
export const SHEARS_USES = 238;

/** The 16 colours in the game's order (the actor data's `color`, the dye's index). */
export const WOOL_COLOURS: readonly string[] = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** The colour of an actor data `color` value (0 white ... 15 black); white for an unknown one. */
export function colourName(index: number | undefined): string {
  return WOOL_COLOURS[index ?? 0] ?? 'white';
}

/** A typed colour (`red`, `silver`, `light_grey`, `lightgray`) or undefined. */
export function parseColour(word: string): string | undefined {
  const w = word.toLowerCase().replace(/^minecraft:/, '').replace(/_wool$/, '').replace(/grey/g, 'gray');
  if (w === 'silver' || w === 'lightgray') return 'light_gray';
  if (w === 'lightblue') return 'light_blue';
  return WOOL_COLOURS.includes(w) ? w : undefined;
}

/** `red_wool` -> `red`; undefined for anything that is not a coloured wool (`minecraft:wool`, the bed recipe's tag: white). */
export function woolColour(item: string): string | undefined {
  const n = bare(item);
  if (n === 'wool') return 'white';
  if (!n.endsWith('_wool')) return undefined;
  const c = n.slice(0, -5);
  return WOOL_COLOURS.includes(c) ? c : undefined;
}

/** Wool carried by colour (slots 0..35). */
export function woolCounts(slots: readonly ({ name: string; count: number } | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    const c = s && s.count > 0 ? woolColour(s.name) : undefined;
    if (c && s && bare(s.name) !== 'wool') out[c] = (out[c] ?? 0) + s.count;
  }
  return out;
}

/** `4 white, 3 red` (most first); `none`. */
export function colourLine(by: Readonly<Record<string, number>>): string {
  const parts = Object.entries(by)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || WOOL_COLOURS.indexOf(a[0]) - WOOL_COLOURS.indexOf(b[0]))
    .map(([c, n]) => `${n} ${c.replace(/_/g, ' ')}`);
  return parts.length ? parts.join(', ') : 'none';
}

// ---- the sheep's colour and wool ---------------------------------------------------------------------------------

interface MetaLike {
  key: string;
  value: unknown;
}

/** A sheep's `color` (0..15) and `sheared` flag from a metadata list; each undefined when the list does not have it. */
export function sheepMeta(metadata: readonly MetaLike[] | undefined): { color?: number; sheared?: boolean } {
  const out: { color?: number; sheared?: boolean } = {};
  for (const m of metadata ?? []) {
    if (m.key === 'color' && (typeof m.value === 'number' || typeof m.value === 'bigint')) out.color = Number(m.value);
    else if (m.key === 'flags' && m.value && typeof m.value === 'object') out.sheared = (m.value as { sheared?: boolean }).sheared === true;
  }
  return out;
}

/** What the tracker subscribes to (`Connection` satisfies it). */
export interface SheepSource {
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void;
}

const toBig = (v: unknown): bigint => (typeof v === 'bigint' ? v : BigInt(v as number | string));

/** Every mob's `color` and `sheared` flag by runtime id (add_entity, set_entity_data); only sheep are asked. */
export class SheepTracker {
  private readonly colour = new Map<bigint, number>();
  private readonly shorn = new Set<bigint>();
  private readonly unsubs: (() => void)[] = [];

  constructor(source: SheepSource) {
    const apply = (rid: bigint, meta: unknown): void => this.apply(rid, meta as MetaLike[] | undefined);
    this.unsubs.push(
      source.on('add_entity', (p) => apply(toBig(p.runtime_id), p.metadata)),
      source.on('set_entity_data', (p) => apply(toBig(p.runtime_entity_id), p.metadata)),
      source.on('start_game', () => {
        this.colour.clear();
        this.shorn.clear();
      }),
    );
  }

  /** One metadata list (tests feed it straight). */
  apply(rid: bigint, meta: readonly MetaLike[] | undefined): void {
    const m = sheepMeta(meta);
    if (m.color !== undefined) this.colour.set(rid, m.color);
    if (m.sheared === true) this.shorn.add(rid);
    else if (m.sheared === false) this.shorn.delete(rid);
  }

  /** The colour's name (white when the server never said). */
  colourOf(rid: bigint): string {
    return colourName(this.colour.get(rid));
  }

  sheared(rid: bigint): boolean {
    return this.shorn.has(rid);
  }

  dispose(): void {
    for (const u of this.unsubs.splice(0)) u();
  }
}

// ---- the choice -----------------------------------------------------------------------------------------------------

export interface ShearArea {
  center: Vec3;
  radius: number;
  dy: number;
  /** Only sheep standing in a pen (the pen at home). */
  penOnly?: boolean;
}

export interface ShearQuery {
  areas: readonly ShearArea[];
  /** The bot's feet (nearest first). */
  me: Vec3;
  /** Only this colour (default any). */
  colour?: string | undefined;
  isBaby(rid: bigint): boolean;
  isDead?(rid: bigint): boolean;
  sheared(rid: bigint): boolean;
  colourOf(rid: bigint): string;
  ignored?(rid: bigint): boolean;
  penOf?(e: EntityInfo): Pen | undefined;
  blockAt?: (p: Vec3) => BlockInfo | undefined;
}

/** The sheep of the areas, sorted out: to shear (nearest first), lambs, sheared ones, of another colour. */
export interface SheepCount {
  targets: EntityInfo[];
  lambs: number;
  sheared: number;
  /** grown, woolly, of another colour than asked. */
  other: number;
  /** grown, woolly sheep by colour (the ones to shear among them). */
  woolly: Record<string, number>;
}

const inArea = (f: Vec3, a: ShearArea): boolean => Math.hypot(f.x - a.center.x, f.z - a.center.z) <= a.radius && Math.abs(f.y - a.center.y) <= a.dy;

/** The sheep of the areas (see the file comment): the ones to shear nearest first, and what the others are. */
export function countSheep(entities: Iterable<EntityInfo>, q: ShearQuery): SheepCount {
  const out: SheepCount = { targets: [], lambs: 0, sheared: 0, other: 0, woolly: {} };
  const t: { e: EntityInfo; d: number }[] = [];
  for (const e of entities) {
    if (isPlayerEntity(e) || bareType(e.type) !== SHEEP) continue;
    const rid = e.runtimeId;
    if (q.isDead?.(rid)) continue;
    const f = entityFeet(e);
    let pen: Pen | undefined | null = null; // asked once, only for a pen-only area
    const ok = q.areas.some((a) => {
      if (!inArea(f, a)) return false;
      if (!a.penOnly) return true;
      if (pen === null) pen = q.penOf?.(e);
      return pen !== undefined;
    });
    if (!ok) continue;
    if (q.isBaby(rid)) {
      out.lambs++;
      continue;
    }
    if (q.sheared(rid)) {
      out.sheared++;
      continue;
    }
    const c = q.colourOf(rid);
    out.woolly[c] = (out.woolly[c] ?? 0) + 1;
    if (q.colour && c !== q.colour) {
      out.other++;
      continue;
    }
    if (q.ignored?.(rid)) continue;
    if (q.blockAt && wetCell(q.blockAt, f)) continue;
    t.push({ e, d: Math.hypot(f.x - q.me.x, f.y - q.me.y, f.z - q.me.z) });
  }
  out.targets = t.sort((a, b) => a.d - b.d).map((x) => x.e);
  return out;
}

/** The sheep to shear now, nearest first. */
export function shearTargets(entities: Iterable<EntityInfo>, q: ShearQuery): EntityInfo[] {
  return countSheep(entities, q).targets;
}

/** The uses the shears have left over `limit` (none: at or under it). */
export function shearsLeft(s: Pick<ItemStack, 'damage'>, limit: number): number {
  return SHEARS_USES - (s.damage ?? 0) - limit;
}

/** How the shears rank: Unbreaking or Mending first (the levels and Mending add up), then the least worn. */
export function shearsRank(s: Pick<ItemStack, 'damage' | 'enchants'>): number {
  return 10_000 * (enchantLevel(s, ENCH_UNBREAKING) + enchantLevel(s, ENCH_MENDING)) - (s.damage ?? 0);
}

/**
 * The shears to use (slot 0..35): carried, usable (`ok`: the survival kit's toolOk, which keeps a Mending item's reserve
 * too; without it over `limit` uses left), the best by shearsRank; undefined when none.
 */
export function bestShears(slots: readonly (ItemStack | null | undefined)[], limit: number, ok?: (s: ItemStack) => boolean): number | undefined {
  let best: { i: number; rank: number } | undefined;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (!s || s.count <= 0 || bare(s.name) !== SHEARS) continue;
    if (ok ? !ok(s) : shearsLeft(s, limit) <= 0) continue;
    const rank = shearsRank(s);
    if (!best || rank > best.rank) best = { i, rank };
  }
  return best?.i;
}

/** `shears 230 uses left (Unbreaking 3, Mending)`. */
export function shearsLine(s: Pick<ItemStack, 'damage' | 'enchants'> | undefined | null): string {
  if (!s) return 'no usable shears carried';
  const u = enchantLevel(s, ENCH_UNBREAKING);
  const m = enchantLevel(s, ENCH_MENDING) > 0;
  const ench = [u ? `Unbreaking ${u}` : '', m ? 'Mending' : ''].filter(Boolean).join(', ');
  return `shears ${SHEARS_USES - (s.damage ?? 0)} uses left${ench ? ` (${ench})` : ''}`;
}

/** Track RF30: wool items lying within 3 blocks of `at` (a shearing's drops not picked up). */
export function woolLying(entities: Iterable<EntityInfo>, at: Vec3): number {
  let n = 0;
  for (const e of entities) {
    if (bareType(e.type) !== 'item' || !e.item || !bare(e.item.name).endsWith('_wool')) continue;
    if (Math.hypot(e.pos.x - at.x, e.pos.z - at.z) <= 3 && Math.abs(e.pos.y - at.y) <= 2) n += e.item.count;
  }
  return n;
}

/** The click on a mob with the shears (the feeding's packet: a right click, `interact`; never an attack). */
export const shearTransaction = feedTransaction;

// ---- the skill ------------------------------------------------------------------------------------------------------

export interface ShearerDeps {
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  mover: BreedMover;
  loop: BreedLoop;
  inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number };
  hotbar: BreedHotbar;
  /** Main inventory -> hotbar moves (CombatController.puller). */
  puller?: BreedPuller | undefined;
  source: { queue(name: string, params: Record<string, unknown>): void };
  isBaby(rid: bigint): boolean;
  isDead?(rid: bigint): boolean;
  sheep: Pick<SheepTracker, 'colourOf' | 'sheared'>;
  blockAt?(p: Vec3): BlockInfo | undefined;
  penOf?(e: EntityInfo): Pen | undefined;
  penAt?(feet: Vec3): Pen | undefined;
  leavePen?(pen: Pen, cancelled: () => boolean): Promise<{ ok: boolean; closed: number; reason?: string | undefined; open?: Vec3[] | undefined }>;
  closeGates?(pen: Pen, cancelled: () => boolean): Promise<number>;
  /** Track RF30: into a pen whose gate a walk found crowded (cross.ts enterPen: the lure, the step over the fence). */
  enterPen?(pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean }>;
  /** Track RF32: a block to step over a fence on is carried (GatePast: no wait at a crowded gate); Track RF41: or a food all of `pen`'s animals follow. */
  canStep?(pen?: Pen): boolean;
  /** The wool round a point picked up (collect: closeDoors, only wool); what came in by name. */
  pickUp?(origin: Vec3, cancelled: () => boolean): Promise<Record<string, number>>;
  /** `toolWearLimit`. */
  wearLimit(): number;
  /** The survival kit's toolOk (the Mending reserve too); without it the limit alone. */
  toolOk?(s: ItemStack): boolean;
  /** What ends the pass: a hostile near that can reach the bot or shoot it, its line; or undefined. */
  threat?(): string | undefined;
  log?: Logger;
  now?: () => number;
}

export interface ShearOptions {
  areas: readonly ShearArea[];
  /** Sheep to shear at most (default every one of the areas). */
  max?: number | undefined;
  colour?: string | undefined;
  /** Track RF64: the job's stands for a hostile (pen.ts ThreatHold); without one a hostile ends the pass at once. */
  hold?: ThreatHold | undefined;
}

export type ShearReason = 'done' | 'no_shears' | 'no_sheep' | 'hostile' | 'refused' | 'interrupted';

export interface ShearResult {
  ok: boolean;
  reason: ShearReason;
  sheared: number;
  /** Sheep sheared by colour. */
  sheep: Record<string, number>;
  /** Wool that came into the inventory by colour (the pickups, and what the body took as it stood there). */
  wool: Record<string, number>;
  /** Clicks the server did not answer with the sheared flag. */
  refused: number;
  /** The hostile that ended it. */
  threat?: string;
  /** The sheep of the areas at the start (the reply's lambs, sheared and other-colour counts). */
  seen?: SheepCount;
  /** ms per sheep sheared (the approach, the click and the pickup). */
  perSheep: number[];
  ms: number;
  /** Track RF30: the sheep left behind a crowded pen gate, in words (`3 sheep behind the crowded gate at x y z`). */
  behind?: string;
  /** Track RF30: wool a shearing over the fence dropped in a pen and could not pick up (the gate crowded). */
  woolLeft?: { n: number; at: Vec3 };
}

/** Track RF30: over the fence, the walk to a penned sheep ends this near it (blocks; within SHEAR_REACH of the eye). */
export const OVER_FENCE_R = 2.3;

const secs = (ms: number): string => `${Math.round(ms / 100) / 10} s`;

export class Shearer {
  private readonly d: ShearerDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly ignoredUntil = new Map<bigint, number>();
  readonly totals = { sheared: 0, refused: 0, runs: 0 };
  /** The sheep being sheared now. */
  current: { colour: string; runtimeId: bigint } | undefined;
  private readonly pens = new Map<string, Pen>();
  /** Track RF30: the sheep a walk could not reach past a crowded pen gate this run; the pens gone into past one. */
  private readonly misses = new GateMisses();
  private readonly past = new GatePast();
  private readonly undo = new PullUndo();
  private woolLeft: { n: number; at: Vec3 } | undefined;

  constructor(d: ShearerDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => performance.now());
  }

  ignored(rid: bigint): boolean {
    const t = this.ignoredUntil.get(rid);
    return t !== undefined && this.now() < t;
  }

  query(o: Pick<ShearOptions, 'areas' | 'colour'>): ShearQuery {
    const d = this.d;
    return {
      areas: o.areas,
      me: d.loop.state.pos,
      colour: o.colour,
      isBaby: (r) => d.isBaby(r),
      isDead: (r) => d.isDead?.(r) ?? false,
      sheared: (r) => d.sheep.sheared(r),
      colourOf: (r) => d.sheep.colourOf(r),
      ignored: (r) => this.ignored(r),
      ...(d.penOf ? { penOf: (e: EntityInfo) => d.penOf!(e) } : {}),
      ...(d.blockAt ? { blockAt: (p: Vec3) => d.blockAt!(p) } : {}),
    };
  }

  /** The sheep of the areas now (to shear nearest first, lambs, sheared, other colours). */
  count(o: Pick<ShearOptions, 'areas' | 'colour'>): SheepCount {
    return countSheep(this.d.entities().values(), this.query(o));
  }

  /** The best usable shears carried (slot), or undefined. */
  shearsSlot(): number | undefined {
    const d = this.d;
    return bestShears(d.inventory.slots, d.wearLimit(), d.toolOk ? (s) => d.toolOk?.(s) ?? true : undefined);
  }

  async shear(o: ShearOptions, cancelled: () => boolean): Promise<ShearResult> {
    try {
      return await this.shearRun(o, cancelled);
    } finally {
      await this.undo.undo(this.d.puller); // Track RF30: the hotbar as it was
    }
  }

  private async shearRun(o: ShearOptions, cancelled: () => boolean): Promise<ShearResult> {
    const t0 = this.now();
    this.totals.runs++;
    this.pens.clear();
    const wool0 = woolCounts(this.d.inventory.slots);
    const res: ShearResult = { ok: false, reason: 'done', sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], ms: 0, seen: this.count(o) };
    const max = o.max ?? Infinity;
    this.misses.clear();
    this.past.clear();
    this.woolLeft = undefined;
    const finish = async (reason: ShearReason): Promise<ShearResult> => {
      this.current = undefined;
      if (this.misses.size > 0) res.behind = this.misses.line();
      if (reason !== 'interrupted' && !cancelled()) await this.leavePen(cancelled);
      // Track RF32: the wool said left behind a crowded gate, counted again at the end: the bot may have got in since and
      // picked it up (RC32: `3 wool left in the pen` after the step in had picked all of it up)
      const wl = this.woolLeft;
      const still = wl ? woolLying(this.d.entities().values(), { x: wl.at.x + 0.5, y: wl.at.y, z: wl.at.z + 0.5 }) : 0;
      if (wl && still > 0) res.woolLeft = { n: Math.min(wl.n, still), at: wl.at };
      else if (wl) this.log.info(`shear: the ${wl.n} wool left in the pen at ${wl.at.x} ${wl.at.y} ${wl.at.z} were picked up since`);
      const w = woolCounts(this.d.inventory.slots);
      for (const [c, n] of Object.entries(w)) if (n > (wool0[c] ?? 0)) res.wool[c] = n - (wool0[c] ?? 0);
      res.reason = reason;
      res.ok = res.sheared > 0;
      res.ms = this.now() - t0;
      this.log.info(`shear: ${res.sheared} sheared (${colourLine(res.sheep)}), wool ${colourLine(res.wool)} (${reason}${res.threat ? `: ${res.threat}` : ''}) in ${secs(res.ms)}`);
      return res;
    };
    while (res.sheared < max) {
      if (cancelled()) return finish('interrupted');
      const threat = this.d.threat?.();
      if (threat) {
        // Track RF64: stand for it (the guard fights it meanwhile) and go on, or end when it stays
        const h = o.hold ? await o.hold.hold({ job: 'shear', why: threat, threat: () => this.d.threat?.(), cancelled, waitTicks: (n) => this.d.loop.waitTicks(n), log: (l) => this.log.info(l) }) : 'stays';
        if (h === 'cancelled') return finish('interrupted');
        if (h === 'stays') {
          res.threat = this.d.threat?.() ?? threat;
          return finish('hostile');
        }
        continue;
      }
      if (this.shearsSlot() === undefined) return finish(res.sheared > 0 ? 'done' : 'no_shears');
      const target = this.count(o).targets[0];
      if (!target) return finish(res.sheared > 0 ? 'done' : res.refused > 0 ? 'refused' : 'no_sheep');
      const colour = this.d.sheep.colourOf(target.runtimeId);
      const t1 = this.now();
      const r = await this.shearOne(target, colour, cancelled);
      if (r === 'interrupted') return finish('interrupted');
      if (r === 'sheared') {
        res.sheared++;
        res.sheep[colour] = (res.sheep[colour] ?? 0) + 1;
        res.perSheep.push(this.now() - t1);
      } else {
        if (r === 'refused') res.refused++;
        this.ignoredUntil.set(target.runtimeId, this.now() + SHEAR_IGNORE_MS);
      }
    }
    return finish('done');
  }

  /** One sheep: approach, the shears in the hand, look, click, the sheared flag, the wool picked up. */
  private async shearOne(e0: EntityInfo, colour: string, cancelled: () => boolean): Promise<'sheared' | 'refused' | 'gone' | 'interrupted'> {
    const d = this.d;
    const rid = e0.runtimeId;
    this.current = { colour, runtimeId: rid };
    for (let attempt = 0; attempt < 3; attempt++) {
      const e = d.entities().get(rid);
      if (!e || d.isDead?.(rid)) return 'gone';
      if (d.sheep.sheared(rid)) return 'gone'; // sheared by someone else meanwhile
      const pen0 = d.penOf?.(e); // before the walk: the gate is still closed
      if (pen0) this.pens.set(pen0.id, pen0);
      const eye = (): Vec3 => {
        const p = d.loop.state.pos;
        return { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
      };
      const aim = (): Vec3 => {
        const cur = d.entities().get(rid) ?? e;
        const ff = entityFeet(cur);
        return { x: ff.x, y: ff.y + entitySize(cur.type).h * 0.6, z: ff.z };
      };
      const far = (): number => Math.hypot(aim().x - eye().x, aim().y - eye().y, aim().z - eye().z);
      if (far() > SHEAR_REACH - 0.5) {
        const f = entityFeet(e);
        // Track RF30: a penned sheep with the bot outside its pen: sheared over the fence when it stands by it
        const over = pen0 && !insidePen(pen0, d.loop.state.pos) ? OVER_FENCE_R : 1.8;
        const approach = (g?: GotoOptions): Promise<SkillResult> => d.mover.goto({ type: 'near', p: { x: f.x, y: Math.floor(f.y), z: f.z }, r: over }, { timeoutTicks: 300, closeDoors: true, ...g }); // (Track RF32: `g` no gate wait)
        // Track RF30/RF31: past a crowded gate once a run a pen (the lure, the step over the fence), a pen not got
        // into skipped after; a target in no pen with the bot shut in a pen: out of it first
        const r = await this.past.walk({ pen0, me: () => d.loop.state.pos, approach, cancelled }, d);
        if (cancelled()) return 'interrupted';
        if (walkSkips(r)) {
          if (pen0) this.misses.add(r, 'sheep', rid); // the pen's gate stayed crowded (Track RF29): said in the end line
          return 'gone';
        }
        await this.closeBehind(rid, e, pen0, cancelled);
        if (cancelled()) return 'interrupted';
      }
      const slot = await this.holdShears();
      if (cancelled()) return 'interrupted';
      if (slot === undefined) return 'refused';
      if (far() > SHEAR_REACH) continue; // it walked off: approach again
      d.loop.setCommand(lookAngles(eye(), aim()));
      await d.loop.waitTicks(2);
      if (cancelled()) return 'interrupted';
      const now = aim();
      const cur = d.entities().get(rid) ?? e;
      d.source.queue('interact', { action_id: 'mouse_over_entity', target_entity_id: rid, has_position: true, position: { ...now } });
      d.source.queue('inventory_transaction', shearTransaction({ target: rid, hotbarSlot: slot, held: d.hotbar.rawItem(slot), eye: eye(), click: { x: now.x - cur.pos.x, y: now.y - cur.pos.y, z: now.z - cur.pos.z } }));
      for (let i = 0; i < SHEAR_WAIT; i++) {
        await d.loop.waitTicks(1);
        if (d.sheep.sheared(rid)) {
          this.totals.sheared++;
          this.log.info(`shear: ${colour} sheep #${rid} sheared (${i + 1} ticks)`);
          const at = entityFeet(d.entities().get(rid) ?? cur);
          if (d.pickUp && !cancelled()) {
            await d.loop.waitTicks(4); // the wool pops out a few ticks after the flag
            const got = await d.pickUp(at, cancelled);
            // (Track RF32: the wool alone: an egg walked over on the way came in too, and was counted as wool)
            const n = Object.entries(got).reduce((a, [k, c]) => a + (bare(k).endsWith('_wool') ? c : 0), 0);
            this.log.info(`shear: picked up ${n} wool round #${rid}`);
            // Track RF30: wool still lying in a pen the bot is not in (behind its crowded gate) is said, never hunted for
            const lying = pen0 && !insidePen(pen0, d.loop.state.pos) ? woolLying(d.entities().values(), at) : 0;
            if (lying > 0) {
              this.woolLeft = { n: (this.woolLeft?.n ?? 0) + lying, at: this.woolLeft?.at ?? { x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) } };
              this.log.info(`shear: ${lying} wool left in the pen round ${Math.floor(at.x)} ${Math.floor(at.y)} ${Math.floor(at.z)}`);
            }
            if (!cancelled()) await this.closeBehind(rid, cur, pen0, cancelled);
          }
          // Track RF64 (Realm check 60: `1 sheep sheared (1 black)` for 2: the gray one's wool pickup was cut by the guard
          // and the sheep went uncounted): a sheep the world shows sheared counts, whatever cut the pickup
          return 'sheared';
        }
        // (Track RF64: the click is sent: its flag is waited for even when stopped meanwhile; nothing is moved)
      }
      if (cancelled()) return 'interrupted';
      this.totals.refused++;
      this.log.info(`shear: ${colour} sheep #${rid} was not sheared (attempt ${attempt + 1})`);
    }
    return 'refused';
  }

  /** Inside the sheep's pen: its gates within reach closed (a walk that opened one closes it; this is the check). */
  private async closeBehind(rid: bigint, e: EntityInfo, pen0: Pen | undefined, cancelled: () => boolean): Promise<void> {
    const d = this.d;
    const pen = d.penOf?.(d.entities().get(rid) ?? e) ?? pen0;
    if (pen) this.pens.set(pen.id, pen);
    if (pen && d.closeGates && insidePen(pen, d.loop.state.pos)) await d.closeGates(pen, cancelled);
  }

  /** Select a hotbar slot holding the best usable shears (pulling them from the main inventory when needed). */
  private async holdShears(): Promise<number | undefined> {
    const d = this.d;
    const best = this.shearsSlot();
    if (best === undefined) return undefined;
    let slot: number | undefined = best < 9 ? best : undefined;
    if (slot === undefined && d.puller) {
      const want = d.inventory.slots[best];
      const r = await d.puller.pull('shear', (it) => (bare(it.name) === SHEARS && (d.toolOk ? d.toolOk(it) : shearsLeft(it, d.wearLimit()) > 0) ? 100_000 + shearsRank(it) : 0), { select: true });
      this.undo.note(r, d.inventory.slots);
      const sel = d.inventory.slots[d.inventory.selected];
      if (r?.ok && sel && bare(sel.name) === SHEARS) return d.inventory.selected;
      const again = this.shearsSlot();
      if (again !== undefined && again < 9) slot = again;
      else if (want) this.log.info('shear: the shears could not be moved to the hotbar');
    }
    if (slot === undefined) return undefined;
    if (slot !== d.inventory.selected) {
      d.hotbar.select(slot);
      await d.loop.waitTicks(2);
    }
    return slot;
  }

  private async leavePen(cancelled: () => boolean): Promise<void> {
    const me = this.d.loop.state.pos;
    const pens = [this.d.penAt?.(me), ...this.pens.values()].filter((p): p is Pen => !!p);
    const pen = pens.find((p) => inPenOrRim(p, me));
    if (pen && this.d.leavePen) {
      const r = await this.d.leavePen(pen, cancelled);
      this.log.info(leaveLine('shear', r));
      return;
    }
    for (const p of this.pens.values()) {
      if (cancelled() || !this.d.closeGates) break;
      const n = await this.d.closeGates(p, cancelled);
      if (n > 0) this.log.info(`shear: closed ${n} gate(s) of the pen`);
    }
  }
}
