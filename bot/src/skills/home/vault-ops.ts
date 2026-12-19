// Track EV1 (decision 0176, docs/dev/home.md "The ender vault"): the vault's moves, every box through the existing
// routines: the ender chest by EnderOps.session (skills/home/ender.ts: the one at home, one standing near, or the carried
// one set down and picked up again with a Silk Touch pickaxe), a box set down, filled or emptied and picked up by BoxOps
// (skills/supply/boxes.ts). A shulker box is picked up by any tool.
//
//   fill      one chore step: a theme box made (an empty box with no name, carried or out of the chests at home) or
//             topped up (taken out of the ender chest), the kit's items gathered loose (the bot's surplus first, then the
//             chests at home: only what the kit names, plain armour and tools only, a spare elytra by the
//             `vaultMendingElytra` rule), put into the box, the box back into the ender chest and labelled; or empty
//             boxes put in for the bulk theme.
//   takeFrom  a theme box taken out, what is asked of it (all of it: the re-kit after a death; rockets: the flight's
//             refill) taken into the inventory, the box back in with its label.
//   swap      the stash step's: the full carried boxes in (labelled bulk), an empty bulk box out, in one open.
// What the gathering took and the box did not take stays carried (the next unload at home puts it back).
import { silentLogger, type Logger } from '../../log.ts';
import type { ContainerView, ItemStack, Vec3 } from '../../world/types.ts';
import { isShulkerBox, shulkerSlotsUsed, type DepositResult } from '../container/chest.ts';
import type { BoxOps } from '../supply/boxes.ts';
import { durabilityLeft } from '../survival/tools.ts';
import { carriedBoxes, carriedSpares } from './boxing.ts';
import { enderRefusal, type EnderMemory, type EnderOps, type EnderSessionOptions } from './ender.ts';
import { ELYTRA, readLedger, themeBox, vaultDiff, type KitNeed, type VaultDiff, type VaultLedger, type VaultStep, type VaultTheme } from './vault.ts';
import type { VaultKit } from './vault-kit.ts';
import { plural } from '../../chat/style.ts';

/** A spare elytra goes into the vault with at least this share of its uses left. */
export const ELYTRA_VAULT_SHARE = 0.5;
const ELYTRA_MAX = 432;

const bare = (n: string): string => n.replace(/^minecraft:/, '');

export interface VaultSkills {
  depositSlots(view: ContainerView, moves: readonly { slot: number; count: number; name?: string }[]): Promise<DepositResult>;
  take(view: ContainerView, slot: number, count?: number, prefer?: readonly number[]): Promise<{ ok: boolean; reason?: string; to?: number; moved: number }>;
}

export interface VaultOpsDeps {
  ender: Pick<EnderOps, 'session' | 'takeSlot' | 'put' | 'why' | 'pick' | 'silk' | 'carried'>;
  skills: VaultSkills;
  memory(): EnderMemory;
  boxes: Pick<BoxOps, 'putIn' | 'takeOut'>;
  inventory: { readonly slots: readonly (ItemStack | null)[]; rawItem?(window: number, slot: number): unknown; freeSlots(): number[]; window?(id: number): ContainerView | undefined };
  kit(): VaultKit;
  keepName(): string;
  flightBoxSlot?(): number | undefined;
  /** `vaultMendingElytra`: a spare elytra with Mending may go in. */
  mendingElytra(): boolean;
  /** `n` more of `name` loose out of the chests at home (only the stacks `accept` takes); how many came. */
  fromHome?(name: string, n: number, accept: (st: ItemStack) => boolean, cancelled: () => boolean, plain?: boolean): Promise<{ got: number; why?: string | undefined }>;
  /**
   * Of `name`, what the bot carries over its own keep (the vault may take that first); `planned`: what this pass takes of
   * the bot's own already, by name (Track RF36: food over the bot's food keep, counted once over every food).
   */
  surplus?(name: string, planned?: ReadonlyMap<string, number>): number;
  /** Of `name`, what the chests at home hold that the vault may take (by the memory). */
  atHome?(name: string, plain: boolean): number;
  /**
   * Track RF47: up to `n` more of `name` made loose after the surplus and the home stock (rockets: crafted from the loose
   * paper, gunpowder and sugar cane at home, skills/home/vault-rockets.ts); how many came, what they used, why fewer.
   */
  make?(name: string, n: number, cancelled: () => boolean): Promise<VaultMade>;
  /** One empty shulker box with no name out of the chests at home: its slot, or why none. */
  spareBox?(cancelled: () => boolean): Promise<number | string>;
  /** A carried box of this kind may become a vault box (not a kind a build places). */
  boxOk?(name: string): boolean;
  /** Keep the automatic armour step off until the release (SurvivalKit.holdArmour): armour for the emergency box. */
  holdArmour?(): () => void;
  log?: Logger;
}

