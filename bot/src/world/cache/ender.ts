// Track EC1 (decision 0175, docs/dev/home.md "The ender chest"): what the bot knows of its own ender chest. Its contents
// as last seen (27 slots: every ender chest opens onto the same ender inventory of the bot's), and the placed ender chests
// it knows by place and dimension (`bot`: placed by the bot, the only ones it ever breaks; `seen`: anyone's). Like the
// chest memory (chests.ts) a small sidecar of the world cache's directory, `<cache dir>/ender.json` (one file for every
// dimension: the ender inventory is the player's, not a place's), written with the cache's flush; in memory only
// without a directory.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Vec3 } from '../types.ts';

/** Slots of the ender inventory. */
export const ENDER_SIZE = 27;
/** The file beside the chest memory's. */
export const ENDER_FILE = 'ender.json';
const FILE_VERSION = 1;

const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** One ender chest the bot knows. */
export interface EnderPlaced extends Vec3 {
  dim: number;
  /** `bot`: placed by the bot (it may pick it up again); `seen`: anyone's (never broken). */
  by: 'bot' | 'seen';
  /** Wall-clock ms it was last seen or used. */
  at: number;
}

/** Track EV1 (decision 0176): a shulker box in an ender slot, as its NBT `Items` said when the slot was read. */
export interface EnderBox {
  /** Items inside by name. */
  contents: Record<string, number>;
  /** Slots of the box holding something (27: full). */
  used: number;
}

/** One slot of the ender inventory as last seen. */
export interface EnderSlot {
  name: string;
  count: number;
  /** Item enchantments (a Mending elytra is said as one). */
  enchants?: { id: number; lvl: number }[];
  /** Track EV1: a shulker box's contents (the vault's ledger: every box and what it holds). */
  box?: EnderBox;
  /** Track EV1: the item's anvil name, when it has one. */
  customName?: string;
}

/** What `setSlots` reads of a slot (a window's ItemStack, with the box contents the caller read from its NBT). */
export type EnderSlotInput = { name: string; count: number; enchants?: readonly { id: number; lvl?: number }[] | undefined; box?: EnderBox | undefined; customName?: string | undefined } | null | undefined;

export interface EnderMemoryOptions {
  /** The cache directory (`<config dir>/cache/<server id>`); undefined = in memory only. */
  dir?: string | undefined;
  readOnly?: boolean;
  /** Placed ender chests kept (the oldest dropped). Default 64. */
  max?: number;
}

