// docs/build.md "Commands": `!build` on fakes: parsing, materials replies, refusing and
// fetching missing blocks, the build as a user process (status, stop, done line), the NL step text.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { Chat, parseOwners } from '../../src/chat/chat.ts';
import { currentTag, type TagLike } from '../../src/core/levels.ts';
import { inScope, newScope } from '../../src/core/scope.ts';
import type { Logger } from '../../src/log.ts';
import { connectAndSpawn, setup } from './connection-fakes.ts';
import { buildRuns } from '../../src/chat/commands-home.ts';
import { BUILD_ALERT, BUILD_START, BuildController, FetchProcess, filesLines, HANDED_PASSES, kitItem, LAND_MARGIN, landOff, pickUpPasses, REFUSED_KEEP_MS, stepCommand, unknownLines, type BuildBoxes, type BuildHost } from '../../src/chat/commands-build.ts';
import { billOf, freeSlotsOf, inventoryFullWhy, nextFetchStep, type Bill } from '../../src/skills/build/bill.ts';
import { withoutMissing } from '../../src/skills/build/skip.ts';
import { resolveBringItem } from '../../src/skills/home/bring.ts';
import type { Cell } from '../../src/skills/build/types.ts';
import type { Structure } from '../../src/skills/build/formats/index.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { SMELTS } from '../../src/skills/food/smelt.ts';
import type { ItemStack } from '../../src/world/types.ts';
import type { ChatLine } from '../../src/core/text.ts';
import { silentLogger } from '../../src/log.ts';
import { BuildProgress } from '../../src/skills/build/progress.ts';
import { BuildRunner, type RunnerSupply } from '../../src/skills/build/runner.ts';
import { buildStepText, lineColumns, parseSpec, unknownRefusal } from '../../src/skills/build/spec.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { FakeBot, FakeInventory, FlatWorld } from './skills/build-fakes.ts';

const F = -60;
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };

function host(inv: Record<string, number> = {}): { h: BuildHost; said: string[]; dispatched: string[]; bot: FakeBot; pm: ProcessManager } {
  const world = new FlatWorld();
  const bot = new FakeBot(world, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
  const pm = new ProcessManager();
  const said: string[] = [];
  const dispatched: string[] = [];
  const h: BuildHost = {
    world,
    position: () => bot.feet,
    inventory: bot.inv,
    throwawayMin: () => 16,
    scaffold: () => true,
    processes: pm,
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    dispatch: (_line, c) => {
      dispatched.push(c);
    },
    load: () => {
      throw new Error('no files');
    },
    say: (m) => said.push(m),
    log: silentLogger,
  };
  return { h, said, dispatched, bot, pm };
}

async function cmd(c: BuildController, text: string): Promise<string[]> {
  const out: string[] = [];
  await c.run(LINE, text.split(' '), (m) => out.push(m));
  return out;
}

/**
 * A condition wait that fails loudly: polled every 5 ms up to a 110 s hang guard, under the test's 120 s (Track B22: a loaded machine ran past the
 * old 200 x 5 ms, which returned silently, and the large build's own 400 x 20 ms loop on top).
 */
const until = async (fn: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!fn()) throw new Error('the condition did not hold in 110 s');
    },
    { timeout: 110_000, interval: 5 },
  );
};

