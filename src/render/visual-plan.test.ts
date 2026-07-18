import { describe, expect, it } from 'vitest';
import { BUILDING_FLOOR_HEIGHT } from '../world/architecture';
import { generateWorld } from '../world/generator';
import { CELL_SIZE, CellRole, cellIndex, type SemanticSeed, type WorldIntent } from '../world/types';
import { compileVisualPlan, visualPlanHash } from './visual-plan';

const intent: WorldIntent = {
  worldSeed: 77219,
  seeds: [
    { id: 1, kind: 'home', x: 23, z: 20, rotation: 3 },
    { id: 2, kind: 'market', x: 18, z: 22, rotation: 0 },
    { id: 3, kind: 'harbor', x: 20, z: 26, rotation: 0 },
    { id: 4, kind: 'tower', x: 16, z: 18, rotation: 2 },
  ],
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

  it('turns a standalone market into a civic hall and bounded market square', () => {
    const marketIntent: WorldIntent = {
      worldSeed: 4451,
      seeds: [{ id: 1, kind: 'market', x: 20, z: 20, rotation: 0 }],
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

  it('keeps market-heavy islands within per-cluster prop budgets', () => {
    const seeds = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      kind: 'market' as const,
      x: 11 + (index % 4) * 6,
      z: 12 + Math.floor(index / 4) * 7,
      rotation: index % 4,
    }));
    const marketIntent: WorldIntent = { worldSeed: 90317, seeds };
    const plan = compileVisualPlan(generateWorld(marketIntent), marketIntent);
    for (const seed of seeds) {
      expect(plan.features.filter((feature) => feature.ownerSeedId === seed.id && feature.type === 'market-stall').length).toBeLessThanOrEqual(1);
      expect(plan.features.filter((feature) => feature.ownerSeedId === seed.id && feature.type === 'market-produce').length).toBeLessThanOrEqual(1);
    }
    const itemCount = plan.paths.length + plan.picks.length
      + Object.values(plan.modules).reduce((total, bucket) => total + bucket.length, 0);
    expect(itemCount).toBeLessThan(4000);
  });

  it('adds contextual storybook details across building types', () => {
    const tags = new Set<string>();
    let checkedDormerClearance = false;
    for (let sample = 0; sample < 16; sample += 1) {
      const detailIntent: WorldIntent = {
        worldSeed: 71000 + sample,
        seeds: [
          { id: 1, kind: 'home', x: 23, z: 20, rotation: 3, floors: 2 },
          { id: 2, kind: 'harbor', x: 20, z: 26, rotation: 0, floors: 1 },
          { id: 3, kind: 'tower', x: 16, z: 18, rotation: 2, floors: 2 },
        ],
      };
      const world = generateWorld(detailIntent);
      const plan = compileVisualPlan(world, detailIntent);
      for (const item of Object.values(plan.modules).flat()) if (item.tag) tags.add(item.tag);
      expect(plan.modules.cloth.every((item) => item.motionPhase !== undefined)).toBe(true);
      expect(plan.modules.smoke.every((item) => item.motionKind === 'smoke' && item.motionPhase !== undefined)).toBe(true);
      expect(plan.picks.some((pick) => pick.tag === 'harbor-feature-pick')).toBe(true);
      const towerBody = plan.modules.towerBodies.find((item) => item.tag === 'building-body');
      const towerGallery = plan.modules.awnings.find((item) => item.tag === 'tower-gallery');
      const towerGalleryPick = plan.picks.find((pick) => pick.tag === 'tower-gallery-pick');
      if (towerBody && towerGallery && towerGalleryPick) {
        expect(towerGallery.sx).toBeGreaterThan(towerBody.sx);
        expect(towerGalleryPick.sx).toBeGreaterThanOrEqual(towerGallery.sx);
      }
      expect(plan.picks.filter((pick) => pick.tag === 'home-stoop-pick')).toHaveLength(
        plan.modules.awnings.filter((item) => item.tag === 'home-stoop').length,
      );
      expect(plan.picks.filter((pick) => pick.tag === 'harbor-loading-pick')).toHaveLength(
        plan.modules.wood.filter((item) => item.tag === 'harbor-loading-platform').length,
      );
      const dormer = plan.modules.bodies.find((item) => item.tag === 'home-dormer');
      const chimney = plan.modules.bodies.find((item) => item.tag === 'home-chimney' && item.ownerCell === dormer?.ownerCell);
      if (dormer && chimney && dormer.ownerCell !== undefined) {
        const homeX = (dormer.ownerCell % world.width - 20) * CELL_SIZE;
        const homeZ = (Math.floor(dormer.ownerCell / world.width) - 20) * CELL_SIZE;
        const dot = (dormer.x - homeX) * (chimney.x - homeX) + (dormer.z - homeZ) * (chimney.z - homeZ);
        expect(dot).toBeLessThan(0);
        checkedDormerClearance = true;
      }
    }
    for (const tag of [
      'home-stoop',
      'home-shutter',
      'flower-box',
      'home-dormer',
      'laundry-cloth',
      'chimney-smoke',
      'harbor-loading-platform',
      'harbor-hoist-mast',
      'tower-gallery',
      'tower-pennant',
    ]) expect(tags.has(tag), tag).toBe(true);
    expect(checkedDormerClearance).toBe(true);
  });

  it('uses one shape-centered civic hall for an adjacent market cluster', () => {
    const marketIntent: WorldIntent = {
      worldSeed: 4451,
      seeds: [
        { id: 1, kind: 'market', x: 19, z: 20, rotation: 0 },
        { id: 2, kind: 'market', x: 20, z: 20, rotation: 0 },
        { id: 3, kind: 'market', x: 21, z: 20, rotation: 0 },
      ],
    };
    const plan = compileVisualPlan(generateWorld(marketIntent), marketIntent);
    expect(plan.features.filter((feature) => feature.type === 'market-hall')).toHaveLength(1);
    expect(plan.features.filter((feature) => feature.type === 'market-lantern')).toHaveLength(1);
    expect(plan.features.find((feature) => feature.type === 'market-hall')?.ownerSeedId).toBe(2);
    expect(plan.architecture.stacks.filter((stack) => stack.isClusterFocal).map((stack) => stack.seedId)).toEqual([2]);
  });

  it('shares a pier and home roof focal across compatible clusters', () => {
    const clusteredIntent: WorldIntent = {
      worldSeed: 77219,
      seeds: [
        { id: 1, kind: 'harbor', x: 20, z: 26, rotation: 0 },
        { id: 2, kind: 'harbor', x: 21, z: 26, rotation: 0 },
        { id: 3, kind: 'home', x: 20, z: 20, rotation: 0, floors: 2 },
        { id: 4, kind: 'home', x: 21, z: 20, rotation: 0, floors: 2 },
      ],
    };
    const plan = compileVisualPlan(generateWorld(clusteredIntent), clusteredIntent);
    expect(plan.features.filter((feature) => feature.type === 'harbor-pier')).toHaveLength(1);
    expect(plan.modules.trunks.filter((item) => item.tag === 'harbor-hoist-mast')).toHaveLength(1);
    expect(plan.modules.bodies.filter((item) => item.tag === 'home-chimney')).toHaveLength(1);
  });

  it('integrates upper bridge bodies and roofs into both supporting buildings', () => {
    const bridgeIntent: WorldIntent = {
      worldSeed: 4562,
      seeds: [
        { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 2 },
        { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 2 },
      ],
    };
    const world = generateWorld(bridgeIntent);
    const middle = cellIndex(20, 20, world.width);
    world.land[middle] = 1;
    world.terrainLevels[middle] = 0;
    world.roles[middle] = CellRole.Path;
    let bridgePlan: ReturnType<typeof compileVisualPlan> | undefined;
    for (let sample = 0; sample < 64 && !bridgePlan; sample += 1) {
      world.worldSeed = sample;
      const candidate = compileVisualPlan(world, bridgeIntent);
      if (candidate.modules.bodies.some((item) => item.tag === 'upper-bridge-body')) bridgePlan = candidate;
    }

    expect(bridgePlan).toBeDefined();
    const body = bridgePlan?.modules.bodies.find((item) => item.tag === 'upper-bridge-body');
    const roof = bridgePlan?.modules.gableRoofs.find((item) => item.tag === 'upper-bridge-roof');
    expect(body).toBeDefined();
    expect(roof).toBeDefined();
    if (!body || !roof) return;
    expect(body.sy).toBeCloseTo(BUILDING_FLOOR_HEIGHT * 0.96);
    expect(Math.max(body.sx, body.sz)).toBeGreaterThan(CELL_SIZE * 1.3);
    expect(Math.max(roof.sx, roof.sz)).toBeGreaterThan(Math.max(body.sx, body.sz));
    expect(roof.y - roof.sy * 0.5 - (body.y + body.sy * 0.5)).toBeLessThan(0.02);
  });

  it('keeps a cliff-adjacent roof over the inset building body', () => {
    const cliffIntent: WorldIntent = {
      worldSeed: 5591,
      seeds: [{ id: 1, kind: 'home', x: 20, z: 20, rotation: 0, floors: 2 }],
    };
    const world = generateWorld(cliffIntent);
    const center = cellIndex(20, 20, world.width);
    const east = cellIndex(21, 20, world.width);
    world.land[center] = 1;
    world.land[east] = 1;
    world.terrainLevels[center] = 0;
    world.terrainLevels[east] = 1;
    const plan = compileVisualPlan(world, cliffIntent);
    const body = plan.modules.bodies.find((item) => item.tag === 'building-body');
    const roof = plan.modules.gableRoofs.find((item) => item.tag === 'gable-roof');
    expect(body).toBeDefined();
    expect(roof).toBeDefined();
    if (!body || !roof) return;
    expect(roof.sx).toBeGreaterThan(body.sx);
  });

  it('furnishes courtyards without stacking ambient greenery', () => {
    const seeds: SemanticSeed[] = [
      { id: 1, kind: 'home', x: 19, z: 20, rotation: 1, floors: 1 },
      { id: 2, kind: 'home', x: 21, z: 20, rotation: 3, floors: 1 },
      { id: 3, kind: 'market', x: 20, z: 19, rotation: 0, floors: 1 },
    ];
    const courtyardIntent: WorldIntent = { worldSeed: 8821, seeds };
    const world = generateWorld(courtyardIntent);
    world.roles.fill(CellRole.Open);
    const center = cellIndex(20, 20, world.width);
    world.land[center] = 1;
    world.terrainLevels[center] = 0;
    world.roles[center] = CellRole.Garden;
    const plan = compileVisualPlan(world, courtyardIntent);
    expect(plan.modules.wood.some((item) => item.tag === 'courtyard-table')).toBe(true);
    expect(plan.modules.wood.some((item) => item.tag === 'courtyard-bench')).toBe(true);
    expect(plan.modules.leaves.filter((item) => item.tag === 'courtyard-plant')).toHaveLength(2);
    expect(plan.modules.leaves.filter((item) => !item.tag)).toHaveLength(0);
    const table = plan.modules.wood.find((item) => item.tag === 'courtyard-table');
    const bench = plan.modules.wood.find((item) => item.tag === 'courtyard-bench');
    const plants = plan.modules.leaves.filter((item) => item.tag === 'courtyard-plant');
    expect(table).toBeDefined();
    expect(bench).toBeDefined();
    if (!table || !bench) return;
    expect(plants.every((plant) => Math.hypot(plant.x - table.x, plant.z - table.z) > 0.55)).toBe(true);
    expect(plants.every((plant) => Math.hypot(plant.x - bench.x, plant.z - bench.z) > 0.4)).toBe(true);
  });
});
