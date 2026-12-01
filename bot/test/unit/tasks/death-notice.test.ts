// Decision 0165 (docs/dev/death.md): an owner's or member's death. Each death source is parsed from the packets a bot
// really got on bds-hard (fixtures/death-packets-1.26.60.json: an observer bot while a second client died near it, far
// from it and in the Nether; the truth is the server's own death event), then the order of the sources, the upgrade,
// the waypoint, the line for each kind of death and who gets one.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat } from '../../../src/chat/chat.ts';
import { waypointStoreOf } from '../../../src/chat/commands-nav.ts';
import type { Role } from '../../../src/chat/roles.ts';
import { Metrics } from '../../../src/connection/metrics.ts';
import type { Vec3 } from '../../../src/connection/types.ts';
import { RuntimeSettings, SETTINGS_VALUE_KEY } from '../../../src/config/settings.ts';
import { silentLogger } from '../../../src/log.ts';
import type { CommonTaskOptions, TaskContext } from '../../../src/tasks/base.ts';
import {
  causeOf,
  DEATH_ALIVE_GRACE_MS,
  DEATH_POINT_WAIT_MS,
  DEATH_TAG,
  DEATH_TELL_WAIT_MS,
  deathFoundLine,
  deathLine,
  DeathNotice,
  deathNoticeOf,
  deathPointOf,
  deathWaypointName,
  groundBelow,
  killerOf,
  parseDeathText,
  type DeathCause,
  type DeathNoticeDeps,
  type DeathSpot,
  type PlayerDiedData,
} from '../../../src/tasks/death-notice.ts';
import { gameRulesOf, GameRules, keepsInventory } from '../../../src/world/game-rules.ts';
import { createMobility, type Mobility } from '../../../src/tasks/mobility.ts';
import { WorldClock } from '../../../src/tasks/night.ts';
import { PlayerLocator } from '../../../src/tasks/process/locator.ts';
import { afkTask, type WalkingTask } from '../../../src/tasks/registry.ts';
import { RespawnController } from '../../../src/tasks/respawn.ts';
import { WaypointStore } from '../../../src/waypoints/store.ts';
import { flush, setup as connSetup, TARGET } from '../connection-fakes.ts';

interface Packet {
  dt: number;
  name: string;
  params: Record<string, unknown>;
}
interface Case {
  self: { name: string; runtimeId: string };
  truth: { location: Vec3; cause: string };
  packets: Packet[];
}
const FX = JSON.parse(readFileSync(new URL('../fixtures/death-packets-1.26.60.json', import.meta.url), 'utf8')) as { cases: Record<string, Case> };

class Source {
  private readonly fns = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void {
    let s = this.fns.get(name);
    if (!s) this.fns.set(name, (s = new Set()));
    s.add(fn);
    return () => s.delete(fn);
  }
  emit(name: string, p: Record<string, unknown>): void {
    for (const fn of [...(this.fns.get(name) ?? [])]) fn(p);
  }
}

/** The death text of a case: who died. */
function victimOf(c: Case): string {
  const t = c.packets.find((p) => p.name === 'text');
  return String((t!.params.parameters as string[])[0]);
}

function make(o: { self?: string; selfDim?: number; roles?: Record<string, Role>; enabled?: boolean; source?: Source; kept?: () => boolean | undefined; ground?: DeathNoticeDeps['ground'] } = {}) {
  const source = o.source ?? new Source();
  const locator = new PlayerLocator(source);
  const store = new WaypointStore();
  const said: { to: string; text: string; alone: boolean }[] = [];
  const emitted: PlayerDiedData[] = [];
  const d: DeathNoticeDeps = {
    source,
    lastPosition: (n) => {
      const s = locator.lastSeen(n);
      return s ? { feet: s.feet, dim: s.dim, ...(s.falling ? { falling: true } : {}) } : undefined;
    },
    ...(o.kept ? { kept: o.kept } : {}),
    ...(o.ground ? { ground: o.ground } : {}),
    selfName: () => o.self ?? 'Bot',
    selfDim: () => o.selfDim ?? 0,
    roleOf: (n, xuid) => (xuid === '2535400000000001' ? 'owner' : (o.roles?.[n.toLowerCase()] ?? 'guest')),
    enabled: () => o.enabled ?? true,
    waypoints: store,
    tell: (to, text, alone) => said.push({ to, text, alone: alone ?? false }),
    emit: (e) => emitted.push(e),
  };
  const notice = new DeathNotice(d);
  return { source, locator, store, said, emitted, notice };
}

/** Replays a case's packets at their recorded times; returns the bot's view after the last one (+ the wait). */
function replay(c: Case, roles?: Record<string, Role>) {
  const victim = victimOf(c);
  const m = make({ self: c.self.name, roles: roles ?? { [victim.toLowerCase()]: 'member' } });
  let t = 0;
  for (const p of c.packets) {
    vi.advanceTimersByTime(Math.max(0, p.dt - t));
    t = Math.max(t, p.dt);
    m.source.emit(p.name, p.params);
  }
  vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 100);
  return { ...m, victim };
}

