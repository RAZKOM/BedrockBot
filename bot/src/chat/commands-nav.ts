// Navigation chat commands (docs/waypoints.md), owner-only like every command:
//   !wp [list]                 list the waypoints of this server (auto ones marked *)
//   !wp set <name> [x y z]     set a waypoint (default: the bot's feet block); `home` also sets the home point
//   !wp del <name>             delete one (`home` also clears the home point)
//   !wp <name>                 show one
//   !goto <waypoint> | x y z [now]  walk to a waypoint (names first) or to a feet block; `now`:
//                              urgent like `!come now`, the night process yields to the walk
//   !top                       walk up to the surface (the `surface` goal; pillars with throwaway blocks)
// and `blacklist <n>` / `waypoints <n>` in !status. Registered by the afk task (tasks/registry.ts).
//
// index.ts registers the coordinate-only !goto of chat/commands.ts after the task is created (and
// would replace this one), so this !goto puts itself back before every `!goto` line is dispatched.
import type { Vec3 } from '../connection/types.ts';
import { silentLogger, type Logger } from '../log.ts';
import type { NavGoal } from '../skills/nav/goals.ts';
import type { NavGotoOptions } from '../skills/nav/navigator.ts';
import type { Goal, SkillResult } from '../skills/types.ts';
import type { TaskContext } from '../tasks/base.ts';
import type { Mobility } from '../tasks/mobility.ts';
import type { PveController } from '../tasks/pve.ts';
import type { WalkingTask } from '../tasks/registry.ts';
import type { RespawnController } from '../tasks/respawn.ts';
import { attachAutoWaypoints, blockOf } from '../waypoints/auto.ts';
import { WaypointStore, waypointName, waypointsLocation, type Waypoint } from '../waypoints/store.ts';
import { parseCommand, type Chat, type CommandDef } from './chat.ts';
import { dimensionName, dimWaypointName, surfaceRefusal, waypointDimension } from '../world/dimension.ts';
import { findPlayer } from '../skills/follow/follow.ts';
import { stripFormatting } from '../core/text.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import type { Process, ProcessManager } from '../tasks/process/manager.ts';
import { formatEta } from '../tasks/process/manager.ts'; // Track RF10 (F1)
import { jobBy } from '../events/jobs.ts';
import type { StatusNow } from './commands.ts';
import { queueOf } from './commands-queue.ts';
import { canEatNow } from '../tasks/danger.ts';
import { CUT_OUTSIDE, walkLeftWords } from '../tasks/process/goto.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines
import { ruleTagShort } from '../skills/nav/reach.ts'; // Track RF55: a rule's refusal in short words

const NEEDS_WALK = 'needs a task that can walk (start with --walk, --home or --target realm)';
/**
 * Track RF7: a walk that something other than the player stopped (no command, no pre-emption: the walk still had
 * control) is said, never dropped without a word; a `!stop` or a new command stays quiet (its own line names it).
 */
export const CUT_LINE = 'the walk stopped before it got there (not by a command); send it again';

/** The walk ended `interrupted` with the cause `outside` (tasks/process/goto.ts CUT_OUTSIDE). */
export function cutShort(r: SkillResult): boolean {
  return !r.ok && r.reason === 'interrupted' && r.cause === CUT_OUTSIDE;
}

/** `!goto`'s walk: 1 hour (was 5 minutes); the supervisor's watchdog ends a walk that gets nowhere (tasks/process/watchdog.ts). */
export const GOTO_TICKS = 72_000;
/**
 * `!goto`'s answer to a walk that ended `ok` (decision 0150 addendum): `arrived at` the goal; `arrived next to` it when
 * its cell cannot be stood on and the body stood within its reach (`nextTo`: why, and how far); `stopped near` it with
 * the navigator's note when it only got near (under a cell high in the air, within reach of a cell it could not get onto).
 */
