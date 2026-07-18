import { hashCoordinates, hashUnit } from './random';
import { groupBuildings } from './building-clusters';
import {
  CellRole,
  TERRAIN_LEVEL_HEIGHT,
  cellIndex,
  seedFloors,
  type SeedKind,
  type WorldIntent,
  type WorldSnapshot,
} from './types';

export const BUILDING_FLOOR_HEIGHT = 0.72;

export interface GableFootprint {
  localWidth: number;
  localDepth: number;
  quarterTurns: 0 | 1;
}

export function orientGableFootprint(worldWidth: number, worldDepth: number): GableFootprint {
  return worldWidth > worldDepth
    ? { localWidth: worldDepth, localDepth: worldWidth, quarterTurns: 1 }
    : { localWidth: worldWidth, localDepth: worldDepth, quarterTurns: 0 };
}

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

export interface ResolvedStack {
  id: string;
  seedId: number;
  cell: number;
  x: number;
  z: number;
  kind: SeedKind;
  floors: number;
  rotation: number;
  componentId: number;
  frontDirection: number;
  clusterId: number;
  isClusterFocal: boolean;
  cliffMask: number;
  terrainInsetMask: number;
  cliffLevels: [number, number, number, number];
}

export interface WallFace {
  stack: number;
  floor: number;
  direction: number;
}

export interface RoofRectangle {
  componentId: number;
  x: number;
  z: number;
  width: number;
  depth: number;
  floors: number;
  kind: SeedKind;
  cells: number[];
  terrainInsetMask: number;
}

export interface StructureComponent {
  id: number;
  stacks: number[];
}

export type ArchitectureMotif =
  | { type: 'balcony'; stack: number; floor: number; direction: number }
  | { type: 'bridge'; from: number; to: number; cell: number; direction: number }
  | { type: 'courtyard'; cell: number }
  | { type: 'retaining'; stack: number; direction: number }
  | { type: 'flag'; stack: number };

export interface ArchitecturePlan {
  stacks: ResolvedStack[];
  walls: WallFace[];
  roofs: RoofRectangle[];
  components: StructureComponent[];
  motifs: ArchitectureMotif[];
}

function resolveStacks(world: WorldSnapshot, intent: WorldIntent): ResolvedStack[] {
  const groups = groupBuildings(intent.seeds);
  const stacks: ResolvedStack[] = [];
  const ordered = [...intent.seeds].sort(
    (a, b) => cellIndex(a.x, a.z, world.width) - cellIndex(b.x, b.z, world.width) || a.id - b.id,
  );
  for (const seed of ordered) {
    if (seed.x < 0 || seed.z < 0 || seed.x >= world.width || seed.z >= world.height) continue;
    const cell = cellIndex(seed.x, seed.z, world.width);
    if (!world.land[cell] || world.terrainLevels[cell] > 0) continue;
    const cluster = groups.clusterBySeedId.get(seed.id);
    stacks.push({
      id: `user:${seed.id}`,
      seedId: seed.id,
      cell,
      x: seed.x,
      z: seed.z,
      kind: seed.kind,
      floors: seedFloors(seed),
      rotation: seed.rotation,
      componentId: -1,
      frontDirection: -1,
      clusterId: cluster?.id ?? seed.id,
      isClusterFocal: cluster?.focal.id === seed.id,
      cliffMask: 0,
      terrainInsetMask: 0,
      cliffLevels: [0, 0, 0, 0],
    });
  }
  return stacks;
}

function buildComponents(stacks: ResolvedStack[], width: number): StructureComponent[] {
  const stackByCell = new Map(stacks.map((stack, index) => [stack.cell, index]));
  const unvisited = new Set(stacks.map((_, index) => index));
  const components: StructureComponent[] = [];
  while (unvisited.size > 0) {
    const start = Math.min(...unvisited);
    const queue = [start];
    const members: number[] = [];
    unvisited.delete(start);
    while (queue.length > 0) {
      const stackIndex = queue.shift();
      if (stackIndex === undefined) break;
      members.push(stackIndex);
      const stack = stacks[stackIndex];
      for (const direction of DIRECTIONS) {
        const neighbor = stackByCell.get(cellIndex(stack.x + direction.x, stack.z + direction.z, width));
        if (neighbor === undefined || !unvisited.delete(neighbor)) continue;
        queue.push(neighbor);
      }
    }
    const id = Math.min(...members.map((index) => stacks[index].cell));
    for (const index of members) stacks[index].componentId = id;
    components.push({ id, stacks: members.sort((a, b) => stacks[a].cell - stacks[b].cell) });
  }
  return components.sort((a, b) => a.id - b.id);
}