/** The waypoint's block holds the server's death position (within 1 block on each axis of the block's centre). */
function within1(w: { x: number; y: number | null; z: number }, truth: Vec3): boolean {
  return Math.abs(w.x + 0.5 - truth.x) <= 1 && Math.abs((w.y ?? NaN) - truth.y) <= 1 && Math.abs(w.z + 0.5 - truth.z) <= 1;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('death sources parsed from the packets of a real server', () => {
  it('the death message of every case: the player, the key, the killer', () => {
    const got = Object.fromEntries(Object.entries(FX.cases).map(([k, c]) => [k, parseDeathText(c.packets.find((p) => p.name === 'text')!.params)]));
    expect(got.fall).toEqual({ name: victimOf(FX.cases.fall!), key: 'death.fell.accident.generic' });
    expect(got.lava?.key).toBe('death.attack.lava');
    expect(got.void?.key).toBe('death.attack.outOfWorld');
    expect(got.mob).toMatchObject({ key: 'death.attack.mob', killer: 'a husk' });
    expect(got.far?.key).toBe('death.attack.generic');
    expect(got.nether?.key).toBe('death.attack.generic');
    // any other text is no death
    expect(parseDeathText({ type: 'chat', message: 'death.attack.lava', parameters: ['Steve'] })).toBeUndefined();
    expect(parseDeathText({ type: 'translation', message: 'commands.tp.success', parameters: ['Steve'] })).toBeUndefined();
    expect(parseDeathText({ type: 'translation', message: 'death.attack.lava', parameters: [] })).toBeUndefined();
    expect(parseDeathText({ type: 'translation', message: '§e%death.attack.lava', parameters: ['§aSteve'] })).toEqual({ name: 'Steve', key: 'death.attack.lava' });
    expect([killerOf('%entity.husk.name'), killerOf('%entity.minecraft:iron_golem.name'), killerOf('%entity.enderman.name'), killerOf('Alex')]).toEqual(['a husk', 'an iron golem', 'an enderman', 'Alex']);
  });

  it("the game's death point: set_entity_data near the bot, add_player when the player comes into range; feet = y - 1", () => {
    const fall = FX.cases.fall!;
    const sed = fall.packets.find((p) => p.name === 'set_entity_data' && deathPointOf(p.params.metadata));
    expect(deathPointOf(sed!.params.metadata)).toEqual({ pos: { x: 70, y: -60, z: 40 } }); // truth 70.5 -60 40.5
    const far = FX.cases.far!;
    const add = far.packets.filter((p) => p.name === 'add_player').at(-1)!;
    expect(deathPointOf(add.params.metadata)).toEqual({ pos: { x: 1200, y: -60, z: 40 }, dim: 0 }); // truth 1200.5 -60 40.5
    expect(deathPointOf(FX.cases.void!.packets.find((p) => p.name === 'set_entity_data')!.params.metadata)).toEqual({ pos: { x: 130, y: -104, z: 40 } });
    expect(deathPointOf([{ key: 'player_last_death_position', value: { x: 1e9, y: 0, z: 0 } }])).toBeUndefined();
    expect(deathPointOf(undefined)).toBeUndefined();
  });

  it('the locator bar in the Nether: an update without the actor id is the player of its group handle, with its dimension', () => {
    const nether = FX.cases.nether!;
    const source = new Source();
    const loc = new PlayerLocator(source);
    const victim = victimOf(nether);
    for (const p of nether.packets) {
      if (p.name === 'text') break;
      source.emit(p.name, p.params);
    }
    const seen = loc.lastSeen(victim);
    expect(seen?.dim).toBe(1);
    expect([seen?.feet.x, seen?.feet.z, Math.round(seen?.feet.y ?? NaN)]).toEqual([0.5, 0.5, 200]);
    // find keeps to the overworld (!come): the last overworld position before the portal
    expect(loc.find(victim)?.feet.x).toBe(-7.5);
  });

  it('a group handle seen for two players is not used for updates without the actor id', () => {
    const source = new Source();
    const loc = new PlayerLocator(source);
    source.emit('player_list', { records: { records: [{ type: 'add', uuid: 'a', entity_unique_id: '-1', username: 'Ann' }, { type: 'add', uuid: 'b', entity_unique_id: '-2', username: 'Bob' }] } });
    const add = (id: string) => ({ group_handle: 'h', waypoint: { world_position: { position: { x: 0, y: 32769, z: 0 }, dimension_id: 0 }, actor_unique_id: id }, action: 'add' });
    source.emit('locator_bar', { waypoints: [add('-1'), add('-2')] });
    source.emit('locator_bar', { waypoints: [{ group_handle: 'h', waypoint: { world_position: { position: { x: 5, y: 101.62, z: 5 }, dimension_id: 1 } }, action: 'update' }] });
    expect(loc.lastSeen('Ann')).toBeUndefined();
    expect(loc.lastSeen('Bob')).toBeUndefined();
  });
});

describe('each case replayed: the spot, its source and its accuracy', () => {
  for (const [kind, source, dim] of [
    ['generic', 'point', 0],
    ['fall', 'point', 0],
    ['lava', 'point', 0],
    ['void', 'point', 0],
    ['mob', 'point', 0],
    ['far', 'last', 0],
    ['nether', 'last', 1],
  ] as const) {
    it(`${kind}: from ${source === 'point' ? "the game's death point" : 'the last position before the message'}, within 1 block`, () => {
      const c = FX.cases[kind]!;
      const r = replay(c);
      const rec = r.notice.last(r.victim);
      expect(rec, kind).toBeDefined();
      // the far case: the death point arrived later (the respawn near the bot), the same block: upgraded without a line
      expect(rec!.spot?.source).toBe(kind === 'far' ? 'point' : source);
      expect(rec!.spot?.dim).toBe(dim);
      const wpName = rec!.waypoint!;
      expect(wpName).toBe(`${dim === 1 ? 'nether_' : ''}${deathWaypointName(r.victim)}`);
      const w = r.store.get(wpName)!;
      expect(within1(w, c.truth.location), `${kind}: waypoint ${w.x} ${w.y} ${w.z}, server ${JSON.stringify(c.truth.location)}`).toBe(true);
      expect(r.said).toHaveLength(1);
      expect(r.said[0]!.to).toBe(r.victim);
      expect(r.emitted).toHaveLength(1);
      expect(r.emitted[0]).toMatchObject({ player: r.victim, dim, waypoint: wpName });
    });
  }

  it('the lines of the cases', () => {
    const line = (k: string) => replay(FX.cases[k]!).said[0]!.text.replace(/Dr\w+/g, 'Steve').replace(/dr\w+_death/g, 'steve_death');
    expect(line('fall')).toBe('Steve, you died at 70 -60 40 in the overworld (fell). Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there');
    expect(line('lava')).toBe('Steve, you died at 100 -60 40 in the overworld (lava). Lava burns what falls in it: only what landed beside it may be left. !goto steve_death sends me there');
    expect(line('void')).toBe('Steve, you fell out of the world near 130 40 in the overworld: the void destroys everything that falls in, so nothing is left to fetch');
    expect(line('mob')).toContain('(killed by a husk)');
    expect(line('far')).toBe('Steve, you died at 1200 -60 40 in the overworld. Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there');
    expect(line('nether')).toBe('Steve, you died at 0 200 0 in the Nether. Your things lie there and vanish 5 minutes after someone comes near. !nether, then !goto steve_death, sends me there');
  });
});

describe('the order of the sources and the upgrade', () => {
  const steveList = { records: { records: [{ type: 'add', uuid: 'u1', entity_unique_id: '-7', username: 'Steve', xbox_user_id: '' }] } };
  const text = (key = 'death.fell.accident.generic') => ({ type: 'translation', message: key, parameters: ['Steve'] });
  const at = (x: number, y: number, z: number, dim = 0) => ({ waypoints: [{ group_handle: 'g', waypoint: { world_position: { position: { x, y: y + 1.62, z }, dimension_id: dim }, actor_unique_id: '-7' }, action: 'update' }] });
  const point = (x: number, y: number, z: number, dim?: number) => [{ key: 'player_last_death_position', value: { x, y: y + 1, z } }, ...(dim !== undefined ? [{ key: 'player_last_death_dimension', value: dim }] : [])];
  /** The respawn as a far bot sees it: player_location with coordinates. */
  const respawn = (m: ReturnType<typeof make>) => m.source.emit('player_location', { entity_unique_id: '-7', type: 'coordinates', position: { x: 0.5, y: 65.62, z: 0.5 } });

  it('no position at all: the line says so; the death point later fills the waypoint in and says where', () => {
    const m = make({ roles: { steve: 'member' } });
    m.source.emit('player_list', steveList);
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    respawn(m);
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said.map((s) => s.text)).toEqual(['Steve, you died (fell) too far away for me to see where. When you come near me I learn the spot (!wp steve_death)']);
    expect(m.store.get('steve_death')).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: point(300, 70, -40, 0) });
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: 300, y: 70, z: -40 }, dim: 0, source: 'point' });
    expect(m.store.get('steve_death')).toMatchObject({ x: 300, y: 70, z: -40, note: 'fell', at: '2026-12-01T12:00:00.000Z' }); // the time of the death, not of the upgrade
    expect(m.said.at(-1)!.text).toBe('Steve, I know where you died now: 300 70 -40 in the overworld. !goto steve_death sends me there');
  });

  it('the last position first; a death point that differs moves the waypoint without a second line', () => {
    const m = make({ roles: { steve: 'member' } });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', at(500.5, 80, 20.5));
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    // a fall over ground the bot does not know: below the last position, the waypoint x and z only
    expect(m.store.get('steve_death')).toMatchObject({ x: 500, y: null, z: 20 });
    expect(m.notice.last('Steve')?.spot).toMatchObject({ source: 'last', below: true, pos: { x: 500, y: 80, z: 20 } });
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: point(500, 77, 21, 0) });
    expect(m.store.get('steve_death')).toMatchObject({ x: 500, y: 77, z: 21 });
    // the line, held until the respawn (this add_player), says the death point
    expect(m.said).toEqual([]);
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said.map((x) => x.text)).toEqual(['Steve, you died at 500 77 21 in the overworld (fell). Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there']);
    // once said, a better spot moves the waypoint without a second line
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    m.source.emit('player_location', { entity_unique_id: '-7', type: 'coordinates', position: { x: 0.5, y: 65.62, z: 0.5 } });
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said).toHaveLength(2);
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: point(510, 77, 21, 0) });
    expect(m.store.get('steve_death')).toMatchObject({ x: 510, y: 77, z: 21 });
    expect(m.said).toHaveLength(2);
    // a point-spot is final: a later add_player (the next time they come into range) changes nothing
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: point(1, 2, 3, 0) });
    expect(m.store.get('steve_death')).toMatchObject({ x: 510, y: 77, z: 21 });
  });

  it('the death point wins over the last position when it comes within the wait, and before the message too', () => {
    const m = make({ roles: { steve: 'member' } });
    m.source.emit('player_list', steveList);
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: [] });
    m.source.emit('locator_bar', at(10.5, 64, 10.5));
    m.source.emit('text', text());
    vi.advanceTimersByTime(200);
    m.source.emit('set_entity_data', { runtime_entity_id: '9', metadata: point(12, 60, 9) });
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: 12, y: 60, z: 9 }, dim: 0, source: 'point' });
    respawn(m);
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    // a second death: the point changes 300 ms before the message
    vi.advanceTimersByTime(30_000);
    m.source.emit('set_entity_data', { runtime_entity_id: '9', metadata: point(40, 61, 41) });
    vi.advanceTimersByTime(300);
    m.source.emit('text', text('death.attack.lava'));
    expect(m.notice.last('Steve')?.spot?.pos).toEqual({ x: 40, y: 61, z: 41 });
    expect(m.said).toHaveLength(1); // the second line waits for the respawn
    respawn(m);
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said).toHaveLength(2);
  });

  it('the line waits until the player is alive again: a /tell to a dead player is refused', () => {
    const m = make({ roles: { steve: 'member' } });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', { waypoints: [{ group_handle: 'g', waypoint: { world_position: { position: { x: 0, y: 32769, z: 0 }, dimension_id: 0 }, actor_unique_id: '-7' }, action: 'add' }] });
    m.source.emit('locator_bar', at(5.5, 64, 5.5));
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.emitted).toHaveLength(1); // the owner's note goes at once
    expect(m.said).toEqual([]);
    m.source.emit('locator_bar', { waypoints: [{ group_handle: 'g', waypoint: { visible: false }, action: 'update' }] });
    expect(m.said).toEqual([]);
    // the locator bar shows the player again: the respawn
    m.source.emit('locator_bar', { waypoints: [{ group_handle: 'g', waypoint: { visible: true }, action: 'update' }] });
    expect(m.said).toEqual([]); // not at once: a player back from another dimension is not in the world yet
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said).toHaveLength(1);
    // no sign for DEATH_TELL_WAIT_MS (still on the death screen): the locator bar shows them, so it waits on for the
    // respawn instead of a /tell the server would refuse (and the chat would resend to everyone)
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.said).toHaveLength(1);
    vi.advanceTimersByTime(DEATH_TELL_WAIT_MS);
    expect(m.said).toHaveLength(1);
    vi.advanceTimersByTime(20 * 60_000);
    expect(m.said).toHaveLength(1);
    m.source.emit('locator_bar', { waypoints: [{ group_handle: 'g', waypoint: { visible: true }, action: 'update' }] });
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said).toHaveLength(2);
    expect(m.said[1]).toMatchObject({ to: 'Steve', alone: false });
    expect(m.said[1]!.text.startsWith('Steve, you died')).toBe(true);
    expect(m.notice.stats).toMatchObject({ heldForRespawn: 2, waitedOn: 1, sentUnseen: 0 });
    // gone before respawning: dropped
    m.source.emit('text', text());
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    vi.advanceTimersByTime(DEATH_TELL_WAIT_MS); // waits on
    m.source.emit('player_list', { records: { records: [{ type: 'remove', uuid: 'u1' }] } });
    vi.advanceTimersByTime(DEATH_TELL_WAIT_MS);
    expect(m.said).toHaveLength(2);
    expect(m.notice.stats.droppedLeft).toBe(1);
  });

  it('no sign of the respawn and no locator bar for them: after DEATH_TELL_WAIT_MS the line is whispered alone', () => {
    const m = make({ roles: { steve: 'member' } });
    m.source.emit('player_list', steveList);
    m.source.emit('text', text('death.attack.generic'));
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1); // the line is made: DEATH_TELL_WAIT_MS from here
    vi.advanceTimersByTime(DEATH_TELL_WAIT_MS - 10);
    expect(m.said).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(m.said).toEqual([{ to: 'Steve', text: 'Steve, you died too far away for me to see where. When you come near me I learn the spot (!wp steve_death)', alone: true }]);
    expect(m.notice.stats).toMatchObject({ sentUnseen: 1, waitedOn: 0 });
  });

  it('a point without its dimension is in the bot\'s; one waypoint per player across the dimensions', () => {
    const m = make({ roles: { steve: 'member' }, selfDim: 1 });
    m.source.emit('player_list', steveList);
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: [] });
    m.store.set('steve_death', { x: 1, y: 2, z: 3 }, { auto: true });
    m.source.emit('text', text());
    m.source.emit('set_entity_data', { runtime_entity_id: '9', metadata: point(12, 60, 9) });
    expect(m.notice.last('Steve')?.waypoint).toBe('nether_steve_death');
    expect(m.store.get('nether_steve_death')).toMatchObject({ x: 12, y: 60, z: 9 });
    expect(m.store.get('steve_death')).toBeUndefined();
  });
});