describe('!build', () => {
  it('materials for a 10x4 wall with an empty inventory', async () => {
    const { h } = host();
    const c = new BuildController(h);
    // then the bill (the reserve's 16 got with the 40)
    const lines = ['materials for wall 10x4 cobblestone: 40 cobblestone; need 40 more cobblestone (throwaway reserve 16 short, never built with)', 'bill for wall 10x4 cobblestone: cobblestone 40: have none; get 40 with !get', 'bill: !get 56 cobblestone'];
    expect(await cmd(c, `materials wall 0 ${F} 5 9 5 4 cobblestone`)).toEqual(lines);
    expect(await cmd(c, 'materials')).toEqual(lines);
  });

  it('refuses a build without the blocks, and says how to fetch them', async () => {
    const { h, pm } = host({ cobblestone: 10 });
    const c = new BuildController(h);
    const r = await cmd(c, `fill 2 ${F} 2 6 ${F + 2} 6 cobblestone`);
    expect(r).toEqual([
      'build: fill 5x3x5 cobblestone: 75 cobblestone; need 75 more cobblestone (throwaway reserve 6 short, never built with) (add fetch to get, craft and smelt them first)',
      'bill for fill 5x3x5 cobblestone: cobblestone 75: have none; get 75 with !get',
      'bill: !get 81 cobblestone',
    ]);
    expect(pm.userProcesses()).toHaveLength(0);
  });

  it('fetch runs !get for the missing blocks first, and stops when a command changes nothing', async () => {
    const { h, dispatched } = host({ dirt: 16 });
    const c = new BuildController(h);
    const r = await cmd(c, `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(dispatched).toEqual(['get cobblestone 40']);
    expect(r[0]).toBe('build wall 10x4 cobblestone: fetching first: !get 40 cobblestone; about 31 s in all');
    expect(r[1]).toBe('build: fetch for wall 10x4 cobblestone stopped after 1 command: !get cobblestone 40 changed nothing');
  });

  it('Track B11: a fetch step that brought none of its item twice is not run a third time', async () => {
    // the get brings something else each time (an ore mined without Silk Touch drops its raw metal): the inventory
    // changes, so the same-command check never stopped it (`!get copper_ore 2` ran 30 times in one round)
    const { h, dispatched, bot } = host({ dirt: 16 });
    const slotsOf = (b: FakeBot) => () => [...b.inv.items.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
    h.slots = slotsOf(bot);
    h.dispatch = (_line, c) => {
      dispatched.push(c);
      bot.inv.add('gravel', 1);
    };
    const c = new BuildController(h);
    const r = await cmd(c, `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(dispatched).toEqual(['get cobblestone 40', 'get cobblestone 40']);
    expect(r[1]).toBe('build: fetch for wall 10x4 cobblestone stopped after 2 commands: !get cobblestone 40 brought no cobblestone 2 times');
    // a get that brings its item goes on as before
    const ok = host({ dirt: 16 });
    ok.h.slots = slotsOf(ok.bot);
    ok.h.dispatch = (_line, x) => {
      ok.dispatched.push(x);
      ok.bot.inv.add('cobblestone', 14);
    };
    await cmd(new BuildController(ok.h), `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(ok.dispatched).toEqual(['get cobblestone 40', 'get cobblestone 26', 'get cobblestone 12']);
  });

  it('Track B15: a step that brought nothing twice away from home still gets its try at home', async () => {
    // the first try changes the inventory (a crafting table made, then no cell to set it down), the second changes
    // nothing: the walk home, then the try there (it used to stop at home before it ran: `brought no ... 2 times`)
    const { h, dispatched, bot } = host({ dirt: 16 });
    h.slots = () => [...bot.inv.items.entries()].filter(([, n]) => n > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
    h.dispatch = (_line, c) => {
      dispatched.push(c);
      if (dispatched.length === 1) bot.inv.add('gravel', 1);
    };
    const approached: unknown[] = [];
    h.home = () => ({ x: 40, y: F, z: 40 });
    h.approach = (p) => {
      approached.push(p);
      return Promise.resolve(true);
    };
    const r = await cmd(new BuildController(h), `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(approached).toEqual([{ x: 40, y: F, z: 40 }]);
    expect(dispatched).toEqual(['get cobblestone 40', 'get cobblestone 40', 'get cobblestone 40']);
    expect(r[1]).toBe('build: fetch for wall 10x4 cobblestone stopped after 3 commands: !get cobblestone 40 changed nothing');
  });

  it('Track B3: a fetch step that changed nothing away from home is tried once more at home', async () => {
    const { h, dispatched } = host({ dirt: 16 });
    const approached: unknown[] = [];
    h.home = () => ({ x: 40, y: F, z: 40 });
    h.approach = (p) => {
      approached.push(p);
      return Promise.resolve(true);
    };
    const c = new BuildController(h);
    const r = await cmd(c, `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(dispatched).toEqual(['get cobblestone 40', 'get cobblestone 40']);
    expect(approached).toEqual([{ x: 40, y: F, z: 40 }]);
    expect(r[1]).toBe('build: fetch for wall 10x4 cobblestone stopped after 2 commands: !get cobblestone 40 changed nothing');
    // at home already: no walk, no second try
    const near = host({ dirt: 16 });
    near.h.home = () => ({ x: 2, y: F, z: 2 });
    near.h.approach = (p) => {
      approached.push(p);
      return Promise.resolve(true);
    };
    await cmd(new BuildController(near.h), `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(near.dispatched).toEqual(['get cobblestone 40']);
    expect(approached).toHaveLength(1);
  });

  it('Track B3: a round short of scaffold blocks gets them, the carried ones counted once', () => {
    // 20 cobblestone carried (16 of them the reserve), a peak of 21: 1 short (the scaffold takes the reserve too); the
    // usable 4 beyond the reserve are the scaffold's already, so they do not cover it a second time (e2e castle: a
    // round that brought nothing, then a column top with no block)
    const { h } = host({ cobblestone: 20, stone_bricks: 10 });
    const c = new BuildController(h);
    const bill = c.billFor({ materials: { stone_bricks: 10 }, scaffoldPeak: 21 });
    expect(bill.ok).toBe(false);
    expect(bill.get).toEqual([expect.objectContaining({ item: 'cobblestone', n: 1 })]);
    // the build's own cobblestone is still covered by what is carried beyond the reserve: 10 placed, 21 scaffold, 30
    // carried -> 1 short
    const own = host({ cobblestone: 30 });
    const b2 = new BuildController(own.h).billFor({ materials: { cobblestone: 10 }, scaffoldPeak: 21 });
    expect(b2.get).toEqual([expect.objectContaining({ item: 'cobblestone', n: 1 })]);
    // enough carried: nothing to fetch
    const enough = host({ cobblestone: 21, stone_bricks: 10 });
    expect(new BuildController(enough.h).billFor({ materials: { stone_bricks: 10 }, scaffoldPeak: 21 }).ok).toBe(true);
  });

  it('builds as a user process: building ..., status, the done line', async () => {
    const { h, said, pm, bot } = host({ cobblestone: 75, dirt: 16 });
    const c = new BuildController(h);
    const r = await cmd(c, `fill 2 ${F} 2 6 ${F + 2} 6 cobblestone`);
    expect(r).toEqual(['building fill 5x3x5 cobblestone: 75 to place; about 30 s']);
    await until(() => said.length > 0);
    expect(said[0]).toMatch(/^build fill 5x3x5 cobblestone: done, 75 \/ 75 placed, 0 skipped in \d+ s/);
    expect(pm.userProcesses()).toHaveLength(0);
    expect(bot.world.name({ x: 4, y: F + 1, z: 4 })).toBe('cobblestone');
    expect(await cmd(c, 'status')).toEqual([`build: idle (last: ${said[0]})`]);
  });

  it('stop ends the build; status while it runs', async () => {
    const { h, pm, bot } = host({ stone: 100 });
    const c = new BuildController(h);
    let n = 0;
    let line = '';
    bot.onStep = () => {
      if (++n === 3) {
        line = c.status();
        pm.hold();
      }
    };
    await cmd(c, `floor 2 ${F} 0 9 0 stone`);
    await until(() => line !== '');
    expect(line).toMatch(/^build: [0-2] \/ 8 placed, 0 skipped/);
    expect(c.status()).toMatch(/\(paused\)$/);
    expect(await cmd(c, 'stop')).toEqual([expect.stringMatching(/^stopped build floor 8x1 stone: \d \/ 8 placed, 0 skipped$/)]);
    expect(pm.userProcesses()).toHaveLength(0);
    expect(await cmd(c, 'stop')).toEqual(['build: nothing to stop']);
  });

  it('Track B1: materials of a file list its refused blocks with their reasons; the build places the rest', async () => {
    const { h, said } = host({ oak_stairs: 2, dirt: 16 });
    h.load = (name) => ({
      name,
      file: `${name}.mcstructure`,
      size: { x: 3, y: 1, z: 1 },
      blocks: [
        { pos: { x: 0, y: 0, z: 0 }, name: 'oak_stairs', states: { weirdo_direction: 0, upside_down_bit: false } },
        { pos: { x: 1, y: 0, z: 0 }, name: 'lava', states: { liquid_depth: 0 } },
        { pos: { x: 2, y: 0, z: 0 }, name: 'oak_stairs', states: { weirdo_direction: 0, upside_down_bit: false } },
      ],
    });
    const c = new BuildController(h);
    expect(await cmd(c, `materials file hut 2 ${F} 2`)).toEqual(['materials for file hut at 2 -60 2: 2 oak_stairs; have everything; 1 refused (lava: no liquids)']);
    const r = await cmd(c, `file hut 2 ${F} 2`);
    expect(r[0]).toMatch(/^building file hut at 2 -60 2: 2 to place, 1 refused \(lava: no liquids\)/);
    await until(() => said.length > 0);
    // an end line over the line budget goes on in a second line (at most REPLY_LINES)
    await until(() => said.join(' ').includes('refused'));
    expect(said.length).toBeLessThanOrEqual(3);
    expect(said.join(' ')).toMatch(/^build file hut at 2 -60 2: done, 2 \/ 2 placed, 0 skipped in \d+ s.*;\s?1 refused \(lava: no liquids\)$/);
    // what is missing, by kind and count
    expect(said.join(' ')).toMatch(/; missing: 1 lava; /);
  });

  it('Track B14: the end line says what is missing by kind and count, and how many banners came plain', async () => {
    const { h, said, bot } = host({ stone: 4, 'banner/15': 2, dirt: 16 });
    // (the fake server names a placed block after its item: a banner item placed is the banner on the wall)
    h.runner = (plan, hooks) => {
      const d = bot.deps();
      return new BuildRunner(plan, {
        ...d,
        ...hooks,
        place: async (p, o) => {
          const r = await d.place(p, o);
          if (r.ok && (Array.isArray(o.item) ? o.item[0] : o.item) === 'banner/15') bot.world.set(p, 'wall_banner', { facing_direction: 3 });
          return r;
        },
      });
    };
    h.load = (name) => ({
      name,
      file: `${name}.mcstructure`,
      size: { x: 4, y: 2, z: 2 },
      blocks: [
        ...[0, 1, 2, 3].map((x) => ({ pos: { x, y: 0, z: 0 }, name: 'stone' })),
        { pos: { x: 0, y: 0, z: 1 }, name: 'wall_banner', states: { facing_direction: 3, colour: 'white' } },
        { pos: { x: 1, y: 0, z: 1 }, name: 'wall_banner', states: { facing_direction: 3, colour: 'white' } },
        // a banner whose colour the file does not give, lava, two living coral fans: refused
        { pos: { x: 2, y: 0, z: 1 }, name: 'wall_banner', states: { facing_direction: 3 } },
        { pos: { x: 3, y: 0, z: 1 }, name: 'lava' },
        { pos: { x: 2, y: 1, z: 0 }, name: 'brain_coral_fan' },
        { pos: { x: 3, y: 1, z: 0 }, name: 'brain_coral_fan' },
      ],
    });
    const c = new BuildController(h);
    const r = await cmd(c, `file hut 2 ${F} 2`);
    expect(r[0]).toMatch(/^building file hut at 2 -60 2: 6 to place, 4 refused/);
    await until(() => said.join(' ').includes('refused'));
    const end = said.join(' ');
    expect(end).toMatch(/^build file hut at 2 -60 2: done, 6 \/ 6 placed, 0 skipped in \d+ s/);
    // (the counts before the lists)
    expect(end).toContain('; 2 banners plain (a pattern is not placed); missing: 2 brain_coral_fan, 1 lava, 1 wall_banner');
  });

  it('usage and errors', async () => {
    const { h } = host();
    const c = new BuildController(h);
    expect((await cmd(c, 'fly'))[0]).toMatch(/^build: unknown build "fly"/);
    expect(await cmd(c, 'fill 1 2 3')).toEqual(['build: fill x1 y1 z1 x2 y2 z2 <block>']);
    expect(await cmd(c, 'pillar 0 0 0 3 water')).toEqual(['build: water: no liquids']);
    expect(await cmd(c, 'file hut')).toEqual(['build: no files']);
  });
});

// the fetch through the bill on fakes: the home chests, a crafter, a furnace and a smelter that act at once
const fx = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const R: Record<string, { out: number; in: Record<string, number>; table?: boolean }> = {
  oak_planks: { out: 4, in: { oak_log: 1 } },
  crafting_table: { out: 1, in: { oak_planks: 4 } },
  oak_stairs: { out: 4, in: { oak_planks: 6 }, table: true },
  oak_slab: { out: 6, in: { oak_planks: 3 }, table: true },
  stone_bricks: { out: 4, in: { stone: 4 } },
  furnace: { out: 1, in: { cobblestone: 8 }, table: true },
};

function fetchHost(inv: Record<string, number>, home: Record<string, number>, structure: Structure) {
  const t = host(inv);
  const homeLeft = new Map(Object.entries(home));
  let furnace = false;
  let clock = 0;
  const items = t.bot.inv;
  const craft = (item: string, n: number): void => {
    const r = R[item]!;
    if (r.table && items.count('crafting_table') === 0) craft('crafting_table', 1);
    const crafts = Math.ceil(n / r.out);
    for (const [k, v] of Object.entries(r.in)) {
      const short = v * crafts - items.count(k);
      if (short > 0) craft(k, short);
      items.add(k, -v * crafts);
    }
    items.add(item, crafts * r.out);
  };
  const slots = (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
  t.h.slots = slots;
  t.h.bill = () => ({ recipes, chain: {}, furnaceNear: () => furnace, home: () => new Map(homeLeft) });
  t.h.now = () => clock;
  t.h.sleep = async (ms) => {
    clock += ms;
    await Promise.resolve();
  };
  t.h.load = () => ({ ...structure, file: 'test' });
  t.h.dispatch = (_l, c) => {
    t.dispatched.push(c);
    const w = c.split(' ');
    if (w[0] === 'bring') {
      // `!bring <item> <n>`: n in all, what is carried counting first (the bill names carried + home)
      const n = Math.min(Math.max(0, Number(w[2]) - items.count(w[1]!)), homeLeft.get(w[1]!) ?? 0);
      homeLeft.set(w[1]!, (homeLeft.get(w[1]!) ?? 0) - n);
      items.add(w[1]!, n);
    } else if (w[0] === 'craft') craft(w[1]!, Number(w[2]));
    else if (w[0] === 'furnace') {
      if (items.count('furnace') === 0) craft('furnace', 1);
      items.add('furnace', -1);
      furnace = true;
    } else if (w[0] === 'smelt') {
      const n = Number(w[2]);
      items.add(w[1]!, -n);
      items.add(SMELTS[w[1]!]!, n);
      items.add('oak_planks', -Math.ceil(n / 1.5));
    }
  };
  return Object.assign(t, { homeLeft });
}

describe('fetch through the bill (Track B2)', () => {
  const blocks = (names: string[]) => names.map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name }));
  const S: Structure = { name: 'hut', size: { x: 6, y: 1, z: 1 }, blocks: blocks(['oak_planks', 'oak_planks', 'oak_stairs', 'oak_stairs', 'glass', 'stone_bricks']), format: 'schem' };

  it('brings from home, crafts, sets a furnace down, smelts, crafts what waited, then builds', async () => {
    const t = fetchHost({ dirt: 16 }, { oak_log: 10, sand: 4, cobblestone: 20 }, S);
    const c = new BuildController(t.h);
    const r = await cmd(c, 'file hut 2 -60 5 fetch');
    expect(r[0]).toMatch(/^build file hut at 2 -60 5: fetching first: from home: /);
    expect(t.dispatched[0]).toMatch(/^bring oak_log \d+ home$/);
    expect(t.dispatched).toContain('furnace');
    const at = (x: string) => t.dispatched.findIndex((d) => d.startsWith(x));
    expect(at('furnace')).toBeGreaterThan(at('bring cobblestone'));
    expect(at('smelt cobblestone')).toBeGreaterThan(at('furnace'));
    expect(at('craft stone_bricks')).toBeGreaterThan(at('smelt cobblestone'));
    expect(at('smelt sand')).toBeGreaterThan(at('furnace'));
    expect(r[r.length - 1]).toBe('building file hut at 2 -60 5: 6 to place; about 2 s');
    expect(c.fetched).toEqual(t.dispatched);
    await until(() => t.said.length > 0);
    expect(t.said[0]).toMatch(/^build file hut at 2 -60 5: done, 6 \/ 6 placed/);
    expect(t.bot.world.name({ x: 6, y: F, z: 5 })).toBe('glass');
  });

  it('the fetch is a user process: status names the step, !build stop and !stop end it', async () => {
    class Step extends BaseProcess {
      readonly kind = 'user' as const;
      readonly name: string;
      constructor(name: string) {
        super();
        this.name = name;
      }
      get priority(): number {
        return PRIORITY.user;
      }
      protected run(): void {}
      protected halt(): void {}
      status() {
        return { line: this.name };
      }
    }
    for (const how of ['build stop', 'stop'] as const) {
      const t = fetchHost({ dirt: 16 }, { oak_log: 10, sand: 4, cobblestone: 20 }, S);
      const seen: string[] = [];
      let n = 0;
      const sleep0 = t.h.sleep!.bind(t.h);
      t.h.dispatch = (_l, command) => {
        t.dispatched.push(command);
        t.pm.add(new Step(command.split(' ')[0]!));
      };
      const c = new BuildController(t.h);
      t.h.sleep = async (ms) => {
        if (++n === 5) {
          seen.push(c.status(), t.pm.userProcesses().map((p) => p.name).sort().join(','));
          if (how === 'build stop') seen.push(c.stop());
          else seen.push(t.pm.stopUser().join(','));
        }
        await sleep0(ms);
      };
      const r = await cmd(c, 'file hut 2 -60 5 fetch');
      expect(seen[0]).toMatch(/^build: fetching materials for file hut at 2 -60 5: step 1, !bring oak_log \d+ home \(\d+ s; \d+ s in all\)$/);
      expect(seen[1]).toBe('bring,build,build-hold'); // the hold keeps the chores off between the steps
      if (how === 'build stop') {
        expect(seen[2]).toMatch(/^build: fetch for file hut at 2 -60 5 cancelled \(at step 1, !bring oak_log \d+ home\)$/);
        expect(t.pm.userProcesses().map((p) => p.name)).toEqual(['bring']); // the step's own process is its command's
      } else {
        expect(c.status()).toMatch(/^build: idle \(last: build: fetch for file hut at 2 -60 5 ended at step 1: stopped\)$/);
        expect(t.pm.userProcesses()).toEqual([]);
      }
      expect(t.dispatched).toHaveLength(1);
      expect(r).toHaveLength(1);
    }
  });

  it('cannot get: refused before any command', async () => {
    const t = fetchHost({}, {}, { ...S, blocks: blocks(['end_stone']) });
    const c = new BuildController(t.h);
    const r = await cmd(c, 'file hut 2 -60 5 fetch');
    expect(r).toEqual(['build: nothing fetched: cannot get 1 end_stone (no recipe and !get does not know it)', 'materials for file hut at 2 -60 5: 1 end_stone; need 1 more end_stone (throwaway reserve 16 short, never built with)']);
    expect(t.dispatched).toEqual([]);
  });

  it('a file with unknown blocks is refused with them; skip unknown builds without them; materials lists them a line each', async () => {
    const u: Structure = { ...S, blocks: blocks(['oak_planks']), unknown: [{ java: 'create:gearbox[axis=x]', count: 4, reason: 'not a Bedrock block' }, { java: 'id 300', count: 1, reason: 'not a vanilla block id' }] };
    const t = fetchHost({ oak_planks: 1, dirt: 16 }, {}, u);
    const c = new BuildController(t.h);
    expect(await cmd(c, 'file hut 2 -60 5')).toEqual(['build: hut: 5 blocks have no Bedrock block: create:gearbox[axis=x] x 4 (not a Bedrock block), id 300 x 1 (not a vanilla block id) (add skip unknown to build without them; !build materials lists them)']);
    const m = await cmd(c, 'materials file hut 2 -60 5');
    expect(m.slice(1)).toEqual(['unknown: create:gearbox[axis=x] x 4 (not a Bedrock block)', 'unknown: id 300 x 1 (not a vanilla block id)']);
    expect(m[0]).toBe('materials for file hut at 2 -60 5: 1 oak_planks; have everything');
    expect(await cmd(c, 'file hut 2 -60 5 skip unknown')).toEqual(['building file hut at 2 -60 5, 5 unknown skipped: 1 to place; about 1 s']);
    expect(unknownLines(Array.from({ length: 10 }, (_, i) => ({ java: `m:b${i}`, count: 2, reason: 'not a Bedrock block' })))).toHaveLength(9);
  });

  it('both tracks in one file: the refused Bedrock blocks (Track B1) on the materials line, the bill, then the unknown Java blocks (Track B2)', async () => {
    const u: Structure = { ...S, blocks: [...blocks(['oak_planks', 'stone_bricks']), { pos: { x: 0, y: 1, z: 0 }, name: 'lava' }], unknown: [{ java: 'create:gearbox[axis=x]', count: 4, reason: 'not a Bedrock block' }] };
    const t = fetchHost({ oak_planks: 1, dirt: 16 }, {}, u);
    const c = new BuildController(t.h);
    // four lines in full (the materials line, the bill's two, the unknown block): a summary, the rest with !build more
    const m = await cmd(c, 'materials file hut 2 -60 5');
    expect(m).toEqual([
      'materials for file hut at 2 -60 5: 2 blocks, 2 kinds: 1 have, 1 to make or !get',
      'most: oak_planks 1, stone_bricks 1',
      'bill: !get 12 cobblestone, 2 oak_log; craft first 1 crafting_table; a furnace (8 cobblestone); smelt 4 cobblestone -> stone; fuel 4 oak_planks (from 1 oak_log); 1 refused (1 reason); 4 unknown (1 kind) (all: !build more)',
    ]);
    const all = [...(await cmd(c, 'more')), ...(await cmd(c, 'more 2'))];
    expect(all[1]).toBe('build: 1 refused (lava: no liquids)');
    expect(all[2]).toMatch(/^bill for file hut at 2 -60 5: oak_planks 1: have 1 carried \| stone_bricks 1: have none; craft 1 from 4 stone/);
    expect(all.at(-1)).toMatch(/^unknown \(not a Bedrock block\): create:gearbox\[axis=x\] x 4 \(page 2 of 2\)$/);
    // a materials line too long for the chat with the refusals: they go on a line of their own
    const long = Array.from({ length: 9 }, (_, i) => ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'cyan'][i]! + '_glazed_terracotta');
    const t2 = fetchHost({ dirt: 16 }, {}, { ...S, blocks: [...blocks(long), { pos: { x: 0, y: 1, z: 0 }, name: 'lava' }] });
    const c2 = new BuildController(t2.h);
    const m2 = await cmd(c2, 'materials file hut 2 -60 5');
    expect(m2[0]).toMatch(/^materials for file hut at 2 -60 5: 9 blocks, 9 kinds: /);
    expect(m2.at(-1)).toMatch(/1 refused \(1 reason\) \(all: !build more\)$/);
    const more2 = await cmd(c2, 'more');
    expect(more2[1]).toBe('build: 1 refused (lava: no liquids)');
  });

  it('every reply fits one chat reply (the chat cuts at 256): many unknown kinds, a long fetch line', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ java: `somemod:a_rather_long_block_name_${i}[facing=north,powered=false]`, count: 3, reason: 'not a Bedrock block' }));
    const t = fetchHost({ oak_planks: 1, dirt: 16 }, {}, { ...S, blocks: blocks(['oak_planks']), unknown: many });
    const r = await cmd(new BuildController(t.h), 'file hut 2 -60 5');
    expect(r).toHaveLength(1);
    expect(r[0]!.length).toBeLessThanOrEqual(256);
    expect(r[0]).toMatch(/^build: hut: 36 blocks have no Bedrock block: somemod:a_rather_long_block_name_0\[facing=north,powered=false\] x 3 \(not a Bedrock block\), 11 more kinds \(add skip unknown to build without them; !build materials lists them\)$/);
    const one = unknownRefusal('hut', [{ java: `somemod:${'x'.repeat(300)}`, count: 1, reason: 'not a Bedrock block' }]);
    expect(one.length).toBeLessThanOrEqual(240);
    expect(one).toMatch(/^hut: 1 block has no Bedrock block: somemod:x+\.\.\. x 1 \(not a Bedrock block\) \(add skip unknown/);
    // the fetch's first lines: the steps split where a line is full
    const t2 = fetchHost({ dirt: 16 }, { oak_log: 64, sand: 64, cobblestone: 64, clay_ball: 64, spruce_log: 64 }, S);
    t2.h.dispatch = (_l, command) => t2.dispatched.push(command);
    const r2 = await cmd(new BuildController(t2.h), 'file hut 2 -60 5 fetch');
    expect(r2[0]).toMatch(/^build file hut at 2 -60 5: fetching first: from home: /);
    for (const l of r2) expect(l.length).toBeLessThanOrEqual(256);
    // a long materials line: the fetch hint on a line of its own
    const kinds = ['stone_bricks', 'smooth_stone', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'mangrove_planks', 'cherry_planks'];
    const t3 = fetchHost({ dirt: 16 }, {}, { name: 'kinds', size: { x: 10, y: 1, z: 1 }, blocks: blocks(kinds) });
    const r3 = await cmd(new BuildController(t3.h), 'file kinds 2 -60 5');
    // a summary in three lines, the fetch hint and the pointer to the rest at its end
    expect(r3).toHaveLength(3);
    expect(r3[0]).toMatch(/^build: file kinds at 2 -60 5: 10 blocks, 10 kinds: 0 have, 5 to make or !get, 5 cannot get \(/);
    expect(r3[1]).toMatch(/^most: /);
    expect(r3[2]).toMatch(/^bill: .*\(add fetch to get, craft and smelt them first; all: !build more\)$/);
  });

  it('a file over 262 144 blocks is refused with its size (Track B3: 4096 before)', async () => {
    const big: Structure = { name: 'castle', size: { x: 66, y: 66, z: 66 }, blocks: Array.from({ length: 262_145 }, (_, i) => ({ pos: { x: i % 66, y: Math.floor(i / 4356), z: Math.floor(i / 66) % 66 }, name: 'stone' })) };
    const t = fetchHost({}, {}, big);
    expect(await cmd(new BuildController(t.h), 'file castle 0 -60 0')).toEqual(['build: castle: 262145 blocks in 66x66x66 is too big (at most 262144)']);
  });

  it('!build files', async () => {
    const t = fetchHost({}, {}, S);
    t.h.files = () => ({ files: [{ name: 'hut', file: 'x', format: 'schem', bytes: 1300, size: { x: 6, y: 1, z: 1 }, blocks: 6, unknown: 2 }, { name: 'bad', file: 'y', format: 'nbt', bytes: 4, error: 'no size [x, y, z]' }], more: 0 });
    expect(await cmd(new BuildController(t.h), 'files')).toEqual([expect.stringMatching(/^build files: hut \(schem, 6x1x1, 6 blocks, 2 unknown, 1\.3 KB\), bad \(nbt, 4 B: no size \[x, y, z\]\)$/)]);
    expect(filesLines({ files: [], more: 0 })).toEqual(['build files: none in the build folders (.mcstructure, .json, .schem, .schematic, .litematic, .nbt)']);
  });
});

