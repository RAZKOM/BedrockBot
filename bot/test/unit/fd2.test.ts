// Track FD2, docs/dev/food.md "Shearing and eggs", on fakes: the sheep's colour and wool from the actor data, the choice
// of sheep (lambs and sheared ones left, a colour, the pen at home), the shears (Unbreaking or Mending first, never at
// toolWearLimit), the Shearer (a right click only, the wool picked up, the pen closed behind and left), the job's
// shears (stored, crafted from 2 iron), the replies; the eggs (counted in stacks of 16, the pen walked into with its gate
// closed, kept: never junk), the eggs chore (autoEggs, off by default); `!get <colour>_wool` sheared before a sheep is
// killed, a dye and white wool when no sheep of the colour is near.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseEggArgs, parseShearArgs } from '../../src/chat/commands-shear.ts';
import { SETTING_GROUPS } from '../../src/chat/help.ts';
import { COMMAND_ROLES } from '../../src/chat/roles.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { dropFirst } from '../../src/skills/container/stash.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { EggPicker, eggCounts, eggLine, eggRoom, eggTargets } from '../../src/skills/food/eggs.ts';
import type { Pen } from '../../src/skills/food/pen.ts';
import { bestShears, colourLine, countSheep, parseColour, sheepMeta, Shearer, SheepTracker, shearTransaction, woolColour, woolCounts } from '../../src/skills/food/shear.ts';
import { nextAction, sheepFor } from '../../src/skills/items/obtain.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { EggsChore, eggsReply } from '../../src/tasks/process/eggs.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { ShearJob, shearReply, type ShearDeps } from '../../src/tasks/process/shear.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const item = (name: string, count = 1, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

function ent(rid: number, type: string, x: number, z: number, y = 0): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 };
}
function egg(rid: number, x: number, z: number, name = 'egg', count = 1): EntityInfo {
  return { ...ent(rid, 'item', x, z), item: item(name, count) };
}
/** A fake connection the tracker subscribes to. */
function conn() {
  const fns = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  return {
    on: (name: string, fn: (p: Record<string, unknown>) => void) => {
      fns.set(name, [...(fns.get(name) ?? []), fn]);
      return () => undefined;
    },
    emit: (name: string, p: Record<string, unknown>) => {
      for (const f of fns.get(name) ?? []) f(p);
    },
  };
}

describe('the sheep: colour and wool from the actor data', () => {
  it('color is the dye index (0 white ... 14 red, 15 black), the sheared flag from flags', () => {
    expect(sheepMeta([{ key: 'color', value: 14 }, { key: 'flags', value: { sheared: false, baby: false } }])).toEqual({ color: 14, sheared: false });
    expect(sheepMeta([{ key: 'flags', value: { sheared: true } }])).toEqual({ sheared: true });
    expect(sheepMeta([{ key: 'health', value: 8 }])).toEqual({});
    const c = conn();
    const t = new SheepTracker(c);
    c.emit('add_entity', { runtime_id: 7n, metadata: [{ key: 'color', value: 14 }, { key: 'flags', value: {} }] });
    c.emit('add_entity', { runtime_id: 8, metadata: [{ key: 'flags', value: { sheared: true } }] });
    expect(t.colourOf(7n)).toBe('red');
    expect(t.sheared(7n)).toBe(false);
    expect(t.colourOf(8n)).toBe('white'); // the server never said: white
    expect(t.sheared(8n)).toBe(true);
    c.emit('set_entity_data', { runtime_entity_id: 7n, metadata: [{ key: 'flags', value: { sheared: true } }] });
    expect(t.sheared(7n)).toBe(true);
    // it grew its wool back (ate grass)
    c.emit('set_entity_data', { runtime_entity_id: 7n, metadata: [{ key: 'flags', value: { sheared: false } }] });
    expect(t.sheared(7n)).toBe(false);
  });

  it('colour words and wool names', () => {
    expect(parseColour('red')).toBe('red');
    expect(parseColour('silver')).toBe('light_gray');
    expect(parseColour('light_grey')).toBe('light_gray');
    expect(parseColour('LightBlue')).toBe('light_blue');
    expect(parseColour('red_wool')).toBe('red');
    expect(parseColour('wood')).toBeUndefined();
    expect(woolColour('red_wool')).toBe('red');
    expect(woolColour('light_gray_wool')).toBe('light_gray');
    expect(woolColour('minecraft:wool')).toBe('white');
    expect(woolColour('red_carpet')).toBeUndefined();
    expect(woolCounts([item('white_wool', 5), item('red_wool', 2), item('white_wool', 1), null, item('stone', 3)])).toEqual({ white: 6, red: 2 });
    expect(colourLine({ red: 2, white: 6, light_gray: 0 })).toBe('6 white, 2 red');
  });
});

