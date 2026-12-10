// Track B33: a castle drawn by code, as `!design` answers (decision 0170's answer format), for the instant build at the
// size of a design's site (48 x 32 x 48) when no recorded call of a castle is given: a curtain wall with battlements
// and a gate, four corner towers with two floors and windows, a keep of three floors with windows, a door and
// torches, a cobblestone path from the gate. About 5 000 blocks on flat ground.

const SIDE = 44;

/** The answer (its JSON text is what the model would write), for a site whose ground is at the site's y -1. */
export function castleAnswer(): Record<string, unknown> {
  const H = 19;
  const grid: string[][][] = Array.from({ length: H }, () => Array.from({ length: SIDE }, () => Array.from({ length: SIDE }, () => '.')));
  const set = (x: number, y: number, z: number, c: string): void => {
    if (x >= 0 && x < SIDE && z >= 0 && z < SIDE && y >= 0 && y < H) grid[y]![z]![x] = c;
  };
  // the curtain wall: a ring at 2..41, 10 high, battlements on top; the gate in the south side (x 20..23, y 0..4)
  const lo = 2;
  const hi = SIDE - 3;
  for (let x = lo; x <= hi; x++)
    for (let z = lo; z <= hi; z++) {
      if (x !== lo && x !== hi && z !== lo && z !== hi) continue;
      for (let y = 0; y < 10; y++) set(x, y, z, 'S');
      if ((x + z) % 2 === 0) set(x, 10, z, 'S');
    }
  for (let x = 20; x <= 23; x++) for (let y = 0; y < 5; y++) set(x, y, hi, '.');
  // the corner towers: 7 x 7 shells 14 high, plank floors at 0 and 7, windows at 4 and 10, battlements at 14
  for (const [cx, cz] of [
    [lo, lo],
    [hi, lo],
    [lo, hi],
    [hi, hi],
  ] as const) {
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++) {
        const x = cx + dx;
        const z = cz + dz;
        const edge = Math.abs(dx) === 3 || Math.abs(dz) === 3;
        if (edge) {
          for (let y = 0; y < 14; y++) set(x, y, z, (y === 4 || y === 10) && (dx === 0 || dz === 0) ? 'G' : 'S');
          if ((dx + dz) % 2 === 0) set(x, 14, z, 'S');
        } else {
          set(x, 0, z, 'P');
          set(x, 7, z, 'P');
          for (let y = 1; y < 7; y++) set(x, y, z, '.');
          for (let y = 8; y < 14; y++) set(x, y, z, '.');
        }
      }
  }
  // the keep: 14 x 14 at 15..28, 18 high, floors at 0 (cobblestone), 6 and 12 (planks), windows, battlements at 18
  const k0 = 15;
  const k1 = 28;
  for (let x = k0; x <= k1; x++)
    for (let z = k0; z <= k1; z++) {
      const edge = x === k0 || x === k1 || z === k0 || z === k1;
      if (edge) {
        for (let y = 0; y < 18; y++) set(x, y, z, [3, 9, 15].includes(y) && (x + z) % 4 === 0 && !(x === k0 && z === k0) ? 'G' : 'S');
        if ((x + z) % 2 === 0) set(x, 18, z, 'S');
      } else {
        set(x, 0, z, 'C');
        set(x, 6, z, 'P');
        set(x, 12, z, 'P');
      }
    }
  // the keep's door (south face, x 21) and torches on each floor's corners
  set(21, 1, k1, 'D');
  set(21, 2, k1, '.');
  for (const y of [1, 7, 13]) for (const [x, z] of [[k0 + 1, k0 + 1], [k1 - 1, k0 + 1], [k0 + 1, k1 - 1], [k1 - 1, k1 - 1]] as const) set(x, y, z, 'T');
  // the path from the gate to the keep's door
  for (let z = k1 + 1; z <= hi; z++) for (let x = 20; x <= 23; x++) set(x, 0, z, 'C');
  return {
    name: 'stone_castle',
    about: 'a stone brick castle: a curtain wall with battlements and a gate, four corner towers and a keep of three floors',
    structure: {
      layers: grid.map((layer) => layer.map((row) => row.join('').replace(/\.+$/, ''))),
      legend: {
        S: 'stone_bricks',
        C: 'cobblestone',
        P: 'oak_planks',
        G: 'glass',
        T: 'torch',
        D: { name: 'wooden_door', states: { 'minecraft:cardinal_direction': 'south' } },
      },
    },
    origin: [2, 0, 2],
    rotation: 0,
  };
}
