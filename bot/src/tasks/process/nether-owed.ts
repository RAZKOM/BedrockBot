// Track RF19 (decision 0041 addendum "The quartz trip", docs/dev/nether.md "The quartz trip"): the items a
// trip to the Nether put into the chests at home (the elytra not mended, point 7) are owed back until they are carried
// again. The trip takes them back at its own end when it can (tasks/process/nether-trip.ts, the `fetch` step, and every
// end in the overworld with the body still its own); what it could not take back (a stop, a death, an end in the Nether,
// the chests out of reach, a restart in between) stays on this note, kept in a file beside the queue's
// (`<server>.parked.json`), and the return chore takes it back the next time the bot is at home and idle.
//
// RC19: the chore's trip parked the real elytra, a typed `!mend` cut the trip's walk to the portal, the trip ended
// `failed` before its fetch step and the bot flew with no elytra for 46 minutes (`no elytra; spares: 2 at home`).
//
//   OwedLedger     the note: add (parked), settle (carried again), the file kept in step
//   ParkedReturn   (auto, PRIORITY.chore) in the overworld, no command, nothing else at work: the owed items out of the
//                  chests at home, the very items (their wear, enchantments, given name). Track RF21: from out of the
//                  chests' reach it walks home first (within OWED_WALK_MAX), and `!stop`'s quiet does not hold it (RC21:
//                  a `!mend stop` 39 off and a `!stop` left the real elytra in a home chest for minutes)
//
// Track PF1: the trips' memory (tasks/nether-trip.ts PortalMemory: the last trip's end, each portal's history and its
// mined-out ends in a row) is kept the same way, in `<server>.trips.json` (tripsFileOf, loadTripsFile, saveTripsFile).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { silentLogger, type Logger } from '../../log.ts';
import { plural } from '../../core/style.ts';
import type { ItemStack } from '../../world/types.ts';
import { portalMemoryData, sameStack, stackId, type PortalMemoryData, type StackId } from '../nether-trip.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus } from './manager.ts';

/** One item owed back: what it is and when it was parked (wall-clock ms). */
export interface OwedItem {
  id: StackId;
  at: number;
}

/** The file's data. */
export interface OwedData {
  v: 1;
  items: OwedItem[];
}

/** Where the note is kept: beside the queue's file (`<server>.json` -> `<server>.parked.json`); undefined: memory only. */
export function owedFileOf(queueFile: string | undefined): string | undefined {
  return queueFile ? queueFile.replace(/\.json$/, '') + '.parked.json' : undefined;
}

/** Track PF1: where the trips' memory is kept: beside the queue's file (`<server>.json` -> `<server>.trips.json`). */
export function tripsFileOf(queueFile: string | undefined): string | undefined {
  return queueFile ? queueFile.replace(/\.json$/, '') + '.trips.json' : undefined;
}

/** Track PF1: the saved trips' memory, or none (no file, unreadable: logged). */
export function loadTripsFile(file: string | undefined, warn: (m: string) => void = () => undefined): PortalMemoryData | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as { v?: unknown };
    if (d?.v === 1) return portalMemoryData(d);
    warn(`nether trip: ${file} is not a trips file (v 1): no past trips`);
  } catch (e) {
    warn(`nether trip: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): no past trips`);
  }
  return undefined;
}

/** Track PF1: written atomically (a temp file, then a rename). */
export function saveTripsFile(file: string, data: PortalMemoryData): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data)}\n`);
  renameSync(tmp, file);
}

/** A file's items made whole (an old or hand-edited file: entries with no name are dropped). */
export function owedItems(d: unknown): OwedItem[] {
  const items = (d as Partial<OwedData> | undefined)?.items;
  if (!Array.isArray(items)) return [];
  const out: OwedItem[] = [];
  for (const x of items as unknown[]) {
    const it = x as Partial<OwedItem> | undefined;
    if (!it?.id || typeof it.id.name !== 'string' || it.id.name === '') continue;
    out.push({ id: stackId(it.id), at: typeof it.at === 'number' && Number.isFinite(it.at) ? it.at : 0 });
  }
  return out;
}

/** The saved note, or none (no file, unreadable: logged). */
export function loadOwedFile(file: string | undefined, warn: (m: string) => void = () => undefined): OwedItem[] {
  if (!file || !existsSync(file)) return [];
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<OwedData>;
    if (d?.v === 1) return owedItems(d);
    warn(`nether trip: ${file} is not a parked-items file (v 1): nothing owed`);
  } catch (e) {
    warn(`nether trip: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): nothing owed`);
  }
  return [];
}

/** Written atomically (a temp file, then a rename). */
export function saveOwedFile(file: string, items: readonly OwedItem[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ v: 1, items: [...items] } satisfies OwedData)}\n`);
  renameSync(tmp, file);
}

