// docs/dev/trading.md "The packets": opening a villager's window and trading through it, as a vanilla client does.
// Verified on BDS 1.26.60.6 (bds-world, a farmer, a fisherman and a mason; the window's shape in offers.ts):
//
//   fill     one item_stack_request: { type_id 'place', legacy_type_id 1, count: the price (times the trades), source:
//            a hotbar or inventory slot, destination: { container_id 'trade2_ingredient1', slot 4, stack_id 0 } } (the
//            second item of an offer: 'trade2_ingredient2' slot 5) -> ok with the slot's new stack id
//   trade    one request: [{ type_id 'craft_recipe', legacy_type_id 12, recipe_network_id: the offer's netId,
//            times_crafted: k }, { type_id 'consume', count: the price times k, source: the ingredient slot with its stack
//            id } (one per ingredient), { type_id 'place', count: the offer's count times k, source: { container_id
//            'creative_output', slot 50, stack_id: this request's id }, destination: a player slot }] -> ok: the
//            ingredient slots at 0 and the destination's count and stack id. 20 clay for 2 emeralds in one request
//            (times_crafted 2) as well as one at a time
//   refusal  a destination the server holds otherwise (a slot the model took for empty) is refused (status 50) and the
//            payment stays in the ingredient slot; it is placed back into the inventory
//   close    container_close { window_id, window_type 'trading' } -> the server's container_close. Items left in the
//            ingredient slots when the window closes are LOST (1 emerald of 1, measured): every session takes them back
//            before it closes, and a fill whose response does not come is followed by a resync
//   speed    a fill and a trade: 260 to 290 ms on a loaded PC
// Request ids from -600001 down (world/containers.ts counts from -1, survival/screen.ts from -100001, food/cook.ts from
// -200001, combat/shield.ts from -300001, craft/crafter.ts from -400001, items/anvil-use.ts from -500001).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { ItemStack, PacketSource, Vec3 } from '../../world/types.ts';
import { maxStackOf } from '../container/chest.ts';
import { CRAFT_RECIPE_WIRE_TYPE, destinationSlot } from '../craft/crafter.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import { feedTransaction } from '../food/breed.ts';
import { inventorySlot, isOk, slotInfo, type StackResponseLike } from '../survival/screen.ts';
import { parseUpdateTrade, type Offer, type TradeItem, type TradeWindow } from './offers.ts';
import { plural } from '../../chat/style.ts';

/** The trade's input slots (container name, slot). */
export const INGREDIENT_A = { container: 'trade2_ingredient1', slot: 4 } as const;
export const INGREDIENT_B = { container: 'trade2_ingredient2', slot: 5 } as const;
const OUTPUT = 'creative_output';
const OUTPUT_SLOT = 50;
/** A villager is opened from at most this far (eye to the villager's middle), as a player can. */
export const TRADE_REACH = 3;
/** Ticks the window is waited for after a click, and clicks at most. */
const OPEN_TICKS = 20;
const OPEN_TRIES = 3;
/** Ticks a request's response is waited for. */
const RESPONSE_TICKS = 60;
/** Ticks the slots are waited for while another job's requests run (Inventory.owned). */
const OWN_WAIT_TICKS = 40;
/** Items never held while clicking a villager: they would name it or spawn another. */
const NOT_IN_HAND = /^(name_tag|.*_spawn_egg|spawn_egg)$/;

export interface TraderInventory {
  readonly slots: readonly (ItemStack | null)[];
  readonly selected: number;
  setItem(window: number, slot: number, item: ItemStack | null, raw?: ItemV4): void;
  rawItem?(window: number, slot: number): ItemV4 | undefined;
  readonly owned?: boolean;
  own?(): () => void;
  /** Ask the server for the whole inventory (the bought stacks' NBT); `contentGeneration` grows when it came. */
  requestResync?(reason: string): void;
  readonly contentGeneration?: number;
}