describe("the world's keepInventory game rule (world/game-rules.ts)", () => {
  // the rule list as BDS 1.26.60 sends it (DR1's raw game_rules_changed after the join, cut to a few rules)
  const list = (keep: boolean) => [
    { name: 'doDayLightCycle', editable: true, type: 'bool', value: false },
    { name: 'keepInventory', editable: true, type: 'bool', value: keep },
    { name: 'playerWaypoints', editable: true, type: 'int', value: 1 },
    { name: 'spawnRadius', editable: true, type: 'int', value: 10 },
  ];

  it('read from start_game at the join and from game_rules_changed; unknown until then; a new session starts over', () => {
    const s = new Source();
    const rules = new GameRules(s);
    expect(rules.bool('keepInventory')).toBeUndefined();
    s.emit('start_game', { gamerules: list(true) });
    expect([rules.bool('keepInventory'), rules.bool('keepinventory'), rules.get('spawnRadius'), rules.bool('spawnRadius')]).toEqual([true, true, 10, undefined]);
    s.emit('game_rules_changed', { rules: [{ name: 'keepInventory', editable: true, type: 'bool', value: false }] }); // an op's /gamerule
    expect(rules.bool('keepInventory')).toBe(false);
    expect(rules.get('playerWaypoints')).toBe(1); // the others stay
    s.emit('start_game', {}); // another session that says nothing: unknown again, not the old world's
    expect(rules.bool('keepInventory')).toBeUndefined();
    s.emit('game_rules_changed', { rules: list(true) }); // BDS sends the whole list once after the join
    expect(keepsInventory(s)).toBeUndefined(); // keepsInventory reads the one store of that source (gameRulesOf), not this one
    expect(gameRulesOf(s)).toBe(gameRulesOf(s));
    s.emit('game_rules_changed', { rules: list(true) });
    expect(keepsInventory(s)).toBe(true);
    rules.dispose();
  });
});