function buildWalls(world: WorldSnapshot, stacks: ResolvedStack[]): WallFace[] {
  const width = world.width;
  const stackByCell = new Map(stacks.map((stack, index) => [stack.cell, index]));
  const walls: WallFace[] = [];
  for (let stackIndex = 0; stackIndex < stacks.length; stackIndex += 1) {
    const stack = stacks[stackIndex];
    const exposedGroundDirections: number[] = [];
    const pathDirections: number[] = [];
    for (let directionIndex = 0; directionIndex < DIRECTIONS.length; directionIndex += 1) {
      const direction = DIRECTIONS[directionIndex];
      const nx = stack.x + direction.x;
      const nz = stack.z + direction.z;
      if (nx < 0 || nz < 0 || nx >= world.width || nz >= world.height) continue;
      const neighborCell = cellIndex(nx, nz, width);
      if (world.land[neighborCell] && world.terrainLevels[neighborCell] > world.terrainLevels[stack.cell]) {
        stack.cliffMask |= 1 << directionIndex;
        stack.terrainInsetMask |= 1 << directionIndex;
        stack.cliffLevels[directionIndex] = world.terrainLevels[neighborCell] - world.terrainLevels[stack.cell];
      }
      if (
        world.roles[neighborCell] === CellRole.Path
        || world.roles[neighborCell] === CellRole.Plaza
        || world.routeMask[neighborCell]
      ) pathDirections.push(directionIndex);
    }
    for (let floor = 0; floor < stack.floors; floor += 1) {
      for (let directionIndex = 0; directionIndex < DIRECTIONS.length; directionIndex += 1) {
        if (stack.cliffLevels[directionIndex] * TERRAIN_LEVEL_HEIGHT > floor * BUILDING_FLOOR_HEIGHT + 0.2) continue;
        const direction = DIRECTIONS[directionIndex];
        const neighborIndex = stackByCell.get(cellIndex(stack.x + direction.x, stack.z + direction.z, width));
        const neighbor = neighborIndex === undefined ? undefined : stacks[neighborIndex];
        if (neighbor && neighbor.floors > floor) continue;
        walls.push({ stack: stackIndex, floor, direction: directionIndex });
        if (floor === 0) exposedGroundDirections.push(directionIndex);
      }
    }
    stack.frontDirection = pathDirections.find((direction) => exposedGroundDirections.includes(direction))
      ?? (exposedGroundDirections.includes(stack.rotation) ? stack.rotation : exposedGroundDirections[0] ?? stack.rotation);
  }
  return walls;
}

function shouldJoinRoof(a: ResolvedStack, b: ResolvedStack, worldSeed: number): boolean {
  if (a.kind === 'tower' || b.kind === 'tower' || a.floors !== b.floors) return false;
  if ((a.isClusterFocal && a.kind === 'market') || (b.isClusterFocal && b.kind === 'market')) return false;
  if (a.kind === b.kind) return true;
  const minimum = Math.min(a.cell, b.cell);
  const maximum = Math.max(a.cell, b.cell);
  return hashUnit(minimum, maximum, worldSeed ^ 0x91ac) > 0.38;
}

