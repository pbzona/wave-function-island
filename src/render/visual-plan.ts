import {
  BUILDING_FLOOR_HEIGHT,
  compileArchitecture,
  orientGableFootprint,
  type ArchitecturePlan,
  type ResolvedStack,
} from '../world/architecture';
import { planNeighborhoods, type NeighborhoodDirective, type NeighborhoodPlan } from '../world/neighborhoods';
import { hashCoordinates, hashUnit } from '../world/random';
import {
  CELL_SIZE,
  CellRole,
  TERRAIN_LEVEL_HEIGHT,
  cellIndex,
  type SeedKind,
  type SemanticSeed,
  type WorldIntent,
  type WorldSnapshot,
} from '../world/types';

const TAU = Math.PI * 2;
export const WALL_COLORS = [0xf6dfb5, 0xed9a79, 0xb9d9b9, 0xf4cfc3, 0xdfbd75, 0xd8d0b8];
export const ROOF_COLORS = [0xc74f46, 0xd2763f, 0x3f7778, 0x74506c, 0xb65d4d];
const LEAF_COLORS = [0x4f8b5d, 0x699f63, 0x3f7760, 0x86aa60];
const DISTRICT_WALL_COLORS: Record<SeedKind, number[]> = {
  home: [0xf3dfb9, 0xeaa184, 0xbfd9bb, 0xf1cfc2, 0xd9c180],
  market: [0xf3d79a, 0xe9a579, 0xf0c17d, 0xe98c72],
  harbor: [0xd6c49d, 0xb8c9b5, 0xd4ad83, 0x9ebbbb],
  tower: [0xd5caa9],
};

export const TOOL_COLORS: Record<SeedKind, number> = {
  home: 0xf2a06f,
  market: 0xf3c95b,
  harbor: 0x4ca7b0,
  tower: 0x8b6f9e,
};

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

export interface InstanceSpec {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rx?: number;
  ry?: number;
  rz?: number;
  color?: number;
  tag?: string;
  motionKind?: 'hanging' | 'pennant' | 'smoke';
  motionPhase?: number;
  ownerCell?: number;
}

export interface ModuleBuckets {
  bodies: InstanceSpec[];
  gableRoofs: InstanceSpec[];
  hipRoofs: InstanceSpec[];
  towerBodies: InstanceSpec[];
  towerRoofs: InstanceSpec[];
  windows: InstanceSpec[];
  wood: InstanceSpec[];
  awnings: InstanceSpec[];
  trunks: InstanceSpec[];
  leaves: InstanceSpec[];
  rocks: InstanceSpec[];
  shadows: InstanceSpec[];
  flags: InstanceSpec[];
  cloth: InstanceSpec[];
  smoke: InstanceSpec[];
}

export interface VisualPlan {
  architecture: ArchitecturePlan;
  paths: InstanceSpec[];
  modules: ModuleBuckets;
  features: VisualFeature[];
  picks: PickSpec[];
}

export interface PickSpec extends InstanceSpec {
  targetCell: number;
}

export interface VisualFeature {
  type: 'market-hall' | 'market-arcade' | 'market-sign' | 'market-lantern' | 'market-stall' | 'market-produce' | 'harbor-pier';
  cell: number;
  ownerSeedId: number;
}

function createBuckets(): ModuleBuckets {
  return {
    bodies: [],
    gableRoofs: [],
    hipRoofs: [],
    towerBodies: [],
    towerRoofs: [],
    windows: [],
    wood: [],
    awnings: [],
    trunks: [],
    leaves: [],
    rocks: [],
    shadows: [],
    flags: [],
    cloth: [],
    smoke: [],
  };
}

function cellPosition(x: number, z: number, world: WorldSnapshot): { x: number; z: number } {
  return {
    x: (x - (world.width - 1) / 2) * CELL_SIZE,
    z: (z - (world.height - 1) / 2) * CELL_SIZE,
  };
}

function rotateOffset(x: number, z: number, rotation: number): { x: number; z: number } {
  const angle = rotation * Math.PI * 0.5;
  return {
    x: x * Math.cos(angle) + z * Math.sin(angle),
    z: -x * Math.sin(angle) + z * Math.cos(angle),
  };
}

function wallColorForStack(stack: ResolvedStack, worldSeed: number): number {
  if (stack.kind === 'tower') return DISTRICT_WALL_COLORS.tower[0];
  if (stack.kind === 'market' && stack.landmark) return 0xf2d08b;
  const palette = DISTRICT_WALL_COLORS[stack.districtKind];
  const districtKey = stack.districtSeedId >= 0 ? stack.districtSeedId : stack.cell;
  const base = hashCoordinates(districtKey, worldSeed, 0x61a7) % palette.length;
  const variation = stack.source === 'infill' ? hashCoordinates(stack.cell, worldSeed, 0x91d3) % 2 : 0;
  return palette[(base + variation) % palette.length];
}

function addStripedCanopy(
  modules: ModuleBuckets,
  x: number,
  y: number,
  z: number,
  directionIndex: number,
  width: number,
  depth: number,
  tag: string,
): void {
  const direction = DIRECTIONS[directionIndex];
  const tangent = { x: direction.z, z: -direction.x };
  const stripeCount = 5;
  const stripeWidth = width / stripeCount;
  for (let stripe = 0; stripe < stripeCount; stripe += 1) {
    const offset = (stripe - (stripeCount - 1) * 0.5) * stripeWidth;
    modules.awnings.push({
      x: x + tangent.x * offset,
      y,
      z: z + tangent.z * offset,
      sx: stripeWidth,
      sy: 0.075,
      sz: depth,
      ry: directionIndex * Math.PI * 0.5,
      color: stripe % 2 === 0 ? 0xc85449 : 0xf5dfb1,
      tag,
    });
  }
}

