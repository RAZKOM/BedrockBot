// Track PV1 (docs/dev/design.md "The panel's heavy work"): the Designs screen's heavy work off the main thread. This
// same file started as a `worker_threads` Worker with `workerData.bedrockbotDesigns` reads a design's files, lays out its
// 3D view (designs.ts designView), counts its need on a snapshot of the cells it reads (need.ts designNeedNow) and
// writes the view's answer (packed, JSON, gzipped). `DesignsWorker` on the main thread sends the requests and resolves
// them; the main thread keeps only what reads the bot's state: the world snapshot (in slices), the builder's bill of the
// need, the colours and the textures. Before (DEMO1 on the Realm): a house's bill took 20 s on the main thread (the craft
// chain, fixed in chain.ts) and a castle's view a second; the Realm dropped the bot four times in a row.
import { gzipSync } from 'node:zlib';
import { isMainThread, parentPort, workerData, type MessagePort, type Worker } from 'node:worker_threads';
import { silentLogger, type Logger } from '../../log.ts';
import { startWorker } from '../../threads.ts'; // decision 0089: the wasm code GC guard
import type { DesignFile } from '../../skills/build/design/answer.ts';
import { designNeedAll, designNeedNow, designParts, partCells, snapshotReader, type CellSnapshot, type DesignParts } from '../../skills/build/design/need.ts';
import { listVersions, loadSite, loadVersion, revOf } from '../../skills/build/design/versions.ts';
import { blockId } from '../../skills/build/types.ts';
import { designView, kindOrigin, packView, type DesignBillView, type DesignView } from './designs.ts';

/** One design's version as a request names it: the folder, the name, the version (none: the current) and its stamp. */
export interface DesignSpec {
  dir: string;
  name: string;
  rev?: number;
  /** Changes when the design's file does (DesignsLive.stamp): what the worker kept for another stamp is read again. */
  stamp: string;
}

/** A view kind as the main thread colours and textures it. */
export interface WorkerKind {
  name: string;
  n: string;
  s?: Readonly<Record<string, unknown>>;
  b: number[];
}

export interface ViewHead {
  rev: number;
  kinds: WorkerKind[];
  /** The names the art's colours are loaded for (the legend's, the site work's, the kept ground's). */
  art: string[];
}

export interface ViewExtra {
  bill: string;
  bom: DesignBillView | null;
  tex?: DesignView['tex'];
}

export interface WireNeed {
  rev: number;
  need: [string, number][];
  blocksOf: [string, string[]][];
}

type Request =
  | { op: 'cells'; spec: DesignSpec }
  | { op: 'need'; spec: DesignSpec; snap: CellSnapshot }
  | { op: 'needAll'; spec: DesignSpec }
  | { op: 'view'; spec: DesignSpec }
  | { op: 'body'; spec: DesignSpec; colours: number[]; extra: ViewExtra; plain: boolean };

interface Answer {
  id: number;
  error?: string;
  missing?: string;
  value?: unknown;
}

/** A design's version kept by the worker (its file, its blocks, its view without the bill). */
interface Kept {
  d: DesignFile;
  parts?: DesignParts;
  view?: DesignView;
}

/** Versions the worker keeps (a 256-across design's blocks are tens of MB). */
const KEEP = 2;

/** The worker side: one request at a time, in order. */
export class DesignsWork {
  private readonly kept = new Map<string, Kept>();

  private keyOf(s: DesignSpec): string {
    return `${s.dir}|${s.name}|${s.rev ?? ''}|${s.stamp}`;
  }

  /** The version a spec names, or why there is none (`no design x`, `x has no version 3`). */
  version(s: DesignSpec): Kept | string {
    const k = this.keyOf(s);
    const hit = this.kept.get(k);
    if (hit) {
      this.kept.delete(k);
      this.kept.set(k, hit);
      return hit;
    }
    const cur = listVersions(s.dir, s.name);
    if (!cur.length) return `no design ${s.name}`;
    const rev = s.rev ?? cur.find((v) => v.current)?.rev ?? cur[cur.length - 1]!.rev;
    const d = loadVersion(s.dir, s.name, rev);
    if (!d) return `${s.name} has no version ${rev}`;
    const v: Kept = { d };
    this.kept.set(k, v);
    while (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value!);
    return v;
  }

