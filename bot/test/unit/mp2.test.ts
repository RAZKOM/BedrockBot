// Track MP2: what the DW1 media shots of the panel's map and the scripts' `!test cmd` burst showed, each as a rule:
//   - a jump (a teleport scan, `/tp`, a respawn) breaks the map's trail; it was drawn as a straight line across the map
//   - memory less than an hour old is drawn as loaded ground (a `!scan ... fresh` disc was a patchwork of loaded and
//     0.25-faded chunks), counted from when the bot last held the column; very old memory still looks old
//   - a remembered herd's ring fades and a wild one goes after 10 minutes (a teleport scan left rings over the whole disc)
//   - `!run` / `!test cmd` from the panel or POST /api/cmd say their result there, not in the game chat (200 quick
//     commands: 173 results dropped by the chat's reply queue), and the route's answer waits for it (102 of 200
//     answered `replies: []` after the first 3 s while the runner waited its turn)
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as testCmds from '../../src/chat/commands-test.ts';
import type { ChatLine } from '../../src/core/text.ts';
import * as scope from '../../src/core/scope.ts';
import { viaPanel } from '../../src/events/actor.ts';
import { MapBuilder, type MapSource } from '../../src/health/map/data.ts';
import { drawOverlays, markers } from '../../src/health/panel/client/overlays.ts';
import type { Ctx2D } from '../../src/health/panel/client/dom.ts';
import * as paint from '../../src/health/panel/client/paint.ts';
import { ChatTap } from '../../src/health/panel/index.ts';
import { mapMarks } from '../../src/health/panel/marks.ts';
import { silentLogger } from '../../src/log.ts';
import { WorldCache } from '../../src/world/cache/index.ts';
import { World } from '../../src/world/index.ts';
import type { HerdMark } from '../../src/world/cache/herds.ts';
import { afkChat } from './chat/afk-chat.ts';
import { connectAndSpawn } from './connection-fakes.ts';
import { encodeSubChunk, fillSection, readyRegistry, recordedLogin, ReplaySource } from './world/helpers.ts';

afterEach(() => {
  vi.useRealTimers();
});

/** A drawing context that records the path calls (moveTo / lineTo) and the alpha each stroke was drawn at. */
function recorder() {
  const calls: string[] = [];
  const strokes: number[] = [];
  const g: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(g, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k === 'moveTo' || k === 'lineTo') return (x: number, y: number) => calls.push(`${k} ${Math.round(x)} ${Math.round(y)}`);
      if (k === 'stroke') return () => strokes.push(t.globalAlpha as number);
      return () => undefined;
    },
    set(t, k: string, v: unknown) {
      t[k] = v;
      return true;
    },
  }) as unknown as Ctx2D;
  return { ctx, calls, strokes };
}
const view = { scale: 1, dpr: 1, toScreen: (x: number, z: number): [number, number] => [x, z] };