describe('the choice of sheep', () => {
  const sheep = [ent(1, 'sheep', 3, 0), ent(2, 'sheep', 5, 0), ent(3, 'sheep', 4, 1), ent(4, 'sheep', 6, 1), ent(5, 'sheep', 30, 0), ent(6, 'cow', 2, 0), ent(7, 'sheep', 20.5, 0.5)];
  const colours: Record<number, string> = { 1: 'white', 2: 'red', 3: 'white', 4: 'white', 5: 'white', 7: 'white' };
  const q = {
    areas: [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }],
    me: { x: 0, y: 0, z: 0 },
    isBaby: (r: bigint) => r === 3n,
    sheared: (r: bigint) => r === 4n,
    colourOf: (r: bigint) => colours[Number(r)] ?? 'white',
  };
  it('adults, woolly, within the area, nearest first; the lamb and the sheared one counted, left alone', () => {
    const c = countSheep(sheep, q);
    expect(c.targets.map((e) => Number(e.runtimeId))).toEqual([1, 2]);
    expect(c).toMatchObject({ lambs: 1, sheared: 1, other: 0, woolly: { white: 1, red: 1 } });
    // one colour: the other counted apart
    const red = countSheep(sheep, { ...q, colour: 'red' });
    expect(red.targets.map((e) => Number(e.runtimeId))).toEqual([2]);
    expect(red.other).toBe(1);
  });

  it('the pen at home: only penned sheep of a pen-only area; a sheep in water is not walked to', () => {
    const pen: Pen = { id: '28,0,-2', y: 0, min: { x: 28, z: -2 }, max: { x: 32, z: 2 }, cells: 25, fences: 24 };
    const home = { areas: [{ center: { x: 30, y: 0, z: 0 }, radius: 24, dy: 4, penOnly: true }], penOf: (e: EntityInfo) => (e.pos.x >= 28 && e.pos.x <= 33 ? pen : undefined) };
    expect(countSheep(sheep, { ...q, ...home }).targets.map((e) => Number(e.runtimeId))).toEqual([5]);
    const water = (p: Vec3) => (p.x === 20 && p.y === -1 && p.z === 0 ? blockInfoOf('water', {}) : blockInfoOf(p.y < 0 ? 'grass_block' : 'air', {}));
    expect(countSheep(sheep, { ...q, areas: [{ center: { x: 0, y: 0, z: 0 }, radius: 24, dy: 4 }], blockAt: water }).targets.map((e) => Number(e.runtimeId))).toEqual([1, 2]);
  });
});

describe('the shears', () => {
  it('over toolWearLimit only; Unbreaking or Mending first, then the least worn', () => {
    const slots = [item('shears', 1, { damage: 10 }), item('shears', 1, { damage: 200, enchants: [{ id: 17, lvl: 3 }] }), item('shears', 1, { damage: 230 }), item('shears', 1, { damage: 50, enchants: [{ id: 26, lvl: 1 }] })];
    expect(bestShears(slots, 10)).toBe(1); // Unbreaking 3 beats Mending
    expect(bestShears([slots[0]!, slots[3]!], 10)).toBe(1); // Mending first
    expect(bestShears([slots[0]!, slots[2]!], 10)).toBe(0); // the least worn
    expect(bestShears([slots[2]!], 10)).toBeUndefined(); // 8 uses left, at the limit 10
    expect(bestShears([item('shears', 1, { damage: 100 })], 10, () => false)).toBeUndefined(); // the kit's rule says no
  });
});

