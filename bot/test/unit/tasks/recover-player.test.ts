// `!recover` (tasks/recover-player.ts, decision 0165 addendum, docs/dev/death.md "Fetching"): the check and its
// refusals, the drops the bot saw fall within the radius, the end line for each case and its JobResult, the job's
// steps over a fake host (room, the trip, the pick-up radius, the hand-back to the player or a chest, a stop, the
// portal), the op way's ticking area removed on every path, and the command's refusals on the afk task.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SaidLine } from '../../../src/chat/chat.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { waypointStoreOf } from '../../../src/chat/commands-nav.ts';
import { requiredRole } from '../../../src/chat/roles.ts';
import type { Vec3 } from '../../../src/connection/types.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import type { CommandResult } from '../../../src/skills/test/command.ts';
import type { SkillResult } from '../../../src/skills/types.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import {
  DropWatch,
  FetchAnchor,
  LAVA_LAKE_SHARE,
  lavaShare,
  lossOfWords,
  noDeathLine,
  RECOVER_AREA,
  RECOVER_RADIUS,
  RECOVER_ROOM_UNSEEN,
  RECOVER_SEARCH,
  recoverCheck,
  recoverColumnLine,
  recoverControlOf,
  recoverEndWords,
  recoverKeptLine,
  RecoverJob,
  recoverResult,
  teleportDrops,
  type RecoverHost,
  type RecoverSummary,
  type RecoverTarget,
  type TeleportResult,
} from '../../../src/tasks/recover-player.ts';
import { afkChat } from '../chat/afk-chat.ts';

const steve: RecoverTarget = { name: 'Steve', spot: { x: 120, y: 64, z: -30 }, dim: 0, loss: 'none', words: 'fell', seen: 7 };
const at = (x: number, z: number, y = 64): Vec3 => ({ x, y, z });

describe('the check before anything moves', () => {
  it('one line: where, how far, how, what is likely lost, what it saw fall; nothing that promises time', () => {
    const c = recoverCheck({ target: steve, bot: { dim: 0, pos: at(0, 0) } });
    expect(c).toEqual({ go: true, distance: 124, line: "fetching Steve's things: 120 64 -30 in the overworld, 124 blocks away (fell). I saw 7 stacks fall." });
    const lava = recoverCheck({ target: { ...steve, loss: 'lava', words: 'lava', seen: undefined }, bot: { dim: 0, pos: at(110, -30) }, lava: 0.2 });
    expect(lava.go && lava.line).toBe("fetching Steve's things: 120 64 -30 in the overworld, 10 blocks away (lava). Lava burns what falls in it: only what landed beside it may be left.");
    const nether = recoverCheck({ target: { ...steve, dim: 1 }, bot: { dim: 0, pos: at(0, 0) } });
    expect(nether.go && nether.line).toContain('in the Nether, through the portal (fell)');
    const op = recoverCheck({ target: steve, bot: { dim: 0, pos: at(0, 0) }, teleport: true });
    expect(op.go && op.line).toContain("I am an operator, so I bring them here with the game's commands.");
    for (const r of [c, lava, nether, op]) expect(r.go && r.line).not.toMatch(/minute|vanish|despawn|5 min/);
  });

  it.each([
    ['the void (the cause)', { loss: 'void' as const }, { dim: 0, pos: at(0, 0) }, undefined, "Steve's things fell out of the world: the void destroys everything that falls in, so nothing is left to fetch"],
    ['the void (under the world)', { spot: at(5, 5, -70) }, { dim: 0, pos: at(0, 0) }, undefined, 'fell out of the world'],
    ['the End', { dim: 2 }, { dim: 0, pos: at(0, 0) }, undefined, "Steve's things are in the End: most of it is the void and I do not go there, so I cannot fetch them"],
    ['the bot in the End', {}, { dim: 2, pos: at(0, 0) }, undefined, "I am in the End and cannot get to Steve's things from here"],
    ['a lava lake', { loss: 'lava' as const }, { dim: 0, pos: at(0, 0) }, LAVA_LAKE_SHARE, "Steve's things fell in a lava lake at 120 64 -30: what fell in burned, and I do not walk into lava for the rest"],
  ])('refused: %s', (_n, over, bot, lava, why) => {
    const c = recoverCheck({ target: { ...steve, ...over }, bot, ...(lava !== undefined ? { lava } : {}) });
    expect(c.go).toBe(false);
    if (!c.go) expect(c.why).toContain(why);
  });

  it('the loss from the waypoint\'s note, and the lava round the spot', () => {
    expect(['fell out of the world', 'lava', 'burned', 'cactus', 'killed by a husk', undefined].map(lossOfWords)).toEqual(['void', 'lava', 'fire', 'cactus', 'none', 'none']);
    const pool = (p: Vec3) => ({ name: Math.abs(p.x - 120) <= 1 && Math.abs(p.z + 30) <= 1 ? 'lava' : 'stone' });
    const lake = () => ({ name: 'lava' });
    expect(lavaShare(pool, steve.spot)).toBeCloseTo(18 / 98);
    expect(lavaShare(lake, steve.spot)).toBe(1);
    expect(lavaShare(() => undefined, steve.spot)).toBeUndefined();
  });
});

