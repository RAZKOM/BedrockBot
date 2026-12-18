// Track EV1 (decision 0176, docs/home.md "The ender vault"): the vault's target kit as the owner sets it, the `vaultKit`
// setting. Pure and free of imports (config/settings.ts parses it).
//
//   rockets N     rockets in the vault's rocket box (0: no rocket box)
//   elytras N     spare elytras in the vault's elytra box (0: none)
//   emergency on  the emergency box: a full armour set, a sword, a pickaxe, an axe, a shovel, food, throwaway blocks, a
//                 water bucket and torches (off: none)
//   food N        food in the emergency box
//   blocks N      throwaway blocks in the emergency box
//   torches N     torches in the emergency box
//   bulk N        empty shulker boxes kept in the vault for jobs: a full one goes in, an empty one comes out (0: none)

export interface VaultKit {
  rockets: number;
  elytras: number;
  emergency: boolean;
  food: number;
  blocks: number;
  torches: number;
  bulk: number;
}

export const DEFAULT_VAULT_KIT: Readonly<VaultKit> = { rockets: 256, elytras: 1, emergency: true, food: 32, blocks: 64, torches: 32, bulk: 3 };

/** The highest count of each number key (a box holds 27 stacks; the vault 27 boxes, three of them the themes'). */
export const VAULT_KIT_MAX: Readonly<Record<Exclude<keyof VaultKit, 'emergency'>, number>> = { rockets: 1728, elytras: 27, food: 1152, blocks: 1152, torches: 1152, bulk: 24 };

/** Stacks the emergency box gives its armour, tools and water bucket (4 + 4 + 1); food, blocks and torches share the rest. */
export const EMERGENCY_FIXED_STACKS = 9;
/** Slots of a shulker box. */
const BOX_SLOTS = 27;

export class VaultKitError extends Error {}

const ORDER: readonly (keyof VaultKit)[] = ['rockets', 'elytras', 'emergency', 'food', 'blocks', 'torches', 'bulk'];

/** Stacks the emergency box needs for this kit. */
export function emergencyStacks(k: Pick<VaultKit, 'food' | 'blocks' | 'torches'>): number {
  return EMERGENCY_FIXED_STACKS + Math.ceil(k.food / 64) + Math.ceil(k.blocks / 64) + Math.ceil(k.torches / 64);
}

/**
 * `rockets 256, elytras 1, emergency on, bulk 3` -> the kit: the keys named override the defaults (`default` alone: the
 * defaults); a number key also takes `off` (0). Throws VaultKitError with the owner's words.
 */
export function parseVaultKit(raw: string): VaultKit {
  const k: VaultKit = { ...DEFAULT_VAULT_KIT };
  const text = raw.trim().toLowerCase();
  if (text === '' || text === 'default') return k;
  const words = text.split(/[\s,;:=]+/).filter(Boolean);
  if (words.length % 2 !== 0) throw new VaultKitError(`vaultKit: pairs of a name and a count, like "${vaultKitText(DEFAULT_VAULT_KIT)}"; got "${raw}"`);
  for (let i = 0; i < words.length; i += 2) {
    const key = words[i]!;
    const v = words[i + 1]!;
    if (!(ORDER as readonly string[]).includes(key)) throw new VaultKitError(`vaultKit: ${key} is no part of the kit (${ORDER.join(', ')})`);
    if (key === 'emergency') {
      if (v !== 'on' && v !== 'off') throw new VaultKitError(`vaultKit: emergency is on or off, got "${v}"`);
      k.emergency = v === 'on';
      continue;
    }
    const nk = key as Exclude<keyof VaultKit, 'emergency'>;
    const n = v === 'off' ? 0 : Number(v);
    if (!Number.isInteger(n) || n < 0 || n > VAULT_KIT_MAX[nk]) throw new VaultKitError(`vaultKit: ${key} is a whole number from 0 to ${VAULT_KIT_MAX[nk]} (or off), got "${v}"`);
    k[nk] = n;
  }
  if (k.emergency && emergencyStacks(k) > BOX_SLOTS) throw new VaultKitError(`vaultKit: the emergency box holds 27 stacks: its armour, tools and water bucket take 9, so food, blocks and torches may take 18 stacks of 64 together (now ${emergencyStacks(k) - EMERGENCY_FIXED_STACKS})`);
  return k;
}

/** The kit in the setting's words (every key, in order). */
export function vaultKitText(k: Readonly<VaultKit>): string {
  return ORDER.map((key) => `${key} ${key === 'emergency' ? (k.emergency ? 'on' : 'off') : k[key]}`).join(', ');
}

/** The setting's default text. */
export const VAULT_KIT_DEFAULT_TEXT = vaultKitText(DEFAULT_VAULT_KIT);
