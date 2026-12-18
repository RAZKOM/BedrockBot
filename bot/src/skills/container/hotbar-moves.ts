// docs/dev/pve.md "Weapon pull": move the best item for a job from the main inventory
// (slots 9..35) into the hotbar (0..8), so the combat skill fights with the sword that sat in the
// main inventory (the Realm bot held cooked beef in a fight) and the Digger uses the pickaxe that sat
// there.
//
//   const r = await ensureInHotbar({ hotbar, containers, inventory, score: (it) => weaponScore(it.name), toolOk, queue, runtimeId, waitTicks });
//   // { ok: true, slot: 3, item: 'iron_sword', moved: true, from: 17 }
//
// BDS 1.26.60.6 refuses item stack requests between player inventory slots unless the inventory screen
// is open (status 49 / 50; docs/dev/survival.md "Packets", docs/interaction.md "Items"): `interact
// open_inventory` -> container_open (type 'inventory') -> item_stack_request place ... -> container_close.
// Every move goes through the task's `Containers.move` (world/containers.ts), so all item stack
// requests of the connection share one request-id counter; nothing here creates a second Containers.
// A full hotbar: the least useful hotbar item (no durability, not food, not `keep`) is parked in a free
// main-inventory slot first, then the wanted item takes its hotbar slot (two `place` requests in one
// screen). With no free main-inventory slot either the two stacks exchange places by one `swap` request
// (`swap`, the survival kit's `exchange`: predicted with each stack's wire item, rolled back when refused),
// so a full inventory, the usual state of a bot that fights mobs, still gets its sword into the hotbar
// (the Realm 2026-11-15: 36 of 36 slots, every fight with the pickaxe and a pull that never came). Without
// `swap` the pull fails with `no_space`. A failed pull says so in the log (HotbarPuller, once a minute a job
// and reason).
// Track RF31 (Realm check 31: `moving wheat 17 -> 8 failed: bad_destination`, twice, slot 8 holding a milk bucket): the
// survival keeper stocked the hotbar's throwaway (the cobblestone a pull had parked) into the slot the pull had just
// emptied, between the pull's park and its move. A pull now owns the inventory's slots while it runs (Inventory.own,
// decision 0136: the kit starts no pass meanwhile), picks its slots with the screen open (a pass under way holds the
// screen: the pull waits for it there), and a slot taken under it all the same is picked again once (`bad_destination`).
import { silentLogger, type Logger } from '../../log.ts';
import { blockMining, toolOf } from '../../data/mining.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { ItemStack } from '../../world/types.ts';
import { estimateBreak, isEffective } from '../dig/breakTime.ts';
import { wireItemOf } from '../place/place.ts';
import { FOODS } from '../survival/eat.ts';
import { maxDurability } from '../survival/tools.ts';

const HOTBAR = 9;
const SLOTS = 36;

/** `Containers` (world/containers.ts) as the moves use it. */
export interface HotbarMoveContainers {
  move(src: { window: number; slot: number }, dst: { window: number; slot: number }, count: number): Promise<{ ok: boolean; reason?: string }>;
  readonly open: { id: number; type: string } | undefined;
  onOpen(fn: (c: { id: number; type: string }) => void): () => void;
  onClose(fn: (id: number, byServer: boolean) => void): () => void;
  close(id: number, type?: string): void;
}

/**
 * The task's Containers as attached to BotSkills (`skills.attach({ containers })`, read at call time
 * through any proxy such as `settingsMover`): a public `containers` if the skills ever expose one,
 * else the attached parts. undefined = none attached (yet).
 */
export function containersOf(skills: unknown): HotbarMoveContainers | undefined {
  const s = skills as { containers?: HotbarMoveContainers; parts?: { containers?: HotbarMoveContainers } } | undefined;
  const c = s?.containers ?? s?.parts?.containers;
  return c && typeof c.move === 'function' ? c : undefined;
}

/** `Hotbar` (world/hotbar.ts) as the moves use it. */
export interface HotbarMoveHotbar {
  select(slot: number): boolean;
  noteRaw?(slot: number, item: ItemV4 | undefined): void;
}

