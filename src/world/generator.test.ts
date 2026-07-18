import { describe, expect, it } from 'vitest';
import { generateWorld, hasNarrowTerrainPassage, worldHash } from './generator';
import {
  BASE_LAND_HEIGHT,
  CellRole,
  GRID_SIZE,
  TERRAIN_LEVEL_HEIGHT,
  cellIndex,
  type WorldIntent,
} from './types';

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

function harborHasOceanAccess(world: ReturnType<typeof generateWorld>, x: number, z: number, rotation: number): boolean {
  const direction = DIRECTIONS[rotation % DIRECTIONS.length];
  const startX = x + direction.x;
  const startZ = z + direction.z;
  if (startX < 0 || startZ < 0 || startX >= world.width || startZ >= world.height) return true;
  const start = cellIndex(startX, startZ, world.width);
  if (world.land[start]) return false;
  const visited = new Uint8Array(world.land.length);
  const queue = [start];
  visited[start] = 1;
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    const currentX = current % world.width;
    const currentZ = Math.floor(current / world.width);
    if (currentX === 0 || currentZ === 0 || currentX === world.width - 1 || currentZ === world.height - 1) return true;
    for (const step of DIRECTIONS) {
      const neighbor = cellIndex(currentX + step.x, currentZ + step.z, world.width);
      if (world.land[neighbor] || visited[neighbor]) continue;
      visited[neighbor] = 1;
      queue.push(neighbor);
    }
  }
  return false;
}

function connectedComponentCount(cells: number[], width: number): number {
  const remaining = new Set(cells);
  let components = 0;
  while (remaining.size > 0) {
    components += 1;
    const start = remaining.values().next().value as number;
    const queue = [start];
    remaining.delete(start);
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) break;
      const x = current % width;
      const z = Math.floor(current / width);
      for (const direction of DIRECTIONS) {
        const neighbor = cellIndex(x + direction.x, z + direction.z, width);
        if (!remaining.delete(neighbor)) continue;
        queue.push(neighbor);
      }
    }
  }
  return components;
}

const intent: WorldIntent = {
  worldSeed: 123456,
  seeds: [
    { id: 1, kind: 'home', x: 24, z: 20, rotation: 3 },
    { id: 2, kind: 'market', x: 18, z: 22, rotation: 0 },
    { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0 },
    { id: 4, kind: 'tower', x: 16, z: 18, rotation: 2 },
  ],
};

