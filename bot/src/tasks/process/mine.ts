// `!mine <block> [n]` as a user process of the afk task (docs/mining.md
// "As a process"). Pre-empted (guard, flee, night, a newer command, `!pause`) = MineTask.pause() (the
// running goto / dig is cancelled; a cancelled dig is not counted as a failure); resumed =
// MineTask.resume() (a fresh scan picks the nearest target again). It ends by itself (n mined, no
// seen ore left, low health, no pickaxe) or with `!mine stop` / `!stop` / a `!farm`. A death drops it.
// while the job explores for more ore (nothing known, below n) the status line says so with the
// round and the blocks dug (`mine iron_ore 212/1000: exploring (round 3, 420 blocks)`).
import type { TagLike } from '../../core/levels.ts';
import { minedCount, type MineOptions, type MineState, type MineTask } from '../../skills/mine/miner.ts';
import { minedItem } from '../../skills/items/catalog.ts';
import { branchSkipOf } from '../../skills/mine/branch.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { StashStep } from './stashStep.ts'; // the stash step, shared with the quarry
import type { Vec3 } from '../../world/types.ts';
import { counted, reasonWords, type JobResult } from './result.ts';

import { plural } from '../../core/style.ts';
/** What to do when branch mining was not started (skills/mine/branch.ts branchSkipOf). */
function exploreAdvice(skip: string): string {
  if (skip.startsWith('emerald')) return 'bring me up into the mountains, then run it again';
  if (skip.startsWith('inside the base')) return 'walk me out of the base, then run it again';
  return 'mine elsewhere';
}

/**
 * Why a mine stopped short of its count, with what would let it finish: the one text of its chat end line
 * (chat/commands-farm.ts mineEndLine) and of its result's why (the note, the queue, the panel). `explore`: why branch
 * mining was not started (`emerald is mined at y 232 in the mountains`), which says where the ore is.
 */
export function mineShort(s: MineState, block: string, err: string | undefined, explore?: string): string {
  if (s === 'none_left') return explore ? `no more ${block} known near, and ${explore}: ${exploreAdvice(explore)}` : `no more ${block} known near: explore further, or mine elsewhere`;
  if (s === 'no_pickaxe') return err && !err.startsWith('no pickaxe') && !err.startsWith('no tool') ? `${err}: bring another pickaxe, or mend ${/^the \d+ pickaxes /.test(err) ? 'them' : 'this one'}` : `no pickaxe that can mine ${block} is carried: craft or bring one`;
  if (s === 'low_health') return reasonWords('low_health');
  if (err === 'inventory full') return reasonWords('inventory_full');
  return err ?? 'it stopped before the count';
}

/** Decision 0150: how a mine ended (`got` the blocks mined of `want`), with what would let it finish. */
export function mineResult(s: MineState, got: number, want: number, block: string, err: string | undefined, explore?: string): JobResult {
  return counted(got, want, mineShort(s, block, err, explore), block);
}

/** The skips and the explore rounds of a mine that ended short (`; 1 skipped: tunnel blocked: protected; explored 1 round (40 blocks dug)`). */
export function mineExtras(task: Pick<MineTask, 'stats'>, alone = true): string {
  const s = task.stats;
  const out: string[] = [];
  if (s.unsafe.length && alone) out.push(`${s.unsafe.length} left alone: ${leftAloneWords(s.unsafe)}`); // (Track RF35: why, not `skipped as unsafe`)
  if (s.skipped.length) out.push(`${s.skipped.length} skipped: ${s.skipped[s.skipped.length - 1]!.why}`);
  if (s.rounds) out.push(`explored ${s.rounds} round${s.rounds === 1 ? '' : 's'} (${plural(s.exploreBlocks, 'block')} dug)`);
  return out.map((x) => `; ${x}`).join('');
}