export function gotoReply(what: string, r: { note?: string; nextTo?: string }): string {
  if (!r.note) return `arrived at ${what}`;
  if (!r.nextTo) return `stopped near ${what}: ${r.note}`;
  const at = /stopped [\d.]+ blocks? from it$/.exec(r.note)?.[0];
  return `arrived next to ${what} (its cell cannot be stood on: ${r.nextTo}${at ? `; ${at}` : ''})`;
}
/** `!top`'s climb: 20 minutes (was 2), the watchdog likewise. */
export const TOP_TICKS = 24_000;

export interface NavChatDeps {
  store: WaypointStore;
  /** Feet position, when known. */
  position(): Vec3 | undefined;
  /** Walk to a goal (through the PvE layer when there is one); undefined when the task cannot walk. `urgent`: `!goto ... now`. */
  walk?: (goal: NavGoal, opts: NavGotoOptions, label: string, o?: { urgent?: boolean }) => Promise<SkillResult>;
  /** The home point: `!wp set home` / `!wp del home` change it too. */
  home?: { set(p: Vec3 | undefined): void };
  /** the current dimension (`!top` refuses in the Nether). */
  dimension?: () => number | undefined;
}

const fmtW = (w: Pick<Waypoint, 'x' | 'y' | 'z'>): string => `${w.x} ${w.y ?? '?'} ${w.z}`;

/** a dimension in a sentence (`the overworld`, `the Nether`, `the End`; dimensionName's `the_end` read "in the the_end"). */
export function dimensionWords(d: number | undefined): string {
  return d === 0 ? 'the overworld' : d === 1 ? 'the Nether' : d === 2 ? 'the End' : `dimension ${dimensionName(d)}`;
}

/** The goal for a waypoint: its feet block, or its column when the height is unknown. */
export function waypointGoal(w: Pick<Waypoint, 'x' | 'y' | 'z'>): NavGoal {
  return w.y === null ? { type: 'xz', x: w.x, z: w.z } : { type: 'block', p: { x: w.x, y: w.y, z: w.z } };
}

function numbers(args: readonly string[]): Vec3 | undefined {
  if (args.length !== 3) return undefined;
  const n = args.map(Number);
  if (!n.every((v) => Number.isFinite(v))) return undefined;
  return { x: Math.floor(n[0]!), y: Math.floor(n[1]!), z: Math.floor(n[2]!) };
}

