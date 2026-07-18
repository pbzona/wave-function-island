import { hashCoordinates } from './random';
import {
  contextUnitCount,
  groupBuildings,
  type BuildingCluster,
  type HarborFrontage,
} from './building-clusters';
import {
  CellRole,
  TerrainType,
  cellIndex,
  seedRole,
  type SeedKind,
  type SemanticSeed,
} from './types';

const DIRECTIONS = [
  { x: 0, z: 1 },
  { x: 1, z: 0 },
  { x: 0, z: -1 },
  { x: -1, z: 0 },
] as const;

export const NEIGHBORHOOD_RADII: Record<SeedKind, number> = {
  home: 2.6,
  market: 3.1,
  harbor: 2.8,
  tower: 2.4,
};

export type NeighborhoodPurpose =
  | 'garden'
  | 'square'
  | 'dock'
  | 'rock'
  | 'grove';

export interface NeighborhoodDirective {
  cell: number;
  clusterId: number;
  ownerSeedId: number;
  districtKind: SeedKind;
  role: CellRole;
  frontageDirection: number;
  purpose: NeighborhoodPurpose;
}

export interface NeighborhoodPlan {
  ownerByCell: Int32Array;
  directives: NeighborhoodDirective[];
  directiveByCell: Map<number, NeighborhoodDirective>;
}

export interface NeighborhoodInput {
  width: number;
  height: number;
  worldSeed: number;
  land: Uint8Array;
  terrainLevels: Uint8Array;
  terrain: Uint8Array;
  routeMask: Uint8Array;
  harborAccessMask: Uint8Array;
  seeds: readonly SemanticSeed[];
}

interface Candidate {
  cell: number;
  frontageDirection: number;
  distance: number;
  hash: number;
}

function rolesConflict(a: CellRole, b: CellRole): boolean {
  return (
    (a === CellRole.Garden && (b === CellRole.Warehouse || b === CellRole.Dock))
    || (b === CellRole.Garden && (a === CellRole.Warehouse || a === CellRole.Dock))
    || (a === CellRole.Trees && (b === CellRole.Plaza || b === CellRole.Shop || b === CellRole.Dock))
    || (b === CellRole.Trees && (a === CellRole.Plaza || a === CellRole.Shop || a === CellRole.Dock))
    || (a === CellRole.Rock && (b === CellRole.Plaza || b === CellRole.Shop))
    || (b === CellRole.Rock && (a === CellRole.Plaza || a === CellRole.Shop))
    || (a === CellRole.Home && (b === CellRole.Warehouse || b === CellRole.Dock))
    || (b === CellRole.Home && (a === CellRole.Warehouse || a === CellRole.Dock))
    || (a === CellRole.Plaza && (b === CellRole.Warehouse || b === CellRole.Dock))
    || (b === CellRole.Plaza && (a === CellRole.Warehouse || a === CellRole.Dock))
  );
}

function isCoastal(cell: number, input: NeighborhoodInput): boolean {
  const x = cell % input.width;
  const z = Math.floor(cell / input.width);
  return DIRECTIONS.some((direction) => {
    const nx = x + direction.x;
    const nz = z + direction.z;
    return nx < 0 || nz < 0 || nx >= input.width || nz >= input.height
      || input.land[cellIndex(nx, nz, input.width)] === 0;
  });
}

function directionToward(cell: number, targets: ReadonlySet<number>, input: NeighborhoodInput): number {
  const x = cell % input.width;
  const z = Math.floor(cell / input.width);
  for (let direction = 0; direction < DIRECTIONS.length; direction += 1) {
    const step = DIRECTIONS[direction];
    const nx = x + step.x;
    const nz = z + step.z;
    if (nx < 0 || nz < 0 || nx >= input.width || nz >= input.height) continue;
    if (targets.has(cellIndex(nx, nz, input.width))) return direction;
  }
  return -1;
}