describe('keepInventory on: where and how, and that the things were kept', () => {
  const steveList = { records: { records: [{ type: 'add', uuid: 'u1', entity_unique_id: '-7', username: 'Steve', xbox_user_id: '' }] } };
  const at = (x: number, y: number, z: number) => ({ waypoints: [{ group_handle: 'g', waypoint: { world_position: { position: { x, y: y + 1.62, z }, dimension_id: 0 }, actor_unique_id: '-7' }, action: 'update' }] });
  const spot = (o: Partial<DeathSpot> = {}): DeathSpot => ({ pos: { x: 120, y: 64, z: -30 }, dim: 0, source: 'point', ...o });

  it('each line with the rule on, off and unknown', () => {
    const fell = causeOf('death.fell.accident.generic');
    const lava = causeOf('death.attack.lava');
    const out = causeOf('death.attack.outOfWorld');
    const l = (cause: DeathCause, s: DeathSpot | undefined, kept: boolean | undefined) => deathLine({ name: 'Steve', cause, spot: s, wp: 'steve_death', kept });
    expect(l(fell, spot(), true)).toBe('Steve, you died at 120 64 -30 in the overworld (fell); you kept your things');
    expect(l(lava, spot(), true)).toBe('Steve, you died at 120 64 -30 in the overworld (lava); you kept your things');
    expect(l(fell, spot({ dim: 1 }), true)).toBe('Steve, you died at 120 64 -30 in the Nether (fell); you kept your things');
    expect(l(out, spot({ pos: { x: 120, y: -70, z: -30 } }), true)).toBe('Steve, you fell out of the world near 120 -30 in the overworld; you kept your things');
    expect(l(fell, undefined, true)).toBe('Steve, you died (fell) too far away for me to see where; you kept your things');
    expect(l(fell, spot({ source: 'last', below: true, pos: { x: 3000, y: 150, z: 2000 } }), true)).toBe('Steve, you died in the overworld (fell), on the ground below 3000 150 2000, where I last saw you; you kept your things');
    for (const kept of [false, undefined]) {
      expect(l(fell, spot(), kept)).toBe('Steve, you died at 120 64 -30 in the overworld (fell). Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there');
      expect(l(out, spot(), kept)).toContain('nothing is left to fetch');
      expect(l(fell, undefined, kept)).toContain('When you come near me I learn the spot (!wp steve_death)');
    }
    for (const kept of [true, false, undefined]) {
      const t = l(fell, spot(), kept);
      expect(t.length).toBeLessThanOrEqual(256);
      expect(t).not.toMatch(/metadata|locator|source|packet|point|undefined|keepInventory/i);
    }
    expect(deathFoundLine({ name: 'Steve', spot: spot(), wp: 'steve_death', kept: true })).toBe('Steve, I know where you died now: 120 64 -30 in the overworld. The waypoint steve_death marks it');
    expect(deathFoundLine({ name: 'Steve', spot: spot(), wp: 'steve_death' })).toBe('Steve, I know where you died now: 120 64 -30 in the overworld. !goto steve_death sends me there');
  });

  it('the notice reads the rule at the death: the line says so, the record keeps it, the waypoint is still kept', () => {
    let kept: boolean | undefined = true;
    const m = make({ roles: { steve: 'member' }, kept: () => kept });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', at(500.5, 70, 20.5));
    m.source.emit('text', { type: 'translation', message: 'death.attack.mob', parameters: ['Steve', '%entity.zombie.name'] });
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    m.source.emit('player_location', { entity_unique_id: '-7', type: 'coordinates', position: { x: 0.5, y: 65.62, z: 0.5 } });
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said.map((s) => s.text)).toEqual(['Steve, you died at 500 70 20 in the overworld (killed by a zombie); you kept your things']);
    expect(m.notice.last('Steve')?.kept).toBe(true);
    expect(m.store.get('steve_death')).toMatchObject({ x: 500, y: 70, z: 20, note: 'killed by a zombie' });
    // off, then unknown: today's words
    kept = false;
    m.source.emit('text', { type: 'translation', message: 'death.attack.generic', parameters: ['Steve'] });
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.kept).toBe(false);
    expect(m.notice.last('Steve')?.lines[0]).toContain('Your things lie there');
    kept = undefined;
    m.source.emit('text', { type: 'translation', message: 'death.attack.generic', parameters: ['Steve'] });
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.kept).toBeUndefined();
    expect(m.notice.last('Steve')?.lines[0]).toContain('!goto steve_death sends me there');
  });
});

