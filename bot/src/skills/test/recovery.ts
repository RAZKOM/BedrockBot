// decision 0075: putting the bot back for the next run, behind `testMode` (default off).
//
//   restore(start)   between runs and after a death: health and food back (/effect instant_health, saturation), the kit
//                    back (kit.ts planKit: /replaceitem, /give, a fresh elytra for a worn one), then /tp to the run's
//                    start and the wait until the body is there, the chunks around it are in and it stands
//                    (Track M14: `keepHealth` / `keepFood` leave either as it is)
//   setVitals()      Track M14, `!test mobs ... health N food N`: the food, then the health, brought down to a value
//                    (VITALS_NOTE: by hunger and by /damage with a cause the armour does not take)
//   heal()           in a run, below TEST_LIMITS.healBelow (series.ts): /effect instant_health (at most every HEAL_GAP_MS)
//   Recovery         the death path: death -> respawn (tasks/respawn.ts presses the button as always) -> restore at the
//                    series' start (or the kit alone outside a series) -> idle
//
// With testMode off nothing here runs: no command is sent, the after-respawn hook returns at once and the afk task's home
// return goes as before. With testMode on but no rights (ops.ts) the bot says NEEDS_OP once per death and sends nothing.
// While a series runs the recovery owns the respawn: the afk task's walk home is skipped (respawnClaimed, read by
// tasks/registry.ts), so the walk home and the /tp never race.
import type { Vec3 } from '../../connection/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { chooseFood, wantsToEat } from '../survival/eat.ts';
import { resultText, type CommandResult } from './command.ts';
import { planKit, type KitEntry, type KitView } from './kit.ts';
import { NEEDS_OP, type OpStatus } from './ops.ts';

/** Two heals at least this far apart. */
export const HEAL_GAP_MS = 3000;
/** The body must reach the /tp target within this long. */
export const TP_WAIT_MS = 10_000;
/** After the /tp: chunks around the target and standing still, at most this long. */
export const SETTLE_MS = 15_000;
/** Within this distance (blocks) of the /tp target counts as there. */
export const TP_NEAR = 1.5;

const HEAL = ['/effect @s instant_health 1 4 true', '/effect @s saturation 1 4 true'];

/**
 * Track M14 (rc11 W13): the health is brought down by `/damage @s N <cause>` with the causes armour and Protection do not
 * take, tried in this order and kept once one lands in full (on the Realm `/damage @s 12` with no cause took 1.3 through
 * the armour, instant damage II 4.3 to 5 through Protection); each step is measured and the rest asked again, so a
 * cause that is cut still gets there in more steps.
 */
export const VITALS_CAUSES: readonly string[] = ['override', 'void', 'starve', 'magic'];
/** steps at most for the food and for the health each. */
export const VITALS_STEPS = 12;
/** the wait after a /damage (the hurt time is 10 ticks) and after a hunger burst (it lasts 1 s), ms. */
const DAMAGE_WAIT_MS = 700;
const HUNGER_WAIT_MS = 1300;

export interface VitalsResult {
  ok: boolean;
  /** the health and food reached (`health 6.2, food 4`) and how (`damage override x2`). */
  steps: string[];
  why?: string;
  health?: number;
  food?: number;
}

// ---- the claim on the respawn (read by tasks/registry.ts's after-respawn walk home) -----------------------------------

const claims = new WeakMap<object, Map<string, () => boolean>>();

/**
 * The test harness of `task` handles respawns now: the afk task's walk home after a respawn is skipped. more
 * than one owner may claim (`by`: the test harness, the obtain job's walk back to a death spot); any one that owns it
 * now holds the walk home and the chores.
 */
export function claimRespawn(task: object, owns: () => boolean, by = 'test'): void {
  let m = claims.get(task);
  if (!m) claims.set(task, (m = new Map<string, () => boolean>()));
  m.set(by, owns);
}

export function respawnClaimed(task: object): boolean {
  for (const owns of claims.get(task)?.values() ?? []) {
    try {
      if (owns()) return true;
    } catch {
      // a broken claim owns nothing
    }
  }
  return false;
}

// ---- restore -----------------------------------------------------------------------------------------------------------

