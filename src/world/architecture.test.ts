import { describe, expect, it } from 'vitest';
import { architectureHash, compileArchitecture } from './architecture';
import { generateWorld } from './generator';
import { CellRole, cellIndex, type SemanticSeed, type WorldIntent } from './types';

function architectureFor(seeds: SemanticSeed[]) {
  const intent: WorldIntent = { worldSeed: 9917, seeds, suppressedInfill: [] };
  const world = generateWorld(intent);
  world.roles.fill(CellRole.Open);
  for (const seed of seeds) world.roles[cellIndex(seed.x, seed.z, world.width)] = CellRole.Home;
  return compileArchitecture(world, intent);
}

describe('compileArchitecture', () => {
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
    expect(architectureHash(plan)).toBe(architectureHash(plan));
  });
});
