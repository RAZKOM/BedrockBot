// The panel's signed-in devices and sign-in codes (decision 0155, docs/panel.md "Sign-in"). Pure state and rules, no
// HTTP (panel/auth.ts serves them):
//
//   const book = new DeviceBook({ file, roleOf });          // the devices file beside settings.json (memory only without)
//   const p = book.start(address, userAgent);               // a sign-in page asks: a pending device and its code
//   book.check(code, 'player:steve')                        // `!panel login <code>`: the pending device, or why not
//   book.grant(p.pending, { role, subject, by })            // confirmed: the code is used up
//   book.claim(pendingSecret)                               // the page's next /api/me: the device and its cookie secret
//   book.device(secret)                                     // every request: the device and its role now
//
// Rules (each has its test, test/unit/health/panel-devices.test.ts):
// - A code is 6 digits, single use, CODE_MS long, and bound to the pending device that asked for it: only the browser
//   holding that pending cookie becomes the device.
// - Wrong codes: WRONG_MAX from one source (a player, a pending device, an approving device) in WRONG_WINDOW_MS lock that
//   source for LOCK_MS; WRONG_ALL_MAX from all sources lock every code for LOCK_MS. A locked check fails even with the
//   right code.
// - A device lasts DEVICE_MS from its sign-in (not extended by use). Its cookie holds a random secret; the file keeps
//   only the secret's sha256, never a role in the cookie. Its role now is the lower of the role it was given and the
//   role of whoever it belongs to (a player taken off `members` takes their devices with them); a device whose role
//   falls to guest is signed out.
// - The file is written readable by its owner only (mode 0600 on macOS and Linux, as the token cache's folder is 0700).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { dirname, join } from 'node:path';
import { isRole, lowerRole, type Role } from '../../chat/roles.ts';
import { silentLogger, type Logger } from '../../log.ts';

/** The signed-in device's cookie (its random secret). */
export const DEVICE_COOKIE = 'bbdev';
/** The pending device's cookie (the browser that asked for a code). */
export const PENDING_COOKIE = 'bbpend';
/** How long a device stays signed in. */
export const DEVICE_MS = 90 * 86_400_000;
/** How long a code works. */
export const CODE_MS = 5 * 60_000;
/** How long `!panel login yes` may follow the preview. */
export const CONFIRM_MS = 2 * 60_000;
/** Wrong codes from one source before it is locked ... */
export const WRONG_MAX = 5;
/** ... and from all sources before every code is locked ... */
export const WRONG_ALL_MAX = 15;
/** ... counted over this window ... */
export const WRONG_WINDOW_MS = 10 * 60_000;
/** ... locked this long. */
export const LOCK_MS = 5 * 60_000;
/** Sign-ins waiting at once (a page that asks again replaces its own). */
export const PENDING_MAX = 20;
/** Signed-in devices at most (the oldest goes). */
export const DEVICES_MAX = 50;
/** Codes sent by Discord in all per WRONG_WINDOW_MS. */
export const DM_MAX = 5;
/** lastSeen is written to the file at most this often. */
const SEEN_SAVE_MS = 10 * 60_000;

/** Whose a device is: the player, the Discord user or the config token that signed it in (an approval: the approver's). */
export type Subject = { kind: 'player'; name: string } | { kind: 'discord'; id: string } | { kind: 'token' };

export interface DeviceRecord {
  /** One word for `!panel revoke <name>`: `chrome-windows`, `safari-iphone-2`. */
  name: string;
  /** The role it was given (at most the signer's). */
  role: Role;
  subject: Subject;
  /** How it signed in: `in game by Steve`, `Discord ...1234`, `approved by chrome-windows`, `the config token`. */
  by: string;
  /** sha256 (hex) of the cookie's secret. */
  hash: string;
  /** `Chrome on Windows`. */
  label: string;
  address: string;
  createdAt: number;
  expiresAt: number;
  lastSeen: number;
}

/** A device as a request sees it: its record and its role now. */
export interface SignedIn {
  device: DeviceRecord;
  role: Role;
}

export interface PendingDevice {
  hash: string;
  code: string;
  createdAt: number;
  expiresAt: number;
  address: string;
  label: string;
  /** Set once someone confirmed it: the next /api/me makes the device. */
  grant?: { role: Role; subject: Subject; by: string };
  /** A code sent by Discord for it (`/api/login/discord`). */
  dm?: { code: string; user: string; role: Role; expiresAt: number };
}

