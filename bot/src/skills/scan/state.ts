// Track SC1: what a teleport scan keeps on disk while the bot is a spectator (plan.ts ScanSave), so a disconnect, a
// restart or a crash in the middle always puts it back: its start and its game mode. `<config dir>/scan/<server>.json`
// (BEDROCKBOT_SCAN_DIR overrides the folder), written atomically (a temporary file, then a rename); without a config
// folder it lives in memory only. The file is there exactly while the bot may be a spectator for a scan.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { waypointsLocation } from '../../waypoints/store.ts';
import type { ModeWord, ScanSave } from './plan.ts';

/** The file of a server's scan state (undefined: no config folder, memory only). */
export function scanFile(values: Readonly<Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!values) return undefined;
  const loc = waypointsLocation(values, env);
  const name = `${loc.server.replace(/[^\w.-]/g, '_')}.json`;
  if (env.BEDROCKBOT_SCAN_DIR) return join(env.BEDROCKBOT_SCAN_DIR, name);
  return loc.file ? join(dirname(dirname(loc.file)), 'scan', name) : undefined;
}

const MODES: readonly ModeWord[] = ['survival', 'creative', 'adventure'];
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A scan save read back, or undefined when it is none. */
export function parseScanSave(v: unknown): ScanSave | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const start = o.start as Record<string, unknown> | null | undefined;
  if (o.v !== 1 || typeof start !== 'object' || start === null) return undefined;
  const { x, y, z } = start;
  if (!isNum(x) || !isNum(y) || !isNum(z)) return undefined;
  const mode = MODES.find((m) => m === o.mode);
  if (!mode) return undefined;
  return { v: 1, start: { x, y, z }, mode, at: isNum(o.at) ? o.at : 0, what: typeof o.what === 'string' ? o.what : '' };
}

/** The scan state: on disk when there is a file, else in memory. */
export class ScanStore {
  private readonly file: string | undefined;
  private mem: ScanSave | undefined;
  private readonly warn: (m: string) => void;

  constructor(file: string | undefined, warn: (m: string) => void = () => undefined) {
    this.file = file;
    this.warn = warn;
  }

  read(): ScanSave | undefined {
    if (!this.file) return this.mem;
    try {
      return parseScanSave(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return undefined;
    }
  }

  write(s: ScanSave): void {
    this.mem = s;
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      this.warn(`scan: the state was not written (${e instanceof Error ? e.message : String(e)}): only memory knows the way back`);
    }
  }

  clear(): void {
    this.mem = undefined;
    if (!this.file) return;
    try {
      rmSync(this.file, { force: true });
    } catch (e) {
      this.warn(`scan: the state file was not removed (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}