describe('the end line and the result (decision 0150)', () => {
  const s = (o: Partial<RecoverSummary>): RecoverSummary => ({ name: 'Steve', loss: 'none', got: 0, ...o });
  it.each<[string, Partial<RecoverSummary>, string, string]>([
    ['all back, handed', { seen: 7, there: 7, got: 7, back: { to: 'player', stacks: 7 } }, '7 of 7 stacks back; handed to Steve', 'done'],
    ['lava: what was thrown clear', { loss: 'lava', seen: 7, there: 3, got: 3, back: { to: 'player', stacks: 3 } }, '3 of 7 stacks back (4 burned in the lava); handed to Steve', 'partial'],
    ['someone took some', { seen: 7, there: 5, got: 5, back: { to: 'player', stacks: 5 } }, '5 of 7 stacks back (2 were gone before I came: someone near it took them, or they vanished); handed to Steve', 'partial'],
    ['nothing there', { seen: 7, there: 0, got: 0 }, 'nothing left there: someone near it took them, or they vanished', 'failed'],
    ['nothing there after lava', { loss: 'lava', there: 0, got: 0 }, 'nothing left there: the lava burned it all, or someone near it took them', 'failed'],
    ['unseen, into a chest', { there: 5, got: 5, back: { to: 'chest', stacks: 5, chests: ['chest 3 -60 -2'], why: 'Steve is not online' } }, '5 of 5 stacks back; put in chest 3 -60 -2 at home: Steve is not online', 'done'],
    ['more lying there than fell', { seen: 7, there: 9, got: 0, leftWhy: 'I could not reach them' }, '0 of 7 stacks back (7 left there: I could not reach them)', 'failed'],
    ['inventory full', { seen: 7, there: 7, got: 4, leftWhy: 'my inventory was full', back: { to: 'player', stacks: 4 } }, '4 of 7 stacks back (3 left there: my inventory was full); handed to Steve', 'partial'],
    ['the walk failed', { seen: 7, got: 0, ended: 'I could not get there: no way there was found: pick a nearer place, or open a way' }, 'I could not get there: no way there was found: pick a nearer place, or open a way', 'failed'],
    ['stopped carrying some', { seen: 7, there: 7, got: 7, ended: 'stopped', back: { to: 'carried', why: '!recover Steve hands them over' } }, '7 of 7 stacks back; stopped; I carry them: !recover Steve hands them over', 'partial'],
    ['a chest took some', { there: 4, got: 4, back: { to: 'chest', stacks: 3, chests: ['chest 1 2 3', 'barrel 4 5 6'], why: 'Steve is not online', left: 1, leftWhy: 'no chest at home has a free slot' } }, '4 of 4 stacks back; put in chest 1 2 3, barrel 4 5 6 at home: Steve is not online; 1 stack stay with me (no chest at home has a free slot)', 'partial'],
  ])('%s', (_n, o, words, state) => {
    expect(recoverEndWords(s(o))).toBe(words);
    const r = recoverResult(s(o));
    expect(r.state).toBe(state);
    expect(r.why).toContain("Steve's things: ");
    expect(r.got).toBe(o.got);
  });
});