describe("a fall's spot: where they landed, not the top of the fall", () => {
  const steveList = { records: { records: [{ type: 'add', uuid: 'u1', entity_unique_id: '-7', username: 'Steve', xbox_user_id: '' }] } };
  const at = (x: number, y: number, z: number, dim = 0) => ({ waypoints: [{ group_handle: 'g', waypoint: { world_position: { position: { x, y: y + 1.62, z }, dimension_id: dim }, actor_unique_id: '-7' }, action: 'update' }] });
  const fell = { type: 'translation', message: 'death.fell.accident.generic', parameters: ['Steve'] };
  const generic = { type: 'translation', message: 'death.attack.generic', parameters: ['Steve'] };
  /** A world with grass at y 63 in the columns x 0..3999 (feet 64), water at y 70 at x 77, nothing known elsewhere. */
  const blockAt = (p: Vec3) => {
    if (p.x < 0 || p.x >= 4000) return undefined;
    if (p.x === 77 && p.y === 70) return { name: 'water', solid: false };
    return p.y === 63 ? { name: 'grass_block', solid: true } : p.y < 63 ? { name: 'stone', solid: true } : { name: 'air', solid: false };
  };
  const ground = (feet: Vec3, dim: number) => (dim === 0 ? groundBelow(blockAt, feet) : undefined);

  it('groundBelow: the first solid block or liquid under the feet, plus one; undefined over a column not known', () => {
    expect(groundBelow(blockAt, { x: 3000.5, y: 150, z: 2000.5 })).toBe(64);
    expect(groundBelow(blockAt, { x: 3000.5, y: 64, z: 2000.5 })).toBe(64); // standing on it
    expect(groundBelow(blockAt, { x: 77.5, y: 90, z: 0.5 })).toBe(71); // the water's top
    expect(groundBelow(blockAt, { x: -5, y: 90, z: 0 })).toBeUndefined();
    expect(groundBelow(() => ({ name: 'air', solid: false }), { x: 0, y: 90, z: 0 }, 50)).toBeUndefined(); // none within the depth
  });

  it('over ground the world knows: the spot and the waypoint are the ground under the last position', () => {
    const m = make({ roles: { steve: 'member' }, ground });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', at(3000.5, 150, 2000.5)); // the top: the bar was not updated on the way down
    m.source.emit('text', fell);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: 3000, y: 64, z: 2000 }, dim: 0, source: 'last' });
    expect(m.store.get('steve_death')).toMatchObject({ x: 3000, y: 64, z: 2000 });
    expect(m.notice.stats.ground).toBe(1);
    // any death whose last position is in the air over known ground: the ground (what dropped fell there too)
    m.source.emit('locator_bar', at(100.5, 66, 5.5));
    m.source.emit('text', generic);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot?.pos).toEqual({ x: 100, y: 64, z: 5 });
  });

  it('over ground it does not know: "on the ground below" and a waypoint of x and z; the death point later sets the block', () => {
    const m = make({ roles: { steve: 'member' }, ground });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', at(-3000.5, 150, 2000.5));
    m.source.emit('text', fell);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: -3001, y: 150, z: 2000 }, dim: 0, source: 'last', below: true });
    expect(m.store.get('steve_death')).toMatchObject({ x: -3001, y: null, z: 2000, note: 'fell' }); // !goto walks to that column's ground
    m.source.emit('player_location', { entity_unique_id: '-7', type: 'coordinates', position: { x: 0.5, y: 65.62, z: 0.5 } });
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said.map((s) => s.text)).toEqual(['Steve, you died in the overworld (fell), on the ground below -3001 150 2000, where I last saw you. Your things lie there and vanish 5 minutes after someone comes near. !goto steve_death sends me there']);
    // the respawn near the bot: the game's death point, the exact block
    m.source.emit('add_player', { username: 'Steve', runtime_id: '9', metadata: [{ key: 'player_last_death_position', value: { x: -3001, y: 72, z: 2000 } }, { key: 'player_last_death_dimension', value: 0 }] });
    expect(m.store.get('steve_death')).toMatchObject({ x: -3001, y: 71, z: 2000 });
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: -3001, y: 71, z: 2000 }, dim: 0, source: 'point' });
    expect(m.said).toHaveLength(1); // the line gave the column already
  });

  it('not a fall: below only when the bar saw them moving down; else the last position as it is', () => {
    const m = make({ roles: { steve: 'member' }, ground });
    m.source.emit('player_list', steveList);
    m.source.emit('locator_bar', at(-500.5, 120, 0.5));
    vi.advanceTimersByTime(1000);
    m.source.emit('locator_bar', at(-500.5, 100, 0.5)); // moving down (killed in the air: an arrow, a phantom)
    m.source.emit('text', generic);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot).toMatchObject({ below: true, pos: { x: -501, y: 100, z: 0 } });
    // standing still before a /kill: as it is
    vi.advanceTimersByTime(10_000);
    m.source.emit('locator_bar', at(-600.5, 90, 0.5));
    vi.advanceTimersByTime(5000);
    m.source.emit('locator_bar', at(-600.5, 90.5, 0.5));
    m.source.emit('text', generic);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot).toEqual({ pos: { x: -601, y: 90, z: 0 }, dim: 0, source: 'last' });
    // a fall in the Nether over ground not known: below, but the waypoint keeps the y (x and z alone in the Nether could
    // send a walk onto its roof)
    m.source.emit('locator_bar', at(40.5, 90, 40.5, 1));
    m.source.emit('text', fell);
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(m.notice.last('Steve')?.spot).toMatchObject({ below: true, dim: 1 });
    expect(m.store.get('nether_steve_death')).toMatchObject({ x: 40, y: 90, z: 40 });
  });

  it('the fixture fall far from the bot, the locator bar left at the top: the spot is the ground', () => {
    // the DR1 "fall" case seen from afar: the death point never came, the last update was the top of the /tp
    const c = FX.cases.fall!;
    const victim = victimOf(c);
    const m = make({ self: c.self.name, roles: { [victim.toLowerCase()]: 'member' }, ground: (feet) => groundBelow((p) => (p.y < -60 ? { name: 'grass_block', solid: true } : { name: 'air', solid: false }), feet) });
    for (const p of c.packets) {
      if (p.name === 'set_entity_data' || p.name === 'add_player') continue; // out of entity range
      if (p.name === 'text') m.source.emit('locator_bar', { waypoints: [{ group_handle: '7b40a2fd-abd1-e609-8068-08577b4fa4a8', waypoint: { world_position: { position: { x: 70.5, y: -18.38, z: 40.5 }, dimension_id: 0 } }, action: 'update' }] });
      m.source.emit(p.name, p.params);
    }
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 100);
    const w = m.store.get(deathWaypointName(victim))!;
    expect(within1(w, c.truth.location), `${w.x} ${w.y} ${w.z}`).toBe(true);
  });
});

