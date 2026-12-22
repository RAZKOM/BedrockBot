// deploy/launchd/logs.sh: what it does with the log. It is a shell script, so this runs where there is a shell to run it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../../deploy/launchd/logs.sh', import.meta.url));

describe.skipIf(process.platform === 'win32')('logs.sh run', () => {
  let dir: string;
  let log: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bot-logs-'));
    log = join(dir, 'realm-console.log');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const run = (max: number) => spawnSync('sh', [SCRIPT, 'run', log], { env: { ...process.env, BEDROCKBOT_LOG_MAX: String(max) }, encoding: 'utf8' });
  const packed = (n: number) => gunzipSync(readFileSync(`${log}.${n}.gz`)).toString();

  it('leaves a small log alone', () => {
    writeFileSync(log, 'one line\n');
    expect(run(100).status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('one line\n');
    expect(readdirSync(dir)).toEqual(['realm-console.log']);
  });

  it('packs a big one, empties it in place and keeps the newest four', () => {
    for (let n = 1; n <= 6; n++) {
      writeFileSync(log, `round ${n}\n`);
      expect(run(5).status).toBe(0);
      expect(readFileSync(log, 'utf8')).toBe('');
    }
    expect([1, 2, 3, 4].map(packed)).toEqual(['round 6\n', 'round 5\n', 'round 4\n', 'round 3\n']);
    expect(readdirSync(dir)).toHaveLength(5);
  });
});
