// docs/dev/home.md "Chest memory": turning what the bot saw inside a container into a
// ChestRecord (world/cache/chests.ts), the records into the unloader's PlanChests, and the replies of
// `!chests` and `!stock`.
import { stripFormatting } from '../../core/text.ts';
import { chestKey, type ChestMemoryStore, type ChestRecord } from '../../world/cache/chests.ts';
import type { Vec3 } from '../../world/types.ts';
import { isShulkerBox, type ContainerSnapshot } from '../container/chest.ts';
import { isSpareChest, type PlanChest } from './unloader.ts';
import { itemMatches, itemQuery, partnerKeys, stockHits, stockRecords, stockTotals, type StockHit } from './stock.ts'; // decision 0065: shared with the storage index
import { enderStockPart, type EnderMemory } from './ender.ts'; // Track EC1
import { chestFamily, declaredFamily, FAMILIES, FAMILY_NAMES, familyStacks, familyOfWords, type Family } from './families.ts';

export { chestKey };
export { itemMatches, itemQuery, partnerKeys } from './stock.ts';

/** A record from a fresh read (keeps the owner's label of an earlier record). */
export function recordFrom(p: Vec3, kind: string, snap: ContainerSnapshot, prev: ChestRecord | undefined, now: number, partner?: Vec3): ChestRecord {
  return {
    x: Math.floor(p.x),
    y: Math.floor(p.y),
    z: Math.floor(p.z),
    kind,
    ...(prev?.label ? { label: prev.label } : {}),
    size: snap.size,
    free: snap.free,
    stacks: snap.stacks,
    contents: { ...snap.counts },
    room: { ...snap.room },
    boxes: { ...snap.boxes },
    double: snap.double,
    ...(partner ? { partner } : {}),
    readAt: now,
  };
}

/** The text of a sign block entity (both faces; the older single `Text` too), colour codes left out; undefined for anything else. */
function signTextOf(be: Record<string, unknown> | undefined): string | undefined {
  if (!be || typeof be.id !== 'string' || !/sign/i.test(be.id)) return undefined;
  const face = (x: unknown): unknown => (x && typeof x === 'object' ? (x as Record<string, unknown>).Text : undefined);
  const t = [face(be.FrontText), face(be.BackText), be.Text]
    .filter((x): x is string => typeof x === 'string')
    .map((x) => stripFormatting(x).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ');
  return t ? t.slice(0, 64) : undefined;
}

/**
 * decision 0166: the words on a container: its own name (an anvil name: the block entity's CustomName), else a sign on
 * it (a wall sign beside it or a sign on top of it, also beside the other half of a double chest), the one naming a
 * family first. Undefined when the bot sees neither (no block entity data for the cells).
 */
export function signOf(entityAt: (p: Vec3) => Record<string, unknown> | undefined, p: Vec3, partner?: Vec3): string | undefined {
  const cells = partner ? [p, partner] : [p];
  for (const q of cells) {
    const n = entityAt(q)?.CustomName;
    if (typeof n === 'string' && stripFormatting(n).trim()) return stripFormatting(n).trim().slice(0, 64);
  }
  const texts: string[] = [];
  for (const q of cells)
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]] as const) {
      const t = signTextOf(entityAt({ x: q.x + dx, y: q.y + dy, z: q.z + dz }));
      if (t) texts.push(t);
    }
  return texts.find((t) => familyOfWords(t) !== undefined) ?? texts[0];
}

/** A record for a container found but not opened yet. */
export function unreadRecord(p: Vec3, kind: string): ChestRecord {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), kind, size: 0, free: 0, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 0 };
}

/** The read records as unloader targets (partners and never-read containers left out). */
export function planChests(records: readonly ChestRecord[]): PlanChest[] {
  const partners = partnerKeys(records);
  return records
    .filter((r) => r.readAt > 0 && r.size > 0 && !r.unreachable && !partners.has(chestKey(r))) // not the unreachable ones
    .map((r) => ({ key: chestKey(r), pos: { x: r.x, y: r.y, z: r.z }, kind: r.kind, label: r.label, ...(r.sign ? { sign: r.sign } : {}), free: r.free, contents: r.contents, room: r.room, boxes: r.boxes, inBoxes: r.inBoxes, ...(r.fullStacks ? { fullStacks: r.fullStacks } : {}) })); // inBoxes (rule 1)
}