export interface HarnessPorts {
  run(command: string): Promise<CommandResult>;
  /** Feet position (the input loop's), undefined when not known. */
  position(): Vec3 | undefined;
  health(): number | undefined;
  food(): number | undefined;
  onGround(): boolean;
  gliding(): boolean;
  /** What the bot carries (kit.ts kitView of the inventory model). */
  view(): KitView;
  /** Wait for the chunks around the body (world.waitForChunks), resolves on timeout too. */
  waitChunks(timeoutMs: number): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log: Logger;
}

export interface RestoreResult {
  ok: boolean;
  /** What was done: `healed`, `kit: elytra +1, firework_rocket +40`, `tp 10 -60 3 (1.2 s)`. */
  steps: string[];
  /** Why it failed (a refused command, no arrival). */
  why?: string;
  commands: number;
}

export const fmtCell = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export class Harness {
  private readonly p: HarnessPorts;
  private lastHeal = -Infinity;

  constructor(p: HarnessPorts) {
    this.p = p;
  }

  /** `/tp @s` to the centre of a feet cell. */
  static tpCommand(cell: Vec3): string {
    return `/tp @s ${Math.floor(cell.x) + 0.5} ${Math.floor(cell.y)} ${Math.floor(cell.z) + 0.5}`;
  }

  /** Health in a run fell low: instant health now (at most every HEAL_GAP_MS). True when a heal was sent and taken. */
  async heal(): Promise<boolean> {
    const t = this.p.now();
    if (t - this.lastHeal < HEAL_GAP_MS) return false;
    this.lastHeal = t;
    const r = await this.p.run(HEAL[0]!);
    return r.ok;
  }

  /**
   * Health and food back, the kit back, then the /tp to `start` (when given) and the settle there. Track M14: `keepHealth`
   * sends no instant_health, `keepFood` no saturation (the run starts at what the bot has).
   */
  async restore(start: Vec3 | undefined, kit: readonly KitEntry[] | undefined, elytraMin: number, opts: { keepHealth?: boolean; keepFood?: boolean } = {}): Promise<RestoreResult> {
    const steps: string[] = [];
    let commands = 0;
    const send = async (c: string): Promise<CommandResult> => {
      commands++;
      return this.p.run(c);
    };
    const failed = (why: string): RestoreResult => ({ ok: false, steps, why, commands });
    // both when either is short (as before), less what is kept
    const short = (this.p.health() ?? 0) < 20 || (this.p.food() ?? 0) < 20;
    const heal = short ? HEAL.filter((_c, i) => (i === 0 ? !opts.keepHealth : !opts.keepFood)) : [];
    if (heal.length) {
      for (const c of heal) {
        const r = await send(c);
        if (!r.ok) return failed(`${c}: ${resultText(r)}`);
      }
      this.lastHeal = this.p.now();
      steps.push(heal.length === 2 ? 'healed' : heal[0] === HEAL[0] ? 'healed (food kept)' : 'fed (health kept)');
    }
    const plan = planKit(kit ?? [], this.p.view(), { elytraMin });
    for (const c of plan.commands) {
      const r = await send(c);
      if (!r.ok) return failed(`${c}: ${resultText(r)}`);
    }
    if (plan.notes.length) steps.push(`kit: ${plan.notes.join(', ')}`);
    if (!start) return { ok: true, steps, commands };
    const target = { x: Math.floor(start.x) + 0.5, y: Math.floor(start.y), z: Math.floor(start.z) + 0.5 };
    const t0 = this.p.now();
    const r = await send(Harness.tpCommand(start));
    if (!r.ok) return failed(`tp: ${resultText(r)}`);
    // the body follows the server's move_player (the input loop takes the teleport)
    for (;;) {
      const here = this.p.position();
      if (here && dist(here, target) <= TP_NEAR) break;
      if (this.p.now() - t0 > TP_WAIT_MS) return failed(`tp: still at ${here ? fmtCell(here) : '?'} after ${TP_WAIT_MS / 1000} s`);
      await this.p.sleep(100);
    }
    await this.p.waitChunks(SETTLE_MS);
    for (let i = 0; i < 50 && !(this.p.onGround() && !this.p.gliding()); i++) await this.p.sleep(100);
    steps.push(`tp ${fmtCell(start)} (${((this.p.now() - t0) / 1000).toFixed(1)} s)`);
    return { ok: true, steps, commands };
  }

  /**
   * Track M14: the food, then the health, down to the asked values (each only when it is over them): the food by `hunger`
   * bursts of a second (its saturation first, then about one food point a burst near the end), the health by /damage with
   * VITALS_CAUSES (whole points, the rest under 1 left). The food first: a full food bar heals the health back.
   */
  async setVitals(t: { health?: number; food?: number }): Promise<VitalsResult> {
    const steps: string[] = [];
    const failed = (why: string): VitalsResult => ({ ok: false, steps, why });
    if (t.food !== undefined) {
      const goal = t.food;
      // the bot eats under 18 whatever it carries (skills/survival/eat.ts wantsToEat): a lower food cannot hold while it
      // has something to eat, it is eaten back during the bursts (bds-pve: food 9 after 12 bursts with bread carried)
      const state = { food: goal, health: t.health ?? this.p.health() ?? 20 };
      const meal = wantsToEat(state) ? chooseFood(this.p.view().slots, state) : undefined;
      if (meal) return failed(`it carries ${meal.name} and eats under food 18: take its food out first, or ask food 18 or more`);
      const start = this.p.food() ?? 20;
      let bursts = 0;
      for (let i = 0; i < VITALS_STEPS; i++) {
        const now = this.p.food();
        if (now === undefined) return failed('the food is not known');
        const need = now - goal;
        if (need <= 0) break;
        // saturation first (the food does not move): the strongest burst; then about one point a second for each needed
        const level = now >= start ? 255 : Math.max(0, Math.min(255, Math.round(40 * need) - 1));
        const r = await this.p.run(`/effect @s hunger 1 ${level} true`);
        if (!r.ok) return failed(`hunger: ${resultText(r)}`);
        bursts++;
        await this.p.sleep(HUNGER_WAIT_MS);
      }
      const f = this.p.food();
      if (f === undefined || f > goal) return failed(`the food at ${f ?? '?'} after ${bursts} hunger bursts (asked ${goal})`);
      steps.push(`food ${f} (${bursts} hunger burst${bursts === 1 ? '' : 's'})`);
    }
    if (t.health !== undefined) {
      const goal = t.health;
      const causes = [...VITALS_CAUSES];
      let cause = 0;
      let sent = 0;
      for (let i = 0; i < VITALS_STEPS && cause < causes.length; i++) {
        const before = this.p.health();
        if (before === undefined) return failed('the health is not known');
        const amount = Math.floor(before - goal);
        if (amount < 1) break;
        const c = causes[cause]!;
        const r = await this.p.run(`/damage @s ${amount} ${c}`);
        sent++;
        if (!r.ok) {
          cause++; // this server does not know the cause: the next one
          continue;
        }
        await this.p.sleep(DAMAGE_WAIT_MS);
        const after = this.p.health() ?? before;
        // a cause the armour cut (less than 9 tenths landed): the next one for the rest, this one kept when none is better
        if (before - after < amount * 0.9 && cause < causes.length - 1) cause++;
      }
      const h = this.p.health();
      if (h === undefined || h >= goal + 1) return failed(`the health at ${h?.toFixed(1) ?? '?'} after ${sent} /damage (asked ${goal})`);
      steps.push(`health ${h.toFixed(1)} (${sent} /damage, ${causes[Math.min(cause, causes.length - 1)]})`);
    }
    return { ok: true, steps, ...(this.p.health() !== undefined ? { health: this.p.health()! } : {}), ...(this.p.food() !== undefined ? { food: this.p.food()! } : {}) };
  }
}

