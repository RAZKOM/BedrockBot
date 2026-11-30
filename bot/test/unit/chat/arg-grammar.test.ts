// The argument grammar of the commands that take an item and a count (docs/commands.md "Items and counts"): one helper
// (skills/items/catalog.ts splitItemCount, itemCountPairs, resolveItemWord) behind !get, !bring, !mine, !craft, !smelt,
// !drop, !kill and !breed, so the count goes before or after the item and a plural names the item.
import { describe, expect, it } from 'vitest';
import { parseCraftArgs } from '../../../src/chat/commands-craft.ts';
import { parseMineArgs } from '../../../src/chat/commands-farm.ts';
import { parseSmeltArgs } from '../../../src/chat/commands-smelt.ts';
import { parseBringArgs } from '../../../src/skills/home/bring.ts';
import { itemCountPairs, lookupMulti, parseGetArgs, resolveItemWord, splitItemCount } from '../../../src/skills/items/catalog.ts';
import { afkChat } from './afk-chat.ts';

interface Def { run(c: unknown): void }
/** Run a registered command of the real afk registry and collect what it says (now and in the next ticks). */
async function run(chat: ReturnType<typeof afkChat>['chat'], name: string, args: string[]): Promise<string[]> {
  const said: string[] = [];
  const def = (chat as unknown as { commands: Map<string, Def> }).commands.get(name)!;
  def.run({ args, reply: (m: string) => said.push(m), sender: { kind: 'console' }, line: { type: 'chat', source: '', message: '', body: '', xuid: '', truth: false } });
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  return said;
}

describe('the helper', () => {
  it('splitItemCount: either order, several words, one count only', () => {
    expect(splitItemCount(['coal_ore', '8'])).toEqual({ words: ['coal_ore'], count: 8 });
    expect(splitItemCount(['8', 'coal_ore'])).toEqual({ words: ['coal_ore'], count: 8 });
    expect(splitItemCount(['oak', 'planks'])).toEqual({ words: ['oak', 'planks'], count: undefined });
    expect(splitItemCount(['iron', '4', 'ore'])).toEqual({ error: 'one count only' });
    expect(splitItemCount(['4', 'iron', '5'])).toEqual({ error: 'one count only' });
    expect(splitItemCount([])).toEqual({ words: [], count: undefined });
  });

  it('itemCountPairs: counts after or before every item, `and` skipped; one count is not pairs', () => {
    expect(itemCountPairs(['iron', '8', 'coal', '16'])).toEqual([{ name: 'iron', count: 8 }, { name: 'coal', count: 16 }]);
    expect(itemCountPairs(['8', 'iron', 'and', '16', 'coal'])).toEqual([{ name: 'iron', count: 8 }, { name: 'coal', count: 16 }]);
    expect(itemCountPairs(['8', 'iron', 'ore', '16', 'coal'])).toEqual([{ name: 'iron_ore', count: 8 }, { name: 'coal', count: 16 }]);
    expect(itemCountPairs(['iron', '8'])).toBeUndefined();
    expect(itemCountPairs(['iron', '8', '9', 'coal', '3'])).toEqual({ error: 'a count without an item' });
    expect(itemCountPairs(['iron', '8', 'coal', '16', 'gold'])).toEqual({ error: 'a count after every item, or before every item' });
  });

  it('resolveItemWord: a known word is kept, else its singular; nothing known: the word normalised', () => {
    const known = (x: string) => ['torch', 'zombie', 'berry', 'glass', 'sweet_berries'].includes(x);
    expect(resolveItemWord('torches', known)).toBe('torch');
    expect(resolveItemWord('Zombies', known)).toBe('zombie');
    expect(resolveItemWord('berries', known)).toBe('berry');
    expect(resolveItemWord('glass', known)).toBe('glass'); // known: never made `glas`
    expect(resolveItemWord('sweet berries', known)).toBe('sweet_berries');
    expect(resolveItemWord('minecraft:Dragons', known)).toBe('dragons');
  });
});

describe('every command that takes an item and a count, both orders', () => {
  it('!get', () => {
    expect(parseGetArgs(['oak_log', '20'])).toEqual(parseGetArgs(['20', 'oak_log']));
    expect(lookupMulti(['iron', '8', 'coal', '16'])).toEqual(lookupMulti(['8', 'iron', '16', 'coal']));
  });

  it('!bring', () => {
    expect(parseBringArgs(['torches', '64'])).toEqual(parseBringArgs(['64', 'torches']));
    expect(parseBringArgs(['ender', 'pearl', '4', 'to', 'Steve'])).toEqual({ name: 'ender_pearl', count: 4, to: 'Steve' });
  });

  it('!mine: the count first works as the count last did; plurals name the block', () => {
    expect(parseMineArgs(['8', 'coal_ore'])).toEqual({ kinds: [{ block: 'coal_ore', count: 8 }] });
    expect(parseMineArgs(['coal_ore', '8'])).toEqual({ kinds: [{ block: 'coal_ore', count: 8 }] });
    expect(parseMineArgs(['2', 'coal_ore'])).toEqual({ kinds: [{ block: 'coal_ore', count: 2 }] });
    expect(parseMineArgs(['coal', 'ore', '3'])).toEqual({ kinds: [{ block: 'coal_ore', count: 3 }] });
    expect(parseMineArgs(['3', 'diamonds'])).toEqual({ kinds: [{ block: 'diamond', count: 3 }] });
    expect(parseMineArgs(['8', 'iron_ore', '16', 'coal_ore'])).toEqual(parseMineArgs(['iron_ore', '8', 'coal_ore', '16']));
    expect(parseMineArgs(['coal'])).toEqual({ kinds: [{ block: 'coal', count: 1 }] }); // as before: coal is coal_ore to the miner
    expect('error' in parseMineArgs(['0', 'coal_ore'])).toBe(true);
    expect('error' in parseMineArgs(['coal_ore', '8', 'iron_ore'])).toBe(true);
  });

  it('!craft', () => {
    expect(parseCraftArgs(['torch', '8'])).toEqual(parseCraftArgs(['8', 'torch']));
    expect(parseCraftArgs(['8', 'torches'])).toEqual({ item: 'torch', n: 8 });
  });

  it('!smelt', () => {
    expect(parseSmeltArgs(['iron', '4'])).toEqual(parseSmeltArgs(['4', 'iron']));
    expect(parseSmeltArgs(['4', 'raw', 'iron'])).toMatchObject({ label: 'iron_ingot', n: 4 });
    expect(parseSmeltArgs(['iron', '4', 'sand'])).toEqual({ error: 'one count only' });
  });

  it('!drop, !breed on the real registry: the count first, a plural', async () => {
    const { chat } = afkChat();
    expect(await run(chat, 'drop', ['5', 'cobblestones'])).toEqual(['drop: no cobblestone']);
    expect(await run(chat, 'drop', ['cobblestone', '5'])).toEqual(['drop: no cobblestone']);
    expect(await run(chat, 'drop', ['5', 'oak', 'logs'])).toEqual(['drop: no oak_log']);
    expect((await run(chat, 'drop', ['5', 'x', '6']))[0]).toMatch(/^usage: !drop/);
    const cows = await run(chat, 'breed', ['2', 'cows']);
    expect(cows).toEqual(await run(chat, 'breed', ['cow', '2']));
    expect(cows[0]).toMatch(/^breed: no .* for the cows/);
    expect((await run(chat, 'breed', ['cows', '9']))[0]).toMatch(/^usage: !breed/);
  });
});
