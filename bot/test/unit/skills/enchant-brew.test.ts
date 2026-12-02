// Decision 0163: the enchanting table and the brewing stand. The offers from a packet captured on BDS 1.26.60.6
// (fixtures/enchant-options-1.26.60.json: a diamond pickaxe at a table with 15 bookshelves), the choice, the power, the
// refusal of an enchanted item, the brewing steps and the line that says what is missing, the wire of one enchant and
// one round at the stand against fakes, and the roles.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bottleRoomWhy, bottleSlots, fillWhy, NO_BOTTLE_ROOM, parseBrewCommand, parseEnchantArgs } from '../../../src/chat/commands-enchant.ts';
import { COMMAND_ROLES, requiredRole } from '../../../src/chat/roles.ts';
import { Brewer, holdsWords } from '../../../src/skills/brew/brewer.ts';
import { brewSteps, missingLine, parseBrewArgs, planBrew, potionText, POTIONS, requestText, shortOf, type BrewRequest } from '../../../src/skills/brew/recipes.ts';
import { Enchanter, type ScreenDeps } from '../../../src/skills/enchant/enchanter.ts';
import { candidates, chooseOffer, enchantedRefusal, enchantIdOf, enchantText, optionNetworkId, parseOffers, tablePower, tableTakes, type Offer } from '../../../src/skills/enchant/table.ts';
import { BrewJob, type BrewDeps } from '../../../src/tasks/process/brew.ts';
import { EnchantJob, enchantLine, type EnchantDeps } from '../../../src/tasks/process/enchant.ts';
import { nearWalk } from '../../../src/skills/nav/nearway.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/enchant-options-1.26.60.json', import.meta.url), 'utf8')) as unknown;

const item = (name: string, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0, ...o });
const empty = (): (ItemStack | null)[] => Array.from({ length: 36 }, () => null);
const potion = (aux: number, o: Partial<ItemStack> = {}): ItemStack => item('potion', { metadata: aux, ...o });
const errOf = (v: unknown): string => (typeof v === 'object' && v !== null && 'error' in v ? String(v.error) : '');

describe('the offers (player_enchant_options)', () => {
  const offers = parseOffers(FIXTURE);

  it('reads the three offers of the captured packet: costs, every enchantment, the recipe id', () => {
    expect(offers.map((o) => o.cost)).toEqual([7, 16, 30]);
    expect(offers.map((o) => o.take)).toEqual([1, 2, 3]);
    expect(offers[0]!.enchants).toEqual([{ id: 15, lvl: 1 }]);
    expect(offers[1]!.enchants).toEqual([
      { id: 16, lvl: 1 },
      { id: 17, lvl: 2 },
    ]);
    expect(offers[2]!.enchants.map(enchantText)).toEqual(['Fortune II', 'Unbreaking III', 'Efficiency IV']);
    // read as zigzag by minecraft-data, sent plain by BDS: -2389, 2389, -2390 are the recipes 4777, 4778, 4779
    expect(offers.map((o) => o.recipe)).toEqual([4777, 4778, 4779]);
  });

  it('turns the read option id back into the one the choice names', () => {
    expect([-1, 1, -2, 2, 0].map(optionNetworkId)).toEqual([1, 2, 3, 4, 0]);
  });

  it('an empty or broken packet is no offer', () => {
    expect(parseOffers({ options: [] })).toEqual([]);
    expect(parseOffers(undefined)).toEqual([]);
    expect(parseOffers({})).toEqual([]);
  });

  it('names enchantments both ways', () => {
    expect(enchantIdOf('silk_touch')).toBe(16);
    expect(enchantIdOf('Silk Touch')).toBe(16);
    expect(enchantIdOf('fortune')).toBe(18);
    expect(enchantIdOf('mending')).toBe(26);
    expect(enchantIdOf('binding')).toBe(27);
    expect(enchantIdOf('nonsense')).toBeUndefined();
    expect(enchantText({ id: 16, lvl: 1 })).toBe('Silk Touch');
    expect(enchantText({ id: 0, lvl: 4 })).toBe('Protection IV');
  });
});

