// Track DG6 (decision 0170 addendum 4, docs/dev/design.md "The reply, the bill and swaps"): a design's bill a person
// can read (the builder's own numbers, the missing kinds first, how each is got), its words at their byte limits, the
// two-line `!design` reply, and the swaps: a block's family, the same shape of another material, the states kept, the
// stored kinds offered.
import { describe, expect, it } from 'vitest';
import { DETAILS, replyLine, sizeWords, stockBill } from '../../../src/chat/commands-design.ts';
import { billOf } from '../../../src/skills/build/bill.ts';
import { blockSchema } from '../../../src/skills/build/formats/java.ts';
import { BILL_WORDS_MAX, billRows, billTotal, billWords, designBillOf, designNeed, materialsFact, missingText, num, plainName, countName, type BillRow } from '../../../src/skills/build/design/bom.ts';
import { closeness, familyOf, keptStates, memberOf, shapeKinds, storedOffers, swapAnswer, swapPlan } from '../../../src/skills/build/design/swap.ts';
import type { DesignAnswer } from '../../../src/skills/build/design/answer.ts';
import { LINE_BYTES, REPLY_LINES, wrapAll } from '../../../src/skills/build/reply.ts';
import { recipes } from './design-scenes.ts';

const schema = blockSchema()!;
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** A row as billRows makes it (for the wording tests). */
const row = (item: string, need: number, o: Partial<BillRow> = {}): BillRow => ({ item, name: plainName(item), need, carried: 0, home: 0, missing: 0, cannot: 0, how: 'have', words: '', blocks: [item], ...o });

describe('the bill: the builder\'s numbers, the missing kinds first', () => {
  it('each row is the builder\'s item: need, carried, at home, missing; the missing first, the biggest first', () => {
    const need = new Map([['cobbled_deepslate_stairs', 248], ['stone_bricks', 160], ['oak_planks', 200], ['lantern', 3], ['glass', 12], ['torch', 5]]);
    const b = billOf({ need, loose: new Map([['stone_bricks', 40], ['oak_planks', 64], ['torch', 10]]), home: new Map([['stone_bricks', 100], ['glass', 4]]), recipes, furnaceNear: true });
    const rows = billRows(b);
    expect(rows.map((r) => r.item).sort()).toEqual([...need.keys()].sort());
    for (const r of rows) {
      const it = b.items.find((i) => i.item === r.item)!;
      expect(r.need).toBe(it.need);
      expect(r.carried).toBe(Math.min(it.need, it.loose + it.boxed));
      expect(r.home).toBe(Math.min(it.need - r.carried, it.home));
      expect(r.missing).toBe(it.need - r.carried - r.home);
      expect(r.missing).toBe(it.make + it.short);
      expect(r.cannot).toBeLessThanOrEqual(r.missing);
    }
    const firstReady = rows.findIndex((r) => r.missing === 0);
    expect(rows[firstReady]).toMatchObject({ item: 'torch', carried: 5, how: 'have' });
    expect(rows.slice(firstReady).every((r) => r.missing === 0)).toBe(true);
    // what it cannot get first (the recorded recipes have no deepslate stairs), then the biggest missing
    expect(rows[0]).toMatchObject({ item: 'cobbled_deepslate_stairs', missing: 248, cannot: 248, how: 'cannot' });
    expect(rows[0]!.words).toMatch(/^I cannot get them by myself/);
    expect(rows.find((r) => r.item === 'stone_bricks')).toMatchObject({ carried: 40, home: 100, missing: 20 });
    // a crafted kind says what from, and how it gets that
    const planks = rows.find((r) => r.item === 'oak_planks')!;
    expect(planks).toMatchObject({ carried: 64, home: 0, missing: 136, how: 'craft', cannot: 0 });
    expect(planks.words).toMatch(/^craft from \d+ oak logs, which I would \w+/);
    expect(billTotal(rows).text).toMatch(/^missing \d+ kinds/);
  });

  it('the kinds of each item: a double slab counts as its slab, every placed kind of it listed', () => {
    const blocks = [
      { pos: { x: 0, y: 0, z: 0 }, name: 'stone_brick_slab', states: {} },
      { pos: { x: 1, y: 0, z: 0 }, name: 'stone_brick_double_slab', states: {} },
      { pos: { x: 2, y: 0, z: 0 }, name: 'stone_bricks', states: {} },
    ];
    const { need, blocksOf } = designNeed(blocks);
    expect(need.get('stone_brick_slab')).toBe(3);
    expect(blocksOf.get('stone_brick_slab')?.sort()).toEqual(['stone_brick_double_slab', 'stone_brick_slab']);
  });

  it('without a builder: the stock covers what it holds, what the host gets is got, the rest cannot be', () => {
    const need = new Map([['cobblestone', 30], ['glass_pane', 5], ['gravel', 3]]);
    const b = stockBill(need, { carried: new Map([['cobblestone', 10]]), home: new Map([['cobblestone', 50]]) }, (items) => items.filter((i) => i === 'glass_pane'));
    const d = designBillOf(need, b);
    expect(d.rows.map((r) => [r.item, r.carried, r.home, r.missing, r.cannot])).toEqual([['gravel', 0, 0, 3, 3], ['glass_pane', 0, 0, 5, 0], ['cobblestone', 10, 20, 0, 0]]);
    expect(materialsFact(d.rows)).toBe('missing 3 gravel and 1 more kind, 1 of them I cannot get by myself');
  });
});

