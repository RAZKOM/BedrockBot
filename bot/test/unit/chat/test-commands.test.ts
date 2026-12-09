// decision 0075: `!test` on the real afk registry (chat/commands-test.ts): the arguments, the kit sources, the files,
// and the guard: with testMode off nothing is sent and the respawn is not claimed.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CMD_REFUSED, MAX_RUNS, parseSlash, parseTestArgs, recordFileName, resolveKit, testControlOf, testsDirOf } from '../../../src/chat/commands-test.ts';
import { settingGroups } from '../../../src/chat/help.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import type { Vec3 } from '../../../src/connection/types.ts';
import { respawnClaimed } from '../../../src/skills/test/recovery.ts';
import { heldBySave, saveGuardOf } from '../../../src/skills/test/guard.ts';
import { afkChat } from './afk-chat.ts';

const WP: Record<string, Vec3> = { cave_start: { x: 10, y: 40, z: 10 }, cave_end: { x: 90, y: 30, z: 12 }, r1_start: { x: 1, y: 2, z: 3 }, r1_end: { x: 4, y: 5, z: 6 }, base: { x: 7, y: 64, z: 8 } };
const point = (w: readonly string[]): Vec3 | string => {
  if (w.length === 3) return w.every((x) => Number.isFinite(Number(x))) ? { x: Number(w[0]), y: Number(w[1]), z: Number(w[2]) } : 'bad';
  return w.length === 1 && WP[w[0]!] ? WP[w[0]!]! : `test: no waypoint "${w.join(' ')}" (!wp list)`;
};
const here = () => ({ x: 0.7, y: 64, z: -3.2 });

