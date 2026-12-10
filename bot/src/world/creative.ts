// Track B33 (docs/build.md "Creative mode"): the creative inventory the server sends at the join (`creative_content`:
// one entry a creative item, its `entry_id` and the item as the menu shows it). In creative a player takes any of them
// with an item stack request (`craft_creative` with the entry id, then a `place` out of `creative_output` slot 50, the
// way decision 0045's crafts take their output); skills/build/creative.ts sends it. The names are read when asked (the
// item registry may come after this packet).
import type { ItemV4 } from './packets.ts';

/** A creative menu entry: its id and the item it gives. */
export interface CreativeEntry {
  entryId: number;
  item: ItemV4;
}

/** The server's game mode names a creative player (`creative`, or its number 1; not the spectators). */
export function isCreativeMode(mode: string | number | undefined): boolean {
  const m = String(mode ?? '');
  return m === 'creative' || m === '1';
}

interface RawEntry {
  entry_id: number;
  item: ItemV4 & { extra?: unknown };
}

export class CreativeCatalogue {
  private entries: RawEntry[] = [];
  private byName: Map<string, CreativeEntry> | undefined;

  /** How many entries the server sent. */
  get size(): number {
    return this.entries.length;
  }

  /** `creative_content` from the server (each one replaces the list). */
  handle(p: unknown): void {
    const items = (p as { items?: RawEntry[] }).items;
    this.entries = Array.isArray(items) ? items.filter((e) => typeof e?.entry_id === 'number' && !!e.item?.network_id) : [];
    this.byName = undefined;
  }

  /**
   * The entry that gives `name` (no namespace): the first with metadata 0 and no NBT, else the first with that item at
   * all (a menu lists an item once a variant: a potion, an enchanted book). `itemName` reads a network id's name.
   */
  entryOf(name: string, itemName: (networkId: number) => string | undefined): CreativeEntry | undefined {
    if (!this.byName) {
      const m = new Map<string, CreativeEntry>();
      const plain = new Set<string>();
      for (const e of this.entries) {
        const n = itemName(e.item.network_id)?.replace(/^minecraft:/, '');
        if (!n) continue;
        const isPlain = !e.item.metadata && !hasNbt(e.item);
        if (m.has(n) && (plain.has(n) || !isPlain)) continue;
        m.set(n, { entryId: e.entry_id, item: e.item });
        if (isPlain) plain.add(n);
      }
      if (m.size === 0) return undefined; // (the registry not read yet: asked again later)
      this.byName = m;
    }
    return this.byName.get(name.replace(/^minecraft:/, ''));
  }
}

function hasNbt(i: { extra?: unknown }): boolean {
  const nbt = (i.extra as { has_nbt?: unknown; nbt?: unknown } | undefined)?.nbt;
  return nbt !== undefined && nbt !== null && Object.keys((nbt as { nbt?: { value?: object } }).nbt?.value ?? {}).length > 0;
}
