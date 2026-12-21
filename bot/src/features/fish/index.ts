// Fishing (docs/food.md "Fishing"): `!fish [n | <minutes>m] | stop | status`, the food chore's fishing with nothing near to
// hunt (setting foodFish), and the service both share with mending (fishing.ts).
import { provide, service } from '../../core/services.ts';
import { plural } from '../../core/style.ts';
import type { CommandDeps } from '../../tasks/process/deps.ts';
import { FOOD_CHORE, fishStatusLast, rawFishCount, type FoodFisher } from '../../tasks/process/food.ts';
import { registerJobCommand } from '../../tasks/process/job.ts';
import { enchantLevel } from '../../skills/survival/tools.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { FishSpot } from './cast.ts';
import { Fishing, FISHING } from './fishing.ts';
import { FishJob, FISH_DEFAULT_N, FISH_MAX_MIN, FISH_MAX_N, parseFishArgs, rodLure } from './job.ts';

/** How far round the bot water is looked for (blocks): `!fish`, and the food chore, which also fishes this long at most. */
export const FISH_NEAR = 32;
const CHORE_NEAR = 24;
const CHORE_MS = 5 * 60_000;
const MENDING = 26;

/** `from the stand at 310 63 -48 (13 blocks of walk), casting to 306 62 -42`, or `from here, casting to ...`. */
export function fishFromWords(s: FishSpot, me: Vec3): string {
  const off = Math.hypot(s.stand.x + 0.5 - me.x, s.stand.z + 0.5 - me.z);
  const here = off <= 1.2 && Math.abs(me.y - s.stand.y) < 1;
  const from = here ? 'from here' : `from the stand at ${s.stand.x} ${s.stand.y} ${s.stand.z} (${plural(Math.max(1, Math.round(s.walk ?? off)), 'block')} of walk)`;
  return `${from}, casting to ${s.water.x} ${s.water.y} ${s.water.z}`;
}

function rodWords(rod: ItemStack | undefined, uses: number): string {
  if (!rod) return 'no usable rod carried';
  return `rod ${plural(uses, 'use')} left${rodLure(rod) ? `, Lure ${rodLure(rod)}` : ''}${enchantLevel(rod, MENDING) ? ', Mending' : ''}`;
}

/** The food chore's fishing. It counts fish alone: treasure and junk are kept but feed nobody. */
function choreFisher(d: CommandDeps, fishing: Fishing): FoodFisher {
  return {
    ready: (at) => {
      if (!d.settings.get('foodFish')) return { ok: false, why: 'foodFish is off' };
      if (fishing.rod()?.at !== 'carried') return { ok: false, why: 'no fishing rod carried' };
      const s = fishing.spot(at, CHORE_NEAR);
      return typeof s === 'string' ? { ok: false, why: s } : { ok: true, walk: Math.round(Math.hypot(s.stand.x + 0.5 - at.x, s.stand.z + 0.5 - at.z)), ms: CHORE_MS };
    },
    fish: async (n, ms, cancelled) => {
      const job = new FishJob({ around: { ...d.position()! }, within: CHORE_NEAR, n, of: 'fish', ms });
      await fishing.run(job, cancelled);
      return { fish: job.fish, catches: job.catches, ms: job.spent.fish, why: job.why || 'stopped', line: job.endLine() };
    },
  };
}

export function registerFish(d: CommandDeps): void {
  const { world, mobility, pve } = d;
  const fishing = world && mobility && pve ? provide(d.task, FISHING, new Fishing(d, world, mobility, pve)) : undefined;
  const chore = service(d.task, FOOD_CHORE);
  if (chore && fishing) chore.fisher = choreFisher(d, fishing);

  registerJobCommand(d, {
    name: 'fish',
    help: `[n | <minutes>m] | stop | status (fish at water within ${FISH_NEAR}: n catches, default ${FISH_DEFAULT_N}, or minutes; raw fish cooked after)`,
    usage: `[n 1..${FISH_MAX_N} | <minutes 1..${FISH_MAX_MIN}>m]`,
    group: 'work',
    example: '!fish 10',
    auto: 'with foodFish on the food chore fishes when nothing is near to hunt',
    parse: parseFishArgs,
    job: (want, start) => {
      if (!fishing) return d.needsWalking('fish');
      chore?.drop();
      const what = 'n' in want ? plural(want.n, 'catch', 'catches') : `for ${Math.round(want.ms / 60_000)} min`;
      const job = new FishJob({ around: { ...d.position()! }, within: FISH_NEAR, ...want, cook: true, onStart: (s) => start(`fishing ${what} ${fishFromWords(s, d.position()!)}`) });
      return {
        name: 'fish',
        work: async (cut) => ((await fishing.run(job, cut)) ? job.result() : undefined),
        counts: () => ({ got: job.catches, ...('n' in want ? { wanted: want.n } : {}) }),
        line: () => job.progress(),
        endLine: () => job.endLine(),
        steps: () => job.stats.casts,
      };
    },
    status: (running) => {
      const rod = fishing?.rod();
      const last = fishing?.job;
      const doing = running?.line() ?? (fishing?.busy && last ? last.progress() : 'idle');
      return `${doing}; ${rodWords(rod?.item, rod?.uses ?? 0)}${doing === 'idle' && last ? `; last: ${fishStatusLast(last.endLine(), rawFishCount(world!.inventory.slots))}` : ''}`;
    },
  });
}
