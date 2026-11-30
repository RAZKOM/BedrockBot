// `pnpm bot:check`, the first-run check (bot/src/doctor). The Node-only half (Node, pnpm, the dependencies,
// the patches), the config half on temporary folders (config, settings, owners, walking, the server ping, the Realm
// cache, the panel, the secret files), the report, and the CLI end to end with --no-config.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { EXAMPLE_CONFIG } from '../../src/config/init.ts';
import { basicChecks, checkDependencies, checkNode, checkPatches, checkPnpm, exitCode, formatReport, minMajor, type BasicInput, type Check } from '../../src/doctor/basic.ts';
import { aclReaders, BOT_TOKEN_FILE, cacheChecks, EXAMPLE_OWNER, EXAMPLE_REALM, parseIcacls, setupChecks, syncedFolder, tokenCachePrefix, WEBHOOK_FILE, type CacheProbe, type SetupInput } from '../../src/doctor/setup.ts';
import { main as signoutMain, signout, type SignoutIo } from '../../src/doctor/signout.ts';
import { TOKEN_CACHE_IDS } from '../../src/connection/realm.ts';
import { BOT_TOKEN_FILE as BOT_TOKEN_FILE_USED } from '../../src/health/notify/discord-access.ts';
import { DISCORD_FILE } from '../../src/health/notify/discord.ts';
import { ANTHROPIC_KEY_FILE } from '../../src/nl/anthropic.ts';

const tmp = mkdtempSync(join(tmpdir(), 'bedrockbot-doctor-'));
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});
const BOT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(BOT_DIR, 'src', 'doctor', 'cli.ts');

function files(map: Record<string, string>): (p: string) => string | undefined {
  const norm = (p: string) => p.replace(/\\/g, '/');
  return (p) => map[norm(p)];
}

const goodFiles: Record<string, string> = {
  '/bot/node_modules/zod/package.json': '{"version":"4.6.7"}',
  '/bot/node_modules/bedrock-protocol/package.json': '{"version":"3.61.0"}',
  '/bot/node_modules/minecraft-data/minecraft-data/data/dataPaths.json': '{"bedrock":{"1.26.60":{},"1.26.70":{}}}',
  '/bot/node_modules/bedrock-protocol/src/nethernet/signalling.js': 'if (!this._triedDefaultHost) {}',
};
const basic = (over: Partial<BasicInput> = {}): BasicInput => ({
  nodeVersion: '24.22.1',
  engines: '>=24',
  packageManager: 'pnpm@12.16.1',
  userAgent: 'pnpm/12.16.1 npm/? node/v24.22.1 win32 x64',
  dependencies: { zod: '4.6.7', 'bedrock-protocol': '3.61.0' },
  optional: {},
  botDir: '/bot',
  readText: files(goodFiles),
  ...over,
});

describe('bot:check, the Node-only checks', () => {
  it('reads the lowest major of an engines range', () => {
    expect(minMajor('>=24')).toBe(24);
    expect(minMajor('^24.1.0')).toBe(24);
    expect(minMajor(undefined)).toBeUndefined();
  });

  it('passes Node 24 and newer, fails older with the install hint', () => {
    expect(checkNode({ nodeVersion: '24.0.0', engines: '>=24' }).level).toBe('ok');
    expect(checkNode({ nodeVersion: '25.1.0', engines: '>=24' }).level).toBe('ok');
    const old = checkNode({ nodeVersion: '22.11.0', engines: '>=24' });
    expect(old.level).toBe('fail');
    expect(old.fix).toContain('nvm install 24');
  });

  it('knows the pinned pnpm, another pnpm, npm and plain node', () => {
    expect(checkPnpm(basic()).level).toBe('ok');
    const other = checkPnpm(basic({ userAgent: 'pnpm/10.2.0 npm/? node/v24' }));
    expect(other.level).toBe('warn');
    expect(other.fix).toContain('corepack enable');
    expect(checkPnpm(basic({ userAgent: 'npm/10.9.0 node/v24' })).level).toBe('warn');
    expect(checkPnpm(basic({ userAgent: undefined })).level).toBe('info');
  });

  it('fails on a missing or unpinned dependency, says pnpm install, and reports an optional one as info', () => {
    expect(checkDependencies(basic())).toEqual([{ name: 'dependencies', level: 'ok', text: '2 installed at their pins' }]);
    const missing = checkDependencies(basic({ readText: files({}) }));
    expectCheck(missing[0], 'fail', '2 of 2 not installed', 'pnpm install');
    const wrong = checkDependencies(basic({ readText: files({ ...goodFiles, '/bot/node_modules/zod/package.json': '{"version":"4.0.0"}' }) }));
    expectCheck(wrong[0], 'fail', 'not the pinned versions: zod 4.0.0 (pinned 4.6.7)');
    const optional = checkDependencies(basic({ optional: { 'minecraft-assets': '1.19.0' } }));
    expectCheck(optional[1], 'info', 'glyphs');
  });

  it('sees the patches applied or not', () => {
    expect(checkPatches(basic()).level).toBe('ok');
    const npm = checkPatches(basic({ readText: files({ ...goodFiles, '/bot/node_modules/minecraft-data/minecraft-data/data/dataPaths.json': '{"bedrock":{"1.26.60":{}}}', '/bot/node_modules/bedrock-protocol/src/nethernet/signalling.js': '' }) }));
    expectCheck(npm, 'fail', 'not applied: minecraft-data (1.26.70), bedrock-protocol (signalling fallback)');
    expect(checkPatches(basic({ readText: files({}) })).level).toBe('fail');
  });

  it('runs on this checkout: everything installed and patched', () => {
    const checks = basicChecks({ ...basic(), botDir: BOT_DIR, readText: (p) => (existsSync(p) ? readFileSync(p, 'utf8') : undefined), dependencies: { 'bedrock-protocol': '3.61.0', 'minecraft-data': '3.119.0', zod: '4.6.7' } });
    expect(checks.filter((c) => c.level === 'fail')).toEqual([]);
  });

  it('formats one line a check, the fix under a warn or fail, and the counts', () => {
    const checks: Check[] = [
      { name: 'node', level: 'ok', text: 'v24' },
      { name: 'owners', level: 'warn', text: 'none', fix: 'add yours' },
      { name: 'config', level: 'fail', text: 'bad', fix: 'edit it' },
      { name: 'nl', level: 'info', text: 'off', fix: 'never shown' },
    ];
    const r = formatReport(checks);
    expect(r).toContain('  ok    node');
    expect(r).toContain('  WARN  owners');
    expect(r).toMatch(/\n {18}fix: add yours\n/);
    expect(r).toContain('fix: edit it');
    expect(r).not.toContain('never shown');
    expect(r.split('\n').at(-1)).toBe('1 problem, 1 warning: fix the FAIL lines, then run `pnpm bot:check` again');
    expect(exitCode(checks)).toBe(1);
    expect(exitCode(checks.slice(0, 2))).toBe(0);
    expect(formatReport([checks[0]!]).split('\n').at(-1)).toContain('ready');
  });
});

