// Track EV1 (decision 0176, docs/home.md "The ender vault"): the idle vault chore (`autoVault`, off until a Realm check)
// and `!vault fill`'s passes. A chore step is one VaultOps.fill (skills/home/vault-ops.ts): a theme box made or topped
// up, or empty boxes put in for the bulk theme; the choice is skills/home/vault.ts nextVaultStep.
//
//   when     at home (the home area), by day, with no user job, no hostile that can reach the bot (the home chores'
//            rule, tasks/mend-threat.ts), an ender chest to hand there (the one at home, or the carried one with a Silk
//            Touch pickaxe: never left standing); never a trip: everything it takes is in the chests at home.
//   first    the ender chest never read: one open reads it (the ledger). The Silk Touch pickaxe, once (`!get
//            silk_touch_pickaxe`'s job), when none is carried and the chests at home may hold a Silk Touch book.
//   backoff  a step that did nothing waits VAULT_BACKOFF_MS; one that did something, VAULT_RETRY_MS; the kit complete,
//            VAULT_CHECK_MS between looks.
import { plural } from '../../chat/style.ts';
import type { Vec3 } from '../../connection/types.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import type { Logger } from '../../log.ts';
import type { HomeAreaLook } from '../../skills/home/reach.ts';
import { nextVaultStep, vaultComplete, type VaultAvail, type VaultCard, type VaultDiff, type VaultStep } from '../../skills/home/vault.ts';
import type { VaultPass } from '../../skills/home/vault-ops.ts';
import { usedWords } from '../../skills/home/vault-rockets.ts';
import { ROCKET } from '../../skills/fly/rockets.ts';
import { choreArea, choreHere, NOT_HERE } from '../home-area.ts';
import { choreStart, cutsPass, type ChoreThreatLine } from '../mend-threat.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus } from './manager.ts';

/** Between two looks of the chore (ms). */
export const VAULT_CHECK_MS = 60_000;
/** Between two looks while something holds the chore off (a job, the night, out of the home area). */
export const VAULT_LOOK_MS = 5_000;
/** After a step that did something. */
export const VAULT_RETRY_MS = 5_000;
/** After a step that did nothing (or the kit cannot get further from what is at home). */
export const VAULT_BACKOFF_MS = 10 * 60_000;
/** Steps `!vault fill` runs at most. */
export const VAULT_FILL_STEPS = 12;
/** The home chores' hostile range (as the rockets chore's). */
export const VAULT_THREAT = 24;

export interface VaultWork {
  diff(): VaultDiff;
  avail(): VaultAvail;
  /** Why no ender chest can be used at home now (undefined: one can). */
  enderWhy(): string | undefined;
  /** One open of the ender chest (the ledger read). */
  read(cancelled: () => boolean): Promise<{ ok: boolean; why?: string }>;
  fill(step: VaultStep, cancelled: () => boolean): Promise<VaultPass>;
  /** The Silk Touch pickaxe's job is due (none carried, a book may be at home, never tried by the chore). */
  silkDue?(): boolean;
  silk?(cancelled: () => boolean): Promise<{ ok: boolean; line: string }>;
}

export interface VaultChoreDeps {
  settings: Pick<RuntimeSettings, 'get'>;
  processes: Pick<ProcessManager, 'userProcesses'>;
  work: VaultWork;
  home(): Vec3 | undefined;
  homeArea?: () => HomeAreaLook | undefined;
  position(): Vec3 | undefined;
  isDay(): boolean;
  threat(): ChoreThreatLine;
  idle?(): boolean;
  cancel(): void;
  afterJob?(): void;
  log?: Logger;
  now?: () => number;
}

/** What one pass of the chore (or of `!vault fill`) did. */
export interface VaultRun {
  steps: VaultPass[];
  /** Why it stopped. */
  why: string;
  read?: boolean;
  silk?: string;
  interrupted?: boolean;
}

