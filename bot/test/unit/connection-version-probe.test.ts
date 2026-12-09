// Track VP1: a version refusal the bot answers by itself with another version is not an incident (no kicked event,
// no away note, no kick warning), a real kick and the last version refused still are; the version that joined is
// kept per server and tried first at the next start (connection.ts lastJoined/onJoined, versionMemory.ts). Fakes only.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClientOptions } from 'bedrock-protocol';
import { Connection, VERSION_RETRY_MS, type ConnectionOptions } from '../../src/connection/connection.ts';
import type { CloseInfo } from '../../src/connection/types.ts';
import { joinedVersionFile, loadJoinedVersion, saveJoinedVersion } from '../../src/connection/versionMemory.ts';
import { EventBus } from '../../src/events/bus.ts';
import type { BotEvent } from '../../src/events/registry.ts';
import { wireEvents } from '../../src/events/wire.ts';
import { noteFor } from '../../src/health/panel/notes.ts';
import type { Logger } from '../../src/log.ts';
import { FakeClient, flush, INFO, TARGET } from './connection-fakes.ts';

const AUTO = ['1.26.60', '1.26.70', '1.26.51'];

function lines() {
  const out: { level: string; msg: string }[] = [];
  const at = (level: string) => (msg: string) => void out.push({ level, msg });
  const log = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') } as unknown as Logger;
  return { out, log };
}

function setup(extra: Partial<ConnectionOptions> = {}, versions: readonly string[] = AUTO) {
  const clients: FakeClient[] = [];
  const seen: ClientOptions[] = [];
  const { out, log } = lines();
  const conn = new Connection({
    version: versions[0]!,
    versions,
    username: 'UnitBot',
    logger: log,
    reconnect: { baseMs: 5_000, jitter: 0 },
    ping: vi.fn(() => Promise.resolve({ ...INFO, protocol: undefined })), // no ping protocol, as on a Realm
    createClient: (opts) => {
      seen.push(opts);
      const c = new FakeClient();
      clients.push(c);
      return c;
    },
    ...extra,
  });
  const closes: CloseInfo[] = [];
  conn.onClose((i) => closes.push(i));
  const bus = new EventBus();
  bus.strict = true;
  const events: BotEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const w = wireEvents({ bus, server: 'unit', conn });
  return { conn, clients, seen, closes, events, out, stop: () => w.stop() };
}

describe('a version refusal the bot answers by itself', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('no kicked event, no away note, one info line and no warning', async () => {
    const s = setup();
    const p = s.conn.connect(TARGET);
    await flush();
    s.clients[0]!.kick('outdated_client');
    expect(s.closes[0]).toMatchObject({ kind: 'kick', willReconnect: true, versionRetry: '1.26.70' });
    await vi.advanceTimersByTimeAsync(VERSION_RETRY_MS);
    s.clients[1]!.spawn();
    await p;
    expect(s.events.map((e) => e.kind)).toEqual(['connection.connected']);
    expect(s.events.map(noteFor).filter((n) => n !== undefined)).toEqual([]);
    expect(s.out.filter((l) => l.level === 'warn' || l.level === 'error')).toEqual([]);
    expect(s.out.filter((l) => l.msg.includes('refused game version'))).toEqual([{ level: 'info', msg: 'server refused game version 1.26.60 (kicked: outdated_client); trying 1.26.70 in 1000 ms' }]);
    s.conn.disconnect();
    s.stop();
  });

  it('a real kick still notes, and so does the last version refused', async () => {
    const s = setup();
    const p = s.conn.connect(TARGET);
    await flush();
    s.clients[0]!.spawn();
    await p;
    s.clients[0]!.kick('kicked', 'Kicked by an operator');
    expect(s.closes[0]?.versionRetry).toBeUndefined();
    const kicked = s.events.find((e) => e.kind === 'connection.kicked');
    expect(kicked).toBeDefined();
    expect(noteFor(kicked!)).toMatchObject({ title: 'the bot was kicked' });
    expect(s.out.some((l) => l.level === 'warn' && l.msg.includes('kicked: kicked'))).toBe(true);
    s.conn.disconnect();
    s.stop();

    const t = setup({}, ['1.26.60', '1.26.70']);
    const q = t.conn.connect(TARGET).catch((e: unknown) => e);
    await flush();
    t.clients[0]!.kick('outdated_client');
    await vi.advanceTimersByTimeAsync(VERSION_RETRY_MS);
    t.clients[1]!.kick('outdated_client');
    await q;
    const last = t.events.filter((e) => e.kind === 'connection.kicked');
    expect(last).toHaveLength(1);
    expect(last[0]!.data).toMatchObject({ reason: 'outdated_client', willReconnect: false });
    expect(noteFor(last[0]!)).toMatchObject({ title: 'the bot was kicked' });
    expect(t.out.some((l) => l.level === 'error' && l.msg === 'server refused game version 1.26.70: kicked: outdated_client')).toBe(true);
    t.stop();
  });
});