export interface HotbarMoveInventory {
  readonly slots: readonly (ItemStack | null)[];
  readonly selected: number;
  /** Decision 0136 (world/inventory.ts): own the slots for the pull (the kit starts no pass meanwhile); the function returned gives them back. */
  own?(): () => void;
}

export interface EnsureInHotbarArgs {
  hotbar: HotbarMoveHotbar | undefined;
  containers: HotbarMoveContainers | undefined;
  inventory: HotbarMoveInventory;
  /** How good an item is for the job; 0 or less = not a candidate. The highest wins. */
  score: (item: ItemStack) => number;
  /** The tool predicate (worn tools fail it: `toolWearLimit`); failing items are never candidates. */
  toolOk?: (item: ItemStack) => boolean;
  /** Select the slot afterwards. Default true. */
  select?: boolean;
  /** Hotbar items that may not be parked in the main inventory to make room. Default: none protected beyond the rules. */
  keep?: (item: ItemStack) => boolean;
  /**
   * Two player slots exchanged by one request, the screen held by the caller (SurvivalKit.exchange). Used only with a full
   * hotbar and no free main-inventory slot; undefined: `no_space` then, as before.
   */
  swap?: (a: number, b: number) => Promise<{ ok: boolean; reason?: string }>;
  /** Packet queue (the `interact open_inventory`). */
  queue: (name: string, params: Record<string, unknown>) => void;
  /** Own runtime id (target of `interact open_inventory`). */
  runtimeId: () => bigint;
  waitTicks: (n: number) => Promise<void>;
  logger?: Logger;
  /** For the log line. */
  label?: string;
}

export type EnsureResult =
  | { ok: true; slot: number; item: string; moved: boolean; from?: number; parked?: number; exchanged?: boolean }
  | { ok: false; reason: 'none' | 'no_containers' | 'no_space' | 'move_failed' | 'no_inventory_window' };

/** The best slot by `score` in [from, to); ties go to `prefer`, then the lowest slot. */
export function bestSlot(slots: readonly (ItemStack | null)[], from: number, to: number, score: (it: ItemStack) => number, ok: (it: ItemStack) => boolean = () => true, prefer = -1): { slot: number; score: number } | undefined {
  let best: { slot: number; score: number } | undefined;
  for (let i = from; i < to; i++) {
    const it = slots[i];
    if (!it || it.count <= 0 || !ok(it)) continue;
    const s = score(it);
    if (s <= 0) continue;
    if (!best || s > best.score || (s === best.score && i === prefer)) best = { slot: i, score: s };
  }
  return best;
}

/**
 * The hotbar slot to put the item in: an empty one, else the least useful item that may be parked
 * (no durability before food before anything with durability; never `keep`, never a candidate for
 * this job; the selected slot last, then the highest slot). undefined = none.
 */
export function hotbarTarget(inv: HotbarMoveInventory, score: (it: ItemStack) => number, keep: (it: ItemStack) => boolean = () => false): { slot: number; empty: boolean } | undefined {
  for (let i = 0; i < HOTBAR; i++) if (!inv.slots[i]) return { slot: i, empty: true };
  let best: { slot: number; rank: number } | undefined;
  for (let i = HOTBAR - 1; i >= 0; i--) {
    const it = inv.slots[i]!;
    if (keep(it) || score(it) > 0) continue;
    const rank = (maxDurability(it.name) !== undefined ? 20 : FOODS[it.name] ? 10 : 0) + (i === inv.selected ? 5 : 0);
    if (!best || rank < best.rank) best = { slot: i, rank };
  }
  return best ? { slot: best.slot, empty: false } : undefined;
}

/** The first free main-inventory slot (9..35). */
function freeMainSlot(inv: HotbarMoveInventory, except = -1): number | undefined {
  for (let i = HOTBAR; i < SLOTS; i++) if (!inv.slots[i] && i !== except) return i;
  return undefined;
}

/** One screen at a time per Containers (combat and the Digger may both pull). */
const locks = new WeakMap<object, Promise<unknown>>();

