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
    const buckets = [plan.paths, plan.picks, ...Object.values(plan.modules)];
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

  it('turns a landmark market into a civic hall and bounded market square', () => {
    const marketIntent: WorldIntent = {
      worldSeed: 4451,
      seeds: [{ id: 1, kind: 'market', x: 20, z: 20, rotation: 0, landmark: true }],
      suppressedInfill: [],
    };
    const plan = compileVisualPlan(generateWorld(marketIntent), marketIntent);
    const featureTypes = plan.features.map((feature) => feature.type);
    expect(featureTypes).toContain('market-hall');
    expect(featureTypes).toContain('market-arcade');
    expect(featureTypes).toContain('market-sign');
    expect(featureTypes).toContain('market-lantern');
    expect(featureTypes.filter((type) => type === 'market-stall')).toHaveLength(1);
    expect(featureTypes.filter((type) => type === 'market-produce').length).toBeLessThanOrEqual(1);
    expect(plan.modules.bodies.some((item) => item.tag === 'market-hall-body')).toBe(true);
    expect(plan.modules.hipRoofs.some((item) => item.tag === 'market-hall-roof')).toBe(true);
    expect(plan.modules.awnings.filter((item) => item.tag === 'market-hall-cloth')).toHaveLength(5);
    expect(plan.modules.awnings.filter((item) => item.tag === 'market-stall-cloth')).toHaveLength(5);
    expect(plan.paths.some((item) => item.tag === 'market-paver')).toBe(true);
    const hallPick = plan.picks.find((pick) => pick.tag === 'market-hall-pick');
    expect(hallPick?.sy).toBeGreaterThan(1.8);
    const marketCell = 20 * 41 + 20;
    expect(plan.picks
      .filter((pick) => pick.tag === 'market-feature-pick')
      .every((pick) => pick.targetCell === marketCell)).toBe(true);
  });

  it('keeps market-heavy islands within per-landmark prop budgets', () => {
    const seeds = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      kind: 'market' as const,
      x: 11 + (index % 4) * 6,
      z: 12 + Math.floor(index / 4) * 7,
      rotation: index % 4,
      landmark: true,
    }));
    const marketIntent: WorldIntent = { worldSeed: 90317, seeds, suppressedInfill: [] };
    const plan = compileVisualPlan(generateWorld(marketIntent), marketIntent);
    for (const seed of seeds) {
      expect(plan.features.filter((feature) => feature.ownerSeedId === seed.id && feature.type === 'market-stall').length).toBeLessThanOrEqual(1);
      expect(plan.features.filter((feature) => feature.ownerSeedId === seed.id && feature.type === 'market-produce').length).toBeLessThanOrEqual(1);
    }
    const itemCount = plan.paths.length + plan.picks.length
      + Object.values(plan.modules).reduce((total, bucket) => total + bucket.length, 0);
    expect(itemCount).toBeLessThan(4000);
  });
});