export interface TraderDeps {
  source: Pick<PacketSource, 'on' | 'queue'>;
  loop: { readonly state: { pos: Vec3 }; setCommand(c: { yaw?: number; pitch?: number }): void; waitTicks(n: number): Promise<void> };
  inventory: TraderInventory;
  /** Item ids and block ids for a bought stack the model does not hold yet (world/registry.ts). */
  registry?: { itemId(name: string): number | undefined; stateIdOf?(name: string, states?: Record<string, unknown>): number | undefined; runtimeIdOf?(stateId: number): number };
  containers: { onClose(fn: (id: number, byServer: boolean) => void): () => void; close(id: number, type?: string): void };
  hotbar: { select(slot: number): boolean; rawItem(slot: number): ItemV4 | undefined };
  log?: Logger;
}

/** The villager to open: its runtime id and feet. */
export interface TradeTarget {
  runtimeId: bigint;
  feet: Vec3;
}

export type TradeStop = 'done' | 'no_payment' | 'sold_out' | 'refused' | 'inventory_full' | 'no_answer' | 'interrupted';

export interface TradeRun {
  /** Trades made. */
  trades: number;
  /** Items paid and got, by name. */
  paid: Record<string, number>;
  got: Record<string, number>;
  stop: TradeStop;
  /** The last refused response's status. */
  status?: string | number;
  requests: number;
  ms: number;
}

/** Item stack requests with ids of their own (see the file comment). */
export class TradeRequests {
  private next = -600001;
  private readonly pending = new Map<number, (r: StackResponseLike) => void>();
  private readonly off: () => void;
  private readonly source: Pick<PacketSource, 'on' | 'queue'>;
  private readonly waitTicks: (n: number) => Promise<void>;

  constructor(source: Pick<PacketSource, 'on' | 'queue'>, waitTicks: (n: number) => Promise<void>) {
    this.source = source;
    this.waitTicks = waitTicks;
    this.off = source.on('item_stack_response', (p) => {
      for (const r of (p as unknown as { responses?: StackResponseLike[] }).responses ?? []) {
        const fn = this.pending.get(r.request_id);
        if (fn) {
          this.pending.delete(r.request_id);
          fn(r);
        }
      }
    });
  }

  dispose(): void {
    this.off();
    this.pending.clear();
  }

  peekId(): number {
    return this.next;
  }

  async send(actions: Record<string, unknown>[], timeoutTicks = RESPONSE_TICKS): Promise<StackResponseLike | { status: 'timeout'; request_id: number }> {
    const id = this.next;
    this.next -= 2;
    let got: StackResponseLike | undefined;
    this.pending.set(id, (r) => {
      got = r;
    });
    this.source.queue('item_stack_request', { requests: [{ request_id: id, actions, custom_names: [], cause: 'chat_public' }] });
    for (let i = 0; i < timeoutTicks && !got; i++) await this.waitTicks(1);
    this.pending.delete(id);
    return got ?? { status: 'timeout', request_id: id };
  }
}

/** What an ingredient slot holds (the model of the trade window's two input slots). */
interface Held {
  name: string;
  count: number;
  stackId: number | undefined;
  item: ItemStack;
  raw: ItemV4 | undefined;
}

const matches = (s: ItemStack | null | undefined, want: TradeItem): s is ItemStack => !!s && s.count > 0 && s.name === want.name && (want.metadata === undefined || s.metadata === want.metadata) && !s.enchants?.length && !s.customName;

/** How many of `want` the inventory holds that a villager takes (plain stacks: no enchantment, no name). */
export function payable(slots: readonly (ItemStack | null)[], want: TradeItem): number {
  let n = 0;
  for (let i = 0; i < 36; i++) if (matches(slots[i], want)) n += slots[i]!.count;
  return n;
}

