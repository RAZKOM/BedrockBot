// `pnpm bot:check` (Track REL1), the second half: the config file and its settings, the owners list, walking, the files
// that hold secrets (present or not: never read, never printed), the panel, the Realm sign-in cache, and the server
// (pinged only with --ping, and only the host the config or the command line names). Nothing here contacts Microsoft,
// Xbox Live, the Realm service, Discord or the Claude API. Pure apart from the injected I/O; unit-tested in test/unit/doctor.test.ts.
import { dirname, join, resolve } from 'node:path';
import { ConfigError, defaultConfigPath, loadConfig, locateConfig, type BotConfig, type LoadedConfig } from '../config/config.ts';
import { resolveSettings, SettingsError, type Settings } from '../config/resolve.ts';
import { applyStartupSettings, resolveSettingsFile, RuntimeSettings, SETTING_KEYS, SettingError } from '../config/settings.ts';
import { defaultProfilesFolder, isInside, RealmGuardError, tokenCacheFiles, validateRealmTarget } from '../connection/realm.ts';
import type { Logger } from '../log.ts';
import { ANTHROPIC_KEY_ENV, ANTHROPIC_KEY_FILE } from '../nl/anthropic.ts';
import type { Check } from './basic.ts';

/** The secret files the bot reads from the config directory (health/notify/discord.ts, discord-access.ts). */
export const WEBHOOK_FILE = 'discord-webhook.url';
export const BOT_TOKEN_FILE = 'discord-bot.token';
/** The example's owner, written by `pnpm config:init` (config/init.ts EXAMPLE_CONFIG). */
export const EXAMPLE_OWNER = 'YourGamertag';
export const EXAMPLE_REALM = 'Your Realm';

export interface DoctorOptions {
  config?: string | undefined;
  noConfig?: boolean | undefined;
  /** UDP ping of the target server (the config's host and port, or --host / --port). */
  ping?: boolean | undefined;
  host?: string | undefined;
  port?: string | undefined;
  transport?: string | undefined;
  /**
   * Track REL2: every flag given, as `pnpm bot:afk` parses them (config/cli-options.ts): merged with the config file the
   * way the bot merges them (`--walk`, `--health-port`, `--host`, `--set` ...). host / port / transport above win.
   */
  cli?: Readonly<Record<string, unknown>> | undefined;
}

export interface PingAnswer {
  protocol?: number | undefined;
  version?: string | undefined;
  motd?: string | undefined;
}

export interface SetupInput {
  opts: DoctorOptions;
  env: NodeJS.ProcessEnv;
  cwd: string;
  repoRoot: string;
  /** Default log directory (bot/logs). */
  defaultLogDir: string;
  exists(path: string): boolean;
  /** File names in a directory ([] when it does not exist). */
  list(dir: string): string[];
  /** Game version -> protocol, for the versions this build speaks (resolve.ts autoVersions + protocol.ts). */
  speaks: Readonly<Record<string, number>>;
  ping?(target: { host: string; port: number; transport: 'raknet' | 'nethernet' }): Promise<PingAnswer>;
  /** True when nothing listens on 127.0.0.1:<port>. */
  portFree?(port: number): Promise<boolean>;
  /** Reads the token cache folder's permissions (cacheChecks); without it those lines are left out. */
  cacheProbe?: CacheProbe;
}

export { tokenCachePrefix } from '../connection/realm.ts';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** What the token cache checks read: injected, so the tests run on fakes and never on a real cache. */
export interface CacheProbe {
  platform: NodeJS.Platform;
  /** The home folder (os.homedir()) and the user's name (os.userInfo().username). */
  home: string;
  user: string;
  /** The folder's st_mode (fs.statSync), or undefined when it does not exist. */
  mode(path: string): number | undefined;
  /** `icacls <path>`'s output (Windows), or undefined when it could not run. Read only: nothing changes the ACL. */
  icacls(path: string): string | undefined;
}

