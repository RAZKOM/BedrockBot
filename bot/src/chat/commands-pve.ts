// PvE / follow chat commands (docs/pve.md), owner-only like every command:
//   !follow [name] [now]    follow a player (default: whoever sent the command)
//   !come [name] [now]      walk to within 2 blocks of the player (default: the sender)
//   !stop                   cancel every command (follow / come / kill / goto / gather) and a pending home
//                           return (guard, flee and night keep running)
//   !guard [status] | on | off | <radius>
//   !kill <type> [n] [now]  kill up to n (default 1) mobs of that type within 32 blocks; players: refused
//   !sleep [on | off | status]  go to bed now (night only), or switch auto-sleep
// Trip readiness (tasks/process/readiness.ts, docs/dev/pve.md "Trip readiness"): a
// come / follow / kill trip of more than 16 blocks eats first when food or health is below 14 (the
// reply says `eating first`); at night without a chestplate it is refused unless the command ends
// with `now` (then the night process also yields to it).
// Registered by the afk task (tasks/registry.ts). Without the movement stack every command answers
// "<cmd> needs a task that can walk (...)", like !goto.
import type { Chat, Sender } from './chat.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { refusedKillType } from '../tasks/pve.ts';
import { survivalKitOf } from './commands-survival.ts';
import { classify, entityFeet, isProtected, normalizeTypeName, reachDistance } from '../skills/combat/hostiles.ts';
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { EYE_HEIGHT } from '../skills/combat/combat.ts';
import { SleepController, SLEEP_FROM, SLEEP_UNTIL } from '../skills/survival/sleep.ts';
import { NightProcess, PHANTOM_COUNT_WORDS, type NightBedEvent } from '../tasks/process/night.ts';
import { ParkedReturn } from '../tasks/process/nether-owed.ts'; // Track RF21: what `!stop` leaves at home
import { gameRulesOf } from '../world/game-rules.ts';
import { splitNow, type TripCheck } from '../tasks/process/readiness.ts';
import type { Vec3 } from '../connection/types.ts';
import { flyControlOf, type FlyControl } from './commands-fly.ts'; // the elytra flee's entry point
import { STOP_QUIET_MS } from '../tasks/process/manager.ts'; // `!stop`'s quiet (decision 0012 addendum 2026-12-09)
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export interface PveCommandDeps {
  follow(name: string, o?: { urgent?: boolean }): string;
  come(name: string, o?: { urgent?: boolean }): Promise<{ ok: boolean; reason?: string; note?: string }>; // note
  stop(): string;
  /**
   * Track RF21: after the stop, what a stopped Nether trip left in the chests at home (the return chore's note), or
   * undefined (RC21: the `!stop` reply said nothing of the elytra left at home).
   */
  stopNote?(): string | undefined;
  guard(): { on: boolean; radius: number };
  setGuard(g: { on?: boolean; radius?: number }): { on: boolean; radius: number };
  kill(type: string, n: number, o?: { urgent?: boolean; pens?: boolean }): Promise<{ ok: boolean; killed: number; want: number; reason: string; type: string; penned?: { penned: number; keep: number } }>;
  /** True when `type` must be refused (player, selectors, a player's name). */
  refused(type: string): boolean;
  behaviour(): string;
  /** The bot's own name (it does not follow itself). */
  selfName(): string;
  /** Trip readiness: refuse at night without a chestplate, and whether it eats first. `target`: a player name, or `kill:<type>`. */
  trip?(cmd: string, target: string, now: boolean): TripCheck;
  /** `!sleep`; undefined without the night process. */
  sleep?: SleepCommandDeps;
}

export interface SleepCommandDeps {
  /** Go to bed tonight: the bed, or why not. */
  request(): { ok: boolean; reason?: string; bed?: Vec3; timeOfDay?: number };
  setAuto(on: boolean): void;
  status(): string;
  /** Replies for the request until the morning or giving up. */
  onEvent(fn: (e: NightBedEvent) => void): () => void;
}

export const PVE_COMMANDS = ['follow', 'come', 'stop', 'guard', 'kill', 'sleep'] as const;