/** Registers !wp, !goto and !top on `chat`. */
export function registerNavChat(chat: Chat, d: NavChatDeps): void {
  const { store } = d;
  chat.register({
    name: 'wp',
    help: '[list] | set <name> [x y z] | del <name> | <name> (waypoints)',
    group: 'go', example: '!wp set base', auto: 'the death, home and spawn waypoints keep themselves up to date',
    run: ({ reply, args }) => {
      const [sub, name, ...rest] = args;
      const s = sub?.toLowerCase();
      if (s === undefined || s === 'list') {
        const all = store.list();
        reply(all.length ? `waypoints (${all.length}): ${all.map((w) => `${w.name}${w.auto ? '*' : ''} ${fmtW(w)}`).join(', ')}` : 'no waypoints yet (!wp set <name>)');
        return;
      }
      if (s === 'set') {
        const n = waypointName(name);
        if (!n) {
          reply('usage: !wp set <name> [x y z] (name: 1..32 of a-z 0-9 _ -)');
          return;
        }
        let p: Vec3 | undefined;
        if (rest.length) {
          p = numbers(rest);
          if (!p) {
            reply('usage: !wp set <name> [x y z]');
            return;
          }
        } else {
          const here = d.position();
          if (!here) {
            reply('position unknown; give x y z');
            return;
          }
          p = blockOf(here);
        }
        let w: Waypoint;
        const dim = d.dimension?.() ?? 0; // outside the overworld the name gets its dimension's prefix (home stays the overworld's)
        if (dim !== 0 && waypointDimension(n) !== dim) {
          if (n === 'home') {
            reply('home is an overworld point; set it there (!wp set home)');
            return;
          }
          w = store.set(dimWaypointName(dim, n), p);
        } else if (n === 'home' && d.home) {
          d.home.set(p); // the home point follows (and sets the waypoint)
          w = store.get('home') ?? store.set('home', p, { auto: true });
        } else {
          w = store.set(n, p);
        }
        reply(`waypoint ${w.name} set to ${fmtW(w)}${n === 'home' && d.home ? ' (home point too)' : ''}`);
        return;
      }
      if (s === 'del' || s === 'delete' || s === 'rm') {
        const n = waypointName(name);
        if (!n || !store.get(n)) {
          reply(`no waypoint "${name ?? ''}"`);
          return;
        }
        if (n === 'home' && d.home) d.home.set(undefined);
        store.delete(n);
        reply(`waypoint ${n} deleted${n === 'home' && d.home ? ' (home point cleared)' : ''}`);
        return;
      }
      const w = store.get(sub!);
      reply(w ? `waypoint ${w.name}${w.auto ? ' (auto)' : ''}: ${fmtW(w)}${w.note ? ` (${w.note})` : ''}, set ${w.at}` : `no waypoint "${sub}"; usage: !wp [list] | set <name> [x y z] | del <name>`);
    },
  });

  const walk = d.walk;
  const gotoDef: CommandDef = {
    name: 'goto',
    help: '<waypoint> | x y z [now] (walk to a waypoint or a feet block; now: before the night shelter)',
    group: 'go', example: '!goto base',
    run: ({ reply, args: raw }) => {
      if (!walk) {
        reply(`goto ${NEEDS_WALK}`);
        return;
      }
      // a trailing `now` (not a lone `!goto now`: that is a waypoint name) marks the walk urgent
      const now = raw.length > 1 && raw[raw.length - 1]!.toLowerCase() === 'now';
      const args = now ? raw.slice(0, -1) : raw;
      let goal: NavGoal;
      let what: string;
      if (args.length === 1) {
        // in the Nether / End `portal` means `nether_portal` / `end_portal`; the overworld's waypoints are not walkable there
        const dim = d.dimension?.() ?? 0;
        // a name kept in another dimension (`nether_steve_death` for `steve_death`) is found too, to say where it is
        const w = (dim !== 0 ? store.get(dimWaypointName(dim, args[0]!)) : undefined) ?? store.get(args[0]!) ?? [1, 2].map((d) => store.get(dimWaypointName(d, args[0]!))).find((x) => x !== undefined);
        if (!w) {
          reply(`goto: no waypoint "${args[0]}" (!wp list)`); // (Track RF55: with its head, as every goto line)
          return;
        }
        if (waypointDimension(w.name) !== dim) {
          const there = waypointDimension(w.name);
          reply(`waypoint ${w.name} is in ${dimensionWords(there)}, not in ${dimensionWords(dim)} (${dim !== 0 ? '!overworld first' : there === 1 ? '!nether first' : 'I cannot go there'})`);
          return;
        }
        goal = waypointGoal(w);
        what = `${w.name} (${fmtW(w)})`;
      } else {
        const p = numbers(args);
        if (!p) {
          reply('usage: !goto <waypoint> | x y z');
          return;
        }
        goal = { type: 'block', p };
        what = `${p.x} ${p.y} ${p.z}`;
      }
      reply(`walking to ${what}${now ? ' now' : ''}`);
      // `beside`: a cell nobody stands in (inside a block, no head room, in the air) ends next to it with a note;
      // `besideDig` off: a natural block there is not dug out either (a waypoint on sand or an ore is a place, not a dig order)
      void walk(goal, { timeoutTicks: GOTO_TICKS, explain: true, beside: true, besideDig: false },`walking to ${what}`, now ? { urgent: true } : {}).then((r) => {
        // a note: it ended next to, under or within reach of a cell nobody stands in (gotoReply)
        if (r.ok) reply(gotoReply(what, r), END_LINE);
        else if (cutShort(r)) reply(`goto: ${CUT_LINE}`, END_LINE); // Track RF7: not by the player: said
        else if (r.cause === 'door' && r.note) reply(`goto: ${r.note}`, END_LINE); // Track DR2: the iron door's own words
        else if (r.reason !== 'interrupted') {
          // Track RF55 (Realm check 51): a rule's refusal whole in the game chat, in short words (the setting's name in the
          // whole line, panel and log): `goto: unreachable (no digging in the base; no breaking built blocks)`
          const rules = ruleTagShort(r.cause);
          reply(`goto: ${r.reason}${r.note ? ` (${r.note})` : ''}`, rules ? { ...END_LINE, end: `goto: ${r.reason} (${rules})` } : END_LINE); // note
        }
      });
    },
  };
  chat.register(gotoDef);
  // index.ts registers chat/commands.ts's !goto (coordinates only) after the task: take the name back
  chat.onLine((line) => {
    if (parseCommand(line.body, chat.prefix)?.name === 'goto') chat.register(gotoDef);
  });

  chat.register({
    name: 'top',
    help: '(walk up to the surface: out of a cave or a pit)',
    group: 'go', example: '!top',
    run: ({ reply }) => {
      if (!walk) {
        reply(`top ${NEEDS_WALK}`);
        return;
      }
      const refusal = surfaceRefusal(d.dimension?.());
      if (refusal) {
        reply(`top: ${refusal}`);
        return;
      }
      reply('going up to the surface');
      void walk({ type: 'surface' }, { timeoutTicks: TOP_TICKS, allowPlace: true }, 'going up to the surface').then((r) => {
        const p = d.position();
        if (r.ok) reply(`on the surface${p ? ` at ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}` : ''}`, END_LINE);
        else if (cutShort(r)) reply(`top: ${CUT_LINE}`, END_LINE); // Track RF7
        else if (r.reason !== 'interrupted') reply(`top: ${r.reason}`, END_LINE);
      });
    },
  });
}