export interface DeviceBookOptions {
  /** The devices file; undefined: memory only. */
  file?: string | undefined;
  /** The role of a subject now (a player's from owners and members, a Discord user's from discordUsers). */
  roleOf: (s: Subject) => Role;
  now?: () => number;
  log?: Logger;
  /** The platform for the file mode (tests). */
  platform?: NodeJS.Platform;
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const secret = (): string => randomBytes(32).toString('base64url');
/** A six-digit code (the panel's sign-in codes, and the Discord link codes of health/notify/discord-people.ts). */
export const code6 = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0');

/** `Mozilla/5.0 (Windows NT 10.0; ...) Chrome/...` -> `Chrome on Windows`. */
export function deviceLabel(ua: string | undefined): string {
  const u = ua ?? '';
  const browser = /Edg(e|A|iOS)?\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /Firefox\/|FxiOS/.test(u) ? 'Firefox' : /Chrome\/|CriOS/.test(u) ? 'Chrome' : u.includes('Safari/') ? 'Safari' : /^curl\//i.test(u) ? 'curl' : /node|undici/i.test(u) ? 'a script' : 'a browser';
  const os = u.includes('iPhone') ? 'iPhone' : u.includes('iPad') ? 'iPad' : u.includes('Android') ? 'Android' : u.includes('Windows') ? 'Windows' : u.includes('CrOS') ? 'ChromeOS' : /Mac OS X|Macintosh/.test(u) ? 'Mac' : u.includes('Linux') ? 'Linux' : 'an unknown system';
  return `${browser} on ${os}`;
}

/** `Chrome on Windows` -> `chrome-windows`. */
export function labelSlug(label: string): string {
  const s = label
    .toLowerCase()
    .replace(/\b(on|an?|the)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'device';
}

/** `12 s ago`, `3 min ago`. */
export function agoText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
}

/** `this machine` for the loopback, else the address (an IPv4 in IPv6 form without its prefix). */
export function addressText(a: string | undefined): string {
  if (!a) return 'an unknown address';
  const v = a.replace(/^::ffff:/, '');
  return v === '127.0.0.1' || v === '::1' ? 'this machine' : v;
}

/** Wrong-code counts per source and in all, with their locks. */
export class Tries {
  private readonly wrong = new Map<string, number[]>();
  private all: number[] = [];
  private readonly locks = new Map<string, number>();
  private allLock = 0;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Why `source` may not try a code now, or undefined. */
  locked(source: string): string | undefined {
    const t = this.now();
    if (t < this.allLock) return `too many wrong codes from everyone: try again in ${Math.ceil((this.allLock - t) / 60_000)} min`;
    const l = this.locks.get(source);
    if (l !== undefined && t < l) return `too many wrong codes: try again in ${Math.ceil((l - t) / 60_000)} min`;
    return undefined;
  }

  /** Count a wrong code from `source` (it may lock the source, or everyone). */
  fail(source: string): void {
    const t = this.now();
    const keep = (a: number[]): number[] => a.filter((x) => t - x < WRONG_WINDOW_MS);
    const mine = [...keep(this.wrong.get(source) ?? []), t];
    this.wrong.set(source, mine);
    this.all = [...keep(this.all), t];
    if (mine.length >= WRONG_MAX) {
      this.locks.set(source, t + LOCK_MS);
      this.wrong.delete(source);
    }
    if (this.all.length >= WRONG_ALL_MAX) {
      this.allLock = t + LOCK_MS;
      this.all = [];
    }
    if (this.wrong.size > 1000) this.wrong.clear();
  }
}

export class DeviceBook {
  private devices: DeviceRecord[] = [];
  private readonly pending = new Map<string, PendingDevice>();
  readonly tries: Tries;
  private dms: number[] = [];
  private lastSeenSave = 0;
  private readonly o: DeviceBookOptions;
  private readonly log: Logger;
  private readonly listeners = new Set<(name: string) => void>();

  constructor(o: DeviceBookOptions) {
    this.o = o;
    this.log = o.log ?? silentLogger;
    this.tries = new Tries(() => this.now());
    this.load();
  }

  get file(): string | undefined {
    return this.o.file;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  // ---- the file ------------------------------------------------------------------------------------------------------

  private load(): void {
    const f = this.o.file;
    if (!f || !existsSync(f)) return;
    try {
      const d = JSON.parse(readFileSync(f, 'utf8')) as { v?: number; devices?: unknown };
      const list = Array.isArray(d.devices) ? (d.devices as DeviceRecord[]) : [];
      this.devices = list.filter((r) => r && typeof r.name === 'string' && typeof r.hash === 'string' && isRole(r.role) && typeof r.expiresAt === 'number' && r.subject && typeof r.subject === 'object');
    } catch (e) {
      this.log.warn(`panel: ${f} could not be read (${e instanceof Error ? e.message : String(e)}): no device is signed in`);
    }
  }

  private save(): void {
    const f = this.o.file;
    if (!f) return;
    try {
      mkdirSync(dirname(f), { recursive: true });
      const tmp = `${f}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ v: 1, devices: this.devices }, null, 1)}\n`, { mode: 0o600 });
      // the umask could have taken bits off, an older file could differ: set it exactly (Windows: the folder's ACL)
      if ((this.o.platform ?? process.platform) !== 'win32') chmodSync(tmp, 0o600);
      renameSync(tmp, f);
    } catch (e) {
      this.log.warn(`panel: the devices file could not be written (${e instanceof Error ? e.message : String(e)}); devices stay signed in until the bot restarts`);
    }
  }