function partitionRoofGroup(group: number[], stacks: ResolvedStack[], componentId: number, worldWidth: number): RoofRectangle[] {
  const available = new Set(group.map((index) => stacks[index].cell));
  const stackByCell = new Map(group.map((index) => [stacks[index].cell, stacks[index]]));
  const rectangles: RoofRectangle[] = [];
  while (available.size > 0) {
    const start = [...available].sort((a, b) => a - b)[0];
    const startStack = stackByCell.get(start);
    if (!startStack) break;
    let maximumWidth = 1;
    while (
      startStack.x + maximumWidth < worldWidth
      && available.has(cellIndex(startStack.x + maximumWidth, startStack.z, worldWidth))
    ) maximumWidth += 1;
    let bestWidth = 1;
    let bestDepth = 1;
    let bestArea = 1;
    for (let width = 1; width <= maximumWidth; width += 1) {
      let depth = 1;
      while (true) {
        const z = startStack.z + depth;
        let complete = true;
        for (let xOffset = 0; xOffset < width; xOffset += 1) {
          const cell = cellIndex(startStack.x + xOffset, z, worldWidth);
          if (!available.has(cell)) {
            complete = false;
            break;
          }
        }
        if (!complete) break;
        depth += 1;
      }
      const area = width * depth;
      if (area > bestArea || (area === bestArea && width > bestWidth)) {
        bestArea = area;
        bestWidth = width;
        bestDepth = depth;
      }
    }
    const cells: number[] = [];
    const kinds = new Map<SeedKind, number>();
    let terrainInsetMask = 0;
    for (let dz = 0; dz < bestDepth; dz += 1) {
      for (let dx = 0; dx < bestWidth; dx += 1) {
        const cell = cellIndex(startStack.x + dx, startStack.z + dz, worldWidth);
        available.delete(cell);
        cells.push(cell);
        const stack = stackByCell.get(cell);
        if (stack) {
          kinds.set(stack.kind, (kinds.get(stack.kind) ?? 0) + 1);
          terrainInsetMask |= stack.terrainInsetMask;
        }
      }
    }
    const kind = [...kinds].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? startStack.kind;
    rectangles.push({
      componentId,
      x: startStack.x,
      z: startStack.z,
      width: bestWidth,
      depth: bestDepth,
      floors: startStack.floors,
      kind,
      cells,
      terrainInsetMask,
    });
  }
  return rectangles;
}

function buildRoofs(stacks: ResolvedStack[], components: StructureComponent[], width: number, worldSeed: number): RoofRectangle[] {
  const stackByCell = new Map(stacks.map((stack, index) => [stack.cell, index]));
  const roofs: RoofRectangle[] = [];
  for (const component of components) {
    const unvisited = new Set(component.stacks);
    while (unvisited.size > 0) {
      const start = Math.min(...unvisited);
      const queue = [start];
      const group: number[] = [];
      unvisited.delete(start);
      while (queue.length > 0) {
        const stackIndex = queue.shift();
        if (stackIndex === undefined) break;
        group.push(stackIndex);
        const stack = stacks[stackIndex];
        for (const direction of DIRECTIONS) {
          const neighborIndex = stackByCell.get(cellIndex(stack.x + direction.x, stack.z + direction.z, width));
          if (neighborIndex === undefined || !unvisited.has(neighborIndex)) continue;
          if (!shouldJoinRoof(stack, stacks[neighborIndex], worldSeed)) continue;
          unvisited.delete(neighborIndex);
          queue.push(neighborIndex);
        }
      }
      roofs.push(...partitionRoofGroup(group, stacks, component.id, width));
    }
  }
  return roofs;
}