// ---- directions a player understands (docs/commands.md "Directions"; docs/ux.md) ---------------------------------
//
// Bedrock yaw: 0 faces south (+z), 90 west (-x), 180 / -180 north (-z), -90 east (+x); a larger yaw is a turn to the
// right. A compass direction (dx, dz) lies `ahead of you` within 45 degrees of where a player faces, `behind you`
// within 45 degrees of the opposite, else `to your right` (the yaw towards it is larger by 45 to 135) or `to your left`.

export const COMPASS = { north: { x: 0, z: -1 }, south: { x: 0, z: 1 }, east: { x: 1, z: 0 }, west: { x: -1, z: 0 } } as const;
export type CompassName = keyof typeof COMPASS;

/** The Bedrock yaw that faces along (dx, dz). */
export function yawAlong(dx: number, dz: number): number {
  return (Math.atan2(-dx, dz) * 180) / Math.PI;
}

/** `a` - `b` in degrees, in [-180, 180). */
const turn = (a: number, b: number): number => ((((a - b + 180) % 360) + 360) % 360) - 180;

/** `ahead of you`, `to your right`, `behind you` or `to your left`: where (dx, dz) lies for a player whose yaw is `yaw`. */
export function relativeTo(yaw: number, dx: number, dz: number): string {
  const d = turn(yawAlong(dx, dz), yaw);
  if (Math.abs(d) <= 45) return 'ahead of you';
  if (Math.abs(d) >= 135) return 'behind you';
  return d > 0 ? 'to your right' : 'to your left';
}

/** One of 8 compass words for (dx, dz): `north`, `north-east`, ... */
export function compass8(dx: number, dz: number): string {
  const names = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east'];
  return names[(((Math.round(yawAlong(dx, dz) / 45) % 8) + 8) % 8)]!;
}

/** What a direction hint looks at: the player who asked (when the bot sees them within ASKER_RANGE), the bot's feet, the waypoints. */
export interface DirectionFacts {
  asker?: { pos: Vec3; yaw: number } | undefined;
  from?: Vec3 | undefined;
  waypoints?: readonly Pick<Waypoint, 'name' | 'x' | 'z'>[];
}

