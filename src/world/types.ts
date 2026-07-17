export const GRID_SIZE = 41;
export const CELL_SIZE = 1.28;
export const WATER_LEVEL = 0;
export const BASE_LAND_HEIGHT = 0.42;
export const TERRAIN_LEVEL_HEIGHT = CELL_SIZE;

export type SeedKind = 'home' | 'market' | 'harbor' | 'tower';
export type ToolKind = SeedKind | 'erase';

export interface SemanticSeed {
  id: number;
  kind: SeedKind;
  x: number;
  z: number;
  rotation: number;
  floors?: number;
  landmark?: boolean;
}

export interface WorldIntent {
  worldSeed: number;
  seeds: SemanticSeed[];
  suppressedInfill?: number[];
}

export enum TerrainType {
  Water = 0,
  Beach = 1,
  Grass = 2,
  Rock = 3,
}

export enum CellRole {
  Water = 0,
  Open = 1,
  Garden = 2,
  Trees = 3,
  Rock = 4,
  Path = 5,
  Plaza = 6,
  Home = 7,
  Shop = 8,
  Warehouse = 9,
  Dock = 10,
}

export interface WfcTraceEvent {
  cell: number;
  state: CellRole;
  candidateMask: number;
  domainSize: number;
  entropy: number;
  forced: boolean;
}

export interface WorldSnapshot {
  width: number;
  height: number;
  worldSeed: number;
  land: Uint8Array;
  terrainLevels: Uint8Array;
  heights: Float32Array;
  terrain: Uint8Array;
  roles: Uint8Array;
  routeMask: Uint8Array;
  harborAccessMask: Uint8Array;
  changedMask: Uint8Array;
  collapseOrder: Int32Array;
  trace: WfcTraceEvent[];
}

export interface WorkerGenerateRequest {
  type: 'generate';
  revision: number;
  intent: WorldIntent;
  previousIntent?: WorldIntent;
  previousWorld?: WorldSnapshot;
}

export interface WorkerGenerateResponse {
  type: 'generated';
  revision: number;
  world: WorldSnapshot;
}

export const ROLE_LABELS: Record<CellRole, string> = {
  [CellRole.Water]: 'water',
  [CellRole.Open]: 'open ground',
  [CellRole.Garden]: 'garden',
  [CellRole.Trees]: 'grove',
  [CellRole.Rock]: 'rock',
  [CellRole.Path]: 'path',
  [CellRole.Plaza]: 'plaza',
  [CellRole.Home]: 'home',
  [CellRole.Shop]: 'shop',
  [CellRole.Warehouse]: 'warehouse',
  [CellRole.Dock]: 'dock',
};

export const SEED_LABELS: Record<SeedKind, string> = {
  home: 'Home',
  market: 'Market',
  harbor: 'Harbor',
  tower: 'Tower',
};

export function cellIndex(x: number, z: number, width = GRID_SIZE): number {
  return z * width + x;
}

export function isSeedKind(value: string): value is SeedKind {
  return value === 'home' || value === 'market' || value === 'harbor' || value === 'tower';
}

export function seedFloors(seed: SemanticSeed): number {
  return seed.floors ?? 1;
}

export function isLandmarkSeed(seed: SemanticSeed): boolean {
  return seed.landmark !== false;
}

export function seedRole(seed: SemanticSeed): CellRole {
  if (seed.kind === 'market') return isLandmarkSeed(seed) ? CellRole.Plaza : CellRole.Shop;
  if (seed.kind === 'harbor') return CellRole.Warehouse;
  if (seed.kind === 'tower') return CellRole.Rock;
  return CellRole.Home;
}
