// Decision 0163, docs/dev/enchanting-brewing.md "The table": one enchant at a table over the protocol. Measured on BDS
// 1.26.60.6 (bds-craft, test/e2e/enchant-brew.test.ts `EB_PROBE=enchant`):
//
//   open    the chest click on the table -> container_open window_type 'enchantment' at the block, an inventory_content
//           of 2 slots for the window (0 the item, 1 the lapis) and an empty `player_enchant_options`
//   fill    one item_stack_request of `place` actions: the item (count 1) into enchanting_input slot 14, the lapis into
//           enchanting_lapis slot 15 (the UI's slots); the response gives their stack ids there, and the offers
//           (`player_enchant_options`, skills/enchant/table.ts) come with it, about 0.25 s after the request
//   choose  one request: { type_id 'craft_recipe', legacy_type_id 12 (as the crafter's, skills/craft/crafter.ts),
//           recipe_network_id: the offer's id, times_crafted 1 }, `consume` 1 from enchanting_input, `consume` k + 1 from
//           enchanting_lapis, `place` 1 from creative_output slot 50 (stack id: this request's own id) into an empty
//           player slot. ok: the levels go down by k + 1 (update_attributes) and the item has the offer's enchantments.
//           Status 37: the id names no offer (the packet's raw id, or an enchanted item with no offers)
//   back    what the table still holds when the screen closes is lost to the player (a refused enchant's item and lapis,
//           and the lapis left after one: gone in every probe), so the bot takes it all back before it closes
//
// Request ids from -600001 down (skills/items/anvil-use.ts lists the ranges).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { BlockInfo, ItemStack, PacketSource, Vec3 } from '../../world/types.ts';
import { clickBlockTransaction, maxStackOf } from '../container/chest.ts';
import { CRAFT_RECIPE_WIRE_TYPE } from '../craft/crafter.ts';
import { blockCenter, EYE_HEIGHT, faceToward, lookAngles } from '../dig/look.ts';
import { anvilDistance, AnvilRequests, type AnvilInventory, type AnvilStackResponse } from '../items/anvil-use.ts';
import { wireItemOf } from '../place/place.ts';
import { inventorySlot, isOk, slotInfo } from '../survival/screen.ts';
import { chooseOffer, ENCHANTING_TABLE, LAPIS, parseOffers, type Choice, type EnchantAsk, type Offer } from './table.ts';

/** The table is used from this far (eye to the block, as an anvil). */
export const TABLE_REACH = 4.5;
const INPUT = 'enchanting_input';
const LAPIS_SLOTS = 'enchanting_lapis';
const INPUT_SLOT = 14;
const LAPIS_SLOT = 15;
const OUTPUT = 'creative_output';
const OUTPUT_SLOT = 50;
/** The window's own slots in the model (inventory_content of the window: 0 the item, 1 the lapis). */
const W_INPUT = 0;
const W_LAPIS = 1;
/** Ticks the offers are waited for after the fill. */
const OFFER_TICKS = 40;
/** Ticks the levels are waited for after the enchant (update_attributes follows the response). */
const LEVEL_TICKS = 20;
const RESYNC_TICKS = 60;

export interface ScreenDeps {
  source: Pick<PacketSource, 'on' | 'queue'>;
  loop: { readonly state: { pos: Vec3; ready: boolean }; setCommand(c: { yaw?: number; pitch?: number }): void; waitTicks(n: number): Promise<void> };
  world: {
    blockAt(p: Vec3): BlockInfo | undefined;
    readonly chunks: { runtimeIdAt(x: number, y: number, z: number): number | undefined };
    readonly inventory: AnvilInventory;
    readonly self: { readonly level?: number | undefined };
  };
  containers: {
    readonly open: { id: number; type: string; pos: Vec3 } | undefined;
    onOpen(fn: (c: { id: number; type: string; pos: Vec3 }) => void): () => void;
    onClose(fn: (id: number, byServer: boolean) => void): () => void;
    close(id: number, type?: string): void;
    /** Response slots the model held nothing for (world/containers.ts): more after a screen means the model is in doubt. */
    readonly stats?: { readonly unknownSlots: number };
  };
  hotbar?: { rawItem(slot: number): ItemV4 | undefined; noteRaw?(slot: number, item: ItemV4 | undefined): void };
  log?: Logger;
}