describe('the version that joined last time', () => {
  let dir: string;
  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), 'bedrockbot-vp1-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is kept at a join and tried first at the next start: no refused login', async () => {
    const file = join(dir, 'versions', 'realm-x.json');
    const a = setup({ lastJoined: loadJoinedVersion(file), onJoined: (v) => saveJoinedVersion(file, v) });
    const p = a.conn.connect(TARGET);
    await flush();
    a.clients[0]!.kick('outdated_client');
    await vi.advanceTimersByTimeAsync(VERSION_RETRY_MS);
    a.clients[1]!.spawn();
    await p;
    a.conn.disconnect();
    a.stop();
    expect(loadJoinedVersion(file)).toBe('1.26.70');

    // the next start
    const b = setup({ lastJoined: loadJoinedVersion(file), onJoined: (v) => saveJoinedVersion(file, v) });
    const q = b.conn.connect(TARGET);
    await flush();
    expect(b.seen.map((o) => o.version)).toEqual(['1.26.70']);
    b.clients[0]!.spawn();
    await q;
    expect(b.clients).toHaveLength(1);
    b.conn.disconnect();
    b.stop();
  });

  it('refused, it falls back as before (the configured order), and the new join is kept', async () => {
    const file = join(dir, 'v.json');
    saveJoinedVersion(file, '1.26.70');
    const s = setup({ lastJoined: loadJoinedVersion(file), onJoined: (v) => saveJoinedVersion(file, v) });
    const p = s.conn.connect(TARGET);
    await flush();
    s.clients[0]!.kick('outdated_server');
    expect(s.closes[0]?.versionRetry).toBe('1.26.60');
    await vi.advanceTimersByTimeAsync(VERSION_RETRY_MS);
    expect(s.seen.map((o) => o.version)).toEqual(['1.26.70', '1.26.60']);
    s.clients[1]!.spawn();
    await p;
    expect(loadJoinedVersion(file)).toBe('1.26.60');
    s.conn.disconnect();
    s.stop();
  });

  it('a remembered version that is not configured, or a bad file, is ignored', async () => {
    const s = setup({ lastJoined: '1.26.70' }, ['1.26.60', '1.26.51']);
    const p = s.conn.connect(TARGET);
    await flush();
    expect(s.seen[0]?.version).toBe('1.26.60');
    s.clients[0]!.spawn();
    await p;
    s.conn.disconnect();
    s.stop();

    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{"v":2}');
    const warned: string[] = [];
    expect(loadJoinedVersion(bad, (m) => warned.push(m))).toBeUndefined();
    expect(warned[0]).toMatch(/not a joined-version file/);
    writeFileSync(bad, 'not json');
    expect(loadJoinedVersion(bad, (m) => warned.push(m))).toBeUndefined();
    expect(warned[1]).toMatch(/could not be read/);
    expect(loadJoinedVersion(join(dir, 'none.json'))).toBeUndefined();
    expect(loadJoinedVersion(undefined)).toBeUndefined();
    saveJoinedVersion(undefined, '1.26.70'); // --no-config: nowhere
  });

  it('the file sits per server beside the config file, none with --no-config', () => {
    writeFileSync(join(dir, 'config.json'), '{}');
    const env = { ...process.env, BEDROCKBOT_CONFIG: join(dir, 'config.json') };
    const file = joinedVersionFile({ config: join(dir, 'config.json'), target: 'realm', 'realm-name': 'Our Realm' }, env);
    expect(file).toBe(join(dir, 'versions', 'realm-Our_Realm.json'));
    expect(joinedVersionFile({ config: join(dir, 'config.json'), host: '10.0.0.2', port: '19133' }, env)).toBe(join(dir, 'versions', '10.0.0.2_19133.json'));
    expect(joinedVersionFile({ 'no-config': true })).toBeUndefined();
    saveJoinedVersion(file, '1.26.70', new Date('2026-12-08T00:00:00Z'));
    expect(JSON.parse(readFileSync(file!, 'utf8'))).toEqual({ v: 1, version: '1.26.70', at: '2026-12-08T00:00:00.000Z' });
  });
});