/** One entry of an icacls listing: `BUILTIN\Users:(OI)(CI)(RX)`. */
export interface AclEntry {
  principal: string;
  rights: string[];
  deny: boolean;
}

/** The entries of `icacls <folder>`'s output (the folder's path, the blank line and the summary line are skipped). */
export function parseIcacls(output: string, folder: string): AclEntry[] {
  const out: AclEntry[] = [];
  for (const raw of output.split(/\r?\n/)) {
    let line = raw.trim();
    if (line.toLowerCase().startsWith(folder.toLowerCase())) line = line.slice(folder.length).trim();
    const at = line.indexOf(':(');
    if (at <= 0) continue;
    const groups = [...line.slice(at + 1).matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!);
    if (groups.length === 0) continue;
    const flags = groups.flatMap((g) => g.split(','));
    out.push({ principal: line.slice(0, at), rights: flags, deny: flags.includes('DENY') });
  }
  return out;
}

/** Rights that let a principal read a file or list the folder (icacls' simple and specific rights). */
const READ_RIGHTS = new Set(['F', 'M', 'RX', 'R', 'GR', 'GA', 'RD']);
/** Principals that may read: the owner itself (CREATOR OWNER is whoever made the file), SYSTEM and Administrators. */
const OWNER_PRINCIPALS = new Set(['system', 'administrators', 'creator owner', 'owner rights', 'trustedinstaller']);

/** The principals of an icacls listing, other than the user, SYSTEM and Administrators, that may read what is inside. */
export function aclReaders(entries: readonly AclEntry[], user: string): string[] {
  const me = user.toLowerCase();
  const who = new Set<string>();
  for (const e of entries) {
    if (e.deny || !e.rights.some((r) => READ_RIGHTS.has(r))) continue;
    const account = e.principal.slice(e.principal.lastIndexOf('\\') + 1).toLowerCase();
    if (account === me || OWNER_PRINCIPALS.has(account)) continue;
    who.add(e.principal);
  }
  return [...who];
}

/**
 * A synced cloud folder the path lies in, found from the path alone (no file is read): OneDrive (its environment
 * variables, or a folder named OneDrive...), iCloud Drive (~/Library/Mobile Documents, or iCloudDrive on Windows),
 * the macOS cloud drives under ~/Library/CloudStorage, Dropbox and Google Drive folders, and on macOS ~/Desktop and
 * ~/Documents (iCloud uploads them when "Desktop & Documents Folders" is on, which the path cannot tell).
 */
export function syncedFolder(folder: string, env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const f = norm(folder);
  const under = (root: string) => {
    const r = norm(root);
    return r !== '' && (f === r || f.startsWith(`${r}/`));
  };
  for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'] as const) if (env[k] && under(env[k])) return `OneDrive (${env[k]})`;
  const parts = f.split('/');
  if (parts.some((p) => p === 'onedrive' || p.startsWith('onedrive -') || p.startsWith('onedrive-'))) return 'OneDrive';
  if (under(`${home}/Library/Mobile Documents`) || parts.includes('iclouddrive')) return 'iCloud Drive';
  if (under(`${home}/Library/CloudStorage`)) return 'a cloud drive (~/Library/CloudStorage)';
  if (parts.includes('dropbox')) return 'Dropbox';
  if (parts.includes('google drive')) return 'Google Drive';
  if (platform === 'darwin' && (under(`${home}/Desktop`) || under(`${home}/Documents`))) return 'iCloud Drive, when "Desktop & Documents Folders" is on';
  return undefined;
}

/**
 * The token cache's safety: who else can read the folder (POSIX mode bits; on Windows its ACL, read with icacls and
 * never changed) and whether it lies in a synced cloud folder. Each finding is a warning with its one-line fix.
 */
