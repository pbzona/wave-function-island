import { describe, expect, it } from 'vitest';
import { architectureHash, compileArchitecture, orientGableFootprint } from './architecture';
import { generateWorld } from './generator';
import { CellRole, cellIndex, type SemanticSeed, type WorldIntent } from './types';

function architectureFor(seeds: SemanticSeed[]) {
  const intent: WorldIntent = { worldSeed: 9917, seeds, suppressedInfill: [] };
  const world = generateWorld(intent);
  world.roles.fill(CellRole.Open);
  world.routeMask.fill(0);
  for (const seed of seeds) {
    world.roles[cellIndex(seed.x, seed.z, world.width)] = CellRole.Home;
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const cell = cellIndex(seed.x + dx, seed.z + dz, world.width);
        world.land[cell] = 1;
        world.terrainLevels[cell] = 0;
      }
    }
  }
  return compileArchitecture(world, intent);
}

describe('compileArchitecture', () => {
  it('keeps elongated gables inside their world-space footprint', () => {
    expect(orientGableFootprint(4, 1)).toEqual({ localWidth: 1, localDepth: 4, quarterTurns: 1 });
    expect(orientGableFootprint(1, 4)).toEqual({ localWidth: 1, localDepth: 4, quarterTurns: 0 });
    expect(orientGableFootprint(2, 2)).toEqual({ localWidth: 2, localDepth: 2, quarterTurns: 0 });
    expect(orientGableFootprint(0.94, 0.5)).toEqual({ localWidth: 0.5, localDepth: 0.94, quarterTurns: 1 });
  });
  it('combines adjacent stacks and removes their shared wall', () => {
    const plan = architectureFor([
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 0, floors: 1 },
    ]);
    expect(plan.components).toHaveLength(1);
    expect(plan.walls).toHaveLength(6);
    expect(plan.roofs).toHaveLength(1);
    expect(plan.roofs[0].width * plan.roofs[0].depth).toBe(2);
  });

  it('exposes only the upper wall beside a shorter stack', () => {
    const plan = architectureFor([
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 2 },
      { id: 2, kind: 'market', x: 21, z: 20, rotation: 0, floors: 1 },
    ]);
    expect(plan.components).toHaveLength(1);
    expect(plan.walls).toHaveLength(10);
    expect(plan.roofs).toHaveLength(2);
  });

  it('covers every stack top exactly once for irregular footprints', () => {
    const plan = architectureFor([
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 2 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 0, floors: 2 },
      { id: 3, kind: 'market', x: 20, z: 21, rotation: 0, floors: 2 },
      { id: 4, kind: 'tower', x: 22, z: 20, rotation: 0, floors: 3 },
    ]);
    const covered = plan.roofs.flatMap((roof) => roof.cells);
    expect(new Set(covered).size).toBe(plan.stacks.length);
    expect(covered).toHaveLength(plan.stacks.length);
    expect(architectureHash(plan)).toBe(architectureHash(architectureFor([
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 2 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 0, floors: 2 },
      { id: 3, kind: 'market', x: 20, z: 21, rotation: 0, floors: 2 },
      { id: 4, kind: 'tower', x: 22, z: 20, rotation: 0, floors: 3 },
    ])));
  });

  it('adds a bridge over a path between tall buildings', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 2 },
      { id: 2, kind: 'market', x: 21, z: 20, rotation: 3, floors: 2 },
    ];
    const intent: WorldIntent = { worldSeed: 4562, seeds, suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.terrainLevels[middle] = 0;
    world.roles[middle] = CellRole.Path;
    const plan = compileArchitecture(world, intent);
    expect(plan.motifs.some((motif) => motif.type === 'bridge' && motif.cell === middle)).toBe(true);
  });

  it('adds a walk-through arch across a lane between low buildings', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 4562, seeds, suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.terrainLevels[middle] = 0;
    world.roles[middle] = CellRole.Path;
    const plan = compileArchitecture(world, intent);
    expect(plan.motifs.some((motif) => motif.type === 'arch' && motif.cell === middle)).toBe(true);
  });

  it('emits only one span per path cell and keeps plazas clear', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
      { id: 3, kind: 'home', x: 20, z: 19, rotation: 0, floors: 1 },
      { id: 4, kind: 'home', x: 20, z: 21, rotation: 2, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 1562, seeds, suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.roles[middle] = CellRole.Path;
    const pathPlan = compileArchitecture(world, intent);
    expect(pathPlan.motifs.filter((motif) => (motif.type === 'arch' || motif.type === 'bridge') && motif.cell === middle)).toHaveLength(1);
    world.roles[middle] = CellRole.Plaza;
    expect(compileArchitecture(world, intent).motifs.some((motif) => motif.type === 'arch' && motif.cell === middle)).toBe(false);
  });

  it('plants an empty cell enclosed on three sides', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
      { id: 3, kind: 'market', x: 20, z: 19, rotation: 0, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 8821, seeds, suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const center = cellIndex(20, 20, world.width);
    world.terrainLevels[center] = 0;
    const plan = compileArchitecture(world, intent);
    expect(plan.motifs.some((motif) => motif.type === 'courtyard' && motif.cell === center)).toBe(true);
  });

  it('reserves the legacy roof flag for tower landmarks', () => {
    const plan = architectureFor([
      { id: 1, kind: 'market', x: 19, z: 20, rotation: 0, floors: 1, landmark: true },
      { id: 2, kind: 'market', x: 20, z: 20, rotation: 0, floors: 1, landmark: true },
      { id: 3, kind: 'market', x: 21, z: 20, rotation: 0, floors: 1, landmark: true },
    ]);
    expect(plan.motifs.filter((motif) => motif.type === 'flag')).toHaveLength(0);
    expect(architectureFor([
      { id: 1, kind: 'tower', x: 20, z: 20, rotation: 0, floors: 2, landmark: true },
    ]).motifs.filter((motif) => motif.type === 'flag')).toHaveLength(1);
  });

  it('does not treat generated infill as a landmark', () => {
    const intent: WorldIntent = { worldSeed: 1298, seeds: [], suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const cell = cellIndex(20, 20, world.width);
    world.roles[cell] = CellRole.Shop;
    world.terrainLevels[cell] = 0;
    const plan = compileArchitecture(world, intent);
    expect(plan.stacks.find((stack) => stack.cell === cell)?.landmark).toBe(false);
    expect(plan.motifs.filter((motif) => motif.type === 'flag')).toHaveLength(0);
  });

  it('keeps a landmark market under its own civic roof', () => {
    const plan = architectureFor([
      { id: 1, kind: 'market', x: 20, z: 20, rotation: 0, floors: 1, landmark: true },
      { id: 2, kind: 'market', x: 21, z: 20, rotation: 0, floors: 1, landmark: false },
    ]);
    const marketCell = cellIndex(20, 20, 41);
    const marketRoof = plan.roofs.find((roof) => roof.cells.includes(marketCell));
    expect(marketRoof?.kind).toBe('market');
    expect(marketRoof?.cells).toEqual([marketCell]);
  });

  it('faces an accessible path and suppresses facade details against a cliff', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 3, landmark: true },
    ];
    const intent: WorldIntent = { worldSeed: 5591, seeds, suppressedInfill: [] };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const center = cellIndex(20, 20, world.width);
    const south = cellIndex(20, 21, world.width);
    const east = cellIndex(21, 20, world.width);
    for (const cell of [center, south, east, cellIndex(20, 19, world.width), cellIndex(19, 20, world.width)]) {
      world.land[cell] = 1;
      world.terrainLevels[cell] = 0;
    }
    world.terrainLevels[south] = 1;
    world.roles[east] = CellRole.Path;
    world.routeMask[east] = 1;
    const plan = compileArchitecture(world, intent);
    const stack = plan.stacks.find((item) => item.cell === center);
    expect(stack).toBeDefined();
    if (!stack) return;
    expect(stack.cliffMask).toBe(1);
    expect(stack.frontDirection).toBe(1);
    expect(plan.walls
      .filter((wall) => wall.stack === plan.stacks.indexOf(stack) && wall.direction === 0)
      .map((wall) => wall.floor)).toEqual([2]);
    expect(plan.motifs).toContainEqual({ type: 'retaining', stack: plan.stacks.indexOf(stack), direction: 0 });
  });
});
