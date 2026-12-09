// Track RF4: round 4's small faults on the Realm (2026-12-07): `!get <log> n` counted what was carried, the end lines of
// `!get cobblestone` and of a gather with no chest, the anvil by home not found from far away, phantom membranes thrown
// away as junk, `!queue`'s ended list with colour codes, `1 sections`, the op probe voided by repeated updates, and a
// goto with a retry after it logged as a warning.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Chat } from '../../src/chat/chat.ts';
import { registerGatherCommands } from '../../src/chat/commands.ts';
import { asked } from '../../src/chat/commands-get.ts';
import { ObtainController, targetsText } from '../../src/chat/commands-kit.ts';
import { plural } from '../../src/chat/style.ts';
import { silentLogger } from '../../src/log.ts';
import type { Tree } from '../../src/skills/index.ts';
import { junkOf, ownsElytra } from '../../src/skills/inventory/junk.ts';
import { lookup } from '../../src/skills/items/catalog.ts';
import { climbTo } from '../../src/skills/mine/tunnel.ts';
import type { CommandResult } from '../../src/skills/test/command.ts';
import { OpDetector, PROBE_COMMAND, type OpSource } from '../../src/skills/test/ops.ts';
import { GatherWoodTask, perHour, RATE_MIN_S, type GatherDeps } from '../../src/tasks/gatherWood.ts';
import { gatherEndLine } from '../../src/tasks/process/gather.ts';
import { mineLabel } from '../../src/tasks/process/mine.ts';
import { ANVIL_NEAR, findAnvil, homeAnvil, noAnvilWhy } from '../../src/tasks/process/repair.ts';
import { endWords } from '../../src/tasks/queue.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const logs = (n: number): (ItemStack | null)[] => {
  const s: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  let left = n;
  for (let i = 0; left > 0; i++) {
    const c = Math.min(64, left);
    s[i] = { name: 'oak_log', networkId: 17, count: c, metadata: 0 };
    left -= c;
  }
  return s;
};