  private parts(v: Kept): DesignParts {
    return (v.parts ??= designParts(v.d));
  }

  private view(s: DesignSpec, v: Kept): DesignView {
    return (v.view ??= designView(s.dir, v.d, '', undefined, null));
  }

  /** One request's answer and what it transfers. */
  run(m: Request): { value?: unknown; missing?: string; transfer?: ArrayBuffer[] } {
    const v = this.version(m.spec);
    if (typeof v === 'string') return { missing: v };
    const rev = revOf(v.d);
    switch (m.op) {
      case 'cells': {
        const cells = partCells(this.parts(v));
        return { value: { rev, cells }, transfer: [cells.buffer as ArrayBuffer] };
      }
      case 'need':
        return { value: wireNeed(rev, designNeedNow(snapshotReader(m.snap), this.parts(v))) };
      case 'needAll':
        return { value: wireNeed(rev, designNeedAll(v.d, this.parts(v))) };
      case 'view': {
        const view = this.view(m.spec, v);
        const head: ViewHead = { rev, kinds: view.kinds.map((k) => ({ name: kindOrigin(k).name, n: k.n, ...(kindOrigin(k).states ? { s: kindOrigin(k).states! } : {}), b: k.b })), art: artNames(m.spec.dir, v.d) };
        return { value: head };
      }
      case 'body': {
        const view = this.view(m.spec, v);
        const full: DesignView = { ...view, kinds: view.kinds.map((k, i) => ({ ...k, c: m.colours[i] ?? k.c })), bill: m.extra.bill, bom: m.extra.bom, ...(m.extra.tex ? { tex: m.extra.tex } : {}) };
        if (m.plain) return { value: full };
        const raw = Buffer.from(`${JSON.stringify(packView(full))}\n`, 'utf8');
        const zip = gzipSync(raw, { level: 6 });
        const a = new Uint8Array(raw);
        const z = new Uint8Array(zip);
        return { value: { raw: a, zip: z }, transfer: [a.buffer, z.buffer] };
      }
    }
  }
}

const wireNeed = (rev: number, n: { need: Map<string, number>; blocksOf: Map<string, string[]> }): WireNeed => ({ rev, need: [...n.need], blocksOf: [...n.blocksOf] });

/** The names whose colours a view reads (DesignsLive's art before PV1: the legend, the site work, the kept ground). */
function artNames(dir: string, d: DesignFile): string[] {
  const names = new Set<string>();
  for (const v of Object.values(d.legend)) names.add(blockId(typeof v === 'string' ? v : v.name));
  for (const g of d.site) names.add(blockId(typeof g.block === 'string' ? g.block : g.block.name));
  const snap = loadSite(dir, d.name, d.slice);
  for (const [n] of snap?.kinds ?? []) names.add(blockId(n));
  return [...names];
}

/** A design that is not there (or has no such version): the route's 404. */
export class DesignMissing extends Error {}

/** The main-thread client: one worker, started on the first request, ended after IDLE_MS without one. */
export class DesignsWorker {
  /** An idle worker ends after this long (what it keeps is let go; the next request starts one again). */
  static readonly IDLE_MS = 60_000;
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly log: Logger;
  private readonly spawn: () => Worker;
  private idle: NodeJS.Timeout | undefined;
  private stopped = false;
  readonly stats = { started: 0, requests: 0 };

