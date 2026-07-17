import { hashCoordinates } from './random';
import {
  CellRole,
  TerrainType,
  cellIndex,
  isLandmarkSeed,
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

const KIND_CODES: Record<SeedKind, number> = {
  home: 0,
  market: 1,
  harbor: 2,
  tower: 3,
};

const CODE_KINDS: SeedKind[] = ['home', 'market', 'harbor', 'tower'];

export const NEIGHBORHOOD_RADII: Record<SeedKind, number> = {
  home: 2.6,
  market: 3.1,
  harbor: 2.8,
  tower: 2.4,
};

export type NeighborhoodPurpose =
  | 'garden'
  | 'home'
  | 'square'
  | 'shop'
  | 'warehouse'
  | 'dock'
  | 'rock'
  | 'grove';

export interface NeighborhoodDirective {
  cell: number;
  ownerSeedId: number;
  districtKind: SeedKind;
  role: CellRole;
  frontageDirection: number;
  purpose: NeighborhoodPurpose;
}

export interface NeighborhoodPlan {
  ownerByCell: Int32Array;
  districtKindByCell: Int8Array;
  frontageByCell: Int8Array;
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
  suppressedInfill?: readonly number[];
}

interface Candidate {
  cell: number;
  frontageDirection: number;
  distance: number;
  hash: number;
}

function isBuildingRole(role: CellRole): boolean {
  return role === CellRole.Home || role === CellRole.Shop || role === CellRole.Warehouse;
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

function touchesRaisedTerrain(cell: number, input: NeighborhoodInput): boolean {
  const x = cell % input.width;
  const z = Math.floor(cell / input.width);
  return DIRECTIONS.some((direction) => {
    const nx = x + direction.x;
    const nz = z + direction.z;
    return nx >= 0
      && nz >= 0
      && nx < input.width
      && nz < input.height
      && input.terrainLevels[cellIndex(nx, nz, input.width)] > input.terrainLevels[cell];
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

function assignDistricts(input: NeighborhoodInput, plan: NeighborhoodPlan): void {
  const bestScores = new Float32Array(input.width * input.height);
  bestScores.fill(Number.POSITIVE_INFINITY);
  for (const seed of [...input.seeds].filter(isLandmarkSeed).sort((a, b) => a.id - b.id)) {
    const radius = NEIGHBORHOOD_RADII[seed.kind];
    const minimumX = Math.max(0, Math.floor(seed.x - radius));
    const maximumX = Math.min(input.width - 1, Math.ceil(seed.x + radius));
    const minimumZ = Math.max(0, Math.floor(seed.z - radius));
    const maximumZ = Math.min(input.height - 1, Math.ceil(seed.z + radius));
    for (let z = minimumZ; z <= maximumZ; z += 1) {
      for (let x = minimumX; x <= maximumX; x += 1) {
        const cell = cellIndex(x, z, input.width);
        if (!input.land[cell] || input.terrainLevels[cell] > 0) continue;
        const distance = Math.hypot(x - seed.x, z - seed.z);
        if (distance > radius) continue;
        const score = distance / radius;
        if (score > bestScores[cell] + 0.0001) continue;
        if (Math.abs(score - bestScores[cell]) < 0.0001 && plan.ownerByCell[cell] < seed.id) continue;
        bestScores[cell] = score;
        plan.ownerByCell[cell] = seed.id;
        plan.districtKindByCell[cell] = KIND_CODES[seed.kind];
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
  plan.frontageByCell[directive.cell] = directive.frontageDirection;
  return true;
}

function findCandidates(
  seed: SemanticSeed,
  role: CellRole,
  frontageTargets: ReadonlySet<number>,
  plan: NeighborhoodPlan,
  input: NeighborhoodInput,
  salt: number,
  requireFrontage = true,
): Candidate[] {
  const seedCells = new Set(input.seeds.map((item) => cellIndex(item.x, item.z, input.width)));
  const suppressed = new Set(input.suppressedInfill ?? []);
  const radius = NEIGHBORHOOD_RADII[seed.kind];
  const candidates: Candidate[] = [];
  for (let z = Math.max(0, Math.floor(seed.z - radius)); z <= Math.min(input.height - 1, Math.ceil(seed.z + radius)); z += 1) {
    for (let x = Math.max(0, Math.floor(seed.x - radius)); x <= Math.min(input.width - 1, Math.ceil(seed.x + radius)); x += 1) {
      const cell = cellIndex(x, z, input.width);
      if (
        plan.ownerByCell[cell] !== seed.id
        || !input.land[cell]
        || input.terrainLevels[cell] > 0
        || input.harborAccessMask[cell]
        || seedCells.has(cell)
        || suppressed.has(cell)
        || plan.directiveByCell.has(cell)
      ) continue;
      if (role !== CellRole.Plaza && input.routeMask[cell]) continue;
      if (isBuildingRole(role) && touchesRaisedTerrain(cell, input)) continue;
      if ((role === CellRole.Garden || role === CellRole.Trees) && input.terrain[cell] === TerrainType.Beach) continue;
      if (role === CellRole.Dock && !isCoastal(cell, input)) continue;
      const frontageDirection = directionToward(cell, frontageTargets, input);
      if (requireFrontage && frontageDirection < 0) continue;
      const distance = Math.hypot(x - seed.x, z - seed.z);
      candidates.push({
        cell,
        frontageDirection: frontageDirection >= 0 ? frontageDirection : seed.rotation % DIRECTIONS.length,
        distance,
        hash: hashCoordinates(cell, seed.id, input.worldSeed ^ salt),
      });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.hash - b.hash || a.cell - b.cell);
  return candidates;
}

function reserveCandidate(
  seed: SemanticSeed,
  role: CellRole,
  purpose: NeighborhoodPurpose,
  frontageTargets: ReadonlySet<number>,
  plan: NeighborhoodPlan,
  input: NeighborhoodInput,
  salt: number,
): NeighborhoodDirective | undefined {
  const withFrontage = findCandidates(seed, role, frontageTargets, plan, input, salt);
  const fallback = findCandidates(seed, role, frontageTargets, plan, input, salt, false);
  const visited = new Set<number>();
  for (const candidate of [...withFrontage, ...fallback]) {
    if (visited.has(candidate.cell)) continue;
    visited.add(candidate.cell);
    const directive: NeighborhoodDirective = {
      cell: candidate.cell,
      ownerSeedId: seed.id,
      districtKind: seed.kind,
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

function planMarket(seed: SemanticSeed, plan: NeighborhoodPlan, input: NeighborhoodInput, routes: ReadonlySet<number>): void {
  const seedCell = cellIndex(seed.x, seed.z, input.width);
  const seedCells = new Set(input.seeds.map((item) => cellIndex(item.x, item.z, input.width)));
  const suppressed = new Set(input.suppressedInfill ?? []);
  const adjacent = [...adjacentCells(seedCell, input)]
    .filter((cell) => plan.ownerByCell[cell] === seed.id
      && input.land[cell]
      && input.terrainLevels[cell] === 0
      && !touchesRaisedTerrain(cell, input)
      && !input.harborAccessMask[cell]
      && !seedCells.has(cell)
      && !suppressed.has(cell)
      && !plan.directiveByCell.has(cell))
    .sort((a, b) => {
      const aDirection = directionToward(seedCell, new Set([a]), input);
      const bDirection = directionToward(seedCell, new Set([b]), input);
      const aScore = Number(!routes.has(a)) * 2 + Number(aDirection !== seed.rotation % DIRECTIONS.length);
      const bScore = Number(!routes.has(b)) * 2 + Number(bDirection !== seed.rotation % DIRECTIONS.length);
      return aScore - bScore || hashCoordinates(a, seed.id, input.worldSeed ^ 0x511a)
        - hashCoordinates(b, seed.id, input.worldSeed ^ 0x511a);
    });
  const squareCells = new Set<number>();
  for (const cell of adjacent) {
    if (squareCells.size >= 2) break;
    const direction = directionToward(cell, new Set([seedCell]), input);
    const reserved = reserveDirective(plan, {
      cell,
      ownerSeedId: seed.id,
      districtKind: seed.kind,
      role: CellRole.Plaza,
      frontageDirection: direction,
      purpose: 'square',
    }, input);
    if (reserved) squareCells.add(cell);
  }
  if (squareCells.size === 0) for (const route of routes) squareCells.add(route);
  reserveCandidate(seed, CellRole.Shop, 'shop', squareCells, plan, input, 0x72b1);
}

function planHome(seed: SemanticSeed, plan: NeighborhoodPlan, input: NeighborhoodInput, routes: ReadonlySet<number>): void {
  const home = reserveCandidate(seed, CellRole.Home, 'home', routes, plan, input, 0x192f);
  const targets = new Set<number>([cellIndex(seed.x, seed.z, input.width)]);
  if (home) targets.add(home.cell);
  reserveCandidate(seed, CellRole.Garden, 'garden', targets, plan, input, 0x845d);
}

function planHarbor(seed: SemanticSeed, plan: NeighborhoodPlan, input: NeighborhoodInput, routes: ReadonlySet<number>): void {
  reserveCandidate(seed, CellRole.Warehouse, 'warehouse', routes, plan, input, 0xa913);
  const waterEdges = new Set<number>();
  for (let cell = 0; cell < input.land.length; cell += 1) {
    if (!input.land[cell] && input.harborAccessMask[cell]) waterEdges.add(cell);
  }
  reserveCandidate(seed, CellRole.Dock, 'dock', waterEdges, plan, input, 0x2f61);
}

function planTower(seed: SemanticSeed, plan: NeighborhoodPlan, input: NeighborhoodInput): void {
  const seedCell = cellIndex(seed.x, seed.z, input.width);
  const targets = new Set<number>([seedCell]);
  const rock = reserveCandidate(seed, CellRole.Rock, 'rock', targets, plan, input, 0x6d13);
  if (rock) targets.add(rock.cell);
  reserveCandidate(seed, CellRole.Trees, 'grove', targets, plan, input, 0x91c7);
}

export function planNeighborhoods(input: NeighborhoodInput): NeighborhoodPlan {
  const count = input.width * input.height;
  const plan: NeighborhoodPlan = {
    ownerByCell: new Int32Array(count),
    districtKindByCell: new Int8Array(count),
    frontageByCell: new Int8Array(count),
    directives: [],
    directiveByCell: new Map(),
  };
  plan.ownerByCell.fill(-1);
  plan.districtKindByCell.fill(-1);
  plan.frontageByCell.fill(-1);
  assignDistricts(input, plan);
  const routes = routeCells(input);
  for (const seed of [...input.seeds].filter(isLandmarkSeed).sort((a, b) => a.id - b.id)) {
    if (seed.kind === 'market') planMarket(seed, plan, input, routes);
    else if (seed.kind === 'home') planHome(seed, plan, input, routes);
    else if (seed.kind === 'harbor') planHarbor(seed, plan, input, routes);
    else planTower(seed, plan, input);
  }
  plan.directives.sort((a, b) => a.cell - b.cell);
  return plan;
}

export function districtKindAt(plan: NeighborhoodPlan, cell: number): SeedKind | undefined {
  const code = plan.districtKindByCell[cell];
  return code >= 0 ? CODE_KINDS[code] : undefined;
}
