// On a core-style server (docs/operator.md, decision 0157): operator mode on a real bot process with the panel on, the
// bot op'd, in a flat area of its own; every change is undone and the area is compared with what was there first.
//   fill       `!fill <box> cobblestone`: the preview (box, size, counts from the world model), nothing changed; `!fill
//              yes` saves what is there and fills it; `!undo` shows it, `!undo yes` puts it back; a fill into the
//              ground: the preview's counts are the ground's; the panel's GET /api/preview says the same
//   empty      `!fill ... stone yes`, `!empty ... yes`: air; two `!undo yes`: stone, then what was there
//   chest      a chest with items in a box: the preview warns; `!empty yes` takes it (nothing drops); `!undo yes` puts
//              the chest back with the same items
//   clone      a hollow glass box cloned elsewhere; both undone
//   structure  `!structure save`, `!structure list`, `!structure load ... rotate 90` (previewed, `!structure yes`):
//              the copy turned (x and z swapped), the same blocks; undone; `!structure delete`
//   parts      a box over 32 768 blocks (40 x 22 x 40) and one of 40 x 60 x 40: in parts, every part saved first;
//              the time the saves add; undone
//   reach      the server's command reach from the bot measured with `!run /testforblock` at whole chunks west; a box
//              whose far corner is 6 chunks out: asked first, refused before any save with what to do, nothing
//              changed; a box 4 chunks out: done, undone
//   refusals  a member's `!fill` refused in the game; a player standing in the box refused; a box not loaded refused;
//              the bot not op'd: the job fails with the server's words and nothing changes; the queue refuses a
//              `!fill` without `yes` and runs one with it
// At the end: nothing left to undo, no structure kept, every box and the area as they were (grass that turned to dirt
// under a box put back: the game's change outside the box), the bot deop'd. No gamerule is changed.
// Env: O1_PANEL_PORT (default a random port in 10620..10629), O1_CASE=fill,empty,... (a subset), O1_CELL=0..63 (the
// area, default random), O1_OUT=<file> (the measured lines appended), core-truth.ts (CORE_BDS_HOST / CORE_BDS_PORT /
// CORE_BDS_CONTAINER). Needs BDS_E2E=1.
import { appendFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandRequestPacket } from '../../src/chat/route.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { BuildTruth } from './build-truth.ts';
import { connectPlayer, coreCmd, CORE_CONTAINER, CORE_TARGET, E2E, FEET_Y, sleep, uniqueName, until, waitOnline, type CoreCli } from './core-truth.ts';
import { connectObserver, panelClient, panelPort, quitPanelCli, startPanelCli, type Observer, type PanelCli } from './panel-e2e.ts';

const ONLY = process.env.O1_CASE;
const want = (c: string): boolean => !ONLY || ONLY.split(',').includes(c);
const panel = panelClient(panelPort(process.env.O1_PANEL_PORT, 10620));

interface Box {
  min: Vec3;
  max: Vec3;
}
const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): Box => ({
  min: { x: Math.min(x1, x2), y: Math.min(y1, y2), z: Math.min(z1, z2) },
  max: { x: Math.max(x1, x2), y: Math.max(y1, y2), z: Math.max(z1, z2) },
});
const words = (b: Box): string => `${b.min.x} ${b.min.y} ${b.min.z} ${b.max.x} ${b.max.y} ${b.max.z}`;
const cells = (b: Box): number => (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);
const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** A cell of its own: a 256-block grid at x, z = -28 672, away from the other suites' areas. */
function area(): { x: number; z: number; cell: number } {
  const cell = process.env.O1_CELL ? Number(process.env.O1_CELL) : randomInt(64);
  return {
    cell,
    x: -28672 + 256 * (cell % 8) + 128,
    z: -28672 + 256 * Math.floor(cell / 8) + 128,
  };
}