async function exclusive<T>(key: object, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await run;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

/**
 * Run `fn` with the inventory screen open. Another open window (a chest, the survival kit's screen)
 * is waited for up to 40 ticks; if it stays open the requests go out in it (like PlaceSkill).
 */
async function withScreen<T extends { ok: boolean }>(a: EnsureInHotbarArgs, c: HotbarMoveContainers, fn: () => Promise<T>): Promise<T | { ok: false; reason: 'no_inventory_window' }> {
  for (let i = 0; i < 40 && c.open; i++) await a.waitTicks(1);
  if (c.open) return fn();
  let opened: { id: number; type: string } | undefined;
  const offOpen = c.onOpen((o) => {
    if (o.type === 'inventory') opened = o;
  });
  a.queue('interact', { action_id: 'open_inventory', target_entity_id: a.runtimeId(), has_position: false });
  for (let i = 0; i < 20 && !opened; i++) await a.waitTicks(1);
  offOpen();
  if (!opened) return { ok: false, reason: 'no_inventory_window' };
  try {
    return await fn();
  } finally {
    const id = opened.id;
    let closed = false;
    const offClose = c.onClose((cid) => {
      if (cid === id) closed = true;
    });
    c.close(id, 'inventory');
    for (let i = 0; i < 20 && !closed; i++) await a.waitTicks(1);
    offClose();
  }
}

/**
 * Make sure the best item for the job is in the hotbar (and selected, unless `select: false`): when the
 * main inventory holds an item that scores higher than everything in the hotbar, move it in. Items
 * failing `toolOk` are never candidates. `{ ok: false, reason: 'none' }` when neither the hotbar nor
 * the main inventory has a candidate.
 */
export async function ensureInHotbar(a: EnsureInHotbarArgs): Promise<EnsureResult> {
  const inv = a.inventory;
  const ok = a.toolOk ?? (() => true);
  const log = a.logger ?? silentLogger;
  const inHotbar = bestSlot(inv.slots, 0, HOTBAR, a.score, ok, inv.selected);
  const inMain = bestSlot(inv.slots, HOTBAR, SLOTS, a.score, ok);
  if (!inMain || (inHotbar && inHotbar.score >= inMain.score)) {
    if (!inHotbar) return { ok: false, reason: 'none' };
    if (a.select !== false && inHotbar.slot !== inv.selected) a.hotbar?.select(inHotbar.slot);
    return { ok: true, slot: inHotbar.slot, item: inv.slots[inHotbar.slot]!.name, moved: false };
  }
  const c = a.containers;
  if (!c) return inHotbar ? keepHotbar(a, inHotbar.slot) : { ok: false, reason: 'no_containers' };
  return exclusive(c, async () => {
    // the model may have changed while waiting for the lock: nothing to pull, or no room, opens no screen
    const pre = pickSlots(a, ok);
    if ('fail' in pre) return { ok: false, reason: pre.fail };
    // Track RF31: no keeper pass starts while the pull runs (one under way holds its screen: the pull waits for it there)
    const release = inv.own?.();
    try {
      return await pullNow(a, c, ok, log);
    } finally {
      release?.();
    }
  });
}

interface Pick {
  src: number;
  target: number;
  empty: boolean;
  park: number | undefined;
  exchange: boolean;
  item: ItemStack;
  parked: ItemStack | undefined;
}

/** The pull's slots as the model holds them now: the item's, the hotbar slot it goes to, where that one's item goes. */
function pickSlots(a: EnsureInHotbarArgs, ok: (it: ItemStack) => boolean): Pick | { fail: 'none' | 'no_space' } {
  const inv = a.inventory;
  const src = bestSlot(inv.slots, HOTBAR, SLOTS, a.score, ok);
  if (!src) return { fail: 'none' };
  const target = hotbarTarget(inv, a.score, a.keep);
  if (!target) return { fail: 'no_space' };
  const park0 = target.empty ? undefined : freeMainSlot(inv, src.slot);
  // no free main slot: the hotbar item goes where the wanted one was, in one exchange
  const exchange = !target.empty && park0 === undefined && a.swap !== undefined;
  if (!target.empty && park0 === undefined && !exchange) return { fail: 'no_space' };
  return { src: src.slot, target: target.slot, empty: target.empty, park: exchange ? src.slot : park0, exchange, item: inv.slots[src.slot]!, parked: target.empty ? undefined : inv.slots[target.slot]! };
}

/** The pull itself, with the screen open: the slots picked there, and picked again once when one was taken meanwhile. */
async function pullNow(a: EnsureInHotbarArgs, c: HotbarMoveContainers, ok: (it: ItemStack) => boolean, log: Logger): Promise<EnsureResult> {
  const inv = a.inventory;
  let done: Pick | undefined;
  let fail: { pick?: Pick; reason: string } | undefined;
  const r = await withScreen(a, c, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      // (the model may have changed while waiting for the lock and the screen)
      const p = pickSlots(a, ok);
      if ('fail' in p) return { ok: false as const, reason: p.fail };
      if (p.exchange) {
        const w = await a.swap!(p.src, p.target);
        if (w.ok) {
          done = p;
          return { ok: true as const };
        }
        fail = { pick: p, reason: `exchange ${w.reason ?? 'refused'}` };
        return { ok: false as const, reason: fail.reason };
      }
      if (p.parked && p.park !== undefined) {
        const m = await c.move({ window: 0, slot: p.target }, { window: 0, slot: p.park }, p.parked.count);
        if (!m.ok) {
          fail = { pick: p, reason: `park ${m.reason ?? 'failed'}` };
          if (m.reason === 'bad_destination' && attempt === 0) continue;
          return { ok: false as const, reason: fail.reason };
        }
      }
      const m = await c.move({ window: 0, slot: p.src }, { window: 0, slot: p.target }, p.item.count);
      if (m.ok) {
        done = p;
        return { ok: true as const };
      }
      fail = { pick: p, reason: m.reason ?? 'failed' };
      // a slot taken under the pull (RC31: the keeper's cobblestone in the slot just emptied): picked again once; the
      // item parked stays where it went (it is the hotbar's no longer, and the put back finds it there)
      if (m.reason === 'bad_destination' && attempt === 0) {
        log.info(`hotbar: slot ${p.target} was taken (${inv.slots[p.target]?.name ?? '?'}) before ${p.item.name} came; another slot`);
        continue;
      }
      return { ok: false as const, reason: fail.reason };
    }
    return { ok: false as const, reason: fail?.reason ?? 'failed' };
  });
  if (!r.ok || !done) {
    const reason = 'reason' in r ? r.reason : '?';
    if (reason === 'none' || reason === 'no_space') return { ok: false, reason };
    const p = fail?.pick;
    log.warn(`hotbar: moving ${p ? `${p.item.name} ${p.src} -> ${p.target}` : 'an item'}${a.label ? ` (${a.label})` : ''} failed: ${reason}`);
    return { ok: false, reason: reason === 'no_inventory_window' ? 'no_inventory_window' : 'move_failed' };
  }
  const p: Pick = done;
  a.hotbar?.noteRaw?.(p.target, wireItemOf(inv.slots[p.target], undefined));
  log.info(`hotbar: ${p.item.name} moved from slot ${p.src} to ${p.target}${p.parked ? ` (${p.parked.name} ${p.exchange ? 'exchanged into' : 'parked in'} ${p.park})` : ''}${a.label ? ` for ${a.label}` : ''}`);
  if (a.select !== false && p.target !== inv.selected) a.hotbar?.select(p.target);
  return { ok: true, slot: p.target, item: p.item.name, moved: true, from: p.src, ...(p.park !== undefined ? { parked: p.park } : {}), ...(p.exchange ? { exchanged: true } : {}) };
}