const placedKey = (p: Vec3, dim: number): string => `${dim}:${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

export class EnderMemory {
  private slotsSeen: (EnderSlot | null)[] = [];
  private read = 0;
  /** Track EV1: the vault's theme of a box by ender slot (`rockets`, `emergency`, ...), set by the vault's own moves. */
  private labelsSeen = new Map<number, string>();
  private readonly placed = new Map<string, EnderPlaced>();
  private readonly dir: string | undefined;
  private readonly readOnly: boolean;
  private readonly max: number;
  private loaded = false;
  private dirty = false;
  private writing: Promise<void> | undefined;
  private readonly listeners = new Set<() => void>();
  errors = 0;
  lastError: string | undefined;

  constructor(opts: EnderMemoryOptions = {}) {
    this.dir = opts.dir;
    this.readOnly = opts.readOnly ?? false;
    this.max = opts.max ?? 64;
  }

  get file(): string | undefined {
    return this.dir ? join(this.dir, ENDER_FILE) : undefined;
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    const file = this.file;
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: number; slots?: unknown; readAt?: unknown; placed?: unknown; labels?: unknown };
      if (raw.version !== FILE_VERSION) return;
      this.read = Number(raw.readAt) || 0;
      this.slotsSeen = Array.isArray(raw.slots) ? raw.slots.slice(0, ENDER_SIZE).map(slotOf) : [];
      if (raw.labels && typeof raw.labels === 'object')
        for (const [k, v] of Object.entries(raw.labels as Record<string, unknown>)) {
          const i = Number(k);
          if (Number.isInteger(i) && i >= 0 && i < ENDER_SIZE && typeof v === 'string' && v) this.labelsSeen.set(i, v);
        }
      if (Array.isArray(raw.placed))
        for (const v of raw.placed) {
          const o = (v ?? {}) as Record<string, unknown>;
          const n = ['x', 'y', 'z', 'dim', 'at'].map((k) => Number(o[k]));
          if (!n.every(Number.isFinite)) continue;
          const p: EnderPlaced = { x: n[0]!, y: n[1]!, z: n[2]!, dim: n[3]!, by: o.by === 'bot' ? 'bot' : 'seen', at: n[4]! };
          this.placed.set(placedKey(p, p.dim), p);
        }
    } catch (e) {
      this.errors++;
      this.lastError = `reading ${file}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** Wall-clock ms the contents were last read (0: never). */
  get readAt(): number {
    this.load();
    return this.read;
  }

  /** The slots as last seen (27 once read; empty before). */
  slots(): readonly (EnderSlot | null)[] {
    this.load();
    return this.slotsSeen;
  }

  /** Items by name as last seen. */
  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.slots()) if (s && s.count > 0) out[s.name] = (out[s.name] ?? 0) + s.count;
    return out;
  }

  /** Free slots as last seen (27 when never read). */
  free(): number {
    const s = this.slots();
    if (this.read === 0) return ENDER_SIZE;
    return Math.max(0, ENDER_SIZE - s.filter((x) => x && x.count > 0).length);
  }

  /**
   * The window's slots seen now (an ender chest's window: 27 slots). Track EV1: a slot's box contents and anvil name are
   * kept when the caller read them (skills/home/ender.ts ledgerSlots); a label stays only on a slot that still holds a box.
   */
  setSlots(slots: readonly EnderSlotInput[], now = Date.now()): void {
    this.load();
    this.slotsSeen = slots.slice(0, ENDER_SIZE).map((s) =>
      s && s.count > 0
        ? {
            name: bare(s.name),
            count: s.count,
            ...(s.enchants?.length ? { enchants: s.enchants.map((e) => ({ id: e.id, lvl: e.lvl ?? 1 })) } : {}),
            ...(s.box ? { box: { contents: { ...s.box.contents }, used: s.box.used } } : {}),
            ...(s.customName ? { customName: s.customName } : {}),
          }
        : null,
    );
    for (const i of [...this.labelsSeen.keys()]) if (!this.slotsSeen[i]?.box && !(this.slotsSeen[i]?.name ?? '').endsWith('shulker_box')) this.labelsSeen.delete(i);
    this.read = now;
    this.changed();
  }

  /** Track EV1: the vault's theme label of the box in ender slot `slot` (undefined: none). */
  labelOf(slot: number): string | undefined {
    this.load();
    return this.labelsSeen.get(slot);
  }

  /** Track EV1: every label by slot. */
  labels(): ReadonlyMap<number, string> {
    this.load();
    return this.labelsSeen;
  }

  /** Track EV1: label the box in ender slot `slot` (undefined: the label is removed). */
  label(slot: number, theme: string | undefined): void {
    this.load();
    if (!Number.isInteger(slot) || slot < 0 || slot >= ENDER_SIZE) return;
    if (theme === undefined) {
      if (!this.labelsSeen.delete(slot)) return;
    } else {
      if (this.labelsSeen.get(slot) === theme) return;
      this.labelsSeen.set(slot, theme);
    }
    this.changed();
  }

  /** The ender chests known in `dim`, the newest first. */
  placedIn(dim: number): EnderPlaced[] {
    this.load();
    return [...this.placed.values()].filter((p) => p.dim === dim).sort((a, b) => b.at - a.at);
  }

  all(): EnderPlaced[] {
    this.load();
    return [...this.placed.values()];
  }

  get(p: Vec3, dim: number): EnderPlaced | undefined {
    this.load();
    return this.placed.get(placedKey(p, dim));
  }

  /** an ender chest at `p` in `dim` the bot placed itself (the only kind it breaks). */
  isOwn(p: Vec3, dim: number): boolean {
    return this.get(p, dim)?.by === 'bot';
  }

  /** Remember an ender chest at `p` (`bot` marks one the bot placed; `seen` never takes that mark away). */
  remember(p: Vec3, dim: number, by: 'bot' | 'seen', now = Date.now()): void {
    this.load();
    const k = placedKey(p, dim);
    const was = this.placed.get(k);
    this.placed.delete(k);
    this.placed.set(k, { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), dim, by: was?.by === 'bot' || by === 'bot' ? 'bot' : 'seen', at: now });
    while (this.placed.size > this.max) {
      const oldest = [...this.placed.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!oldest) break;
      this.placed.delete(oldest[0]);
    }
    this.changed();
  }

  /** Forget the ender chest at `p` (gone, or picked up). */
  forget(p: Vec3, dim: number): boolean {
    this.load();
    const had = this.placed.delete(placedKey(p, dim));
    if (had) this.changed();
    return had;
  }

  /** A listener for every change (the panel's storage topic); returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private changed(): void {
    this.dirty = true;
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        // a listener's problem is its own
      }
    }
  }

  private snapshot(): string {
    return `${JSON.stringify({ version: FILE_VERSION, readAt: this.read, slots: this.slotsSeen, placed: [...this.placed.values()], ...(this.labelsSeen.size ? { labels: Object.fromEntries(this.labelsSeen) } : {}) })}\n`;
  }

  /** Writes the file when it changed (async, temp file + rename). */
  async flush(): Promise<void> {
    if (this.readOnly || !this.dir || !this.dirty) return;
    if (this.writing) await this.writing;
    this.dirty = false;
    const file = this.file!;
    const p = (async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(tmp, this.snapshot(), 'utf8');
        await rename(tmp, file);
      } catch (e) {
        this.dirty = true;
        this.errors++;
        this.lastError = `writing ${file}: ${e instanceof Error ? e.message : String(e)}`;
      }
    })();
    this.writing = p;
    await p;
    if (this.writing === p) this.writing = undefined;
  }

  /** Synchronous write (exit). */
  flushSync(): void {
    if (this.readOnly || !this.dir || !this.dirty) return;
    const file = this.file!;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, this.snapshot(), 'utf8');
      renameSync(tmp, file);
      this.dirty = false;
    } catch (e) {
      this.errors++;
      this.lastError = `writing ${file}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}

function slotOf(v: unknown): EnderSlot | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const count = Number(o.count);
  if (typeof o.name !== 'string' || !Number.isFinite(count) || count <= 0) return null;
  const ench = Array.isArray(o.enchants) ? o.enchants.flatMap((e) => (e && typeof e === 'object' && Number.isFinite(Number((e as { id?: unknown }).id)) ? [{ id: Number((e as { id: unknown }).id), lvl: Number((e as { lvl?: unknown }).lvl) || 1 }] : [])) : [];
  const b = o.box && typeof o.box === 'object' ? (o.box as Record<string, unknown>) : undefined;
  const contents: Record<string, number> = {};
  if (b?.contents && typeof b.contents === 'object')
    for (const [k, v] of Object.entries(b.contents as Record<string, unknown>)) if (Number(v) > 0) contents[k] = Number(v);
  const box = b ? { contents, used: Math.max(0, Number(b.used) || 0) } : undefined;
  return { name: o.name, count, ...(ench.length ? { enchants: ench } : {}), ...(box ? { box } : {}), ...(typeof o.customName === 'string' && o.customName ? { customName: o.customName } : {}) };
}

