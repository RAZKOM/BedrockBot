// Track RF23 (Realm check 23), docs/dev/home.md "The home area": the one rule every home chore starts by, as the chores
// use it. The rule itself is skills/home/reach.ts homeArea (the home point's reach, and the known home containers' and
// the anvil by home's), read through the home logistics (HomeLogistics.area, chat/commands-home.ts homeAreaOf).
//
//   choreArea  the look a chore takes: the wired one, else the home point's reach alone (the chest radius setting)
//   choreHere  the start check against it: inside, the chore goes on (a `not here` reason left is cleared); out of it
//              with its work due, it does not start and says why (`not here: 22 blocks from home, out of the home area`,
//              in its status and once in the log); out of it with nothing due, nothing is said
//
// Before, each chore had a gate of its own (16 across of the home point, 8, the mend chore's 16 or 6 of a container),
// most said nothing out of it: on the Realm the unload ended by a chest 16.6 off and the repair chore, due, stood idle
// there for 4 minutes.
import type { RuntimeSettings } from '../config/settings.ts';
import { homeArea, type HomeAreaLook } from '../skills/home/reach.ts';
import type { Vec3 } from '../world/types.ts';

/** The start of a home chore's status reason while the body stands out of the home area. */
export const NOT_HERE = 'not here: ';

/** The chest radius a chore reads the home point's reach with when the home logistics are not wired (the setting's default). */
const DEFAULT_RADIUS = 16;

/**
 * Where the body stands against the home area: `wired` (HomeLogistics.area) when there is one, else the home point's reach
 * (homeArea with no spots) from `homeChestRadius`.
 */
export function choreArea(wired: HomeAreaLook | undefined, home: Vec3 | undefined, me: Vec3 | undefined, settings?: Pick<RuntimeSettings, 'get'>): HomeAreaLook {
  if (wired) return wired;
  const r: unknown = settings?.get('homeChestRadius');
  return homeArea(home, me, typeof r === 'number' && Number.isFinite(r) ? r : DEFAULT_RADIUS);
}

/**
 * The start check of a home chore against the home area (see the file comment). `due`: the chore has work now. `said`: a
 * reason new to this state, for the log once.
 */
export function choreHere(look: HomeAreaLook, lastWhy: string, due: boolean): { here: boolean; why: string; said?: string } {
  const left = lastWhy.startsWith(NOT_HERE) ? '' : lastWhy;
  if (look.inside) return { here: true, why: left };
  if (!due) return { here: false, why: left };
  const why = `${NOT_HERE}${look.away ?? look.why ?? 'out of the home area'}`;
  return lastWhy.startsWith(NOT_HERE) ? { here: false, why } : { here: false, why, said: why };
}
