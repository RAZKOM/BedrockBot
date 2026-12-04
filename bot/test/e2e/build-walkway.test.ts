// e2e (tag @bds), docs/build.md "Walkways", decision 0169: what the walkway and the water drop rely on, measured on BDS
// with one skills-level bot (build-probe.ts) on a flat, peaceful server with the truth pack (bds-build by default). Each
// case at two places: the e2e area (x and z about 37 000 to 39 000: the server's float32 positions in steps of 1/256)
// and an area about x 9 600 (steps of 1/1024):
//   level   a 1-wide strip 15 up: 11 blocks walked sneaking (walkway.ts walkPath: the pace), then the forward key held
//           sneaking against its end and against each side for 40 ticks: how far the body's middle goes past the
//           block's face (the sneak's edge rule), the bot's and the server's; never off
//   down    steps down of 1 and of 2 along the strip (walkway.ts stepDown): the ticks a step, the landing cell
//   up      a step up of 1 at the strip's end, beside the drop (walkway.ts stepUp: a jump, the sneak let go): lands?
//   place   from the strip's middle, sneaking, a block placed on each side and dug again (the build's skills): the
//           sneak key after it, the body still there
//   knock   (the e2e area only, difficulty easy for the case) the bot sneaking on a strip 12 up: a husk caged on a stub
//           beside it (its hits knock the bot towards the drop), then a skeleton on the ground 7 off: does the sneak hold
//           it on the strip? The clutch wanted as the runner wants it on a walkway (decision 0169 addendum 3);
//           BUILD_WALKWAY_KNOCK_WANT=0: the guard's own rule (the before)
//   drop    the water drop (descent.ts waterDrop, the fall guard's clutch) off a column of 16 and of 36 beside its own
//           continuous column, the landing in the next cell, a strip 4 high past it: the server's final feet in the
//           landing cell, the box's least gap to the column's face, the health lost
//   BUILD_WALKWAY=1         run it (with BDS_E2E=1)
//   BUILD_WALKWAY_ONLY      a regular expression of the cases to run (level|down|up|place|knock|drop)
//   BUILD_WALKWAY_OUT       a file the result lines are appended to
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), BUILD_VERBOSE=1.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FACE_GAP, waterDrop, yawTowards, type DropDeps } from '../../src/skills/build/descent.ts';
import { centreOn, holdEdge, stepDown, stepUp, walkPath, type WalkDeps } from '../../src/skills/build/walkway.ts';
import type { Vec3 } from '../../src/world/types.ts';
import type { TruthPos } from './act-truth.ts';
import { buildCmd, E2E, FEET_Y, prepareServer, privateArea, sleep } from './build-truth.ts';
import { connectProbeBot, truthOk, type ProbeBot } from './build-probe.ts';

const F = FEET_Y;
const RUN = E2E && process.env.BUILD_WALKWAY === '1';
const ONLY = process.env.BUILD_WALKWAY_ONLY ? new RegExp(process.env.BUILD_WALKWAY_ONLY) : undefined;
const want = (c: string): boolean => !ONLY || ONLY.test(c);
const OUT = process.env.BUILD_WALKWAY_OUT;