function addMarketSquareProps(
  modules: ModuleBuckets,
  features: VisualFeature[],
  directive: NeighborhoodDirective,
  world: WorldSnapshot,
  slot: number,
): void {
  const x = directive.cell % world.width;
  const z = Math.floor(directive.cell / world.width);
  const position = cellPosition(x, z, world);
  const ground = world.heights[directive.cell];
  const directionIndex = directive.frontageDirection >= 0 ? directive.frontageDirection : 0;
  const direction = DIRECTIONS[directionIndex];
  const tangent = { x: direction.z, z: -direction.x };
  const side = hashUnit(directive.cell, directive.ownerSeedId, world.worldSeed ^ 0xa513) < 0.5 ? -1 : 1;

  if (slot === 0) {
    const centerX = position.x + tangent.x * side * CELL_SIZE * 0.18 - direction.x * CELL_SIZE * 0.08;
    const centerZ = position.z + tangent.z * side * CELL_SIZE * 0.18 - direction.z * CELL_SIZE * 0.08;
    const canopyWidth = CELL_SIZE * 0.54;
    addStripedCanopy(modules, centerX, ground + 0.68, centerZ, directionIndex, canopyWidth, 0.34, 'market-stall-cloth');
    for (const postSide of [-1, 1]) {
      modules.trunks.push({
        x: centerX + tangent.x * postSide * canopyWidth * 0.42,
        y: ground + 0.34,
        z: centerZ + tangent.z * postSide * canopyWidth * 0.42,
        sx: 0.045,
        sy: 0.68,
        sz: 0.045,
        color: 0x76513c,
        tag: 'market-stall-post',
      });
    }
    modules.wood.push({ x: centerX, y: ground + 0.3, z: centerZ, sx: canopyWidth * 0.9, sy: 0.1, sz: 0.28, ry: directionIndex * Math.PI * 0.5, color: 0x9a6a45, tag: 'market-stall-table' });
    for (let item = 0; item < 3; item += 1) {
      const offset = (item - 1) * canopyWidth * 0.27;
      modules.rocks.push({
        x: centerX + tangent.x * offset,
        y: ground + 0.4,
        z: centerZ + tangent.z * offset,
        sx: 0.12,
        sy: 0.08,
        sz: 0.12,
        color: [0xc96b4d, 0x7d9a58, 0xd7a84d][item],
        tag: 'market-produce',
      });
    }
    features.push({ type: 'market-stall', cell: directive.cell, ownerSeedId: directive.ownerSeedId });
    return;
  }

  const edgeX = position.x - tangent.x * side * CELL_SIZE * 0.27;
  const edgeZ = position.z - tangent.z * side * CELL_SIZE * 0.27;
  for (let crate = 0; crate < 2; crate += 1) {
    modules.wood.push({
      x: edgeX + direction.x * crate * 0.2,
      y: ground + 0.11 + crate * 0.04,
      z: edgeZ + direction.z * crate * 0.2,
      sx: 0.24,
      sy: 0.22,
      sz: 0.24,
      ry: (directionIndex + crate) * Math.PI * 0.5,
      color: crate === 0 ? 0xa9764d : 0x8d6244,
      tag: 'market-crate',
    });
  }
  modules.trunks.push({ x: edgeX - direction.x * 0.2, y: ground + 0.14, z: edgeZ - direction.z * 0.2, sx: 0.19, sy: 0.28, sz: 0.19, color: 0x8c5d3f, tag: 'market-barrel' });
  features.push({ type: 'market-produce', cell: directive.cell, ownerSeedId: directive.ownerSeedId });
}

function frontagePick(
  faceX: number,
  faceZ: number,
  ground: number,
  directionIndex: number,
  width: number,
  depth: number,
  height: number,
  targetCell: number,
  tag: string,
): PickSpec {
  const direction = DIRECTIONS[directionIndex];
  return {
    x: faceX + direction.x * depth * 0.5,
    y: ground + height * 0.5,
    z: faceZ + direction.z * depth * 0.5,
    sx: direction.x !== 0 ? depth : width,
    sy: height,
    sz: direction.x !== 0 ? width : depth,
    targetCell,
    tag,
  };
}

function compilePicks(
  world: WorldSnapshot,
  intent: WorldIntent,
  architecture: ArchitecturePlan,
  features: readonly VisualFeature[],
  contextualPicks: readonly PickSpec[],
): PickSpec[] {
  const picks: PickSpec[] = [];
  for (const stack of architecture.stacks) {
    const position = cellPosition(stack.x, stack.z, world);
    const marketHall = stack.kind === 'market' && stack.landmark;
    const bodyHeight = stack.floors * BUILDING_FLOOR_HEIGHT + (marketHall ? 0.16 : 0);
    const roofHeight = stack.kind === 'tower' ? 0.72 : marketHall ? 0.58 + 0.44 : stack.kind === 'market' ? 0.46 : 0.4;
    const height = bodyHeight + roofHeight;
    picks.push({
      x: position.x,
      y: world.heights[stack.cell] + height * 0.5,
      z: position.z,
      sx: CELL_SIZE * 0.96,
      sy: height,
      sz: CELL_SIZE * 0.96,
      targetCell: stack.cell,
      tag: marketHall ? 'market-hall-pick' : 'building-pick',
    });
  }
  picks.push(...contextualPicks);

  const seedById = new Map(intent.seeds.map((seed) => [seed.id, seed]));
  for (const feature of features) {
    const owner = seedById.get(feature.ownerSeedId);
    if (!owner) continue;
    if (feature.type === 'harbor-pier') {
      const ownerPosition = cellPosition(owner.x, owner.z, world);
      const direction = DIRECTIONS[owner.rotation % DIRECTIONS.length];
      const horizontal = direction.x !== 0;
      picks.push({
        x: ownerPosition.x + direction.x * CELL_SIZE * 1.25,
        y: 0.55,
        z: ownerPosition.z + direction.z * CELL_SIZE * 1.25,
        sx: horizontal ? CELL_SIZE * 2.45 : CELL_SIZE * 0.9,
        sy: 1.1,
        sz: horizontal ? CELL_SIZE * 0.9 : CELL_SIZE * 2.45,
        targetCell: feature.cell,
        tag: 'harbor-feature-pick',
      });
      continue;
    }
    if (feature.type !== 'market-stall' && feature.type !== 'market-produce') continue;
    const x = feature.cell % world.width;
    const z = Math.floor(feature.cell / world.width);
    const position = cellPosition(x, z, world);
    picks.push({
      x: position.x,
      y: world.heights[feature.cell] + 0.42,
      z: position.z,
      sx: CELL_SIZE * 0.86,
      sy: 0.84,
      sz: CELL_SIZE * 0.86,
      targetCell: cellIndex(owner.x, owner.z, world.width),
      tag: 'market-feature-pick',
    });
  }
  return picks;
}

