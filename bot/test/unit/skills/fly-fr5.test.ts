// Track FR5 (docs/dev/flight-kit.md "Part of a trip the elytra does not cover"; decision 0107 addendum): a trip past the
// elytra's range is flown as far as the elytra safely covers and the rest walked. The rule's pure part here (wear.ts
// tripPart, tripPartLine); the trips themselves in fly.test.ts "Track FR5"; the flights a takeoff allows are flown to
// their landings with no worn landing and no glide lost by fly-wear.test.ts "(a) the invariant", which a part is (it is
// asked as every flight is).
import { describe, expect, it } from 'vitest';
import { elytraWornLimit } from '../../../src/skills/fly/kit.ts';
import { tripCover, tripPart, tripPartLine, tripUses, useShare, wornLimitAt } from '../../../src/skills/fly/wear.ts';

const LIMIT = elytraWornLimit(10); // 30
const FLY_MIN = 200;

describe('the part of a trip the elytra covers (wear.ts tripPart, Track FR5)', () => {
  it('a trip the elytra does not cover: the longest part the first ask (a hold over the stop counted) covers, 5 blocks more not; for any trip longer than that the same part', () => {
    for (const left of [100, 120, 150, 200, 300, 432])
      for (const level of [0, 1, 3]) {
        const parts = new Set<number>();
        for (const dist of [8000, 30000, 141358]) {
          const p = tripPart(left, LIMIT, dist, level, FLY_MIN + 1);
          if (p === undefined) continue;
          parts.add(p);
          expect(tripCover(left, LIMIT, p, { hold: true }, level).ok, `${left} uses, Unbreaking ${level}, ${dist}`).toBe(true);
          expect(tripCover(left, LIMIT, p + 5, { hold: true }, level).ok, `${left} uses, Unbreaking ${level}, ${dist}`).toBe(false);
          expect(tripCover(left, LIMIT, dist, {}, level).ok).toBe(false);
        }
        expect(parts.size).toBeLessThanOrEqual(1);
      }
    // (a bare elytra: 100 uses fly 742 blocks of a long trip, 150 uses 1 714, a new one 7 249)
    expect(tripPart(100, LIMIT, 3000)).toBe(742);
    expect(tripPart(150, LIMIT, 3000)).toBe(1714);
    expect(tripPart(432, LIMIT, 100000)).toBe(7249);
  });

  it('none where the elytra covers the whole trip (it is flown), where the uses are unknown, or where the part is under flyMin (not worth a flight)', () => {
    expect(tripPart(432, LIMIT, 3000)).toBeUndefined();
    expect(tripPart(200, LIMIT, 1000)).toBeUndefined();
    expect(tripPart(undefined, LIMIT, 3000)).toBeUndefined();
    expect(tripPart(60, LIMIT, 3000, 0, FLY_MIN + 1)).toBeUndefined(); // 30 over the limit: under 200 blocks
    expect(tripPart(LIMIT, LIMIT, 3000)).toBeUndefined();
    expect(tripPart(LIMIT - 5, LIMIT, 3000)).toBeUndefined();
  });

  it('no hop loop: after a worn landing (the elytra at the limit for any height up to 1 000 over the ground, the count up to 2 behind bare and 8 with Unbreaking, at the limit of its level), no part of flyMin or more is offered', () => {
    for (const level of [0, 1, 2, 3])
      for (const over of [20, 70, 150, 300, 600, 1000])
        for (const behind of level ? [0, 2, 4, 8] : [0, 1, 2]) {
          const left = wornLimitAt(LIMIT, over, undefined, 0, useShare(level)) + behind;
          expect(tripPart(left, LIMIT, 5000, level, FLY_MIN + 1), `Unbreaking ${level}, ${over} over, ${left} uses`).toBeUndefined();
        }
  });

  it('the one line says the split: the blocks flown, the blocks walked, and the uses that set it', () => {
    expect(tripPartLine(1714, 3000, 'rc2', 150, 30)).toBe('flying 1714 of the 3000 blocks to rc2 and walking the rest (1286 blocks; the elytra has 150 uses left, 30 kept for the landing: enough for about 1714)');
    expect(tripPartLine(1714, 3000, 'rc2', 150, 30, 1)).toBe('flying 1714 of the 3000 blocks to rc2 and walking the rest (1286 blocks; the elytra (Unbreaking I) has 150 uses left, 30 kept for the landing: enough for about 1714)');
    // (the part's own need is what the elytra pays: the same rule as every flight)
    expect(tripUses(1714, { hold: true })).toBeLessThanOrEqual(150 - 30);
  });
});
