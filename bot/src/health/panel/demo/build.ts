// The try-it page (docs/dev/panel-demo.md): the real control panel as static files that play a recorded session, for a
// file host or a sub-path (GitHub Pages under /BedrockBot/). Node only.
//
//   pnpm demo:build [--out dist/panel-demo] [--fixture <file.json.gz>] [--readme <url>]
//
// The page is the panel's own: renderPanelPage over the recorded state, the browser modules type-stripped as the bot
// strips them (assets.ts), three.js from the installed package for Designs. What changes on the way:
// - every module is a .js file (a file host serves .ts as video) and imports .js;
// - the page's few root URLs that are not a fetch (the three.js import, a reload to `/`) are made relative;
// - notifications are off (no bot to tell anything);
// - backend.ts and the fixture load before the panel's modules and answer its fetches and its stream;
// - a banner says it is a demo, and a Content-Security-Policy keeps every request on the page's own origin.
// No game art goes in: the recorded state says the server has no icons, so the page draws its own glyphs.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { ClientModules, ENTRY_MODULE, loadClientModules, stripModule } from '../assets.ts';
import { renderPanelPage } from '../page.ts';
import { THREE_FILES, THREE_VERSION } from '../shared.ts';
import type { PanelState } from '../state.ts';
import { threeDir } from '../vendor.ts';
import type { DemoFixture } from './backend.ts';

const HERE = import.meta.dirname;
export const DEMO_FIXTURE = join(HERE, 'fixture.json.gz');
export const BANNER_TEXT = 'Demo: a recorded session, nothing you do here reaches a bot';
/** The page's own policy: scripts, styles, images and connections from its own origin only (inline: the theme boot, the JSON). */
export const DEMO_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** One text change the build makes to a stripped module: it must match exactly `n` times, or the build stops. */
interface Rewrite {
  file: string;
  from: string;
  to: string;
  n: number;
}

/** The changes, each checked: a panel change that moves one of these fails the build and its test, never silently. */
export const REWRITES: Rewrite[] = [
  // the one dynamic import: /vendor/... from the demo's own folder (boot.js is ui/<hash>/client/boot.js)
  { file: 'client/boot.ts', from: '? import(url)', to: "? import(new URL('../../..' + url, import.meta.url).href)", n: 1 },
  // no notifications and no service worker in the demo
  { file: 'client/boot.ts', from: 'const secure = g.isSecureContext === true;', to: 'const secure = false;', n: 1 },
  // a reload goes to the demo's own page, not the host's root
  { file: 'client/main.ts', from: "env.location.href = '/';", to: "env.location.href = './';", n: 2 },
  { file: 'client/transport.ts', from: "env.location.href = '/';", to: "env.location.href = './';", n: 1 },
  { file: 'client/access.ts', from: "env.location.href = '/';", to: "env.location.href = './';", n: 1 },
];

const count = (s: string, part: string): number => s.split(part).length - 1;

/** The page's links to the bot's own pages (the chest list's JSON, the debug map): kept in the demo's folder. */
export const PAGE_LINKS: [string, string][] = [
  ['href="/api/chests"', 'href="#"'],
  ['href="/map" target="_blank" rel="noopener"', 'href="#" title="not in the demo"'],
];

/** A stripped module as the demo serves it: .js imports and the checked rewrites. */
export function demoModule(path: string, code: string): string {
  let out = code.replace(/(\bfrom\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3').replace(/(^\s*import\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/gm, '$1$2.js$3');
  for (const r of REWRITES) {
    if (r.file !== path) continue;
    const n = count(out, r.from);
    if (n !== r.n) throw new Error(`demo build: ${path}: "${r.from}" found ${n} times, expected ${r.n} (the panel changed: update REWRITES in demo/build.ts)`);
    out = out.split(r.from).join(r.to);
  }
  return out;
}

/** The README link of the banner: the GitHub repository of `origin`, else none. */
export function readmeUrl(): string | undefined {
  try {
    const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], { cwd: HERE, encoding: 'utf8' }).trim();
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(url);
    return m ? `https://github.com/${m[1]}/${m[2]}#readme` : undefined;
  } catch {
    return undefined;
  }
}

const BANNER_CSS = `.demo-banner{position:fixed;top:0;left:0;right:0;height:24px;z-index:50;display:flex;align-items:center;justify-content:center;gap:10px;font:12px/24px system-ui,sans-serif;background:#7a4f00;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 8px}.demo-banner a{color:#fff;text-decoration:underline}.app{margin-top:24px;height:calc(100vh - 24px);height:calc(100dvh - 24px)}`;

