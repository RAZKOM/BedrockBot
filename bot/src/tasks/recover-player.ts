// `!recover [name]` (decision 0165 addendum, docs/death.md "Fetching your things", docs/dev/death.md "Fetching"):
// the bot fetches a dead owner's or member's things from the spot the death notice keeps as `<name>_death` and hands
// them back.
//
//   the check    before anything moves, one line: where, how far, what is likely lost (lava, fire, cactus); the void,
//                the End and a spot in a lava lake are refused, plainly (nothing to fetch, or a place it does not go)
//   room         free slots for what it saw fall (else RECOVER_ROOM_UNSEEN): the loot goes into the home chests first
//                when they are in reach, as the bot does for itself
//   the way      the walk (and the flight it takes for a long trip), through a known portal for the Nether
//   the pick-up  every item within RECOVER_RADIUS of the spot; the items it picks up are marked as the player's
//                (skills/items/recovered.ts) so its own rules leave them alone
//   the way back to the player when they are online and it can get to them (the things dropped towards them), else
//                into a chest at home, saying which
//   the end line what came back against what it saw fall, or what lay there when it came: `7 of 7 stacks back`,
//                `4 burned in the lava`, `nothing left there: someone near it took them, or they vanished`, and a
//                JobResult (decision 0150)
//   the op way   `recoverTeleport` with the bot op'd: a ticking area loads the spot, /tp brings the items to the bot,
//                the area is removed on every path (teleportDrops)
//
// Items despawn 5 minutes after they fall, but only while a player is near enough for the spot to be active
// (skills/items/death-return.ts dropClockMs): with nobody near, they wait. The bot cannot see who is near a far spot, so
// it never says how much time is left; when it arrives and finds nothing it says so.
//
// The job is one user process (`fetch`, the anchor) that stays while it runs; its steps (the portal, the walk, the
// pick-up, the walk home, the unload) are user processes on top of it, one at a time. `!stop` stops them all; a
// change of dimension drops every user process but the portal trip, so the anchor is put back then.
//
// Behind `recover` (off: risky features ship off until they have fetched on the Realm).
import { bookTrip } from './portal-book.ts';
import { dimensionWords, waypointStoreOf } from '../chat/commands-nav.ts';
import { survivalKitOf } from '../chat/commands-survival.ts';
import { homeControlOf } from '../chat/commands-home.ts';
import { testControlOf } from '../chat/commands-test.ts';
import type { Sender } from '../chat/chat.ts';
import type { TagLike } from '../chat/levels.ts';
import { roleAllows, type Role } from '../chat/roles.ts';
import { plural, strip } from '../chat/style.ts';
import { currentScope } from '../chat/scope.ts';
import type { Vec3 } from '../connection/types.ts';
import type { Logger } from '../log.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import { findPlayer } from '../skills/follow/follow.ts';
import { DEATH_COLLECT_RADIUS } from '../skills/items/death-return.ts';
import { ARMOR_BASE, RecoveredMarks, setRecoveredMarks, type Mark } from '../skills/items/recovered.ts';
import type { CommandResult } from '../skills/test/command.ts';
import type { NavGoal } from '../skills/nav/goals.ts';
import type { GotoOptions, SkillResult } from '../skills/types.ts';
import { dimWaypointName, NETHER, OVERWORLD, THE_END } from '../world/dimension.ts';
import { WINDOW_ARMOR, WINDOW_OFFHAND } from '../world/inventory.ts';
import type { EntityInfo, ItemStack } from '../world/types.ts';
import { keepsInventory } from '../world/game-rules.ts';
import { causeOf, deathNoticeOf, deathWaypointName, groundBelow, parseDeathText, type DeathLoss } from './death-notice.ts';
import type { CommandDeps } from './process/deps.ts';
import { settingsMover } from './process/goto.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './process/manager.ts';
import { PortalProcess } from './process/portal.ts';
import { RecoverProcess, WorkProcess } from './process/recover.ts';
import { done, failed, partial, reasonWords, type JobResult } from './process/result.ts';
import { END_LINE } from '../chat/levels.ts'; // Track RF53: job end lines

/** Items within this many blocks of the spot are picked up (they land within 7). */
export const RECOVER_RADIUS = DEATH_COLLECT_RADIUS;
/**
 * The pick-up and its count look this far from the spot: the drops land within RECOVER_RADIUS, and the waypoint can be
 * a block off the body (a stack 7 blocks out of a spot one block off was left lying and picked up on the way back).
 */
export const RECOVER_SEARCH = RECOVER_RADIUS + 2;
/** After the hand-over the bot watches this long for a stack the player did not take coming back to it (ms). */
export const HAND_RECHECK_MS = 3000;
/** Free slots wanted before the trip when the bot did not see how many stacks fell. */
export const RECOVER_ROOM_UNSEEN = 9;
/** A spot whose cells round it are lava at least this share is a lava lake: refused. */
export const LAVA_LAKE_SHARE = 0.6;
/** The drops of a death are the item actors that appear this long after its message (ms; they came at +224 ms). */
export const DROPS_SEEN_MS = 3000;
/** The bot sees the drops only within this many blocks (the entity range is about 75). */
export const DROPS_SEEN_RANGE = 64;
/** The walk to the spot (ticks): an hour; the watchdog ends one that gets nowhere. */
export const RECOVER_WALK_TICKS = 72_000;
/** The pick-up at the spot (ticks). */
export const RECOVER_COLLECT_TICKS = 600;
/** A walk that failed this near the spot still picks up what it reaches. */
export const RECOVER_CLOSE_ENOUGH = 12;
/** The ticking area the op way adds (one at a time, always this name: another area is never touched). */
export const RECOVER_AREA = 'bbrecover';
/** The op way waits this long for the loaded spot to show its items (ms; they showed after 150 ms). */
export const TELEPORT_LOAD_MS = 5000;
/** And this long for the teleported items to be picked up (ms; they were in 2 s). */
export const TELEPORT_PICKUP_MS = 4000;

const xyz = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
/** Above the overworld's highest block: the ground of a column is looked for from here down. */
const WORLD_TOP = 320;
const stacks = (n: number): string => `${n} stack${n === 1 ? '' : 's'}`;
const hdist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.z - b.z);

// ---- the target and the check ---------------------------------------------------------------------------------------

/** A death to fetch from. */
export interface RecoverTarget {
  /** The player, as typed or as the waypoint names them. */
  name: string;
  /** The feet block. */
  spot: Vec3;
  dim: number;
  loss: DeathLoss;
  /** How they died in a few words (the waypoint's note). */
  words: string;
  /** Date.now() of the death, when known. */
  t?: number;
  /** Stacks the bot saw fall (undefined: it was too far to see). */
  seen?: number;
}

