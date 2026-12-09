// Track K12 (decision 0110 addendum): where the points the bot picks up go, said in plain words.
import { describe, expect, it } from 'vitest';
import { ledgerLine, MendLedger, shortPiece, xpTotal, type LedgerState, type LedgerTick } from '../../../src/tasks/mend-ledger.ts';

const me = { x: 0, y: 64, z: 0 };

/** A ledger driven tick by tick: `t` sets what the next tick sees. */
function drive() {
  const l = new MendLedger();
  let now = 1_000_000;
  let xp = 0;
  let pieces: { name: string; left: number }[] = [];
  let orbs: { id: bigint; pos: { x: number; y: number; z: number } }[] = [];
  let state: LedgerState = 'idle';
  const tick = (n = 1): void => {
    for (let i = 0; i < n; i++) {
      now += 50;
      const t: LedgerTick = { now, xp, pieces, orbs, me, state: () => state };
      l.tick(t);
    }
  };
  return {
    l,
    tick,
    now: () => now,
    set(o: { xp?: number; pieces?: { name: string; left: number }[]; orbs?: { id: bigint; pos: { x: number; y: number; z: number } }[]; state?: LedgerState }) {
      if (o.xp !== undefined) xp = o.xp;
      if (o.pieces) pieces = o.pieces;
      if (o.orbs) orbs = o.orbs;
      if (o.state) state = o.state;
    },
    /** an orb picked up at the body (removed there) */
    pick(id: bigint) {
      orbs = orbs.filter((o) => o.id !== id);
      l.orbGone(id, { x: me.x + 0.5, y: me.y + 0.5, z: me.z }, me, now);
    },
  };
}

describe('the mend ledger (Track K12)', () => {
  it('the bar table: level 0 to 1 is 7 points, level 30 is 1395', () => {
    expect(xpTotal(1, 0)).toBe(7);
    expect(xpTotal(30, 0)).toBe(1395);
    expect(shortPiece('netherite_helmet')).toBe('helmet');
    expect(shortPiece('elytra')).toBe('elytra');
  });

  it('a rise after an orb went at the body is counted where it went and with what the bot was doing', () => {
    const d = drive();
    d.set({ pieces: [{ name: 'elytra', left: 132 }, { name: 'netherite_helmet', left: 200 }], orbs: [{ id: 1n, pos: { x: 3, y: 64, z: 0 } }, { id: 2n, pos: { x: 4, y: 64, z: 0 } }, { id: 3n, pos: { x: 5, y: 64, z: 0 } }] });
    d.tick(2);
    const from = d.now();
    // the elytra in the hand: 3 points to it
    d.set({ state: 'held' });
    d.pick(1n);
    d.set({ pieces: [{ name: 'elytra', left: 138 }, { name: 'netherite_helmet', left: 200 }] });
    d.tick();
    // a fight: 2 points to the helmet worn, then 5 to the bar
    d.set({ state: 'fight' });
    d.pick(2n);
    d.set({ pieces: [{ name: 'elytra', left: 138 }, { name: 'netherite_helmet', left: 204 }] });
    d.tick();
    d.pick(3n);
    d.set({ xp: 5 });
    d.tick(3);
    const s = d.l.summary(from);
    expect(s.uses.get('elytra')).toBe(6);
    expect(s.uses.get('helmet')).toBe(4);
    expect(s.bar).toBe(5);
    expect(s.barBy.fight).toBe(5);
    expect(s.picked).toBe(3);
    expect(ledgerLine(s)).toBe('elytra +6 uses, helmet +4 uses; 5 points to the experience bar (5 in fights)');
  });

  it('no orb at the body: a rise is no mend (a piece out of a chest, a renewal at the anvil, an /xp)', () => {
    const d = drive();
    d.set({ pieces: [{ name: 'elytra', left: 100 }] });
    d.tick(20);
    const from = d.now();
    d.set({ pieces: [{ name: 'elytra', left: 300 }], xp: 50 });
    d.tick(20);
    expect(ledgerLine(d.l.summary(from))).toBeUndefined();
  });

  it('a rise the server sent a tick before the orb\'s removal (a furnace take) is the orb\'s; one 9 ticks before is not', () => {
    const d = drive();
    d.set({ pieces: [{ name: 'elytra', left: 132 }, { name: 'iron_chestplate', left: 140 }], orbs: [{ id: 1n, pos: { x: 1, y: 64, z: 0 } }, { id: 2n, pos: { x: 1, y: 64, z: 0 } }] });
    d.tick(2);
    const from = d.now();
    d.set({ state: 'held', pieces: [{ name: 'elytra', left: 138 }, { name: 'iron_chestplate', left: 140 }] });
    d.tick();
    d.pick(1n);
    d.tick();
    expect(ledgerLine(d.l.summary(from))).toBe('elytra +6 uses');
    d.tick(12);
    d.set({ pieces: [{ name: 'elytra', left: 138 }, { name: 'iron_chestplate', left: 146 }] });
    d.tick(10);
    d.pick(2n);
    d.tick();
    expect(ledgerLine(d.l.summary(from))).toBe('elytra +6 uses');
  });

  it('a second piece of a kind (a spare elytra taken out) is a new baseline, not a gain', () => {
    const d = drive();
    d.set({ pieces: [{ name: 'elytra', left: 100 }], orbs: [{ id: 1n, pos: { x: 3, y: 64, z: 0 } }] });
    d.tick(2);
    const from = d.now();
    d.pick(1n);
    d.set({ pieces: [{ name: 'elytra', left: 100 }, { name: 'elytra', left: 400 }] });
    d.tick();
    expect(d.l.summary(from).uses.size).toBe(0);
  });

  it('orbs left lying and orbs gone away from the bot are said with their points at the picked orbs\' rate', () => {
    const d = drive();
    const from = d.now();
    d.set({ pieces: [{ name: 'elytra', left: 100 }], orbs: [{ id: 1n, pos: { x: 1, y: 64, z: 0 } }, { id: 2n, pos: { x: 12, y: 64, z: 0 } }, { id: 3n, pos: { x: 14, y: 64, z: 0 } }, { id: 4n, pos: { x: 15, y: 64, z: 0 } }] });
    d.tick(2);
    d.pick(1n);
    d.set({ pieces: [{ name: 'elytra', left: 104 }], state: 'held' });
    d.tick();
    // orb 4 despawns 15 off
    d.set({ orbs: [{ id: 2n, pos: { x: 12, y: 64, z: 0 } }, { id: 3n, pos: { x: 14, y: 64, z: 0 } }] });
    d.l.orbGone(4n, { x: 15, y: 64, z: 0 }, me, d.now());
    d.tick();
    const s = d.l.summary(from);
    expect(s.lying).toBe(2);
    expect(s.gone).toBe(1);
    expect(ledgerLine(s)).toBe('elytra +4 uses; orbs 2 left lying, 1 gone before they were picked up (about 6 points)');
  });

  it('a summary keeps only what came after its start', () => {
    const d = drive();
    d.set({ pieces: [{ name: 'elytra', left: 100 }], orbs: [{ id: 1n, pos: { x: 1, y: 64, z: 0 } }] });
    d.tick(2);
    d.pick(1n);
    d.set({ pieces: [{ name: 'elytra', left: 110 }] });
    d.tick();
    const later = d.now() + 1;
    d.tick(5);
    expect(ledgerLine(d.l.summary(later))).toBeUndefined();
  });
});
