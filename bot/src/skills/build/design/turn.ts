// Track DG7 (decision 0170 addendum 6): a design turned by the bot, with no call. `!design turn <name> 90|180|270` and a
// `!design change` whose words ask only for a turn ("rotate it 180", "facing the opposite way", "entrance to the
// north") make the next version turned clockwise (from above) about the middle of its footprint, on the site it was
// drawn on:
//
//   the structure   its answer's `rotation` turned (the builder turns block states with it: states.ts rotateStates) and
//                   its origin moved so the turned footprint keeps its middle (half a block off for an odd difference
//                   of a 90 turn);
//   the site work   its boxes and areas turned the same way about the same middle; `level` and `footing` read the
//                   ground again where they now lie when the answer is placed (answer.ts placeAnswer), as for any answer.
//                   A box (dig, fill, set) or a terrace of levels at different heights is written for the ground it
//                   was drawn on: it is turned only where the ground under it lies at the same height once turned
//                   (every column it covers); else the turn is refused and the change call offered.
//
// The turned answer is placed and checked like any version by the caller.
import { plural } from '../../../core/style.ts';
import type { Cardinal } from '../states.ts';
import type { BuildBlock, Cell } from '../types.ts';
import { DESIGN_LIMITS, placeAnswer, type DesignAnswer, type DesignLimits } from './answer.ts';
import type { Preset } from './presets.ts';
import type { SiteSlice } from './site.ts';

export type TurnDeg = 90 | 180 | 270;

/** The sides clockwise from above (a turn of 90 takes each to the next). */
const CLOCKWISE: readonly Cardinal[] = ['north', 'east', 'south', 'west'];

/** The side a turn of `deg` takes `c` to. */
export function turnCardinal(c: Cardinal, deg: number): Cardinal {
  return CLOCKWISE[(CLOCKWISE.indexOf(c) + Math.round(deg / 90) + 4) % 4]!;
}

/** The turn (clockwise) that takes side `from` to side `to`; 0 when they are the same. */
export function turnBetween(from: Cardinal, to: Cardinal): 0 | TurnDeg {
  return ((((CLOCKWISE.indexOf(to) - CLOCKWISE.indexOf(from)) % 4) + 4) % 4) * 90 as 0 | TurnDeg;
}

/** `90`, `180`, `270` (as said by a person: `-90` and `counterclockwise 90` are 270). */
export function parseTurn(s: string): TurnDeg | undefined {
  const n = Number(s.replace(/°|deg(rees?)?$/i, ''));
  if (!Number.isInteger(n)) return undefined;
  const d = ((n % 360) + 360) % 360;
  return d === 90 || d === 180 || d === 270 ? d : undefined;
}

// ---- the words of a change that ask only for a turn ----------------------------------------------------------------

/** A clause about the design's turn or its front. */
const TURN_WORD = /\b(rotat\w*|turn\w*|spin\w*|orient\w*|fac(?:e|es|ed|ing)|entrance|entry|front|doors?|gate|gates|gateway|gatehouse|flip\w*|revers\w*|around)\b/i;
/** A clause that asks for something else (a block, a part, a size, a material): the change call's. */
const OTHER_WORD =
  /\b(add\w*|remov\w*|replac\w*|build\w*|put|more|less|fewer|bigger|smaller|larger|taller|shorter|wider|narrower|longer|higher|lower|extend\w*|mov(?:e|ed|ing)|use|using|swap\w*|instead|with|without|paint\w*|colou?r\w*|material\w*|blocks?|walls?|roofs?|towers?|windows?|floors?|stairs?|stairway|chimney\w*|porch\w*|garden\w*|rooms?|bridge\w*|paths?|torch\w*|lights?|lamps?|stone\w*|wood\w*|oak|spruce|birch|brick\w*|glass|delete|drop|get rid|mirror\w*|copy|another|second|extra|wings?|storey\w*|stories|terrace\w*|dig\w*|sink|raise|lift|ground|site|terrain|landscap\w*|foundations?|footings?|level\w*|fit\w*|redo|redraw)\b/i;
const CARDINAL_RE = /\b(north|south|east|west)\b/i;
const ANGLE_RE = /(?<![\d.])(-?)(90|180|270)(?!\d)/;
const HALF_RE = /\b(opposite|other way|other side|other direction|around|back to front|about[- ]face|half[- ]turn|revers\w*|flip\w*)\b/i;
const LEFT_RE = /\b(anti-?clockwise|counter-?clockwise|left)\b/i;
const RIGHT_RE = /\b(clockwise|right|quarter[- ]turn)\b/i;