/** The loss from a waypoint's note (the cause in words, decision 0165). */
export function lossOfWords(words: string | undefined): DeathLoss {
  const w = (words ?? '').toLowerCase();
  if (w.includes('out of the world')) return 'void';
  if (w === 'lava') return 'lava';
  if (w === 'burned') return 'fire';
  if (w === 'cactus') return 'cactus';
  return 'none';
}

/** The share of lava among the known cells round the spot (7 x 7 at the feet and one below); undefined: too few known. */
export function lavaShare(blockAt: (p: Vec3) => { name: string } | undefined, spot: Vec3): number | undefined {
  let known = 0;
  let lava = 0;
  for (let dy = -1; dy <= 0; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const b = blockAt({ x: Math.floor(spot.x) + dx, y: Math.floor(spot.y) + dy, z: Math.floor(spot.z) + dz });
        if (!b) continue;
        known++;
        if (b.name === 'lava' || b.name === 'flowing_lava') lava++;
      }
    }
  }
  return known < 20 ? undefined : lava / known;
}

/** What is likely lost, in words (the same as the death notice's). */
const LOSS_WORDS: Readonly<Record<DeathLoss, string>> = {
  none: '',
  lava: 'Lava burns what falls in it: only what landed beside it may be left.',
  fire: 'Fire may have burned some of it.',
  cactus: 'The cactus may have destroyed some of it.',
  void: '',
};

export interface RecoverCheckInput {
  target: RecoverTarget;
  bot: { dim: number; pos: Vec3 | undefined };
  /** lavaShare round the spot, when the bot knows the cells. */
  lava?: number;
  /** The op way will be tried (recoverTeleport on, op'd, the same dimension). */
  teleport?: boolean;
}

export type RecoverCheck = { go: true; line: string; distance: number | undefined } | { go: false; why: string };

/**
 * The refusal when the world kept the player's things at the death (the game rule keepInventory): nothing lies there.
 * `own`: the asker is the player who died.
 */
export function recoverKeptLine(name: string, own: boolean): string {
  return own
    ? 'you kept your things when you died (the world keeps inventories), so there is nothing to fetch'
    : `${name} kept their things when they died (the world keeps inventories), so there is nothing to fetch`;
}

/** The refusal for a death the bot knows only the column of (a fall far away): where the ground is there is not known yet. */
export function recoverColumnLine(name: string, at: { x: number; z: number }, wp: string, prefix = '!'): string {
  return `I know only the column where ${name} died (x ${Math.floor(at.x)}, z ${Math.floor(at.z)}), not how high the ground is there: ${prefix}goto ${wp} takes me there, then ${prefix}recover ${name} fetches`;
}

/** Whether to go, and the one line said before anything moves. */
export function recoverCheck(i: RecoverCheckInput): RecoverCheck {
  const t = i.target;
  const whose = `${t.name}'s things`;
  if (t.loss === 'void' || t.spot.y < (t.dim === OVERWORLD ? -64 : 0)) return { go: false, why: `${whose} fell out of the world: the void destroys everything that falls in, so nothing is left to fetch` };
  if (t.dim === THE_END) return { go: false, why: `${whose} are in the End: most of it is the void and I do not go there, so I cannot fetch them` };
  if (i.bot.dim === THE_END) return { go: false, why: `I am in the End and cannot get to ${whose} from here` };
  if (i.lava !== undefined && i.lava >= LAVA_LAKE_SHARE) return { go: false, why: `${whose} fell in a lava lake at ${xyz(t.spot)}: what fell in burned, and I do not walk into lava for the rest` };
  const same = i.bot.dim === t.dim && i.bot.pos !== undefined;
  const distance = same ? Math.round(hdist(i.bot.pos!, t.spot)) : undefined;
  const how = t.words ? ` (${t.words})` : '';
  const far = distance !== undefined ? `, ${plural(distance, 'block')} away` : t.dim === NETHER ? ', through the portal' : ', back through the portal';
  const loss = LOSS_WORDS[t.loss];
  const saw = t.seen !== undefined && t.seen > 0 ? ` I saw ${stacks(t.seen)} fall.` : '';
  const op = i.teleport ? ' I am an operator, so I bring them here with the game\'s commands.' : '';
  return { go: true, distance, line: `fetching ${whose}: ${xyz(t.spot)} in ${dimensionWords(t.dim)}${far}${how}.${loss ? ` ${loss}` : ''}${saw}${op}` };
}

// ---- the end ---------------------------------------------------------------------------------------------------------

/** Where the things went. */
export type HandBack =
  | { to: 'player'; stacks: number; worn?: string[]; left?: number }
  | { to: 'chest'; stacks: number; chests: string[]; why: string; left?: number; leftWhy?: string }
  | { to: 'carried'; why: string };

export interface RecoverSummary {
  name: string;
  loss: DeathLoss;
  /** Stacks the bot saw fall. */
  seen?: number;
  /** Stacks lying within the radius when the bot came (or the op way found). */
  there?: number;
  /** Stacks it picked up. */
  got: number;
  /** Why some that lay there stayed (inventory full, out of reach). */
  leftWhy?: string;
  /** Where they went (undefined: nothing to hand back). */
  back?: HandBack;
  /** The job ended early: why, in words (the walk failed, stopped by the owner). */
  ended?: string;
  /** Said along (no room made, the op way did not work). */
  notes?: string[];
}

/** The burned or gone part, in words. */
function shortWords(s: RecoverSummary, missing: number): string {
  if (missing <= 0) return '';
  if (s.loss === 'lava') return `${missing} burned in the lava`;
  if (s.loss === 'fire') return `${missing} burned`;
  if (s.loss === 'cactus') return `${missing} destroyed by the cactus`;
  return `${missing} were gone before I came: someone near it took them, or they vanished`;
}

