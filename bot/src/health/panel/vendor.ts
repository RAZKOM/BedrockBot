// The panel's one outside library (docs/panel.md "Designs", decision 0061 addendum): three.js (MIT), a dependency of the
// bot package, served from the installed package's own ES module files, never from a CDN and never copied into the
// repository. The page loads it only when the Designs screen opens (client/boot.ts `vendor`, the one dynamic import
// of the page), so a page that never opens Designs never fetches it:
//
//   GET /vendor/three-<version>/three.module.js   the module the page imports
//   GET /vendor/three-<version>/three.core.js     the module it imports in turn (`./three.core.js`)
//
// Read and gzipped once on the first request, kept in memory; immutable (the version is in the path). Other files of
// the package are not served.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { HealthRoute } from '../map/routes.ts';
import { THREE_DIR, THREE_FILES, THREE_VERSION, VENDOR_PREFIX } from './shared.ts';

interface VendorFile {
  body: Buffer;
  gz: Buffer;
}

/** The folder of the installed three.js build (`.../node_modules/three/build`), undefined when it is not installed. */
export function threeDir(): string | undefined {
  try {
    return dirname(fileURLToPath(import.meta.resolve('three')));
  } catch {
    return undefined;
  }
}

/** The installed three.js's version (its package.json), undefined when it is not installed. */
export function installedThreeVersion(dir = threeDir()): string | undefined {
  if (!dir) return undefined;
  try {
    const v = (JSON.parse(readFileSync(join(dir, '..', 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Read and gzip the served files (throws when the package or a file is missing). */
export function loadThree(dir = threeDir()): Map<string, VendorFile> {
  if (!dir) throw new Error('three.js is not installed (pnpm install)');
  const out = new Map<string, VendorFile>();
  for (const f of THREE_FILES) {
    const body = readFileSync(join(dir, f));
    out.set(f, { body, gz: gzipSync(body, { level: 9 }) });
  }
  return out;
}

export function vendorRoute(o: { dir?: string | undefined } = {}): HealthRoute {
  let files: Map<string, VendorFile> | undefined;
  let failed: string | undefined;
  const prefix = THREE_DIR;
  const etag = `"three-${THREE_VERSION}"`;
  return (path, req, res) => {
    if (!path.startsWith(VENDOR_PREFIX)) return false;
    const method = req.method ?? 'GET';
    const json = (status: number, error: string): void => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(method === 'HEAD' ? undefined : `${JSON.stringify({ error })}\n`);
    };
    if (method !== 'GET' && method !== 'HEAD') {
      json(405, 'GET only');
      return true;
    }
    const name = path.startsWith(prefix) ? path.slice(prefix.length) : '';
    if (!(THREE_FILES as readonly string[]).includes(name)) {
      json(404, 'no such file');
      return true;
    }
    if (!files && !failed) {
      try {
        files = loadThree(o.dir ?? threeDir());
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
      }
    }
    const f = files?.get(name);
    if (!f) {
      json(503, failed ?? 'not loaded');
      return true;
    }
    const head = { 'cache-control': 'private, max-age=31536000, immutable', etag, 'x-content-type-options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, head);
      res.end();
      return true;
    }
    const zip = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    const out = zip ? f.gz : f.body;
    res.writeHead(200, { ...head, 'content-type': 'text/javascript; charset=utf-8', 'content-length': out.length, vary: 'accept-encoding', ...(zip ? { 'content-encoding': 'gzip' } : {}) });
    res.end(method === 'HEAD' ? undefined : out);
    return true;
  };
}
