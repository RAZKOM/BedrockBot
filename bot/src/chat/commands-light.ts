// `!light` (docs/light.md, decision 0174): make an area or a build safe from hostile spawns with torches.
//   !light <radius> [here | x y z | waypoint]     the square round the bot or a place (skills/light/args.ts)
//   !light <design or waypoint>                   a saved design's box, or a waypoint's square
//   !light x1 y1 z1 x2 y2 z2                      any box
//   ... instant                                   by /setblock on an op'd world, saved for !undo (the operator's run)
//   ... yes                                       no preview: it runs
//   !light yes | no | status | stop
// The preview says the dark spawn spots and the torches before anything is placed. Survival: a user process
// (tasks/process/light.ts) that gets torches (carried, the carried boxes, the home chests, crafted from coal or
// charcoal and sticks), walks to each and places it. Instant: an operator plan of `/setblock ... torch ... keep`.
// The torches never go next to redstone or a machine, on farmland or in crops (skills/light/plan.ts).
import { entityFeet, isPlayerEntity } from '../skills/combat/hostiles.ts';
import { carried, planChain } from '../skills/craft/chain.ts';
import { designDir } from '../skills/build/formats/index.ts';
import { loadDesign } from '../skills/build/design/store.ts';
import { LIGHT_USAGE, parseLightArgs, type LightArgs } from '../skills/light/args.ts';
import { LightJob, planArea, SPOT_UNDER, type LightJobDeps } from '../skills/light/job.ts';
import type { LightPlan } from '../skills/light/plan.ts';
import { craftableTorches, craftCarried, getTorches, type TorchPorts } from '../skills/light/torches.ts';
import { lightPlan, torchWords } from '../skills/operator/operator.ts';
import { pathBlocks, probePath, type ProbeNav } from '../skills/home/reach.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import type { Vec3 } from '../world/types.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { LightProcess } from '../tasks/process/light.ts';
import type { Sender } from './chat.ts';
import type { TagLike } from '../core/levels.ts';
import { craftControlOf } from './commands-craft.ts';
import { waypointStoreOf } from './commands-nav.ts';
import { operatorOf } from './commands-operator.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines
import { secondsWords } from '../tasks/xp-plan.ts';

/** Track RF26 (F2): a torch's walk is probed first with this budget (the preview walk's, RF15 probeLeg). */
export const LIGHT_PROBE_NODES = 40_000;
export const LIGHT_PROBE_MS = 1000;

/**
 * A torch's walk probed (Track RF26, F2) by the walk's own rules (Track RF28): its bound (`maxWay`, blocks of flat
 * walking), no dig, no place, no fall that hurts. `none`: an exhaustive search within the bound that met no cell not
 * loaded: no way there that the walk may take.
 */
export function lightProbe(nav: ProbeNav): NonNullable<LightJobDeps['probe']> {
  return async (goal, from, maxWay) => {
    const r = await probePath(nav, goal, from, { nodes: LIGHT_PROBE_NODES, ms: LIGHT_PROBE_MS, body: true, maxWay, noHurtFalls: true });
    if (!r) return { status: 'partial' };
    if (r.status === 'found') return { status: 'found', blocks: pathBlocks(r.path) };
    if (r.status === 'none' || (!r.limited && !r.unknown)) return { status: 'none' };
    // Track RF29: cut (unloaded world or the budget) with its nearest end on a floor under a spot up high: the walk's
    // plans end there too (GotoOptions.partialUnder), so no walk (Realm check 29: 110 blocks to the tower's floor)
    const end = r.path.at(-1);
    return end && 'p' in goal && end.y < goal.p.y - SPOT_UNDER ? { status: 'none' } : { status: 'partial' };
  };
}

/** A survival preview waits this long for its `!light yes`. */
export const LIGHT_PREVIEW_MS = 5 * 60_000;

/** Track RF62: the start line's estimate: seconds a torch (its walk and the place; on the Realm 7 torches in 44 s). */
export const LIGHT_TORCH_S = 6;

/** Track RF62: `about 42 s` for `n` torches placed on foot. */
export function lightEta(n: number): string {
  return secondsWords(n * LIGHT_TORCH_S);
}

