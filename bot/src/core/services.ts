// What the parts of one bot offer each other: a part provides its service under a key, another asks for it by that key and
// never by the file that makes it. Undefined when this bot has none (no walking, the part left out).
//
//   export const FISHING = serviceKey<Fishing>('fishing');   // beside the service's interface
//   provide(task, FISHING, fishing);                         // where it is made
//   service(task, FISHING)?.spot(at, 24);                    // where it is used

/** Names a service and carries its type. */
export interface ServiceKey<T> {
  readonly id: string;
  readonly type?: T;
}

const tables = new WeakMap<object, Map<string, unknown>>();

export const serviceKey = <T>(id: string): ServiceKey<T> => ({ id });

export function provide<T>(bot: object, key: ServiceKey<T>, it: T): T {
  const table = tables.get(bot) ?? new Map<string, unknown>();
  tables.set(bot, table);
  table.set(key.id, it);
  return it;
}

export function service<T>(bot: object, key: ServiceKey<T>): T | undefined {
  return tables.get(bot)?.get(key.id) as T | undefined;
}