describe('the drops the bot saw fall (DropWatch)', () => {
  function watch(bot: { dim: number; pos: Vec3 | undefined }) {
    const fns = new Map<string, ((p: Record<string, unknown>) => void)[]>();
    let t = 10_000;
    const w = new DropWatch({ source: { on: (n, fn) => (fns.set(n, [...(fns.get(n) ?? []), fn]), () => undefined) }, selfName: () => 'Bot', bot: () => bot, now: () => t });
    const emit = (n: string, p: Record<string, unknown>) => fns.get(n)?.forEach((f) => f(p));
    return { w, emit, tick: (ms: number) => (t += ms), now: () => t };
  }
  const died = { type: 'translation', message: 'death.fell.accident.generic', parameters: ['Steve'] };
  const item = (id: number, x: number, z: number) => ({ runtime_entity_id: BigInt(id), position: { x, y: 65.25, z } });

  it('the item actors of the next 3 s within the radius of the spot; a stack farther off is not counted', () => {
    const b = watch({ dim: 0, pos: at(110, -30) });
    b.emit('text', died);
    b.tick(224);
    for (let i = 0; i < 7; i++) b.emit('add_item_entity', item(100 + i, 120.5 + i * 0.9, -29.5));
    b.emit('add_item_entity', item(200, 120.5 + RECOVER_RADIUS + 2, -29.5)); // a drop of something else, farther off
    b.tick(5000);
    b.emit('add_item_entity', item(300, 121, -29)); // too late: not this death's
    expect(b.w.seen('Steve', steve.spot, 0, b.now() - 5224)).toBe(7);
  });

  it('undefined when the bot was too far to see, or in another dimension; 0 when it saw nothing fall', () => {
    const far = watch({ dim: 0, pos: at(1000, 1000) });
    far.emit('text', died);
    expect(far.w.seen('Steve', steve.spot, 0)).toBeUndefined();
    const other = watch({ dim: 1, pos: at(120, -30) });
    other.emit('text', died);
    expect(other.w.seen('Steve', steve.spot, 0)).toBeUndefined();
    const near = watch({ dim: 0, pos: at(118, -30) });
    near.emit('text', died);
    expect(near.w.seen('Steve', steve.spot, 0)).toBe(0);
    expect(near.w.seen('Alex', steve.spot, 0)).toBeUndefined();
  });
});