/** `made the emergency box (87 items)`, `put in 1 empty box` (chat stays short: the log has each item, VaultOps.fill). */
export function passWords(p: VaultPass): string {
  const n = Object.values(p.moved).reduce((a, v) => a + Math.max(0, v), 0);
  if (p.step.kind === 'bulk') return p.ok ? `put in ${plural(n, 'empty box', 'empty boxes')}` : `putting in empty boxes failed: ${p.why ?? 'no reason'}`;
  const what = `${p.step.kind === 'make' ? 'made' : 'topped up'} the ${p.step.theme} box`;
  if (!p.ok) return `${what.replace(/^(made|topped up)/, (w) => (w === 'made' ? 'making' : 'topping up'))} failed: ${p.why ?? 'no reason'}`;
  // Track RF47: rockets crafted for the box: `made 144 rockets for the rockets box (48 paper, 48 gunpowder)`
  const m = p.made;
  if (m && m.n > 0) {
    const crafted = plural(m.n, m.item === ROCKET ? 'rocket' : m.item);
    const from = usedWords(m.used, m.cane);
    const inBox = p.moved[m.item] ?? 0;
    // the short line only when what went in is just the crafted ones (else the items in and what was made)
    return n === inBox && inBox === m.n ? `made ${crafted} for the ${p.step.theme} box (${from})` : `${what} (${plural(n, 'item')}; made ${crafted} from ${from})`;
  }
  return `${what}${n ? ` (${plural(n, 'item')})` : ''}`;
}

/** Up to `max` steps of the vault (`!vault fill`, the chore's pass: one step). */
export async function runVault(w: VaultWork, cancelled: () => boolean, max: number, o: { silk?: boolean } = {}): Promise<VaultRun> {
  const out: VaultRun = { steps: [], why: '' };
  const usable = w.enderWhy();
  if (usable) return { ...out, why: usable };
  if (w.diff().readAt <= 0) {
    const r = await w.read(cancelled);
    if (cancelled()) return { ...out, why: 'interrupted', interrupted: true };
    out.read = r.ok;
    if (!r.ok) return { ...out, why: `my ender chest did not open (${r.why ?? 'no reason'})` };
  }
  if (o.silk && w.silkDue?.() && w.silk) {
    const s = await w.silk(cancelled);
    if (cancelled()) return { ...out, why: 'interrupted', interrupted: true };
    out.silk = s.line;
  }
  for (let i = 0; i < max; i++) {
    const d = w.diff();
    if (vaultComplete(d)) return { ...out, why: 'the vault holds the whole kit' };
    const n = nextVaultStep(d, w.avail());
    if (!n.step) return { ...out, why: n.why };
    const p = await w.fill(n.step, cancelled);
    out.steps.push(p);
    if (cancelled() || p.interrupted) return { ...out, why: 'interrupted', interrupted: true };
    if (!p.ok) return { ...out, why: p.why ?? 'the step failed' };
  }
  return { ...out, why: `${plural(max, 'step')} done` };
}