let n = 0;
function home(config?: string, extra: Record<string, string> = {}): { dir: string; config: string } {
  const dir = join(tmp, `h${++n}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'config.json');
  if (config !== undefined) writeFileSync(path, config);
  for (const [f, text] of Object.entries(extra)) writeFileSync(join(dir, f), text);
  return { dir, config: path };
}
const repo = join(tmp, 'repo');
mkdirSync(repo, { recursive: true });
const input = (config: string | undefined, over: Partial<SetupInput> = {}, opts: SetupInput['opts'] = {}): SetupInput => ({
  opts: { config, ...opts },
  env: {},
  cwd: tmp,
  repoRoot: repo,
  defaultLogDir: join(tmp, 'logs'),
  exists: existsSync,
  list: (d) => (existsSync(d) ? readdirSync(d) : []),
  speaks: { '1.26.60': 2225, '1.26.70': 2259 },
  ...over,
});
const by = (checks: Check[], name: string) => checks.filter((c) => c.name === name);
/** The check is there, at this level, and its text (and fix) contain these parts. */
function expectCheck(c: Check | undefined, level: Check['level'], text?: string, fix?: string): void {
  expect(c?.level).toBe(level);
  if (text !== undefined) expect(c?.text).toContain(text);
  if (fix !== undefined) expect(c?.fix).toContain(fix);
}

describe('bot:check, the config checks', () => {
  it('the example config: ok except its placeholders, walking on, the realm block harmless', async () => {
    const h = home(EXAMPLE_CONFIG.replace('replaced-by-config-init-', 'abcdefghijklmnopqrstuvwx'));
    const c = await setupChecks(input(h.config));
    expectCheck(by(c, 'config')[0], 'ok', 'from --config');
    expectCheck(by(c, 'owners')[0], 'warn', `still the example's "${EXAMPLE_OWNER}"`);
    expect(by(c, 'walking')[0]!.level).toBe('ok');
    expect(by(c, 'realm')).toHaveLength(1);
    expectCheck(by(c, 'realm')[0], 'info', EXAMPLE_REALM);
    expect(by(c, 'panel')[0]!.text).toContain('off');
    expect(exitCode(c)).toBe(0);
  });

  it('no config: nobody may command it, walking off; says how to fix each', async () => {
    const c = await setupChecks(input(undefined, { env: { BEDROCKBOT_CONFIG: join(tmp, 'none', 'config.json') } }));
    expect(by(c, 'config')[0]!.level).toBe('fail'); // a file named by the env must exist
    const d = await setupChecks(input(undefined, {}, { noConfig: true }));
    expect(by(d, 'config')[0]!.level).toBe('info');
    expectCheck(by(d, 'owners')[0], 'warn', undefined, '--owner <gamertag>');
    expectCheck(by(d, 'walking')[0], 'warn', undefined, '"walk": true');
  });

  // the default place is under LOCALAPPDATA on Windows only (elsewhere the home folder, which a test must not read)
  it.skipIf(process.platform !== 'win32')('no file at the default place: defaults, and config:init named', async () => {
    const d = await setupChecks(input(undefined, { env: { LOCALAPPDATA: join(tmp, 'empty-lad') } }));
    expectCheck(by(d, 'config')[0], 'info', undefined, 'config:init');
  });

  it('a bad config stops the config checks with the field named', async () => {
    const h = home('{ "port": 70000, "bogus": 1 }');
    const c = await setupChecks(input(h.config));
    expect(c).toHaveLength(1);
    expectCheck(c[0], 'fail', 'port');
    expect(c[0]!.fix).toContain(h.config);
  });

  it('a config inside the repository is a warning; owners from the env count', async () => {
    const path = join(repo, 'config.json');
    writeFileSync(path, '{ "walk": true }');
    const c = await setupChecks(input(path, { env: { BOT_OWNERS: 'Alex' } }));
    expect(by(c, 'config')[0]!.level).toBe('warn');
    expect(by(c, 'owners')[0]!.level).toBe('ok');
  });

  it('settings: a bad key in the config fails, a bad value in settings.json warns, broken JSON fails', async () => {
    const a = await setupChecks(input(home('{ "settings": { "noSuchKey": 1 } }').config));
    expectCheck(by(a, 'settings')[0], 'fail', 'noSuchKey');
    const b = await setupChecks(input(home('{ "owners": ["Alex"] }', { 'settings.json': '{ "guardRadius": 9999 }' }).config));
    expectCheck(by(b, 'settings')[0], 'warn', '1 value ignored');
    const c = await setupChecks(input(home('{ "owners": ["Alex"] }', { 'settings.json': '{ nope' }).config));
    expectCheck(by(c, 'settings')[0], 'fail', 'not valid JSON');
  });

  it('pings only with --ping, the configured server, and reads the answer against what the bot speaks', async () => {
    const ping = vi.fn(() => Promise.resolve({ protocol: 2225, version: '1.26.60', motd: 'test' }));
    const h = home('{ "owners": ["Alex"], "walk": true, "port": 19212 }');
    const quiet = await setupChecks(input(h.config, { ping }));
    expect(ping).not.toHaveBeenCalled();
    expect(by(quiet, 'server')[0]!.text).toContain('not checked');
    const ok = await setupChecks(input(h.config, { ping }, { ping: true }));
    expect(ping).toHaveBeenCalledWith({ host: '127.0.0.1', port: 19212, transport: 'raknet' });
    expectCheck(by(ok, 'server')[0], 'ok', 'the bot speaks it as 1.26.60');
    const other = await setupChecks(input(h.config, { ping: () => Promise.resolve({ protocol: 1000, version: '1.21.0' }) }, { ping: true }));
    expectCheck(by(other, 'server')[0], 'fail', undefined, 'docs/versions.md');
    const none = await setupChecks(input(h.config, { ping: () => Promise.reject(new Error('Ping timed out')) }, { ping: true, host: '127.0.0.1', port: '19999' }));
    expectCheck(by(none, 'server')[0], 'fail', '127.0.0.1:19999', 'UDP 19999');
  });

  it('a server off this machine: says it must be offline-mode and that names are not checked there', async () => {
    const c = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "host": "192.0.2.10" }').config));
    expect(by(c, 'server')[0]!.text).toContain('online-mode=false');
  });

  it('the Realm cache: counted by file name for the account label, never opened; a folder in the repository fails', async () => {
    const profiles = join(tmp, 'profiles');
    mkdirSync(profiles, { recursive: true });
    const pre = tokenCachePrefix('mybot');
    for (const kind of ['live', 'xbl', 'bed']) writeFileSync(join(profiles, `${pre}${kind}-cache.json`), 'SECRET-TOKEN-TEXT');
    writeFileSync(join(profiles, `${tokenCachePrefix('other')}live-cache.json`), 'x');
    const realm = (folder: string) => `{ "owners": ["Alex"], "walk": true, "realm": { "realmName": "Home", "accountName": "mybot", "profilesFolder": ${JSON.stringify(folder)} } }`;
    const c = await setupChecks(input(home(realm(profiles)).config));
    expectCheck(by(c, 'realm')[0], 'ok', '3 token cache files');
    expect(formatReport(c)).not.toContain('SECRET-TOKEN-TEXT');
    const fresh = await setupChecks(input(home(realm(join(tmp, 'no-profiles'))).config));
    expectCheck(by(fresh, 'realm')[0], 'info', 'not signed in yet');
    const inside = await setupChecks(input(home(realm(join(repo, 'profiles'))).config));
    expectCheck(by(inside, 'realm')[0], 'fail', 'inside the repository');
  });

  it("prismarine-auth's cache names: the same 6-character sha1 prefix", () => {
    const auth = createRequire(createRequire(import.meta.url).resolve('bedrock-protocol'))('prismarine-auth/src/common/Util.js') as { createHash(s: string): string };
    expect(tokenCachePrefix('bot')).toBe(`${auth.createHash('bot')}_`);
  });

  it('the panel: a LAN host without a token is fine (each device signs in, decision 0155), the token is named by where it is, a busy port warns', async () => {
    const lan = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "healthPort": 9464, "panel": { "host": "0.0.0.0" } }').config));
    expect(by(lan, 'panel')[0]!.level).toBe('ok');
    expect(by(lan, 'panel')[0]!.text).toContain('each device signs in (!panel login <code>), token not set');
    const tok = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "healthPort": 9464, "panel": { "token": "abcdefghijklmnopqrstuvwx" } }').config, { portFree: () => Promise.resolve(false) }));
    expect(by(tok, 'panel')[0]!.text).toContain('token set (config panel.token)');
    expect(formatReport(tok)).not.toContain('abcdefghijklmnopqrstuvwx');
    expectCheck(by(tok, 'panel')[1], 'warn', 'port 9464 is in use (another bot, or another program)');
  });

  it('Discord: the secret files present or not (never their contents), and the switches that need them', async () => {
    const off = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true }').config));
    expect(by(off, 'discord')).toHaveLength(1);
    expectCheck(by(off, 'discord')[0], 'info', 'webhook not set, bot token not set');
    const h = home('{ "owners": ["Alex"], "walk": true, "settings": { "notifyDiscord": true, "discordBot": true } }', { [WEBHOOK_FILE]: 'https://example.invalid/SECRET-HOOK' });
    const exists = vi.fn(existsSync);
    const c = await setupChecks(input(h.config, { exists }));
    const d = by(c, 'discord');
    expect(d.map((x) => x.level)).toEqual(['warn', 'warn', 'info', 'info', 'info', 'info']); // the bot token missing, nobody allowed; the summary; text commands, DMs only, what needs Discord
    expect(d[2]!.text).toContain(`webhook set (${WEBHOOK_FILE}), bot token not set`);
    expect(d[3]!.text).toMatch(/^discordText on: .*the Message Content intent must be on/);
    expect(d[4]!.text).toMatch(/^discordChannels none: commands by direct message only/);
    expect(d[5]!.text).toMatch(/`!discord setup` in the game or the panel checks them/);
    const slashOnly = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "settings": { "discordBot": true, "discordText": false, "discordUsers": "111111111111111111", "discordChannels": "333333333333333333" } }').config));
    const s = by(slashOnly, 'discord').map((x) => x.text);
    expect(s.some((t) => t.startsWith('discordText off: slash commands only; the Message Content intent is not needed'))).toBe(true);
    expect(s.some((t) => t.startsWith('discordChannels none'))).toBe(false);
    expect(formatReport(c)).not.toContain('SECRET-HOOK');
    expect(exists).toHaveBeenCalledWith(join(h.dir, WEBHOOK_FILE));
    const env = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true }').config, { env: { BEDROCKBOT_DISCORD_TOKEN: 'SECRET-TOKEN' } }));
    expect(by(env, 'discord')[0]!.text).toContain('bot token set (BEDROCKBOT_DISCORD_TOKEN)');
    expect(formatReport(env)).not.toContain('SECRET-TOKEN');
  });

  it('the Claude API key for !do: present or not (never its contents), a warning when the provider needs it', async () => {
    const off = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true }').config));
    expectCheck(by(off, 'nl')[0], 'info', 'Claude API key not set');
    const missing = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "nl": { "provider": "anthropic" } }').config));
    expect(by(missing, 'nl').map((x) => x.level)).toEqual(['warn', 'info']);
    expectCheck(by(missing, 'nl')[0], 'warn', 'no Claude API key is set', ANTHROPIC_KEY_FILE);
    expectCheck(by(missing, 'nl')[1], 'info', 'asks the Claude API (claude-haiku-5-5), key not set');
    const h = home('{ "owners": ["Alex"], "walk": true, "nl": { "provider": "anthropic" } }', { [ANTHROPIC_KEY_FILE]: 'sk-ant-SECRET-KEY-abcdefghijklmnopqrstuvwxyz' });
    const exists = vi.fn(existsSync);
    const file = await setupChecks(input(h.config, { exists }));
    expect(by(file, 'nl')).toHaveLength(1);
    expectCheck(by(file, 'nl')[0], 'info', `key set (${ANTHROPIC_KEY_FILE})`);
    expect(exists).toHaveBeenCalledWith(join(h.dir, ANTHROPIC_KEY_FILE));
    expect(formatReport(file)).not.toContain('SECRET-KEY');
    const env = await setupChecks(input(home('{ "owners": ["Alex"], "walk": true, "nl": { "provider": "anthropic" } }').config, { env: { ANTHROPIC_API_KEY: 'sk-ant-SECRET-ENV-abcdefghijklmnopqrstuvwxyz' } }));
    expectCheck(by(env, 'nl')[0], 'info', 'key set (ANTHROPIC_API_KEY)');
    expect(formatReport(env)).not.toContain('SECRET-ENV');
  });

  it("Track REL2: the flags of pnpm bot:afk count as the bot counts them (flag > config file > default)", async () => {
    const ping = vi.fn(() => Promise.resolve({ protocol: 2225, version: '1.26.60' }));
    const plain = await setupChecks(input(undefined, { ping }, { noConfig: true, ping: true }));
    expectCheck(by(plain, 'walking')[0], 'warn');
    expectCheck(by(plain, 'panel')[0], 'info', 'off');
    expect(ping).toHaveBeenLastCalledWith({ host: '127.0.0.1', port: 19132, transport: 'raknet' });
    const flags = { walk: true, 'health-port': '9474', port: '19212', owner: ['Alex'], set: ['notifyDiscord=on'] };
    const c = await setupChecks(input(undefined, { ping }, { noConfig: true, ping: true, cli: flags }));
    expectCheck(by(c, 'walking')[0], 'ok', 'on');
    expectCheck(by(c, 'panel')[0], 'ok', 'port 9474');
    expectCheck(by(c, 'owners')[0], 'ok');
    expect(ping).toHaveBeenLastCalledWith({ host: '127.0.0.1', port: 19212, transport: 'raknet' });
    expectCheck(by(c, 'discord')[0], 'warn', 'notifyDiscord is on'); // --set reaches the runtime settings
    // a flag wins over the config file, as in the bot
    const h = home('{ "owners": ["Alex"], "walk": false, "healthPort": 9464 }');
    const f = await setupChecks(input(h.config, {}, { cli: { home: '1,64,1', 'health-port': '9475' } }));
    expectCheck(by(f, 'walking')[0], 'ok');
    expectCheck(by(f, 'panel')[0], 'ok', 'port 9475');
    const bad = await setupChecks(input(undefined, {}, { noConfig: true, cli: { 'health-port': 'x' } }));
    expectCheck(by(bad, 'settings')[0], 'fail', '--health-port');
  });

  it('names the same secret files and placeholders the bot and config:init use', () => {
    expect(WEBHOOK_FILE).toBe(DISCORD_FILE);
    expect(BOT_TOKEN_FILE).toBe(BOT_TOKEN_FILE_USED);
    expect(EXAMPLE_CONFIG).toContain(`"${EXAMPLE_OWNER}"`);
    expect(EXAMPLE_CONFIG).toContain(`"${EXAMPLE_REALM}"`);
  });
});