// decision 0128: fetch rounds for what does not fit, the progress, !build resume, the resume after a restart
describe('large builds (Track B3)', () => {
  const junk = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`junk_${i}`, 1]));
  const tmp = mkdtempSync(join(tmpdir(), 'b3-commands-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('blocks that do not fit in the inventory come in rounds as the build goes', async () => {
    const t = fetchHost({ dirt: 16, ...junk }, { stone: 400 }, { name: 'x', size: { x: 1, y: 1, z: 1 }, blocks: [] });
    const c = new BuildController(t.h);
    const r = await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    expect(r).toEqual(['building fill 10x3x8 stone: 240 to place in 1 section; fetching in rounds as it goes']);
    await until(() => t.said.length > 0);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said[0]).toMatch(/^build fill 10x3x8 stone: done, 240 \/ 240 placed, 0 skipped in \d+ s.* \(1 section, 4 fetch rounds\)/);
    // one stack a round (36 slots less 31 kinds of junk less 4 kept free), each brings what makes the round in all
    expect(t.dispatched).toEqual(['bring stone 64 home', 'bring stone 64 home', 'bring stone 64 home', 'bring stone 48 home']);
    for (let x = 0; x <= 9; x++) for (let z = 5; z <= 12; z++) expect(t.bot.world.name({ x, y: F + 2, z })).toBe('stone');
  });

  it('a build over one section is planned a section at a time; materials of it come from its blocks', async () => {
    const t = host({ stone: 5000, dirt: 16 });
    const c = new BuildController(t.h);
    expect(await cmd(c, `materials floor 0 ${F} 10 69 69 stone`)).toEqual(['materials for floor 70x60 stone: 4200 stone; have everything']);
    const r = await cmd(c, `floor 0 ${F} 10 69 69 stone`);
    expect(r).toEqual(['building floor 70x60 stone: 4200 to place in 2 sections']);
    expect(c.status()).toMatch(/^build: \d+ \/ 4200 placed, \d+ skipped, section [12] of 2/);
    await until(() => t.said.length > 0);
    expect(t.said[0]).toMatch(/^build floor 70x60 stone: done, 4200 \/ 4200 placed, 0 skipped .*\(2 sections\)/);
  });

  it('!build stop, then !build resume: the cells done are checked first, a changed one is reported and left', async () => {
    const file = join(tmp, 'stop.json');
    const t = host({ stone: 100, dirt: 16 });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    let n = 0;
    let stopped = '';
    t.bot.onStep = () => {
      if (++n === 12) stopped = c.stop();
    };
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => stopped !== '' && t.pm.userProcesses().length === 0);
    expect(stopped).toMatch(/^stopped build floor 5x5 stone: \d+ \/ 25 placed/);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: string; count: number; args: string[] };
    expect(saved.state).toBe('stopped');
    expect(saved.args).toEqual(['floor', '2', String(F), '2', '6', '6', 'stone']);
    expect(saved.count).toBeGreaterThan(2);
    // someone takes a done block and puts another one in its place
    const done = [...new BuildProgress(file, saved as never).cells()];
    t.bot.world.set(done[0]!, 'oak_planks');
    t.bot.onStep = undefined;
    const r = await cmd(c, 'resume');
    // a block placed as the stop came (not marked) is found there and counted done
    expect(r[0]).toMatch(new RegExp(`^resuming build floor 5x5 stone: (${saved.count - 1}|${saved.count}) of 25 done; 1 changed since, 1 another block \\(left as it is\\): ${done[0]!.x} ${F} ${done[0]!.z} oak_planks$`));
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    // (Track B33: the cell of oak planks stays in the total, is not counted placed and is said; before `24 / 24 placed`)
    const held = `1 cell holds another block (left as it is): ${done[0]!.x} ${F} ${done[0]!.z} oak_planks`;
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 24 \/ 25 placed/);
    expect(t.said.at(-1)).toContain(`; ${held}`);
    expect(t.bot.world.name(done[0]!)).toBe('oak_planks');
    expect((JSON.parse(readFileSync(file, 'utf8')) as { state: string }).state).toBe('done');
    expect(await cmd(c, 'resume')).toEqual([`build: floor 5x5 stone is done (nothing to resume): its 25 cells read, 24 in place; ${held}`]);
  });

  it('Track B13: a build that ended done with a cell left (another block stood in it) is resumed: the cell is tried again', async () => {
    const file = join(tmp, 'left.json');
    const t = host({ stone: 100, dirt: 16 });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    const cell = { x: 4, y: F, z: 4 };
    t.bot.world.set(cell, 'oak_planks');
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    // (Track B34: a plain run's total keeps the cell holding another block, as its progress does)
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 24 \/ 25 placed/);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: string; count: number; total: number };
    // (Track B33: a small build's total keeps the cell with another block in it, held: done but for it; before the total
    // left it out and this test wrote 25 into the file)
    expect(saved).toMatchObject({ state: 'done', count: 24, total: 25, held: 1 });
    // the block in the way is gone; before: `build: floor 5x5 stone is done (nothing to resume)`
    t.bot.world.set(cell, 'air');
    t.said.length = 0;
    const r = await cmd(c, 'resume');
    expect(r[0]).toMatch(/^resuming build floor 5x5 stone: 24 of 25 done/);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.bot.world.name(cell)).toBe('stone');
    expect((JSON.parse(readFileSync(file, 'utf8')) as { count: number }).count).toBe(25);
    expect(await cmd(c, 'resume')).toEqual(['build: floor 5x5 stone is done (nothing to resume): its 25 cells read, 25 in place']);
  });

  it('!build stop on a column: the scaffold comes down in a process of its own; the progress forgets it', async () => {
    const file = join(tmp, 'column.json');
    const t = host({ stone: 40, cobblestone: 32, dirt: 16 });
    t.h.progressFile = () => file;
    t.h.columnMax = () => 12;
    const c = new BuildController(t.h);
    let stopped = '';
    t.bot.onStep = () => {
      if (!stopped && c.perched() && t.bot.feet.y > F + 5) stopped = c.stop();
    };
    await cmd(c, `wall 0 ${F} 6 2 6 12 stone`);
    await until(() => stopped !== '' && t.pm.userProcesses().length === 0);
    expect(stopped).toMatch(/^stopped build wall 3x12 stone: \d+ \/ 36 placed, 0 skipped; taking \d+ scaffold blocks? down$/);
    for (const [k, b] of t.bot.world.cells) if (b.name === 'cobblestone') expect(Number(k.split(',')[1])).toBeLessThanOrEqual(-61);
    expect(t.bot.feet.y).toBe(F);
    await until(() => (JSON.parse(readFileSync(file, 'utf8')) as { scaffolds?: string[] }).scaffolds === undefined);
    expect((JSON.parse(readFileSync(file, 'utf8')) as { state: string; scaffolds?: string[] }).scaffolds).toBeUndefined();
  });

  it('a build running when the task stops goes on after a restart (buildResume), as who started it', async () => {
    const file = join(tmp, 'restart.json');
    const t = host({ stone: 100, dirt: 16 });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    let n = 0;
    t.bot.onStep = () => {
      if (++n === 10) {
        // as the task stops: the controller's dispose, then the build process stopped by another part first (with
        // `stopped`, not `dispose`), then the manager's dispose
        c.dispose();
        for (const p of t.pm.userProcesses()) t.pm.stop(p, 'stopped');
        t.pm.dispose();
      }
    };
    await cmd(c, `wall 0 ${F} 9 9 9 2 stone`);
    await until(() => t.pm.userProcesses().length === 0 && (JSON.parse(readFileSync(file, 'utf8')) as { state: string }).state === 'running');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: string; owner: { source: string } };
    expect(saved.state).toBe('running');
    expect(saved.owner.source).toBe('Owner');
    // the bot is back: a new controller on the same file
    const t2 = host({ stone: 100, dirt: 16 });
    t2.bot.world.cells.clear();
    for (const [k, v] of t.bot.world.cells) t2.bot.world.cells.set(k, v);
    t2.h.progressFile = () => file;
    const c2 = new BuildController(t2.h);
    // back far from it (a respawn at the world spawn): not walked to by itself
    const home = { ...t2.bot.feet };
    t2.bot.feet = { x: 400, y: F, z: 9 };
    c2.autoResume();
    expect(t2.said).toEqual(['build: wall 10x2 stone was running when I went away, but it is 391 blocks away: !build resume goes on']);
    expect(t2.pm.userProcesses()).toEqual([]);
    t2.said.length = 0;
    t2.bot.feet = home;
    // decision 0166: the auto-resumed build, which no command started, counts as a build running for the home chests
    // (no tidy step, `!chests sort` refused); once it is done it does not
    expect(buildRuns(t2.pm, t2.h)).toBe(false);
    let running = false;
    t2.bot.onStep = () => {
      running ||= buildRuns(t2.pm, t2.h);
    };
    c2.autoResume();
    await until(() => t2.said.length >= 2 && t2.pm.userProcesses().length === 0);
    t2.bot.onStep = undefined;
    expect(running).toBe(true);
    expect(buildRuns(t2.pm, t2.h)).toBe(false);
    expect(t2.said[0]).toMatch(/^resuming build wall 10x2 stone: \d+ of 20 done$/);
    // a block placed as the task stopped is not marked: found there, not counted
    expect(t2.said[1]).toMatch(/^build wall 10x2 stone: done, (19 \/ 19|20 \/ 20) placed/);
    for (let x = 0; x <= 9; x++) expect(t2.bot.world.name({ x, y: F + 1, z: 9 })).toBe('stone');
  });
});

