import { hashUnit } from './random';
import type { NeighborhoodPlan } from './neighborhoods';
import { CellRole, TerrainType, isLandmarkSeed, seedRole, type SemanticSeed, type WfcTraceEvent } from './types';

const ROLE_COUNT = CellRole.Dock + 1;
const FIRST_ROLE = CellRole.Open;
const ALL_SETTLEMENT_ROLES = ((1 << ROLE_COUNT) - 1) & ~(1 << CellRole.Water);
const OPEN_MASK = 1 << CellRole.Open;
const PATH_MASK = 1 << CellRole.Path;
const BUILDING_MASK = (1 << CellRole.Home) | (1 << CellRole.Shop) | (1 << CellRole.Warehouse);

const DIRECTIONS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

export interface SettlementInfluences {
  density: Float32Array;
  civic: Float32Array;
  harbor: Float32Array;
  rock: Float32Array;
  green: Float32Array;
  path: Float32Array;
}

export interface SolveSettlementInput {
  width: number;
  height: number;
  worldSeed: number;
  land: Uint8Array;
  terrainLevels: Uint8Array;
  terrain: Uint8Array;
  routeMask: Uint8Array;
  seeds: SemanticSeed[];
  influences: SettlementInfluences;
  neighborhoods?: NeighborhoodPlan;
  suppressedInfill?: number[];
  mutableMask?: Uint8Array;
  fixedRoles?: Uint8Array;
}

export interface SolveSettlementOutput {
  roles: Uint8Array;
  collapseOrder: Int32Array;
  trace: WfcTraceEvent[];
}

function roleBit(role: CellRole): number {
  return 1 << role;
}

function popcount(mask: number): number {
  let value = mask >>> 0;
  value -= (value >>> 1) & 0x55555555;
  value = (value & 0x33333333) + ((value >>> 2) & 0x33333333);
  return (((value + (value >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function firstRole(mask: number): CellRole {
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) {
    if ((mask & roleBit(role)) !== 0) return role as CellRole;
  }
  return CellRole.Open;
}

function createAllowedMasks(): Uint16Array {
  const masks = new Uint16Array(ROLE_COUNT);
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) masks[role] = ALL_SETTLEMENT_ROLES;

  const incompatiblePairs: Array<[CellRole, CellRole]> = [
    [CellRole.Garden, CellRole.Warehouse],
    [CellRole.Garden, CellRole.Dock],
    [CellRole.Trees, CellRole.Plaza],
    [CellRole.Trees, CellRole.Shop],
    [CellRole.Trees, CellRole.Dock],
    [CellRole.Rock, CellRole.Plaza],
    [CellRole.Rock, CellRole.Shop],
    [CellRole.Home, CellRole.Warehouse],
    [CellRole.Home, CellRole.Dock],
    [CellRole.Plaza, CellRole.Warehouse],
    [CellRole.Plaza, CellRole.Dock],
  ];

  for (const [a, b] of incompatiblePairs) {
    masks[a] &= ~roleBit(b);
    masks[b] &= ~roleBit(a);
  }
  return masks;
}

const ALLOWED_MASKS = createAllowedMasks();

function allowedForDomain(domain: number): number {
  let allowed = 0;
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) {
    if ((domain & roleBit(role)) !== 0) allowed |= ALLOWED_MASKS[role];
  }
  return allowed;
}

function isCoastal(index: number, width: number, height: number, land: Uint8Array): boolean {
  const x = index % width;
  const z = Math.floor(index / width);
  for (const [dx, dz] of DIRECTIONS) {
    const nx = x + dx;
    const nz = z + dz;
    if (nx < 0 || nz < 0 || nx >= width || nz >= height || land[nz * width + nx] === 0) return true;
  }
  return false;
}

function isBesideRaisedTerrain(index: number, input: SolveSettlementInput): boolean {
  const x = index % input.width;
  const z = Math.floor(index / input.width);
  return DIRECTIONS.some(([dx, dz]) => {
    const nx = x + dx;
    const nz = z + dz;
    return nx >= 0
      && nz >= 0
      && nx < input.width
      && nz < input.height
      && input.terrainLevels[nz * input.width + nx] > input.terrainLevels[index];
  });
}

function calculateWeights(index: number, input: SolveSettlementInput, coastal: boolean): Float32Array {
  const { density, civic, harbor, rock, green, path } = input.influences;
  const weights = new Float32Array(ROLE_COUNT);
  weights[CellRole.Open] = Math.max(0.6, 4.5 - density[index] * 1.2);
  weights[CellRole.Garden] = 0.8 + green[index] * 4.2 + density[index] * 0.25;
  weights[CellRole.Trees] = 0.55 + green[index] * 2.8;
  weights[CellRole.Rock] = 0.2 + rock[index] * 5.5;
  weights[CellRole.Path] = 0.14 + path[index] * 5.8 + civic[index] * 0.6;
  weights[CellRole.Plaza] = 0.015 + civic[index] * 7.5;
  weights[CellRole.Home] = 0.018 + density[index] * 5.2;
  weights[CellRole.Shop] = 0.009 + civic[index] * density[index] * 4.8;
  weights[CellRole.Warehouse] = 0.006 + harbor[index] * 5.5;
  weights[CellRole.Dock] = coastal ? 0.004 + harbor[index] * 7.5 : 0.0001;
  return weights;
}

function weightedEntropy(mask: number, weights: Float32Array): number {
  let sum = 0;
  let weightedLogSum = 0;
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) {
    if ((mask & roleBit(role)) === 0) continue;
    const weight = Math.max(weights[role], 0.0001);
    sum += weight;
    weightedLogSum += weight * Math.log(weight);
  }
  return sum > 0 ? Math.log(sum) - weightedLogSum / sum : 0;
}

function chooseWeighted(mask: number, weights: Float32Array, random: () => number): CellRole {
  let total = 0;
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) {
    if ((mask & roleBit(role)) !== 0) total += Math.max(weights[role], 0.0001);
  }
  let target = random() * total;
  for (let role = FIRST_ROLE; role < ROLE_COUNT; role += 1) {
    if ((mask & roleBit(role)) === 0) continue;
    target -= Math.max(weights[role], 0.0001);
    if (target <= 0) return role as CellRole;
  }
  return firstRole(mask);
}

