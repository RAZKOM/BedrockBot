// decision 0075: command_request out, command_output back (skills/test/command.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRunner, isPermissionRefusal, parseCommandOutput, ranNothing, resultText, type CommandSource } from '../../../src/skills/test/command.ts';

/** command_output as BDS 1.26.60.6 sent it (bds-fly3, 2026-11-08). */
const OUT_TP = { origin: { type: 'player', uuid: 'u1', request_id: '', player_entity_id: 0n }, output_type: 'alloutput', success_count: 1, output: [{ message_id: 'commands.tp.success.coordinates', success: true, parameters: ['T1Probe', '0.50', '-60.00', '0.50'] }], has_data: false };
const OUT_DENIED = { origin: { type: 'player', uuid: 'u2' }, output_type: 'alloutput', success_count: 0, output: [{ message_id: 'commands.generic.permission.selector', success: false, parameters: [] }] };

class FakeConn implements CommandSource {
  state = 'spawned';
  sent: Record<string, unknown>[] = [];
  private fns = new Set<(p: unknown) => void>();
  on(_name: 'command_output', fn: (p: unknown) => void): () => void {
    this.fns.add(fn);
    return () => this.fns.delete(fn);
  }
  queue(_name: 'command_request', params: Record<string, unknown>): void {
    this.sent.push(params);
  }
  answer(p: unknown): void {
    for (const fn of [...this.fns]) fn(p);
  }
  last(): { command: string; uuid: string } {
    const p = this.sent[this.sent.length - 1] as { command: string; origin: { uuid: string } };
    return { command: p.command, uuid: p.origin.uuid };
  }
}

describe('parseCommandOutput', () => {
  it('reads the uuid, the success count and the messages', () => {
    expect(parseCommandOutput(OUT_TP)).toEqual({ uuid: 'u1', successCount: 1, messages: [{ id: 'commands.tp.success.coordinates', success: true, params: ['T1Probe', '0.50', '-60.00', '0.50'] }] });
    expect(parseCommandOutput(OUT_DENIED).messages[0]?.id).toBe('commands.generic.permission.selector');
  });
  it('survives missing and odd fields', () => {
    expect(parseCommandOutput(undefined)).toEqual({ uuid: undefined, successCount: 0, messages: [] });
    expect(parseCommandOutput({ origin: { uuid: 5 }, success_count: 'x', output: [null, { parameters: [1, 2] }] })).toEqual({ uuid: undefined, successCount: 0, messages: [{ id: '', success: false, params: ['1', '2'] }] });
  });
  it('tells a lack of rights from other refusals', () => {
    expect(isPermissionRefusal({ ok: false, messageId: 'commands.generic.permission.selector' })).toBe(true);
    expect(isPermissionRefusal({ ok: false, messageId: 'commands.generic.syntax' })).toBe(false);
    expect(isPermissionRefusal({ ok: true, messageId: 'commands.generic.permission.selector' })).toBe(false);
  });
});