const samePos = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const PLAYER_IDS = new Set<string | number>(['hotbar', 'inventory', 'hotbar_and_inventory', 28, 29, 12]);

/** The screen of the block at `at` (the chest click, one retry): the window, or undefined. Shared with the brewer. */
export async function openScreen(d: ScreenDeps, at: Vec3, what: string): Promise<{ id: number; type: string } | undefined> {
  const { containers, loop, source, world } = d;
  const stale = containers.open;
  if (stale) await closeScreen(d, stale.id, stale.type);
  const eye = (): Vec3 => ({ x: loop.state.pos.x, y: loop.state.pos.y + EYE_HEIGHT, z: loop.state.pos.z });
  let opened: { id: number; type: string } | undefined;
  const off = containers.onOpen((c) => {
    if (samePos(c.pos, at)) opened = c;
  });
  try {
    for (let attempt = 0; attempt < 2 && !opened; attempt++) {
      loop.setCommand(lookAngles(eye(), blockCenter(at)));
      await loop.waitTicks(2);
      const slot = world.inventory.selected;
      source.queue('inventory_transaction', clickBlockTransaction({ pos: at, face: faceToward(eye(), at), hotbarSlot: slot, held: d.hotbar?.rawItem(slot), eye: eye(), blockRuntimeId: world.chunks.runtimeIdAt(at.x, at.y, at.z) ?? 0 }));
      for (let i = 0; i < 40 && !opened; i++) await loop.waitTicks(1);
    }
  } finally {
    off();
  }
  if (!opened) d.log?.info(`${what}: the ${what === 'enchant' ? 'table' : 'stand'} at ${fmt(at)} did not open`);
  return opened;
}

export async function closeScreen(d: Pick<ScreenDeps, 'containers' | 'loop'>, id: number, type: string): Promise<void> {
  if (d.containers.open?.id !== id) return;
  let closed = false;
  const off = d.containers.onClose((cid) => {
    if (cid === id) closed = true;
  });
  d.containers.close(id, type);
  for (let i = 0; i < 20 && !closed; i++) await d.loop.waitTicks(1);
  off();
}

/** Ask the server for the whole inventory and wait for it (the enchantments of the result are in its NBT). */
export async function resyncInventory(d: Pick<ScreenDeps, 'world' | 'loop'>, reason: string): Promise<boolean> {
  const inv = d.world.inventory;
  const gen = inv.contentGeneration;
  inv.requestResync(reason);
  for (let i = 0; i < RESYNC_TICKS && inv.contentGeneration <= gen; i++) await d.loop.waitTicks(1);
  return inv.contentGeneration > gen;
}

export type EnchantFail = 'no_table' | 'out_of_reach' | 'moved' | 'no_lapis' | 'open_failed' | 'fill_refused' | 'no_offers' | 'no_choice' | 'refused' | 'timeout';

export interface EnchantOutcome {
  ok: boolean;
  reason?: EnchantFail;
  /** The choice's refusal, or the server's status, in words. */
  why?: string;
  /** The offers the table made. */
  offers: Offer[];
  chosen?: Offer;
  /** Why that offer (`the best of 3 offers: 8, 18, 30`). */
  choice?: string;
  /** The player slot the item is in after. */
  slot: number;
  /** The item as the server holds it after the resync. */
  item?: ItemStack | null;
  levelsBefore?: number;
  levelsAfter?: number;
  /** Lapis the table took. */
  lapisUsed?: number;
  /** What could not be taken back out of the table (lost when it closed). */
  left?: string;
  status?: unknown;
}

export class Enchanter {
  private readonly d: ScreenDeps;
  private readonly log: Logger;
  readonly req: AnvilRequests;
  readonly stats = { opens: 0, enchants: 0, refused: 0, noOffers: 0 };
  /** A request of this enchant was refused (its prediction rolled back): the model may differ from the server. */
  private doubt = false;

  constructor(d: ScreenDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.req = new AnvilRequests(d.source, (n) => d.loop.waitTicks(n), -600001);
  }