/** Trades of `o` in one request: the price and the goods each fit one stack. */
export function batchSize(o: Offer, left: number, maxStack: (name: string) => number = maxStackOf): number {
  let k = left;
  k = Math.min(k, Math.floor(maxStack(o.buyA.name) / Math.max(1, o.buyA.count)));
  if (o.buyB) k = Math.min(k, Math.floor(maxStack(o.buyB.name) / Math.max(1, o.buyB.count)));
  k = Math.min(k, Math.floor(maxStack(o.sell.name) / Math.max(1, o.sell.count)));
  return Math.max(1, k);
}

export class Trader {
  private readonly d: TraderDeps;
  private readonly log: Logger;
  private readonly req: TradeRequests;
  private readonly held = new Map<number, Held>();
  /** Stack requests sent, for the logs. */
  requests = 0;

  constructor(d: TraderDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.req = new TradeRequests(d.source, (n) => d.loop.waitTicks(n));
  }

  dispose(): void {
    this.req.dispose();
  }

  private eye(): Vec3 {
    const p = this.d.loop.state.pos;
    return { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
  }

  /** A hotbar slot to click with: an empty one first, else one holding nothing that would name or spawn a villager. */
  handSlot(): number | undefined {
    const s = this.d.inventory.slots;
    const cur = s[this.d.inventory.selected];
    if (!cur) return this.d.inventory.selected;
    for (let i = 0; i < 9; i++) if (!s[i]) return i;
    if (!NOT_IN_HAND.test(cur.name)) return this.d.inventory.selected;
    for (let i = 0; i < 9; i++) if (!NOT_IN_HAND.test(s[i]!.name)) return i;
    return undefined;
  }

  /**
   * Open the villager's window (a right click, the click a player makes: never an attack) and read it. Undefined: no
   * window came (a baby, a villager with no work, or one busy trading with someone else).
   */
  async open(t: TradeTarget, where: () => Vec3 | undefined = () => t.feet): Promise<TradeWindow | undefined> {
    const hand = this.handSlot();
    if (hand === undefined) return undefined;
    if (hand !== this.d.inventory.selected) {
      this.d.hotbar.select(hand);
      await this.d.loop.waitTicks(2);
    }
    let got: TradeWindow | undefined;
    const off = this.d.source.on('update_trade', (p) => {
      got ??= parseUpdateTrade(p);
    });
    try {
      for (let k = 0; k < OPEN_TRIES && !got; k++) {
        const feet = where() ?? t.feet;
        const aim = { x: feet.x, y: feet.y + 1.2, z: feet.z };
        this.d.loop.setCommand(lookAngles(this.eye(), aim));
        await this.d.loop.waitTicks(2);
        this.d.source.queue('interact', { action_id: 'mouse_over_entity', target_entity_id: t.runtimeId, has_position: true, position: aim });
        const slot = this.d.inventory.selected;
        this.d.source.queue('inventory_transaction', feedTransaction({ target: t.runtimeId, hotbarSlot: slot, held: this.d.hotbar.rawItem(slot), eye: this.eye(), click: { x: 0, y: 1.2, z: 0 } }));
        for (let i = 0; i < OPEN_TICKS && !got; i++) await this.d.loop.waitTicks(1);
      }
    } finally {
      off();
    }
    this.requestsAtOpen = this.requests;
    return got;
  }

  /** `requests` when the last window opened: a window closed with none sent since moved nothing (a read of the trades). */
  private requestsAtOpen = 0;

  /**
   * Make `times` trades of `offer` in the open window `w` (as many in one request as fit a stack). Stops early when the
   * payment runs out, the villager refuses (its offer has none left), the inventory has no room, or `cancelled`.
   * Whatever is left in the ingredient slots goes back into the inventory before it returns.
   */
  async trade(w: TradeWindow, offer: Offer, times: number, cancelled: () => boolean = () => false): Promise<TradeRun> {
    const t0 = Date.now();
    const run: TradeRun = { trades: 0, paid: {}, got: {}, stop: 'done', requests: 0, ms: 0 };
    const inv = this.d.inventory;
    for (let i = 0; i < OWN_WAIT_TICKS && inv.owned; i++) await this.d.loop.waitTicks(1);
    const release = inv.own?.();
    const req0 = this.requests;
    try {
      while (run.trades < times) {
        if (cancelled()) {
          run.stop = 'interrupted';
          break;
        }
        let k = batchSize(offer, times - run.trades);
        k = Math.min(k, Math.floor(payable(inv.slots, offer.buyA) / Math.max(1, offer.buyA.count)));
        if (offer.buyB) k = Math.min(k, Math.floor(payable(inv.slots, offer.buyB) / Math.max(1, offer.buyB.count)));
        if (k <= 0) {
          run.stop = 'no_payment';
          break;
        }
        const r = await this.batch(offer, k);
        if (r !== 'ok') {
          run.stop = r.stop;
          if (r.status !== undefined) run.status = r.status;
          break;
        }
        run.trades += k;
        run.paid[offer.buyA.name] = (run.paid[offer.buyA.name] ?? 0) + offer.buyA.count * k;
        if (offer.buyB) run.paid[offer.buyB.name] = (run.paid[offer.buyB.name] ?? 0) + offer.buyB.count * k;
        run.got[offer.sell.name] = (run.got[offer.sell.name] ?? 0) + offer.sell.count * k;
        offer.uses = Math.min(offer.maxUses, offer.uses + k);
      }
    } finally {
      await this.takeBack();
      release?.();
      run.requests = this.requests - req0;
      run.ms = Date.now() - t0;
    }
    this.log.info(`trade ${offer.buyA.count} ${offer.buyA.name}${offer.buyB ? ` + ${offer.buyB.count} ${offer.buyB.name}` : ''} -> ${offer.sell.count} ${offer.sell.name}: ${run.trades} of ${times} (${run.stop}${run.status !== undefined ? ` status ${String(run.status)}` : ''}, ${plural(run.requests, 'request')}, ${run.ms} ms)`);
    return run;
  }

  /** One fill and one trade request for `k` trades. */
  private async batch(offer: Offer, k: number): Promise<'ok' | { stop: TradeStop; status?: string | number }> {
    const inv = this.d.inventory;
    // the slots the fill empties are free for the goods
    const sim = inv.slots.slice(0, 36).map((s) => s?.count ?? 0);
    const emptied = new Set<number>();
    const plan: [typeof INGREDIENT_A | typeof INGREDIENT_B, TradeItem][] = [[INGREDIENT_A, offer.buyA]];
    if (offer.buyB) plan.push([INGREDIENT_B, offer.buyB]);
    for (const [, want] of plan) {
      let left = want.count * k;
      while (left > 0) {
        const i = this.source(want, sim);
        if (i === undefined) return { stop: 'no_payment' };
        const n = Math.min(left, sim[i]!);
        sim[i]! -= n;
        if (sim[i] === 0) emptied.add(i);
        left -= n;
      }
    }
    const made = offer.sell.count * k;
    if (destinationSlot(inv.slots, offer.sell.name, offer.sell.metadata ?? 0, made, emptied) === undefined) return { stop: 'inventory_full' };
    // fill: one place per ingredient slot a request, from the largest stack, until each holds the price
    for (let round = 0; round < 12; round++) {
      const actions: Record<string, unknown>[] = [];
      const undo: (() => void)[] = [];
      for (const [slot, want] of plan) {
        const have = this.held.get(slot.slot)?.count ?? 0;
        const left = want.count * k - have;
        if (left <= 0) continue;
        const src = this.source(want);
        if (src === undefined) return { stop: 'no_payment' };
        const s = inv.slots[src]!;
        const n = Math.min(left, s.count);
        const raw = inv.rawItem?.(0, src);
        const before = this.held.get(slot.slot);
        actions.push({ type_id: 'place', legacy_type_id: 1, count: n, source: inventorySlot(src, s.stackId), destination: slotInfo(slot.container, slot.slot, before?.stackId) });
        inv.setItem(0, src, s.count - n > 0 ? { ...s, count: s.count - n } : null, raw);
        this.held.set(slot.slot, { name: s.name, count: have + n, stackId: before?.stackId, item: { ...s, count: have + n }, raw });
        undo.push(() => {
          inv.setItem(0, src, s, raw);
          if (before) this.held.set(slot.slot, before);
          else this.held.delete(slot.slot);
        });
      }
      if (actions.length === 0) break;
      this.requests++;
      const r = await this.req.send(actions);
      if (r.status === 'timeout') {
        // the server may or may not hold the payment: its inventory says (and the take-back asks it)
        inv.requestResync?.('a trade fill got no answer');
        return { stop: 'no_answer' };
      }
      if (!isOk(r)) {
        for (const u of undo.reverse()) u();
        return { stop: 'refused', status: r.status };
      }
      this.applyHeld(r);
    }
    // trade
    const dst = destinationSlot(inv.slots, offer.sell.name, offer.sell.metadata ?? 0, made, new Set());
    if (dst === undefined) return { stop: 'inventory_full' };
    const dstBefore = inv.slots[dst] ?? null;
    const dstRaw = inv.rawItem?.(0, dst);
    const id = this.req.peekId();
    const actions: Record<string, unknown>[] = [{ type_id: 'craft_recipe', legacy_type_id: CRAFT_RECIPE_WIRE_TYPE, recipe_network_id: offer.netId, times_crafted: k }];
    for (const [slot, want] of plan) actions.push({ type_id: 'consume', legacy_type_id: 5, count: want.count * k, source: slotInfo(slot.container, slot.slot, this.held.get(slot.slot)?.stackId) });
    actions.push({ type_id: 'place', legacy_type_id: 1, count: made, source: slotInfo(OUTPUT, OUTPUT_SLOT, id), destination: inventorySlot(dst, dstBefore?.stackId) });
    inv.setItem(0, dst, dstBefore ? { ...dstBefore, count: dstBefore.count + made } : this.goods(offer.sell, made), dstRaw);
    this.requests++;
    const r = await this.req.send(actions);
    if (r.status === 'timeout') {
      inv.setItem(0, dst, dstBefore, dstRaw);
      inv.requestResync?.('a trade got no answer');
      return { stop: 'no_answer' };
    }
    if (!isOk(r)) {
      inv.setItem(0, dst, dstBefore, dstRaw);
      // the payment stays in the ingredient slots (the request is atomic): the take-back returns it
      return { stop: 'refused', status: r.status };
    }
    for (const [slot] of plan) this.held.delete(slot.slot);
    // the destination's stack id from the response (world/containers.ts applies the counts of slots it knows)
    for (const c of r.containers ?? []) {
      const cid = c.slot_type.container_id;
      if (cid !== 'hotbar' && cid !== 'inventory') continue;
      const s = c.slots.find((x) => x.slot === dst);
      const cur = inv.slots[dst];
      if (s && cur && s.count > 0) inv.setItem(0, dst, { ...cur, count: s.count, ...(s.item_stack_id !== undefined ? { stackId: s.item_stack_id } : {}) }, inv.rawItem?.(0, dst));
    }
    return 'ok';
  }

  /** The largest plain stack of `want` (the counts `sim`, when given). */
  private source(want: TradeItem, sim?: readonly number[]): number | undefined {
    const s = this.d.inventory.slots;
    let best: number | undefined;
    for (let i = 0; i < 36; i++) {
      if (!matches(s[i], want)) continue;
      const n = sim ? sim[i]! : s[i]!.count;
      if (n <= 0) continue;
      if (best === undefined || n > (sim ? sim[best]! : s[best]!.count)) best = i;
    }
    return best;
  }

  /** A bought stack as the model holds it until the server's inventory comes (the resync after the close). */
  private goods(i: TradeItem, count: number): ItemStack {
    const reg = this.d.registry;
    const out: ItemStack = { name: i.name, networkId: reg?.itemId(i.name) ?? 0, count, metadata: i.metadata ?? 0 };
    if (i.block && reg?.stateIdOf && reg.runtimeIdOf) {
      const st = reg.stateIdOf(i.block.name, i.block.states);
      if (st !== undefined) out.blockRuntimeId = reg.runtimeIdOf(st);
    }
    if (i.enchants?.length) out.enchants = i.enchants.map((e) => ({ ...e }));
    return out;
  }

  /** Stack ids of the ingredient slots from a fill's response. */
  private applyHeld(r: StackResponseLike): void {
    for (const c of r.containers ?? []) {
      const slot = c.slot_type.container_id === INGREDIENT_A.container ? INGREDIENT_A.slot : c.slot_type.container_id === INGREDIENT_B.container ? INGREDIENT_B.slot : undefined;
      if (slot === undefined) continue;
      for (const s of c.slots) {
        const h = this.held.get(s.slot);
        if (!h) continue;
        if (s.count <= 0) this.held.delete(s.slot);
        else this.held.set(s.slot, { ...h, count: s.count, stackId: s.item_stack_id ?? h.stackId });
      }
    }
  }

  /** Whatever the ingredient slots hold back into the inventory (a matching stack with room, else an empty slot). */
  async takeBack(): Promise<boolean> {
    const inv = this.d.inventory;
    let ok = true;
    for (const [slot, h] of [...this.held]) {
      const container = slot === INGREDIENT_A.slot ? INGREDIENT_A.container : INGREDIENT_B.container;
      const dst = destinationSlot(inv.slots, h.name, h.item.metadata, h.count, new Set());
      if (dst === undefined) {
        // no room: dropped at the feet rather than lost when the window closes
        this.requests++;
        const r = await this.req.send([{ type_id: 'drop', legacy_type_id: 3, count: h.count, source: slotInfo(container, slot, h.stackId), randomly: false }]);
        this.log.warn(`trade: no room to take back ${h.count} ${h.name}: dropped (${String(r.status)})`);
        this.held.delete(slot);
        ok = false;
        continue;
      }
      const before = inv.slots[dst] ?? null;
      const raw = inv.rawItem?.(0, dst);
      inv.setItem(0, dst, before ? { ...before, count: before.count + h.count } : { ...h.item, count: h.count }, before ? raw : h.raw);
      this.requests++;
      const r = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: h.count, source: slotInfo(container, slot, h.stackId), destination: inventorySlot(dst, before?.stackId) }]);
      this.held.delete(slot);
      if (!isOk(r)) {
        inv.setItem(0, dst, before, raw);
        this.log.warn(`trade: taking back ${h.count} ${h.name} answered ${String(r.status)}: asking the server for the inventory`);
        inv.requestResync?.('a trade take-back was refused');
        ok = false;
      }
    }
    return ok;
  }

  /**
   * Close the window (after taking back what it holds) and, when anything moved in it, read the inventory from the server
   * again. A window only read (`!trades near`) moved nothing: no whole-inventory request (the Realm 2026-12-01: two for
   * two villagers read, logged as `the trades made`).
   */
  async close(w: TradeWindow): Promise<void> {
    await this.takeBack();
    const moved = this.requests !== this.requestsAtOpen;
    let closed = false;
    const off = this.d.containers.onClose((id) => {
      if (id === w.windowId) closed = true;
    });
    this.d.containers.close(w.windowId, 'trading');
    for (let i = 0; i < 20 && !closed; i++) await this.d.loop.waitTicks(1);
    off();
    const inv = this.d.inventory;
    if (moved && inv.requestResync && inv.contentGeneration !== undefined) {
      const gen = inv.contentGeneration;
      inv.requestResync('the trades made (the bought stacks as the server holds them)');
      for (let i = 0; i < 60 && (inv.contentGeneration ?? 0) <= gen; i++) await this.d.loop.waitTicks(1);
    }
  }
}

/** The eye-to-villager distance (its middle, 1 block over the feet). */
export function tradeDistance(eye: Vec3, feet: Vec3): number {
  return Math.hypot(eye.x - feet.x, eye.y - (feet.y + 1), eye.z - feet.z);
}