describe('bot:check, the command', () => {
  const run = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: BOT_DIR, env: { ...process.env, BEDROCKBOT_CONFIG: undefined, BOT_OWNERS: undefined, INIT_CWD: tmp }, encoding: 'utf8', timeout: 60_000 });

  it('--no-config: the report with its warnings, exit 0', () => {
    const r = run(['--no-config']);
    expect(r.stdout).toContain('BedrockBot doctor');
    expect(r.stdout).toMatch(/ok {4}node/);
    expect(r.stdout).toMatch(/WARN {2}owners/);
    expect(r.status).toBe(0);
  });

  it("a realm block: the token cache folder's permissions read on this machine (a temporary folder, never the real cache)", () => {
    const profiles = mkdtempSync(join(tmp, 'cli-profiles-'));
    const h = home(`{ "owners": ["Alex"], "walk": true, "realm": { "realmName": "Home", "accountName": "mybot", "profilesFolder": ${JSON.stringify(profiles)} } }`);
    const r = run(['--config', h.config]);
    expect(r.stdout).toMatch(new RegExp(`(ok|WARN|info) +token cache +${profiles.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`));
    if (process.platform !== 'win32') expect(r.stdout).toContain('readable by you only (mode 0700)'); // mkdtemp makes it 0700
  });

  it('a missing --config file: FAIL and exit 1; a bad flag: usage and exit 2', () => {
    const r = run(['--config', join(tmp, 'missing.json')]);
    expect(r.stdout).toMatch(/FAIL {2}config/);
    expect(r.status).toBe(1);
    const bad = run(['--bogus']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('usage: pnpm bot:check');
  });

  it("Track REL2: takes pnpm bot:afk's flags (it refused --walk before, exit 2) and reports what they change", () => {
    const r = run(['--no-config', '--walk', '--health-port', '9476', '--owner', 'Alex', '--guard', '16']);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/ok {4}walking +on/);
    expect(r.stdout).toMatch(/ok {4}panel +port 9476/);
    expect(r.stdout).toMatch(/ok {4}owners/);
    expect(r.status).toBe(0);
  });

  it('Track REL2: one flag table for the bot and the check (config/cli-options.ts), not a copy', () => {
    const src = (f: string) => readFileSync(join(BOT_DIR, 'src', f), 'utf8');
    for (const f of ['index.ts', 'doctor/cli.ts']) expect([f, src(f).includes("'health-port': { type")]).toEqual([f, false]);
    expect(src('doctor/cli.ts')).toContain("from '../config/cli-options.ts'");
    expect(src('index.ts')).toContain("from './config/cli-options.ts'");
    expect(src('tasks/registry.ts')).toContain('cliOptions: AFK_OPTIONS');
    expect(src('config/cli-options.ts')).not.toMatch(/^import (?!type )/m); // runs before the install is checked
  });
});

