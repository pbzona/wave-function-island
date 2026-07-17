import { describe, expect, it } from 'vitest';
import { generateWorld } from '../world/generator';
import type { WorldIntent } from '../world/types';
import { compileVisualPlan, visualPlanHash } from './visual-plan';

const intent: WorldIntent = {
  worldSeed: 77219,
  seeds: [
    { id: 1, kind: 'home', x: 23, z: 20, rotation: 3, landmark: true },
    { id: 2, kind: 'market', x: 18, z: 22, rotation: 0, landmark: true },
    { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0, landmark: true },
    { id: 4, kind: 'tower', x: 16, z: 18, rotation: 2, landmark: true },
  ],
  suppressedInfill: [],
};

describe('compileVisualPlan', () => {
  it('is deterministic across independent compilations', () => {
    const world = generateWorld(intent);
    expect(visualPlanHash(compileVisualPlan(world, intent))).toBe(visualPlanHash(compileVisualPlan(world, intent)));
  });

  it('emits only finite transforms and keeps module counts bounded', () => {
    const plan = compileVisualPlan(generateWorld(intent), intent);
    const buckets = [plan.paths, ...Object.values(plan.modules)];
    let itemCount = 0;
    for (const bucket of buckets) {
      itemCount += bucket.length;
      for (const item of bucket) {
        expect([item.x, item.y, item.z, item.sx, item.sy, item.sz, item.rx ?? 0, item.ry ?? 0, item.rz ?? 0]
          .every(Number.isFinite)).toBe(true);
        expect(item.sx).toBeGreaterThan(0);
        expect(item.sy).toBeGreaterThan(0);
        expect(item.sz).toBeGreaterThan(0);
      }
    }
    expect(itemCount).toBeGreaterThan(plan.architecture.stacks.length * 3);
    expect(itemCount).toBeLessThan(1200);
  });
});