function keepHotbar(a: EnsureInHotbarArgs, slot: number): EnsureResult {
  if (a.select !== false && slot !== a.inventory.selected) a.hotbar?.select(slot);
  return { ok: true, slot, item: a.inventory.slots[slot]!.name, moved: false };
}

/** Pickaxes, axes and shovels: how much a tool helps breaking `block` (0 = not at all). */
export function digToolScore(block: string): (item: ItemStack) => number {
  const b = blockMining(block);
  if (!b) return () => 0;
  const hand = estimateBreak(b, null);
  return (item) => {
    const tool = toolOf(item.name);
    if (!tool || (tool.type !== 'pickaxe' && tool.type !== 'axe' && tool.type !== 'shovel') || !isEffective(b, tool)) return 0;
    const est = estimateBreak(b, tool);
    const gain = Math.max(0, hand.ticks - est.ticks);
    // Track EV1: a Silk Touch tool is pulled for a dig only when nothing else is (any plain tool scores above it)
    const silk = item.enchants?.some((e) => e.id === 16) === true;
    return ((est.canHarvest && !hand.canHarvest ? 10_000 : 0) + gain) / (silk ? 100_000 : 1);
  };
}

/** What a HotbarPuller needs; the getters are read at every pull (parts may be attached later). */
export interface HotbarPullerDeps {
  containers: () => HotbarMoveContainers | undefined;
  hotbar: () => HotbarMoveHotbar | undefined;
  inventory: () => HotbarMoveInventory | undefined;
  toolOk: () => (item: ItemStack) => boolean;
  queue: (name: string, params: Record<string, unknown>) => void;
  runtimeId: () => bigint;
  waitTicks: (n: number) => Promise<void>;
  logger?: Logger;
  now?: () => number;
}

