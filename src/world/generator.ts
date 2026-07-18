import { hashCoordinates, hashUnit, valueNoise2D } from './random';
import { NEIGHBORHOOD_RADII, planNeighborhoods, type NeighborhoodPlan } from './neighborhoods';
import { solveSettlement, type SettlementInfluences } from './wfc';
import {
  BASE_LAND_HEIGHT,
  GRID_SIZE,
  TERRAIN_LEVEL_HEIGHT,
  TerrainType,
  cellIndex,
  isLandmarkSeed,
  type SeedKind,
  type SemanticSeed,
  type WorldIntent,
  type WorldSnapshot,
} from './types';

interface SeedProfile {
  radius: number;
  density: number;
  civic: number;
  harbor: number;
  rock: number;
  green: number;
  path: number;
}

interface GridPoint {
  x: number;
  z: number;
}

interface RouteLink {
  from: GridPoint;
  to: GridPoint;
  seed: number;
}

interface RoutePlan {
  links: RouteLink[];
  points: GridPoint[];
}

const SEED_PROFILES: Record<SeedKind, SeedProfile> = {
  home: { radius: 2.35, density: 0.82, civic: 0.04, harbor: 0, rock: 0, green: 0.82, path: 0.4 },
  market: { radius: 2.9, density: 1, civic: 1.35, harbor: 0, rock: 0, green: 0.12, path: 1.05 },
  harbor: { radius: 2.6, density: 0.48, civic: 0.12, harbor: 1.5, rock: 0.2, green: 0, path: 0.78 },
  tower: { radius: 2.2, density: -0.5, civic: 0, harbor: 0, rock: 1.5, green: 0.24, path: 0.48 },
};

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function smoothFalloff(distance: number, radius: number): number {
  const value = clamp(1 - distance / radius, 0, 1);
  return value * value * (3 - 2 * value);
}

function raisedCellsCreateNarrowPassage(raisedCells: ReadonlySet<number>, width: number, height: number): boolean {
  const raisedAt = (x: number, z: number): boolean => (
    x >= 0 && z >= 0 && x < width && z < height && raisedCells.has(cellIndex(x, z, width))
  );
  for (let z = 1; z < height - 1; z += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (raisedAt(x, z)) continue;
      if ((raisedAt(x - 1, z) && raisedAt(x + 1, z)) || (raisedAt(x, z - 1) && raisedAt(x, z + 1))) {
        return true;
      }
    }
  }
  for (let z = 0; z < height - 1; z += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const northWest = raisedAt(x, z);
      const northEast = raisedAt(x + 1, z);
      const southWest = raisedAt(x, z + 1);
      const southEast = raisedAt(x + 1, z + 1);
      if ((northWest && southEast && !northEast && !southWest) || (northEast && southWest && !northWest && !southEast)) {
        return true;
      }
    }
  }
  return false;
}

export function hasNarrowTerrainPassage(
  terrainLevels: Uint8Array,
  width: number,
  height: number,
  minimumLevel = 1,
): boolean {
  const raisedCells = new Set<number>();
  for (let index = 0; index < terrainLevels.length; index += 1) {
    if (terrainLevels[index] >= minimumLevel) raisedCells.add(index);
  }
  return raisedCellsCreateNarrowPassage(raisedCells, width, height);
}

function groundRemainsConnected(baseLand: Uint8Array, raisedCells: Set<number>, width: number, height: number): boolean {
  let start = -1;
  let groundCount = 0;
  for (let index = 0; index < baseLand.length; index += 1) {
    if (!baseLand[index] || raisedCells.has(index)) continue;
    groundCount += 1;
    if (start < 0) start = index;
  }
  if (start < 0 || groundCount < 12) return false;
  const visited = new Uint8Array(baseLand.length);
  const queue = new Int32Array(baseLand.length);
  let queueStart = 0;
  let queueEnd = 1;
  let reached = 0;
  queue[0] = start;
  visited[start] = 1;
  while (queueStart < queueEnd) {
    const current = queue[queueStart];
    queueStart += 1;
    reached += 1;
    const x = current % width;
    const z = Math.floor(current / width);
    for (const direction of DIRECTIONS) {
      const nx = x + direction.x;
      const nz = z + direction.z;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
      const neighbor = cellIndex(nx, nz, width);
      if (!baseLand[neighbor] || raisedCells.has(neighbor) || visited[neighbor]) continue;
      visited[neighbor] = 1;
      queue[queueEnd] = neighbor;
      queueEnd += 1;
    }
  }
  return reached === groundCount;
}