describe('the op way: the ticking area is removed on every path (teleportDrops)', () => {
  const ok = (command: string, messageId = 'ok', params: string[] = []): CommandResult => ({ command, ok: true, successCount: 1, messageId, params, ms: 50 });
  const no = (command: string, messageId = 'commands.generic.noTargetMatch'): CommandResult => ({ command, ok: false, successCount: 0, messageId, params: [], ms: 50 });
  function runner(answer: (c: string, n: number) => CommandResult | Promise<CommandResult>) {
    const sent: string[] = [];
    const run = async (c: string) => {
      sent.push(c);
      return answer(c, sent.filter((x) => x === c).length);
    };
    let t = 0;
    return { sent, run, opts: (cancelled = () => false) => ({ cancelled, sleep: (ms: number) => {
        t += ms;
        return Promise.resolve();
      }, now: () => t }) };
  }
  const sel = `@e[type=item,x=120.5,y=64,z=-29.5,r=${RECOVER_RADIUS}]`;

  it('loaded, found, teleported, removed: the commands in order, never /clear or /kill, only its own area', async () => {
    const r = runner((c, n) => (c.startsWith('testfor') ? (n < 2 ? no(c) : ok(c, 'commands.testfor.success', ['Iron Chestplate, Cobblestone, Bread'])) : c.startsWith('tp') ? ok(c, 'commands.tp.success', ['Iron Chestplate, Cobblestone, Bread', 'Bot']) : c === `tickingarea remove ${RECOVER_AREA}` && n === 1 ? no(c, 'commands.tickingarea-remove.failure') : ok(c)));
    const res = await teleportDrops(r.run, steve.spot, r.opts());
    expect(res).toEqual<TeleportResult>({ ok: true, found: 3, moved: true, removed: true });
    expect(r.sent).toEqual([`tickingarea remove ${RECOVER_AREA}`, `tickingarea add circle 120 64 -30 1 ${RECOVER_AREA}`, `testfor ${sel}`, `testfor ${sel}`, `tp ${sel} @s`, `tickingarea remove ${RECOVER_AREA}`]);
    expect(r.sent.join(' ')).not.toMatch(/clear|kill/);
  });

  it('nothing there, a refused area, a refused /tp, a stop while it loads, an error: removed each time it was added', async () => {
    const empty = runner((c) => (c.startsWith('testfor') ? no(c) : ok(c)));
    expect(await teleportDrops(empty.run, steve.spot, empty.opts())).toMatchObject({ ok: true, found: 0, moved: false, removed: true });
    expect(empty.sent.at(-1)).toBe(`tickingarea remove ${RECOVER_AREA}`);

    const refused = runner((c) => (c.startsWith('tickingarea add') ? no(c, 'commands.tickingarea-add.failure') : ok(c)));
    const rr = await teleportDrops(refused.run, steve.spot, refused.opts());
    expect(rr).toMatchObject({ ok: false, removed: true, why: 'the server refused the ticking area (commands.tickingarea-add.failure)' });
    expect(refused.sent.filter((c) => c.startsWith('tickingarea remove'))).toHaveLength(1); // the stale one only

    const tpNo = runner((c) => (c.startsWith('tp') ? no(c, 'commands.generic.permission.selector') : c.startsWith('testfor') ? ok(c, 'x', ['Bread']) : ok(c)));
    expect(await teleportDrops(tpNo.run, steve.spot, tpNo.opts())).toMatchObject({ ok: false, moved: false, removed: true });
    expect(tpNo.sent.at(-1)).toBe(`tickingarea remove ${RECOVER_AREA}`);

    let stop = false;
    const stopped = runner((c) => {
      if (c.startsWith('testfor')) stop = true;
      return c.startsWith('testfor') ? no(c) : ok(c);
    });
    expect(await teleportDrops(stopped.run, steve.spot, stopped.opts(() => stop))).toMatchObject({ ok: false, why: 'stopped', removed: true });
    expect(stopped.sent.at(-1)).toBe(`tickingarea remove ${RECOVER_AREA}`);
    expect(stopped.sent.some((c) => c.startsWith('tp '))).toBe(false);

    const boom = runner((c) => {
      if (c.startsWith('tp')) throw new Error('connection lost');
      return c.startsWith('testfor') ? ok(c, 'x', ['Bread']) : ok(c);
    });
    await expect(teleportDrops(boom.run, steve.spot, boom.opts())).rejects.toThrow('connection lost');
    expect(boom.sent.at(-1)).toBe(`tickingarea remove ${RECOVER_AREA}`);
  });
});

// ---- the job over a fake host -----------------------------------------------------------------------------------------

interface Fake {
  host: RecoverHost;
  calls: string[];
  /** Stacks held for the player now. */
  held: { stacks: number };
  items: string[];
  pm: ProcessManager;
}

