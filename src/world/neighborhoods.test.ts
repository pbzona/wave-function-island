import { describe, expect, it } from 'vitest';
import { generateWorld } from './generator';
import { planNeighborhoods, type NeighborhoodInput } from './neighborhoods';
import { CellRole, TerrainType, cellIndex, type SemanticSeed, type WorldIntent, type WorldSnapshot } from './types';

function planFor(world: WorldSnapshot, intent: WorldIntent) {
  return planNeighborhoods({
    width: world.width,
    height: world.height,
    worldSeed: world.worldSeed,
    land: world.land,
    terrainLevels: world.terrainLevels,
    terrain: world.terrain,
    routeMask: world.routeMask,
    harborAccessMask: world.harborAccessMask,
    seeds: intent.seeds,
  });
}

function flatInput(seeds: SemanticSeed[], width = 17): NeighborhoodInput {
  const count = width * width;
  return {
    width,
    height: width,
    worldSeed: 391,
    land: new Uint8Array(count).fill(1),
    terrainLevels: new Uint8Array(count),
    terrain: new Uint8Array(count).fill(TerrainType.Grass),
    routeMask: new Uint8Array(count),
    harborAccessMask: new Uint8Array(count),
    seeds,
  };
}

describe('planNeighborhoods', () => {
  it('never plans or resolves an unseeded building', () => {
    const intent: WorldIntent = {
      worldSeed: 9382,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3 },
        { id: 2, kind: 'market', x: 18, z: 21, rotation: 1 },
        { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0 },
      ],
    };
    const world = generateWorld(intent);
    const plan = planFor(world, intent);
    const buildingRoles = [CellRole.Home, CellRole.Shop, CellRole.Warehouse];
    const seedCells = new Set(intent.seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));

    expect(plan.directives.some((directive) => buildingRoles.includes(directive.role))).toBe(false);
    for (let cell = 0; cell < world.roles.length; cell += 1) {
      if (!seedCells.has(cell)) expect(buildingRoles).not.toContain(world.roles[cell]);
    }
  });

  it('scales home gardens and market squares by cluster size', () => {
    const homeInput = flatInput(Array.from({ length: 4 }, (_, index) => ({
      id: index + 1,
      kind: 'home' as const,
      x: 6 + index,
      z: 8,
      rotation: 0,
    })));
    const marketInput = flatInput(Array.from({ length: 4 }, (_, index) => ({
      id: index + 1,
      kind: 'market' as const,
      x: 6 + index,
      z: 8,
      rotation: 0,
    })));

    expect(planNeighborhoods(homeInput).directives.filter((directive) => directive.purpose === 'garden')).toHaveLength(2);
    expect(planNeighborhoods(marketInput).directives.filter((directive) => directive.purpose === 'square')).toHaveLength(4);
  });

  it('shares docks along a harbor frontage and scales long quays slowly', () => {
    const harborInput = flatInput(Array.from({ length: 4 }, (_, index) => ({
      id: index + 1,
      kind: 'harbor' as const,
      x: 6 + index,
      z: 8,
      rotation: 0,
    })));
    for (let z = 9; z <= 11; z += 1) {
      for (let x = 5; x <= 10; x += 1) {
        const cell = cellIndex(x, z, harborInput.width);
        harborInput.land[cell] = 0;
        harborInput.terrain[cell] = TerrainType.Water;
        harborInput.harborAccessMask[cell] = 1;
      }
    }

    const plan = planNeighborhoods(harborInput);
    const docks = plan.directives.filter((directive) => directive.purpose === 'dock');
    expect(docks).toHaveLength(2);
    expect(new Set(docks.map((dock) => dock.clusterId))).toEqual(new Set([1]));
  });

  it('never interrupts a planned route with a non-plaza directive', () => {
    const intent: WorldIntent = {
      worldSeed: 19871,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3 },
        { id: 2, kind: 'tower', x: 17, z: 19, rotation: 1 },
      ],
    };
    const world = generateWorld(intent);
    const plan = planFor(world, intent);
    for (const directive of plan.directives) {
      if (world.routeMask[directive.cell]) expect(directive.role).toBe(CellRole.Plaza);
    }
  });

  it('is deterministic including cluster ownership and frontage', () => {
    const intent: WorldIntent = {
      worldSeed: 78231,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3 },
        { id: 2, kind: 'home', x: 24, z: 20, rotation: 3 },
        { id: 3, kind: 'market', x: 18, z: 22, rotation: 0 },
      ],
    };
    const world = generateWorld(intent);
    const first = planFor(world, intent);
    const second = planFor(world, intent);
    expect(first.directives).toEqual(second.directives);
    expect(first.ownerByCell).toEqual(second.ownerByCell);
  });
});