function generateTerrainLevels(
  baseLand: Uint8Array,
  blockedCells: ReadonlySet<number>,
  width: number,
  height: number,
  worldSeed: number,
): Uint8Array {
  const levels = new Uint8Array(width * height);
  const centerX = (width - 1) / 2;
  const centerZ = (height - 1) / 2;
  const clusters: Set<number>[] = [];
  const occupied = new Set<number>();

  const isNearOccupied = (index: number): boolean => {
    if (occupied.has(index)) return true;
    const x = index % width;
    const z = Math.floor(index / width);
    return DIRECTIONS.some((direction) => occupied.has(cellIndex(x + direction.x, z + direction.z, width)));
  };

  const growCluster = (
    anchor: number,
    allowed: ReadonlySet<number>,
    targetSize: number,
    salt: number,
  ): Set<number> => {
    const selected = new Set<number>([anchor]);
    while (selected.size < targetSize) {
      const frontier = new Set<number>();
      for (const current of selected) {
        const x = current % width;
        const z = Math.floor(current / width);
        for (const direction of DIRECTIONS) {
          const neighbor = cellIndex(x + direction.x, z + direction.z, width);
          if (allowed.has(neighbor) && !selected.has(neighbor) && !isNearOccupied(neighbor)) frontier.add(neighbor);
        }
      }
      if (frontier.size === 0) break;
      const next = [...frontier].sort(
        (a, b) => hashCoordinates(a, worldSeed ^ salt ^ selected.size * 7919, 0x29d3)
          - hashCoordinates(b, worldSeed ^ salt ^ selected.size * 7919, 0x29d3),
      )[0];
      selected.add(next);
    }
    return selected;
  };

  const baseCandidates = new Set<number>();
  for (let z = 1; z < height - 1; z += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = cellIndex(x, z, width);
      if (!baseLand[index] || blockedCells.has(index) || Math.hypot(x - centerX, z - centerZ) < 1.4) continue;
      const landNeighbors = DIRECTIONS.filter(
        (direction) => baseLand[cellIndex(x + direction.x, z + direction.z, width)] !== 0,
      ).length;
      if (landNeighbors >= 2) baseCandidates.add(index);
    }
  }

  for (let feature = 0; feature < 2; feature += 1) {
    const anchors = [...baseCandidates]
      .filter((index) => !isNearOccupied(index))
      .sort((a, b) => hashCoordinates(a, worldSeed ^ feature * 3571, 0x7135)
        - hashCoordinates(b, worldSeed ^ feature * 3571, 0x7135));
    let accepted: Set<number> | undefined;
    for (const anchor of anchors) {
      const targetSize = 3 + Math.floor(hashUnit(worldSeed, feature, 0xa731) * 4);
      const candidate = growCluster(anchor, baseCandidates, targetSize, feature * 101);
      const combined = new Set([...occupied, ...candidate]);
      if (
        candidate.size >= 3
        && groundRemainsConnected(baseLand, combined, width, height)
        && !raisedCellsCreateNarrowPassage(combined, width, height)
      ) {
        accepted = candidate;
        break;
      }
    }
    if (!accepted) continue;
    clusters.push(accepted);
    for (const index of accepted) occupied.add(index);
  }

  const latentCandidates = new Set<number>();
  for (let z = 2; z < height - 2; z += 1) {
    for (let x = 2; x < width - 2; x += 1) {
      const index = cellIndex(x, z, width);
      const distance = Math.hypot(x - centerX, z - centerZ);
      if (distance >= 5 && distance <= 16 && !blockedCells.has(index)) latentCandidates.add(index);
    }
  }
  for (let feature = 0; feature < 6; feature += 1) {
    const anchors = [...latentCandidates]
      .filter((index) => !isNearOccupied(index))
      .sort((a, b) => hashCoordinates(a, worldSeed ^ feature * 6151, 0xb159)
        - hashCoordinates(b, worldSeed ^ feature * 6151, 0xb159));
    let accepted: Set<number> | undefined;
    for (const anchor of anchors) {
      const targetSize = 3 + Math.floor(hashUnit(worldSeed, feature, 0xf31d) * 5);
      const candidate = growCluster(anchor, latentCandidates, targetSize, 0x7000 + feature * 131);
      const combined = new Set([...occupied, ...candidate]);
      if (candidate.size >= 3 && !raisedCellsCreateNarrowPassage(combined, width, height)) {
        accepted = candidate;
        break;
      }
    }
    if (!accepted) continue;
    clusters.push(accepted);
    for (const index of accepted) occupied.add(index);
  }

  for (let clusterIndex = 0; clusterIndex < clusters.length; clusterIndex += 1) {
    const cluster = clusters[clusterIndex];
    for (const index of cluster) levels[index] = 1;
    if (hashUnit(worldSeed, clusterIndex, 0x993d) >= 0.3) continue;
    const targetTopSize = Math.min(cluster.size, 1 + Math.floor(hashUnit(worldSeed, clusterIndex, 0x44af) * 2));
    const first = [...cluster].sort((a, b) => hashCoordinates(a, worldSeed ^ clusterIndex, 0x1bc7)
      - hashCoordinates(b, worldSeed ^ clusterIndex, 0x1bc7))[0];
    const top = new Set<number>([first]);
    while (top.size < targetTopSize) {
      const frontier = new Set<number>();
      for (const current of top) {
        const x = current % width;
        const z = Math.floor(current / width);
        for (const direction of DIRECTIONS) {
          const neighbor = cellIndex(x + direction.x, z + direction.z, width);
          if (cluster.has(neighbor) && !top.has(neighbor)) frontier.add(neighbor);
        }
      }
      if (frontier.size === 0) break;
      const next = [...frontier].sort((a, b) => hashCoordinates(a, worldSeed ^ top.size * 3571, 0x7ca1)
        - hashCoordinates(b, worldSeed ^ top.size * 3571, 0x7ca1))[0];
      top.add(next);
    }
    for (const index of top) levels[index] = 2;
  }
  return levels;
}