/** A pen of sheep: white #1, red #2, a lamb #3, a sheared one #4; a click with the shears shears an adult, woolly one. */
function shearRig(o: { shears?: ItemStack | null; pen?: Pen; hostileAfter?: number; refuse?: boolean } = {}) {
  const entities = new Map<bigint, EntityInfo>();
  for (const e of [ent(1, 'sheep', 6, 0), ent(2, 'sheep', 8, 1), ent(3, 'sheep', 7, -1), ent(4, 'sheep', 9, 0), ent(5, 'cow', 3, 0)]) entities.set(e.runtimeId, e);
  const c = conn();
  const tracker = new SheepTracker(c);
  tracker.apply(1n, [{ key: 'color', value: 0 }]);
  tracker.apply(2n, [{ key: 'color', value: 14 }]);
  tracker.apply(3n, [{ key: 'color', value: 0 }]);
  tracker.apply(4n, [{ key: 'color', value: 0 }, { key: 'flags', value: { sheared: true } }]);
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item('iron_sword');
  if (o.shears !== null) slots[20] = o.shears ?? item('shears', 1, { damage: 4 });
  const inv = { slots, selected: 0 };
  const pos = { x: 0, y: 0, z: 0 };
  const sent: { name: string; params: Record<string, unknown> }[] = [];
  const log: string[] = [];
  let clicks = 0;
  const shearer = new Shearer({
    entities: () => entities,
    mover: {
      goto: (g, opts) => {
        if (g.type === 'near') {
          pos.x = g.p.x - 1;
          pos.z = g.p.z;
        }
        log.push(`goto ${g.type}${opts?.closeDoors ? ' closeDoors' : ''}`);
        return Promise.resolve({ ok: true });
      },
    },
    loop: { state: { pos }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
    inventory: inv,
    hotbar: {
      select: (s) => {
        inv.selected = s;
        return true;
      },
      rawItem: (s) => (slots[s] ? { network_id: 7, count: slots[s].count, metadata: 0, has_stack_id: false, block_runtime_id: 0 } : undefined),
    },
    puller: {
      pull: (_job, score) => {
        const i = slots.findIndex((x, k) => k >= 9 && !!x && score(x) > 0);
        if (i < 0) return Promise.resolve({ ok: false });
        slots[1] = slots[i]!;
        slots[i] = null;
        inv.selected = 1;
        log.push('pull');
        return Promise.resolve({ ok: true });
      },
    },
    source: {
      queue: (name, params) => {
        sent.push({ name, params });
        if (name !== 'inventory_transaction' || o.refuse) return;
        clicks++;
        const td = (params.transaction as { transaction_data: { hotbar_slot: number; entity_runtime_id: bigint; action_type: string } }).transaction_data;
        const held = slots[td.hotbar_slot];
        const rid = td.entity_runtime_id;
        // the game's rule: shears in the hand, not a baby, still woolly
        if (held?.name !== 'shears' || rid === 3n || tracker.sheared(rid) || td.action_type !== 'interact') return;
        tracker.apply(rid, [{ key: 'flags', value: { sheared: true } }]);
        slots[td.hotbar_slot] = { ...held, damage: (held.damage ?? 0) + 1 };
        lying.push({ colour: tracker.colourOf(rid), n: 2 });
      },
    },
    isBaby: (r) => r === 3n,
    sheep: tracker,
    pickUp: (at) => {
      log.push(`pickup ${Math.round(at.x)}`);
      const got: Record<string, number> = {};
      for (const w of lying.splice(0)) {
        const name = `${w.colour}_wool`;
        const k = slots.findIndex((x, i) => i >= 9 && (x === null || x.name === name));
        slots[k] = item(name, (slots[k]?.count ?? 0) + w.n);
        got[name] = (got[name] ?? 0) + w.n;
      }
      return Promise.resolve(got);
    },
    wearLimit: () => 10,
    threat: () => (o.hostileAfter !== undefined && clicks >= o.hostileAfter ? 'a zombie 7 blocks away' : undefined),
    ...(o.pen
      ? {
          penOf: () => o.pen,
          penAt: () => o.pen,
          leavePen: (pen: Pen) => {
            log.push(`leave ${pen.id}`);
            return Promise.resolve({ ok: true, closed: 1 });
          },
          closeGates: (pen: Pen) => {
            log.push(`close ${pen.id}`);
            return Promise.resolve(0);
          },
        }
      : {}),
  });
  const lying: { colour: string; n: number }[] = [];
  const areas = [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }];
  return { shearer, slots, sent, log, tracker, areas };
}