function buildMotifs(
  world: WorldSnapshot,
  stacks: ResolvedStack[],
  walls: WallFace[],
): ArchitectureMotif[] {
  const motifs: ArchitectureMotif[] = [];
  const stackByCell = new Map(stacks.map((stack, index) => [stack.cell, index]));
  const balconyStacks = new Set<number>();
  for (let stackIndex = 0; stackIndex < stacks.length; stackIndex += 1) {
    for (let direction = 0; direction < DIRECTIONS.length; direction += 1) {
      if ((stacks[stackIndex].cliffMask & (1 << direction)) !== 0) {
        motifs.push({ type: 'retaining', stack: stackIndex, direction });
      }
    }
  }
  for (const wall of walls) {
    const stack = stacks[wall.stack];
    if (wall.floor < 1 || (stack.kind !== 'home' && stack.kind !== 'market') || balconyStacks.has(wall.stack)) continue;
    if (hashUnit(stack.cell, wall.floor * 4 + wall.direction, world.worldSeed ^ 0xb41c) < 0.72) continue;
    motifs.push({ type: 'balcony', stack: wall.stack, floor: wall.floor, direction: wall.direction });
    balconyStacks.add(wall.stack);
  }

  const occupiedSpanCells = new Set<number>();
  const bridgedStacks = new Set<number>();
  for (let stackIndex = 0; stackIndex < stacks.length; stackIndex += 1) {
    const stack = stacks[stackIndex];
    if (stack.kind === 'tower' && stack.isClusterFocal) motifs.push({ type: 'flag', stack: stackIndex });
    for (const directionIndex of [0, 1]) {
      const direction = DIRECTIONS[directionIndex];
      const middleX = stack.x + direction.x;
      const middleZ = stack.z + direction.z;
      const farX = stack.x + direction.x * 2;
      const farZ = stack.z + direction.z * 2;
      if (
        middleX < 0
        || middleZ < 0
        || middleX >= world.width
        || middleZ >= world.height
        || farX < 0
        || farZ < 0
        || farX >= world.width
        || farZ >= world.height
      ) continue;
      const farCell = cellIndex(farX, farZ, world.width);
      const farIndex = stackByCell.get(farCell);
      if (farIndex === undefined) continue;
      const middleCell = cellIndex(middleX, middleZ, world.width);
      if (occupiedSpanCells.has(middleCell)) continue;
      const role = world.roles[middleCell] as CellRole;
      if (role !== CellRole.Path && role !== CellRole.Plaza) continue;
      const bridgeVariation = hashUnit(
        Math.min(stack.cell, farCell),
        Math.max(stack.cell, farCell),
        world.worldSeed ^ 0x62c7,
      );
      if (
        stack.floors >= 2
        && stacks[farIndex].floors >= 2
        && !bridgedStacks.has(stackIndex)
        && !bridgedStacks.has(farIndex)
        && bridgeVariation > 0.68
      ) {
        motifs.push({ type: 'bridge', from: stackIndex, to: farIndex, cell: middleCell, direction: directionIndex });
        occupiedSpanCells.add(middleCell);
        bridgedStacks.add(stackIndex);
        bridgedStacks.add(farIndex);
      }
    }
  }

  for (let z = 1; z < world.height - 1; z += 1) {
    for (let x = 1; x < world.width - 1; x += 1) {
      const cell = cellIndex(x, z, world.width);
      if (!world.land[cell] || world.terrainLevels[cell] > 0 || stackByCell.has(cell)) continue;
      if (world.roles[cell] === CellRole.Path || world.roles[cell] === CellRole.Plaza) continue;
      const occupiedNeighbors = DIRECTIONS.filter(
        (direction) => stackByCell.has(cellIndex(x + direction.x, z + direction.z, world.width)),
      ).length;
      if (occupiedNeighbors >= 3) motifs.push({ type: 'courtyard', cell });
    }
  }
  return motifs;
}

export function compileArchitecture(
  world: WorldSnapshot,
  intent: WorldIntent,
): ArchitecturePlan {
  const stacks = resolveStacks(world, intent);
  const components = buildComponents(stacks, world.width);
  const walls = buildWalls(world, stacks);
  const roofs = buildRoofs(stacks, components, world.width, world.worldSeed);
  const motifs = buildMotifs(world, stacks, walls);
  return { stacks, walls, roofs, components, motifs };
}

export function architectureHash(plan: ArchitecturePlan): number {
  let hash = 2166136261;
  const kindCode: Record<SeedKind, number> = { home: 1, market: 2, harbor: 3, tower: 4 };
  for (const stack of plan.stacks) {
    hash = Math.imul(hash ^ hashCoordinates(stack.cell, stack.floors, stack.componentId), 16777619) >>> 0;
    hash = Math.imul(
      hash
        ^ kindCode[stack.kind]
        ^ (stack.clusterId << 4)
        ^ (stack.rotation << 8)
        ^ ((stack.frontDirection + 1) << 12)
        ^ (stack.cliffMask << 16)
        ^ (stack.terrainInsetMask << 20)
        ^ (stack.isClusterFocal ? 0x40000000 : 0),
      16777619,
    ) >>> 0;
    hash = Math.imul(
      hash
        ^ hashCoordinates(stack.clusterId, stack.seedId, 0x71ac),
      16777619,
    ) >>> 0;
    for (const level of stack.cliffLevels) hash = Math.imul(hash ^ level, 16777619) >>> 0;
  }
  for (const wall of plan.walls) hash = Math.imul(hash ^ wall.stack ^ (wall.floor << 8) ^ (wall.direction << 16), 16777619) >>> 0;
  for (const roof of plan.roofs) {
    hash = Math.imul(
      hash
        ^ roof.x
        ^ (roof.z << 6)
        ^ (roof.width << 12)
        ^ (roof.depth << 16)
        ^ (kindCode[roof.kind] << 20)
        ^ (roof.terrainInsetMask << 24),
      16777619,
    ) >>> 0;
  }
  for (const motif of plan.motifs) {
    for (const character of JSON.stringify(motif)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
  }
  return hash;
}