// decision 0129: the build fed from the carried shulker boxes: the handed-over boxes picked up, the bill counting
// what the boxes hold, the fetch's box steps, the boxes out kept in the progress, recovered after a stop, first on a resume
describe('carried shulker boxes (Track B4)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'b4-commands-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const text = (m: Record<string, number>) =>
    Object.entries(m)
      .map(([k, v]) => `${v} ${k}`)
      .sort()
      .join(', ');

  /** A fetch host with fake boxes over its inventory: `boxed` what they hold, `lying` boxes on the ground near the bot. */
  function boxHost(inv: Record<string, number>, boxed: Record<string, number>, structure: Structure, o: { lying?: number; carried?: number; keepOut?: boolean } = {}) {
    const t = fetchHost(inv, {}, structure);
    const inBoxes = new Map(Object.entries(boxed));
    const out: { standing: Cell[]; left: Cell[] } = { standing: [], left: [] };
    const calls: string[] = [];
    const state = { lying: o.lying ?? 0, carried: o.carried ?? 2, keepOut: o.keepOut ?? false };
    let watcher: (() => void) | undefined;
    const items = t.bot.inv;
    const bx: BuildBoxes = {
      contents: () => new Map([...inBoxes].filter(([, n]) => n > 0)),
      room: () => 27 * state.carried - [...inBoxes.values()].reduce((a, n) => a + Math.ceil(n / 64), 0),
      carried: () => state.carried,
      take: (want, opt) => {
        const taken: Record<string, number> = {};
        for (const [k, n] of Object.entries(want)) {
          const m = Math.min(n, inBoxes.get(k) ?? 0);
          if (m <= 0) continue;
          inBoxes.set(k, (inBoxes.get(k) ?? 0) - m);
          items.add(k, m);
          taken[k] = m;
        }
        calls.push(`take ${text(taken)}${opt.avoid?.({ x: 2, y: F, z: 5 }) ? ' (off the build)' : ''}`);
        return Promise.resolve({ taken, boxes: 1 });
      },
      stow: (keep) => {
        const stowed: Record<string, number> = {};
        for (const [k, n] of Object.entries(keep)) {
          const m = Math.max(0, items.count(k) - n);
          if (m <= 0) continue;
          items.add(k, -m);
          inBoxes.set(k, (inBoxes.get(k) ?? 0) + m);
          stowed[k] = m;
        }
        calls.push(`stow ${text(stowed)}`);
        return Promise.resolve({ stowed, boxes: 1 });
      },
      outstanding: () => ({ standing: [...out.standing], left: [...out.left] }),
      recover: () => {
        calls.push(`recover ${out.standing.length + out.left.length}`);
        if (!state.keepOut) {
          out.standing = [];
          out.left = [];
          watcher?.();
        }
        return Promise.resolve();
      },
      watch: (fn) => {
        watcher = fn;
      },
      adopt: (c) => {
        calls.push(`adopt ${(c.standing ?? []).length + (c.left ?? []).length}`);
        out.standing.push(...(c.standing ?? []));
        out.left.push(...(c.left ?? []));
      },
      pickUp: () => {
        const n = state.lying;
        state.lying = 0;
        state.carried += n;
        calls.push(`pickUp ${n}`);
        return Promise.resolve(n);
      },
    };
    t.h.boxes = () => bx;
    t.h.boxed = (n) => inBoxes.get(n) ?? 0;
    t.h.cancel = () => calls.push('cancel');
    const boxOut = (c: Cell) => {
      out.standing = [c];
      watcher?.();
    };
    return { ...t, inBoxes, calls, state, boxOut };
  }

  const hut: Structure = { name: 'hut', size: { x: 4, y: 1, z: 1 }, blocks: ['oak_planks', 'oak_planks', 'oak_stairs', 'oak_stairs'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })) };

  it('Track B16: a box a chore left standing is picked up before the bill, also when the build is then refused', async () => {
    const lamps: Structure = { name: 'lamps', size: { x: 2, y: 1, z: 1 }, blocks: [0, 1].map((x) => ({ pos: { x, y: 0, z: 0 }, name: 'sea_lantern' })), format: 'schem' };
    const t = boxHost({ dirt: 16 }, {}, lamps);
    t.boxOut({ x: -3, y: F, z: 0 }); // the home chore's box, interrupted by the command
    const r = await cmd(new BuildController(t.h), 'file lamps 2 -60 5 fetch');
    expect(r.join(' | ')).toMatch(/nothing fetched|cannot get/);
    expect(t.calls).toContain('recover 1');
    expect(t.h.boxes!()!.outstanding()).toEqual({ standing: [], left: [] });
  });

  it('handed-over boxes picked up first; logs in the boxes come out off the build, are crafted, the build runs', async () => {
    const t = boxHost({ dirt: 16 }, { oak_log: 10 }, hut, { lying: 3 });
    const c = new BuildController(t.h);
    const r = await cmd(c, 'file hut 2 -60 5 fetch');
    expect(r[0]).toBe('build: picked up 3 shulker boxes lying near me (5 carried now)');
    expect(r[1]).toMatch(/^build file hut at 2 -60 5: fetching first: from my boxes: \d+ oak_log/);
    expect(t.calls[0]).toBe('pickUp 3');
    const takes = t.calls.filter((x) => x.startsWith('take'));
    expect(takes.length).toBeGreaterThanOrEqual(1);
    for (const x of takes) expect(x).toMatch(/^take \d+ oak_log \(off the build\)$/);
    expect(t.dispatched.some((d) => d.startsWith('craft oak_stairs'))).toBe(true);
    expect(c.fetched[0]).toMatch(/^take out of my boxes: \d+ oak_log$/);
    expect(t.dispatched.some((d) => d.startsWith('bring'))).toBe(false);
    expect(r.at(-1)).toBe('building file hut at 2 -60 5: 4 to place; about 2 s');
    await until(() => t.said.length > 0);
    expect(t.said[0]).toMatch(/^build file hut at 2 -60 5: done, 4 \/ 4 placed/);
    expect(t.bot.world.name({ x: 4, y: F, z: 5 })).toBe('oak_stairs');
    // no boxes handed over: nothing said about them
    const t2 = boxHost({ dirt: 16, oak_planks: 2, oak_stairs: 2 }, {}, hut);
    const r2 = await cmd(new BuildController(t2.h), 'file hut 2 -60 5 fetch');
    expect(r2[0]).toBe('building file hut at 2 -60 5: 4 to place; about 2 s');
  });

  it('the steps in words: a take and a stow', () => {
    expect(stepCommand({ kind: 'unbox', want: { oak_log: 7, sand: 4 } })).toBe('take out of my boxes: 7 oak_log, 4 sand');
    expect(stepCommand({ kind: 'stow', keep: { oak_stairs: 0, glass: 0 } })).toBe('stow into my boxes: oak_stairs, glass');
    expect(stepCommand({ kind: 'run', command: 'craft oak_stairs 8' })).toBe('craft oak_stairs 8');
  });

  it('a box out is kept in the progress file at once; !build stop picks it up; a box a restart left is picked up first on resume', async () => {
    const file = join(tmp, 'box.json');
    const t = boxHost({ stone: 100, dirt: 16 }, {}, hut, { keepOut: true });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    let n = 0;
    let stopped = '';
    const boxesSaved = (): unknown => (JSON.parse(readFileSync(file, 'utf8')) as { boxes?: unknown }).boxes;
    let savedOut: unknown;
    t.bot.onStep = () => {
      n++;
      if (n === 6) {
        t.boxOut({ x: -3, y: F, z: 0 }); // a refill's box standing when the stop comes
        savedOut = boxesSaved();
      }
      if (n === 7) stopped = c.stop();
    };
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => stopped !== '' && t.pm.userProcesses().length === 0 && t.calls.includes('recover 1'));
    expect(savedOut).toEqual({ standing: [`-3,${F},0`], left: [] });
    expect(stopped).toMatch(/^stopped build floor 5x5 stone: \d+ \/ 25 placed, 0 skipped; picking up 1 shulker box$/);
    expect(t.calls).toContain('recover 1');
    // the recovery failed here (keepOut): the file still names the box, a new session picks it up before it builds
    expect(boxesSaved()).toEqual({ standing: [`-3,${F},0`], left: [] });
    const t2 = boxHost({ stone: 100, dirt: 16 }, {}, hut);
    t2.bot.world.cells.clear();
    for (const [k, v] of t.bot.world.cells) t2.bot.world.cells.set(k, v);
    t2.h.progressFile = () => file;
    let firstPlace = -1;
    t2.bot.onStep = () => {
      if (firstPlace < 0) firstPlace = t2.calls.length;
    };
    const c2 = new BuildController(t2.h);
    const r = await cmd(c2, 'resume');
    expect(r[0]).toMatch(/^resuming build floor 5x5 stone: \d+ of 25 done; 1 shulker box left out \(picked up first\)$/);
    await until(() => t2.said.length > 0 && t2.pm.userProcesses().length === 0);
    expect(t2.calls.slice(0, 2)).toEqual(['adopt 1', 'recover 1']);
    expect(firstPlace).toBe(2); // nothing built before the box was back
    expect(t2.said.at(-1)).toMatch(/^build floor 5x5 stone: done/);
    expect(boxesSaved()).toBeUndefined();
  });

  // ---- decision 0135: a round asked for what the boxes hold takes it out; never a false `out of`
  describe('Track B10', () => {
    // 32 slots of other things: the build goes in rounds; its stone all in the boxes, the runner with no supply of its
    // own (as one whose take found no cell for a box)
    const junk = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`junk_${i}`, 1]));
    const longer = until;
    const logged = (t: ReturnType<typeof boxHost>): string[] => {
      const lines: string[] = [];
      t.h.log = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
      return lines;
    };

    it('a round whose bill has nothing to do for items the boxes hold takes them out, and the build goes on', async () => {
      const t = boxHost({ dirt: 16, ...junk }, { stone: 4300 }, hut);
      const lines = logged(t);
      const c = new BuildController(t.h);
      await cmd(c, `floor 0 ${F} 10 64 74 stone fetch`);
      await longer(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      expect(t.said.at(-1)).toMatch(/^build floor 65x65 stone: done, 4225 \/ 4225 placed/);
      expect(t.said.join(' | ')).not.toMatch(/out of stone/);
      const rounds = lines.filter((l) => /fetch round \d+ for .* done in/.test(l));
      expect(rounds.length).toBeGreaterThanOrEqual(1);
      for (const l of rounds) expect(l).not.toMatch(/done in 0 commands/);
      expect(t.calls.filter((x) => x.startsWith('take ') && x.includes('stone')).length).toBeGreaterThanOrEqual(1);
    });

    it('nothing comes out of the boxes: the stop says what they hold and why, never `out of`', async () => {
      const t = boxHost({ dirt: 16, ...junk }, { stone: 4300 }, hut);
      const bx = t.h.boxes!()!;
      t.h.boxes = () => ({ ...bx, take: () => Promise.resolve({ taken: {}, boxes: 0, reason: 'no free cell for the box next to the bot' }) });
      const c = new BuildController(t.h);
      await cmd(c, `floor 0 ${F} 10 64 74 stone fetch`);
      await longer(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      const end = t.said.join(' | ');
      expect(end).toMatch(/fetch round 1: my shulker boxes hold 4300 stone, but nothing came out of them \(took nothing out of 0 boxes \(no free cell for the box next to the bot\)\)/);
      expect(end).not.toMatch(/out of stone/);
    });

    it('the Realm kit: a round is cut to the free slots and the boxes\' room, in build order, and never sticks', async () => {
      // 4 tools, bow, elytra, rockets, food, the throwaway stack and 17 shulker boxes (mostly full of other things)
      const colours = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black', 'undyed'];
      const kit: Record<string, number> = { netherite_pickaxe: 1, netherite_axe: 1, netherite_shovel: 1, netherite_sword: 1, bow: 1, elytra: 1, firework_rocket: 64, bread: 32, cobblestone: 26 };
      for (const c of colours) kit[`${c}_shulker_box`] = 1;
      // 25 kinds, 100 cells each, in rows of 50 (build order runs through the kinds)
      const kinds = ['stone', 'granite', 'diorite', 'andesite', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'white_wool', 'green_wool', 'moss_block', 'glass', 'bricks', 'sandstone', 'smooth_stone', 'quartz_block', 'polished_andesite', 'polished_diorite', 'polished_granite', 'mud_bricks', 'tuff', 'calcite', 'deepslate_bricks'];
      const blocks = [];
      for (let i = 0; i < kinds.length * 100; i++) blocks.push({ pos: { x: i % 50, y: 0, z: Math.floor(i / 50) }, name: kinds[Math.floor(i / 100)]! });
      const S: Structure = { name: 'many', size: { x: 50, y: 1, z: 50 }, blocks };
      const t = boxHost(kit, { netherite_scrap: 64 * (27 * 17 - 10) }, S, { carried: 17 });
      t.homeLeft.clear();
      for (const k of kinds) t.homeLeft.set(k, 1000);
      // stacks of 64 a slot; a bring fills only what the free slots hold (none free: it changes nothing)
      const items = t.bot.inv;
      const stacks = (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).flatMap(([name, count]) => Array.from({ length: Math.ceil(count / 64) }, (_, i) => ({ name, count: Math.min(64, count - i * 64), networkId: 0, metadata: 0 })));
      t.h.slots = stacks;
      const dispatch = t.h.dispatch.bind(t.h);
      t.h.dispatch = (l, c) => {
        const w = c.split(' ');
        if (w[0] === 'bring') {
          const it = w[1]!;
          const free = 36 - stacks().length;
          const part = (64 - (items.count(it) % 64)) % 64;
          const most = items.count(it) + part + free * 64;
          dispatch(l, `bring ${it} ${Math.min(Number(w[2]), most)} home`);
          return;
        }
        dispatch(l, c);
      };
      // the runner takes out of the same boxes what it runs out of (the task's Supply)
      const names = (n: string | readonly string[]) => (typeof n === 'string' ? [n] : [...n]);
      const supply: RunnerSupply = {
        carried: (n) => names(n).reduce((a, k) => a + (t.inBoxes.get(k) ?? 0), 0),
        room: () => Math.max(0, 36 - stacks().length - 1) * 64,
        ensure: (n, want) => {
          let loose = 0;
          let fromBoxes = 0;
          for (const k of names(n)) {
            const m = Math.min(Math.max(0, want - loose), t.inBoxes.get(k) ?? 0, Math.max(0, 36 - stacks().length - 1) * 64);
            t.inBoxes.set(k, (t.inBoxes.get(k) ?? 0) - m);
            items.add(k, m);
            fromBoxes += m;
            loose += items.count(k);
          }
          return Promise.resolve({ ok: loose > 0, loose, fromBoxes });
        },
        stow: () => Promise.resolve({ stowed: 0 }),
        stowMany: (keep) => {
          const stowed: Record<string, number> = {};
          for (const [k, n] of Object.entries(keep)) {
            const m = Math.max(0, items.count(k) - n);
            if (m <= 0) continue;
            items.add(k, -m);
            t.inBoxes.set(k, (t.inBoxes.get(k) ?? 0) + m);
            stowed[k] = m;
          }
          return Promise.resolve({ stowed, boxes: 1 });
        },
      };
      t.h.runner = (plan, hooks) => new BuildRunner(plan, { ...t.bot.deps(), ...hooks, supply });
      const lines = logged(t);
      const c = new BuildController(t.h);
      await cmd(c, 'file many 0 -60 10 fetch');
      await longer(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      const asks = lines.filter((l) => /^build: fetch round \d+ for .* \(out of /.test(l));
      expect(asks.length).toBeGreaterThanOrEqual(2);
      // the first round: the free slots (36 - 25 kit slots - 4 kept) and the boxes' 10: a slot each kind it names, and one
      // more for the round (a slot more a kind before, half as many kinds a round)
      const first = asks[0]!.replace(/^.*\(out of [^)]*\): /, '').replace(/, scaffolds .*$/, '');
      const asked = first.split(', ').map((x) => x.split(' ')).filter(([, k]) => k !== 'cobblestone');
      const slots = asked.reduce((a, [n]) => a + Math.ceil(Number(n) / 64), 1);
      expect(slots).toBeLessThanOrEqual(7 + 10);
      expect(asked.length).toBeLessThan(kinds.length);
      // in build order (the plan starts at the far rows here): kinds that follow each other in the rows
      const at = asked.map(([, k]) => kinds.indexOf(k!)).sort((x, y) => x - y);
      expect(at.at(-1)! - at[0]!).toBe(at.length - 1);
      const end = t.said.join(' | ');
      expect(end).not.toMatch(/changed nothing|out of /);
      expect(end).toMatch(/^build file many at 0 -60 10: done, 2500 \/ 2500 placed/);
    });
  });

  // ---- decision 0138: rounds for a furnished part
  describe('Track B13', () => {
    const longer = until;
    const SMALL = ['flower_pot', 'lantern', 'candle', 'ladder', 'rail', 'lever', 'torch', 'loom', 'bell', 'anvil', 'barrel', 'cauldron', 'grindstone', 'lectern', 'composter', 'smoker', 'jukebox', 'note_block', 'target', 'dropper', 'observer', 'piston', 'hopper', 'beacon', 'conduit', 'lodestone', 'bookshelf', 'glowstone', 'sea_lantern', 'shroomlight'];
    /** A furnished room: `kinds` kinds of 4 blocks each, a kind a row; the kit and 13 boxes with `room` free slots; the kinds loose at home. */
    function furnished(kinds: readonly string[], room: number, o: { perTake?: number } = {}) {
      const colours = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown'];
      const kit: Record<string, number> = { netherite_pickaxe: 1, netherite_axe: 1, netherite_shovel: 1, netherite_sword: 1, bow: 1, elytra: 1, firework_rocket: 64, bread: 32, cobblestone: 26 };
      for (const c of colours) kit[`${c}_shulker_box`] = 1;
      const blocks = kinds.flatMap((name, k) => Array.from({ length: 4 }, (_, i) => ({ pos: { x: i, y: 0, z: k }, name })));
      const S: Structure = { name: 'room', size: { x: 4, y: 1, z: kinds.length }, blocks };
      const t = boxHost(kit, { netherite_scrap: 64 * (27 * 13 - room) }, S, { carried: 13 });
      t.homeLeft.clear();
      for (const k of kinds) t.homeLeft.set(k, 4);
      const items = t.bot.inv;
      const stacks = (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).flatMap(([name, count]) => Array.from({ length: Math.ceil(count / 64) }, (_, i) => ({ name, count: Math.min(64, count - i * 64), networkId: 0, metadata: 0 })));
      t.h.slots = stacks;
      const takes: Record<string, number>[] = [];
      t.h.homeLoose = () => new Map(t.homeLeft);
      t.h.takeHome = (want) => {
        const taken: Record<string, number> = {};
        for (const [k, n] of Object.entries(want).slice(0, o.perTake ?? Infinity)) {
          const m = Math.min(n, t.homeLeft.get(k) ?? 0);
          if (m <= 0) continue;
          if (items.count(k) === 0 && stacks().length >= 36) throw new Error('a take into a full inventory');
          t.homeLeft.set(k, (t.homeLeft.get(k) ?? 0) - m);
          items.add(k, m);
          taken[k] = m;
        }
        takes.push(taken);
        return Promise.resolve({ taken, chests: 1 });
      };
      const names = (n: string | readonly string[]) => (typeof n === 'string' ? [n] : [...n]);
      const supply: RunnerSupply = {
        carried: (n) => names(n).reduce((a, k) => a + (t.inBoxes.get(k) ?? 0), 0),
        room: () => Math.max(0, 36 - stacks().length - 1) * 64,
        ensure: (n, want) => {
          let loose = 0;
          let fromBoxes = 0;
          for (const k of names(n)) {
            const m = Math.min(Math.max(0, want - loose), t.inBoxes.get(k) ?? 0, Math.max(0, 36 - stacks().length - 1) * 64);
            t.inBoxes.set(k, (t.inBoxes.get(k) ?? 0) - m);
            items.add(k, m);
            fromBoxes += m;
            loose += items.count(k);
          }
          return Promise.resolve({ ok: loose > 0, loose, fromBoxes });
        },
        stow: () => Promise.resolve({ stowed: 0 }),
      };
      t.h.runner = (plan, hooks) => new BuildRunner(plan, { ...t.bot.deps(), ...hooks, supply });
      const lines: string[] = [];
      t.h.log = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
      return { ...t, takes, lines };
    }

    it('a furnished room from the home chests: one round, a few takes of many kinds, no `!bring` a kind', async () => {
      // 13 free slots (9 kit slots, 13 boxes, the logs none), 60 free slots in the boxes: the round names all 30 kinds
      const t = furnished(SMALL, 60);
      const c = new BuildController(t.h);
      await cmd(c, 'file room 0 -60 10 fetch');
      await longer(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      expect(t.said.join(' | ')).toMatch(/^build file room at 0 -60 10: done, 120 \/ 120 placed/);
      expect(t.dispatched.filter((d) => d.startsWith('bring '))).toEqual([]);
      const rounds = t.lines.filter((l) => /^build: fetch round \d+ for .* done in /.test(l));
      // one round for the room's two sections (Track B21: a round takes the kinds home holds for the sections ahead;
      // before, a round a section: the second took the last 4 blocks)
      expect(rounds).toHaveLength(1);
      // before: 29 brings and a stow every few of them, past the limit of 40 commands (the build stopped)
      // (a take a stow follows fills every free slot: 112 put in, 104 before; the free slots after it said)
      expect(rounds[0]).toMatch(/done in 5 commands, .*\(2 with my boxes: 0 taken out, 112 put in\) \(3 taking 120 from home\); \d+ free slots after it$/);
      expect(t.takes.map((x) => Object.keys(x).length)).toEqual([14, 14, 2]);
      expect(c.fetched.filter((x) => x.startsWith('take from home: ')).length).toBe(3);
      expect(c.fetched.filter((x) => x.startsWith('stow into my boxes: ')).map((x) => x.split(', ').length)).toEqual([14, 14]);
    });

    it('Track B15: with no room in the boxes, the build items carried are no room for a round: it names what the free slots hold', async () => {
      // 4 free slots: the kit's 22 and the last 10 kinds carried (placed last); before, those 10 slots counted as room
      // to park as well as taking no slot as had, the round named 14 kinds for 4 slots and the inventory filled
      const t = furnished(SMALL, 0);
      for (const k of SMALL.slice(-10)) t.bot.inv.add(k, 4);
      t.h.park = (items) => {
        const parked: Record<string, number> = {};
        for (const k of items) {
          const n = t.bot.inv.count(k);
          if (n <= 0 || kitItem(k)) continue;
          t.bot.inv.add(k, -n);
          t.homeLeft.set(k, (t.homeLeft.get(k) ?? 0) + n);
          parked[k] = n;
        }
        return Promise.resolve({ parked });
      };
      t.h.parkRoom = () => 54;
      t.h.kit = kitItem;
      const c = new BuildController(t.h);
      await cmd(c, 'file room 0 -60 10 fetch');
      await longer(() => t.lines.some((l) => /^build: fetch round 1 for .* \(out of /.test(l)));
      const first = t.lines.find((l) => /^build: fetch round 1 for .* \(out of /.test(l))!;
      const named = first.replace(/^.*\(out of [^)]*\): /, '').replace(/, scaffolds .*$/, '').split(', ').map((x) => x.split(' ')[1]!);
      const fresh = named.filter((k) => !SMALL.slice(-10).includes(k) && k !== 'cobblestone');
      expect(fresh.length).toBeGreaterThan(0);
      expect(fresh.length).toBeLessThanOrEqual(4);
      c.stop();
    });

    it('a round at its limit of commands with what the build ran out of in hand: the build goes on, the next round brings the rest', async () => {
      // (a take that brings one kind a time: 30 kinds are more than a round's commands)
      const t = furnished([...SMALL, 'granite', 'diorite', 'andesite', 'calcite', 'tuff', 'obsidian', 'netherrack', 'end_stone', 'prismarine', 'mud', 'clay', 'sandstone', 'basalt', 'blackstone', 'deepslate'], 60, { perTake: 1 });
      const c = new BuildController(t.h);
      await cmd(c, 'file room 0 -60 10 fetch');
      await longer(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      const end = t.said.join(' | ');
      // before: `fetch round 1: 40 commands in ... s and still short`, the build stopped
      expect(end).not.toMatch(/still short/);
      expect(end).toMatch(/^build file room at 0 -60 10: done, 180 \/ 180 placed/);
      expect(t.lines.filter((l) => /40 commands in \d+ s: enough for the build to go on, the rest with the next round$/.test(l)).length).toBeGreaterThanOrEqual(1);
      expect(t.lines.filter((l) => /^build: fetch round \d+ for .* done in /.test(l)).length).toBeGreaterThanOrEqual(2);
    });
  });

  it('Track B15: a fetch build had in full whose boxed blocks do not fit the free slots goes as a job (rounds make room)', async () => {
    const S: Structure = { name: 'row', size: { x: 3, y: 1, z: 1 }, blocks: [0, 1, 2].map((x) => ({ pos: { x, y: 0, z: 0 }, name: 'stone' })) };
    // 35 slots of scrap loose (no build item), the stone in a carried box
    const t = boxHost({ netherite_scrap: 64 * 35 }, { stone: 64 }, S, { carried: 1 });
    const items = t.bot.inv;
    t.h.slots = () => [...items.items.entries()].filter(([, c]) => c > 0).flatMap(([name, count]) => Array.from({ length: Math.ceil(count / 64) }, (_, i) => ({ name, count: Math.min(64, count - i * 64), networkId: 0, metadata: 0 })));
    const c = new BuildController(t.h);
    const out = await cmd(c, 'file row 0 -60 10 fetch');
    await until(() => t.said.some((l) => l.startsWith('building ')) || out.some((l) => l.startsWith('building ')));
    const said = [...out, ...t.said].find((l) => l.startsWith('building '));
    expect(said).toMatch(/ in 1 section/);
    c.stop();
  });

  it('Track B15: a round at its limit goes on with what it brought the coming cells place, never with nothing', () => {
    const t = boxHost({}, {}, { name: 'r', size: { x: 1, y: 1, z: 1 }, blocks: [] });
    const c = new BuildController(t.h) as unknown as { roundGoesOn(b: Bill, f: { asked?: string[]; had0?: Map<string, number> }): boolean };
    const bill = (loose: Record<string, number>): Bill => billOf({ need: new Map([['stone', 64], ['glass', 20]]), loose: new Map(Object.entries(loose)), boxed: new Map(), home: new Map(), recipes });
    const had0 = new Map([['stone', 0], ['glass', 0]]);
    // the stone it was asked for is not in, the glass it brought is: it goes on (the stone cells wait)
    expect(c.roundGoesOn(bill({ glass: 20 }), { asked: ['stone'], had0 })).toBe(true);
    // it brought nothing: the stop
    expect(c.roundGoesOn(bill({}), { asked: ['stone'], had0 })).toBe(false);
    // the glass was there before the round: nothing brought
    expect(c.roundGoesOn(bill({ glass: 20 }), { asked: ['stone'], had0: new Map([['glass', 20]]) })).toBe(false);
  });

  it('the handed-over boxes: another pickup pass while one brings a box in', async () => {
    let lying = 3;
    let carried = 0;
    let passes = 0;
    // one box a pass (the last ones land late)
    const collect = () => {
      passes++;
      if (lying > 0) {
        lying--;
        carried++;
      }
      return Promise.resolve();
    };
    expect(await pickUpPasses(collect, () => carried, () => false)).toBe(HANDED_PASSES);
    expect(passes).toBe(HANDED_PASSES);
    // all in at once: one more pass finds nothing and stops
    lying = 5;
    carried = 0;
    passes = 0;
    const all = () => {
      passes++;
      carried += lying;
      lying = 0;
      return Promise.resolve();
    };
    expect(await pickUpPasses(all, () => carried, () => false)).toBe(5);
    expect(passes).toBe(2);
  });

  // ---- decision 0131: a fetch build that runs by itself at a far site
  describe('Track B6', () => {
    const moving = (t: ReturnType<typeof fetchHost>) => {
      const trips: { p: Cell; land?: Cell; why?: string }[] = [];
      t.h.approach = (p, o) => {
        trips.push({ p, ...(o?.land ? { land: o.land } : {}), ...(o?.why ? { why: o.why } : {}) });
        t.bot.feet = { x: (o?.land ?? p).x + 0.5, y: (o?.land ?? p).y, z: (o?.land ?? p).z + 0.5 };
        return Promise.resolve(true);
      };
      return trips;
    };

    it('item 1: a step done at home from farther than flyMin travels home first; back to the build it aims off the build', async () => {
      const t = fetchHost({ dirt: 16 }, { oak_log: 10 }, hut);
      t.h.home = () => ({ x: 200, y: F, z: 0 });
      t.h.flyMin = () => 20;
      const trips = moving(t);
      const c = new BuildController(t.h);
      const r = await cmd(c, 'file hut 2 -60 5 fetch');
      expect(t.dispatched[0]).toMatch(/^bring oak_log \d+ home$/);
      expect(trips[0]?.p).toEqual({ x: 200, y: F, z: 0 });
      expect(trips[0]?.why).toMatch(/^home for !bring oak_log \d+ home$/);
      // the fetch ended at home, 195 blocks off: back to the build, aimed LAND_MARGIN outside its box (x 2..5, z 5)
      const back = trips.at(-1)!;
      expect(back.why).toBe('back to the build');
      expect(back.land).toEqual({ x: 9, y: F, z: 1 }); // the ring's corner nearest home (200, 0)
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 4 to place; about 2 s');
      await until(() => t.said.length > 0);
      expect(t.said[0]).toMatch(/done, 4 \/ 4 placed/);
    });

    it('item 1: landOff: off the box on the side the bot comes from, never for a goal away from the build', () => {
      const box = { min: { x: 0, y: F, z: 0 }, max: { x: 9, y: F + 3, z: 9 } };
      expect(landOff(box, { x: 5, y: F, z: 5 }, { x: 100, y: F, z: 5 })).toEqual({ x: 9 + LAND_MARGIN, y: F, z: 5 });
      expect(landOff(box, { x: 5, y: F, z: 5 }, { x: -50, y: F, z: -50 })).toEqual({ x: -LAND_MARGIN, y: F, z: -LAND_MARGIN });
      expect(landOff(box, { x: 5, y: F, z: 5 }, { x: 4, y: F, z: 1 })).toEqual({ x: 4, y: F, z: -LAND_MARGIN }); // by the build: its nearest side
      expect(landOff(box, { x: 300, y: F, z: 0 }, { x: 5, y: F, z: 5 })).toBeUndefined(); // home
      // the ground's height when it is loaded (a flat world: feet at -60)
      expect(landOff(box, { x: 5, y: F, z: 5 }, { x: 100, y: F, z: 5 }, new FlatWorld())).toEqual({ x: 13, y: F, z: 5 });
    });

    it('item 2: no chore gets the body while the build runs (planning, the fetch, the gaps between processes); keeps() pins the bill', async () => {
      const t = fetchHost({ dirt: 16 }, { oak_log: 10 }, hut);
      const c = new BuildController(t.h);
      let busy = false;
      class Chore extends BaseProcess {
        readonly kind = 'auto' as const;
        readonly name = 'home-chore';
        starts = 0;
        busyStarts = 0;
        get priority(): number {
          return PRIORITY.chore;
        }
        protected run(): void {
          this.starts++;
          if (busy) this.busyStarts++;
        }
        protected halt(): void {}
        status() {
          return { line: 'chore' };
        }
      }
      const chore = new Chore();
      t.pm.add(chore);
      expect(chore.starts).toBe(1);
      const kept: string[][] = [];
      const d0 = t.h.dispatch.bind(t.h);
      // each step a user process of its own that takes real time (the bot's loop ticks while it runs and between steps)
      class Step extends BaseProcess {
        readonly kind = 'user' as const;
        readonly name: string;
        constructor(name: string) {
          super();
          this.name = name;
        }
        get priority(): number {
          return PRIORITY.user;
        }
        protected run(): void {
          setTimeout(() => this.finish(), 5);
        }
        protected halt(): void {}
        status() {
          return { line: this.name };
        }
      }
      t.h.dispatch = (l, command) => {
        kept.push([...c.keeps()]);
        d0(l, command);
        t.pm.add(new Step(command.split(' ')[0]!));
      };
      const sleep0 = t.h.sleep?.bind(t.h); // (the fake's own, kept before it is replaced)
      const s0 = (ms: number): Promise<void> => sleep0!(ms);
      t.h.sleep = async (ms) => {
        await s0(ms);
        await new Promise((r) => setTimeout(r, 1));
      };
      // the bot's loop: the manager arbitrates every tick (a process that finished hands the body on at the next one)
      let unheld = 0;
      const loop = setInterval(() => {
        // the invariant: from the command to the build's end a user process is there at every tick (the hold at least)
        if (busy && !t.pm.userProcesses().some((p) => p.name === 'build-hold')) unheld++;
        t.pm.tick();
      }, 1);
      const say0 = t.h.say.bind(t.h);
      t.h.say = (m) => {
        if (m.includes(': done,')) busy = false; // the build's end
        say0(m);
      };
      busy = true;
      const r = await cmd(c, 'file hut 2 -60 5 fetch');
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 4 to place; about 2 s');
      await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
      expect(chore.busyStarts).toBe(0);
      expect(unheld).toBe(0);
      expect(t.pm.userProcesses()).toEqual([]);
      t.pm.tick();
      clearInterval(loop);
      expect(chore.starts).toBeGreaterThanOrEqual(2); // it has the body again once the build is over
      expect(kept[0]).toEqual(expect.arrayContaining(['oak_log', 'oak_stairs', 'oak_planks']));
      expect(c.keeps()).toEqual([]);
    });

    it('item 3: what cannot be got sends the home chests to be read again once, and the bill is made again', async () => {
      const S1: Structure = { name: 'hut', size: { x: 2, y: 1, z: 1 }, blocks: ['end_stone', 'end_stone'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })) };
      const t = fetchHost({ dirt: 16 }, {}, S1);
      let scans = 0;
      t.h.rescan = () => {
        scans++;
        t.homeLeft.set('end_stone', 2); // the chest changed after it was read
        return Promise.resolve('1 read, 0 failed');
      };
      const c = new BuildController(t.h);
      const r = await cmd(c, 'file hut 2 -60 5 fetch');
      expect(scans).toBe(1);
      expect(t.dispatched).toEqual(['bring end_stone 2 home']);
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 2 to place; about 1 s');
      // not in reach: the refusal as before
      const t2 = fetchHost({ dirt: 16 }, {}, S1);
      t2.h.rescan = () => Promise.resolve(undefined);
      expect((await cmd(new BuildController(t2.h), 'file hut 2 -60 5 fetch'))[0]).toMatch(/^build: nothing fetched: cannot get 2 end_stone/);
    });

    it('Track B20: a get that brought none reads the home chests again once (at home when out of reach) before anything says it cannot be got', async () => {
      const S1: Structure = { name: 'hut', size: { x: 2, y: 1, z: 1 }, blocks: ['diorite', 'diorite'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })) };
      const t = fetchHost({ dirt: 16 }, {}, S1);
      let atHome = false;
      const scans: string[] = [];
      const trips: string[] = [];
      t.h.home = () => ({ x: 60, y: -60, z: 60 });
      t.h.approach = (c, o) => {
        trips.push(`${c.x} ${c.y} ${c.z} ${o?.why ?? ''}`);
        atHome = c.x === 60;
        return Promise.resolve(true);
      };
      // a player put 2 diorite in a home chest after the last scan; the chests are out of reach from the build
      t.h.rescan = () => {
        scans.push(atHome ? 'read' : 'out of reach');
        if (!atHome) return Promise.resolve(undefined);
        t.homeLeft.set('diorite', 2);
        return Promise.resolve('1 read, 0 failed');
      };
      const logs: string[] = [];
      t.h.log = { ...silentLogger, info: (m: string) => void logs.push(m) };
      const r = await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
      expect(t.dispatched).toEqual(['get diorite 2', 'bring diorite 2 home']);
      expect(scans).toEqual(['out of reach', 'read']);
      expect(trips[0]).toBe('60 -60 60 home (to read the chests again)');
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 2 to place; about 1 s');
      expect(logs.some((l) => l.includes('get diorite 2 brought none: the home chests read again (1 read, 0 failed)'))).toBe(true);
    });

    it('item 7: an empty dyed box in a home chest is that item for the bill; !bring resolves it by its name', () => {
      const bill = billOf({ need: new Map([['red_shulker_box', 6]]), loose: new Map(), home: new Map([['red_shulker_box', 6]]) });
      expect(bill.cannot).toEqual([]);
      expect(bill.bring).toEqual([{ item: 'red_shulker_box', n: 6 }]);
      expect(resolveBringItem('red_shulker_box', ['red_shulker_box'])).toEqual({ word: 'red_shulker_box', names: ['red_shulker_box'], boxes: false });
    });

    it('item 4: fetch skip missing builds without what cannot be got: refused in the plan line, skipped in the status', async () => {
      const S2: Structure = { name: 'hut', size: { x: 3, y: 2, z: 1 }, blocks: [...['oak_planks', 'oak_planks'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })), { pos: { x: 2, y: 0, z: 0 }, name: 'end_stone' }, { pos: { x: 2, y: 1, z: 0 }, name: 'end_stone' }] };
      const t = fetchHost({ dirt: 16 }, { oak_log: 1 }, S2);
      const c = new BuildController(t.h);
      // the default is as before
      expect((await cmd(c, 'file hut 2 -60 5 fetch'))[0]).toMatch(/^build: nothing fetched: cannot get 2 end_stone/);
      const r = await cmd(c, 'file hut 2 -60 5 fetch skip missing');
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 2 to place, 2 refused (end_stone: cannot get it (skip missing)); about 1 s');
      await until(() => t.said.length > 0);
      expect(t.said[0]).toMatch(/^build file hut at 2 -60 5: done, 2 \/ 2 placed, 2 skipped .*2 refused \(end_stone: cannot get it \(skip missing\)\)$/);
      expect(t.bot.world.name({ x: 4, y: F, z: 5 })).not.toBe('end_stone');
      // a part of an item: the highest cells are left out
      const cut = withoutMissing(S2.blocks.length ? { kind: 'file', label: 'x', places: S2.blocks } : { kind: 'file', label: 'x', places: [] }, new Map([['end_stone', 1]]));
      expect(cut.refused.map((x) => x.pos)).toEqual([{ x: 2, y: 1, z: 0 }]);
      expect(cut.spec.places).toHaveLength(3);
      // without fetch it says how
      const bad = parseSpec('file hut skip missing'.split(' '), { load: () => S2 });
      expect(!bad.ok && bad.error).toMatch(/^skip missing goes with fetch/);
      const p = parseSpec('file hut 0 0 0 fetch skip missing'.split(' '), { load: () => S2 });
      expect(p.ok && p.skipMissing && p.fetch).toBe(true);
    });

    it('item 5: a box step that changed nothing never sends the bot home', async () => {
      const t = boxHost({ dirt: 16 }, { oak_log: 10 }, hut);
      const bx = t.h.boxes!()!;
      t.h.boxes = () => ({ ...bx, take: () => Promise.resolve({ taken: {}, boxes: 1, reason: 'no free cell beside me' }) });
      t.h.home = () => ({ x: 100, y: F, z: 0 });
      const trips = moving(t);
      const r = await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
      expect(trips).toEqual([]);
      expect(r.at(-1)).toMatch(/stopped after 1 command: take out of my boxes: \d+ oak_log: nothing moved$/);
    });

    it('item 6: a take into a full inventory that changed nothing stops with that reason, not a trip home', async () => {
      const junk: Record<string, number> = { dirt: 16 };
      for (let i = 0; i < 35; i++) junk[`junk_${i}`] = 1;
      const t = fetchHost(junk, { oak_log: 10 }, hut);
      t.h.dispatch = (_l, command) => t.dispatched.push(command); // the withdrawal finds no room
      t.h.home = () => ({ x: 100, y: F, z: 0 });
      const trips = moving(t);
      // (more than the inventory holds: a job fetched in rounds)
      await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
      await until(() => t.said.some((l) => l.includes('fetch round')));
      expect(trips.filter((x) => x.why?.startsWith('home'))).toEqual([]);
      expect(t.dispatched).toHaveLength(1); // not tried again (at home or here)
      expect(t.said.find((l) => l.includes('fetch round'))).toMatch(/: my inventory is full \(0 free slots\): !bring oak_log \d+ home needs room/);
    });

    it('item 8: a full inventory: what is loose goes into the boxes before a take; a take is cut to what fits; a stow that moved nothing is not asked again', () => {
      const slots = (n: number, extra: ItemStack[]): ItemStack[] => [...extra, ...Array.from({ length: n - extra.length }, (_, i) => ({ name: `junk_${i}`, count: 1, networkId: 0, metadata: 0 }))];
      const b: Bill = {
        items: [
          { item: 'oak_stairs', need: 8, loose: 0, boxed: 0, home: 0, make: 8, how: 'craft', from: '12 oak_planks', short: 0 },
          { item: 'clay_ball', need: 64, loose: 64, boxed: 0, home: 0, make: 0, short: 0 },
        ],
        bring: [{ item: 'oak_log', n: 192 }],
        unbox: [],
        crafts: [],
        smelts: [],
        furnace: false,
        fuel: [],
        get: [],
        cannot: [],
        ok: false,
      };
      const st = (name: string, count: number): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
      const now = { slots: slots(34, [st('clay_ball', 64), st('oak_planks', 3)]), boxed: new Map<string, number>(), boxRoom: 27 };
      // 2 free: what is finished goes into the boxes first (B4), then, the take of 3 stacks still not fitting, the inputs
      // too (the craft takes them out again a chunk at a time); never the take's own item
      expect(nextFetchStep(b, now)).toEqual({ kind: 'stow', keep: { clay_ball: 0 } });
      const now2 = { ...now, slots: slots(34, [st('oak_planks', 3), st('oak_log', 5)]) };
      expect(nextFetchStep(b, now2)).toEqual({ kind: 'stow', keep: { oak_planks: 0 } });
      // the stow moved nothing: the take is cut to what fits (one slot kept free; the 5 carried count, their stack filled)
      expect(nextFetchStep(b, { ...now2, noStow: true })).toEqual({ kind: 'run', command: 'bring oak_log 128 home' });
      // no box at all and no free slot: the whole take (a withdrawal at home may unload loot); fetchLoop then says why
      expect(nextFetchStep(b, { slots: slots(36, [st('clay_ball', 64)]) })).toEqual({ kind: 'run', command: 'bring oak_log 192 home' });
      expect(inventoryFullWhy('bring oak_log 192 home', true)).toMatch(/^my inventory is full \(0 free slots, and nothing finished goes into my boxes\)/);
    });

    it('item 8: an empty box the build places is never stow room', async () => {
      const S3: Structure = { name: 'hut', size: { x: 3, y: 1, z: 1 }, blocks: ['red_shulker_box', 'oak_stairs', 'oak_stairs'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })) };
      const t = boxHost({ dirt: 16, red_shulker_box: 1 }, { oak_log: 10 }, S3);
      const bx = t.h.boxes!()!;
      const asked: boolean[] = [];
      t.h.boxes = () => ({
        ...bx,
        room: (notInto) => {
          asked.push(!!notInto?.('red_shulker_box') && !notInto('white_shulker_box'));
          return bx.room();
        },
      });
      await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every(Boolean)).toBe(true);
    });
  });

  describe('Track B9: parking at home (ADR 0134)', () => {
    /** The Realm's kit: tools, rockets and food, the build's own boxes and raw materials handed over, filling all 36 slots. */
    const kitted = (): Record<string, number> => {
      const inv: Record<string, number> = { dirt: 16, iron_pickaxe: 1, firework_rocket: 64, bread: 32, red_shulker_box: 1 };
      for (let i = 0; Object.keys(inv).length < 36; i++) inv[`handed_${i}`] = 16;
      return inv;
    };
    const S4: Structure = { name: 'hut', size: { x: 5, y: 1, z: 1 }, blocks: ['oak_planks', 'oak_planks', 'oak_stairs', 'oak_stairs', 'red_shulker_box'].map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name })) };
    /** boxHost with the home chests' park (BuildHost.park, parkRoom, kit). */
    function parkHost(structure: Structure, room = 54) {
      const t = boxHost(kitted(), { oak_log: 10 }, structure);
      const home: Record<string, number> = {};
      const parks: string[][] = [];
      t.h.park = (items) => {
        parks.push([...items]);
        const parked: Record<string, number> = {};
        for (const k of items) {
          const n = t.bot.inv.count(k);
          if (n <= 0 || kitItem(k)) continue;
          t.bot.inv.add(k, -n);
          home[k] = (home[k] ?? 0) + n;
          parked[k] = n;
        }
        return Promise.resolve({ parked });
      };
      t.h.parkRoom = () => room;
      t.h.kit = kitItem;
      return { ...t, home, parks };
    }

    it('a kit that fills the inventory: what the bill does not use goes into the home chests, then the crafts; never the kit', async () => {
      // before: stuck at once (`nothing to do from what I carry ...; my inventory is full`)
      const t0 = boxHost(kitted(), { oak_log: 10 }, S4);
      const tags0 = tagged(t0);
      await cmd(new BuildController(t0.h), 'file hut 2 -60 5 fetch');
      await until(() => t0.said.length > 0);
      expect(t0.said[0]).toMatch(/fetch round 1: nothing to do from what I carry .*my inventory is full/);
      expect(tags0[0]![1]).toEqual(BUILD_ALERT); // a round's stop needs the owner (decision 0164)
      const t = parkHost(S4);
      const c = new BuildController(t.h);
      const r = await cmd(c, 'file hut 2 -60 5 fetch');
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 5 to place in 1 section; fetching in rounds as it goes');
      await until(() => t.said.length > 0);
      expect(t.said[0]).toMatch(/^build file hut at 2 -60 5: done, 5 \/ 5 placed/);
      expect(c.fetched[0]).toMatch(/^park at home: handed_0, /);
      expect(t.parks[0]).not.toEqual(expect.arrayContaining(['iron_pickaxe']));
      for (const k of ['iron_pickaxe', 'firework_rocket', 'bread', 'dirt', 'red_shulker_box']) expect(t.parks[0]).not.toContain(k); // the kit, the scaffold, a box this build places
      expect(Object.keys(t.home).every((k) => k.startsWith('handed_'))).toBe(true);
      expect(t.dispatched.some((d) => d.startsWith('craft oak_stairs'))).toBe(true);
      // no room in the home chests: no park (and the stop as before)
      const t2 = parkHost(S4, 0);
      await cmd(new BuildController(t2.h), 'file hut 2 -60 5 fetch');
      await until(() => t2.said.length > 0);
      expect(t2.parks).toEqual([]);
      expect(t2.said[0]).toMatch(/my inventory is full/);
    });

    it('Track B15: a job keeps its carried crafting table and coal: never parked, so no craft or smelt uses the build’s planks', async () => {
      const S5: Structure = { name: 'row', size: { x: 5, y: 1, z: 1 }, blocks: [0, 1, 2, 3, 4].map((x) => ({ pos: { x, y: 0, z: 0 }, name: 'stone' })) };
      const inv = kitted();
      delete inv.handed_0;
      inv.crafting_table = 1;
      delete inv.handed_1;
      inv.coal = 16;
      const t = boxHost(inv, { stone: 10 }, S5);
      const parks: string[][] = [];
      t.h.park = (items) => {
        parks.push([...items]);
        const parked: Record<string, number> = {};
        for (const k of items) {
          const n = t.bot.inv.count(k);
          if (n <= 0 || kitItem(k)) continue;
          t.bot.inv.add(k, -n);
          parked[k] = n;
        }
        return Promise.resolve({ parked });
      };
      t.h.parkRoom = () => 54;
      t.h.kit = kitItem;
      const c = new BuildController(t.h);
      await cmd(c, 'file row 2 -60 5 fetch');
      await until(() => t.said.length > 0);
      expect(parks.length).toBeGreaterThan(0);
      for (const p of parks) expect(p).not.toContain('crafting_table');
      for (const p of parks) expect(p).not.toContain('coal'); // (the fuel its smelts burn, never the build's planks)
      expect(t.bot.inv.count('crafting_table')).toBe(1);
      expect(t.bot.inv.count('coal')).toBe(16);
    });

    it('a box step with no cell for its box (deep inside a wide build) goes off the build and tries once more', async () => {
      const t = boxHost({ dirt: 16 }, { oak_log: 10 }, hut);
      const bx = t.h.boxes!()!;
      let first = true;
      t.h.boxes = () => ({
        ...bx,
        take: (w, o) => {
          if (!first) return bx.take(w, o);
          first = false;
          return Promise.resolve({ taken: {}, boxes: 0, reason: 'no free cell for the box next to the bot' });
        },
      });
      const trips: { p: Cell; why?: string }[] = [];
      t.h.approach = (p, o) => {
        trips.push({ p, ...(o?.why ? { why: o.why } : {}) });
        t.bot.feet = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
        return Promise.resolve(true);
      };
      t.bot.feet = { x: 3.5, y: F, z: 5.5 }; // on the build's row
      const r = await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
      const off = trips.filter((x) => x.why === 'off the build for a shulker box');
      expect(off).toHaveLength(1);
      const p = off[0]!.p;
      expect(Math.max(2 - p.x, p.x - 5, 5 - p.z, p.z - 5)).toBe(LAND_MARGIN);
      expect(t.calls.find((x) => x.startsWith('take'))).toMatch(/^take \d+ oak_log/);
      expect(r.at(-1)).toBe('building file hut at 2 -60 5: 4 to place; about 2 s');
    });

    it('a park that moved nothing is not asked again at that fill', async () => {
      const t = parkHost(S4);
      t.h.park = (items) => {
        t.parks.push([...items]);
        return Promise.resolve({ parked: {}, reason: 'no chest at home has a free slot' });
      };
      const c = new BuildController(t.h);
      await cmd(c, 'file hut 2 -60 5 fetch');
      await until(() => t.said.length > 0);
      expect(t.parks).toHaveLength(1);
      expect(t.said[0]).toMatch(/my inventory is full/);
      expect(stepCommand({ kind: 'park', items: ['tuff', 'quartz'] })).toBe('park at home: tuff, quartz');
    });

    // decision 0167: the Realm's stop with 2 free slots: the kit and full boxes of other things filled the inventory and
    // the park had nothing it may put away
    it('a round at home short of room after its park puts whole full boxes into the chests and goes on (0 stops)', async () => {
      const colours = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'black', 'undyed'];
      const tools = ['diamond_sword', 'diamond_axe', 'diamond_shovel', 'diamond_hoe', 'iron_sword', 'iron_axe', 'iron_shovel', 'iron_hoe', 'golden_sword', 'golden_axe', 'golden_pickaxe', 'stone_sword', 'stone_axe', 'stone_pickaxe', 'wooden_sword', 'wooden_axe'];
      const inv: Record<string, number> = { dirt: 16, iron_pickaxe: 1, firework_rocket: 64, bread: 32 };
      for (const c of colours) inv[`${c}_shulker_box`] = 1;
      for (const k of tools) inv[k] = 1;
      const t = parkHost(hut);
      t.bot.inv.items.clear();
      for (const [k, n] of Object.entries(inv)) t.bot.inv.add(k, n);
      const slots = () => t.h.slots!();
      expect(slots().length).toBe(36);
      // what each box holds: the logs the build crafts its planks from in one, gunpowder filling the others
      const held = (name: string): Record<string, number> => (name === 'undyed_shulker_box' ? { oak_log: 10 } : { gunpowder: 1728 });
      const bx = t.h.boxes!()!;
      const parkedSlots: string[] = [];
      t.h.boxes = () => ({
        ...bx,
        list: () => slots().flatMap((s, i) => (s?.name.endsWith('shulker_box') ? [{ slot: i, name: s.name, contents: held(s.name), used: s.name === 'undyed_shulker_box' ? 1 : 27, named: false }] : [])),
      });
      t.h.parkSlots = (ix) => {
        const parked: Record<string, number> = {};
        for (const i of ix) {
          const s = slots()[i];
          if (!s) continue;
          parkedSlots.push(s.name);
          t.bot.inv.add(s.name, -s.count);
          parked[s.name] = s.count;
        }
        return Promise.resolve({ parked });
      };
      const c = new BuildController(t.h);
      await cmd(c, 'file hut 2 -60 5 fetch');
      await until(() => t.said.some((l) => l.includes(' done, ')) || t.pm.userProcesses().length === 0);
      await until(() => t.pm.userProcesses().length === 0);
      const all = t.said.join(' | ');
      expect(all).toMatch(/fetch round 1: made room at home: put a full \w+_shulker_box, a full \w+_shulker_box(, a full \w+_shulker_box)* into the chests \(0 -> [5-9] free slots\)/);
      expect(all).toMatch(/build file hut at 2 -60 5: done, 4 \/ 4 placed/);
      expect(all).not.toMatch(/inventory is full/);
      // never the box of logs the build uses, never a tool of the kit (each is the only one of its item)
      expect(parkedSlots.every((n) => n.endsWith('_shulker_box') && n !== 'undyed_shulker_box')).toBe(true);
      expect(parkedSlots.length).toBeGreaterThanOrEqual(5);
    });

    // Track B25: on the Realm 45 rounds `done in 0 commands; 2 free slots after it` while home held the kind the runner
    // was out of; each `went on without` it, and the build climbed, ran out again and asked again
    describe('Track B25: a round never runs empty', () => {
      const colours = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'black', 'undyed'];
      const tools = ['diamond_sword', 'diamond_axe', 'diamond_shovel', 'diamond_hoe', 'iron_sword', 'iron_axe', 'iron_shovel', 'iron_hoe', 'golden_sword', 'golden_axe', 'golden_pickaxe', 'stone_sword', 'stone_axe', 'wooden_sword', 'wooden_axe', 'wooden_hoe', 'iron_pickaxe', 'golden_hoe'];
      // a floor of 40 x 10 gray_terracotta (a job in rounds), home holding it; the inventory: dirt, 16 full boxes of
      // gunpowder and 18 tools of the kit, 1 free slot
      const setup = (rooms: boolean) => {
        const t = parkHost(hut);
        t.bot.inv.items.clear();
        t.bot.inv.add('dirt', 16);
        for (const c of colours) t.bot.inv.add(`${c}_shulker_box`, 1);
        for (const k of tools) t.bot.inv.add(k, 1);
        t.inBoxes.clear();
        t.state.carried = 0;
        t.homeLeft.set('gray_terracotta', 1000);
        const slots = () => t.h.slots!();
        // the home chests' take (the live bot's logistics take, not `!bring`): what fits in the free slots past keepFree
        t.h.homeLoose = () => new Map([...t.homeLeft].filter(([, n]) => n > 0));
        t.h.takeHome = (want, _c, keepFree) => {
          const taken: Record<string, number> = {};
          for (const [k, n] of Object.entries(want)) {
            const room = Math.max(0, freeSlotsOf(slots()) - keepFree) * 64 + (t.bot.inv.count(k) > 0 ? 64 - (t.bot.inv.count(k) % 64 || 64) : 0);
            const m = Math.min(n, t.homeLeft.get(k) ?? 0, room);
            if (m <= 0) continue;
            t.homeLeft.set(k, (t.homeLeft.get(k) ?? 0) - m);
            t.bot.inv.add(k, m);
            taken[k] = m;
          }
          return Promise.resolve({ taken, chests: 1 });
        };
        const lines: string[] = [];
        t.h.log = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
        const bx = t.h.boxes!()!;
        t.h.boxes = () => ({ ...bx, list: () => slots().flatMap((s, i) => (s?.name.endsWith('shulker_box') ? [{ slot: i, name: s.name, contents: { gunpowder: 1728 }, used: 27, named: false }] : [])) });
        if (rooms)
          t.h.parkSlots = (ix) => {
            const parked: Record<string, number> = {};
            for (const i of ix) {
              const s = slots()[i];
              if (!s) continue;
              t.bot.inv.add(s.name, -s.count);
              parked[s.name] = s.count;
            }
            return Promise.resolve({ parked });
          };
        return { t, lines, slots };
      };

      it('1 free slot: the round makes room at home and takes the kind; the build finishes (before: rounds of 0 commands)', async () => {
        const { t, lines, slots } = setup(true);
        expect(freeSlotsOf(slots())).toBe(1);
        const c = new BuildController(t.h);
        await cmd(c, `floor 0 ${F} 10 39 19 gray_terracotta fetch`);
        await until(() => t.pm.userProcesses().length === 0 && t.said.some((l) => / done, | stopped|fetch round \d+:/.test(l)));
        await until(() => t.pm.userProcesses().length === 0);
        const all = t.said.join(' | ');
        expect(lines.filter((l) => l.includes('done in 0 commands')).length).toBe(0);
        expect(lines.filter((l) => l.includes('went on without gray_terracotta')).length).toBe(0);
        expect(all).toMatch(/made room at home: put a full \w+_shulker_box/);
        expect(all).toMatch(/build floor 40x10 gray_terracotta: done, 400 \/ 400 placed/);
      });

      it('a round at home puts a tool worn to the wear limit with no Mending into the chests (before: carried for good)', async () => {
        const { t, lines } = setup(true);
        t.bot.inv.add('golden_hoe', -1);
        t.bot.inv.add('stone_pickaxe', 1); // (worn out by the predicate below: the survival kit's rule)
        t.h.worn = (s) => s.name === 'stone_pickaxe';
        t.h.home = () => ({ x: Math.floor(t.bot.feet.x), y: Math.floor(t.bot.feet.y), z: Math.floor(t.bot.feet.z) }); // (always at home)
        const c = new BuildController(t.h);
        await cmd(c, `floor 0 ${F} 10 39 19 gray_terracotta fetch`);
        await until(() => t.pm.userProcesses().length === 0 && t.said.some((l) => / done, | stopped|fetch round \d+: (?!made room)/.test(l)));
        await until(() => t.pm.userProcesses().length === 0);
        expect(t.bot.inv.count('stone_pickaxe')).toBe(0);
        expect(lines.some((l) => /put 1 worn stone_pickaxe \(no use left, no Mending\) into the chests at home|1 worn stone_pickaxe \(no use left, or a better one kept\)/.test(l))).toBe(true);
        expect(t.said.join(' | ')).toMatch(/build floor 40x10 gray_terracotta: done, 400 \/ 400 placed/);
      });

      it('1 free slot and nothing to put away: one stop that says why (before: up to 100 rounds of 0 commands)', async () => {
        const { t, lines } = setup(false);
        const tags = tagged(t);
        const c = new BuildController(t.h);
        await cmd(c, `floor 0 ${F} 10 39 19 gray_terracotta fetch`);
        await until(() => t.pm.userProcesses().length === 0 && t.said.length > 0);
        expect(lines.filter((l) => l.includes('done in 0 commands')).length).toBe(0);
        const stop = t.said.find((l) => /fetch round \d+: /.test(l));
        expect(stop).toMatch(/fetch round 1: my inventory is full \(1 free slot\): no slot for the gray_terracotta the build is out of \(the home chests hold \d+\)/);
        expect(tags.find(([l]) => l === stop)?.[1]).toEqual(BUILD_ALERT);
        expect(lines.filter((l) => l.includes('done in 0 commands'))).toEqual([]);
      });
    });

    it('a kind home and the bot hold too few of is said once as an alert when known; the build goes on; a box lost is an alert with what it held', async () => {
      // 40 stacks: more than the inventory holds, so a job fetched in rounds (a small build's fetch first stops on it)
      const lamps: Structure = { name: 'lamps', size: { x: 64, y: 1, z: 40 }, blocks: Array.from({ length: 64 * 40 }, (_, i) => ({ pos: { x: i % 64, y: 0, z: Math.floor(i / 64) }, name: 'sea_lantern' })), format: 'schem' };
      const t = boxHost({ dirt: 16 }, {}, lamps);
      t.homeLeft.set('sea_lantern', 64 * 40);
      const tags = tagged(t);
      let lost: ((at: Cell, held: Readonly<Record<string, number>> | undefined) => void) | undefined;
      const bx0 = t.h.boxes!()!;
      t.h.boxes = () => ({
        ...bx0,
        onLost: (fn) => {
          lost = fn;
        },
      });
      // someone empties the chest but 300 while the first round walks there
      const dispatch = t.h.dispatch.bind(t.h);
      let first = true;
      t.h.dispatch = (l, command) => {
        if (first && command.startsWith('bring sea_lantern')) {
          t.homeLeft.set('sea_lantern', 300);
          lost?.({ x: 4, y: 20, z: 5 }, { sea_lantern: 128 }); // a box given up while the build runs
        }
        first = false;
        dispatch(l, command);
      };
      const lines: string[] = [];
      t.h.log = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
      const r = await cmd(new BuildController(t.h), 'file lamps 2 -60 5 fetch');
      expect(r.at(-1)).toMatch(/fetching in rounds as it goes/);
      await until(() => t.pm.userProcesses().length === 0 && t.said.some((m) => /done|stopped|fetch round/.test(m)));
      const short = tags.filter(([m]) => /the build needs \d+ more sea_lantern than home and I hold: it will stop when those run out/.test(m));
      expect(short, [...t.said, ...lines].join(' / ')).toHaveLength(1);
      expect(tags.filter(([m, tag]) => tag === BUILD_ALERT && m.includes('lost a shulker box at 4 20 5 (not found where it fell), holding 128 sea_lantern'))).toHaveLength(1);
      expect(short[0]![1]).toEqual(BUILD_ALERT);
      // the build went on with what it got
      expect([...t.bot.world.cells.values()].filter((b) => b.name === 'sea_lantern').length).toBeGreaterThan(0);
    });
  });
});