/** Track RF35: the break rules' reasons (nav/baritone/helper.ts avoidBreaking) in plain words. */
const ALONE_WORDS: Readonly<Record<string, string>> = {
  protected: 'protected (a container or a built block: never mined)',
  protected_area: 'inside the protected area round home',
  gravity_above: 'sand or gravel over it',
  next_to_liquid: 'beside water or lava',
  under_feet: 'under my feet',
  openable: 'a door, gate or trapdoor',
  infested: 'infested (a silverfish block)',
  ice: 'ice (it melts into water)',
  unbreakable: 'unbreakable',
};

/** Track RF35: the targets a mine left alone, by reason in words (`1 protected (...), 2 beside water or lava`). */
export function leftAloneWords(unsafe: readonly { why: string }[]): string {
  const by = new Map<string, number>();
  for (const u of unsafe) by.set(u.why, (by.get(u.why) ?? 0) + 1);
  const rows = [...by].sort((a, b) => b[1] - a[1]);
  return rows.map(([why, n]) => `${rows.length > 1 ? `${n} ` : ''}${ALONE_WORDS[why] ?? why.replace(/_/g, ' ')}`).join(', ');
}

/** A MineTask's end as one result: its chat end line and its note say the same why. */
export function mineEnd(task: MineTask, state: MineState = task.state, want = task.opts?.count ?? 1, block = task.opts?.block ?? '?'): JobResult {
  const name = task.quotas[0]?.label === 'ores' ? 'ores' : ([...task.names][0] ?? block);
  // Track RF35: nothing mined and every target known left alone by the break rules: that is the why, not `explore
  // further` (Realm check 35: `!mine ender_chest` by the bot's own ender chest said `... explore further, or mine
  // elsewhere; 1 skipped as unsafe`)
  const unsafe = task.stats.unsafe;
  const aloneWhy = state === 'none_left' && unsafe.length > 0 && minedCount(task) === 0
    ? `${unsafe.length === 1 ? `the ${name} I know near is` : `the ${unsafe.length} ${name} I know near are`} left alone: ${leftAloneWords(unsafe)}${name === 'ender_chest' ? '; my own is picked up by !put <item> in ender with Silk Touch' : ''}`
    : undefined;
  const short = state === 'done' ? '' : aloneWhy ? `${aloneWhy}${mineExtras(task, false)}` : `${mineShort(state, name, task.lastError, branchSkipOf(task))}${mineExtras(task)}`;
  return counted(minedCount(task), want, short, mineLabel(task) ?? name); // a kind whose drops a pillar places: the items the job holds
}

/** Track RF4: the item a one-kind mine was asked for by `!get` (`cobblestone` for `!get cobblestone`), if any. */
export function mineLabel(task: Pick<MineTask, 'opts' | 'quotas'>): string | undefined {
  return task.quotas.length <= 1 ? task.opts?.label : undefined;
}

export class MineProcess extends BaseProcess {
  readonly name = 'mine';
  readonly kind = 'user' as const;
  readonly result: Promise<MineState>;
  readonly outcome: Promise<JobResult>;
  readonly task: MineTask;
  readonly opts: MineOptions;
  private resolve!: (s: MineState) => void;
  private started = false;
  /** The job's line to its owner (the trip home's start line); set by the command. */
  note: ((line: string, tag: TagLike) => void) | undefined;

  constructor(task: MineTask, opts: MineOptions) {
    super();
    this.task = task;
    this.opts = opts;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => mineEnd(this.task, s, this.opts.count ?? 1, this.opts.block)); // the same why as the chat end line (mineEndLine)
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** Track RF4: the item `!get` asked for (its end line and result name it, not the block mined for it). */
  askedFor(label: string): void {
    this.opts.label = label;
    if (this.started && this.task.opts) this.task.opts.label = label;
  }

  protected run(): void {
    if (!this.started) {
      this.started = true;
      void this.task.start(this.opts).then((s) => {
        if (this.done) return;
        this.finish();
        this.resolve(s);
      });
      return;
    }
    this.task.resume();
  }