const NEEDS_WALK = 'needs a task that can walk (start with --walk, --home or --target realm)';
export const KILL_REFUSED = 'refused: I never attack players (PvE only)';
/** Decision 0162: the village's people and their guards. */
export const KILL_PROTECTED = 'refused: I never attack villagers, wandering traders or iron golems';
const MAX_KILL = 64;
const MAX_RADIUS = 64;

function who(sender: Sender, args: string[]): string | undefined {
  if (args[0]) return args[0];
  return sender.kind === 'player' ? sender.name.replace(/§./g, '') : undefined;
}

const fmtP = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/**
 * The afk task's registration (tasks/registry.ts list): the PvE commands on its controller.
 * `!stop` stops every command and what it pre-empted (and a pending home return); guard, flee and
 * night keep running. Also wired here: the survival kit into the controller (flee eating,
 * trip readiness), the sleep controller into the night process, and the night process's yield to
 * urgent (`now`) commands.
 */
export function registerPveCommandsFor(d: CommandDeps): void {
  const p = d.pve;
  const world = d.world;
  const mob = d.mobility;
  let sleep: SleepCommandDeps | undefined;
  if (p && world) {
    const task = d.task as typeof d.task | undefined;
    // the kit is built by registerSurvivalCommands after this registration: look it up when needed
    if (task) p.kit = () => survivalKitOf(task);
    p.tell = (line) => d.chat.say(line, { level: 'quiet', topic: 'danger' }); // Track M13: the shell's two lines (walled in, out again)
    // the elytra flee floor (setting fleeFly, default off): the flight's own entry point (commands-fly.ts
    // `flee`, registered after this: looked up when asked). Ready where a takeoff can be made: the elytra and the rockets
    // at hand, open sky over the body, no flight in the air
    if (task) {
      const fly = (): FlyControl | undefined => flyControlOf(task);
      p.fleeFlight = {
        ready: () => fly()?.fleeReady() === undefined && fly() !== undefined,
        go: (why) => fly()?.flee(why) ?? Promise.resolve({ ok: false, flew: false, reason: 'no flight skill', line: 'no elytra flee: no flight skill' }),
        cancel: () => fly()?.cancelFlee() ?? false,
        active: () => fly()?.fleeing() ?? false,
      };
    }
    const night = d.processes?.find('night').find((x): x is NightProcess => x instanceof NightProcess);
    if (night && d.processes) {
      const pm = d.processes;
      night.yieldWhile = () => pm.userProcesses().some((u) => (u as { urgent?: boolean }).urgent === true && !u.done);
    }
    if (night && mob && d.conn && task) {
      const rules = gameRulesOf(d.conn); // before the join: start_game carries the rules
      const sleeper = new SleepController({
        source: d.conn,
        loop: mob.loop,
        world: mob.world,
        selfRuntimeId: () => mob.world.self.runtimeId,
        rawHotbarItem: (slot) => p.hotbar.rawItem(slot),
        logger: d.log,
      });
      night.attachBed({
        sleeper,
        world: mob.world,
        mover: p.mover,
        position: () => mob.position(),
        centres: () => [task.shelter?.get(), task.home?.get()].filter((v): v is Vec3 => v !== undefined),
        waypoint: () => bedWaypoint(task),
        defend: () => defendOnce(p),
        stopDefend: () => {
          if (p.combat.busy) p.combat.cancel();
        },
        insomnia: () => rules.bool('doInsomnia'),
        log: d.log,
      });
      // the saved setting: `!sleep on / off` and `!set autoSleep` both persist it
      night.autoSleep = d.settings.get('autoSleep');
      const offSetting = d.settings.onChange((k, v) => {
        if (k === 'autoSleep') night.autoSleep = v === true;
      });
      const stop = task.stop.bind(task);
      task.stop = () => {
        offSetting();
        sleeper.dispose();
        stop();
      };
      sleep = {
        request: () => night.requestSleep(),
        setAuto: (on) => {
          d.settings.set('autoSleep', on);
        },
        status: () => {
          const s = night.sleepStatus();
          const bed = night.beds()[0];
          return `sleep: auto ${night.autoSleep ? 'on' : 'off'}, ${s.sleeping ? 'sleeping' : `phase ${String(s.phase)}`}, bed ${bed ? fmtP(bed) : 'none known'}; slept ${String(s.slept)}, refused ${String(s.refusals)}; ${String(s.nightsAwake)} night(s) in a row without sleep that I saw (${rules.bool('doInsomnia') === false ? 'this world has no phantoms' : PHANTOM_COUNT_WORDS})`; // (Track RF21: the client cannot see the server's count)
        },
        onEvent: (fn) => night.onBedEvent(fn),
      };
    }
  }
  registerPveCommands(
    d.chat,
    p && world
      ? {
          follow: (name, o) => p.follow({ playerName: name }, o),
          come: (name, o) => p.come(name, o),
          stop: () => p.stopCommands(),
          stopNote: () => {
            const r = d.processes?.find('parked-return')[0];
            return r instanceof ParkedReturn ? r.note() : undefined;
          },
          guard: () => p.guard,
          setGuard: (g) => p.setGuard(g),
          kill: (type, k, o) => p.kill(type, k, o),
          refused: (type) => refusedKillType(type, world.entities),
          behaviour: () => p.behaviour(),
          selfName: () => d.selfName(),
          trip: (cmd, target, now) => {
            if (target.startsWith('kill:')) {
              const e = p.nearestOfType(target.slice(5));
              return p.tripCheck(cmd, e ? entityFeet(e) : p.position(), now);
            }
            return p.tripCheck(cmd, p.playerFeet(target), now);
          },
          ...(sleep ? { sleep } : {}),
        }
      : undefined,
  );
}