describe('spec', () => {
  it('~ is the bot position', () => {
    const r = parseSpec('pillar ~2 ~ ~-1 3 stone'.split(' '), { feet: { x: 10.7, y: -60, z: 5.2 } });
    expect(r.ok && r.spec.places.map((b) => b.pos)).toEqual([
      { x: 12, y: -60, z: 4 },
      { x: 12, y: -59, z: 4 },
      { x: 12, y: -58, z: 4 },
    ]);
  });

  it('walls follow straight and diagonal lines', () => {
    expect(lineColumns(0, 0, 3, 0)).toHaveLength(4);
    expect(lineColumns(0, 0, 3, 3)).toEqual([0, 1, 2, 3].map((i) => ({ x: i, z: i })));
    const r = parseSpec(`wall 0 ${F} 5 9 5 4 cobblestone`.split(' '));
    expect(r.ok && r.spec.places).toHaveLength(40);
  });

  it('NL step text', () => {
    expect(buildStepText({ shape: 'wall', x: 0, y: -60, z: 0, x2: 9, z2: 0, height: 4, block: 'cobblestone' })).toBe('build wall 0 -60 0 9 0 4 cobblestone');
    expect(buildStepText({ shape: 'pillar', height: 7, block: 'stone' })).toBe('build pillar ~ ~ ~ 7 stone');
    expect(buildStepText({ shape: 'file', name: 'hut' })).toBe('build file hut');
    expect(buildStepText({ shape: 'fill', x: 1, y: 2, z: 3, block: 'stone' })).toBe('build fill 1 2 3 ? ? ? stone');
  });
});

