// Decision 0163, docs/enchanting-brewing.md: `!enchant` as a user process. The job: the item (carried, else out of the
// carried boxes or the chests at home), the refusal of an enchanted item, the levels (said plainly when there are none:
// the bot never collects experience for it), the lapis (1 to 3, fetched the same way), the table (a waypoint's, else the
// nearest seen), the walk, the table's power from its bookshelves, the offers and the one it takes
// (skills/enchant/table.ts chooseOffer), the enchant (skills/enchant/enchanter.ts).
import type { Logger } from '../../log.ts';
import type { EnchantOutcome } from '../../skills/enchant/enchanter.ts';
import { candidates, ENCHANTING_TABLE, enchantedRefusal, enchantText, LAPIS, lapisCarried, MAX_POWER, offerText, powerText, tableTakes, type EnchantAsk, type TablePower } from '../../skills/enchant/table.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';

/** Tables this near the bot (or 8 of a waypoint) are found. */
export const TABLE_NEAR = 48;
export const WAYPOINT_NEAR = 8;

export interface EnchantRequest {
  /** The item by name (the unenchanted stack first), or by slot (the owner's exact choice). */
  item?: string;
  slot?: number;
  ask: EnchantAsk;
  /** A waypoint by the table. */
  at?: string;
  /** The one asking is an owner (an enchanted item named by slot goes on the table only for them). */
  owner: boolean;
}

export interface EnchantDeps {
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  level(): number | undefined;
  position(): Vec3;
  /** Blocks named `name` within `radius` of `origin`, nearest first (the loaded world). */
  find(name: string, origin: Vec3, radius: number): Vec3[];
  waypoint(name: string): Vec3 | undefined;
  power(at: Vec3): TablePower;
  /** Carried loose, in the carried boxes, at home (and whether home is in reach). */
  available(name: string): { loose: number; boxes: number; home: number; homeInReach: boolean };
  fetch(name: string, n: number, o: { cancelled: () => boolean; home: boolean }): Promise<{ loose: number; why?: string | undefined }>;
  /** A walk to within `reach` of `p` (bounded when `p` is near: nav/nearway.ts nearBlockBound): arrived, or why not. */
  walkTo(p: Vec3, reach: number): Promise<NearWalk>;
  inReach(p: Vec3, reach: number): boolean;
  enchanter: { enchant(at: Vec3, slot: number, ask: EnchantAsk): Promise<EnchantOutcome> };
  /** The table's reach (skills/enchant/enchanter.ts TABLE_REACH). */
  reach: number;
  cancel(): void;
  log?: Logger;
}

export interface EnchantReport {
  ok: boolean;
  /** The reply's lines (`enchant: ...`). */
  line: string;
  result: JobResult;
}

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const word = (name: string): string => name.replace(/^minecraft:/, '');
const BRING = 'in my inventory, my boxes or the chests at home I know';

/** The table's power in the end line, with a hint below 15. */
function powerPart(p: TablePower): string {
  return p.power < MAX_POWER ? `${powerText(p)} of ${MAX_POWER}: bookshelves two blocks out around the table, with air between, give better offers` : powerText(p);
}

/** The end line of an enchant the table ran. */
export function enchantLine(o: EnchantOutcome, item: string, p: TablePower): EnchantReport {
  const pw = powerPart(p);
  const lv = o.levelsBefore !== undefined && o.levelsAfter !== undefined ? `; level ${o.levelsBefore} -> ${o.levelsAfter}` : '';
  const left = o.left ? `; the table kept ${o.left}` : '';
  if (o.ok && o.chosen) {
    const got = o.item?.enchants?.length ? o.item.enchants.map(enchantText).join(', ') : offerText(o.chosen);
    const what = o.item?.name && o.item.name !== item ? `${word(item)} (now ${word(o.item.name)})` : word(item);
    const line = `enchant: ${what} got ${got} for ${o.chosen.take} level${o.chosen.take === 1 ? '' : 's'} and ${o.chosen.take} lapis (${o.choice ?? 'the offer'}; ${pw}${lv})${left}`;
    return { ok: true, line, result: done(`${word(item)} got ${got}`) };
  }
  const why =
    o.reason === 'no_offers'
      ? `the table offers nothing for the ${word(item)}${o.item?.enchants?.length ? `: it is already enchanted (${o.item.enchants.map(enchantText).join(', ')})` : ''}`
      : o.reason === 'open_failed'
        ? 'the enchanting table did not open: try again next to it'
        : o.reason === 'out_of_reach'
          ? 'the enchanting table is out of my reach'
          : o.reason === 'no_lapis'
            ? 'I have no lapis lazuli'
            : (o.why ?? `the table refused it (${o.reason ?? 'failed'})`);
  return { ok: false, line: `enchant: did not enchant the ${word(item)}: ${why} (${pw})${left}`, result: failed(why) };
}

export class EnchantJob {
  readonly req: EnchantRequest;
  phase = 'starting';

  constructor(req: EnchantRequest) {
    this.req = req;
  }

  line(): string {
    return `enchant ${this.req.slot !== undefined ? `slot ${this.req.slot}` : this.req.item}: ${this.phase}`;
  }

