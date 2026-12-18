// Track NP1 (docs/nether.md "Portals the bot knows"): every nether portal the bot has built or gone through, on both
// sides, kept in a file beside the queue's (`<server>.json` -> `<server>.portals.json`). The `portal` / `nether_portal`
// waypoints stay the ones the trips use (one a dimension); the book keeps them all: which the bot built, which it made
// a platform for on arrival, and which portal leads to which (the last trip through it).
// Track RF31: the book is what the bot saw, not what stands now. A portal whose place is loaded with no portal block
// there (removed after the fact) is dropped from it and said as gone in `!portal status` (`check`: on the status, the
// build's preview and each column that loads). No walk goes by the book: the trips walk to the `portal` waypoint and
// look for the portal blocks there (tasks/process/portal.ts locate), else search round the bot.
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
  /** Track RF31: the `portal` waypoint before a build moved it (kept so `!portal status` lists both). */
  waypoint?: boolean | undefined;
  /** The portal the last trip through it came out of. */
  link?: PortalPlace | undefined;
  /** First seen, last used (wall-clock ms). */
  at: number;
  usedAt?: number | undefined;
}

/** Track RF33: a portal dropped as gone, with when, and whether its gone line was said. */
export interface GonePortal extends PortalPlace {
  goneAt: number;
  said?: boolean | undefined;
}

interface BookData {
  v: 1;
  portals: PortalRecord[];
  /**
   * Track RF33: the portals dropped as gone, kept in the file: after a restart a link to one is no live link again (RC33:
   * the Nether end's link to a portal dropped before the deploy showed live, never checked again).
   */
  gone?: GonePortal[];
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
      ...(r.waypoint === true ? { waypoint: true } : {}),
      ...(link ? { link } : {}),
      at: num(r.at) ? r.at : 0,
      ...(num(r.usedAt) ? { usedAt: r.usedAt } : {}),
    });
  }
  return out;
}

/** Track RF33: a file's gone portals made whole (entries with no place are dropped). */
export function bookGone(d: unknown): GonePortal[] {
  const list = (d as Partial<BookData> | undefined)?.gone;
  if (!Array.isArray(list)) return [];
  const out: GonePortal[] = [];
  for (const x of list as unknown[]) {
    const p = place(x);
    if (!p) continue;
    const g = x as Partial<GonePortal>;
    out.push({ ...p, goneAt: num(g.goneAt) ? g.goneAt : 0, ...(g.said === true ? { said: true } : {}) });
  }
  return out.slice(-GONE_KEPT);
}

/** The saved book's file data (Track RF33: with the portals dropped as gone), or an empty one (no file, unreadable: logged). */
export function loadPortalBookData(file: string | undefined, warn: (m: string) => void = () => undefined): { portals: PortalRecord[]; gone: GonePortal[] } {
  if (!file || !existsSync(file)) return { portals: [], gone: [] };
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<BookData>;
    if (d?.v === 1) return { portals: bookRecords(d), gone: bookGone(d) };
    warn(`portal book: ${file} is not a portal book (v 1): starting empty`);
  } catch (e) {
    warn(`portal book: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): starting empty`);
  }
  return { portals: [], gone: [] };
}

/** The saved book, or an empty one (no file, unreadable: logged). */
export function loadPortalBook(file: string | undefined, warn: (m: string) => void = () => undefined): PortalRecord[] {
  return loadPortalBookData(file, warn).portals;
}