/** After a failed pull the same job is not tried again for this long (ms). */
export const PULL_RETRY_MS = 10_000;
/** A failed pull is said in the log at most once this long (ms) for the same job and reason. */
export const PULL_LOG_MS = 60_000;

/** Why a pull failed, for the log. */
export function pullFailText(reason: Exclude<EnsureResult, { ok: true }>['reason']): string {
  switch (reason) {
    case 'no_space':
      return 'no hotbar slot it may give up, and no exchange';
    case 'no_containers':
      return 'no inventory moves here';
    case 'no_inventory_window':
      return 'the inventory screen did not open';
    case 'move_failed':
      return 'the server refused the move';
    case 'none':
      return 'nothing to pull';
  }
}

/**
 * `ensureInHotbar` with a memory: `pull(job, score)` returns undefined (synchronously) when nothing in
 * the main inventory beats the hotbar or the job failed less than 10 s ago, so a caller can do
 * `const p = puller.pull(...); if (p) await p;` without loops. `digHook` is the Digger's `pullTool`.
 */
export class HotbarPuller {
  private readonly d: HotbarPullerDeps;
  private readonly now: () => number;
  private readonly failedUntil = new Map<string, number>();
  private readonly running = new Map<string, Promise<EnsureResult>>();
  readonly stats = { pulls: 0, moved: 0, failed: 0 };
  /**
   * Items kept out of the hotbar for now: never a candidate of any pull (the weapon, a dig tool, a breeding item). 
   * `!test mobs ... bare` holds the blades it stowed in the main inventory, so the fight's weapon pull does not bring them back.
   */
  hold: ((item: ItemStack) => boolean) | undefined;
  /**
   * Two player slots exchanged by one request under the screen the pull holds (SurvivalKit.exchange, set by the survival
   * kit): a pull into a full hotbar with no free main-inventory slot exchanges the wanted item with the hotbar item it
   * would have parked. Undefined: such a pull fails `no_space`.
   */
  swap: ((a: number, b: number) => Promise<{ ok: boolean; reason?: string }>) | undefined;
  private readonly logged = new Map<string, number>();

  constructor(d: HotbarPullerDeps) {
    this.d = d;
    this.now = d.now ?? (() => performance.now());
  }

  private toolOk(): (item: ItemStack) => boolean {
    const ok = this.d.toolOk();
    const hold = this.hold;
    return hold ? (it) => ok(it) && !hold(it) : ok;
  }

  /** True when the main inventory holds a better candidate than the hotbar (and the job may be tried). */
  wants(job: string, score: (item: ItemStack) => number): boolean {
    const inv = this.d.inventory();
    if (!inv || (this.failedUntil.get(job) ?? 0) > this.now()) return false;
    const ok = this.toolOk();
    const m = bestSlot(inv.slots, HOTBAR, SLOTS, score, ok);
    if (!m) return false;
    const h = bestSlot(inv.slots, 0, HOTBAR, score, ok);
    return !h || m.score > h.score;
  }

