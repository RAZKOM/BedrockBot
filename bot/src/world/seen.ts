// What the bot can say is not there (docs/world-model.md "Seen areas", decision 0115). A chore
// that finds nothing in an area (no cow near home, nothing to hunt, no animals in the pen, no container at home) and
// waits minutes before it looks again must have seen that area: else it judges an area whose blocks or mobs have not
// reached the bot yet (it was still walking there, it had just spawned or been moved) and waits for nothing.
//
// An area (a centre and a horizontal radius) is seen, for mobs, when for SEEN_SETTLE_MS without a break:
//   - every chunk column under it is loaded in the world model, and
//   - all of it lies within ENTITY_VIEW of the bot (the server sends the mobs near a player, not those of every
//     loaded column).
// The settle is the time the server takes to send the mobs of a column that just came into view. Its watch is kept by
// the caller (one AreaWatch per chore), sampled at each look: two looks more than SEEN_GAP_MS apart, or a bot or
// centre that moved more than SEEN_JUMP between two looks (a teleport, a respawn), start it again. For blocks (a
// container, a crop) the columns loaded are enough: a loaded column holds every block of it.
//
// Something found counts whatever the view (a cow in view is there); only "none" needs the area seen. A chore that
// finds none in an area it has not seen does not wait its long back-off: it looks again at its next check (the bot
// arrives, the view fills), or walks there first.
import type { Vec3 } from './types.ts';
import { plural } from '../chat/style.ts';

/** Blocks (horizontal) from the bot within which the server sends the mobs: a second player was tracked at 70 and not at 80 (decision 0018). */
export const ENTITY_VIEW = 64;
/** The area must have been in view this long before "none" counts (ms). */
export const SEEN_SETTLE_MS = 2000;
/** Two looks further apart than this (ms) do not show that the view held between them: the settle starts again. */
export const SEEN_GAP_MS = 2500;
/** The bot or the centre moved more than this (blocks, horizontal) between two looks: the settle starts again. */
export const SEEN_JUMP = 12;

/** What the rule reads: the bot's feet and the world model's columns. */
export interface ViewSource {
  position(): Vec3 | undefined;
  isLoaded(cx: number, cz: number): boolean;
}

/** A look at an area: seen (a "none" there holds), or why not yet (`settling`: in view now, its mobs still coming). */
export type AreaLook = { seen: true } | { seen: false; why: string; settling: boolean };

/** What a look is for: mobs (the entity view and the settle) or blocks (the columns loaded). */
export type SeenFor = 'mobs' | 'blocks';

/** Why the area is not in view now (undefined: it is). */
export function notInView(src: ViewSource, center: Vec3, radius: number, range = ENTITY_VIEW, what: SeenFor = 'mobs'): string | undefined {
  const me = src.position();
  if (!me) return 'my position is not known yet';
  const far = Math.hypot(center.x - me.x, center.z - me.z);
  if (what === 'mobs' && far + radius > range) {
    return radius > range ? `${plural(Math.round(radius), 'block')} is more than I can see (${range})` : `it is ${plural(Math.round(far), 'block')} away (I see ${plural(range, 'block')} round me)`;
  }
  const r = Math.max(0, radius);
  let missing = 0;
  for (let cx = Math.floor((center.x - r) / 16); cx <= Math.floor((center.x + r) / 16); cx++) {
    for (let cz = Math.floor((center.z - r) / 16); cz <= Math.floor((center.z + r) / 16); cz++) if (!src.isLoaded(cx, cz)) missing++;
  }
  return missing > 0 ? `${missing} chunk${missing === 1 ? '' : 's'} of it not loaded yet` : undefined;
}

/**
 * One chore's watch over the areas it judges: `look(center, radius)` at each check. Areas are told apart by `id`
 * (default: the centre's block and the radius; a centre that follows the bot passes its own id); an area not looked
 * at for SEEN_GAP_MS starts its settle again.
 */
export class AreaWatch {
  private readonly src: ViewSource;
  private readonly now: () => number;
  private readonly settleMs: number;
  private readonly range: number;
  private said = '';
  private readonly held = new Map<string, { since: number; last: number; center: Vec3; me: Vec3 }>();

  constructor(src: ViewSource, o: { now?: () => number; settleMs?: number; range?: number } = {}) {
    this.src = src;
    this.now = o.now ?? (() => performance.now());
    this.settleMs = o.settleMs ?? SEEN_SETTLE_MS;
    this.range = o.range ?? ENTITY_VIEW;
  }

  /**
   * The line for a look that is not seen yet, once per change (a settle's seconds do not make a change): what the
   * chore logs while it waits. Undefined when it said the same last time.
   */
  waitLine(line: string): string | undefined {
    const k = line.replace(/[\d.]+ s\b/g, '');
    if (k === this.said) return undefined;
    this.said = k;
    return line;
  }

  look(center: Vec3, radius: number, o: { id?: string; for?: SeenFor } = {}): AreaLook {
    const t = this.now();
    const what = o.for ?? 'mobs';
    const key = `${what}:${o.id ?? `${Math.floor(center.x)},${Math.floor(center.z)},${Math.round(radius)}`}`;
    const why = notInView(this.src, center, radius, this.range, what);
    if (why) {
      this.held.delete(key);
      return { seen: false, why, settling: false };
    }
    if (what === 'blocks') {
      this.said = '';
      return { seen: true };
    }
    const me = this.src.position()!;
    let h = this.held.get(key);
    const jumped = (a: Vec3, b: Vec3): boolean => Math.hypot(a.x - b.x, a.z - b.z) > SEEN_JUMP;
    if (!h || t - h.last > SEEN_GAP_MS || jumped(h.center, center) || jumped(h.me, me)) {
      h = { since: t, last: t, center, me };
      if (this.held.size > 16) this.held.clear(); // a chore judges one or two areas
      this.held.set(key, h);
    }
    h.last = t;
    h.center = center;
    h.me = me;
    const left = this.settleMs - (t - h.since);
    if (left <= 0) this.said = '';
    return left > 0 ? { seen: false, why: `in view for ${((t - h.since) / 1000).toFixed(1)} s, still looking`, settling: true } : { seen: true };
  }
}

/** An area seen for blocks (a container, a crop): every column under it loaded; no settle, no entity range. */
export function blocksSeen(src: ViewSource, center: Vec3 | undefined, radius: number): AreaLook {
  if (!center) return { seen: false, why: 'no home set', settling: false };
  const why = notInView(src, center, radius, ENTITY_VIEW, 'blocks');
  return why ? { seen: false, why, settling: false } : { seen: true };
}

/** A view where every column is loaded: for code with no world model (unit tests); the range and the settle still hold. */
export function loadedView(position: () => Vec3 | undefined): ViewSource {
  return { position, isLoaded: () => true };
}