/** `the elytra`, `2 elytra`, `the elytra and 1 diamond_sword`. */
export function owedWords(ids: readonly StackId[]): string {
  const by = new Map<string, number>();
  for (const id of ids) by.set(id.name, (by.get(id.name) ?? 0) + 1);
  return [...by].map(([name, n]) => (n === 1 ? `the ${name}` : `${n} ${name}`)).join(' and ');
}

/**
 * Track RF34: the line of what stays in the chests at home, its verb and pronoun by how many (RC34: `3 elytra stays in
 * the chests at home: I take it back first`). `now`: taken back first, else when home.
 */
export function owedStays(ids: readonly StackId[], now: boolean): string {
  const many = ids.length > 1;
  return `${owedWords(ids)} ${many ? 'stay' : 'stays'} in the chests at home${now ? `: I take ${many ? 'them' : 'it'} back first` : ' (taken back when I am home)'}`;
}

/**
 * The note of the items owed back. `save`: called with the items after each change (the file); `now`: wall-clock ms.
 */
export class OwedLedger {
  private list: OwedItem[];
  private readonly save: ((items: readonly OwedItem[]) => void) | undefined;
  private readonly now: () => number;

  constructor(o: { items?: readonly OwedItem[]; save?: (items: readonly OwedItem[]) => void; now?: () => number } = {}) {
    this.list = [...(o.items ?? [])];
    this.save = o.save;
    this.now = o.now ?? (() => Date.now());
  }

  get items(): readonly OwedItem[] {
    return this.list;
  }

  /** What is owed, as items. */
  ids(): StackId[] {
    return this.list.map((x) => x.id);
  }

  /** These items were parked: owed back. */
  add(ids: readonly StackId[]): void {
    if (ids.length === 0) return;
    const at = this.now();
    for (const id of ids) this.list.push({ id: stackId(id), at });
    this.save?.(this.list);
  }

  /** These items are carried again (one entry each, the very item): no longer owed. Returns how many were settled. */
  settle(ids: readonly StackId[]): number {
    let n = 0;
    for (const id of ids) {
      const i = this.list.findIndex((x) => sameStack(x.id, id));
      if (i < 0) continue;
      this.list.splice(i, 1);
      n++;
    }
    if (n > 0) this.save?.(this.list);
    return n;
  }

  /** Forget every entry (given up: not in the chests at home any more). */
  clear(): void {
    if (this.list.length === 0) return;
    this.list = [];
    this.save?.(this.list);
  }
}

/**
 * The owed items now carried or worn (each slot counted once): an owner who gave the elytra back by hand, or `!elytra`
 * that took it out of the chests, settles the note with no walk.
 */
export function carriedOwed(owed: readonly StackId[], have: readonly (ItemStack | null)[]): StackId[] {
  const used = new Set<number>();
  const out: StackId[] = [];
  for (const id of owed) {
    const i = have.findIndex((s, j) => !used.has(j) && !!s && s.count > 0 && sameStack(s, id));
    if (i < 0) continue;
    used.add(i);
    out.push(id);
  }
  return out;
}

/**
 * Track RF33: the items owed, one group per identity (sameStack: name, wear, enchantments, prior work, given name), each
 * with how many of it are owed. Two items of one identity cannot be told apart, so either is the one parked.
 */
export function owedGroups(ids: readonly StackId[]): { id: StackId; n: number }[] {
  const out: { id: StackId; n: number }[] = [];
  for (const id of ids) {
    const g = out.find((x) => sameStack(x.id, id));
    if (g) g.n++;
    else out.push({ id: stackId(id), n: 1 });
  }
  return out;
}

/** Track RF33: what fetchOwed takes from the chests at home (supply.ts Supply's loose and ensure). */
export interface OwedSupply {
  loose(name: string): number;
  ensure(name: string, n: number, opts: { home: true; boxes: false; cancelled: () => boolean; pick: { accept: (st: ItemStack) => boolean } }): Promise<{ loose: number }>;
}

/**
 * RC16 fault 2, Track RF33: the very items owed out of the chests at home, exactly as many of each identity as are owed;
 * how many came. One take per identity: RC33's single take of 3 elytra accepted any stack like any of them, and with two
 * spares of the parked spares' identity already in the chest it took those and the two parked spares, leaving the parked
 * Mending elytra there (`2 elytra taken back; still owed: the elytra`), then took it too (4 carried, the chest's spares 1).
 */
