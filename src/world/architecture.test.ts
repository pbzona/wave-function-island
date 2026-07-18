import { describe, expect, it } from 'vitest';
import { architectureHash, compileArchitecture, orientGableFootprint } from './architecture';
import { generateWorld } from './generator';
import { CellRole, cellIndex, type SemanticSeed, type WorldIntent } from './types';

function architectureFor(seeds: SemanticSeed[]) {
  const intent: WorldIntent = { worldSeed: 9917, seeds };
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

  it('adds upper bridges sparsely between tall buildings', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 2 },
      { id: 2, kind: 'market', x: 21, z: 20, rotation: 3, floors: 2 },
    ];
    const intent: WorldIntent = { worldSeed: 4562, seeds };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.terrainLevels[middle] = 0;
    world.roles[middle] = CellRole.Path;
    let bridgeCount = 0;
    for (let sample = 0; sample < 64; sample += 1) {
      world.worldSeed = sample;
      if (compileArchitecture(world, intent).motifs.some((motif) => motif.type === 'bridge' && motif.cell === middle)) {
        bridgeCount += 1;
      }
    }
    expect(bridgeCount).toBeGreaterThan(8);
    expect(bridgeCount).toBeLessThan(32);
  });

  it('does not connect single-story buildings across a lane', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 4562, seeds };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.terrainLevels[middle] = 0;
    world.roles[middle] = CellRole.Path;
    const plan = compileArchitecture(world, intent);
    expect(plan.motifs.some((motif) => motif.type === 'bridge' && motif.cell === middle)).toBe(false);
  });

  it('emits at most one upper bridge per path cell', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 2 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 2 },
      { id: 3, kind: 'home', x: 20, z: 19, rotation: 0, floors: 2 },
      { id: 4, kind: 'home', x: 20, z: 21, rotation: 2, floors: 2 },
    ];
    const intent: WorldIntent = { worldSeed: 1562, seeds };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const middle = cellIndex(20, 20, world.width);
    world.roles[middle] = CellRole.Path;
    const pathPlan = compileArchitecture(world, intent);
    expect(pathPlan.motifs.filter((motif) => motif.type === 'bridge' && motif.cell === middle).length).toBeLessThanOrEqual(1);
  });

  it('plants an empty cell enclosed on three sides', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
      { id: 3, kind: 'market', x: 20, z: 19, rotation: 0, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 8821, seeds };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    const center = cellIndex(20, 20, world.width);
    world.terrainLevels[center] = 0;
    const plan = compileArchitecture(world, intent);
    expect(plan.motifs.some((motif) => motif.type === 'courtyard' && motif.cell === center)).toBe(true);
  });

  it('emits one flag for each tower cluster', () => {
    const plan = architectureFor([
      { id: 1, kind: 'market', x: 19, z: 20, rotation: 0, floors: 1 },
      { id: 2, kind: 'market', x: 20, z: 20, rotation: 0, floors: 1 },
      { id: 3, kind: 'market', x: 21, z: 20, rotation: 0, floors: 1 },
    ]);
    expect(plan.motifs.filter((motif) => motif.type === 'flag')).toHaveLength(0);
    expect(architectureFor([
      { id: 1, kind: 'tower', x: 20, z: 20, rotation: 0, floors: 2 },
      { id: 2, kind: 'tower', x: 21, z: 20, rotation: 0, floors: 2 },
    ]).motifs.filter((motif) => motif.type === 'flag')).toHaveLength(1);
  });

  it('keeps the focal market under its own civic roof', () => {
    const plan = architectureFor([
      { id: 1, kind: 'market', x: 20, z: 20, rotation: 0, floors: 1 },
      { id: 2, kind: 'market', x: 21, z: 20, rotation: 0, floors: 1 },
      { id: 3, kind: 'market', x: 22, z: 20, rotation: 0, floors: 1 },
    ]);
    const marketCell = cellIndex(21, 20, 41);
    expect(plan.stacks.find((stack) => stack.cell === marketCell)?.isClusterFocal).toBe(true);
    const marketRoof = plan.roofs.find((roof) => roof.cells.includes(marketCell));
    expect(marketRoof?.kind).toBe('market');
    expect(marketRoof?.cells).toEqual([marketCell]);
  });

  it('faces an accessible path and suppresses facade details against a cliff', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 3 },
    ];
    const intent: WorldIntent = { worldSeed: 5591, seeds };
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

  it('does not shrink a whole roof for diagonal-only cliff contact', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 1 },
      { id: 2, kind: 'home', x: 20, z: 21, rotation: 0, floors: 1 },
    ];
    const intent: WorldIntent = { worldSeed: 7761, seeds };
    const world = generateWorld(intent);
    world.roles.fill(CellRole.Open);
    for (const [x, z] of [[20, 20], [20, 21], [21, 19], [21, 22]] as const) {
      const cell = cellIndex(x, z, world.width);
      world.land[cell] = 1;
      world.terrainLevels[cell] = z === 20 || z === 21 ? 0 : 1;
    }

    const plan = compileArchitecture(world, intent);
    expect(plan.stacks.every((stack) => stack.terrainInsetMask === 0)).toBe(true);
    expect(plan.roofs).toHaveLength(1);
    expect(plan.roofs[0].terrainInsetMask).toBe(0);
  });
});
