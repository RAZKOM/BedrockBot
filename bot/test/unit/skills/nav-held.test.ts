// docs/dev/pathfinding.md "A walk the server holds in place" (nav/held.ts) and docs/world-model.md "Blocks the server says are wrong"
// (world/repair.ts): closed loops (FakeConnection -> InputLoop <- BotSkills / Navigator on a GenWorld) where a fake
// server holds the body at one spot with corrections, as the Realm's server did over a fallen gravel the model never saw
// land (2026-12-03: 13 115 corrections, one goto 6 000 ticks, 400 more gotos from the same spot over 68 minutes).
import { describe, expect, it } from 'vitest';
import { BotSkills } from '../../../src/skills/index.ts';
import { HELD_CORRECTIONS, HELD_GOTOS, HELD_RETRY_TICKS } from '../../../src/skills/nav/held.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { GotoOptions, SkillResult } from '../../../src/skills/types.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { fakeWorld, harness, type FakeConnection } from './fakes.ts';
import { GenWorld } from './genworld.ts';

/** The top block of the ground (a body on it has its feet at S + 1). */
const S = -30;

function ground(): GenWorld {
  const w = new GenWorld({ x: -24, y: -64, z: -24 }, { x: 64, y: S + 13 - -64, z: 48 });
  w.fill({ x: -24, y: -64, z: -24 }, { x: 39, y: -64, z: 23 }, 'bedrock');
  w.fill({ x: -24, y: -63, z: -24 }, { x: 39, y: S - 1, z: 23 }, 'stone');
  w.fill({ x: -24, y: S, z: -24 }, { x: 39, y: S, z: 23 }, 'grass_block');
  return w;
}

const START: Vec3 = { x: 0.5, y: S + 1, z: 0.5 };
const GOAL: NavGoal = { type: 'block', p: { x: 20, y: S + 1, z: 0 } };

interface Server {
  /** the server puts the body back here every `every` ticks while it holds it. */
  holds: () => boolean;
  at: Vec3;
  every: number;
}

/** a correction as BDS sends it: the server's feet as eye position, on the ground. */
function correct(conn: FakeConnection, at: Vec3, tick: bigint): void {
  conn.receive('correct_player_move_prediction', { prediction_type: 'player', position: { x: at.x, y: at.y + 1.62, z: at.z }, delta: { x: 0, y: -0.0784, z: 0 }, rotation: { x: 0, y: 0 }, on_ground: true, tick });
}

function setup(gen: GenWorld, repair?: { ask(p: Vec3, why: string): boolean; onRepaired(fn: (r: { changed: number }) => void): () => void }) {
  const { conn, loop } = harness(START);
  const info: string[] = [];
  const world = { ...fakeWorld(gen), self: { health: 20, food: 20, healthKnown: true }, ...(repair ? { repair } : {}) };
  const logger = { debug() {}, info: (m: string) => info.push(m), warn: (m: string) => info.push(m), error() {} };
  const skills = new BotSkills({ loop, world, logger, mainMs: 2000 });
  conn.tick(5);
  let tick = 5n;
  const goto = async (server: Server, goal: NavGoal = GOAL, opts: GotoOptions = {}, maxTicks = 3000): Promise<{ result: SkillResult | undefined; ticks: number; corrections: number }> => {
    let result: SkillResult | undefined;
    const p = skills.goto(goal, opts).then((r) => (result = r));
    let t = 0;
    let corrections = 0;
    while (skills.nav.busy && t < maxTicks) {
      conn.tick();
      tick++;
      t++;
      if (server.holds() && t % server.every === 0) {
        correct(conn, server.at, tick);
        corrections++;
      }
      await Promise.resolve();
    }
    skills.cancel();
    await p;
    return { result, ticks: t, corrections };
  };
  return { conn, loop, skills, info, goto };
}

