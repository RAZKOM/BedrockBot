import { describe, expect, it } from 'vitest';
import { buildPickupFilter } from '../../src/chat/commands-build.ts';
import { DEFAULT_JUNK } from '../../src/skills/survival/keeper.ts';
import { ENCH_MENDING } from '../../src/skills/survival/tools.ts';
import type { ItemStack } from '../../src/world/types.ts';

const stack = (name: string, count = 1, extra: Partial<ItemStack> = {}): ItemStack => ({ name, count, ...extra }) as ItemStack;

function inv(slots: (ItemStack | null)[]): { slots: (ItemStack | null)[]; window: () => undefined } {
  const s: (ItemStack | null)[] = Array.from({ length: 36 }, (_, i) => slots[i] ?? null);
  return { slots: s, window: () => undefined };
}

describe('Track B12 follow-up: the builder picks up its drops, not the junk lying with them', () => {
  const carried = inv([stack('netherite_pickaxe'), stack('netherite_sword'), stack('bow'), stack('cobblestone', 30)]);

  it('takes the dug blocks and leaves rotten flesh and a plain mob sword', () => {
    const f = buildPickupFilter(carried, { junk: DEFAULT_JUNK });
    expect(f(stack('cobblestone', 3))).toBe(true);
    expect(f(stack('oak_planks', 1))).toBe(true);
    expect(f(stack('rotten_flesh', 2))).toBe(false);
    expect(f(stack('string', 4))).toBe(false);
    expect(f(stack('iron_sword', 1, { damage: 120 }))).toBe(false);
  });

  it('keeps a mob piece with a valued enchantment, and every item the build uses', () => {
    const f = buildPickupFilter(carried, { junk: DEFAULT_JUNK, protect: ['string'] });
    expect(f(stack('iron_sword', 1, { enchants: [{ id: ENCH_MENDING, lvl: 1 }] }))).toBe(true);
    expect(f(stack('string', 4))).toBe(true);
  });

  it('keepMobGear keeps mob gear', () => {
    const f = buildPickupFilter(carried, { junk: DEFAULT_JUNK, keepMobGear: true });
    expect(f(stack('iron_sword', 1, { damage: 120 }))).toBe(true);
  });
});