describe('the Shearer', () => {
  it('shears the white and the red sheep with a right click, picks the wool up; the lamb and the sheared one left', async () => {
    const r = shearRig();
    const res = await r.shearer.shear({ areas: r.areas }, () => false);
    expect(res).toMatchObject({ ok: true, reason: 'done', sheared: 2, sheep: { white: 1, red: 1 }, wool: { white: 2, red: 2 }, refused: 0 });
    expect(res.seen).toMatchObject({ lambs: 1, sheared: 1 });
    expect(res.perSheep).toHaveLength(2);
    const tx = r.sent.filter((s) => s.name === 'inventory_transaction').map((s) => (s.params.transaction as { transaction_data: { action_type: string; entity_runtime_id: bigint } }).transaction_data);
    // never an attack; never the lamb (#3), the sheared sheep (#4) or the cow (#5)
    expect(tx.every((t) => t.action_type === 'interact')).toBe(true);
    expect(tx.map((t) => Number(t.entity_runtime_id)).sort()).toEqual([1, 2]);
    expect(r.log).toContain('pull'); // the shears into the hotbar
    expect(r.slots[1]).toMatchObject({ name: 'shears', damage: 6 });
    expect(r.log.filter((l) => l.startsWith('goto')).every((l) => l.endsWith('closeDoors'))).toBe(true);
    expect(shearTransaction).toBeTypeOf('function');
  });

  it('one colour, n at most; a refusal is left alone; a hostile ends it; no shears', async () => {
    const red = await shearRig().shearer.shear({ areas: shearRig().areas, colour: 'red' }, () => false);
    expect(red).toMatchObject({ sheared: 1, sheep: { red: 1 } });
    const one = await shearRig().shearer.shear({ areas: shearRig().areas, max: 1 }, () => false);
    expect(one.sheared).toBe(1);
    const ref = shearRig({ refuse: true });
    expect(await ref.shearer.shear({ areas: ref.areas, max: 1 }, () => false)).toMatchObject({ reason: 'refused', sheared: 0 });
    expect(ref.shearer.ignored(1n)).toBe(true);
    const h = shearRig({ hostileAfter: 1 });
    expect(await h.shearer.shear({ areas: h.areas }, () => false)).toMatchObject({ reason: 'hostile', sheared: 1, threat: 'a zombie 7 blocks away' });
    const none = shearRig({ shears: null });
    expect((await none.shearer.shear({ areas: none.areas }, () => false)).reason).toBe('no_shears');
    // shears worn down to toolWearLimit (10 uses kept): not used
    const worn = shearRig({ shears: item('shears', 1, { damage: 230 }) });
    expect((await worn.shearer.shear({ areas: worn.areas }, () => false)).reason).toBe('no_shears');
    expect(worn.sent).toHaveLength(0);
  });

  it('in a pen: the gate closed behind after each walk and pickup, the pen left at the end', async () => {
    const pen: Pen = { id: '5,0,-2', y: 0, min: { x: 5, z: -2 }, max: { x: 10, z: 2 }, cells: 30, fences: 26 };
    const r = shearRig({ pen });
    await r.shearer.shear({ areas: r.areas }, () => false);
    expect(r.log.filter((l) => l.startsWith('close')).length).toBeGreaterThanOrEqual(2);
    expect(r.log[r.log.length - 1]).toBe('leave 5,0,-2');
  });
});

