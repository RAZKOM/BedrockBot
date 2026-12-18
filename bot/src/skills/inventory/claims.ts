// Track RF37: the items a running user job claimed for itself (docs/dev/home.md "What is never unloaded"). On the Realm a
// `!smelt raw_iron 8` started while the home chore's unload was finishing: the unload's last requests stored the 8 raw
// iron after the smelt had read them, and the smelt ended `smelted nothing ... (0 s)`. A job that needs carried items
// claims their kinds when it starts and lets them go when it ends; the home logistics' plans hold the claimed kinds back
// (logistics.ts `HomeDeps.claimed`) and a deposit under way skips them (chest.ts depositSlots `skip`).
// One registry per bot (keyed by its task object).

const claims = new WeakMap<object, Map<number, ReadonlySet<string>>>();
let nextId = 1;

/** Claim `names` for a job of the bot `task`; the returned function lets them go (again: nothing). */
export function claimItems(task: object, names: Iterable<string>): () => void {
  let m = claims.get(task);
  if (!m) claims.set(task, (m = new Map<number, ReadonlySet<string>>()));
  const id = nextId++;
  m.set(id, new Set([...names].map((n) => n.replace(/^minecraft:/, ''))));
  const owner = m;
  return () => {
    owner.delete(id);
  };
}

/** The kinds the bot's running jobs claimed now (empty: none). */
export function claimedItems(task: object): ReadonlySet<string> {
  const m = claims.get(task);
  if (!m?.size) return EMPTY;
  const out = new Set<string>();
  for (const s of m.values()) for (const n of s) out.add(n);
  return out;
}

const EMPTY: ReadonlySet<string> = new Set();
