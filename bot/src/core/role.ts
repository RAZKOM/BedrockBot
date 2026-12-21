// Who may do what: three roles, each allowed everything the one below it is.
export type Role = 'owner' | 'member' | 'guest';

const RANK: Readonly<Record<Role, number>> = { guest: 0, member: 1, owner: 2 };

/** Does `have` reach `need`? */
export function roleAllows(have: Role, need: Role): boolean {
  return RANK[have] >= RANK[need];
}

/** The lower of two roles (a device approved by a member is at most a member). */
export function lowerRole(a: Role, b: Role): Role {
  return RANK[a] <= RANK[b] ? a : b;
}

export function isRole(v: unknown): v is Role {
  return v === 'owner' || v === 'member' || v === 'guest';
}