/** The asker's facing counts within this many blocks of the bot. */
export const ASKER_RANGE = 64;
/** A waypoint names a direction when it lies within this many degrees of it, at least WAYPOINT_HINT_MIN blocks off. */
const WAYPOINT_HINT_DEG = 30;
const WAYPOINT_HINT_MIN = 8;

/**
 * A plain hint for a compass direction (dx, dz): relative to the asker when the bot sees them (`to your left`), else the
 * nearest waypoint that lies that way (`towards spawn`), else undefined. The death waypoints are never named.
 */
export function directionHint(dx: number, dz: number, f: DirectionFacts): string | undefined {
  if (f.asker) return relativeTo(f.asker.yaw, dx, dz);
  if (!f.from) return undefined;
  let best: { name: string; d: number } | undefined;
  for (const w of f.waypoints ?? []) {
    if (w.name.startsWith('death')) continue;
    const wx = w.x + 0.5 - f.from.x;
    const wz = w.z + 0.5 - f.from.z;
    const d = Math.hypot(wx, wz);
    if (d < WAYPOINT_HINT_MIN) continue;
    if (Math.abs(turn(yawAlong(wx, wz), yawAlong(dx, dz))) <= WAYPOINT_HINT_DEG && (!best || d < best.d)) best = { name: w.name, d };
  }
  return best ? `towards ${best.name}` : undefined;
}

interface SenderLike { kind: string; name?: string }

/** The asker as the hint needs them: a player the bot sees within ASKER_RANGE, with their yaw. */
export function askerFacts(mob: Mobility | undefined, sender: SenderLike): DirectionFacts['asker'] {
  if (!mob || sender.kind !== 'player' || !sender.name) return undefined;
  const e = findPlayer(mob.world.entities, stripFormatting(sender.name));
  const me = mob.position();
  if (!e || !me) return undefined;
  const f = entityFeet(e);
  if (Math.hypot(f.x - me.x, f.z - me.z) > ASKER_RANGE) return undefined;
  return { pos: f, yaw: e.headYaw ?? e.yaw ?? 0 };
}

/** `!face` arguments: what to look at. `me` / nothing: the player who asked. */
export type FaceTarget = { kind: 'compass'; name: CompassName } | { kind: 'up' } | { kind: 'down' } | { kind: 'waypoint'; w: Waypoint } | { kind: 'player'; name: string };

export const FACE_USAGE = 'usage: !face north | south | east | west | up | down | <waypoint> | <player> (nothing: you)';

export function parseFaceArgs(args: readonly string[], o: { store: WaypointStore; sender: SenderLike; dimension?: number | undefined }): FaceTarget | { error: string } {
  if (args.length > 1) return { error: FACE_USAGE };
  const a = (args[0] ?? '').toLowerCase();
  const short: Record<string, CompassName> = { n: 'north', s: 'south', e: 'east', w: 'west' };
  if (a in COMPASS || a in short) return { kind: 'compass', name: (short[a] ?? a) as CompassName };
  if (a === 'up') return { kind: 'up' };
  if (a === 'down') return { kind: 'down' };
  if (a === '' || a === 'me') return o.sender.kind === 'player' && o.sender.name ? { kind: 'player', name: o.sender.name } : { error: FACE_USAGE };
  const dim = o.dimension ?? 0;
  const w = (dim !== 0 ? o.store.get(dimWaypointName(dim, a)) : undefined) ?? o.store.get(a);
  if (w && waypointDimension(w.name) === dim) return { kind: 'waypoint', w };
  return { kind: 'player', name: args[0]! };
}