describe('generateWorld', () => {
  it('generates multiple compact deterministic terrain pieces', () => {
    for (let sample = 0; sample < 32; sample += 1) {
      const world = generateWorld({ worldSeed: 31000 + sample, seeds: [] });
      const raised = [...world.terrainLevels.keys()].filter((index) => world.land[index] && world.terrainLevels[index] >= 1);
      const upperTier = raised.filter((index) => world.terrainLevels[index] >= 2);
      expect(raised.length, `world seed ${31000 + sample}`).toBeGreaterThanOrEqual(6);
      expect(raised.length).toBeLessThanOrEqual(20);
      expect(connectedComponentCount(raised, world.width)).toBeGreaterThanOrEqual(2);
      expect(connectedComponentCount([...world.terrainLevels.keys()].filter((index) => world.terrainLevels[index] >= 1), world.width)).toBeGreaterThanOrEqual(6);
      expect(hasNarrowTerrainPassage(world.terrainLevels, world.width, world.height)).toBe(false);
      expect(upperTier.every((index) => world.terrainLevels[index] === 2)).toBe(true);
      for (const index of raised) {
        expect(world.land[index]).toBe(1);
        expect(world.heights[index]).toBeCloseTo(BASE_LAND_HEIGHT + world.terrainLevels[index] * TERRAIN_LEVEL_HEIGHT, 5);
        expect([CellRole.Open, CellRole.Trees, CellRole.Rock]).toContain(world.roles[index]);
      }
      for (let index = 0; index < world.roles.length; index += 1) {
        if ([CellRole.Home, CellRole.Shop, CellRole.Warehouse].includes(world.roles[index] as CellRole)) {
          expect(world.terrainLevels[index]).toBe(0);
        }
      }
    }
  });

  it('detects cardinal corridors and diagonal cliff pinches', () => {
    const width = 7;
    const cardinal = new Uint8Array(width * width);
    cardinal[cellIndex(2, 3, width)] = 1;
    cardinal[cellIndex(4, 3, width)] = 1;
    expect(hasNarrowTerrainPassage(cardinal, width, width)).toBe(true);

    const diagonal = new Uint8Array(width * width);
    diagonal[cellIndex(2, 2, width)] = 1;
    diagonal[cellIndex(3, 3, width)] = 1;
    expect(hasNarrowTerrainPassage(diagonal, width, width)).toBe(true);

    const open = new Uint8Array(width * width);
    open[cellIndex(2, 2, width)] = 1;
    open[cellIndex(3, 2, width)] = 1;
    expect(hasNarrowTerrainPassage(open, width, width)).toBe(false);
  });

  it('is deterministic for the same intent', () => {
    expect(worldHash(generateWorld(intent))).toBe(worldHash(generateWorld(intent)));
  });

  it('never rerolls terrain levels during incremental edits', () => {
    for (let sample = 0; sample < 12; sample += 1) {
      const emptyIntent: WorldIntent = { worldSeed: 73000 + sample, seeds: [] };
      const before = generateWorld(emptyIntent);
      let harbor: { x: number; z: number; rotation: number } | undefined;
      for (let z = 2; z < before.height - 2 && !harbor; z += 1) {
        for (let x = 2; x < before.width - 2 && !harbor; x += 1) {
          const cell = cellIndex(x, z, before.width);
          if (!before.land[cell] || before.terrainLevels[cell] > 0) continue;
          for (let rotation = 0; rotation < DIRECTIONS.length; rotation += 1) {
            const direction = DIRECTIONS[rotation];
            const front = cellIndex(x + direction.x, z + direction.z, before.width);
            if (!before.land[front] && before.terrainLevels[front] === 0) {
              harbor = { x, z, rotation };
              break;
            }
          }
        }
      }
      expect(harbor).toBeDefined();
      if (!harbor) continue;
      const harborIntent: WorldIntent = {
        worldSeed: emptyIntent.worldSeed,
        seeds: [{ id: 1, kind: 'harbor', ...harbor }],
      };
      const withHarbor = generateWorld(harborIntent, before, emptyIntent);
      const removed = generateWorld(emptyIntent, withHarbor, harborIntent);
      expect(withHarbor.terrainLevels).toEqual(before.terrainLevels);
      expect(removed.terrainLevels).toEqual(before.terrainLevels);
      expect(harborHasOceanAccess(withHarbor, harbor.x, harbor.z, harbor.rotation)).toBe(true);
    }
  });

  it('never resolves building roles away from player seeds', () => {
    for (let sample = 0; sample < 12; sample += 1) {
      const world = generateWorld({
        worldSeed: 62000 + sample,
        seeds: [
          { id: 1, kind: 'home', x: 23, z: 20, rotation: 3 },
          { id: 2, kind: 'market', x: 18, z: 22, rotation: 0 },
          { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0 },
        ],
      });
      const seedCells = new Set([
        cellIndex(23, 20, world.width),
        cellIndex(18, 22, world.width),
        cellIndex(20, 26, world.width),
      ]);
      for (let index = 0; index < world.roles.length; index += 1) {
        if (!seedCells.has(index)) {
          expect([CellRole.Home, CellRole.Shop, CellRole.Warehouse]).not.toContain(world.roles[index]);
        }
      }
    }
  });

  it('keeps every semantic seed on land with its building role', () => {
    const world = generateWorld(intent);
    const expectedRoles = [CellRole.Home, CellRole.Plaza, CellRole.Warehouse, CellRole.Rock];
    intent.seeds.forEach((seed, index) => {
      const cell = cellIndex(seed.x, seed.z, GRID_SIZE);
      expect(world.land[cell]).toBe(1);
      expect(world.roles[cell]).toBe(expectedRoles[index]);
    });
  });

  it('creates a real collapse trace without unresolved land cells', () => {
    const world = generateWorld(intent);
    expect(world.trace.length).toBeGreaterThan(20);
    for (let index = 0; index < world.land.length; index += 1) {
      if (!world.land[index]) continue;
      expect(world.roles[index]).not.toBe(CellRole.Water);
      expect(world.collapseOrder[index]).toBeGreaterThanOrEqual(0);
      expect(world.trace[world.collapseOrder[index]].cell).toBe(index);
      expect(world.trace[world.collapseOrder[index]].state).toBe(world.roles[index]);
    }
  });

  it('keeps planned routes on land and preserves water in front of a harbor', () => {
    const world = generateWorld(intent);
    for (let index = 0; index < world.routeMask.length; index += 1) {
      if (world.routeMask[index]) expect(world.land[index]).toBe(1);
    }
    const harbor = intent.seeds.find((seed) => seed.kind === 'harbor');
    expect(harbor).toBeDefined();
    if (!harbor) return;
    const waterInFront = cellIndex(harbor.x, harbor.z + 1, GRID_SIZE);
    expect(world.land[waterInFront]).toBe(0);
    expect(harborHasOceanAccess(world, harbor.x, harbor.z, harbor.rotation)).toBe(true);
    for (let index = 0; index < world.harborAccessMask.length; index += 1) {
      if (world.harborAccessMask[index]) expect(world.land[index]).toBe(0);
    }
  });

  it('freezes terrain and settlement roles outside the latest local patch', () => {
    const beforeIntent: WorldIntent = {
      worldSeed: 77123,
      seeds: [{ id: 1, kind: 'home', x: 23, z: 20, rotation: 3 }],
    };
    const afterIntent: WorldIntent = {
      worldSeed: beforeIntent.worldSeed,
      seeds: [...beforeIntent.seeds, { id: 2, kind: 'market', x: 18, z: 21, rotation: 1 }],
    };
    const before = generateWorld(beforeIntent);
    const after = generateWorld(afterIntent, before, beforeIntent);
    expect(hasNarrowTerrainPassage(after.terrainLevels, after.width, after.height)).toBe(false);
    let changedCells = 0;

    for (let index = 0; index < after.changedMask.length; index += 1) {
      if (after.changedMask[index]) {
        changedCells += 1;
        if (after.land[index]) {
          expect(after.collapseOrder[index]).toBeGreaterThanOrEqual(0);
          expect(after.trace[after.collapseOrder[index]].cell).toBe(index);
        }
        continue;
      }
      expect(after.land[index]).toBe(before.land[index]);
      expect(after.heights[index]).toBe(before.heights[index]);
      expect(after.terrain[index]).toBe(before.terrain[index]);
      expect(after.roles[index]).toBe(before.roles[index]);
      expect(after.routeMask[index]).toBe(before.routeMask[index]);
      if (after.land[index]) expect(after.collapseOrder[index]).toBe(-2);
    }
    expect(changedCells).toBeGreaterThan(0);
    expect(changedCells).toBeLessThan(180);
  });

  it('preserves revealed land when the latest placement is removed', () => {
    const beforeIntent: WorldIntent = {
      worldSeed: 44219,
      seeds: [
        { id: 1, kind: 'home', x: 22, z: 20, rotation: 3 },
        { id: 2, kind: 'harbor', x: 24, z: 22, rotation: 1 },
      ],
    };
    const afterIntent: WorldIntent = {
      worldSeed: beforeIntent.worldSeed,
      seeds: [...beforeIntent.seeds, { id: 3, kind: 'market', x: 18, z: 20, rotation: 1 }],
    };
    const before = generateWorld(beforeIntent);
    const after = generateWorld(afterIntent, before, beforeIntent);
    const restored = generateWorld(beforeIntent, after, afterIntent);

    expect(restored.land).toEqual(after.land);
    for (let index = 0; index < before.land.length; index += 1) {
      if (before.land[index]) expect(restored.land[index]).toBe(1);
    }
    expect(restored.terrainLevels).toEqual(after.terrainLevels);
    expect(restored.heights).toEqual(after.heights);
    expect(restored.terrain).toEqual(after.terrain);
    expect(restored.harborAccessMask).toEqual(before.harborAccessMask);
  });

  it('keeps a newly revealed latent cliff after its building is deleted', () => {
    let verified = false;
    for (let sample = 0; sample < 20 && !verified; sample += 1) {
      const emptyIntent: WorldIntent = { worldSeed: 54000 + sample, seeds: [] };
      const before = generateWorld(emptyIntent);
      for (let cliff = 0; cliff < before.land.length && !verified; cliff += 1) {
        if (before.land[cliff] || before.terrainLevels[cliff] === 0) continue;
        const cliffX = cliff % before.width;
        const cliffZ = Math.floor(cliff / before.width);
        for (let dz = -2; dz <= 2 && !verified; dz += 1) {
          for (let dx = -2; dx <= 2 && !verified; dx += 1) {
            const x = cliffX + dx;
            const z = cliffZ + dz;
            if (x < 2 || z < 2 || x >= before.width - 2 || z >= before.height - 2) continue;
            const placement = cellIndex(x, z, before.width);
            if (before.terrainLevels[placement] > 0) continue;
            const withHome: WorldIntent = {
              worldSeed: emptyIntent.worldSeed,
              seeds: [{ id: 1, kind: 'home', x, z, rotation: 0, floors: 1 }],
            };
            const revealed = generateWorld(withHome, before, emptyIntent);
            if (!revealed.land[cliff]) continue;
            const removed = generateWorld(emptyIntent, revealed, withHome);
            expect(removed.land[cliff]).toBe(1);
            expect(removed.terrainLevels[cliff]).toBe(before.terrainLevels[cliff]);
            verified = true;
          }
        }
      }
    }
    expect(verified).toBe(true);
  });

  it('treats floor changes as architecture-only edits', () => {
    const oneFloor: WorldIntent = {
      worldSeed: 6541,
      seeds: [{ id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 1 }],
    };
    const fourFloors: WorldIntent = {
      ...oneFloor,
      seeds: [{ ...oneFloor.seeds[0], floors: 4 }],
    };
    const before = generateWorld(oneFloor);
    const after = generateWorld(fourFloors, before, oneFloor);

    expect(after.land).toEqual(before.land);
    expect(after.terrainLevels).toEqual(before.terrainLevels);
    expect(after.heights).toEqual(before.heights);
    expect(after.terrain).toEqual(before.terrain);
    expect(after.roles).toEqual(before.roles);
    expect(after.routeMask).toEqual(before.routeMask);
    expect(after.harborAccessMask).toEqual(before.harborAccessMask);
  });

  it('opens a protected sea lane when later growth surrounds a harbor', () => {
    const crowdedHarbor: WorldIntent = {
      worldSeed: 8128,
      seeds: [
        { id: 1, kind: 'harbor', x: 23, z: 20, rotation: 1 },
        { id: 2, kind: 'market', x: 27, z: 18, rotation: 3 },
        { id: 3, kind: 'home', x: 28, z: 20, rotation: 3 },
        { id: 4, kind: 'home', x: 27, z: 23, rotation: 2 },
        { id: 5, kind: 'tower', x: 25, z: 24, rotation: 2 },
      ],
    };
    const world = generateWorld(crowdedHarbor);
    expect(harborHasOceanAccess(world, 23, 20, 1)).toBe(true);
    expect(world.harborAccessMask.some((value) => value === 1)).toBe(true);
  });

  it('gives each building type a distinct neighborhood signature', () => {
    const world = generateWorld(intent);
    const countNearby = (x: number, z: number, roles: CellRole[]): number => {
      let count = 0;
      for (let dz = -3; dz <= 3; dz += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          if (dx === 0 && dz === 0) continue;
          const cell = cellIndex(x + dx, z + dz, GRID_SIZE);
          if (roles.includes(world.roles[cell] as CellRole)) count += 1;
        }
      }
      return count;
    };

    expect(countNearby(24, 20, [CellRole.Garden])).toBeGreaterThan(0);
    expect(countNearby(18, 22, [CellRole.Plaza])).toBeGreaterThan(0);
    expect(countNearby(20, 26, [CellRole.Dock])).toBeGreaterThan(0);
    expect(countNearby(16, 18, [CellRole.Rock, CellRole.Trees])).toBeGreaterThan(1);
  });

  it('preserves core invariants across varied building mixes', () => {
    const kinds = ['home', 'market', 'harbor', 'tower'] as const;
    for (let sample = 0; sample < 12; sample += 1) {
      const occupied = new Set<string>();
      const seeds = Array.from({ length: sample + 3 }, (_, index) => {
        let x = 9 + ((index * 7 + sample * 3) % 23);
        let z = 9 + ((index * 11 + sample * 5) % 23);
        while (occupied.has(`${x},${z}`)) {
          x = 9 + ((x - 8) % 23);
          z = 9 + ((z - 7) % 23);
        }
        occupied.add(`${x},${z}`);
        return { id: index + 1, kind: kinds[(index + sample) % kinds.length], x, z, rotation: (index + sample) % 4 };
      });
      const world = generateWorld({ worldSeed: 9000 + sample, seeds });
      expect(hasNarrowTerrainPassage(world.terrainLevels, world.width, world.height)).toBe(false);

      for (let index = 0; index < world.land.length; index += 1) {
        if (world.routeMask[index]) expect(world.land[index]).toBe(1);
        if (world.routeMask[index]) expect(world.terrainLevels[index]).toBe(0);
        if (!world.land[index]) continue;
        const order = world.collapseOrder[index];
        expect(order).toBeGreaterThanOrEqual(0);
        expect(world.trace[order].cell).toBe(index);
        expect(world.trace[order].state).toBe(world.roles[index]);
      }
      for (const seed of seeds) {
        expect(world.terrainLevels[cellIndex(seed.x, seed.z, world.width)]).toBe(0);
        if (seed.kind === 'harbor') {
          expect(
            harborHasOceanAccess(world, seed.x, seed.z, seed.rotation),
            `sample ${sample}, harbor ${seed.id} at ${seed.x},${seed.z}`,
          ).toBe(true);
        }
      }
    }
  });
});
