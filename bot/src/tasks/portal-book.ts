// Track NP1 (docs/nether.md "Portals the bot knows"): every nether portal the bot has built or gone through, on both
// sides, kept in a file beside the queue's (`<server>.json` -> `<server>.portals.json`). The `portal` / `nether_portal`
// waypoints stay the ones the trips use (one a dimension); the book keeps them all: which the bot built, which it made
// a platform for on arrival, and which portal leads to which (the last trip through it).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Vec3 } from '../world/types.ts';
import { dimensionName } from '../world/dimension.ts';
import { samePortal } from './nether-trip.ts';

export interface PortalPlace {
  dim: number;
  x: number;
  y: number;
  z: number;
}

export interface PortalRecord extends PortalPlace {
  /** The portal blocks' `portal_axis`, when known. */
  axis?: 'x' | 'z' | undefined;
  /** The bot built and lit it (`!portal build`). */
  built?: boolean | undefined;
  /** The bot made a place to stand in front of it on arrival (blocks placed or dug). */
  platform?: boolean | undefined;
  /** The portal the last trip through it came out of. */
  link?: PortalPlace | undefined;
  /** First seen, last used (wall-clock ms). */
  at: number;
  usedAt?: number | undefined;
}

interface BookData {
  v: 1;
  portals: PortalRecord[];
}

/** Where the book is kept: beside the queue's file; undefined: memory only. */
export function portalBookFileOf(queueFile: string | undefined): string | undefined {
  return queueFile ? queueFile.replace(/\.json$/, '') + '.portals.json' : undefined;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const place = (v: unknown): PortalPlace | undefined => {
  const p = v as Partial<PortalPlace> | undefined;
  return p && num(p.dim) && num(p.x) && num(p.y) && num(p.z) ? { dim: p.dim, x: p.x, y: p.y, z: p.z } : undefined;
};

/** A file's records made whole (entries with no place are dropped). */
export function bookRecords(d: unknown): PortalRecord[] {
  const list = (d as Partial<BookData> | undefined)?.portals;
  if (!Array.isArray(list)) return [];
  const out: PortalRecord[] = [];
  for (const x of list as unknown[]) {
    const p = place(x);
    if (!p) continue;
    const r = x as Partial<PortalRecord>;
    const link = place(r.link);
    out.push({
      ...p,
      ...(r.axis === 'x' || r.axis === 'z' ? { axis: r.axis } : {}),
      ...(r.built === true ? { built: true } : {}),
      ...(r.platform === true ? { platform: true } : {}),
      ...(link ? { link } : {}),
      at: num(r.at) ? r.at : 0,
      ...(num(r.usedAt) ? { usedAt: r.usedAt } : {}),
    });
  }
  return out;
}

/** The saved book, or an empty one (no file, unreadable: logged). */
export function loadPortalBook(file: string | undefined, warn: (m: string) => void = () => undefined): PortalRecord[] {
  if (!file || !existsSync(file)) return [];
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<BookData>;
    if (d?.v === 1) return bookRecords(d);
    warn(`portal book: ${file} is not a portal book (v 1): starting empty`);
  } catch (e) {
    warn(`portal book: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): starting empty`);
  }
  return [];
}

/** Written atomically (a temp file, then a rename). */
export function savePortalBook(file: string, portals: readonly PortalRecord[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, portals: [...portals] } satisfies BookData)}\n`);
  renameSync(tmp, file);
}

const at = (p: PortalPlace): string => `${p.x} ${p.y} ${p.z}`;

export class PortalBook {
  private list: PortalRecord[];
  private readonly save: ((portals: readonly PortalRecord[]) => void) | undefined;
  private readonly now: () => number;

  constructor(o: { portals?: readonly PortalRecord[]; save?: (portals: readonly PortalRecord[]) => void; now?: () => number } = {}) {
    this.list = (o.portals ?? []).map((p) => ({ ...p }));
    this.save = o.save;
    this.now = o.now ?? (() => Date.now());
  }

  get portals(): readonly PortalRecord[] {
    return this.list;
  }

  /** The record of the portal at `p` in `dim` (the same portal within SAME_PORTAL_R). */
  find(dim: number, p: Vec3): PortalRecord | undefined {
    return this.list.find((r) => r.dim === dim && samePortal(r, p));
  }

  /** A portal seen at `p` (its lowest block): added, or the record there marked; the record. */
  note(dim: number, p: Vec3, o: { built?: boolean; platform?: boolean; axis?: 'x' | 'z' | undefined; used?: boolean } = {}): PortalRecord {
    let r = this.find(dim, p);
    if (!r) {
      r = { dim, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: this.now() };
      this.list.push(r);
    } else if (o.built) {
      // the frame the bot built is the portal's place from now on
      r.x = Math.floor(p.x);
      r.y = Math.floor(p.y);
      r.z = Math.floor(p.z);
    }
    if (o.built) r.built = true;
    if (o.platform) r.platform = true;
    if (o.axis) r.axis = o.axis;
    if (o.used) r.usedAt = this.now();
    this.save?.(this.list);
    return r;
  }

  /** A trip from the portal `from` came out of `to`: both noted, each linked to the other. */
  trip(from: PortalPlace, to: PortalPlace): void {
    const a = this.note(from.dim, from, { used: true });
    const b = this.note(to.dim, to, { used: true });
    a.link = { dim: b.dim, x: b.x, y: b.y, z: b.z };
    b.link = { dim: a.dim, x: a.x, y: a.y, z: a.z };
    this.save?.(this.list);
  }

  /**
   * The book in lines for `!portal status` (`overworld 120 64 -30 (built by me) <-> nether 15 70 -4`; `->` for a way that
   * does not lead back), each pair once,
   * the dimension the bot is in first.
   */
  lines(here: number): string[] {
    const done = new Set<PortalRecord>();
    const sorted = [...this.list].sort((a, b) => Number(b.dim === here) - Number(a.dim === here) || (b.usedAt ?? b.at) - (a.usedAt ?? a.at));
    const word = (r: PortalRecord): string => {
      const marks = [r.built ? 'built by me' : '', r.platform ? 'platform made' : ''].filter(Boolean).join(', ');
      return `${dimensionName(r.dim)} ${at(r)}${marks ? ` (${marks})` : ''}`;
    };
    const out: string[] = [];
    for (const r of sorted) {
      if (done.has(r)) continue;
      done.add(r);
      const other = r.link ? this.find(r.link.dim, r.link) : undefined;
      // `<->` only when each leads to the other (the server may link the far side back to another portal)
      if (other && !done.has(other) && other.link?.dim === r.dim && samePortal(other.link, r)) {
        done.add(other);
        out.push(`${word(r)} <-> ${word(other)}`);
      } else out.push(r.link ? `${word(r)} -> ${dimensionName(r.link.dim)} ${at(r.link)}` : `${word(r)} (not gone through yet)`);
    }
    return out;
  }
}

/** The book by task (chat/commands-portal-build.ts sets it; the quartz trip's and `!recover`'s crossings add to it). */
const books = new WeakMap<object, PortalBook>();
export function setPortalBook(task: object, book: PortalBook): void {
  books.set(task, book);
}
export function portalBookOf(task: object): PortalBook | undefined {
  return books.get(task);
}
/** PortalDeps.onTrip for a task: both portals of a crossing into its book, linked. */
export function bookTrip(task: object): (from: { dim: number; pos: { x: number; y: number; z: number } }, to: { dim: number; pos: { x: number; y: number; z: number } }) => void {
  return (from, to) => books.get(task)?.trip({ dim: from.dim, ...from.pos }, { dim: to.dim, ...to.pos });
}
