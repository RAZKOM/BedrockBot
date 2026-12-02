// decision 0168, docs/dev/flight.md "No takeoff that a knock kills": the least health a flight takes off at. Pure: the
// automatic flight (chat/commands-fly.ts autoFlyFrom: a build's trip, `!goto`, `!come`, the trip home) refuses its
// takeoff under it and the trip walks (its re-checks on the way fly once the health is back over it); a FlyProcess
// (`!fly`) ends with the refusal before anything is moved. The elytra flee keeps its own rule (it never lands for health).
//
// Why fleeHealth, and never under HEALTH_CRITICAL: the brain lands at once under `fleeHealth` (brain.ts landNow('health'),
// not in the takeoff phase), so a takeoff under it is a takeoff and a forced landing at once, two of the knocks a flight
// takes (a ledge step, a wall, the landing's fall) for no way gained. On a live server a fetch round took off at 0.78
// health, took 0.4 at once and died flying into a wall. `fleeHealth` 0 (never flee) still keeps the floor at the danger
// line's critical health (chat/vitals.ts HEALTH_CRITICAL, 6: three hearts, one hard knock).
import { HEALTH_CRITICAL } from '../../chat/vitals.ts';

/** The floor when `fleeHealth` is lower (0: never flee): the danger line's critical health. */
export const TAKEOFF_HEALTH_MIN = HEALTH_CRITICAL;

/** The least health (of 20) a flight takes off at, for this `fleeHealth`. */
export function takeoffHealthFloor(fleeHealth: number): number {
  return Math.max(Number.isFinite(fleeHealth) ? fleeHealth : 0, TAKEOFF_HEALTH_MIN);
}

/**
 * Why no flight takes off at this health (undefined: it may). An unknown health refuses nothing (the server has not
 * said it yet; the brain's own landing rule still holds in the air).
 */
export function takeoffHealthWhy(health: number | undefined, fleeHealth: number): string | undefined {
  if (health === undefined || !Number.isFinite(health)) return undefined;
  const floor = takeoffHealthFloor(fleeHealth);
  if (health >= floor) return undefined;
  return `health ${health.toFixed(1)} is under ${floor}: no takeoff (a knock at the takeoff or the landing would kill)`;
}