/** Registers `!face`: it turns the head only, and not while a job walks or digs (that job keeps its own view). */
export function registerFaceCommand(chat: Chat, mob: Mobility, store: WaypointStore): void {
  chat.register({
    name: 'face',
    help: 'north | south | east | west | up | down | <waypoint> | <player> (turn my head that way; nothing: towards you)',
    group: 'go', example: '!face north',
    run: ({ reply, args, sender }) => {
      const s = sender as SenderLike;
      const t = parseFaceArgs(args, { store, sender: s, dimension: mob.world.self.dimension });
      if ('error' in t) return reply(t.error);
      const me = mob.position();
      if (!me) return reply('face: not ready yet');
      if (mob.skills.status().busy) return reply(`face: busy with a job right now; ${chat.prefix}stop first`);
      const eye = { x: me.x, y: me.y + 1.62, z: me.z };
      const yaw = (mob.loop.command.yaw * Math.PI) / 180;
      const ahead = { x: -Math.sin(yaw) * 0.05, z: Math.cos(yaw) * 0.05 }; // up / down keep the way the bot faces
      let to: Vec3;
      let said: string;
      if (t.kind === 'compass') {
        const c = COMPASS[t.name];
        to = { x: eye.x + c.x * 8, y: eye.y, z: eye.z + c.z * 8 };
        const hint = directionHint(c.x, c.z, { asker: askerFacts(mob, s), from: me, waypoints: store.list() });
        said = `facing ${t.name}${hint ? ` (${hint})` : ''}`;
      } else if (t.kind === 'up' || t.kind === 'down') {
        to = { x: eye.x + ahead.x, y: eye.y + (t.kind === 'up' ? 8 : -8), z: eye.z + ahead.z };
        said = `looking ${t.kind}`;
      } else if (t.kind === 'waypoint') {
        const w = t.w;
        to = { x: w.x + 0.5, y: w.y === null ? eye.y : w.y + 1.5, z: w.z + 0.5 };
        const d = Math.hypot(to.x - me.x, to.z - me.z);
        said = d < 1 ? `standing on ${w.name}` : `facing ${w.name} (${compass8(to.x - me.x, to.z - me.z)}, ${Math.round(d)} blocks)`;
      } else {
        const e = findPlayer(mob.world.entities, stripFormatting(t.name));
        if (!e) return reply(`face: I do not see ${t.name}, and no waypoint has that name (${chat.prefix}wp list)`);
        const f = entityFeet(e);
        to = { x: f.x, y: f.y + 1.62, z: f.z };
        const d = Math.hypot(f.x - me.x, f.z - me.z);
        said = `facing ${stripFormatting(e.username ?? t.name)} (${compass8(f.x - me.x, f.z - me.z)}, ${Math.round(d)} blocks)`;
      }
      void mob.skills.lookAt(to).then(() => reply(said, END_LINE));
    },
  });
}

// ---- `!status` for a newcomer (chat/commands.ts statusNowLines) ---------------------------------------------------

/** A waypoint within this many blocks names where the bot is (`near home (12 blocks)`), else its coordinates. */
export const NEAR_WAYPOINT = 32;

/** Who started a job, in words: a player's name, `the console`, `the panel`, `Discord`, the queue's owner of the job. */
function startedBy(by: string | undefined, queued: () => string | undefined): string | undefined {
  if (by === undefined || by === 'chat') return undefined;
  if (by === 'queue') return queued();
  return by === 'console' ? 'the console' : by === 'panel' ? 'the panel' : by === 'discord' ? 'Discord' : by;
}

export interface StatusSource {
  processes: Pick<ProcessManager, 'active' | 'paused' | 'stack'> | undefined;
  /** The job queue's running job's owner and waiting commands (commands-queue.ts queueOf). */
  queue?: () => { running?: { by: string } | null; waiting: readonly { command: string }[] } | undefined;
  /** Who started a process (events/jobs.ts jobBy). */
  by?: (p: Process) => string | undefined;
  health?: () => number | undefined;
  food?: () => number | undefined;
  /** Something carried it may eat now (tasks/danger.ts canEatNow, as `!health` asks); undefined: not known. */
  canEat?: () => boolean | undefined;
  position: () => Vec3 | undefined;
  dimension?: () => number | undefined;
  waypoints: () => readonly Waypoint[];
}

