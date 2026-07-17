import { describe, expect, it } from 'vitest';
import { generateWorld } from './generator';
import { CellRole, cellIndex, type SemanticSeed, type WorldIntent, type WorldSnapshot } from './types';

const BUILDING_ROLES = new Set<CellRole>([CellRole.Home, CellRole.Shop, CellRole.Warehouse]);

function countInfill(world: WorldSnapshot, seeds: readonly SemanticSeed[]): number {
  const seedCells = new Set(seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));
  let count = 0;
  for (let index = 0; index < world.roles.length; index += 1) {
    if (!seedCells.has(index) && BUILDING_ROLES.has(world.roles[index] as CellRole)) count += 1;
  }
  return count;
}

describe('infill density', () => {
  it('averages no more than one generated building per landmark', () => {
    const infillPerLandmark: number[] = [];
    for (let sample = 0; sample < 32; sample += 1) {
      const empty: WorldIntent = { worldSeed: 42000 + sample, seeds: [], suppressedInfill: [] };
      const before = generateWorld(empty);
      const placements: SemanticSeed[] = [
        { id: 1, kind: 'home', x: 22, z: 20, rotation: 3, floors: 1, landmark: true },
        { id: 2, kind: 'market', x: 18, z: 22, rotation: 0, floors: 1, landmark: true },
        { id: 3, kind: 'harbor', x: 20, z: 25, rotation: 0, floors: 1, landmark: true },
      ];
      let previousIntent = empty;
      let previousWorld = before;
      for (let index = 0; index < placements.length; index += 1) {
        const intent: WorldIntent = { ...empty, seeds: placements.slice(0, index + 1) };
        const world = generateWorld(intent, previousWorld, previousIntent);
        previousIntent = intent;
        previousWorld = world;
      }
      infillPerLandmark.push(countInfill(previousWorld, placements) / placements.length);
    }

    const average = infillPerLandmark.reduce((total, value) => total + value, 0) / infillPerLandmark.length;
    expect(average).toBeGreaterThanOrEqual(0.5);
    expect(average).toBeLessThanOrEqual(1);
  });
});
