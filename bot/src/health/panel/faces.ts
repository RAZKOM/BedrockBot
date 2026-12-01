// The players' faces on the panel's map (docs/dev/map.md "Faces", decision 0161). Bedrock sends each player's skin in
// the player list (player_list `add` records, then player_skin when it changes): an RGBA image whose standard layout
// has the face at 8,8 and the hat layer over it at 40,8 (8 x 8 each; a 128 x 128 skin doubles every number). The store
// cuts the face out at once and keeps only that (8 x 8 RGBA, its PNG made on the first request), per player, in
// memory: the skin itself is dropped, never written anywhere and never sent on. A skin that is not the standard layout
// (a persona skin, another geometry, an odd size, a face with nothing in it) has no face: the page draws a circle with
// the first letter instead.
import { createHash } from 'node:crypto';
import { encodePng } from './icons/png.ts';

/** A face is 8 x 8 pixels. */
export const FACE = 8;
/** Players kept at most (a Realm holds 11; the oldest add goes first). */
const MAX_FACES = 256;

/** The skin as the protocol hands it over (the fields read here). */
export interface SkinLike {
  skin_data?: { width?: number; height?: number; data?: Uint8Array | Buffer | null } | null;
  /** The resource patch: `{"geometry":{"default":"geometry.humanoid.custom"}}`. */
  skin_resource_pack?: string;
  persona?: boolean;
}

/** The pixel's RGBA at (x, y) of a w-wide image. */
const at = (d: Uint8Array, w: number, x: number, y: number): [number, number, number, number] => {
  const i = (y * w + x) * 4;
  return [d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!];
};

/** The s x s block at (x, y), averaged (alpha-weighted colour), as one pixel. */
function cell(d: Uint8Array, w: number, x: number, y: number, s: number): [number, number, number, number] {
  if (s === 1) return at(d, w, x, y);
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let j = 0; j < s; j++) {
    for (let i = 0; i < s; i++) {
      const p = at(d, w, x + i, y + j);
      r += p[0] * p[3];
      g += p[1] * p[3];
      b += p[2] * p[3];
      a += p[3];
    }
  }
  return a === 0 ? [0, 0, 0, 0] : [Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(a / (s * s))];
}

/** The geometry a skin's resource patch names (`geometry.humanoid.custom`), or '' when it names none. */
function geometryOf(patch: string | undefined): string {
  try {
    const g = (JSON.parse(patch ?? '') as { geometry?: { default?: unknown } }).geometry?.default;
    return typeof g === 'string' ? g : '';
  } catch {
    return '';
  }
}

/**
 * The face of a skin: 8 x 8 RGBA, the hat layer laid over the face, or null when the skin is not the standard layout
 * (a persona, a persona geometry, a size other than 64 x 32, 64 x 64 or 128 x 128, data of the wrong length, a face
 * region with nothing in it). The face's own pixels are drawn opaque, as the game draws them.
 */
export function cutFace(skin: SkinLike | null | undefined): Uint8Array | null {
  const img = skin?.skin_data;
  const w = img?.width ?? 0;
  const h = img?.height ?? 0;
  const d = img?.data;
  if (!d || skin?.persona === true || /persona/i.test(geometryOf(skin?.skin_resource_pack))) return null;
  const s = w === 64 && (h === 64 || h === 32) ? 1 : w === 128 && h === 128 ? 2 : 0;
  if (s === 0 || d.length !== w * h * 4) return null;
  const bytes = d instanceof Uint8Array ? d : new Uint8Array(d);
  const out = new Uint8Array(FACE * FACE * 4);
  let seen = 0;
  // the old 64 x 32 layout: a hat region with no transparent pixel at all means "no hat" (the game's rule for it)
  let hatOn = true;
  if (h === 32) {
    hatOn = false;
    for (let y = 0; y < FACE && !hatOn; y++) for (let x = 0; x < FACE && !hatOn; x++) hatOn = at(bytes, w, 40 + x, 8 + y)[3] < 128;
  }
  for (let y = 0; y < FACE; y++) {
    for (let x = 0; x < FACE; x++) {
      const f = cell(bytes, w, (8 + x) * s, (8 + y) * s, s);
      if (f[3] > 0 || f[0] + f[1] + f[2] > 0) seen++;
      const t = hatOn ? cell(bytes, w, (40 + x) * s, (8 + y) * s, s) : ([0, 0, 0, 0] as const);
      const a = t[3] / 255;
      const i = (y * FACE + x) * 4;
      for (let c = 0; c < 3; c++) out[i + c] = Math.round(t[c]! * a + f[c]! * (1 - a));
      out[i + 3] = 255;
    }
  }
  return seen === 0 ? null : out;
}

