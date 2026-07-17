import { describe, expect, it } from 'vitest';
import { generateWorld } from './generator';
import { planNeighborhoods } from './neighborhoods';
import { CellRole, cellIndex, type WorldIntent, type WorldSnapshot } from './types';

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
    suppressedInfill: intent.suppressedInfill,
  });
}

describe('planNeighborhoods', () => {
  it('does not plan buildings without landmarks', () => {
    const intent: WorldIntent = { worldSeed: 8213, seeds: [], suppressedInfill: [] };
    const world = generateWorld(intent);
    expect(planFor(world, intent).directives.filter((directive) => [
      CellRole.Home,
      CellRole.Shop,
      CellRole.Warehouse,
    ].includes(directive.role))).toHaveLength(0);
    expect([...world.roles].some((role) => [CellRole.Home, CellRole.Shop, CellRole.Warehouse].includes(role))).toBe(false);
  });

  it('gives a market a square and one route-facing shop', () => {
    const intent: WorldIntent = {
      worldSeed: 4451,
      seeds: [{ id: 1, kind: 'market', x: 20, z: 20, rotation: 0, landmark: true }],
      suppressedInfill: [],
    };
    const world = generateWorld(intent);
    const plan = planFor(world, intent);
    const square = plan.directives.filter((directive) => directive.ownerSeedId === 1 && directive.purpose === 'square');
    const shops = plan.directives.filter((directive) => directive.ownerSeedId === 1 && directive.role === CellRole.Shop);
    expect(square.length).toBeGreaterThan(0);
    expect(square.length).toBeLessThanOrEqual(2);
    expect(shops).toHaveLength(1);
    expect(world.roles[shops[0].cell]).toBe(CellRole.Shop);
    expect(square.map((directive) => [directive.cell, world.roles[directive.cell]])).toEqual(
      square.map((directive) => [directive.cell, CellRole.Plaza]),
    );
    expect(plan.frontageByCell[shops[0].cell]).toBeGreaterThanOrEqual(0);
    const direction = [
      { x: 0, z: 1 },
      { x: 1, z: 0 },
      { x: 0, z: -1 },
      { x: -1, z: 0 },
    ][plan.frontageByCell[shops[0].cell]];
    const shopX = shops[0].cell % world.width;
    const shopZ = Math.floor(shops[0].cell / world.width);
    const frontRole = world.roles[cellIndex(shopX + direction.x, shopZ + direction.z, world.width)];
    expect([CellRole.Path, CellRole.Plaza]).toContain(frontRole);
  });

  it('never interrupts a planned route with a non-plaza directive', () => {
    const intent: WorldIntent = {
      worldSeed: 19871,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3, landmark: true },
        { id: 2, kind: 'tower', x: 17, z: 19, rotation: 1, landmark: true },
      ],
    };
    const world = generateWorld(intent);
    const plan = planFor(world, intent);
    for (const directive of plan.directives) {
      if (!world.routeMask[directive.cell]) continue;
      expect(directive.role).toBe(CellRole.Plaza);
    }
    for (let cell = 0; cell < world.routeMask.length; cell += 1) {
      if (!world.routeMask[cell]) continue;
      const isSeed = intent.seeds.some((seed) => cellIndex(seed.x, seed.z, world.width) === cell);
      if (!isSeed) expect([CellRole.Path, CellRole.Plaza]).toContain(world.roles[cell]);
    }
  });

  it('only places generated buildings in planned landmark slots', () => {
    const intent: WorldIntent = {
      worldSeed: 9382,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3, landmark: true },
        { id: 2, kind: 'market', x: 18, z: 21, rotation: 1, landmark: true },
        { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0, landmark: true },
      ],
      suppressedInfill: [],
    };
    const world = generateWorld(intent);
    const plan = planFor(world, intent);
    const seedCells = new Set(intent.seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));
    for (let cell = 0; cell < world.roles.length; cell += 1) {
      if (seedCells.has(cell) || ![CellRole.Home, CellRole.Shop, CellRole.Warehouse].includes(world.roles[cell] as CellRole)) continue;
      expect(plan.directiveByCell.get(cell)?.role).toBe(world.roles[cell]);
    }
    for (const seed of intent.seeds) {
      const buildings = plan.directives.filter((directive) => directive.ownerSeedId === seed.id
        && [CellRole.Home, CellRole.Shop, CellRole.Warehouse].includes(directive.role));
      expect(buildings.length).toBeLessThanOrEqual(1);
    }
  });

  it('is deterministic including district ownership and frontage', () => {
    const intent: WorldIntent = {
      worldSeed: 78231,
      seeds: [
        { id: 1, kind: 'home', x: 23, z: 20, rotation: 3, landmark: true },
        { id: 2, kind: 'market', x: 18, z: 22, rotation: 0, landmark: true },
      ],
    };
    const world = generateWorld(intent);
    const first = planFor(world, intent);
    const second = planFor(world, intent);
    expect(first.directives).toEqual(second.directives);
    expect(first.ownerByCell).toEqual(second.ownerByCell);
    expect(first.districtKindByCell).toEqual(second.districtKindByCell);
    expect(first.frontageByCell).toEqual(second.frontageByCell);
  });

  it('can plan a home directly beside raised terrain', () => {
    const width = 7;
    const count = width * width;
    const land = new Uint8Array(count).fill(1);
    const terrainLevels = new Uint8Array(count);
    const terrain = new Uint8Array(count).fill(2);
    const routeMask = new Uint8Array(count);
    const harborAccessMask = new Uint8Array(count);
    routeMask[cellIndex(3, 4, width)] = 1;
    for (const [x, z] of [[1, 4], [5, 4], [2, 5], [4, 5]] as const) {
      terrainLevels[cellIndex(x, z, width)] = 1;
    }
    const plan = planNeighborhoods({
      width,
      height: width,
      worldSeed: 391,
      land,
      terrainLevels,
      terrain,
      routeMask,
      harborAccessMask,
      seeds: [{ id: 1, kind: 'home', x: 3, z: 3, rotation: 0, landmark: true }],
    });
    const home = plan.directives.find((directive) => directive.role === CellRole.Home);
    expect(home).toBeDefined();
    if (!home) return;
    const x = home.cell % width;
    const z = Math.floor(home.cell / width);
    const touchesCliff = [
      { x: 0, z: 1 },
      { x: 1, z: 0 },
      { x: 0, z: -1 },
      { x: -1, z: 0 },
    ].some((direction) => terrainLevels[cellIndex(x + direction.x, z + direction.z, width)] > 0);
    expect(touchesCliff).toBe(true);
  });
});
