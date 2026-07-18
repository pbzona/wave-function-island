import { describe, expect, it } from 'vitest';
import { compileArchitecture } from './architecture';
import { generateWorld } from './generator';
import { CellRole, cellIndex, type SemanticSeed, type WorldIntent } from './types';

const BUILDING_ROLES = new Set<CellRole>([CellRole.Home, CellRole.Shop, CellRole.Warehouse]);

describe('building ownership', () => {
  it('keeps every generated building role and architecture stack tied to a seed', () => {
    for (let sample = 0; sample < 24; sample += 1) {
      const seeds: SemanticSeed[] = [
        { id: 1, kind: 'home', x: 22, z: 20, rotation: 3 },
        { id: 2, kind: 'market', x: 18, z: 22, rotation: 0 },
        { id: 3, kind: 'harbor', x: 20, z: 25, rotation: 0 },
        { id: 4, kind: 'tower', x: 17, z: 18, rotation: 1 },
      ];
      const intent: WorldIntent = { worldSeed: 42000 + sample, seeds };
      const world = generateWorld(intent);
      const seedCells = new Set(seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));

      for (let cell = 0; cell < world.roles.length; cell += 1) {
        if (BUILDING_ROLES.has(world.roles[cell] as CellRole)) expect(seedCells.has(cell)).toBe(true);
      }
      expect(new Set(compileArchitecture(world, intent).stacks.map((stack) => stack.cell))).toEqual(seedCells);
    }
  });

  it('ignores stray building roles without matching intent', () => {
    const intent: WorldIntent = {
      worldSeed: 1298,
      seeds: [{ id: 1, kind: 'home', x: 20, z: 20, rotation: 0 }],
    };
    const world = generateWorld(intent);
    const stray = cellIndex(21, 20, world.width);
    world.land[stray] = 1;
    world.terrainLevels[stray] = 0;
    world.roles[stray] = CellRole.Shop;

    const plan = compileArchitecture(world, intent);
    expect(plan.stacks).toHaveLength(1);
    expect(plan.stacks[0].seedId).toBe(1);
  });
});