/** The idle vault chore (see the file comment). */
export class VaultChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'vault';
  private job: Promise<void> | undefined;
  private lastCheck = -Infinity;
  /** No new attempt before this time (ms, deps.now()). */
  nextTry = -Infinity;
  /** The Silk Touch pickaxe's job was tried once by the chore. */
  silkTried = false;
  readonly stats = { checks: 0, started: 0, finished: 0, steps: 0 };
  last: VaultRun | undefined;
  /** Why the last check did not start (status). */
  lastWhy = '';
  private readonly now: () => number;
  private readonly d: VaultChoreDeps;

  constructor(d: VaultChoreDeps) {
    super();
    this.d = d;
    this.persistent = true;
    this.now = d.now ?? (() => performance.now());
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.job !== undefined;
  }

  override wants(): boolean {
    if (this.job) return this.d.isDay() && !cutsPass(this.d.threat());
    const now = this.now();
    if (now < this.nextTry || now - this.lastCheck < VAULT_LOOK_MS) return false;
    this.lastCheck = now;
    const d = this.d;
    if (!d.settings.get('autoVault')) return false;
    if (!d.isDay() || d.processes.userProcesses().length > 0 || !(d.idle?.() ?? true)) return false;
    const home = d.home();
    if (!home) {
      this.lastWhy = 'no home set';
      return false;
    }
    const w = d.work;
    const diff = w.diff();
    const silk = !this.silkTried && (w.silkDue?.() ?? false);
    const due = diff.readAt <= 0 || silk || (!vaultComplete(diff) && nextVaultStep(diff, w.avail()).step !== undefined);
    if (!due) {
      // (Track RF42: a hostile's `not now` gives way: it holds nothing back while nothing is due; on the Realm it named a
      // drowned killed long before)
      if (!this.lastWhy.startsWith(NOT_HERE)) this.lastWhy = vaultComplete(diff) ? 'the vault holds the whole kit' : nextVaultStep(diff, w.avail()).why;
      this.nextTry = now + VAULT_CHECK_MS;
      return false;
    }
    const here = choreHere(choreArea(d.homeArea?.(), home, d.position(), d.settings), this.lastWhy, true);
    this.lastWhy = here.why;
    if (here.said) d.log?.info(`vault chore: ${here.said}`);
    if (!here.here) return false;
    const hold = choreStart(d.threat(), this.lastWhy);
    this.lastWhy = hold.why;
    if (hold.said) d.log?.info(`vault chore: ${hold.said}`);
    if (!hold.start) return false;
    const usable = w.enderWhy();
    if (usable) {
      this.lastWhy = usable;
      this.nextTry = now + VAULT_BACKOFF_MS;
      return false;
    }
    this.stats.checks++;
    this.lastWhy = '';
    return true;
  }

  protected run(t: number): void {
    // (a resumed pass starts again: the step it was in stopped with the token)
    const silk = !this.silkTried && (this.d.work.silkDue?.() ?? false);
    if (silk) this.silkTried = true;
    this.stats.started++;
    const cancelled = (): boolean => t !== this.token;
    const job: Promise<void> = runVault(this.d.work, cancelled, 1, { silk }).then(
      (r) => this.end(job, r, cancelled()),
      (err: unknown) => {
        this.d.log?.warn(`vault chore: ${err instanceof Error ? err.message : String(err)}`);
        this.end(job, { steps: [], why: 'error' }, cancelled());
      },
    );
    this.job = job;
  }

  private end(job: Promise<void>, r: VaultRun, cancelled: boolean): void {
    if (this.job !== job) return;
    if (cancelled || r.interrupted) return;
    this.job = undefined;
    this.last = r;
    this.stats.finished++;
    this.stats.steps += r.steps.length;
    const did = r.steps.some((s) => s.ok) || r.read === true || r.silk !== undefined;
    this.nextTry = this.now() + (did ? VAULT_RETRY_MS : VAULT_BACKOFF_MS);
    if (!did) this.lastWhy = r.why;
    const words = [...(r.read ? ['read my ender chest'] : []), ...(r.silk ? [r.silk] : []), ...r.steps.map(passWords)];
    this.d.log?.info(`vault chore: ${words.join('; ') || r.why}${did ? '' : '; next look in 10 min'}`);
    this.d.afterJob?.();
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.job = undefined;
  }

  behaviour(): string {
    return this.job ? 'filling my ender vault (auto)' : 'vault (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

/** The vault's parts a task reaches (chat/commands-vault.ts sets them; commands-fly.ts asks the rocket refill). */
export interface VaultControl {
  chore?: VaultChore;
  /**
   * Track EV1: rockets out of the vault's rocket box for a flight short of `need` at hand: how many came (0: no rocket
   * box, no ender chest to hand here, or stopped).
   */
  rockets(need: number, alive: () => boolean): Promise<number>;
  /** The panel's card (the Storage view). */
  card?(): VaultCard;
}

const controls = new WeakMap<object, VaultControl>();

export function setVaultControl(task: object, c: VaultControl): void {
  controls.set(task, c);
}

export function vaultControlOf(task: object | undefined): VaultControl | undefined {
  return task ? controls.get(task) : undefined;
}