describe('the words: one fact for the `!design` reply, the brief `!design bill`', () => {
  it('materialsFact: at home, carried, missing (one, more, some it cannot get)', () => {
    expect(materialsFact([row('stone', 10, { carried: 10 })])).toBe('all materials carried');
    expect(materialsFact([row('stone', 10, { carried: 4, home: 6 })])).toBe('all materials at home');
    expect(materialsFact([row('cobbled_deepslate_stairs', 248, { missing: 248, how: 'craft' }), row('stone', 10, { carried: 10 })])).toBe('missing 248 cobbled deepslate stairs (I can get them)');
    expect(materialsFact([row('a', 9, { missing: 9 }), row('b', 3, { missing: 3, cannot: 3 }), row('c', 1, { missing: 1 })])).toBe('missing 9 a and 2 more kinds, 1 of them I cannot get by myself');
    expect(num(1448)).toBe('1 448');
    // Bedrock's odd ids said by the game's names
    expect([plainName('stone_stairs'), plainName('normal_stone_stairs'), plainName('minecraft:wooden_door'), plainName('cobbled_deepslate_stairs')]).toEqual(['cobblestone stairs', 'stone stairs', 'oak door', 'cobbled deepslate stairs']);
    // counted names: a thing counted one by one takes its plural, a stuff or a plural name stays
    expect(['cobblestone_slab', 'wooden_door', 'glass_pane', 'torch', 'bookshelf', 'oak_log', 'cobblestone', 'glass', 'oak_stairs', 'oak_planks', 'stone_bricks'].map((i) => countName(11, i))).toEqual(['11 cobblestone slabs', '11 oak doors', '11 glass panes', '11 torches', '11 bookshelves', '11 oak logs', '11 cobblestone', '11 glass', '11 oak stairs', '11 oak planks', '11 stone bricks']);
    expect([countName(1, 'cobblestone_slab'), countName(1448, 'oak_fence')]).toEqual(['1 cobblestone slab', '1 448 oak fences']);
    expect(materialsFact([row('cobblestone_slab', 11, { missing: 11, how: 'craft' })])).toBe('missing 11 cobblestone slabs (I can get them)');
    expect(missingText(row('cobblestone_slab', 11, { missing: 11, how: 'craft', words: 'craft from 6 cobblestone' }))).toBe('11 cobblestone slabs (craft from 6 cobblestone)');
  });

  it('!design bill: whole entries while they fit its 680 bytes, the rest counted; three chat lines at most', () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`some_long_block_name_number_${i}_stairs`, 100 + i, { missing: 100 + i, how: 'craft', words: `craft from ${150 + i} cobbled deepslate, which I would mine`, mins: 2.5 }));
    const ready = Array.from({ length: 12 }, (_, i) => row(`ready_${i}`, 10, { home: 10 }));
    const w = billWords('cherry_blossom_pagoda_keep v3', [...many, ...ready]);
    expect(bytes(w)).toBeLessThanOrEqual(BILL_WORDS_MAX);
    expect(w).toMatch(/^bill for cherry_blossom_pagoda_keep v3: missing 100 some long block name number 0 stairs \(craft from 150 cobbled deepslate, which I would mine: about 3 min\), /);
    expect(w).toMatch(/, and \d+ more missing kinds; and 12 kinds at home or carried; about \d+ min to get it all \(the table and swaps: the panel, Designs\)$/);
    expect(wrapAll([w]).length).toBeLessThanOrEqual(REPLY_LINES);
    expect(billWords('hut', [row('stone', 5, { carried: 5 })])).toBe('bill for hut: all 1 kind carried (the table and swaps: the panel, Designs)');
  });

  it('the `!design` reply\'s second line: size, the fact and the cost always; the panel pointer and the build command while they fit 250 bytes', () => {
    const size = `${sizeWords([13, 25, 13])}: ${num(1448)} blocks + 123 for the ground work`;
    expect(size).toBe('13 wide, 25 tall, 13 deep: 1 448 blocks + 123 for the ground work');
    const pagoda = replyLine([size, 'missing 248 cobbled deepslate stairs and 2 more kinds (I can get them)', 'this design cost $2.16 by Fable 5.2'], [DETAILS, '!build design cherry_blossom_pagoda_keep builds it', '!design use cherry_blossom_pagoda_keep v2 goes back']);
    expect(pagoda).toBe('13 wide, 25 tall, 13 deep: 1 448 blocks + 123 for the ground work; missing 248 cobbled deepslate stairs and 2 more kinds (I can get them); this design cost $2.16 by Fable 5.2; details and materials in the panel (Designs)');
    expect(bytes(pagoda)).toBeLessThanOrEqual(LINE_BYTES);
    // the owner's pagoda (2026-12-10: 20 kinds, all at home but the stairs), its cost with the model that drew it: the
    // build command of a name this long no longer fits (the panel has it); a shorter name keeps it
    const rows = [row('cobbled_deepslate_stairs', 248, { missing: 248, how: 'craft' }), ...Array.from({ length: 19 }, (_, i) => row(`kind_${i}`, 50, { home: 50 }))];
    const pagoda1 = replyLine([size, materialsFact(rows), 'this design cost $2.16 by Fable 5.2'], [DETAILS, '!build design cherry_blossom_pagoda_keep builds it']);
    expect(pagoda1).toBe('13 wide, 25 tall, 13 deep: 1 448 blocks + 123 for the ground work; missing 248 cobbled deepslate stairs (I can get them); this design cost $2.16 by Fable 5.2; details and materials in the panel (Designs)');
    expect(bytes(pagoda1)).toBe(203);
    expect(replyLine([size, materialsFact(rows), 'this design cost $2.16 by Fable 5.2'], [DETAILS, '!build design pagoda builds it'])).toMatch(/\(Designs\); !build design pagoda builds it$/);
    const short = replyLine(['5 wide, 4 tall, 5 deep: 73 blocks', 'all materials carried', 'no call, no cost'], [DETAILS, '!build design hut builds it']);
    expect(short).toBe('5 wide, 4 tall, 5 deep: 73 blocks; all materials carried; no call, no cost; details and materials in the panel (Designs); !build design hut builds it');
    // the needed parts alone over the limit: cut to it
    expect(bytes(replyLine(['x'.repeat(400)], [DETAILS]))).toBeLessThanOrEqual(LINE_BYTES);
  });
});

