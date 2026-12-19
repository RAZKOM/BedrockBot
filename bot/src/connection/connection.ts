// Connection layer: wraps bedrock-protocol's createClient
// with a version gate, the spawn handshake, a 20 Hz tick driver, per-tick batched sends,
// reconnect with backoff and a packet recorder. Protocol facts behind it: docs/versions.md.
import bedrock from 'bedrock-protocol';
import type { ClientOptions } from 'bedrock-protocol';
import { backoffDelay, defaultBackoff, type BackoffPolicy } from './backoff.ts';
import type { PacketRecorder } from './recorder.ts';
import { packetNames, type PacketSerializer } from './protocol.ts';
import { ReadErrorCapture, readFailureLine, tapReads, type ReadFailure, type TappableClient } from './readErrors.ts';
import { buildRealmClientOptions, realmLabel, validateRealmTarget, type DeviceCodePrompt } from './realm.ts';
import { checkVersion, pickVersion, type VersionPicked } from './versionGate.ts';
import type {
  AnyPacket,
  BdsTarget,
  CloseInfo,
  CloseKind,
  ConnectionState,
  ConnectTarget,
  InboundPackets,
  OutboundPackets,
  RespawnPacket,
  Transport,
  Vec3,
} from './types.ts';
import { createLogger, type Logger } from '../log.ts';
import type { HandClick } from '../world/types.ts';
import { plural } from '../chat/style.ts';

export const TICK_MS = 50;
/** Eye height above the feet for a standing player. */
export const EYE_HEIGHT = 1.62;

/** The subset of a bedrock-protocol Client the Connection uses (a seam for tests). */
export interface ProtocolClient {
  // Listener args depend on the event (decoded packet, Error, ...), like Node's EventEmitter.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, fn: (...args: any[]) => void): unknown;
  queue(name: string, params: object): void;
  write(name: string, params: object): void;
  disconnect(reason?: string): void;
  close(): void;
  serializer?: PacketSerializer;
  /** Read by bedrock-protocol when it sends request_chunk_radius (500 ms after resource_packs_info). */
  viewDistance?: number;
  /** bedrock-protocol's packet parse entry and batch hooks, wrapped to keep an unreadable packet's bytes. */
  readPacket?: TappableClient['readPacket'];
  handle?: TappableClient['handle'];
  onDecryptedPacket?: TappableClient['onDecryptedPacket'];
  encryptionEnabled?: boolean;
  batchHeader?: number | null;
  features?: TappableClient['features'];
}

export interface ServerInfo {
  transport: Transport;
  protocol: number | undefined;
  version: string | undefined;
  motd: string | undefined;
  levelName: string | undefined;
  /** NetherNet only: the server's network id from LAN discovery (needed to connect). */
  networkId?: bigint;
}

export type ClientFactory = (opts: ClientOptions) => ProtocolClient;
export type PingFn = (target: BdsTarget, timeoutMs: number) => Promise<ServerInfo>;

export interface ReconnectPolicy extends BackoffPolicy {
  enabled: boolean;
  /** Give up after this many consecutive failed attempts. Infinity = never. */
  maxAttempts: number;
}

/** `Connection.link`: what the panel's offline banner needs (docs/panel.md "When the bot is not connected"). */
export interface ConnectionLink {
  state: ConnectionState;
  /** Date.now() of the last state change. */
  since: number;
  /** Date.now() when the scheduled reconnect fires (absent: none scheduled). */
  retryAt?: number;
  /** Reconnect attempts since the last spawn (0 = connected, or the first try). */
  attempt: number;
  /** A Microsoft device-code prompt waiting for the human (Realm sign-in), with Date.now() it came. */
  signIn?: DeviceCodePrompt & { at: number };
}

