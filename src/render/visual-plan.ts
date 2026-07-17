import {
  BUILDING_FLOOR_HEIGHT,
  compileArchitecture,
  orientGableFootprint,
  type ArchitecturePlan,
} from '../world/architecture';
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
}

export interface VisualPlan {
  architecture: ArchitecturePlan;
  paths: InstanceSpec[];
  modules: ModuleBuckets;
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

function compilePaths(world: WorldSnapshot, intent: WorldIntent): InstanceSpec[] {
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
        items.push({ x: position.x, y: elevation, z: position.z, sx: CELL_SIZE * 0.86, sy: 0.045, sz: CELL_SIZE * 0.86 });
        continue;
      }
      if (world.roles[index] !== CellRole.Path) continue;
      items.push({ x: position.x, y: elevation, z: position.z, sx: CELL_SIZE * 0.43, sy: 0.045, sz: CELL_SIZE * 0.43 });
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
        });
      }
    }
  }
  return items;
}

function addHarborPier(modules: ModuleBuckets, landmark: SemanticSeed, x: number, z: number): void {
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
  const architecture = compileArchitecture(world, intent);
  const occupiedCells = new Set(architecture.stacks.map((stack) => stack.cell));
  const componentSizes = new Map(architecture.components.map((component) => [component.id, component.stacks.length]));
  const componentColors = new Map(
    architecture.components.map((component) => [
      component.id,
      WALL_COLORS[hashCoordinates(component.id, world.worldSeed, 0x61a7) % WALL_COLORS.length],
    ]),
  );

  for (const stack of architecture.stacks) {
    const position = cellPosition(stack.x, stack.z, world);
    const ground = world.heights[stack.cell];
    const bodyHeight = stack.floors * BUILDING_FLOOR_HEIGHT;
    const componentSize = componentSizes.get(stack.componentId) ?? 1;
    const color = stack.kind === 'tower' ? 0xd5caa9 : componentColors.get(stack.componentId) ?? WALL_COLORS[0];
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
    const body = {
      x: position.x + (cliffWest - cliffEast) * inset * 0.5,
      y: ground + bodyHeight / 2,
      z: position.z + (cliffNorth - cliffSouth) * inset * 0.5,
      sx: CELL_SIZE - (cliffEast + cliffWest) * inset,
      sy: bodyHeight,
      sz: CELL_SIZE - (cliffSouth + cliffNorth) * inset,
      color,
    };
    if (stack.kind === 'tower' && componentSize === 1) modules.towerBodies.push(body);
    else modules.bodies.push(body);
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
    const top = ground + roof.floors * BUILDING_FLOOR_HEIGHT;
    const roofHeight = roof.kind === 'tower' ? 0.72 : roof.kind === 'market' ? 0.46 : 0.4;
    const roofColor = roof.kind === 'harbor'
      ? 0x46797a
      : roof.kind === 'market'
        ? 0xc9564d
        : roof.kind === 'tower'
          ? 0x76516e
          : ROOF_COLORS[hashCoordinates(roof.componentId, roof.floors, world.worldSeed) % ROOF_COLORS.length];
    if (roof.kind === 'tower') {
      modules.towerRoofs.push({ x: centerX, y: top + roofHeight / 2, z: centerZ, sx: roofWorldWidth * 0.82, sy: roofHeight, sz: roofWorldDepth * 0.82, color: roofColor });
    } else if (
      (roof.kind === 'market' && roof.width === 1 && roof.depth === 1)
      || (roof.kind !== 'market' && roof.width === roof.depth && roof.width > 1 && roof.width <= 2)
    ) {
      modules.hipRoofs.push({ x: centerX, y: top + roofHeight / 2, z: centerZ, sx: roofWorldWidth, sy: roofHeight, sz: roofWorldDepth, color: roofColor });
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
      });
    }
    if (roof.kind === 'home' && roof.cells.length === 1) {
      modules.bodies.push({ x: centerX + CELL_SIZE * 0.24, y: top + roofHeight * 0.75, z: centerZ, sx: 0.13, sy: 0.5, sz: 0.15, color: 0x8a5d49 });
    }
  }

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
      const doorWidth = stack.kind === 'harbor' ? 0.38 : stack.kind === 'market' ? 0.28 : 0.2;
      modules.wood.push({ x: faceX, y: floorY + 0.23, z: faceZ, sx: doorWidth, sy: 0.46, sz: 0.055, ry: angle, color: 0x73503d });
      if (stack.kind === 'market') {
        modules.awnings.push({
          x: faceX + direction.x * 0.11,
          y: floorY + 0.55,
          z: faceZ + direction.z * 0.11,
          sx: CELL_SIZE * 0.76,
          sy: 0.08,
          sz: 0.26,
          ry: angle,
          color: TOOL_COLORS.market,
        });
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
    }
  }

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
    } else if (motif.type === 'courtyard') {
      const x = motif.cell % world.width;
      const z = Math.floor(motif.cell / world.width);
      const position = cellPosition(x, z, world);
      const ground = world.heights[motif.cell];
      for (const offset of [-0.22, 0.22]) {
        modules.leaves.push({ x: position.x + offset * CELL_SIZE, y: ground + 0.18, z: position.z - offset * CELL_SIZE * 0.6, sx: 0.34, sy: 0.32, sz: 0.34, color: offset < 0 ? 0x699f63 : 0x86aa60 });
      }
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
      modules.flags.push({ x: position.x + 0.18, y: top + 0.22, z: position.z, sx: 0.36, sy: 0.2, sz: 0.035, color: TOOL_COLORS[stack.kind] });
    }
  }

  for (const seed of intent.seeds) {
    if (seed.kind !== 'harbor' || seed.landmark === false) continue;
    const position = cellPosition(seed.x, seed.z, world);
    addHarborPier(modules, seed, position.x, position.z);
  }

  for (let z = 0; z < world.height; z += 1) {
    for (let x = 0; x < world.width; x += 1) {
      const index = cellIndex(x, z, world.width);
      if (!world.land[index] || occupiedCells.has(index)) continue;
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

  return { architecture, paths: compilePaths(world, intent), modules };
}

export function visualPlanHash(plan: VisualPlan): number {
  let hash = 2166136261;
  const buckets = [plan.paths, ...Object.values(plan.modules)];
  for (const bucket of buckets) {
    hash = Math.imul(hash ^ bucket.length, 16777619) >>> 0;
    for (const item of bucket) {
      for (const value of [item.x, item.y, item.z, item.sx, item.sy, item.sz, item.rx ?? 0, item.ry ?? 0, item.rz ?? 0, item.color ?? 0]) {
        hash = Math.imul(hash ^ Math.round(value * 10000), 16777619) >>> 0;
      }
    }
  }
  return hash;
}
