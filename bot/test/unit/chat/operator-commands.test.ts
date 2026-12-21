// Operator mode in the chat (decision 0157, chat/commands-operator.ts) on a fake world and a fake server that runs
// /fill, /clone and /structure on it: the preview first and nothing sent, `yes` runs it (the save for !undo, then the
// parts), !undo puts it back, a large box in parts, the refusals (a player, not op'd, the server's own), the queue's
// rule (only with `yes`), the panel's preview, and that nothing but /fill, /clone and /structure is ever sent.
import { describe, expect, it } from 'vitest';
import { Chat } from '../../../src/chat/chat.ts';
import { instantAsk, OPERATOR_ALERT, registerOperatorCommands, type InstantCells, type OperatorOptions, type OperatorPorts } from '../../../src/chat/commands-operator.ts';
import type { TagLike } from '../../../src/core/levels.ts';
import { instantBuildWord, instantStoppedWord } from '../../../src/chat/commands-build.ts';
import { isInstantBuild, requiredRole } from '../../../src/chat/roles.ts';
import type { BuildBlock } from '../../../src/skills/build/types.ts';
import { buildDirs, loadStructure } from '../../../src/skills/build/formats/index.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { SkillResult } from '../../../src/skills/types.ts';
import type { ChatLine } from '../../../src/core/text.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import { silentLogger } from '../../../src/log.ts';
import { OperatorBook, type Answer } from '../../../src/skills/operator/operator.ts';
import { fmtBlockPos, NEEDS_WALKING, parseBlockArgs, type CommandDeps } from '../../../src/tasks/process/deps.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { JobResult } from '../../../src/tasks/process/result.ts';
import { queueRefusal } from '../../../src/tasks/queue.ts';
import type { World } from '../../../src/world/index.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { setup as connSetup } from '../connection-fakes.ts';

const consoleLine = (body: string): ChatLine => ({
  type: 'announcement',
  source: 'Server',
  message: `[Server] ${body}`,
  body,
  xuid: '',
  truth: false,
});
const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const KNOWN = new Set(['stone', 'dirt', 'air', 'oak_planks', 'glass', 'cobblestone', 'red_concrete', 'black_concrete']);
const k = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** A world (stone below y 60, dirt at 60, air above, loaded within 100 of 0 0) and a server that changes it. */
function rig(
  o: {
    op?: 'op' | 'not_op';
    refuse?: (cmd: string) => string | undefined;
    /** A command the fake server never answers (the runner waiting for room or for its timeout). */
    hang?: (cmd: string) => boolean;
    /** Where the server takes commands (default: the loaded world, within 100 of 0 0). */
    reach?: (x: number, z: number) => boolean;
    /** Track B33: an instant build's cells by its words (`!build ... instant`). */
    instant?: (args: readonly string[]) => InstantCells | string;
    /** Track B33: a command the fake server answers as done but does not carry out (a cell read back wrong). */
    skip?: (cmd: string) => boolean;
    /** Track B36: the server takes commands only this near the bot (x and z), and the bot walks where it is sent. */
    near?: number;
    /** Track B37: options of the operator commands' own (the wait for a player in the way). */
    operator?: Partial<OperatorOptions>;
    /** Track CB1: the setting buildInstantInFlight. */
    inFlight?: number;
    /** Track CB1: the fake server answers this many turns of the event loop late (commands in flight show). */
    slow?: number;
    /** Track RF13: the fake server answers a command only once this promise resolves (a command in flight at a stop). */
    delay?: (cmd: string) => Promise<void> | undefined;
    /** Track RF13: the runner waits this long (ms) for room in the minute before the command (told by onWait). */
    rateWait?: (cmd: string) => number | undefined;
  } = {},
) {
  const { conn } = connSetup();
  const chat = new Chat(conn, { log: silentLogger });
  const said: string[] = [];
  const say = chat.say.bind(chat);
  chat.say = (m, tag) => {
    said.push(m);
    return say(m, tag);
  };
  const cells = new Map<string, string>();
  const nameAt = (x: number, y: number, z: number) => cells.get(k(x, y, z)) ?? (y < 60 ? 'stone' : y === 60 ? 'dirt' : 'air');
  const entities = new Map<bigint, unknown>();
  const world = {
    blockAt: (p: Vec3) => (Math.abs(p.x) > 100 || Math.abs(p.z) > 100 ? undefined : { name: nameAt(p.x, p.y, p.z), stateId: 1, states: {}, boxes: [] }),
    entities,
    self: { yaw: 0 },
    registry: {
      stateIdOf: (n: string) => (KNOWN.has(n.replace(/^minecraft:/, '')) ? 1 : undefined),
    },
  } as unknown as World;
  const structures = new Map<string, { size: Vec3; cells: string[] }>();
  const sent: string[] = [];
  const each = (a: Vec3, b: Vec3, fn: (x: number, y: number, z: number, i: number) => void) => {
    let i = 0;
    for (let y = a.y; y <= b.y; y++) for (let z = a.z; z <= b.z; z++) for (let x = a.x; x <= b.x; x++) fn(x, y, z, i++);
  };
  const v = (w: string[], i: number): Vec3 => ({
    x: Number(w[i]),
    y: Number(w[i + 1]),
    z: Number(w[i + 2]),
  });
  const live = { now: 0, most: 0, overlapped: 0 };
  const ports: OperatorPorts = {
    runner: {
      run: async (cmd, ro) => {
        live.most = Math.max(live.most, ++live.now);
        if (ro?.overlap) live.overlapped++;
        try {
          if (o.slow) await settle(o.slow);
          const held = o.delay?.(cmd);
          if (held) await held;
          const wait = o.rateWait?.(cmd);
          if (wait !== undefined) ro?.onWait?.(wait);
          return await answer(cmd);
        } finally {
          live.now--;
        }
      },
    },
    ops: {
      ensure: () =>
        Promise.resolve(
          o.op === 'not_op'
            ? {
                state: 'not_op' as const,
                line: "the test harness needs cheats on and the bot op'd: the server gives me member rights (permission member, commands normal, cheats on)",
              }
            : { state: 'op' as const, line: 'op: yes' },
        ),
    },
  };
  // (the fake server: what each command does to the world, in the order they are answered)
  function answer(cmd: string): Promise<Answer & { ms: number }> | (Answer & { ms: number }) {
    sent.push(cmd);
    if (o.hang?.(cmd)) return new Promise(() => undefined);
    const no = o.refuse?.(cmd);
    if (no)
      return {
        ok: false,
        successCount: 0,
        messageId: no,
        params: [],
        ms: 2,
      };
    const w = cmd.split(' ');
    let n = 0;
    if (w[0] === '/testforblock') {
      const q = v(w, 1);
      const nearBot = o.near === undefined || (Math.abs(q.x - pos.x) <= o.near && Math.abs(q.z - pos.z) <= o.near);
      if (!nearBot || !(o.reach ?? ((x: number, z: number) => Math.abs(x) <= 100 && Math.abs(z) <= 100))(q.x, q.z)) return { ok: false, successCount: 0, messageId: 'commands.generic.outOfWorld', params: [], ms: 2 };
      return nameAt(q.x, q.y, q.z) === w[4] ? { ok: true, successCount: 1, messageId: 'commands.testforblock.success', params: [], ms: 2 } : { ok: false, successCount: 0, messageId: 'commands.testforblock.failed.tile', params: [], ms: 2 };
    }
    if (w[0] === '/setblock') {
      // (Track B33: the game's answer for a block already so)
      const q = v(w, 1);
      if (nameAt(q.x, q.y, q.z) === w[4]) return { ok: false, successCount: 0, messageId: 'commands.setblock.noChange', params: [], ms: 2 };
      if (!o.skip?.(cmd)) cells.set(k(q.x, q.y, q.z), w[4]!);
      return { ok: true, successCount: 1, messageId: 'commands.setblock.success', params: [], ms: 2 };
    }
    if (w[0] === '/fill') {
      const a = v(w, 1);
      const b = v(w, 4);
      const hollow = w.slice(8).includes('hollow');
      if (!o.skip?.(cmd))
        each(a, b, (x, y, z) => {
          const inside = hollow && x > a.x && x < b.x && y > a.y && y < b.y && z > a.z && z < b.z;
          const to = inside ? 'air' : w[7]!;
          if (nameAt(x, y, z) !== to) n++;
          cells.set(k(x, y, z), to);
        });
      return {
        ok: true,
        successCount: 1,
        messageId: 'commands.fill.success',
        params: [String(n)],
        ms: 3,
      };
    }
    if (w[0] === '/clone') {
      const a = v(w, 1);
      const d = v(w, 7);
      const copy: [string, string][] = [];
      each(a, v(w, 4), (x, y, z) => copy.push([k(d.x + x - a.x, d.y + y - a.y, d.z + z - a.z), nameAt(x, y, z)]));
      for (const [key, name] of copy) cells.set(key, name);
      return {
        ok: true,
        successCount: 1,
        messageId: 'commands.clone.success',
        params: [String(copy.length)],
        ms: 3,
      };
    }
    if (w[1] === 'save') {
      const a = v(w, 3);
      const b = v(w, 6);
      const got: string[] = [];
      each(a, b, (x, y, z) => got.push(nameAt(x, y, z)));
      structures.set(w[2]!, {
        size: { x: b.x - a.x + 1, y: b.y - a.y + 1, z: b.z - a.z + 1 },
        cells: got,
      });
      return {
        ok: true,
        successCount: 1,
        messageId: 'commands.structure.save.success',
        params: [w[2]!],
        ms: 4,
      };
    }
    if (w[1] === 'load') {
      const s = structures.get(w[2]!);
      if (!s)
        return {
          ok: false,
          successCount: 0,
          messageId: 'commands.structure.load.notFound',
          params: [w[2]!],
          ms: 2,
        };
      const a = v(w, 3);
      each(
        a,
        {
          x: a.x + s.size.x - 1,
          y: a.y + s.size.y - 1,
          z: a.z + s.size.z - 1,
        },
        (x, y, z, i) => cells.set(k(x, y, z), s.cells[i]!),
      );
      return {
        ok: true,
        successCount: 1,
        messageId: 'commands.structure.load.success',
        params: [w[2]!],
        ms: 4,
      };
    }
    if (w[1] === 'delete') {
      const had = structures.delete(w[2]!);
      return had
        ? {
            ok: true,
            successCount: 1,
            messageId: 'commands.structure.delete.success',
            params: [w[2]!],
            ms: 2,
          }
        : {
            ok: false,
            successCount: 0,
            messageId: 'commands.structure.delete.notFound',
            params: [w[2]!],
            ms: 2,
          };
    }
    return {
      ok: false,
      successCount: 0,
      messageId: 'commands.generic.unknown',
      params: [],
      ms: 1,
    };
  }
  const processes = new ProcessManager();
  const walks: Vec3[] = [];
  // off every box of the cases, and within 4 chunks of them (beyond that the server is asked first: the reach case)
  let pos: Vec3 = { x: -20.5, y: 61, z: -20.5 };
  const d = {
    chat,
    task: {},
    conn,
    metrics: new Metrics(),
    mobility: undefined,
    skills: undefined,
    world,
    processes,
    settings: (() => {
      const st = new RuntimeSettings();
      if (o.inFlight) st.set('buildInstantInFlight', o.inFlight);
      return st;
    })(),
    pve: undefined,
    log: silentLogger,
    isOwner: () => true,
    selfName: () => 'UnitBot',
    position: () => pos,
    parseBlock: parseBlockArgs,
    fmtBlock: fmtBlockPos,
    needsWalking: (c: string) => `${c} ${NEEDS_WALKING}`,
  } as unknown as CommandDeps;
  const book = new OperatorBook(undefined);
  const walk = (goal: NavGoal): Promise<SkillResult> => {
    const g = goal.type === 'any' ? goal.goals[0] : goal;
    if (g?.type === 'xz') pos = { x: g.x + 0.5, y: 61, z: g.z + 0.5 };
    walks.push(pos);
    return Promise.resolve({ ok: true });
  };
  const control = registerOperatorCommands(d, { book, control: () => ports, readBackMs: 0, walk, ...(o.instant ? { instantCells: o.instant } : {}), ...o.operator })!;
  const outcomes: JobResult[] = [];
  const send = async (text: string): Promise<string[]> => {
    const n = said.length;
    const before = processes.userProcesses().length;
    chat.handle(consoleLine(text), true);
    const p = processes.userProcesses().at(-1) as { outcome?: Promise<JobResult> } | undefined;
    if (processes.userProcesses().length > before && p?.outcome) void p.outcome.then((r) => outcomes.push(r));
    await settle();
    return said.slice(n);
  };
  return {
    chat,
    said,
    sent,
    cells,
    nameAt,
    structures,
    book,
    control,
    processes,
    entities,
    outcomes,
    send,
    walks,
    moveTo: (p: Vec3) => (pos = p),
    live,
  };
}

