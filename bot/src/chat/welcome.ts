// The welcome whisper (docs/ux.md "Welcome", decisions 0034 and 0151): the first time an owner is
// seen after a new bot version, in chat or joining (a player_list `add`), the bot whispers them 3
// lines written for someone who has never used it: what it does, the commands to try, and `!help`.
// `lastWelcomed = <version>` is stored in the runtime settings (settings.json when there is one), so
// it never repeats for that version, also not after a reconnect or a restart. The version is
// bot/package.json's: a release bumps it, and the owners are welcomed once more. It goes through the
// update notifier's path (commands.ts whisperOwners: `/tell "<owner>" ...` as a command_request).
import { readFileSync } from 'node:fs';
import type { RuntimeSettings } from '../config/settings.ts';
import type { Connection } from '../connection/connection.ts';
import { silentLogger, type Logger } from '../log.ts';
import { isOwner, senderOf, type Chat } from './chat.ts';
import { whisperOwners } from './commands.ts';
import { plural } from '../core/style.ts';

let pkgVersion: string | undefined;

/** bot/package.json's version (`0.0.0` when unreadable). */
export function botPackageVersion(): string {
  if (pkgVersion === undefined) {
    try {
      pkgVersion = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.0.0';
    } catch {
      pkgVersion = '0.0.0';
    }
  }
  return pkgVersion;
}

/** The version the welcome is keyed on: bot/package.json's, e.g. `0.1.0`. */
export function welcomeVersion(): string {
  return botPackageVersion();
}

/**
 * The whisper, 3 lines: what the bot does, the commands to try, and `!help`. `nl`: plain words work (`!do`), only when
 * a natural-language provider is set up.
 */
export function welcomeLines(version: string, prefix = '!', nl = false): string[] {
  const p = prefix;
  const tries = [`${p}come`, `${p}get wood 16`, `${p}home set`, nl ? `${p}do <what to do>` : `${p}guard on`, `${p}status`];
  return [
    `BedrockBot ${version}: I fetch and craft things, walk or fly where you send me, build, farm, guard home and look after myself`,
    `try ${tries.join(', ')}`,
    `${p}help lists the rest, ${p}help <command> explains one, ${p}verbose sets how much I say`,
  ];
}

export interface WelcomeOptions {
  chat: Pick<Chat, 'owners' | 'prefix' | 'onLine'>;
  conn: Pick<Connection, 'state' | 'queue' | 'username' | 'on'>;
  settings: Pick<RuntimeSettings, 'get' | 'set'>;
  log?: Logger;
  version?: string;
  /** `!do` works (a natural-language provider is set up): the welcome names it. Default no. */
  nl?: () => boolean;
  /** Retry while not spawned (a player_list arrives before the spawn). Default 1 s, up to 60 tries. */
  retryMs?: number;
}

/** Watches chat lines and player_list adds; returns the detach function. */
export function attachWelcome(o: WelcomeOptions): () => void {
  const log = o.log ?? silentLogger;
  const version = o.version ?? welcomeVersion();
  const retryMs = o.retryMs ?? 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  const done = (): boolean => o.settings.get('lastWelcomed') === version;
  const ownerName = (name: string): boolean => o.chat.owners.names.some((n) => n.toLowerCase() === name.toLowerCase());

  const welcome = (name: string): void => {
    if (done() || timer) return;
    if (o.conn.state !== 'spawned') {
      if (tries++ < 60) {
        timer = setTimeout(() => {
          timer = undefined;
          welcome(name);
        }, retryMs);
        timer.unref?.();
      }
      return;
    }
    const lines = welcomeLines(version, o.chat.prefix, o.nl?.() ?? false);
    let sent = 0;
    for (const l of lines) sent += whisperOwners(o.conn, [name], l).length;
    if (sent === 0) return;
    try {
      o.settings.set('lastWelcomed', version);
    } catch (e) {
      log.warn(`welcome: could not store lastWelcomed: ${e instanceof Error ? e.message : String(e)}`);
    }
    log.info(`welcome: whispered ${name} the ${version} welcome (${plural(lines.length, 'line')})`);
  };

  const offLine = o.chat.onLine((line) => {
    if (done()) return;
    const sender = senderOf(line, o.conn.username);
    if (sender?.kind !== 'player' || !isOwner(sender, o.chat.owners)) return;
    welcome(sender.name);
  });
  const offList = o.conn.on('player_list', (p: Record<string, unknown>) => {
    if (done()) return;
    const recs = (p.records as { records?: unknown[] } | unknown[] | undefined) ?? [];
    const list = (Array.isArray(recs) ? recs : (recs.records ?? [])) as Record<string, unknown>[];
    for (const r of list) {
      if (r.type !== 'add' || typeof r.username !== 'string') continue;
      const name = r.username.replace(/§./g, '');
      if (name.toLowerCase() !== o.conn.username.toLowerCase() && ownerName(name)) {
        welcome(name);
        return;
      }
    }
  });
  return () => {
    offLine();
    offList();
    clearTimeout(timer);
    timer = undefined;
  };
}