export function cacheChecks(folder: string, env: NodeJS.ProcessEnv, probe: CacheProbe, defaultFolder: string = defaultProfilesFolder(env, probe.platform, probe.home)): Check[] {
  const out: Check[] = [];
  const name = 'token cache';
  const synced = syncedFolder(folder, env, probe.home, probe.platform);
  if (synced) out.push({ name, level: 'warn', text: `${folder} is in ${synced}: the sign-in tokens would be uploaded with it`, fix: `stop the bot, move the *-cache.json files to ${defaultFolder} and remove "profilesFolder" from the realm block (or sign in again there)` });
  const mode = probe.mode(folder);
  if (mode === undefined) {
    out.push({ name, level: 'info', text: `${folder} does not exist yet: the first \`pnpm bot:realm\` makes it${probe.platform === 'win32' ? ' (it takes the ACL of the folder above it)' : ', readable by you only (mode 0700)'}` });
    return out;
  }
  if (probe.platform !== 'win32') {
    const bits = mode & 0o777;
    const oct = bits.toString(8).padStart(3, '0');
    if ((bits & 0o077) !== 0) out.push({ name, level: 'warn', text: `${folder} can be read by ${(bits & 0o007) !== 0 ? 'every user of this machine' : 'its group'} (mode 0${oct}): the token files inside hold the bot's sign-in`, fix: `chmod 700 '${folder}'` });
    else out.push({ name, level: 'ok', text: `${folder}: readable by you only (mode 0${oct})${synced ? '' : ', not in a synced folder'}` });
    return out;
  }
  const listing = probe.icacls(folder);
  const entries = listing === undefined ? [] : parseIcacls(listing, folder);
  if (entries.length === 0) {
    out.push({ name, level: 'info', text: `${folder}: its permissions could not be read (\`icacls\` gave nothing); \`icacls "${folder}"\` shows them` });
    return out;
  }
  const others = aclReaders(entries, probe.user);
  if (others.length > 0) {
    const remove = others.map((p) => ` /remove "${p}"`).join('');
    out.push({ name, level: 'warn', text: `${folder} can be read by ${others.join(', ')}: the token files inside hold the bot's sign-in`, fix: `icacls "${folder}" /inheritance:r /grant:r "${probe.user}:(OI)(CI)F" /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F"${remove}` });
  } else out.push({ name, level: 'ok', text: `${folder}: readable by you, SYSTEM and Administrators only${synced ? '' : ', not in a synced folder'}` });
  return out;
}

function collector(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  const keep = (m: string) => {
    lines.push(m);
  };
  return { log: { debug() {}, info() {}, warn: keep, error: keep }, lines };
}

