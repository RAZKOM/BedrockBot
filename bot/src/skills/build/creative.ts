// Track B33 (docs/build.md "Creative mode"): in creative the builder takes its blocks from the creative inventory
// instead of fetching them: one item stack request a stack, `craft_creative` with the menu entry's id
// (world/creative.ts) and a `place` of the stack out of `creative_output` slot 50 (stack id: the request's own id, as a
// craft's output) into a free inventory slot, with the inventory screen open (a main-inventory slot needs it). The
// action's second header byte is the server's own action type (14 for a creative take: minecraft-data's list lacks two
// bundle actions, skills/craft/crafter.ts CRAFT_RECIPE_WIRE_TYPE). The slot is predicted in the inventory model and the
// response's count and stack id correct it (world/containers.ts); a refusal or no answer puts the slot back.
// The count a request asks for: a whole stack with one creation (`times_crafted` 1), else as many creations as items;
// the first that the server takes is kept for the session.
import type { CreativeCatalogue } from '../../world/creative.ts';
import type { Inventory } from '../../world/inventory.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { ItemStack } from '../../world/types.ts';
import { inventorySlot, isOk, slotInfo, type StackRequests, type StackResponseLike, type NoResponse } from '../survival/screen.ts';

/** BDS's ItemStackRequestActionType value of CraftCreative (the action's second header byte). */
export const CREATIVE_WIRE_TYPE = 14;
/** The created output's container and slot (decision 0045's crafts take theirs there too). */
export const CREATIVE_OUTPUT = 'creative_output';
export const CREATIVE_OUTPUT_SLOT = 50;
/** First request id of the creative takes (a range of its own: the kit's from -100001, the crafter's from -400001). */
export const CREATIVE_FIRST_ID = -800001;

export interface CreativeDeps {
  catalogue: CreativeCatalogue;
  itemName(networkId: number): string | undefined;
  inventory: Pick<Inventory, 'slots' | 'setItem' | 'rawItem'>;
  requests: Pick<StackRequests, 'send' | 'peekId' | 'withScreen'>;
  /** the most of an item one slot holds. */
  stackOf(item: string): number;
  log?: (line: string) => void;
}

export interface CreativeTake {
  /** item -> how many came into the inventory. */
  took: Record<string, number>;
  /** items the menu does not hold (a block only commands place, an item of another edition). */
  absent: string[];
  /** the inventory had no free slot for the rest. */
  full: boolean;
  /** the server refused a take, or did not answer (its words). */
  failed?: string;
}

/** How a take asks for its count: one creation and the whole stack, or one creation an item. */
type Mode = 'stack' | 'each';

export class CreativeTaker {
  private readonly d: CreativeDeps;
  private mode: Mode | undefined;

  constructor(deps: CreativeDeps) {
    this.d = deps;
  }

  /** The menu entry for an item, if the server's creative menu holds it. */
  has(item: string): boolean {
    return this.d.catalogue.entryOf(item, (id) => this.d.itemName(id)) !== undefined;
  }

  /**
   * Take `items` (item -> count) into free inventory slots, a stack a request, with the screen open. Stops at the first
   * refusal (said in `failed`) or when no slot is free (`full`).
   */
  async take(items: Readonly<Record<string, number>>, cancelled: () => boolean = () => false): Promise<CreativeTake> {
    const out: CreativeTake = { took: {}, absent: [], full: false };
    const want = Object.entries(items).filter(([, n]) => n > 0);
    if (!want.length) return out;
    const r = await this.d.requests.withScreen(async () => {
      for (const [item, n0] of want) {
        const e = this.d.catalogue.entryOf(item, (id) => this.d.itemName(id));
        if (!e) {
          out.absent.push(item);
          continue;
        }
        let left = n0;
        while (left > 0 && !cancelled()) {
          const slot = this.freeSlot();
          if (slot === undefined) {
            out.full = true;
            return;
          }
          const n = Math.min(left, Math.max(1, this.d.stackOf(item)));
          const got = await this.takeOne(item, e.entryId, e.item, n, slot);
          if (got !== true) {
            out.failed = `the server ${got} the creative take of ${n} ${item}`;
            return;
          }
          out.took[item] = (out.took[item] ?? 0) + n;
          left -= n;
        }
      }
    });
    if (r && typeof r === 'object' && 'ok' in r && r.ok === false) out.failed = 'the inventory screen did not open';
    return out;
  }

  /** A free slot: the main inventory's (9..35) first, then the hotbar's (the build's hand works from the hotbar). */
  private freeSlot(): number | undefined {
    const s = this.d.inventory.slots;
    for (let i = 9; i < 36; i++) if (!s[i] || s[i]!.count <= 0) return i;
    for (let i = 0; i < 9; i++) if (!s[i] || s[i]!.count <= 0) return i;
    return undefined;
  }

  /** One take of `n` into `slot`: true, or what the server did (`refused` / `did not answer`). */
  private async takeOne(item: string, entryId: number, raw: ItemV4, n: number, slot: number): Promise<true | string> {
    const modes: Mode[] = this.mode ? [this.mode] : ['stack', 'each'];
    let last = 'refused';
    for (const mode of modes) {
      const id = this.d.requests.peekId();
      const stack: ItemStack = { name: item, networkId: raw.network_id, count: n, metadata: raw.metadata ?? 0, ...(raw.block_runtime_id ? { blockRuntimeId: raw.block_runtime_id } : {}) };
      const wire: ItemV4 = { ...raw, count: n, has_stack_id: false };
      const before = this.d.inventory.slots[slot] ?? null;
      // the prediction: the response's count and stack id then correct it (world/containers.ts apply)
      this.d.inventory.setItem(0, slot, stack, wire);
      const r: StackResponseLike | NoResponse = await this.d.requests.send([
        { type_id: 'craft_creative', legacy_type_id: CREATIVE_WIRE_TYPE, item_id: entryId, times_crafted: mode === 'stack' ? 1 : n },
        { type_id: 'place', legacy_type_id: 1, count: n, source: slotInfo(CREATIVE_OUTPUT, CREATIVE_OUTPUT_SLOT, id), destination: inventorySlot(slot, 0) },
      ]);
      if (isOk(r)) {
        this.mode = mode;
        return true;
      }
      if (this.d.inventory.slots[slot] === stack) this.d.inventory.setItem(0, slot, before, undefined);
      last = r.status === 'timeout' ? 'did not answer' : 'refused';
      this.d.log?.(`creative take of ${n} ${item} (${mode}): ${last} (${String(r.status)})`);
      if (r.status === 'timeout') break;
    }
    return last;
  }
}
