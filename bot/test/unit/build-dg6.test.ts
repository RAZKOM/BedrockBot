// Track DG6 (decision 0170 addendum 4, docs/build.md "Design"): a design's or a preset's build gets what it needs from
// home by itself (as if `fetch` was given), and a build the owner started that is refused says so at a level the player
// sees (BUILD_REFUSED: quiet, a reply), its full text kept for the panel's build card. Seen on the Realm: `!build design
// cherry_blossom_pagoda_keep` dug its site, then its site part was refused (`add fetch to get, craft and smelt them
// first`) at the verbose level, so the bot stood idle with no line the owner could see.
import { describe, expect, it } from 'vitest';
import { BUILD_REFUSED, BuildController, withFetch, type BuildHost } from '../../src/chat/commands-build.ts';
import type { TagLike } from '../../src/chat/levels.ts';
import type { ChatLine } from '../../src/chat/text.ts';
import { silentLogger } from '../../src/log.ts';
import { PRESETS_DIR, presetPath, shippedPresets } from '../../src/skills/build/design/presets.ts';
import { loadStructure } from '../../src/skills/build/formats/index.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { FakeBot, FakeInventory, FlatWorld } from './skills/build-fakes.ts';

const F = -60;
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };

function host(inv: Record<string, number> = {}): { h: BuildHost; dispatched: string[] } {
  const world = new FlatWorld();
  const bot = new FakeBot(world, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
  const dispatched: string[] = [];
  const h: BuildHost = {
    world,
    position: () => bot.feet,
    inventory: bot.inv,
    throwawayMin: () => 16,
    scaffold: () => true,
    processes: new ProcessManager(),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    dispatch: (_line, c) => {
      dispatched.push(c);
    },
    load: (name) => loadStructure(name, [PRESETS_DIR]), // (the bot's build folders hold the shipped presets too)
    preset: (name) => {
      const x = shippedPresets().get(name);
      const f = presetPath(name);
      return x && f ? { ...x, file: f } : undefined;
    },
    say: () => undefined,
    log: silentLogger,
  };
  return { h, dispatched };
}

async function cmd(c: BuildController, text: string): Promise<[string, TagLike | undefined][]> {
  const out: [string, TagLike | undefined][] = [];
  await c.run(LINE, text.split(' '), (m: string, tag?: TagLike) => out.push([m, tag]));
  return out;
}

describe('Track DG6: a design or preset build fetches by itself; a refusal is said where the player sees it', () => {
  it('withFetch: `fetch` added once, the other flags kept', () => {
    expect(withFetch([])).toEqual(['fetch']);
    expect(withFetch(['skip', 'missing'])).toEqual(['fetch', 'skip', 'missing']);
    expect(withFetch(['fetch', 'skip', 'missing'])).toEqual(['fetch', 'skip', 'missing']);
  });

  it('`!build preset <name>` with nothing carried is not refused for its blocks: every part it starts fetches', async () => {
    const { h, dispatched } = host();
    const c = new BuildController(h);
    const out = await cmd(c, `preset farm_shed 10 ${F} 10`);
    expect(out.map(([m]) => m).join('\n')).not.toContain('add fetch');
    // its fetch ran: a part dispatched with `fetch`, a `!get`, or (no recipes on this fake) the fetch's own refusal of
    // what nothing makes, which an alert says (never the plain build's `add fetch` refusal)
    const first = dispatched[0] ?? '';
    expect(/^build (preset|design) \S+ .*\bfetch\b/.test(first) || first.startsWith('get ') || (out[0]?.[0] ?? '').startsWith('build: nothing fetched: '), JSON.stringify(out)).toBe(true);
  });

  it('a build refused for its blocks says its first line quiet, as a reply (the player sees it), the rest plain', async () => {
    const { h } = host({ cobblestone: 10 });
    const c = new BuildController(h);
    const out = await cmd(c, `fill 2 ${F} 2 6 ${F + 2} 6 cobblestone`);
    expect(out[0]![0]).toMatch(/^build: fill 5x3x5 cobblestone: .*\(add fetch to get, craft and smelt them first\)$/);
    expect(out[0]![1]).toEqual(BUILD_REFUSED);
    expect(BUILD_REFUSED).toEqual({ level: 'quiet', priority: 'reply' });
    expect(out.slice(1).every(([, t]) => t === undefined)).toBe(true);
    // the full text stays for the build card (`!build more` pages it)
    expect(c.more(1, 'refused').join('\n')).toContain('add fetch to get');
  });

  it('an instant build (Track B33: the op\'d world\'s commands) fetches nothing: its cells are read, no part dispatched', () => {
    const { h, dispatched } = host();
    const c = new BuildController(h);
    const cells = c.instantCells(['preset', 'farm_shed', '10', String(F), '10']);
    expect(typeof cells === 'string' ? cells : cells.instant).toBe(`!build preset farm_shed 10 ${F} 10 0 instant`);
    expect(typeof cells !== 'string' && cells.cells.blocks.length > 0).toBe(true);
    expect(dispatched).toEqual([]);
  });

  it('a build it cannot read is refused at the same level', async () => {
    const { h } = host();
    const c = new BuildController(h);
    const out = await cmd(c, 'design');
    expect(out).toHaveLength(1);
    expect(out[0]![1]).toEqual(BUILD_REFUSED);
  });
});