describe('swaps: families, shapes, states', () => {
  it('a block\'s family, Bedrock\'s odd names too', () => {
    expect(familyOf('stone_brick_stairs')).toEqual({ stem: 'stone_brick', shape: 'stairs' });
    expect(familyOf('stone_bricks')).toEqual({ stem: 'stone_brick', shape: 'block' });
    expect(familyOf('oak_planks')).toEqual({ stem: 'oak', shape: 'block' });
    expect(familyOf('stone_stairs')).toEqual({ stem: 'cobblestone', shape: 'stairs' }); // cobblestone stairs on Bedrock
    expect(familyOf('normal_stone_stairs')).toEqual({ stem: 'stone', shape: 'stairs' });
    expect(familyOf('minecraft:cobbled_deepslate_wall')).toEqual({ stem: 'cobbled_deepslate', shape: 'wall' });
    expect(memberOf('stone_brick', 'stairs', schema)).toBe('stone_brick_stairs');
    expect(memberOf('cobblestone', 'stairs', schema)).toBe('stone_stairs');
    expect(memberOf('cobbled_deepslate', 'block', schema)).toBe('cobbled_deepslate');
    expect(memberOf('oak', 'block', schema)).toBe('oak_planks');
  });

  it('a full block swaps its building shapes with it; a shape swaps that kind alone; names in words', () => {
    const kinds = new Set(['cobblestone', 'stone_stairs', 'cobblestone_wall', 'oak_planks', 'glass']);
    const all = swapPlan('cobblestone', 'stone bricks', kinds, schema);
    expect(typeof all).toBe('object');
    expect(Object.fromEntries((all as { map: Map<string, string> }).map)).toEqual({ cobblestone: 'stone_bricks', stone_stairs: 'stone_brick_stairs', cobblestone_wall: 'stone_brick_wall' });
    const one = swapPlan('cobblestone stairs', 'stone_brick_stairs', new Set(['stone_stairs', 'cobblestone']), schema);
    expect(one).toEqual({ map: new Map([['stone_stairs', 'stone_brick_stairs']]), kept: [] });
    // stairs named by the full block of another material: its stairs
    expect(swapPlan('cobbled deepslate stairs', 'stone bricks', new Set(['cobbled_deepslate_stairs']), schema)).toEqual({ map: new Map([['cobbled_deepslate_stairs', 'stone_brick_stairs']]), kept: [] });
    expect(swapPlan('lava', 'stone', kinds, schema)).toBe('the design has no lava');
    expect(swapPlan('nonsense block', 'stone', kinds, schema)).toMatch(/^"nonsense block" is no block I know/);
  });

  it('the states the new kind has are kept: a stair\'s facing and upside-down, a slab\'s half, a log\'s axis', () => {
    expect(keptStates('stone_brick_stairs', { weirdo_direction: 2, upside_down_bit: true }, schema)).toEqual({ weirdo_direction: 2, upside_down_bit: true });
    expect(keptStates('stone_brick_slab', { 'minecraft:vertical_half': 'top' }, schema)).toEqual({ 'minecraft:vertical_half': 'top' });
    expect(keptStates('spruce_log', { pillar_axis: 'x' }, schema)).toEqual({ pillar_axis: 'x' });
    expect(keptStates('stone_bricks', { weirdo_direction: 2 }, schema)).toBeUndefined(); // a full block has none
    const a: DesignAnswer = { name: 'hut', about: 'a hut', structure: { layers: [['ab']], legend: { a: { name: 'cobbled_deepslate_stairs', states: { weirdo_direction: 3, upside_down_bit: false } }, b: 'cobbled_deepslate' } }, origin: [0, 0, 0], rotation: 0, site: { set: [{ box: [0, -1, 0, 1, -1, 0], block: 'cobbled_deepslate' }] } } as never;
    const map = new Map([['cobbled_deepslate_stairs', 'stone_brick_stairs'], ['cobbled_deepslate', 'stone_bricks']]);
    const s = swapAnswer(a, map, 'structure', schema);
    expect(s.structure.legend).toEqual({ a: { name: 'stone_brick_stairs', states: { weirdo_direction: 3, upside_down_bit: false } }, b: 'stone_bricks' });
    expect(s.site?.set?.[0]?.block).toBe('cobbled_deepslate'); // only the structure
    expect(swapAnswer(a, map, 'all', schema).site?.set?.[0]?.block).toBe('stone_bricks');
    expect(a.structure.legend!.b).toBe('cobbled_deepslate'); // the answer given is not changed
  });

  it('stored offers: the same shape, those holding the count first, then the closest; a full block needs a shared word', () => {
    const stock = new Map([['stone_brick_stairs', 140], ['deepslate_brick_stairs', 60], ['oak_stairs', 300], ['lantern', 99], ['cobblestone', 500], ['deepslate_bricks', 40]]);
    expect(storedOffers('cobbled_deepslate_stairs', 100, stock, schema)).toEqual([{ block: 'oak_stairs', have: 300 }, { block: 'stone_brick_stairs', have: 140 }, { block: 'deepslate_brick_stairs', have: 60 }]);
    expect(storedOffers('cobbled_deepslate', 20, stock, schema)).toEqual([{ block: 'deepslate_bricks', have: 40 }]);
    // what the design itself uses of a kind is not offered twice
    expect(storedOffers('cobbled_deepslate_stairs', 100, stock, schema, new Map([['oak_stairs', 250]]))[0]).toEqual({ block: 'stone_brick_stairs', have: 140 });
    expect(closeness('cobbled_deepslate', 'deepslate_brick')).toBe(1);
    const stairs = shapeKinds('stairs', schema);
    expect(stairs).toContain('stone_brick_stairs');
    expect(stairs.every((k) => familyOf(k).shape === 'stairs')).toBe(true);
  });
});
