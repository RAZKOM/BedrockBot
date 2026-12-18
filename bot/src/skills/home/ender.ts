// Track EC1 (decision 0175, docs/home.md "The ender chest", docs/dev/home.md "The ender chest"): the bot's own ender
// chest. Its 27 slots are the bot's own storage: no other player reaches them, and every ender chest in the world opens
// onto them (each player has an ender inventory of their own), so they go wherever the bot goes.
//
//   knowing it   EnderMemory: the contents as last seen (any ender chest the bot opens, by whatever job: watchEnder),
//                and the placed ender chests the bot knows by place and dimension (`bot`: placed by the bot, the only
//                ones it ever breaks; `seen`: anyone's, opened or seen appear). A sidecar of the world cache's
//                directory (`<cache dir>/ender.json`), written with its flush.
//   using it     EnderOps.session: an ender chest at home when the bot is in the home area, else one within FIND_R of
//                the bot, else the carried one placed beside the bot (and picked up again with a Silk Touch pickaxe;
//                with none carried it stays placed and is remembered); `!put ... in ender`, `!bring ... from ender`,
//                the stash step's ender step and the Nether trip's spares (`netherEnderSpares`) go through it.
//   safety       an ender chest is broken only by EnderOps.pickUp, only one the bot placed itself, and only with a Silk
//                Touch pickaxe in hand (the Digger refuses any other dig of an ender chest: a plain pickaxe breaks it
//                into 8 obsidian); a Mending elytra never goes in (`enderRefusal`); an eye of ender is never an
//                ingredient but of an ender chest (`ingredientOnlyFor`), and one is crafted only when asked.
import { plural } from '../../chat/style.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../world/types.ts';
import type { CollectOptions, CollectResult } from '../collect/collect.ts';
import type { DigOptions, DigResult } from '../dig/digger.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { PlaceOptions, PlaceResult } from '../place/place.ts';
import { ENCH_MENDING } from '../survival/tools.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { isShulkerBox, shulkerContents, shulkerSlotsUsed, type DepositResult, type OpenResult } from '../container/chest.ts';
import { ENDER_SIZE, type EnderMemory, type EnderSlotInput } from '../../world/cache/ender.ts';

export { ENDER_FILE, ENDER_SIZE, EnderMemory, type EnderBox, type EnderPlaced, type EnderSlot, type EnderSlotInput } from '../../world/cache/ender.ts';

/** The Silk Touch enchantment's id (a block dug with it drops itself; build/bill.ts ENCH_SILK_TOUCH). */
const ENCH_SILK_TOUCH = 16;

export const ENDER_CHEST = 'ender_chest';
export const ENDER_EYE = 'ender_eye';
/** An ender chest within this many blocks of the bot is used before the carried one is placed. */
export const FIND_R = 16;
/** A remembered ender chest is walked to when it is at most this far (blocks, level; `!put`'s range). */
export const WALK_R = 64;
/** Track RF35: how long a session waits for the one under way before it answers `busy with the ender chest`. */
export const BUSY_WAIT_MS = 30_000;
/** Obsidian and eyes of ender per ender chest (its recipe). */
export const ENDER_RECIPE: Readonly<Record<string, number>> = { obsidian: 8, ender_eye: 1 };

/** Track EC1: items that are an ingredient of one output only (never consumed by any other craft). */
export const INGREDIENT_ONLY_FOR: Readonly<Record<string, string>> = { [ENDER_EYE]: ENDER_CHEST };

/** may `name` be an ingredient of a craft making `output`? (false: kept for its own recipe; true: any other item). */
export function ingredientAllowed(name: string, output: string | undefined): boolean {
  const only = INGREDIENT_ONLY_FOR[name.replace(/^minecraft:/, '')];
  return only === undefined || only === output?.replace(/^minecraft:/, '');
}

/** The crafting `keep` rule for one output: `keep` as it is, except an ingredient kept only for this output's recipe. */
export function keepFor(keep: ((name: string) => boolean) | undefined, output: string | undefined): ((name: string) => boolean) | undefined {
  if (!keep) return undefined;
  return (name) => keep(name) && !(INGREDIENT_ONLY_FOR[name.replace(/^minecraft:/, '')] !== undefined && ingredientAllowed(name, output));
}