export interface ConnectionOptions {
  /** Game version to speak, e.g. '1.26.51' (the preferred one when `versions` lists more). Must be supported by bedrock-protocol. */
  version: string;
  /**
   * Game versions a session may speak, each supported by bedrock-protocol (default: `[version]` alone). The one of an
   * attempt is `sessionVersion` (pickVersion in versionGate.ts): a server that advertises a protocol in its ping gets
   * the version of that protocol; one that does not (a Realm) gets the version that last spawned, else `version`,
   * and after a terminal version refusal the next version not refused yet (docs/dev/versions.md "One build, two protocols").
   */
  versions?: readonly string[];
  /**
   * The version that joined this server last time (versionMemory.ts keeps it per server): with no ping protocol to go
   * by (a Realm) it is tried first, as the last spawn is, so a start costs no refused login. Ignored when it is not one
   * of `versions`; when the server refuses it the fallback is as without it.
   */
  lastJoined?: string | undefined;
  /** Told the session version of every spawn (versionMemory.ts saves it for the next start). */
  onJoined?: (version: string) => void;
  /** Offline-mode username. */
  username: string;
  logger?: Logger;
  recorder?: PacketRecorder;
  /**
   * where the bytes of a packet that fails to parse go (readErrors.ts). Default: a capture without a
   * directory (the failure is told and counted, nothing written); the CLI gives it `<logDir>/read-errors`.
   */
  readErrors?: ReadErrorCapture;
  /** true/false or a partial policy; default enabled with 1 s base, x2, 60 s cap, 20 % jitter. */
  reconnect?: boolean | Partial<ReconnectPolicy>;
  /** Close and retry when spawn has not happened within this many ms. Default 30 000. */
  spawnTimeoutMs?: number;
  pingTimeoutMs?: number;
  /** Realm targets: how long sign-in plus the Realms join call may take before the attempt is abandoned. Default 15 min (device codes expire after 15 min). */
  authTimeoutMs?: number;
  /**
   * Chunk radius requested from the server (request_chunk_radius). Default 10. A bds target's
   * `viewDistance` overrides it. Applied to the client object directly, because bedrock-protocol
   * 3.60.1 reads `client.viewDistance` and ignores the createClient option.
   */
  viewDistance?: number;
  /**
   * Realm targets: shows the Microsoft device-code prompt when the token cache in profilesFolder
   * has no valid token (the human signs in; see docs/runbook.md). Default: log.warn(prompt.message).
   */
  onDeviceCode?: (prompt: DeviceCodePrompt) => void;
  /** Test seams. */
  createClient?: ClientFactory;
  ping?: PingFn;
}

export class VersionGateError extends Error {
  override name = 'VersionGateError';
}

/**
 * Server disconnect reasons (DisconnectFailReason names) that a retry cannot fix: the server and the
 * client speak different game versions. The connection stops instead of reconnecting.
 */
export const TERMINAL_KICK_REASONS: ReadonlySet<string> = new Set([
  'outdated_client',
  'outdated_server',
  'version_mismatch',
  'edition_version_mismatch',
  'conn_protocol_version',
]);

/** play_status values that mean the same (BDS answers an older client with `failed_client`). */
export const TERMINAL_PLAY_STATUS: ReadonlySet<string> = new Set([
  'failed_client', // outdated client
  'failed_spawn', // outdated server
  'failed_invalid_tenant',
  'failed_vanilla_edu',
  'failed_edu_vanilla',
  'failed_editor_vanilla_mismatch',
  'failed_vanilla_editor_mismatch',
]);

/** Best known cause of a session's end. */
interface EndReason {
  reason: string;
  kind: CloseKind;
  kick?: { reason: string; message?: string };
  /** Version mismatch reported by the server: do not reconnect. */
  terminal?: boolean;
}

type Handler = (p: AnyPacket) => void;

const defaultCreateClient: ClientFactory = (opts) => bedrock.createClient(opts);

const defaultPing: PingFn = async (target, timeoutMs) => {
  const ad =
    target.transport === 'raknet'
      ? await bedrock.ping({ transport: 'raknet', host: target.host, port: target.port, timeout: timeoutMs })
      : await bedrock.ping({ transport: 'nethernet', host: target.host, timeout: timeoutMs });
  if (ad.transport === 'raknet') {
    return { transport: 'raknet', protocol: Number(ad.protocol), version: ad.version, motd: ad.motd, levelName: ad.levelName };
  }
  const info: ServerInfo = { transport: 'nethernet', protocol: ad.protocol ? Number(ad.protocol) : undefined, version: ad.gameVersion, motd: ad.motd, levelName: ad.levelName };
  if (ad.networkId !== undefined && ad.networkId !== null) info.networkId = BigInt(ad.networkId);
  return info;
};

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Delay before trying the next game version after a terminal version refusal (not a reconnect: no backoff). */
export const VERSION_RETRY_MS = 1_000;

export class Connection {
  /** The configured (preferred) game version. */
  readonly version: string;
  /** Game versions a session may speak, `version` first. */
  readonly versions: readonly string[];
  readonly username: string;
  readonly recorder: PacketRecorder | undefined;
  /** the unreadable packets (bytes, counts). */
  readonly readErrors: ReadErrorCapture;
  private readonly log: Logger;
  private readonly reconnectPolicy: ReconnectPolicy;
  private readonly spawnTimeoutMs: number;
  private readonly pingTimeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly viewDistance: number;
  private readonly makeClient: ClientFactory;
  private readonly pingServer: PingFn;
  private readonly onDeviceCode: (prompt: DeviceCodePrompt) => void;
  private readonly onJoined: ((version: string) => void) | undefined;