/** The realm block: valid (one selector, a cache label, the token folder outside the repository) and signed in before or not. */
export function realmCheck(r: NonNullable<BotConfig['realm']>, i: Pick<SetupInput, 'env' | 'list' | 'repoRoot'>): Check {
  const folder = r.profilesFolder ?? defaultProfilesFolder(i.env);
  try {
    validateRealmTarget({ kind: 'realm', accountName: r.accountName ?? '', profilesFolder: folder, ...(r.realmName !== undefined ? { realmName: r.realmName } : {}), ...(r.realmInvite !== undefined ? { realmInvite: r.realmInvite } : {}), ...(r.realmId !== undefined ? { realmId: r.realmId } : {}) }, { repoRoot: i.repoRoot });
  } catch (e) {
    return { name: 'realm', level: 'fail', text: message(e), fix: e instanceof RealmGuardError ? 'fix the realm block of the config file (docs/runbook.md "Realm join")' : 'see docs/runbook.md "Realm join"' };
  }
  // the example's block is harmless: only `--target realm` reads it
  if (r.realmName === EXAMPLE_REALM) return { name: 'realm', level: 'info', text: `the example's realm block ("${EXAMPLE_REALM}"), read only by \`pnpm bot:realm\`: put your Realm's name there to use one, or remove it` };
  // prismarine-auth's token files for this label: counted by name, never opened
  const cached = r.accountName ? tokenCacheFiles(i.list(folder), r.accountName).length : 0;
  if (cached > 0) return { name: 'realm', level: 'ok', text: `account "${r.accountName}": signed in before (${cached} token cache file${cached === 1 ? '' : 's'} in ${folder}; \`pnpm bot:signout\` removes them)` };
  return { name: 'realm', level: 'info', text: `account "${r.accountName}": not signed in yet; the first \`pnpm bot:realm\` prints a Microsoft link and a code: sign in there with the bot's own account (docs/getting-started.md "A Realm")` };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function setupChecks(i: SetupInput): Promise<Check[]> {
  const out: Check[] = [];
  const o = i.opts;

  // ---- the config file ----
  let loaded: LoadedConfig | undefined;
  let configPath: string | undefined;
  if (o.noConfig) {
    out.push({ name: 'config', level: 'info', text: '--no-config: no config file read, all defaults (the bot saves no settings, waypoints or history)' });
  } else {
    const loc = locateConfig(o.config, i.env, i.cwd);
    configPath = loc.path;
    try {
      loaded = loadConfig(loc);
    } catch (e) {
      const fix = e instanceof ConfigError && e.message.includes('does not exist') ? `create it with \`pnpm config:init --path ${loc.path}\`, or drop ${loc.source === 'flag' ? '--config' : 'BEDROCKBOT_CONFIG'}` : `edit ${loc.path}: the message names the field (docs/runbook.md "Configuration")`;
      out.push({ name: 'config', level: 'fail', text: message(e), fix });
      return out; // the rest reads the config
    }
    if (!loaded.path) out.push({ name: 'config', level: 'info', text: `no config file at ${loc.path}: built-in defaults (nobody but the server console may command the bot)`, fix: '`pnpm config:init` writes a commented one there' });
    else if (isInside(loaded.path, i.repoRoot)) out.push({ name: 'config', level: 'warn', text: `${loaded.path} is inside the repository`, fix: `move it outside (default ${defaultConfigPath(i.env)}): it names your gamertag and maybe your Realm, and settings are not saved next to it` });
    else out.push({ name: 'config', level: 'ok', text: `${loaded.path} (${loc.source === 'default' ? 'the default place' : loc.source === 'env' ? 'from BEDROCKBOT_CONFIG' : 'from --config'})` });
  }
  const cfg: BotConfig = loaded?.config ?? {};

  // ---- merged settings (the same merge the bot does at start) ----
  let settings: Settings | undefined;
  const flags: Record<string, unknown> = { ...o.cli };
  for (const k of ['host', 'port', 'transport'] as const) if (o[k] !== undefined) flags[k] = o[k];
  const cliText = (k: string): string | undefined => {
    const v = flags[k];
    return typeof v === 'string' ? v : undefined;
  };
  const cliSet = Array.isArray(flags.set) ? flags.set.filter((x): x is string => typeof x === 'string') : undefined;
  try {
    settings = resolveSettings({ ...flags, task: cliText('task') ?? 'afk' }, cfg, { cwd: i.cwd, defaultLogDir: i.defaultLogDir, botOwners: i.env.BOT_OWNERS, botVersion: i.env.BOT_VERSION, panelToken: i.env.BEDROCKBOT_PANEL_TOKEN });
  } catch (e) {
    out.push({ name: 'settings', level: 'fail', text: message(e), fix: e instanceof SettingsError && message(e).includes('PANEL_TOKEN') ? 'fix or unset BEDROCKBOT_PANEL_TOKEN' : 'fix the option or the config field it names' });
  }
  const runtime = new RuntimeSettings();
  try {
    applyStartupSettings(runtime, { config: cfg.settings, configNudge: cfg.nudgeInterval, cliSet, cliNudge: cliText('nudge-interval') });
  } catch (e) {
    out.push({ name: 'settings', level: 'fail', text: message(e), fix: `edit the "settings" block of ${configPath ?? 'the config file'}; \`!help settings\` in the game lists the keys` });
  }
  if (!o.noConfig) {
    try {
      const where = resolveSettingsFile({ flag: cliText('settings'), env: i.env.BEDROCKBOT_SETTINGS, configPath, cwd: i.cwd, repoRoot: i.repoRoot });
      if (where.warning) out.push({ name: 'settings', level: 'warn', text: where.warning, fix: 'keep the config file outside the repository' });
      if (where.file && i.exists(where.file)) {
        const c = collector();
        const file = RuntimeSettings.open(where.file, { log: c.log });
        // what the bot runs with: defaults < settings.json < the config's settings block
        for (const k of SETTING_KEYS) if (runtime.source(k) === 'default' && file.source(k) === 'file') runtime.applyStartup(k, file.get(k));
        if (c.lines.length > 0) out.push({ name: 'settings', level: 'warn', text: `${where.file}: ${c.lines.length} value${c.lines.length === 1 ? '' : 's'} ignored (${c.lines[0]})`, fix: 'set it again with `!set <key> <value>` in the game, or remove the line' });
        else out.push({ name: 'settings', level: 'ok', text: `${where.file} (what \`!set\` saved)` });
      } else if (where.file) {
        out.push({ name: 'settings', level: 'info', text: `no settings.json yet (written by the first \`!set\`, next to the config file)` });
      }
    } catch (e) {
      if (e instanceof SettingError) out.push({ name: 'settings', level: 'fail', text: message(e), fix: 'fix the JSON in that file, or delete it (it only holds what `!set` saved)' });
      else throw e;
    }
  }

  // ---- owners ----
  const owners = (settings?.owners ?? cfg.owners ?? [])
    .flatMap((e) => e.split(','))
    .map((e) => e.trim())
    .filter(Boolean);
  const where = configPath ? `"owners" in ${configPath}` : 'the config file\'s "owners"';
  if (owners.length === 0) out.push({ name: 'owners', level: 'warn', text: 'nobody may command the bot from the game chat (only the server console)', fix: `add your gamertag to ${where}, or start the bot with --owner <gamertag>` });
  else if (owners.some((n) => n === EXAMPLE_OWNER)) out.push({ name: 'owners', level: 'warn', text: `still the example's "${EXAMPLE_OWNER}"`, fix: `replace it with your gamertag in ${where}` });
  else out.push({ name: 'owners', level: 'ok', text: `${owners.length} (${owners.length === 1 ? 'one name' : 'names'} the bot takes commands from; the server console too unless "consoleOwner" is false)` });

  // ---- walking ----
  if (settings?.target.kind === 'bds' && !settings.common.walk && !settings.common.home && !settings.common.shelter)
    out.push({ name: 'walking', level: 'warn', text: 'off: !come, !goto, !get and every command that moves answer "needs a task that can walk"', fix: `add "walk": true to ${configPath ?? 'the config file'}, or start with --walk` });
  else if (settings) out.push({ name: 'walking', level: 'ok', text: 'on' });

  // ---- the server ----
  if (settings?.target.kind === 'bds') {
    const t = settings.target;
    const label = `${t.host}:${t.port} (${t.transport})`;
    if (!LOOPBACK.has(t.host)) out.push({ name: 'server', level: 'info', text: `${label}: the bot joins in offline mode, so that server must run with online-mode=false; anyone who can reach it can join under any name, an owner's too (keep it on your own network)` });
    if (!o.ping || !i.ping) {
      out.push({ name: 'server', level: 'info', text: `${label}: not checked (\`pnpm bot:check --ping\` sends it one UDP ping)` });
    } else {
      try {
        const a = await i.ping({ host: t.host, port: t.port, transport: t.transport });
        const versions = Object.entries(i.speaks).filter(([, p]) => p === a.protocol).map(([v]) => v);
        const what = `answers: protocol ${a.protocol ?? '?'}, game ${a.version ?? '?'}${a.motd ? `, "${a.motd}"` : ''}`;
        if (a.protocol !== undefined && versions.length === 0) out.push({ name: 'server', level: 'fail', text: `${label} ${what}; this build speaks ${Object.entries(i.speaks).map(([v, p]) => `${v} (${p})`).join(', ')}`, fix: 'run a server of a version the bot speaks (docs/versions.md), or update the bot' });
        else out.push({ name: 'server', level: 'ok', text: `${label} ${what}${versions.length ? `; the bot speaks it as ${versions[0]}` : ''}` });
      } catch (e) {
        out.push({ name: 'server', level: 'fail', text: `${label}: no answer (${message(e)})`, fix: `start the server (the local test server: \`pnpm bds:up\`), check "host" and "port", and that UDP ${t.port} is open in the firewall` });
      }
    }
  }

  // ---- the Realm (used only with --target realm on the command line) ----
  if (cfg.realm) {
    // --profiles-folder and --account as `pnpm bot:realm` reads them (a flag wins over the file)
    const r = { ...cfg.realm, ...(cliText('profiles-folder') ? { profilesFolder: resolve(i.cwd, cliText('profiles-folder')!) } : {}), ...(cliText('account') ? { accountName: cliText('account')! } : {}) };
    const realm = realmCheck(r, i);
    out.push(realm);
    // the token cache's safety, for a usable realm block (a refused one already failed, the example's is never used)
    if (i.cacheProbe && realm.level !== 'fail' && r.realmName !== EXAMPLE_REALM) out.push(...cacheChecks(resolve(r.profilesFolder ?? defaultProfilesFolder(i.env)), i.env, i.cacheProbe));
  }

  // ---- the panel ----
  if (settings) {
    const port = settings.panel.port ?? settings.healthPort;
    const token = i.env.BEDROCKBOT_PANEL_TOKEN ? 'set (BEDROCKBOT_PANEL_TOKEN)' : cfg.panel?.token ? 'set (config panel.token)' : 'not set';
    if (port === undefined) out.push({ name: 'panel', level: 'info', text: 'off (set "healthPort", e.g. 9464, or start with --health-port 9464 for the page on http://127.0.0.1:<port>/)' });
    else {
      const lan = !LOOPBACK.has(settings.panel.host);
      if (lan && token === 'not set') out.push({ name: 'panel', level: 'fail', text: `panel.host ${settings.panel.host} without a token: the bot serves on 127.0.0.1 only`, fix: 'add a panel.token (`pnpm config:init --print` shows one) or keep panel.host 127.0.0.1' });
      else out.push({ name: 'panel', level: 'ok', text: `port ${port} on ${lan ? `${settings.panel.host} (your network; never port-forward it)` : '127.0.0.1 (this machine only)'}, token ${token}` });
      if (i.portFree && !(await i.portFree(port))) out.push({ name: 'panel', level: 'warn', text: `port ${port} is in use (another bot, or another program)`, fix: 'stop it, or pick another "healthPort" / --health-port' });
    }
  }

  // ---- Discord (secrets: present or not, never read) ----
  const dir = configPath ? dirname(configPath) : undefined;
  const hook = i.env.BEDROCKBOT_DISCORD_WEBHOOK ? 'set (BEDROCKBOT_DISCORD_WEBHOOK)' : dir && !o.noConfig && i.exists(join(dir, WEBHOOK_FILE)) ? `set (${WEBHOOK_FILE})` : 'not set';
  const tok = i.env.BEDROCKBOT_DISCORD_TOKEN ? 'set (BEDROCKBOT_DISCORD_TOKEN)' : dir && !o.noConfig && i.exists(join(dir, BOT_TOKEN_FILE)) ? `set (${BOT_TOKEN_FILE})` : 'not set';
  const notify = runtime.get('notifyDiscord') === true;
  const dbot = runtime.get('discordBot') === true;
  const users = String(runtime.get('discordUsers') ?? '').trim();
  if (notify && hook === 'not set') out.push({ name: 'discord', level: 'warn', text: 'notifyDiscord is on but no webhook URL is set: nothing is sent', fix: `put the URL in ${dir ? join(dir, WEBHOOK_FILE) : WEBHOOK_FILE} or env BEDROCKBOT_DISCORD_WEBHOOK (docs/away.md "Discord")` });
  if (dbot && tok === 'not set') out.push({ name: 'discord', level: 'warn', text: 'discordBot is on but no bot token is set: nothing connects', fix: `put the token in ${dir ? join(dir, BOT_TOKEN_FILE) : BOT_TOKEN_FILE} or env BEDROCKBOT_DISCORD_TOKEN (docs/discord.md)` });
  if (dbot && (users === '' || users === 'none')) out.push({ name: 'discord', level: 'warn', text: 'discordBot is on but discordUsers is empty: nobody may command it from Discord', fix: 'set discordUsers to your Discord user id (docs/discord.md)' });
  if (dir && i.repoRoot && isInside(dir, i.repoRoot) && (hook.includes('(discord') || tok.includes('(discord'))) out.push({ name: 'discord', level: 'warn', text: 'a Discord secret file lies inside the repository', fix: 'move the config directory outside the repository; never commit those files' });
  out.push({ name: 'discord', level: 'info', text: `webhook ${hook}, bot token ${tok}; notifyDiscord ${notify ? 'on' : 'off'}, discordBot ${dbot ? 'on' : 'off'} (both off by default)` });
  // Track D3: what the settings alone say about the Discord bot; the rest needs Discord (`!discord setup` in the game)
  if (dbot) {
    const text = runtime.get('discordText') !== false;
    const chans = String(runtime.get('discordChannels') ?? '').trim();
    out.push({ name: 'discord', level: 'info', text: text ? 'discordText on: commands as typed messages and as slash commands; the Message Content intent must be on in the Developer Portal (Bot > Privileged Gateway Intents)' : 'discordText off: slash commands only; the Message Content intent is not needed' });
    if (chans === '' || chans === 'none') out.push({ name: 'discord', level: 'info', text: 'discordChannels none: commands by direct message only (the slash commands are registered for direct messages)' });
    out.push({ name: 'discord', level: 'info', text: 'not checked here (it would contact Discord): the token with Discord, the gateway, the servers, the channels, the users, the slash commands; `!discord setup` in the game or the panel checks them and prints the invite link' });
  }

  // ---- natural language ----
  const claudeKey = i.env[ANTHROPIC_KEY_ENV]?.trim() ? `set (${ANTHROPIC_KEY_ENV})` : dir && !o.noConfig && i.exists(join(dir, ANTHROPIC_KEY_FILE)) ? `set (${ANTHROPIC_KEY_FILE})` : 'not set';
  if (settings?.nl.provider === 'anthropic' && claudeKey === 'not set') out.push({ name: 'nl', level: 'warn', text: 'nl.provider is anthropic but no Claude API key is set: `!do` answers that the key is missing', fix: `put the key in ${dir ? join(dir, ANTHROPIC_KEY_FILE) : ANTHROPIC_KEY_FILE} or env ${ANTHROPIC_KEY_ENV} (docs/natural-language.md)` });
  if (dir && i.repoRoot && isInside(dir, i.repoRoot) && claudeKey.includes(`(${ANTHROPIC_KEY_FILE})`)) out.push({ name: 'nl', level: 'warn', text: 'the Claude API key file lies inside the repository', fix: 'move the config directory outside the repository; never commit that file' });
  if (settings) out.push({ name: 'nl', level: 'info', text: settings.nl.provider === 'none' ? `\`!do\` is off (no "nl" block; docs/natural-language.md); Claude API key ${claudeKey}` : settings.nl.provider === 'anthropic' ? `\`!do\` asks the Claude API (${settings.nl.model}), key ${claudeKey} (not checked: that would contact the API)` : `\`!do\` asks ${settings.nl.provider} at ${settings.nl.url} (not checked)` });
  return out;
}
