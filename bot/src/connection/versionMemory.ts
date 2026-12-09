// The game version that joined a server last time, kept per server so the next start tries it first (no refused
// login on a Realm that has moved past the preferred version). docs/dev/versions.md "One build, two protocols".
//
//   const file = joinedVersionFile(values);              // <config dir>/versions/<server>.json, or undefined
//   new Connection({ ..., lastJoined: loadJoinedVersion(file), onJoined: (v) => saveJoinedVersion(file, v) });
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { waypointsLocation } from '../waypoints/store.ts';

interface JoinedFile {
  v: 1;
  version: string;
  /** ISO time of the join. */
  at: string;
}

/** Where the version that joined is kept: <config dir>/versions/<server>.json (beside waypoints/ and queue/), or nowhere (--no-config). */
export function joinedVersionFile(values: Readonly<Record<string, unknown>> | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!values) return undefined;
  const loc = waypointsLocation(values, env);
  const name = `${loc.server.replace(/[^\w.-]/g, '_')}.json`;
  return loc.file ? join(dirname(dirname(loc.file)), 'versions', basename(name)) : undefined;
}

/** The version that joined last time, or undefined (no file, unreadable: logged, the configured order is used). */
export function loadJoinedVersion(file: string | undefined, warn: (m: string) => void = () => undefined): string | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<JoinedFile>;
    if (d?.v === 1 && typeof d.version === 'string' && d.version !== '') return d.version;
    warn(`versions: ${file} is not a joined-version file (v 1): the configured version goes first`);
  } catch (e) {
    warn(`versions: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): the configured version goes first`);
  }
  return undefined;
}

/** Keeps `version` as the one that joined (atomically: a temp file, then a rename); unchanged content is not rewritten. */
export function saveJoinedVersion(file: string | undefined, version: string, now: Date = new Date()): void {
  if (!file) return;
  if (loadJoinedVersion(file) === version) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const d: JoinedFile = { v: 1, version, at: now.toISOString() };
  writeFileSync(tmp, `${JSON.stringify(d)}\n`);
  renameSync(tmp, file);
}