function assignDistricts(input: NeighborhoodInput, plan: NeighborhoodPlan, clusters: readonly BuildingCluster[]): void {
  const bestScores = new Float32Array(input.width * input.height);
  bestScores.fill(Number.POSITIVE_INFINITY);
  for (const cluster of clusters) {
    const radius = NEIGHBORHOOD_RADII[cluster.kind];
    const minimumX = Math.max(0, Math.floor(Math.min(...cluster.members.map((member) => member.x)) - radius));
    const maximumX = Math.min(input.width - 1, Math.ceil(Math.max(...cluster.members.map((member) => member.x)) + radius));
    const minimumZ = Math.max(0, Math.floor(Math.min(...cluster.members.map((member) => member.z)) - radius));
    const maximumZ = Math.min(input.height - 1, Math.ceil(Math.max(...cluster.members.map((member) => member.z)) + radius));
    for (let z = minimumZ; z <= maximumZ; z += 1) {
      for (let x = minimumX; x <= maximumX; x += 1) {
        const cell = cellIndex(x, z, input.width);
        if (!input.land[cell] || input.terrainLevels[cell] > 0) continue;
        const distance = Math.min(...cluster.members.map((member) => Math.hypot(x - member.x, z - member.z)));
        if (distance > radius) continue;
        const score = distance / radius;
        if (score > bestScores[cell] + 0.0001) continue;
        if (Math.abs(score - bestScores[cell]) < 0.0001 && plan.ownerByCell[cell] < cluster.id) continue;
        bestScores[cell] = score;
        plan.ownerByCell[cell] = cluster.id;
      }
    }
  }
}

function reserveDirective(plan: NeighborhoodPlan, directive: NeighborhoodDirective, input: NeighborhoodInput): boolean {
  const x = directive.cell % input.width;
  const z = Math.floor(directive.cell / input.width);
  for (const direction of DIRECTIONS) {
    const nx = x + direction.x;
    const nz = z + direction.z;
    if (nx < 0 || nz < 0 || nx >= input.width || nz >= input.height) continue;
    const neighbor = plan.directiveByCell.get(cellIndex(nx, nz, input.width));
    if (neighbor && rolesConflict(directive.role, neighbor.role)) return false;
    const neighborSeed = input.seeds.find((seed) => seed.x === nx && seed.z === nz);
    if (neighborSeed && rolesConflict(directive.role, seedRole(neighborSeed))) return false;
  }
  plan.directives.push(directive);
  plan.directiveByCell.set(directive.cell, directive);
  return true;
}