describe('parseTestArgs', () => {
  it('cave and cavestart', () => {
    expect(parseTestArgs(['cave', '3'], point, here)).toEqual({ spec: { kind: 'cave', name: 'cave', start: WP.cave_start, goal: WP.cave_end, command: 'fly cave_end' }, runs: 3 });
    expect(parseTestArgs(['cavestart'], point, here)).toMatchObject({ spec: { kind: 'cavestart', start: here(), goal: WP.cave_start, command: 'fly cave_start' }, runs: 1 });
    expect(parseTestArgs(['cavestart', '2', 'from', 'base'], point, here)).toMatchObject({ spec: { start: WP.base }, runs: 2 });
    expect(parseTestArgs(['cavestart', 'from', '1', '2', '3'], point, here)).toMatchObject({ spec: { start: { x: 1, y: 2, z: 3 } }, runs: 1 });
    expect(parseTestArgs(['cave', String(MAX_RUNS + 1)], point, here)).toEqual({ error: `test: runs must be 1..${MAX_RUNS}` });
  });
  it('route and goto', () => {
    expect(parseTestArgs(['route', 'r1', '5', 'noshortcut'], point, here)).toEqual({ spec: { kind: 'route', name: 'route r1', start: WP.r1_start, goal: WP.r1_end, command: 'fly route r1 noshortcut' }, runs: 5 });
    expect(parseTestArgs(['route', 'zz'], point, here)).toEqual({ error: 'test: no waypoint "zz_start" (!wp list)' });
    expect(parseTestArgs(['goto', 'base', 'from', '0', '64', '0', '3'], point, here)).toEqual({ spec: { kind: 'goto', name: 'goto base', start: { x: 0, y: 64, z: 0 }, goal: WP.base, command: 'goto base' }, runs: 3 });
    expect(parseTestArgs(['goto', '5', '64', '5', 'from', 'base'], point, here)).toMatchObject({ spec: { command: 'goto 5 64 5', start: WP.base }, runs: 1 });
    expect(parseTestArgs(['goto', '5', '64', '5', 'from', 'base', '2'], point, here)).toMatchObject({ runs: 2 });
    expect(JSON.stringify(parseTestArgs(['goto', 'base'], point, here))).toMatch(/^\{"error":"usage: !test goto/);
    expect(JSON.stringify(parseTestArgs(['fly'], point, here))).toMatch(/^\{"error":"usage: !test/);
  });
});

describe('!run (and !test cmd): the slash command and the ones never sent', () => {
  it('one line with a leading slash, added when missing', () => {
    expect(parseSlash(['/time', 'query', 'daytime'])).toEqual({ command: '/time query daytime' });
    expect(parseSlash(['replaceitem', 'entity', '@s', 'slot.armor.chest', '0', 'elytra', '1', '392'])).toEqual({ command: '/replaceitem entity @s slot.armor.chest 0 elytra 1 392' });
    expect(parseSlash(['//give', '@s', 'bread'])).toEqual({ command: '/give @s bread' });
    expect(JSON.stringify(parseSlash([]))).toMatch(/usage: !run/);
    expect(JSON.stringify(parseSlash(['/', '@s']))).toMatch(/usage: !run/);
  });
  it('never a command that changes players, their rights or the server, also not behind /execute', () => {
    for (const c of CMD_REFUSED) expect(parseSlash([`/${c}`, 'someone'])).toEqual({ error: `run: /${c} is never sent (who may play, their rights and the server itself are the server owner's)` });
    expect(JSON.stringify(parseSlash(['/OP', 'someone']))).toContain('/op is never sent');
    expect(JSON.stringify(parseSlash(['/execute', 'as', '@a', 'run', 'kick', '@s']))).toContain('/kick is never sent');
    expect(JSON.stringify(parseSlash(['/execute', 'as', '@s', 'run', '/deop', 'someone']))).toContain('/deop is never sent');
    expect(parseSlash(['/execute', 'as', '@s', 'run', 'tp', '@s', '0', '64', '0'])).toEqual({ command: '/execute as @s run tp @s 0 64 0' });
  });
});

describe('kit sources and files', () => {
  const dir = mkdtempSync(join(tmpdir(), 't1-kit-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('start = the snapshot, file = tests/kit.json, else the list', () => {
    const snap = [{ item: 'elytra', count: 1 }];
    expect(resolveKit('start', () => snap, dir)).toEqual({ kit: snap, from: 'start' });
    expect(resolveKit('elytra, firework_rocket 64', () => snap, undefined)).toEqual({ kit: [{ item: 'elytra', count: 1 }, { item: 'firework_rocket', count: 64 }], from: 'testKit' });
    expect(() => resolveKit('file', () => snap, dir)).toThrow(/no kit\.json/);
    writeFileSync(join(dir, 'kit.json'), JSON.stringify(['diamond_chestplate @chest', 'cooked_beef 32']));
    expect(resolveKit('file', () => snap, dir).kit).toEqual([{ item: 'diamond_chestplate', count: 1, slot: 'chest' }, { item: 'cooked_beef', count: 32 }]);
    expect(() => resolveKit('file', () => snap, undefined)).toThrow(/no tests folder/);
  });
  it('the tests folder sits next to settings.json; one file per series', () => {
    expect(testsDirOf(join('home', '.bedrockbot', 'settings.json'), undefined, undefined)).toBe(join('home', '.bedrockbot', 'tests'));
    expect(testsDirOf(undefined, undefined, undefined)).toBeUndefined();
    expect(testsDirOf(undefined, undefined, 'x')).toBe('x');
    expect(recordFileName('route r1', new Date(2026, 10, 8, 21, 5, 9))).toBe('20261108-210509-route-r1.jsonl');
    expect(recordFileName('goto 1 -60 2', new Date(2026, 0, 2, 3, 4, 5))).toBe('20260102-030405-goto-1-60-2.jsonl');
  });
});

describe('!test on the afk registry', () => {
  const consoleLine = (body: string): ChatLine => ({ type: 'announcement', source: 'Server', message: `[Server] ${body}`, body, xuid: '', truth: false });
  const setup = () => {
    const a = afkChat();
    const said: string[] = [];
    const say = a.chat.say.bind(a.chat);
    a.chat.say = (m: string) => {
      said.push(m);
      return say(m);
    };
    return { ...a, said };
  };

  it('is registered with the settings group `test`', () => {
    const { chat } = setup();
    expect(chat.has('test')).toBe(true);
    expect(settingGroups().find(([g]) => g === 'test')?.[1]).toEqual(['testMode', 'testKit']);
  });

  it('testMode off (the default): runs refused, no command sent, the respawn not claimed', () => {
    const { chat, task, said, settings } = setup();
    expect(settings.get('testMode')).toBe(false);
    for (const c of ['!test cave 3', '!test goto base from 0 64 0 3', '!test route r1', '!test cavestart']) chat.handle(consoleLine(c));
    expect(said.every((m) => m.startsWith('test: testMode is off'))).toBe(true);
    expect(said).toHaveLength(4);
    chat.handle(consoleLine('!test'));
    expect(said[4]).toMatch(/^test: testMode off; op: not probed yet/);
    const ctl = testControlOf(task)!;
    expect(ctl.runner.counts).toEqual({ sent: 0, ok: 0, refused: 0, errors: 0, none: 0 });
    expect(respawnClaimed(task)).toBe(false);
    expect(ctl.current()).toBeUndefined();
  });

  it('!run is the owner\'s tool without testMode; !test cmd runs the same; the never-sent list answers at once (decision 0155)', () => {
    const { chat, said } = setup();
    expect(chat.has('run')).toBe(true);
    chat.handle(consoleLine('!run /op someone'));
    chat.handle(consoleLine('!test cmd /op someone'));
    chat.handle(consoleLine('!run'));
    expect(said).toEqual([
      "run: /op is never sent (who may play, their rights and the server itself are the server owner's)",
      "run: /op is never sent (who may play, their rights and the server itself are the server owner's)",
      'usage: !run </command ...> (a slash command the bot sends as itself, e.g. !run /time query daytime)',
    ]);
  });

  it('Track T3: !test inv: status answers with testMode off, a preset and a restore are refused, nothing sent', async () => {
    const { chat, task, said, settings } = setup();
    chat.handle(consoleLine('!test inv status'));
    chat.handle(consoleLine('!test inv early'));
    chat.handle(consoleLine('!test inv restore'));
    chat.handle(consoleLine('!test inv huge'));
    expect(said[0]).toBe('test inv: no preset on');
    expect(said[1]).toMatch(/^test: testMode is off/);
    expect(said[2]).toMatch(/^test: testMode is off/);
    expect(said[3]).toMatch(/^usage: !test inv full \| early/);
    settings.set('testMode', 'on');
    chat.handle(consoleLine('!test inv full'));
    // a first reply before the handler returns (the panel takes the replies said meanwhile)
    expect(said[4]).toBe('test inv full: started (the operator check first); the plan line follows in chat');
    await new Promise((r) => setTimeout(r, 20));
    expect(said[5]).toMatch(/^test: the test harness needs cheats on and the bot op'd/); // not spawned: no op
    expect(testControlOf(task)!.runner.counts.sent).toBe(0);
    expect(testControlOf(task)!.inv.saved()).toBeUndefined();
  });

  it('Track T3 follow-up: the afk registry sets the save guard the movers read; nothing waits without a save; no restore first with testMode off', () => {
    const { task } = setup();
    const g = saveGuardOf(task);
    expect(g).toBeDefined();
    expect(g!.waiting('the home chore')).toBeUndefined();
    expect(heldBySave(task, 'the stash step')).toBeUndefined();
    expect(g!.restoreFirst('the food chore')).toBe(false);
  });

  it('testMode on, not spawned: the probe cannot run, so nothing starts', async () => {
    const { chat, task, said, settings } = setup();
    settings.set('testMode', 'on');
    chat.handle(consoleLine('!test goto 5 64 5 from 0 64 0 2'));
    await new Promise((r) => setTimeout(r, 20));
    expect(said[0]).toMatch(/^test: the test harness needs cheats on and the bot op'd/);
    expect(testControlOf(task)!.current()).toBeUndefined();
    expect(respawnClaimed(task)).toBe(false); // claimed only while a series runs
  });
});