export async function fetchOwed(s: OwedSupply, items: readonly StackId[], cancelled: () => boolean): Promise<number> {
  let got = 0;
  for (const g of owedGroups(items)) {
    if (cancelled()) break;
    const before = s.loose(g.id.name);
    const r = await s.ensure(g.id.name, before + g.n, { home: true, boxes: false, cancelled, pick: { accept: (st) => sameStack(st, g.id) } });
    got += Math.max(0, Math.min(g.n, r.loose - before));
  }
  return got;
}

/** The chore looks at most this often (ms). */
const CHECK_MS = 1000;
/** After a take that brought nothing back, the next try waits this long (ms). */
export const OWED_RETRY_MS = 2 * 60_000;
/** Takes in a row that brought nothing back before the note is given up (the chests do not hold the items any more). */
export const OWED_TRIES = 5;
/**
 * Track RF21: from out of the chests' reach the chore walks home for what is owed from at most this far (blocks, level;
 * pve.ts JOB_HOME_MAX's bound: a far site is left to the owner, and the chore takes it back the next time the bot is home).
 */
export const OWED_WALK_MAX = 256;

export interface ParkedReturnDeps {
  ledger: OwedLedger;
  processes: Pick<ProcessManager, 'userProcesses'> & Partial<Pick<ProcessManager, 'active' | 'quietHeld'>>;
  /** The body is in the overworld. */
  overworld(): boolean;
  /** The chests at home are in reach (the home logistics' inReach). */
  homeIn(): boolean;
  /** Track RF21: blocks (level) from the body to home; undefined: no home or no position. */
  homeDistance?(): number | undefined;
  /** Track RF21: walk home into the chests' reach; true when it is in reach after the walk. */
  walkHome?(cancelled: () => boolean): Promise<boolean>;
  /** Nothing holds the body (a fight, a respawn, a test save, a `!mend` job, a trip under way). */
  idle?(): boolean;
  /** A hostile near that keeps a chore off (its line), or undefined. */
  threat?(): string | undefined;
  /** The inventory and the armour worn (the note settled by what is carried). */
  have(): readonly (ItemStack | null)[];
  /** Take these very items out of the chests at home; how many came. */
  fetch(ids: readonly StackId[], cancelled: () => boolean): Promise<number>;
  /** Stop the walk and the take under way. */
  cancel(): void;
  now?(): number;
  log?: Logger;
}

/**
 * The return chore (auto, PRIORITY.chore, always on: the items are the bot's own kit): see the file comment. Registered
 * once; never done.
 */
