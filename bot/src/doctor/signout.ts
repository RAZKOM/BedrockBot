// `pnpm bot:signout [--account <label>] [--profiles-folder <dir>] [--config <file> | --no-config] [--yes]`
// (docs/getting-started.md "What the bot can do with its account"). Deletes one account label's Microsoft sign-in token
// files from the token cache folder, after it printed their names (never their contents) and asked. It contacts nothing:
// it ends the bot's sign-in on this machine, and a copy of the files made before is not affected.
import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ConfigError, loadConfig, locateConfig } from '../config/config.ts';
import { defaultProfilesFolder, tokenCacheFiles } from '../connection/realm.ts';

const USAGE = `usage: pnpm bot:signout [--account <label>] [--profiles-folder <dir>] [--config <file> | --no-config] [--yes]
  deletes the Microsoft sign-in token files of one account label (the realm block's "accountName", or --account)
  from the token cache folder (the realm block's "profilesFolder", --profiles-folder, or the default one).
  It lists the files by name first and asks; --yes deletes without asking. Stop the bot first.`;

export interface SignoutIo {
  /** File names in a folder, or undefined when it does not exist. */
  list(dir: string): string[] | undefined;
  remove(path: string): void;
  /** Asks the question; true for yes. */
  confirm(question: string): Promise<boolean>;
  out(line: string): void;
}

export interface SignoutOptions {
  folder: string;
  account: string;
  /** Delete without asking. */
  yes: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Lists the account's token files, asks, deletes them. 0 when nothing is left to delete, 1 when declined or a delete failed. */
export async function signout(o: SignoutOptions, io: SignoutIo): Promise<number> {
  const names = io.list(o.folder);
  const files = tokenCacheFiles(names ?? [], o.account);
  if (files.length === 0) {
    io.out(`no token files for account "${o.account}" in ${o.folder}${names === undefined ? ' (the folder does not exist)' : ''}: nothing to delete, it is signed out on this machine`);
    return 0;
  }
  io.out(`account "${o.account}": ${plural(files.length, 'token file')} in ${o.folder} will be deleted:`);
  for (const f of files) io.out(`  ${f}`);
  const others = (names ?? []).length - files.length;
  if (others > 0) io.out(`(${plural(others, 'other file')} in that folder stay${others === 1 ? 's' : ''}: other account labels, or not token files)`);
  io.out('Stop the bot first: a running bot keeps its tokens in memory and writes them back.');
  if (!o.yes && !(await io.confirm(`delete ${files.length === 1 ? 'it' : `these ${files.length} files`}? [y/N] `))) {
    io.out('nothing deleted');
    return 1;
  }
  const failed: string[] = [];
  for (const f of files) {
    try {
      io.remove(join(o.folder, f));
    } catch (e) {
      failed.push(`${f} (${(e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e))})`);
    }
  }
  const done = files.length - failed.length;
  if (failed.length > 0) {
    io.out(`deleted ${done} of ${files.length}; could not delete ${failed.join(', ')}: close what holds them (the bot?) and run it again`);
    return 1;
  }
  io.out(`signed out on this machine: ${plural(done, 'file')} deleted. The next \`pnpm bot:realm\` asks for a new sign-in with a code.`);
  io.out('A copy of these files made before is not affected: if one may have leaked, see docs/getting-started.md "What the bot can do with its account".');
  return 0;
}

const LABEL = /^[\w.-]{1,64}$/;

/** The command line: the label and the folder from the flags, else from the config file's realm block, else the default folder. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, io?: SignoutIo, err: (line: string) => void = (l) => console.error(l)): Promise<number> {
  let values: { account?: string; 'profiles-folder'?: string; config?: string; 'no-config'?: boolean; yes?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv.filter((a) => a !== '--'),
      options: { account: { type: 'string' }, 'profiles-folder': { type: 'string' }, config: { type: 'string' }, 'no-config': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' } },
      strict: true,
    }));
  } catch (e) {
    err(`${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    (io?.out ?? console.log)(USAGE);
    return 0;
  }
  const cwd = env.INIT_CWD ?? process.cwd();
  let account = values.account;
  let folder = values['profiles-folder'] !== undefined ? resolve(cwd, values['profiles-folder']) : undefined;
  if ((account === undefined || folder === undefined) && !values['no-config']) {
    try {
      const realm = loadConfig(locateConfig(values.config, env, cwd)).config.realm;
      account ??= realm?.accountName;
      folder ??= realm?.profilesFolder;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      err(`${e.message}\n(give --account and --profiles-folder, or --no-config with --account)`);
      return 2;
    }
  }
  if (account === undefined) {
    err(`no account label: give --account <label> (the "accountName" of the config file's realm block)\n${USAGE}`);
    return 2;
  }
  if (!LABEL.test(account)) {
    err(`account "${account}" is not a label: 1-64 characters of letters, digits, '_', '.', '-'`);
    return 2;
  }
  return signout({ folder: folder ?? defaultProfilesFolder(env), account, yes: values.yes === true }, io ?? terminalIo());
}

function terminalIo(): SignoutIo {
  return {
    list: (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return undefined;
      }
    },
    remove: (path) => rmSync(path),
    confirm: async (question) => {
      if (!process.stdin.isTTY) {
        console.log('not asked: no terminal to answer in (add --yes to delete without asking)');
        return false;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return /^y(es)?$/i.test((await rl.question(question)).trim());
      } finally {
        rl.close();
      }
    },
    out: (line) => console.log(line),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e);
      process.exit(1);
    },
  );
}
