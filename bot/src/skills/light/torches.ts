// Track LT1, Track RF26 (F5, Realm check 27): `!light` gets its torches. The coal or charcoal and sticks carried are
// crafted first (4 torches a craft), before any walk: the Realm's castle job walked 230 blocks to the home chest for 13
// torches while it carried 10 coal and 10 sticks. Only the shortfall is fetched (the carried boxes, then the home
// chests), then crafted from what the craft still lacks, fetched the same way. Pure of the bot: the ports are the
// inventory count, the crafting chain's plan, the crafter and the supply.

/** A crafting chain's plan for `n` torches from what is carried now (skills/craft/chain.ts planChain). */
export interface TorchChain {
  missing: readonly { item: string; n: number }[];
  steps: readonly { item: string; n: number }[];
}

export interface TorchPorts {
  /** Torches carried now. */
  carried(): number;
  /** The chain for `n` torches from the inventory as it is now; none: no crafter. */
  chain?(n: number): TorchChain;
  craft?(item: string, n: number, cancelled: () => boolean): Promise<{ ok: boolean; reason?: string }>;
  /** Make `n` of `item` carried from the carried boxes and the home chests; its loose count after. */
  ensure?(item: string, n: number, cancelled: () => boolean): Promise<{ loose: number }>;
  /** Loose count of `item` carried. */
  loose?(item: string): number;
  log?: { info(m: string): void };
}

const torchWords = (n: number): string => `${n} torch${n === 1 ? '' : 'es'}`;

/** The largest number of torches up to `n` the materials carried make (4 a craft), with its chain; none: none more. */
function most(p: TorchPorts, n: number): { n: number; chain: TorchChain } | undefined {
  if (!p.chain) return undefined;
  let make = n;
  let c = p.chain(make);
  while (c.missing.length && make > p.carried()) {
    make = Math.max(p.carried(), make - 4);
    c = p.chain(make);
  }
  return c.missing.length || make <= p.carried() ? undefined : { n: make, chain: c };
}

async function craftChain(p: TorchPorts, c: TorchChain, cancelled: () => boolean): Promise<string | undefined> {
  for (const s of c.steps) {
    const r = await p.craft!(s.item, s.n, cancelled);
    if (cancelled()) return undefined;
    if (!r.ok) return `could not craft ${s.item} (${r.reason ?? 'refused'})`;
  }
  return undefined;
}

/** Get torches until `n` are carried; why not, when short (undefined: enough, or cancelled). */
export async function getTorches(p: TorchPorts, n: number, cancelled: () => boolean): Promise<string | undefined> {
  if (p.carried() >= n) return undefined;
  // 1. what the materials carried make, before any walk
  const first = most(p, n);
  if (first) {
    const why = await craftChain(p, first.chain, cancelled);
    if (cancelled()) return undefined;
    if (why) p.log?.info(`light: ${why}`);
    else p.log?.info(`light: crafted from what was carried: ${p.carried()} torches carried (${torchWords(n)} wanted)`);
  }
  if (p.carried() >= n) return undefined;
  // 2. only the shortfall from the boxes and the home chests
  if (p.ensure) await p.ensure('torch', n, cancelled);
  if (p.carried() >= n || cancelled()) return undefined;
  if (!p.chain || !p.craft) return `${p.carried()} of ${torchWords(n)}: no crafter to make more`;
  // 3. what the craft still lacks (coal or charcoal, sticks or wood), from the boxes and the home chests, then crafted
  let c = p.chain(n);
  if (c.missing.length && p.ensure && p.loose) {
    for (const leaf of c.missing) {
      const r = await p.ensure(leaf.item, p.loose(leaf.item) + leaf.n, cancelled);
      if (cancelled()) return undefined;
      if (leaf.item === 'coal' && r.loose < leaf.n) await p.ensure('charcoal', p.loose('charcoal') + leaf.n, cancelled);
    }
    c = p.chain(n);
  }
  const m = c.missing.length ? most(p, n) : { n, chain: c };
  if (m) {
    const why = await craftChain(p, m.chain, cancelled);
    if (cancelled()) return undefined;
    if (why) return why;
  }
  if (p.carried() >= n) return undefined;
  const short = p.chain(n).missing;
  const what = short.length ? short.map((x) => `${x.n} ${x.item}`).join(', ') : 'materials';
  return `${p.carried()} of ${torchWords(n)}: short of ${what} (coal or charcoal and sticks)`;
}