/** The end line (without the leading `<name>'s things: `). */
export function recoverEndWords(sum: RecoverSummary): string {
  // more lying there than it saw fall (something else dropped nearby): counted against what fell
  const s = sum.there !== undefined && sum.seen !== undefined ? { ...sum, there: Math.min(sum.there, Math.max(sum.seen, sum.got)) } : sum;
  const parts: string[] = [];
  const expect = s.seen ?? s.there;
  if (s.ended && s.got === 0) parts.push(s.ended);
  else if (s.there === 0 && s.got === 0) parts.push(s.loss === 'lava' ? 'nothing left there: the lava burned it all, or someone near it took them' : 'nothing left there: someone near it took them, or they vanished');
  else {
    const of = expect !== undefined && expect >= s.got ? `${s.got} of ${expect}` : `${s.got}`;
    const extra: string[] = [];
    if (s.seen !== undefined && s.there !== undefined) {
      const w = shortWords(s, s.seen - s.there);
      if (w) extra.push(w);
    } else if (s.seen === undefined && s.loss === 'lava') extra.push('I did not see how many fell; the lava burned what fell in it');
    if (s.there !== undefined && s.got < s.there) extra.push(`${s.there - s.got} left there${s.leftWhy ? `: ${s.leftWhy}` : ''}`);
    parts.push(`${of} ${s.got === 1 && expect === undefined ? 'stack' : 'stacks'} back${extra.length ? ` (${extra.join('; ')})` : ''}`);
    if (s.ended) parts.push(s.ended);
  }
  const b = s.back;
  if (b?.to === 'player') parts.push(`handed to ${s.name}${b.left ? `; ${stacks(b.left)} came back to me: !recover ${s.name} hands them over` : ''}${b.worn?.length ? `; I put on their ${b.worn.join(', ')} by mistake and still wear it: !drop all sheds what I wear` : ''}`);
  else if (b?.to === 'chest') parts.push(`${b.stacks > 0 ? `put in ${b.chests.join(', ') || 'a chest'} at home` : 'none went into a chest'}: ${b.why}${b.left ? `; ${stacks(b.left)} stay with me${b.leftWhy ? ` (${b.leftWhy})` : ''}` : ''}`);
  else if (b?.to === 'carried') parts.push(`I carry them: ${b.why}`);
  for (const n of s.notes ?? []) parts.push(n);
  return parts.join('; ');
}

/** How the job ended (decision 0150). */
export function recoverResult(s: RecoverSummary): JobResult {
  const why = `${s.name}'s things: ${recoverEndWords(s)}`;
  const expect = s.seen ?? s.there ?? s.got;
  const counts = { got: s.got, wanted: Math.max(expect, s.got) };
  if (s.got === 0) return failed(why, counts);
  const notBack = s.back?.to === 'carried' || (s.back?.to === 'chest' && (s.back.left ?? 0) > 0) || (s.back?.to === 'player' && ((s.back.worn?.length ?? 0) > 0 || (s.back.left ?? 0) > 0));
  if (s.got < expect || notBack || s.ended) return partial(why, counts);
  return done(why, counts);
}

// ---- the drops the bot saw fall --------------------------------------------------------------------------------------

interface SeenDeath {
  t: number;
  /** The bot's dimension and place at the message. */
  dim: number;
  pos: Vec3 | undefined;
  items: { id: string; pos: Vec3 }[];
}

/**
 * The item actors that appeared within DROPS_SEEN_MS after a player's death message, kept per player: `seen` counts
 * those within the radius of the spot (undefined when the bot was too far from it to see them).
 */
export class DropWatch {
  private readonly buffer: { id: string; pos: Vec3; t: number }[] = [];
  private readonly deaths = new Map<string, SeenDeath>();
  private readonly offs: (() => void)[] = [];
  private readonly now: () => number;

  constructor(o: { source: { on(name: string, fn: (p: Record<string, unknown>) => void): () => void }; selfName: () => string; bot: () => { dim: number; pos: Vec3 | undefined }; now?: () => number }) {
    this.now = o.now ?? (() => Date.now());
    this.offs.push(
      o.source.on('add_item_entity', (p) => {
        const pos = p.position as Vec3 | undefined;
        if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite)) return;
        const t = this.now();
        this.buffer.push({ id: String(p.runtime_entity_id), pos: { x: pos.x, y: pos.y, z: pos.z }, t });
        while (this.buffer.length > 256 || (this.buffer[0] && t - this.buffer[0].t > 30_000)) this.buffer.shift();
        for (const d of this.deaths.values()) if (t >= d.t && t - d.t <= DROPS_SEEN_MS && d.items.length < 64) d.items.push({ id: String(p.runtime_entity_id), pos: { x: pos.x, y: pos.y, z: pos.z } });
      }),
      o.source.on('text', (p) => {
        const m = parseDeathText(p);
        if (!m || m.name.toLowerCase() === strip(o.selfName()).toLowerCase()) return;
        const t = this.now();
        const b = o.bot();
        // the item actors may come a moment before the message is handled: take the last 500 ms too
        const items = this.buffer.filter((x) => t - x.t <= 500).map((x) => ({ id: x.id, pos: x.pos }));
        this.deaths.set(m.name.toLowerCase(), { t, dim: b.dim, pos: b.pos ? { ...b.pos } : undefined, items });
      }),
    );
  }

  dispose(): void {
    for (const o of this.offs.splice(0)) o();
  }

  /** Stacks seen falling within `radius` of the spot at `name`'s last death (near `t`), or undefined when unseen. */
  seen(name: string, spot: Vec3, dim: number, t?: number): number | undefined {
    const d = this.deaths.get(name.toLowerCase());
    if (!d || (t !== undefined && Math.abs(d.t - t) > 5000)) return undefined;
    if (d.dim !== dim || !d.pos || hdist(d.pos, spot) > DROPS_SEEN_RANGE) return undefined;
    const ids = new Set<string>();
    for (const x of d.items) if (hdist(x.pos, spot) <= RECOVER_RADIUS && Math.abs(x.pos.y - spot.y) <= RECOVER_RADIUS) ids.add(x.id);
    return ids.size;
  }
}

// ---- the op way ------------------------------------------------------------------------------------------------------

export interface TeleportResult {
  ok: boolean;
  /** Why it did not work (the server's message). */
  why?: string;
  /** Item stacks the loaded spot showed (0: nothing there). */
  found: number;
  /** The /tp went through. */
  moved: boolean;
  /** The ticking area was removed again (true also when none was added). */
  removed: boolean;
}

/** `/testfor` and `/tp` name the entities they matched, joined with `, `. */
function namesOf(r: CommandResult): string[] {
  return r.params.slice(0, 1).join(', ').split(', ').map((s) => s.trim()).filter(Boolean);
}

/**
 * The op way: a ticking area of radius 1 chunk round the spot (named RECOVER_AREA; a stale one of that name is removed
 * first), the items within the radius found with /testfor once loaded, /tp'd to the bot, and the area removed in a
 * `finally`, whatever happened (a refusal, an error, a stop). Never /clear, never /kill, never another area.
 */