  pull(job: string, score: (item: ItemStack) => number, opts: { select?: boolean; keep?: (item: ItemStack) => boolean } = {}): Promise<EnsureResult> | undefined {
    const busy = this.running.get(job);
    if (busy) return busy;
    if (!this.wants(job, score)) return undefined;
    const inv = this.d.inventory()!;
    this.stats.pulls++;
    const p = ensureInHotbar({
      hotbar: this.d.hotbar(),
      containers: this.d.containers(),
      inventory: inv,
      score,
      toolOk: this.toolOk(),
      queue: this.d.queue,
      runtimeId: this.d.runtimeId,
      waitTicks: this.d.waitTicks,
      label: job,
      ...(this.swap ? { swap: this.swap } : {}),
      ...(opts.select !== undefined ? { select: opts.select } : {}),
      ...(opts.keep ? { keep: opts.keep } : {}),
      ...(this.d.logger ? { logger: this.d.logger } : {}),
    })
      .then((r) => {
        if (r.ok && r.moved) this.stats.moved++;
        if (!r.ok) {
          this.stats.failed++;
          this.failedUntil.set(job, this.now() + PULL_RETRY_MS);
          // once a minute a job and reason: a fight with the wrong weapon is visible, a fight a tick is not a line a tick
          const key = `${job}|${r.reason}`;
          if (r.reason !== 'none' && (this.logged.get(key) ?? -Infinity) + PULL_LOG_MS <= this.now()) {
            this.logged.set(key, this.now());
            (this.d.logger ?? silentLogger).warn(`hotbar: the pull for ${job} failed: ${r.reason} (${pullFailText(r.reason)}); it goes on with what the hotbar holds`);
          }
        }
        return r;
      })
      .finally(() => {
        this.running.delete(job);
      });
    this.running.set(job, p);
    return p;
  }

  /**
   * Track RF30: a pull undone (the job is over): the item it parked to make room goes back into its hotbar slot, and
   * what is left of the pulled item back where it came from (RC30: a breeding's wheat took slot 0, and the cobblestone
   * the owner keeps there stayed in the main inventory). Nothing is done when either slot changed since the pull, or
   * the pull parked nothing. True when the layout is back.
   */
  async putBack(r: { ok: boolean; slot?: number; item?: string; moved?: boolean; from?: number; parked?: number; exchanged?: boolean } | undefined, parkedName: string | undefined): Promise<boolean> {
    if (!r?.ok || !r.moved || r.parked === undefined || r.slot === undefined || !parkedName) return false;
    const slot = r.slot;
    const inv = this.d.inventory();
    const c = this.d.containers();
    if (!inv || !c) return false;
    const park = r.parked;
    const at = inv.slots[park];
    if (at?.name !== parkedName) return false;
    const now = inv.slots[slot];
    // (Track RF31: the bucket a milking pulled is a milk bucket now: still the pull's, put back as well)
    if (now && now.name !== r.item && !(r.item === 'bucket' && now.name.endsWith('_bucket'))) return false;
    const args = { hotbar: this.d.hotbar(), containers: c, inventory: inv, score: () => 0, queue: this.d.queue, runtimeId: this.d.runtimeId, waitTicks: this.d.waitTicks } as EnsureInHotbarArgs;
    const log = this.d.logger ?? silentLogger;
    const done = await exclusive(c, async () => {
      const release = inv.own?.();
      try {
        return await withScreen(args, c, async () => {
          if (r.exchanged) {
            if (!this.swap) return { ok: false as const };
            const w = await this.swap(slot, park);
            return { ok: w.ok };
          }
          if (now) {
            const back = r.from !== undefined && !inv.slots[r.from] ? r.from : freeMainSlot(inv, park);
            if (back === undefined) return { ok: false as const };
            const m = await c.move({ window: 0, slot }, { window: 0, slot: back }, now.count);
            if (!m.ok) return { ok: false as const };
          }
          const m2 = await c.move({ window: 0, slot: park }, { window: 0, slot }, at.count);
          return { ok: m2.ok };
        });
      } finally {
        release?.();
      }
    });
    if (done.ok) {
      this.d.hotbar()?.noteRaw?.(slot, wireItemOf(inv.slots[slot], undefined));
      log.info(`hotbar: ${parkedName} back in slot ${slot} (put back after the pull of ${r.item})`);
    }
    return done.ok;
  }

  /** The Digger's `pullTool` hook: a pickaxe / axe / shovel for `block` from the main inventory, if one beats the hotbar. */
  readonly digHook = (block: string): Promise<unknown> | undefined => this.pull(`dig ${block}`, digToolScore(block), { select: false });
}