// decision 0145: a start or a fetch round across a drop; a fetch build refused after its plan
describe('Track B16: the connection lost during a start or a round; a refused build kept', () => {
  const lanterns: Structure = { name: 'lamps', size: { x: 3, y: 1, z: 1 }, blocks: [0, 1, 2].map((x) => ({ pos: { x, y: 0, z: 0 }, name: 'sea_lantern' })), format: 'schem' };

  it('a drop while the chests are read again: back in the world, read again, the bill from that read (never a cannot from the half-read one)', async () => {
    // the home memory is stale (no sea_lantern); the chests hold 3; the first read again is cut by a drop and reads nothing
    const t = fetchHost({ dirt: 16 }, {}, lanterns);
    let closes = 0;
    const scans: string[] = [];
    let ready = 0;
    t.h.session = () => closes;
    t.h.ready = () => {
      ready++;
      return Promise.resolve(true);
    };
    t.h.rescan = () => {
      if (scans.length === 0) {
        closes++; // the drop, mid-scan
        scans.push('cut');
        return Promise.resolve('0 read, 1 failed');
      }
      scans.push('read');
      t.homeLeft.set('sea_lantern', 3);
      return Promise.resolve('1 read, 0 failed');
    };
    const r = await cmd(new BuildController(t.h), 'file lamps 2 -60 5 fetch');
    expect(scans).toEqual(['cut', 'read']);
    expect(ready).toBe(1);
    expect(r.join(' | ')).not.toMatch(/cannot get/);
    expect(t.dispatched[0]).toBe('bring sea_lantern 3 home');
    expect(r[r.length - 1]).toBe('building file lamps at 2 -60 5: 3 to place; about 1 s');
  });

  it('a drop before the bill and not back in time: the start ends with the line, nothing counted, nothing fetched', async () => {
    const t = fetchHost({ dirt: 16 }, { sea_lantern: 3 }, lanterns);
    let closes = 0;
    t.h.session = () => closes;
    t.h.ready = () => Promise.resolve(false);
    // the drop comes while the structure loads (after the command, before the bill)
    const load = t.h.load.bind(t.h);
    t.h.load = (n) => {
      closes++;
      return load(n);
    };
    const r = await cmd(new BuildController(t.h), 'file lamps 2 -60 5 fetch');
    expect(r).toEqual(['build file lamps at 2 -60 5: the connection was lost while reading the home chests for the bill, and I was not back in time to count again; the same command starts it again']);
    expect(t.dispatched).toEqual([]);
  });

  it('a drop during a fetch step: the step counts for nothing, the bill is made again once back, the same take runs again', async () => {
    const t = fetchHost({ dirt: 16 }, { sea_lantern: 3 }, lanterns);
    let closes = 0;
    let ready = 0;
    t.h.session = () => closes;
    t.h.ready = () => {
      ready++;
      return Promise.resolve(true);
    };
    const dispatch = t.h.dispatch.bind(t.h);
    let first = true;
    t.h.dispatch = (l, c) => {
      if (first && c.startsWith('bring ')) {
        // the drop in the middle of the take: nothing came, the inventory as before
        first = false;
        closes++;
        t.dispatched.push(c);
        return;
      }
      dispatch(l, c);
    };
    const r = await cmd(new BuildController(t.h), 'file lamps 2 -60 5 fetch');
    expect(ready).toBe(1);
    expect(t.dispatched).toEqual(['bring sea_lantern 3 home', 'bring sea_lantern 3 home']);
    expect(r[r.length - 1]).toBe('building file lamps at 2 -60 5: 3 to place; about 1 s');
  });

  it('a fetch build refused after its plan stays the build for the chores until another build, !build stop or an hour', async () => {
    const t = fetchHost({ dirt: 16 }, {}, lanterns);
    const c = new BuildController(t.h);
    const r = await cmd(c, 'file lamps 2 -60 5 fetch');
    expect(r[0]).toMatch(/^build: nothing fetched: cannot get 3 sea_lantern/);
    expect(c.buildKinds()).toMatchObject({ boxes: [], items: ['sea_lantern'], loose: [] });
    // !build stop releases it
    expect(await cmd(c, 'stop')).toEqual(['build: nothing to stop (file lamps at 2 -60 5, refused before, is no longer kept for the chores)']);
    expect(c.buildKinds().items).toEqual([]);
    // refused again, then the hour passes
    await cmd(c, 'file lamps 2 -60 5 fetch');
    expect(c.buildKinds().items).toEqual(['sea_lantern']);
    await t.h.sleep!(REFUSED_KEEP_MS);
    expect(c.buildKinds().items).toEqual([]);
    // refused again, then another build (a wall of the dirt it carries) replaces it
    await cmd(c, 'file lamps 2 -60 5 fetch');
    expect(c.buildKinds().items).toEqual(['sea_lantern']);
    await cmd(c, `wall 0 ${F} 9 1 ${F} 9 1 dirt`);
    expect(c.buildKinds().items).not.toContain('sea_lantern');
  });
});