export async function teleportDrops(run: (command: string) => Promise<CommandResult>, spot: Vec3, o: { cancelled: () => boolean; sleep: (ms: number) => Promise<void>; now?: () => number; loadMs?: number }): Promise<TeleportResult> {
  const now = o.now ?? (() => Date.now());
  const c = { x: Math.floor(spot.x) + 0.5, y: Math.floor(spot.y), z: Math.floor(spot.z) + 0.5 };
  const sel = `@e[type=item,x=${c.x},y=${c.y},z=${c.z},r=${RECOVER_RADIUS}]`;
  let added = false;
  // the one object returned and updated by the `finally` (a copy made in a `return` would miss the removal)
  const out: TeleportResult = { ok: false, found: 0, moved: false, removed: true };
  const end = (o2: Partial<TeleportResult>): TeleportResult => Object.assign(out, o2);
  try {
    await run(`tickingarea remove ${RECOVER_AREA}`); // one left by a crash; the server says none exists otherwise
    if (o.cancelled()) return end({ why: 'stopped' });
    const add = await run(`tickingarea add circle ${Math.floor(spot.x)} ${Math.floor(spot.y)} ${Math.floor(spot.z)} 1 ${RECOVER_AREA}`);
    if (!add.ok) return end({ why: add.error ? `no answer to the ticking area (${add.error})` : `the server refused the ticking area (${add.messageId ?? 'no message'})` });
    added = true;
    out.removed = false;
    const t0 = now();
    let found: string[] = [];
    while (!o.cancelled() && now() - t0 < (o.loadMs ?? TELEPORT_LOAD_MS)) {
      const r = await run(`testfor ${sel}`);
      if (r.ok) {
        found = namesOf(r);
        break;
      }
      await o.sleep(250);
    }
    if (o.cancelled()) return end({ why: 'stopped' });
    out.found = found.length;
    if (found.length === 0) return end({ ok: true });
    const tp = await run(`tp ${sel} @s`);
    if (!tp.ok) return end({ why: `the server refused the teleport (${tp.messageId ?? tp.error ?? 'no message'})` });
    return end({ ok: true, moved: true, found: Math.max(found.length, namesOf(tp).length) });
  } finally {
    if (added) out.removed = (await run(`tickingarea remove ${RECOVER_AREA}`)).ok;
  }
}

// ---- the job ---------------------------------------------------------------------------------------------------------

/** What the job drives (wired in registerRecoverCommands; faked in the unit tests). */
export interface RecoverHost {
  botDim(): number;
  botPos(): Vec3 | undefined;
  freeSlots(): number;
  /** Unload loot into the home chests to free `need` slots, when they are in reach; words for the end line, if any. */
  makeRoom(need: number, cancelled: () => boolean): Promise<string | undefined>;
  /** The op way may be used now (recoverTeleport on, the bot op'd); else why not (undefined: it may). */
  teleportBlocked(): Promise<string | undefined>;
  /** The op way: its result and the stacks the bot picked up after it. */
  teleport(spot: Vec3, cancelled: () => boolean): Promise<TeleportResult & { got: number }>;
  /** Through the portal into `dim` (a step). */
  portal(dim: number): Promise<SkillResult>;
  /** To within a few blocks of the spot (a step: the walk, or the flight for a long trip). */
  walk(spot: Vec3, label: string): Promise<SkillResult>;
  /** Item actors within `r` of `p` now (runtime ids). */
  itemsAt(p: Vec3, r: number): string[];
  /** Pick up every item within `r` of the spot (a step). */
  collect(spot: Vec3, r: number): Promise<{ reason: string }>;
  /** Where the player is when online and the bot knows where (in the bot's dimension). */
  playerAt(name: string): Vec3 | undefined;
  /** Walk to the player (a step). */
  come(name: string): Promise<SkillResult>;
  /** Drop the player's marked things towards them; stacks dropped, worn pieces left on. */
  handOver(name: string): Promise<{ stacks: number; worn: string[] }>;
  /** Walk home (a step); undefined: no home. */
  goHome(): Promise<SkillResult | undefined>;
  /** Put the player's marked things into the chests at home: the chests (by name), stacks left and why. */
  park(name: string, cancelled: () => boolean): Promise<{ chests: string[]; stacks: number; left: number; why?: string }>;
  marks: Pick<RecoveredMarks, 'capture' | 'endCapture' | 'held' | 'release' | 'slots'>;
  wait(ms: number): Promise<void>;
  log?: Logger;
}

/** The job's own user process: it holds the bot between steps and carries the job's result (decision 0150). */
export class FetchAnchor extends BaseProcess {
  readonly name = 'fetch';
  readonly kind = 'user' as const;
  readonly result: Promise<RecoverSummary | undefined>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (s: RecoverSummary | undefined) => void;
  private readonly job: RecoverJob;

  constructor(job: RecoverJob) {
    super();
    this.job = job;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => (s ? recoverResult(s) : failed('it ended before it was finished: run it again')));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** It stands back while a step runs (the step is on top of it), and holds the bot between steps. */
  override wants(): boolean {
    return !this.done && !this.job.stepping;
  }

  idle(): boolean {
    return true;
  }

  protected run(): void {}

  protected halt(): void {}

  protected override onStopped(reason: StopReason): void {
    this.resolve(undefined);
    this.job.anchorStopped(this, reason);
  }

  end(s: RecoverSummary): void {
    if (this.done) return;
    this.finish();
    this.resolve(s);
  }

  status(): ProcessStatus {
    return { line: `fetching ${this.job.target.name}'s things: ${this.job.phase}` };
  }

  behaviour(): string {
    return `fetching ${this.job.target.name}'s things`;
  }
}

export class RecoverJob {
  readonly target: RecoverTarget;
  private readonly h: RecoverHost;
  private readonly processes: Pick<ProcessManager, 'add'>;
  private readonly teleportOn: boolean;
  /** Fetch nothing: the things are carried already; only hand them back. */
  private readonly handOnly: boolean;
  phase = 'starting';
  /** A step runs (the anchor stands back). */
  stepping = false;
  /** Why it was stopped (the owner's !stop, the bot's death), once it was. */
  aborted: string | undefined;
  anchor: FetchAnchor;
  /** The user processes there were before the job (`!recover stop` stops only the job's own). */
  readonly before: ReadonlySet<object>;
  readonly ended: Promise<{ line: string; summary: RecoverSummary }>;
  private endIt!: (r: { line: string; summary: RecoverSummary }) => void;

  constructor(o: { target: RecoverTarget; host: RecoverHost; processes: Pick<ProcessManager, 'add'>; teleport?: boolean; handOnly?: boolean; before?: Iterable<object> }) {
    this.target = o.target;
    this.h = o.host;
    this.processes = o.processes;
    this.teleportOn = o.teleport === true;
    this.handOnly = o.handOnly === true;
    this.before = new Set(o.before ?? []);
    this.ended = new Promise((r) => {
      this.endIt = r;
    });
    this.anchor = this.processes.add(new FetchAnchor(this));
  }