/** Track RF47: what a `make` gave (rockets crafted for the box). */
export interface VaultMade {
  got: number;
  why?: string | undefined;
  /** The materials the crafts used, by name; sugar cane made into paper apart. */
  used?: Record<string, number>;
  cane?: number;
}

/** What one fill step did. */
export interface VaultPass {
  ok: boolean;
  step: VaultStep;
  /** Items put into the theme box (or empty boxes put in, bulk). */
  moved: Record<string, number>;
  why?: string;
  /** Gathered and still carried (the box did not take them). */
  left?: Record<string, number>;
  interrupted?: boolean;
  /** Track RF47: made for the box (rockets crafted): the item, how many, from what. */
  made?: { item: string; n: number; used: Record<string, number>; cane: number };
}

/** What a take out of a theme box gave. */
export interface VaultTake {
  ok: boolean;
  taken: Record<string, number>;
  why?: string;
  /** The ender chest used and how (EnderSession). */
  where?: Vec3;
  placed?: boolean;
  pickedUp?: boolean;
  left?: string;
  /** The box went back into the vault. */
  back?: boolean;
}

/** `a stack of 64 cobblestone, 1 iron_helmet` -> `64 cobblestone, 1 iron_helmet`. */
export function movedWords(m: Readonly<Record<string, number>>): string {
  return (
    Object.entries(m)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${v} ${k}`)
      .join(', ') || 'nothing'
  );
}

export class VaultOps {
  private readonly d: VaultOpsDeps;
  private readonly log: Logger;
  readonly stats = { passes: 0, made: 0, topped: 0, bulk: 0, takes: 0, swaps: 0 };

  constructor(d: VaultOpsDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  ledger(): VaultLedger {
    const m = this.d.memory();
    return readLedger(m.slots(), m.labels(), m.readAt);
  }

  diff(): VaultDiff {
    return vaultDiff(this.ledger(), this.d.kit());
  }

  /** May the stack go into the vault for `need` (plain gear only; an elytra by its uses and the Mending rule). */
  accepts(need: Pick<KitNeed, 'plain' | 'names'>, st: Pick<ItemStack, 'name' | 'enchants' | 'damage'>): boolean {
    if (!need.names.includes(bare(st.name))) return false;
    if (need.plain && (st.enchants?.length ?? 0) > 0) return false;
    if (bare(st.name) === ELYTRA) {
      if (enderRefusal(st, false, this.d.mendingElytra())) return false;
      const left = durabilityLeft(st) ?? ELYTRA_MAX;
      if (left < ELYTRA_MAX * ELYTRA_VAULT_SHARE) return false;
    }
    return true;
  }

  /** The vault's free slots as last read and the theme boxes still missing (a slot each is kept for them). */
  private boxSlotsInEnder(): Set<number> {
    const out = new Set<number>();
    this.d.memory()
      .slots()
      .forEach((s, i) => {
        if (s && isShulkerBox(s.name)) out.add(i);
      });
    return out;
  }

  /** Label the boxes that came into the ender chest since `before` (the slots that held a box then). */
  private labelNew(before: Set<number>, theme: VaultTheme, max = Infinity): number[] {
    const now = this.boxSlotsInEnder();
    const fresh = [...now].filter((i) => !before.has(i)).slice(0, max);
    for (const i of fresh) this.d.memory().label(i, theme);
    return fresh;
  }

  /** The carried empty boxes the vault may use: no name, not the flight kit's, of no kind a build places. */
  private spares(): { slot: number; name: string }[] {
    return carriedSpares(carriedBoxes(this.d.inventory, this.d.keepName(), this.d.flightBoxSlot?.())).filter((b) => !this.d.inventory.slots[b.slot]?.customName && (this.d.boxOk?.(b.name) ?? true));
  }

  /** A carried empty box with no name (not the flight kit's), or one out of the chests at home: its slot, or why none. */
  private async emptyBox(cancelled: () => boolean): Promise<number | string> {
    const spare = this.spares().find(() => true);
    if (spare) return spare.slot;
    if (!this.d.spareBox) return 'no empty shulker box carried';
    return this.d.spareBox(cancelled);
  }

  /**
   * The player slots `name` may be moved out of into a box, `count` at most: slots in `prefer` first (what the gathering
   * gained), then the main inventory from its end, then the hotbar; only stacks `ok` takes.
   */
  private movesFor(name: string, count: number, ok: (st: ItemStack) => boolean, prefer: ReadonlySet<number>): { slot: number; count: number; name: string }[] {
    const slots = this.d.inventory.slots;
    const order = [...[...prefer].sort((a, b) => b - a), ...Array.from({ length: 27 }, (_, k) => 35 - k), ...Array.from({ length: 9 }, (_, k) => 8 - k)];
    const seen = new Set<number>();
    const out: { slot: number; count: number; name: string }[] = [];
    let left = count;
    for (const i of order) {
      if (left <= 0) break;
      if (seen.has(i)) continue;
      seen.add(i);
      const st = slots[i];
      if (!st || st.count <= 0 || bare(st.name) !== name || !ok(st)) continue;
      const n = Math.min(left, st.count);
      out.push({ slot: i, count: n, name: st.name });
      left -= n;
    }
    return out;
  }

  /** One chore step (see the file comment). */
  async fill(step: VaultStep, cancelled: () => boolean, o: EnderSessionOptions = {}): Promise<VaultPass> {
    // the emergency box's armour, worn by the automatic armour step on the way, would never reach the box
    const release = step.kind !== 'bulk' && step.theme === 'emergency' ? this.d.holdArmour?.() : undefined;
    try {
      return await this.fillOnce(step, cancelled, o);
    } finally {
      release?.();
    }
  }

  private async fillOnce(step: VaultStep, cancelled: () => boolean, o: EnderSessionOptions): Promise<VaultPass> {
    this.stats.passes++;
    const pass: VaultPass = { ok: false, step, moved: {} };
    const stop = (): VaultPass => ({ ...pass, why: 'interrupted', interrupted: true });
    if (step.kind === 'bulk') return this.bulk(step.n, cancelled, o, pass);
    const t = this.diff().themes.find((x) => x.theme === step.theme);
    if (!t) return { ...pass, why: `${step.theme} is no part of the kit (vaultKit)` };
    // 1. the items, loose: the bot's surplus first, then the chests at home (only what the kit names)
    const before = this.d.inventory.slots.map((s) => (s ? { name: bare(s.name), count: s.count } : undefined));
    const want: { name: string; n: number; need: KitNeed }[] = [];
    const homeWhy: string[] = [];
    const planned = new Map<string, number>();
    for (const nd of t.needs) {
      let left = nd.short;
      if (left <= 0) continue;
      // armour and tools: the best tier there is one of; counts: the names in order
      for (const name of nd.need.names) {
        if (left <= 0) break;
        if (cancelled()) return stop();
        const sur = Math.min(left, this.d.surplus?.(name, planned) ?? 0);
        if (sur > 0) {
          want.push({ name, n: sur, need: nd.need });
          planned.set(name, (planned.get(name) ?? 0) + sur);
          left -= sur;
        }
        if (left <= 0) break;
        const home = this.d.atHome?.(name, nd.need.plain === true) ?? 0;
        if (home > 0 && this.d.fromHome) {
          const r = await this.d.fromHome(name, Math.min(left, home), (st) => this.accepts(nd.need, st), cancelled, nd.need.plain === true);
          if (cancelled()) return stop();
          if (r.got > 0) {
            want.push({ name, n: r.got, need: nd.need });
            left -= r.got;
          } else if (r.why) homeWhy.push(`${name}: ${r.why}`);
        }
        // Track RF47: the rest made (rockets crafted from the loose stock at home, the flight kit's round kept)
        if (left <= 0 || !this.d.make) continue;
        const m = await this.d.make(name, left, cancelled);
        if (cancelled()) return stop();
        if (m.got > 0) {
          const n = Math.min(m.got, left);
          want.push({ name, n, need: nd.need });
          left -= n;
          pass.made = { item: name, n: m.got, used: m.used ?? {}, cane: m.cane ?? 0 };
        } else if (m.why) homeWhy.push(`${name}: none made, ${m.why}`);
      }
    }
    if (!want.length) return { ...pass, why: `nothing for the ${t.theme} box came out of the chests at home${homeWhy.length ? ` (${homeWhy.slice(0, 2).join('; ')})` : ''}` };
    const gained = new Set<number>();
    this.d.inventory.slots.forEach((s, i) => {
      const b0 = before[i];
      if (s && s.count > 0 && (b0 ? b0.name !== bare(s.name) || b0.count < s.count : true)) gained.add(i);
    });
    // 2. the box: a theme box out of the ender chest, or an empty one
    let box: number;
    if (step.kind === 'top') {
      const l = this.ledger();
      const b = themeBox(l, step.theme);
      if (b?.slot !== step.slot) return { ...pass, why: `the ${step.theme} box is no longer in ender slot ${step.slot}`, left: this.gatheredLeft(want) };
      const r = await this.d.ender.takeSlot(cancelled, b.slot, b.name, { ...o, prefer: [8, 7, 6, 5, 4, 3, 2, 1, 0] });
      if (cancelled()) return stop();
      if (!r.ok || !r.value || r.value.moved <= 0 || r.value.to === undefined) return { ...pass, why: `the ${step.theme} box did not come out of my ender chest (${r.value?.reason ?? r.reason ?? 'no reason'})`, left: this.gatheredLeft(want) };
      box = r.value.to;
    } else {
      const e = await this.emptyBox(cancelled);
      if (cancelled()) return stop();
      if (typeof e === 'string') return { ...pass, why: `no box for the ${step.theme} theme: ${e}`, left: this.gatheredLeft(want) };
      box = e;
    }
    // 3. the items into the box (placed beside the bot, filled, picked up again)
    const tally = { requests: 0 };
    const byNeed = (name: string): KitNeed => want.find((w) => w.name === name)!.need;
    const moves = (): { slot: number; count: number; name: string }[] => {
      const total = new Map<string, number>();
      for (const w of want) total.set(w.name, (total.get(w.name) ?? 0) + w.n);
      return [...total].flatMap(([name, n]) => this.movesFor(name, n - (pass.moved[name] ?? 0), (st) => this.accepts(byNeed(name), st), gained));
    };
    const r = await this.d.boxes.putIn(box, () => moves(), tally, cancelled, {
      onMoved: (m) => {
        for (const [k, v] of Object.entries(m.moved)) pass.moved[bare(k)] = (pass.moved[bare(k)] ?? 0) + v;
      },
    });
    if (cancelled()) return stop();
    if ('reason' in r) return { ...pass, why: `the box did not go down: ${r.reason}`, left: this.gatheredLeft(want) };
    if (typeof r.back === 'string') return { ...pass, why: `the box was not picked up again (${r.back})`, left: this.gatheredLeft(want) };
    // 4. the box back into the vault, labelled
    const back = await this.boxIn([r.back], step.theme, cancelled, o);
    if (cancelled()) return stop();
    pass.left = this.gatheredLeft(want, pass.moved);
    if (!pass.left) delete pass.left;
    if (!back.ok) return { ...pass, why: `the ${step.theme} box stays with me: ${back.why ?? 'not put back'}` };
    if (step.kind === 'make') this.stats.made++;
    else this.stats.topped++;
    pass.ok = true;
    this.log.info(`vault: ${step.kind === 'make' ? 'made' : 'topped up'} the ${step.theme} box: ${movedWords(pass.moved)}`);
    return pass;
  }

  /** What was gathered and is not in the box (still carried). */
  private gatheredLeft(want: readonly { name: string; n: number }[], moved: Readonly<Record<string, number>> = {}): Record<string, number> | undefined {
    const out: Record<string, number> = {};
    for (const w of want) out[w.name] = (out[w.name] ?? 0) + w.n;
    for (const [k, v] of Object.entries(moved)) if (out[k] !== undefined) out[k] -= v;
    for (const k of Object.keys(out)) if (out[k]! <= 0) delete out[k];
    return Object.keys(out).length ? out : undefined;
  }

  /** The boxes of these inventory slots into the ender chest, labelled `theme`. */
  async boxIn(slots: readonly number[], theme: VaultTheme, cancelled: () => boolean, o: EnderSessionOptions = {}): Promise<{ ok: boolean; why?: string; put: number; where?: Vec3; placed?: boolean; pickedUp?: boolean; left?: string }> {
    const names = slots.map((i) => this.d.inventory.slots[i]?.name ?? '');
    const before = new Set<number>();
    const r = await this.d.ender.session(
      cancelled,
      async (view) => {
        (this.d.inventory.window?.(view.id) ?? view).slots.forEach((s, i) => {
          if (s && isShulkerBox(s.name)) before.add(i);
        });
        const moves = slots.flatMap((s, k) => (this.d.inventory.slots[s]?.name === names[k] && isShulkerBox(names[k]!) ? [{ slot: s, count: 1, name: names[k]! }] : []));
        if (!moves.length) return { total: 0, reason: 'the box moved' };
        const d = await this.d.skills.depositSlots(view, moves);
        return { total: d.total, ...(d.total < moves.length ? { reason: d.reason === 'container_full' ? 'my ender chest is full' : (d.reason ?? 'it took no more') } : {}) };
      },
      o,
    );
    this.labelNew(before, theme, r.value?.total ?? 0);
    const put = r.value?.total ?? 0;
    const why = r.value?.reason ?? r.reason;
    return { ok: r.ok && put === slots.length, ...(why ? { why } : {}), put, ...(r.at ? { where: r.at } : {}), ...(r.placed ? { placed: true } : {}), ...(r.pickedUp ? { pickedUp: true } : {}), ...(r.left ? { left: r.left } : {}) };
  }

  /** The bulk theme: `n` empty boxes with no name into the ender chest. */
  private async bulk(n: number, cancelled: () => boolean, o: EnderSessionOptions, pass: VaultPass): Promise<VaultPass> {
    const slots: number[] = [];
    let why: string | undefined;
    for (let k = 0; k < n; k++) {
      if (cancelled()) return { ...pass, why: 'interrupted', interrupted: true };
      // (a free inventory slot stays for the box after the next)
      const carried = this.spares().filter((b) => !slots.includes(b.slot));
      if (carried[0]) {
        slots.push(carried[0].slot);
        continue;
      }
      if (!this.d.spareBox || this.d.inventory.freeSlots().length < 2) break;
      const e = await this.d.spareBox(cancelled);
      if (typeof e === 'string') {
        why = e;
        break;
      }
      slots.push(e);
    }
    if (!slots.length) return { ...pass, why: `no empty shulker box with no name to hand${why ? ` (${why})` : ''}` };
    const r = await this.boxIn(slots, 'bulk', cancelled, o);
    if (cancelled()) return { ...pass, why: 'interrupted', interrupted: true };
    if (r.put > 0) pass.moved['empty shulker box'] = r.put;
    this.stats.bulk += r.put;
    pass.ok = r.put > 0;
    if (!r.ok) pass.why = r.why ?? 'not every box went in';
    this.log.info(`vault: ${plural(r.put, 'empty box', 'empty boxes')} put in for the bulk theme${r.why ? ` (${r.why})` : ''}`);
    return pass;
  }

  /**
   * A theme box out of the vault, what is asked of it taken into the inventory (`only`: of these names, `want` at most;
   * else all), the box back into the vault with its label.
   */
  async takeFrom(theme: Exclude<VaultTheme, 'bulk'>, only: { names: readonly string[]; want: number } | undefined, cancelled: () => boolean, o: EnderSessionOptions = {}): Promise<VaultTake> {
    const b = themeBox(this.ledger(), theme);
    if (!b) return { ok: false, taken: {}, why: `no ${theme} box in my ender vault` };
    if (this.d.inventory.freeSlots().length < 3) return { ok: false, taken: {}, why: 'no room in my inventory for the box (3 free slots needed)' };
    const t = await this.d.ender.takeSlot(cancelled, b.slot, b.name, { ...o, prefer: [8, 7, 6, 5, 4, 3, 2, 1, 0] });
    const where = { ...(t.at ? { where: t.at } : {}), ...(t.placed ? { placed: true } : {}), ...(t.pickedUp ? { pickedUp: true } : {}), ...(t.left ? { left: t.left } : {}) };
    if (cancelled()) return { ok: false, taken: {}, why: 'interrupted', ...where };
    if (!t.ok || !t.value || t.value.moved <= 0 || t.value.to === undefined) return { ok: false, taken: {}, why: `the ${theme} box did not come out of my ender chest (${t.value?.reason ?? t.reason ?? 'no reason'})`, ...where };
    this.stats.takes++;
    const count = (): Map<string, number> => {
      const m = new Map<string, number>();
      for (const s of this.d.inventory.slots.slice(0, 36)) if (s && s.count > 0 && !isShulkerBox(s.name)) m.set(bare(s.name), (m.get(bare(s.name)) ?? 0) + s.count);
      return m;
    };
    const c0 = count();
    const out: { slot?: number } = {};
    const r = await this.d.boxes.takeOut(t.value.to, { requests: 0 }, cancelled, only ? { item: (n: string) => only.names.includes(bare(n)), want: only.want } : undefined, out);
    const taken: Record<string, number> = {};
    for (const [k, v] of count()) if (v > (c0.get(k) ?? 0)) taken[k] = v - (c0.get(k) ?? 0);
    const slot = out.slot ?? t.value.to;
    const st = this.d.inventory.slots[slot];
    const boxBack = st && isShulkerBox(st.name) ? slot : undefined;
    if (boxBack === undefined) return { ok: Object.keys(taken).length > 0, taken, why: `the ${theme} box was not picked up again (${r})`, ...where };
    // the box back in (an empty emergency box keeps its slot's label: the chore fills it again)
    const back = cancelled() ? { ok: false, why: 'interrupted', put: 0 } : await this.boxIn([boxBack], theme, () => false, o);
    return { ok: Object.keys(taken).length > 0, taken, ...(r !== 'emptied' && r !== 'emptied partly' ? { why: r } : back.ok ? {} : { why: `the ${theme} box stays with me: ${back.why ?? 'not put back'}` }), back: back.ok, ...where };
  }

  /** The stash step's swap: the full boxes of `full` in (bulk), one empty bulk box out when `takeEmpty` (one open). */
  async swap(full: readonly number[], takeEmpty: boolean, cancelled: () => boolean, o: EnderSessionOptions = {}): Promise<{ ok: boolean; reason?: string; put: number; took: boolean; where?: Vec3; pickedUp?: boolean; left?: string }> {
    this.stats.swaps++;
    const names = full.map((i) => this.d.inventory.slots[i]?.name ?? '');
    const before = new Set<number>();
    const mem = this.d.memory();
    const r = await this.d.ender.session(
      cancelled,
      async (view) => {
        const w = (): ContainerView => this.d.inventory.window?.(view.id) ?? view;
        w().slots.forEach((s, i) => {
          if (s && isShulkerBox(s.name)) before.add(i);
        });
        let put = 0;
        const moves = full.flatMap((s, k) => (this.d.inventory.slots[s]?.name === names[k] && isShulkerBox(names[k]!) ? [{ slot: s, count: 1, name: names[k]! }] : []));
        if (moves.length) put = (await this.d.skills.depositSlots(view, moves)).total;
        let took = false;
        if (takeEmpty && this.d.inventory.freeSlots().length > 0) {
          const i = w().slots.findIndex((s, k) => !!s && isShulkerBox(s.name) && before.has(k) && !s.customName && shulkerSlotsUsed(this.d.inventory.rawItem?.(view.id, k)) === 0 && this.d.inventory.rawItem?.(view.id, k) !== undefined && (mem.labelOf(k) ?? 'bulk') === 'bulk');
          if (i >= 0) took = (await this.d.skills.take(view, i, 1, [8, 7, 6, 5, 4, 3, 2, 1, 0])).moved > 0;
        }
        return { put, took };
      },
      { needSilk: true, findR: 6, walkR: 0, ...o },
    );
    const put = r.value?.put ?? 0;
    this.labelNew(before, 'bulk', put);
    const took = r.value?.took ?? false;
    const ok = r.ok && (put > 0 || took);
    return { ok, ...(ok ? {} : { reason: r.reason ?? 'nothing moved' }), put, took, ...(r.at ? { where: r.at } : {}), ...(r.pickedUp ? { pickedUp: true } : {}), ...(r.left ? { left: r.left } : {}) };
  }
}