export const fmtPos = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** `chest`, `double chest`, `barrel`, `shulker box` */
export function kindWord(r: Pick<ChestRecord, 'kind' | 'double'>): string {
  if (isShulkerBox(r.kind)) return 'shulker box';
  if (r.kind === 'trapped_chest') return r.double ? 'double trapped chest' : 'trapped chest';
  if (r.kind === 'chest') return r.double ? 'double chest' : 'chest';
  return r.kind.replace(/_/g, ' ');
}

/** `chest 100 63 -48 (ores)` */
export function chestName(r: ChestRecord): string {
  return `${kindWord(r)} ${fmtPos(r)}${r.label ? ` (${r.label})` : ''}`;
}

const top = (contents: Record<string, number>, n: number): string =>
  Object.entries(contents)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k, v]) => `${v} ${k}`)
    .join(', ');

const plural = (word: string, n: number): string => (n === 1 ? word : word.endsWith('x') ? `${word}es` : `${word}s`);

/** `3 chests (ores, wood), 1 double chest, 1 barrel`: the containers by kind, most first, with their labels. */
export function kindsLine(records: readonly ChestRecord[]): string {
  const groups = new Map<string, { n: number; labels: Set<string> }>();
  for (const r of records) {
    const k = kindWord(r);
    const g = groups.get(k) ?? { n: 0, labels: new Set<string>() };
    g.n++;
    if (r.label) g.labels.add(r.label);
    groups.set(k, g);
  }
  return [...groups]
    .sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]))
    .map(([k, g]) => `${g.n} ${plural(k, g.n)}${g.labels.size ? ` (${[...g.labels].sort().join(', ')})` : ''}`)
    .join(', ');
}

/** decision 0166: what one reachable, read container is to `!chests`: its family (undefined: empty), whether it holds more than one, the chest of spares. */
function familyView(r: ChestRecord): { family: Family | undefined; mixed: boolean; spares: boolean } {
  const spares = !isShulkerBox(r.kind) && isSpareChest(r);
  const by = familyStacks(r.contents, r.inBoxes);
  return { family: chestFamily(r), mixed: [...by.keys()].length > 1 || (declaredFamily(r) !== undefined && [...by.keys()].some((f) => f !== declaredFamily(r))), spares };
}

/**
 * `!chests`, the first line: the counts (reachable, unreachable), the containers by kind with their labels, then how
 * they sort by family (decision 0166: `3 families, 1 mixed, 2 empty`); the lines per family follow (familyLines).
 */
export function chestsLine(records: readonly ChestRecord[]): string {
  if (records.length === 0) return 'chests: none remembered (try !chests scan near home)';
  const partners = partnerKeys(records);
  const list = records.filter((r) => !partners.has(chestKey(r)));
  const bad = list.filter((r) => r.unreachable).length;
  const head = `chests: ${list.length} remembered (${list.length - bad} reachable${bad ? `, ${bad} unreachable: !chests unreachable` : ''}): ${kindsLine(list)}`;
  const read = list.filter((r) => !r.unreachable && r.readAt > 0);
  const unread = list.filter((r) => !r.unreachable && r.readAt <= 0).length;
  const views = read.map(familyView);
  const fams = new Set(views.filter((v) => !v.spares && v.family).map((v) => v.family));
  const mixed = views.filter((v) => !v.spares && v.mixed).length;
  const empty = views.filter((v) => !v.spares && !v.family).length;
  const parts = [`${fams.size} famil${fams.size === 1 ? 'y' : 'ies'}`, ...(mixed ? [`${mixed} mixed`] : []), ...(empty ? [`${empty} empty`] : []), ...(unread ? [`${unread} not read yet`] : [])];
  return `${head} | ${parts.join(', ')}`;
}

/**
 * decision 0166, `!chests` after its first line: one line per family the reachable containers hold (FAMILIES order):
 * which containers, nearest first, and how full (`ores and ingots: 2 chests, 30 of 54 slots used: chest 1 2 3 12/27,
 * barrel 4 5 6 18/27 (mixed)`), then the empty ones, the chest of spares, and a hint when one holds more than one family.
 * Each line at most `max` characters (`... and 3 more`).
 */