  /** The manager stopped the anchor: a stop of the job, except the drop at a change of dimension (put back). */
  anchorStopped(a: FetchAnchor, reason: StopReason): void {
    if (a !== this.anchor || this.aborted) return;
    if (reason === 'dropped' && this.phase.startsWith('through the portal')) {
      this.anchor = this.processes.add(new FetchAnchor(this));
      return;
    }
    this.aborted = reason === 'stopped' ? 'stopped' : reason === 'death' ? 'I died' : reason === 'replaced' || reason === 'dropped' ? 'a command took over' : reason === 'brake' ? 'the brake stopped the work' : reason === 'stalled' ? 'nothing changed for a long time' : 'the bot was stopped';
  }

  /** Stop it (`!recover stop`). */
  stop(why = 'stopped'): void {
    this.aborted ??= why;
  }

  private cancelled = (): boolean => this.aborted !== undefined;

  private async step<T>(phase: string, fn: () => Promise<T>): Promise<T> {
    this.phase = phase;
    this.stepping = true;
    try {
      return await fn();
    } finally {
      this.stepping = false;
    }
  }

  /** Runs the job; resolves with the end line once (also when stopped). */
  async run(): Promise<{ line: string; summary: RecoverSummary }> {
    let s: RecoverSummary;
    try {
      s = await this.work();
    } catch (e) {
      this.h.log?.warn(`recover: ${e instanceof Error ? e.message : String(e)}`);
      s = { name: this.target.name, loss: this.target.loss, got: 0, ended: 'an error stopped it (the log has it)' };
    }
    const held = this.h.marks.held(this.target.name);
    if (this.aborted && held.stacks > 0 && !s.back) s.back = { to: 'carried', why: this.carryHint() };
    const line = `${this.target.name}'s things: ${recoverEndWords(s)}`;
    this.anchor.end(s);
    const r = { line, summary: s };
    this.endIt(r);
    return r;
  }

  private carryHint(): string {
    return `!recover ${this.target.name} hands them over`;
  }

  /** `stopped`, or why it stopped (`stopped: I died`). */
  private stoppedWords(): string {
    return this.aborted === 'stopped' || !this.aborted ? 'stopped' : `stopped: ${this.aborted}`;
  }

  private stoppedSummary(s: RecoverSummary): RecoverSummary {
    return { ...s, ended: this.stoppedWords() };
  }

  private async work(): Promise<RecoverSummary> {
    const t = this.target;
    const s: RecoverSummary = { name: t.name, loss: t.loss, got: 0, ...(t.seen !== undefined ? { seen: t.seen } : {}) };
    const notes: string[] = [];
    if (this.handOnly) {
      const held = this.h.marks.held(t.name);
      s.got = held.stacks;
      s.there = held.stacks;
      delete s.seen;
    } else {
      // room first, as the bot does for itself
      const need = t.seen !== undefined && t.seen > 0 ? t.seen : RECOVER_ROOM_UNSEEN;
      const free = this.h.freeSlots();
      if (free < need) {
        const note = await this.step('making room', () => this.h.makeRoom(need - free, this.cancelled));
        if (note) notes.push(note);
      }
      if (this.aborted) return this.stoppedSummary(s);
      let fetched = false;
      if (this.teleportOn && t.dim === this.h.botDim()) {
        const blocked = await this.h.teleportBlocked();
        if (blocked) notes.push(`no teleport: ${blocked}`);
        else {
          this.phase = 'bringing them here with the game\'s commands';
          this.h.marks.capture(t.name);
          let r: TeleportResult & { got: number };
          try {
            r = await this.h.teleport(t.spot, this.cancelled);
          } finally {
            this.h.marks.endCapture();
          }
          if (!r.removed) notes.push(`the ticking area ${RECOVER_AREA} may still be there (/tickingarea remove ${RECOVER_AREA})`);
          if (r.ok) {
            fetched = true;
            s.there = r.found;
            s.got = r.got;
            if (r.got < r.found) s.leftWhy = 'my inventory was full';
          } else if (this.aborted) return this.stoppedSummary(s);
          else notes.push(`the teleport did not work (${r.why ?? 'no answer'}), so I went there`);
        }
      }
      if (!fetched) {
        const r = await this.trip(s);
        if (r) return { ...r, ...(notes.length ? { notes } : {}) };
      }
      if (this.aborted) return { ...this.stoppedSummary(s), ...(notes.length ? { notes } : {}) };
      // back to the overworld for the hand-back (home and, most likely, the player are there)
      if (this.h.botDim() !== OVERWORLD && this.h.marks.held(t.name).stacks > 0) {
        const p = await this.step('through the portal back to the overworld', () => this.h.portal(OVERWORLD));
        if (this.aborted) return { ...this.stoppedSummary(s), ...(notes.length ? { notes } : {}) };
        if (!p.ok) {
          s.back = { to: 'carried', why: `the way back through the portal failed (${reasonWords(p.reason)}): ${this.carryHint()} once I am back` };
          return { ...s, ...(notes.length ? { notes } : {}) };
        }
      }
    }
    if (this.h.marks.held(t.name).stacks > 0) s.back = await this.handBack();
    if (this.aborted && !s.ended) s.ended = this.stoppedWords();
    if (notes.length) s.notes = notes;
    return s;
  }

  /** The way there and the pick-up; a summary when the job ends here. */
  private async trip(s: RecoverSummary): Promise<RecoverSummary | undefined> {
    const t = this.target;
    if (t.dim !== this.h.botDim()) {
      const p = await this.step(`through the portal to ${dimensionWords(t.dim)}`, () => this.h.portal(t.dim === NETHER ? NETHER : OVERWORLD));
      if (this.aborted) return this.stoppedSummary(s);
      if (!p.ok) return { ...s, ended: `I could not get to ${dimensionWords(t.dim)}: ${reasonWords(p.reason)}` };
    }
    const w = await this.step(`on the way to ${xyz(t.spot)}`, () => this.h.walk(t.spot, `${t.name}'s things`));
    if (this.aborted) return this.stoppedSummary(s);
    const pos = this.h.botPos();
    if (!w.ok && (!pos || hdist(pos, t.spot) > RECOVER_CLOSE_ENOUGH)) return { ...s, ended: `I could not get there: ${reasonWords(w.reason)}${'note' in w && w.note ? ` (${w.note})` : ''}` };
    let there = this.h.itemsAt(t.spot, RECOVER_SEARCH);
    if (there.length === 0) {
      // the items come into view a moment after the spot does
      this.phase = 'looking for them';
      await this.h.wait(2000);
      there = this.h.itemsAt(t.spot, RECOVER_SEARCH);
    }
    s.there = there.length;
    this.h.log?.info(`recover: at ${xyz(t.spot)}: ${there.length} item stacks within ${RECOVER_SEARCH}${t.seen !== undefined ? ` (saw ${t.seen} fall)` : ''}`);
    if (there.length === 0) return undefined;
    this.h.marks.capture(t.name);
    let c: { reason: string };
    try {
      c = await this.step('picking them up', () => this.h.collect(t.spot, RECOVER_SEARCH));
      await this.h.wait(500); // the last pick-up's inventory update
    } finally {
      this.h.marks.endCapture();
    }
    const still = new Set(this.h.itemsAt(t.spot, RECOVER_SEARCH + 2));
    s.got = there.filter((id) => !still.has(id)).length;
    if (s.got < there.length) s.leftWhy = c.reason === 'inventory_full' ? 'my inventory was full' : c.reason === 'interrupted' ? 'stopped' : 'I could not reach them';
    if (this.aborted) return this.stoppedSummary(s);
    return undefined;
  }