/** The page: the panel's own markup with the demo's policy, banner and backend. */
export function demoPage(fx: DemoFixture, hash: string, urls: string[], readme?: string): string {
  const rel = (u: string): string => `./ui/${hash}/${u.replace(/\.ts$/, '.js')}`;
  const entry = rel(ENTRY_MODULE);
  let html = renderPanelPage(fx.page as unknown as PanelState, { entry, preload: urls.map(rel) }, 'owner');
  const put = (at: string, text: string, before = true): void => {
    if (count(html, at) !== 1) throw new Error(`demo build: the page has ${count(html, at)} of "${at}"`);
    html = html.replace(at, before ? `${text}${at}` : `${at}${text}`);
  };
  // the page's two links to the bot's own pages: nothing to open in the demo
  for (const [from, to] of PAGE_LINKS) {
    if (count(html, from) !== 1) throw new Error(`demo build: the page has ${count(html, from)} of "${from}" (the panel changed: update PAGE_LINKS in demo/build.ts)`);
    html = html.replace(from, to);
  }
  put('<meta charset="utf-8">', `\n<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}">\n<link rel="icon" href="data:,">`, false);
  html = html.replace('<title>BedrockBot panel</title>', '<title>BedrockBot panel (demo)</title>');
  put('</head>', `<style>${BANNER_CSS}</style>\n`);
  const body = /<body[^>]*>/.exec(html)![0];
  put(body, `\n<div class="demo-banner" role="note" id="demo-banner"><span>${BANNER_TEXT}</span>${readme ? `<a href="${readme}" target="_blank" rel="noopener noreferrer">README</a>` : ''}</div>`, false);
  put(`<script type="module" src="${entry}"></script>`, `<script src="./demo/fixture.js"></script>\n<script type="module" src="./ui/${hash}/demo/backend.js"></script>\n`);
  return html;
}

export interface BuildResult {
  out: string;
  hash: string;
  files: Map<string, number>;
}

/** Build the demo into `out` (emptied first). */
export function buildDemo(o: { out: string; fixture?: string; readme?: string | undefined }): BuildResult {
  const fx = JSON.parse(gunzipSync(readFileSync(o.fixture ?? DEMO_FIXTURE)).toString('utf8')) as DemoFixture;
  const mods = loadClientModules();
  const cm = new ClientModules(mods);
  const files = new Map<string, number>();
  const write = (rel: string, body: string | Buffer): void => {
    const p = join(o.out, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
    files.set(rel, Buffer.byteLength(body));
  };
  rmSync(o.out, { recursive: true, force: true });
  for (const m of mods) write(`ui/${cm.hash}/${m.path.replace(/\.ts$/, '.js')}`, demoModule(m.path, m.code));
  write(`ui/${cm.hash}/demo/backend.js`, demoModule('demo/backend.ts', stripModule(readFileSync(join(HERE, 'backend.ts'), 'utf8'))));
  write('demo/fixture.js', `globalThis.__BB_DEMO__ = ${JSON.stringify(fx)};\n`);
  write('index.html', demoPage(fx, cm.hash, cm.urls().map((u) => u.replace(/^\/ui\/[\w-]+\//, '')), o.readme));
  const three = threeDir();
  if (!three) throw new Error('demo build: three.js is not installed (pnpm install)');
  for (const f of THREE_FILES) {
    const to = join(o.out, 'vendor', `three-${THREE_VERSION}`, f);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(three, f), to);
    files.set(`vendor/three-${THREE_VERSION}/${f}`, readFileSync(to).length);
  }
  const license = join(three, '..', 'LICENSE');
  if (existsSync(license)) copyFileSync(license, join(o.out, 'vendor', `three-${THREE_VERSION}`, 'LICENSE'));
  write('.nojekyll', '');
  return { out: o.out, hash: cm.hash, files };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: 'string', default: 'dist/panel-demo' }, fixture: { type: 'string' }, readme: { type: 'string' } } });
  const out = resolve(values.out);
  const r = buildDemo({ out, ...(values.fixture ? { fixture: resolve(values.fixture) } : {}), readme: values.readme ?? readmeUrl() });
  let total = 0;
  for (const n of r.files.values()) total += n;
  console.log(`demo: ${r.files.size} files, ${total} bytes in ${out} (open index.html from any static file host; the modules need http, not file://)`);
}