describe('the choice', () => {
  const offers = parseOffers(FIXTURE);

  it('best: the highest it can pay; cheap: the lowest', () => {
    const best = chooseOffer(offers, { kind: 'best' }, 30, 3);
    expect(best).toMatchObject({ ok: true, offer: { cost: 30, take: 3 } });
    expect(best.ok && best.why).toBe('the best of 3 offers: 7, 16, 30');
    expect(chooseOffer(offers, { kind: 'cheap' }, 30, 3)).toMatchObject({ ok: true, offer: { cost: 7, take: 1 } });
  });

  it('with level 20 the best it can pay is the second; with 2 lapis too', () => {
    const c = chooseOffer(offers, { kind: 'best' }, 20, 3);
    expect(c).toMatchObject({ ok: true, offer: { cost: 16 } });
    expect(c.ok && c.why).toContain('the best I can pay');
    expect(chooseOffer(offers, { kind: 'best' }, 30, 2)).toMatchObject({ ok: true, offer: { cost: 16 } });
    expect(chooseOffer(offers, { kind: 'best' }, 30, 1)).toMatchObject({ ok: true, offer: { cost: 7 } });
  });

  it('too few levels: says the cheapest offer and what it has', () => {
    const c = chooseOffer(offers, { kind: 'best' }, 5, 3);
    expect(c).toEqual({ ok: false, why: 'the cheapest offer needs level 7 and 1 lapis, and I have level 5 and 3 lapis' });
  });

  it('an enchantment: the offer naming it at its highest level; none naming it says what was offered', () => {
    expect(chooseOffer(offers, { kind: 'enchant', id: 17 }, 30, 3)).toMatchObject({ ok: true, offer: { cost: 30 } });
    expect(chooseOffer(offers, { kind: 'enchant', id: 16 }, 30, 3)).toMatchObject({ ok: true, offer: { cost: 16 } });
    expect(chooseOffer(offers, { kind: 'enchant', id: 15 }, 30, 3)).toMatchObject({ ok: true, offer: { cost: 30 } }); // Efficiency IV over I
    expect(chooseOffer(offers, { kind: 'enchant', id: 15 }, 10, 3)).toMatchObject({ ok: true, offer: { cost: 7 } });
    const none = chooseOffer(offers, { kind: 'enchant', id: 0 }, 30, 3);
    expect(none.ok).toBe(false);
    expect(!none.ok && none.why).toMatch(/^none of the offers has Protection \(7: Efficiency I; 16: Silk Touch, Unbreaking II; 30: /);
    const poor = chooseOffer(offers, { kind: 'enchant', id: 18 }, 12, 3);
    expect(!poor.ok && poor.why).toBe('the offer with Fortune needs level 30, 3 levels and 3 lapis, and I have level 12 and 3 lapis');
  });

  it('no offers: the table offers nothing', () => {
    expect(chooseOffer([], { kind: 'best' }, 30, 3)).toEqual({ ok: false, why: 'the table offers nothing for it' });
  });
});

describe('the power (bookshelves)', () => {
  const T: Vec3 = { x: 0, y: 64, z: 0 };
  const world = (cells: Vec3[], extra: Record<string, string> = {}) => {
    const set = new Map(cells.map((c) => [`${c.x},${c.y},${c.z}`, 'bookshelf']));
    for (const [k, v] of Object.entries(extra)) set.set(k, v);
    return (p: Vec3): BlockInfo | undefined => {
      const n = set.get(`${p.x},${p.y},${p.z}`);
      return n ? ({ name: n } as BlockInfo) : ({ name: 'air' } as BlockInfo);
    };
  };
  // the e2e's layout: 11 at the table's level on three sides of the ring, 4 more on top
  const low: Vec3[] = [];
  for (let dz = -2; dz <= 2; dz++) low.push({ x: 2, y: 64, z: dz });
  for (const dz of [-2, 2]) for (let dx = -1; dx <= 1; dx++) low.push({ x: dx, y: 64, z: dz });
  const shelves = [...low, ...low.slice(0, 4).map((p) => ({ ...p, y: 65 }))];

  it('15 bookshelves two blocks out: power 15', () => {
    expect(shelves.length).toBe(15);
    expect(tablePower(world(shelves), T)).toEqual({ shelves: 15, blocked: 0, power: 15 });
  });

  it('more than 15 count as 15; none is 0', () => {
    const all: Vec3[] = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === 2) for (const y of [64, 65]) all.push({ x: dx, y, z: dz });
    expect(tablePower(world(all), T)).toEqual({ shelves: 32, blocked: 0, power: 15 });
    expect(tablePower(world([]), T).power).toBe(0);
  });

  it('a block between hides the bookshelves behind it; one next to the table or three out never counts', () => {
    const p = tablePower(world(shelves, { '1,64,0': 'torch' }), T);
    // the cell (1, 64, 0) is between the table and (2, 64, 0) and (2, 65, 0)
    expect(p.blocked).toBe(2);
    expect(p.power).toBe(13);
    expect(tablePower(world([{ x: 1, y: 64, z: 0 }, { x: 3, y: 64, z: 0 }]), T).power).toBe(0);
  });
});