function semanticMaskForCell(x: number, z: number, seeds: readonly SemanticSeed[]): number {
  let semanticMask = ALL_SETTLEMENT_ROLES;
  for (const seed of seeds) {
    if (!isLandmarkSeed(seed)) continue;
    const distance = Math.hypot(x - seed.x, z - seed.z);
    if (distance > 1.55 || distance < 0.1) continue;
    if (seed.kind === 'home') {
      semanticMask &= roleBit(CellRole.Open) | roleBit(CellRole.Garden) | roleBit(CellRole.Path) | roleBit(CellRole.Home);
    } else if (seed.kind === 'market') {
      semanticMask &= roleBit(CellRole.Open) | roleBit(CellRole.Path) | roleBit(CellRole.Plaza) | roleBit(CellRole.Shop);
    } else if (seed.kind === 'harbor') {
      semanticMask &= roleBit(CellRole.Open) | roleBit(CellRole.Path) | roleBit(CellRole.Warehouse) | roleBit(CellRole.Dock);
    } else {
      semanticMask &= roleBit(CellRole.Open) | roleBit(CellRole.Path) | roleBit(CellRole.Rock) | roleBit(CellRole.Trees);
    }
  }
  return semanticMask || OPEN_MASK;
}

export function solveSettlement(input: SolveSettlementInput): SolveSettlementOutput {
  const cellCount = input.width * input.height;
  const domains = new Uint16Array(cellCount);
  const roles = new Uint8Array(cellCount);
  const collapseOrder = new Int32Array(cellCount);
  collapseOrder.fill(-1);
  const weightsByCell: Float32Array[] = new Array(cellCount);
  const seedByCell = new Map(input.seeds.map((seed) => [seed.z * input.width + seed.x, seed]));
  const seedCells = new Set(seedByCell.keys());
  const directiveCells = new Set(input.neighborhoods?.directives.map((directive) => directive.cell) ?? []);
  const suppressedInfill = new Set(input.suppressedInfill ?? []);
  const trace: WfcTraceEvent[] = [];
  const isMutable = (index: number): boolean => !input.mutableMask || input.mutableMask[index] !== 0;

  for (let index = 0; index < cellCount; index += 1) {
    if (input.land[index] === 0) {
      roles[index] = CellRole.Water;
      continue;
    }
    const x = index % input.width;
    const z = Math.floor(index / input.width);
    const coastal = isCoastal(index, input.width, input.height, input.land);
    const directive = input.neighborhoods?.directiveByCell.get(index);
    const seed = seedByCell.get(index);
    let domain = ALL_SETTLEMENT_ROLES;
    if (input.terrainLevels[index] > 0) {
      domain = roleBit(CellRole.Open) | roleBit(CellRole.Trees) | roleBit(CellRole.Rock);
    }
    if (input.terrainLevels[index] === 0 && isBesideRaisedTerrain(index, input)) {
      domain &= ~roleBit(CellRole.Plaza);
      domain &= ~roleBit(CellRole.Home);
      domain &= ~roleBit(CellRole.Shop);
      domain &= ~roleBit(CellRole.Warehouse);
      domain &= ~roleBit(CellRole.Dock);
    }
    if (!coastal) domain &= ~roleBit(CellRole.Dock);
    if (input.terrain[index] === TerrainType.Beach) {
      domain &= ~roleBit(CellRole.Trees);
      domain &= ~roleBit(CellRole.Garden);
    }
    if (input.terrainLevels[index] === 0 && !directive) domain &= semanticMaskForCell(x, z, input.seeds);
    if (!directive) domain &= ~BUILDING_MASK;
    if (input.routeMask[index] && !seedCells.has(index) && directive?.role !== CellRole.Plaza) domain = PATH_MASK;
    if (directive && !seedCells.has(index)) domain &= roleBit(directive.role);
    if (suppressedInfill.has(index)) domain = OPEN_MASK;
    if (seed) domain = roleBit(seedRole(seed));
    if (!isMutable(index) && input.fixedRoles) {
      const fixedRole = input.fixedRoles[index] as CellRole;
      domain = fixedRole >= FIRST_ROLE && fixedRole < ROLE_COUNT ? roleBit(fixedRole) : OPEN_MASK;
    }
    domains[index] = domain || OPEN_MASK;
    weightsByCell[index] = calculateWeights(index, input, coastal);
  }

  const queue: number[] = [];
  for (let index = 0; index < cellCount; index += 1) {
    if (input.land[index] && popcount(domains[index]) === 1) {
      const state = firstRole(domains[index]);
      if (isMutable(index)) {
        collapseOrder[index] = trace.length;
        trace.push({ cell: index, state, candidateMask: domains[index], domainSize: 1, entropy: 0, forced: true });
      } else {
        collapseOrder[index] = -2;
      }
      queue.push(index);
    }
  }

  const propagate = (): boolean => {
    while (queue.length > 0) {
      const index = queue.shift();
      if (index === undefined) break;
      const x = index % input.width;
      const z = Math.floor(index / input.width);
      const allowed = allowedForDomain(domains[index]);
      for (const [dx, dz] of DIRECTIONS) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= input.width || nz >= input.height) continue;
        const neighbor = nz * input.width + nx;
        if (input.land[neighbor] === 0) continue;
        if (seedCells.has(neighbor) || directiveCells.has(neighbor)) continue;
        if (!isMutable(neighbor)) continue;
        const previous = domains[neighbor];
        const next = previous & allowed;
        if (next === previous) continue;
        if (next === 0) {
          domains[neighbor] = OPEN_MASK;
          return false;
        }
        domains[neighbor] = next;
        if (popcount(next) === 1 && collapseOrder[neighbor] < 0) {
          const state = firstRole(next);
          collapseOrder[neighbor] = trace.length;
          trace.push({
            cell: neighbor,
            state,
            candidateMask: previous,
            domainSize: popcount(previous),
            entropy: weightedEntropy(previous, weightsByCell[neighbor]),
            forced: true,
          });
        }
        queue.push(neighbor);
      }
    }
    return true;
  };

  propagate();

  while (true) {
    let selected = -1;
    let selectedEntropy = Number.POSITIVE_INFINITY;
    for (let index = 0; index < cellCount; index += 1) {
      if (input.land[index] === 0 || popcount(domains[index]) <= 1) continue;
      const entropy = weightedEntropy(domains[index], weightsByCell[index]) + hashUnit(index, trace.length, input.worldSeed) * 0.00001;
      if (entropy < selectedEntropy) {
        selectedEntropy = entropy;
        selected = index;
      }
    }
    if (selected < 0) break;

    const previous = domains[selected];
    const state = chooseWeighted(previous, weightsByCell[selected], () => hashUnit(selected, previous, input.worldSeed));
    domains[selected] = roleBit(state);
    collapseOrder[selected] = trace.length;
    trace.push({
      cell: selected,
      state,
      candidateMask: previous,
      domainSize: popcount(previous),
      entropy: selectedEntropy,
      forced: false,
    });
    queue.push(selected);
    propagate();
  }

  for (let index = 0; index < cellCount; index += 1) {
    if (input.land[index] === 0) continue;
    roles[index] = firstRole(domains[index] || OPEN_MASK);
  }

  return { roles, collapseOrder, trace };
}
