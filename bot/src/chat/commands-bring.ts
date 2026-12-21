// `!bring` (docs/dev/home.md "Bring", decision 0040), owner-only like every command: the
// second verb next to `!get`. `!get` makes new things and ends at home (`!unload`); `!bring` takes
// things already stored in the chests at home (by the chest memory, `!stock`) and carries them to the
// owner.
//
//   !bring <item> [n] [to <player>|home]   bringing 64 torches to Steve (from 2 chests)
//                                          ... brought 64 torches (from 2 chests)
//   !bring stop | status
//
// The item is any name the `!get` catalog knows (aliases too: `iron`, `wood`) or any item the chest
// memory or the inventory knows (`!bring shulker`, `!bring torches 64`). n defaults to one stack. What
// the bot carries counts first; then the nearest chests by the memory's counts; full shulker boxes
// holding the item only when the loose stacks are not enough (the whole box comes along; the reply
// says so). decision 0052: half a box of the item or more still needed: whole boxes mostly
// full of it come first (`!bring dirt 1000`: a full box, then loose stacks); less: the items are taken
// out of a box next to the bot and the box goes back (`!bring dirt 10` from boxes only: 10 dirt). The delivery is `!come`'s walk (the tracked player, else the locator bar's position; a
// long trip eats first) and stops within 2 blocks; `home`, the console, or an owner who is not online:
// the bot carries the items home and says so. A user process (BringProcess): flee, guard and night
// pre-empt it as usual and it carries on afterwards.
//
// Track RF35: a bring with nobody to bring it to never starts a long walk. `!bring ... from ender` walks only to a
// player who is online (the one named, else the asker) or home when `home` is said; otherwise the items stay with the
// bot where it stands (`took 1 cobblestone (from ...); Alex is not online, so I keep them here`): on the Realm the
// bring from the ender chest 20 000 blocks from home with the owner offline walked home for 1 cobblestone. A plain
// bring for a player who is not online is refused when home is more than BRING_HOME_NEAR off (it would walk home to the
// chests and stay there), and a player gone offline during the walk gets the items taken home only from within
// BRING_HOME_NEAR, else kept where the bot stands. A second bring while one runs waits for it (queued, at most
// BRING_QUEUE_MAX), not stopping it: two brings sent 6 s apart stopped the first and failed the second `busy with the
// ender chest`.
//
// The `!get` hint: `!get iron 16` with at least 16 iron in the chests replies
// `getting 16 iron: the chests hold 128 (!bring iron 16 fetches it); mining iron_ore anyway` (setting
// `getSuggestsBring`); `!get` still never takes from chests.
import type { Vec3 } from '../connection/types.ts';
import type { RuntimeSettings } from '../config/settings.ts';
import type { Logger } from '../log.ts';
import type { ChestRecord } from '../world/cache/chests.ts';
import { bringMatches, countOf, defaultCount, itemsText, parseBringArgs, planBring, resolveBringItem, stockOf, type BringItem } from '../skills/home/bring.ts';
import { roomLine, type WithdrawReport } from '../skills/home/logistics.ts';
import type { Lookup } from '../skills/items/catalog.ts';
import { BringProcess, bringTarget, type BringJob, type BringResult, type BringRunner, type DeliverResult } from '../tasks/process/bring.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { navRemaining } from '../tasks/process/goto.ts';
import type { ProcessManager } from '../tasks/process/manager.ts';
import type { Sender } from './chat.ts';
import { getControllerOf } from './commands-get.ts';
import { homeControlOf } from './commands-home.ts';
import { keepBoxNameOf, notCarriedBoxSlots } from '../skills/home/boxing.ts';
import { plural } from '../core/style.ts';
import { flightKitMemoryOf } from '../skills/fly/kit.ts';
import { sessionWords } from '../skills/home/ender.ts'; // Track EC1 // the slot `!fly box` named
import type { TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { currentScope, inScope, type CommandScope } from '../core/scope.ts'; // Track RF35: a waiting bring starts in its own command's scope

export interface BringExtra {
  logger?: Logger | undefined;
}

/** What the controller needs (the afk task's parts; faked in the unit tests). */
export interface BringHost {
  processes: Pick<ProcessManager, 'add' | 'stop' | 'paused'>;
  /** The chest memory around home (HomeLogistics.records). */
  records(): ChestRecord[];
  /** Item names in the inventory (slots 0..35, with counts). */
  inventory(): { name: string; count: number }[];
  home(): Vec3 | undefined;
  runner: BringRunner;
  settings: Pick<RuntimeSettings, 'get'>;
  /**
   * Track EC1: the bot's ender chest as last seen (`!bring ... from ender`; the chests' replies name what it holds), and why
   * none can be used now (undefined: one can).
   */
  ender?: { counts(): Record<string, number>; readAt: number; why(): string | undefined };
  /** Track RF35: the player is online (tracked or on the locator bar); without it every player counts as online. */
  online?(name: string): boolean;
  /** Track RF35: the bot's feet (how far home is). */
  position?(): Vec3 | undefined;
}

/** Track RF35: a plain bring for a player not online is refused when home is farther than this (blocks, level). */
export const BRING_HOME_NEAR = 64;
/** Track RF35: brings waiting for the one under way, at most. */
export const BRING_QUEUE_MAX = 8;

/**
 * Track RF35: where the items go when the player a bring is for is not online at the walk's start: a bring out of the
 * ender chest keeps them where the bot stands; a plain one takes them home when home is within BRING_HOME_NEAR (`off`
 * blocks), else keeps them too. `home`: the caller walks home with the fallback words.
 */
export function offlineFallback(job: Pick<BringJob, 'ender'>, name: string, off: number): { ok: true; at: 'here' | 'home'; fallback: string } {
  if (!job.ender && off <= BRING_HOME_NEAR) return { ok: true, at: 'home', fallback: `${name} is not online, so I took them home` };
  return { ok: true, at: 'here', fallback: `${name} is not online, so I keep them here${job.ender || !Number.isFinite(off) ? '' : ` (home is ${Math.round(off)} blocks off)`}` };
}

/** Track RF35: the level distance from `p` to home's cell centre (Infinity when either is unknown). */
export function homeOff(p: Vec3 | undefined, home: Vec3 | undefined): number {
  return p && home ? Math.hypot(home.x + 0.5 - p.x, home.z + 0.5 - p.z) : Infinity;
}

type Found = Extract<Lookup, { command: string }>;

/** Item names the memory and the inventory know (for the word -> names resolution). */
function knownNames(records: readonly ChestRecord[], inv: readonly { name: string }[]): Set<string> {
  const out = new Set<string>();
  for (const r of records) {
    for (const k of Object.keys(r.contents)) out.add(k);
    for (const k of Object.keys(r.inBoxes ?? {})) out.add(k);
  }
  for (const s of inv) out.add(s.name);
  return out;
}

/** `brought 64 torches (from 2 chests)`, `brought 1 shulker box holding 2 diamonds home (...)`, `bring: ...` */
export function endLine(job: BringJob, r: BringResult | undefined): string {
  if (!r) return 'bring: stopped';
  const w = r.withdraw;
  const word = job.item.word;
  const boxItems = w.boxes.reduce((a, b) => a + b.items, 0);
  const looseNames = Object.keys(w.taken).filter((k) => !w.boxes.some((b) => b.name === k) || job.item.boxes);
  const label = looseNames.length === 1 ? looseNames[0]! : job.item.names.length === 1 ? job.item.names[0]! : word;
  const loose = Math.min(w.carried, Math.max(0, job.want - boxItems));
  if (!r.deliver) {
    if (job.ender) return `bring: took no ${word} out of my ender chest${w.reason ? `: ${w.reason}` : ''}`; // Track EC1
    if (w.reason === 'no_home') return 'bring: no home set (!home set)';
    // nothing taken for want of room (not at home, nothing to unload): say so, not "held less"
    if (w.reason === 'inventory_full') return `bring: took no ${word}: my inventory is full${w.room?.why ? ` (no room made: ${w.room.why})` : ''}`;
    return `bring: found no ${word}: the chests held less than remembered (!chests scan reads them again; !get ${word} makes new ones)`;
  }
  const what: string[] = [];
  if (loose > 0 || w.boxes.length === 0) what.push(itemsText(loose, label));
  if (w.boxes.length) what.push(`${itemsText(w.boxes.length, w.boxes[0]!.name)} holding ${itemsText(boxItems, job.item.names[0] ?? word)}`);
  const text = what.join(' and ');
  const notes: string[] = [];
  notes.push(job.ender ? (w.from.length ? `from ${w.from[0]}` : 'I carried them') : w.from.length ? `from ${plural(w.from.length, 'chest')}` : 'I carried them'); // Track EC1
  const short = job.want - loose - boxItems;
  if (short > 0) notes.push(`${short} short: ${job.ender ? 'my ender chest holds no more' : 'the chests hold no more'}`);
  if (w.boxes.length) notes.push(`${w.boxes.length === 1 ? 'a full shulker box' : `${w.boxes.length} full shulker boxes`} out of ${[...new Set(w.boxes.map((b) => b.from))].join(', ')}`);
  // items taken out of a box next to the bot, the box put back
  for (const e of w.extracted ?? []) if (e.items > 0 || !e.back) notes.push(`${e.items} taken out of a shulker box from ${e.from}${e.back ? ', the box went back' : '; the box goes back to that chest later'}`);
  if (w.notes?.length) notes.push(...w.notes); // an earlier box not back yet
  const room = roomLine(w); // the stacks unloaded at home first, or why none were
  if (room) notes.push(room);
  if (w.reason === 'inventory_full') notes.push('my inventory is full');
  const d = r.deliver;
  if (!d.ok) return `bring: carrying ${text} but could not get to ${bringTarget(job)}: ${d.reason ?? 'failed'}`;
  // (Track RF35: kept where the bot stands: no one to bring them to)
  if (d.at === 'here') return `took ${text} (${notes.join('; ')}); ${d.fallback ?? 'I keep them here'}`;
  return `brought ${text}${d.at === 'home' ? ' home' : ''} (${notes.join('; ')})${d.fallback ? `; ${d.fallback}` : ''}`;
}

/**
 * Track RF57 (Realm check 53): the chat's short form of a bring's end line (RF53's end rule: the whole line goes to the
 * panel and the log): what was brought and where, and an owner who was not online in a few words. On the Realm
 * `brought 1 ender_chest home (from 1 chest); <owner> is not online, so I took them home` was 86 bytes in chat.
 * Undefined: no delivery (the full line's own reason is its short form).
 */
export function endShort(r: BringResult | undefined, line: string): string | undefined {
  const d = r?.deliver;
  if (!d?.ok || !/^(brought|took) /.test(line)) return undefined;
  const cut = line.indexOf(' (');
  const head = cut > 0 ? line.slice(0, cut) : line;
  const who = d.fallback ? /^(.+?) is not online/.exec(d.fallback)?.[1] : undefined;
  const short = / \d+ short: /.exec(line)?.[0].trim().replace(/:$/, '');
  return `${head}${short ? ` (${short})` : ''}${who ? `; ${who} offline` : ''}`;
}

export class BringController {
  private readonly h: BringHost;
  job: { job: BringJob; process: BringProcess; startedAt: number } | undefined;
  last: { job: BringJob; result: BringResult | undefined; line: string } | undefined;

  constructor(h: BringHost) {
    this.h = h;
  }

  /** The `!get` hint (undefined when the chests do not hold n, or getSuggestsBring is off). */
  hint(f: Found, typed: string): string | undefined {
    if (!this.h.settings.get('getSuggestsBring') || f.count <= 0) return undefined;
    const records = this.h.records();
    const item = resolveBringItem(typed, knownNames(records, []));
    const s = stockOf(records, item);
    const total = s.loose + s.boxed;
    if (total < f.count) return undefined;
    return `getting ${f.count} ${typed}: the chests hold ${total} (!bring ${typed} ${plural(f.count, 'fetch', 'fetches')} it)`;
  }

  run(sender: Sender, args: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const a = (args[0] ?? '').toLowerCase();
    if (args.length === 0) return reply('usage: !bring <item> [n] [from ender] [to <player>|home] | stop | status');
    if (args.length === 1 && a === 'stop') return reply(this.stop());
    if (args.length === 1 && a === 'status') return reply(this.status());
    const p = parseBringArgs(args);
    if ('error' in p) return reply(`usage: !bring <item> [n] [from ender] [to <player>|home] (${p.error})`);
    const home = this.h.home();
    let to: BringJob['to'];
    let note = '';
    if (p.to === 'home') to = { home: true };
    else if (p.to) to = { player: p.to };
    else if (sender.kind === 'player') to = { player: sender.name.replace(/§./g, '') };
    else if (p.ender) {
      to = { here: true }; // Track RF35: no walk home unless `home` is said
      note = ' (the console has no position: I keep them here)';
    } else {
      to = { home: true };
      note = ' (the console has no position)';
    }
    // Track RF35: a player who is not online is no one to bring to
    const away = 'player' in to && !(this.h.online?.(to.player) ?? true) ? to.player : undefined;
    if (away && p.ender) {
      to = { here: true };
      note = ` (${away} is not online: I keep them here)`;
    }
    const records = this.h.records();
    const inv = this.h.inventory();
    const ender = this.h.ender;
    const enderCounts = ender && ender.readAt > 0 ? ender.counts() : undefined;
    const item: BringItem = resolveBringItem(p.name, new Set([...knownNames(records, inv), ...Object.keys(enderCounts ?? {})]));
    const want = p.count ?? defaultCount(item);
    let carried = 0;
    for (const s of inv) if (bringMatches(item, s.name)) carried += s.count;
    const inEnder = enderCounts ? countOf(item, enderCounts) : 0;
    const who0 = bringTarget({ to });
    if (p.ender) {
      // Track EC1: out of the bot's ender chest (no home needed: it is wherever the bot is)
      if (!ender) return reply('bring: no ender chest skill here');
      if (enderCounts && inEnder === 0) return reply(`bring: my ender chest held no ${item.word} when I last opened it (!stock ender)`);
      const no = ender.why();
      if (no) return reply(`bring: ${no}`);
      const job: BringJob = { item, want, to, ender: true };
      const there = enderCounts ? `${inEnder} there when I last looked` : '';
      const head = 'here' in to ? `taking ${itemsText(want, item.word)} out of my ender chest${there ? ` (${there})` : ''}` : `bringing ${itemsText(want, item.word)} to ${who0} (from my ender chest${there ? `: ${there}` : ''})`;
      return this.begin(job, `${head}${note}`, reply);
    }
    if (!home) return reply('bring: no home set (!home set)');
    // Track RF35: nobody to bring it to, and home (where the chests are) far: no walk there
    const off = homeOff(this.h.position?.(), home);
    const nobody = away ? `${away} is not online` : !p.to && sender.kind !== 'player' ? 'the console has no position' : undefined;
    if (nobody && Number.isFinite(off) && off > BRING_HOME_NEAR) return reply(`bring: ${nobody} and home is ${Math.round(off)} blocks off: nobody to bring ${item.word} to (!bring ${item.word} home fetches them home)`);
    const plan = planBring(records, item, want, carried);
    const known = records.filter((r) => r.readAt > 0).length;
    const enderHint = inEnder > 0 ? `${inEnder} in my ender chest: !bring ${item.word} from ender` : undefined; // Track EC1
    if (carried === 0 && plan.loose + plan.boxed === 0) {
      if (enderHint) return reply(`bring: no ${item.word} in the chests I know; ${enderHint}`);
      if (known === 0) return reply('bring: I know no chest near home yet (!chests scan)');
      return reply(`bring: no ${item.word} in the ${plural(known, 'container')} I know (!stock ${item.word}; !get ${item.word} makes new ones)`);
    }
    const job: BringJob = { item, want, to };
    const parts: string[] = [];
    const chests = new Set(plan.sources.map((s) => s.key)).size;
    if (plan.carried > 0) parts.push(`${Math.min(plan.carried, want)} carried`);
    if (chests > 0) parts.push(`from ${plural(chests, 'chest')}`);
    const boxes = plan.sources.reduce((a, s) => a + (s.boxes ?? 0), 0);
    if (boxes > 0) parts.push(boxes === 1 ? 'a full shulker box comes along' : `${boxes} full shulker boxes come along`);
    if (plan.sources.some((s) => s.extract)) parts.push('some taken out of a shulker box, which goes back');
    if (plan.short > 0) parts.push(`only ${want - plan.short} known: ${plan.short} short${enderHint ? `; ${enderHint}` : ''}`);
    const who = bringTarget(job);
    this.begin(job, `bringing ${itemsText(want, item.boxes ? 'shulker_box' : item.word)} to ${who}${parts.length ? ` (${parts.join(', ')})` : ''}${note}`, reply);
  }

  /** Track RF35: brings sent while one runs, started in their own command's scope when it ends. */
  readonly queue: { job: BringJob; reply: (m: string, tag?: TagLike) => void; scope: CommandScope | undefined }[] = [];

  /** The start line and the start, or (Track RF35) a place in the queue behind the bring under way. */
  private begin(job: BringJob, head: string, reply: (m: string, tag?: TagLike) => void): void {
    const busy = this.job && !this.job.process.done;
    if (busy && this.queue.length >= BRING_QUEUE_MAX) return reply(`bring: ${plural(this.queue.length, 'bring')} wait already (!bring stop ends them)`);
    reply(`${head}${busy ? ` (after the bring under way${this.queue.length ? ` and ${plural(this.queue.length, 'other')}` : ''})` : this.h.processes.paused ? ' (held: !resume)' : ''}`);
    if (busy) {
      this.queue.push({ job, reply, scope: currentScope() });
      return;
    }
    this.start(job, reply);
  }

  private start(job: BringJob, reply: (m: string, tag?: TagLike) => void): void {
    const proc = this.h.processes.add(new BringProcess(this.h.runner, job));
    const entry = { job, process: proc, startedAt: Date.now() };
    this.job = entry;
    void proc.result.then((r) => {
      const line = endLine(job, r);
      this.last = { job, result: r, line };
      if (this.job === entry) this.job = undefined;
      // (Track RF35: a stopped bring ends the ones waiting too; one that ended by itself starts the next)
      const dropped = r ? 0 : this.queue.splice(0).length;
      const short = dropped ? undefined : endShort(r, line);
      reply(dropped ? `${line}; ${plural(dropped, 'waiting bring')} dropped` : line, { level: 'quiet', end: short ?? true }); // Track RF57: an end line (short in chat)
      const next = r ? this.queue.shift() : undefined;
      if (next) inScope(next.scope, () => this.start(next.job, next.reply));
    });
  }

  stop(): string {
    const j = this.job;
    const waiting = this.queue.splice(0).length;
    const also = waiting ? ` and ${plural(waiting, 'waiting bring')}` : '';
    if (!j || j.process.done) return waiting ? `stopped ${plural(waiting, 'waiting bring')}` : 'bring: nothing to stop';
    const line = j.process.status().line;
    this.h.processes.stop(j.process, 'stopped');
    return `stopped ${line}${also}`;
  }

  status(): string {
    const j = this.job;
    if (j && !j.process.done) return `bring: ${j.process.status().line}`;
    return `bring: idle${this.last ? ` (last: ${this.last.line})` : ''}`;
  }
}

const controllers = new WeakMap<object, BringController>();

/** Register `!bring` on the afk task (tasks/registry.ts, one line, after the home logistics). */
export function registerBringCommands(d: CommandDeps, extra: BringExtra = {}): BringController | undefined {
  const { processes, mobility: mob, pve } = d;
  const home = homeControlOf(d.task);
  if (!processes || !mob || !pve || !home) {
    d.chat.register({ name: 'bring', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('bring')) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const logistics = home.logistics;
  const homePoint = (): Vec3 | undefined => d.task.home?.get();
  const interrupted = (at: DeliverResult['at']): DeliverResult => ({ ok: false, reason: 'interrupted', at });
  const goHome = async (cancelled: () => boolean, fallback?: string): Promise<DeliverResult> => {
    const h = homePoint();
    if (!h) return { ok: false, reason: 'no home set', at: 'home', ...(fallback ? { fallback } : {}) };
    const r = await pve.mover.goto({ type: 'near', p: { x: h.x + 0.5, y: h.y, z: h.z + 0.5 }, r: 2 }, { timeoutTicks: 6000 });
    if (cancelled()) return interrupted('home');
    return { ok: r.ok, ...(r.ok ? {} : { reason: r.reason ?? 'failed' }), at: 'home', ...(fallback ? { fallback } : {}) };
  };
  // Track EC1: `!bring ... from ender`: n taken out of the bot's ender chest (what it carries already is not counted: the
  // owner asked for these); a pre-empted take runs again for the rest only
  const enderTaken = new WeakMap<BringJob, number>();
  const fromEnder = async (cancelled: () => boolean, job: BringJob): Promise<WithdrawReport> => {
    const t0 = Date.now();
    const ops = home.ender;
    const before = enderTaken.get(job) ?? 0;
    const want = Math.max(0, job.want - before);
    const base: WithdrawReport = { ok: false, taken: {}, from: [], boxes: [], carried: before, chests: 0, requests: 0, ms: 0 };
    if (!ops) return { ...base, reason: 'no ender chest skill' };
    if (want <= 0) return { ...base, ok: true };
    const r = await ops.take(cancelled, (n) => bringMatches(job.item, n), want);
    const taken = r.value?.taken ?? {};
    const got = Object.values(taken).reduce((a, b) => a + b, 0);
    enderTaken.set(job, before + got);
    const why = r.value?.reason ?? r.reason ?? (got < want ? 'my ender chest held no more' : undefined);
    return { ok: r.ok && got >= want, ...(why ? { reason: why } : {}), taken, from: got > 0 ? [sessionWords(r)] : [], boxes: [], carried: before + got, chests: r.at ? 1 : 0, requests: 0, ms: Date.now() - t0 };
  };
  const runner: BringRunner = {
    withdraw: (cancelled, job): Promise<WithdrawReport> => (job.ender ? fromEnder(cancelled, job) : logistics.withdraw(cancelled, { item: job.item, want: job.want })),
    deliver: async (cancelled, job) => {
      if ('here' in job.to) return { ok: true, at: 'here' }; // Track RF35
      if ('home' in job.to) return goHome(cancelled);
      const name = job.to.player;
      let feet = pve.playerFeet(name);
      if (!feet) {
        // Track RF35: kept where the bot stands, unless home is near and the items came from there
        const f = offlineFallback(job, name, homeOff(mob.position(), homePoint()));
        return f.at === 'home' ? goHome(cancelled, f.fallback) : f;
      }
      // trip readiness (come's rule): a long trip with food or health below 14 eats first
      if (pve.prepNeeded(feet)) await pve.prepare(() => !cancelled(), () => undefined, feet);
      if (cancelled()) return interrupted('player');
      for (let leg = 0; leg < 5; leg++) {
        if (pve.trackedPlayerFeet(name)) {
          const r = await pve.follower.come(name);
          if (cancelled()) return interrupted('player');
          if (r.ok) return { ok: true, at: 'player' };
          if (r.reason !== 'not_found') return { ok: false, reason: r.reason ?? 'failed', at: 'player' };
        }
        // beyond the entity range: the locator bar, else where the player was last known
        feet = pve.locator.find(name)?.feet ?? feet;
        if (!feet) break;
        log.info(`bring: ${name} is beyond the entity range; walking to ${feet.x.toFixed(1)} ${feet.y.toFixed(1)} ${feet.z.toFixed(1)}`);
        const r = await pve.mover.goto({ type: 'near', p: { x: feet.x, y: Math.round(feet.y), z: feet.z }, r: 2 }, { timeoutTicks: 2400, sprint: true });
        if (cancelled()) return interrupted('player');
        if (!r.ok && !pve.trackedPlayerFeet(name)) return { ok: false, reason: r.reason ?? 'failed', at: 'player' };
        if (r.ok && !pve.trackedPlayerFeet(name)) return { ok: false, reason: `${name} was not there`, at: 'player' };
      }
      return { ok: false, reason: 'not_found', at: 'player' };
    },
    cancel: () => {
      pve.follower.stop();
      mob.skills.cancel();
    },
    remaining: () => navRemaining(mob.skills.nav, mob.position()),
  };
  const c = new BringController({
    processes,
    records: () => logistics.records(),
    inventory: () => {
      // the bot_loot boxes and the fireworks box are no "already carried" boxes (nor a box that
      // holds items; the slot `!fly box` named counts as the fireworks box)
      const kept = notCarriedBoxSlots(mob.world.inventory, keepBoxNameOf(d.task), flightKitMemoryOf(d.task).namedBoxSlot);
      return mob.world.inventory.slots.slice(0, 36).flatMap((s, i) => (!!s && s.count > 0 && !kept.has(i) ? [{ name: s.name, count: s.count }] : []));
    },
    home: homePoint,
    runner,
    settings: d.settings,
    online: (name) => pve.playerFeet(name) !== undefined, // Track RF35
    position: () => mob.position(),
    ...(home.ender
      ? {
          ender: {
            counts: () => home.enderMemory?.().counts() ?? {},
            get readAt() {
              return home.enderMemory?.().readAt ?? 0;
            },
            why: () => home.ender!.why(),
          },
        }
      : {}),
  });
  controllers.set(d.task, c);
  const g = getControllerOf(d.task);
  if (g) g.stockHint = (f, typed) => c.hint(f, typed); // the !get hint
  d.chat.register({
    name: 'bring',
    help: '<item> [n] [to <player>|home] | stop | status (stored items to you)',
    tier: 'front', group: 'home', example: '!bring torch 64',
    run: ({ sender, args, reply }) => {
      c.run(sender, args, reply);
    },
  });
  log.info('bring: !bring ready');
  return c;
}