describe('what goes on the table', () => {
  it('tools, weapons, armour and books; not an elytra or a stick', () => {
    expect(tableTakes('diamond_pickaxe')).toBe(true);
    expect(tableTakes('iron_chestplate')).toBe(true);
    expect(tableTakes('book')).toBe(true);
    expect(tableTakes('elytra')).toBe(false);
    expect(tableTakes('stick')).toBe(false);
  });

  it('an enchanted item, Mending above all, is refused unless the owner names it', () => {
    const mending = item('diamond_pickaxe', { enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] });
    expect(enchantedRefusal(mending, { named: false, owner: true })).toBe('my diamond pickaxe has Mending, and I never put an enchanted item on the table (the owner can name it exactly: slot <n>)');
    expect(enchantedRefusal(mending, { named: true, owner: false })).toBe('my diamond pickaxe has Mending: only the owner may name an enchanted item for that');
    expect(enchantedRefusal(mending, { named: true, owner: true })).toBeUndefined();
    expect(enchantedRefusal(item('iron_sword', { enchants: [{ id: 9, lvl: 2 }] }), { named: false, owner: false })).toMatch(/is enchanted \(Sharpness II\)/);
    expect(enchantedRefusal(item('iron_sword'), { named: false, owner: false })).toBeUndefined();
  });

  it('by name the plain stack goes first', () => {
    const slots = empty();
    slots[2] = item('diamond_pickaxe', { enchants: [{ id: 26, lvl: 1 }] });
    slots[5] = item('diamond_pickaxe');
    expect(candidates(slots, 'diamond_pickaxe')).toEqual([5, 2]);
  });

  it('parses !enchant', () => {
    expect(parseEnchantArgs(['diamond_pickaxe'])).toEqual({ item: 'diamond_pickaxe', ask: { kind: 'best' } });
    expect(parseEnchantArgs(['diamond_pickaxe', 'cheap'])).toEqual({ item: 'diamond_pickaxe', ask: { kind: 'cheap' } });
    expect(parseEnchantArgs(['book', 'silk', 'touch'])).toEqual({ item: 'book', ask: { kind: 'enchant', id: 16 } });
    expect(parseEnchantArgs(['slot', '3', 'best', 'at', 'lab'])).toEqual({ slot: 3, ask: { kind: 'best' }, at: 'lab' });
    expect(parseEnchantArgs(['status'])).toBe('status');
    expect(errOf(parseEnchantArgs(['elytra']))).toContain('does not enchant elytra');
    expect(errOf(parseEnchantArgs(['slot', '40']))).toContain('usage');
    expect(errOf(parseEnchantArgs(['iron_sword', 'shiny']))).toContain('no enchantment I know');
  });
});

describe('the brewing steps', () => {
  const by = (name: string) => POTIONS.find((p) => p.name === name)!;
  const req = (name: string, o: Partial<BrewRequest> = {}): BrewRequest => ({ potion: by(name), splash: false, n: 3, ...o });

  it('healing: water bottles, nether wart to awkward, glistering melon to healing', () => {
    expect(brewSteps(req('healing')).map((s) => [s.ingredient, potionText(s.from), potionText(s.to)])).toEqual([
      ['nether_wart', 'water bottle', 'awkward potion'],
      ['glistering_melon_slice', 'awkward potion', 'healing potion'],
    ]);
  });

  it('long, strong and splash take one more ingredient each', () => {
    expect(brewSteps(req('swiftness', { modifier: 'long' })).map((s) => s.ingredient)).toEqual(['nether_wart', 'sugar', 'redstone']);
    expect(brewSteps(req('healing', { modifier: 'strong', splash: true })).map((s) => s.ingredient)).toEqual(['nether_wart', 'glistering_melon_slice', 'glowstone_dust', 'gunpowder']);
    expect(requestText(req('healing', { modifier: 'strong', splash: true }))).toBe('strong healing splash potion');
    expect(brewSteps(req('slow falling', { modifier: 'long' })).at(-1)!.to).toEqual({ item: 'potion', aux: 41 });
    expect(brewSteps(req('fire resistance', { splash: true })).at(-1)!.to).toEqual({ item: 'splash_potion', aux: 12 });
  });

  it('every potion of the brief, with the ingredients the game uses', () => {
    expect(Object.fromEntries(POTIONS.map((p) => [p.name, p.ingredient]))).toEqual({
      healing: 'glistering_melon_slice',
      regeneration: 'ghast_tear',
      'fire resistance': 'magma_cream',
      'night vision': 'golden_carrot',
      swiftness: 'sugar',
      strength: 'blaze_powder',
      'slow falling': 'phantom_membrane',
      'water breathing': 'pufferfish',
    });
  });

  it('parses !brew', () => {
    expect(parseBrewArgs(['healing', '3'])).toMatchObject({ potion: { name: 'healing' }, n: 3, splash: false });
    expect(parseBrewArgs(['fire', 'resistance'])).toMatchObject({ potion: { name: 'fire resistance' }, n: 3 });
    expect(parseBrewArgs(['long', 'night_vision', 'splash', '6'])).toMatchObject({ potion: { name: 'night vision' }, modifier: 'long', splash: true, n: 6 });
    expect(parseBrewArgs(['strong', 'fire_resistance'])).toEqual({ error: 'fire resistance has no strong form (long: redstone)' });
    expect(parseBrewArgs(['healing', '13'])).toEqual({ error: 'n is 1..12' });
    expect(errOf(parseBrewArgs(['coffee']))).toContain('I brew healing, regeneration');
    expect(parseBrewCommand(['healing', '2', 'at', 'lab'])).toMatchObject({ n: 2, at: 'lab' });
  });

  it('the plan: rounds of 3, one ingredient a step a round, glass bottles for the water bottles short', () => {
    const p = planBrew(req('healing', { n: 4 }), (item, aux) => (item === 'potion' && aux === 0 ? 1 : 0));
    expect(p).toMatchObject({ start: 0, rounds: 2, fill: 3, brews: 4 });
    expect([...p.ingredients]).toEqual([
      ['nether_wart', 2],
      ['glistering_melon_slice', 2],
    ]);
  });

  it('awkward potions carried skip the nether wart', () => {
    const p = planBrew(req('healing'), (item, aux) => (item === 'potion' && aux === 4 ? 3 : 0));
    expect(p).toMatchObject({ start: 1, fill: 0, brews: 1 });
    expect([...p.ingredients]).toEqual([['glistering_melon_slice', 1]]);
  });

  it('what is short, in one line', () => {
    const r = req('healing');
    const p = planBrew(r, () => 0);
    const have = (n: string) => ({ nether_wart: 5, glass_bottle: 1 })[n] ?? 0;
    const short = shortOf(p, have);
    expect([...short]).toEqual([
      ['glistering_melon_slice', 1],
      ['glass_bottle', 2],
    ]);
    expect(missingLine(r, short)).toBe('brew: missing 1 glistering_melon_slice, 2 glass_bottle (or water bottles) for 3 healing potions (I looked in my inventory, my boxes and the chests at home I know)');
    expect(missingLine(r, new Map())).toBeUndefined();
  });
});