/** The `bed` waypoint (the waypoint store, read through the task status it extends). */
function bedWaypoint(task: { status(): Record<string, unknown> }): Vec3 | undefined {
  try {
    const nav = task.status().nav as { waypoints?: { name: string; x: number; y: number | null; z: number }[] } | undefined;
    const w = nav?.waypoints?.find((x) => x.name === 'bed');
    return w && w.y !== null ? { x: w.x, y: w.y, z: w.z } : undefined;
  } catch {
    return undefined;
  }
}

/** Guard in place at the bed: fight one threat within reach without walking. */
async function defendOnce(p: NonNullable<CommandDeps['pve']>): Promise<boolean> {
  const me = p.position();
  const eye = { x: me.x, y: me.y + EYE_HEIGHT, z: me.z };
  let best: { rid: bigint; d: number } | undefined;
  for (const e of p.d.world.entities.values()) {
    if (!p.isThreat(e)) continue;
    const d = reachDistance(eye, e);
    if (d <= 3.2 && (!best || d < best.d)) best = { rid: e.runtimeId, d };
  }
  if (!best || p.combat.busy) return false;
  const r = await p.combat.fight(best.rid, { approach: false, maxRange: 5, outOfRangeTicks: 20, timeoutTicks: 400 });
  p.countFight(r);
  return true;
}

/** `!stop`'s last words: the chores and the walks home wait (tasks/process/manager.ts STOP_QUIET_MS). */
export const STOP_QUIET_LINE = `no chore or walk home for ${STOP_QUIET_MS / 60_000} min (new work or !resume ends the wait)`;