/**
 * What the process in control does, in `!status`'s words: its behaviour, and (Track RF10, F1) for a walk what is left of
 * it as `!status all` says it (`walking to rc2 for the panel` became `walking to rc2, 3282 blocks of walk left, eta 9 min
 * 45 s for the panel`). A process with no behaviour: its status line, which says it already.
 */
export function nowLine(a: Process): string {
  const b = a.behaviour?.();
  if (b === undefined) return a.status().line;
  const w = a.walkLeft?.();
  if (!w) return b;
  const eta = formatEta(w.etaS);
  return `${b}, ${walkLeftWords(w.blocks)}${eta ? `, eta ${eta}` : ''}`;
}

/** The facts of `!status` (pure over the source). */
export function statusNow(s: StatusSource): StatusNow {
  const pm = s.processes;
  const a = pm?.active;
  const q = s.queue?.();
  const out: StatusNow = {};
  const owner = a?.holdsFor?.() ?? a; // Track FR4 (W2): the flight in the air is its trip's step
  if (a && owner) {
    const line = a !== owner ? owner.status().line : nowLine(a); // Track RF10 (F1): a walk says what is left of it
    out.doing = owner.kind === 'auto' ? { line, byItself: true } : { line, by: startedBy(s.by?.(owner), () => q?.running?.by) };
  }
  if (pm?.paused) out.held = true;
  const waiting = q?.waiting ?? [];
  if (waiting.length) out.next = { what: waiting[0]!.command, more: waiting.length - 1 };
  else {
    const paused = (pm?.stack() ?? []).filter((e) => e.kind === 'user' && e.state !== 'active' && !(owner !== a && e.line === out.doing?.line));
    if (paused.length) out.next = { what: paused[0]!.line, more: paused.length - 1 };
  }
  out.health = s.health?.();
  out.food = s.food?.();
  const canEat = s.canEat?.();
  if (canEat !== undefined) out.canEat = canEat;
  const pos = s.position();
  const dim = s.dimension?.() ?? 0;
  if (pos) {
    let near: { name: string; d: number } | undefined;
    for (const w of s.waypoints()) {
      if (w.name.startsWith('death') || w.name.endsWith('_death') || waypointDimension(w.name) !== dim) continue; // a death spot is no place to be "at" (`death`, a player's `<name>_death`)
      const d = w.y === null ? Math.hypot(w.x + 0.5 - pos.x, w.z + 0.5 - pos.z) : Math.hypot(w.x + 0.5 - pos.x, w.y - pos.y, w.z + 0.5 - pos.z);
      if (d <= NEAR_WAYPOINT && (!near || d < near.d)) near = { name: w.name, d };
    }
    const dimension = dim === 0 ? undefined : dimensionWords(dim);
    out.where = near ? { waypoint: near.name, dist: near.d, ...(dimension ? { dimension } : {}) } : { pos, ...(dimension ? { dimension } : {}) };
  }
  return out;
}

/**
 * `!goto ... now` marks the goto process urgent, the flag the night process yields to
 * (commands-pve.ts `yieldWhile`: a user process with `urgent` true), like `!come now`.
 */
export function markUrgent(p: object | undefined): boolean {
  if (!p) return false;
  (p as { urgent?: boolean }).urgent = true;
  return true;
}

/** the waypoint store registerNavCommands loaded for a task (the portal commands share it). */
const navStores = new WeakMap<object, WaypointStore>();
export function waypointStoreOf(task: object): WaypointStore | undefined {
  return navStores.get(task);
}

export interface NavCommandDeps {
  ctx: Pick<TaskContext, 'chat' | 'conn' | 'values' | 'logger'>;
  task: WalkingTask;
  mob?: Mobility;
  pve?: PveController;
  respawn?: RespawnController;
  /** Tests: a store instead of the config directory's file. */
  store?: WaypointStore;
}

/**
 * The afk task's navigation commands: loads this server's waypoints, keeps the automatic ones
 * (death, spawn, home) current, registers !wp / !goto / !top, and adds the blacklist size and the
 * waypoint count to !status (and the blacklist entries to the task status).
 */