describe('who gets a line', () => {
  const list = (name: string, xuid = '') => ({ records: { records: [{ type: 'add', uuid: name, entity_unique_id: '-1', username: name, xbox_user_id: xuid }] } });
  const text = (name: string) => ({ type: 'translation', message: 'death.attack.generic', parameters: [name] });

  it('owners (by name or xuid) and members; nobody else, not the bot itself, nothing while deathNotice is off', () => {
    const m = make({ self: 'Bot', roles: { mem: 'member', own: 'owner' } });
    m.source.emit('player_list', list('Xu', '2535400000000001'));
    for (const n of ['Mem', 'Own', 'Xu', 'Guest', 'Bot']) m.source.emit('text', text(n));
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    for (const n of ['Mem', 'Own', 'Xu', 'Guest']) m.source.emit('add_player', { username: n, runtime_id: n, metadata: [] }); // the respawns
    vi.advanceTimersByTime(DEATH_ALIVE_GRACE_MS);
    expect(m.said.map((s) => s.to).sort()).toEqual(['Mem', 'Own', 'Xu']);
    expect(m.notice.stats).toMatchObject({ messages: 5, ignored: 1, told: 3 });
    const off = make({ roles: { mem: 'member' }, enabled: false });
    off.source.emit('text', text('Mem'));
    vi.advanceTimersByTime(DEATH_POINT_WAIT_MS + 1);
    expect(off.said).toEqual([]);
    expect(off.store.get('mem_death')).toBeUndefined();
  });
});