function buildManhattanRoute(from: GridPoint, to: GridPoint, seed: number): GridPoint[] {
  let x = from.x;
  let z = from.z;
  const points: GridPoint[] = [{ x, z }];
  let guard = GRID_SIZE * 2;
  while ((x !== to.x || z !== to.z) && guard > 0) {
    guard -= 1;
    const canMoveX = x !== to.x;
    const canMoveZ = z !== to.z;
    if (canMoveX && canMoveZ) {
      const xDistance = Math.abs(to.x - x);
      const zDistance = Math.abs(to.z - z);
      const bias = xDistance / (xDistance + zDistance);
      if (hashUnit(x, z, seed + guard) < bias) x += Math.sign(to.x - x);
      else z += Math.sign(to.z - z);
    } else if (canMoveX) {
      x += Math.sign(to.x - x);
    } else if (canMoveZ) {
      z += Math.sign(to.z - z);
    }
    points.push({ x, z });
  }
  return points;
}

function nearestTargets(seed: SemanticSeed, previous: readonly SemanticSeed[], center: GridPoint): GridPoint[] {
  const candidates: GridPoint[] = [center, ...previous.map(({ x, z }) => ({ x, z }))];
  candidates.sort((a, b) => Math.hypot(seed.x - a.x, seed.z - a.z) - Math.hypot(seed.x - b.x, seed.z - b.z));
  return seed.kind === 'market' && candidates.length > 1 ? candidates.slice(0, 2) : candidates.slice(0, 1);
}

function buildRoutePlan(seeds: readonly SemanticSeed[], center: GridPoint, worldSeed: number): RoutePlan {
  const routeKeys = new Set<string>();
  const links: RouteLink[] = [];
  const sortedSeeds = [...seeds].sort((a, b) => a.id - b.id);
  const previous: SemanticSeed[] = [];
  for (const seed of sortedSeeds) {
    for (const target of nearestTargets(seed, previous, center)) {
      const routeSeed = worldSeed ^ seed.id ^ target.x * 31 ^ target.z * 131;
      const route = buildManhattanRoute(seed, target, routeSeed);
      links.push({ from: { x: seed.x, z: seed.z }, to: target, seed: routeSeed });
      for (const point of route) routeKeys.add(`${point.x},${point.z}`);
    }
    previous.push(seed);
  }
  const points = [...routeKeys].map((key) => {
    const [x, z] = key.split(',').map(Number);
    return { x, z };
  });
  return { links, points };
}

function buildLandRoute(
  link: RouteLink,
  land: Uint8Array,
  terrainLevels: Uint8Array,
  width: number,
  height: number,
): GridPoint[] {
  const count = width * height;
  const start = cellIndex(link.from.x, link.from.z, width);
  const target = cellIndex(link.to.x, link.to.z, width);
  const parent = new Int32Array(count);
  parent.fill(-2);
  parent[start] = -1;
  const queue = new Int32Array(count);
  let queueStart = 0;
  let queueEnd = 0;
  queue[queueEnd] = start;
  queueEnd += 1;
  const directionOffset = Math.floor(hashUnit(link.from.x, link.from.z, link.seed) * DIRECTIONS.length);

  while (queueStart < queueEnd && parent[target] === -2) {
    const current = queue[queueStart];
    queueStart += 1;
    const x = current % width;
    const z = Math.floor(current / width);
    for (let step = 0; step < DIRECTIONS.length; step += 1) {
      const direction = DIRECTIONS[(step + directionOffset) % DIRECTIONS.length];
      const nx = x + direction.x;
      const nz = z + direction.z;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
      const neighbor = cellIndex(nx, nz, width);
      if (!land[neighbor] || terrainLevels[neighbor] > 0 || parent[neighbor] !== -2) continue;
      parent[neighbor] = current;
      queue[queueEnd] = neighbor;
      queueEnd += 1;
    }
  }

  if (parent[target] === -2) {
    return buildManhattanRoute(link.from, link.to, link.seed).filter((point) => {
      const index = cellIndex(point.x, point.z, width);
      return land[index] && terrainLevels[index] === 0;
    });
  }

  const route: GridPoint[] = [];
  let current = target;
  while (current >= 0) {
    route.push({ x: current % width, z: Math.floor(current / width) });
    current = parent[current];
  }
  return route.reverse();
}