export class ParkedReturn extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'parked-return';
  /** Track RF21: the flight kit owed outranks `!stop`'s quiet (never a command: it stays under them). */
  readonly outranksQuiet = true;
  private lastCheck = -Infinity;
  /** No new take before this time (ms). */
  nextTry = -Infinity;
  /** Takes in a row that brought nothing back. */
  misses = 0;
  private busy = false;
  readonly stats = { takes: 0, back: 0, settled: 0, given: 0 };
  private readonly d: ParkedReturnDeps;
  private readonly log: Logger;

  constructor(d: ParkedReturnDeps) {
    super();
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.persistent = true;
  }

  private now(): number {
    return (this.d.now ?? (() => performance.now()))();
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  /** Settle what is carried again; true while something is still owed. */
  private settleCarried(): boolean {
    const owed = this.d.ledger.ids();
    if (owed.length === 0) return false;
    const back = carriedOwed(owed, this.d.have());
    if (back.length > 0) {
      const n = this.d.ledger.settle(back);
      this.stats.settled += n;
      this.misses = 0;
      this.log.info(`nether trip: ${owedWords(back)} left at home by a trip is carried again: nothing more to take back${this.d.ledger.items.length ? ` but ${owedWords(this.d.ledger.ids())}` : ''}`);
    }
    return this.d.ledger.items.length > 0;
  }

  override wants(): boolean {
    if (this.busy) return true;
    const now = this.now();
    if (now - this.lastCheck < CHECK_MS || now < this.nextTry) return false;
    this.lastCheck = now;
    if (!this.settleCarried()) return false;
    const d = this.d;
    if (!d.overworld() || d.processes.userProcesses().length > 0 || !(d.idle?.() ?? true) || d.threat?.()) return false;
    if (!d.homeIn() && !this.walkable()) return false;
    const other = d.processes.active;
    if (other && other !== this && !(other.idle?.() ?? false)) return false;
    this.busy = true;
    return true;
  }

  /** Track RF21: out of the chests' reach, a walk home for what is owed would be made (a walk, within OWED_WALK_MAX). */
  private walkable(): boolean {
    const far = this.d.homeDistance?.();
    return this.d.walkHome !== undefined && far !== undefined && far <= OWED_WALK_MAX;
  }

  /**
   * Track RF21: what `!stop`'s reply says of the items owed (RC21: the reply and the job's end line said nothing of the
   * elytra a stopped trip left at home), or undefined when nothing is owed.
   */
  note(): string | undefined {
    const ids = this.d.ledger.ids();
    if (ids.length === 0) return undefined;
    const now = this.d.overworld() && (this.d.homeIn() || this.walkable()) && !(this.d.processes.quietHeld?.(this) ?? false);
    return owedStays(ids, now);
  }

  protected run(t: number): void {
    const ids = this.d.ledger.ids();
    if (ids.length === 0) {
      this.busy = false;
      this.yieldControl();
      return;
    }
    this.stats.takes++;
    void this.take(t, ids);
  }

  /** Track RF21: the walk home first when the chests are out of reach, then the take. */
  private async take(t: number, ids: readonly StackId[]): Promise<void> {
    const cancelled = (): boolean => t !== this.token;
    if (!this.d.homeIn() && this.d.walkHome) {
      const far = this.d.homeDistance?.();
      this.log.info(`nether trip: walking home for ${owedWords(ids)} a trip left in the chests there${far !== undefined ? ` (${plural(Math.round(far), 'block')})` : ''}`);
      let ok = false;
      try {
        ok = await this.d.walkHome(cancelled);
      } catch (e) {
        this.log.warn(`nether trip: the walk home for what a trip left there failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (cancelled()) return;
      if (!ok || !this.d.homeIn()) {
        // (no miss: the items are still at home; the walk is tried again later)
        this.busy = false;
        this.nextTry = this.now() + OWED_RETRY_MS;
        this.log.info(`nether trip: the walk home for ${owedWords(ids)} did not get there; again in ${Math.round(OWED_RETRY_MS / 60_000)} min`);
        this.yieldControl();
        return;
      }
    }
    this.log.info(`nether trip: taking ${owedWords(ids)} a trip left at home back out of the chests`);
    void this.d.fetch(ids, cancelled).then(
      (n) => {
        if (t !== this.token) return;
        this.end(ids, n);
      },
      (e: unknown) => {
        if (t !== this.token) return;
        this.log.warn(`nether trip: the take of what a trip left at home failed: ${e instanceof Error ? e.message : String(e)}`);
        this.end(ids, 0);
      },
    );
  }

  private end(ids: readonly StackId[], n: number): void {
    this.busy = false;
    // (the very items now carried settle the note; a count with none of them carried settles nothing)
    const back = carriedOwed(ids, this.d.have());
    const settled = this.d.ledger.settle(back);
    this.stats.back += settled;
    if (settled > 0) {
      this.misses = 0;
      this.nextTry = this.now() + CHECK_MS;
      this.log.info(`nether trip: ${owedWords(back)} taken back out of the chests at home${this.d.ledger.items.length ? `; still owed: ${owedWords(this.d.ledger.ids())}` : ''}`);
    } else {
      this.misses++;
      if (this.misses >= OWED_TRIES) {
        this.stats.given += this.d.ledger.items.length;
        this.log.warn(`nether trip: ${owedWords(this.d.ledger.ids())} left at home by a trip not found in the chests in ${plural(this.misses, 'take')}: no longer looked for`);
        this.d.ledger.clear();
        this.misses = 0;
      } else {
        this.nextTry = this.now() + OWED_RETRY_MS;
        this.log.info(`nether trip: the chests at home gave none of ${owedWords(ids)} back (${n} came; take ${this.misses} of ${OWED_TRIES}); again in ${Math.round(OWED_RETRY_MS / 60_000)} min`);
      }
    }
    this.yieldControl();
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.busy = false;
  }

  /** What is owed back now, each with its wear (`!elytra status` says a parked elytra as the bot's own, never as a spare). */
  owed(): StackId[] {
    return this.d.ledger.ids();
  }

  behaviour(): string {
    return this.busy ? `taking ${owedWords(this.d.ledger.ids())} a Nether trip left at home back` : 'parked-return (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}