  // ---- devices -------------------------------------------------------------------------------------------------------

  /** Called with a device's name when it is revoked (its open streams end). */
  onRevoke(fn: (name: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The role a device has now: the lower of its own and its subject's. */
  roleNow(r: DeviceRecord): Role {
    let s: Role = 'guest';
    try {
      s = this.o.roleOf(r.subject);
    } catch {
      // a subject whose role cannot be read has none
    }
    return lowerRole(r.role, s);
  }

  /** The signed-in device of a cookie secret, or undefined (unknown, expired, or its role fell to guest). */
  device(cookieSecret: string | undefined): SignedIn | undefined {
    if (!cookieSecret) return undefined;
    const h = sha(cookieSecret);
    const r = this.devices.find((d) => d.hash === h);
    if (!r) return undefined;
    const t = this.now();
    if (t >= r.expiresAt) {
      this.devices = this.devices.filter((d) => d !== r);
      this.log.info(`panel: device ${r.name} expired (signed in ${new Date(r.createdAt).toISOString()})`);
      this.save();
      return undefined;
    }
    const role = this.roleNow(r);
    if (role === 'guest') return undefined;
    r.lastSeen = t;
    if (t - this.lastSeenSave > SEEN_SAVE_MS) {
      this.lastSeenSave = t;
      this.save();
    }
    return { device: r, role };
  }

  /** Every device signed in (expired ones dropped), newest last. */
  list(): readonly DeviceRecord[] {
    const t = this.now();
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => t < d.expiresAt);
    if (this.devices.length !== before) this.save();
    return this.devices;
  }

  /** Sign a device out by name (`all`: every one); the names revoked. */
  revoke(name: string): string[] {
    const n = name.trim().toLowerCase();
    const gone = this.devices.filter((d) => n === 'all' || d.name === n);
    if (gone.length === 0) return [];
    this.devices = this.devices.filter((d) => !gone.includes(d));
    this.save();
    for (const g of gone) {
      this.log.info(`panel: device ${g.name} signed out`);
      for (const fn of [...this.listeners]) {
        try {
          fn(g.name);
        } catch {
          // a listener never stops a revoke
        }
      }
    }
    return gone.map((g) => g.name);
  }

  private uniqueName(label: string): string {
    const base = labelSlug(label);
    const taken = new Set(this.devices.map((d) => d.name));
    if (!taken.has(base) && base !== 'all') return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  /** A new device; returns its cookie secret. */
  private add(label: string, address: string, grant: { role: Role; subject: Subject; by: string }): { secret: string; device: DeviceRecord } {
    const s = secret();
    const t = this.now();
    const device: DeviceRecord = { name: this.uniqueName(label), role: grant.role, subject: grant.subject, by: grant.by, hash: sha(s), label, address, createdAt: t, expiresAt: t + DEVICE_MS, lastSeen: t };
    this.devices.push(device);
    while (this.devices.length > DEVICES_MAX) this.devices.shift();
    this.save();
    this.log.info(`panel: device ${device.name} (${label}, ${addressText(address)}) signed in as ${grant.role}, ${grant.by}`);
    return { secret: s, device };
  }

  /** The config token signed a browser in (the old `?token=` link): an owner's device. */
  tokenDevice(address: string, ua: string | undefined): { secret: string; device: DeviceRecord } {
    return this.add(deviceLabel(ua), address, { role: 'owner', subject: { kind: 'token' }, by: 'the config token' });
  }

  // ---- sign-ins waiting ------------------------------------------------------------------------------------------------

  private sweep(): void {
    const t = this.now();
    for (const [h, p] of this.pending) if (t >= p.expiresAt) this.pending.delete(h);
  }

  /**
   * A sign-in page asks for a code: a pending device (its cookie secret) and its code. `old`: the page's earlier pending
   * secret (replaced). Undefined when PENDING_MAX wait already.
   */
  start(address: string, ua: string | undefined, old?: string): { secret: string; pending: PendingDevice } | undefined {
    this.sweep();
    if (old) this.pending.delete(sha(old));
    if (this.pending.size >= PENDING_MAX) return undefined;
    const s = secret();
    const t = this.now();
    let code = code6();
    const used = new Set([...this.pending.values()].map((p) => p.code));
    while (used.has(code)) code = code6();
    const p: PendingDevice = { hash: sha(s), code, createdAt: t, expiresAt: t + CODE_MS, address, label: deviceLabel(ua) };
    this.pending.set(p.hash, p);
    return { secret: s, pending: p };
  }

  /** It still waits for a confirmation: not replaced, expired or confirmed already. */
  waiting(p: PendingDevice): boolean {
    this.sweep();
    return this.pending.get(p.hash) === p && !p.grant && p.code !== '';
  }

  /** The pending device of a pending cookie secret (undefined: none, or it expired). */
  pendingOf(cookieSecret: string | undefined): PendingDevice | undefined {
    if (!cookieSecret) return undefined;
    this.sweep();
    return this.pending.get(sha(cookieSecret));
  }

  /**
   * A code typed by `source` (`player:steve`, `device:chrome-windows`): the pending device it belongs to, or why not.
   * A wrong code counts against the source and everyone; a locked source is refused even with the right code.
   */
  check(code: string, source: string): { ok: true; pending: PendingDevice } | { ok: false; why: string } {
    const locked = this.tries.locked(source);
    if (locked) return { ok: false, why: locked };
    this.sweep();
    const c = code.trim();
    const p = /^\d{6}$/.test(c) ? [...this.pending.values()].find((x) => x.code === c && !x.grant) : undefined;
    if (!p) {
      this.tries.fail(source);
      return { ok: false, why: 'that is not a code a sign-in page shows now (a code works 5 minutes, once): open the page again for a new one' };
    }
    return { ok: true, pending: p };
  }

  /** Confirm a pending device: its code is used up; the page's next /api/me turns it into a device. */
  grant(p: PendingDevice, g: { role: Role; subject: Subject; by: string }): void {
    p.grant = g;
    p.code = ''; // single use: no check finds it again
    p.dm = undefined;
    p.expiresAt = Math.max(p.expiresAt, this.now() + 60_000); // the page has a minute to pick it up
  }

  /** The page's pending cookie, once granted: the new device and its cookie secret (the pending one is gone). */
  claim(pendingSecret: string | undefined): { secret: string; device: DeviceRecord } | undefined {
    const p = this.pendingOf(pendingSecret);
    if (!p?.grant) return undefined;
    this.pending.delete(p.hash);
    return this.add(p.label, p.address, p.grant);
  }

  /** Discord: may a code go out now (DM_MAX in all per window, one per pending device)? Counts it when it may. */
  dmAllowed(p: PendingDevice): boolean {
    const t = this.now();
    this.dms = this.dms.filter((x) => t - x < WRONG_WINDOW_MS);
    if (this.dms.length >= DM_MAX || (p.dm && t < p.dm.expiresAt)) return false;
    this.dms.push(t);
    return true;
  }

  /** Discord: a new code for a pending device, sent to `user` (who has `role`). */
  dmCode(p: PendingDevice, user: string, role: Role): string {
    const code = code6();
    p.dm = { code, user, role, expiresAt: Math.min(p.expiresAt, this.now() + CODE_MS) };
    return code;
  }

  /** Discord: the code typed on the page that asked for it; a right one grants the Discord user's role. */
  finishDm(pendingSecret: string | undefined, code: string): { ok: true } | { ok: false; why: string } {
    const p = this.pendingOf(pendingSecret);
    if (!p) return { ok: false, why: 'this page has no sign-in waiting (it lasts 5 minutes): start again' };
    const source = `pending:${p.hash.slice(0, 16)}`;
    const locked = this.tries.locked(source);
    if (locked) return { ok: false, why: locked };
    const dm = p.dm;
    if (!dm || this.now() >= dm.expiresAt || !/^\d{6}$/.test(code.trim()) || code.trim() !== dm.code) {
      this.tries.fail(source);
      return { ok: false, why: dm ? 'wrong code (or it is older than 5 minutes)' : 'no code was sent by Discord for this page yet' };
    }
    this.grant(p, { role: dm.role, subject: { kind: 'discord', id: dm.user }, by: `Discord ...${dm.user.slice(-4)}` });
    return { ok: true };
  }
}

/** The devices file beside settings.json (undefined: memory only). */
export function devicesFileOf(settingsFile: string | undefined): string | undefined {
  return settingsFile ? join(dirname(settingsFile), 'panel-devices.json') : undefined;
}
