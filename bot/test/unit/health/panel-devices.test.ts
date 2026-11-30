// The panel's signed-in devices and sign-in codes (decision 0155, health/panel/devices.ts): a code is single use,
// short-lived and bound to the browser that asked for it; wrong codes lock a source and then everyone; a device lasts
// 90 days, keeps only its secret's hash, follows its owner's role and is revoked by name; the file is private.
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../src/chat/roles.ts';
import { addressText, agoText, CODE_MS, DEVICE_MS, DeviceBook, deviceLabel, devicesFileOf, DM_MAX, LOCK_MS, WRONG_ALL_MAX, WRONG_MAX, type Subject } from '../../../src/health/panel/devices.ts';

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function book(o: { file?: string; roles?: Record<string, Role> } = {}) {
  let t = 1_000_000;
  const roles: Record<string, Role> = { steve: 'owner', alex: 'member', ...o.roles };
  const b = new DeviceBook({ file: o.file, now: () => t, roleOf: (s: Subject) => (s.kind === 'player' ? (roles[s.name.toLowerCase()] ?? 'guest') : s.kind === 'discord' ? (roles[`discord:${s.id}`] ?? 'guest') : 'owner') });
  return { b, roles, tick: (ms: number) => (t += ms), now: () => t };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('labels', () => {
  it('the browser and the system from the user agent; the address shown', () => {
    expect(deviceLabel(CHROME_WIN)).toBe('Chrome on Windows');
    expect(deviceLabel(SAFARI_IPHONE)).toBe('Safari on iPhone');
    expect(deviceLabel('curl/8.4')).toBe('curl on an unknown system');
    expect(deviceLabel(undefined)).toBe('a browser on an unknown system');
    expect(addressText('::ffff:127.0.0.1')).toBe('this machine');
    expect(addressText('::ffff:192.168.1.20')).toBe('192.168.1.20');
    expect(agoText(40_000)).toBe('40 s ago');
    expect(agoText(4 * 60_000)).toBe('4 min ago');
  });
});

describe('a sign-in code', () => {
  it('six digits, bound to the browser that asked: only its pending cookie becomes the device, once', () => {
    const { b } = book();
    const s = b.start('192.168.1.20', CHROME_WIN)!;
    expect(s.pending.code).toMatch(/^\d{6}$/);
    expect(s.pending.expiresAt - s.pending.createdAt).toBe(CODE_MS);
    const other = b.start('192.168.1.30', SAFARI_IPHONE)!;
    expect(other.pending.code).not.toBe(s.pending.code);
    const r = b.check(s.pending.code, 'player:steve');
    expect(r).toMatchObject({ ok: true, pending: { label: 'Chrome on Windows', address: '192.168.1.20' } });
    expect(b.claim(s.secret)).toBeUndefined(); // checked is not confirmed
    b.grant(s.pending, { role: 'owner', subject: { kind: 'player', name: 'Steve' }, by: 'in game by Steve' });
    expect(b.check(s.pending.code === '' ? '000000' : s.pending.code, 'player:steve').ok).toBe(false); // used up
    expect(b.claim(other.secret)).toBeUndefined(); // another browser gets nothing
    const c = b.claim(s.secret)!;
    expect(c.device).toMatchObject({ name: 'chrome-windows', role: 'owner', by: 'in game by Steve', label: 'Chrome on Windows' });
    expect(c.device.expiresAt - c.device.createdAt).toBe(DEVICE_MS);
    expect(b.claim(s.secret)).toBeUndefined(); // once
    expect(b.device(c.secret)).toMatchObject({ role: 'owner', device: { name: 'chrome-windows' } });
    expect(JSON.stringify(b.list())).not.toContain(c.secret); // only its hash is kept
  });

  it('works 5 minutes; a page that asks again replaces its own code', () => {
    const { b, tick } = book();
    const s = b.start('', CHROME_WIN)!;
    tick(CODE_MS);
    const late = b.check(s.pending.code, 'player:steve');
    expect(late.ok).toBe(false);
    expect(late.ok ? '' : late.why).toMatch(/not a code a sign-in page shows now/);
    const s2 = b.start('', CHROME_WIN)!;
    const s3 = b.start('', CHROME_WIN, s2.secret)!;
    expect(b.pendingOf(s2.secret)).toBeUndefined();
    expect(b.pendingOf(s3.secret)?.code).toBe(s3.pending.code);
  });

  it('5 wrong codes lock that source for 5 minutes, even for the right code; 15 from everyone lock every code', () => {
    const { b, tick } = book();
    const s = b.start('', CHROME_WIN)!;
    const wrong = s.pending.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < WRONG_MAX; i++) expect(b.check(wrong, 'player:mallory').ok).toBe(false);
    expect(b.check(s.pending.code, 'player:mallory')).toMatchObject({ ok: false, why: 'too many wrong codes: try again in 5 min' });
    expect(b.check(s.pending.code, 'player:steve').ok).toBe(true); // another source is not locked
    tick(LOCK_MS);
    const fresh = b.start('', CHROME_WIN)!; // (the first code ran out meanwhile)
    expect(b.check(fresh.pending.code, 'player:mallory').ok).toBe(true);
    // everyone: WRONG_ALL_MAX from many sources
    const { b: b2 } = book();
    const s2 = b2.start('', CHROME_WIN)!;
    const w2 = s2.pending.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < WRONG_ALL_MAX; i++) b2.check(w2, `player:p${i}`);
    expect(b2.check(s2.pending.code, 'player:steve')).toMatchObject({ ok: false, why: 'too many wrong codes from everyone: try again in 5 min' });
  });
});