  private _state: ConnectionState = 'idle';
  /** Date.now() of the last state change (the panel's offline banner, docs/panel.md). */
  private _stateSince = Date.now();
  /** Date.now() when the scheduled reconnect fires; undefined while none is scheduled. */
  private _retryAt: number | undefined;
  /** The Microsoft device-code prompt of the current attempt (Realm), until it spawns or the session ends. */
  private _signIn: { prompt: DeviceCodePrompt; at: number } | undefined;
  private _gameVersion: string;
  /** The game version the current (or last) attempt speaks; set before its client is created. */
  private _sessionVersion: string;
  /** The session version came from the server's ping protocol (a refusal then ends the connect, no other version is tried). */
  private versionFromPing = false;
  /** The version of the last session that spawned. */
  private spawnedVersion: string | undefined;
  /** Versions the server refused terminally since connect() or the last spawn. */
  private readonly refusedVersions = new Set<string>();
  /** start_game's game_version of the last session. */
  serverVersion: string | undefined;
  private _runtimeId = 0n;
  private _uniqueId: bigint | undefined;
  private _tick = 0n;
  private _spawnPosition: Vec3 | undefined;
  private _serverInfo: ServerInfo | undefined;

  private target: ConnectTarget | undefined;
  private client: ProtocolClient | undefined;
  private session = 0;
  private attempt = 0;
  private userClosed = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private spawnTimer: NodeJS.Timeout | undefined;
  private tickTimer: NodeJS.Timeout | undefined;
  private pending: [string, object][] = [];
  /** Track RF48: what the hand last did this session (lastClick). */
  private lastUse: HandClick | undefined;
  private firstSpawn: { resolve: () => void; reject: (e: Error) => void } | undefined;
  /** Best known reason why each session ended (kick message, error, timeout). */
  private readonly lastReason = new Map<number, EndReason>();
  /** performance.now() of the current session's spawn. */
  private spawnedAt: number | undefined;
  /** Packet names with a dispatcher on the current client. */
  private attachedNames = new Set<string>();
  /** Session whose end has already been handled. */
  private ending = 0;

  private readonly packetHandlers = new Map<string, Set<Handler>>();
  private readonly tickHandlers = new Set<(tick: bigint) => void>();
  private readonly spawnHandlers = new Set<() => void>();
  private readonly closeHandlers = new Set<(info: CloseInfo) => void>();
  private readonly readErrorHandlers = new Set<(f: ReadFailure) => void>();

  constructor(opts: ConnectionOptions) {
    this.version = opts.version;
    this.versions = [...new Set([opts.version, ...(opts.versions ?? [])])];
    this.username = opts.username;
    this._gameVersion = opts.version;
    this._sessionVersion = opts.version;
    this.recorder = opts.recorder;
    this.readErrors = opts.readErrors ?? new ReadErrorCapture();
    this.log = opts.logger ?? createLogger('info', 'connection');
    const r = typeof opts.reconnect === 'object' ? opts.reconnect : { enabled: opts.reconnect ?? true };
    this.reconnectPolicy = { ...defaultBackoff, enabled: true, maxAttempts: Infinity, ...r };
    this.spawnTimeoutMs = opts.spawnTimeoutMs ?? 30_000;
    this.pingTimeoutMs = opts.pingTimeoutMs ?? 3_000;
    this.authTimeoutMs = opts.authTimeoutMs ?? 15 * 60_000;
    this.viewDistance = opts.viewDistance ?? 10;
    this.makeClient = opts.createClient ?? defaultCreateClient;
    this.pingServer = opts.ping ?? defaultPing;
    if (opts.lastJoined !== undefined && this.versions.includes(opts.lastJoined)) this.spawnedVersion = opts.lastJoined;
    this.onJoined = opts.onJoined;
    this.onDeviceCode =
      opts.onDeviceCode ??
      ((p) => {
        this.log.warn(`Microsoft sign-in needed: ${p.message ?? `open ${p.verification_uri ?? 'https://www.microsoft.com/link'} and enter code ${p.user_code ?? '?'}`}`);
      });
  }

  get state(): ConnectionState {
    return this._state;
  }
  /** From ping (server advertisement) once connected; the requested version before that. */
  get gameVersion(): string {
    return this._gameVersion;
  }
  /**
   * The game version (a bedrock-protocol `version`, one of `versions`) the current or last attempt speaks: what its
   * packets are parsed with. Set before the attempt's client exists, so it is final before the session's first packet.
   * The world model reads it per session (`new World(conn, { version: () => conn.sessionVersion })`).
   */
  get sessionVersion(): string {
    return this._sessionVersion;
  }
  get runtimeId(): bigint {
    return this._runtimeId;
  }
  /** start_game's entity_id: the bot's unique id this session, which packets about it by unique id carry (Track OP2). */
  get uniqueId(): bigint | undefined {
    return this._uniqueId;
  }
  /** Current tick of the 20 Hz driver (resets to 0 on every spawn). */
  get tick(): bigint {
    return this._tick;
  }
  /** Eye position from the last `respawn` state 1 packet (the real spawn point). */
  get spawnPosition(): Vec3 | undefined {
    return this._spawnPosition;
  }
  get serverInfo(): ServerInfo | undefined {
    return this._serverInfo;
  }
  /** The link as the panel's offline banner shows it: state and since when, the next retry, the reconnect attempt, a pending sign-in. */
  get link(): ConnectionLink {
    return {
      state: this._state,
      since: this._stateSince,
      ...(this._retryAt !== undefined ? { retryAt: this._retryAt } : {}),
      attempt: this.attempt,
      ...(this._signIn ? { signIn: { ...this._signIn.prompt, at: this._signIn.at } } : {}),
    };
  }