export function familyLines(records: readonly ChestRecord[], origin?: Vec3, max = 256): string[] {
  const partners = partnerKeys(records);
  const read = records.filter((r) => !partners.has(chestKey(r)) && !r.unreachable && r.readAt > 0 && r.size > 0);
  const d = (r: ChestRecord): number => (origin ? Math.hypot(r.x - origin.x, r.y - origin.y, r.z - origin.z) : 0);
  const sorted = [...read].sort((a, b) => d(a) - d(b));
  const fit = (head: string, parts: string[]): string => {
    let line = head;
    for (let i = 0; i < parts.length; i++) {
      const sep = i === 0 ? ': ' : ', ';
      const more = ` ... and ${parts.length - i} more`;
      if ((line + sep + parts[i]!).length + (i < parts.length - 1 ? more.length : 0) > max) return `${line}${more}`;
      line += sep + parts[i]!;
    }
    return line;
  };
  const count = (n: number, w: string): string => `${n} ${n === 1 ? w : w.endsWith('x') ? `${w}es` : `${w}s`}`;
  const lines: string[] = [];
  const views = new Map(sorted.map((r) => [chestKey(r), familyView(r)] as const));
  for (const f of FAMILIES) {
    const of = sorted.filter((r) => !views.get(chestKey(r))!.spares && views.get(chestKey(r))!.family === f);
    if (of.length === 0) continue;
    const used = of.reduce((a, r) => a + (r.size - r.free), 0);
    const size = of.reduce((a, r) => a + r.size, 0);
    lines.push(fit(`${FAMILY_NAMES[f]}: ${count(of.length, 'container')}, ${used} of ${size} slots used`, of.map((r) => `${chestName(r)} ${r.size - r.free}/${r.size}${views.get(chestKey(r))!.mixed ? ' (mixed)' : ''}`)));
  }
  const empty = sorted.filter((r) => !views.get(chestKey(r))!.spares && !views.get(chestKey(r))!.family);
  if (empty.length) lines.push(fit(`empty: ${count(empty.length, 'container')}`, empty.map((r) => chestName(r))));
  const spares = sorted.filter((r) => views.get(chestKey(r))!.spares);
  if (spares.length) lines.push(fit(`shulker boxes: ${count(spares.length, 'container')}`, spares.map((r) => `${chestName(r)} ${r.size - r.free}/${r.size} (${count(r.boxes.empty, 'empty box')})`)));
  const mixed = sorted.filter((r) => !views.get(chestKey(r))!.spares && views.get(chestKey(r))!.mixed).length;
  if (mixed) lines.push(`${count(mixed, 'container')} ${mixed === 1 ? 'holds' : 'hold'} more than one family: !chests sort moves the stacks to their family's chest`);
  return lines;
}

/**
 * `!chests unreachable`: the containers the bot could not get to, with the reasons and the
 * age, nearest first, packed into at most `maxLines` chat lines of `maxLength` characters.
 * Track RF61 (Realm check 57): every mark counts, as `!chests clear` counts them (the list said 19 for its 21: two marks
 * at the demo base lay past the home's radius and were left out); `near` (blocks from `origin`): how many lie farther
 * is said in the head, and they come last.
 */
export function unreachableLines(records: readonly ChestRecord[], now: number, origin?: Vec3, maxLines = 3, maxLength = 256, near?: number): string[] {
  const list = records.filter((r) => r.unreachable);
  if (list.length === 0) return ['chests: none unreachable'];
  const sorted = origin ? [...list].sort((a, b) => Math.hypot(a.x - origin.x, a.y - origin.y, a.z - origin.z) - Math.hypot(b.x - origin.x, b.y - origin.y, b.z - origin.z)) : list;
  const parts = sorted.map((r) => `${chestName(r)}: ${r.unreachable} (${Math.max(0, Math.round((now - (r.unreachableAt ?? now)) / 60_000))} min ago)`);
  const lines: string[] = [];
  // (the home's radius as ChestMemory.near measures it, from the block's centre)
  const far = origin && near !== undefined ? list.filter((r) => Math.hypot(r.x + 0.5 - origin.x, r.y + 0.5 - origin.y, r.z + 0.5 - origin.z) > near).length : 0;
  let cur = `chests: ${list.length} unreachable${far > 0 ? ` (${far} farther than ${near} ${plural('block', near ?? 0)} from home, listed last)` : ''}: `;
  let first = true;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const more = ` ... and ${parts.length - i} more (!chests clear unreachable forgets them, !chests scan tries again)`;
    const sep = first ? '' : ' | ';
    if (cur.length + sep.length + part.length <= maxLength && (lines.length < maxLines - 1 || cur.length + sep.length + part.length + more.length <= maxLength || i === parts.length - 1)) {
      cur += sep + part;
      first = false;
      continue;
    }
    if (lines.length === maxLines - 1) {
      lines.push(`${cur}${more}`.slice(0, maxLength));
      return lines;
    }
    lines.push(cur);
    cur = part;
    first = false;
  }
  lines.push(cur);
  return lines;
}