// ---- the death path ----------------------------------------------------------------------------------------------------

export type RecoveryPhase = 'idle' | 'dead' | 'recovering' | 'refused' | 'failed';

export type RecoveryEvent =
  | { kind: 'death' }
  | { kind: 'respawn'; enabled: boolean }
  | { kind: 'op'; state: OpStatus['state'] }
  | { kind: 'done'; ok: boolean };

/**
 * The recovery's state machine (pure). A death from any phase is `dead`; the respawn with testMode off is `idle` (nothing
 * to do), else the op check decides: `recovering` (restore runs) or `refused`; the restore ends `idle` or `failed`.
 * `refused` and `failed` last until the next death.
 */
export function recoveryStep(phase: RecoveryPhase, e: RecoveryEvent): RecoveryPhase {
  switch (e.kind) {
    case 'death':
      return 'dead';
    case 'respawn':
      return phase === 'dead' ? (e.enabled ? 'dead' : 'idle') : phase; // still `dead` until the op check
    case 'op':
      return phase === 'dead' ? (e.state === 'op' ? 'recovering' : 'refused') : phase;
    case 'done':
      return phase === 'recovering' ? (e.ok ? 'idle' : 'failed') : phase;
  }
}

export interface RecoveryPorts {
  /** `testMode`. */
  enabled(): boolean;
  ensureOp(): Promise<OpStatus>;
  /** The restore after a respawn: at the series' start with its kit, or the kit alone outside a series. */
  restore(): Promise<RestoreResult>;
  say(line: string): void;
  log?: Logger;
}