/** Written atomically (a temp file, then a rename). Track RF33: with the portals dropped as gone. */
export function savePortalBook(file: string, portals: readonly PortalRecord[], gone: readonly GonePortal[] = []): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, portals: [...portals], ...(gone.length ? { gone: [...gone] } : {}) } satisfies BookData)}\n`);
  renameSync(tmp, file);
}

const at = (p: PortalPlace): string => `${p.x} ${p.y} ${p.z}`;

/** Track RF31: the cells round a record looked at for its portal blocks (blocks each way across, and up). */
export const GONE_BOX = 2;
export const GONE_UP = 3;
/** Track RF31: the portals dropped as gone that `!portal status` still says (the latest). */
export const GONE_KEPT = 4;

/** A block as `check` reads it (world BlockInfo satisfies it); undefined: not loaded. */
export type BookRead = (p: Vec3) => { name: string } | undefined;

/**
 * Track RF31: the portal recorded at `r` is gone: its cell loaded, and no portal block in the box round it (GONE_BOX
 * across, one down and GONE_UP up: the record is the lowest block of a column, a later trip's may be a column over).
 * A box with a cell not loaded is not judged (undefined).
 */
export function portalGone(read: BookRead, r: Vec3): boolean | undefined {
  if (!read(r)) return undefined;
  let unknown = false;
  for (let dx = -GONE_BOX; dx <= GONE_BOX; dx++)
    for (let dz = -GONE_BOX; dz <= GONE_BOX; dz++)
      for (let dy = -1; dy <= GONE_UP; dy++) {
        const b = read({ x: r.x + dx, y: r.y + dy, z: r.z + dz });
        if (!b) unknown = true;
        else if (b.name === 'portal') return false;
      }
  return unknown ? undefined : true;
}

export class PortalBook {
  private list: PortalRecord[];
  /** Track RF31: the portals dropped as gone (the latest last), with when. */
  private dropped: GonePortal[] = [];
  private readonly saveFn: ((portals: readonly PortalRecord[], gone: readonly GonePortal[]) => void) | undefined;
  private readonly now: () => number;

  constructor(o: { portals?: readonly PortalRecord[]; gone?: readonly GonePortal[]; save?: (portals: readonly PortalRecord[], gone: readonly GonePortal[]) => void; now?: () => number } = {}) {
    this.list = (o.portals ?? []).map((p) => ({ ...p }));
    this.dropped = (o.gone ?? []).map((g) => ({ ...g })).slice(-GONE_KEPT); // (Track RF33: kept across a restart)
    this.saveFn = o.save;
    this.now = o.now ?? (() => Date.now());
  }

  /** the book and its gone portals to the file (Track RF33: the gone ones too). */
  private readonly save = (portals: readonly PortalRecord[]): void => this.saveFn?.(portals, this.dropped);

  get portals(): readonly PortalRecord[] {
    return this.list;
  }

  /** The record of the portal at `p` in `dim` (the same portal within SAME_PORTAL_R). */
  find(dim: number, p: Vec3): PortalRecord | undefined {
    return this.list.find((r) => r.dim === dim && samePortal(r, p));
  }

  /** Track RF31: the portals dropped as gone, the latest last. */
  get gone(): readonly (PortalPlace & { goneAt: number })[] {
    return this.dropped;
  }

  /**
   * Track RF31: the records of `dim` whose place `read` shows with no portal block (portalGone) dropped from the book
   * (and saved); the ones dropped. A record not loaded is kept: only what is seen counts.
   */
  check(dim: number, read: BookRead): PortalRecord[] {
    const out: PortalRecord[] = [];
    for (const r of this.list) if (r.dim === dim && portalGone(read, r) === true) out.push(r);
    // Track RF33: a link to a place of `dim` that is no record (dropped before a restart, never one) is checked too:
    // gone, it is dropped as gone (said once by takeGone, then the link goes)
    const links: PortalPlace[] = [];
    for (const r of this.list) {
      const l = r.link;
      if (l?.dim !== dim || out.includes(r) || this.find(l.dim, l) || links.some((x) => samePortal(x, l))) continue;
      if (portalGone(read, l) === true) links.push({ dim: l.dim, x: l.x, y: l.y, z: l.z });
    }
    if (!out.length && !links.length) return out;
    this.list = this.list.filter((r) => !out.includes(r));
    for (const r of [...out, ...links]) {
      const was = this.dropped.find((g) => g.dim === r.dim && samePortal(g, r));
      this.dropped = this.dropped.filter((g) => g !== was);
      // (a link to a portal whose gone line was said already: dropped at once, not said again)
      this.dropped.push({ dim: r.dim, x: r.x, y: r.y, z: r.z, goneAt: was?.goneAt ?? this.now(), ...(was?.said ? { said: true } : {}) });
      if (was?.said) for (const q of this.list) if (q.link?.dim === r.dim && samePortal(q.link, r)) q.link = undefined;
    }
    this.dropped = this.dropped.slice(-GONE_KEPT);
    this.save(this.list);
    return out;
  }

  /** Track RF33: the links to a place of `dim` that is no record of the book (checked as `check` reads them). */
  linkPlaces(dim: number): PortalPlace[] {
    const out: PortalPlace[] = [];
    for (const r of this.list) if (r.link?.dim === dim && !this.find(r.link.dim, r.link)) out.push(r.link);
    return out;
  }

  /** Track RF31: the portals dropped as gone, in words for `!portal status` (`overworld 120 64 -30`). */
  goneLines(): string[] {
    return this.dropped.map((g) => `${dimensionName(g.dim)} ${at(g)}`);
  }

  /**
   * Track RF32: the portals dropped as gone not said yet, in words; once said, the links to them are dropped too. On the
   * Realm (check 32) the gone line came again on every `!portal status`: the Nether end's link kept the dropped portal
   * in the book's lines. Said once, the Nether end stays in the book as a portal gone through, its way unknown.
   */
  takeGone(): string[] {
    const fresh = this.dropped.filter((g) => !g.said);
    if (!fresh.length) return [];
    for (const g of fresh) g.said = true;
    for (const r of this.list) {
      const l = r.link;
      if (l && fresh.some((g) => g.dim === l.dim && samePortal(g, l))) r.link = undefined;
    }
    this.save(this.list); // (Track RF33: the said marks kept in the file too)
    return fresh.map((g) => `${dimensionName(g.dim)} ${at(g)}`);
  }

  /** A portal seen at `p` (its lowest block): added, or the record there marked; the record. */
  note(dim: number, p: Vec3, o: { built?: boolean; platform?: boolean; waypoint?: boolean; axis?: 'x' | 'z' | undefined; used?: boolean } = {}): PortalRecord {
    let r = this.find(dim, p);
    if (!r) {
      r = { dim, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: this.now() };
      this.list.push(r);
      // a portal seen again is no longer gone
      this.dropped = this.dropped.filter((g) => !(g.dim === dim && samePortal(g, r!)));
    } else if (o.built) {
      // the frame the bot built is the portal's place from now on
      r.x = Math.floor(p.x);
      r.y = Math.floor(p.y);
      r.z = Math.floor(p.z);
    }
    if (o.built) r.built = true;
    if (o.platform) r.platform = true;
    if (o.waypoint && !r.link && !r.built) r.waypoint = true;
    if (o.axis) r.axis = o.axis;
    if (o.used) r.usedAt = this.now();
    this.save(this.list);
    return r;
  }

  /** A trip from the portal `from` came out of `to`: both noted, each linked to the other. */
  trip(from: PortalPlace, to: PortalPlace): void {
    const a = this.note(from.dim, from, { used: true });
    const b = this.note(to.dim, to, { used: true });
    a.link = { dim: b.dim, x: b.x, y: b.y, z: b.z };
    b.link = { dim: a.dim, x: a.x, y: a.y, z: a.z };
    a.waypoint = undefined;
    b.waypoint = undefined;
    this.save(this.list);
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
      } else if (r.link) {
        const gone = !other && this.dropped.some((g) => g.dim === r.link!.dim && samePortal(g, r.link!));
        out.push(`${word(r)} -> ${dimensionName(r.link.dim)} ${at(r.link)}${gone ? ' (gone)' : ''}`);
      } else out.push(`${word(r)}${r.waypoint ? ' (the portal waypoint before)' : r.usedAt !== undefined ? '' : ' (not gone through yet)'}`);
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