const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** a pickaxe with Silk Touch (the only tool the bot breaks an ender chest with). */
export function isSilkPickaxe(s: Pick<ItemStack, 'name' | 'count' | 'enchants'> | null | undefined): boolean {
  return !!s && s.count > 0 && bare(s.name).endsWith('_pickaxe') && (s.enchants ?? []).some((e) => e.id === ENCH_SILK_TOUCH && (e.lvl ?? 1) > 0);
}

/** The inventory slot (0..35) of a Silk Touch pickaxe, a hotbar one first; -1 when none is carried. */
export function silkSlot(slots: readonly (Pick<ItemStack, 'name' | 'count' | 'enchants'> | null | undefined)[]): number {
  let out = -1;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    if (!isSilkPickaxe(slots[i])) continue;
    if (i < 9) return i;
    if (out < 0) out = i;
  }
  return out;
}

/**
 * why a carried stack never goes into the ender chest (undefined: it may): a Mending elytra (the owner's real one stays
 * out of it until the owner says otherwise: Track EV1's `vaultMendingElytra`, `mending` here), or the elytra the flight
 * kit puts on (`flown`).
 */
export function enderRefusal(s: Pick<ItemStack, 'name' | 'enchants'>, flown = false, mending = false): string | undefined {
  if (bare(s.name) !== 'elytra') return undefined;
  if (!mending && (s.enchants ?? []).some((e) => e.id === ENCH_MENDING)) return 'a Mending elytra never goes into the ender chest';
  if (flown) return 'the elytra I fly with stays with me';
  return undefined;
}

/**
 * Track EV1 (decision 0176): the window's slots for the memory, each shulker box with its contents read from its NBT
 * (`raw(i)`: the wire item of slot i) and each item's anvil name: the vault's ledger is every box and what it holds.
 */
export function ledgerSlots(slots: readonly (ItemStack | null | undefined)[], raw?: (slot: number) => unknown): EnderSlotInput[] {
  return slots.slice(0, ENDER_SIZE).map((s, i) => {
    if (!s || s.count <= 0) return null;
    const r = isShulkerBox(s.name) ? raw?.(i) : undefined;
    return { name: s.name, count: s.count, ...(s.enchants?.length ? { enchants: s.enchants } : {}), ...(isShulkerBox(s.name) ? { box: { contents: shulkerContents(r), used: shulkerSlotsUsed(r) } } : {}), ...(s.customName ? { customName: s.customName } : {}) };
  });
}

// ---- words -------------------------------------------------------------------------------------------------------------

/** `12 diamond, 3 elytra` (most first, at most `n` kinds). */
export function enderText(counts: Readonly<Record<string, number>>, n = 12): string {
  return Object.entries(counts)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');
}

/** The ender part of a `!stock` reply: undefined when the contents were never read (nothing to say). */
export function enderStockPart(mem: Pick<EnderMemory, 'readAt' | 'counts'>, matches?: (name: string) => boolean): { n: number; text: string } | undefined {
  if (mem.readAt <= 0) return undefined;
  const counts = mem.counts();
  if (!matches) {
    const n = Object.values(counts).reduce((a, b) => a + b, 0);
    return { n, text: n ? `my ender chest: ${enderText(counts)}` : 'my ender chest: empty' };
  }
  let n = 0;
  for (const [k, v] of Object.entries(counts)) if (matches(k)) n += v;
  return n > 0 ? { n, text: `${n} in my ender chest` } : undefined;
}

/** `!stock ender`: the contents and the ender chests known. */
export function enderStatusLine(mem: Pick<EnderMemory, 'readAt' | 'counts' | 'free' | 'all'>, now = Date.now()): string {
  const placed = mem.all();
  const where = placed.length
    ? `; ender chests I know: ${placed
        .sort((a, b) => b.at - a.at)
        .slice(0, 4)
        .map((p) => `${p.x} ${p.y} ${p.z}${p.dim === 1 ? ' (nether)' : p.dim === 2 ? ' (the end)' : ''}${p.by === 'bot' ? ' (mine)' : ''}`)
        .join(', ')}${placed.length > 4 ? ` and ${placed.length - 4} more` : ''}`
    : '';
  if (mem.readAt <= 0) return `ender chest: never opened yet (it is read whenever I open one)${where}`;
  const mins = Math.max(0, Math.round((now - mem.readAt) / 60_000));
  const text = enderText(mem.counts());
  return `ender chest: ${text || 'empty'}; ${plural(mem.free(), 'slot')} of ${ENDER_SIZE} free (read ${mins} min ago)${where}`;
}