describe('MP2 1: a jump breaks the trail', () => {
  const source = () => {
    const self = { pos: { x: 0, y: 64, z: 0 }, yaw: 0, dimension: 0, moves: 0 };
    const src: MapSource = { world: { self, entities: new Map() } };
    return { self, b: new MapBuilder(src) };
  };

  it('a walk is one line; a teleport the server made (move_player), a step faster than 80 a second and one after a gap are jumps', () => {
    const { self, b } = source();
    let t = 1_000_000;
    const at = (x: number, z: number, dt = 1_000): void => {
      self.pos = { x, y: 64, z };
      t += dt;
      b.sample(t);
    };
    at(0, 0);
    at(4, 0); // walking: 4 a second
    at(8, 0);
    self.moves++; // the server moved the body: `/tp`, a teleport scan's stop
    at(20, 0); // 12 blocks in a second: slower than 80, a jump only by the move
    at(24, 0);
    at(500, 0); // 476 blocks in a second, no move seen (no world model): faster than anything flies
    at(504, 0);
    at(560, 0, 20_000); // 56 blocks after 20 s without a sample (nobody watched): the way between is not known
    at(563, 0);
    self.moves++;
    at(563.5, 0); // moved by the server half a block (a reset): no jump
    const live = b.live(t + 1); // no new sample (under 900 ms)
    expect(live.trail).toEqual([[0, 0], [4, 0], [8, 0], [20, 0, 1], [24, 0], [500, 0, 1], [504, 0], [560, 0, 1], [563, 0], [563.5, 0]]);
    expect(b.build({}, t + 2).trail.filter((p) => (p as { jump?: true }).jump).map((p) => p.x)).toEqual([20, 500, 560]);
  });

  it('a dimension change is a jump; an elytra flight at 35 a second is not', () => {
    const { self, b } = source();
    let t = 0;
    for (let i = 0; i < 4; i++) {
      self.pos = { x: i * 35, y: 120, z: 0 };
      b.sample((t += 1_000));
    }
    self.dimension = 1;
    self.pos = { x: 140 / 8, y: 70, z: 0 };
    b.sample((t += 1_000));
    expect(b.live(t).trail.map((p) => p.length)).toEqual([2, 2, 2, 2, 3]);
  });

  it('the panel draws no line to a jump: a move to it, a line on from it', () => {
    const { ctx, calls } = recorder();
    const live = { dim: 0, bot: null, trail: [[0, 0], [10, 0], [200, 50, 1], [210, 50]], path: null, goal: null, busy: false, result: null, ents: {}, home: null, shelter: null, wps: [] } as unknown as Parameters<typeof drawOverlays>[2];
    drawOverlays(ctx, view, live, [], (id) => id === 'trail', 1000, 1000);
    expect(calls).toEqual(['moveTo 0 0', 'lineTo 10 0', 'moveTo 200 50', 'lineTo 210 50']);
  });
});