/** What `h.say` was given, with the tag each line was said with (decision 0164). */
function tagged(t: { h: BuildHost }): [string, TagLike | undefined][] {
  const out: [string, TagLike | undefined][] = [];
  const say0 = t.h.say.bind(t.h);
  t.h.say = (m, tag) => {
    out.push([m, tag]);
    say0(m, tag);
  };
  return out;
}

/** A command's replies with the tag each was said under (atLevel around the reply). */
async function cmdTags(c: BuildController, text: string): Promise<[string, TagLike | undefined][]> {
  const out: [string, TagLike | undefined][] = [];
  await c.run(LINE, text.split(' '), (m) => out.push([m, currentTag()]));
  return out;
}

// decision 0164, docs/chat-style.md "Which line goes first": the builder's lines carry their priority where they are
// said: the start line a reply, the end a reply (quiet), the stops that need the owner an alert, the rest progress
describe('which build line goes first (decision 0164)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'build-prio-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const blocks = (names: string[]) => names.map((name, i) => ({ pos: { x: i, y: 0, z: 0 }, name }));

  it('the start line is a reply, the end line quiet (a reply)', async () => {
    const t = host({ stone: 40, dirt: 16 });
    const said = tagged(t);
    const r = await cmdTags(new BuildController(t.h), `wall 0 ${F} 9 9 9 2 stone`);
    expect(r[0]![0]).toMatch(/^building wall 10x2 stone/);
    expect(r[0]![1]).toEqual(BUILD_START);
    await until(() => said.length > 0);
    expect(said[0]![0]).toMatch(/^build wall 10x2 stone: done/);
    // (Track RF58: the chat's short form; Track RF59: a line under the chat's bound too: the whole one at verbose first,
    // then the short one at quiet, as Chat.say's end rule does for a long line)
    expect(said[0]![1]).toMatchObject({ level: 'verbose' });
    await until(() => said.length > 1);
    expect(said[1]![0]).toMatch(/^build wall 10x2 stone: done, 20 \/ 20 placed in \d+ s$/);
    expect(said[1]![1]).toMatchObject({ level: 'quiet' });
  });

  it('out of blocks and cut off from the stands end the build as alerts', async () => {
    for (const [end, words] of [
      [{ state: 'restock', items: ['stone'] }, /: out of stone$/],
      [{ state: 'again' }, /: cut off from the build's stands$/],
    ] as const) {
      const t = host({ stone: 40, dirt: 16 });
      t.h.runner = (plan, hooks) => {
        const r = new BuildRunner(plan, { ...t.bot.deps(), ...hooks });
        r.run = () => Promise.resolve(end.state === 'again' ? { state: 'again' } : { state: 'restock', items: ['stone'] });
        return r;
      };
      const said = tagged(t);
      await cmd(new BuildController(t.h), `wall 0 ${F} 9 9 9 2 stone`);
      await until(() => said.length > 0);
      expect(said[0]![0]).toMatch(words);
      expect(said[0]![1]).toEqual(BUILD_ALERT);
    }
  });

  it('nothing fetched (cannot get) is an alert, both its lines', async () => {
    const t = fetchHost({}, {}, { name: 'hut', size: { x: 1, y: 1, z: 1 }, blocks: blocks(['end_stone']) });
    const r = await cmdTags(new BuildController(t.h), 'file hut 2 -60 5 fetch');
    expect(r[0]![0]).toMatch(/^build: nothing fetched: cannot get 1 end_stone/);
    expect(r.map(([, g]) => g)).toEqual([BUILD_ALERT, BUILD_ALERT]);
  });

  it('a fetch stopped by a command that changed nothing is an alert; its first line is not', async () => {
    const t = host({ dirt: 16 });
    const r = await cmdTags(new BuildController(t.h), `wall 0 ${F} 5 9 5 4 cobblestone fetch`);
    expect(r[0]![0]).toBe('build wall 10x4 cobblestone: fetching first: !get 40 cobblestone; about 31 s in all');
    expect(r[0]![1]).toBeUndefined();
    expect(r[1]![0]).toBe('build: fetch for wall 10x4 cobblestone stopped after 1 command: !get cobblestone 40 changed nothing');
    expect(r[1]![1]).toEqual(BUILD_ALERT);
  });

  it('a fetch ended by a death is an alert', async () => {
    const t = fetchHost({ dirt: 16 }, { oak_log: 10, sand: 4, cobblestone: 20 }, { name: 'hut', size: { x: 2, y: 1, z: 1 }, blocks: blocks(['oak_planks', 'oak_planks']) });
    const said = tagged(t);
    t.h.dispatch = (_l, command) => void t.dispatched.push(command); // a step that never ends
    const sleep0 = t.h.sleep!.bind(t.h);
    let n = 0;
    t.h.sleep = async (ms) => {
      if (++n === 3) for (const p of t.pm.userProcesses()) if (p instanceof FetchProcess) t.pm.stop(p, 'death');
      await sleep0(ms);
    };
    await cmd(new BuildController(t.h), 'file hut 2 -60 5 fetch');
    await until(() => said.length > 0);
    expect(said[0]![0]).toMatch(/^build: fetch for file hut at 2 -60 5 ended at step 1: death$/);
    expect(said[0]![1]).toEqual(BUILD_ALERT);
  });

  /** A build left running in its progress file, as when the task stops part-way (the restart test's way). */
  async function leftRunning(file: string) {
    const t = host({ stone: 100, dirt: 16 });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    let n = 0;
    t.bot.onStep = () => {
      if (++n === 10) {
        c.dispose();
        for (const p of t.pm.userProcesses()) t.pm.stop(p, 'stopped');
        t.pm.dispose();
      }
    };
    await cmd(c, `wall 0 ${F} 9 9 9 2 stone`);
    await until(() => t.pm.userProcesses().length === 0 && (JSON.parse(readFileSync(file, 'utf8')) as { state: string }).state === 'running');
    const t2 = host({ stone: 100, dirt: 16 });
    t2.bot.world.cells.clear();
    for (const [k, v] of t.bot.world.cells) t2.bot.world.cells.set(k, v);
    t2.h.progressFile = () => file;
    return t2;
  }

  it('an auto-resume too far away is an alert; the resume lines are progress, its end a reply', async () => {
    const t2 = await leftRunning(join(tmp, 'far.json'));
    const said = tagged(t2);
    const c2 = new BuildController(t2.h);
    const home = { ...t2.bot.feet };
    t2.bot.feet = { x: 400, y: F, z: 9 };
    c2.autoResume();
    expect(said).toEqual([['build: wall 10x2 stone was running when I went away, but it is 391 blocks away: !build resume goes on', BUILD_ALERT]]);
    said.length = 0;
    t2.bot.feet = home;
    c2.autoResume();
    await until(() => said.length >= 2 && t2.pm.userProcesses().length === 0);
    expect(said[0]![0]).toMatch(/^resuming build wall 10x2 stone/);
    expect(said[0]![1]).toBeUndefined(); // progress: may be merged or left out under load
    expect(said.at(-1)![0]).toMatch(/^build wall 10x2 stone: done/);
    expect(said.at(-1)![1]).toMatchObject({ level: 'quiet' }); // (Track RF58: with its short form for the chat)
  });

  it('an auto-resumed build: its end line reaches the chat through a burst of progress lines', async () => {
    const t2 = await leftRunning(join(tmp, 'burst.json'));
    vi.useFakeTimers();
    try {
      const { conn, clients } = setup({ username: 'Bot' });
      const logs: string[] = [];
      const log: Logger = { debug: () => undefined, info: (m) => void logs.push(m), warn: (m) => void logs.push(m), error: (m) => void logs.push(m) };
      const chat = new Chat(conn, { owners: parseOwners(['Steve']), log });
      chat.start();
      const client = await connectAndSpawn(conn, clients);
      const wire: [number, string][] = [];
      const t0 = Date.now();
      const q = client.queue.bind(client);
      client.queue = (name: string, params: object) => {
        if (name === 'text') wire.push([Date.now() - t0, String((params as { message: unknown }).message)]);
        q(name, params);
      };
      t2.h.say = (m, tag) => void chat.say(m, tag); // as the bot wires it (untagged, the end line never reached the chat here)
      // another job in the bot says a step every 100 ms: the chat is full of progress lines before the build goes on
      const job = newScope('queue', '!busy');
      let k = 0;
      const timer = setInterval(() => inScope(job, () => chat.say(`busy: step ${++k} of a long job, with a few words about what it is doing now`)), 100);
      await vi.advanceTimersByTimeAsync(5_000);
      new BuildController(t2.h).autoResume();
      const isEnd = (m: string) => m.includes('build wall 10x2 stone: done');
      for (let i = 0; i < 200 && !wire.some(([, m]) => isEnd(m)); i++) await vi.advanceTimersByTimeAsync(50);
      clearInterval(timer);
      const end = wire.find(([, m]) => isEnd(m));
      expect(end).toBeDefined();
      expect(end![0] - 5_000).toBeLessThan(2_000); // at once, never behind the burst
      // the burst was left out of the chat in part (counted in the log), never more than 8 messages in 10 s
      expect(logs.some((l) => /^chat: dropped \d+ progress line/.test(l))).toBe(true);
      for (const [s] of wire) expect(wire.filter(([t]) => t >= s && t < s + 10_000).length).toBeLessThanOrEqual(8);
      conn.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});

// decision 0154 addendum: a build never starves (docs/build.md "Food through a build", skills/build/food.ts)
describe('food through a build (decision 0154 addendum)', () => {
  const junk = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`junk_${i}`, 1]));
  const tmp = mkdtempSync(join(tmpdir(), 'b24-food-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  /** A stone slab 10 x 8 x 3 as a file (a file build has no box: the rule before measured the site from its first cell). */
  const slab: Structure = { name: 'slab', size: { x: 10, y: 3, z: 8 }, blocks: [], format: 'schem' };
  for (let x = 0; x < 10; x++) for (let y = 0; y < 3; y++) for (let z = 0; z < 8; z++) slab.blocks.push({ pos: { x, y, z }, name: 'stone' });
  /**
   * The fetch host with a home at the origin whose chests hold `food` cooked beef besides the stone (taken by the home
   * logistics' takes), the food reading of the carried beef, and the log kept. `bar`, `health`: the vitals read.
   */
  function foodHost(food: number, o: { min?: number; stock?: number; bar?: number; health?: number; inv?: Record<string, number>; stone?: number } = {}) {
    // (an item given 0 or less in `inv` is left out: a slot more for the rounds)
    const inv = Object.fromEntries(Object.entries({ dirt: 16, ...junk, ...o.inv }).filter(([, n]) => n > 0));
    const t = fetchHost(inv, { stone: o.stone ?? 400, ...(food ? { cooked_beef: food } : {}) }, slab);
    const items = t.bot.inv;
    t.h.home = () => ({ x: 0, y: F, z: 0 });
    const takes: Record<string, number>[] = [];
    t.h.homeLoose = () => new Map([...t.homeLeft].filter(([, n]) => n > 0));
    t.h.takeHome = (want) => {
      const taken: Record<string, number> = {};
      for (const [k, n] of Object.entries(want)) {
        const m = Math.min(n, t.homeLeft.get(k) ?? 0);
        if (m <= 0) continue;
        t.homeLeft.set(k, (t.homeLeft.get(k) ?? 0) - m);
        items.add(k, m);
        taken[k] = m;
      }
      takes.push(taken);
      return Promise.resolve({ taken, chests: 1 });
    };
    t.h.food = () => ({ points: items.count('cooked_beef') * 8, stock: o.stock ?? 40, min: o.min ?? 10, ...(o.bar !== undefined ? { bar: o.bar } : {}), ...(o.health !== undefined ? { health: o.health } : {}) });
    const lines: string[] = [];
    t.h.log = { ...silentLogger, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
    return { ...t, takes, lines };
  }
  const beefTakes = (takes: Record<string, number>[]) => takes.filter((x) => (x.cooked_beef ?? 0) > 0);
  /** Room for 240 stone: 20 of the junk kinds gone. */
  const roomy = (t: { bot: FakeBot }) => {
    for (let i = 0; i < 20; i++) t.bot.inv.add(`junk_${i}`, -1);
  };

  it('a fetch round at home takes food under foodStock, though the file build`s first cell lies near home (the live map art took none in 27 rounds)', async () => {
    // foodMin 0: no food step, the rounds alone. Before: `food for the far site` only for a site farther than 64 from
    // home, measured from the first cell of a file build (5 blocks off here; 17 on the live art, whose middle was 170 off)
    const t = foodHost(30, { min: 0 });
    const c = new BuildController(t.h);
    await cmd(c, 'file slab 0 -60 5 fetch');
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build file slab at 0 -60 5: done, 240 \/ 240 placed/);
    const rounds = t.lines.filter((l) => /^build: fetch round \d+ for .* done in /.test(l));
    expect(rounds.length).toBeGreaterThanOrEqual(2);
    // the first round took the food (10 cooked beef: twice foodStock), the later ones none (80 points carried)
    expect(beefTakes(t.takes)).toEqual([{ cooked_beef: 10 }]);
    expect(t.lines.some((l) => l.startsWith('build: food at home for fetch round 1 (0 food points carried, foodStock 40): took 10 cooked_beef from home'))).toBe(true);
    expect(t.bot.inv.count('cooked_beef')).toBe(10);
  });

  it('foodStock 0: no round takes food', async () => {
    const t = foodHost(30, { min: 0, stock: 0 });
    const c = new BuildController(t.h);
    await cmd(c, 'file slab 0 -60 5 fetch');
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/: done, 240 \/ 240 placed/);
    expect(beefTakes(t.takes)).toEqual([]);
  });

  it('under foodMin carried: the next step is a food round (food alone), then the build goes on to done', async () => {
    // a job (31 kinds of junk: the stone comes in rounds); 3 cooked beef (24 points: the rounds take none), 2 of them eaten
    // after the 30th step (8 points, under foodMin 10); food at home
    const t = foodHost(30, { inv: { cooked_beef: 3, junk_0: -1 }, stock: 5 });
    let n = 0;
    t.bot.onStep = () => {
      if (++n === 30) t.bot.inv.add('cooked_beef', -2);
    };
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build fill 10x3x8 stone: done, 240 \/ 240 placed/);
    expect(t.lines.some((l) => l.startsWith('build: food round for fill 10x3x8 stone: 8 food points carried (foodMin 10)'))).toBe(true);
    // to twice the larger of foodStock and foodMin: 20 points, 2 more beef
    expect(t.lines.find((l) => l.startsWith('build: food round for fill 10x3x8 stone done in '))).toMatch(/: took 2 cooked_beef; 24 food points carried$/);
    expect(beefTakes(t.takes)).toEqual([{ cooked_beef: 2 }]);
    expect(t.bot.places).toBe(240);
  });

  it('a fetch round at home with foodStock under foodMin fills to twice foodMin (no food round right after it)', async () => {
    // foodStock 5, foodMin 10, 1 cooked beef (8 points): the first round takes 2 beef (24 points), no food round follows
    const t = foodHost(30, { inv: { cooked_beef: 1, junk_0: -1 }, stock: 5 });
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/: done, 240 \/ 240 placed/);
    expect(beefTakes(t.takes)).toEqual([{ cooked_beef: 2 }]);
    expect(t.lines.some((l) => l.startsWith('build: food round'))).toBe(false);
  });

  it('under foodMin with no food at home: said once as an alert, the build goes on (no round)', async () => {
    const t = foodHost(0);
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => t.said.some((l) => l.startsWith('build fill 10x3x8 stone: done')) && t.pm.userProcesses().length === 0);
    const alerts = t.said.filter((l) => l.startsWith('food while building fill 10x3x8 stone: '));
    expect(alerts).toEqual(['food while building fill 10x3x8 stone: 0 food points carried (under foodMin 10), and the home chests hold no food: put food in a home chest (the build goes on while my health is over 6)']);
    expect(t.lines.some((l) => l.startsWith('build: food round'))).toBe(false);
  });

  it('starving at critical health with no food anywhere: the build stops with why, before it places a block', async () => {
    const t = foodHost(0, { bar: 0, health: 5 });
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => t.said.some((l) => l.startsWith('build fill 10x3x8 stone: ')) && t.pm.userProcesses().length === 0);
    const end = t.said.find((l) => l.startsWith('build fill 10x3x8 stone: '))!;
    expect(end).toMatch(/^build fill 10x3x8 stone: stopped at 0 \/ 240 placed.*starving with no food at home or carried: put food in a home chest and !build resume/);
    expect(t.bot.places).toBe(0);
  });

  it('a plain run (no rounds) stops before starving to death too', async () => {
    const t = foodHost(30, { inv: { stone: 240 }, stone: 0, bar: 0, health: 5 });
    roomy(t);
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone`);
    await until(() => t.said.some((l) => l.startsWith('build fill 10x3x8 stone: ')) && t.pm.userProcesses().length === 0);
    expect(t.said.find((l) => l.startsWith('build fill 10x3x8 stone: '))).toMatch(/starving with no food at home or carried/);
    expect(t.bot.places).toBe(0);
  });

  it('a plain run (no rounds) under foodMin with food at home: the alert says it makes no trip home, once; the build goes on', async () => {
    const t = foodHost(30, { inv: { stone: 240, cooked_beef: 1 }, stone: 0 });
    roomy(t);
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone`);
    await until(() => t.said.some((l) => l.startsWith('build fill 10x3x8 stone: done')) && t.pm.userProcesses().length === 0);
    expect(t.said.filter((l) => l.startsWith('food while building '))).toEqual(['food while building fill 10x3x8 stone: 8 food points carried (under foodMin 10), and this build makes no trip home for food (one bigger than a section, or short of room, does): bring me food (the build goes on while my health is over 6)']);
    expect(beefTakes(t.takes)).toEqual([]);
  });

  it('starving at critical health with food at home: a food round first, not a stop', async () => {
    // foodStock 0: the rounds take none; the food round fills to twice foodMin
    const t = foodHost(30, { bar: 0, health: 5, stock: 0 });
    const c = new BuildController(t.h);
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => t.said.some((l) => l.startsWith('build fill 10x3x8 stone: done')) && t.pm.userProcesses().length === 0);
    expect(beefTakes(t.takes)).toEqual([{ cooked_beef: 3 }]);
  });

  it('a resume after a death waits while the bot is farther than 1000 blocks from home', async () => {
    const file = join(tmp, 'died.json');
    const t = foodHost(0, { min: 0 });
    t.h.progressFile = () => file;
    const c = new BuildController(t.h);
    let n = 0;
    t.bot.onStep = () => {
      if (++n === 12) t.pm.onDeath();
    };
    await cmd(c, `fill 0 ${F} 5 9 ${F + 2} 12 stone fetch`);
    await until(() => n >= 12 && t.pm.userProcesses().length === 0);
    t.bot.onStep = undefined;
    t.bot.feet = { x: 9500.5, y: F, z: 0.5 }; // respawned at the world spawn
    expect(await cmd(c, 'resume')).toEqual(['build: fill 10x3x8 stone waits until I am home: I am 9500 blocks from home after the death (more than 1000); !home go or bring me back, then !build resume']);
    t.bot.feet = { x: 0.5, y: F, z: 0.5 };
    expect((await cmd(c, 'resume'))[0]).toMatch(/^resuming build fill 10x3x8 stone: \d+ of 240 done/);
    await until(() => t.said.some((l) => l.includes(': done, ')) && t.pm.userProcesses().length === 0);
  });
});