  // ---- public API ---------------------------------------------------------------------------

  /** Resolves on the first spawn. Rejects on a version-gate refusal or when retries are exhausted. */
  connect(target: ConnectTarget): Promise<void> {
    if (target.kind === 'realm') {
      try {
        validateRealmTarget(target);
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
    if (this._state === 'connecting' || this._state === 'spawned') {
      return Promise.reject(new Error(`connect() called while ${this._state}`));
    }
    for (const v of this.versions) {
      const gate = checkVersion(v);
      if (!gate.ok) {
        this.setState('closed');
        return Promise.reject(new VersionGateError(gate.message));
      }
    }
    this.target = target;
    this.userClosed = false;
    this.attempt = 0;
    this.refusedVersions.clear();
    return new Promise<void>((resolve, reject) => {
      this.firstSpawn = { resolve, reject };
      void this.attemptOnce();
    });
  }

  /** Leave the server and stop reconnecting. */
  disconnect(reason = 'client leaving'): void {
    this.userClosed = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this._retryAt = undefined;
    const client = this.client;
    if (client) {
      this.lastReason.set(this.session, { reason: `client: ${reason}`, kind: 'client' });
      try {
        client.disconnect(reason);
      } catch (e) {
        this.log.warn(`disconnect failed: ${errorMessage(e)}`);
        client.close();
      }
      // bedrock-protocol emits 'close' synchronously; make sure we end up closed either way.
      if (this.client === client) this.endSession(this.session, { reason: `client: ${reason}`, kind: 'client' });
    } else if (this._state !== 'closed') {
      this.setState('closed');
      this.firstSpawn?.reject(new Error(`disconnected before spawn: ${reason}`));
      this.firstSpawn = undefined;
      this.emitClose({ reason: 'client', kind: 'client', willReconnect: false });
    }
  }

  /**
   * disconnect() and wait until the disconnect packet has left: bedrock-protocol writes it right
   * away but closes the RakNet socket 40 ms later on a timer, so a process that exits immediately
   * leaves the session open (the next login with the same name then gets `server_id_conflict`).
   */
  async disconnectAndFlush(reason = 'client leaving', flushMs = 250): Promise<void> {
    const hadClient = this.client !== undefined;
    this.disconnect(reason);
    if (hadClient) await new Promise((r) => setTimeout(r, flushMs));
  }

  /** Subscribe to an inbound packet by name. Returns an unsubscribe function. */
  on<K extends keyof InboundPackets>(name: K, fn: (p: InboundPackets[K]) => void): () => void;
  on(name: string, fn: (p: AnyPacket) => void): () => void;
  on(name: string, fn: (p: never) => void): () => void {
    let set = this.packetHandlers.get(name);
    if (!set) {
      set = new Set();
      this.packetHandlers.set(name, set);
    }
    const h = fn as Handler;
    set.add(h);
    if (this.client && !this.attachedNames.has(name)) {
      this.attachName(this.client, name, this.session);
      this.attachedNames.add(name);
    }
    return () => {
      set.delete(h);
    };
  }

  /** Queue an outbound packet. After spawn it is sent with the next tick's batch; before spawn, immediately. */
  queue<K extends keyof OutboundPackets>(name: K, params: OutboundPackets[K]): void;
  queue(name: string, params: AnyPacket): void;
  queue(name: string, params: object): void {
    if (name === 'inventory_transaction') {
      const t = (params as { transaction?: { transaction_type?: unknown; transaction_data?: { action_type?: unknown } } }).transaction;
      const a = t?.transaction_type === 'item_use' ? t.transaction_data?.action_type : undefined;
      if (a === 'click_block') this.lastUse = 'block';
      else if (a === 'click_air') this.lastUse = 'air';
    } else if (name === 'player_auth_input') {
      const b = (params as { block_action?: unknown[] }).block_action;
      if (b && b.length > 0) this.lastUse = 'block'; // a break (the digger's start, predict, stop or abort)
    }
    if (this._state === 'spawned') {
      this.pending.push([name, params]);
    } else if (this.client) {
      this.client.queue(name, params);
    } else {
      this.log.warn(`dropping outbound ${name}: not connected`);
    }
  }

  /**
   * Track RF48: what the hand last did this session: `block` for an item_use `click_block` or an input with block
   * actions (a break), `air` for a `click_air`. BDS drops the first `click_air` after a use on a block with no answer
   * (docs/movement.md "Using an item"): the eater clicks once more first then.
   */
  lastClick(): HandClick | undefined {
    return this.lastUse;
  }

  /** Run `fn` on every tick of the 20 Hz driver while spawned. Returns an unsubscribe function. */
  onTick(fn: (tick: bigint) => void): () => void {
    this.tickHandlers.add(fn);
    return () => {
      this.tickHandlers.delete(fn);
    };
  }

  /** Called after every (re)spawn, once the handshake has been sent. */
  onSpawn(fn: () => void): () => void {
    this.spawnHandlers.add(fn);
    return () => {
      this.spawnHandlers.delete(fn);
    };
  }

  /**
   * called for every packet of the current session that bedrock-protocol could not parse (after the WARN
   * line and the capture). The packet's effect never reached the model: a listener resyncs what it may have changed.
   */
  onReadError(fn: (f: ReadFailure) => void): () => void {
    this.readErrorHandlers.add(fn);
    return () => {
      this.readErrorHandlers.delete(fn);
    };
  }

  /** Called whenever a session ends, with the reason and whether a reconnect is scheduled. */
  onClose(fn: (info: CloseInfo) => void): () => void {
    this.closeHandlers.add(fn);
    return () => {
      this.closeHandlers.delete(fn);
    };
  }

  // ---- session lifecycle ----------------------------------------------------------------------

  private setState(s: ConnectionState): void {
    if (this._state !== s) {
      this.log.debug(`state ${this._state} -> ${s}`);
      this._stateSince = Date.now();
    }
    this._state = s;
  }

  private async attemptOnce(): Promise<void> {
    const target = this.target;
    if (!target || this.userClosed) return;
    const session = ++this.session;
    this._retryAt = undefined;
    this.setState('connecting');
    if (target.kind === 'realm') {
      // No ping on the services path: the version comes from the last spawn or the refusals so far
      const pick = pickVersion(this.versions, { spawned: this.spawnedVersion, refused: this.refusedVersions });
      if (!pick.ok) {
        this.fail(new VersionGateError(pick.message), { reason: pick.message, kind: 'version' });
        return;
      }
      const version = this.useVersion(pick);
      this._gameVersion = version;
      this.recorder?.record('meta', 'connect', { target: realmLabel(target), transport: 'nethernet', signalling: 'services', version, attempt: this.attempt });
      let realmOpts: ClientOptions;
      try {
        realmOpts = buildRealmClientOptions(target, {
          version,
          viewDistance: this.viewDistance,
          conLog: (...args: unknown[]) => {
            this.log.debug(args.map(String).join(' '));
          },
          onMsaCode: (p) => {
            this._signIn = { prompt: p, at: Date.now() };
            this.onDeviceCode(p);
          },
        });
      } catch (e) {
        this.fail(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.log.info(`joining ${realmLabel(target)} as account "${target.accountName}" (token cache ${String(realmOpts.profilesFolder)})`);
      this.startClient(session, realmOpts, target.viewDistance ?? this.viewDistance);
      return;
    }
    this.recorder?.record('meta', 'connect', { host: target.host, port: target.port, transport: target.transport, version: this.version, attempt: this.attempt });

    let info: ServerInfo;
    try {
      info = await this.pingServer(target, this.pingTimeoutMs);
    } catch (e) {
      this.endSession(session, { reason: `ping failed: ${errorMessage(e)}`, kind: 'ping' });
      return;
    }
    if (session !== this.session || this.userClosed) return;
    this._serverInfo = info;
    this.log.info(
      `server ${target.host}:${target.port} (${info.transport}) protocol ${info.protocol ?? '?'} version ${info.version ?? '?'} motd "${info.motd ?? ''}" level "${info.levelName ?? ''}"`,
    );
    const pick = pickVersion(this.versions, { protocol: info.protocol, spawned: this.spawnedVersion, refused: this.refusedVersions });
    if (!pick.ok) {
      this.fail(new VersionGateError(pick.message), { reason: pick.message, kind: 'version' });
      return;
    }
    const version = this.useVersion(pick);
    if (info.version) this._gameVersion = info.version;

    const opts: ClientOptions = {
      host: target.host,
      port: target.port,
      username: this.username,
      offline: true,
      version,
      transport: target.transport,
      raknetBackend: 'raknet-native',
      skipPing: true,
      viewDistance: target.viewDistance ?? this.viewDistance,
      conLog: (...args: unknown[]) => {
        this.log.debug(args.map(String).join(' '));
      },
    };
    if (target.transport === 'nethernet') {
      // LAN signalling: the network id comes from our discovery ping. Without it, let
      // bedrock-protocol run its own discovery (it refuses to connect with no network id).
      opts.nethernet = info.networkId !== undefined ? { signalling: 'lan', networkId: info.networkId } : { signalling: 'lan' };
      if (info.networkId === undefined) opts.skipPing = false;
    }
    this.startClient(session, opts, target.viewDistance ?? this.viewDistance);
  }

  /** Makes `pick` the attempt's session version (before its client exists). */
  private useVersion(pick: VersionPicked): string {
    if (this.versions.length > 1) {
      // info only when it is not the configured version (a 2225 server logs as it did before auto)
      this.log[pick.version === this.version ? 'debug' : 'info'](`speaking ${pick.version} (protocol ${pick.protocol}; ${pick.fromPing ? 'the server advertises it' : pick.version === this.spawnedVersion ? 'the last spawn' : this.refusedVersions.size ? `refused: ${[...this.refusedVersions].join(', ')}` : 'the configured version'})`);
    }
    this._sessionVersion = pick.version;
    this.versionFromPing = pick.fromPing;
    return pick.version;
  }

  private startClient(session: number, opts: ClientOptions, viewDistance: number): void {
    let client: ProtocolClient;
    try {
      client = this.makeClient(opts);
    } catch (e) {
      this.endSession(session, { reason: `createClient failed: ${errorMessage(e)}`, kind: 'error' });
      return;
    }
    // bedrock-protocol 3.60.1 ignores options.viewDistance and requests client.viewDistance || 10.
    client.viewDistance = viewDistance;
    this.client = client;
    this.attach(client, session);
    const timeout = (ms: number, what: string) =>
      setTimeout(() => {
        if (session === this.session && this._state !== 'spawned') {
          const end: EndReason = { reason: `${what} within ${ms} ms`, kind: 'timeout' };
          this.lastReason.set(session, end);
          client.close();
          this.endSession(session, end);
        }
      }, ms);
    if (opts.realms) {
      // Realm: sign-in (possibly a device code the human has to enter) and the Realms API call happen
      // before bedrock-protocol emits connect_allowed; only then does the normal spawn timeout start.
      this.spawnTimer = timeout(this.authTimeoutMs, 'no Realm sign-in/join');
      client.on('connect_allowed', () => {
        if (session !== this.session) return;
        clearTimeout(this.spawnTimer);
        this.spawnTimer = timeout(this.spawnTimeoutMs, 'no spawn');
      });
    } else {
      this.spawnTimer = timeout(this.spawnTimeoutMs, 'no spawn');
    }
  }

  private attach(client: ProtocolClient, session: number): void {
    const rec = this.recorder;
    const current = () => session === this.session;

    // Record outbound packets, including the ones bedrock-protocol sends on its own (login,
    // resource pack responses, latency echoes, set_local_player_as_initialized).
    const origWrite = client.write.bind(client);
    const origQueue = client.queue.bind(client);
    const recordOut = (name: string, params: object) => {
      if (!rec) return;
      let raw: Buffer | undefined;
      if (rec.includeRaw && client.serializer) {
        try {
          raw = client.serializer.createPacketBuffer({ name, params });
        } catch {
          raw = undefined;
        }
      }
      rec.record('out', name, params, this._tick, raw);
    };
    client.write = (name, params) => {
      recordOut(name, params);
      origWrite(name, params);
    };
    client.queue = (name, params) => {
      recordOut(name, params);
      origQueue(name, params);
    };

    // an `error` emitted while readPacket parses is that packet's parse failure (readErrors.ts)
    const tap = tapReads(client);
    client.on('packet', (des: { data: { name: string; params: unknown }; fullBuffer?: Buffer; buffer?: Buffer }) => {
      tap.parsed();
      if (!current()) return;
      rec?.record('in', des.data.name, des.data.params, this._tick, des.fullBuffer ?? des.buffer);
    });

    // Spawn handshake (docs/dev/versions.md "Protocol facts"): without it the server ignores all player input.
    client.on('start_game', (p: InboundPackets['start_game']) => {
      this._runtimeId = BigInt(p.runtime_entity_id);
      this._uniqueId = p.entity_id === undefined ? undefined : BigInt(p.entity_id);
      // the server's own version (a Realm may run a newer patch than the protocol data's), kept in a capture
      if (current() && p.game_version) {
        if (p.game_version !== this.serverVersion) this.log.info(`server game version ${p.game_version}`);
        this.serverVersion = p.game_version;
      }
    });
    client.on('respawn', (p: RespawnPacket) => {
      if (p.state !== 1) return;
      this._spawnPosition = { ...p.position };
      client.queue('respawn', { position: p.position, state: 2, runtime_entity_id: this._runtimeId });
    });
    client.on('play_status', (p: InboundPackets['play_status']) => {
      if (p.status === 'player_spawn') {
        client.queue('serverbound_loading_screen', { type: 1 });
        client.queue('serverbound_loading_screen', { type: 2 });
      } else if (p.status !== 'login_success') {
        this.lastReason.set(session, { reason: `play_status ${p.status}`, kind: 'kick', terminal: TERMINAL_PLAY_STATUS.has(p.status) });
      }
    });
    client.on('spawn', () => {
      if (current()) this.onSpawned();
    });

    // Disconnect reasons.
    client.on('kick', (p: InboundPackets['disconnect']) => {
      const reason = `kicked: ${p.reason}${p.message ? ` "${p.message}"` : ''}`;
      const prev = this.lastReason.get(session);
      const kick = p.message ? { reason: String(p.reason), message: p.message } : { reason: String(p.reason) };
      const terminal = TERMINAL_KICK_REASONS.has(String(p.reason)) || prev?.terminal === true;
      this.lastReason.set(session, { reason, kind: 'kick', kick, terminal });
      // a version refusal is told once by endSession (the next version tried, or the connect ends)
      this.log[terminal ? 'debug' : 'warn'](reason);
    });
    client.on('error', (e: Error) => {
      const packet = tap.reading;
      if (packet) {
        // not the session's end reason (bedrock-protocol drops the packet and reads on); before, the first
        // read error was taken as the reason of a close that came minutes later for another cause
        tap.parsed();
        if (current()) this.onReadFailure(packet, e, session, tap.batch());
        return;
      }
      const reason = `error: ${errorMessage(e)}`;
      if (!this.lastReason.has(session)) this.lastReason.set(session, { reason, kind: 'error' });
      this.log.warn(reason);
    });
    client.on('close', () => {
      this.endSession(session, this.lastReason.get(session) ?? { reason: 'connection closed', kind: 'closed' });
    });

    // User packet handlers.
    for (const name of this.packetHandlers.keys()) this.attachName(client, name, session);
    this.attachedNames = new Set(this.packetHandlers.keys());
  }

  /** one packet could not be parsed: keep its bytes, say so in one WARN line, tell the listeners. */
  private onReadFailure(packet: Buffer, e: unknown, session: number, batch: Buffer | undefined): void {
    const t = this.target;
    const transport = t === undefined ? undefined : t.kind === 'realm' ? 'nethernet' : t.transport;
    let f: ReadFailure;
    try {
      f = this.readErrors.capture(packet, e, { gameVersion: this._gameVersion, ...(this.serverVersion ? { serverVersion: this.serverVersion } : {}), ...(transport ? { transport } : {}), session, tick: this._tick, ...(batch ? { batch } : {}) }, packetNames(this._sessionVersion));
    } catch (err) {
      this.log.warn(`unreadable packet (${plural(packet.length, 'byte')}): ${errorMessage(e)}; the capture failed: ${errorMessage(err)}`);
      return;
    }
    this.log.warn(readFailureLine(f));
    this.recorder?.record('meta', 'read_error', { id: f.id, name: f.name, length: f.length, error: f.error, file: f.file }, this._tick);
    for (const fn of [...this.readErrorHandlers]) {
      try {
        fn(f);
      } catch (err) {
        this.log.error(`read error handler threw: ${errorMessage(err)}`);
      }
    }
  }

  private attachName(client: ProtocolClient, name: string, session: number): void {
    client.on(name, (p: AnyPacket) => {
      if (session !== this.session) return;
      const set = this.packetHandlers.get(name);
      if (!set) return;
      for (const fn of [...set]) {
        try {
          fn(p);
        } catch (e) {
          this.log.error(`handler for ${name} threw: ${errorMessage(e)}`);
        }
      }
    });
  }

  private onSpawned(): void {
    clearTimeout(this.spawnTimer);
    this.attempt = 0;
    this._signIn = undefined;
    this.spawnedVersion = this._sessionVersion;
    this.refusedVersions.clear();
    this.setState('spawned');
    this.spawnedAt = performance.now();
    this.log.info(`spawned as ${this.username} (runtime id ${this._runtimeId})${this._sessionVersion !== this.version ? ` speaking ${this._sessionVersion}` : ''}`);
    try {
      this.onJoined?.(this._sessionVersion);
    } catch (e) {
      this.log.warn(`keeping the joined version failed: ${errorMessage(e)}`);
    }
    this.startTicker();
    this.firstSpawn?.resolve();
    this.firstSpawn = undefined;
    for (const fn of [...this.spawnHandlers]) {
      try {
        fn();
      } catch (e) {
        this.log.error(`spawn handler threw: ${errorMessage(e)}`);
      }
    }
  }

  /** Session `session` is over (closed, kicked, failed to ping or to spawn). Idempotent. */
  private endSession(session: number, end: EndReason): void {
    if (session !== this.session || this._state === 'closed' || this.ending === session) return;
    this.ending = session;
    const { reason } = end;
    clearTimeout(this.spawnTimer);
    this.stopTicker();
    this.pending = [];
    this.lastUse = undefined;
    this.client = undefined;
    this.lastReason.delete(session);
    this._signIn = undefined;
    this.recorder?.record('meta', 'close', { reason, kind: end.kind }, this._tick);

    const policy = this.reconnectPolicy;
    if (this.userClosed) {
      this.setState('closed');
      this.log.info(`disconnected (${reason})`);
      this.firstSpawn?.reject(new Error(`disconnected before spawn: ${reason}`));
      this.firstSpawn = undefined;
      this.emitClose(this.closeInfo(end, false));
      return;
    }
    if (end.terminal) {
      // The server says our game version is wrong: retrying it cannot help (docs/runbook.md "Version gate"). With no
      // ping protocol to go by (a Realm), the next configured version not refused yet is tried once.
      const refused = this._sessionVersion;
      this.refusedVersions.add(refused);
      const next = this.versionFromPing ? undefined : this.versions.find((v) => !this.refusedVersions.has(v));
      if (next === undefined) {
        this.fail(new VersionGateError(`server refused game version ${refused}: ${reason}`), end);
        return;
      }
      this._retryAt = Date.now() + VERSION_RETRY_MS;
      this.setState('connecting');
      // the bot answers it by itself: one info line, and no incident (CloseInfo.versionRetry: no away note, no kick line)
      this.log.info(`server refused game version ${refused} (${reason}); trying ${next} in ${VERSION_RETRY_MS} ms`);
      this.recorder?.record('meta', 'version_refused', { version: refused, next, reason }, this._tick);
      this.emitClose({ ...this.closeInfo(end, true, VERSION_RETRY_MS), versionRetry: next });
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = undefined;
        void this.attemptOnce();
      }, VERSION_RETRY_MS);
      return;
    }
    if (!policy.enabled || this.attempt >= policy.maxAttempts) {
      this.fail(new Error(`connection lost: ${reason}`), end);
      return;
    }
    const delay = backoffDelay(this.attempt, policy);
    this.attempt++;
    this._retryAt = Date.now() + delay;
    this.setState('connecting');
    this.log.warn(`connection lost (${reason}); reconnect attempt ${this.attempt} in ${delay} ms`);
    this.emitClose(this.closeInfo(end, true, delay));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.attemptOnce();
    }, delay);
  }