describe('MP2 2: memory under an hour old looks loaded; the age counts from the unload', () => {
  const h = 3_600_000;
  const now = 1_800_000_000_000;

  it('the fade: 0 for an hour, ramped in over the next, the old curve after (0.43 a day, 0.6 at most)', () => {
    const fade = paint.mapFade;
    const grace = (paint as unknown as { MAP_FADE_GRACE_MS?: number }).MAP_FADE_GRACE_MS;
    expect(grace).toBeGreaterThanOrEqual(h);
    for (const age of [0, 60_000, 30 * 60_000, h]) expect(fade(false, now - age, now)).toBe(0);
    expect(fade(false, now - 1.5 * h, now)).toBeGreaterThan(0);
    expect(fade(false, now - 1.5 * h, now)).toBeLessThan(fade(false, now - 2 * h, now));
    expect(fade(false, now - 2 * h, now)).toBeCloseTo(0.25 + 0.35 * (1 - 2 ** (-2 / 24)), 6);
    expect(fade(false, now - 24 * h, now)).toBeCloseTo(0.425, 6);
    expect(fade(false, now - 1000 * h, now)).toBeCloseTo(0.6, 3);
    // a column refreshed by a scan 10 minutes ago is drawn pixel for pixel as a loaded one
    const tile = (live: boolean) => paint.mapDecodeTile({ cx: 0, cz: 0, live, rev: 1, updatedAt: now - 10 * 60_000, y: Buffer.alloc(512).toString('base64'), c: Buffer.alloc(64, 0x55).toString('base64') }, []);
    expect(paint.mapPixels(tile(false), 'class', 'auto', null, now)).toEqual(paint.mapPixels(tile(true), 'class', 'auto', null, now));
  });

  it('a column held for hours is as of its unload in the cache, not as of its load', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const reg = readyRegistry();
    const STONE = reg.runtimeIdOf(reg.stateIdOf('stone')!);
    const src = new ReplaySource();
    const world = new World(src, { logger: silentLogger, defer: (fn) => fn() });
    const { startGame, itemRegistry } = recordedLogin();
    src.emit('start_game', startGame);
    src.emit('item_registry', itemRegistry as unknown as Record<string, unknown>);
    src.emit('network_chunk_publisher_update', { coordinates: { x: 8, y: 0, z: 8 }, radius: 32, saved_chunks: [] });
    const dir = mkdtempSync(join(tmpdir(), 'bb-mp2-'));
    const cache = new WorldCache({ dir, flushIntervalMs: 0, logger: silentLogger });
    cache.attach(world);
    src.emit('level_chunk', { x: 0, z: 0, dimension: 0, sub_chunk_count: 0, highest_subchunk_count: 1, cache_enabled: false, blobs: [], payload: Buffer.alloc(0) });
    src.emit('subchunk', { cache_enabled: false, dimension: 0, origin: { x: 0, y: -4, z: 0 }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: encodeSubChunk([fillSection(() => STONE)], { y: -4 }) }] });
    expect(cache.liveSummary(0, 0)?.updatedAt).toBe(now);
    vi.setSystemTime(now + 3 * h); // held three hours, nothing changed
    src.emit('network_chunk_publisher_update', { coordinates: { x: 1600, y: 0, z: 0 }, radius: 32, saved_chunks: [] });
    expect(cache.liveSummary(0, 0)).toBeUndefined();
    expect(cache.cachedSummary(0, 0)?.updatedAt).toBe(now + 3 * h);
    expect(paint.mapFade(false, cache.cachedSummary(0, 0)!.updatedAt, now + 3 * h + 60_000)).toBe(0);
    cache.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('MP2 4: remembered herds fade, and a wild one goes', () => {
  const now = 1_800_000_000_000;
  const herd = (x: number, ageMin: number, penned = false): HerdMark => ({ cx: x >> 4, cz: 0, x, y: 64, z: 0, wild: penned ? {} : { cow: { adults: 2, babies: 0 } }, penned: penned ? { sheep: { adults: 3, babies: 1 } } : {}, at: now - ageMin * 60_000 });

  it('the marks: a wild herd unseen for 10 minutes is left out, a penned one stays; each says when it was seen', () => {
    const herds = [herd(1, 0), herd(2, 9), herd(3, 11), herd(4, 600, true)];
    const m = mapMarks({ herds: { near: () => herds } }, { x: 0, y: 64, z: 0 }, 256, 200, now);
    expect(m.herds.map((h) => [h.x, h.penned, (h as { at?: number }).at])).toEqual([
      [1, false, now],
      [2, false, now - 9 * 60_000],
      [4, true, now - 600 * 60_000],
    ]);
  });

  it('the page: a ring seen now full, one seen 5 minutes ago fainter, a penned one seen long ago faint; the tap says when', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const marks = { chests: [], herds: [{ x: 1, y: 64, z: 0, n: 2, kind: 'cow', penned: false, at: now }, { x: 50, y: 64, z: 0, n: 2, kind: 'cow', penned: false, at: now - 5 * 60_000 }, { x: 100, y: 64, z: 0, n: 4, kind: 'sheep', penned: true, at: now - 600 * 60_000 }] };
    const list = markers(null, marks, (id) => id === 'passive');
    const alpha = list.map((l) => (l as { alpha?: number }).alpha ?? 1);
    expect(alpha[0]).toBe(1);
    expect(alpha[1]).toBeLessThan(0.8);
    expect(alpha[1]).toBeGreaterThan(alpha[2]!);
    expect(alpha[2]).toBeLessThanOrEqual(0.35);
    expect(list.map((l) => l.more)).toEqual([['seen 0 s ago'], ['seen 5 min ago'], ['seen 10 h ago']]);
    const { ctx, strokes } = recorder();
    drawOverlays(ctx, view, null, list, () => true, 1000, 1000);
    expect(strokes).toEqual(alpha);
  });
});