/** The job: the shears from the store, crafted from 2 iron, or why none. */
function jobDeps(o: { shears: boolean; stored?: boolean; iron?: number; craftOk?: boolean }): { d: ShearDeps; calls: string[] } {
  const calls: string[] = [];
  let have = o.shears;
  const d: ShearDeps = {
    shearer: {
      shearsSlot: () => (have ? 3 : undefined),
      count: () => ({ targets: [ent(1, 'sheep', 3, 0)], lambs: 1, sheared: 0, other: 0, woolly: { white: 1 } }),
      shear: () => Promise.resolve({ ok: true, reason: 'done', sheared: 1, sheep: { white: 1 }, wool: { white: 3 }, refused: 0, perSheep: [4200], ms: 4200 }),
    },
    source: {
      stored: () => o.stored ?? false,
      fromStore: () => {
        calls.push('store');
        have = true;
        return Promise.resolve({ got: 1 });
      },
      iron: () => o.iron ?? 0,
      craft: () => {
        calls.push('craft');
        have = o.craftOk ?? true;
        return Promise.resolve({ ok: o.craftOk ?? true, line: o.craftOk === false ? 'made no shears (no_table)' : 'crafted 1 shears' });
      },
    },
    areas: () => [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }],
    inventory: { slots: [] },
    cancel: () => undefined,
  };
  return { d, calls };
}

describe('the shear job', () => {
  it('the shears: carried, else out of the store, else crafted from 2 iron ingots, else why not', async () => {
    const a = jobDeps({ shears: true });
    expect(await new ShearJob({ radius: 16 }).run(a.d, () => false)).toMatchObject({ ok: true, sheared: 1 });
    expect(a.calls).toEqual([]);
    const b = jobDeps({ shears: false, stored: true, iron: 4 });
    expect((await new ShearJob({ radius: 16 }).run(b.d, () => false)).shears).toBe('shears from my boxes or the chests at home');
    expect(b.calls).toEqual(['store']);
    const c = jobDeps({ shears: false, iron: 2 });
    const rc = await new ShearJob({ radius: 16 }).run(c.d, () => false);
    expect(rc.shears).toBe('shears crafted from 2 iron ingots');
    expect(c.calls).toEqual(['craft']);
    const none = await new ShearJob({ radius: 16 }).run(jobDeps({ shears: false, iron: 1 }).d, () => false);
    expect(none).toMatchObject({ ok: false, reason: 'no_shears', short: 'no shears (carried, in my boxes or at home) and no 2 iron ingots to make some' });
  });

  it('the replies: counts by colour, the time a sheep, what was left', () => {
    const line = shearReply({ ok: true, sheared: 3, sheep: { white: 2, red: 1 }, wool: { white: 5, red: 2 }, refused: 0, perSheep: [9000, 8000, 7600], reason: 'done', ms: 31_000, seen: { targets: [], lambs: 1, sheared: 3, other: 0, woolly: {} } }, item('shears', 1, { damage: 7 }));
    expect(line).toBe('shear: 3 sheep sheared (2 white, 1 red), 7 wool picked up (5 white, 2 red) in 31 s, 8.2 s a sheep; left: 1 lamb; shears 231 uses left'); // (Track RF30: the 3 sheared at the end are this run's)
    expect(shearReply({ ok: false, sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], reason: 'no_sheep', ms: 5, short: 'no sheep to shear within 16 blocks or in the pen at home (1 lamb, 2 sheared)' })).toBe('shear: no sheep sheared; no sheep to shear within 16 blocks or in the pen at home (1 lamb, 2 sheared)');
  });

  it('the arguments', () => {
    expect(parseShearArgs([])).toEqual({ radius: 16 });
    expect(parseShearArgs(['3', 'red', 'r24'])).toEqual({ max: 3, colour: 'red', radius: 24 });
    expect(parseShearArgs(['radius', '30', 'light_gray'])).toEqual({ radius: 30, colour: 'light_gray' });
    expect(parseShearArgs(['99'])).toMatchObject({ error: 'n is 1 to 64 sheep' });
    expect(parseShearArgs(['r2'])).toMatchObject({ error: 'the radius is 4 to 48' });
    expect(parseShearArgs(['wood'])).toMatchObject({ error: '"wood" is no count, colour or r<radius>' });
    expect(parseEggArgs([])).toEqual({ radius: 16 });
    expect(parseEggArgs(['r32'])).toEqual({ radius: 32 });
    expect(parseEggArgs(['20'])).toEqual({ radius: 20 });
    expect(parseEggArgs(['r99'])).toMatchObject({ error: 'the radius is 4 to 48' });
  });
});