  /** Terminal failure: no reconnect. */
  private fail(err: Error, end: EndReason = { reason: err.message, kind: 'error' }): void {
    clearTimeout(this.spawnTimer);
    clearTimeout(this.reconnectTimer);
    this._retryAt = undefined;
    this.stopTicker();
    const client = this.client;
    this.client = undefined;
    this.ending = this.session;
    client?.close();
    this.setState('closed');
    this.log.error(err.message);
    this.firstSpawn?.reject(err);
    this.firstSpawn = undefined;
    this.emitClose(this.closeInfo(end, false));
  }

  private closeInfo(end: EndReason, willReconnect: boolean, retryInMs?: number): CloseInfo {
    const spawnedMs = this.spawnedAt === undefined ? 0 : Math.round(performance.now() - this.spawnedAt);
    this.spawnedAt = undefined;
    const info: CloseInfo = { reason: end.reason, kind: end.kind, willReconnect, spawnedMs };
    if (end.kick) info.kick = end.kick;
    if (end.terminal || end.kind === 'version') info.versionMismatch = true;
    if (retryInMs !== undefined) info.retryInMs = retryInMs;
    return info;
  }

  private emitClose(info: CloseInfo): void {
    for (const fn of [...this.closeHandlers]) {
      try {
        fn(info);
      } catch (e) {
        this.log.error(`close handler threw: ${errorMessage(e)}`);
      }
    }
  }

  // ---- 20 Hz driver -------------------------------------------------------------------------

  private startTicker(): void {
    this.stopTicker();
    this._tick = 0n;
    let next = performance.now() + TICK_MS;
    const step = () => {
      if (this._state !== 'spawned') return;
      this._tick++;
      for (const fn of [...this.tickHandlers]) {
        try {
          fn(this._tick);
        } catch (e) {
          this.log.error(`tick handler threw: ${errorMessage(e)}`);
        }
      }
      this.flush();
      next += TICK_MS;
      const now = performance.now();
      // Fell far behind (event loop stall): skip the missed ticks instead of bursting.
      if (now - next > 5 * TICK_MS) next = now + TICK_MS;
      this.tickTimer = setTimeout(step, Math.max(0, next - now));
    };
    this.tickTimer = setTimeout(step, TICK_MS);
  }

  private stopTicker(): void {
    clearTimeout(this.tickTimer);
    this.tickTimer = undefined;
  }

  private flush(): void {
    const client = this.client;
    if (!client || this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    for (const [name, params] of batch) client.queue(name, params);
  }
}