  constructor(o: { spawn?: () => Worker; log?: Logger } = {}) {
    this.log = o.log ?? silentLogger;
    this.spawn = o.spawn ?? (() => startWorker(new URL(import.meta.url), { workerData: { bedrockbotDesigns: true }, name: 'designs' }));
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = this.spawn();
    this.stats.started++;
    w.on('message', (m: Answer) => {
      const p = this.waiting.get(m.id);
      if (!p) return;
      this.waiting.delete(m.id);
      if (m.missing !== undefined) p.reject(new DesignMissing(m.missing));
      else if (m.error !== undefined) p.reject(new Error(m.error));
      else p.resolve(m.value);
      this.arm();
    });
    w.on('error', (e: Error) => {
      this.log.warn(`designs worker crashed: ${e.message}`);
      this.fail(e);
      if (this.worker === w) this.worker = undefined;
    });
    w.on('exit', () => {
      this.fail(new Error('designs worker exited'));
      if (this.worker === w) this.worker = undefined;
    });
    (w as { unref?: () => void }).unref?.();
    this.worker = w;
    return w;
  }

  /** End the worker after IDLE_MS with nothing asked. */
  private arm(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    if (this.waiting.size) return;
    this.idle = setTimeout(() => {
      this.idle = undefined;
      if (this.waiting.size || !this.worker) return;
      const w = this.worker;
      this.worker = undefined;
      void w.terminate();
    }, DesignsWorker.IDLE_MS);
    this.idle.unref?.();
  }

  private fail(e: Error): void {
    for (const p of this.waiting.values()) p.reject(e);
    this.waiting.clear();
  }

  private ask<T>(m: Request, transfer: ArrayBuffer[] = []): Promise<T> {
    if (this.stopped) return Promise.reject(new Error('designs worker stopped'));
    const id = this.nextId++;
    this.stats.requests++;
    const w = this.ensure();
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      w.postMessage({ id, ...m }, transfer);
    });
  }

  /** Every cell the design's need reads, x y z a cell. */
  cells(spec: DesignSpec): Promise<{ rev: number; cells: Int32Array }> {
    return this.ask({ op: 'cells', spec });
  }

  /** The need on a snapshot of those cells (its arrays are transferred). */
  need(spec: DesignSpec, snap: CellSnapshot): Promise<WireNeed> {
    return this.ask({ op: 'need', spec, snap }, [snap.cells.buffer as ArrayBuffer, snap.idx.buffer as ArrayBuffer]);
  }

  /** The need without a world (no builder): every cell. */
  needAll(spec: DesignSpec): Promise<WireNeed> {
    return this.ask({ op: 'needAll', spec });
  }

  /** The view's kinds (to colour and texture) and the art's names. */
  view(spec: DesignSpec): Promise<ViewHead> {
    return this.ask({ op: 'view', spec });
  }

  /** The view's answer: packed JSON and gzipped. */
  body(spec: DesignSpec, colours: number[], extra: ViewExtra): Promise<{ raw: Uint8Array; zip: Uint8Array }> {
    return this.ask({ op: 'body', spec, colours, extra, plain: false });
  }

  /** The view itself, unpacked (the tests read it). */
  plain(spec: DesignSpec, colours: number[], extra: ViewExtra): Promise<DesignView> {
    return this.ask({ op: 'body', spec, colours, extra, plain: true });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    const w = this.worker;
    this.worker = undefined;
    this.fail(new Error('designs worker stopped'));
    if (w) await w.terminate();
  }
}

/** The worker's loop. */
export function runDesignsWorker(port: MessagePort): void {
  const work = new DesignsWork();
  port.on('message', (m: Request & { id: number }) => {
    try {
      const r = work.run(m);
      const a: Answer = { id: m.id, ...(r.missing !== undefined ? { missing: r.missing } : { value: r.value }) };
      port.postMessage(a, r.transfer ?? []);
    } catch (e) {
      const a: Answer = { id: m.id, error: e instanceof Error ? e.message : String(e) };
      port.postMessage(a);
    }
  });
}

if (!isMainThread && parentPort && (workerData as { bedrockbotDesigns?: boolean } | null)?.bedrockbotDesigns) runDesignsWorker(parentPort);