export function registerNavCommands(d: NavCommandDeps): WaypointStore {
  const { ctx, task, mob, pve } = d;
  let log: Logger = silentLogger;
  try {
    log = ctx.logger('nav');
  } catch {
    // tests without a logger
  }
  let store = d.store;
  if (!store) {
    const loc = waypointsLocation(ctx.values);
    store = new WaypointStore({ file: loc.file, server: loc.server, log });
    store.load();
    log.info(loc.file ? `waypoints: ${loc.file} (${store.size})` : 'waypoints: in memory only (--no-config)');
  }
  const st = store;
  navStores.set(task, st); // the portal commands read and write the `portal` waypoints here
  const offAuto = attachAutoWaypoints({ store: st, conn: ctx.conn, respawn: d.respawn, log });
  // the navigator's place / use actions (pillar-up for !top, doors) need the packet source and a hotbar
  if (mob) mob.skills.attach({ source: ctx.conn, ...(pve ? { hotbar: pve.hotbar } : {}) });

  // the home waypoint follows the task's home point (!home set / clear, --home)
  const home = task.home;
  if (home) {
    const set = home.set.bind(home);
    home.set = (p) => {
      set(p);
      if (p) st.set('home', p, { auto: true, chosen: true });
      else st.delete('home');
    };
    // A home chosen with !home set outlives restarts: it wins over the config's `home` (which used to be written
    // over the saved waypoint at every start), --home on the command line wins over both, !home clear forgets it.
    const saved = st.get('home');
    const cur = home.get();
    if (saved?.chosen && saved.y !== null && ctx.values.home === undefined) {
      if (cur?.x !== saved.x || cur.y !== saved.y || cur.z !== saved.z) log.info(`home: ${fmtW(saved)}, saved by the last !home set (the start gave ${cur ? fmtW(cur) : 'none'})`);
      set({ x: saved.x, y: saved.y, z: saved.z });
    } else if (cur) st.set('home', cur, { auto: true });
  }

  const walk = mob
    ? (goal: NavGoal, opts: NavGotoOptions, label: string, o: { urgent?: boolean } = {}): Promise<SkillResult> => {
        // through the PvE layer so a guard fight interrupts and then resumes the walk (pve.walk is typed
        // for the basic goals; it hands the goal to skills.goto unchanged)
        if (!pve) return mob.skills.goto(goal, opts);
        const r = pve.walk(goal as Goal, opts, label);
        if (o.urgent) markUrgent(pve.processes.userProcesses().find((p) => p.name === 'goto' && !p.done));
        return r;
      }
    : undefined;
  registerNavChat(ctx.chat, {
    store: st,
    position: () => task.position(),
    ...(walk ? { walk } : {}),
    ...(home ? { home } : {}),
    ...(mob ? { dimension: () => mob.world.self.dimension } : {}),
  });

  if (mob) registerFaceCommand(ctx.chat, mob, st);
  task.statusNow = () =>
    statusNow({
      processes: task.processes,
      queue: () => queueOf(task)?.view(0),
      by: jobBy,
      ...(mob ? { health: () => mob.world.self.health, food: () => mob.world.self.food, dimension: () => mob.world.self.dimension } : {}),
      ...(mob ? { canEat: () => canEatNow(mob.world.inventory.slots, mob.world.self.health, mob.world.self.food) } : {}), // `nothing to eat`, as !health says it
      position: () => task.position(),
      waypoints: () => st.list(),
    });

  const baseLine = task.statusLine?.bind(task);
  task.statusLine = () => ({ ...(baseLine?.() ?? { task: task.name }), ...(mob ? { blacklist: mob.skills.nav.blacklist.size } : {}), waypoints: st.size });
  const baseStatus = task.status.bind(task);
  task.status = () => ({ ...baseStatus(), nav: { blacklist: mob?.skills.nav.blacklist.list() ?? [], waypoints: st.list() } });
  const baseStop = task.stop.bind(task);
  task.stop = () => {
    offAuto();
    baseStop();
  };
  return st;
}