  async run(d: EnchantDeps, cancelled: () => boolean): Promise<EnchantReport> {
    const fail = (why: string): EnchantReport => ({ ok: false, line: `enchant: ${why}`, result: failed(why) });
    const slots = d.inventory.slots;
    // the item
    this.phase = 'finding the item';
    let slot = this.req.slot;
    let name = this.req.item;
    if (slot !== undefined) {
      const it = slots[slot];
      if (!it || it.count <= 0) return fail(`nothing in slot ${slot} (!inv lists my slots)`);
      name = it.name;
    } else if (name) {
      if (candidates(slots, name).length === 0) {
        const a = d.available(name);
        if (a.boxes + (a.homeInReach ? a.home : 0) > 0) {
          this.phase = `fetching a ${word(name)}`;
          await d.fetch(name, 1, { cancelled, home: a.homeInReach });
          if (cancelled()) return fail('stopped');
        }
      }
      slot = candidates(slots, name)[0];
      if (slot === undefined) return fail(`no ${word(name)} ${BRING}: bring one`);
    }
    if (slot === undefined || !name) return fail('which item? !enchant <item> or !enchant slot <0..35>');
    const it = slots[slot]!;
    const refusal = enchantedRefusal(it, { named: this.req.slot !== undefined, owner: this.req.owner });
    if (refusal) return fail(refusal);
    if (!tableTakes(it.name)) return fail(`the table does not enchant a ${word(it.name)} (tools, weapons, armour and books)`);
    // the levels: never collected for it
    const lv = d.level() ?? 0;
    if (lv < 1) return fail(`I have no levels, and the table needs some (up to level 30 for its best offer): I do not collect experience for it, so give me levels first`);
    // the lapis
    if (lapisCarried(slots) < 3) {
      const a = d.available(LAPIS);
      if (a.boxes + (a.homeInReach ? a.home : 0) > 0) {
        this.phase = 'fetching lapis lazuli';
        await d.fetch(LAPIS, 3, { cancelled, home: a.homeInReach });
        if (cancelled()) return fail('stopped');
      }
    }
    if (lapisCarried(slots) < 1) return fail(`no lapis lazuli ${BRING}: bring some (an enchant takes 1 to 3)`);
    // the item may have moved while the lapis came
    if (slots[slot]?.name !== name || (slots[slot]?.enchants?.length ?? 0) !== (it.enchants?.length ?? 0)) {
      const again = this.req.slot === undefined ? candidates(slots, name)[0] : undefined;
      if (again === undefined) return fail(`the ${word(name)} moved while I fetched the lapis: try again`);
      slot = again;
    }
    // the table
    this.phase = 'finding the enchanting table';
    let table: Vec3 | undefined;
    if (this.req.at) {
      const wp = d.waypoint(this.req.at);
      if (!wp) return fail(`no waypoint ${this.req.at} (!wp list shows them)`);
      table = d.find(ENCHANTING_TABLE, wp, WAYPOINT_NEAR)[0];
      if (!table) {
        this.phase = `walking to ${this.req.at}`;
        const w = await d.walkTo(wp, 3);
        if (!w.ok) return fail(`could not get to the waypoint ${this.req.at}: ${w.why}`);
        if (cancelled()) return fail('stopped');
        table = d.find(ENCHANTING_TABLE, wp, WAYPOINT_NEAR)[0];
      }
      if (!table) return fail(`no enchanting table within ${WAYPOINT_NEAR} blocks of ${this.req.at}`);
    } else {
      table = d.find(ENCHANTING_TABLE, d.position(), TABLE_NEAR)[0];
      if (!table) return fail(`no enchanting table within ${TABLE_NEAR} blocks that I can see: go near one, or name a waypoint by it (!enchant ${this.req.item ?? `slot ${this.req.slot}`} at <waypoint>)`);
    }
    if (!d.inReach(table, d.reach)) {
      this.phase = `walking to the enchanting table at ${fmt(table)}`;
      const w = await d.walkTo(table, d.reach - 0.5);
      if (!w.ok) return fail(`could not get to the enchanting table at ${fmt(table)}: ${w.why}`);
      if (cancelled()) return fail('stopped');
    }
    const power = d.power(table);
    this.phase = `enchanting at ${fmt(table)} (${powerText(power)})`;
    const o = await d.enchanter.enchant(table, slot, this.req.ask);
    d.log?.info(`enchant: ${name} at ${fmt(table)}: ${o.ok ? 'ok' : (o.reason ?? 'failed')}; offers ${o.offers.map((x) => `${x.cost}:${offerText(x)}`).join(' | ') || 'none'}; ${powerText(power)}`);
    return enchantLine(o, name, power);
  }
}

export class EnchantProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'enchant';
  readonly result: Promise<EnchantReport>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: EnchantReport) => void;
  readonly job: EnchantJob;
  private readonly d: EnchantDeps;
  private readonly serial: <T>(fn: () => Promise<T>) => Promise<T>;

  constructor(d: EnchantDeps, req: EnchantRequest, serial: <T>(fn: () => Promise<T>) => Promise<T>) {
    super();
    this.d = d;
    this.serial = serial;
    this.job = new EnchantJob(req);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => r.result);
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.serial(() => this.job.run(this.d, () => t !== this.token)).then(
      (r) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve(r);
      },
      (err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        this.d.log?.warn(`enchant: ${why}`);
        this.finish();
        this.resolve({ ok: false, line: `enchant: failed: ${why}`, result: failed(why) });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, line: 'enchant: stopped', result: failed('stopped') });
  }

  behaviour(): string {
    return this.job.line();
  }

  stallSignal(): Progress {
    return { value: this.job.phase };
  }

  status(): ProcessStatus {
    return { line: this.job.line() };
  }
}