  /** the stash step (tasks/process/stashStep.ts, shared with the quarry). */
  private readonly stash = new StashStep();

  /**
   * docs/dev/get.md "Stash": every tick in control, when fewer than 2 inventory slots are free
   * (also right at the start), pause the task, run the stash step (chest, shulker box, drop junk) and
   * resume; still full: a trip home and back (skills/home/trip.ts), then on; no home or no room there: the job ends
   * with why. A pre-emption cancels the step (the manager's
   * control change, commands-get) and the next tick in control checks again.
   */
  tick(): void {
    const t = this.token;
    const names = this.task.names;
    this.stash.check(
      this.manager,
      this.started && this.controlled && this.task.running && this.task.state !== 'collect',
      {
        label: 'mine',
        // the end sweep: no trip home for room it no longer needs (a climb's reserve is still needed)
        done: () => (this.task.quotas?.length ? this.task.quotas.every((q) => q.got >= q.want) : this.task.stats.mined >= (this.opts.count ?? 1)),
        wanted: (n) => [...names].some((b) => minedItem(b) === n),
        pause: () => this.task.pause(),
        resume: () => this.task.resume(),
        full: (why) => {
          this.task.stop();
          this.task.state = 'failed';
          this.task.lastError = why ?? 'inventory full';
          this.finish();
          this.resolve('failed');
        },
        note: (l, tag) => this.note?.(l, tag),
      },
      () => t === this.token && !this.done,
    );
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.task.pause();
  }

  protected override onStopped(_reason: StopReason): void {
    if (this.started) this.task.stop();
    this.resolve('stopped');
  }

  /** Track RF11: the target it works at (the last one chosen): a junk throw lands away from it. */
  walkGoal(): Vec3 | undefined {
    return this.task.stats.targeted.at(-1);
  }

  behaviour(): string {
    return `mining ${minedCount(this.task)}/${this.opts.count ?? 1} ${[...this.task.names][0] ?? this.opts.block}`;
  }

  /** The work clock's count (watchdog.ts WorkWatch): the blocks mined. */
  workSignal(): number {
    return this.task.stats.mined;
  }

  /** Decision 0153: the blocks mined so far, a kind whose drops a pillar places by the items held (a resumed job asks only for the rest). */
  jobCounts(): { got: number; wanted: number } {
    return { got: minedCount(this.task), wanted: this.opts.count ?? 1 };
  }

  /** Where the job is (small fields; a restart may go on with the count still wanted): mined of want, the trips home. */
  checkpoint(): { block: string; mined: number; want: number; trips: number } {
    return { block: [...this.task.names][0] ?? this.opts.block, mined: minedCount(this.task), want: this.opts.count ?? 1, trips: this.stash.trips };
  }

  status(): ProcessStatus {
    const s = this.task.stats;
    const want = this.opts.count ?? 1;
    const got = minedCount(this.task);
    const state = this.controlled ? this.task.state : this.started ? 'paused' : 'waiting';
    const elapsedS = s.startedAt !== undefined ? (Date.now() - s.startedAt) / 1000 : 0;
    const etaS = got > 0 && got < want && elapsedS > 0 ? ((want - got) * elapsedS) / got : undefined;
    const vein = this.task.vein ? `, vein ${this.task.vein.done}/${this.task.vein.size}` : '';
    const what = this.task.quotas.length > 1 ? `mine: ${this.task.quotaLine()}` : `mine ${[...this.task.names][0] ?? this.opts.block} ${got}/${want}`; // several kinds
    const explore = this.controlled ? this.task.exploreLine() : undefined; // `mine iron_ore 212/1000: exploring (round 3, 420 blocks)`
    if (explore) return { line: `${what}: ${explore}`, etaS };
    return { line: `${what} (${state}, ${s.blacklisted.length} skipped${vein})`, etaS };
  }
}