export function registerPveCommands(chat: Chat, deps: PveCommandDeps | undefined): void {
  if (!deps) {
    for (const name of PVE_COMMANDS) {
      chat.register({
        name,
        help: '(needs walking)',
        run: ({ reply }) => {
          reply(`${name} ${NEEDS_WALK}`);
        },
      });
    }
    return;
  }
  const eating = (t: TripCheck | undefined) => (t?.prep ? ' (eating first)' : '');
  chat.register({
    name: 'follow',
    help: '[name] [now] (follow a player; default you)',
    tier: 'front', group: 'go', example: '!follow',
    run: ({ reply, sender, args: raw }) => {
      const { args, now } = splitNow(raw);
      const name = who(sender, args);
      if (!name) {
        reply('usage: !follow <name> (the console has no position)');
        return;
      }
      if (name.toLowerCase() === deps.selfName().toLowerCase()) {
        reply('I cannot follow myself');
        return;
      }
      const t = deps.trip?.('follow', name, now);
      if (t?.refuse) {
        reply(t.refuse);
        return;
      }
      reply(`following ${deps.follow(name, now ? { urgent: true } : {})}${eating(t)}`);
    },
  });
  chat.register({
    name: 'come',
    help: '[name] [now] (walk to you, or to the named player)',
    tier: 'front', group: 'go', example: '!come',
    run: ({ reply, sender, args: raw }) => {
      const { args, now } = splitNow(raw);
      const name = who(sender, args);
      if (!name) {
        reply('usage: !come <name> (the console has no position)');
        return;
      }
      const t = deps.trip?.('come', name, now);
      if (t?.refuse) {
        reply(t.refuse);
        return;
      }
      reply(`coming to ${name}${eating(t)}`);
      void deps.come(name, now ? { urgent: true } : {}).then((r) => {
        if (r.ok) reply(`here (${name})`, END_LINE);
        else if (r.reason === 'not_found') reply(`come: I cannot see ${name}`, END_LINE);
        else if (r.reason !== 'interrupted') reply(`come: ${r.reason ?? 'failed'}${r.note ? ` (${r.note})` : ''}`, END_LINE); // note
      });
    },
  });
  chat.register({
    name: 'stop',
    help: '(stop every command and chore; guard and night keep running)',
    tier: 'front', group: 'control', example: '!stop',
    run: ({ reply }) => {
      const was = deps.stop();
      const left = deps.stopNote?.();
      reply(`stopped (was ${was}); ${deps.behaviour()}; ${STOP_QUIET_LINE}${left ? `; ${left}` : ''}`);
    },
  });
  chat.register({
    name: 'guard',
    help: '[status] | on | off | <radius> (fight hostiles near home)',
    tier: 'front', group: 'fight', example: '!guard on',
    run: ({ reply, args }) => {
      const a = (args[0] ?? 'status').toLowerCase();
      if (a === 'status') {
        const g = deps.guard();
        reply(`guard ${g.on ? 'on' : 'off'}, radius ${g.radius}; ${deps.behaviour()}`);
        return;
      }
      if (a === 'on' || a === 'off') {
        const g = deps.setGuard({ on: a === 'on' });
        reply(`guard ${g.on ? 'on' : 'off'}, radius ${g.radius}`);
        return;
      }
      const r = Number(a);
      if (!Number.isFinite(r) || r < 2 || r > MAX_RADIUS) {
        reply(`usage: !guard [status] | on | off | <radius 2..${MAX_RADIUS}>`);
        return;
      }
      const g = deps.setGuard({ on: true, radius: Math.round(r) });
      reply(`guard on, radius ${g.radius}`);
    },
  });
  chat.register({
    name: 'kill',
    help: '<type> [n] [pen] [now] (kill mobs of that type within 32 blocks; never players; animals in pens only with pen, down to 2 a pen)',
    group: 'fight', example: '!kill zombie 3',
    run: ({ reply, args: raw }) => {
      const { args: words, now } = splitNow(raw);
      // Track RF30: `pen`: animals in pens may be killed too (down to PEN_KEEP adults of a kind a pen); without it never
      const pens = words.some((w) => w.toLowerCase() === 'pen');
      const args = words.filter((w) => w.toLowerCase() !== 'pen');
      // the shared item grammar (catalog.ts): `!kill 3 zombies` too
      const s = splitItemCount(args);
      if (!('error' in s) && s.words.length === 0) {
        reply('usage: !kill <mob type> [n]');
        return;
      }
      if ('error' in s ? args.some((w) => deps.refused(w)) : deps.refused(s.words.join(' ')) || deps.refused(s.words.join('_'))) {
        reply(KILL_REFUSED);
        return;
      }
      const knownMob = (x: string): boolean => classify(normalizeTypeName(x)) !== 'other';
      const type = 'error' in s ? '' : resolveItemWord(s.words.join('_'), knownMob);
      if (deps.refused(type)) {
        reply(KILL_REFUSED);
        return;
      }
      if (isProtected(type)) {
        reply(KILL_PROTECTED);
        return;
      }
      // several words are one mob type only when it is one the bot knows (`cave spider`); `zombie x` stays a usage error
      const n = 'error' in s || (s.words.length > 1 && !knownMob(type)) ? NaN : (s.count ?? 1);
      if (!Number.isInteger(n) || n < 1 || n > MAX_KILL) {
        reply(`usage: !kill <mob type> [n 1..${MAX_KILL}]`);
        return;
      }
      const t = deps.trip?.('kill', `kill:${type}`, now);
      if (t?.refuse) {
        reply(t.refuse);
        return;
      }
      reply(`killing ${n} ${type}${eating(t)}`);
      void deps.kill(type, n, { ...(now ? { urgent: true } : {}), ...(pens ? { pens: true } : {}) }).then((r) => {
        if (r.reason === 'refused_player') reply(KILL_REFUSED, 'quiet');
        else if (r.reason === 'interrupted') reply(`kill ${r.type}: stopped after ${r.killed}/${r.want}`, END_LINE);
        else if (r.reason === 'none_left') reply(`kill ${r.type}: ${r.killed}/${r.want}, ${killPenWords(r.type, r.penned) ?? 'no more within 32 blocks'}`, END_LINE);
        else reply(`kill ${r.type}: ${r.killed}/${r.want} done`, END_LINE);
      });
    },
  });
  const sl = deps.sleep;
  let offEvents: (() => void) | undefined;
  chat.register({
    name: 'sleep',
    help: '[on | off | status] (go to bed now, at night; on/off: sleep by itself at night)',
    group: 'home', example: '!sleep', auto: 'at night when a bed is known within 8 blocks of the shelter or home, or at the bed waypoint (!sleep off stops that)',
    run: ({ reply, args }) => {
      if (!sl) {
        reply(`sleep ${NEEDS_WALK}`);
        return;
      }
      const a = (args[0] ?? '').toLowerCase();
      if (a === 'on' || a === 'off') {
        sl.setAuto(a === 'on');
        reply(`sleep: auto ${a} (${a === 'on' ? 'to bed at night when a bed is near the shelter or home, or at the bed waypoint' : 'only on !sleep'}; saved as the setting autoSleep)`);
        return;
      }
      if (a === 'status') {
        reply(sl.status());
        return;
      }
      if (a !== '') {
        reply('usage: !sleep [on | off | status]');
        return;
      }
      const r = sl.request();
      if (!r.ok) {
        if (r.reason === 'not_night') reply(`sleep: not night (time of day ${r.timeOfDay ?? '?'}; beds work from ${SLEEP_FROM} to ${SLEEP_UNTIL})`);
        else if (r.reason === 'no_bed') reply('sleep: no bed within 8 blocks of the shelter, home or me (or set the bed waypoint: !wp set bed)');
        else reply(`sleep: ${r.reason ?? 'failed'}`);
        return;
      }
      reply(r.bed ? `going to bed at ${fmtP(r.bed)}` : 'going to bed');
      offEvents?.();
      const off = sl.onEvent((e) => {
        if (e.kind === 'asleep') reply(`sleeping (bed ${fmtP(e.bed)})`);
        else if (e.kind === 'refused') reply(`sleep: refused (${e.reason === 'monsters' ? 'monsters near; guarding in place, again in 20 s' : e.reason === 'not_night' ? 'not night yet; again in 20 s' : e.reason})`);
        else if (e.kind === 'gave_up') reply(`sleep: giving up for tonight (${e.reason})`);
        else if (e.kind === 'awake') reply(e.morning ? `good morning (slept ${Math.round(e.ms / 1000)} s)` : 'woke up; back to bed');
        if (e.kind === 'gave_up' || (e.kind === 'awake' && e.morning)) {
          off();
          if (offEvents === off) offEvents = undefined;
        }
      });
      offEvents = off;
    },
  });
}

/**
 * Track RF30: why `!kill` left the mobs of its type near alone for the pen rule, in words, or undefined: `the 4 sheep
 * near are in pens (!kill sheep 1 pen takes from a pen down to 2)` or `the 2 sheep near are in pens kept at 2`.
 */
export function killPenWords(type: string, p: { penned: number; keep: number } | undefined): string | undefined {
  if (!p || p.penned + p.keep === 0) return undefined;
  const n = p.penned + p.keep;
  const what = `${n === 1 ? `the ${type}` : `the ${n} ${type}${type.endsWith('s') || type === 'sheep' ? '' : 's'}`} near ${n === 1 ? 'is' : 'are'} in pens`;
  return p.penned > 0 ? `${what} (!kill ${type} <n> pen takes from a pen down to 2)` : `${what} kept at 2 adults a pen`;
}