function fake(o: Partial<{ free: number; items: string[]; afterCollect: string[]; walk: SkillResult; player: boolean; come: SkillResult; home: SkillResult | undefined; park: { chests: string[]; stacks: number; left: number; why?: string }; dim: number; teleport: TeleportResult & { got: number }; blocked: string; collectReason: string; walkWait: Promise<void> }> = {}): Fake {
  const calls: string[] = [];
  const held = { stacks: 0 };
  const f: Fake = { calls, held, items: [...(o.items ?? [])], pm: new ProcessManager({}), host: undefined as unknown as RecoverHost };
  let dim = o.dim ?? 0;
  let capturing = false;
  f.host = {
    botDim: () => dim,
    botPos: () => at(120, -30),
    freeSlots: () => o.free ?? 30,
    makeRoom: async (need) => {
      await Promise.resolve();
      calls.push(`room ${need}`);
      return undefined;
    },
    teleportBlocked: () => Promise.resolve(o.blocked),
    teleport: async () => {
      await Promise.resolve();
      calls.push('teleport');
      if (capturing) held.stacks += o.teleport?.got ?? 0;
      return o.teleport ?? { ok: false, found: 0, moved: false, removed: true, got: 0 };
    },
    portal: async (d) => {
      await Promise.resolve();
      calls.push(`portal ${d}`);
      dim = d;
      return { ok: true };
    },
    walk: async (spot) => {
      calls.push(`walk ${spot.x} ${spot.y} ${spot.z}`);
      await o.walkWait;
      return o.walk ?? { ok: true };
    },
    itemsAt: (_p, r) => {
      calls.push(`items r=${r}`);
      return [...f.items];
    },
    collect: async (spot, r) => {
      await Promise.resolve();
      calls.push(`collect ${spot.x} ${spot.y} ${spot.z} r=${r}`);
      const left = o.afterCollect ?? [];
      if (capturing) held.stacks += f.items.filter((i) => !left.includes(i)).length;
      f.items = [...left];
      return { reason: o.collectReason ?? 'done' };
    },
    playerAt: () => (o.player === false ? undefined : at(0, 0)),
    come: async (n) => {
      await Promise.resolve();
      calls.push(`come ${n}`);
      return o.come ?? { ok: true };
    },
    handOver: async (n) => {
      await Promise.resolve();
      calls.push(`hand ${n}`);
      const s = held.stacks;
      held.stacks = 0;
      return { stacks: s, worn: [] };
    },
    goHome: async () => {
      await Promise.resolve();
      calls.push('home');
      return 'home' in o ? o.home : { ok: true };
    },
    park: async (n) => {
      await Promise.resolve();
      calls.push(`park ${n}`);
      const p = o.park ?? { chests: ['chest 3 -60 -2'], stacks: held.stacks, left: 0 };
      held.stacks = p.left;
      return p;
    },
    marks: {
      capture: () => void (capturing = true),
      endCapture: () => void (capturing = false),
      held: () => ({ stacks: held.stacks, items: held.stacks * 10 }),
      release: () => undefined,
      slots: () => new Set(Array.from({ length: held.stacks }, (_, i) => i)),
    },
    wait: () => Promise.resolve(),
  };
  return f;
}

const seven = ['1', '2', '3', '4', '5', '6', '7'];