function rebuildRoutesOnLand(
  plan: RoutePlan,
  land: Uint8Array,
  terrainLevels: Uint8Array,
  width: number,
  height: number,
): GridPoint[] {
  const routeKeys = new Set<string>();
  for (const link of plan.links) {
    for (const point of buildLandRoute(link, land, terrainLevels, width, height)) routeKeys.add(`${point.x},${point.z}`);
  }
  return [...routeKeys].map((key) => {
    const [x, z] = key.split(',').map(Number);
    return { x, z };
  });
}

function hasSeedAt(seeds: readonly SemanticSeed[], x: number, z: number): boolean {
  return seeds.some((seed) => seed.x === x && seed.z === z);
}

function applyHarborCarving(
  land: Uint8Array,
  terrainLevels: Uint8Array,
  harborAccessMask: Uint8Array,
  seeds: readonly SemanticSeed[],
  width: number,
  height: number,
): void {
  for (const seed of seeds) {
    if (seed.kind !== 'harbor' || !isLandmarkSeed(seed)) continue;
    const direction = DIRECTIONS[seed.rotation % DIRECTIONS.length];
    for (let z = Math.max(0, seed.z - 3); z <= Math.min(height - 1, seed.z + 3); z += 1) {
      for (let x = Math.max(0, seed.x - 3); x <= Math.min(width - 1, seed.x + 3); x += 1) {
        if (hasSeedAt(seeds, x, z)) continue;
        const dx = x - seed.x;
        const dz = z - seed.z;
        const along = dx * direction.x + dz * direction.z;
        const sideways = Math.abs(dx * direction.z - dz * direction.x);
        if (along >= 0.75 && along <= 2.6 && sideways <= 1.45 - along * 0.18) {
          const index = cellIndex(x, z, width);
          if (terrainLevels[index] > 0) continue;
          land[index] = 0;
          harborAccessMask[index] = 1;
        }
      }
    }
    land[cellIndex(seed.x, seed.z, width)] = 1;
  }
}

interface HeapEntry {
  cell: number;
  cost: number;
}

function pushHeap(heap: HeapEntry[], entry: HeapEntry): void {
  heap.push(entry);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = Math.floor((index - 1) / 2);
    if (heap[parent].cost <= entry.cost) break;
    heap[index] = heap[parent];
    index = parent;
  }
  heap[index] = entry;
}

function popHeap(heap: HeapEntry[]): HeapEntry | undefined {
  if (heap.length === 0) return undefined;
  const root = heap[0];
  const last = heap.pop();
  if (!last || heap.length === 0) return root;
  let index = 0;
  while (true) {
    const left = index * 2 + 1;
    const right = left + 1;
    if (left >= heap.length) break;
    const child = right < heap.length && heap[right].cost < heap[left].cost ? right : left;
    if (heap[child].cost >= last.cost) break;
    heap[index] = heap[child];
    index = child;
  }
  heap[index] = last;
  return root;
}

function oceanConnectedWater(land: Uint8Array, width: number, height: number): Uint8Array {
  const ocean = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let queueStart = 0;
  let queueEnd = 0;
  const enqueue = (x: number, z: number): void => {
    const index = cellIndex(x, z, width);
    if (land[index] || ocean[index]) return;
    ocean[index] = 1;
    queue[queueEnd] = index;
    queueEnd += 1;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let z = 1; z < height - 1; z += 1) {
    enqueue(0, z);
    enqueue(width - 1, z);
  }
  while (queueStart < queueEnd) {
    const current = queue[queueStart];
    queueStart += 1;
    const x = current % width;
    const z = Math.floor(current / width);
    for (const direction of DIRECTIONS) {
      const nx = x + direction.x;
      const nz = z + direction.z;
      if (nx >= 0 && nz >= 0 && nx < width && nz < height) enqueue(nx, nz);
    }
  }
  return ocean;
}