/**
 * Track RF62 (Realm check 58): the game chat's short form of a `!light` end line: the area's label left out, every other
 * word kept (`light: done: placed 7 torches in 44 s, no dark spawn spot left`; the whole line was cut before its end).
 */
export function lightShort(line: string, label: string): string {
  return line.replace(`: ${label}: `, ': ');
}

/** The running `!light` by task (tests, status). */
const current = new WeakMap<object, () => LightProcess | undefined>();
export function lightProcessOf(task: object): LightProcess | undefined {
  return current.get(task)?.();
}

/**
 * The preview lines of a plan (the counts before anything is placed). `craftable`: the torches the coal or charcoal and
 * sticks carried make on top of those carried (Track RF28: `0 carried, 16 can be crafted from what I carry`).
 */
export function lightPreview(label: string, p: LightPlan, have: number, instant: boolean, craftable = 0): string[] {
  if (!p.dark.length) return [`light: ${label}: no dark spawn spot (${p.spots} spot${p.spots === 1 ? '' : 's'}, all lit)`];
  const kinds = (['wall', 'post', 'floor'] as const)
    .map((k) => [k, p.torches.filter((t) => t.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} on ${k === 'wall' ? 'walls' : k === 'post' ? 'posts' : 'floors'}`)
    .join(', ');
  const day = p.darkDay ? ` (${p.darkDay} dark by day too)` : '';
  const lines = [`light: ${label}: ${p.dark.length} dark spawn spot${p.dark.length === 1 ? '' : 's'} of ${p.spots}${day}: ${torchWords(p.torches.length)}${kinds ? ` (${kinds})` : ''}${instant ? ' by /setblock' : `; ${have} carried${craftable > 0 ? `, ${craftable} can be crafted from what I carry` : ''}`}`];
  const skipped = Object.entries(p.skipped)
    .filter(([why]) => why !== 'taken')
    .map(([why, n]) => `${n} ${why}`)
    .join(', ');
  if (p.unlit.length) lines.push(`light: ${p.unlit.length} spot${p.unlit.length === 1 ? '' : 's'} no torch may light (${skipped || 'no place for one'}): first at ${p.unlit[0]!.x} ${p.unlit[0]!.y} ${p.unlit[0]!.z}`);
  return lines;
}

export function registerLightCommands(d: CommandDeps, extra: { values?: Readonly<Record<string, unknown>> } = {}): void {
  const { processes, mobility: mob, skills, world } = d;
  if (!processes || !mob || !skills || !world) {
    d.chat.register({ name: 'light', help: '(needs walking)', group: 'work', run: ({ reply }) => reply(d.needsWalking('light')) });
    return;
  }
  const log = d.log;
  const designs = designDir(extra.values ?? {});
  let proc: LightProcess | undefined;
  current.set(d.task, () => (proc && !proc.done ? proc : undefined));
  const pending = new Map<string, { a: LightArgs; at: number; torches: number }>();
  const keyOf = (s: Sender): string => (s.kind === 'player' ? s.name.toLowerCase() : 'console');

  const feet = (): Vec3 | undefined => {
    const p = d.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) } : undefined;
  };
  const players = (): Vec3[] => [...world.entities.values()].filter(isPlayerEntity).map(entityFeet);
  /** Cells a torch must not go: where a player or the bot stands (their feet and head cells). */
  const avoid = (p: Vec3): string | undefined => {
    const me = d.position();
    for (const f of me ? [...players(), me] : players()) if (Math.floor(f.x) === p.x && Math.floor(f.z) === p.z && p.y >= Math.floor(f.y) && p.y <= Math.floor(f.y) + 1) return 'someone stands there';
    return undefined;
  };
  const columnTop = (x: number, z: number): number | undefined => world.chunks.topY(x, z);
  /** Track RF26 (F1): the columns of an area in chunks not loaded now, and the one nearest the bot. */
  const unloaded = (b: { min: Vec3; max: Vec3 }): { columns: number; at: { x: number; z: number } } | undefined => {
    const me = d.position();
    let columns = 0;
    let at: { x: number; z: number } | undefined;
    let best = Infinity;
    for (let cx = b.min.x >> 4; cx <= b.max.x >> 4; cx++)
      for (let cz = b.min.z >> 4; cz <= b.max.z >> 4; cz++) {
        const x0 = Math.max(b.min.x, cx * 16);
        const z0 = Math.max(b.min.z, cz * 16);
        if (columnTop(x0, z0) !== undefined) continue;
        const x1 = Math.min(b.max.x, cx * 16 + 15);
        const z1 = Math.min(b.max.z, cz * 16 + 15);
        columns += (x1 - x0 + 1) * (z1 - z0 + 1);
        // the chunk's cell of the area nearest the bot
        const x = me ? Math.max(x0, Math.min(x1, Math.floor(me.x))) : x0;
        const z = me ? Math.max(z0, Math.min(z1, Math.floor(me.z))) : z0;
        const dd = me ? (x + 0.5 - me.x) ** 2 + (z + 0.5 - me.z) ** 2 : 0;
        if (dd < best) {
          best = dd;
          at = { x, z };
        }
      }
    return at ? { columns, at } : undefined;
  };
  const notLoaded = (b: { min: Vec3; max: Vec3 }): string | undefined => {
    for (let cx = b.min.x >> 4; cx <= b.max.x >> 4; cx++)
      for (let cz = b.min.z >> 4; cz <= b.max.z >> 4; cz++) {
        const x = Math.max(b.min.x, cx * 16);
        const z = Math.max(b.min.z, cz * 16);
        if (columnTop(x, z) === undefined) return `the area is not loaded at ${x} ${z}: go near it first (!goto), then ask again`;
      }
    return undefined;
  };
  const slots = () => world.inventory.slots;
  const torches = (): number => carried(slots(), 'torch');
  /** The torch ports (skills/light/torches.ts): the crafter on what is carried, the supply for the boxes and home. */
  const torchPorts = (): TorchPorts => {
    const supply = supplyOf(d.task);
    const craft = craftControlOf(d.task);
    return {
      carried: torches,
      ...(craft
        ? {
            chain: (k: number) => planChain(craft.recipes, [{ item: 'torch', n: k }], slots(), craft.chainOptions()),
            craft: (item: string, k: number, c: () => boolean) => craft.crafter.craft(item, k, c),
          }
        : {}),
      ...(supply ? { ensure: (item: string, k: number, c: () => boolean) => supply.ensure(item, k, { cancelled: c, home: true }), loose: (item: string) => supply.loose(item) } : {}),
      log,
    };
  };
  const jobDeps = (): LightJobDeps => {
    const mover = settingsMover(skills, d.settings);
    return {
      blockAt: (p) => world.blockAt(p),
      columnTop,
      position: () => d.position(),
      avoid,
      unloaded,
      probe: lightProbe(skills.nav),
      goto: (goal, o) => mover.goto(goal, o),
      place: (p, o) => skills.place(p, o),
      carried: torches,
      // Track RF26 (F5): crafted from what is carried first, only the shortfall fetched (skills/light/torches.ts)
      getTorches: (n, cancelled) => getTorches(torchPorts(), n, cancelled),
      // Track RF28: before the first walk
      craftCarried: (n, cancelled) => craftCarried(torchPorts(), n, cancelled),
      log,
    };
  };

  /** The plan of an area now, or why not. */
  const planNow = (a: LightArgs): LightPlan | string => {
    const nl = notLoaded(a.box);
    if (nl) return `light: ${nl}`;
    return planArea({ blockAt: (p) => world.blockAt(p), columnTop, avoid }, a.box);
  };

  const startSurvival = (a: LightArgs, reply: (line: string, tag?: TagLike) => void, expect?: number): void => {
    const job = new LightJob(jobDeps(), a.box, Date.now, expect);
    const p = new LightProcess(job, a.label, () => skills.cancel());
    proc = p;
    processes.add(p);
    // Track RF26 (F6): the end line is the job's own (`light: done: ...`), said where the asker sees it (an end line is
    // quiet: at the verbose level a late reply reached no one in the game); a stop says its own line
    // (Track RF62: the game chat's short form drops the area's label, never the end's words: on the Realm the quiet line
    // was cut before `no dark spawn spot left`)
    void p.outcome.then((r) => reply(r.why ?? `light: ${r.state}`, r.by === undefined ? { ...END_LINE, end: lightShort(r.why ?? '', a.label) } : undefined));
  };

  const run = (a: LightArgs, sender: Sender, reply: (line: string, tag?: TagLike) => void): void => {
    const p = planNow(a);
    if (typeof p === 'string') return reply(p);
    const lines = lightPreview(a.label, p, torches(), a.instant, a.instant ? 0 : craftableTorches(torchPorts(), p.torches.length));
    if (!p.torches.length) {
      for (const l of lines) reply(l);
      if (p.dark.length) reply('light: no torch to place: nothing was changed');
      return;
    }
    if (a.instant) {
      const op = operatorOf(d.task);
      if (!op) return reply('light: instant needs the operator commands (an op on the server)');
      for (const l of lines.slice(1)) reply(l);
      const plan = lightPlan(p.torches, { torches: p.torches.length, area: a.label, dark: p.dark.length, perMinute: Number(d.settings.get('buildInstantRate')) || 60 });
      return op.light({ plan, yes: a.yes }, sender, reply);
    }
    for (const l of lines) reply(l);
    if (a.yes) return startSurvival(a, reply, p.torches.length);
    pending.set(keyOf(sender), { a, at: Date.now(), torches: p.torches.length });
    reply('light: !light yes places them; !light no drops it');
  };

  d.chat.register({
    name: 'light',
    tier: 'more',
    group: 'work',
    example: '!light 16',
    help: "<radius> [here | x y z | waypoint] | <design | waypoint> | x1 y1 z1 x2 y2 z2, each [instant] [yes] | yes | no | status | stop (as few torches as light every spot a hostile could spawn on: the count first, then yes; instant: by /setblock when I am op'd, !undo takes them away)",
    run: ({ args, sender, reply }) => {
      const a0 = (args[0] ?? '').toLowerCase();
      if (args.length === 1 && a0 === 'status') {
        const p = lightProcessOf(d.task);
        return reply(p ? `light ${p.label}: ${p.job.progress()}` : 'light: nothing running');
      }
      if (args.length === 1 && a0 === 'stop') {
        const p = lightProcessOf(d.task);
        if (!p) return reply('light: nothing running');
        processes.stop(p, 'stopped');
        return reply(`light: stopped: ${p.job.progress()}`);
      }
      if (args.length === 1 && (a0 === 'yes' || a0 === 'no')) {
        const op = operatorOf(d.task);
        if (op?.lightWaits(sender)) return op.light({ confirm: a0 }, sender, reply);
        const k = keyOf(sender);
        const w = pending.get(k);
        pending.delete(k);
        const fresh = w && Date.now() - w.at <= LIGHT_PREVIEW_MS ? w : undefined;
        if (a0 === 'no') return reply(fresh ? 'light: dropped; nothing was placed' : 'light: nothing waits for a yes');
        if (!fresh) return reply('light: nothing waits for a yes (a preview is kept 5 minutes): type the whole command again');
        if (lightProcessOf(d.task)) return reply('light: one runs already: !light stop first');
        reply(`light: placing the torches of ${fresh.a.label}${fresh.torches ? `: ${fresh.torches === 1 ? '1 torch' : `${fresh.torches} torches`}, ${lightEta(fresh.torches)}` : ''}`); // (Track RF62: the estimate)
        return startSurvival(fresh.a, reply, fresh.torches);
      }
      if (!args.length) return reply(LIGHT_USAGE);
      const waypoint = (name: string): Vec3 | string | undefined => {
        const w = waypointStoreOf(d.task)?.get(name);
        if (!w) return undefined;
        if (w.y === null) return `waypoint ${w.name} has no height: !wp set ${w.name} where it is, or give x y z`;
        return { x: Math.floor(w.x), y: Math.floor(w.y), z: Math.floor(w.z) };
      };
      const design = (name: string): { min: Vec3; max: Vec3 } | undefined => {
        const f = designs ? loadDesign(designs, name) : undefined;
        if (!f) return undefined;
        const [x, y, z] = f.at;
        const [sx, sy, sz] = f.size;
        return { min: { x, y, z }, max: { x: x + sx - 1, y: y + sy - 1, z: z + sz - 1 } };
      };
      const a = parseLightArgs(args, { feet: feet(), waypoint, design });
      if ('error' in a) return reply(a.error);
      if (!a.instant && lightProcessOf(d.task)) return reply('light: one runs already: !light status, or !light stop first');
      run(a, sender, reply);
    },
  });
  log.info('light: !light ready');
}