describe.skipIf(!E2E)('operator mode: !fill, !empty, !clone, !structure, !undo (decision 0157)', () => {
  const A = area();
  const X = A.x;
  const Z = A.z;
  const G = FEET_Y; // the first air layer of the flat world
  const notes: string[] = [];
  let run: PanelCli | undefined;
  let cli: CoreCli | undefined;
  let obs: Observer<BuildTruth> | undefined;
  /** The flat world's blocks by y (from y G - 4 up to G + 30). */
  const column = new Map<number, string>();
  const ground = (c: Vec3): string => column.get(c.y) ?? 'air';
  /** Every box a case changed (compared with the ground at the end). */
  const touched: Box[] = [];
  const note = (line: string): void => {
    notes.push(line);
    console.log(`[o1] ${line}`);
  };
  const truth = (): BuildTruth => obs!.truth;
  const bot = (): string => cli!.name;

  const cmd = async (text: string): Promise<string[]> => {
    const r = await panel.cmd(text);
    expect(r.status, `${text}: ${JSON.stringify(r.body)}`).toBe(200);
    return r.body.replies;
  };
  /** A line the bot said after `since` (the panel's chat), e.g. a job's end line. */
  const key = (c: { ts: number; text: string }): string => `${c.ts} ${c.text}`;
  /** The bot chat's lines now, so a wait after a post never takes a line said before it. */
  const listed = async (): Promise<Set<string>> => new Set((await panel.state()).chat.map(key));
  const said = (re: RegExp, before: Set<string>, ms = 60_000): Promise<string> =>
    until(async () => (await panel.state()).chat.find((c) => !before.has(key(c)) && re.test(c.text))?.text, ms, `a line like ${re}`, 200);
  /** Run `text` with `yes`, wait for its end line; the time from the post to the line. */
  const runJob = async (text: string, end: RegExp, ms = 120_000): Promise<{ line: string; ms: number; replies: string[] }> => {
    const before = await listed();
    const t0 = Date.now();
    const replies = await cmd(text);
    const line = await said(end, before, ms).catch(async (e: unknown) => {
      const lines = (await panel.state()).chat.filter((c) => !before.has(key(c))).map((c) => c.text);
      throw new Error(`${String(e)}; ${text} answered ${JSON.stringify(replies)}, then said ${JSON.stringify(lines)}`);
    });
    const took = Date.now() - t0;
    // a job that ended long after its post: what the bot did meanwhile (its process log)
    if (took > 10_000) note(`slow ${text} (${took} ms): ${cli!.output().split('\n').filter((l) => /\[process\]|operator:|queue:|ops:/.test(l)).slice(-12).join(' / ')}`);
    return { line, ms: took, replies };
  };
  const undo = async (): Promise<string> => (await runJob('!undo yes', /^undo: (put back|failed|\d+ of)/)).line;
  /** Blocks of `b` differing from `expected` (in parts of at most 32 768). */
  const diffs = async (b: Box, expected: (c: Vec3) => string): Promise<number> => {
    let n = 0;
    const h = Math.max(1, Math.floor(32_768 / ((b.max.x - b.min.x + 1) * (b.max.z - b.min.z + 1))));
    for (let y = b.min.y; y <= b.max.y; y += h) {
      const lo = { ...b.min, y };
      const hi = { ...b.max, y: Math.min(b.max.y, y + h - 1) };
      // the chunks of a far box may still be loading: again until they are
      let last = '';
      const d = await until(
        () =>
          truth()
            .blocksDiff(lo, hi, expected)
            .catch((e: unknown) => {
              last = String(e);
              if (last.includes('unloaded_chunk')) return undefined;
              throw e;
            }),
        30_000,
        `${words(b)} loaded`,
        500,
      ).catch((e: unknown) => Promise.reject(new Error(`${String(e)}: ${last}`)));
      if (d.diffs) console.log(`[o1] ${d.diffs} differ in ${words(b)} from y ${y}: ${JSON.stringify(d.first.slice(0, 3))}`);
      n += d.diffs;
    }
    return n;
  };
  const asGround = (b: Box): Promise<number> => diffs(b, ground);
  /**
   * The game's own change next to a box, which !undo does not cover: grass under a solid block turns to dirt on a
   * random tick while the block is there. Put back on the ground layer of the area; how many.
   */
  const mendGrass = async (): Promise<number> => {
    const layer = box(X - 24, G - 1, Z - 8, X + 24, G - 1, Z + 56);
    let n = 0;
    for (let round = 0; round < 20; round++) {
      const d = await truth().blocksDiff(layer.min, layer.max, ground);
      const grass = d.first.filter((f) => bare(f.actual) === 'dirt' && bare(f.expected) === 'grass_block');
      if (grass.length === 0) break;
      for (const f of grass) await truth().fill(f, f, 'grass_block');
      n += grass.length;
    }
    return n;
  };

  beforeAll(async () => {
    obs = await connectObserver(uniqueName('O1Obs'), CORE_TARGET, CORE_CONTAINER, (c, k) => new BuildTruth(c, k));
    await truth().tp(obs.name, { x: X + 28.5, y: G, z: Z - 12 + 0.5 }, 0, 0); // beside every box, never in one
    // the flat world's column here (it must be the same in every column of the area)
    const col = await until(
      async () => {
        const r = await truth().cmd<{
          palette: string[];
          runs: [number, number][];
        }>('blocks', [X, G - 4, Z, X, G + 30, Z], 10_000);
        return r.ok ? r.data : undefined;
      },
      30_000,
      'the area loaded',
      500,
    );
    let y = G - 4;
    for (const [i, n] of col.runs) for (let k = 0; k < n; k++) column.set(y++, bare(col.palette[i]!));
    note(
      `area cell ${A.cell}: column ${[...column]
        .filter(([, v]) => v !== 'air')
        .map(([yy, v]) => `${yy} ${v}`)
        .join(', ')}`,
    );
    run = startPanelCli(panel, {
      prefix: 'bot-e2e-o1-',
      args: ['--walk', '--owner', obs.name],
    });
    cli = run.cli;
    await waitOnline(truth(), bot());
    await panel.healthy(30_000);
    // the teleport may come before the bot has spawned: again until the bot stands here
    await until(
      async () => {
        const p = (await panel.state()).self.pos;
        if (p && Math.abs(p.x - X - 0.5) < 2 && Math.abs(p.z - Z - 0.5) < 2) return true;
        await truth().tp(bot(), { x: X + 0.5, y: G, z: Z + 0.5 }, 0, 0);
        return undefined;
      },
      60_000,
      'the bot in the area',
      1000,
    );
    // the bot and the observer keep the area loaded: flat and empty to start with
    expect(await asGround(box(X - 24, G - 4, Z - 8, X + 24, G + 60, Z + 56))).toBe(0);
    await coreCmd('op', bot());
    // the world model has the area: a preview answers
    await until(
      async () =>
        (await panel.get<{ ok: boolean; lines: string[] }>(`/api/preview?cmd=${encodeURIComponent(`!fill ${words(box(X + 4, G, Z - 2, X + 8, G + 2, Z + 2))} cobblestone`)}`)).ok ? true : undefined,
      30_000,
      'a preview of the area',
      500,
    );
  }, 120_000);

  afterAll(async () => {
    try {
      if (cli) {
        const left = await cmd('!undo list').catch(() => [] as string[]);
        const kept = await cmd('!structure list').catch(() => [] as string[]);
        note(`left: ${left.join(' | ')} | ${kept.join(' | ')}`);
        // a case that failed half way: undo what it left, newest first, and delete its structures
        await coreCmd('op', bot()).catch(() => undefined);
        for (let k = 0; k < 12 && !(await cmd('!undo list').catch(() => ['nothing']))[0]!.includes('nothing to undo'); k++) note(`cleanup: ${await undo().catch((e: unknown) => String(e))}`);
        for (const n of kept.join(' ').match(/o1hut\d+/g) ?? [])
          note(`cleanup: ${(await runJob(`!structure delete ${n}`, /^structure: (deleted|failed)/).catch((e: unknown) => ({ line: String(e) }))).line}`);
        const mended = await mendGrass().catch(() => -1);
        let bad = 0;
        for (const b of touched) bad += await asGround(b).catch(() => 1);
        bad += await asGround(box(X - 24, G - 4, Z - 8, X + 24, G + 60, Z + 56)).catch(() => 1);
        note(`after: ${touched.length} boxes and the area compared with the ground, ${bad} blocks differ; grass that turned to dirt under a box: ${mended} put back`);
        await coreCmd('deop', bot()).catch(() => undefined);
        expect(bad).toBe(0);
      }
    } finally {
      await quitPanelCli(panel, cli);
      await obs?.close();
      run?.cleanup();
      const text = `[operator e2e] port ${panel.port}\n  ${notes.join('\n  ')}\n`;
      console.log(text);
      if (process.env.O1_OUT) appendFileSync(process.env.O1_OUT, text);
    }
  }, 120_000);

  it.runIf(want('fill'))(
    'fill: the preview first, nothing changes; yes fills it after saving it; !undo puts it back; the panel says the same',
    async () => {
      const b = box(X + 4, G, Z - 2, X + 8, G + 2, Z + 2);
      touched.push(b);
      const pv = await cmd(`!fill ${words(b)} cobblestone`);
      expect(pv[0]).toBe(`fill: 5 x 3 x 5 (75 blocks) at ${b.min.x} ${b.min.y} ${b.min.z} to ${b.max.x} ${b.max.y} ${b.max.z}: 75 air -> cobblestone`);
      expect(pv.at(-1)).toBe('fill: !fill yes runs it (one command, after saving what is there for !undo); !fill no drops it');
      const panelPv = await panel.get<{ ok: boolean; lines: string[] }>(`/api/preview?cmd=${encodeURIComponent(`!fill ${words(b)} cobblestone`)}`);
      expect(panelPv).toEqual({
        ok: true,
        lines: [pv[0], 'What is there is saved first: !undo puts it back.'],
      });
      await sleep(500);
      expect(await asGround(b)).toBe(0);
      const ran = await runJob('!fill yes', /^fill: (done|failed|\d+ of)/);
      expect(ran.line).toMatch(/^fill: done: 75 blocks in \d+\.\d s \(1 command; saving for !undo took \d+\.\d s\); !undo puts it back$/);
      expect(await diffs(b, () => 'cobblestone')).toBe(0);
      const log = cli!
        .output()
        .split('\n')
        .filter((l) => l.includes('operator: fill 5 x 3 x 5'))
        .at(-1);
      note(`fill 75: ${ran.line} (post to end line ${ran.ms} ms) | ${log?.replace(/^.*operator: /, '') ?? ''}`);
      const upv = await cmd('!undo');
      expect(upv[0]).toMatch(/^undo: puts back what fill 5 x 3 x 5 at .* with cobblestone changed (just now|\d+ s ago): .* \(75 blocks, now 75 cobblestone\)$/);
      const u = await runJob('!undo yes', /^undo: (put back|failed|\d+ of)/);
      expect(u.line).toMatch(/^undo: put back 75 blocks of fill 5 x 3 x 5 /);
      expect(await asGround(b)).toBe(0);
      note(`undo 75: ${u.line} (${u.ms} ms)`);
      // into the ground: the counts are the ground's
      const g = box(X + 4, G - 3, Z + 6, X + 8, G, Z + 10);
      touched.push(g);
      const want: Record<string, number> = {};
      for (let y = g.min.y; y <= g.max.y; y++) want[ground({ x: 0, y, z: 0 })] = (want[ground({ x: 0, y, z: 0 })] ?? 0) + 25;
      const gpv = (await cmd(`!fill ${words(g)} stone`))[0]!;
      const counted = Object.fromEntries([...gpv.replace(/^.*: (.*) -> stone.*$/, '$1').matchAll(/(\d+) ([a-z_]+)/g)].map((m) => [m[2]!, Number(m[1])]));
      expect({
        ...counted,
        ...(want.stone ? { stone: want.stone } : {}),
      }).toEqual(want);
      note(`into the ground: ${gpv}`);
      await runJob('!fill yes', /^fill: (done|failed|\d+ of)/);
      expect(await diffs(g, () => 'stone')).toBe(0);
      expect(await undo()).toMatch(/^undo: put back 100 blocks/);
      expect(await asGround(g)).toBe(0);
    },
    180_000,
  );

  it.runIf(want('empty'))(
    'empty: a stone box made air; two undos: the stone, then what was there',
    async () => {
      const b = box(X + 12, G, Z - 2, X + 16, G + 3, Z + 2);
      touched.push(b);
      await runJob(`!fill ${words(b)} stone yes`, /^fill: (done|failed|\d+ of)/);
      expect(await diffs(b, () => 'stone')).toBe(0);
      const pv = await cmd(`!empty ${words(b)}`);
      expect(pv[0]).toBe(`empty: 5 x 4 x 5 (100 blocks) at ${words(b).replace(/^(\S+ \S+ \S+) /, '$1 to ')}: 100 stone -> air`);
      const e = await runJob('!empty yes', /^empty: (done|failed|\d+ of)/);
      expect(e.line).toMatch(/^empty: done: 100 blocks/);
      expect(await diffs(b, () => 'air')).toBe(0);
      note(`empty 100: ${e.line}`);
      expect(await undo()).toMatch(/^undo: put back 100 blocks of empty /);
      expect(await diffs(b, () => 'stone')).toBe(0);
      expect(await undo()).toMatch(/^undo: put back 100 blocks of fill /);
      expect(await asGround(b)).toBe(0);
    },
    180_000,
  );

  it.runIf(want('chest'))('chest: the preview warns; !empty takes the chest, nothing drops; !undo puts it back with its items', async () => {
    const b = box(X + 20, G, Z - 2, X + 22, G, Z);
    touched.push(b);
    const c = { x: X + 21, y: G, z: Z - 1 };
    interface Slots {
      typeId: string;
      slots: ({ slot: number; typeId: string; amount: number } | null)[];
    }
    const items = (r: Slots): string => r.slots.flatMap((x) => (x ? [`${x.slot}:${bare(x.typeId)}x${x.amount}`] : [])).join(' ');
    await truth().fill(c, c, 'chest');
    await truth().ok('setfurnace', [c.x, c.y, c.z, 0, 'bread', 5]);
    const put = await truth().ok<Slots>('setfurnace', [c.x, c.y, c.z, 7, 'cobblestone', 64]);
    expect(items(put)).toBe('0:breadx5 7:cobblestonex64');
    try {
      const pv = await until(
        async () => {
          const r = await cmd(`!empty ${words(b)}`);
          return r.some((l) => l.includes('careful')) ? r : undefined;
        },
        15_000,
        'the chest in the preview',
        500,
      );
      expect(pv[0]).toContain('1 chest');
      expect(pv[1]).toBe('empty: careful: it replaces 1 chest (what it holds goes too; !undo puts it back)');
      const e = await runJob('!empty yes', /^empty: (done|failed|\d+ of)/);
      expect(e.line).toMatch(/^empty: done: 1 block in /);
      expect(await diffs(b, () => 'air')).toBe(0);
      const dropped = await truth().clearAround({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, 6);
      note(`chest: ${pv.join(' | ')} | ${e.line} | item entities near it after: ${dropped}`);
      expect(dropped).toBe(0);
      expect(await undo()).toMatch(/^undo: put back 9 blocks of empty /);
      const back = await truth().ok<Slots>('furnace', [c.x, c.y, c.z]);
      expect([bare(back.typeId), items(back)]).toEqual(['chest', '0:breadx5 7:cobblestonex64']);
      note(`chest after !undo: ${bare(back.typeId)} ${items(back)}`);
    } finally {
      // the chest is the test's, not the ground's: emptied first, so nothing drops
      await truth().ok('setfurnace', [c.x, c.y, c.z, 0, 'air']).catch(() => undefined);
      await truth().ok('setfurnace', [c.x, c.y, c.z, 7, 'air']).catch(() => undefined);
      await truth().fill(c, c, 'air');
    }
  }, 120_000);

  it.runIf(want('clone'))(
    'clone: a hollow glass box copied elsewhere, the same blocks; both undone',
    async () => {
      const src = box(X - 8, G, Z - 2, X - 5, G + 2, Z + 1);
      const to = { x: X - 8, y: G, z: Z + 6 };
      const dest = box(to.x, to.y, to.z, to.x + 3, to.y + 2, to.z + 3);
      touched.push(src, dest);
      await runJob(`!fill ${words(src)} glass hollow yes`, /^fill: (done|failed|\d+ of)/);
      const shell = (b: Box) => (c: Vec3) => (c.x === b.min.x || c.x === b.max.x || c.y === b.min.y || c.y === b.max.y || c.z === b.min.z || c.z === b.max.z ? 'glass' : 'air');
      expect(await diffs(src, shell(src))).toBe(0);
      const pv = await cmd(`!clone ${words(src)} to ${to.x} ${to.y} ${to.z}`);
      expect(pv[0]).toMatch(/^clone: 4 x 3 x 4 \(48 blocks\) at .* onto .*: 44 air -> the copy's 44 glass; 4 the same already$/); // the inside is air in both
      const c = await runJob('!clone yes', /^clone: (done|failed|\d+ of)/);
      expect(c.line).toMatch(/^clone: done: 48 blocks in /);
      expect(await diffs(dest, shell(dest))).toBe(0);
      expect(await diffs(src, shell(src))).toBe(0);
      note(`clone 48: ${c.line}`);
      expect(await undo()).toMatch(/^undo: put back 48 blocks of clone /);
      expect(await asGround(dest)).toBe(0);
      expect(await undo()).toMatch(/^undo: put back 48 blocks of fill /);
      expect(await asGround(src)).toBe(0);
    },
    180_000,
  );

  it.runIf(want('structure'))(
    'structure: save, list, load turned 90 (previewed, undone), delete',
    async () => {
      const src = box(X - 16, G, Z - 2, X - 14, G + 1, Z + 2); // 3 x 2 x 5
      const corner = box(X - 16, G + 1, Z + 2, X - 16, G + 1, Z + 2);
      const to = { x: X - 16, y: G, z: Z + 8 };
      const dest = box(to.x, to.y, to.z, to.x + 4, to.y + 1, to.z + 2); // turned: 5 x 2 x 3
      touched.push(src, dest);
      const name = `o1hut${randomInt(1000, 9999)}`;
      await runJob(`!fill ${words(src)} oak_planks yes`, /^fill: (done|failed|\d+ of)/);
      await runJob(`!fill ${words(corner)} glass yes`, /^fill: (done|failed|\d+ of)/);
      const s = await runJob(`!structure save ${name} ${words(src)}`, /^structure: (saved|failed)/);
      expect(s.line).toBe(`structure: saved ${name} (3 x 2 x 5): !structure load ${name} <x y z> puts it down`);
      expect((await cmd('!structure list'))[0]).toBe(`structure: 1 saved: ${name} 3 x 2 x 5`);
      const pv = await cmd(`!structure load ${name} ${to.x} ${to.y} ${to.z} rotate 90`);
      expect(pv[0]).toBe(`structure: load ${name} at 5 x 2 x 3 (30 blocks) at ${to.x} ${to.y} ${to.z} to ${dest.max.x} ${dest.max.y} ${dest.max.z}, rotated 90: 30 air -> ${name}`);
      const l = await runJob('!structure yes', /^structure: (done|failed|\d+ of)/);
      expect(l.line).toMatch(/^structure: done: 30 blocks in /);
      const got = await truth().ok<{
        palette: string[];
        runs: [number, number][];
      }>('blocks', [dest.min.x, dest.min.y, dest.min.z, dest.max.x, dest.max.y, dest.max.z]);
      const kinds: Record<string, number> = {};
      for (const [i, n] of got.runs) kinds[bare(got.palette[i]!)] = (kinds[bare(got.palette[i]!)] ?? 0) + n;
      expect(kinds).toEqual({ oak_planks: 29, glass: 1 });
      note(`structure load 30 (rotate 90): ${l.line}`);
      expect(await undo()).toMatch(/^undo: put back 30 blocks of structure /);
      expect(await asGround(dest)).toBe(0);
      expect((await runJob(`!structure delete ${name}`, /^structure: (deleted|failed)/)).line).toBe(`structure: deleted ${name}`);
      expect(await undo()).toMatch(/^undo: put back 1 block of fill /);
      expect(await undo()).toMatch(/^undo: put back 30 blocks of fill /);
      expect(await asGround(src)).toBe(0);
    },
    180_000,
  );

  it.runIf(want('parts'))(
    'parts: boxes over 32 768 blocks go in parts, each saved first; the time the saves add; undone',
    async () => {
      // the same ground, low and tall (the server keeps chunks loaded within a circle of 4 chunks round a player)
      for (const b of [box(X - 20, G, Z + 14, X + 19, G + 21, Z + 53), box(X - 20, G, Z + 14, X + 19, G + 59, Z + 53)]) {
        touched.push(b);
        const n = cells(b);
        const pv = await cmd(`!fill ${words(b)} glass`);
        expect(pv[0]).toMatch(new RegExp(`^fill: .* \\(${n} blocks\\) at .*: ${n} air -> glass$`));
        const parts = Number(/\((\d+) parts of at most 32768 blocks/.exec(pv.at(-1)!)?.[1]);
        expect(parts).toBeGreaterThanOrEqual(2);
        const f = await runJob('!fill yes', /^fill: (done|failed|\d+ of)/, 300_000);
        expect(f.line).toMatch(new RegExp(`^fill: done: ${n} blocks in \\d+\\.\\d s \\(${parts} commands; saving for !undo took \\d+\\.\\d s\\)`));
        expect(await diffs(b, () => 'glass')).toBe(0);
        const log = cli!
          .output()
          .split('\n')
          .filter((l) => /operator: fill \d+ x/.test(l))
          .at(-1);
        note(`fill ${n} in ${parts} parts: ${f.line} (post to end line ${f.ms} ms) | ${log?.replace(/^.*operator: /, '') ?? ''}`);
        const u = await runJob('!undo yes', /^undo: (put back|failed|\d+ of)/, 300_000);
        expect(u.line).toMatch(new RegExp(`^undo: put back ${n} blocks`));
        expect(await asGround(b)).toBe(0);
        note(`undo ${n}: ${u.line} (${u.ms} ms)`);
      }
    },
    900_000,
  );

  it.runIf(want('reach'))(
    "reach: the server's command reach measured; a box past it refused before anything is sent, with what to do; one inside it done",
    async () => {
      // the measure: /testforblock from the bot at x offsets of whole chunks (west, away from the observer)
      const reach: string[] = [];
      for (const k of [3, 4, 5, 6, 8]) {
        const r = await runJob(`!run /testforblock ${X - 16 * k} ${G} ${Z} air`, /^run \/testforblock: /);
        reach.push(`${k} chunks: ${r.line.replace(/^run \/testforblock: /, '')}`);
      }
      note(`reach from the bot (x - 16 k): ${reach.join('; ')}`);
      // past the reach: the far corner asked, refused, no save, nothing changed
      const far = box(X - 90, G, Z, X - 80, G, Z + 2);
      const before = await listed();
      const t0 = Date.now();
      const replies = await cmd(`!fill ${words(far)} glass yes`);
      const line = await said(/^fill: (cannot run it|done|failed|\d+ of)/, before);
      expect(line).toBe(`fill: cannot run it: ${X - 90} ${Z} is out of the server's reach from me (90 blocks): move me to the box's middle (!goto ${X - 85} ${G} ${Z + 1}), then ask again; nothing was changed`);
      note(`past the reach: ${line} (${Date.now() - t0} ms; replies ${JSON.stringify(replies)})`);
      const asked = cli!
        .output()
        .split('\n')
        .filter((l) => /operator: fill: .* blocks out\)/.test(l))
        .map((l) => l.replace(/^.*operator: fill: /, ''));
      note(`asked: ${asked.join(' / ')}`);
      // the server keeps no chunk of it running, so neither a command nor the truth pack can read it: nothing was saved
      // or sent for it (one question, the refusal, no undo entry)
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/out of the server's reach \(commands\.testforblock\.outOfWorld\)$/);
      expect((await cmd('!undo'))[0]).toMatch(/^undo: nothing to undo/);
      // the preview asks the same before it offers `yes` (the Realm 2026-12-01 offered `!fill yes` for a box the run refused)
      const pv = await listed();
      await cmd(`!fill ${words(far)} glass`);
      const pline = await said(/^fill: /, pv);
      note(`the preview past the reach: ${pline}`);
      expect(pline).toBe(line);
      const yes = await listed();
      await cmd('!fill yes');
      expect(await said(/^fill: /, yes)).toMatch(/^fill: cannot run it: nothing waits for a yes/);
      // inside the reach (4 chunks west): nothing asked, done; undone
      const near = box(X - 60, G, Z, X - 55, G, Z + 2);
      touched.push(near);
      const ok = await runJob(`!fill ${words(near)} glass yes`, /^fill: (done|failed|cannot run it|\d+ of)/);
      expect(ok.line).toMatch(/^fill: done: 18 blocks/);
      expect(await diffs(near, () => 'glass')).toBe(0);
      note(`inside the reach: ${ok.line} (${ok.ms} ms)`);
      expect(await undo()).toMatch(/^undo: put back 18 blocks/);
      expect(await asGround(near)).toBe(0);
    },
    180_000,
  );

  it.runIf(want('refusals'))(
    "refusals: a member, a player in the box, a box not loaded, the bot not op'd; the queue only with yes",
    async () => {
      const b = box(X + 4, G, Z - 2, X + 8, G + 2, Z + 2);
      touched.push(b);
      // a member: refused in the game, nothing changes
      const member = await connectPlayer(uniqueName('O1Member'));
      try {
        const heard: string[] = [];
        member.conn.on('text', (p) => heard.push(`${p.message} ${(p.parameters ?? []).join(' ')}`.replace(/§./g, '').trim()));
        await waitOnline(truth(), member.name);
        expect((await cmd(`!set members ${member.name}`))[0]).toMatch(/^members /);
        const t0 = Date.now();
        member.conn.queue('command_request', commandRequestPacket(`/tell "${bot()}" !fill ${words(b)} stone yes`));
        // the bot's chat sends at most 8 lines a 10 s (chat.ts maxReplies): after the cases before, whose end lines go
        // to the game, the whispered refusal can wait its turn behind them
        const refused = await until(() => heard.find((m) => m.includes('!fill: only the bot')), 40_000, "the member's refusal", 100);
        expect(refused).toContain("!fill: only the bot's owner may change the world with the game's commands (!fill, !empty, !clone, !structure, !undo); ask the owner");
        note(`member: ${refused} (${Date.now() - t0} ms after the whisper)`);
        // a player standing in the box
        await truth().tp(member.name, { x: b.min.x + 2.5, y: G, z: b.min.z + 2.5 }, 0, 0);
        const inBox = await until(
          async () => {
            const r = await cmd(`!fill ${words(b)} stone`);
            return r[0]!.includes('is in or on the box') ? r[0] : undefined;
          },
          15_000,
          'the player in the box seen',
          500,
        );
        expect(inBox).toBe(`fill: cannot run it: ${member.name} is in or on the box (at ${b.min.x + 2} ${G} ${b.min.z + 2}): ask them to step off, then ask again`);
        note(`player in the box: ${inBox}`);
      } finally {
        await cmd('!set members none').catch(() => undefined);
        await member.close();
      }
      expect(await asGround(b)).toBe(0);
      // not loaded
      const far = box(X + 3000, G, Z, X + 3004, G + 2, Z + 4);
      const nl = (await cmd(`!fill ${words(far)} stone`))[0]!;
      expect(nl).toMatch(new RegExp(`^fill: cannot run it: the box is not loaded \\(${X + 3000} ${G} ${Z}\\): !goto near it first, then ask again$`));
      note(`not loaded: ${nl}`);
      // not op'd: the job fails with the server's words, nothing changes, nothing is kept for undo
      await coreCmd('deop', bot());
      await sleep(1500);
      const no = await runJob(`!fill ${words(b)} stone yes`, /^fill: (done|failed|\d+ of)/);
      expect(no.line).toBe("fill: failed: the server gives me member rights: operator commands need cheats on and me op'd (/op <my name> in the server console); nothing was changed");
      note(`not op'd: ${no.line}`);
      expect(await asGround(b)).toBe(0);
      await coreCmd('op', bot());
      await sleep(1500);
      expect((await cmd('!undo'))[0]).toMatch(/^undo: nothing to undo/);
      // the queue: refused without yes, run with it (a job with a result)
      const q = await cmd(`!queue add !fill ${words(b)} stone`);
      expect(q[0]).toMatch(/it changes the world at once: see its preview first \(type !fill \.\.\.\), then queue it with yes at the end/);
      const before = await listed();
      await cmd(`!queue add !fill ${words(b)} stone yes`);
      const end = await said(/^fill: (done|failed|\d+ of)/, before, 60_000);
      expect(end).toMatch(/^fill: done: 75 blocks/);
      const jobs = await until(
        async () => {
          const j = await panel.get<{
            queue: { ended: { command: string; state: string }[] };
          }>('/api/jobs');
          return j.queue.ended.find((e) => e.command.startsWith('!fill ') && e.state !== 'running');
        },
        20_000,
        'the queued job ended',
        500,
      );
      expect(jobs.state).toBe('done');
      note(`queue: ${q[0]} | ran: ${end} | job ${jobs.state}`);
      expect(await undo()).toMatch(/^undo: put back 75 blocks/);
      expect(await asGround(b)).toBe(0);
    },
    240_000,
  );
});