  /** Stacks of `name`'s that came back to the bot within HAND_RECHECK_MS of a hand-over (marked theirs again). */
  private async takenBack(name: string): Promise<number> {
    this.h.marks.capture(name);
    try {
      await this.h.wait(HAND_RECHECK_MS);
    } finally {
      this.h.marks.endCapture();
    }
    // only the main inventory: a piece the bot put on stays worn (the end line names it)
    return [...this.h.marks.slots(name)].filter((i) => i < ARMOR_BASE).length;
  }

  /** To the player when online and reachable, else into a chest at home. */
  private async handBack(): Promise<HandBack> {
    const name = this.target.name;
    let why = `${name} is not online`;
    if (this.h.playerAt(name)) {
      const c = await this.step(`on the way to ${name}`, () => this.h.come(name));
      if (this.aborted) return { to: 'carried', why: this.carryHint() };
      if (c.ok) {
        this.phase = `handing them to ${name}`;
        const h = await this.h.handOver(name);
        if (h.stacks > 0 || h.worn.length > 0) {
          // a stack the player did not take within its pick-up delay comes back to the bot: marked theirs again, and
          // handed over once more
          const back = await this.takenBack(name);
          if (back > 0 && !this.aborted) {
            const c2 = await this.step(`on the way to ${name}`, () => this.h.come(name));
            if (c2.ok && !this.aborted) await this.h.handOver(name);
          }
          const left = back > 0 ? await this.takenBack(name) : 0;
          return { to: 'player', stacks: Math.max(0, h.stacks - left), ...(h.worn.length ? { worn: h.worn } : {}), ...(left > 0 ? { left } : {}) };
        }
        why = `the hand-over did not work`;
      } else why = `I could not get to ${name} (${reasonWords(c.reason)})`;
    }
    const home = await this.step('on the way home', () => this.h.goHome());
    if (this.aborted) return { to: 'carried', why: this.carryHint() };
    if (!home) return { to: 'carried', why: `${why} and I have no home to store them: ${this.carryHint()}` };
    if (!home.ok) return { to: 'carried', why: `${why} and the way home failed (${reasonWords(home.reason)}): ${this.carryHint()}` };
    const p = await this.step('putting them in a chest at home', () => this.h.park(name, this.cancelled));
    if (this.aborted) return { to: 'carried', why: this.carryHint() };
    if (p.stacks === 0 && p.left > 0) return { to: 'carried', why: `${why} and ${p.why ?? 'no chest at home took them'}: ${this.carryHint()}` };
    return { to: 'chest', stacks: p.stacks, chests: p.chests, why, ...(p.left > 0 ? { left: p.left, leftWhy: p.why ?? 'no room' } : {}) };
  }
}

// ---- the wiring ------------------------------------------------------------------------------------------------------

/** What `!recover` with no death known says. */
export function noDeathLine(name: string, prefix = '!'): string {
  return `I know no death of ${name} (no waypoint ${deathWaypointName(name)}): the death notice keeps one when an owner or member dies (${prefix}set deathNotice on)`;
}

export interface RecoverControl {
  job(): RecoverJob | undefined;
  marks: RecoveredMarks;
  watch: DropWatch;
}

const controls = new WeakMap<object, RecoverControl>();
/** The afk task's `!recover` (tests, status). */
export function recoverControlOf(task: object): RecoverControl | undefined {
  return controls.get(task);
}

/**
 * The afk task's row (tasks/registry.ts, after the trade and mending rows): `!recover [name] | stop | status`, the marks
 * of the recovered things on the bot's inventory, and the watch of the drops at a death.
 */