function ensureHarborOceanAccess(
  land: Uint8Array,
  terrainLevels: Uint8Array,
  harborAccessMask: Uint8Array,
  seeds: readonly SemanticSeed[],
  width: number,
  height: number,
): void {
  const seedCells = new Set(seeds.map((seed) => cellIndex(seed.x, seed.z, width)));
  for (const harbor of seeds) {
    if (harbor.kind !== 'harbor' || !isLandmarkSeed(harbor)) continue;
    const direction = DIRECTIONS[harbor.rotation % DIRECTIONS.length];
    const frontX = harbor.x + direction.x;
    const frontZ = harbor.z + direction.z;
    if (frontX < 0 || frontZ < 0 || frontX >= width || frontZ >= height) continue;
    const start = cellIndex(frontX, frontZ, width);
    if (seedCells.has(start) || terrainLevels[start] > 0) continue;
    land[start] = 0;
    harborAccessMask[start] = 1;
    const ocean = oceanConnectedWater(land, width, height);
    if (ocean[start]) continue;

    const count = width * height;
    const distances = new Float32Array(count);
    distances.fill(Number.POSITIVE_INFINITY);
    const parent = new Int32Array(count);
    parent.fill(-1);
    const heap: HeapEntry[] = [];
    distances[start] = 0;
    pushHeap(heap, { cell: start, cost: 0 });
    let goal = -1;
    const left = { x: -direction.z, z: direction.x };
    const orderedDirections = [direction, left, { x: -left.x, z: -left.z }, { x: -direction.x, z: -direction.z }];

    while (heap.length > 0) {
      const entry = popHeap(heap);
      if (!entry || entry.cost !== distances[entry.cell]) continue;
      if (ocean[entry.cell]) {
        goal = entry.cell;
        break;
      }
      const x = entry.cell % width;
      const z = Math.floor(entry.cell / width);
      for (const step of orderedDirections) {
        const nx = x + step.x;
        const nz = z + step.z;
        if (nx < 0 || nz < 0 || nx >= width || nz >= height) continue;
        const neighbor = cellIndex(nx, nz, width);
        if (seedCells.has(neighbor) || terrainLevels[neighbor] > 0) continue;
        const forwardStep = step.x * direction.x + step.z * direction.z;
        const along = (nx - harbor.x) * direction.x + (nz - harbor.z) * direction.z;
        const movementPenalty = forwardStep < 0 ? 5 : forwardStep === 0 ? 1 : 0;
        const behindPenalty = along < 1 ? 8 : 0;
        const nextCost = entry.cost + (land[neighbor] ? 16 : 1) + movementPenalty + behindPenalty;
        if (nextCost >= distances[neighbor]) continue;
        distances[neighbor] = nextCost;
        parent[neighbor] = entry.cell;
        pushHeap(heap, { cell: neighbor, cost: nextCost });
      }
    }

    let current = goal;
    while (current >= 0 && current !== start) {
      if (land[current]) {
        land[current] = 0;
        harborAccessMask[current] = 1;
      }
      current = parent[current];
    }
  }
}

interface CandidateLayers {
  land: Uint8Array;
  terrainLevels: Uint8Array;
  heights: Float32Array;
  terrain: Uint8Array;
  routeMask: Uint8Array;
  harborAccessMask: Uint8Array;
}

function sameSeed(a: SemanticSeed | undefined, b: SemanticSeed | undefined): boolean {
  return Boolean(
    a
    && b
    && a.id === b.id
    && a.kind === b.kind
    && a.x === b.x
    && a.z === b.z
    && a.rotation === b.rotation
    && isLandmarkSeed(a) === isLandmarkSeed(b),
  );
}

function canReusePrevious(intent: WorldIntent, previousWorld?: WorldSnapshot, previousIntent?: WorldIntent): previousWorld is WorldSnapshot {
  return Boolean(
    previousWorld
    && previousIntent
    && previousWorld.worldSeed === intent.worldSeed
    && previousIntent.worldSeed === intent.worldSeed
    && previousWorld.width === GRID_SIZE
    && previousWorld.height === GRID_SIZE,
  );
}

function previousHarborsAreRetained(intent: WorldIntent, previousIntent?: WorldIntent): boolean {
  if (!previousIntent) return false;
  const currentById = new Map(intent.seeds.map((seed) => [seed.id, seed]));
  return previousIntent.seeds
    .filter((seed) => seed.kind === 'harbor' && isLandmarkSeed(seed))
    .every((seed) => sameSeed(seed, currentById.get(seed.id)));
}