describe('the line for each kind of death', () => {
  const spot = (dim = 0) => ({ pos: { x: -12345678, y: 319, z: 12345678 }, dim, source: 'point' as const });
  const long = 'Abcdefghijklmnop'; // 16, the longest gamertag

  it('the line is a quiet alert of its own topic: it goes before replies (decision 0164)', () => {
    expect(DEATH_TAG).toEqual({ level: 'quiet', topic: 'death', priority: 'alert' });
  });

  it('says how, what is likely lost and what to do now; never longer than a reply may be', () => {
    const cases = [
      ['death.attack.lava', 'lava', 'Lava burns what falls in it'],
      ['death.attack.inFire', 'burned', 'Fire may have burned'],
      ['death.attack.onFire', 'burned', 'Fire may have burned'],
      ['death.attack.cactus', 'cactus', 'The cactus may have destroyed'],
      ['death.attack.drown', 'drowned', 'Your things lie there'],
      ['death.attack.explosion.player', 'blown up by a creeper', 'Your things lie there'],
      ['death.attack.arrow', 'shot by a skeleton', 'Your things lie there'],
      ['death.attack.generic', '', 'Your things lie there'],
    ] as const;
    for (const [key, words, loss] of cases) {
      const cause = causeOf(key, key.includes('explosion') ? 'a creeper' : key.includes('arrow') ? 'a skeleton' : undefined);
      expect(cause.words, key).toBe(words);
      const l = deathLine({ name: long, cause, spot: spot(), wp: deathWaypointName(long) });
      expect(l, key).toContain(loss);
      expect(l.endsWith(`!goto ${deathWaypointName(long)} sends me there`), key).toBe(true);
      expect(l.length, l).toBeLessThanOrEqual(256);
      expect(l).not.toMatch(/metadata|locator|source|packet|point|undefined/i);
    }
    const voidLine = deathLine({ name: long, cause: causeOf('death.attack.outOfWorld'), spot: spot(2), wp: 'x_death' });
    expect(voidLine).toBe(`${long}, you fell out of the world near -12345678 12345678 in the End: the void destroys everything that falls in, so nothing is left to fetch`);
    expect(deathLine({ name: 'Steve', cause: causeOf('death.attack.mob', 'a zombie'), spot: spot(2), wp: 'steve_death' })).toMatch(/in the End \(killed by a zombie\)\. Your things .* the waypoint steve_death marks it$/);
    expect(deathLine({ name: 'Steve', cause: causeOf('death.attack.mob', 'a zombie'), spot: undefined, wp: 'steve_death', prefix: '#' })).toBe('Steve, you died (killed by a zombie) too far away for me to see where. When you come near me I learn the spot (#wp steve_death)');
    expect(deathFoundLine({ name: long, spot: spot(1), wp: deathWaypointName(long) }).length).toBeLessThanOrEqual(256);
  });

  it('the waypoint name: lower case, the store\'s characters, short enough for a dimension prefix', () => {
    expect(deathWaypointName('Steve')).toBe('steve_death');
    expect(deathWaypointName('Cool Guy 42')).toBe('cool_guy_42_death');
    expect(deathWaypointName('-x')).toBe('x_death');
    expect(deathWaypointName('§§')).toBe('player_death');
    expect(`nether_${deathWaypointName('Abcdefghijklmnopqrstuvwxyz')}`.length).toBeLessThanOrEqual(32);
  });
});