function compilePaths(
  world: WorldSnapshot,
  intent: WorldIntent,
  neighborhoods: NeighborhoodPlan,
  occupiedCells: ReadonlySet<number>,
): InstanceSpec[] {
  const items: InstanceSpec[] = [];
  const seedCells = new Set(intent.seeds.map((seed) => cellIndex(seed.x, seed.z, world.width)));
  const connects = (x: number, z: number): boolean => {
    if (x < 0 || z < 0 || x >= world.width || z >= world.height) return false;
    const index = cellIndex(x, z, world.width);
    return seedCells.has(index) || world.roles[index] === CellRole.Path || world.roles[index] === CellRole.Plaza;
  };

  for (let z = 0; z < world.height; z += 1) {
    for (let x = 0; x < world.width; x += 1) {
      const index = cellIndex(x, z, world.width);
      if (!world.land[index]) continue;
      const position = cellPosition(x, z, world);
      const elevation = world.heights[index] + 0.025;
      if (world.roles[index] === CellRole.Plaza) {
        if (occupiedCells.has(index)) continue;
        const directive = neighborhoods.directiveByCell.get(index);
        const marketPaving = directive?.purpose === 'square';
        items.push({
          x: position.x,
          y: elevation,
          z: position.z,
          sx: CELL_SIZE * 0.88,
          sy: 0.045,
          sz: CELL_SIZE * 0.88,
          color: marketPaving ? 0xe5b27c : 0xdcc28e,
          tag: marketPaving ? 'market-paving' : 'plaza-paving',
        });
        if (directive?.purpose === 'square') {
          for (const [offsetX, offsetZ] of [[-0.23, -0.23], [0.23, -0.23], [-0.23, 0.23], [0.23, 0.23]]) {
            items.push({
              x: position.x + offsetX * CELL_SIZE,
              y: elevation + 0.026,
              z: position.z + offsetZ * CELL_SIZE,
              sx: CELL_SIZE * 0.28,
              sy: 0.018,
              sz: CELL_SIZE * 0.28,
              color: 0xefc596,
              tag: 'market-paver',
            });
          }
        }
        continue;
      }
      if (world.roles[index] !== CellRole.Path) continue;
      items.push({ x: position.x, y: elevation, z: position.z, sx: CELL_SIZE * 0.43, sy: 0.045, sz: CELL_SIZE * 0.43, color: 0xd8c18e, tag: 'path' });
      for (const direction of DIRECTIONS) {
        if (!connects(x + direction.x, z + direction.z)) continue;
        const horizontal = direction.x !== 0;
        items.push({
          x: position.x + direction.x * CELL_SIZE * 0.31,
          y: elevation,
          z: position.z + direction.z * CELL_SIZE * 0.31,
          sx: horizontal ? CELL_SIZE * 0.66 : CELL_SIZE * 0.28,
          sy: 0.045,
          sz: horizontal ? CELL_SIZE * 0.28 : CELL_SIZE * 0.66,
          color: 0xd8c18e,
          tag: 'path-connector',
        });
      }
    }
  }
  return items;
}

function addHarborPier(
  modules: ModuleBuckets,
  features: VisualFeature[],
  landmark: SemanticSeed,
  x: number,
  z: number,
  world: WorldSnapshot,
): void {
  const angle = landmark.rotation * Math.PI * 0.5;
  const direction = DIRECTIONS[landmark.rotation % 4];
  for (let segment = 0; segment < 3; segment += 1) {
    const distance = CELL_SIZE * (0.63 + segment * 0.62);
    const centerX = x + direction.x * distance;
    const centerZ = z + direction.z * distance;
    modules.wood.push({ x: centerX, y: 0.2, z: centerZ, sx: CELL_SIZE * 0.72, sy: 0.13, sz: CELL_SIZE * 0.72, ry: angle, color: 0x916b48 });
    for (const side of [-1, 1]) {
      const offset = rotateOffset(side * CELL_SIZE * 0.31, 0, landmark.rotation);
      modules.trunks.push({ x: centerX + offset.x, y: 0.03, z: centerZ + offset.z, sx: 0.09, sy: 0.62, sz: 0.09, color: 0x76533c });
    }
  }
  const hoistSide = rotateOffset(CELL_SIZE * 0.27, CELL_SIZE * 1.18, landmark.rotation);
  const mastX = x + hoistSide.x;
  const mastZ = z + hoistSide.z;
  modules.trunks.push({ x: mastX, y: 0.58, z: mastZ, sx: 0.08, sy: 0.92, sz: 0.08, color: 0x76513c, tag: 'harbor-hoist-mast' });
  modules.wood.push({ x: mastX + direction.x * 0.16, y: 1.02, z: mastZ + direction.z * 0.16, sx: 0.06, sy: 0.07, sz: 0.44, ry: angle, color: 0x76513c, tag: 'harbor-hoist-beam' });
  modules.trunks.push({ x: mastX + direction.x * 0.34, y: 0.78, z: mastZ + direction.z * 0.34, sx: 0.025, sy: 0.45, sz: 0.025, color: 0x5f493d, tag: 'harbor-hoist-rope' });
  modules.wood.push({ x: mastX + direction.x * 0.34, y: 0.5, z: mastZ + direction.z * 0.34, sx: 0.24, sy: 0.2, sz: 0.24, color: 0x9f704a, tag: 'harbor-hoist-crate' });
  features.push({ type: 'harbor-pier', cell: cellIndex(landmark.x, landmark.z, world.width), ownerSeedId: landmark.id });
}

function addGreenery(
  modules: ModuleBuckets,
  role: CellRole,
  cellX: number,
  cellZ: number,
  x: number,
  z: number,
  ground: number,
  seed: number,
): void {
  const count = role === CellRole.Trees ? 1 + Math.floor(hashUnit(cellX, cellZ, seed ^ 31) * 2) : 2;
  for (let item = 0; item < count; item += 1) {
    const angle = hashUnit(cellX + item * 7, cellZ, seed ^ 82) * TAU;
    const radius = role === CellRole.Trees ? 0.22 : 0.29;
    const offsetX = Math.cos(angle) * CELL_SIZE * radius;
    const offsetZ = Math.sin(angle) * CELL_SIZE * radius;
    const height = role === CellRole.Trees ? 0.5 + hashUnit(cellX, cellZ + item, seed ^ 93) * 0.28 : 0.22;
    if (role === CellRole.Trees) {
      modules.trunks.push({ x: x + offsetX, y: ground + height * 0.42, z: z + offsetZ, sx: 0.1, sy: height * 0.84, sz: 0.1, color: 0x75533e });
    }
    const leafColor = LEAF_COLORS[Math.floor(hashUnit(cellX + item, cellZ, seed ^ 47) * LEAF_COLORS.length)];
    modules.leaves.push({
      x: x + offsetX,
      y: ground + (role === CellRole.Trees ? height + 0.28 : 0.17),
      z: z + offsetZ,
      sx: role === CellRole.Trees ? 0.62 : 0.34,
      sy: role === CellRole.Trees ? 0.82 : 0.3,
      sz: role === CellRole.Trees ? 0.62 : 0.34,
      ry: angle,
      color: leafColor,
    });
  }
}

function addRocks(modules: ModuleBuckets, cellX: number, cellZ: number, x: number, z: number, ground: number, seed: number): void {
  const count = 1 + Math.floor(hashUnit(cellX, cellZ, seed ^ 0x17a) * 2);
  for (let item = 0; item < count; item += 1) {
    const angle = hashUnit(cellX, cellZ + item * 3, seed ^ 0x891) * TAU;
    const size = 0.28 + hashUnit(cellX + item, cellZ, seed ^ 0x221) * 0.24;
    modules.rocks.push({
      x: x + Math.cos(angle) * CELL_SIZE * 0.22,
      y: ground + size * 0.32,
      z: z + Math.sin(angle) * CELL_SIZE * 0.22,
      sx: size * 1.2,
      sy: size * 0.72,
      sz: size,
      ry: angle,
      color: item % 2 ? 0x8b897d : 0x73766d,
    });
  }
}