/**
 * `!stock [item]` from memory (decision 0065: the counting is stock.ts, shared with the storage index; this only words the
 * reply). Track EC1: `ender`, the bot's ender chest as last seen, is counted too and said apart (`in my ender chest`).
 */
/**
 * Track RF60 (Realm check 56): of a hit, the plain pieces the wear rule (`worn`: true for a piece too worn to use) calls
 * worn by their uses left read with the chest (ChestRecord.gearLeft, RF59): ` (1 worn: 10 uses left)`; empty with none.
 * `!stock iron_shovel` said `2 in double chest 332 59 -57`, one of them the 10/250 shovel `!get` turns down.
 */
export function wornWords(r: ChestRecord, q: string, worn: ((item: string, left: number) => boolean) | undefined): string {
  if (!worn || !r.gearLeft) return '';
  const lefts = Object.entries(r.gearLeft).filter(([k]) => itemMatches(q, k)).flatMap(([k, v]) => v.filter((left) => worn(k, left)));
  if (!lefts.length) return '';
  const sorted = [...lefts].sort((a, b) => b - a);
  return lefts.length === 1 ? ` (1 worn: ${sorted[0]} uses left)` : ` (${lefts.length} worn: ${sorted.slice(0, 3).join(', ')}${lefts.length > 3 ? ' ...' : ''} uses left)`;
}

export function stockLine(store: Pick<ChestMemoryStore, 'all'>, raw: string | undefined, origin?: Vec3, radius = Infinity, ender?: Pick<EnderMemory, 'readAt' | 'counts'>, worn?: (item: string, left: number) => boolean): string {
  const list = stockRecords(store.all(), origin, radius);
  const q = raw ? itemQuery(raw) : undefined;
  const e = ender ? enderStockPart(ender, q ? (k) => itemMatches(q, k) : undefined) : undefined;
  if (list.length === 0) {
    if (e && q) return `${q}: ${e.text}`;
    if (e) return `stock: no chest read yet (try !chests scan near home); ${e.text}`;
    return 'stock: no chest read yet (try !chests scan near home)';
  }
  if (!q) {
    const what = top(stockTotals(list), 12);
    return `stock: ${list.length} container${list.length === 1 ? '' : 's'}: ${what || 'all empty'}${e ? `; ${e.text}` : ''}`;
  }
  const hits = stockHits(list, q);
  if (hits.length === 0) return e ? `${q}: ${e.text} (none in the ${list.length} container${list.length === 1 ? '' : 's'} I know)` : `stock: no ${q} in the ${list.length} container${list.length === 1 ? '' : 's'} I know`;
  const total = hits.reduce((a, h) => a + h.n, 0) + (e?.n ?? 0);
  // Track RF45 (Realm check 42): the boxes said with their chest: `10 in boxes in double chest 334 57 -57`; before,
  // `478 in double chest 331 58 -57, 10 in double chest 334 57 -57 (all in boxes)` read as if all 488 were boxed
  // Track RF53: a Silk Touch query names the kinds (`1 diamond_pickaxe in ...`); a plain one how many have Silk Touch
  const silkWords = (h: StockHit): string => (h.kinds ? '' : !h.silk ? '' : h.silk === h.n ? (h.n === 1 ? ' (with Silk Touch)' : ' (all with Silk Touch)') : ` (${h.silk} with Silk Touch)`);
  const parts = hits.map((h) => `${h.n} ${h.kinds ? `${h.kinds.join(' and ')} ` : ''}in ${h.boxed > 0 && h.boxed === h.n ? 'boxes in ' : ''}${chestName(h.r)}${h.empty !== undefined ? ` (${h.empty} empty)` : ''}${h.boxed > 0 && h.boxed < h.n ? ` (${h.boxed} of them in boxes)` : ''}${silkWords(h)}${h.kinds ? '' : wornWords(h.r, q, worn)}`);
  if (e) parts.push(e.text);
  return `${q}: ${parts.join(', ')}${parts.length > 1 ? ` (${total} in all)` : ''}`;
}
