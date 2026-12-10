// Where designs and their spend are kept (docs/dev/design.md "Files", decision 0170): one JSON file a design in the
// designs folder (`<config dir>/build/designs/<name>.json`, formats/index.ts designDir), a JSON layer file the builder
// reads like any other with the design's place in the world beside it; and the month's spend in `design-spend.json`
// beside the folder, counted from each call's usage (every call: a refused or cut answer costs too).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DESIGN_NAME_RE, isDesignFile, type DesignFile } from './answer.ts';

/** A design file's path (the name checked: no path can come from an answer). */
export function designPath(dir: string, name: string): string {
  if (!DESIGN_NAME_RE.test(name)) throw new Error(`"${name.slice(0, 40)}" is no design name (lower case letters, digits and _)`);
  return join(dir, `${name}.json`);
}

function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  renameSync(tmp, file);
}

/** A name no design and no structure file has yet (`hut`, `hut_2`, ...): `taken` says whether a name is used. */
export function freeName(want: string, taken: (name: string) => boolean): string {
  const base = (DESIGN_NAME_RE.test(want) ? want : want.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+/, '').slice(0, 36)) || 'design';
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const n = `${base.slice(0, 36)}_${i}`;
    if (!taken(n)) return n;
  }
  return `${base.slice(0, 30)}_${Date.now() % 1_000_000}`;
}

export function saveDesign(dir: string, d: DesignFile): string {
  const file = designPath(dir, d.name);
  writeJson(file, d);
  return file;
}

export function loadDesign(dir: string, name: string): DesignFile | undefined {
  let file: string;
  try {
    file = designPath(dir, name);
  } catch {
    return undefined;
  }
  if (!existsSync(file)) return undefined;
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return isDesignFile(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Every design in the folder, the newest first. */
export function listDesigns(dir: string): DesignFile[] {
  if (!existsSync(dir)) return [];
  const out: DesignFile[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const d = loadDesign(dir, f.slice(0, -5));
    if (d) out.push(d);
  }
  return out.sort((a, b) => b.created.localeCompare(a.created) || a.name.localeCompare(b.name));
}

/** Remove a design and its versions (versions.ts); false when there is none of that name. */
export function forgetDesign(dir: string, name: string): boolean {
  if (!loadDesign(dir, name)) return false;
  rmSync(designPath(dir, name), { force: true });
  rmSync(join(dir, 'versions', name), { recursive: true, force: true });
  return true;
}

// ---- the month's spend ------------------------------------------------------------------------------------------

/** The spend file beside the designs folder. */
export function spendFile(dir: string): string {
  return join(dirname(dir), 'design-spend.json');
}

/** `2026-12` (UTC, the Claude Console's month). */
export function monthKey(t: number): string {
  return new Date(t).toISOString().slice(0, 7);
}

interface MonthData {
  usd: number;
  calls: number;
  /** decision 0170 addendum 3: the same by model (a month written before has none). */
  models?: Record<string, { usd: number; calls: number }>;
}

interface SpendData {
  months: Record<string, MonthData>;
}

function readSpendData(file: string): SpendData {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<SpendData>;
    return { months: v.months && typeof v.months === 'object' ? v.months : {} };
  } catch {
    return { months: {} };
  }
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** What designs cost this month (UTC) and how many calls. */
export function monthSpend(file: string, now: number): { usd: number; calls: number } {
  const m = readSpendData(file).months[monthKey(now)];
  return { usd: n(m?.usd), calls: n(m?.calls) };
}

/**
 * This month's spend by model, the dearest first (calls counted before models were: `unknown`, so the parts add up to
 * the month's whole).
 */
export function monthByModel(file: string, now: number): { model: string; usd: number; calls: number }[] {
  const m = readSpendData(file).months[monthKey(now)];
  if (!m) return [];
  const out = Object.entries(m.models && typeof m.models === 'object' ? m.models : {}).map(([model, v]) => ({ model, usd: n(v?.usd), calls: n(v?.calls) }));
  const usd = n(m.usd) - out.reduce((s, o) => s + o.usd, 0);
  const calls = n(m.calls) - out.reduce((s, o) => s + o.calls, 0);
  if (calls > 0) out.push({ model: 'unknown', usd: Math.max(0, usd), calls });
  return out.sort((a, b) => b.usd - a.usd || a.model.localeCompare(b.model));
}

/** Count a call's cost in this month's spend (and in its model's, when it is said). */
export function addSpend(file: string, usd: number, now: number, model?: string): { usd: number; calls: number } {
  const d = readSpendData(file);
  const k = monthKey(now);
  const m = d.months[k] ?? { usd: 0, calls: 0 };
  const add = Math.max(0, usd);
  const next: MonthData = { ...m, usd: n(m.usd) + add, calls: n(m.calls) + 1 };
  if (model) {
    const models = { ...(m.models ?? {}) };
    const was = models[model];
    models[model] = { usd: n(was?.usd) + add, calls: n(was?.calls) + 1 };
    next.models = models;
  }
  d.months[k] = next;
  writeJson(file, d);
  return { usd: next.usd, calls: next.calls };
}