function addCellDock(
  modules: ModuleBuckets,
  world: WorldSnapshot,
  cellX: number,
  cellZ: number,
  x: number,
  z: number,
  ground: number,
): void {
  let rotation = 0;
  for (let directionIndex = 0; directionIndex < DIRECTIONS.length; directionIndex += 1) {
    const direction = DIRECTIONS[directionIndex];
    const nx = cellX + direction.x;
    const nz = cellZ + direction.z;
    if (nx < 0 || nz < 0 || nx >= world.width || nz >= world.height || !world.land[cellIndex(nx, nz, world.width)]) {
      rotation = directionIndex;
      break;
    }
  }
  const direction = DIRECTIONS[rotation];
  modules.wood.push({
    x: x + direction.x * CELL_SIZE * 0.36,
    y: Math.min(ground + 0.05, 0.24),
    z: z + direction.z * CELL_SIZE * 0.36,
    sx: CELL_SIZE * 0.68,
    sy: 0.12,
    sz: CELL_SIZE * 0.8,
    ry: rotation * Math.PI * 0.5,
    color: 0x936a49,
  });
}

export function compileVisualPlan(world: WorldSnapshot, intent: WorldIntent): VisualPlan {
  const modules = createBuckets();
  const features: VisualFeature[] = [];
  const contextualPicks: PickSpec[] = [];
  const neighborhoods = planNeighborhoods({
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
  const architecture = compileArchitecture(world, intent, neighborhoods);
  const occupiedCells = new Set(architecture.stacks.map((stack) => stack.cell));
  const componentSizes = new Map(architecture.components.map((component) => [component.id, component.stacks.length]));
  const stackByCell = new Map(architecture.stacks.map((stack) => [stack.cell, stack]));
  const stackColors = new Map(architecture.stacks.map((stack) => [stack.cell, wallColorForStack(stack, world.worldSeed)]));
  const componentColors = new Map(
    architecture.components.map((component) => {
      const first = architecture.stacks[component.stacks[0]];
      return [component.id, stackColors.get(first.cell) ?? WALL_COLORS[0]];
    }),
  );

  for (const stack of architecture.stacks) {
    const position = cellPosition(stack.x, stack.z, world);
    const ground = world.heights[stack.cell];
    const isMarketHall = stack.kind === 'market' && stack.landmark;
    const bodyHeight = stack.floors * BUILDING_FLOOR_HEIGHT + (isMarketHall ? 0.16 : 0);
    const componentSize = componentSizes.get(stack.componentId) ?? 1;
    const color = stackColors.get(stack.cell) ?? WALL_COLORS[0];
    const inset = CELL_SIZE * 0.1;
    const cliffSouth = Number((stack.terrainInsetMask & (1 << 0)) !== 0);
    const cliffEast = Number((stack.terrainInsetMask & (1 << 1)) !== 0);
    const cliffNorth = Number((stack.terrainInsetMask & (1 << 2)) !== 0);
    const cliffWest = Number((stack.terrainInsetMask & (1 << 3)) !== 0);
    modules.shadows.push({
      x: position.x,
      y: ground + 0.012,
      z: position.z,
      sx: CELL_SIZE * 0.86,
      sy: CELL_SIZE * 0.86,
      sz: 1,
      rx: -Math.PI * 0.5,
    });
    const plinthHeight = isMarketHall ? 0.14 : 0;
    const body = {
      x: position.x + (cliffWest - cliffEast) * inset * 0.5,
      y: ground + plinthHeight + (bodyHeight - plinthHeight) / 2,
      z: position.z + (cliffNorth - cliffSouth) * inset * 0.5,
      sx: CELL_SIZE - (cliffEast + cliffWest) * inset,
      sy: bodyHeight - plinthHeight,
      sz: CELL_SIZE - (cliffSouth + cliffNorth) * inset,
      color,
      tag: isMarketHall ? 'market-hall-body' : 'building-body',
    };
    if (stack.kind === 'tower' && componentSize === 1) modules.towerBodies.push(body);
    else modules.bodies.push(body);
    if (isMarketHall) {
      modules.bodies.push({
        x: body.x,
        y: ground + plinthHeight * 0.5,
        z: body.z,
        sx: body.sx,
        sy: plinthHeight,
        sz: body.sz,
        color: 0xc87a58,
        tag: 'market-hall-plinth',
      });
      features.push({ type: 'market-hall', cell: stack.cell, ownerSeedId: stack.districtSeedId });
    } else if (stack.kind === 'tower' && stack.landmark && componentSize === 1) {
      const galleryY = ground + bodyHeight * 0.72;
      modules.awnings.push({
        x: position.x,
        y: galleryY,
        z: position.z,
        sx: CELL_SIZE * 1.18,
        sy: 0.12,
        sz: CELL_SIZE * 1.18,
        color: 0xb8aa91,
        tag: 'tower-gallery',
      });
      for (let directionIndex = 0; directionIndex < DIRECTIONS.length; directionIndex += 1) {
        const direction = DIRECTIONS[directionIndex];
        modules.wood.push({
          x: position.x + direction.x * CELL_SIZE * 0.58,
          y: galleryY + 0.14,
          z: position.z + direction.z * CELL_SIZE * 0.58,
          sx: CELL_SIZE * 0.88,
          sy: 0.2,
          sz: 0.035,
          ry: directionIndex * Math.PI * 0.5,
          color: 0x70503f,
          tag: 'tower-gallery-rail',
        });
      }
      contextualPicks.push({
        x: position.x,
        y: galleryY + 0.08,
        z: position.z,
        sx: CELL_SIZE * 1.18,
        sy: 0.36,
        sz: CELL_SIZE * 1.18,
        targetCell: stack.cell,
        tag: 'tower-gallery-pick',
      });
    }
  }

  for (const roof of architecture.roofs) {
    const start = cellPosition(roof.x, roof.z, world);
    const roofInset = CELL_SIZE * 0.11;
    const cliffSouth = Number((roof.terrainInsetMask & (1 << 0)) !== 0);
    const cliffEast = Number((roof.terrainInsetMask & (1 << 1)) !== 0);
    const cliffNorth = Number((roof.terrainInsetMask & (1 << 2)) !== 0);
    const cliffWest = Number((roof.terrainInsetMask & (1 << 3)) !== 0);
    const centerX = start.x + (roof.width - 1) * CELL_SIZE * 0.5 + (cliffWest - cliffEast) * roofInset * 0.5;
    const centerZ = start.z + (roof.depth - 1) * CELL_SIZE * 0.5 + (cliffNorth - cliffSouth) * roofInset * 0.5;
    const roofWorldWidth = roof.width * CELL_SIZE * 0.98 - (cliffEast + cliffWest) * roofInset;
    const roofWorldDepth = roof.depth * CELL_SIZE * 0.98 - (cliffSouth + cliffNorth) * roofInset;
    const ground = world.heights[roof.cells[0]];
    const marketHall = roof.cells.map((cell) => stackByCell.get(cell)).find((stack) => stack?.kind === 'market' && stack.landmark);
    const top = ground + roof.floors * BUILDING_FLOOR_HEIGHT + (marketHall ? 0.16 : 0);
    const roofHeight = roof.kind === 'tower' ? 0.72 : marketHall ? 0.58 : roof.kind === 'market' ? 0.46 : 0.4;
    const roofColor = roof.kind === 'harbor'
      ? 0x46797a
      : marketHall
        ? 0xb94e42
        : roof.kind === 'market'
          ? 0xc96050
        : roof.kind === 'tower'
          ? 0x76516e
          : ROOF_COLORS[hashCoordinates(roof.componentId, roof.floors, world.worldSeed) % ROOF_COLORS.length];
    if (roof.kind === 'tower') {
      modules.towerRoofs.push({ x: centerX, y: top + roofHeight / 2, z: centerZ, sx: roofWorldWidth * 0.82, sy: roofHeight, sz: roofWorldDepth * 0.82, color: roofColor, tag: 'tower-roof' });
    } else if (
      (roof.kind === 'market' && roof.width === 1 && roof.depth === 1)
      || (roof.kind !== 'market' && roof.width === roof.depth && roof.width > 1 && roof.width <= 2)
    ) {
      modules.hipRoofs.push({ x: centerX, y: top + roofHeight / 2, z: centerZ, sx: roofWorldWidth, sy: roofHeight, sz: roofWorldDepth, color: roofColor, tag: marketHall ? 'market-hall-roof' : 'hip-roof' });
    } else {
      const footprint = orientGableFootprint(roofWorldWidth, roofWorldDepth);
      modules.gableRoofs.push({
        x: centerX,
        y: top + roofHeight / 2,
        z: centerZ,
        sx: footprint.localWidth,
        sy: roofHeight,
        sz: footprint.localDepth,
        ry: footprint.quarterTurns * Math.PI * 0.5,
        color: roofColor,
        tag: 'gable-roof',
      });
    }
    if (marketHall) {
      const lanternBaseY = top + roofHeight + 0.11;
      modules.bodies.push({ x: centerX, y: lanternBaseY, z: centerZ, sx: 0.3, sy: 0.22, sz: 0.3, color: 0xf4dfb0, tag: 'market-lantern' });
      modules.hipRoofs.push({ x: centerX, y: lanternBaseY + 0.22, z: centerZ, sx: 0.42, sy: 0.22, sz: 0.42, color: 0xb94e42, tag: 'market-lantern-roof' });
      for (let directionIndex = 0; directionIndex < DIRECTIONS.length; directionIndex += 1) {
        const direction = DIRECTIONS[directionIndex];
        modules.windows.push({
          x: centerX + direction.x * 0.154,
          y: lanternBaseY + 0.01,
          z: centerZ + direction.z * 0.154,
          sx: 0.1,
          sy: 0.1,
          sz: 0.025,
          ry: directionIndex * Math.PI * 0.5,
          tag: 'market-lantern-window',
        });
      }
      features.push({ type: 'market-lantern', cell: marketHall.cell, ownerSeedId: marketHall.districtSeedId });
    }
    const singleStack = roof.cells.length === 1 ? stackByCell.get(roof.cells[0]) : undefined;
    if (roof.kind === 'home' && singleStack) {
      const footprint = orientGableFootprint(roofWorldWidth, roofWorldDepth);
      const eaveDirections = footprint.quarterTurns === 0 ? [1, 3] : [0, 2];
      const dormerEnabled = singleStack.floors >= 2
        && hashUnit(singleStack.cell, singleStack.floors, world.worldSeed ^ 0xd431) > 0.42;
      const dormerDirectionIndex = eaveDirections.includes(singleStack.frontDirection)
        ? singleStack.frontDirection
        : eaveDirections[hashCoordinates(singleStack.cell, singleStack.floors, world.worldSeed ^ 0x871d) % 2];
      const chimneyDirectionIndex = dormerEnabled
        ? eaveDirections.find((direction) => direction !== dormerDirectionIndex) ?? eaveDirections[0]
        : eaveDirections[hashCoordinates(singleStack.cell, 0, world.worldSeed ^ 0x4c11) % 2];
      const chimneyDirection = DIRECTIONS[chimneyDirectionIndex];
      const ridgeDirection = DIRECTIONS[footprint.quarterTurns === 0 ? 0 : 1];
      const ridgeOffset = (hashUnit(singleStack.cell, 0, world.worldSeed ^ 0x9217) - 0.5) * CELL_SIZE * 0.18;
      const chimneyX = centerX + chimneyDirection.x * CELL_SIZE * 0.23 + ridgeDirection.x * ridgeOffset;
      const chimneyZ = centerZ + chimneyDirection.z * CELL_SIZE * 0.23 + ridgeDirection.z * ridgeOffset;
      const chimneyTop = top + roofHeight * 0.75 + 0.25;
      modules.bodies.push({ x: chimneyX, y: top + roofHeight * 0.75, z: chimneyZ, sx: 0.13, sy: 0.5, sz: 0.15, color: 0x8a5d49, tag: 'home-chimney', ownerCell: singleStack.cell });
      if (hashUnit(singleStack.cell, singleStack.floors, world.worldSeed ^ 0x713d) > 0.38) {
        const smokePhase = hashUnit(singleStack.cell, singleStack.floors, world.worldSeed ^ 0x3d17);
        for (let puff = 0; puff < 2; puff += 1) {
          modules.smoke.push({
            x: chimneyX,
            y: chimneyTop,
            z: chimneyZ,
            sx: 0.16 + puff * 0.05,
            sy: 0.13 + puff * 0.04,
            sz: 0.16 + puff * 0.05,
            color: puff === 0 ? 0xc8c1ad : 0xd8d1bd,
            tag: 'chimney-smoke',
            motionKind: 'smoke',
            motionPhase: (smokePhase + puff * 0.5) % 1,
            ownerCell: singleStack.cell,
          });
        }
      }
      if (dormerEnabled) {
        const direction = DIRECTIONS[dormerDirectionIndex];
        const angle = dormerDirectionIndex * Math.PI * 0.5;
        const dormerX = centerX + direction.x * CELL_SIZE * 0.22;
        const dormerZ = centerZ + direction.z * CELL_SIZE * 0.22;
        modules.bodies.push({ x: dormerX, y: top + 0.11, z: dormerZ, sx: 0.32, sy: 0.22, sz: 0.3, ry: angle, color: stackColors.get(singleStack.cell) ?? WALL_COLORS[0], tag: 'home-dormer', ownerCell: singleStack.cell });
        modules.gableRoofs.push({ x: dormerX, y: top + 0.29, z: dormerZ, sx: 0.34, sy: 0.24, sz: 0.38, ry: angle, color: roofColor, tag: 'home-dormer-roof', ownerCell: singleStack.cell });
        modules.windows.push({ x: dormerX + direction.x * 0.16, y: top + 0.14, z: dormerZ + direction.z * 0.16, sx: 0.1, sy: 0.1, sz: 0.025, ry: angle, tag: 'home-dormer-window', ownerCell: singleStack.cell });
      }
    }
  }

  const laundryStacks = new Set<number>();
  for (const wall of architecture.walls) {
    const stack = architecture.stacks[wall.stack];
    const direction = DIRECTIONS[wall.direction];
    const tangent = { x: direction.z, z: -direction.x };
    const position = cellPosition(stack.x, stack.z, world);
    const ground = world.heights[stack.cell];
    const angle = wall.direction * Math.PI * 0.5;
    const faceX = position.x + direction.x * CELL_SIZE * 0.508;
    const faceZ = position.z + direction.z * CELL_SIZE * 0.508;
    const floorY = ground + wall.floor * BUILDING_FLOOR_HEIGHT;
    const isEntrance = wall.floor === 0 && wall.direction === stack.frontDirection;
    if (isEntrance) {
      const marketHall = stack.kind === 'market' && stack.landmark;
      const doorWidth = stack.kind === 'harbor' ? 0.38 : marketHall ? 0.36 : stack.kind === 'market' ? 0.28 : 0.2;
      modules.wood.push({ x: faceX, y: floorY + 0.23, z: faceZ, sx: doorWidth, sy: 0.46, sz: 0.055, ry: angle, color: 0x73503d, tag: marketHall ? 'market-hall-door' : 'door' });
      if (stack.kind === 'market') {
        const canopyWidth = CELL_SIZE * (marketHall ? 0.9 : 0.76);
        addStripedCanopy(
          modules,
          faceX + direction.x * 0.13,
          floorY + 0.57,
          faceZ + direction.z * 0.13,
          wall.direction,
          canopyWidth,
          marketHall ? 0.32 : 0.26,
          marketHall ? 'market-hall-cloth' : 'shop-cloth',
        );
        contextualPicks.push(frontagePick(
          faceX,
          faceZ,
          ground,
          wall.direction,
          canopyWidth,
          marketHall ? 0.4 : 0.34,
          marketHall ? 0.94 : 0.68,
          stack.cell,
          marketHall ? 'market-hall-frontage-pick' : 'shop-frontage-pick',
        ));
        if (marketHall) {
          const arcadeX = faceX + direction.x * 0.08;
          const arcadeZ = faceZ + direction.z * 0.08;
          for (const side of [-1, 1]) {
            modules.bodies.push({
              x: arcadeX + tangent.x * side * CELL_SIZE * 0.39,
              y: ground + 0.31,
              z: arcadeZ + tangent.z * side * CELL_SIZE * 0.39,
              sx: 0.1,
              sy: 0.62,
              sz: 0.1,
              color: 0xf7e3b9,
              tag: 'market-arcade-column',
            });
          }
          modules.bodies.push({
            x: arcadeX,
            y: ground + 0.64,
            z: arcadeZ,
            sx: CELL_SIZE * 0.88,
            sy: 0.12,
            sz: 0.13,
            ry: angle,
            color: 0xf7e3b9,
            tag: 'market-arcade-beam',
          });
          const signSide = hashUnit(stack.cell, stack.districtSeedId, world.worldSeed ^ 0x72c1) < 0.5 ? -1 : 1;
          const bracketX = faceX + direction.x * 0.16 + tangent.x * signSide * CELL_SIZE * 0.3;
          const bracketZ = faceZ + direction.z * 0.16 + tangent.z * signSide * CELL_SIZE * 0.3;
          modules.wood.push({ x: bracketX, y: ground + 0.86, z: bracketZ, sx: 0.04, sy: 0.04, sz: 0.32, ry: angle, color: 0x6f4937, tag: 'market-sign-bracket' });
          modules.flags.push({ x: faceX + direction.x * 0.32 + tangent.x * signSide * CELL_SIZE * 0.3, y: ground + 0.74, z: faceZ + direction.z * 0.32 + tangent.z * signSide * CELL_SIZE * 0.3, sx: 0.2, sy: 0.22, sz: 0.045, ry: angle, color: 0xb94e42, tag: 'market-sign' });
          features.push({ type: 'market-arcade', cell: stack.cell, ownerSeedId: stack.districtSeedId });
          features.push({ type: 'market-sign', cell: stack.cell, ownerSeedId: stack.districtSeedId });
        }
      } else if (stack.kind === 'home') {
        const supportX = stack.x + direction.x;
        const supportZ = stack.z + direction.z;
        if (
          supportX >= 0
          && supportZ >= 0
          && supportX < world.width
          && supportZ < world.height
          && world.land[cellIndex(supportX, supportZ, world.width)]
        ) {
          modules.awnings.push({
            x: faceX + direction.x * 0.14,
            y: ground + 0.045,
            z: faceZ + direction.z * 0.14,
            sx: 0.38,
            sy: 0.09,
            sz: 0.27,
            ry: angle,
            color: 0xc5ad82,
            tag: 'home-stoop',
          });
          contextualPicks.push(frontagePick(
            faceX,
            faceZ,
            ground,
            wall.direction,
            0.4,
            0.3,
            0.16,
            stack.cell,
            'home-stoop-pick',
          ));
        }
      } else if (stack.kind === 'harbor') {
        const platformX = faceX + direction.x * 0.17;
        const platformZ = faceZ + direction.z * 0.17;
        modules.wood.push({ x: platformX, y: ground + 0.08, z: platformZ, sx: CELL_SIZE * 0.78, sy: 0.14, sz: 0.36, ry: angle, color: 0x986b49, tag: 'harbor-loading-platform' });
        modules.awnings.push({ x: platformX, y: ground + 0.64, z: platformZ, sx: CELL_SIZE * 0.82, sy: 0.08, sz: 0.38, ry: angle, color: 0x5d8780, tag: 'harbor-loading-canopy' });
        for (const side of [-1, 1]) {
          modules.trunks.push({
            x: platformX + tangent.x * side * CELL_SIZE * 0.35 + direction.x * 0.13,
            y: ground + 0.32,
            z: platformZ + tangent.z * side * CELL_SIZE * 0.35 + direction.z * 0.13,
            sx: 0.055,
            sy: 0.64,
            sz: 0.055,
            color: 0x76513c,
            tag: 'harbor-canopy-post',
          });
        }
        const propSide = hashUnit(stack.cell, stack.districtSeedId, world.worldSeed ^ 0x51a7) < 0.5 ? -1 : 1;
        modules.wood.push({ x: platformX + tangent.x * propSide * 0.32, y: ground + 0.2, z: platformZ + tangent.z * propSide * 0.32, sx: 0.25, sy: 0.24, sz: 0.24, color: 0x9f704a, tag: 'harbor-crate' });
        modules.trunks.push({ x: platformX - tangent.x * propSide * 0.32, y: ground + 0.18, z: platformZ - tangent.z * propSide * 0.32, sx: 0.2, sy: 0.3, sz: 0.2, color: 0x83563d, tag: 'harbor-barrel' });
        contextualPicks.push(frontagePick(
          faceX,
          faceZ,
          ground,
          wall.direction,
          CELL_SIZE * 0.86,
          0.42,
          0.72,
          stack.cell,
          'harbor-loading-pick',
        ));
      }
    }
    const windowCount = stack.kind === 'tower' ? 1 : 2;
    for (let window = 0; window < windowCount; window += 1) {
      if (isEntrance && windowCount === 1) continue;
      const offset = windowCount === 1 ? 0 : (window === 0 ? -1 : 1) * CELL_SIZE * 0.22;
      modules.windows.push({
        x: faceX + tangent.x * offset,
        y: floorY + (stack.kind === 'tower' ? 0.42 : 0.46),
        z: faceZ + tangent.z * offset,
        sx: stack.kind === 'tower' ? 0.13 : 0.17,
        sy: stack.kind === 'tower' ? 0.22 : 0.19,
        sz: 0.045,
        ry: angle,
      });
      if (stack.kind === 'home' && hashUnit(stack.cell, wall.floor * 17 + wall.direction * 3 + window, world.worldSeed ^ 0x7c31) > 0.36) {
        const shutterColor = hashUnit(stack.cell, window, world.worldSeed ^ 0xb271) < 0.5 ? 0x537d72 : 0xa15e4d;
        for (const side of [-1, 1]) {
          modules.wood.push({
            x: faceX + tangent.x * (offset + side * 0.13),
            y: floorY + 0.46,
            z: faceZ + tangent.z * (offset + side * 0.13),
            sx: 0.055,
            sy: 0.22,
            sz: 0.035,
            ry: angle,
            color: shutterColor,
            tag: 'home-shutter',
          });
        }
      }
      if (
        stack.kind === 'home'
        && wall.floor === 0
        && window === 0
        && hashUnit(stack.cell, wall.direction, world.worldSeed ^ 0x4f19) > 0.5
      ) {
        const boxX = faceX + tangent.x * offset + direction.x * 0.035;
        const boxZ = faceZ + tangent.z * offset + direction.z * 0.035;
        modules.wood.push({ x: boxX, y: floorY + 0.34, z: boxZ, sx: 0.24, sy: 0.07, sz: 0.09, ry: angle, color: 0x8b5b3e, tag: 'flower-box' });
        modules.leaves.push({ x: boxX, y: floorY + 0.42, z: boxZ, sx: 0.24, sy: 0.12, sz: 0.1, color: 0x6f9d58, tag: 'flower-box-leaves' });
      }
    }
    if (
      stack.kind === 'home'
      && stack.floors >= 2
      && wall.floor === stack.floors - 1
      && !isEntrance
      && !laundryStacks.has(wall.stack)
      && hashUnit(stack.cell, wall.direction, world.worldSeed ^ 0xe417) > 0.5
    ) {
      const lineX = faceX + direction.x * 0.07;
      const lineZ = faceZ + direction.z * 0.07;
      const lineY = floorY + 0.56;
      modules.wood.push({ x: lineX, y: lineY, z: lineZ, sx: 0.58, sy: 0.025, sz: 0.025, ry: angle, color: 0x6e5547, tag: 'laundry-line' });
      for (let cloth = 0; cloth < 3; cloth += 1) {
        const clothOffset = (cloth - 1) * 0.17;
        modules.cloth.push({
          x: lineX + tangent.x * clothOffset,
          y: lineY - 0.12 - Math.abs(clothOffset) * 0.05,
          z: lineZ + tangent.z * clothOffset,
          sx: 0.13,
          sy: 0.22,
          sz: 0.025,
          ry: angle,
          color: [0xe7b36f, 0xf2dfb5, 0x71999a][cloth],
          tag: 'laundry-cloth',
          motionKind: 'hanging',
          motionPhase: hashUnit(stack.cell, cloth, world.worldSeed ^ 0x27b1),
        });
      }
      laundryStacks.add(wall.stack);
    }
  }

  const decoratedCells = new Set<number>();
  for (const motif of architecture.motifs) {
    if (motif.type === 'balcony') {
      const stack = architecture.stacks[motif.stack];
      const direction = DIRECTIONS[motif.direction];
      const position = cellPosition(stack.x, stack.z, world);
      const ground = world.heights[stack.cell];
      const angle = motif.direction * Math.PI * 0.5;
      const faceX = position.x + direction.x * CELL_SIZE * 0.56;
      const faceZ = position.z + direction.z * CELL_SIZE * 0.56;
      const y = ground + motif.floor * BUILDING_FLOOR_HEIGHT + 0.18;
      modules.awnings.push({ x: faceX, y, z: faceZ, sx: CELL_SIZE * 0.5, sy: 0.08, sz: 0.3, ry: angle, color: 0xc99867 });
      modules.wood.push({ x: faceX + direction.x * 0.13, y: y + 0.17, z: faceZ + direction.z * 0.13, sx: CELL_SIZE * 0.5, sy: 0.2, sz: 0.035, ry: angle, color: 0x76533f });
    } else if (motif.type === 'bridge') {
      const x = motif.cell % world.width;
      const z = Math.floor(motif.cell / world.width);
      const position = cellPosition(x, z, world);
      const horizontal = DIRECTIONS[motif.direction].x !== 0;
      const bridgeRoof = orientGableFootprint(horizontal ? 0.94 : 0.5, horizontal ? 0.5 : 0.94);
      const y = world.heights[motif.cell] + BUILDING_FLOOR_HEIGHT * 1.48;
      const color = componentColors.get(architecture.stacks[motif.from].componentId) ?? WALL_COLORS[0];
      modules.bodies.push({ x: position.x, y, z: position.z, sx: horizontal ? CELL_SIZE * 1.12 : CELL_SIZE * 0.52, sy: 0.42, sz: horizontal ? CELL_SIZE * 0.52 : CELL_SIZE * 1.12, color });
      modules.gableRoofs.push({
        x: position.x,
        y: y + 0.34,
        z: position.z,
        sx: bridgeRoof.localWidth * CELL_SIZE,
        sy: 0.26,
        sz: bridgeRoof.localDepth * CELL_SIZE,
        ry: bridgeRoof.quarterTurns * Math.PI * 0.5,
        color: ROOF_COLORS[hashCoordinates(motif.cell, world.worldSeed, 0x88a1) % ROOF_COLORS.length],
      });
    } else if (motif.type === 'arch') {
      const x = motif.cell % world.width;
      const z = Math.floor(motif.cell / world.width);
      const position = cellPosition(x, z, world);
      const horizontal = DIRECTIONS[motif.direction].x !== 0;
      const archRoof = orientGableFootprint(horizontal ? 0.96 : 0.42, horizontal ? 0.42 : 0.96);
      const y = world.heights[motif.cell] + 0.82;
      const color = componentColors.get(architecture.stacks[motif.from].componentId) ?? WALL_COLORS[0];
      modules.bodies.push({
        x: position.x,
        y,
        z: position.z,
        sx: horizontal ? CELL_SIZE * 1.1 : CELL_SIZE * 0.42,
        sy: 0.22,
        sz: horizontal ? CELL_SIZE * 0.42 : CELL_SIZE * 1.1,
        color,
        tag: 'lane-arch',
      });
      modules.gableRoofs.push({
        x: position.x,
        y: y + 0.2,
        z: position.z,
        sx: archRoof.localWidth * CELL_SIZE,
        sy: 0.2,
        sz: archRoof.localDepth * CELL_SIZE,
        ry: archRoof.quarterTurns * Math.PI * 0.5,
        color: ROOF_COLORS[hashCoordinates(motif.cell, world.worldSeed, 0x1a81) % ROOF_COLORS.length],
        tag: 'lane-arch-roof',
      });
    } else if (motif.type === 'courtyard') {
      const x = motif.cell % world.width;
      const z = Math.floor(motif.cell / world.width);
      const position = cellPosition(x, z, world);
      const ground = world.heights[motif.cell];
      decoratedCells.add(motif.cell);
      const rotation = Math.floor(hashUnit(x, z, world.worldSeed ^ 0x52a1) * 4);
      const plantOffsets = [
        rotateOffset(-CELL_SIZE * 0.34, -CELL_SIZE * 0.34, rotation),
        rotateOffset(CELL_SIZE * 0.34, CELL_SIZE * 0.34, rotation),
      ];
      for (let plant = 0; plant < plantOffsets.length; plant += 1) {
        const offset = plantOffsets[plant];
        modules.leaves.push({ x: position.x + offset.x, y: ground + 0.18, z: position.z + offset.z, sx: 0.34, sy: 0.32, sz: 0.34, color: plant === 0 ? 0x699f63 : 0x86aa60, tag: 'courtyard-plant' });
      }
      modules.wood.push({ x: position.x, y: ground + 0.22, z: position.z, sx: 0.32, sy: 0.08, sz: 0.32, ry: rotation * Math.PI * 0.5, color: 0x9b6b48, tag: 'courtyard-table' });
      modules.trunks.push({ x: position.x, y: ground + 0.11, z: position.z, sx: 0.07, sy: 0.22, sz: 0.07, color: 0x76513c, tag: 'courtyard-table-leg' });
      const benchOffset = rotateOffset(0, CELL_SIZE * 0.38, rotation);
      modules.wood.push({ x: position.x + benchOffset.x, y: ground + 0.16, z: position.z + benchOffset.z, sx: 0.42, sy: 0.08, sz: 0.14, ry: rotation * Math.PI * 0.5, color: 0x956545, tag: 'courtyard-bench' });
    } else if (motif.type === 'retaining') {
      const stack = architecture.stacks[motif.stack];
      const direction = DIRECTIONS[motif.direction];
      const position = cellPosition(stack.x, stack.z, world);
      const angle = motif.direction * Math.PI * 0.5;
      const height = Math.min(stack.floors * BUILDING_FLOOR_HEIGHT, stack.cliffLevels[motif.direction] * TERRAIN_LEVEL_HEIGHT);
      modules.bodies.push({
        x: position.x + direction.x * CELL_SIZE * 0.45,
        y: world.heights[stack.cell] + height * 0.5,
        z: position.z + direction.z * CELL_SIZE * 0.45,
        sx: CELL_SIZE * 0.88,
        sy: height,
        sz: 0.14,
        ry: angle,
        color: 0x77766d,
      });
    } else {
      const stack = architecture.stacks[motif.stack];
      const position = cellPosition(stack.x, stack.z, world);
      const top = world.heights[stack.cell] + stack.floors * BUILDING_FLOOR_HEIGHT + 0.72;
      modules.trunks.push({ x: position.x, y: top, z: position.z, sx: 0.04, sy: 0.82, sz: 0.04, color: 0x6a4938 });
      modules.cloth.push({
        x: position.x + 0.18,
        y: top + 0.22,
        z: position.z,
        sx: 0.36,
        sy: 0.2,
        sz: 0.035,
        color: TOOL_COLORS[stack.kind],
        tag: 'tower-pennant',
        motionKind: 'pennant',
        motionPhase: hashUnit(stack.cell, stack.floors, world.worldSeed ^ 0x5a17),
      });
    }
  }

  const marketSquareSlots = new Map<number, number>();
  for (const directive of neighborhoods.directives) {
    if (directive.purpose !== 'square' || directive.districtKind !== 'market') continue;
    const slot = marketSquareSlots.get(directive.ownerSeedId) ?? 0;
    if (slot < 2) addMarketSquareProps(modules, features, directive, world, slot);
    marketSquareSlots.set(directive.ownerSeedId, slot + 1);
  }

  for (const seed of intent.seeds) {
    if (seed.kind !== 'harbor' || seed.landmark === false) continue;
    const position = cellPosition(seed.x, seed.z, world);
    addHarborPier(modules, features, seed, position.x, position.z, world);
  }

  for (let z = 0; z < world.height; z += 1) {
    for (let x = 0; x < world.width; x += 1) {
      const index = cellIndex(x, z, world.width);
      if (!world.land[index] || occupiedCells.has(index) || decoratedCells.has(index)) continue;
      const position = cellPosition(x, z, world);
      const ground = world.heights[index];
      const role = world.roles[index] as CellRole;
      if (role === CellRole.Trees || role === CellRole.Garden) {
        addGreenery(modules, role, x, z, position.x, position.z, ground, world.worldSeed);
      } else if (role === CellRole.Rock) {
        addRocks(modules, x, z, position.x, position.z, ground, world.worldSeed);
      } else if (role === CellRole.Dock) {
        addCellDock(modules, world, x, z, position.x, position.z, ground);
      }
    }
  }

  return {
    architecture,
    paths: compilePaths(world, intent, neighborhoods, occupiedCells),
    modules,
    features,
    picks: compilePicks(world, intent, architecture, features, contextualPicks),
  };
}

export function visualPlanHash(plan: VisualPlan): number {
  let hash = 2166136261;
  const buckets = [plan.paths, plan.picks, ...Object.values(plan.modules)];
  for (const bucket of buckets) {
    hash = Math.imul(hash ^ bucket.length, 16777619) >>> 0;
    for (const item of bucket) {
      for (const value of [item.x, item.y, item.z, item.sx, item.sy, item.sz, item.rx ?? 0, item.ry ?? 0, item.rz ?? 0, item.color ?? 0]) {
        hash = Math.imul(hash ^ Math.round(value * 10000), 16777619) >>> 0;
      }
      for (const character of item.tag ?? '') hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
      for (const character of item.motionKind ?? '') hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
      hash = Math.imul(hash ^ Math.round((item.motionPhase ?? 0) * 10000), 16777619) >>> 0;
      hash = Math.imul(hash ^ (item.ownerCell ?? -1), 16777619) >>> 0;
    }
  }
  for (const feature of plan.features) {
    for (const character of feature.type) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
    hash = Math.imul(hash ^ feature.cell ^ feature.ownerSeedId, 16777619) >>> 0;
  }
  for (const pick of plan.picks) hash = Math.imul(hash ^ pick.targetCell, 16777619) >>> 0;
  return hash;
}