describe('Track RF13 (W1): a job that waits for the command rate says so once', () => {
  it('!undo whose loads wait 36 s for room in the minute: `undo: waiting 36 s for the command rate`, once; a short wait is not said', async () => {
    let slow = false;
    const r = rig({ rateWait: (c) => (slow && c.startsWith('/structure load ') ? 36_600 : c.startsWith('/fill') ? 900 : undefined) });
    await r.send('!fill 2 59 2 4 61 4 oak_planks');
    const ran = await r.send('!fill yes');
    expect(ran.join(' ')).not.toMatch(/waiting/); // (under RATE_WAIT_SAY_MS)
    slow = true;
    await r.send('!undo');
    await r.send('!undo yes');
    for (let i = 0; i < 100 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(r.said.filter((m) => m.includes('for the command rate'))).toEqual(['undo: waiting 37 s for the command rate']);
    expect(r.said.at(-1)).toMatch(/^undo: put back /);
  });
});

describe('!fill, !empty and !undo: the preview first, yes runs it, undo puts it back', () => {
  it('!fill: the preview, nothing sent; !fill yes: what is there saved, then the fill; the end line; !undo puts it back', async () => {
    const r = rig();
    expect(await r.send('!fill 2 59 2 4 61 4 oak_planks')).toEqual([
      'fill: 3 x 3 x 3 (27 blocks) at 2 59 2 to 4 61 4: 9 air, 9 dirt, 9 stone -> oak_planks',
      'fill: !fill yes runs it (one command, after saving what is there for !undo); !fill no drops it',
    ]);
    expect(r.sent).toEqual([]);
    const ran = await r.send('!fill yes');
    expect(ran[0]).toBe('fill: running fill 3 x 3 x 3 at 2 59 2 to 4 61 4 with oak_planks');
    expect(r.sent).toEqual(['/structure save bbundo_1 2 59 2 4 61 4 false disk true', '/fill 2 59 2 4 61 4 oak_planks']);
    expect(ran[1]).toMatch(/^fill: done: 27 blocks in \d+\.\d s \(1 command; saving for !undo took \d+\.\d s\); !undo puts it back$/);
    expect(r.outcomes[0]).toMatchObject({ state: 'done', got: 1, wanted: 1 });
    expect(r.nameAt(3, 60, 3)).toBe('oak_planks');
    expect(r.book.undos()).toHaveLength(1);
    expect(await r.send('!undo list')).toEqual(['undo: 1 kept, newest first: next: fill 3 x 3 x 3 at 2 59 2 to 4 61 4 with oak_planks (just now)']);
    expect(await r.send('!undo')).toEqual([
      'undo: puts back what fill 3 x 3 x 3 at 2 59 2 to 4 61 4 with oak_planks changed just now: 2 59 2 to 4 61 4 (27 blocks, now 27 oak_planks)',
      'undo: !undo yes runs it (1 command); !undo no drops it',
    ]);
    const back = await r.send('!undo yes');
    expect(r.sent.slice(2)).toEqual(['/structure load bbundo_1 2 59 2 0_degrees none false true', '/structure delete bbundo_1']);
    expect(back.at(-1)).toMatch(/^undo: put back 27 blocks of fill 3 x 3 x 3 at 2 59 2 to 4 61 4 with oak_planks in \d+\.\d s$/);
    expect([r.nameAt(3, 59, 3), r.nameAt(3, 60, 3), r.nameAt(3, 61, 3)]).toEqual(['stone', 'dirt', 'air']);
    expect(r.book.undos()).toHaveLength(0);
    expect(r.structures.size).toBe(0);
    expect(await r.send('!undo')).toEqual(['undo: nothing to undo (the last 10 changes of !fill, !empty, !clone and !structure load are kept)']);
    expect(r.sent.every((c) => /^\/(fill|clone|structure) /.test(c))).toBe(true);
  });

  it("the end line comes when the blocks are back, not after the saves' deletes (they wait for room in the runner)", async () => {
    const r = rig({ hang: (c) => c.startsWith('/structure delete') });
    await r.send('!fill 2 60 2 4 60 4 glass yes');
    const back = await r.send('!undo yes');
    expect(back.at(-1)).toMatch(/^undo: put back 9 blocks of fill /);
    expect(r.outcomes.at(-1)).toMatchObject({ state: 'done' });
    expect(r.sent.at(-1)).toBe('/structure delete bbundo_1'); // sent, still unanswered
    expect(r.book.undos()).toHaveLength(0);
    // the job has ended: the next one is not refused as busy (in the game its commands queue behind the deletes)
    expect((await r.send('!fill 2 60 2 4 60 4 stone yes')).at(-1)).toMatch(/^fill: done: 9 blocks/);
  });

  it('!empty with a trailing yes runs at once; a box over 32 768 blocks goes in parts, each saved first, air top first', async () => {
    const r = rig();
    const lines = await r.send('!empty 0 30 0 99 59 99 yes'); // 100 x 30 x 100 = 300 000: over the limit of one go
    expect(lines).toEqual(['empty: cannot run it: 300000 blocks is more than one go takes (262144): do it in smaller boxes']);
    const ok = await r.send('!empty 0 40 0 99 59 99 yes'); // 200 000: 4 tiles of 50 x 50, 2 layers of 10
    expect(ok[0]).toBe('empty: 100 x 20 x 100 (200000 blocks) at 0 40 0 to 99 59 99: 200000 stone -> air');
    expect(r.sent.filter((c) => c.startsWith('/structure save'))).toHaveLength(8);
    const fills = r.sent.filter((c) => c.startsWith('/fill'));
    expect(fills).toHaveLength(8);
    expect(fills[0]).toBe('/fill 0 50 0 49 59 49 air'); // the top layer first
    expect(r.sent.filter((c) => !c.startsWith('/testforblock')).indexOf(fills[0]!)).toBe(8); // after every save
    // the far corners asked first (3 beyond 4 chunks of the bot), before any save
    expect(r.sent.slice(0, 3)).toEqual(['/testforblock 99 40 99 air', '/testforblock 0 40 99 air', '/testforblock 99 40 0 air']);
    expect(ok.at(-1)).toMatch(/^empty: done: 200000 blocks in \d+\.\d s \(8 commands; saving for !undo took/);
    expect(r.book.lastUndo()?.parts.map((p) => p.name)).toEqual(['bbundo_1_1', 'bbundo_1_2', 'bbundo_1_3', 'bbundo_1_4', 'bbundo_1_5', 'bbundo_1_6', 'bbundo_1_7', 'bbundo_1_8']);
    expect(r.nameAt(10, 45, 10)).toBe('air');
    await r.send('!undo yes');
    expect(r.nameAt(10, 45, 10)).toBe('stone');
    expect(r.sent.filter((c) => c.startsWith('/structure load'))).toHaveLength(8);
  });

  it('!fill no drops the preview; a yes with nothing waiting says so; a player in the box and the bot on it are refused', async () => {
    const r = rig();
    await r.send('!fill 2 59 2 4 61 4 glass');
    expect(await r.send('!fill no')).toEqual(['fill: dropped; nothing was changed']);
    expect(await r.send('!fill yes')).toEqual(['fill: cannot run it: nothing waits for a yes (a preview is kept 5 minutes): type the whole command again']);
    r.entities.set(1n, {
      type: 'minecraft:player',
      username: 'Alex',
      pos: { x: 3.5, y: 61 + 1.62, z: 3.5 },
    });
    expect(await r.send('!fill 2 59 2 4 61 4 glass')).toEqual(['fill: cannot run it: Alex is in or on the box (at 3 61 3): ask them to step off, then ask again']);
    r.entities.clear();
    r.moveTo({ x: 3.5, y: 62, z: 3.5 });
    expect(await r.send('!fill 2 59 2 4 61 4 glass yes')).toEqual(['fill: cannot run it: I am in or on the box (at 3 62 3): move me off it first (!goto), then ask again']);
    expect(await r.send('!fill 200 59 2 204 61 4 glass')).toEqual(['fill: cannot run it: the box is not loaded (200 59 2): !goto near it first, then ask again']);
    expect(await r.send('!fill 2 59 2 4 61 4 unobtanium')).toEqual(['fill: cannot run it: no block called "unobtanium" (a block id such as oak_planks, stone or glass)']);
    expect(r.sent).toEqual([]);
  });

  it("not op'd: failed with what to do, nothing sent; a refusal from the server: failed with its words, the save undone", async () => {
    const a = rig({ op: 'not_op' });
    const out = await a.send('!fill 2 59 2 4 61 4 glass yes');
    expect(out.at(-1)).toBe("fill: failed: the server gives me member rights: operator commands need cheats on and me op'd (/op <my name> in the server console); nothing was changed");
    expect(a.outcomes[0]).toMatchObject({ state: 'failed' });
    expect(a.sent).toEqual([]);
    const b = rig({
      refuse: (c) => (c.startsWith('/fill') ? 'commands.generic.permission.selector' : undefined),
    });
    const said = await b.send('!fill 2 59 2 4 61 4 glass yes');
    expect(said.at(-1)).toBe("fill: failed: the server refused part 1: I am not op'd: op me, then ask again (commands.generic.permission.selector); nothing was changed");
    expect(b.sent).toEqual(['/structure save bbundo_1 2 59 2 4 61 4 false disk true', '/fill 2 59 2 4 61 4 glass', '/structure delete bbundo_1']);
    expect(b.book.undos()).toHaveLength(0);
    expect(b.outcomes[0]).toMatchObject({ state: 'failed', got: 0, wanted: 1 });
  });

  it('the preview asks the reach too: a box past it is refused before `yes` is offered; a box near the bot asks nothing', async () => {
    // the Realm 2026-12-01: the preview offered `!fill yes` for a box the run then refused
    const r = rig({ reach: (x, z) => (Math.floor(x / 16) + 2) ** 2 + (Math.floor(z / 16) + 2) ** 2 <= 16 });
    const out = await r.send('!fill 0 60 0 40 60 4 glass');
    expect(out).toEqual(["fill: cannot run it: 40 0 is out of the server's reach from me (65 blocks): move me to the box's middle (!goto 20 61 2), then ask again; nothing was changed"]);
    expect(r.sent).toEqual(['/testforblock 40 60 0 air']);
    expect((await r.send('!fill yes')).at(-1)).toMatch(/nothing waits for a yes/);
    const near = await r.send('!fill 2 59 2 4 61 4 glass');
    expect(near.at(-1)).toMatch(/!fill yes/);
    expect(r.sent).toEqual(['/testforblock 40 60 0 air']); // within the reach every server has: nothing asked
  });

  it('a box past the server\'s reach: its far corner asked first, refused before any save with what to do; within the reach done', async () => {
    // the server takes commands within 4 chunks of the bot's chunk (the Realm's and BDS's default)
    const r = rig({ reach: (x, z) => (Math.floor(x / 16) + 2) ** 2 + (Math.floor(z / 16) + 2) ** 2 <= 16 });
    const out = await r.send('!fill 0 60 0 40 60 4 glass yes');
    expect(out.at(-1)).toBe("fill: cannot run it: 40 0 is out of the server's reach from me (65 blocks): move me to the box's middle (!goto 20 61 2), then ask again; nothing was changed");
    expect(r.sent).toEqual(['/testforblock 40 60 0 air']); // one corner a chunk
    expect(r.book.undos()).toHaveLength(0);
    expect(r.outcomes[0]).toMatchObject({ state: 'failed' });
    expect(r.nameAt(20, 60, 2)).toBe('dirt');
    // !structure save: the same, nothing saved
    const s = await r.send('!structure save hut 0 60 0 40 61 4');
    expect(s.at(-1)).toBe("structure: cannot run it: 40 0 is out of the server's reach from me (65 blocks): move me to the box's middle (!goto 20 61 2), then ask again; nothing was saved");
    expect(r.sent.filter((c) => c.startsWith('/structure'))).toEqual([]);
    // moved to the middle: the box is within 4 chunks, nothing asked, done
    r.moveTo({ x: 20.5, y: 61, z: 10.5 });
    const ok = await r.send('!fill 0 60 0 40 60 4 glass yes');
    expect(ok.at(-1)).toMatch(/^fill: done: 205 blocks/);
    expect(r.sent.slice(2)).toEqual(['/structure save bbundo_1 0 60 0 40 60 4 false disk true', '/fill 0 60 0 40 60 4 glass']);
  });

  it('a box a little past 4 chunks on a server that reaches farther: asked, then done', async () => {
    const r = rig({ reach: () => true });
    const ok = await r.send('!fill 0 60 0 70 60 4 glass yes');
    expect(ok.at(-1)).toMatch(/^fill: done: 355 blocks/);
    expect(r.sent.filter((c) => c.startsWith('/testforblock'))).toEqual(['/testforblock 70 60 0 air']);
  });

  it('a part refused after others: partly done, with what !undo does', async () => {
    let n = 0;
    const r = rig({
      refuse: (c) => (c.startsWith('/fill') && ++n === 3 ? 'commands.fill.outOfWorld' : undefined),
    });
    const said = await r.send('!fill 0 40 0 99 49 99 glass yes');
    expect(said.at(-1)).toBe("fill: 2 of 4 parts done, then the server refused part 3: out of the server's reach from me: move me to the box's middle, or split the box (commands.fill.outOfWorld); !undo puts back what changed");
    expect(r.outcomes[0]).toMatchObject({
      state: 'partial',
      got: 2,
      wanted: 4,
    });
    expect(r.book.undos()).toHaveLength(1);
  });
});

describe('!clone and !structure', () => {
  it('!clone: the preview, then the copy; !undo puts the place back', async () => {
    const r = rig();
    r.cells.set(k(0, 61, 0), 'glass');
    const pv = await r.send('!clone 0 60 0 1 61 1 to 10 60 0');
    expect(pv[0]).toBe("clone: 2 x 2 x 2 (8 blocks) at 0 60 0 to 1 61 1 onto 10 60 0 to 11 61 1: 1 air -> the copy's 1 glass; 7 the same already");
    await r.send('!clone yes');
    expect(r.sent).toEqual(['/structure save bbundo_1 10 60 0 11 61 1 false disk true', '/clone 0 60 0 1 61 1 10 60 0 replace normal']);
    expect(r.nameAt(10, 61, 0)).toBe('glass');
    await r.send('!undo yes');
    expect(r.nameAt(10, 61, 0)).toBe('air');
  });

  it('!structure save, list, load (previewed, with an undo), delete; a name not saved by the bot', async () => {
    const r = rig();
    r.cells.set(k(0, 61, 0), 'glass');
    expect(await r.send('!structure save hut 0 60 0 2 62 2')).toEqual([
      'structure: saving 3 x 3 x 3 (27 blocks) at 0 60 0 to 2 62 2 as hut',
      'structure: saved hut (3 x 3 x 3): !structure load hut <x y z> puts it down',
    ]);
    expect(r.sent).toEqual(['/structure save hut 0 60 0 2 62 2 false disk true']);
    expect(await r.send('!structure save hut 0 60 0 2 62 2')).toEqual(['structure: cannot run it: hut is saved already: !structure delete hut first, or pick another name']);
    expect(await r.send('!structure list')).toEqual(['structure: 1 saved: hut 3 x 3 x 3']);
    expect((await r.send('!structure load hut 20 60 0'))[0]).toBe('structure: load hut at 3 x 3 x 3 (27 blocks) at 20 60 0 to 22 62 2: 18 air, 9 dirt -> hut');
    await r.send('!structure yes');
    expect(r.sent.slice(1)).toEqual(['/structure save bbundo_1 20 60 0 22 62 2 false disk true', '/structure load hut 20 60 0 0_degrees none false true']);
    expect(r.nameAt(20, 61, 0)).toBe('glass');
    expect(await r.send('!structure load barn 20 60 0')).toEqual([
      'structure: cannot run it: I saved no structure called barn (!structure list); one saved another way: !run /structure load barn <x y z>',
    ]);
    expect(await r.send('!structure delete hut')).toEqual(['structure: deleted hut']);
    expect(await r.send('!structure list')).toEqual(['structure: none saved yet (!structure save <name> <box>)']);
    expect(await r.send('!structure save big 0 0 0 64 0 0')).toEqual(['structure: cannot run it: 65 x 1 x 1 is larger than a structure holds (64 x 384 x 64): save it in smaller boxes']);
  });
});

describe('the queue and the panel', () => {
  it('the queue holds an operator command only with its yes; a bare yes or no answers a preview', () => {
    const has = () => true;
    const box = ['1', '60', '1', '3', '62', '3'];
    expect(queueRefusal('fill', [...box, 'stone'], has)).toBe('it changes the world at once: see its preview first (type !fill ...), then queue it with yes at the end');
    expect(queueRefusal('fill', [...box, 'stone', 'yes'], has)).toBeUndefined();
    expect(queueRefusal('empty', ['yes'], has)).toBe('it answers a preview that waits: type it');
    expect(queueRefusal('clone', [...box, 'to', '9', '60', '1'], has)).toMatch(/^it changes the world at once/);
    expect(queueRefusal('undo', [], has)).toMatch(/^it changes the world at once/);
    expect(queueRefusal('undo', ['yes'], has)).toBeUndefined();
    expect(queueRefusal('undo', ['list'], has)).toBeUndefined();
    expect(queueRefusal('structure', ['load', 'hut', '1', '2', '3'], has)).toMatch(/^it changes the world at once/);
    expect(queueRefusal('structure', ['save', 'hut', ...box], has)).toBeUndefined();
    expect(queueRefusal('structure', ['no'], has)).toBe('it answers a preview that waits: type it');
  });

  it("the panel's preview: the same lines, Run now off when refused; nothing waits for a yes and nothing is sent", async () => {
    const r = rig();
    expect(r.control.preview('!fill 2 59 2 4 61 4 glass')).toEqual({
      ok: true,
      lines: ['fill: 3 x 3 x 3 (27 blocks) at 2 59 2 to 4 61 4: 9 air, 9 dirt, 9 stone -> glass', 'What is there is saved first: !undo puts it back.'],
    });
    expect(r.control.preview('!empty 0 40 0 99 49 99')?.lines.at(-1)).toBe('What is there is saved first: !undo puts it back. It goes in 4 parts of at most 32768 blocks.');
    expect(r.control.preview('!fill 2 59 2 4 61 4 nothing_real')).toEqual({
      ok: false,
      lines: ['fill: cannot run it: no block called "nothing_real" (a block id such as oak_planks, stone or glass)'],
    });
    expect(r.control.preview('!goto 1 2 3')).toBeUndefined();
    expect(await r.send('!fill yes')).toEqual(['fill: cannot run it: nothing waits for a yes (a preview is kept 5 minutes): type the whole command again']);
    expect(r.sent).toEqual([]);
  });

  it('one job at a time: a second one waits for the first or a !stop', async () => {
    const r = rig();
    // a job the bot holds (paused): it does not end, so the next one is refused while it lives
    r.processes.hold();
    await r.send('!fill 2 59 2 4 61 4 glass yes');
    expect(await r.send('!empty 2 59 2 4 61 4 yes')).toEqual(['empty: cannot run it now: fill 3 x 3 x 3 at 2 59 2 to 4 61 4 with glass: starting (waiting): wait for it to end, or !stop it']);
    r.processes.unhold();
    await settle();
    expect(r.outcomes.at(-1)).toMatchObject({ state: 'done' });
  });
});

describe('Track B33: !build ... instant: a build sent as the game\'s commands', () => {
  /** A hut at 10 61 10: walls of cobblestone 5 x 4 x 5 (a hollow box), a glass window, a planks floor; its dug cell. */
  const hut = (): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (let y = 61; y <= 64; y++)
      for (let x = 10; x <= 14; x++)
        for (let z = 10; z <= 14; z++) {
          const wall = x === 10 || x === 14 || z === 10 || z === 14 || y === 64;
          if (y === 61 && !wall) out.push({ pos: { x, y, z }, name: 'oak_planks' });
          else if (wall) out.push({ pos: { x, y, z }, name: x === 12 && y === 62 && z === 10 ? 'glass' : 'cobblestone' });
        }
    return out;
  };
  const cellsOf = (blocks: BuildBlock[], digs: { x: number; y: number; z: number }[] = []): InstantCells => ({ what: 'preset hut at 10 61 10', again: '!build preset hut 10 61 10', instant: '!build preset hut 10 61 10 instant', cells: { blocks, digs } });
  const console0 = { kind: 'console' as const };
  const ask = async (r: ReturnType<typeof rig>, words: string): Promise<string[]> => {
    const n = r.said.length;
    const got: string[] = [];
    const a = instantAsk(words.split(' '))!;
    r.control.build(a, console0, (m) => got.push(m));
    await settle(200);
    for (let i = 0; i < 200 && r.processes.userProcesses().length > 0; i++) await settle(20);
    return [...got, ...r.said.slice(n)];
  };

  it('the words: `instant` at the end, `instant yes` runs at once, a bare yes or no answers; the owner\'s, held by the queue only with yes', () => {
    expect(instantAsk(['preset', 'hut', 'instant'])).toEqual({ args: ['preset', 'hut'], yes: false });
    expect(instantAsk(['design', 'cabin', 'instant', 'yes'])).toEqual({ args: ['design', 'cabin'], yes: true });
    expect(instantAsk(['yes'])).toEqual({ confirm: 'yes' });
    expect(instantAsk(['preset', 'hut'])).toBeUndefined();
    expect([isInstantBuild(['preset', 'hut', 'instant']), isInstantBuild(['no']), isInstantBuild(['preset', 'hut'])]).toEqual([true, true, false]);
    expect(requiredRole('build', ['preset', 'hut', '1', '2', '3', 'instant'])).toBe('owner');
    expect(requiredRole('build', ['yes'])).toBe('owner');
    expect(requiredRole('build', ['preset', 'hut'])).toBe('member');
    const has = () => true;
    expect(queueRefusal('build', ['preset', 'hut', 'instant'], has)).toMatch(/^it changes the world at once/);
    expect(queueRefusal('build', ['yes'], has)).toBe('it answers a preview that waits: type it');
    expect(queueRefusal('build', ['preset', 'hut', 'instant', 'yes'], has)).toBeUndefined();
    expect(queueRefusal('build', ['preset', 'hut'], has)).toBeUndefined();
  });

  it('the preview first, nothing sent; `!build yes`: the box saved for !undo, then few commands; read back as planned; !undo puts it back', async () => {
    const r = rig({ instant: () => cellsOf(hut(), [{ x: 12, y: 60, z: 12 }]) });
    const preview = await ask(r, 'preset hut 10 61 10 instant');
    expect(r.sent).toEqual([]);
    expect(preview[0]).toMatch(/^build: preset hut at 10 61 10 instantly: 83 blocks to set in [2-6] commands, in 5 x 5 x 5 \(125 blocks\) at 10 60 10 to 14 64 14; it replaces 82 air, 1 dirt/);
    expect(preview.join(' ')).toMatch(/!build yes runs it/);
    // Track RF13 (W4): the time counts the read-back's 1.5 s wait (before: `about 1 s`, the build took 2 s and more)
    expect(preview.join(' ')).toMatch(/!build yes runs it \([2-6] commands after 1 save for !undo, about [23] s at 60 a minute\)/);
    const end = await ask(r, 'yes');
    expect(r.sent[0]).toMatch(/^\/structure save bbundo_1 10 60 10 14 64 14 /);
    const cmds = r.sent.filter((c) => /^\/(fill|setblock|clone) /.test(c));
    expect(cmds.length).toBeLessThanOrEqual(6);
    expect(end.at(-1)).toMatch(new RegExp(`^build: preset hut at 10 61 10: done: 83 blocks in ${cmds.length} commands?, [0-9.]+ s; saving for !undo took [0-9.]+ s; read back: every cell as planned; !undo puts it back$`));
    for (const b of hut()) expect([b.pos, r.nameAt(b.pos.x, b.pos.y, b.pos.z)]).toEqual([b.pos, b.name]);
    expect(r.nameAt(12, 60, 12)).toBe('air');
    expect(r.nameAt(12, 62, 12)).toBe('air'); // (inside the hollow walls)
    expect(r.book.undos()).toHaveLength(1);
    await r.send('!undo yes');
    for (const b of hut()) expect(r.nameAt(b.pos.x, b.pos.y, b.pos.z)).toBe(b.pos.y === 60 ? 'dirt' : 'air');
    expect(r.nameAt(12, 60, 12)).toBe('dirt');
    // never anything but the guard's commands
    expect(r.sent.every((c) => /^\/(fill|setblock|clone|structure|testforblock) /.test(c))).toBe(true);
  });

  it('Track MA1: the built-in razkom previews as an instant file build, nothing set', async () => {
    const dirs = buildDirs({ 'no-config': true });
    const r = rig({
      instant: (args) => {
        const p = parseSpec(args, { feet: { x: 0, y: 61, z: 0 }, load: (n) => loadStructure(n, dirs) });
        if (!p.ok) return p.error;
        const words = args.join(' ');
        return { what: p.spec.label, again: `!build ${words}`, instant: `!build ${words} instant`, cells: { blocks: p.spec.places, digs: [] } };
      },
    });
    const preview = await ask(r, 'file razkom -64 61 -64 instant');
    expect(r.sent.every((c) => c.startsWith('/testforblock '))).toBe(true); // (the reach is asked, Track RF16; nothing set)
    expect(preview[0]).toMatch(/^build: planning file razkom at -64 61 -64/);
    const line = preview.find((l) => l.includes(' instantly: ')) ?? '';
    expect(line).toMatch(/^build: file razkom at -64 61 -64 instantly: 16384 blocks to set in \d+ commands \(\d+ of them copies of what it built before\), in \d+ parts of whole columns, in 128 x 1 x 128 \(16384 blocks\) at -64 61 -64 to 63 61 63; it replaces 16384 air/);
    expect(preview.join(' ')).toMatch(/!build yes runs it/);
  });

  it('a cell the server did not set: the end line names it, with the survival build and a second instant pass', async () => {
    const r = rig({ instant: () => cellsOf(hut()), skip: (c) => c.includes(' glass') });
    const end = await ask(r, 'preset hut 10 61 10 instant yes');
    expect(end.at(-1)).toBe('build: preset hut at 10 61 10: built, but 1 of 82 cells are not as planned: !build preset hut 10 61 10 [instant] sets them again, !undo puts it all back (12 62 10 glass holds cobblestone)');
  });

  it('refused before anything is sent: a cell not loaded, not op\'d; a player in the box is no refusal (Track B37: the blocks where they stand wait)', async () => {
    const far = rig({ instant: () => cellsOf([{ pos: { x: 150, y: 61, z: 0 }, name: 'stone' }]) });
    expect((await ask(far, 'preset hut 10 61 10 instant')).join(' ')).toMatch(/^build: cannot run it: .*not loaded/);
    expect(far.sent).toEqual([]);
    const busy = rig({ instant: () => cellsOf(hut()) });
    busy.entities.set(5n, { type: 'minecraft:player', username: 'Alex', pos: { x: 12.5, y: 62 + 1.62, z: 12.5 } });
    const preview = (await ask(busy, 'preset hut 10 61 10 instant')).join(' ');
    expect(preview).not.toMatch(/cannot run it/);
    expect(preview).toMatch(/build: careful: Alex stands in it \(at 12 62 12\): the blocks where they stand wait until they step out/);
    expect(busy.sent).toEqual([]);
    const notOp = rig({ op: 'not_op', instant: () => cellsOf(hut()) });
    expect((await ask(notOp, 'preset hut 10 61 10 instant yes')).join(' ')).toMatch(/op'd/);
    expect(notOp.sent.filter((c) => !c.startsWith('/testforblock'))).toEqual([]);
  });
});

describe('Track B36: !build ... instant of a box over one part: in parts of whole columns, one job, one undo', () => {
  /** A wall 181 long (x -90 to 90), 4 high, 3 thick, at z 0: one part would be 181 across; with a dug cell at each end. */
  const wall = (): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (let y = 61; y <= 64; y++) for (let z = 0; z <= 2; z++) for (let x = -90; x <= 90; x++) out.push({ pos: { x, y, z }, name: (x + y) % 7 ? 'cobblestone' : 'glass' });
    return out;
  };
  const digs = [
    { x: -90, y: 60, z: 1 },
    { x: 90, y: 60, z: 1 },
  ];
  const cellsOf = (): InstantCells => ({ what: 'preset wall at -90 61 0', again: '!build preset wall -90 61 0', instant: '!build preset wall -90 61 0 instant', cells: { blocks: wall(), digs } });
  const console0 = { kind: 'console' as const };
  const collect = async (r: ReturnType<typeof rig>, start: (reply: (m: string) => void) => unknown): Promise<string[]> => {
    const n = r.said.length;
    const got: string[] = [];
    start((m) => got.push(m));
    await settle(200);
    for (let i = 0; i < 400 && r.processes.userProcesses().length > 0; i++) await settle(20);
    return [...got, ...r.said.slice(n)];
  };
  const ask = (r: ReturnType<typeof rig>, words: string) => collect(r, (reply) => r.control.build(instantAsk(words.split(' '))!, console0, reply));
  const built = (r: ReturnType<typeof rig>) => wall().every((b) => r.nameAt(b.pos.x, b.pos.y, b.pos.z) === b.name) && digs.every((c) => r.nameAt(c.x, c.y, c.z) === 'air');
  const asBefore = (r: ReturnType<typeof rig>) => wall().every((b) => r.nameAt(b.pos.x, b.pos.y, b.pos.z) === 'air') && digs.every((c) => r.nameAt(c.x, c.y, c.z) === 'dirt');

  it('the preview says the parts, the commands and the time at the rate (and at the fastest); yes builds every part, one undo entry; !undo takes it all back, last part first', async () => {
    const r = rig({ instant: cellsOf });
    const preview = await ask(r, 'preset wall -90 61 0 instant');
    // the preview changes nothing: only the reach questions (Track RF16), which change nothing either
    expect(r.sent.filter((c) => !c.startsWith('/testforblock '))).toEqual([]);
    expect(preview.join(' ')).toMatch(/build: preset wall at -90 61 0 instantly: 2 ?174 blocks to set/);
    expect(preview.join(' ')).toMatch(/in 6 parts of whole columns/);
    expect(preview.join(' ')).toMatch(/about \d+ (s|min) at 60 a minute/);
    const end = await ask(r, 'yes');
    expect(end.at(-1)).toMatch(/^build: preset wall at -90 61 0: done: 2 ?174 blocks in \d+ commands over 6 parts, [0-9.]+ s; saving for !undo took [0-9.]+ s; read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
    const saves = r.sent.filter((c) => c.startsWith('/structure save '));
    expect(saves.map((c) => c.split(' ')[2])).toEqual(['bbundo_1_1', 'bbundo_1_2', 'bbundo_1_3', 'bbundo_1_4', 'bbundo_1_5', 'bbundo_1_6']);
    // each part saved just before its own commands (a part's box is never written before it is saved)
    const firstWrite = r.sent.findIndex((c) => /^\/(fill|setblock|clone) /.test(c));
    expect(firstWrite).toBe(r.sent.indexOf(saves[0]!) + 1);
    expect(r.book.undos()).toHaveLength(1);
    expect(r.book.instantResume()).toBeUndefined();
    const n = r.sent.length;
    await r.send('!undo yes');
    const loads = r.sent.slice(n).filter((c) => c.startsWith('/structure load '));
    expect(loads.map((c) => c.split(' ')[2])).toEqual(['bbundo_1_6', 'bbundo_1_5', 'bbundo_1_4', 'bbundo_1_3', 'bbundo_1_2', 'bbundo_1_1']);
    expect(asBefore(r)).toBe(true);
    expect(r.sent.every((c) => /^\/(fill|setblock|clone|structure|testforblock) /.test(c))).toBe(true);
  });

  it('a stop half way: the parts done stay, the line says how many; !build resume goes on into the same undo entry; !undo takes the whole build back', async () => {
    let refuse = true;
    const r = rig({ instant: cellsOf, refuse: (c) => (refuse && /^\/(fill|setblock) (3\d|[4-9]\d) /.test(c) ? 'commands.generic.unknown' : undefined) });
    const end = await ask(r, 'preset wall -90 61 0 instant yes');
    // (Track RF13: and the parts done)
    expect(end.at(-1)).toMatch(/^build stopped: the server refused command \d+ \((\/fill|\/setblock)\) of part \d: .*\. \d+ of \d+ commands done \(\d+%\), \d of 6 parts done\. !build resume carries on, !undo puts back what changed$/);
    expect(built(r)).toBe(false);
    expect(r.nameAt(-90, 61, 0)).not.toBe('air'); // the first part's cells are in
    const rec = r.book.instantResume();
    expect(rec).toMatchObject({ args: ['preset', 'wall', '-90', '61', '0'], what: 'preset wall at -90 61 0', n: 1 });
    refuse = false;
    const again = await collect(r, (reply) => r.control.resume(console0, reply));
    expect(again.join(' ')).toMatch(/build: resuming preset wall at -90 61 0 instantly: \d+ blocks? left to set/);
    expect(again.at(-1)).toMatch(/: done: .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
    expect(r.book.undos()).toHaveLength(1);
    expect(r.book.instantResume()).toBeUndefined();
    // (nothing left: !build resume is the builder's again)
    expect(r.control.resume(console0, () => undefined)).toBe(false);
    await r.send('!undo yes');
    expect(asBefore(r)).toBe(true);
  });

  it('a part out of the server\'s reach: the bot walks to beside it (outside the whole build), then its commands', async () => {
    const r = rig({ instant: cellsOf, near: 70 });
    const end = await ask(r, 'preset wall -90 61 0 instant yes');
    expect(end.at(-1)).toMatch(/: done: .*over 6 parts.*every cell as planned/);
    expect(built(r)).toBe(true);
    expect(r.walks.length).toBeGreaterThan(0);
    // never stood in the wall's columns
    for (const w of r.walks) expect(w.z < 0 || w.z >= 3).toBe(true);
    // the undo goes back along the wall, last part first, walking as the build did
    const walked = r.walks.length;
    const undone = await r.send('!undo yes');
    for (let i = 0; i < 200 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(r.said.at(-1)).toMatch(/^undo: put back 2 ?(\d{3}) blocks of build preset wall at -90 61 0 instantly in/);
    expect(undone.join(' ')).not.toMatch(/cannot/);
    expect(r.walks.length).toBeGreaterThan(walked);
    expect(asBefore(r)).toBe(true);
  });

  it('Track RF14 (F1, W4): a guard fight during the walk to a part: the walk goes on after it; the build and its !undo end done; the status line counts the parts as the stop line does', async () => {
    /** A guard fight: an auto process over the user's that takes the body while `on`. */
    class Fight extends BaseProcess {
      readonly name = 'guard';
      readonly kind = 'auto' as const;
      on = true;
      get priority() {
        return PRIORITY.guard;
      }
      override wants() {
        return this.on;
      }
      protected run() {}
      protected halt() {}
      status() {
        return { line: 'fight' };
      }
    }
    let cut = true;
    let fight: Fight | undefined;
    const lines: string[] = [];
    const statusNow = () => r.control.running()?.status().line;
    // the bot walks where it is sent, but a walk while `cut` is set is cut short by a fight (the Realm 2026-12-11: a
    // zombie's guard fight during the undo's walk to part 4 ended the job `I could not get near part 4 (interrupted)`)
    const walk = (goal: NavGoal): Promise<SkillResult> => {
      const st = statusNow();
      if (st) lines.push(st);
      if (cut) {
        cut = false;
        fight = r.processes.add(new Fight());
        return Promise.resolve({ ok: false, reason: 'interrupted' });
      }
      const g = goal.type === 'any' ? goal.goals[0] : goal;
      if (g?.type === 'xz') r.moveTo({ x: g.x + 0.5, y: 61, z: g.z + 0.5 });
      r.walks.push({ x: 0, y: 0, z: 0 });
      return Promise.resolve({ ok: true });
    };
    const r = rig({ instant: cellsOf, near: 70, operator: { walk }, delay: () => (lines.push(statusNow() ?? ''), undefined) });
    const got: string[] = [];
    r.control.build(instantAsk('preset wall -90 61 0 instant yes'.split(' '))!, console0, (m) => got.push(m));
    for (let t = 0; t < 4000 && !fight; t += 5) await settle(5);
    expect(fight).toBeDefined();
    await settle(50);
    // the build waits for the fight (before: it ended at once with `I could not get near part 1 (interrupted)`)
    expect(r.processes.userProcesses()).toHaveLength(1);
    expect(got.join(' ')).not.toMatch(/could not get near/);
    fight!.on = false;
    r.processes.tick();
    for (let i = 0; i < 400 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(got.at(-1)).toMatch(/: done: 2 ?174 blocks in \d+ commands over 6 parts, .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
    // (W4: the parts done as the stop line counts them, and the part walked to or sent; before: `part 3 of 6`)
    expect(lines.some((l) => /^build preset wall at -90 61 0 instantly: \d+ of \d+ commands done \(\d+%\), [0-5] of 6 parts done, walking to part [1-6]$/.test(l))).toBe(true);
    expect(lines.some((l) => /^build preset wall at -90 61 0 instantly: \d+ of \d+ commands done \(\d+%\), [0-5] of 6 parts done, sending part [1-6]$/.test(l))).toBe(true);
    expect(lines.filter((l) => / part \d of 6$/.test(l))).toEqual([]);
    // the undo's walk cut the same way: it goes on after the fight
    cut = true;
    fight = undefined;
    const said = await r.send('!undo yes');
    for (let t = 0; t < 4000 && !fight; t += 5) await settle(5);
    expect(fight).toBeDefined();
    await settle(50);
    expect(r.processes.userProcesses()).toHaveLength(1);
    fight!.on = false;
    r.processes.tick();
    for (let i = 0; i < 400 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(said.join(' ')).not.toMatch(/could not get near/);
    expect(r.said.at(-1)).toMatch(/^undo: put back 2 ?(\d{3}) blocks of build preset wall at -90 61 0 instantly in/);
    expect(asBefore(r)).toBe(true);
  });

  it('Track RF14 (F1): an owner\'s stop while the walk waits for a fight ends the build with its stop line', async () => {
    class Fight extends BaseProcess {
      readonly name = 'guard';
      readonly kind = 'auto' as const;
      get priority() {
        return PRIORITY.guard;
      }
      protected run() {}
      protected halt() {}
      status() {
        return { line: 'fight' };
      }
    }
    let fought = false;
    const walk = (): Promise<SkillResult> => {
      if (!fought) {
        fought = true;
        r.processes.add(new Fight());
      }
      return Promise.resolve({ ok: false, reason: 'interrupted' });
    };
    const r = rig({ instant: cellsOf, near: 70, operator: { walk } });
    r.control.build(instantAsk('preset wall -90 61 0 instant yes'.split(' '))!, console0, () => undefined);
    for (let t = 0; t < 4000 && !fought; t += 5) await settle(5);
    await settle(50);
    const running = r.control.running()!;
    r.processes.stop(running, 'stopped');
    const end = await running.outcome;
    expect(end).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(end.why).toMatch(/^build stopped: /);
    expect(end.why).not.toMatch(/could not get near/);
  });

  it('Track RF14 (W2): the preview\'s time has the walks to the parts (at the walk pace) and says them', async () => {
    // (Track RF16: the preview asks the server's reach; this fake server takes commands within 64 blocks of the bot)
    const r = rig({ instant: cellsOf, inFlight: 16, near: 64 });
    const preview = await ask(r, 'preset wall -90 61 0 instant');
    // the bot at -20.5 -20.5: the parts at the wall's ends are out of the reach every server has
    const m = /after 6 saves for !undo, about (\d+) s with 16 in flight, (\d+) s of it walking\)/.exec(preview.join(' '));
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBeGreaterThan(10);
    expect(Number(m![1])).toBeGreaterThan(Number(m![2]));
  });

  it('Track RF16 (F8): the preview asks the server\'s reach: one that takes the whole wall from the bot previews no walk', async () => {
    const r = rig({ instant: cellsOf, inFlight: 16 });
    const preview = await ask(r, 'preset wall -90 61 0 instant');
    expect(preview.join(' ')).toMatch(/after 6 saves for !undo, about [^,)]+ with 16 in flight\)/);
    const asked = r.sent.filter((c) => c.startsWith('/testforblock'));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(3);
  });

  it('Track CB1: buildInstantInFlight 4: the preview says the time with 4 in flight; up to 4 unanswered, sent in order, the saves alone; the same wall, the same undo', async () => {
    const r = rig({ instant: cellsOf, inFlight: 4, slow: 3 });
    const preview = await ask(r, 'preset wall -90 61 0 instant');
    expect(preview.join(' ')).toMatch(/after 6 saves for !undo, about \d+ s with 4 in flight/);
    expect(preview.join(' ')).not.toMatch(/a minute/);
    const end = await ask(r, 'yes');
    expect(end.at(-1)).toMatch(/: done: 2 ?174 blocks in \d+ commands over 6 parts, .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
    expect(r.live.most).toBe(4);
    expect(r.live.overlapped).toBe(r.sent.filter((c) => /^\/(fill|setblock|clone) /.test(c)).length);
    // each part's save goes alone, just before its first command
    const saves = r.sent.filter((c) => c.startsWith('/structure save '));
    expect(saves).toHaveLength(6);
    expect(r.sent.findIndex((c) => /^\/(fill|setblock|clone) /.test(c))).toBe(r.sent.indexOf(saves[0]!) + 1);
    await r.send('!undo yes');
    for (let i = 0; i < 200 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(asBefore(r)).toBe(true);
  });

  it('Track CB1: a refusal with 4 in flight: nothing more is sent after the ones already out, the line names it; !build resume finishes the wall', async () => {
    let refuse = true;
    const r = rig({ instant: cellsOf, inFlight: 4, slow: 3, refuse: (c) => (refuse && /^\/(fill|setblock) (3\d|[4-9]\d) /.test(c) ? 'commands.generic.unknown' : undefined) });
    const end = await ask(r, 'preset wall -90 61 0 instant yes');
    // (Track B37's stop line; the commands sent after the refused one before its answer ran, and are counted done)
    expect(end.at(-1)).toMatch(/^build stopped: the server refused command \d+ \((\/fill|\/setblock)\) of part \d: .* \d+ of \d+ commands done \(\d+%\), \d of 6 parts done\. !build resume carries on, !undo puts back what changed$/);
    const first = r.sent.findIndex((c) => /^\/(fill|setblock) (3\d|[4-9]\d) /.test(c));
    expect(r.sent.slice(first + 1).filter((c) => /^\/(fill|setblock|clone) /.test(c)).length).toBeLessThanOrEqual(3);
    refuse = false;
    const again = await collect(r, (reply) => r.control.resume(console0, reply));
    expect(again.at(-1)).toMatch(/: done: .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
  });

  it('Track CB1 with Track B37: 4 in flight and a player in the wall: the commands where they stand wait, the rest go in flight; when they step out the wall is as planned', async () => {
    const r = rig({ instant: cellsOf, inFlight: 4, slow: 3, operator: { playerPollMs: 5, playerWaitMs: 60_000 } });
    r.entities.set(7n, { type: 'minecraft:player', username: 'Alex', pos: { x: 5.5, y: 61 + 1.62, z: 1.5 } });
    const got: string[] = [];
    r.control.build(instantAsk('preset wall -90 61 0 instant yes'.split(' '))!, console0, (m) => got.push(m));
    const job = () => r.processes.userProcesses()[0] as unknown as { waitingFor(): string | undefined } | undefined;
    for (let t = 0; t < 4000 && !job()?.waitingFor(); t += 5) await settle(5);
    expect(job()?.waitingFor()).toMatch(/Alex/);
    const over = (c: string) => {
      const m = /^\/(?:fill|setblock|clone) (-?\d+) (-?\d+) (-?\d+)(?: (-?\d+) (-?\d+) (-?\d+))?/.exec(c);
      if (!m) return false;
      const [x0, y0, z0] = [+m[1]!, +m[2]!, +m[3]!];
      const [x1, y1, z1] = m[4] === undefined || c.startsWith('/setblock') ? [x0, y0, z0] : [+m[4], +m[5]!, +m[6]!];
      return Math.min(x0, x1) <= 5 && 5 <= Math.max(x0, x1) && Math.min(y0, y1) <= 61 && 61 <= Math.max(y0, y1) && Math.min(z0, z1) <= 1 && 1 <= Math.max(z0, z1);
    };
    const before = r.sent.filter((c) => /^\/(fill|setblock) /.test(c));
    expect(before.length).toBeGreaterThan(4);
    expect(before.filter(over)).toEqual([]);
    expect(r.live.now).toBe(0); // (the window emptied before the wait)
    r.entities.clear();
    for (let i = 0; i < 400 && r.processes.userProcesses().length > 0; i++) await settle(20);
    expect(got.at(-1)).toMatch(/: done: 2 ?174 blocks in \d+ commands over 6 parts, .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
    expect(r.live.most).toBe(4);
  });

  it("Track RF13 (F1): an owner's stop says the build's own line, cancelled by the owner, counting the command sent before it; !build status names it; !build resume finishes", async () => {
    let n = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((res) => (release = res));
    const r = rig({ instant: cellsOf, delay: (c) => (/^\/(fill|setblock|clone) /.test(c) && ++n === 40 ? held : undefined) });
    const got: [string, TagLike | undefined][] = [];
    r.control.build(instantAsk('preset wall -90 61 0 instant yes'.split(' '))!, console0, (m, t) => got.push([m, t]));
    for (let t = 0; t < 4000 && n < 40; t += 5) await new Promise((res) => setTimeout(res, 5));
    const job = r.control.running()!;
    const outcome = job.outcome;
    // the 40th command is out and unanswered when the owner stops the build (`!build stop`, `!stop`)
    r.processes.stop(job, 'stopped');
    await settle(20);
    release();
    for (let i = 0; i < 200 && r.processes.userProcesses().length > 0; i++) await settle(20);
    const end = await outcome;
    const cmds = r.sent.filter((c) => /^\/(fill|setblock|clone) /.test(c)).length;
    expect(cmds).toBe(40);
    // before: `stopped by the owner (39 of 154 by then)`
    expect(end).toMatchObject({ state: 'cancelled', by: 'owner', got: 40 });
    expect(end.why).toMatch(/^build stopped: 40 of (\d+) commands done \(\d+%\), [0-6] of 6 parts done\. !build resume carries on, !undo puts back what changed$/);
    expect(got.at(-1)![0]).toBe(end.why);
    const rec = r.book.instantResume();
    expect(rec?.stop).toMatch(/^40 of \d+ commands done \(\d+%\), [0-6] of 6 parts done$/);
    // `!build status`: the stopped instant build and its resume (before: `build: idle (last: <the last survival build>)`)
    expect(instantStoppedWord(rec, undefined)).toBe(`build: idle; preset wall at -90 61 0 instantly stopped at ${rec!.stop}: !build resume carries on, !undo puts back what changed`);
    expect(instantStoppedWord(rec, { state: 'done', at: new Date(rec!.at + 60_000).toISOString() })).toMatch(/instantly stopped at/);
    expect(instantStoppedWord(rec, { state: 'stopped', at: new Date(rec!.at + 60_000).toISOString() })).toBeUndefined();
    expect(instantStoppedWord(undefined, undefined)).toBeUndefined();
    const again = await collect(r, (reply) => r.control.resume(console0, reply));
    expect(again.at(-1)).toMatch(/: done: .*read back: every cell as planned; !undo puts it back$/);
    expect(built(r)).toBe(true);
  });

  it('larger than an instant build takes: refused with the survival build', async () => {
    const r = rig({ instant: () => ({ ...cellsOf(), cells: { blocks: [{ pos: { x: -90, y: 61, z: 0 }, name: 'stone' }, { pos: { x: 500, y: 61, z: 0 }, name: 'stone' }], digs: [] } }) });
    expect((await ask(r, 'preset wall -90 61 0 instant')).join(' ')).toBe('build: cannot run it: its box is 591 x 1 x 1, more than an instant build takes (512 x 384 x 512): !build preset wall -90 61 0 places it by hand');
    expect(r.sent).toEqual([]);
  });
});

describe('Track B37: a player where an instant build sets blocks: the job waits for them, the rest first; its stop reaches the player', () => {
  /** A row of stone at z 10 and a row of glass at z 20 (x 10 to 14, y 61): two commands, one per row. */
  const rows = (): InstantCells => ({
    what: 'preset rows at 10 61 10',
    again: '!build preset rows 10 61 10',
    instant: '!build preset rows 10 61 10 instant',
    cells: {
      blocks: [10, 11, 12, 13, 14].flatMap((x) => [
        { pos: { x, y: 61, z: 10 }, name: 'stone' },
        { pos: { x, y: 61, z: 20 }, name: 'glass' },
      ]),
      digs: [],
    },
  });
  const alex = { kind: 'player' as const, name: 'Alex', xuid: '' };
  const console0 = { kind: 'console' as const };
  const stand = (r: ReturnType<typeof rig>, x: number, y: number, z: number) => r.entities.set(7n, { type: 'minecraft:player', username: 'Alex', pos: { x, y: y + 1.62, z } });
  const until = async (ok: () => boolean, ms = 3000) => {
    for (let t = 0; t < ms && !ok(); t += 5) await new Promise((res) => setTimeout(res, 5));
    expect(ok()).toBe(true);
  };
  const job = (r: ReturnType<typeof rig>) => r.processes.userProcesses()[0] as unknown as { waitingFor(): string | undefined; status(): { line: string } } | undefined;
  const idle = (r: ReturnType<typeof rig>) => r.processes.userProcesses().length === 0;
  const wrote = (r: ReturnType<typeof rig>, kind: string) => r.sent.filter((c) => /^\/(fill|setblock|clone) /.test(c) && c.includes(` ${kind}`));

  it('the commands where nobody stands go first; the job waits (said once, as an alert, to `you`), goes on by itself when they step out and ends done', async () => {
    const r = rig({ instant: rows, operator: { playerPollMs: 5, playerWaitMs: 60_000 } });
    stand(r, 12.5, 61, 10.5); // (on the stone row's cells)
    const got: [string, TagLike | undefined][] = [];
    r.control.build(instantAsk(['preset', 'rows', '10', '61', '10', 'instant', 'yes'])!, alex, (m, t) => got.push([m, t]));
    await until(() => !!job(r)?.waitingFor());
    expect(wrote(r, 'glass')).toHaveLength(1);
    expect(wrote(r, 'stone')).toEqual([]);
    expect(job(r)!.status().line).toMatch(/^build preset rows at 10 61 10 instantly: 1 of 2 commands done \(50%\); waiting( \d+ s)? for Alex to step out of where blocks go \(near 12 61 10\)$/);
    // `!build status` says it (the builder's own said `build: idle`); `!build stop` stops it (the owner's)
    const running = r.control.running();
    const st = instantBuildWord(['status'], running, true, false);
    expect(typeof st === 'object' ? st.say : st).toMatch(/^build: preset rows at 10 61 10 instantly: 1 of 2 commands done \(50%\); waiting/);
    expect([instantBuildWord(['stop'], running, true, true), instantBuildWord(['stop'], running, true, false), instantBuildWord(['status'], running, false, true), instantBuildWord(['status'], undefined, true, true)]).toEqual(['stop', undefined, undefined, undefined]);
    await new Promise((res) => setTimeout(res, 60)); // (still there: one line, not one a look)
    const waiting = got.filter(([m]) => m.includes('waiting'));
    expect(waiting).toEqual([['build: waiting for you to step out of where blocks go (near 12 61 10)', OPERATOR_ALERT]]);
    expect(idle(r)).toBe(false);
    r.entities.clear();
    await until(() => idle(r));
    expect(wrote(r, 'stone')).toHaveLength(1);
    expect(got.find(([m]) => m === 'build: going on')).toEqual(['build: going on', 'normal']);
    expect(got.at(-1)![0]).toMatch(/^build: preset rows at 10 61 10: done: 10 blocks in 2 commands, [0-9.]+ s; saving for !undo took [0-9.]+ s; read back: every cell as planned; !undo puts it back$/);
    expect(got.at(-1)![1]).toBe('quiet');
    for (const x of [10, 11, 12, 13, 14]) expect([r.nameAt(x, 61, 10), r.nameAt(x, 61, 20)]).toEqual(['stone', 'glass']);
  });

  it('a long wait ends the job with how far it got and the resume line, said as an alert; !build resume carries on once they stepped out', async () => {
    const r = rig({ instant: rows, operator: { playerPollMs: 5, playerWaitMs: 40 } });
    stand(r, 12.5, 61, 10.5);
    const got: [string, TagLike | undefined][] = [];
    r.control.build(instantAsk(['preset', 'rows', '10', '61', '10', 'instant', 'yes'])!, console0, (m, t) => got.push([m, t]));
    await until(() => got.some(([m]) => m.startsWith('build stopped')) && idle(r));
    expect(got.at(-1)).toEqual(['build stopped: Alex stood where blocks go for 1 s (near 12 61 10). 1 of 2 commands done (50%). !build resume carries on, !undo puts back what changed', OPERATOR_ALERT]);
    expect(OPERATOR_ALERT).toEqual({ level: 'quiet', priority: 'alert' });
    expect(wrote(r, 'stone')).toEqual([]);
    expect(r.book.instantResume()).toMatchObject({ what: 'preset rows at 10 61 10' });
    r.entities.clear();
    const again: [string, TagLike | undefined][] = [];
    expect(r.control.resume(console0, (m, t) => again.push([m, t]))).toBe(true);
    await until(() => again.some(([m]) => m.includes(': done: ')));
    for (const x of [10, 11, 12, 13, 14]) expect(r.nameAt(x, 61, 10)).toBe('stone');
    expect(r.book.undos()).toHaveLength(1);
  });

  it('!undo of a build in parts waits for a player on one part, puts the others back first, then theirs', async () => {
    const wallCells = (): InstantCells => {
      const blocks: BuildBlock[] = [];
      for (let y = 61; y <= 62; y++) for (let x = -90; x <= 90; x++) blocks.push({ pos: { x, y, z: 0 }, name: 'cobblestone' });
      return { what: 'preset wall at -90 61 0', again: '!build preset wall -90 61 0', instant: '!build preset wall -90 61 0 instant', cells: { blocks, digs: [] } };
    };
    const r = rig({ instant: wallCells, operator: { playerPollMs: 5, playerWaitMs: 60_000 } });
    r.control.build(instantAsk(['preset', 'wall', '-90', '61', '0', 'instant', 'yes'])!, console0, () => undefined);
    await until(() => idle(r) && r.nameAt(90, 62, 0) === 'cobblestone', 10_000);
    stand(r, -88.5, 63, 0.5); // (on the wall's top at its west end: the first part)
    const n = r.sent.length;
    const said = await r.send('!undo yes');
    expect(said.join(' ')).not.toMatch(/cannot/);
    await until(() => !!job(r)?.waitingFor());
    const loads = () => r.sent.slice(n).filter((c) => c.startsWith('/structure load ')).map((c) => c.split(' ')[2]);
    expect(loads()).not.toContain('bbundo_1_1');
    expect(loads().length).toBeGreaterThan(0);
    expect(r.nameAt(90, 61, 0)).toBe('air');
    expect(r.nameAt(-89, 61, 0)).toBe('cobblestone');
    expect(r.said.some((m) => m === 'undo: waiting for Alex to step out of where blocks go (near -89 63 0)')).toBe(true);
    r.entities.clear();
    await until(() => idle(r));
    expect(loads().at(-1)).toBe('bbundo_1_1');
    expect(r.said.at(-1)).toMatch(/^undo: put back \d+ blocks of build preset wall at -90 61 0 instantly in/);
    for (const x of [-90, -89, 0, 90]) expect(r.nameAt(x, 61, 0)).toBe('air');
  });
});

describe('Track B38: a stopped instant build resumed: what its own commands left is never the ground', () => {
  // On the Realm a castle stopped after 968 of 5 926 commands with a box of cobblestone over a tower's foot whose air
  // came later; the resume read the cobblestone as ground and 1 437 cells of leftover blocks stayed.
  /** The ground rising to the east: dirt up to y 60 + x / 3 (x 0 to 9). */
  const slope = (r: ReturnType<typeof rig>) => {
    for (let x = 0; x <= 9; x++) for (let z = 0; z <= 9; z++) for (let y = 61; y <= 60 + Math.floor(x / 3); y++) r.cells.set(k(x, y, z), 'dirt');
  };
  /** A tower of planks on the slope (x and z 1 to 7, y 61 to 69): its walls, a band of glass windows, a roof; nothing inside. */
  const tower = (): InstantCells => {
    const blocks: BuildBlock[] = [];
    for (let y = 61; y <= 69; y++)
      for (let z = 1; z <= 7; z++)
        for (let x = 1; x <= 7; x++) {
          const wall = x === 1 || x === 7 || z === 1 || z === 7;
          if (y === 69) blocks.push({ pos: { x, y, z }, name: 'oak_planks' });
          else if (wall) blocks.push({ pos: { x, y, z }, name: y === 66 && (x === 4 || z === 4) ? 'glass' : 'oak_planks' });
        }
    return { what: 'preset tower at 1 61 1', again: '!build preset tower 1 61 1', instant: '!build preset tower 1 61 1 instant', cells: { blocks, digs: [] } };
  };
  const console0 = { kind: 'console' as const };
  const until = async (ok: () => boolean, ms = 10_000) => {
    for (let t = 0; t < ms && !ok(); t += 5) await new Promise((res) => setTimeout(res, 5));
    expect(ok()).toBe(true);
  };
  const idle = (r: ReturnType<typeof rig>) => r.processes.userProcesses().length === 0;
  const area = (r: ReturnType<typeof rig>): string[] => {
    const out: string[] = [];
    for (let y = 59; y <= 71; y++) for (let z = -1; z <= 9; z++) for (let x = -1; x <= 9; x++) out.push(`${x} ${y} ${z} ${r.nameAt(x, y, z)}`);
    return out;
  };
  const run = async (r: ReturnType<typeof rig>, start: (reply: (m: string) => void) => unknown): Promise<string[]> => {
    const got: string[] = [];
    start((m) => got.push(m));
    await until(() => got.some((m) => /^build( stopped|: .*: (done|built|failed))/.test(m)) && idle(r));
    return got;
  };

  it('stopped just after the planks went over the tower (its inside and windows still to come), !build resume ends cell for cell as a build never stopped', async () => {
    // the build never stopped
    const whole = rig({ instant: tower });
    slope(whole);
    const before = area(whole);
    const done = await run(whole, (reply) => whole.control.build(instantAsk(['preset', 'tower', '1', '61', '1', 'instant', 'yes'])!, console0, reply));
    expect(done.at(-1)).toMatch(/: done: .*read back: every cell as planned/);
    const want = area(whole);
    // the inside is as it was (air over the slope's dirt), the windows glass
    expect(whole.nameAt(4, 64, 4)).toBe('air');
    expect(whole.nameAt(6, 61, 4)).toBe('dirt');
    expect(whole.nameAt(4, 66, 1)).toBe('glass');
    // the same build stopped by the server's first refusal of an air or glass command (after the planks' boxes)
    let refuse = true;
    const r = rig({ instant: tower, refuse: (c) => (refuse && /^\/(fill|setblock) .* (air|glass)$/.test(c) ? 'commands.generic.unknown' : undefined) });
    slope(r);
    expect(area(r)).toEqual(before);
    const stop = await run(r, (reply) => r.control.build(instantAsk(['preset', 'tower', '1', '61', '1', 'instant', 'yes'])!, console0, reply));
    expect(stop.at(-1)).toMatch(/^build stopped: the server refused command \d+ /);
    // (the stop left planks where the build wants air and in a window: the overpainting not taken back yet)
    expect(r.nameAt(4, 64, 4)).toBe('oak_planks');
    expect(r.nameAt(4, 66, 1)).toBe('oak_planks');
    // (the book keeps the boxes the stopped run's commands changed)
    const kept = r.book.instantResume()?.touched?.length ?? 0;
    refuse = false;
    const again = await run(r, (reply) => r.control.resume(console0, reply));
    expect(again.join(' ')).toMatch(/build: resuming preset tower at 1 61 1 instantly/);
    expect(again.at(-1)).toMatch(/: done: .*read back: every cell as planned/);
    expect(area(r)).toEqual(want);
    expect(kept).toBeGreaterThan(0);
    expect(r.book.instantResume()).toBeUndefined();
    // !undo takes the whole build back to the slope as it was
    await r.send('!undo yes');
    await until(() => idle(r));
    expect(area(r)).toEqual(before);
  });

  it('the same words asked again (not !build resume) after a stop take what the stopped run left as the build\'s too', async () => {
    let refuse = true;
    const r = rig({ instant: tower, refuse: (c) => (refuse && /^\/(fill|setblock) .* (air|glass)$/.test(c) ? 'commands.generic.unknown' : undefined) });
    slope(r);
    await run(r, (reply) => r.control.build(instantAsk(['preset', 'tower', '1', '61', '1', 'instant', 'yes'])!, console0, reply));
    expect(r.nameAt(4, 64, 4)).toBe('oak_planks');
    refuse = false;
    const again = await run(r, (reply) => r.control.build(instantAsk(['preset', 'tower', '1', '61', '1', 'instant', 'yes'])!, console0, reply));
    expect(again.at(-1)).toMatch(/: done: .*read back: every cell as planned/);
    expect(r.nameAt(4, 64, 4)).toBe('air');
    expect(r.nameAt(4, 66, 1)).toBe('glass');
    expect(r.nameAt(6, 61, 4)).toBe('dirt');
  });
});

describe('Track BD2: the cells an instant build read back wrong are set again once by themselves', () => {
  /** A hut at 10 61 10 as in Track B33's cases: cobblestone walls, a glass window, a planks floor. */
  const hut = (): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (let y = 61; y <= 64; y++)
      for (let x = 10; x <= 14; x++)
        for (let z = 10; z <= 14; z++) {
          const wall = x === 10 || x === 14 || z === 10 || z === 14 || y === 64;
          if (y === 61 && !wall) out.push({ pos: { x, y, z }, name: 'oak_planks' });
          else if (wall) out.push({ pos: { x, y, z }, name: x === 12 && y === 62 && z === 10 ? 'glass' : 'cobblestone' });
        }
    return out;
  };
  const cellsOf = (): InstantCells => ({ what: 'preset hut at 10 61 10', again: '!build preset hut 10 61 10', instant: '!build preset hut 10 61 10 instant', cells: { blocks: hut(), digs: [] } });
  const ask = async (r: ReturnType<typeof rig>, words: string): Promise<string[]> => {
    const n = r.said.length;
    const got: string[] = [];
    r.control.build(instantAsk(words.split(' '))!, { kind: 'console' }, (m) => got.push(m));
    await settle(200);
    for (let i = 0; i < 200 && r.processes.userProcesses().length > 0; i++) await settle(20);
    return [...got, ...r.said.slice(n)];
  };

  it('a window the server dropped the first time: set again with its own /setblock after the read-back, the build done (before: `built, but 1 of 82 cells are not as planned`)', async () => {
    let dropped = 0;
    // (the first command that sets the glass is answered as done and changes nothing: a block whose support came later)
    const r = rig({ instant: cellsOf, skip: (c) => c.includes(' glass') && dropped++ === 0 });
    const end = await ask(r, 'preset hut 10 61 10 instant yes');
    expect(r.nameAt(12, 62, 10)).toBe('glass');
    expect(r.sent.filter((c) => c === '/setblock 12 62 10 glass')).toHaveLength(2);
    expect(end.at(-1)).toMatch(/^build: preset hut at 10 61 10: done: 82 blocks in \d+ commands?, [0-9.]+ s; saving for !undo took [0-9.]+ s; read back: every cell as planned \(1 cell set a second time\); !undo puts it back$/);
    // (the cell set again is in the build's one undo)
    await r.send('!undo yes');
    expect(r.nameAt(12, 62, 10)).toBe('air');
  });

  it('a cell the server never sets: set again once (its plan\'s command, then one more), then named as before', async () => {
    const r = rig({ instant: cellsOf, skip: (c) => c.includes(' glass') });
    const end = await ask(r, 'preset hut 10 61 10 instant yes');
    expect(r.sent.filter((c) => c === '/setblock 12 62 10 glass')).toHaveLength(2);
    expect(end.at(-1)).toBe('build: preset hut at 10 61 10: built, but 1 of 82 cells are not as planned: !build preset hut 10 61 10 [instant] sets them again, !undo puts it all back (12 62 10 glass holds cobblestone)');
  });
});