describe('a walk the server holds in place (nav/held.ts)', () => {
  it('in a goto: HELD_CORRECTIONS corrections in a row at one spot with no step forward end it `corrected`, not after its whole budget', async () => {
    const h = setup(ground());
    const r = await h.goto({ holds: () => true, at: START, every: 6 }, GOAL, { timeoutTicks: 2000 });
    expect(r.result).toEqual({ ok: false, reason: 'corrected', note: expect.stringMatching(new RegExp(`^the server held me at 0,${S + 1},0: ${HELD_CORRECTIONS} corrections in a row over \\d+ s with no step forward$`)) as string });
    // before: the goto re-planned after every correction until its budget without progress ran out (`timeout`, 2 000 ticks)
    expect(r.ticks).toBeLessThan(HELD_CORRECTIONS * 6 + 40);
    expect(h.info.some((l) => l.includes('giving up this walk'))).toBe(true);
  });

  it('a walk corrected along its way is not held: it arrives', async () => {
    const h = setup(ground());
    // the server agrees with the prediction but corrects every 6 ticks (its position is wherever the body is)
    const server: Server = { holds: () => true, at: { ...START }, every: 6 };
    let result: SkillResult | undefined;
    const p = h.skills.goto(GOAL).then((r) => (result = r));
    let t = 0;
    let tick = 5n;
    while (h.skills.nav.busy && t < 2000) {
      h.conn.tick();
      tick++;
      t++;
      if (t % server.every === 0) correct(h.conn, h.loop.state.pos, tick);
      await Promise.resolve();
    }
    await p;
    expect(result).toEqual({ ok: true });
  });

  it('across gotos: after HELD_GOTOS held gotos from one spot the next ends at once with the same reason and says why; a block changed near it, or the retry time, lets one try again', async () => {
    const gen = ground();
    const h = setup(gen);
    const held: Server = { holds: () => true, at: START, every: 6 };
    for (let i = 0; i < HELD_GOTOS; i++) {
      const r = await h.goto(held);
      expect(r.result, `${i}: ${h.info.slice(-30).join('\n')}`).toMatchObject({ ok: false, reason: 'corrected' });
      expect(r.ticks).toBeGreaterThan(HELD_CORRECTIONS * 6 - 10);
    }
    expect(h.skills.nav.heldSpots.current?.n).toBe(HELD_GOTOS);
    // the next goto from the spot (another goal too): at once, no plan
    const fast = await h.goto(held, { type: 'block', p: { x: -10, y: S + 1, z: 8 } });
    expect(fast.ticks).toBeLessThanOrEqual(2);
    expect(fast.result).toEqual({
      ok: false,
      reason: 'corrected',
      note: expect.stringMatching(new RegExp(`^every walk from 0,${S + 1},0 has failed the same way: ${HELD_GOTOS} in a row over \\d+ s \\(the server held me at 0,${S + 1},0: \\d+ corrections in a row over \\d+ s with no step forward\\); the next real try in \\d+ s, or at once when a block near me changes$`)) as string,
    });
    expect(h.skills.status().lastGoto?.heldRefused).toBe(true);
    expect(h.skills.status().lastGoto?.plans.length).toBe(0);
    // a caller's loop may send many: the first refusal is said, the next ones quietly
    const said = () => h.info.filter((l) => l.startsWith('goto: not walking')).length;
    expect(said()).toBe(1);
    for (let i = 0; i < 5; i++) expect((await h.goto(held)).ticks).toBeLessThanOrEqual(2);
    expect(said()).toBe(1);
    expect(h.info.filter((l) => /^goto \{.*\}: corrected after (1 tick|2 ticks)/.test(l))).toHaveLength(1);
    // a block placed near the spot: a real try again
    gen.set(2, S + 1, 3, 'stone');
    const again = await h.goto(held);
    expect(again.result).toMatchObject({ ok: false, reason: 'corrected' });
    expect(again.ticks).toBeGreaterThan(HELD_CORRECTIONS * 6 - 10);
    // two more held, then refused again; after HELD_RETRY_TICKS one real try
    await h.goto(held);
    await h.goto(held);
    expect((await h.goto(held)).ticks).toBeLessThanOrEqual(2);
    h.conn.tick(HELD_RETRY_TICKS);
    const late = await h.goto(held);
    expect(late.ticks).toBeGreaterThan(HELD_CORRECTIONS * 6 - 10);
    // the server lets go: the next real try arrives and the spot is forgotten
    h.conn.tick(HELD_RETRY_TICKS);
    const free = await h.goto({ holds: () => false, at: START, every: 6 });
    expect(free.result).toEqual({ ok: true });
    expect(h.skills.nav.heldSpots.current).toBeUndefined();
  });

  it('gotos that fail from a spot for another reason (a goal no way reaches) are never counted as held', async () => {
    const gen = ground();
    // a goal sealed in stone 12 blocks off
    gen.fill({ x: 10, y: S + 1, z: -2 }, { x: 14, y: S + 5, z: 2 }, 'bedrock');
    gen.set(12, S + 2, 0, 'air');
    const h = setup(gen);
    for (let i = 0; i < HELD_GOTOS + 1; i++) {
      const r = await h.goto({ holds: () => false, at: START, every: 6 }, { type: 'block', p: { x: 12, y: S + 2, z: 0 } });
      expect(r.result).toMatchObject({ ok: false, reason: 'unreachable' });
    }
    expect(h.skills.nav.heldSpots.current).toBeUndefined();
    expect(h.skills.status().lastGoto?.heldRefused).toBeUndefined();
  });
});

