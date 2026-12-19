// Track RF38, RF40: the Realm check's terraced field (test/unit/fixtures/terrace-field.json, from the map cache) as a
// GenWorld for the farm's unit tests (rf38.test.ts, rf40.test.ts).
import { readFileSync } from 'node:fs';
import type { BlockInfo, Vec3 } from '../../../src/world/types.ts';
import { GenWorld } from './genworld.ts';

interface Slice {
  size: Vec3;
  palette: [name: string, states: string][];
  rows: number[][];
}
/** test/unit/fixtures/terrace-field.json: box min 357 65 -50 (see .note): T1 farmland y 68 x 358..364, T2 y 69 x 365..371. */
export const FIELD_MIN = { x: 357, y: 65, z: -50 };
function statesOf(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of text.matchAll(/"([^"]+)"=("?)([^,"\]]+)\2/g)) out[m[1]!] = m[2] ? m[3] : m[3] === 'true' ? 1 : m[3] === 'false' ? 0 : Number(m[3]);
  return out;
}
export function terraceField(): GenWorld {
  const c = JSON.parse(readFileSync(new URL('../fixtures/terrace-field.json', import.meta.url), 'utf8')) as Slice;
  const w = new GenWorld(FIELD_MIN, c.size);
  let r = 0;
  for (let y = 0; y < c.size.y; y++)
    for (let z = 0; z < c.size.z; z++) {
      const row = c.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = c.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) w.put(FIELD_MIN.x + x, FIELD_MIN.y + y, FIELD_MIN.z + z, name, states ? statesOf(states) : undefined);
      }
    }
  return w;
}
/**
 * The field as its owner keeps it: on the Realm 45 cells of the field's surface were dirt, nearly all on a lower
 * terrace's last column under the step up (here x 364 and 371): the landings of earlier walks down a terrace, trampled
 * and never tilled again (a farm tills only farmland it saw this run). A landing on dirt tramples nothing, so those cells
 * are ways down; tilled and planted here, every way down is a landing on farmland.
 */
export function tilled(w: GenWorld): GenWorld {
  for (let x = 358; x <= 371; x++)
    for (let z = -48; z <= -31; z++) {
      const y = x <= 364 ? 68 : 69;
      if (w.blockAt(x, y, z)?.name !== 'dirt' || w.blockAt(x, y + 1, z)?.name !== 'air') continue;
      w.put(x, y, z, 'farmland', { moisturized_amount: 7 });
      w.put(x, y + 1, z, 'carrots', { growth: 7 });
    }
  return w;
}
/** the field's farmland cells (soil) and what stands on them. */
export function fieldCells(w: GenWorld): { soil: Vec3; crop: BlockInfo | undefined }[] {
  const out: { soil: Vec3; crop: BlockInfo | undefined }[] = [];
  for (let x = 358; x <= 371; x++)
    for (let z = -48; z <= -31; z++)
      for (const y of [68, 69]) if (w.blockAt(x, y, z)?.name === 'farmland') out.push({ soil: { x, y, z }, crop: w.blockAt(x, y + 1, z) });
  return out;
}