function createChangedMask(
  intent: WorldIntent,
  previousIntent: WorldIntent | undefined,
  previousWorld: WorldSnapshot | undefined,
  layers: CandidateLayers,
  neighborhoods: NeighborhoodPlan,
  previousNeighborhoods?: NeighborhoodPlan,
): Uint8Array {
  const count = GRID_SIZE * GRID_SIZE;
  const changed = new Uint8Array(count);
  if (!canReusePrevious(intent, previousWorld, previousIntent)) {
    changed.fill(1);
    return changed;
  }

  const previousById = new Map(previousIntent?.seeds.map((seed) => [seed.id, seed]));
  const currentById = new Map(intent.seeds.map((seed) => [seed.id, seed]));
  const changedSeeds: SemanticSeed[] = [];
  for (const seed of intent.seeds) {
    if (!sameSeed(seed, previousById.get(seed.id))) changedSeeds.push(seed);
  }
  for (const seed of previousIntent?.seeds ?? []) {
    if (!sameSeed(seed, currentById.get(seed.id))) changedSeeds.push(seed);
  }

  for (const seed of changedSeeds) {
    const radius = Math.max(SEED_PROFILES[seed.kind].radius, NEIGHBORHOOD_RADII[seed.kind]) + 1.35;
    const minimumX = Math.max(0, Math.floor(seed.x - radius));
    const maximumX = Math.min(GRID_SIZE - 1, Math.ceil(seed.x + radius));
    const minimumZ = Math.max(0, Math.floor(seed.z - radius));
    const maximumZ = Math.min(GRID_SIZE - 1, Math.ceil(seed.z + radius));
    for (let z = minimumZ; z <= maximumZ; z += 1) {
      for (let x = minimumX; x <= maximumX; x += 1) {
        if (Math.hypot(x - seed.x, z - seed.z) <= radius) changed[cellIndex(x, z, GRID_SIZE)] = 1;
      }
    }
  }

  const previousSuppressed = new Set(previousIntent?.suppressedInfill ?? []);
  const currentSuppressed = new Set(intent.suppressedInfill ?? []);
  for (const index of new Set([...previousSuppressed, ...currentSuppressed])) {
    if (previousSuppressed.has(index) === currentSuppressed.has(index)) continue;
    const x = index % GRID_SIZE;
    const z = Math.floor(index / GRID_SIZE);
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx < GRID_SIZE && nz < GRID_SIZE) changed[cellIndex(nx, nz, GRID_SIZE)] = 1;
      }
    }
  }

  if (previousNeighborhoods) {
    for (let index = 0; index < count; index += 1) {
      const current = neighborhoods.directiveByCell.get(index);
      const previous = previousNeighborhoods.directiveByCell.get(index);
      if (
        current?.ownerSeedId === previous?.ownerSeedId
        && current?.role === previous?.role
        && current?.frontageDirection === previous?.frontageDirection
        && current?.purpose === previous?.purpose
      ) continue;
      changed[index] = 1;
    }
  }

  for (let index = 0; index < count; index += 1) {
    if (
      layers.land[index] !== previousWorld.land[index]
      || layers.terrainLevels[index] !== previousWorld.terrainLevels[index]
      || layers.terrain[index] !== previousWorld.terrain[index]
      || layers.routeMask[index] !== previousWorld.routeMask[index]
      || layers.harborAccessMask[index] !== previousWorld.harborAccessMask[index]
      || Math.abs(layers.heights[index] - previousWorld.heights[index]) > 0.02
    ) {
      changed[index] = 1;
    }
  }

  const expanded = changed.slice();
  for (let z = 0; z < GRID_SIZE; z += 1) {
    for (let x = 0; x < GRID_SIZE; x += 1) {
      const index = cellIndex(x, z, GRID_SIZE);
      if (!changed[index]) continue;
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const nz = z + dz;
          if (nx >= 0 && nz >= 0 && nx < GRID_SIZE && nz < GRID_SIZE) expanded[cellIndex(nx, nz, GRID_SIZE)] = 1;
        }
      }
    }
  }
  return expanded;
}

function freezeUnchangedLayers(changedMask: Uint8Array, previousWorld: WorldSnapshot, layers: CandidateLayers): void {
  for (let index = 0; index < changedMask.length; index += 1) {
    if (changedMask[index]) continue;
    layers.land[index] = previousWorld.land[index];
    layers.terrainLevels[index] = previousWorld.terrainLevels[index];
    layers.heights[index] = previousWorld.heights[index];
    layers.terrain[index] = previousWorld.terrain[index];
    layers.routeMask[index] = previousWorld.routeMask[index];
    layers.harborAccessMask[index] = previousWorld.harborAccessMask[index];
  }
}

function calculateInfluences(
  width: number,
  height: number,
  seeds: readonly SemanticSeed[],
  routes: readonly GridPoint[],
): SettlementInfluences {
  const count = width * height;
  const influences: SettlementInfluences = {
    density: new Float32Array(count),
    civic: new Float32Array(count),
    harbor: new Float32Array(count),
    rock: new Float32Array(count),
    green: new Float32Array(count),
    path: new Float32Array(count),
  };

  for (let z = 0; z < height; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = cellIndex(x, z, width);
      for (const seed of seeds) {
        if (!isLandmarkSeed(seed)) continue;
        const profile = SEED_PROFILES[seed.kind];
        const influence = smoothFalloff(Math.hypot(x - seed.x, z - seed.z), profile.radius + 0.9);
        influences.density[index] += profile.density * influence;
        influences.civic[index] += profile.civic * influence;
        influences.harbor[index] += profile.harbor * influence;
        influences.rock[index] += profile.rock * influence;
        influences.green[index] += profile.green * influence;
        influences.path[index] += profile.path * influence;
      }
      let routeDistance = Number.POSITIVE_INFINITY;
      for (const route of routes) routeDistance = Math.min(routeDistance, Math.hypot(x - route.x, z - route.z));
      if (routeDistance < 2.5) influences.path[index] += smoothFalloff(routeDistance, 2.5) * 1.3;
      influences.density[index] = clamp(influences.density[index], 0, 2.4);
      influences.civic[index] = clamp(influences.civic[index], 0, 2.2);
      influences.harbor[index] = clamp(influences.harbor[index], 0, 2.2);
      influences.rock[index] = clamp(influences.rock[index], 0, 2.3);
      influences.green[index] = clamp(influences.green[index], 0, 2.2);
      influences.path[index] = clamp(influences.path[index], 0, 2.4);
    }
  }
  return influences;
}