describe('the afk task wiring (tasks/registry.ts)', () => {
  /** The afk task on a fake connection, as nether.test.ts builds it. */
  async function afkBot() {
    const { conn, clients } = connSetup();
    const chat = new Chat(conn, { log: silentLogger, maxReplies: 100 });
    let m: Mobility | undefined;
    const COMMON: CommonTaskOptions = { nudgeIntervalS: 240, heartbeat: false, home: undefined, shelter: undefined, walk: true, respawnDelayMs: 2000 };
    const settings = new RuntimeSettings();
    const ctx: TaskContext = {
      name: 'afk',
      conn,
      metrics: new Metrics(),
      chat,
      log: silentLogger,
      version: '1.26.60',
      options: COMMON,
      values: { 'no-config': true, [SETTINGS_VALUE_KEY]: settings },
      taskConfig: {},
      logger: () => silentLogger,
      respawn: () => new RespawnController(conn),
      mobility: () => (m ??= createMobility(conn, { version: '1.26.60' })),
      clock: () => new WorldClock(conn),
    };
    const task = afkTask.create(ctx) as WalkingTask;
    const p = conn.connect(TARGET);
    await flush();
    const client = clients[0]!;
    client.spawn(7n);
    await p;
    const said: string[] = [];
    chat.onSaid((l) => said.push(l.text));
    const command = (text: string) => chat.handle({ type: 'announcement', source: 'Server', message: `[Server] ${text}`, body: text, xuid: '', truth: false });
    return { client, chat, task, said, command, settings };
  }
  const tells = (b: Awaited<ReturnType<typeof afkBot>>) => b.client.sentOf('command_request').map((r) => String(r.command)).filter((c) => c.startsWith('/tell'));

  it("a member's death in the Nether: the waypoint, the line whispered to them, !goto from the overworld says where it is", async () => {
    const b = await afkBot();
    try {
      b.settings.set('members', 'Steve');
      b.client.receive('player_list', { records: { type: 'add', records: [{ type: 'add', uuid: 'u1', entity_unique_id: -9n, username: 'Steve', xbox_user_id: '' }] } });
      b.client.receive('locator_bar', { waypoints: [{ group_handle: 'g1', waypoint: { world_position: { position: { x: 0.5, y: 32769, z: 0.5 }, dimension_id: 0 }, actor_unique_id: -9n }, action: 'add' }] });
      b.client.receive('locator_bar', { waypoints: [{ group_handle: 'g1', waypoint: { world_position: { position: { x: 40.5, y: 71.62, z: -20.5 }, dimension_id: 1 } }, action: 'update' }] });
      b.client.receive('text', { needs_translation: true, category: 'parameters', type: 'translation', message: 'death.attack.lava', parameters: ['Steve'], xuid: '', platform_chat_id: '', has_filtered_message: false });
      await vi.advanceTimersByTimeAsync(DEATH_POINT_WAIT_MS + 100);
      b.client.receive('player_location', { entity_unique_id: -9n, type: 'coordinates', position: { x: 0.5, y: -58.38, z: 0.5 } }); // the respawn
      await vi.advanceTimersByTimeAsync(DEATH_ALIVE_GRACE_MS + 100);
      const line = 'Steve, you died at 40 70 -21 in the Nether (lava). Lava burns what falls in it: only what landed beside it may be left. !nether, then !goto steve_death, sends me there';
      expect(b.said).toContain(line);
      expect(tells(b).some((c) => c === `/tell "Steve" ${line}`)).toBe(true);
      expect(waypointStoreOf(b.task)!.get('nether_steve_death')).toMatchObject({ x: 40, y: 70, z: -21, note: 'lava', auto: true });
      expect(deathNoticeOf(b.task)?.last('Steve')?.spot?.source).toBe('last');
      b.command('!goto steve_death');
      expect(b.said.at(-1)).toBe('waypoint nether_steve_death is in the Nether, not in the overworld (!nether first)');
      // off: nothing said, nothing kept
      b.settings.set('deathNotice', false);
      b.client.receive('text', { type: 'translation', message: 'death.attack.generic', parameters: ['Steve'] });
      await vi.advanceTimersByTimeAsync(DEATH_POINT_WAIT_MS + 100);
      expect(b.said.filter((l) => l.startsWith('Steve, you died'))).toHaveLength(1);
      // a guest's death: nothing
      b.settings.set('deathNotice', true);
      b.client.receive('text', { type: 'translation', message: 'death.attack.generic', parameters: ['Alex'] });
      await vi.advanceTimersByTimeAsync(DEATH_POINT_WAIT_MS + 100);
      expect(b.said.some((l) => l.startsWith('Alex'))).toBe(false);
    } finally {
      b.task.stop();
    }
  });

  it('the line said without a sign of the respawn: the server refuses the /tell (still dead), and the line never reaches the public chat', async () => {
    const b = await afkBot();
    b.chat.start(); // the chat hears command_output: a refused whisper is resent to the chat by its rule
    try {
      b.settings.set('members', 'Steve');
      b.client.receive('player_list', { records: { type: 'add', records: [{ type: 'add', uuid: 'u1', entity_unique_id: -9n, username: 'Steve', xbox_user_id: '' }] } });
      b.client.receive('text', { type: 'translation', message: 'death.attack.generic', parameters: ['Steve'] });
      await vi.advanceTimersByTimeAsync(DEATH_POINT_WAIT_MS + DEATH_TELL_WAIT_MS + 100);
      const tell = b.client.sentOf('command_request').filter((r) => String(r.command).startsWith('/tell "Steve" Steve, you died'));
      expect(tell).toHaveLength(1);
      // the answer of a /tell to a dead player
      b.client.receive('command_output', { origin: { type: 'player', uuid: (tell[0]!.origin as { uuid: string }).uuid, request_id: '', player_entity_id: 0n }, output_type: 'all', success_count: 0, output: [{ success: false, message_id: 'commands.generic.noTargetMatch', parameters: [] }] });
      await vi.advanceTimersByTimeAsync(5000);
      const chat = b.client.sentOf('text').map((t) => String(t.message));
      expect(chat.filter((m) => m.includes('you died'))).toEqual([]);
      expect(chat.filter((m) => m.includes('replies come in the chat'))).toEqual([]); // and no note that whispers failed
      expect(deathNoticeOf(b.task)!.stats.sentUnseen).toBe(1);
    } finally {
      b.chat.stop();
      b.task.stop();
    }
  });

  it('keepInventory from the server: the line says the things were kept; !recover refuses plainly, on or off', async () => {
    const b = await afkBot();
    try {
      b.settings.set('members', 'Steve');
      b.client.receive('game_rules_changed', { rules: [{ name: 'keepInventory', editable: true, type: 'bool', value: true }] });
      b.client.receive('player_list', { records: { type: 'add', records: [{ type: 'add', uuid: 'u1', entity_unique_id: -9n, username: 'Steve', xbox_user_id: '' }] } });
      b.client.receive('locator_bar', { waypoints: [{ group_handle: 'g1', waypoint: { world_position: { position: { x: 300.5, y: 71.62, z: -20.5 }, dimension_id: 0 }, actor_unique_id: -9n }, action: 'add' }] });
      b.client.receive('text', { type: 'translation', message: 'death.attack.mob', parameters: ['Steve', '%entity.zombie.name'] });
      await vi.advanceTimersByTimeAsync(DEATH_POINT_WAIT_MS + 100);
      b.client.receive('player_location', { entity_unique_id: -9n, type: 'coordinates', position: { x: 0.5, y: -58.38, z: 0.5 } });
      await vi.advanceTimersByTimeAsync(DEATH_ALIVE_GRACE_MS + 100);
      expect(b.said).toContain('Steve, you died at 300 70 -21 in the overworld (killed by a zombie); you kept your things');
      expect(waypointStoreOf(b.task)!.get('steve_death')).toMatchObject({ x: 300, y: 70, z: -21 });
      const kept = 'Steve kept their things when they died (the world keeps inventories), so there is nothing to fetch';
      expect(b.settings.get('recover')).toBe(false);
      b.command('!recover Steve');
      expect(b.said.at(-1)).toBe(kept);
      b.settings.set('recover', true);
      b.command('!recover Steve');
      expect(b.said.at(-1)).toBe(kept);
      // the rule as it was at that death counts: turned off since, that death's things were still kept
      b.client.receive('game_rules_changed', { rules: [{ name: 'keepInventory', editable: true, type: 'bool', value: false }] });
      b.command('!recover Steve');
      expect(b.said.at(-1)).toBe(kept);
    } finally {
      b.task.stop();
    }
  });
});