describe('the job (RecoverJob over a fake host)', () => {
  it('room first, the walk, every item within the radius of the spot, the hand-back to the player: done', async () => {
    const f = fake({ free: 3, items: seven });
    const j = new RecoverJob({ target: steve, host: f.host, processes: f.pm });
    expect(f.pm.userProcesses()).toEqual([j.anchor]);
    const r = await j.run();
    expect(RECOVER_SEARCH).toBeGreaterThanOrEqual(8); // everything within 8 of the spot, and a margin for a spot a block off
    expect(f.calls).toEqual(['room 4', 'walk 120 64 -30', `items r=${RECOVER_SEARCH}`, `collect 120 64 -30 r=${RECOVER_SEARCH}`, `items r=${RECOVER_SEARCH + 2}`, 'come Steve', 'hand Steve']);
    expect(r.line).toBe("Steve's things: 7 of 7 stacks back; handed to Steve");
    expect(await j.anchor.outcome).toMatchObject({ state: 'done', got: 7, wanted: 7 });
    expect(j.anchor.done).toBe(true);
  });

  it('room for RECOVER_ROOM_UNSEEN stacks when it did not see them fall', async () => {
    const f = fake({ free: 2, items: ['1'] });
    await new RecoverJob({ target: { ...steve, seen: undefined }, host: f.host, processes: f.pm }).run();
    expect(f.calls[0]).toBe(`room ${RECOVER_ROOM_UNSEEN - 2}`);
  });

  it('lava: what was thrown clear comes back, the rest burned: partly done', async () => {
    const f = fake({ items: ['1', '2', '3'] });
    const j = new RecoverJob({ target: { ...steve, loss: 'lava', words: 'lava' }, host: f.host, processes: f.pm });
    expect((await j.run()).line).toBe("Steve's things: 3 of 7 stacks back (4 burned in the lava); handed to Steve");
    expect((await j.anchor.outcome).state).toBe('partial');
  });

  it('nothing lies there when it arrives: it says so (after looking again), and hands back nothing: failed', async () => {
    const f = fake({ items: [] });
    const j = new RecoverJob({ target: steve, host: f.host, processes: f.pm });
    expect((await j.run()).line).toBe("Steve's things: nothing left there: someone near it took them, or they vanished");
    expect(f.calls.filter((c) => c.startsWith('items'))).toHaveLength(2);
    expect(f.calls.some((c) => c.startsWith('collect') || c.startsWith('come') || c.startsWith('home'))).toBe(false);
    expect((await j.anchor.outcome).state).toBe('failed');
  });

  it('the player is not online: home, into a chest, saying which', async () => {
    const f = fake({ items: seven, player: false });
    const r = await new RecoverJob({ target: steve, host: f.host, processes: f.pm }).run();
    expect(f.calls.slice(-2)).toEqual(['home', 'park Steve']);
    expect(r.line).toBe("Steve's things: 7 of 7 stacks back; put in chest 3 -60 -2 at home: Steve is not online");
  });

  it('the player cannot be reached: into a chest; no home: it keeps them and says how to get them', async () => {
    const f = fake({ items: seven, come: { ok: false, reason: 'unreachable' } });
    expect((await new RecoverJob({ target: steve, host: f.host, processes: f.pm }).run()).line).toContain('at home: I could not get to Steve (no way there was found');
    const g = fake({ items: seven, player: false, home: undefined });
    const r = await new RecoverJob({ target: steve, host: g.host, processes: g.pm }).run();
    expect(r.line).toBe("Steve's things: 7 of 7 stacks back; I carry them: Steve is not online and I have no home to store them: !recover Steve hands them over");
    expect(recoverResult(r.summary).state).toBe('partial');
  });

  it('the walk fails far from the spot: failed, nothing picked up', async () => {
    const f = fake({ items: seven, walk: { ok: false, reason: 'unreachable' } });
    f.host.botPos = () => at(0, 0);
    const j = new RecoverJob({ target: steve, host: f.host, processes: f.pm });
    expect((await j.run()).line).toBe("Steve's things: I could not get there: no way there was found: pick a nearer place, or open a way");
    expect((await j.anchor.outcome).state).toBe('failed');
  });

  it('!stop mid-trip: the anchor is stopped by the owner, the job ends at once with what it carries: cancelled', async () => {
    let go!: () => void;
    const walkWait = new Promise<void>((r) => (go = r));
    const f = fake({ items: seven, walkWait, walk: { ok: false, reason: 'interrupted' } });
    const j = new RecoverJob({ target: steve, host: f.host, processes: f.pm });
    const done = j.run();
    await Promise.resolve();
    f.pm.stop(j.anchor, 'stopped');
    go();
    const r = await done;
    expect(r.line).toBe("Steve's things: stopped");
    expect(f.calls.some((c) => c.startsWith('collect'))).toBe(false);
    expect(await j.anchor.outcome).toMatchObject({ state: 'cancelled', by: 'owner' });
  });

  it('the Nether: through the portal there and back; the anchor is put back when the change of dimension drops it', async () => {
    const f = fake({ items: ['1', '2'] });
    const j = new RecoverJob({ target: { ...steve, dim: 1, seen: undefined }, host: f.host, processes: f.pm });
    const first = j.anchor;
    const portal = f.host.portal.bind(f.host);
    f.host.portal = async (d) => {
      f.pm.stop(j.anchor, 'dropped'); // what the portal wiring does to every user process but the trip
      return portal(d);
    };
    const r = await j.run();
    expect(f.calls.filter((c) => c.startsWith('portal'))).toEqual(['portal 1', 'portal 0']);
    expect(j.anchor).not.toBe(first);
    expect(r.line).toBe("Steve's things: 2 of 2 stacks back; handed to Steve");
    expect((await j.anchor.outcome).state).toBe('done');
    expect(await first.outcome).toMatchObject({ state: 'cancelled', by: 'newer command' }); // the queue skips this one
  });

  it('the op way: no trip; refused or blocked, it goes there instead and says why', async () => {
    const f = fake({ teleport: { ok: true, found: 5, moved: true, removed: true, got: 5 } });
    const r = await new RecoverJob({ target: { ...steve, seen: 5 }, host: f.host, processes: f.pm, teleport: true }).run();
    expect(f.calls).toEqual(['teleport', 'come Steve', 'hand Steve']);
    expect(r.line).toBe("Steve's things: 5 of 5 stacks back; handed to Steve");
    const g = fake({ items: ['1'], teleport: { ok: false, why: 'the server refused the ticking area (x)', found: 0, moved: false, removed: true, got: 0 } });
    const r2 = await new RecoverJob({ target: { ...steve, seen: 1 }, host: g.host, processes: g.pm, teleport: true }).run();
    expect(g.calls.slice(0, 2)).toEqual(['teleport', 'walk 120 64 -30']);
    expect(r2.line).toContain('the teleport did not work (the server refused the ticking area (x)), so I went there');
    const h = fake({ items: ['1'], blocked: 'I am not an operator here' });
    const r3 = await new RecoverJob({ target: { ...steve, seen: 1 }, host: h.host, processes: h.pm, teleport: true }).run();
    expect(h.calls).not.toContain('teleport');
    expect(r3.line).toContain('no teleport: I am not an operator here');
  });

  it('a stack the player did not take comes back to the bot: handed over again; one that keeps coming back is said', async () => {
    const f = fake({ items: seven });
    let hands = 0;
    f.host.handOver = async () => {
      await Promise.resolve();
      f.calls.push('hand Steve');
      hands++;
      f.held.stacks = hands === 1 ? 1 : 0; // the first time 1 of 7 lands back at the bot's feet
      return { stacks: hands === 1 ? 7 : 1, worn: [] };
    };
    const r = await new RecoverJob({ target: steve, host: f.host, processes: f.pm }).run();
    expect(f.calls.slice(-3)).toEqual(['hand Steve', 'come Steve', 'hand Steve']);
    expect(r.line).toBe("Steve's things: 7 of 7 stacks back; handed to Steve");
    const g = fake({ items: seven });
    g.host.handOver = async () => {
      await Promise.resolve();
      g.held.stacks = 1;
      return { stacks: 1, worn: [] };
    };
    const r2 = await new RecoverJob({ target: steve, host: g.host, processes: g.pm }).run();
    expect(r2.line).toBe("Steve's things: 7 of 7 stacks back; handed to Steve; 1 stack came back to me: !recover Steve hands them over");
    expect(recoverResult(r2.summary).state).toBe('partial');
  });

  it('a hand-back only: the things carried from an earlier fetch go to the player, nothing is fetched', async () => {
    const f = fake();
    f.held.stacks = 3;
    const r = await new RecoverJob({ target: steve, host: f.host, processes: f.pm, handOnly: true }).run();
    expect(f.calls).toEqual(['come Steve', 'hand Steve']);
    expect(r.line).toBe("Steve's things: 3 of 3 stacks back; handed to Steve");
  });

  it('the anchor stands back while a step runs and holds the bot between steps', () => {
    const f = fake();
    const j = new RecoverJob({ target: steve, host: f.host, processes: f.pm });
    expect(j.anchor).toBeInstanceOf(FetchAnchor);
    expect(j.anchor.wants()).toBe(true);
    j.stepping = true;
    expect(j.anchor.wants()).toBe(false);
    expect(j.anchor.status().line).toBe("fetching Steve's things: starting");
  });
});