// The token cache's safety (setup.ts cacheChecks): fake stat and icacls readers only, never a real cache folder.
describe('bot:check, the token cache folder', () => {
  const probe = (over: Partial<CacheProbe> = {}): CacheProbe => ({ platform: 'darwin', home: '/Users/u', user: 'u', mode: () => 0o40700, icacls: () => undefined, ...over });
  const MAC = '/Users/u/.bedrockbot/profiles';
  const WIN = 'C:\\Users\\u\\AppData\\Local\\bedrockbot\\profiles';
  const listing = (...aces: string[]) => `${WIN} ${aces[0]}\n${aces.slice(1).map((a) => `${' '.repeat(WIN.length + 1)}${a}`).join('\n')}\n\nSuccessfully processed 1 files; Failed processing 0 files\n`;
  const DEFAULT_ACES = ['NT AUTHORITY\\SYSTEM:(I)(OI)(CI)(F)', 'BUILTIN\\Administrators:(I)(OI)(CI)(F)', 'PC\\u:(I)(OI)(CI)(F)'];
  const win = (output: string | undefined) => probe({ platform: 'win32', home: 'C:\\Users\\u', icacls: () => output });

  it('macOS and Linux: mode 0700 is ok; group or other bits warn with the chmod fix', () => {
    expectCheck(cacheChecks(MAC, {}, probe())[0], 'ok', 'readable by you only (mode 0700), not in a synced folder');
    const all = cacheChecks(MAC, {}, probe({ mode: () => 0o40755 }));
    expect(all).toHaveLength(1);
    expectCheck(all[0], 'warn', 'can be read by every user of this machine (mode 0755)', `chmod 700 '${MAC}'`);
    expectCheck(cacheChecks(MAC, {}, probe({ platform: 'linux', home: '/home/u', mode: () => 0o40750 }))[0], 'warn', 'can be read by its group (mode 0750)');
  });

  it('a folder not made yet: info, the bot makes it owner-only', () => {
    expectCheck(cacheChecks(MAC, {}, probe({ mode: () => undefined }))[0], 'info', 'readable by you only (mode 0700)');
    expectCheck(cacheChecks(WIN, {}, probe({ platform: 'win32', mode: () => undefined }))[0], 'info', 'ACL of the folder above it');
  });

  it('Windows: reads the icacls listing; the user, SYSTEM and Administrators only is ok', () => {
    const icacls = vi.fn(() => listing(...DEFAULT_ACES));
    const c = cacheChecks(WIN, {}, { ...win(undefined), icacls });
    expectCheck(c[0], 'ok', 'readable by you, SYSTEM and Administrators only');
    expect(icacls).toHaveBeenCalledWith(WIN);
    expect(parseIcacls(listing(...DEFAULT_ACES), WIN)).toEqual([
      { principal: 'NT AUTHORITY\\SYSTEM', rights: ['I', 'OI', 'CI', 'F'], deny: false },
      { principal: 'BUILTIN\\Administrators', rights: ['I', 'OI', 'CI', 'F'], deny: false },
      { principal: 'PC\\u', rights: ['I', 'OI', 'CI', 'F'], deny: false },
    ]);
  });

  it('Windows: Users, Everyone or another account that can read warn with an icacls fix that names them', () => {
    const c = cacheChecks(WIN, {}, win(listing('BUILTIN\\Users:(OI)(CI)(RX)', 'Everyone:(OI)(CI)(IO)(R)', 'PC\\other:(GR)', ...DEFAULT_ACES)));
    expectCheck(c[0], 'warn', 'can be read by BUILTIN\\Users, Everyone, PC\\other');
    expect(c[0]!.fix).toBe(`icacls "${WIN}" /inheritance:r /grant:r "u:(OI)(CI)F" /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /remove "BUILTIN\\Users" /remove "Everyone" /remove "PC\\other"`);
    // a deny entry, a write-only right, CREATOR OWNER and the user's own name in another case read nothing more
    const fine = parseIcacls(listing('Everyone:(OI)(CI)(DENY)(R)', 'BUILTIN\\Users:(W)', 'CREATOR OWNER:(OI)(CI)(IO)(F)', 'PC\\U:(F)', ...DEFAULT_ACES), WIN);
    expect(aclReaders(fine, 'u')).toEqual([]);
  });

  it('Windows: icacls gave nothing: info, never a pass', () => {
    expectCheck(cacheChecks(WIN, {}, win(undefined))[0], 'info', 'could not be read');
    expectCheck(cacheChecks(WIN, {}, win('Successfully processed 0 files; Failed processing 1 files'))[0], 'info', `icacls "${WIN}"`);
  });

  it('a synced cloud folder warns, found from the path alone', () => {
    expect(syncedFolder(MAC, {}, '/Users/u', 'darwin')).toBeUndefined();
    expect(syncedFolder(WIN, { OneDrive: 'C:\\Users\\u\\OneDrive' }, 'C:\\Users\\u', 'win32')).toBeUndefined();
    expect(syncedFolder('C:\\Users\\u\\OneDrive\\bot', { OneDrive: 'C:\\Users\\u\\OneDrive' }, 'C:\\Users\\u', 'win32')).toBe('OneDrive (C:\\Users\\u\\OneDrive)');
    expect(syncedFolder('D:\\OneDrive - Work\\bot', {}, 'C:\\Users\\u', 'win32')).toBe('OneDrive');
    expect(syncedFolder('C:\\Users\\u\\iCloudDrive\\bot', {}, 'C:\\Users\\u', 'win32')).toBe('iCloud Drive');
    expect(syncedFolder('/Users/u/Library/Mobile Documents/com~apple~CloudDocs/bot', {}, '/Users/u', 'darwin')).toBe('iCloud Drive');
    expect(syncedFolder('/Users/u/Library/CloudStorage/GoogleDrive-x/bot', {}, '/Users/u', 'darwin')).toBe('a cloud drive (~/Library/CloudStorage)');
    expect(syncedFolder('/home/u/Dropbox/bot', {}, '/home/u', 'linux')).toBe('Dropbox');
    expect(syncedFolder('/Users/u/Documents/bot', {}, '/Users/u', 'darwin')).toContain('Desktop & Documents Folders');
    expect(syncedFolder('/home/u/Documents/bot', {}, '/home/u', 'linux')).toBeUndefined();
    const c = cacheChecks('/Users/u/Library/Mobile Documents/com~apple~CloudDocs/bot', {}, probe());
    expectCheck(c[0], 'warn', 'is in iCloud Drive: the sign-in tokens would be uploaded with it', join('/Users/u', '.bedrockbot', 'profiles'));
    expectCheck(c[1], 'ok', 'mode 0700');
    expect(c[1]!.text).not.toContain('not in a synced folder');
  });

  it('runs in bot:check for a usable realm block only, and with --profiles-folder the flag names the folder', async () => {
    const profiles = join(tmp, 'safe-profiles');
    mkdirSync(profiles, { recursive: true });
    const mode = vi.fn((p: string) => (p === profiles ? 0o40755 : undefined));
    const p = probe({ platform: 'linux', home: tmp, mode });
    const realm = (folder: string, name = 'Home') => `{ "owners": ["Alex"], "walk": true, "realm": { "realmName": ${JSON.stringify(name)}, "accountName": "mybot", "profilesFolder": ${JSON.stringify(folder)} } }`;
    const c = await setupChecks(input(home(realm(profiles)).config, { cacheProbe: p }));
    expectCheck(by(c, 'token cache')[0], 'warn', `${profiles} can be read by every user`, 'chmod 700');
    expect(by(await setupChecks(input(home(realm(profiles)).config)), 'token cache')).toEqual([]); // no probe, no lines
    expect(by(await setupChecks(input(home(realm(profiles, EXAMPLE_REALM)).config, { cacheProbe: p })), 'token cache')).toEqual([]);
    expect(by(await setupChecks(input(home(realm(join(repo, 'profiles'))).config, { cacheProbe: p })), 'token cache')).toEqual([]); // the realm line failed already
    const other = join(tmp, 'flag-profiles');
    const f = await setupChecks(input(home(realm(profiles)).config, { cacheProbe: p }, { cli: { 'profiles-folder': other } }));
    expectCheck(by(f, 'token cache')[0], 'info', `${other} does not exist yet`);
    expect(mode).toHaveBeenLastCalledWith(other);
  });
});

