// docs/dev/trading.md "What the bot remembers": the villagers whose windows the bot has read, by their unique id (which
// stays the same across restarts of the server), with where each stood and its workstation, kept in a file per server
// beside the waypoints (atomically: a temporary file, then a rename) so `!trades` answers after a restart.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Vec3 } from '../../world/types.ts';
import { waypointsLocation } from '../../waypoints/store.ts';
import type { KnownTrader, Offer, TradeWindow } from './offers.ts';

/** Villagers kept at most (the oldest read goes first). */
export const BOOK_MAX = 200;

export interface TraderRecord extends KnownTrader {
  /** The workstation next to it when it was read, if one was seen. */
  station?: Vec3;
  /** When its window was last read (ms since the epoch). */
  readAt: number;
}

interface BookData {
  v: 1;
  traders: TraderRecord[];
}

const isVec = (v: unknown): v is Vec3 => typeof v === 'object' && v !== null && ['x', 'y', 'z'].every((k) => typeof (v as Record<string, unknown>)[k] === 'number');
const isOffer = (o: unknown): o is Offer => {
  const x = o as Partial<Offer> | undefined;
  return !!x && typeof x.netId === 'number' && typeof x.buyA?.name === 'string' && typeof x.sell?.name === 'string' && typeof x.maxUses === 'number';
};

/** The book's file for a server (`trades/<server>.json` beside `waypoints/`), or undefined without a config folder. */
export function tradeBookFile(values: Readonly<Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!values) return undefined;
  const loc = waypointsLocation(values, env);
  const name = `${loc.server.replace(/[^\w.-]/g, '_')}.json`;
  if (env.BEDROCKBOT_TRADES_DIR) return join(env.BEDROCKBOT_TRADES_DIR, name);
  return loc.file ? join(dirname(dirname(loc.file)), 'trades', name) : undefined;
}

export class TradeBook {
  private data: BookData = { v: 1, traders: [] };
  private readonly file: string | undefined;
  private readonly warn: (m: string) => void;

  constructor(file: string | undefined, warn: (m: string) => void = () => undefined) {
    this.file = file;
    this.warn = warn;
    this.load();
  }

  get path(): string | undefined {
    return this.file;
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<BookData>;
      if (d?.v !== 1) throw new Error('not a trade book (v 1)');
      const traders = (Array.isArray(d.traders) ? d.traders : []).filter((t) => typeof t?.id === 'string' && isVec(t.pos) && Array.isArray(t.offers) && t.offers.every(isOffer) && typeof t.readAt === 'number');
      this.data = { v: 1, traders };
    } catch (e) {
      this.warn(`trades: ${this.file} could not be read (${e instanceof Error ? e.message : String(e)}): starting an empty book`);
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.data)}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      this.warn(`trades: the book was not saved to ${this.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  all(): readonly TraderRecord[] {
    return this.data.traders;
  }

  get(id: string): TraderRecord | undefined {
    return this.data.traders.find((t) => t.id === id);
  }

  /** A window read now from a villager standing at `pos` (its workstation `station`, when one was seen). */
  note(w: TradeWindow, pos: Vec3, station: Vec3 | undefined, now: number): TraderRecord {
    const rec: TraderRecord = { id: w.villager, profession: w.profession, level: w.level, offers: w.offers.map((o) => ({ ...o })), pos: { ...pos }, readAt: now };
    const old = this.get(w.villager);
    const st = station ?? old?.station;
    if (st) rec.station = { ...st };
    this.data.traders = [...this.data.traders.filter((t) => t.id !== w.villager), rec].sort((a, b) => a.readAt - b.readAt).slice(-BOOK_MAX);
    this.save();
    return rec;
  }

  /** `times` trades of offer `netId` done with villager `id`. */
  used(id: string, netId: number, times: number): void {
    const t = this.get(id);
    const o = t?.offers.find((x) => x.netId === netId);
    if (!o) return;
    o.uses = Math.min(o.maxUses, o.uses + times);
    this.save();
  }

  /** The villager's offer has none left (the villager refused another trade). */
  soldOut(id: string, netId: number): void {
    const o = this.get(id)?.offers.find((x) => x.netId === netId);
    if (!o) return;
    o.uses = o.maxUses;
    this.save();
  }

  /** Where the villager stood when it was last seen (it walks about; its workstation stays). */
  moved(id: string, pos: Vec3): void {
    const t = this.get(id);
    if (!t || (Math.abs(t.pos.x - pos.x) < 1 && Math.abs(t.pos.y - pos.y) < 1 && Math.abs(t.pos.z - pos.z) < 1)) return;
    t.pos = { ...pos };
    this.save();
  }

  forget(id: string): boolean {
    const n = this.data.traders.length;
    this.data.traders = this.data.traders.filter((t) => t.id !== id);
    if (this.data.traders.length === n) return false;
    this.save();
    return true;
  }
}