// ---- the command on the afk task --------------------------------------------------------------------------------------

describe('!recover on the afk task: the refusals', () => {
  let dir: string;
  const env = process.env.BEDROCKBOT_QUEUE_DIR;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'recover-'));
    process.env.BEDROCKBOT_QUEUE_DIR = dir;
  });
  afterAll(() => {
    if (env === undefined) delete process.env.BEDROCKBOT_QUEUE_DIR;
    else process.env.BEDROCKBOT_QUEUE_DIR = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const line = (type: ChatLine['type'], source: string, body: string): ChatLine => ({ type, source, message: type === 'announcement' ? `[${source}] ${body}` : body, body, xuid: '', truth: false });

  function bot() {
    const settings = new RuntimeSettings();
    const b = afkChat(settings, { 'no-config': true });
    settings.set('members', 'Alex');
    const said: SaidLine[] = [];
    b.chat.onSaid((l) => said.push(l));
    const send = (l: ChatLine): string[] => {
      const n = said.length;
      b.chat.handle(l, true);
      return said.slice(n).map((x) => x.text);
    };
    return { ...b, send, store: waypointStoreOf(b.task)! };
  }

  it('a member\'s command; off by default, with how to turn it on', () => {
    expect(requiredRole('recover')).toBe('member');
    const b = bot();
    try {
      expect(b.settings.get('recover')).toBe(false);
      expect(b.settings.get('recoverTeleport')).toBe(false);
      expect(b.send(line('chat', 'Alex', '!recover'))[0]).toBe('recover is off: !set recover on turns it on (an owner\'s setting); then !recover sends me to where you died to fetch your things');
    } finally {
      b.task.stop();
    }
  });

  it('a member only for their own things, an owner for anyone\'s; no death known; the void and the End', () => {
    const b = bot();
    try {
      b.settings.set('recover', true);
      expect(b.send(line('chat', 'Alex', '!recover Steve'))[0]).toBe('recover: a member may send me only for their own things (!recover); an owner may send me for anyone\'s');
      expect(b.send(line('chat', 'Alex', '!recover'))[0]).toBe(noDeathLine('Alex'));
      expect(b.send(line('announcement', 'Server', '!recover'))[0]).toBe('usage: !recover [player] | stop | status');
      b.store.set('steve_death', { x: 10, y: -70, z: 5 }, { auto: true, note: 'fell out of the world', at: new Date().toISOString() });
      expect(b.send(line('announcement', 'Server', '!recover Steve'))[0]).toBe("Steve's things fell out of the world: the void destroys everything that falls in, so nothing is left to fetch");
      b.store.set('end_alex_death', { x: 10, y: 60, z: 5 }, { auto: true, note: 'killed by an enderman', at: new Date().toISOString() });
      expect(b.send(line('chat', 'Alex', '!recover'))[0]).toBe("Alex's things are in the End: most of it is the void and I do not go there, so I cannot fetch them");
      expect(b.send(line('chat', 'Alex', '!recover status'))[0]).toBe('recover: idle');
    } finally {
      b.task.stop();
    }
  });

  it('a death known by its column only (a fall far away, ground not seen): says so and how to fix it', () => {
    const b = bot();
    try {
      b.settings.set('recover', true);
      b.store.set('alex_death', { x: 3000, y: null, z: 2000 }, { auto: true, note: 'fell', at: new Date().toISOString() });
      expect(b.send(line('chat', 'Alex', '!recover'))[0]).toBe(recoverColumnLine('Alex', { x: 3000, z: 2000 }, 'alex_death'));
      expect(recoverControlOf(b.task)!.job()).toBeUndefined();
    } finally {
      b.task.stop();
    }
  });

  it('the refusal lines: kept things, a column only', () => {
    expect(recoverKeptLine('Steve', true)).toBe('you kept your things when you died (the world keeps inventories), so there is nothing to fetch');
    expect(recoverKeptLine('Steve', false)).toBe('Steve kept their things when they died (the world keeps inventories), so there is nothing to fetch');
    expect(recoverColumnLine('Steve', { x: 3000.5, z: -20.2 }, 'steve_death')).toBe('I know only the column where Steve died (x 3000, z -21), not how high the ground is there: !goto steve_death takes me there, then !recover Steve fetches');
  });
});