/** What a clause asks: a turn by degrees, a front to a side, nothing of a turn (null), or something else (undefined). */
function clauseTurn(c: string): { deg: TurnDeg } | { to: Cardinal } | null | undefined {
  if (OTHER_WORD.test(c)) return undefined;
  if (!TURN_WORD.test(c)) return null;
  const left = LEFT_RE.test(c);
  const a = ANGLE_RE.exec(c);
  if (a) {
    const d = parseTurn(String(Number(a[2]) * (a[1] === '-' || left ? -1 : 1)));
    return d ? { deg: d } : undefined;
  }
  if (HALF_RE.test(c)) return { deg: 180 };
  if (left) return { deg: 270 };
  if (RIGHT_RE.test(c)) return { deg: 90 };
  const side = CARDINAL_RE.exec(c);
  if (side) return { to: side[1]!.toLowerCase() as Cardinal };
  return null;
}

/**
 * What a change's words ask when they ask only for a turn of the whole design (`rotate it 180`, `facing the opposite
 * way`, `entrance to the north`, `turn it a quarter turn left`); undefined when they ask anything else too (the change
 * call). A clause that asks nothing (`please`, `up to you how you handle the inside`) is passed over.
 */
export function turnAsked(words: string): { deg: TurnDeg } | { to: Cardinal } | undefined {
  const clauses = words
    .replace(/\b(i\.e\.|e\.g\.)/gi, ',')
    .split(/[.?!;:,]+|\b(?:and|then|also|but|so that|so)\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
  let found: { deg: TurnDeg } | { to: Cardinal } | undefined;
  for (const c of clauses) {
    const t = clauseTurn(c);
    if (t === undefined) return undefined;
    if (t === null) continue;
    if (found && JSON.stringify(found) !== JSON.stringify(t)) return undefined; // (two turns that differ: the call's to read)
    found = t;
  }
  return found;
}

// ---- the design's front -----------------------------------------------------------------------------------------

/**
 * The side a design's entrance faces: the side of its footprint nearest to one of its doors (fence gates when it has no
 * door); with neither, the side that faced the owner when it was asked (`asked`, the owner's own facing: its opposite).
 */
export function frontOf(blocks: readonly BuildBlock[], at: Cell, size: Cell, asked: Cardinal | undefined): { side: Cardinal; door: boolean } {
  const doors = blocks.filter((b) => b.name.endsWith('_door') && !b.name.includes('trapdoor'));
  const ways = doors.length ? doors : blocks.filter((b) => b.name.endsWith('fence_gate'));
  const fallback = asked ? turnCardinal(asked, 180) : 'south';
  let best: { side: Cardinal; d: number } | undefined;
  for (const b of ways) {
    const d: [Cardinal, number][] = [
      ['north', b.pos.z - at.z],
      ['south', at.z + size.z - 1 - b.pos.z],
      ['west', b.pos.x - at.x],
      ['east', at.x + size.x - 1 - b.pos.x],
    ];
    for (const [side, n] of d) if (!best || n < best.d || (n === best.d && side === fallback)) best = { side, d: n };
  }
  return best ? { side: best.side, door: true } : { side: fallback, door: false };
}

// ---- the turned answer ------------------------------------------------------------------------------------------

type Box6 = [number, number, number, number, number, number];
type Area4 = [number, number, number, number];

/** A cell of a frame `sx` by `sz` turned `deg` (formats/index.ts placeStructure's turn: any integer cell, in or out of it). */
export function turnXZ(x: number, z: number, sx: number, sz: number, deg: TurnDeg): [number, number] {
  switch (deg) {
    case 90:
      return [sz - 1 - z, x];
    case 180:
      return [sx - 1 - x, sz - 1 - z];
    default:
      return [z, sx - 1 - x];
  }
}

export type TurnResult = { ok: true; answer: DesignAnswer; moved: Cell } | { ok: false; why: string };

/**
 * `a` turned `deg` clockwise about the middle of its placed footprint (`origin`: the site frame's world cell of 0, 0, 0;
 * `slice`: the site it was drawn on), its site work with it; refused when the answer does not place or when a piece of
 * its site work written for the ground (a box, a terrace) would lie on ground of another height once turned.
 */
export function turnAnswer(a: DesignAnswer, deg: TurnDeg, origin: Cell, slice: SiteSlice, presets: ReadonlyMap<string, Preset>, limits: DesignLimits = DESIGN_LIMITS): TurnResult {
  const before = placeAnswer({ ...a, site: undefined }, origin, presets, limits);
  if (!before.ok) return { ok: false, why: `it does not place as it is (${before.errors.slice(0, 2).join('; ')})` };
  const rot = ((a.rotation + deg) % 360) as DesignAnswer['rotation'];
  const turned = placeAnswer({ ...a, rotation: rot, site: undefined }, origin, presets, limits);
  if (!turned.ok) return { ok: false, why: `it does not place turned (${turned.errors.slice(0, 2).join('; ')})` };
  const at0 = before.placed.at;
  const s0 = before.placed.size;
  const s1 = turned.placed.size;
  // the turned footprint's min corner, its middle where the old one's was
  const at1 = { x: at0.x + Math.floor((s0.x - s1.x) / 2), y: turned.placed.at.y, z: at0.z + Math.floor((s0.z - s1.z) / 2) };
  const shift = { x: at1.x - turned.placed.at.x, y: 0, z: at1.z - turned.placed.at.z };
  // a site frame cell turned with the structure: about the old footprint's frame, then to the new corner
  const cellTurn = (x: number, z: number): [number, number] => {
    const [lx, lz] = turnXZ(origin.x + x - at0.x, origin.z + z - at0.z, s0.x, s0.z, deg);
    return [at1.x + lx - origin.x, at1.z + lz - origin.z];
  };
  const box = (b: Box6): Box6 => {
    const [x1, z1] = cellTurn(b[0], b[2]);
    const [x2, z2] = cellTurn(b[3], b[5]);
    return [Math.min(x1, x2), b[1], Math.min(z1, z2), Math.max(x1, x2), b[4], Math.max(z1, z2)];
  };
  const area = (r: Area4): Area4 => {
    const [x1, z1] = cellTurn(r[0], r[1]);
    const [x2, z2] = cellTurn(r[2], r[3]);
    return [Math.min(x1, x2), Math.min(z1, z2), Math.max(x1, x2), Math.max(z1, z2)];
  };
  // the ground under a piece where it was and where it goes, column by column
  const rows = slice.rows ?? slice.side;
  const groundAt = (x: number, z: number): number | undefined => (x >= 0 && z >= 0 && x < slice.side && z < rows ? slice.ground[z * slice.side + x] : undefined);
  const sameGround = (x1: number, z1: number, x2: number, z2: number): boolean => {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
      for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) {
        const [tx, tz] = cellTurn(x, z);
        const g0 = groundAt(x, z);
        const g1 = groundAt(tx, tz);
        if (g0 === undefined || g1 === undefined || g0 !== g1) return false;
      }
    }
    return true;
  };
  const site = a.site;
  let pieces = 0;
  let fitted = 0;
  const boxOk = (b: Box6): void => {
    pieces++;
    if (!sameGround(b[0], b[2], b[3], b[5])) fitted++;
  };
  for (const b of site?.dig ?? []) boxOk(b);
  for (const f of [...(site?.fill ?? []), ...(site?.set ?? [])]) boxOk(f.box);
  const levelYs = new Set((site?.level ?? []).map((l) => l.y));
  // one level everywhere is made again where it lies; a terrace of levels at several heights is the ground's
  if (levelYs.size > 1) {
    for (const l of site?.level ?? []) {
      pieces++;
      if (!sameGround(l.area[0], l.area[1], l.area[2], l.area[3])) fitted++;
    }
  }
  if (fitted) {
    const what = levelYs.size > 1 ? `terraced at ${plural(levelYs.size, 'height')}, ` : '';
    return { ok: false, why: `its ground work is ${what}fitted to the ground where it stands: ${fitted} of its ${pieces} piece${pieces === 1 ? '' : 's'} would lie on ground of another height turned` };
  }
  const out: DesignAnswer = {
    ...a,
    rotation: rot,
    origin: [a.origin[0] + shift.x, a.origin[1], a.origin[2] + shift.z],
    ...(site
      ? {
          site: {
            ...(site.dig ? { dig: site.dig.map((b) => box(b)) } : {}),
            ...(site.fill ? { fill: site.fill.map((f) => ({ ...f, box: box(f.box) })) } : {}),
            ...(site.set ? { set: site.set.map((f) => ({ ...f, box: box(f.box) })) } : {}),
            ...(site.level ? { level: site.level.map((l) => ({ ...l, area: area(l.area) })) } : {}),
            ...(site.footing ? { footing: site.footing.map((f) => (f.area ? { ...f, area: area(f.area) } : f)) } : {}),
          },
        }
      : {}),
  };
  return { ok: true, answer: out, moved: { x: at1.x - at0.x, y: 0, z: at1.z - at0.z } };
}