describe.skipIf(!RUN)('@bds build: walkways and the water drop measured (decision 0169)', () => {
  const area = privateArea();
  const sites = [
    { name: 'e2e area', x: area.x, z: area.z },
    { name: 'x 9600', x: 9600 + 256 * (area.cell % 8) + 64, z: 9600 + 256 * Math.floor(area.cell / 8) + 64 },
  ];
  const lines: string[] = [];
  let bot: ProbeBot | undefined;
  const say = (l: string): void => {
    lines.push(l);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${l}\n`);
  };
  const f2 = (n: number): string => n.toFixed(3);
  const pos = (): Vec3 => ({ ...bot!.loop.state.pos });
  const server = (): Promise<TruthPos> => truthOk<TruthPos>(bot!.truth, 'pos', [bot!.name]);
  const fill = (a: Vec3, b: Vec3, name: string): Promise<unknown> => truthOk(bot!.truth, 'fill', [a.x, a.y, a.z, b.x, b.y, b.z, name]);
  const set = (p: Vec3, name: string): Promise<unknown> => truthOk(bot!.truth, 'setblock', [p.x, p.y, p.z, name]);
  /** The site's box emptied above the ground (x -6..+6, z -4..+16, 40 up). */
  const wipe = async (s: { x: number; z: number }): Promise<void> => {
    await fill({ x: s.x - 6, y: F, z: s.z - 4 }, { x: s.x + 6, y: F + 20, z: s.z + 16 }, 'air');
    await fill({ x: s.x - 6, y: F + 21, z: s.z - 4 }, { x: s.x + 6, y: F + 40, z: s.z + 16 }, 'air');
  };
  /** The walkway mover on the input loop; `each` sees every tick's position. */
  const mover = (each?: (p: Vec3) => void): WalkDeps => ({
    position: () => (bot!.loop.state.ready ? pos() : undefined),
    onGround: () => bot!.loop.state.onGround,
    waitTicks: async (n) => {
      for (let i = 0; i < n; i++) {
        await bot!.loop.waitTicks(1);
        each?.(pos());
      }
    },
    move: (c) => bot!.loop.setCommand(c),
  });
  const corrections = (): number => bot!.loop.state.corrections;
  /** The bot on the ground beside the site first (the server loads its chunks: a fill there needs them). */
  const goSite = async (s: { x: number; z: number }): Promise<void> => {
    await bot!.teleport({ x: s.x - 4.5, y: F, z: s.z - 2.5 }, 0);
    await bot!.loop.waitTicks(40);
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await connectProbeBot('Walk');
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await buildCmd('difficulty', 'peaceful').catch(() => undefined);
      for (const s of sites) {
        await goSite(s).catch(() => undefined);
        await wipe(s).catch(() => undefined);
      }
      await bot.close().catch(() => undefined);
    }
    console.log(`[build-walkway e2e] area cell ${area.cell}\n  ${lines.join('\n  ')}`);
  }, 120_000);

  for (const site of sites) {
    const x = site.x;
    const z = site.z;

    it.skipIf(!want('level'))(`level (${site.name}): 11 blocks sneaking along a 1-wide strip 15 up, pushed against its end and sides: never off`, async () => {
      const b = bot!;
      await goSite(site);
      await wipe(site);
      await fill({ x, y: F + 15, z }, { x, y: F + 15, z: z + 11 }, 'stone');
      await b.loadout([['water_bucket', 1]]);
      await b.teleport({ x: x + 0.5, y: F + 16, z: z + 0.5 }, 0);
      const d = mover();
      holdEdge(d);
      await b.loop.waitTicks(6);
      const c0 = corrections();
      const path = Array.from({ length: 12 }, (_, i) => ({ x, y: F + 16, z: z + i }));
      const t0 = b.loop.state.tick;
      const w = await walkPath(d, path);
      const ticks = Number(b.loop.state.tick - t0);
      const sp = await server();
      say(`level ${site.name}: walkPath 11 blocks ${w.ok ? 'ok' : `failed (${w.why})`} in ${ticks} ticks (${f2(ticks / 11 / 20)} s a block), ${corrections() - c0} corrections, server at ${f2(sp.location.x - x)} ${f2(sp.location.y - F)} ${f2(sp.location.z - z)} (relative), onGround ${sp.isOnGround}`);
      expect(w.ok).toBe(true);
      // against the end (+z) and each side (+x, -x), sneaking, 40 ticks each: the middle's place past the face
      const pushes: [string, number, (p: Vec3) => number][] = [
        ['end +z', yawTowards(0, 1), (p) => p.z - (z + 12)],
        ['side +x', yawTowards(1, 0), (p) => p.x - (x + 1)],
        ['side -x', yawTowards(-1, 0), (p) => x - p.x],
      ];
      for (const [what, yaw, past] of pushes) {
        await centreOn(d, { x, y: F + 16, z: z + 11 });
        let most = -Infinity;
        const c1 = corrections();
        b.loop.setCommand({ yaw, pitch: 0, forward: 1, strafe: 0, sneak: true, sprint: false, jump: false });
        for (let i = 0; i < 40; i++) {
          await b.loop.waitTicks(1);
          most = Math.max(most, past(pos()));
        }
        holdEdge(d);
        await b.loop.waitTicks(4);
        const s = await server();
        say(`level ${site.name}: pushed ${what} 40 ticks sneaking: the middle at most ${f2(most)} past the face (the bot), the server's ${f2(past(s.location))}, feet y ${f2(s.location.y - F)} (16 on the strip), onGround ${s.isOnGround}, ${corrections() - c1} corrections`);
        expect(s.location.y).toBeGreaterThan(F + 15.9);
      }
      await centreOn(d, { x, y: F + 16, z: z + 11 });
      const back = await walkPath(d, [...path].reverse());
      say(`level ${site.name}: turned and walked back: ${back.ok ? 'ok' : `failed (${back.why})`} in ${back.ticks} ticks`);
      expect(back.ok).toBe(true);
    }, 120_000);

    it.skipIf(!want('down'))(`down (${site.name}): steps down of 1 and of 2 along the strip`, async () => {
      const b = bot!;
      await goSite(site);
      await wipe(site);
      await fill({ x, y: F + 15, z }, { x, y: F + 15, z: z + 3 }, 'stone');
      await set({ x, y: F + 14, z: z + 4 }, 'stone');
      await fill({ x, y: F + 12, z: z + 5 }, { x, y: F + 12, z: z + 7 }, 'stone');
      await b.loadout([['water_bucket', 1]]);
      await b.teleport({ x: x + 0.5, y: F + 16, z: z + 3.5 }, 0);
      const d = mover();
      holdEdge(d);
      await b.loop.waitTicks(6);
      const hp0 = b.world.self.health;
      for (const [from, to] of [
        [
          { x, y: F + 16, z: z + 3 },
          { x, y: F + 15, z: z + 4 },
        ],
        [
          { x, y: F + 15, z: z + 4 },
          { x, y: F + 13, z: z + 5 },
        ],
      ] as const) {
        const c0 = corrections();
        const r = await stepDown(d, from, to);
        await b.loop.waitTicks(4);
        const s = await server();
        say(`down ${site.name}: a step down of ${from.y - to.y}: ${r.ok ? 'ok' : `failed (${r.why})`} in ${r.ticks} ticks (${f2(r.ticks / 20)} s), server feet ${f2(s.location.x - x)} ${f2(s.location.y - F)} ${f2(s.location.z - z)} (cell ${to.z - z} at ${to.y - F}), ${corrections() - c0} corrections`);
        expect(r.ok).toBe(true);
        expect(Math.floor(s.location.z)).toBe(to.z);
        expect(Math.abs(s.location.y - to.y)).toBeLessThan(0.05);
      }
      say(`down ${site.name}: health lost ${hp0 - b.world.self.health}`);
    }, 120_000);

    it.skipIf(!want('up'))(`up (${site.name}): a step up of 1 at the strip's end, beside the drop`, async () => {
      const b = bot!;
      await goSite(site);
      await wipe(site);
      await fill({ x, y: F + 15, z }, { x, y: F + 15, z: z + 3 }, 'stone');
      await set({ x, y: F + 16, z: z + 4 }, 'stone');
      await b.loadout([['water_bucket', 1]]);
      let ok = 0;
      for (let k = 0; k < 3; k++) {
        await b.teleport({ x: x + 0.5, y: F + 16, z: z + 3.5 }, 0);
        const d = mover();
        holdEdge(d);
        await b.loop.waitTicks(6);
        const r = await stepUp(d, { x, y: F + 16, z: z + 3 }, { x, y: F + 17, z: z + 4 });
        await b.loop.waitTicks(4);
        const s = await server();
        const on = Math.abs(s.location.y - (F + 17)) < 0.05 && Math.floor(s.location.z) === z + 4;
        if (on) ok++;
        say(`up ${site.name}: try ${k + 1}: ${r.ok ? 'ok' : `failed (${r.why})`} in ${r.ticks} ticks, server feet y ${f2(s.location.y - F)} z ${f2(s.location.z - z)}${on ? '' : ' (not on the upper cell)'}`);
        if (s.location.y < F + 10) await sleep(500); // (fell: the next try teleports it back)
      }
      say(`up ${site.name}: ${ok} of 3 on the upper cell`);
    }, 120_000);

    it.skipIf(!want('place'))(`place (${site.name}): a block placed on each side from the strip and dug again, sneaking`, async () => {
      const b = bot!;
      await goSite(site);
      await wipe(site);
      await fill({ x, y: F + 15, z }, { x, y: F + 15, z: z + 4 }, 'stone');
      await b.loadout([
        ['water_bucket', 1],
        ['stone', 8],
        ['stone_pickaxe', 1],
      ]);
      await b.teleport({ x: x + 0.5, y: F + 16, z: z + 2.5 }, 0);
      const d = mover();
      holdEdge(d);
      await b.loop.waitTicks(6);
      for (const cell of [
        { x: x + 1, y: F + 15, z: z + 2 },
        { x: x - 1, y: F + 15, z: z + 2 },
        { x, y: F + 15, z: z + 5 },
      ]) {
        const p0 = pos();
        const pr = await b.skills.place(cell, { item: 'stone' });
        const sneakAfterPlace = b.loop.command.sneak;
        holdEdge(d);
        await b.loop.waitTicks(4);
        const s1 = await server();
        const dr = await b.skills.dig(cell);
        const sneakAfterDig = b.loop.command.sneak;
        holdEdge(d);
        await b.loop.waitTicks(4);
        const s2 = await server();
        const moved = Math.hypot(pos().x - p0.x, pos().z - p0.z);
        say(`place ${site.name}: ${cell.x - x} ${cell.y - F} ${cell.z - z}: placed ${pr.ok ? 'ok' : `no (${pr.reason ?? '?'})`}, the sneak key after it ${String(sneakAfterPlace)}, dug ${dr.ok ? 'ok' : `no (${dr.reason ?? '?'})`}, the sneak key after it ${String(sneakAfterDig)}; server feet y ${f2(s1.location.y - F)} then ${f2(s2.location.y - F)}, the bot moved ${f2(moved)}`);
        expect(s2.location.y).toBeGreaterThan(F + 15.9);
      }
    }, 120_000);

    it.skipIf(!want('drop'))(`drop (${site.name}): the water drop beside its own column of 16 and of 36: down in the landing cell, the server's feet there`, async () => {
      const b = bot!;
      for (const [h, n] of [
        [16, 3],
        [36, 2],
      ] as const) {
        for (let k = 0; k < n; k++) {
          await goSite(site);
      await wipe(site);
          await fill({ x, y: F, z }, { x, y: F + h - 1, z }, 'stone');
          await fill({ x: x + 2, y: F, z }, { x: x + 2, y: F + 3, z }, 'stone');
          await b.loadout([['water_bucket', 1]]);
          await b.teleport({ x: x + 0.5, y: F + h, z: z + 0.5 }, -90);
          await b.loop.waitTicks(10);
          let fix: { y: number; onGround: boolean; count: number } | undefined;
          const off = b.loop.onEvent((e) => {
            if (e.kind === 'correction') fix = { y: e.server.y, onGround: e.onGround, count: e.count };
          });
          let gap = Infinity;
          const falls = b.skills.falls;
          const mv = mover((p) => {
            if (p.y < F + h - 0.01) gap = Math.min(gap, p.x - 0.3 - (x + 1));
          });
          const deps: DropDeps = {
            position: () => mv.position(),
            onGround: () => mv.onGround(),
            inWater: () => b.loop.state.inWater,
            waitTicks: (n) => mv.waitTicks(n),
            move: (c) => mv.move(c),
            bucketReady: () => Promise.resolve(falls.bucketSlot() >= 0 ? true : 'no water bucket in the hotbar'),
            want: (on, from) => {
              falls.wanted = on ? () => true : () => false;
              falls.wantedFrom = on && from !== undefined ? () => from : () => undefined;
            },
            fix: () => fix,
            clutching: () => falls.busy,
            health: () => b.world.self.health,
          };
          const hp0 = b.world.self.health;
          const c0 = corrections();
          let r;
          try {
            r = await waterDrop(deps, { x: x + 1, y: F, z });
          } finally {
            off();
          }
          await b.loop.waitTicks(10);
          const s = await server();
          const inCell = Math.floor(s.location.x) === x + 1 && Math.floor(s.location.z) === z && Math.abs(s.location.y - F) < 0.05;
          say(
            `drop ${site.name}: ${h} down, try ${k + 1}: ${r.ok ? 'ok' : `failed (${r.why})`} in ${r.ticks} ticks, off the middle ${r.off ?? '?'}, health lost ${hp0 - b.world.self.health}, ` +
              `the box's least gap to the column ${f2(gap)} (FACE_GAP ${FACE_GAP}), server feet ${f2(s.location.x - x)} ${f2(s.location.y - F)} ${f2(s.location.z - z)}${inCell ? ' (in the landing cell)' : ' (NOT in the landing cell)'}, ${corrections() - c0} corrections, clutch ${falls.last?.placed ? 'placed' : 'none'}`,
          );
          expect(r.ok).toBe(true);
          expect(inCell).toBe(true);
          expect(gap).toBeGreaterThan(0);
        }
      }
    }, 300_000);
  }

  // (a skeleton 7 off on the ground shot nothing in 40 s in the first run: a husk, which does not burn at noon, in a cage
  // of glass on a stub beside the strip, its one open side the bot's cell: its hits knock the bot towards the drop)
  for (const mob of ['husk', 'skeleton'] as const) {
    it.skipIf(!want('knock'))(`knock (e2e area): a ${mob} hits the bot sneaking on a strip 12 up`, async () => {
      const b = bot!;
      const { x, z } = sites[0]!;
      await goSite(sites[0]!);
      await wipe(sites[0]!);
      await fill({ x, y: F + 12, z }, { x, y: F + 12, z: z + 6 }, 'stone');
      if (mob === 'husk') {
        // the stub at x + 1 (its floor), glass round it but on the bot's side
        await set({ x: x + 1, y: F + 12, z: z + 3 }, 'stone');
        await fill({ x: x + 1, y: F + 13, z: z + 2 }, { x: x + 2, y: F + 14, z: z + 2 }, 'glass');
        await fill({ x: x + 1, y: F + 13, z: z + 4 }, { x: x + 2, y: F + 14, z: z + 4 }, 'glass');
        await fill({ x: x + 2, y: F + 13, z: z + 3 }, { x: x + 2, y: F + 14, z: z + 3 }, 'glass');
        await set({ x: x + 1, y: F + 15, z: z + 3 }, 'glass');
      }
      await b.loadout([['water_bucket', 1]]);
      await b.teleport({ x: x + 0.5, y: F + 13, z: z + 3.5 }, 90);
      const d = mover();
      holdEdge(d);
      await b.loop.waitTicks(6);
      const hp0 = b.world.self.health;
      const falls0 = b.skills.falls.last;
      const want = process.env.BUILD_WALKWAY_KNOCK_WANT !== '0';
      if (want) b.skills.falls.wanted = () => true; // (runner.ts walkwayClutch: any fall off a walkway is the clutch's)
      let hits = 0;
      let last = hp0;
      let off = false;
      let lowest = Infinity;
      let far = 0;
      await buildCmd('difficulty', 'easy');
      try {
        if (mob === 'husk') await buildCmd('summon', 'husk', String(x + 1), String(F + 13), String(z + 3));
        else {
          await buildCmd('summon', 'skeleton', String(x + 7), String(F), String(z + 3));
          await buildCmd('replaceitem', 'entity', '@e[type=skeleton]', 'slot.armor.head', '0', 'leather_helmet').catch(() => undefined);
        }
        const t0 = Date.now();
        while (Date.now() - t0 < 40_000 && hits < 4 && !off) {
          await b.loop.waitTicks(1);
          holdEdge(d);
          const h = b.world.self.health;
          if (h < last) hits++;
          last = h;
          const q = pos();
          lowest = Math.min(lowest, q.y);
          far = Math.max(far, Math.abs(q.x - (x + 0.5)), Math.abs(q.z - (z + 3.5)));
          if (q.y < F + 12.5) off = true;
        }
      } finally {
        // (a fall under way is the guard's to the end: the wish kept until the body is down)
        for (let i = 0; i < 100 && !b.loop.state.onGround; i++) await b.loop.waitTicks(1);
        await buildCmd('kill', `@e[type=${mob}]`).catch(() => undefined);
        await buildCmd('kill', '@e[type=arrow]').catch(() => undefined);
        await buildCmd('difficulty', 'peaceful').catch(() => undefined);
        b.skills.falls.wanted = () => false;
      }
      await b.loop.waitTicks(20);
      const s = await server();
      const clutched = b.skills.falls.last !== falls0 && b.skills.falls.last?.placed === true;
      say(`knock e2e area (${mob}, the clutch ${want ? 'wanted' : 'by its own rule'}): ${hits} hits in the sneak hold, health ${hp0} -> ${b.world.self.health}, ${off ? 'knocked OFF the strip' : 'stayed on the strip'} (the middle at most ${f2(far)} from the cell's middle, lowest feet y ${f2(lowest - F)}), server feet ${f2(s.location.x - x)} ${f2(s.location.y - F)} ${f2(s.location.z - z)}, ${clutched ? 'the clutch placed water' : 'no clutch'}`);
      await wipe(sites[0]!);
    }, 120_000);
  }
});