describe('a walk with no place to stand where the server holds the body asks for the blocks again (world/repair.ts)', () => {
  it('the model has the gravel in the body\'s cell and air under it (the Realm, 00:47): the walk asks once, plans on the answer and arrives', async () => {
    const gen = ground();
    // the server: the gravel fell into the dug cell under the body; the model kept it where it was
    gen.set(0, S, 0, 'air');
    gen.set(0, S + 1, 0, 'gravel');
    let fixed = false;
    const asked: string[] = [];
    const fns = new Set<(r: { changed: number }) => void>();
    const repair = {
      ask: (p: Vec3, why: string) => {
        asked.push(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)} ${why}`);
        // the server's answer: gravel at S, air in the body's cell
        gen.set(0, S, 0, 'gravel');
        gen.set(0, S + 1, 0, 'air');
        fixed = true;
        for (const fn of fns) fn({ changed: 2 });
        return true;
      },
      onRepaired: (fn: (r: { changed: number }) => void) => {
        fns.add(fn);
        return () => fns.delete(fn);
      },
    };
    const h = setup(gen, repair);
    // the server corrects until the model is right, and once more after it (the body put back onto the gravel)
    let after = 0;
    const r = await h.goto({ holds: () => !fixed || after++ < 6, at: START, every: 6 }, GOAL, { timeoutTicks: 2000 });
    expect(r.result, h.info.join('\n')).toEqual({ ok: true });
    // (the predicted body had fallen into the model's air: the box asked round it holds the server's spot too)
    expect(asked).toEqual([`0,${S},0 a walk found no place to stand at 0,${S},0`]);
    expect(h.skills.status().lastGoto?.failures).toBe(0);
    expect(h.info.some((l) => l.includes('asked the server for the blocks round me again'))).toBe(true);
  });

  it('without the ask (a world model with no repair): the walk is held there and ends `corrected` (before: planned again after every correction until its budget ran out)', async () => {
    const gen = ground();
    gen.set(0, S, 0, 'air');
    gen.set(0, S + 1, 0, 'gravel');
    const h = setup(gen);
    const r = await h.goto({ holds: () => true, at: START, every: 6 }, GOAL, { timeoutTicks: 2000 });
    expect(r.result, h.info.join('\n')).toMatchObject({ ok: false, reason: 'corrected' });
    expect(r.ticks).toBeLessThan(HELD_CORRECTIONS * 6 + 40);
    expect(h.info.some((l) => l.includes('failure 1/3 (no standable node'))).toBe(true);
  });
});