describe('MP2 3: `!run` and `!test cmd` answer their caller, not the game chat', () => {
  const consoleLine = (body: string): ChatLine => ({ type: 'announcement', source: 'Server', message: `[Server] ${body}`, body, xuid: '', truth: false });
  const panelLine = (body: string): ChatLine => ({ type: 'chat', source: 'Steve', message: body, body, xuid: '', truth: false });

  it('the tag: the panel and Discord get it on their own door, the game and the console in the game as before', () => {
    const tag = (testCmds as unknown as { slashReplyTag?: (s: { via: string } | undefined) => unknown }).slashReplyTag;
    expect(tag?.({ via: 'panel' })).toEqual({ level: 'quiet', to: 'own' });
    expect(tag?.({ via: 'discord' })).toEqual({ level: 'quiet', to: 'own' });
    expect(tag?.({ via: 'chat' })).toBe('quiet');
    expect(tag?.({ via: 'console' })).toBe('quiet');
    expect(tag?.(undefined)).toBe('quiet');
  });

  it('a panel `!test cmd` on a spawned bot: the op probe and the command answered, its result in the panel only, no chat packet, and the command\'s later answer settles with it', async () => {
    vi.useFakeTimers();
    const a = afkChat();
    const client = await connectAndSpawn(a.conn, a.clients);
    const tap = new ChatTap();
    tap.attach(a.chat);
    const answer = (): void => {
      // every command request the bot sent and nobody answered yet: success
      for (const s of client.sent.filter((p) => p.name === 'command_request' && !(p.params as { answered?: boolean }).answered)) {
        (s.params as { answered?: boolean }).answered = true;
        const uuid = (s.params.origin as { uuid: string }).uuid;
        client.receive('command_output', { origin: { uuid }, success_count: 1, output: [{ success: true, message_id: 'commands.time.query.daytime', parameters: ['1000'] }] });
      }
    };
    const text = () => client.sent.filter((p) => p.name === 'text').length;
    const before = text();
    const sc = scope.newScope('panel', '!test cmd /time query daytime', Date.now(), undefined, 'owner'); // the panel's owner
    const mark = tap.total;
    viaPanel(() => a.chat.handle(panelLine('!test cmd /time query daytime'), true, sc));
    const later = (scope as unknown as { laterAnswer?: (s: scope.CommandScope) => Promise<unknown> | undefined }).laterAnswer?.(sc);
    expect(later).toBeInstanceOf(Promise);
    for (let i = 0; i < 20 && tap.since(mark, sc.id).length === 0; i++) {
      await vi.advanceTimersByTimeAsync(200);
      answer();
    }
    await later;
    expect(tap.since(mark, sc.id)).toEqual(['run /time: ok (1): commands.time.query.daytime [1000]']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(text()).toBe(before); // nothing in the game chat
    // the console's `!run`: answered in the game as before
    a.chat.handle(consoleLine('!run /time query daytime'));
    for (let i = 0; i < 20 && text() === before; i++) {
      await vi.advanceTimersByTimeAsync(200);
      answer();
    }
    expect(text()).toBe(before + 1);
  });

  it('ChatTap.hold keeps a waited-for command\'s lines past the 64 the tap keeps for answers', () => {
    const tap = new ChatTap() as ChatTap & { hold?: (s: number) => void; release?: (s: number) => void };
    const mark = tap.total;
    tap.hold?.(7);
    tap.add('run /fill: ok (1)', false, { scope: 7, to: '' });
    for (let i = 0; i < 100; i++) tap.add(`a chore's line ${i}`, true);
    expect(tap.since(mark, 7).filter((l) => l.startsWith('run'))).toEqual(['run /fill: ok (1)']);
    tap.release?.(7);
  });
});

describe('MP2 follow-up: the spawners overlay is off by default, like the ores (both x-ray)', () => {
  it('off in the switches, and a switch stored on by an older page is dropped once', async () => {
    const defs = (await import('../../src/health/panel/client/mapdefs.ts')) as unknown as { MAP_OVERLAYS: readonly { id: string; on: boolean }[]; storedSwitch?: (id: string, v: number) => boolean };
    expect(defs.MAP_OVERLAYS.find((o) => o.id === 'spawners')?.on).toBe(false);
    expect(defs.MAP_OVERLAYS.find((o) => o.id === 'ores')?.on).toBe(false);
    const kept = defs.storedSwitch;
    expect(kept?.('spawners', 2)).toBe(false); // stored on by a page before the change: dropped
    expect(kept?.('spawners', 3)).toBe(true); // stored by a page after it: the owner's own choice
    expect(kept?.('ores', 1)).toBe(false);
    expect(kept?.('ores', 2)).toBe(true);
    expect(kept?.('chests', 1)).toBe(true);
    // with the switch off the page draws no spawner marker
    const marks = { chests: [], herds: [], blocks: { spawner: [[1, 20, 2, 'mob_spawner']] as [number, number, number, string][] } };
    const on = (id: string): boolean => defs.MAP_OVERLAYS.find((o) => o.id === id)?.on ?? false;
    expect(markers(null, marks, on).filter((m) => m.overlay === 'spawners')).toEqual([]);
  });
});