interface FaceEntry {
  name: string;
  face: Uint8Array | null;
  /** A short hash of the face (the page's cache key), '' without one. */
  ver: string;
  png?: Buffer;
}

interface PacketSource {
  on(name: string, fn: (p: Record<string, unknown>) => void): () => void;
}

const toBig = (v: unknown): bigint | undefined => {
  try {
    return v === undefined || v === null ? undefined : BigInt(v as bigint | number | string);
  } catch {
    return undefined;
  }
};

/** The faces of the players in the game, by their unique entity id (the id add_player and player_list share). */
export class FaceStore {
  private readonly byUid = new Map<bigint, FaceEntry>();
  private readonly uidOf = new Map<string, bigint>();
  private readonly offs: (() => void)[] = [];
  /** The bot's own unique id (start_game's entity_id). */
  private self: bigint | undefined;

  constructor(source: PacketSource) {
    this.offs.push(
      source.on('start_game', (p) => {
        this.byUid.clear();
        this.uidOf.clear();
        this.self = toBig(p.entity_id);
      }),
      source.on('player_list', (p) => {
        const recs = (p.records as { records?: unknown[] } | unknown[] | undefined) ?? [];
        const list = Array.isArray(recs) ? recs : (recs.records ?? []);
        const outer = Array.isArray(recs) ? undefined : (recs as { type?: unknown }).type;
        for (const r of list as Record<string, unknown>[]) {
          const uuid = typeof r.uuid === 'string' ? r.uuid : undefined;
          const type = r.type ?? outer;
          if (type === 'add') {
            const uid = toBig(r.entity_unique_id);
            if (uid === undefined) continue;
            if (uuid) this.uidOf.set(uuid, uid);
            this.set(uid, typeof r.username === 'string' ? r.username : '', r.skin_data as SkinLike | undefined);
          } else if (type === 'remove' && uuid) {
            const uid = this.uidOf.get(uuid);
            this.uidOf.delete(uuid);
            if (uid !== undefined) this.byUid.delete(uid);
          }
        }
      }),
      source.on('player_skin', (p) => {
        const uid = typeof p.uuid === 'string' ? this.uidOf.get(p.uuid) : undefined;
        if (uid !== undefined) this.set(uid, this.byUid.get(uid)?.name ?? '', p.skin as SkinLike | undefined);
      }),
    );
  }

  private set(uid: bigint, name: string, skin: SkinLike | undefined): void {
    const face = cutFace(skin);
    this.byUid.delete(uid);
    this.byUid.set(uid, { name, face, ver: face ? createHash('sha1').update(face).digest('hex').slice(0, 8) : '' });
    while (this.byUid.size > MAX_FACES) this.byUid.delete(this.byUid.keys().next().value!);
  }

  /** The bot's own unique id, once the game started. */
  selfId(): bigint | undefined {
    return this.self;
  }

  /** The face's version (a short hash) of a player, '' when they have no readable face, undefined when unknown. */
  ver(uid: bigint | undefined): string | undefined {
    return uid === undefined ? undefined : this.byUid.get(uid)?.ver;
  }

  /** The face as an 8 x 8 PNG (made once, then kept), undefined without one. */
  png(uid: bigint | undefined): Buffer | undefined {
    const e = uid === undefined ? undefined : this.byUid.get(uid);
    if (!e?.face) return undefined;
    e.png ??= encodePng({ w: FACE, h: FACE, data: e.face });
    return e.png;
  }

  /** Players known (tests, the decision's measurements). */
  size(): number {
    return this.byUid.size;
  }

  dispose(): void {
    for (const o of this.offs.splice(0)) o();
  }
}