describe('CommandRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends a command_request and resolves with the answer of the same uuid', async () => {
    const c = new FakeConn();
    let n = 0;
    const r = new CommandRunner(c, { uuid: () => `u${++n}` });
    const p = r.run('tp @s 0 -60 0');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent[0]).toMatchObject({ command: '/tp @s 0 -60 0', origin: { type: 'player', uuid: 'u1', player_entity_id: 0n }, internal: false, version: 'latest' });
    c.answer({ ...OUT_DENIED, origin: { uuid: 'other' } }); // not ours (a /me of the chat route): ignored
    c.answer(OUT_TP);
    const res = await p;
    expect(res).toMatchObject({ command: '/tp @s 0 -60 0', ok: true, successCount: 1, messageId: 'commands.tp.success.coordinates' });
    expect(resultText(res)).toMatch(/^ok commands\.tp\.success\.coordinates \[T1Probe, 0\.50, -60\.00, 0\.50\]/);
    expect(r.counts).toMatchObject({ sent: 1, ok: 1, refused: 0, errors: 0 });
  });

  it('a refusal is ok=false with the message id; no answer is a timeout', async () => {
    const c = new FakeConn();
    let n = 1;
    const r = new CommandRunner(c, { uuid: () => `u${++n}`, timeoutMs: 1000 });
    const p = r.run('/testfor @s');
    await vi.advanceTimersByTimeAsync(0);
    c.answer(OUT_DENIED);
    expect(await p).toMatchObject({ ok: false, messageId: 'commands.generic.permission.selector' });
    const q = r.run('/tellraw @a {"rawtext":[]}'); // success is silent on BDS
    await vi.advanceTimersByTimeAsync(1200);
    expect(await q).toMatchObject({ ok: false, error: 'timeout' });
  });

  it('Track RF6 (W2): a /fill that changes no block (count 0, its own success message) ran and changed nothing: no refusal, no WARN', async () => {
    const c = new FakeConn();
    const warns: string[] = [];
    const infos: string[] = [];
    const log = { info: (m: string) => infos.push(m), warn: (m: string) => warns.push(m), debug: () => undefined, error: () => undefined };
    const r = new CommandRunner(c, { uuid: () => 'u1', log });
    const p = r.run('/fill 0 64 0 2 66 2 air');
    await vi.advanceTimersByTimeAsync(0);
    c.answer({ origin: { uuid: 'u1' }, success_count: 0, output: [{ message_id: 'commands.fill.success', success: true, parameters: ['0'] }] });
    const res = await p;
    expect(res).toMatchObject({ ok: false, none: true, messageId: 'commands.fill.success' });
    expect(resultText(res)).toMatch(/^changed nothing commands\.fill\.success \[0\]/);
    expect(warns).toEqual([]);
    expect(infos[0]).toMatch(/^command \/fill 0 64 0 2 66 2 air: changed nothing/);
    expect(r.counts).toMatchObject({ sent: 1, ok: 0, refused: 0, none: 1 });
    expect(ranNothing(0, 'commands.fill.success')).toBe(true);
    expect(ranNothing(0, 'commands.generic.permission.selector')).toBe(false); // a refusal stays one
    expect(ranNothing(0, 'commands.fill.outOfWorld')).toBe(false);
    expect(ranNothing(3, 'commands.fill.success')).toBe(false);
    // `!run`'s reply says it ran
    const src = (await import('node:fs')).readFileSync(new URL('../../../src/chat/commands-test.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/r\.none \? 'ran, changed nothing' : 'refused'/);
  });

  it('one command at a time, a gap between them', async () => {
    const c = new FakeConn();
    let n = 0;
    const r = new CommandRunner(c, { uuid: () => `u${++n}`, gapMs: 150 });
    const a = r.run('/give @s elytra 1');
    const b = r.run('/give @s firework_rocket 64');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent).toHaveLength(1);
    c.answer({ ...OUT_TP, origin: { uuid: 'u1' } });
    await a;
    await vi.advanceTimersByTimeAsync(100);
    expect(c.sent).toHaveLength(1); // the gap
    await vi.advanceTimersByTimeAsync(60);
    expect(c.sent).toHaveLength(2);
    c.answer({ ...OUT_TP, origin: { uuid: 'u2' } });
    expect((await b).ok).toBe(true);
  });

  it('refuses a command over the byte limit, before the spawn, and over the per-minute cap', async () => {
    const c = new FakeConn();
    let n = 0;
    const r = new CommandRunner(c, { uuid: () => `u${++n}`, maxPerMinute: 2, gapMs: 0, timeoutMs: 100 });
    expect(await r.run(`/say ${'§a'.repeat(240)}`)).toMatchObject({ ok: false, error: 'too_long' }); // 2 bytes a section sign
    expect(c.sent).toHaveLength(0);
    const first = r.run('/testfor @s');
    await vi.advanceTimersByTimeAsync(150);
    await first;
    const second = r.run('/testfor @s');
    await vi.advanceTimersByTimeAsync(150);
    await second;
    expect(await r.run('/testfor @s')).toMatchObject({ error: 'rate_limited' });
    c.state = 'connecting';
    expect(await r.run('/testfor @s')).toMatchObject({ error: 'not_spawned' });
    expect(c.sent).toHaveLength(2);
  });
  it('Track T3: pace waits at the minute limit instead of failing, even when a timer fires early', async () => {
    vi.useRealTimers(); // the answer timeouts (10 ms) run for real; the pacing sleep is the fake below
    const c = new FakeConn();
    let clock = 0;
    let n = 0;
    const r = new CommandRunner(c, {
      uuid: () => `p${++n}`,
      maxPerMinute: 2,
      gapMs: 0,
      timeoutMs: 10,
      now: () => clock,
      sleep: (ms) => {
        clock += Math.max(0, ms - 3); // a timer 3 ms early
        return Promise.resolve();
      },
    });
    const a = await r.run('/a', { pace: true });
    const b = await r.run('/b', { pace: true });
    expect([a.error, b.error]).toEqual(['timeout', 'timeout']); // nobody answers: sent, then timed out
    const d = await r.run('/c');
    expect(d.error).toBe('rate_limited'); // without pace: refused
    const e = await r.run('/d', { pace: true });
    expect(e.error).toBe('timeout'); // with pace: waited for room, sent
    expect(c.sent).toHaveLength(3);
  });
  it('Track CB1: overlapped commands go out in order before the first is answered, with no gap; each gets its own answer; the next plain one keeps the gap', async () => {
    const c = new FakeConn();
    let n = 0;
    const r = new CommandRunner(c, { uuid: () => `o${++n}`, gapMs: 150 });
    const ps = [1, 2, 3].map((i) => r.run(`/setblock ${i} 0 0 stone`, { overlap: true, pace: true, perMinute: 1000 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent.map((p) => p.command)).toEqual(['/setblock 1 0 0 stone', '/setblock 2 0 0 stone', '/setblock 3 0 0 stone']);
    // answered out of order: each promise gets its own
    c.answer({ ...OUT_DENIED, origin: { uuid: 'o3' } });
    c.answer({ ...OUT_TP, origin: { uuid: 'o1' } });
    c.answer({ ...OUT_TP, origin: { uuid: 'o2' } });
    const res = await Promise.all(ps);
    expect(res.map((x) => x.ok)).toEqual([true, true, false]);
    // a refused overlapped one never holds the next: a too long command fails at once, the one after goes
    const long = r.run(`/setblock 0 0 0 ${'x'.repeat(600)}`, { overlap: true });
    const after = r.run('/setblock 9 0 0 stone', { overlap: true, pace: true, perMinute: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    expect((await long).error).toBe('too_long');
    expect(c.last().command).toBe('/setblock 9 0 0 stone');
    // a plain command after them waits for its turn and the gap
    const plain = r.run('/testfor @s');
    await vi.advanceTimersByTimeAsync(100);
    expect(c.last().command).toBe('/setblock 9 0 0 stone');
    c.answer({ ...OUT_TP, origin: { uuid: 'o4' } });
    await after;
    await vi.advanceTimersByTimeAsync(60);
    expect(c.last().command).toBe('/testfor @s');
    c.answer({ ...OUT_TP, origin: { uuid: 'o5' } });
    expect((await plain).ok).toBe(true);
  });

  it('Track CB1: overlapped commands are not counted in the minute: a plain command right after many goes without waiting', async () => {
    const c = new FakeConn();
    let n = 0;
    const r = new CommandRunner(c, { uuid: () => `m${++n}`, gapMs: 0, maxPerMinute: 2 });
    const ps = Array.from({ length: 5 }, (_, i) => r.run(`/setblock ${i} 0 0 stone`, { overlap: true, pace: true, perMinute: 1000 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(c.sent).toHaveLength(5);
    for (let i = 1; i <= 5; i++) c.answer({ ...OUT_TP, origin: { uuid: `m${i}` } });
    await Promise.all(ps);
    const plain = r.run('/testfor @s');
    await vi.advanceTimersByTimeAsync(0);
    expect(c.last().command).toBe('/testfor @s');
    c.answer({ ...OUT_TP, origin: { uuid: 'm6' } });
    expect((await plain).ok).toBe(true);
  });

  it('Track B33: after a burst at a higher rate a paced command at the lower one waits until enough has left the minute', async () => {
    vi.useRealTimers();
    const c = new FakeConn();
    let clock = 0;
    let n = 0;
    const sleeps: number[] = [];
    const r = new CommandRunner(c, {
      uuid: () => `q${++n}`,
      maxPerMinute: 2,
      gapMs: 0,
      timeoutMs: 1,
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    for (let i = 0; i < 6; i++) {
      clock = i * 1000;
      expect((await r.run(`/b${i}`, { pace: true, perMinute: 6 })).error).toBe('timeout');
    }
    clock = 10_000;
    // 6 in the window, room at 2 a minute: the 5th oldest (sent at 4 s) must leave, at 64 s; one wait
    expect((await r.run('/after', { pace: true })).error).toBe('timeout');
    expect(sleeps.filter((ms) => ms > 1)).toEqual([54_005]);
    expect(c.sent).toHaveLength(7);
  });

  it('Track RF13 (W1): a paced command that must wait for room tells how long, once; one with room tells nothing', async () => {
    vi.useRealTimers();
    const c = new FakeConn();
    let clock = 0;
    let n = 0;
    const r = new CommandRunner(c, {
      uuid: () => `w${++n}`,
      maxPerMinute: 2,
      gapMs: 0,
      timeoutMs: 1,
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
    });
    const waits: number[] = [];
    const onWait = (ms: number) => waits.push(ms);
    for (let i = 0; i < 6; i++) {
      clock = i * 1000;
      await r.run(`/b${i}`, { pace: true, perMinute: 6, onWait });
    }
    expect(waits).toEqual([]);
    clock = 10_000;
    await r.run('/after', { pace: true, onWait });
    expect(waits).toEqual([54_005]);
  });
});