function findCandidates(
  cluster: BuildingCluster,
  role: CellRole,
  frontageTargets: ReadonlySet<number>,
  plan: NeighborhoodPlan,
  input: NeighborhoodInput,
  salt: number,
  requireFrontage = true,
): Candidate[] {
  const seedCells = new Set(input.seeds.map((item) => cellIndex(item.x, item.z, input.width)));
  const radius = NEIGHBORHOOD_RADII[cluster.kind];
  const candidates: Candidate[] = [];
  const minimumX = Math.max(0, Math.floor(Math.min(...cluster.members.map((member) => member.x)) - radius));
  const maximumX = Math.min(input.width - 1, Math.ceil(Math.max(...cluster.members.map((member) => member.x)) + radius));
  const minimumZ = Math.max(0, Math.floor(Math.min(...cluster.members.map((member) => member.z)) - radius));
  const maximumZ = Math.min(input.height - 1, Math.ceil(Math.max(...cluster.members.map((member) => member.z)) + radius));
  for (let z = minimumZ; z <= maximumZ; z += 1) {
    for (let x = minimumX; x <= maximumX; x += 1) {
      const cell = cellIndex(x, z, input.width);
      if (
        plan.ownerByCell[cell] !== cluster.id
        || !input.land[cell]
        || input.terrainLevels[cell] > 0
        || input.harborAccessMask[cell]
        || seedCells.has(cell)
        || plan.directiveByCell.has(cell)
      ) continue;
      if (role !== CellRole.Plaza && input.routeMask[cell]) continue;
      if ((role === CellRole.Garden || role === CellRole.Trees) && input.terrain[cell] === TerrainType.Beach) continue;
      if (role === CellRole.Dock && !isCoastal(cell, input)) continue;
      const frontageDirection = directionToward(cell, frontageTargets, input);
      if (requireFrontage && frontageDirection < 0) continue;
      const distance = Math.min(...cluster.members.map((member) => Math.hypot(x - member.x, z - member.z)));
      candidates.push({
        cell,
        frontageDirection: frontageDirection >= 0 ? frontageDirection : cluster.focal.rotation % DIRECTIONS.length,
        distance,
        hash: hashCoordinates(cell, cluster.id, input.worldSeed ^ salt),
      });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.hash - b.hash || a.cell - b.cell);
  return candidates;
}

function reserveCandidate(
  cluster: BuildingCluster,
  role: CellRole,
  purpose: NeighborhoodPurpose,
  frontageTargets: ReadonlySet<number>,
  plan: NeighborhoodPlan,
  input: NeighborhoodInput,
  salt: number,
): NeighborhoodDirective | undefined {
  const withFrontage = findCandidates(cluster, role, frontageTargets, plan, input, salt);
  const fallback = findCandidates(cluster, role, frontageTargets, plan, input, salt, false);
  const visited = new Set<number>();
  for (const candidate of [...withFrontage, ...fallback]) {
    if (visited.has(candidate.cell)) continue;
    visited.add(candidate.cell);
    const directive: NeighborhoodDirective = {
      cell: candidate.cell,
      clusterId: cluster.id,
      ownerSeedId: cluster.focal.id,
      districtKind: cluster.kind,
      role,
      frontageDirection: candidate.frontageDirection,
      purpose,
    };
    if (reserveDirective(plan, directive, input)) return directive;
  }
  return undefined;
}

function adjacentCells(cell: number, input: NeighborhoodInput): Set<number> {
  const cells = new Set<number>();
  const x = cell % input.width;
  const z = Math.floor(cell / input.width);
  for (const direction of DIRECTIONS) {
    const nx = x + direction.x;
    const nz = z + direction.z;
    if (nx >= 0 && nz >= 0 && nx < input.width && nz < input.height) cells.add(cellIndex(nx, nz, input.width));
  }
  return cells;
}

function routeCells(input: NeighborhoodInput): Set<number> {
  const cells = new Set<number>();
  for (let cell = 0; cell < input.routeMask.length; cell += 1) {
    if (input.routeMask[cell]) cells.add(cell);
  }
  return cells;
}

function planMarket(cluster: BuildingCluster, plan: NeighborhoodPlan, input: NeighborhoodInput, routes: ReadonlySet<number>): void {
  const seedCells = new Set(input.seeds.map((item) => cellIndex(item.x, item.z, input.width)));
  const clusterCells = new Set(cluster.members.map((member) => cellIndex(member.x, member.z, input.width)));
  const adjacent = [...new Set(cluster.members.flatMap((member) => [
    ...adjacentCells(cellIndex(member.x, member.z, input.width), input),
  ]))]
    .filter((cell) => plan.ownerByCell[cell] === cluster.id
      && input.land[cell]
      && input.terrainLevels[cell] === 0
      && !input.harborAccessMask[cell]
      && !seedCells.has(cell)
      && !plan.directiveByCell.has(cell))
    .sort((a, b) => {
      const aScore = Number(!routes.has(a));
      const bScore = Number(!routes.has(b));
      return aScore - bScore || hashCoordinates(a, cluster.id, input.worldSeed ^ 0x511a)
        - hashCoordinates(b, cluster.id, input.worldSeed ^ 0x511a);
    });
  const targetCount = contextUnitCount(cluster.members.length) * 2;
  let squareCount = 0;
  for (const cell of adjacent) {
    if (squareCount >= targetCount) break;
    const direction = directionToward(cell, clusterCells, input);
    const reserved = reserveDirective(plan, {
      cell,
      clusterId: cluster.id,
      ownerSeedId: cluster.focal.id,
      districtKind: cluster.kind,
      role: CellRole.Plaza,
      frontageDirection: direction,
      purpose: 'square',
    }, input);
    if (reserved) squareCount += 1;
  }
}

function planHome(cluster: BuildingCluster, plan: NeighborhoodPlan, input: NeighborhoodInput): void {
  const targets = new Set(cluster.members.map((member) => cellIndex(member.x, member.z, input.width)));
  for (let slot = 0; slot < contextUnitCount(cluster.members.length); slot += 1) {
    reserveCandidate(cluster, CellRole.Garden, 'garden', targets, plan, input, 0x845d ^ slot * 3571);
  }
}

function harborWaterTargets(frontage: HarborFrontage, input: NeighborhoodInput): Set<number> {
  const waterEdges = new Set<number>();
  const direction = DIRECTIONS[frontage.rotation];
  const tangent = { x: direction.z, z: -direction.x };
  for (const member of frontage.members) {
    for (let distance = 1; distance <= 3; distance += 1) {
      for (let side = -1; side <= 1; side += 1) {
        const x = member.x + direction.x * distance + tangent.x * side;
        const z = member.z + direction.z * distance + tangent.z * side;
        if (x < 0 || z < 0 || x >= input.width || z >= input.height) continue;
        const cell = cellIndex(x, z, input.width);
        if (!input.land[cell] && input.harborAccessMask[cell]) waterEdges.add(cell);
      }
    }
  }
  return waterEdges;
}

function planHarbor(
  cluster: BuildingCluster,
  frontages: readonly HarborFrontage[],
  plan: NeighborhoodPlan,
  input: NeighborhoodInput,
): void {
  for (const frontage of frontages.filter((item) => item.clusterId === cluster.id)) {
    const frontageCluster: BuildingCluster = {
      ...cluster,
      members: frontage.members,
      focal: frontage.focal,
    };
    const waterEdges = harborWaterTargets(frontage, input);
    for (let slot = 0; slot < contextUnitCount(frontage.members.length); slot += 1) {
      reserveCandidate(
        frontageCluster,
        CellRole.Dock,
        'dock',
        waterEdges,
        plan,
        input,
        0x2f61 ^ frontage.rotation * 7919 ^ slot * 3571,
      );
    }
  }
}

function planTower(cluster: BuildingCluster, plan: NeighborhoodPlan, input: NeighborhoodInput): void {
  const targets = new Set(cluster.members.map((member) => cellIndex(member.x, member.z, input.width)));
  for (let slot = 0; slot < contextUnitCount(cluster.members.length); slot += 1) {
    const rock = reserveCandidate(cluster, CellRole.Rock, 'rock', targets, plan, input, 0x6d13 ^ slot * 3571);
    if (rock) targets.add(rock.cell);
    reserveCandidate(cluster, CellRole.Trees, 'grove', targets, plan, input, 0x91c7 ^ slot * 6151);
  }
}

export function planNeighborhoods(input: NeighborhoodInput): NeighborhoodPlan {
  const count = input.width * input.height;
  const plan: NeighborhoodPlan = {
    ownerByCell: new Int32Array(count),
    directives: [],
    directiveByCell: new Map(),
  };
  plan.ownerByCell.fill(-1);
  const groups = groupBuildings(input.seeds);
  assignDistricts(input, plan, groups.clusters);
  const routes = routeCells(input);
  for (const cluster of groups.clusters) {
    if (cluster.kind === 'market') planMarket(cluster, plan, input, routes);
    else if (cluster.kind === 'home') planHome(cluster, plan, input);
    else if (cluster.kind === 'harbor') planHarbor(cluster, groups.harborFrontages, plan, input);
    else planTower(cluster, plan, input);
  }
  plan.directives.sort((a, b) => a.cell - b.cell);
  return plan;
}
