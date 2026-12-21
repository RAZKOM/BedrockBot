// scripts/check-private.mjs: private places and words are found in any notation, look-alikes are not; without the private
// list (CI, a clone) nothing is checked. The places here are made up.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const URL_ = new URL('../../../scripts/check-private.mjs', import.meta.url);
const SCRIPT = fileURLToPath(URL_);
const { findPrivate } = (await import(URL_.href)) as { findPrivate: (text: string, list: unknown) => [string, string][] };
const LIST = { places: [{ name: 'home', x: [90, 110], y: [60, 70], z: [-60, -40] }], words: ['secretname'], allow: ['of 100 64 -50 kinds'] };

describe('scripts/check-private.mjs', () => {
  it('a place in every notation and a word, case aside', () => {
    for (const t of ['at 100 64 -50', '100,64,-50', '(100.5, 64, -49.5)', '{ x: 100, y: 64, z: -50 }', '{"x":100,"y":64,"z":-50}', "['100', '64', '-50']", '| 100 | 64 | -50 |', 'x 100 y 64 z -50']) expect(findPrivate(t, LIST).map((f) => f[0]), t).toEqual(['home']);
    expect(findPrivate('by SecretName2', LIST).map((f) => f[0])).toEqual(['word']);
  });

  it('look-alikes are none: numbers outside the box, with words between, on two lines, a line allowed', () => {
    for (const t of ['at 100 80 -50', '100 blocks, 64 dug, -50 left', '100 64\n-50', 'v100 64 -50', 'a table of 100 64 -50 kinds']) expect(findPrivate(t, LIST), t).toEqual([]);
  });

  describe('on a repository', () => {
    let dir = '';
    const run = (cmd: string, args: string[], input?: string) => spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', input, env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'none'), GIT_CONFIG_SYSTEM: join(dir, 'none') } });
    const git = (...a: string[]) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]);
    const check = (args: string[], input?: string) => run(process.execPath, [SCRIPT, ...args], input);
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'private-'));
      git('init', '-q', '-b', 'main');
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('no list: nothing checked; with one: a staged file, a message and a pushed commit fail, a clean one passes', () => {
      writeFileSync(join(dir, 'a.md'), 'home is at 100 64 -50\n');
      git('add', 'a.md');
      writeFileSync(join(dir, '.git', 'MSG'), 'walk home\n');
      expect(check(['--commit', '.git/MSG'])).toMatchObject({ status: 0, stdout: expect.stringContaining('nothing checked') as string });
      writeFileSync(join(dir, '.git', 'private.json'), JSON.stringify(LIST));
      expect(check(['--commit', '.git/MSG'])).toMatchObject({ status: 1, stderr: expect.stringContaining('a.md: home') as string });
      git('commit', '-q', '-m', 'one');
      writeFileSync(join(dir, 'a.md'), 'home is at home\n');
      git('commit', '-q', '-am', 'two');
      const head = git('rev-parse', 'HEAD').stdout.trim();
      const first = git('rev-parse', 'HEAD~1').stdout.trim();
      const zero = '0'.repeat(40);
      // the place is gone from the files but still in the first commit: a push of both sends it
      expect(check(['--push'], `refs/heads/main ${head} refs/heads/main ${zero}\n`).status).toBe(1);
      expect(check(['--push'], `refs/heads/main ${head} refs/heads/main ${first}\n`)).toMatchObject({ status: 0, stdout: expect.stringContaining('ok') as string });
      writeFileSync(join(dir, '.git', 'MSG'), 'the walk from 100 64 -50\n# a comment 100 64 -50\n');
      expect(check(['--commit', '.git/MSG'])).toMatchObject({ status: 1, stderr: expect.stringContaining('1 private') as string });
    });
  });
});