  dispose(): void {
    this.req.dispose();
  }

  /** One enchant of the item in player slot `input` at the table at `at` (the bot within TABLE_REACH). */
  async enchant(at: Vec3, input: number, ask: EnchantAsk): Promise<EnchantOutcome> {
    const { world, source } = this.d;
    const inv = world.inventory;
    const out: EnchantOutcome = { ok: false, offers: [], slot: input };
    if (world.blockAt(at)?.name !== ENCHANTING_TABLE) return { ...out, reason: 'no_table' };
    if (anvilDistance(this.d.loop.state.pos, at) > TABLE_REACH) return { ...out, reason: 'out_of_reach' };
    const target = inv.slots[input];
    if (!target || target.count <= 0) return { ...out, reason: 'moved' };
    // the lapis: the largest stacks first, at most 3 (the third offer takes 3)
    const lapisFrom = [...Array(36).keys()].filter((i) => inv.slots[i]?.name === LAPIS && i !== input).sort((a, b) => inv.slots[b]!.count - inv.slots[a]!.count);
    if (lapisFrom.length === 0) return { ...out, reason: 'no_lapis' };
    const got: { offers?: Offer[] | undefined } = {};
    const offOffers = source.on('player_enchant_options', (p) => {
      got.offers = parseOffers(p);
    });
    const w = await openScreen(this.d, at, 'enchant');
    if (!w) {
      offOffers();
      return { ...out, reason: 'open_failed' };
    }
    this.stats.opens++;
    const lv0 = world.self.level;
    this.doubt = false;
    const unknown0 = this.d.containers.stats?.unknownSlots ?? 0;
    if (lv0 !== undefined) out.levelsBefore = lv0;
    // what lies in the table, with the stack ids the responses gave, and where each came from
    const inTable: { item?: { it: ItemStack; raw: ItemV4 | undefined; id: number | undefined }; lapis?: { count: number; raw: ItemV4 | undefined; id: number | undefined; from: number } } = {};
    let left: string[];
    try {
      got.offers = undefined;
      // the item
      const tRaw = inv.rawItem(0, input);
      inv.setItem(w.id, W_INPUT, { ...target, count: 1 }, tRaw);
      inv.setItem(0, input, target.count > 1 ? { ...target, count: target.count - 1 } : null, tRaw);
      const f = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: 1, source: inventorySlot(input, target.stackId), destination: slotInfo(INPUT, INPUT_SLOT, 0) }]);
      if (!isOk(f)) {
        inv.setItem(0, input, target, tRaw);
        inv.setItem(w.id, W_INPUT, null);
        this.doubt = true;
        this.log.warn(`enchant: the item was refused by the table (${String(f.status)})`);
        return { ...out, reason: f.status === 'timeout' ? 'timeout' : 'fill_refused', status: f.status };
      }
      inTable.item = { it: { ...target, count: 1 }, raw: tRaw, id: stackIdOf(f, INPUT, INPUT_SLOT) };
      // the lapis, up to 3 (a second stack tops the slot up)
      for (const s of lapisFrom) {
        const have = inTable.lapis?.count ?? 0;
        if (have >= 3) break;
        const st = inv.slots[s];
        if (!st) continue;
        const n = Math.min(3 - have, st.count);
        const raw = inv.rawItem(0, s);
        inv.setItem(0, s, st.count > n ? { ...st, count: st.count - n } : null, raw);
        inv.setItem(w.id, W_LAPIS, { ...st, count: have + n }, raw);
        const r = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: n, source: inventorySlot(s, st.stackId), destination: slotInfo(LAPIS_SLOTS, LAPIS_SLOT, inTable.lapis?.id ?? 0) }]);
        if (!isOk(r)) {
          inv.setItem(0, s, st, raw);
          inv.setItem(w.id, W_LAPIS, have > 0 ? { ...st, count: have } : null, raw);
          this.doubt = true;
          this.log.warn(`enchant: the lapis was refused by the table (${String(r.status)})`);
          break;
        }
        inTable.lapis = { count: have + n, raw, id: stackIdOf(r, LAPIS_SLOTS, LAPIS_SLOT) ?? inTable.lapis?.id, from: inTable.lapis?.from ?? s };
      }
      // the offers
      const offersNow = (): Offer[] => got.offers ?? [];
      for (let i = 0; i < OFFER_TICKS && offersNow().length === 0; i++) await this.d.loop.waitTicks(1);
      out.offers = offersNow();
      if (out.offers.length === 0) {
        this.stats.noOffers++;
        out.reason = 'no_offers';
        out.why = 'the table offers nothing for it';
      } else {
        const levels = world.self.level ?? 0;
        const c: Choice = chooseOffer(out.offers, ask, levels, inTable.lapis?.count ?? 0);
        if (!c.ok) {
          out.reason = 'no_choice';
          out.why = c.why;
        } else {
          out.chosen = c.offer;
          out.choice = c.why;
          const o = c.offer;
          const outId = this.req.peekId();
          const predicted: ItemStack = { ...target, count: 1, enchants: o.enchants.map((e) => ({ id: e.id, lvl: e.lvl })) };
          if (predicted.name === 'book') predicted.name = 'enchanted_book';
          delete predicted.stackId;
          // the item's own slot when the fill emptied it, else an empty one (books stack: the rest stays)
          let dstSlot = inv.slots[input] ? -1 : input;
          for (let i = 0; i < 36 && dstSlot < 0; i++) if (!inv.slots[i]) dstSlot = i;
          if (dstSlot < 0) {
            out.reason = 'refused';
            out.why = 'no free inventory slot for the enchanted item';
            left = await this.takeBack(w.id, inTable, input);
            if (left.length) out.left = left.join(', ');
            return out;
          }
          out.slot = dstSlot;
          inv.setItem(0, dstSlot, predicted, tRaw);
          inv.setItem(w.id, W_INPUT, null);
          const r = await this.req.send([
            { type_id: 'craft_recipe', legacy_type_id: CRAFT_RECIPE_WIRE_TYPE, recipe_network_id: o.recipe, times_crafted: 1 },
            { type_id: 'consume', legacy_type_id: 5, count: 1, source: slotInfo(INPUT, INPUT_SLOT, inTable.item.id) },
            { type_id: 'consume', legacy_type_id: 5, count: o.take, source: slotInfo(LAPIS_SLOTS, LAPIS_SLOT, inTable.lapis?.id) },
            { type_id: 'place', legacy_type_id: 1, count: 1, source: slotInfo(OUTPUT, OUTPUT_SLOT, outId), destination: inventorySlot(dstSlot, undefined) },
          ]);
          out.status = r.status;
          if (isOk(r)) {
            out.ok = true;
            this.stats.enchants++;
            delete inTable.item;
            out.lapisUsed = o.take;
            const dst = r.containers?.find((x) => PLAYER_IDS.has(x.slot_type.container_id))?.slots.find((x) => x.slot === dstSlot);
            const cur = inv.slots[dstSlot];
            if (cur && dst?.item_stack_id !== undefined) inv.setItem(0, dstSlot, { ...cur, stackId: dst.item_stack_id });
            const lap = r.containers?.find((x) => x.slot_type.container_id === LAPIS_SLOTS)?.slots.find((x) => x.slot === LAPIS_SLOT);
            if (inTable.lapis) {
              const leftN = lap ? lap.count : inTable.lapis.count - o.take;
              if (leftN > 0) {
                inTable.lapis = { ...inTable.lapis, count: leftN, id: lap?.item_stack_id ?? inTable.lapis.id };
                inv.setItem(w.id, W_LAPIS, { ...(inv.window(w.id)?.slots[W_LAPIS] ?? { name: LAPIS, networkId: 0, metadata: 0, count: leftN }), count: leftN }, inTable.lapis.raw);
              } else {
                delete inTable.lapis;
                inv.setItem(w.id, W_LAPIS, null);
              }
            }
          } else {
            this.stats.refused++;
            out.reason = r.status === 'timeout' ? 'timeout' : 'refused';
            out.why = `the table refused it (status ${String(r.status)})`;
            inv.setItem(0, dstSlot, null);
            inv.setItem(w.id, W_INPUT, inTable.item.it, tRaw);
            this.doubt = true;
          }
        }
      }
      left = await this.takeBack(w.id, inTable, input);
    } finally {
      offOffers();
      await closeScreen(this.d, w.id, w.type);
    }
    if (out.ok) for (let i = 0; i < LEVEL_TICKS && world.self.level === lv0; i++) await this.d.loop.waitTicks(1);
    if (world.self.level !== undefined) out.levelsAfter = world.self.level;
    // the enchanted item's NBT (its enchantments as the server wrote them) only the server has; else the model already
    // holds what the responses said, and the whole inventory is asked for only when a request was refused or a response
    // named a slot the model did not expect
    if (out.ok || this.doubt || (this.d.containers.stats?.unknownSlots ?? 0) > unknown0) await resyncInventory(this.d, out.ok ? 'the enchanted item' : 'the table');
    out.item = inv.slots[out.slot] ?? null;
    for (const s of new Set([input, out.slot])) if (s < 9) this.d.hotbar?.noteRaw?.(s, wireItemOf(inv.slots[s], inv.rawItem(0, s)));
    if (left.length) out.left = left.join(', ');
    return out;
  }

  /** What the table still holds back into the player slots (the item to its own slot, the lapis to where it came from). */
  private async takeBack(window: number, t: { item?: { it: ItemStack; raw: ItemV4 | undefined; id: number | undefined }; lapis?: { count: number; raw: ItemV4 | undefined; id: number | undefined; from: number } }, input: number): Promise<string[]> {
    const inv = this.d.world.inventory;
    const stayed: string[] = [];
    const cells: { container: string; slot: number; wslot: number; it: ItemStack; raw: ItemV4 | undefined; id: number | undefined; to: number }[] = [];
    if (t.item) cells.push({ container: INPUT, slot: INPUT_SLOT, wslot: W_INPUT, it: t.item.it, raw: t.item.raw, id: t.item.id, to: input });
    if (t.lapis) cells.push({ container: LAPIS_SLOTS, slot: LAPIS_SLOT, wslot: W_LAPIS, it: { name: LAPIS, networkId: inv.window(window)?.slots[W_LAPIS]?.networkId ?? 0, metadata: 0, count: t.lapis.count }, raw: t.lapis.raw, id: t.lapis.id, to: t.lapis.from });
    for (const c of cells) {
      let to = c.to;
      const here = inv.slots[to];
      if (here && (here.name !== c.it.name || here.metadata !== c.it.metadata || (here.enchants?.length ?? 0) > 0 || (c.it.enchants?.length ?? 0) > 0 || here.count + c.it.count > maxStackOf(c.it.name))) {
        to = -1;
        for (let i = 0; i < 36 && to < 0; i++) if (!inv.slots[i]) to = i;
      }
      if (to < 0) {
        stayed.push(`${c.it.count} ${c.it.name}`);
        continue;
      }
      const dst = inv.slots[to];
      const dstRaw = inv.rawItem(0, to);
      const was = inv.window(window)?.slots[c.wslot] ?? null;
      const wasRaw = inv.rawItem(window, c.wslot);
      // the model first, so the response finds each slot it names (its counts and stack ids go on what is there)
      inv.setItem(window, c.wslot, null);
      inv.setItem(0, to, dst ? { ...dst, count: dst.count + c.it.count } : { ...c.it }, dst ? dstRaw : c.raw);
      const r: AnvilStackResponse = await this.req.send([{ type_id: 'place', legacy_type_id: 1, count: c.it.count, source: slotInfo(c.container, c.slot, c.id), destination: inventorySlot(to, dst?.stackId) }]);
      if (!isOk(r)) {
        inv.setItem(0, to, dst ?? null, dstRaw);
        inv.setItem(window, c.wslot, was, wasRaw);
        this.doubt = true;
        this.log.warn(`enchant: taking ${c.it.count} ${c.it.name} back out of the table refused (${String(r.status)})`);
        stayed.push(`${c.it.count} ${c.it.name}`);
      }
    }
    return stayed;
  }
}

function stackIdOf(r: AnvilStackResponse, container: string, slot: number): number | undefined {
  return r.containers?.find((x) => x.slot_type.container_id === container)?.slots.find((x) => x.slot === slot)?.item_stack_id;
}