describe('the eggs', () => {
  it('counted by kind, stacks of 16; the room; the line', () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => (i < 33 ? item('cobblestone', 64) : null));
    slots[33] = item('egg', 16);
    slots[34] = item('egg', 9);
    slots[35] = item('brown_egg', 2);
    expect(eggCounts(slots)).toEqual({ total: 27, by: { egg: 25, brown_egg: 2 } });
    expect(eggRoom(slots, 'egg')).toBe(7); // the full stack takes none, the 9 takes 7: no empty slot
    expect(eggRoom(slots, 'blue_egg')).toBe(0);
    expect(eggRoom([null], 'egg')).toBe(36 * 16);
    expect(eggLine({ egg: 4 })).toBe('4 eggs');
    expect(eggLine({ egg: 4, brown_egg: 1 })).toBe('5 eggs (4 egg, 1 brown egg)');
    expect(eggLine({})).toBe('no eggs');
  });

  it('the eggs of the areas, not the bot\'s own throws, nearest first', () => {
    const list = [egg(1, 5, 0), egg(2, 2, 0, 'brown_egg'), egg(3, 40, 0), { ...ent(4, 'item', 1, 0), item: item('feather') }, egg(5, 3, 0), egg(6, 31, 0)];
    const got = eggTargets(list, { areas: [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }, { center: { x: 30, y: 0, z: 0 }, radius: 2, dy: 4 }], me: { x: 0, y: 0, z: 0 }, ignore: (r) => r === 5n });
    expect(got.map((e) => Number(e.runtimeId))).toEqual([2, 1, 6]);
  });

  it('the picker: in through the gate (closed behind), the pen\'s eggs, out with its gates closed', async () => {
    const pen: Pen = { id: '10,0,-2', y: 0, min: { x: 10, z: -2 }, max: { x: 14, z: 2 }, cells: 25, fences: 24 };
    const entities = new Map<bigint, EntityInfo>([[1n, egg(1, 11.5, 0.5)], [2n, egg(2, 13.5, 1.5)], [3n, egg(3, 3.5, 0.5, 'blue_egg')]]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const pos = { x: 0, y: 0, z: 0 };
    const log: string[] = [];
    const inPen = (p: Vec3) => p.x >= 10 && p.x < 15 && p.z >= -2 && p.z < 3;
    const picker = new EggPicker({
      entities: () => entities,
      mover: {
        goto: (g, o) => {
          if (g.type === 'near') Object.assign(pos, { x: g.p.x, z: g.p.z });
          log.push(`goto${o?.closeDoors ? ' closeDoors' : ''}`);
          return Promise.resolve({ ok: true });
        },
      },
      position: () => pos,
      inventory: { slots },
      collect: (origin, r) => {
        log.push(`collect ${Math.round(origin.x)} r${Math.round(r * 10) / 10}`);
        for (const [k, e] of [...entities]) {
          if (Math.hypot(e.pos.x - origin.x, e.pos.z - origin.z) > r) continue;
          const name = e.item!.name;
          const i = slots.findIndex((s) => s === null || s.name === name);
          slots[i] = item(name, (slots[i]?.count ?? 0) + 1);
          entities.delete(k);
        }
        return Promise.resolve({ gained: {} });
      },
      penAt: (p) => (inPen(p) ? pen : undefined),
      leavePen: (p) => {
        log.push(`leave ${p.id}`);
        Object.assign(pos, { x: 8, z: 0 });
        return Promise.resolve({ ok: true, closed: 1 });
      },
      closeGates: (p) => {
        log.push(`close ${p.id}`);
        return Promise.resolve(0);
      },
    });
    const r = await picker.pick([{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }], () => false);
    expect(r).toMatchObject({ ok: true, reason: 'done', picked: { egg: 2, blue_egg: 1 }, seen: 3, left: 0, pens: 1 });
    // the loose egg first (nearest), then into the pen through the gate, its eggs in one pickup, out again
    expect(log).toEqual(['collect 4 r3', 'goto closeDoors', 'close 10,0,-2', 'collect 13 r4.5', 'close 10,0,-2', 'leave 10,0,-2']);
    expect(eggsReply({ ...r, ms: 9000 }, 3)).toBe('eggs: 3 eggs (2 egg, 1 blue egg) picked up in 9 s, 3.0 s an egg; 3 carried');
  });

  it('kept: never junk, never dropped first', () => {
    for (const n of ['egg', 'brown_egg', 'blue_egg']) expect(dropFirst(n), n).toBe(false);
  });
});