// ---- watching every open -------------------------------------------------------------------------------------------

export interface EnderWatchDeps {
  containers: { onOpen(fn: (c: { id: number; pos: Vec3 }) => void): () => void; onClose(fn: (id: number) => void): () => void };
  inventory: { window(id: number): ContainerView | undefined; onChange(fn: (window: number, slot: number | undefined) => void): () => void; rawItem?(window: number, slot: number): unknown };
  blockAt(p: Vec3): Pick<BlockInfo, 'name'> | undefined;
  dimension(): number;
  memory(): EnderMemory | undefined;
  now?: () => number;
}

/**
 * Track EC1: every ender chest window the bot opens, by any job, is read into the memory (on its contents and on every
 * change while it is open), and the ender chest is remembered by place and dimension. Returns the unsubscribe.
 */
export function watchEnder(d: EnderWatchDeps): () => void {
  let open: { id: number } | undefined;
  const now = d.now ?? (() => Date.now());
  const read = (): void => {
    if (!open) return;
    const w = d.inventory.window(open.id);
    const id = open.id;
    if (w && w.slots.length >= ENDER_SIZE) d.memory()?.setSlots(ledgerSlots(w.slots, (i) => d.inventory.rawItem?.(id, i)), now());
  };
  const offs = [
    d.containers.onOpen((c) => {
      const name = d.blockAt(c.pos)?.name;
      if (name === undefined || bare(name) !== ENDER_CHEST) {
        open = undefined;
        return;
      }
      open = { id: c.id };
      d.memory()?.remember(c.pos, d.dimension(), 'seen', now());
      read();
    }),
    d.containers.onClose((id) => {
      if (open?.id === id) {
        read();
        open = undefined;
      }
    }),
    d.inventory.onChange((w) => {
      if (w === open?.id) read();
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

// ---- using it --------------------------------------------------------------------------------------------------------

export interface EnderSkills {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  open(p: Vec3): Promise<OpenResult>;
  closeContainer(view: ContainerView | number): Promise<boolean>;
  depositSlots(view: ContainerView, moves: readonly { slot: number; count: number; name?: string }[]): Promise<DepositResult>;
  take(view: ContainerView, slot: number, count?: number, prefer?: readonly number[]): Promise<{ ok: boolean; reason?: string; to?: number; moved: number }>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<CollectResult>;
}

export interface EnderDeps {
  skills: EnderSkills;
  inventory: { readonly slots: readonly (ItemStack | null)[]; window?(id: number): ContainerView | undefined; rawItem?(window: number, slot: number): unknown };
  blockAt(p: Vec3): BlockInfo | undefined;
  /** Ender chest blocks within `radius` of `origin` (World.find). */
  find(origin: Vec3, radius: number): Vec3[];
  /** Feet. */
  position(): Vec3 | undefined;
  dimension(): number;
  home(): Vec3 | undefined;
  /** The home area's radius (homeChestRadius). */
  homeRadius(): number;
  memory(): EnderMemory;
  /** Free cells next to the feet a block may be set down on (stash.ts boxSpots: a solid top below, air above). */
  spots(feet: Vec3): Vec3[];
  /** Move a main-inventory stack into the hotbar (SurvivalKit.hotbarWhy): its hotbar slot, or why not. */
  toHotbar?(slot: number): Promise<number | string>;
  selectHotbar?(slot: number): void;
  log?: Logger;
  now?: () => number;
}

/** How a session got its ender chest: one standing (`found`), or the carried one set down (`placed`). */
export interface EnderSession<T> {
  ok: boolean;
  reason?: string;
  value?: T;
  /** The ender chest used. */
  at?: Vec3;
  /** The carried one was set down for this. */
  placed?: boolean;
  /** Set down and picked up again (Silk Touch). */
  pickedUp?: boolean;
  /** Set down and left standing (why: no Silk Touch pickaxe, a dig or a pick-up that failed). */
  left?: string;
}

export interface EnderSessionOptions {
  /** The carried one is set down only with a Silk Touch pickaxe carried (the stash step: never leave it behind). */
  needSilk?: boolean;
  /** An ender chest standing is used only when it is this near (the stash step stays where the job is). Default FIND_R. */
  findR?: number;
  /** A remembered one this far is walked to (default WALK_R; 0: none). */
  walkR?: number;
  /**
   * Track RF36: judge from here, not from the body (the re-kit after a death asks from home and from the respawn point,
   * then walks there and asks again). Only `pick` and `why` read it.
   */
  from?: Vec3;
}

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

export class EnderOps {
  private readonly d: EnderDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** A session runs (the home chore leaves its block updates alone). */
  busy = false;
  /** The cell of the ender chest the running session set down. */
  placedAt: Vec3 | undefined;
  readonly stats = { sessions: 0, placed: 0, pickedUp: 0, left: 0 };

  constructor(d: EnderDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => Date.now());
  }

  /** Carried ender chests (slots 0..35). */
  carried(): number {
    return this.d.inventory.slots.slice(0, 36).reduce((a, s) => a + (s && bare(s.name) === ENDER_CHEST ? s.count : 0), 0);
  }

  /** a Silk Touch pickaxe is carried. */
  silk(): boolean {
    return silkSlot(this.d.inventory.slots) >= 0;
  }

  /**
   * The ender chest to use, nearest rule first: one at home when the bot is in the home area; else one standing within
   * `findR` of the bot; else undefined (the carried one is set down). `far`: a remembered one within `walkR` in this
   * dimension (used when none is carried).
   */
  pick(o: EnderSessionOptions = {}): { near?: Vec3; far?: Vec3 } {
    const me = o.from ?? this.d.position();
    if (!me) return {};
    const dim = this.d.dimension();
    const home = this.d.home();
    const findR = o.findR ?? FIND_R;
    const isEnder = (p: Vec3): boolean => bare(this.d.blockAt(p)?.name ?? '') === ENDER_CHEST;
    const d2 = (p: Vec3): number => Math.hypot(p.x + 0.5 - me.x, p.y + 0.5 - me.y, p.z + 0.5 - me.z);
    if (home && dim === 0 && Math.hypot(me.x - home.x - 0.5, me.z - home.z - 0.5) <= this.d.homeRadius()) {
      const atHome = this.d.find({ x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, this.d.homeRadius()).filter(isEnder);
      atHome.sort((a, b) => d2(a) - d2(b));
      if (atHome[0]) return { near: atHome[0] };
    }
    const near = this.d.find(me, findR).filter(isEnder);
    near.sort((a, b) => d2(a) - d2(b));
    if (near[0]) return { near: near[0] };
    const walkR = o.walkR ?? WALK_R;
    const far = this.d
      .memory()
      .placedIn(dim)
      .filter((p) => Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z) <= walkR && (this.d.blockAt(p) === undefined || isEnder(p)))
      .sort((a, b) => d2(a) - d2(b))[0];
    return far ? { far: { x: far.x, y: far.y, z: far.z } } : {};
  }

  /** Why no ender chest can be used now (undefined: one can); the words for the owner. */
  why(o: EnderSessionOptions = {}): string | undefined {
    const p = this.pick(o);
    if (p.near) return undefined;
    if (this.carried() > 0) return o.needSilk && !this.silk() ? 'I carry an ender chest but no Silk Touch pickaxe to pick it up again' : undefined;
    if (p.far) return undefined;
    return 'I carry no ender chest and know none near (!get ender_chest makes one)';
  }

  /**
   * Open an ender chest, run `use` with its window, close it; the carried one set down for it is picked up again (Silk
   * Touch) or left standing and remembered.
   */
  async session<T>(cancelled: () => boolean, use: (view: ContainerView) => Promise<T>, o: EnderSessionOptions = {}): Promise<EnderSession<T>> {
    // Track RF35: a session under way (a stopped job's still closing the window, the stash step's) is waited for, up to
    // BUSY_WAIT_MS: on the Realm a bring sent while another was taking failed `busy with the ender chest` at once
    const t0 = this.now();
    while (this.busy) {
      if (cancelled()) return { ok: false, reason: 'interrupted' };
      if (this.now() - t0 >= BUSY_WAIT_MS) return { ok: false, reason: 'busy with the ender chest' };
      await Promise.race([this.idle, new Promise<void>((r) => setTimeout(r, 250))]);
    }
    this.busy = true;
    let free!: () => void;
    this.idle = new Promise<void>((r) => {
      free = r;
    });
    this.stats.sessions++;
    try {
      return await this.run(cancelled, use, o);
    } finally {
      this.busy = false;
      this.placedAt = undefined;
      free();
    }
  }

  /** Track RF35: settles when the running session ends. */
  private idle: Promise<void> = Promise.resolve();

  private async run<T>(cancelled: () => boolean, use: (view: ContainerView) => Promise<T>, o: EnderSessionOptions): Promise<EnderSession<T>> {
    const sk = this.d.skills;
    const dim = this.d.dimension();
    const p = this.pick(o);
    let at = p.near;
    let placed = false;
    if (!at && this.carried() > 0 && (!o.needSilk || this.silk())) {
      const set = await this.setDown(cancelled);
      if (!set.ok) return { ok: false, reason: set.reason };
      at = set.at;
      placed = true;
    }
    at ??= p.far;
    if (!at) return { ok: false, reason: this.why(o) ?? 'no ender chest' };
    // one the bot set down before and left (no Silk Touch then): picked up again after this use when a Silk Touch
    // pickaxe is carried now; anyone else's is never broken
    const own = !placed && this.d.memory().isOwn(at, dim);
    if (cancelled()) return this.end({ ok: false, reason: 'interrupted', at, placed, own }, cancelled);
    if (!placed) {
      const g = await sk.goto({ type: 'getToBlock', p: at, reach: 4, face: false }, { timeoutTicks: 2400 });
      if (cancelled()) return this.end({ ok: false, reason: 'interrupted', at, placed, own }, cancelled);
      if (!g.ok) return { ok: false, reason: `the walk to the ender chest at ${fmt(at)} failed: ${g.reason ?? 'failed'}`, at };
    }
    let opened = await sk.open(at);
    if (!opened.ok && opened.reason === 'timeout' && !cancelled()) opened = await sk.open(at);
    if (!opened.ok) {
      if (opened.reason.startsWith('not_a_container') || bare(this.d.blockAt(at)?.name ?? ENDER_CHEST) !== ENDER_CHEST) this.d.memory().forget(at, dim);
      return this.end({ ok: false, reason: `the ender chest at ${fmt(at)} did not open (${opened.reason.replace(/_/g, ' ')})`, at, placed, own }, cancelled);
    }
    this.d.memory().remember(at, dim, placed ? 'bot' : 'seen', this.now());
    const raw = (i: number): unknown => this.d.inventory.rawItem?.(opened.view.id, i);
    this.d.memory().setSlots(ledgerSlots(opened.view.slots, raw), this.now());
    let value: T | undefined;
    let err: string | undefined;
    try {
      value = await use(opened.view);
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    } finally {
      const w = this.d.inventory.window?.(opened.view.id);
      if (w) this.d.memory().setSlots(ledgerSlots(w.slots, raw), this.now());
      await sk.closeContainer(opened.view);
    }
    return this.end({ ok: err === undefined, ...(err ? { reason: err } : {}), ...(value !== undefined ? { value } : {}), at, placed, own }, cancelled);
  }

  /** The carried ender chest set down on a free cell beside the feet, remembered as the bot's own. */
  private async setDown(cancelled: () => boolean): Promise<{ ok: true; at: Vec3 } | { ok: false; reason: string }> {
    const feet = this.d.position();
    if (!feet) return { ok: false, reason: 'not spawned' };
    const spots = this.d.spots(feet);
    if (!spots.length) return { ok: false, reason: 'no free cell next to me to set the ender chest down on' };
    let why = 'no free cell';
    for (const p of spots.slice(0, 3)) {
      if (cancelled()) return { ok: false, reason: 'interrupted' };
      this.placedAt = p;
      const r = await this.d.skills.place(p, { face: 'up', item: ENDER_CHEST });
      if (r.ok || bare(this.d.blockAt(p)?.name ?? '') === ENDER_CHEST) {
        this.stats.placed++;
        this.d.memory().remember(p, this.d.dimension(), 'bot', this.now());
        this.log.info(`ender: set my ender chest down at ${fmt(p)}`);
        return { ok: true, at: p };
      }
      why = r.reason ?? 'failed';
    }
    this.placedAt = undefined;
    return { ok: false, reason: `the ender chest could not be set down (${why})` };
  }

  /**
   * The end of a session: the ender chest the bot set down is picked up again (or left and said); one it set down
   * earlier and left is picked up when a Silk Touch pickaxe is carried now (else it stays, nothing said).
   */
  private async end<T>(r: EnderSession<T> & { own?: boolean }, cancelled: () => boolean): Promise<EnderSession<T>> {
    const { own, ...out } = r;
    if (!out.at) return out;
    if (!out.placed) {
      if (!own || !this.silk() || cancelled() || bare(this.d.blockAt(out.at)?.name ?? '') !== ENDER_CHEST) return out;
      const up = await this.pickUp(out.at, cancelled);
      return up.ok ? { ...out, pickedUp: true } : out;
    }
    const up = await this.pickUp(out.at, cancelled);
    return up.ok ? { ...out, pickedUp: true } : { ...out, left: up.reason };
  }

  /**
   * Pick up the ender chest at `at`: only one the bot placed itself (memory `bot`), only with a Silk Touch pickaxe in hand.
   * Without one it stays standing and remembered.
   */
  async pickUp(at: Vec3, cancelled: () => boolean = () => false): Promise<{ ok: boolean; reason?: string }> {
    const dim = this.d.dimension();
    const left = (reason: string): { ok: false; reason: string } => {
      this.stats.left++;
      this.d.memory().remember(at, dim, 'bot', this.now());
      this.log.info(`ender: my ender chest stays at ${fmt(at)}: ${reason}`);
      return { ok: false, reason };
    };
    if (bare(this.d.blockAt(at)?.name ?? '') !== ENDER_CHEST) {
      this.d.memory().forget(at, dim);
      return { ok: false, reason: 'it is not there' };
    }
    if (!this.d.memory().isOwn(at, dim)) return { ok: false, reason: 'it is not one I placed (never broken)' };
    let slot = silkSlot(this.d.inventory.slots);
    if (slot < 0) return left('no Silk Touch pickaxe to pick it up (a plain one breaks it into obsidian)');
    if (slot >= 9) {
      const to = this.d.toHotbar ? await this.d.toHotbar(slot) : 'no survival kit to move it';
      if (typeof to !== 'number' || !isSilkPickaxe(this.d.inventory.slots[to])) return left(`the Silk Touch pickaxe is not in the hotbar${typeof to === 'string' ? `: ${to}` : ''}`);
      slot = to;
    }
    if (cancelled()) return left('interrupted');
    const before = this.carried();
    const dug = await this.d.skills.dig(at, { tool: slot, ownEnder: true });
    if (!dug.ok) return left(`the dig failed (${dug.reason ?? 'failed'})`);
    for (const radius of [4, 6]) {
      await this.d.skills.collect(radius, 100, { origin: { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }, filter: (i) => bare(i.name) === ENDER_CHEST });
      if (this.carried() > before || cancelled()) break;
    }
    this.d.memory().forget(at, dim);
    if (this.carried() <= before) {
      this.stats.left++;
      return { ok: false, reason: `it was dug but not picked up (it lies at ${fmt(at)})` };
    }
    this.stats.pickedUp++;
    this.log.info(`ender: picked my ender chest up again at ${fmt(at)}`);
    return { ok: true };
  }

  // ---- the jobs ----------------------------------------------------------------------------------------------------

  /** `!put <item> [n] in ender`: the stacks `pick` names (read in the window) into the ender inventory. */
  async put(cancelled: () => boolean, pick: () => readonly { slot: number; count: number; name: string }[], o: EnderSessionOptions = {}): Promise<EnderSession<{ moved: Record<string, number>; left: number; reason?: string }>> {
    return this.session(
      cancelled,
      async (view) => {
        const moves = pick();
        const want = moves.reduce((a, m) => a + m.count, 0);
        if (!moves.length) return { moved: {}, left: 0, reason: 'none carried' };
        const r = await this.d.skills.depositSlots(view, moves);
        const got = Object.values(r.moved).reduce((a, n) => a + n, 0);
        return { moved: { ...r.moved }, left: Math.max(0, want - got), ...(want > got ? { reason: r.reason === 'container_full' ? 'my ender chest is full' : (r.reason ?? 'it took no more') } : {}) };
      },
      o,
    );
  }

  /** `!bring <item> from ender`: up to `want` of the items `matches` takes out of the ender inventory. */
  async take(cancelled: () => boolean, matches: (name: string) => boolean, want: number, o: EnderSessionOptions = {}): Promise<EnderSession<{ taken: Record<string, number>; reason?: string }>> {
    return this.session(
      cancelled,
      async (view) => {
        const taken: Record<string, number> = {};
        let left = want;
        let reason: string | undefined;
        for (let i = 0; i < view.slots.length && left > 0; i++) {
          if (cancelled()) break;
          const s = (this.d.inventory.window?.(view.id) ?? view).slots[i];
          if (!s || s.count <= 0 || !matches(bare(s.name))) continue;
          const r = await this.d.skills.take(view, i, Math.min(left, s.count));
          if (r.moved > 0) {
            taken[bare(s.name)] = (taken[bare(s.name)] ?? 0) + r.moved;
            left -= r.moved;
          }
          if (!r.ok) {
            reason = r.reason === 'inventory_full' ? 'my inventory is full' : (r.reason ?? 'the take failed');
            break;
          }
        }
        return { taken, ...(reason ? { reason } : {}) };
      },
      o,
    );
  }

  /**
   * Track EV1 (decision 0176): the whole stack of ender slot `slot` into the inventory (a vault box), checked against
   * `expect` (the item name the ledger says is there) when the window opens; `prefer` the player slots it goes to first.
   */
  async takeSlot(cancelled: () => boolean, slot: number, expect: string, o: EnderSessionOptions & { prefer?: readonly number[] } = {}): Promise<EnderSession<SlotTake>> {
    return this.session(
      cancelled,
      async (view) => {
        const s = (this.d.inventory.window?.(view.id) ?? view).slots[slot];
        if (!s || s.count <= 0 || bare(s.name) !== bare(expect)) return { moved: 0, reason: `ender slot ${slot} holds ${s && s.count > 0 ? bare(s.name) : 'nothing'}, not ${bare(expect)}` };
        const r = await this.d.skills.take(view, slot, s.count, o.prefer);
        return { moved: r.moved, ...(r.to !== undefined ? { to: r.to } : {}), ...(!r.ok ? { reason: r.reason === 'inventory_full' ? 'my inventory is full' : (r.reason ?? 'the take failed') } : {}) };
      },
      o,
    );
  }
}

/** Track EV1: what one slot's take gave (`EnderOps.takeSlot`). */
export interface SlotTake {
  moved: number;
  /** The player slot it went to. */
  to?: number;
  reason?: string;
}

/** The ender chest a session used, in words (`the ender chest at 1 2 3`, `my ender chest, set down and picked up again`). */
export function sessionWords(r: Pick<EnderSession<unknown>, 'at' | 'placed' | 'pickedUp' | 'left'>): string {
  if (!r.at) return 'my ender chest';
  if (!r.placed) return r.pickedUp ? `my ender chest at ${fmt(r.at)}, picked up again` : `the ender chest at ${fmt(r.at)}`;
  if (r.pickedUp) return 'my ender chest, set down and picked up again';
  return `my ender chest, left standing at ${fmt(r.at)}${r.left ? ` (${r.left})` : ''}`;
}