export function registerRecoverCommands(d: CommandDeps): RecoverControl | undefined {
  const { chat, processes, mobility: mob, pve, skills, world } = d;
  const usage = `usage: ${chat.prefix}recover [player] | stop | status`;
  if (!processes || !mob || !pve || !skills || !world) {
    chat.register({ name: 'recover', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('recover')) });
    return undefined;
  }
  const log = d.log;
  const inv = world.inventory;
  const allSlots = (): (ItemStack | null)[] => [...inv.slots.slice(0, 36), ...(inv.window(WINDOW_ARMOR)?.slots ?? [null, null, null, null]).slice(0, 4), ...(inv.window(WINDOW_OFFHAND)?.slots ?? [null]).slice(0, 1)];
  const marks = new RecoveredMarks({ slots: allSlots, log });
  setRecoveredMarks(inv, marks);
  let queued = false;
  const offInv = inv.onChange(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      marks.update();
    });
  });
  const watch = new DropWatch({ source: d.conn, selfName: () => d.selfName(), bot: () => ({ dim: world.self.dimension, pos: mob.position() }) });
  const mover = settingsMover(skills, d.settings);
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const cancelSkills = (): void => {
    if (pve.mover.nav.busy) pve.mover.cancel();
    skills.cancel();
  };
  const itemsAt = (p: Vec3, r: number): string[] =>
    [...world.entities.values()].filter((e: EntityInfo) => e.type === 'minecraft:item' && Math.hypot(e.pos.x - (p.x + 0.5), e.pos.y - p.y, e.pos.z - (p.z + 0.5)) <= r).map((e) => String(e.runtimeId));
  let job: RecoverJob | undefined;
  /** The death each player's things were fetched from (its time), so a second `!recover` only hands them over. */
  const fetchedFrom = new Map<string, number | undefined>();

  const host: RecoverHost = {
    botDim: () => world.self.dimension,
    botPos: () => mob.position(),
    freeSlots: () => inv.freeSlots().filter((i) => i < 36).length,
    makeRoom: async (need, cancelled) => {
      const home = homeControlOf(d.task);
      if (!home || !d.task.home?.get()) return undefined;
      const reach = home.logistics.inReach();
      if (!reach.inReach) return `I went with ${host.freeSlots()} free slots: not at home to make room (${reach.why ?? 'too far'})`;
      const before = host.freeSlots();
      const p = home.start({ kind: 'unload' });
      await p.result;
      if (cancelled()) return undefined;
      const after = host.freeSlots();
      log.info(`recover: made room for ${plural(need, 'stack')}: ${before} -> ${after} free slots`);
      return after - before < need ? `${after} free slots after unloading at home` : undefined;
    },
    teleportBlocked: async () => {
      const t = testControlOf(d.task);
      if (!t) return 'no way to send the game\'s commands';
      const s = await t.ops.ensure();
      return s.state === 'op' ? undefined : 'I am not an operator here';
    },
    teleport: async (spot, cancelled) => {
      const t = testControlOf(d.task)!;
      const known = new Set(itemsAt(mob.position() ?? spot, 6));
      const r = await teleportDrops((c) => t.runner.run(c), spot, { cancelled, sleep });
      if (!r.moved) return { ...r, got: 0 };
      // the items land on the bot: the server hands them over as their pickup delay ends
      const arrived = new Set<string>();
      const t0 = Date.now();
      while (Date.now() - t0 < TELEPORT_PICKUP_MS && !cancelled()) {
        await sleep(250);
        const near = itemsAt(mob.position() ?? spot, 6).filter((id) => !known.has(id));
        for (const id of near) arrived.add(id);
        if (Date.now() - t0 > 1000 && near.length === 0) break;
      }
      const left = itemsAt(mob.position() ?? spot, 6).filter((id) => !known.has(id)).length;
      return { ...r, got: Math.max(0, Math.max(r.found, arrived.size) - left) };
    },
    portal: (dim) => {
      const p = processes.add(
        new PortalProcess(dim, {
          world,
          loop: mob.loop,
          mover,
          grid: skills.nav.grid,
          waypoints: waypointStoreOf(d.task),
          position: () => (mob.loop.state.ready ? mob.loop.state.pos : undefined),
          radius: () => d.settings.get('portalRadius'),
          log,
          onTrip: bookTrip(d.task), // Track NP1: both portals into the book
        }),
      );
      return p.result;
    },
    walk: (spot, label) => pve.walk({ type: 'near', p: { x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 }, r: 3 }, { timeoutTicks: RECOVER_WALK_TICKS }, label),
    itemsAt,
    collect: async (spot, r) => {
      const c = { x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 };
      // the trip's walk ended near the spot: no second walk in; a walk in that fails close by still picks up (a spot in
      // lava has no cell within 2 the walk may stand on, and the pick-up walks to each stack itself)
      const within = (h: number, v: number): boolean => {
        const me = mob.position();
        return !!me && Math.hypot(me.x - c.x, me.z - c.z) <= h && Math.abs(me.y - c.y) <= v;
      };
      const walkIn = async (g: NavGoal, o?: GotoOptions): Promise<SkillResult> => {
        if (within(4, 3)) return { ok: true };
        const w = await mover.goto(g, o);
        return w.ok || !within(RECOVER_CLOSE_ENOUGH, 4) ? w : { ok: true };
      };
      const p = processes.add(new RecoverProcess({ goto: walkIn, collect: (rad, ticks, o) => skills.collect(rad, ticks, { ...o, hard: true }), cancel: cancelSkills, log }, { spot: c, walkTicks: 1200, collectTicks: RECOVER_COLLECT_TICKS, radius: r }));
      const res = await p.result;
      return { reason: res.reason };
    },
    playerAt: (name) => pve.playerFeet(name),
    come: (name) => pve.come(name),
    handOver: async (name) => {
      const kit = survivalKitOf(d.task);
      const mine = marks.list(name);
      const worn = mine.filter((m) => m.slot >= 36).map((m) => m.name);
      if (!kit) return { stacks: 0, worn };
      // face the player and aim over their head, so the stacks fly to them, not to the bot's feet
      const e = findPlayer(world.entities, name);
      if (e) {
        const f = entityFeet(e);
        await skills.lookAt({ x: f.x, y: f.y + 3, z: f.z }).catch(() => undefined);
      }
      let dropped = 0;
      for (const m of mine.filter((x) => x.slot < 36)) {
        const st = inv.slots[m.slot];
        if (!st || st.count <= 0 || st.name !== m.name) continue;
        // only this slot, only the player's part of it
        const others = new Set(inv.slots.slice(0, 36).map((x, j) => (j !== m.slot && x?.name === st.name ? j : -1)).filter((j) => j >= 0));
        marks.release(name, [m.slot]);
        const r = await kit.drop(st.name, Math.min(m.count, st.count), others);
        if (r.dropped > 0) dropped++;
        else log.warn(`recover: dropping ${m.count} ${m.name} for ${name}: ${r.reason ?? 'failed'}`);
      }
      return { stacks: dropped, worn };
    },
    goHome: () => {
      const h = d.task.home?.get();
      if (!h) return Promise.resolve(undefined);
      return pve.walk({ type: 'near', p: { x: h.x + 0.5, y: h.y, z: h.z + 0.5 }, r: 2 }, { timeoutTicks: RECOVER_WALK_TICKS }, 'home');
    },
    park: async (name, cancelled) => {
      const home = homeControlOf(d.task);
      const held = (): number[] => [...new Set(marks.list(name).filter((m) => m.slot < 36).map((m) => m.slot))];
      const before = held();
      if (!home) return { chests: [], stacks: 0, left: before.length, why: `no chests known at home (${chat.prefix}chests scan)` };
      // a step of its own: a flee or a fight pauses it, and the resume parks what is still carried (the whole slot: the
      // player's part of a stack that held some of the bot's own too)
      const p = processes.add(new WorkProcess('fetch park', `putting ${name}'s things in a chest at home`, (c) => home.logistics.park(() => c() || cancelled(), held()), cancelSkills));
      const r = await p.result;
      const after = new Set(held());
      marks.release(name, before.filter((i) => !after.has(i)));
      const chests = [...new Set((r?.moved ?? []).map((m) => m.to))];
      return { chests, stacks: before.length - after.size, left: after.size, ...(r?.reason ? { why: r.reason === 'interrupted' ? 'stopped' : r.reason } : !r ? { why: 'stopped' } : {}) };
    },
    marks,
    wait: sleep,
    log,
  };

  /** A target, or `column` for a death waypoint of x and z only (a fall far away) whose ground the bot does not know. */
  const target = (name: string): RecoverTarget | { column: { x: number; z: number }; wp: string } | undefined => {
    const store = waypointStoreOf(d.task);
    if (!store) return undefined;
    const base = deathWaypointName(name);
    for (const dim of [OVERWORLD, NETHER, THE_END]) {
      const w = store.get(dimWaypointName(dim, base));
      if (!w) continue;
      // x and z only: the ground below where the player was last seen falling, once the bot's world has that column
      const y = w.y ?? (dim === world.self.dimension ? groundBelow((p) => world.blockAt(p), { x: w.x, y: WORLD_TOP, z: w.z }, WORLD_TOP + 64) : undefined);
      if (y === undefined) return { column: { x: w.x, z: w.z }, wp: base };
      const rec = deathNoticeOf(d.task)?.last(name);
      const mine = rec?.waypoint === w.name ? rec : undefined;
      const recT = mine?.t;
      const atT = Date.parse(w.at);
      const t = recT ?? (Number.isFinite(atT) ? atT : undefined);
      const loss = mine ? causeOf(mine.key).loss : lossOfWords(w.note);
      const spot = { x: w.x, y, z: w.z };
      const seen = watch.seen(name, spot, dim, t);
      return { name: mine?.name ?? name, spot, dim, loss, words: w.note && w.note !== 'died' ? w.note : '', ...(t !== undefined ? { t } : {}), ...(seen !== undefined ? { seen } : {}) };
    }
    return undefined;
  };

  const ownName = (sender: Sender): string | undefined => (sender.kind === 'player' ? strip(sender.name) : undefined);

  const start = (sender: Sender, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void => {
    // the world kept their things (keepInventory at that death, else now): nothing to fetch, whatever the setting says
    const who = args.join(' ').trim() || ownName(sender);
    if (who && marks.held(who).stacks === 0 && (deathNoticeOf(d.task)?.last(who)?.kept ?? keepsInventory(d.conn)) === true) {
      reply(recoverKeptLine(who, who.toLowerCase() === ownName(sender)?.toLowerCase()));
      return;
    }
    if (!d.settings.get('recover')) {
      reply(`recover is off: ${chat.prefix}set recover on turns it on (an owner's setting); then ${chat.prefix}recover sends me to where you died to fetch your things`);
      return;
    }
    if (job) {
      reply(`recover: busy already (${job.target.name}'s things: ${job.phase}; ${chat.prefix}recover stop ends it)`);
      return;
    }
    const role: Role = currentScope()?.role ?? chat.roleOf(sender);
    const me = ownName(sender);
    const name = args.join(' ').trim() || me;
    if (!name) {
      reply(usage);
      return;
    }
    if (!roleAllows(role, 'owner') && name.toLowerCase() !== me?.toLowerCase()) {
      reply(`recover: a member may send me only for their own things (${chat.prefix}recover); an owner may send me for anyone's`);
      return;
    }
    const held = marks.held(name);
    const found = target(name);
    if (found && 'column' in found && held.stacks === 0) {
      reply(recoverColumnLine(name, found.column, found.wp, chat.prefix));
      return;
    }
    const t = found && !('column' in found) ? found : undefined;
    if (!t && held.stacks === 0) {
      // a death the notice placed nowhere (the void can leave no spot): its cause still says what is left
      const rec = deathNoticeOf(d.task)?.last(name);
      const c = rec && causeOf(rec.key).loss === 'void' ? recoverCheck({ target: { name: rec.name, spot: { x: 0, y: 0, z: 0 }, dim: OVERWORLD, loss: 'void', words: '' }, bot: { dim: world.self.dimension, pos: undefined } }) : undefined;
      reply(c && !c.go ? c.why : noDeathLine(name, chat.prefix));
      return;
    }
    const handOnly = held.stacks > 0 && (!t || fetchedFrom.get(name.toLowerCase()) === t.t);
    const tgt: RecoverTarget = t ?? { name, spot: mob.position() ?? { x: 0, y: 0, z: 0 }, dim: world.self.dimension, loss: 'none', words: '' };
    let first: string;
    if (handOnly) first = `I carry ${stacks(held.stacks)} of ${tgt.name}'s things: bringing them to ${tgt.name}`;
    else {
      const teleport = d.settings.get('recoverTeleport') && tgt.dim === world.self.dimension;
      const blocks = (p: Vec3) => world.blockAt(p);
      const c = recoverCheck({ target: tgt, bot: { dim: world.self.dimension, pos: mob.position() }, ...(tgt.dim === world.self.dimension ? { lava: lavaShare(blocks, tgt.spot) } : {}), teleport });
      if (!c.go) {
        reply(c.why);
        return;
      }
      first = c.line;
    }
    reply(first, 'quiet');
    const j = new RecoverJob({ target: tgt, host, processes, teleport: !handOnly && d.settings.get('recoverTeleport'), handOnly, before: processes.userProcesses() });
    job = j;
    if (!handOnly) fetchedFrom.set(tgt.name.toLowerCase(), tgt.t);
    void j.run().then(
      (r) => {
        log.info(`recover: ${r.line}`);
        reply(r.line, END_LINE);
        if (job === j) job = undefined;
      },
      () => {
        if (job === j) job = undefined;
      },
    );
  };

  chat.register({
    name: 'recover',
    help: '[player] | stop | status (fetch your things from where you died and hand them back: to you, else into a chest at home)',
    tier: 'more',
    group: 'go',
    example: '!recover',
    run: ({ sender, args, reply }) => {
      const a = (args[0] ?? '').toLowerCase();
      if (args.length === 1 && a === 'stop') {
        if (!job) reply('recover: nothing to stop');
        else {
          job.stop('stopped');
          for (const p of processes.userProcesses()) if (!job.before.has(p)) processes.stop(p, 'stopped');
          reply('recover: stopping');
        }
        return;
      }
      if (args.length === 1 && a === 'status') {
        const owners = marks.owners().map((o) => `${stacks(marks.held(o).stacks)} of ${o}'s`);
        reply(`recover: ${job ? `${job.target.name}'s things: ${job.phase}` : 'idle'}${owners.length ? `; I carry ${owners.join(', ')}` : ''}${d.settings.get('recover') ? '' : ` (off: ${chat.prefix}set recover on)`}`);
        return;
      }
      start(sender, args, reply);
    },
  });

  const control: RecoverControl = { job: () => job, marks, watch };
  controls.set(d.task, control);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    job?.stop('the bot was stopped');
    offInv();
    watch.dispose();
    setRecoveredMarks(inv, undefined);
    stop();
  };
  log.info('recover: !recover ready');
  return control;
}

/** The marks a player's things have now (for the end line's tests and status). */
export function marksText(list: readonly Mark[]): string {
  return list.map((m) => `${m.count} ${m.name} (slot ${m.slot})`).join(', ');
}