describe('the eggs chore (autoEggs)', () => {
  function chore(o: { on: boolean; eggs: number; day?: boolean; home?: boolean }) {
    const settings = new RuntimeSettings();
    if (o.on) settings.set('autoEggs', true);
    const processes = new ProcessManager();
    const lying = Array.from({ length: o.eggs }, (_, i) => egg(i + 1, 3, 0));
    let t = 0;
    const c = new EggsChore({
      processes,
      settings,
      picker: { pick: () => Promise.resolve({ ok: true, reason: 'done', picked: { egg: o.eggs }, seen: o.eggs, left: 0, pens: 1, ms: 1000 }), targets: () => lying },
      inventory: { slots: [] },
      position: () => ({ x: 0.5, y: 0, z: 0.5 }),
      home: () => (o.home === false ? undefined : { x: 0, y: 0, z: 0 }),
      isDay: () => o.day ?? true,
      threat: () => undefined,
      cancel: () => undefined,
      now: () => (t += 2000),
    });
    return c;
  }
  it('off by default; on: by day at home with eggs lying', () => {
    expect(new RuntimeSettings().get('autoEggs')).toBe(false);
    expect(SETTING_GROUPS.find(([g]) => g === 'food')?.[1]).toContain('autoEggs');
    expect(chore({ on: false, eggs: 3 }).wants()).toBe(false);
    expect(chore({ on: true, eggs: 0 }).wants()).toBe(false);
    expect(chore({ on: true, eggs: 3, day: false }).wants()).toBe(false);
    const nh = chore({ on: true, eggs: 3, home: false });
    expect(nh.wants()).toBe(false);
    expect(nh.lastWhy).toBe('no home set');
    expect(chore({ on: true, eggs: 3 }).wants()).toBe(true);
  });
});

describe('!get <colour>_wool: sheared before a sheep is killed', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-early-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const idx = (): RecipeIndex => {
    const i = new RecipeIndex((id) => fixture.items[String(id)]);
    i.handle(fixture);
    return i;
  };
  it('a sheep of the colour near and shears to hand: a shear step for about 2 wool a sheep', () => {
    expect(sheepFor(1)).toBe(1);
    expect(sheepFor(4)).toBe(2);
    expect(sheepFor(5)).toBe(3);
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [], { shear: (c) => c === 'red' })).toEqual({ kind: 'shear', colour: 'red', item: 'red_wool', n: 4, command: 'shear 2 red' });
    // the bed's white wool too
    expect(nextAction(idx(), [{ item: 'white_wool', n: 3 }], [], { shear: () => true })).toMatchObject({ kind: 'shear', command: 'shear 2 white' });
  });

  it('no sheep of the colour to shear (or the shear step got none): the hunt as before', () => {
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [], { shear: () => false })).toMatchObject({ kind: 'hunt', command: 'kill sheep 4' });
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [], { shear: () => true, shearOff: new Set(['red']) })).toMatchObject({ kind: 'hunt', command: 'kill sheep 4' });
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [])).toMatchObject({ kind: 'hunt' });
  });

  it('a dye carried and no sheep of the colour: white wool and the dye in the grid, the white wool sheared first', () => {
    const shearWhite = { shear: (c: string) => c === 'white' };
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [item('red_dye', 3)], shearWhite)).toEqual({ kind: 'shear', colour: 'white', item: 'white_wool', n: 3, command: 'shear 2 white' });
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [item('red_dye', 3), item('white_wool', 2)], shearWhite)).toEqual({ kind: 'craft', item: 'red_wool', n: 2, command: 'craft red_wool 2' });
    // a red sheep near wins over the dye (no dye spent)
    expect(nextAction(idx(), [{ item: 'red_wool', n: 4 }], [item('red_dye', 3), item('white_wool', 2)], { shear: () => true })).toMatchObject({ kind: 'shear', colour: 'red' });
  });
});

describe('wiring', () => {
  it('!shear and !eggs are a member\'s', () => {
    expect(COMMAND_ROLES.shear).toBe('member');
    expect(COMMAND_ROLES.eggs).toBe('member');
  });
});