export interface RecoveryRecord {
  at: string;
  phase: RecoveryPhase;
  steps: string[];
  why?: string;
}

export class Recovery {
  phase: RecoveryPhase = 'idle';
  readonly history: RecoveryRecord[] = [];
  private readonly p: RecoveryPorts;
  private readonly log: Logger;
  private done: Promise<void> = Promise.resolve();
  private release: (() => void) | undefined;

  constructor(p: RecoveryPorts) {
    this.p = p;
    this.log = p.log ?? silentLogger;
  }

  private step(e: RecoveryEvent): void {
    const next = recoveryStep(this.phase, e);
    if (next !== this.phase) this.log.debug(`test recovery: ${this.phase} -> ${next} (${e.kind})`);
    this.phase = next;
    if (next !== 'dead' && next !== 'recovering') {
      this.release?.();
      this.release = undefined;
    }
  }

  /** The phase as it is now (read again after an await). */
  private now(): RecoveryPhase {
    return this.phase;
  }

  /** Resolves once a death in progress is recovered (or refused / failed); at once when there is none. */
  settled(): Promise<void> {
    return this.done;
  }

  /** True between a death and the end of its recovery. */
  get busy(): boolean {
    return this.phase === 'dead' || this.phase === 'recovering';
  }

  onDeath(): void {
    if (!this.busy) this.done = new Promise<void>((r) => (this.release = r));
    this.step({ kind: 'death' });
  }

  /** The after-respawn hook (tasks/respawn.ts afterRespawn). */
  async onRespawn(signal?: AbortSignal): Promise<void> {
    const enabled = this.p.enabled();
    this.step({ kind: 'respawn', enabled });
    if (!enabled || this.phase !== 'dead') return;
    const op = await this.p.ensureOp();
    if (signal?.aborted) return;
    this.step({ kind: 'op', state: op.state });
    if (this.now() === 'refused') {
      this.p.say(`test: no recovery after the death: ${op.line}`);
      this.history.push({ at: new Date().toISOString(), phase: 'refused', steps: [], why: op.state === 'unknown' ? op.line : NEEDS_OP });
      this.trim();
      return;
    }
    let r: RestoreResult;
    try {
      r = await this.p.restore();
    } catch (e) {
      r = { ok: false, steps: [], why: e instanceof Error ? e.message : String(e), commands: 0 };
    }
    if (signal?.aborted && this.now() !== 'recovering') return;
    this.step({ kind: 'done', ok: r.ok });
    this.history.push({ at: new Date().toISOString(), phase: this.phase, steps: r.steps, ...(r.why ? { why: r.why } : {}) });
    this.trim();
    this.log[r.ok ? 'info' : 'warn'](`test: recovery after the death ${r.ok ? 'done' : `failed (${r.why ?? '?'})`}${r.steps.length ? `: ${r.steps.join('; ')}` : ''}`);
    if (!r.ok) this.p.say(`test: recovery after the death failed: ${r.why ?? '?'}`);
  }

  private trim(): void {
    while (this.history.length > 20) this.history.shift();
  }
}