export function generateWorld(intent: WorldIntent, previousWorld?: WorldSnapshot, previousIntent?: WorldIntent): WorldSnapshot {
  const width = GRID_SIZE;
  const height = GRID_SIZE;
  const count = width * height;
  const center = { x: Math.floor(width / 2), z: Math.floor(height / 2) };
  const landmarkSeeds = intent.seeds.filter(isLandmarkSeed);
  const routePlan = buildRoutePlan(landmarkSeeds, center, intent.worldSeed);
  const terrainRoutePoints = routePlan.points;

  const baseLand = new Uint8Array(count);
  const land = new Uint8Array(count);
  const heights = new Float32Array(count);
  const terrain = new Uint8Array(count);
  const harborAccessMask = new Uint8Array(count);

  for (let z = 0; z < height; z += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = cellIndex(x, z, width);
      const centerDistance = Math.hypot(x - center.x, z - center.z);
      const broadNoise = valueNoise2D(x * 0.29, z * 0.29, intent.worldSeed);
      const detailNoise = valueNoise2D(x * 0.73, z * 0.73, intent.worldSeed ^ 0x51f2a43d);
      const baseScore = 4.25 - centerDistance + broadNoise * 0.9 + detailNoise * 0.22;
      baseLand[index] = baseScore > 0 ? 1 : 0;
      let score = baseScore;

      for (const seed of intent.seeds) {
        if (!isLandmarkSeed(seed)) continue;
        const profile = SEED_PROFILES[seed.kind];
        const direction = DIRECTIONS[seed.rotation % DIRECTIONS.length];
        const centerShift = seed.kind === 'harbor' ? 0.8 : 0;
        const sourceX = seed.x - direction.x * centerShift;
        const sourceZ = seed.z - direction.z * centerShift;
        const distance = Math.hypot(x - sourceX, z - sourceZ);
        const seedNoise = valueNoise2D(x * 0.52, z * 0.52, intent.worldSeed ^ seed.id * 7919);
        score = Math.max(score, profile.radius - distance + seedNoise * 0.42);
      }

      for (const route of terrainRoutePoints) {
        const routeDistance = Math.hypot(x - route.x, z - route.z);
        score = Math.max(score, 1.3 - routeDistance + broadNoise * 0.18);
      }
      land[index] = score > 0 ? 1 : 0;
    }
  }

  const blockedTerrainCells = new Set(intent.seeds.map((seed) => cellIndex(seed.x, seed.z, width)));
  for (const seed of landmarkSeeds) {
    if (seed.kind !== 'harbor') continue;
    const direction = DIRECTIONS[seed.rotation % DIRECTIONS.length];
    const perpendicular = { x: -direction.z, z: direction.x };
    for (let distance = 1; distance <= 3; distance += 1) {
      for (let side = -1; side <= 1; side += 1) {
        const x = seed.x + direction.x * distance + perpendicular.x * side;
        const z = seed.z + direction.z * distance + perpendicular.z * side;
        if (x >= 0 && z >= 0 && x < width && z < height) blockedTerrainCells.add(cellIndex(x, z, width));
      }
    }
  }
  const terrainLevels = generateTerrainLevels(baseLand, blockedTerrainCells, width, height, intent.worldSeed);
  if (canReusePrevious(intent, previousWorld, previousIntent)) {
    for (let index = 0; index < count; index += 1) {
      if (previousWorld.land[index] && !previousWorld.harborAccessMask[index]) land[index] = 1;
    }
  }
  for (const seed of intent.seeds) land[cellIndex(seed.x, seed.z, width)] = 1;
  applyHarborCarving(land, terrainLevels, harborAccessMask, intent.seeds, width, height);
  if (canReusePrevious(intent, previousWorld, previousIntent) && previousHarborsAreRetained(intent, previousIntent)) {
    for (let index = 0; index < count; index += 1) {
      if (!previousWorld.harborAccessMask[index]) continue;
      const x = index % width;
      const z = Math.floor(index / width);
      if (hasSeedAt(intent.seeds, x, z) || terrainLevels[index] > 0) continue;
      land[index] = 0;
      harborAccessMask[index] = 1;
    }
  }
  ensureHarborOceanAccess(land, terrainLevels, harborAccessMask, intent.seeds, width, height);
  const routePoints = rebuildRoutesOnLand(routePlan, land, terrainLevels, width, height);
  const routeMask = new Uint8Array(count);
  for (const point of routePoints) routeMask[cellIndex(point.x, point.z, width)] = 1;
  const influences = calculateInfluences(width, height, intent.seeds, routePoints);

  for (let index = 0; index < count; index += 1) {
    if (!land[index]) {
      terrain[index] = TerrainType.Water;
      continue;
    }
    heights[index] = BASE_LAND_HEIGHT + terrainLevels[index] * TERRAIN_LEVEL_HEIGHT;
    const x = index % width;
    const z = Math.floor(index / width);
    let coastal = false;
    for (const direction of DIRECTIONS) {
      const nx = x + direction.x;
      const nz = z + direction.z;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height || !land[cellIndex(nx, nz, width)]) coastal = true;
    }
    if (influences.rock[index] > 0.7 || terrainLevels[index] > 1) terrain[index] = TerrainType.Rock;
    else if (coastal && terrainLevels[index] === 0) terrain[index] = TerrainType.Beach;
    else terrain[index] = TerrainType.Grass;
  }

  const layers = { land, terrainLevels, heights, terrain, routeMask, harborAccessMask };
  const neighborhoodInput = {
    width,
    height,
    worldSeed: intent.worldSeed,
    land,
    terrainLevels,
    terrain,
    routeMask,
    harborAccessMask,
    seeds: intent.seeds,
    suppressedInfill: intent.suppressedInfill,
  };
  const candidateNeighborhoods = planNeighborhoods(neighborhoodInput);
  let previousNeighborhoods: NeighborhoodPlan | undefined;
  if (previousWorld && previousIntent && canReusePrevious(intent, previousWorld, previousIntent)) {
    previousNeighborhoods = planNeighborhoods({
      width: previousWorld.width,
      height: previousWorld.height,
      worldSeed: previousWorld.worldSeed,
      land: previousWorld.land,
      terrainLevels: previousWorld.terrainLevels,
      terrain: previousWorld.terrain,
      routeMask: previousWorld.routeMask,
      harborAccessMask: previousWorld.harborAccessMask,
      seeds: previousIntent.seeds,
      suppressedInfill: previousIntent.suppressedInfill,
    });
  }
  const changedMask = createChangedMask(
    intent,
    previousIntent,
    previousWorld,
    layers,
    candidateNeighborhoods,
    previousNeighborhoods,
  );
  const reusePrevious = canReusePrevious(intent, previousWorld, previousIntent);
  if (reusePrevious) freezeUnchangedLayers(changedMask, previousWorld, layers);
  const neighborhoods = planNeighborhoods({
    width,
    height,
    worldSeed: intent.worldSeed,
    land,
    terrainLevels,
    terrain,
    routeMask,
    harborAccessMask,
    seeds: intent.seeds,
    suppressedInfill: intent.suppressedInfill,
  });
  const settlement = solveSettlement({
    width,
    height,
    worldSeed: intent.worldSeed,
    land,
    terrainLevels,
    terrain,
    routeMask,
    seeds: intent.seeds,
    influences,
    neighborhoods,
    suppressedInfill: intent.suppressedInfill,
    mutableMask: changedMask,
    fixedRoles: reusePrevious ? previousWorld.roles : undefined,
  });

  return {
    width,
    height,
    worldSeed: intent.worldSeed,
    land,
    terrainLevels,
    heights,
    terrain,
    roles: settlement.roles,
    routeMask,
    harborAccessMask,
    changedMask,
    collapseOrder: settlement.collapseOrder,
    trace: settlement.trace,
  };
}

export function worldHash(world: WorldSnapshot): number {
  let hash = hashCoordinates(world.width, world.height, world.worldSeed);
  for (let index = 0; index < world.land.length; index += 1) {
    hash = Math.imul(
      hash
        ^ world.land[index]
        ^ (world.terrainLevels[index] << 2)
        ^ (world.roles[index] << 4)
        ^ (world.terrain[index] << 8)
        ^ (world.routeMask[index] << 12)
        ^ (world.harborAccessMask[index] << 13)
        ^ (world.changedMask[index] << 14),
      16777619,
    ) >>> 0;
    hash = Math.imul(hash ^ Math.round(world.heights[index] * 100), 16777619) >>> 0;
    hash = Math.imul(hash ^ (world.collapseOrder[index] + 1), 16777619) >>> 0;
  }
  for (const event of world.trace) {
    hash = Math.imul(hash ^ event.cell ^ (event.state << 12) ^ event.candidateMask, 16777619) >>> 0;
    hash = Math.imul(hash ^ event.domainSize ^ (event.forced ? 0x5bd1e995 : 0), 16777619) >>> 0;
  }
  return hash >>> 0;
}