// `pnpm bot:signout` (doctor/signout.ts): temporary folders only.
describe('bot:signout', () => {
  let k = 0;
  const SECRET = 'SECRET-REFRESH-TOKEN';
  /** A cache folder with the five token files the live flow writes for "mybot", one of another label and a stray file. */
  function cache(): string {
    const dir = join(tmp, `cache${++k}`);
    mkdirSync(dir, { recursive: true });
    for (const id of ['live', 'xbl', 'bed', 'mcs', 'pfb']) writeFileSync(join(dir, `${tokenCachePrefix('mybot')}${id}-cache.json`), SECRET);
    writeFileSync(join(dir, `${tokenCachePrefix('other')}live-cache.json`), SECRET);
    writeFileSync(join(dir, 'notes.txt'), SECRET);
    return dir;
  }
  function io(answer: boolean, over: Partial<SignoutIo> = {}): SignoutIo & { lines: string[]; asked: string[] } {
    const lines: string[] = [];
    const asked: string[] = [];
    return {
      lines,
      asked,
      list: (d) => (existsSync(d) ? readdirSync(d) : undefined),
      remove: (p) => rmSync(p),
      confirm: (q) => {
        asked.push(q);
        return Promise.resolve(answer);
      },
      out: (l) => lines.push(l),
      ...over,
    };
  }

  it("lists the label's token files by name, asks, deletes only them; never prints what is in them", async () => {
    const dir = cache();
    const t = io(true);
    expect(await signout({ folder: dir, account: 'mybot', yes: false }, t)).toBe(0);
    const pre = tokenCachePrefix('mybot');
    expect(t.lines[0]).toBe(`account "mybot": 5 token files in ${dir} will be deleted:`);
    expect(t.lines.slice(1, 6)).toEqual(['bed', 'live', 'mcs', 'pfb', 'xbl'].map((id) => `  ${pre}${id}-cache.json`));
    expect(t.lines.join('\n')).toContain('2 other files in that folder stay');
    expect(t.asked).toEqual(['delete these 5 files? [y/N] ']);
    expect(t.lines.join('\n')).toContain('signed out on this machine: 5 files deleted');
    expect(t.lines.join('\n')).not.toContain(SECRET);
    expect(readdirSync(dir).sort()).toEqual([`${tokenCachePrefix('other')}live-cache.json`, 'notes.txt'].sort());
  });

  it('declined: nothing deleted, exit 1; --yes deletes without asking, and a second run has nothing to delete', async () => {
    const dir = cache();
    const no = io(false);
    expect(await signout({ folder: dir, account: 'mybot', yes: false }, no)).toBe(1);
    expect(no.lines.at(-1)).toBe('nothing deleted');
    expect(readdirSync(dir)).toHaveLength(7);
    const yes = io(false);
    expect(await signout({ folder: dir, account: 'mybot', yes: true }, yes)).toBe(0);
    expect(yes.asked).toEqual([]);
    expect(readdirSync(dir)).toHaveLength(2);
    const again = io(true);
    expect(await signout({ folder: dir, account: 'mybot', yes: true }, again)).toBe(0);
    expect(again.lines).toEqual([`no token files for account "mybot" in ${dir}: nothing to delete, it is signed out on this machine`]);
    const gone = io(true);
    expect(await signout({ folder: join(tmp, 'never-made'), account: 'mybot', yes: true }, gone)).toBe(0);
    expect(gone.lines[0]).toContain('(the folder does not exist)');
  });

  it('a file that cannot be deleted: named with its error, exit 1', async () => {
    const dir = cache();
    const busy = `${tokenCachePrefix('mybot')}live-cache.json`;
    const t = io(true, {
      remove: (p) => {
        if (p.endsWith(busy)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        rmSync(p);
      },
    });
    expect(await signout({ folder: dir, account: 'mybot', yes: true }, t)).toBe(1);
    expect(t.lines.at(-1)).toContain(`deleted 4 of 5; could not delete ${busy} (EBUSY)`);
  });

  it("the command line: the label and the folder from the flags or the config file's realm block", async () => {
    const dir = cache();
    const env = { INIT_CWD: tmp };
    const err: string[] = [];
    const e = (l: string) => err.push(l);
    expect(await signoutMain(['--no-config', '--profiles-folder', dir], env, io(true), e)).toBe(2);
    expect(err.at(-1)).toContain('give --account <label>');
    expect(await signoutMain(['--no-config', '--profiles-folder', dir, '--account', '../x'], env, io(true), e)).toBe(2);
    expect(await signoutMain(['--bogus'], env, io(true), e)).toBe(2);
    expect(err.at(-1)).toContain('usage: pnpm bot:signout');
    expect(readdirSync(dir)).toHaveLength(7);
    const h = home(`{ "realm": { "realmName": "Home", "accountName": "mybot", "profilesFolder": ${JSON.stringify(dir)} } }`);
    const t = io(true);
    expect(await signoutMain(['--', '--config', h.config, '--yes'], env, t, e)).toBe(0);
    expect(t.lines[0]).toBe(`account "mybot": 5 token files in ${dir} will be deleted:`);
    expect(readdirSync(dir)).toHaveLength(2);
    expect(await signoutMain(['--config', join(tmp, 'missing.json'), '--account', 'mybot'], env, io(true), e)).toBe(2);
  });

  it('the command: with no terminal to answer and no --yes it deletes nothing', () => {
    const dir = cache();
    const cli = join(BOT_DIR, 'src', 'doctor', 'signout.ts');
    const run = (args: string[]) => spawnSync(process.execPath, [cli, '--no-config', '--account', 'mybot', '--profiles-folder', dir, ...args], { cwd: BOT_DIR, env: { ...process.env, BEDROCKBOT_CONFIG: undefined, INIT_CWD: tmp }, encoding: 'utf8', input: 'y\n', timeout: 60_000 });
    const r = run([]);
    expect(r.stdout).toContain('not asked: no terminal to answer in (add --yes to delete without asking)');
    expect(r.status).toBe(1);
    expect(readdirSync(dir)).toHaveLength(7);
    const y = run(['--yes']);
    expect(y.status).toBe(0);
    expect(y.stdout).not.toContain(SECRET);
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("knows prismarine-auth's cache ids", () => {
    const flow = readFileSync(createRequire(createRequire(import.meta.url).resolve('bedrock-protocol')).resolve('prismarine-auth/src/MicrosoftAuthFlow.js'), 'utf8');
    expect(/const CACHE_IDS = (\[[^\]]*\])/.exec(flow)?.[1]?.replace(/'/g, '"').replace(/, /g, ',')).toBe(JSON.stringify(TOKEN_CACHE_IDS));
  });
});