describe('the roles', () => {
  it('!enchant and !brew are a member\'s, as the other work', () => {
    expect(COMMAND_ROLES.enchant).toBe('member');
    expect(COMMAND_ROLES.brew).toBe('member');
    expect(requiredRole('enchant', ['slot', '3'])).toBe('member');
    expect(requiredRole('brew', ['healing', '3'])).toBe('member');
  });
});

// ---- fakes of the wire -------------------------------------------------------------------------------------------

function wire(o: { block: string; respond: (actions: Record<string, unknown>[]) => Record<string, unknown>; level?: number; windowType: string; onPlace?: (emit: (name: string, p: Record<string, unknown>) => void, actions: Record<string, unknown>[], windows: Map<number, (ItemStack | null)[]>, later: (ticks: number, fn: () => void) => void) => void }) {
  const handlers = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  const sent: { name: string; p: Record<string, unknown> }[] = [];
  const openFns = new Set<(c: { id: number; type: string; pos: Vec3 }) => void>();
  const closeFns = new Set<(id: number, byServer: boolean) => void>();
  const windows = new Map<number, (ItemStack | null)[]>([[0, empty()]]);
  let gen = 0;
  const self = { level: o.level };
  const emit = (name: string, p: Record<string, unknown>) => (handlers.get(name) ?? []).forEach((f) => f(p));
  const containers = {
    open: undefined as { id: number; type: string; pos: Vec3 } | undefined,
    onOpen: (fn: (c: { id: number; type: string; pos: Vec3 }) => void) => (openFns.add(fn), () => openFns.delete(fn)),
    onClose: (fn: (id: number, b: boolean) => void) => (closeFns.add(fn), () => closeFns.delete(fn)),
    close: (id: number) => {
      sent.push({ name: 'container_close', p: { window_id: id } });
      containers.open = undefined;
      for (const f of [...closeFns]) f(id, false);
    },
  };
  let tick = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const later = (ticks: number, fn: () => void): void => void timers.push({ at: tick + ticks, fn });
  const source = {
    on: (name: string, fn: (p: Record<string, unknown>) => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return () => handlers.set(name, (handlers.get(name) ?? []).filter((f) => f !== fn));
    },
    queue: (name: string, p: Record<string, unknown>) => {
      sent.push({ name, p });
      if (name === 'inventory_transaction') {
        const c = { id: 2, type: o.windowType, pos: { x: 2, y: 0, z: 0 } };
        containers.open = c;
        windows.set(2, Array.from({ length: 5 }, () => null));
        queueMicrotask(() => openFns.forEach((f) => f(c)));
      }
      if (name === 'item_stack_request') {
        const req = (p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!;
        const res: Record<string, unknown> = { request_id: req.request_id, ...o.respond(req.actions) };
        queueMicrotask(() => {
          emit('item_stack_response', { responses: [res] });
          if (res.status === 'ok') o.onPlace?.(emit, req.actions, windows, later);
        });
      }
    },
  };
  const inventory = {
    get slots() {
      return windows.get(0)!;
    },
    selected: 0,
    get contentGeneration() {
      return gen;
    },
    window: (id: number) => (windows.has(id) ? { slots: windows.get(id)! } : undefined),
    setItem: (w: number, s: number, it: ItemStack | null) => {
      if (!windows.has(w)) windows.set(w, []);
      windows.get(w)![s] = it;
    },
    rawItem: () => undefined,
    requestResync: () => {
      gen++;
    },
  };
  const deps: ScreenDeps = {
    source,
    loop: {
      state: { pos: { x: 0.5, y: 0, z: 0.5 }, ready: true },
      setCommand: () => undefined,
      waitTicks: async (n: number) => {
        for (let i = 0; i < n; i++) {
          tick++;
          for (const t of timers.filter((x) => x.at <= tick)) {
            timers.splice(timers.indexOf(t), 1);
            t.fn();
          }
          await Promise.resolve();
        }
      },
    },
    world: { blockAt: () => ({ name: o.block }) as BlockInfo, chunks: { runtimeIdAt: () => 1 }, inventory, self },
    containers,
  };
  return { deps, sent, inventory, self, windows, emit };
}

const requests = (sent: { name: string; p: Record<string, unknown> }[]) => sent.filter((s) => s.name === 'item_stack_request').map((s) => (s.p.requests as { request_id: number; actions: Record<string, unknown>[] }[])[0]!);
const dest = (a: Record<string, unknown>) => (a.destination as { slot_type: { container_id: string }; slot: number } | undefined);
const src = (a: Record<string, unknown>) => (a.source as { slot_type: { container_id: string }; slot: number; stack_id: number } | undefined);

describe('one enchant over the protocol (Enchanter)', () => {
  it('fills the table, reads the offers, names the recipe of the best, takes the lapis left back', async () => {
    const w = wire({
      block: 'enchanting_table',
      windowType: 'enchantment',
      level: 30,
      respond: (actions) => {
        const a = actions[0]!;
        if (a.type_id === 'craft_recipe') return { status: 'ok', containers: [{ slot_type: { container_id: 'hotbar' }, slots: [{ slot: 1, count: 1, item_stack_id: 99 }] }, { slot_type: { container_id: 'enchanting_lapis' }, slots: [{ slot: 15, count: 1, item_stack_id: 61 }] }] };
        const d = dest(a)!;
        if (d.slot_type.container_id === 'enchanting_input') return { status: 'ok', containers: [{ slot_type: { container_id: 'enchanting_input' }, slots: [{ slot: 14, count: 1, item_stack_id: 60 }] }] };
        if (d.slot_type.container_id === 'enchanting_lapis') return { status: 'ok', containers: [{ slot_type: { container_id: 'enchanting_lapis' }, slots: [{ slot: 15, count: 4, item_stack_id: 61 }] }] };
        return { status: 'ok', containers: [] };
      },
      onPlace: (emit, actions) => {
        if (dest(actions[0]!)?.slot_type.container_id === 'enchanting_input') emit('player_enchant_options', FIXTURE as Record<string, unknown>);
      },
    });
    const e = new Enchanter(w.deps);
    w.inventory.slots[1] = item('diamond_pickaxe', { stackId: 10 });
    w.inventory.slots[2] = item('lapis_lazuli', { count: 4, stackId: 11 });
    const r = await e.enchant({ x: 2, y: 0, z: 0 }, 1, { kind: 'best' });
    expect(r).toMatchObject({ ok: true, chosen: { cost: 30, take: 3, recipe: 4779 }, lapisUsed: 3, slot: 1 });
    const reqs = requests(w.sent);
    expect(reqs[0]!.actions.map((a) => [a.type_id, a.count, dest(a)!.slot_type.container_id, dest(a)!.slot])).toEqual([['place', 1, 'enchanting_input', 14]]);
    expect(reqs[1]!.actions.map((a) => [a.type_id, a.count, dest(a)!.slot_type.container_id, dest(a)!.slot])).toEqual([['place', 3, 'enchanting_lapis', 15]]);
    const craft = reqs[2]!;
    expect(craft.request_id).toBe(-600005);
    expect(craft.actions[0]).toEqual({ type_id: 'craft_recipe', legacy_type_id: 12, recipe_network_id: 4779, times_crafted: 1 });
    expect(craft.actions.slice(1).map((a) => [a.type_id, a.count, src(a)!.slot_type.container_id, src(a)!.stack_id])).toEqual([
      ['consume', 1, 'enchanting_input', 60],
      ['consume', 3, 'enchanting_lapis', 61],
      ['place', 1, 'creative_output', craft.request_id],
    ]);
    expect(dest(craft.actions[3]!)).toMatchObject({ slot_type: { container_id: 'hotbar' }, slot: 1 });
    // the lapis left in the table comes back before the screen closes
    expect(reqs[3]!.actions[0]).toMatchObject({ type_id: 'place', count: 1, source: { slot_type: { container_id: 'enchanting_lapis' }, slot: 15, stack_id: 61 } });
    const closeAt = w.sent.findIndex((s) => s.name === 'container_close');
    expect(closeAt).toBeGreaterThan(w.sent.indexOf(w.sent.filter((s) => s.name === 'item_stack_request')[3]!));
    expect(w.inventory.slots[1]).toMatchObject({ name: 'diamond_pickaxe', enchants: [{ id: 18, lvl: 2 }, { id: 17, lvl: 3 }, { id: 15, lvl: 4 }] });
    expect(w.inventory.slots[2]).toMatchObject({ name: 'lapis_lazuli', count: 2 });
    e.dispose();
  });

  it('no offers (an enchanted item): nothing chosen, the item and the lapis come back out', async () => {
    const w = wire({
      block: 'enchanting_table',
      windowType: 'enchantment',
      level: 30,
      respond: (actions) => {
        const d = dest(actions[0]!)!;
        if (d.slot_type.container_id === 'enchanting_input') return { status: 'ok', containers: [{ slot_type: { container_id: 'enchanting_input' }, slots: [{ slot: 14, count: 1, item_stack_id: 60 }] }] };
        if (d.slot_type.container_id === 'enchanting_lapis') return { status: 'ok', containers: [{ slot_type: { container_id: 'enchanting_lapis' }, slots: [{ slot: 15, count: 3, item_stack_id: 61 }] }] };
        return { status: 'ok', containers: [] };
      },
      onPlace: (emit) => emit('player_enchant_options', { options: [] }),
    });
    const e = new Enchanter(w.deps);
    w.inventory.slots[1] = item('diamond_pickaxe', { stackId: 10, enchants: [{ id: 26, lvl: 1 }] });
    w.inventory.slots[2] = item('lapis_lazuli', { count: 3, stackId: 11 });
    const r = await e.enchant({ x: 2, y: 0, z: 0 }, 1, { kind: 'best' });
    expect(r).toMatchObject({ ok: false, reason: 'no_offers', offers: [] });
    const reqs = requests(w.sent);
    expect(reqs.some((q) => q.actions[0]!.type_id === 'craft_recipe')).toBe(false);
    expect(reqs.slice(2).map((q) => src(q.actions[0]!)!.slot_type.container_id).sort()).toEqual(['enchanting_input', 'enchanting_lapis']);
    expect(w.inventory.slots[1]).toMatchObject({ name: 'diamond_pickaxe' });
    expect(w.inventory.slots[2]).toMatchObject({ name: 'lapis_lazuli', count: 3 });
    e.dispose();
  });
});

describe('one round at the stand (Brewer)', () => {
  it('fuel into an empty tank, three water bottles, nether wart, 20 s, the bottles back', async () => {
    const w = wire({
      block: 'brewing_stand',
      windowType: 'brewing_stand',
      respond: () => ({ status: 'ok', containers: [] }),
      onPlace: (emit, actions, windows, later) => {
        const d = dest(actions[0]!);
        // into an empty tank the powder burns at once: the tank fills, and the server's inventory_slot empties the fuel slot
        if (d?.slot_type.container_id === 'brewing_fuel') {
          emit('container_set_data', { window_id: 2, property: 1, value: 20 });
          windows.get(2)![4] = null;
        }
        if (d?.slot_type.container_id === 'brewing_input') {
          emit('container_set_data', { window_id: 2, property: 0, value: 400 });
          later(400, () => {
            const win = windows.get(2)!;
            for (const k of [1, 2, 3]) win[k] = potion(4, { stackId: 30 + k });
            win[0] = null;
            emit('container_set_data', { window_id: 2, property: 0, value: 0 });
          });
        }
      },
    });
    const b = new Brewer(w.deps);
    w.emit('container_set_data', { window_id: 2, property: 1, value: 0 });
    for (const s of [0, 3, 4]) w.inventory.slots[s] = potion(0, { stackId: 20 + s });
    w.inventory.slots[1] = item('nether_wart', { stackId: 21 });
    w.inventory.slots[2] = item('blaze_powder', { stackId: 22 });
    const steps = brewSteps({ potion: POTIONS[0]!, splash: false }).slice(0, 1);
    let stepped = 0;
    const r = await b.round({ x: 2, y: 0, z: 0 }, steps, 3, () => false, (n) => (stepped = n));
    expect(r).toMatchObject({ ok: true, steps: 1, made: 3, fuel: 20 });
    expect(stepped).toBe(1);
    const reqs = requests(w.sent);
    expect(reqs[0]!.request_id).toBe(-700001);
    expect(reqs[0]!.actions.map((a) => [dest(a)!.slot_type.container_id, dest(a)!.slot])).toEqual([['brewing_fuel', 4]]);
    expect(reqs[1]!.actions.map((a) => [dest(a)!.slot_type.container_id, dest(a)!.slot])).toEqual([
      ['brewing_result', 1],
      ['brewing_result', 2],
      ['brewing_result', 3],
    ]);
    expect(reqs[2]!.actions.map((a) => [src(a)!.slot, dest(a)!.slot_type.container_id, dest(a)!.slot])).toEqual([[1, 'brewing_input', 0]]);
    // each bottle back to an empty player slot of its own, with the stack id the brew gave it
    expect(reqs.slice(3).map((q) => [src(q.actions[0]!)!.slot_type.container_id, src(q.actions[0]!)!.stack_id])).toEqual([
      ['brewing_result', 33],
      ['brewing_result', 32],
      ['brewing_result', 31],
    ]);
    expect(new Set(reqs.slice(3).map((q) => dest(q.actions[0]!)!.slot)).size).toBe(3);
    expect(w.inventory.slots.filter((s) => s?.name === 'potion' && s.metadata === 4).length).toBe(3);
    expect(b.fuelKnown({ x: 2, y: 0, z: 0 })).toBe(20);
    b.dispose();
  });

  it('what a stand holds, the same things counted together: 4 sticks, them; 1 healing potion, it', () => {
    const stick = item('stick');
    expect(holdsWords([stick, stick, stick, stick])).toEqual({ text: '4 sticks', n: 4 });
    expect(holdsWords([potion(21)])).toEqual({ text: '1 healing potion', n: 1 });
    expect(holdsWords([potion(21), potion(21), item('blaze_powder', { count: 2 }), item('nether_wart')])).toEqual({ text: '2 healing potions, 2 blaze powder, 1 nether wart', n: 5 });
  });

  it('a stand that already holds bottles is not used', async () => {
    const w = wire({ block: 'brewing_stand', windowType: 'brewing_stand', respond: () => ({ status: 'ok', containers: [] }) });
    const b = new Brewer(w.deps);
    const open = w.deps.containers.onOpen(() => {
      w.windows.get(2)![1] = potion(21);
    });
    w.inventory.slots[0] = potion(0);
    w.inventory.slots[1] = item('nether_wart');
    const r = await b.round({ x: 2, y: 0, z: 0 }, brewSteps({ potion: POTIONS[0]!, splash: false }), 1, () => false);
    open();
    expect(r).toMatchObject({ ok: false, reason: 'stand_busy' });
    expect(r.why).toContain('holds 1 healing potion already: take it out first');
    expect(requests(w.sent)).toEqual([]);
    b.dispose();
  });
});

// ---- the jobs, against fakes of the world -------------------------------------------------------------------------

function enchantDeps(slots: (ItemStack | null)[], o: { level?: number; table?: Vec3 } = {}) {
  const calls: string[] = [];
  const d: EnchantDeps = {
    inventory: { slots },
    level: () => o.level,
    position: () => ({ x: 0, y: 64, z: 0 }),
    find: () => (o.table ? [o.table] : []),
    waypoint: () => undefined,
    power: () => ({ shelves: 15, blocked: 0, power: 15 }),
    available: (name) => ({ loose: slots.filter((s) => s?.name === name).reduce((n, s) => n + s!.count, 0), boxes: 0, home: 0, homeInReach: false }),
    fetch: (name) => {
      calls.push(`fetch ${name}`);
      return Promise.resolve({ loose: 0 });
    },
    walkTo: () => {
      calls.push('walk');
      return Promise.resolve({ ok: true as const });
    },
    inReach: () => true,
    enchanter: {
      enchant: (_at, slot, ask) => {
        calls.push(`enchant ${slot} ${ask.kind}`);
        const offers: Offer[] = parseOffers(FIXTURE);
        return Promise.resolve({ ok: true, offers, chosen: offers[2]!, choice: 'the best of 3 offers: 7, 16, 30', slot, item: { ...slots[slot]!, enchants: offers[2]!.enchants }, levelsBefore: 30, levelsAfter: 27, lapisUsed: 3 });
      },
    },
    reach: 4.5,
    cancel: () => undefined,
  };
  return { d, calls };
}

describe('the enchant job', () => {
  const T = { x: 4, y: 64, z: 0 };

  it('says what it got, the levels and the power', async () => {
    const slots = empty();
    slots[0] = item('diamond_pickaxe');
    slots[1] = item('lapis_lazuli', { count: 5 });
    const { d, calls } = enchantDeps(slots, { level: 30, table: T });
    const r = await new EnchantJob({ item: 'diamond_pickaxe', ask: { kind: 'best' }, owner: false }).run(d, () => false);
    expect(r.ok).toBe(true);
    expect(r.line).toBe('enchant: diamond_pickaxe got Fortune II, Unbreaking III, Efficiency IV for 3 levels and 3 lapis (the best of 3 offers: 7, 16, 30; table power 15; level 30 -> 27)');
    expect(r.result).toMatchObject({ state: 'done' });
    expect(calls).toEqual(['enchant 0 best']);
  });

  it('a Mending item is refused before anything moves; the owner naming its slot gets it enchanted', async () => {
    const slots = empty();
    slots[3] = item('diamond_pickaxe', { enchants: [{ id: 26, lvl: 1 }] });
    slots[1] = item('lapis_lazuli', { count: 5 });
    const a = enchantDeps(slots, { level: 30, table: T });
    const r = await new EnchantJob({ item: 'diamond_pickaxe', ask: { kind: 'best' }, owner: true }).run(a.d, () => false);
    expect(r).toMatchObject({ ok: false, result: { state: 'failed' } });
    expect(r.line).toBe('enchant: my diamond pickaxe has Mending, and I never put an enchanted item on the table (the owner can name it exactly: slot <n>)');
    expect(a.calls).toEqual([]);
    const m = enchantDeps(slots, { level: 30, table: T });
    const rm = await new EnchantJob({ slot: 3, ask: { kind: 'best' }, owner: false }).run(m.d, () => false);
    expect(rm.line).toBe('enchant: my diamond pickaxe has Mending: only the owner may name an enchanted item for that');
    expect(m.calls).toEqual([]);
    const o = enchantDeps(slots, { level: 30, table: T });
    const ro = await new EnchantJob({ slot: 3, ask: { kind: 'best' }, owner: true }).run(o.d, () => false);
    expect(ro.ok).toBe(true);
    expect(o.calls).toEqual(['enchant 3 best']);
  });

  it('a table no short way reaches: the line says so and what to do (the walk bounded: nav/nearway.ts)', async () => {
    const slots = empty();
    slots[0] = item('diamond_pickaxe');
    slots[1] = item('lapis_lazuli', { count: 5 });
    const { d, calls } = enchantDeps(slots, { level: 30, table: T });
    d.inReach = () => false;
    d.walkTo = () => Promise.resolve(nearWalk({ ok: false, reason: 'unreachable' }, 28));
    const r = await new EnchantJob({ item: 'diamond_pickaxe', ask: { kind: 'best' }, owner: false }).run(d, () => false);
    expect(r).toMatchObject({ ok: false, result: { state: 'failed' } });
    expect(r.line).toContain('could not get to the enchanting table at 4 64 0: no way of 28 blocks or less gets there: clear a way to it, or bring me closer');
    expect(calls).toEqual([]);
  });

  it('no offers: the line says why when the item is enchanted already', () => {
    const power = { shelves: 15, blocked: 0, power: 15 };
    const pick = item('iron_pickaxe', { enchants: [{ id: 18, lvl: 3 }, { id: 15, lvl: 4 }] });
    expect(enchantLine({ ok: false, reason: 'no_offers', offers: [], slot: 15, item: pick }, 'iron_pickaxe', power).line).toBe('enchant: did not enchant the iron_pickaxe: the table offers nothing for the iron_pickaxe: it is already enchanted (Fortune III, Efficiency IV) (table power 15)');
    expect(enchantLine({ ok: false, reason: 'no_offers', offers: [], slot: 15, item: item('iron_pickaxe') }, 'iron_pickaxe', power).line).toBe('enchant: did not enchant the iron_pickaxe: the table offers nothing for the iron_pickaxe (table power 15)');
  });

  it('no levels: said plainly, nothing collected; no lapis and no table: said with what to do', async () => {
    const slots = empty();
    slots[0] = item('iron_sword');
    const z = enchantDeps(slots, { level: 0, table: T });
    expect((await new EnchantJob({ item: 'iron_sword', ask: { kind: 'best' }, owner: false }).run(z.d, () => false)).line).toBe('enchant: I have no levels, and the table needs some (up to level 30 for its best offer): I do not collect experience for it, so give me levels first');
    const l = enchantDeps(slots, { level: 30, table: T });
    expect((await new EnchantJob({ item: 'iron_sword', ask: { kind: 'best' }, owner: false }).run(l.d, () => false)).line).toBe('enchant: no lapis lazuli in my inventory, my boxes or the chests at home I know: bring some (an enchant takes 1 to 3)');
    slots[1] = item('lapis_lazuli', { count: 3 });
    const t = enchantDeps(slots, { level: 30 });
    expect((await new EnchantJob({ item: 'iron_sword', ask: { kind: 'best' }, owner: false }).run(t.d, () => false)).line).toMatch(/^enchant: no enchanting table within 48 blocks that I can see: go near one, or name a waypoint by it/);
  });
});

describe('water bottles need a slot each', () => {
  it('a full inventory is refused before the walk to the water, with the true reason and what to do; the last glass bottle fills in place', () => {
    // the Realm 2026-12-01: 3 glass bottles, 1 free slot: all 3 filled, one fell, the line blamed the bottles
    expect(bottleSlots(3, 3)).toBe(2);
    expect(bottleSlots(3, 16)).toBe(3);
    expect(bottleSlots(1, 1)).toBe(0);
    expect(bottleRoomWhy(3, 3, 1)).toBe('no room: water bottles do not stack, 2 free slots are needed and 1 is free; make room (!drop <item>, or !unload at home), then brew again');
    expect(bottleRoomWhy(1, 4, 0)).toBe('no room: water bottles do not stack, 1 free slot is needed and none is free; make room (!drop <item>, or !unload at home), then brew again');
    expect(bottleRoomWhy(3, 3, 2)).toBeUndefined();
    expect(bottleRoomWhy(1, 1, 0)).toBeUndefined();
    // stopped short: the bottles, then the room, then the water
    expect(fillWhy(0, true)).toBe('no glass bottles left');
    expect(fillWhy(2, false)).toBe(NO_BOTTLE_ROOM);
    expect(fillWhy(2, true)).toBe('the water did not fill them');
    const src = readFileSync(new URL('../../../src/chat/commands-enchant.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/bottleRoomWhy\(n, inv\.count\(GLASS_BOTTLE\), inv\.freeSlots\(\)\.length\)/);
    expect(src).toMatch(/inv\.count\(GLASS_BOTTLE\) <= 0 \|\| !room\(\)\) break/);
  });
});

describe('the brew job', () => {
  it('what is missing is said in one line before anything moves', async () => {
    const slots = empty();
    slots[0] = item('nether_wart', { count: 2 });
    slots[1] = item('glass_bottle', { count: 3 });
    const calls: string[] = [];
    const d: BrewDeps = {
      inventory: { slots },
      position: () => ({ x: 0, y: 64, z: 0 }),
      find: () => [{ x: 3, y: 64, z: 0 }],
      waypoint: () => undefined,
      available: (name) => ({ loose: slots.filter((s) => s?.name === name).reduce((n, s) => n + s!.count, 0), boxes: 0, home: 0, homeInReach: false }),
      fetch: () => {
        calls.push('fetch');
        return Promise.resolve({ loose: 0 });
      },
      fillBottles: () => {
        calls.push('fill');
        return Promise.resolve({ filled: 0 });
      },
      walkTo: () => {
        calls.push('walk');
        return Promise.resolve({ ok: true as const });
      },
      inReach: () => true,
      brewer: {
        fuelKnown: () => undefined,
        round: () => {
          calls.push('round');
          return Promise.resolve({ ok: true, steps: 2, made: 3, ms: 0 });
        },
        phase: 'idle',
      },
      reach: 4.5,
      cancel: () => undefined,
    };
    const r = await new BrewJob({ potion: POTIONS[0]!, splash: false, n: 3 }).run(d, () => false);
    expect(r.ok).toBe(false);
    expect(r.line).toBe('brew: missing 1 glistering_melon_slice, 1 blaze_powder for 3 healing potions (I looked in my inventory, my boxes and the chests at home I know); one blaze powder is the fuel');
    expect(r.result).toMatchObject({ state: 'failed' });
    expect(calls).toEqual([]);
  });
});