describe('a signed-in device', () => {
  it('lasts 90 days; its role now is the lower of its own and its owner\'s (a member taken off the list is signed out)', () => {
    const { b, roles, tick } = book();
    const s = b.start('', SAFARI_IPHONE)!;
    b.check(s.pending.code, 'player:alex');
    b.grant(s.pending, { role: 'member', subject: { kind: 'player', name: 'Alex' }, by: 'in game by Alex' });
    const c = b.claim(s.secret)!;
    expect(b.device(c.secret)?.role).toBe('member');
    roles.alex = 'owner';
    expect(b.device(c.secret)?.role).toBe('member'); // never more than it was given
    roles.alex = 'guest';
    expect(b.device(c.secret)).toBeUndefined();
    roles.alex = 'member';
    tick(DEVICE_MS);
    expect(b.device(c.secret)).toBeUndefined();
    expect(b.list()).toHaveLength(0);
  });

  it('revoked by name or all; names are unique; the revoke listeners hear it', () => {
    const { b } = book();
    const a = b.tokenDevice('', CHROME_WIN);
    const a2 = b.tokenDevice('', CHROME_WIN);
    const p = b.tokenDevice('', SAFARI_IPHONE);
    expect([a.device.name, a2.device.name, p.device.name]).toEqual(['chrome-windows', 'chrome-windows-2', 'safari-iphone']);
    const heard: string[] = [];
    b.onRevoke((n) => heard.push(n));
    expect(b.revoke('Chrome-Windows')).toEqual(['chrome-windows']);
    expect(b.device(a.secret)).toBeUndefined();
    expect(b.device(a2.secret)?.role).toBe('owner');
    expect(b.revoke('nope')).toEqual([]);
    expect(b.revoke('all')).toEqual(['chrome-windows-2', 'safari-iphone']);
    expect(heard).toEqual(['chrome-windows', 'chrome-windows-2', 'safari-iphone']);
    expect(b.device(p.secret)).toBeUndefined();
  });

  it('kept in a file beside settings.json, readable by its owner only, read back by the next start', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devices-'));
    dirs.push(dir);
    const file = devicesFileOf(join(dir, 'settings.json'))!;
    expect(file).toBe(join(dir, 'panel-devices.json'));
    expect(devicesFileOf(undefined)).toBeUndefined();
    const { b } = book({ file });
    const d = b.tokenDevice('192.168.1.20', CHROME_WIN);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(d.secret);
    expect(JSON.parse(text)).toMatchObject({ v: 1, devices: [{ name: 'chrome-windows', role: 'owner', subject: { kind: 'token' } }] });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const { b: again } = book({ file });
    expect(again.device(d.secret)?.device.name).toBe('chrome-windows');
  });
});

describe('a code by Discord', () => {
  it('sent for the page that asked, typed into that page: the Discord user\'s role; wrong codes count; at most 5 sent per 10 min', () => {
    const { b } = book({ roles: { 'discord:99': 'member' } });
    const s = b.start('', CHROME_WIN)!;
    expect(b.finishDm(s.secret, '123456')).toEqual({ ok: false, why: 'no code was sent by Discord for this page yet' });
    expect(b.dmAllowed(s.pending)).toBe(true);
    const code = b.dmCode(s.pending, '99', 'member');
    expect(b.dmAllowed(s.pending)).toBe(false); // one per page while it lasts
    expect(b.finishDm(undefined, code)).toMatchObject({ ok: false });
    expect(b.finishDm(s.secret, code === '000000' ? '000001' : '000000')).toMatchObject({ ok: false, why: 'wrong code (or it is older than 5 minutes)' });
    expect(b.finishDm(s.secret, code)).toEqual({ ok: true });
    const c = b.claim(s.secret)!;
    expect(c.device).toMatchObject({ role: 'member', subject: { kind: 'discord', id: '99' }, by: 'Discord ...99' });
    expect(b.check(code, 'player:steve').ok).toBe(false); // the in-game code of that page is used up too
    const { b: b2 } = book();
    const pages = Array.from({ length: DM_MAX + 1 }, () => b2.start('', CHROME_WIN)!);
    expect(pages.map((p) => b2.dmAllowed(p.pending))).toEqual([...Array.from({ length: DM_MAX }, () => true), false]);
  });

  it('5 wrong codes on one page lock it, even for the right one', () => {
    const { b } = book({ roles: { 'discord:99': 'owner' } });
    const s = b.start('', CHROME_WIN)!;
    b.dmAllowed(s.pending);
    const code = b.dmCode(s.pending, '99', 'owner');
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < WRONG_MAX; i++) b.finishDm(s.secret, wrong);
    expect(b.finishDm(s.secret, code)).toMatchObject({ ok: false, why: 'too many wrong codes: try again in 5 min' });
  });
});