describe('F1: `!get <log> n` gets n more (Track RF4)', () => {
  it('the catalog runs `!gather n more`', () => {
    expect(lookup('oak_log', 32)).toMatchObject({ strategy: 'gather', command: 'gather 32 more oak' });
    expect(lookup('wood')).toMatchObject({ command: 'gather 16 more' });
  });

  it('`!gather 32 more` with 34 logs carried fells a tree (before: done at once, nothing gathered)', async () => {
    const slots = logs(34);
    const tree: Tree = { kind: 'oak', logs: [{ x: 5, y: -60, z: 0 }], base: { x: 5, y: -60, z: 0 }, top: -60, leaves: 0, partial: false, grounded: true };
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const deps: GatherDeps = {
      skills: {
        findTrees: () => [tree],
        fellTree: () => {
          calls.push('fell');
          return new Promise((r) => {
            release = () => r({ ok: false, reason: 'interrupted', broken: [], left: tree.logs, repaths: 0, digFailures: 0, corrections: 0, ticksDigging: 0 });
          });
        },
        collect: () => Promise.resolve({ ok: true as const, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
        goto: () => Promise.resolve({ ok: true as const }),
        open: () => Promise.resolve({ ok: false as const, reason: 'none' }),
        deposit: () => Promise.resolve({ ok: true, moved: {}, total: 0, requests: 0, errors: 0 }),
        closeContainer: () => Promise.resolve(true),
        cancel: () => release?.(),
        status: () => ({}) as never,
      } as unknown as GatherDeps['skills'],
      inventory: { slots, freeSlots: () => [10, 11, 12, 13] },
      position: () => ({ x: 0.5, y: -60, z: 0.5 }),
      ready: () => true,
      waitTicks: () => tick(),
      corrections: () => 0,
      log: silentLogger,
    };
    const g = new GatherWoodTask(deps);
    void g.start({ target: 32, more: true });
    for (let i = 0; i < 5; i++) await tick();
    expect(g.state).not.toBe('done');
    expect(calls).toContain('fell');
    expect(g.stats.startCarried).toBe(34);
    expect(g.gathered()).toBe(0);
    // a log more gathered counts as one
    slots[1] = { name: 'oak_log', networkId: 17, count: 1, metadata: 0 };
    expect(g.gathered()).toBe(1);
    g.stop();
  });

  it('`!gather n more` is parsed; a bare `!gather n` stays a total carried', () => {
    const cmds = new Map<string, (c: { args: string[]; reply: (m: string) => void }) => void>();
    const chat = { register: (d: { name: string; run: (c: { args: string[]; reply: (m: string) => void }) => void }) => cmds.set(d.name, d.run) } as unknown as Chat;
    const started: string[] = [];
    registerGatherCommands(chat, { start: (n, at, more) => (started.push(`${n} ${at ? `${at.x} ${at.y} ${at.z}` : '-'} ${more === true}`), 'ok'), stop: () => '', status: () => '' });
    const run = (args: string[]): void => cmds.get('gather')!({ args, reply: () => undefined });
    run(['32', 'more']);
    run(['32']);
    run(['8', 'more', '1', '2', '3']);
    expect(started).toEqual(['32 - true', '32 - false', '8 1 2 3 true']);
  });

  it('an item a recipe makes or a smelt: n more too (`!get iron_ingot 8` with 3 carried: 11 to carry)', () => {
    const t = ObtainController.targetsFor('iron_ingot', 8, 3);
    expect(t.targets).toEqual([{ item: 'iron_ingot', n: 11, more: 8 }]);
    expect(targetsText(t.targets)).toBe('8 more iron_ingot (11 in all)');
    expect(ObtainController.targetsFor('iron_ingot', 8, 0).targets).toEqual([{ item: 'iron_ingot', n: 8 }]);
    expect(ObtainController.targetsFor('stone_pickaxe', undefined, 1).targets).toEqual([{ item: 'stone_pickaxe', n: 1 }]); // no count: one carried is enough
  });

  it('the end line says gathered and carried for a `more` run (W4)', () => {
    expect(gatherEndLine('done', 32, 32, { chest: false, more: true, carried: 66 })).toBe('gather done: 32/32 logs gathered, 66 carried');
    expect(gatherEndLine('done', 24, 20, { chest: false, more: false, carried: 24 })).toBe('gather done: 24/20 logs');
  });

  it('no rate for a run of a few seconds (W4: `122400000/h` for a 0 s run)', () => {
    expect(perHour(34, 0.001)).toBeUndefined();
    expect(perHour(34, RATE_MIN_S - 1)).toBeUndefined();
    expect(perHour(34, 52)).toBe(2354);
  });
});

describe('W3: `!get cobblestone` ends naming cobblestone (Track RF4)', () => {
  it('a mine for another item names the item asked for; flint and snow keep the block (they count blocks dug)', () => {
    expect(asked(lookup('cobblestone', 64) as never)).toBe('cobblestone');
    expect(asked(lookup('coal', 4) as never)).toBe('coal');
    expect(asked(lookup('flint', 4) as never)).toBeUndefined();
    expect(asked(lookup('dirt', 4) as never)).toBeUndefined();
    expect(asked(lookup('oak_log', 4) as never)).toBeUndefined();
    expect(mineLabel({ opts: { block: 'stone', label: 'cobblestone' }, quotas: [] })).toBe('cobblestone');
    expect(mineLabel({ opts: { block: 'stone' }, quotas: [] })).toBeUndefined();
  });
});

describe('F3: the anvil by home from far away (Track RF4)', () => {
  const home: Vec3 = { x: 0, y: 64, z: 0 };
  const world = (anvils: Vec3[], homeChestRadius: number, at: Vec3) => ({
    position: () => at,
    home: () => home,
    settings: { get: ((k: string) => (k === 'homeChestRadius' ? homeChestRadius : undefined)) as never },
    // the loaded world and the world cache's marks: within a 3-D radius of the origin, nearest first
    anvils: (o: Vec3, r: number) =>
      anvils.filter((a) => Math.hypot(a.x + 0.5 - o.x, a.y + 0.5 - o.y, a.z + 0.5 - o.z) <= r).sort((a, b) => Math.hypot(a.x - o.x, a.y - o.y, a.z - o.z) - Math.hypot(b.x - o.x, b.y - o.y, b.z - o.z)),
  });
  const far: Vec3 = { x: 9600.5, y: 70, z: 0.5 };

  it('the live case: 23.4 blocks from home centre flat, 24.5 counting the height: found from 9 600 blocks off', () => {
    const anvil = { x: 23, y: 71, z: -5 }; // centre 23.5 71.5 -4.5: 23.9 flat, 7.5 above home's floor
    const w = world([anvil], 16, far);
    expect(Math.hypot(anvil.x + 0.5 - 0.5, anvil.y + 0.5 - 64, anvil.z + 0.5 - 0.5)).toBeGreaterThan(ANVIL_NEAR);
    expect(findAnvil(w)).toMatchObject({ at: anvil, where: 'home' });
  });

  it('within the home chest radius (32): an anvil 27 blocks from home is the one by home; past it, none', () => {
    const anvil = { x: 27, y: 64, z: 0 };
    expect(homeAnvil(world([anvil], 32, far), home)).toEqual(anvil);
    expect(findAnvil(world([anvil], 32, far))).toMatchObject({ at: anvil, where: 'home' });
    expect(findAnvil(world([anvil], 16, far))).toBeUndefined();
    expect(noAnvilWhy(true, 32)).toBe('no anvil within 24 blocks of me or 32 of home, nor one I remember within 48 blocks (I never place one)');
    expect(noAnvilWhy(true)).toBe('no anvil within 24 blocks of me or of home, nor one I remember within 48 blocks (I never place one)');
  });

  it('an anvil far above or below home is not by home', () => {
    expect(homeAnvil(world([{ x: 3, y: 100, z: 0 }], 32, far), home)).toBeUndefined();
  });
});

describe('W6: phantom membranes are kept while an elytra is owned (Track RF4)', () => {
  const items = [
    { slot: 3, name: 'phantom_membrane', count: 2 },
    { slot: 4, name: 'rotten_flesh', count: 5 },
  ];
  it('the live case: 2 carried, 240 at home, the elytra carried: no membrane is junk', () => {
    const own = [...items, { slot: 5, name: 'elytra', count: 1 }];
    expect(junkOf(own, { stored: { phantom_membrane: 240 } }).map((p) => p.name)).toEqual(['rotten_flesh']);
    expect(junkOf(items, { worn: ['elytra'], stored: { phantom_membrane: 240 } }).map((p) => p.name)).toEqual(['rotten_flesh']);
    expect(junkOf(items, { boxed: { elytra: 1 }, stored: { phantom_membrane: 240 } }).map((p) => p.name)).toEqual(['rotten_flesh']);
    expect(ownsElytra(items, { stored: { elytra: 2 } })).toBe(true);
  });
  it('no elytra anywhere: the surplus over the cap is junk as before', () => {
    expect(junkOf(items, { stored: { phantom_membrane: 240 } }).map((p) => `${p.count} ${p.name}`)).toEqual(['5 rotten_flesh', '2 phantom_membrane']);
  });
});

describe('W2: `!queue` shows plain end lines (Track RF4)', () => {
  it('an end line kept with colour codes and a frame cut short: its title', () => {
    expect(endWords('§7========§r §6§lcommands§r §73/3§r §7========§r...')).toBe('answered with commands in the chat');
    expect(endWords('§7=======§r §6§lsettings§r §713/13§r §7=======§r...')).toBe('answered with settings in the chat');
    expect(endWords('§agoto: §rarrived at 1 2 3')).toBe('goto: arrived at 1 2 3');
  });
});

describe('W10: counts say `1 section` (Track RF4)', () => {
  it('guard: no `${n.length} things` in the chat, the jobs, the build, home, items, farm and the mine (plural() instead)', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '../../src');
    const dirs = ['chat', 'skills/build', 'skills/home', 'skills/items', 'skills/farm', 'skills/tree', 'tasks', 'nl'];
    const files = [...dirs.flatMap((d) => readdirSync(join(src, d), { recursive: true }).map((f) => join(d, String(f)))), 'skills/mine/miner.ts', 'health/panel/notes.ts'].filter((f) => f.endsWith('.ts') && !f.includes('formats'));
    // a count of a length, a size, a count or `n` before a plural noun; verbs (`!${n} runs`) and `${size} slots` of
    // home memory (its own singular rule) aside
    const pat = /\$\{([\w.?]+(?: \?\? \d+)?)\} ([a-z]+s)\b/g;
    const verbs = new Set(['is', 'was', 'has', 'stays', 'pass', 'runs', 'bytes', 'longs']);
    const bad: string[] = [];
    for (const f of files) {
      const lines = readFileSync(join(src, f), 'utf8').split('\n');
      lines.forEach((l, i) => {
        if (/^\s*(\/\/|\*)/.test(l)) return;
        for (const m of l.matchAll(pat)) {
          const last = m[1]!.split(' ')[0]!.split('.').pop()!;
          if (verbs.has(m[2]!) || !['length', 'size', 'count', 'n'].includes(last) || f.endsWith('memory.ts')) continue;
          bad.push(`${f}:${i + 1}: ${m[0]}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });

  it('Track RF6 (W7): no `${count} trees` either in the jobs, home and the mine: any count before a plural noun goes through plural()', () => {
    // the live lines: `gather: done ...: 1 trees, 0 trips`, `unloaded: 1 stacks into 1 container`, `mine: composite of 64
    // (nearest stone at ..., 1 blocks; ...)`
    const src = join(dirname(fileURLToPath(import.meta.url)), '../../src');
    const files = ['tasks', 'skills/home', 'skills/mine'].flatMap((d) => readdirSync(join(src, d), { recursive: true }).map((f) => join(d, String(f)))).filter((f) => f.endsWith('.ts') && !f.endsWith('queue.ts'));
    const nouns = 'trees|stacks|containers|blocks|chests|items|logs|cells|boxes|pairs|crops|walks|trips|slots|kinds|deaths|kills|corrections|nodes|steps|branches|finds|legs|seeds|chunks|rockets';
    const pat = new RegExp(`(/|of )?\\$\\{([^{}\`]+)\\} (${nouns})\\b`, 'g');
    // constants and settings (`${FOOD_RADIUS} blocks`), decimals, strings, `x of ${n}` and `a/${n}`: left alone
    // (and a wood kind, Track RF11: `${kind} logs` is `oak logs`, no count)
    const skip = /['"]|\?\?|toFixed|String\(|^[A-Z0-9_.]+$|[Rr]adius|RANGE|NEAR|MAX|\?\s|^(o\.|this\.opts\.)?kind$/;
    const bad: string[] = [];
    for (const f of files) {
      readFileSync(join(src, f), 'utf8')
        .split('\n')
        .forEach((l, i) => {
          if (/^\s*(\/\/|\*)/.test(l)) return;
          for (const m of l.matchAll(pat)) if (!m[1] && !skip.test(m[2]!)) bad.push(`${f}:${i + 1}: ${m[0]}`);
        });
    }
    expect(bad).toEqual([]);
    expect(readFileSync(join(src, 'skills/mine/miner.ts'), 'utf8')).toContain("plural(Math.round(estimate(feet, head.p)), 'block')");
  });

  it('plural', () => {
    expect(plural(1, 'section')).toBe('1 section');
    expect(plural(3, 'section')).toBe('3 sections');
    expect(plural(1, 'entry', 'entries')).toBe('1 entry');
    expect(plural(0, 'entry', 'entries')).toBe('0 entries');
  });
});

describe('F5: the op probe is voided only by a change (Track RF4)', () => {
  class Src implements OpSource {
    private fns = new Map<string, Set<(p: unknown) => void>>();
    on(name: string, fn: (p: unknown) => void): () => void {
      const s = this.fns.get(name) ?? new Set();
      s.add(fn);
      this.fns.set(name, s);
      return () => s.delete(fn);
    }
    emit(name: string, p: unknown): void {
      for (const fn of [...(this.fns.get(name) ?? [])]) fn(p);
    }
  }
  const ok: CommandResult = { command: PROBE_COMMAND, ok: true, successCount: 1, messageId: 'commands.testfor.success', params: ['Bot'], ms: 80 };

  it('the Realm: member/normal said, the probe works, the same update after a teleport keeps it; a real demotion voids it', async () => {
    const src = new Src();
    let t = 1000;
    const d = new OpDetector(src, { run: () => Promise.resolve(ok), now: () => t });
    d.start();
    src.emit('start_game', { permission_level: 'member', enable_commands: true });
    src.emit('update_abilities', { permission_level: 'member', command_permission: 'normal' });
    t = 2000;
    expect((await d.probe()).state).toBe('op');
    t = 3000;
    src.emit('update_abilities', { permission_level: 'member', command_permission: 'normal' }); // after a teleport
    expect(d.status().state).toBe('op');
    t = 4000;
    src.emit('update_abilities', { permission_level: 'operator', command_permission: 'operator' });
    t = 5000;
    src.emit('update_abilities', { permission_level: 'member', command_permission: 'normal' }); // a /deop
    expect(d.status().state).toBe('not_op');
  });
});

describe('W9: a goto with a retry after it is not a warning (Track RF4)', () => {
  it('the climb back up marks its first walk as retried (a pillar or a staircase follows)', async () => {
    const seen: (GotoOptions | undefined)[] = [];
    await climbTo(
      {
        dig: () => Promise.resolve({ ok: true }) as never,
        goto: (_g: unknown, o?: GotoOptions) => (seen.push(o), Promise.resolve({ ok: seen.length > 1 })),
        breakRule: () => undefined,
        free: () => true,
        position: () => ({ x: 0.5, y: 50, z: 0.5 }),
        waitTicks: () => Promise.resolve(),
        alive: () => true,
        throwaways: () => 8,
        pillarFirst: true,
      } as never,
      undefined,
      { x: 0, y: 60, z: 0 },
    );
    expect(seen[0]?.retried).toBe(true);
    expect(seen[1]?.allowPlace).toBe(true);
  });
});
