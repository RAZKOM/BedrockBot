// e2e (tag @bds), Track RF33 (docs/dev/nether.md "The quartz trip"): Realm check 33's parked return on bds-home. The
// chest by home holds 2 spare elytras like the ones a trip parks (Unbreaking III, 432/432), then the trip's parked ones:
// 2 more such spares and the owner's Mending elytra, all on the park note. The return takes back exactly what was
// parked: before, one take accepted any stack like any of the 3 and took 3 spares in slot order (2 settled, the Mending
// one still owed), then the Mending one too: 4 carried, 1 spare left (RC33). Now 3 carried, the Mending one among them,
// the 2 spares that were there before left in the chest.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF33_OUT.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OwedLedger } from '../../src/tasks/process/nether-owed.ts';
import type { StackId } from '../../src/tasks/nether-trip.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const MENDING = 26;
const UNBREAKING = 17;

describe.skipIf(!E2E)('@bds RF33: the parked return takes back exactly what a trip parked', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const c = area;
  const L = { home: { x: c.x, y: F, z: c.z }, s: { x: c.x + 3, y: F, z: c.z } };
  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const elytras = (slots: readonly (ItemStack | null | undefined)[]): ItemStack[] => slots.filter((s): s is ItemStack => s?.name === 'elytra');
  const words = (s: ItemStack): string => `${432 - (s.damage ?? 0)}/432 (${(s.enchants ?? []).map((e) => `${e.id}:${e.lvl}`).join('+')})`;
  const ledgerOf = (b: HomeBot): OwedLedger | undefined => (b.processes.find('parked-return')[0] as unknown as { d?: { ledger?: OwedLedger } } | undefined)?.d?.ledger;

  /** Enchant the item in hotbar slot `s` (the console's /enchant on the held item). */
  async function enchant(b: HomeBot, s: number, ench: string, lvl: number): Promise<void> {
    const n = (inv(b).slots[s]?.enchants ?? []).length;
    b.task.pve!.hotbar.select(s);
    await b.built.mobility!.loop.waitTicks(4);
    await homeCmd('enchant', b.name, ench, String(lvl));
    await until(() => ((inv(b).slots[s]?.enchants ?? []).length > n ? true : undefined), 5000, `${ench} on slot ${s}`);
    b.task.pve!.hotbar.select(8);
    await b.built.mobility!.loop.waitTicks(6);
  }

  /** An elytra made in slot 0 with these enchantments, put into the chest by the bot itself (a plain deposit). */
  async function storeElytra(b: HomeBot, ench: readonly [string, number][]): Promise<void> {
    await b.truth.ok('setslot', [b.name, 0, 'elytra', 1, 0]);
    await until(() => (inv(b).slots[0]?.name === 'elytra' ? true : undefined), 5000, 'the elytra in slot 0');
    for (const [e, l] of ench) await enchant(b, 0, e, l);
    await teleport(b, centre({ x: L.s.x, y: F, z: L.s.z + 2 }));
    const mob = b.built.mobility!;
    const o = await mob.skills.open(L.s);
    if (!o.ok) throw new Error(`opening the chest: ${o.reason}`);
    const dep = await mob.skills.chest!.depositSlots(o.view, [{ slot: 0, count: 1 }]);
    await mob.skills.closeContainer(o.view);
    if (dep.total < 1) throw new Error(`storing the elytra: ${dep.reason}`);
    await until(() => (inv(b).slots[0] ? undefined : true), 5000, 'the elytra stored');
  }

  async function chestElytras(b: HomeBot): Promise<ItemStack[]> {
    const mob = b.built.mobility!;
    let o = await mob.skills.open(L.s);
    for (let i = 0; i < 2 && !o.ok; i++) {
      await sleep(1500);
      o = await mob.skills.open(L.s);
    }
    if (!o.ok) throw new Error(`not opened: ${o.reason}`);
    const list = elytras(o.view.slots);
    await mob.skills.closeContainer(o.view);
    return list;
  }

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('RF33P');
    bot = b;
    for (const k of ['autoUnload', 'autoFood', 'autoRepair', 'autoElytra', 'autoMend', 'repairSpares']) {
      try {
        b.settings.set(k as Parameters<typeof b.settings.set>[0], 'off');
      } catch {
        // (a setting the source does not have)
      }
    }
    await teleport(b, centre(L.home));
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 3, c.z - 16, c.x + 16, F - 2, c.z + 16, 'stone']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F - 1, c.z - 16, c.x + 16, F - 1, c.z + 16, 'grass_block']);
    await truthLoaded(b.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']);
    await truthLoaded(b.truth, 'set', [L.s.x, L.s.y, L.s.z, 'chest']);
    b.task.home!.set(L.home);
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [L.s.x, L.s.y, L.s.z, 'clear']).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [c.x - 16, F, c.z - 16, c.x + 16, F + 6, c.z + 16, 'air']).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf33-park] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
    if (process.env.RF33_OUT) appendFileSync(process.env.RF33_OUT, `${new Date().toISOString()} [rf33-park] ${notes.join('\n  ')}\n`);
  }, 120_000);

  it('RC33: 2 spares there before, 2 spares and the Mending elytra parked: 3 taken back, the Mending one among them, 2 spares left', async () => {
    const b = bot!;
    const ledger = ledgerOf(b);
    expect(ledger).toBeDefined();
    await truthLoaded(b.truth, 'container', [L.s.x, L.s.y, L.s.z, 'clear']);
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv(b).slots.slice(0, 36).every((x) => !x) ? true : undefined), 10_000, 'an empty inventory');
    // slot order in the chest: the 4 spares first (2 there before, the 2 parked), then the Mending one
    for (let i = 0; i < 4; i++) await storeElytra(b, [['unbreaking', 3]]);
    await storeElytra(b, [['mending', 1], ['unbreaking', 3]]);
    const before = await chestElytras(b);
    notes.push(`the chest before: ${before.map(words).join(', ')}`);
    expect(before).toHaveLength(5);
    await teleport(b, centre(L.home));
    let from = b.said.length;
    await b.command('!chests scan');
    await b.reply((x) => /^chests: \d+ within /.test(x), from, 120_000);
    await teleport(b, centre(L.home));
    // what a trip parks: the note (the ids as the trip wrote them)
    const spare: StackId = { name: 'elytra', damage: 0, enchants: [{ id: UNBREAKING, lvl: 3 }] };
    const real: StackId = { name: 'elytra', damage: 0, enchants: [{ id: MENDING, lvl: 1 }, { id: UNBREAKING, lvl: 3 }] };
    from = b.logs.length;
    ledger!.add([real, spare, spare]);
    await until(() => (ledger!.items.length === 0 ? true : undefined), 120_000, 'the park note settled', 1000).catch(() => undefined);
    await sleep(5000);
    const carried = elytras(inv(b).slots.slice(0, 36));
    const left = await chestElytras(b);
    notes.push(`carried after: ${carried.map(words).join(', ')}; the chest: ${left.map(words).join(', ')}; still owed ${ledger!.items.length}; ${b.logs.slice(from).filter((l) => l.includes('nether trip:') || l.includes('parked')).slice(0, 6).join(' | ')}`);
    expect(carried).toHaveLength(3);
    expect(carried.filter((s) => (s.enchants ?? []).some((e) => e.id === MENDING))).toHaveLength(1);
    expect(left).toHaveLength(2);
    expect(left.every((s) => !(s.enchants ?? []).some((e) => e.id === MENDING))).toBe(true);
    expect(ledger!.items).toHaveLength(0);
  }, 400_000);
});
