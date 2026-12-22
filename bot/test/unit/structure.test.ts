import { readFileSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';

// The shape of the source, as numbers that may only go down. A change that lowers one lowers its limit here in the same
// commit; one that raises a number puts code in the wrong place: move it, do not raise the limit.
const LIMITS = {
  codeLines: 195_900,
  filesOver800: 38,
  importChatFromOutside: 28,
  weakMaps: 96,
  filesInCycles: 31,
  trackTags: 6724,
  testsReadingSource: 41,
};

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [`${dir}/${e.name}`] : []));

interface Source {
  code: number;
  text: string;
  /** Files it needs when it runs (not `import type`). */
  needs: Set<string>;
  /** All files it names, types too. */
  names: Set<string>;
}

function read(file: string): Source {
  const text = readFileSync(file, 'utf8');
  let code = 0;
  let block = false;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    if (block) block = !l.includes('*/');
    else if (l.startsWith('/*')) block = !l.includes('*/');
    else if (l && !l.startsWith('//')) code++;
  }
  const needs = new Set<string>();
  const names = new Set<string>();
  for (const m of text.matchAll(/^(?:import|export)\s+(type\s+)?([^'"]*?)from\s+'(\.[^']+)'/gms)) {
    const to = posix.normalize(posix.join(posix.dirname(file), m[3]!));
    names.add(to);
    const list = m[2]!.includes('{') ? m[2]!.replace(/[{}]/g, '').split(',').map((x) => x.trim()).filter(Boolean) : ['*'];
    if (!m[1] && !list.every((x) => x.startsWith('type '))) needs.add(to);
  }
  return { code, text, needs, names };
}

/** Files that need each other in a circle (Tarjan). */
function inCycles(files: ReadonlyMap<string, Source>): string[] {
  const at = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const out: string[] = [];
  const visit = (v: string): void => {
    at.set(v, at.size);
    low.set(v, at.get(v)!);
    stack.push(v);
    for (const w of files.get(v)!.needs) {
      if (!files.has(w)) continue;
      if (!at.has(w)) visit(w);
      if (stack.includes(w)) low.set(v, Math.min(low.get(v)!, low.get(w)!));
    }
    if (low.get(v) !== at.get(v)) return;
    const ring = stack.splice(stack.indexOf(v));
    if (ring.length > 1) out.push(...ring);
  };
  for (const f of files.keys()) if (!at.has(f)) visit(f);
  return out;
}

const src = new Map(walk('src').map((f) => [f, read(f)]));
const all = [...src.values()];
const total = (re: RegExp): number => all.reduce((n, s) => n + (s.text.match(re)?.length ?? 0), 0);

const now: Record<keyof typeof LIMITS, number> = {
  codeLines: all.reduce((n, s) => n + s.code, 0),
  filesOver800: all.filter((s) => s.code > 800).length,
  importChatFromOutside: [...src].filter(([f, s]) => !f.startsWith('src/chat/') && [...s.names].some((n) => n.startsWith('src/chat/'))).length,
  weakMaps: total(/new WeakMap\b/g),
  filesInCycles: inCycles(src).length,
  trackTags: total(/\bTrack [A-Z]+\d/g),
  testsReadingSource: walk('test').filter((f) => /readFileSync\([^)]*src\//.test(readFileSync(f, 'utf8'))).length,
};

describe('the shape of the source', () => {
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    it(`${key} does not grow`, () => {
      expect(now[key], `${key} grew: put the code where it belongs instead of raising the limit`).toBeLessThanOrEqual(LIMITS[key]);
      // codeLines moves with every commit; the others are lowered by hand as soon as they fall
      if (key !== 'codeLines') expect(now[key], `${key} fell: lower its limit to ${now[key]}`).toBe(LIMITS[key]);
    });
  }

  it('core knows nothing of what is built on it', () => {
    const above = [...src].filter(([f]) => f.startsWith('src/core/')).flatMap(([f, s]) => [...s.names].filter((n) => !/^src\/(core|connection)\//.test(n)).map((n) => `${f} -> ${n}`));
    expect(above).toEqual([]);
  });
});
